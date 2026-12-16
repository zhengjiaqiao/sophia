//! 「登录 Claude Code」（#608；前身是票 #208 的「连接 Claude 用量」，spec #195、#218 真机核对）：命令行没登录、
//! 或走 API Key / 第三方服务时，用户点一颗键，Sophia 运行 `claude auth login` 让他在浏览器里用当前登录的
//! claude.ai 账号授权，登上后立刻取一次用量。没装 Claude Code 时不替用户装（界面给安装方法）。
//!
//! 分三层：
//! - [`Connector`]：过程走到哪（`ConnectState`，托盘与用量页共用一份）、同一时刻只有一个登录、取消回到点之前、
//!   「再打开 ↗」、登上后的「已登录为」何时收起。真实副作用都经 [`ConnectSystem`] 注入，测试用假的；
//! - 起进程：[`run_login`]（`claude auth login`，10 分钟上限，可取消；授权页地址经 `BROWSER` 小脚本交回来）。
//!   新进程组、stdin 为空、环境按白名单（[`super::probe::child_env`]）；超时与取消先 SIGTERM 整组，
//!   等 2 秒再 SIGKILL 整组；自己正常退出后也 SIGKILL 整组一次，不留子孙；
//! - [`RealConnect`]：上面几件事接到真实的程序、目录与调度。
//!
//! 令牌由 Claude Code 自己写、自己存，Sophia 不读不存：成功只看进程的退出码与那一句，再看 `.claude.json` 里
//! `oauthAccount` 这一个键在不在（不读值）。授权页地址带一次性的 `state`，只放内存、不写日志、不落盘
//! （小脚本写下的文件读完立刻删）。
use super::probe::{child_env, kill_process_group};
use super::{claude_executables, Account};
use futures_util::future::BoxFuture;
use sophia_core::usage::connect::{
    classify_login, login_succeeded, login_timed_out, ConnectFailure, ConnectState, FailureKind,
    LOGIN_TIMEOUT_MINUTES,
};
use sophia_core::usage::LastAccount;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::watch;

/// SIGTERM 之后等进程自己收尾多久，再 SIGKILL（#218：`claude auth login` 收到 SIGTERM 1 秒内退出）
const TERM_GRACE: Duration = Duration::from_secs(2);
/// 登录成功后等首轮取数最多多久：到点也算登上，后面交给调度（这一段不可取消）
pub const CONNECTED_LIMIT: Duration = Duration::from_secs(60);
/// 等授权时多久看一次授权页地址、取消与超时
const POLL: Duration = Duration::from_millis(200);
/// stdout / stderr 各留多少（只为判断与诊断）
const OUTPUT_LIMIT: usize = 16 * 1024;

pub fn login_timeout() -> Duration {
    Duration::from_secs(LOGIN_TIMEOUT_MINUTES * 60)
}

// ---------------- 起一个子进程：超时、取消、整组结束 ----------------

/// 一个子进程怎么结束的
#[derive(Debug)]
pub(crate) enum ChildEnd {
    /// 自己退出了；`code` 为 None 是被信号结束
    Exited {
        code: Option<i32>,
        stdout: String,
        stderr: String,
    },
    /// 到点被 Sophia 结束（整组）
    TimedOut,
    /// 用户在 Sophia 里点了取消，被结束（整组）
    Canceled,
}

/// 读管道，最多留 `OUTPUT_LIMIT`；读满之后照样排空，免得对方写阻塞
async fn read_bounded<R: tokio::io::AsyncRead + Unpin>(mut pipe: R) -> String {
    let mut kept = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match pipe.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let room = OUTPUT_LIMIT.saturating_sub(kept.len());
                kept.extend_from_slice(&chunk[..room.min(n)]);
            }
        }
    }
    String::from_utf8_lossy(&kept).into_owned()
}

/// 读管道的任务最多再等多久（结束整组后还攥着管道的子孙已经被 SIGKILL，正常很快）
async fn join_output(task: tokio::task::JoinHandle<String>) -> String {
    let abort = task.abort_handle();
    match tokio::time::timeout(Duration::from_secs(1), task).await {
        Ok(joined) => joined.unwrap_or_default(),
        Err(_) => {
            abort.abort();
            String::new()
        }
    }
}

/// 起 `program args`：新进程组、stdin 为空、环境整份替换成 `env`、工作目录 `cwd`。
/// 每 [`POLL`] 调一次 `poll`（等授权时看地址），到 `timeout` 或 `cancel` 变真就结束整组
pub(crate) async fn run_child(
    program: &Path,
    args: &[&str],
    cwd: &Path,
    env: &[(String, String)],
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
    mut poll: impl FnMut(),
) -> std::io::Result<ChildEnd> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn()?;
    let pgid = child.id();
    let stdout = tokio::spawn(read_bounded(child.stdout.take().expect("已请求 piped")));
    let stderr = tokio::spawn(read_bounded(child.stderr.take().expect("已请求 piped")));
    let deadline = tokio::time::Instant::now() + timeout;

    enum Stop {
        Timeout,
        Cancel,
    }
    let stop = loop {
        if *cancel.borrow() {
            break Stop::Cancel;
        }
        tokio::select! {
            status = child.wait() => {
                let code = status?.code();
                poll(); // 退出前刚写下的东西（授权页地址）也收一次
                // 组长自己退出了，它留下的后台子孙照样结束整组
                if let Some(pgid) = pgid {
                    kill_process_group(pgid).await;
                }
                return Ok(ChildEnd::Exited {
                    code,
                    stdout: join_output(stdout).await,
                    stderr: join_output(stderr).await,
                });
            }
            _ = tokio::time::sleep(POLL) => {
                poll();
                if tokio::time::Instant::now() >= deadline {
                    break Stop::Timeout;
                }
            }
            changed = cancel.changed() => {
                // 发送端没了（Sophia 在退出）也当取消
                if changed.is_err() || *cancel.borrow() {
                    break Stop::Cancel;
                }
            }
        }
    };
    if let Some(pgid) = pgid {
        terminate_group(pgid, &mut child).await;
    }
    let _ = join_output(stdout).await;
    let _ = join_output(stderr).await;
    Ok(match stop {
        Stop::Timeout => ChildEnd::TimedOut,
        Stop::Cancel => ChildEnd::Canceled,
    })
}

/// 结束整组：SIGTERM 整组 → 等组长最多 [`TERM_GRACE`] → SIGKILL 整组（组长先走了、子孙还在的也一并结束）
async fn terminate_group(pgid: u32, child: &mut tokio::process::Child) {
    let _ = Command::new("/bin/kill")
        .args(["-TERM", "--", &format!("-{pgid}")])
        .kill_on_drop(true)
        .output()
        .await;
    let _ = tokio::time::timeout(TERM_GRACE, child.wait()).await;
    kill_process_group(pgid).await;
    let _ = child.wait().await;
}

// ---------------- 登录 ----------------

/// 登录怎么结束的
#[derive(Debug, PartialEq, Eq)]
pub enum LoginEnd {
    /// 退出码 0 + `Login successful.`（调用方再看 `oauthAccount` 复核）
    Succeeded,
    Failed(ConnectFailure),
    /// 用户在 Sophia 里点了取消
    Canceled,
}

/// `BROWSER` 指向的小脚本：把 Claude Code 交给它的授权页地址写进 `url_file`（先写临时名再改名，读的一侧
/// 不会读到半截），不打开浏览器——由 Sophia 校验后自己打开。只用 shell 内建命令与 `/bin/mv`
fn browser_script(url_file: &Path) -> Option<String> {
    let path = url_file.to_str()?;
    // 路径写进单引号里：带单引号的路径不用（临时目录不会有）
    if path.contains('\'') {
        return None;
    }
    Some(format!(
        "#!/bin/sh\numask 077\nprintf '%s' \"$1\" > '{path}.part' && /bin/mv -f '{path}.part' '{path}'\nexit 0\n"
    ))
}

/// 授权页地址可信吗（#218）：https、主机是 `claude.com` 或 `claude.ai`、回调 `redirect_uri` 指向本机
/// `http://localhost:<端口>/callback`。不符就不打开、不给「再打开」
pub fn valid_auth_url(raw: &str) -> bool {
    let Ok(url) = url::Url::parse(raw.trim()) else {
        return false;
    };
    if url.scheme() != "https" || !matches!(url.host_str(), Some("claude.com" | "claude.ai")) {
        return false;
    }
    let Some(redirect) = url
        .query_pairs()
        .find(|(k, _)| k == "redirect_uri")
        .map(|(_, v)| v.into_owned())
    else {
        return false;
    };
    let Ok(redirect) = url::Url::parse(&redirect) else {
        return false;
    };
    redirect.scheme() == "http"
        && matches!(redirect.host_str(), Some("localhost" | "127.0.0.1"))
        && redirect.port().is_some()
        && redirect.path() == "/callback"
}

/// 运行 `<program> auth login`：`work` 是 Sophia 自己的 0700 临时目录（放 `BROWSER` 小脚本、做工作目录），
/// `env` 是白名单环境（本函数再加 `BROWSER`）。拿到可信的授权页地址就交给 `on_url`（调用方打开浏览器、留着
/// 给「再打开」）；10 分钟（`timeout`）到点或 `cancel` 就结束整组
pub(crate) async fn run_login(
    program: &Path,
    work: &Path,
    env: &[(String, String)],
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
    mut on_url: impl FnMut(String),
) -> LoginEnd {
    let url_file = work.join("auth-url");
    let helper = work.join("open-browser");
    let Some(script) = browser_script(&url_file) else {
        return LoginEnd::Failed(login_failure("work directory path is not usable".into()));
    };
    if let Err(e) = write_private_executable(&helper, &script) {
        return LoginEnd::Failed(login_failure(format!("{}: {e}", helper.display())));
    }
    let mut env = env.to_vec();
    env.push(("BROWSER".into(), helper.to_string_lossy().into_owned()));

    let mut take_url = || {
        let Ok(url) = std::fs::read_to_string(&url_file) else {
            return;
        };
        let _ = std::fs::remove_file(&url_file);
        if valid_auth_url(&url) {
            on_url(url.trim().to_owned());
        } else {
            log::warn!("authorization URL from Claude Code not recognized, not opening it");
        }
    };
    let label = format!("claude for login ({})", super::describe_claude(program));
    let started = std::time::Instant::now();
    log::info!("usage login: started {label}");
    let end = run_child(
        program,
        &["auth", "login"],
        work,
        &env,
        timeout,
        cancel,
        &mut take_url,
    )
    .await;
    let took = started.elapsed().as_secs_f64();
    match &end {
        Ok(ChildEnd::Exited { code, .. }) => {
            log::info!("usage login: {label} exited on its own after {took:.1}s, code {code:?}")
        }
        Ok(ChildEnd::TimedOut) => {
            log::warn!("usage login: {label} timed out, ended it after {took:.1}s")
        }
        Ok(ChildEnd::Canceled) => {
            log::info!("usage login: {label} canceled, ended it after {took:.1}s")
        }
        Err(e) => log::warn!("usage login: {label} did not start: {e}"),
    }
    let _ = std::fs::remove_file(&url_file);
    match end {
        Err(e) => LoginEnd::Failed(login_failure(format!("{}: {e}", program.display()))),
        Ok(ChildEnd::Canceled) => LoginEnd::Canceled,
        Ok(ChildEnd::TimedOut) => LoginEnd::Failed(login_timed_out()),
        Ok(ChildEnd::Exited {
            code,
            stdout,
            stderr,
        }) => {
            if login_succeeded(code, &stdout) {
                LoginEnd::Succeeded
            } else {
                LoginEnd::Failed(classify_login(code, &stdout, &stderr))
            }
        }
    }
}

/// 写一个只有自己能读写执行的小脚本。写盘交给子进程 `/bin/sh` 做，本进程从不持有它的写句柄：
/// 别的线程同时起子进程会继承写句柄，紧接着执行它偶发 ETXTBSY（测试的假程序 `usage::test_support::write_executable`
/// 也用这一份）
pub(crate) fn write_private_executable(path: &Path, contents: &str) -> std::io::Result<()> {
    let status = std::process::Command::new("/bin/sh")
        .args([
            "-c",
            r#"umask 077 && printf '%s' "$2" > "$1" && chmod 700 "$1""#,
            "sh",
        ])
        .arg(path)
        .arg(contents)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!("writing helper: {status}")))
    }
}

fn login_failure(detail: String) -> ConnectFailure {
    ConnectFailure::with_detail(FailureKind::Login, detail)
}

// ---------------- 编排 ----------------

/// 登录要用到的真实副作用（测试换成假的）
pub trait ConnectSystem: Send + Sync + 'static {
    /// 找 Claude Code：命令行候选 → 桌面应用自带的那份（#205），每次现找
    fn find_claude(&self) -> Option<PathBuf>;
    /// 命令行登录了没有（`oauthAccount` 在不在，不读值）：登录说成功后复核
    fn signed_in(&self) -> bool;
    /// 运行 `claude auth login`；拿到授权页地址时调 `on_url`
    fn login(
        &self,
        program: PathBuf,
        cancel: watch::Receiver<bool>,
        on_url: Box<dyn FnMut(String) + Send>,
    ) -> BoxFuture<'_, LoginEnd>;
    /// 在默认浏览器里打开授权页（不等浏览器，不阻塞调用方）
    fn open_url(&self, url: &str) -> std::io::Result<()>;
    /// 登上了：立刻取一次用量，取完才返回（这期间界面是 `Finishing`，不闪回登录键；最多等 [`CONNECTED_LIMIT`]）
    fn connected(&self) -> BoxFuture<'_, ()>;
    /// 过程走到了新的一步：交给界面
    fn changed(&self, state: &ConnectState);
    /// 上次登录的是哪个账号（#687）：点下去那一刻记下，登上后比对换没换账号
    fn last_account(&self) -> Option<LastAccount>;
}

/// 点「登录 Claude Code」的结果
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectStart {
    /// 已经开始
    Started,
    /// 找不到 Claude Code（刚被卸掉之类）：不替用户装，调用方让调度当场再认一次，界面就换成「没找到 Claude Code」
    NotFound,
    /// 已经有一个登录在跑（托盘与用量页共用一份）
    Busy,
}

#[derive(Default)]
struct Inner {
    /// 有一条流程在跑：`start` 持锁时同步占上，流程结束时清掉。判断 Busy 只看它——状态要等后台任务跑起来
    /// 才写成「等授权」，看状态挡不住紧接着的第二次点
    running: bool,
    state: ConnectState,
    /// 进行中的取消开关（等授权时用户的「取消」、Sophia 退出时的收尾）
    cancel: Option<watch::Sender<bool>>,
    /// 点之前的样子：取消时回到它
    before: ConnectState,
    /// 授权页地址（「再打开 ↗」用）：只在内存里，登录结束就丢
    auth_url: Option<String>,
    /// 点下去那一刻上次登录的账号（#687）：登上后「已登录为」与它比，换了账号就明说。
    /// 不放进 `ConnectState`：那份会交给界面回调、带 `Debug`，邮箱不该跟着走。看过、再点时换掉
    prior: Option<LastAccount>,
}

/// 登录过程的状态与遥控。托盘与用量页共用一份（`Arc` 包着放进壳的共享状态）
pub struct Connector<S: ConnectSystem> {
    sys: Arc<S>,
    inner: Arc<Mutex<Inner>>,
}

fn lock(inner: &Mutex<Inner>) -> std::sync::MutexGuard<'_, Inner> {
    inner.lock().unwrap_or_else(|p| p.into_inner())
}

impl<S: ConnectSystem> Connector<S> {
    pub fn new(sys: S) -> Self {
        Self {
            sys: Arc::new(sys),
            inner: Arc::new(Mutex::new(Inner::default())),
        }
    }

    /// 此刻走到哪
    pub fn state(&self) -> ConnectState {
        lock(&self.inner).state.clone()
    }

    /// 有一条流程在跑（Sophia 退出时等它收尾用）
    pub fn running(&self) -> bool {
        lock(&self.inner).running
    }

    /// 点「登录 Claude Code」（或失败后再点）：总是运行 `claude auth login`，不看登录记录——走 API Key 的、
    /// 账号文件里留着旧账号的，都要真的登一次订阅账号（#608）。要在 tokio 运行时里调（过程在后台任务里跑）
    pub fn start(&self) -> ConnectStart {
        // 先取上次的账号再上锁：取它要读调度交出的状态，不在持着这把锁时去拿别的锁
        let prior = self.sys.last_account();
        let mut inner = lock(&self.inner);
        if inner.running {
            return ConnectStart::Busy;
        }
        let Some(program) = self.sys.find_claude() else {
            return ConnectStart::NotFound;
        };
        let (cancel_tx, cancel_rx) = watch::channel(false);
        inner.running = true;
        inner.before = inner.state.clone();
        inner.cancel = Some(cancel_tx);
        inner.auth_url = None;
        inner.prior = prior;
        drop(inner);
        let sys = Arc::clone(&self.sys);
        let shared = Arc::clone(&self.inner);
        tokio::spawn(async move {
            let end = flow(&sys, &shared, program, cancel_rx).await;
            let mut inner = lock(&shared);
            inner.running = false;
            inner.cancel = None;
            inner.auth_url = None;
            inner.state = match end {
                FlowEnd::Connected => ConnectState::SignedIn,
                FlowEnd::Failed(failure) => ConnectState::Failed(failure),
                FlowEnd::Canceled => std::mem::take(&mut inner.before),
            };
            let state = inner.state.clone();
            drop(inner);
            sys.changed(&state);
        });
        ConnectStart::Started
    }

    /// Sophia 退出：不论走到哪都发取消——正在登录就结束登录。只发信号、不等；
    /// 调用方用 [`Connector::running`] 等它收尾
    pub fn shutdown(&self) {
        if let Some(cancel) = &lock(&self.inner).cancel {
            let _ = cancel.send(true);
        }
    }

    /// 在 Sophia 里点「取消」（等授权时）：结束登录进程，回到点之前的样子。取首轮用量时不可取消
    /// （界面上也不给「取消」）
    pub fn cancel(&self) {
        let inner = lock(&self.inner);
        if matches!(inner.state, ConnectState::Waiting { .. }) {
            if let Some(cancel) = &inner.cancel {
                let _ = cancel.send(true);
            }
        }
    }

    /// 点下去那一刻上次登录的账号（#687）：只在刚登上（`SignedIn`）时给，界面拿它比换没换账号
    pub fn prior(&self) -> Option<LastAccount> {
        let inner = lock(&self.inner);
        if inner.state != ConnectState::SignedIn {
            return None;
        }
        inner.prior.clone()
    }

    /// 看过「已登录为 邮箱」了（离开用量页、托盘收起，#608 画板 B1）：回到 Idle。别的状态不动
    pub fn seen(&self) {
        let mut inner = lock(&self.inner);
        if inner.state != ConnectState::SignedIn {
            return;
        }
        inner.state = ConnectState::Idle;
        inner.prior = None;
        drop(inner);
        self.sys.changed(&ConnectState::Idle);
    }

    /// 「没看到授权页 · 再打开 ↗」：再在浏览器里打开同一个授权页
    pub fn reopen(&self) -> std::io::Result<()> {
        let url = lock(&self.inner).auth_url.clone();
        match url {
            Some(url) => self.sys.open_url(&url),
            None => Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "no sign-in page to reopen",
            )),
        }
    }
}

enum FlowEnd {
    Connected,
    Failed(ConnectFailure),
    Canceled,
}

fn set_state<S: ConnectSystem>(sys: &S, shared: &Mutex<Inner>, state: ConnectState) {
    lock(shared).state = state.clone();
    sys.changed(&state);
}

/// 一次登录：`claude auth login` → 取一次用量
async fn flow<S: ConnectSystem>(
    sys: &Arc<S>,
    shared: &Arc<Mutex<Inner>>,
    program: PathBuf,
    cancel: watch::Receiver<bool>,
) -> FlowEnd {
    set_state(
        sys.as_ref(),
        shared,
        ConnectState::Waiting { reopen: false },
    );
    let on_url = {
        let sys = Arc::clone(sys);
        let shared = Arc::clone(shared);
        Box::new(move |url: String| {
            if let Err(e) = sys.open_url(&url) {
                log::warn!("opening the authorization page failed: {e}");
            }
            let mut inner = lock(&shared);
            inner.auth_url = Some(url);
            if matches!(inner.state, ConnectState::Waiting { reopen: false }) {
                inner.state = ConnectState::Waiting { reopen: true };
                let state = inner.state.clone();
                drop(inner);
                sys.changed(&state);
            }
        })
    };
    match sys.login(program, cancel, on_url).await {
        LoginEnd::Succeeded => {
            // 退出码 0 但登录记录没写下（换完令牌后的校验没过之类）：按登录失败
            if !sys.signed_in() {
                return FlowEnd::Failed(login_failure(
                    "login reported success but no sign-in record was written".into(),
                ));
            }
        }
        LoginEnd::Failed(failure) => return FlowEnd::Failed(failure),
        LoginEnd::Canceled => return FlowEnd::Canceled,
    }
    // 取首轮用量：不可取消（登录已经成了，回到点之前不对），最多等 CONNECTED_LIMIT，到点也算登上、交给调度
    set_state(sys.as_ref(), shared, ConnectState::Finishing);
    if tokio::time::timeout(CONNECTED_LIMIT, sys.connected())
        .await
        .is_err()
    {
        log::info!(
            "first fetch after signing in exceeded {} s, handing over to the scheduler",
            CONNECTED_LIMIT.as_secs()
        );
    }
    FlowEnd::Connected
}

// ---------------- 真实的 ----------------

/// 登录子进程的环境（见 [`RealConnect`] 的 `env`）：父环境只取白名单，加不自动更新、用户的
/// `CLAUDE_CONFIG_DIR`、补上的代理
pub(crate) fn connect_env(
    parent: Option<&[(String, String)]>,
    config_dir: Option<&Path>,
    proxy: Vec<(String, String)>,
) -> Vec<(String, String)> {
    let mut extra = vec![("DISABLE_AUTOUPDATER".to_string(), "1".to_string())];
    if let Some(dir) = config_dir {
        extra.push((
            "CLAUDE_CONFIG_DIR".into(),
            dir.to_string_lossy().into_owned(),
        ));
    }
    extra.extend(proxy);
    child_env(parent, &extra)
}

/// 真实的登录：真实的程序、目录与调度。`on_change` 交给界面，`on_connected` 取一次用量（取完才返回），
/// `last_account` 从调度最近交出的状态里取上次登录的账号（#687）
pub struct RealConnect {
    pub account: Account,
    pub on_change: Box<dyn Fn(&ConnectState) + Send + Sync>,
    pub on_connected: Box<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>,
    pub last_account: Box<dyn Fn() -> Option<LastAccount> + Send + Sync>,
}

impl RealConnect {
    /// 子进程的环境：白名单 + 不自动更新 + 用户的 `CLAUDE_CONFIG_DIR`（登录写进哪个 `.claude.json`、成功
    /// 看哪个，必须是同一处）+ 父环境里没有时补上的代理。绝不带 `CLAUDE_CODE_OAUTH_*`、`ANTHROPIC_*`
    /// （`CLAUDE_CODE_OAUTH_REFRESH_TOKEN` 会让它跳过浏览器直接登录，#218）
    async fn env(&self) -> Vec<(String, String)> {
        let parent = self.account.probe_parent_env();
        let proxy = crate::proxy_env::for_child_async(parent.clone()).await;
        connect_env(
            parent.as_deref(),
            self.account.claude_config_dir.as_deref(),
            proxy,
        )
    }

    /// 0700 的临时工作目录（放 `BROWSER` 小脚本）：在系统临时目录下（路径不带空格），用完删
    fn work_dir() -> std::io::Result<WorkDir> {
        use std::os::unix::fs::DirBuilderExt;
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir =
            std::env::temp_dir().join(format!("sophia-connect-{}-{nanos}", std::process::id()));
        std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
        Ok(WorkDir(dir))
    }
}

/// 用完即删的临时目录
struct WorkDir(PathBuf);

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl ConnectSystem for RealConnect {
    fn find_claude(&self) -> Option<PathBuf> {
        claude_executables().into_iter().next()
    }

    fn signed_in(&self) -> bool {
        self.account.claude_signed_in()
    }

    fn login(
        &self,
        program: PathBuf,
        mut cancel: watch::Receiver<bool>,
        on_url: Box<dyn FnMut(String) + Send>,
    ) -> BoxFuture<'_, LoginEnd> {
        Box::pin(async move {
            let work = match Self::work_dir() {
                Ok(work) => work,
                Err(e) => return LoginEnd::Failed(login_failure(e.to_string())),
            };
            let env = self.env().await;
            let end = run_login(
                &program,
                &work.0,
                &env,
                login_timeout(),
                &mut cancel,
                on_url,
            )
            .await;
            match &end {
                LoginEnd::Succeeded => log::info!("claude auth login succeeded"),
                LoginEnd::Canceled => log::info!("claude auth login canceled"),
                LoginEnd::Failed(failure) => {
                    log::warn!("claude auth login failed: {:?}", failure.kind)
                }
            }
            end
        })
    }

    /// 起 `open` 就返回，不等它：调用方可能在异步任务里（`run_child` 的轮询）。退出码由一个线程收
    /// （顺带回收进程），不成功记一行日志
    fn open_url(&self, url: &str) -> std::io::Result<()> {
        let mut child = std::process::Command::new("/usr/bin/open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        std::thread::spawn(move || match child.wait() {
            Ok(status) if status.success() => {}
            Ok(status) => {
                log::warn!("opening the authorization page failed: open exited with {status}")
            }
            Err(e) => log::warn!("opening the authorization page failed: {e}"),
        });
        Ok(())
    }

    fn connected(&self) -> BoxFuture<'_, ()> {
        (self.on_connected)()
    }

    fn changed(&self, state: &ConnectState) {
        (self.on_change)(state)
    }

    fn last_account(&self) -> Option<LastAccount> {
        (self.last_account)()
    }
}

#[cfg(test)]
mod tests;
