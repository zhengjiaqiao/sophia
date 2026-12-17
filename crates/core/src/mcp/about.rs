//! 行详情里「这是什么」那一句的依据：从一份定义（地址 / 命令 + 参数）认出它连的是哪个
//! 主机、npm 包、PyPI 包、应用或程序，并与随包的 MCP 榜单快照对上号（只读，#695 前是精选）。
//!
//! 只看解析后的定义，不看显示文本，也不按服务名匹配；`subject` 里不含任何凭据
//! （地址的 userinfo 与查询都丢掉，包名不带版本）。

use crate::market::{mcp_board, LocalText};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

/// 认出来的东西
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAbout {
    /// `host` / `npm` / `pypi` / `app` / `program`
    pub kind: String,
    /// host：`host[:port]`（小写，无协议、路径、userinfo、查询）；npm / pypi：不带版本的包名；
    /// app：`.app` 包名去掉 `.app`；program：解释器取脚本文件名，否则取命令文件名
    pub subject: String,
    /// 与随包榜单快照里某条是同一个服务时，那一条的信息
    pub catalog: Option<McpCatalogAbout>,
}

/// 随包榜单快照里同一个服务的那条：抽屉第一行用它的说明（发布方在扫描结果的 `McpFrom` 里）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCatalogAbout {
    pub description: LocalText,
}

/// 一个服务从哪来（#712，`我的` 的 `来源` 筛选与抽屉的 `来自 … ›`）：与随包榜单快照里某条是同一个服务时，
/// 那一条的源码仓库在 GitHub 上的账号；没有仓库时退到榜单的发布方字段（`publisher_of`，常是倒过来的域名）。
/// 按账号认而不按发布方字段：同一个账号常挂着几个发布方写法（`microsoft` 与 `microsoft.com`）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpFrom {
    /// 界面上的名字：GitHub 账号（大小写照 GitHub），或发布方
    pub label: String,
    /// `label` 是 GitHub 账号：名字前放它的头像
    pub github: bool,
    /// 榜单里的全名（`microsoft/playwright-mcp`）：点 `来自 … ›` 推入这一条的介绍页
    pub id: String,
}

/// 认出的身份：`key` 是比对用的规范化写法，None 表示这一类不参与匹配（app / program）
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Identity {
    pub(super) kind: &'static str,
    pub(super) subject: String,
    pub(super) key: Option<String>,
}

/// 按解析后的定义认身份并查随包榜单快照。地址和命令都没有时为 None
pub(super) fn about(url: Option<&str>, command: Option<&str>, args: &[String]) -> Option<McpAbout> {
    let id = identify(url, command, args)?;
    let catalog = lookup(&id).map(|hit| hit.about.clone());
    Some(McpAbout {
        kind: id.kind.into(),
        subject: id.subject,
        catalog,
    })
}

/// 按解析后的定义认出它从哪来（规则同 `about`：只查随包快照，不按服务名）。对不上快照的为 None
pub(super) fn from(url: Option<&str>, command: Option<&str>, args: &[String]) -> Option<McpFrom> {
    lookup(&identify(url, command, args)?).map(|hit| hit.from.clone())
}

/// 快照里的一条认得的服务
struct Hit {
    id: Identity,
    about: McpCatalogAbout,
    from: McpFrom,
}

fn lookup(id: &Identity) -> Option<&'static Hit> {
    let key = id.key.as_ref()?;
    catalog_index()
        .iter()
        .find(|hit| hit.id.kind == id.kind && hit.id.key.as_ref() == Some(key))
}

/// 快照按 star 从高到低排：同一个身份有几条时（同一个包挂在几个全名下）认排在前面的那条
fn catalog_index() -> &'static Vec<Hit> {
    static INDEX: OnceLock<Vec<Hit>> = OnceLock::new();
    INDEX.get_or_init(|| {
        mcp_board::bundled_catalog()
            .into_iter()
            .filter_map(|item| {
                let d = &item.entry.definition;
                let id = identify(d.url.as_deref(), d.command.as_deref(), &d.args)?;
                let owner = item
                    .repo
                    .as_deref()
                    .and_then(|repo| repo.split('/').next())
                    .filter(|owner| !owner.is_empty());
                let from = McpFrom {
                    label: owner.unwrap_or(&item.entry.publisher).to_string(),
                    github: owner.is_some(),
                    id: item.id,
                };
                Some(Hit {
                    id,
                    about: McpCatalogAbout {
                        description: item.entry.description,
                    },
                    from,
                })
            })
            .collect()
    })
}

pub(super) fn identify(
    url: Option<&str>,
    command: Option<&str>,
    args: &[String],
) -> Option<Identity> {
    if let Some(url) = url {
        return Some(host_identity(url));
    }
    let command = command?;
    if let Some(app) = app_name(command) {
        return Some(Identity {
            kind: "app",
            subject: app,
            key: None,
        });
    }
    let base = command_base(command);
    let lower = base.to_lowercase();
    let first_plain = || {
        args.iter()
            .find(|a| !a.starts_with('-'))
            .map(String::as_str)
    };
    let package = |kind: &'static str, spec: Option<String>| -> Option<Identity> {
        let spec = spec?;
        let name = if kind == "npm" {
            npm_name(&spec)
        } else {
            pypi_name(&spec)
        };
        if name.is_empty() {
            return None;
        }
        Some(Identity {
            kind,
            key: Some(name.to_lowercase()),
            subject: name,
        })
    };
    let found = match lower.as_str() {
        "npx" | "bunx" | "pnpx" => package("npm", npx_spec(args)),
        "pnpm" | "yarn" if first_plain() == Some("dlx") => {
            package("npm", npx_spec(&after(args, "dlx")))
        }
        "npm" if first_plain() == Some("exec") => package("npm", npx_spec(&after(args, "exec"))),
        "uvx" => package("pypi", uvx_spec(args)),
        "pipx" if first_plain() == Some("run") => package("pypi", uvx_spec(&after(args, "run"))),
        "uv" if is_uv_tool_run(args) => {
            package("pypi", uvx_spec(&after(&after(args, "tool"), "run")))
        }
        _ => None,
    };
    if let Some(id) = found {
        return Some(id);
    }
    let interpreter =
        matches!(lower.as_str(), "node" | "deno" | "bun" | "ruby") || lower.starts_with("python");
    if interpreter {
        let mut rest = args
            .iter()
            .filter(|a| !a.starts_with('-'))
            .map(String::as_str);
        let mut script = rest.next();
        if matches!(lower.as_str(), "deno" | "bun") && script == Some("run") {
            script = rest.next();
        }
        if let Some(script) = script {
            return Some(Identity {
                kind: "program",
                subject: basename(script).to_owned(),
                key: None,
            });
        }
    }
    Some(Identity {
        kind: "program",
        subject: base,
        key: None,
    })
}

/// 去掉第一次出现的 `word`（及其之前的参数）后剩下的
fn after(args: &[String], word: &str) -> Vec<String> {
    match args.iter().position(|a| a == word) {
        Some(i) => args[i + 1..].to_vec(),
        None => Vec::new(),
    }
}

fn is_uv_tool_run(args: &[String]) -> bool {
    let plain: Vec<&str> = args
        .iter()
        .filter(|a| !a.starts_with('-'))
        .map(String::as_str)
        .collect();
    plain.starts_with(&["tool", "run"])
}

fn basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// 命令文件名：去目录；Windows 的 `.cmd` / `.exe` 也去掉（大小写不敏感）
fn command_base(command: &str) -> String {
    let base = basename(command);
    let lower = base.to_lowercase();
    for ext in [".cmd", ".exe"] {
        if lower.ends_with(ext) {
            return base[..base.len() - ext.len()].to_owned();
        }
    }
    base.to_owned()
}

fn app_name(command: &str) -> Option<String> {
    command.split(['/', '\\']).find_map(|part| {
        let len = part.len();
        if len > 4 && part.is_char_boundary(len - 4) && part[len - 4..].eq_ignore_ascii_case(".app")
        {
            Some(part[..len - 4].to_owned())
        } else {
            None
        }
    })
}

/// npx 一族要跑的包：`-p X` / `--package X` / `--package=X` 优先，否则第一个不以 `-` 开头的参数
fn npx_spec(args: &[String]) -> Option<String> {
    let mut iter = args.iter();
    let mut plain = None;
    while let Some(arg) = iter.next() {
        if arg == "-p" || arg == "--package" {
            if let Some(v) = iter.next() {
                return Some(v.clone());
            }
        } else if let Some(v) = arg.strip_prefix("--package=") {
            return Some(v.to_owned());
        } else if arg == "--" || arg.starts_with('-') {
            continue;
        } else if plain.is_none() {
            plain = Some(arg.clone());
        }
    }
    plain
}

/// uvx / pipx run 要跑的包：`--from X` / `--from=X` 优先，否则第一个非旗标参数
/// （跳过带值的 `--with` 等旗标的值）
fn uvx_spec(args: &[String]) -> Option<String> {
    const VALUE_FLAGS: [&str; 8] = [
        "--with",
        "--python",
        "-p",
        "--with-requirements",
        "--index",
        "--index-url",
        "--env-file",
        "--directory",
    ];
    let mut iter = args.iter();
    let mut plain = None;
    while let Some(arg) = iter.next() {
        if arg == "--from" {
            if let Some(v) = iter.next() {
                return Some(v.clone());
            }
        } else if let Some(v) = arg.strip_prefix("--from=") {
            return Some(v.to_owned());
        } else if VALUE_FLAGS.contains(&arg.as_str()) {
            iter.next();
        } else if arg.starts_with('-') {
            continue;
        } else if plain.is_none() {
            plain = Some(arg.clone());
        }
    }
    plain
}

/// `@scope/name@1.2` -> `@scope/name`；`name@latest` -> `name`（开头的 `@` 是作用域，不是版本分隔）
fn npm_name(spec: &str) -> String {
    match spec.char_indices().skip(1).find(|(_, c)| *c == '@') {
        Some((i, _)) => spec[..i].to_owned(),
        None => spec.to_owned(),
    }
}

/// 去掉 `==ver` / `@ver` / 其它版本约束与 `[extras]`
fn pypi_name(spec: &str) -> String {
    let end = spec
        .find(['=', '<', '>', '~', '!', '@', '[', ';', ' '])
        .unwrap_or(spec.len());
    spec[..end].to_owned()
}

fn host_identity(url: &str) -> Identity {
    match parse_url(url) {
        Some((scheme, hostport, path)) => Identity {
            kind: "host",
            key: Some(format!("{scheme}://{hostport}{path}")),
            subject: hostport,
        },
        None => {
            // 读不出来：整条地址去掉查询与片段；有 userinfo 时只留 `@` 之后
            let cut = url.find(['?', '#']).map_or(url, |i| &url[..i]);
            let cut = cut.rsplit('@').next().unwrap_or(cut).to_owned();
            Identity {
                kind: "host",
                key: Some(cut.to_lowercase()),
                subject: cut,
            }
        }
    }
}

/// -> (小写协议, 小写 `host[:port]`（默认端口省去）, 去掉末尾 `/` 的路径)
fn parse_url(url: &str) -> Option<(String, String, String)> {
    let (scheme, rest) = url.trim().split_once("://")?;
    if scheme.is_empty()
        || !scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
    {
        return None;
    }
    let scheme = scheme.to_lowercase();
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    let hostport = authority.rsplit('@').next().unwrap_or(authority);
    let (host, port) = match hostport.rfind(':') {
        Some(i) if !hostport[i..].contains(']') => (&hostport[..i], &hostport[i + 1..]),
        _ => (hostport, ""),
    };
    if host.is_empty() {
        return None;
    }
    let default = match scheme.as_str() {
        "http" | "ws" => "80",
        "https" | "wss" => "443",
        _ => "",
    };
    let host = host.to_lowercase();
    let hostport = if port.is_empty() || port == default {
        host
    } else {
        format!("{host}:{port}")
    };
    let path = tail.find(['?', '#']).map_or(tail, |i| &tail[..i]);
    Some((scheme, hostport, path.trim_end_matches('/').to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn cmd(command: &str, list: &[&str]) -> (String, String) {
        let id = identify(None, Some(command), &args(list)).unwrap();
        (id.kind.into(), id.subject)
    }

    fn pair(kind: &str, subject: &str) -> (String, String) {
        (kind.into(), subject.into())
    }

    #[test]
    fn host_keeps_port_and_drops_userinfo_path_query() {
        let host = |u: &str| identify(Some(u), None, &[]).unwrap().subject;
        assert_eq!(
            host("https://MCP.Example.com/v1?token=abc"),
            "mcp.example.com"
        );
        assert_eq!(host("http://localhost:3000/mcp"), "localhost:3000");
        assert_eq!(host("https://user:pw@api.test:8443/x#f"), "api.test:8443");
        assert_eq!(host("https://api.test:443/x"), "api.test");
        assert_eq!(host("http://[::1]:8080/mcp"), "[::1]:8080");
        let id = identify(Some("https://u:secret@h.test/p"), None, &[]).unwrap();
        assert_eq!((id.kind, id.subject.as_str()), ("host", "h.test"));
    }

    #[test]
    fn unparsable_url_falls_back_to_whole_url_without_query() {
        let id = identify(Some("not a url?token=abc"), None, &[]).unwrap();
        assert_eq!((id.kind, id.subject.as_str()), ("host", "not a url"));
    }

    #[test]
    fn npx_family_takes_package_and_strips_versions() {
        assert_eq!(
            cmd("npx", &["-y", "@playwright/mcp@latest"]),
            pair("npm", "@playwright/mcp")
        );
        assert_eq!(
            cmd("npx", &["@scope/name@1.2.3", "--flag"]),
            pair("npm", "@scope/name")
        );
        assert_eq!(cmd("npx", &["name@latest"]), pair("npm", "name"));
        assert_eq!(cmd("npx", &["@scope/name"]), pair("npm", "@scope/name"));
        assert_eq!(cmd("bunx", &["pkg"]), pair("npm", "pkg"));
        assert_eq!(cmd("pnpx", &["pkg@2"]), pair("npm", "pkg"));
        assert_eq!(
            cmd("npx", &["-p", "real-pkg", "bin"]),
            pair("npm", "real-pkg")
        );
        assert_eq!(
            cmd("npx", &["--package=real@1", "bin"]),
            pair("npm", "real")
        );
        assert_eq!(cmd("pnpm", &["dlx", "pkg@1"]), pair("npm", "pkg"));
        assert_eq!(cmd("yarn", &["dlx", "-q", "pkg"]), pair("npm", "pkg"));
        assert_eq!(cmd("npm", &["exec", "--", "pkg"]), pair("npm", "pkg"));
        assert_eq!(cmd("/usr/local/bin/npx", &["pkg"]), pair("npm", "pkg"));
        assert_eq!(cmd("NPX.CMD", &["pkg"]), pair("npm", "pkg"));
        assert_eq!(
            cmd("C:\\Program Files\\nodejs\\npx.exe", &["pkg"]),
            pair("npm", "pkg")
        );
    }

    #[test]
    fn pnpm_without_dlx_is_a_program() {
        assert_eq!(cmd("pnpm", &["start"]), pair("program", "pnpm"));
    }

    #[test]
    fn uvx_family_takes_pypi_package() {
        assert_eq!(
            cmd("uvx", &["mcp-server-git"]),
            pair("pypi", "mcp-server-git")
        );
        assert_eq!(cmd("uvx", &["pkg==1.2"]), pair("pypi", "pkg"));
        assert_eq!(cmd("uvx", &["pkg@latest"]), pair("pypi", "pkg"));
        assert_eq!(cmd("uvx", &["pkg[extra]==1"]), pair("pypi", "pkg"));
        assert_eq!(
            cmd("uvx", &["--from", "real-pkg>=2", "tool"]),
            pair("pypi", "real-pkg")
        );
        assert_eq!(cmd("uvx", &["--from=real", "tool"]), pair("pypi", "real"));
        assert_eq!(cmd("uvx", &["--with", "extra", "pkg"]), pair("pypi", "pkg"));
        assert_eq!(cmd("pipx", &["run", "pkg"]), pair("pypi", "pkg"));
        assert_eq!(
            cmd("uv", &["tool", "run", "--from", "x", "t"]),
            pair("pypi", "x")
        );
        assert_eq!(cmd("uv", &["tool", "run", "pkg"]), pair("pypi", "pkg"));
        assert_eq!(cmd("uv", &["run", "server.py"]), pair("program", "uv"));
    }

    #[test]
    fn app_bundle_path_gives_app_name() {
        assert_eq!(
            cmd("/Applications/Codex Computer Use.app/Contents/MacOS/x", &[]),
            pair("app", "Codex Computer Use")
        );
        assert_eq!(
            cmd("C:\\Tools\\Foo.APP\\bin\\x.exe", &[]),
            pair("app", "Foo")
        );
    }

    #[test]
    fn interpreters_give_script_basename() {
        assert_eq!(
            cmd("node", &["/srv/mcp/server.js", "--port", "1"]),
            pair("program", "server.js")
        );
        assert_eq!(
            cmd("node", &["--max-old-space-size=4", "a/b.js"]),
            pair("program", "b.js")
        );
        assert_eq!(cmd("python3", &["-u", "srv.py"]), pair("program", "srv.py"));
        assert_eq!(cmd("python", &["srv.py"]), pair("program", "srv.py"));
        assert_eq!(
            cmd("deno", &["run", "-A", "main.ts"]),
            pair("program", "main.ts")
        );
        assert_eq!(
            cmd("bun", &["run", "index.ts"]),
            pair("program", "index.ts")
        );
        assert_eq!(cmd("ruby", &["s.rb"]), pair("program", "s.rb"));
        assert_eq!(cmd("node", &[]), pair("program", "node"));
        assert_eq!(
            cmd("/usr/bin/my-server", &["--x"]),
            pair("program", "my-server")
        );
    }

    #[test]
    fn nothing_to_identify_is_none() {
        assert_eq!(identify(None, None, &[]), None);
    }

    fn catalog_of(
        url: Option<&str>,
        command: Option<&str>,
        list: &[&str],
    ) -> Option<McpCatalogAbout> {
        about(url, command, &args(list)).unwrap().catalog
    }

    #[test]
    fn npm_matches_catalog_regardless_of_version_and_case() {
        assert!(catalog_of(None, Some("npx"), &["@playwright/mcp@0.0.30"]).is_some());
        assert!(catalog_of(None, Some("npx"), &["@Playwright/MCP"]).is_some());
        assert!(catalog_of(None, Some("npx"), &["@playwright/other"]).is_none());
        let a = about(None, Some("npx"), &args(&["@playwright/mcp@0.0.30"])).unwrap();
        assert_eq!(
            (a.kind.as_str(), a.subject.as_str()),
            ("npm", "@playwright/mcp")
        );
    }

    #[test]
    fn host_matches_catalog_ignoring_trailing_slash_query_and_default_port() {
        assert!(catalog_of(Some("https://mcp.context7.com/mcp/"), None, &[]).is_some());
        assert!(catalog_of(Some("HTTPS://MCP.context7.com:443/mcp?k=v#x"), None, &[]).is_some());
        assert!(catalog_of(Some("https://u:p@mcp.context7.com/mcp"), None, &[]).is_some());
    }

    #[test]
    fn different_url_or_kind_does_not_match() {
        assert!(catalog_of(Some("https://mcp.context7.com/other"), None, &[]).is_none());
        assert!(catalog_of(Some("http://mcp.context7.com/mcp"), None, &[]).is_none());
        // 同一个包名当作 PyPI 包不匹配 npm 条目
        assert!(catalog_of(None, Some("uvx"), &["chrome-devtools-mcp"]).is_none());
        // 程序、应用不参与匹配
        assert!(catalog_of(None, Some("node"), &["context7.js"]).is_none());
    }

    fn from_of(url: Option<&str>, command: Option<&str>, list: &[&str]) -> Option<McpFrom> {
        from(url, command, &args(list))
    }

    /// 来源按源码仓库的 GitHub 账号认：发布方字段写法不同（`microsoft` / `microsoft.com`）也归同一个账号
    #[test]
    fn from_is_the_github_owner_of_the_source_repo() {
        let playwright = from_of(None, Some("npx"), &["@playwright/mcp@latest"]).unwrap();
        assert_eq!(
            playwright,
            McpFrom {
                label: "microsoft".into(),
                github: true,
                id: "microsoft/playwright-mcp".into(),
            }
        );
        // 全名 com.microsoft/…：发布方字段是 microsoft.com，账号仍是 microsoft
        let powerbi = from_of(
            None,
            Some("npx"),
            &["-y", "@microsoft/powerbi-modeling-mcp"],
        )
        .unwrap();
        assert_eq!(
            (powerbi.label.as_str(), powerbi.github),
            ("microsoft", true)
        );
        let supabase = from_of(Some("https://mcp.supabase.com/mcp"), None, &[]).unwrap();
        assert_eq!(supabase.label, "supabase");
        assert_eq!(supabase.id, "com.supabase/mcp");
    }

    #[test]
    fn from_is_none_when_not_in_the_bundled_board() {
        assert!(from_of(
            None,
            Some("npx"),
            &["@modelcontextprotocol/server-filesystem"]
        )
        .is_none());
        assert!(from_of(None, Some("node"), &["server.js"]).is_none());
        // 不按服务名认：名字像也没用，只看定义
        assert!(from_of(Some("https://example.com/playwright"), None, &[]).is_none());
    }
}
