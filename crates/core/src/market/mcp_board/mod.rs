//! MCP `发现`（#695）：榜单与搜索只看数据，不再有人挑的精选。两份目录：GitHub MCP Registry（自带仓库 star，
//! 榜单只用它）与官方 MCP Registry（搜索两份都查）。每日数据任务（`src/bin/mcp-board.rs`）把原文过滤、排好、
//! 裁剪，签名后发布；客户端取快照、验签、在本机查。**不联网、不异步**：这里只有纯函数。
//!
//! - `translate`：目录条目 → 安装定义（两边共用，按全名套修正表）
//! - `filter`：上不上榜、进不进搜索，人工名单
//! - `weekly`：每日存档与近一周新增
//! - `snapshot`：两份发布物的格式、生成与读取
//! - `search`：搜索的相关度三档与排序
//! - 本文件：榜单（一个仓库一行）与首屏货架

pub mod filter;
pub mod search;
pub mod snapshot;
pub mod translate;
pub mod weekly;

pub use translate::{publisher_of, server_name, translate, McpOverride, RegistryHit};

use snapshot::{BoardServer, BoardSnapshot};
use std::collections::BTreeSet;

/// 完整榜单最多几行（两组各自）
pub const FULL_ROWS: usize = 100;

/// 随包的榜单快照（没有近一周：随包时的近一周会过时，首屏只出总榜）
const BUNDLED_BOARD: &str = include_str!("../../../data/market/mcp-board.json");

/// 人工名单与装法修正表（每日任务读；修正表随快照发）
pub const RULES_JSON: &str = include_str!("../../../data/market/mcp-rules.json");

pub fn bundled_board() -> BoardSnapshot {
    snapshot::parse_board(BUNDLED_BOARD.as_bytes()).expect("bundled mcp-board.json")
}

/// 随包快照里的一条（翻得出装法的）
pub struct BundledItem {
    /// 全名（`microsoft/playwright-mcp`）
    pub id: String,
    /// 源码仓库 `owner/name`
    pub repo: Option<String>,
    pub entry: crate::market::McpCatalogEntry,
}

/// 随包快照里每一条翻出的条目（翻不出装法的跳过）：「我的」里认出已装的服务是谁、从哪来（`mcp::about`）
pub fn bundled_catalog() -> Vec<BundledItem> {
    let snap = bundled_board();
    snap.servers
        .iter()
        .filter_map(|s| {
            let hit = translate(&s.server, snap.overrides.get(name_of(s)))?;
            Some(BundledItem {
                id: hit.id,
                repo: s.repo.clone(),
                entry: hit.entry,
            })
        })
        .collect()
}

pub fn rules() -> filter::Rules {
    serde_json::from_str(RULES_JSON).expect("mcp-rules.json")
}

/// 仓库 `owner/name` 的 owner（小写）；没有仓库时用发布方（货架上「同一作者最多 2 张」）
pub fn owner_key(s: &BoardServer) -> String {
    match s.repo.as_deref().and_then(|r| r.split('/').next()) {
        Some(owner) => owner.to_lowercase(),
        None => publisher_of(s.server["name"].as_str().unwrap_or_default()).to_lowercase(),
    }
}

/// 一行的身份：目录里的全名
pub fn name_of(s: &BoardServer) -> &str {
    s.server["name"].as_str().unwrap_or_default()
}

/// 两组榜单（下标指 `snapshot.servers`）：一个仓库一行（star 是仓库的，并排就是同一个数重复，
/// 取快照里排在前面的那条），各取前 `FULL_ROWS`。`近一周热门` 只收新增大于 0 的，没有近一周数据为 None
pub fn boards(snapshot: &BoardSnapshot) -> (Option<Vec<usize>>, Vec<usize>) {
    let mut seen = BTreeSet::new();
    let rows: Vec<usize> = (0..snapshot.servers.len())
        .filter(|&i| {
            let s = &snapshot.servers[i];
            seen.insert(match &s.repo {
                Some(repo) => repo.to_lowercase(),
                None => format!("name:{}", name_of(s)),
            })
        })
        .collect();
    let mut total: Vec<usize> = rows.clone();
    total.sort_by_key(|&i| std::cmp::Reverse(snapshot.servers[i].stars.unwrap_or(0)));
    total.truncate(FULL_ROWS);
    let week = snapshot.week_from.as_ref().map(|_| {
        let mut week: Vec<usize> = rows
            .iter()
            .copied()
            .filter(|&i| snapshot.servers[i].weekly.unwrap_or(0) > 0)
            .collect();
        week.sort_by_key(|&i| {
            let s = &snapshot.servers[i];
            (
                std::cmp::Reverse(s.weekly.unwrap_or(0)),
                std::cmp::Reverse(s.stars.unwrap_or(0)),
            )
        });
        week.truncate(FULL_ROWS);
        week
    });
    (week, total)
}

/// 首屏两组各 6 张（照 skill：`总榜` 不重复 `近一周热门` 已有的、同一作者两组合计最多 2 张）
pub fn shelves(
    snapshot: &BoardSnapshot,
    week: Option<&[usize]>,
    total: &[usize],
) -> (Vec<usize>, Vec<usize>) {
    let key = |i: &usize| name_of(&snapshot.servers[*i]).to_string();
    let owner = |i: &usize| owner_key(&snapshot.servers[*i]);
    let (w, t) = super::discover::shelf_by(week, total, key, owner);
    (
        w.into_iter().copied().collect(),
        t.into_iter().copied().collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(name: &str, repo: Option<&str>, stars: u64, weekly: Option<u64>) -> BoardServer {
        BoardServer {
            server: json!({"name": name}),
            repo: repo.map(str::to_string),
            stars: Some(stars),
            weekly,
        }
    }

    #[test]
    fn boards_one_row_per_repo_and_week_only_with_data() {
        let mut snap = BoardSnapshot {
            schema: snapshot::SCHEMA,
            generated_at: 0,
            week_from: Some("2026-12-08".into()),
            sources: String::new(),
            overrides: Default::default(),
            servers: vec![
                row("ms/azure", Some("microsoft/mcp"), 900, Some(10)),
                row("ms/fabric", Some("Microsoft/MCP"), 900, Some(10)),
                row("a/b", Some("a/b"), 500, Some(40)),
                row("c/d", Some("c/d"), 100, Some(0)),
                row("e/f", None, 50, None),
            ],
        };
        let (week, total) = boards(&snap);
        assert_eq!(total, [0, 2, 3, 4]);
        assert_eq!(week, Some(vec![2, 0]));
        snap.week_from = None;
        assert_eq!(boards(&snap).0, None);
    }

    #[test]
    fn shelves_cap_each_owner_at_two_and_skip_week_items_in_total() {
        let servers: Vec<BoardServer> = (0..10)
            .map(|i| {
                let owner = if i < 4 {
                    "big".to_string()
                } else {
                    format!("o{i}")
                };
                row(
                    &format!("{owner}/s{i}"),
                    Some(&format!("{owner}/r{i}")),
                    100 - i,
                    Some(10 - i),
                )
            })
            .collect();
        let snap = BoardSnapshot {
            schema: snapshot::SCHEMA,
            generated_at: 0,
            week_from: Some("2026-12-08".into()),
            sources: String::new(),
            overrides: Default::default(),
            servers,
        };
        let (week, total) = boards(&snap);
        let (w, t) = shelves(&snap, week.as_deref(), &total);
        // big 只出两张；总榜不再出近一周已有的
        assert_eq!(w, [0, 1, 4, 5, 6, 7]);
        assert_eq!(t, [8, 9]);
    }

    #[test]
    fn bundled_data_parses() {
        let board = bundled_board();
        assert!(board.servers.len() > 500, "{}", board.servers.len());
        assert!(board.week_from.is_none());
        let rules = rules();
        for name in rules.overrides.keys() {
            assert!(
                board.servers.iter().any(|s| name_of(s) == name) || name.contains('.'),
                "{name}"
            );
        }
    }
}
