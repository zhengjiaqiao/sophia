import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { reasonBeyond } from "../backendError.ts";
import { t, tn } from "../i18n.ts";
import { BusySlot } from "./BusySlot.tsx";
import type { FallbackFocus } from "./BusySlot.tsx";
import { Button, IconButton } from "./Button.tsx";
import { Details } from "./Details.tsx";
import { FadeViewport, useEdgeFades } from "./EdgeFade.tsx";
import { FOCUSABLE, Veil, cycleFocus, focusWasInside } from "./FloatingLayer.tsx";
import { IconChevronDown, IconTriangleAlert, IconClose } from "./icons.tsx";
import { motionMs } from "./motion.ts";
import { TipLines, Tooltip } from "./Tooltip.tsx";

/// 灰面板（DESIGN-components「灰面板 NoticePanel」）：嵌在页面里、**不会自己走**的一句。
/// 放在机面里的 `surface` 灰面板（`face` 12 圆角、无边无投影），一句 + 至多两颗默认键（紧凑 24，纸面在灰上
/// 读得出是一颗键）。大面积不用墨——一整条黑太重。原来的新手提示条 `HintStrip` 并进来了（2026-10-04 产品负责人：
/// 「NoticePanel 和 HintStrip 是不是可以合并？」），**意思只靠两端分**：
/// - 左端 `!`（`mark`，默认有）：要你注意。画成红色三角（`IconTriangleAlert`，`bad`；全应用唯一的异常记号，
///   2026-10-12 #513）。两类只靠右端 × 分：**出错类**（那条链路此刻不通、或一件待办）不能关，问题解决自动收起
///   （某次操作的失败原因挂在行下，照旧可以先关掉）；**冲突类**（同名原件：同一个生效范围里同名的只能用上一份）能关。有新版本的左端是 `mark="new"`：8 的 `new` 蓝点，
///   居中放在与 `!` 同宽的 16 里（#407）
/// - 没有 `!`：一次性说明（第一次来时说这里怎么用）
/// - 右端 ×（`onClose`）：能关；没有 × 的不能关。× 的提示框（`dismissTitle`）默认：有 `!` 的写「关闭」，
///   没有 `!` 的写「知道了，不再提示」
/// 与提示条的区别：提示条是某次操作的结果、浮起、会自己走；灰面板嵌在页面里，不自己走。
///
/// 一个组件三种范围（`scope`），意思相同、只差放在哪（原来的 `ErrorBanner` 就是 `scope="app"`）：
/// - `app` 应用级：机面顶上、页面头之上，满内容宽；主句 15 `ink` + 可选第二行 `detail` 13 `ink-mute`，内边距 12 16
/// - `section` 节：**占满所在容器的宽**（块级 flex、`align-self: stretch`）：放进哪一块就铺满哪一块，宽由容器定、
///   组件不自己限宽；键被推到右端控件列，主句占满中间、放不下折行。一次性说明都用这一档（宽 776，左沿对齐表格）
/// - `row` 行（默认）：挂在某一行下面，宽随内容
/// `section` / `row` 同一套量：13 号字、内边距 8 12、最矮 40（键 24 + 上下 8）。
///
/// 原因（`reason`）跟在主句后同一行写出（`ink-mute`），写全，放不下就折行——只对行下、节里的灰面板。
/// **每页顶部的提示始终一行**（`oneLine`，#418）：主句只说结果、写短；原因与补充（名单）进停在句子上出的提示框，
/// 窗口窄时主句末尾截断「…」、悬停看全文。
/// 技术原文（`technical` + `onCopy`，spec 2026-10-04-local-diagnostics R13）：左端的 `!` 就是入口——做成图标键
/// （`Details`，2026-10-06 方案 D），停上去或点一下浮起悬浮卡；面板里不展开、键区不多一颗键，句子照旧是字。
/// 出错的灰面板除了 `详情` 还要给一条往前走的路（再试一次、修复、打开文件……），不能只有 `详情`。
/// 正在执行（`busy`）：键先锁住，过了 0.3 秒门槛原位换成忙碌刻度 + 这一句（`BusySlot`），不再出两颗键；
/// 只锁其中一颗时给那颗键自己的 `busy`。
///
/// **进出**（给了 `open`，一次性说明的用法）：淡入淡出 + 高度 0 ↔ 自身高度，`--dur-drawer` `--ease-mech`，推动下方内容；
/// 减少动效时即时。**上下外距 16 由组件自带**，收起时与高度一起滑回 0；`flush`：上方的间距归宿主，只带下外距 16——
/// 宿主据根上的 `data-hint="open"`（展开态，与高度动画同一帧）写 `:has(> [data-hint="open"])`，页面不认内部类。
/// **每页顶部的提示排一个队**（`useNoticeQueue`，#418）：一次只露最上面一条，后面的露一两道薄边、不露字；
/// 薄边下沿右端「还有 N 条 ˅」，点一下浮起一层列出全部（`NoticeQueueMore`，#579）。按重要和紧急程度排：
/// 出错类 → 冲突类 → 有新东西 → 一次性说明；最近一次打开 `只看这些`、或在浮层里按过键的那条提到最前。
/// 挂在某一行下面的不进队。
/// 何时出由调用方定（新手提示走 `src/hints.ts` 的 `useHint`），这里只管长相与进出。

export type NoticeScope = "app" | "section" | "row";

export interface NoticePanelAction {
  label: string;
  onClick: () => void;
  /// 给了就禁用，原因进提示框（按下当即出）
  disabledReason?: string;
  /// 点下去之后在等：只锁这一颗，过了 0.3 秒门槛原位换成忙碌刻度 + 这一句（`正在更新`，见 `BusySlot`）
  busy?: string;
  /// 这颗键会离开 Sophia（`打开文件 ↗`）：画成浅键，末尾自带 `↗`（DESIGN「按钮」浅键＝离开 Sophia；灰面板里键面换 paper）
  leave?: boolean;
  /// 悬停说清按下做什么（`修复` → 把哪一处写回哪个文件）；禁用期间让给原因
  tip?: string;
}

export interface NoticePanelProps {
  /// 放在哪：`app` 应用级 / `section` 一节里 / `row` 一行下（默认）
  scope?: NoticeScope;
  /// 一句：后果（`改动要重启 Codex 才生效`）或说明（只说用户此刻不确定的事）。动词 600 用 <b> 包；路径用等宽包一层再传进来
  message: ReactNode;
  /// 原因（`端口 47328 被别的程序占着`）：跟在主句后同一行，`ink-mute`，写全、可折行。
  /// 与主句一字不差时不写（后端的失败句常就是主句本身：`ChatGPT 启动失败 · ChatGPT 启动失败`），原文照旧进「!」
  reason?: string;
  /// 第二行（`app` 用）：`ink-mute` 的补充说明，另起一行
  detail?: ReactNode;
  /// 默认键，紧凑 24（`再试一次` `重启路由` `只看这些`）
  action?: NoticePanelAction;
  /// 可选的第二颗键（`稍后` `全部更新`）：同样是默认键紧凑 24——应用内能点的一律默认键
  secondary?: NoticePanelAction;
  /// 技术原文（请求、状态码、返回的错误；调用方已去隐私）：给了（连同 `onCopy`）左端的 `!` 才是入口
  technical?: string;
  /// `详情` 浮层里的 `复制详情`：调用方先去隐私再写剪贴板（组件库不碰 api）
  onCopy?: (text: string) => void | Promise<void>;
  /// 正在执行：`正在接管`（两颗键一起换）
  busy?: string;
  /// 忙完键已经不在了（结果让这块灰面板收起）时焦点落哪（`BusySlot fallbackFocus`）；不给就找最近的 `data-focus-fallback` 祖先
  fallbackFocus?: FallbackFocus;
  /// 左端 `!`（红色三角）：要你注意（默认），出错类与冲突类都给它、只差能不能关。一次性说明给 false；
  /// 有新版本给 `"new"`：一颗 8 的 `new` 蓝点（#407）
  mark?: boolean | "new";
  /// 左端「!」的读屏名：不给时应用级「故障」、别处「要你动手」；冲突类（同名原件，能关、不急）给「要你注意」（#513）
  markLabel?: string;
  /// 要读屏主动念的一句（`role="status"`，挂上之后再填字，换句才再念）。与 `mark` 无关：`!` 默认自带 status，
  /// 蓝点的待办（设置里有新版本、已安装重启）要念就给这个。别把会逐次变的进度放进来——进度在 `busy`，不在 live 区
  announce?: string;
  /// 可关的才给右端 ×（行下失败原因、一次性说明可关；接管 / 修复这类待办不可关，问题解决自动消失）
  onClose?: () => void;
  /// × 的提示框与读屏名。不给：有 `!` 的「关闭」，没有 `!` 的「知道了，不再提示」
  dismissTitle?: string;
  /// 给了就能进出：变 false 时先收起、动画走完再卸下（一次性说明的用法）
  open?: boolean;
  /// 进出时不带上外距（上方的间距归宿主，见上）
  flush?: boolean;
  /// 下面还压着几条（`useNoticeQueue` 的 `below`）：条下露一两道没有内容的薄边（至多两道）。「还有 N 条 ˅」
  /// 不在这里，归队位（`NoticeQueueMore`，#579）
  stacked?: number;
  /// 这一刻是换条引起的进出（`useNoticeQueue` 的 `slot(key)` 一起给）：关掉一条、来了更要紧的一条、有一条被提到最前——
  /// 不走高度动画，原位换、新的一条淡入
  swap?: NoticeSwap;
  /// 队里的哪一条（`slot(key)` 一起给，画成 `data-queue-key`）：浮层里按了键，收起后按页面上同一颗键
  queueKey?: string;
  /// 浮层里的那一份（`NoticeQueueMore` 给）：是用户自己翻出来的，不当 `status` 播报、不念 `announce`
  quiet?: boolean;
  /// 始终一行（每页顶部的提示，#418）：主句放不下末尾截断「…」；原因（`reason`）与补充（`tip`）不跟在句后，
  /// 进停在句子上出的提示框；技术原文照旧在句首 `!` 的悬浮卡
  oneLine?: boolean;
  /// 补充（名单、查找过的文件夹……）：只给 `oneLine`，进提示框
  tip?: ReactNode;
}

/// 队里一条的分量（#418 定稿第 3 条，按重要和紧急程度）：出错类（带 `!`、没有 ×）最前，然后是冲突类（带 `!`、
/// 能关：同名原件，#513），再是有新东西（有新版本），最后是一次性说明（首次扫描、首次进模型页）
export type NoticeTier = "fix" | "conflict" | "news" | "intro";

/// 排进队的一条：`want` 此刻想不想出；`say` 只给要处理的（`fix`）——它的主句，压在下面时经队位的读屏区念出；
/// `filtering`：这一条的 `只看这些` 开着（表格此刻只列它说的那几行）
export interface QueuedNotice {
  key: string;
  want: boolean;
  tier: NoticeTier;
  say?: string;
  filtering?: boolean;
}

const TIER_RANK: Record<NoticeTier, number> = { fix: 0, conflict: 1, news: 2, intro: 3 };

/// 此刻的排队顺序（纯函数）：想出的按分量排、同一分量按登记顺序；被提到最前的（`pinned`，#579）排第一
export function noticeQueueOrder(
  items: ReadonlyArray<QueuedNotice>,
  pinned: string | null,
): string[] {
  const base = items
    .filter((i) => i.want)
    .map((i, n) => ({ key: i.key, rank: TIER_RANK[i.tier] * 1000 + n }))
    .sort((a, b) => a.rank - b.rank)
    .map((i) => i.key);
  return pinned !== null && base.includes(pinned)
    ? [pinned, ...base.filter((k) => k !== pinned)]
    : base;
}

/// 换条的样子：原位淡入（`fade`）；不在换条时 false
export type NoticeSwap = false | "fade";

/// 队里某一条要的那几个参数：最上面那条才展开，才带薄边
export interface NoticeSlot {
  open: boolean;
  stacked: number;
  swap: NoticeSwap;
  queueKey?: string;
  quiet?: boolean;
}

export interface NoticeQueue {
  /// 此刻展开的那一条（队空、或最后一条正在收起时为 null）
  top: string | null;
  /// 压在它下面的条数（「还有 N 条 ˅」）
  below: number;
  /// 压在下面的要处理的那几条的主句（`NoticeQueueLive` 念）；浮层开着时空
  buried: string[];
  /// 此刻想出的全部，按队的顺序（浮层里照这个列）
  order: string[];
  slot: (key: string) => NoticeSlot;
  /// 浮层开着（按了「还有 N 条 ˅」）
  layer: boolean;
  setLayer: (open: boolean) => void;
  /// 提到最前（浮层里按了这一条的键）
  pin: (key: string) => void;
}

/// 每页顶部的提示排一个队（#418 定稿）：一次只露最上面一条，后面的露薄边；「还有 N 条 ˅」浮起一层列出全部（#579）。
/// **提到最前**（#579）：最近一次打开 `只看这些` 的那条（从设置「查看 N 个更新」跳过来时第一帧就在最前）、在浮层里
/// 按过键的那条；关掉筛选不退回（刚点的那一行不当场换成别的），那条不再想出或离开这一页才回到按分量排。
/// 换条时高度不变（都是一行），原位淡入（`swap: "fade"`）；只有队从空到有、从有到空才走高度动画（推动下方内容）。
/// 减少动效时都是即时的。只剩一条时浮层收起
export function useNoticeQueue(items: ReadonlyArray<QueuedNotice>): NoticeQueue {
  const filteringNow = items.filter((i) => i.want && i.filtering).map((i) => i.key);
  const filteringKey = filteringNow.join("\n");
  /// 提到最前的那条：进页时就在筛的那条起步
  const [pinned, setPinned] = useState<string | null>(() => filteringNow[0] ?? null);
  /// 上一次在筛的：只在「刚打开」那一刻提前
  const [filtered, setFiltered] = useState(filteringKey);
  const [layer, setLayer] = useState(false);
  const order = noticeQueueOrder(items, pinned);
  const orderKey = order.join("\n");
  const head = order[0] ?? null;
  const [top, setTop] = useState<string | null>(head);
  /// 队空了、最后一条正在收起：收完（`--dur-drawer`）之前谁都不展开
  const [closing, setClosing] = useState(false);
  /// 这一刻是换条引起的进出
  const [swap, setSwap] = useState<NoticeSwap>(false);
  useEffect(() => {
    if (filteringKey === filtered) return;
    const before = filtered === "" ? [] : filtered.split("\n");
    const fresh = filteringNow.find((k) => !before.includes(k));
    if (fresh !== undefined) setPinned(fresh);
    setFiltered(filteringKey);
    // filteringNow 由 filteringKey 定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteringKey, filtered]);
  useEffect(() => {
    // 提到最前的那条不再想出：回到按分量排
    if (pinned !== null && !order.includes(pinned)) setPinned(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderKey, pinned]);
  useEffect(() => {
    if (layer && order.length < 2) setLayer(false);
  }, [layer, order.length]);
  useEffect(() => {
    if (top === head) return;
    if (top !== null && head !== null) {
      setSwap(motionMs("--dur-drawer") > 0 ? "fade" : false);
      setTop(head);
      return;
    }
    if (top !== null) {
      // 队空了：收起；减少动效时即时
      setTop(null);
      setClosing(motionMs("--dur-drawer") > 0);
      return;
    }
    if (!closing) setTop(head);
  }, [top, head, closing]);
  useEffect(() => {
    if (!closing) return;
    const t = window.setTimeout(() => setClosing(false), motionMs("--dur-drawer"));
    return () => window.clearTimeout(t);
  }, [closing]);
  useEffect(() => {
    if (!swap) return;
    const t = window.setTimeout(() => setSwap(false), motionMs("--dur-drawer"));
    return () => window.clearTimeout(t);
  }, [swap]);
  const below = top === null ? 0 : order.length - 1;
  const buried = layer
    ? []
    : items
        .filter((i) => i.want && i.tier === "fix" && i.key !== top && i.say)
        .map((i) => i.say as string);
  return {
    top,
    below,
    buried,
    order,
    slot: (key) => ({
      open: top === key,
      stacked: top === key ? below : 0,
      swap,
      queueKey: key,
    }),
    layer,
    setLayer,
    pin: setPinned,
  };
}

/// 队位的读屏区（页面把它放在队的旁边，一直挂着）：压在下面、看不见的要处理的那几条（带 `!` 的问题），
/// 出现时也要被念到——最上面那条自己是 `status`，压着的不在 DOM 里。挂上之后再填字，进页时也念一次
export function NoticeQueueLive({ say }: { say: ReadonlyArray<string> }) {
  const text = say.join("\n");
  const [shown, setShown] = useState("");
  useEffect(() => setShown(text), [text]);
  return (
    <span className="ss-noticequeue__live" role="status">
      {shown.split("\n").map((line, i) => (line ? <span key={i}>{line}</span> : null))}
    </span>
  );
}

/// `announce` 该填进读屏区的字：挂上时的第一句不念（进页面不打扰），之后文字变了才念
export function announcedText(first: string, text: string): string {
  return text === first ? "" : text;
}

/// `announce` 的读屏区：看不见，只在状态变化时念一次
function Announce({ text }: { text: string }) {
  const first = useRef(text);
  return (
    <span className="ss-noticequeue__live" role="status">
      {announcedText(first.current, text)}
    </span>
  );
}

/// 一行的主句（`oneLine`，#418 定稿第 5 条）：放不下时末尾截断成「…」；停在句子上出提示框——
/// 补充（名单、原因，`more`）一直在里面，截断时连全文一起。没有补充又没被截断就没有提示框
function LineMessage({ message, more }: { message: ReactNode; more?: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setClipped(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [message]);
  const content = clipped ? more ? <TipLines main={message} detail={more} /> : message : more;
  return (
    <Tooltip content={content} fit="grow" focusable={more !== undefined}>
      <span ref={ref} className="ss-noticepanel__message ss-noticepanel__message--line">
        {message}
      </span>
    </Tooltip>
  );
}

/// 进出：在不在 DOM 里（收起动画期间仍在）、展开态（先以收起态挂上，再加上它，过渡才有起点）。
/// 不进出的（没给 `open`）一直在、一直展开，不走这两步
function useSlide(open: boolean, enabled: boolean) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!enabled) return;
    if (open) {
      setMounted(true);
      return;
    }
    setShown(false);
    // 收起动画走完再卸：时长与 ui.css 同取 `--dur-drawer`（减少动效时是 0，即时卸）
    const ms = motionMs("--dur-drawer");
    if (ms === 0) {
      setMounted(false);
      return;
    }
    const t = window.setTimeout(() => setMounted(false), ms);
    return () => window.clearTimeout(t);
  }, [open, enabled]);

  // 收起态已写进 DOM、还没画出来：量一次让它落进样式，再展开（不靠 requestAnimationFrame，窗口在后台时它会停）
  useLayoutEffect(() => {
    if (!enabled || !open || !mounted || shown) return;
    ref.current?.getBoundingClientRect();
    setShown(true);
  }, [enabled, open, mounted, shown]);

  return { mounted, shown, ref };
}

/// `oneLine` 的提示框里放什么：原因与补充各一段（都没有就没有）
function lineMore(reason: string | undefined, tip: ReactNode): ReactNode {
  if (!reason) return tip ?? undefined;
  if (tip === undefined || tip === null) return reason;
  return <TipLines main={reason} detail={tip} />;
}

/// 浮层里按了一条的键：浮层收起、那条提到最前，再按页面上同一颗键（`press`）
interface QueuedPress {
  key: string;
  label: string;
  host: HTMLElement;
}

/// 浮层的位置：顶对齐最上面那条（纸面内边距 8 让回去，第一条不跳），最高到窗口底下 16（机面下沿 10 + 留白）
interface LayerPlace {
  top: number;
  maxHeight: number;
}

/// 「还有 N 条 ˅」与它打开的浮层（#579，取代 #535 的拉绳）。页面把它放在队的后面、与各条提示同一个父元素（宿主）。
/// - 键：句末补充式（同设置 `未安装的 32 个 ›`）：14 `ink-mute` 字 + 6 + 10 线形箭头 ›，整句一颗键；在最下面那道薄边下右端
/// - 浮层：小浮层的纸面（`ss-layer`），盖在队的原位、列出全部（第一条不跳），背后整窗一层淡遮罩（`ss-veil`）；
///   放不下在纸里滚动、边缘渐隐。每一条由页面 `render(key, slot)` 再画一份（`quiet`）
/// - 按浮层里一条的键＝浮层收起、那条提到最前，再在页面上按同一颗键（像从一叠里抽出一张：结果锚在页面上那颗键下，
///   `只看这些` 筛的表格不被遮罩挡着）；× 只关那一条、浮层留着，剩一条时浮层收起
/// - 点外面、Esc 收起；Tab 只在浮层里转；收起后焦点回到这颗键（它不在了就落到最上面那条的第一颗键）
/// 压着的不到一条、或最上面那条不在这个宿主里（`keys`：这里放了哪几条；Skills 表格为空时页面上同时有表格上方与
/// 空态两个队位）时不画
export function NoticeQueueMore({
  queue,
  keys,
  render,
}: {
  queue: Pick<NoticeQueue, "top" | "below" | "order" | "layer" | "setLayer" | "pin">;
  keys: ReadonlyArray<string>;
  render: (key: string, slot: NoticeSlot) => ReactNode;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fade = useEdgeFades(scrollRef);
  const id = useId();
  const [place, setPlace] = useState<LayerPlace | null>(null);
  const [press, setPress] = useState<QueuedPress | null>(null);
  const shown = queue.below >= 1 && queue.top !== null && keys.includes(queue.top);
  const open = shown && queue.layer;
  const { setLayer, pin } = queue;
  /// 宿主：各条提示与这一行的父元素（浮层按它定位）
  const host = () => rowRef.current?.parentElement ?? null;

  // 摆位置：每次打开量一次（宿主里第一条展开的提示在哪、离窗口底多远）
  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const h = host();
    if (!h) return;
    const first = h.querySelector<HTMLElement>(":scope > .ss-noticepanel-slide.is-open");
    const top = (first?.offsetTop ?? 0) - 8;
    const room = window.innerHeight - h.getBoundingClientRect().top - top - 26;
    setPlace({ top, maxHeight: Math.max(160, room) });
  }, [open]);

  // 开着：焦点放进去；点外面、Esc 收起；Tab 只在浮层里转
  useEffect(() => {
    if (!open || place === null) return;
    const layer = layerRef.current;
    if (!layer) return;
    if (!layer.contains(document.activeElement)) {
      layer.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
    }
    const btn = btnRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        const items = Array.from(layer.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
          (el) => el.tabIndex >= 0,
        );
        const next = cycleFocus(
          items.length,
          items.indexOf(document.activeElement as HTMLElement),
          event.shiftKey,
        );
        if (next >= 0) {
          event.preventDefault();
          event.stopPropagation();
          items[next].focus({ preventScroll: true });
        }
        return;
      }
      if (event.key !== "Escape") return;
      // 捕获阶段接走：不让页面把 Esc 当成清除选择
      event.stopPropagation();
      event.preventDefault();
      const giveBack = btn !== null && focusWasInside(document.activeElement, layer, btn);
      setLayer(false);
      if (giveBack) btn.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (layer.contains(target) ||
          btn?.contains(target) ||
          (target instanceof Element && target.closest(".ss-floattoast,.ss-tip") !== null))
      ) {
        return;
      }
      setLayer(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, place, setLayer]);

  // 浮层里关掉一条：被按的 × 随那一条走了，焦点留在浮层里（第一颗能聚焦的）
  const count = queue.order.length;
  useEffect(() => {
    const layer = layerRef.current;
    if (!open || !layer || layer.contains(document.activeElement)) return;
    if (document.activeElement === document.body) {
      layer.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
    }
  }, [open, count]);

  // 浮层收起后焦点还在空处（关到只剩一条、浮层随之收起）：回到这颗键，它不在了就落到最上面那条的第一颗键
  const [wasOpen, setWasOpen] = useState(false);
  useEffect(() => {
    if (open === wasOpen) return;
    setWasOpen(open);
    if (open || press !== null || document.activeElement !== document.body) return;
    const target =
      btnRef.current ??
      host()?.querySelector<HTMLElement>(`.ss-noticepanel-slide.is-open ${FOCUSABLE}`);
    target?.focus({ preventScroll: true });
  }, [open, wasOpen, press]);

  // 浮层收起之后，在页面上按同一颗键（那条已提到最前、展开）。面板展开要一两次渲染，找不到就稍后再找
  useEffect(() => {
    if (press === null || queue.layer) return;
    let tries = 0;
    let timer = 0;
    const find = () => {
      const key = press.host.querySelector<HTMLElement>(
        `[data-queue-key="${CSS.escape(press.key)}"] [data-hint-action="${CSS.escape(press.label)}"] button`,
      );
      if (key || ++tries > 20) {
        setPress(null);
        key?.focus({ preventScroll: true });
        key?.click();
        return;
      }
      timer = window.setTimeout(find, 16);
    };
    find();
    return () => window.clearTimeout(timer);
  }, [press, queue.layer]);

  // 浮层里一条的键：不在浮层里做，收起后在页面上按同一颗（× 照常在浮层里关那一条）
  const onClickCapture = (event: ReactMouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLElement>(".ss-noticepanel__actions button");
    const item = button?.closest<HTMLElement>("[data-queue-key]");
    const label = button?.closest<HTMLElement>("[data-hint-action]")?.dataset.hintAction;
    const h = host();
    if (!button || !item || !label || !h) return;
    if (button.matches(":disabled, [aria-disabled='true']")) return;
    event.preventDefault();
    event.stopPropagation();
    const key = item.dataset.queueKey ?? "";
    pin(key);
    setLayer(false);
    setPress({ key, label, host: h });
  };

  if (!shown) return null;
  return (
    <div ref={rowRef} className="ss-noticequeue__more">
      <button
        ref={btnRef}
        type="button"
        className="ss-noticequeue__key"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setLayer(!queue.layer)}
      >
        {tn("common.noticePanel.more", queue.below)}
        <IconChevronDown className="ss-noticequeue__chevron" />
      </button>
      {open ? (
        <>
          <Veil />
          <div
            ref={layerRef}
            id={id}
            className="ss-layer ss-noticequeue__layer"
            role="dialog"
            aria-label={t("common.noticePanel.all")}
            style={
              place ? { top: place.top, maxHeight: place.maxHeight } : { visibility: "hidden" }
            }
            onClickCapture={onClickCapture}
          >
            <FadeViewport fade={fade}>
              <div ref={scrollRef} className="ss-layer__scroll ss-noticequeue__list">
                {queue.order.map((key) => (
                  <Fragment key={key}>
                    {render(key, {
                      open: true,
                      stacked: 0,
                      swap: false,
                      queueKey: key,
                      quiet: true,
                    })}
                  </Fragment>
                ))}
              </div>
            </FadeViewport>
          </div>
        </>
      ) : null}
    </div>
  );
}

/// 一颗键（默认键紧凑 24）。包层带 `data-hint-action`：调用方把按下这颗键的结果锚在它下面（公开钩子，不认内部类）
function PanelKey({
  action,
  fallbackFocus,
}: {
  action: NoticePanelAction;
  fallbackFocus?: FallbackFocus;
}) {
  const variant = action.leave ? "quiet" : "default";
  const key = action.disabledReason ? (
    <Button
      variant={variant}
      size="compact"
      title={action.tip}
      disabled
      disabledReason={action.disabledReason}
    >
      {action.label}
    </Button>
  ) : (
    <Button variant={variant} size="compact" title={action.tip} onClick={action.onClick}>
      {action.label}
    </Button>
  );
  return (
    <span className="ss-noticepanel__key" data-hint-action={action.label}>
      <BusySlot
        busy={action.busy !== undefined}
        label={action.busy ?? ""}
        fallbackFocus={fallbackFocus}
      >
        {key}
      </BusySlot>
    </span>
  );
}

export function NoticePanel({
  scope = "row",
  message,
  reason,
  detail,
  action,
  secondary,
  technical,
  onCopy,
  busy,
  fallbackFocus,
  mark = true,
  markLabel,
  announce,
  onClose,
  dismissTitle,
  open,
  flush = false,
  stacked = 0,
  swap = false,
  queueKey,
  quiet = false,
  oneLine = false,
  tip,
}: NoticePanelProps) {
  // 原因与主句说的是同一句：不重复（原文照旧在「!」里）
  const why = reasonBeyond(message, reason);
  const sliding = open !== undefined;
  const { mounted, shown, ref } = useSlide(open ?? true, sliding);
  if (sliding && !mounted) return null;

  const app = scope === "app";
  const keys =
    action || secondary ? (
      <span className="ss-noticepanel__actions">
        {action ? <PanelKey action={action} fallbackFocus={fallbackFocus} /> : null}
        {secondary ? <PanelKey action={secondary} fallbackFocus={fallbackFocus} /> : null}
      </span>
    ) : null;
  const attention = mark === true;
  const markTitle =
    markLabel ?? (app ? t("common.noticePanel.app") : t("common.noticePanel.needsYou"));
  const closeTitle =
    dismissTitle ?? (attention ? t("common.close") : t("common.noticePanel.dismissHint"));
  // 有 `!` 的是要你注意的事（应用级是故障，读屏当即念）；没有的是一次性说明。浮层里的那一份不播报
  const role = quiet ? undefined : attention ? (app ? "alert" : "status") : "note";
  const panel = (
    <div
      className={`ss-noticepanel ss-noticepanel--${scope}`}
      role={role}
      aria-label={attention || quiet ? undefined : t("common.noticePanel.hint")}
    >
      {technical && onCopy ? (
        // 有原文：`!` 是图标键，停上去或点一下出悬浮卡（没有原文的 `!` 照旧只是记号）
        <span className="ss-noticepanel__mark">
          <Details text={technical} onCopy={onCopy} />
        </span>
      ) : attention ? (
        <span className="ss-noticepanel__mark" role="img" aria-label={markTitle}>
          <IconTriangleAlert />
        </span>
      ) : mark === "new" ? (
        // 句子自己说了有新版本，蓝点只是记号，读屏不念
        <span className="ss-noticepanel__mark ss-noticepanel__mark--new" aria-hidden="true" />
      ) : null}
      {announce && !quiet ? <Announce text={announce} /> : null}
      {oneLine ? (
        <LineMessage message={message} more={lineMore(why, tip)} />
      ) : (
        <span className="ss-noticepanel__message">
          {message}
          {why ? <span className="ss-noticepanel__reason"> · {why}</span> : null}
          {detail ? <span className="ss-noticepanel__detail">{detail}</span> : null}
        </span>
      )}
      {keys !== null || busy !== undefined ? (
        <BusySlot
          busy={busy !== undefined}
          label={busy ?? ""}
          className="ss-noticepanel__busy"
          silent={announce !== undefined}
          fallbackFocus={fallbackFocus}
        >
          {keys}
        </BusySlot>
      ) : null}
      {onClose ? (
        <span className="ss-noticepanel__close">
          <IconButton icon={<IconClose />} title={closeTitle} onClick={onClose} />
        </span>
      ) : null}
    </div>
  );
  if (!sliding) return panel;

  return (
    <div
      ref={ref}
      className={`ss-noticepanel-slide${flush ? " ss-noticepanel-slide--flush" : ""}${swap ? " ss-noticepanel-slide--swap" : ""}${shown ? " is-open" : ""}`}
      // 宿主的钩子：展开态（与高度动画同一帧）
      data-hint={shown ? "open" : "closed"}
      data-queue-key={queueKey}
      aria-hidden={open ? undefined : true}
      // 收起途中不再可点、不可聚焦
      inert={!open}
    >
      <div className="ss-noticepanel-slide__clip">
        {panel}
        {/* 下面还压着的：只露边、不露字（至多两道） */}
        {Array.from({ length: Math.min(stacked, 2) }, (_, i) => (
          <div key={i} className="ss-noticepanel-slide__peek" aria-hidden="true" />
        ))}
      </div>
    </div>
  );
}
