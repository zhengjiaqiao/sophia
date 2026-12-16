//! 每个 skill 原件从哪里装的（#692「来源」，决策记录 `docs/decisions/2026-12-15-692-filter-by-source.md`）。
//! 按先后认三处，前面的有了就不看后面的：
//! 1. Sophia 的安装记录（`installs.json`）；2. `npx skills` 的 lock（`.skill-lock.json`）——这两处要记录指着的
//!    就是这个文件夹本身（同名 skill 在别的存放位置、别的项目里不算）；
//! 3. 原件所在的本地 git 仓库的远程地址（`git_remote`）。仓库根不能在「界线」上或界线之上：agent 的、
//!    通用仓库、项目里的存放位置，界线是这个存放位置本身（主目录、`~/.agents`、项目本身放进 git 的，不当来源）；
//!    用户添加的与指到外面的软链接合成的存放位置，本身常是一个 clone 里的 `skills/`，界线放到主目录。
//!
//! 不按名字猜，不联网比对内容，不读 `SKILL.md` frontmatter 的 `metadata`（规范里没有来源字段）。
use super::git_remote;
use super::install;
use super::lock::LockSource;
use super::InstallRecord;
use crate::fs::{entry_kind, real_path, EntryKind};
use crate::models::{Overview, SkillFrom, SourceKind};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// 扫描之后填 `Overview.installed_from`：各存放位置里的原件，记录指着它的就写上来源。
/// 记录指着的文件夹要是真实文件夹（不是链接）：链接后面的那一份不是装在这里的那一份
pub fn mark(overview: &mut Overview, records: &[InstallRecord], lock: &[LockSource], home: &Path) {
    let store = home.join(".agents").join("skills");
    let recorded = records.iter().filter_map(|r| {
        let dir = install::store_dir(home, &r.location)?.join(&r.name);
        Some((dir, from_repo(&r.repo)))
    });
    let locked = lock
        .iter()
        .map(|e| (store.join(&e.name), from_lock(&e.source_type, &e.source)));
    // 先 Sophia 的、后 lock 的：同一个文件夹只认先到的那一条（认不出来源的也占住，lock 不来补）
    let mut by_dir: BTreeMap<PathBuf, Option<SkillFrom>> = BTreeMap::new();
    for (dir, from) in recorded.chain(locked) {
        if entry_kind(&dir) != EntryKind::Dir {
            continue;
        }
        let Some(real) = real_path(&dir) else {
            continue;
        };
        by_dir.entry(real).or_insert(from);
    }
    let mut repos = git_remote::Cache::new();
    let home_real = real_path(home);
    for source in &overview.sources {
        let fence = match source.kind {
            SourceKind::Manual | SourceKind::External => home_real.clone(),
            _ => real_path(&source.path),
        };
        for skill in &source.skills {
            let Some(real) = real_path(&skill.path) else {
                continue;
            };
            // 有记录（哪怕认不出来源，如 lock 里的本机路径）就不看 git
            let from = match by_dir.get(&real) {
                Some(from) => from.clone(),
                None => fence
                    .as_deref()
                    .and_then(|fence| git_remote::remote_of(&real, fence, &mut repos))
                    .and_then(|url| from_git(&url)),
            };
            if let Some(from) = from {
                overview.installed_from.insert(skill.path.clone(), from);
            }
        }
    }
}

/// git 远程地址：`file://` 与本机路径算认不出（同 lock 的 `local`）；`host:path`（scp 写法，可不带账号）与
/// 带协议的地址按 [`from_text`] 整理，账号、令牌一律去掉，落在 github.com 上的是 GitHub 的 `owner/repo`
fn from_git(url: &str) -> Option<SkillFrom> {
    let url = url.trim();
    if is_local_path(url) {
        return None;
    }
    if url.contains("://") {
        return from_text(url);
    }
    // scp 写法：第一个 `/` 之前有 `:`；单个字母加冒号是 Windows 盘符
    let colon = url.find(':')?;
    if url[..colon].contains('/') || colon < 2 {
        return None;
    }
    let (host, path) = url.split_at(colon);
    from_text(&format!("ssh://{host}/{}", &path[1..]))
}

/// Sophia 的记录：装时就是 GitHub 上的 `owner/repo`
fn from_repo(repo: &str) -> Option<SkillFrom> {
    let repo = repo.trim();
    if is_owner_repo(repo) {
        return Some(SkillFrom {
            label: repo.to_string(),
            github: true,
        });
    }
    from_text(repo)
}

/// lock 的一条（vercel-labs/skills 的 `SourceType`）：
/// - `github`：`source` 是 `owner/repo`；
/// - `local`、`node_modules`：本机的一个文件夹，说不上是从哪个仓库来的，算认不出（与手放的、自己写的同归 `未知`）；
/// - 其余（`git` `gitlab` `download` `well-known` 与旧版的别的类型）：写 `source` 去掉协议、账号、`?#` 之后、
///   末尾的 `.git` 与 `/`；落在 github.com 上的仍当 GitHub 的 `owner/repo`
pub fn from_lock(source_type: &str, source: &str) -> Option<SkillFrom> {
    match source_type {
        "local" | "node_modules" => None,
        "github" if is_owner_repo(source.trim()) => from_repo(source),
        _ => from_text(source),
    }
}

/// 不是 `owner/repo` 的来源原文：整理成一段能读的、不带账号的地址；落在 github.com 上的认作 GitHub
fn from_text(source: &str) -> Option<SkillFrom> {
    if is_local_path(source) {
        return None;
    }
    let label = tidy(source)?;
    if let Some((host, rest)) = label.split_once('/') {
        if host.eq_ignore_ascii_case("github.com") && is_owner_repo(rest) {
            return Some(SkillFrom {
                label: rest.to_string(),
                github: true,
            });
        }
    }
    Some(SkillFrom {
        label,
        github: false,
    })
}

/// 本机路径（不是一个能去看的仓库，还常带用户名）：lock 的兜底分支与 git 远程共用这一条，一律算认不出。
/// `/`、`~`、`./`、`../`、`\\`（Windows 网络路径）开头，`file:` 开头，Windows 盘符（`C:\`、`C:/`）
fn is_local_path(source: &str) -> bool {
    let s = source.trim();
    let b = s.as_bytes();
    s.starts_with(['/', '~'])
        || s.starts_with("./")
        || s.starts_with("../")
        || s == "."
        || s == ".."
        || s.starts_with("\\\\")
        || s.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("file:"))
        || (b.len() >= 3
            && b[0].is_ascii_alphabetic()
            && b[1] == b':'
            && matches!(b[2], b'\\' | b'/'))
}

/// `https://user:token@gitlab.com/g/r.git?x#y` → `gitlab.com/g/r`；`git@host:g/r.git` → `host/g/r`；空的为 None。
/// 写坏了的地址（账号段里有没转义的 `/`，如 `user:pa/ss@host`）看不出哪里是密码，整条不认，免得留下一截
fn tidy(source: &str) -> Option<String> {
    let mut s = source.trim();
    let scp;
    if let Some(at) = s.find("://") {
        s = &s[at + 3..];
    } else if let Some((user_host, path)) = s.split_once(':') {
        // scp 写法 `git@host:path`：冒号前要有 `@`、不含 `/`
        if user_host.contains('@') && !user_host.contains('/') {
            scp = format!("{user_host}/{path}");
            s = &scp;
        }
    }
    let s = s.split(['?', '#']).next().unwrap_or_default();
    // 账号（`user:token@`）只在第一个 `/` 之前
    let host_end = s.find('/').unwrap_or(s.len());
    // 第一个 `/` 之前有 `:`、之后又有 `@`：密码里有没转义的 `/`，分不清哪段是密码
    if s[..host_end].contains(':') && s[host_end..].contains('@') && !s[..host_end].contains('@') {
        return None;
    }
    let s = match s[..host_end].rfind('@') {
        Some(at) => &s[at + 1..],
        None => s,
    };
    // 端口（`host:22`）不写
    let host_end = s.find('/').unwrap_or(s.len());
    let port_free;
    let s = match s[..host_end].find(':') {
        // 冒号后面不是端口号：不是一个正常的地址
        Some(colon) if !s[colon + 1..host_end].bytes().all(|c| c.is_ascii_digit()) => return None,
        Some(colon) => {
            port_free = format!("{}{}", &s[..colon], &s[host_end..]);
            port_free.as_str()
        }
        None => s,
    };
    let s = s.trim_end_matches('/');
    let s = s.strip_suffix(".git").unwrap_or(s).trim_end_matches('/');
    (!s.is_empty()).then(|| s.to_string())
}

/// GitHub 的 `owner/repo`：两段，各段只含字母数字与 `._-`，不是 `.` / `..`
fn is_owner_repo(s: &str) -> bool {
    let Some((owner, repo)) = s.split_once('/') else {
        return false;
    };
    [owner, repo].iter().all(|seg| {
        !seg.is_empty()
            && *seg != "."
            && *seg != ".."
            && seg
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Skill, Source, SourceKind};
    use crate::skills::project_key;
    use crate::test_support::TempTree;

    fn record(name: &str, location: &str, repo: &str) -> InstallRecord {
        InstallRecord {
            name: name.into(),
            location: location.into(),
            repo: repo.into(),
            branch: "main".into(),
            path: name.into(),
            tree_sha: "t".into(),
            content_sha: None,
            commit_sha: "c".into(),
            installed_at: 1,
        }
    }

    fn locked(name: &str, source_type: &str, source: &str) -> LockSource {
        LockSource {
            name: name.into(),
            source_type: source_type.into(),
            source: source.into(),
        }
    }

    fn github(label: &str) -> SkillFrom {
        SkillFrom {
            label: label.into(),
            github: true,
        }
    }

    fn source_of(dir: &Path, names: &[&str]) -> Source {
        source_kind(dir, names, SourceKind::Universal)
    }

    fn source_kind(dir: &Path, names: &[&str], kind: SourceKind) -> Source {
        Source {
            id: dir.to_string_lossy().into(),
            path: dir.to_path_buf(),
            kind,
            label: "x".into(),
            skills: names
                .iter()
                .map(|n| Skill {
                    name: (*n).into(),
                    path: dir.join(n),
                    description: None,
                })
                .collect(),
        }
    }

    fn overview(sources: Vec<Source>) -> Overview {
        Overview {
            domains: Vec::new(),
            sources,
            installed_from: BTreeMap::new(),
        }
    }

    /// Sophia 记录认得、lock 认得、两者都没有的不写
    #[test]
    fn records_and_lock_name_their_folders() {
        let t = TempTree::new();
        let home = t.root();
        let store = t.dir(".agents/skills");
        for n in ["pdf", "grill-me", "my-notes"] {
            t.skill(&format!(".agents/skills/{n}"));
        }
        let mut o = overview(vec![source_of(&store, &["pdf", "grill-me", "my-notes"])]);
        mark(
            &mut o,
            &[record("pdf", "global", "anthropics/skills")],
            &[locked("grill-me", "github", "mattpocock/skills")],
            &home,
        );
        assert_eq!(
            o.installed_from.get(&store.join("pdf")),
            Some(&github("anthropics/skills"))
        );
        assert_eq!(
            o.installed_from.get(&store.join("grill-me")),
            Some(&github("mattpocock/skills"))
        );
        assert_eq!(o.installed_from.get(&store.join("my-notes")), None);
        assert_eq!(o.installed_from.len(), 2);
    }

    /// 同名 skill 在两个存放位置：只认记录指着的那一个（这里记录在项目里，用户级的同名不算）；
    /// lock 只说用户级通用仓库里的那一个
    #[test]
    fn same_name_elsewhere_is_not_attributed() {
        let t = TempTree::new();
        let home = t.dir("home");
        let user = t.dir("home/.agents/skills");
        let project = t.dir("work/CardBox");
        let in_project = t.dir("work/CardBox/.agents/skills");
        let claude = t.dir("home/.claude/skills");
        t.skill("home/.agents/skills/pdf");
        t.skill("work/CardBox/.agents/skills/pdf");
        t.skill("home/.claude/skills/grill-me");
        t.skill("home/.agents/skills/grill-me");
        let mut o = overview(vec![
            source_of(&user, &["pdf", "grill-me"]),
            source_of(&in_project, &["pdf"]),
            source_of(&claude, &["grill-me"]),
        ]);
        mark(
            &mut o,
            &[record("pdf", &project_key(&project), "anthropics/skills")],
            &[locked("grill-me", "github", "mattpocock/skills")],
            &home,
        );
        assert_eq!(
            o.installed_from.get(&in_project.join("pdf")),
            Some(&github("anthropics/skills"))
        );
        assert_eq!(o.installed_from.get(&user.join("pdf")), None);
        assert_eq!(
            o.installed_from.get(&user.join("grill-me")),
            Some(&github("mattpocock/skills"))
        );
        assert_eq!(o.installed_from.get(&claude.join("grill-me")), None);
    }

    /// 同一个文件夹两边都有：以 Sophia 的为准；记录指着的是链接（后面那一份不是装在这里的）不认
    #[test]
    fn sophia_wins_and_links_are_not_attributed() {
        let t = TempTree::new();
        let home = t.root();
        let store = t.dir(".agents/skills");
        t.skill(".agents/skills/pdf");
        let elsewhere = t.skill("mine/notes");
        t.link(&store.join("notes"), &elsewhere);
        let mut o = overview(vec![
            source_of(&store, &["pdf"]),
            source_of(&t.dir("mine"), &["notes"]),
        ]);
        mark(
            &mut o,
            &[record("pdf", "global", "Anthropics/skills")],
            &[
                locked("pdf", "github", "someone/fork"),
                locked("notes", "github", "o/notes"),
            ],
            &home,
        );
        assert_eq!(
            o.installed_from.get(&store.join("pdf")),
            Some(&github("Anthropics/skills"))
        );
        assert_eq!(o.installed_from.get(&elsewhere), None);
    }

    /// 记录在、文件夹不在：什么也不写
    #[test]
    fn missing_folders_are_skipped() {
        let t = TempTree::new();
        let home = t.root();
        let store = t.dir(".agents/skills");
        let mut o = overview(vec![source_of(&store, &["pdf"])]);
        mark(
            &mut o,
            &[record("pdf", "global", "anthropics/skills")],
            &[],
            &home,
        );
        assert!(o.installed_from.is_empty());
    }

    /// 在 `dir` 里放一个 `.git/config`，远程按 `(名字, 地址)` 写
    fn git_repo(dir: &Path, remotes: &[(&str, &str)]) {
        let git = dir.join(".git");
        std::fs::create_dir_all(&git).expect("mkdir .git");
        let mut config = String::from("[core]\n\trepositoryformatversion = 0\n");
        for (name, url) in remotes {
            config.push_str(&format!(
                "[remote \"{name}\"]\n\turl = {url}\n\tfetch = +refs/heads/*:refs/remotes/{name}/*\n"
            ));
        }
        std::fs::write(git.join("config"), config).expect("write config");
    }

    fn text(label: &str) -> SkillFrom {
        SkillFrom {
            label: label.into(),
            github: false,
        }
    }

    /// skill 自己是 clone；软链进外部 clone（仓库根在外面）；`.git` 是文件（worktree / submodule）——都认
    #[test]
    fn git_remotes_name_clones() {
        let t = TempTree::new();
        let home = t.root();
        let store = t.dir(".agents/skills");
        let own = t.skill(".agents/skills/own");
        git_repo(&own, &[("origin", "git@github.com:acme/own-skill.git")]);
        // ~/src/team-skills 是仓库根，skill 在它的 skills/foo 里，通用仓库里是指向它的软链接：
        // 扫描把软链接目标的上一级 `src/team-skills/skills` 合成一个外部存放位置，foo 是那里的一行
        let team = t.dir("src/team-skills");
        git_repo(
            &team,
            &[("origin", "https://gitlab.example.com/team/skills.git")],
        );
        let foo = t.skill("src/team-skills/skills/foo");
        t.link(&store.join("foo"), &foo);
        // `.git` 是文件：`gitdir:` 指向别处的 git 目录
        let wt = t.skill(".agents/skills/wt");
        let real_git = t.dir("gitdirs/wt.git");
        std::fs::write(
            real_git.join("config"),
            "[remote \"origin\"]\n\turl = https://github.com/acme/wt\n",
        )
        .expect("write config");
        std::fs::write(wt.join(".git"), "gitdir: ../../../gitdirs/wt.git\n").expect("write .git");
        let mut o = overview(vec![
            source_of(&store, &["own", "wt"]),
            source_kind(&team.join("skills"), &["foo"], SourceKind::External),
        ]);
        mark(&mut o, &[], &[], &home);
        assert_eq!(
            o.installed_from.get(&store.join("own")),
            Some(&github("acme/own-skill"))
        );
        assert_eq!(
            o.installed_from.get(&foo),
            Some(&text("gitlab.example.com/team/skills"))
        );
        assert_eq!(
            o.installed_from.get(&store.join("wt")),
            Some(&github("acme/wt"))
        );
    }

    /// 仓库根是存放位置本身或它的上级（dotfiles 仓库）不认；几个远程没有 origin 不认；本机路径、`file://` 不认
    #[test]
    fn git_remotes_that_say_nothing() {
        let t = TempTree::new();
        let home = t.root();
        git_repo(&home, &[("origin", "git@github.com:me/dotfiles.git")]);
        let store = t.dir(".agents/skills");
        t.skill(".agents/skills/plain");
        let many = t.skill(".agents/skills/many");
        git_repo(
            &many,
            &[
                ("upstream", "git@github.com:a/b.git"),
                ("fork", "git@github.com:c/d.git"),
            ],
        );
        let local = t.skill(".agents/skills/local");
        git_repo(&local, &[("origin", "/Users/me/src/local-skill")]);
        let file = t.skill(".agents/skills/file");
        git_repo(&file, &[("origin", "file:///Users/me/src/file-skill.git")]);
        let one = t.skill(".agents/skills/one");
        git_repo(
            &one,
            &[("mirror", "ssh://git@git.example.com:2222/t/one.git")],
        );
        let mut o = overview(vec![source_of(
            &store,
            &["plain", "many", "local", "file", "one"],
        )]);
        mark(&mut o, &[], &[], &home);
        // 只有一个远程（不叫 origin）的那个认得，端口不写
        assert_eq!(
            o.installed_from.get(&store.join("one")),
            Some(&text("git.example.com/t/one"))
        );
        assert_eq!(o.installed_from.len(), 1, "{:?}", o.installed_from);
    }

    /// 界线：用户添加的文件夹本身是一个 clone 里的 `skills/`，仓库根在它上一级，认；
    /// 它在主目录的 dotfiles 仓库里（没有更近的仓库），不认；项目里的存放位置被项目自己的仓库包着，不认
    #[test]
    fn git_fence_follows_the_kind_of_location() {
        let t = TempTree::new();
        let home = t.root();
        git_repo(&home, &[("origin", "git@github.com:me/dotfiles.git")]);
        let clone = t.dir("src/collection");
        git_repo(
            &clone,
            &[("origin", "https://github.com/team/collection.git")],
        );
        let added = t.dir("src/collection/skills");
        t.skill("src/collection/skills/review");
        let loose = t.dir("notes/skills");
        t.skill("notes/skills/scratch");
        let project = t.dir("work/app");
        git_repo(&project, &[("origin", "git@github.com:me/app.git")]);
        let in_project = t.dir("work/app/.agents/skills");
        t.skill("work/app/.agents/skills/deploy");
        let mut o = overview(vec![
            source_kind(&added, &["review"], SourceKind::Manual),
            source_kind(&loose, &["scratch"], SourceKind::Manual),
            source_kind(
                &in_project,
                &["deploy"],
                SourceKind::ProjectStore {
                    project: project.clone(),
                },
            ),
        ]);
        mark(&mut o, &[], &[], &home);
        assert_eq!(
            o.installed_from.get(&added.join("review")),
            Some(&github("team/collection"))
        );
        assert_eq!(o.installed_from.len(), 1, "{:?}", o.installed_from);
    }

    /// 地址里的账号、令牌去掉，任何写法都不留
    #[test]
    fn git_remote_credentials_are_dropped() {
        let t = TempTree::new();
        let home = t.root();
        let store = t.dir(".agents/skills");
        let a = t.skill(".agents/skills/a");
        git_repo(
            &a,
            &[("origin", "https://me:ghp_SECRET123@github.com/acme/a.git")],
        );
        let b = t.skill(".agents/skills/b");
        git_repo(
            &b,
            &[(
                "origin",
                "https://oauth2:glpat-SECRET@gitlab.com/g/b.git?private_token=SECRET",
            )],
        );
        let mut o = overview(vec![source_of(&store, &["a", "b"])]);
        mark(&mut o, &[], &[], &home);
        assert_eq!(
            o.installed_from.get(&store.join("a")),
            Some(&github("acme/a"))
        );
        assert_eq!(
            o.installed_from.get(&store.join("b")),
            Some(&text("gitlab.com/g/b"))
        );
        let all = format!("{:?}", o.installed_from);
        assert!(
            !all.contains("SECRET") && !all.contains("oauth2") && !all.contains("me:"),
            "{all}"
        );
    }

    /// 有安装记录或 lock 条目（哪怕 lock 是认不出的本机路径）就不看 git
    #[test]
    fn records_and_lock_beat_git() {
        let t = TempTree::new();
        let home = t.root();
        let store = t.dir(".agents/skills");
        for n in ["pdf", "grill-me", "mine"] {
            let dir = t.skill(&format!(".agents/skills/{n}"));
            git_repo(&dir, &[("origin", "git@github.com:someone/clone.git")]);
        }
        let mut o = overview(vec![source_of(&store, &["pdf", "grill-me", "mine"])]);
        mark(
            &mut o,
            &[record("pdf", "global", "anthropics/skills")],
            &[
                locked("grill-me", "github", "mattpocock/skills"),
                locked("mine", "local", "/Users/me/mine"),
            ],
            &home,
        );
        assert_eq!(
            o.installed_from.get(&store.join("pdf")),
            Some(&github("anthropics/skills"))
        );
        assert_eq!(
            o.installed_from.get(&store.join("grill-me")),
            Some(&github("mattpocock/skills"))
        );
        assert_eq!(o.installed_from.get(&store.join("mine")), None);
    }

    /// 本机路径不论写在 lock 的哪种类型里都不显示；正常的远程地址照旧
    #[test]
    fn local_paths_are_never_labels() {
        for path in [
            "/Users/me/x",
            "~/x",
            "./x",
            "../x",
            "file:///x",
            "FILE:/x",
            "C:\\foo",
            "C:/foo",
            "\\\\server\\share\\x",
        ] {
            assert_eq!(from_lock("git", path), None, "{path}");
            assert_eq!(from_lock("download", path), None, "{path}");
            assert_eq!(from_git(path), None, "{path}");
        }
        assert_eq!(
            from_lock("git", "https://gitlab.com/a/b.git"),
            Some(text("gitlab.com/a/b"))
        );
        assert_eq!(from_lock("git", "git@host:a/b"), Some(text("host/a/b")));
    }

    /// 账号段里有没转义的 `/`：分不清哪段是密码，整条不认；正常的账号、端口照旧去掉
    #[test]
    fn malformed_credentials_leave_nothing() {
        for url in [
            "https://user:pa/ss@host.example/x.git",
            "https://user:123/45@host.example/x",
            "https://user:pa/ss@github.com/o/r",
        ] {
            assert_eq!(from_lock("git", url), None, "{url}");
            assert_eq!(from_git(url), None, "{url}");
        }
        assert_eq!(
            from_lock("git", "https://user:p%2Fss@host.example:8443/t/x.git"),
            Some(text("host.example/t/x"))
        );
        // 路径里本来就有 `@`（npm 作用域包）不受影响
        assert_eq!(
            from_lock("download", "https://registry.example/@scope/pkg"),
            Some(text("registry.example/@scope/pkg"))
        );
    }

    /// git 远程地址的写法
    #[test]
    fn git_url_shapes() {
        assert_eq!(from_git("git@github.com:o/r.git"), Some(github("o/r")));
        assert_eq!(from_git("github.com:o/r"), Some(github("o/r")));
        assert_eq!(
            from_git("ssh://git@github.com/o/r.git"),
            Some(github("o/r"))
        );
        assert_eq!(from_git("https://github.com/o/r/"), Some(github("o/r")));
        assert_eq!(
            from_git("git@host.example:team/r.git"),
            Some(text("host.example/team/r"))
        );
        assert_eq!(from_git("/abs/path/repo"), None);
        assert_eq!(from_git("../sibling/repo"), None);
        assert_eq!(from_git("C:\\repos\\x"), None);
        assert_eq!(from_git("FILE:///x/y"), None);
        assert_eq!(from_git(""), None);
    }

    /// lock 里不是 GitHub 的来源：按决策记录整理；本机路径算认不出
    #[test]
    fn non_github_lock_sources() {
        let text = |label: &str| Some(text(label));
        assert_eq!(
            from_lock("github", "vercel-labs/skills"),
            Some(github("vercel-labs/skills"))
        );
        assert_eq!(
            from_lock("gitlab", "https://gitlab.com/group/sub/repo.git"),
            text("gitlab.com/group/sub/repo")
        );
        assert_eq!(
            from_lock(
                "git",
                "https://user:token@git.example.com/team/skills.git?ref=x#y"
            ),
            text("git.example.com/team/skills")
        );
        assert_eq!(
            from_lock("git", "git@git.example.com:team/skills.git"),
            text("git.example.com/team/skills")
        );
        // 落在 github.com 上的 git 地址：仍是 GitHub 的仓库
        assert_eq!(
            from_lock("git", "https://github.com/anthropics/skills.git"),
            Some(github("anthropics/skills"))
        );
        assert_eq!(
            from_lock("well-known", "mintlify.com"),
            text("mintlify.com")
        );
        assert_eq!(
            from_lock("mintlify", "mintlify/bun.com"),
            text("mintlify/bun.com")
        );
        assert_eq!(
            from_lock("download", "https://example.com/packs/pack.zip"),
            text("example.com/packs/pack.zip")
        );
        assert_eq!(from_lock("local", "/Users/me/skills/x"), None);
        assert_eq!(from_lock("node_modules", "some-pkg"), None);
        assert_eq!(from_lock("github", "  "), None);
        assert_eq!(from_lock("git", "https://"), None);
        // 写成 github 却不是 owner/repo 的：当原文整理
        assert_eq!(
            from_lock("github", "https://github.com/o/r"),
            Some(github("o/r"))
        );
    }
}
