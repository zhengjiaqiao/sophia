//! 「登录 Claude Code」（票 #208 的「连接 Claude 用量」，#608 改名、去掉安装）的纯逻辑：登录过程处在哪一步、
//! 失败分成哪几种、各种失败对应的话与出口。起进程、计时、取消在 `sophia-gateway::usage::connect`；
//! 这里只看退出码与输出原文下判断，不读令牌、不碰账号。
//!
//! 判断依据是 #218 的真机核对（`docs/research/2026-10-06-claude-connect.md`）：Claude Code 的输出不是公开契约，
//! 匹配不到的一律落到「登录失败 + 原文」，不猜。

/// 等浏览器里授权的上限（分钟）：`claude auth login` 自己不超时（#218 实测 11.5 分钟仍在等），由 Sophia 计
pub const LOGIN_TIMEOUT_MINUTES: u64 = 10;

/// 「安装方法 ↗」打开的官方安装页（https://code.claude.com/docs/en/setup，也写了怎么更新）：没找到 Claude Code、
/// 版本太旧时给。全应用只这一处，前端经 `UsageItemView.install_url` / `ConnectAction::Failed.manual_install` 拿
pub const MANUAL_INSTALL_URL: &str = "https://code.claude.com/docs/en/setup";

/// 失败的种类：决定原因行写哪句、给不给「安装方法 ↗」、「!」详情里补不补 PAC 那一句。
/// 「再试一次」所有失败都给
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureKind {
    /// 授权页带着「取消 / 拒绝」回到本机，或没拿到授权码
    LoginDenied,
    /// 10 分钟内没有完成授权（Sophia 计时）
    LoginTimeout,
    /// 授权之后换令牌时连不上
    LoginNetwork,
    /// 找到的 Claude Code 太旧，没有 `auth login`
    LoginOutdated,
    /// 其余登录失败（服务端拒绝、账号暂停、组织不允许、起不来程序……）
    Login,
}

impl FailureKind {
    /// 原因行那一句（当前语言）
    pub fn text(self) -> String {
        match self {
            FailureKind::LoginDenied => crate::t!("usage.connect.failDenied"),
            FailureKind::LoginTimeout => {
                crate::tn!("usage.connect.failTimeout", LOGIN_TIMEOUT_MINUTES)
            }
            FailureKind::LoginNetwork => crate::t!("usage.connect.failNetwork"),
            FailureKind::LoginOutdated => crate::t!("usage.connect.failOutdated"),
            FailureKind::Login => crate::t!("usage.connect.fail"),
        }
    }

    /// 句后给「安装方法 ↗」：Claude Code 太旧（官方安装页也讲怎么更新）
    pub fn manual_install(self) -> bool {
        self == FailureKind::LoginOutdated
    }

    /// 无法访问 Claude 的服务器：「!」详情里在系统原文后补一句 PAC 的说明
    /// （#208 评论 10-07：VPN 用自动代理时 Sophia 读不到代理）
    pub fn network(self) -> bool {
        self == FailureKind::LoginNetwork
    }
}

/// 一次失败：种类 + 技术原文（挂在句子前的「!」上，停上去看、可复制；复制前照例去隐私）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectFailure {
    pub kind: FailureKind,
    pub detail: Option<String>,
}

impl ConnectFailure {
    /// 带一句技术原文的失败（Sophia 自己判出来的，不是子进程说的）
    pub fn with_detail(kind: FailureKind, detail: impl Into<String>) -> Self {
        Self {
            kind,
            detail: Some(detail.into()),
        }
    }
}

/// 登录过程此刻在哪：托盘与用量页共用一份（同一时刻只有一个登录在跑）
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum ConnectState {
    /// 没在登录：没登录、走 API Key 时原因行右端是「登录 Claude Code」
    #[default]
    Idle,
    /// `claude auth login` 在等浏览器里授权；`reopen`＝拿到了授权页地址，可以「再打开 ↗」
    Waiting { reopen: bool },
    /// 登录成功，在取首轮用量（有上限）：不可取消，取完是 `SignedIn`
    Finishing,
    /// 刚在 Sophia 里登上（#608 画板 B1）：Claude 那一块写「已登录为 邮箱」，离开用量页、托盘收起时回到 Idle
    SignedIn,
    /// 失败：留到下一次点、或登上为止
    Failed(ConnectFailure),
}

impl ConnectState {
    /// 正在等授权、或在取首轮用量
    pub fn in_flight(&self) -> bool {
        matches!(self, ConnectState::Waiting { .. } | ConnectState::Finishing)
    }
}

/// 去掉原文前后空白；空的就是没有
fn detail_of(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// `claude auth login` 结束后：成功＝退出码 0 且 stdout 有 `Login successful.`（#218）；
/// 是否真的写下了登录记录由调用方再看 `oauthAccount` 复核
pub fn login_succeeded(exit: Option<i32>, stdout: &str) -> bool {
    exit == Some(0) && stdout.contains("Login successful.")
}

/// 本机连不上的系统错误码（Node 的 `err.code`，原样出现在 `Login failed: connect ECONNREFUSED …` 里）
/// 与 Node 的那一句 `socket hang up`。不认泛泛的 `network`：服务端的话里也会有它
const LOGIN_NETWORK_MARKERS: [&str; 9] = [
    "econnrefused",
    "enotfound",
    "etimedout",
    "econnreset",
    "eai_again",
    "ehostunreach",
    "enetunreach",
    "econnaborted",
    "socket hang up",
];

/// 旧版 Claude Code 没有 `auth` 子命令时的几种说法【推断，未真机验证】：命令行解析器报未知命令或多余参数；
/// 或者把 `auth login` 当成提示词进了交互界面，没有终端时 Ink 报 raw mode 不支持
const LOGIN_OUTDATED_MARKERS: [&str; 3] = [
    "unknown command",
    "too many arguments",
    "raw mode is not supported",
];

/// 登录失败分到哪一种（#218「失败分类」）：看 stderr，stderr 是空的就看 stdout（有的错误只写在 stdout）；
/// 两边都空时原文写退出码
pub fn classify_login(exit: Option<i32>, stdout: &str, stderr: &str) -> ConnectFailure {
    let text = if stderr.trim().is_empty() {
        stdout
    } else {
        stderr
    };
    let lower = text.to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| lower.contains(n));
    let kind = if has(&[
        "no authorization code received",
        "access_denied",
        "canceled",
        "cancelled",
    ]) {
        FailureKind::LoginDenied
    } else if has(&LOGIN_NETWORK_MARKERS) {
        FailureKind::LoginNetwork
    } else if has(&LOGIN_OUTDATED_MARKERS) {
        FailureKind::LoginOutdated
    } else {
        FailureKind::Login
    };
    let detail = detail_of(text).or_else(|| {
        Some(format!(
            "claude auth login exited with {}",
            exit.map_or_else(|| "a signal".to_string(), |c| format!("code {c}"))
        ))
    });
    ConnectFailure { kind, detail }
}

/// 10 分钟到点（Sophia 结束了登录进程）
pub fn login_timed_out() -> ConnectFailure {
    ConnectFailure {
        kind: FailureKind::LoginTimeout,
        detail: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 版本太旧给「安装方法 ↗」（官方页也讲更新）；网络失败在「!」详情里补 PAC 那一句（#208 评论 10-07）
    #[test]
    fn 出口_按种类给() {
        use FailureKind::*;
        let cases = [
            // (种类, 安装方法, 网络失败)
            (LoginDenied, false, false),
            (LoginTimeout, false, false),
            (LoginNetwork, false, true),
            (LoginOutdated, true, false),
            (Login, false, false),
        ];
        for (kind, manual, network) in cases {
            assert_eq!(kind.manual_install(), manual, "{kind:?}");
            assert_eq!(kind.network(), network, "{kind:?}");
        }
    }

    /// 网络失败的句子照 #208 评论（2026-10-07 产品负责人定），「连接失败」改「登录失败」（#608）
    #[test]
    fn 原因句_照画板() {
        assert_eq!(
            FailureKind::LoginDenied.text(),
            "登录失败 · 浏览器里取消了授权"
        );
        assert_eq!(
            FailureKind::LoginTimeout.text(),
            "登录失败 · 10 分钟内没有完成授权"
        );
        assert_eq!(
            FailureKind::LoginNetwork.text(),
            "登录失败 · 无法访问 Claude 的服务器 · 检查网络或 VPN 后再试"
        );
        assert_eq!(
            FailureKind::LoginOutdated.text(),
            "登录失败 · Claude Code 版本太旧 · 更新后再试"
        );
        assert_eq!(FailureKind::Login.text(), "登录失败");
    }

    /// #218：成功＝退出码 0 + `Login successful.`；失败也会跳到 Anthropic 的「成功」页，只认进程自己的结果
    #[test]
    fn 登录_成功只认退出码0与那一句() {
        assert!(login_succeeded(
            Some(0),
            "Opening browser to sign in…\nLogin successful.\n"
        ));
        assert!(!login_succeeded(Some(0), "Opening browser to sign in…\n"));
        assert!(!login_succeeded(Some(1), "Login successful.\n"));
        assert!(
            !login_succeeded(None, "Login successful.\n"),
            "被结束的不算"
        );
    }

    /// #218 实测的几种 stderr
    #[test]
    fn 登录_失败分类() {
        let denied = classify_login(
            Some(1),
            "",
            "Login failed: No authorization code received\n",
        );
        assert_eq!(denied.kind, FailureKind::LoginDenied);
        assert_eq!(
            denied.detail.as_deref(),
            Some("Login failed: No authorization code received")
        );
        assert_eq!(
            classify_login(Some(1), "", "Login failed: access_denied: The user denied").kind,
            FailureKind::LoginDenied
        );
        assert_eq!(
            classify_login(
                Some(1),
                "",
                "Login failed: connect ECONNREFUSED 127.0.0.1:9"
            )
            .kind,
            FailureKind::LoginNetwork
        );
        assert_eq!(
            classify_login(
                Some(1),
                "",
                "Login failed: getaddrinfo ENOTFOUND platform.claude.com"
            )
            .kind,
            FailureKind::LoginNetwork
        );
        assert_eq!(
            classify_login(
                Some(1),
                "",
                "Login failed: connect EHOSTUNREACH 160.79.104.10:443"
            )
            .kind,
            FailureKind::LoginNetwork
        );
        assert_eq!(
            classify_login(
                Some(1),
                "",
                "Login failed: Request failed with status code 400"
            )
            .kind,
            FailureKind::Login
        );
        assert_eq!(
            classify_login(Some(1), "", "Login failed: Invalid state parameter").kind,
            FailureKind::Login
        );
        assert_eq!(login_timed_out().kind, FailureKind::LoginTimeout);
    }

    /// 「network」这个词太宽：服务端说的话里带它（组织的网络策略之类）不是本机连不上
    #[test]
    fn 登录_network这个词不算网络失败() {
        assert_eq!(
            classify_login(
                Some(1),
                "",
                "Login failed: Your organization's network policy does not allow this sign-in"
            )
            .kind,
            FailureKind::Login
        );
    }

    /// 错误只写在 stdout、stderr 为空：照 stdout 分类，原文也取 stdout；两边都空才写退出码
    #[test]
    fn 登录_stderr为空时看stdout() {
        let f = classify_login(
            Some(1),
            "Opening browser to sign in…\nLogin failed: connect ETIMEDOUT 160.79.104.10:443\n",
            "  \n",
        );
        assert_eq!(f.kind, FailureKind::LoginNetwork);
        assert!(f.detail.unwrap().contains("ETIMEDOUT"));
        let silent = classify_login(Some(3), "", "");
        assert_eq!(silent.kind, FailureKind::Login);
        assert_eq!(
            silent.detail.as_deref(),
            Some("claude auth login exited with code 3")
        );
        assert_eq!(
            classify_login(None, "", "").detail.as_deref(),
            Some("claude auth login exited with a signal")
        );
    }

    /// 旧版 Claude Code 没有 `auth login`（命令行解析器报未知命令 / 多余参数，或把它当提示词进了交互界面、
    /// 在没有终端时报 raw mode）：给「版本太旧，更新后再试」
    #[test]
    fn 登录_旧版没有auth_login() {
        for out in [
            "error: unknown command 'auth'",
            "error: too many arguments. Expected 1 argument but got 2.",
            "Error: Raw mode is not supported on the current process.stdin, which Ink uses as input stream by default.",
        ] {
            assert_eq!(
                classify_login(Some(1), "", out).kind,
                FailureKind::LoginOutdated,
                "{out}"
            );
        }
    }

    /// 取完首轮用量那一段也算在登录里（键不露出来），但不能再取消（见 `Finishing`）；刚登上不算
    #[test]
    fn 取首轮用量时也在登录中() {
        assert!(ConnectState::Finishing.in_flight());
        assert!(!ConnectState::SignedIn.in_flight());
    }
}
