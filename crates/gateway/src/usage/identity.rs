//! 认账号（#606）：用量看的是哪个账号，以 agent 自己的说法为准。
//!
//! - Claude：跑 `claude --setting-sources project auth status --json`（只读状态、不联网、不登录，magpie 的做法；
//!   2026-11-05 在隔离目录里核对过，见 #606 的评论；登录凭据到期时它会先联网换凭据，所以要等它自己退出、要带代理，
//!   用的 `claude` 早于 2.1.317 时不跑它，见 #686）。`--setting-sources project` 不读用户的 `~/.claude/settings.json`
//!   （同取数）：那里写了 API Key / `apiKeyHelper` / 第三方令牌时，不带它会报 `api_key` 之类，底下另有订阅登录也一样，
//!   而取数用的是底下的订阅登录（#608 核实）。这样认不出订阅账号时，再跑一次不带它的，分出「走 API」与「没登录」；
//!   旧版不认这个选项（输出不是 JSON）时同样退回不带它的。子进程只带白名单里的环境变量（`probe::child_env`），`ANTHROPIC_API_KEY`、
//!   `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`CLAUDE_CODE_OAUTH_TOKEN` 一概不带；Claude 桌面应用给子进程的
//!   `CLAUDE_CODE_USER_EMAIL` 之类也不带（带上的话 `claude` 会把它们写进 `.claude.json` 冒充登录）。
//!   `.claude.json` 的 `oauthAccount` 只用来交叉核对、补账号 UUID：它可能是很久以前登录留下的（产品负责人那次）。
//! - Codex：读 `auth.json` 里的 `account_id` 与 `id_token` 里的用户（不验签，只用来认是谁）。
//!
//! 认出的账号只以指纹（[`AccountKey`]）进读数与存盘；邮箱只在内存里给界面显示。日志里不写任何账号字段。
use super::connect::{run_child, ChildEnd};
use super::{
    claude_program, codex_executables, ensure_empty_probe_dir, Account, ClaudeProgram, FetchError,
    AUTH_STATUS_FIXED,
};
use serde_json::Value;
use sophia_core::usage::{AccountKey, ParseFailure};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// `claude auth status` 的超时：平时只读本机文件，实测 1 秒内回；登录凭据到期时它会先换凭据，Claude Code 给换凭据
/// 留到 25 秒（更新日志 2.1.333），换到一半被结束会被登出（#686），所以等它自己退出要比这久（原来 15 秒）
const STATUS_TIMEOUT: Duration = Duration::from_secs(30);

/// 命令行此刻用的是什么（#606「结果分成四种」）
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cli {
    /// 没找到程序。`signed_before`：以前登录过（账号文件还在），进菜单栏的默认名单（#608）
    NotInstalled { signed_before: bool },
    /// 没登录
    NotSignedIn,
    /// 走 API Key 或第三方服务，底下也没有订阅登录，没有订阅额度
    Api,
    /// 要用的 `claude` 早于 [`AUTH_STATUS_FIXED`]：它的 `auth status` 会在换登录凭据没存完时退出、把人登出，
    /// 不跑它，也就认不出账号、不取数；请用户更新（#686）
    Outdated,
    /// 用订阅账号登录着
    Signed(Identity),
}

/// 认出的账号
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub key: AccountKey,
    /// 只显示、不存盘
    pub email: Option<String>,
    /// 这份登录从什么时候起（Codex：`auth.json` 的修改时刻，Unix 秒）：会话记录里早于它的额度记录
    /// 可能是换账号之前的，不算这个账号的。Claude 没有，为 None
    pub since: Option<i64>,
}

/// 认 Claude 命令行的账号。`base_dir` 是 Sophia 的应用支持目录（在它下面的空目录里起进程）。
/// 起的子命令或读的字段变了，同步改真机测试工具 `scripts/qa/usage-qa.sh` 里的假 claude
pub async fn identify_claude(base_dir: &Path, account: &Account) -> Result<Cli, FetchError> {
    let config_dir = account.claude_config_dir.as_deref();
    let oauth = oauth_account(&account.home, config_dir);
    let Some(program) = claude_program() else {
        // 登录过却找不到程序要说「没找到」、进菜单栏；从没登录过的只在装了桌面应用时出块（R5，#608）
        return Ok(Cli::NotInstalled {
            signed_before: oauth.is_some(),
        });
    };
    let parent_env = account.probe_parent_env();
    // 同取数：从 Dock 打开时本进程没有代理变量，按登录 shell → 系统代理补上（spec #195「修订：代理」）。
    // `claude` 不读 macOS 系统代理，不补的话认账号时直连，换凭据的请求失败或变慢（#686）
    let proxy = crate::proxy_env::for_child_async(parent_env.clone()).await;
    identify_claude_with(
        base_dir,
        &program,
        config_dir,
        parent_env,
        proxy,
        oauth,
        STATUS_TIMEOUT,
    )
    .await
}

/// [`identify_claude`] 的可注入版本：测试传假程序、假的父环境、补上的代理与更短的超时。
/// 程序早于 [`AUTH_STATUS_FIXED`] 时不起进程，直接是 [`Cli::Outdated`]
pub(crate) async fn identify_claude_with(
    base_dir: &Path,
    program: &ClaudeProgram,
    config_dir: Option<&Path>,
    parent_env: Option<Vec<(String, String)>>,
    proxy: Vec<(String, String)>,
    oauth: Option<OauthAccount>,
    timeout: Duration,
) -> Result<Cli, FetchError> {
    let label = format!(
        "claude for identify ({})",
        super::describe_claude(&program.path)
    );
    if program.outdated() {
        log::info!(
            "usage identify: {label} is older than {AUTH_STATUS_FIXED}, not running auth status"
        );
        return Ok(Cli::Outdated);
    }
    let label = label.as_str();
    let program = program.path.as_path();
    let cwd = status_dir(base_dir);
    ensure_empty_probe_dir(&cwd, &["probe", "claude-auth"])
        .and_then(|()| std::fs::create_dir_all(&cwd))
        .map_err(|e| FetchError::Spawn(format!("prepare auth-status dir: {e}")))?;
    let env = super::probe::child_env(
        parent_env.as_deref(),
        &super::claude::probe_extra_env(config_dir, proxy),
    );
    let status =
        |args: &'static [&'static str]| auth_status(program, label, args, &cwd, &env, timeout);
    // 先按取数的那套设置认：认出订阅账号、或这样也是走 API 的，就是它
    let project = status(&["--setting-sources", "project", "auth", "status", "--json"]).await?;
    match parse_auth_status(&project, oauth.as_ref()) {
        Ok(Cli::NotSignedIn) | Err(FetchError::Failed(ParseFailure::Malformed(_))) => {}
        known => return known,
    }
    // 不读用户设置时没登录（或旧版不认这个选项）：带上用户设置再认一次，分出走 API 与没登录
    let plain = status(&["auth", "status", "--json"]).await?;
    parse_auth_status(&plain, oauth.as_ref())
}

/// 起一次 `claude <args>`（`auth status`），拿 stdout。没登录时退出码是 1，照样交出输出
async fn auth_status(
    program: &Path,
    label: &str,
    args: &[&str],
    cwd: &Path,
    env: &[(String, String)],
    timeout: Duration,
) -> Result<String, FetchError> {
    // 不会取消：发送端留在这里，直到子进程结束
    let (_keep, mut cancel) = tokio::sync::watch::channel(false);
    let started = std::time::Instant::now();
    log::info!("usage identify: started {label}: auth status");
    let end = run_child(program, args, cwd, env, timeout, &mut cancel, || {})
        .await
        .map_err(|e| FetchError::Spawn(e.to_string()))?;
    let took = started.elapsed().as_secs_f64();
    match end {
        ChildEnd::Exited { code, stdout, .. } => {
            log::info!("usage identify: {label} exited on its own after {took:.1}s, code {code:?}");
            Ok(stdout)
        }
        ChildEnd::TimedOut => {
            log::warn!(
                "usage identify: {label} still running after {}s, ended it after {took:.1}s",
                timeout.as_secs()
            );
            Err(FetchError::Timeout)
        }
        // 上面一直拿着发送端，走不到；真走到了按起进程出错算，不冒充超时
        ChildEnd::Canceled => Err(FetchError::Spawn("auth status canceled".into())),
    }
}

/// 起 `claude auth status` 的空目录：`<base>/probe/claude-auth`（与 `get_usage` 的探测目录分开）
fn status_dir(base: &Path) -> PathBuf {
    base.join("probe").join("claude-auth")
}

/// `.claude.json` 的 `oauthAccount` 里认账号用的几个字段（原文只在内存里）
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct OauthAccount {
    pub account_uuid: Option<String>,
    pub email: Option<String>,
    pub org_uuid: Option<String>,
}

/// 读 `.claude.json`（设了 `CLAUDE_CONFIG_DIR` 时在它下面）的 `oauthAccount`；没有、读不出为 None
pub fn oauth_account(home: &Path, config_dir: Option<&Path>) -> Option<OauthAccount> {
    let text = std::fs::read_to_string(config_dir.unwrap_or(home).join(".claude.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let oauth = value.get("oauthAccount").filter(|v| v.is_object())?;
    let field = |k: &str| text_field(Some(oauth), k);
    Some(OauthAccount {
        account_uuid: field("accountUuid"),
        email: field("emailAddress"),
        org_uuid: field("organizationUuid"),
    })
}

/// 解析 `claude auth status --json` 的输出（#606 评论第 2 节的表）：`loggedIn` 为假是没登录；
/// `authMethod` 是 `claude.ai` 才是订阅账号，其余（`api_key`、`oauth_token`、`third_party`、`none`）都按走 API。
/// 账号 UUID 不在输出里：`oauthAccount` 的组织（与邮箱）对得上时用它的，对不上就用邮箱
pub(crate) fn parse_auth_status(
    stdout: &str,
    oauth: Option<&OauthAccount>,
) -> Result<Cli, FetchError> {
    let value: Value = serde_json::from_str(stdout.trim()).map_err(|_| {
        FetchError::Failed(ParseFailure::Malformed(
            "claude auth status: not JSON".to_owned(),
        ))
    })?;
    if value.get("loggedIn").and_then(Value::as_bool) != Some(true) {
        return Ok(Cli::NotSignedIn);
    }
    if value.get("authMethod").and_then(Value::as_str) != Some("claude.ai") {
        return Ok(Cli::Api);
    }
    let text = |k: &str| text_field(Some(&value), k);
    let email = text("email");
    let org = text("orgId");
    let matches = oauth.filter(|o| {
        o.org_uuid.is_some()
            && o.org_uuid == org
            && (email.is_none() || o.email.is_none() || same_email(&o.email, &email))
    });
    let user = matches
        .and_then(|o| o.account_uuid.clone())
        .or_else(|| email.clone());
    Ok(Cli::Signed(Identity {
        key: AccountKey::new(org.as_deref().unwrap_or_default(), user.as_deref()),
        email,
        since: None,
    }))
}

fn same_email(a: &Option<String>, b: &Option<String>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        _ => false,
    }
}

/// 认 Codex 的账号：`auth.json` 不在是没登录，在而找不到程序是没找到（同原来的可用性规则）
pub fn identify_codex(account: &Account) -> Cli {
    let path = account.codex_home.join("auth.json");
    // 跟随软链：auth.json 链到别处的真实文件也算登录了（同 `codex_signed_in`）
    if !path.is_file() {
        return Cli::NotSignedIn;
    }
    if codex_executables().is_empty() {
        return Cli::NotInstalled {
            signed_before: true,
        };
    }
    let since = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64);
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    parse_codex_auth(&text, since)
}

/// 解析 Codex 的 `auth.json`：有 `tokens` 是 ChatGPT 账号登录（`account_id` 当组织，`id_token` 里的
/// 用户 id 当账号，没有就用邮箱）；只有 `OPENAI_API_KEY` 是走 API。认不出账号字段时按「登录着、账号不明」
/// （指纹按空串算），不把一份格式变了的文件当成没登录
pub(crate) fn parse_codex_auth(text: &str, since: Option<i64>) -> Cli {
    let value: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let tokens = value.get("tokens").filter(|t| t.is_object());
    let api_key = value
        .get("OPENAI_API_KEY")
        .and_then(Value::as_str)
        .is_some_and(|k| !k.is_empty());
    if tokens.is_none() && api_key {
        return Cli::Api;
    }
    let claims = tokens
        .and_then(|t| t.get("id_token"))
        .and_then(Value::as_str)
        .and_then(jwt_claims)
        .unwrap_or(Value::Null);
    let auth = claims.get("https://api.openai.com/auth");
    let email = text_field(Some(&claims), "email");
    let org = text_field(tokens, "account_id").or_else(|| text_field(auth, "chatgpt_account_id"));
    let user = text_field(auth, "chatgpt_user_id")
        .or_else(|| text_field(auth, "user_id"))
        .or_else(|| email.clone());
    Cli::Signed(Identity {
        key: AccountKey::new(org.as_deref().unwrap_or_default(), user.as_deref()),
        email,
        since,
    })
}

/// 对象里一个非空的字符串字段
fn text_field(v: Option<&Value>, k: &str) -> Option<String> {
    v.and_then(|v| v.get(k))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// JWT 中间那段（base64url）解成 JSON；不验签
fn jwt_claims(token: &str) -> Option<Value> {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine as _;
    let payload = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::test_support::write_executable;

    const ORG: &str = "22222222-2222-2222-2222-222222222222";

    fn oauth(org: &str, email: &str) -> OauthAccount {
        OauthAccount {
            account_uuid: Some("11111111-1111-1111-1111-111111111111".into()),
            email: Some(email.into()),
            org_uuid: Some(org.into()),
        }
    }

    fn signed(cli: Cli) -> Identity {
        match cli {
            Cli::Signed(id) => id,
            other => panic!("应该认出订阅账号：{other:?}"),
        }
    }

    /// 2026-11-05 实测的几种输出（#606 评论第 2 节）
    #[test]
    fn auth_status_four_kinds() {
        let not = r#"{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty"}"#;
        assert_eq!(parse_auth_status(not, None).unwrap(), Cli::NotSignedIn);
        // 只剩旧 oauthAccount、没有凭据：没登录（产品负责人那台的残留）
        assert_eq!(
            parse_auth_status(not, Some(&oauth(ORG, "old@example.com"))).unwrap(),
            Cli::NotSignedIn
        );
        let api =
            r#"{"loggedIn": true, "authMethod": "api_key", "apiKeySource": "ANTHROPIC_API_KEY"}"#;
        assert_eq!(parse_auth_status(api, None).unwrap(), Cli::Api);
        // 账号文件里留着旧的订阅账号也一样：走 API（#608 不再另说「没用上订阅额度」，给登录键）
        assert_eq!(
            parse_auth_status(api, Some(&oauth(ORG, "old@example.com"))).unwrap(),
            Cli::Api
        );
        for method in ["oauth_token", "api_key_helper", "third_party", "none"] {
            let text = format!(r#"{{"loggedIn": true, "authMethod": "{method}"}}"#);
            assert_eq!(
                parse_auth_status(&text, None).unwrap(),
                Cli::Api,
                "{method}"
            );
        }
        let sub = format!(
            r#"{{"loggedIn": true, "authMethod": "claude.ai", "email": "New@Example.com", "orgId": "{ORG}", "subscriptionType": "max"}}"#
        );
        let id = signed(parse_auth_status(&sub, None).unwrap());
        assert_eq!(id.email.as_deref(), Some("New@Example.com"));
        assert_eq!(id.key, AccountKey::new(ORG, Some("new@example.com")));
    }

    /// 账号 UUID 只在 `oauthAccount` 里：组织与邮箱都对得上才用它，对不上（旧账号的残留）就用邮箱
    #[test]
    fn auth_status_takes_account_uuid_only_when_oauth_account_matches() {
        let sub = format!(
            r#"{{"loggedIn": true, "authMethod": "claude.ai", "email": "new@example.com", "orgId": "{ORG}"}}"#
        );
        let same = oauth(ORG, "NEW@example.com");
        let id = signed(parse_auth_status(&sub, Some(&same)).unwrap());
        assert_eq!(
            id.key,
            AccountKey::new(ORG, Some("11111111-1111-1111-1111-111111111111"))
        );
        let stale = oauth("33333333-3333-3333-3333-333333333333", "old@example.com");
        let id = signed(parse_auth_status(&sub, Some(&stale)).unwrap());
        assert_eq!(id.key, AccountKey::new(ORG, Some("new@example.com")));
    }

    #[test]
    fn auth_status_not_json_is_malformed() {
        assert!(matches!(
            parse_auth_status("Not logged in", None),
            Err(FetchError::Failed(ParseFailure::Malformed(_)))
        ));
    }

    /// 指纹不带原文：账号 UUID、邮箱、组织都不出现在存下的字段里
    #[test]
    fn account_key_keeps_no_raw_identifiers() {
        let key = AccountKey::new(ORG, Some("new@example.com"));
        let json = serde_json::to_string(&key).unwrap();
        assert!(
            !json.contains("2222") && !json.contains("example"),
            "{json}"
        );
        assert!(
            key.same_account(&AccountKey::new(ORG, None)),
            "只认得出组织时按组织算"
        );
        assert!(!key.same_account(&AccountKey::new(ORG, Some("other@example.com"))));
    }

    fn jwt(claims: &Value) -> String {
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine as _;
        format!(
            "e30.{}.sig",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(claims).unwrap())
        )
    }

    #[test]
    fn codex_auth_reads_account_and_user() {
        let token = jwt(&serde_json::json!({
            "email": "b@example.com",
            "https://api.openai.com/auth": {"chatgpt_account_id": "acct-1", "chatgpt_user_id": "user-1"}
        }));
        let text = serde_json::json!({
            "auth_mode": "chatgpt", "OPENAI_API_KEY": null,
            "tokens": {"id_token": token, "access_token": "x", "refresh_token": "y", "account_id": "acct-1"}
        })
        .to_string();
        let id = signed(parse_codex_auth(&text, Some(7)));
        assert_eq!(id.key, AccountKey::new("acct-1", Some("user-1")));
        assert_eq!(id.email.as_deref(), Some("b@example.com"));
        assert_eq!(id.since, Some(7));
        // 只有 API Key：走 API
        assert_eq!(
            parse_codex_auth(r#"{"OPENAI_API_KEY":"sk-x"}"#, None),
            Cli::Api
        );
        // 格式变了：登录着、账号不明
        let id = signed(parse_codex_auth("{}", None));
        assert_eq!(id.key, AccountKey::new("", None));
    }

    /// 假的 `claude`：只认 `--setting-sources project auth status --json`（吐 `project`）与 `auth status --json`
    /// （吐 `plain`），把收到的环境变量里几样身份变量记进标记文件、把两种各起了几次记进 `calls`。
    /// `project` 为 None 时学旧版：不认这个选项，报错退出
    fn fake_claude(dir: &Path, project: Option<&str>, plain: &str, code: i32) -> PathBuf {
        let path = dir.join("claude");
        let quote = |s: &str| s.replace('\'', "'\\''");
        let project_branch = match project {
            Some(out) => format!("printf '%s\\n' '{}'; exit {code}", quote(out)),
            None => "echo \"error: unknown option '--setting-sources'\" >&2; exit 1".to_owned(),
        };
        let body = format!(
            "#!/bin/sh\n\
             printf '%s' \"${{ANTHROPIC_API_KEY}}|${{CLAUDE_CODE_OAUTH_TOKEN}}|${{CLAUDE_CODE_USER_EMAIL}}|${{CLAUDE_CONFIG_DIR}}\" > \"{seen}\"\n\
             case \"$*\" in\n\
             '--setting-sources project auth status --json') echo project >> \"{calls}\"; {project_branch};;\n\
             'auth status --json') echo plain >> \"{calls}\"; printf '%s\\n' '{plain}'; exit {code};;\n\
             *) exit 9;;\n\
             esac\n",
            seen = dir.join("env.seen").display(),
            calls = dir.join("calls").display(),
            plain = quote(plain),
        );
        write_executable(&path, &body);
        path
    }

    fn calls(dir: &Path) -> Vec<String> {
        std::fs::read_to_string(dir.join("calls"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    /// 读不出版本的程序（测试的假程序都是这样）
    fn unversioned(path: &Path) -> ClaudeProgram {
        ClaudeProgram {
            path: path.to_path_buf(),
            version: None,
            bundled: false,
        }
    }

    fn identify(root: &Path, program: &Path) -> Cli {
        identify_program(root, &unversioned(program))
    }

    fn identify_program(root: &Path, program: &ClaudeProgram) -> Cli {
        run(identify_claude_with(
            &root.join("support"),
            program,
            None,
            Some(Vec::new()),
            Vec::new(),
            None,
            crate::test_timing::CHILD_OK,
        ))
        .unwrap()
    }

    fn run<F: std::future::Future>(fut: F) -> F::Output {
        tokio::runtime::Runtime::new().unwrap().block_on(fut)
    }

    /// 起进程时只带白名单里的变量：API Key、令牌、桌面应用给的身份变量都不带；配置目录照带
    #[test]
    fn identify_claude_strips_identity_env_and_reads_output() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let program = fake_claude(
            &root,
            Some(
                r#"{"loggedIn": true, "authMethod": "claude.ai", "email": "a@example.com", "orgId": "o"}"#,
            ),
            r#"{"loggedIn": true, "authMethod": "api_key"}"#,
            0,
        );
        let parent = vec![
            ("HOME".to_owned(), root.to_string_lossy().into_owned()),
            ("PATH".to_owned(), "/usr/bin:/bin".to_owned()),
            ("ANTHROPIC_API_KEY".to_owned(), "sk-leak".to_owned()),
            ("ANTHROPIC_BASE_URL".to_owned(), "https://x".to_owned()),
            ("ANTHROPIC_AUTH_TOKEN".to_owned(), "t".to_owned()),
            ("CLAUDE_CODE_OAUTH_TOKEN".to_owned(), "oat".to_owned()),
            (
                "CLAUDE_CODE_USER_EMAIL".to_owned(),
                "desk@example.com".to_owned(),
            ),
        ];
        let config = root.join(".claude");
        let cli = run(identify_claude_with(
            &root.join("support"),
            &unversioned(&program),
            Some(&config),
            Some(parent),
            Vec::new(),
            None,
            crate::test_timing::CHILD_OK,
        ))
        .unwrap();
        assert_eq!(signed(cli).key, AccountKey::new("o", Some("a@example.com")));
        let seen = std::fs::read_to_string(root.join("env.seen")).unwrap();
        assert_eq!(seen, format!("|||{}", config.display()));
        assert_eq!(calls(&root), ["project"], "认出订阅账号就不再跑第二次");
    }

    /// #686：认账号也带上补的代理（同取数）。`claude` 不读 macOS 系统代理，父环境里没有代理变量时由
    /// `proxy_env` 按登录 shell → 系统代理补上，子进程的环境里要看得到
    #[test]
    fn identify_claude_passes_resolved_proxy() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let sub = r#"{"loggedIn": true, "authMethod": "claude.ai", "email": "a@example.com", "orgId": "o"}"#;
        let program = root.join("claude");
        write_executable(
            &program,
            &format!(
                "#!/bin/sh\nprintf '%s|%s' \"$HTTPS_PROXY\" \"$no_proxy\" > \"{marker}\"\nprintf '%s\\n' '{sub}'\n",
                marker = root.join("proxy.seen").display()
            ),
        );
        let parent = vec![
            ("HOME".to_owned(), root.to_string_lossy().into_owned()),
            ("PATH".to_owned(), "/usr/bin:/bin".to_owned()),
        ];
        let proxy = vec![
            ("HTTPS_PROXY".to_owned(), "http://127.0.0.1:7897".to_owned()),
            ("no_proxy".to_owned(), "localhost".to_owned()),
        ];
        let cli = run(identify_claude_with(
            &root.join("support"),
            &unversioned(&program),
            None,
            Some(parent),
            proxy,
            None,
            crate::test_timing::CHILD_OK,
        ))
        .unwrap();
        assert!(matches!(cli, Cli::Signed(_)));
        assert_eq!(
            std::fs::read_to_string(root.join("proxy.seen")).unwrap(),
            "http://127.0.0.1:7897|localhost"
        );
    }

    /// #686：要用的 `claude` 早于 2.1.317 时一次 `auth status` 都不起，结果是「要更新」；
    /// 2.1.317 起、读不出版本的照常认
    #[test]
    fn identify_claude_skips_auth_status_when_outdated() {
        let sub = r#"{"loggedIn": true, "authMethod": "claude.ai", "email": "a@example.com", "orgId": "o"}"#;
        let version = |v: &str| crate::usage::ClaudeVersion::parse(v);
        for (v, outdated) in [
            ("2.1.312", true),
            ("2.1.317-beta.1", true),
            ("1.0.0", true),
            ("2.1.317", false),
            ("2.1.346", false),
        ] {
            let root = tempfile::tempdir().unwrap();
            let root = root.path().canonicalize().unwrap();
            let path = fake_claude(&root, Some(sub), sub, 0);
            let program = ClaudeProgram {
                path,
                version: version(v),
                bundled: false,
            };
            let cli = identify_program(&root, &program);
            if outdated {
                assert_eq!(cli, Cli::Outdated, "{v}");
                assert!(calls(&root).is_empty(), "{v}：不该起 auth status");
                assert!(
                    !root.join("support/probe/claude-auth").exists(),
                    "{v}：连认账号的目录都不用准备"
                );
            } else {
                assert!(matches!(cli, Cli::Signed(_)), "{v}");
                assert_eq!(calls(&root), ["project"], "{v}");
            }
        }
    }

    /// 没登录时 `claude auth status` 退出码是 1：照样认输出；两种都说没登录才是没登录
    #[test]
    fn identify_claude_reads_output_of_failing_exit() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let not = r#"{"loggedIn": false, "authMethod": "none"}"#;
        let program = fake_claude(&root, Some(not), not, 1);
        assert_eq!(identify(&root, &program), Cli::NotSignedIn);
        assert_eq!(calls(&root), ["project", "plain"]);
    }

    /// #608 核实：用户设置里写了 API Key / 第三方令牌、底下有订阅登录——不读用户设置时认出订阅账号（取数用的也是它）；
    /// 底下没有订阅登录——不读用户设置时没登录、读了是走 API
    #[test]
    fn identify_claude_looks_under_user_settings_then_tells_api_from_signed_out() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let sub = r#"{"loggedIn": true, "authMethod": "claude.ai", "email": "a@example.com", "orgId": "o"}"#;
        let api =
            r#"{"loggedIn": true, "authMethod": "api_key", "apiKeySource": "/login managed key"}"#;
        let program = fake_claude(&root, Some(sub), api, 0);
        assert!(matches!(identify(&root, &program), Cli::Signed(_)));

        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let program = fake_claude(
            &root,
            Some(r#"{"loggedIn": false, "authMethod": "none"}"#),
            r#"{"loggedIn": true, "authMethod": "oauth_token"}"#,
            0,
        );
        assert_eq!(identify(&root, &program), Cli::Api);
        assert_eq!(calls(&root), ["project", "plain"]);

        // 不读用户设置也是走 API（钥匙串里的 API Key 之类）：不用再跑第二次
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let program = fake_claude(&root, Some(api), api, 0);
        assert_eq!(identify(&root, &program), Cli::Api);
        assert_eq!(calls(&root), ["project"]);
    }

    /// 旧版不认 `--setting-sources`（报错、输出不是 JSON）：退回不带它的那一次
    #[test]
    fn identify_claude_falls_back_when_option_is_unknown() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let sub = r#"{"loggedIn": true, "authMethod": "claude.ai", "email": "a@example.com", "orgId": "o"}"#;
        let program = fake_claude(&root, None, sub, 0);
        assert!(matches!(identify(&root, &program), Cli::Signed(_)));
        assert_eq!(calls(&root), ["project", "plain"]);
    }

    #[test]
    fn oauth_account_reads_fields_from_config_dir() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let config = root.join("cfg");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(
            config.join(".claude.json"),
            format!(r#"{{"oauthAccount":{{"accountUuid":"u","emailAddress":"a@x.com","organizationUuid":"{ORG}"}}}}"#),
        )
        .unwrap();
        let got = oauth_account(&root, Some(&config)).unwrap();
        assert_eq!(got.account_uuid.as_deref(), Some("u"));
        assert_eq!(got.org_uuid.as_deref(), Some(ORG));
        assert_eq!(oauth_account(&root, None), None, "HOME 下没有");
        std::fs::write(config.join(".claude.json"), r#"{"oauthAccount":null}"#).unwrap();
        assert_eq!(oauth_account(&root, Some(&config)), None);
    }
}
