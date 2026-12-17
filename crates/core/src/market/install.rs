//! 装 skill 与更新的计划和执行（R9 / R11 / R15，T3 负责）：
//! - 装：落点（位置的通用仓库 `.agents/skills`）、同名拒绝、目录不存在就建并记成这个位置的来源
//!   （复用 `subscriptions`）、给勾选的 agent 建链接（复用 `skills::propose_links` 出动作、
//!   `sync::execute` 执行，直接读 `.agents/skills` 的跳过）、产出安装记录；
//! - 撤销：删掉建的链接（`sync::execute` 的 Unlink，删前重校验仍是指向落点的软链），
//!   新建的文件夹移进暂存（与「删除原件」同一套暂存 `sync::hold`，`sync::release_held` 收尾）；
//! - 更新：本地改没改（tree SHA 比对）、新版先解到落点旁的临时目录、旧版移进暂存、新版改名到原处、
//!   链接不动；撤销＝新版移进暂存、旧版放回。
//!
//! 下载在网络层；这里拿到的是整包字节（`archive::extract` 解包）。
//!
//! 撤销时通用仓库若是这次装时新建的、撤完空了，**留着不删**：空目录无害，扫描里没有 skill 的位置
//! 本来就不出；删它反而要判断「是不是别的工具在这期间也往里放过东西」。
use super::archive::{self, Pick};
use super::{
    installs, log_raw, treehash, AgentDir, InstallItem, InstallOutcome, InstallPlan, InstallRecord,
    MarketResult, SkillInstallRequest, Unlinked, UpdateInfo, UpdateTarget,
};
use crate::discovery::{self, Env};
use crate::fs::{entry_kind, normalize, same_real, EntryKind};
use crate::models::*;
use crate::skills::{self, dir_name, project_key, GLOBAL_KEY};
use crate::subscriptions::{self, Subscriptions};
use crate::sync;
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};

/// 撤销里的一个 skill：这次真正动了盘的
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UndoItem {
    /// 域 key
    pub(crate) location: String,
    pub(crate) name: String,
    /// 这次放到位的文件夹（撤销时移进暂存）
    pub(crate) placed: PathBuf,
    /// 更新时旧版、覆盖时原来那份在暂存处的位置（撤销时放回 `placed`）；新装的为 None
    pub(crate) held_old: Option<PathBuf>,
    /// 落点上原来就是同一份（`InstallItem::same`）：只补了记录，撤销时文件夹不动、只还原记录
    pub(crate) kept: bool,
    /// 装 / 更新之前的安装记录：新装的、从 lock 认出来的为 None（撤销时去掉这条记录）
    pub(crate) record_before: Option<InstallRecord>,
}

/// 一次装或更新的撤销记录。只能由这里的 `execute_*` 产生；命令层存在内存里，前端只拿 id
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct InstallUndo {
    pub(crate) items: Vec<UndoItem>,
    /// 这次建的链接：链接 → 它指向的落点
    pub(crate) links: Vec<(PathBuf, PathBuf)>,
    /// 这次建不了链接、改放的副本：副本 → 它的原件（落点）。撤销时同链接一起移除
    pub(crate) copies: Vec<(PathBuf, PathBuf)>,
    /// agent 目录里换成链接的原有同名文件夹（#511）：原处 → 暂存处。撤销时链接删掉之后放回
    pub(crate) replaced: Vec<(PathBuf, PathBuf)>,
}

impl InstallUndo {
    /// 并进另一次的（逐个更新时最后合成一次撤销，#605）
    pub(crate) fn absorb(&mut self, other: InstallUndo) {
        self.items.extend(other.items);
        self.links.extend(other.links);
        self.copies.extend(other.copies);
        self.replaced.extend(other.replaced);
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
            && self.links.is_empty()
            && self.copies.is_empty()
            && self.replaced.is_empty()
    }

    /// 这次暂存的（更新换下的旧版、覆盖换下的原有同名文件夹）：撤销作废时 `sync::release_items` 收
    pub fn held_items(&self) -> Vec<PathBuf> {
        self.items
            .iter()
            .filter_map(|item| item.held_old.clone())
            .chain(self.replaced.iter().map(|(_, held)| held.clone()))
            .collect()
    }
}

/// 解析后的位置
#[derive(Debug, Clone, PartialEq, Eq)]
enum Location {
    Global,
    Project(PathBuf),
}

/// 域 key → 位置。`全部` 之类认不出的为 None；项目路径必须是绝对路径
fn parse_location(key: &str) -> Option<Location> {
    if key == GLOBAL_KEY {
        return Some(Location::Global);
    }
    let path = PathBuf::from(key.strip_prefix("project:")?);
    path.is_absolute()
        .then(|| Location::Project(normalize(&path)))
}

impl Location {
    fn key(&self) -> String {
        match self {
            Location::Global => GLOBAL_KEY.to_string(),
            Location::Project(p) => project_key(p),
        }
    }

    fn store(&self, home: &Path) -> PathBuf {
        let root = match self {
            Location::Global => home,
            Location::Project(p) => p.as_path(),
        };
        root.join(".agents").join("skills")
    }

    /// 同名拒绝那句的开头：`用户级的通用仓库…` / `CardBox 的通用仓库…`
    fn store_phrase(&self) -> String {
        match self {
            Location::Global => crate::t!("market.store.phraseUser"),
            Location::Project(p) => crate::t!("market.store.phraseProject", name = dir_name(p)),
        }
    }

    /// 通用仓库作为来源的样子（与 `discovery::sources` 读进来的同一种类别）
    fn store_source(&self, store: &Path, skills: Vec<Skill>) -> Source {
        let (kind, label) = match self {
            Location::Global => (SourceKind::Universal, crate::t!("sources.name.universal")),
            Location::Project(p) => (
                SourceKind::ProjectStore { project: p.clone() },
                crate::t!("sources.name.universal"),
            ),
        };
        Source {
            id: normalize(store).to_string_lossy().into_owned(),
            path: store.to_path_buf(),
            kind,
            label,
            skills,
        }
    }

    /// 链接写法：项目里的通用仓库随项目走（相对），用户级用绝对（同 `skills::link_style`）
    fn link_style(&self) -> LinkStyle {
        match self {
            Location::Global => LinkStyle::Absolute,
            Location::Project(_) => LinkStyle::Relative,
        }
    }
}

/// 写法相同，或解析后相同
fn same_place(a: &Path, b: &Path) -> bool {
    normalize(a) == normalize(b) || same_real(a, b)
}

/// 某个位置的通用仓库：`global` → `<home>/.agents/skills`，`project:<p>` → `<p>/.agents/skills`；
/// 认不出的 key 为 None
pub fn store_dir(home: &Path, location: &str) -> Option<PathBuf> {
    parse_location(location).map(|l| l.store(home))
}

/// 这个位置上本来就直接读通用仓库的 agent（harness 表里的事实，#487）：用户级读的文件夹（`Harness.reads`）里
/// 有 `~/.agents/skills` 的（Codex、Cursor、Gemini CLI…）；项目里读的文件夹里有 `.agents/skills` 的
fn reads_store_directly(h: &Harness, loc: &Location, store: &Path) -> bool {
    match loc {
        Location::Global => h.reads.iter().any(|d| same_place(d, store)),
        Location::Project(p) => h
            .project_reads
            .iter()
            .any(|d| same_place(&p.join(d), store)),
    }
}

/// 目标落在哪一列（目标 id 的末段，同 `discovery::targets`）：安装页的勾选行按列给 id，一般就是产品 id；
/// 项目里几个产品共用一处的（#494 Trae 与 Trae CN 的 `.trae/skills`）也只有一列，id 同 `column_owner`（`trae`）
fn column_of(target: &Target) -> &str {
    target
        .id
        .rsplit_once("::")
        .map_or(target.id.as_str(), |(_, column)| column)
}

/// 能当文件夹名：非空、不是 `.` / `..`、不以 `.` 开头（隐藏目录扫描不认）、不含分隔符
fn usable_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\'])
}

/// 仓库内路径 → 包里那份的内容指纹（算不出为 None）
pub type PackagePrints = BTreeMap<String, Option<String>>;

/// 给一组仓库内路径、回它们指纹的函数（`package_fingerprints`；命令层带缓存）
pub type Fingerprints<'a> = dyn Fn(&[String]) -> PackagePrints + 'a;

/// 装 skill 的计划，同名的内容不知道（测试与样张用：同名文件夹一律按内容不同算）。见 `plan_with`
pub fn plan(
    env: &Env,
    harnesses: &[Harness],
    request: &SkillInstallRequest,
) -> MarketResult<InstallPlan> {
    plan_with(env, harnesses, request, &|_| BTreeMap::new())
}

/// 包里几个 skill 文件夹（仓库内路径）的内容指纹（`treehash::content_sha`，排除杂项）：一起解进临时目录再算，
/// 整包只读一遍。解不出、算不出的为 None（同名的就按内容不同算）
pub fn package_fingerprints(archive: &[u8], paths: &[String]) -> PackagePrints {
    package_fingerprints_with(&archive::extract, archive, paths)
}

pub(crate) fn package_fingerprints_with(
    extract: &ExtractFn,
    archive: &[u8],
    paths: &[String],
) -> PackagePrints {
    let none = || paths.iter().map(|p| (p.clone(), None)).collect();
    let Ok(tmp) = tempfile::tempdir() else {
        return none();
    };
    // 各解进自己的一格（`<序号>/<文件夹名>`）：同名的文件夹不互相占位，名字照包里的
    let picks: Vec<Pick> = paths
        .iter()
        .enumerate()
        .map(|(i, path)| {
            let path = path.trim_matches('/').to_string();
            let name = path
                .rsplit('/')
                .next()
                .filter(|n| !n.is_empty())
                .unwrap_or("skill");
            Pick {
                dest: tmp.path().join(i.to_string()).join(name),
                path,
            }
        })
        .collect();
    let results = extract(archive, &picks);
    paths
        .iter()
        .zip(&picks)
        .zip(results)
        .map(|((path, pick), result)| {
            let print = result
                .ok()
                .and_then(|()| treehash::content_sha(&pick.dest).ok());
            (path.clone(), print)
        })
        .collect()
}

/// 一处已有的同名东西和要装的那份比：同一份（内容相同的文件夹、`same_as` 给了且是指向它的链接）、
/// 内容不同的文件夹（可以替换），还是别的（链接、断链、文件：不动）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Existing {
    Same,
    Differs,
    Other,
}

fn existing(at: &Path, fingerprint: Option<&str>, same_as: Option<&Path>) -> Existing {
    match entry_kind(at) {
        EntryKind::Dir => {
            let local = treehash::content_sha(at).ok();
            if local.is_some() && local.as_deref() == fingerprint {
                Existing::Same
            } else {
                Existing::Differs
            }
        }
        EntryKind::Symlink(_) if same_as.is_some_and(|dest| same_real(at, dest)) => Existing::Same,
        _ => Existing::Other,
    }
}

/// 安装页与安装用的计划（#726）：设置里关掉的 agent（`hidden`，`discovery::hidden_products`）不列、不链——
/// 请求里勾了它也不建链接（页面开着时才关掉的那家），直接读取的一排与各 agent 目录里也没有它。
/// `harnesses` 仍是全部已安装的：别家软链接指向要被覆盖的那份时（`linked_by`），关掉的照样点名
/// （#487：没显示不等于没在用）
pub fn plan_shown(
    env: &Env,
    harnesses: &[Harness],
    hidden: &[String],
    request: &SkillInstallRequest,
    fingerprints: &Fingerprints<'_>,
) -> MarketResult<InstallPlan> {
    let shown = |id: &String| !hidden.contains(id);
    let request = SkillInstallRequest {
        harness_ids: request
            .harness_ids
            .iter()
            .filter(|id| shown(id))
            .cloned()
            .collect(),
        ..request.clone()
    };
    let mut plan = plan_with(env, harnesses, &request, fingerprints)?;
    plan.direct_readers.retain(shown);
    plan.agent_dirs.retain(|d| shown(&d.harness_id));
    Ok(plan)
}

/// 装 skill 的计划（安装页据此摆）。只读，不动盘（同名的要比内容时，包里那份解进临时目录）。
/// `harnesses` 是已安装的 agent 表；`fingerprints` 给一组仓库内路径，回包里那几份的内容指纹（`package_fingerprints`）：
/// 第一次遇到同名时调一次，这次要装的都一起算（整包只解一遍）。
///
/// - 落点已有同名的（#511）：内容相同的文件夹 → `same`（不再放，只补记录与链接）；内容不同的文件夹 →
///   `overwrites`（装时挪进暂存、换成新版），`linked_by` 记下有软链接指向它的 agent；链接、文件 → 拒绝；
/// - `direct_readers` 列出 `harnesses` 里所有在这个位置直接读通用仓库的（安装页给每个勾选行写
///   `直接读取，不用链接`，勾没勾都算），外加勾选的 agent 里目录整个链到通用仓库的；
/// - `links` 只给勾选的、其余的 agent 建；那一格已经有东西的不出动作；
/// - `agent_dirs` 列出 `harnesses` 里其余（要靠链接的）agent 的目录，与里面已有同名的：同一份（`has`）、
///   内容不同的文件夹（`replaces`，勾了就换成链接）、不能动的（`taken`），勾没勾都列；
/// - 被拒的 skill 不出链接。
pub fn plan_with(
    env: &Env,
    harnesses: &[Harness],
    request: &SkillInstallRequest,
    fingerprints: &Fingerprints<'_>,
) -> MarketResult<InstallPlan> {
    let loc = parse_location(&request.location).ok_or_else(|| {
        crate::t!(
            "market.install.unknownLocation",
            location = request.location
        )
    })?;
    let location = loc.key();
    let store = loc.store(&env.home);
    let store_kind = entry_kind(&store);
    // 判断「目录是否存在」跟随软链：通用仓库本身可以是链到别处的目录
    let creates_store = !store.is_dir();
    let store_taken = creates_store && store_kind != EntryKind::Missing;
    // 包里那几份的指纹只在有同名的时候才算：第一次要用时这次要装的一起算（整包只解一遍），之后查表
    let all_paths: Vec<String> = request
        .paths
        .iter()
        .map(|p| p.trim_matches('/').to_string())
        .collect();
    let prints = std::cell::OnceCell::<PackagePrints>::new();
    let print_of = |path: &str| -> Option<String> {
        prints
            .get_or_init(|| fingerprints(&all_paths))
            .get(path)
            .cloned()
            .flatten()
    };

    let repo_name = request
        .repo
        .rsplit('/')
        .next()
        .unwrap_or(&request.repo)
        .to_string();
    let mut names = BTreeSet::new();
    let items: Vec<InstallItem> = request
        .paths
        .iter()
        .map(|raw| {
            let path = raw.trim_matches('/').to_string();
            let name = path
                .rsplit('/')
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or(&repo_name)
                .to_string();
            let dest = store.join(&name);
            let mut found = Existing::Other;
            let blocked = if !usable_name(&name) {
                Some(crate::t!("market.install.badName", name = name))
            } else if store_taken {
                Some(crate::t!(
                    "market.install.storeTaken",
                    store = loc.store_phrase()
                ))
            } else if !names.insert(name.clone()) {
                Some(crate::t!("market.install.dupInBatch", name = name))
            } else if entry_kind(&dest) == EntryKind::Missing {
                None
            } else {
                found = existing(&dest, print_of(&path).as_deref(), None);
                (found == Existing::Other).then(|| {
                    crate::t!(
                        "market.install.alreadyThere",
                        store = loc.store_phrase(),
                        name = name
                    )
                })
            };
            InstallItem {
                name,
                path,
                dest,
                overwrites: blocked.is_none() && found == Existing::Differs,
                same: blocked.is_none() && found == Existing::Same,
                blocked,
                linked_by: Vec::new(),
            }
        })
        .collect();

    let ready: Vec<Skill> = items
        .iter()
        .filter(|i| i.blocked.is_none())
        .map(|i| Skill {
            name: i.name.clone(),
            path: i.dest.clone(),
            description: None,
        })
        .collect();
    let source = loc.store_source(&store, ready);

    let chosen = |id: &str| request.harness_ids.iter().any(|h| h == id);
    let projects: Vec<PathBuf> = match &loc {
        Location::Global => Vec::new(),
        Location::Project(p) => vec![p.clone()],
    };
    // 全部 agent 的目标都看（安装页要知道没勾的那几行那里有没有同名的），链接只给勾选的建
    let targets: Vec<Target> =
        discovery::targets(env, harnesses, &projects, std::slice::from_ref(&source))
            .into_iter()
            .filter(|t| skills::domain_key(&t.scope) == location)
            .collect();

    let mut direct: BTreeSet<String> = harnesses
        .iter()
        .filter(|h| reads_store_directly(h, &loc, &store))
        .map(|h| h.id.clone())
        .collect();
    let path_of = |name: &str| {
        items
            .iter()
            .find(|i| i.name == name)
            .map(|i| i.path.clone())
            .unwrap_or_default()
    };
    // 目录整个就是通用仓库（写法相同、解析后相同、或整目录链过去）：也是直接读——勾选的才算进 `direct_readers`
    let mut link_targets = Vec::new();
    let mut agent_dirs = Vec::new();
    let mut linked_by: BTreeMap<String, Vec<String>> = BTreeMap::new();
    // 指向别处的软链接（`agent_dirs` 里的序号、skill 名、链接）：看完全部目录再认是不是指向别家要被替换的那份（#552）
    let mut pointers: Vec<(usize, String, PathBuf)> = Vec::new();
    for t in targets {
        let id = column_of(&t).to_string();
        if direct.contains(&id) {
            continue;
        }
        if same_place(&t.path, &store) || t.linked_whole_to.as_deref() == Some(source.id.as_str()) {
            if chosen(&id) {
                direct.insert(id);
            }
            continue;
        }
        // 已有同名的：同一份不动；内容不同的文件夹可以换成链接（#511）；别的链接、断链、文件不动。
        // 它读的别的文件夹里已有同名 skill 的也不动（#487：再链一条同名会出现两次）
        let (mut taken, mut replaces, mut has) = (Vec::new(), Vec::new(), Vec::new());
        for s in &source.skills {
            let at = t.path.join(&s.name);
            if entry_kind(&at) == EntryKind::Missing {
                if skills::reads_name(&t, &s.name) {
                    taken.push(s.name.clone());
                }
                continue;
            }
            // 它还读的别处已有同名的：换成链接也会出现两次，不动
            let elsewhere = skills::other_reads(&t)
                .into_iter()
                .any(|d| d.path.join(&s.name).join("SKILL.md").is_file());
            if elsewhere {
                taken.push(s.name.clone());
                continue;
            }
            if matches!(entry_kind(&at), EntryKind::Symlink(_)) && same_real(&at, &s.path) {
                linked_by
                    .entry(s.name.clone())
                    .or_default()
                    .push(id.clone());
            }
            match existing(&at, print_of(&path_of(&s.name)).as_deref(), Some(&s.path)) {
                Existing::Same => has.push(s.name.clone()),
                Existing::Differs => replaces.push(s.name.clone()),
                Existing::Other => {
                    if matches!(entry_kind(&at), EntryKind::Symlink(_)) {
                        pointers.push((agent_dirs.len(), s.name.clone(), at.clone()));
                    }
                    taken.push(s.name.clone());
                }
            }
        }
        agent_dirs.push(AgentDir {
            harness_id: id.clone(),
            dir: t.path.clone(),
            chosen: chosen(&id),
            taken,
            replaces,
            has,
            linked_by: BTreeMap::new(),
        });
        if chosen(&id) {
            link_targets.push(t);
        }
    }
    // 指向别家要被替换的那份的软链接（#552）：那一家换成链接后它跟着用上新版，不算「已有同名」；
    // 记在那一家（风险提醒里点名），那一家没换成时执行结果里照实算没链上（`unlinked`）
    for (i, name, at) in pointers {
        let leads: Vec<usize> = (0..agent_dirs.len())
            .filter(|&j| {
                j != i
                    && agent_dirs[j].replaces.contains(&name)
                    && same_real(&at, &agent_dirs[j].dir.join(&name))
            })
            .collect();
        if leads.is_empty() {
            continue;
        }
        let follower = agent_dirs[i].harness_id.clone();
        agent_dirs[i].taken.retain(|n| n != &name);
        agent_dirs[i].has.push(name.clone());
        for j in leads {
            agent_dirs[j]
                .linked_by
                .entry(name.clone())
                .or_default()
                .push(follower.clone());
        }
    }
    let direct_readers: Vec<String> = harnesses
        .iter()
        .filter(|h| direct.contains(&h.id))
        .map(|h| h.id.clone())
        .collect();
    let items = items
        .into_iter()
        .map(|mut i| {
            if i.overwrites {
                i.linked_by = linked_by.remove(&i.name).unwrap_or_default();
            }
            i
        })
        .collect();

    let cells: Vec<CellRef> = link_targets
        .iter()
        .flat_map(|t| {
            source.skills.iter().map(|s| CellRef {
                source_id: source.id.clone(),
                skill: s.name.clone(),
                target_id: t.id.clone(),
            })
        })
        .collect();
    let links = skills::propose_links(std::slice::from_ref(&source), &link_targets, &cells);

    Ok(InstallPlan {
        location,
        store_dir: store,
        store_phrase: loc.store_phrase(),
        creates_store,
        items,
        direct_readers,
        links,
        agent_dirs,
    })
}

/// 放到位了、但没给勾了的 agent 链上的：计划时那里已有同名的（不出动作），和建链接失败的（M14）；
/// 指向别家那份的链接、那一家这次没换成链接的（#552：读到的仍是原来那份）。`swapped` 是这次换成了链接的那几处
fn unlinked(
    plan: &InstallPlan,
    placed: &[&InstallItem],
    links: &SyncReport,
    swapped: &[(PathBuf, PathBuf)],
) -> Vec<Unlinked> {
    let mut out = Vec::new();
    for d in plan.agent_dirs.iter().filter(|d| d.chosen) {
        for item in placed.iter() {
            // 它跟着的那一家（`linked_by` 里有它）这次一处都没换成链接
            let lead_kept = || {
                let leads: Vec<PathBuf> = plan
                    .agent_dirs
                    .iter()
                    .filter(|o| {
                        o.linked_by
                            .get(&item.name)
                            .is_some_and(|ids| ids.contains(&d.harness_id))
                    })
                    .map(|o| o.dir.join(&item.name))
                    .collect();
                !leads.is_empty() && !leads.iter().any(|l| swapped.iter().any(|(s, _)| s == l))
            };
            if d.taken.contains(&item.name) || (d.has.contains(&item.name) && lead_kept()) {
                out.push(Unlinked {
                    harness_id: d.harness_id.clone(),
                    name: item.name.clone(),
                    reason: crate::t!("market.install.linkTaken"),
                });
            }
        }
    }
    for e in &links.entries {
        let Outcome::Failed(reason) = &e.outcome else {
            continue;
        };
        // 几家共用一个目录（Amp、Kimi、Replit）时链接按路径去重只有一条：算到每一个勾了的头上
        for d in plan
            .agent_dirs
            .iter()
            .filter(|d| d.chosen && d.dir == e.action.target)
        {
            out.push(Unlinked {
                harness_id: d.harness_id.clone(),
                name: e.action.item_name.clone(),
                reason: reason.clone(),
            });
        }
    }
    out
}

/// `archive::extract` 的形状
type ExtractFn = dyn Fn(&[u8], &[Pick]) -> Vec<MarketResult<()>>;

/// 解包、算本地指纹（`git` 记进安装记录，比改没改用 `LocalSha::is`）、读提交 SHA：
/// 生产用 T1 / T2 的实现，测试换成不依赖它们的替身
pub(crate) struct Ops<'a> {
    pub(crate) extract: &'a ExtractFn,
    pub(crate) local_sha: &'a dyn Fn(&Path) -> io::Result<treehash::LocalSha>,
    pub(crate) commit_sha: &'a dyn Fn(&[u8]) -> MarketResult<String>,
    /// 建链这一步（测试模拟文件系统回「不支持」，见 `sync::execute_with`）
    pub(crate) link: &'a dyn Fn(&Path, &Path, LinkStyle) -> io::Result<()>,
}

fn real_ops() -> Ops<'static> {
    Ops {
        extract: &archive::extract,
        local_sha: &treehash::local_sha,
        commit_sha: &archive::commit_sha,
        link: &crate::fs::create_link,
    }
}

/// 按计划装：解包到落点、需要时把通用仓库记进 `subs`、建链接、产出 `records`。
/// `commit_sha` 由调用方先用 `archive::commit_sha` 读出，`now` 是 unix 秒。
///
/// - 计划里被拒的、执行这一刻落点已经有东西（计划时没有）的，进 `failed`，不动；
/// - 落点上内容不同的同名文件夹（`overwrites`，#511）：执行这一刻仍是真实文件夹才挪进 `at.hold_root`，
///   新版解到原处；解不成就把它放回去。撤销放回，那一窗消失时进废纸篓（#509）；
/// - 落点上内容相同的（`same`）：不再放，只补安装记录与链接；撤销时文件夹不动；
/// - 勾了的 agent 目录里内容不同的同名文件夹（`AgentDir::replaces`）：挪进暂存、原处换成指向落点的链接，
///   链接建不成就放回去（照样算没链上）；
/// - 通用仓库是这个位置自己的来源（`subscriptions::is_own`）：永远算已订阅，按订阅的约定不进
///   记录；扫描时 `discovery::sources` 把它读进来，来源下拉里就有它。只有它不算自己的来源时才记；
/// - 链接只给真正放到位的 skill 建；建不了链接的自动改放副本并记进 `copies` 的记录（`sync::execute`）；
/// - 放到位但算不出 tree SHA 的（解包后又被动了、读不了）照样算装好，只是不写安装记录：
///   没有记下的版本就无从比较更新。
///
/// `copies` 是副本记录所在的数据目录（`copies.json`）：建不了链接改放副本时要记账
#[allow(clippy::too_many_arguments)]
pub fn execute(
    plan: &InstallPlan,
    archive: &[u8],
    commit_sha: &str,
    repo: &str,
    branch: &str,
    now: u64,
    subs: &mut Subscriptions,
    copies: &crate::store::Store,
    at: &Placement,
) -> InstallOutcome {
    let source = Provenance {
        archive,
        commit_sha,
        repo,
        branch,
        now,
    };
    execute_with(plan, &source, subs, Some(copies), at, &real_ops())
}

/// 这次装的包与它的来历
pub(crate) struct Provenance<'a> {
    pub(crate) archive: &'a [u8],
    pub(crate) commit_sha: &'a str,
    pub(crate) repo: &'a str,
    pub(crate) branch: &'a str,
    pub(crate) now: u64,
}

/// 覆盖原有同名文件夹要用的（#511）：暂存处（与删原件同一个），与此刻的安装记录（覆盖掉的那份若有记录，撤销时放回）
pub struct Placement<'a> {
    pub hold_root: &'a Path,
    pub records: &'a [InstallRecord],
}

pub(crate) fn execute_with(
    plan: &InstallPlan,
    from: &Provenance,
    subs: &mut Subscriptions,
    copies: Option<&crate::store::Store>,
    at: &Placement,
    ops: &Ops,
) -> InstallOutcome {
    let mut out = InstallOutcome::default();
    let Some(loc) = parse_location(&plan.location) else {
        for item in &plan.items {
            out.failed.insert(
                item.name.clone(),
                crate::t!("market.install.unknownLocation", location = plan.location),
            );
        }
        return out;
    };
    let taken_now = |item: &InstallItem| out_failed_taken(&loc, item, entry_kind(&item.dest));
    let mut ready: Vec<&InstallItem> = Vec::new();
    let mut kept: Vec<&InstallItem> = Vec::new();
    for item in &plan.items {
        if let Some(reason) = &item.blocked {
            out.failed.insert(item.name.clone(), reason.clone());
        } else if let Some(reason) = taken_now(item) {
            // 出计划到按下安装之间落点变了（别的工具放了同名的、原来那份没了或换成了链接）：不动
            out.failed.insert(item.name.clone(), reason);
        } else if item.same && entry_kind(&item.dest) == EntryKind::Dir {
            kept.push(item);
        } else {
            ready.push(item);
        }
    }
    if ready.is_empty() && kept.is_empty() {
        return out;
    }

    if !plan.store_dir.is_dir() {
        if let Err(e) = std::fs::create_dir_all(&plan.store_dir) {
            log_raw("create-store", &plan.store_dir, &e);
            for item in ready {
                out.failed
                    .insert(item.name.clone(), crate::t!("market.install.mkStoreFailed"));
            }
            return out;
        }
    }
    subscribe_store(subs, &loc, &plan.store_dir);

    // 覆盖：原来那份先挪进暂存，落点空出来再解包
    let mut held: BTreeMap<String, PathBuf> = BTreeMap::new();
    ready.retain(|item| {
        // 原来那份在这期间没了：照新装
        if !item.overwrites || entry_kind(&item.dest) == EntryKind::Missing {
            return true;
        }
        match sync::hold(&item.dest, at.hold_root) {
            Ok(h) => {
                held.insert(item.name.clone(), h);
                true
            }
            Err(e) => {
                log_raw("hold-existing", &item.dest, &e);
                out.failed
                    .insert(item.name.clone(), crate::t!("market.install.holdFailed"));
                false
            }
        }
    });

    let picks: Vec<Pick> = ready
        .iter()
        .map(|i| Pick {
            path: i.path.clone(),
            dest: i.dest.clone(),
        })
        .collect();
    let mut results = (ops.extract)(from.archive, &picks).into_iter();
    let mut placed: Vec<&InstallItem> = Vec::new();
    for item in ready {
        let failed = match results.next() {
            Some(Ok(())) if entry_kind(&item.dest) == EntryKind::Dir => None,
            Some(Ok(())) => Some(crate::t!("market.install.notDirAfterExtract")),
            Some(Err(e)) => Some(e),
            None => Some(crate::t!("market.install.noExtractResult")),
        };
        match failed {
            None => placed.push(item),
            Some(reason) => {
                // 新版没放成：原来那份放回原处（落点空着才放）
                if let Some(h) = held.remove(&item.name) {
                    if let Outcome::Failed(why) = put_back(&h, &item.dest, true).outcome {
                        log_raw("put-back-existing", &item.dest, &why);
                    }
                }
                out.failed.insert(item.name.clone(), reason);
            }
        }
    }
    out.replaced += held.len();

    // agent 目录里内容不同的同名文件夹：挪进暂存，原处换成指向落点的链接
    let kept_names: BTreeSet<String> = kept.iter().map(|i| i.name.clone()).collect();
    let usable: Vec<&InstallItem> = placed.iter().chain(kept.iter()).copied().collect();
    let dests: BTreeSet<&Path> = usable.iter().map(|i| i.dest.as_path()).collect();
    let mut swaps: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut hold_failed: Vec<(PathBuf, String)> = Vec::new();
    let mut actions: Vec<PlannedAction> = plan
        .links
        .iter()
        .filter(|a| {
            matches!(a.kind, ActionKind::Create | ActionKind::PlaceCopy)
                && dests.contains(a.source_path.as_path())
        })
        .cloned()
        .collect();
    for d in plan.agent_dirs.iter().filter(|d| d.chosen) {
        for item in usable.iter().filter(|i| d.replaces.contains(&i.name)) {
            let spot = d.dir.join(&item.name);
            // 几家共用一个目录时只换一次
            if swaps.iter().any(|(s, _)| s == &spot) {
                continue;
            }
            match sync::hold(&spot, at.hold_root) {
                Ok(h) => {
                    swaps.push((spot.clone(), h));
                    actions.push(PlannedAction {
                        kind: ActionKind::Create,
                        item_name: item.name.clone(),
                        source_path: item.dest.clone(),
                        target_path: spot,
                        target: d.dir.clone(),
                    });
                }
                Err(e) => {
                    // 挪不走（跨卷、没权限）：原样留着，照实算这个目录的勾了的 agent 没链上
                    log_raw("hold-agent-copy", &spot, &e);
                    hold_failed.push((d.dir.clone(), item.name.clone()));
                }
            }
        }
    }
    out.links = sync::execute_with(&actions, false, loc.link_style(), copies, ops.link);
    let done = |kind: ActionKind| -> Vec<(PathBuf, PathBuf)> {
        out.links
            .entries
            .iter()
            .filter(|e| e.action.kind == kind && e.outcome == Outcome::Created)
            .map(|e| (e.action.target_path.clone(), e.action.source_path.clone()))
            .collect()
    };
    out.undo.links = done(ActionKind::Create);
    out.undo.copies = done(ActionKind::PlaceCopy);
    // 链接（或改放的副本）没建成的那几处：原来那份放回去
    let linked: BTreeSet<PathBuf> = out
        .links
        .entries
        .iter()
        .filter(|e| e.outcome == Outcome::Created)
        .map(|e| e.action.target_path.clone())
        .collect();
    for (spot, h) in swaps {
        if linked.contains(&spot) {
            out.replaced += 1;
            out.undo.replaced.push((spot, h));
        } else if let Outcome::Failed(reason) = put_back(&h, &spot, true).outcome {
            // 放不回去（原处被链接失败留下的东西占着）：原来那份留在暂存处，日志里记一笔
            log_raw("put-back-agent-copy", &spot, &reason);
        }
    }
    out.unlinked = unlinked(plan, &usable, &out.links, &out.undo.replaced);
    for (dir, name) in hold_failed {
        for d in plan.agent_dirs.iter().filter(|d| d.chosen && d.dir == dir) {
            out.unlinked.push(Unlinked {
                harness_id: d.harness_id.clone(),
                name: name.clone(),
                reason: crate::t!("market.install.holdFailed"),
            });
        }
    }

    let record_before = |name: &str| {
        at.records
            .iter()
            .find(|r| r.location == plan.location && r.name == name)
            .cloned()
    };
    for item in usable {
        out.installed.push(item.name.clone());
        let local = (ops.local_sha)(&item.dest).ok();
        if let Some((tree_sha, content)) = local.and_then(|l| Some((l.git?, l.content))) {
            out.records.push(InstallRecord {
                name: item.name.clone(),
                location: plan.location.clone(),
                repo: from.repo.to_string(),
                branch: from.branch.to_string(),
                path: item.path.clone(),
                tree_sha,
                content_sha: Some(content),
                commit_sha: from.commit_sha.to_string(),
                installed_at: from.now,
            });
        }
        let held_old = held.remove(&item.name);
        out.undo.items.push(UndoItem {
            location: plan.location.clone(),
            name: item.name.clone(),
            placed: item.dest.clone(),
            record_before: (kept_names.contains(&item.name) || held_old.is_some())
                .then(|| record_before(&item.name))
                .flatten(),
            held_old,
            kept: kept_names.contains(&item.name),
        });
    }
    out
}

/// 按下安装这一刻落点和计划时对不上：计划时空着的现在有东西了、计划时那份同名文件夹换成了链接或文件。
/// 对得上为 None（计划时那份这期间没了的照新装）
fn out_failed_taken(loc: &Location, item: &InstallItem, now: EntryKind) -> Option<String> {
    let expected_dir = item.overwrites || item.same;
    let ok = match now {
        EntryKind::Missing => true,
        EntryKind::Dir => expected_dir,
        _ => false,
    };
    (!ok).then(|| {
        crate::t!(
            "market.install.alreadyThere",
            store = loc.store_phrase(),
            name = item.name
        )
    })
}

/// 通用仓库成为这个位置的来源：它是这个位置自己的来源时（用户级的 `~/.agents/skills`、
/// 项目的 `<项目>/.agents/skills` 都是）天然已订阅，不进记录；否则记下
fn subscribe_store(subs: &mut Subscriptions, loc: &Location, store: &Path) {
    let key = loc.key();
    let source = loc.store_source(store, Vec::new());
    if subscriptions::is_own(&source, &key, &[]) {
        return;
    }
    subs.entry(key).or_default().insert(normalize(store));
}

/// 更新这些 skill。`archives`：(`owner/repo`, 分支) → 整包字节；`records` 是此刻的 `installs.json`
/// （撤销时要把更新前的那条放回去）。
/// 本地改过的只有 `overwrite_modified` 为真才覆盖，否则记进 `failed`。旧版挪进 `hold_root`。
/// 改没改在这一刻重算（查更新之后用户可能又动过），算不出按改过处理。
/// 更新后的记录进 `records`，从 lock 认出来的也记一条 Sophia 的：以后以它为准
pub fn execute_update(
    updates: &[UpdateInfo],
    records: &[InstallRecord],
    archives: &BTreeMap<(String, String), Vec<u8>>,
    overwrite_modified: bool,
    hold_root: &Path,
    now: u64,
) -> InstallOutcome {
    let batch = UpdateBatch {
        records,
        archives,
        overwrite_modified,
        hold_root,
        now,
    };
    execute_update_with(updates, &batch, &real_ops())
}

pub(crate) struct UpdateBatch<'a> {
    pub(crate) records: &'a [InstallRecord],
    pub(crate) archives: &'a BTreeMap<(String, String), Vec<u8>>,
    pub(crate) overwrite_modified: bool,
    pub(crate) hold_root: &'a Path,
    pub(crate) now: u64,
}

pub(crate) fn execute_update_with(
    updates: &[UpdateInfo],
    batch: &UpdateBatch,
    ops: &Ops,
) -> InstallOutcome {
    let mut out = InstallOutcome::default();
    for u in updates {
        let target = UpdateTarget {
            location: u.location.clone(),
            name: u.name.clone(),
        };
        match update_one(u, batch, ops) {
            Ok((record, item)) => {
                out.installed.push(u.name.clone());
                out.updated.push(target);
                out.records.extend(record);
                out.undo.items.push(item);
            }
            // 在这里做不成的（包里有不收的、本地改过、放不到位……）再试一次也一样：不给重试
            Err(reason) => out.fail_update(&target, reason, false),
        }
    }
    out
}

fn update_one(
    u: &UpdateInfo,
    batch: &UpdateBatch,
    ops: &Ops,
) -> Result<(Option<InstallRecord>, UndoItem), String> {
    let Some(bytes) = batch.archives.get(&(u.repo.clone(), u.branch.clone())) else {
        return Err(crate::t!("market.update.noDownload"));
    };
    // 落点本身是链接时不顺着它去改别处的原件
    if entry_kind(&u.dir) != EntryKind::Dir {
        return Err(crate::t!("market.update.localGone"));
    }
    let record_before = batch
        .records
        .iter()
        .find(|r| r.location == u.location && r.name == u.name)
        .cloned();
    // 记录里排除杂项的指纹只在它说的就是这一版时才用
    let recorded_content = record_before
        .as_ref()
        .filter(|r| r.tree_sha == u.recorded_tree_sha)
        .and_then(|r| r.content_sha.as_deref());
    let modified = !(ops.local_sha)(&u.dir)
        .is_ok_and(|l| l.unchanged_since(&u.recorded_tree_sha, recorded_content));
    if modified && !batch.overwrite_modified {
        return Err(crate::t!("market.update.localModified", name = u.name));
    }
    let parent = u
        .dir
        .parent()
        .ok_or_else(|| crate::t!("market.update.noParent"))?;

    // 新版先解到落点旁边的临时目录（同盘，放到位是一次改名）；点开头，扫描不认
    let temp = parent.join(format!(".sophia-update-{}", stamp()));
    let fresh = temp.join(&u.name);
    let pick = Pick {
        path: u.path.clone(),
        dest: fresh.clone(),
    };
    let extracted = (ops.extract)(bytes, std::slice::from_ref(&pick))
        .into_iter()
        .next()
        .unwrap_or_else(|| Err(crate::t!("market.install.noExtractResult")));
    let cleanup = || {
        if entry_kind(&temp) == EntryKind::Dir {
            let _ = std::fs::remove_dir_all(&temp);
        }
    };
    if let Err(e) = extracted {
        cleanup();
        return Err(e);
    }
    if entry_kind(&fresh) != EntryKind::Dir {
        cleanup();
        return Err(crate::t!("market.update.freshNotDir"));
    }

    let held = match sync::hold(&u.dir, batch.hold_root) {
        Ok(held) => held,
        Err(e) => {
            cleanup();
            log_raw("hold-old-version", &u.dir, &e);
            return Err(crate::t!("market.update.holdFailed"));
        }
    };
    if let Err(e) = std::fs::rename(&fresh, &u.dir) {
        // 新版放不到位：旧版放回原处
        log_raw("place-new-version", &u.dir, &e);
        let _ = std::fs::rename(&held, &u.dir);
        if let Some(slot) = held.parent() {
            sync::drop_slot(slot);
        }
        cleanup();
        return Err(crate::t!("market.update.placeFailed"));
    }
    let _ = std::fs::remove_dir(&temp);

    let record = (ops.local_sha)(&u.dir)
        .ok()
        .and_then(|l| Some((l.git?, l.content)))
        .map(|(tree_sha, content)| InstallRecord {
            name: u.name.clone(),
            location: u.location.clone(),
            repo: u.repo.clone(),
            branch: u.branch.clone(),
            path: u.path.clone(),
            tree_sha,
            content_sha: Some(content),
            commit_sha: (ops.commit_sha)(bytes).unwrap_or_default(),
            installed_at: batch.now,
        });
    let item = UndoItem {
        location: u.location.clone(),
        name: u.name.clone(),
        placed: u.dir.clone(),
        held_old: Some(held),
        kept: false,
        record_before,
    };
    Ok((record, item))
}

fn stamp() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default()
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn parent_of(path: &Path) -> PathBuf {
    path.parent().map(Path::to_path_buf).unwrap_or_default()
}

/// 撤销一次装或更新：链接删掉、放到位的移进 `hold_root`、旧版放回，`records` 还原。
/// 每一步先看现场，被改过的不动、如实上报：
/// - 链接仍是指向落点的软链才删（`sync::execute` 的 Unlink 删前重校验），先于挪文件夹做；
/// - 放的副本仍在副本记录里、没被改过才挪进暂存（`copies` 是记录所在的数据目录；不给时如实报失败），
///   同样先于挪文件夹做；被改过的交还给 agent；
/// - 放到位的仍是真实文件夹才挪；挪不进暂存处（跨磁盘等）退回移进废纸篓；
/// - 旧版（更新换下的、覆盖换下的原有同名文件夹）只在原处空着时放回（新版挪走了，或撤销前已经不在了）；
///   没放回的留在暂存处，不在返回的里面（退出 / 启动时 `sync::release_held` 再收）；
/// - agent 目录里换成链接的原有同名文件夹（#511）：链接删掉、原处空着时放回；
/// - 落点上原来就是同一份的（`kept`）：文件夹不动，只还原记录；
/// - 文件夹这一步成了，才还原它的安装记录（新装的去掉，更新的放回更新前那条；
///   新版挪走了而旧版没放回的也去掉——那里已经没有东西）。
///
/// 通用仓库是这次新建的、撤完空了，也留着（见模块说明）。
///
/// 另外返回这次挪进暂存的（撤掉的新版）：撤过就没有再撤的机会，调用方当场 `sync::release_items`。
/// 只收它们：没放回的旧版不收（`InstallUndo::held_items` 是撤销作废时用的，这里不能并进去）
pub fn undo(
    undo: &InstallUndo,
    hold_root: &Path,
    records: &mut Vec<InstallRecord>,
    copies: Option<&crate::store::Store>,
) -> (SyncReport, Vec<PathBuf>) {
    let unlinks: Vec<PlannedAction> = undo
        .links
        .iter()
        .map(|(link, dest)| PlannedAction {
            kind: ActionKind::Unlink,
            item_name: file_name(link),
            source_path: dest.clone(),
            target_path: link.clone(),
            target: parent_of(link),
        })
        .collect();
    let mut entries = sync::execute(&unlinks, false, LinkStyle::Absolute, None).entries;
    // 放的副本：同撤链（`sync::execute` 认出记录在案的副本，重校验后挪进暂存、删记录）。
    // 要在挪走落点之前：重校验时副本对应的原件还得在
    let removes: Vec<PlannedAction> = undo
        .copies
        .iter()
        .map(|(copy, original)| PlannedAction {
            kind: ActionKind::Unlink,
            item_name: file_name(copy),
            source_path: original.clone(),
            target_path: copy.clone(),
            target: parent_of(copy),
        })
        .collect();
    entries.extend(sync::execute(&removes, false, LinkStyle::Absolute, copies).entries);
    // agent 目录里换成链接的原有同名文件夹（#511）：链接删掉之后放回原处
    for (spot, held_at) in &undo.replaced {
        entries.push(put_back(held_at, spot, true));
    }

    let mut held = Vec::new();
    for item in &undo.items {
        // 原来就是同一份：文件夹不动，只还原记录
        if item.kept {
            installs::remove(records, &item.location, &item.name);
            if let Some(before) = &item.record_before {
                installs::upsert(records, before.clone());
            }
            continue;
        }
        // 新版早已不在（删了，或被换成了别的）：原处被占着时同挪走了一样，说原处被占（#561）
        let gone = entry_kind(&item.placed) != EntryKind::Dir;
        let (away, now_held) = move_away(&item.placed, hold_root);
        held.extend(now_held);
        let moved = away.outcome == Outcome::Removed;
        entries.push(away);
        let mut restored = item.held_old.is_none();
        if let Some(held) = &item.held_old {
            let back = put_back(held, &item.placed, moved || gone);
            restored = back.outcome == Outcome::Created;
            entries.push(back);
        }
        // 新版已经不在、旧版放回了的（#552）也还原记录：那里现在是旧版
        if moved || (restored && item.held_old.is_some()) {
            installs::remove(records, &item.location, &item.name);
            if let (true, Some(before)) = (restored, &item.record_before) {
                installs::upsert(records, before.clone());
            }
        }
    }
    (SyncReport { entries }, held)
}

/// 放到位的文件夹移进暂存；挪不过去退回废纸篓（`sync::trash` 同样先重校验是真实目录）。
/// 挪进了暂存时另给暂存处
fn move_away(placed: &Path, hold_root: &Path) -> (ReportEntry, Option<PathBuf>) {
    let action = PlannedAction {
        kind: ActionKind::DeleteSource,
        item_name: file_name(placed),
        source_path: placed.to_path_buf(),
        target_path: placed.to_path_buf(),
        target: parent_of(placed),
    };
    let mut held = None;
    let outcome = if entry_kind(placed) != EntryKind::Dir {
        Outcome::Failed(crate::t!("market.undo.placedGone"))
    } else {
        match sync::hold(placed, hold_root)
            .map(|at| held = Some(at))
            .or_else(|_| sync::trash(placed))
        {
            Ok(()) => Outcome::Removed,
            Err(e) => Outcome::Failed(
                sync::io_fail("move-installed", placed, &e)
                    .reason_or(|| crate::t!("market.undo.moveFailed")),
            ),
        }
    };
    let entry = ReportEntry {
        action,
        outcome,
        fail_kind: None,
        detail: None,
    };
    (entry, held)
}

/// 更新前的旧版从暂存处放回原处。原处空着就放（新版没挪成、但已经不在了的也放，#552）；
/// 被占着时按新版挪没挪走报原因（`new_cleared`：挪走了，或早已不在）
fn put_back(held: &Path, orig: &Path, new_cleared: bool) -> ReportEntry {
    let action = PlannedAction {
        kind: ActionKind::Create,
        item_name: file_name(orig),
        source_path: held.to_path_buf(),
        target_path: orig.to_path_buf(),
        target: parent_of(orig),
    };
    let outcome = if entry_kind(orig) != EntryKind::Missing {
        Outcome::Failed(if new_cleared {
            crate::t!("market.undo.origOccupied")
        } else {
            crate::t!("market.undo.freshNotMoved")
        })
    } else if entry_kind(held) != EntryKind::Dir {
        Outcome::Failed(crate::t!("market.undo.heldGone"))
    } else {
        match std::fs::rename(held, orig) {
            Ok(()) => {
                if let Some(slot) = held.parent() {
                    sync::drop_slot(slot);
                }
                Outcome::Created
            }
            Err(e) => Outcome::Failed(
                sync::io_fail("put-back-old", orig, &e)
                    .reason_or(|| crate::t!("market.undo.putBackFailed")),
            ),
        }
    };
    ReportEntry {
        action,
        outcome,
        fail_kind: None,
        detail: None,
    }
}

/// 测试用的替身：不依赖 T1 / T2 的实现。包字节就是 `SKILL.md` 的正文，不同字节＝不同版本
#[cfg(test)]
pub(crate) mod testkit {
    use super::*;
    use sha1::{Digest, Sha1};

    pub(crate) fn fake_extract(archive: &[u8], picks: &[Pick]) -> Vec<MarketResult<()>> {
        picks
            .iter()
            .map(|p| {
                if entry_kind(&p.dest) != EntryKind::Missing {
                    return Err("落点已经有东西".to_string());
                }
                std::fs::create_dir_all(&p.dest).map_err(|e| e.to_string())?;
                let name = file_name(&p.dest);
                let body = String::from_utf8_lossy(archive);
                std::fs::write(
                    p.dest.join("SKILL.md"),
                    format!("---\nname: {name}\n---\n{body}"),
                )
                .map_err(|e| e.to_string())
            })
            .collect()
    }

    /// 按相对路径排序后把路径与内容一起算 SHA-1：只求「内容一样 ⇔ 指纹一样」，不是 git 的算法
    pub(crate) fn fake_tree_sha(dir: &Path) -> io::Result<String> {
        fake_sha(dir, |_| false)
    }

    /// `treehash::local_sha` 的替身：排除杂项的两种同样排除（名单用真的）
    pub(crate) fn fake_local_sha(dir: &Path) -> io::Result<treehash::LocalSha> {
        Ok(treehash::LocalSha {
            git: Some(fake_sha(dir, |_| false)?),
            content: fake_sha(dir, treehash::is_ignored)?,
            content_with_gitignore: Some(fake_sha(dir, |part| {
                treehash::is_ignored(part) && !part.eq_ignore_ascii_case(".gitignore")
            })?),
        })
    }

    fn fake_sha(dir: &Path, skip: impl Fn(&str) -> bool) -> io::Result<String> {
        if entry_kind(dir) != EntryKind::Dir {
            return Err(io::Error::other("不是文件夹"));
        }
        let mut files = Vec::new();
        walk(dir, dir, &mut files)?;
        files.retain(|(rel, _)| {
            !Path::new(rel)
                .iter()
                .any(|part| skip(&part.to_string_lossy()))
        });
        files.sort();
        let mut hasher = Sha1::new();
        for (rel, bytes) in files {
            hasher.update(rel.as_bytes());
            hasher.update([0]);
            hasher.update(&bytes);
            hasher.update([0]);
        }
        Ok(hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect())
    }

    fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, Vec<u8>)>) -> io::Result<()> {
        for e in std::fs::read_dir(dir)? {
            let path = e?.path();
            if path.is_dir() {
                walk(root, &path, out)?;
            } else {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                out.push((rel, std::fs::read(&path)?));
            }
        }
        Ok(())
    }

    pub(crate) fn fake_commit(_: &[u8]) -> MarketResult<String> {
        Ok("c".repeat(40))
    }

    pub(crate) fn ops() -> Ops<'static> {
        Ops {
            extract: &fake_extract,
            local_sha: &fake_local_sha,
            commit_sha: &fake_commit,
            link: &crate::fs::create_link,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testkit::*;
    use super::*;
    use crate::market::UpdateOrigin;
    use crate::test_support::TempTree;
    use std::collections::HashMap;

    /// 不覆盖原有同名文件夹的测试用：暂存处用不到
    fn nowhere() -> Placement<'static> {
        Placement {
            hold_root: Path::new("/nonexistent-sophia-hold"),
            records: &[],
        }
    }

    fn env_at(home: &Path) -> Env {
        Env {
            apps: Vec::new(),
            home: home.to_path_buf(),
            vars: HashMap::new(),
        }
    }

    /// harness 表里的真实条目（路径按临时 HOME 解析）
    fn harnesses(env: &Env, ids: &[&str]) -> Vec<Harness> {
        discovery::all_harnesses(env)
            .into_iter()
            .filter(|h| ids.contains(&h.id.as_str()))
            .collect()
    }

    fn request(location: &str, paths: &[&str], ids: &[&str]) -> SkillInstallRequest {
        SkillInstallRequest {
            repo: "anthropics/skills".into(),
            branch: "main".into(),
            paths: paths.iter().map(|s| s.to_string()).collect(),
            location: location.into(),
            harness_ids: ids.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn provenance(archive: &[u8]) -> Provenance<'_> {
        Provenance {
            archive,
            commit_sha: "abc123",
            repo: "anthropics/skills",
            branch: "main",
            now: 1_700_000_000,
        }
    }

    /// 整棵树的样子：相对路径 → 类别与内容（文件读内容，软链读写着的目标）
    fn snapshot(root: &Path) -> BTreeMap<String, String> {
        fn go(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let path = e.path();
                let rel = path.strip_prefix(root).unwrap().display().to_string();
                match entry_kind(&path) {
                    EntryKind::Symlink(to) => {
                        out.insert(rel, format!("link {}", to.display()));
                    }
                    EntryKind::Dir => {
                        out.insert(rel, "dir".into());
                        go(root, &path, out);
                    }
                    _ => {
                        out.insert(rel, std::fs::read_to_string(&path).unwrap_or_default());
                    }
                }
            }
        }
        let mut out = BTreeMap::new();
        go(root, root, &mut out);
        out
    }

    #[test]
    fn store_dir_by_location() {
        let home = Path::new("/h");
        assert_eq!(
            store_dir(home, "global"),
            Some(PathBuf::from("/h/.agents/skills"))
        );
        assert_eq!(
            store_dir(home, "project:/p/CardBox"),
            Some(PathBuf::from("/p/CardBox/.agents/skills"))
        );
        assert_eq!(store_dir(home, "all"), None);
        assert_eq!(store_dir(home, "project:relative"), None);
    }

    /// AC8 计划：用户级、通用仓库不存在 → 会创建；Codex、Cline 直接读（#487：它们读的文件夹里有 `~/.agents/skills`），
    /// 只给 Claude Code 与 Trae 建链接
    #[test]
    fn plan_user_level_creates_store_and_links_the_rest() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.claude/skills");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code", "codex", "cline", "trae"]);
        let plan = plan(
            &env,
            &hs,
            &request(
                "global",
                &["skills/pdf"],
                &["claude-code", "codex", "cline", "trae"],
            ),
        )
        .unwrap();
        assert_eq!(plan.location, "global");
        assert_eq!(plan.store_dir, home.join(".agents/skills"));
        assert!(plan.creates_store);
        assert_eq!(plan.items.len(), 1);
        assert_eq!(plan.items[0].name, "pdf");
        assert_eq!(plan.items[0].path, "skills/pdf");
        assert_eq!(plan.items[0].dest, home.join(".agents/skills/pdf"));
        assert_eq!(plan.items[0].blocked, None);
        assert_eq!(
            plan.direct_readers,
            vec!["codex".to_string(), "cline".to_string()]
        );
        let links: BTreeSet<PathBuf> = plan.links.iter().map(|a| a.target_path.clone()).collect();
        assert_eq!(
            links,
            BTreeSet::from([
                home.join(".claude/skills/pdf"),
                home.join(".trae/skills/pdf")
            ])
        );
        assert!(plan
            .links
            .iter()
            .all(|a| a.kind == ActionKind::Create && a.source_path == plan.items[0].dest));
    }

    /// #726：设置里关掉的 agent（Codex 直接读、Trae 要链接）安装页不列：直接读取的一排、各 agent 目录里都没有它们，
    /// 请求里还勾着（页面开着时才关掉）也不给它建链接。要被覆盖的那份有它的软链接指向时，风险提醒照样点名（#487）
    #[test]
    fn plan_shown_leaves_out_hidden_agents() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.claude/skills");
        tree.dir("home/.trae/skills");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code", "codex", "cline", "trae"]);
        let hidden = vec!["codex".to_string(), "trae".to_string()];
        let all = ["claude-code", "codex", "cline", "trae"];
        let none = |_: &[String]| PackagePrints::new();
        let plan = plan_shown(
            &env,
            &hs,
            &hidden,
            &request("global", &["skills/pdf"], &all),
            &none,
        )
        .unwrap();
        assert_eq!(plan.direct_readers, ["cline"]);
        let dirs: Vec<&str> = plan
            .agent_dirs
            .iter()
            .map(|d| d.harness_id.as_str())
            .collect();
        assert_eq!(dirs, ["claude-code"]);
        let links: Vec<PathBuf> = plan.links.iter().map(|a| a.target_path.clone()).collect();
        assert_eq!(links, [home.join(".claude/skills/pdf")]);

        // 落点已有一份内容不同的 pdf，关掉的 Trae 有软链接指向它：覆盖的风险提醒照样点名 Trae
        let old = tree.dir("home/.agents/skills/pdf");
        tree.file(&old, "SKILL.md");
        tree.link(&home.join(".trae/skills/pdf"), &old);
        let plan = plan_shown(
            &env,
            &hs,
            &hidden,
            &request("global", &["skills/pdf"], &all),
            &none,
        )
        .unwrap();
        assert!(plan.items[0].overwrites);
        assert_eq!(plan.items[0].linked_by, ["trae"]);
        assert!(plan.agent_dirs.iter().all(|d| d.harness_id != "trae"));
    }

    /// AC10：装到项目，直接读 `.agents/skills` 的 agent（harness 表里 9 家）不建链接
    #[test]
    fn plan_project_level_direct_readers() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let project = tree.dir("work/CardBox");
        tree.dir("work/CardBox/.agents/skills");
        let env = env_at(&home);
        let all = discovery::all_harnesses(&env);
        let location = project_key(&project);
        let plan = plan(
            &env,
            &all,
            &request(
                &location,
                &["skills/pdf"],
                &["claude-code", "codex", "cursor"],
            ),
        )
        .unwrap();
        assert!(!plan.creates_store);
        assert_eq!(plan.store_dir, project.join(".agents/skills"));
        let expected: Vec<String> = all
            .iter()
            .filter(|h| h.project_reads.iter().any(|d| d == ".agents/skills"))
            .map(|h| h.id.clone())
            .collect();
        assert_eq!(plan.direct_readers, expected);
        assert!(plan.direct_readers.contains(&"codex".to_string()));
        assert!(plan.direct_readers.contains(&"cursor".to_string()));
        assert!(!plan.direct_readers.contains(&"claude-code".to_string()));
        assert_eq!(plan.links.len(), 1);
        assert_eq!(
            plan.links[0].target_path,
            project.join(".claude/skills/pdf")
        );
    }

    /// #494：项目里 Trae 与 Trae CN 共用 `.trae/skills`，勾选行按列给 id（`trae`），链进那一处一份
    #[test]
    fn plan_links_the_trae_project_column_by_its_column_id() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let project = tree.dir("work/CardBox");
        let env = env_at(&home);
        let all = discovery::all_harnesses(&env);
        let location = project_key(&project);
        let plan = plan(&env, &all, &request(&location, &["skills/pdf"], &["trae"])).unwrap();
        assert_eq!(plan.links.len(), 1);
        assert_eq!(plan.links[0].target_path, project.join(".trae/skills/pdf"));
        assert!(plan
            .agent_dirs
            .iter()
            .any(|d| d.harness_id == "trae" && d.chosen));
    }

    /// 包里那份的指纹（测试的包：`fake_extract` 写的那份 SKILL.md）
    fn print_of(archive: &'static [u8]) -> impl Fn(&[String]) -> BTreeMap<String, Option<String>> {
        move |ps| package_fingerprints_with(&fake_extract, archive, ps)
    }

    /// 照测试的包放一份到 `dir`（与装上去的那份内容相同）
    fn place_same(dir: &Path, archive: &[u8]) {
        let pick = Pick {
            path: "skills/x".into(),
            dest: dir.to_path_buf(),
        };
        fake_extract(archive, &[pick])[0].clone().unwrap();
    }

    /// #511：通用仓库里已有同名——内容不同的文件夹可以覆盖（不拒绝、照样出链接，记下谁的软链接指向它）；
    /// 内容相同的不再放；是一条链接或一个文件的照旧拒绝，项目的那句带项目名
    #[test]
    fn plan_marks_existing_store_folders() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let pdf = tree.skill("home/.agents/skills/pdf");
        tree.dir("home/.claude/skills");
        tree.link(&home.join(".claude/skills/pdf"), &pdf);
        place_same(&home.join(".agents/skills/xlsx"), b"v1");
        let project = tree.dir("work/CardBox");
        tree.dir("work/CardBox/.agents/skills");
        tree.link(
            &project.join(".agents/skills/pdf"),
            &tree.skill("elsewhere/pdf"),
        );
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code", "trae"]);
        tree.dir("home/.trae/skills");

        let user = plan_with(
            &env,
            &hs,
            &request(
                "global",
                &["skills/pdf", "skills/docx", "skills/xlsx"],
                &["claude-code", "trae"],
            ),
            &print_of(b"v1"),
        )
        .unwrap();
        assert_eq!(user.store_phrase, "用户级的通用仓库");
        let [pdf_item, docx, xlsx] = &user.items[..] else {
            panic!("三项")
        };
        assert_eq!(pdf_item.blocked, None);
        assert!(pdf_item.overwrites && !pdf_item.same);
        assert_eq!(pdf_item.linked_by, vec!["claude-code".to_string()]);
        assert!(!docx.overwrites && !docx.same && docx.blocked.is_none());
        assert!(xlsx.same && !xlsx.overwrites, "内容相同：不再放");
        // 指向原来那份的 Claude Code 链接覆盖后照样指向落点：算已有，不出链接、不算被占
        let claude = user
            .agent_dirs
            .iter()
            .find(|d| d.harness_id == "claude-code")
            .unwrap();
        assert_eq!(claude.has, vec!["pdf".to_string()]);
        assert!(claude.taken.is_empty() && claude.replaces.is_empty());
        let mut linked: Vec<(&str, &Path)> = user
            .links
            .iter()
            .map(|a| (a.item_name.as_str(), a.target.as_path()))
            .collect();
        linked.sort();
        let claude_dir = home.join(".claude/skills");
        let trae_dir = home.join(".trae/skills");
        let mut want = vec![
            ("docx", claude_dir.as_path()),
            ("docx", trae_dir.as_path()),
            ("pdf", trae_dir.as_path()),
            ("xlsx", claude_dir.as_path()),
            ("xlsx", trae_dir.as_path()),
        ];
        want.sort();
        assert_eq!(linked, want);

        let proj = plan(
            &env,
            &hs,
            &request(&project_key(&project), &["skills/pdf"], &["claude-code"]),
        )
        .unwrap();
        assert_eq!(
            proj.items[0].blocked.as_deref(),
            Some("CardBox 的通用仓库里已经有 pdf")
        );
        assert!(!proj.items[0].overwrites);
        assert!(proj.links.is_empty());

        // 执行时照样不动：文件不变、进 failed
        let before = snapshot(&tree.root());
        let mut subs = Subscriptions::new();
        let out = execute_with(
            &proj,
            &provenance(b"v1"),
            &mut subs,
            None,
            &nowhere(),
            &ops(),
        );
        assert!(out.installed.is_empty());
        assert_eq!(
            out.failed.get("pdf").map(String::as_str),
            Some("CardBox 的通用仓库里已经有 pdf")
        );
        assert_eq!(snapshot(&tree.root()), before);
    }

    /// 几个都同名（落点上、agent 目录里）：包里的指纹只算一次、整包只解一遍，这次要装的一起算；
    /// 一个同名都没有时一次都不算
    #[test]
    fn plan_fingerprints_the_package_once() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.skill("home/.agents/skills/pdf");
        tree.skill("home/.agents/skills/docx");
        tree.skill("home/.claude/skills/xlsx");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code"]);
        let calls = std::cell::RefCell::new(Vec::<Vec<String>>::new());
        let counting = |ps: &[String]| {
            calls.borrow_mut().push(ps.to_vec());
            package_fingerprints_with(&fake_extract, b"v1", ps)
        };
        let paths = ["skills/pdf", "skills/docx", "skills/xlsx", "skills/pptx"];
        let plan = plan_with(
            &env,
            &hs,
            &request("global", &paths, &["claude-code"]),
            &counting,
        )
        .unwrap();
        assert_eq!(calls.borrow().len(), 1, "只算一次");
        assert_eq!(calls.borrow()[0], paths.map(String::from).to_vec());
        assert!(plan.items[0].overwrites && plan.items[1].overwrites);
        let claude = plan
            .agent_dirs
            .iter()
            .find(|d| d.harness_id == "claude-code")
            .unwrap();
        assert_eq!(claude.replaces, vec!["xlsx".to_string()]);

        calls.borrow_mut().clear();
        plan_with(
            &env,
            &hs,
            &request("global", &["skills/new"], &["claude-code"]),
            &counting,
        )
        .unwrap();
        assert!(calls.borrow().is_empty(), "没有同名：不解包");
    }

    /// #511：覆盖通用仓库里内容不同的同名文件夹——原来那份进暂存、新版放上去、算替换了一份；
    /// 原来那份的安装记录撤销时放回；撤销后原来那份回到原处
    #[test]
    fn overwriting_a_store_folder_holds_the_old_one_and_undo_puts_it_back() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let pdf = tree.skill("home/.agents/skills/pdf");
        std::fs::write(pdf.join("mine.md"), "我自己的").unwrap();
        let hold_root = tree.dir("app/held");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code"]);
        tree.dir("home/.claude/skills");
        let plan = plan(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code"]),
        )
        .unwrap();
        assert!(plan.items[0].overwrites);
        let old_record = InstallRecord {
            name: "pdf".into(),
            location: "global".into(),
            repo: "someone/else".into(),
            branch: "main".into(),
            path: "pdf".into(),
            tree_sha: "t".into(),
            content_sha: None,
            commit_sha: "c".into(),
            installed_at: 1,
        };
        let records = vec![old_record.clone()];
        let at = Placement {
            hold_root: &hold_root,
            records: &records,
        };
        let mut subs = Subscriptions::new();
        let mut out = execute_with(&plan, &provenance(b"v2"), &mut subs, None, &at, &ops());
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert_eq!(out.replaced, 1);
        assert!(std::fs::read_to_string(pdf.join("SKILL.md"))
            .unwrap()
            .ends_with("v2"));
        assert_eq!(entry_kind(&pdf.join("mine.md")), EntryKind::Missing);
        assert!(matches!(
            entry_kind(&home.join(".claude/skills/pdf")),
            EntryKind::Symlink(_)
        ));
        let undo_rec = out.take_undo().unwrap();
        let held = undo_rec.held_items();
        assert_eq!(held.len(), 1);
        assert!(held[0].join("mine.md").is_file(), "原来那份在暂存处");

        let mut current = records.clone();
        installs::upsert(&mut current, out.records[0].clone());
        let (_, moved) = undo(&undo_rec, &hold_root, &mut current, None);
        assert_eq!(moved.len(), 1, "撤掉的新版挪进暂存");
        assert!(pdf.join("mine.md").is_file(), "原来那份回到原处");
        assert_eq!(current, vec![old_record], "原来那份的记录放回");
        assert_eq!(
            entry_kind(&home.join(".claude/skills/pdf")),
            EntryKind::Missing
        );
    }

    /// #511：通用仓库里已是同一份——不再放（文件夹原样），补安装记录、给勾了的 agent 建链接；
    /// 撤销只拿掉链接与记录，文件夹不动
    #[test]
    fn same_store_folder_is_recorded_not_replaced() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let dest = home.join(".agents/skills/pdf");
        tree.dir("home/.agents/skills");
        place_same(&dest, b"v1");
        tree.dir("home/.claude/skills");
        let hold_root = tree.dir("app/held");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code"]);
        let plan = plan_with(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code"]),
            &print_of(b"v1"),
        )
        .unwrap();
        assert!(plan.items[0].same);
        let before = snapshot(&dest);
        let at = Placement {
            hold_root: &hold_root,
            records: &[],
        };
        let mut subs = Subscriptions::new();
        let mut out = execute_with(&plan, &provenance(b"v1"), &mut subs, None, &at, &ops());
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert_eq!(out.replaced, 0);
        assert_eq!(out.records.len(), 1, "记成已安装");
        assert_eq!(snapshot(&dest), before, "文件夹原样");
        let link = home.join(".claude/skills/pdf");
        assert!(same_real(&link, &dest));

        let mut current = out.records.clone();
        let (_, moved) = undo(&out.take_undo().unwrap(), &hold_root, &mut current, None);
        assert!(moved.is_empty());
        assert!(current.is_empty(), "记录拿掉");
        assert_eq!(snapshot(&dest), before, "撤销也不动文件夹");
        assert_eq!(entry_kind(&link), EntryKind::Missing);
    }

    #[test]
    fn plan_names_repo_root_and_duplicates() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let env = env_at(&home);
        let plan = plan(
            &env,
            &[],
            &request("global", &["", "a/skills", "b/skills"], &[]),
        )
        .unwrap();
        // 仓库根取仓库名
        assert_eq!(plan.items[0].name, "skills");
        assert_eq!(
            plan.items[1].blocked.as_deref(),
            Some("这次要安装的里已经有一个 skills")
        );
        assert!(plan.items[2].blocked.is_some());
        assert!(plan_err("全部"));
    }

    fn plan_err(location: &str) -> bool {
        let env = env_at(Path::new("/nonexistent"));
        plan(&env, &[], &request(location, &["x"], &[])).is_err()
    }

    /// AC8 + AC13：装完落点有 SKILL.md、链接指向它、记下来历；撤销后链接删掉、文件夹进暂存、
    /// 树回到装之前的样子
    #[test]
    fn execute_then_undo_round_trip() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.claude/skills");
        tree.dir("home/.trae/skills");
        tree.dir("home/.agents/skills");
        let hold_root = tree.dir("hold");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code", "trae"]);
        let plan = plan(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code", "trae"]),
        )
        .unwrap();
        let before = snapshot(&home);

        let mut subs = Subscriptions::new();
        let mut out = execute_with(
            &plan,
            &provenance(b"v1"),
            &mut subs,
            None,
            &nowhere(),
            &ops(),
        );
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert!(out.failed.is_empty());
        let dest = home.join(".agents/skills/pdf");
        assert!(dest.join("SKILL.md").is_file());
        for dir in [".claude/skills/pdf", ".trae/skills/pdf"] {
            let link = home.join(dir);
            assert!(matches!(entry_kind(&link), EntryKind::Symlink(_)));
            assert!(same_real(&link, &dest));
        }
        assert!(out
            .links
            .entries
            .iter()
            .all(|e| e.outcome == Outcome::Created));
        // 用户级的通用仓库是自己的来源：不进订阅记录
        assert!(subs.is_empty());
        assert_eq!(out.records.len(), 1);
        let rec = &out.records[0];
        assert_eq!(
            (rec.name.as_str(), rec.location.as_str(), rec.repo.as_str()),
            ("pdf", "global", "anthropics/skills")
        );
        assert_eq!(
            (rec.branch.as_str(), rec.path.as_str()),
            ("main", "skills/pdf")
        );
        assert_eq!(rec.tree_sha, fake_tree_sha(&dest).unwrap());
        assert_eq!(
            rec.content_sha,
            Some(fake_local_sha(&dest).unwrap().content),
            "排除杂项的指纹一起记下"
        );
        assert_eq!(rec.commit_sha, "abc123");
        assert_eq!(rec.installed_at, 1_700_000_000);

        let mut records = out.records.clone();
        let undo_rec = out.take_undo().expect("有撤销记录");
        let (report, _) = undo(&undo_rec, &hold_root, &mut records, None);
        assert!(
            report
                .entries
                .iter()
                .all(|e| matches!(e.outcome, Outcome::Removed)),
            "{report:?}"
        );
        assert!(records.is_empty());
        assert_eq!(snapshot(&home), before);
        // 文件夹在暂存处，不是删了
        let held: Vec<_> = snapshot(&hold_root)
            .into_keys()
            .filter(|k| k.ends_with("pdf/SKILL.md"))
            .collect();
        assert_eq!(held.len(), 1);
    }

    /// 市场安装一律建链（Continue 也是）；Continue 的目录建不了链接时自动改放副本：装完那里是真实文件夹、
    /// 记进副本记录，内容同落点；Claude Code 照旧是链接。撤销时副本与链接一起撤掉、记录删掉
    #[test]
    fn install_places_a_copy_where_links_are_unsupported() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.claude/skills");
        tree.dir("home/.continue/skills");
        tree.dir("home/.agents/skills");
        let hold_root = tree.dir("hold");
        let store = crate::store::Store::new(tree.dir("data"));
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code", "continue"]);
        let plan = plan(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code", "continue"]),
        )
        .unwrap();
        let kinds: BTreeMap<PathBuf, ActionKind> = plan
            .links
            .iter()
            .map(|a| (a.target_path.clone(), a.kind))
            .collect();
        let copy = home.join(".continue/skills/pdf");
        assert_eq!(
            kinds,
            BTreeMap::from([
                (home.join(".claude/skills/pdf"), ActionKind::Create),
                (copy.clone(), ActionKind::Create),
            ])
        );

        let continue_dir = home.join(".continue/skills");
        let link = |src: &Path, at: &Path, style: LinkStyle| {
            if at.starts_with(&continue_dir) {
                Err(io::Error::from(io::ErrorKind::Unsupported))
            } else {
                crate::fs::create_link(src, at, style)
            }
        };
        let ops = Ops {
            link: &link,
            ..ops()
        };
        let mut subs = Subscriptions::new();
        let mut out = execute_with(
            &plan,
            &provenance(b"v1"),
            &mut subs,
            Some(&store),
            &nowhere(),
            &ops,
        );
        assert!(out
            .links
            .entries
            .iter()
            .all(|e| e.outcome == Outcome::Created));
        assert!(matches!(
            entry_kind(&home.join(".claude/skills/pdf")),
            EntryKind::Symlink(_)
        ));
        let dest = home.join(".agents/skills/pdf");
        assert_eq!(entry_kind(&copy), EntryKind::Dir);
        assert_eq!(
            std::fs::read_to_string(copy.join("SKILL.md")).unwrap(),
            std::fs::read_to_string(dest.join("SKILL.md")).unwrap()
        );
        let records = store.load_copies().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(
            (records[0].path.clone(), records[0].source.clone()),
            (copy.clone(), dest)
        );
        assert!(out.unlinked.is_empty());

        let mut installs = out.records.clone();
        let (report, _) = undo(
            &out.take_undo().unwrap(),
            &hold_root,
            &mut installs,
            Some(&store),
        );
        let copy_entry = report
            .entries
            .iter()
            .find(|e| e.action.target_path == copy)
            .expect("副本那一条如实上报");
        assert_eq!(copy_entry.outcome, Outcome::Removed);
        assert_eq!(entry_kind(&copy), EntryKind::Missing);
        assert!(store.load_copies().unwrap().is_empty());
        assert_eq!(
            entry_kind(&home.join(".claude/skills/pdf")),
            EntryKind::Missing
        );
        // 落点也挪走了（先移副本：重校验时它对应的原件还在）
        assert_eq!(
            entry_kind(&home.join(".agents/skills/pdf")),
            EntryKind::Missing
        );
    }

    /// 通用仓库不存在时建出来；撤销后留着这个空目录（见模块说明），其余不变
    #[test]
    fn execute_creates_store_and_undo_leaves_it() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.claude/skills");
        let hold_root = tree.dir("hold");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code"]);
        let plan = plan(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code"]),
        )
        .unwrap();
        assert!(plan.creates_store);
        let before = snapshot(&home);
        let mut subs = Subscriptions::new();
        let mut out = execute_with(
            &plan,
            &provenance(b"v1"),
            &mut subs,
            None,
            &nowhere(),
            &ops(),
        );
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert!(home.join(".agents/skills/pdf/SKILL.md").is_file());
        let mut records = out.records.clone();
        undo(&out.take_undo().unwrap(), &hold_root, &mut records, None);
        let mut after = snapshot(&home);
        assert_eq!(after.remove(".agents/skills").as_deref(), Some("dir"));
        assert_eq!(after.remove(".agents").as_deref(), Some("dir"));
        assert_eq!(after, before);
    }

    /// #511：计划时落点是同一份、按下安装前那份没了：照新装（解包放上去），撤销时把新放的移走，不按「原来就有」留着
    #[test]
    fn same_that_vanished_is_installed_fresh_and_undone_fully() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let dest = home.join(".agents/skills/pdf");
        tree.dir("home/.agents/skills");
        place_same(&dest, b"v1");
        let hold_root = tree.dir("app/held");
        let env = env_at(&home);
        let plan = plan_with(
            &env,
            &[],
            &request("global", &["skills/pdf"], &[]),
            &print_of(b"v1"),
        )
        .unwrap();
        assert!(plan.items[0].same);
        std::fs::remove_dir_all(&dest).unwrap();
        let at = Placement {
            hold_root: &hold_root,
            records: &[],
        };
        let mut subs = Subscriptions::new();
        let mut out = execute_with(&plan, &provenance(b"v1"), &mut subs, None, &at, &ops());
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert_eq!(entry_kind(&dest), EntryKind::Dir, "照新装放上去");
        let mut current = out.records.clone();
        undo(&out.take_undo().unwrap(), &hold_root, &mut current, None);
        assert_eq!(entry_kind(&dest), EntryKind::Missing, "撤销把新放的移走");
        assert!(current.is_empty());
    }

    /// #527：只在 Claude Code 自己的目录里有内容不同的同名（通用仓库里没有），全部 agent 都在、Claude Code 勾着
    #[test]
    fn plan_flags_replace_when_only_agent_dir_has_it() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.skill("home/.claude/skills/pdf");
        let env = env_at(&home);
        let all: Vec<Harness> = discovery::all_harnesses(&env);
        let plan = plan_with(
            &env,
            &all,
            &request("global", &["skills/pdf"], &["claude-code"]),
            &print_of(b"v1"),
        )
        .unwrap();
        let claude = plan
            .agent_dirs
            .iter()
            .find(|d| d.harness_id == "claude-code")
            .unwrap();
        assert_eq!(claude.replaces, vec!["pdf".to_string()]);
    }

    /// M14 / #511：安装页要知道各 agent 那里已有同名的（勾没勾都算）：给每个要建链接的 agent 列出它的目录，
    /// 里面内容不同的同名文件夹（可替换）、同一份（已有）、不能动的（链接到别处）；直接读取的不列
    #[test]
    fn plan_lists_existing_names_per_agent() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.skill("home/.claude/skills/pdf");
        tree.dir("home/.trae/skills");
        tree.link(&home.join(".trae/skills/pdf"), &tree.skill("elsewhere/pdf"));
        tree.dir("home/.gemini/skills");
        place_same(&home.join(".gemini/skills/pdf"), b"v1");
        let env = env_at(&home);
        let hs = harnesses(
            &env,
            &["claude-code", "codex", "cline", "trae", "gemini-cli"],
        );
        let plan = plan_with(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &[]),
            &print_of(b"v1"),
        )
        .unwrap();
        let of = |id: &str| plan.agent_dirs.iter().find(|d| d.harness_id == id).cloned();
        let claude = of("claude-code").unwrap();
        assert_eq!(claude.dir, home.join(".claude/skills"));
        assert!(!claude.chosen);
        assert_eq!(
            (claude.taken, claude.replaces, claude.has),
            (vec![], vec!["pdf".to_string()], vec![])
        );
        let trae = of("trae").unwrap();
        assert_eq!(
            (trae.taken, trae.replaces, trae.has),
            (vec!["pdf".to_string()], vec![], vec![])
        );
        if let Some(gemini) = of("gemini-cli") {
            assert_eq!(gemini.has, vec!["pdf".to_string()], "内容相同：已有");
        }
        assert!(plan.links.is_empty());
    }

    /// #511：勾了的 agent 那里是一份内容不同的同名文件夹：挪进暂存、原处换成指向落点的链接，算替换了一份；
    /// 撤销时链接删掉、原来那份放回。链接到别处的照旧不动、写进 `unlinked`
    #[test]
    fn execute_replaces_agent_folders_and_undo_puts_them_back() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let theirs = tree.skill("home/.claude/skills/pdf");
        std::fs::write(theirs.join("mine.md"), "我自己的").unwrap();
        tree.dir("home/.trae/skills");
        let elsewhere = tree.skill("elsewhere/pdf");
        tree.link(&home.join(".trae/skills/pdf"), &elsewhere);
        let hold_root = tree.dir("app/held");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code", "trae"]);
        let plan = plan(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code", "trae"]),
        )
        .unwrap();
        let at = Placement {
            hold_root: &hold_root,
            records: &[],
        };
        let mut subs = Subscriptions::new();
        let mut out = execute_with(&plan, &provenance(b"v1"), &mut subs, None, &at, &ops());
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert_eq!(out.replaced, 1);
        let dest = home.join(".agents/skills/pdf");
        assert!(
            same_real(&theirs, &dest),
            "Claude Code 那份换成了指向落点的链接"
        );
        assert_eq!(
            out.unlinked,
            vec![Unlinked {
                harness_id: "trae".into(),
                name: "pdf".into(),
                reason: "已有同名的 skill".into(),
            }]
        );
        assert!(
            same_real(&home.join(".trae/skills/pdf"), &elsewhere),
            "链接到别处的不动"
        );
        let undo_rec = out.take_undo().unwrap();
        assert_eq!(undo_rec.held_items().len(), 1);

        let mut current = out.records.clone();
        undo(&undo_rec, &hold_root, &mut current, None);
        assert_eq!(entry_kind(&theirs), EntryKind::Dir, "原来那份回到原处");
        assert!(theirs.join("mine.md").is_file());
        assert_eq!(entry_kind(&dest), EntryKind::Missing);
    }

    /// #552：要被替换的 Claude Code 那份有 Trae 的软链接指向它——计划里不算 Trae「已有同名」，记在 Claude Code
    /// 那一行（`linked_by`，安装页风险提醒点名）；两家都勾：Trae 跟着用上新版、不算没链上；撤销后都回原样
    #[test]
    fn replacing_an_agent_folder_another_agent_links_to() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let theirs = tree.skill("home/.claude/skills/pdf");
        std::fs::write(theirs.join("mine.md"), "我自己的").unwrap();
        tree.dir("home/.trae/skills");
        let trae_pdf = home.join(".trae/skills/pdf");
        tree.link(&trae_pdf, &theirs);
        let hold_root = tree.dir("app/held");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code", "trae"]);
        let dir_of = |plan: &InstallPlan, id: &str| {
            plan.agent_dirs
                .iter()
                .find(|d| d.harness_id == id)
                .cloned()
                .unwrap()
        };

        // 安装页的计划（谁都没勾）
        let preview = plan(&env, &hs, &request("global", &["skills/pdf"], &[])).unwrap();
        let trae = dir_of(&preview, "trae");
        assert!(trae.taken.is_empty(), "Trae 不算已有同名：{trae:?}");
        assert_eq!(trae.has, vec!["pdf".to_string()]);
        let claude = dir_of(&preview, "claude-code");
        assert_eq!(claude.replaces, vec!["pdf".to_string()]);
        assert_eq!(
            claude.linked_by,
            BTreeMap::from([("pdf".to_string(), vec!["trae".to_string()])])
        );

        let plan = plan(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code", "trae"]),
        )
        .unwrap();
        let at = Placement {
            hold_root: &hold_root,
            records: &[],
        };
        let mut subs = Subscriptions::new();
        let mut out = execute_with(&plan, &provenance(b"v1"), &mut subs, None, &at, &ops());
        let dest = home.join(".agents/skills/pdf");
        assert!(same_real(&trae_pdf, &dest), "Trae 跟着读到新版");
        assert!(out.unlinked.is_empty(), "{:?}", out.unlinked);

        let mut current = out.records.clone();
        undo(&out.take_undo().unwrap(), &hold_root, &mut current, None);
        assert_eq!(entry_kind(&theirs), EntryKind::Dir, "原来那份回到原处");
        assert!(same_real(&trae_pdf, &theirs), "Trae 的链接又指回原来那份");
    }

    /// #552：只勾 Trae、没勾 Claude Code：那份不换，Trae 读到的仍是原来那份，照实算没链上
    #[test]
    fn link_into_an_unreplaced_agent_folder_counts_as_unlinked() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let theirs = tree.skill("home/.claude/skills/pdf");
        std::fs::write(theirs.join("mine.md"), "我自己的").unwrap();
        tree.dir("home/.trae/skills");
        let trae_pdf = home.join(".trae/skills/pdf");
        tree.link(&trae_pdf, &theirs);
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code", "trae"]);
        let plan = plan(&env, &hs, &request("global", &["skills/pdf"], &["trae"])).unwrap();
        let mut subs = Subscriptions::new();
        let out = execute_with(
            &plan,
            &provenance(b"v1"),
            &mut subs,
            None,
            &nowhere(),
            &ops(),
        );
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert_eq!(
            out.unlinked,
            vec![Unlinked {
                harness_id: "trae".into(),
                name: "pdf".into(),
                reason: "已有同名的 skill".into(),
            }]
        );
        assert!(theirs.join("mine.md").is_file(), "Claude Code 那份不动");
        assert!(same_real(&trae_pdf, &theirs));
    }

    /// #552：撤销时新版已经不在了（用户删了）、原处空着：暂存的原来那份照样放回，记录还原
    #[test]
    fn undo_puts_the_old_one_back_when_the_new_one_is_already_gone() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let pdf = tree.skill("home/.agents/skills/pdf");
        std::fs::write(pdf.join("mine.md"), "我自己的").unwrap();
        let hold_root = tree.dir("app/held");
        let env = env_at(&home);
        let plan = plan(&env, &[], &request("global", &["skills/pdf"], &[])).unwrap();
        assert!(plan.items[0].overwrites);
        let old_record = InstallRecord {
            name: "pdf".into(),
            location: "global".into(),
            repo: "someone/else".into(),
            branch: "main".into(),
            path: "pdf".into(),
            tree_sha: "t".into(),
            content_sha: None,
            commit_sha: "c".into(),
            installed_at: 1,
        };
        let records = vec![old_record.clone()];
        let at = Placement {
            hold_root: &hold_root,
            records: &records,
        };
        let mut subs = Subscriptions::new();
        let mut out = execute_with(&plan, &provenance(b"v2"), &mut subs, None, &at, &ops());
        assert_eq!(out.replaced, 1);
        std::fs::remove_dir_all(&pdf).unwrap();

        let mut current = records.clone();
        installs::upsert(&mut current, out.records[0].clone());
        let undo_rec = out.take_undo().unwrap();
        let (report, moved) = undo(&undo_rec, &hold_root, &mut current, None);
        assert!(moved.is_empty());
        assert!(pdf.join("mine.md").is_file(), "原来那份回到原处");
        assert!(report
            .entries
            .iter()
            .any(|e| e.action.target_path == pdf && e.outcome == Outcome::Created));
        assert_eq!(current, vec![old_record], "原来那份的记录放回");
    }

    /// #552：撤销时原处被占着、原来那份没放回：它留在暂存处，不在撤销当场要收的里面（退出 / 启动时 `release_held` 再收）
    #[test]
    fn undo_leaves_an_unreturned_original_held() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let pdf = tree.skill("home/.agents/skills/pdf");
        std::fs::write(pdf.join("mine.md"), "我自己的").unwrap();
        let hold_root = tree.dir("app/held");
        let env = env_at(&home);
        let plan = plan(&env, &[], &request("global", &["skills/pdf"], &[])).unwrap();
        let at = Placement {
            hold_root: &hold_root,
            records: &[],
        };
        let mut subs = Subscriptions::new();
        let mut out = execute_with(&plan, &provenance(b"v2"), &mut subs, None, &at, &ops());
        let undo_rec = out.take_undo().unwrap();
        let held = undo_rec.held_items();
        // 新版被换成了一个文件：挪不走，原处也被占着
        std::fs::remove_dir_all(&pdf).unwrap();
        std::fs::write(&pdf, "something else").unwrap();

        let mut current = out.records.clone();
        let (report, release_now) = undo(&undo_rec, &hold_root, &mut current, None);
        assert!(held[0].join("mine.md").is_file(), "原来那份仍在暂存处");
        assert!(!release_now.contains(&held[0]), "{release_now:?}");
        // 新版早已不在（被换成了别的）：说原处被占着，不说「新版移走失败」（#561）
        let back = report
            .entries
            .iter()
            .find(|e| e.action.kind == ActionKind::Create && e.action.target_path == pdf)
            .expect("放回原来那份的一条");
        assert_eq!(
            back.outcome,
            Outcome::Failed(crate::t!("market.undo.origOccupied"))
        );
    }

    /// M14：出计划之后、执行之前 agent 那里冒出了同名的：建链接失败，同样进 `unlinked`，原因用失败那一句
    #[test]
    fn execute_reports_failed_links_as_unlinked() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.trae/skills");
        let env = env_at(&home);
        let hs = harnesses(&env, &["trae"]);
        let plan = plan(&env, &hs, &request("global", &["skills/pdf"], &["trae"])).unwrap();
        assert_eq!(plan.links.len(), 1);
        tree.skill("home/.trae/skills/pdf");
        let mut subs = Subscriptions::new();
        let out = execute_with(
            &plan,
            &provenance(b"v1"),
            &mut subs,
            None,
            &nowhere(),
            &ops(),
        );
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert_eq!(out.unlinked.len(), 1, "{:?}", out.unlinked);
        assert_eq!(out.unlinked[0].harness_id, "trae");
        assert_eq!(out.unlinked[0].name, "pdf");
        // 原因要么为空（分不出类，界面只写主句），要么是已知类别的人话原因；不能是系统原文
        let reason = &out.unlinked[0].reason;
        let known = [
            crate::t!("common.write.noPermission"),
            crate::t!("common.write.diskFull"),
            crate::t!("skills.sync.gone"),
        ];
        assert!(reason.is_empty() || known.contains(reason), "{reason}");
    }

    /// 几家共用一个 skill 目录（Replit 是 `~/.config/agents/skills`，DeepSeek Harness 设了 `DSH_AGENTS_HOME` 也落在
    /// 那里）：建链接失败要算到每一个勾了的头上，没勾的不算（链接按路径去重，只有一条动作）。
    /// Amp 自己的也是那里，但它还读 `~/.agents/skills`（#487），直接读，不建链接
    #[test]
    fn failed_link_in_shared_dir_counts_every_chosen_agent() {
        for (chosen, expected) in [
            (vec!["replit"], vec!["replit"]),
            (
                vec!["replit", "deepseek-harness"],
                vec!["deepseek-harness", "replit"],
            ),
            (vec!["amp", "replit"], vec!["replit"]),
        ] {
            let tree = TempTree::new();
            let home = tree.dir("home");
            tree.dir("home/.config/agents/skills");
            let mut env = env_at(&home);
            env.vars.insert(
                "DSH_AGENTS_HOME".into(),
                home.join(".config/agents").display().to_string(),
            );
            let hs = harnesses(&env, &["amp", "deepseek-harness", "replit"]);
            let plan = plan(&env, &hs, &request("global", &["skills/pdf"], &chosen)).unwrap();
            assert_eq!(plan.links.len(), 1, "{:?}", plan.links);
            tree.skill("home/.config/agents/skills/pdf");
            let mut subs = Subscriptions::new();
            let out = execute_with(
                &plan,
                &provenance(b"v1"),
                &mut subs,
                None,
                &nowhere(),
                &ops(),
            );
            let ids: Vec<&str> = out.unlinked.iter().map(|u| u.harness_id.as_str()).collect();
            assert_eq!(ids, expected, "勾了 {chosen:?}");
        }
    }

    /// 全都链上了：`unlinked` 为空
    #[test]
    fn execute_all_linked_has_no_unlinked() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.claude/skills");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code"]);
        let plan = plan(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code"]),
        )
        .unwrap();
        let mut subs = Subscriptions::new();
        let out = execute_with(
            &plan,
            &provenance(b"v1"),
            &mut subs,
            None,
            &nowhere(),
            &ops(),
        );
        assert!(out.unlinked.is_empty());
    }

    /// 撤销前链接被换成了别处：不删它、如实上报；文件夹照样进暂存
    #[test]
    fn undo_skips_replaced_links() {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.claude/skills");
        tree.dir("home/.agents/skills");
        let other = tree.skill("elsewhere/pdf");
        let hold_root = tree.dir("hold");
        let env = env_at(&home);
        let hs = harnesses(&env, &["claude-code"]);
        let plan = plan(
            &env,
            &hs,
            &request("global", &["skills/pdf"], &["claude-code"]),
        )
        .unwrap();
        let mut subs = Subscriptions::new();
        let mut out = execute_with(
            &plan,
            &provenance(b"v1"),
            &mut subs,
            None,
            &nowhere(),
            &ops(),
        );
        let link = home.join(".claude/skills/pdf");
        std::fs::remove_file(&link).unwrap();
        tree.link(&link, &other);

        let mut records = out.records.clone();
        let (report, _) = undo(&out.take_undo().unwrap(), &hold_root, &mut records, None);
        assert!(matches!(report.entries[0].outcome, Outcome::Failed(_)));
        assert!(same_real(&link, &other), "别处的链接原样留着");
        assert_eq!(
            entry_kind(&home.join(".agents/skills/pdf")),
            EntryKind::Missing
        );
        assert!(records.is_empty());
    }

    /// 已经装着的一个 skill：v1 的文件夹 + 一条链接 + 一条安装记录
    struct Installed {
        tree: TempTree,
        dir: PathBuf,
        link: PathBuf,
        hold_root: PathBuf,
        record: InstallRecord,
    }

    fn installed_v1() -> Installed {
        let tree = TempTree::new();
        let home = tree.dir("home");
        let hold_root = tree.dir("hold");
        let dir = home.join(".agents/skills/pdf");
        fake_extract(
            b"v1",
            &[Pick {
                path: "skills/pdf".into(),
                dest: dir.clone(),
            }],
        );
        std::fs::write(dir.join("helper.py"), "print(1)\n").unwrap();
        tree.dir("home/.claude/skills");
        let link = home.join(".claude/skills/pdf");
        tree.link(&link, &dir);
        let record = InstallRecord {
            name: "pdf".into(),
            location: "global".into(),
            repo: "anthropics/skills".into(),
            branch: "main".into(),
            path: "skills/pdf".into(),
            tree_sha: fake_tree_sha(&dir).unwrap(),
            content_sha: None,
            commit_sha: "old".into(),
            installed_at: 1,
        };
        Installed {
            tree,
            dir,
            link,
            hold_root,
            record,
        }
    }

    fn update_info(s: &Installed) -> UpdateInfo {
        let local = fake_local_sha(&s.dir).unwrap();
        UpdateInfo {
            name: "pdf".into(),
            location: "global".into(),
            dir: s.dir.clone(),
            repo: "anthropics/skills".into(),
            branch: "main".into(),
            path: "skills/pdf".into(),
            origin: UpdateOrigin::Sophia,
            locally_modified: !local.is(&s.record.tree_sha),
            local_tree_sha: local.git,
            recorded_tree_sha: s.record.tree_sha.clone(),
            remote_tree_sha: "remote-v2".into(),
            changed_files: Vec::new(),
        }
    }

    fn archives_v2() -> BTreeMap<(String, String), Vec<u8>> {
        BTreeMap::from([(
            ("anthropics/skills".to_string(), "main".to_string()),
            b"v2".to_vec(),
        )])
    }

    /// AC15：没改过 → 直接更新，链接不动，记录更新；撤销 → 旧版逐字节放回、记录还原
    #[test]
    fn update_unmodified_then_undo_restores_old_bytes() {
        let s = installed_v1();
        let before = snapshot(&s.tree.root().join("home"));
        let records = vec![s.record.clone()];
        let archives = archives_v2();
        let batch = UpdateBatch {
            records: &records,
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 99,
        };
        let mut out = execute_update_with(&[update_info(&s)], &batch, &ops());
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert!(out.failed.is_empty());
        let text = std::fs::read_to_string(s.dir.join("SKILL.md")).unwrap();
        assert!(text.ends_with("v2"));
        assert_eq!(
            entry_kind(&s.dir.join("helper.py")),
            EntryKind::Missing,
            "新版整个换上，旧文件不留"
        );
        assert!(same_real(&s.link, &s.dir), "链接不动");
        // 落点旁的临时目录不留
        let leftovers: Vec<_> = std::fs::read_dir(s.dir.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(leftovers, vec!["pdf".to_string()]);
        let rec = &out.records[0];
        assert_eq!(rec.tree_sha, fake_tree_sha(&s.dir).unwrap());
        assert_eq!(rec.installed_at, 99);
        assert_eq!(rec.commit_sha, "c".repeat(40));

        let mut current = records.clone();
        installs::upsert(&mut current, rec.clone());
        let (report, _) = undo(&out.take_undo().unwrap(), &s.hold_root, &mut current, None);
        assert!(
            report
                .entries
                .iter()
                .all(|e| matches!(e.outcome, Outcome::Removed | Outcome::Created)),
            "{report:?}"
        );
        assert_eq!(snapshot(&s.tree.root().join("home")), before);
        assert_eq!(current, vec![s.record.clone()]);
    }

    /// #509：更新的撤销记录交出换下来的旧版（提示条消失时收它）；撤过之后挪进暂存的新版也交出来、当场收——
    /// 撤过就没有再撤的机会。收走的旧版原处被新版占着，从暂存格直接移；撤掉的新版原处被旧版占着，同样
    #[test]
    fn update_hands_over_what_it_held_and_undo_what_it_moved_away() {
        let bin = std::cell::RefCell::new(Vec::new());
        let trash = |p: &Path| {
            bin.borrow_mut().push(p.to_path_buf());
            std::fs::remove_dir_all(p)
        };
        let records_of = |s: &Installed| vec![s.record.clone()];

        // 不撤：提示条消失，旧版进废纸篓，新版留着
        let s = installed_v1();
        let records = records_of(&s);
        let archives = archives_v2();
        let batch = UpdateBatch {
            records: &records,
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 99,
        };
        let mut out = execute_update_with(&[update_info(&s)], &batch, &ops());
        let undo_rec = out.take_undo().unwrap();
        let held = undo_rec.held_items();
        assert_eq!(held.len(), 1);
        assert!(held[0].starts_with(&s.hold_root));
        assert!(sync::release_items_with(&s.hold_root, &held, &trash).is_empty());
        assert_eq!(*bin.borrow(), held, "原处被新版占着：从暂存格移");
        assert!(std::fs::read_to_string(s.dir.join("SKILL.md"))
            .unwrap()
            .ends_with("v2"));
        assert_eq!(std::fs::read_dir(&s.hold_root).unwrap().count(), 0);

        // 撤了：旧版放回，挪进暂存的新版交出来
        bin.borrow_mut().clear();
        let s = installed_v1();
        let records = records_of(&s);
        let batch = UpdateBatch {
            records: &records,
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 99,
        };
        let mut out = execute_update_with(&[update_info(&s)], &batch, &ops());
        let mut current = out.records.clone();
        let (_, moved) = undo(&out.take_undo().unwrap(), &s.hold_root, &mut current, None);
        assert_eq!(moved.len(), 1);
        assert!(std::fs::read_to_string(moved[0].join("SKILL.md"))
            .unwrap()
            .ends_with("v2"));
        assert!(sync::release_items_with(&s.hold_root, &moved, &trash).is_empty());
        assert_eq!(*bin.borrow(), moved);
        assert!(s.dir.join("helper.py").is_file(), "旧版回到原处");
        assert_eq!(std::fs::read_dir(&s.hold_root).unwrap().count(), 0);
    }

    /// AC15：本地改过 → 不带 overwrite 就跳过、文件不变；带了才覆盖
    #[test]
    fn update_locally_modified_needs_overwrite() {
        let s = installed_v1();
        std::fs::write(s.dir.join("SKILL.md"), "我改过").unwrap();
        let info = update_info(&s);
        assert!(info.locally_modified);
        let before = snapshot(&s.tree.root());
        let records = vec![s.record.clone()];
        let archives = archives_v2();
        let mut batch = UpdateBatch {
            records: &records,
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 99,
        };
        let out = execute_update_with(std::slice::from_ref(&info), &batch, &ops());
        assert!(out.installed.is_empty());
        assert_eq!(
            out.failed.get("pdf").map(String::as_str),
            Some("pdf 本地改过，未覆盖")
        );
        assert!(out.undo.is_empty());
        assert_eq!(snapshot(&s.tree.root()), before);

        batch.overwrite_modified = true;
        let mut out = execute_update_with(&[info], &batch, &ops());
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert!(std::fs::read_to_string(s.dir.join("SKILL.md"))
            .unwrap()
            .ends_with("v2"));
        // 撤销放回的是改过的那一版
        let mut current = out.records.clone();
        undo(&out.take_undo().unwrap(), &s.hold_root, &mut current, None);
        assert_eq!(
            std::fs::read_to_string(s.dir.join("SKILL.md")).unwrap(),
            "我改过"
        );
    }

    /// 查更新之后本地又被改了：执行这一刻重算，照样拦下
    #[test]
    fn update_rechecks_local_changes() {
        let s = installed_v1();
        let info = update_info(&s);
        assert!(!info.locally_modified);
        std::fs::write(s.dir.join("helper.py"), "print(2)\n").unwrap();
        let records = vec![s.record.clone()];
        let archives = archives_v2();
        let batch = UpdateBatch {
            records: &records,
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 99,
        };
        let out = execute_update_with(&[info], &batch, &ops());
        assert!(out.failed.contains_key("pdf"));
    }

    /// 从 lock 认出来的：更新后记一条 Sophia 的；撤销时去掉它（更新前没有 Sophia 的记录）
    #[test]
    fn update_lock_skill_records_then_undo_removes() {
        let s = installed_v1();
        let mut info = update_info(&s);
        info.origin = UpdateOrigin::SkillLock;
        let archives = archives_v2();
        let batch = UpdateBatch {
            records: &[],
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 99,
        };
        let mut out = execute_update_with(&[info], &batch, &ops());
        assert_eq!(out.records.len(), 1);
        let mut current = out.records.clone();
        undo(&out.take_undo().unwrap(), &s.hold_root, &mut current, None);
        assert!(current.is_empty());
    }

    /// #108：Finder 打开过、跑过里面的脚本（`.DS_Store`、`__pycache__`）不算改过：不带 overwrite 也直接更新
    #[test]
    fn update_ignores_junk_files() {
        let s = installed_v1();
        std::fs::write(s.dir.join(".DS_Store"), "finder").unwrap();
        std::fs::create_dir_all(s.dir.join("__pycache__")).unwrap();
        std::fs::write(s.dir.join("__pycache__/helper.cpython-312.pyc"), "bytecode").unwrap();
        let info = update_info(&s);
        assert!(!info.locally_modified);
        let records = vec![s.record.clone()];
        let archives = archives_v2();
        let batch = UpdateBatch {
            records: &records,
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 99,
        };
        let out = execute_update_with(&[info], &batch, &ops());
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert!(out.failed.is_empty(), "{:?}", out.failed);
    }

    /// #108：装下的那一版自己带着 `.DS_Store`、`.gitignore`（作者误提交），之后 Finder 改了 `.DS_Store`、
    /// 用户删了 `.gitignore`：按记下的排除杂项指纹比，不算改过；更新后的记录同样带上这个指纹
    #[test]
    fn update_compares_recorded_content_sha() {
        let mut s = installed_v1();
        std::fs::write(s.dir.join(".DS_Store"), "v1").unwrap();
        std::fs::write(s.dir.join(".gitignore"), "*.pyc\n").unwrap();
        let baseline = fake_local_sha(&s.dir).unwrap();
        s.record.tree_sha = baseline.git.clone().unwrap();
        s.record.content_sha = Some(baseline.content);
        std::fs::write(s.dir.join(".DS_Store"), "finder rewrote").unwrap();
        std::fs::remove_file(s.dir.join(".gitignore")).unwrap();
        let records = vec![s.record.clone()];
        let archives = archives_v2();
        let batch = UpdateBatch {
            records: &records,
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 99,
        };
        let out = execute_update_with(&[update_info(&s)], &batch, &ops());
        assert_eq!(out.installed, vec!["pdf".to_string()]);
        assert!(out.failed.is_empty(), "{:?}", out.failed);
        assert_eq!(
            out.records[0].content_sha,
            Some(fake_local_sha(&s.dir).unwrap().content)
        );
    }

    #[test]
    fn update_without_archive_or_folder_fails() {
        let s = installed_v1();
        let info = update_info(&s);
        let empty = BTreeMap::new();
        let batch = UpdateBatch {
            records: &[],
            archives: &empty,
            overwrite_modified: true,
            hold_root: &s.hold_root,
            now: 1,
        };
        let out = execute_update_with(std::slice::from_ref(&info), &batch, &ops());
        assert_eq!(
            out.failed.get("pdf").map(String::as_str),
            Some("新版下载失败")
        );

        let archives = archives_v2();
        let batch = UpdateBatch {
            archives: &archives,
            ..batch
        };
        std::fs::remove_dir_all(&s.dir).unwrap();
        let out = execute_update_with(&[info], &batch, &ops());
        assert_eq!(
            out.failed.get("pdf").map(String::as_str),
            Some("本地的 skill 文件夹不在了")
        );
    }

    /// #605：两个位置里同名的一个成一个不成，按位置 + 名字各记各的；逐个更新的结果并起来撤销照样整批
    #[test]
    fn update_results_keep_location_for_same_names() {
        let s = installed_v1();
        let here = update_info(&s);
        let elsewhere = UpdateInfo {
            location: "project:/p".into(),
            dir: s.tree.root().join("p/.agents/skills/pdf"),
            ..update_info(&s)
        };
        let records = vec![s.record.clone()];
        let archives = archives_v2();
        let batch = UpdateBatch {
            records: &records,
            archives: &archives,
            overwrite_modified: false,
            hold_root: &s.hold_root,
            now: 5,
        };
        let mut out = execute_update_with(std::slice::from_ref(&elsewhere), &batch, &ops());
        out.absorb(execute_update_with(&[here], &batch, &ops()));
        assert_eq!(
            out.updated,
            vec![UpdateTarget {
                location: "global".into(),
                name: "pdf".into()
            }]
        );
        assert_eq!(out.failures.len(), 1);
        assert_eq!(out.failures[0].location, "project:/p");
        assert!(!out.failures[0].retryable);
        assert_eq!(out.take_undo().map(|u| u.items.len()), Some(1));
    }
}
