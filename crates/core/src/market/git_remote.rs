//! skill 原件所在的本地 git 仓库的远程地址（#692 来源的第三条路：没有安装记录、也没有 lock 条目时）。
//! 只读本地文件（`.git`、`config`），不调 git 命令、不联网。
//! 仓库根在调用方给的界线上或界线之上的不认（界线怎么定见 `provenance::mark`）：用户把整个主目录、
//! `~/.agents` 放进 dotfiles 仓库时，里面每个 skill 都会被认成那个 dotfiles 仓库。
use crate::fs::{entry_kind, EntryKind};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// 读过的仓库：仓库根 → 选中的远程地址（同一个仓库里的几个 skill 只读一次 config）
pub type Cache = BTreeMap<PathBuf, Option<String>>;

/// config 大于这个就不读（正常的仓库配置只有几百字节）
const CONFIG_LIMIT: u64 = 256 * 1024;

/// `skill` 与 `fence` 都是真实路径（`fs::real_path`）。从 `skill` 往上找 `.git`；
/// 走到 `fence` 本身或它的上级就停（见模块说明）。找到了按 [`pick_remote`] 取地址原文
pub fn remote_of(skill: &Path, fence: &Path, cache: &mut Cache) -> Option<String> {
    let mut dir = Some(skill);
    while let Some(d) = dir {
        if fence.starts_with(d) {
            return None;
        }
        let dot_git = d.join(".git");
        if let Some(config) = config_path(&dot_git) {
            return cache
                .entry(d.to_path_buf())
                .or_insert_with(|| read_config(&config).and_then(|text| pick_remote(&text)))
                .clone();
        }
        dir = d.parent();
    }
    None
}

/// `.git` 是文件夹：里面的 `config`；是文件（worktree、submodule）：按 `gitdir: <路径>` 找到真正的 git 目录，
/// 有 `commondir`（worktree）时 config 在共用的那个目录里
fn config_path(dot_git: &Path) -> Option<PathBuf> {
    let git_dir = match entry_kind(dot_git) {
        EntryKind::Dir => dot_git.to_path_buf(),
        EntryKind::File => {
            let text = read_small(dot_git)?;
            let target = text
                .lines()
                .find_map(|l| l.trim().strip_prefix("gitdir:"))?;
            let target = Path::new(target.trim());
            if target.as_os_str().is_empty() {
                return None;
            }
            dot_git.parent()?.join(target)
        }
        _ => return None,
    };
    let common = read_small(&git_dir.join("commondir"))
        .map(|c| git_dir.join(c.trim()))
        .unwrap_or_else(|| git_dir.clone());
    let config = common.join("config");
    (entry_kind(&config) == EntryKind::File).then_some(config)
}

fn read_config(path: &Path) -> Option<String> {
    read_small(path)
}

fn read_small(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > CONFIG_LIMIT {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// 从 config 原文里取远程地址：有 `origin` 用它；没有 `origin`、只有一个远程用那一个；否则 None。
/// 一个远程写了几条 `url` 时取第一条（git 拉取用的就是第一条）
pub fn pick_remote(config: &str) -> Option<String> {
    let mut remotes: Vec<(String, Option<String>)> = Vec::new();
    let mut current: Option<usize> = None;
    for raw in config.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') {
            current = remote_section(line).map(|name| {
                match remotes.iter().position(|(n, _)| *n == name) {
                    Some(i) => i,
                    None => {
                        remotes.push((name, None));
                        remotes.len() - 1
                    }
                }
            });
            continue;
        }
        let Some(i) = current else { continue };
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if key.trim().eq_ignore_ascii_case("url") && remotes[i].1.is_none() {
            let value = unquote(strip_comment(value.trim()));
            if !value.is_empty() {
                remotes[i].1 = Some(value.to_string());
            }
        }
    }
    let with_url: Vec<&(String, Option<String>)> =
        remotes.iter().filter(|(_, url)| url.is_some()).collect();
    if let Some((_, url)) = with_url.iter().find(|(n, _)| n == "origin") {
        return url.clone();
    }
    match with_url.as_slice() {
        [(_, url)] => url.clone(),
        _ => None,
    }
}

/// `[remote "origin"]` → `origin`；节名不分大小写，子节名区分（同 git）
fn remote_section(line: &str) -> Option<String> {
    let inner = line.strip_prefix('[')?.split(']').next()?.trim();
    let (section, rest) = inner.split_once(char::is_whitespace)?;
    if !section.eq_ignore_ascii_case("remote") {
        return None;
    }
    let name = rest.trim().strip_prefix('"')?.strip_suffix('"')?;
    (!name.is_empty()).then(|| name.to_string())
}

/// 值后面的 `#` / `;` 注释（不在引号里的）
fn strip_comment(value: &str) -> &str {
    let mut quoted = false;
    for (i, c) in value.char_indices() {
        match c {
            '"' => quoted = !quoted,
            '#' | ';' if !quoted => return value[..i].trim_end(),
            _ => {}
        }
    }
    value
}

fn unquote(value: &str) -> &str {
    value
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_wins_then_the_only_remote() {
        let both = "[core]\n\tbare = false\n[remote \"upstream\"]\n\turl = https://github.com/a/up.git\n\
                    [remote \"origin\"]\n\turl = git@github.com:me/fork.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n";
        assert_eq!(
            pick_remote(both).as_deref(),
            Some("git@github.com:me/fork.git")
        );
        let one = "[Remote \"team\"]\n  url = \"https://git.example.com/t/s.git\" # mirror\n";
        assert_eq!(
            pick_remote(one).as_deref(),
            Some("https://git.example.com/t/s.git")
        );
        let two = "[remote \"a\"]\nurl = x:a\n[remote \"b\"]\nurl = x:b\n";
        assert_eq!(pick_remote(two), None);
        assert_eq!(pick_remote("[core]\nbare = false\n"), None);
        // 没写 url 的远程不算一个
        let empty_origin = "[remote \"origin\"]\nfetch = x\n[remote \"only\"]\nurl = h:o/r\n";
        assert_eq!(pick_remote(empty_origin).as_deref(), Some("h:o/r"));
    }
}
