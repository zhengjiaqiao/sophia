//! 合集介绍页按文件夹分节、默认勾作者推荐清单（#651）的纯逻辑：读作者写在仓库里的清单
//! （`.claude-plugin/plugin.json` 的 `skills`、`marketplace.json` 的 `plugins`），算出每个成员落在哪一节、
//! 哪些是作者推荐的。不联网、不异步：两个文件的原文由 `src-tauri` 取来再交给这里。
//!
//! - 推荐清单只认 `plugin.json` 的 `skills`（一个路径或一组路径，相对仓库根，`./` 开头）：成员就是那个文件夹，
//!   或直接在它下面一层（清单写的是装 skill 的文件夹，同 Claude Code 只扫一层），就算推荐的；清单对上了时，直接放在 `skills/` 下的也算（它加在默认的
//!   `skills/` 之上）。清单一个成员都对不上、读不懂、没有，都当没有清单
//! - 插件分节只认 `marketplace.json` 里 `source` 是本仓库子文件夹的插件（`./` 指仓库根的不算：anthropics/skills
//!   的几个插件都指仓库根，它照旧是平的），至少两个插件各自有成员才按插件分节
//! - 其余按文件夹分节：节是成员所在文件夹，节名取它最后一段（是 `skills` 时往上取一段）；成员都在一个文件夹里不分节

use crate::market::discover::{install_state, InstallState};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 读懂的作者清单。`Default`＝没有清单（文件不在、读不懂）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Manifest {
    /// `plugin.json` 的 `skills`：仓库内路径（去掉 `./` 与首尾的 `/`，仓库根是空串），按文件里的先后
    pub recommended: Vec<String>,
    /// `marketplace.json` 里 `source` 是本仓库子文件夹的插件，按文件里的先后
    pub plugins: Vec<Plugin>,
}

/// 仓库自带的一个插件
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    pub name: String,
    /// 仓库内路径（规范过，不为空）
    pub source: String,
    /// `marketplace.json` 里这个插件的 `description`（去掉首尾空白，空的为 None）；按插件分节时写在节头第二行
    #[serde(default)]
    pub description: Option<String>,
}

/// 合集介绍页的一节
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    /// 节名：文件夹名或插件名；撞名时写全路径（文件夹节写文件夹、插件节写插件所在的文件夹），兜底接 ` (N)`。各节不相同
    pub name: String,
    /// 这一节里有作者推荐的；没有清单时一律为 true。为 false 时这一节的成员默认不勾、排在推荐的节后面（不再因此先收起，2026-12-04）
    pub recommended: bool,
    /// 这一节的成员（仓库内路径），按成员原来的先后
    pub paths: Vec<String>,
    /// 插件节：插件的 `description`；文件夹节没有
    #[serde(default)]
    pub description: Option<String>,
}

/// 成员怎么排、默认勾哪些
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Layout {
    /// 作者推荐的成员（仓库内路径，按成员原来的先后）；没有清单时是全部成员
    pub recommended: Vec<String>,
    /// 有作者的推荐清单（至少对上一个成员）
    pub listed: bool,
    /// 分节，推荐的节在前；成员都在一节里时为空（平的列表）
    pub sections: Vec<Section>,
}

/// 清单里的路径 → 仓库内路径：去掉开头的 `./`、首尾的 `/`；`..`、绝对路径、网址读不懂为 None
fn repo_path(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.contains("://") || raw.starts_with('/') || raw.contains('\\') {
        return None;
    }
    let mut segs: Vec<&str> = Vec::new();
    for seg in raw.split('/') {
        match seg {
            "" | "." => {}
            ".." => return None,
            s => segs.push(s),
        }
    }
    Some(segs.join("/"))
}

/// `a` 是 `b` 本身或在它下面（按路径段比；`b` 为空串是仓库根，什么都在它下面）
fn under(a: &str, b: &str) -> bool {
    b.is_empty() || a == b || a.strip_prefix(b).is_some_and(|rest| rest.starts_with('/'))
}

/// 成员在清单的这一项里：就是这个文件夹（装着 `SKILL.md` 的那个），或直接在它下面一层（装 skill 的文件夹，
/// `<名字>/SKILL.md`）——Claude Code 插件参考的 `skills` 字段：只扫一层，`skills/a/` 不载入 `skills/a/分类/x`
fn listed_in(member: &str, entry: &str) -> bool {
    member == entry || parent(member) == entry
}

/// `plugin.json` 原文 → 推荐清单。`skills` 是一个字符串或一组字符串；别的写法、读不懂为空
pub fn parse_plugin_json(text: &str) -> Vec<String> {
    let Ok(root) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else {
        return Vec::new();
    };
    let items: Vec<&Value> = match root.get("skills") {
        Some(Value::String(_)) => vec![&root["skills"]],
        Some(Value::Array(list)) => list.iter().collect(),
        _ => return Vec::new(),
    };
    let mut out: Vec<String> = Vec::new();
    for item in items {
        let Some(path) = item.as_str().and_then(repo_path) else {
            continue;
        };
        if !out.contains(&path) {
            out.push(path);
        }
    }
    out
}

/// `marketplace.json` 原文 → 本仓库子文件夹里的插件。`source` 是对象（另一个仓库、git 子目录）或指仓库根的不收；
/// `metadata.pluginRoot` 给了时，不以 `./` 开头的 `source` 接在它后面（Claude Code 插件市场的写法）
pub fn parse_marketplace_json(text: &str) -> Vec<Plugin> {
    let Ok(root) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else {
        return Vec::new();
    };
    let plugin_root = root
        .get("metadata")
        .and_then(|m| m.get("pluginRoot"))
        .and_then(Value::as_str)
        .and_then(repo_path)
        .unwrap_or_default();
    let Some(list) = root.get("plugins").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out: Vec<Plugin> = Vec::new();
    for p in list {
        let (Some(name), Some(source)) = (
            p.get("name").and_then(Value::as_str).map(str::trim),
            p.get("source").and_then(Value::as_str),
        ) else {
            continue;
        };
        let joined = if source.trim().starts_with("./") || plugin_root.is_empty() {
            repo_path(source)
        } else {
            repo_path(&format!("{plugin_root}/{source}"))
        };
        let Some(source) = joined.filter(|s| !s.is_empty()) else {
            continue;
        };
        if name.is_empty() || out.iter().any(|q| q.source == source) {
            continue;
        }
        let description = p
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .map(str::to_string);
        out.push(Plugin {
            name: name.to_string(),
            source,
            description,
        });
    }
    out
}

/// 两个文件的原文（不在为 None）→ 清单
pub fn manifest(plugin_json: Option<&str>, marketplace_json: Option<&str>) -> Manifest {
    Manifest {
        recommended: plugin_json.map(parse_plugin_json).unwrap_or_default(),
        plugins: marketplace_json
            .map(parse_marketplace_json)
            .unwrap_or_default(),
    }
}

/// 作者推荐的成员（按成员原来的先后）；清单一个都对不上时为空＝当没有清单。
/// `plugin.json` 的 `skills` 是加在默认的 `skills/` 之上、不是替换它（Claude Code 插件参考「Path rules」：
/// `skills/` 照样扫，只扫一层 `skills/<name>/SKILL.md`），所以清单对上了时，直接放在 `skills/` 下的也算推荐的
pub fn recommended_members(members: &[String], manifest: &Manifest) -> Vec<String> {
    let listed = |m: &String| manifest.recommended.iter().any(|r| listed_in(m, r));
    if !members.iter().any(listed) {
        return Vec::new();
    }
    members
        .iter()
        .filter(|m| listed(m) || parent(m) == "skills")
        .cloned()
        .collect()
}

/// 卡与榜单行（#651）：`安装` 要装几个（推荐的里还没装的；没有清单时是全部没装的），推荐的已装状态
/// （推荐的都装了是 `All`：卡上的 `安装` 改推入合集介绍页；`✓ 已安装` 要全装了，#725）。`installed` 说一个成员装没装
pub fn recommended_progress(
    members: &[String],
    manifest: &Manifest,
    installed: impl Fn(&str) -> bool,
) -> (usize, InstallState) {
    let picked = recommended_members(members, manifest);
    let picked = if picked.is_empty() {
        members
    } else {
        picked.as_slice()
    };
    let done = picked.iter().filter(|m| installed(m)).count();
    (picked.len() - done, install_state(done, picked.len()))
}

/// 成员所在文件夹（仓库根下的成员是空串）
fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(p, _)| p)
}

/// 按文件夹分节时成员归哪一节：所在文件夹；直接放在 skill 容器（`skills`、`.agents/skills`……，同
/// `discover::listed_dirs` 认的那些）或仓库根下的，同归一节（空串）——`.agents/skills` 与 `skills` 只是同一批
/// skill 给不同 agent 放的两处，不是作者分的类
fn folder_of(path: &str) -> &str {
    let dir = parent(path);
    if dir.is_empty() || crate::market::discover::CONTAINERS.contains(&dir) {
        ""
    } else {
        dir
    }
}

/// 文件夹节的名字：最后一段，是 `skills` 时往上取一段（`plugins/python/skills` → `python`）；仓库根是仓库名
fn folder_name(dir: &str, repo_name: &str) -> String {
    let segs: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
    segs.iter()
        .rev()
        .find(|s| !s.eq_ignore_ascii_case("skills"))
        .or(segs.last())
        .map_or_else(|| repo_name.to_string(), |s| s.to_string())
}

/// 成员（`discover::listed_dirs` 的结果，照它的先后）+ 清单 → 分节与推荐的。`repo_name` 给仓库根那一节起名
pub fn layout(members: &[String], manifest: &Manifest, repo_name: &str) -> Layout {
    let recommended = recommended_members(members, manifest);
    let listed = !recommended.is_empty();
    // 每个成员归哪个插件（取路径最长的那个）
    let plugin_of = |m: &str| {
        manifest
            .plugins
            .iter()
            .enumerate()
            .filter(|(_, p)| under(m, &p.source))
            .max_by_key(|(_, p)| p.source.len())
            .map(|(i, _)| i)
    };
    let owned: Vec<Option<usize>> = members.iter().map(|m| plugin_of(m)).collect();
    let mut plugins_used: Vec<usize> = owned.iter().flatten().copied().collect();
    plugins_used.sort_unstable();
    plugins_used.dedup();
    let by_plugin = plugins_used.len() >= 2;

    // 节的键：(插件序号) 或 (文件夹)；先按出现的先后收
    #[derive(PartialEq)]
    enum Key<'a> {
        Plugin(usize),
        Folder(&'a str),
    }
    let mut keys: Vec<Key> = Vec::new();
    let mut paths: Vec<Vec<String>> = Vec::new();
    for (m, own) in members.iter().zip(&owned) {
        let key = match own {
            Some(i) if by_plugin => Key::Plugin(*i),
            _ => Key::Folder(folder_of(m)),
        };
        match keys.iter().position(|k| *k == key) {
            Some(at) => paths[at].push(m.clone()),
            None => {
                keys.push(key);
                paths.push(vec![m.clone()]);
            }
        }
    }
    if keys.len() < 2 {
        return Layout {
            recommended: if listed {
                recommended
            } else {
                members.to_vec()
            },
            listed,
            sections: Vec::new(),
        };
    }
    // 插件节按插件在清单里的先后，排在没归到插件的文件夹节前面
    let mut order: Vec<usize> = (0..keys.len()).collect();
    order.sort_by_key(|&i| match keys[i] {
        Key::Plugin(p) => (0, p),
        Key::Folder(_) => (1, i),
    });
    // 文件夹节名撞了（`.claude/skills` 与 `skills` 都叫 skills 的上一层）就写全路径
    let names: Vec<String> = keys
        .iter()
        .map(|k| match k {
            Key::Plugin(p) => manifest.plugins[*p].name.clone(),
            Key::Folder(dir) => folder_name(dir, repo_name),
        })
        .collect();
    // 直接放在容器里的那一节（空串）：节名是那个容器的最后一段（`skills`），仓库根下的是仓库名
    let names: Vec<String> = names
        .into_iter()
        .zip(&keys)
        .zip(&paths)
        .map(|((name, key), members)| match key {
            Key::Folder("") => parent(&members[0])
                .rsplit('/')
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or(repo_name)
                .to_string(),
            _ => name,
        })
        .collect();
    // 撞名（两个文件夹节同名、两个插件同名、插件与文件夹节同名）就写全路径：文件夹节写文件夹、插件节写插件所在的文件夹；
    // 这样还撞的（插件所在的文件夹正好是另一节的名字）再接序号。节名在前端当键用，必须各不相同
    let names: Vec<String> = (0..keys.len())
        .map(|i| {
            if names.iter().filter(|n| **n == names[i]).count() < 2 {
                return names[i].clone();
            }
            match keys[i] {
                Key::Folder(dir) if !dir.is_empty() => dir.to_string(),
                Key::Plugin(p) => manifest.plugins[p].source.clone(),
                Key::Folder(_) => names[i].clone(),
            }
        })
        .collect();
    let names: Vec<String> = names
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let before = names[..i].iter().filter(|m| *m == n).count();
            if before == 0 {
                n.clone()
            } else {
                format!("{n} ({})", before + 1)
            }
        })
        .collect();
    let mut sections: Vec<Section> = order
        .into_iter()
        .map(|i| Section {
            name: names[i].clone(),
            recommended: !listed || paths[i].iter().any(|p| recommended.contains(p)),
            paths: std::mem::take(&mut paths[i]),
            description: match keys[i] {
                Key::Plugin(p) => manifest.plugins[p].description.clone(),
                Key::Folder(_) => None,
            },
        })
        .collect();
    // 推荐的节在前，按清单里第一次对上它的先后；清单外的在后（各自保持上面的先后）
    if listed {
        let first_hit = |s: &Section| {
            manifest
                .recommended
                .iter()
                .position(|r| s.paths.iter().any(|p| listed_in(p, r)))
                .unwrap_or(usize::MAX)
        };
        let mut indexed: Vec<(usize, Section)> = sections.into_iter().enumerate().collect();
        indexed.sort_by_key(|(i, s)| {
            (
                !s.recommended,
                if s.recommended { first_hit(s) } else { *i },
                *i,
            )
        });
        sections = indexed.into_iter().map(|(_, s)| s).collect();
    }
    Layout {
        recommended: if listed {
            recommended
        } else {
            members.to_vec()
        },
        listed,
        sections,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::market::discover::listed_dirs;

    const MATT_PLUGIN: &str = include_str!("../../tests/data/manifests/mattpocock-plugin.json");
    const MATT_MARKET: &str =
        include_str!("../../tests/data/manifests/mattpocock-marketplace.json");
    const MATT_DIRS: &str = include_str!("../../tests/data/manifests/mattpocock-dirs.json");
    const ANTHROPIC_MARKET: &str =
        include_str!("../../tests/data/manifests/anthropics-marketplace.json");
    const SUPERPOWERS_PLUGIN: &str =
        include_str!("../../tests/data/manifests/superpowers-plugin.json");
    const WSH_MARKET: &str = include_str!("../../tests/data/manifests/wshobson-marketplace.json");
    const WSH_DIRS: &str = include_str!("../../tests/data/manifests/wshobson-dirs.json");

    fn dirs(json: &str) -> Vec<String> {
        listed_dirs(&serde_json::from_str::<Vec<String>>(json).unwrap())
    }

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|x| x.to_string()).collect()
    }

    /// mattpocock/skills（2026-12-02 的目录树与清单）：分 4 节，推荐的两节在前、按清单的先后，27 个推荐
    #[test]
    fn mattpocock_splits_by_folder_and_follows_the_list() {
        let members = dirs(MATT_DIRS);
        assert_eq!(members.len(), 40);
        let m = manifest(Some(MATT_PLUGIN), Some(MATT_MARKET));
        // 自带的 marketplace.json 只有一个指仓库根的插件：不按插件分
        assert!(m.plugins.is_empty());
        assert_eq!(m.recommended.len(), 27);
        let l = layout(&members, &m, "skills");
        assert!(l.listed);
        assert_eq!(l.recommended.len(), 27);
        let got: Vec<(&str, bool, usize)> = l
            .sections
            .iter()
            .map(|s| (s.name.as_str(), s.recommended, s.paths.len()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("engineering", true, 20),
                ("productivity", true, 7),
                ("in-progress", false, 9),
                ("misc", false, 4),
            ]
        );
        // 文件夹节没有说明
        assert!(l.sections.iter().all(|s| s.description.is_none()));
        assert!(
            l.recommended
                .iter()
                .all(|p| p.starts_with("skills/engineering/")
                    || p.starts_with("skills/productivity/"))
        );
    }

    /// anthropics/skills：几个插件都指仓库根、没有 plugin.json——平的、全部推荐，同改之前
    #[test]
    fn anthropics_stays_flat() {
        let members = s(&[
            "skills/docx",
            "skills/pdf",
            "skills/xlsx",
            "skills/skill-creator",
        ]);
        let m = manifest(None, Some(ANTHROPIC_MARKET));
        assert!(m.plugins.is_empty());
        let l = layout(&members, &m, "skills");
        assert!(!l.listed);
        assert!(l.sections.is_empty());
        assert_eq!(l.recommended, members);
    }

    /// obra/superpowers：plugin.json 没写 skills——当没有清单
    #[test]
    fn plugin_json_without_skills_is_no_list() {
        assert!(parse_plugin_json(SUPERPOWERS_PLUGIN).is_empty());
    }

    /// wshobson/agents：marketplace.json 列了九十多个插件（两个在别的仓库，不收），按插件分节、节名是插件名
    #[test]
    fn wshobson_splits_by_plugin() {
        let members = dirs(WSH_DIRS);
        let m = manifest(None, Some(WSH_MARKET));
        assert!(m.plugins.len() > 80);
        assert!(m.plugins.iter().all(|p| p.source.starts_with("plugins/")));
        let l = layout(&members, &m, "agents");
        assert!(!l.listed);
        assert!(l.sections.len() > 40);
        assert!(l.sections.iter().all(|s| s.recommended));
        // 每节的名字都是插件名，节的先后同清单
        let plugin_order: Vec<&str> = m.plugins.iter().map(|p| p.name.as_str()).collect();
        let at = |n: &str| plugin_order.iter().position(|p| *p == n).unwrap();
        let positions: Vec<usize> = l.sections.iter().map(|s| at(&s.name)).collect();
        assert!(positions.windows(2).all(|w| w[0] < w[1]));
        let python = l
            .sections
            .iter()
            .find(|s| s.name == "python-development")
            .unwrap();
        assert!(python
            .paths
            .iter()
            .all(|p| p.starts_with("plugins/python-development/")));
        // 插件节的第二行是插件的 description
        assert!(python
            .description
            .as_deref()
            .is_some_and(|d| d.to_lowercase().contains("python")));
        // 一个成员不落两节
        let total: usize = l.sections.iter().map(|s| s.paths.len()).sum();
        assert_eq!(total, members.len());
    }

    /// 随包快照里的每个仓库（不带清单）：全在一个文件夹里的照旧是平的
    #[test]
    fn flat_repos_in_the_snapshot_stay_flat() {
        let (_, repos, _) = crate::market::popular_board();
        for repo in [
            "anthropics/skills",
            "obra/superpowers",
            "vercel-labs/agent-skills",
            "K-Dense-AI/claude-scientific-skills",
            "clerk/skills",
            "heygen-com/hyperframes",
            "microsoft/playwright-cli",
        ] {
            let Some(info) = repos.get(repo) else {
                continue;
            };
            let members = listed_dirs(&info.skill_dirs);
            let l = layout(&members, &Manifest::default(), repo);
            assert!(l.sections.is_empty(), "{repo} should stay flat");
        }
        // 不管什么仓库：分了节就至少两节，成员一个不少
        for (repo, info) in &repos {
            let members = listed_dirs(&info.skill_dirs);
            let l = layout(&members, &Manifest::default(), repo);
            if !l.sections.is_empty() {
                assert!(l.sections.len() >= 2, "{repo}");
                let total: usize = l.sections.iter().map(|s| s.paths.len()).sum();
                assert_eq!(total, members.len(), "{repo}");
            }
        }
    }

    /// 清单读不懂、写法不认识、一个都对不上：当没有，全勾、照文件夹分节，不报错
    #[test]
    fn unreadable_lists_count_as_none() {
        let members = s(&["skills/a/x", "skills/a/y", "skills/b/z"]);
        for text in [
            "not json",
            "{}",
            r#"{"skills": 3}"#,
            r#"{"skills": [1, {"x": 1}]}"#,
            r#"{"skills": ["./skills/nope"]}"#,
            r#"{"skills": ["../outside", "/abs", "https://x/y"]}"#,
        ] {
            let l = layout(&members, &manifest(Some(text), Some("garbage")), "r");
            assert!(!l.listed, "{text}");
            assert_eq!(l.recommended, members, "{text}");
            assert_eq!(l.sections.len(), 2, "{text}");
            assert!(l.sections.iter().all(|s| s.recommended), "{text}");
        }
    }

    /// 清单写的是装 skill 的文件夹、或单个字符串、带尾斜线：在它下面的都算
    #[test]
    fn list_entries_can_be_folders() {
        let members = s(&["skills/a/x", "skills/a/y", "skills/b/z"]);
        let l = layout(
            &members,
            &manifest(Some(r#"{"skills": "./skills/a/"}"#), None),
            "r",
        );
        assert!(l.listed);
        assert_eq!(l.recommended, s(&["skills/a/x", "skills/a/y"]));
        assert_eq!(l.sections[0].name, "a");
        assert!(!l.sections[1].recommended);
        // `skills/ab` 不算在 `skills/a` 下面
        assert!(!under("skills/ab/x", "skills/a"));
        // 清单里的文件夹只算一层（Claude Code 只扫 `<名字>/SKILL.md`）：再深一层的不算推荐的
        let members = s(&["extra/x", "extra/cat/y", "skills/z"]);
        let m = manifest(Some(r#"{"skills": ["./extra/"]}"#), None);
        assert_eq!(
            recommended_members(&members, &m),
            s(&["extra/x", "skills/z"])
        );
        // 仓库根（`.`）也只算一层
        let m = manifest(Some(r#"{"skills": ["."]}"#), None);
        assert_eq!(
            recommended_members(&s(&["a", "b/c", "skills/z"]), &m),
            s(&["a", "skills/z"])
        );
    }

    /// 推荐的节按清单里的先后排在前面，清单外的保持原来的先后
    #[test]
    fn recommended_sections_follow_list_order() {
        let members = s(&["s/a/1", "s/b/2", "s/c/3", "s/d/4"]);
        let m = manifest(Some(r#"{"skills": ["./s/c/3", "./s/a/1"]}"#), None);
        let l = layout(&members, &m, "r");
        let names: Vec<&str> = l.sections.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["c", "a", "b", "d"]);
    }

    /// 文件夹节名：`skills` 往上取一段；撞名时写全路径；直接放在容器里的同归一节、叫容器的最后一段
    #[test]
    fn folder_section_names() {
        // 同一批 skill 给不同 agent 各放一处（clerk/skills、heygen-com/hyperframes）：不分节
        let members = s(&[".agents/skills/x", "skills/y", "z"]);
        assert!(layout(&members, &Manifest::default(), "repo")
            .sections
            .is_empty());
        let members = s(&["skills/x", "skills/eng/y", "skills/eng/z"]);
        let l = layout(&members, &Manifest::default(), "repo");
        let names: Vec<&str> = l.sections.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["skills", "eng"]);
        let members = s(&["x", "tools/eng/y"]);
        let l = layout(&members, &Manifest::default(), "repo");
        let names: Vec<&str> = l.sections.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["repo", "eng"]);
        let members = s(&["a/skills/x", "b/a/y"]);
        let l = layout(&members, &Manifest::default(), "repo");
        let names: Vec<&str> = l.sections.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["a/skills", "b/a"]);
    }

    /// 只有一个插件有成员：不按插件分，照文件夹
    #[test]
    fn one_plugin_is_not_enough() {
        let market = r#"{"plugins": [
            {"name": "p1", "source": "./plugins/p1"},
            {"name": "p2", "source": "./plugins/p2"},
            {"name": "other", "source": {"source": "github", "repo": "x/y"}},
            {"name": "root", "source": "./"}
        ]}"#;
        let m = manifest(None, Some(market));
        assert_eq!(m.plugins.len(), 2);
        let members = s(&["plugins/p1/skills/a", "plugins/p1/skills/b"]);
        assert!(layout(&members, &m, "r").sections.is_empty());
        // 两个插件各有成员，另有不在插件里的：插件节在前，那个按文件夹排在后面
        let members = s(&[
            "extra/skills/z",
            "plugins/p1/skills/a",
            "plugins/p2/skills/b",
        ]);
        let names: Vec<String> = layout(&members, &m, "r")
            .sections
            .into_iter()
            .map(|s| s.name)
            .collect();
        assert_eq!(names, s(&["p1", "p2", "extra"]));
    }

    /// 推荐的已装状态按推荐的算：推荐的都装了就是 All（清单外的没装也一样）；没有清单按全部
    #[test]
    fn card_progress_follows_the_list() {
        let members = dirs(MATT_DIRS);
        let m = manifest(Some(MATT_PLUGIN), None);
        let rec = recommended_members(&members, &m);
        let none = recommended_progress(&members, &m, |_| false);
        assert_eq!(none, (27, InstallState::None));
        let all_rec = recommended_progress(&members, &m, |p| rec.iter().any(|r| r == p));
        assert_eq!(all_rec, (0, InstallState::All));
        let some = recommended_progress(&members, &m, |p| p.starts_with("skills/engineering/"));
        assert_eq!(some, (7, InstallState::Partial));
        // 没有清单：按全部成员
        let plain = recommended_progress(&members, &Manifest::default(), |p| {
            rec.iter().any(|r| r == p)
        });
        assert_eq!(plain, (13, InstallState::Partial));
    }

    /// `metadata.pluginRoot` 接在不带 `./` 的 source 前面
    #[test]
    fn plugin_root_prefixes_bare_sources() {
        let market = r#"{"metadata": {"pluginRoot": "./plugins"}, "plugins": [
            {"name": "fmt", "source": "formatter"},
            {"name": "lint", "source": "./tools/lint"}
        ]}"#;
        let got: Vec<String> = parse_marketplace_json(market)
            .into_iter()
            .map(|p| p.source)
            .collect();
        assert_eq!(got, s(&["plugins/formatter", "tools/lint"]));
    }

    /// `plugin.json` 的 `skills` 加在默认的 `skills/` 之上（Claude Code 插件参考「Path rules」）：清单对上了时，
    /// 直接放在 `skills/` 下的也是推荐的（只算一层，`skills/<分类>/<名字>` 不算）；卡上的已装状态也按它们算
    #[test]
    fn default_skills_folder_counts_alongside_the_list() {
        let members = s(&[
            "skills/a",
            "skills/b",
            "skills/deep/c",
            "extra/x",
            "other/y",
        ]);
        let m = manifest(Some(r#"{"skills": ["./extra/"]}"#), None);
        assert_eq!(
            recommended_members(&members, &m),
            s(&["skills/a", "skills/b", "extra/x"])
        );
        // 默认扫到的没装：卡上不能说已安装
        let p = recommended_progress(&members, &m, |d| d == "extra/x");
        assert_eq!(p, (2, InstallState::Partial));
        // 清单一个都对不上：照旧当没有清单
        let m = manifest(Some(r#"{"skills": ["./nope/"]}"#), None);
        assert!(recommended_members(&members, &m).is_empty());
    }

    /// 节名各不相同：同名插件写插件的文件夹，插件与文件夹节同名也一样（接序号只是兜底）
    #[test]
    fn section_names_are_unique() {
        let market = r#"{"plugins": [
            {"name": "dev", "source": "./plugins/a"},
            {"name": "dev", "source": "./plugins/b"},
            {"name": "tools", "source": "./plugins/c"}
        ]}"#;
        let m = manifest(None, Some(market));
        let members = s(&[
            "plugins/a/skills/x",
            "plugins/b/skills/y",
            "plugins/c/skills/z",
            "more/tools/w",
        ]);
        let names: Vec<String> = layout(&members, &m, "r")
            .sections
            .into_iter()
            .map(|s| s.name)
            .collect();
        assert_eq!(
            names,
            s(&["plugins/a", "plugins/b", "plugins/c", "more/tools"])
        );
        // 插件与文件夹节同名（插件 x、文件夹 z/x）：两边各写全路径，不撞的照旧
        let market = r#"{"plugins": [
            {"name": "x", "source": "./p/q"},
            {"name": "y", "source": "./p/r"}
        ]}"#;
        let m = manifest(None, Some(market));
        let members = s(&["p/q/skills/a", "p/r/skills/b", "z/x/c"]);
        let names: Vec<String> = layout(&members, &m, "r")
            .sections
            .into_iter()
            .map(|s| s.name)
            .collect();
        assert_eq!(names, s(&["p/q", "y", "z/x"]));
    }
}
