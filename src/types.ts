// 与 crates/core/src/models.rs 的 serde 输出一一对应（camelCase）
export type SourceKind =
  | { type: "universal" }
  | { type: "harnessGlobal"; harnessId: string }
  | { type: "projectStore"; project: string }
  | { type: "manual" }
  | { type: "external" };

/// 一个 skill 本体：名字 + 本体真实路径（常规位置为 目录/名字）
export interface Skill {
  name: string;
  path: string;
  /// SKILL.md frontmatter 里的 description；读不到时缺省（core 序列化时省略）
  description?: string;
}

export interface Source {
  id: string;
  path: string;
  kind: SourceKind;
  label: string;
  skills: Skill[];
}

export type TargetScope =
  { type: "global"; harnessId: string } | { type: "project"; project: string; harnessId: string };
export interface Target {
  id: string;
  label: string;
  path: string;
  scope: TargetScope;
  /// 目录是否已存在；false 的目标照常成列，列头标「将新建目录」，建链时自动创建
  exists: boolean;
  linkedWholeTo: string | null;
  /// 同一品牌几个产品共用这一处、合成一列时，读它的各产品（harness id，表的先后）；只有一个产品读时没有（#251）
  readers?: string[];
  /// 项目里几个产品读同一个文件夹、用户级各读各的（Trae 与 Trae CN 的 `.trae/skills`，#494）：`全部` 下这一格画进这几个
  /// 产品（装了的）用户级的那几列（列 id），几格指同一处、一起变；没有就画在自己那一列（`skillsView.mergeSkillPages`）
  userColumns?: string[];
  /// 这一列的 agent 读 skill 的全部文件夹（含 `path`），按它自己的先后；没有＝只读 `path`（#487，列头提示框列出）
  reads?: string[];
}

export type CellState =
  | "own"
  | "linked"
  /// 这一列自己的文件夹里没有，它读的另一个文件夹（`Cell.via`）里有指向这份原件的链接（#487）：
  /// 对用户是「有」，画 ●；链接不是这一列的，在这里拿不掉
  | "linkedVia"
  | "missing"
  | "broken"
  | "foreign"
  | "duplicate"
  /// 目标整个目录链接到别的本体位置，逐项都无法写入。**不是**「目录只读」
  | "wholeLinked"
  /// 目标目录存在但无法写入。**扫描永远不产出这个状态**：判定它要实际试写一次，
  /// 每轮扫描都试写代价太大。只在上层真的写失败之后由上层构造
  | "readOnly";
/// core 扫描结果里的格状态：比 `CellState` 多一种 `copied`——那里建不了链接时 Sophia 放的、
/// 记录在案的副本（core `CellState::Copied`）。对用户它就是已链，界面上不出现「副本」
/// （spec #194 修订 2026-10-06）：`api.scanAll` 收到就换成 `linked`（`showCopiesAsLinked`），
/// 之后的界面代码只见 `CellState`
export type ScannedCellState = CellState | "copied";
export interface Cell {
  sourceId: string;
  skill: string;
  targetId: string;
  path: string;
  state: CellState;
  /// 这一格上的软链解析后落在哪（`real_path` 的结果）。只有 linked / foreign（及 core 的 copied）有值，
  /// 其余状态是 null。foreign 的提示条要靠它说出「指向哪个本体」；副本格给的是它对应的原件
  pointsTo: string | null;
  /// 这个 agent 经它读的另一个文件夹（不是这一列自己的）读到这一行的情形，那个文件夹（#487）：
  /// own＝原件就在那里、它直接读；linkedVia＝那里有指向原件的链接；linked＝这一列自己的链接是重复的；
  /// foreign / duplicate＝挡住它的同名的在那里。其余没有
  via?: string | null;
  /// 移除这一格的链接（linked 是这一列自己的那条，linkedVia 是 `via` 里那条）之后，本域里别的列中会因此再也读不到
  /// 这个 skill 的（目标 id；core `skills::availability_change`，#487）。非空时先确认再移除；其余没有
  unlinkLoses?: string[];
  /// 原件格：删原件会让别的 agent 再也读不到它、点了要先确认（core `Cell.delete_asks`，#481）。悬停动词据此带不带 `…`
  deleteAsks?: boolean;
}

/// 域页表格的一行：一个 (本体位置, skill) 在本域各目标上的状态
export interface DomainRow {
  sourceId: string;
  skill: string;
  /// 该行的本体位置属于本域（本域里的 skill 本体，不能整个删除）
  own: boolean;
  cells: Cell[];
  /// 修改生效范围整行禁用的原因（#498，扫描时标：原件在外置盘上、还没有别的生效范围）：生效范围格的 `修改` 禁用、
  /// 悬停与按下即说，右键那一项灰着。没有＝能改
  scopeOff?: string;
}

/// 一个域（全局或某项目）的整页数据
export interface DomainPage {
  /// 本域里已安装、没显示的 agent 的目标（#487）：不成列，只用来给它们的「自动加到」记排除
  hiddenTargets?: Target[];
  key: string;
  label: string;
  /// 本域全部目标，即表格的列；目录尚不存在的也在其中（列头标「将新建目录」）
  targets: Target[];
  rows: DomainRow[];
  broken: PlannedAction[];
  /// agent 自己目录里的同名 skill（issue #153），见 `AgentCopy`
  agentCopies: AgentCopy[];
}

/// agent 自己目录里的一份同名 skill（core `AgentCopy`，issue #153）：某一格因「那里已有同名的」被挡住，
/// 占着的是一个真实文件夹、又不是这一位置里任何一行的原件——表格里没有它那一行，同名行抽屉的差异表单列它
export interface AgentCopy {
  skill: string;
  /// 它所在的目标（agent 目录）
  targetId: string;
  /// 目标目录下的 `<skill>`
  path: string;
}

/// 「只留这份」的一方（core `CopyRef`，issue #153）：某个存放位置里的那一份，或 agent 目录下不在任何存放位置里的那一份
export type CopyRef = { sourceId: string } | { targetId: string };

export interface Overview {
  domains: DomainPage[];
  sources: Source[];
  /// 各 skill 原件从哪里装的（core `Overview.installed_from`，#692「来源」）：键是原件路径（`Skill.path`），只有认得的才有
  installedFrom?: Record<string, SkillFrom>;
}

/// 一个 skill 是从哪里装的（core `SkillFrom`，#692「来源」）
export interface SkillFrom {
  /// GitHub 上的是 `owner/repo`；别处的是 lock 里的地址去掉协议、账号、`.git`
  label: string;
  /// 在 GitHub 上：抽屉里 `来自 … ›` 推入这个仓库的合集页（#703）；别处的只写字
  github: boolean;
}

/// 项目筛选片与项目单子排序用的项目时间（core `activity::ProjectTimes`），毫秒时间戳；取不到为 null
export interface ProjectTimes {
  path: string;
  /// 最近一次有 agent 在项目里干活：Claude Code 会话记录与项目里各 agent 目录取较晚的，
  /// 都没有时用项目文件夹的修改时间
  lastActive: number | null;
}

/// 一个格：本体位置 id + skill + 目标 id。目标 id 决定域；格不必已出现在表里（导入弹层用）
export interface CellRef {
  sourceId: string;
  skill: string;
  targetId: string;
}

/// `placeCopy` / `updateCopy`：建不了链接时改放副本、原件变了更新副本（core 内部区分，
/// 界面上与 `create` 一样是「加上」）
export type ActionKind =
  "create" | "brokenLink" | "unlink" | "deleteSource" | "placeCopy" | "updateCopy";
export interface PlannedAction {
  kind: ActionKind;
  itemName: string;
  sourcePath: string;
  targetPath: string;
  target: string;
}

/// 链接写成绝对路径还是相对路径
export type LinkStyle = "absolute" | "relative";

/// 一条指向某本体的链接，以及改指时该怎么写
export interface AffectedLink {
  path: string;
  style: LinkStyle;
}

/// 删一个 skill 本体之前的全部事实，够渲染确认弹窗做决定
export interface DeleteSourcePlan {
  /// 要删的本体目录
  path: string;
  /// 目录里的条目总数（递归，不含目录自身）
  entries: number;
  /// 目录里普通文件的字节数之和（软链不跟随）
  bytes: number;
  /// 各目标目录里指向它（或它内部）的软链，连同改指时要写的形式
  affected: AffectedLink[];
  /// 所在 git 仓库的根；null 表示不在仓库里。只留这份时非 null 就不代删；点原件格不看它
  inGit: string | null;
  /// 别处同名的另一个本体；删完把 affected 改指到它。null 表示没有别处可指——affected 一起清掉
  relinkTo: string | null;
  /// 原件所在目录就是某个 agent 的 skill 目录（原件格）且有 relinkTo 时：删完在原处补一条指向 relinkTo 的链接，
  /// 这个 agent 改用留下的那份（core `DeleteSourcePlan.adopt`，#422）
  adopt: AffectedLink | null;
  /// Sophia 为它放的副本所在（core `DeleteSourcePlan.copies`）：默认随原件一起删、同一次撤销。
  /// 对用户与链接一样算「哪些 agent 会失去它」，界面上不说是副本（spec #194 修订）
  copies: string[];
  /// 删完之后再也读不到这个名字的列（目标 id，core `availability_change`，#487）：确认框「将无法使用它」只说它们
  lost?: string[];
  /// 删完之后才读得到的列（目标 id）
  gained?: string[];
  /// 删完改用别处同名那一份的列（目标 id，含 `gained`；core 给，界面不另算）
  moved?: string[];
  /// 目录里普通文件最新的修改时间（Unix 毫秒）；没有文件或读不到时为 null
  modified?: number | null;
}

/// 服务端存着的删除计划：plan 只用来渲染确认弹窗，执行凭 planId。
/// 计划不经前端往返——in_git（仓库里的不代删）是道安全闸门，
/// 让它在前端转一圈就等于可以被改掉
/// 同名几份里一份的读数（core `SkillCopyInfo`）：文件数、最近修改（毫秒）、内容指纹（两份相同＝一模一样）
export interface SkillCopyInfo {
  entries: number;
  modified: number | null;
  content: string | null;
}
export interface PlannedDeletion {
  planId: string;
  plan: DeleteSourcePlan;
  /// 点原件格时（带了 `targetId`）确认框要说的事（core `CellDeleteReasons`，#481）
  cell?: CellDeleteReasons;
}

/// 点原件格的确认框要说的事（core `CellDeleteReasons`，#481）：名单是目标 id，含没显示的 agent；
/// 两份名单都空＝没有别的 agent 会失去它，不弹框直接删
export interface CellDeleteReasons {
  /// 也直接读原件所在文件夹、删后失去它的（「也读取这个文件夹」）
  alsoRead: string[];
  /// 经软链接（或副本）用它、删后失去它的（「的软链接指向这里」）
  linkHere: string[];
  /// 原件在通用仓库（.agents）里
  inStore: boolean;
  /// 能「只从被点的 agent 删除」时：会开始能用它的（目标 id）、通用仓库里已有同样一份（共用它）
  only: { gained: string[]; share: boolean } | null;
  /// 别处有内容不同的同名原件、删完会改用它（#481 拍板 A）：会改用的（目标 id，含原处补链接的被点 agent）、那一份在哪、在不在通用仓库
  switch?: { agents: string[]; to: string; toStore: boolean } | null;
}

// ===== 修改生效范围（#498，core `skill_scope`）=====
// 只做「移过去」（一个目标），不做「再加一份」、不记单 skill 订阅（产品负责人 2026-10-11）

/// 弹窗的选择（core `ScopeRequest`）：哪一行、移到哪
export interface ScopeRequest {
  sourceId: string;
  skill: string;
  /// 这一行所在的生效范围（域 key）
  from: string;
  /// 目标范围（域 key）；不传或 null＝还没选（计划只给视图与各去处的小字）。给谁用一律是 core 的默认：
  /// 现在用着它的 agent（目标里没有它们的 skill 文件夹的不用，后果里说）
  dest?: string | null;
  /// 项目 → 用户级时「这些项目里也有」清单里勾上的（`SameName.path`）；不传或 null＝按默认（内容相同、不在 git 里的勾上）
  cleanup?: string[] | null;
}

/// 一个目标范围用什么办法（core 按原件在哪、去哪自动选，弹窗不问）
export type ScopeMethod =
  /// 原件挪到目标范围（`landing`）
  | "moveOriginal"
  /// 目标已有内容相同的一份：用它，原件安全删除
  | "useExisting"
  /// 原件不在本范围：只改软链接
  | "linksOnly";

/// 会被替换的一份是什么（#633）：内容不同的同名 skill、不是 skill 的文件夹、文件、指向别处的软链接、失效的软链接
export type ScopeReplacedKind = "skill" | "folder" | "file" | "link" | "broken";

/// 会被替换的一份（进暂存或照原样记下，撤销放回）
export interface ScopeReplaced {
  path: string;
  kind: ScopeReplacedKind;
  /// 在谁的文件夹里（目标范围里的目标 id）；在目标的通用仓库（落点）里为 null
  column: string | null;
  /// 软链接指向的正是另一份要替换的：那一份的路径
  pointsInto: string | null;
  /// 被 git 跟踪
  tracked: boolean;
  /// 它里面普通文件最新的修改时间（毫秒）
  modified: number | null;
}

/// 目标已有同名的
export type ScopeConflict =
  | { type: "none" }
  /// 内容相同的一份（它在目标里的那一项）；要建软链接的那几处另有被占着的（不是 skill 的东西）时一并替换
  | { type: "same"; path: string; replaced: ScopeReplaced[] }
  /// 要替换的：内容不同的同名 skill，与落点、要建软链接那几处的其他占用者
  | { type: "different"; replaced: ScopeReplaced[] };

/// 撤销修改生效范围的结果：整次没撤、被替换的那份还暂存着时它在哪（提示条的「在访达中显示」）
export interface ScopeUndone {
  report: SyncReport;
  kept: string | null;
}

/// 一个目标范围的计划
export interface ScopeDestPlan {
  key: string;
  label: string;
  method: ScopeMethod;
  /// 原件挪去哪（moveOriginal）
  landing: string | null;
  /// 软链接指向哪
  pointsTo: string | null;
  /// 要建的软链接
  links: string[];
  /// 这一行此刻有它、目标里有这一列但没有 skill 文件夹的（目标范围里的目标 id）：「!」里那一句的原因「X 里没有它们的 skill 文件夹」
  noFolder: string[];
  /// 这一行此刻有它、目标范围里没有这一列的（这一行所在范围的目标 id）：「!」里那一句的原因「它们不读项目里的 skill」
  noLevel: string[];
  conflict: ScopeConflict;
  /// 目标项目所在 git 仓库的根；不是 git 仓库为 null
  repo: string | null;
  /// 会放进 git 仓库（挪过去的原件或仓库里的相对软链接落进 git 仓库、没被忽略）：「它会放进 X 的 git 仓库」
  commits: boolean;
  /// 记进 `.git/info/exclude` 的行：「只在这台电脑上能用，不会放进 git 仓库」
  exclude: string[];
  /// 改完目标里谁都用不了（墨键禁用）
  nobody: boolean;
}

/// 项目 → 用户级时别的项目里同名那份是什么情形（清单那一行怎么写、默认勾不勾）
export type SameNameFate =
  /// 内容相同、没被 git 跟踪：几份合成一行，默认勾上
  | "same"
  /// 内容不同：默认不勾
  | "different"
  /// 在 git 仓库里：默认不勾
  | "inGit"
  /// 在外置磁盘上（放不进暂存处）：不能勾，清单里不列，直接留着
  | "otherDisk";

export interface ScopeSameName {
  /// 所在项目的域 key 与名字
  key: string;
  label: string;
  path: string;
  fate: SameNameFate;
  /// 勾上了（将删除）：请求没给时按默认
  checked: boolean;
  /// 它里面普通文件最新的修改时间（毫秒）；读不到为 null
  modified: number | null;
}

/// 一个 agent（按产品认）改前改后在哪些范围里能用它（域 key）
export interface ScopeAgentReach {
  /// 产品 id
  key: string;
  label: string;
  before: string[];
  after: string[];
}

/// 去处列表里的一个范围
export interface ScopeOption {
  key: string;
  label: string;
  /// 去不了（外置盘上的，放不进暂存处）：灰着，名字后写这一句（`在外置磁盘上，暂不支持`）
  off: string | null;
}

/// 给弹窗的计划（core `ScopeView`）：名单一律来自 core `availability_change`，界面不另算
export interface ScopeView {
  skill: string;
  from: string;
  fromLabel: string;
  original: string;
  /// 原件在这一行的范围里、在 Sophia 能管的位置（挪原件）；false：只改软链接
  managed: boolean;
  /// 目标范围的计划；还没选目标时为 null（`blocked` 说原因）
  dest: ScopeDestPlan | null;
  /// 项目 → 用户级时别的项目里的同名那份
  sameNames: ScopeSameName[];
  /// 原件被 git 跟踪、移出它所在的仓库：仓库根（「X 会从 Y 的 git 仓库里删除」）
  leavesRepo: string | null;
  /// 只改软链接的移过去之后，原范围里这一行还在
  stays: boolean;
  /// 改完再也读不到它的列 / 改完才读得到它的列（目标 id，各范围，含没显示的）
  lost: string[];
  gained: string[];
  agents: ScopeAgentReach[];
  /// 去处列表：各范围去不去得了（用户级在前，这一行所在的范围不在里面）
  options: ScopeOption[];
  /// 不能执行的原因（一句）；null 可以执行
  blocked: string | null;
}

/// 服务端存着的修改生效范围计划：view 只用来渲染弹窗，执行凭 planId
export interface PlannedScope {
  planId: string;
  view: ScopeView;
}

/// 修改生效范围的结果：做成了带撤销 id（接进 ⌘Z 同一个撤销）；`rolledBack` 中途失败、已做的全部退回
/// （退回也有没成的时为 false，`report` 里如实列出那几条）
export interface ScopeChanged {
  report: SyncReport;
  undoId: string | null;
  rolledBack: boolean;
  /// 退回时没退成的那几处的路径（数数、进提示条记号的「!」）；都退成了为空
  unrestored: string[];
}

export type Outcome =
  | { status: "created" }
  | { status: "skipped" }
  | { status: "removed" }
  | { status: "failed"; reason: string };
/// 失败的机器可读类别（core `FailKind`）：前端按它分支，不认原因句的文字。只有建链 / 删链的失败会填。
/// `linkUnsupported`（这里建不了链接）core 通常已自动改放副本、结果是做成了；只在没改成时出现，按原句转述
export type FailKind = "noWrite" | "diskFull" | "missing" | "linkUnsupported";
export interface ReportEntry {
  action: PlannedAction;
  outcome: Outcome;
  failKind?: FailKind;
  /// 失败的技术原文（系统的错误原句，后端已去隐私；spec S18）
  detail?: string;
}
export interface SyncReport {
  entries: ReportEntry[];
}

/// 一条自动同步规则：该本体位置下的全部 skill（各目标的排除名单除外）持续补齐到这些目标
export interface AutoLink {
  /// 归一化后的本体位置路径，与 Source.id / Source.path 可直接比较
  source: string;
  targets: string[];
  /// 按目标 id 记的排除名单：在这个目标上手动清除过、不再自动链接的 skill。
  /// 为空时 core 省略这个字段
  targetExcluded?: Record<string, string[]>;
  /// 建规则那一刻本体位置里已有的 skill，规则不补建它们（只管以后新出现的）。
  /// 由 core 拍快照，前端不传；升级前的旧规则在首次扫描迁移前为 null
  baseline?: string[] | null;
  /// 规则生效之后才加进来的目标，各自在加进来那一刻的 baseline（优先于 baseline）。
  /// 由 core 拍，前端不传；为空时 core 省略这个字段
  targetBaselines?: Record<string, string[]>;
  /// 按位置（域 key）记的最近一次真正建上了链的自动执行。由 core 记，前端不传；为空时省略
  lastAuto?: Record<string, AutoRun>;
}

/// 自动规则一次执行的结果（core `models::AutoRun`）：什么时候（毫秒时间戳）、加上了几格
export interface AutoRun {
  at: number;
  added: number;
}

/// 来源管理页一行的共同部分（core `subscriptions::SourceSummary`）
export interface SourceSummary {
  /// 与 Source.id 相同；记录里有、这次没发现的来源用记录的路径
  id: string;
  /// 完整路径，给提示框
  path: string;
  /// 来源名；同名来源的区分片段由前端 `originNames` 算（与主视图同一个起名函数）
  label: string;
  /// 来源类别：起名时据此判断同名的能不能按生效范围区分（#575）；记录里有、这次没发现的来源没有
  kind?: SourceKind;
  /// 主目录写成 `~` 的路径
  shortPath: string;
  /// 按名排序
  skills: string[];
  skillCount: number;
}

/// 这个位置已订阅的一个来源
export interface SubscribedSource extends SourceSummary {
  /// 原件就在这个位置里：永远算已订阅，不能移除
  own: boolean;
  /// 能不能开「以后新出现的自动添加」（外部位置不能）
  canAutoLink: boolean;
  /// 自动同步在这个位置开着（#638：没被用户在这里关掉就算开着；开关走 setSourceAutoSync）。往哪几家推看 SourceList.agents（#640）
  autoLink: boolean;
  /// 规则在这个位置的目标 id（Target.id）
  autoTargets: string[];
  /// 规则在这个位置最近一次真正加上了链的执行；从没加上过为 null
  lastAuto: AutoRun | null;
  /// 所在的磁盘没接上时的盘名（文件夹暂时读不到，#583）；否则 null
  absentVolume: string | null;
}

export interface DomainName {
  key: string;
  label: string;
}

/// `list_sources` 的返回（#638 起没有候选了）
export interface SourceList {
  /// 已订阅的来源：自己的在前，其余按名
  subscribed: SubscribedSource[];
  /// 节头「自动同步到」的菜单（#640）：这个范围能选的 agent，按列的先后，各自勾没勾
  agents: SyncAgent[];
}

/// 「自动同步到」菜单里的一家（#640）：用户级是 Skills 页显示着的，项目里是已经有 skill 文件夹的
export interface SyncAgent {
  /// 目标 id（Target.id）；配置文件页（#646）是 agent 的 harness id
  id: string;
  label: string;
  /// 这个范围以后新出现的 skill（MCP）往不往它推
  on: boolean;
  /// 配置文件页（#646）：勾它时写进 Claude Code 在这个项目里的本地配置（不进 git），菜单里那一项带副行
  local?: boolean;
}

/// 移除来源时会撤掉的一条软链
export interface RemovalLink {
  /// null：这个 agent 的整个 skill 目录就是指向该来源的一条软链
  skill: string | null;
  targetId: string;
  /// agent 名（Target.label）
  agent: string;
}

/// `plan_remove_source` 的返回；links 为空表示一条都没链
export interface SourceRemoval {
  sourceId: string;
  links: RemovalLink[];
}

/// 一个产品（GLOSSARY「产品」：Claude Code、Claude Desktop、Kimi Code……）
export interface HarnessStatus {
  id: string;
  displayName: string;
  /// 品牌 id 与品牌名（#251）：设置按品牌勾，MCP 页按品牌合组
  brand: string;
  brandName: string;
  /// 它的品牌勾着没有
  enabled: boolean;
  /// 这台机器上装没装
  installed: boolean;
  /// 有没有 skill 目录（只有 MCP 的 Claude Desktop 没有）
  skills: boolean;
  /// MCP 页能不能写它（core `mcp::supports`）
  mcp: boolean;
  /// MCP 写进以后要在它里面点「信任」才会连上（core `mcp::trust_app`，#256）
  mcpTrust: boolean;
  /// 它的 skill 在用户级 / 项目里落进哪一列（core `discovery::skill_columns`）；没有这一级为 null
  skillUser: string | null;
  skillProject: string | null;
}

/// 一个品牌（GLOSSARY「品牌」）：设置里一个勾，「最多显示几个」按它算
export interface BrandStatus {
  id: string;
  name: string;
  enabled: boolean;
  /// 装了它任一个产品。设置页默认只列已安装的，其余收在「未安装的 N 个」后面——所以后端返回全部品牌
  installed: boolean;
  /// 已安装的产品 id（表的先后）：勾选行下的小字列它们的名字，只装了一个时不写
  installedProducts: string[];
}

/// `list_harnesses` 的返回：全部产品与品牌，外加列表里最多显示几个品牌（core 的 `MAX_SHOWN`）
export interface HarnessList {
  maxShown: number;
  /// 全部产品（含只有 MCP 的），按品牌的先后、同一品牌的挨着
  harnesses: HarnessStatus[];
  brands: BrandStatus[];
}

/// 设置「生效范围」里的一格项目（core `discovery::ProjectScope`）：自动检测的与手动选的长得一样
export interface ProjectScope {
  /// 项目文件夹；停上去的提示框给它
  path: string;
  /// 格子上的名字：文件夹名
  name: string;
  /// 勾着没有：勾着的才出现在筛选行与「切换项目…」浮层里
  shown: boolean;
}

export interface McpLocation {
  id: string;
  label: string;
  harnessId: string;
  domain: string;
  path: string;
  selector?: string;
  /** 发现了配置位置，但不参与普通矩阵；导入时仍可作为目标。 */
  matrixHidden?: boolean;
  /** 写这个位置时跟着写的附属文件（Claude Desktop 第三方模式那一份）；矩阵状态只看 path，没有时缺省。 */
  mirrors?: string[];
}

export type McpCellState =
  "own" | "equal" | "sameEndpoint" | "missing" | "conflict" | "invalid" | "unsupported";
/// 格上原因句的种类（core `McpReasonKind`）：前端按它分支，不比对 `reason` 的文字。
/// 只有 core 给了原因句的格才有
export type McpReasonKind =
  | "targetUnreadable"
  | "sameUrlDynamicAuth"
  | "urlDiffers"
  | "configDiffers"
  | "sourceLossy"
  | "targetLossy"
  | "desktopRemote"
  | "desktopVariables"
  | "geminiVariables"
  | "headersHelper"
  | "crossAgentVariables"
  | "sseUnsupported"
  | "codexClientFields"
  | "clientFields"
  | "serverNameInvalid"
  | "targetNotReady";
export interface McpCell {
  targetId: string;
  state: McpCellState;
  reason: string | null;
  reasonKind?: McpReasonKind;
}
export interface McpEntry {
  sourceId: string;
  name: string;
  transport: "stdio" | "http" | "unsupported";
  reason: string | null;
  /// 只有这几个 agent（harness id）接得住它；缺省＝谁都接得住。目前只有用命令生成请求头的
  /// 服务有（`["claude-code", "codex"]`）。接不住的那一列格子是 `unsupported`，`cell.reason`
  /// 是「Cursor 不支持用命令生成请求头」
  onlyHarnesses?: string[];
  /// `reason` 说的是「不支持迁移字段 X」时的 X（core `unsupported_field`）：界面上那一句说字段，不从原因句里抠
  unsupportedField?: string;
  /// 从哪来（#712，`来源` 筛选与抽屉的 `来自 … ›`，core `McpFrom`）：与随包榜单快照里某条是同一个服务时才有
  from?: McpFrom;
  cells: McpCell[];
}
/// 服务从哪来（core `mcp::McpFrom`）：`label` 是源码仓库的 GitHub 账号（`github`），没有仓库时是榜单的发布方；
/// 同 `SkillFrom` 一个形状，`来源` 下拉与 skill 共用一套（`useFromFilter`）。`id` 是榜单全名：推入它的介绍页
export interface McpFrom extends SkillFrom {
  id: string;
}
export interface McpIssue {
  locationId: string;
  name: string | null;
  message: string;
}
export interface McpOverview {
  locations: McpLocation[];
  entries: McpEntry[];
  issues: McpIssue[];
  /// 每个位置（域 key）订阅着的、别的位置的来源 id：主视图把它们的全部服务也列成行
  subscribed?: Record<string, string[]>;
  /// git 仓库项目里每一行随不随仓库提交（#495，core `McpCommitView`）；没有仓库项目时缺省
  commit?: McpCommitView;
}

/// 提交状态（#495、#492，core `mcp::commit`）：只有 git 仓库项目才有
export interface McpCommitView {
  /// 是 git 仓库的项目（域 key）
  repos: string[];
  rows: McpCommitRow[];
}
/// 一个方向做不了的原因：文件已被 git 跟踪 / 被不是单独一行的规则忽略
export type McpCommitBlock =
  { kind: "tracked"; file: string } | { kind: "rule"; file: string; rule: string };
export interface McpCommitPart {
  locationId: string;
  harnessId: string;
  /** 项目里的文件（`.mcp.json`、`.cursor/mcp.json`）；Claude Code 本地配置为空串 */
  file: string;
  /** Claude Code 的本地配置 */
  local: boolean;
  committed: boolean;
  /** 切到另一边时这一处做不了；几处里只有部分做不了时照做能做的、提示条说明 */
  blocked?: McpCommitBlock;
  /** 现在被忽略时管着它的那条规则原文 */
  rule?: string;
  /** 改回随仓库提交时要删掉 .gitignore 里单独那一行（整个文件一起） */
  unignore?: boolean;
}
export interface McpCommitRow {
  domain: string;
  name: string;
  committed: boolean;
  /** 会提交的那几份里有像 API Key 的值 */
  keyed: boolean;
  /** 不提交的那几份（Claude Code 本地配置、被忽略的项目文件）里有像 API Key 的值 */
  localKeyed: boolean;
  /** Claude Code 本地配置与 .mcp.json 各一份 */
  localToo: boolean;
  parts: McpCommitPart[];
  /** 改回随仓库提交一处都做不了 */
  onBlocked?: McpCommitBlock;
  /** 改成不提交一处都做不了 */
  offBlocked?: McpCommitBlock;
  /** 改回随仓库提交会让几个别的带 API Key 的服务一起随仓库提交（同一个文件里的，不算这一行自己） */
  onKeyedOthers: number;
}
export interface McpSelection {
  sourceId: string;
  name: string;
  targetId: string;
}
/// 要删的一项：从 `locationId` 这个位置的配置里删掉 `name`（core `McpRemoveItem`）
export interface McpRemoveItem {
  locationId: string;
  name: string;
}
export interface McpAction {
  sourceId: string;
  targetId: string;
  name: string;
  sourcePath: string;
  targetPath: string;
  crossDomain: boolean;
}
export interface McpPreview {
  planId: string;
  actions: McpAction[];
  issues: McpIssue[];
}
export interface McpReportEntry {
  name: string;
  targetId: string;
  /// `removed` 只出现在移除 MCP 来源、从 agent 的配置里删定义（`deleteMcpOriginal`）的报告里
  outcome: "created" | "removed" | "skipped" | "failed";
  message: string;
  backupPath: string | null;
  /** 这一条成了，但 Claude Desktop 第三方模式那一份（`McpLocation.mirrors`）没写成：整句原因，在成功条目下显示 */
  mirrorFailed?: string;
  /** 写成了、另有一句要交代的（不是失败）：DeepSeek Harness 另有全机补丁时说明以哪一个为准。接在成功句后面 */
  note?: string;
  /** 没写成、又分不出原因（spec #239 第 43 条）：系统原文。给了就说明 `message` 是兜底句（`原子写入失败`），提示条不说它 */
  detail?: string;
}
export interface McpReport {
  entries: McpReportEntry[];
  /** 撤销这次写入用的 id（交给 `api.mcpUndoWrite`）；没有可撤销的写入时为 null。
   *  下一次写到同一文件、撤销过一次或应用退出后失效 */
  undoId: string | null;
  /** 勾了「不随仓库提交」、配置写成了，`.gitignore` 却没写成：整句原因 */
  gitignoreFailed?: string;
  /** 密钥提醒（移动 / 复制、自动同步）：来源被忽略，写成之后目标也自动加进了 `.gitignore` */
  autoIgnored?: boolean;
  /** 密钥提醒：像密钥的值第一次写进 git 仓库里的项目文件、没加进 `.gitignore`（自动同步规则、格子写入遇到 `remind`） */
  keyExposed?: boolean;
  /** `keyExposed` 里还能改为不提交的位置 id：格子写入的提示条据此给「改为不提交」（`api.uncommitMcp`，#492） */
  ignorable?: string[];
  /** 密钥提醒：像密钥的值写进了已被 git 跟踪的项目文件（`tracked`，加进 `.gitignore` 也挡不住） */
  keyTracked?: boolean;
  /** `keyTracked` 是哪几个目标（位置 id）：修改生效范围的提示条按目标比对确认框里出过那一句的 */
  trackedTargets?: string[];
  /** 撤销这次追加进 `.gitignore` 的那几行用的 id（与 `undoId` 分开记：移动的撤销不走写入的快照） */
  gitignoreUndoId?: string;
  /** 提交状态切换里跳过的那几处（一行涉及几个 agent、有的做不了，#495） */
  commitSkipped?: McpCommitBlock[];
}
/** 移动 / 复制写进项目文件的一个目标这次的密钥提醒（core `McpKeyHint`） */
export interface McpKeyHint {
  targetId: string;
  hint: KeyHint;
  /** 目标所在项目的根：`.gitignore` 加在这里 */
  project: string;
  /** 在项目根 `.gitignore` 里写成的那一行（`.cursor/mcp.json`） */
  gitignoreLine: string;
  /** 目标是 Claude Code 的 `.mcp.json`：「不随仓库提交」改存到本地配置，不加 .gitignore（#492） */
  local?: boolean;
}
/** 撤销单个文件的结果 */
export interface McpUndoFileResult {
  targetPath: string;
  /** 写入前留下的备份（在 Sophia 数据目录的 backups/ 下）；新建文件的写入没有备份 */
  backupPath: string | null;
  outcome: "restored" | "removed" | "changed" | "unchanged" | "failed" | "skipped";
  message: string;
  /** 没还原成、又分不出原因时的系统原文（去隐私）；给了就说明 `message` 是兜底句 */
  detail?: string;
}
/** 撤销结果。`changed`：有文件写后又被改过，整体拒绝、没动任何文件 */
export interface McpUndoReport {
  outcome: "undone" | "changed" | "failed";
  /** `failed` 时是没还原成的那个文件的一句（分得出原因的原因，否则兜底句） */
  message: string;
  /** 分不出原因时的系统原文（去隐私）：提示条只写「撤销失败」，不拼它 */
  detail?: string;
  files: McpUndoFileResult[];
}

/** 自动导入 MCP 的来源/目标位置引用；位置消失后仍保留足够信息以撤销规则。 */
export interface McpLocationRef {
  id: string;
  harnessId: string;
  domain: string;
  path: string;
  selector?: string;
}

/** 一条来源位置到同一域目标位置的 MCP 自动导入规则。 */
export interface McpAutoImportRule {
  source: McpLocationRef;
  targetDomain: string;
  targets: McpLocationRef[];
  /// 按目标（位置 id）记的排除名单：在这个目标上不再自动写入的服务名。
  /// 为空时 core 省略这个字段
  targetExcluded?: Record<string, string[]>;
  allowCrossDomain: boolean;
  /// 建规则那一刻来源位置里已有的 MCP 名，规则不补它们（只管以后新出现的）。
  /// 由 core 拍快照，前端不传；升级前的旧规则在首次扫描迁移前为 null
  baseline?: string[] | null;
  /// 规则生效之后才加进来的目标各自的 baseline（位置 id → 名字）
  targetBaselines?: Record<string, string[]>;
  /// 最近一次真正写进去了东西的自动执行。由 core 记，前端不传；没有时省略
  lastAuto?: AutoRun;
}

/// MCP 来源里的一个服务（core `mcp::sources::McpService`）
export interface McpService {
  name: string;
  /// false：哪儿都搬不过去（用了只有来源认得的写法）
  portable: boolean;
  /// `portable` 时只有这几个 agent（harness id）接得住；缺省＝谁都接得住。
  /// 显示的 agent 里一家都接不住才标 `搬不过去`
  onlyHarnesses?: string[];
}

/// MCP 来源管理页一行的共同部分：来源＝一处配置
export interface McpSourceSummary {
  /// 位置 id（McpLocation.id）
  id: string;
  /// `Claude Code · User`、`Cursor · Project`
  label: string;
  harnessId: string;
  domain: string;
  /// 它在哪：`全局` / 项目文件夹名（同名同处的带区分片段）
  place: string;
  /// 配置文件完整路径，给提示框
  path: string;
  /// 整份配置这次读不出来
  unreadable: boolean;
  /// 按名排序
  services: McpService[];
}

/// 这个位置已订阅的一处 MCP 配置
export interface McpSubscribedSource extends McpSourceSummary {
  /// 这个位置自己的配置：永远算已订阅，不能移除
  own: boolean;
  /// 「以后新出现的自动写进」在这个位置的目标 id（#646 起由这个范围的勾选推出，开着也可能为空）
  autoTargets: string[];
  /// 这一行的自动同步开着（#646，默认关）
  autoSync: boolean;
  /// 这个位置的规则最近一次真正写进去了东西的执行；从没写进过为 null
  lastAuto: AutoRun | null;
}

export interface McpCandidateSource extends McpSourceSummary {
  /// 在哪些位置订阅着（只有「其他项目在用的」有）
  usedIn: DomainName[];
}

/// `list_mcp_sources` 的返回
export interface McpSourceList {
  subscribed: McpSubscribedSource[];
  elsewhere: McpCandidateSource[];
  detected: McpCandidateSource[];
  /// 节头「自动同步到」的菜单（#646）：这个范围能选的 agent，各自勾没勾
  agents: SyncAgent[];
}

/// 移除 MCP 来源时会拿掉的一项
export interface McpRemovalItem {
  name: string;
  targetId: string;
  /// 位置名（McpLocation.label）
  location: string;
}

/// `plan_remove_mcp_source` 的返回；items 为空表示没有写进这里的配置要撤
export interface McpSourceRemoval {
  sourceId: string;
  items: McpRemovalItem[];
}

export const actionId = (a: PlannedAction): string => `${a.kind}|${a.targetPath}`;

/// 与 gateway_* 命令的返回类型一一对应（camelCase），见 docs/gateway-commands.md
/// 服务商预设（core `provider_presets`，spec S1）：选一家只填密钥。`openai` 是 Sophia 现在接得上的地址；
/// 只有 `anthropic` 的那几家界面上标「暂不支持」
export interface PresetEndpoint {
  apiBase: string;
  /** "chat" | "responses"；Anthropic 地址没有 */
  protocol?: string;
}
export interface ProviderPreset {
  id: string;
  name: string;
  website: string;
  keysUrl?: string;
  /** "cn" 国内 / "global" 海外 */
  region: string;
  openai: PresetEndpoint | null;
  anthropic: PresetEndpoint | null;
  note?: string;
  /** 推荐模型 id（来源整理的数据；提供商不再有默认启用，现在没有界面用它） */
  recommendedModels?: string[];
}
/** 全局模型提供商（ADR 0003，#252；core `model_providers::view`）：只管连接，获取到的对话模型全部可选 */
/** 提供商页的一行（命令 `providers_list` 等返回） */
export interface ProviderRow {
  id: string;
  /** 全局唯一（不分大小写） */
  name: string;
  baseUrl: string;
  protocol: string;
  preset: string | null;
  key: "set" | "missing" | "unreadable";
  keyProblem: string | null;
  /** 读不出密钥且分不出原因时的系统原文（已去隐私），进「!」悬浮卡 */
  keyProblemDetail: string | null;
  /** 获取到的对话模型共几个（手填的也算） */
  total: number;
  /** 选了这一家模型的 agent（#259 之前为空） */
  agents: string[];
  unreachable: string | null;
  unreachableDetail: string | null;
  keyInvalid: boolean;
}

/** 加完一家的结论（core `model_providers::Added`） */
export interface ProviderAdded {
  id: string;
  name: string;
  total: number;
}

/// 一个模型的引用（core `ModelRef`）：哪一家提供商的哪个模型；官方模型的提供商是 `OFFICIAL_PROVIDER`
export interface ModelRef {
  provider: string;
  model: string;
}
/** 官方模型在「已选」里的提供商记号（core `picks::OFFICIAL`） */
export const OFFICIAL_PROVIDER = "@official";
/** 一组为什么不能选：Codex 没登录 OpenAI / 接第三方时官方模型用不了（Claude）/ 它自己管（WorkBuddy）/ 协议不支持 */
export type PickBlocked =
  "signedOut" | "officialUnavailable" | "readOnly" | "accountOnly" | "protocol";
/** 选模型浮层「全部」里的一个模型 */
export interface PickGroupModel {
  ref: ModelRef;
  displayName: string;
  contextWindow: number | null;
  picked: boolean;
}
/** 选模型浮层「全部」里的一组：官方一组在前（`provider` 是 `OFFICIAL_PROVIDER`、`name` 空），然后按提供商名单 */
export interface PickGroup {
  provider: string;
  name: string;
  /** 从哪个预设建的、地址：按它们认这一家的标志（`providerBrand.ts`）；官方组为 null 与空串 */
  preset: string | null;
  baseUrl: string;
  blocked: PickBlocked | null;
  models: PickGroupModel[];
  /** 上次获取模型列表失败的原因（当前语言）与原文：左栏这一家右端的 `!`、右栏那一句；没失败、官方组为 null */
  unreachable: string | null;
  unreachableDetail: string | null;
  /** 失败原因是密钥被拒（拉列表或真实调用都算）：照提供商页写「! 密钥无效」，出口是去改密钥（#446） */
  keyInvalid: boolean;
}
/** 「已选」里的一项，按顺序 */
export interface PickedModel {
  ref: ModelRef;
  displayName: string;
  /** 提供商名；官方模型为空 */
  providerName: string;
  /** 它自己管、固定在最前的官方模型（WorkBuddy 自带的）：没有 ×、拖不动，也插不到它前面；算进「已选 N」 */
  fixed: boolean;
}
/** 一个 agent 的选模型视图（core `picks::AgentModels`）：模型页那一行与选模型浮层都读它 */
export interface AgentModels {
  /** 此刻生效的「已选」：按钮上的「已选 N 个模型」、浮层的「已选 N」、第二行的计数都数它（含官方模型） */
  picked: PickedModel[];
  groups: PickGroup[];
  /** 名单里有几家提供商 */
  providers: number;
}
/// 网关的家（spec 2026-09-29「家」）：模型页里的一个 agent，也是网关数据的归属单位。
/// 与注册表 id 不同：注册表里 Claude 那一项的 id 是 `claude-code`，它用 `AgentEntry.gateway` 指到这里的 `claude`
export type GatewayAgent = "codex" | "claude" | "workbuddy";
/// 本机路由：两家共用一个，在 Sophia 进程里跑（spec 2026-10-03-gateway-in-app）
export interface GatewayRouter {
  /// 本进程里的路由在 `port` 上跑着
  running: boolean;
  port: number;
  error: string;
}
/// 路由端口的说明（打开 Sophia 时接上的结果，spec 2026-10-03-gateway-in-app R4、R13）：
/// 另一个 Sophia 占着端口（没换，Codex 设置改回了原样）/ 端口被别的程序占着、换到了 `to`（正在运行的要重启生效）/
/// 端口范围里全被别的程序占着（Codex 设置改回了原样）
export type GatewayPortNotice =
  | { code: "another_sophia"; port: number }
  | { code: "port_moved"; from: number; to: number }
  | { code: "ports_busy" };
export interface GatewayCodex {
  version: string;
  running: boolean;
  catalogVersion: string;
  drift: boolean;
  /// 装着的 Codex 桌面应用（包 id `com.openai.codex`）的显示名：2026-09-30 起是 `ChatGPT`；没装为空
  appName: string;
}
/// 非空：本机当前由 agents-manager 启用，可以接管
export interface GatewayTakeover {
  baseUrl: string;
  selectedCount: number;
}
/// Codex 接第三方模型的接法：借用内置的 openai 服务商（要 OpenAI 登录），或独立服务商（不用登录）
export type GatewayHookupMode = "builtin" | "provider";
/// 选这种接法的原因（spec 2026-10-03-codex-hookup-auto R2）
export type GatewayModeReason = "signedIn" | "apiKey" | "unknown" | "signedOut";
/// Codex 那一家特有的
export interface GatewayCodexView {
  /// 用户开着 Codex 的第三方模型（模型页开关的选择）；`enabled` 是 Codex 设置此刻指着路由。
  /// 两者不同只在打开 Sophia 时没接上（见 `GatewayState.portNotice`）
  wanted: boolean;
  /// 用户开着，Codex 设置却被别的程序改出了冲突（#445）：`enabled` 为假，开关仍画开、能关，原因在 `conflict`
  overridden: boolean;
  /// 按钮即状态：Codex 启动时加载的配置与现在不同
  needsRestart: boolean;
  app: GatewayCodex;
  takeover: GatewayTakeover | null;
  /// 接法：Codex 设置指着路由时是写着的那一种，否则是上次写的
  mode: GatewayHookupMode;
  /// 选这种接法的原因；还没判断过为 null
  modeReason: GatewayModeReason | null;
}
/// 别家写进 Claude 桌面应用、正在生效的第三方配置（别的配置工具或用户自己配的）。界面不写来源，后端也不给名字
export interface GatewayClaudeForeign {
  id: string;
}
/// Claude 桌面应用这一侧（spec R34）
export interface GatewayClaudeDesktop {
  /// 没装时为 null
  version: string | null;
  tooOld: boolean;
  /// 由组织统一配置
  managed: boolean;
  running: boolean;
  /// 桌面应用配置里写着 Sophia 的
  applied: boolean;
  /// 想要的值与写入的值不同（待生效）
  pending: boolean;
  /// = running && pending：键位出 `重启生效`
  needsRestart: boolean;
  /// Sophia 写入的被改了或上次没写完（`修复`）
  drift: boolean;
  /// 切回没做完（`再试一次`）
  restoreUnfinished: boolean;
  foreign: GatewayClaudeForeign | null;
}
/// Claude 桌面应用菜单里的一项（profile 的 `inferenceModels`）
export interface GatewayClaudeProfileModel {
  id: string;
  labelOverride: string;
}
/// Claude 那一家特有的
export interface GatewayClaudeView {
  /// Sophia 的 profile 里实际写着的 `inferenceModels`（文件里的顺序；profile 不存在时为空）：已选全部、按已选顺序，
  /// `labelOverride` 是模型片上的名字。Sophia 不设默认模型（2026-09-30），界面不读它，给命令行与核对用
  profileModels: GatewayClaudeProfileModel[];
  desktop: GatewayClaudeDesktop;
}
/// 一家的状态（spec 契约 §6 `AgentGatewayView`）
export interface AgentGatewayView {
  agent: GatewayAgent;
  /// Codex：读得到 Codex 版本；Claude：桌面应用已安装。模型页只列装了的
  installed: boolean;
  /// 这一家的「已选」与选模型浮层的分组（全局模型提供商名单 + 这一家能用哪些）
  models: AgentModels;
  /// 开关。Codex：设置文件指向路由；Claude：想要的值（写没写进桌面应用看 `claude.desktop`）
  enabled: boolean;
  /// 非空：这一家的设置里有别的工具写的同名项，打开不可用
  conflict: string;
  /// 只在 Codex 那一份上有
  codex?: GatewayCodexView;
  /// 只在 Claude 那一份上有
  claude?: GatewayClaudeView;
  /// 只在 WorkBuddy 那一份上有（#266）
  workbuddy?: GatewayWorkBuddyView;
}
export type CodexGatewayView = AgentGatewayView & { agent: "codex"; codex: GatewayCodexView };
export type ClaudeGatewayView = AgentGatewayView & { agent: "claude"; claude: GatewayClaudeView };
/// WorkBuddy 那一家特有的状态（#266）
export interface GatewayWorkBuddyView {
  /// models.json 里此刻有 Sophia 的条目
  written: boolean;
  /// models.json 读不懂时的说明（同时进 `conflict`）；读得懂为空串
  fileIssue: string;
  /// 读不懂在哪一处（文件路径与原因，家目录写成 `~`），进「!」；读得懂为空串
  fileIssueDetail: string;
  /// 用户的 models.json 自带可用模型名单（availableModels），Sophia 写的有不在名单里的（#266）
  hiddenByAllowList: boolean;
}
export type WorkBuddyGatewayView = AgentGatewayView & {
  agent: "workbuddy";
  workbuddy: GatewayWorkBuddyView;
};
/// 模型页的状态（gateway_state 等命令的返回）
export interface GatewayState {
  supported: boolean;
  router: GatewayRouter;
  /// 路由端口的说明；没有为 null
  portNotice: GatewayPortNotice | null;
  /// 顺序 codex、claude；`supported: false` 时为空
  agents: AgentGatewayView[];
  /// 读不到第三方模型的状态（spec 2026-10-04-local-diagnostics R11）：哪个文件、哪一种；其余字段照能读到的给。没有为缺省
  unreadable?: GatewayUnreadable;
}

/// 读不了的那一份文件：`permission` 没权限（给 `修复权限`）、`format` 格式有误（给 `打开文件 ↗`）、`other`
export interface GatewayUnreadable {
  kind: "permission" | "format" | "other";
  /// 完整路径（修复、打开按它做）；状态整个读不回来时为空串
  path: string;
  /// 格式有误的那一行（从 1 数）
  line: number | null;
  /// 当前语言的一句：`~/.codex/config.toml 不归你的账户所有，读不了（多半是用 sudo 运行过 Codex）`；没有为空串
  reason: string;
  /// 技术原文（已去隐私），`详情` 里给
  detail: string;
}

/// 退出前要不要确认、确认框里说什么（`quit_preview`，spec 2026-10-03-gateway-in-app R5、R6）
export interface QuitPreview {
  /// Codex 设置正指着路由：退出会改回并重启 Codex
  codex: boolean;
  /// Codex 桌面应用在运行
  codexAppRunning: boolean;
  /// 终端里有交互式 `codex` 在运行：它不会被重启，要用户自己重启
  codexTerminal: boolean;
  /// Claude 桌面应用处在 Sophia 写入的第三方模式：退出会切回官方
  claude: boolean;
  /// Claude 桌面应用在运行
  claudeRunning: boolean;
  /// WorkBuddy 的 models.json 里写着 Sophia 的模型：退出会拿掉（它自动重读），下次打开写回
  workbuddy: boolean;
}
/// 退出收尾进行到哪一步（`quit-progress` 事件的 `step`）
export type QuitStep = "restartingCodex" | "restartingClaude";
/// 退出收尾里没做成的一家（`app_quit` 返回）：`step` 是设置没改回（`restore`）还是改回了没重启（`restart`），
/// 只有 Codex 分得清、其余为 null（#444）；`code` 如 `desktop_busy`，`message` 是后端按当前语言写好的原因
export interface QuitFailure {
  agent: GatewayAgent;
  step: "restore" | "restart" | null;
  code: string;
  message: string;
}

/// 某一家的状态；不支持（非 macOS）或还没有时为 null
export function agentGateway(state: GatewayState, agent: GatewayAgent): AgentGatewayView | null {
  return state.agents.find((view) => view.agent === agent) ?? null;
}

const EMPTY_CODEX: CodexGatewayView = {
  agent: "codex",
  installed: false,
  models: { picked: [], groups: [], providers: 0 },
  enabled: false,
  conflict: "",
  codex: {
    wanted: false,
    overridden: false,
    needsRestart: false,
    app: { version: "", running: false, catalogVersion: "", drift: false, appName: "" },
    takeover: null,
    mode: "builtin",
    modeReason: null,
  },
};

/// Codex 那一家。Codex 页与 Codex 托盘行只在支持时出现，后端总给这一份；缺了（不支持）按关着、什么都没有算
export function codexGateway(state: GatewayState): CodexGatewayView {
  const view = agentGateway(state, "codex");
  if (view === null) return EMPTY_CODEX;
  return { ...view, agent: "codex", codex: view.codex ?? EMPTY_CODEX.codex };
}

/// Claude 那一家；不支持时为 null
export function claudeGateway(state: GatewayState): ClaudeGatewayView | null {
  const view = agentGateway(state, "claude");
  if (view === null || view.claude === undefined) return null;
  return { ...view, agent: "claude", claude: view.claude };
}

/// WorkBuddy 那一份；不支持或还没有为 null
export function workbuddyGateway(state: GatewayState): WorkBuddyGatewayView | null {
  const view = agentGateway(state, "workbuddy");
  if (view === null || view.workbuddy === undefined) return null;
  return { ...view, agent: "workbuddy", workbuddy: view.workbuddy };
}

/// 换掉某一家的状态（乐观更新用：勾选、拨开关先画成做成之后的样子），其余原样
export function withAgentGateway(state: GatewayState, next: AgentGatewayView): GatewayState {
  return {
    ...state,
    agents: state.agents.map((view) => (view.agent === next.agent ? next : view)),
  };
}

/// 这一家开着没有（侧栏 `模型` 的橙点、托盘图标：任一家开着就亮）
export function gatewayOn(state: GatewayState | null, agent: GatewayAgent): boolean {
  return state !== null && agentGateway(state, agent)?.enabled === true;
}

/// 与 core `mcp::McpFieldValue` 对应：某个位置上一个字段的值。凭据在 core 里就脱敏了，
/// 前端拿不到原文——`secret` 只有末 4 位（值太短时连末 4 位也没有）
export type McpFieldValue =
  { kind: "plain"; text: string } | { kind: "secret"; last4: string | null } | { kind: "absent" };
/// 同名服务在几个位置上的字段级差异（`mcp_field_diff`）。只列不同的字段
export interface McpDiff {
  name: string;
  /// 与请求同序；`fields[i].values[j]` 对应 `locationIds[j]`
  locationIds: string[];
  /// `field`：`transport` `url` `command` `args` `headersHelper`（生成请求头的命令，按凭据脱敏）
  /// `env.NAME` `headers.Name`
  fields: { field: string; values: McpFieldValue[] }[];
  /// 有的位置用命令生成请求头、有的没有：请求头没法逐字比对（`headers.*` 不列）。都用命令的照常比
  dynamicAuth: boolean;
  /// 读不出来的位置
  unreadable: string[];
}
/// MCP 行详情 `命令` / `地址` 那一行（`mcp_endpoint`）：服务在一处的定义怎么连。凭据已在 core 脱敏
export interface McpEndpoint {
  /// `command`：stdio 的命令 + 参数；`url`：HTTP 的地址
  kind: "command" | "url";
  text: string;
  /// 抽屉第一行「这个服务是什么」（#591）
  about: McpAbout;
}
/// 从定义推出来的「是什么」（core `mcp::McpAbout`）：`host` 连哪台主机、`npm` / `pypi` 跑哪个包、
/// `app` 跑哪个应用里的程序、`program` 跑哪个程序或脚本
export interface McpAbout {
  kind: "host" | "npm" | "pypi" | "app" | "program";
  subject: string;
  /// 与随包榜单快照里某一项是同一个服务（地址相同或同一个包，不按名字认）：那一项的说明、发布方、主页
  catalog: McpCatalogAbout | null;
}
export interface McpCatalogAbout {
  description: LocalText;
}

// ── 发现与安装 ──
// spec 2026-09-27-skill-mcp-market。与 core `sophia_core::market` 及 `src-tauri/src/market.rs`
// 一一对应（serde camelCase）；要改字段先改 Rust，再改这里。时刻一律是 unix 秒

/// 域 key：`global` / `project:<路径>`
export type LocationKey = string;

/// 发现 · skill 列表条目（core `SkillListing`）
export interface SkillListing {
  name: string;
  /// `owner/repo`
  repo: string;
  /// 仓库内路径；搜索结果不带时为 null，介绍页 / 安装前由后端补上
  path: string | null;
  /// 装过的人
  installs: number;
}
/// 仓库摘要（core `market::discover::RepoInfo`），字段都可缺省
export interface RepoInfo {
  stars?: number | null;
  description?: string | null;
  branch?: string | null;
  /// 含 SKILL.md 的目录路径，原样（合集成员要先排除隐藏 / deprecated / archive / template）
  skillDirs?: string[];
  /// 目录路径 → 该 skill 的说明
  descriptions?: Record<string, string>;
}
/// 榜单窗口（core `Window`）
export type BoardWindow = "week" | "total";
/// 榜单一项里上榜的成员（core `BoardMember`）；`heat` 是该窗口里的数
export interface BoardMember {
  name: string;
  skillId: string | null;
  path: string | null;
  heat: number;
}
/// 榜单的一项：一个仓库（core `BoardRepo`，R40）
export interface BoardRepo {
  /// `owner/repo`
  repo: string;
  official: boolean;
  /// 成员里该窗口最高的那个数
  heat: number;
  members: BoardMember[];
  /// 仓库里全部 skill 数（已排除隐藏 / deprecated 等）；没有仓库摘要时为 null
  skillCount: number | null;
  /// 一句说明：只有 1 个 skill 时是它自己的，否则仓库简介；可为 null
  description: string | null;
  /// 说明为空时拼前几个成员名
  memberNames: string[];
}
/// 合集已装状态（core `InstallState`，R42）
export type InstallState = "none" | "partial" | "all";
/// 榜单上的一张卡 / 一行（`src-tauri/src/market/repos.rs` `BoardCard`）：仓库 + 已装状态
export type BoardCard = BoardRepo & {
  /// 已装的成员数（同仓库同路径才算，R42）；`skillCount` 为 null 时只数上了榜的
  installedCount: number;
  /// `skillCount` 为 null 时：装了上榜的某个为 `partial`，否则 `none`
  installState: InstallState;
  /// 作者推荐的那些装了多少（#651；没有推荐清单时同 `installState`）。卡上的 `✓ 已安装` 看 `installState`（#725）；
  /// 这个只定 `安装` 推入哪一页：`all` 而仓库里还有没装的，推入合集介绍页
  recommendedState: InstallState;
  /// 卡上的 `安装` 要装几个：推荐的里还没装的（没有清单时是全部没装的）；`skillCount` 为 null 时为 null
  toInstall: number | null;
  /// 仓库里只有 1 个 skill 时它那一行：卡上的 `安装` 直接装它（点卡照样推入仓库页，#651 后续）
  single: SkillRow | null;
};
/// 首屏货架与完整榜单（R22、R44）；没有近一周数据（随包快照、旧缓存）时近一周两项为 null
export interface MarketBoard {
  weekShelf: BoardCard[] | null;
  totalShelf: BoardCard[];
  weekFull: BoardCard[] | null;
  totalFull: BoardCard[];
  /// 榜单取到的时刻；随包快照为 null
  updatedAt: number | null;
}
/// 合集介绍页的一个成员（`RepoMember`）
export interface RepoMember {
  /// 文件夹名（仓库根的 skill 是仓库名）
  name: string;
  /// 仓库内路径；装的时候放进 `SkillInstallRequest.paths`
  path: string;
  /// SKILL.md 的 description；null＝还不知道，用 `marketSkillDescriptions` 补
  description: string | null;
  /// 装在了哪些位置；空＝没装
  installedIn: LocationKey[];
  /// 作者推荐的（默认勾上）；仓库没有推荐清单时一律为 true（#651）
  recommended: boolean;
}
/// 合集介绍页的一节（core `collection::Section`，#651）：文件夹或插件
export interface RepoSection {
  /// 节名：文件夹名或插件名；撞名时是全路径（文件夹或插件所在的文件夹），兜底接 ` (N)`。各节不相同，前端当键用
  name: string;
  /// 这一节里有作者推荐的；没有推荐清单时一律为 true。为 false 时这一节的成员默认不勾、排在推荐的节后面（不再因此先收起，2026-12-04）
  recommended: boolean;
  /// 这一节的成员（仓库内路径）
  paths: string[];
  /// 插件节：`marketplace.json` 里插件的 `description`，写在节头第二行；文件夹节为 null
  description: string | null;
}
/// 合集介绍页（`marketRepoSkills`，R41）
export interface RepoSkills {
  repo: string;
  /// 用的分支；装的时候原样带上
  branch: string;
  official: boolean;
  /// 仓库简介
  description: string | null;
  /// 成员数（已排除不算的文件夹）
  skillCount: number;
  /// 成员里装过的人最多的那个数；不在榜单上为 null
  heat: number | null;
  members: RepoMember[];
  /// 分节，推荐的节在前（#651）；成员都在一节里时为空（平的列表）
  sections: RepoSection[];
}
/// 单个 skill 介绍页通往合集要的几项（`marketRepoInfo`，R46）；不知道的为 null
export interface RepoSummary {
  skillCount: number | null;
  official: boolean;
  stars: number | null;
  description: string | null;
}
/// 联网来源连不上 / 被限流时的降级说明（R16 灰面板）
export interface MarketFallback {
  /// `skills.sh` / `MCP 目录` / `GitHub`
  service: string;
  /// 显示的是哪一刻的缓存；null＝随包数据
  cachedAt: number | null;
  /// 被限流（GitHub、skills.sh、MCP 目录都可能）：说限流，不自动重试
  rateLimited: boolean;
  /// 为什么（spec 2026-10-04-local-diagnostics R10）：`skills.sh 返回的内容读不懂` 等一句；只是连不上为 null / 缺省
  reason?: string | null;
  /// 技术原文（请求、状态码、返回体开头；已去隐私），灰面板 `详情` 里给
  detail?: string | null;
}
/// 发现 · skill 的一行：`installedIn` 非空时 `安装` 换成 `✓ 已安装`。
/// `skillId` 是 skills.sh 的 id（在线榜单、搜索结果会有，与显示名不一定相同，如 `react:components` / `reactcomponents`）：
/// `path` 为空时把它交给介绍页（`marketSkillReadme` 的 name）或安装页（`paths` 里只写它）找文件夹
export type SkillRow = SkillListing & {
  skillId: string | null;
  installedIn: LocationKey[];
  /// 官方仓库（R39：随包名单 ∪ 在线榜单的 isOfficial）
  official: boolean;
};
export interface SkillList {
  items: SkillRow[];
  fallback: MarketFallback | null;
  /// 首屏货架与完整榜单；搜索结果为 null。可选以兼容旧预览数据
  board?: MarketBoard | null;
  /// 热门榜单来源；搜索结果为 null。可选以兼容旧预览数据。
  popular?: {
    source: "bundled" | "online";
    updatedAt: number | null;
    refreshNeeded: boolean;
  } | null;
}

export type McpTransport = "stdio" | "http" | "sse";
/// 一份给定的 MCP 定义（core `McpDefinitionInput`）；值里可以有 `${KEY}` 占位
export interface McpDefinitionInput {
  /// 粘贴的单个服务器对象没有名字时为空串，界面要用户补
  name: string;
  transport: McpTransport;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  url?: string | null;
  headers?: Record<string, string>;
  /// 上面装不下、原样保留的字段（Gemini 的 `trust`、Codex 的 `startup_timeout_sec`……）；只有 `dialect` 那一家接得住
  extra?: Record<string, unknown>;
  /// 按粘贴的写法认出的出处（harness id，或表外的 `zed`、`vscode`）；认不出为 null
  dialect?: string | null;
}
/// 按界面语言写的一段字（core `LocalText`，#305）：修正表的标签写三种语言，目录里的说明是上游原文一种写法。
/// 显示时用 `localText`（`src/market/installView.ts`）按当前语言取
export type LocalText = string | Partial<Record<"zh-Hans" | "zh-Hant" | "en", string>>;
/// 安装页「要填的」一项；`key` 就是定义里 `${KEY}` 的名字
export interface McpFieldSpec {
  key: string;
  kind: "env" | "header" | "arg";
  required: boolean;
  /// 密钥：框遮住，可按眼睛看一眼
  secret: boolean;
  /// 目录给的一句说明（上游原文）
  description?: string | null;
  /// 修正表写的标签与框下一句（#305）；有标签时不看 `description`
  label?: LocalText | null;
  help?: LocalText | null;
}
/// 发现 · MCP 条目（core `McpCatalogEntry`）
export interface McpCatalogEntry {
  name: string;
  /// 发布方（小灰字）
  publisher: string;
  /// 一句说明：目录里的上游原文
  description: LocalText;
  definition: McpDefinitionInput;
  fields: McpFieldSpec[];
  homepage?: string | null;
  /// 介绍页署名：GitHub MCP Registry 收录的写 `github`，只在官方 Registry 里的写 `official`
  source: string;
  /// 要在浏览器里登录才能用（远程 OAuth）：列表的「要填」写 `需要登录`
  signIn: boolean;
}
export type McpRow = McpCatalogEntry & {
  /// 行的身份：目录里的全名（`io.github.brave/brave-search-mcp-server`）
  id: string;
  /// 源码仓库（GitHub 网址，可带 `/tree/<分支>/<子目录>`）：介绍页交给 `marketMcpReadme`
  repository: string | null;
  installedIn: LocationKey[];
  /// 源码仓库的累计 GitHub star；GitHub 收录里没有这个仓库为 null（界面写 `暂无 star`）
  stars: number | null;
  /// 近一周新增 star；没有近一周数据为 null
  weekly: number | null;
  /// 源码仓库的 GitHub owner（头像）；不在 GitHub 上为 null
  owner: string | null;
};
/// MCP 首屏两组与完整榜单（#695，同 skill 的 `MarketBoard`）：没有近一周数据（上线第一天、随包快照）时 `week*` 为 null
export interface McpBoard {
  weekShelf: McpRow[] | null;
  totalShelf: McpRow[];
  weekFull: McpRow[] | null;
  totalFull: McpRow[];
  /// 这份数据是哪一刻生成的（unix 秒）；随包快照为 null
  updatedAt: number | null;
}
export interface McpBoardList {
  board: McpBoard;
  fallback: MarketFallback | null;
  popular: { source: "bundled" | "online"; updatedAt: number | null; refreshNeeded: boolean };
}
/// MCP 搜索结果：一节，先相关度、再 star
export interface McpSearchList {
  items: McpRow[];
  fallback: MarketFallback | null;
}

/// 介绍页正文：SKILL.md（或 MCP 的 README）原文，frontmatter 由前端去掉
export interface SkillReadme {
  text: string;
  /// 实际用的分支
  branch: string;
  /// 实际取到的文件夹（仓库内路径，仓库根为空串）；搜索结果没有路径时由这里补上
  path: string;
  pageUrl: string;
}

/// 粘贴链接认出来之后（R6）
export interface ResolvedLink {
  /// `owner/repo`
  repo: string;
  branch: string;
  skills: { name: string; path: string }[];
  /// 贴底 `从 codeload.github.com 下载 · main · 2.1 MB`
  downloadUrl: string;
  sizeBytes: number | null;
}

/// 装 skill 的请求（core `SkillInstallRequest`）
export interface SkillInstallRequest {
  repo: string;
  /// 分支；空串＝取仓库的默认分支
  branch: string;
  /// 仓库内各 skill 文件夹的路径；不知道路径（搜索结果）时写 skill 名，后端按包里的文件夹补上
  paths: string[];
  /// 装到哪个位置；不能是「全部」
  location: LocationKey;
  /// 给哪些 agent 建链接
  harnessIds: string[];
}
export interface InstallItem {
  name: string;
  path: string;
  /// 落点 `<storeDir>/<name>`
  dest: string;
  /// 不能装的原因（名字不能用、落点是一条链接或一个文件：`用户级的通用仓库里已经有 pdf`）
  blocked: string | null;
  /// 落点已有一份内容不同的同名文件夹（#511）：装时换成新版（撤销放回）
  overwrites?: boolean;
  /// 落点已有一份内容相同的同名文件夹：不再放，只补安装记录与链接
  same?: boolean;
  /// 有软链接指向落点的 agent（harness id）：覆盖之后都用上新版
  linkedBy?: string[];
}
/// 装 skill 的计划（core `InstallPlan`）
export interface InstallPlan {
  location: LocationKey;
  /// 这个位置的通用仓库 `.agents/skills`
  storeDir: string;
  /// 通用仓库在句子里的叫法（`用户级的通用仓库` / `CardBox 的通用仓库`）
  storePhrase?: string;
  /// 还不存在，装时创建并成为这个位置的来源
  createsStore: boolean;
  items: InstallItem[];
  /// 直接读 `.agents/skills` 的 agent：勾选行后写 `直接读取，不用链接`
  directReaders: string[];
  links: PlannedAction[];
  /// 其余要靠链接的 agent（勾没勾都列）：目录与里面已有同名东西的 skill 名（M14：那一行不能勾）
  agentDirs: AgentDir[];
}
/// 一个要靠链接才读得到的 agent 在这个位置的 skill 目录（core `AgentDir`）
export interface AgentDir {
  harnessId: string;
  dir: string;
  /// 这次勾了它
  chosen: boolean;
  /// 这个目录已有同名、又不能替换的 skill 名（别的链接、文件、它读的别处已有）：不动、不建链接
  taken: string[];
  /// 这个目录里是一份内容不同的同名文件夹（#511）：勾了就换成指向落点的链接（原来那份进暂存）
  replaces?: string[];
  /// 这个目录已经读得到同一份的：不动、不建、不算没链上（指向别家 `replaces` 那份的链接也在这里，#552）
  has?: string[];
  /// `replaces` 里那份有别的 agent 的软链接指向它（skill 名 → harness id，#552）：换成链接后它们也用上新版
  linkedBy?: Record<string, string[]>;
}
/// 装上了、但没给某个勾了的 agent 链上（core `Unlinked`）
export interface Unlinked {
  harnessId: string;
  name: string;
  /// `那里已有同名的`，或建链接失败的那一句
  reason: string;
}
/// 安装页（R9）：计划 + 贴底的下载地址与大小
export interface SkillInstallPreview {
  plan: InstallPlan;
  /// 实际用的分支（请求里分支为空时取的默认分支）
  branch: string;
  downloadUrl: string;
  sizeBytes: number | null;
}
/// Sophia 记下的安装来历（core `InstallRecord`，存 installs.json）
export interface InstallRecord {
  name: string;
  location: LocationKey;
  repo: string;
  branch: string;
  path: string;
  treeSha: string;
  /// 装下那一版排除杂项（`.DS_Store`、`__pycache__` 等）后的指纹；这一项加上之前记下的没有
  contentSha?: string;
  commitSha: string;
  installedAt: number;
}
/// 装 / 更新的结果（core `InstallOutcome`）；`undoId` 交给 `marketUndo`
export interface InstallOutcome {
  installed: string[];
  /// skill 名 → 原因
  failed: Record<string, string>;
  links: SyncReport;
  /// 装上了但没链上的 agent（勾了、那里已有同名的或建链接失败）
  unlinked: Unlinked[];
  /// 替换掉的原有同名文件夹有几份（#511）：提示条说一句
  replaced?: number;
  records: InstallRecord[];
  undoId: string | null;
  /// 更新：成了的，按位置 + 名字（`installed` / `failed` 只认名字，两个位置里同名的分不开，#605）
  updated?: UpdateTarget[];
  /// 更新：没成的，按位置 + 名字，带原因与能不能重试
  failures?: UpdateFailure[];
}

/// 一个没更新成的 skill（core `UpdateFailure`，#605）：`retryable` 为真时提示条给 `再试一次`
export interface UpdateFailure {
  location: LocationKey;
  name: string;
  reason: string;
  retryable: boolean;
}

/// 批量更新的进度（命令层 `UpdateProgress`）：处理完几个 / 一共几个。一个仓库开始下载时带 `started`
/// （这个仓库的几个），每处理完一个带 `updated` 或 `failed`（是哪一个、成没成，#619）
export interface UpdateProgress {
  done: number;
  total: number;
  started?: UpdateTarget[];
  updated?: UpdateTarget | null;
  failed?: UpdateFailure | null;
}

/// 把给定的定义写进一个位置的若干 agent（core `McpInstallRequest`）
export interface McpInstallRequest {
  definitions: McpDefinitionInput[];
  location: LocationKey;
  harnessIds: string[];
  /// 要填的值：key → 值。只写进目标配置文件，不要存、不要打日志
  values: Record<string, string>;
  /// 项目位置里 Claude Code 写到哪一处（#492）：`team` 项目的 `.mcp.json`（缺省）、`self` 本地配置（勾了
  /// 「不随仓库提交」）；用户级忽略
  claudeCodeScope?: ClaudeCodeScope;
  /// 勾了「不随仓库提交」（密钥提醒 S19、#492）：写成之后把提醒为 `remind` 的项目文件加进项目根的 `.gitignore`
  addToGitignore?: boolean;
}
export type ClaudeCodeScope = "self" | "team";
/// 密钥提醒的五种结果（core `KeyHint`；spec 2026-10-05-skill-mcp-batch2「密钥提醒（S19）」）：
/// 不处理 / 不处理（来源已提交过）/ 目标加进 `.gitignore` 并在提示条里说 / 默认不勾的「不随仓库提交」/
/// 目标文件已被跟踪（不出勾选、不追加，说一句）
export type KeyHint = "quiet" | "sourceCommitted" | "autoIgnore" | "remind" | "tracked";
/// 「写进哪些 agent」一行的检查结果（core `McpTargetCheck`）
export interface McpTargetCheck {
  harnessId: string;
  locationId: string | null;
  /// 这个位置的配置文件完整路径：安装页勾选行悬停 `写入 <路径>`；这个位置没有时为 null
  configPath: string | null;
  /// `same`：已有同名且一样的，跳过、不算失败
  status: "ok" | "partial" | "blocked" | "same";
  writes: string[];
  reason: string | null;
  /// `reason` 背后的精确值（第二层，悬停这一行时出，等宽）：无法保留的字段名；没有为 null
  detail?: string | null;
  /// `重启 Claude Desktop 后生效`
  note: string | null;
  /// 往 git 仓库里的项目文件写像密钥的值时为 `remind`；那个文件已被跟踪时为 `tracked`
  keyHint: KeyHint;
  /// `remind` / `tracked` 时这个文件在项目根 `.gitignore` 里写成的那一行（`.cursor/mcp.json`、`/.mcp.json`），其余为 null
  gitignoreLine: string | null;
}
/// 粘贴 MCP 配置的解析结果（R8）；解析不了时 `error` 说哪一行
export interface McpParseResult {
  servers: McpDefinitionInput[];
  error: { line: number | null; message: string } | null;
}

/// 一个有新版本的 skill（core `UpdateInfo`）
export interface UpdateInfo {
  name: string;
  location: LocationKey;
  dir: string;
  repo: string;
  branch: string;
  /// 「看改动」：`https://github.com/{repo}/commits/{branch}/{path}`
  path: string;
  origin: "sophia" | "skillLock";
  localTreeSha: string | null;
  recordedTreeSha: string;
  /// 按 × 时记下的就是它
  remoteTreeSha: string;
  locallyModified: boolean;
  /// 改过的文件（相对 skill 文件夹）
  changedFiles: string[];
}
export interface UpdateTarget {
  location: LocationKey;
  name: string;
}
/// 查更新的结果（R14 / R15）
export interface UpdateCheck {
  updates: UpdateInfo[];
  checkedAt: number | null;
  /// 提示条该不该出
  stripVisible: boolean;
  fallback: MarketFallback | null;
}
/// 设置 `自动检查 skill 更新` 那一行
/// 外观：跟随系统 / 浅色 / 深色（core `store::Appearance`）
export type Appearance = "system" | "light" | "dark";

/// 界面语言设置：跟随系统 / 简体 / 繁體 / English（core `store::Language`）
export type LanguageSetting = "system" | "zh-Hans" | "zh-Hant" | "en";

/// 界面语言：设置里存的，和此刻实际用的（`跟随系统` 已按系统首选语言解析；core `i18n::Lang`）
export interface UiLanguage {
  setting: LanguageSetting;
  resolved: "zh-Hans" | "zh-Hant" | "en";
}

export interface SkillUpdateSettings {
  autoCheck: boolean;
  lastCheck: number | null;
}

/// 设置「关于」里 `使用统计和错误报告` 那一行（src-tauri/src/report.rs `ReportSettings`）
export interface ReportSettings {
  autoReport: boolean;
  /// 这份构建、这次运行能不能上报（有接收服务地址、没设 DO_NOT_TRACK）；不能时不画开关
  available: boolean;
  /// 有没有接收服务能收反馈（有地址就有；DO_NOT_TRACK 不管它）
  feedback: boolean;
}

/// 上传截图、发送反馈没成的原因（core `report::feedback::Failure`）
export type FeedbackFailure =
  "network" | "rateLimited" | "server" | "tooLarge" | "shotExpired" | "other";

/// 网页侧报给自动上报的两种异常（core `report::Kind::from_frontend`）
export type ReportCountKind = "pageFault" | "uncaught";

// ===== 菜单栏用量（spec 2026-09-26-menubar-usage 第 6 节；与 crates/core/src/usage 一一对应） =====

/// 有用量的 agent，与 agent 注册表、`AgentIcon` 的 id 一致
export type UsageAgentId = "claude-code" | "codex";
/// 取法：Claude 命令行的 `get_usage`、Codex 本机会话记录、`codex app-server`（#608 起不读 Claude 桌面应用的记录）
export type UsageSource = "getUsage" | "rollout" | "appServer";
export type UsageSeverity = "normal" | "warning" | "critical";
export interface UsageWindow {
  /// `session`、`weekly`、`model:<显示名>`、`minutes:<N>`；设置里记主 / 第二窗口用它
  key: string;
  /// 「5 小时」「本周」「本周 · Fable」
  label: string;
  /// 已用 0–100
  usedPercent: number;
  resetsAt: number | null;
  windowMinutes: number | null;
  severity: UsageSeverity;
  active: boolean;
}
export interface UsageReading {
  agent: UsageAgentId;
  source: UsageSource;
  observedAt: number;
  windows: UsageWindow[];
  plan: string | null;
}
export type UsageStatus =
  | { kind: "ok" }
  | { kind: "notInstalled" }
  | { kind: "notSignedIn" }
  | { kind: "noPlanLimits" }
  | { kind: "rateLimited"; until: number }
  | { kind: "failing"; reason: string };
export interface AgentUsage {
  agent: UsageAgentId;
  status: UsageStatus;
  reading: UsageReading | null;
  attemptedAt: number | null;
}
export interface UsageState {
  agents: AgentUsage[];
}
export type UsageDisplayMode = "remaining" | "used";
export type StackedSize = "small" | "medium" | "large";
export type UsageRefresh = "auto" | "off" | "5" | "10" | "15";
/// 每个 agent 在菜单栏上怎么显示（叠放与字号也跟着 agent 走）
export interface AgentDisplay {
  /// 主窗口的 key；null＝没选过，取第一个窗口（没有「自动」）
  primary: string | null;
  /// 第二窗口的 key；null＝无
  secondary: string | null;
  /// 选了第二窗口时上下两行（否则一行「5h 87% | 7d 13%」）
  stacked: boolean;
  stackedSize: StackedSize;
}
/// 用量的一项的键（core `UsageSubject`）：`agent:claude-code`、`agent:codex`、`provider:<提供商 id>`
export type UsageItemKey = string;
export interface UsageSettings {
  menuBarEnabled: boolean;
  displayMode: UsageDisplayMode;
  /// 选进菜单栏的项（集合，最多 2 项，agent 与提供商合计；先后按页面顺序，不存顺序）；null＝没配过，取有用量来源的
  items: UsageItemKey[] | null;
  /// 每项在菜单栏上怎么显示
  perItem: Record<UsageItemKey, AgentDisplay>;
  refresh: UsageRefresh;
}
/// 额度四档（core `usage::format::QuotaLevel`，2026-10-09 状态小脸）：已用 <50% great、50%–<70% fine、
/// 70%–<100% tight、≥100% out
export type QuotaLevel = "great" | "fine" | "tight" | "out";
/// 状态小脸画哪一档（core `usage::format::QuotaFace`，#628）：已用 <20% full、20%–<50% plenty、50%–<70% half、
/// 70%–<90% low、90%–<100% last、≥100% out；边界都在 `QuotaLevel` 的边界里
export type QuotaFace = "full" | "plenty" | "half" | "low" | "last" | "out";
/// 托盘里一个窗口：名字、刻度、文字（剩余 / 已用按设置换算好）
export interface TrayWindowRow {
  /// 窗口的键，同设置里记的主 / 第二窗口（推入页按它列选项，#353）
  key: string;
  label: string;
  percentText: string;
  gaugePercent: number;
  level: QuotaLevel;
  /// 状态小脸画哪一档；读屏词仍按 `level`
  face: QuotaFace;
  /// `level` 是 tight 或 out：加粗（不用颜色）
  emphasize: boolean;
  /// 「4 小时 19 分后重置」「6 天后重置」；已经重置过或没给是 null
  resetText: string | null;
  /// 具体数目的小字（提供商给的已用 / 上限）；agent 是 null
  amountText: string | null;
}
/// 读不到提供商额度的类别与「!」里的原文（core `usage::format::UsageProblem`）
export interface UsageProblem {
  kind: "invalidKey" | "planExpired" | "network" | "rateLimited" | "other";
  detail: string | null;
}
/// 用量的一项（托盘一块、用量页一栏；core `usage::format::UsageItemView`）：块头后的过期弱字、一窗口一行、一句状态
export interface UsageItemView {
  key: UsageItemKey;
  /// 这一块的 id（#606）：同一个 agent 登着几个账号就有几块、`key` 相同，React key 用它
  id: string;
  /// 名字下一行的账号与来源「zheng@example.com · 来自 Claude Code」（#606）；提供商、没认出账号的是 null
  accountText: string | null;
  kind: "agent" | "provider";
  /// 页面上归在哪一组（分组标题用的固定值，与 `kind` 一致）：界面按它分「Agent ｜ 模型提供商」两组
  group: "agent" | "provider";
  /// `Claude` / `Codex`，或提供商列表里的名称
  name: string;
  /// 取标志用的 id（agent 是 agent id）
  brand: string;
  /// 选进了菜单栏（与菜单栏开没开无关）
  inMenuBar: boolean;
  /// 这一项在菜单栏上此刻生效的排法（菜单栏上两项时并排按叠放算；core `usage::format::menu_bar_layout`）
  layout: MenuBarLayout;
  /// 读不到提供商额度的类别；agent 是 null
  problem: UsageProblem | null;
  /// 读数过期（同菜单栏那段变淡的规则）
  stale: boolean;
  /// 读数、条与小脸调淡（规则在 core `UsageItemView::dim`：过期，或原因行说的是画着的这份读数取不到新的）
  dim: boolean;
  /// 块头右端的「3 分钟前更新」；还没有读数是 null
  updatedText: string | null;
  windows: TrayWindowRow[];
  /// 取不到新数的原因、没登录、走 API Key、刚登上时「已登录为 邮箱」等一句；正常时 null
  note: string | null;
  /// 原因行下一行的说明（#608 画板 A1）：「登录 Claude Code」在时说点了会用哪个账号登录哪里，给键时知道上次登录的账号
  /// 就接一句「上次登录的是 邮箱」（#687）；其余 null
  hint: string | null;
  /// 托盘里换掉 `hint` 的短说明（#618、#687）：同 `hint` 何时有
  briefHint: string | null;
  /// 托盘里换掉 `note` 的短句（#618）：给登录键、取首轮用量时没登录写「Claude Code 没有登录」（后半句由句子右端的键说）；
  /// 走 API Key 与其余 null（托盘照用 `note`）
  brief: string | null;
  /// 原因行右端给不给「再试一次」：后端按原因算好（版本可能太旧、没有回应、没能启动、认不出、没找到才给）；
  /// 有 `connect` 时不给
  retry: boolean;
  /// 原因句后「安装方法 ↗」打开的官方安装页：只 Claude 没找到 Claude Code 时有（#608：Sophia 不替用户装）
  installUrl: string | null;
  /// 「登录 Claude Code」那一处（只 Claude 有，#608）：没登录、走 API Key 时原因行右端的键，或登录进行到哪、
  /// 失败的出口；其余 null。句子在 `note`
  connect: ConnectAction | null;
  /// 按量付费提供商的余额（#351）：有它时 `windows` 为空；套餐与 agent 是 null
  balance: BalanceView | null;
  /// 刚在 Sophia 里登上、和上次登录的不是同一个账号（#687）：`note` 说换了账号，原因行加重
  switched: boolean;
}

/// 余额一行（core `usage::format::BalanceView`，#351）：不受「剩余 ｜ 已用」影响，文字都由后端算好
export interface BalanceView {
  /// 「余额」
  label: string;
  /// 「¥23.50」：菜单栏那一段写它（用尽也写金额）
  amountText: string;
  /// 用量页与托盘右端的读数：「¥23.50」，用尽时「已用尽」
  readingText: string;
  /// 「赠送 ¥10.00 · 充值 ¥13.50」：来源给了明细才有
  detailText: string | null;
  /// 服务端说不可用或余额为 0 是用尽，其余充足
  level: QuotaLevel;
}

/// 原因行右端「登录 Claude Code」那一处（core `usage::format::ConnectAction`）
export type ConnectAction =
  /// 默认键「登录 Claude Code」
  | { kind: "offer" }
  /// 句首刻度 +「在浏览器里登录并点授权」，右端「取消」；`reopen` 时下一句「没看到授权页 · 再打开 ↗」
  | { kind: "waiting"; reopen: boolean }
  /// 授权完成、在取首轮用量：键原位忙碌「正在读取」，不可取消
  | { kind: "finishing" }
  /// 失败：右端总有「再试一次」；`detail` 挂在句首「!」上，`manualInstall` 是句后「安装方法 ↗」打开的地址
  /// （版本太旧时后端给，null 不出这颗键）
  | {
      kind: "failed";
      detail: string | null;
      manualInstall: string | null;
    };

/// 点「登录 Claude Code」的结果（gateway `usage::connect::ConnectStart`）：`notFound` 时后端已让调度再认一次
export type ConnectStart = "started" | "notFound" | "busy";
/// 一项在菜单栏上的排法（core `usage::format::MenuBarLayout`）：一个 ｜ 两个并排 ｜ 两行叠放
export type MenuBarLayout = "one" | "sideBySide" | "stacked";
export interface MenuBarSegment {
  key: UsageItemKey;
  /// 取标志用的 id（agent 是 agent id）
  brand: string;
  /// 这一项的名字（同用量页的卡头）：取不到标志时画它的首字母
  name: string;
  lines: string[];
  stale: boolean;
  stackedSize: StackedSize;
}
export interface MenuBarView {
  /// 空：只有 Sophia 图标（菜单栏显示关着）
  segments: MenuBarSegment[];
}
/// 托盘、用量页要画的一份视图，文字全在 core 里算好
export interface UsageView {
  state: UsageState;
  settings: UsageSettings;
  /// 有用量来源的项的键，按页面顺序（命令行登录了、以前登录过却找不到程序）；名字沿用「已登录」
  signedIn: UsageItemKey[];
  /// 托盘各块、用量页「当前用量」各栏，已按页面顺序排好（先 agent，再提供商）
  items: UsageItemView[];
  /// 用量页的预览：打开菜单栏显示后会是的样子（开关关着也照样算）
  menuBar: MenuBarView;
  /// 「显示」里给不给「两个并排」：菜单栏上不到两项才给
  sideBySideAllowed: boolean;
}
