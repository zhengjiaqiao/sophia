//! 修改生效范围（#498）：把一行（一个存放位置里的一个 skill）移到别的生效范围（移过去，只能一个目标）。
//! 不做「再加一份」，也不记单 skill 订阅（产品负责人 2026-10-11）：目标里建了指向哪个存放位置的软链接，
//! 扫描时就按现有规则（`subscriptions::adopt`）订阅那个存放位置。
//!
//! 办法由原件在哪、去哪定，弹窗不问（画板第 10 节）：
//! - 原件在这一行的范围里、在 Sophia 能管的位置（这个范围里 agent 自己的 skill 文件夹、通用仓库 `.agents/skills`）：
//!   原件一律挪进目标范围的通用仓库（用户级 `~/.agents/skills`、项目 `<项目>/.agents/skills`；产品负责人 2026-10-12，
//!   不看原件原来在谁的文件夹里），原范围里指向它的软链接（与副本）撤掉，别的范围里指向它的改指过去，
//!   这一行此刻有它、不读目标通用仓库的 agent（Claude Code 等）在目标里各自的 skill 文件夹建软链接指向新原件
//!   （项目里相对、用户级绝对，同 `skills::link_style`；不问给谁用：目标里没有 skill 文件夹的、不读这一级的列进
//!   `no_folder` / `no_level`，弹窗拿它们说谁会失去）。挪、改指、撤销走 #481 的 `sync::delete_source_holding_by` / `undo_delete`。
//! - 原件不在本范围（外部文件夹、应用自带、别的范围订阅来的）：只改软链接（原范围的撤掉、目标里建），不挪不复制；
//!   目标是 git 仓库时，这些指向仓库外的软链接记进仓库的 `info/exclude`（只加自己的行，撤销只删自己加的行）。
//! - 目标已有同名：内容相同（任一边带 `.git` 的不算相同）→ 用目标那份、原件安全删除（进暂存）。
//!   内容不同 → 替换占着落点、要建软链接的那几处（别的文件夹里的同名不动）：被替换的进暂存（软链接记原样），撤销放回。
//!   落点、要建软链接的那几处被不是 skill 的东西占着（没有 `SKILL.md` 的文件夹、文件、指向别处的软链接、失效的软链接，#633）
//!   同样算要替换的，走同一条路；视图里每一份带上它是什么、在谁的文件夹里
//! - 项目 → 用户级：别的项目里的同名那份列成一张勾选清单（`same_names`），勾上的删掉（进暂存、同一次撤销，
//!   指向它的软链接改指到新的用户级原件），没勾的留着：内容相同、没被 git 跟踪的默认勾上；内容不同的、被跟踪的
//!   （问不到 git 而在仓库里的也算）默认不勾、也能勾；外置盘上的（放不进暂存处）不能勾。移过去之后的新家（用已有那份时）不列。
//!
//! 计划（[`plan`]）只读、可反复调；名单（谁会失去 / 开始能用）一律来自 `skills::availability_change`，
//! 目标含已安装没显示的 agent。弹窗的目标列表（`options`）里放不进暂存处的（外置盘，先不支持）由 [`block_unholdable`]
//! 标 `off`；只有选着的那个去处比内容指纹，别的只看有没有同名。整行哪儿都去不了（原件在外置盘上、没有别的生效范围）
//! 由扫描时的 [`mark_rows`] 标在行上，不调计划。执行（[`execute`]）先过闸门（[`precheck`]：计划时的事实对不上、要暂存的放不进暂存处就拒绝），
//! 一步失败就把已做的逆序撤回；
//! 成了给撤销（[`undo`]），撤销把一切放回，被改动过的不硬撤。移过去之后的扫描会把目标（或改指的别的范围）里新出现的
//! 软链接所指的存放位置认领为订阅（`subscriptions::adopt`）；执行前没订阅、撤销后那个范围里已再没有指向它的软链接 / 副本的，
//! 撤销时一并去掉（不然目标里留一排空行）
use crate::copies::Copies;
use crate::fs::{entry_kind, normalize, real_path, remove_link, same_real, EntryKind};
use crate::keyhint::GitFacts;
use crate::market::InstallRecord;
use crate::models::*;
use crate::skills::{
    availability_change, covering, domain_key, domain_label, link_style, other_reads, read_dirs,
    reads_name, same_entry, scan_dirs, GLOBAL_KEY,
};
use crate::store::Store;
use crate::subscriptions::{is_own, recorded, Subscriptions};
use crate::sync;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};

/// 弹窗的选择：哪一行、移到哪
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeRequest {
    pub source_id: String,
    pub skill: String,
    /// 这一行所在的生效范围（域 key）
    pub from: String,
    /// 目标范围的域 key（`global` / `project:<路径>`）；None ＝ 还没选
    #[serde(default)]
    pub dest: Option<String>,
    /// 项目 → 用户级时「这些项目里也有」清单里勾上的（同名那份的路径，`SameName.path`）；
    /// None＝按默认（内容相同、不在 git 仓库里的勾上）
    #[serde(default)]
    pub cleanup: Option<Vec<PathBuf>>,
}

/// 一个目标范围用什么办法
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScopeMethod {
    /// 原件挪到目标范围（`landing`）
    MoveOriginal,
    /// 目标已有内容相同的一份：用它，原件（Sophia 能管的）安全删除
    UseExisting,
    /// 原件不在本范围：只改软链接（git 仓库里的记进 `info/exclude`）
    LinksOnly,
}

/// 目标已有同名的
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Conflict {
    None,
    /// 内容相同的一份（它在目标里的那一项）；要建软链接的那几处另有被占着的（不是 skill 的东西，#633）时一并替换
    Same {
        path: PathBuf,
        replaced: Vec<Replaced>,
    },
    /// 内容不同：会被替换的（进暂存，撤销放回）
    Different {
        replaced: Vec<Replaced>,
    },
}

/// 会被替换的一份是什么（#633：「!」里逐处说是什么）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReplacedKind {
    /// 内容不同的同名 skill
    Skill,
    /// 不是 skill 的文件夹（里面没有 `SKILL.md`）
    Folder,
    File,
    /// 指向别处的软链接
    Link,
    /// 失效的软链接
    Broken,
}

/// 会被替换的一份
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Replaced {
    pub path: PathBuf,
    pub kind: ReplacedKind,
    /// 在谁的文件夹里（目标范围里的目标 id）；在目标的通用仓库（落点）里为 None
    pub column: Option<String>,
    /// 软链接指向的正是另一份要替换的：那一份的路径（「…里指向它的软链接也将被换掉」）
    pub points_into: Option<PathBuf>,
    /// 被 git 跟踪：换成仓库外的软链接时，提交后仓库里就没有它了
    pub tracked: bool,
    /// 它里面普通文件最新的修改时间（Unix 毫秒，同删原件的 `modified`）：替换那一句与同名清单的「（3 天前改过）」；读不到为 None
    pub modified: Option<u64>,
}

/// 一个目标范围的计划
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DestPlan {
    pub key: String,
    pub label: String,
    pub method: ScopeMethod,
    /// 原件挪去哪（MoveOriginal）
    pub landing: Option<PathBuf>,
    /// 软链接指向哪（原件、落点或已有的那一份）
    pub points_to: Option<PathBuf>,
    /// 要建的软链接（给这一行此刻有它、目标里有能写的 skill 文件夹的 agent）
    pub links: Vec<PathBuf>,
    /// 这一行此刻有它、目标里也有这一列但还没有 skill 文件夹的（目标范围里的目标 id）：移过去之后它就没有了
    pub no_folder: Vec<String>,
    /// 这一行此刻有它、目标范围里没有这一列的（不读这一级，这一行所在范围的目标 id）：移过去之后它就没有了
    pub no_level: Vec<String>,
    pub conflict: Conflict,
    /// 目标项目所在 git 仓库的根；不是 git 仓库为 None
    pub repo: Option<PathBuf>,
    /// 会随仓库提交：挪过去的原件（或仓库内的相对软链接）落进 git 仓库、没被忽略
    pub commits: bool,
    /// 记进 `info/exclude` 的行（只在这台电脑上能用，不会随仓库提交）
    pub exclude: Vec<String>,
    /// 改完目标里谁都用不了（墨键禁用）
    pub nobody: bool,
}

/// 项目 → 用户级时别的项目里的同名那份是什么情形（清单里那一行怎么写、默认勾不勾）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SameNameFate {
    /// 内容相同、没被 git 跟踪：几份合成一行，默认勾上
    Same,
    /// 内容不同：默认不勾
    Different,
    /// 在 git 仓库里（被跟踪，问不到 git 而在仓库里的也算）：默认不勾，勾了提交后拉取这个仓库的人也将无法使用它
    InGit,
    /// 不在暂存处所在的卷上（外置盘）：放不进暂存、删了没有撤销，不能勾，不拦整次移动
    OtherDisk,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SameName {
    /// 所在项目的域 key 与名字
    pub key: String,
    pub label: String,
    pub path: PathBuf,
    pub fate: SameNameFate,
    /// 勾上了（将删除）：请求没给时按默认，`OtherDisk` 一律 false
    pub checked: bool,
    /// 它里面普通文件最新的修改时间（Unix 毫秒，同删原件的 `modified`）；读不到为 None
    pub modified: Option<u64>,
}

/// 计划时清单里勾上的那份的样子：执行前核对它仍是这样（内容指纹、git 跟踪状态），对不上就拒绝
#[derive(Debug, Clone, PartialEq, Eq)]
struct CleanupFact {
    path: PathBuf,
    content: Option<String>,
    tracked: bool,
}

/// 弹窗里可选的一个生效范围（这一行所在的范围除外）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeOption {
    pub key: String,
    pub label: String,
    /// 选不了它的原因（短句，跟在名字后）：选它要暂存的不在暂存处所在的卷上（外置盘，先不支持）。
    /// `plan` 不填，由 [`block_unholdable`] 标
    pub off: Option<String>,
}

/// 一个 agent（按产品认，跨生效范围）改前改后在哪些范围里能用它（域 key）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReach {
    /// 产品 id（目标的 `harness_id`）
    pub key: String,
    pub label: String,
    pub before: Vec<String>,
    pub after: Vec<String>,
}

/// 给前端的计划
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeView {
    pub skill: String,
    pub from: String,
    pub from_label: String,
    pub original: PathBuf,
    /// 原件在这一行的范围里、在 Sophia 能管的位置（挪原件）；false：只改软链接
    pub managed: bool,
    /// 目标范围的计划；还没选目标时为 None（`blocked` 说原因）
    pub dest: Option<DestPlan>,
    /// 项目 → 用户级时别的项目里的同名那份
    pub same_names: Vec<SameName>,
    /// 原件被 git 跟踪、移出它所在的仓库：仓库根（「将从 X 仓库里删除，提交后队友也将无法使用」）
    pub leaves_repo: Option<PathBuf>,
    /// 只改软链接的移过去之后，原范围里这一行还在（来源在那里是自己的或订阅着）
    pub stays: bool,
    /// 改完再也读不到它的列（目标 id，各范围，含没显示的；`availability_change`）
    pub lost: Vec<String>,
    /// 改完才读得到它的列
    pub gained: Vec<String>,
    /// 按 agent 合起来：改前改后在哪些范围里能用
    pub agents: Vec<AgentReach>,
    /// 弹窗目标列表：各生效范围、选不了的原因（用户级在前，项目按表里的先后）
    pub options: Vec<ScopeOption>,
    /// 不能执行的原因（一句）；None 可以执行。还没选目标时也在这里（`dest` 为 None）
    pub blocked: Option<String>,
}

/// 计划时目标里的一项：是什么、指向哪（软链接）、是不是 Sophia 放的副本（对应哪份原件）
#[derive(Debug, Clone, PartialEq, Eq)]
struct Occupant {
    path: PathBuf,
    kind: EntryKind,
    real: Option<PathBuf>,
    copy_of: Option<PathBuf>,
}

/// 要建的一条软链接
#[derive(Debug, Clone, PartialEq, Eq)]
struct Create {
    action: PlannedAction,
    style: LinkStyle,
}

/// 计划要记的设置与安装记录变动（执行时在设置锁里做，记下真改了的给撤销）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Records {
    /// 原范围里撤掉的软链接，它们的「自动加到」规则记排除：(来源路径, 目标 id)
    rule_excludes: Vec<(PathBuf, String)>,
    /// 安装记录（`installs.json`）：(位置, 名字) 改到新位置（Some）或去掉（None）
    installs: Vec<(String, Option<String>)>,
}

/// 撤销时回看的一条订阅：这次会在 `key` 这个范围里建 / 改指指向 `store`（存放位置）的软链接（或副本），
/// 扫描会因此认领它。`dirs` 是这个范围里各列的文件夹与读的文件夹（撤销时看里面还有没有指向它的）
#[derive(Debug, Clone, PartialEq, Eq)]
struct Watch {
    key: String,
    store: PathBuf,
    dirs: Vec<PathBuf>,
}

/// 计划：给前端的视图，与执行要用、只在服务端的事实
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopePlan {
    pub view: ScopeView,
    skill: String,
    original: PathBuf,
    managed: bool,
    /// 撤掉的软链接与副本（原范围的）
    unlinks: Vec<PlannedAction>,
    unlink_dests: BTreeMap<PathBuf, PathBuf>,
    replaced: Vec<Occupant>,
    /// 用已有那份时它计划时的样子（执行前核对它仍在、仍和原件一样）
    existing: Option<Occupant>,
    /// 挪原件 / 用已有那份时删原件（#481 的计划）
    moving: Option<DeleteSourcePlan>,
    creates: Vec<Create>,
    /// (exclude 文件, 行)
    excludes: Vec<(PathBuf, Vec<String>)>,
    cleanup: Vec<DeleteSourcePlan>,
    /// `cleanup` 里各份计划时的样子
    cleanup_facts: Vec<CleanupFact>,
    records: Records,
    /// 要写进去的地方（落点与软链接）：执行前须空着、是要替换的、或是指向原件的软链接
    spots: Vec<PathBuf>,
    /// 撤销时回看的订阅（执行前已订阅的不记，见 [`Step::Subs`]）
    watch: Vec<Watch>,
    /// 目标列表里每个范围选了它要挪进暂存处的几份（同 [`to_hold`]，同名清单里勾的不算）：[`block_unholdable`] 据此标 `off`。
    /// 没比内容指纹的去处（还没选的）不知道那里的同名是不是同一份，两种可能各记一组，都放不进才标 `off`
    option_holds: Vec<(String, Vec<Vec<PathBuf>>)>,
}

/// 计划要的发现结果
pub struct ScopeInputs<'a> {
    pub sources: &'a [Source],
    /// 显示的目标
    pub targets: &'a [Target],
    /// 已安装没显示的 agent 的目标（#487：名单含它们，它们文件夹里的软链接也跟着改）
    pub hidden: &'a [Target],
    pub subs: &'a Subscriptions,
    pub copies: &'a Copies,
    /// 用户主目录：用户级的通用仓库在 `~/.agents/skills`
    pub home: &'a Path,
    /// 问 git（`keyhint::probe`）；测试注入隔开本机配置的
    pub git: &'a dyn Fn(&Path) -> GitFacts,
    /// 暂存处（命令层的 `held_dir`）：项目 → 用户级时别的项目里的同名那份不在它的卷上的不能勾（`OtherDisk`）
    pub hold: &'a Path,
}

/// 两个文件夹是否同一处
fn same_dir(a: &Path, b: &Path) -> bool {
    normalize(a) == normalize(b) || same_real(a, b)
}

/// 两处内容是否一样、能拿一份顶替另一份（用已有那份、同名清单的默认勾选）：同 `skills::same_content`，
/// 但任一边带 `.git` 都算不同——内容指纹跳过 `.git`，带自己提交历史的那份（可能有没推送的提交）不能当相同的删掉
fn same_content(a: &Path, b: &Path) -> bool {
    use crate::market::treehash::content_sha;
    !has_git(a)
        && !has_git(b)
        && matches!((content_sha(a), content_sha(b)), (Ok(x), Ok(y)) if x == y)
}

/// 文件夹里（任一层，不顺着里面的软链接）有没有 `.git`（目录，或子模块、worktree 那种文件）；
/// 不分大小写，同内容指纹的排除名单
fn has_git(dir: &Path) -> bool {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return false;
    };
    rd.flatten().any(|e| {
        e.file_name().to_string_lossy().eq_ignore_ascii_case(".git")
            || (e.file_type().is_ok_and(|t| t.is_dir()) && has_git(&e.path()))
    })
}

/// 被 git 跟踪。问不到 git（没装、不认这个仓库的所有者、出错时 `probe` 回默认值）而它在某个有 `.git` 的文件夹下时
/// 按跟踪着算：宁可多保留、多提醒，不把可能提交过的当成没跟踪的删掉
fn tracked_or_unsure(git: &dyn Fn(&Path) -> GitFacts, p: &Path) -> bool {
    let facts = git(p);
    facts.tracked || (!facts.in_repo && repo_root(p).is_some())
}

/// 两处在不在同一个卷上（挪进暂存处是一次改名，跨卷做不了）；问不到时当不在
#[cfg(unix)]
fn same_volume(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::symlink_metadata(a), std::fs::metadata(b)) {
        (Ok(x), Ok(y)) => x.dev() == y.dev(),
        _ => false,
    }
}

/// 别的平台不预判：挪不进暂存时执行那一步照样当失败退回
#[cfg(not(unix))]
fn same_volume(_: &Path, _: &Path) -> bool {
    true
}

/// 自下而上第一个在的文件夹（落点此刻还不在）
fn existing_ancestor(path: &Path) -> Option<&Path> {
    path.ancestors().find(|d| d.is_dir())
}

/// 暂存处在哪个文件夹的卷上：它本身，还没建时最近的、在的上级。最近在的那一级不是文件夹时暂存处建不出来，为 None
fn hold_base(hold_root: &Path) -> Option<&Path> {
    hold_root
        .ancestors()
        .find(|d| entry_kind(d) != EntryKind::Missing)
        .filter(|d| d.is_dir())
}

/// 生效范围的根：用户级是主目录，项目是项目文件夹
fn scope_root(key: &str, home: &Path) -> Option<PathBuf> {
    if key == GLOBAL_KEY {
        return Some(home.to_path_buf());
    }
    key.strip_prefix("project:").map(PathBuf::from)
}

fn store_of(root: &Path) -> PathBuf {
    root.join(".agents").join("skills")
}

/// 一列的 agent 读的全部文件夹，自己的在前
fn dirs_of(t: &Target) -> Vec<PathBuf> {
    std::iter::once(t.path.clone())
        .chain(other_reads(t).into_iter().map(|d| d.path))
        .collect()
}

fn reads_dir(t: &Target, dir: &Path) -> bool {
    dirs_of(t).iter().any(|d| same_dir(d, dir))
}

/// 这一列此刻有这份原件：它读的某个文件夹里的那一项解析到原件（原件本身、软链接），或是 Sophia 放的它的副本
fn has_it(t: &Target, name: &str, real: &Path, copies: &Copies) -> bool {
    dirs_of(t).iter().any(|d| {
        let p = d.join(name);
        match entry_kind(&p) {
            EntryKind::Missing => false,
            EntryKind::Dir => {
                real_path(&p).as_deref() == Some(real)
                    || copies.at(&p).is_some_and(|r| same_real(&r.source, real))
            }
            _ => real_path(&p).as_deref() == Some(real),
        }
    })
}

/// 一列代表的产品：合成一列的各产品、用户级分开的那几列、它自己的 id。两列有交集就是同一个 agent
fn products(t: &Target) -> BTreeSet<String> {
    let own = match &t.scope {
        TargetScope::Global { harness_id } | TargetScope::Project { harness_id, .. } => {
            harness_id.clone()
        }
    };
    t.readers
        .iter()
        .chain(&t.user_columns)
        .cloned()
        .chain(std::iter::once(own))
        .collect()
}

fn product_key(t: &Target) -> String {
    match &t.scope {
        TargetScope::Global { harness_id } | TargetScope::Project { harness_id, .. } => {
            harness_id.clone()
        }
    }
}

fn same_agent(a: &Target, b: &Target) -> bool {
    !products(a).is_disjoint(&products(b))
}

/// 自下而上找 `.git`（目录，或 worktree / 子模块里的文件）
fn repo_root(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|dir| !matches!(entry_kind(&dir.join(".git")), EntryKind::Missing))
        .map(Path::to_path_buf)
}

/// 仓库根 `root` 的 `info/exclude`（`git rev-parse --git-path info/exclude` 的口径）：`.git` 是目录就在它里面；
/// 是文件（worktree、子模块）就按 `gitdir:` 找到真正的 git 目录，worktree 的 `commondir` 指向共用的那个
pub fn exclude_file(root: &Path) -> Option<PathBuf> {
    let dot = root.join(".git");
    let git_dir = match entry_kind(&dot) {
        EntryKind::Dir => dot,
        EntryKind::Symlink(_) if dot.is_dir() => dot,
        EntryKind::File => {
            let text = std::fs::read_to_string(&dot).ok()?;
            let raw = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
            let p = PathBuf::from(raw);
            if p.is_absolute() {
                normalize(&p)
            } else {
                normalize(&root.join(p))
            }
        }
        _ => return None,
    };
    let common = match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(c) => {
            let c = PathBuf::from(c.trim());
            if c.is_absolute() {
                normalize(&c)
            } else {
                normalize(&git_dir.join(c))
            }
        }
        Err(_) => git_dir,
    };
    Some(common.join("info").join("exclude"))
}

/// exclude 文件 → 行。自动同步写进去的行记在设置里（`Settings.auto_excludes`），撤链时只去掉记在那里的
pub type ExcludeLines = BTreeMap<PathBuf, BTreeSet<String>>;

/// 从 `info/exclude` 里去掉的行（哪个文件、哪几行）：这次运行里链接再建回来时照它加回（`restore_placed`）
pub type RemovedExcludes = Vec<(PathBuf, Vec<String>)>;

/// （项目根，路径）→（exclude 文件，Sophia 会替这条路径写的那一行）；不在 git 仓库里、算不出行的跳过
fn exclude_lines(paths: &[(PathBuf, PathBuf)]) -> Vec<(PathBuf, String)> {
    paths
        .iter()
        .filter_map(|(project, path)| {
            let repo = repo_root(project)?;
            Some((
                exclude_file(&repo)?,
                crate::keyhint::gitignore_line(&repo, path)?,
            ))
        })
        .collect()
}

fn by_file(lines: Vec<(PathBuf, String)>) -> BTreeMap<PathBuf, Vec<String>> {
    let mut out: BTreeMap<PathBuf, Vec<String>> = BTreeMap::new();
    for (file, line) in lines {
        let at = out.entry(file).or_default();
        if !at.contains(&line) {
            at.push(line);
        }
    }
    out
}

/// 自动同步在 git 项目里放下的链接与副本（#638，`skills::project_placed`）记进仓库的 `info/exclude`：只加还没有的行
/// （同修改生效范围那一套，`append_exclude`），不随仓库提交。`placed` 是（项目根，放下的路径）。
/// 返回这次真加上的行（调用方记进 `Settings.auto_excludes`，撤链时只去它们）与写不成的文件——链接已经建好，
/// 没记进去只是可能被提交，调用方只记日志
pub fn exclude_placed(placed: &[(PathBuf, PathBuf)]) -> (ExcludeLines, Vec<(PathBuf, io::Error)>) {
    let (mut added, mut failed) = (ExcludeLines::new(), Vec::new());
    for (file, lines) in by_file(exclude_lines(placed)) {
        match append_exclude(&file, &lines) {
            Ok(Some(edit)) => added.entry(file).or_default().extend(edit.lines),
            Ok(None) => {}
            Err(e) => failed.push((file, e)),
        }
    }
    (added, failed)
}

/// `exclude_placed` 的反面（#638）：撤掉的链接与副本（项目根，撤掉的路径）在 `info/exclude` 里的那一行去掉。
/// 只去 `ours`（自动同步记下的、确实是 Sophia 加的）里有的行，用户自己写的同样一行不碰；且只在那里已经空了时去——
/// 撤掉之后那里若又有了东西，那一行不再是替 Sophia 的链接写的。别的行、文件末尾的换行都不动；文件不在就什么也不做。
/// 返回真去掉了的行（调用方从 `ours` 里划掉，并留着给这次运行里的撤销）与写不成的文件
pub fn unexclude_removed(
    removed: &[(PathBuf, PathBuf)],
    ours: &ExcludeLines,
) -> (RemovedExcludes, Vec<(PathBuf, io::Error)>) {
    let gone: Vec<(PathBuf, PathBuf)> = removed
        .iter()
        .filter(|(_, path)| matches!(entry_kind(path), EntryKind::Missing))
        .cloned()
        .collect();
    let mine = exclude_lines(&gone)
        .into_iter()
        .filter(|(file, line)| ours.get(file).is_some_and(|set| set.contains(line)))
        .collect();
    let (mut done, mut failed) = (Vec::new(), Vec::new());
    for (file, lines) in by_file(mine) {
        let present = match present_lines(&file, &lines) {
            Ok(p) => p,
            Err(e) => {
                failed.push((file, e));
                continue;
            }
        };
        if present.is_empty() {
            continue;
        }
        let edit = ExcludeEdit {
            lines: present.clone(),
            created: false,
            sep: false,
        };
        match remove_exclude(&file, &edit) {
            Ok(()) => done.push((file, present)),
            Err(e) => failed.push((file, e)),
        }
    }
    (done, failed)
}

/// 链接又建回来了（撤销撤链）：这次运行里替它去掉过的那一行（`recent`）加回去，并从 `recent` 里划掉。
/// 只认 `recent` 里有的：没被 Sophia 去掉过的行不替它加。返回加上的行（调用方记回 `Settings.auto_excludes`）与写不成的文件
pub fn restore_placed(
    placed: &[(PathBuf, PathBuf)],
    recent: &mut RemovedExcludes,
) -> (ExcludeLines, Vec<(PathBuf, io::Error)>) {
    let back: Vec<(PathBuf, String)> = exclude_lines(placed)
        .into_iter()
        .filter(|(file, line)| recent.iter().any(|(f, ls)| f == file && ls.contains(line)))
        .collect();
    for (file, line) in &back {
        for (f, ls) in recent.iter_mut() {
            if f == file {
                ls.retain(|l| l != line);
            }
        }
    }
    recent.retain(|(_, ls)| !ls.is_empty());
    let (mut added, mut failed) = (ExcludeLines::new(), Vec::new());
    for (file, lines) in by_file(back) {
        match append_exclude(&file, &lines) {
            Ok(Some(edit)) => added.entry(file).or_default().extend(edit.lines),
            Ok(None) => {}
            Err(e) => failed.push((file, e)),
        }
    }
    (added, failed)
}

/// 记下 / 划掉 Sophia 加的行（`Settings.auto_excludes`）。返回是否改动过
pub fn note_excludes(ours: &mut ExcludeLines, added: &ExcludeLines) -> bool {
    let mut changed = false;
    for (file, lines) in added {
        let set = ours.entry(file.clone()).or_default();
        for l in lines {
            changed |= set.insert(l.clone());
        }
    }
    changed
}

pub fn forget_excludes(ours: &mut ExcludeLines, removed: &RemovedExcludes) -> bool {
    let mut changed = false;
    for (file, lines) in removed {
        if let Some(set) = ours.get_mut(file) {
            for l in lines {
                changed |= set.remove(l);
            }
            if set.is_empty() {
                ours.remove(file);
            }
        }
    }
    changed
}

/// 这几行里 exclude 文件此刻真有的（按行比，不看行尾的 `\r`）；文件不在就一行也没有
fn present_lines(file: &Path, lines: &[String]) -> io::Result<Vec<String>> {
    use crate::atomicfile::FileState;
    let Some(file) = resolve_exclude(file, false)? else {
        return Ok(Vec::new());
    };
    let FileState::Present(snap) = read_exclude(&file)? else {
        return Ok(Vec::new());
    };
    let have: BTreeSet<&[u8]> = snap
        .bytes
        .split_inclusive(|b| *b == b'\n')
        .map(bare_line)
        .collect();
    Ok(lines
        .iter()
        .filter(|l| have.contains(l.as_bytes()))
        .cloned()
        .collect())
}

/// 各列读的文件夹里指进 `real`（原件或它里面）的软链接，写法按改指后指向 `dest` 与链接所属的列算（同 `skills::links_into`）
fn links_into(real: &Path, targets: &[Target], dest: &Path) -> Vec<AffectedLink> {
    let mut out: BTreeMap<PathBuf, LinkStyle> = BTreeMap::new();
    for (dir, t) in read_dirs(targets) {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in rd.flatten() {
            let link = e.path();
            if !matches!(entry_kind(&link), EntryKind::Symlink(_)) {
                continue;
            }
            if real_path(&link).is_some_and(|d| d.starts_with(real)) {
                out.entry(link).or_insert_with(|| link_style(dest, t));
            }
        }
    }
    out.into_iter()
        .map(|(path, style)| AffectedLink { path, style })
        .collect()
}

fn dests_of(affected: &[AffectedLink]) -> BTreeMap<PathBuf, PathBuf> {
    affected
        .iter()
        .filter_map(|link| match entry_kind(&link.path) {
            EntryKind::Symlink(dest) => Some((link.path.clone(), dest)),
            _ => None,
        })
        .collect()
}

/// 删 / 挪一份原件的 #481 计划：`affected` 改指到 `relink_to`，`move_to` 有值时挪过去，不在原处补软链接
fn delete_plan(
    path: &Path,
    affected: Vec<AffectedLink>,
    relink_to: &Path,
    move_to: Option<&Path>,
    copies: Vec<PathBuf>,
    all: &[Target],
) -> DeleteSourcePlan {
    DeleteSourcePlan {
        path: path.to_path_buf(),
        entries: 0,
        bytes: 0,
        link_dests: dests_of(&affected),
        affected,
        in_git: None,
        relink_to: Some(relink_to.to_path_buf()),
        adopt: None,
        copies,
        lost: Vec::new(),
        gained: Vec::new(),
        moved: Vec::new(),
        modified: None,
        move_to: move_to.map(Path::to_path_buf),
        ask: Some(true),
        scan_dirs: scan_dirs(all),
    }
}

/// 目标范围里已有的同名（解析到原件的、原件的副本不算）：(那一项, 解析后的真实路径)。
/// 扫目标里各列读的文件夹与那里的通用仓库
fn same_named(
    d_ts: &[Target],
    store: &Path,
    name: &str,
    real: &Path,
    copies: &Copies,
) -> Vec<(PathBuf, PathBuf)> {
    let mut scan: Vec<PathBuf> = read_dirs(d_ts).into_iter().map(|(dir, _)| dir).collect();
    if store.is_dir() && !scan.iter().any(|x| same_dir(x, store)) {
        scan.push(store.to_path_buf());
    }
    let mut found: Vec<(PathBuf, PathBuf)> = Vec::new();
    for dir in &scan {
        let p = dir.join(name);
        if entry_kind(&p) == EntryKind::Missing {
            continue;
        }
        let Some(r) = real_path(&p) else { continue };
        if !r.join("SKILL.md").is_file()
            || r.starts_with(real)
            || copies.at(&p).is_some_and(|c| same_real(&c.source, real))
            || found.iter().any(|(q, _)| same_entry(q, &p))
        {
            continue;
        }
        found.push((p, r));
    }
    found
}

/// 还没选目标时的计划：只有视图，什么都不做
fn blocked_plan(
    view: ScopeView,
    skill: String,
    original: PathBuf,
    managed: bool,
    option_holds: Vec<(String, Vec<Vec<PathBuf>>)>,
) -> ScopePlan {
    ScopePlan {
        view,
        skill,
        original,
        managed,
        unlinks: Vec::new(),
        unlink_dests: BTreeMap::new(),
        replaced: Vec::new(),
        existing: None,
        moving: None,
        creates: Vec::new(),
        excludes: Vec::new(),
        cleanup: Vec::new(),
        cleanup_facts: Vec::new(),
        records: Records::default(),
        spots: Vec::new(),
        watch: Vec::new(),
        option_holds,
    }
}

/// 一项此刻的样子（计划时记下，执行前核对）
fn occupant(path: &Path, copies: &Copies) -> Occupant {
    Occupant {
        path: path.to_path_buf(),
        kind: entry_kind(path),
        real: real_path(path),
        copy_of: copies.at(path).map(|r| r.source.clone()),
    }
}

/// 这一行的事实（计划与目标列表共用）
struct Row<'a> {
    name: &'a str,
    original: &'a Path,
    real: &'a Path,
    managed: bool,
    /// 这一行此刻有它的列
    row_agents: Vec<&'a Target>,
}

/// 一个目标范围里改完要写的几处（不问 git）：办法、落点、要建的软链接、已有的同名
struct Spots {
    d_ts: Vec<Target>,
    store: PathBuf,
    no_folder: Vec<String>,
    no_level: Vec<String>,
    method: ScopeMethod,
    landing: Option<PathBuf>,
    /// 内容相同的那一份（用已有那份）
    existing: Option<PathBuf>,
    points_to: Option<PathBuf>,
    links: Vec<PathBuf>,
    /// 会被替换的：占着落点、要建软链接（建不了时放副本）那几处的内容不同的同名 skill，与不是 skill 的占用者（#633）
    hits: Vec<PathBuf>,
    /// 没比内容指纹（`precise` 为 false）而那里有同名：不知道是不是同一份，上面按不同的算
    unsure: bool,
    /// 目标里同名的 skill（`same_named` 找到的那几项）：`hits` 里哪些是 skill、哪些不是
    skills: Vec<PathBuf>,
}

/// 算一个目标范围要写哪几处：给这一行此刻有它的 agent（按目标里有没有能写的 skill 文件夹过滤）。
/// `precise`：比内容指纹，分出那里的同名是同一份（用它）还是不同（替换）——要读整个文件夹，只给选着的那个去处；
/// 不比时一律按不同算、记下 `unsure`。范围不在（没有列、根不在）为 None
fn spots_in(
    row: &Row,
    all: &[Target],
    key: &str,
    inp: &ScopeInputs,
    precise: bool,
) -> Option<Spots> {
    let d_ts: Vec<Target> = all
        .iter()
        .filter(|t| domain_key(&t.scope) == key)
        .cloned()
        .collect();
    let root = scope_root(key, inp.home)?;
    if d_ts.is_empty() {
        return None;
    }
    let name = row.name;
    let store = store_of(&root);
    let writable = |t: &Target| t.exists && t.linked_whole_to.is_none();
    let mut no_level: Vec<String> = Vec::new();
    let mut no_folder: Vec<String> = Vec::new();
    // 给谁用：这一行此刻有它、目标里有能写的 skill 文件夹的
    let mut picked: Vec<&Target> = Vec::new();
    for ra in &row.row_agents {
        match d_ts.iter().find(|t| same_agent(t, ra)) {
            None => no_level.push(ra.id.clone()),
            Some(t) if !writable(t) => {
                if !no_folder.contains(&t.id) {
                    no_folder.push(t.id.clone());
                }
            }
            Some(t) => {
                if !picked.iter().any(|p| p.id == t.id) {
                    picked.push(t);
                }
            }
        }
    }

    // 目标里已有的同名：都和原件一样就用它；有不同的，替换只算落点与要建软链接的那几处（下面）
    let found = same_named(&d_ts, &store, name, row.real, inp.copies);
    let same =
        precise && !found.is_empty() && found.iter().all(|(_, r)| same_content(row.original, r));
    let unsure = !precise && !found.is_empty();
    let method = if same {
        ScopeMethod::UseExisting
    } else if row.managed {
        ScopeMethod::MoveOriginal
    } else {
        ScopeMethod::LinksOnly
    };

    // 落点：一律是目标的通用仓库；不读它的 agent 下面补软链接
    let landing: Option<PathBuf> = (method == ScopeMethod::MoveOriginal).then(|| store.join(name));
    let existing = same.then(|| found[0].0.clone());
    let points_to: Option<PathBuf> = match method {
        ScopeMethod::MoveOriginal => landing.clone(),
        ScopeMethod::UseExisting => existing.as_deref().and_then(real_path),
        ScopeMethod::LinksOnly => Some(row.original.to_path_buf()),
    };

    // 已经读得到的、随落点 / 已有那一份一起有了的，其余要给的补软链接（一条能顾上几家就少建几条）
    let placed_dirs: Vec<PathBuf> = landing
        .iter()
        .chain(&existing)
        .map(|p| p.parent().unwrap_or(&store).to_path_buf())
        .collect();
    let covered = |t: &Target, placed: &[PathBuf]| {
        placed.iter().any(|dir| reads_dir(t, dir)) || has_it(t, name, row.real, inp.copies)
    };
    let mut links: Vec<PathBuf> = Vec::new();
    let mut uncovered: Vec<&Target> = picked
        .iter()
        .filter(|t| !covered(t, &placed_dirs))
        .copied()
        .collect();
    while !uncovered.is_empty() {
        // 读它文件夹的、还没顾上的最多的那一家先建
        let mut best = uncovered[0];
        let mut most = 0;
        for c in &uncovered {
            let n = uncovered.iter().filter(|u| reads_dir(u, &c.path)).count();
            if n > most {
                most = n;
                best = c;
            }
        }
        links.push(best.path.join(name));
        let dir = best.path.clone();
        uncovered.retain(|u| !reads_dir(u, &dir));
    }
    // 内容不同的同名，只有占着落点、要建软链接那几处的才替换；别的文件夹里的（不给的、不读落点的 agent 自己的）不动
    let mut hits: Vec<PathBuf> = if same {
        Vec::new()
    } else {
        found
            .iter()
            .filter(|(p, _)| landing.iter().chain(&links).any(|s| same_entry(s, p)))
            .map(|(p, _)| p.clone())
            .collect()
    };
    // 那几处被不是 skill 的东西占着（#633）：同样替换
    for spot in landing.iter().chain(&links) {
        let skill = found.iter().any(|(p, _)| same_entry(p, spot));
        if !skill
            && occupies(spot, row.real, inp.copies)
            && !hits.iter().any(|h| same_entry(h, spot))
        {
            hits.push(spot.clone());
        }
    }
    Some(Spots {
        no_folder,
        no_level,
        method,
        landing,
        existing,
        points_to,
        links,
        hits,
        unsure,
        skills: found.into_iter().map(|(p, _)| p).collect(),
        store,
        d_ts,
    })
}

/// 要写的一处被别的东西占着、要替换才写得进去（#633）：空着、指向原件的软链接不算；原件的副本也不算
/// （它跟着原件走，不能当别人的东西替换掉，计划照旧拦下）
fn occupies(spot: &Path, real: &Path, copies: &Copies) -> bool {
    match entry_kind(spot) {
        EntryKind::Missing => false,
        EntryKind::Symlink(_) => real_path(spot).as_deref() != Some(real),
        EntryKind::Dir => !copies.at(spot).is_some_and(|c| same_real(&c.source, real)),
        EntryKind::File => true,
    }
}

/// 被替换的那一份是什么：同名 skill（`same_named` 找到的）以外按条目本身分
fn replaced_kind(path: &Path, skill: bool) -> ReplacedKind {
    if skill {
        return ReplacedKind::Skill;
    }
    match entry_kind(path) {
        EntryKind::Symlink(_) if real_path(path).is_none() => ReplacedKind::Broken,
        EntryKind::Symlink(_) => ReplacedKind::Link,
        EntryKind::File => ReplacedKind::File,
        EntryKind::Dir | EntryKind::Missing => ReplacedKind::Folder,
    }
}

/// 这一行的原件在不在它所在的范围里、Sophia 能不能管：这个范围里某个 agent 自己的 skill 文件夹，或通用仓库
fn managed_at(original: &Path, from_ts: &[Target], from_root: &Path) -> bool {
    let parent = original.parent().unwrap_or(Path::new("/")).to_path_buf();
    let owned = from_ts
        .iter()
        .any(|t| t.exists && t.linked_whole_to.is_none() && same_dir(&t.path, &parent));
    entry_kind(original) == EntryKind::Dir
        && sync::app_bundle(original).is_none()
        && (owned || same_dir(&parent, &store_of(from_root)))
}

/// 修改生效范围的只读计划（见模块说明）。弹窗每次改目标、改同名清单的勾选都可以再调一次。
/// 选择本身不成立（找不到这一行、目标就是这一行所在的范围……）返回一句原因
pub fn plan(req: &ScopeRequest, inp: &ScopeInputs) -> Result<ScopePlan, String> {
    let all: Vec<Target> = inp.targets.iter().chain(inp.hidden).cloned().collect();
    let in_domain = |key: &str| -> Vec<Target> {
        all.iter()
            .filter(|t| domain_key(&t.scope) == key)
            .cloned()
            .collect()
    };
    let source = inp
        .sources
        .iter()
        .find(|s| s.id == req.source_id)
        .ok_or_else(|| crate::t!("skills.scope.rowGone"))?;
    let skill = source
        .skills
        .iter()
        .find(|k| k.name == req.skill)
        .ok_or_else(|| crate::t!("skills.scope.rowGone"))?;
    let name = skill.name.clone();
    let original = normalize(&skill.path);
    let real = real_path(&original).ok_or_else(|| crate::t!("skills.sync.gone"))?;
    let from_ts = in_domain(&req.from);
    if from_ts.is_empty() {
        return Err(crate::t!("skills.scope.scopeGone"));
    }
    let from_root =
        scope_root(&req.from, inp.home).ok_or_else(|| crate::t!("skills.scope.scopeGone"))?;
    let from_label = domain_label(&from_ts[0].scope);
    if req.dest.as_ref().is_some_and(|d| *d == req.from) {
        return Err(crate::t!("skills.scope.sameScope"));
    }

    // 原件在不在这一行的范围里、Sophia 能不能管：这个范围里某个 agent 自己的 skill 文件夹，或通用仓库
    let managed = managed_at(&original, &from_ts, &from_root);
    let row = Row {
        name: &name,
        original: &original,
        real: &real,
        managed,
        row_agents: from_ts
            .iter()
            .filter(|t| has_it(t, &name, &real, inp.copies))
            .collect(),
    };

    // 目标列表：用户级在前，项目按表里的先后；移过去会不会替换掉那里的同名、那里是不是已经读得到它；
    // 选了它要暂存哪几份（记下给 `block_unholdable` 标 `off`）。只有选着的那个去处比内容指纹（`spots_in` 的 `precise`），
    // 别的只看有没有同名——打开弹窗、换去处都不读整个文件夹
    let holds_of = |s: &Spots| -> Vec<Vec<PathBuf>> {
        let mut need: Vec<PathBuf> = s
            .hits
            .iter()
            .filter(|p| {
                matches!(entry_kind(p), EntryKind::Dir | EntryKind::File)
                    && inp.copies.at(p).is_none()
            })
            .cloned()
            .collect();
        // 原件：用已有那份时删掉（进暂存）；挪过去跨卷时（落点最近的、在的上级不在原件的卷上）也先进暂存
        let across = match s.method {
            ScopeMethod::UseExisting => true,
            ScopeMethod::MoveOriginal => !s
                .landing
                .as_deref()
                .and_then(existing_ancestor)
                .is_some_and(|d| same_volume(&original, d)),
            ScopeMethod::LinksOnly => false,
        };
        if managed && across {
            need.push(original.clone());
        }
        // 不知道那里的同名是不是同一份：也可能是用已有那份（原件删进暂存）
        if s.unsure {
            let same: Vec<PathBuf> = if managed {
                vec![original.clone()]
            } else {
                Vec::new()
            };
            return vec![need, same];
        }
        vec![need]
    };
    let mut option_holds: Vec<(String, Vec<Vec<PathBuf>>)> = Vec::new();
    let mut chosen: Option<Spots> = None;
    let mut option_keys: Vec<String> = vec![GLOBAL_KEY.to_string()];
    for t in &all {
        let k = domain_key(&t.scope);
        if !option_keys.contains(&k) {
            option_keys.push(k);
        }
    }
    let options: Vec<ScopeOption> = option_keys
        .into_iter()
        .filter(|k| *k != req.from)
        .filter_map(|key| {
            let precise = req.dest.as_deref() == Some(key.as_str());
            let s = spots_in(&row, &all, &key, inp, precise)?;
            option_holds.push((key.clone(), holds_of(&s)));
            let option = ScopeOption {
                label: domain_label(&s.d_ts[0].scope),
                key,
                off: None,
            };
            if precise {
                chosen = Some(s);
            }
            Some(option)
        })
        .collect();

    // 还没选目标：墨键灰着说原因，只给视图
    let Some(d) = &req.dest else {
        let view = ScopeView {
            skill: name.clone(),
            from: req.from.clone(),
            from_label,
            original: original.clone(),
            managed,
            dest: None,
            same_names: Vec::new(),
            leaves_repo: None,
            stays: false,
            lost: Vec::new(),
            gained: Vec::new(),
            agents: Vec::new(),
            options,
            blocked: Some(crate::t!("skills.scope.noDest")),
        };
        return Ok(blocked_plan(view, name, original, managed, option_holds));
    };
    let key = d.clone();
    let root = scope_root(&key, inp.home)
        .filter(|root| root.is_dir())
        .ok_or_else(|| crate::t!("skills.scope.scopeGone"))?;
    let s = chosen.ok_or_else(|| crate::t!("skills.scope.scopeGone"))?;
    let d_ts = &s.d_ts;
    let store = &s.store;
    let method = s.method;

    // 原范围里撤掉的：指向原件的软链接、它的副本
    let mut unlinks: Vec<PlannedAction> = Vec::new();
    for (dir, _) in read_dirs(&from_ts) {
        let p = dir.join(&name);
        let ours = match entry_kind(&p) {
            EntryKind::Symlink(_) => real_path(&p).as_deref() == Some(real.as_path()),
            EntryKind::Dir => inp
                .copies
                .at(&p)
                .is_some_and(|r| same_real(&r.source, &real)),
            _ => false,
        };
        if ours && !unlinks.iter().any(|a| same_entry(&a.target_path, &p)) {
            unlinks.push(PlannedAction {
                kind: ActionKind::Unlink,
                item_name: name.clone(),
                source_path: original.clone(),
                target: dir.clone(),
                target_path: p,
            });
        }
    }

    let mut replaced: Vec<Occupant> = Vec::new();
    let mut creates: Vec<Create> = Vec::new();
    let mut excludes: Vec<(PathBuf, Vec<String>)> = Vec::new();
    let mut spots: Vec<PathBuf> = Vec::new();
    let mut records = Records::default();
    let mut gone: Vec<PathBuf> = unlinks.iter().map(|a| a.target_path.clone()).collect();
    let mut added: Vec<PathBuf> = Vec::new();
    // 要写的一处被原件的副本占着（替换不了，见 `occupies`）：拦下，原因说那里是什么
    let mut spot_taken: Option<PathBuf> = None;

    for p in &s.hits {
        replaced.push(occupant(p, inp.copies));
        gone.push(p.clone());
    }
    let replaced_view: Vec<Replaced> = s
        .hits
        .iter()
        .map(|p| {
            let kind = replaced_kind(p, s.skills.iter().any(|k| same_entry(k, p)));
            // 在谁的文件夹里：落点（目标的通用仓库）不算哪一家的
            let parent = p.parent().unwrap_or(store);
            let column = (!same_dir(parent, store))
                .then(|| d_ts.iter().find(|t| same_dir(&t.path, parent)))
                .flatten()
                .map(|t| t.id.clone());
            let points_into = match kind {
                ReplacedKind::Link => real_path(p).and_then(|r| {
                    s.hits
                        .iter()
                        .find(|q| *q != p && real_path(q).as_deref() == Some(r.as_path()))
                        .cloned()
                }),
                _ => None,
            };
            Replaced {
                path: p.clone(),
                kind,
                column,
                points_into,
                tracked: tracked_or_unsure(inp.git, p),
                modified: crate::skills::newest_modified(p),
            }
        })
        .collect();
    let conflict = if let Some(path) = &s.existing {
        Conflict::Same {
            path: path.clone(),
            replaced: replaced_view,
        }
    } else if s.hits.is_empty() {
        Conflict::None
    } else {
        Conflict::Different {
            replaced: replaced_view,
        }
    };
    let repo = if key == GLOBAL_KEY || !(inp.git)(&root.join(&name)).in_repo {
        None
    } else {
        repo_root(&root)
    };

    // 要写的地方须空着、或是要替换的、或是指向原件的软链接（挪原件时由原件顶替）
    let replaced_here = |p: &Path| replaced.iter().any(|o| same_entry(&o.path, p));
    for spot in s.landing.iter().chain(&s.links) {
        let ok = match entry_kind(spot) {
            EntryKind::Missing => true,
            EntryKind::Symlink(_) if real_path(spot).as_deref() == Some(real.as_path()) => true,
            _ => replaced_here(spot),
        };
        if !ok && spot_taken.is_none() {
            spot_taken = Some(spot.clone());
        }
        spots.push(spot.clone());
    }
    if let Some(to) = &s.points_to {
        for spot in &s.links {
            let t = d_ts
                .iter()
                .find(|t| same_dir(&t.path, spot.parent().unwrap_or(store)))
                .expect("link spot is in a column folder");
            creates.push(Create {
                action: PlannedAction {
                    kind: ActionKind::Create,
                    item_name: name.clone(),
                    source_path: to.clone(),
                    target_path: spot.clone(),
                    target: t.path.clone(),
                },
                style: link_style(to, t),
            });
            added.push(spot.clone());
        }
    }
    // git 仓库里的软链接：指向仓库外的（外部原件、用户级的）记进 exclude，只在这台电脑上能用；
    // 指向仓库里的（落点、已有的那一份）是相对路径，随仓库提交
    let mut exclude: Vec<String> = Vec::new();
    let mut links_commit = false;
    if let (Some(repo), Some(to)) = (&repo, &s.points_to) {
        // 落点此刻还不在：按写法比（落点就是在目标项目下拼出来的）
        let inside = normalize(to).starts_with(normalize(repo))
            || real_path(to)
                .zip(real_path(repo))
                .is_some_and(|(t, r)| t.starts_with(r));
        if inside {
            links_commit = s.links.iter().any(|l| !(inp.git)(l).ignored);
        } else {
            exclude = s
                .links
                .iter()
                .filter_map(|l| crate::keyhint::gitignore_line(repo, l))
                .collect();
            if let (false, Some(file)) = (exclude.is_empty(), exclude_file(repo)) {
                excludes.push((file, exclude.clone()));
            }
        }
    }
    // 会随仓库提交：落进仓库的原件或仓库里的相对软链接，没被忽略
    let commits = repo.is_some()
        && (links_commit || s.landing.as_deref().is_some_and(|l| !(inp.git)(l).ignored));

    // 移过去之后原件的新家（落点或已有的那一份）：别处的软链接改指到这里
    let new_home: Option<PathBuf> = match method {
        ScopeMethod::MoveOriginal => {
            added.extend(s.landing.clone());
            s.points_to.clone()
        }
        ScopeMethod::UseExisting => s.points_to.clone(),
        ScopeMethod::LinksOnly => None,
    };
    let existing_at: Option<Occupant> = (method == ScopeMethod::UseExisting)
        .then(|| s.existing.as_deref().map(|e| occupant(e, inp.copies)))
        .flatten();

    let mut dest = DestPlan {
        key: key.clone(),
        label: domain_label(&d_ts[0].scope),
        method,
        landing: s.landing.clone(),
        points_to: s.points_to.clone(),
        links: s.links.clone(),
        no_folder: s.no_folder.clone(),
        no_level: s.no_level.clone(),
        conflict,
        repo,
        commits,
        exclude,
        nobody: false,
    };

    // 原件要挪或删：原范围之外指向它的软链接改指到新家，副本记录跟着
    let mut same_names: Vec<SameName> = Vec::new();
    let mut cleanup: Vec<DeleteSourcePlan> = Vec::new();
    let mut cleanup_facts: Vec<CleanupFact> = Vec::new();
    let mut moving_plan: Option<DeleteSourcePlan> = None;
    if let (true, Some(home)) = (managed, new_home.clone()) {
        let affected: Vec<AffectedLink> = links_into(&real, &all, &home)
            .into_iter()
            .filter(|l| !unlinks.iter().any(|a| same_entry(&a.target_path, &l.path)))
            .collect();
        added.extend(affected.iter().map(|l| l.path.clone()));
        let from_copies: Vec<&PathBuf> = unlinks.iter().map(|a| &a.target_path).collect();
        let others: Vec<PathBuf> = inp
            .copies
            .of(&original)
            .into_iter()
            .filter(|c| !from_copies.iter().any(|f| same_entry(f, c)))
            .collect();
        added.extend(others.iter().cloned());
        moving_plan = Some(delete_plan(
            &original,
            affected,
            &home,
            s.landing.as_deref(),
            others,
            &all,
        ));
        gone.push(original.clone());
        // 安装记录：原件在原范围的通用仓库里时跟着挪（落进目标通用仓库）或去掉
        let installed = crate::market::install::store_dir(inp.home, &req.from)
            .is_some_and(|st| same_dir(&st.join(&name), &original));
        if installed {
            let to_store = crate::market::install::store_dir(inp.home, &key).is_some_and(|st| {
                s.landing
                    .as_deref()
                    .is_some_and(|l| same_dir(&st.join(&name), l))
            });
            records.installs.push((
                req.from.clone(),
                (method == ScopeMethod::MoveOriginal && to_store).then(|| key.clone()),
            ));
        }

        // 项目 → 用户级：别的项目里的同名那份
        if key == GLOBAL_KEY && req.from != GLOBAL_KEY {
            let home_real = real_path(&home);
            // 暂存处所在的卷（暂存处还没建时看最近的、在的上级）；问不到时不另分（放不进暂存由 `block_unholdable` 拦）
            let hold_at = hold_base(inp.hold);
            let mut seen: BTreeSet<PathBuf> = BTreeSet::new();
            let mut keys: Vec<String> = Vec::new();
            for t in &all {
                let k = domain_key(&t.scope);
                if k != GLOBAL_KEY && k != req.from && !keys.contains(&k) {
                    keys.push(k);
                }
            }
            for k in keys {
                let r_ts = in_domain(&k);
                let Some(r_root) = scope_root(&k, inp.home) else {
                    continue;
                };
                let dirs = std::iter::once(store_of(&r_root)).chain(
                    r_ts.iter()
                        .filter(|t| t.exists && t.linked_whole_to.is_none())
                        .map(|t| t.path.clone()),
                );
                for dir in dirs {
                    let p = dir.join(&name);
                    if entry_kind(&p) != EntryKind::Dir
                        || !p.join("SKILL.md").is_file()
                        || inp.copies.at(&p).is_some()
                    {
                        continue;
                    }
                    let Some(r) = real_path(&p) else { continue };
                    // 原件本身、移过去之后的新家（用已有那份时就是它）不是「别的项目里的同名」：删了就全断了
                    let is_home = same_dir(&p, &home)
                        || home_real
                            .as_ref()
                            .is_some_and(|h| h.starts_with(&r) || r.starts_with(h));
                    if r == real || is_home || !seen.insert(r.clone()) {
                        continue;
                    }
                    let tracked = tracked_or_unsure(inp.git, &p);
                    let same = same_content(&original, &p);
                    let fate = if hold_at.is_some_and(|b| !same_volume(&p, b)) {
                        // 外置盘上的那份放不进暂存、删了没有撤销：不能勾，不拦整次移动
                        SameNameFate::OtherDisk
                    } else if tracked {
                        SameNameFate::InGit
                    } else if !same {
                        SameNameFate::Different
                    } else {
                        SameNameFate::Same
                    };
                    let checked = fate != SameNameFate::OtherDisk
                        && match &req.cleanup {
                            None => fate == SameNameFate::Same,
                            Some(on) => on.iter().any(|c| same_dir(c, &p)),
                        };
                    if checked {
                        let affected = links_into(&r, &all, &home);
                        added.extend(affected.iter().map(|l| l.path.clone()));
                        let copies = inp.copies.of(&p);
                        added.extend(copies.iter().cloned());
                        cleanup.push(delete_plan(&p, affected, &home, None, copies, &all));
                        cleanup_facts.push(CleanupFact {
                            path: p.clone(),
                            content: crate::market::treehash::content_sha(&p).ok(),
                            tracked,
                        });
                        gone.push(p.clone());
                        let installed = crate::market::install::store_dir(inp.home, &k)
                            .is_some_and(|st| same_dir(&st.join(&name), &p));
                        if installed {
                            records.installs.push((k.clone(), None));
                        }
                    }
                    same_names.push(SameName {
                        label: domain_label(&r_ts[0].scope),
                        key: k.clone(),
                        modified: crate::skills::newest_modified(&p),
                        path: p,
                        fate,
                        checked,
                    });
                }
            }
        }
    }
    // 只改软链接：撤掉的软链接在「自动加到」规则里记排除（不让规则补回来）
    if !managed {
        for t in &from_ts {
            records
                .rule_excludes
                .push((normalize(&source.path), t.id.clone()));
        }
    }

    // 可用性：一律按 `availability_change` 算，含没显示的 agent
    let deleted = moving_plan.is_some().then_some(original.as_path());
    let change = availability_change(&all, &name, &gone, deleted, &added);
    let after = |t: &Target| {
        (reads_name(t, &name) && !change.lost.contains(&t.id)) || change.gained.contains(&t.id)
    };
    dest.nobody = !all
        .iter()
        .any(|t| domain_key(&t.scope) == dest.key && after(t));
    let mut agents: Vec<AgentReach> = Vec::new();
    for t in &all {
        let key = product_key(t);
        let i = match agents.iter().position(|a| a.key == key) {
            Some(i) => i,
            None => {
                agents.push(AgentReach {
                    key,
                    label: t.label.clone(),
                    before: Vec::new(),
                    after: Vec::new(),
                });
                agents.len() - 1
            }
        };
        let k = domain_key(&t.scope);
        if reads_name(t, &name) && !agents[i].before.contains(&k) {
            agents[i].before.push(k.clone());
        }
        if after(t) && !agents[i].after.contains(&k) {
            agents[i].after.push(k);
        }
    }
    agents.retain(|a| !a.before.is_empty() || !a.after.is_empty());

    let blocked = if dest.nobody {
        Some(crate::t!("skills.scope.nobody", place = dest.label))
    } else {
        spot_taken.map(|spot| sync::taken_reason(&spot, sync::TakenWhere::Here))
    };
    // 撤销时回看的订阅：会建 / 改指软链接（建不了时放副本）的那几处在哪些范围，指向的存放位置（原来的与移过去之后的）
    let new_links: Vec<&Path> = creates
        .iter()
        .map(|c| c.action.target_path.as_path())
        .chain(
            moving_plan
                .iter()
                .chain(&cleanup)
                .flat_map(|p| p.affected.iter().map(|a| a.path.as_path())),
        )
        .collect();
    let mut stores: Vec<PathBuf> = vec![normalize(&source.path)];
    if let Some(h) = new_home.as_deref().and_then(Path::parent) {
        if !stores.iter().any(|x| same_dir(x, h)) {
            stores.push(normalize(h));
        }
    }
    let watch = watch_of(&all, &new_links, &stores);
    let leaves_repo = (managed && tracked_or_unsure(inp.git, &original))
        .then(|| repo_root(&original))
        .flatten();
    let stays =
        !managed && (is_own(source, &req.from, &from_ts) || recorded(inp.subs, &req.from, source));
    let unlink_dests = unlinks
        .iter()
        .filter_map(|a| match entry_kind(&a.target_path) {
            EntryKind::Symlink(dest) => Some((a.target_path.clone(), dest)),
            _ => None,
        })
        .collect();
    Ok(ScopePlan {
        view: ScopeView {
            skill: name.clone(),
            from: req.from.clone(),
            from_label,
            original: original.clone(),
            managed,
            dest: Some(dest),
            same_names,
            leaves_repo,
            stays,
            lost: change.lost,
            gained: change.gained,
            agents,
            options,
            blocked,
        },
        skill: name,
        original,
        managed,
        unlinks,
        unlink_dests,
        replaced,
        existing: existing_at,
        moving: moving_plan,
        creates,
        excludes,
        cleanup,
        cleanup_facts,
        records,
        spots,
        watch,
        option_holds,
    })
}

/// 各范围里各列的文件夹与读的文件夹；有 `links` 里任一处落在其中的范围，对每个存放位置记一条
fn watch_of(all: &[Target], links: &[&Path], stores: &[PathBuf]) -> Vec<Watch> {
    let mut keys: Vec<String> = Vec::new();
    for t in all {
        let k = domain_key(&t.scope);
        if !keys.contains(&k) {
            keys.push(k);
        }
    }
    let mut out: Vec<Watch> = Vec::new();
    for key in keys {
        let d_ts: Vec<Target> = all
            .iter()
            .filter(|t| domain_key(&t.scope) == key)
            .cloned()
            .collect();
        let mut dirs: Vec<PathBuf> = d_ts.iter().map(|t| t.path.clone()).collect();
        for (dir, _) in read_dirs(&d_ts) {
            if !dirs.iter().any(|x| same_dir(x, &dir)) {
                dirs.push(dir);
            }
        }
        let touched = links.iter().any(|l| {
            l.parent()
                .is_some_and(|p| dirs.iter().any(|d| same_dir(d, p)))
        });
        if touched {
            out.extend(stores.iter().map(|store| Watch {
                key: key.clone(),
                store: store.clone(),
                dirs: dirs.clone(),
            }));
        }
    }
    out
}

/// 订阅记录里这个范围有没有这个存放位置（按写法或解析后比）
fn subscribed_to(subs: &Subscriptions, key: &str, store: &Path) -> bool {
    subs.get(key)
        .is_some_and(|set| set.iter().any(|p| same_dir(p, store)))
}

/// 这些文件夹里此刻还有没有指向存放位置的：整个文件夹就是指过去的软链接、里面指进它的软链接、或它的副本
fn still_points(dirs: &[PathBuf], store: &Path, copies: &[crate::copies::CopyRecord]) -> bool {
    let Some(store) = real_path(store) else {
        // 存放位置不在了：指向它的都是坏链，订阅留着也读不到东西
        return false;
    };
    let into = |p: &Path| real_path(p).is_some_and(|r| r.starts_with(&store));
    dirs.iter().any(|dir| {
        if matches!(entry_kind(dir), EntryKind::Symlink(_)) && into(dir) {
            return true;
        }
        let Ok(rd) = std::fs::read_dir(dir) else {
            return false;
        };
        rd.flatten()
            .any(|e| matches!(entry_kind(&e.path()), EntryKind::Symlink(_)) && into(&e.path()))
    }) || copies.iter().any(|c| {
        entry_kind(&c.path) == EntryKind::Dir
            && c.path
                .parent()
                .is_some_and(|p| dirs.iter().any(|d| same_dir(d, p)))
            && into(&c.source)
    })
}

/// 执行前：要回看的订阅里此刻还没订阅的那几条（读不到设置时一条不记，撤销时就什么都不去掉）
fn unsubscribed(watch: &[Watch], store: &Store) -> Vec<Watch> {
    let Ok(settings) = store.load_settings() else {
        return Vec::new();
    };
    watch
        .iter()
        .filter(|w| !subscribed_to(&settings.subscriptions, &w.key, &w.store))
        .cloned()
        .collect()
}

/// 撤销时：执行前没有、现在有、且那个范围里已再没有指向它的软链接 / 副本的订阅去掉。在设置锁里重读再写
fn drop_adopted(watch: &[Watch], store: &Store) -> io::Result<()> {
    let _guard = store.lock_settings();
    let mut settings = store.load_settings()?;
    let copies = store.load_copies()?;
    let mut changed = false;
    for w in watch {
        let Some(set) = settings.subscriptions.get_mut(&w.key) else {
            continue;
        };
        if !set.iter().any(|p| same_dir(p, &w.store)) || still_points(&w.dirs, &w.store, &copies) {
            continue;
        }
        set.retain(|p| !same_dir(p, &w.store));
        changed = true;
    }
    if changed {
        store.save_settings(&settings)?;
    }
    Ok(())
}

/// 执行替换得到的几步（撤销时逆序做）
#[derive(Debug, Clone, PartialEq, Eq)]
enum Step {
    Unlinked(sync::UnlinkUndo),
    /// 被替换的真实文件夹或文件暂存在 `held`
    Held {
        path: PathBuf,
        held: PathBuf,
    },
    /// 原件挪过去 / 用已有那份时删原件
    Moved(sync::DeleteUndo),
    /// 建的软链接（建不了时改放的副本，`copy`）
    Linked {
        path: PathBuf,
        to: PathBuf,
        copy: bool,
    },
    /// 往 exclude 里加的行
    Excluded {
        file: PathBuf,
        edit: ExcludeEdit,
    },
    /// 同名清单里删掉的一份
    Cleaned(sync::DeleteUndo),
    Records(RecordUndo),
    /// 执行前还没订阅、扫描可能因这次修改认领的（第一步，撤销时最后看）
    Subs(Vec<Watch>),
}

/// 记录真改了的（撤销按它改回）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct RecordUndo {
    excluded: Vec<(PathBuf, String, String)>,
    /// 改之前与改之后的安装记录
    installs: Vec<(InstallRecord, Option<InstallRecord>)>,
}

/// 一次修改生效范围的撤销记录（用过一次即弃）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeUndo {
    steps: Vec<Step>,
    hold_root: PathBuf,
}

impl ScopeUndo {
    /// 这次暂存的全部（撤销作废时 `sync::release_items` 收，DESIGN「撤销随提示条走」）：暂存处里被替换的、
    /// 挪进暂存的原件与同名清单里删的那份，与副本旁边暂存的那几份。挪到新位置的原件（改名挪过去、没复制的）是用户的，不在其中
    pub fn held_items(&self) -> Vec<PathBuf> {
        self.steps
            .iter()
            .flat_map(|s| match s {
                Step::Held { held, .. } => vec![held.clone()],
                Step::Moved(u) | Step::Cleaned(u) => u.held_items(),
                Step::Unlinked(u) => u.held_copies(),
                _ => Vec::new(),
            })
            .collect()
    }

    /// 撤销要用的、暂存在各副本旁边的那几份（`copies::sweep_held` 的 `keep`）
    pub fn held_copies(&self) -> Vec<PathBuf> {
        self.steps
            .iter()
            .flat_map(|s| match s {
                Step::Moved(u) | Step::Cleaned(u) => u.held_copies(),
                Step::Unlinked(u) => u.held_copies(),
                _ => Vec::new(),
            })
            .collect()
    }
}

/// 执行的结果：逐项报告；全做成了给撤销；中途失败时已做的逆序退回，都退成了 `rolled_back` 为 true（有没退成的为 false，
/// 报告里列出那几条、`unrestored` 列出它们的路径），报告里有失败那一步
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeOutcome {
    pub report: SyncReport,
    pub undo: Option<ScopeUndo>,
    pub rolled_back: bool,
    /// 退回时没退成的那几处（报告里也有，这里单列路径给界面数数、进「!」）；都退成了、没退回过为空
    pub unrestored: Vec<PathBuf>,
}

/// 可替换的几步（测试模拟跨卷、建不了软链接、中途失败；不碰系统废纸篓；问 git 隔开本机配置）
pub(crate) struct Ops<'a> {
    pub git: &'a dyn Fn(&Path) -> GitFacts,
    pub trash: &'a dyn Fn(&Path) -> io::Result<()>,
    pub link: &'a dyn Fn(&Path, &Path, LinkStyle) -> io::Result<()>,
    pub rename: &'a dyn Fn(&Path, &Path) -> io::Result<()>,
}

fn real_rename(from: &Path, to: &Path) -> io::Result<()> {
    std::fs::rename(from, to)
}

/// 闸门：计划时的事实此刻仍成立，否则一句原因、什么都不动。`git` 复核清单里勾上的那几份的跟踪状态
fn check(plan: &ScopePlan, git: &dyn Fn(&Path) -> GitFacts) -> Result<(), String> {
    if let Some(why) = &plan.view.blocked {
        return Err(why.clone());
    }
    let stale = || Err(crate::t!("skills.scope.stale"));
    let original_ok = if plan.managed {
        entry_kind(&plan.original) == EntryKind::Dir
    } else {
        real_path(&plan.original).is_some()
    };
    if !original_ok {
        return stale();
    }
    for a in &plan.unlinks {
        let ok = match plan.unlink_dests.get(&a.target_path) {
            Some(dest) => entry_kind(&a.target_path) == EntryKind::Symlink(dest.clone()),
            None => entry_kind(&a.target_path) == EntryKind::Dir,
        };
        if !ok {
            return stale();
        }
    }
    for o in &plan.replaced {
        if entry_kind(&o.path) != o.kind || real_path(&o.path) != o.real {
            return stale();
        }
    }
    let real = real_path(&plan.original);
    for spot in &plan.spots {
        let ok = match entry_kind(spot) {
            EntryKind::Missing => true,
            EntryKind::Symlink(_) if real.is_some() && real_path(spot) == real => true,
            _ => plan.replaced.iter().any(|o| o.path == *spot),
        };
        if !ok {
            return stale();
        }
    }
    for p in plan.moving.iter().chain(&plan.cleanup) {
        for (link, dest) in &p.link_dests {
            if entry_kind(link) != EntryKind::Symlink(dest.clone()) {
                return stale();
            }
        }
    }
    // 用已有那份：它仍是计划时那一项、仍和原件一样（原件计划后被改过就不能当相同的删掉）
    if let Some(e) = &plan.existing {
        if entry_kind(&e.path) != e.kind
            || real_path(&e.path) != e.real
            || !same_content(&plan.original, &e.path)
        {
            return stale();
        }
    }
    // 同名清单里删的不能是新家（改指过去的地方）或在它里外：删了指过去的就全断了
    let homes: Vec<&Path> = plan
        .moving
        .iter()
        .chain(&plan.cleanup)
        .filter_map(|p| p.relink_to.as_deref())
        .chain(plan.existing.iter().map(|e| e.path.as_path()))
        .collect();
    // 清单里勾上的：仍是计划时那份（内容指纹）、git 跟踪状态没变（计划时没跟踪、之后提交了的，删它的后果没说过）
    for p in &plan.cleanup {
        let Some(fact) = plan.cleanup_facts.iter().find(|f| f.path == p.path) else {
            return stale();
        };
        if entry_kind(&p.path) != EntryKind::Dir
            || fact.content.is_none()
            || crate::market::treehash::content_sha(&p.path).ok() != fact.content
            || tracked_or_unsure(git, &p.path) != fact.tracked
        {
            return stale();
        }
        let r = real_path(&p.path);
        let clash = homes.iter().any(|h| {
            same_dir(h, &p.path)
                || real_path(h)
                    .zip(r.as_ref())
                    .is_some_and(|(h, r)| h.starts_with(r) || r.starts_with(&h))
        });
        if clash {
            return stale();
        }
    }
    Ok(())
}

/// 执行前要先确认的：闸门（计划时的事实此刻仍成立）、要暂存的都放得进暂存处、要写 exclude 的仓库 git 目录在。
/// 不成立给一句原因、什么都不动。命令层在放掉上一次的撤销之前先调它，拒绝时上一次撤销照常可用；`execute` 也会再过一遍
pub fn precheck(
    plan: &ScopePlan,
    hold_root: &Path,
    git: &dyn Fn(&Path) -> GitFacts,
) -> Result<(), String> {
    check(plan, git)?;
    holdable(plan, hold_root)?;
    for (file, _) in &plan.excludes {
        let git_dir = file.parent().and_then(Path::parent);
        if !git_dir.is_some_and(Path::is_dir) {
            return Err(crate::t!("skills.scope.noGitDir"));
        }
    }
    Ok(())
}

/// 要挪进暂存处的（被替换的真实文件夹、用已有那份时的原件、跨卷挪过去后的原件、同名清单里删的）都和暂存处在同一个卷上。
/// 放不进暂存就没有撤销：这种情况不做（#481 的退路是直接进废纸篓，这里不用）
fn holdable(plan: &ScopePlan, hold_root: &Path) -> Result<(), String> {
    let need = to_hold(plan);
    if need.is_empty() {
        return Ok(());
    }
    if std::fs::create_dir_all(hold_root).is_err() {
        return Err(other_disk(plan, None));
    }
    if need.iter().any(|p| !same_volume(p, hold_root)) {
        return Err(other_disk(plan, Some(hold_root)));
    }
    Ok(())
}

/// 放不进暂存处时（先不支持）计划时与执行前的那一句：暂存处建不出来（`hold_root` 为 None）时说放不进暂存
/// （`cantHold`，不提外置磁盘）；原件本身和暂存处不在同一个卷上（外置盘）就点名它；否则（被替换的那份在别的卷上）
/// 泛说涉及外置磁盘上的文件夹
fn other_disk(plan: &ScopePlan, hold_root: Option<&Path>) -> String {
    match hold_root {
        None => crate::t!("skills.scope.cantHold"),
        Some(r) if !same_volume(&plan.original, r) => {
            crate::t!("skills.scope.otherDiskNamed", name = plan.skill)
        }
        Some(_) => crate::t!("skills.scope.otherDisk"),
    }
}

/// 计划时就看得出放不进暂存处的（外置盘上的原件跨卷挪过去、被替换的那份在别的卷上；先不支持），不等点了再拒绝：
/// - 目标列表里选了要暂存的不全在暂存处所在的卷上的，标 `off`（「在外置磁盘上，暂不支持」；暂存处建不出来时说放不进暂存）；
/// - 选着的目标放不进去时视图的 `blocked` 说原因，墨键灰着。
///
/// 整行哪儿都去不了另由扫描时的 [`mark_rows`] 判断（不等弹窗）。只读：暂存处还没建时看它最近的、在的上级文件夹
pub fn block_unholdable(plan: &mut ScopePlan, hold_root: &Path) {
    let root = hold_base(hold_root);
    let fits = |need: &[&Path]| {
        need.is_empty() || root.is_some_and(|r| need.iter().all(|p| same_volume(p, r)))
    };
    let short = match root {
        Some(_) => crate::t!("skills.scope.otherDiskShort"),
        None => crate::t!("skills.scope.cantHold"),
    };
    for o in plan.view.options.iter_mut() {
        // 几种可能（不知道那里的同名是不是同一份时两种）都放不进才标
        let off = plan
            .option_holds
            .iter()
            .filter(|(k, _)| *k == o.key)
            .flat_map(|(_, alts)| alts.iter())
            .all(|need| !fits(&need.iter().map(PathBuf::as_path).collect::<Vec<_>>()));
        let any = plan.option_holds.iter().any(|(k, _)| *k == o.key);
        o.off = (any && off).then(|| short.clone());
    }
    if plan.view.blocked.is_none() && !fits(&to_hold(plan)) {
        plan.view.blocked = Some(other_disk(plan, root));
    }
}

/// 一个文件（不跟随软链接）或文件夹（跟随）所在的设备号
#[cfg(unix)]
fn dev_of(path: &Path, follow: bool) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    let meta = if follow {
        std::fs::metadata(path)
    } else {
        std::fs::symlink_metadata(path)
    };
    meta.ok().map(|m| m.dev())
}

/// 扫描之后给每一行标整行禁用（`DomainRow.scope_off`）：生效范围格的 `修改` 禁用、悬停与按下说原因，右键那一项灰着，
/// 不开一个全灰的弹窗。只看几样便宜的事实（不跑 git、不算内容指纹，一行一次 lstat）：
/// - 这一行所在之外没有任何生效范围（还没有项目）：`noOtherScope`；
/// - 原件要挪（在 Sophia 能管的位置）而它和暂存处不在同一个卷上（外置盘），别的生效范围的根也没有一个和它同卷
///   （同一块外置盘上的项目之间照常能移）：`otherDiskNamed`。
///
/// 其余（被替换的那份在别的卷上等）留给弹窗里各去处的 `off`。`hidden` 是已安装没显示的 agent 的目标；
/// 暂存处建不出来、问不到卷时不标
pub fn mark_rows(ov: &mut Overview, hidden: &[Target], home: &Path, hold_root: &Path) {
    let mut keys: Vec<String> = ov.domains.iter().map(|d| d.key.clone()).collect();
    for t in hidden {
        let k = domain_key(&t.scope);
        if !keys.contains(&k) {
            keys.push(k);
        }
    }
    #[cfg(unix)]
    let hold_dev = hold_base(hold_root).and_then(|b| dev_of(b, true));
    #[cfg(not(unix))]
    let _ = hold_root;
    // 各生效范围的根在哪个设备上（一次扫描一个范围问一次）
    #[cfg(unix)]
    let mut root_devs: BTreeMap<String, Option<u64>> = BTreeMap::new();
    let sources = &ov.sources;
    for d in ov.domains.iter_mut() {
        let lone = !keys.iter().any(|k| *k != d.key);
        let from_ts: Vec<Target> = d
            .targets
            .iter()
            .chain(hidden.iter().filter(|t| domain_key(&t.scope) == d.key))
            .cloned()
            .collect();
        let from_root = scope_root(&d.key, home);
        for row in d.rows.iter_mut() {
            row.scope_off = None;
            if lone {
                row.scope_off = Some(crate::t!("skills.scope.noOtherScope"));
                continue;
            }
            #[cfg(unix)]
            {
                let Some(hold_dev) = hold_dev else { continue };
                let Some(path) = sources
                    .iter()
                    .find(|s| s.id == row.source_id)
                    .and_then(|s| s.skill_path(&row.skill))
                else {
                    continue;
                };
                let original = normalize(path);
                // 先比设备号：同一个卷上的（绝大多数）到此为止
                let Some(dev) = dev_of(&original, false) else {
                    continue;
                };
                if dev == hold_dev {
                    continue;
                }
                let Some(from_root) = &from_root else {
                    continue;
                };
                if !managed_at(&original, &from_ts, from_root) {
                    continue;
                }
                let elsewhere = keys.iter().filter(|k| **k != d.key).any(|k| {
                    *root_devs
                        .entry(k.clone())
                        .or_insert_with(|| scope_root(k, home).and_then(|r| dev_of(&r, true)))
                        == Some(dev)
                });
                if !elsewhere {
                    row.scope_off =
                        Some(crate::t!("skills.scope.otherDiskNamed", name = row.skill));
                }
            }
        }
    }
    #[cfg(not(unix))]
    let _ = (sources, home);
}

/// 要挪进暂存处的几份
fn to_hold(plan: &ScopePlan) -> Vec<&Path> {
    let mut need: Vec<&Path> = plan
        .replaced
        .iter()
        .filter(|o| matches!(o.kind, EntryKind::Dir | EntryKind::File) && o.copy_of.is_none())
        .map(|o| o.path.as_path())
        .collect();
    if let Some(m) = &plan.moving {
        let across = match &m.move_to {
            None => true,
            Some(to) => !existing_ancestor(to).is_some_and(|d| same_volume(&m.path, d)),
        };
        if across {
            need.push(&m.path);
        }
    }
    need.extend(plan.cleanup.iter().map(|p| p.path.as_path()));
    need
}

/// 执行服务端存着的计划：先过闸门（对不上返回一句原因），再逐步做；一步失败就把已做的逆序撤回。
/// `hold_root` 是暂存处（被替换的、删掉的原件挪进这里，撤销放回）；`git` 闸门复核用（命令层的 `keyhint::probe`）
pub fn execute(
    plan: &ScopePlan,
    store: &Store,
    hold_root: &Path,
    git: &dyn Fn(&Path) -> GitFacts,
) -> Result<ScopeOutcome, String> {
    execute_by(
        plan,
        store,
        hold_root,
        &Ops {
            git,
            trash: &sync::trash,
            link: &crate::fs::create_link,
            rename: &real_rename,
        },
    )
}

fn failed_entry(kind: ActionKind, path: &Path, from: &Path, why: String) -> ReportEntry {
    ReportEntry {
        action: PlannedAction {
            kind,
            item_name: path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            source_path: from.to_path_buf(),
            target_path: path.to_path_buf(),
            target: path.parent().map(Path::to_path_buf).unwrap_or_default(),
        },
        outcome: Outcome::Failed(why),
        fail_kind: None,
        detail: None,
    }
}

fn ok_entry(kind: ActionKind, path: &Path, from: &Path, outcome: Outcome) -> ReportEntry {
    ReportEntry {
        outcome,
        ..failed_entry(kind, path, from, String::new())
    }
}

fn has_failure(entries: &[ReportEntry]) -> bool {
    entries
        .iter()
        .any(|e| matches!(e.outcome, Outcome::Failed(_)))
}

pub(crate) fn execute_by(
    plan: &ScopePlan,
    store: &Store,
    hold_root: &Path,
    ops: &Ops,
) -> Result<ScopeOutcome, String> {
    precheck(plan, hold_root, ops.git)?;
    let mut steps: Vec<Step> = Vec::new();
    let mut entries: Vec<ReportEntry> = Vec::new();
    // 退回有没退成的（被改动过的不硬撤）：失败的那几条进报告，不报「已全部退回」
    let back = |steps: Vec<Step>, mut entries: Vec<ReportEntry>| -> Result<ScopeOutcome, String> {
        let undo = ScopeUndo {
            steps,
            hold_root: hold_root.to_path_buf(),
        };
        let report = undo_by(&undo, store, ops.trash);
        let missed: Vec<ReportEntry> = report
            .entries
            .into_iter()
            .filter(|e| matches!(e.outcome, Outcome::Failed(_)))
            .collect();
        let unrestored: Vec<PathBuf> = missed
            .iter()
            .map(|e| e.action.target_path.clone())
            .collect();
        let complete = unrestored.is_empty();
        entries.extend(missed);
        Ok(ScopeOutcome {
            report: SyncReport { entries },
            undo: None,
            rolled_back: complete,
            unrestored,
        })
    };
    // 挪原件、删同名清单里勾的时放不进暂存处不退回直接进废纸篓（那样没有撤销）：这一步当失败，已做的退回
    let refused = std::cell::Cell::new(false);
    let no_trash = |_: &Path| -> io::Result<()> {
        refused.set(true);
        Err(io::Error::from(io::ErrorKind::CrossesDevices))
    };
    // #481 那一步的结果：撤销记录（有就交给撤销 / 退回）与这一步成没成。做成了却没有撤销记录（原件没进暂存）也不算成
    let settle = |mut report: SyncReport,
                  undo: &Option<sync::DeleteUndo>,
                  entries: &mut Vec<ReportEntry>|
     -> bool {
        let mut failed = has_failure(&report.entries);
        if failed && refused.replace(false) {
            for e in report.entries.iter_mut() {
                if matches!(e.outcome, Outcome::Failed(_)) {
                    e.outcome = Outcome::Failed(crate::t!("skills.scope.cantHold"));
                }
            }
        }
        if !failed && undo.is_none() {
            failed = true;
            for e in report.entries.iter_mut() {
                if e.action.kind == ActionKind::DeleteSource {
                    e.outcome = Outcome::Failed(crate::t!("skills.scope.cantHold"));
                }
            }
        }
        entries.extend(report.entries);
        !failed
    };

    // 0. 记下执行前还没订阅的（撤销时回看）
    let fresh = unsubscribed(&plan.watch, store);
    if !fresh.is_empty() {
        steps.push(Step::Subs(fresh));
    }
    // 1. 原范围里的软链接与副本：删前重校验，没删成的那一批自己建回
    if !plan.unlinks.is_empty() {
        let (report, undo) = sync::unlink_holding(&plan.unlinks, Some(store));
        let failed = has_failure(&report.entries);
        entries.extend(report.entries);
        match undo {
            Some(u) if !failed => steps.push(Step::Unlinked(u)),
            _ => return back(steps, entries),
        }
    }
    // 2. 被替换的：软链接与副本照原样记下撤掉，真实文件夹、文件挪进暂存（#633：不直接删，撤销放回，作废时移到废纸篓）
    for o in &plan.replaced {
        if matches!(o.kind, EntryKind::Dir | EntryKind::File) && o.copy_of.is_none() {
            match sync::hold(&o.path, hold_root) {
                Ok(held) => {
                    entries.push(ok_entry(
                        ActionKind::Unlink,
                        &o.path,
                        &o.path,
                        Outcome::Removed,
                    ));
                    steps.push(Step::Held {
                        path: o.path.clone(),
                        held,
                    });
                }
                Err(e) => {
                    let why = sync::io_fail("hold-replaced", &o.path, &e)
                        .reason_or(|| crate::t!("skills.sync.moveFailed"));
                    entries.push(failed_entry(ActionKind::Unlink, &o.path, &o.path, why));
                    return back(steps, entries);
                }
            }
            continue;
        }
        // 不是副本的软链接（指向别处的、失效的、指向另一个同名 skill 的）：照计划时写着的目标核对后拿掉，原文记下给撤销。
        // 不经 `unlink_holding`：它要软链接仍指向记下的真实路径，而这条可能正指向上面刚挪进暂存的文件夹
        if let (EntryKind::Symlink(dest), None) = (&o.kind, &o.copy_of) {
            let (outcome, undo) = sync::unlink_as_is(&o.path, dest);
            let failed = matches!(outcome, Outcome::Failed(_));
            entries.push(ok_entry(ActionKind::Unlink, &o.path, dest, outcome));
            match undo {
                Some(u) if !failed => steps.push(Step::Unlinked(u)),
                _ => return back(steps, entries),
            }
            continue;
        }
        let action = PlannedAction {
            kind: ActionKind::Unlink,
            item_name: plan.skill.clone(),
            source_path: o
                .copy_of
                .clone()
                .or_else(|| o.real.clone())
                .unwrap_or_else(|| o.path.clone()),
            target_path: o.path.clone(),
            target: o.path.parent().map(Path::to_path_buf).unwrap_or_default(),
        };
        let (report, undo) = sync::unlink_holding(&[action], Some(store));
        let failed = has_failure(&report.entries);
        entries.extend(report.entries);
        match undo {
            Some(u) if !failed => steps.push(Step::Unlinked(u)),
            _ => return back(steps, entries),
        }
    }
    // 3. 挪原件（或用已有那份时删原件）、别处的软链接改指、副本记录跟着（#481）
    if let Some(p) = &plan.moving {
        let (report, undo) = sync::delete_source_holding_by(
            p,
            Some(hold_root),
            Some(store),
            true,
            &no_trash,
            ops.link,
            ops.rename,
        );
        let ok = settle(report, &undo, &mut entries);
        if let Some(u) = undo {
            steps.push(Step::Moved(u));
        }
        if !ok {
            return back(steps, entries);
        }
    }
    // 4. 目标里给这一行此刻有它的 agent 建软链接（建不了时照常改放副本）
    for c in &plan.creates {
        let mut report = sync::execute_with(
            std::slice::from_ref(&c.action),
            false,
            c.style,
            Some(store),
            ops.link,
        );
        let Some(entry) = report.entries.pop() else {
            continue;
        };
        let ok = entry.outcome == Outcome::Created;
        if ok {
            steps.push(Step::Linked {
                path: c.action.target_path.clone(),
                to: c.action.source_path.clone(),
                copy: entry.action.kind == ActionKind::PlaceCopy,
            });
        }
        entries.push(entry);
        if !ok {
            return back(steps, entries);
        }
    }
    // 5. 指向仓库外的软链接记进 exclude
    for (file, lines) in &plan.excludes {
        match append_exclude(file, lines) {
            Ok(Some(edit)) => steps.push(Step::Excluded {
                file: file.clone(),
                edit,
            }),
            Ok(None) => {}
            Err(e) => {
                let why = sync::io_fail("write-exclude", file, &e)
                    .reason_or(|| crate::t!("skills.scope.excludeFailed"));
                entries.push(failed_entry(ActionKind::Create, file, file, why));
                return back(steps, entries);
            }
        }
    }
    // 6. 清单里勾上的同名（项目 → 用户级）：进暂存、指向它们的软链接改指到新的用户级原件
    for p in &plan.cleanup {
        let (report, undo) = sync::delete_source_holding_by(
            p,
            Some(hold_root),
            Some(store),
            true,
            &no_trash,
            ops.link,
            ops.rename,
        );
        let ok = settle(report, &undo, &mut entries);
        if let Some(u) = undo {
            steps.push(Step::Cleaned(u));
        }
        if !ok {
            return back(steps, entries);
        }
    }
    // 7. 自动加到规则、安装记录
    match apply_records(&plan.records, &plan.skill, store) {
        Ok(r) => steps.push(Step::Records(r)),
        Err(e) => {
            let why = sync::io_fail("save-records", store.dir(), &e)
                .reason_or(|| crate::t!("skills.scope.recordsFailed"));
            entries.push(failed_entry(
                ActionKind::Create,
                store.dir(),
                store.dir(),
                why,
            ));
            return back(steps, entries);
        }
    }
    Ok(ScopeOutcome {
        report: SyncReport { entries },
        undo: Some(ScopeUndo {
            steps,
            hold_root: hold_root.to_path_buf(),
        }),
        rolled_back: false,
        unrestored: Vec::new(),
    })
}

/// 撤销一次修改生效范围：逆序放回（记录改回、同名清单里删的放回、exclude 里自己加的行删掉、建的软链接撤掉、
/// 原件挪回、被替换的放回、撤掉的软链接按原样建回），最后去掉扫描因这次修改认领、现在已没有软链接指过去的订阅。
/// 被改动过的不硬撤，逐条如实上报
pub fn undo(u: &ScopeUndo, store: &Store) -> ScopeUndone {
    if let Some((entry, kept)) = undo_blocked(u, store) {
        return ScopeUndone {
            report: SyncReport {
                entries: vec![entry],
            },
            kept,
        };
    }
    ScopeUndone {
        report: undo_steps(u, store, &sync::trash),
        kept: None,
    }
}

/// 撤销的结果：逐项报告；整次没撤、被替换的那份还暂存着时它在哪（提示条的「在访达中显示」，#633）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeUndone {
    pub report: SyncReport,
    pub kept: Option<PathBuf>,
}

pub(crate) fn undo_by(
    u: &ScopeUndo,
    store: &Store,
    trash: &dyn Fn(&Path) -> io::Result<()>,
) -> SyncReport {
    if let Some((entry, _)) = undo_blocked(u, store) {
        return SyncReport {
            entries: vec![entry],
        };
    }
    undo_steps(u, store, trash)
}

/// 逆序做撤销的每一步（预检已过）
fn undo_steps(u: &ScopeUndo, store: &Store, trash: &dyn Fn(&Path) -> io::Result<()>) -> SyncReport {
    let mut entries: Vec<ReportEntry> = Vec::new();
    for step in u.steps.iter().rev() {
        match step {
            Step::Records(r) => {
                if let Err(e) = revert_records(r, store) {
                    let why = sync::io_fail("revert-records", store.dir(), &e)
                        .reason_or(|| crate::t!("skills.scope.recordsFailed"));
                    entries.push(failed_entry(
                        ActionKind::Create,
                        store.dir(),
                        store.dir(),
                        why,
                    ));
                }
            }
            Step::Cleaned(d) | Step::Moved(d) => {
                entries.extend(sync::undo_delete_with(d, Some(store), trash).entries)
            }
            Step::Excluded { file, edit } => {
                let outcome = match remove_exclude(file, edit) {
                    Ok(()) => Outcome::Removed,
                    Err(e) => Outcome::Failed(
                        sync::io_fail("revert-exclude", file, &e)
                            .reason_or(|| crate::t!("skills.scope.excludeFailed")),
                    ),
                };
                entries.push(ok_entry(ActionKind::Unlink, file, file, outcome));
            }
            Step::Linked { path, to, copy } => {
                let outcome = if *copy {
                    match crate::copies::remove(path, Some(to), store) {
                        Ok(crate::copies::Removed::Held(_)) => Outcome::Removed,
                        Ok(crate::copies::Removed::Released) => {
                            Outcome::Failed(crate::t!("skills.sync.changedSince"))
                        }
                        Err(_) => Outcome::Failed(crate::t!("skills.sync.linkChanged")),
                    }
                } else if !matches!(entry_kind(path), EntryKind::Symlink(_)) || !same_real(path, to)
                {
                    Outcome::Failed(crate::t!("skills.sync.linkChanged"))
                } else {
                    match remove_link(path) {
                        Ok(()) => Outcome::Removed,
                        Err(e) => Outcome::Failed(
                            sync::io_fail("remove-link", path, &e)
                                .reason_or(|| crate::t!("skills.sync.linkChanged")),
                        ),
                    }
                };
                entries.push(ok_entry(ActionKind::Unlink, path, to, outcome));
            }
            Step::Held { path, held } => {
                let outcome = if entry_kind(path) != EntryKind::Missing {
                    Outcome::Failed(crate::t!("skills.sync.origOccupied"))
                } else if !matches!(entry_kind(held), EntryKind::Dir | EntryKind::File) {
                    Outcome::Failed(crate::t!("skills.sync.heldGone"))
                } else {
                    match std::fs::rename(held, path) {
                        Ok(()) => {
                            if let Some(slot) = held.parent() {
                                sync::drop_slot(slot);
                            }
                            Outcome::Created
                        }
                        Err(e) => Outcome::Failed(
                            sync::io_fail("put-back", path, &e)
                                .reason_or(|| crate::t!("skills.sync.putBackFailed")),
                        ),
                    }
                };
                entries.push(ok_entry(ActionKind::Create, path, held, outcome));
            }
            Step::Unlinked(x) => entries.extend(sync::undo_unlinks(x, Some(store)).entries),
            Step::Subs(w) => {
                if let Err(e) = drop_adopted(w, store) {
                    let why = sync::io_fail("drop-adopted", store.dir(), &e)
                        .reason_or(|| crate::t!("skills.scope.recordsFailed"));
                    entries.push(failed_entry(
                        ActionKind::Create,
                        store.dir(),
                        store.dir(),
                        why,
                    ));
                }
            }
        }
    }
    SyncReport { entries }
}

/// 撤销开始前的整次预检（#553）：挪原件、同名清单里删的那几步，原件有一份放不回原处（挪去的那份又被用上、
/// 原处被占、要放回的不在了），就整次不撤、什么都不动，回一条说原因。逐步撤到一半再被拒，前面已拿掉目标里的软链接，
/// 后面又把原范围的软链接建回成指向不存在原件的断链。被替换的那份（#633）同样：原处又被别的东西占了就整次不撤，
/// 连同它暂存在哪一并返回（它照旧暂存着，撤销作废时移到废纸篓）
fn undo_blocked(u: &ScopeUndo, store: &Store) -> Option<(ReportEntry, Option<PathBuf>)> {
    // 逆序撤销时排在第 i 步前面（记录里在它后面）的几步会拿掉或指回的几处
    let freed_after = |i: usize| -> Vec<PathBuf> {
        u.steps[i + 1..]
            .iter()
            .flat_map(|s| match s {
                Step::Linked { path, to, copy } => {
                    let removable = *copy
                        || (matches!(entry_kind(path), EntryKind::Symlink(_))
                            && same_real(path, to));
                    if removable {
                        vec![path.clone()]
                    } else {
                        Vec::new()
                    }
                }
                Step::Moved(x) | Step::Cleaned(x) => x.freed(),
                _ => Vec::new(),
            })
            .collect()
    };
    for (i, step) in u.steps.iter().enumerate() {
        match step {
            Step::Held { path, held } => {
                // 排在它前面撤的几步会空出来的：拿掉的软链接、挪回原处的原件原来落在的地方（落点）
                let moved_out = u.steps[i + 1..].iter().filter_map(|s| match s {
                    Step::Moved(x) | Step::Cleaned(x) => x.moved_to().map(Path::to_path_buf),
                    _ => None,
                });
                let freed: Vec<PathBuf> = freed_after(i).into_iter().chain(moved_out).collect();
                let occupied = entry_kind(path) != EntryKind::Missing
                    && !freed.iter().any(|f| same_entry(f, path));
                if occupied {
                    let why = crate::t!("skills.scope.undoReplacedOccupied");
                    return Some((
                        failed_entry(ActionKind::Create, path, held, why),
                        Some(held.clone()),
                    ));
                }
            }
            Step::Moved(d) | Step::Cleaned(d) => {
                let why = match sync::undo_delete_blocker(d, Some(store), &freed_after(i)) {
                    None => continue,
                    Some(sync::UndoBlock::InUse) => crate::t!("skills.scope.undoInUse"),
                    Some(sync::UndoBlock::Occupied) => crate::t!("skills.scope.undoOccupied"),
                    Some(sync::UndoBlock::Gone) => crate::t!("skills.scope.undoGone"),
                };
                return Some((
                    failed_entry(ActionKind::Create, d.body(), d.body(), why),
                    None,
                ));
            }
            _ => {}
        }
    }
    None
}

/// 往 exclude 里加了什么（撤销只删这些）
#[derive(Debug, Clone, PartialEq, Eq)]
struct ExcludeEdit {
    lines: Vec<String>,
    /// 文件是这次新建的
    created: bool,
    /// 原文件末尾没有换行，先补了一个
    sep: bool,
}

/// exclude 文件交给 atomicfile 之前：所在的 `info` 文件夹解析成真实路径（仓库在软链接路径下时 atomicfile 拒绝软链接父目录）。
/// `create` 时 `info` 不在就建——只在 git 目录本身在时建，不替人造出一个 git 目录。`info` 不在、也不建时为 None
fn resolve_exclude(file: &Path, create: bool) -> io::Result<Option<PathBuf>> {
    let (Some(info), Some(name)) = (file.parent(), file.file_name()) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "bad exclude path",
        ));
    };
    if !info.is_dir() {
        if !create {
            return Ok(None);
        }
        if !info.parent().is_some_and(Path::is_dir) {
            return Err(io::Error::new(io::ErrorKind::NotFound, "git dir missing"));
        }
        std::fs::create_dir(info)?;
    }
    Ok(real_path(info).map(|dir| dir.join(name)))
}

/// 一行去掉行尾换行（`\n`、`\r\n`）
fn bare_line(line: &[u8]) -> &[u8] {
    let line = line.strip_suffix(b"\n").unwrap_or(line);
    line.strip_suffix(b"\r").unwrap_or(line)
}

fn read_exclude(file: &Path) -> io::Result<crate::atomicfile::FileState> {
    crate::atomicfile::read_state(file).map_err(|e| match e {
        crate::atomicfile::ReadError::Io(e) => e,
        other => io::Error::other(other.to_string()),
    })
}

/// 往 exclude 末尾加还没有的行（文件、`info` 文件夹不在就建）；跟随原文件的换行。按字节处理：原有的字节一个不改。
/// 什么都没加时为 None
fn append_exclude(file: &Path, lines: &[String]) -> io::Result<Option<ExcludeEdit>> {
    use crate::atomicfile::{self, FileState};
    let Some(file) = resolve_exclude(file, true)? else {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "exclude dir missing",
        ));
    };
    let state = read_exclude(&file)?;
    let old: &[u8] = match &state {
        FileState::Missing => &[],
        FileState::Present(snap) => &snap.bytes,
    };
    let have: BTreeSet<&[u8]> = old
        .split(|b| *b == b'\n')
        .map(<[u8]>::trim_ascii_end)
        .collect();
    let mut add: Vec<String> = Vec::new();
    for l in lines {
        if !have.contains(l.as_bytes()) && !add.contains(l) {
            add.push(l.clone());
        }
    }
    if add.is_empty() {
        return Ok(None);
    }
    let eol: &[u8] = if old.windows(2).any(|w| w == b"\r\n") {
        b"\r\n"
    } else {
        b"\n"
    };
    let mut out = old.to_vec();
    let sep = !out.is_empty() && !out.ends_with(b"\n");
    if sep {
        out.extend_from_slice(eol);
    }
    for l in &add {
        out.extend_from_slice(l.as_bytes());
        out.extend_from_slice(eol);
    }
    atomicfile::atomic_write(&file, &out, &state)?;
    Ok(Some(ExcludeEdit {
        lines: add,
        created: state == FileState::Missing,
        sep,
    }))
}

/// 撤销时只删自己加的行（每行删最后出现的那一处），其余字节原样；加时补过的换行在它们仍在末尾时一并去掉；
/// 文件是这次新建的、删完空了就删掉文件
fn remove_exclude(file: &Path, edit: &ExcludeEdit) -> io::Result<()> {
    use crate::atomicfile::{self, FileState};
    let Some(file) = resolve_exclude(file, false)? else {
        return Ok(());
    };
    let state = read_exclude(&file)?;
    let FileState::Present(snap) = &state else {
        return Ok(());
    };
    let bytes: &[u8] = &snap.bytes;
    let mut kept: Vec<&[u8]> = bytes.split_inclusive(|b| *b == b'\n').collect();
    let total = kept.len();
    let mut at_end = true;
    for l in edit.lines.iter().rev() {
        if let Some(i) = kept.iter().rposition(|k| bare_line(k) == l.as_bytes()) {
            at_end &= i + 1 == kept.len();
            kept.remove(i);
        }
    }
    let mut out: Vec<u8> = kept.concat();
    if out == bytes {
        return Ok(());
    }
    // 自己加的行原本就在末尾（之后没人再往后写）：补的那个换行也拿掉，回到原样
    if edit.sep && at_end && kept.len() + edit.lines.len() == total {
        if out.ends_with(b"\r\n") {
            out.truncate(out.len() - 2);
        } else if out.ends_with(b"\n") {
            out.pop();
        }
    }
    if out.is_empty() && edit.created {
        return std::fs::remove_file(&file);
    }
    atomicfile::atomic_write(&file, &out, &state)
}

/// 在设置锁里改规则排除，再改安装记录；只记真改了的。安装记录写不进去就把设置改回
fn apply_records(rec: &Records, name: &str, store: &Store) -> io::Result<RecordUndo> {
    let mut undo = RecordUndo::default();
    if rec.rule_excludes.is_empty() && rec.installs.is_empty() {
        return Ok(undo);
    }
    if !rec.rule_excludes.is_empty() {
        let _guard = store.lock_settings();
        let mut settings = store.load_settings()?;
        for (source, target) in &rec.rule_excludes {
            let id = source.to_string_lossy();
            if covering(&settings.auto_links, &id, target, name).is_some() {
                crate::skills::exclude(&mut settings.auto_links, source, target, name);
                undo.excluded
                    .push((source.clone(), target.clone(), name.to_string()));
            }
        }
        if !undo.excluded.is_empty() {
            store.save_settings(&settings)?;
        }
    }
    if !rec.installs.is_empty() {
        let done = (|| -> io::Result<()> {
            let mut records = store.load_installs()?;
            for (location, to) in &rec.installs {
                let Some(old) = crate::market::installs::remove(&mut records, location, name)
                else {
                    continue;
                };
                let new = to.as_ref().map(|to| InstallRecord {
                    location: to.clone(),
                    ..old.clone()
                });
                if let Some(new) = &new {
                    crate::market::installs::upsert(&mut records, new.clone());
                }
                undo.installs.push((old, new));
            }
            if !undo.installs.is_empty() {
                store.save_installs(&records)?;
            }
            Ok(())
        })();
        if let Err(e) = done {
            undo.installs.clear();
            let _ = revert_records(&undo, store);
            return Err(e);
        }
    }
    Ok(undo)
}

fn revert_records(undo: &RecordUndo, store: &Store) -> io::Result<()> {
    if !undo.excluded.is_empty() {
        let _guard = store.lock_settings();
        let mut settings = store.load_settings()?;
        for (source, target, skill) in &undo.excluded {
            crate::skills::include(&mut settings.auto_links, source, target, skill);
        }
        store.save_settings(&settings)?;
    }
    if !undo.installs.is_empty() {
        let mut records = store.load_installs()?;
        for (old, new) in &undo.installs {
            if let Some(new) = new {
                crate::market::installs::remove(&mut records, &new.location, &new.name);
            }
            crate::market::installs::upsert(&mut records, old.clone());
        }
        store.save_installs(&records)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
