//! 共享类型。serde 统一 camelCase，前端 `src/types.ts` 与之对应。
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionKind {
    /// 目标不存在，将建链
    Create,
    /// 目标里指向某本体位置之下、但本体已不存在的软链
    BrokenLink,
    /// 删除一条指向 `source_path` 的软链
    Unlink,
    /// 把一个 skill 本体目录移入废纸篓
    DeleteSource,
    /// 目标不存在，放一份原件的副本并记进副本记录（`copies`），不建链。不出计划：只在建链建不了
    /// （`FailKind::LinkUnsupported`）时由 `sync::execute` 把 Create 改成它，报告里据此认出是副本
    PlaceCopy,
    /// 记录在案、没被改过的副本，原件变了：用原件重新复制一份换上，旧的进暂存
    UpdateCopy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedAction {
    pub kind: ActionKind,
    pub item_name: String,
    /// 链接应指向的绝对路径
    pub source_path: PathBuf,
    /// 目标目录下的链接路径
    pub target_path: PathBuf,
    /// 所属目标目录
    pub target: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "status", content = "reason")]
pub enum Outcome {
    Created,
    Skipped,
    Removed,
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportEntry {
    pub action: PlannedAction,
    pub outcome: Outcome,
    /// 失败的机器可读类别，前端按它分支，不去认原因句的文字。只有建链 / 删链的失败会填
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fail_kind: Option<FailKind>,
    /// 失败的技术原文（系统的错误原句，已去隐私；spec S18）：原因句给人看，原文进详情与日志
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// 失败是哪一类（给前端判断用；原因句照旧是给人看的）。按 io 错误分：这几类是外部原因，只计数；
/// 分不进去的算 Sophia 自身没料到的（spec S18）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FailKind {
    /// 目标目录无法写入：权限不够或只读文件系统
    NoWrite,
    /// 磁盘满了
    DiskFull,
    /// 要动的东西已经不在了（目标目录、要删的链）
    Missing,
    /// 这里建不了链接（文件系统不支持、Windows 建不了 junction；只认建链这一步，`sync::link_fail_kind_of`）。
    /// 给了副本记录处时自动改放副本，结果与正常加上相同，不会出现在报告里；外部原因，只计数
    LinkUnsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub entries: Vec<ReportEntry>,
}

/// 新建软链的写法。Windows 忽略此项，一律 junction + 绝对路径
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkStyle {
    Absolute,
    Relative,
}

/// 一个 harness 的目录约定。路径已按当前机器解析
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Harness {
    pub id: String,
    pub display_name: String,
    /// 品牌 id（GLOSSARY「品牌」）：设置里一个品牌一个勾；同一品牌共用一个写入位置的产品合成一列
    #[serde(default)]
    pub brand: String,
    /// 品牌名（`Claude`）：一个品牌在一页里只有一列时，列头写它
    #[serde(default)]
    pub brand_name: String,
    /// 相对项目根，如 ".claude/skills"：项目里它自己的文件夹，补链接落在这里
    pub project_dir: Option<String>,
    /// 用户级它自己的文件夹，补链接落在这里
    pub global_dir: Option<PathBuf>,
    /// 用户级读 skill 的全部文件夹（含 `global_dir`），按它自己的先后（同名时谁优先）；
    /// 「几个候选取第一个存在的」已按当前机器选好（Kimi Code 的通用组，#487）
    #[serde(default)]
    pub reads: Vec<PathBuf>,
    /// 项目里读的全部文件夹（相对项目根，含 `project_dir`），按它自己的先后（#487）
    #[serde(default)]
    pub project_reads: Vec<String>,
    /// 项目级直接读 .agents/skills（`project_reads` 里有它）
    pub universal: bool,
}

/// 本体位置的来源类别
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SourceKind {
    /// 通用仓库 `~/.agents/skills`
    Universal,
    /// 某 harness 的全局 skill 目录
    HarnessGlobal { harness_id: String },
    /// 某项目的 skill 仓库
    ProjectStore { project: PathBuf },
    /// 用户手工添加
    Manual,
    /// harness 目录里指向"任何已知本体位置之外"的软链合成出来的位置
    External,
}

/// 一个 skill 的本体：名字与它真实所在的路径
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    /// 本体真实路径；常规位置就是 `本体位置/name`
    pub path: PathBuf,
    /// `SKILL.md` frontmatter 里的 `description`，只读；读不到为 None（序列化时省略，
    /// 前端按缺省处理），行内展开详情用
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// 一处本体位置：真实存放 skill 目录的地方
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// `normalize(path)` 的字符串
    pub id: String,
    pub path: PathBuf,
    pub kind: SourceKind,
    pub label: String,
    /// 按名排序
    pub skills: Vec<Skill>,
}

impl Source {
    /// 该 skill 在本位置里的本体路径；不在这里则 None
    pub fn skill_path(&self, name: &str) -> Option<&Path> {
        self.skills
            .iter()
            .find(|s| s.name == name)
            .map(|s| s.path.as_path())
    }
}

/// 目标目录所属的域
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TargetScope {
    Global {
        harness_id: String,
    },
    Project {
        project: PathBuf,
        harness_id: String,
    },
}

/// 一个可写入软链的目标目录
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    /// Global → `<harness_id>`；Project → `project:<normalized path>::<harness_id>`
    pub id: String,
    pub label: String,
    pub path: PathBuf,
    pub scope: TargetScope,
    /// 目录是否已存在（`is_dir()`，跟随软链）。false 的目标只在引入弹层可选，建链时就地创建
    pub exists: bool,
    /// 目标目录本身是软链且 real_path 等于某本体位置时，为该 Source 的 id
    pub linked_whole_to: Option<String>,
    /// 同一品牌几个产品共用这一处、合成一列时，读它的各产品（harness id，表的先后）；只有一个产品读时为空
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub readers: Vec<String>,
    /// 项目里几个产品读同一个文件夹、用户级各读各的（Trae 与 Trae CN 的 `.trae/skills`，#494）：`全部` 下这一格画进这几个
    /// 产品（装了的）用户级的那几列，几格指同一处、一起变；别的为空，画在自己那一列
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub user_columns: Vec<String>,
    /// 这一列的 agent 读 skill 的全部文件夹（含 `path` 自己），按它自己的先后（#487：Cursor 还读
    /// `~/.agents/skills`、`~/.claude/skills`…）。为空＝只读 `path`。列头提示框列出它们；格子按
    /// 「任一文件夹里有就是有」判断，见 `skills::cell_facts`
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reads: Vec<PathBuf>,
}

/// (本体位置, skill, 目标) 交叉点的状态
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CellState {
    /// 目标目录就是本体位置本身，内容天然到位，不是链接
    Own,
    Linked,
    Missing,
    /// 链接目标不存在
    Broken,
    /// 链接指向别处（或这里是 Sophia 为别的原件放的副本）
    Foreign,
    /// 目标处已有真实文件或目录
    Duplicate,
    /// 目标整个目录链接到别的本体位置，逐项都无法写入
    WholeLinked,
    /// 目标目录存在但无法写入。**扫描不产出这个状态**：判定它要实际试写一次，
    /// 每轮扫描都试写代价太大。只在上层真的写失败之后由上层构造
    ReadOnly,
    /// Sophia 放的、记录在案的这份原件的副本（`copies`）。对用户它和 `Linked` 一样：
    /// 界面上不出现「副本」，前端按已链画（spec #194 修订 2026-10-06）
    Copied,
    /// 这一列自己的文件夹里没有，它读的另一个文件夹（`Cell.via`）里有指向这份原件的链接或副本
    /// （OpenCode 经 `~/.claude/skills` 里 Claude Code 的链接读到，#487）：对用户是「有」，但链接不是这一列的，
    /// 在这里拿不掉，也不再补一条
    LinkedVia,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    pub source_id: String,
    pub skill: String,
    pub target_id: String,
    /// 目标目录下该 skill 的路径
    pub path: PathBuf,
    pub state: CellState,
    /// 这一格上的软链解析后落在哪（`real_path` 的结果）。只有 Linked / Foreign / Copied 有值，
    /// 其余状态是 None——Broken 的链接解析不到，本来也没有落点。副本格（Copied，以及别的原件的
    /// 副本占着的 Foreign）给的是副本记录里那份原件的真实路径，与软链一样说得出「对应哪份原件」。
    /// Foreign 的提示条要靠它说出「指向哪个本体」，不带出来就只能写成含糊的「指向别处」
    pub points_to: Option<PathBuf>,
    /// 这个 agent 经它读的另一个文件夹（不是这一列自己的）读到这一行的情形（#487），那个文件夹：
    /// - Own：原件就在那里，它直接读（Cursor 读 `~/.claude/skills`）
    /// - LinkedVia：那里有指向这份原件的链接
    /// - Linked / Copied：这一列自己的链接是重复的，它从那里也读得到这份原件
    /// - Foreign / Duplicate：挡住它的同名的在那里
    ///
    /// 其余为 None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<PathBuf>,
    /// 移除这一格的链接（Linked / Copied 是这一列自己的那条，LinkedVia 是 `via` 里那条）之后，本域里**别的列**中
    /// 会因此再也读不到这个 skill 的（目标 id，本域列的先后；`skills::availability_change`，#487）。还能从别的文件夹
    /// 读到的不算。非空时界面先确认再移除；其余状态为空
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unlink_loses: Vec<String>,
    /// 原件格（Own）：删原件会让别的列（含没显示的 agent）再也读不到它，点了要先确认（#481）。悬停的动词据此带不带 `…`；
    /// 点下去以体检（`skills::plan_delete_cell`）为准。其余状态为 false
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub delete_asks: bool,
}

/// 域页表格的一行：一个 (本体位置, skill) 在本域各目标上的状态
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainRow {
    pub source_id: String,
    pub skill: String,
    /// 该行的本体位置属于本域
    pub own: bool,
    pub cells: Vec<Cell>,
    /// 修改生效范围整行禁用的原因（#498，`skill_scope::mark_rows` 扫描后标）：生效范围格的 `修改` 禁用、悬停与按下即说，
    /// 右键那一项灰着。None：能改（各去处去不去得了在弹窗里说）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope_off: Option<String>,
}

/// 前端选中的一格：本体位置 id + skill + 目标 id。目标决定域；格不必已出现在表里（引入弹层用）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellRef {
    pub source_id: String,
    pub skill: String,
    pub target_id: String,
}

/// 一个域（全局或某项目）的整页数据
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainPage {
    /// `"global"` 或 `"project:<normalized path>"`
    pub key: String,
    pub label: String,
    /// 本域全部目标，即表格的列；目录尚不存在的也在其中（列头标「将新建目录」）
    pub targets: Vec<Target>,
    pub rows: Vec<DomainRow>,
    pub broken: Vec<PlannedAction>,
    /// agent 自己目录里的同名 skill（issue #153），见 `AgentCopy`
    #[serde(default)]
    pub agent_copies: Vec<AgentCopy>,
    /// 本域里已安装、没显示的 agent 的目标（#487 拍板 A）：不成列；点 ● 删掉了它们文件夹里的链接时，
    /// 界面按它们的列 id 给它们的「自动加到」记排除（撤销时放回）
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_targets: Vec<Target>,
}

/// agent 自己目录里的一份同名 skill（issue #153）：某一格因「那里已有同名的」被挡住（`Duplicate`），
/// 占着的是一个真实文件夹，又不是本域任何一行的原件——表格里没有它那一行，同名行抽屉的差异表要单列它。
/// 只读事实
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCopy {
    pub skill: String,
    /// 它所在的目标（agent 目录）
    pub target_id: String,
    /// 目标目录下的 `<skill>`
    pub path: PathBuf,
}

/// 一条自动同步规则：本体位置下的全部 skill（各目标的排除名单除外）持续补齐到这些目标。
/// 读入经 `AutoLinkFile` 迁移旧的整条 `excluded`；写出只有新结构
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "AutoLinkFile")]
pub struct AutoLink {
    /// `normalize` 后的本体位置路径
    pub source: PathBuf,
    /// 目标 id（同一域内）
    pub targets: Vec<String>,
    /// 按目标 id 记的排除名单：在这个目标上手动清除过、不再自动链接的 skill。
    /// 按目标而不是按位置记：手动清除是对一格（本体位置, skill, 目标）做的，规则的 `targets`、
    /// `target_baselines` 也都按目标 id 记，目标 id 本身带位置（`project:<path>::<harness>`），
    /// 同一键不必再从 id 里拆位置；于是在一个位置清除只影响那一格的自动链接，其他位置、
    /// 同位置的其他 agent 照常补。键可以不在 `targets` 里：规则还没有这个目标时先记下的排除，
    /// 等目标加进来仍然有效。空集合不留键
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub target_excluded: BTreeMap<String, BTreeSet<String>>,
    /// 建规则那一刻本体位置里已有的 skill：规则只管之后新出现的，这些不补建。
    /// `None` 只出现在升级前持久化的旧规则上——展开时整条跳过，
    /// 首次扫描由 `skills::migrate_baselines` 取当时的全部名字补上
    #[serde(default)]
    pub baseline: Option<BTreeSet<String>>,
    /// 规则已生效之后才加进来的目标：各自在加进来那一刻拍的 baseline，优先于 `baseline`。
    /// 同一来源的规则跨位置共用一条（目标 id 本身带位置），在第二个位置打开开关、或给已开着的
    /// 规则加一个 agent，都只管从这一刻起新出现的；若沿用整条规则的 `baseline`，建规则之后
    /// 出现过的 skill 会被当成「新的」补建到新目标上。旧文件没有这个字段，读成空
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub target_baselines: BTreeMap<String, BTreeSet<String>>,
    /// 最近一次真正建上了链的自动执行，按位置（域 key，`global` / `project:<路径>`）记：
    /// 规则跨位置共用一条，来源管理页按位置看——在某个项目里加上的不该算到全局那一行上。
    /// 一格没建上的执行不记、不覆盖上一次（见 `skills::record_auto_runs`）。旧文件没有这个字段，读成空
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub last_auto: BTreeMap<String, AutoRun>,
    /// 用户在存放位置页关掉了「自动同步」的位置（域 key）：之后的默认值（订阅了就开，#638）与升级都不再
    /// 替它打开。规则跨位置共用一条，所以按位置记；只剩这份记录的规则也要留着（`remove_auto_link_targets`）。
    /// 旧文件没有这个字段，读成空——分不出从前关掉的与没设过的，一律当没设过
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub off: BTreeSet<String>,
}

/// 一次自动执行的结果：什么时候（毫秒时间戳）、加上了几格
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoRun {
    pub at: u64,
    pub added: usize,
}

impl AutoLink {
    /// 这个 skill 在这个目标上是否被手动排除
    pub fn is_excluded(&self, target_id: &str, skill: &str) -> bool {
        self.target_excluded
            .get(target_id)
            .is_some_and(|s| s.contains(skill))
    }
}

/// `AutoLink` 在 settings.json 里的样子，只用于读：多认一个旧字段 `excluded`
/// （升级前整个来源共用一份排除名单）。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutoLinkFile {
    source: PathBuf,
    targets: Vec<String>,
    #[serde(default)]
    excluded: BTreeSet<String>,
    #[serde(default)]
    target_excluded: BTreeMap<String, BTreeSet<String>>,
    #[serde(default)]
    baseline: Option<BTreeSet<String>>,
    #[serde(default)]
    target_baselines: BTreeMap<String, BTreeSet<String>>,
    #[serde(default)]
    last_auto: BTreeMap<String, AutoRun>,
    #[serde(default)]
    off: BTreeSet<String>,
}

/// 旧的整条 `excluded` 按「对当时的所有目标都生效」拆进各目标的名单，老规则的行为不变。
/// 当时没有目标的规则（只剩排除名单）没有可落的目标，这部分丢掉：之后加目标时
/// `upsert_auto_link` 会拍 baseline，来源里还在的 skill 照样不补
impl From<AutoLinkFile> for AutoLink {
    fn from(f: AutoLinkFile) -> Self {
        let mut target_excluded = f.target_excluded;
        if !f.excluded.is_empty() {
            for t in &f.targets {
                target_excluded
                    .entry(t.clone())
                    .or_default()
                    .extend(f.excluded.iter().cloned());
            }
        }
        target_excluded.retain(|_, s| !s.is_empty());
        AutoLink {
            source: f.source,
            targets: f.targets,
            target_excluded,
            baseline: f.baseline,
            target_baselines: f.target_baselines,
            last_auto: f.last_auto,
            off: f.off,
        }
    }
}

/// 一条指向某本体的链接，以及改指时该怎么写。
/// style 在体检阶段就按 `skills::link_style` 算好：`sync::delete_source` 手里只有路径、
/// 拿不到 `Target`，事后补算不出来——算不出来就只能一律写绝对，项目内跟着 git 走的
/// 相对链接会被悄悄改成不可移植的绝对路径
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AffectedLink {
    pub path: PathBuf,
    pub style: LinkStyle,
}

/// 删一个 skill 本体之前的全部事实，够 UI 渲染确认弹窗做决定。
/// 由 `skills::plan_delete_source` 产出，交给 `sync::delete_source` 执行
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteSourcePlan {
    /// 要删的本体目录
    pub path: PathBuf,
    /// 目录里的条目总数（递归，不含目录自身）
    pub entries: usize,
    /// 目录里普通文件的字节数之和（软链不跟随）
    pub bytes: u64,
    /// 各目标目录里指向它（或它内部）的软链，连同改指时要写的形式
    pub affected: Vec<AffectedLink>,
    /// 所在 git 仓库的根；None 表示不在仓库里。只留这份（`ask` 为 None）时非 None 就不代删（`needs_confirm`）；
    /// 点原件格不看它：用户明确点了删这一份（DESIGN「删除原件」）
    pub in_git: Option<PathBuf>,
    /// 别处同名的另一个本体；删完把 `affected` 改指到它。None 表示没有别处可指
    pub relink_to: Option<PathBuf>,
    /// 原件所在目录就是某个 agent 的 skill 目录（这一行是原件格的列）且有 `relink_to` 时：删完在原处
    /// 补一条指向 `relink_to` 的链接（建不了链接时按现有规则放副本），这个 agent 改用留下的那份（issue #422）。
    /// `path` 就是原件的位置，`style` 按那个目标算。旧数据没有，按 None
    #[serde(default)]
    pub adopt: Option<AffectedLink>,
    /// Sophia 为它放的、记录在案的副本（`copies`）：默认随原件一起删（有 `relink_to` 时改成那一份的副本），
    /// 同一次撤销。从清单里拿掉的副本留下、记录删掉，此后是那个 agent 自己的 skill。
    /// 界面上与链接一起算「哪些 agent 会失去它」（spec #194 修订：不说是副本）。旧数据没有，按空
    #[serde(default)]
    pub copies: Vec<PathBuf>,
    /// 删完（连同改指、补链接、清链接、副本的处理）之后，传进来的各列里再也读不到这个名字的 skill 的（目标 id，#487，
    /// `skills::availability_change`）：确认框的「将无法使用它」只说它们。还能从别的文件夹读到同名的不算
    #[serde(default)]
    pub lost: Vec<String>,
    /// 删完之后才读得到这个名字的列（目标 id）：原来读不到、改指或补上的链接落在它读的文件夹里
    #[serde(default)]
    pub gained: Vec<String>,
    /// 删完改用别处同名那一份的列（目标 id）：前后都读得到、读到的是这次改指或补上的那一项，加上 `gained`。
    /// 确认框的「将改用」只说它们，界面不另算
    #[serde(default)]
    pub moved: Vec<String>,
    /// 目录里普通文件最新的修改时间（Unix 毫秒）。只读事实，给「改于 9月20日」用；
    /// 没有文件或读不到时为 None。旧数据里没有这个字段，反序列化按 None
    #[serde(default)]
    pub modified: Option<u64>,
    /// 「只从 Claude Code 删除」（`skills::plan_delete_cell` 的 `only`，ADR 0005）时原件挪去的地方：同一生效范围
    /// 通用仓库（`.agents/skills`）里的同名处。有它时 `relink_to` 与它相同：别处指向原件的链接改指过来，那里原有的
    /// 一条指向原件的链接由原件本身顶替。None：不挪（进废纸篓；通用仓库里已有同名同内容的就共用那一份，见 `relink_to`）。
    /// 只在服务端用，不发给前端
    #[serde(skip)]
    pub move_to: Option<PathBuf>,
    /// 执行前要不要用户先确认（`needs_confirm`）：点原件格时由 `skills::plan_delete_cell` 定（别的 agent 会失去它、
    /// 或是「只从某个 agent 删除」）；None 是其余调用方（只留这份）：在仓库里就要确认。只在服务端用
    #[serde(skip)]
    pub ask: Option<bool>,
    /// 体检时各条受影响的链接写着的目标（`entry_kind` 读出的绝对路径）：改指前核对仍是那一条（没变才改）。
    /// 只在服务端用，不发给前端
    #[serde(skip)]
    pub link_dests: std::collections::BTreeMap<PathBuf, PathBuf>,
    /// 挪原件时各 agent 应读的 skill 目录（记路径本身，不要求当时存在，`skills::scan_dirs`）：撤销前在这里找有没有新链接指向挪过去的那一份。只在服务端用
    #[serde(skip)]
    pub scan_dirs: Vec<PathBuf>,
}

impl DeleteSourcePlan {
    /// 执行前要用户先确认（ADR 0005）：`ask` 定了按它，没定（只留这份）时在仓库里就要。
    /// `sync::delete_source_as` 在没确认时拒绝：闸门在 core，不靠前端改计划
    pub fn needs_confirm(&self) -> bool {
        self.ask.unwrap_or(self.in_git.is_some())
    }
}

/// 点原件格时确认框要说的事（`skills::plan_delete_cell`，#481，ADR 0005）。名单是目标 id，按列的先后，
/// 含已安装没显示的 agent；都来自 `skills::availability_change`，界面不另算
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellDeleteReasons {
    /// 也直接读原件所在文件夹、删除后再也读不到它的别的 agent（「也读取这个文件夹」）
    pub also_read: Vec<String>,
    /// 经软链接（或 Sophia 放的副本）用它、删除后再也读不到它的别的 agent（「的软链接指向这里」）
    pub link_here: Vec<String>,
    /// 原件在通用仓库（`.agents/skills`）里：没有「只从某个 agent 删除」
    pub in_store: bool,
    /// 「只从被点的 agent 删除」做得到时（原件挪进同一生效范围的通用仓库后，只有被点的这一个 agent 不再有它）
    pub only: Option<OnlyDelete>,
    /// 别处有同名原件、内容与这一份不同时（删完改指过去、原处补链接，#481 拍板 A）：会改用那一份的 agent
    #[serde(default)]
    pub switch: Option<SwitchTo>,
}

impl CellDeleteReasons {
    /// 有别的 agent 会失去它
    pub fn loses(&self) -> bool {
        !self.also_read.is_empty() || !self.link_here.is_empty()
    }

    /// 要先确认：有别的 agent 会失去它，或会改用内容不同的另一份
    pub fn asks(&self) -> bool {
        self.loses() || self.switch.is_some()
    }
}

/// 删完会改用别处那一份内容不同的同名原件（#481 拍板 A）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchTo {
    /// 会改用那一份的 agent（目标 id，`DeleteSourcePlan.moved`，含原处补链接的被点 agent）
    pub agents: Vec<String>,
    /// 那一份的路径（界面认出它在哪个存放位置）
    pub to: PathBuf,
    /// 那一份在通用仓库（`.agents/skills`）里
    pub to_store: bool,
}

/// 「只从 Claude Code 删除」的后果
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlyDelete {
    /// 原件挪进通用仓库后才开始读得到它的 agent（目标 id）
    pub gained: Vec<String>,
    /// 通用仓库里已有同名同内容的一份：不挪，改用那一份，原件进废纸篓
    pub share: bool,
}

/// 一次扫描的完整结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub domains: Vec<DomainPage>,
    /// 供引入弹层列出全部已发现的本体位置
    pub sources: Vec<Source>,
    /// 各 skill 原件从哪里装的（#692「来源」，`market::provenance::mark` 扫描后填）：键是 `Skill.path`，
    /// 只有认得的才在里面
    #[serde(default)]
    pub installed_from: BTreeMap<PathBuf, SkillFrom>,
}

/// 一个 skill 是从哪里装的（#692「来源」）：Sophia 的安装记录或 `npx skills` 的 lock 指着的就是这个文件夹
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFrom {
    /// 界面上写的：GitHub 上的是 `owner/repo`；别处的是 lock 里的 `source` 去掉协议、账号、`.git` 之后
    pub label: String,
    /// 在 GitHub 上（`label` 就是 `owner/repo`）：抽屉里的 `来自 … ↗` 打开仓库页；别处的只写字、不给外链
    pub github: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn source_kind_serializes_with_type_tag() {
        let kind = SourceKind::ProjectStore {
            project: PathBuf::from("/Users/me/proj"),
        };
        assert_eq!(
            serde_json::to_value(&kind).unwrap(),
            json!({
                "type": "projectStore",
                "project": "/Users/me/proj"
            })
        );
    }

    #[test]
    fn target_scope_serializes_with_type_tag() {
        let scope = TargetScope::Project {
            project: PathBuf::from("/Users/me/proj"),
            harness_id: "claude-code".into(),
        };
        assert_eq!(
            serde_json::to_value(&scope).unwrap(),
            json!({
                "type": "project",
                "project": "/Users/me/proj",
                "harnessId": "claude-code"
            })
        );
    }

    #[test]
    fn cell_ref_and_new_variants_serialize_as_camel_case() {
        let cell = CellRef {
            source_id: "/a".into(),
            skill: "x".into(),
            target_id: "claude-code".into(),
        };
        assert_eq!(
            serde_json::to_value(&cell).unwrap(),
            json!({"sourceId": "/a", "skill": "x", "targetId": "claude-code"})
        );
        // 前端 `src/types.ts` 的 Cell 接口要有 pointsTo
        assert_eq!(
            serde_json::to_value(Cell {
                unlink_loses: Vec::new(),
                delete_asks: false,
                source_id: "/a".into(),
                skill: "x".into(),
                target_id: "claude-code".into(),
                path: PathBuf::from("/h/.claude/skills/x"),
                state: CellState::Foreign,
                points_to: Some(PathBuf::from("/b/skills/x")),
                via: None,
            })
            .unwrap(),
            json!({
                "sourceId": "/a",
                "skill": "x",
                "targetId": "claude-code",
                "path": "/h/.claude/skills/x",
                "state": "foreign",
                "pointsTo": "/b/skills/x"
            })
        );
        assert_eq!(serde_json::to_value(CellState::Own).unwrap(), json!("own"));
        assert_eq!(
            serde_json::to_value(ActionKind::Unlink).unwrap(),
            json!("unlink")
        );
    }

    /// 前端 `src/types.ts` 按这些字面量写，改名必须同步过去
    #[test]
    fn whole_linked_read_only_and_delete_plan_serialize_as_camel_case() {
        assert_eq!(
            serde_json::to_value(CellState::WholeLinked).unwrap(),
            json!("wholeLinked")
        );
        assert_eq!(
            serde_json::to_value(CellState::ReadOnly).unwrap(),
            json!("readOnly")
        );
        assert_eq!(
            serde_json::to_value(ActionKind::DeleteSource).unwrap(),
            json!("deleteSource")
        );
        let plan = DeleteSourcePlan {
            lost: vec!["claude-code".into()],
            gained: Vec::new(),
            moved: Vec::new(),
            path: PathBuf::from("/a/skills/x"),
            entries: 3,
            bytes: 17,
            affected: vec![
                AffectedLink {
                    path: PathBuf::from("/h/.claude/skills/x"),
                    style: LinkStyle::Absolute,
                },
                AffectedLink {
                    path: PathBuf::from("/p/.claude/skills/x"),
                    style: LinkStyle::Relative,
                },
            ],
            in_git: None,
            relink_to: Some(PathBuf::from("/b/skills/x")),
            adopt: Some(AffectedLink {
                path: PathBuf::from("/a/skills/x"),
                style: LinkStyle::Absolute,
            }),
            copies: vec![PathBuf::from("/h/.continue/skills/x")],
            modified: Some(1_758_326_400_000),
            move_to: Some(PathBuf::from("/h/.agents/skills/x")),
            ask: Some(true),
            link_dests: Default::default(),
            scan_dirs: Vec::new(),
        };
        assert_eq!(
            serde_json::to_value(&plan).unwrap(),
            json!({
                "path": "/a/skills/x",
                "entries": 3,
                "bytes": 17,
                "affected": [
                    {"path": "/h/.claude/skills/x", "style": "absolute"},
                    {"path": "/p/.claude/skills/x", "style": "relative"}
                ],
                "inGit": null,
                "relinkTo": "/b/skills/x",
                "adopt": {"path": "/a/skills/x", "style": "absolute"},
                "copies": ["/h/.continue/skills/x"],
                "lost": ["claude-code"],
                "gained": [],
                "moved": [],
                "modified": 1_758_326_400_000u64
            })
        );
    }

    /// 副本（spec #194）的新字面量：前端 `src/types.ts` 按这些写
    #[test]
    fn copy_variants_serialize_as_camel_case() {
        assert_eq!(
            serde_json::to_value(CellState::Copied).unwrap(),
            json!("copied")
        );
        assert_eq!(
            serde_json::to_value(ActionKind::PlaceCopy).unwrap(),
            json!("placeCopy")
        );
        assert_eq!(
            serde_json::to_value(ActionKind::UpdateCopy).unwrap(),
            json!("updateCopy")
        );
    }

    #[test]
    fn skill_and_external_kind_serialize_as_camel_case() {
        let skill = Skill {
            name: "ego-browser".into(),
            path: PathBuf::from("/opt/ego-skills/ego-browser"),
            description: None,
        };
        assert_eq!(
            serde_json::to_value(&skill).unwrap(),
            json!({"name": "ego-browser", "path": "/opt/ego-skills/ego-browser"})
        );
        assert_eq!(
            serde_json::to_value(SourceKind::External).unwrap(),
            json!({"type": "external"})
        );
        let source = Source {
            id: "/opt/ego-skills".into(),
            path: PathBuf::from("/opt/ego-skills"),
            kind: SourceKind::External,
            label: "/opt/ego-skills".into(),
            skills: vec![skill],
        };
        assert_eq!(
            source.skill_path("ego-browser"),
            Some(Path::new("/opt/ego-skills/ego-browser"))
        );
        assert_eq!(source.skill_path("nope"), None);
    }

    #[test]
    fn auto_link_serializes_as_camel_case_and_excluded_defaults() {
        let rule = AutoLink {
            source: PathBuf::from("/a/skills"),
            targets: vec!["claude-code".into()],
            target_excluded: BTreeMap::from([(
                "claude-code".to_string(),
                BTreeSet::from(["x".to_string()]),
            )]),
            baseline: Some(BTreeSet::from(["y".to_string()])),
            target_baselines: BTreeMap::new(),
            last_auto: BTreeMap::new(),
            off: BTreeSet::new(),
        };
        let value = serde_json::to_value(&rule).unwrap();
        assert_eq!(
            value,
            json!({"source": "/a/skills", "targets": ["claude-code"],
                   "targetExcluded": {"claude-code": ["x"]}, "baseline": ["y"]})
        );
        assert_eq!(serde_json::from_value::<AutoLink>(value).unwrap(), rule);
        let old: AutoLink =
            serde_json::from_value(json!({"source": "/a/skills", "targets": []})).unwrap();
        assert!(old.target_excluded.is_empty());
        // 升级前的规则没有 baseline：读成 None，等首次扫描迁移
        assert_eq!(old.baseline, None);
        assert!(old.target_baselines.is_empty());
        // 旧文件没有最近一次执行：读成空，写出也不出这个键
        assert!(old.last_auto.is_empty());
        assert!(serde_json::to_value(&old)
            .unwrap()
            .get("lastAuto")
            .is_none());

        // 有记录时按位置写成 camelCase，读回相同
        let mut ran = old.clone();
        ran.last_auto.insert(
            "global".into(),
            AutoRun {
                at: 1_700_000_000_000,
                added: 3,
            },
        );
        let value = serde_json::to_value(&ran).unwrap();
        assert_eq!(
            value["lastAuto"],
            json!({"global": {"at": 1_700_000_000_000u64, "added": 3}})
        );
        assert_eq!(serde_json::from_value::<AutoLink>(value).unwrap(), ran);
    }

    #[test]
    fn legacy_rule_wide_excluded_applies_to_every_target_it_had() {
        let old: AutoLink = serde_json::from_value(json!({
            "source": "/a/skills",
            "targets": ["claude-code", "project:/p::codex"],
            "excluded": ["x", "y"],
            "baseline": []
        }))
        .unwrap();
        let both = BTreeSet::from(["x".to_string(), "y".to_string()]);
        assert_eq!(
            old.target_excluded,
            BTreeMap::from([
                ("claude-code".to_string(), both.clone()),
                ("project:/p::codex".to_string(), both),
            ])
        );
        assert!(old.is_excluded("project:/p::codex", "x"));
        assert!(!old.is_excluded("cursor", "x"));
        // 写回只有新结构，旧字段不再出现
        let value = serde_json::to_value(&old).unwrap();
        assert!(value.get("excluded").is_none());
        assert_eq!(serde_json::from_value::<AutoLink>(value).unwrap(), old);

        // 空的旧名单、没有目标的旧规则：不留空键
        let empty: AutoLink = serde_json::from_value(
            json!({"source": "/a/skills", "targets": ["claude-code"], "excluded": []}),
        )
        .unwrap();
        assert!(empty.target_excluded.is_empty());
        let targetless: AutoLink = serde_json::from_value(
            json!({"source": "/a/skills", "targets": [], "excluded": ["x"]}),
        )
        .unwrap();
        assert!(targetless.target_excluded.is_empty());
    }
}
