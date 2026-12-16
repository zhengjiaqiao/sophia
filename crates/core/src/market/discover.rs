//! 发现页改版（spec `2026-10-08-ui-polish` R22、R39–R46）的纯逻辑：
//! 仓库简介数据、合集成员筛选、skillId 与文件夹的匹配、防刷、榜单合并、首屏货架、已装状态。
//! 不联网、不异步：数据由 `src-tauri` 取来再交给这里。

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// 一个仓库的摘要（随包快照 `repos` 与联网补全共用）。所有字段都可缺省
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RepoInfo {
    pub stars: Option<u64>,
    /// 仓库简介
    pub description: Option<String>,
    pub branch: Option<String>,
    /// 含 `SKILL.md` 的目录路径，原样（不过滤，过滤用 `listed_dirs`）
    pub skill_dirs: Vec<String>,
    /// 目录路径 → 该 skill 的说明
    pub descriptions: BTreeMap<String, String>,
}

/// 首页 / 快照里的一条（一个 skill）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardEntry {
    pub name: String,
    /// `owner/repo`
    pub repo: String,
    /// skills.sh 的 id；旧快照没有
    #[serde(default)]
    pub skill_id: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    /// 累计安装
    pub installs: u64,
    /// 近一周安装；没有这个数据时为 None
    #[serde(default)]
    pub weekly: Option<u64>,
}

/// 榜单窗口
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Window {
    Week,
    Total,
}

/// 榜单上一个仓库里上榜的成员
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardMember {
    pub name: String,
    pub skill_id: Option<String>,
    pub path: Option<String>,
    /// 这个窗口里的数
    pub heat: u64,
}

/// 榜单的一项：一个仓库
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardRepo {
    pub repo: String,
    pub official: bool,
    /// 成员里该窗口最高的那个数
    pub heat: u64,
    /// 上榜的成员，热度从高到低
    pub members: Vec<BoardMember>,
    /// 仓库里全部（排除后的）skill 数；没有仓库摘要时为 None
    pub skill_count: Option<usize>,
    /// 一句说明：只有 1 个 skill 时用它自己的，否则仓库简介
    pub description: Option<String>,
    /// 说明为空时拼前几个名字用
    pub member_names: Vec<String>,
}

/// 合集里成员的已装状态
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallState {
    None,
    Partial,
    All,
}

/// `npx skills` 找 skill 的容器目录（vercel-labs/skills README「Skill Discovery」，2026-10-09 抄录）：
/// 容器里往下最多三层，浅层的 `SKILL.md` 遮住它下面的；根目录另算（见 `container_depth`）
pub(crate) const CONTAINERS: [&str; 57] = [
    "skills",
    "skills/.curated",
    "skills/.experimental",
    "skills/.system",
    ".aider-desk/skills",
    ".agents/skills",
    "data/skills",
    ".autohand/skills",
    ".augment/skills",
    ".bob/skills",
    ".claude/skills",
    ".codeartsdoer/skills",
    ".codebuddy/skills",
    ".codemaker/skills",
    ".codestudio/skills",
    ".commandcode/skills",
    ".continue/skills",
    ".cortex/skills",
    ".crush/skills",
    ".devin/skills",
    "agent/skills",
    ".forge/skills",
    ".fx/skills",
    ".goose/skills",
    ".grok/skills",
    ".hermes/skills",
    ".inferencesh/skills",
    ".jazz/skills",
    ".junie/skills",
    ".iflow/skills",
    ".kimchi/skills",
    ".kiro/skills",
    ".kode/skills",
    ".lingma/skills",
    ".mcpjam/skills",
    ".minimax/skills",
    ".vibe/skills",
    ".moxby/skills",
    ".mux/skills",
    ".openhands/skills",
    ".ona/skills",
    ".posit/assistant/skills",
    ".qoder/skills",
    ".qwen/skills",
    ".reasonix/skills",
    ".rovodev/skills",
    ".roo/skills",
    ".tabnine/agent/skills",
    ".terramind/skills",
    ".tinycloud/skills",
    ".trae/skills",
    ".windsurf/skills",
    ".zcode/skills",
    ".zencoder/skills",
    ".neovate/skills",
    ".pochi/skills",
    ".adal/skills",
];

/// 不分大小写、按整段比较：路径里有这几段的不算合集成员（作者挪去不用的、模板）
const EXCLUDED_SEGMENTS: [&str; 4] = ["deprecated", "archive", "archived", "template"];

/// 目录落在哪个容器里、在容器下第几层；不在任何容器里返回 None。
/// 仓库根目录本身也是一个容器，但只看下一层（`<名字>/SKILL.md`），同 `npx skills`；其余容器看三层
fn container_depth(dir: &str) -> Option<(usize, usize)> {
    let dir = dir.trim_matches('/');
    // 先认更长的容器（`skills/.curated` 先于 `skills`）
    let mut best: Option<(usize, usize, usize)> = None;
    for (i, c) in CONTAINERS.iter().enumerate() {
        if let Some(rest) = dir.strip_prefix(c).and_then(|r| r.strip_prefix('/')) {
            let depth = rest.split('/').count();
            if (1..=3).contains(&depth) && best.is_none_or(|(_, _, len)| c.len() > len) {
                best = Some((i + 1, depth, c.len()));
            }
        }
    }
    if let Some((i, depth, _)) = best {
        return Some((i, depth));
    }
    // 根目录下一层排在最前（`npx skills` 先找它）
    (!dir.is_empty() && !dir.contains('/')).then_some((0, 1))
}

fn excluded(dir: &str) -> bool {
    dir.split('/').any(|seg| {
        EXCLUDED_SEGMENTS
            .iter()
            .any(|x| seg.eq_ignore_ascii_case(x))
    })
}

/// 同名（最后一段，不分大小写）只留第一个；`shadow` 时浅层的遮住它下面的
fn dedup<'a>(found: impl Iterator<Item = &'a String>, shadow: bool) -> Vec<&'a String> {
    let mut kept: Vec<&String> = Vec::new();
    let mut names: BTreeSet<String> = BTreeSet::new();
    for d in found {
        let t = d.trim_matches('/');
        if shadow
            && kept
                .iter()
                .any(|k| t.starts_with(&format!("{}/", k.trim_matches('/'))))
        {
            continue;
        }
        let name = t.rsplit('/').next().unwrap_or("").to_lowercase();
        if names.insert(name) {
            kept.push(d);
        }
    }
    kept
}

/// 合集里算数的 skill 目录，照 `npx skills` 的找法（vercel-labs/skills `src/skills.ts` 的 discoverSkills，
/// 2026-10-09 #390；取代「点号开头的隐藏文件夹不算」——有的仓库就把 skill 正经放在 `.claude/skills/` 里发布）：
/// - 仓库根目录本身有 `SKILL.md`：整个仓库就是这一个 skill
/// - 否则先找根目录下一层，再找 [`CONTAINERS`] 里的位置（下最多三层，浅层遮住它下面的）
/// - 一个都没找到时退到全仓库找（最多五层），同 `npx skills` 的兜底
/// - 同名（最后一段，不分大小写）只算一个：同一个 skill 常在 `.claude/skills` 与 `.agents/skills` 各放一份
/// - 路径里有 `deprecated` / `archive` / `archived` / `template` 段的不算
pub fn listed_dirs(dirs: &[String]) -> Vec<String> {
    let usable: Vec<&String> = dirs.iter().filter(|d| !excluded(d)).collect();
    if let Some(root) = usable.iter().find(|d| d.trim_matches('/').is_empty()) {
        return vec![(*root).clone()];
    }
    let mut found: Vec<(usize, usize, &String)> = usable
        .iter()
        .filter_map(|d| container_depth(d).map(|(c, depth)| (c, depth, *d)))
        .collect();
    found.sort_by_key(|&(c, depth, _)| (c, depth));
    let mut kept = dedup(found.iter().map(|(_, _, d)| *d), true);
    if kept.is_empty() {
        kept = dedup(
            usable
                .iter()
                .copied()
                .filter(|d| d.trim_matches('/').split('/').count() <= 5),
            false,
        );
    }
    // 输出照输入的先后，便于对照
    dirs.iter()
        .filter(|d| kept.iter().any(|k| k == d))
        .cloned()
        .collect()
}

/// 比较名字用：小写，只留字母数字（`react:components`、`react-components`、`reactcomponents` 算同一个）
pub fn loose(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

pub fn last_segment<'a>(path: &'a str, repo_name: &'a str) -> &'a str {
    path.trim_matches('/')
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(repo_name)
}

pub fn repo_name(repo: &str) -> &str {
    repo.rsplit('/').next().unwrap_or(repo)
}

/// 目录里名字对得上 `wanted` 的那一个：先按文件夹名完全相同，再按 `loose` 相同。
/// 仓库根的 skill 名字是仓库名
pub fn match_skill_dir<'a>(dirs: &'a [String], wanted: &[&str], repo: &str) -> Option<&'a String> {
    let name = |d: &'a String| last_segment(d, repo_name(repo));
    dirs.iter().find(|d| wanted.contains(&name(d))).or_else(|| {
        let wanted: Vec<String> = wanted.iter().map(|w| loose(w)).collect();
        dirs.iter()
            .find(|d| !loose(name(d)).is_empty() && wanted.contains(&loose(name(d))))
    })
}

/// 防刷（R43）：装得多、收藏少的不上榜。官方仓库不受限；不知道 stars 的不拦；stars 当作至少 1
pub fn inflated(week_max: u64, total_max: u64, stars: Option<u64>, official: bool) -> bool {
    if official {
        return false;
    }
    let Some(stars) = stars else {
        return false;
    };
    let stars = u128::from(stars.max(1));
    u128::from(week_max) > stars * 1000 || u128::from(total_max) > stars * 10000
}

/// 要不要先去查 stars：两个数在 stars 取最小值 1 时都不超标，就不用查
pub fn needs_stars(week_max: u64, total_max: u64) -> bool {
    week_max > 1000 || total_max > 10000
}

fn owner_of(repo: &str) -> String {
    repo.split('/').next().unwrap_or(repo).to_lowercase()
}

/// 把首页条目排成榜单：先按仓库防刷剔除，再按仓库合并，按热度降序（并列保持原顺序）。
/// `Week` 只收近一周安装大于 0 的成员
pub fn rank(
    entries: &[BoardEntry],
    window: Window,
    official_set: &BTreeSet<String>,
    infos: &BTreeMap<String, RepoInfo>,
) -> Vec<BoardRepo> {
    // 按仓库首次出现的先后分组
    let mut order: Vec<&str> = Vec::new();
    let mut groups: BTreeMap<&str, Vec<&BoardEntry>> = BTreeMap::new();
    for e in entries {
        groups
            .entry(e.repo.as_str())
            .or_insert_with(|| {
                order.push(e.repo.as_str());
                Vec::new()
            })
            .push(e);
    }
    let mut out = Vec::new();
    for repo in order {
        let members = &groups[repo];
        let official = official_set.contains(repo);
        let info = infos.get(repo);
        let week_max = members.iter().filter_map(|e| e.weekly).max().unwrap_or(0);
        let total_max = members.iter().map(|e| e.installs).max().unwrap_or(0);
        if inflated(week_max, total_max, info.and_then(|i| i.stars), official) {
            continue;
        }
        let mut listed: Vec<BoardMember> = members
            .iter()
            .filter_map(|e| {
                let heat = match window {
                    Window::Week => e.weekly.unwrap_or(0),
                    Window::Total => e.installs,
                };
                (window == Window::Total || heat > 0).then(|| BoardMember {
                    name: e.name.clone(),
                    skill_id: e.skill_id.clone(),
                    path: e.path.clone(),
                    heat,
                })
            })
            .collect();
        if listed.is_empty() {
            continue;
        }
        listed.sort_by_key(|a| std::cmp::Reverse(a.heat));
        let dirs = info.map(|i| listed_dirs(&i.skill_dirs));
        let skill_count = dirs.as_ref().map(Vec::len);
        let repo_desc = info.and_then(|i| i.description.clone());
        let description = match (&dirs, info) {
            (Some(d), Some(i)) if d.len() == 1 => i
                .descriptions
                .get(&d[0])
                .cloned()
                .or(repo_desc)
                .filter(|s| !s.trim().is_empty()),
            _ => repo_desc.filter(|s| !s.trim().is_empty()),
        };
        out.push(BoardRepo {
            repo: repo.to_string(),
            official,
            heat: listed[0].heat,
            member_names: listed.iter().map(|m| m.name.clone()).collect(),
            members: listed,
            skill_count,
            description,
        });
    }
    out.sort_by_key(|a| std::cmp::Reverse(a.heat));
    out
}

/// 首屏每组的张数、同一作者在首屏最多几张
pub const SHELF_SIZE: usize = 6;
pub const SHELF_PER_OWNER: usize = 2;

/// 首屏货架（R22）：近一周取 6，总榜跳过近一周已有的仓库再取 6；同作者两组合计最多 2 张。
/// `week` 为 None（拿不到近一周数据）时只出总榜
pub fn shelf(week: Option<&[BoardRepo]>, total: &[BoardRepo]) -> (Vec<BoardRepo>, Vec<BoardRepo>) {
    let (week_pick, total_pick) = shelf_by(week, total, |r| r.repo.clone(), |r| owner_of(&r.repo));
    (
        week_pick.into_iter().cloned().collect(),
        total_pick.into_iter().cloned().collect(),
    )
}

/// 货架的取法（skill 与 MCP 共用，#695）：`key` 认同一项，`owner` 认同一作者（不分大小写由调用方定）
pub fn shelf_by<'a, T>(
    week: Option<&'a [T]>,
    total: &'a [T],
    key: impl Fn(&T) -> String,
    owner: impl Fn(&T) -> String,
) -> (Vec<&'a T>, Vec<&'a T>) {
    let mut owners: BTreeMap<String, usize> = BTreeMap::new();
    let mut taken: BTreeSet<String> = BTreeSet::new();
    let mut pick = |list: &'a [T], skip: &BTreeSet<String>| -> Vec<&'a T> {
        let mut got = Vec::new();
        for r in list {
            if got.len() == SHELF_SIZE {
                break;
            }
            if skip.contains(&key(r)) {
                continue;
            }
            let n = owners.entry(owner(r)).or_insert(0);
            if *n >= SHELF_PER_OWNER {
                continue;
            }
            *n += 1;
            got.push(r);
        }
        got
    };
    let week_pick = week.map(|w| pick(w, &taken)).unwrap_or_default();
    taken.extend(week_pick.iter().map(|r| key(r)));
    let total_pick = pick(total, &taken);
    (week_pick, total_pick)
}

/// 合集已装了几个 → 状态
pub fn install_state(installed_count: usize, total: usize) -> InstallState {
    if installed_count == 0 || total == 0 {
        InstallState::None
    } else if installed_count >= total {
        InstallState::All
    } else {
        InstallState::Partial
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|x| x.to_string()).collect()
    }

    /// repoinfo 里的 SKILL.md 路径取目录
    fn dirs_of(paths: &[&str]) -> Vec<String> {
        paths
            .iter()
            .map(|p| p.trim_end_matches("/SKILL.md").to_string())
            .collect()
    }

    fn entry(repo: &str, name: &str, installs: u64, weekly: Option<u64>) -> BoardEntry {
        BoardEntry {
            name: name.into(),
            repo: repo.into(),
            skill_id: Some(name.into()),
            path: None,
            description: None,
            installs,
            weekly,
        }
    }

    fn board(repo: &str, heat: u64) -> BoardRepo {
        BoardRepo {
            repo: repo.into(),
            official: false,
            heat,
            members: vec![],
            skill_count: None,
            description: None,
            member_names: vec![],
        }
    }

    #[test]
    fn listed_dirs_follow_npx_skills_discovery() {
        // vercel-labs/skills：.factory/workflows 不是 npx skills 找的位置
        let vercel = dirs_of(&[
            ".factory/workflows/pr-labeling/skills/pr-labeling/SKILL.md",
            ".factory/workflows/triage/skills/triage/SKILL.md",
            "skills/find-skills/SKILL.md",
        ]);
        assert_eq!(listed_dirs(&vercel), s(&["skills/find-skills"]));

        // ui-ux-pro-max：skill 全在 .claude/skills；cli/assets 下的是模板，不算
        let mut uiux: Vec<String> = (0..7).map(|i| format!(".claude/skills/s{i}")).collect();
        uiux.extend((0..6).map(|i| format!("cli/assets/t{i}")));
        assert_eq!(listed_dirs(&uiux).len(), 7);

        // heygen：.agents 与 .claude 里同名的各一份只算一个；registry/blocks 不算
        let mut heygen = Vec::new();
        for d in ["captions-overlay", "changelog-video", "cut-the-curve"] {
            heygen.push(format!(".agents/skills/{d}"));
            heygen.push(format!(".claude/skills/{d}"));
        }
        heygen.extend((0..7).map(|i| format!("registry/blocks/b{i}")));
        heygen.extend((0..21).map(|i| format!("skills/s{i}")));
        assert_eq!(listed_dirs(&heygen).len(), 24);

        // 容器下最多三层；浅层遮住深层；tests/ 不算
        let nest = s(&[
            "skills/a/b/c/d",
            "skills/cat/x",
            "skills/cat/x/inner",
            "skills/.curated/y",
            "tests/oracle/z",
        ]);
        assert_eq!(
            listed_dirs(&nest),
            s(&["skills/cat/x", "skills/.curated/y"])
        );

        // 根目录有 SKILL.md：整个仓库就是这一个
        assert_eq!(listed_dirs(&s(&["", "skills/a"])), s(&[""]));

        // prisma/skills 这类：skill 直接放在根目录下一层
        let prisma = s(&["prisma-cli", "prisma-client-api", "docs/examples/x"]);
        assert_eq!(
            listed_dirs(&prisma),
            s(&["prisma-cli", "prisma-client-api"])
        );

        // 哪儿都没找到时退到全仓库（最多五层）
        let deep = s(&["guides/agent/a", "guides/content/b", "a/b/c/d/e/f"]);
        assert_eq!(
            listed_dirs(&deep),
            s(&["guides/agent/a", "guides/content/b"])
        );

        // deprecated / archive / template 段不分大小写、只看整段
        let odd = s(&[
            "skills/Deprecated/x",
            "skills/ARCHIVE/y",
            "skills/templates-ok",
            "skills/archived-notes",
            "skills/template/z",
        ]);
        assert_eq!(
            listed_dirs(&odd),
            s(&["skills/templates-ok", "skills/archived-notes"])
        );
    }

    #[test]
    fn skill_dirs_match_by_name() {
        let dirs = s(&[
            "",
            "skills/pdf",
            "skills/react-components",
            "templates/pdf-lite",
        ]);
        assert_eq!(
            match_skill_dir(&dirs, &["pdf"], "anthropics/skills"),
            Some(&"skills/pdf".to_string())
        );
        assert_eq!(
            match_skill_dir(&dirs, &["react:components"], "o/r"),
            Some(&"skills/react-components".to_string())
        );
        assert_eq!(
            match_skill_dir(&dirs, &["my-skill"], "someone/my-skill"),
            Some(&String::new())
        );
        assert_eq!(match_skill_dir(&dirs, &["nope"], "o/r"), None);
    }

    #[test]
    fn inflated_matches_real_cases() {
        // 近一周比值 8165、14 星
        assert!(inflated(114322, 849451, Some(14), false));
        // 近一周比值 26148、5 星
        assert!(inflated(130740, 706596, Some(5), false));
        // 官方放行：prisma 67 星、累计比 5188（近一周 17191 ÷ 67 也 ＞ 256，但没超 1000）
        assert!(!inflated(17191, 347568, Some(67), true));
        // 官方即使超标也放行
        assert!(!inflated(17191, 347568, Some(1), true));
        // 累计比 7993、近一周比 64：不拦
        assert!(!inflated(3469, 431643, Some(54), false));
        // 不知道 stars 不拦
        assert!(!inflated(130740, 706596, None, false));
        // 0 星当 1 星
        assert!(inflated(1001, 0, Some(0), false));
        assert!(!inflated(1000, 10000, Some(0), false));
        // 边界：恰好 1000 倍不算
        assert!(!inflated(14000, 0, Some(14), false));
        assert!(inflated(14001, 0, Some(14), false));
    }

    #[test]
    fn needs_stars_only_when_over_possible() {
        assert!(!needs_stars(1000, 10000));
        assert!(needs_stars(1001, 0));
        assert!(needs_stars(0, 10001));
    }

    #[test]
    fn rank_filters_inflated_and_merges() {
        let entries = vec![
            entry("flowkit-labs/skills", "a", 849451, Some(114322)),
            entry("a/b", "low", 500, Some(10)),
            entry("a/b", "high", 900, Some(40)),
            entry("c/d", "none", 700, None),
            entry("c/d", "zero", 600, Some(0)),
            entry("e/f", "one", 300, Some(40)),
            entry("prisma/skills", "p", 347568, Some(17191)),
        ];
        let infos = BTreeMap::from([
            (
                "flowkit-labs/skills".to_string(),
                RepoInfo {
                    stars: Some(14),
                    ..Default::default()
                },
            ),
            (
                "prisma/skills".to_string(),
                RepoInfo {
                    stars: Some(67),
                    ..Default::default()
                },
            ),
        ]);
        let official = BTreeSet::from(["prisma/skills".to_string()]);

        let week = rank(&entries, Window::Week, &official, &infos);
        let names: Vec<_> = week.iter().map(|r| r.repo.as_str()).collect();
        // flowkit 被拦；c/d 近一周都是 0/None 不收；a/b 与 e/f 热度并列 40，保持原顺序
        assert_eq!(names, ["prisma/skills", "a/b", "e/f"]);
        assert!(week[0].official);
        assert_eq!(week[1].heat, 40);
        assert_eq!(week[1].member_names, ["high", "low"]);
        assert_eq!(week[1].skill_count, None);

        let total = rank(&entries, Window::Total, &official, &infos);
        let names: Vec<_> = total.iter().map(|r| r.repo.as_str()).collect();
        assert_eq!(names, ["prisma/skills", "a/b", "c/d", "e/f"]);
        assert_eq!(total[2].heat, 700);
        // 总榜收没有近一周数据的成员
        assert_eq!(total[2].members.len(), 2);
    }

    #[test]
    fn rank_description_follows_skill_count() {
        let entries = vec![
            entry("o/one", "solo", 10, None),
            entry("o/many", "m", 5, None),
        ];
        let infos = BTreeMap::from([
            (
                "o/one".to_string(),
                RepoInfo {
                    description: Some("repo desc".into()),
                    skill_dirs: s(&[".hidden/x", "skills/solo"]),
                    descriptions: BTreeMap::from([("skills/solo".to_string(), "solo desc".into())]),
                    ..Default::default()
                },
            ),
            (
                "o/many".to_string(),
                RepoInfo {
                    description: Some("many desc".into()),
                    skill_dirs: s(&["skills/a", "skills/b"]),
                    descriptions: BTreeMap::from([("a".to_string(), "a desc".into())]),
                    ..Default::default()
                },
            ),
        ]);
        let r = rank(&entries, Window::Total, &BTreeSet::new(), &infos);
        assert_eq!(r[0].skill_count, Some(1));
        assert_eq!(r[0].description.as_deref(), Some("solo desc"));
        assert_eq!(r[1].skill_count, Some(2));
        assert_eq!(r[1].description.as_deref(), Some("many desc"));
    }

    fn boards(repos: &[&str]) -> Vec<BoardRepo> {
        let n = repos.len() as u64;
        repos
            .iter()
            .enumerate()
            .map(|(i, r)| board(r, n - i as u64))
            .collect()
    }

    fn repos_of(list: &[BoardRepo]) -> Vec<&str> {
        list.iter().map(|r| r.repo.as_str()).collect()
    }

    /// 2026-10-09 的真实榜单前 10 名
    #[test]
    fn shelf_matches_real_boards() {
        let week = boards(&[
            "vercel-labs/skills",
            "heygen-com/hyperframes",
            "vercel-labs/agent-browser",
            "google/agents-cli",
            "mattpocock/skills",
            "leonxlnx/taste-skill",
            "vercel-labs/agent-skills",
            "anthropics/skills",
            "remotion-dev/skills",
            "neondatabase/agent-skills",
        ]);
        let total = boards(&[
            "vercel-labs/skills",
            "mattpocock/skills",
            "vercel-labs/agent-browser",
            "anthropics/skills",
            "heygen-com/hyperframes",
            "vercel-labs/agent-skills",
            "remotion-dev/skills",
            "leonxlnx/taste-skill",
            "juliusbrussee/caveman",
            "microsoft/azure-skills",
            "larksuite/cli",
            "lllllllama/rigorpilot-skills",
        ]);
        let (w, t) = shelf(Some(&week), &total);
        assert_eq!(
            repos_of(&w),
            [
                "vercel-labs/skills",
                "heygen-com/hyperframes",
                "vercel-labs/agent-browser",
                "google/agents-cli",
                "mattpocock/skills",
                "leonxlnx/taste-skill"
            ]
        );
        assert_eq!(
            repos_of(&t),
            [
                "anthropics/skills",
                "remotion-dev/skills",
                "juliusbrussee/caveman",
                "microsoft/azure-skills",
                "larksuite/cli",
                "lllllllama/rigorpilot-skills"
            ]
        );
        // 没有近一周数据：只出总榜，同作者仍最多 2 张
        let (w, t) = shelf(None, &total);
        assert!(w.is_empty());
        assert_eq!(
            repos_of(&t)[..4],
            [
                "vercel-labs/skills",
                "mattpocock/skills",
                "vercel-labs/agent-browser",
                "anthropics/skills"
            ]
        );
    }

    #[test]
    fn shelf_owner_is_case_insensitive() {
        let week = boards(&["Foo/a", "foo/b", "FOO/c", "bar/d"]);
        let (w, _) = shelf(Some(&week), &[]);
        assert_eq!(repos_of(&w), ["Foo/a", "foo/b", "bar/d"]);
    }

    #[test]
    fn install_state_levels() {
        assert_eq!(install_state(0, 5), InstallState::None);
        assert_eq!(install_state(2, 5), InstallState::Partial);
        assert_eq!(install_state(5, 5), InstallState::All);
        assert_eq!(install_state(0, 0), InstallState::None);
    }
}
