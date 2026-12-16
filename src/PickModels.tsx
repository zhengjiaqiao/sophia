import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { parseBackendError } from "./backendError.ts";
import { copyDetails } from "./diagnostics.ts";
import { t } from "./i18n.ts";
import { contextLabel } from "./modelsView.ts";
import {
  ALL_SCOPE,
  FLY_MAX,
  FLY_STAGGER_MS,
  atCap,
  blockedText,
  officialOnHold,
  rowTicked,
  canSort,
  canType,
  capText,
  chipDropIndex,
  nearestChip,
  clampOrigin,
  failedGroup,
  fixedCount,
  groupName,
  isOfficial,
  landedCount,
  moveChip,
  moveTo,
  noMatchText,
  noProviders,
  pickedCountText,
  positionText,
  refKey,
  sameRef,
  scopeGroups,
  scopeItems,
  searchLabel,
  sortHint,
  typedFailedText,
  typeExample,
  typePlaceholder,
} from "./pickView.ts";
import { ProviderDialog } from "./ProviderDialog.tsx";
import { addedLead } from "./providersView.ts";
import { OFFICIAL_PROVIDER } from "./types.ts";
import type {
  AgentModels,
  GatewayAgent,
  ModelRef,
  PickGroup,
  PickedModel,
  ProviderAdded,
  ProviderRow,
} from "./types.ts";
import {
  AddButton,
  AgentIcon,
  BusySlot,
  Button,
  CheckRow,
  Details,
  FloatingLayer,
  Veil,
  FloatingToast,
  IconAll,
  IconTriangleAlert,
  IconChevronDown,
  IconButton,
  IconGrip,
  IconLock,
  IconSort,
  ModelChip,
  Mono,
  NoticePanel,
  PINNED_TIP_MS,
  TextField,
  Toast,
  Tooltip,
  motionMs,
  playJoin,
} from "./ui/index.ts";
import type { JoinBox } from "./ui/index.ts";
import { providerIconId } from "./providerBrand.ts";
import "./PickModels.css";

/// 选模型浮层（spec 2026-10-08-models-rework R7、R8、R14，画板 My1eocPRf1hwfMaMdGy6Ju 第 46 版；DESIGN「选模型浮层」、
/// DESIGN-components「模型浮层」）：模型页一行行尾 `已选 N 个模型 ▾` 打开，宽 660、定高 480 的两栏，放在窗口正中
/// （同填短表单的弹窗；它大、背后有遮罩，锚在键上会被窗口边挤矮），背后整窗一层淡遮罩。
///
/// - 已选区在最上面、横跨两栏（它是这个 agent 全局的）：标题 `X 的模型` + `已选 N`（剩 5 个名额起 `N / 20`）+ ⇅；
///   下面一排模型片（提供商小标志 + 名字 + ×），最少两行高、多了往下长（不区内滚）。平时就能拖；点 ⇅ 进排序态（浮起、拉手与编号、
///   × 收起、标题下一句 + `恢复默认顺序`）。WorkBuddy 自带的排最前、灰底、拖不动、插不到它们前面。
///   键盘：一个 Tab 站，← → 走，⌥← ⌥→ 挪位，Delete 拿掉
/// - 左栏：`全部`、`官方`、各家（这一家列出的模型总数；拿不到列表的带 `!`），底部常驻 `+ 提供商`（添加弹窗叠在浮层上面）
/// - 右栏：搜索（只搜左栏选中的范围）→ 勾选列表（`全部` 下按提供商分组、组头吸顶可折叠）→ 选中单独一家时 `+ 填模型 id`
/// - 逐个勾，没有整组全选；勾一个＝名字飞进模型片行末尾（一次最多飞 5 枚）；取消＝那枚缩小淡出；上限 20 含官方，
///   满了不画成禁用，按下即说
///
/// 写入由调用方做（`onPick` / `onReorder` / `onRestoreOrder` / `onPickTyped`）：先画成做成之后的样子，做不成调用方退回、
/// 在行下说。提供商的增加与重新获取也由调用方接到后端（`onProviderAdded` / `onRetryFetch`）
export interface PickModelsProps {
  agent: GatewayAgent;
  /// 模型页里这一行的显示名
  name: string;
  /// 这个 agent 的图标 id（`AgentIcon`）：官方模型的模型片前用它
  icon: string;
  models: AgentModels;
  trigger: HTMLElement;
  onPick: (
    ref: ModelRef,
    on: boolean,
    shown: { displayName: string; providerName: string },
  ) => void;
  /// 排序：能挪的那几项（不含固定在最前的）的新顺序
  onReorder: (order: ModelRef[]) => void;
  /// `恢复默认顺序`
  onRestoreOrder: () => void;
  /// `+ 填模型 id` 的 `添加`（先试调）：通了选进这个 agent 并记在这家名下；试不通抛 `[代码] 原因`
  onPickTyped: (provider: string, model: string) => Promise<void>;
  /// `+ 提供商`：添加弹窗要先拿到名单（查同名）
  onLoadProviders: () => Promise<ProviderRow[]>;
  /// 加完一家（保存时已获取过它的模型）：重读状态
  onProviderAdded: (added: ProviderAdded) => Promise<void>;
  /// 拿不到列表的那一家 `再试一次`；还拿不到就抛原因
  onRetryFetch: (provider: string) => Promise<void>;
  /// 密钥无效的那一家改完（保存时已重新获取过它的模型）：重读状态（#446）
  onProviderEdited: () => Promise<void>;
  /// 勾选 / 调序没写成的失败面板：浮层开着时行下被遮罩盖住，所以由浮层自己画在已选区下面（#526）
  notice?: ReactNode;
  onClose: () => void;
}

/// 正在拖的那一颗模型片
interface ChipDrag {
  key: string;
  /// 从第几个拖起、空位此刻在第几个（去掉它之后的列表里数）
  from: number;
  to: number;
  /// 按下的点，挪过 4px 才算开始拖
  x0: number;
  y0: number;
  /// 指针在片里的位置、片的大小：跟手的那一颗照这个画
  dx: number;
  dy: number;
  width: number;
  /// 跟手那一颗此刻的左上角
  x: number;
  y: number;
  moving: boolean;
}

/// 按下之后挪多远才算拖
const DRAG_SLOP = 4;
/// 空位的键（不会和 `provider|model` 撞）
const SLOT = "\u0000slot";
/// 提示条锚在哪：「+ 填模型 id」那一行的键（别的提示条锚在左栏的提供商上，用提供商 id）
const TYPED_TOAST = "\u0000typed";
/// 「已恢复默认顺序 · 撤销」那一条锚在 `恢复默认顺序` 上
const RESTORE_TOAST = "\u0000restore";

/// 弹簧缓动（`--spring-slide`）：WAAPI 认不出 `linear()` 时退到 ease-out
function springEasing(): string {
  if (typeof getComputedStyle !== "function") return "ease-out";
  return getComputedStyle(document.documentElement).getPropertyValue("--spring-slide").trim();
}

function animate(el: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
  if (typeof el.animate !== "function") return null;
  try {
    return el.animate(frames, options);
  } catch {
    return el.animate(frames, { ...options, easing: "ease-out" });
  }
}

const boxOf = (el: Element): JoinBox => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

export function PickModels({
  agent,
  name,
  icon,
  models,
  trigger,
  onPick,
  onReorder,
  onRestoreOrder,
  onPickTyped,
  onLoadProviders,
  onProviderAdded,
  onRetryFetch,
  onProviderEdited,
  notice,
  onClose,
}: PickModelsProps) {
  const [scope, setScope] = useState<string>(ALL_SCOPE);
  const [query, setQuery] = useState("");
  /// `全部` 下收起的组（搜索时一律展开）
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [sorting, setSorting] = useState(false);
  /// 按下即说的那一句（提示框，钉住约 3 秒）：挂在哪一项上
  const [said, setSaid] = useState<{ key: string; text: string } | null>(null);
  /// 读屏要报的一句（换一个 key 重挂，同一句也会再报）
  const [live, setLive] = useState<{ text: string; n: number }>({ text: "", n: 0 });
  /// 还没落地的那几枚（模型片先藏着，计数先不加）
  const [landing, setLanding] = useState<ModelRef[]>([]);
  /// 正在缩小淡出的那几枚
  const leaving = useRef(new Set<string>());
  const [drag, setDragState] = useState<ChipDrag | null>(null);
  /// 已选区里键盘焦点停在哪一颗（一个 Tab 站）
  const [focusKey, setFocusKey] = useState<string | null>(null);
  /// `+ 填模型 id` 展开着没有、填的字、试调中、试不通的原因
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [typedBusy, setTypedBusy] = useState(false);
  /// 拿不到列表的那一家正在 `再试一次`；还拿不到的原因
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  /// 添加弹窗开着（带着名单）
  const [adding, setAdding] = useState<ProviderRow[] | null>(null);
  /// 密钥无效的那一家的编辑弹窗开着（带着那一行与名单）
  const [editing, setEditing] = useState<{ row: ProviderRow; rows: ProviderRow[] } | null>(null);
  /// 一家提供商都没有时打开的：不露浮层，直接打开添加弹窗（标题 `先加一家模型提供商`）；保存后浮层接着出来、
  /// 选中刚加的那一家，取消就整个收起（2026-10-08 画板 v60：空浮层里只有官方模型和一句「还没有」，看着发懵）
  const [first, setFirst] = useState(() => noProviders(models));
  /// 加完一家后锚在它旁边的提示条
  const [toast, setToast] = useState<{ id: string; seq: number; node: ReactNode } | null>(null);

  const mounted = useRef(true);
  const listRef = useRef<HTMLDivElement>(null);
  const typeRowRef = useRef<HTMLDivElement>(null);
  // 填模型 id 试通后输入行收起、键没了：焦点落到收起后的 `+ 填模型 id`（#440）
  const typeBoxRef = useRef<HTMLDivElement>(null);
  // 在输入框里按回车试通：输入行收起后，焦点补到 `+ 填模型 id`（输入框随行卸掉，焦点否则落到 body）
  const refocusAdd = useRef(false);
  useEffect(() => {
    if (typing || !refocusAdd.current) return;
    refocusAdd.current = false;
    typeBoxRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [typing]);
  const searchRef = useRef<HTMLDivElement>(null);
  const chipEls = useRef(new Map<string, HTMLElement>());
  const rowEls = useRef(new Map<string, HTMLElement>());
  /// 刚勾上、等这一帧画出模型片再起飞的
  const pending = useRef<{ ref: ModelRef; from: JoinBox; label: string }[]>([]);
  const inFlight = useRef(0);
  /// 超过 5 枚的那几枚：最后一枚落地时一起淡入
  const queued = useRef<ModelRef[]>([]);
  /// 拖动时让位：挪之前各颗的位置（这一帧画完按它播 FLIP）
  const flipFrom = useRef<Map<string, DOMRect> | null>(null);
  const sayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastSeq = useRef(0);
  /// 键盘挪完之后焦点要回到的那一颗
  const refocus = useRef<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (sayTimer.current) clearTimeout(sayTimer.current);
    };
  }, []);

  const hintId = useId();
  const title = t("models.pick.title", { agent: name });
  const picked = models.picked;
  const keys = picked.map((item) => refKey(item.ref));
  const fixed = fixedCount(picked);
  const items = scopeItems(models);
  const current = items.find((item) => item.id === scope);
  // 选中的那一家不在了（被删了）：回到 `全部`
  const scopeNow = current ? scope : ALL_SCOPE;
  const groups = scopeGroups(models, scopeNow, query);
  const single =
    scopeNow === ALL_SCOPE ? undefined : models.groups.find((g) => g.provider === scopeNow);
  const searching = query.trim() !== "";
  const shownCount = landedCount(picked, landing);

  const say = (key: string, text: string) => {
    if (sayTimer.current) clearTimeout(sayTimer.current);
    setSaid({ key, text });
    setLive((prev) => ({ text, n: prev.n + 1 }));
    sayTimer.current = setTimeout(() => setSaid(null), PINNED_TIP_MS);
  };
  const announce = (text: string) => setLive((prev) => ({ text, n: prev.n + 1 }));

  const choose = (id: string) => {
    setScope(id);
    setQuery("");
    setTyping(false);
    setTyped("");
    setRetryError(null);
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  // ----- 勾选与「加入」 -----

  const shownOf = (ref: ModelRef, displayName: string, group: PickGroup | undefined) => ({
    displayName,
    providerName: isOfficial(ref) ? "" : (group?.name ?? ""),
  });

  /// 勾上：先画（调用方），再让名字从勾选处飞进模型片行的末尾；减少动态效果时不飞
  const pickOn = (ref: ModelRef, shown: { displayName: string; providerName: string }) => {
    const row = rowEls.current.get(refKey(ref));
    onPick(ref, true, shown);
    if (!row || motionMs("--dur-join") <= 0) return;
    const view = listRef.current?.getBoundingClientRect();
    const box = boxOf(row);
    pending.current.push({
      ref,
      from: view ? clampOrigin(box, view) : box,
      label: shown.displayName,
    });
    setLanding((list) => (list.some((r) => sameRef(r, ref)) ? list : [...list, ref]));
  };

  const landed = (refs: ModelRef[]) => {
    if (!mounted.current) return;
    setLanding((list) => list.filter((r) => !refs.some((x) => sameRef(x, r))));
  };

  // 这一帧画出了刚勾上的模型片：起飞（已选区不区内滚，落点总在看得见的地方）
  useLayoutEffect(() => {
    if (pending.current.length === 0) return;
    const jobs = pending.current;
    pending.current = [];
    for (const job of jobs) {
      const chip = chipEls.current.get(refKey(job.ref));
      if (!chip) {
        landed([job.ref]);
        continue;
      }
      if (inFlight.current >= FLY_MAX) {
        queued.current.push(job.ref);
        continue;
      }
      const delay = inFlight.current * FLY_STAGGER_MS;
      inFlight.current += 1;
      void playJoin(job.from, boxOf(chip), job.label, delay).then(() => {
        inFlight.current = Math.max(0, inFlight.current - 1);
        const el = chipEls.current.get(refKey(job.ref));
        if (el)
          animate(el, [{ transform: "scale(.9)" }, { transform: "scale(1)" }], { duration: 160 });
        const rest = inFlight.current === 0 ? queued.current.splice(0) : [];
        for (const ref of rest) {
          const other = chipEls.current.get(refKey(ref));
          if (other) animate(other, [{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
        }
        landed([job.ref, ...rest]);
      });
    }
  });

  /// 取消：那枚缩小淡出，再拿掉（减少动态效果时直接拿掉）
  const unpick = (ref: ModelRef, shown: { displayName: string; providerName: string }) => {
    const key = refKey(ref);
    if (leaving.current.has(key)) return;
    const chip = chipEls.current.get(key);
    const ms = motionMs("--dur-collapse");
    // 播完停在最后一帧（缩小、透明），等调用方把它拿掉
    const fill: FillMode = "forwards";
    const anim =
      chip && ms > 0
        ? animate(
            chip,
            [
              { transform: "scale(1)", opacity: 1 },
              { transform: "scale(.6)", opacity: 0 },
            ],
            { duration: ms, easing: "ease-in", fill },
          )
        : null;
    if (anim === null) {
      onPick(ref, false, shown);
      return;
    }
    leaving.current.add(key);
    anim.onfinish = () => {
      leaving.current.delete(key);
      if (mounted.current) onPick(ref, false, shown);
    };
  };

  const toggle = (group: PickGroup, m: PickGroup["models"][number], next: boolean) => {
    const key = refKey(m.ref);
    const shown = shownOf(m.ref, m.displayName, group);
    if (!next) {
      unpick(m.ref, shown);
      return;
    }
    if (atCap(models)) {
      say(key, capText());
      return;
    }
    pickOn(m.ref, shown);
  };

  // ----- 排序：拖动（指针）与键盘 -----

  /// 能挪的那几项（不含固定在最前的）按 `list` 的顺序
  const movable = (list: ReadonlyArray<PickedModel>) =>
    list.filter((item) => !item.fixed).map((item) => item.ref);

  const snapshot = () => {
    const rects = new Map<string, DOMRect>();
    chipEls.current.forEach((el, key) => rects.set(key, el.getBoundingClientRect()));
    flipFrom.current = rects;
  };

  // 让位：别的模型片从原来的位置弹簧滑到新位置（减少动态效果时即时）
  useLayoutEffect(() => {
    const before = flipFrom.current;
    if (before === null) return;
    flipFrom.current = null;
    const ms = motionMs("--dur-slide-knob");
    if (ms <= 0) return;
    const easing = springEasing() || "ease-out";
    chipEls.current.forEach((el, key) => {
      const was = before.get(key);
      if (!was || key === SLOT) return;
      const now = el.getBoundingClientRect();
      const dx = was.left - now.left;
      const dy = was.top - now.top;
      if (dx === 0 && dy === 0) return;
      animate(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
        duration: ms,
        easing,
      });
    });
  });

  const dragRef = useRef<ChipDrag | null>(null);
  /// 拖动开始那一刻各片的位置：整个拖动都按它判断指针落在哪一颗上。量正在让位滑动的片，落点会在两处之间来回跳、
  /// 旁边的片反复滑（2026-10-08 真机「被动移动的模型频繁闪烁」）
  const dragRects = useRef<Map<string, DOMRect>>(new Map());
  const putDrag = (next: ChipDrag | null) => {
    dragRef.current = next;
    if (next === null) dragRects.current = new Map();
    setDragState(next);
  };
  const dropRef = useRef<(d: ChipDrag) => void>(() => {});
  dropRef.current = (d) => {
    if (!d.moving || d.to === d.from) return;
    const next = moveTo(picked, d.from, d.to);
    onReorder(movable(next));
    announce(positionText(d.to, next.length));
  };
  const moveRef = useRef<(event: PointerEvent) => void>(() => {});
  moveRef.current = (event) => {
    const d = dragRef.current;
    if (d === null) return;
    if (!d.moving && Math.abs(event.clientX - d.x0) + Math.abs(event.clientY - d.y0) < DRAG_SLOP) {
      return;
    }
    if (!d.moving) {
      const rects = new Map<string, DOMRect>();
      for (const key of keys) {
        const el = chipEls.current.get(key);
        if (el) rects.set(key, el.getBoundingClientRect());
      }
      dragRects.current = rects;
    }
    // 按跟手那一颗的中心找最近的一颗（它自己原来的位置也算：拖回去就是不动）。固定在最前的那几颗也算：落在它们旁边
    // ＝排到固定的后面第一个（chipDropIndex 不让插到它们前面）——不算的话，拖到全是固定片那一行末尾的空处，最近的是
    // 自己原位、放了不动（2026-10-08 真机）
    let to = d.to;
    const own = dragRects.current.get(d.key);
    const boxes = keys.flatMap((key) => {
      const b = dragRects.current.get(key);
      return b ? [{ key, left: b.left, top: b.top, width: b.width, height: b.height }] : [];
    });
    const near = nearestChip(
      event.clientX - d.dx + d.width / 2,
      event.clientY - d.dy + (own?.height ?? 0) / 2,
      boxes,
    );
    if (near !== null) {
      const at =
        near.key === d.key ? d.from : chipDropIndex(keys, d.key, near.key, near.after, fixed);
      if (at !== null) to = at;
    }
    if (to !== d.to || !d.moving) snapshot();
    putDrag({ ...d, moving: true, to, x: event.clientX - d.dx, y: event.clientY - d.dy });
  };
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => moveRef.current(event);
    const up = () => {
      const d = dragRef.current;
      putDrag(null);
      if (d !== null) dropRef.current(d);
    };
    const cancel = () => putDrag(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [dragging]);

  const onChipDown = (event: ReactPointerEvent<HTMLElement>, item: PickedModel, index: number) => {
    if (event.button !== 0 || (event.target as Element).closest("button")) return;
    // 只有排序态能拖（2026-10-08 真机：平时也能拖、又拖不成，像 bug；要排先点 ⇅）
    if (!sorting) return;
    const key = keys[index];
    if (item.fixed) {
      say(key, t("models.pick.fixedSay", { agent: name }));
      return;
    }
    const el = chipEls.current.get(key);
    if (!el) return;
    const r = el.getBoundingClientRect();
    putDrag({
      key,
      from: index,
      to: index,
      x0: event.clientX,
      y0: event.clientY,
      dx: event.clientX - r.left,
      dy: event.clientY - r.top,
      width: r.width,
      x: r.left,
      y: r.top,
      moving: false,
    });
  };

  useLayoutEffect(() => {
    const key = refocus.current;
    if (key === null) return;
    refocus.current = null;
    chipEls.current.get(key)?.focus({ preventScroll: false });
  });

  const onChipKey = (event: KeyboardEvent<HTMLElement>, item: PickedModel, index: number) => {
    const key = keys[index];
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (item.fixed) {
        say(key, t("models.pick.fixedSay", { agent: name }));
        return;
      }
      const neighbour = keys[index + 1] ?? keys[index - 1] ?? null;
      setFocusKey(neighbour);
      refocus.current = neighbour;
      unpick(item.ref, { displayName: item.displayName, providerName: item.providerName });
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? -1 : 1;
    if (!event.altKey) {
      const next = keys[index + delta];
      if (next === undefined) return;
      setFocusKey(next);
      chipEls.current.get(next)?.focus();
      return;
    }
    const moved = moveChip(picked, index, delta, fixed);
    if (moved === null) {
      if (item.fixed) say(key, t("models.pick.fixedSay", { agent: name }));
      return;
    }
    snapshot();
    refocus.current = key;
    onReorder(movable(moved.list));
    announce(positionText(moved.index, moved.list.length));
  };

  // ----- Esc：先收输入、拖动、搜索，再轮到浮层（窗口捕获阶段，早于浮层在文档上接的那一下） -----

  const escRef = useRef<(event: globalThis.KeyboardEvent) => void>(() => {});
  escRef.current = (event) => {
    if (event.key !== "Escape" || adding !== null || editing !== null) return;
    const active = document.activeElement;
    let handled = false;
    if (dragRef.current !== null) {
      putDrag(null);
      handled = true;
    } else if (typing && active instanceof Node && typeRowRef.current?.contains(active)) {
      collapseTyping();
      handled = true;
    } else if (searching && active instanceof Node && searchRef.current?.contains(active)) {
      setQuery("");
      handled = true;
    }
    if (handled) {
      event.stopPropagation();
      event.preventDefault();
    }
  };
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => escRef.current(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // ----- + 填模型 id -----

  const collapseTyping = () => {
    setTyping(false);
    setTyped("");
  };

  const submitTyped = async () => {
    const id = typed.trim();
    if (id === "" || typedBusy || single === undefined) return;
    if (
      atCap(models) &&
      !picked.some((item) => item.ref.provider === single.provider && item.ref.model === id)
    ) {
      say("typed", capText());
      return;
    }
    // 试通后同勾选一样「加入」：名字从填 id 的框飞进模型片行末尾（2026-10-08 真机：原来模型片直接冒出来）。
    // 起飞点先量好——成了之后输入框就收起了；已经选着的不飞
    const field = typeRowRef.current?.querySelector("input");
    const from = field ? boxOf(field) : null;
    const ref: ModelRef = { provider: single.provider, model: id };
    const already = picked.some((item) => sameRef(item.ref, ref));
    // 焦点在输入框里按的回车：输入行收起、输入框卸掉，焦点落到收起后的 `+ 填模型 id`（#440）
    const typedFromField = typeRowRef.current?.contains(document.activeElement) ?? false;
    setTypedBusy(true);
    try {
      await onPickTyped(single.provider, id);
      if (!mounted.current) return;
      if (from !== null && !already && motionMs("--dur-join") > 0) {
        pending.current.push({ ref, from, label: id });
        setLanding((list) => (list.some((r) => sameRef(r, ref)) ? list : [...list, ref]));
      }
      collapseTyping();
      if (typedFromField) refocusAdd.current = true;
    } catch (error) {
      // 做不成：锚在「添加」上的提示条（会自己走），按原因说一句；输入框留着、id 不清，改一下再试。
      // 原文不进提示条（会自己走的一窗不放要细看的东西），后端已记进日志（`probe-typed`），反馈时随诊断带上（2026-10-08 真机）
      const parsed = parseBackendError(String(error));
      if (mounted.current) {
        setToast({
          id: TYPED_TOAST,
          seq: Date.now(),
          node: (
            <Toast
              kind="cannot"
              message={typedFailedText(
                parsed.code,
                single === undefined ? null : typeExample(single),
                parsed.message,
              )}
              onDismiss={() => setToast(null)}
            />
          ),
        });
      }
    } finally {
      if (mounted.current) setTypedBusy(false);
    }
  };

  // ----- + 提供商、再试一次 -----

  const openAdding = async () => {
    try {
      const rows = await onLoadProviders();
      if (mounted.current) setAdding(rows);
    } catch {
      // 名单读不到：弹窗照样开，同名由保存时后端拦
      if (mounted.current) setAdding([]);
    }
  };

  useEffect(() => {
    if (first) void openAdding();
    // 只在打开的那一刻看一次
  }, []);

  /// `恢复默认顺序`：一键清掉拖出来的顺序，旁边一条「已恢复默认顺序 · 撤销」，撤销按恢复前的顺序排回去
  const restoreOrder = () => {
    const before = movable(picked);
    onRestoreOrder();
    toastSeq.current += 1;
    setToast({
      id: RESTORE_TOAST,
      seq: toastSeq.current,
      node: (
        <Toast
          kind="success"
          message={t("models.pick.restored")}
          action={{
            label: t("models.pick.undo"),
            onClick: () => {
              setToast(null);
              onReorder(before);
            },
          }}
          onDismiss={() => setToast(null)}
        />
      ),
    });
  };

  const afterAdded = async (added: ProviderAdded, total: number | null) => {
    await onProviderAdded(added).catch(() => undefined);
    if (!mounted.current) return;
    choose(added.id);
    toastSeq.current += 1;
    setToast({
      id: added.id,
      seq: toastSeq.current,
      node: (
        <Toast kind="success" message={addedLead(added, total)} onDismiss={() => setToast(null)} />
      ),
    });
  };

  /// 密钥无效的那一家 `编辑`：照提供商页打开编辑弹窗去改密钥；名单读不到、这一家不在了就在灰面板里说原因
  const openEditing = async (provider: string) => {
    setRetryError(null);
    try {
      const rows = await onLoadProviders();
      const row = rows.find((r) => r.id === provider);
      if (!mounted.current) return;
      if (row === undefined) setRetryError(t("models.providers.unknown", { id: provider }));
      else setEditing({ row, rows });
    } catch (error) {
      const parsed = parseBackendError(String(error));
      if (mounted.current)
        setRetryError([parsed.message, parsed.detail].filter(Boolean).join("\n"));
    }
  };

  const retry = async (provider: string) => {
    setRetrying(true);
    setRetryError(null);
    try {
      await onRetryFetch(provider);
    } catch (error) {
      const parsed = parseBackendError(String(error));
      if (mounted.current)
        setRetryError([parsed.message, parsed.detail].filter(Boolean).join("\n"));
    } finally {
      if (mounted.current) setRetrying(false);
    }
  };

  // ----- 画 -----

  /// 一家的单色小标志：官方模型一律用这个 agent 自己的图标（左栏 `官方`、组头、模型片），第三方按预设与地址认
  /// 品牌（`providerBrand.ts`），认不出画首字母
  const providerMark = (provider: string, providerName: string, size = 14) => {
    if (provider === OFFICIAL_PROVIDER) return <AgentIcon id={icon} name={name} size={size} />;
    const group = models.groups.find((g) => g.provider === provider);
    const id = group ? providerIconId(group.preset, group.baseUrl) : "";
    return <AgentIcon id={id} name={providerName} size={size} />;
  };

  /// 一颗模型片（`ghost`：拖着跟手的那一颗）
  const chip = (item: PickedModel, index: number, ghost = false) => {
    const lead = sorting ? (
      <>
        {item.fixed ? <IconLock size={11} /> : <IconGrip />}
        <span>{index + 1}</span>
      </>
    ) : undefined;
    const tone = ghost ? "held" : item.fixed ? "fixed" : sorting ? "lifted" : "rest";
    return (
      <ModelChip
        name={item.displayName}
        id={item.ref.model}
        quiet={sorting || drag !== null}
        mono
        mark={providerMark(item.ref.provider, item.providerName, 13)}
        lead={lead}
        tone={tone}
        liftDelay={sorting && !ghost ? Math.min(index - fixed, 10) * 30 : undefined}
        removeFocusable={false}
        onRemove={
          item.fixed || ghost
            ? undefined
            : () =>
                unpick(item.ref, {
                  displayName: item.displayName,
                  providerName: item.providerName,
                })
        }
      />
    );
  };

  // 拖动中：去掉被拖那一颗，在空位处留一格同宽的空位
  const cells: Array<{ item: PickedModel; index: number } | null> = (() => {
    const all = picked.map((item, index) => ({ item, index }));
    if (drag === null || !drag.moving) return all;
    const rest = all.filter((cell) => keys[cell.index] !== drag.key);
    return [...rest.slice(0, drag.to), null, ...rest.slice(drag.to)];
  })();
  const tabKey = focusKey !== null && keys.includes(focusKey) ? focusKey : (keys[0] ?? null);
  const dragged = drag?.moving ? picked.find((_, i) => keys[i] === drag.key) : undefined;

  const band = (
    <section className="pick-band" aria-label={title}>
      <div className="pick-band__head">
        <span className="pick-band__title">{title}</span>
        <span key={shownCount} className="pick-band__count" data-full={atCap(models) || undefined}>
          {pickedCountText(shownCount)}
        </span>
        {/* 排序中：右端是文字键 `完成`；`恢复默认顺序` 在提示句后面（左边）——原来 ✓ 在它正上方，退出排序时
            容易点成恢复（2026-10-08 真机，画板 v62） */}
        {sorting ? (
          <Button size="compact" onClick={() => setSorting(false)}>
            {t("models.pick.sortFinish")}
          </Button>
        ) : (
          <span className="pick-band__sort" data-gone={!canSort(picked) || undefined}>
            <IconButton
              icon={<IconSort />}
              title={t("models.pick.sort")}
              onClick={() => setSorting(true)}
            />
          </span>
        )}
      </div>
      {sorting ? (
        <div className="pick-band__hint">
          <span>{sortHint(agent)}</span>
          <span className="pick-band__restore">
            {toast !== null && toast.id === RESTORE_TOAST ? (
              <FloatingToast key={toast.seq} align="start">
                {toast.node}
              </FloatingToast>
            ) : null}
            <Button size="compact" onClick={restoreOrder}>
              {t("models.pick.restoreOrder")}
            </Button>
          </span>
        </div>
      ) : null}
      <div
        className="pick-band__chips"
        role="list"
        aria-label={t("models.pick.listLabel", { agent: name })}
        data-dragging={drag?.moving || undefined}
      >
        {picked.length === 0 ? (
          <p className="pick-band__empty">{t("models.pick.nonePicked")}</p>
        ) : (
          cells.map((cell, at) => {
            if (cell === null) {
              return (
                <span
                  key={SLOT}
                  className="pick-chip pick-chip--slot"
                  style={{ width: drag?.width }}
                  ref={(el) => {
                    if (el) chipEls.current.set(SLOT, el);
                    else chipEls.current.delete(SLOT);
                  }}
                />
              );
            }
            const { item, index } = cell;
            const key = keys[index];
            const provider = isOfficial(item.ref) ? t("models.pick.official") : item.providerName;
            const hidden = landing.some((r) => sameRef(r, item.ref));
            return (
              <span
                key={key}
                className="pick-chip"
                role="listitem"
                data-landing={hidden || undefined}
                tabIndex={key === tabKey ? 0 : -1}
                aria-label={t("models.pick.itemLabel", {
                  model: item.displayName,
                  provider,
                  position: positionText(index, picked.length),
                })}
                aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Delete"
                aria-describedby={hintId}
                ref={(el) => {
                  if (el) chipEls.current.set(key, el);
                  else chipEls.current.delete(key);
                }}
                onFocus={() => setFocusKey(key)}
                onKeyDown={(event) => onChipKey(event, item, index)}
                onPointerDown={(event) => onChipDown(event, item, index)}
              >
                <Tooltip
                  content={said?.key === key ? said.text : undefined}
                  open={said?.key === key}
                >
                  {/* 编号按此刻排在第几个（拖动时空位让过去） */}
                  {chip(item, at)}
                </Tooltip>
              </span>
            );
          })
        )}
      </div>
    </section>
  );

  const side = (
    <nav className="pick-side" aria-label={t("models.pick.scopes")}>
      {items.map((item, i) => {
        const on = item.id === scopeNow;
        const group = models.groups.find((g) => g.provider === item.id);
        return (
          <Fragment key={item.id}>
            <span className="pick-side__slot">
              <button
                type="button"
                className="pick-side__item"
                data-rowband=""
                aria-current={on || undefined}
                onClick={() => choose(item.id)}
              >
                {/* `全部` 是 2×2 格子；`官方` 用这个 agent 自己的图标；各家是提供商的标志 */}
                <span className="pick-side__mark">
                  {item.id === ALL_SCOPE ? <IconAll /> : providerMark(item.id, item.name)}
                </span>
                <span className="pick-side__name">{item.name}</span>
                {item.failed ? (
                  <span className="pick-side__bang" aria-label={group?.unreachable ?? undefined}>
                    <IconTriangleAlert size={14} />
                  </span>
                ) : item.total !== null ? (
                  <span className="pick-side__count">{item.total}</span>
                ) : null}
              </button>
              {toast !== null && toast.id === item.id ? (
                <FloatingToast key={toast.seq} align="start">
                  {toast.node}
                </FloatingToast>
              ) : null}
            </span>
            {i === 0 ? <span className="pick-side__sep" role="separator" /> : null}
          </Fragment>
        );
      })}
      <div className="pick-side__foot">
        <AddButton
          compact
          noun={t("models.providers.addNoun")}
          label={t("models.providers.addLabel")}
          onClick={() => void openAdding()}
        />
      </div>
    </nav>
  );

  const row = (group: PickGroup, m: PickGroup["models"][number]) => {
    const key = refKey(m.ref);
    const context = contextLabel(m.contextWindow);
    const reason = group.blocked === null ? undefined : blockedText(group.blocked, name);
    return (
      <div
        key={`${key}|${m.displayName}`}
        className={
          officialOnHold(group.blocked) ? "pick-main__check is-onhold" : "pick-main__check"
        }
        ref={(el) => {
          if (el) rowEls.current.set(key, el);
          else rowEls.current.delete(key);
        }}
      >
        <Tooltip content={said?.key === key ? said.text : undefined} open={said?.key === key}>
          <CheckRow
            checked={rowTicked(group.blocked, m.picked)}
            label={m.displayName}
            disabledReason={reason}
            trailing={context ? <Mono>{context}</Mono> : undefined}
            onChange={(next) => toggle(group, m, next)}
          >
            <span className="pick-main__id">
              <Mono inherit>{m.displayName}</Mono>
            </span>
          </CheckRow>
        </Tooltip>
      </div>
    );
  };

  /// 官方模型为什么选不了、要讲清机制的（Claude 桌面应用：官方要登录账号，和第三方二选一）：组头右边一句短话装不下，
  /// 在组头下面放一整句（灰面板，没有 `!`），组头右边不再写（2026-10-08 真机：「自己管」看不懂为什么 Codex 能选）
  const mechanismNote = (blocked: PickGroup["blocked"]): string | null =>
    blocked === "accountOnly"
      ? t("models.pick.accountOnlyNote", { agent: name })
      : blocked === "officialUnavailable"
        ? t("models.pick.officialUnavailableNote", { agent: name })
        : // Codex 没登录：原因加上「登录后恢复之前选的」，组头右边一行装不下，同样放在组头下面
          blocked === "signedOut"
          ? blockedText(blocked, name)
          : null;

  /// `全部` 下的一组：组头吸顶（标志 + 名字 + 折叠箭头；不能选的、拿不到列表的在后面说一次）
  const group = (g: PickGroup) => {
    const shut = !searching && folded.has(g.provider);
    const failed = failedGroup(g);
    const note = failed ? null : mechanismNote(g.blocked);
    // 密钥无效照提供商页只写「! 密钥无效」，原文进「!」的悬浮卡（#446）
    const why = failed
      ? g.keyInvalid
        ? t("models.providers.keyInvalid")
        : g.unreachable
      : g.blocked === null || note !== null
        ? null
        : blockedText(g.blocked, name);
    const label = groupName(g);
    return (
      <div key={g.provider} className="pick-group" role="group" aria-label={label}>
        <div className="pick-group__head">
          {g.models.length > 0 && !searching ? (
            // 组头本身是折叠键（命中区＝整个组头 30 高）；箭头只有 10、同组头的字色，收起转 −90°
            <button
              type="button"
              className="pick-group__toggle"
              aria-expanded={!shut}
              aria-label={t("models.pick.groupModels", { name: label })}
              onClick={() =>
                setFolded((prev) => {
                  const next = new Set(prev);
                  if (next.has(g.provider)) next.delete(g.provider);
                  else next.add(g.provider);
                  return next;
                })
              }
            >
              <span className="pick-group__mark">{providerMark(g.provider, g.name, 12)}</span>
              <span className="pick-group__name">{label}</span>
              <IconChevronDown className="pick-group__chevron" />
            </button>
          ) : (
            <>
              <span className="pick-group__mark">{providerMark(g.provider, g.name, 12)}</span>
              <span className="pick-group__name">{label}</span>
            </>
          )}
          {why ? (
            <span className="pick-group__why">
              {failed && g.keyInvalid && g.unreachableDetail ? (
                <Details size="row" text={g.unreachableDetail} onCopy={(raw) => copyDetails(raw)} />
              ) : failed ? (
                <IconTriangleAlert size={14} />
              ) : null}
              {why}
            </span>
          ) : null}
        </div>
        {shut || note === null ? null : <p className="pick-group__note">{note}</p>}
        {shut ? null : g.models.map((m) => row(g, m))}
      </div>
    );
  };

  const noMatch = noMatchText(groups, query);
  const blockNote = single !== undefined ? mechanismNote(single.blocked) : null;

  let list: ReactNode;
  if (scopeNow === ALL_SCOPE) {
    const [first, ...rest] = groups;
    const officialFirst = first !== undefined && first.provider === OFFICIAL_PROVIDER;
    list = (
      <>
        {officialFirst ? group(first) : null}
        {noProviders(models) && !searching ? (
          <p className="pick-main__empty">{t("models.pick.noProviders")}</p>
        ) : null}
        {(officialFirst ? rest : groups).map(group)}
      </>
    );
  } else if (single !== undefined && single.keyInvalid && !searching) {
    // 密钥无效：重拉清不掉，不放 `再试一次`；出口照提供商页是去改密钥（#446）
    list = (
      <div className="pick-main__failed">
        <NoticePanel
          message={t("models.providers.keyInvalid")}
          technical={retryError ?? single.unreachableDetail ?? undefined}
          onCopy={(text) => copyDetails(text)}
          action={{
            label: t("models.providers.editLabel"),
            onClick: () => void openEditing(single.provider),
          }}
        />
        {single.models.map((m) => row(single, m))}
      </div>
    );
  } else if (single !== undefined && failedGroup(single) && !searching) {
    list = (
      <div className="pick-main__failed">
        <NoticePanel
          message={t("models.providers.fetchFailed")}
          reason={single.unreachable ?? undefined}
          technical={retryError ?? single.unreachableDetail ?? undefined}
          onCopy={(text) => copyDetails(text)}
          busy={retrying ? t("models.providers.fetching") : undefined}
          action={{ label: t("models.notice.retry"), onClick: () => void retry(single.provider) }}
        />
        {single.models.map((m) => row(single, m))}
      </div>
    );
  } else {
    list = groups.flatMap((g) => g.models.map((m) => row(g, m)));
  }

  const typeRow =
    single !== undefined && canType(single) ? (
      <div className="pick-main__type" ref={typeBoxRef}>
        {typing ? (
          <div className="pick-main__typerow" ref={typeRowRef}>
            <span className="pick-main__typefield">
              <TextField
                mono
                label={t("models.manual.label")}
                placeholder={typePlaceholder(single)}
                value={typed}
                autoFocus
                spellCheck={false}
                onChange={(next) => {
                  setTyped(next);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submitTyped();
                }}
                onBlur={() => {
                  if (typed.trim() === "" && !typedBusy) collapseTyping();
                }}
              />
            </span>
            <Tooltip
              content={said?.key === "typed" ? said.text : undefined}
              open={said?.key === "typed"}
            >
              <span className="pick-main__typekey">
                {toast !== null && toast.id === TYPED_TOAST ? (
                  <FloatingToast key={toast.seq} align="end">
                    {toast.node}
                  </FloatingToast>
                ) : null}
                <BusySlot
                  busy={typedBusy}
                  label={t("models.manual.adding")}
                  fallbackFocus={() => typeBoxRef.current?.querySelector<HTMLElement>("button")}
                >
                  {typed.trim() === "" ? (
                    <Button size="compact" disabled disabledReason={t("models.manual.needId")}>
                      {t("models.pick.typeTry")}
                    </Button>
                  ) : (
                    <Button size="compact" onClick={() => void submitTyped()}>
                      {t("models.pick.typeTry")}
                    </Button>
                  )}
                </BusySlot>
              </span>
            </Tooltip>
            <Button size="compact" onClick={collapseTyping}>
              {t("common.cancel")}
            </Button>
          </div>
        ) : (
          <AddButton
            compact
            noun={t("models.pick.typeNoun")}
            label={t("models.pick.typeLabel", { name: single.name })}
            onClick={() => setTyping(true)}
          />
        )}
      </div>
    ) : null;

  const ghost =
    drag?.moving && dragged !== undefined ? (
      <span
        className="pick-ghost"
        style={{ left: drag.x, top: drag.y, width: drag.width }}
        aria-hidden="true"
      >
        {chip(dragged, drag.to, true)}
      </span>
    ) : null;
  const portal = (node: ReactNode) =>
    typeof document === "undefined" ? node : createPortal(node, document.body);

  return (
    <>
      {/* 加提供商时浮层与它的淡遮罩一起藏起来，只留添加弹窗（它自己有遮罩） */}
      <Veil away={adding !== null || editing !== null || first} />
      <FloatingLayer
        trigger={trigger}
        onClose={onClose}
        role="dialog"
        centered
        paused={adding !== null || editing !== null || first}
        label={title}
        className="pick-layer"
      >
        <div className="pick-layer__frame" data-focus-fallback="">
          {band}
          {notice ? <div className="pick-layer__notice">{notice}</div> : null}
          <div className="pick-layer__cols">
            {side}
            <div className="pick-main">
              <div className="pick-main__search" ref={searchRef} data-layer-focus="">
                <TextField
                  search
                  label={searchLabel(current)}
                  placeholder={searchLabel(current)}
                  value={query}
                  spellCheck={false}
                  onChange={setQuery}
                />
              </div>
              {blockNote !== null ? <p className="pick-main__note">{blockNote}</p> : null}
              <div ref={listRef} className="pick-main__list">
                {list}
                {noMatch !== null ? <p className="pick-main__empty">{noMatch}</p> : null}
              </div>
              {typeRow}
            </div>
          </div>
        </div>
        <span id={hintId} className="pick-layer__said">
          {t("models.pick.moveHint")}
        </span>
        <span className="pick-layer__said" aria-live="polite">
          <span key={live.n}>{live.text}</span>
        </span>
      </FloatingLayer>
      {ghost ? portal(ghost) : null}
      {adding !== null ? (
        <ProviderDialog
          row={null}
          rows={adding}
          firstFor={first ? name : undefined}
          inPicker
          onClose={() => {
            setAdding(null);
            if (first) onClose();
          }}
          onSaved={(_rows, info) => {
            setFirst(false);
            setAdding(null);
            if (info.added) void afterAdded(info.added, info.total ?? null);
          }}
        />
      ) : null}
      {editing !== null ? (
        <ProviderDialog
          row={editing.row}
          rows={editing.rows}
          inPicker
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setRetryError(null);
            void onProviderEdited().catch(() => undefined);
          }}
        />
      ) : null}
    </>
  );
}
