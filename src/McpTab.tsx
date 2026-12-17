import {
  Activity,
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { logError } from "./diagnostics.ts";
import { listText, t, tn, useLocale, useOnLocaleChange } from "./i18n.ts";
import type { AppFault } from "./backendError.ts";
import Matrix, {
  cellKey,
  SourceKeys,
  type MatrixCellView,
  type MatrixRowView,
  type CellNotice,
  type ColumnCheck,
} from "./Matrix";
import { affectedTip, TableEmpty } from "./DomainView";
import { McpSourcesPage } from "./pages/McpSourcesPage";
import { locationsOf, type Face, type Location } from "./shell/nav";
import { placeCount, rowsByPlace } from "./scopeView";
import { mcpSourcesModel, type SourcesModel } from "./pages/sourcesModel";
import { matchesFilter } from "./rowFilter";
import { mcpSourcesTitle, type DomainRef } from "./pages/sourcesView";
import { displayPath } from "./pathText";
import { McpPickLayer, type McpPick } from "./McpPickLayer";
import { McpScopeDialog, type ScopeChoiceView, type ScopeGitignore } from "./McpScopeDialog";
import { cantMoveShort, placeInSentence } from "./scopeDialogView.ts";
import {
  afterUncommit,
  cellKeyHint,
  joinReasons,
  keyHintNote,
  keyHintNoteAsked,
} from "./mcpKeyHint";
import { LocationFrame } from "./LocationFrame";
import {
  DiscoverFlow,
  PageUndo,
  PasteInstall,
  PasteKey,
  RepoFlow,
  type InstallContext,
  type InstalledRow,
  type RepoFlowHandle,
} from "./market";
import { useFromFilter } from "./FilterRow";
import { usePageCommand } from "./shell/menuBus";
import type { InstallPlaces } from "./market/InstallParts";
import {
  cellViewOf,
  isClaudeLocal,
  withEnableNote,
  openCodeNoticeWanted,
  mcpAgentName,
  mcpBlankTip,
  mcpBlockedTip,
  mcpColumnNote,
  mcpCommandFault,
  mcpEntryReason,
  mcpFailedAt,
  mcpTakeBackFailed,
  mcpUndoBackup,
  mcpUndoFailure,
  mcpUndoPlaceOf,
  mcpWriteFault,
  differingSourceIds,
  mcpColumnOf,
  mcpDomains,
  mcpGroupOf,
  mcpLocationSentence,
  mcpPlaceName,
  mcpRowKey,
  mergeMcpDomains,
  pickChoices,
  pickTip,
  scopeCantNotes,
  scopeStaysText,
  scopeMoveBlocked,
  scopeMovedTrail,
  scopeStaying,
  scopeMovePlan,
  scopeRowBlocked,
  type ScopeMove,
  type ScopeCellAt,
  sourceForMissing,
  sourceForMissingTarget,
  type McpColumn,
  type McpDomain,
  type McpDomainRow,
  type McpPlacedRow,
  type McpTable,
  mirrorFailedNote,
  mcpPlaces,
} from "./mcpView";
import { Confirm, CornerToast, IconFileCog, NoticePanel, Tag, Toast, ToastCount } from "./ui";
import { HINTS, useHint } from "./hints.ts";
import { trustCellNote, trustNoticeFor, type TrustNotice, type TrustOp } from "./mcpTrust.ts";
import { McpTrustToast } from "./McpTrustToast.tsx";
import { McpCommitKey } from "./McpCommitKey.tsx";
import { commitRowOf, commitSkippedText, isRepo, keyAt } from "./mcpCommitView.ts";
import { errorSentence } from "./backendError.ts";
import { McpAboutLines, McpBothSection } from "./McpDiffPanel";
import { mcpCopyName, mcpOriginName } from "./mcpDiffTable";
import type { ToastProps } from "./ui";
import { undoLease, type UndoLease } from "./undoLease.ts";
import type { AnchorRect } from "./layerPlace.ts";
import {
  batchBusyText,
  deletedMcpOriginalToast,
  deleteMcpBatchConfirm,
  deleteMcpOriginalConfirm,
  toastFor,
  type ToastAgentRef,
  type ToastItem,
  type ToastText,
} from "./toastText";
import type { Dot } from "./cellState";
import { cellFlash, type CellFlash } from "./cellFlash.ts";
import { isAgentLimit, unportableText } from "./mcpCellState";
import type {
  LocationKey,
  McpUndoReport,
  McpLocation,
  McpOverview,
  McpPreview,
  McpRemoveItem,
  McpReport,
  McpSelection,
} from "./types";
import "./McpTab.css";

/// MCP 页。**和 Skills 页是同一张表**（共享 `Matrix`），只是内容不同：
/// 行是 MCP 服务，列是配置位置，格是同一套状态点。
///
/// MCP 特有的差异：
/// 1. **格子只有 ● 有、○ 没有**（DESIGN「MCP 格子只有两种」）——点 ○ 写进一份；点 ● 先确认、
///    再从那个 agent 的配置里删掉这一项（哪一格都一样，不分原件副本）。
///    选择条上的键：未全有＝写进缺的，全有＝确认一次、从那个 agent 删掉选中的这几项
/// 2. **● 不是一条链接，是一份独立定义**——写进、删除都经 core 留快照：没人改过就能撤销，
///    改过了撤销禁用，改给「在访达中显示备份 ↗」作手动兜底。删除后一律给 `撤销`；写进只在
///    再按一次不能准确撤回时给（批量写进时选中的里这一列原本已有一部分）；`⌘Z` 始终可用
/// 3. **差异是行级、不是格级**——几份不一样行上不标（#591：每一份本来就独立），点名字或拉手拉开这一行的抽屉，
///    抽屉里一段话说各份是什么，下面每组一颗 `都改成 X 的`
/// 4. **批量或跨域写入要确认一道**（跨域会把请求头和令牌一并复制过去）；同域单格写入不确认，删除都确认
/// 5. **范围里可以不止一个位置**（`全部`，spec 2026-09-26-object-first-navigation R6）：几页并成一张表
///    （`mergeMcpDomains`），行带位置、列按 agent + 是不是 Local 归并；每一格的判断照旧在这一行自己那一页里做

export interface McpTabProps {
  /// 选中位置里的位置（域 key，见 shell/nav `locationsOf`）：一个时与改版前的单一位置页相同
  locations: ReadonlyArray<string>;
  /// 位置本身（`全部` / `用户级` / 某个项目）：它变了才清空勾选、收起来源页
  scopeKey: string;
  /// 出错交给窗口顶上的横幅（灰面板）。写入出错时另给该处的失败句（`加到 Codex 失败`）：原文与文件路径进「!」
  onError: (error: string, more?: Omit<AppFault, "text">) => void;
  /// 壳的错误横幅开着：新手提示让位（DESIGN-components「灰面板 · 一次性说明的用法」）
  banner?: boolean;
  /// 扫描、写入进行中：壳把后台重扫排到它结束之后（不锁页签、不锁项目切换）
  onBusy: (busy: boolean) => void;
  refreshKey: number;
  /// 每次扫描完回传一次（壳拿它算侧栏的项目并集，不用再自己扫一遍）
  onOverview?: (overview: McpOverview) => void;
  /// 页面头左端 `我的 ｜ 发现` 此刻在哪一面（spec 2026-09-27-skill-mcp-market R1）：`发现` 时机面换成发现一面，
  /// 这一页不卸载——切回 `我的` 时筛选、勾选照旧
  face?: Face;
  /// 筛选行（R2）：壳画左边的生效范围胶囊，右端放这一页给的 `来源` 下拉（`from`，#712；MCP 没有 `存放位置` 下拉）；
  /// 结果交给 Matrix / LocationFrame 的 bar 插槽。
  /// `countOf`：项目单子（末位的、⌘P 的）每一项行尾的个数（这一页在这个位置有几个服务，#665）
  filterBar?: (
    source: ReactNode,
    countOf?: (location: Location) => number,
    from?: ReactNode,
  ) => ReactNode;
  /// `发现` 一面的安装页要的（当前位置、位置胶囊、agent 名单）；不给时发现列表的 `安装` 不接
  install?: InstallContext;
  /// 空态的 `前往发现`：切到「发现」一面；不给就不出这颗键
  onDiscover?: () => void;
  /// 没有能用 MCP 的 agent 时空态的 `前往设置`：设置停在显示的 agent 那一节；不给就不出这颗键
  onOpenSettings?: () => void;
  /// `我的` 推入的「从配置安装」装完跳到那一行（#624）：壳切到 MCP · 我的、位置换到看得见这一行的（`goRow`）；
  /// 找到那一行、拉开抽屉归这一页
  onGoToRow?: (domainKey: string) => void;
  /// `发现` 里有没有进行中的工作（安装页开着，#684）：壳据它离开这一页时不卸下这一页
  onDiscoverWork?: (work: boolean) => void;
}

/// 行键：同名服务在一个位置里合成一行；不同位置是不同的行
const rowKeyOf = (row: McpPlacedRow) => mcpRowKey(row.domainKey, row.name);

/// 列头：位置名里 agent 那一段；同一页里两列撞名（项目位置里 Claude Code 的 Local / Project）才有
/// 第二行作用域（列头原样显示 `Local` / `Project`）。全局位置 scope 恒为 User，只写 agent 名一行
const columnHeads = (targets: McpLocation[]): Map<string, { name: string; scope?: string }> => {
  const head = (l: McpLocation) => l.label.split(" · ")[0];
  const out = new Map<string, { name: string; scope?: string }>();
  for (const t of targets) {
    const clash = targets.filter((o) => head(o) === head(t)).length > 1;
    const scope = t.label.split(" · ")[1]?.replace(/ MCPs$/, "");
    out.set(t.id, clash && scope ? { name: head(t), scope } : { name: head(t) });
  }
  return out;
};

/// 列在句子里的名字（提示框、提示条、读屏）：`Claude Code local` / `Codex`
const columnNames = (targets: McpLocation[]): Map<string, string> =>
  new Map(
    [...columnHeads(targets)].map(([id, h]) => [
      id,
      h.scope ? `${h.name} ${h.scope.toLowerCase()}` : h.name,
    ]),
  );

const NO_PLACES: InstallPlaces = { recent: [], sorted: [] };
const placeName = mcpPlaceName;

/// 还没有页的位置的名字：用户级 / 项目文件夹名
const keyName = (key: string): string =>
  key === "global"
    ? t("mcp.domain.user")
    : (key
        .replace(/^project:/, "")
        .split(/[/\\]+/)
        .filter(Boolean)
        .pop() ?? key);

/// 一个空格上有好几份不一样的同名定义能写：不替用户挑
const ambiguousText = (name: string) => t("mcp.blocked.ambiguous", { name });

/// 待确认的一次写入：批量与跨域确认，同域单格不确认
interface Pane {
  preview: McpPreview;
  crossDomain: boolean;
  anchor?: AnchorRect;
  keyId?: string;
  /// 写完再按一次同一个点恰好撤回：是就不给 `撤销`（批量写进时选中的里这一列原本已有一部分才不是）
  reversible: boolean;
}

/// 待确认的删除：点了 ●（锚在那一格下），或选择行全有时按下的点（锚在那个点下）
interface DeletePane {
  /// 要删的每一项：哪个位置里的哪一个
  items: McpRemoveItem[];
  /// 选择行里按下的那个点（批量）；单格没有
  keyId?: string;
  /// 单格：那一列的 agent（提示条的图标）
  agent?: ToastAgentRef;
  anchor?: AnchorRect;
  text: ReturnType<typeof deleteMcpOriginalConfirm>;
  /// 删完给不给 `撤销`：删到这个位置里的最后一份、或这一行各份不一样（再点 ○ 写回的是别的版本）才给；
  /// 别处还有一样的，再点 ○ 就是准确反操作，不给（DESIGN「表格」MCP 条）
  undoable: boolean;
  /// 能 ⌘Z 撤、但提示条上不给 `撤销` 键：有顺手的反操作（抽屉里 `只留本地配置那份`：再写一份就回来了，
  /// 2026-09-30 产品负责人：「为什么还有撤销按钮，这个可逆」）。不给＝跟着 `undoable`
  undoKey?: boolean;
  /// 删成之后那一窗换一种说法（抽屉里 `只留本地配置那份`：`✓ 只留本地配置 weibo-comments`，不说「删除」）
  resultText?: ToastText;
}

/// 正在撤销的那一次（undoId）：带撤销的那一窗读它，按下的 `撤销` 原位忙碌
/// （过了 0.3 秒门槛才换成刻度 + 一句）。提示小窗在状态里存的是元素，靠 context 才看得到后来的变化
const UndoBusy = createContext<string | null>(null);

/// 带 `撤销` 的提示小窗：撤销在等 core 从快照还原时，只锁这颗文字链
function UndoToast({ undoId, ...props }: ToastProps & { undoId: string | null }) {
  const busy = useContext(UndoBusy);
  const action =
    props.action && undoId !== null && busy === undoId
      ? { ...props.action, busy: t("mcp.undo.busy") }
      : props.action;
  return <Toast {...props} action={action} />;
}

/// 触发控件此刻的位置：点下去的那颗键 / 那一格还拿着焦点
const anchorNow = (): AnchorRect | undefined => {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return undefined;
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, right: r.right, bottom: r.bottom };
};

export default function McpTab({
  locations,
  scopeKey,
  onError,
  banner = false,
  onBusy,
  refreshKey,
  onOverview,
  face = "mine",
  filterBar,
  install,
  onDiscover,
  onOpenSettings,
  onGoToRow,
  onDiscoverWork,
}: McpTabProps) {
  // `发现` 里有进行中的工作（#684）：切到 `我的` 时那一面留在 Activity 里不卸下，回来仍是那一页
  const [discoverWork, setDiscoverWork] = useState(false);
  const reportDiscoverWork = useCallback(
    (work: boolean) => {
      setDiscoverWork(work);
      onDiscoverWork?.(work);
    },
    [onDiscoverWork],
  );
  const [overview, setOverview] = useState<McpOverview | null>(null);
  /// 上一轮扫描失败了（原因与 `再试一次` 在壳的横幅里）
  const [scanFailed, setScanFailed] = useState(false);
  // 选中的行：域 key → 行键集合
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filterText, setFilterText] = useState("");
  // 配置文件页（页面头的 `配置文件`，原「管理来源」「自动同步」）开着没有。MCP 不再添加来源（spec 2026-09-30-mcp-config-scope R5）：
  // 没有 `+ 来源` 与添加来源页
  const [manageOpen, setManageOpen] = useState(false);
  // 配置文件页的生效范围胶囊用的项目（同安装页；壳没给时只有用户级）
  const places: InstallPlaces = install?.places ?? NO_PLACES;
  const locationSetKey = locations.join("\n");
  const closeManage = useCallback(() => setManageOpen(false), []);
  // 「从配置安装」推入页（页面头最右端那颗键、菜单「从配置安装…」，#624）开着没有；那颗键（返回时焦点还给它）
  const [pasteOpen, setPasteOpen] = useState(false);
  const pasteKey = useRef<HTMLSpanElement>(null);
  const closePaste = useCallback(() => setPasteOpen(false), []);
  // 抽屉里 `来自 owner ›` 推入的介绍页那一叠（#712，同 Skills 的合集页那一叠 `RepoFlow`）：开着没有（盖着表格）；
  // 装上、撤销之后加一（介绍页重取 `✓ 已安装`）
  const repoFlow = useRef<RepoFlowHandle>(null);
  const [repoOpen, setRepoOpen] = useState(false);
  const [repoReload, setRepoReload] = useState(0);
  /// 推入「从配置安装」：同一时刻只开一页，开着配置文件页时先收起它（Esc 各页各接，叠着会一起关）；
  /// 已经开着时不再推一层，焦点回到它的输入框
  const openPaste = () => {
    if (pasteOpen) {
      document.querySelector<HTMLTextAreaElement>("textarea.install-json")?.focus();
      return;
    }
    setManageOpen(false);
    repoFlow.current?.closeRepo();
    setPasteOpen(true);
  };
  usePageCommand("install-config", openPaste);
  // 装完跳到的那一行（#624）：筛选放开、换到看得见它的范围（壳的 `onGoToRow`），扫出来以后交给表格拉开抽屉、滚到眼前
  const [landRow, setLandRow] = useState<{ key: string; nonce: number } | null>(null);
  const landAt = (row: InstalledRow) => {
    setFilterText("");
    fromFilter.clear();
    setLandRow({ key: mcpRowKey(row.domainKey, row.name), nonce: Date.now() });
    onGoToRow?.(row.domainKey);
  };
  // 切到 `发现`：推入页随这一面卸下，还没找到的那一行不再等
  useEffect(() => {
    if (face !== "discover") return;
    setPasteOpen(false);
    setRepoOpen(false);
    setLandRow(null);
  }, [face]);
  const [pane, setPane] = useState<Pane | null>(null);
  // 删除的确认框（点了 ●，或选择行全有时按下）
  const [deletePane, setDeletePane] = useState<DeletePane | null>(null);
  // 「保留这份」的确认框（抽屉里「N 份不一样」那张表的行尾键，issue #114）
  // 同名多份的空格：点它出的挑选浮层（锚在那一格上）
  const [pick, setPick] = useState<McpPick | null>(null);
  // 修改生效范围的确认框（生效范围格的 `修改`，spec 2026-09-30-mcp-config-scope R3）：哪一行、按下时那一格在哪
  const [scopeDialog, setScopeDialog] = useState<{ rowKey: string; at: AnchorRect } | null>(null);
  // 设置里勾了 OpenCode：筛选行下一块没有「!」、能关的灰面板（#115，DESIGN「新手提示条」`mcp-opencode`）。
  // 配置文件页盖着、在 `发现` 一面时不在眼前；壳的错误横幅、确认框、挑选浮层开着时让位
  const openCodeHint = useHint("mcp-opencode", {
    eligible: face === "mine" && !manageOpen && openCodeNoticeWanted(install?.shown ?? []),
    blocked:
      banner || pane !== null || deletePane !== null || pick !== null || scopeDialog !== null,
  });
  // 乐观更新：格键 → 点下去之后该画成的圆点（写进＝●、删除＝空心）；重扫回来后撤掉
  const [optimistic, setOptimistic] = useState<Map<string, Dot>>(new Map());
  // 正在撤销的那一次（undoId）
  const [undoBusy, setUndoBusy] = useState<string | null>(null);
  const [pendingCells, setPendingCells] = useState<Set<string>>(new Set());
  // 批量写入进行中：按下的那一项（只锁它；过了 0.3 秒门槛旁边出忙碌指示 + 一句）
  // 忙碌那一句存成取文案的函数，画的时候才取：换了界面语言跟着换
  const [keyBusy, setKeyBusy] = useState<{ keyId: string; label: () => string } | null>(null);
  const [flash, setFlash] = useState<CellFlash>();
  const [cellNotice, setCellNotice] = useState<CellNotice | null>(null);
  const [keyToast, setKeyToast] = useState<{ keyId: string; node: ReactNode } | null>(null);
  // 单格写成（浮在被点那一格下）：一个槽位，新的替换旧的
  const [cellToast, setCellToast] = useState<{
    id: number;
    rowKey: string;
    columnId: string;
    node: ReactNode;
  } | null>(null);
  const cellToastSeq = useRef(0);
  // 单格删除的结果：锚在按下那一刻那一格的位置（删完这一行可能就没了，不能再去找格子）
  const [rowToast, setRowToast] = useState<{
    rowKey: string;
    at?: AnchorRect;
    node: ReactNode;
  } | null>(null);
  const [globalToast, setGlobalToast] = useState<ReactNode>(null);
  // 写进或改写进 WorkBuddy 之后底部居中那一窗：去它里面点「信任」（#256）；与上面那一窗各自一窗，叠在底部居中
  const [trustToast, setTrustToast] = useState<(TrustNotice & { at: number }) | null>(null);
  // `2 份不一样` 的字段级差异：悬停时懒加载一次（api.mcpFieldDiff）；null＝读不到，退回「配置不一样」
  // 最近一次可撤销的写入（⌘Z、菜单「撤销」与提示条「撤销」走同一个）；有没有可撤的同时报给菜单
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
  const refreshVersion = useRef(0);
  const mounted = useRef(true);

  const dismissKey = useCallback(() => setKeyToast(null), []);
  const dismissGlobal = useCallback(() => setGlobalToast(null), []);
  const dismissTrust = useCallback(() => setTrustToast(null), []);
  const dismissCell = useCallback(() => setCellToast(null), []);
  const dismissRow = useCallback(() => setRowToast(null), []);
  const dismissNotice = useCallback(() => setCellNotice(null), []);
  /// 单格失败：同一个位置（那一格正下方）说原因，替掉那一格的成功窗（一次只一条）
  const failCell = (
    rowKey: string,
    columnId: string,
    text: string,
    failure?: CellNotice["failure"],
  ) => {
    setCellToast(null);
    setCellNotice({ rowKey, columnId, text, failure });
  };
  // 写入排队：连按几个键、连点几格时一个一个写，不和彼此抢同一份配置文件
  const queue = useRef<Promise<void>>(Promise.resolve());
  const enqueue = (job: () => Promise<void>) => {
    queue.current = queue.current.then(job, job);
    return queue.current;
  };
  const closePick = useCallback(() => setPick(null), []);
  const setOptimisticFor = (keys: string[], dot: Dot | null) =>
    setOptimistic((prev) => {
      const next = new Map(prev);
      for (const k of keys) {
        if (dot === null) next.delete(k);
        else next.set(k, dot);
      }
      return next;
    });

  const refresh = async () => {
    const version = ++refreshVersion.current;
    onBusy(true);
    try {
      const next = await api.scanMcp();
      if (mounted.current && version === refreshVersion.current) {
        setOverview(next);
        setScanFailed(false);
        onOverview?.(next);
      }
    } catch (error) {
      // 出错的灰面板给一条往前走的路：横幅带 `再试一次`；还没有扫描结果时空态不再停在「正在读取」
      if (mounted.current && version === refreshVersion.current) setScanFailed(true);
      const { text, ...more } = mcpCommandFault(error, t("mcp.line.scanFailed"));
      onError(text, {
        ...more,
        retry: { label: t("common.data.retry"), onClick: () => void refresh() },
      });
    } finally {
      if (mounted.current && version === refreshVersion.current) onBusy(false);
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 聚焦、切项目、改设置都会自动重扫，所以没有「刷新」按钮
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // 信任提示的主句写产品名（`Claude Code`），不写位置名（`Claude Code · User MCPs`）；品牌名单没读回来时退到位置名
  const productsRef = useRef<ReadonlyArray<{ id: string; name: string; mcpTrust: boolean }>>([]);
  productsRef.current = install?.agents ?? [];
  const trustAgentOf = (harnessId: string, label: string) => {
    const product = productsRef.current.find((p) => p.id === harnessId);
    return { id: harnessId, name: product?.name ?? label, trust: product?.mcpTrust ?? false };
  };

  // 自动规则在背后写了：底部居中（壳上那一叠）交代一声（⑨⑬）；格子直接是新状态，不闪
  const domainsRef = useRef<McpDomain[]>([]);
  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];
    void listen<McpReport>("mcp-auto-imported", ({ payload }) => {
      const created = payload.entries.filter((entry) => entry.outcome === "created");
      if (created.length === 0) return;
      const targets = domainsRef.current.flatMap((d) => d.targets);
      const items: ToastItem[] = created.map((e) => {
        const t = targets.find((x) => x.id === e.targetId);
        return {
          name: e.name,
          agent: t ? { id: t.harnessId, name: mcpAgentName(t) } : undefined,
          project: t ? t.domain !== "global" : undefined,
          note: e.mirrorFailed,
          trail: e.note,
        };
      });
      const text = toastFor("autoWrite", { done: items });
      // 自动规则写进了 WorkBuddy：同样要去它里面点「信任」（#256）
      const trust = trustNoticeFor(
        "write",
        created.map((e) => {
          const t = targets.find((x) => x.id === e.targetId);
          return t ? trustAgentOf(t.harnessId, t.label) : undefined;
        }),
      );
      if (trust) setTrustToast({ ...trust, at: Date.now() });
      // 密钥提醒（S19）：自动加进了 .gitignore、或密钥第一次写进仓库没加，在原因的位置说
      const note = keyHintNote(payload, true);
      setGlobalToast(
        <Toast
          {...text}
          {...(note ? { reason: joinReasons(text.reason, note) } : {})}
          names={items.length > 2 ? undefined : text.names}
          reading={
            items.length > 2 ? <ToastCount n={items.length} line="toast.count.mcp" /> : undefined
          }
          onDismiss={dismissGlobal}
          onClose={dismissGlobal}
        />,
      );
    }).then((un) => (disposed ? un() : unlistens.push(un)));
    return () => {
      disposed = true;
      unlistens.forEach((un) => un());
    };
  }, [dismissGlobal]);

  const lang = useLocale();
  // 页名、原因句在这里按当前语言算：换了语言重算
  const domains = useMemo(() => (overview ? mcpDomains(overview) : []), [overview, lang]);
  domainsRef.current = domains;

  // 提示与弹层只属于当次选择；换了范围（切档、切项目）时勾选清空、收起来源页。
  // 按范围本身认，不按位置集合：「项目级 · 全部」下后台重扫多出一个项目，不该清掉手上正做的事
  useEffect(() => {
    setManageOpen(false);
    setPane(null);
    setDeletePane(null);
    setPick(null);
    setScopeDialog(null);
    setKeyToast(null);
    setCellToast(null);
    setRowToast(null);
    setCellNotice(null);
    // 默认一行不选；换一个位置时清空，不把别处的勾选带过来
    setSelected(new Set());
    setUndo(null);
  }, [scopeKey]);

  // 换了界面语言：存着的成句（提示条、格下那一句、字段差异）是旧语言的，收起、清掉，要用时按新语言重取。
  // 勾选、抽屉、撤销入口都不动
  useOnLocaleChange(() => {
    setCellNotice(null);
    setTrustToast(null);
    setKeyToast(null);
    setCellToast(null);
    setRowToast(null);
    setGlobalToast(null);
  });

  // 范围里各位置的页（用户级在前）；这个位置一个 MCP 配置位置都没有时不在里面
  const pages = locations.flatMap((key) => domains.find((d) => d.key === key) ?? []);
  /// 这一行从哪来（#712，core 按归属那一处的定义认，同抽屉第一行）；认不出为 null
  const fromOf = (row: McpPlacedRow) => row.entries[0]?.from ?? null;
  const table = useMemo(
    () => mergeMcpDomains(pages, install?.agents ?? []),
    // 页随每一轮扫描换新；范围不变时只跟着扫描结果走；产品的品牌（合组）读回来时重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [domains, locationSetKey, lang, install?.agents],
  );
  const fromFilter = useFromFilter(overview === null ? null : table.rows.map(fromOf));
  /// 这一行自己那一页（格的判断、同名定义、差异都在一页里做）
  const pageOf = (row: McpPlacedRow): McpDomain => pages.find((d) => d.key === row.domainKey)!;
  // 配置文件页：直接进，生效范围在页里选（R8，2026-09-30：不再先弹「哪个位置？」）
  const multi = locations.length > 1;
  // 按下的那颗 `配置文件`：返回时焦点还给它
  const manageKey = useRef<HTMLElement | null>(null);
  const openManageSources = (at?: HTMLElement | null) => {
    manageKey.current = at ?? null;
    repoFlow.current?.closeRepo();
    setManageOpen(true);
  };
  // 只看一个位置时它的 key（空态的说法用）
  const sourceKey = locations.length === 1 ? locations[0] : null;
  /// 位置名：与表格 `位置` 列同一个写法；表格范围外的位置取扫描出的页名，再不然取文件夹名
  const mcpPlaceNameOf = (key: string): string => {
    const page = domains.find((d) => d.key === key);
    return table.places.get(key) ?? (page ? placeName(page) : keyName(key));
  };
  /// 各位置的来源模型（来源管理页每个位置一份、添加来源页选中的那个位置）：按「位置 + 名字 + 配置位置」缓存，
  /// 重扫回来内容没变时给同一个对象，不重读
  // （签名里带界面语言：模型里有算好的文案，换了语言要重建）
  const models = useRef(new Map<string, { sig: string; model: SourcesModel }>());
  const modelOf = (key: string): SourcesModel => {
    const ref: DomainRef = { key, label: mcpPlaceNameOf(key) };
    const locs = (overview?.locations ?? []).filter((l) => l.domain === key);
    const sig = `${lang}\n${ref.label}\n${locs.map((l) => `${l.id}:${l.matrixHidden ? 1 : 0}`).join("|")}`;
    const hit = models.current.get(key);
    if (hit && hit.sig === sig) return hit.model;
    const model = mcpSourcesModel(ref, locs);
    models.current.set(key, { sig, model });
    return model;
  };

  const locationOf = (id: string): McpLocation | undefined =>
    overview?.locations.find((location) => location.id === id);
  /// 撤销结果里的一个文件在句子里叫什么（`mcpUndoPlaceOf`）：与表格同一套位置名；不是哪个位置的（`.gitignore`）为 undefined
  const placeOfPath = (path: string) =>
    mcpUndoPlaceOf(overview?.locations ?? [], (l) => mcpCopyName(mcpPlaceNameOf(l.domain), l))(
      path,
    );
  /// 一个位置在原因句里的名字：它是哪个 agent（`Claude Code`），不带 core 给的英文作用域（spec #239 第 42 条）
  const labelOf = (id: string) => {
    const location = locationOf(id);
    return location ? mcpAgentName(location) : id;
  };
  /// 差异表与「保留这份」里一份的名字：`用户级 · Claude Code`
  const copyNameOf = (id: string) => {
    const location = locationOf(id);
    return location ? mcpCopyName(mcpPlaceNameOf(location.domain), location) : id;
  };
  /// 一个位置里的一个服务在表里是哪一行、哪一列（写入、删除的结果按位置 id 回来）
  const rowKeyAt = (name: string, locationId: string) =>
    mcpRowKey(locationOf(locationId)?.domain ?? "global", name);
  const cellKeyAt = (name: string, locationId: string) =>
    cellKey(rowKeyAt(name, locationId), mcpColumnOf(locationId));

  /// 命令本身出错（扫描、撤销、删除、拷贝路径、在访达中显示）：横幅一句是该处的失败句，原文进「!」（#302）
  const commandFault = (error: unknown, sentence: string) => {
    const { text, ...more } = mcpCommandFault(error, sentence);
    onError(text, more);
  };
  const reveal = async (path: string) => {
    try {
      await api.revealInDir(path);
    } catch (e) {
      void logError(`reveal-in-dir failed: ${String(e)}`);
      commandFault(e, t("mcp.line.revealFailed"));
    }
  };
  /// 右键「拷贝路径」：完整路径进剪贴板（展开区里的路径同样能选中 ⌘C）
  const copyPath = (path: string) =>
    void api.copyText(path).catch((e) => commandFault(e, t("mcp.line.copyPathFailed")));

  /// 写入的命令本身出错：窗口顶上的横幅说 `加到 Codex 失败`（几处时 `添加失败`），原文与要写的文件完整路径进「!」
  /// （spec #239 第 43 条）
  const writeFault = (error: unknown, targetIds: readonly string[]) => {
    const ids = [...new Set(targetIds)];
    const one = ids.length === 1 ? locationOf(ids[0]) : undefined;
    const paths = [
      ...new Set(
        ids.flatMap((id) => {
          const path = locationOf(id)?.path;
          return path ? [displayPath(path)] : [];
        }),
      ),
    ];
    const { text, ...more } = mcpWriteFault(
      String(error),
      one
        ? t("mcp.write.failedAtPlain", { location: mcpLocationSentence(one) })
        : t("mcp.line.writeCannot"),
      paths,
    );
    onError(text, more);
  };

  /// 这一行为什么勾不动。空值表示可勾
  const blockedOf = (p: McpDomain, row: McpDomainRow): string | undefined => {
    if (sourceForMissing(row, p.targets) !== null) return undefined;
    // 有能删的定义也能勾（选择条上全有的键＝全部删除）
    if (p.targets.some((t) => cellViewOf(row, t.id, labelOf)?.dot === "linked")) return undefined;
    const targetIds = new Set(p.targets.map((target) => target.id));
    const anyMissing = row.entries.some((entry) =>
      entry.cells.some((cell) => targetIds.has(cell.targetId) && cell.state === "missing"),
    );
    if (!anyMissing) return t("mcp.blocked.nowhere", { name: row.name });
    // 「不支持」那行整行不可选：搬过去就不是原来那个了
    if (row.entries.every((entry) => entry.transport === "unsupported" || entry.reason !== null)) {
      return unportableText(
        row.name,
        labelOf(row.entries[0].sourceId),
        row.entries[0].unsupportedField,
      );
    }
    return ambiguousText(row.name);
  };

  // ===== 写入 =====

  const itemsOf = (entries: McpReport["entries"]): ToastItem[] =>
    entries.map((e) => {
      const l = locationOf(e.targetId);
      return {
        name: e.name,
        agent: l ? { id: l.harnessId, name: mcpAgentName(l) } : undefined,
        project: l ? l.domain !== "global" : undefined,
        note: e.mirrorFailed,
        trail: e.note,
      };
    });

  /// 写成（新加或改写）了的那几处里有要点「信任」的 agent（WorkBuddy）时，底部居中提示一次去它里面点（#256）。
  /// 几个 agent 一起写时主句合并说；替掉上一窗
  const noticeTrust = (op: TrustOp, entries: ReadonlyArray<{ targetId: string }>) => {
    const notice = trustNoticeFor(
      op,
      entries.map((e) => {
        const l = locationOf(e.targetId);
        return l ? trustAgentOf(l.harnessId, l.label) : undefined;
      }),
    );
    if (notice) setTrustToast({ ...notice, at: Date.now() });
  };

  /// 按键忙碌那一句里的位置名：「所有 agent」或那一列的列头名
  const keyAgent = (keyId: string) =>
    keyId === "all"
      ? t("mcp.key.allAgents")
      : (table.columns.find((c) => c.id === keyId)?.sentence ?? labelOf(keyId));

  /// 写一批（已经确认过或不需要确认）。keyId 给了就把结果浮在那颗键下。
  /// 格子先画成 ●，实心当场从中心长出来（#427，DESIGN-components「格子记号 › 刚写入」；批量按行错开）。
  /// 单格：写的时候那一格灰着；批量（按键）：只锁按下的那一项，
  /// 过了 0.3 秒门槛旁边出忙碌指示 + 一句（DESIGN 冲突表「格子变化要不要闪」）。
  /// 写入排在前面的写入之后。`reversible`：写完再按一次同一个点恰好撤回（单格一律是）
  const apply = (
    preview: McpPreview,
    allowCrossDomain: boolean,
    keyId?: string,
    reversible = true,
  ) => {
    const keys = preview.actions.map((a) => cellKeyAt(a.name, a.targetId));
    const single = keyId === undefined;
    setPane(null);
    // 批量开始时收起单格那一窗：一次只一条，撤销入口不混
    if (!single) setCellToast(null);
    setOptimisticFor(keys, "linked");
    setFlash(cellFlash([keys, "linked"]));
    if (single) setPendingCells((prev) => new Set([...prev, ...keys]));
    if (keyId) setKeyBusy({ keyId, label: () => batchBusyText("write", keyAgent(keyId)) });
    return enqueue(() => applyWrite(preview, allowCrossDomain, keys, keyId, reversible));
  };

  const applyWrite = async (
    preview: McpPreview,
    allowCrossDomain: boolean,
    keys: string[],
    keyId: string | undefined,
    reversible: boolean,
  ) => {
    const single = keyId === undefined;
    onBusy(true);
    let result: McpReport | null = null;
    try {
      result = await api.applyMcp(preview.planId, allowCrossDomain);
    } catch (error) {
      writeFault(
        error,
        preview.actions.map((a) => a.targetId),
      );
    } finally {
      onBusy(false);
      setPendingCells((prev) => {
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
      setKeyBusy((prev) => (prev?.keyId === keyId ? null : prev));
    }
    if (result !== null) {
      const created = result.entries.filter((e) => e.outcome === "created");
      const failed = result.entries.filter((e) => e.outcome === "failed");
      noticeTrust("write", created);
      const text = toastFor("write", {
        done: itemsOf(created),
        failed: itemsOf(failed).map((item, i) => {
          const at = locationOf(failed[i].targetId);
          return {
            ...item,
            reason: mcpFailedAt(at ? mcpLocationSentence(at) : failed[i].targetId, failed[i]),
          };
        }),
      });
      const undoId = result.undoId;
      // 单格：那一格的行键与列（撤不了时说明出在那一格下）。一份都没写成时
      // 仍锚在被点的那一格上（撤销的结果不落底部居中）
      const at = created[0] ?? preview.actions[0];
      const one =
        single && at
          ? {
              rowKey: rowKeyAt(at.name, at.targetId),
              columnId: mcpColumnOf(at.targetId),
            }
          : undefined;
      // 单格所在的行已说明对象：只写 `✓ 写进 [Codex] · 撤销`（撤不了时的说明同样不重复服务名）
      const rowText = one ? toastFor("write", { done: itemsOf(created), omitNames: true }) : text;
      // 密钥提醒（产品负责人 2026-10-06；#492）：写进项目文件的，写成那一条的原因位置接一句（同自动同步规则，没问过用户）；
      // 第一次暴露的多一颗紧凑键 `改为不提交`（Claude Code 挪到本地配置，别的 agent 加进 .gitignore），点了那一条换成
      // `已改为不提交`。它改的是同一批文件：后端把它并进这次写入的撤销（连同写成时自动加进 .gitignore 的那几行），
      // 沿用这次写入的撤销号，撤一次全部回到写入之前。没点它时，自动加的那几行另有撤销号，撤成配置之后、重扫之前撤
      let keyFacts: Parameters<typeof cellKeyHint>[0] = result;
      const ignoreUndos: string[] = result.gitignoreUndoId ? [result.gitignoreUndoId] : [];
      let mainUndo = undoId;
      const writtenNames = [...new Set(created.map((e) => e.name))];
      const undoIgnore = async () => {
        for (const id of ignoreUndos.splice(0).reverse()) {
          let message: string | null = null;
          try {
            const back = await api.mcpUndoWrite(id);
            if (back.outcome !== "undone") message = mcpEntryReason(back) ?? "";
          } catch {
            // 命令本身出错：原文已进日志，提示条只写失败句
            message = "";
          }
          if (message !== null)
            setGlobalToast(
              <Toast
                kind="partial"
                sentence="mcp.scope.toastUndo"
                names={writtenNames}
                reason={
                  message
                    ? t("mcp.report.gitignoreUndoFailed", { message })
                    : t("mcp.report.gitignoreUndoFailedPlain")
                }
                onDismiss={dismissGlobal}
                onClose={dismissGlobal}
              />,
            );
        }
      };
      // 撤成了回来的格（单格、批量一样）：写成的变回 ○
      const writtenBack = [[created.map((e) => cellKeyAt(e.name, e.targetId)), "missing"]] as const;
      // 只剩自动加进 .gitignore 的那一条（配置的写入撤不了）时也能撤：只撤那几行（二轮审查）
      const undoAll = () => {
        if (mainUndo) void undoWrite(mainUndo, keyId, rowText, one, undoIgnore, writtenBack);
        else if (ignoreUndos.length > 0) void undoIgnore().then(refresh);
      };
      const undoable = () => Boolean(mainUndo) || ignoreUndos.length > 0;
      setUndo(undoable() ? undoAll : null);
      /// 写成那一条（单格、批量）按此刻的密钥事实画；点了 `改为不提交` 再画一次
      const showWritten = () => {
        const keyed = cellKeyHint(keyFacts);
        const uncommitKey = keyed.addGitignore
          ? { label: t("mcp.action.uncommit"), onClick: () => void uncommit() }
          : undefined;
        if (keyId !== undefined) {
          setKeyToast({
            keyId,
            node: (
              <UndoToast
                undoId={mainUndo ?? null}
                {...text}
                // 写数量（`✓ 写进 ⎔ 2 个`），名字在点的提示框里
                names={text.kind === "success" ? undefined : text.names}
                reading={
                  text.kind === "success" ? (
                    <ToastCount n={created.length} line="toast.count.mcp" />
                  ) : undefined
                }
                reason={joinReasons(text.reason, keyed.note)}
                // 再按一次同一个点就恰好撤回时不给 `撤销`（⌘Z 照旧可用）；选中的里这一列原本已有一部分时给。
                // 密钥第一次写进仓库的多一颗 `改为不提交`，排在 `撤销` 前（同 `去处理 · 撤销`）
                go={uncommitKey}
                action={
                  undoable() && !reversible
                    ? { label: t("mcp.action.undo"), onClick: undoAll }
                    : undefined
                }
                onDismiss={dismissKey}
                onClose={text.tier === "notice" ? dismissKey : undefined}
              />
            ),
          });
        } else if (created.length > 0) {
          // 单格写成：被点那一格正下方浮起 `✓ 写进 [Codex]`（不重复服务名），替换上一条。
          // 不带撤销：再点那一格就是删掉刚写的那一份（⌘Z 照旧可用）
          setCellToast({
            id: ++cellToastSeq.current,
            rowKey: rowKeyAt(created[0].name, created[0].targetId),
            columnId: mcpColumnOf(created[0].targetId),
            node: (
              <Toast
                {...rowText}
                reason={joinReasons(rowText.reason, keyed.note)}
                go={uncommitKey}
                onDismiss={dismissCell}
              />
            ),
          });
        }
      };
      const uncommit = async () => {
        const items = created
          .filter((e) => (keyFacts.ignorable ?? []).includes(e.targetId))
          .map((e) => ({ locationId: e.targetId, name: e.name }));
        // 点的时候 ⌘Z 还指着这次写入，改完才接着指它；之后又有别的写入时不抢回来（二轮审查）
        const latest = undoRef.current === undoAll || (!undoable() && undoRef.current === null);
        let done: McpReport;
        try {
          done = await api.uncommitMcp(items, [...(mainUndo ? [mainUndo] : []), ...ignoreUndos]);
        } catch {
          // 命令本身出错：原文已进日志，提示条只写失败句（不拼系统原文）
          done = { entries: [], undoId: null, gitignoreFailed: t("mcp.report.uncommitFailed") };
        }
        // 并进了这次写入的撤销（沿用第一个号）：自动加的那几行也在里面，不再单独撤。写入之后同一个文件被改过时
        // 后端不并、给新号：撤销只撤这一步，写入那条已作废
        if (done.undoId) {
          if (mainUndo || ignoreUndos.length > 0) ignoreUndos.splice(0);
          mainUndo = done.undoId;
          if (latest) setUndo(undoAll);
        }
        keyFacts = afterUncommit(keyFacts, done);
        showWritten();
        await refresh();
      };
      if (keyId !== undefined) {
        showWritten();
      } else if (failed.length > 0) {
        // 单格失败：不出成功那一窗，同一个位置（格子正下方）说 `context7 写进 [Codex] 失败 · 原因`，
        // 第二行是写的那个文件（spec 2026-10-04-local-diagnostics R12）；提示条里不放详情
        const f = failed[0];
        const line = toastFor("write", {
          done: [],
          // 分不出原因的（core 给了原文）不说原因：空串，提示条只写失败句
          failed: itemsOf([f]).map((item) => ({ ...item, reason: mcpEntryReason(f) ?? "" })),
        });
        const path = locationOf(f.targetId)?.path;
        failCell(rowKeyAt(f.name, f.targetId), mcpColumnOf(f.targetId), f.message, {
          sentence: line.sentence,
          names: line.names,
          agents: line.agents,
          reason: line.reason,
          stats: path ? displayPath(path) : undefined,
        });
      } else if (created.length > 0) {
        showWritten();
      }
    }
    await refresh();
    setOptimisticFor(keys, null);
  };

  /// 撤销一次写入：core 只在文件仍等于写入后的样子时才从快照还原。改过了就撤不了——
  /// 撤销禁用、提示框说原因，另给「在访达中显示备份 ↗」作手动兜底（DESIGN「MCP 写入的撤销」）
  /// `one`：单格写入的撤销（那一格的行键与列）——撤成了那一窗直接消失；
  /// `back`：撤成了之后回来的格与回到的样子，播「刚写入」（单格、批量都给，#427）；
  /// 撤不了时说明也出在那一格下（单格删除的撤销给了 `at`：说明出在按下那一刻那一格的位置，那一行可能已不在）。
  /// 批量的锚在选择行里被按的那个点下（选择行已收起时 Matrix 退到那一列的列头）；
  /// 撤销的结果都有触发处，不落底部居中（底部居中只给后台自动规则）
  const undoWrite = async (
    undoId: string,
    keyId: string | undefined,
    text: ToastText,
    one?: { rowKey: string; columnId: string; at?: AnchorRect },
    /// 撤成了、重扫之前接着做的（撤回追加进 .gitignore 的那几行）：重扫会跑自动同步规则，夹在中间可能把刚撤掉的
    /// 服务按「目标已被忽略」悄悄补回来，随后再撤掉忽略那一行，密钥就没人提醒地留在仓库里
    beforeRefresh?: () => Promise<void>,
    back?: readonly (readonly [readonly string[], Dot])[],
  ): Promise<boolean> => {
    const single = one !== undefined;
    const at = one?.at;
    setUndo(null);
    // 按下的 `撤销` 原位忙碌（过了 0.3 秒门槛才出刻度 + 一句）；⌘Z 撤的也一样
    setUndoBusy(undoId);
    let report: McpUndoReport;
    try {
      report = await api.mcpUndoWrite(undoId);
    } catch (error) {
      commandFault(error, t("mcp.line.undoCannot"));
      return false;
    } finally {
      setUndoBusy((prev) => (prev === undoId ? null : prev));
    }
    if (report.outcome === "undone") {
      await beforeRefresh?.();
      setKeyToast(null);
      setCellToast(null);
      if (at) setRowToast(null);
      await refresh();
      if (back) setFlash(cellFlash(...back));
      return true;
    }
    const backup = mcpUndoBackup(report.files);
    if (report.outcome === "changed") {
      const node = (
        <Toast
          {...text}
          action={{
            label: t("mcp.action.undo"),
            onClick: () => undefined,
            disabledReason: t("mcp.undo.changed"),
          }}
          secondary={
            backup === null
              ? undefined
              : { label: t("mcp.undo.revealBackup"), onClick: () => void reveal(backup) }
          }
          onDismiss={at ? dismissRow : single ? dismissCell : dismissKey}
        />
      );
      if (one && at) setRowToast({ rowKey: one.rowKey, at, node });
      else if (one)
        setCellToast({
          id: ++cellToastSeq.current,
          rowKey: one.rowKey,
          columnId: one.columnId,
          node,
        });
      else setKeyToast({ keyId: keyId ?? "all", node });
      return false;
    }
    // 没撤成：在撤销的入口那里说（那一格下 / 那个点下）。`撤销失败`，分得出原因接在后面（分不出的原文已进日志）；
    // 已还原了一部分时说清哪几份已还原、哪份没有（#320）。有备份时给出路 `在访达中显示备份`，可以照它手动恢复
    const failure = mcpUndoFailure(report, placeOfPath);
    const failedNode = (onDismiss: () => void) => (
      <Toast
        kind="cannot"
        sentence="mcp.line.undoCannot"
        reason={failure.reason}
        stats={failure.paths.length > 0 ? failure.paths.map(displayPath).join(" · ") : undefined}
        secondary={
          backup === null
            ? undefined
            : { label: t("mcp.undo.revealBackup"), onClick: () => void reveal(backup) }
        }
        onDismiss={onDismiss}
        onClose={onDismiss}
      />
    );
    if (one && at) setRowToast({ rowKey: one.rowKey, at, node: failedNode(dismissRow) });
    else if (one)
      setCellToast({
        id: ++cellToastSeq.current,
        rowKey: one.rowKey,
        columnId: one.columnId,
        node: failedNode(dismissCell),
      });
    else setKeyToast({ keyId: keyId ?? "all", node: failedNode(dismissKey) });
    return false;
  };

  /// 写入这些格。批量或跨域的先确认（锚在触发它的键 / 格下面）。
  /// `reversible`：写完再按一次同一个点恰好撤回（见 `Pane.reversible`）
  const write = async (selections: McpSelection[], keyId?: string, reversible = true) => {
    if (selections.length === 0) return;
    const anchor = anchorNow();
    // 按键的：确认框出来之前要先算影响——只锁按下的那一项，过了 0.3 秒门槛旁边出忙碌指示 + 一句
    if (keyId !== undefined) setKeyBusy({ keyId, label: () => t("mcp.write.checking") });
    let preview: McpPreview;
    try {
      preview = await api.proposeMcpSync(selections);
    } catch (error) {
      writeFault(
        error,
        selections.map((sel) => sel.targetId),
      );
      return;
    } finally {
      if (keyId !== undefined) setKeyBusy((prev) => (prev?.keyId === keyId ? null : prev));
    }
    if (preview.actions.length === 0) {
      // 动作为空不等于「都已经有了」：同名已存在、来源读不出、格式搬不过去也都是空动作
      const reason = preview.issues[0]?.message ?? t("mcp.write.nothingNew");
      if (keyId === undefined) {
        // 点格（含挑选浮层里挑了一份）：同一个位置（被点那一格正下方）说原因
        const s = selections[0];
        failCell(rowKeyAt(s.name, s.targetId), mcpColumnOf(s.targetId), reason);
      } else {
        // 按选择行里的点：浮在那个点下
        setKeyToast({
          keyId,
          node: (
            <Toast
              kind="cannot"
              sentence="mcp.line.writeCannot"
              reason={reason}
              onDismiss={dismissKey}
              onClose={dismissKey}
            />
          ),
        });
      }
      return;
    }
    const crossDomain = preview.actions.some((action) => action.crossDomain);
    if (keyId !== undefined || crossDomain) {
      setPane({ preview, crossDomain, anchor, keyId, reversible });
      return;
    }
    // 同域单格：乐观点亮 + 闪一下，不确认；写成出例行一行（被点的那一行里，紧跟名字）
    await apply(preview, false);
  };

  // ===== 修改生效范围：移过去整行（spec 2026-09-30-mcp-config-scope R3 R4；#498 起两页只有移过去） =====

  /// 这一行有没有能放到别处的：它这一页里有亮着的一份（只从别处订阅来的行没有）
  const movable = (placed: McpPlacedRow) =>
    pageOf(placed).targets.some((t) => cellViewOf(placed, t.id, labelOf)?.dot === "linked");

  /// 扫描里一份定义放到某个位置时的格（跨生效范围的也在）：确认框先说哪几份写不过去
  const cellAt: ScopeCellAt = (sourceId, name, targetId) => {
    const entry = overview?.entries.find((e) => e.sourceId === sourceId && e.name === name);
    const cell = entry?.cells.find((c) => c.targetId === targetId);
    return cell && entry ? { cell, unsupportedField: entry.unsupportedField ?? null } : undefined;
  };

  /// 确认框里选的去处在扫描里的那一页
  const scopeTargetOf = (key: LocationKey): McpDomain | undefined =>
    domains.find((d) => d.key === key && d.targets.length > 0);

  /// 生效范围格的 `修改`（或右键「修改生效范围…」）：出确认框；结果提示锚在按下那一刻那一格的位置
  const openScopeDialog = (placed: McpPlacedRow, trigger: HTMLElement) => {
    const r = trigger.getBoundingClientRect();
    setPick(null);
    setScopeDialog({
      rowKey: rowKeyOf(placed),
      at: { top: r.top, left: r.left, right: r.right, bottom: r.bottom },
    });
  };

  /// 一个去处为什么选不了（确认框里那一项灰着、名字后写短句、悬停说全句）：现在就在这里、已有同名、一份都放不过去、
  /// 那里没有能写 MCP 的位置
  const targetBlocked = (
    placed: McpPlacedRow,
    key: LocationKey,
  ): { why: string; note: string } | null => {
    const from = pageOf(placed);
    const to = scopeTargetOf(key);
    const name = mcpPlaceNameOf(key);
    if (to === undefined)
      return {
        why: t("mcp.scope.noConfigPlace", { place: placeInSentence(key, name) }),
        note: t("mcp.scope.noConfigNote"),
      };
    const plan = scopeMovePlan(placed, from, to, labelOf, mcpLocationSentence, cellAt);
    return scopeMoveBlocked(placed, plan, from, to, name, labelOf);
  };

  /// 选中的去处（选不了的不算）的计划与它在句子里的名字
  const scopePlan = (placed: McpPlacedRow, target: LocationKey) => {
    const from = pageOf(placed);
    const to = targetBlocked(placed, target) === null ? scopeTargetOf(target) : undefined;
    const plan: ScopeMove =
      to === undefined
        ? { selections: [], stays: [], cant: [] }
        : scopeMovePlan(placed, from, to, labelOf, mcpLocationSentence, cellAt);
    return { from, to, plan, toLabel: mcpPlaceNameOf(target) };
  };

  /// 整行哪儿都去不了（确认框里每个别的去处都灰着）：生效范围格的 `修改` 禁用、说原因（第 9 节第 4 条）。
  /// 只在 `修改` 出来的那一行上算（悬停那一刻），不给每一行都算一遍
  const scopeRowOff = (placed: McpPlacedRow): string | undefined => {
    const from = pageOf(placed);
    const keys = ["global", ...places.sorted.map((p) => p.key)];
    const blocked = keys.map((key) => {
      const to = scopeTargetOf(key);
      const plan =
        to === undefined || to.key === from.key
          ? undefined
          : scopeMovePlan(placed, from, to, labelOf, mcpLocationSentence, cellAt);
      return {
        key,
        why: targetBlocked(placed, key)?.why ?? null,
        noLevel:
          plan !== undefined && plan.selections.length === 0 && plan.cant.length === 0
            ? plan.stays
            : [],
      };
    });
    return scopeRowBlocked(placed, from, blocked) ?? undefined;
  };

  /// 移出 git 仓库（这一行在项目里随仓库提交）：选中那一项 git 记号的一句「cardbox-db 会从 CardBox 的 git 仓库里删除。」
  const leavesRepo = (placed: McpPlacedRow, from: McpDomain): string | undefined => {
    const committed = overview?.commit?.rows.some(
      (r) => r.domain === from.key && r.name === placed.name && r.committed,
    );
    return committed
      ? t("skills.scope.leavesRepo", { name: placed.name, repo: mcpPlaceNameOf(from.key) })
      : undefined;
  };

  /// 确认框这一刻的样子：能不能做、选中那一项名字后两枚记号说什么（「!」：留在原处的那几家——做完的提示条会接它，
  /// 提示条不说弹窗里没说过的事——与写不过去的原因；git：移出 git 仓库）、去处的名字
  const scopeView = (placed: McpPlacedRow, target: LocationKey): ScopeChoiceView => {
    const { from, to, plan, toLabel } = scopePlan(placed, target);
    if (to === undefined)
      return { blocked: t("mcp.scope.pickScope"), marks: { warn: [], git: [] }, toLabel };
    const stays = scopeStaysText(plan, placeInSentence(from.key, mcpPlaceNameOf(from.key)));
    const leaves = leavesRepo(placed, from);
    // 留在原处的那几家与写不过去的原因是一件事：短词 `Codex 无法移动`
    const cant = [...(stays === undefined ? [] : [stays]), ...scopeCantNotes(plan)];
    return {
      blocked: plan.selections.length === 0 ? t("mcp.scope.nothingToMove") : null,
      marks: {
        warn: cant.length === 0 ? [] : [{ short: cantMoveShort(scopeStaying(plan)), lines: cant }],
        git: leaves === undefined ? [] : [leaves],
      },
      toLabel,
    };
  };

  /// 勾了「不随仓库提交」（#492）：要提醒的 Claude Code `.mcp.json`（`local`：确认框里出勾选时对它提醒的目标）换成同一个
  /// 项目的本地配置——id 同 core（`<.mcp.json 的 id>:local`）；别的 agent 照写，后端写完加进 .gitignore
  const uncommittedPlan = (plan: ScopeMove, local: ReadonlyArray<string>): ScopeMove => ({
    ...plan,
    selections: plan.selections.map((sel) =>
      local.includes(sel.targetId) ? { ...sel, targetId: `${sel.targetId}:local` } : sel,
    ),
  });

  /// 确认了：这边亮着的先画成空心；写进去处，写成的那几份再从这边删掉。
  /// 勾了「不随仓库提交」（#492）：要提醒的 Claude Code `.mcp.json` 换成同一个项目的本地配置再写，别的 agent 写完加进 .gitignore
  const changeScope = (target: LocationKey, gitignore: ScopeGitignore) => {
    const dialog = scopeDialog;
    if (dialog === null) return;
    setScopeDialog(null);
    const placed = table.rows.find((r) => rowKeyOf(r) === dialog.rowKey);
    if (placed === undefined) return;
    const scoped = scopePlan(placed, target);
    const { from, to, toLabel } = scoped;
    const plan = gitignore.add ? uncommittedPlan(scoped.plan, gitignore.local) : scoped.plan;
    if (to === undefined || plan.selections.length === 0) return;
    const fromKeys = [...new Set(plan.selections.map((sel) => cellKeyAt(sel.name, sel.sourceId)))];
    setCellToast(null);
    setCellNotice(null);
    setOptimisticFor(fromKeys, "missing");
    // 原处的格当场缩回（同挪走的那一格）
    setFlash(cellFlash([fromKeys, "missing"]));
    void enqueue(() =>
      applyScopeChange(placed, from, to, toLabel, plan, fromKeys, dialog.at, gitignore),
    );
  };

  const applyScopeChange = async (
    placed: McpPlacedRow,
    from: McpDomain,
    to: McpDomain,
    toLabel: string,
    plan: ScopeMove,
    fromKeys: string[],
    at: AnchorRect,
    gitignore: ScopeGitignore,
  ) => {
    const rowKey = rowKeyOf(placed);
    // 结果出在底部居中：触发它的是确认框里的墨键，确认框一关键就没了（DESIGN「提示条放哪」：键随页面消失了 → 底部居中）。
    // 句子里的用户级：English 写 `the User scope`
    const toName = placeInSentence(to.key, toLabel);
    const fromName = placeInSentence(from.key, mcpPlaceNameOf(from.key));
    // 主行整句：`移到 CardBox filesystem` / `filesystem 移到 CardBox 失败`
    const line = "mcp.scope.toastMove";
    const cannotLine = "mcp.scope.toastMoveCannot";
    onBusy(true);
    let written: McpReport | null = null;
    let removed: McpReport | null = null;
    let problem: string | null = null;
    let created: McpReport["entries"] = [];
    try {
      const preview = await api.proposeMcpSync(plan.selections);
      if (preview.actions.length > 0) {
        // 密钥提醒（S19）：后端按来源与目标的 git 事实再判一次；勾了的只给「第一次暴露」的项目文件加
        written = await api.applyMcp(preview.planId, true, gitignore.add);
        created = written.entries.filter((e) => e.outcome === "created");
        // 移动：写成的那几份才从这边删；没写成的留着，不会两边都没了
        // 去了几处的同一份只删一次
        const drop = [
          ...new Map(
            plan.selections
              .filter((sel) =>
                created.some((c) => c.name === sel.name && c.targetId === sel.targetId),
              )
              .map((sel) => [sel.sourceId, { locationId: sel.sourceId, name: sel.name }]),
          ).values(),
        ];
        if (drop.length > 0) removed = await api.deleteMcpOriginal(drop);
      }
      // 分不出原因的（core 给了原文）只写失败句：空串（spec #239 第 43 条）
      const miss =
        written?.entries.find((e) => e.outcome === "failed") ??
        removed?.entries.find((e) => e.outcome !== "removed");
      problem = miss
        ? (mcpEntryReason(miss) ?? "")
        : created.length === 0
          ? (preview.issues[0]?.message ?? t("mcp.scope.nothingToMove"))
          : null;
    } catch {
      // 命令本身出错：原文已进日志（后端 `err`），提示条只写失败句
      problem = "";
    } finally {
      onBusy(false);
    }
    noticeTrust("write", created);
    const flashKeys = created.map((e) => cellKeyAt(e.name, e.targetId));
    const one = { rowKey, columnId: "", at };
    // 撤成了回来的格：写过去的变回 ○；这边删掉的变回 ●
    const writtenBack = [[flashKeys, "missing"]] as const;
    const removedBack = [[fromKeys, "linked"]] as const;
    const undoText: ToastText = {
      tier: "routine",
      kind: "success",
      sentence: line,
      place: toName,
      names: [placed.name],
      agents: [],
    };
    // ⌘Z：移动时先还原删掉的那几份，成了再拿掉写过去的那几份——中途撤不了就停，不会两边都没了。
    // 写过去的那几份不走写入的快照：删的时候又写过同一个文件（Claude Code 的用户级与项目本地配置都在
    // ~/.claude.json），写入那次的撤销号已经失效；直接从目标里删掉刚写的那几份。这边一份都没删成的只有一次写入，照常撤
    const writeUndo = written?.undoId ?? null;
    const removeUndo = removed?.undoId ?? null;
    // 密钥提醒（S19）追加进 .gitignore 的那几行另有一个撤销号：配置撤回之后再撤它（先撤它的话，密钥还在文件里、
    // 却已不被忽略）。撤不回只多一行忽略，不拦前面的撤销，提示条说一声
    const ignoreUndo = written?.gitignoreUndoId ?? null;
    const undoIgnore = async () => {
      if (ignoreUndo === null) return;
      try {
        const back = await api.mcpUndoWrite(ignoreUndo);
        // 分不出原因的（core 给了原文 `detail`）只写失败句，原文已进日志
        const why = mcpEntryReason(back);
        if (back.outcome !== "undone")
          setGlobalToast(
            <Toast
              kind="partial"
              sentence="mcp.scope.toastUndo"
              names={[placed.name]}
              reason={
                why === undefined
                  ? t("mcp.report.gitignoreUndoFailedPlain")
                  : t("mcp.report.gitignoreUndoFailed", { message: why })
              }
              onDismiss={dismissGlobal}
              onClose={dismissGlobal}
            />,
          );
      } catch (error) {
        commandFault(error, t("mcp.line.undoCannot"));
      }
    };
    /// 拿掉写过去的那几份；都拿掉了为 true
    const takeBack = async (): Promise<boolean> => {
      let ok = false;
      try {
        const back = await api.deleteMcpOriginal(
          created.map((e) => ({ locationId: e.targetId, name: e.name })),
        );
        const miss = back.entries.find((e) => e.outcome !== "removed");
        if (miss)
          setGlobalToast(
            <Toast
              kind="partial"
              sentence="mcp.scope.toastUndoCannot"
              names={[placed.name]}
              reason={mcpTakeBackFailed(toName, miss)}
              onDismiss={dismissGlobal}
              onClose={dismissGlobal}
            />,
          );
        ok = miss === undefined;
      } catch (error) {
        commandFault(error, t("mcp.line.undoCannot"));
      }
      await refresh();
      return ok;
    };
    const undoMove =
      writeUndo === null
        ? null
        : removeUndo === null
          ? () => void undoWrite(writeUndo, undefined, undoText, one, undoIgnore, writtenBack)
          : () =>
              void (async () => {
                if (
                  (await undoWrite(removeUndo, undefined, undoText, one, undefined, removedBack)) &&
                  (await takeBack())
                ) {
                  setFlash(cellFlash(...writtenBack));
                  await undoIgnore();
                }
              })();
    // 提示条上的 `撤销` 与 ⌘Z 是同一个（两页一致，第 9 节第 5 条），按了一个另一个也就没了；带 `撤销` 的那一窗
    // 只到它消失为止（#509 撤销随提示条走，同 Skills 页：MCP 不暂存，作废只让 ⌘Z 不再指着它），否则到下一次写入为止
    let lease: UndoLease | null = null;
    const runUndo =
      undoMove === null
        ? null
        : () => {
            if (lease !== null && !lease.take()) return;
            if (undoRef.current === runUndo) setUndo(null);
            setGlobalToast(null);
            undoMove();
          };
    setUndo(runUndo);
    // 密钥提醒（S19）：来源被忽略、目标也自动加进了 .gitignore 的，在原因的位置说「已加进 .gitignore」；
    // 确认框没对某个目标出过勾选（检查之后来源又变了）却把密钥第一次写进了仓库的、勾选护着的文件确认前被 `git add`
    // 了（issue #155）的，也说一声；按目标比对，确认框里说过的不再说（同「保留这份」）
    const keyNote = written ? keyHintNoteAsked(written, gitignore) : undefined;
    if (created.length === 0) {
      setGlobalToast(
        <Toast
          kind="cannot"
          sentence={cannotLine}
          place={toName}
          names={[placed.name]}
          reason={problem || undefined}
          onDismiss={dismissGlobal}
          onClose={dismissGlobal}
        />,
      );
    } else if (problem !== null) {
      setGlobalToast(
        <Toast
          kind="partial"
          sentence={line}
          place={toName}
          names={[placed.name]}
          reason={joinReasons(problem, keyNote)}
          onDismiss={dismissGlobal}
          onClose={dismissGlobal}
        />,
      );
    } else {
      // 底部居中 `✓ 移到 CardBox filesystem · Claude Desktop 那份留在用户级` + `撤销`（与 ⌘Z 同一个）
      const trail = scopeMovedTrail(fromName, scopeStaying(plan));
      // 撤销随这一窗：作废时 ⌘Z 不再指着它；它还挂着（切走了没卸下的那一份）就收起，回来不再出一颗撤不了的键
      let shown: ReactNode = null;
      const offered =
        runUndo === null
          ? null
          : undoLease(() => {
              dropUndo(runUndo);
              setGlobalToast((cur) => (cur !== null && cur === shown ? null : cur));
            });
      lease = offered;
      shown = (
        <Toast
          kind="success"
          sentence={line}
          place={toName}
          names={[placed.name]}
          trail={trail}
          // 第三方模式那一份没写成：成功句后接那一句（`McpReportEntry.mirrorFailed`）；再接密钥提醒的那一句
          reason={joinReasons(mirrorFailedNote(created), keyNote)}
          action={
            runUndo && offered
              ? { label: t("mcp.action.undo"), onClick: runUndo, lease: offered }
              : undefined
          }
          onDismiss={dismissGlobal}
        />
      );
      setGlobalToast(shown);
    }
    await refresh();
    setOptimisticFor(fromKeys, null);
    // 放过去的那一行闪一下（目标生效范围不在表格里时没有那一行，只有提示条）
    if (flashKeys.length > 0) setFlash(cellFlash([flashKeys, "linked"]));
  };

  // ===== 删除：点 ●，或选择行全有时按下；确认之后从那个 agent 的配置里删掉（DESIGN「删除原件」MCP） =====

  /// 这一列的配置里有没有这一行（●）
  const holds = (p: McpDomain, name: string, targetId: string) => {
    const row = p.rows.find((r) => r.name === name);
    return row !== undefined && cellViewOf(row, targetId, labelOf)?.dot === "linked";
  };

  /// 这个位置里除了要删的那几列，还有同名定义的 agent（确认框说它们不受影响）
  const othersHolding = (p: McpDomain, names: string[], except: Set<string>): string[] => {
    const heads = columnNames(p.targets);
    return [
      ...new Set(
        p.targets
          .filter((t) => !except.has(t.id) && names.some((name) => holds(p, name, t.id)))
          .map((t) => heads.get(t.id) ?? t.label),
      ),
    ];
  };

  /// 点 ●：别的 agent 里还有同名定义就直接删（带撤销）；是这个位置里最后一份才锚在那一格下出确认框
  /// （DESIGN「表格」MCP 条：只有删完这一行就没了的才确认）。`holders`：这一格里有它的几处——Claude Code 在项目里
  /// 本地配置与 .mcp.json 是同一格（#495），两处都有时一起删
  const askDeleteOriginal = (p: McpDomain, row: McpDomainRow, holders: McpLocation[]) => {
    const target = holders[0];
    const agent = columnNames(p.targets).get(target.id) ?? target.label;
    const r = cellElement(
      mcpRowKey(p.key, row.name),
      mcpColumnOf(target.id),
    )?.getBoundingClientRect();
    const others = othersHolding(p, [row.name], new Set(holders.map((h) => h.id)));
    const differs = differingSourceIds(row, new Set(p.targets.map((t) => t.id))).length > 0;
    const pane: DeletePane = {
      items: holders.map((h) => ({ locationId: h.id, name: row.name })),
      agent: { id: target.harnessId, name: mcpAgentName(target) },
      anchor: r ? { top: r.top, left: r.left, right: r.right, bottom: r.bottom } : undefined,
      text: deleteMcpOriginalConfirm({ agent, name: row.name, others }),
      undoable: others.length === 0 || differs,
    };
    if (others.length > 0) void deleteOriginal(pane);
    else setDeletePane(pane);
  };

  /// 选择行全有时按下（某一列或「所有位置」）：确认一次删这一批，锚在按下的那个点下。
  /// `全部` 下这一批可以分属几个位置：「别处还有没有」按每一项自己的位置算
  const askDeleteBatch = (table: McpTable, items: McpRemoveItem[], keyId: string) => {
    if (items.length === 0) return;
    const names = [...new Set(items.map((item) => item.name))];
    const agents = new Set<string>();
    const others = new Set<string>();
    let leaving = 0;
    let differs = false;
    for (const p of table.pages) {
      const mine = items.filter((item) => p.targets.some((t) => t.id === item.locationId));
      if (mine.length === 0) continue;
      const heads = columnNames(p.targets);
      const targets = p.targets.filter((t) => mine.some((item) => item.locationId === t.id));
      for (const t of targets) agents.add(heads.get(t.id) ?? t.label);
      const except = new Set(targets.map((t) => t.id));
      const here = [...new Set(mine.map((item) => item.name))];
      for (const agent of othersHolding(p, here, except)) others.add(agent);
      leaving += here.filter((name) => othersHolding(p, [name], except).length === 0).length;
      differs ||= here.some((name) => {
        const row = p.rows.find((r) => r.name === name);
        return (
          row !== undefined &&
          differingSourceIds(row, new Set(p.targets.map((t) => t.id))).length > 0
        );
      });
    }
    const pane: DeletePane = {
      items,
      keyId,
      anchor: anchorNow(),
      text: deleteMcpBatchConfirm({ agents: [...agents], names, others: [...others], leaving }),
      undoable: false,
    };
    // 有一行会删到这个位置里的最后一份才确认（也才给撤销）；每一行别处都还有一样的，直接删、不给撤销
    const emptiesARow = leaving > 0;
    pane.undoable = emptiesARow || differs;
    if (emptiesARow) setDeletePane(pane);
    else void deleteOriginal(pane);
  };

  /// 确认之后删。单格：那一格灰着（仍画 ●），删成了实心缩回成 ○、在按下那一刻那一格的位置出例行一行 + `撤销`，
  /// 没删成在同一个位置说原因。批量：格子当即画成空心、实心按行错开依次缩回（#427），只锁按下的那一项；结果浮在那个点下，
  /// 一条提示条 + `撤销`（撤这一批）。删除后一律给 `撤销`（从快照原样还原）。与写进排同一个队
  const deleteOriginal = (del: DeletePane) => {
    setDeletePane(null);
    setCellNotice(null);
    setCellToast(null);
    const keyId = del.keyId;
    const keys = del.items.map((item) => cellKeyAt(item.name, item.locationId));
    if (keyId === undefined) {
      setOptimisticFor(keys, "linked");
      setPendingCells((prev) => new Set([...prev, ...keys]));
    } else {
      setOptimisticFor(keys, "missing");
      setFlash(cellFlash([keys, "missing"]));
      setKeyBusy({ keyId, label: () => batchBusyText("delete", keyAgent(keyId)) });
    }
    const one = del.items[0];
    const cannot = (reason: string | undefined) =>
      setRowToast({
        rowKey: rowKeyAt(one.name, one.locationId),
        at: del.anchor,
        node: (
          <Toast
            kind="cannot"
            sentence="mcp.line.deleteCannot"
            names={[one.name]}
            reason={reason}
            onDismiss={dismissRow}
            onClose={dismissRow}
          />
        ),
      });
    return enqueue(async () => {
      onBusy(true);
      let result: McpReport | null = null;
      // 单格删成了：那一格从灰着的 ● 变成 ○ 时实心缩回（#427）
      let emptied = false;
      try {
        result = await api.deleteMcpOriginal(del.items);
      } catch (error) {
        // 单格：命令本身出错的原文已进日志（后端 `err`），提示条只写失败句（spec #239「出错的时候」）
        if (keyId === undefined) cannot(undefined);
        else commandFault(error, t("mcp.line.deleteFailed"));
      } finally {
        onBusy(false);
        if (keyId === undefined)
          setPendingCells((prev) => {
            const next = new Set(prev);
            for (const k of keys) next.delete(k);
            return next;
          });
        else setKeyBusy((prev) => (prev?.keyId === keyId ? null : prev));
      }
      if (result !== null && keyId === undefined) {
        if (!result.entries.some((e) => e.outcome === "removed")) {
          // 分不出原因的（core 给了原文 `detail`）只写失败句
          const first = result.entries[0];
          cannot(first === undefined ? t("mcp.delete.noChange") : mcpEntryReason(first));
        } else {
          emptied = true;
          // 第三方模式那一份没删成时，成功句后接那一句
          const mirrorFailed = result.entries.find((e) => e.outcome === "removed")?.mirrorFailed;
          const text = del.resultText ?? deletedMcpOriginalToast(one.name, del.agent, mirrorFailed);
          const undoId = result.undoId;
          const at = {
            rowKey: rowKeyAt(one.name, one.locationId),
            columnId: mcpColumnOf(one.locationId),
            at: del.anchor,
          };
          const undo =
            undoId && del.undoable
              ? () => void undoWrite(undoId, undefined, text, at, undefined, [[keys, "linked"]])
              : null;
          setUndo(undo);
          setRowToast({
            rowKey: rowKeyAt(one.name, one.locationId),
            at: del.anchor,
            node: (
              <UndoToast
                undoId={undoId}
                {...text}
                action={
                  undo && del.undoKey !== false
                    ? { label: t("mcp.action.undo"), onClick: undo }
                    : undefined
                }
                onDismiss={dismissRow}
              />
            ),
          });
        }
      } else if (result !== null && keyId !== undefined) {
        const removed = result.entries.filter((e) => e.outcome === "removed");
        // 拿不掉的写法、已经不在的等以 skipped + 原因回来：和失败一样弹回、说原因
        const failed = result.entries.filter((e) => e.outcome !== "removed");
        setOptimisticFor(
          failed.map((e) => cellKeyAt(e.name, e.targetId)),
          null,
        );
        const text = toastFor("delete", {
          done: itemsOf(removed),
          failed: itemsOf(failed).map((item, i) => ({
            ...item,
            reason: mcpEntryReason(failed[i]) ?? "",
          })),
        });
        const undoId = result.undoId;
        const undo =
          undoId && del.undoable && removed.length > 0
            ? () =>
                void undoWrite(undoId, keyId, text, undefined, undefined, [
                  [removed.map((e) => cellKeyAt(e.name, e.targetId)), "linked"],
                ])
            : null;
        setUndo(undo);
        setKeyToast({
          keyId,
          node: (
            <UndoToast
              undoId={undoId}
              {...text}
              // 写数量（`✓ 已从 ⎔ 删除 3 个`），名字在点的提示框里
              names={text.kind === "success" ? undefined : text.names}
              reading={
                text.kind === "success" ? (
                  <ToastCount n={removed.length} line="toast.count.mcp" />
                ) : undefined
              }
              action={undo ? { label: t("mcp.action.undo"), onClick: undo } : undefined}
              onDismiss={dismissKey}
              onClose={text.tier === "notice" ? dismissKey : undefined}
            />
          ),
        });
      }
      await refresh();
      setOptimisticFor(keys, null);
      if (emptied) setFlash(cellFlash([keys, "missing"]));
    });
  };

  /// 名称后的提交状态浮层选了另一项（#495）：即改即生效，一次切换动这一行涉及的每个 agent，进撤销（⌘Z；不给撤销键，
  /// 再选回去就是反操作）。结果锚在这一行按下那一刻那颗键的位置；有几处没改成（一行涉及几个 agent）说是哪一家
  const setCommit = (placed: McpPlacedRow, commit: boolean, key: HTMLElement) => {
    const r = key.getBoundingClientRect();
    const at = { top: r.top, left: r.left, right: r.right, bottom: r.bottom };
    const rowKey = rowKeyOf(placed);
    setCellToast(null);
    setCellNotice(null);
    return enqueue(async () => {
      onBusy(true);
      let report: McpReport | null = null;
      let problem: string | undefined;
      try {
        report = await api.setMcpCommit(placed.domainKey, placed.name, commit);
      } catch (error) {
        // 做不了的原因（core 说的一句）照说；分不出原因的只写失败句，原文已进日志
        problem = errorSentence(error, "") || undefined;
      } finally {
        onBusy(false);
      }
      const sentence = commit ? "mcp.commit.doneOn" : "mcp.commit.doneOff";
      if (report === null) {
        setRowToast({
          rowKey,
          at,
          node: (
            <Toast
              kind="cannot"
              sentence="mcp.commit.cannot"
              names={[placed.name]}
              reason={problem}
              onDismiss={dismissRow}
              onClose={dismissRow}
            />
          ),
        });
      } else {
        const undoId = report.undoId;
        const text: ToastText = {
          tier: "routine",
          kind: "success",
          sentence,
          names: [placed.name],
          agents: [],
        };
        setUndo(
          undoId
            ? () => void undoWrite(undoId, undefined, text, { rowKey, columnId: "", at })
            : null,
        );
        const skipped = commitSkippedText(report.commitSkipped);
        setRowToast({
          rowKey,
          at,
          node: (
            <Toast
              kind={skipped ? "partial" : "success"}
              sentence={sentence}
              names={[placed.name]}
              reason={skipped}
              onDismiss={dismissRow}
              onClose={skipped ? dismissRow : undefined}
            />
          ),
        });
      }
      await refresh();
    });
  };

  /// 点一格：○＝写进（同域单格直接写），●＝确认后从这个 agent 的配置里删掉
  /// 列是 agent；落到这一行自己位置里这一列的配置位置上，判断在这一行自己那一页里做
  const onCell = (rowKey: string, columnId: string) => {
    const placed = table.rows.find((r) => rowKeyOf(r) === rowKey);
    const column = table.columns.find((c) => c.id === columnId);
    const target = placed && column ? targetAt(placed, column) : undefined;
    if (!placed || !column || !target) return;
    const p = pageOf(placed);
    const row: McpDomainRow = placed;
    // Claude Code 在项目里本地配置与 .mcp.json 是同一格（#495）：有一处有就是 ●，点 ● 一起删；点 ○ 写进 .mcp.json
    const holders = placesAt(placed, column).filter(
      (l) => cellViewOf(row, l.id, labelOf)?.dot === "linked",
    );
    const view =
      holders.length > 0
        ? cellViewOf(row, holders[0].id, labelOf)
        : cellViewOf(row, target.id, labelOf);
    if (view === null) return;
    // 位置无效（整份配置读不出来）：点格＝在访达中显示那个配置文件，交给用户自己去看
    if (view.issue === "invalidLocation") {
      void reveal(target.path);
      return;
    }
    if (!view.clickable) return;
    setCellNotice(null);
    // ●：先确认，再从这个 agent 的配置里删掉（是不是这一行的来源都一样）
    if (view.dot === "linked") {
      askDeleteOriginal(p, row, holders);
      return;
    }
    const source = sourceForMissingTarget(row, target.id);
    if (source === null) {
      const choices = pickChoices(row, target.id);
      const trigger = cellElement(rowKey, columnId);
      if (choices.length < 2 || trigger === null) {
        // 走不到挑选（按理不会）：不替用户挑，格下说清为什么没写
        failCell(rowKey, columnId, ambiguousText(row.name));
        return;
      }
      // 有好几份不一样的同名定义：不替用户挑，也不另开页——锚在格子上出小浮层挑一份（再点一下收起）
      if (pick?.name === row.name && pick.targetId === target.id) {
        setPick(null);
        return;
      }
      openPick({ name: row.name, targetId: target.id, trigger, choices });
      return;
    }
    void write([{ sourceId: source.sourceId, name: row.name, targetId: target.id }]);
  };

  /// 格子本身（挑选浮层的锚）：那一行里第几列的那颗格
  const cellElement = (rowKey: string, columnId: string): HTMLElement | null => {
    const column = table.columns.findIndex((c) => c.id === columnId);
    const rowEl = document.querySelector(`[data-row="${CSS.escape(rowKey)}"]`);
    return rowEl?.querySelector<HTMLElement>(`[data-cell$=":${column}"]`) ?? null;
  };

  /// 打开挑选浮层，同时懒取各份的字段级差异（只要字段名；取不到就只说「配置不一样」）
  const openPick = (next: McpPick) => {
    setPick(next);
    const ids = next.choices.map((entry) => entry.sourceId);
    const settle = (diff: McpPick["diff"]) =>
      setPick((prev) =>
        prev?.name === next.name && prev.targetId === next.targetId ? { ...prev, diff } : prev,
      );
    api.mcpFieldDiff(next.name, ids).then(settle, () => settle(null));
  };

  /// 挑了一份：焦点先还给格子（跨域确认框锚在它下面），再照单格写入走
  const choose = (sourceId: string) => {
    if (pick === null) return;
    const { name, targetId, trigger } = pick;
    trigger.focus();
    setPick(null);
    void write([{ sourceId, name, targetId }]);
  };

  // 这一行归属的那一处的配置文件路径：筛选框也搜它
  const rowOriginPath = (row: McpDomainRow) => {
    const originId = mcpGroupOf(row);
    return locationOf(originId)?.path ?? originId;
  };
  /// 定义所在位置的名字（spec #239 第 41 条）：与确认框、挑选浮层同一套（`Claude Code`、
  /// `CardBox · Claude Code 本地配置`）；表里没有这一列（#482），用来排先后与筛选
  const rowOriginName = (row: McpPlacedRow) => {
    const originId = mcpGroupOf(row);
    const location = locationOf(originId);
    return location ? mcpOriginName(mcpPlaceNameOf(location.domain), location) : originId;
  };
  // 筛选行右端的 `来源` 下拉（#712，同 Skills 的 `来源`）：按发布方的 GitHub 账号分组，认不出的归 `未知`；个数在当前
  // 生效范围下数，不管筛选框；换了生效范围后选的来源不在了回到 `全部`；常驻
  const placeRows = rowsByPlace(domains);
  const bar = filterBar?.(null, (location) => placeCount(location, placeRows), fromFilter.picker);

  // ===== 渲染 =====

  // `发现` 一面：页面头右端换成搜索框与 `从配置安装`，没有筛选行（R4）；底部居中那一叠照常在
  // 装上了 MCP：这一页重扫（`我的` 里多出那一行）；撤销交给这一页的撤销栈（⌘Z），只到装完那一窗消失为止（#509）
  // 离开 `发现` 时有进行中的工作（#684）：这一面留在 Activity 里（state 留着、effect 拆掉），切回来仍是那一页。
  // 两种返回都把它放在第一个位置，切面时 React 认得是同一个
  const discoverFlow =
    install && (face === "discover" || discoverWork) ? (
      <Activity mode={face === "discover" ? "visible" : "hidden"}>
        <DiscoverFlow
          domain="mcp"
          context={install}
          onChanged={refresh}
          onUndoable={setUndo}
          onUndoGone={dropUndo}
          onError={onError}
          placeOfPath={placeOfPath}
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
        {trustToast ? (
          <McpTrustToast
            key={trustToast.at}
            notice={trustToast}
            onDismiss={dismissTrust}
            onError={onError}
          />
        ) : null}
      </>
    );
  }

  /// 页面头右端只有 `配置文件`（R5；#503 起原 `自动同步`，带齿轮的文件图标，与 Skills 的 `存放位置` 同一句式）：
  /// 生效范围里一个位置都没有（没有检测到项目）时不给
  const sourceKeys = (
    <>
      {locations.length > 0 ? (
        <SourceKeys
          manageLabel={mcpSourcesTitle()}
          manageIcon={<IconFileCog />}
          onManage={openManageSources}
        />
      ) : null}
      {/* 最右端 `+ 从配置安装`（#624）：不随范围里有没有位置变（生效范围在推入页里选） */}
      {install ? <PasteKey domain="mcp" keyRef={pasteKey} onClick={openPaste} /> : null}
    </>
  );
  /// 推入页与装完那一窗：挂在 `我的` 每一种样子（扫描中、没有位置、表格）的同一个位置，换样子时不卸载
  const pasteFlow = install ? (
    <PasteInstall
      domain="mcp"
      open={pasteOpen}
      onClose={closePaste}
      context={install}
      onChanged={() => {
        setRepoReload((k) => k + 1);
        return refresh();
      }}
      onUndoable={setUndo}
      onUndoGone={dropUndo}
      onError={onError}
      placeOfPath={placeOfPath}
      onLanded={landAt}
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
  /// 表格还没有时的外框：页面头右端照常放筛选框 + `配置文件`（切页签、扫描完时页面头不跳）+ 一块空态
  const frame = {
    filterText,
    onFilterText: setFilterText,
    actions: sourceKeys,
    enabled: !manageOpen && !pasteOpen && !repoOpen,
    bar,
  };
  /// 勾了 OpenCode 的说明（#115）：表格上方（筛选行下，`flush`）与两种空态上方（只勾了 OpenCode 时
  /// 一个配置位置都没有，正是最该说的时候）同一块
  const openCodePanel = (flush: boolean) => (
    <NoticePanel
      scope="section"
      mark={false}
      open={openCodeHint.visible}
      onClose={openCodeHint.dismiss}
      oneLine
      flush={flush}
      message={HINTS["mcp-opencode"]({ agents: [], skills: 0 })}
    />
  );
  /// 配置文件页（二级页，#646）：按生效范围分节，节头选自动同步到哪些 agent，每个配置文件一个开关（默认关）；
  /// 以前订阅的别处配置照旧能移除
  const managePage = manageOpen ? (
    <McpSourcesPage
      keys={locationsOf(
        "all",
        places.sorted.map((p) => p.key),
      )}
      placeName={mcpPlaceNameOf}
      modelOf={modelOf}
      version={overview}
      onChange={refresh}
      onClose={closeManage}
      returnFocus={() => manageKey.current}
    />
  ) : null;
  if (!overview)
    return withPaste(
      <LocationFrame
        {...frame}
        empty={
          scanFailed
            ? { description: t("mcp.empty.readFailed"), art: "emptyFolder" }
            : { description: t("mcp.empty.reading"), busy: true, art: "scanning" }
        }
      />,
    );

  /// 没有能用 MCP 的 agent 时空态里那颗键（spec #239 第 5 条）：到设置里显示 agent
  const settingsKey = onOpenSettings
    ? { label: t("mcp.empty.goSettings"), onClick: onOpenSettings }
    : undefined;
  // 一个配置位置都没有＝显示的 agent 里没有能用 MCP 的：说结果，再说装哪几个、去设置里显示（spec #239 第 5 条）
  if (overview.locations.length === 0) {
    return withPaste(
      <LocationFrame
        {...frame}
        hint={openCodePanel(false)}
        empty={{
          description: t("mcp.empty.noAgents"),
          hint: t("mcp.empty.noAgentsHint"),
          art: "noDirs",
          action: settingsKey,
        }}
      />,
    );
  }

  // 项目列表是 Skills 与 MCP 的并集：选中的项目在 MCP 这边可能一个配置位置都没有（没开能写 MCP 的 agent）
  if (pages.length === 0) {
    return withPaste(
      <LocationFrame
        {...frame}
        hint={openCodePanel(false)}
        empty={{
          description:
            scopeKey === "all"
              ? t("mcp.empty.noPlaceAll")
              : multi
                ? t("mcp.empty.noPlaceMulti")
                : sourceKey === "global"
                  ? t("mcp.empty.noPlaceGlobal")
                  : t("mcp.empty.noneInProject"),
          hint: t("mcp.empty.noAgentsHint"),
          art: "noDirs",
          action: settingsKey,
        }}
      >
        {managePage}
      </LocationFrame>,
    );
  }

  /// 这一行在这一列写进去的那一处；这一行的位置里没有这一列（项目行在 Claude Desktop 列上）就没有格
  const targetAt = (row: McpPlacedRow, column: McpColumn) => column.targets.get(row.domainKey);
  /// 这一行在这一列的几处：写进去的那一处，加上同一格里另一处（Claude Code 在项目里的本地配置，#495）
  const placesAt = (row: McpPlacedRow, column: McpColumn): McpLocation[] =>
    [column.targets.get(row.domainKey), column.alt?.get(row.domainKey)].filter(
      (l): l is McpLocation => l !== undefined,
    );
  // 筛选框（⌘F）同时匹配名字、配置文件列里的位置名与完整路径；与 `来源` 叠加
  const visible = table.rows.filter(
    (row) =>
      fromFilter.keeps(fromOf(row)) &&
      matchesFilter(
        filterText,
        row.name,
        `${rowOriginName(row)}\n${displayPath(rowOriginPath(row))}`,
      ),
  );

  /// 格此刻画成什么：乐观更新的画成点下去之后的样子（写进 ●、删除空心），落定前不再可点。
  const viewAt = (row: McpPlacedRow, targetId: string) => {
    const view = cellViewOf(row, targetId, labelOf);
    if (view === null) return null;
    const dot = optimistic.get(cellKey(rowKeyOf(row), mcpColumnOf(targetId)));
    if (dot !== undefined) return { ...view, dot, clickable: false, reason: undefined };
    return view;
  };
  /// 这一格此刻的样子：写进去的那一处的格；同一格里另一处已有这一项时画那一处的 ●（本地配置与 .mcp.json 有一处有就是 ●）
  const viewIn = (row: McpPlacedRow, column: McpColumn) => {
    const views = placesAt(row, column).map((l) => viewAt(row, l.id));
    return views.find((v) => v?.dot === "linked") ?? views[0] ?? null;
  };
  /// 这一格里有这一项的几处（点 ● 一起删）
  const holdersAt = (row: McpPlacedRow, column: McpColumn) =>
    placesAt(row, column).filter((l) => viewAt(row, l.id)?.dot === "linked");

  // ---- 列：第三层是这个位置下能用的条数 ----
  // 第三层与 `名称 N` 同一范围：随当前筛选（DESIGN「计数口径」）
  const columns = table.columns.map((column) => {
    const n = visible.filter((row) => viewIn(row, column)?.dot === "linked").length;
    return {
      id: column.id,
      agentId: column.harnessId,
      name: column.name,
      badge: column.badge,
      group: column.group,
      count: n,
      tip: tn("mcp.column.added", n, { label: column.label }),
      note: mcpColumnNote(column),
    };
  });

  /// 这一空格上有几份不一样的同名定义可挑（能直接定下来源的记 1）
  const choiceCount = (row: McpPlacedRow, targetId: string) =>
    sourceForMissingTarget(row, targetId) === null ? pickChoices(row, targetId).length : 1;

  // ---- 行：这一页的全部行都成行（名称列按全部行量宽，#482 筛选时列不跳），表里只画筛得出的 ----
  const pageRows: MatrixRowView[] = table.rows.map((row) => {
    const key = rowKeyOf(row);
    const cells: Record<string, MatrixCellView | null> = {};
    // 这一行因服务自己的配置写不过去的那几格的原因（按列序、去重）：进抽屉 `不支持` 一行（#676）
    const unsupportedWhy = new Set<string>();
    const page = pageOf(row);
    for (const column of table.columns) {
      const target = targetAt(row, column) ?? column.alt?.get(row.domainKey);
      const view = target ? viewIn(row, column) : null;
      if (!target && table.places.size > 1) {
        // 多位置时这一行的位置没有这一列（用户级行在 LOCAL 列、项目行在 DESKTOP 列）：画 ⊘、悬停与按下说原因——
        // 与写不进去的格子同一个样子（2026-09-27 产品负责人：「悬停既然说了，就不用另一种样式了」）
        const blank = mcpBlankTip(table.places.get(row.domainKey) ?? "", column);
        cells[column.id] = {
          dot: "blocked",
          clickable: false,
          tip: blank.tip,
          tipDetail: blank.detail,
        };
        continue;
      }
      if (!target || view === null) {
        cells[column.id] = null;
        continue;
      }
      if (view.dot === "blocked" && !isAgentLimit(view.reasonKind) && view.reason) {
        unsupportedWhy.add(view.reason);
      }
      // 位置无效：原因 + 点一下在访达中显示那个配置文件
      const invalid = view.issue === "invalidLocation";
      // 项目里 Claude Code 那一格点了会写进 .mcp.json（#115）：第二行接「要在 Claude Code 里启用才生效」
      const writes = view.clickable && !invalid && view.dot !== "linked";
      // ⊘（写不过去）：第一行说人话，第二行写具体原因（spec #239 第 44 条）
      const blocked =
        view.dot === "blocked" && !view.clickable ? mcpBlockedTip(view, column.sentence) : null;
      cells[column.id] = {
        dot: view.dot,
        clickable: view.clickable || invalid,
        tip: invalid
          ? t("mcp.cell.invalidTip", { reason: view.reason ?? "" })
          : view.clickable
            ? view.dot === "linked"
              ? // 省略号只在会确认时写：删的是这个位置里最后一份
                `${t("mcp.batch.removeFrom", { target: column.sentence })}${othersHolding(page, [row.name], new Set(placesAt(row, column).map((l) => l.id))).length > 0 ? "" : "…"}`
              : choiceCount(row, target.id) > 1
                ? pickTip(row.name, choiceCount(row, target.id))
                : t("mcp.cell.clickToWrite")
            : (blocked?.tip ?? view.reason ?? ""),
        tipDetail: invalid
          ? undefined
          : blocked
            ? blocked.detail
            : joinReasons(
                withEnableNote(null, column.id, row.domainKey, writes),
                // WorkBuddy（#256）：有的说以后改过也要点「信任」、写在哪；点了写进的说写进以后要点
                view.clickable
                  ? trustCellNote(
                      trustAgentOf(target.harnessId, column.sentence),
                      view.dot === "linked",
                      displayPath(target.path),
                    )
                  : null,
              ),
        pending: pendingCells.has(cellKey(key, column.id)),
      };
    }
    // 提交状态（#495）：git 仓库项目的行才有——含像 API Key 的值的名称后挂钥匙（#577），点钥匙改；不含 API Key 的行
    // 没有入口（#591：提不提交无所谓，抽屉里不写）。用户级、不是仓库的项目没有
    const repo = isRepo(overview?.commit, row.domainKey);
    const commitRow = repo ? commitRowOf(overview?.commit, row.domainKey, row.name) : undefined;
    // 两处都有（R5）：同一个位置里 Claude Code 本地配置与 .mcp.json 都有这个服务——只有本地那份生效。git 仓库项目里
    // 这算随仓库提交、浮层里说（#495），不挂记号；不是仓库的项目照旧挂，不然看不出两份、点 ● 会两份一起删
    const claudeCol = table.columns.find((c) => c.alt?.has(row.domainKey));
    const selfAt = claudeCol?.alt?.get(row.domainKey);
    const teamAt = claudeCol?.targets.get(row.domainKey);
    const both =
      !repo &&
      selfAt !== undefined &&
      teamAt !== undefined &&
      holds(page, row.name, selfAt.id) &&
      holds(page, row.name, teamAt.id);
    /// 抽屉里 `只留…`：删掉另一处，不确认；不给撤销键（⌘Z 照旧）。结果说「只留」不说「删除」——
    /// 它还在，只是只留在一处（2026-09-30 产品负责人：「提示语感觉不对，其实是从 project 移动到了 local」）
    const keepOnly = (keep: McpLocation, drop: McpLocation) =>
      void deleteOriginal({
        items: [{ locationId: drop.id, name: row.name }],
        agent: { id: drop.harnessId, name: mcpAgentName(drop) },
        text: deleteMcpOriginalConfirm({ agent: "Claude Code", name: row.name, others: [] }),
        resultText: {
          tier: "routine",
          kind: "success",
          sentence: isClaudeLocal(keep) ? "mcp.claude.keepSelfDone" : "mcp.claude.keepTeamDone",
          names: [row.name],
          agents: [],
        },
        undoable: true,
        undoKey: false,
        anchor: (() => {
          const r = cellElement(key, mcpColumnOf(keep.id))?.getBoundingClientRect();
          return r ? { top: r.top, left: r.left, right: r.right, bottom: r.bottom } : undefined;
        })(),
      });
    const originId = mcpGroupOf(row);
    // 有这一项的几处（右键「在访达中显示配置文件 › 位置」「拷贝路径 › 位置」，#598）：与表格列同序，名字同确认框
    const holders = [...new Set(row.entries.map((entry) => entry.sourceId))].flatMap((id) => {
      const location = locationOf(id);
      return location
        ? [{ name: mcpOriginName(mcpPlaceNameOf(location.domain), location), path: location.path }]
        : [];
    });
    /// 两处之间定义不一样（扫描在两边的格上记的是 conflict）
    const conflicting = (a: string, b: string) =>
      row.entries.some(
        (entry) =>
          (entry.sourceId === a || entry.sourceId === b) &&
          entry.cells.some(
            (cell) =>
              (cell.targetId === a || cell.targetId === b) &&
              cell.targetId !== entry.sourceId &&
              cell.state === "conflict",
          ),
      );
    const canMove = movable(row);
    const openMove = (trigger: HTMLElement) => openScopeDialog(row, trigger);
    return {
      key,
      name: row.name,
      place: table.places.get(row.domainKey),
      // 生效范围格（R3）：悬停这一格时值后面跟 `修改`，按下出确认框（移过去整行）；哪儿都去不了时键禁用、说原因
      placeAction: canMove
        ? {
            label: t("mcp.scope.editKey"),
            tip: t("mcp.scope.editTip"),
            onOpen: openMove,
            blocked: () => scopeRowOff(row),
          }
        : undefined,
      // 配置文件（#482 起表里没有这一列）：位置名用来排先后（筛选另搜它与路径）；完整路径在抽屉「原件」一行与右键「在访达中显示 · 拷贝路径」里
      origin: { id: originId, label: rowOriginName(row) },
      cells,
      // 钥匙键（#577）：只给含像 API Key 的值的行，常显、排在记号之后、拉手之前（名称格「不放键」的例外）
      alwaysAction:
        commitRow && keyAt(commitRow) !== null ? (
          <McpCommitKey
            row={commitRow}
            onPick={(commit, key) => void setCommit(row, commit, key)}
          />
        ) : undefined,
      // 几份不一样不在行上标（#591，产品负责人 11-01：MCP 每一份本来就独立，不一样是常态），抽屉里平铺直叙。
      // 某列不支持也不在行上标（#676，产品负责人 12-08：「这个提示感觉没必要」）：那几格的 ⊘ 悬停已经说了原因，
      // `N 处不支持` 读不出是哪几处；原因进抽屉
      mark: both ? (
        <Tag tone="weak" tip={t("mcp.both.tip")}>
          {t("mcp.both.tag")}
        </Tag>
      ) : undefined,
      // 点服务名 / 记号 / 拉手拉开抽屉（#591，每一行都能拉开，与 skill 同宽、同一套字号层级）：是什么 ｜ 目录认得时
      // 发布方 · `主页 ↗`（#598 起不写来历、不带 `打开 ↗`）｜ 因服务自己的配置写不过去时 `不支持` + 原因，一条一行、
      // 不写处数（#676；原因同那几格 ⊘ 悬停的第二行，全应用那一句 `unportableText` 或按目标给的那句）；
      // 两处都有时下面一段话 + 并排两颗键。几份不一样不提示
      // （#598，产品负责人 11-02：每一份本来就独立，Sophia 判断不了哪份对）。表格一次只开一格
      detail: (
        <>
          <McpAboutLines
            name={row.name}
            locationId={originId}
            load={api.mcpEndpoint}
            reloadKey={overview}
            from={fromOf(row)}
            loadRow={api.marketMcpRow}
            onFrom={install ? (item) => repoFlow.current?.openMcp(item) : undefined}
          />
          {unsupportedWhy.size > 0 ? (
            <div className="mx-kv">
              {[...unsupportedWhy].map((why, i) => (
                <Fragment key={why}>
                  <span className="mx-kv__key">{i === 0 ? t("mcp.detail.unsupported") : null}</span>
                  <span className="mx-kv__value mx-kv__value--text">{why}</span>
                </Fragment>
              ))}
            </div>
          ) : null}
          {both && selfAt && teamAt ? (
            <McpBothSection
              same={!conflicting(selfAt.id, teamAt.id)}
              onKeepSelf={() => keepOnly(selfAt, teamAt)}
              onKeepTeam={() => keepOnly(teamAt, selfAt)}
            />
          ) : null}
        </>
      ),
      // 右键菜单：修改生效范围（＝生效范围格的 `修改`，键盘也够得着）、在访达中显示配置文件、拷贝路径。
      // 几处各有一份时后两项是子菜单、一处一项（#598）；只有一处时摊平成一项。这两项界面上的另一处入口只剩
      // 「配置文件」页（按文件找），从这一行找到它在哪个文件只有右键——D18 的有意例外（DESIGN「右键菜单」）
      menu: () => [
        ...(canMove
          ? [
              {
                label: t("mcp.scope.menuEdit"),
                // 哪儿都去不了：灰着（原因在生效范围格那颗禁用的 `修改` 上）
                disabled: scopeRowOff(row) !== undefined,
                run: () => {
                  const cell = document
                    .querySelector(`[data-row="${CSS.escape(key)}"]`)
                    ?.querySelector<HTMLElement>(".mx-row__place");
                  if (cell) openMove(cell);
                },
              },
            ]
          : []),
        {
          label: t("mcp.menu.revealConfig"),
          items: holders.map((h) => ({ label: h.name, run: () => void reveal(h.path) })),
        },
        {
          label: t("mcp.menu.copyPath"),
          items: holders.map((h) => ({ label: h.name, run: () => copyPath(h.path) })),
        },
      ],
      selectDisabledReason: blockedOf(pageOf(row), row),
    };
  });
  const shownKeys = new Set(visible.map(rowKeyOf));
  const rows = pageRows.filter((row) => shownKeys.has(row.key));

  // ---- 选择态 ----
  const chosen = visible.filter((row) => selected.has(rowKeyOf(row)));
  // 各行按自己位置里这一列的配置位置算（`全部` 下选中的行可以分属几个位置）
  const missingAt = (column: McpColumn): McpSelection[] =>
    chosen.flatMap((row) => {
      const targetId = targetAt(row, column)?.id;
      if (targetId === undefined) return [];
      const view = viewIn(row, column);
      const source = sourceForMissingTarget(row, targetId);
      // ● 可点是删除，不是写进：不算缺的
      return view?.clickable === true && view.dot !== "linked" && source !== null
        ? [{ sourceId: source.sourceId, name: row.name, targetId }]
        : [];
    });
  /// 选中的行里这一列上能删的定义（正在落定的不算）
  const deletableAt = (column: McpColumn): McpRemoveItem[] =>
    chosen.flatMap((row) =>
      holdersAt(row, column)
        .filter((l) => viewAt(row, l.id)?.clickable === true)
        .map((l) => ({ locationId: l.id, name: row.name })),
    );
  // 选择态：工具行里每个位置一项「● / ○ 名字」（DESIGN「MCP 格子只有两种」选择行）：
  // 点 ○ 写进缺的，点 ●（选中的都有了）确认一次、从那个 agent 删掉。写不过去、删不了的格不计入
  const columnChecks: Record<string, ColumnCheck> = {};
  const enabledPresses: {
    add: McpSelection[];
    remove: McpRemoveItem[];
    checked: boolean;
    /// 产品名（「所有 agent」键的读屏名与提示框）
    agent: string;
  }[] = [];
  for (const target of table.columns) {
    const cells = missingAt(target);
    const deletable = deletableAt(target);
    const present = chosen
      .filter((row) => viewIn(row, target)?.dot === "linked")
      .map((r) => r.name);
    // 还没有、又写不过去的；已经有了、却删不了的（正在落定的）
    const cant = chosen
      .filter((row) => {
        const v = viewIn(row, target);
        return (
          v !== null &&
          v.dot !== "linked" &&
          !cells.some((c) => c.name === row.name && targetAt(row, target)?.id === c.targetId)
        );
      })
      .map((r) => r.name);
    const stuck = present.filter((name) => !deletable.some((d) => d.name === name));
    const checked = cells.length === 0 && present.length > 0;
    const notes = [
      checked
        ? { names: stuck, why: t("mcp.batch.cantRemove", { target: target.label }) }
        : { names: cant, why: t("mcp.batch.cantWrite", { target: target.label }) },
    ];
    const disabledReason =
      (checked ? deletable.length : cells.length) > 0
        ? undefined
        : checked
          ? t("mcp.batch.disabledRemove", { target: target.label })
          : t("mcp.batch.disabledWrite", { target: target.label });
    if (disabledReason === undefined)
      enabledPresses.push({
        add: cells,
        remove: deletable,
        checked,
        agent: target.sentence,
      });
    columnChecks[target.id] = {
      checked,
      label: checked
        ? t("mcp.batch.checkedRemove", { target: target.label })
        : t("mcp.batch.checkedWrite", { target: target.label }),
      tip: checked
        ? affectedTip(
            t("mcp.batch.removeFrom", { target: target.label }),
            deletable.map((d) => d.name),
            notes,
          )
        : affectedTip(
            t("mcp.batch.writeTo", { target: target.label }),
            cells.map((c) => c.name),
            notes,
          ),
      disabledReason,
      onToggle: () =>
        void (checked
          ? askDeleteBatch(table, deletable, target.id)
          : // 选中的里这一列原本就有能删的时，再按会连原有的一起删掉：只有撤销是准确的退路
            write(cells, target.id, deletable.length === 0)),
    };
  }
  // 「所有位置」：每个能改的位置都全有才打勾；点空框全部写进，点打勾确认一次、全部删掉
  const allChecked = enabledPresses.length > 0 && enabledPresses.every((p) => p.checked);
  const allAdd = enabledPresses.flatMap((p) => p.add);
  const allRemove = enabledPresses.flatMap((p) => p.remove);
  const uniqNames = (cells: { name: string }[]) => [...new Set(cells.map((c) => c.name))];
  // 读屏名与提示框只写这一下真会改到的 agent、写全各家产品（`加到 Claude Code、Claude Desktop、Codex`）；
  // 没有能改的时写全部列。键上只写 `全部加上` / `全部删除`（#622），看不出是哪几家，靠它们补上
  const pressAgents =
    enabledPresses.length > 0
      ? enabledPresses.map((p) => p.agent)
      : table.columns.map((c) => c.sentence);
  const agentNames = listText([...new Set(pressAgents)]);
  const allAgents: ColumnCheck = {
    checked: allChecked,
    label: allChecked
      ? t("mcp.batch.removeFrom", { target: agentNames })
      : t("mcp.batch.writeTo", { target: agentNames }),
    keyFace: allChecked ? t("mcp.batch.faceAllDelete") : t("mcp.batch.faceAllAdd"),
    tip: allChecked
      ? affectedTip(
          t("mcp.batch.removeFrom", { target: agentNames }),
          uniqNames(allRemove),
          [],
          allRemove.length,
        )
      : affectedTip(
          t("mcp.batch.writeTo", { target: agentNames }),
          uniqNames(allAdd),
          [],
          allAdd.length,
        ),
    disabledReason: enabledPresses.length === 0 ? t("mcp.batch.disabledAll") : undefined,
    onToggle: () =>
      void (allChecked
        ? askDeleteBatch(table, allRemove, "all")
        : write(allAdd, "all", allRemove.length === 0)),
  };

  // 空态（DESIGN「位置页 › 空态」）：只说现状
  const query = filterText.trim();
  const empty =
    query !== "" ? (
      <TableEmpty
        text={t("mcp.empty.noMatch", { query })}
        action={{ label: t("mcp.empty.clearFilter"), onClick: () => setFilterText("") }}
      />
    ) : (
      // 还没有 MCP：说结果、说哪些会出现在这里，给一颗 `前往发现`（spec #239 第 4、6 条）
      <TableEmpty
        text={
          scopeKey === "all"
            ? t("mcp.empty.noneAll")
            : multi
              ? t("mcp.empty.noneMulti")
              : pages[0].key === "global"
                ? t("mcp.empty.noneInPlace", { place: pages[0].label })
                : t("mcp.empty.noneInProject")
        }
        hint={t("mcp.empty.noneHint")}
        action={onDiscover ? { label: t("mcp.empty.goDiscover"), onClick: onDiscover } : undefined}
        art="emptyFolder"
        bare
      />
    );

  // 修改生效范围的确认框开着时那一行（重扫后那一行没了就不画）
  const scopeDialogRow =
    scopeDialog === null ? undefined : table.rows.find((r) => rowKeyOf(r) === scopeDialog.rowKey);
  const scopeDialogFrom = scopeDialogRow === undefined ? undefined : pageOf(scopeDialogRow);

  // 带撤销的提示小窗读 UndoBusy（按下的 `撤销` 原位忙碌）
  const content = (
    <section className="mx-page mcp-tab">
      <Matrix
        columns={columns}
        placeLabel={table.places.size > 0 ? t("mcp.table.place") : undefined}
        // 生效范围列按所有生效范围里最长的名字定宽（#494），切范围时不跳
        placeNames={[...mcpPlaces(domains).values()]}
        bar={bar}
        hint={openCodePanel(true)}
        // 一个 MCP 都没有（不带筛选）时不画表头，同 Skills（#612）
        bareEmpty={query === ""}
        rows={rows}
        pageRows={pageRows}
        nameLabel={t("mcp.table.name")}
        nameTip={t("mcp.table.nameTip")}
        nameCount={rows.length}
        dotWords="mcp"
        filterText={filterText}
        onFilterText={setFilterText}
        headActions={sourceKeys}
        reveal={landRow}
        onRevealed={() => setLandRow(null)}
        selected={selected}
        onSelectionChange={(next) => {
          setSelected(next);
          if (next.size === 0) setKeyToast(null);
        }}
        allAgents={allAgents}
        columnChecks={columnChecks}
        onUndo={() => undoRef.current?.()}
        canUndo={canUndo}
        onCell={onCell}
        shortcuts={
          !manageOpen &&
          !pasteOpen &&
          !repoOpen &&
          pane === null &&
          deletePane === null &&
          pick === null &&
          scopeDialog === null
        }
        empty={empty}
        flash={flash}
        cellNotice={cellNotice}
        onDismissCellNotice={dismissNotice}
        keyToast={keyToast}
        cellToast={cellToast}
        rowToast={rowToast}
        keyBusy={keyBusy && { keyId: keyBusy.keyId, label: keyBusy.label() }}
      />
      {globalToast ? <CornerToast>{globalToast}</CornerToast> : null}
      {trustToast ? (
        <McpTrustToast
          key={trustToast.at}
          notice={trustToast}
          onDismiss={dismissTrust}
          onError={onError}
        />
      ) : null}

      {/* 批量与跨域的那一道确认，锚在触发它的键 / 格下面。跳过的项目留在这里——它是做决定所需的信息 */}
      {pane !== null && (
        <Confirm
          title={tn("mcp.confirm.title", new Set(pane.preview.actions.map((a) => a.targetId)).size)}
          safetyNote={pane.crossDomain ? t("mcp.confirm.crossNote") : t("mcp.confirm.backupNote")}
          confirmLabel={t("mcp.confirm.write")}
          onConfirm={() => void apply(pane.preview, pane.crossDomain, pane.keyId, pane.reversible)}
          onCancel={() => setPane(null)}
        >
          <ul className="mcp-confirm-list">
            {pane.preview.actions.slice(0, 12).map((action) => (
              <li key={`${action.sourceId}|${action.targetId}|${action.name}`}>
                {action.name} → {copyNameOf(action.targetId)}
              </li>
            ))}
            {pane.preview.actions.length > 12 && (
              <li className="mcp-confirm-more">
                {tn("mcp.confirm.more", pane.preview.actions.length - 12)}
              </li>
            )}
          </ul>
          {pane.preview.issues.map((issue, i) => (
            <div key={`${issue.locationId}|${issue.name ?? ""}|${i}`} className="mcp-confirm-note">
              {t("mcp.confirm.skipped", {
                name: issue.name ?? copyNameOf(issue.locationId),
                message: issue.message,
              })}
            </div>
          ))}
        </Confirm>
      )}

      {deletePane !== null && (
        <Confirm
          title={deletePane.text.title}
          confirmLabel={t("mcp.confirm.delete")}
          onConfirm={() => void deleteOriginal(deletePane)}
          onCancel={() => setDeletePane(null)}
        >
          <div className="mx-keeppaths__body">{deletePane.text.body}</div>
        </Confirm>
      )}

      {scopeDialogRow !== undefined && scopeDialogFrom !== undefined ? (
        <McpScopeDialog
          name={scopeDialogRow.name}
          places={places}
          fromKey={scopeDialogFrom.key}
          fromName={mcpPlaceNameOf(scopeDialogFrom.key)}
          rowView={(key) => {
            const off = targetBlocked(scopeDialogRow, key);
            return off === null ? {} : { disabledReason: off.why, note: off.note };
          }}
          view={(target) => scopeView(scopeDialogRow, target)}
          keyHints={(target) => {
            const { plan } = scopePlan(scopeDialogRow, target);
            return plan.selections.length > 0
              ? api.checkMcpKeyHints(plan.selections)
              : Promise.resolve([]);
          }}
          onConfirm={(target, gitignore) => changeScope(target, gitignore)}
          onCancel={() => setScopeDialog(null)}
        />
      ) : null}

      {pick !== null && (
        <McpPickLayer pick={pick} labelOf={copyNameOf} onPick={choose} onClose={closePick} />
      )}

      {managePage}
    </section>
  );
  return withPaste(<UndoBusy.Provider value={undoBusy}>{content}</UndoBusy.Provider>);
}
