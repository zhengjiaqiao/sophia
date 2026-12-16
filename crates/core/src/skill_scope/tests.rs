//! 修改生效范围（#498）：在临时目录里搭真实文件树——用户级的 Claude Code、Codex、Cursor、Trae、Kimi 桌面版与
//! 通用仓库 `~/.agents/skills`，已安装没显示的 Gemini CLI；项目里的 `.claude/skills`、`.agents/skills`（Codex 自己的）、
//! `.cursor/skills`、`.gemini/skills`，Trae 的文件夹不建。各列读哪些文件夹照 `harnesses.json`。git 用真的仓库
//! （隔开本机配置）；没有 git 的机器上跳过要 git 的几个
use super::*;
use crate::fs::create_link;
use crate::market::InstallRecord;
use crate::skills::{project_key, scan_with};
use crate::subscriptions::adopt;
use crate::test_support::TempTree;
use std::cell::RefCell;
use std::process::Command;

// ===== git（隔开本机配置）=====

fn git(dir: &Path, args: &[&str]) -> Option<std::process::Output> {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@example.test")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@example.test");
    for var in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
    ] {
        cmd.env_remove(var);
    }
    cmd.output().ok()
}

fn git_ok(dir: &Path, args: &[&str]) -> bool {
    git(dir, args).is_some_and(|o| o.status.success())
}

fn has_git() -> bool {
    Command::new("git").arg("--version").output().is_ok()
}

/// 同 `keyhint::probe`，只是隔开本机配置（全局忽略规则不影响结果）
fn facts(file: &Path) -> GitFacts {
    crate::keyhint::probe_isolated(file)
}

fn commit_all(dir: &Path) {
    assert!(git_ok(dir, &["add", "-A"]));
    assert!(git_ok(dir, &["commit", "-q", "-m", "c"]));
}

// ===== 文件树 =====

fn skill(dir: &Path, name: &str, body: &str) -> PathBuf {
    let p = dir.join(name);
    std::fs::create_dir_all(&p).unwrap();
    std::fs::write(
        p.join("SKILL.md"),
        format!("---\nname: {name}\n---\n{body}\n"),
    )
    .unwrap();
    p
}

fn link(at: &Path, to: &Path) {
    std::fs::create_dir_all(at.parent().unwrap()).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, at).unwrap();
}

fn kind(p: &Path) -> EntryKind {
    entry_kind(p)
}

fn is_link_to(p: &Path, to: &Path) -> bool {
    matches!(entry_kind(p), EntryKind::Symlink(_)) && same_real(p, to)
}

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

/// 一个项目：Claude Code、Codex（自己的就是通用仓库）、Cursor、Trae（文件夹不建），没显示的 Gemini CLI
struct Proj {
    root: PathBuf,
    claude: PathBuf,
    store: PathBuf,
    cursor: PathBuf,
    gemini: PathBuf,
    trae: PathBuf,
}

impl Proj {
    fn key(&self) -> String {
        project_key(&self.root)
    }

    fn id(&self, h: &str) -> String {
        format!("project:{}::{h}", self.root.display())
    }

    fn scope(&self, h: &str) -> TargetScope {
        TargetScope::Project {
            project: self.root.clone(),
            harness_id: h.into(),
        }
    }

    fn shown(&self) -> Vec<Target> {
        let (cl, st, cu) = (&self.claude, &self.store, &self.cursor);
        vec![
            target(
                &self.id("claude-code"),
                cl,
                &[cl],
                self.scope("claude-code"),
            ),
            target(&self.id("codex"), st, &[st], self.scope("codex")),
            target(&self.id("cursor"), cu, &[st, cu, cl], self.scope("cursor")),
            target(
                &self.id("trae"),
                &self.trae,
                &[&self.trae],
                self.scope("trae"),
            ),
        ]
    }

    fn hidden(&self) -> Target {
        let g = &self.gemini;
        target(
            &self.id("gemini-cli"),
            g,
            &[&self.store, g],
            self.scope("gemini-cli"),
        )
    }
}

/// 不碰系统废纸篓：移进来的挪到 `bin/<序号>`，记下从哪来的
struct Bin {
    dir: PathBuf,
    from: RefCell<Vec<PathBuf>>,
}

impl Bin {
    fn trash(&self, path: &Path) -> io::Result<()> {
        self.from.borrow_mut().push(path.to_path_buf());
        let n = self.from.borrow().len();
        std::fs::rename(path, self.dir.join(n.to_string()))
    }
}

struct Lab {
    t: TempTree,
    home: PathBuf,
    claude: PathBuf,
    codex: PathBuf,
    cursor: PathBuf,
    trae: PathBuf,
    kimi: PathBuf,
    gemini: PathBuf,
    store: PathBuf,
    projects: Vec<Proj>,
    externals: Vec<PathBuf>,
    /// 应用包里的文件夹，作 WorkBuddy 自己的 skill 文件夹（它读应用里的）
    app: Option<PathBuf>,
    data: Store,
    hold: PathBuf,
    bin: Bin,
}

fn ok_rename(from: &Path, to: &Path) -> io::Result<()> {
    std::fs::rename(from, to)
}

fn exdev(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::Error::from_raw_os_error(18))
}

impl Lab {
    fn new() -> Self {
        let t = TempTree::new();
        Lab {
            home: t.dir("home"),
            claude: t.dir("home/.claude/skills"),
            codex: t.dir("home/.codex/skills"),
            cursor: t.dir("home/.cursor/skills"),
            trae: t.dir("home/.trae/skills"),
            kimi: t.dir("home/.kimi/skills"),
            gemini: t.dir("home/.gemini/skills"),
            store: t.dir("home/.agents/skills"),
            projects: Vec::new(),
            externals: Vec::new(),
            app: None,
            data: Store::new(t.dir("app/Sophia")),
            hold: t.dir("app/held"),
            bin: Bin {
                dir: t.dir("bin"),
                from: RefCell::default(),
            },
            t,
        }
    }

    /// 加一个项目，`git` 时 `git init`（没有 git 返回 None）
    fn project(&mut self, name: &str, with_git: bool) -> Option<usize> {
        let root = self.t.dir(&format!("work/{name}"));
        if with_git && !git_ok(&root, &["init", "-q"]) {
            return None;
        }
        self.projects.push(Proj {
            claude: self.t.dir(&format!("work/{name}/.claude/skills")),
            store: self.t.dir(&format!("work/{name}/.agents/skills")),
            cursor: self.t.dir(&format!("work/{name}/.cursor/skills")),
            gemini: self.t.dir(&format!("work/{name}/.gemini/skills")),
            trae: root.join(".trae/skills"),
            root,
        });
        Some(self.projects.len() - 1)
    }

    fn p(&self, i: usize) -> &Proj {
        &self.projects[i]
    }

    fn targets(&self) -> Vec<Target> {
        let (st, cl, cx, cu) = (&self.store, &self.claude, &self.codex, &self.cursor);
        let mut out = vec![
            target("claude-code", cl, &[cl], user("claude-code")),
            target("codex", cx, &[st, cx], user("codex")),
            target("cursor", cu, &[st, cu, cl, cx], user("cursor")),
            target("trae", &self.trae, &[&self.trae], user("trae")),
            target(
                "kimi-desktop",
                &self.kimi,
                &[&self.kimi],
                user("kimi-desktop"),
            ),
        ];
        if let Some(app) = &self.app {
            out.push(target("workbuddy", app, &[app], user("workbuddy")));
        }
        for p in &self.projects {
            out.extend(p.shown());
        }
        out
    }

    fn hidden(&self) -> Vec<Target> {
        let g = &self.gemini;
        let mut out = vec![target(
            "gemini-cli",
            g,
            &[&self.store, g],
            user("gemini-cli"),
        )];
        out.extend(self.projects.iter().map(Proj::hidden));
        out
    }

    fn source(dir: &Path, kind: SourceKind, copies: &Copies) -> Option<Source> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                entry_kind(p) == EntryKind::Dir
                    && p.join("SKILL.md").is_file()
                    && copies.at(p).is_none()
            })
            .filter_map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
            .collect();
        names.sort();
        (!names.is_empty()).then(|| Source {
            id: dir.to_string_lossy().into_owned(),
            path: dir.to_path_buf(),
            label: dir.to_string_lossy().into_owned(),
            kind,
            skills: names
                .into_iter()
                .map(|name| Skill {
                    path: dir.join(&name),
                    name,
                    description: None,
                })
                .collect(),
        })
    }

    fn sources(&self, copies: &Copies) -> Vec<Source> {
        let mut dirs: Vec<(PathBuf, SourceKind)> =
            vec![(self.store.clone(), SourceKind::Universal)];
        for (h, d) in [
            ("claude-code", &self.claude),
            ("codex", &self.codex),
            ("cursor", &self.cursor),
            ("trae", &self.trae),
            ("kimi-desktop", &self.kimi),
            ("gemini-cli", &self.gemini),
        ] {
            dirs.push((
                d.clone(),
                SourceKind::HarnessGlobal {
                    harness_id: h.into(),
                },
            ));
        }
        for p in &self.projects {
            for d in [&p.store, &p.claude, &p.cursor, &p.gemini] {
                dirs.push((
                    d.clone(),
                    SourceKind::ProjectStore {
                        project: p.root.clone(),
                    },
                ));
            }
        }
        for e in self.externals.iter().chain(&self.app) {
            dirs.push((e.clone(), SourceKind::External));
        }
        dirs.into_iter()
            .filter_map(|(d, k)| Self::source(&d, k, copies))
            .collect()
    }

    fn plan(&self, req: &ScopeRequest) -> Result<ScopePlan, String> {
        self.plan_git(req, &facts)
    }

    /// 同 `plan`，暂存处换成给的（模拟它在别的卷上）
    fn plan_hold(&self, req: &ScopeRequest, hold: &Path) -> Result<ScopePlan, String> {
        self.plan_with(req, &facts, hold)
    }

    /// 同 `plan`，问 git 换成给的（模拟问不到 git）
    fn plan_git(
        &self,
        req: &ScopeRequest,
        git: &dyn Fn(&Path) -> GitFacts,
    ) -> Result<ScopePlan, String> {
        self.plan_with(req, git, &self.hold)
    }

    fn plan_with(
        &self,
        req: &ScopeRequest,
        git: &dyn Fn(&Path) -> GitFacts,
        hold: &Path,
    ) -> Result<ScopePlan, String> {
        let copies = Copies::load(&self.data).unwrap();
        let settings = self.data.load_settings().unwrap();
        let sources = self.sources(&copies);
        let targets = self.targets();
        let hidden = self.hidden();
        plan(
            req,
            &ScopeInputs {
                sources: &sources,
                targets: &targets,
                hidden: &hidden,
                subs: &settings.subscriptions,
                copies: &copies,
                home: &self.home,
                git,
                hold,
            },
        )
    }

    fn run(&self, plan: &ScopePlan) -> Result<ScopeOutcome, String> {
        self.run_with(plan, &create_link, &ok_rename)
    }

    fn run_with(
        &self,
        plan: &ScopePlan,
        link: &dyn Fn(&Path, &Path, LinkStyle) -> io::Result<()>,
        rename: &dyn Fn(&Path, &Path) -> io::Result<()>,
    ) -> Result<ScopeOutcome, String> {
        execute_by(
            plan,
            &self.data,
            &self.hold,
            &Ops {
                git: &facts,
                trash: &|p| self.bin.trash(p),
                link,
                rename,
            },
        )
    }

    fn undo(&self, u: &ScopeUndo) -> SyncReport {
        undo_by(u, &self.data, &|p| self.bin.trash(p))
    }
}

/// 移过去的选择：`dest` 为空＝还没选目标
fn req(source: &Path, skill: &str, from: &str, dest: &str) -> ScopeRequest {
    ScopeRequest {
        source_id: source.to_string_lossy().into_owned(),
        skill: skill.into(),
        from: from.into(),
        dest: (!dest.is_empty()).then(|| dest.to_string()),
        cleanup: None,
    }
}

/// 计划里目标范围的那一份
fn dest(plan: &ScopePlan) -> &DestPlan {
    plan.view.dest.as_ref().expect("选了目标")
}

/// 扫描后这个范围里的行：先按现有规则认领（此刻有软链接指过来的存放位置算订阅），不另记单 skill 订阅
fn rows_in(lab: &Lab, key: &str) -> Vec<String> {
    let copies = Copies::load(&lab.data).unwrap();
    let sources = lab.sources(&copies);
    let targets = lab.targets();
    let mut subs = lab.data.load_settings().unwrap().subscriptions;
    adopt(&mut subs, &sources, &targets, &[], &copies);
    let ov = scan_with(&sources, &targets, &lab.hidden(), &subs, &copies);
    ov.domains
        .iter()
        .find(|d| d.key == key)
        .map(|d| d.rows.iter().map(|r| r.skill.clone()).collect())
        .unwrap_or_default()
}

fn all_ok(r: &SyncReport) -> bool {
    !has_failure(&r.entries)
}

fn done(o: Result<ScopeOutcome, String>) -> ScopeUndo {
    let o = o.expect("闸门放行");
    assert!(!o.rolled_back, "{:?}", o.report);
    assert!(all_ok(&o.report), "{:?}", o.report);
    o.undo.expect("给撤销")
}

/// 用户级 Claude Code 文件夹里的原件 pdf：Codex、Trae、Kimi 桌面版各有一条指向它的软链接，Cursor 也读 Claude Code 的文件夹；
/// 项目 Q 的 Claude Code 文件夹里也有一条指向它的
struct PdfCase {
    lab: Lab,
    p: usize,
    q: usize,
    pdf: PathBuf,
}

fn pdf_case(p_git: bool) -> Option<PdfCase> {
    let mut lab = Lab::new();
    let pdf = skill(&lab.claude, "pdf", "v1");
    link(&lab.codex.join("pdf"), &pdf);
    link(&lab.trae.join("pdf"), &pdf);
    link(&lab.kimi.join("pdf"), &pdf);
    let p = lab.project("weibo", p_git)?;
    let q = lab.project("notes", false)?;
    link(&lab.p(q).claude.join("pdf"), &pdf);
    Some(PdfCase { lab, p, q, pdf })
}

// ===== 移过去：用户级 → 项目（原件在 Claude Code 自己的文件夹里）=====

/// 原件一律落进目标的通用仓库（产品负责人 2026-10-12）：用户级 Claude Code 文件夹里的 pdf 移到 git 项目 →
/// `<项目>/.agents/skills/pdf`，Codex、Cursor、Gemini CLI 读它；Claude Code 不读通用仓库，在项目的 `.claude/skills`
/// 建相对软链接（`../../.agents/skills/pdf`），原件与软链接都会随仓库提交、不记 exclude。用户级的软链接撤掉，
/// Q 里的改指过去（扫描时按现有规则订阅那个存放位置）；名单含没显示的 Gemini CLI；撤销一切放回
#[test]
fn move_user_to_git_project_lands_in_its_store_and_links_claude() {
    if !has_git() {
        return;
    }
    let Some(c) = pdf_case(true) else {
        return;
    };
    let (lab, p, q) = (&c.lab, c.lab.p(c.p), c.lab.p(c.q));
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let v = &plan.view;
    assert!(v.managed);
    assert_eq!(v.blocked, None);
    let d = dest(&plan);
    assert_eq!(d.method, ScopeMethod::MoveOriginal);
    let landing = p.store.join("pdf");
    let claude_link = p.claude.join("pdf");
    assert_eq!(d.landing.as_deref(), Some(landing.as_path()));
    assert_eq!(d.points_to.as_deref(), Some(landing.as_path()));
    assert_eq!(d.links, vec![claude_link.clone()]);
    // Trae 在项目里有这一列但没有文件夹；Kimi 桌面版不读项目
    assert_eq!(d.no_folder, vec![p.id("trae")]);
    assert_eq!(d.no_level, vec!["kimi-desktop".to_string()]);
    assert_eq!(d.conflict, Conflict::None);
    // 原件与仓库里的相对软链接都会随仓库提交；不记 exclude
    assert_eq!(d.repo.as_deref(), Some(p.root.as_path()));
    assert!(d.commits);
    assert!(d.exclude.is_empty());
    assert!(!d.nobody);
    assert!(v.gained.contains(&p.id("gemini-cli")));
    for id in ["claude-code", "codex", "cursor", "trae", "kimi-desktop"] {
        assert!(v.lost.contains(&id.to_string()), "{id}");
    }
    // 按 agent 合起来：Claude Code、Cursor 从用户级挪到这个项目；Kimi 桌面版哪里都不能用了；Gemini CLI 开始能用
    let reach = |k: &str| v.agents.iter().find(|a| a.key == k).unwrap().clone();
    for k in ["claude-code", "cursor"] {
        let a = reach(k);
        assert!(a.before.contains(&"global".to_string()), "{k}");
        assert!(
            a.after.contains(&p.key()) && !a.after.contains(&"global".to_string()),
            "{k}"
        );
    }
    assert!(reach("kimi-desktop").after.is_empty());
    assert_eq!(reach("gemini-cli").before, Vec::<String>::new());
    assert_eq!(reach("gemini-cli").after, vec![p.key()]);
    // 只读：什么都没动
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    assert_eq!(kind(&landing), EntryKind::Missing);

    let undo = done(lab.run(&plan));
    assert_eq!(kind(&landing), EntryKind::Dir);
    assert_eq!(kind(&c.pdf), EntryKind::Missing);
    for dir in [&lab.codex, &lab.trae, &lab.kimi] {
        assert_eq!(kind(&dir.join("pdf")), EntryKind::Missing);
    }
    // 仓库里的软链接用相对路径，指向新原件
    let raw = std::fs::read_link(&claude_link).unwrap();
    assert_eq!(raw, PathBuf::from("../../.agents/skills/pdf"));
    assert!(is_link_to(&claude_link, &landing));
    // git 真的会提交它们（没被忽略）
    assert!(!facts(&claude_link).ignored);
    assert!(!facts(&landing.join("SKILL.md")).ignored);
    // 别的范围里的改指过去；不记订阅，扫描时按现有规则认领（notes 里有了指向 weibo 的 .agents/skills 的软链接）
    assert!(is_link_to(&q.claude.join("pdf"), &landing));
    assert!(lab.data.load_settings().unwrap().subscriptions.is_empty());
    assert!(rows_in(lab, &q.key()).contains(&"pdf".to_string()));
    assert!(rows_in(lab, &p.key()).contains(&"pdf".to_string()));

    let back = lab.undo(&undo);
    assert!(all_ok(&back), "{back:?}");
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    assert_eq!(kind(&landing), EntryKind::Missing);
    assert_eq!(kind(&claude_link), EntryKind::Missing);
    for dir in [&lab.codex, &lab.trae, &lab.kimi, &q.claude] {
        assert!(is_link_to(&dir.join("pdf"), &c.pdf), "{dir:?}");
    }
}

/// 项目里 Claude Code 没有文件夹：它列进 `no_folder`，原件落进项目的通用仓库，读它的 Codex、Cursor、Gemini CLI 都读得到、
/// 不另建软链接；Claude Code 只剩别的范围里改指过去的那条还读得到
#[test]
fn without_a_claude_folder_the_original_lands_in_the_store() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    std::fs::remove_dir(&p.claude).unwrap();
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert_eq!(d.landing, Some(p.store.join("pdf")));
    assert!(d.links.is_empty());
    assert_eq!(d.no_folder, vec![p.id("claude-code"), p.id("trae")]);
    assert!(!d.nobody);
    let claude = plan
        .view
        .agents
        .iter()
        .find(|a| a.key == "claude-code")
        .unwrap();
    // Claude Code 只剩 notes 里那条改指过去的软链接还读得到
    assert_eq!(claude.after, vec![c.lab.p(c.q).key()]);
    for id in ["codex", "cursor", "gemini-cli"] {
        let a = plan.view.agents.iter().find(|a| a.key == id).unwrap();
        assert!(a.after.contains(&p.key()), "{id}");
    }
    done(lab.run(&plan));
    assert_eq!(kind(&p.store.join("pdf")), EntryKind::Dir);
    assert_eq!(kind(&p.claude), EntryKind::Missing);
}

/// 项目 → 项目：原件（在来源项目的 `.claude/skills` 里）落进目标项目（git 仓库）的通用仓库，目标的 `.claude/skills`
/// 建相对软链接，「会随仓库提交」
#[test]
fn move_project_to_project_commits_with_the_target_repo() {
    if !has_git() {
        return;
    }
    let mut lab = Lab::new();
    let a = lab.project("cardbox", false).unwrap();
    let b = lab.project("site", true).unwrap();
    let y = skill(&lab.p(a).claude, "y", "v1");
    let r = req(&lab.p(a).claude, "y", &lab.p(a).key(), &lab.p(b).key());
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert_eq!(d.landing, Some(lab.p(b).store.join("y")));
    assert_eq!(d.links, vec![lab.p(b).claude.join("y")]);
    assert_eq!(d.repo.as_deref(), Some(lab.p(b).root.as_path()));
    assert!(d.commits);
    // 落点在仓库里：不记 exclude
    assert!(d.exclude.is_empty());
    assert_eq!(plan.view.leaves_repo, None);
    done(lab.run(&plan));
    assert_eq!(kind(&lab.p(b).store.join("y")), EntryKind::Dir);
    assert_eq!(
        std::fs::read_link(lab.p(b).claude.join("y")).unwrap(),
        PathBuf::from("../../.agents/skills/y")
    );
    assert_eq!(kind(&y), EntryKind::Missing);
}

// ===== 项目 → 用户级 =====

/// 原件在项目的通用仓库（已提交）：落进用户级通用仓库，Claude Code 补一条软链接；「将从仓库里删除」；安装记录跟着挪；
/// 别的项目里同名的三种（清单）：内容相同没跟踪的默认勾上、删掉（指向它的软链接改指到用户级），
/// 内容相同已跟踪的、内容不同的默认不勾、留着。撤销全部放回
#[test]
fn move_project_to_user_follows_installs_and_cleans_up_same_names_elsewhere() {
    if !has_git() {
        return;
    }
    let mut lab = Lab::new();
    let Some(p) = lab.project("cardbox", true) else {
        return;
    };
    let x = skill(&lab.p(p).store, "x", "same");
    link(
        &lab.p(p).claude.join("x"),
        Path::new("../../.agents/skills/x"),
    );
    commit_all(&lab.p(p).root);
    let r1 = lab.project("blog", false).unwrap();
    let r1x = skill(&lab.p(r1).store, "x", "same");
    link(
        &lab.p(r1).claude.join("x"),
        Path::new("../../.agents/skills/x"),
    );
    let r2 = lab.project("weibo", true).unwrap();
    let r2x = skill(&lab.p(r2).store, "x", "same");
    commit_all(&lab.p(r2).root);
    let r3 = lab.project("site", false).unwrap();
    let r3x = skill(&lab.p(r3).claude, "x", "different");
    let installed = InstallRecord {
        name: "x".into(),
        location: lab.p(p).key(),
        repo: "o/r".into(),
        branch: "main".into(),
        path: "x".into(),
        tree_sha: "t".into(),
        content_sha: None,
        commit_sha: "c".into(),
        installed_at: 1,
    };
    lab.data
        .save_installs(std::slice::from_ref(&installed))
        .unwrap();

    let r = req(&lab.p(p).store, "x", &lab.p(p).key(), "global");
    let plan = lab.plan(&r).unwrap();
    let v = &plan.view;
    let d = dest(&plan);
    let landing = lab.store.join("x");
    assert_eq!(d.landing.as_deref(), Some(landing.as_path()));
    assert_eq!(d.links, vec![lab.claude.join("x")]);
    assert_eq!(v.leaves_repo.as_deref(), Some(lab.p(p).root.as_path()));
    let fate = |path: &Path| v.same_names.iter().find(|s| s.path == path).unwrap().fate;
    assert_eq!(fate(&r1x), SameNameFate::Same);
    assert_eq!(fate(&r2x), SameNameFate::InGit);
    assert_eq!(fate(&r3x), SameNameFate::Different);
    assert_eq!(v.same_names.len(), 3);
    // 默认只勾内容相同、不在 git 里的
    let checked: Vec<&Path> = v
        .same_names
        .iter()
        .filter(|s| s.checked)
        .map(|s| s.path.as_path())
        .collect();
    assert_eq!(checked, vec![r1x.as_path()]);
    assert!(v.same_names.iter().all(|s| s.modified.is_some()));

    // 取消勾：只是不删，其余照旧
    let mut keep = r.clone();
    keep.cleanup = Some(Vec::new());
    let kept = lab.plan(&keep).unwrap();
    assert!(kept.view.same_names.iter().all(|s| !s.checked));
    assert!(kept.cleanup.is_empty());

    let undo = done(lab.run(&plan));
    assert_eq!(kind(&landing), EntryKind::Dir);
    assert_eq!(kind(&x), EntryKind::Missing);
    assert_eq!(kind(&lab.p(p).claude.join("x")), EntryKind::Missing);
    assert!(is_link_to(&lab.claude.join("x"), &landing));
    assert_eq!(kind(&r1x), EntryKind::Missing);
    assert!(is_link_to(&lab.p(r1).claude.join("x"), &landing));
    assert_eq!(kind(&r2x), EntryKind::Dir);
    assert_eq!(kind(&r3x), EntryKind::Dir);
    assert!(rows_in(&lab, &lab.p(r1).key()).contains(&"x".to_string()));
    let moved = lab.data.load_installs().unwrap();
    assert_eq!(moved.len(), 1);
    assert_eq!(moved[0].location, "global");

    let back = lab.undo(&undo);
    assert!(all_ok(&back), "{back:?}");
    assert_eq!(kind(&x), EntryKind::Dir);
    assert_eq!(kind(&landing), EntryKind::Missing);
    assert_eq!(kind(&lab.claude.join("x")), EntryKind::Missing);
    // 撤掉的那条按原样建回（相对的仍是相对的）
    assert_eq!(
        std::fs::read_link(lab.p(p).claude.join("x")).unwrap(),
        PathBuf::from("../../.agents/skills/x")
    );
    assert_eq!(kind(&r1x), EntryKind::Dir);
    assert!(is_link_to(&lab.p(r1).claude.join("x"), &r1x));
    assert_eq!(lab.data.load_installs().unwrap(), vec![installed]);
}

/// 项目 `.claude/skills` 里的原件移到用户级：落进 `~/.agents/skills`（不进 `~/.claude/skills`），Claude Code 在
/// `~/.claude/skills` 建绝对路径的软链接，Codex、Cursor、Gemini CLI 读通用仓库；项目里读 `.claude/skills` 的 Cursor
/// 的那份随之撤掉。撤销复原
#[test]
fn move_claude_folder_original_to_user_lands_in_the_user_store() {
    let mut lab = Lab::new();
    let a = lab.project("cardbox", false).unwrap();
    let x = skill(&lab.p(a).claude, "x", "v1");
    let r = req(&lab.p(a).claude, "x", &lab.p(a).key(), "global");
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert_eq!(d.method, ScopeMethod::MoveOriginal);
    let landing = lab.store.join("x");
    assert_eq!(d.landing.as_deref(), Some(landing.as_path()));
    assert_eq!(d.links, vec![lab.claude.join("x")]);
    assert!(d.no_folder.is_empty() && d.no_level.is_empty());
    let reach = |k: &str| {
        plan.view
            .agents
            .iter()
            .find(|a| a.key == k)
            .unwrap()
            .clone()
    };
    for k in ["claude-code", "cursor"] {
        assert_eq!(reach(k).before, vec![lab.p(a).key()], "{k}");
        assert_eq!(reach(k).after, vec!["global".to_string()], "{k}");
    }
    for k in ["codex", "gemini-cli"] {
        assert!(reach(k).after.contains(&"global".to_string()), "{k}");
    }

    let undo = done(lab.run(&plan));
    assert_eq!(kind(&landing), EntryKind::Dir);
    assert_eq!(kind(&x), EntryKind::Missing);
    // 用户级：绝对路径
    assert_eq!(std::fs::read_link(lab.claude.join("x")).unwrap(), landing);
    assert!(rows_in(&lab, "global").contains(&"x".to_string()));

    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(kind(&x), EntryKind::Dir);
    assert_eq!(kind(&landing), EntryKind::Missing);
    assert_eq!(kind(&lab.claude.join("x")), EntryKind::Missing);
}

/// 同名清单的一套：内容相同没跟踪的（blog）、在 git 仓库里的（weibo，已提交）、内容不同的（site，Claude Code 有一条指向它的软链接）
struct SameCase {
    lab: Lab,
    from: usize,
    same: PathBuf,
    tracked: PathBuf,
    different: PathBuf,
    site: usize,
}

fn same_case() -> Option<SameCase> {
    if !has_git() {
        return None;
    }
    let mut lab = Lab::new();
    let from = lab.project("cardbox", false)?;
    skill(&lab.p(from).claude, "x", "same");
    let blog = lab.project("blog", false)?;
    let same = skill(&lab.p(blog).store, "x", "same");
    let weibo = lab.project("weibo", true)?;
    let tracked = skill(&lab.p(weibo).store, "x", "same");
    commit_all(&lab.p(weibo).root);
    let site = lab.project("site", false)?;
    let different = skill(&lab.p(site).store, "x", "different");
    link(
        &lab.p(site).claude.join("x"),
        Path::new("../../.agents/skills/x"),
    );
    Some(SameCase {
        lab,
        from,
        same,
        tracked,
        different,
        site,
    })
}

/// 项目 → 用户级的同名清单：勾上内容不同的与在 git 仓库里的（合并行取消勾）→ 只删勾上的两份（进暂存），
/// 指向内容不同那份的软链接改指到新的用户级原件；没勾的留着。撤销全部复原
#[test]
fn checklist_deletes_what_is_checked_and_undo_restores() {
    let Some(c) = same_case() else {
        return;
    };
    let lab = &c.lab;
    let mut r = req(&lab.p(c.from).claude, "x", &lab.p(c.from).key(), "global");
    r.cleanup = Some(vec![c.different.clone(), c.tracked.clone()]);
    let plan = lab.plan(&r).unwrap();
    let fates: Vec<(SameNameFate, bool)> = [&c.same, &c.tracked, &c.different]
        .iter()
        .map(|p| {
            let s = plan.view.same_names.iter().find(|s| s.path == **p).unwrap();
            (s.fate, s.checked)
        })
        .collect();
    assert_eq!(
        fates,
        vec![
            (SameNameFate::Same, false),
            (SameNameFate::InGit, true),
            (SameNameFate::Different, true),
        ]
    );
    assert_eq!(plan.cleanup.len(), 2);
    assert_eq!(plan.view.blocked, None);

    let landing = lab.store.join("x");
    let undo = done(lab.run(&plan));
    assert_eq!(kind(&c.different), EntryKind::Missing);
    assert_eq!(kind(&c.tracked), EntryKind::Missing);
    assert_eq!(kind(&c.same), EntryKind::Dir);
    assert!(is_link_to(&lab.p(c.site).claude.join("x"), &landing));

    assert!(all_ok(&lab.undo(&undo)));
    assert!(std::fs::read_to_string(c.different.join("SKILL.md"))
        .unwrap()
        .contains("different"));
    assert_eq!(kind(&c.tracked), EntryKind::Dir);
    assert_eq!(
        std::fs::read_link(lab.p(c.site).claude.join("x")).unwrap(),
        PathBuf::from("../../.agents/skills/x")
    );
    assert_eq!(kind(&landing), EntryKind::Missing);
    assert_eq!(kind(&lab.p(c.from).claude.join("x")), EntryKind::Dir);
}

/// 闸门复核清单里勾上的每一份：计划之后内容变了、计划时没跟踪之后提交进 git 了，都拒绝，什么都不动
#[test]
fn checklist_gate_refuses_changed_content_or_git_state() {
    let Some(c) = same_case() else {
        return;
    };
    let lab = &c.lab;
    let mut r = req(&lab.p(c.from).claude, "x", &lab.p(c.from).key(), "global");
    r.cleanup = Some(vec![c.different.clone()]);
    let plan = lab.plan(&r).unwrap();
    std::fs::write(c.different.join("SKILL.md"), "edited after the plan").unwrap();
    assert_eq!(lab.run(&plan).unwrap_err(), crate::t!("skills.scope.stale"));
    assert_eq!(kind(&lab.p(c.from).claude.join("x")), EntryKind::Dir);
    assert_eq!(kind(&c.different), EntryKind::Dir);

    // 计划时不在 git 里、之后进了 git（这里：所在项目之后 git init 并提交）
    let plan = lab.plan(&r).unwrap();
    let root = &lab.p(c.site).root;
    assert!(git_ok(root, &["init", "-q"]));
    commit_all(root);
    assert_eq!(lab.run(&plan).unwrap_err(), crate::t!("skills.scope.stale"));
    assert_eq!(kind(&c.different), EntryKind::Dir);
}

/// 去处列表：用户级在前、这一行所在的范围不列；会替换掉的内容不同的同名（只在不给的 agent 自己文件夹里的不算）
/// 只有选着的那个去处比内容，由计划的 `conflict` 说（#498 2026-10-12 起去处行不再写「内容不同」）
#[test]
fn options_list_scopes_and_only_the_picked_one_is_compared() {
    let c = pdf_case(false).unwrap();
    let mut lab = c.lab;
    let same = lab.project("same", false).unwrap();
    let diff = lab.project("diff", false).unwrap();
    let aside = lab.project("aside", false).unwrap();
    skill(&lab.p(same).cursor, "pdf", "v1");
    skill(&lab.p(diff).store, "pdf", "v2");
    skill(&lab.p(aside).gemini, "pdf", "v2");
    let r = req(&lab.claude, "pdf", "global", "");
    let plan = lab.plan(&r).unwrap();
    // 还没选目标：只给视图，墨键灰着
    assert!(plan.view.dest.is_none());
    assert_eq!(plan.view.blocked, Some(crate::t!("skills.scope.noDest")));
    let keys: Vec<String> = plan.view.options.iter().map(|o| o.key.clone()).collect();
    assert_eq!(
        keys,
        vec![
            lab.p(c.p).key(),
            lab.p(c.q).key(),
            lab.p(same).key(),
            lab.p(diff).key(),
            lab.p(aside).key(),
        ]
    );
    // 选上之后那一项的冲突：内容不同的才是替换
    for (i, want) in [(diff, true), (aside, false), (same, false)] {
        let key = lab.p(i).key();
        let picked = lab.plan(&req(&lab.claude, "pdf", "global", &key)).unwrap();
        let conflict = dest(&picked).conflict.clone();
        assert_eq!(
            matches!(conflict, Conflict::Different { .. }),
            want,
            "{key}"
        );
    }
    assert_eq!(plan.view.options[0].label, "weibo");
    assert!(lab.run(&plan).is_err());
}

/// 改到同一个范围、找不到这一行：选择本身不成立，给一句原因
#[test]
fn invalid_choices_are_refused_with_a_reason() {
    let mut lab = Lab::new();
    let a = lab.project("a", false).unwrap();
    let b = lab.project("b", false).unwrap();
    skill(&lab.p(a).store, "x", "v1");
    let (ak, bk) = (lab.p(a).key(), lab.p(b).key());
    let same = req(&lab.p(a).store, "x", &ak, &ak);
    assert_eq!(
        lab.plan(&same).unwrap_err(),
        crate::t!("skills.scope.sameScope")
    );
    let gone = req(&lab.p(a).store, "nope", &ak, &bk);
    assert_eq!(
        lab.plan(&gone).unwrap_err(),
        crate::t!("skills.scope.rowGone")
    );
}

// ===== 原件不在本范围：只改软链接 =====

/// 外部文件夹里的原件、用户级 Claude Code 的软链接指向它：移到 git 项目只改软链接，项目里的那条记进 `info/exclude`
/// （已有的行不动）；「自动加到」规则对撤掉的那一格记排除，用户级订阅着这个来源、这一行还在；扫描时项目按现有规则
/// 订阅这个存放位置。撤销：exclude 只删自己加的行
#[test]
fn links_only_into_a_git_project_writes_exclude_and_undo_removes_only_our_lines() {
    if !has_git() {
        return;
    }
    let mut lab = Lab::new();
    let ext = lab.t.dir("work/my-skills");
    lab.externals.push(ext.clone());
    let xlsx = skill(&ext, "xlsx", "v1");
    link(&lab.claude.join("xlsx"), &xlsx);
    let Some(p) = lab.project("weibo", true) else {
        return;
    };
    let exclude = exclude_file(&lab.p(p).root).unwrap();
    std::fs::create_dir_all(exclude.parent().unwrap()).unwrap();
    std::fs::write(&exclude, "# mine\n*.log").unwrap();
    let before = std::fs::read(&exclude).unwrap();
    let mut settings = lab.data.load_settings().unwrap();
    settings.subscriptions = [("global".to_string(), BTreeSet::from([ext.clone()]))].into();
    settings.auto_links = vec![AutoLink {
        source: ext.clone(),
        targets: vec!["claude-code".into()],
        target_excluded: BTreeMap::new(),
        baseline: Some(BTreeSet::new()),
        target_baselines: BTreeMap::new(),
        last_auto: BTreeMap::new(),
        off: BTreeSet::new(),
    }];
    lab.data.save_settings(&settings).unwrap();

    let key = lab.p(p).key();
    let r = req(&ext, "xlsx", "global", &key);
    let plan = lab.plan(&r).unwrap();
    assert!(!plan.view.managed);
    assert!(plan.view.stays);
    let d = dest(&plan);
    assert_eq!(d.method, ScopeMethod::LinksOnly);
    assert_eq!(d.links, vec![lab.p(p).claude.join("xlsx")]);
    assert_eq!(d.exclude, vec![".claude/skills/xlsx".to_string()]);
    assert!(!d.commits);
    let undo = done(lab.run(&plan));
    assert_eq!(kind(&xlsx), EntryKind::Dir);
    assert_eq!(kind(&lab.claude.join("xlsx")), EntryKind::Missing);
    assert!(is_link_to(&lab.p(p).claude.join("xlsx"), &xlsx));
    assert_eq!(
        std::fs::read_to_string(&exclude).unwrap(),
        "# mine\n*.log\n.claude/skills/xlsx\n"
    );
    // git 真的不再报它
    assert!(facts(&lab.p(p).claude.join("xlsx")).ignored);
    let settings = lab.data.load_settings().unwrap();
    assert!(settings.auto_links[0].is_excluded("claude-code", "xlsx"));
    assert!(rows_in(&lab, &key).contains(&"xlsx".to_string()));

    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(std::fs::read(&exclude).unwrap(), before);
    assert!(is_link_to(&lab.claude.join("xlsx"), &xlsx));
    assert_eq!(kind(&lab.p(p).claude.join("xlsx")), EntryKind::Missing);
    let settings = lab.data.load_settings().unwrap();
    assert!(!settings.auto_links[0].is_excluded("claude-code", "xlsx"));
}

/// 应用包里的原件（WorkBuddy 自己的文件夹就在应用里）：不在 Sophia 能管的位置，只改软链接，原件不动
#[test]
fn an_original_inside_an_app_bundle_only_moves_links() {
    let mut lab = Lab::new();
    let app = lab
        .t
        .dir("Applications/WorkBuddy.app/Contents/Resources/skills");
    lab.app = Some(app.clone());
    let xlsx = skill(&app, "xlsx", "v1");
    link(&lab.claude.join("xlsx"), &xlsx);
    let p = lab.project("weibo", false).unwrap();
    let key = lab.p(p).key();
    let r = req(&app, "xlsx", "global", &key);
    let plan = lab.plan(&r).unwrap();
    assert!(!plan.view.managed);
    let d = dest(&plan);
    assert_eq!(d.method, ScopeMethod::LinksOnly);
    // WorkBuddy 不读项目
    assert_eq!(d.no_level, vec!["workbuddy".to_string()]);
    // 原件就在 WorkBuddy 自己的文件夹里：用户级这一行还在
    assert!(plan.view.stays);
    done(lab.run(&plan));
    assert_eq!(kind(&xlsx), EntryKind::Dir);
    assert!(is_link_to(&lab.p(p).claude.join("xlsx"), &xlsx));
    assert_eq!(kind(&lab.claude.join("xlsx")), EntryKind::Missing);
}

/// 别的范围订阅来的（项目里指向用户级通用仓库的软链接）：移到另一个项目只改软链接；原项目整个订阅着那个来源，这一行还在
#[test]
fn a_row_subscribed_from_elsewhere_only_moves_links() {
    let mut lab = Lab::new();
    let s = skill(&lab.store, "s", "v1");
    let a = lab.project("a", false).unwrap();
    let b = lab.project("b", false).unwrap();
    link(&lab.p(a).claude.join("s"), &s);
    let (ak, bk) = (lab.p(a).key(), lab.p(b).key());
    let mut settings = lab.data.load_settings().unwrap();
    settings.subscriptions = [(ak.clone(), BTreeSet::from([lab.store.clone()]))].into();
    lab.data.save_settings(&settings).unwrap();
    let r = req(&lab.store, "s", &ak, &bk);
    let plan = lab.plan(&r).unwrap();
    assert!(!plan.view.managed);
    assert!(plan.view.stays);
    assert_eq!(dest(&plan).method, ScopeMethod::LinksOnly);
    done(lab.run(&plan));
    assert_eq!(kind(&lab.p(a).claude.join("s")), EntryKind::Missing);
    assert!(is_link_to(&lab.p(b).claude.join("s"), &s));
    assert!(rows_in(&lab, &bk).contains(&"s".to_string()));
}

/// 外部原件、目标项目里有它的几家（Claude Code、读 `.claude/skills` 的 Cursor）都没有文件夹：目标里谁都用不了，
/// 墨键禁用（执行也拒绝）
#[test]
fn nobody_in_the_target_blocks_the_change() {
    let mut lab = Lab::new();
    let ext = lab.t.dir("work/my-skills");
    lab.externals.push(ext.clone());
    let xlsx = skill(&ext, "xlsx", "v1");
    link(&lab.claude.join("xlsx"), &xlsx);
    let p = lab.project("weibo", false).unwrap();
    let key = lab.p(p).key();
    std::fs::remove_dir(&lab.p(p).claude).unwrap();
    std::fs::remove_dir(&lab.p(p).cursor).unwrap();
    let r = req(&ext, "xlsx", "global", &key);
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert!(d.nobody);
    assert_eq!(
        d.no_folder,
        vec![lab.p(p).id("claude-code"), lab.p(p).id("cursor")]
    );
    let why = crate::t!("skills.scope.nobody", place = "weibo");
    assert_eq!(plan.view.blocked.as_deref(), Some(why.as_str()));
    assert_eq!(lab.run(&plan).unwrap_err(), why);
    assert!(is_link_to(&lab.claude.join("xlsx"), &xlsx));
}

// ===== 目标已有同名 =====

/// 内容相同：移过去用目标那一份，原件进暂存，Q 里的软链接改指到那一份。撤销放回
#[test]
fn same_content_in_the_target_is_used_and_the_original_is_held() {
    let c = pdf_case(false).unwrap();
    let (lab, p, q) = (&c.lab, c.lab.p(c.p), c.lab.p(c.q));
    let there = skill(&p.claude, "pdf", "v1");
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert_eq!(d.method, ScopeMethod::UseExisting);
    assert_eq!(
        d.conflict,
        Conflict::Same {
            path: there.clone(),
            replaced: Vec::new(),
        }
    );
    let undo = done(lab.run(&plan));
    assert_eq!(kind(&c.pdf), EntryKind::Missing);
    assert!(is_link_to(&q.claude.join("pdf"), &there));
    assert!(is_link_to(&p.store.join("pdf"), &there));
    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    assert!(is_link_to(&q.claude.join("pdf"), &c.pdf));
    assert_eq!(kind(&there), EntryKind::Dir);
}

/// 撤销随提示条走（#509）：提示条消失时这次暂存的当场收——`held_items` 只列这次挪进暂存的（这里是删掉的原件），
/// 用作新家的那份是用户的、不在其中；收的时候先放回原处再移进废纸篓。收过之后撤销如实说放不回，不硬建
#[test]
fn releasing_the_undo_takes_only_what_it_held() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let there = skill(&p.claude, "pdf", "v1");
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let undo = done(lab.run(&plan));
    let items = undo.held_items();
    assert_eq!(items.len(), 1, "{items:?}");
    assert!(items[0].starts_with(&lab.hold), "{items:?}");
    assert!(!items.contains(&there));
    let failed = sync::release_items_with(&lab.hold, &items, &|p| lab.bin.trash(p));
    assert!(failed.is_empty(), "{failed:?}");
    assert_eq!(
        *lab.bin.from.borrow(),
        vec![c.pdf.clone()],
        "从原处移进废纸篓"
    );
    assert_eq!(kind(&c.pdf), EntryKind::Missing);
    assert_eq!(kind(&there), EntryKind::Dir, "用作新家的那份不碰");
    assert_eq!(
        std::fs::read_dir(&lab.hold).map(|d| d.count()).unwrap_or(0),
        0,
        "暂存格一并删掉"
    );
    assert!(!all_ok(&lab.undo(&undo)), "收过之后撤销说放不回");
    assert_eq!(kind(&c.pdf), EntryKind::Missing);
}

/// 内容不同：点名被替换的（已提交的标出来），执行时进暂存，撤销放回
#[test]
fn different_content_is_replaced_and_put_back_on_undo() {
    if !has_git() {
        return;
    }
    let Some(c) = pdf_case(true) else {
        return;
    };
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let old = skill(&p.store, "pdf", "v2");
    commit_all(&p.root);
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert_eq!(
        d.conflict,
        Conflict::Different {
            replaced: vec![Replaced {
                path: old.clone(),
                kind: ReplacedKind::Skill,
                column: None,
                points_into: None,
                tracked: true,
                modified: crate::skills::newest_modified(&old),
            }]
        }
    );
    assert_eq!(d.method, ScopeMethod::MoveOriginal);
    let undo = done(lab.run(&plan));
    assert!(is_link_to(&p.claude.join("pdf"), &p.store.join("pdf")));
    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(kind(&old), EntryKind::Dir);
    assert!(std::fs::read_to_string(old.join("SKILL.md"))
        .unwrap()
        .contains("v2"));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
}

/// 目标项目的 `.claude/skills` 里有内容不同的同名：原件落进项目的通用仓库，`.claude/skills` 那份被替换成指向它的
/// 相对软链接（被替换的进暂存）；撤销放回那份与原件
#[test]
fn a_different_copy_in_the_target_claude_folder_is_replaced_by_a_link() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let old = skill(&p.claude, "pdf", "v2");
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert_eq!(d.method, ScopeMethod::MoveOriginal);
    assert_eq!(d.landing, Some(p.store.join("pdf")));
    assert_eq!(d.links, vec![old.clone()]);
    assert_eq!(
        d.conflict,
        Conflict::Different {
            replaced: vec![Replaced {
                path: old.clone(),
                kind: ReplacedKind::Skill,
                column: Some(p.id("claude-code")),
                points_into: None,
                tracked: false,
                modified: crate::skills::newest_modified(&old),
            }]
        }
    );
    // 后果句带上目标那份的修改时间
    assert!(crate::skills::newest_modified(&old).is_some());
    assert_eq!(plan.view.blocked, None);
    let undo = done(lab.run(&plan));
    assert_eq!(kind(&p.store.join("pdf")), EntryKind::Dir);
    assert_eq!(
        std::fs::read_link(&old).unwrap(),
        PathBuf::from("../../.agents/skills/pdf")
    );
    assert!(std::fs::read_to_string(old.join("SKILL.md"))
        .unwrap()
        .contains("v1"));
    // 撤销作废时要收的只有被替换进暂存的那一份；挪进通用仓库的原件是用户的（#509）
    let items = undo.held_items();
    assert_eq!(items.len(), 1, "{items:?}");
    assert!(items[0].starts_with(&lab.hold) && items[0].ends_with("pdf"));
    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(kind(&old), EntryKind::Dir);
    assert!(std::fs::read_to_string(old.join("SKILL.md"))
        .unwrap()
        .contains("v2"));
    assert_eq!(kind(&p.store.join("pdf")), EntryKind::Missing);
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
}

// ===== 执行的安全 =====

/// 闸门：计划之后现场变了（落点被占），拒绝并给一句原因，什么都不动
#[test]
fn a_stale_plan_is_refused() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    std::fs::create_dir_all(p.store.join("pdf")).unwrap();
    assert_eq!(lab.run(&plan).unwrap_err(), crate::t!("skills.scope.stale"));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    assert!(is_link_to(&lab.codex.join("pdf"), &c.pdf));
    // 撤掉的软链接之后被换了，也拒绝
    std::fs::remove_dir(p.store.join("pdf")).unwrap();
    std::fs::remove_file(lab.codex.join("pdf")).unwrap();
    assert_eq!(lab.run(&plan).unwrap_err(), crate::t!("skills.scope.stale"));
}

/// 中途失败（项目里那条软链接建不上）：已做的全部逆序退回——原件挪回、改指的指回、撤掉的建回，记录不动
#[test]
fn a_failure_midway_rolls_everything_back() {
    let c = pdf_case(false).unwrap();
    let (lab, p, q) = (&c.lab, c.lab.p(c.p), c.lab.p(c.q));
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let spot = p.claude.join("pdf");
    let fail = |to: &Path, at: &Path, style: LinkStyle| {
        if at == spot {
            Err(io::Error::from(io::ErrorKind::PermissionDenied))
        } else {
            create_link(to, at, style)
        }
    };
    let out = lab.run_with(&plan, &fail, &ok_rename).unwrap();
    assert!(out.rolled_back);
    assert!(out.unrestored.is_empty());
    assert!(out.undo.is_none());
    assert!(has_failure(&out.report.entries));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    assert_eq!(kind(&p.store.join("pdf")), EntryKind::Missing);
    assert_eq!(kind(&spot), EntryKind::Missing);
    for dir in [&lab.codex, &lab.trae, &lab.kimi, &q.claude] {
        assert!(is_link_to(&dir.join("pdf"), &c.pdf), "{dir:?}");
    }
    assert!(lab.data.load_settings().unwrap().subscriptions.is_empty());
}

/// 撤销遇到被改动过的不硬撤：建的软链接之后被换成了真实文件夹，那一步如实报失败、那份不动，其余照常放回
#[test]
fn undo_leaves_what_changed_since_alone() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let undo = done(lab.run(&lab.plan(&r).unwrap()));
    let spot = p.claude.join("pdf");
    std::fs::remove_file(&spot).unwrap();
    skill(&p.claude, "pdf", "mine");
    let back = lab.undo(&undo);
    assert!(has_failure(&back.entries));
    assert!(std::fs::read_to_string(spot.join("SKILL.md"))
        .unwrap()
        .contains("mine"));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
}

/// 建不了软链接时照常改放副本（记录在案），撤销移除副本与记录；原范围里 Sophia 放的副本随移过去撤掉、撤销放回
#[test]
fn copies_are_placed_and_removed_like_links() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    // 用户级 Cursor 的文件夹里有一份 Sophia 放的副本
    let placed = lab.cursor.join("pdf");
    crate::copies::place(&c.pdf, &placed, &lab.cursor, &lab.data).unwrap();
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let spot = p.claude.join("pdf");
    let unsupported = |to: &Path, at: &Path, style: LinkStyle| {
        if at == spot {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        } else {
            create_link(to, at, style)
        }
    };
    let undo = done(lab.run_with(&plan, &unsupported, &ok_rename));
    assert_eq!(kind(&placed), EntryKind::Missing);
    // 撤掉的副本暂存在它旁边：在保留名单里，扫描收尾不收走（审查 M4）
    let held = undo.held_copies();
    assert_eq!(held.len(), 1, "{held:?}");
    assert_eq!(kind(&held[0]), EntryKind::Dir);
    assert!(held[0].starts_with(&lab.cursor));
    // 原件改名挪过去：新位置那份是用户的，撤销作废时只收副本旁边暂存的那份（#509）
    assert_eq!(undo.held_items(), held);
    assert_eq!(kind(&spot), EntryKind::Dir);
    let book = Copies::load(&lab.data).unwrap();
    assert!(book.at(&spot).is_some());
    assert!(book.at(&placed).is_none());
    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(kind(&spot), EntryKind::Missing);
    let book = Copies::load(&lab.data).unwrap();
    assert!(book.at(&spot).is_none());
    assert_eq!(kind(&placed), EntryKind::Dir);
    assert!(book
        .at(&placed)
        .is_some_and(|r| same_real(&r.source, &c.pdf)));
}

/// 跨盘：改名报跨卷时整份复制过去、核对一样，原件进暂存；撤销时原件放回、复制过去的那份移进废纸篓
#[test]
fn a_move_across_volumes_copies_and_undo_trashes_the_copy() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let undo = done(lab.run_with(&plan, &create_link, &exdev));
    let landing = p.store.join("pdf");
    assert_eq!(kind(&landing), EntryKind::Dir);
    assert_eq!(kind(&c.pdf), EntryKind::Missing);
    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    assert_eq!(kind(&landing), EntryKind::Missing);
    assert!(lab.bin.from.borrow().contains(&landing));
}

// ===== exclude 文件在哪 =====

/// `.git` 是目录：就在里面；worktree 的 `.git` 是文件：按 gitdir 找到它、再按 commondir 找到共用的；子模块没有 commondir
#[test]
fn exclude_file_follows_gitdir_and_commondir() {
    let t = TempTree::new();
    let main = t.dir("main");
    t.dir("main/.git/worktrees/wt");
    assert_eq!(exclude_file(&main), Some(main.join(".git/info/exclude")));
    let wt = t.dir("wt");
    std::fs::write(wt.join(".git"), "gitdir: ../main/.git/worktrees/wt\n").unwrap();
    std::fs::write(main.join(".git/worktrees/wt/commondir"), "../..\n").unwrap();
    assert_eq!(exclude_file(&wt), Some(main.join(".git/info/exclude")));
    let sub = t.dir("main/sub");
    t.dir("main/.git/modules/sub");
    std::fs::write(
        sub.join(".git"),
        format!("gitdir: {}\n", main.join(".git/modules/sub").display()),
    )
    .unwrap();
    assert_eq!(
        exclude_file(&sub),
        Some(main.join(".git/modules/sub/info/exclude"))
    );
    assert_eq!(exclude_file(&t.dir("plain")), None);
}

/// 追加跟随原文件的换行、已有的行不重复；撤销只删自己加的行（同一行用户后来又写了一遍也只删一处），新建的文件删掉
#[test]
fn exclude_lines_are_appended_and_removed_precisely() {
    let t = TempTree::new();
    t.dir("repo/.git");
    let file = t.root().join("repo/.git/info/exclude");
    let added = append_exclude(&file, &["/a".into(), "/b".into()])
        .unwrap()
        .unwrap();
    assert_eq!(added.lines, vec!["/a".to_string(), "/b".to_string()]);
    assert!(added.created && !added.sep);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "/a\n/b\n");
    assert_eq!(append_exclude(&file, &["/a".into()]).unwrap(), None);
    remove_exclude(&file, &added).unwrap();
    assert!(!file.exists());

    // 跟随 CRLF；之后用户又往后写了一行：只删自己那行
    std::fs::write(&file, "x\r\n").unwrap();
    let added = append_exclude(&file, &["/a".into()]).unwrap().unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "x\r\n/a\r\n");
    let mut text = std::fs::read_to_string(&file).unwrap();
    text.push_str("y\r\n");
    std::fs::write(&file, &text).unwrap();
    remove_exclude(&file, &added).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "x\r\ny\r\n");

    // 原文件末尾没有换行：补的那个撤销时一并拿掉，逐字节回到原样
    std::fs::write(&file, "x").unwrap();
    let added = append_exclude(&file, &["/a".into(), "/b".into()])
        .unwrap()
        .unwrap();
    assert!(added.sep);
    remove_exclude(&file, &added).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "x");
}

/// 前端按 camelCase 传选择、读计划
#[test]
fn request_and_view_use_camel_case() {
    let r: ScopeRequest = serde_json::from_value(serde_json::json!({
        "sourceId": "/a", "skill": "x", "from": "global",
        "dest": "project:/p"
    }))
    .unwrap();
    assert_eq!(r.dest.as_deref(), Some("project:/p"));
    assert_eq!(r.cleanup, None);
    assert_eq!(
        serde_json::to_value(Conflict::Different {
            replaced: vec![Replaced {
                path: "/p/x".into(),
                kind: ReplacedKind::Link,
                column: Some("codex".into()),
                points_into: Some("/p/y".into()),
                tracked: true,
                modified: Some(5)
            }]
        })
        .unwrap(),
        serde_json::json!({"type": "different", "replaced": [{
            "path": "/p/x", "kind": "link", "column": "codex", "pointsInto": "/p/y",
            "tracked": true, "modified": 5
        }]})
    );
    assert_eq!(
        serde_json::to_value(SameNameFate::InGit).unwrap(),
        serde_json::json!("inGit")
    );
    assert_eq!(
        serde_json::to_value(ScopeMethod::MoveOriginal).unwrap(),
        serde_json::json!("moveOriginal")
    );
}

// ===== 对抗审查的回归（R1–R6）=====

/// R1（H1）：用户级已有一条指向项目 B 里同内容那份的软链接 → 移过去用它（UseExisting）；B 那份是新家，
/// 不列进同名清单（否则两份都进暂存、全部断链）。撤销放回原件
#[test]
fn review_r1_the_existing_copy_used_as_new_home_is_not_cleaned_up() {
    let mut lab = Lab::new();
    let a = lab.project("a", false).unwrap();
    let b = lab.project("b", false).unwrap();
    let ax = skill(&lab.p(a).claude, "x", "same");
    let bx = skill(&lab.p(b).claude, "x", "same");
    link(&lab.claude.join("x"), &bx);
    let r = req(&lab.p(a).claude, "x", &lab.p(a).key(), "global");
    let plan = lab.plan(&r).unwrap();
    assert_eq!(dest(&plan).method, ScopeMethod::UseExisting);
    assert!(plan.view.same_names.iter().all(|s| s.path != bx));
    assert!(plan.cleanup.is_empty());
    let undo = done(lab.run(&plan));
    assert_eq!(kind(&ax), EntryKind::Missing);
    assert_eq!(kind(&bx), EntryKind::Dir);
    assert!(lab.claude.join("x/SKILL.md").is_file());
    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(kind(&ax), EntryKind::Dir);
    assert_eq!(kind(&bx), EntryKind::Dir);
    assert!(is_link_to(&lab.claude.join("x"), &bx));
}

/// R1 续（H1）：闸门也拦——同名清单里删的那份就是改指过去的新家时拒绝
#[test]
fn review_r1b_gate_refuses_cleanup_of_the_new_home() {
    let mut lab = Lab::new();
    let a = lab.project("a", false).unwrap();
    let b = lab.project("b", false).unwrap();
    let ax = skill(&lab.p(a).claude, "x", "same");
    let bx = skill(&lab.p(b).claude, "x", "same");
    link(&lab.claude.join("x"), &bx);
    let r = req(&lab.p(a).claude, "x", &lab.p(a).key(), "global");
    let mut plan = lab.plan(&r).unwrap();
    let home = plan.moving.as_ref().unwrap().relink_to.clone().unwrap();
    plan.cleanup
        .push(delete_plan(&bx, Vec::new(), &home, None, Vec::new(), &[]));
    plan.cleanup_facts.push(CleanupFact {
        path: bx.clone(),
        content: crate::market::treehash::content_sha(&bx).ok(),
        tracked: false,
    });
    assert_eq!(lab.run(&plan).unwrap_err(), crate::t!("skills.scope.stale"));
    assert_eq!(kind(&ax), EntryKind::Dir);
    assert_eq!(kind(&bx), EntryKind::Dir);
}

/// R2（H2）：带 `.git` 的那份（可能有没推送的提交）不算相同：别的项目里的那份默认不勾（它自己就是 git 仓库），目标里的不当已有的用
#[test]
fn review_r2_a_copy_with_its_own_git_is_never_the_same() {
    let mut lab = Lab::new();
    let a = lab.project("a", false).unwrap();
    let b = lab.project("b", false).unwrap();
    skill(&lab.p(a).claude, "x", "same");
    let bx = skill(&lab.p(b).claude, "x", "same");
    std::fs::create_dir_all(bx.join(".git/objects")).unwrap();
    std::fs::write(bx.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::write(bx.join(".git/objects/unpushed"), "work").unwrap();
    let r = req(&lab.p(a).claude, "x", &lab.p(a).key(), "global");
    let plan = lab.plan(&r).unwrap();
    let fate = plan
        .view
        .same_names
        .iter()
        .find(|s| s.path == bx)
        .map(|s| (s.fate, s.checked));
    // 它自己就是一个 git 仓库：清单里说在 git 仓库里，默认不勾
    assert_eq!(fate, Some((SameNameFate::InGit, false)));
    assert!(plan.cleanup.is_empty());

    // 目标里同内容、带子模块那种 `.git` 文件的一份：不用它，按内容不同替换（进暂存，撤销放回）
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let there = skill(&p.claude, "pdf", "v1");
    std::fs::create_dir_all(there.join("vendor")).unwrap();
    std::fs::write(there.join("vendor/.git"), "gitdir: ../../.git/modules/v\n").unwrap();
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert_eq!(d.method, ScopeMethod::MoveOriginal);
    assert!(matches!(d.conflict, Conflict::Different { .. }));
}

/// R3（M1）：用已有那份，计划后原件被改了：闸门拒绝，原件不动
#[test]
fn review_r3_gate_refuses_use_existing_when_the_original_changed() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let there = skill(&p.claude, "pdf", "v1");
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    assert_eq!(dest(&plan).method, ScopeMethod::UseExisting);
    std::fs::write(
        c.pdf.join("SKILL.md"),
        "---\nname: pdf\n---\nUSER EDIT AFTER PLAN\n",
    )
    .unwrap();
    assert_eq!(lab.run(&plan).unwrap_err(), crate::t!("skills.scope.stale"));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    // 已有那份被换成了别处的软链接，也拒绝
    std::fs::write(c.pdf.join("SKILL.md"), "---\nname: pdf\n---\nv1\n").unwrap();
    let plan = lab.plan(&r).unwrap();
    let elsewhere = skill(&lab.t.dir("elsewhere"), "pdf", "v1");
    std::fs::remove_dir_all(&there).unwrap();
    link(&there, &elsewhere);
    assert_eq!(lab.run(&plan).unwrap_err(), crate::t!("skills.scope.stale"));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
}

/// 暂存处在一个建不出来的地方（模拟放不进暂存）：执行时挪原件报跨卷、原件又放不进暂存
fn unholdable(lab: &Lab) -> PathBuf {
    let blocker = lab.t.root().join("not-a-dir");
    std::fs::write(&blocker, "x").unwrap();
    blocker.join("held")
}

/// R4（M2）：挪原件跨卷、原件放不进暂存：不退回直接进废纸篓（那样撤销不完整），这一步当失败、已做的全部退回
#[test]
fn review_r4_cross_volume_move_that_cannot_hold_fails_and_rolls_back() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    let bad_hold = unholdable(lab);
    let out = execute_by(
        &plan,
        &lab.data,
        &bad_hold,
        &Ops {
            git: &facts,
            trash: &|q| lab.bin.trash(q),
            link: &create_link,
            rename: &exdev,
        },
    )
    .unwrap();
    assert!(out.rolled_back);
    assert!(out.unrestored.is_empty());
    assert!(out.undo.is_none());
    let why = crate::t!("skills.scope.cantHold");
    assert!(out
        .report
        .entries
        .iter()
        .any(|e| e.outcome == Outcome::Failed(why.clone())));
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    assert_eq!(kind(&p.claude.join("pdf")), EntryKind::Missing);
    for dir in [&lab.codex, &lab.trae, &lab.kimi] {
        assert!(is_link_to(&dir.join("pdf"), &c.pdf), "{dir:?}");
    }
    assert!(lab.bin.from.borrow().is_empty());
}

/// R5（M2）：要暂存的（用已有那份时的原件）放不进暂存处：执行前就拒绝，什么都不动
#[test]
fn review_r5_unholdable_original_is_refused_before_anything() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    skill(&p.claude, "pdf", "v1");
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let plan = lab.plan(&r).unwrap();
    assert_eq!(dest(&plan).method, ScopeMethod::UseExisting);
    let bad_hold = unholdable(lab);
    // 暂存处建不出来：说放不进暂存，不说外置磁盘
    let why = crate::t!("skills.scope.cantHold");
    assert_eq!(precheck(&plan, &bad_hold, &facts).unwrap_err(), why);
    let out = execute_by(
        &plan,
        &lab.data,
        &bad_hold,
        &Ops {
            git: &facts,
            trash: &|q| lab.bin.trash(q),
            link: &create_link,
            rename: &exdev,
        },
    );
    assert_eq!(out.unwrap_err(), why);
    assert_eq!(kind(&c.pdf), EntryKind::Dir);
    assert!(is_link_to(&lab.codex.join("pdf"), &c.pdf));
    // 同卷的移过去不用暂存原件：照常放行
    let plain = req(&lab.claude, "pdf", "global", &lab.p(c.q).key());
    let plan = lab.plan(&plain).unwrap();
    assert_eq!(dest(&plan).method, ScopeMethod::MoveOriginal);
    assert_eq!(precheck(&plan, &bad_hold, &facts), Ok(()));
}

/// R6（H3）：Claude Code 自己文件夹里的移到用户级，没显示的 Gemini CLI 自己文件夹里一份不相干的同名（内容不同）不替换、不动
#[test]
fn review_r6_same_names_outside_the_written_spots_are_left_alone() {
    let mut lab = Lab::new();
    let a = lab.project("a", false).unwrap();
    skill(&lab.p(a).claude, "x", "mine");
    let gx = skill(&lab.gemini, "x", "gemini's own");
    let r = req(&lab.p(a).claude, "x", &lab.p(a).key(), "global");
    let plan = lab.plan(&r).unwrap();
    let d = dest(&plan);
    assert_eq!(d.conflict, Conflict::None);
    assert!(plan.replaced.is_empty());
    let undo = done(lab.run(&plan));
    assert_eq!(kind(&gx), EntryKind::Dir);
    assert!(std::fs::read_to_string(gx.join("SKILL.md"))
        .unwrap()
        .contains("gemini's own"));
    assert!(lab.claude.join("x/SKILL.md").is_file());
    assert!(all_ok(&lab.undo(&undo)));
}

/// M3：问不到 git（没装、不认仓库所有者）而那份在有 `.git` 的文件夹下：按跟踪着算（在 git 仓库里，默认不勾）
#[test]
fn unknown_git_state_inside_a_repo_is_kept() {
    let mut lab = Lab::new();
    let a = lab.project("a", false).unwrap();
    let b = lab.project("b", false).unwrap();
    skill(&lab.p(a).claude, "x", "same");
    let bx = skill(&lab.p(b).store, "x", "same");
    std::fs::create_dir_all(lab.p(b).root.join(".git")).unwrap();
    let r = req(&lab.p(a).claude, "x", &lab.p(a).key(), "global");
    let plan = lab.plan_git(&r, &|_| GitFacts::default()).unwrap();
    let fate = plan
        .view
        .same_names
        .iter()
        .find(|s| s.path == bx)
        .map(|s| (s.fate, s.checked));
    assert_eq!(fate, Some((SameNameFate::InGit, false)));
    assert!(plan.cleanup.is_empty());
}

/// L2：exclude 按字节改，原有的非 UTF-8 字节一个不变；仓库在软链接路径下也写得进去
#[cfg(unix)]
#[test]
fn exclude_edits_keep_bytes_and_follow_a_symlinked_repo() {
    let t = TempTree::new();
    t.dir("real/repo/.git/info");
    std::os::unix::fs::symlink(t.root().join("real"), t.root().join("alias")).unwrap();
    let real = t.root().join("real/repo/.git/info/exclude");
    let before: &[u8] = b"# \xff\xfe latin\n*.log\n";
    std::fs::write(&real, before).unwrap();
    let file = t.root().join("alias/repo/.git/info/exclude");
    let added = append_exclude(&file, &["/a".into()]).unwrap().unwrap();
    let mut want = before.to_vec();
    want.extend_from_slice(b"/a\n");
    assert_eq!(std::fs::read(&real).unwrap(), want);
    assert!(matches!(
        entry_kind(&t.root().join("alias")),
        EntryKind::Symlink(_)
    ));
    remove_exclude(&file, &added).unwrap();
    assert_eq!(std::fs::read(&real).unwrap(), before);
}

/// L3：git 目录不在时不替人建出来，拒绝；闸门给一句原因
#[test]
fn exclude_is_refused_without_a_git_dir() {
    let t = TempTree::new();
    let repo = t.dir("repo");
    let file = repo.join(".git/info/exclude");
    assert!(append_exclude(&file, &["/a".into()]).is_err());
    assert_eq!(kind(&repo.join(".git")), EntryKind::Missing);

    if !has_git() {
        return;
    }
    let mut lab = Lab::new();
    let ext = lab.t.dir("work/my-skills");
    lab.externals.push(ext.clone());
    let xlsx = skill(&ext, "xlsx", "v1");
    link(&lab.claude.join("xlsx"), &xlsx);
    let Some(p) = lab.project("weibo", true) else {
        return;
    };
    let key = lab.p(p).key();
    let r = req(&ext, "xlsx", "global", &key);
    let plan = lab.plan(&r).unwrap();
    assert!(!plan.excludes.is_empty());
    std::fs::remove_dir_all(lab.p(p).root.join(".git")).unwrap();
    assert_eq!(
        lab.run(&plan).unwrap_err(),
        crate::t!("skills.scope.noGitDir")
    );
    assert!(is_link_to(&lab.claude.join("xlsx"), &xlsx));
    assert_eq!(kind(&lab.p(p).root.join(".git")), EntryKind::Missing);
}

// ===== 撤销时去掉扫描认领的订阅 =====

/// 同真实扫描：认领此刻有软链接指过来的存放位置，并写回设置
fn scan_adopting(lab: &Lab) {
    let copies = Copies::load(&lab.data).unwrap();
    let sources = lab.sources(&copies);
    lab.data
        .load_settings_adopting_subscriptions(&sources, &lab.targets())
        .unwrap();
}

fn subscribed_in(lab: &Lab, key: &str, store: &Path) -> bool {
    let subs = lab.data.load_settings().unwrap().subscriptions;
    subscribed_to(&subs, key, store)
}

/// 外部来源（里面还有一个谁都没链的 docx）移到项目：扫描时项目认领了那个存放位置（两行都出现）；
/// 撤销后订阅去掉，项目里不留空行。执行前用户级已订阅的不动
#[test]
fn undo_drops_the_subscription_the_scan_adopted() {
    let mut lab = Lab::new();
    let ext = lab.t.dir("work/my-skills");
    lab.externals.push(ext.clone());
    let xlsx = skill(&ext, "xlsx", "v1");
    skill(&ext, "docx", "v1");
    link(&lab.claude.join("xlsx"), &xlsx);
    let p = lab.project("weibo", false).unwrap();
    let key = lab.p(p).key();
    scan_adopting(&lab);
    assert!(subscribed_in(&lab, "global", &ext));
    assert!(!subscribed_in(&lab, &key, &ext));

    let plan = lab.plan(&req(&ext, "xlsx", "global", &key)).unwrap();
    assert_eq!(dest(&plan).method, ScopeMethod::LinksOnly);
    let undo = done(lab.run(&plan));
    scan_adopting(&lab);
    assert!(subscribed_in(&lab, &key, &ext));
    let rows = rows_in(&lab, &key);
    assert!(rows.contains(&"xlsx".to_string()) && rows.contains(&"docx".to_string()));

    let back = lab.undo(&undo);
    assert!(all_ok(&back), "{back:?}");
    assert!(!subscribed_in(&lab, &key, &ext));
    assert!(subscribed_in(&lab, "global", &ext));
    assert!(rows_in(&lab, &key).is_empty());
    assert!(is_link_to(&lab.claude.join("xlsx"), &xlsx));
}

/// 执行前项目已订阅那个存放位置（手动订阅、没有软链接）：撤销不去掉
#[test]
fn undo_keeps_a_subscription_that_was_there_before() {
    let mut lab = Lab::new();
    let ext = lab.t.dir("work/my-skills");
    lab.externals.push(ext.clone());
    let xlsx = skill(&ext, "xlsx", "v1");
    link(&lab.claude.join("xlsx"), &xlsx);
    let p = lab.project("weibo", false).unwrap();
    let key = lab.p(p).key();
    let mut settings = lab.data.load_settings().unwrap();
    settings.subscriptions = [
        ("global".to_string(), BTreeSet::from([ext.clone()])),
        (key.clone(), BTreeSet::from([ext.clone()])),
    ]
    .into();
    lab.data.save_settings(&settings).unwrap();

    let plan = lab.plan(&req(&ext, "xlsx", "global", &key)).unwrap();
    let undo = done(lab.run(&plan));
    scan_adopting(&lab);
    assert!(all_ok(&lab.undo(&undo)));
    assert!(subscribed_in(&lab, &key, &ext));
    assert!(rows_in(&lab, &key).contains(&"xlsx".to_string()));
}

/// 用户级 → 项目：别的项目（notes）里的软链接改指到 weibo 的 `.agents/skills`，扫描时 notes 认领了它；
/// 撤销后 notes 的软链接指回用户级，那条订阅去掉；还有别的软链接指过去时留着
#[test]
fn undo_drops_what_a_retargeted_link_adopted_unless_still_linked() {
    let c = pdf_case(false).unwrap();
    let (lab, p, q) = (&c.lab, c.lab.p(c.p), c.lab.p(c.q));
    let plan = lab
        .plan(&req(&lab.claude, "pdf", "global", &p.key()))
        .unwrap();
    let undo = done(lab.run(&plan));
    scan_adopting(lab);
    assert!(subscribed_in(lab, &q.key(), &p.store));
    assert!(all_ok(&lab.undo(&undo)));
    assert!(!subscribed_in(lab, &q.key(), &p.store));
    assert!(!rows_in(lab, &q.key()).iter().any(|r| r != "pdf"));

    // 再来一次，这回撤销前 notes 里另有一条指向 weibo 的 `.agents/skills` 的软链接：订阅留着
    let plan = lab
        .plan(&req(&lab.claude, "pdf", "global", &p.key()))
        .unwrap();
    let undo = done(lab.run(&plan));
    scan_adopting(lab);
    let other = skill(&p.store, "other", "v1");
    link(&q.cursor.join("other"), &other);
    assert!(all_ok(&lab.undo(&undo)));
    assert!(subscribed_in(lab, &q.key(), &p.store));
}

/// 要暂存的放不进暂存处（模拟：暂存处建不出来）：计划时视图就说放不进暂存，墨键灰着；
/// 同卷的不拦
#[test]
fn an_unholdable_move_is_blocked_in_the_plan() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    skill(&p.claude, "pdf", "v1");
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let mut plan = lab.plan(&r).unwrap();
    assert_eq!(plan.view.blocked, None);
    let bad_hold = unholdable(lab);
    block_unholdable(&mut plan, &bad_hold);
    assert_eq!(plan.view.blocked, Some(crate::t!("skills.scope.cantHold")));
    assert!(!bad_hold.exists());
    // 暂存处在、同一个卷：不拦
    let mut plan = lab.plan(&r).unwrap();
    block_unholdable(&mut plan, &lab.hold);
    assert_eq!(plan.view.blocked, None);
    // 不用暂存（同卷挪过去）：不拦
    let plain = req(&lab.claude, "pdf", "global", &lab.p(c.q).key());
    let mut plan = lab.plan(&plain).unwrap();
    block_unholdable(&mut plan, &bad_hold);
    assert_eq!(plan.view.blocked, None);
}

/// 「别的卷」上的暂存处：拿 `/dev`（devfs，单独的一个设备）；与临时目录同一个设备的平台上没法模拟，为 None
fn other_volume(of: &Path) -> Option<&'static Path> {
    let other = Path::new("/dev");
    (other.is_dir() && !same_volume(of, other)).then_some(other)
}

/// 原件本身和暂存处不在同一个卷上（外置盘）：计划时与执行前都点名它
#[test]
fn an_original_on_another_volume_is_named() {
    let c = pdf_case(false).unwrap();
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    skill(&p.claude, "pdf", "v1");
    let Some(other) = other_volume(&c.pdf) else {
        return;
    };
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let mut plan = lab.plan(&r).unwrap();
    let why = crate::t!("skills.scope.otherDiskNamed", name = "pdf");
    assert_eq!(precheck(&plan, other, &facts).unwrap_err(), why);
    block_unholdable(&mut plan, other);
    assert_eq!(plan.view.blocked, Some(why));
}

/// 目标列表：选了要暂存的不在暂存处的卷上的标 `off`（短句），不用暂存的照常可选；暂存处建不出来时说放不进暂存。
/// 还没选的去处不比内容：那里有同名时两种可能（替换 / 用已有那份）都放不进才标
#[test]
fn options_that_cannot_hold_are_off() {
    let c = pdf_case(false).unwrap();
    let (lab, p, q) = (&c.lab, c.lab.p(c.p), c.lab.p(c.q));
    // weibo 里有内容相同的一份：选它要把原件删进暂存；notes 只是同卷挪过去，不用暂存
    skill(&p.claude, "pdf", "v1");
    let r = req(&lab.claude, "pdf", "global", "");
    let offs = |plan: &ScopePlan| -> Vec<(String, Option<String>)> {
        plan.view
            .options
            .iter()
            .map(|o| (o.key.clone(), o.off.clone()))
            .collect()
    };
    // 计划本身不标
    let plan = lab.plan(&r).unwrap();
    assert!(plan.view.options.iter().all(|o| o.off.is_none()));
    // 暂存处同卷：都能选
    let mut plan = lab.plan(&r).unwrap();
    block_unholdable(&mut plan, &lab.hold);
    assert!(plan.view.options.iter().all(|o| o.off.is_none()));
    // 暂存处建不出来：只有 weibo 选不了，原因说放不进暂存（不提外置磁盘）
    let cant = crate::t!("skills.scope.cantHold");
    let bad_hold = unholdable(lab);
    let mut plan = lab.plan(&r).unwrap();
    block_unholdable(&mut plan, &bad_hold);
    assert_eq!(
        offs(&plan),
        vec![(p.key(), Some(cant.clone())), (q.key(), None)]
    );
    assert_eq!(plan.view.blocked, Some(crate::t!("skills.scope.noDest")));
    // notes 的通用仓库里也有一份：两个都要暂存（替换掉它，或用它、删原件），都选不了
    skill(&q.store, "pdf", "v1");
    let mut plan = lab.plan(&r).unwrap();
    block_unholdable(&mut plan, &bad_hold);
    assert_eq!(
        offs(&plan),
        vec![(p.key(), Some(cant.clone())), (q.key(), Some(cant))]
    );
    assert!(!bad_hold.exists());
    // 暂存处在别的卷上：短句说外置磁盘
    if let Some(other) = other_volume(&c.pdf) {
        let mut plan = lab.plan(&r).unwrap();
        block_unholdable(&mut plan, other);
        let short = crate::t!("skills.scope.otherDiskShort");
        assert!(plan
            .view
            .options
            .iter()
            .all(|o| o.off == Some(short.clone())));
    }
}

/// 项目 → 用户级：别的项目里内容相同、没被跟踪、但不在暂存处的卷上（外置盘）的那份不能勾（留着），
/// 不拦整次移动
#[test]
fn a_same_name_on_another_volume_is_kept_and_does_not_block() {
    let mut lab = Lab::new();
    let a = lab.project("a", false).unwrap();
    let b = lab.project("b", false).unwrap();
    skill(&lab.p(a).claude, "x", "same");
    let bx = skill(&lab.p(b).store, "x", "same");
    let Some(other) = other_volume(&bx) else {
        return;
    };
    let r = req(&lab.p(a).claude, "x", &lab.p(a).key(), "global");
    // 暂存处同卷：照常默认勾上
    let plan = lab.plan(&r).unwrap();
    assert_eq!(plan.view.same_names[0].fate, SameNameFate::Same);
    assert!(plan.view.same_names[0].checked);
    // 暂存处在别的卷上（模拟那份在外置盘）：不能勾（请求里点名了也不勾），墨键不灰
    let mut ask = r.clone();
    ask.cleanup = Some(vec![bx.clone()]);
    let mut plan = lab.plan_hold(&ask, other).unwrap();
    assert_eq!(plan.view.same_names.len(), 1);
    assert_eq!(plan.view.same_names[0].fate, SameNameFate::OtherDisk);
    assert!(!plan.view.same_names[0].checked);
    assert!(plan.cleanup.is_empty());
    block_unholdable(&mut plan, other);
    assert_eq!(plan.view.blocked, None);
    let undo = done(lab.run(&plan));
    assert_eq!(kind(&bx), EntryKind::Dir);
    assert!(lab.claude.join("x/SKILL.md").is_file());
    assert!(all_ok(&lab.undo(&undo)));
}

/// 扫描后的整行禁用（`mark_rows`）：给定 lab 的扫描结果与额外的没显示的目标，返回各行 (范围, skill, 原因)
fn row_offs(lab: &Lab, extra: &[Target], hold: &Path) -> Vec<(String, String, Option<String>)> {
    let copies = Copies::load(&lab.data).unwrap();
    let sources = lab.sources(&copies);
    let targets = lab.targets();
    let mut subs = lab.data.load_settings().unwrap().subscriptions;
    adopt(&mut subs, &sources, &targets, &[], &copies);
    let mut hidden = lab.hidden();
    hidden.extend(extra.iter().cloned());
    let mut ov = scan_with(&sources, &targets, &hidden, &subs, &copies);
    mark_rows(&mut ov, &hidden, &lab.home, hold);
    ov.domains
        .iter()
        .flat_map(|d| {
            d.rows
                .iter()
                .map(|r| (d.key.clone(), r.skill.clone(), r.scope_off.clone()))
        })
        .collect()
}

/// 还没有项目：用户级的行哪儿都去不了，整行禁用「还没有别的生效范围可以移到」；有了项目就不标
#[test]
fn rows_with_no_other_scope_are_off() {
    let mut lab = Lab::new();
    skill(&lab.claude, "pdf", "v1");
    let none = crate::t!("skills.scope.noOtherScope");
    let rows = row_offs(&lab, &[], &lab.hold);
    assert_eq!(
        rows,
        vec![("global".to_string(), "pdf".to_string(), Some(none))]
    );
    lab.project("a", false).unwrap();
    let rows = row_offs(&lab, &[], &lab.hold);
    assert!(rows.iter().all(|(_, _, off)| off.is_none()), "{rows:?}");
}

/// 原件要挪而它不在暂存处的卷上（模拟：暂存处在别的卷上）、别的生效范围的根也没有和它同卷的：整行禁用、点名它。
/// 有一个项目和原件同卷（同一块外置盘上的项目之间照常能移）、或原件不用挪（只改软链接）的不标；暂存处同卷的不标
#[test]
fn rows_whose_original_is_on_another_volume_are_off() {
    let mut lab = Lab::new();
    let pdf = skill(&lab.claude, "pdf", "v1");
    let ext = lab.t.dir("ext");
    let tool = skill(&ext, "tool", "v1");
    link(&lab.claude.join("tool"), &tool);
    lab.externals.push(ext);
    let Some(other) = other_volume(&pdf) else {
        return;
    };
    // 唯一的别的范围是一个根不在本卷（这里：不存在）的项目
    let far = lab.t.root().join("gone/far");
    let far_target = target(
        &format!("project:{}::gemini-cli", far.display()),
        &far.join(".gemini/skills"),
        &[],
        TargetScope::Project {
            project: far.clone(),
            harness_id: "gemini-cli".into(),
        },
    );
    let extra = [far_target];
    let off_of = |rows: &[(String, String, Option<String>)], name: &str| {
        rows.iter()
            .find(|(k, n, _)| k == "global" && n == name)
            .unwrap()
            .2
            .clone()
    };
    let rows = row_offs(&lab, &extra, other);
    assert_eq!(
        off_of(&rows, "pdf"),
        Some(crate::t!("skills.scope.otherDiskNamed", name = "pdf"))
    );
    // 外部文件夹里的原件只改软链接，不挪：不标
    assert_eq!(off_of(&rows, "tool"), None);
    // 暂存处同卷：不标
    let rows = row_offs(&lab, &extra, &lab.hold);
    assert_eq!(off_of(&rows, "pdf"), None);
    // 有一个和原件同卷的项目：照常能移
    lab.project("a", false).unwrap();
    let rows = row_offs(&lab, &extra, other);
    assert_eq!(off_of(&rows, "pdf"), None);
}
/// #550：项目 Q 的 `.claude` 是指向更深一层目录的软链接，Q 里那条相对软链接（按真实位置算）指向项目 P 的原件。
/// 返回 Lab、P、Q 里那条链接、它的原文
#[cfg(unix)]
fn deeper_q_case() -> (Lab, usize, PathBuf, PathBuf) {
    let mut lab = Lab::new();
    let p = lab.project("p", false).unwrap();
    let q = lab.project("q", false).unwrap();
    let q_dot = lab.p(q).root.join(".claude");
    std::fs::remove_dir_all(&q_dot).unwrap();
    let deep = lab.t.dir("deep/x/y/q-claude/skills");
    link(&q_dot, deep.parent().unwrap());
    let pdf = skill(&lab.p(p).store, "pdf", "v1");
    let q_link = lab.p(q).claude.join("pdf");
    create_link(&pdf, &q_link, LinkStyle::Relative).unwrap();
    let raw = std::fs::read_link(&q_link).unwrap();
    assert_eq!(raw, Path::new("../../../../../work/p/.agents/skills/pdf"));
    (lab, p, q_link, raw)
}

/// 移到用户级再撤销：Q 里改指过的那条按原文指回，不多爬一级
#[cfg(unix)]
#[test]
fn undo_points_a_relative_link_under_a_deeper_symlinked_project_back_by_its_raw_text() {
    let (lab, p, q_link, raw) = deeper_q_case();
    let pdf = lab.p(p).store.join("pdf");
    let r = req(&lab.p(p).store, "pdf", &lab.p(p).key(), "global");
    let undo = done(lab.run(&lab.plan(&r).unwrap()));
    assert!(
        is_link_to(&q_link, &lab.store.join("pdf")),
        "移的时候改指到用户级"
    );
    let back = lab.undo(&undo);
    assert!(all_ok(&back), "{back:?}");
    assert_eq!(std::fs::read_link(&q_link).unwrap(), raw);
    assert!(is_link_to(&q_link, &pdf));
}

/// 中途失败的回滚（走同一个撤销）：Q 里改指过的那条按原文指回
#[cfg(unix)]
#[test]
fn a_rollback_points_a_relative_link_under_a_deeper_symlinked_project_back_by_its_raw_text() {
    let (lab, p, q_link, raw) = deeper_q_case();
    let pdf = lab.p(p).store.join("pdf");
    // P 的 Claude Code 也用着它：移到用户级时要在 `~/.claude/skills` 补一条，让这一步失败
    link(
        &lab.p(p).claude.join("pdf"),
        Path::new("../../.agents/skills/pdf"),
    );
    let r = req(&lab.p(p).store, "pdf", &lab.p(p).key(), "global");
    let plan = lab.plan(&r).unwrap();
    let spot = lab.claude.join("pdf");
    assert_eq!(dest(&plan).links, vec![spot.clone()]);
    let fail = |to: &Path, at: &Path, style: LinkStyle| {
        if at == spot {
            Err(io::Error::from(io::ErrorKind::PermissionDenied))
        } else {
            create_link(to, at, style)
        }
    };
    let out = lab.run_with(&plan, &fail, &ok_rename).unwrap();
    assert!(out.rolled_back, "{:?}", out.report);
    assert!(out.unrestored.is_empty(), "{:?}", out.unrestored);
    assert_eq!(kind(&pdf), EntryKind::Dir);
    assert_eq!(std::fs::read_link(&q_link).unwrap(), raw);
    assert!(is_link_to(&q_link, &pdf));
}

// ===== #553：撤销前整次预检 =====

/// 用户级 → 项目 P 之后，Q 的 Cursor 文件夹里新加了一条指向 P 那份的链接：撤销挪回原件会让它用不了。
/// 整次不撤、什么都不动（P 里的软链接还在、用户级不建回指向已不存在原件的断链），报一句原因
#[test]
fn undo_refused_as_a_whole_when_the_moved_original_is_in_use() {
    let Some(c) = pdf_case(false) else {
        return;
    };
    let (lab, p, q) = (&c.lab, c.lab.p(c.p), c.lab.p(c.q));
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let undo = done(lab.run(&lab.plan(&r).unwrap()));
    let landing = p.store.join("pdf");
    let claude_link = p.claude.join("pdf");
    assert!(is_link_to(&claude_link, &landing));
    link(&q.cursor.join("pdf"), &landing);

    let back = lab.undo(&undo);
    assert_eq!(back.entries.len(), 1, "{back:?}");
    assert_eq!(
        back.entries[0].outcome,
        Outcome::Failed(crate::t!("skills.scope.undoInUse"))
    );
    assert_eq!(kind(&landing), EntryKind::Dir);
    assert_eq!(kind(&c.pdf), EntryKind::Missing);
    assert!(is_link_to(&claude_link, &landing));
    for dir in [&lab.codex, &lab.trae, &lab.kimi] {
        assert_eq!(kind(&dir.join("pdf")), EntryKind::Missing, "{dir:?}");
    }
    assert!(is_link_to(&q.claude.join("pdf"), &landing));
}

/// 用户级 → 项目 P 之后，原处又放了一个同名文件夹：原件放不回去，整次不撤、什么都不动
#[test]
fn undo_refused_as_a_whole_when_the_original_spot_is_taken() {
    let Some(c) = pdf_case(false) else {
        return;
    };
    let (lab, p) = (&c.lab, c.lab.p(c.p));
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let undo = done(lab.run(&lab.plan(&r).unwrap()));
    let landing = p.store.join("pdf");
    let claude_link = p.claude.join("pdf");
    skill(&lab.claude, "pdf", "other");

    let back = lab.undo(&undo);
    assert_eq!(back.entries.len(), 1, "{back:?}");
    assert_eq!(
        back.entries[0].outcome,
        Outcome::Failed(crate::t!("skills.scope.undoOccupied"))
    );
    assert_eq!(kind(&landing), EntryKind::Dir);
    assert!(is_link_to(&claude_link, &landing));
    for dir in [&lab.codex, &lab.trae, &lab.kimi] {
        assert_eq!(kind(&dir.join("pdf")), EntryKind::Missing, "{dir:?}");
    }
}

/// #562：Q 原本没有 Cursor 的文件夹，用户级 → 项目 P 之后才建出来、里面加一条指向 P 那份的链接：
/// 撤销照样看得到它，整次不撤、什么都不动
#[test]
fn undo_refused_when_the_moved_original_is_used_from_a_folder_made_after_the_move() {
    let Some(c) = pdf_case(false) else {
        return;
    };
    let (lab, p, q) = (&c.lab, c.lab.p(c.p), c.lab.p(c.q));
    std::fs::remove_dir(&q.cursor).unwrap();
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let undo = done(lab.run(&lab.plan(&r).unwrap()));
    let landing = p.store.join("pdf");
    let claude_link = p.claude.join("pdf");
    link(&q.cursor.join("pdf"), &landing);

    let back = lab.undo(&undo);
    assert_eq!(back.entries.len(), 1, "{back:?}");
    assert_eq!(
        back.entries[0].outcome,
        Outcome::Failed(crate::t!("skills.scope.undoInUse"))
    );
    assert_eq!(kind(&landing), EntryKind::Dir);
    assert_eq!(kind(&c.pdf), EntryKind::Missing);
    assert!(is_link_to(&claude_link, &landing));
    assert!(is_link_to(&q.cursor.join("pdf"), &landing));
}

/// 同上，移动后建出来的 `.cursor` 是指到别处的软链接（文件夹的上一级是软链接）：也认得出
#[test]
fn undo_refused_when_the_new_folder_sits_under_a_symlinked_parent() {
    let Some(c) = pdf_case(false) else {
        return;
    };
    let (lab, p, q) = (&c.lab, c.lab.p(c.p), c.lab.p(c.q));
    let dot_cursor = q.cursor.parent().unwrap().to_path_buf();
    std::fs::remove_dir_all(&dot_cursor).unwrap();
    let r = req(&lab.claude, "pdf", "global", &p.key());
    let undo = done(lab.run(&lab.plan(&r).unwrap()));
    let landing = p.store.join("pdf");
    let elsewhere = lab.t.dir("elsewhere/cursor");
    link(&dot_cursor, &elsewhere);
    link(&q.cursor.join("pdf"), &landing);
    assert!(is_link_to(&elsewhere.join("skills/pdf"), &landing));

    let back = lab.undo(&undo);
    assert_eq!(back.entries.len(), 1, "{back:?}");
    assert_eq!(
        back.entries[0].outcome,
        Outcome::Failed(crate::t!("skills.scope.undoInUse"))
    );
    assert_eq!(kind(&landing), EntryKind::Dir);
    assert_eq!(kind(&c.pdf), EntryKind::Missing);
}

// ===== 要写的那几处被不是 skill 的东西占着（#633）=====

/// 项目 CardBox 的 Claude Code 文件夹里的 data-analysis 改成用户级：原件落进 `~/.agents/skills`，用户级 Claude Code
/// 要建软链接的那一处由 `occupy` 摆上占用者
fn occupied_case(occupy: impl FnOnce(&Lab, &Path)) -> (Lab, PathBuf, ScopePlan) {
    let mut lab = Lab::new();
    let a = lab.project("cardbox", false).unwrap();
    let x = skill(&lab.p(a).claude, "data-analysis", "v1");
    occupy(&lab, &lab.claude.join("data-analysis"));
    let r = req(&lab.p(a).claude, "data-analysis", &lab.p(a).key(), "global");
    let plan = lab.plan(&r).unwrap();
    (lab, x, plan)
}

fn replaced_of(plan: &ScopePlan) -> Vec<Replaced> {
    match &dest(plan).conflict {
        Conflict::Different { replaced } | Conflict::Same { replaced, .. } => replaced.clone(),
        Conflict::None => Vec::new(),
    }
}

/// 本例（产品负责人 2026-11-14 真机）：用户级 Claude Code 文件夹里一个没有 SKILL.md、只装着笔记的同名文件夹，
/// Codex 文件夹里一条指向它的软链接。原来整次拦下；现在照样能移，那个文件夹算要替换的（Codex 读通用仓库，不建软链接、
/// 不动它那一条）。执行时文件夹挪进暂存，撤销原样放回，Codex 那条又指回它
#[test]
fn a_non_skill_folder_in_the_way_is_replaced_and_put_back() {
    let (lab, x, plan) = occupied_case(|lab, spot| {
        std::fs::create_dir_all(spot.join("cases")).unwrap();
        std::fs::write(spot.join("cases/x.md"), "notes").unwrap();
        link(&lab.codex.join("data-analysis"), spot);
    });
    let spot = lab.claude.join("data-analysis");
    assert_eq!(plan.view.blocked, None);
    let d = dest(&plan);
    assert_eq!(d.method, ScopeMethod::MoveOriginal);
    assert_eq!(d.links, vec![spot.clone()]);
    let replaced = replaced_of(&plan);
    assert_eq!(replaced.len(), 1, "{replaced:?}");
    assert_eq!(replaced[0].path, spot);
    assert_eq!(replaced[0].kind, ReplacedKind::Folder);
    assert_eq!(replaced[0].column.as_deref(), Some("claude-code"));
    assert_eq!(replaced[0].points_into, None);

    let undo = done(lab.run(&plan));
    let landing = lab.store.join("data-analysis");
    assert!(is_link_to(&spot, &landing));
    assert_eq!(kind(&x), EntryKind::Missing);
    let held = undo.held_items();
    assert_eq!(held.len(), 1, "{held:?}");
    assert!(held[0].starts_with(&lab.hold));
    assert_eq!(
        std::fs::read_to_string(held[0].join("cases/x.md")).unwrap(),
        "notes",
        "原来那个文件夹原样暂存，没删"
    );

    let back = lab.undo(&undo);
    assert!(all_ok(&back), "{back:?}");
    assert_eq!(kind(&spot), EntryKind::Dir);
    assert_eq!(
        std::fs::read_to_string(spot.join("cases/x.md")).unwrap(),
        "notes"
    );
    assert!(is_link_to(&lab.codex.join("data-analysis"), &spot));
    assert_eq!(kind(&x), EntryKind::Dir);
    assert_eq!(kind(&landing), EntryKind::Missing);
}

/// 同名的是一个文件：同样替换，文件挪进暂存；撤销作废时放回原处再移进废纸篓（原处此刻被新软链接占着，就直接移）
#[test]
fn a_file_in_the_way_is_held_and_released_to_the_trash() {
    let (lab, _, plan) = occupied_case(|_, spot| std::fs::write(spot, "a file").unwrap());
    assert_eq!(plan.view.blocked, None);
    let replaced = replaced_of(&plan);
    assert_eq!(replaced.len(), 1, "{replaced:?}");
    assert_eq!(replaced[0].kind, ReplacedKind::File);

    let undo = done(lab.run(&plan));
    let held = undo.held_items();
    assert_eq!(held.len(), 1, "{held:?}");
    assert_eq!(std::fs::read_to_string(&held[0]).unwrap(), "a file");
    let failed = sync::release_items_with(&lab.hold, &held, &|p| lab.bin.trash(p));
    assert!(failed.is_empty(), "{failed:?}");
    assert_eq!(lab.bin.from.borrow().len(), 1, "移进了废纸篓");
    assert!(is_link_to(
        &lab.claude.join("data-analysis"),
        &lab.store.join("data-analysis")
    ));
}

/// 同名的是文件：撤销放回原处，内容不变
#[test]
fn a_file_in_the_way_is_put_back_on_undo() {
    let (lab, _, plan) = occupied_case(|_, spot| std::fs::write(spot, "a file").unwrap());
    let undo = done(lab.run(&plan));
    assert!(all_ok(&lab.undo(&undo)));
    let spot = lab.claude.join("data-analysis");
    assert_eq!(kind(&spot), EntryKind::File);
    assert_eq!(std::fs::read_to_string(&spot).unwrap(), "a file");
}

/// 指向别处的软链接、失效的软链接：只是一条链接，照原样记下再拿掉，撤销按原文建回（指向哪、相对还是绝对都不变）
#[test]
fn links_in_the_way_are_replaced_and_restored_as_written() {
    for broken in [false, true] {
        let (lab, _, plan) = occupied_case(|lab, spot| {
            let to = if broken {
                lab.home.join("gone")
            } else {
                lab.t.dir("elsewhere/data-analysis")
            };
            link(spot, &to);
        });
        let spot = lab.claude.join("data-analysis");
        let raw = std::fs::read_link(&spot).unwrap();
        assert_eq!(plan.view.blocked, None, "broken={broken}");
        let replaced = replaced_of(&plan);
        assert_eq!(replaced.len(), 1, "{replaced:?}");
        let want = if broken {
            ReplacedKind::Broken
        } else {
            ReplacedKind::Link
        };
        assert_eq!(replaced[0].kind, want);

        let undo = done(lab.run(&plan));
        assert!(undo.held_items().is_empty(), "软链接不进暂存");
        assert!(is_link_to(&spot, &lab.store.join("data-analysis")));
        assert!(all_ok(&lab.undo(&undo)), "broken={broken}");
        assert_eq!(std::fs::read_link(&spot).unwrap(), raw, "broken={broken}");
    }
}

/// 落点（用户级通用仓库）上一个不是 skill 的文件夹，Claude Code 里一条指向它的软链接：两处都替换，软链接那一份
/// 标出它指向另一份要替换的（「…里指向它的软链接也将被换掉」）。文件夹先挪进暂存、那条软链接随之断了，照样按写着的
/// 目标核对后拿掉；撤销两样都放回，软链接又指向那个文件夹
#[test]
fn a_link_into_another_replaced_folder_is_named_and_restored() {
    let (lab, x, plan) = occupied_case(|lab, spot| {
        let f = lab.store.join("data-analysis");
        std::fs::create_dir_all(&f).unwrap();
        std::fs::write(f.join("notes.md"), "n").unwrap();
        link(spot, &f);
    });
    let landing = lab.store.join("data-analysis");
    let spot = lab.claude.join("data-analysis");
    assert_eq!(plan.view.blocked, None);
    let replaced = replaced_of(&plan);
    assert_eq!(replaced.len(), 2, "{replaced:?}");
    let folder = replaced.iter().find(|r| r.path == landing).unwrap();
    assert_eq!(folder.kind, ReplacedKind::Folder);
    assert_eq!(folder.column, None, "落点不算哪一家的文件夹");
    let via = replaced.iter().find(|r| r.path == spot).unwrap();
    assert_eq!(via.kind, ReplacedKind::Link);
    assert_eq!(via.points_into.as_deref(), Some(landing.as_path()));

    let undo = done(lab.run(&plan));
    assert_eq!(
        std::fs::read_to_string(landing.join("SKILL.md")).unwrap(),
        "---\nname: data-analysis\n---\nv1\n"
    );
    assert!(is_link_to(&spot, &landing));
    assert!(all_ok(&lab.undo(&undo)));
    assert_eq!(kind(&x), EntryKind::Dir);
    assert_eq!(
        std::fs::read_to_string(landing.join("notes.md")).unwrap(),
        "n"
    );
    assert!(is_link_to(&spot, &landing));
    assert_eq!(kind(&landing.join("SKILL.md")), EntryKind::Missing);
}

/// 撤销时原处又被别的东西占了：整次不撤、什么都不动（同 #553），说原因，并交回暂存着的那一份在哪（给「在访达中显示」）
#[test]
fn undo_refused_when_the_replaced_spot_is_taken_again() {
    let (lab, x, plan) = occupied_case(|_, spot| {
        std::fs::create_dir_all(spot).unwrap();
        std::fs::write(spot.join("notes.md"), "n").unwrap();
    });
    let undo = done(lab.run(&plan));
    let spot = lab.claude.join("data-analysis");
    let landing = lab.store.join("data-analysis");
    let held = undo.held_items();
    // 用户把新建的软链接换成了别的
    std::fs::remove_file(&spot).unwrap();
    std::fs::create_dir_all(&spot).unwrap();

    let back = super::undo(&undo, &lab.data);
    assert_eq!(back.report.entries.len(), 1, "{back:?}");
    assert_eq!(
        back.report.entries[0].outcome,
        Outcome::Failed(crate::t!("skills.scope.undoReplacedOccupied"))
    );
    assert_eq!(back.kept, Some(held[0].clone()));
    assert_eq!(kind(&landing), EntryKind::Dir, "原件没挪回");
    assert_eq!(kind(&x), EntryKind::Missing);
    assert_eq!(
        std::fs::read_to_string(held[0].join("notes.md")).unwrap(),
        "n",
        "原来那份还暂存着"
    );
}

/// 放副本、建链写不进去时原因句说出那里是什么（#633）
#[test]
fn taken_reasons_name_what_is_there() {
    let t = TempTree::new();
    let d = t.dir("d");
    let skill_dir = skill(&d, "s", "v");
    let folder = t.dir("d/f");
    let file = d.join("file");
    std::fs::write(&file, "x").unwrap();
    let to_folder = d.join("l");
    link(&to_folder, &folder);
    let broken = d.join("b");
    link(&broken, &d.join("gone"));
    use sync::TakenWhere::*;
    for (p, here, store, restore) in [
        (
            &skill_dir,
            "skills.sync.taken.skill",
            "skills.sync.takenStore.skill",
            "skills.sync.takenRestore.skill",
        ),
        (
            &folder,
            "skills.sync.taken.folder",
            "skills.sync.takenStore.folder",
            "skills.sync.takenRestore.folder",
        ),
        (
            &file,
            "skills.sync.taken.file",
            "skills.sync.takenStore.file",
            "skills.sync.takenRestore.file",
        ),
        (
            &to_folder,
            "skills.sync.taken.link",
            "skills.sync.takenStore.link",
            "skills.sync.takenRestore.link",
        ),
        (
            &broken,
            "skills.sync.taken.broken",
            "skills.sync.takenStore.broken",
            "skills.sync.takenRestore.broken",
        ),
    ] {
        assert_eq!(
            crate::i18n::key_of(&sync::taken_reason(p, Here)),
            Some(here),
            "{p:?}"
        );
        assert_eq!(
            crate::i18n::key_of(&sync::taken_reason(p, Store)),
            Some(store),
            "{p:?}"
        );
        assert_eq!(
            crate::i18n::key_of(&sync::taken_reason(p, Restore)),
            Some(restore),
            "{p:?}"
        );
    }
}
