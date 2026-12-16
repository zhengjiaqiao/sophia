//! 搜索与榜单的排序（#695 已定第 5 条、方案第 3 条）。
//!
//! 搜索：两份都查（榜单快照里的 GitHub 收录 + 官方索引），合在一节；先相关度三档、档内 star 降序、
//! 没 star 的在档末、再按全名：
//! 1. 发布方就是被搜的这家：官方名字前缀的域名主体等于搜索词（`com.notion/…` → notion），或 GitHub owner
//!    去掉常见前后缀后等于搜索词（`makenotion`、`notionhq` → notion）；
//! 2. 服务名（全名最后一段或 title）含搜索词；
//! 3. 只有发布方前缀或说明含搜索词。
//!
//! 已知误判：与那家无关的账号恰好叫 `notion-ai`、`getnotion` 也进第一档；公司账号与品牌差得远（Doist 的
//! Todoist）、域名与品牌不同（`com.microsoft` 搜 azure）进不了第一档。第二档里没 star 的只按全名排，等于无序：
//! 这期先这样，上线后看实际搜索再定。

use std::cmp::Reverse;

/// 搜索里的一条（两份目录共用的读数）
#[derive(Debug, Clone, Copy)]
pub struct Candidate<'a> {
    /// 目录里的全名（`com.notion/mcp`）
    pub name: &'a str,
    pub title: &'a str,
    pub description: &'a str,
    /// 源码仓库 `owner/name`（GitHub；大小写不论）
    pub repo: Option<&'a str>,
    pub stars: Option<u64>,
    /// 小写的全名、title、说明、仓库拼在一起（`haystack`）：先用它筛，几万条也快
    pub hay: &'a str,
}

/// 搜索时比对的那一串：全名、title、说明、仓库，小写，用换行隔开（搜索词里没有换行）
pub fn haystack(name: &str, title: &str, description: &str, repo: Option<&str>) -> String {
    [name, title, description, repo.unwrap_or_default()]
        .join("\n")
        .to_lowercase()
}

/// 去前后缀时认的（可叠加去）：`makenotion` → notion、`notionhq` → notion；`quietnotion` 不变
const AFFIXES: [&str; 21] = [
    "make", "get", "use", "try", "with", "the", "hq", "app", "apps", "labs", "lab", "ai", "inc",
    "io", "dev", "team", "official", "co", "com", "mcp", "org",
];

/// 品牌词：小写、去掉 `-` `_` `.`、反复去掉常见前后缀（去完不能成空）
pub fn brand(name: &str) -> String {
    let mut n: String = name
        .to_lowercase()
        .chars()
        .filter(|c| !matches!(c, '-' | '_' | '.'))
        .collect();
    let mut changed = true;
    while changed {
        changed = false;
        for a in AFFIXES {
            if n.len() > a.len() && n.starts_with(a) {
                n.drain(..a.len());
                changed = true;
            }
            if n.len() > a.len() && n.ends_with(a) {
                n.truncate(n.len() - a.len());
                changed = true;
            }
        }
    }
    n
}

/// 发布方的 GitHub 账号：仓库的 owner；没有仓库时 `io.github.<名>` 的名、没有点的命名空间本身
fn github_owner<'a>(c: &Candidate<'a>) -> Option<&'a str> {
    if let Some(owner) = c.repo.and_then(|r| r.split('/').next()) {
        return Some(owner);
    }
    let ns = c.name.split('/').next().unwrap_or_default();
    // 按字节切会切到多字节字符中间：用 get（同 filter.rs 的 github.com/）
    if ns.len() > 10
        && ns
            .get(..10)
            .is_some_and(|p| p.eq_ignore_ascii_case("io.github."))
    {
        return Some(&ns[10..]);
    }
    (!ns.contains('.')).then_some(ns)
}

/// 相关度：1–3 档；不含搜索词为 None。`term` 已小写、去首尾空白
pub fn tier(c: &Candidate, term: &str) -> Option<u8> {
    if term.is_empty() {
        return None;
    }
    if !c.hay.contains(term) {
        return None;
    }
    let low = |s: &str| s.to_lowercase();
    let name = low(c.name);
    let ns = name.split('/').next().unwrap_or_default();
    // 反向域名（非 io.github.）：`com.notion` 的主体是第二段
    if !ns.starts_with("io.github.") && ns.contains('.') && ns.split('.').nth(1) == Some(term) {
        return Some(1);
    }
    if github_owner(c).is_some_and(|o| brand(o) == term) {
        return Some(1);
    }
    let slug = name.rsplit('/').next().unwrap_or_default();
    if slug.contains(term) || low(c.title).contains(term) {
        return Some(2);
    }
    Some(3)
}

/// 搜：每条带着它的读数与要还给调用方的东西；返回按档、star、全名排好的
pub fn search<'a, T>(
    items: impl IntoIterator<Item = (Candidate<'a>, T)>,
    query: &str,
) -> Vec<(u8, T)> {
    let term = query.trim().to_lowercase();
    let mut hits: Vec<(u8, Option<u64>, String, T)> = items
        .into_iter()
        .filter_map(|(c, t)| tier(&c, &term).map(|tier| (tier, c.stars, c.name.to_lowercase(), t)))
        .collect();
    hits.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.is_none().cmp(&b.1.is_none()))
            .then_with(|| Reverse(a.1).cmp(&Reverse(b.1)))
            .then_with(|| a.2.cmp(&b.2))
    });
    hits.into_iter().map(|(tier, _, _, t)| (tier, t)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(
        name: &'static str,
        repo: Option<&'static str>,
        stars: Option<u64>,
        desc: &'static str,
    ) -> Candidate<'static> {
        let hay: &'static str = Box::leak(haystack(name, "", desc, repo).into_boxed_str());
        Candidate {
            name,
            title: "",
            description: desc,
            repo,
            stars,
            hay,
        }
    }

    #[test]
    fn brands_strip_common_affixes() {
        assert_eq!(brand("makenotion"), "notion");
        assert_eq!(brand("notionhq"), "notion");
        assert_eq!(brand("Get-Notion-AI"), "notion");
        assert_eq!(brand("quietnotion"), "quietnotion");
        assert_eq!(brand("mcp"), "mcp");
    }

    /// 验收：搜 notion，Notion 自家的两条在最前，只在说明里提到的在最后
    #[test]
    fn notion_search_puts_the_publisher_first() {
        let items = vec![
            c(
                "com.marginrule/pricing",
                None,
                Some(0),
                "Pricing calculator, exports to Notion",
            ),
            c(
                "io.github.quietnotion/barevalue",
                Some("quietnotion/barevalue"),
                Some(3),
                "Podcast",
            ),
            c("com.mcparmory/notion", None, None, "Notion tools"),
            c(
                "com.foreverworks/notion",
                Some("foreverworks/mcps"),
                Some(6),
                "Notion",
            ),
            c("com.notion/mcp", None, None, "Official Notion MCP"),
            c(
                "io.github.awkoy/notion-mcp-server",
                Some("awkoy/notion-mcp-server"),
                None,
                "x",
            ),
            c(
                "io.github.makenotion/notion-mcp-server",
                Some("makenotion/notion-mcp-server"),
                Some(4749),
                "Official",
            ),
            c(
                "io.github.other/calendar",
                None,
                Some(99),
                "Google Calendar",
            ),
        ];
        let got: Vec<_> = search(items.into_iter().map(|c| (c, c.name)), " Notion ");
        assert_eq!(
            got,
            [
                (1, "io.github.makenotion/notion-mcp-server"),
                (1, "com.notion/mcp"),
                (2, "com.foreverworks/notion"),
                (2, "com.mcparmory/notion"),
                (2, "io.github.awkoy/notion-mcp-server"),
                (3, "io.github.quietnotion/barevalue"),
                (3, "com.marginrule/pricing"),
            ]
        );
    }

    #[test]
    fn owner_falls_back_to_the_namespace() {
        assert_eq!(
            tier(&c("io.github.notionhq/thing", None, None, ""), "notion"),
            Some(1)
        );
        assert_eq!(
            tier(&c("notionhq/thing", None, None, ""), "notion"),
            Some(1)
        );
        assert_eq!(
            tier(&c("com.example/x", None, None, "no match"), "notion"),
            None
        );
        assert_eq!(tier(&c("com.example/x", None, None, ""), ""), None);
    }

    /// 命名空间里有多字节字符、第 10 个字节落在字中间时不按字节切（原先 panic）
    #[test]
    fn owner_of_a_multibyte_namespace() {
        assert_eq!(
            tier(&c("中文命名空间/notion", None, None, ""), "notion"),
            Some(2)
        );
        assert_eq!(
            tier(&c("io.githu中文/notion", None, None, ""), "notion"),
            Some(2)
        );
        assert_eq!(
            tier(&c("io.github.中文/x", None, None, ""), "中文"),
            Some(1)
        );
    }
}
