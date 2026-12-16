//! 两份发布物（每日任务生成、签名；客户端验签后在本机用）：
//! - 榜单快照 `mcp-board.json`：GitHub 收录过滤后的全部条目（带累计 star、近一周新增）+ 装法修正表。
//!   随包也带一份（没有近一周：随包时的近一周会过时）
//! - 官方索引 `mcp-index.json.zst`：官方 Registry 过滤、裁剪后的条目，只进搜索；首次全量、之后增量
//!
//! 条目只留装与搜要的字段（`trim`）；不带 GitHub Registry 的 README（不转发它，#695 第 7 条）。

use super::filter::{
    self, github_meta, official_verdict, prefer_in_repo, source_key, Dropped, Rules,
};
use super::weekly::{self, StarsDay};
use super::McpOverride;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

/// 两份发布物的格式版本：客户端只认自己懂的
pub const SCHEMA: u32 = 1;

/// 数据出处（界面「数据来自 …」与发布物里都写）
pub const SOURCES: &str = "GitHub MCP Registry (https://github.com/mcp), Official MCP Registry (https://registry.modelcontextprotocol.io, CC0)";

/// 榜单快照里的一条
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardServer {
    /// 裁剪后的 `server` 对象（官方 schema）
    pub server: Value,
    /// GitHub 仓库 `owner/name`（大小写照 GitHub）
    #[serde(default)]
    pub repo: Option<String>,
    /// 仓库累计 star
    #[serde(default)]
    pub stars: Option<u64>,
    /// 近一周新增；没有近一周数据（上线头 7 天、随包快照、仓库新出现）为 None
    #[serde(default)]
    pub weekly: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardSnapshot {
    pub schema: u32,
    /// 生成时刻（unix 秒）
    pub generated_at: u64,
    /// 近一周从哪天算起（`YYYY-MM-DD`）；None＝没有近一周，首屏只出总榜
    #[serde(default)]
    pub week_from: Option<String>,
    #[serde(default)]
    pub sources: String,
    /// 全名 → 装法修正
    #[serde(default)]
    pub overrides: BTreeMap<String, McpOverride>,
    /// 累计 star 降序
    pub servers: Vec<BoardServer>,
}

/// 官方索引（文件形式；客户端读的是 `IndexView`）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexFile {
    pub schema: u32,
    /// 上游取数的时刻（RFC 3339）：下一次增量的 `updated_since`
    pub synced_at: String,
    pub generated_at: u64,
    #[serde(default)]
    pub sources: String,
    pub servers: Vec<Value>,
}

/// 只留装与搜要的字段
pub fn trim(server: &Value) -> Value {
    const TOP: [&str; 4] = ["name", "title", "description", "websiteUrl"];
    const PACKAGE: [&str; 8] = [
        "registryType",
        "identifier",
        "version",
        "transport",
        "runtimeHint",
        "runtimeArguments",
        "packageArguments",
        "environmentVariables",
    ];
    let mut out = Map::new();
    for key in TOP {
        if let Some(v) = server
            .get(key)
            .filter(|v| v.as_str().is_some_and(|s| !s.is_empty()))
        {
            out.insert(key.into(), v.clone());
        }
    }
    if let Some(repo) = server.get("repository").and_then(Value::as_object) {
        let kept: Map<String, Value> = repo
            .iter()
            .filter(|(k, _)| matches!(k.as_str(), "url" | "subfolder"))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        if !kept.is_empty() {
            out.insert("repository".into(), Value::Object(kept));
        }
    }
    if let Some(packages) = server.get("packages").and_then(Value::as_array) {
        let kept: Vec<Value> = packages
            .iter()
            .filter_map(Value::as_object)
            .map(|p| {
                Value::Object(
                    p.iter()
                        .filter(|(k, _)| PACKAGE.contains(&k.as_str()))
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect(),
                )
            })
            .collect();
        if !kept.is_empty() {
            out.insert("packages".into(), Value::Array(kept));
        }
    }
    if let Some(remotes) = server
        .get("remotes")
        .filter(|r| r.as_array().is_some_and(|a| !a.is_empty()))
    {
        out.insert("remotes".into(), remotes.clone());
    }
    Value::Object(out)
}

/// 每日任务一次的统计（日志用）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BuildReport {
    pub fetched: usize,
    pub dropped: BTreeMap<&'static str, usize>,
    pub duplicates: usize,
    pub kept: usize,
}

impl BuildReport {
    fn drop(&mut self, why: Dropped) {
        *self.dropped.entry(why.label()).or_default() += 1;
    }
}

/// 当天各仓库的累计 star（存档用）：GitHub 收录的全部条目，不过滤
pub fn stars_today(github: &[Value], today: &str) -> StarsDay {
    let mut stars = BTreeMap::new();
    for item in github {
        let Some(meta) = github_meta(item) else {
            continue;
        };
        let repo = meta.get("nameWithOwner").and_then(Value::as_str);
        let count = meta.get("stargazerCount").and_then(Value::as_u64);
        if let (Some(repo), Some(count)) = (repo, count) {
            stars.insert(repo.to_lowercase(), count);
        }
    }
    StarsDay {
        date: today.to_string(),
        stars,
    }
}

/// 榜单快照：GitHub 收录过滤 → 同一份源码只留一条 → 带上 star 与近一周新增，累计 star 降序。
/// `archive` 是此前几天的存档（找 7 天前那份算近一周）
pub fn build_board(
    github: &[Value],
    rules: &Rules,
    today: &str,
    archive: &[StarsDay],
    generated_at: u64,
) -> (BoardSnapshot, StarsDay, BuildReport) {
    let mut report = BuildReport {
        fetched: github.len(),
        ..BuildReport::default()
    };
    let day = stars_today(github, today);
    let base = weekly::base_day(today, archive);
    let week = base.map(|b| weekly::weekly(&day, b));
    let mut kept: Vec<BoardServer> = Vec::new();
    for item in github {
        if let Err(why) = filter::github_verdict(item, rules) {
            report.drop(why);
            continue;
        }
        let server = &item["server"];
        let meta = github_meta(item);
        let repo = meta
            .and_then(|m| m.get("nameWithOwner"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let stars = meta
            .and_then(|m| m.get("stargazerCount"))
            .and_then(Value::as_u64);
        let weekly = match (&week, &repo) {
            (Some(w), Some(r)) => w.get(&r.to_lowercase()).copied(),
            _ => None,
        };
        kept.push(BoardServer {
            server: trim(server),
            repo,
            stars,
            weekly,
        });
    }
    kept.sort_by(|a, b| {
        b.stars.cmp(&a.stars).then_with(|| {
            let key = |s: &BoardServer| {
                prefer_in_repo(
                    s.server["name"].as_str().unwrap_or_default(),
                    s.repo.as_deref().unwrap_or_default(),
                )
            };
            key(a).cmp(&key(b))
        })
    });
    let before = kept.len();
    let kept = filter::dedupe(kept, |s| source_key(&s.server));
    report.duplicates = before - kept.len();
    report.kept = kept.len();
    (
        BoardSnapshot {
            schema: SCHEMA,
            generated_at,
            week_from: base.map(|b| b.date.clone()),
            sources: SOURCES.into(),
            overrides: rules.overrides.clone(),
            servers: kept,
        },
        day,
        report,
    )
}

/// 官方索引：`previous` 是上一份（增量时）的条目，`fetched` 是这次从上游取到的 `ServerResponse`。
/// 取到的同名条目替换旧的（停用的、被滤掉的就此移除），其余旧条目照留；按全名排
pub fn build_index(
    previous: Vec<Value>,
    fetched: &[Value],
    rules: &Rules,
) -> (Vec<Value>, BuildReport) {
    let mut report = BuildReport {
        fetched: fetched.len(),
        ..BuildReport::default()
    };
    let name_of = |v: &Value| {
        v.get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let mut by_name: BTreeMap<String, Value> = previous
        .into_iter()
        // 名单可能变了：旧条目也按今天的名单再看一遍
        .filter(|s| !rules.drop.contains_key(&name_of(s)))
        .map(|s| (name_of(&s), s))
        .collect();
    for item in fetched {
        let Some(server) = item.get("server") else {
            continue;
        };
        let name = name_of(server);
        by_name.remove(&name);
        match official_verdict(item, rules) {
            Ok(()) => {
                by_name.insert(name, trim(server));
            }
            Err(why) => report.drop(why),
        }
    }
    report.kept = by_name.len();
    (by_name.into_values().collect(), report)
}

/// 搜索用的一条官方条目：只解出搜要的字段，原文留着（结果行才翻译）。比整份解成 `Value` 省得多
#[derive(Debug)]
pub struct IndexItem {
    pub name: String,
    pub title: String,
    pub description: String,
    /// 源码仓库 `owner/name`（小写）
    pub repo: Option<String>,
    /// 仓库 + 子目录（`filter::source_key`）
    pub source: String,
    /// 搜索比对的那一串（`search::haystack`）
    pub hay: String,
    pub raw: Box<RawValue>,
}

impl IndexItem {
    pub fn server(&self) -> Option<Value> {
        serde_json::from_str(self.raw.get()).ok()
    }
}

/// 读官方索引（已解压的 JSON）。格式版本不认识或读不懂为 None
pub fn parse_index(bytes: &[u8]) -> Option<(String, Vec<IndexItem>)> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct File {
        schema: u32,
        synced_at: String,
        servers: Vec<Box<RawValue>>,
    }
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Light {
        name: String,
        title: String,
        description: String,
        repository: Option<Value>,
    }
    let file: File = serde_json::from_slice(bytes).ok()?;
    if file.schema != SCHEMA {
        return None;
    }
    let items = file
        .servers
        .into_iter()
        .filter_map(|raw| {
            let light: Light = serde_json::from_str(raw.get()).ok()?;
            let probe = serde_json::json!({"name": light.name, "repository": light.repository});
            let repo = filter::repo_key(&probe);
            Some(IndexItem {
                hay: super::search::haystack(
                    &light.name,
                    &light.title,
                    &light.description,
                    repo.as_deref(),
                ),
                repo,
                source: source_key(&probe),
                name: light.name,
                title: light.title,
                description: light.description,
                raw,
            })
        })
        .filter(|i| !i.name.is_empty())
        .collect();
    Some((file.synced_at, items))
}

/// 官方索引发布物解压后的上限（防坏包）
pub const INDEX_MAX_BYTES: usize = 256 * 1024 * 1024;

/// 解开 zstd 压缩的官方索引（`mcp-index.json.zst`）
pub fn unzstd(raw: &[u8]) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut source = raw;
    let mut out = Vec::new();
    let mut decoder = ruzstd::decoding::StreamingDecoder::new(&mut source).ok()?;
    decoder
        .by_ref()
        .take(INDEX_MAX_BYTES as u64 + 1)
        .read_to_end(&mut out)
        .ok()?;
    (out.len() <= INDEX_MAX_BYTES).then_some(out)
}

/// 读榜单快照。格式版本不认识或读不懂为 None
pub fn parse_board(bytes: &[u8]) -> Option<BoardSnapshot> {
    serde_json::from_slice::<BoardSnapshot>(bytes)
        .ok()
        .filter(|s| s.schema == SCHEMA)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn gh(name: &str, repo: &str, stars: u64, sub: Option<&str>) -> Value {
        let mut repository =
            json!({"url": format!("https://github.com/{repo}"), "source": "github", "id": "x"});
        if let Some(sub) = sub {
            repository["subfolder"] = json!(sub);
        }
        json!({"server": {
            "$schema": "s", "name": name, "description": "An MCP server", "version": "1.0.0",
            "repository": repository,
            "packages": [{"registryType": "npm", "identifier": name, "transport": {"type": "stdio"}, "fileSha256": "x"}],
            "_meta": {"io.modelcontextprotocol.registry/publisher-provided": {"github": {
                "nameWithOwner": repo, "stargazerCount": stars, "topics": ["mcp"], "readme": "long"}}}}})
    }

    #[test]
    fn trim_keeps_install_and_search_fields_only() {
        let t = trim(&gh("a/b", "A/b-mcp", 1, Some("pkg"))["server"]);
        assert_eq!(
            t,
            json!({"name": "a/b", "description": "An MCP server",
              "repository": {"url": "https://github.com/A/b-mcp", "subfolder": "pkg"},
              "packages": [{"registryType": "npm", "identifier": "a/b", "transport": {"type": "stdio"}}]})
        );
    }

    #[test]
    fn board_dedupes_same_source_sorts_by_stars_and_adds_weekly() {
        let github = vec![
            gh("io.github.small/one-mcp", "small/one-mcp", 5, None),
            gh(
                "io.github.mapbox/mcp-devkit-server",
                "mapbox/mcp-server",
                300,
                None,
            ),
            gh(
                "io.github.mapbox/mcp-server",
                "mapbox/mcp-server",
                300,
                None,
            ),
            gh(
                "io.github.ms/fabric",
                "microsoft/mcp",
                900,
                Some("servers/fabric"),
            ),
            gh(
                "io.github.ms/azure",
                "microsoft/mcp",
                900,
                Some("servers/azure"),
            ),
        ];
        let base = StarsDay {
            date: "2026-12-08".into(),
            stars: [
                ("small/one-mcp".to_string(), 1),
                ("mapbox/mcp-server".to_string(), 280),
            ]
            .into(),
        };
        let (snap, day, report) = build_board(&github, &Rules::default(), "2026-12-15", &[base], 9);
        let names: Vec<_> = snap
            .servers
            .iter()
            .map(|s| s.server["name"].as_str().unwrap())
            .collect();
        // 同一仓库同一子目录只留全名里含仓库名的那条；不同子目录各留一条
        assert_eq!(
            names,
            [
                "io.github.ms/azure",
                "io.github.ms/fabric",
                "io.github.mapbox/mcp-server",
                "io.github.small/one-mcp"
            ]
        );
        assert_eq!(report.duplicates, 1);
        assert_eq!(snap.week_from.as_deref(), Some("2026-12-08"));
        assert_eq!(snap.servers[2].weekly, Some(20));
        assert_eq!(snap.servers[3].weekly, Some(4));
        // 基数里没有的仓库不进近一周
        assert_eq!(snap.servers[0].weekly, None);
        assert_eq!(day.stars.get("microsoft/mcp"), Some(&900));

        // 没有 7 天前左右的存档：没有近一周
        let (snap, _, _) = build_board(&github, &Rules::default(), "2026-12-15", &[], 9);
        assert!(snap.week_from.is_none());
        assert!(snap.servers.iter().all(|s| s.weekly.is_none()));
        let text = serde_json::to_vec(&snap).unwrap();
        assert_eq!(parse_board(&text), Some(snap));
    }

    fn official(name: &str, status: &str, url: &str) -> Value {
        json!({"server": {"name": name, "description": "d",
            "remotes": [{"type": "streamable-http", "url": url}]},
          "_meta": {"io.modelcontextprotocol.registry/official": {"status": status, "isLatest": true}}})
    }

    #[test]
    fn index_merges_increments_and_drops_deprecated() {
        let rules = Rules::default();
        let (first, report) = build_index(
            Vec::new(),
            &[
                official("com.notion/mcp", "active", "https://mcp.notion.com/mcp"),
                official(
                    "ai.smithery/x",
                    "active",
                    "https://server.smithery.ai/x/mcp",
                ),
                official("com.old/gone", "active", "https://old.example/mcp"),
            ],
            &rules,
        );
        assert_eq!(first.len(), 2);
        assert_eq!(report.dropped.get("proxy-remote"), Some(&1));
        let (next, _) = build_index(
            first,
            &[
                official("com.old/gone", "deprecated", "https://old.example/mcp"),
                official("com.new/one", "active", "https://new.example/mcp"),
            ],
            &rules,
        );
        let names: Vec<_> = next.iter().map(|s| s["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["com.new/one", "com.notion/mcp"]);

        let file = IndexFile {
            schema: SCHEMA,
            synced_at: "2026-12-15T00:00:00Z".into(),
            generated_at: 1,
            sources: SOURCES.into(),
            servers: next,
        };
        let (synced, items) = parse_index(&serde_json::to_vec(&file).unwrap()).unwrap();
        assert_eq!(synced, "2026-12-15T00:00:00Z");
        assert_eq!(items[1].name, "com.notion/mcp");
        assert_eq!(
            items[1].server().unwrap()["remotes"][0]["url"],
            "https://mcp.notion.com/mcp"
        );
        assert!(parse_index(br#"{"schema": 99, "syncedAt": "", "servers": []}"#).is_none());
    }
}
