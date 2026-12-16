import { Activity, Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { productLabel } from "./brandsView";
import DomainView, { FolderTip, foldersOf, skillCellKey, type BatchPress } from "./DomainView";
import { cellFlash, type CellFlash } from "./cellFlash.ts";
import { cellKey, SourceKeys, type CellCoach } from "./Matrix";
import { LocationFrame } from "./LocationFrame";
import {
  DiscoverFlow,
  PageUndo,
  PasteInstall,
  PasteKey,
  RepoFlow,
  type InstallContext,
  type RepoFlowHandle,
  type SkillHandle,
} from "./market";
import type { InstallPlaces } from "./market/InstallParts";
import { locationOfNav } from "./market/installView";
import { UpdateStrip } from "./market/UpdateStrip";
import { UpdateDrawerLine, UpdateKey, type UpdateKeyPhase } from "./market/UpdateRow";
import { UpdateFlow } from "./market/UpdateFlow";
import { rowTrigger, useSkillUpdates } from "./market/useSkillUpdates";
import {
  onlyTheseActive,
  restoreUpdates,
  stripOpen,
  updateForRow,
  updateKey as updateKeyOf,
  updateMenuItems,
} from "./market/updateView";
import { useFromFilter, useSourceFilter } from "./FilterRow";
import { OrphanNotice } from "./OrphanNotice";
import {
  copyReadout,
  dupGroupKey,
  dupGroupsOf,
  inAgentsStore,
  recommendKeep,
  dupStripSentence,
  dupStripWanted,
  dupsDone,
  appBundleOf,
  loadDupDismissed,
  saveDupDismissed,
} from "./dupNotice";
import { onlyTheseLabel } from "./market/updateView";
import { orphanTotals } from "./orphanRows";
import { t, tn, useLocale, useOnLocaleChange } from "./i18n";
import { errorSentence } from "./backendError.ts";
import { SkillScopeDialog } from "./SkillScopeDialog.tsx";
import { skillScopeToast, type ScopeNames } from "./skillScopeView.ts";
import { placeInSentence } from "./scopeDialogView.ts";
import { copyDetails } from "./diagnostics.ts";
import {
  columnOfTarget,
  domainOfTarget,
  folderOwner,
  ruleCells,
  unlinkPlan,
  folderLabel,
  keepSideKey,
  mergeSkillPages,
  emptyPlaceText,
  placedPaths,
  refRowKey,
  rowForHandle,
  skillCount,
  skillRowKey,
  type KeepSide,
  type PlacedOrphan,
  type SkillRow,
} from "./skillsView";
import { originNames, originText, type OriginName } from "./originName";
import { displayPath } from "./pathText.ts";
import { matchesFilter } from "./rowFilter";
import { SkillSourcesPage } from "./pages/SkillSourcesPage";
import { skillSourcesModel, type SourcesModel } from "./pages/sourcesModel";
import type { DomainRef } from "./pages/sourcesView";
import { useSources } from "./SourceRow";
import { usePageCommand } from "./shell/menuBus";
import { changeGate } from "./shell/changeGate";
import { GLOBAL_KEY, locationsOf, type Face, type Location } from "./shell/nav";
import { placeCount, rowsByPlace } from "./scopeView";
import {
  Confirm,
  CornerToast,
  Mono,
  NoticePanel,
  RadioRow,
  Toast,
  ToastCount,
  NoticeQueueLive,
  NoticeQueueMore,
  useNoticeQueue,
  type NoticeSlot,
  type ToastAction,
} from "./ui";
import { undoLease, type UndoLease } from "./undoLease.ts";
import { firstScanHint, useHint, type FirstScanHint } from "./hints";
import { coachStore } from "./coach.ts";
import type { AnchorRect } from "./layerPlace.ts";
import {
  batchBusyText,
  deletedOriginalToast,
  deleteCellConfirm,
  unlinkSharedConfirm,
  restoredOriginalToast,
  linksFailedLine,
  clearFailedLine,
  splitFailedLine,
  keepThisConfirm,
  splitConfirm,
  toastFor,
  type FailedItem,
  type ToastItem,
} from "./toastText";
import type {
  AutoLink,
  CellDeleteReasons,
  CellRef,
  CellState,
  CopyRef,
  DomainPage,
  Overview,
  PlannedDeletion,
  ReportEntry,
  ScopeView,
  SkillCopyInfo,
  SyncReport,
  Target,
  UpdateInfo,
} from "./types";

const NO_PLACES: InstallPlaces = { recent: [], sorted: [] };
const NO_TARGETS: Target[] = [];

/// 「只留这份」确认框要的全部：体检结果先拿到，确认框才写得出几条链接改指
interface KeepPane {
  skill: string;
  /// 两方在同名差异表里的行键：留下那份（结果锚它）、挪走那份（删完之前先藏起来）
  keptKey: string;
  otherKey: string;
  /// 再体检一次（计划只存一份，悬停读数时可能被换掉了）
  replan: () => Promise<PlannedDeletion>;
  /// 按下那一刻「只留这份」的位置：结果锚在这里
  at: AnchorRect;
  planId: string;
  /// 两份的来源名（同名来源带区分片段，与存放位置列同一写法）与完整路径
  /// `own`：这一方是 agent 自己目录里的那一份，名字是整句说法（issue #153）
  keptName: OriginName & { own?: boolean };
  otherName: OriginName & { own?: boolean };
  keptPath: string;
  otherPath: string;
  /// 要改指到留下那份的链接条数
  relinked: number;
}

/// 点原件格、有别的 agent 会失去它时的确认框（DESIGN「删除原件」，#481）：体检过、等用户拍板
interface DeletePane {
  ref: CellRef;
  /// 按下那一刻那一格的位置：结果锚在这里（删完这一行就没了，不能再去找格子）
  anchor?: AnchorRect;
  planId: string;
  /// 链接是改指到别处的同名原件（否则是一起清掉）
  relink: boolean;
  /// 体检时确认框要说的事（重新体检后变了就回到确认框）
  reasons: CellDeleteReasons;
  text: ReturnType<typeof deleteCellConfirm>;
  /// 选了「只从这个 agent 删除」（有两个单选时；默认「全部删除」）
  only: boolean;
}

/// 删原件 / 只留这份给出的撤销：提示条上那颗 `撤销` 键与它的 `lease`（撤销随提示条走，#509）
interface OfferedUndo {
  action: ToastAction;
  lease: UndoLease;
}

/// 确认框里标题下的路径行（`留下` / `移到废纸篓` + 完整路径，不截断、太长就折行）与一句后果
/// 不给 `paths` 的（删原件）只有那一句后果；没有受影响的 agent 时正文为空，不画这一句
const confirmPaths = (text: { body: string; paths?: { label: string; path: string }[] }) => (
  <>
    {text.paths ? (
      <div className="mx-keeppaths">
        {text.paths.map((p) => (
          <div key={p.label} className="mx-keeppaths__row">
            <span className="mx-keeppaths__label">{p.label}</span>
            <span className="mx-keeppaths__path">
              <Mono inherit>{p.path}</Mono>
            </span>
          </div>
        ))}
      </div>
    ) : null}
    {text.body ? <div className="mx-keeppaths__body">{text.body}</div> : null}
  </>
);

/// 首次扫描提示条的补充：停在句子上出 `已查找的文件夹` + 完整路径（第二层，#274）；一个都没查到时没有
/// 表格上方那个队位里放的几条（DOM 里的先后，不是队的先后）
const HINT_KEYS = ["orphans", "update", "dup", "first-scan"];

const firstScanTip = (hint: FirstScanHint) =>
  hint.tip.folders.length > 0 ? (
    <FolderTip title={hint.tip.title} folders={hint.tip.folders} />
  ) : undefined;

export interface SkillsTabProps {
  overview: Overview | null;
  /// 自动同步规则；关链前写排除、开链前恢复都靠它（规则本身在来源管理页上管理）
  autoLinks: AutoLink[];
  /// 写入进行中：壳把后台重扫排到它结束之后（不锁页签、不锁项目切换）
  onBusy: (busy: boolean) => void;
  /// 选中位置里的位置（DomainPage.key，见 shell/nav `locationsOf`）：一个时与改版前的单一位置页相同；
  /// 不止一个时（`全部`）并成一张表、名称后多一列 `位置`（spec 2026-09-26-object-first-navigation R6 R7）
  locations: ReadonlyArray<string>;
  /// 位置本身（`全部` / `用户级` / 某个项目）：它变了才清空勾选、收起来源页
  scopeKey: string;
  onRefresh: () => Promise<void>;
  onError: (message: string) => void;
  /// 壳的错误横幅开着（机面顶上的灰面板）：新手提示让位
  banner?: boolean;
  /// 上一轮扫描失败、还没有扫描结果：空态不再停在「正在读取」（原因与 `再试一次` 在壳的横幅里）
  scanFailed?: boolean;
  /// 页面头左端 `我的 ｜ 发现` 此刻在哪一面（spec 2026-09-27-skill-mcp-market R1）：`发现` 时机面换成发现一面，
  /// 这一页不卸载——切回 `我的` 时筛选、勾选照旧
  face?: Face;
  /// 筛选行（R2）：壳画左边的 `位置` 胶囊，右端放这一页给的 `来源` 下拉；结果交给 DomainView / LocationFrame 的 bar 插槽。
  /// `countOf`：项目单子（末位的、⌘P 的）每一项行尾的个数（这一页在这个位置有几个 skill，在当前存放位置筛选下数，#665）
  filterBar?: (
    source: ReactNode,
    countOf?: (location: Location) => number,
    from?: ReactNode,
  ) => ReactNode;
  /// `发现` 一面的安装页要的（当前位置、位置胶囊、agent 名单）；不给时发现列表的 `安装` 不接
  install?: InstallContext;
  /// 装完提示的「去处理」（issue #111）：壳切到 SKILLS · 我的、位置换到看得见这一行的（`goRow`）；
  /// 找到那一行、拉开抽屉归这一页
  onGoToRow?: (domainKey: string) => void;
  /// 空表（一个 skill 都没有、不带筛选）上常驻的 `前往发现`：壳切到 `发现` 一面（#274，#612）
  onDiscover?: () => void;
  /// `发现` 里有没有进行中的工作（安装页开着，#684）：壳据它离开这一页时不卸下这一页
  onDiscoverWork?: (work: boolean) => void;
}

/// 位置页的 skills 页签：页面头右端筛选框 + `管理来源` + `+ 来源`，表格（DomainView → Matrix）。
/// 添加来源页与来源管理页都在机面里推入一页（侧栏留着），位置页在下面不卸载——回来时筛选、滚动、
/// 拉开的抽屉照旧。
///
/// 反馈的位置（DESIGN「反馈的两种形态」「提示条的位置」）：全是浮起的提示小窗，锚在触发处
/// - 单格：乐观更新 + 格子闪一下；成功浮在被点那一格正下方（不带撤销，⌘Z 照旧，约 4 秒淡出）；
///   失败弹回，同一个位置出黑窗说原因
/// - 批量：浮在被按下的键正下方，右对齐该键；动词与键一致，键上读数随之翻转
/// - 只留这份：先出锚定确认；确认后直接删，结果浮在留下那一行下方（无撤销；没删掉同一个位置）
/// - 原件格：先体检、出锚定确认（锚在那一格下）；确认后删原件，结果浮在那一格原来的位置下（无撤销）
/// - 孤链（原件已不在的失效链接，照样成一行）：点格即清除、不确认；结果浮在那一格下（无撤销）
/// - 整个文件夹是链接：点该列任一格出锚定确认（锚在那一格上），确认后拆开、重扫；没成那一格下说原因
/// - 自动规则在背后做了事：底部居中（壳上那一叠）+ 撤销
export default function SkillsTab({
  overview,
  autoLinks,
  onBusy,
  locations,
  scopeKey,
  onRefresh,
  onError,
  banner = false,
  scanFailed = false,
  face = "mine",
  filterBar,
  install,
  onGoToRow,
  onDiscover,
  onDiscoverWork,
}: SkillsTabProps) {
  // `发现` 里有进行中的工作（#684）：切到 `我的` 时那一面留在 Activity 里不卸下，回来仍是那一页
  const [discoverWork, setDiscoverWork] = useState(false);
  const reportDiscoverWork = useCallback(
    (work: boolean) => {
      setDiscoverWork(work);
      onDiscoverWork?.(work);
    },
    [onDiscoverWork],
  );
  // 选中的行键。默认一行不选，选择条不出现（DESIGN「默认值」）；切换侧栏的位置时清空——
  // 跨位置保留会让人回到一个位置时看见「自己没勾过」的行已经勾着
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filterText, setFilterText] = useState("");
  // 来源管理页、添加来源页的位置胶囊用的项目（同安装页；壳没给时只有用户级）
  const places: InstallPlaces = install?.places ?? NO_PLACES;
  // 存放位置页（页面头的 `存放位置`；#638 起没有叠在它上面的订阅文件夹页了）。`menuNonce`：应用菜单「添加 skill 文件夹…」
  // 每按一次换一个值，存放位置页据它展开 `+ 文件夹` 的菜单
  const [manageOpen, setManageOpen] = useState(false);
  const [menuNonce, setMenuNonce] = useState<number | undefined>(undefined);
  // 存放位置页按下的那颗键（返回时焦点还给它）
  const manageKey = useRef<HTMLElement | null>(null);
  const locationsKey = locations.join("\n");
  const closeManage = useCallback(() => {
    setManageOpen(false);
    setMenuNonce(undefined);
  }, []);
  // 「从链接安装」推入页（页面头最右端那颗键、菜单「从链接安装…」，#624）开着没有；那颗键（返回时焦点还给它）
  const [pasteOpen, setPasteOpen] = useState(false);
  const pasteKey = useRef<HTMLSpanElement>(null);
  const closePaste = useCallback(() => setPasteOpen(false), []);
  // 抽屉里 `来自 owner/repo ›` 推入的合集那一叠（#703，`RepoFlow`）：开着没有（盖着表格）；装上、撤销之后加一（合集页重取
  // `✓ 已安装`）
  const repoFlow = useRef<RepoFlowHandle>(null);
  const [repoOpen, setRepoOpen] = useState(false);
  const [repoReload, setRepoReload] = useState(0);
  // 乐观更新：格键 → 点下去之后该画成的状态；重扫回来后撤掉
  const [optimistic, setOptimistic] = useState<Map<string, CellState>>(new Map());
  // 写失败（目录无法写入）的格：扫描不产出 readOnly，只有真的写失败之后由这里构造
  const [readOnly, setReadOnly] = useState<Set<string>>(new Set());
  // 批量写入进行中：按下的那一项（只锁它；过了 0.3 秒门槛旁边出忙碌指示 + 一句）
  // 忙碌那一句（这里与下面两处）存成取文案的函数，画的时候才取：换了界面语言跟着换
  const [keyBusy, setKeyBusy] = useState<{ keyId: string; label: () => string } | null>(null);
  // 点了「只留这份」、正在体检的那一行（键原位忙碌）
  const [keepBusy, setKeepBusy] = useState<string | null>(null);
  // 点了原件格、正在体检的那一格（过了 0.3 秒门槛那一格下方出忙碌指示 + 一句）
  const [originBusy, setOriginBusy] = useState<{
    rowKey: string;
    columnId: string;
    label: () => string;
  } | null>(null);
  // 确认了「拆开」、正在拆的那一格（过了 0.3 秒门槛那一格下方出忙碌指示 + 一句）
  const [splitBusy, setSplitBusy] = useState<{
    rowKey: string;
    columnId: string;
    /// 正在拆的那个文件夹（`全部` 下同一列可以是几个位置的几个文件夹）
    targetId: string;
    label: () => string;
  } | null>(null);
  const [flash, setFlash] = useState<CellFlash>();
  const [cellNotice, setCellNotice] = useState<{
    rowKey: string;
    columnId: string;
    text: string;
  } | null>(null);
  const [keyToast, setKeyToast] = useState<{ keyId: string; node: ReactNode } | null>(null);
  // 单格成功（浮在被点那一格下）：一个槽位，新的替换旧的（id 变了重挂、计时从头来）。第一次建出软链接的那一次
  // 由引导气泡兼任（`coach`，#488），同一个槽位：之后再点哪一格、做别的，它照样被换掉
  const [cellToast, setCellToast] = useState<{
    id: number;
    rowKey: string;
    columnId: string;
    node: ReactNode;
    coach?: CellCoach;
  } | null>(null);
  const cellToastSeq = useRef(0);
  // 引导气泡的看过表：进 skill 页读一次（读到之前不出，宁可这次不出也不出第二次）
  useEffect(() => {
    void coachStore.load();
  }, []);
  // 一行的结果（只留这份、删原件）：锚在按下那一刻「只留这份」/ 那一格的位置。
  // 带撤销的那一窗记着它的 `lease`：撤销作废时（那一窗已卸下，比如切到了 `发现`）这一窗跟着收起，回来不再出一颗撤不了的键
  const [rowToast, setRowToast] = useState<{
    rowKey: string;
    at?: AnchorRect;
    node: ReactNode;
    lease?: UndoLease;
  } | null>(null);
  const [globalToast, setGlobalToast] = useState<ReactNode>(null);
  // 孤链格：点下去就先画成没有这一格（清除的目标状态），做成重扫后数据自己对上，没成弹回
  const [orphanGone, setOrphanGone] = useState<Set<string>>(new Set());
  // 表格上方那一句的 `只看这些`：表格只列孤链行（再按一次、清完或换了范围就回到全部）
  const [orphansOnly, setOrphansOnly] = useState(false);
  /// 同名提示条的 `只看这些`；关掉过的那一批同名（位置 + 名字），本机记住（src/dupNotice.ts）
  // 同名提示条的 `只看这些`：按下那一刻同名的那几行（行键）。只留一份之后剩下的那份照旧在列表里，不跟着消失——
  // 列表只在用户自己换生效范围、换筛选时才变（2026-09-30 产品负责人：「删除了另一份之后，剩下的一份也会直接消失……
  // 剩下的那份还是保留，用户自己切换生效范围的时候列表里的内容才变化」）
  const [dupRows, setDupRows] = useState<Set<string> | null>(null);
  const [dupDismissed, setDupDismissed] = useState<Set<string>>(loadDupDismissed);
  // 刚清完的孤链行：数据里已经没有它了，那一窗还锚在它那一格上待满 4 秒，这期间照原样留着
  const [orphanGhost, setOrphanGhost] = useState<PlacedOrphan | null>(null);
  // 「只留这份」挂起未提交时藏起来的另一份（行键）
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [dupReadout, setDupReadout] = useState<Map<string, string>>(new Map());
  /// 同名几份各自的读数（文件数、改于、内容指纹）：推荐保留哪份据它算（src/dupNotice.ts）
  const [dupInfo, setDupInfo] = useState<Map<string, SkillCopyInfo>>(new Map());

  // 装完提示的「去处理」要看的那一行（位置 key + skill 名）：等 `我的` 重扫出这一行再拉开它的抽屉，拉开了就清掉
  const [handleTarget, setHandleTarget] = useState<(SkillHandle & { nonce: number }) | null>(null);
  // 交给表格的那一次「拉开这一行、滚到眼前」
  const [revealRow, setRevealRow] = useState<{ key: string; nonce: number } | null>(null);

  // 最近一次可撤销的操作（⌘Z、菜单「撤销」与提示条里的「撤销」走同一个）；
  // 有没有可撤的同时报给菜单（没有时「撤销」灰着）
  const undoRef = useRef<(() => void) | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const setUndo = useCallback((fn: (() => void) | null) => {
    undoRef.current = fn;
    setCanUndo(fn !== null);
  }, []);
  /// 一次撤销随它那一窗作废了（#509）：⌘Z 还指着它就不再指
  const dropUndo = useCallback(
    (fn: () => void) => {
      if (undoRef.current === fn) setUndo(null);
    },
    [setUndo],
  );
  // 单格操作排队执行：连点几格时一格一格来，不和彼此抢
  const queue = useRef<Promise<void>>(Promise.resolve());
  const enqueue = (job: () => Promise<void>) => {
    queue.current = queue.current.then(job, job);
    return queue.current;
  };
  // 同名两份「只留这份」的确认框：点了按钮、体检过、等用户拍板
  const [keepPane, setKeepPane] = useState<KeepPane | null>(null);
  // 删除原件的确认框：点了原件格（锚在那一格下）
  const [deletePane, setDeletePane] = useState<DeletePane | null>(null);
  // 移除一条链接会让别的 agent 一起失去它时的确认框（#487）：确认了才移除
  const [unlinkPane, setUnlinkPane] = useState<{
    title: string;
    body: string;
    go: () => void;
  } | null>(null);
  // 修改生效范围的确认框（#498）：生效范围格的 `修改` 或右键「修改生效范围…」点开的那一行
  const [scopeRow, setScopeRow] = useState<SkillRow | null>(null);
  // 「拆开」的确认框：点了整个文件夹是链接那一列的某一格（锚在那一格上）
  const [splitPane, setSplitPane] = useState<{
    ref: CellRef;
    agent: string;
  } | null>(null);

  // 范围里各位置的页（按范围的次序：用户级在前）；还没扫描出页的位置不在里面
  const pages =
    overview === null
      ? []
      : locations.flatMap((key) => overview.domains.find((d) => d.key === key) ?? []);
  const lang = useLocale();
  const view = useMemo(
    () => mergeSkillPages(pages, install?.agents ?? []),
    // 页随每一轮扫描换新；范围不变时只跟着扫描结果走；表里有按当前语言算的文案，换了语言重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overview, locationsKey, lang, install?.agents],
  );
  // 来源名：与「来源」列同一个写法（同名来源带区分片段），与 DomainView 同一个起名函数、同一组来源。
  // 筛选框（⌘F，R9）与筛选行的 `来源` 下拉（R2）都按它认
  const originNamesMap = originNames(
    [...new Set(view.rows.map((row) => row.sourceId))],
    overview?.sources ?? [],
  );
  const originLabelOf = (id: string) =>
    originText(
      originNamesMap.get(id) ?? {
        name: overview?.sources.find((s) => s.id === id)?.label ?? id,
        seg: "",
      },
    );
  // 筛选行右端的 `存放位置` 下拉（R2，原叫「来源」）：只列当前位置里有的存放位置；换了位置、选的不在了回到 `全部`
  const sourceFilter = useSourceFilter(
    overview === null ? null : view.rows.map((row) => originLabelOf(row.sourceId)),
  );
  const rowPathOf = (row: SkillRow) => {
    const source = overview?.sources.find((x) => x.id === row.sourceId);
    return source?.skills.find((k) => k.name === row.skill)?.path;
  };
  /// 这一行的原件从哪里装的（#692 来源，core 按原件路径认）；认不出为 null
  const fromOf = (row: SkillRow) => {
    const path = rowPathOf(row);
    return (path === undefined ? undefined : overview?.installedFrom?.[path]) ?? null;
  };
  // 筛选行的 `来源` 下拉（#692）：个数在当前生效范围与存放位置筛选下数，不管筛选框（同末位的单子）；
  // 换了生效范围、存放位置后选的来源不在了回到 `全部`；常驻，一个认得的来源都没有时单子里只有 `全部`（#704）
  const fromFilter = useFromFilter(
    overview === null
      ? null
      : view.rows.filter((row) => sourceFilter.keeps(originLabelOf(row.sourceId))).map(fromOf),
  );
  // 项目单子（末位的、⌘P 的）的个数（#665）：各位置页里留下的行，口径同 `存放位置` 下拉——只过存放位置筛选。按来源 id 认：
  // 来源名的区分片段按当前视图里的来源算，换个位置同一个来源可能是另一个写法
  const keptSources =
    sourceFilter.value === null
      ? null
      : new Set(
          view.rows
            .filter((row) => originLabelOf(row.sourceId) === sourceFilter.value)
            .map((row) => row.sourceId),
        );
  const placeRows = rowsByPlace(
    overview?.domains ?? [],
    (row) => keptSources === null || keptSources.has(row.sourceId),
  );
  const bar = filterBar?.(
    sourceFilter.picker,
    (location) => placeCount(location, placeRows),
    fromFilter.picker,
  );

  // ---- 去处理（issue #111）：点了之后挡住那一行的筛选都放开（筛选框、存放位置、来源、几条提示的「只看这些」），
  // 壳切到 `我的`、换位置；这一行扫出来以后（装完正在重扫）交给表格拉开抽屉、滚到眼前 ----
  const goToRow = (target: SkillHandle) => {
    setFilterText("");
    sourceFilter.clear();
    fromFilter.clear();
    setDupRows(null);
    setOrphansOnly(false);
    updates.setOnlyThese(false);
    setHandleTarget({ ...target, nonce: Date.now() });
    // 从 `发现` 来的：切回 `我的` 时那一面卸下，装完那一窗随之收起、撤销作废（#509 撤销随提示条走）。
    // 从 `我的` 推入的「从链接安装」装完跳过来（#624）：那一窗在这一面里，照常留着
    onGoToRow?.(target.domainKey);
  };
  const handleRow =
    handleTarget !== null && face === "mine" && overview !== null
      ? rowForHandle(view.rows, handleTarget, hidden)
      : null;
  const handleRowKey = handleRow ? skillRowKey(handleRow) : null;
  useEffect(() => {
    if (handleTarget === null || handleRowKey === null) return;
    setRevealRow({ key: handleRowKey, nonce: handleTarget.nonce });
    setHandleTarget(null);
  }, [handleTarget, handleRowKey]);
  // 又回到 `发现`：还没找到、还没拉开的那一行不再等
  useEffect(() => {
    if (face !== "discover") return;
    setHandleTarget(null);
    setRevealRow(null);
    setPasteOpen(false);
    setRepoOpen(false);
  }, [face]);
  // 存放位置页：直接进，生效范围在页里分节（#638）
  const multi = locations.length > 1;
  /// 应用菜单「添加 skill 文件夹…」：进存放位置页（已开着就停在那里）并展开 `+ 文件夹` 的菜单；开着「从链接安装」时先收起它
  const openAdd = () => {
    setPasteOpen(false);
    repoFlow.current?.closeRepo();
    setManageOpen(true);
    setMenuNonce(Date.now());
  };
  const openManageSources = (at?: HTMLElement | null) => {
    manageKey.current = at ?? null;
    setManageOpen(true);
  };
  usePageCommand("add-source", openAdd);
  /// 推入「从链接安装」（#624）：同一时刻只开它一页——开着存放位置页时先把它收起；已经开着时不再推一层，焦点回到它的输入框
  const openPaste = () => {
    if (pasteOpen) {
      document.querySelector<HTMLInputElement>(".install-link input")?.focus();
      return;
    }
    closeManage();
    repoFlow.current?.closeRepo();
    setPasteOpen(true);
  };
  usePageCommand("install-link", openPaste);
  // 只有一个位置时，`管理来源` 给不给看它订阅了没有（下面的 `useSources`）
  const sourceKey = locations.length === 1 ? locations[0] : null;
  const sourcePage: DomainPage | null = pages.find((p) => p.key === sourceKey) ?? null;

  // ---- 有更新（spec 2026-09-27-skill-mcp-market R14 R15）：`我的` 在眼前时查一次（距上次 6 小时与开关归 core），
  // 与设置里 `自动检查 skill 更新` 那一行看同一份结果。更新、撤销成了，文件变了：重扫 ----
  const updates = useSkillUpdates({
    active: face === "mine",
    onFilesChanged: () => void onRefresh(),
  });
  /// 当前位置里的新版本（`全部`＝范围里每个位置）
  const scopedUpdates = updates.updates.filter((u) => locations.includes(u.location));
  /// 提示条那一句、`只看这些` 按的那几条：整批进行中再加上这一批开始时的（更新成的已从 `scopedUpdates` 拿掉，
  /// 行留到整批结束、句子不变，#619）
  const listedUpdates =
    updates.batch === null
      ? scopedUpdates
      : restoreUpdates(
          scopedUpdates,
          updates.batch.filter((u) => locations.includes(u.location)),
        );
  const onlyUpdates = onlyTheseActive(updates.onlyThese, listedUpdates);
  /// 提示条写的名字按表格里的先后（#605：写出来的那个就是「只看这些」之后的第一行）
  const stripNames = (() => {
    const at = new Map<string, number>();
    view.rows.forEach((r, i) => {
      const key = updateKeyOf({ location: r.domainKey, name: r.skill });
      if (!at.has(key)) at.set(key, i);
    });
    const order = (u: UpdateInfo) => at.get(updateKeyOf(u)) ?? Number.MAX_SAFE_INTEGER;
    return [...listedUpdates].sort((a, b) => order(a) - order(b)).map((u) => u.name);
  })();
  /// `全部更新` 之后当前位置里没更新成的（#605 画板 2A）
  const stripFailures = (updates.failureStrip ?? []).filter((f) => locations.includes(f.location));
  /// 这一行有没有新版本：按原件路径认（同名两份只挂装自那个仓库的那一份）；
  /// 路径对不上（大小写、软链写法）且这个位置里只有这一份时，按位置 + 名字认
  const updateIn = (list: readonly UpdateInfo[], row: SkillRow, path?: string) => {
    const byPath =
      path === undefined
        ? undefined
        : updateForRow(list, { location: row.domainKey, name: row.skill, path });
    if (byPath) return byPath;
    const same = view.rows.filter((r) => r.domainKey === row.domainKey && r.skill === row.skill);
    return same.length === 1
      ? updateForRow(list, { location: row.domainKey, name: row.skill })
      : undefined;
  };
  const updateOf = (row: SkillRow, path?: string) => updateIn(scopedUpdates, row, path);
  /// 这一行常显的 `更新` 键：更新在等时按这一批里各行的进度（#619），不在这一批里的说 `正在更新`
  const updateKey = (u: UpdateInfo) => {
    const trigger = rowTrigger(u);
    const phase: UpdateKeyPhase =
      updates.busy === null ? "idle" : (updates.rows[updateKeyOf(u)] ?? "blocked");
    return (
      <UpdateKey
        info={u}
        onUpdate={() => updates.updateOne(u)}
        phase={phase}
        notice={updates.noticeFor(trigger)}
        noticeAt={updates.notice?.at}
        onNoticeDone={updates.clearNotice}
      />
    );
  };
  // 更新之后纸窗里的 `撤销` 与 ⌘Z 是同一件事：接进这一页的撤销栈，只到纸窗消失为止（#509 撤销随提示条走）
  const updateUndo = updates.undo;
  const updateUndoId = updates.result?.undoId ?? null;
  const updateRun = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!updateUndoId || !updateUndo) {
      // 纸窗没了（撤过、作废）：⌘Z 还指着它就不再指
      if (updateRun.current !== null && undoRef.current === updateRun.current) setUndo(null);
      updateRun.current = null;
      return;
    }
    const run = () => {
      setUndo(null);
      updateUndo();
    };
    updateRun.current = run;
    setUndo(run);
    // 只在出了新的一次可撤销的更新、或它没了时动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateUndoId]);

  // ---- 来源管理页、添加来源页那个位置订阅的来源：来源管理页（规则 + 移除）、添加来源页的候选 ----
  // 还没扫描出页的位置：名字取项目文件夹名，没有列可当目标
  const domainRef: DomainRef = sourcePage
    ? { key: sourcePage.key, label: sourcePage.label }
    : { key: sourceKey ?? GLOBAL_KEY, label: folderLabel(sourceKey ?? GLOBAL_KEY) };
  /// 各位置的来源模型（来源管理页每个位置一份、添加来源页选中的那个位置）：按「位置 + 名字 + 能当目标的列」缓存，
  /// 重扫回来内容没变时给同一个对象，不重读。还没扫描出页的位置：名字取项目文件夹名，没有列可当目标。
  /// 签名里带界面语言：模型里有算好的文案，换了语言要重建
  const models = useRef(new Map<string, { sig: string; model: SourcesModel }>());
  const modelOf = (key: string): SourcesModel => {
    const page = overview?.domains.find((d) => d.key === key);
    const ref: DomainRef = page ? { key, label: page.label } : { key, label: folderLabel(key) };
    const targets = page?.targets ?? NO_TARGETS;
    const sig = `${lang}\n${ref.label}\n${targets.map((t) => `${t.id}:${t.linkedWholeTo ?? ""}`).join("|")}`;
    const hit = models.current.get(key);
    if (hit && hit.sig === sig) return hit.model;
    const model = skillSourcesModel(ref, targets);
    models.current.set(key, { sig, model });
    return model;
  };
  const model = modelOf(domainRef.key);
  /// 位置名：与表格 `位置` 列同一个写法（同名项目带短路径）；表格范围外的位置取扫描出的页名，再不然取文件夹名
  const skillPlaceName = (key: string) =>
    view.places.get(key) ?? overview?.domains.find((d) => d.key === key)?.label ?? folderLabel(key);
  const sources = useSources({
    model,
    domain: domainRef,
    version: overview,
    onChange: onRefresh,
    // R9 去掉了按来源筛选：移除来源之后不用再更新筛选状态
    onRemoved: () => undefined,
    keys: !manageOpen,
  });

  // ---- 新手提示（DESIGN「新手提示条」）：首次扫描只在表里有 skill 时出；一个都没有时空表自己带 `前往发现`（#612） ----
  // 扫描完成＝壳拿到了 overview（它只在一轮扫描真正结束时才给，扫描中是 null，没有半截的中间态）。
  // 盖着添加来源页 / 来源管理页时位置页不在眼前，不算到达；回来再出
  const onPage = !manageOpen;
  const hasSkills = view.rows.length > 0;
  // 让位：壳的错误横幅、确认框（只留这份、拆开、移除来源）开着
  const hintBlocked =
    banner ||
    keepPane !== null ||
    deletePane !== null ||
    splitPane !== null ||
    unlinkPane !== null ||
    sources.confirming;
  const skillsHint = useHint("first-scan-skills", {
    eligible: onPage && hasSkills,
    blocked: hintBlocked,
  });
  // 提示句用的现场数据：这一轮读了哪些 agent 的目录（有目录的列）、表里几个 skill（与列头 `名称 N` 同一个
  // `skillCount`，孤链行不算，#421）、
  // 查找过的文件夹（那几列已存在的目录，悬停里列出）
  const searched = view.columns.flatMap((c) => [...c.targets.values()].filter((t) => t.exists));
  const hintCtx = {
    agents: view.columns
      .filter((c) => [...c.targets.values()].some((t) => t.exists))
      .map((c) => c.label),
    skills: skillCount(view.rows, hidden),
    folders: foldersOf(searched),
  };
  // 首次扫描那条的内容：说明句（悬停列出查找过的文件夹）
  const scanSkills = firstScanHint(hintCtx);
  const learnedCell = skillsHint.learned;
  // 同名原件：当前范围里同一个位置同名的几份（藏起来的行不算，同 ×2 的口径）
  // 几份都在应用包里（ego lite.app 里新旧版本各带一份）：一份都删不了，不算要处理的同名，提示条不为它出
  const dupGroups = dupGroupsOf(
    view.rows,
    (row) => hidden.has(skillRowKey(row as SkillRow)),
    (row) => appBundleOf(rowPathOf(row as SkillRow) ?? "") !== null,
  );
  const onlyDups = dupRows !== null;
  // 有同名时先把几份的读数取齐：推荐标签不等悬停（2026-09-30 产品负责人：「有个推荐的标签，降低用户决策成本」）
  const dupRowsKey = view.rows
    .filter((row) => dupGroups.has(dupGroupKey(row)))
    .map((row) => skillRowKey(row))
    .join("\n");
  useEffect(() => {
    for (const row of view.rows) if (dupGroups.has(dupGroupKey(row))) readoutOf(row);
    // 只在这批同名行变了时取；readoutOf 自己跳过取过的
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dupRowsKey]);
  /// 每组推荐留哪份：行键 → 推荐的那一行的行键 + 理由（提示框的整句、抽屉那段话里的短句）
  const dupAdvice = new Map<string, { keep: string; reason: string; why: string }>();
  for (const key of dupGroups.keys()) {
    const copies = view.rows.filter(
      (row) => dupGroupKey(row) === key && !hidden.has(skillRowKey(row)),
    );
    const pick = recommendKeep(
      copies.map((row) => ({
        key: skillRowKey(row),
        agentsStore: inAgentsStore(rowPathOf(row) ?? ""),
        info: dupInfo.get(skillRowKey(row)),
      })),
    );
    if (pick)
      for (const row of copies)
        dupAdvice.set(skillRowKey(row), { keep: pick.key, reason: pick.reason, why: pick.why });
  }
  // 孤链行：点过的格先去掉；刚清完、数据里已没有的那一行，例行一行还在时照留（ghost 见下）
  const liveOrphans = view.orphans.map((o) => ({
    ...o,
    links: o.links.filter((l) => !orphanGone.has(cellKey(o.key, columnOfTarget(l.targetId)))),
  }));
  // 失效链接那一条（OrphanNotice）：还剩的孤链（点过、正在清的不算）
  const pending = orphanTotals(liveOrphans.filter((o) => o.links.length > 0));
  // 一个位置都没扫描出页时只有空态：表格上方那几条不画，也就不能占着队首
  const hasTable = pages.length > 0;
  // 表格上方的提示排一个队（#418 定稿，取代 2026-09-30 的叠放与常驻的失效链接）：一次只露一条，
  // 按重要和紧急程度——失效链接（出错类：带 !、不能关）→ 同名原件（冲突类：带 !、能关，#513）→
  // 有新版本 → 首次扫描的说明；薄边下「还有 N 条 ˅」浮起一层列出全部（#579）。
  // `filtering`：这一条的 `只看这些` 开着——刚打开的那条提到最前（从设置「查看 N 个更新」跳过来时，
  // 第一帧还没接过 `只看这些`，`wantOnlyThese` 先算上）
  const hintQueue = useNoticeQueue([
    {
      key: "orphans",
      want: hasTable && pending.links > 0,
      tier: "fix",
      say: tn("skills.orphan.notice", pending.links),
      filtering: orphansOnly,
    },
    // `只看这些` 开着时提示条一直在（同名都只留了一份也在）：它是回到全部的那颗键所在的地方
    {
      key: "dup",
      want: hasTable && (onlyDups || dupStripWanted(dupGroups, dupDismissed)),
      tier: "conflict",
      filtering: onlyDups,
    },
    {
      key: "update",
      want:
        hasTable && (stripFailures.length > 0 || stripOpen(updates.stripVisible, listedUpdates)),
      // 没更新成的那一句带红三角、能关：与同名原件同一档
      tier: stripFailures.length > 0 ? "conflict" : "news",
      filtering: updates.onlyThese || updates.wantOnlyThese,
    },
    { key: "first-scan", want: skillsHint.visible, tier: "intro" },
  ]);

  const targetOf = (targetId: string): Target | null =>
    pages.flatMap((p) => p.targets).find((t) => t.id === targetId) ?? null;
  const targetByPath = (path: string): Target | null =>
    pages.flatMap((p) => p.targets).find((t) => t.path === path) ?? null;
  const agentRef = (target: Target | null) =>
    target ? { id: target.scope.harnessId, name: target.label } : undefined;
  const findCell = (ref: CellRef) => {
    for (const p of pages) {
      const row = p.rows.find((r) => r.sourceId === ref.sourceId && r.skill === ref.skill);
      const cell = row?.cells.find((c) => c.targetId === ref.targetId);
      if (cell) return cell;
    }
    return null;
  };
  const stateOf = (ref: CellRef, actual: CellState): CellState => {
    const key = skillCellKey(ref);
    return optimistic.get(key) ?? (readOnly.has(key) ? "readOnly" : actual);
  };

  // ---- 提示条：各自到点消失。回调要稳定，否则 Toast 的计时器每次渲染都重来 ----
  const dismissKey = useCallback(() => setKeyToast(null), []);
  const dismissGlobal = useCallback(() => setGlobalToast(null), []);
  const dismissCell = useCallback(() => setCellToast(null), []);
  const dismissNotice = useCallback(() => setCellNotice(null), []);
  const dismissRow = useCallback(() => setRowToast(null), []);
  /// 单格失败：弹回之后同一个位置（那一格正下方）说原因，替掉那一格的成功窗（一次只一条）
  const failCell = (rowKey: string, columnId: string, text: string) => {
    setCellToast(null);
    setCellNotice({ rowKey, columnId, text });
  };

  // 提示与弹层只属于当次选择；换了范围（切档、切项目）时勾选清空、收起来源页。
  // 按范围本身认，不按位置集合：「项目级 · 全部」下后台重扫多出一个项目，不该清掉手上正做的事。
  // 刚挂上不算换范围：从设置 / MCP 等页按菜单「添加来源…」时，命令在这一页挂上的那一拍才交到（menuBus 留着的那一条），
  // 挂载时再清一遍会把刚打开的添加来源页关掉（#525）
  const [scopeGate] = useState(() => changeGate(scopeKey));
  useEffect(() => {
    if (!scopeGate(scopeKey)) return;
    closeManage();
    setKeepPane(null);
    setDeletePane(null);
    setSplitPane(null);
    setScopeRow(null);
    setKeyToast(null);
    setCellToast(null);
    setRowToast(null);
    setCellNotice(null);
    setOrphansOnly(false);
    setDupRows(null);
    setSelected(new Set());
    setUndo(null);
  }, [scopeKey]);

  // 换了界面语言：存着的成句（提示条、格下那一句、同名两份的读数）是旧语言的，收起、清掉，要用时按新语言重取。
  // 勾选、抽屉、确认框、撤销入口都不动
  useOnLocaleChange(() => {
    setKeyToast(null);
    setCellToast(null);
    setRowToast(null);
    setGlobalToast(null);
    setCellNotice(null);
    setDupReadout(new Map());
  });

  useEffect(() => {
    if (!overview) return;
    // 读数跟着这一轮扫描，文件可能变了
    setDupReadout(new Map());
  }, [overview]);

  // ===== 规则：排除 / 恢复 =====

  /// 这批格里仍在某条自动同步规则范围内的格：关掉前必须先写排除，
  /// 否则下一轮扫描立刻把链接补回来（排除名单按目标记，只管这一格）
  const toExclude = (cells: CellRef[]) => ruleCells(cells, autoLinks, false);
  /// 这批格里被规则覆盖、且在这个目标的排除名单上的：点开时放回规则里
  const toInclude = (cells: CellRef[]) => ruleCells(cells, autoLinks, true);

  /// 这条没做成的一句话：分得出类的说原因，分不出的只写失败句，不硬造原因
  /// 动词带方向：没加到 X / 没从 X 移除（「开启 X」会读成操作应用本身）
  /// 分得出类的（core 按 io 错误类别判的 `failKind`：无法写入、磁盘满、已不在）说人话，否则只写失败句，不拼系统原文（原文在 `detail` 与日志里）
  const reasonOf = (entry: ReportEntry, what: "link" | "unlink", name?: string): string => {
    const target = entry.action.target;
    const agent = name ?? targetByPath(target)?.label ?? target;
    switch (entry.failKind) {
      case "noWrite":
        return t("skills.reason.readOnly", { agent });
      case "diskFull":
        return t("skills.reason.diskFull", { agent });
      case "missing":
        return t("skills.reason.gone", { agent });
      default:
        return what === "link"
          ? t("skills.reason.linkFailed", { agent })
          : t("skills.reason.unlinkFailed", { agent });
    }
  };

  /// 执行一次开 / 关：返回每一格做成没做成。排除 / 恢复在动作之前写，顺序不能反
  const run = async (
    op: "link" | "unlink",
    cells: CellRef[],
  ): Promise<{
    done: CellRef[];
    failed: { ref: CellRef; reason: string; noWrite: boolean }[];
    /// 这一次真的新建了软链接的格（不含建不了链接改放的副本、本来就是想要的样子的）：引导气泡只为它出
    symlinked: CellRef[];
  }> => {
    const actions = op === "link" ? await api.proposeLinks(cells) : await api.proposeUnlinks(cells);
    if (op === "link")
      for (const r of toInclude(cells)) await api.includeAutoLink(r.source, r.target, r.skill);
    else for (const r of toExclude(cells)) await api.excludeAutoLink(r.source, r.target, r.skill);
    const report = actions.length === 0 ? { entries: [] } : await api.applyAll(actions, false);
    const byPath = new Map(report.entries.map((e) => [e.action.targetPath, e]));
    const done: CellRef[] = [];
    const failed: { ref: CellRef; reason: string; noWrite: boolean }[] = [];
    const symlinked: CellRef[] = [];
    for (const ref of cells) {
      const cell = findCell(ref);
      const entry = cell ? byPath.get(cell.path) : undefined;
      if (entry === undefined) {
        // 没有动作：加上时已经是想要的样子了（别处刚改过），算做成；移除时什么都没删，不报「已移除」
        if (op === "link") done.push(ref);
      } else if (entry.outcome.status === "failed") {
        failed.push({
          ref,
          reason: reasonOf(entry, op),
          noWrite: entry.failKind === "noWrite",
        });
      } else {
        done.push(ref);
        if (entry.action.kind === "create") symlinked.push(ref);
      }
    }
    return { done, failed, symlinked };
  };

  /// 写失败里「无法写入目录」的那些格记下来：格子画成斜杠环，点它就是再试一次
  const noteReadOnly = (failed: { ref: CellRef; noWrite: boolean }[], retried: CellRef[]) =>
    setReadOnly((prev) => {
      const next = new Set(prev);
      for (const ref of retried) next.delete(skillCellKey(ref));
      for (const f of failed) if (f.noWrite) next.add(skillCellKey(f.ref));
      return next;
    });

  const setOptimisticFor = (cells: CellRef[], state: CellState | null) =>
    setOptimistic((prev) => {
      const next = new Map(prev);
      for (const ref of cells) {
        if (state === null) next.delete(skillCellKey(ref));
        else next.set(skillCellKey(ref), state);
      }
      return next;
    });

  // ===== 单格：乐观更新 + 闪一下；成功浮一窗 =====

  /// 单格成功：被点那一格正下方浮起 `✓ 加到 [Codex]`（格子所在的行已说明对象，不重复名字），
  /// 替换上一条。加上不带撤销（再点一下格子就恢复了，⌘Z 照旧可用）；移除带 `撤销`（#481：移除的可能是几个文件夹里的
  /// 链接，再点一下加回来的只是这一列自己的那一条，DESIGN「格子与批量的撤销」）。约 4 秒淡出，悬停停表
  const showCellToast = (id: number, op: "link" | "unlink", ref: CellRef, undo?: () => void) => {
    const text = toastFor(op, { done: toastItems([ref]), omitNames: true });
    setCellToast({
      id,
      rowKey: refRowKey(ref),
      columnId: columnOfTarget(ref.targetId),
      node: (
        <Toast
          {...text}
          action={undo ? { label: t("skills.undo.label"), onClick: undo } : undefined}
          onDismiss={dismissCell}
        />
      ),
    });
  };

  /// `undoing`：这是撤销本身——做成了不再出例行一行，也不再留可撤销的操作
  const toggleCell = (ref: CellRef, from: CellState, undoing = false) => {
    const key = skillCellKey(ref);
    const rowKey = refRowKey(ref);
    const columnId = columnOfTarget(ref.targetId);
    setCellNotice(null);

    // 失效的链接：点一下就是重新链接——先清掉指不到东西的那条，再建一条指向这一行的原件
    if (from === "broken") {
      const cell = findCell(ref);
      const stale = view.broken.find((a) => a.targetPath === cell?.path);
      setOptimisticFor([ref], "linked");
      setFlash(cellFlash([[key], "linked"]));
      void enqueue(async () => {
        try {
          if (stale) await api.applyAll([stale], true);
          const result = await run("link", [ref]);
          if (result.failed.length > 0) {
            failCell(rowKey, columnId, result.failed[0].reason);
          } else {
            // 重新链接没有可撤销的反面：出一行交代，不带撤销
            setUndo(null);
            learnedCell();
            showCellToast(++cellToastSeq.current, "link", ref);
          }
          await onRefresh();
        } catch (e) {
          failCell(rowKey, columnId, errorSentence(e));
        } finally {
          setOptimisticFor([ref], null);
        }
      });
      return;
    }

    const op: "link" | "unlink" = from === "linked" ? "unlink" : "link";
    setOptimisticFor([ref], op === "link" ? "linked" : "missing");
    setFlash(cellFlash([[key], op === "link" ? "linked" : "missing"]));
    void enqueue(async () => {
      try {
        const result = await run(op, [ref]);
        noteReadOnly(result.failed, op === "link" ? [ref] : []);
        if (result.failed.length > 0) {
          // 弹回 + 同一个位置（格子正下方）的黑窗说原因
          setOptimisticFor([ref], null);
          failCell(rowKey, columnId, result.failed[0].reason);
        } else if (result.done.length === 0) {
          // 移除时什么都没删（别处刚改过）：不报「已移除」，重扫后按实际画
        } else if (!undoing) {
          // 点过一格、写成了：`first-scan-skills` 教的就是这件事
          learnedCell();
          const back = op === "link" ? "linked" : "missing";
          const id = ++cellToastSeq.current;
          // ⌘Z 撤最新这一次；撤了那一窗直接消失，不另出「已撤销」
          const undo = () => {
            if (undoRef.current === undo) setUndo(null);
            setCellToast((prev) => (prev?.id === id ? null : prev));
            toggleCell(ref, back, true);
          };
          setUndo(undo);
          // 全应用第一次点一格建出软链接：这一次不出提示条，由引导气泡指着这一格说建了什么（#488，DESIGN-components
          // 「引导气泡」兼任提示条）——只有「知道了」、不带撤销（再点一下这一格就是反操作；⌘Z 照旧）。
          // 真正摆出来才记看过；那一格此刻不在窗口里就这次不出、照常出提示条，下次再有机会
          if (result.symlinked.length > 0 && coachStore.can("first-link"))
            setCellToast({
              id,
              rowKey,
              columnId,
              node: t("skills.coach.firstLink", {
                agent: productOf(ref.targetId),
                owner: originPlace(ref.sourceId),
              }),
              coach: {
                dismiss: dismissCell,
                placed: () => void coachStore.show("first-link"),
                missed: () => showCellToast(id, op, ref),
              },
            });
          else showCellToast(id, op, ref);
        }
        await onRefresh();
      } catch (e) {
        failCell(rowKey, columnId, errorSentence(e));
      } finally {
        setOptimisticFor([ref], null);
      }
    });
  };

  /// 引导气泡里原件在哪（`指向 Claude Code 里的原件`）：与格子提示框 `直接读 X 中的原件` 同一种说法——通用仓库
  /// （`~/.agents`、项目里的 `.agents`）说 `通用仓库（.agents）`，别的存放位置说它的名字
  const originPlace = (sourceId: string) => {
    const source = overview?.sources.find((s) => s.id === sourceId);
    const kind = source?.kind;
    const store = kind?.type === "universal" || kind?.type === "projectStore";
    return store ? t("skills.place.store") : (source?.label ?? sourceId);
  };

  /// 一个 agent（目标 id，含没显示的）在名单里的名字：产品名（Claude Code），不写列头的品牌名
  const productOf = (targetId: string) => {
    const harness = targetOf(targetId)?.scope.harnessId ?? columnOfTarget(targetId);
    return productLabel(harness, install?.agents.find((a) => a.id === harness)?.name ?? harness);
  };

  /// 移除一格（#487 拍板 B）：删掉这一列读的所有文件夹里指向这份原件的链接（core `remove_links`），删完这一列
  /// 真的不再有它——经别的文件夹里的链接读到的（linkedVia）删的就是那个文件夹里的那一条。先预览出删到哪几个文件夹，
  /// 那些文件夹是哪些列自己的（含已安装没显示的），它们的「自动加到」先记排除（不然下一轮又补回来）。
  /// 一条没删成，core 已把删掉的按原样建回：排除放回、说哪一家没删成（写名字，不写路径）。
  /// 撤销＝core 按删之前的原样建回（相对链接仍是相对的），都建回了才把排除放回；什么都没删时不报「已移除」
  const removeLinks = (ref: CellRef) => {
    const key = skillCellKey(ref);
    const rowKey = refRowKey(ref);
    const columnId = columnOfTarget(ref.targetId);
    const page = pages.find((p) => p.key === domainOfTarget(ref.targetId));
    const nameAt = (dir: string) => productOf(folderOwner(dir, page) ?? ref.targetId);
    const putBack = async (rules: { source: string; target: string; skill: string }[]) => {
      for (const r of rules) await api.includeAutoLink(r.source, r.target, r.skill);
    };
    setCellNotice(null);
    setOptimisticFor([ref], "missing");
    setFlash(cellFlash([[key], "missing"]));
    void enqueue(async () => {
      try {
        const preview = await api.proposeUnlinks([ref], true);
        if (preview.length === 0) {
          await onRefresh();
          return;
        }
        const { exclude } = unlinkPlan(ref, preview, page, autoLinks);
        for (const r of exclude) await api.excludeAutoLink(r.source, r.target, r.skill);
        const { report, undoId } = await api.removeLinks([ref]);
        const failed = report.entries.find((e) => e.outcome.status === "failed");
        if (failed) {
          await putBack(exclude);
          setOptimisticFor([ref], null);
          failCell(rowKey, columnId, reasonOf(failed, "unlink", nameAt(failed.action.target)));
        } else if (undoId !== null) {
          learnedCell();
          const id = ++cellToastSeq.current;
          const undo = () => {
            if (undoRef.current === undo) setUndo(null);
            setCellToast((prev) => (prev?.id === id ? null : prev));
            setOptimisticFor([ref], "linked");
            setFlash(cellFlash([[key], "linked"]));
            void enqueue(async () => {
              try {
                const back = await api.undoRemoveLinks(undoId);
                const bad = back.entries.find((e) => e.outcome.status === "failed");
                if (bad)
                  failCell(rowKey, columnId, reasonOf(bad, "link", nameAt(bad.action.target)));
                else await putBack(exclude);
                await onRefresh();
              } catch (e) {
                failCell(rowKey, columnId, errorSentence(e));
              } finally {
                setOptimisticFor([ref], null);
              }
            });
          };
          setUndo(undo);
          showCellToast(id, "unlink", ref, undo);
        } else {
          // 什么都没删（副本被改过交还给了 agent 之类）：排除放回，不报「已移除」
          await putBack(exclude);
        }
        await onRefresh();
      } catch (e) {
        failCell(rowKey, columnId, errorSentence(e));
      } finally {
        setOptimisticFor([ref], null);
      }
    });
  };

  const onCell = (ref: CellRef) => {
    const cell = findCell(ref);
    if (!cell) return;
    const state = stateOf(ref, cell.state);
    // 移除会让别的 agent 一起失去它（core 按前后有没有算，`Cell.unlinkLoses`）：先确认；没有就直接移除
    // 没显示的 agent 也算（#487 拍板 A），名单写产品名
    if (state === "linked" || state === "linkedVia") {
      const losers = cell.state === state ? (cell.unlinkLoses ?? []) : [];
      if (losers.length === 0) return removeLinks(ref);
      setCellNotice(null);
      setUnlinkPane({
        ...unlinkSharedConfirm(
          ref.skill,
          targetOf(ref.targetId)?.label ?? "",
          losers.map(productOf),
        ),
        go: () => removeLinks(ref),
      });
      return;
    }
    if (state === "missing" || state === "broken") toggleCell(ref, state);
    // 无法写入：再试一次就是再开一次
    else if (state === "readOnly") toggleCell(ref, "missing");
    // 整个文件夹是链接：先确认拆开（锚在被点的那一格上）
    else if (state === "wholeLinked") askSplit(ref);
    // 原件：先体检、再确认删原件（锚在被点的那一格下）
    else if (state === "own") void askDeleteOriginal(ref);
  };

  /// 那一格此刻在视口里的矩形（确认框、结果的锚）
  const cellAnchorOf = (ref: CellRef): AnchorRect | undefined => {
    const index = view.columns.findIndex((c) => c.id === columnOfTarget(ref.targetId));
    const row = document.querySelector(`[data-row="${CSS.escape(refRowKey(ref))}"]`);
    const r = row?.querySelectorAll(".mx-cell")[index]?.getBoundingClientRect();
    return r ? { top: r.top, left: r.left, right: r.right, bottom: r.bottom } : undefined;
  };

  // ===== 整个文件夹是链接：点该列任一格 → 锚定确认 → 拆开 =====

  const askSplit = (ref: CellRef) => {
    // 这个文件夹正在拆：它的下一次点击不再弹确认（`全部` 下同一列里别的位置是别的文件夹）
    if (splitBusy?.targetId === ref.targetId) return;
    setCellNotice(null);
    setSplitPane({
      ref,
      agent: targetOf(ref.targetId)?.label ?? "",
    });
  };

  /// 确认之后拆开；做成了重扫（整列的记号自己变回逐格状态），没成就在被点那一格下说原因。
  /// 要复制整个文件夹，可能真要等：只锁这一列的格（再点不弹确认），过了 0.3 秒门槛被点那一格
  /// 下方出忙碌指示 + 一句；别的列、别的行照常能点
  const confirmSplit = async (ref: CellRef) => {
    const agent = splitPane?.agent ?? targetOf(ref.targetId)?.label ?? "";
    setSplitPane(null);
    setCellNotice(null);
    setCellToast(null);
    setSplitBusy({
      rowKey: refRowKey(ref),
      columnId: columnOfTarget(ref.targetId),
      targetId: ref.targetId,
      label: () => t("skills.split.busy", { agent }),
    });
    onBusy(true);
    try {
      const report = await api.splitWholeLink(ref.targetId);
      const failed = report.entries.filter((e) => e.outcome.status === "failed");
      const first = failed[0]?.outcome;
      if (first && first.status === "failed") {
        const created = report.entries.filter((e) => e.outcome.status === "created").length;
        failCell(
          refRowKey(ref),
          columnOfTarget(ref.targetId),
          splitFailedLine(created, failed.length, first.reason),
        );
      } else {
        // 做成了：例行一行 `✓ 拆开 [Codex] 的 skills 文件夹`，浮在被点那一格正下方；
        // 不带撤销（DESIGN「拆开」不是可逆的开关，撤销挂不上）
        const text = toastFor("split", {
          done: [{ name: t("toast.split.folder"), agent: agentRef(targetOf(ref.targetId)) }],
        });
        setCellToast({
          id: ++cellToastSeq.current,
          rowKey: refRowKey(ref),
          columnId: columnOfTarget(ref.targetId),
          node: <Toast {...text} onDismiss={dismissCell} />,
        });
      }
    } catch (e) {
      onError(String(e));
    } finally {
      onBusy(false);
      setSplitBusy(null);
    }
    await onRefresh();
  };

  // ===== 孤链：点格清除，不确认（链接本来就指向空处）；没有撤销——重建一条指向空处的链接没有意义 =====

  const clearOrphan = (orphan: PlacedOrphan, targetId: string) => {
    const link = orphan.links.find((l) => l.targetId === targetId);
    if (!link) return;
    const columnId = columnOfTarget(targetId);
    const key = cellKey(orphan.key, columnId);
    setCellNotice(null);
    setOrphanGone((prev) => new Set(prev).add(key));
    void enqueue(async () => {
      try {
        const report = await api.applyAll([link.clear], true);
        const bad = report.entries.find((e) => e.outcome.status === "failed");
        if (bad && bad.outcome.status === "failed") {
          failCell(orphan.key, columnId, clearFailedLine(bad.outcome.reason));
        } else {
          setUndo(null);
          learnedCell();
          setOrphanGhost({ ...orphan, links: orphan.links.filter((l) => l.targetId !== targetId) });
          const text = toastFor("clear", {
            done: [{ name: orphan.skill, agent: agentRef(targetOf(targetId)) }],
            omitNames: true,
          });
          setCellToast({
            id: ++cellToastSeq.current,
            rowKey: orphan.key,
            columnId,
            node: <Toast {...text} onDismiss={dismissCell} />,
          });
        }
        await onRefresh();
      } catch (e) {
        failCell(orphan.key, columnId, errorSentence(e));
      } finally {
        setOrphanGone((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    });
  };

  // ===== 批量：结果浮在被按下的键正下方 =====

  const toastItems = (refs: CellRef[]): ToastItem[] =>
    refs.map((ref) => ({ name: ref.skill, agent: agentRef(targetOf(ref.targetId)) }));

  /// 按下一个键：格子先画成新状态——加上时实心按行错开依次长出来，移除时按行错开依次缩回
  /// （#427，DESIGN-components「格子记号 › 刚写入」；只在原来是 ● 的格上播）；写入排在前面的写入之后（连按几个键一个一个来，不和彼此抢）。只锁按下的那一项；
  /// 过了 0.3 秒门槛它旁边出忙碌指示 + 一句（DESIGN「选择操作条」「反馈的两种形态 › 忙碌」）
  const batch = (press: BatchPress, undoing = false) => {
    const { keyId, op, cells } = press;
    if (cells.length === 0) return Promise.resolve();
    setKeyToast(null);
    setCellToast(null);
    setCellNotice(null);
    setOptimisticFor(cells, op === "link" ? "linked" : "missing");
    setFlash(cellFlash([cells.map(skillCellKey), op === "link" ? "linked" : "missing"]));
    // 选择行的键是 agent 列 id
    const agent =
      keyId === "all"
        ? t("skills.batch.allAgents")
        : (view.columns.find((c) => c.id === keyId)?.label ?? "");
    if (keyId) setKeyBusy({ keyId, label: () => batchBusyText(op, agent) });
    return enqueue(() => batchWrite(press, undoing));
  };

  const batchWrite = async ({ keyId, op, cells, reversible }: BatchPress, undoing: boolean) => {
    onBusy(true);
    let result: Awaited<ReturnType<typeof run>> | null = null;
    try {
      result = await run(op, cells);
    } catch (e) {
      onError(String(e));
    } finally {
      onBusy(false);
      setKeyBusy((prev) => (prev?.keyId === keyId ? null : prev));
    }
    if (result !== null) {
      noteReadOnly(result.failed, op === "link" ? cells : []);
      // 没成的弹回；做成的保持新状态，结果由提示条交代
      setOptimisticFor(
        result.failed.map((f) => f.ref),
        null,
      );
      const done = result.done;
      const text = toastFor(op, {
        done: toastItems(done),
        failed: result.failed.map<FailedItem>((f) => ({
          ...toastItems([f.ref])[0],
          reason: f.reason,
        })),
      });
      // `⌘Z` 始终撤这一次；提示条上的 `撤销` 只在再按一次同一个点撤不回原样时给（BatchPress.reversible）
      const undo =
        done.length > 0 && !undoing
          ? () => {
              setUndo(null);
              void batch(
                { keyId, op: op === "link" ? "unlink" : "link", cells: done, reversible: true },
                true,
              );
            }
          : null;
      setUndo(undo);
      // 结果锚在触发处：选择行里被按的那个点；撤销底部居中那一窗里的自动规则（keyId 空）的，仍出在底部居中
      const corner = keyId === "";
      const dismiss = corner ? dismissGlobal : dismissKey;
      const node = (
        <Toast
          {...text}
          // 写数量，不逐个写名字（`✓ 加到 ✳ 1 个`）；名字在点的提示框里
          names={text.kind === "success" ? undefined : text.names}
          reading={
            text.kind === "success" ? (
              <ToastCount n={done.length} line="toast.count.skills" />
            ) : undefined
          }
          action={
            undo && !reversible ? { label: t("skills.undo.label"), onClick: undo } : undefined
          }
          onDismiss={dismiss}
          onClose={text.tier === "notice" ? dismiss : undefined}
        />
      );
      if (corner) setGlobalToast(node);
      else setKeyToast({ keyId, node });
    }
    await onRefresh();
    setOptimisticFor(cells, null);
  };

  // ===== 原件格：删原件（DESIGN「删除原件」，#481） =====
  // 点下去先体检：没有别的 agent 会失去它就直接删（不弹框）；有就弹确认框说清原因，能只从这个 agent 删除时给两个单选。
  // 删完（或挪进通用仓库之后）提示条带 `撤销`，⌘Z 同一个

  /// 点原件格：先体检（这一格过了 0.3 秒门槛才出忙碌），再直接删或弹确认框
  const askDeleteOriginal = async (ref: CellRef) => {
    const rowKey = refRowKey(ref);
    const columnId = columnOfTarget(ref.targetId);
    // 这一格正在体检：这一下不重复发
    if (originBusy?.rowKey === rowKey && originBusy.columnId === columnId) return;
    setCellNotice(null);
    setCellToast(null);
    const anchor = cellAnchorOf(ref);
    setOriginBusy({ rowKey, columnId, label: () => t("skills.origin.planning") });
    let planned: PlannedDeletion;
    try {
      planned = await api.planDeleteSource(ref.sourceId, ref.skill, ref.targetId);
    } catch (e) {
      failCell(rowKey, columnId, errorSentence(e));
      return;
    } finally {
      setOriginBusy((prev) =>
        prev?.rowKey === rowKey && prev.columnId === columnId ? null : prev,
      );
    }
    const pane = deletePaneOf(ref, anchor, planned);
    if (pane === null) {
      // 没有别的 agent 会失去它：直接删，提示条带撤销
      void confirmDeleteOriginal(
        { ref, anchor, planId: planned.planId, relink: planned.plan.relinkTo !== null },
        false,
      );
      return;
    }
    setDeletePane(pane);
  };

  /// 体检结果 → 确认框；没有别的 agent 会失去它时 null（不弹框）。谁会失去它、因为什么、能不能只从这里删除都是 core 给的
  /// （`plan.cell`，含没显示的 agent，#487），界面只把 id 换成产品名
  const deletePaneOf = (
    ref: CellRef,
    anchor: AnchorRect | undefined,
    planned: PlannedDeletion,
  ): DeletePane | null => {
    const reasons = planned.cell;
    if (
      !reasons ||
      (reasons.alsoRead.length === 0 && reasons.linkHere.length === 0 && !reasons.switch)
    )
      return null;
    const agent = targetOf(ref.targetId)?.label ?? productOf(ref.targetId);
    // core 已排除被点的那一列；这里只把 id 换成产品名、去重
    const namesOf = (ids: readonly string[]) => [...new Set(ids.map(productOf))];
    // 会改用的那一份不在通用仓库里：句中说它所在的存放位置（同名的存放位置用区分片段）
    const switchTo = reasons.switch;
    const placeOf = (path: string) => {
      const sources = overview?.sources ?? [];
      const id = sources.find((s) => s.skills.some((k) => k.path === path))?.id;
      const name =
        id === undefined
          ? undefined
          : originNames([...view.rows.map((r) => r.sourceId), id], sources).get(id);
      return name ? originText(name) : displayPath(path);
    };
    return {
      ref,
      anchor,
      planId: planned.planId,
      relink: planned.plan.relinkTo !== null,
      reasons,
      text: deleteCellConfirm({
        skill: ref.skill,
        agent,
        alsoRead: namesOf(reasons.alsoRead),
        linkHere: namesOf(reasons.linkHere),
        only: reasons.only
          ? { gained: namesOf(reasons.only.gained), share: reasons.only.share }
          : undefined,
        switchTo: switchTo
          ? {
              agents: namesOf(switchTo.agents),
              place: switchTo.toStore ? undefined : placeOf(switchTo.to),
            }
          : undefined,
      }),
      only: false,
    };
  };

  /// 删（或只从这个 agent 删除＝挪进通用仓库）：这一行先藏起来、做完重扫再放开；结果浮在那一格原来的位置下。
  /// `confirmed`：用户在确认框里点了删除（没弹框的直接删传 false：要确认的计划后端会拒绝）
  const confirmDeleteOriginal = async (
    pane: Pick<DeletePane, "ref" | "anchor" | "planId" | "relink"> &
      Partial<Pick<DeletePane, "only" | "reasons">>,
    confirmed = true,
  ) => {
    setDeletePane(null);
    const { ref } = pane;
    const only = pane.only === true;
    const rowKey = refRowKey(ref);
    setHidden((prev) => new Set(prev).add(rowKey));
    // 删除（跨卷时整份复制）期间按下后台重扫：文件监视触发的扫描不在半路读到挪了一半的样子
    onBusy(true);
    const cannot = (reason: string) => (
      <Toast
        kind="cannot"
        sentence="toast.line.deleteOriginal.cannot"
        names={[ref.skill]}
        reason={reason}
        onDismiss={dismissRow}
        onClose={dismissRow}
      />
    );
    const unhide = () =>
      setHidden((prev) => {
        const next = new Set(prev);
        next.delete(rowKey);
        return next;
      });
    let node: ReactNode = null;
    let offered: OfferedUndo | null = null;
    try {
      let result: Awaited<ReturnType<typeof api.deleteSource>>;
      try {
        result = await api.deleteSource(pane.planId, { confirmed, only });
      } catch {
        // 计划只存一份，可能被别处的体检换掉了：重新体检一次；要问的事变了就回到确认框，没变照原来的选择删
        const again = await api.planDeleteSource(ref.sourceId, ref.skill, ref.targetId);
        const next = deletePaneOf(ref, pane.anchor, again);
        const same =
          next === null
            ? pane.reasons === undefined
            : JSON.stringify(next.reasons) === JSON.stringify(pane.reasons);
        if (!same) {
          unhide();
          if (next === null) {
            await confirmDeleteOriginal(
              { ...pane, planId: again.planId, relink: again.plan.relinkTo !== null },
              false,
            );
            return;
          }
          setDeletePane(next);
          return;
        }
        result = await api.deleteSource(again.planId, { confirmed, only });
      }
      const { report, undoId } = result;
      const [first, ...links] = report.entries;
      const failed = links.filter((e) => e.outcome.status === "failed");
      const bad = failed[0]?.outcome;
      // 界面上没有别的退路：能撤销就给 `撤销`（DESIGN「删除原件」）；原件动了就是一次写入，⌘Z 跟着换成它
      offered =
        first?.outcome.status === "failed"
          ? null
          : offerDeleteUndo(undoId, ref.skill, rowKey, pane.anchor);
      const undo = offered?.action;
      if (first?.outcome.status === "failed") node = cannot(first.outcome.reason);
      else if (bad && bad.status === "failed")
        // 原件已删（或挪走），但有链接没处理好：逐条上报的结果汇成一句，不偷偷跳过
        node = (
          <Toast
            kind="partial"
            sentence="toast.line.deleteOriginal.partial"
            names={[ref.skill]}
            reason={
              undoId === null
                ? linksFailedLine(
                    pane.relink || only ? "trashRelink" : "trashClear",
                    failed.length,
                    bad.reason,
                  )
                : linksFailedLine(
                    pane.relink || only ? "relink" : "clear",
                    failed.length,
                    bad.reason,
                  )
            }
            action={undo}
            onDismiss={dismissRow}
            onClose={dismissRow}
          />
        );
      else
        node = (
          <Toast
            {...deletedOriginalToast(
              ref.skill,
              undoId !== null,
              only ? agentRef(targetOf(ref.targetId)) : undefined,
            )}
            action={undo}
            onDismiss={dismissRow}
          />
        );
    } catch (e) {
      node = cannot(errorSentence(e));
      // 那一窗没带上撤销：撤销随之作废
      offered?.lease.end();
      offered = null;
    } finally {
      onBusy(false);
    }
    await onRefresh();
    unhide();
    if (node !== null) setRowToast({ rowKey, at: pane.anchor, node, lease: offered?.lease });
  };

  /// 删原件 / 只留这份动了原件之后：提示条上的 `撤销` 与 ⌘Z 是同一个（issue #153），只到那一窗消失为止
  /// （#509 撤销随提示条走：消失时暂存的原件当场移进废纸篓、⌘Z 不再指着它；下一次写入照旧把 ⌘Z 换走）；
  /// 没有撤销 id（跨磁盘直接进了废纸篓）时 ⌘Z 也不再指着更早的那一次。返回提示条上那颗键（带 `lease`）
  const offerDeleteUndo = (
    undoId: string | null,
    skill: string,
    rowKey: string,
    at: AnchorRect | undefined,
  ): OfferedUndo | null => {
    if (undoId === null) {
      setUndo(null);
      return null;
    }
    const lease = undoLease(() => {
      void api.releaseUndo(undoId).catch(() => undefined);
      dropUndo(run);
      setRowToast((cur) => (cur?.lease === lease ? null : cur));
    });
    const run = () => {
      if (!lease.take()) return;
      if (undoRef.current === run) setUndo(null);
      void undoDeleteOriginal(undoId, skill, rowKey, at);
    };
    setUndo(run);
    return { action: { label: t("skills.undo.label"), onClick: run, lease }, lease };
  };

  /// 撤销删原件（删原件与只留这份共用）：原件放回原处、链接复原，重扫后在原来那一格下说结果
  const undoDeleteOriginal = async (
    undoId: string,
    skill: string,
    rowKey: string,
    at: AnchorRect | undefined,
  ) => {
    dismissRow();
    let text: ReturnType<typeof restoredOriginalToast>;
    try {
      const report = await api.undoDeleteSource(undoId);
      const [first, ...links] = report.entries;
      const reasons = (entries: typeof links) =>
        entries.flatMap((e) => (e.outcome.status === "failed" ? [e.outcome.reason] : []));
      text = restoredOriginalToast(skill, {
        bodyBack: first?.outcome.status !== "failed",
        failed: first?.outcome.status === "failed" ? reasons([first]) : reasons(links),
      });
    } catch (e) {
      text = restoredOriginalToast(skill, { bodyBack: false, failed: [errorSentence(e)] });
    }
    await onRefresh();
    setRowToast({
      rowKey,
      at,
      node: (
        <Toast
          {...text}
          onDismiss={dismissRow}
          onClose={text.kind === "success" ? undefined : dismissRow}
        />
      ),
    });
  };

  // ===== 修改生效范围（#498，同 MCP 的入口与确认框）=====
  // 计划与执行都在 core（`skill_scope`）：弹窗每改一次选择问一次计划，确认后凭 planId 执行；结果底部居中（触发它的墨键
  // 随确认框关掉了），带 `撤销`，与 ⌘Z 同一个，一次操作一次撤销；撤销随那一窗走（#509，同删原件）

  /// 产品名（同列头）：装了的按品牌目录里的名字，没装的退回 core 给的名字
  const agentName = (id: string, fallback: string) =>
    productLabel(id, install?.agents.find((a) => a.id === id)?.name ?? fallback);
  /// 目标 id → 目标（含没显示的已安装 agent）
  const scopeTarget = (targetId: string) => {
    for (const d of overview?.domains ?? []) {
      const target = [...d.targets, ...(d.hiddenTargets ?? [])].find((x) => x.id === targetId);
      if (target) return target;
    }
    return undefined;
  };
  const scopeNames: ScopeNames = {
    place: skillPlaceName,
    agent: (reach) => agentName(reach.key, reach.label),
    // 目标 id → 产品（含没显示的已安装 agent）：「!」里「将无法使用它」的原因按产品认
    product: (targetId) => scopeTarget(targetId)?.scope.harnessId,
    // 被替换的那一处在谁的文件夹里（#633）：产品名，同列头
    label: (targetId) => {
      const target = scopeTarget(targetId);
      return target ? agentName(target.scope.harnessId, target.label) : undefined;
    },
  };

  /// 生效范围格的 `修改`（或右键「修改生效范围…」）：扫描已标出整行改不了的（`scopeOff`：外置盘上的原件、还没有别的
  /// 生效范围）不开弹窗，在那一格上说原因（键这时已画成禁用，悬停也说同一句）；其余打开确认框，在里面问计划
  const openScope = (row: SkillRow, trigger: HTMLElement) => {
    if (row.scopeOff !== undefined) {
      const r = trigger.getBoundingClientRect();
      setRowToast({
        rowKey: skillRowKey(row),
        at: { top: r.top, left: r.left, right: r.right, bottom: r.bottom },
        node: (
          <Toast kind="cannot" message={row.scopeOff} onDismiss={dismissRow} onClose={dismissRow} />
        ),
      });
      return;
    }
    setScopeRow(row);
  };

  /// 确认了：执行 core 存着的那份计划；做成了给 `撤销`（⌘Z 同一个），中途失败已全部退回的说失败
  const changeScope = async (planId: string, plan: ScopeView) => {
    setScopeRow(null);
    setRowToast(null);
    setCellToast(null);
    onBusy(true);
    let node: ReactNode = null;
    let offered: OfferedUndo | null = null;
    try {
      const changed = await api.changeSkillScope(planId);
      const { details, ...text } = skillScopeToast(plan, changed, scopeNames);
      offered =
        changed.undoId === null ? null : offerScopeUndo(changed.undoId, plan.skill, () => node);
      if (changed.undoId === null) setUndo(null);
      // 退回不完整：没退回的路径在记号「!」的悬浮卡里，这一窗不自己走（要细看、要复制）
      node = (
        <Toast
          {...text}
          details={
            details === undefined
              ? undefined
              : { text: details, onCopy: (raw: string) => copyDetails(raw) }
          }
          action={offered?.action}
          onDismiss={details === undefined ? dismissGlobal : undefined}
          onClose={text.kind === "success" ? undefined : dismissGlobal}
        />
      );
    } catch (e) {
      // 那一窗没带上撤销：撤销随之作废
      offered?.lease.end();
      offered = null;
      node = (
        <Toast
          kind="cannot"
          sentence="mcp.scope.toastMoveCannot"
          place={
            plan.dest === null ? "" : placeInSentence(plan.dest.key, skillPlaceName(plan.dest.key))
          }
          names={[plan.skill]}
          reason={errorSentence(e)}
          onDismiss={dismissGlobal}
          onClose={dismissGlobal}
        />
      );
    } finally {
      onBusy(false);
    }
    await onRefresh();
    setGlobalToast(node);
  };

  /// 修改生效范围之后：提示条上的 `撤销` 与 ⌘Z 是同一个，只到那一窗消失为止（#509 撤销随提示条走，同删原件：
  /// 消失时这次暂存的当场移进废纸篓、⌘Z 不再指着它；下一次写入照旧把 ⌘Z 换走）。`shown` 取那一窗：
  /// 作废时（那一窗已卸下，比如切到了 `发现`）它还挂着就收起，回来不再出一颗撤不了的键。返回提示条上那颗键（带 `lease`）
  const offerScopeUndo = (undoId: string, skill: string, shown: () => ReactNode): OfferedUndo => {
    const lease = undoLease(() => {
      void api.releaseUndo(undoId).catch(() => undefined);
      dropUndo(run);
      setGlobalToast((cur) => (cur !== null && cur === shown() ? null : cur));
    });
    const run = () => {
      if (!lease.take()) return;
      if (undoRef.current === run) setUndo(null);
      void undoScope(undoId, skill);
    };
    setUndo(run);
    return { action: { label: t("skills.undo.label"), onClick: run, lease }, lease };
  };

  /// 撤销修改生效范围：原件挪回、软链接指回、复制的那份与被替换 / 一并删除的那份放回，订阅与记录改回；
  /// 被改动过的不硬撤，逐条如实说
  const undoScope = async (undoId: string, skill: string) => {
    setGlobalToast(null);
    onBusy(true);
    let node: ReactNode;
    try {
      const { report, kept } = await api.undoSkillScope(undoId);
      const failed = report.entries.flatMap((e) =>
        e.outcome.status === "failed" ? [e.outcome.reason] : [],
      );
      // 整次没撤（#553：原件放不回去，什么都没动）时只有那一条且失败：做不成，不说部分失败
      const kind =
        failed.length === 0
          ? "success"
          : failed.length === report.entries.length
            ? "cannot"
            : "partial";
      node = (
        <Toast
          kind={kind}
          sentence={kind === "cannot" ? "mcp.scope.toastUndoCannot" : "mcp.scope.toastUndo"}
          names={[skill]}
          reason={failed[0]}
          // 被替换的那份放不回原处、整次没撤（#633）：它还暂存着，给人找得到
          secondary={
            kept === null
              ? undefined
              : { label: t("skills.scope.revealReplaced"), onClick: () => reveal(kept) }
          }
          onDismiss={dismissGlobal}
          onClose={failed.length > 0 ? dismissGlobal : undefined}
        />
      );
    } catch (e) {
      node = (
        <Toast
          kind="cannot"
          sentence="mcp.scope.toastUndoCannot"
          names={[skill]}
          reason={errorSentence(e)}
          onDismiss={dismissGlobal}
          onClose={dismissGlobal}
        />
      );
    } finally {
      onBusy(false);
    }
    await onRefresh();
    setGlobalToast(node);
  };

  // ===== 同名：只留这份 =====
  // DESIGN「页面还是弹层」：删用户的原件先确认（锚在按钮上），确认后直接删、不挂起；
  // 结果是例行一行 + `撤销`（2026-09-25 起：另一份放回原处、改指过的链接指回去）

  const keepThis = async (kept: KeepSide, other: KeepSide, at: AnchorRect) => {
    const sources = overview?.sources ?? [];
    // 与存放位置列同一套：按表里出现的来源算，同名来源才分得开
    const names = originNames(
      view.rows.map((r) => r.sourceId),
      sources,
    );
    // agent 自己目录里的那一份（issue #153）没有来源名：整句说成「Claude Code 自己那份」，句子里不再接「的」
    const nameOf = (side: KeepSide): OriginName & { own?: boolean } =>
      "row" in side
        ? (names.get(side.row.sourceId) ?? { name: side.row.sourceId, seg: "" })
        : { name: t("skills.dup.agentOwnCopy", { agent: side.copy.agent }), seg: "", own: true };
    const pathOf = (side: KeepSide): string => {
      if (!("row" in side)) return side.copy.path;
      const source = sources.find((s) => s.id === side.row.sourceId);
      return (
        source?.skills.find((k) => k.name === side.row.skill)?.path ??
        `${source?.path ?? side.row.sourceId}/${side.row.skill}`
      );
    };
    const refOf = (side: KeepSide): CopyRef =>
      "row" in side ? { sourceId: side.row.sourceId } : { targetId: side.copy.targetId };
    const skill = "row" in kept ? kept.row.skill : kept.copy.skill;
    // 两份都是表格里的行：照旧（另一份的存放位置里找别处同名的改指）；有一方是 agent 自己那一份：
    // 明确改指到留下的这份（它不在任何存放位置里，按存放位置找不到它）
    const replan = () =>
      "row" in kept && "row" in other
        ? api.planDeleteSource(other.row.sourceId, other.row.skill)
        : api.planKeepCopy(skill, refOf(kept), refOf(other));
    const rowKey = keepSideKey(kept);
    // 同一行正在体检：这一下不重复发
    if (keepBusy === rowKey) return;
    // 点下去到确认框出来之间要体检：键原位忙碌（过了 0.3 秒门槛才出刻度），只锁这一颗
    setKeepBusy(rowKey);
    let planned;
    try {
      planned = await replan();
    } catch (e) {
      onError(String(e));
      return;
    } finally {
      setKeepBusy((prev) => (prev === rowKey ? null : prev));
    }
    if (planned.plan.inGit !== null) {
      setRowToast({
        rowKey,
        at,
        node: (
          <Toast
            kind="cannot"
            sentence="toast.line.cannot.keepThis"
            names={[skill]}
            reason={t("skills.keep.inGit", { path: planned.plan.inGit })}
            onDismiss={dismissRow}
            onClose={dismissRow}
          />
        ),
      });
      return;
    }
    setKeepPane({
      skill,
      keptKey: rowKey,
      otherKey: keepSideKey(other),
      replan,
      at,
      planId: planned.planId,
      keptName: nameOf(kept),
      otherName: nameOf(other),
      keptPath: pathOf(kept),
      otherPath: planned.plan.path,
      relinked: placedPaths(planned.plan).length,
    });
  };

  /// 确认之后：立即删掉另一份（先藏起来，删完重扫再放开）
  const confirmKeep = async (pane: KeepPane) => {
    setKeepPane(null);
    const { skill, keptKey, otherKey } = pane;
    setHidden((prev) => new Set(prev).add(otherKey));
    let ok = false;
    let undoId: string | null = null;
    // 提示条上的 `撤销` 与 ⌘Z 是同一个
    let offered: OfferedUndo | null = null;
    try {
      let report: SyncReport;
      try {
        ({ report, undoId } = await api.deleteSource(pane.planId));
      } catch {
        // 计划只存一份，悬停读数时可能被换掉了：重新体检一次再删（仓库里的照旧不代删）
        const again = await pane.replan();
        if (again.plan.inGit !== null)
          throw new Error(t("skills.keep.inGitError", { path: again.plan.inGit }));
        ({ report, undoId } = await api.deleteSource(again.planId));
      }
      // 另一份挪走了就是一次写入：⌘Z 换成这一次的撤销（有链接没改指成也一样，撤销把挪走的那份放回来）；
      // 挪不走时什么都没动，⌘Z 照旧
      if (report.entries[0]?.outcome.status !== "failed")
        offered = offerDeleteUndo(undoId, skill, keptKey, pane.at);
      const bad = report.entries.find((e) => e.outcome.status === "failed");
      if (bad && bad.outcome.status === "failed") {
        // 删掉另一份失败：同「只留这份」的结果，浮在留下那一行下方
        setRowToast({
          rowKey: keptKey,
          at: pane.at,
          lease: offered?.lease,
          node: (
            <Toast
              kind="cannot"
              sentence="toast.line.cannot.keepThis"
              names={[skill]}
              reason={bad.outcome.reason}
              action={offered?.action}
              onDismiss={dismissRow}
              onClose={dismissRow}
            />
          ),
        });
      } else ok = true;
    } catch (e) {
      onError(String(e));
      // 没出那一窗：撤销随之作废
      offered?.lease.end();
    }
    await onRefresh();
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(otherKey);
      return next;
    });
    if (!ok) return;
    const text = toastFor("keepThis", {
      done: [{ name: skill }],
      keepLabel: originText(pane.keptName),
      keepOwn: pane.keptName.own,
    });
    setRowToast({
      rowKey: keptKey,
      at: pane.at,
      lease: offered?.lease,
      node: <Toast {...text} action={offered?.action} onDismiss={dismissRow} />,
    });
  };

  /// 同名两份的读数：×2 的提示框要同时列两份，所以一次把同名的几份都取了（取过的不再取）
  const dupHover = (row: SkillRow) => {
    for (const copy of view.rows.filter(
      (r) => r.domainKey === row.domainKey && r.skill === row.skill,
    ))
      readoutOf(copy);
  };
  const readoutOf = (row: SkillRow) => {
    const key = skillRowKey(row);
    if (dupReadout.has(key)) return;
    // 先占位，悬停来回扫时不重复取。读数走只读的 skill_copy_info，不借删除体检（那会顶掉正等确认的删除计划）
    setDupReadout((prev) => new Map(prev).set(key, ""));
    void api
      .skillCopyInfo(row.sourceId, row.skill)
      .then((info) => {
        setDupInfo((prev) => new Map(prev).set(key, info));
        setDupReadout((prev) => new Map(prev).set(key, copyReadout(info)));
      })
      .catch(() => undefined);
  };

  // ===== 自动规则在背后做了事：底部居中（壳上那一叠）+ 撤销；格子直接是新状态，不闪 =====

  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const batchRef = useRef(batch);
  batchRef.current = batch;
  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];
    void listen<SyncReport>("auto-linked", ({ payload }) => {
      const created = payload.entries.filter((e) => e.outcome.status === "created");
      if (created.length === 0) return;
      const all = pagesRef.current;
      const refs: CellRef[] = [];
      const items: ToastItem[] = [];
      for (const e of created) {
        const target = all.flatMap((p) => p.targets).find((t) => t.path === e.action.target);
        items.push({ name: e.action.itemName, agent: agentRef(target ?? null) });
        const row = all
          .flatMap((p) => p.rows)
          .find(
            (r) =>
              r.skill === e.action.itemName && r.cells.some((c) => c.path === e.action.targetPath),
          );
        if (row && target)
          refs.push({ sourceId: row.sourceId, skill: row.skill, targetId: target.id });
      }
      const undo =
        refs.length > 0
          ? () => {
              setUndo(null);
              setGlobalToast(null);
              void batchRef.current(
                { keyId: "", op: "unlink", cells: refs, reversible: true },
                true,
              );
            }
          : null;
      setUndo(undo);
      const text = toastFor("autoLink", { done: items });
      setGlobalToast(
        <Toast
          {...text}
          names={items.length > 2 ? undefined : text.names}
          reading={
            items.length > 2 ? <ToastCount n={items.length} line="toast.count.skills" /> : undefined
          }
          action={undo ? { label: t("skills.undo.label"), onClick: undo } : undefined}
          onDismiss={dismissGlobal}
          onClose={dismissGlobal}
        />,
      );
    }).then((un) => (disposed ? un() : unlistens.push(un)));
    return () => {
      disposed = true;
      unlistens.forEach((un) => un());
    };
    // 监听只注册一次；读当前页走 ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ===== 渲染 =====

  // `发现` 一面：页面头右端换成搜索框与 `从链接安装`，没有筛选行（R4）；底部居中那一叠照常在
  // 装上了：`我的` 重扫、列表的 `✓ 已安装` 跟着变；撤销交给这一页的撤销栈（⌘Z），只到装完那一窗消失为止（#509）
  // 离开 `发现` 时有进行中的工作（#684）：这一面留在 Activity 里（state 留着、effect 拆掉），切回来仍是那一页。
  // 两种返回都把它放在第一个位置，切面时 React 认得是同一个
  const discoverFlow =
    install && (face === "discover" || discoverWork) ? (
      <Activity mode={face === "discover" ? "visible" : "hidden"}>
        <DiscoverFlow
          domain="skills"
          context={install}
          onChanged={onRefresh}
          onUndoable={setUndo}
          onUndoGone={dropUndo}
          onError={onError}
          onHandle={goToRow}
          onWork={reportDiscoverWork}
        />
      </Activity>
    ) : null;
  if (face === "discover") {
    return (
      <>
        {discoverFlow}
        <PageUndo run={() => undoRef.current?.()} can={canUndo} />
        {globalToast ? <CornerToast>{globalToast}</CornerToast> : null}
      </>
    );
  }

  /// 存放位置页（二级页，#638）：按生效范围分节，每个文件夹一行自动同步开关、`打开 ↗`、`移除`，`+ 文件夹` 在它的页面头。
  /// 开着时最后一个文件夹被移除，它自己出空态，不跟着收起
  const managePage = manageOpen ? (
    <SkillSourcesPage
      keys={locationsOf(
        "all",
        places.sorted.map((p) => p.key),
      )}
      initial={locationOfNav(scopeKey as Location)}
      placeName={skillPlaceName}
      modelOf={modelOf}
      version={overview}
      onChange={onRefresh}
      // 加上了一个文件夹：`first-scan-skills` 也算学会
      onAdded={() => skillsHint.learned()}
      onClose={closeManage}
      returnFocus={() => manageKey.current}
      openMenu={menuNonce}
    />
  ) : null;
  /// 页面头右端：筛选框 + `存放位置`（表格还没有时也照常放，页面头不跳）。添加不在一级页面：
  /// 在存放位置管理页的 `+ 存放位置`（2026-09-30 产品负责人：「添加原件位置会变成一个不常用的」），
  /// 应用菜单「添加来源…」照旧直达添加页。范围里一个位置都没有（没有检测到项目）时不给：没有地方可加
  /// 页面头最右端的 `+ 从链接安装`（#624）：不随范围里有没有位置变（生效范围在推入页里选）
  const pasteKeyNode = install ? (
    <PasteKey domain="skills" keyRef={pasteKey} onClick={openPaste} />
  ) : null;
  const sourceKeys = (
    <>
      {locations.length > 0 ? <SourceKeys onManage={openManageSources} /> : null}
      {pasteKeyNode}
    </>
  );
  /// 推入页与装完那一窗：挂在 `我的` 每一种样子（扫描中、没有页、表格）的同一个位置，换样子时不卸载
  const pasteFlow = install ? (
    <PasteInstall
      domain="skills"
      open={pasteOpen}
      onClose={closePaste}
      context={install}
      onChanged={() => {
        setRepoReload((k) => k + 1);
        return onRefresh();
      }}
      onUndoable={setUndo}
      onUndoGone={dropUndo}
      onError={onError}
      onHandle={goToRow}
      onLanded={(row) => goToRow({ domainKey: row.domainKey, skill: row.name })}
      returnFocus={() => pasteKey.current?.querySelector("button") ?? null}
      layers={(done) => (
        <RepoFlow
          ref={repoFlow}
          context={install}
          reloadKey={repoReload}
          onDone={done}
          onOpen={setRepoOpen}
        />
      )}
    />
  ) : null;
  const withPaste = (page: ReactNode) => (
    <>
      {discoverFlow}
      {page}
      {pasteFlow}
    </>
  );

  if (!overview) {
    return withPaste(
      <LocationFrame
        filterText={filterText}
        onFilterText={setFilterText}
        actions={sourceKeys}
        enabled={!manageOpen && !pasteOpen && !repoOpen}
        bar={bar}
        empty={
          scanFailed
            ? { description: t("skills.scanning.failed"), art: "emptyFolder" }
            : { description: t("skills.scanning.reading"), busy: true, art: "scanning" }
        }
      />,
    );
  }
  /// 空态里说的地方：选 `全部` 时说「本机」（只有用户级一个位置时也不写成「用户级」，2026-09-29 产品负责人真机），
  /// 一个位置写它的名字，几个位置合起来说。有没有 agent 目录都是这一句，不点 agent 名（#612）
  const emptyText = emptyPlaceText(
    scopeKey === "all"
      ? { kind: "machine" }
      : multi
        ? { kind: "several" }
        : { kind: "one", label: domainRef.label },
  );
  if (pages.length === 0) {
    // 范围里没有一个位置扫描出页（没有 agent 目录）：`存放位置` 已在页面头，空态不重复。
    // 没有列，也就说不出会自动创建哪些文件夹：只说结果，下一步同有表头的空表一样给 `前往发现`（#274）
    return withPaste(
      <LocationFrame
        filterText={filterText}
        onFilterText={setFilterText}
        actions={sourceKeys}
        enabled={!manageOpen && !pasteOpen && !repoOpen}
        bar={bar}
        empty={{
          description: emptyText,
          art: "noDirs",
          action: onDiscover
            ? { label: t("skills.empty.goDiscover"), onClick: onDiscover }
            : undefined,
        }}
      >
        {sources.host}
        {managePage}
      </LocationFrame>,
    );
  }

  const keepConfirm = keepPane
    ? keepThisConfirm({
        kept: { ...keepPane.keptName, path: keepPane.keptPath },
        other: { ...keepPane.otherName, path: keepPane.otherPath },
        skill: keepPane.skill,
        relinked: keepPane.relinked,
      })
    : null;

  const reveal = (path: string) => void api.revealInDir(path).catch((e) => onError(String(e)));
  // 筛选框（⌘F）同时匹配名字与存放位置名（R9），不匹配来源（#692）；筛选行选了存放位置时只留这个存放位置的行（R2），
  // 选了来源时只留这个来源的行（#692）；提示条按下 `只看这些`：只列有新版本的行
  const visible = view.rows.filter(
    (row) =>
      matchesFilter(filterText, row.skill, originLabelOf(row.sourceId)) &&
      sourceFilter.keeps(originLabelOf(row.sourceId)) &&
      fromFilter.keeps(fromOf(row)) &&
      (!onlyUpdates || updateIn(listedUpdates, row, rowPathOf(row)) !== undefined) &&
      (dupRows === null || dupRows.has(skillRowKey(row))),
  );
  const hiddenRows = hidden;
  const ghost =
    orphanGhost !== null &&
    cellToast?.rowKey === orphanGhost.key &&
    !liveOrphans.some((o) => o.key === orphanGhost.key)
      ? orphanGhost
      : null;
  const orphans = ghost ? [...liveOrphans, ghost] : liveOrphans;
  const onlyOrphans = orphansOnly && pending.links > 0;

  /// `全部清除`：当前范围里的孤链一次清掉。同点格清除：不确认、不撤销（链接本来就指向空处）；
  /// 格子先画成没有，结果浮在这颗键下面
  const clearAllOrphans = (at: HTMLElement | null) => {
    const all = liveOrphans.filter((o) => o.links.length > 0);
    if (pending.clears.length === 0) return;
    const r = at?.getBoundingClientRect();
    const anchor = r ? { top: r.top, left: r.left, right: r.right, bottom: r.bottom } : undefined;
    const keys = all.flatMap((o) => o.links.map((l) => cellKey(o.key, columnOfTarget(l.targetId))));
    setCellNotice(null);
    setCellToast(null);
    setOrphanGone((prev) => new Set([...prev, ...keys]));
    void enqueue(async () => {
      onBusy(true);
      let node: ReactNode = null;
      try {
        const report = await api.applyAll(pending.clears, true);
        const failedPaths = new Map(
          report.entries.flatMap((e) =>
            e.outcome.status === "failed" ? [[e.action.targetPath, e.outcome.reason] as const] : [],
          ),
        );
        const items = all.flatMap((o) => o.links.map((l) => ({ o, l })));
        const itemOf = ({ o, l }: (typeof items)[number]): ToastItem => ({
          name: o.skill,
          agent: agentRef(targetOf(l.targetId)),
        });
        const done = items.filter(({ l }) => !failedPaths.has(l.clear.targetPath));
        const text = toastFor("clear", {
          done: done.map(itemOf),
          failed: items
            .filter(({ l }) => failedPaths.has(l.clear.targetPath))
            .map<FailedItem>((it) => ({
              ...itemOf(it),
              reason: failedPaths.get(it.l.clear.targetPath) ?? "",
            })),
        });
        node = (
          <Toast
            {...text}
            names={text.kind === "success" ? undefined : text.names}
            reading={
              text.kind === "success" ? (
                <ToastCount n={done.length} line="toast.count.skills" />
              ) : undefined
            }
            onDismiss={dismissRow}
            onClose={text.tier === "notice" ? dismissRow : undefined}
          />
        );
      } catch (e) {
        onError(String(e));
      } finally {
        onBusy(false);
      }
      setUndo(null);
      await onRefresh();
      setOrphanGone((prev) => {
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
      setOrphansOnly(false);
      if (node !== null) setRowToast({ rowKey: "", at: anchor, node });
    });
  };
  const orphanNotice = (slot: NoticeSlot) =>
    pending.links > 0 ? (
      <OrphanNotice
        skills={pending.skills}
        links={pending.links}
        only={onlyOrphans}
        onToggleOnly={() => {
          // 几条提示的 `只看这些` 一次只按一个
          updates.setOnlyThese(false);
          setDupRows(null);
          setOrphansOnly((v) => !v);
        }}
        onClearAll={clearAllOrphans}
        {...slot}
      />
    ) : null;

  /// 表格上方队里的一条：页面上画一份，「还有 N 条 ˅」的浮层里再画一份（#579，`slot.quiet`）
  const hintPanel = (key: string, slot: NoticeSlot): ReactNode => {
    switch (key) {
      case "orphans":
        return orphanNotice(slot);
      case "update":
        return (
          <UpdateStrip
            {...slot}
            names={stripNames}
            onlyThese={updates.onlyThese}
            onToggleOnly={() => {
              setOrphansOnly(false);
              setDupRows(null);
              updates.setOnlyThese(!updates.onlyThese);
            }}
            onUpdateAll={() => updates.updateAll(scopedUpdates)}
            onDismiss={updates.dismiss}
            busy={updates.busy === "strip"}
            progress={updates.busy === "strip" ? updates.progress : null}
            failures={stripFailures}
            onRetry={updates.retryFailed}
            onDismissFailures={updates.dismissFailures}
            notice={updates.noticeFor("strip")}
            noticeAt={updates.notice?.at}
            onNoticeDone={updates.clearNotice}
            flush
          />
        );
      case "dup":
        return (
          <>
            {/* 同名原件（2026-09-30）：冲突类，左端「!」、能关（#513），关掉＝这一批不再提示，出现新的同名组才再出；
              没有「全部处理」，每一个都要人决定留哪份。`只看这些` 开着、都只留了一份之后冲突已经没了，不再带「!」 */}
            <NoticePanel
              scope="section"
              mark={dupGroups.size > 0}
              markLabel={t("common.noticePanel.attention")}
              {...slot}
              oneLine
              onClose={() => {
                const next = new Set([...dupDismissed, ...dupGroups.keys()]);
                setDupDismissed(next);
                saveDupDismissed(next);
                setDupRows(null);
              }}
              dismissTitle={t("skills.dupStrip.dismiss")}
              action={{
                label: onlyTheseLabel(onlyDups),
                onClick: () => {
                  setOrphansOnly(false);
                  updates.setOnlyThese(false);
                  setDupRows((prev) =>
                    prev !== null
                      ? null
                      : new Set(
                          view.rows
                            .filter((row) => dupGroups.has(dupGroupKey(row)))
                            .map((row) => skillRowKey(row)),
                        ),
                  );
                },
              }}
              flush
              message={dupGroups.size > 0 ? dupStripSentence(dupGroups) : dupsDone()}
              tip={dupGroups.size > 0 ? t("skills.dupStrip.tip") : undefined}
            />
          </>
        );
      case "first-scan":
        return (
          <NoticePanel
            scope="section"
            mark={false}
            {...slot}
            oneLine
            onClose={skillsHint.dismiss}
            flush
            message={scanSkills.message}
            tip={firstScanTip(scanSkills)}
          />
        );
    }
    return null;
  };

  const cellBusy = splitBusy ?? originBusy;
  return withPaste(
    <section className="mx-page">
      <DomainView
        overview={overview}
        view={view}
        emptyText={emptyText}
        onDiscover={onDiscover}
        rows={onlyOrphans ? [] : visible}
        stateOf={stateOf}
        hiddenRows={hiddenRows}
        dupReadout={dupReadout}
        dupInfo={dupInfo}
        dupAdvice={dupAdvice}
        reveal={revealRow}
        onRevealed={() => setRevealRow(null)}
        onDupHover={dupHover}
        onFromRepo={install ? (repo) => repoFlow.current?.openRepo(repo) : undefined}
        onKeepThis={(kept, other, at) => void keepThis(kept, other, at)}
        keepBusy={keepBusy}
        // 失效链接的原件已不在，说不上在哪个存放位置、从哪个来源装的：选了存放位置或来源时不列（失效链接的 `只看这些` 时照列）；
        // 更新提示条的 `只看这些` 只列有新版本的，失效链接不列（2026-09-27 真人测试 UPD-2）
        orphans={
          onlyOrphans
            ? orphans
            : sourceFilter.value === null && fromFilter.value === null && !onlyUpdates && !onlyDups
              ? orphans
              : []
        }
        onClearOrphan={clearOrphan}
        filterText={filterText}
        onFilterText={setFilterText}
        onClearFilter={() => setFilterText("")}
        bar={bar}
        productName={(id) => productLabel(id, install?.agents.find((a) => a.id === id)?.name ?? id)}
        products={install?.agents}
        onReveal={reveal}
        onCopyPath={(path) => void api.copyText(path).catch((e) => onError(String(e)))}
        onManageSources={openManageSources}
        headExtra={pasteKeyNode}
        selected={selected}
        onSelectionChange={(next) => {
          setSelected(next);
          if (next.size === 0) setKeyToast(null);
        }}
        onCell={onCell}
        onBatch={(press) => void batch(press)}
        onUndo={() => undoRef.current?.()}
        canUndo={canUndo}
        shortcuts={!manageOpen && !pasteOpen && !repoOpen}
        flash={flash}
        cellNotice={cellNotice}
        onDismissCellNotice={dismissNotice}
        rowToast={rowToast}
        keyToast={keyToast}
        cellToast={cellToast}
        keyBusy={keyBusy && { keyId: keyBusy.keyId, label: keyBusy.label() }}
        cellBusy={cellBusy && { ...cellBusy, label: cellBusy.label() }}
        rowAction={(row, path) => {
          const u = updateOf(row, path);
          return u ? updateKey(u) : undefined;
        }}
        rowMenu={(row, path) => {
          const u = updateOf(row, path);
          return u ? updateMenuItems(() => updates.updateOne(u), updates.busy !== null) : [];
        }}
        rowDrawerEnd={(row, path) => {
          const u = updateOf(row, path);
          return u ? (
            <UpdateDrawerLine info={u} failed={updates.failed[updateKeyOf(u)]?.reason} />
          ) : undefined;
        }}
        onEditScope={openScope}
        scopeOff={(row) => row.scopeOff}
        hint={
          <>
            {/* 表格上方的队（#418）：一次只展开一条，DOM 里的先后不影响谁在上；读屏区念压在下面的失效链接 */}
            <NoticeQueueLive say={hintQueue.buried} />
            {HINT_KEYS.map((key) => (
              <Fragment key={key}>{hintPanel(key, hintQueue.slot(key))}</Fragment>
            ))}
            {/* 「还有 N 条 ˅」归队位（#579）：放在各条后面；浮层里的各条由 hintPanel 再画一份 */}
            <NoticeQueueMore queue={hintQueue} keys={HINT_KEYS} render={hintPanel} />
          </>
        }
      />
      {globalToast ? <CornerToast>{globalToast}</CornerToast> : null}
      {/* 更新有本地改动时的确认、更新之后底部居中的纸窗 */}
      <UpdateFlow updates={updates} />

      {keepConfirm && keepPane ? (
        <Confirm
          title={keepConfirm.title}
          confirmLabel={t("skills.keep.label")}
          onConfirm={() => void confirmKeep(keepPane)}
          onCancel={() => setKeepPane(null)}
        >
          {/* 标题下两行路径：决定删哪份的依据，不截断、太长就折行 */}
          {confirmPaths(keepConfirm)}
        </Confirm>
      ) : null}

      {deletePane ? (
        <Confirm
          title={deletePane.text.title}
          confirmLabel={t("skills.delete.confirm")}
          onConfirm={() => void confirmDeleteOriginal(deletePane)}
          onCancel={() => setDeletePane(null)}
        >
          {deletePane.text.body}
          {deletePane.text.note ? (
            <div className="mx-deletenote">{deletePane.text.note}</div>
          ) : null}
          {/* 能只从这个 agent 删除时两个单选（两行形态：名字 + 灰字后果），默认「全部删除」 */}
          {deletePane.text.choices ? (
            <div
              className="mx-deletescope"
              role="radiogroup"
              aria-label={t("skills.deleteCell.scope")}
            >
              {(["all", "only"] as const).map((key) => {
                const choice = deletePane.text.choices![key];
                return (
                  <RadioRow
                    key={key}
                    checked={deletePane.only === (key === "only")}
                    onSelect={() =>
                      setDeletePane((prev) => (prev ? { ...prev, only: key === "only" } : prev))
                    }
                    detail={choice.text}
                  >
                    {choice.label}
                  </RadioRow>
                );
              })}
            </div>
          ) : null}
        </Confirm>
      ) : null}

      {unlinkPane ? (
        <Confirm
          title={unlinkPane.title}
          confirmLabel={t("skills.unlinkShared.confirm")}
          onConfirm={() => {
            setUnlinkPane(null);
            unlinkPane.go();
          }}
          onCancel={() => setUnlinkPane(null)}
        >
          {unlinkPane.body}
        </Confirm>
      ) : null}

      {scopeRow ? (
        <SkillScopeDialog
          key={skillRowKey(scopeRow)}
          row={scopeRow}
          places={places}
          fromName={skillPlaceName(scopeRow.domainKey)}
          names={scopeNames}
          onConfirm={(planId, plan) => void changeScope(planId, plan)}
          onCancel={() => setScopeRow(null)}
          onReveal={reveal}
        />
      ) : null}

      {splitPane ? (
        <Confirm
          title={splitConfirm(splitPane.agent).title}
          confirmLabel={t("skills.split.confirm")}
          onConfirm={() => void confirmSplit(splitPane.ref)}
          onCancel={() => setSplitPane(null)}
        >
          {splitConfirm(splitPane.agent).body}
        </Confirm>
      ) : null}

      {sources.host}
      {managePage}
    </section>,
  );
}
