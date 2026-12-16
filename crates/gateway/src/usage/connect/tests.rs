//! 「登录 Claude Code」的测试：`claude auth login` 用冒充的 claude（小 shell 脚本）跑真进程，
//! 编排用假的 [`ConnectSystem`]。
use super::*;
use crate::usage::test_support::write_executable;
use sophia_core::usage::AccountKey;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

const AUTH_URL: &str = "https://claude.com/cai/oauth/authorize?code=true&client_id=x&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A61860%2Fcallback&scope=user%3Ainference&code_challenge=c&code_challenge_method=S256&state=s";

fn temp() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    (dir, root)
}

/// 冒充的程序拿到的环境：PATH 带上 `/bin`（脚本里要用 `sleep`），HOME 指向临时目录
fn env_for(root: &Path) -> Vec<(String, String)> {
    child_env(
        Some(&[
            ("PATH".into(), "/usr/bin:/bin".into()),
            ("HOME".into(), root.to_string_lossy().into_owned()),
        ]),
        &[("DISABLE_AUTOUPDATER".into(), "1".into())],
    )
}

fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    write_executable(&path, &format!("#!/bin/sh\n{body}"));
    path
}

/// 等某个 pid 消失（`kill -0` 失败）
fn gone(pid: &str) -> bool {
    for _ in 0..40 {
        let alive = std::process::Command::new("/bin/kill")
            .args(["-0", pid.trim()])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !alive {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

fn read_when_ready(path: &Path) -> String {
    for _ in 0..100 {
        if let Ok(text) = std::fs::read_to_string(path) {
            if !text.trim().is_empty() {
                return text;
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    std::fs::read_to_string(path).unwrap_or_default()
}

// ---------------- 授权页地址 ----------------

/// #218：只认 https 的 claude.com / claude.ai，且回调指向本机 `/callback`（粘贴码那一版不认）
#[test]
fn auth_url_must_point_back_to_this_machine() {
    assert!(valid_auth_url(AUTH_URL));
    assert!(valid_auth_url(
        &AUTH_URL.replace("claude.com/cai", "claude.ai")
    ));
    assert!(valid_auth_url(&format!("{AUTH_URL}\n")), "末尾换行不算");
    let manual = AUTH_URL.replace(
        "http%3A%2F%2Flocalhost%3A61860%2Fcallback",
        "https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback",
    );
    assert!(
        !valid_auth_url(&manual),
        "粘贴码那一版：授权完 Sophia 收不到"
    );
    assert!(!valid_auth_url(&AUTH_URL.replace("https://", "http://")));
    assert!(!valid_auth_url(
        &AUTH_URL.replace("claude.com", "claude.com.evil.example")
    ));
    assert!(
        !valid_auth_url("https://claude.ai/oauth/authorize"),
        "没有回调"
    );
    assert!(!valid_auth_url("not a url"));
}

fn run<F: std::future::Future>(fut: F) -> F::Output {
    tokio::runtime::Runtime::new().unwrap().block_on(fut)
}

// ---------------- claude auth login ----------------

/// 冒充的 `claude`：先把授权页地址交给 `$BROWSER`（同真 Claude Code），再按 `rest` 收尾
fn fake_claude(dir: &Path, rest: &str) -> PathBuf {
    script(
        dir,
        "claude",
        &format!(
            "[ \"$1 $2\" = 'auth login' ] || exit 64\nprintf '%s|%s' \"$DISABLE_AUTOUPDATER\" \"${{CLAUDE_CODE_OAUTH_REFRESH_TOKEN-unset}}\" > env.marker\necho 'Opening browser to sign in…'\n\"$BROWSER\" '{AUTH_URL}'\n{rest}"
        ),
    )
}

#[test]
fn login_success_hands_over_the_auth_url() {
    run(async {
        let (_d, root) = temp();
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let claude = fake_claude(&root, "sleep 0.3\necho 'Login successful.'\nexit 0\n");
        let (_tx, mut cancel) = watch::channel(false);
        let mut urls = Vec::new();
        let end = run_login(
            &claude,
            &work,
            &env_for(&root),
            crate::test_timing::CHILD_OK,
            &mut cancel,
            |url| urls.push(url),
        )
        .await;
        assert_eq!(end, LoginEnd::Succeeded);
        assert_eq!(urls, vec![AUTH_URL.to_string()], "只交一次，原样");
        assert!(!work.join("auth-url").exists(), "地址读完就删，不落盘");
        assert_eq!(
            std::fs::read_to_string(work.join("env.marker")).unwrap(),
            "1|unset",
            "不自动更新；身份变量不带"
        );
    });
}

#[test]
fn login_denied_in_browser() {
    run(async {
        let (_d, root) = temp();
        let claude = fake_claude(
            &root,
            "echo 'Login failed: No authorization code received' >&2\nexit 1\n",
        );
        let (_tx, mut cancel) = watch::channel(false);
        let end = run_login(
            &claude,
            &root,
            &env_for(&root),
            crate::test_timing::CHILD_OK,
            &mut cancel,
            |_| {},
        )
        .await;
        assert_eq!(
            end,
            LoginEnd::Failed(ConnectFailure {
                kind: FailureKind::LoginDenied,
                detail: Some("Login failed: No authorization code received".into()),
            })
        );
    });
}

/// 错误只写在 stdout、stderr 是空的：照 stdout 分类
#[test]
fn login_error_on_stdout_only_is_classified() {
    run(async {
        let (_d, root) = temp();
        let claude = fake_claude(
            &root,
            "echo 'Login failed: connect ETIMEDOUT 160.79.104.10:443'\nexit 1\n",
        );
        let (_tx, mut cancel) = watch::channel(false);
        let end = run_login(
            &claude,
            &root,
            &env_for(&root),
            crate::test_timing::CHILD_OK,
            &mut cancel,
            |_| {},
        )
        .await;
        assert!(
            matches!(&end, LoginEnd::Failed(f) if f.kind == FailureKind::LoginNetwork),
            "{end:?}"
        );
    });
}

/// 旧版 Claude Code 没有 `auth login`：「版本太旧，更新后再试」
#[test]
fn login_on_old_claude_code_says_update() {
    run(async {
        let (_d, root) = temp();
        let claude = script(
            &root,
            "claude",
            "echo \"error: unknown command 'auth'\" >&2\nexit 1\n",
        );
        let (_tx, mut cancel) = watch::channel(false);
        let end = run_login(
            &claude,
            &root,
            &env_for(&root),
            crate::test_timing::CHILD_OK,
            &mut cancel,
            |_| {},
        )
        .await;
        assert!(
            matches!(&end, LoginEnd::Failed(f) if f.kind == FailureKind::LoginOutdated),
            "{end:?}"
        );
    });
}

/// 退出码 0 却没说成功：不算登上
#[test]
fn login_exit_zero_without_success_line_is_a_failure() {
    run(async {
        let (_d, root) = temp();
        let claude = fake_claude(&root, "exit 0\n");
        let (_tx, mut cancel) = watch::channel(false);
        let end = run_login(
            &claude,
            &root,
            &env_for(&root),
            crate::test_timing::CHILD_OK,
            &mut cancel,
            |_| {},
        )
        .await;
        assert!(matches!(end, LoginEnd::Failed(f) if f.kind == FailureKind::Login));
    });
}

/// 交来的地址不认得：不交给调用方（不打开、不给「再打开」），照常等
#[test]
fn login_ignores_untrusted_url() {
    run(async {
        let (_d, root) = temp();
        let claude = script(
            &root,
            "claude",
            "\"$BROWSER\" 'https://evil.example/authorize'\necho 'Login successful.'\nexit 0\n",
        );
        let (_tx, mut cancel) = watch::channel(false);
        let mut urls = Vec::new();
        let end = run_login(
            &claude,
            &root,
            &env_for(&root),
            crate::test_timing::CHILD_OK,
            &mut cancel,
            |url| urls.push(url),
        )
        .await;
        assert_eq!(end, LoginEnd::Succeeded);
        assert!(urls.is_empty());
    });
}

/// 10 分钟（这里缩短）没授权：结束整组，含子孙；按「超时」
#[test]
fn login_timeout_ends_the_whole_group() {
    run(async {
        let (_d, root) = temp();
        let claude = fake_claude(
            &root,
            &format!(
                "echo $$ > '{r}/self.pid'\nsleep 100 &\necho $! > '{r}/child.pid'\nwait\n",
                r = root.display()
            ),
        );
        let (_tx, mut cancel) = watch::channel(false);
        let started = Instant::now();
        let end = run_login(
            &claude,
            &root,
            &env_for(&root),
            Duration::from_millis(600),
            &mut cancel,
            |_| {},
        )
        .await;
        assert_eq!(end, LoginEnd::Failed(login_timed_out()));
        assert!(
            started.elapsed()
                < Duration::from_millis(600) + TERM_GRACE + crate::test_timing::KILL_SLACK
        );
        assert!(gone(&read_when_ready(&root.join("self.pid"))));
        assert!(gone(&read_when_ready(&root.join("child.pid"))));
    });
}

/// 在 Sophia 里点取消：SIGTERM 整组，不留子进程；不算失败
#[test]
fn login_cancel_ends_the_whole_group() {
    run(async {
        let (_d, root) = temp();
        let claude = fake_claude(
            &root,
            &format!(
                "echo $$ > '{r}/self.pid'\nsleep 100 &\necho $! > '{r}/child.pid'\nwait\n",
                r = root.display()
            ),
        );
        let (tx, mut cancel) = watch::channel(false);
        let pid_file = root.join("child.pid");
        let canceller = tokio::spawn(async move {
            for _ in 0..200 {
                if pid_file.exists() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let _ = tx.send(true);
            tx
        });
        let end = run_login(
            &claude,
            &root,
            &env_for(&root),
            crate::test_timing::CHILD_OK,
            &mut cancel,
            |_| {},
        )
        .await;
        let _tx = canceller.await.unwrap();
        assert_eq!(end, LoginEnd::Canceled);
        assert!(gone(&read_when_ready(&root.join("self.pid"))));
        assert!(gone(&read_when_ready(&root.join("child.pid"))));
    });
}

// ---------------- 子进程的环境 ----------------

/// 登录子进程：白名单 + 不自动更新 + 用户的 CLAUDE_CONFIG_DIR + 补上的代理；
/// 会改变身份的变量（`CLAUDE_CODE_OAUTH_REFRESH_TOKEN` 会跳过浏览器直接登录）一个都不带
#[test]
fn connect_env_is_allowlisted() {
    let env = connect_env(
        Some(&[
            ("HOME".into(), "/Users/u".into()),
            ("PATH".into(), "/usr/bin:/bin".into()),
            ("CLAUDE_CODE_OAUTH_REFRESH_TOKEN".into(), "leaked".into()),
            ("ANTHROPIC_API_KEY".into(), "leaked".into()),
            ("CLAUDE_CONFIG_DIR".into(), "/wrong".into()),
        ]),
        Some(Path::new("/Users/u/.config/claude")),
        vec![("HTTPS_PROXY".into(), "http://127.0.0.1:7897".into())],
    );
    let get = |k: &str| {
        env.iter()
            .find(|(key, _)| key == k)
            .map(|(_, v)| v.as_str())
    };
    assert_eq!(get("DISABLE_AUTOUPDATER"), Some("1"));
    assert_eq!(get("CLAUDE_CONFIG_DIR"), Some("/Users/u/.config/claude"));
    assert_eq!(get("HTTPS_PROXY"), Some("http://127.0.0.1:7897"));
    assert_eq!(get("HOME"), Some("/Users/u"));
    assert!(get("PATH").unwrap().starts_with("/usr/bin:/bin"));
    assert_eq!(get("CLAUDE_CODE_OAUTH_REFRESH_TOKEN"), None);
    assert_eq!(get("ANTHROPIC_API_KEY"), None);
    assert_eq!(
        env.iter().filter(|(k, _)| k == "CLAUDE_CONFIG_DIR").count(),
        1,
        "只有账号的那一份"
    );
    let without = connect_env(Some(&[]), None, Vec::new());
    assert!(!without.iter().any(|(k, _)| k == "CLAUDE_CONFIG_DIR"));
}

/// 调试版的测试主目录：登录子进程带 `CLAUDE_CONFIG_DIR=<测试主目录>/.claude`，
/// 登录写进带后缀的钥匙串条目，不改写开发者自己的命令行登录
#[test]
fn test_home_account_gives_children_its_own_config_dir() {
    let (_d, home) = temp();
    let account = Account::in_home(&home);
    let env = connect_env(
        account.probe_parent_env().as_deref(),
        account.claude_config_dir.as_deref(),
        Vec::new(),
    );
    let get = |k: &str| env.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
    assert_eq!(
        get("CLAUDE_CONFIG_DIR"),
        Some(home.join(".claude").to_string_lossy().into_owned())
    );
    assert_eq!(get("HOME"), Some(home.to_string_lossy().into_owned()));
}

// ---------------- 编排 ----------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum LoginPlan {
    Succeed,
    Fail(FailureKind),
    WaitForCancel,
}

struct Fake {
    installed: Mutex<bool>,
    signed_in: Mutex<bool>,
    /// 登录成功后写不写登录记录
    writes_record: bool,
    /// 首轮取数一直不回来
    connected_hangs: bool,
    login_plan: LoginPlan,
    logins: AtomicUsize,
    connects: AtomicUsize,
    opened: Mutex<Vec<String>>,
    states: Mutex<Vec<ConnectState>>,
    /// 调度此刻交出的上次账号（#687）；登录成功时换成 `after_login`（调度认出了新账号）
    last: Mutex<Option<LastAccount>>,
    after_login: Option<LastAccount>,
}

impl Fake {
    fn new(installed: bool, signed_in: bool, login_plan: LoginPlan) -> Self {
        Self {
            installed: Mutex::new(installed),
            signed_in: Mutex::new(signed_in),
            writes_record: true,
            connected_hangs: false,
            login_plan,
            logins: AtomicUsize::new(0),
            connects: AtomicUsize::new(0),
            opened: Mutex::new(Vec::new()),
            states: Mutex::new(Vec::new()),
            last: Mutex::new(None),
            after_login: None,
        }
    }
}

impl ConnectSystem for Fake {
    fn find_claude(&self) -> Option<PathBuf> {
        (*self.installed.lock().unwrap()).then(|| PathBuf::from("/fake/claude"))
    }
    fn signed_in(&self) -> bool {
        *self.signed_in.lock().unwrap()
    }
    fn login(
        &self,
        _program: PathBuf,
        mut cancel: watch::Receiver<bool>,
        mut on_url: Box<dyn FnMut(String) + Send>,
    ) -> BoxFuture<'_, LoginEnd> {
        Box::pin(async move {
            self.logins.fetch_add(1, Ordering::SeqCst);
            on_url(AUTH_URL.to_string());
            match self.login_plan {
                LoginPlan::Succeed => {
                    if self.writes_record {
                        *self.signed_in.lock().unwrap() = true;
                    }
                    if let Some(after) = &self.after_login {
                        *self.last.lock().unwrap() = Some(after.clone());
                    }
                    LoginEnd::Succeeded
                }
                LoginPlan::Fail(kind) => LoginEnd::Failed(ConnectFailure { kind, detail: None }),
                LoginPlan::WaitForCancel => {
                    while !*cancel.borrow() {
                        if cancel.changed().await.is_err() {
                            break;
                        }
                    }
                    LoginEnd::Canceled
                }
            }
        })
    }
    fn open_url(&self, url: &str) -> std::io::Result<()> {
        self.opened.lock().unwrap().push(url.to_string());
        Ok(())
    }
    fn connected(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.connects.fetch_add(1, Ordering::SeqCst);
            if self.connected_hangs {
                std::future::pending::<()>().await;
            }
        })
    }
    fn changed(&self, state: &ConnectState) {
        self.states.lock().unwrap().push(state.clone());
    }
    fn last_account(&self) -> Option<LastAccount> {
        self.last.lock().unwrap().clone()
    }
}

fn account(user: &str) -> LastAccount {
    LastAccount {
        keys: vec![AccountKey::new("org", Some(user))],
        email: Some(format!("{user}@example.com")),
    }
}

/// #687：「上次」以点下去那一刻为准——登录中调度认出了新账号也不变；只在刚登上时给，看过就丢
#[tokio::test]
async fn prior_account_is_taken_when_clicked() {
    let mut fake = Fake::new(true, false, LoginPlan::Succeed);
    *fake.last.get_mut().unwrap() = Some(account("old"));
    fake.after_login = Some(account("new"));
    let c = Connector::new(fake);
    assert_eq!(c.prior(), None, "没登录过");
    assert_eq!(c.start(), ConnectStart::Started);
    assert_eq!(settle(&c).await, ConnectState::SignedIn);
    assert_eq!(c.prior(), Some(account("old")));
    c.seen();
    assert_eq!(c.prior(), None, "看过就丢");

    // 第一次登录：点下去时不知道上次的账号
    let c = Connector::new(Fake::new(true, false, LoginPlan::Succeed));
    c.start();
    assert_eq!(settle(&c).await, ConnectState::SignedIn);
    assert_eq!(c.prior(), None);

    // 没登上（失败）：不给
    let mut fake = Fake::new(true, false, LoginPlan::Fail(FailureKind::LoginDenied));
    *fake.last.get_mut().unwrap() = Some(account("old"));
    let c = Connector::new(fake);
    c.start();
    assert!(matches!(settle(&c).await, ConnectState::Failed(_)));
    assert_eq!(c.prior(), None);
}

/// 等登录跑完（不在等授权、不在取首轮用量）
async fn settle<S: ConnectSystem>(c: &Connector<S>) -> ConnectState {
    for _ in 0..500 {
        tokio::task::yield_now().await;
        tokio::time::sleep(Duration::from_millis(2)).await;
        let state = c.state();
        if !state.in_flight() && !c.running() {
            return state;
        }
    }
    panic!("登录一直没跑完：{:?}", c.state());
}

/// 找不到 Claude Code：不替用户装，什么都不动（调用方让调度再认一次）
#[tokio::test]
async fn not_found_does_nothing() {
    let c = Connector::new(Fake::new(false, false, LoginPlan::Succeed));
    assert_eq!(c.start(), ConnectStart::NotFound);
    assert_eq!(c.state(), ConnectState::Idle);
    assert!(!c.running());
    assert_eq!(c.sys.logins.load(Ordering::SeqCst), 0);
    assert!(c.sys.states.lock().unwrap().is_empty());
}

/// 等授权 → 拿到地址（打开浏览器、可再打开）→ 登上（取一次用量）→ 「已登录为」，看过后回到 Idle
#[tokio::test]
async fn login_then_fetch_then_signed_in_until_seen() {
    let c = Connector::new(Fake::new(true, false, LoginPlan::Succeed));
    assert_eq!(c.start(), ConnectStart::Started);
    assert_eq!(settle(&c).await, ConnectState::SignedIn);
    assert_eq!(
        *c.sys.states.lock().unwrap(),
        vec![
            ConnectState::Waiting { reopen: false },
            ConnectState::Waiting { reopen: true },
            ConnectState::Finishing,
            ConnectState::SignedIn,
        ]
    );
    assert_eq!(*c.sys.opened.lock().unwrap(), vec![AUTH_URL.to_string()]);
    assert_eq!(c.sys.connects.load(Ordering::SeqCst), 1);
    assert!(c.reopen().is_err(), "登完了，地址不留");
    c.seen();
    assert_eq!(c.state(), ConnectState::Idle);
    assert_eq!(
        c.sys.states.lock().unwrap().last(),
        Some(&ConnectState::Idle)
    );
    let told = c.sys.states.lock().unwrap().len();
    c.seen();
    assert_eq!(
        c.sys.states.lock().unwrap().len(),
        told,
        "不是 SignedIn 时不动"
    );
}

/// 账号文件里有登录记录（走 API Key、或留着旧账号）也照样登录（#608）
#[tokio::test]
async fn logs_in_even_when_a_record_exists() {
    let c = Connector::new(Fake::new(true, true, LoginPlan::Succeed));
    c.start();
    settle(&c).await;
    assert_eq!(c.sys.logins.load(Ordering::SeqCst), 1);
    assert_eq!(c.sys.connects.load(Ordering::SeqCst), 1);
}

/// 失败留着；「看过了」不清失败
#[tokio::test]
async fn login_failure_is_kept_until_next_click() {
    let c = Connector::new(Fake::new(
        true,
        false,
        LoginPlan::Fail(FailureKind::LoginDenied),
    ));
    c.start();
    let failed = settle(&c).await;
    assert!(matches!(&failed, ConnectState::Failed(f) if f.kind == FailureKind::LoginDenied));
    c.seen();
    assert_eq!(c.state(), failed);
    // 再点从头再走
    assert_eq!(c.start(), ConnectStart::Started);
    settle(&c).await;
    assert_eq!(c.sys.logins.load(Ordering::SeqCst), 2);
}

/// 退出码 0 但登录记录没写下：按登录失败，不取用量
#[tokio::test]
async fn login_without_record_is_a_failure() {
    let mut fake = Fake::new(true, false, LoginPlan::Succeed);
    fake.writes_record = false;
    let c = Connector::new(fake);
    c.start();
    assert!(matches!(settle(&c).await, ConnectState::Failed(f) if f.kind == FailureKind::Login));
    assert_eq!(c.sys.connects.load(Ordering::SeqCst), 0);
}

/// 等授权时：再打开同一个地址；同一时刻只有一个登录；在 Sophia 里点取消回到点之前的样子（不算失败）
#[tokio::test]
async fn waiting_can_reopen_and_cancel_back_to_before() {
    let c = Connector::new(Fake::new(
        true,
        false,
        LoginPlan::Fail(FailureKind::LoginTimeout),
    ));
    c.start();
    let before = settle(&c).await;
    assert!(matches!(before, ConnectState::Failed(_)));

    let c = Connector {
        sys: Arc::new(Fake::new(true, false, LoginPlan::WaitForCancel)),
        inner: Arc::clone(&c.inner),
    };
    assert_eq!(c.start(), ConnectStart::Started);
    for _ in 0..200 {
        if c.state() == (ConnectState::Waiting { reopen: true }) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(c.state(), ConnectState::Waiting { reopen: true });
    assert_eq!(c.start(), ConnectStart::Busy);
    c.reopen().unwrap();
    assert_eq!(
        c.sys.opened.lock().unwrap().len(),
        2,
        "打开一次 + 再打开一次"
    );
    c.cancel();
    assert_eq!(settle(&c).await, before, "回到点之前的样子");
    assert_eq!(c.sys.connects.load(Ordering::SeqCst), 0);
}

/// 连续点两次（托盘与用量页先后点、或回话后马上再点）：后台任务还没把状态写成「等授权」，
/// 第二次也回 Busy，只起一条流程
#[tokio::test]
async fn second_start_is_busy_even_before_the_flow_runs() {
    let c = Connector::new(Fake::new(true, true, LoginPlan::Succeed));
    assert_eq!(c.start(), ConnectStart::Started);
    assert_eq!(c.state(), ConnectState::Idle, "后台任务还没跑");
    assert_eq!(c.start(), ConnectStart::Busy);
    settle(&c).await;
    assert_eq!(c.sys.connects.load(Ordering::SeqCst), 1, "只取了一次");
    // 跑完之后可以再点
    assert_eq!(c.start(), ConnectStart::Started);
    settle(&c).await;
}

/// 第二次点不会顶掉第一条流程的取消开关：第一条照常等授权，不被当成取消
#[tokio::test]
async fn second_start_does_not_cancel_the_first_flow() {
    let c = Connector::new(Fake::new(true, false, LoginPlan::WaitForCancel));
    assert_eq!(c.start(), ConnectStart::Started);
    assert_eq!(c.start(), ConnectStart::Busy);
    for _ in 0..200 {
        if c.state() == (ConnectState::Waiting { reopen: true }) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(
        c.state(),
        ConnectState::Waiting { reopen: true },
        "第一条还在等授权"
    );
    assert_eq!(c.sys.logins.load(Ordering::SeqCst), 1);
    c.cancel();
    assert_eq!(settle(&c).await, ConnectState::Idle);
}

/// Sophia 退出：给正在等授权的登录发取消，流程按取消收尾、回到点之前
#[tokio::test]
async fn shutdown_cancels_a_waiting_login() {
    let c = Connector::new(Fake::new(true, false, LoginPlan::WaitForCancel));
    assert_eq!(c.start(), ConnectStart::Started);
    for _ in 0..200 {
        if c.state() == (ConnectState::Waiting { reopen: true }) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    c.shutdown();
    assert_eq!(settle(&c).await, ConnectState::Idle);
    assert_eq!(c.sys.connects.load(Ordering::SeqCst), 0);
}

/// 登录成功后等首轮取数有上限：到点也算登上、交给调度；这一段「取消」不起作用，界面也不给「取消」
#[tokio::test(start_paused = true)]
async fn first_fetch_after_login_is_capped_and_not_cancelable() {
    let mut fake = Fake::new(true, false, LoginPlan::Succeed);
    fake.connected_hangs = true;
    let c = Connector::new(fake);
    assert_eq!(c.start(), ConnectStart::Started);
    for _ in 0..200 {
        if c.state() == ConnectState::Finishing {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(c.state(), ConnectState::Finishing);
    c.cancel();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(c.state(), ConnectState::Finishing, "取消不起作用");
    tokio::time::sleep(CONNECTED_LIMIT).await;
    assert_eq!(settle(&c).await, ConnectState::SignedIn, "到点算登上");
    assert_eq!(c.sys.connects.load(Ordering::SeqCst), 1);
}
