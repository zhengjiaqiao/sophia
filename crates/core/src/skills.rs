//! 按域（全局 / 每个项目）组织的扫描：行的两类来源、格状态、按选中格生成建链 / 删链动作、整目录链接拆分
use crate::copies::Copies;
use crate::fs::{entry_kind, normalize, real_path, remove_link, same_real, EntryKind};
use crate::models::*;
use crate::subscriptions::{subscribed, Subscriptions};
use crate::sync::io_failed;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

/// 拆分报告里代表那条目录级软链的条目名
pub(crate) fn whole_link_item() -> String {
    crate::t!("skills.sync.wholeLinkItem")
}

/// 全局域的 key
pub(crate) const GLOBAL_KEY: &str = "global";

/// 外部位置不属于任何域，用一个不会与域 key 相等的值占位
const EXTERNAL_KEY: &str = "external";

/// 域 key：全局固定，项目为 `"project:<归一化路径>"`
pub fn domain_key(scope: &TargetScope) -> String {
    match scope {
        TargetScope::Global { .. } => GLOBAL_KEY.to_string(),
        TargetScope::Project { project, .. } => project_key(project),
    }
}

/// 域名：用户级固定（界面上不再叫「全局」，spec 2026-09-26-object-first-navigation R3），项目为路径末段
pub fn domain_label(scope: &TargetScope) -> String {
    match scope {
        TargetScope::Global { .. } => crate::t!("skills.scope.user"),
        TargetScope::Project { project, .. } => dir_name(project),
    }
}

pub(crate) fn project_key(project: &Path) -> String {
    format!("project:{}", normalize(project).display())
}

pub(crate) fn dir_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

/// 本体位置属于哪个域：项目仓库归它自己的项目，通用仓库 / harness 全局 / 手动归全局。
/// 外部位置不属于任何域，返回一个不会等于任何域 key 的值
fn source_domain(kind: &SourceKind) -> String {
    match kind {
        SourceKind::ProjectStore { project, .. } => project_key(project),
        SourceKind::External => EXTERNAL_KEY.to_string(),
        _ => GLOBAL_KEY.to_string(),
    }
}

/// 按域分组目标：全局在前，项目按 `targets` 里的首现顺序
pub(crate) fn group_domains(targets: &[Target]) -> Vec<(String, String, Vec<Target>)> {
    let mut out: Vec<(String, String, Vec<Target>)> = Vec::new();
    for t in targets {
        let key = domain_key(&t.scope);
        match out.iter_mut().find(|d| d.0 == key) {
            Some(d) => d.2.push(t.clone()),
            None => out.push((key, domain_label(&t.scope), vec![t.clone()])),
        }
    }
    // 稳定排序：全局排到最前，其余保持首现顺序
    out.sort_by_key(|d| d.0 != GLOBAL_KEY);
    out
}

/// `t/name` 是解析到该 skill 本体路径的软链，或 Sophia 为这份原件放的、记录在案的副本
pub(crate) fn links_to(target: &Target, skill: &Skill, copies: &Copies) -> bool {
    let path = target.path.join(&skill.name);
    match entry_kind(&path) {
        EntryKind::Symlink(_) => same_real(&path, &skill.path),
        // Sophia 放的、记录在案的这份原件的副本：对用户和软链一样（spec #194 修订）
        EntryKind::Dir => copies
            .at(&path)
            .is_some_and(|r| same_real(&r.source, &skill.path)),
        _ => false,
    }
}

/// 只读扫描，按域组织。只产出事实，不作任何选择。
/// 行 = 这个域已订阅的来源（见 `subscriptions::subscribed`）的**全部** skill，没链的格是 Missing。
/// `copies` 是 Sophia 放的副本的记录：记录在案的真实文件夹是 Copied，不是 Duplicate
pub fn scan(
    sources: &[Source],
    targets: &[Target],
    subs: &Subscriptions,
    copies: &Copies,
) -> Overview {
    scan_with(sources, targets, &[], subs, copies)
}

/// 同 [`scan`]，另给已安装、没显示的 agent 的目标（`hidden`，#487 拍板：没显示不等于没在用）：它们不成列，
/// 只参与「移除一条链接会让谁失去它」（`Cell.unlink_loses`）
pub fn scan_with(
    sources: &[Source],
    targets: &[Target],
    hidden: &[Target],
    subs: &Subscriptions,
    copies: &Copies,
) -> Overview {
    let by_id: BTreeMap<&str, &Source> = sources.iter().map(|s| (s.id.as_str(), s)).collect();
    let mut domains = Vec::new();
    // 目录尚不存在的目标照常成列：格状态自然全是 Missing，补齐时由 `sync::execute` 建目录
    for (key, label, d_targets) in group_domains(targets) {
        // 行 = 已订阅来源的全部 skill；(skill, 本体位置 label, 本体位置 id) 排序去重
        let mut keys: BTreeSet<(String, String, String)> = BTreeSet::new();
        for s in sources {
            if !subscribed(s, &key, &d_targets, subs, copies) {
                continue;
            }
            for skill in &s.skills {
                keys.insert((skill.name.clone(), s.label.clone(), s.id.clone()));
            }
        }

        // 每列读的文件夹（自己的与还读的），解析一次；没显示的 agent 只参与「谁会失去它」
        let reads: Vec<Vec<ReadDir>> = d_targets.iter().map(other_reads).collect();
        let d_hidden: Vec<&Target> = hidden
            .iter()
            .filter(|t| domain_key(&t.scope) == key)
            .collect();
        let columns: Vec<Column> = d_targets
            .iter()
            .zip(&reads)
            .map(|(t, others)| Column::with(t, others))
            .chain(d_hidden.iter().map(|t| Column::of(t)))
            .collect();
        let rows: Vec<DomainRow> = keys
            .into_iter()
            .filter_map(|(skill, _, source_id)| {
                let source = by_id.get(source_id.as_str())?;
                let skill_path = source.skill_path(&skill)?.to_path_buf();
                let skill_real = real_path(&skill_path);
                // 这一行在各文件夹里那一项的样子，各格复用
                let mut probes = Probes::new(&skill, copies);
                let cells: Vec<Cell> = d_targets
                    .iter()
                    .zip(&reads)
                    .zip(&columns)
                    .map(|((t, others), column)| {
                        let own = t.path.join(&skill);
                        let facts = cell_facts(source, &skill_path, t, others, &own, copies);
                        let path = facts.path.unwrap_or(own);
                        // 移除这一格要删的链接，与会因此失去它的别的 agent（确认闸门与悬停的「…」共用这一份）
                        let unlink_loses = match (&facts.state, &skill_real) {
                            (
                                CellState::Linked | CellState::Copied | CellState::LinkedVia,
                                Some(real),
                            ) => {
                                let gone = column.unlink_paths(real, &mut probes);
                                if gone.is_empty() {
                                    Vec::new()
                                } else {
                                    change(&columns, Some(&t.id), &gone, None, &[], &mut probes)
                                        .lost
                                }
                            }
                            _ => Vec::new(),
                        };
                        Cell {
                            source_id: source_id.clone(),
                            skill: skill.clone(),
                            target_id: t.id.clone(),
                            state: facts.state,
                            points_to: facts.points_to,
                            via: facts.via,
                            unlink_loses,
                            delete_asks: false,
                            path,
                        }
                    })
                    .collect();
                let mut cells = cells;
                if cells.iter().any(|c| c.state == CellState::Own) {
                    let lost =
                        delete_lost(sources, &columns, &skill, &skill_path, copies, &mut probes);
                    for c in cells.iter_mut().filter(|c| c.state == CellState::Own) {
                        c.delete_asks = match &lost {
                            DeleteLost::Nobody => false,
                            DeleteLost::Switches => true,
                            DeleteLost::These(ids) => ids.iter().any(|id| *id != c.target_id),
                        };
                    }
                }
                Some(DomainRow {
                    own: source_domain(&source.kind) == key,
                    source_id,
                    skill,
                    cells,
                    scope_off: None,
                })
            })
            .collect();

        let broken = read_dirs(&d_targets)
            .iter()
            .flat_map(|(dir, _)| broken_links(dir))
            .collect();
        let agent_copies = agent_copies(&rows, &by_id);
        let hidden_targets = d_hidden.iter().map(|t| (*t).clone()).collect();
        domains.push(DomainPage {
            hidden_targets,
            key,
            label,
            targets: d_targets,
            rows,
            broken,
            agent_copies,
        });
    }
    Overview {
        domains,
        sources: sources.to_vec(),
        installed_from: BTreeMap::new(),
    }
}

/// 本域里因「那里已有同名的」被挡住的格上，占着的那一份 agent 自己的文件夹（issue #153）：
/// 是带 `SKILL.md` 的真实文件夹（文件、链接、残留的空文件夹不算），且不是本域任何一行的原件（那一份在表里有自己的行）。按路径去重。
/// Sophia 放的副本不在里面：它的格是 Copied（或别的原件那一行上的 Foreign），不是 Duplicate
fn agent_copies(rows: &[DomainRow], by_id: &BTreeMap<&str, &Source>) -> Vec<AgentCopy> {
    // 比较「是否同一处」两侧都走 real_path：macOS 上 /var 会变成 /private/var
    let listed: BTreeSet<PathBuf> = rows
        .iter()
        .filter_map(|r| by_id.get(r.source_id.as_str())?.skill_path(&r.skill))
        .filter_map(real_path)
        .collect();
    // 按真实路径去重：两个 agent 目录可能是同一处（一个链到另一个），那是同一份
    let mut seen: BTreeSet<PathBuf> = BTreeSet::new();
    let mut out = Vec::new();
    for cell in rows.iter().flat_map(|r| &r.cells) {
        // 不带 `SKILL.md` 的文件夹不是 skill（agent 不会加载它，同原件位置的规则），不列
        if cell.state != CellState::Duplicate
            || entry_kind(&cell.path) != EntryKind::Dir
            || !cell.path.join("SKILL.md").is_file()
        {
            continue;
        }
        let Some(real) = real_path(&cell.path) else {
            continue;
        };
        if listed.contains(&real) || !seen.insert(real) {
            continue;
        }
        out.push(AgentCopy {
            skill: cell.skill.clone(),
            target_id: cell.target_id.clone(),
            path: cell.path.clone(),
        });
    }
    out
}

/// 选中格里的 Missing 格 → Create（一律建软链；建不了链接时执行器自动改放副本，见 `sync::execute`）。
/// 本体位置 / skill / 目标 id 对不上的格忽略；按 target_path 去重（共用文件夹只建一处）。
/// 目录尚不存在的目标照常产出动作，目录由 `sync::execute` 就地创建。
/// 只看 Missing：副本格是真实文件夹，认不认得出都不是 Missing，所以这里不用副本记录。
/// agent 已经从它读的别的文件夹读到同名的，格子就不是 Missing（`cell_facts`），不再补（#487：Codex 不去重，
/// 同名会出现两次）。同一批里能少建就少建：一条链接建在某列的文件夹里，读那个文件夹的别的列也就有了
/// （同时加到 Claude Code 与 Cursor，Cursor 读 `~/.claude/skills`，只建 Claude Code 那一条）。
/// 取舍按「每个选中的格最后都读得到」做：逐条试着拿掉（先试只顾得上自己的），拿掉之后仍然每格都有
/// 一条留下的链接落在它读的文件夹里才真拿掉——不会 A 靠 B、B 又靠 C 而 A 落空
pub fn propose_links(
    sources: &[Source],
    targets: &[Target],
    cells: &[CellRef],
) -> Vec<PlannedAction> {
    let wanted: Vec<Picked> = picked(sources, targets, cells, &Copies::default())
        .into_iter()
        .filter(|p| p.facts.state == CellState::Missing)
        .collect();
    let mut actions: Vec<PlannedAction> = Vec::new();
    for p in &wanted {
        if actions.iter().any(|a| a.target_path == p.own) {
            continue;
        }
        actions.push(PlannedAction {
            kind: ActionKind::Create,
            item_name: p.skill.clone(),
            source_path: p.skill_path.clone(),
            target_path: p.own.clone(),
            target: p.target.path.clone(),
        });
    }
    // 每格读的全部文件夹（含它自己的），按格的目标列取
    let reads: Vec<Vec<PathBuf>> = wanted
        .iter()
        .map(|p| {
            std::iter::once(p.target.path.clone())
                .chain(other_reads(p.target).into_iter().map(|d| d.path))
                .collect()
        })
        .collect();
    let covers = |a: &PlannedAction, i: usize| {
        let p = &wanted[i];
        a.item_name == p.skill
            && a.source_path == p.skill_path
            && reads[i].iter().any(|d| same_dir(d, &a.target))
    };
    let mut kept = vec![true; actions.len()];
    let all_covered = |kept: &[bool]| {
        (0..wanted.len()).all(|i| actions.iter().zip(kept).any(|(a, &k)| k && covers(a, i)))
    };
    // 先试只顾得上少数格的（Cursor 自己那条只顾自己，Claude Code 那条还顾得上 Cursor）
    let mut order: Vec<usize> = (0..actions.len()).collect();
    order.sort_by_key(|&j| {
        (0..wanted.len())
            .filter(|&i| covers(&actions[j], i))
            .count()
    });
    for j in order {
        kept[j] = false;
        if !all_covered(&kept) {
            kept[j] = true;
        }
    }
    actions
        .into_iter()
        .zip(kept)
        .filter_map(|(a, k)| k.then_some(a))
        .collect()
}

/// 同一项：写法相同，或同一个文件夹下的同一个名字（文件夹按 `same_dir` 比；项本身是链接，不能整条解析——
/// 两条指向同一份原件的链接解析后也相同）
pub(crate) fn same_entry(a: &Path, b: &Path) -> bool {
    normalize(a) == normalize(b)
        || (a.file_name() == b.file_name()
            && match (a.parent(), b.parent()) {
                (Some(x), Some(y)) => same_dir(x, y),
                _ => false,
            })
}

/// 两个文件夹是否同一处：写法相同，或解析后相同
fn same_dir(a: &Path, b: &Path) -> bool {
    normalize(a) == normalize(b) || same_real(a, b)
}

/// 这一列的 agent 还读的一个别的文件夹，解析后的真实路径一并备好
pub(crate) struct ReadDir {
    pub(crate) path: PathBuf,
    real: Option<PathBuf>,
}

/// 这一列的 agent 读的、不是这一列自己的那些文件夹，按它的先后
pub(crate) fn other_reads(target: &Target) -> Vec<ReadDir> {
    let own = real_path(&target.path);
    target
        .reads
        .iter()
        .filter(|d| normalize(d) != normalize(&target.path))
        .map(|d| ReadDir {
            path: d.clone(),
            real: real_path(d),
        })
        .filter(|d| own.is_none() || d.real != own)
        .collect()
}

/// 一次改动前后各列有没有这个 skill 的差（#487 产品负责人：「读这个文件夹」不等于「受影响」——只有可用状态会变的
/// 才算）。`lost`：原来读得到、改完在它读的所有文件夹里都再也找不到的；`gained`：原来读不到、改完读得到的；
/// `moved`：前后都读得到、但读到的那一项是这次改指或补上的（删原件后改用别处同名那一份的）。目标 id，按列的先后
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Availability {
    pub lost: Vec<String>,
    pub gained: Vec<String>,
    pub moved: Vec<String>,
}

/// 按名字算的可用性差：`gone` 是改完不在了的那几项（被移除的链接、被删的原件、一起清掉的链接与副本），
/// `deleted` 是被删的原件（解析后落进它的项也不在了，改指到别处的除外），`added` 是改完在、能读的那几项
/// （改指后的链接、原处补上的链接）；同一项既在 `added` 又在 `gone`（原件挪走、原处补一条链接）按 `added` 算。
/// 移除一条链接、删原件、确认框都走这一个口径，界面不另算
pub fn availability_change<'a>(
    targets: impl IntoIterator<Item = &'a Target>,
    name: &str,
    gone: &[PathBuf],
    deleted: Option<&Path>,
    added: &[PathBuf],
) -> Availability {
    let columns: Vec<Column> = targets.into_iter().map(Column::of).collect();
    let copies = Copies::default();
    let mut probes = Probes::new(name, &copies);
    let gone: Vec<Mark> = gone.iter().map(|p| Mark::of(p)).collect();
    let added: Vec<Mark> = added.iter().map(|p| Mark::of(p)).collect();
    change(&columns, None, &gone, deleted, &added, &mut probes)
}

/// 一列的 agent 读的文件夹：自己的在前（`own_writable`：存在、不是整个链到别处，这里的链接才是它自己的），
/// 再是它还读的；解析后的真实路径一并备好
struct Column {
    id: String,
    own_writable: bool,
    dirs: Vec<(PathBuf, Option<PathBuf>)>,
}

impl Column {
    fn of(target: &Target) -> Self {
        Self::with(target, &other_reads(target))
    }

    fn with(target: &Target, others: &[ReadDir]) -> Self {
        let mut dirs = vec![(target.path.clone(), real_path(&target.path))];
        dirs.extend(others.iter().map(|d| (d.path.clone(), d.real.clone())));
        Column {
            id: target.id.clone(),
            own_writable: target.exists && target.linked_whole_to.is_none(),
            dirs,
        }
    }

    /// 移除这一列这一格要删的全部链接（#487 拍板 B：这一列读的所有文件夹里指向这份原件的软链接与 Sophia 放的
    /// 它的副本，删完这一列真的不再有它）。自己的文件夹整个链到别处时，那里的不是它自己的，不算
    fn unlink_paths(&self, skill_real: &Path, probes: &mut Probes) -> Vec<Mark> {
        self.dirs
            .iter()
            .enumerate()
            .filter(|(i, _)| *i > 0 || self.own_writable)
            .filter_map(|(_, (dir, real))| {
                let p = probes.at(dir);
                let ours = (p.link && p.real.as_deref() == Some(skill_real))
                    || p.copy_of.as_deref() == Some(skill_real);
                ours.then(|| Mark {
                    path: normalize(&dir.join(&probes.name)),
                    dir: Some(normalize(dir)),
                    dir_real: real.clone(),
                })
            })
            .collect()
    }
}

/// 一个文件夹下那一项（`dir/name`）的样子
#[derive(Clone)]
struct Probe {
    link: bool,
    /// Sophia 放的副本：记录里那份原件的真实路径
    copy_of: Option<PathBuf>,
    real: Option<PathBuf>,
    /// agent 会加载它：解析到带 `SKILL.md` 的文件夹
    loads: bool,
}

/// 一个名字在各文件夹里那一项的样子，按文件夹记：一行里各格、各列复用，不重复 lstat / canonicalize（#487 性能）
struct Probes<'c> {
    name: String,
    copies: &'c Copies,
    cache: BTreeMap<PathBuf, Probe>,
}

impl<'c> Probes<'c> {
    fn new(name: &str, copies: &'c Copies) -> Self {
        Probes {
            name: name.to_string(),
            copies,
            cache: BTreeMap::new(),
        }
    }

    fn at(&mut self, dir: &Path) -> Probe {
        if let Some(p) = self.cache.get(dir) {
            return p.clone();
        }
        let path = dir.join(&self.name);
        let kind = entry_kind(&path);
        let real = match kind {
            EntryKind::Missing => None,
            _ => real_path(&path),
        };
        let probe = Probe {
            link: matches!(kind, EntryKind::Symlink(_)),
            copy_of: match kind {
                EntryKind::Dir => self.copies.at(&path).and_then(|r| real_path(&r.source)),
                _ => None,
            },
            loads: real.as_ref().is_some_and(|r| r.join("SKILL.md").is_file()),
            real,
        };
        self.cache.insert(dir.to_path_buf(), probe.clone());
        probe
    }
}

/// 改动里的一项：写法与它所在文件夹的真实路径（项本身可能是断链、或马上就不在了，不能整条 real_path）
struct Mark {
    path: PathBuf,
    dir: Option<PathBuf>,
    dir_real: Option<PathBuf>,
}

impl Mark {
    fn of(path: &Path) -> Self {
        let dir = path.parent().map(normalize);
        Mark {
            path: normalize(path),
            dir_real: dir.as_deref().and_then(real_path),
            dir,
        }
    }

    /// 是不是 `dir`（真实路径 `dir_real`）下的 `name` 那一项
    fn is(&self, dir: &Path, dir_real: Option<&Path>, name: &str) -> bool {
        self.path.file_name().and_then(|n| n.to_str()) == Some(name) && self.in_dir(dir, dir_real)
    }

    fn in_dir(&self, dir: &Path, dir_real: Option<&Path>) -> bool {
        self.dir.as_deref() == Some(&normalize(dir))
            || (dir_real.is_some() && self.dir_real.as_deref() == dir_real)
    }
}

/// 可用性差的本体：只看读到了改动所在文件夹的列（别的列前后一样），`skip` 是被点的那一列
fn change(
    columns: &[Column],
    skip: Option<&str>,
    gone: &[Mark],
    deleted: Option<&Path>,
    added: &[Mark],
    probes: &mut Probes,
) -> Availability {
    let deleted_real = deleted.and_then(real_path);
    let name = probes.name.clone();
    let mut out = Availability::default();
    for c in columns.iter().filter(|c| Some(c.id.as_str()) != skip) {
        let touches = |marks: &[Mark]| {
            c.dirs
                .iter()
                .any(|(d, r)| marks.iter().any(|m| m.in_dir(d, r.as_deref())))
        };
        let touched = touches(gone) || touches(added);
        if !touched && deleted_real.is_none() {
            continue;
        }
        let mut before = false;
        let mut after = false;
        let mut via_added = false;
        for (dir, real) in &c.dirs {
            let p = probes.at(dir);
            before |= p.loads;
            // 先认「改完在」：原件挪走、原处补一条链接时那一项两边都有，按补上的算
            if added.iter().any(|m| m.is(dir, real.as_deref(), &name)) {
                after = true;
                via_added = true;
            } else if !gone.iter().any(|m| m.is(dir, real.as_deref(), &name)) {
                let into_deleted = deleted_real
                    .as_ref()
                    .is_some_and(|d| p.real.as_ref().is_some_and(|r| r.starts_with(d)));
                after |= p.loads && !into_deleted;
            }
        }
        match (before, after) {
            (true, false) => out.lost.push(c.id.clone()),
            (false, true) => out.gained.push(c.id.clone()),
            (true, true) if via_added => out.moved.push(c.id.clone()),
            _ => {}
        }
    }
    out
}

/// 删这份原件的后果（`Cell.delete_asks` 用，扫描里每行算一次）：同 `plan_delete_cell` 的口径——
/// 别处有同名原件时链接改指过去、原处补链接，没有谁失去它，内容不同时要问；没有时原件、它的副本与指进它的链接
/// 都不在了，再也读不到它的列
fn delete_lost(
    sources: &[Source],
    columns: &[Column],
    name: &str,
    skill_path: &Path,
    copies: &Copies,
    probes: &mut Probes,
) -> DeleteLost {
    let path = normalize(skill_path);
    if let Some(other) = same_name_elsewhere(name, sources, &path) {
        // 改指过去、原处补链接，没有谁失去它；内容不一样时要问（#481 拍板 A），所有原件格都带「…」
        return if same_content(&path, &other) {
            DeleteLost::Nobody
        } else {
            DeleteLost::Switches
        };
    }
    let gone: Vec<Mark> = std::iter::once(path.clone())
        .chain(copies.of(&path))
        .map(|p| Mark::of(&p))
        .collect();
    DeleteLost::These(change(columns, None, &gone, Some(&path), &[], probes).lost)
}

/// 删一份原件的后果（扫描里算悬停动词带不带「…」用）
enum DeleteLost {
    /// 别处有内容相同的同名原件：谁都不失去它
    Nobody,
    /// 别处有内容不同的同名原件：会有 agent 改用它，要问
    Switches,
    /// 再也读不到它的列
    These(Vec<String>),
}

/// 这一列的 agent 自己的文件夹里没有、经它读的另一个文件夹里的链接（或副本）读到这一份（格子会是 LinkedVia）。
/// 订阅认领只认这种（#487 三轮审查 B2）：那里的同名的是别的东西（格子是同名占位）不算
pub(crate) fn reads_via_link(
    source: &Source,
    skill: &Skill,
    target: &Target,
    others: &[ReadDir],
    copies: &Copies,
) -> bool {
    let own = target.path.join(&skill.name);
    cell_facts(source, &skill.path, target, others, &own, copies).state == CellState::LinkedVia
}

/// 这一列的 agent 能不能从它读的任一文件夹（含自己的）读到叫 `name` 的东西：那里有带 `SKILL.md` 的文件夹，
/// 或解析得到这样的文件夹的链接（断链、文件、不带 `SKILL.md` 的不算，agent 不会加载它们）
pub(crate) fn reads_name(target: &Target, name: &str) -> bool {
    std::iter::once(target.path.clone())
        .chain(other_reads(target).into_iter().map(|d| d.path))
        .any(|dir| dir.join(name).join("SKILL.md").is_file())
}

/// 移除一格删到哪（#487 三轮审查 B1）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnlinkScope {
    /// 只删这一列自己文件夹里的那一条（与副本）：批量、自动加到的撤销、移除来源……一切不是单点 ● 的路径
    Own,
    /// 删这一列读的所有文件夹里指向这份原件的链接（拍板 B）：只给单点点 ●（界面已按 `Cell.unlink_loses` 确认过）
    AllReads,
}

/// 选中格里的 Linked 格（目标非整目录链接）→ Unlink。规则同上。
/// 目录还不存在的目标里没有可删的东西，一律不产出动作。
/// 副本格（Copied）对用户就是已链，同样出 Unlink：执行时 `sync::execute` 认出它是副本，
/// 重校验后挪进暂存、删记录（`copies::remove`）。
/// `scope` 是 [`UnlinkScope::AllReads`] 时（单点点 ●，#487 拍板 B）删的是这一列读的所有文件夹里指向这份原件的链接
/// （与副本），删完这一列真的不再有它——经别的文件夹里的链接读到的格（LinkedVia）删的就是那个文件夹里的那一条；
/// 读那些文件夹的别的 agent 会因此失去它时界面先确认（`Cell.unlink_loses`，同一个 [`Column::unlink_paths`]）。
/// [`UnlinkScope::Own`] 只删这一列自己文件夹里的，LinkedVia 不出动作。按 `same_place` 去重
pub fn propose_unlinks(
    sources: &[Source],
    targets: &[Target],
    cells: &[CellRef],
    copies: &Copies,
    scope: UnlinkScope,
) -> Vec<PlannedAction> {
    let mut out: Vec<PlannedAction> = Vec::new();
    for p in picked(sources, targets, cells, copies) {
        let paths: Vec<PathBuf> = match (scope, &p.facts.state) {
            (UnlinkScope::Own, CellState::Linked | CellState::Copied)
                if p.target.exists && p.target.linked_whole_to.is_none() =>
            {
                vec![p.own.clone()]
            }
            (
                UnlinkScope::AllReads,
                CellState::Linked | CellState::Copied | CellState::LinkedVia,
            ) => {
                let Some(real) = real_path(&p.skill_path) else {
                    continue;
                };
                let mut probes = Probes::new(&p.skill, copies);
                Column::of(p.target)
                    .unlink_paths(&real, &mut probes)
                    .into_iter()
                    .map(|m| m.path)
                    .collect()
            }
            _ => continue,
        };
        for path in paths {
            if out.iter().any(|a| same_entry(&a.target_path, &path)) {
                continue;
            }
            out.push(PlannedAction {
                kind: ActionKind::Unlink,
                item_name: p.skill.clone(),
                source_path: p.skill_path.clone(),
                target: path.parent().map(Path::to_path_buf).unwrap_or_default(),
                target_path: path,
            });
        }
    }
    out
}

/// 选中的一格：它的目标列、skill、原件路径、它在这一列自己文件夹下的位置与格的事实
struct Picked<'a> {
    target: &'a Target,
    skill: String,
    skill_path: PathBuf,
    own: PathBuf,
    facts: Facts,
}

/// 选中格逐个算出事实；本体位置 / skill / 目标 id 对不上的格忽略
fn picked<'a>(
    sources: &[Source],
    targets: &'a [Target],
    cells: &[CellRef],
    copies: &Copies,
) -> Vec<Picked<'a>> {
    let by_id: BTreeMap<&str, &Source> = sources.iter().map(|s| (s.id.as_str(), s)).collect();
    let mut reads: BTreeMap<&str, Vec<ReadDir>> = BTreeMap::new();
    let mut out = Vec::new();
    for cell in cells {
        let Some(source) = by_id.get(cell.source_id.as_str()) else {
            continue;
        };
        let Some(skill_path) = source.skill_path(&cell.skill) else {
            continue;
        };
        let Some(target) = targets.iter().find(|t| t.id == cell.target_id) else {
            continue;
        };
        let own = target.path.join(&cell.skill);
        let others = reads
            .entry(target.id.as_str())
            .or_insert_with(|| other_reads(target));
        let facts = cell_facts(source, skill_path, target, others, &own, copies);
        out.push(Picked {
            target,
            skill: cell.skill.clone(),
            skill_path: skill_path.to_path_buf(),
            own,
            facts,
        });
    }
    out
}

/// 这些列的 agent 读的全部文件夹（各列自己的与它还读的），按真实路径去重，配上读它的第一列。
/// 整个是链接的文件夹读进去就是别处（本体位置），不在里面；还不存在的没有东西可读，也不在里面。
/// 删原件改指（`links_into`）与失效链接清理（`broken_links`）都扫这些：链接放在哪个被读的文件夹里都算数
pub(crate) fn read_dirs(targets: &[Target]) -> Vec<(PathBuf, &Target)> {
    let mut seen: BTreeSet<PathBuf> = BTreeSet::new();
    let mut out = Vec::new();
    for t in targets {
        let own = (t.exists && t.linked_whole_to.is_none()).then(|| t.path.clone());
        let others = other_reads(t)
            .into_iter()
            .map(|d| d.path)
            .filter(|d| d.is_dir() && !matches!(entry_kind(d), EntryKind::Symlink(_)));
        for dir in own.into_iter().chain(others) {
            let key = real_path(&dir).unwrap_or_else(|| normalize(&dir));
            if seen.insert(key) {
                out.push((dir, t));
            }
        }
    }
    out
}

/// 自动同步规则展开成格：本体位置找不到 / 目标找不到 / 项目里目标文件夹不在 → 跳过；skill 在这个目标的排除名单或
/// 这个目标的 baseline（目标加进规则时已有的）里 → 跳过；还没有 baseline 的旧规则整条跳过。
/// 随后交给 `propose_links`，只对 Missing 建链
pub fn auto_link_cells(sources: &[Source], targets: &[Target], rules: &[AutoLink]) -> Vec<CellRef> {
    let mut out = Vec::new();
    for rule in rules {
        // 规则只管以后新出现的：没有 baseline 就分不清哪些是新的，宁可不建
        let Some(baseline) = &rule.baseline else {
            continue;
        };
        let Some(source) = find_source(sources, &rule.source) else {
            continue;
        };
        // 外部位置由 harness 目录里的软链合成，规则不该指向它
        if source.kind == SourceKind::External {
            continue;
        }
        for target_id in &rule.targets {
            let Some(target) = targets.iter().find(|t| &t.id == target_id) else {
                continue;
            };
            // 项目里没有的不新建（#638）：开着时那家的文件夹被删了、或切到没有它的分支，建链会把它连同
            // `.claude/` 一起建回来。用户级照旧就地建：装了的 agent 文件夹还没有时要替它建
            if matches!(target.scope, TargetScope::Project { .. }) && !target.exists {
                continue;
            }
            let baseline = rule.target_baselines.get(target_id).unwrap_or(baseline);
            for skill in &source.skills {
                if rule.is_excluded(target_id, &skill.name) || baseline.contains(&skill.name) {
                    continue;
                }
                out.push(CellRef {
                    source_id: source.id.clone(),
                    skill: skill.name.clone(),
                    target_id: target_id.clone(),
                });
            }
        }
    }
    out
}

/// 自动同步执行完，把真正建上的链（`Created`）按规则、按位置记成最近一次执行（`AutoLink.last_auto`）。
/// 建链动作的 `source_path` 是本体位置里的 skill 路径、`target` 是目标目录，都取自同一次扫描的
/// `sources` / `targets`：前者认出来源（即规则），后者认出位置。一格没建上的位置不动，
/// 上一次的记录留着。返回是否改动过
pub fn record_auto_runs(
    rules: &mut [AutoLink],
    sources: &[Source],
    targets: &[Target],
    report: &SyncReport,
    at_ms: u64,
) -> bool {
    let mut added: BTreeMap<(PathBuf, String), usize> = BTreeMap::new();
    for entry in &report.entries {
        let adds = matches!(
            entry.action.kind,
            ActionKind::Create | ActionKind::PlaceCopy
        );
        if !adds || entry.outcome != Outcome::Created {
            continue;
        }
        let Some(source) = sources
            .iter()
            .find(|s| s.skills.iter().any(|k| k.path == entry.action.source_path))
        else {
            continue;
        };
        let Some(target) = targets.iter().find(|t| t.path == entry.action.target) else {
            continue;
        };
        *added
            .entry((normalize(&source.path), domain_key(&target.scope)))
            .or_default() += 1;
    }
    let mut changed = false;
    for ((source, key), n) in added {
        if let Some(rule) = rules.iter_mut().find(|r| r.source == source) {
            rule.last_auto.insert(
                key,
                AutoRun {
                    at: at_ms,
                    added: n,
                },
            );
            changed = true;
        }
    }
    changed
}

/// 这批执行里真正放进项目的链接与副本：（项目根，放下的路径）。自动同步拿它记 `info/exclude`（#638）。
/// 目标按目标目录认（`action.target`），`targets` 要是产出这批动作的那次扫描
pub fn project_placed(report: &SyncReport, targets: &[Target]) -> Vec<(PathBuf, PathBuf)> {
    project_entries(report, targets, |e| {
        matches!(e.action.kind, ActionKind::Create | ActionKind::PlaceCopy)
            && e.outcome == Outcome::Created
    })
}

/// 这批执行里真正从项目里撤掉的链接与副本：（项目根，撤掉的路径）。撤销、移除之后拿它把 `info/exclude`
/// 里对应的那一行去掉（#638），免得以后那里放一个真文件夹被 git 悄悄忽略
pub fn project_removed(report: &SyncReport, targets: &[Target]) -> Vec<(PathBuf, PathBuf)> {
    project_entries(report, targets, |e| {
        e.action.kind == ActionKind::Unlink && e.outcome == Outcome::Removed
    })
}

fn project_entries(
    report: &SyncReport,
    targets: &[Target],
    keep: impl Fn(&ReportEntry) -> bool,
) -> Vec<(PathBuf, PathBuf)> {
    report
        .entries
        .iter()
        .filter(|e| keep(e))
        .filter_map(|e| {
            let t = targets.iter().find(|t| t.path == e.action.target)?;
            match &t.scope {
                TargetScope::Project { project, .. } => {
                    Some((project.clone(), e.action.target_path.clone()))
                }
                TargetScope::Global { .. } => None,
            }
        })
        .collect()
}

/// 新建或合并一条规则：同一本体位置已有规则则并入目标（排除名单不动，解除排除走 `include`）。
/// 规则从无到有（新建，或原先只剩排除名单、没有目标）时拍 baseline：`sources` 里该位置
/// 当前的全部 skill 名，并上磁盘上那个文件夹此刻的全部子项名（`names_on_disk`）——位置不在 `sources` 里
/// 不等于它是空的（项目里的 `.claude/skills` 不是来源，#638 复核），按「扫没扫到」推断会把现有的当成新的。已生效的规则并入新目标时，
/// 整条的 baseline 不动，只给新目标单独拍一份（`target_baselines`）：新目标同样只管以后新出现的，
/// 不把建规则之后出现过的补建过去——来源管理页在另一个位置打开开关就是这种情况
pub fn upsert_auto_link(
    rules: &mut Vec<AutoLink>,
    sources: &[Source],
    source: &Path,
    targets: &[String],
) {
    let source = normalize(source);
    let snapshot = || {
        let mut names = source_names(sources, &source).unwrap_or_default();
        names.extend(names_on_disk(&source));
        names
    };
    let rule = match rules.iter().position(|r| r.source == source) {
        Some(i) => &mut rules[i],
        None => {
            rules.push(AutoLink {
                source: source.clone(),
                targets: Vec::new(),
                target_excluded: BTreeMap::new(),
                baseline: None,
                target_baselines: BTreeMap::new(),
                last_auto: BTreeMap::new(),
                off: BTreeSet::new(),
            });
            rules.last_mut().expect("刚 push 过")
        }
    };
    if rule.targets.is_empty() {
        rule.baseline = Some(snapshot());
        rule.target_baselines.clear();
        for t in targets {
            if !rule.targets.contains(t) {
                rule.targets.push(t.clone());
            }
        }
        return;
    }
    for t in targets {
        if !rule.targets.contains(t) {
            rule.targets.push(t.clone());
            rule.target_baselines.insert(t.clone(), snapshot());
        }
    }
}

pub fn remove_auto_link(rules: &mut Vec<AutoLink>, source: &Path) {
    let source = normalize(source);
    rules.retain(|r| r.source != source);
}

/// 从该本体位置的规则里去掉这些目标（域页的 × 只撤本域的部分）；这些目标的排除名单留着，
/// 目标再加回来仍然有效。目标、排除名单与「关」的记录（`AutoLink.off`）都空了才整条删除——
/// 只剩排除名单或「关」的规则仍要保住它们的效果
pub fn remove_auto_link_targets(rules: &mut Vec<AutoLink>, source: &Path, targets: &[String]) {
    let source = normalize(source);
    let Some(i) = rules.iter().position(|r| r.source == source) else {
        return;
    };
    rules[i].targets.retain(|t| !targets.contains(t));
    rules[i]
        .target_baselines
        .retain(|t, _| !targets.contains(t));
    if rules[i].targets.is_empty() && rules[i].target_excluded.is_empty() && rules[i].off.is_empty()
    {
        rules.remove(i);
    }
}

/// 在这个位置（域 key）关掉 / 打开自动同步的记录（#638）：关掉时记下，之后的默认值与升级不再替它打开；
/// 打开或移除这个文件夹时去掉。只动记录，目标另由调用方增删。没有规则时关掉也新建一条只有记录的规则
/// （没有目标，不建任何链）；去掉记录后规则什么都不剩就整条删除
pub fn set_auto_link_off(rules: &mut Vec<AutoLink>, source: &Path, key: &str, off: bool) {
    let source = normalize(source);
    let i = match rules.iter().position(|r| r.source == source) {
        Some(i) => i,
        None if off => {
            rules.push(AutoLink {
                source,
                targets: Vec::new(),
                target_excluded: BTreeMap::new(),
                baseline: Some(BTreeSet::new()),
                target_baselines: BTreeMap::new(),
                last_auto: BTreeMap::new(),
                off: BTreeSet::new(),
            });
            rules.len() - 1
        }
        None => return,
    };
    if off {
        rules[i].off.insert(key.to_string());
        return;
    }
    rules[i].off.remove(key);
    if rules[i].targets.is_empty() && rules[i].target_excluded.is_empty() && rules[i].off.is_empty()
    {
        rules.remove(i);
    }
}

/// 该 skill 不再自动链接到这个目标（手动清除这一格的软链时调用）。只记进这个目标的
/// 排除名单：别的位置、同位置别的 agent 照常自动补。
/// 该本体位置还没有规则时新建一条只有排除名单的规则：排除要能独立于规则存在，
/// 否则手动清除过的软链会被之后新建的规则补回来
pub fn exclude(rules: &mut Vec<AutoLink>, source: &Path, target: &str, skill: &str) {
    let source = normalize(source);
    let i = match rules.iter().position(|r| r.source == source) {
        Some(i) => i,
        None => {
            // 没有目标的规则不建任何链；baseline 等 `upsert_auto_link` 加目标时再拍
            rules.push(AutoLink {
                source,
                targets: Vec::new(),
                target_excluded: BTreeMap::new(),
                baseline: Some(BTreeSet::new()),
                target_baselines: BTreeMap::new(),
                last_auto: BTreeMap::new(),
                off: BTreeSet::new(),
            });
            rules.len() - 1
        }
    };
    rules[i]
        .target_excluded
        .entry(target.to_string())
        .or_default()
        .insert(skill.to_string());
}

/// 升级迁移：给没有 baseline 的旧规则补上本体位置当前的全部 skill 名，
/// 于是旧规则从这一刻起也只管以后新出现的。本体位置这次没扫到的先不补（可能只是暂时
/// 不在，补成空集会在它回来时把现有的全部补建），规则继续整条跳过。返回是否改动过
pub fn migrate_baselines(rules: &mut [AutoLink], sources: &[Source]) -> bool {
    let mut changed = false;
    for rule in rules.iter_mut().filter(|r| r.baseline.is_none()) {
        if let Some(names) = source_names(sources, &rule.source) {
            rule.baseline = Some(names);
            changed = true;
        }
    }
    changed
}

/// 文件夹此刻的全部子项名（读不了、不在就是空）：拍 baseline 用，宁多勿少——多记一个名字只是少链一个，
/// 少记一个就会把现有的当成新的链出去
fn names_on_disk(dir: &Path) -> BTreeSet<String> {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default()
}

/// 该本体位置当前的全部 skill 名；位置不在 `sources` 里 → None
fn source_names(sources: &[Source], source: &Path) -> Option<BTreeSet<String>> {
    find_source(sources, source).map(|s| s.skills.iter().map(|k| k.name.clone()).collect())
}

/// 解除这个目标上的排除，该 skill 重新纳入到这个目标的自动链接
pub fn include(rules: &mut [AutoLink], source: &Path, target: &str, skill: &str) {
    let Some(rule) = find_rule_mut(rules, source) else {
        return;
    };
    if let Some(names) = rule.target_excluded.get_mut(target) {
        names.remove(skill);
        if names.is_empty() {
            rule.target_excluded.remove(target);
        }
    }
}

/// 该 (本体位置, skill, 目标) 是否在某条规则的范围内（规则有这个目标，且没在这个目标上排除）
pub fn covering<'a>(
    rules: &'a [AutoLink],
    source_id: &str,
    target_id: &str,
    skill: &str,
) -> Option<&'a AutoLink> {
    rules.iter().find(|r| {
        r.source.to_string_lossy() == source_id
            && r.targets.iter().any(|t| t == target_id)
            && !r.is_excluded(target_id, skill)
    })
}

/// 规则里的 source 与 `Source.path` 都是 normalize 过的绝对路径
fn find_source<'a>(sources: &'a [Source], source: &Path) -> Option<&'a Source> {
    let source = normalize(source);
    sources.iter().find(|s| normalize(&s.path) == source)
}

fn find_rule_mut<'a>(rules: &'a mut [AutoLink], source: &Path) -> Option<&'a mut AutoLink> {
    let source = normalize(source);
    rules.iter_mut().find(|r| r.source == source)
}

/// 一格的事实（见 `Cell`）
struct Facts {
    state: CellState,
    points_to: Option<PathBuf>,
    via: Option<PathBuf>,
    /// LinkedVia：那条链接（或副本）的路径，`Cell.path` 用它；其余为 None（`Cell.path` 是这一列自己文件夹下的）
    path: Option<PathBuf>,
}

impl Facts {
    fn of(state: CellState, points_to: Option<PathBuf>) -> Self {
        Facts {
            state,
            points_to,
            via: None,
            path: None,
        }
    }
}

/// 一格的事实：状态、这一格上的软链解析后落在哪、agent 经哪个别的文件夹读到（#487）。
/// `skill_path` 是该 skill 在本体位置里的真实路径，`path` 是它在这一列自己的文件夹下的位置，
/// `others` 是这一列的 agent 还读的文件夹（`other_reads`）。
/// 先看这一列自己的文件夹；那里什么都没有时，agent 读的别的文件夹里有它也算有：
/// 原件就在那里（直接读）是 Own，那里有指向它的链接是 LinkedVia，那里有别的同名的就挡住（不再补一条，
/// 同名会出现两次）。落点在判 Foreign 的同一刻就现成，丢掉的话前端只能把提示条写成含糊的「指向别处」
fn cell_facts(
    source: &Source,
    skill_path: &Path,
    target: &Target,
    others: &[ReadDir],
    path: &Path,
    copies: &Copies,
) -> Facts {
    // 原件所在的文件夹是它直接读的（Cursor 读 `~/.claude/skills`）；比较两侧都走 real_path
    let source_real = real_path(&source.path);
    let direct = || {
        others
            .iter()
            .find(|d| d.real.is_some() && d.real == source_real)
            .map(|d| d.path.clone())
    };
    let read_directly = |dir: PathBuf| Facts {
        state: CellState::Own,
        points_to: None,
        via: Some(dir),
        path: None,
    };
    match target.linked_whole_to.as_deref() {
        // 整目录链到本体位置自己：内容经由那条目录级软链落到本体上
        Some(id) if id == source.id => return Facts::of(CellState::Linked, real_path(path)),
        // 自己的文件夹整个链到别处，但原件就在它直接读的文件夹里：它照样有，是原件格
        Some(_) => {
            return direct()
                .map(read_directly)
                .unwrap_or_else(|| Facts::of(CellState::WholeLinked, None))
        }
        None => {}
    }
    // 目标就是本体位置本身（如 agent 自己的用户级文件夹既是本体位置又是目标）：内容天然到位
    if same_real(&target.path, &source.path) {
        return Facts::of(CellState::Own, None);
    }
    let name = path.file_name().unwrap_or_default();
    let own = own_facts(skill_path, path, copies);
    match own.state {
        CellState::Missing => {
            if let Some(dir) = direct() {
                return read_directly(dir);
            }
            others
                .iter()
                .find_map(|d| {
                    let at = d.path.join(name);
                    elsewhere(skill_path, &at, copies).map(|(state, points_to)| Facts {
                        path: (state == CellState::LinkedVia).then(|| at.clone()),
                        state,
                        points_to,
                        via: Some(d.path.clone()),
                    })
                })
                .unwrap_or(own)
        }
        // 这一列自己的链接（或副本）照样是 ●，可以移除；它从别处也读得到这份原件时记下那里：这条链接是重复的
        CellState::Linked | CellState::Copied => Facts {
            via: direct().or_else(|| {
                others
                    .iter()
                    .find(|d| {
                        elsewhere(skill_path, &d.path.join(name), copies)
                            .is_some_and(|(s, _)| s == CellState::LinkedVia)
                    })
                    .map(|d| d.path.clone())
            }),
            ..own
        },
        _ => own,
    }
}

/// 这一列自己的文件夹里 `path` 那一项的状态与落点
fn own_facts(skill_path: &Path, path: &Path, copies: &Copies) -> Facts {
    match entry_kind(path) {
        EntryKind::Missing => Facts::of(CellState::Missing, None),
        // Sophia 放的副本：这份原件的是 Copied（对用户和已链一样），别的原件的同软链指向别处一样是 Foreign。
        // 落点给记录里那份原件的真实路径（原件不在了给记录的路径）
        EntryKind::Dir => match copies.at(path) {
            Some(record) => {
                let original = real_path(&record.source);
                let same = original.is_some() && original == real_path(skill_path);
                let state = if same {
                    CellState::Copied
                } else {
                    CellState::Foreign
                };
                Facts::of(state, original.or_else(|| Some(record.source.clone())))
            }
            None => Facts::of(CellState::Duplicate, None),
        },
        EntryKind::File => Facts::of(CellState::Duplicate, None),
        // 断链：real_path 解析不到，本来也没有落点
        EntryKind::Symlink(_) => match real_path(path) {
            None => Facts::of(CellState::Broken, None),
            // 比较是否同一处两侧都走 real_path：macOS 上 /var 会变成 /private/var
            Some(dest) => {
                let same = real_path(skill_path).is_some_and(|body| body == dest);
                let state = if same {
                    CellState::Linked
                } else {
                    CellState::Foreign
                };
                Facts::of(state, Some(dest))
            }
        },
    }
}

/// agent 读的别的文件夹里 `path` 那一项：指向这份原件的链接（或 Sophia 放的它的副本）是 LinkedVia；
/// 别的同名 skill（带 `SKILL.md` 的文件夹、解析到这样的文件夹的链接）挡住它；断链、文件、不带 `SKILL.md` 的
/// agent 不会加载，当没有
fn elsewhere(
    skill_path: &Path,
    path: &Path,
    copies: &Copies,
) -> Option<(CellState, Option<PathBuf>)> {
    let facts = own_facts(skill_path, path, copies);
    let loads = || real_path(path).is_some_and(|real| real.join("SKILL.md").is_file());
    match facts.state {
        CellState::Linked | CellState::Copied => Some((CellState::LinkedVia, facts.points_to)),
        CellState::Foreign | CellState::Duplicate if loads() => {
            Some((facts.state, facts.points_to))
        }
        _ => None,
    }
}

/// 目标目录里所有解析不到的软链
fn broken_links(dir: &Path) -> Vec<PlannedAction> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = rd
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
        .into_iter()
        .filter_map(|name| {
            let path = dir.join(&name);
            let EntryKind::Symlink(dest) = entry_kind(&path) else {
                return None;
            };
            if real_path(&path).is_some() {
                return None;
            }
            Some(PlannedAction {
                kind: ActionKind::BrokenLink,
                item_name: name,
                source_path: dest,
                target_path: path,
                target: dir.to_path_buf(),
            })
        })
        .collect()
}

/// 目标属于某项目且 skill 本体在该项目内 → 相对路径（随 git 走），否则绝对路径
pub fn link_style(skill_path: &Path, target: &Target) -> LinkStyle {
    match &target.scope {
        TargetScope::Project { project, .. }
            if normalize(skill_path).starts_with(normalize(project)) =>
        {
            LinkStyle::Relative
        }
        _ => LinkStyle::Absolute,
    }
}

/// 把"目标目录整体是一条指向本体位置的软链"拆成逐项链接：删软链 → 建真实目录 → 逐个 skill 加上。
/// 逐个加上与点格子同一个执行器（`sync::execute`）：一律建软链，建不了链接的自动改放副本；
/// `copies` 是副本记录所在的数据目录。
/// 前置检查不过或任一步失败即停止，已加上的保留
pub fn split_whole_link(
    target: &Target,
    source: &Source,
    copies: Option<&crate::store::Store>,
) -> SyncReport {
    let parent = target
        .path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_default();
    let action =
        |kind: ActionKind, item: &str, source_path: PathBuf, target_path: PathBuf| PlannedAction {
            kind,
            item_name: item.to_string(),
            source_path,
            target_path,
            target: parent.clone(),
        };
    let remove = action(
        ActionKind::BrokenLink,
        &whole_link_item(),
        source.path.clone(),
        target.path.clone(),
    );
    let mut entries = Vec::new();
    let is_whole_link = matches!(entry_kind(&target.path), EntryKind::Symlink(_))
        && same_real(&target.path, &source.path);
    if !is_whole_link {
        return report(vec![ReportEntry {
            action: remove,
            outcome: Outcome::Failed(crate::t!("skills.sync.notWholeLink")),
            fail_kind: None,
            detail: None,
        }]);
    }
    if let Err(e) = remove_link(&target.path) {
        let mut fail_kind = None;
        let mut detail = None;
        let outcome = io_failed(
            "remove-whole-link",
            &target.path,
            &e,
            &mut fail_kind,
            &mut detail,
        );
        return report(vec![ReportEntry {
            action: remove,
            outcome,
            fail_kind,
            detail,
        }]);
    }
    entries.push(ReportEntry {
        action: remove,
        outcome: Outcome::Removed,
        fail_kind: None,
        detail: None,
    });
    if let Err(e) = std::fs::create_dir(&target.path) {
        let mut fail_kind = None;
        let mut detail = None;
        let outcome = io_failed(
            "mkdir-target",
            &target.path,
            &e,
            &mut fail_kind,
            &mut detail,
        );
        entries.push(ReportEntry {
            action: action(
                ActionKind::Create,
                &whole_link_item(),
                source.path.clone(),
                target.path.clone(),
            ),
            outcome,
            fail_kind,
            detail,
        });
        return report(entries);
    }
    for skill in &source.skills {
        let source_path = skill.path.clone();
        let style = link_style(&source_path, target);
        let one = PlannedAction {
            kind: ActionKind::Create,
            item_name: skill.name.clone(),
            target_path: target.path.join(&skill.name),
            source_path,
            target: target.path.clone(),
        };
        let done = crate::sync::execute(std::slice::from_ref(&one), false, style, copies);
        let failed = done
            .entries
            .iter()
            .any(|e| matches!(e.outcome, Outcome::Failed(_)));
        entries.extend(done.entries);
        if failed {
            break;
        }
    }
    report(entries)
}

fn report(entries: Vec<ReportEntry>) -> SyncReport {
    SyncReport { entries }
}

/// 删一个 skill 本体前的只读体检：体量、受影响的链接、是否在 git 仓库内、删完改指到哪。
/// 只产出事实，不动文件系统；`sources` 给全部已知本体位置，`relink_to` 从里面找同名的另一处；
/// `copies` 是副本记录，这份原件记录在案的副本列进计划
pub fn plan_delete_source(
    skill: &Skill,
    sources: &[Source],
    targets: &[Target],
    copies: &Copies,
) -> DeleteSourcePlan {
    let relink_to = same_name_elsewhere(&skill.name, sources, &normalize(&skill.path));
    plan_delete(skill, relink_to, targets, copies)
}

/// 「只留这份」挪走 `drop`、留下 `keep` 的体检（issue #153）：同 `plan_delete_source`，只是指向被挪走那份的
/// 链接明确改指到留下的 `keep`——留下的可能是 agent 自己目录里的那一份，不在任何原件位置里，
/// 按原件位置找别处同名的找不到它。`keep` 已不在时没有可改指的地方
pub fn plan_keep(
    drop: &Skill,
    keep: &Path,
    targets: &[Target],
    copies: &Copies,
) -> DeleteSourcePlan {
    let keep = normalize(keep);
    let relink_to =
        (real_path(&keep).is_some() && !same_real(&keep, &normalize(&drop.path))).then_some(keep);
    plan_delete(drop, relink_to, targets, copies)
}

fn plan_delete(
    skill: &Skill,
    relink_to: Option<PathBuf>,
    targets: &[Target],
    copies: &Copies,
) -> DeleteSourcePlan {
    let path = normalize(&skill.path);
    let (entries, bytes, modified) = dir_size(&path);
    // 比较"是否同一处"两侧都要走 real_path：macOS 上 /var 会变成 /private/var
    let real = real_path(&path);
    let affected = match &real {
        // 改指后链接指向的是 relink_to，写法按它算；没有可改指的地方时链接不会被重写，
        // 拿本体自己的写法占位
        Some(real) => links_into(real, targets, relink_to.as_deref().unwrap_or(&path)),
        None => Vec::new(),
    };
    let adopt = relink_to
        .as_deref()
        .and_then(|to| adopt_into(&path, targets, to));
    let copies = match &real {
        Some(_) => copies.of(&path),
        None => Vec::new(),
    };
    // 删完各列有没有它：原件不在了；有别处同名可改指时链接、副本改指过去、原处补一条，都还在，
    // 没有时一起清掉（同 `sync::delete_source`）
    let mut gone = vec![path.clone()];
    let mut added = Vec::new();
    let moved = affected
        .iter()
        .map(|a| a.path.clone())
        .chain(copies.iter().cloned());
    if relink_to.is_some() {
        added.extend(moved);
        added.extend(adopt.iter().map(|a| a.path.clone()));
    } else {
        gone.extend(moved);
    }
    let change = availability_change(targets, &skill.name, &gone, Some(&path), &added);
    let mut moved = change.moved;
    moved.extend(change.gained.iter().cloned());
    DeleteSourcePlan {
        entries,
        bytes,
        link_dests: dests_of(&affected),
        affected,
        in_git: git_root(&path),
        adopt,
        relink_to,
        copies,
        lost: change.lost,
        gained: change.gained,
        moved,
        modified,
        path,
        move_to: None,
        ask: None,
        scan_dirs: Vec::new(),
    }
}

/// 体检时各条链接写着的目标：改指前核对仍是那一条
fn dests_of(affected: &[AffectedLink]) -> BTreeMap<PathBuf, PathBuf> {
    affected
        .iter()
        .filter_map(|link| match entry_kind(&link.path) {
            EntryKind::Symlink(dest) => Some((link.path.clone(), dest)),
            _ => None,
        })
        .collect()
}

/// 点原件格的体检结果（#481，ADR 0005）：`all` 是「全部删除」（同删原件），`only` 是「只从被点的 agent 删除」
/// （做不到时 None），`reasons` 给确认框。计划留在服务端，前端只拿 `reasons`
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CellDeletion {
    pub all: DeleteSourcePlan,
    pub only: Option<DeleteSourcePlan>,
    pub reasons: CellDeleteReasons,
}

/// 点原件格（#481，ADR 0005）的只读体检。`clicked` 是被点的那一列，原件就在它读的某个文件夹里（这里自己核对，
/// 对不上返回一句原因）；`targets` 含已安装没显示的 agent；`home` 是用户主目录（找用户级的通用仓库）。
/// - 删完别的 agent 都还读得到它（`availability_change`）：不用确认（`ask = Some(false)`），进废纸篓、给撤销；
/// - 有别的 agent 会失去它：要确认。按原因分两种名单：也直接读原件所在文件夹的、经软链接（或副本）用它的；
/// - 原件不在通用仓库里时再看「只从被点的 agent 删除」做不做得到：原件挪进同一生效范围的通用仓库
///   （`~/.agents/skills`，项目里 `<项目>/.agents/skills`），别处指向它的链接改指过去；那里已有同名同内容的就共用
///   那一份（原件进废纸篓）；那里被别的东西占着就做不到。挪完只有被点的这一列不再有它才算做得到——被点的 agent
///   自己也读通用仓库（挪过去它还在）、或有别的 agent 不读通用仓库（挪走就没了）都不给这个选项。
///
/// 点原件格是用户明确要删这一份：在不在 git 仓库里都不拦（DESIGN「删除原件」），确认与否只看会不会有人失去它
pub fn plan_delete_cell(
    skill: &Skill,
    clicked: &Target,
    sources: &[Source],
    targets: &[Target],
    home: &Path,
    copies: &Copies,
) -> Result<CellDeletion, String> {
    let path = normalize(&skill.path);
    let (Some(here), Some(real), Some(name)) = (path.parent(), real_path(&path), path.file_name())
    else {
        return Err(crate::t!("skills.sync.notThisCell"));
    };
    let reads_here = |t: &Target| {
        same_dir(&t.path, here) || other_reads(t).iter().any(|d| same_dir(&d.path, here))
    };
    if entry_kind(&path) != EntryKind::Dir || !reads_here(clicked) {
        return Err(crate::t!("skills.sync.notThisCell"));
    }
    let mut all = plan_delete_source(skill, sources, targets, copies);
    let others: Vec<&Target> = all
        .lost
        .iter()
        .filter(|id| **id != clicked.id)
        .filter_map(|id| targets.iter().find(|t| &t.id == id))
        .collect();
    let (read, link): (Vec<&Target>, Vec<&Target>) =
        others.into_iter().partition(|t| reads_here(t));
    let mut reasons = CellDeleteReasons {
        also_read: read.iter().map(|t| t.id.clone()).collect(),
        link_here: link.iter().map(|t| t.id.clone()).collect(),
        in_store: is_store(here),
        only: None,
        switch: None,
    };
    // 别处有同名原件（删完改指过去、原处补链接）：内容一样不用问；不一样要说谁会改用那一份（#481 拍板 A）
    if let Some(to) = all.relink_to.as_ref().filter(|to| !same_content(&path, to)) {
        if !all.moved.is_empty() {
            reasons.switch = Some(SwitchTo {
                agents: all.moved.clone(),
                to_store: to.parent().is_some_and(is_store),
                to: to.clone(),
            });
        }
    }
    all.ask = Some(reasons.asks());
    let mut only = None;
    if reasons.loses() && !reasons.in_store {
        let store = match &clicked.scope {
            TargetScope::Global { .. } => home.join(".agents").join("skills"),
            TargetScope::Project { project, .. } => project.join(".agents").join("skills"),
        };
        if let Some(plan) = plan_only(
            skill,
            &path,
            &real,
            &store.join(name),
            clicked,
            targets,
            copies,
        ) {
            reasons.only = Some(OnlyDelete {
                gained: plan.gained.clone(),
                share: plan.move_to.is_none(),
            });
            only = Some(plan);
        }
    }
    Ok(CellDeletion { all, only, reasons })
}

/// 「只从 `clicked` 删除」的计划：原件挪到 `spot`（通用仓库里的同名处；那里是指向原件的链接就顶替它），
/// 或那里已有同名同内容的就共用它。不在原处补链接（那会把被点的这一格又加回来）。
/// 做不到（`spot` 被别的占着、挪完不是只有被点的这一列不再有它）时 None
fn plan_only(
    skill: &Skill,
    path: &Path,
    real: &Path,
    spot: &Path,
    clicked: &Target,
    targets: &[Target],
    copies: &Copies,
) -> Option<DeleteSourcePlan> {
    let moving = match entry_kind(spot) {
        EntryKind::Missing => true,
        EntryKind::Symlink(_) if real_path(spot).as_deref() == Some(real) => true,
        _ => {
            let there = real_path(spot).filter(|r| r.is_dir() && !r.starts_with(real))?;
            if !same_content(path, &there) {
                return None;
            }
            false
        }
    };
    let mut plan = plan_delete(skill, Some(spot.to_path_buf()), targets, copies);
    plan.adopt = None;
    // 改完各列有没有它：原件不在原处了；链接、副本改指过去，挪过去的那一份也在
    let mut added: Vec<PathBuf> = plan
        .affected
        .iter()
        .map(|a| a.path.clone())
        .chain(plan.copies.iter().cloned())
        .collect();
    if moving {
        added.push(spot.to_path_buf());
        plan.move_to = Some(spot.to_path_buf());
        plan.scan_dirs = scan_dirs(targets);
    }
    let change = availability_change(
        targets,
        &skill.name,
        &[path.to_path_buf()],
        Some(path),
        &added,
    );
    if change.lost != [clicked.id.clone()] {
        return None;
    }
    plan.lost = change.lost;
    plan.gained = change.gained;
    plan.moved = change.moved;
    plan.ask = Some(true);
    Some(plan)
}

/// 是不是通用仓库（`~/.agents/skills`、`<项目>/.agents/skills`）：按路径分量比末两级
fn is_store(dir: &Path) -> bool {
    dir.ends_with(Path::new(".agents").join("skills"))
}

/// 各列应读的文件夹，记路径本身、不要求此刻存在，去重（撤销挪动前在这些文件夹里找新指过来的链接，到时再解析：
/// 挪完才建出来的文件夹也看得到，#562）
pub(crate) fn scan_dirs(targets: &[Target]) -> Vec<PathBuf> {
    let mut seen: BTreeSet<PathBuf> = BTreeSet::new();
    let mut out = Vec::new();
    for dir in targets
        .iter()
        .flat_map(|t| std::iter::once(&t.path).chain(&t.reads))
    {
        if seen.insert(real_path(dir).unwrap_or_else(|| normalize(dir))) {
            out.push(dir.clone());
        }
    }
    out
}

/// 两处内容是否一样（`treehash::content_sha`，排除 `.DS_Store` 这类杂项）；任一处读不出来按不一样。
/// 扫描时每一行同名原件都要比一次：先比文件清单与大小（`content_sizes`，不读内容），对不上就不读文件算指纹
fn same_content(a: &Path, b: &Path) -> bool {
    use crate::market::treehash::{content_sha, content_sizes};
    matches!((content_sizes(a), content_sizes(b)), (Ok(x), Ok(y)) if x == y)
        && matches!((content_sha(a), content_sha(b)), (Ok(x), Ok(y)) if x == y)
}

/// 读原件目录下 `SKILL.md` 的 YAML frontmatter 里的 `description`，只读。
///
/// 不引 yaml 依赖，逐行解析够用：frontmatter 是开头 `---` 与下一个 `---` 之间；
/// 顶格的 `description:` 一行，值支持单行（可带引号）、`|` 字面块（保留换行）、
/// `>` 折叠块（换行折成空格，空行成段）以及缩进续行的朴素多行。
/// 没有文件、没有 frontmatter、没有这个键或值为空时返回 None
pub fn read_description(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join("SKILL.md")).ok()?;
    parse_description(&text)
}

/// SKILL.md 原文 → frontmatter 的 `description`（发现页取回的原文也走这里）
pub fn parse_description(text: &str) -> Option<String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines();
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let front: Vec<&str> = lines.take_while(|l| l.trim_end() != "---").collect();
    let at = front.iter().position(|l| l.starts_with("description:"))?;
    let head = front[at]["description:".len()..].trim();
    // 这个键之后、下一个顶格键之前的缩进行（空行也算进块里）
    let body: Vec<&str> = front[at + 1..]
        .iter()
        .take_while(|l| l.trim().is_empty() || l.starts_with([' ', '\t']))
        .copied()
        .collect();
    let indent = body
        .iter()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.len() - l.trim_start().len())
        .min()
        .unwrap_or(0);
    let body: Vec<&str> = body
        .iter()
        .map(|l| {
            if l.trim().is_empty() {
                ""
            } else {
                &l[indent..]
            }
        })
        .collect();
    let value = if head.starts_with('|') {
        body.join("\n")
    } else if head.starts_with('>') || head.is_empty() {
        fold(&body)
    } else {
        let first = unquote(head);
        let rest = fold(&body);
        if rest.is_empty() {
            first.to_string()
        } else {
            format!("{first} {rest}")
        }
    };
    let value = value.trim().to_string();
    (!value.is_empty()).then_some(value)
}

/// 折叠：相邻非空行用空格接，空行成段
fn fold(lines: &[&str]) -> String {
    let mut out = String::new();
    let mut blank = false;
    for line in lines {
        if line.trim().is_empty() {
            blank = true;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blank { "\n" } else { " " });
        }
        out.push_str(line.trim());
        blank = false;
    }
    out
}

fn unquote(s: &str) -> &str {
    for q in ['"', '\''] {
        if s.len() >= 2 && s.starts_with(q) && s.ends_with(q) {
            return &s[1..s.len() - 1];
        }
    }
    s
}

/// 递归统计条目数（不含自身）、普通文件字节数，以及普通文件最新的修改时间（Unix 毫秒）。
/// 软链只当作一个条目，不跟随、不计字节、不计时间；目录自身的 mtime 不算（增删条目就会变，
/// 说的不是「内容改于何时」）。一个文件都没有、或时间读不出来时为 None
/// 同名几份里的一份的读数（DESIGN「同名原件」：`×2` 的提示框、推荐保留哪份）：
/// 文件数、最近一次修改（毫秒）、内容指纹（`treehash::content_sha`：排除 `.DS_Store` 等杂项后按 git 规则算的
/// 文件夹 tree SHA，两份一样即内容一模一样）
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCopyInfo {
    pub entries: usize,
    pub modified: Option<u64>,
    /// 读不出来（权限、坏链）时为 None：这时不说「一模一样」
    pub content: Option<String>,
}

/// 只读：不留删除计划、不碰文件
pub fn skill_copy_info(path: &Path) -> SkillCopyInfo {
    let path = normalize(path);
    let (entries, _, modified) = dir_size(&path);
    SkillCopyInfo {
        entries,
        modified,
        content: crate::market::treehash::content_sha(&path).ok(),
    }
}

/// 文件夹里普通文件最新的修改时间（Unix 毫秒；同 `dir_size`，修改生效范围的「3 天前改过」）。没有文件、读不到时为 None
pub(crate) fn newest_modified(path: &Path) -> Option<u64> {
    dir_size(path).2
}

fn dir_size(path: &Path) -> (usize, u64, Option<u64>) {
    let Ok(rd) = std::fs::read_dir(path) else {
        return (0, 0, None);
    };
    let mut entries = 0usize;
    let mut bytes = 0u64;
    let mut modified: Option<u64> = None;
    for e in rd.flatten() {
        entries += 1;
        let child = e.path();
        match entry_kind(&child) {
            EntryKind::Dir => {
                let (n, b, m) = dir_size(&child);
                entries += n;
                bytes += b;
                modified = modified.max(m);
            }
            EntryKind::File => {
                if let Ok(meta) = std::fs::symlink_metadata(&child) {
                    bytes += meta.len();
                    let ms = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as u64);
                    modified = modified.max(ms);
                }
            }
            _ => {}
        }
    }
    (entries, bytes, modified)
}

/// 各目标目录里解析后落在 `real`（本体的真实路径）之内、含它自身的软链。
/// 整目录链接的目标读进去就是本体位置本身，里面没有指向它的链接可改，跳过。
/// 每条链接的写法按「改指后要指向的本体 `dest` 与该链接所属目标」当场算：
/// 项目内的链接要保住相对写法，它随 git 走到别的机器上才仍然成立
fn links_into(real: &Path, targets: &[Target], dest: &Path) -> Vec<AffectedLink> {
    let mut out: BTreeMap<PathBuf, LinkStyle> = BTreeMap::new();
    // 各列读的全部文件夹（#487）：链接放在 agent 读的哪个文件夹里都算，不只各列自己的
    for (dir, t) in read_dirs(targets) {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in rd.flatten() {
            let link = e.path();
            if !matches!(entry_kind(&link), EntryKind::Symlink(_)) {
                continue;
            }
            // starts_with 按路径分量比较；两侧都是 real_path 的结果，同源
            if real_path(&link).is_some_and(|d| d.starts_with(real)) {
                out.entry(link).or_insert_with(|| link_style(dest, t));
            }
        }
    }
    out.into_iter()
        .map(|(path, style)| AffectedLink { path, style })
        .collect()
}

/// 原件所在目录就是某个 agent 的 skill 目录（原件格那一方，`cell_facts` 判 Own 的同一条：目标就是这个目录）时，
/// 删完在原处补一条指向 `to` 的链接，写法按那个目标算（issue #422）。整目录链接的目标经由别处读到这里，
/// 不算它自己的目录；没有哪个 agent 直接读这里时为 None
fn adopt_into(path: &Path, targets: &[Target], to: &Path) -> Option<AffectedLink> {
    let dir = path.parent()?;
    targets
        .iter()
        .find(|t| {
            t.linked_whole_to.is_none()
                && (same_real(&t.path, dir)
                    || other_reads(t).iter().any(|d| same_real(&d.path, dir)))
        })
        .map(|t| AffectedLink {
            path: path.to_path_buf(),
            style: link_style(to, t),
        })
}

/// 自下而上找 `.git`（工作树与子模块里它是文件，不是目录）。
/// `ancestors` 按路径分量逐级上走，不做字符串前缀比较
fn git_root(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|dir| !matches!(entry_kind(&dir.join(".git")), EntryKind::Missing))
        .map(Path::to_path_buf)
}

/// 别处同名、且真实存在的另一个本体；多处时取 `sources` 里的第一处
fn same_name_elsewhere(name: &str, sources: &[Source], path: &Path) -> Option<PathBuf> {
    sources
        .iter()
        .flat_map(|s| &s.skills)
        .filter(|s| s.name == name)
        .map(|s| normalize(&s.path))
        .find(|p| real_path(p).is_some() && !same_real(p, path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTree;

    /// 同名几份的读数：内容一样指纹一样（在哪个文件夹不影响），改一个字就不一样；文件数照数
    #[test]
    fn skill_copy_info_fingerprints_content() {
        let tree = TempTree::new();
        let a = tree.skill("a/.agents/skills/pdf");
        let b = tree.skill("b/other/pdf");
        let ia = skill_copy_info(&a);
        let ib = skill_copy_info(&b);
        assert!(ia.content.is_some());
        assert_eq!(ia.content, ib.content, "两份一模一样");
        assert_eq!(ia.entries, ib.entries);
        std::fs::write(b.join("SKILL.md"), "---\nname: pdf\n---\n改过\n").unwrap();
        let ib = skill_copy_info(&b);
        assert_ne!(ia.content, ib.content, "改过就不一样");
        assert!(ib.modified.is_some());
        // 不存在的文件夹：没有指纹，不说一模一样
        assert_eq!(skill_copy_info(&tree.root().join("nope")).content, None);
    }

    /// 还没有订阅记录时的扫描：自己的来源与此刻有链的来源成行
    fn scan(sources: &[Source], targets: &[Target]) -> Overview {
        super::scan(sources, targets, &Subscriptions::new(), &Copies::default())
    }

    fn make_source(path: &Path, label: &str, kind: SourceKind, skills: &[&str]) -> Source {
        let path = normalize(path);
        Source {
            id: path.to_string_lossy().into_owned(),
            label: label.into(),
            kind,
            skills: skills
                .iter()
                .map(|s| Skill {
                    name: s.to_string(),
                    path: path.join(s),
                    description: None,
                })
                .collect(),
            path,
        }
    }

    fn source(path: &Path, skills: &[&str]) -> Source {
        make_source(path, "本体", SourceKind::Universal, skills)
    }

    /// 外部位置：由 harness 目录里指向它的软链合成
    fn external_source(path: &Path, skills: &[&str]) -> Source {
        make_source(path, "外部", SourceKind::External, skills)
    }

    /// 某项目的本体仓库（属于该项目的域）
    fn store_source(path: &Path, label: &str, project: &Path, skills: &[&str]) -> Source {
        make_source(
            path,
            label,
            SourceKind::ProjectStore {
                project: normalize(project),
            },
            skills,
        )
    }

    /// 行的 (本体位置 id, skill, own)
    fn rows(page: &DomainPage) -> Vec<(String, String, bool)> {
        page.rows
            .iter()
            .map(|r| (r.source_id.clone(), r.skill.clone(), r.own))
            .collect()
    }

    fn cell(source: &Source, skill: &str, target: &Target) -> CellRef {
        CellRef {
            source_id: source.id.clone(),
            skill: skill.into(),
            target_id: target.id.clone(),
        }
    }

    fn global(harness: &str, path: &Path) -> Target {
        Target {
            reads: Vec::new(),
            id: harness.to_string(),
            label: harness.to_string(),
            path: normalize(path),
            scope: TargetScope::Global {
                harness_id: harness.to_string(),
            },
            exists: true,
            linked_whole_to: None,
            readers: Vec::new(),
            user_columns: Vec::new(),
        }
    }

    fn project(project: &Path, harness: &str, path: &Path) -> Target {
        let project = normalize(project);
        Target {
            reads: Vec::new(),
            id: format!("project:{}::{}", project.display(), harness),
            label: harness.to_string(),
            path: normalize(path),
            scope: TargetScope::Project {
                project,
                harness_id: harness.to_string(),
            },
            exists: true,
            linked_whole_to: None,
            readers: Vec::new(),
            user_columns: Vec::new(),
        }
    }

    /// 目录尚不存在的项目目标（列头标「将新建目录」的那种）
    fn absent_target(project_root: &Path, harness: &str, path: &Path) -> Target {
        Target {
            exists: false,
            ..project(project_root, harness, path)
        }
    }

    /// 来源是订阅单位：有一条链就算订阅，它的全部 skill 成行，没链的是 Missing
    #[test]
    fn rows_are_own_skills_plus_every_skill_of_linked_sources() {
        let tree = TempTree::new();
        let universal = tree.dir("universal"); // 全局自有：a, b
        let proj_root = tree.dir("proj");
        let store = tree.dir("proj/.agents/skills"); // 项目自有：c, d
        for s in ["a", "b"] {
            tree.dir(&format!("universal/{s}"));
        }
        for s in ["c", "d"] {
            tree.dir(&format!("proj/.agents/skills/{s}"));
        }
        let claude_global = tree.dir("home/.claude/skills");
        let claude_proj = tree.dir("proj/.claude/skills");
        // 项目目标里只链了 universal 的 a
        tree.link(&claude_proj.join("a"), &universal.join("a"));
        let sources = vec![
            source(&universal, &["a", "b"]),
            store_source(&store, "proj", &proj_root, &["c", "d"]),
        ];
        let targets = vec![
            global("claude-code", &claude_global),
            project(&proj_root, "claude-code", &claude_proj),
        ];
        let ov = scan(&sources, &targets);
        let glob = &ov.domains[0];
        assert_eq!(
            rows(glob),
            vec![
                (sources[0].id.clone(), "a".into(), true),
                (sources[0].id.clone(), "b".into(), true)
            ]
        );
        let proj = &ov.domains[1];
        // 项目域：自有 c、d 全部成行；universal 链了 a 就算订阅，没链的 b 也成行
        assert_eq!(
            rows(proj),
            vec![
                (sources[0].id.clone(), "a".into(), false),
                (sources[0].id.clone(), "b".into(), false),
                (sources[1].id.clone(), "c".into(), true),
                (sources[1].id.clone(), "d".into(), true),
            ]
        );
        assert_eq!(proj.rows[0].cells[0].state, CellState::Linked);
        assert_eq!(proj.rows[1].cells[0].state, CellState::Missing);
    }

    #[test]
    fn target_that_is_the_source_itself_is_own() {
        let tree = TempTree::new();
        let custom = tree.dir("ap/custom");
        tree.dir("ap/custom/x");
        let sources = vec![source(&custom, &["x"])];
        let targets = vec![global("agent-x", &custom)];
        let ov = scan(&sources, &targets);
        assert_eq!(ov.domains[0].rows[0].cells[0].state, CellState::Own);
    }

    /// AC9：在助手自己的域里补齐，只写它自己的目录
    #[test]
    fn per_agent_column_writes_only_its_own_dir() {
        let t = TempTree::new();
        let store = t.dir("store");
        t.dir("store/x");
        let root_a = t.dir("agents/a");
        let a = t.dir("agents/a/skills");
        let b = t.dir("agents/b/skills");
        let s = source(&store, &["x"]);
        let only_a = project(&root_a, "agent-x", &a);
        let acts = propose_links(
            std::slice::from_ref(&s),
            std::slice::from_ref(&only_a),
            &[cell(&s, "x", &only_a)],
        );
        assert_eq!(acts.len(), 1);
        assert_eq!(acts[0].target_path, a.join("x"));
        assert!(!b.join("x").exists());
    }

    #[test]
    fn broken_links_are_skipped_inside_whole_linked_targets() {
        let t = TempTree::new();
        let gone = t.root().join("gone");
        let store = t.dir("store");
        t.dir("store/a1");
        t.link(&store.join("rotten"), &gone);
        let g = t.dir("global");
        t.link(&g.join("dead"), &gone);
        let proj = t.dir("proj");
        t.dir("proj/.claude");
        let proj_target = proj.join(".claude/skills");
        t.link(&proj_target, &store);

        let s = make_source(&store, "自有", SourceKind::Universal, &["a1"]);
        let gt = global("claude-code", &g);
        let mut pt = project(&proj, "claude-code", &proj_target);
        pt.linked_whole_to = Some(s.id.clone());
        let o = scan(std::slice::from_ref(&s), &[gt, pt]);

        assert_eq!(
            o.domains[0]
                .broken
                .iter()
                .map(|a| a.item_name.clone())
                .collect::<Vec<_>>(),
            vec!["dead".to_string()]
        );
        // 整目录链接的目标读进去就是本体位置，清理会删到本体位置里
        assert!(o.domains[1].broken.is_empty());
    }

    /// AC1 / AC6：目录不存在的目标照常成列，其格为 Missing；坏链只扫已存在的目标；
    /// 目录建出来后同一列的链接状态照常
    #[test]
    fn scan_lists_targets_whose_dir_is_absent_as_missing_columns() {
        let t = TempTree::new();
        let store = t.dir("store");
        t.dir("store/a");
        let proj = t.dir("proj");
        let claude = t.dir("proj/.claude/skills");
        t.link(&claude.join("rotten"), &t.root().join("gone"));
        let absent = proj.join(".agents/skills");

        let s = store_source(&store, "proj", &proj, &["a"]);
        let here = project(&proj, "claude-code", &claude);
        let not_yet = absent_target(&proj, "codex", &absent);
        let ids = |ts: &[Target]| ts.iter().map(|t| t.id.clone()).collect::<Vec<_>>();

        let ov = scan(std::slice::from_ref(&s), &[here.clone(), not_yet.clone()]);
        assert_eq!(ov.domains.len(), 1);
        let page = &ov.domains[0];
        // 两个目标都成列
        assert_eq!(
            ids(&page.targets),
            vec![here.id.clone(), not_yet.id.clone()]
        );
        assert_eq!(page.rows.len(), 1);
        assert_eq!(
            page.rows[0]
                .cells
                .iter()
                .map(|c| c.target_id.clone())
                .collect::<Vec<_>>(),
            vec![here.id.clone(), not_yet.id.clone()]
        );
        // 目录不存在的那格自然是 Missing
        assert_eq!(page.rows[0].cells[0].state, CellState::Missing);
        assert_eq!(page.rows[0].cells[1].state, CellState::Missing);
        // 坏链只扫已存在的目标
        assert_eq!(
            page.broken
                .iter()
                .map(|a| a.item_name.clone())
                .collect::<Vec<_>>(),
            vec!["rotten".to_string()]
        );
        // 扫描不许把目录建出来
        assert_eq!(entry_kind(&absent), EntryKind::Missing);

        // 补齐后目录已建：下一轮同一列的链接状态照常
        std::fs::create_dir_all(&absent).unwrap();
        t.link(&absent.join("a"), &store.join("a"));
        let ov = scan(
            std::slice::from_ref(&s),
            &[here.clone(), project(&proj, "codex", &absent)],
        );
        let page = &ov.domains[0];
        assert_eq!(
            ids(&page.targets),
            vec![here.id.clone(), not_yet.id.clone()]
        );
        assert_eq!(page.rows[0].cells[1].state, CellState::Linked);
    }

    /// R3 / 设计 §1：目录不存在的目标也能生成 Create；`exists == false` 的目标不产出 Unlink
    #[test]
    fn propose_links_covers_absent_dirs_while_unlinks_skip_them() {
        let t = TempTree::new();
        let store = t.dir("store");
        t.dir("store/a");
        let proj = t.dir("proj");
        let absent = proj.join(".agents/skills");
        let s = store_source(&store, "proj", &proj, &["a"]);
        let not_yet = absent_target(&proj, "codex", &absent);

        // 选中一个目录尚不存在的格 → 照常生成 Create
        let acts = propose_links(
            std::slice::from_ref(&s),
            std::slice::from_ref(&not_yet),
            &[cell(&s, "a", &not_yet)],
        );
        assert_eq!(acts.len(), 1);
        assert_eq!(acts[0].kind, ActionKind::Create);
        assert_eq!(acts[0].target, absent);
        assert_eq!(acts[0].target_path, absent.join("a"));
        assert_eq!(entry_kind(&absent), EntryKind::Missing);

        // 目录在两次扫描之间被建了出来、里面已有链接：过期的 exists == false 仍不产出删链动作
        std::fs::create_dir_all(&absent).unwrap();
        t.link(&absent.join("a"), &store.join("a"));
        assert!(propose_unlinks(
            std::slice::from_ref(&s),
            std::slice::from_ref(&not_yet),
            &[cell(&s, "a", &not_yet)],
            &Copies::default(),
            UnlinkScope::Own,
        )
        .is_empty());
        // 同一个目标标成已存在就照常产出
        let now = project(&proj, "codex", &absent);
        let acts = propose_unlinks(
            std::slice::from_ref(&s),
            std::slice::from_ref(&now),
            &[cell(&s, "a", &now)],
            &Copies::default(),
            UnlinkScope::Own,
        );
        assert_eq!(acts.len(), 1);
        assert_eq!(acts[0].kind, ActionKind::Unlink);
    }

    #[test]
    fn propose_links_creates_only_missing_cells_even_for_rows_not_in_the_page() {
        let tree = TempTree::new();
        let universal = tree.dir("universal");
        for s in ["a", "b", "c", "d"] {
            tree.dir(&format!("universal/{s}"));
        }
        let claude = tree.dir("home/.claude/skills");
        let codex = tree.dir("home/.codex/skills");
        tree.dir("home/.claude/skills/b"); // Duplicate
        tree.link(&claude.join("c"), &tree.dir("elsewhere")); // Foreign
        let proj_root = tree.dir("proj");
        let proj_store = tree.dir("proj/.agents/skills");
        tree.dir("proj/.agents/skills/p");
        let proj_claude = tree.dir("proj/.claude/skills");
        let sources = vec![
            source(&universal, &["a", "b", "c", "d"]),
            store_source(&proj_store, "proj", &proj_root, &["p"]),
        ];
        let targets = vec![
            global("claude-code", &claude),
            global("codex", &codex),
            project(&proj_root, "claude-code", &proj_claude),
        ];
        let cells = vec![
            cell(&sources[0], "a", &targets[0]),   // Missing → Create
            cell(&sources[0], "a", &targets[1]),   // Missing → Create
            cell(&sources[0], "b", &targets[0]),   // Duplicate：忽略
            cell(&sources[0], "b", &targets[1]),   // Missing → Create
            cell(&sources[0], "c", &targets[0]),   // Foreign：忽略
            cell(&sources[0], "a", &targets[0]),   // 重复格：去重
            cell(&sources[0], "d", &targets[2]),   // 引入场景：项目页里没有这行
            cell(&sources[0], "zzz", &targets[0]), // skill 不存在：忽略
            CellRef {
                source_id: sources[0].id.clone(),
                skill: "a".into(),
                target_id: "nope".into(),
            }, // 目标不存在：忽略
        ];
        let mut paths: Vec<PathBuf> = propose_links(&sources, &targets, &cells)
            .into_iter()
            .inspect(|a| assert_eq!(a.kind, ActionKind::Create))
            .map(|a| a.target_path)
            .collect();
        paths.sort();
        let mut expect = vec![
            claude.join("a"),
            codex.join("a"),
            codex.join("b"),
            proj_claude.join("d"),
        ];
        expect.sort();
        assert_eq!(paths, expect);
    }

    #[test]
    fn propose_unlinks_targets_only_real_links_outside_whole_linked_dirs() {
        let tree = TempTree::new();
        let universal = tree.dir("universal");
        for s in ["a", "b"] {
            tree.dir(&format!("universal/{s}"));
        }
        let claude = tree.dir("home/.claude/skills");
        tree.link(&claude.join("a"), &universal.join("a")); // Linked
                                                            // b 缺失
        let whole = tree.dir("home/.cursor").join("skills");
        tree.link(&whole, &universal); // 整目录链接
        let sources = vec![source(&universal, &["a", "b"])];
        let mut whole_t = global("cursor", &whole);
        whole_t.linked_whole_to = Some(sources[0].id.clone());
        let own_t = global("agent-x", &universal); // Own
        let targets = vec![global("claude-code", &claude), whole_t, own_t];
        // a、b 在三个目标上的全部 6 格
        let mut cells: Vec<CellRef> = Vec::new();
        for skill in ["a", "b"] {
            for t in &targets {
                cells.push(cell(&sources[0], skill, t));
            }
        }
        let acts = propose_unlinks(
            &sources,
            &targets,
            &cells,
            &Copies::default(),
            UnlinkScope::Own,
        );
        assert_eq!(acts.len(), 1);
        assert_eq!(acts[0].kind, ActionKind::Unlink);
        assert_eq!(acts[0].target_path, claude.join("a"));
        assert_eq!(acts[0].source_path, universal.join("a"));
    }

    /// 自动执行真正建上的链按位置记成最近一次；没建上的（原地已有、失败、别的来源）不算，
    /// 一格没建上的执行不覆盖上一次
    #[test]
    fn record_auto_runs_counts_created_links_per_domain_and_keeps_last_when_idle() {
        let tree = TempTree::new();
        let universal = tree.dir("universal");
        let other = tree.dir("other");
        for s in ["a", "b"] {
            tree.dir(&format!("universal/{s}"));
        }
        tree.dir("other/z");
        let proj = tree.dir("work/app");
        let claude = tree.dir("home/.claude/skills");
        let codex = tree.dir("work/app/.codex/skills");
        // claude 里原地已有一份 b：这一格不是 Missing，不建
        tree.dir("home/.claude/skills/b");
        let targets = vec![
            global("claude-code", &claude),
            project(&proj, "codex", &codex),
        ];
        let mut sources = vec![source(&universal, &["a", "b"]), source(&other, &["z"])];
        let target_ids = [targets[0].id.clone(), targets[1].id.clone()];
        let mut rules = Vec::new();
        upsert_auto_link(&mut rules, &[], &universal, &target_ids);
        // 这里要的是「a、b 都是建规则之后才出现的」：baseline 按磁盘拍会记下它们，改回空
        rules[0].baseline = Some(BTreeSet::new());

        let run = |sources: &[Source], rules: &[AutoLink]| {
            let cells = auto_link_cells(sources, &targets, rules);
            let actions = propose_links(sources, &targets, &cells);
            crate::sync::execute(&actions, false, LinkStyle::Absolute, None)
        };
        let mut report = run(&sources, &rules);
        assert_eq!(report.entries.len(), 3);
        // 别的来源（没有规则）建上的、失败的都不算到这条规则上
        report.entries.push(ReportEntry {
            action: PlannedAction {
                kind: ActionKind::Create,
                item_name: "z".into(),
                source_path: normalize(&other).join("z"),
                target_path: claude.join("z"),
                target: normalize(&claude),
            },
            outcome: Outcome::Created,
            fail_kind: None,
            detail: None,
        });
        report.entries.push(ReportEntry {
            action: report.entries[0].action.clone(),
            outcome: Outcome::Failed("不能写".into()),
            fail_kind: None,
            detail: None,
        });
        assert!(record_auto_runs(
            &mut rules, &sources, &targets, &report, 100
        ));
        assert_eq!(
            rules[0].last_auto,
            BTreeMap::from([
                ("global".to_string(), AutoRun { at: 100, added: 1 }),
                (project_key(&proj), AutoRun { at: 100, added: 2 }),
            ])
        );
        assert_eq!(rules.len(), 1);

        // 再跑一轮什么都没缺：不改，上一次的记录留着
        let idle = run(&sources, &rules);
        assert!(idle.entries.is_empty());
        assert!(!record_auto_runs(
            &mut rules, &sources, &targets, &idle, 200
        ));
        assert_eq!(rules[0].last_auto[&project_key(&proj)].at, 100);

        // 来源里新出现一个：两处各加上一个，时间换成这一次
        tree.dir("universal/c");
        sources[0] = source(&universal, &["a", "b", "c"]);
        let next = run(&sources, &rules);
        assert!(record_auto_runs(&mut rules, &sources, &targets, &next, 300));
        assert_eq!(
            rules[0].last_auto,
            BTreeMap::from([
                ("global".to_string(), AutoRun { at: 300, added: 1 }),
                (project_key(&proj), AutoRun { at: 300, added: 1 }),
            ])
        );
    }

    #[test]
    fn auto_link_cells_expands_rules_and_skips_excluded_missing_source_or_target() {
        let tree = TempTree::new();
        let universal = tree.dir("universal");
        for s in ["a", "b", "c"] {
            tree.dir(&format!("universal/{s}"));
        }
        let claude = tree.dir("home/.claude/skills");
        let codex = tree.dir("home/.codex/skills");
        let sources = vec![source(&universal, &["a", "b", "c"])];
        let targets = vec![global("claude-code", &claude), global("codex", &codex)];
        let rules = vec![
            AutoLink {
                source: normalize(&universal),
                // "nope" 目标不存在：跳过
                targets: vec!["claude-code".into(), "nope".into()],
                target_excluded: BTreeMap::from([(
                    "claude-code".to_string(),
                    BTreeSet::from(["b".to_string()]),
                )]),
                baseline: Some(BTreeSet::new()),
                target_baselines: BTreeMap::new(),
                last_auto: BTreeMap::new(),
                off: BTreeSet::new(),
            },
            // 本体位置不存在：整条跳过
            AutoLink {
                source: tree.root().join("gone"),
                targets: vec!["codex".into()],
                target_excluded: BTreeMap::new(),
                baseline: Some(BTreeSet::new()),
                target_baselines: BTreeMap::new(),
                last_auto: BTreeMap::new(),
                off: BTreeSet::new(),
            },
        ];
        let cells = auto_link_cells(&sources, &targets, &rules);
        assert_eq!(
            cells,
            vec![
                cell(&sources[0], "a", &targets[0]),
                cell(&sources[0], "c", &targets[0]),
            ]
        );
        // 只对缺失的格建链
        tree.link(&claude.join("a"), &universal.join("a"));
        let acts = propose_links(&sources, &targets, &cells);
        assert_eq!(acts.len(), 1);
        assert_eq!(acts[0].target_path, claude.join("c"));
    }

    #[test]
    fn rule_maintenance_upserts_removes_and_toggles_exclusions() {
        let mut rules: Vec<AutoLink> = Vec::new();
        let source = PathBuf::from("/a/skills");
        let dotted = PathBuf::from("/a/./skills/"); // 同一处的非归一化写法
        upsert_auto_link(&mut rules, &[], &source, &["claude-code".into()]);
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].source, source);
        // 同 source 合并目标，不重复
        upsert_auto_link(
            &mut rules,
            &[],
            &dotted,
            &["claude-code".into(), "codex".into()],
        );
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].targets, vec!["claude-code", "codex"]);

        exclude(&mut rules, &dotted, "codex", "x");
        assert!(rules[0].is_excluded("codex", "x"));
        // 只记在这个目标上
        assert!(!rules[0].is_excluded("claude-code", "x"));
        // upsert 不动排除名单
        upsert_auto_link(&mut rules, &[], &source, &["cursor".into()]);
        assert!(rules[0].is_excluded("codex", "x"));
        assert!(covering(&rules, "/a/skills", "codex", "x").is_none());
        assert!(covering(&rules, "/a/skills", "claude-code", "x").is_some());
        assert!(covering(&rules, "/a/skills", "codex", "y").is_some());
        assert!(covering(&rules, "/a/skills", "nope", "y").is_none());
        assert!(covering(&rules, "/other", "codex", "y").is_none());

        // 在别的目标上 include 不解除这个目标的排除
        include(&mut rules, &dotted, "claude-code", "x");
        assert!(rules[0].is_excluded("codex", "x"));
        include(&mut rules, &dotted, "codex", "x");
        // 空了不留键
        assert!(rules[0].target_excluded.is_empty());
        assert!(covering(&rules, "/a/skills", "codex", "x").is_some());

        // 别的 source 不受影响；它没有规则，exclude 会新建一条只有排除名单的
        exclude(&mut rules, Path::new("/other"), "codex", "x");
        assert!(rules[0].target_excluded.is_empty());
        assert_eq!(rules.len(), 2);
        assert!(rules[1].targets.is_empty());
        assert!(rules[1].is_excluded("codex", "x"));
        remove_auto_link(&mut rules, Path::new("/other"));
        assert_eq!(rules.len(), 1);
        remove_auto_link(&mut rules, &dotted);
        assert!(rules.is_empty());
    }

    #[test]
    fn remove_auto_link_targets_trims_and_drops_the_emptied_rule() {
        let mut rules: Vec<AutoLink> = Vec::new();
        let source = PathBuf::from("/a/skills");
        let dotted = PathBuf::from("/a/./skills/"); // 同一处的非归一化写法
        upsert_auto_link(
            &mut rules,
            &[],
            &source,
            &["claude-code".into(), "codex".into(), "cursor".into()],
        );

        // source 不匹配：无事发生
        remove_auto_link_targets(&mut rules, Path::new("/other"), &["codex".into()]);
        assert_eq!(rules[0].targets, vec!["claude-code", "codex", "cursor"]);

        // 只去掉本次给的目标，其余保留
        remove_auto_link_targets(&mut rules, &dotted, &["codex".into(), "none".into()]);
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].targets, vec!["claude-code", "cursor"]);

        // 去空 → 整条规则删除
        remove_auto_link_targets(
            &mut rules,
            &source,
            &["claude-code".into(), "cursor".into()],
        );
        assert!(rules.is_empty());
    }

    /// 排除名单非空时，目标去空也要保住整条规则，否则排除记录会一起丢掉
    #[test]
    fn remove_auto_link_targets_keeps_a_rule_that_still_excludes_something() {
        let mut rules: Vec<AutoLink> = Vec::new();
        let source = PathBuf::from("/a/skills");
        upsert_auto_link(&mut rules, &[], &source, &["codex".into()]);
        exclude(&mut rules, &source, "codex", "x");

        remove_auto_link_targets(&mut rules, &source, &["codex".into()]);
        assert_eq!(rules.len(), 1);
        assert!(rules[0].targets.is_empty());
        assert!(rules[0].is_excluded("codex", "x"));

        // 排除名单也清空后才真正删除
        include(&mut rules, &source, "codex", "x");
        remove_auto_link_targets(&mut rules, &source, &["codex".into()]);
        assert!(rules.is_empty());
    }

    /// 真实目录里读本体位置（手动添加的位置），与界面上扫描走同一条 `discovery::sources`
    fn scan_sources(tree: &TempTree, dir: &Path) -> Vec<Source> {
        let env = crate::discovery::Env {
            apps: Vec::new(),
            home: tree.dir("home"),
            vars: Default::default(),
        };
        crate::discovery::sources(&env, &[], &[], &[dir.to_path_buf()])
    }

    /// 本轮会真的建的链：规则展开 → 只对 Missing 建链
    fn auto_actions(tree: &TempTree, dir: &Path, t: &Target, rules: &[AutoLink]) -> Vec<String> {
        let sources = scan_sources(tree, dir);
        let targets = vec![t.clone()];
        let cells = auto_link_cells(&sources, &targets, rules);
        propose_links(&sources, &targets, &cells)
            .into_iter()
            .map(|a| a.item_name)
            .collect()
    }

    /// 规则只管以后新出现的：建规则时已有的不补建；新增的建；排除照旧；删了重建会重拍 baseline
    #[test]
    fn auto_link_rule_only_covers_skills_that_appear_after_it() {
        let tree = TempTree::new();
        let store = tree.dir("store");
        tree.skill("store/a");
        tree.skill("store/b");
        let claude = tree.dir("home/.claude/skills");
        let t = global("claude-code", &claude);
        let mut rules: Vec<AutoLink> = Vec::new();

        upsert_auto_link(
            &mut rules,
            &scan_sources(&tree, &store),
            &store,
            std::slice::from_ref(&t.id),
        );
        assert_eq!(
            rules[0].baseline,
            Some(BTreeSet::from(["a".to_string(), "b".to_string()]))
        );
        // 已有的 a、b 不建链
        assert!(auto_actions(&tree, &store, &t, &rules).is_empty());

        // 新出现的 c 建，且只建它
        tree.skill("store/c");
        let acts = auto_actions(&tree, &store, &t, &rules);
        assert_eq!(acts, vec!["c"]);
        tree.link(&claude.join("c"), &store.join("c"));

        // 并入目标不重拍 baseline
        upsert_auto_link(
            &mut rules,
            &scan_sources(&tree, &store),
            &store,
            &["codex".into()],
        );
        assert!(!rules[0].baseline.as_ref().unwrap().contains("c"));

        // 排除名单照旧生效
        tree.skill("store/d");
        exclude(&mut rules, &store, &t.id, "d");
        assert!(auto_actions(&tree, &store, &t, &rules).is_empty());

        // 删掉规则再建：baseline 重拍成此刻的全部
        remove_auto_link(&mut rules, &store);
        tree.skill("store/e");
        upsert_auto_link(
            &mut rules,
            &scan_sources(&tree, &store),
            &store,
            std::slice::from_ref(&t.id),
        );
        assert_eq!(
            rules[0].baseline,
            Some(["a", "b", "c", "d", "e"].map(String::from).into())
        );
        assert!(auto_actions(&tree, &store, &t, &rules).is_empty());
        tree.skill("store/f");
        assert_eq!(auto_actions(&tree, &store, &t, &rules), vec!["f"]);
    }

    /// 只剩排除名单的规则（exclude 先于规则建出来的）加上目标时才算建规则，这时拍 baseline
    #[test]
    fn exclude_only_rule_snapshots_baseline_when_it_gains_targets() {
        let tree = TempTree::new();
        let store = tree.dir("store");
        tree.skill("store/a");
        let claude = tree.dir("home/.claude/skills");
        let t = global("claude-code", &claude);
        let mut rules: Vec<AutoLink> = Vec::new();
        exclude(&mut rules, &store, &t.id, "x");
        tree.skill("store/b");
        upsert_auto_link(
            &mut rules,
            &scan_sources(&tree, &store),
            &store,
            std::slice::from_ref(&t.id),
        );
        assert_eq!(
            rules[0].baseline,
            Some(BTreeSet::from(["a".to_string(), "b".to_string()]))
        );
        assert!(rules[0].is_excluded(&t.id, "x"));
        assert!(auto_actions(&tree, &store, &t, &rules).is_empty());
    }

    /// 规则已生效后再加的目标（另一个位置打开开关、或多勾一个 agent）也只管从那一刻起新出现的：
    /// 建规则之后出现、已经补到老目标上的 skill 不补到新目标
    #[test]
    fn target_added_to_a_live_rule_only_covers_skills_after_it_joined() {
        let tree = TempTree::new();
        let store = tree.dir("store");
        tree.skill("store/a");
        let claude = tree.dir("home/.claude/skills");
        let proj = tree.dir("proj");
        let proj_claude = tree.dir("proj/.claude/skills");
        let g = global("claude-code", &claude);
        let p = project(&proj, "claude-code", &proj_claude);
        let both = vec![g.clone(), p.clone()];
        let run = |rules: &[AutoLink]| {
            let sources = scan_sources(&tree, &store);
            let cells = auto_link_cells(&sources, &both, rules);
            let mut out: Vec<(String, PathBuf)> = propose_links(&sources, &both, &cells)
                .into_iter()
                .map(|a| (a.item_name, a.target))
                .collect();
            out.sort();
            out
        };
        let mut rules: Vec<AutoLink> = Vec::new();
        upsert_auto_link(
            &mut rules,
            &scan_sources(&tree, &store),
            &store,
            std::slice::from_ref(&g.id),
        );
        // 建规则之后出现的 b：补到全局
        tree.skill("store/b");
        assert_eq!(run(&rules), vec![("b".to_string(), claude.clone())]);
        tree.link(&claude.join("b"), &store.join("b"));

        // 项目里打开开关：b 不补过去，整条的 baseline 不动
        upsert_auto_link(
            &mut rules,
            &scan_sources(&tree, &store),
            &store,
            std::slice::from_ref(&p.id),
        );
        assert_eq!(rules[0].baseline, Some(BTreeSet::from(["a".to_string()])));
        assert!(run(&rules).is_empty());

        // 之后新出现的 c：两处都加
        tree.skill("store/c");
        assert_eq!(
            run(&rules),
            vec![
                ("c".to_string(), claude.clone()),
                ("c".to_string(), proj_claude.clone())
            ]
        );

        // 撤掉项目的目标，它那份 baseline 一并丢掉；再打开时重拍
        remove_auto_link_targets(&mut rules, &store, std::slice::from_ref(&p.id));
        assert!(rules[0].target_baselines.is_empty());
        tree.link(&claude.join("c"), &store.join("c"));
        upsert_auto_link(
            &mut rules,
            &scan_sources(&tree, &store),
            &store,
            std::slice::from_ref(&p.id),
        );
        assert!(run(&rules).is_empty());
    }

    /// 在 A 位置手动撤掉的 skill 只在 A 不再自动添加：B 位置照常补，恢复 A 也只动 A
    #[test]
    fn excluding_at_one_location_keeps_auto_linking_elsewhere() {
        let tree = TempTree::new();
        let store = tree.dir("store");
        tree.skill("store/a");
        let pa = tree.dir("pa");
        let pa_claude = tree.dir("pa/.claude/skills");
        let pb = tree.dir("pb");
        let pb_claude = tree.dir("pb/.claude/skills");
        let a = project(&pa, "claude-code", &pa_claude);
        let b = project(&pb, "claude-code", &pb_claude);
        let both = vec![a.clone(), b.clone()];
        let run = |rules: &[AutoLink]| {
            let sources = scan_sources(&tree, &store);
            let cells = auto_link_cells(&sources, &both, rules);
            let mut out: Vec<(String, PathBuf)> = propose_links(&sources, &both, &cells)
                .into_iter()
                .map(|a| (a.item_name, a.target))
                .collect();
            out.sort();
            out
        };
        let mut rules: Vec<AutoLink> = Vec::new();
        upsert_auto_link(
            &mut rules,
            &scan_sources(&tree, &store),
            &store,
            &[a.id.clone(), b.id.clone()],
        );
        // 新出现的 n 自动补到两处；用户在 A 手动撤掉它
        tree.skill("store/n");
        assert_eq!(
            run(&rules),
            vec![
                ("n".to_string(), pa_claude.clone()),
                ("n".to_string(), pb_claude.clone())
            ]
        );
        exclude(&mut rules, &store, &a.id, "n");
        assert!(!rules[0].is_excluded(&b.id, "n"));
        // A 不再补，B 照常补
        assert_eq!(run(&rules), vec![("n".to_string(), pb_claude.clone())]);
        // B 上的链之后被别的途径删掉，仍会补回来——排除只记在 A
        tree.link(&pb_claude.join("n"), &store.join("n"));
        assert!(run(&rules).is_empty());
        std::fs::remove_file(pb_claude.join("n")).unwrap();
        assert_eq!(run(&rules), vec![("n".to_string(), pb_claude.clone())]);

        // 在 B 上 include 不解除 A 的排除；在 A 上 include 才恢复
        include(&mut rules, &store, &b.id, "n");
        assert!(rules[0].is_excluded(&a.id, "n"));
        include(&mut rules, &store, &a.id, "n");
        assert_eq!(
            run(&rules),
            vec![
                ("n".to_string(), pa_claude.clone()),
                ("n".to_string(), pb_claude.clone())
            ]
        );
    }

    /// 升级前持久化的规则没有 baseline：迁移前整条不建，迁移取当前全部名字，此后只建新的
    #[test]
    fn legacy_rule_without_baseline_migrates_to_current_skills() {
        let tree = TempTree::new();
        let store = tree.dir("store");
        tree.skill("store/a");
        tree.skill("store/b");
        let claude = tree.dir("home/.claude/skills");
        let t = global("claude-code", &claude);
        let json = format!(
            r#"[{{"source":{:?},"targets":["claude-code"],"excluded":[]}}]"#,
            normalize(&store).to_string_lossy()
        );
        let mut rules: Vec<AutoLink> = serde_json::from_str(&json).unwrap();
        assert_eq!(rules[0].baseline, None);
        // 迁移前：旧规则不再补建
        assert!(auto_actions(&tree, &store, &t, &rules).is_empty());

        // 本体位置这次没扫到：不迁移
        assert!(!migrate_baselines(&mut rules, &[]));
        assert_eq!(rules[0].baseline, None);

        assert!(migrate_baselines(&mut rules, &scan_sources(&tree, &store)));
        assert_eq!(
            rules[0].baseline,
            Some(BTreeSet::from(["a".to_string(), "b".to_string()]))
        );
        // 迁移只做一次
        assert!(!migrate_baselines(&mut rules, &scan_sources(&tree, &store)));
        assert!(auto_actions(&tree, &store, &t, &rules).is_empty());
        tree.skill("store/c");
        assert_eq!(auto_actions(&tree, &store, &t, &rules), vec!["c"]);
    }

    #[test]
    fn link_style_is_relative_only_for_skills_inside_the_target_project() {
        let t = TempTree::new();
        let proj = t.dir("proj");
        let inside = source(&t.dir("proj/.agents/skills"), &["a"]);
        let outside = source(&t.dir("store"), &["a"]);
        let p = project(&proj, "claude-code", &t.dir("proj/.claude/skills"));
        let g = global("claude-code", &t.dir("g"));
        let at = |s: &Source| s.skill_path("a").unwrap().to_path_buf();
        assert_eq!(link_style(&at(&inside), &p), LinkStyle::Relative);
        assert_eq!(link_style(&at(&outside), &p), LinkStyle::Absolute);
        assert_eq!(link_style(&at(&inside), &g), LinkStyle::Absolute);
        assert_eq!(link_style(&at(&outside), &g), LinkStyle::Absolute);
    }

    #[test]
    fn external_sources_link_from_their_real_path_and_own_no_domain() {
        let t = TempTree::new();
        let ego = t.dir("opt/ego-skills");
        let browser = t.dir("opt/ego-skills/ego-browser");
        let writer = t.dir("opt/ego-skills/ego-writer");
        let claude = t.dir("home/.claude/skills");
        t.link(&claude.join("ego-browser"), &browser); // Linked
                                                       // ego-writer 目标里没有 → Missing
        let s = external_source(&ego, &["ego-browser", "ego-writer"]);
        let tg = global("claude-code", &claude);
        let sources = vec![s.clone()];
        let targets = vec![tg.clone()];

        let ov = scan(&sources, &targets);
        // 外部位置不属于任何域（own 恒为 false）；有一条链就算订阅，它的 skill 全部成行
        assert_eq!(
            rows(&ov.domains[0]),
            vec![
                (s.id.clone(), "ego-browser".into(), false),
                (s.id.clone(), "ego-writer".into(), false)
            ]
        );
        assert_eq!(ov.domains[0].rows[0].cells[0].state, CellState::Linked);

        // 没链的 ego-writer 能建链，链接指向真实路径而非 位置/名字 的拼接
        let acts = propose_links(&sources, &targets, &[cell(&s, "ego-writer", &tg)]);
        assert_eq!(acts.len(), 1);
        assert_eq!(acts[0].source_path, writer);
        assert_eq!(acts[0].target_path, claude.join("ego-writer"));

        // 自动同步不接受外部位置
        let rules = vec![AutoLink {
            source: normalize(&ego),
            targets: vec![tg.id.clone()],
            target_excluded: BTreeMap::new(),
            baseline: Some(BTreeSet::new()),
            target_baselines: BTreeMap::new(),
            last_auto: BTreeMap::new(),
            off: BTreeSet::new(),
        }];
        assert!(auto_link_cells(&sources, &targets, &rules).is_empty());
    }

    /// 整目录链到别的本体位置的目标，格是 WholeLinked（原 Unwritable，不是"目录只读"）；
    /// 链到本体位置自己的那个目标照常算 Linked
    #[test]
    fn cells_of_a_whole_linked_target_are_whole_linked() {
        let t = TempTree::new();
        let store = t.dir("store");
        t.dir("store/a");
        let other = t.dir("other");
        t.dir("other/a");
        let mine = t.root().join("mine");
        t.link(&mine, &store);
        let theirs = t.root().join("theirs");
        t.link(&theirs, &other);

        let s = source(&store, &["a"]);
        let mut mine_t = global("cursor", &mine);
        mine_t.linked_whole_to = Some(s.id.clone());
        let mut theirs_t = global("codex", &theirs);
        theirs_t.linked_whole_to = Some(normalize(&other).to_string_lossy().into_owned());
        let ov = scan(std::slice::from_ref(&s), &[mine_t, theirs_t]);
        let cells = &ov.domains[0].rows[0].cells;
        assert_eq!(cells[0].state, CellState::Linked);
        // 内容经由目录级软链落到本体上
        assert_eq!(cells[0].points_to, Some(store.join("a")));
        assert_eq!(cells[1].state, CellState::WholeLinked);
        // 链到别处的整目录：这一格根本没有指向本体的链接
        assert_eq!(cells[1].points_to, None);
        // 扫描永远不产出 ReadOnly：判定它要实际试写
        assert!(ov.domains[0]
            .rows
            .iter()
            .flat_map(|r| &r.cells)
            .all(|c| c.state != CellState::ReadOnly));
    }

    /// 提示条要说出「指向哪个本体」：Linked / Foreign 带出落点，其余状态没有落点。
    /// Broken 特别注意——`real_path` 对断链返回 None，正好没有落点可言
    #[test]
    fn cells_carry_where_the_link_resolves_to_for_linked_and_foreign_only() {
        let t = TempTree::new();
        let store = t.dir("store");
        let names = ["broken", "dup", "foreign", "linked", "missing"];
        for n in names {
            t.dir(&format!("store/{n}"));
        }
        let other_body = t.dir("other/foreign"); // 别的本体位置里的同名 skill
        let claude = t.dir("home/.claude/skills");
        t.link(&claude.join("linked"), &store.join("linked"));
        t.link(&claude.join("foreign"), &other_body); // 指向别的本体
        t.link(&claude.join("broken"), &t.root().join("gone"));
        t.dir("home/.claude/skills/dup"); // 真实目录
                                          // missing 目标里没有

        let s = source(&store, &names);
        let ov = scan(std::slice::from_ref(&s), &[global("claude-code", &claude)]);
        let at = |skill: &str| {
            let row = ov.domains[0]
                .rows
                .iter()
                .find(|r| r.skill == skill)
                .expect("行应当在");
            (row.cells[0].state, row.cells[0].points_to.clone())
        };
        assert_eq!(
            at("linked"),
            (CellState::Linked, Some(store.join("linked")))
        );
        assert_eq!(at("foreign"), (CellState::Foreign, Some(other_body)));
        assert_eq!(at("broken"), (CellState::Broken, None));
        assert_eq!(at("dup"), (CellState::Duplicate, None));
        assert_eq!(at("missing"), (CellState::Missing, None));
    }

    /// 体检只报事实：体量、指向它的链接、别处的同名本体
    #[test]
    fn plan_delete_source_counts_the_body_and_collects_links_pointing_into_it() {
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/a");
        t.file(&body, "SKILL.md"); // 1 字节
        let sub = t.dir("store/a/refs");
        t.file(&sub, "note.md"); // 1 字节
        let other = t.dir("other");
        let other_body = t.dir("other/a");
        let claude = t.dir("home/.claude/skills");
        let codex = t.dir("home/.codex/skills");
        t.link(&claude.join("a"), &body); // 指向本体
        t.link(&claude.join("a-copy"), &body); // 换了名字，仍指向本体
        t.link(&claude.join("deep"), &sub); // 指向本体内部
        t.link(&claude.join("elsewhere"), &other_body); // 指向别处：不算
        t.dir("home/.codex/skills/a"); // 真实目录：不算

        let sources = vec![source(&store, &["a"]), source(&other, &["a"])];
        let targets = vec![global("claude-code", &claude), global("codex", &codex)];
        let skill = sources[0].skills[0].clone();
        let plan = plan_delete_source(&skill, &sources, &targets, &Copies::default());

        assert_eq!(plan.path, body);
        // SKILL.md + refs + refs/note.md
        assert_eq!(plan.entries, 3);
        assert_eq!(plan.bytes, 2);
        assert_eq!(
            plan.affected,
            vec![claude.join("a"), claude.join("a-copy"), claude.join("deep")]
                .into_iter()
                .map(|path| AffectedLink {
                    path,
                    // 全局目标：改指后写绝对路径
                    style: LinkStyle::Absolute,
                })
                .collect::<Vec<_>>()
        );
        assert_eq!(plan.in_git, None);
        assert_eq!(plan.relink_to, Some(other_body));
    }

    #[test]
    fn read_description_takes_the_frontmatter_field_in_single_and_block_forms() {
        let t = TempTree::new();
        let write = |name: &str, body: &str| {
            let dir = t.dir(name);
            std::fs::write(dir.join("SKILL.md"), body).unwrap();
            dir
        };
        let single = write(
            "single",
            "---\nname: a\ndescription: Turns a codebase into an HTML course.\n---\n# body\n",
        );
        assert_eq!(
            read_description(&single).as_deref(),
            Some("Turns a codebase into an HTML course.")
        );
        let quoted = write("quoted", "---\ndescription: \"Say: hi\"\n---\n");
        assert_eq!(read_description(&quoted).as_deref(), Some("Say: hi"));
        let folded = write(
            "folded",
            "---\nname: b\ndescription: >\n  first line\n  second line\n\n  new para\nlicense: MIT\n---\n",
        );
        assert_eq!(
            read_description(&folded).as_deref(),
            Some("first line second line\nnew para")
        );
        let literal = write(
            "literal",
            "---\ndescription: |\n  line one\n  line two\n---\n",
        );
        assert_eq!(
            read_description(&literal).as_deref(),
            Some("line one\nline two")
        );
        let continued = write(
            "continued",
            "---\ndescription: starts here\n  and goes on\n---\n",
        );
        assert_eq!(
            read_description(&continued).as_deref(),
            Some("starts here and goes on")
        );
    }

    #[test]
    fn read_description_is_none_without_file_frontmatter_or_field() {
        let t = TempTree::new();
        assert_eq!(read_description(&t.dir("missing")), None);
        let no_front = t.dir("nofront");
        std::fs::write(
            no_front.join("SKILL.md"),
            "description: not in frontmatter\n",
        )
        .unwrap();
        assert_eq!(read_description(&no_front), None);
        let no_field = t.dir("nofield");
        std::fs::write(
            no_field.join("SKILL.md"),
            "---\nname: x\n---\ndescription: body\n",
        )
        .unwrap();
        assert_eq!(read_description(&no_field), None);
        let empty = t.dir("empty");
        std::fs::write(empty.join("SKILL.md"), "---\ndescription:\n---\n").unwrap();
        assert_eq!(read_description(&empty), None);
    }

    #[test]
    fn plan_delete_source_reports_the_newest_file_mtime_inside_the_body() {
        use std::time::{Duration, UNIX_EPOCH};
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/a");
        t.file(&body, "SKILL.md");
        let sub = t.dir("store/a/refs");
        t.file(&sub, "note.md");
        let set = |p: &Path, ms: u64| {
            std::fs::File::options()
                .write(true)
                .open(p)
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_millis(ms))
                .unwrap();
        };
        set(&body.join("SKILL.md"), 1_700_000_000_000);
        // 子目录里的文件更新：取它
        set(&sub.join("note.md"), 1_758_326_400_000);
        let empty = t.dir("store/b");

        let sources = vec![source(&store, &["a", "b"])];
        let plan = plan_delete_source(&sources[0].skills[0], &sources, &[], &Copies::default());
        assert_eq!(plan.modified, Some(1_758_326_400_000));
        // 目录自身的时间不算：一个文件都没有就是 None
        assert_eq!(empty, sources[0].skills[1].path);
        let plan = plan_delete_source(&sources[0].skills[1], &sources, &[], &Copies::default());
        assert_eq!(plan.modified, None);
    }

    /// 只有一处本体时没有可改指的目标，如实为 None
    #[test]
    fn plan_delete_source_has_no_relink_target_when_the_name_exists_nowhere_else() {
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/a");
        let other = t.dir("other");
        t.dir("other/b"); // 同一位置里的别的名字不算
        let gone = t.dir("gone");
        let sources = vec![
            source(&store, &["a"]),
            source(&other, &["b"]),
            // 同名但本体已不在磁盘上：不能改指过去
            source(&gone, &["a"]),
        ];
        std::fs::remove_dir_all(&gone).unwrap();
        let plan = plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &[],
            &Copies::default(),
        );
        assert_eq!(plan.path, body);
        assert_eq!(plan.relink_to, None);
        assert!(plan.affected.is_empty());
    }

    /// issue #153：某一格因「那里已有同名的」被挡住，占着的是 agent 自己目录里的真实文件夹、又不是本域任何
    /// 原件位置里的那一份——表格里没有它那一行，扫描把它单列出来（同名行抽屉的差异表要列它）。
    /// 同名的是文件、链接，或那一份本来就是某个原件位置的本体（表里有它那一行）时不列
    #[test]
    fn scan_lists_same_name_folders_in_agent_dirs_that_are_no_listed_origin() {
        let t = TempTree::new();
        let store = t.dir("home/.agents/skills");
        for n in ["docx", "own", "pdf", "xlsx"] {
            t.skill(&format!("home/.agents/skills/{n}"));
        }
        let claude = t.dir("home/.claude/skills");
        let codex = t.dir("home/.codex/skills");
        let cursor = t.dir("home/.cursor/skills");
        let claude_pdf = t.skill("home/.claude/skills/pdf"); // agent 自己的同名文件夹：列
        let codex_pdf = t.skill("home/.codex/skills/pdf"); // 另一个 agent 也有一份：各列一份
        t.file(&claude, "docx"); // 同名的是个文件：不列
        t.dir("home/.codex/skills/own"); // 不带 SKILL.md 的残留文件夹不是 skill：不列
        t.link(&claude.join("xlsx"), &store.join("xlsx")); // 链接：不列
        t.skill("home/.cursor/skills/own"); // cursor 目录也是原件位置，这一份是它的本体：表里有它那一行
        let gemini = t.root().join("home/.gemini/skills");
        t.dir("home/.gemini");
        t.link(&gemini, &codex); // gemini 的目录链到 codex 的：它那里的 pdf 与 codex 那份是同一份，不重复列

        let sources = vec![
            source(&store, &["docx", "own", "pdf", "xlsx"]),
            external_source(&cursor, &["own"]),
        ];
        let targets = vec![
            global("claude-code", &claude),
            global("codex", &codex),
            global("cursor", &cursor),
            global("gemini", &gemini),
        ];
        let ov = scan(&sources, &targets);
        let page = &ov.domains[0];
        // cursor 那一格确实是「那里已有同名的」，只是占着它的那一份在表里
        let own_row = page
            .rows
            .iter()
            .find(|r| r.skill == "own" && r.source_id == sources[0].id)
            .expect("通用仓库的 own 那一行");
        assert_eq!(own_row.cells[2].state, CellState::Duplicate);
        assert_eq!(
            page.agent_copies,
            vec![
                AgentCopy {
                    skill: "pdf".into(),
                    target_id: "claude-code".into(),
                    path: claude_pdf,
                },
                AgentCopy {
                    skill: "pdf".into(),
                    target_id: "codex".into(),
                    path: codex_pdf,
                },
            ]
        );
    }

    /// 「只留这份」留下的是 agent 自己那一份（不在任何原件位置里）：指向被删那份的链接改指到它，
    /// 不是别处同名的另一个原件位置（`plan_delete_source` 只会在原件位置里找）
    #[test]
    fn plan_keep_relinks_to_the_kept_copy_even_when_it_is_no_origin() {
        let t = TempTree::new();
        let store = t.dir("proj/.agents/skills");
        let body = t.skill("proj/.agents/skills/pdf");
        let elsewhere = t.dir("home/.agents/skills");
        t.skill("home/.agents/skills/pdf"); // 别处同名的另一个原件位置
        let claude = t.dir("proj/.claude/skills");
        let codex = t.dir("proj/.codex/skills");
        let own = t.skill("proj/.claude/skills/pdf"); // Claude Code 自己的那一份
        t.link(&codex.join("pdf"), &body);
        let sources = [source(&store, &["pdf"]), source(&elsewhere, &["pdf"])];
        let targets = vec![global("claude-code", &claude), global("codex", &codex)];

        let plan = plan_keep(&sources[0].skills[0], &own, &targets, &Copies::default());
        assert_eq!(plan.path, body);
        assert_eq!(plan.relink_to.as_deref(), Some(own.as_path()));
        assert_eq!(
            plan.affected,
            vec![AffectedLink {
                path: codex.join("pdf"),
                style: LinkStyle::Absolute,
            }]
        );

        // 反过来：留通用仓库那份、挪走 Claude Code 自己的那一份——指向它的链接改指到通用仓库那份
        t.link(&codex.join("pdf-alias"), &own);
        let drop = Skill {
            name: "pdf".into(),
            path: own.clone(),
            description: None,
        };
        let plan = plan_keep(&drop, &body, &targets, &Copies::default());
        assert_eq!(plan.path, own);
        assert_eq!(plan.relink_to.as_deref(), Some(body.as_path()));
        assert_eq!(
            plan.affected,
            vec![AffectedLink {
                path: codex.join("pdf-alias"),
                style: LinkStyle::Absolute,
            }]
        );

        // 留下的那份已不在：没有可改指的地方（同 `plan_delete_source` 找不到别处时）
        let gone = t.root().join("gone/pdf");
        assert_eq!(
            plan_keep(&drop, &gone, &targets, &Copies::default()).relink_to,
            None
        );
    }

    /// issue #422：被删 / 被淘汰的那份在某个 agent 自己的目录里（原件格那一方）、别处还有同名的一份时，
    /// 计划在原处补一条指向留下那份的链接（`adopt`），这个 agent 删完接着能用；
    /// 别处没有同名、或原件所在目录不是任何 agent 的目录时不补
    #[test]
    fn plan_adopts_the_kept_copy_into_the_agent_dir_of_the_dropped_one() {
        let t = TempTree::new();
        let agents = t.dir("home/.agents/skills");
        let kept = t.skill("home/.agents/skills/defuddle");
        let claude = t.dir("home/.claude/skills");
        let own = t.skill("home/.claude/skills/defuddle"); // Claude Code 自己目录里的那一份
        let codex = t.dir("home/.codex/skills");
        let sources = [
            source(&agents, &["defuddle"]),
            source(&claude, &["defuddle"]),
        ];
        let targets = vec![global("claude-code", &claude), global("codex", &codex)];
        let adopt = Some(AffectedLink {
            path: own.clone(),
            style: LinkStyle::Absolute,
        });

        // 删除原件：在 Claude Code 那份上删
        let plan = plan_delete_source(
            &sources[1].skills[0],
            &sources,
            &targets,
            &Copies::default(),
        );
        assert_eq!(plan.relink_to.as_deref(), Some(kept.as_path()));
        assert_eq!(plan.adopt, adopt);

        // 只留 ~/.agents 那份
        let plan = plan_keep(&sources[1].skills[0], &kept, &targets, &Copies::default());
        assert_eq!(plan.adopt, adopt);

        // 反过来删 ~/.agents 那份：没有哪个 agent 直接读 ~/.agents/skills，不补
        let plan = plan_delete_source(
            &sources[0].skills[0],
            &sources,
            &targets,
            &Copies::default(),
        );
        assert_eq!(plan.relink_to.as_deref(), Some(own.as_path()));
        assert_eq!(plan.adopt, None);

        // 别处没有同名：没有可改用的，不补
        let alone = [source(&claude, &["defuddle"])];
        let plan = plan_delete_source(&alone[0].skills[0], &alone, &targets, &Copies::default());
        assert_eq!(plan.relink_to, None);
        assert_eq!(plan.adopt, None);
    }

    /// git 仓库内的本体要报出仓库根：`.git` 是目录（常规仓库）或文件（工作树 / 子模块）都算
    #[test]
    fn plan_delete_source_finds_the_git_root_above_the_body() {
        let t = TempTree::new();
        let repo = t.dir("repo");
        t.dir("repo/.git");
        let store = t.dir("repo/.agents/skills");
        t.dir("repo/.agents/skills/a");
        let wt = t.dir("wt");
        t.file(&wt, ".git"); // 工作树里 .git 是文件
        let wt_store = t.dir("wt/skills");
        t.dir("wt/skills/a");
        let loose = t.dir("loose");
        t.dir("loose/a");

        let inside = source(&store, &["a"]);
        let worktree = source(&wt_store, &["a"]);
        let outside = source(&loose, &["a"]);
        let plan =
            |s: &Source| plan_delete_source(&s.skills[0].clone(), &[], &[], &Copies::default());
        assert_eq!(plan(&inside).in_git, Some(repo));
        assert_eq!(plan(&worktree).in_git, Some(wt));
        assert_eq!(plan(&outside).in_git, None);
    }

    #[cfg(unix)]
    #[test]
    fn split_whole_link_replaces_directory_link_with_per_skill_links() {
        let t = TempTree::new();
        let store = t.dir("store");
        t.dir("store/a");
        let b = t.dir("store/b");
        t.file(&b, "SKILL.md");
        let proj = t.dir("proj");
        t.dir("proj/.claude");
        let tgt = proj.join(".claude/skills");
        t.link(&tgt, &store);
        let s = source(&store, &["a", "b"]);
        let mut target = project(&proj, "claude-code", &tgt);
        target.linked_whole_to = Some(s.id.clone());
        let r = split_whole_link(&target, &s, None);
        assert_eq!(r.entries.len(), 3);
        assert_eq!(r.entries[0].action.kind, ActionKind::BrokenLink);
        assert_eq!(r.entries[0].action.item_name, whole_link_item());
        assert_eq!(r.entries[0].outcome, Outcome::Removed);
        assert!(r.entries[1..]
            .iter()
            .all(|e| e.action.kind == ActionKind::Create && e.outcome == Outcome::Created));
        assert_eq!(entry_kind(&tgt), EntryKind::Dir);
        assert_eq!(
            entry_kind(&tgt.join("a")),
            EntryKind::Symlink(store.join("a"))
        );
        assert!(same_real(&tgt.join("b"), &b));
        // 本体位置内容不变
        assert_eq!(entry_kind(&store.join("a")), EntryKind::Dir);
        assert!(store.join("b/SKILL.md").is_file());
        assert_eq!(std::fs::read_dir(&store).unwrap().count(), 2);
    }

    #[test]
    fn split_whole_link_refuses_real_directory() {
        let t = TempTree::new();
        let store = t.dir("store");
        t.dir("store/a");
        let tgt = t.dir("tgt");
        let s = source(&store, &["a"]);
        let target = global("claude-code", &tgt);
        let r = split_whole_link(&target, &s, None);
        assert_eq!(r.entries.len(), 1);
        assert_eq!(
            r.entries[0].outcome,
            Outcome::Failed("目标不是指向这份原件的整个文件夹软链接".into())
        );
        assert_eq!(entry_kind(&tgt), EntryKind::Dir);
        assert_eq!(std::fs::read_dir(&tgt).unwrap().count(), 0);
    }

    #[test]
    fn split_whole_link_refuses_link_to_another_place() {
        let t = TempTree::new();
        let store = t.dir("store");
        t.dir("store/a");
        let elsewhere = t.dir("elsewhere");
        let tgt = t.root().join("tgt");
        t.link(&tgt, &elsewhere);
        let target = global("claude-code", &tgt);
        let r = split_whole_link(&target, &source(&store, &["a"]), None);
        assert_eq!(r.entries.len(), 1);
        assert_eq!(
            r.entries[0].outcome,
            Outcome::Failed("目标不是指向这份原件的整个文件夹软链接".into())
        );
        assert!(matches!(entry_kind(&tgt), EntryKind::Symlink(_)));
    }
}
/// #487：按各 agent 实际读取的文件夹判断格子、补链接不重复。用真实的 harness 表（`discovery`）搭临时主目录
#[cfg(test)]
mod agent_reads_tests {
    use super::*;
    use crate::discovery::{self, Env};
    use crate::test_support::TempTree;
    use std::collections::HashMap;

    fn env(home: &Path) -> Env {
        Env {
            home: home.to_path_buf(),
            vars: HashMap::new(),
            apps: Vec::new(),
        }
    }

    /// 只看用户级：这几家的来源、目标、扫描结果
    fn user_level(home: &Path, ids: &[&str]) -> (Vec<Source>, Vec<Target>, Overview) {
        user_level_with(home, ids, &[])
    }

    /// 同上，另加手动添加的存放位置
    fn user_level_with(
        home: &Path,
        ids: &[&str],
        manual: &[PathBuf],
    ) -> (Vec<Source>, Vec<Target>, Overview) {
        let e = env(home);
        let hs: Vec<Harness> = discovery::all_harnesses(&e)
            .into_iter()
            .filter(|h| ids.contains(&h.id.as_str()))
            .collect();
        let sources = discovery::sources(&e, &hs, &[], manual);
        let targets = discovery::targets(&e, &hs, &[], &sources);
        let overview = scan(
            &sources,
            &targets,
            &Subscriptions::new(),
            &Copies::default(),
        );
        (sources, targets, overview)
    }

    /// 某个来源里某个 skill 在某一列的格
    fn cell<'a>(o: &'a Overview, source: &Path, skill: &str, target: &str) -> &'a Cell {
        let id = normalize(source).to_string_lossy().into_owned();
        o.domains[0]
            .rows
            .iter()
            .find(|r| r.source_id == id && r.skill == skill)
            .unwrap_or_else(|| panic!("没有 {skill} 那一行"))
            .cells
            .iter()
            .find(|c| c.target_id == target)
            .unwrap_or_else(|| panic!("没有 {target} 那一格"))
    }

    fn refs(source: &Path, skill: &str, targets: &[&str]) -> Vec<CellRef> {
        targets
            .iter()
            .map(|t| CellRef {
                source_id: normalize(source).to_string_lossy().into_owned(),
                skill: skill.into(),
                target_id: (*t).into(),
            })
            .collect()
    }

    /// Cursor 直接读 `~/.claude/skills`：那里的原件在 Cursor 一列是原件格（Own，经 `~/.claude/skills`），不再补链接；
    /// Claude Code 那一列照旧是它自己的原件
    #[test]
    fn cursor_reads_claude_originals_directly() {
        let t = TempTree::new();
        let home = t.root();
        let claude = home.join(".claude/skills");
        t.skill(".claude/skills/release-notes");
        t.dir(".cursor/skills");
        let (sources, targets, o) = user_level(&home, &["claude-code", "cursor"]);
        let c = cell(&o, &claude, "release-notes", "cursor");
        assert_eq!(c.state, CellState::Own);
        assert_eq!(c.via.as_deref(), Some(claude.as_path()));
        let own = cell(&o, &claude, "release-notes", "claude-code");
        assert_eq!((own.state, own.via.as_deref()), (CellState::Own, None));
        let cells = refs(&claude, "release-notes", &["cursor"]);
        assert!(propose_links(&sources, &targets, &cells).is_empty());
        assert!(!home.join(".cursor/skills/release-notes").exists());
    }

    /// Codex 同时读 `~/.agents/skills` 与 `~/.codex/skills`：两处的原件都是原件格（前者经 `.agents`、后者是它自己的）；
    /// 以前在 `~/.codex/skills` 补的指向 `.agents` 原件的链接照样是 ●、可以移除，并记下它从 `.agents` 也读得到（重复）
    #[test]
    fn codex_reads_both_agents_and_its_own_folder() {
        let t = TempTree::new();
        let home = t.root();
        let store = home.join(".agents/skills");
        let codex = home.join(".codex/skills");
        t.skill(".agents/skills/pdf");
        t.skill(".agents/skills/docx");
        t.skill(".codex/skills/codex-only");
        t.link(&codex.join("docx"), &store.join("docx"));
        let (sources, targets, o) = user_level(&home, &["codex"]);
        let pdf = cell(&o, &store, "pdf", "codex");
        assert_eq!(pdf.state, CellState::Own);
        assert_eq!(pdf.via.as_deref(), Some(store.as_path()));
        let mine = cell(&o, &codex, "codex-only", "codex");
        assert_eq!((mine.state, mine.via.as_deref()), (CellState::Own, None));
        // 重复的链接：只显示，不动它
        let docx = cell(&o, &store, "docx", "codex");
        assert_eq!(docx.state, CellState::Linked);
        assert_eq!(docx.via.as_deref(), Some(store.as_path()));
        assert!(matches!(
            entry_kind(&codex.join("docx")),
            EntryKind::Symlink(_)
        ));
        // 点原件格不补链接；点重复的 ● 照常移除这一条
        assert!(propose_links(&sources, &targets, &refs(&store, "pdf", &["codex"])).is_empty());
        let unlinks = propose_unlinks(
            &sources,
            &targets,
            &refs(&store, "docx", &["codex"]),
            &Copies::default(),
            UnlinkScope::AllReads,
        );
        assert_eq!(unlinks.len(), 1);
        assert_eq!(unlinks[0].target_path, codex.join("docx"));
    }

    /// Kimi Code（2026-10 官方文档）读自己的 `$KIMI_CODE_HOME/skills`（默认 `~/.kimi-code/skills`）与 `~/.agents/skills`；
    /// `KIMI_CODE_HOME` 只挪走自己的那个，通用仓库仍在真实主目录下。通用仓库里的在它那一列是原件格
    #[test]
    fn kimi_code_reads_its_own_folder_and_the_store() {
        let t = TempTree::new();
        let home = t.root();
        let store = home.join(".agents/skills");
        t.skill(".agents/skills/pdf");
        let kimi = |vars: &[(&str, &str)]| {
            let mut e = env(&home);
            e.vars = vars
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect();
            discovery::all_harnesses(&e)
                .into_iter()
                .find(|h| h.id == "kimi-cli")
                .unwrap()
        };
        assert_eq!(
            kimi(&[]).reads,
            vec![home.join(".kimi-code/skills"), store.clone()]
        );
        let moved = home.join("elsewhere/kimi");
        let k = kimi(&[("KIMI_CODE_HOME", moved.to_str().unwrap())]);
        assert_eq!(k.global_dir, Some(moved.join("skills")));
        assert_eq!(k.reads, vec![moved.join("skills"), store.clone()]);
        let (sources, targets, o) = user_level(&home, &["kimi-cli"]);
        let c = cell(&o, &store, "pdf", "kimi-cli");
        assert_eq!(
            (c.state, c.via.as_deref()),
            (CellState::Own, Some(store.as_path()))
        );
        assert!(propose_links(&sources, &targets, &refs(&store, "pdf", &["kimi-cli"])).is_empty());
    }

    /// Claude Code 不读 `.agents`：通用仓库里的 skill 在它那一列是 ○，加上照旧建链接
    #[test]
    fn claude_code_still_gets_links_to_the_store() {
        let t = TempTree::new();
        let home = t.root();
        let store = home.join(".agents/skills");
        t.skill(".agents/skills/pdf");
        t.dir(".claude/skills");
        let (sources, targets, o) = user_level(&home, &["claude-code", "codex"]);
        assert_eq!(
            cell(&o, &store, "pdf", "claude-code").state,
            CellState::Missing
        );
        let links = propose_links(
            &sources,
            &targets,
            &refs(&store, "pdf", &["claude-code", "codex"]),
        );
        assert_eq!(
            links
                .iter()
                .map(|a| a.target_path.clone())
                .collect::<Vec<_>>(),
            vec![home.join(".claude/skills/pdf")]
        );
    }

    /// OpenCode 读 `~/.claude/skills`：Claude Code 那里有指向这份原件的链接，OpenCode 就有了（LinkedVia），
    /// 不再在 `~/.config/opencode/skills` 补一条；点它移除的是 `~/.claude/skills` 里的那一条（界面先确认）
    #[test]
    fn a_link_in_a_folder_it_reads_counts_as_having_it() {
        let t = TempTree::new();
        let home = t.root();
        let codex = home.join(".codex/skills");
        t.skill(".codex/skills/review");
        t.dir(".claude/skills");
        t.link(&home.join(".claude/skills/review"), &codex.join("review"));
        let (sources, targets, o) = user_level(&home, &["claude-code", "codex", "opencode"]);
        let c = cell(&o, &codex, "review", "opencode");
        assert_eq!(c.state, CellState::LinkedVia);
        assert_eq!(
            c.via.as_deref(),
            Some(home.join(".claude/skills").as_path())
        );
        assert_eq!(c.points_to.as_deref(), Some(codex.join("review").as_path()));
        assert_eq!(c.path, home.join(".claude/skills/review"));
        let cells = refs(&codex, "review", &["opencode"]);
        assert!(propose_links(&sources, &targets, &cells).is_empty());
        let unlinks = propose_unlinks(
            &sources,
            &targets,
            &cells,
            &Copies::default(),
            UnlinkScope::AllReads,
        );
        assert_eq!(unlinks.len(), 1);
        assert_eq!(unlinks[0].kind, ActionKind::Unlink);
        assert_eq!(unlinks[0].target_path, home.join(".claude/skills/review"));
        assert_eq!(unlinks[0].target, home.join(".claude/skills"));
        let report = crate::sync::execute(&unlinks, false, LinkStyle::Absolute, None);
        assert_eq!(report.entries[0].outcome, Outcome::Removed);
        assert!(codex.join("review/SKILL.md").is_file(), "原件不动");
        let (_, _, o) = user_level(&home, &["claude-code", "codex", "opencode"]);
        assert_eq!(
            cell(&o, &codex, "review", "opencode").state,
            CellState::Missing
        );
    }

    /// 它读的别的文件夹里有另一份同名的：挡住（同名占位），不补链接。Codex 不读 `~/.claude/skills`，
    /// 读 `~/.agents/skills`，那里有另一份 pdf
    #[test]
    fn a_different_same_name_skill_it_reads_blocks_the_link() {
        let t = TempTree::new();
        let home = t.root();
        let store = home.join(".agents/skills");
        let claude = home.join(".claude/skills");
        t.skill(".agents/skills/pdf");
        t.skill(".claude/skills/pdf");
        let (sources, targets, o) = user_level(&home, &["claude-code", "codex"]);
        let c = cell(&o, &claude, "pdf", "codex");
        assert_eq!(c.state, CellState::Duplicate);
        assert_eq!(c.via.as_deref(), Some(store.as_path()));
        assert!(propose_links(&sources, &targets, &refs(&claude, "pdf", &["codex"])).is_empty());
        // 那一份是通用仓库里的原件：自己成一行，Codex 直接读（同名两份都是原件格，不按先后判断）
        let own = cell(&o, &store, "pdf", "codex");
        assert_eq!(
            (own.state, own.via.as_deref()),
            (CellState::Own, Some(store.as_path()))
        );
    }

    /// 同一批里同时加到 Claude Code 与 Cursor（它读 `~/.claude/skills`），原件在一个手动添加的文件夹里：
    /// 只建 Claude Code 那一条，建完 Cursor 经那条读到
    #[test]
    fn one_batch_does_not_link_twice_into_folders_an_agent_reads() {
        let t = TempTree::new();
        let home = t.root();
        let mine = t.dir("work/my-skills");
        t.skill("work/my-skills/pdf");
        let manual = [mine.clone()];
        let (sources, targets, _) = user_level_with(&home, &["claude-code", "cursor"], &manual);
        let links = propose_links(
            &sources,
            &targets,
            &refs(&mine, "pdf", &["claude-code", "cursor"]),
        );
        assert_eq!(
            links
                .iter()
                .map(|a| a.target_path.clone())
                .collect::<Vec<_>>(),
            vec![home.join(".claude/skills/pdf")]
        );
        crate::sync::execute(&links, false, LinkStyle::Absolute, None);
        let (_, _, o) = user_level_with(&home, &["claude-code", "cursor"], &manual);
        assert_eq!(cell(&o, &mine, "pdf", "cursor").state, CellState::LinkedVia);
        assert_eq!(
            cell(&o, &mine, "pdf", "claude-code").state,
            CellState::Linked
        );
    }

    /// agent 读的别家文件夹，那一家没显示时也成行：只显示 Cursor 时 `~/.claude/skills` 里的原件照样在表里，归 Claude Code
    #[test]
    fn folders_an_agent_reads_are_locations_even_when_their_owner_is_hidden() {
        let t = TempTree::new();
        let home = t.root();
        t.skill(".claude/skills/release-notes");
        let (sources, _, o) = user_level(&home, &["cursor"]);
        let claude = sources
            .iter()
            .find(|s| s.path == home.join(".claude/skills"))
            .expect("~/.claude/skills 成了存放位置");
        assert_eq!(
            claude.kind,
            SourceKind::HarnessGlobal {
                harness_id: "claude-code".into()
            }
        );
        assert_eq!(claude.label, "Claude Code");
        let c = cell(&o, &home.join(".claude/skills"), "release-notes", "cursor");
        assert_eq!(c.state, CellState::Own);
    }

    /// 删除原件时它直接读的那几家也是原件格那一方：别处有同名时在原处补一条指向留下那份的链接（#422 的 adopt 同样认读）
    #[test]
    fn deleting_an_original_read_directly_adopts_for_the_readers() {
        let t = TempTree::new();
        let home = t.root();
        let store = home.join(".agents/skills");
        let pdf = t.skill(".agents/skills/pdf");
        let keep = t.skill("elsewhere/pdf");
        let (sources, targets, _) = user_level(&home, &["codex"]);
        let skill = sources
            .iter()
            .flat_map(|s| &s.skills)
            .find(|k| k.path == pdf)
            .unwrap()
            .clone();
        let plan = plan_keep(&skill, &keep, &targets, &Copies::default());
        assert_eq!(
            plan.adopt.map(|a| a.path),
            Some(store.join("pdf")),
            "Codex 直接读 ~/.agents/skills，挪走后在原处补链接"
        );
    }

    /// 同 `user_level_with`，环境变量自己给
    fn user_level_env(e: &Env, ids: &[&str]) -> (Vec<Source>, Vec<Target>, Overview) {
        let hs: Vec<Harness> = discovery::all_harnesses(e)
            .into_iter()
            .filter(|h| ids.contains(&h.id.as_str()))
            .collect();
        let sources = discovery::sources(e, &hs, &[], &[]);
        let targets = discovery::targets(e, &hs, &[], &sources);
        let overview = scan(
            &sources,
            &targets,
            &Subscriptions::new(),
            &Copies::default(),
        );
        (sources, targets, overview)
    }

    /// 只给路径与读的文件夹的目标（同一批去重的算法测试用）
    fn bare(id: &str, path: &Path, reads: &[&Path]) -> Target {
        Target {
            id: id.into(),
            label: id.into(),
            path: path.to_path_buf(),
            scope: TargetScope::Global {
                harness_id: id.into(),
            },
            exists: true,
            linked_whole_to: None,
            readers: Vec::new(),
            user_columns: Vec::new(),
            reads: reads.iter().map(|p| p.to_path_buf()).collect(),
        }
    }

    /// 自己的文件夹整个链到别处（整目录链接），原件却在它直接读的文件夹里：照样是原件格，不是「整个文件夹是软链接」。
    /// 项目里 Cursor 的 `.cursor/skills` 整个链到一个手动添加的文件夹，项目的 `.agents/skills` 里的原件它直接读
    #[test]
    fn a_whole_linked_folder_still_reads_originals_directly() {
        let t = TempTree::new();
        let home = t.root();
        let project = t.dir("work/app");
        let store = project.join(".agents/skills");
        t.skill("work/app/.agents/skills/pdf");
        let elsewhere = t.dir("elsewhere/skills");
        t.skill("elsewhere/skills/other");
        t.dir("work/app/.cursor");
        t.link(&project.join(".cursor/skills"), &elsewhere);
        let e = env(&home);
        let hs: Vec<Harness> = discovery::all_harnesses(&e)
            .into_iter()
            .filter(|h| h.id == "cursor")
            .collect();
        let projects = [project.clone()];
        let sources = discovery::sources(&e, &hs, &projects, std::slice::from_ref(&elsewhere));
        let targets = discovery::targets(&e, &hs, &projects, &sources);
        let id = format!("project:{}::cursor", project.display());
        let target = targets.iter().find(|t| t.id == id).unwrap();
        assert!(target.linked_whole_to.is_some(), "整个链到 elsewhere");
        let o = scan(
            &sources,
            &targets,
            &Subscriptions::new(),
            &Copies::default(),
        );
        let page = o
            .domains
            .iter()
            .find(|d| d.key == project_key(&project))
            .unwrap();
        let c = page
            .rows
            .iter()
            .find(|r| r.skill == "pdf")
            .unwrap()
            .cells
            .iter()
            .find(|c| c.target_id == id)
            .unwrap();
        assert_eq!(
            (c.state, c.via.as_deref()),
            (CellState::Own, Some(store.as_path()))
        );
    }

    /// 设了 `$CODEX_HOME` 时 Codex 自己的是 `$CODEX_HOME/skills`，Cursor 照旧读 `~/.codex/skills`：那里的原件仍归 Codex
    #[test]
    fn codex_home_keeps_the_default_folder_owned_by_codex() {
        let t = TempTree::new();
        let home = t.root();
        let moved = t.dir("custom-codex");
        t.skill(".codex/skills/legacy");
        let mut e = env(&home);
        e.vars
            .insert("CODEX_HOME".into(), moved.display().to_string());
        let (sources, _, _) = user_level_env(&e, &["cursor"]);
        let s = sources
            .iter()
            .find(|s| s.path == home.join(".codex/skills"))
            .expect("~/.codex/skills 成了存放位置");
        assert_eq!(
            (s.kind.clone(), s.label.as_str()),
            (
                SourceKind::HarnessGlobal {
                    harness_id: "codex".into()
                },
                "Codex"
            )
        );
    }

    /// Amp 还读 `~/.config/amp/skills`：跟 `$XDG_CONFIG_HOME` 走；那里的原件归 Amp 自己
    #[test]
    fn amp_reads_its_own_config_folder_following_xdg() {
        let t = TempTree::new();
        let home = t.root();
        let xdg = t.dir("xdg");
        t.skill("xdg/amp/skills/amp-only");
        let mut e = env(&home);
        e.vars
            .insert("XDG_CONFIG_HOME".into(), xdg.display().to_string());
        let amp = discovery::all_harnesses(&e)
            .into_iter()
            .find(|h| h.id == "amp")
            .unwrap();
        assert!(
            amp.reads.contains(&xdg.join("amp/skills")),
            "{:?}",
            amp.reads
        );
        assert!(!amp.reads.contains(&home.join(".config/amp/skills")));
        let (sources, _, o) = user_level_env(&e, &["amp"]);
        let s = sources
            .iter()
            .find(|s| s.path == xdg.join("amp/skills"))
            .unwrap();
        assert_eq!(
            s.kind,
            SourceKind::HarnessGlobal {
                harness_id: "amp".into()
            }
        );
        assert_eq!(
            cell(&o, &xdg.join("amp/skills"), "amp-only", "amp").state,
            CellState::Own
        );
    }

    /// 删原件改指、失效链接清理扫的是各列读的全部文件夹：只显示 Cursor 时，Claude Code 文件夹里指向原件的链接
    /// 照样改指 / 清掉，那里的失效链接照样列出来
    #[test]
    fn delete_and_broken_cleanup_scan_every_folder_the_columns_read() {
        let t = TempTree::new();
        let home = t.root();
        let mine = t.dir("work/my-skills");
        let pdf = t.skill("work/my-skills/pdf");
        t.dir(".claude/skills");
        t.link(&home.join(".claude/skills/pdf"), &pdf);
        t.link(
            &home.join(".claude/skills/gone"),
            &home.join("work/nowhere"),
        );
        let (sources, targets, o) =
            user_level_with(&home, &["cursor"], std::slice::from_ref(&mine));
        let broken: Vec<PathBuf> = o.domains[0]
            .broken
            .iter()
            .map(|a| a.target_path.clone())
            .collect();
        assert_eq!(broken, vec![home.join(".claude/skills/gone")]);
        let skill = sources
            .iter()
            .flat_map(|s| &s.skills)
            .find(|k| k.path == pdf)
            .unwrap()
            .clone();
        let plan = plan_delete_source(&skill, &sources, &targets, &Copies::default());
        assert_eq!(
            plan.affected
                .iter()
                .map(|a| a.path.clone())
                .collect::<Vec<_>>(),
            vec![home.join(".claude/skills/pdf")]
        );
        assert_eq!(plan.lost, vec!["cursor".to_string()]);
    }

    /// 同一批去重是不动点：A 读 B 的文件夹、B 读 C 的、A 不读 C 的——两两比会把 A、B 都省掉、A 落空。
    /// 现在每个选中的格最后都读得到
    #[test]
    fn one_batch_keeps_every_chosen_column_covered() {
        let t = TempTree::new();
        let mine = t.dir("store");
        t.skill("store/pdf");
        let (a, b, c) = (t.dir("a"), t.dir("b"), t.dir("c"));
        let targets = vec![
            bare("a", &a, &[&a, &b]),
            bare("b", &b, &[&b, &c]),
            bare("c", &c, &[&c]),
        ];
        let sources = vec![Source {
            id: normalize(&mine).to_string_lossy().into_owned(),
            path: mine.clone(),
            kind: SourceKind::Manual,
            label: "store".into(),
            skills: vec![Skill {
                name: "pdf".into(),
                path: mine.join("pdf"),
                description: None,
            }],
        }];
        let links = propose_links(&sources, &targets, &refs(&mine, "pdf", &["a", "b", "c"]));
        let dirs: Vec<PathBuf> = links.iter().map(|l| l.target.clone()).collect();
        for (t, reads) in [(&a, vec![&a, &b]), (&b, vec![&b, &c]), (&c, vec![&c])] {
            assert!(
                dirs.iter().any(|d| reads.contains(&d)),
                "{} 读不到：{dirs:?}",
                t.display()
            );
        }
        // B 那一条顾得上 A、B；C 只能自己那一条：两条就够
        assert_eq!(dirs.len(), 2, "{dirs:?}");
    }

    /// 移除一条链接只提示会因此失去它的 agent：Cursor 读 `~/.claude/skills` 与 `~/.agents/skills`，两处都有链接时
    /// 移除 Claude Code 那条不提示（审查要的「一个 agent 读两个文件夹、两处都有时移除其中一处不提示」）；只剩那一处时提示 Cursor
    #[test]
    fn unlinking_only_warns_agents_that_really_lose_it() {
        let t = TempTree::new();
        let home = t.root();
        let mine = t.dir("work/my-skills");
        let pdf = t.skill("work/my-skills/pdf");
        t.dir(".claude/skills");
        t.dir(".agents/skills");
        t.link(&home.join(".claude/skills/pdf"), &pdf);
        t.link(&home.join(".agents/skills/pdf"), &pdf);
        let ids = ["claude-code", "cursor"];
        let (_, _, o) = user_level_with(&home, &ids, std::slice::from_ref(&mine));
        let claude = cell(&o, &mine, "pdf", "claude-code");
        assert_eq!(claude.state, CellState::Linked);
        assert!(claude.unlink_loses.is_empty(), "Cursor 还能从 .agents 读到");
        // 点 Cursor 那一格（经 .agents 的链接读到）：删的是 Cursor 读的所有文件夹里指向原件的链接（拍板 B，
        // .agents 与 .claude 两条），Cursor 真的不再有它；Claude Code 自己那条也没了，它会失去
        let cursor = cell(&o, &mine, "pdf", "cursor");
        assert_eq!(cursor.state, CellState::LinkedVia);
        assert_eq!(cursor.unlink_loses, vec!["claude-code".to_string()]);
        let (sources, targets, _) = user_level_with(&home, &ids, std::slice::from_ref(&mine));
        let unlinks = propose_unlinks(
            &sources,
            &targets,
            &refs(&mine, "pdf", &["cursor"]),
            &Copies::default(),
            UnlinkScope::AllReads,
        );
        let mut paths: Vec<PathBuf> = unlinks.iter().map(|a| a.target_path.clone()).collect();
        paths.sort();
        assert_eq!(
            paths,
            vec![
                home.join(".agents/skills/pdf"),
                home.join(".claude/skills/pdf")
            ]
        );

        std::fs::remove_file(home.join(".agents/skills/pdf")).unwrap();
        let (_, _, o) = user_level_with(&home, &ids, std::slice::from_ref(&mine));
        let claude = cell(&o, &mine, "pdf", "claude-code");
        assert_eq!(claude.unlink_loses, vec!["cursor".to_string()]);
        // 点 Cursor 那一格：移除的是 Claude Code 文件夹里那条，Claude Code 会失去它
        let cursor = cell(&o, &mine, "pdf", "cursor");
        assert_eq!(cursor.unlink_loses, vec!["claude-code".to_string()]);
    }

    /// 删原件的「受影响」按前后有没有算：直接读它的、经链接读到的都失去；别处有同名可改指时谁都不失去
    #[test]
    fn deleting_an_original_reports_who_really_loses_it() {
        let t = TempTree::new();
        let home = t.root();
        let store = home.join(".agents/skills");
        let pdf = t.skill(".agents/skills/pdf");
        t.dir(".claude/skills");
        t.link(&home.join(".claude/skills/pdf"), &pdf);
        let (sources, targets, _) = user_level(&home, &["claude-code", "codex", "cursor"]);
        let skill = sources
            .iter()
            .flat_map(|s| &s.skills)
            .find(|k| k.path == store.join("pdf"))
            .unwrap()
            .clone();
        let plan = plan_delete_source(&skill, &sources, &targets, &Copies::default());
        assert_eq!(plan.lost, vec!["claude-code", "codex", "cursor"]);
        assert!(plan.gained.is_empty());
        // 别处有同名：链接改指、原处补一条，谁都不失去
        let other = t.skill(".codex/skills/pdf");
        let (sources, targets, _) = user_level(&home, &["claude-code", "codex", "cursor"]);
        let plan = plan_keep(&skill, &other, &targets, &Copies::default());
        let _ = sources;
        assert!(plan.lost.is_empty(), "{:?}", plan.lost);
    }

    /// 性能（#487 二轮审查）：400 个 skill × 8 列的一次扫描。`cargo test -p sophia-core scan_400 -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn scan_400_skills_8_columns() {
        let t = TempTree::new();
        let home = t.root();
        let store = home.join(".agents/skills");
        let claude = t.dir(".claude/skills");
        let wb = t.dir(".workbuddy/skills");
        t.dir(".trae/skills");
        for i in 0..400 {
            let name = format!("skill-{i:03}");
            let pdf = t.skill(&format!(".agents/skills/{name}"));
            if i % 2 == 0 {
                t.link(&claude.join(&name), &pdf);
            }
            if i % 3 == 0 {
                t.link(&wb.join(&name), &pdf);
            }
        }
        let ids = [
            "claude-code",
            "codex",
            "cursor",
            "opencode",
            "kimi-cli",
            "kimi-desktop",
            "workbuddy",
            "trae",
        ];
        let e = env(&home);
        let hs: Vec<Harness> = discovery::all_harnesses(&e)
            .into_iter()
            .filter(|h| ids.contains(&h.id.as_str()))
            .collect();
        let sources = discovery::sources(&e, &hs, &[], &[]);
        let targets = discovery::targets(&e, &hs, &[], &sources);
        let _ = store;
        let start = std::time::Instant::now();
        let runs = 5;
        for _ in 0..runs {
            let o = scan(
                &sources,
                &targets,
                &Subscriptions::new(),
                &Copies::default(),
            );
            assert_eq!(o.domains[0].rows.len(), 400);
        }
        eprintln!(
            "scan 400 × {} 列：每次 {:?}",
            targets.len(),
            start.elapsed() / runs
        );
    }

    /// 只留别处那一份（`plan_keep`）：原件挪走、原处补一条链接——那一项既在「不在了」又在「补上的」里，按补上的算：
    /// 直接读那里的 Codex 不失去，改用了留下的那一份（审查阻断 1：先判 gone 会算成失去）
    #[test]
    fn keeping_the_other_copy_does_not_count_the_adopted_link_as_lost() {
        let t = TempTree::new();
        let home = t.root();
        let pdf = t.skill(".agents/skills/pdf");
        let keep = t.skill("elsewhere/pdf");
        let (sources, targets, _) = user_level(&home, &["codex"]);
        let skill = sources
            .iter()
            .flat_map(|s| &s.skills)
            .find(|k| k.path == pdf)
            .unwrap()
            .clone();
        let plan = plan_keep(&skill, &keep, &targets, &Copies::default());
        assert!(plan.adopt.is_some());
        assert!(plan.lost.is_empty(), "{:?}", plan.lost);
        assert_eq!(plan.moved, vec!["codex".to_string()]);
    }

    /// 改完才读得到的算 `gained`，也进 `moved`（确认框「将改用」）
    #[test]
    fn a_folder_that_gains_the_skill_is_reported_as_gained() {
        let t = TempTree::new();
        let home = t.root();
        t.dir(".claude/skills");
        let (_, targets, _) = user_level(&home, &["cursor"]);
        let change = availability_change(
            &targets,
            "pdf",
            &[],
            None,
            &[home.join(".claude/skills/pdf")],
        );
        assert_eq!(change.gained, vec!["cursor".to_string()]);
        assert!(change.lost.is_empty());
    }

    /// 自己的文件夹整个链到原件所在（整目录链接）：这一格是 ●，但没有它自己的链接可删——不出动作、不弹假确认
    /// （审查 2：旧算法把整目录下的那一项当成要删的，读那个文件夹的 Cursor 被算成会失去）
    #[test]
    fn a_whole_linked_column_has_nothing_to_unlink_and_warns_nobody() {
        let t = TempTree::new();
        let home = t.root();
        let project = t.dir("work/app");
        let mine = t.dir("elsewhere/skills");
        t.skill("elsewhere/skills/pdf");
        t.dir("work/app/.claude");
        t.link(&project.join(".claude/skills"), &mine);
        let e = env(&home);
        let hs: Vec<Harness> = discovery::all_harnesses(&e)
            .into_iter()
            .filter(|h| ["claude-code", "cursor"].contains(&h.id.as_str()))
            .collect();
        let projects = [project.clone()];
        let sources = discovery::sources(&e, &hs, &projects, std::slice::from_ref(&mine));
        let targets = discovery::targets(&e, &hs, &projects, &sources);
        let id = format!("project:{}::claude-code", project.display());
        assert!(targets
            .iter()
            .find(|t| t.id == id)
            .unwrap()
            .linked_whole_to
            .is_some());
        let o = scan(
            &sources,
            &targets,
            &Subscriptions::new(),
            &Copies::default(),
        );
        let page = o
            .domains
            .iter()
            .find(|d| d.key == project_key(&project))
            .unwrap();
        let c = page
            .rows
            .iter()
            .find(|r| r.skill == "pdf")
            .unwrap()
            .cells
            .iter()
            .find(|c| c.target_id == id)
            .unwrap();
        assert_eq!(c.state, CellState::Linked);
        assert!(c.unlink_loses.is_empty(), "{:?}", c.unlink_loses);
        let cells = vec![CellRef {
            source_id: normalize(&mine).to_string_lossy().into_owned(),
            skill: "pdf".into(),
            target_id: id,
        }];
        assert!(propose_unlinks(
            &sources,
            &targets,
            &cells,
            &Copies::default(),
            UnlinkScope::AllReads
        )
        .is_empty());
    }

    /// 没显示的 agent 也算（拍板 A：没显示不等于没在用）：只显示 Cursor，Claude Code 装着没显示、它的文件夹里有那条链接——
    /// 点 Cursor 那一格要删那一条，Claude Code 会失去它
    #[test]
    fn hidden_agents_count_when_they_would_lose_it() {
        let t = TempTree::new();
        let home = t.root();
        let mine = t.dir("work/my-skills");
        let pdf = t.skill("work/my-skills/pdf");
        t.dir(".claude/skills");
        t.link(&home.join(".claude/skills/pdf"), &pdf);
        let e = env(&home);
        let all = discovery::all_harnesses(&e);
        let pick = |ids: &[&str]| -> Vec<Harness> {
            all.iter()
                .filter(|h| ids.contains(&h.id.as_str()))
                .cloned()
                .collect()
        };
        let shown = pick(&["cursor"]);
        let sources = discovery::sources(&e, &shown, &[], std::slice::from_ref(&mine));
        let targets = discovery::targets(&e, &shown, &[], &sources);
        let hidden = discovery::targets(&e, &pick(&["claude-code"]), &[], &sources);
        let o = scan_with(
            &sources,
            &targets,
            &hidden,
            &Subscriptions::new(),
            &Copies::default(),
        );
        let c = cell(&o, &mine, "pdf", "cursor");
        assert_eq!(c.state, CellState::LinkedVia);
        assert_eq!(c.unlink_loses, vec!["claude-code".to_string()]);
        // 页里带上没显示的目标：点 ● 删掉它文件夹里那条时，界面按它的列 id 给它的「自动加到」记排除
        assert_eq!(
            o.domains[0]
                .hidden_targets
                .iter()
                .map(|t| (t.id.as_str(), t.path.clone()))
                .collect::<Vec<_>>(),
            vec![("claude-code", home.join(".claude/skills"))]
        );
        // 不给没显示的：没人会失去
        let o = scan(
            &sources,
            &targets,
            &Subscriptions::new(),
            &Copies::default(),
        );
        assert!(cell(&o, &mine, "pdf", "cursor").unlink_loses.is_empty());
    }

    /// 三轮审查 B1：批量、自动加到的撤销、移除来源只删这一列自己文件夹里的那一条；单点点 ● 才删它读的全部
    #[test]
    fn batch_unlink_only_touches_the_column_own_folder() {
        let t = TempTree::new();
        let home = t.root();
        let mine = t.dir("work/my-skills");
        let pdf = t.skill("work/my-skills/pdf");
        t.dir(".cursor/skills");
        t.dir(".agents/skills");
        t.link(&home.join(".cursor/skills/pdf"), &pdf);
        t.link(&home.join(".agents/skills/pdf"), &pdf);
        let (sources, targets, _) =
            user_level_with(&home, &["cursor"], std::slice::from_ref(&mine));
        let cells = refs(&mine, "pdf", &["cursor"]);
        let own = propose_unlinks(
            &sources,
            &targets,
            &cells,
            &Copies::default(),
            UnlinkScope::Own,
        );
        assert_eq!(
            own.iter()
                .map(|a| a.target_path.clone())
                .collect::<Vec<_>>(),
            vec![home.join(".cursor/skills/pdf")]
        );
        let mut all: Vec<PathBuf> = propose_unlinks(
            &sources,
            &targets,
            &cells,
            &Copies::default(),
            UnlinkScope::AllReads,
        )
        .into_iter()
        .map(|a| a.target_path)
        .collect();
        all.sort();
        assert_eq!(
            all,
            vec![
                home.join(".agents/skills/pdf"),
                home.join(".cursor/skills/pdf")
            ]
        );
        // 经别处的链接读到的格：批量不出动作
        std::fs::remove_file(home.join(".cursor/skills/pdf")).unwrap();
        let (sources, targets, _) =
            user_level_with(&home, &["cursor"], std::slice::from_ref(&mine));
        assert!(propose_unlinks(
            &sources,
            &targets,
            &cells,
            &Copies::default(),
            UnlinkScope::Own
        )
        .is_empty());
    }

    /// 三轮审查 B2：订阅认领只认「这一列经别处的链接读到的就是它」。Cursor 先读到 `~/.agents` 里另一份同名的（格子是
    /// 同名占位）时，`~/.claude` 里指向它的链接不让它被认领
    #[test]
    fn adoption_ignores_links_hidden_behind_a_different_same_name_skill() {
        let t = TempTree::new();
        let home = t.root();
        let mine = t.dir("work/my-skills");
        let pdf = t.skill("work/my-skills/pdf");
        t.skill(".agents/skills/pdf");
        t.dir(".claude/skills");
        t.link(&home.join(".claude/skills/pdf"), &pdf);
        let (sources, targets, o) =
            user_level_with(&home, &["cursor"], std::slice::from_ref(&mine));
        assert!(
            !o.domains[0]
                .rows
                .iter()
                .any(|r| r.source_id == normalize(&mine).to_string_lossy()),
            "没有认领，表里不出这一行"
        );
        let mut subs = Subscriptions::new();
        crate::subscriptions::adopt(&mut subs, &sources, &targets, &[], &Copies::default());
        assert!(subs.values().all(|set| !set.contains(&normalize(&mine))));
    }

    /// 三轮审查 B2 + 拍板：移除来源撤掉没显示那一家文件夹里的、没人自己的文件夹（旧版的 `~/.agents`）里的指向它的链接，
    /// 清单上写那一家的名字（命令层给没显示的目标写产品名），撤掉它的自动加到目标；之后不再被认领回来
    #[test]
    fn removing_a_source_clears_links_that_would_adopt_it_again() {
        let t = TempTree::new();
        let home = t.root();
        let mine = t.dir("work/my-skills");
        let pdf = t.skill("work/my-skills/pdf");
        let docx = t.skill("work/my-skills/docx");
        t.dir(".claude/skills");
        t.dir(".agents/skills");
        t.link(&home.join(".claude/skills/pdf"), &pdf);
        t.link(&home.join(".agents/skills/docx"), &docx);
        let e = env(&home);
        let all = discovery::all_harnesses(&e);
        let pick = |ids: &[&str]| -> Vec<Harness> {
            all.iter()
                .filter(|h| ids.contains(&h.id.as_str()))
                .cloned()
                .collect()
        };
        let shown = pick(&["cursor"]);
        let manual = [mine.clone()];
        let sources = discovery::sources(&e, &shown, &[], &manual);
        let targets = discovery::targets(&e, &shown, &[], &sources);
        let mut hidden = discovery::targets(&e, &pick(&["claude-code"]), &[], &sources);
        hidden[0].label = "Claude Code".into();
        let mut subs = Subscriptions::new();
        crate::subscriptions::adopt(&mut subs, &sources, &targets, &[], &Copies::default());
        assert!(
            subs[GLOBAL_KEY].contains(&normalize(&mine)),
            "经别处的链接读到：认领"
        );
        let everyone: Vec<Target> = targets.iter().chain(&hidden).cloned().collect();
        let id = normalize(&mine).to_string_lossy().into_owned();
        let plan = crate::subscriptions::plan_remove(
            GLOBAL_KEY,
            &id,
            &sources,
            &everyone,
            &Copies::default(),
        )
        .unwrap();
        let mut listed: Vec<(Option<String>, String)> = plan
            .links
            .iter()
            .map(|l| (l.skill.clone(), l.agent.clone()))
            .collect();
        listed.sort();
        assert_eq!(
            listed,
            vec![
                (Some("docx".into()), "Cursor".into()),
                (Some("pdf".into()), "Claude Code".into()),
            ]
        );
        let mut rules = Vec::new();
        upsert_auto_link(&mut rules, &sources, &mine, &["claude-code".into()]);
        let report = crate::subscriptions::remove(
            GLOBAL_KEY, &id, &sources, &everyone, &mut subs, &mut rules, None,
        )
        .unwrap();
        assert!(report.entries.iter().all(|e| e.outcome == Outcome::Removed));
        assert!(rules.is_empty(), "没显示那一家的自动加到目标也撤了");
        assert_eq!(
            entry_kind(&home.join(".claude/skills/pdf")),
            EntryKind::Missing
        );
        // 再扫一遍：不再被认领回来
        crate::subscriptions::adopt(&mut subs, &sources, &targets, &[], &Copies::default());
        assert!(!subs[GLOBAL_KEY].contains(&normalize(&mine)));
    }

    /// 单点点 ● 的撤销按原样建回：项目里的相对链接仍是相对的，条数与删掉的一样；一条没删成就把已删的建回、不给撤销
    #[test]
    fn unlinking_restores_links_exactly_and_rolls_back_on_failure() {
        let t = TempTree::new();
        let project = t.dir("work/app");
        let pdf = t.skill("work/app/.agents/skills/pdf");
        t.dir("work/app/.claude/skills");
        t.dir("work/app/.cursor/skills");
        let rel = PathBuf::from("../../.agents/skills/pdf");
        std::os::unix::fs::symlink(&rel, project.join(".claude/skills/pdf")).unwrap();
        t.link(&project.join(".cursor/skills/pdf"), &pdf);
        let action = |at: &Path| PlannedAction {
            kind: ActionKind::Unlink,
            item_name: "pdf".into(),
            source_path: pdf.clone(),
            target_path: at.join("pdf"),
            target: at.to_path_buf(),
        };
        let actions = vec![
            action(&project.join(".claude/skills")),
            action(&project.join(".cursor/skills")),
        ];
        let (report, undo) = crate::sync::unlink_holding(&actions, None);
        assert!(report.entries.iter().all(|e| e.outcome == Outcome::Removed));
        let undo = undo.expect("全删成了给撤销");
        assert_eq!(undo.len(), 2);
        let back = crate::sync::undo_unlinks(&undo, None);
        assert_eq!(
            back.entries
                .iter()
                .filter(|e| e.outcome == Outcome::Created)
                .count(),
            2
        );
        assert_eq!(
            std::fs::read_link(project.join(".claude/skills/pdf")).unwrap(),
            rel,
            "相对链接原样建回"
        );
        assert_eq!(
            std::fs::read_link(project.join(".cursor/skills/pdf")).unwrap(),
            pdf
        );
        // 第二条不是链接了（被换成了真实文件夹）：第一条删了又建回，不给撤销
        std::fs::remove_file(project.join(".cursor/skills/pdf")).unwrap();
        t.skill("work/app/.cursor/skills/pdf");
        let (report, undo) = crate::sync::unlink_holding(&actions, None);
        assert!(undo.is_none());
        assert!(report
            .entries
            .iter()
            .any(|e| matches!(e.outcome, Outcome::Failed(_))));
        assert_eq!(
            std::fs::read_link(project.join(".claude/skills/pdf")).unwrap(),
            rel,
            "已删的那条按原样建回了"
        );
    }

    /// Kimi 拆分（拍板）：升级后第一次扫描，规则拆成两个目标，两家都已从 `~/.agents/skills` 读到——不新增任何写入
    #[test]
    fn kimi_split_adds_no_links_where_both_already_read_it() {
        let t = TempTree::new();
        let home = t.root();
        let store = home.join(".agents/skills");
        t.skill(".agents/skills/pdf");
        t.dir(".kimi-code/skills");
        let mut settings = crate::store::Settings {
            auto_links: vec![AutoLink {
                source: normalize(&store),
                targets: vec!["kimi-cli".into()],
                target_excluded: BTreeMap::new(),
                baseline: Some(BTreeSet::new()),
                target_baselines: BTreeMap::new(),
                last_auto: BTreeMap::new(),
                off: BTreeSet::new(),
            }],
            ..Default::default()
        };
        assert!(discovery::migrate_kimi_columns(
            &mut settings,
            &["kimi-cli".into(), "kimi-desktop".into()]
        ));
        let (sources, targets, _) = user_level(&home, &["kimi-cli", "kimi-desktop"]);
        let cells = auto_link_cells(&sources, &targets, &settings.auto_links);
        assert!(!cells.is_empty(), "规则照样展开");
        assert!(propose_links(&sources, &targets, &cells).is_empty());
    }

    /// 四轮审查：移除来源时指向同一份原件的几条链接（各在一个文件夹里）都要撤——按「同一项」去重，不按解析后同一处；
    /// 清单上同一个 skill 在同一家只一行。显示 Cursor 与 Claude Code，`~/.claude`、`~/.cursor`、`~/.agents` 各一条
    #[test]
    fn removing_a_source_clears_every_link_to_the_same_original() {
        let t = TempTree::new();
        let home = t.root();
        let mine = t.dir("work/my-skills");
        let pdf = t.skill("work/my-skills/pdf");
        for dir in [".claude/skills", ".cursor/skills", ".agents/skills"] {
            t.dir(dir);
            t.link(&home.join(dir).join("pdf"), &pdf);
        }
        let (sources, targets, _) = user_level_with(
            &home,
            &["claude-code", "cursor"],
            std::slice::from_ref(&mine),
        );
        let mut subs = Subscriptions::new();
        crate::subscriptions::adopt(&mut subs, &sources, &targets, &[], &Copies::default());
        assert!(subs[GLOBAL_KEY].contains(&normalize(&mine)));
        let id = normalize(&mine).to_string_lossy().into_owned();
        let plan = crate::subscriptions::plan_remove(
            GLOBAL_KEY,
            &id,
            &sources,
            &targets,
            &Copies::default(),
        )
        .unwrap();
        let mut rows: Vec<(Option<String>, String)> = plan
            .links
            .iter()
            .map(|l| (l.skill.clone(), l.target_id.clone()))
            .collect();
        rows.sort();
        assert_eq!(
            rows,
            vec![
                (Some("pdf".into()), "claude-code".into()),
                (Some("pdf".into()), "cursor".into()),
            ],
            "Cursor 自己文件夹里一条、.agents 里一条：清单上合成一行"
        );
        let mut rules = Vec::new();
        let report = crate::subscriptions::remove(
            GLOBAL_KEY, &id, &sources, &targets, &mut subs, &mut rules, None,
        )
        .unwrap();
        assert_eq!(
            report
                .entries
                .iter()
                .filter(|e| e.outcome == Outcome::Removed)
                .count(),
            3
        );
        for dir in [".claude/skills", ".cursor/skills", ".agents/skills"] {
            assert_eq!(
                entry_kind(&home.join(dir).join("pdf")),
                EntryKind::Missing,
                "{dir}"
            );
        }
        crate::subscriptions::adopt(&mut subs, &sources, &targets, &[], &Copies::default());
        assert!(
            !subs[GLOBAL_KEY].contains(&normalize(&mine)),
            "不再认领回来"
        );
    }
}
