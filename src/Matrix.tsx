/// 位置页的表格（DESIGN「位置页：skills ｜ mcp」「表格（组件）」「选择行」「列头的悬停」
/// 「格子悬停光晕」「提示框」「键盘」「右键菜单」，画板 V4Layouts skills / skills-select / sources / mcp）。
///
/// Skills 与 MCP **共用这一张表**：两边只是内容不同——行是 skill 或 MCP 服务，列是 agent，
/// 格是同一套状态点（以后 `sessions` 页签也沿用它，所以这里不认任何 skill / MCP 专有字段）。
/// 本组件只管形制与交互：页面头右端的筛选框与管来源的两颗键、bar 插槽（调用方放什么就是什么，
/// 例如项目筛选片，见 R4）、通道条表头、
/// 行带、提示框、行详情抽屉、键盘与菜单命令、右键菜单、表格里的选择行、浮起提示小窗的锚点、
/// 新手提示条的两个插槽（bar 插槽下、空态上）。位置页上没有来源行：管来源进二级页「来源管理页」。
/// 不碰 api、不认后端状态：调用方把一切折算成「记号 + 能不能点 + 一句话」交进来，点了什么再原样交回去。
///
/// 版式（Matrix.css）：
/// - 面板最窄 776，随窗口变宽到 1200；名称列、生效范围列、存放位置列（只 Skills，#503）按内容定宽，余量先给名称列（至多
///   内容宽 + 80）、再均分给 agent 列（44 起、每列至多 64），再有余留在表格右边（#482、#494 列宽 ③ 收紧版，`matrixLayout`）。
///   agent 列头每列画自己的品牌标志 + 计数，同品牌几列在标志右下角挂一枚 11px 角标区分（#494 列头 B′，`ColumnBadgeIcon`），
///   各列等宽。MCP `全部` 8 列在最小窗口的面板 834 下名称列仍不小于 200
/// - 表头底 1px `hairline` 结构线；行与行 1px `row-line`；行高 34
/// - 悬停只出行带，不出列带（D23）
/// - 格子提示框：一行动词，格子正上方 6，停留 700ms；格间移动每格重新计时，所以不追着鼠标
import {
  Fragment,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  RefObject,
} from "react";
import type { Dot } from "./cellState";
import { compareBy, DOT_RANK, toggleSort, type SortState } from "./sort.ts";
import {
  addFlash,
  dropExpired,
  dropKeys,
  FLASH_SWEEP_MS,
  type CellFlash,
  type FlashEntry,
} from "./cellFlash.ts";
import {
  AddButton,
  AgentIcon,
  BusySlot,
  Button,
  Checkbox,
  Coach,
  ColumnBadgeIcon,
  DOT_LABEL,
  Drawer,
  DrawerHandle,
  FloatingToast,
  hasAgentIcon,
  IconFolderCog,
  IconSortArrow,
  Mono,
  motionMs,
  PageHeadActions,
  PINNED_TIP_MS,
  Spinner,
  StateDot,
  StateDotButton,
  TextField,
  TIP_DELAY_MS,
  Toast,
  Tooltip,
  useBusyShown,
  type ColumnBadge,
} from "./ui/index.ts";
import { useMenuFlag, usePageCommand } from "./shell/menuBus.ts";
import { canPopup, contextMenuHandler, type ContextMenuItem } from "./contextMenu.ts";
import { displayPath } from "./pathText.ts";
import { t, tn, type MessageKey } from "./i18n.ts";
import { sourceNoun } from "./terms.ts";
import { keyboardModality } from "./inputModality.ts";
import { fitColumns } from "./columnFit.ts";
import "./Matrix.css";

/// 版式常量，与 Matrix.css 同值
const CHECK_W = 34;
/// 名称列按内容定宽（#482）：取这一页全部行（不随筛选）里「名字 + 记号 + 常显键 + 拉手」最宽的那个，夹在 200 与 360
/// 之间；还没量到（测试里没有 DOM、第一次渲染）按 246。有余量时再加宽，至多加 80（#494 列宽 ③）
const NAME_W = 246;
const NAME_MIN = 200;
const NAME_MAX = 360;
const NAME_PLUS = 80;
/// 名称后的「生效范围」列（spec 2026-09-26-object-first-navigation R6）：按这一页所有生效范围里最长的位置名与列名定宽
/// （#494，下限＝列名宽，不随当前选中的范围变），至多 144、还没量到按 144；超出的截断，全名在提示框里。放不下时先收它
/// （到 72 为止、先保住名称列 246）
const PLACE_W = 144;
const PLACE_W_MIN = 72;
/// 生效范围后的「存放位置」列（只 Skills 有，#503）：按这一页全部行的存放位置名定宽（`locationWidths`，下限＝列名宽），
/// 名字后先给悬停出的 `打开 ↗` 留出宽（#576），至多 144、还没量到按 144；不吃余量。放不下时它最先收：截 tail、再截
/// 区分片段，应用名不截（#576），最窄到同名的 `WeiboAP · 1…`（量不到时 72）
const LOCATION_W = 144;
const LOCATION_W_MIN = 72;
/// 存放位置收到比短形宽（每行至少写全 `来源名 · keep`、不重名的写全，`locationWidths` 的 `short`）窄、只差这么几 px
/// 时，从名称列让出（名称仍 ≥ 200），`WeiboAP · 1776`、`Claude Code` 不被截成 `W… · 1776`、`Claude …`。
/// 32 覆盖最窄窗口 8 列、名称已截时的情形（短形宽 − 存放位置下限 ≈ 31）；再多就是真放不下，照收列顺序截
const LOCATION_BORROW = 32;
/// agent 列（#468、#482、#494，DESIGN「表格 › agent 列头」）：每列画自己的 16px 品牌标志 + 计数，同一品牌占几列时标志右下角
/// 挂角标（不占宽）。各列等宽：44 起，名称列加够之后的余量均分进来，每列至多 64；取整的零头与超出上限的都留在右边
const COL_W = 44;
const COL_W_MAX = 64;
/// 抽屉要并排几份值（差异表：MCP 的字段差异、skill 同名几份）时右沿只让出这么多
const WIDE_DETAIL_END = 24;
/// 悬停的是生效范围格（行内悬停键 `修改` 只在悬停这一格时出）
const PLACE_COL = "\u0000place";
/// 悬停的是存放位置格（行内悬停键 `打开 ↗` 只在悬停这一格时出，#576）
const LOCATION_COL = "\u0000location";
/// 按存放位置排序的键（不会与 agent 列 id 撞）
const LOCATION_SORT = "\u0000location";
/// 最窄面板（DESIGN「位置页 › 面板宽度」）：页面头右端的筛选框与 `+ 来源`、bar 插槽同一条右沿，切页签不跳；
/// 表格按内容定宽、不超过面板（#482）。Matrix.css 里页面头的 `max-width` 与它同值。
/// 776 是最窄窗口里放得下的宽（原来的 复选 34 + 名称 246 + 来源 144 + 4 × 88），与 agent 列多宽无关
export const PANEL_W = 776;
/// 面板随窗口变宽的上限（2026-09-30 产品负责人：「左右拉动界面宽度，没有等比例变化，导致大片空白」；
/// tokens.css `--panel-w` 同值）：再宽就留白——行太宽时行与列头隔得太远、难对
export const PANEL_MAX = 1200;

/// 面板此刻的宽：可用宽度夹在 776（最窄窗口里本来就放得下）与上限之间；还没量到（0）按最窄
export function panelWidth(available: number): number {
  return Math.min(PANEL_MAX, Math.max(PANEL_W, Math.floor(available)));
}

/// 一张表的 agent 列怎么排：各列格宽、合计（抽屉右沿让出的就是它）
export interface AgentColumnsLayout {
  widths: number[];
  total: number;
}

/// 一张表在这么宽的面板里各列多宽（#482 按内容定宽，#494 列宽 ③ 收紧版，#503 加回存放位置列；分法在 `fitColumns`）：
/// 名称列取内容宽（`nameContent`，夹在 200–360；量不到时 246），生效范围取内容宽（`placeContent`，至多 144，量不到时 144），
/// 存放位置（只 Skills 有，`hasLocation`）取内容宽（`locationContent`，至多 144，量不到时 144），名称 + 生效范围 + 存放位置
/// 还要放得下选择行左段（`selectW`，量不到时 0），agent 列各 44。**有余量**：先给名称列，至多到内容宽 + 80；剩下的均分给
/// agent 列，每列至多 64；再有余（含取整零头）留在表格右边；生效范围、存放位置不吃余量。**放不下**：
/// - Skills（有存放位置）：先保名称到内容宽，① 收存放位置（到 `locationMin`：同名的 `WeiboAP · 1…`，应用名不缩）→ ② 收生效范围
///   到 72 → ③ 最后截名称（不低于 200）。存放位置比短形宽（`locationShort`：每行至少写全 `来源名 · keep`）窄、只差不到
///   `LOCATION_BORROW` 时，从名称列让出补到短形宽（名称仍 ≥ 200）
/// - MCP（没有存放位置）：先把生效范围收到 72（先保住名称列 246，内容更窄时保住内容宽），最后截名称（不低于 200）
///
/// `total` 是表格的宽，不超过面板（各列收到下限仍放不下时才超出）
export function matrixLayout(
  columnCount: number,
  options: {
    hasPlace: boolean;
    width: number;
    nameContent?: number;
    placeContent?: number;
    selectW?: number;
    hasLocation?: boolean;
    locationContent?: number;
    locationMin?: number;
    locationShort?: number;
  },
): {
  agents: AgentColumnsLayout;
  place: number | null;
  location: number | null;
  name: number;
  total: number;
} {
  const {
    hasPlace,
    width,
    nameContent = 0,
    placeContent = 0,
    selectW = 0,
    hasLocation = false,
    locationContent = 0,
    locationMin = 0,
    locationShort = 0,
  } = options;
  const want =
    nameContent > 0 ? Math.min(NAME_MAX, Math.max(NAME_MIN, Math.ceil(nameContent))) : NAME_W;
  const placeWant = placeContent > 0 ? Math.min(PLACE_W, Math.ceil(placeContent)) : PLACE_W;
  const locationWant =
    locationContent > 0 ? Math.min(LOCATION_W, Math.ceil(locationContent)) : LOCATION_W;
  const locationFloor = Math.min(
    locationWant,
    locationMin > 0 ? Math.ceil(locationMin) : LOCATION_W_MIN,
  );
  const fit = fitColumns({
    width,
    fixed: CHECK_W,
    columns: [
      { id: "name", want, max: want + NAME_PLUS },
      ...(hasPlace ? [{ id: "place", want: placeWant }] : []),
      ...(hasLocation ? [{ id: "location", want: locationWant }] : []),
      { id: "agents", count: columnCount, want: COL_W, max: COL_W_MAX },
    ],
    shrink: hasLocation
      ? [
          { id: "location", to: locationFloor },
          { id: "place", to: PLACE_W_MIN },
          { id: "name", to: NAME_MIN },
        ]
      : [
          { id: "name", to: Math.min(want, NAME_W) },
          { id: "place", to: PLACE_W_MIN },
          { id: "name", to: NAME_MIN },
        ],
    grow: ["name", "agents"],
    borrow: hasLocation
      ? {
          to: "location",
          from: "name",
          within: LOCATION_BORROW,
          floor: NAME_MIN,
          target: locationShort > 0 ? Math.ceil(locationShort) : undefined,
        }
      : undefined,
    // 选择行左段横跨名称 + 生效范围 + 存放位置：放不下时名称列加宽
    span: { ids: ["name", "place", "location"], atLeast: selectW, widen: "name" },
  });
  const col = fit.widths.agents;
  const widths = Array.from({ length: columnCount }, () => col);
  return {
    agents: { widths, total: col * columnCount },
    place: hasPlace ? fit.widths.place : null,
    location: hasLocation ? fit.widths.location : null,
    name: fit.widths.name,
    total: fit.total,
  };
}

/// 名称格内容的文字（量宽的依赖用）：名字、记号里的字；元素只取子节点，不取提示框之类的属性
export function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return "";
}

/// 一段界面字的字宽：画布量；量不了（测试里没有 DOM）按每字 8 估。`kind`：列头 label 档（13 / 500）、生效范围格的
/// caption 档（14 / 400）或键上的字（14 / `weight-button`）。字体还没到时按回退字体量，到了 `Matrix` 重排一次（`useFontsReady`）
let measureCanvas: HTMLCanvasElement | null = null;
export function measureLabel(text: string, kind: "label" | "caption" | "button" = "label"): number {
  if (typeof document === "undefined") return text.length * 8;
  measureCanvas ??= document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return text.length * 8;
  const style = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const weight =
    kind === "label"
      ? v("--weight-label", "500")
      : kind === "button"
        ? v("--weight-button", "500")
        : "400";
  const size = kind === "label" ? v("--size-label", "13px") : v("--size-caption", "14px");
  ctx.font = `${weight} ${size} ${v("--font-ui", "sans-serif")}`;
  // 界面数字一律等宽（tokens.css 根上 tabular-nums），画布量不了这一项：数字都按最宽的 0 量（#503：`WeiboAP · 1776`
  // 按比例数字量窄了约 4，格子里来源名被挤出省略号）。多留 2：画布与排版取整不同
  return Math.ceil(ctx.measureText(text.replace(/[0-9]/g, "0")).width) + 2;
}

/// 生效范围列的内容宽（#494）：列名（`生效范围` + 排序箭头 10 与间距 5，箭头只在按它排时画，留着位置列不跳）与这一页
/// 每个位置名（caption 档 + 格子右内边距 8）里最宽的。格子有行内悬停键（`key`：MCP 的 `修改`）时，每个位置名后再加
/// 间距 8 + 键宽（紧凑默认键：字 + 左右各 10），悬停出键时位置名不被挤掉（拍板 a）。上限在 `matrixLayout`（144）
export function placeContentWidth(
  label: string,
  places: ReadonlyArray<string>,
  measure: (text: string, kind?: "label" | "caption" | "button") => number = measureLabel,
  key?: string,
): number {
  const head = measure(label, "label") + 5 + 10;
  const keyW = key === undefined ? 0 : 8 + measure(key, "button") + 2 * 10;
  return Math.max(head, ...[...new Set(places)].map((p) => measure(p, "caption") + 8 + keyW));
}

/// 存放位置列要放得下的一个名字（#503）：写全的名字；同名的另给三段（#484，`OriginLabel` 的 `parts`）
export interface LocationName {
  label: string;
  parts?: { name: string; keep: string; tail: string };
}

/// 存放位置名的全写：同名的 `来源名 · keep tail`，不同名的就是名字
export const locationText = (n: LocationName): string =>
  n.parts ? `${n.parts.name} · ${n.parts.keep}${n.parts.tail}` : n.label;

/// 存放位置列的三个宽（#503）：`content` 是列名与这一页每个存放位置名（全写，caption 档 + 右内边距 8）里最宽的
/// （同生效范围列 `placeContentWidth`，上限 144 在 `matrixLayout`）；`short` 是短形宽——每行至少写全 `来源名 · keep`
/// （tail 可截）、不重名的写全，差几 px 够不着它时从名称列让出；`min` 是收它时的下限——列名宽与同名的最窄写法
/// `WeiboAP · 1…`（应用名写全、区分片段只留第一个字，#576）里较宽的。`key`：格子悬停出的行内键（`打开 ↗`，#576），
/// 内容宽与短形宽的每个名字后再让出 间距 8 + 键宽（浅键：字 + 左右各 8 + 间 3 + ↗ 10），悬停出键时名字不被挤掉
export function locationWidths(
  label: string,
  names: ReadonlyArray<LocationName>,
  measure: (text: string, kind?: "label" | "caption" | "button") => number = measureLabel,
  key?: string,
): { content: number; short: number; min: number } {
  const head = measure(label, "label") + 5 + 10;
  const keyW = key === undefined ? 0 : 8 + measure(key, "caption") + 2 * 8 + 3 + 10;
  const widest = (texts: string[]) =>
    Math.max(head, ...[...new Set(texts)].map((p) => measure(p, "caption") + 8 + keyW));
  const content = widest(names.map(locationText));
  const short = widest(names.map((n) => (n.parts ? `${n.parts.name} · ${n.parts.keep}` : n.label)));
  const narrowest = names.flatMap((n) =>
    n.parts
      ? [measure(`${n.parts.name} · ${Array.from(n.parts.keep)[0] ?? ""}…`, "caption") + 8]
      : [],
  );
  return { content, short, min: Math.max(head, ...narrowest) };
}

/// 存放位置格里同名三段的 tail 还要不要画（#503）：列宽减去右内边距 8、`来源名 · keep` 之后剩的，放不下一个数字加 `…`
/// 时整段不画——否则 tail 只分到几 px，省略号画不出来，只把一个字切成半个（`WeiboAP · 17768`）。`width` 是这一列的宽
export function fitTail(
  parts: { name: string; keep: string; tail: string },
  width: number,
  measure: (text: string, kind?: "label" | "caption" | "button") => number = measureLabel,
): { name: string; keep: string; tail: string } {
  if (parts.tail === "") return parts;
  const left = width - 8 - measure(`${parts.name} · ${parts.keep}`, "caption");
  return left < measure("0…", "caption") ? { ...parts, tail: "" } : parts;
}

/// 没有标志、落到首字母方块的 agent：一张表里首字母相同的写两个字母（`Cl` `Co`），列头、选择行同一套
export function agentInitials(
  agents: ReadonlyArray<{ agentId: string; name: string }>,
  hasIcon: (id: string) => boolean,
): Map<string, string> {
  const plain = agents.filter((a) => !hasIcon(a.agentId));
  const first = (name: string) => name.trim().charAt(0).toUpperCase();
  const out = new Map<string, string>();
  for (const a of plain) {
    const clash = plain.some((o) => o.agentId !== a.agentId && first(o.name) === first(a.name));
    if (clash) out.set(a.agentId, first(a.name) + a.name.trim().charAt(1).toLowerCase());
  }
  return out;
}

/// 点了做不了的格子后，说明停留的时长：与禁用控件按下钉出的提示框同一个（ui/Tooltip）
export { PINNED_TIP_MS };

/// 按下一格（点击或空格）做什么：能改的交给调用方改数据；做不了的只当即说明，不碰数据
export const cellPress = (view: Pick<MatrixCellView, "clickable">): "act" | "explain" =>
  view.clickable ? "act" : "explain";

/// 一格的键：行键 + 列 id。闪烁、就地提示都按它认格
const CELL_SEP = String.fromCharCode(31);
export const cellKey = (rowKey: string, columnId: string) => rowKey + CELL_SEP + columnId;

/// 单格失败的提示条。`failure` 给了就画整句（`context7 写进 [Codex] 失败 · 没有写入权限，没动`，副行文件路径；
/// spec 2026-10-04-local-diagnostics R12，画板 AuPbAQHePv3L1U3g1PAtH8），不给就把 `text` 当整句。提示条里不放详情
export interface CellNotice {
  rowKey: string;
  columnId: string;
  text: string;
  failure?: {
    sentence: MessageKey;
    names: string[];
    agents: { id: string; name: string }[];
    reason?: string;
    /// 副行：等宽读数（写的是哪个文件，主目录写 `~`）
    stats?: string;
  };
}

export interface MatrixColumn {
  id: string;
  /// harness id，决定图标
  agentId: string;
  /// agent 名原样（`Claude Code`，不大写）：列头不写它（#468），用于首字母方块与读屏；提示框与读屏名在 `tip`
  name: string;
  /// 列头标志右下角的角标（#494 列头 B′，取代标志下的小字）：同一品牌的几列靠它区分（Code 终端、Desktop 显示器、
  /// Trae 国际版 地球）；不给就只有标志（单列品牌、Trae CN）。不占宽
  badge?: ColumnBadge;
  /// 同一品牌的几列（MCP 按品牌：`Claude` 下分 `Code` / `Desktop`，#251）：相邻几列同一个 `group.id`；每列照样画
  /// 自己的标志，同一标志重复 + 角标就看得出是一组（不画组头与横线，不留品牌间空）
  group?: { id: string; agentId: string; name: string };
  /// 列头第三层：这个 agent 下已加上的格数（只写分子）
  count: number;
  /// 列头提示框：`Claude Code · 41 个已加上`
  tip: string;
  /// 列头提示框另起的一行补充说明（MCP 项目位置下 Copilot 列头的 `Copilot 也会读这个项目的 .mcp.json…`）；
  /// `\n` 再分行（skill 页合成列：`Trae、Trae CN 都读这里`）
  note?: string;
  /// 列头提示框末尾：这个 agent 读哪些文件夹（skill 页，#487）——一行小标（`读这些文件夹里的 skill：`）+ 几段，每段可选
  /// 一行段名（`用户级：`、`项目里：`，#667 `全部` 下按相对路径合并）+ 每个文件夹一行等宽路径，都用墨面上的次字
  reads?: { label: string; sections: { title?: string; paths: string[] }[] };
  /// 这一列的目录还不存在：图标外一圈虚线（加上第一个时会自动创建）；计数照写（#612）
  missing?: boolean;
}

/// 单格提示条由引导气泡兼任的那一次（#488）：见 `MatrixProps.cellToast`
export interface CellCoach {
  dismiss: () => void;
  placed: () => void;
  missed: () => void;
}

const noop = () => {};

export interface MatrixCellView {
  dot: Dot;
  /// 点下去会做事（开关、写进、重新链接）；false 时点击无动作，只由提示框说原因
  clickable: boolean;
  /// 提示框一行：可点时是「动词」（`加到 Claude Code`），不可点时是原因
  tip: string;
  /// 提示框第二行（墨面上的次字）：只在动词说不清落到哪时给（MCP 项目行里 Claude Code 那一格写进 .mcp.json 后要启用）
  tipDetail?: string;
  /// 提示框第二行是一条路径（skill 页的原件格与软链接格：原件在哪、软链接指向哪，#487）：`node` 里路径用等宽，
  /// `text` 是同一句的纯文字（读屏名用）。与 `tipDetail` 二选一
  tipPath?: { node: ReactNode; text: string };
  /// 单格写入进行中：画成灰色的将来状态（批量不用它，格子同时变）
  pending?: boolean;
  /// 多位置的表里「这一行的位置没有这一列」（spec 2026-09-26-object-first-navigation AC16）：空着、不画记号，
  /// 悬停 / 键盘焦点照样出提示框说原因，点一下只说明
  blank?: boolean;
}

export interface MatrixRowView {
  key: string;
  name: string;
  /// 「位置」格：这一行所在的位置（`用户级` 或项目名）；表格给了 `placeLabel` 时才画
  place?: string;
  /// 生效范围格的动作（MCP 修改生效范围，spec 2026-09-30-mcp-config-scope R3）：悬停这一格（或键盘焦点在这一行）时，
  /// 值后面跟一颗默认键紧凑（`label`，提示框 `tip`），按下交给调用方（出确认框）——行内悬停键（DESIGN「行内悬停键」）。
  /// 格子本身不画底色与 ˅：「值 + ˅」是下拉框，像筛选（2026-09-30 产品负责人）。
  /// `blocked`：这一行哪儿都去不了时的原因（#498 第 9 节第 4 条）——键照常出、画成禁用，悬停与按下即说；键出来时才问
  /// （Skills 读扫描标在行上的，MCP 按扫描算），不调命令
  placeAction?: {
    label: string;
    tip: string;
    onOpen: (trigger: HTMLElement) => void;
    blocked?: () => string | undefined;
  };
  /// 这一行的来源（来源名）：表格给了 `locationLabel` 时画成「存放位置」列（Skills，#503 加回；MCP 的配置文件 #482 起
  /// 在行详情抽屉里、不画），名字、位置都相同时还决定先后——同名两份相邻。`label` 是全写（提示框第一行），
  /// `parts` 是同名的三段（#484，格子里放不下先截 tail、再截来源名，keep 不缩），`path` 是完整路径（提示框第二行）
  origin: {
    id: string;
    label: string;
    path?: string;
    parts?: { name: string; keep: string; tail: string };
  };
  /// 存放位置格的行内悬停键 `打开 ↗`（#576，同存放位置页悬停名字出的那颗）：在访达中显示这一行的 skill 文件夹
  /// `path`（提示框是完整路径）。悬停这一格（或键盘焦点在这一行）时跟在存放位置名后，名字让出宽度
  reveal?: { path: string; onReveal: () => void };
  /// 列 id → 格；null＝这一行在这一列没有格（短横，不可点）
  cells: Record<string, MatrixCellView | null>;
  /// 名字后的记号，算名字的一部分：`×2`、`2 份不一样`、`两处都有`——都是纯文字（12 号），不是键。
  /// 名称格里只有「名字 记号 ˅」，行内的动作（只留这份、看差异）都在这一行的抽屉里；
  /// 点记号与点名字一样拉开抽屉
  mark?: ReactNode;
  /// 悬停（或键盘焦点在这一行）时紧跟记号出现的一颗键；抽屉拉开时不出（抽屉里有同一颗）。
  /// 同名推荐保留的那一行：`只留这份`（2026-09-30 产品负责人：「悬浮到推荐保留的时候，右边也能出来一个只留这份的按钮」）
  hoverAction?: ReactNode;
  /// 常显的一颗键（不等悬停、抽屉拉开时也在）：给「几乎每次都要按」的键（有更新的 `更新`），
  /// 排在记号之后、拉手之前，间 8；名字放不下时名字先截，键保持完整；`hoverAction` 仍排在最后
  alwaysAction?: ReactNode;
  /// 同名组：悬停（或键盘焦点）任一行，同组的行一起亮
  dupGroup?: string;
  /// 行详情，收在这一行下面的抽屉里（skill：描述 / 路径 + 打开 ↗ / 改于 … / 同名时 `只留这份`；
  /// MCP：传输 / 命令 / 原件 / 几份不一样时的字段差异）：名字后跟拉手，点名字、记号或拉手拉开；
  /// 不给就没有拉手、不能拉开。表格一次只开一格
  detail?: ReactNode;
  /// 抽屉要并排几份值（差异表：MCP 的字段差异、skill 同名几份）：从名字左沿铺到最后一列，只让出尾列
  detailWide?: boolean;
  /// 非空＝这一行勾不动，值是原因
  selectDisabledReason?: string;
  /// 右键菜单里「展开详情」之后的项（在访达中显示原件、拷贝路径、只留这份…）。
  /// 右键那一刻才取；`row` 是这一行此刻的元素（要确认的项锚在它上面）
  menu?: (row: HTMLElement) => ContextMenuItem[];
}

/// 选择行里一列的点（DESIGN「选择行」）：与格子同一套记号。**只有两态**：● ＝选中的在这一列里
/// （按能改的格算）全都有；否则 ○。点 ○ ＝全部加上（补齐缺的），点 ● ＝全部移除——和点格子是同一件事
export interface ColumnCheck {
  checked: boolean;
  /// 读屏名：`选中的都加到 Claude Code` / `选中的都从 Codex 移除`
  label: string;
  /// 提示框：动词 + 数量 + 受影响的名字；不受影响的注明原因
  tip: ReactNode;
  /// 没有可改的格子：点画 `ctl-edge`、不出光晕，按下即说原因
  disabledReason?: string;
  onToggle: () => void;
  /// 画成一颗键时键上写的字（选择行的「所有 agent」键，2026-11-12 #622：只写字、不画图标）：`全部加上` / `全部移除`
  /// （MCP `全部删除`）；读屏名在 `label`（写全名字），键上看不出是哪几家，靠它与提示框补上。不给就写 `label`
  keyFace?: string;
}

export interface MatrixProps {
  columns: MatrixColumn[];
  /// 「位置」列的列头文字：范围里不止一个位置时给，名称后多一列；不给就没有这一列
  placeLabel?: string;
  /// 生效范围列要放得下的位置名：这一页所有生效范围的名字（#494，不随当前选中的范围变，切范围时列宽不跳）；
  /// 不给就量表里各行的位置名
  placeNames?: ReadonlyArray<string>;
  /// 「存放位置」列的列头文字（Skills，#503）：给了才有这一列，排在生效范围后；格子写各行的 `origin`
  locationLabel?: string;
  /// 存放位置列要放得下的名字：这一页全部行的存放位置名（不随筛选、切范围不跳）；不给就量 `pageRows` 的
  locationNames?: ReadonlyArray<LocationName>;
  /// 页面头下方的插槽（吸顶）：以前固定放按来源筛选的胶囊行；R9 去掉了它，现在是个空槽——
  /// 调用方放什么就是什么（例如 R4 的项目筛选片），Matrix 不认来源、不认项目。没给就只留上下距
  bar?: ReactNode;
  /// 新手提示条的插槽：bar 插槽下、表头上（推动表格）。放 `<NoticePanel mark={false} open flush>`：提示条开着时
  /// bar 插槽的下内边距让成 16（提示条到它 16），提示条自带下外距 16；收起后回到表格上距 18
  hint?: ReactNode;
  /// 一行都没有时连表头也不画，只剩空态（#612：Skills 一个 skill 都没有时；筛出来的空照旧画表头）
  bareEmpty?: boolean;
  rows: MatrixRowView[];
  /// 这一页筛选前的全部行：名称列按它们量宽，筛选时列不跳（#482）；不给就按 `rows`
  pageRows?: MatrixRowView[];
  /// 名称列头：`名称`
  nameLabel: string;
  /// 名称列头的提示框（机制说明放这里，不放常驻说明条）
  nameTip?: string;
  /// 名称列头后的总数（`名称 58`）：随当前筛选
  nameCount?: number;
  /// 读屏词与格子画法用哪一套：skill 的 ● 分软链接（圆里挖空链环）与原件（纯实心），MCP 的 ● 是纯实心
  /// （一份独立定义，没有软链接；#488）
  dotWords?: "skill" | "mcp";

  filterText: string;
  onFilterText: (text: string) => void;
  /// 页面头右端、筛选框右边的动作（`管理来源` `+ 来源`，见 `SourceKeys`）
  headActions?: ReactNode;

  /// 选中的行键
  selected: Set<string>;
  onSelectionChange: (next: Set<string>) => void;
  /// 选择行来源列那一点：「所有 agent」
  allAgents?: ColumnCheck;
  /// 选择行里每个 agent 列正下方的点，键为列 id
  columnChecks?: Record<string, ColumnCheck>;

  onCell: (rowKey: string, columnId: string) => void;
  onUndo?: () => void;
  /// 此刻有没有可撤销的操作：菜单「撤销」亮不亮（⌘Z 没有可撤的就是无操作）
  canUndo?: boolean;
  /// 键盘快捷键与菜单命令是否交给这张表（添加来源页推进来盖住它时关掉）
  shortcuts?: boolean;

  /// 一行都没有时，表头下面放什么（空态）
  empty?: ReactNode;
  /// 刚写入的格：加上时实心从中心长出来 + 一块浅灰涟漪，去掉（从 ● 变来）时实心缩回（DESIGN-components「格子记号 › 刚写入」）；
  /// `nonce` 变了才播，首次渲染、滚动、重新渲染不播。一批跨几行时按行错开依次长出来 / 缩回。
  /// 每一格带写成后的样子：格子当前的点不是它（写入失败弹回了）就不播
  flash?: CellFlash;
  /// 批量写入进行中：按下的那一点（"all" 或列 id）当即锁住（只锁它，别的点照常能按、排队执行），
  /// 过了 0.3 秒门槛那一点原位换成 14 宽刻度，`已选 N 个` 后面接一句（`· 正在加到 Codex`）
  keyBusy?: { keyId: string; label: string } | null;
  /// 点格之后真要等的（拆开整个文件夹链接）：过了 0.3 秒门槛，被点那一格正下方浮起刻度 + 一句
  cellBusy?: { rowKey: string; columnId: string; label: string } | null;
  /// 单格失败：被点那一格正下方的提示条说原因（与成功同一个位置），8 秒，悬停停表
  cellNotice?: CellNotice | null;
  onDismissCellNotice?: () => void;
  /// 一行的结果（只留这份）：锚在被按下的那个控件上（`at`：按下那一刻它的位置）
  rowToast?: {
    rowKey: string;
    at?: { top: number; bottom: number; left: number; right: number };
    node: ReactNode;
  } | null;
  /// 批量结果：浮在选择行里被按的那一点正下方 4，居中于该列（靠右沿时右对齐）
  keyToast?: { keyId: string; node: ReactNode } | null;
  /// 单格加上 / 移除成功：浮在被点那一格正下方 4。一次只一条：`id` 变了就重挂，计时从头来
  /// 给了 `coach` 时这一次由引导气泡兼任：`node` 是气泡里那一句，指着这一格（#488，第一次建软链接）。
  /// `dismiss` 是「知道了」（滚动、改窗口大小也走它）；`placed` 真正摆出来时调（调用方此时才记看过）；
  /// `missed` 那一格此刻不在窗口里、这次不出时调（调用方改出例行提示条）
  cellToast?: {
    id: number;
    rowKey: string;
    columnId: string;
    node: ReactNode;
    coach?: CellCoach;
  } | null;
  /// 从别处带过来要看的那一行（装完提示的「去处理」，issue #111）：拉开它的抽屉、滚到眼前。
  /// `nonce` 变了才再做一次；这一行此刻不在表里（筛掉了、还没扫出来）时不做
  reveal?: { key: string; nonce: number } | null;
  /// 拉开了：调用方撤掉 `reveal`（表格重挂时不再拉一次）
  onRevealed?: () => void;
}

/// 格的读屏名：状态名统一成「已加上 / 未加上」（「已开启」会读成应用开着）；受阻统称「受阻」（D22）、
/// 写失败说「无法写入」（D24）——这两个就是 ui 的 `DOT_LABEL`，不在这里另写一份。
/// skill 与 MCP 共用 `DOT_LABEL`，但「有」在两边不是同一件事——skill 分软链接（挖空链环的 ●）与原件（纯实心 ●），
/// MCP 只有 ●（一份独立定义，DESIGN「MCP 格子只有两种」）：读屏词不能说反
const skillDotText = (): Record<Dot, string> => ({
  ...DOT_LABEL,
  linked: t("skills.dot.skillLinked"),
  missing: t("skills.dot.missing"),
  own: t("skills.dot.own"),
});
/// MCP 用词与格子提示框同一套：格子只有 ● 有、○ 没有（DESIGN「MCP 格子只有两种」），不分原件副本
const mcpDotText = (): Record<Dot, string> => ({
  ...DOT_LABEL,
  linked: t("skills.dot.mcpLinked"),
  missing: t("skills.dot.missing"),
});

/// 键盘焦点所在的列：`NAME_COL`（-1）是名字（行本身：空格加选、回车拉开抽屉），0 起是 agent 列的格
export const NAME_COL = -1;

/// 把键盘焦点格夹回当前表的范围：取最近的有效行和列（名字那一列 `NAME_COL` 也算）。
/// 表为空（没有行或没有列）时返回 null
export function clampFocus(
  focus: { r: number; c: number },
  rows: number,
  cols: number,
): { r: number; c: number } | null {
  if (rows <= 0 || cols <= 0) return null;
  return {
    r: Math.max(0, Math.min(rows - 1, focus.r)),
    c: Math.max(NAME_COL, Math.min(cols - 1, focus.c)),
  };
}

/// 来源名这一格的内容（来源管理页的来源格、Skills 表格的存放位置格 #503）：写来源名，悬停出名字 + 完整路径的
/// 提示框；`revealShown` 时名字后跟 `打开 ↗`，名字按列宽截断（提示框 fit="shrink"），完整值在提示框里。
/// 什么时候算「悬停这一格」由调用方判断（来源管理页按格或键盘焦点所在的行）
export function OriginLabel({
  label,
  path,
  revealShown,
  onReveal,
  asPath = false,
  reserve = false,
  parts,
  after,
}: {
  label: string;
  path: string;
  /// 同名来源的名字拆成三段（#484）：格子里写 `来源名 · keep tail`，放不下先截 `tail`、再截来源名，能与同名区分的
  /// `keep` 不缩。`label` 仍是同一个全名（提示框第一行写它）
  parts?: { name: string; keep: string; tail: string };
  /// 写的就是路径（MCP 自己的配置文件）：等宽小字、从右往左截（留住文件名），提示框只写完整路径
  asPath?: boolean;
  /// `打开 ↗` 一直占着位置、不出时看不见（列宽按内容算的地方用：配置文件页 / 存放位置页——键出来时这一列不变宽，
  /// 右边的列不跟着挪；2026-09-30 产品负责人：「右边的一列会反复变位置，是不是应该提前预留位置」）
  reserve?: boolean;
  /// 名字后、`打开 ↗` 前的标识（存放位置页的 `T7 没有接上`，#583）
  after?: ReactNode;
  revealShown: boolean;
  onReveal: () => void;
}) {
  return (
    <>
      <Tooltip
        fit="shrink"
        content={
          <>
            {asPath ? null : <div>{label}</div>}
            <div>
              <Mono path inherit>
                {path}
              </Mono>
            </div>
          </>
        }
        context="table"
      >
        <span
          className={`mx-origin${asPath ? " mx-origin--path" : parts ? " mx-origin--parts" : ""}`}
          tabIndex={-1}
        >
          {asPath ? (
            // 路径从右往左截，留住文件名；前后各一个 LRM，/ ~ 不会被 rtl 挪位
            `\u200e${label}\u200e`
          ) : parts ? (
            <>
              <span className="mx-origin__name">{parts.name}</span>
              <span className="mx-origin__keep">{` · ${parts.keep}`}</span>
              {parts.tail ? <span className="mx-origin__tail">{parts.tail}</span> : null}
            </>
          ) : (
            label
          )}
        </span>
      </Tooltip>
      {after}
      {revealShown ? (
        <RevealLink path={path} onReveal={onReveal} />
      ) : reserve ? (
        // 占位：同一颗键，看不见、点不到、读屏读不到
        <span className="mx-reveal is-reserved" aria-hidden="true" inert>
          <RevealLink path={path} onReveal={onReveal} />
        </span>
      ) : null}
    </>
  );
}

/// `打开 ↗`：离开 Sophia 的动作（在访达中显示），浅键、↗ 由组件画。提示框是完整路径。
/// 外层是动作链的一格：整体一行不缩，旁边的名字、路径按列宽截断或折行
export function RevealLink({ path, onReveal }: { path: string; onReveal: () => void }) {
  return (
    <span className="mx-reveal">
      <Tooltip
        content={
          <Mono path inherit>
            {path}
          </Mono>
        }
      >
        <Button
          variant="quiet"
          ariaLabel={t("skills.matrix.revealLabel", { path: displayPath(path) })}
          onClick={onReveal}
        >
          {t("skills.matrix.reveal")}
        </Button>
      </Tooltip>
    </span>
  );
}

/// 页面头右端的筛选框（DESIGN「位置页 › 页面头」）：输入框的搜索形态，定宽 200、占位 `筛选`、框内右端写 `⌘F`
/// （熟练路径看得见，⑩）；有字时换成 ✕ 清除、框里 Esc 先清空——长相与清除都归 `TextField`。
/// 这里只接菜单「筛选」（⌘F）：聚焦并全选；`enabled` 为 false（添加来源页盖在上面）时不接
export function FilterBox({
  value,
  onChange,
  inputRef,
  enabled = true,
}: {
  value: string;
  onChange: (text: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  enabled?: boolean;
}) {
  const own = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? own;
  usePageCommand("filter", () => {
    if (!enabled) return;
    ref.current?.focus();
    ref.current?.select();
  });
  return (
    <TextField
      search
      shortcut="⌘F"
      width={200}
      label={t("skills.matrix.filter")}
      placeholder={t("skills.matrix.filter")}
      value={value}
      onChange={onChange}
      inputRef={ref}
    />
  );
}

/// 页面头右端管来源的两颗键（DESIGN「位置页 › 页面头」）：`管理来源`（默认键 28）+ 8 + `+ 来源`（最右端）——
/// 两件管来源的事并排（① 就近）。这个位置一个来源都没订阅时不给 `onManage`，`管理来源` 不出（空态已有 `+ 来源`）。
/// skills 与 mcp 同一处，切页签不跳。回调拿到被按的那颗键：范围里不止一个位置时，选位置的浮层锚在它上面（R8）；
/// `+ 来源` 带 `data-source-key="add"`，菜单「添加来源…」没有按键时浮层锚到它
export function SourceKeys({
  onManage,
  onAdd,
  manageLabel = t("sources.manage.skills"),
  manageIcon = <IconFolderCog />,
}: {
  onManage?: (at: HTMLElement | null) => void;
  /// 不给就没有 `+` 那颗键（MCP 不再添加来源，spec 2026-09-30-mcp-config-scope R5）
  onAdd?: (at: HTMLElement | null) => void;
  /// 管理那颗键上的字：默认 `存放位置`（skill）；MCP 是 `配置文件`（#503）
  manageLabel?: string;
  /// 字前的图标：默认带齿轮的文件夹（skill 的 `存放位置`，2026-10-09 #397）；MCP 的 `配置文件` 传带齿轮的文件（`IconFileCog`，#503）
  manageIcon?: ReactNode;
}) {
  const manageRef = useRef<HTMLSpanElement>(null);
  const addRef = useRef<HTMLSpanElement>(null);
  const keyIn = (ref: RefObject<HTMLSpanElement | null>) =>
    ref.current?.querySelector("button") ?? null;
  return (
    <>
      {onManage ? (
        <span ref={manageRef} className="mx-sourcekey">
          <Button icon={manageIcon} onClick={() => onManage(keyIn(manageRef))}>
            {manageLabel}
          </Button>
        </span>
      ) : null}
      {onAdd ? (
        <span ref={addRef} className="mx-sourcekey" data-source-key="add">
          <AddButton
            noun={sourceNoun("skills")}
            label={t("sources.add.buttonSkill")}
            onClick={() => onAdd(keyIn(addRef))}
          />
        </span>
      ) : null}
    </>
  );
}

/// 页面头右端：筛选框 + 这一页的动作（`管理来源` `+ 来源`），间距 8。表格还没有的时候（扫描中、这个位置
/// 没有页）也照常放，页面头不跳
export function LocationActions({
  filterText,
  onFilterText,
  actions,
  inputRef,
  enabled,
}: {
  filterText: string;
  onFilterText: (text: string) => void;
  actions?: ReactNode;
  inputRef?: RefObject<HTMLInputElement | null>;
  enabled?: boolean;
}) {
  return (
    <PageHeadActions>
      <FilterBox value={filterText} onChange={onFilterText} inputRef={inputRef} enabled={enabled} />
      {actions}
    </PageHeadActions>
  );
}

/// 选择行里的一点：状态点（全有时纯实心 ●、否则 ○；不挖链环——它说的是「选中的都有」，不分原件软链接），与格子同列、同行为。悬停时点不变、下层出光晕
/// （选择行底已是 surface，光晕用 track，见 Matrix.css）；提示框列受影响的名字；
/// 没有可改的格子时点 `ctl-edge`、不出光晕，按下即说原因
function SelDot({
  check,
  on,
  locked = false,
  busy = false,
}: {
  check: ColumnCheck;
  /// 全有（打勾）时画成哪一种：skill 与 MCP 都是纯实心 ●（DESIGN「MCP 格子只有两种」）
  on: Dot;
  /// 批量写入进行中：点不动（键盘的空格 / 回车也不行）
  locked?: boolean;
  /// 过了 0.3 秒门槛：点原位换成 14 宽刻度
  busy?: boolean;
}) {
  const disabled = check.disabledReason !== undefined;
  const button = (
    <StateDotButton
      className={`mx-seldot${disabled ? " is-disabled" : ""}`}
      aria-label={
        disabled
          ? t("skills.matrix.checkDisabled", {
              label: check.label,
              reason: check.disabledReason ?? "",
            })
          : check.label
      }
      aria-disabled={disabled || undefined}
      onClick={disabled || locked ? undefined : () => check.onToggle()}
    >
      {busy ? (
        <Spinner size={14} label={check.label} />
      ) : (
        // 选择行的底已是 surface：光晕换 track（onSurface）
        <StateDot
          dot={check.checked ? on : "missing"}
          hoverable={!disabled}
          muted={disabled}
          onSurface
          label={check.checked ? t("skills.dot.checked") : t("skills.dot.missing")}
        />
      )}
    </StateDotButton>
  );
  return (
    // 没有可改的格子：按下当即说明原因（同禁用的键），不是按下即收起
    <Tooltip content={check.disabledReason ?? check.tip} placement="bottom" explain={disabled}>
      {button}
    </Tooltip>
  );
}

/// 排序箭头 ↑ / ↓：只在当前的排序依据列常显（默认名称升序时也显示，Finder 惯例）；其余列不占眼。
/// 图形是词表里的 `IconSortArrow`，读屏名（升序 / 降序）挂在外层
function SortArrow({ active, desc }: { active: boolean; desc: boolean }) {
  return (
    <span
      className={`mx-sort${active ? " is-active" : ""}`}
      role={active ? "img" : undefined}
      aria-label={
        active ? (desc ? t("skills.matrix.sortDesc") : t("skills.matrix.sortAsc")) : undefined
      }
      aria-hidden={active ? undefined : true}
    >
      <IconSortArrow desc={desc} />
    </span>
  );
}

/// 网页字体（Barlow）到了让表重排：名称列、生效范围列、存放位置列按字宽定宽，字体到之前量的是回退字体。
/// 字体按用到才加载：`fonts.ready` 可能在 Barlow 开始加载之前就已兑现，别的字体一直没加载完时 `loadingdone` 也不来，
/// 所以另外点名加载量宽要用的几档（400 / 500 / 600），每到一档重量一次（#503 实测：只等 `ready` 时偶尔停在回退字体
/// 量出的宽上）。返回值只当依赖用，每到一次加一
function useFontsReady(): number {
  const [ready, setReady] = useState(0);
  useEffect(() => {
    if (typeof document === "undefined" || !document.fonts) return;
    let live = true;
    const bump = () => {
      if (live) setReady((n) => n + 1);
    };
    void document.fonts.ready.then(bump);
    const family =
      getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim() ||
      "sans-serif";
    for (const weight of ["400", "500", "600"])
      void document.fonts.load(`${weight} 14px ${family}`).then(bump, () => undefined);
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

/// 名称格里行内键的槽：键自己的点击不冒到名字上（那会拉开抽屉）
export function RowActionSlot({ always, children }: { always?: boolean; children: ReactNode }) {
  return (
    <span
      className={always ? "mx-rowaction mx-rowaction--always" : "mx-rowaction"}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </span>
  );
}

export default function Matrix(props: MatrixProps) {
  const {
    columns,
    placeLabel,
    placeNames: allPlaces,
    locationLabel,
    locationNames: allLocations,
    bar,
    hint,
    bareEmpty = false,
    rows,
    pageRows,
    nameLabel,
    nameTip,
    dotWords = "skill",
    filterText,
    onFilterText,
    headActions,
    nameCount,
    selected,
    onSelectionChange,
    allAgents,
    columnChecks,
    onCell,
    onUndo,
    canUndo = false,
    shortcuts = true,
    empty,
    flash,
    cellNotice,
    onDismissCellNotice,
    rowToast,
    keyToast,
    cellToast,
    keyBusy,
    cellBusy,
    reveal,
    onRevealed,
  } = props;
  const coachToast = cellToast?.coach ? cellToast : null;

  const drawerId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  // 默认排序：名称升序，同名两份天然相邻（DESIGN「默认值」）；当前排序依据列常显箭头
  const [sortState, setSort] = useState<SortState | null>(null);
  const sort: SortState = sortState ?? { key: "name", dir: "asc" };
  // 悬停的行（行带）；col 是悬停的那一格：agent 列的 id，生效范围格是 PLACE_COL
  const [hover, setHover] = useState<{ row: string; col: string | null } | null>(null);
  // 右键菜单开着的那一行：出 surface 行带，菜单关掉即消失
  const [menuRow, setMenuRow] = useState<string | null>(null);
  // 键盘焦点（roving tabindex）存的原值；用时一律经 clampFocus 夹回当前表的范围
  const [focusRaw, setFocus] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [focusWithin, setFocusWithin] = useState(false);
  // 提示框：停够 700ms 的那一格（整张表同一时刻只出一格，画与放归 `Tooltip` 的受控写法）
  const [tip, setTip] = useState<string | null>(null);
  // 这一格的提示框是点出来的（做不了的格子），不是悬停出来的
  const [tipPinned, setTipPinned] = useState(false);
  const tipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 刚写入、正在播「实心长出来」的格（data-flash）
  const [flashing, setFlashing] = useState<ReadonlyMap<string, FlashEntry>>(new Map());
  // Shift 区间选择的锚点
  const anchor = useRef<string | null>(null);
  const shift = useRef(false);
  // 吸顶：bar 插槽在页面头下，列头（+ 选择行）紧贴它下面
  const barRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const [barH, setBarH] = useState(0);
  // 拉开了行详情抽屉的那一行。表格一次只开一格（DESIGN「抽屉」）：拉开另一行，这一行收起
  const [expanded, setExpanded] = useState<string | null>(null);
  const toggleDetail = (key: string) => setExpanded((prev) => (prev === key ? null : key));
  // 「去处理」带过来的那一行：拉开抽屉（表格一次只开一格，别的收起），挂上之后滚到眼前（居中：吸顶的表头盖不住它，
  // 下面拉开的抽屉也露得出来）。每个 nonce 只做一次
  const revealed = useRef<number | null>(null);
  const revealRow = reveal?.key ?? null;
  const revealNonce = reveal?.nonce ?? null;
  const revealHere = revealRow !== null && rows.some((r) => r.key === revealRow);
  useEffect(() => {
    if (!revealHere || revealRow === null || revealed.current === revealNonce) return;
    revealed.current = revealNonce;
    setExpanded(revealRow);
    onRevealed?.();
    // 抽屉挂上之后再滚（不在清理里取消：拉开抽屉的那一次重绘不该把它撤掉）
    requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector(`[data-row="${CSS.escape(revealRow)}"]`)
        ?.scrollIntoView({ block: "center" });
    });
    // onRevealed 每次渲染可能是新的；只在要拉的那一行变了时做
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealHere, revealRow, revealNonce]);

  const dotText = dotWords === "mcp" ? mcpDotText() : skillDotText();
  // 面板随窗口变宽（776–1200）：量这张表能用的宽，按 `matrixLayout` 定各列；表格按内容定宽，不超过面板
  const [available, setAvailable] = useState(0);
  const width = panelWidth(available);
  // 网页字体到了重排一次：小字按字宽定格宽，回退字体量出来的不准
  const fontsReady = useFontsReady();
  // 名称列按内容定宽（#482）：量这一页的全部行（看不见的量尺 `nameProbe`，不随筛选，列不跳）。只在「名字 + 记号 +
  // 有没有常显键、拉手」拼出来的串、字体、面板量没量到变了时量（父组件每次渲染 rows 都是新数组，拖窗口不该每像素都量）
  const measured = pageRows ?? rows;
  const nameKey = measured
    .map((row) =>
      [
        row.key,
        row.name,
        nodeText(row.mark),
        row.alwaysAction !== undefined ? 1 : 0,
        row.detail !== undefined ? 1 : 0,
      ].join("\u0001"),
    )
    .join("\u0002");
  const measuredOnce = available > 0;
  const [nameContent, setNameContent] = useState(0);
  const nameProbeRef = useRef<HTMLDivElement>(null);
  // 常显键（有更新的 `更新`）在量尺里只占位、不再画一份（它带提示条），宽取表身里画出来的那一颗
  const alwaysW = useRef(0);
  useLayoutEffect(() => {
    const key = bodyRef.current?.querySelector(".mx-rowaction--always");
    if (key) alwaysW.current = Math.ceil(key.getBoundingClientRect().width);
    const probe = nameProbeRef.current;
    if (!probe) return;
    for (const slot of probe.querySelectorAll<HTMLElement>(".mx-rowaction--always"))
      slot.style.width = `${alwaysW.current}px`;
    setNameContent(
      Math.ceil(Math.max(0, ...[...probe.children].map((el) => el.getBoundingClientRect().width))),
    );
  }, [nameKey, fontsReady, measuredOnce]);
  // 选择行左段要多宽：名称 + 生效范围放得下它。没勾行时量看不见的量尺 `selProbe`（`已选 1 个 · 取消 · 键`，键是此刻
  // 的那一句）；勾着行时量选择行本身，只增不减（勾选时列宽不来回跳）
  const [selectW, setSelectW] = useState(0);
  const selProbeRef = useRef<HTMLDivElement>(null);
  // 生效范围列按这一页的位置名与列名定宽（#494）；字体到了重量
  const placeNames = [...new Set(allPlaces ?? measured.map((row) => row.place ?? ""))].join(
    "\u0001",
  );
  // 生效范围格有行内悬停键（MCP 的 `修改`）时，位置名后要让出键的位置（#494 拍板 a）
  const placeKey = measured.find((row) => row.placeAction !== undefined)?.placeAction?.label;
  const placeContent = useMemo(
    () =>
      placeLabel === undefined
        ? 0
        : placeContentWidth(
            placeLabel,
            placeNames === "" ? [] : placeNames.split("\u0001"),
            measureLabel,
            placeKey,
          ),
    // fontsReady：字体到了重量一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [placeLabel, placeNames, placeKey, fontsReady],
  );
  // 存放位置格悬停出的 `打开 ↗`（#576）：有这颗键的表，列宽先给它留位置
  const revealKey = measured.some((row) => row.reveal !== undefined)
    ? t("skills.matrix.reveal")
    : undefined;
  // 存放位置列（Skills，#503）按这一页全部行的存放位置名定宽：全写的内容宽与收它时的下限；字体到了重量
  const locationKey = (
    allLocations ?? measured.map((row) => ({ label: row.origin.label, parts: row.origin.parts }))
  )
    .map((n) => (n.parts ? [n.parts.name, n.parts.keep, n.parts.tail].join("\u0003") : n.label))
    .join("\u0001");
  const location = useMemo(
    () =>
      locationLabel === undefined
        ? { content: 0, short: 0, min: 0 }
        : locationWidths(
            locationLabel,
            locationKey === ""
              ? []
              : [...new Set(locationKey.split("\u0001"))].map((k) => {
                  const [name, keep, tail] = k.split("\u0003");
                  return keep === undefined
                    ? { label: name }
                    : { label: name, parts: { name, keep, tail } };
                }),
            measureLabel,
            revealKey,
          ),
    // fontsReady：字体到了重量一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locationLabel, locationKey, revealKey, fontsReady],
  );
  const layout = matrixLayout(columns.length, {
    hasPlace: placeLabel !== undefined,
    width,
    nameContent,
    placeContent,
    selectW,
    hasLocation: locationLabel !== undefined,
    locationContent: location.content,
    locationMin: location.min,
    locationShort: location.short,
  });
  const agentsW = layout.agents.total;
  /// 第 i 列的格宽：格子按钮按格宽（`--mx-col-w`）
  const colStyle = (i: number, extra?: CSSProperties): CSSProperties =>
    ({
      ["--mx-col-w" as string]: `${layout.agents.widths[i]}px`,
      ...extra,
    }) as CSSProperties;
  // 列头每列画自己的标志（#482），首字母方块按列上的 agent 算
  const initials = agentInitials(
    columns.map((c) => ({ agentId: c.agentId, name: c.name })),
    hasAgentIcon,
  );
  const template = [
    `${CHECK_W}px`,
    `${layout.name}px`,
    ...(layout.place !== null ? [`${layout.place}px`] : []),
    ...(layout.location !== null ? [`${layout.location}px`] : []),
    ...layout.agents.widths.map((w) => `${w}px`),
  ].join(" ");
  const gridStyle: CSSProperties = { gridTemplateColumns: template };
  // 表格的宽（列头、选择行、表身）：行线、行带只画到最后一列，不延伸进右边的空白
  const tableStyle: CSSProperties = { width: layout.total };

  // ---- 排序：名称 / 位置 / 某一列的格；同值再按名称、位置、来源，同名两份相邻 ----
  const byName = compareBy((r: MatrixRowView) => r.name, "asc");
  const byOrigin = compareBy((r: MatrixRowView) => r.origin.label, "asc");
  const byPlace = compareBy((r: MatrixRowView) => r.place ?? "", "asc");
  const primary =
    sort.key === "name"
      ? compareBy((r: MatrixRowView) => r.name, sort.dir)
      : sort.key === "place"
        ? compareBy((r: MatrixRowView) => r.place ?? "", sort.dir)
        : sort.key === LOCATION_SORT
          ? compareBy((r: MatrixRowView) => r.origin.label, sort.dir)
          : compareBy((r: MatrixRowView) => DOT_RANK[r.cells[sort.key]?.dot ?? "none"], sort.dir);
  // 键盘在格间移动按这个顺序；同名的两个位置相邻（位置先于来源）
  const flat = [...rows].sort(
    (a, b) => primary(a, b) || byName(a, b) || byPlace(a, b) || byOrigin(a, b),
  );
  const rowIndex = new Map(flat.map((row, i) => [row.key, i]));
  // 筛选让行变少、列数变了之后，焦点格可能落在表外——那样整张表没有一个 tabIndex=0 的格，
  // Tab 键会直接跳过整张表。所以每次渲染都夹回最近的有效格；表为空时没有格可夹
  const focus = clampFocus(focusRaw, flat.length, columns.length) ?? { r: 0, c: 0 };

  const selectable = flat.filter((row) => row.selectDisabledReason === undefined);
  const selectedVisible = flat.filter((row) => selected.has(row.key));
  const allChecked: boolean | "mixed" =
    selectable.length > 0 && selectable.every((row) => selected.has(row.key))
      ? true
      : selectedVisible.length > 0
        ? "mixed"
        : false;

  // ---- 刚写入：nonce 变了就把这批格并进来，每格各自到点摘掉（ui.css 13.1，cellFlash.ts）----
  // 在绘制前挂上（layout effect）：乐观更新已把 ○ 画成 ●，晚一帧挂就会先闪出整颗 ● 再从 0 长
  const flashNonce = flash?.nonce;
  useLayoutEffect(() => {
    if (!flash) return;
    // 批量按行错开：这一批涉及的行按表里的顺序排第几；只有一行（含单格）时都是 0
    const rank = new Map<string, number>();
    let rows = 0;
    for (const row of flat) {
      let hit = false;
      for (const col of columns) {
        const key = cellKey(row.key, col.id);
        if (key in flash.to) {
          rank.set(key, rows);
          hit = true;
        }
      }
      if (hit) rows += 1;
    }
    const timings = {
      ripple: motionMs("--dur-fill-ripple"),
      stagger: motionMs("--dur-fill-stagger"),
      staggerMax: motionMs("--dur-fill-stagger-max"),
    };
    setFlashing((prev) => addFlash(prev, flash.to, rank, performance.now(), timings));
    // 只跟 nonce：同一批的对象身份每次渲染都会变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flashNonce]);
  // 到点的摘掉，再排下一次（两次之间至少隔 FLASH_SWEEP_MS）；减少动效时时长 token 是 0，立即摘
  const lastSweep = useRef(-Infinity);
  useEffect(() => {
    if (flashing.size === 0) return;
    const first = Math.min(...[...flashing.values()].map((f) => f.until));
    const now = performance.now();
    const timer = setTimeout(
      () => {
        lastSweep.current = performance.now();
        setFlashing((prev) => dropExpired(prev, lastSweep.current));
      },
      Math.max(0, first - now, lastSweep.current + FLASH_SWEEP_MS - now),
    );
    return () => clearTimeout(timer);
  }, [flashing]);
  // 弹回的格（写入失败，点已不是写成后的样子）：不播，并摘掉
  const bounced: [string, Dot][] = [];
  if (flashing.size > 0)
    for (const row of flat)
      for (const col of columns) {
        const key = cellKey(row.key, col.id);
        const f = flashing.get(key);
        if (f && row.cells[col.id]?.dot !== f.to) bounced.push([key, f.to]);
      }
  const bouncedKey = bounced.map(([k, to]) => `${k}=${to}`).join("\n");
  useEffect(() => {
    if (bounced.length > 0) setFlashing((prev) => dropKeys(prev, bounced));
    // 只跟这一组格变没变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bouncedKey]);

  // ---- 提示框计时：每进一格重新计时，所以格间移动时不出现 ----
  const armTip = (key: string) => {
    if (tipTimer.current) clearTimeout(tipTimer.current);
    setTip(null);
    setTipPinned(false);
    tipTimer.current = setTimeout(() => setTip(key), TIP_DELAY_MS.table);
  };
  const dropTip = () => {
    if (tipTimer.current) clearTimeout(tipTimer.current);
    tipTimer.current = null;
    setTip(null);
    setTipPinned(false);
  };
  useEffect(() => () => dropTip(), []);
  // 点了做不了的格子（或空格）：不等 700ms，当即弹出这一格的提示框，停约 3 秒；移开、点别处即消
  const pinTip = (key: string) => {
    if (tipTimer.current) clearTimeout(tipTimer.current);
    setTip(key);
    setTipPinned(true);
    tipTimer.current = setTimeout(dropTip, PINNED_TIP_MS);
  };
  // 钉出来的说明：按在别处（不是这一格）即收起；再按这一格由它自己的点击重新钉住
  useEffect(() => {
    if (!tipPinned || tip === null) return;
    const away = (e: PointerEvent) => {
      const cell = (e.target as Element | null)?.closest?.("[data-cellkey]");
      if (cell?.getAttribute("data-cellkey") !== tip) dropTip();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [tipPinned, tip]);

  // 吸顶区底边相对滚动容器顶的距离写进 `--tip-ceiling`：格子与列头的提示框（`Tooltip ceiling`）往上弹
  // 会钻到吸顶区底下时翻到下方
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let scroller: HTMLElement | null = null;
    for (let p = root.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflowY !== "visible") {
        scroller = p;
        break;
      }
    }
    const update = () => {
      const head = headRef.current;
      if (!head) return;
      const top = Math.max(0, scroller ? scroller.getBoundingClientRect().top : 0);
      const inset = Math.max(0, head.getBoundingClientRect().bottom - top);
      root.style.setProperty("--tip-ceiling", `${inset}px`);
    };
    update();
    // 文档级滚动（html / body）的 scroll 事件派发在 window 上
    if (scroller === document.documentElement || scroller === document.body) scroller = null;
    const target: HTMLElement | Window = scroller ?? window;
    target.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      target.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [barH, width, columns.length]);

  // ---- 面板能用的宽：跟着窗口（机面）变 ----
  useLayoutEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!host) return;
    const measure = () => {
      const cs = getComputedStyle(host);
      setAvailable(
        host.clientWidth - parseFloat(cs.paddingLeft || "0") - parseFloat(cs.paddingRight || "0"),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  // ---- 吸顶区的高度 ----
  // bar 插槽折行、出现 / 消失都会改高度：只在 resize 时量，列头就停在旧高度上，
  // 行从 bar 插槽和列头之间的缝里漏出来（产品负责人真机）。
  // 要量 border-box：灰面板开 / 关时只改 bar 的下内边距（Matrix.css 的 `:has([data-hint="open"])`，18 ↔ 16，
  // 带过渡），默认的 content-box 不变、回调不来，列头停在旧高度上露出缝（0.1.1 产品负责人真机）
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const measure = () => setBarH(bar.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(bar, { box: "border-box" });
    return () => observer.disconnect();
  }, [width, columns.length]);

  // ---- 选择 ----
  const toggleRow = (row: MatrixRowView) => {
    const want = !selected.has(row.key);
    const from =
      shift.current && anchor.current !== null ? rowIndex.get(anchor.current) : undefined;
    const to = rowIndex.get(row.key) ?? 0;
    const span =
      from !== undefined ? flat.slice(Math.min(from, to), Math.max(from, to) + 1) : [row];
    const next = new Set(selected);
    for (const r of span) {
      if (r.selectDisabledReason !== undefined) continue;
      if (want) next.add(r.key);
      else next.delete(r.key);
    }
    anchor.current = row.key;
    onSelectionChange(next);
  };
  const setAll = (want: boolean) => {
    const next = new Set(selected);
    for (const r of selectable) {
      if (want) next.add(r.key);
      else next.delete(r.key);
    }
    onSelectionChange(next);
  };

  // ---- 键盘：方向键在格间移动，焦点环在格上，行带跟随；最左一格是名字（行本身）----
  const focusCell = (r: number, c: number) => {
    const rr = Math.max(0, Math.min(flat.length - 1, r));
    const cc = Math.max(NAME_COL, Math.min(columns.length - 1, c));
    setFocus({ r: rr, c: cc });
    const el = bodyRef.current?.querySelector<HTMLElement>(`[data-cell="${rr}:${cc}"]`);
    el?.focus();
  };
  const onBodyKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const move = moves[e.key];
    if (!move || flat.length === 0 || columns.length === 0) return;
    e.preventDefault();
    // 行带跟着键盘走：鼠标停在别的行上也让位（2026-09-27 真人测试 KEY-1），鼠标移进别的行时悬停再接回来
    setHover(null);
    focusCell(focus.r + move[0], focus.c + move[1]);
  };

  // ---- 菜单命令（DESIGN「应用菜单」）：⌘F 聚焦筛选框（FilterBox 自己接）、⌘A 勾选当前筛选的
  // 全部行、⌘Z 撤销最近一次可撤销的操作（没有就无操作，菜单项灰着）。输入框聚焦时壳把全选 / 撤销
  // 作用于文字，不会发到这里 ----
  const live = useRef({
    onUndo,
    onSelectionChange,
    selected,
    flat,
    expanded,
    shortcuts,
  });
  live.current = {
    onUndo,
    onSelectionChange,
    selected,
    flat,
    expanded,
    shortcuts,
  };
  const selectAllVisible = () => {
    const s = live.current;
    if (!s.shortcuts || s.flat.length === 0) return;
    const next = new Set(s.selected);
    for (const r of s.flat) if (r.selectDisabledReason === undefined) next.add(r.key);
    s.onSelectionChange(next);
  };
  const undoLast = () => {
    if (live.current.shortcuts) live.current.onUndo?.();
  };
  usePageCommand("select-all", selectAllVisible);
  usePageCommand("undo", undoLast);
  useMenuFlag("undo", shortcuts && canUndo);

  // 键盘直达：Esc 先收起拉开的抽屉，再取消选择。在 Tauri 里 ⌘F / ⌘Z / ⌘A 由菜单栏接走（上面的
  // 页面命令）；不在 Tauri 里（浏览器预览）没有菜单栏，这里照同样的行为接按键
  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const mod = e.metaKey || e.ctrlKey;
      const s = live.current;
      if (mod && !canPopup()) {
        const key = e.key.toLowerCase();
        if (key === "f") {
          e.preventDefault();
          filterRef.current?.focus();
          filterRef.current?.select();
          return;
        }
        if (typing) return;
        if (key === "z" && !e.shiftKey) {
          e.preventDefault();
          undoLast();
          return;
        }
        if (key === "a") {
          e.preventDefault();
          selectAllVisible();
          return;
        }
      }
      if (typing) return;
      if (e.key === "Escape" && s.expanded !== null) {
        e.preventDefault();
        setExpanded(null);
        return;
      }
      if (e.key === "Escape" && s.selected.size > 0) {
        e.preventDefault();
        s.onSelectionChange(new Set());
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // live 里拿最新值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shortcuts]);

  // ---- 行带：悬停优先，其次键盘焦点，再次右键菜单开着的那一行 ----
  const focusRow = focusWithin ? flat[focus.r] : undefined;
  const activeRow = hover?.row ?? focusRow?.key ?? menuRow;
  const activeDup =
    flat.find((r) => r.key === activeRow)?.dupGroup ??
    (focusRow !== undefined ? focusRow.dupGroup : undefined);

  // ---- 忙碌锁：只锁按下的那一点（防重复点；别的点照常能按，调用方排队执行），过了 0.3 秒门槛
  // 才变淡（`BusySlot dim`）、原位换成刻度、`已选 N 个` 后面接一句 ----
  const busyShown = useBusyShown(keyBusy != null);
  // 单格真要等时，过了门槛格子下方浮起的那一句（`BusySlot float`）顶替这一格的结果提示
  const cellBusyShown = useBusyShown(cellBusy != null);
  // 浮起的提示小窗：换一条（调用方给了新对象）就是新出现一次——重挂、重新定位、计时从头来
  const keyToastKey = useIdentityKey(keyToast);
  const rowToastKey = useIdentityKey(rowToast);

  const selecting = selectedVisible.length > 0;
  const selectKey = [
    selecting ? selectedVisible.length : 0,
    allAgents?.label,
    allAgents?.keyFace,
  ].join("\u0001");
  useLayoutEffect(() => {
    if (selecting) {
      const seg = headRef.current?.querySelector(".mx-selrow__name");
      const last = seg?.lastElementChild;
      if (!seg || !last) return;
      const need = Math.ceil(
        last.getBoundingClientRect().right -
          seg.getBoundingClientRect().left +
          (parseFloat(getComputedStyle(seg).paddingRight) || 0),
      );
      setSelectW((prev) => Math.max(prev, need));
      return;
    }
    const line = selProbeRef.current?.firstElementChild;
    if (line) setSelectW(Math.ceil(line.getBoundingClientRect().width));
    // 勾没勾、键上写什么变了才量
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectKey, fontsReady, measuredOnce]);

  // ---- 表头 ----
  const sortBy = (key: string) => setSort((prev) => toggleSort(prev ?? sort, key));
  const nameHead = (
    <button type="button" className="mx-headbtn" onClick={() => sortBy("name")}>
      {nameLabel}
      {nameCount !== undefined ? <span className="mx-namecount">{nameCount}</span> : null}
      <SortArrow active={sort.key === "name"} desc={sort.dir === "desc"} />
    </button>
  );
  /// 一个 agent 格的列头：标志 / 计数两排，不写名字（#468，全名在提示框与读屏名里）。每列都画自己的标志
  /// （不给组单独画标志和横线），同品牌几列在标志右下角挂角标区分（#494 列头 B′），所有列同高
  const colHead = (col: MatrixColumn) => (
    <div
      key={col.id}
      data-col={col.id}
      className="mx-head__col"
      style={colStyle(columns.indexOf(col))}
    >
      {/* 列头只排序；悬停只出提示框，不出列带（D23） */}
      <Tooltip
        content={
          col.note || col.reads ? (
            <>
              {col.tip}
              {(col.note ? col.note.split("\n") : []).map((line, i) => (
                <Fragment key={i}>
                  <br />
                  {line}
                </Fragment>
              ))}
              {col.reads ? (
                <span className="mx-tipdetail">
                  <br />
                  {col.reads.label}
                  {col.reads.sections.map((section, i) => (
                    <Fragment key={i}>
                      {section.title ? (
                        <>
                          <br />
                          {section.title}
                        </>
                      ) : null}
                      {section.paths.map((path) => (
                        <Fragment key={path}>
                          <br />
                          <Mono path inherit>
                            {path}
                          </Mono>
                        </Fragment>
                      ))}
                    </Fragment>
                  ))}
                </span>
              ) : null}
            </>
          ) : (
            col.tip
          )
        }
        context="table"
        placement="bottom"
      >
        <button
          type="button"
          className={`mx-colbtn${col.missing ? " is-missing" : ""}`}
          aria-label={
            col.note || col.reads
              ? t("skills.matrix.colSortNote", {
                  tip: col.tip,
                  note: [
                    ...(col.note ? col.note.split("\n") : []),
                    ...(col.reads
                      ? [
                          col.reads.label,
                          ...col.reads.sections.flatMap((section) =>
                            section.title ? [section.title, ...section.paths] : section.paths,
                          ),
                        ]
                      : []),
                  ].join(" · "),
                })
              : t("skills.matrix.colSort", { tip: col.tip })
          }
          onClick={() => sortBy(col.id)}
        >
          <span className="mx-colbtn__icon">
            <AgentIcon id={col.agentId} name={col.name} initial={initials.get(col.agentId)} />
            {col.badge ? <ColumnBadgeIcon kind={col.badge} className="mx-colbtn__badge" /> : null}
          </span>
          {/* 每列都写，0 也写；目录还不存在的列也写（#612），虚线图标照旧说「还没有目录」 */}
          <span className="mx-colbtn__count">{col.count}</span>
          <SortArrow active={sort.key === col.id} desc={sort.dir === "desc"} />
        </button>
      </Tooltip>
    </div>
  );
  const header = (
    <div className="mx-grid mx-head" style={gridStyle}>
      <div className="mx-head__check">
        {/* 表头整行不置灰，只灰这个全选框 */}
        {selectable.length === 0 ? (
          <Checkbox
            checked={false}
            label={t("skills.matrix.selectAll")}
            disabledReason={t("skills.matrix.nothingToSelect")}
          />
        ) : (
          <Checkbox
            checked={allChecked}
            label={t("skills.matrix.selectAll")}
            onChange={() => setAll(allChecked !== true)}
          />
        )}
      </div>
      <div className="mx-head__name">
        {/* 表头排序 busy 期间照常可点：排序不写磁盘 */}
        {nameTip ? (
          <Tooltip content={nameTip} context="table" placement="bottom">
            {nameHead}
          </Tooltip>
        ) : (
          nameHead
        )}
      </div>
      {/* 位置：只在多位置时有；点文字按位置排序（同位置聚拢） */}
      {placeLabel !== undefined ? (
        <div className="mx-head__place">
          <button type="button" className="mx-headbtn" onClick={() => sortBy("place")}>
            {placeLabel}
            <SortArrow active={sort.key === "place"} desc={sort.dir === "desc"} />
          </button>
        </div>
      ) : null}
      {/* 存放位置（Skills，#503）：排在生效范围后；点文字按存放位置排序（同一处聚拢） */}
      {locationLabel !== undefined ? (
        <div className="mx-head__place mx-head__location">
          <button type="button" className="mx-headbtn" onClick={() => sortBy(LOCATION_SORT)}>
            {locationLabel}
            <SortArrow active={sort.key === LOCATION_SORT} desc={sort.dir === "desc"} />
          </button>
        </div>
      ) : null}
      {columns.map((col) => colHead(col))}
    </div>
  );

  // ---- 选择行（D4）：勾了行之后表头结构线下插入一条，用表格同一套列；每个 agent 列正下方一点 ----
  const busyKey = keyBusy?.keyId;
  const selRow = selecting ? (
    <div
      className="mx-grid mx-selrow"
      style={gridStyle}
      data-place={placeLabel !== undefined ? "" : undefined}
      data-location={locationLabel !== undefined ? "" : undefined}
    >
      {/* 复选列空着：全选框就在正上方的表头里 */}
      <div />
      {/* 左段横跨名称 + 位置 + 存放位置（第三批画板 5A，#503）：这两列在选择行里本来空着，English 的
          `3 selected · Cancel · Remove from all` 只占名称列放不下；跨几列由 Matrix.css 按有没有这两列定 */}
      <div className="mx-selrow__name">
        <span className="mx-selcount">{tn("skills.matrix.selected", selectedVisible.length)}</span>
        {/* 取消选择是 busy 的豁免项：它不写磁盘；等于 Esc */}
        <Button size="compact" onClick={() => onSelectionChange(new Set())}>
          {t("skills.matrix.cancel")}
        </Button>
        {/* 所有 agent：一颗紧凑默认键紧跟 `取消`（2026-09-30 产品负责人：原来借住在来源列的一个点「和别的列是错开的，
            而且表头也不符」）。键上的字随状态翻转（全都有＝移除），提示框列出受影响的；各 agent 列下的点不变 */}
        {allAgents ? (
          <span className="mx-keywrap" data-key="all">
            <BusySlot mode="dim" busy={busyKey === "all"} label={keyBusy?.label ?? ""}>
              {allAgents.disabledReason !== undefined ? (
                // 没有能改的：键禁用，按下即说原因（ReasonTip 归 Button）
                <Button size="compact" disabled disabledReason={allAgents.disabledReason}>
                  {allAgents.keyFace ?? allAgents.label}
                </Button>
              ) : (
                <Tooltip content={allAgents.tip}>
                  <Button
                    size="compact"
                    ariaLabel={allAgents.label}
                    onClick={busyKey === "all" ? undefined : allAgents.onToggle}
                  >
                    {allAgents.keyFace ?? allAgents.label}
                  </Button>
                </Tooltip>
              )}
            </BusySlot>
          </span>
        ) : null}
        {busyShown && keyBusy ? (
          <span className="mx-selbusy" role="status">
            {`· ${keyBusy.label}`}
          </span>
        ) : null}
      </div>
      {columns.map((col, c) => (
        <div key={col.id} className="mx-selrow__col" style={colStyle(c)}>
          {columnChecks?.[col.id] ? (
            <span className="mx-keywrap" data-key={col.id}>
              <BusySlot mode="dim" busy={busyKey === col.id} label={keyBusy?.label ?? ""}>
                <SelDot
                  check={columnChecks[col.id]}
                  on="linked"
                  locked={busyKey === col.id}
                  busy={busyShown && busyKey === col.id}
                />
              </BusySlot>
            </span>
          ) : null}
        </div>
      ))}
    </div>
  ) : null;

  // ---- 看不见的量尺：点不到、读屏读不到；只在量过面板之后画（服务端渲染、测试里不画）----
  // 选择行左段：`已选 1 个 · 取消 · 键`，键上是此刻那一句（没勾行时调用方给的是 `全部加上`）
  const selProbe =
    measuredOnce && allAgents && !selecting ? (
      <div className="mx-probe" ref={selProbeRef} aria-hidden="true" inert>
        <div className="mx-selrow__name mx-probe__line">
          <span className="mx-selcount">{tn("skills.matrix.selected", 1)}</span>
          <Button size="compact">{t("skills.matrix.cancel")}</Button>
          <Button size="compact">{allAgents.keyFace ?? allAgents.label}</Button>
        </div>
      </div>
    ) : null;
  // 名称列：这一页的全部行，每行「名字 + 记号 + 常显键（占位）+ 拉手」按内容宽排
  const nameProbe = measuredOnce ? (
    <div className="mx-probe" ref={nameProbeRef} aria-hidden="true" inert>
      {measured.map((row) => (
        <div key={row.key} className="mx-row__name mx-probe__line">
          <span className="mx-name">{row.name}</span>
          {row.mark !== undefined ? <span className="mx-mark">{row.mark}</span> : null}
          {row.alwaysAction !== undefined ? (
            <span className="mx-rowaction mx-rowaction--always" />
          ) : null}
          {row.detail !== undefined ? <span className="mx-handle" /> : null}
        </div>
      ))}
    </div>
  ) : null;

  // ---- 表身 ----
  const renderRow = (row: MatrixRowView) => {
    const r = rowIndex.get(row.key) ?? 0;
    const isSelected = selected.has(row.key);
    const hot = activeRow === row.key || (row.dupGroup !== undefined && row.dupGroup === activeDup);
    const classes = ["mx-grid", "mx-row"];
    if (isSelected) classes.push("is-selected");
    if (hot) classes.push("is-hot");
    const open = expanded === row.key && row.detail !== undefined;
    if (open) classes.push("is-open");
    const selectable = row.selectDisabledReason === undefined;
    const detailId = `${drawerId}-d${r}`;
    // 生效范围格的 `修改`（行内悬停键）：悬停这一格才出；没有鼠标悬停时跟着键盘焦点 / 右键菜单所在的行
    const placeKeyShown = hover
      ? hover.row === row.key && hover.col === PLACE_COL
      : activeRow === row.key;
    // 存放位置格的 `打开 ↗`（#576）：同上，悬停这一格才出
    const revealShown =
      row.reveal !== undefined &&
      (hover ? hover.row === row.key && hover.col === LOCATION_COL : activeRow === row.key);
    const nameFocused = focus.r === r && focus.c === NAME_COL;
    // 右键菜单（D18）：只作加速器，每一项在界面上都另有入口；不改变勾选
    const menuItems = (el: HTMLElement): ContextMenuItem[] => [
      ...(row.detail !== undefined
        ? [
            {
              label: open ? t("skills.matrix.collapseDetail") : t("skills.matrix.expandDetail"),
              run: () => toggleDetail(row.key),
            },
          ]
        : []),
      "separator",
      ...(row.menu?.(el) ?? []),
    ];

    return (
      <div key={row.key} className="mx-rowgroup">
        <div
          data-row={row.key}
          // 行悬停钩子：勾选框进「手靠近」态、名字后的拉手出现（组件层 ui.css）
          data-checkrow=""
          data-drawer-row=""
          className={classes.join(" ")}
          style={gridStyle}
          onMouseEnter={() => setHover({ row: row.key, col: null })}
          onMouseLeave={() => setHover(null)}
          // `⌘` 点行＝加选 / 去掉这一行（DESIGN「勾选框」）：点在格子、名字上也是，不再执行格子自己的动作；
          // 不带 ⌘ 时点行的其余地方不勾选（表格里勾选只经由行首那颗框）
          onClickCapture={(e) => {
            if (!(e.metaKey || e.ctrlKey)) return;
            e.preventDefault();
            e.stopPropagation();
            if (!selectable) return;
            shift.current = false;
            toggleRow(row);
          }}
          onContextMenu={(e) => {
            const el = e.currentTarget;
            contextMenuHandler(() => menuItems(el), {
              onOpen: () => setMenuRow(row.key),
              onClose: () => setMenuRow((prev) => (prev === row.key ? null : prev)),
            })(e);
          }}
        >
          <div
            className="mx-row__check"
            onClickCapture={(e) => {
              shift.current = e.shiftKey;
            }}
          >
            {row.selectDisabledReason !== undefined ? (
              <Checkbox
                checked={false}
                label={t("skills.matrix.checkRow", { name: row.name })}
                disabledReason={row.selectDisabledReason}
              />
            ) : (
              <Checkbox
                checked={isSelected}
                label={t("skills.matrix.checkRow", { name: row.name })}
                onChange={() => toggleRow(row)}
              />
            )}
          </div>
          {/* 名字 ×2 ›：名称格放名字、记号与拉手，名字左沿紧贴勾选框。拉手跟在名字与记号之后，
              悬停这一行（或键盘焦点在这一行）才出、拉开的常显；行内的动作都在抽屉里。
              列宽不够时名字先截断，记号与拉手留在省略号后 */}
          <div className="mx-row__name">
            {/* 名字也是这一行的键盘落点（方向键从第一格再往左）：空格加选、回车拉开抽屉；鼠标点名字拉开抽屉 */}
            <span
              className={`mx-name${row.detail !== undefined ? " is-toggle" : ""}`}
              role="button"
              data-cell={`${r}:${NAME_COL}`}
              tabIndex={nameFocused ? 0 : -1}
              aria-label={
                row.detail !== undefined
                  ? open
                    ? t("skills.matrix.rowAriaOpen", { name: row.name })
                    : t("skills.matrix.rowAriaClosed", { name: row.name })
                  : t("skills.matrix.rowAriaPlain", { name: row.name })
              }
              aria-expanded={row.detail !== undefined ? open : undefined}
              onFocus={() => setFocus({ r, c: NAME_COL })}
              onClick={row.detail !== undefined ? () => toggleDetail(row.key) : undefined}
              onKeyDown={(e) => {
                if (e.key === " ") {
                  e.preventDefault();
                  if (!selectable) return;
                  shift.current = e.shiftKey;
                  toggleRow(row);
                } else if (e.key === "Enter" && row.detail !== undefined) {
                  e.preventDefault();
                  toggleDetail(row.key);
                }
              }}
            >
              {row.name}
            </span>
            {row.mark !== undefined ? (
              // 记号是纯文字，点它与点名字一样拉开抽屉（键盘走名字上的回车或拉手）
              <span
                className="mx-mark"
                onClick={row.detail !== undefined ? () => toggleDetail(row.key) : undefined}
              >
                {row.mark}
              </span>
            ) : null}
            {row.alwaysAction !== undefined ? (
              // 常显的键（有更新）紧跟名字与记号、在拉手之前
              <RowActionSlot always>{row.alwaysAction}</RowActionSlot>
            ) : null}
            {/* 拉手排在名字与记号之后（间 6）；没有抽屉的行不占位。读屏顺序：名字 → 记号 → 展开详情 */}
            {row.detail !== undefined ? (
              <span className="mx-handle">
                <DrawerHandle
                  open={open}
                  onToggle={() => toggleDetail(row.key)}
                  label={t("skills.matrix.detailOf", { name: row.name })}
                  controls={detailId}
                />
              </span>
            ) : null}
            {row.hoverAction !== undefined && !open && activeRow === row.key ? (
              <RowActionSlot>{row.hoverAction}</RowActionSlot>
            ) : null}
          </div>
          {placeLabel !== undefined ? (
            // 位置名放不下时截断，完整值在提示框里
            <div
              className="mx-row__place"
              onMouseEnter={() => setHover({ row: row.key, col: PLACE_COL })}
              onMouseLeave={() => setHover({ row: row.key, col: null })}
            >
              <Tooltip fit="shrink" content={row.place ?? ""} context="table">
                <span className="mx-place" tabIndex={-1}>
                  {row.place ?? ""}
                </span>
              </Tooltip>
              {/* 行内悬停键（DESIGN「行内悬停键」）：值照常在、放不下截断，键跟在后面不缩；
                  键按下的 click 冒泡到这一层，拿它当触发处（Button 的 onClick 不带事件） */}
              {row.placeAction && placeKeyShown
                ? (() => {
                    const action = row.placeAction;
                    const off = action.blocked?.();
                    return (
                      <span
                        className="mx-placekey"
                        onClick={off ? undefined : (e) => action.onOpen(e.currentTarget)}
                      >
                        {off ? (
                          <Button size="compact" disabled disabledReason={off}>
                            {action.label}
                          </Button>
                        ) : (
                          <Tooltip content={action.tip} context="table">
                            <Button size="compact">{action.label}</Button>
                          </Tooltip>
                        )}
                      </span>
                    );
                  })()
                : null}
            </div>
          ) : null}
          {locationLabel !== undefined ? (
            // 存放位置（#503）：写名字，同名的三段放不下先截 tail、再截区分片段，应用名不截（#576）；悬停出名字 + 完整
            // 路径的提示框。悬停这一格时名字后跟 `打开 ↗`（行内悬停键，#576），打开的是这一行的 skill 文件夹
            <div
              className="mx-row__place mx-row__location"
              onMouseEnter={() => setHover({ row: row.key, col: LOCATION_COL })}
              onMouseLeave={() => setHover({ row: row.key, col: null })}
            >
              {row.origin.path !== undefined ? (
                <OriginLabel
                  label={row.origin.label}
                  path={row.origin.path}
                  parts={
                    row.origin.parts && layout.location !== null
                      ? fitTail(row.origin.parts, layout.location)
                      : row.origin.parts
                  }
                  revealShown={false}
                  onReveal={noop}
                />
              ) : (
                <span className="mx-place">{row.origin.label}</span>
              )}
              {revealShown && row.reveal ? (
                <RevealLink path={row.reveal.path} onReveal={row.reveal.onReveal} />
              ) : null}
            </div>
          ) : null}
          {columns.map((col, c) => {
            const view = row.cells[col.id] ?? null;
            const key = cellKey(row.key, col.id);
            const focused = focus.r === r && focus.c === c;
            // 格子下方浮起的忙碌一句（BusySlot float）在 React 树里是这一格的子孙，但它不接指针，进不了这一格
            const enter = () => {
              setHover({ row: row.key, col: col.id });
              armTip(key);
            };
            const busyHere = cellBusy?.rowKey === row.key && cellBusy.columnId === col.id;
            const played = flashing.get(key);
            const flashed = played !== undefined && view?.dot === played.to;
            const delay = flashed ? played.delay : 0;
            return (
              <div
                key={col.id}
                data-col={col.id}
                data-cellkey={key}
                className="mx-cell"
                // 刚写入的格：实心从中心长出来 / 缩回（ui 的公开钩子），批量时按行错开；播完由上面的计时摘掉
                data-flash={flashed ? "" : undefined}
                style={colStyle(
                  c,
                  delay > 0
                    ? ({ ["--flash-delay" as string]: `${delay}ms` } as CSSProperties)
                    : undefined,
                )}
                onMouseEnter={enter}
                onMouseLeave={() => {
                  setHover({ row: row.key, col: null });
                  dropTip();
                }}
                // 格子本身就是开关，没有第二个动作：右键不出菜单（DESIGN「右键菜单」）
                onContextMenu={(e) => e.stopPropagation()}
              >
                {view === null ? (
                  <span
                    className="mx-cellbtn is-inert"
                    data-cell={`${r}:${c}`}
                    tabIndex={focused ? 0 : -1}
                    role="img"
                    aria-label={t("skills.matrix.noSlotAria", { row: row.name, column: col.name })}
                    onFocus={() => {
                      setFocus({ r, c });
                      armTip(key);
                    }}
                    onBlur={dropTip}
                  >
                    <StateDot dot="none" label={t("skills.matrix.noSlot")} />
                  </span>
                ) : (
                  // 点格之后真要等的（拆开）：过了门槛，格子下方浮起刻度 + 一句（靠右沿的列右对齐，不越过表格右沿）
                  <BusySlot
                    mode="float"
                    busy={busyHere}
                    label={busyHere ? cellBusy.label : ""}
                    align={c === columns.length - 1 ? "end" : "center"}
                  >
                    {/* 提示框一行动词，格子正上方 6（第一行放下方；往上会钻到吸顶区底下时也翻到下方）；
                        快捷键 ` · 空格` 只在键盘焦点唤起时写。何时出由表自己数（armTip / pinTip） */}
                    <Tooltip
                      content={
                        view.tipDetail || view.tipPath ? (
                          <>
                            {view.tip}
                            <br />
                            <span className="mx-tipdetail">
                              {view.tipPath ? view.tipPath.node : view.tipDetail}
                            </span>
                          </>
                        ) : (
                          view.tip
                        )
                      }
                      context="table"
                      open={tip === key}
                      ceiling
                      placement={r === 0 ? "bottom" : "top"}
                      shortcut={view.clickable ? t("skills.matrix.spaceKey") : undefined}
                    >
                      <StateDotButton
                        className={`mx-cellbtn${view.clickable ? "" : " is-inert"}`}
                        data-cell={`${r}:${c}`}
                        tabIndex={focused ? 0 : -1}
                        aria-label={
                          view.blank
                            ? t("skills.matrix.cellAriaBlank", {
                                row: row.name,
                                column: col.name,
                                tip: view.tip,
                              })
                            : view.tipDetail || view.tipPath
                              ? t("skills.matrix.cellAriaDetail", {
                                  row: row.name,
                                  column: col.name,
                                  dot: dotText[view.dot],
                                  tip: view.tip,
                                  detail: view.tipPath ? view.tipPath.text : (view.tipDetail ?? ""),
                                })
                              : t("skills.matrix.cellAria", {
                                  row: row.name,
                                  column: col.name,
                                  dot: dotText[view.dot],
                                  tip: view.tip,
                                })
                        }
                        onFocus={() => {
                          setFocus({ r, c });
                          armTip(key);
                        }}
                        onBlur={dropTip}
                        onClick={() => {
                          if (cellPress(view) === "explain") {
                            pinTip(key);
                            return;
                          }
                          dropTip();
                          onCell(row.key, col.id);
                        }}
                      >
                        {view.blank ? null : (
                          <StateDot
                            dot={view.dot}
                            hoverable={view.clickable && !view.pending}
                            muted={view.pending}
                            checkedRow={isSelected}
                            label={dotText[view.dot]}
                            link={dotWords === "skill"}
                          />
                        )}
                      </StateDotButton>
                    </Tooltip>
                  </BusySlot>
                )}
              </div>
            );
          })}
        </div>
        {/* 行详情抽屉：左沿对齐名字（复选列 + 拉手列之后）、右沿让出 agent 列（要并排几份值的铺到最后一列，
            只让出尾列）；Esc 收起 */}
        {row.detail !== undefined ? (
          <Drawer
            open={open}
            id={detailId}
            inset={{
              start: CHECK_W,
              end: row.detailWide ? WIDE_DETAIL_END : agentsW,
            }}
          >
            <div className="mx-detail">{row.detail}</div>
          </Drawer>
        ) : null}
      </div>
    );
  };

  return (
    <div
      className="mx"
      ref={rootRef}
      style={{ ["--mx-w" as string]: `${width}px` } as CSSProperties}
    >
      <LocationActions
        filterText={filterText}
        onFilterText={onFilterText}
        actions={headActions}
        inputRef={filterRef}
        enabled={shortcuts}
      />
      {/* bar 插槽吸在页面头下；表格上距在这一块的下内边距里。没有内容时整行不出，只留上下距 */}
      <div className="mx-bar" ref={barRef}>
        {bar}
      </div>
      {/* 新手提示条的插槽：bar 插槽下、表头上，随页面滚走（不吸顶） */}
      {hint ? <div className="mx-hint">{hint}</div> : null}
      <div
        className="mx-panel"
        ref={panelRef}
        // 面板宽（浮起的提示小窗夹在它里面）；表格按内容定宽（`matrixLayout`），格宽写在各格上（Matrix.css `--mx-col-w`）
        style={{ width }}
      >
        {/* 列头连同结构线与选择行吸顶，紧贴 bar 插槽下面；与表身同宽，右边的空白里不画结构线。
            一行都没有、调用方说不要表头时不画（#612） */}
        {bareEmpty && flat.length === 0 ? null : (
          <div
            className="mx-headwrap"
            ref={headRef}
            style={{ ...tableStyle, top: `calc(var(--mx-top) + ${barH}px)` }}
          >
            {header}
            {selRow}
          </div>
        )}
        {selProbe}
        {nameProbe}
        <div
          className="mx-body"
          ref={bodyRef}
          style={tableStyle}
          onKeyDown={onBodyKey}
          onFocus={() => {
            // 行带只跟随键盘焦点：鼠标点过的格子留着焦点，但鼠标移开后不该再亮着。
            // 键盘焦点看 inputModality，不看 `:focus-visible`（CLAUDE.md）
            setFocusWithin(keyboardModality());
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false);
          }}
        >
          {flat.map(renderRow)}
        </div>
        {flat.length === 0 && empty ? <div className="mx-empty">{empty}</div> : null}
      </div>
      {/* 浮起的提示小窗（DESIGN「反馈的两种形态」）：挂在表的最外层、按锚点定位，不挂进格 / 行里——
          挂进去的话，悬停小窗会被当成悬停那一格（行带、格子提示框跟着出来） */}
      {keyToast ? (
        <FloatingToast
          key={`key:${keyToastKey}`}
          anchor={keyAnchor(keyToast.keyId)}
          bounds={panelBounds}
        >
          {keyToast.node}
        </FloatingToast>
      ) : null}
      {cellBusy && cellBusyShown ? null : cellNotice ? ( // 单格真要等（过了门槛）：格子下方已浮起在忙的那一句（格子里的 BusySlot），结果出来之前不出别的
        // 单格：成功与失败同一个位置（格子正下方），一次只一条，失败优先
        <FloatingToast
          key={`notice:${cellNotice.rowKey}:${cellNotice.columnId}:${cellNotice.text}`}
          anchor={cellAnchor(cellNotice.rowKey, cellNotice.columnId)}
          bounds={panelBounds}
        >
          {cellNotice.failure ? (
            <Toast kind="cannot" {...cellNotice.failure} onDismiss={onDismissCellNotice} />
          ) : (
            <Toast kind="cannot" message={cellNotice.text} onDismiss={onDismissCellNotice} />
          )}
        </FloatingToast>
      ) : cellToast && !cellToast.coach ? (
        <FloatingToast
          key={`cell:${cellToast.id}`}
          anchor={cellAnchor(cellToast.rowKey, cellToast.columnId)}
          bounds={panelBounds}
        >
          {cellToast.node}
        </FloatingToast>
      ) : null}
      {/* 引导气泡兼任单格提示条的那一次（#488，第一次建软链接）：一直挂着、只切 open——status 区先在，句子后填，
          读屏才读得到。指着那一格（目标正下方 10，夹在面板左右沿之内）；失败与在忙的那一句优先 */}
      <Coach
        open={Boolean(coachToast) && !cellNotice && !(cellBusy && cellBusyShown)}
        anchor={coachToast ? cellAnchor(coachToast.rowKey, coachToast.columnId) : null}
        bounds={panelBounds}
        onDismiss={coachToast?.coach?.dismiss ?? noop}
        onPlaced={coachToast?.coach?.placed}
        onMissed={coachToast?.coach?.missed}
      >
        {coachToast?.node}
      </Coach>
      {rowToast ? (
        <FloatingToast
          key={`row:${rowToastKey}`}
          align="start"
          anchor={rowToast.at ? () => rowToast.at : rowAnchor(rowToast.rowKey)}
          bounds={panelBounds}
        >
          {rowToast.node}
        </FloatingToast>
      ) : null}
    </div>
  );
}

/// 同一个对象同一个号，换了对象号加一（渲染里读写 ref：同一个值重渲染多少次都得同一个号）
function useIdentityKey(value: unknown): number {
  const ref = useRef<{ value: unknown; n: number }>({ value, n: 0 });
  if (ref.current.value !== value) ref.current = { value, n: ref.current.n + 1 };
  return ref.current.n;
}

const rootOf = (probe: HTMLElement) => probe.closest(".mx");
const rowEl = (probe: HTMLElement, rowKey: string) =>
  rootOf(probe)?.querySelector(`.mx-row[data-row="${CSS.escape(rowKey)}"]`);
/// 浮起的提示小窗水平夹在面板左右沿之内
const panelBounds = (probe: HTMLElement) => rootOf(probe)?.querySelector(".mx-panel");

/// 批量：选择行里被按的那一点所在的列（居中于该列；靠右沿时右对齐，由 placeToast 夹进面板）。
/// 选择行已经收起（取消了勾选之后再 ⌘Z）：退到同一列的列头下（「所有 agent」退到名称列头），
/// 结果仍出在那一列上，不落底部居中、也不因为找不到锚点而看不见
const keyAnchor = (keyId: string) => (probe: HTMLElement) => {
  const root = rootOf(probe);
  return (
    root?.querySelector(`.mx-keywrap[data-key="${CSS.escape(keyId)}"]`) ??
    (keyId === "all"
      ? root?.querySelector(".mx-head__name")
      : root?.querySelector(`.mx-head__col[data-col="${CSS.escape(keyId)}"]`))
  );
};

/// 单格：被点的那一格
const cellAnchor = (rowKey: string, columnId: string) => (probe: HTMLElement) =>
  rowEl(probe, rowKey)?.querySelector(`.mx-cell[data-col="${CSS.escape(columnId)}"]`);

/// 一行的结果浮在该行下方：上下沿取整行，左沿取名字那一格（勾选列之后）
const rowAnchor = (rowKey: string) => (probe: HTMLElement) => {
  const row = rowEl(probe, rowKey);
  const name = row?.querySelector(".mx-row__name");
  if (!row || !name) return row;
  const r = row.getBoundingClientRect();
  const n = name.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, left: n.left, right: r.right };
};
