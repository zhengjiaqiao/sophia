//! 哪些条目上榜、进搜索（#695 第 2 条）。依据与实测数写在 `docs/decisions/2026-12-15-695-mcp-discover-data.md`。
//!
//! GitHub MCP Registry（榜单与搜索）按顺序：
//! 1. 远程地址在 `server.smithery.ai` / `run.tools` 的去掉（代理托管，不是服务本身）；
//! 2. 仓库名、话题、条目说明三处都没自称 MCP 的去掉（说不清，例：microsoft/markitdown）；
//! 3. 条目只是仓库里的一个子目录、仓库名与话题都不含 mcp 的去掉（star 是整个大项目的，例：netdata）；
//! 4. 人工剔除名单（程序放过、但不该上榜的）；人工放回名单（被 2、3 误伤的）在 2、3 之前看；
//! 5. 同一个仓库 + 子目录只留一条（`dedupe`），榜单上再一个仓库一行（`board_rows`）。
//!
//! 官方 MCP Registry（只进搜索）：只留 `active`、最新版；去掉 1、人工剔除的、翻译不出装法的。

use super::translate::translate;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// 代理托管的远程：服务本身不在那里
pub const PROXY_HOSTS: [&str; 2] = ["server.smithery.ai", "run.tools"];

/// 人工名单与装法修正表（`data/market/mcp-rules.json`）。名单由每日任务用；修正表随快照发给客户端
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Rules {
    /// 全名 → 为什么不上榜、不进搜索
    pub drop: BTreeMap<String, String>,
    /// 全名 → 为什么放回（程序规则误伤的）
    pub keep: BTreeMap<String, String>,
    /// 全名 → 装法修正
    pub overrides: BTreeMap<String, super::McpOverride>,
}

/// 为什么没进（每日任务的日志用；英文标签）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dropped {
    ProxyRemote,
    NotMcp,
    Subfolder,
    Manual,
    Inactive,
    NoInstall,
}

impl Dropped {
    pub fn label(self) -> &'static str {
        match self {
            Dropped::ProxyRemote => "proxy-remote",
            Dropped::NotMcp => "not-mcp",
            Dropped::Subfolder => "subfolder-of-big-project",
            Dropped::Manual => "manual",
            Dropped::Inactive => "inactive",
            Dropped::NoInstall => "no-install",
        }
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 远程地址在代理托管的主机上
pub fn proxy_remote(server: &Value) -> bool {
    server
        .get("remotes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|r| {
            let url = text(r, "url").to_ascii_lowercase();
            PROXY_HOSTS.iter().any(|h| url.contains(h))
        })
}

/// 名字里自称 MCP：`mcp`、`model-context` / `modelcontext`
fn mcpish(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    s.contains("mcp") || s.contains("model-context") || s.contains("modelcontext")
}

/// 说明里自称 MCP：独立的词 `mcp`，或 `model context protocol`
fn says_mcp(desc: &str) -> bool {
    let d = desc.to_ascii_lowercase();
    if d.contains("model context protocol") {
        return true;
    }
    d.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|w| w == "mcp")
}

/// GitHub 收录的一条（`servers[i]`：`{server: {…, _meta: {…github}}}`）的仓库信息
pub(crate) fn github_meta(item: &Value) -> Option<&Value> {
    item.get("server")?
        .get("_meta")?
        .get("io.modelcontextprotocol.registry/publisher-provided")?
        .get("github")
}

/// GitHub 收录的一条留不留（不含去重）
pub fn github_verdict(item: &Value, rules: &Rules) -> Result<(), Dropped> {
    let Some(server) = item.get("server") else {
        return Err(Dropped::NoInstall);
    };
    let name = text(server, "name");
    if proxy_remote(server) {
        return Err(Dropped::ProxyRemote);
    }
    if rules.drop.contains_key(name) {
        return Err(Dropped::Manual);
    }
    if !rules.keep.contains_key(name) {
        let meta = github_meta(item);
        let repo = meta.map(|m| text(m, "nameWithOwner")).unwrap_or_default();
        let name_has = mcpish(repo);
        let topic_has = meta
            .and_then(|m| m.get("topics"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .any(mcpish);
        if !(name_has || topic_has || says_mcp(text(server, "description"))) {
            return Err(Dropped::NotMcp);
        }
        let sub = server
            .get("repository")
            .map(|r| text(r, "subfolder").trim_matches('/'))
            .unwrap_or_default();
        if !(sub.is_empty() || name_has || topic_has) {
            return Err(Dropped::Subfolder);
        }
    }
    if translate(server, rules.overrides.get(name)).is_none() {
        return Err(Dropped::NoInstall);
    }
    Ok(())
}

/// 官方 Registry 的一条（`ServerResponse`）留不留
pub fn official_verdict(item: &Value, rules: &Rules) -> Result<(), Dropped> {
    let official = item
        .get("_meta")
        .and_then(|m| m.get("io.modelcontextprotocol.registry/official"));
    let status = official.map(|m| text(m, "status")).unwrap_or_default();
    let latest = official
        .and_then(|m| m.get("isLatest"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if status != "active" || !latest {
        return Err(Dropped::Inactive);
    }
    let Some(server) = item.get("server") else {
        return Err(Dropped::NoInstall);
    };
    let name = text(server, "name");
    if proxy_remote(server) {
        return Err(Dropped::ProxyRemote);
    }
    if rules.drop.contains_key(name) {
        return Err(Dropped::Manual);
    }
    if translate(server, rules.overrides.get(name)).is_none() {
        return Err(Dropped::NoInstall);
    }
    Ok(())
}

/// 源码仓库 `owner/name`（小写）：只认 GitHub 地址；别的为 None
pub fn repo_key(server: &Value) -> Option<String> {
    let url = server.get("repository").map(|r| text(r, "url"))?.trim();
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let rest = rest.strip_prefix("www.").unwrap_or(rest);
    let rest = rest
        .get(..11)
        .filter(|h| h.eq_ignore_ascii_case("github.com/"))
        .map(|_| &rest[11..])?;
    let mut parts = rest.split('/').filter(|p| !p.is_empty());
    let owner = parts.next()?;
    let repo = parts.next()?;
    let repo = repo.split(['#', '?']).next()?;
    let repo = repo.strip_suffix(".git").unwrap_or(repo);
    (!owner.is_empty() && !repo.is_empty())
        .then(|| format!("{}/{}", owner.to_lowercase(), repo.to_lowercase()))
}

/// 仓库 + 子目录（小写，子目录去掉首尾 `/`）：同一份源码。没有仓库的用全名，各算各的
pub fn source_key(server: &Value) -> String {
    match repo_key(server) {
        Some(repo) => {
            let sub = server
                .get("repository")
                .map(|r| text(r, "subfolder").trim_matches('/').to_lowercase())
                .unwrap_or_default();
            format!("{repo}#{sub}")
        }
        None => format!("name:{}", text(server, "name")),
    }
}

/// 同一份源码（仓库 + 子目录）只留第一条；`items` 的先后就是优先次序
pub fn dedupe<T>(items: Vec<T>, key: impl Fn(&T) -> String) -> Vec<T> {
    let mut seen = BTreeSet::new();
    items.into_iter().filter(|i| seen.insert(key(i))).collect()
}

/// 同一仓库的几条里先留哪条：全名里含仓库名的在前，其次按全名
pub fn prefer_in_repo(full_name: &str, repo: &str) -> (bool, String) {
    let repo_name = repo.rsplit('/').next().unwrap_or(repo).to_lowercase();
    let full = full_name.to_lowercase();
    (!full.contains(&repo_name), full)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn gh(name: &str, repo: &str, topics: &[&str], desc: &str, sub: Option<&str>) -> Value {
        let mut repository = json!({"url": format!("https://github.com/{repo}")});
        if let Some(sub) = sub {
            repository["subfolder"] = json!(sub);
        }
        json!({"server": {
            "name": name, "description": desc, "repository": repository,
            "packages": [{"registryType": "npm", "identifier": "x", "transport": {"type": "stdio"}}],
            "_meta": {"io.modelcontextprotocol.registry/publisher-provided": {"github": {
                "nameWithOwner": repo, "stargazerCount": 10, "topics": topics}}}}})
    }

    #[test]
    fn github_rules_in_order() {
        let rules = Rules::default();
        // 三处都没自称 MCP
        let markitdown = gh(
            "microsoft/markitdown",
            "microsoft/markitdown",
            &["markdown"],
            "Convert files to Markdown",
            None,
        );
        assert_eq!(github_verdict(&markitdown, &rules), Err(Dropped::NotMcp));
        // 说明里自称就算
        let said = gh("a/b", "a/b", &[], "An MCP server for x", None);
        assert_eq!(github_verdict(&said, &rules), Ok(()));
        // 子目录、仓库名与话题都不含 mcp：star 是整个项目的
        let netdata = gh(
            "io.github.netdata/mcp-server",
            "netdata/netdata",
            &["monitoring"],
            "Netdata MCP server",
            Some("src/web/mcp"),
        );
        assert_eq!(github_verdict(&netdata, &rules), Err(Dropped::Subfolder));
        // 人工放回、人工剔除
        let rules = Rules {
            keep: [("io.github.netdata/mcp-server".to_string(), "x".to_string())].into(),
            drop: [("a/b".to_string(), "x".to_string())].into(),
            ..Rules::default()
        };
        assert_eq!(github_verdict(&netdata, &rules), Ok(()));
        assert_eq!(github_verdict(&said, &rules), Err(Dropped::Manual));
    }

    #[test]
    fn proxy_remotes_and_inactive_official_entries_are_dropped() {
        let rules = Rules::default();
        let smithery = json!({"server": {"name": "ai.smithery/smithery-notion", "description": "x",
            "remotes": [{"type": "streamable-http", "url": "https://server.smithery.ai/notion/mcp"}]},
            "_meta": {"io.modelcontextprotocol.registry/official": {"status": "active", "isLatest": true}}});
        assert_eq!(
            official_verdict(&smithery, &rules),
            Err(Dropped::ProxyRemote)
        );
        let old = json!({"server": {"name": "com.notion/mcp", "description": "x",
            "remotes": [{"type": "streamable-http", "url": "https://mcp.notion.com/mcp"}]},
            "_meta": {"io.modelcontextprotocol.registry/official": {"status": "deprecated"}}});
        assert_eq!(official_verdict(&old, &rules), Err(Dropped::Inactive));
        let ok = json!({"server": {"name": "com.notion/mcp", "description": "x",
            "remotes": [{"type": "streamable-http", "url": "https://mcp.notion.com/mcp"}]},
            "_meta": {"io.modelcontextprotocol.registry/official": {"status": "active", "isLatest": true}}});
        assert_eq!(official_verdict(&ok, &rules), Ok(()));
    }

    #[test]
    fn repo_and_source_keys() {
        let s = json!({"name": "x/y", "repository": {"url": "https://github.com/MakeNotion/Notion-MCP-Server.git", "subfolder": "/pkg/"}});
        assert_eq!(
            repo_key(&s).as_deref(),
            Some("makenotion/notion-mcp-server")
        );
        assert_eq!(source_key(&s), "makenotion/notion-mcp-server#pkg");
        let gitlab = json!({"name": "x/y", "repository": {"url": "https://gitlab.com/a/b"}});
        assert_eq!(repo_key(&gitlab), None);
        assert_eq!(source_key(&gitlab), "name:x/y");
        assert_eq!(
            dedupe(vec!["a1", "b", "a2"], |s| s[..1].to_string()),
            ["a1", "b"]
        );
        assert!(
            prefer_in_repo("io.github.mapbox/mcp-server", "mapbox/mcp-server")
                < prefer_in_repo("io.github.mapbox/mcp-devkit-server", "mapbox/mcp-server")
        );
    }
}
