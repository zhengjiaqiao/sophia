//! 用量探测的基础设施（T5）：找 `claude` / `codex` 可执行文件、不读令牌地判断是否已登录、
//! 在 Sophia 自己的空目录里隔离起一次进程做问答式探测。本模块只管「干净地跑一次」，
//! 不解析响应、不知道 R4 的窗口归一——那是 `usage::claude` / `usage::codex`（T6）的事。
//!
//! 规格见 `docs/specs/2026-09-26-menubar-usage.md` R5、R8，设计第 1、2 节。
pub mod claude;
pub mod codex;
pub mod connect;
pub mod identity;
pub mod last_account;
pub mod plan;
pub mod probe;
pub mod scheduler;
pub mod watched;

pub use claude::fetch_get_usage;
pub use codex::{fetch_app_server, read_rollout};
pub use probe::{ProbeError, ProbeOutput, ProbeSpec};

use sophia_core::usage::{FailReason, ParseFailure};
use std::collections::HashSet;
use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};

/// 取数失败的种类（T6）：调用方（T7 调度）据此决定 `UsageStatus`；[`FetchError::fail_reason`] 给出原因种类，
/// [`FetchError::reason`] 把它翻成给人看的一句话（R7「写成人话，不写错误码」）。
#[derive(Debug)]
pub enum FetchError {
    /// 没找到可执行文件（R5）
    NotInstalled,
    /// 没有登录（R5）：这一步在起进程之前就会拦住，调用方不会看到真的 spawn 发生
    NotSignedIn,
    /// 到超时都没等到匹配的那一行（R8：`get_usage` 20 秒、`app-server` 15 秒）
    Timeout,
    /// 起进程本身失败、准备探测目录失败、或读写管道出的错（不是超时）
    Spawn(String),
    /// 拿到了回复但解析不出来：控制请求报错、限流、鉴权失败、字段对不上（R2、R7）
    Failed(ParseFailure),
}

impl FetchError {
    /// 失败原因的种类：状态里只存它，界面上的句子在显示时按当前语言取（`FailReason::text`）
    pub fn fail_reason(&self) -> FailReason {
        match self {
            FetchError::NotInstalled => FailReason::NotInstalled,
            FetchError::NotSignedIn => FailReason::NotSignedIn,
            FetchError::Timeout => FailReason::Timeout,
            FetchError::Spawn(_) => FailReason::SpawnFailed,
            FetchError::Failed(ParseFailure::NoPlanLimits) => FailReason::NoPlanLimits,
            FetchError::Failed(ParseFailure::AuthRequired) => FailReason::AuthRequired,
            FetchError::Failed(ParseFailure::RateLimited { .. }) => FailReason::RateLimited,
            FetchError::Failed(ParseFailure::Unsupported) => FailReason::Unsupported,
            FetchError::Failed(ParseFailure::Malformed(_)) => FailReason::Malformed,
        }
    }

    /// 给人看的一句话原因（当前语言），不含错误码、不含账号信息（R8）。
    /// `agent_label` 是「Claude Code」或「Codex」，由调用方（各自的 `fetch_*`）传入。
    pub fn reason(&self, agent_label: &str) -> String {
        self.fail_reason().text(agent_label)
    }
}

impl From<ProbeError> for FetchError {
    fn from(err: ProbeError) -> Self {
        match err {
            ProbeError::Timeout { .. } => FetchError::Timeout,
            ProbeError::WorkingDirNotEmpty(dir) => {
                let why = format!("探测目录不是空的: {}", dir.display()); // i18n-exempt: 诊断信息，界面只显示 reason()
                FetchError::Spawn(why)
            }
            ProbeError::Spawn(e) => FetchError::Spawn(e.to_string()),
            ProbeError::Io(e) => FetchError::Spawn(e.to_string()),
        }
    }
}

/// 确保探测目录是空的：这个目录整个归 Sophia 自己管（`claude_probe_dir` / `codex_probe_dir`
/// 底下的那一份），跟 `probe::run_probe`（不知道谁拥有目录、拒绝清空非空目录）不一样——
/// 这里允许清空，但要先确认路径末尾确实是 `owned_tail`（如 `["probe", "claude"]`），
/// 绝不清空传错的路径。目录不存在时什么都不做，交给 `run_probe` 自己创建。
pub(crate) fn ensure_empty_probe_dir(dir: &Path, owned_tail: &[&str]) -> io::Result<()> {
    if !path_ends_with_components(dir, owned_tail) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "refusing to clear a path that is not a probe directory: {}",
                dir.display()
            ),
        ));
    }
    match std::fs::read_dir(dir) {
        Ok(mut entries) => {
            if entries.next().is_some() {
                std::fs::remove_dir_all(dir)?;
                std::fs::create_dir_all(dir)?;
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    Ok(())
}

/// `path` 的路径分量末尾是否恰好是 `tail`（按分量比较，不是字符串 `ends_with`——
/// 参见 CLAUDE.md「`Path::starts_with` 按路径分量比较」，这里是它的镜像）
fn path_ends_with_components(path: &Path, tail: &[&str]) -> bool {
    let components: Vec<_> = path.components().collect();
    if components.len() < tail.len() {
        return false;
    }
    let start = components.len() - tail.len();
    components[start..]
        .iter()
        .zip(tail.iter())
        .all(|(c, t)| c.as_os_str() == OsStr::new(t))
}

/// 修好「`claude auth status` 没等换完的登录凭据存下就退出」的第一个版本（Claude Code 更新日志 2.1.317，
/// anthropics/claude-code#95822）。更早的版本在凭据到期时跑 `auth status` 会把人登出，Sophia 不替它跑（#686）
pub const AUTH_STATUS_FIXED: ClaudeVersion = ClaudeVersion::new(2, 1, 317);

/// 找到的一个 `claude`：路径，与从路径、软链目标、安装目录里的元数据读出的版本（读不出为 None）。
/// 读版本不起进程：`claude --version` 也会读登录凭据，不能为了查版本去碰它（#686）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaudeProgram {
    pub path: PathBuf,
    pub version: Option<ClaudeVersion>,
    /// Claude 桌面应用自带的那份（不是用户自己装的）
    pub bundled: bool,
}

impl ClaudeProgram {
    /// 读得出版本、且早于 [`AUTH_STATUS_FIXED`]：不跑 `auth status`，用量卡片请用户更新（#686）。
    /// 读不出版本的照常跑：认不出安装方式不等于旧
    pub fn outdated(&self) -> bool {
        self.version
            .as_ref()
            .is_some_and(|v| *v < AUTH_STATUS_FIXED)
    }
}

/// 认账号、取数、登录都用的那个 `claude`：[`claude_programs`] 的第一个
pub fn claude_program() -> Option<ClaudeProgram> {
    claude_programs().into_iter().next()
}

/// 所有找到的 `claude`，按 [`rank_claude_programs`] 排好（第一个就是要用的）
pub fn claude_programs() -> Vec<ClaudeProgram> {
    // 解析后的 PATH（登录 shell 的 + 本进程的 + 兜底目录，spec S16）；兜底目录在下面还会再补一次，去重不怕
    let home = crate::runtime::home();
    claude_programs_from(Some(&crate::login_env::resolved_path_os(&home)), &home)
}

/// [`claude_programs`] 的路径
pub fn claude_executables() -> Vec<PathBuf> {
    claude_programs().into_iter().map(|p| p.path).collect()
}

/// [`claude_programs`] 的可注入版本，供测试用假 PATH 和假 HOME
fn claude_programs_from(path_env: Option<&OsStr>, home: &Path) -> Vec<ClaudeProgram> {
    let desktop_root = desktop_claude_root(home);
    let mut programs: Vec<ClaudeProgram> = claude_executables_from(path_env, home)
        .into_iter()
        .map(|path| ClaudeProgram {
            version: claude_version(&path),
            bundled: path.starts_with(&desktop_root),
            path,
        })
        .collect();
    rank_claude_programs(&mut programs);
    programs
}

/// 本机常有好几个 `claude`（PATH 里的、`~/.local/bin` 链到的 `versions/<版本>`、桌面应用自带的）：用哪一个（#686）。
///
/// 桌面应用自带的原来一律排在最后（#205）：它只是给「命令行不在常见位置」的人兜底，用户在终端里用的是自己装的那份，
/// Sophia 认账号、取数也跟着用它。现在仍让用户自己装的优先，只有它确定有缺陷（读得出版本、早于 [`AUTH_STATUS_FIXED`]）
/// 时才改用修过的那份——用户终端里停在旧版、桌面应用自带的更新，正是产品负责人那台的情形。分四档：
/// 1. 用户自己装的、读得出版本且修过的，按版本从高到低；
/// 2. 用户自己装的、读不出版本的（npm 的包装脚本、认不出的装法）：照以前用，不当旧版；
/// 3. 桌面应用自带的、修过的，按版本从高到低；
/// 4. 读得出版本、早于它的（不论谁装的），按版本从高到低：确定有缺陷，选中时不跑 `auth status`。
///
/// 同档同版本保持找到的顺序（PATH 在前）
fn rank_claude_programs(programs: &mut [ClaudeProgram]) {
    let tier = |p: &ClaudeProgram| match (&p.version, p.bundled) {
        (Some(v), _) if *v < AUTH_STATUS_FIXED => 3,
        (Some(_), false) => 0,
        (None, false) => 1,
        (_, true) => 2,
    };
    programs.sort_by(|a, b| {
        tier(a)
            .cmp(&tier(b))
            .then_with(|| b.version.cmp(&a.version))
    });
}

/// 日志里怎么写一个 `claude`（#686）：版本（读不出写 unknown）与路径，主目录写成 `~`（不写用户名）
pub(crate) fn describe_claude(path: &Path) -> String {
    let version = claude_version(path).map_or("unknown".to_owned(), |v| v.to_string());
    format!(
        "{version} at {}",
        home_relative(path, &crate::runtime::home())
    )
}

/// 日志里的路径：主目录下的写成 `~/…`
pub(crate) fn home_relative(path: &Path, home: &Path) -> String {
    match path.strip_prefix(home) {
        Ok(rest) => format!("~/{}", rest.display()),
        Err(_) => path.display().to_string(),
    }
}

/// 往上最多看几层目录找版本：桌面应用自带的那份在 `<版本>/<hash>/claude.app/Contents/MacOS/claude`，要 6 层
const VERSION_LOOKUP_DEPTH: usize = 8;

/// 从路径读 `claude` 的版本，不起进程。先跟随软链到真实文件，再从它往上找：
/// - `package.json` 的 `name` 是 `@anthropic-ai/claude-code…`（npm 装的）就用它的 `version`；
/// - 目录或文件名本身是版本号：`~/.local/share/claude/versions/2.1.312`（官方安装脚本）、桌面应用的
///   `claude-code/2.1.346/…`、Homebrew 的 `Caskroom/claude-code/2.1.312/claude`、`Cellar/…/2.1.312_1/…`。
///
/// 都没有时，看真实文件旁边的 `node_modules/@anthropic-ai/claude-code/package.json`（`~/.claude/local/claude`
/// 这种包装脚本）。还读不出就是 None
pub(crate) fn claude_version(path: &Path) -> Option<ClaudeVersion> {
    let real = std::fs::canonicalize(path).ok()?;
    for dir in real.ancestors().take(VERSION_LOOKUP_DEPTH) {
        if let Some(v) = package_version(&dir.join("package.json")) {
            return Some(v);
        }
        let name = dir.file_name().and_then(OsStr::to_str);
        // Homebrew 的修订号（`2.1.312_1`）不算版本的一部分
        if let Some(v) = name.and_then(|n| ClaudeVersion::parse(n.split('_').next()?)) {
            return Some(v);
        }
    }
    package_version(
        &real
            .parent()?
            .join("node_modules/@anthropic-ai/claude-code/package.json"),
    )
}

/// Claude Code 的 npm 包的 `package.json` 里的版本；不是这个包（名字对不上）、读不出为 None
fn package_version(path: &Path) -> Option<ClaudeVersion> {
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let name = value.get("name")?.as_str()?;
    if !name.starts_with("@anthropic-ai/claude-code") {
        return None;
    }
    ClaudeVersion::parse(value.get("version")?.as_str()?)
}

/// PATH（进程看到的）与几个常见安装位置里找 `claude`，顺序：PATH → `~/.local/bin/claude` →
/// `~/.claude/local/claude` → `/opt/homebrew/bin/claude` → `/usr/local/bin/claude`；macOS 上最后再补
/// Claude 桌面应用自带的那份（见 [`desktop_claude_executables`]）。
/// 只留存在且可执行的，按上面的顺序去重。用哪一个不按这个顺序，见 [`rank_claude_programs`]。
///
/// 之所以要这些兜底位置：从 Dock 启动的 App 拿到的是登录时的最小 PATH，不是终端登录 shell 的
/// PATH（spec 风险「从 Dock 启动时找不到程序」）。
fn claude_executables_from(path_env: Option<&OsStr>, home: &Path) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(paths) = path_env {
        candidates.extend(std::env::split_paths(paths).map(|dir| dir.join("claude")));
    }
    candidates.push(home.join(".local").join("bin").join("claude"));
    candidates.push(home.join(".claude").join("local").join("claude"));
    candidates.push(PathBuf::from("/opt/homebrew/bin/claude"));
    candidates.push(PathBuf::from("/usr/local/bin/claude"));

    let mut seen = HashSet::new();
    #[allow(unused_mut)] // 非 macOS 上下面那段被 cfg 掉，不再需要 mut
    let mut found: Vec<PathBuf> = candidates
        .into_iter()
        .filter(|p| seen.insert(p.clone())) // 按首次出现的顺序去重
        .filter(|p| is_executable_file(p))
        .collect();
    // 桌面应用自带的找在最后（只给用户自己装的兜底，见 `rank_claude_programs`）；每次现找，不缓存（桌面应用升级会删旧版本）
    #[cfg(target_os = "macos")]
    for p in desktop_claude_executables(home) {
        if seen.insert(p.clone()) {
            found.push(p);
        }
    }
    found
}

/// Claude 桌面应用放自带 Claude Code 的目录（[`desktop_claude_executables`]）
fn desktop_claude_root(home: &Path) -> PathBuf {
    home.join("Library")
        .join("Application Support")
        .join("Claude")
        .join("claude-code")
}

/// Claude 桌面应用自带的 Claude Code（macOS）：
/// `~/Library/Application Support/Claude/claude-code/<版本>/<12位十六进制>/claude.app/Contents/MacOS/claude`，
/// 兼容旧布局 `claude-code/<版本>/claude.app/Contents/MacOS/claude`。
///
/// 版本按语义版本从高到低，每个版本至多一个：新布局只认带 `.verified` 标记文件的子目录（没标记＝
/// 还没下载校验完），多个时取 `.verified` 修改时间最新的；程序文件必须可执行。
/// 不碰同级的 `claude-code-vm`（那是给虚拟机用的）。
#[cfg(target_os = "macos")]
fn desktop_claude_executables(home: &Path) -> Vec<PathBuf> {
    const EXE: [&str; 4] = ["claude.app", "Contents", "MacOS", "claude"];
    let root = desktop_claude_root(home);
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut versions: Vec<(ClaudeVersion, PathBuf)> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let version = ClaudeVersion::parse(e.file_name().to_str()?)?;
            Some((version, e.path()))
        })
        .collect();
    versions.sort_by(|a, b| b.0.cmp(&a.0));

    versions
        .into_iter()
        .filter_map(|(_, dir)| {
            // 新布局：<版本>/<12 位十六进制>/，按 .verified 修改时间从新到旧
            let mut hashed: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&dir)
                .ok()?
                .flatten()
                .filter(|e| {
                    e.file_name()
                        .to_str()
                        .is_some_and(|n| n.len() == 12 && n.bytes().all(|b| b.is_ascii_hexdigit()))
                })
                .filter_map(|e| {
                    let mtime = std::fs::metadata(e.path().join(".verified"))
                        .ok()
                        .filter(|m| m.is_file())?
                        .modified()
                        .ok()?;
                    Some((mtime, e.path()))
                })
                .collect();
            hashed.sort_by(|a, b| b.cmp(a)); // 同一时刻再按目录名定先后，结果稳定
            hashed
                .into_iter()
                .map(|(_, sub)| sub)
                .chain(std::iter::once(dir)) // 旧布局：程序直接在版本目录下
                .map(|base| EXE.iter().fold(base, |p, part| p.join(part)))
                .find(|p| is_executable_file(p))
        })
        .collect()
}

/// Claude Code 的语义版本（`主.次.修订[-预发布]`）：桌面应用的版本目录名、官方安装脚本的 `versions/<版本>`、
/// npm 包的 `version` 都是这个写法。预发布排在同号正式版之前；解析不了的（不是版本号）为 None
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct ClaudeVersion {
    core: (u64, u64, u64),
    /// 正式版为 true，比同号预发布大
    release: bool,
    pre: String,
}

impl ClaudeVersion {
    pub const fn new(major: u64, minor: u64, patch: u64) -> Self {
        Self {
            core: (major, minor, patch),
            release: true,
            pre: String::new(),
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        let name = name.split('+').next()?; // 丢掉构建元数据
        let (core, pre) = match name.split_once('-') {
            Some((core, pre)) => (core, Some(pre)),
            None => (name, None),
        };
        let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
        let core = (parts.next()??, parts.next()??, parts.next()??);
        if parts.next().is_some() {
            return None;
        }
        Some(Self {
            core,
            release: pre.is_none(),
            pre: pre.unwrap_or_default().to_owned(),
        })
    }
}

impl std::fmt::Display for ClaudeVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let (major, minor, patch) = self.core;
        write!(f, "{major}.{minor}.{patch}")?;
        if !self.release {
            write!(f, "-{}", self.pre)?;
        }
        Ok(())
    }
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false; // 不存在，或坏软链——metadata 跟随软链，符合「找得到能跑的程序」的意图
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// 找 `codex`：直接复用 `runtime::codex_executables()` 的顺序（桌面应用包内 → PATH → `~/.local/bin`），
/// 不另写一份（spec 设计第 1 节明确要求）
pub fn codex_executables() -> Vec<PathBuf> {
    crate::runtime::codex_executables()
}

/// Claude 是否已登录（R5）：只看 `~/.claude.json`（或 `CLAUDE_CONFIG_DIR` 指向目录下的同名文件）
/// 顶层有没有 `oauthAccount` 键、且它是个非空对象。只判断这一个键在不在，不读值、不存、不打日志（R8）。
///
/// `config_dir` 对应环境变量 `CLAUDE_CONFIG_DIR`：调用方按自己看到的环境解析好再传进来，
/// 这里不直接读 `std::env`，测试才能用临时目录，不用碰真实进程环境。
pub fn claude_signed_in(home: &Path, config_dir: Option<&Path>) -> bool {
    let path = config_dir.unwrap_or(home).join(".claude.json");
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    matches!(value.get("oauthAccount"), Some(v) if v.is_object())
}

/// Codex 是否已登录（R5）：`$CODEX_HOME/auth.json` 指向一个存在的普通文件；不读内容（R8）。
///
/// 这里要的正是「目标在不在」，所以用跟随软链的 `Path::is_file()`（CLAUDE.md「Claude 常犯的错」里的
/// 那条例外）：auth.json 链到别处的真实文件算登录了，坏链不算（2026-09-29 独立验证指出原来用 lstat
/// 会把软链判成没登录）。
pub fn codex_signed_in(codex_home: &Path) -> bool {
    // 跟随软链（auth.json 链到别处的真实文件也算登录了）；坏链、目录不算
    codex_home.join("auth.json").is_file()
}

/// 用量看的是哪个账号：登录判断、会话记录、探测子进程都从这里取路径。
///
/// 平时是真实环境（`HOME`、`CLAUDE_CONFIG_DIR`、`CODEX_HOME`）；调试版指定了测试主目录
/// （`SOPHIA_TEST_HOME`）时一律以它为准，探测子进程的 HOME、CODEX_HOME 也换成它，
/// 不去问真实账号（否则测试环境里的用量页显示的是开发者本人的额度）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    /// Claude 的 `.claude.json` 默认在这里
    pub home: PathBuf,
    /// 用户设过 `CLAUDE_CONFIG_DIR` 时以它为准
    pub claude_config_dir: Option<PathBuf>,
    /// Codex 的 `auth.json` 与会话记录所在目录
    pub codex_home: PathBuf,
    /// 要带给 `codex` 子进程的 `CODEX_HOME`；`None`＝不带（用它自己的默认）
    pub codex_home_env: Option<String>,
    /// 探测子进程的 HOME 要换成它；`None`＝沿用本进程的环境
    child_home: Option<PathBuf>,
}

impl Account {
    /// 真实环境
    pub fn real() -> Self {
        // `CODEX_HOME`、`CLAUDE_CONFIG_DIR`：本进程的环境优先，没有再看登录 shell 问到的（spec S16）
        let claude_config_dir = std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .or_else(|| {
                (!crate::runtime::test_home_active())
                    .then(|| {
                        crate::login_env::current()?
                            .claude_config_dir
                            .map(PathBuf::from)
                    })
                    .flatten()
            });
        Self {
            home: crate::runtime::home(),
            claude_config_dir,
            codex_home: crate::runtime::codex_home(),
            codex_home_env: crate::runtime::codex_home_env(),
            child_home: None,
        }
    }

    /// 以 `home` 为主目录的账号：不看用户环境里的 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`。
    /// Claude 的配置目录定为 `<home>/.claude`，并作为 `CLAUDE_CONFIG_DIR` 带给子进程（登录、探测）：
    /// Claude Code 只在设了它时给钥匙串条目名加后缀（#218【源码】），不带的话在测试主目录里连一次就会改写
    /// 真实的「Claude Code-credentials」。相应地 `.claude.json` 在 `<home>/.claude/` 下（同 Claude Code 的做法）
    pub fn in_home(home: &Path) -> Self {
        let codex_home = home.join(".codex");
        Self {
            home: home.to_path_buf(),
            claude_config_dir: Some(home.join(".claude")),
            codex_home_env: Some(codex_home.to_string_lossy().into_owned()),
            codex_home,
            child_home: Some(home.to_path_buf()),
        }
    }

    pub fn claude_signed_in(&self) -> bool {
        claude_signed_in(&self.home, self.claude_config_dir.as_deref())
    }

    pub fn codex_signed_in(&self) -> bool {
        codex_signed_in(&self.codex_home)
    }

    /// 探测子进程的父环境：`None`＝用本进程的环境；测试主目录时是本进程环境把 HOME 换掉
    /// （`probe` 只从中取白名单变量，CLAUDE_CONFIG_DIR、CODEX_HOME 这类本来就不带）
    pub fn probe_parent_env(&self) -> Option<Vec<(String, String)>> {
        let home = self.child_home.as_ref()?;
        let mut env: Vec<(String, String)> =
            std::env::vars().filter(|(k, _)| k != "HOME").collect();
        env.push(("HOME".to_owned(), home.to_string_lossy().into_owned()));
        Some(env)
    }
}

/// 探测用的空目录：`<base>/probe/claude`。`base` 是 Sophia 的应用支持目录，由调用方传入；
/// 这里只算路径，不创建、不校验是否为空——那是 `probe::run_probe` 的事
pub fn claude_probe_dir(base: &Path) -> PathBuf {
    base.join("probe").join("claude")
}

/// 探测用的空目录：`<base>/probe/codex`，同 [`claude_probe_dir`]
pub fn codex_probe_dir(base: &Path) -> PathBuf {
    base.join("probe").join("codex")
}

/// 探测测试共用的假程序
#[cfg(test)]
pub(crate) mod test_support {
    use std::path::Path;

    /// 写一个可执行的假程序：同生产代码写 `BROWSER` 小脚本的那一份（[`super::connect::write_private_executable`]），
    /// 写盘和 chmod 交给子进程 `/bin/sh` 做，本进程从不持有它的写句柄。本进程自己写完立刻 exec，Linux 上别的
    /// 测试线程同时起子进程会继承这个写句柄，exec 偶发 ETXTBSY（Text file busy），见 `login_env` 的测试
    pub(crate) fn write_executable(path: &Path, contents: &str) {
        super::connect::write_private_executable(path, contents)
            .unwrap_or_else(|e| panic!("write {}: {e}", path.display()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn make_executable(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// PATH 里的两个目录，第一个没有 claude、第二个有；home 的兜底位置也有一个；
    /// 顺序应该是 PATH 命中的那个在前，兜底在后；不可执行、不存在的候选被跳过；
    /// 重复出现的路径（PATH 里有两个相同目录）只算一次
    #[test]
    fn claude_executables_follows_order_and_dedupes() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let path_dir_empty = root.join("bin-empty");
        let path_dir_hit = root.join("bin-hit");
        std::fs::create_dir_all(&path_dir_empty).unwrap();
        make_executable(&path_dir_hit.join("claude"));
        let home = root.join("home");
        make_executable(&home.join(".local").join("bin").join("claude"));
        // 不可执行的候选（.claude/local）：应当被跳过
        std::fs::create_dir_all(home.join(".claude").join("local")).unwrap();
        std::fs::write(home.join(".claude").join("local").join("claude"), "no-exec").unwrap();

        let path_env =
            std::env::join_paths([&path_dir_empty, &path_dir_hit, &path_dir_hit]).unwrap();
        let found = claude_executables_from(Some(path_env.as_os_str()), &home);

        assert_eq!(
            found,
            vec![
                path_dir_hit.join("claude"),
                home.join(".local").join("bin").join("claude")
            ]
        );
    }

    #[test]
    fn claude_executables_empty_when_nothing_found() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        std::fs::create_dir_all(&home).unwrap();
        assert!(claude_executables_from(None, &home).is_empty());
    }

    /// 在 `home` 下搭桌面应用的版本目录；`hash` 为 `Some` 是新布局（`<版本>/<hash>/`），`None` 是旧布局。
    /// 返回程序路径，`verified` 为真时写 `.verified`，`exec` 为假时程序不可执行
    #[cfg(target_os = "macos")]
    fn desktop_exe(
        home: &Path,
        dir: &str,
        version: &str,
        hash: Option<&str>,
        verified: bool,
        exec: bool,
    ) -> PathBuf {
        let mut base = home
            .join("Library/Application Support/Claude")
            .join(dir)
            .join(version);
        if let Some(h) = hash {
            base = base.join(h);
        }
        let exe = base.join("claude.app/Contents/MacOS/claude");
        make_executable(&exe);
        if !exec {
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        if verified {
            std::fs::write(base.join(".verified"), "").unwrap();
        }
        exe
    }

    /// 桌面应用自带的那份排在 PATH 与兜底位置之后；版本按语义版本而不是字符串排（1.10 > 1.9）
    #[cfg(target_os = "macos")]
    #[test]
    fn desktop_claude_comes_last_and_versions_sort_semantically() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let local = home.join(".local").join("bin").join("claude");
        make_executable(&local);
        let v9 = desktop_exe(
            &home,
            "claude-code",
            "1.9.0",
            Some("aaaaaaaaaaaa"),
            true,
            true,
        );
        let v10 = desktop_exe(
            &home,
            "claude-code",
            "1.10.0",
            Some("bbbbbbbbbbbb"),
            true,
            true,
        );
        let pre = desktop_exe(
            &home,
            "claude-code",
            "1.10.0-beta.1",
            Some("cccccccccccc"),
            true,
            true,
        );
        // 不是版本号的目录被跳过
        desktop_exe(
            &home,
            "claude-code",
            "latest",
            Some("dddddddddddd"),
            true,
            true,
        );

        assert_eq!(
            claude_executables_from(None, &home),
            vec![local, v10, pre, v9]
        );
    }

    /// 同一版本只认带 `.verified` 的子目录，多个时取 `.verified` 修改时间最新的
    #[cfg(target_os = "macos")]
    #[test]
    fn desktop_claude_needs_verified_and_picks_newest() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let old = desktop_exe(
            &home,
            "claude-code",
            "2.0.0",
            Some("aaaaaaaaaaaa"),
            true,
            true,
        );
        let new = desktop_exe(
            &home,
            "claude-code",
            "2.0.0",
            Some("bbbbbbbbbbbb"),
            true,
            true,
        );
        // 没有 .verified 的不认，即使目录最新
        desktop_exe(
            &home,
            "claude-code",
            "2.0.0",
            Some("cccccccccccc"),
            false,
            true,
        );
        // 目录名不是 12 位十六进制的不认
        desktop_exe(
            &home,
            "claude-code",
            "2.0.0",
            Some("zzzzzzzzzzzz"),
            true,
            true,
        );
        let t = std::time::SystemTime::now();
        let set_mtime = |exe: &Path, ago: u64| {
            let verified = exe.ancestors().nth(4).unwrap().join(".verified");
            std::fs::File::options()
                .write(true)
                .open(verified)
                .unwrap()
                .set_modified(t - std::time::Duration::from_secs(ago))
                .unwrap();
        };
        set_mtime(&old, 100);
        set_mtime(&new, 10);

        assert_eq!(claude_executables_from(None, &home), vec![new]);
    }

    /// 只有没标记的子目录：整个版本不认
    #[cfg(target_os = "macos")]
    #[test]
    fn desktop_claude_without_verified_is_ignored() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        desktop_exe(
            &home,
            "claude-code",
            "2.0.0",
            Some("aaaaaaaaaaaa"),
            false,
            true,
        );
        assert!(claude_executables_from(None, &home).is_empty());
    }

    /// 旧布局（`<版本>/claude.app/...`）也认；最高版本不可执行时落到下一个版本
    #[cfg(target_os = "macos")]
    #[test]
    fn desktop_claude_supports_old_layout_and_skips_non_executable() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let old_layout = desktop_exe(&home, "claude-code", "1.5.0", None, false, true);
        desktop_exe(
            &home,
            "claude-code",
            "1.6.0",
            Some("aaaaaaaaaaaa"),
            true,
            false,
        );

        assert_eq!(claude_executables_from(None, &home), vec![old_layout]);
    }

    /// `claude-code-vm` 是虚拟机用的那份，不碰
    #[cfg(target_os = "macos")]
    #[test]
    fn desktop_claude_ignores_claude_code_vm() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        desktop_exe(
            &home,
            "claude-code-vm",
            "9.9.9",
            Some("aaaaaaaaaaaa"),
            true,
            true,
        );
        desktop_exe(&home, "claude-code-vm", "9.9.9", None, false, true);
        assert!(claude_executables_from(None, &home).is_empty());
    }

    /// 桌面应用升级会删旧版本：每次现找，不缓存
    #[cfg(target_os = "macos")]
    #[test]
    fn desktop_claude_is_looked_up_every_time() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let v1 = desktop_exe(
            &home,
            "claude-code",
            "1.0.0",
            Some("aaaaaaaaaaaa"),
            true,
            true,
        );
        assert_eq!(claude_executables_from(None, &home), vec![v1.clone()]);
        std::fs::remove_dir_all(home.join("Library/Application Support/Claude/claude-code/1.0.0"))
            .unwrap();
        let v2 = desktop_exe(
            &home,
            "claude-code",
            "1.1.0",
            Some("bbbbbbbbbbbb"),
            true,
            true,
        );
        assert_eq!(claude_executables_from(None, &home), vec![v2]);
    }

    fn write_file(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn link(target: &Path, at: &Path) {
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(target, at).unwrap();
    }

    fn v(text: &str) -> Option<ClaudeVersion> {
        ClaudeVersion::parse(text)
    }

    /// 官方安装脚本的 `~/.local/share/claude/versions/<版本>`，供软链指过去
    fn installed_version(home: &Path, version: &str) -> PathBuf {
        let exe = home.join(".local/share/claude/versions").join(version);
        make_executable(&exe);
        exe
    }

    /// #686：版本从路径、软链目标、安装目录里的元数据读，不起进程
    #[test]
    fn claude_version_reads_paths_links_and_package_json() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");

        // 官方安装脚本：~/.local/bin/claude 链到 versions/<版本>
        let local = home.join(".local/bin/claude");
        link(&installed_version(&home, "2.1.312"), &local);
        assert_eq!(claude_version(&local), v("2.1.312"));

        // Homebrew：Caskroom 的版本目录；Cellar 带修订号
        let cask = root.join("Caskroom/claude-code/2.1.320/claude");
        make_executable(&cask);
        assert_eq!(claude_version(&cask), v("2.1.320"));
        let cellar = root.join("Cellar/claude-code/2.1.330_1/bin/claude");
        make_executable(&cellar);
        assert_eq!(claude_version(&cellar), v("2.1.330"));

        // npm：链到包里的入口，看包的 package.json；包外层像版本号的目录（node 的版本）不算
        let package = root.join("node/22.1.0/lib/node_modules/@anthropic-ai/claude-code");
        write_file(
            &package.join("package.json"),
            r#"{"name":"@anthropic-ai/claude-code","version":"2.1.318"}"#,
        );
        make_executable(&package.join("cli.js"));
        let npm = root.join("node/22.1.0/bin/claude");
        link(&package.join("cli.js"), &npm);
        assert_eq!(claude_version(&npm), v("2.1.318"));

        // 包装脚本：~/.claude/local/claude 旁边的 node_modules
        let wrapper = home.join(".claude/local/claude");
        make_executable(&wrapper);
        write_file(
            &home.join(".claude/local/node_modules/@anthropic-ai/claude-code/package.json"),
            r#"{"name":"@anthropic-ai/claude-code","version":"2.1.300"}"#,
        );
        assert_eq!(claude_version(&wrapper), v("2.1.300"));

        // 读不出：普通脚本；别的包的 package.json 不算
        let plain = root.join("project/bin/claude");
        make_executable(&plain);
        write_file(
            &root.join("project/package.json"),
            r#"{"name":"my-project","version":"9.9.9"}"#,
        );
        assert_eq!(claude_version(&plain), None);
    }

    /// #686：用户自己装的里按版本挑——修过的按版本从高到低在前，读不出版本的其次，确定早于 2.1.317 的在后
    #[test]
    fn claude_programs_rank_by_version_with_unknown_in_the_middle() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let unknown = root.join("bin-a/claude");
        make_executable(&unknown);
        let newer = root.join("bin-b/claude");
        link(&installed_version(&home, "2.1.320"), &newer);
        let newest = root.join("bin-c/claude");
        link(&installed_version(&home, "2.1.346"), &newest);
        let fixed = root.join("bin-d/claude");
        link(&installed_version(&home, "2.1.317"), &fixed);
        let old = home.join(".local/bin/claude");
        link(&installed_version(&home, "2.1.312"), &old);
        let oldest = root.join("bin-e/claude");
        link(&installed_version(&home, "2.1.301"), &oldest);

        let dirs = ["bin-e", "bin-a", "bin-b", "bin-d", "bin-c"].map(|d| root.join(d));
        let path_env = std::env::join_paths(dirs).unwrap();
        let programs = claude_programs_from(Some(path_env.as_os_str()), &home);
        let got: Vec<_> = programs
            .iter()
            .map(|p| (p.path.clone(), p.outdated()))
            .collect();
        assert_eq!(
            got,
            vec![
                (newest, false),
                (newer, false),
                (fixed, false),
                (unknown, false),
                (old, true),
                (oldest, true),
            ]
        );
    }

    /// 只有读不出版本的：照原来的顺序（PATH 在前），都不算旧
    #[test]
    fn claude_programs_keep_found_order_when_no_version_is_known() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let first = root.join("bin/claude");
        make_executable(&first);
        let local = home.join(".local/bin/claude");
        make_executable(&local);
        let path_env = std::env::join_paths([root.join("bin")]).unwrap();
        let programs = claude_programs_from(Some(path_env.as_os_str()), &home);
        assert_eq!(
            programs,
            vec![
                ClaudeProgram {
                    path: first,
                    version: None,
                    bundled: false,
                },
                ClaudeProgram {
                    path: local,
                    version: None,
                    bundled: false,
                },
            ]
        );
    }

    /// 用户自己装的优先（#205）：读得出且修过、或读不出版本的，都排在桌面应用自带的更新的那份前面
    #[cfg(target_os = "macos")]
    #[test]
    fn own_install_stays_ahead_of_desktop_unless_known_outdated() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let desktop = desktop_exe(
            &home,
            "claude-code",
            "2.1.346",
            Some("aaaaaaaaaaaa"),
            true,
            true,
        );

        // 读不出版本（npm、Homebrew 等认不出的装法）：照以前用它，不当旧版
        let npm = home.join(".local/bin/claude");
        make_executable(&npm);
        let programs = claude_programs_from(None, &home);
        assert_eq!(programs[0].path, npm);
        assert!(!programs[0].bundled && !programs[0].outdated());
        assert_eq!(programs[1].path, desktop);
        assert!(programs[1].bundled);

        // 修过的（哪怕比桌面应用的旧）：也用它
        std::fs::remove_file(&npm).unwrap();
        link(&installed_version(&home, "2.1.320"), &npm);
        let programs = claude_programs_from(None, &home);
        assert_eq!(programs[0].path, npm);
        assert_eq!(programs[1].path, desktop);
    }

    /// 产品负责人那台（#686）：终端里的 `~/.local/bin/claude` 链到 2.1.312，桌面应用自带 2.1.346——用桌面应用的
    #[cfg(target_os = "macos")]
    #[test]
    fn desktop_claude_wins_when_it_is_newer() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let home = root.join("home");
        let local = home.join(".local/bin/claude");
        link(&installed_version(&home, "2.1.312"), &local);
        let desktop = desktop_exe(
            &home,
            "claude-code",
            "2.1.346",
            Some("aaaaaaaaaaaa"),
            true,
            true,
        );
        let programs = claude_programs_from(None, &home);
        assert_eq!(programs[0].path, desktop);
        assert_eq!(programs[0].version, v("2.1.346"));
        assert!(!programs[0].outdated());
        assert_eq!(programs[1].path, local);
        assert!(programs[1].outdated());
    }

    /// 调试版指定了测试主目录（`SOPHIA_TEST_HOME`）：登录判断、会话记录、探测子进程的 HOME 与
    /// CODEX_HOME 都指向它，不再读真实账号（2026-10-02 截图时发现用量页显示的是真实额度）
    #[test]
    fn account_in_home_points_every_lookup_at_that_home() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let account = Account::in_home(&home);
        assert_eq!(account.home, home);
        assert_eq!(
            account.claude_config_dir,
            Some(home.join(".claude")),
            "测试主目录不跟用户环境里的 CLAUDE_CONFIG_DIR，而是指向测试主目录自己的：子进程（登录、探测）\
             带上它，钥匙串条目名才带后缀，不改写真实的「Claude Code-credentials」"
        );
        assert_eq!(account.codex_home, home.join(".codex"));
        assert_eq!(
            account.codex_home_env.as_deref(),
            Some(home.join(".codex").to_string_lossy().as_ref())
        );
        let env = account
            .probe_parent_env()
            .expect("测试主目录要换掉探测子进程的 HOME");
        let child_home = env
            .iter()
            .find(|(k, _)| k == "HOME")
            .map(|(_, v)| v.as_str());
        assert_eq!(child_home, Some(home.to_string_lossy().as_ref()));
    }

    #[test]
    fn account_in_home_reads_login_from_that_home_only() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let account = Account::in_home(&home);
        assert!(!account.claude_signed_in(), "测试主目录里没登录就是没登录");
        assert!(!account.codex_signed_in());

        // 设了 CLAUDE_CONFIG_DIR 时 Claude Code 把 .claude.json 写在它下面：登录写哪、判断看哪，同一处
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::write(
            home.join(".claude").join(".claude.json"),
            r#"{"oauthAccount":{"accountUuid":"x"}}"#,
        )
        .unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::write(home.join(".codex").join("auth.json"), "{}").unwrap();
        assert!(account.claude_signed_in());
        assert!(account.codex_signed_in());
    }

    #[test]
    fn real_account_keeps_the_process_environment() {
        assert!(Account::real().probe_parent_env().is_none());
    }

    /// spec S16：登录 shell 问到的 `CLAUDE_CONFIG_DIR`、`CODEX_HOME` 只影响真实账号；测试主目录账号不看它
    #[test]
    fn login_shell_dirs_never_leak_into_the_test_home_account() {
        crate::login_env::set_for_test(Some(crate::login_env::LoginEnv {
            path: Some("/fake/bin".into()),
            claude_config_dir: Some("/fake/cc".into()),
            codex_home: Some("/fake/codex".into()),
            ..Default::default()
        }));
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let account = Account::in_home(&home);
        assert_eq!(account.claude_config_dir, Some(home.join(".claude")));
        assert_eq!(account.codex_home, home.join(".codex"));
        crate::login_env::set_for_test(None);
    }

    #[test]
    fn claude_signed_in_true_with_oauth_account_object() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        std::fs::write(
            home.join(".claude.json"),
            r#"{"oauthAccount":{"accountUuid":"x"}}"#,
        )
        .unwrap();
        assert!(claude_signed_in(&home, None));
    }

    #[test]
    fn claude_signed_in_false_when_oauth_account_is_null() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        std::fs::write(home.join(".claude.json"), r#"{"oauthAccount":null}"#).unwrap();
        assert!(!claude_signed_in(&home, None));
    }

    #[test]
    fn claude_signed_in_false_when_key_missing() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        std::fs::write(home.join(".claude.json"), r#"{"other":1}"#).unwrap();
        assert!(!claude_signed_in(&home, None));
    }

    #[test]
    fn claude_signed_in_false_when_json_invalid() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        std::fs::write(home.join(".claude.json"), "not json").unwrap();
        assert!(!claude_signed_in(&home, None));
    }

    #[test]
    fn claude_signed_in_false_when_file_missing() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        assert!(!claude_signed_in(&home, None));
    }

    /// `CLAUDE_CONFIG_DIR` 设置时，认它目录下的 `.claude.json`，不认 HOME 下的那份
    #[test]
    fn claude_signed_in_respects_config_dir_override() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let home = root.join("home");
        let config_dir = root.join("xdg-config").join("claude");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&config_dir).unwrap();
        // HOME 下放一份「已登录」的，config_dir 下放一份「未登录」的：结果应以 config_dir 为准
        std::fs::write(
            home.join(".claude.json"),
            r#"{"oauthAccount":{"accountUuid":"x"}}"#,
        )
        .unwrap();
        std::fs::write(config_dir.join(".claude.json"), r#"{"oauthAccount":null}"#).unwrap();
        assert!(!claude_signed_in(&home, Some(&config_dir)));
    }

    #[test]
    fn codex_signed_in_true_when_auth_json_is_regular_file() {
        let dir = tempfile::tempdir().unwrap();
        let codex_home = dir.path().canonicalize().unwrap();
        std::fs::write(codex_home.join("auth.json"), "{}").unwrap();
        assert!(codex_signed_in(&codex_home));
    }

    /// auth.json 是软链（指向别处的真实文件）也算登录了；坏链不算
    #[test]
    fn codex_signed_in_follows_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let codex_home = dir.path().canonicalize().unwrap();
        std::fs::write(codex_home.join("real-auth.json"), "{}").unwrap();
        std::os::unix::fs::symlink(
            codex_home.join("real-auth.json"),
            codex_home.join("auth.json"),
        )
        .unwrap();
        assert!(codex_signed_in(&codex_home));
        std::fs::remove_file(codex_home.join("real-auth.json")).unwrap();
        assert!(!codex_signed_in(&codex_home), "坏链");
    }

    #[test]
    fn codex_signed_in_false_when_missing() {
        let dir = tempfile::tempdir().unwrap();
        let codex_home = dir.path().canonicalize().unwrap();
        assert!(!codex_signed_in(&codex_home));
    }

    #[test]
    fn codex_signed_in_false_when_auth_json_is_a_directory() {
        let dir = tempfile::tempdir().unwrap();
        let codex_home = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(codex_home.join("auth.json")).unwrap();
        assert!(!codex_signed_in(&codex_home));
    }

    #[test]
    fn probe_dirs_are_under_base_probe() {
        let base = Path::new("/tmp/sophia-support");
        assert_eq!(claude_probe_dir(base), base.join("probe").join("claude"));
        assert_eq!(codex_probe_dir(base), base.join("probe").join("codex"));
    }

    // ---------------- ensure_empty_probe_dir ----------------

    /// 非空探测目录被清空重建；探测目录之外的兄弟文件（同一个 `probe/` 目录下、
    /// 也在 base 目录里）原封不动——绝不波及自己拥有范围之外的东西
    #[test]
    fn ensure_empty_probe_dir_cleans_leftovers_but_leaves_siblings_alone() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().canonicalize().unwrap();
        let claude_dir = claude_probe_dir(&base);
        std::fs::create_dir_all(&claude_dir).unwrap();
        std::fs::write(claude_dir.join("leftover.jsonl"), "上一次没清干净的痕迹").unwrap();

        // 同一个 probe/ 目录下的兄弟：codex_probe_dir，以及 base 目录本身的一个文件
        let codex_dir = codex_probe_dir(&base);
        std::fs::create_dir_all(&codex_dir).unwrap();
        std::fs::write(codex_dir.join("codex-leftover.jsonl"), "别碰我").unwrap();
        std::fs::write(base.join("settings.json"), "别碰我").unwrap();

        ensure_empty_probe_dir(&claude_dir, &["probe", "claude"]).unwrap();

        assert!(claude_dir.is_dir(), "目录本身应该还在，只是空的");
        assert_eq!(std::fs::read_dir(&claude_dir).unwrap().count(), 0);
        assert_eq!(
            std::fs::read_to_string(codex_dir.join("codex-leftover.jsonl")).unwrap(),
            "别碰我"
        );
        assert_eq!(
            std::fs::read_to_string(base.join("settings.json")).unwrap(),
            "别碰我"
        );
    }

    /// 目录不存在时什么都不做（不报错、不创建）：交给 `run_probe` 自己创建
    #[test]
    fn ensure_empty_probe_dir_does_nothing_when_missing() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().canonicalize().unwrap();
        let claude_dir = claude_probe_dir(&base);
        assert!(!claude_dir.exists());

        ensure_empty_probe_dir(&claude_dir, &["probe", "claude"]).unwrap();
        assert!(!claude_dir.exists());
    }

    /// 已经是空目录：什么都不用做，目录还在
    #[test]
    fn ensure_empty_probe_dir_noop_when_already_empty() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().canonicalize().unwrap();
        let claude_dir = claude_probe_dir(&base);
        std::fs::create_dir_all(&claude_dir).unwrap();

        ensure_empty_probe_dir(&claude_dir, &["probe", "claude"]).unwrap();
        assert!(claude_dir.is_dir());
    }

    /// 路径末尾不是 `owned_tail`：拒绝，绝不清空传错的路径
    #[test]
    fn ensure_empty_probe_dir_refuses_path_not_owned() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().canonicalize().unwrap();
        let not_a_probe_dir = base.join("Documents");
        std::fs::create_dir_all(&not_a_probe_dir).unwrap();
        std::fs::write(not_a_probe_dir.join("important.txt"), "别碰我").unwrap();

        let err = ensure_empty_probe_dir(&not_a_probe_dir, &["probe", "claude"]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        assert_eq!(
            std::fs::read_to_string(not_a_probe_dir.join("important.txt")).unwrap(),
            "别碰我"
        );
    }

    // ---------------- FetchError::reason ----------------

    #[test]
    fn fetch_error_reason_is_human_readable_chinese() {
        assert_eq!(FetchError::NotInstalled.reason("Codex"), "没找到 Codex");
        assert_eq!(
            FetchError::Timeout.reason("Claude Code"),
            "Claude Code 没有回应"
        );
        assert_eq!(
            FetchError::Failed(ParseFailure::AuthRequired).reason("Codex"),
            "Codex 的登录过期了：在终端里运行 codex login 重新登录"
        );
        assert_eq!(
            FetchError::Failed(ParseFailure::NoPlanLimits).reason("Claude Code"),
            "这个账号没有订阅额度"
        );
    }

    /// 状态里存的是原因种类，不带句子；每种 FetchError 对到哪一种、出句与 `reason` 一致
    #[test]
    fn fetch_error_maps_to_reason_kind_and_text_matches() {
        let cases = [
            (FetchError::NotInstalled, FailReason::NotInstalled),
            (FetchError::NotSignedIn, FailReason::NotSignedIn),
            (FetchError::Timeout, FailReason::Timeout),
            (FetchError::Spawn("x".into()), FailReason::SpawnFailed),
            (
                FetchError::Failed(ParseFailure::NoPlanLimits),
                FailReason::NoPlanLimits,
            ),
            (
                FetchError::Failed(ParseFailure::AuthRequired),
                FailReason::AuthRequired,
            ),
            (
                FetchError::Failed(ParseFailure::RateLimited { until: None }),
                FailReason::RateLimited,
            ),
            (
                FetchError::Failed(ParseFailure::Malformed("y".into())),
                FailReason::Malformed,
            ),
            (
                FetchError::Failed(ParseFailure::Unsupported),
                FailReason::Unsupported,
            ),
        ];
        for (err, kind) in cases {
            assert_eq!(err.fail_reason(), kind);
            assert_eq!(kind.text("Codex"), err.reason("Codex"));
        }
        assert_eq!(FailReason::Timeout.text("Codex"), "Codex 没有回应");
        assert_eq!(FailReason::SpawnFailed.text("Codex"), "Codex 启动失败");
    }

    /// R8：原因文字里不含错误码、不含账号信息——`Malformed` 携带的诊断文字不直接透出给界面
    #[test]
    fn fetch_error_reason_never_leaks_raw_malformed_text() {
        let reason = FetchError::Failed(ParseFailure::Malformed(
            "accountId=leaked-secret 才是真正的错误细节".to_string(),
        ))
        .reason("Codex");
        assert!(!reason.contains("leaked-secret"));
        assert!(!reason.contains("accountId"));
    }
}
