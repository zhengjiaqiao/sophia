//! 路径里带版本号的文件夹（#583）：应用包的 `Versions/0.6.1.13`、VS Code 扩展的 `pub.ext-1.2.3`、
//! Homebrew 的 `Cellar/<包>/1.2`、nvm 的 `v20.11.0`。升级时换掉的只是这一级目录名，
//! 来源要认成同一个，订阅跟着走：
//! - `stable`：带版本号的那一级旁边有指向它的软链（`Versions/Current -> 0.6.1.13`），换成那条软链——安装方给的稳定写法；
//! - `successor`：不在了的那一版，找同一级里同名、版本最高、后半截还在的那一版；
//! - `same_lineage`：两条路径只差一级、两边都是同名的版本号——同一个东西的两个版本；
//! - `follow_moved_links`：指向已删掉的那一版的坏链改指到接班的那一版。
use crate::fs::{entry_kind, normalize, real_path, EntryKind};
use crate::models::{ActionKind, PlannedAction, SyncReport, Target};
use crate::store::Store;
use std::path::{Component, Path, PathBuf};

/// 版本号：至少两段数字，前面可以有 `v`，后面可以跟 `-beta.1` / `+build` 这类后缀
fn parse_version(s: &str) -> Option<Vec<u64>> {
    let s = s.strip_prefix(['v', 'V']).unwrap_or(s);
    let end = s.find(['-', '+']).unwrap_or(s.len());
    let parts: Vec<u64> = s[..end]
        .split('.')
        .map(|p| {
            (!p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
                .then(|| p.parse().ok())
                .flatten()
        })
        .collect::<Option<_>>()?;
    (parts.len() >= 2).then_some(parts)
}

/// 一级目录名里的版本号：整级是版本（`0.6.1.13`、`v20.11.0`），或 `<名>-<版本>` / `<名>_<版本>` /
/// `<名>@<版本>`（`pub.ext-1.2.3`）。返回（名，版本各段）；整级是版本时名为空
fn version_of(name: &str) -> Option<(&str, Vec<u64>)> {
    if let Some(v) = parse_version(name) {
        return Some(("", v));
    }
    name.char_indices()
        .filter(|(_, c)| matches!(c, '-' | '_' | '@'))
        .find_map(|(i, _)| {
            let stem = &name[..i];
            (!stem.is_empty())
                .then(|| parse_version(&name[i + 1..]))
                .flatten()
                .map(|v| (stem, v))
        })
}

fn names(path: &Path) -> Vec<String> {
    path.components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect()
}

/// 路径开头（根、盘符）加上前 `n` 级目录名
fn prefix(path: &Path, n: usize) -> PathBuf {
    let mut out = PathBuf::new();
    let mut seen = 0;
    for c in path.components() {
        if let Component::Normal(_) = c {
            if seen == n {
                break;
            }
            seen += 1;
        }
        out.push(c.as_os_str());
    }
    out
}

/// 带版本号的那几级换成同级里指向它的软链（`Versions/0.6.1.13` → `Versions/Current`）。
/// 有几条时取名字最小的；软链自己的名字也带版本号的不算（那只是另一个版本）。没有就原样（`normalize` 后）
pub fn stable(path: &Path) -> PathBuf {
    let path = normalize(path);
    let parts = names(&path);
    let mut out = prefix(&path, 0);
    for name in &parts {
        let here = out.join(name);
        let alias = version_of(name).and_then(|_| {
            let real = real_path(&here)?;
            let mut aliases: Vec<String> = std::fs::read_dir(&out)
                .ok()?
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n != name && version_of(n).is_none())
                .filter(|n| {
                    let p = out.join(n);
                    matches!(entry_kind(&p), EntryKind::Symlink(_))
                        && real_path(&p).as_ref() == Some(&real)
                })
                .collect();
            aliases.sort();
            aliases.into_iter().next()
        });
        out.push(alias.as_deref().unwrap_or(name));
    }
    out
}

/// 不在了的带版本号的文件夹的接班：从最深的一级往上找，第一个「它的上一级还在」的带版本号的那一级，
/// 在同一级里找同名、后半截（这一级以下的部分）还在的其他版本，取版本最高的，再换成稳定写法。没有为 None
pub fn successor(path: &Path) -> Option<PathBuf> {
    let path = normalize(path);
    let parts = names(&path);
    for i in (0..parts.len()).rev() {
        let Some((stem, _)) = version_of(&parts[i]) else {
            continue;
        };
        let parent = prefix(&path, i);
        let Ok(entries) = std::fs::read_dir(&parent) else {
            continue;
        };
        let rest: PathBuf = parts[i + 1..].iter().collect();
        let best = entries
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n != &parts[i])
            .filter_map(|n| {
                let (s, v) = version_of(&n)?;
                (s == stem && parent.join(&n).join(&rest).is_dir()).then_some((v, n))
            })
            .max();
        if let Some((_, name)) = best {
            return Some(stable(&parent.join(name).join(rest)));
        }
    }
    None
}

/// 两条路径是不是同一个东西的两个版本：级数相同、只差一级，那一级两边都是同名的版本号
pub fn same_lineage(a: &Path, b: &Path) -> bool {
    let (a, b) = (normalize(a), normalize(b));
    if prefix(&a, 0) != prefix(&b, 0) {
        return false;
    }
    let (x, y) = (names(&a), names(&b));
    if x.len() != y.len() {
        return false;
    }
    let mut differ = x.iter().zip(&y).filter(|(p, q)| p != q);
    match (differ.next(), differ.next()) {
        (Some((p, q)), None) => matches!(
            (version_of(p), version_of(q)),
            (Some((s, _)), Some((t, _))) if s == t
        ),
        _ => false,
    }
}

/// 目标目录里指向「已删掉的那一版」的坏链改指到接班的那一版：同一个 skill 在新版里还在（带 `SKILL.md`）才改，
/// 新版里没有的照旧是坏链。每条先删坏链、再建新链，走 `sync::execute` 的安全路径（删前重校验仍是软链；
/// 建不了链接时按现有规则放副本，`copies` 是副本记录所在的数据目录）。整目录链接的目标、目录不在的目标跳过
pub fn follow_moved_links(targets: &[Target], copies: Option<&Store>) -> SyncReport {
    let mut entries = Vec::new();
    for t in targets
        .iter()
        .filter(|t| t.exists && t.linked_whole_to.is_none())
    {
        let Ok(dir) = std::fs::read_dir(&t.path) else {
            continue;
        };
        let mut names: Vec<String> = dir
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        for name in names {
            let at = t.path.join(&name);
            let EntryKind::Symlink(dest) = entry_kind(&at) else {
                continue;
            };
            if real_path(&at).is_some() {
                continue;
            }
            let Some(next) = successor(&dest).filter(|n| n.join("SKILL.md").is_file()) else {
                continue;
            };
            let action = |kind, source_path| PlannedAction {
                kind,
                item_name: name.clone(),
                source_path,
                target_path: at.clone(),
                target: t.path.clone(),
            };
            let style = crate::skills::link_style(&next, t);
            let steps = [
                action(ActionKind::BrokenLink, dest),
                action(ActionKind::Create, next),
            ];
            entries.extend(crate::sync::execute(&steps, true, style, copies).entries);
        }
    }
    SyncReport { entries }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTree;

    #[test]
    fn version_names() {
        assert_eq!(version_of("0.6.1.13"), Some(("", vec![0, 6, 1, 13])));
        assert_eq!(version_of("v20.11.0"), Some(("", vec![20, 11, 0])));
        assert_eq!(
            version_of("anthropic.claude-code-2.1.3"),
            Some(("anthropic.claude-code", vec![2, 1, 3]))
        );
        assert_eq!(
            version_of("tool@1.2.0-beta.1"),
            Some(("tool", vec![1, 2, 0]))
        );
        assert_eq!(version_of("20260107.1"), Some(("", vec![20260107, 1])));
        // 不是版本号：一段数字、Current、带 id 的目录、点开头的
        for n in [
            "Current",
            "2",
            "agent_1776847465710_d5z6cowep",
            "skills",
            "1.",
            ".1.2",
            "v",
        ] {
            assert_eq!(version_of(n), None, "{n}");
        }
    }

    /// 应用包：`Versions/<版本>` 旁边的 `Current` 软链是稳定写法；不带版本号的路径原样
    #[test]
    fn stable_prefers_the_sibling_alias_of_a_version() {
        let t = TempTree::new();
        let versions = t.dir("ego.app/Versions");
        t.dir("ego.app/Versions/0.6.1.11/Resources/skills");
        t.dir("ego.app/Versions/0.6.1.13/Resources/skills");
        std::os::unix::fs::symlink("0.6.1.13", versions.join("Current")).unwrap();
        // 另一条名字带版本号的软链不算稳定写法
        std::os::unix::fs::symlink("0.6.1.13", versions.join("0.6")).unwrap();

        assert_eq!(
            stable(&versions.join("0.6.1.13/Resources/skills")),
            versions.join("Current/Resources/skills")
        );
        // 旧的那一版没有指向它的软链：原样
        let old = versions.join("0.6.1.11/Resources/skills");
        assert_eq!(stable(&old), old);
        let plain = t.dir("home/.agents/skills");
        assert_eq!(stable(&plain), plain);
    }

    /// 接班：同名、后半截还在、版本最高的那一版（再换成稳定写法）；别的扩展、后半截不在的不算
    #[test]
    fn successor_is_the_newest_sibling_version_that_still_has_the_rest() {
        let t = TempTree::new();
        let ext = t.dir("home/.vscode/extensions");
        t.dir("home/.vscode/extensions/pub.ext-1.2.4/skills");
        t.dir("home/.vscode/extensions/pub.ext-1.10.0/skills");
        // 版本更高但后半截不在
        t.dir("home/.vscode/extensions/pub.ext-2.0.0/other");
        // 别的扩展
        t.dir("home/.vscode/extensions/pub.other-9.0.0/skills");

        assert_eq!(
            successor(&ext.join("pub.ext-1.2.3/skills")),
            Some(ext.join("pub.ext-1.10.0/skills"))
        );
        assert_eq!(successor(&ext.join("pub.gone-1.0.0/skills")), None);
        // 路径里没有版本号
        assert_eq!(
            successor(&t.root().join("home/Downloads/team-skills")),
            None
        );

        let versions = t.dir("ego.app/Versions");
        t.dir("ego.app/Versions/0.6.1.14/Resources/skills");
        std::os::unix::fs::symlink("0.6.1.14", versions.join("Current")).unwrap();
        assert_eq!(
            successor(&versions.join("0.5.1.11/Resources/skills")),
            Some(versions.join("Current/Resources/skills"))
        );
    }

    #[test]
    fn lineage_is_one_versioned_level_apart() {
        let p = |s: &str| PathBuf::from(s);
        assert!(same_lineage(
            &p("/n/v18.1.0/lib/x"),
            &p("/n/v20.11.0/lib/x")
        ));
        assert!(same_lineage(
            &p("/e/pub.ext-1.2.3/s"),
            &p("/e/pub.ext-1.2.4/s")
        ));
        assert!(!same_lineage(
            &p("/e/pub.ext-1.2.3/s"),
            &p("/e/pub.other-1.2.4/s")
        ));
        assert!(!same_lineage(
            &p("/n/v18.1.0/lib/x"),
            &p("/n/v20.11.0/lib/y")
        ));
        assert!(!same_lineage(&p("/a/x"), &p("/a/x")));
        assert!(!same_lineage(&p("/a/one/x"), &p("/a/two/x")));
    }

    fn target(path: &Path) -> crate::models::Target {
        use crate::models::{Target, TargetScope};
        Target {
            reads: Vec::new(),
            id: "claude-code".into(),
            label: "Claude Code".into(),
            path: path.to_path_buf(),
            scope: TargetScope::Global {
                harness_id: "claude-code".into(),
            },
            exists: true,
            linked_whole_to: None,
            readers: Vec::new(),
            user_columns: Vec::new(),
        }
    }

    /// 旧版删了、指向它的链接断了：同一个 skill 在新版里还在的改指过去；新版里没有的、
    /// 路径里没有版本号的坏链不动（照旧是坏链格，由用户清）
    #[test]
    fn broken_links_into_a_deleted_version_follow_it() {
        let t = TempTree::new();
        t.skill("ext/pub.ext-1.2.4/skills/foo");
        let claude = t.dir("claude/skills");
        let into = |v: &str, n: &str| t.root().join(format!("ext/pub.ext-{v}/skills/{n}"));
        t.link(&claude.join("foo"), &into("1.2.3", "foo"));
        t.link(&claude.join("gone"), &into("1.2.3", "gone"));
        t.link(&claude.join("plain"), &t.root().join("nowhere/plain"));

        let report = follow_moved_links(&[target(&claude)], None);
        assert_eq!(real_path(&claude.join("foo")), Some(into("1.2.4", "foo")));
        assert!(report
            .entries
            .iter()
            .all(|e| e.outcome == crate::models::Outcome::Created
                || e.action.kind == crate::models::ActionKind::BrokenLink));
        assert_eq!(
            entry_kind(&claude.join("gone")),
            EntryKind::Symlink(into("1.2.3", "gone"))
        );
        assert!(matches!(
            entry_kind(&claude.join("plain")),
            EntryKind::Symlink(_)
        ));
        // 再跑一次什么都不做
        assert!(follow_moved_links(&[target(&claude)], None)
            .entries
            .is_empty());
    }
}
