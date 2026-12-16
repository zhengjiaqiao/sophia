//! 点原件格（#481，ADR 0005）：`skills::plan_delete_cell` 出计划与确认框要说的事、`sync::delete_source_as`
//! 执行（确认闸门在这里）、`undo_delete` 撤销。每种情况在临时目录里搭真实文件树：用户级的 Claude Code、Codex、
//! Cursor、Cline、Trae 目录与通用仓库 `~/.agents/skills`，各列读哪些文件夹照 `harnesses.json`
use super::*;
use crate::copies::Copies;
use crate::fs::{entry_kind, same_real, EntryKind};
use crate::skills::{plan_delete_cell, CellDeletion};
use crate::test_support::TempTree;
use std::cell::RefCell;
use std::path::{Path, PathBuf};

fn target(id: &str, path: &Path, reads: &[&Path], scope: TargetScope) -> Target {
    Target {
        id: id.into(),
        label: id.into(),
        path: path.to_path_buf(),
        scope,
        exists: path.is_dir(),
        linked_whole_to: None,
        readers: Vec::new(),
        user_columns: Vec::new(),
        reads: reads.iter().map(|p| p.to_path_buf()).collect(),
    }
}

fn user(id: &str) -> TargetScope {
    TargetScope::Global {
        harness_id: id.into(),
    }
}

fn source(path: &Path, names: &[&str]) -> Source {
    Source {
        id: path.to_string_lossy().into_owned(),
        path: path.to_path_buf(),
        kind: SourceKind::Universal,
        label: "loc".into(),
        skills: names
            .iter()
            .map(|n| Skill {
                name: n.to_string(),
                path: path.join(n),
                description: None,
            })
            .collect(),
    }
}

/// 不碰系统废纸篓：移进来的挪到 `bin/<序号>`，记下从哪来的
struct Bin {
    dir: PathBuf,
    from: RefCell<Vec<PathBuf>>,
}

impl Bin {
    fn new(t: &TempTree) -> Self {
        Bin {
            dir: t.dir("bin"),
            from: RefCell::default(),
        }
    }

    fn trash(&self, path: &Path) -> io::Result<()> {
        self.from.borrow_mut().push(path.to_path_buf());
        let n = self.from.borrow().len();
        std::fs::rename(path, self.dir.join(n.to_string()))
    }
}

fn real_rename(from: &Path, to: &Path) -> io::Result<()> {
    std::fs::rename(from, to)
}

/// 改名报跨卷（EXDEV）：挪原件退回整份复制
fn exdev(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::Error::from_raw_os_error(18))
}

/// 用户级的几家：Claude Code 只读自己的；Cursor 读通用仓库、自己的、Claude Code 的、Codex 的；
/// Codex 与 Cline 读通用仓库与自己的；Trae 只读自己的
struct Home {
    t: TempTree,
    home: PathBuf,
    claude: PathBuf,
    codex: PathBuf,
    cursor: PathBuf,
    cline: PathBuf,
    trae: PathBuf,
    store: PathBuf,
    hold: PathBuf,
}

impl Home {
    fn new() -> Self {
        let t = TempTree::new();
        let home = t.dir("home");
        Home {
            claude: t.dir("home/.claude/skills"),
            codex: t.dir("home/.codex/skills"),
            cursor: t.dir("home/.cursor/skills"),
            cline: t.dir("home/.cline/skills"),
            trae: t.dir("home/.trae/skills"),
            store: t.dir("home/.agents/skills"),
            hold: t.dir("app/held"),
            home,
            t,
        }
    }

    fn targets(&self) -> Vec<Target> {
        let (s, cl, cx, cu) = (&self.store, &self.claude, &self.codex, &self.cursor);
        vec![
            target("claude-code", cl, &[cl], user("claude-code")),
            target("codex", cx, &[s, cx], user("codex")),
            target("cursor", cu, &[s, cu, cl, cx], user("cursor")),
            target("cline", &self.cline, &[&self.cline, s], user("cline")),
            target("trae", &self.trae, &[&self.trae], user("trae")),
        ]
    }

    fn sources(&self) -> Vec<Source> {
        [
            &self.store,
            &self.claude,
            &self.codex,
            &self.cursor,
            &self.trae,
        ]
        .iter()
        .filter(|dir| dir.is_dir())
        .map(|dir| {
            let names: Vec<String> = std::fs::read_dir(dir)
                .unwrap()
                .flatten()
                .filter(|e| e.file_type().unwrap().is_dir())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect();
            let names: Vec<&str> = names.iter().map(String::as_str).collect();
            source(dir, &names)
        })
        .collect()
    }

    /// 在 `dir` 里放原件 `foo`（带一个可执行的脚本），`links` 里的目录各放一条指向它的链接
    fn original(&self, dir: &Path, links: &[&Path]) -> PathBuf {
        let body = dir.join("foo");
        std::fs::create_dir(&body).unwrap();
        std::fs::write(body.join("SKILL.md"), "---\nname: foo\n---\n").unwrap();
        std::fs::write(body.join("run.sh"), "echo v1\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(body.join("run.sh"), std::fs::Permissions::from_mode(0o755))
                .unwrap();
        }
        for link in links {
            self.t.link(&link.join("foo"), &body);
        }
        body
    }

    /// 点 `clicked` 那一列、原件在 `dir` 里的那一格
    fn plan(&self, dir: &Path, clicked: &str) -> CellDeletion {
        let sources = self.sources();
        let targets = self.targets();
        let skill = sources
            .iter()
            .find(|s| s.path == dir)
            .and_then(|s| s.skills.iter().find(|k| k.name == "foo"))
            .expect("原件在这里")
            .clone();
        let clicked = targets.iter().find(|t| t.id == clicked).unwrap();
        plan_delete_cell(
            &skill,
            clicked,
            &sources,
            &targets,
            &self.home,
            &Copies::default(),
        )
        .expect("这一格是原件所在")
    }
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap()
}

fn all_ok(r: &SyncReport) -> bool {
    r.entries
        .iter()
        .all(|e| !matches!(e.outcome, Outcome::Failed(_)))
}

fn run(
    plan: &DeleteSourcePlan,
    hold: &Path,
    confirmed: bool,
    bin: &Bin,
    rename: &dyn Fn(&Path, &Path) -> io::Result<()>,
) -> (SyncReport, Option<DeleteUndo>) {
    delete_source_holding_by(
        plan,
        Some(hold),
        None,
        confirmed,
        &|p| bin.trash(p),
        &create_link,
        rename,
    )
}

/// 没有别的 agent 会失去它（只有 Trae 读 Trae 的目录）：不用确认，没确认也照删（先进暂存给撤销），撤销放回
#[test]
fn 没有别人会失去它_不确认直接删_可撤销() {
    let h = Home::new();
    let body = h.original(&h.trae, &[]);
    let cell = h.plan(&h.trae, "trae");
    assert!(!cell.reasons.asks(), "{:?}", cell.reasons);
    assert_eq!(cell.all.lost, vec!["trae".to_string()]);
    assert!(!cell.all.needs_confirm());
    assert!(cell.only.is_none());

    let bin = Bin::new(&h.t);
    let (r, undo) = run(&cell.all, &h.hold, false, &bin, &real_rename);
    assert!(all_ok(&r), "{r:?}");
    assert_eq!(entry_kind(&body), EntryKind::Missing);
    let back = undo_delete_with(&undo.expect("进了暂存，给撤销"), None, &|p| {
        bin.trash(p)
    });
    assert!(all_ok(&back), "{back:?}");
    assert_eq!(read(&body.join("run.sh")), "echo v1\n");
}

/// 原件在 Claude Code 自己的目录：Cursor 也读这个文件夹、Codex 有软链接指向它——要确认，原因分两种；
/// 能「只从 Claude Code 删除」：挪进通用仓库后 Cursor、Codex 照样有，Cline（读通用仓库）开始有它
#[test]
fn 原件在agent目录_别人会失去它_两种原因_能只从这里删() {
    let h = Home::new();
    h.original(&h.claude, &[&h.codex]);
    let cell = h.plan(&h.claude, "claude-code");
    assert_eq!(cell.reasons.also_read, vec!["cursor".to_string()]);
    assert_eq!(cell.reasons.link_here, vec!["codex".to_string()]);
    assert!(!cell.reasons.in_store);
    let only = cell.reasons.only.as_ref().expect("能只从 Claude Code 删除");
    assert!(!only.share);
    assert_eq!(only.gained, vec!["cline".to_string()]);
    assert!(cell.all.needs_confirm());
    assert!(cell.only.as_ref().unwrap().needs_confirm());
}

/// 确认闸门在 core：要确认的计划没确认就什么都不动，只回一条失败
#[test]
fn 没确认_一律拒绝_什么都不动() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex]);
    let cell = h.plan(&h.claude, "claude-code");
    let bin = Bin::new(&h.t);
    for plan in [&cell.all, cell.only.as_ref().unwrap()] {
        let (r, undo) = run(plan, &h.hold, false, &bin, &real_rename);
        assert!(undo.is_none());
        assert_eq!(r.entries.len(), 1);
        assert!(matches!(r.entries[0].outcome, Outcome::Failed(_)), "{r:?}");
        assert_eq!(entry_kind(&body), EntryKind::Dir);
        assert!(same_real(&h.codex.join("foo"), &body));
        assert_eq!(entry_kind(&h.store.join("foo")), EntryKind::Missing);
    }
}

/// 确认了「全部删除」：原件进暂存，Codex 的链接一起清掉；撤销都回来
#[test]
fn 全部删除_链接一起清掉_可撤销() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex]);
    let cell = h.plan(&h.claude, "claude-code");
    let bin = Bin::new(&h.t);
    let (r, undo) = run(&cell.all, &h.hold, true, &bin, &real_rename);
    assert!(all_ok(&r), "{r:?}");
    assert_eq!(entry_kind(&body), EntryKind::Missing);
    assert_eq!(entry_kind(&h.codex.join("foo")), EntryKind::Missing);
    let back = undo_delete_with(&undo.unwrap(), None, &|p| bin.trash(p));
    assert!(all_ok(&back), "{back:?}");
    assert_eq!(entry_kind(&body), EntryKind::Dir);
    assert!(same_real(&h.codex.join("foo"), &body));
}

/// 确认了「只从 Claude Code 删除」：原件挪进通用仓库（同一个卷上一次改名，不进暂存），Codex 的链接改指过去；
/// Claude Code 那里没了。撤销：原件挪回、Codex 指回去，通用仓库里不留
#[test]
fn 只从这里删_原件挪进通用仓库_链接改指_可撤销() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex]);
    let cell = h.plan(&h.claude, "claude-code");
    let plan = cell.only.unwrap();
    let moved = h.store.join("foo");
    assert_eq!(plan.move_to.as_ref(), Some(&moved));
    assert_eq!(plan.adopt, None, "不在原处补链接：那会把这一格又加回来");

    let bin = Bin::new(&h.t);
    let (r, undo) = run(&plan, &h.hold, true, &bin, &real_rename);
    assert!(all_ok(&r), "{r:?}");
    assert_eq!(
        entry_kind(&body),
        EntryKind::Missing,
        "Claude Code 那里没了"
    );
    assert_eq!(entry_kind(&moved), EntryKind::Dir);
    assert_eq!(read(&moved.join("run.sh")), "echo v1\n");
    assert!(same_real(&h.codex.join("foo"), &moved));
    assert_eq!(std::fs::read_dir(&h.hold).unwrap().count(), 0, "没进暂存");
    assert!(bin.from.borrow().is_empty());

    let back = undo_delete_with(&undo.expect("挪了地方要给撤销"), None, &|p| {
        bin.trash(p)
    });
    assert!(all_ok(&back), "{back:?}");
    assert_eq!(entry_kind(&body), EntryKind::Dir);
    assert_eq!(entry_kind(&moved), EntryKind::Missing);
    assert!(same_real(&h.codex.join("foo"), &body));
}

/// 跨卷挪不了：整份复制到通用仓库（临时名 → 核对 → 改名，权限位保留），原件进暂存；
/// 撤销时原件放回，复制过去的那一份移进废纸篓
#[test]
fn 只从这里删_跨卷时整份复制_可撤销() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex]);
    let plan = h.plan(&h.claude, "claude-code").only.unwrap();
    let moved = h.store.join("foo");
    let bin = Bin::new(&h.t);
    let (r, undo) = run(&plan, &h.hold, true, &bin, &exdev);
    assert!(all_ok(&r), "{r:?}");
    assert_eq!(entry_kind(&body), EntryKind::Missing);
    assert_eq!(read(&moved.join("run.sh")), "echo v1\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(moved.join("run.sh"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o755, "权限位跟着过去");
    }
    let leftovers: Vec<_> = std::fs::read_dir(&h.store)
        .unwrap()
        .flatten()
        .map(|e| e.file_name())
        .collect();
    assert_eq!(
        leftovers,
        vec![std::ffi::OsString::from("foo")],
        "不留临时名"
    );
    assert!(same_real(&h.codex.join("foo"), &moved));

    let back = undo_delete_with(&undo.expect("原件进了暂存"), None, &|p| bin.trash(p));
    assert!(all_ok(&back), "{back:?}");
    assert_eq!(read(&body.join("run.sh")), "echo v1\n");
    assert_eq!(entry_kind(&moved), EntryKind::Missing);
    assert_eq!(bin.from.borrow().clone(), vec![moved]);
    assert!(same_real(&h.codex.join("foo"), &body));
}

/// 通用仓库里已有同名的：它本身是一处原件位置，「全部删除」照旧（#422）改指到那一份、原处补链接，没有谁会失去它，
/// 不用确认。通用仓库那一份没被认作原件位置时同内容就共用它（不挪，原件进暂存，Trae 的链接改指过去），内容不一样不给「只从这里删」
#[test]
fn 通用仓库已有同名_同内容共用_不同内容不给只从这里删() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.trae]);
    let shared = h.t.skill("home/.agents/skills/foo");
    std::fs::write(shared.join("run.sh"), "echo v1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            shared.join("run.sh"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
    }
    let cell = h.plan(&h.claude, "claude-code");
    assert!(!cell.reasons.asks(), "{:?}", cell.reasons);
    assert_eq!(cell.all.relink_to.as_ref(), Some(&shared));

    // 通用仓库不在原件位置里
    let sources: Vec<Source> = h
        .sources()
        .into_iter()
        .filter(|s| s.path != h.store)
        .collect();
    let targets = h.targets();
    let skill = sources[0].skills[0].clone();
    let plan_with = |sources: &[Source]| {
        plan_delete_cell(
            &skill,
            &targets[0],
            sources,
            &targets,
            &h.home,
            &Copies::default(),
        )
        .unwrap()
    };
    let cell = plan_with(&sources);
    // Cursor 还读通用仓库里那一份，只有 Trae 的链接会断
    assert!(cell.reasons.also_read.is_empty(), "{:?}", cell.reasons);
    assert_eq!(cell.reasons.link_here, vec!["trae".to_string()]);
    let only = cell.reasons.only.as_ref().expect("共用那一份");
    assert!(only.share);
    assert!(only.gained.is_empty());
    let plan = cell.only.unwrap();
    assert_eq!(plan.move_to, None);
    assert_eq!(plan.relink_to.as_ref(), Some(&shared));

    let bin = Bin::new(&h.t);
    let (r, undo) = run(&plan, &h.hold, true, &bin, &real_rename);
    assert!(all_ok(&r), "{r:?}");
    assert_eq!(entry_kind(&body), EntryKind::Missing);
    assert!(same_real(&h.trae.join("foo"), &shared));
    let back = undo_delete_with(&undo.unwrap(), None, &|p| bin.trash(p));
    assert!(all_ok(&back), "{back:?}");
    assert!(same_real(&h.trae.join("foo"), &body));
    assert_eq!(entry_kind(&shared), EntryKind::Dir, "共用的那一份不动");

    std::fs::write(shared.join("run.sh"), "echo v2\n").unwrap();
    let cell = plan_with(&sources);
    assert!(cell.reasons.asks());
    assert_eq!(cell.reasons.only, None, "内容不一样，不能悄悄换成另一份");
    assert!(cell.only.is_none());
}

/// 原件在通用仓库里：点 Cursor 那一格，读通用仓库的 Codex、Cline 也读这个文件夹，Claude Code 有软链接指向它；
/// 没有「只从 Cursor 删除」
#[test]
fn 原件在通用仓库_只能全部删除() {
    let h = Home::new();
    h.original(&h.store, &[&h.claude]);
    let cell = h.plan(&h.store, "cursor");
    assert!(cell.reasons.in_store);
    assert_eq!(
        cell.reasons.also_read,
        vec!["codex".to_string(), "cline".to_string()]
    );
    assert_eq!(cell.reasons.link_here, vec!["claude-code".to_string()]);
    assert_eq!(cell.reasons.only, None);
    assert!(cell.all.needs_confirm());
}

/// 被点的 agent 自己也读通用仓库（原件在 Codex 的目录，Cursor 也读这里）：挪过去 Codex 还有它，
/// 「只从 Codex 删除」做不到，不给这个选项
#[test]
fn 被点的agent也读通用仓库_不给只从这里删() {
    let h = Home::new();
    h.original(&h.codex, &[]);
    let cell = h.plan(&h.codex, "codex");
    assert_eq!(cell.reasons.also_read, vec!["cursor".to_string()]);
    assert_eq!(cell.reasons.only, None);
}

/// 撤销前有 agent 新用上了挪过去的那一份（新链接指过来）：挪回去会让它用不了，整个不撤、说原因
#[test]
fn 撤销前有新链接指向挪过去的那一份_不撤() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex]);
    let plan = h.plan(&h.claude, "claude-code").only.unwrap();
    let moved = h.store.join("foo");
    let bin = Bin::new(&h.t);
    let (_, undo) = run(&plan, &h.hold, true, &bin, &real_rename);
    h.t.link(&h.trae.join("foo"), &moved);
    let back = undo_delete_with(&undo.unwrap(), None, &|p| bin.trash(p));
    assert_eq!(back.entries.len(), 1);
    assert!(matches!(back.entries[0].outcome, Outcome::Failed(_)));
    assert_eq!(entry_kind(&body), EntryKind::Missing, "没挪回");
    assert_eq!(entry_kind(&moved), EntryKind::Dir);
}

/// #562：Trae 原本没有文件夹，挪完才建出来、里面加一条指向挪过去那一份的链接：撤销照样看得到它，不撤
#[test]
fn 挪完才建的文件夹里有新链接指向挪过去的那一份_不撤() {
    let h = Home::new();
    std::fs::remove_dir(&h.trae).unwrap();
    let body = h.original(&h.claude, &[&h.codex]);
    let plan = h.plan(&h.claude, "claude-code").only.unwrap();
    let moved = h.store.join("foo");
    let bin = Bin::new(&h.t);
    let (_, undo) = run(&plan, &h.hold, true, &bin, &real_rename);
    std::fs::create_dir(&h.trae).unwrap();
    h.t.link(&h.trae.join("foo"), &moved);
    let back = undo_delete_with(&undo.unwrap(), None, &|p| bin.trash(p));
    assert_eq!(back.entries.len(), 1);
    assert!(matches!(back.entries[0].outcome, Outcome::Failed(_)));
    assert_eq!(entry_kind(&body), EntryKind::Missing, "没挪回");
    assert_eq!(entry_kind(&moved), EntryKind::Dir);
    assert!(same_real(&h.trae.join("foo"), &moved));
}

/// 原件在 git 仓库里（项目的 Claude Code 目录）：点原件格不看仓库——没人会失去它就直接删；
/// 有人会失去它时确认了照样能挪进项目的通用仓库
#[test]
fn 原件在git仓库里_照删照挪() {
    let h = Home::new();
    let proj = h.t.dir("proj");
    h.t.dir("proj/.git");
    let claude = h.t.dir("proj/.claude/skills");
    let codex_store = proj.join(".agents/skills");
    let body = h.original(&claude, &[]);
    let scope = |id: &str| TargetScope::Project {
        project: proj.clone(),
        harness_id: id.into(),
    };
    let claude_t = target("p::claude-code", &claude, &[&claude], scope("claude-code"));
    let copilot_dir = h.t.dir("proj/.github/skills");
    let copilot_t = target(
        "p::github-copilot",
        &copilot_dir,
        &[&copilot_dir, &claude, &codex_store],
        scope("github-copilot"),
    );
    let sources = vec![source(&claude, &["foo"])];
    let skill = sources[0].skills[0].clone();

    // 只有 Claude Code 读：不确认
    let alone = vec![claude_t.clone()];
    let cell = plan_delete_cell(
        &skill,
        &claude_t,
        &sources,
        &alone,
        &h.home,
        &Copies::default(),
    )
    .unwrap();
    assert!(cell.all.in_git.is_some());
    assert!(!cell.all.needs_confirm(), "点原件格不因仓库拦");
    let bin = Bin::new(&h.t);
    let (r, undo) = run(&cell.all, &h.hold, false, &bin, &real_rename);
    assert!(all_ok(&r), "{r:?}");
    let back = undo_delete_with(&undo.unwrap(), None, &|p| bin.trash(p));
    assert!(all_ok(&back), "{back:?}");

    // GitHub Copilot 也读这个文件夹：只从 Claude Code 删除＝挪进项目的通用仓库，Copilot 照样有
    let both = vec![claude_t.clone(), copilot_t];
    let cell = plan_delete_cell(
        &skill,
        &claude_t,
        &sources,
        &both,
        &h.home,
        &Copies::default(),
    )
    .unwrap();
    assert_eq!(
        cell.reasons.also_read,
        vec!["p::github-copilot".to_string()]
    );
    let plan = cell.only.expect("挪进项目的通用仓库");
    assert_eq!(plan.move_to.as_ref(), Some(&codex_store.join("foo")));
    let (r, _) = run(&plan, &h.hold, true, &bin, &real_rename);
    assert!(all_ok(&r), "{r:?}");
    assert_eq!(entry_kind(&body), EntryKind::Missing);
    assert_eq!(read(&codex_store.join("foo/run.sh")), "echo v1\n");
}

/// 这一格的原件已经不在被点的这一列读的文件夹里：不出计划，说原因
#[test]
fn 不是这一列读的原件_拒绝() {
    let h = Home::new();
    h.original(&h.trae, &[]);
    let sources = h.sources();
    let targets = h.targets();
    let skill = sources
        .iter()
        .flat_map(|s| &s.skills)
        .find(|k| k.name == "foo")
        .unwrap();
    let claude = &targets[0];
    assert!(plan_delete_cell(
        skill,
        claude,
        &sources,
        &targets,
        &h.home,
        &Copies::default()
    )
    .is_err());
}

/// 扫描里原件格的 `delete_asks`（悬停动词带不带 `…`）：与体检同一个口径
#[test]
fn 扫描标出删原件要不要确认() {
    let h = Home::new();
    h.original(&h.claude, &[]);
    h.t.skill("home/.trae/skills/bar");
    let o = crate::skills::scan(
        &h.sources(),
        &h.targets(),
        &crate::subscriptions::Subscriptions::new(),
        &Copies::default(),
    );
    let cell = |skill: &str, target: &str| {
        o.domains[0]
            .rows
            .iter()
            .filter(|r| r.skill == skill)
            .flat_map(|r| &r.cells)
            .find(|c| c.target_id == target && c.state == CellState::Own)
            .cloned()
            .unwrap_or_else(|| panic!("{skill} {target}"))
    };
    assert!(
        cell("foo", "claude-code").delete_asks,
        "Cursor 也读这个文件夹"
    );
    assert!(
        cell("foo", "cursor").delete_asks,
        "Claude Code 也读这个文件夹"
    );
    assert!(!cell("bar", "trae").delete_asks, "只有 Trae 读");
}
/// 带数据目录的执行：副本记录与自动添加规则都在 `store` 里
fn run_store(
    plan: &DeleteSourcePlan,
    hold: Option<&Path>,
    store: &crate::store::Store,
    bin: &Bin,
    rename: &dyn Fn(&Path, &Path) -> io::Result<()>,
) -> (SyncReport, Option<DeleteUndo>) {
    delete_source_holding_by(
        plan,
        hold,
        Some(store),
        true,
        &|p| bin.trash(p),
        &create_link,
        rename,
    )
}

/// 通用仓库开着「以后新出现的自动添加」：规则 baseline 在**挪之前**就记上（挪动期间文件监视触发的自动添加
/// 不会把它补回被点的那一格）；挪动没成就拿掉
#[test]
fn 自动添加的基线在挪之前记上_挪动失败就拿掉() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex]);
    let store = crate::store::Store::new(h.t.dir("data"));
    let mut settings = store.load_settings().unwrap();
    settings.auto_links.push(AutoLink {
        source: h.store.clone(),
        targets: vec!["claude-code".into()],
        target_excluded: Default::default(),
        baseline: Some(Default::default()),
        target_baselines: Default::default(),
        last_auto: Default::default(),
        off: Default::default(),
    });
    store.save_settings(&settings).unwrap();
    let marked = |store: &crate::store::Store| {
        store.load_settings().unwrap().auto_links[0]
            .baseline
            .as_ref()
            .unwrap()
            .contains("foo")
    };
    let plan = h.plan(&h.claude, "claude-code").only.unwrap();
    let bin = Bin::new(&h.t);

    // 挪动失败：基线记过又拿掉，原件不动
    let refuse = |_: &Path, _: &Path| -> io::Result<()> {
        assert!(marked(&store), "挪之前已记进基线");
        Err(io::Error::from(io::ErrorKind::PermissionDenied))
    };
    let (r, undo) = run_store(&plan, Some(&h.hold), &store, &bin, &refuse);
    assert!(undo.is_none());
    assert!(matches!(r.entries[0].outcome, Outcome::Failed(_)), "{r:?}");
    assert!(!marked(&store), "挪动没成就拿掉");
    assert_eq!(entry_kind(&body), EntryKind::Dir);

    // 挪成了：基线留着，撤销拿掉
    let seen = std::cell::Cell::new(false);
    let watch = |a: &Path, b: &Path| {
        seen.set(marked(&store));
        std::fs::rename(a, b)
    };
    let (r, undo) = run_store(&plan, Some(&h.hold), &store, &bin, &watch);
    assert!(all_ok(&r), "{r:?}");
    assert!(seen.get(), "改名那一刻基线已经记上");
    assert!(marked(&store));
    let back = undo_delete_with(&undo.unwrap(), Some(&store), &|p| bin.trash(p));
    assert!(all_ok(&back), "{back:?}");
    assert!(!marked(&store), "撤销一并拿掉");
}

/// 通用仓库里同名处是一条指向原件的链接：挪动先拿掉它、由原件顶替；同卷改名失败、跨卷复制后原件进不了废纸篓，
/// 都把那条链接放回、复制过去的那一份删掉，原件不动
#[test]
fn 挪动失败_顶替掉的链接放回_原件不动() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex, &h.store]);
    let spot = h.store.join("foo");
    let plan = h
        .plan(&h.claude, "claude-code")
        .only
        .expect("能只从 Claude Code 删除");
    assert_eq!(plan.move_to.as_ref(), Some(&spot));

    let bin = Bin::new(&h.t);
    let refuse = |_: &Path, _: &Path| Err(io::Error::from(io::ErrorKind::PermissionDenied));
    let (r, undo) = run(&plan, &h.hold, true, &bin, &refuse);
    assert!(undo.is_none());
    assert!(matches!(r.entries[0].outcome, Outcome::Failed(_)), "{r:?}");
    assert!(
        matches!(entry_kind(&spot), EntryKind::Symlink(_)),
        "链接放回"
    );
    assert!(same_real(&spot, &body));
    assert_eq!(entry_kind(&body), EntryKind::Dir);

    // 跨卷：复制过去了，但原件既进不了暂存（没给暂存处）也进不了废纸篓
    let no_trash = |_: &Path| Err(io::Error::from(io::ErrorKind::PermissionDenied));
    let (r, undo) =
        delete_source_holding_by(&plan, None, None, true, &no_trash, &create_link, &exdev);
    assert!(undo.is_none());
    assert!(matches!(r.entries[0].outcome, Outcome::Failed(_)), "{r:?}");
    assert!(
        matches!(entry_kind(&spot), EntryKind::Symlink(_)),
        "复制的删掉、链接放回"
    );
    assert!(same_real(&spot, &body));
    assert_eq!(read(&body.join("run.sh")), "echo v1\n");
    assert!(same_real(&h.codex.join("foo"), &body), "别处的链接没动");
}

/// 跨卷复制核对不过：临时那一份删掉，`to` 不出现，什么都不留
#[test]
fn 整份复制核对不过_不留东西() {
    let h = Home::new();
    let body = h.original(&h.claude, &[]);
    let to = h.store.join("foo");
    let r = crate::copies::copy_whole_by(&body, &to, &|_, _| Ok(false));
    assert!(r.is_err());
    assert_eq!(entry_kind(&to), EntryKind::Missing);
    assert_eq!(
        std::fs::read_dir(&h.store).unwrap().count(),
        0,
        "临时名也删了"
    );
    assert_eq!(entry_kind(&body), EntryKind::Dir);
}

/// 改指前核对：体检之后那条链接被改过（写着的目标变了）不动、报一条；建新链接失败时把旧的原样放回
#[test]
fn 改指前核对_变了不动_建新失败放回旧的() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex, &h.trae]);
    std::fs::create_dir(body.join("sub")).unwrap();
    let plan = h.plan(&h.claude, "claude-code").only.unwrap();
    // 体检之后 Trae 那条改成指向原件里的子目录
    std::fs::remove_file(h.trae.join("foo")).unwrap();
    h.t.link(&h.trae.join("foo"), &body.join("sub"));
    let bin = Bin::new(&h.t);
    let (r, _) = run(&plan, &h.hold, true, &bin, &real_rename);
    let moved_note = crate::t!("skills.sync.linkMoved");
    assert!(
        r.entries
            .iter()
            .any(|e| e.outcome == Outcome::Failed(moved_note.clone())),
        "{r:?}"
    );
    assert_eq!(
        entry_kind(&h.trae.join("foo")),
        EntryKind::Symlink(body.join("sub")),
        "被改过的不动"
    );
    assert!(same_real(&h.codex.join("foo"), &h.store.join("foo")));

    // 建新链接失败：旧的那条原样放回
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex, &h.trae]);
    let plan = h.plan(&h.claude, "claude-code").only.unwrap();
    let trae_link = h.trae.join("foo");
    let fail_trae = |to: &Path, at: &Path, style: LinkStyle| {
        if at == trae_link {
            Err(io::Error::from(io::ErrorKind::PermissionDenied))
        } else {
            create_link(to, at, style)
        }
    };
    let bin = Bin::new(&h.t);
    let (r, _) = delete_source_holding_by(
        &plan,
        Some(&h.hold),
        None,
        true,
        &|p| bin.trash(p),
        &fail_trae,
        &real_rename,
    );
    assert!(
        r.entries
            .iter()
            .any(|e| matches!(e.outcome, Outcome::Failed(_))),
        "{r:?}"
    );
    assert_eq!(
        entry_kind(&trae_link),
        EntryKind::Symlink(body.clone()),
        "旧的放回"
    );
    assert!(same_real(&h.codex.join("foo"), &h.store.join("foo")));
}

/// 指进原件子目录的链接改指到挪去那一份里的同一处
#[test]
fn 指进子目录的链接改指到挪去那一份的同一处() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex]);
    std::fs::create_dir(body.join("sub")).unwrap();
    h.t.link(&h.trae.join("foo"), &body.join("sub"));
    let plan = h.plan(&h.claude, "claude-code").only.unwrap();
    let bin = Bin::new(&h.t);
    let (r, _) = run(&plan, &h.hold, true, &bin, &real_rename);
    assert!(all_ok(&r), "{r:?}");
    assert!(same_real(&h.trae.join("foo"), &h.store.join("foo/sub")));
    assert!(same_real(&h.codex.join("foo"), &h.store.join("foo")));
}

/// 撤销挪动前有新放的副本对应挪过去的那一份：挪回去会让它用不了，不撤
#[test]
fn 撤销前有新副本对应挪过去的那一份_不撤() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.codex]);
    let store = crate::store::Store::new(h.t.dir("data"));
    let plan = h.plan(&h.claude, "claude-code").only.unwrap();
    let bin = Bin::new(&h.t);
    let (r, undo) = run_store(&plan, Some(&h.hold), &store, &bin, &real_rename);
    assert!(all_ok(&r), "{r:?}");
    let copy = h.t.skill("home/.trae/skills/foo");
    store
        .save_copies(&[crate::copies::CopyRecord {
            path: copy,
            source: h.store.join("foo"),
            target: h.trae.clone(),
            source_sha: String::new(),
            copy_sha: String::new(),
            placed_at: 0,
        }])
        .unwrap();
    let back = undo_delete_with(&undo.unwrap(), Some(&store), &|p| bin.trash(p));
    assert_eq!(back.entries.len(), 1);
    assert!(matches!(back.entries[0].outcome, Outcome::Failed(_)));
    assert_eq!(entry_kind(&body), EntryKind::Missing, "没挪回");
}

/// 别处有同名原件（#481 拍板 A）：内容一样不用问；内容不一样要问，说谁会改用那一份（含原处补链接的被点 agent），
/// 扫描端悬停动词同口径
#[test]
fn 别处有同名_内容不同要问_扫描同口径() {
    let h = Home::new();
    let body = h.original(&h.claude, &[&h.trae]);
    let other = h.t.skill("home/.agents/skills/foo");
    std::fs::copy(body.join("run.sh"), other.join("run.sh")).unwrap();
    let scan = |h: &Home| {
        crate::skills::scan(
            &h.sources(),
            &h.targets(),
            &crate::subscriptions::Subscriptions::new(),
            &Copies::default(),
        )
    };
    let asks = |o: &Overview| {
        o.domains[0]
            .rows
            .iter()
            .filter(|r| r.skill == "foo")
            .flat_map(|r| &r.cells)
            .find(|c| c.target_id == "claude-code" && c.state == CellState::Own)
            .unwrap()
            .delete_asks
    };
    let cell = h.plan(&h.claude, "claude-code");
    assert!(!cell.reasons.asks(), "{:?}", cell.reasons);
    assert!(!asks(&scan(&h)));

    std::fs::write(other.join("run.sh"), "echo v2\n").unwrap();
    let cell = h.plan(&h.claude, "claude-code");
    let switch = cell.reasons.switch.clone().expect("内容不同要问");
    assert!(switch.to_store);
    assert_eq!(switch.to, other);
    assert!(
        switch.agents.contains(&"claude-code".to_string()),
        "{switch:?}"
    );
    assert!(switch.agents.contains(&"trae".to_string()), "{switch:?}");
    assert!(!cell.reasons.loses());
    assert!(cell.reasons.only.is_none());
    assert!(cell.all.needs_confirm());
    assert!(asks(&scan(&h)));
}
