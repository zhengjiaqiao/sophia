import { createContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  LIST_LAYER_CAP,
  anchorOutOfView,
  centerLayer,
  placeLayer,
  type LayerPlacement,
} from "../layerPlace.ts";
import { FadeViewport, useEdgeFades } from "./EdgeFade.tsx";
import "./FloatingLayer.css";

/// 浮层已经是 `role="menu"` 并带着读屏名：里面的 `Menu` 据此不再自己叠一层 menu。
/// 菜单有提示段（`Menu notice`）时，说明也要挂在浮层根上：调用处给浮层 `describedBy`、给 `Menu` `noticeId` 同一个 id（#680）
export const InLayerContext = createContext(false);

/// `dialog` 浮层里能聚焦的（反馈小窗的 Tab 焦点圈同用）
export const FOCUSABLE =
  'button:not(:disabled), [tabindex]:not([tabindex="-1"]), a[href], input, textarea';

/// 按 Esc 收起时焦点本来在不在浮层里或触发控件上：在才把焦点还给触发控件。用鼠标打开的（焦点在页面别处）
/// 不动焦点——还过去会被当成键盘焦点，在触发键上画一圈框（2026-10-06 真机，悬浮卡收起后留下黑框）
export function focusWasInside(
  active: unknown,
  layer: { contains: (node: never) => boolean } | null,
  trigger: { contains: (node: never) => boolean },
): boolean {
  if (active === null || active === undefined) return false;
  return Boolean(layer?.contains(active as never)) || trigger.contains(active as never);
}

/// Tab 在 `count` 项里转圈：`index` 是现在的焦点（-1＝不在浮层里），`back` 是 Shift+Tab；没有可聚焦的为 -1
export function cycleFocus(count: number, index: number, back: boolean): number {
  if (count === 0) return -1;
  if (index < 0) return back ? count - 1 : 0;
  return (index + (back ? count - 1 : 1)) % count;
}

/// 小浮层（DESIGN「浮层：下拉、提示框、提示条、确认框」的下拉 / 选择器一行）：`paper` + 1px `hairline` 边、
/// `float` 12 圆角 + `float` 投影。来源行的目标浮层、MCP 同名挑选浮层共用（原在来源管理页里，
/// 那一页随 D3 删除，搬到这里）。
///
/// 定位规则见 `placeLayer`：默认在触发控件下方 6 展开，下方放不下、上方放得下才往上翻；最大高度取
/// 朝向那一侧的剩余空间与 360 中较小的，超出在浮层内部滚动，滚动边缘渐隐（DESIGN「渐变只用于功能」）。
/// 点外面、Esc 关，不铺透明罩；页面滚动不关（触控板轻轻一碰就会滚，2026-10-08），浮层跟着触发控件挪，触发控件整个滚出窗口才关（`closeOnScroll` 的悬浮卡仍是一滚就收）。用 fixed 定位、挂到 body 上：触发控件在滚动的列表里、
/// 还可能在吸顶块里（来源行在来源片那一块里，那一块有自己的层叠上下文，挂在原处会被下面吸顶的列头盖住）。
/// 里面放一组选项时用 `Menu` + `MenuItem`（Menu.tsx），不再各写一套项的样式
export function FloatingLayer({
  trigger,
  onClose,
  className,
  label,
  describedBy,
  align = "start",
  role = "menu",
  autoFocus = true,
  onHover,
  list = false,
  paused = false,
  centered = false,
  closeOnScroll = false,
  children,
}: {
  trigger: HTMLElement;
  onClose: () => void;
  /// 水平对齐触发控件：`start`（默认）左沿对齐；`end` 右沿对齐、向左展开——触发键在行尾或小标题行右端时
  /// （侧栏的排序下拉），浮层留在触发键所在的那一栏里，不伸到旁边去
  align?: "start" | "end";
  /// 挂在滚动区上：宽度、内边距、纵向排列由它定（里面是 `Menu` 时不用给，Menu 自己定）
  className?: string;
  label: string;
  /// 读屏说明：指向浮层里一段说明的 id（菜单的提示段，同 `Menu noticeId`，#680）。没有说明不给
  describedBy?: string;
  /// 里面是一组选项（默认 `menu`）；是一段可读、可复制的内容（`详情` 的原文）给 `dialog`
  role?: "menu" | "dialog";
  /// `dialog` 摆好位置就把焦点放进去（默认）。悬浮卡在悬停时出现，不抢焦点：给 false
  autoFocus?: boolean;
  /// 指针进出浮层（悬浮卡靠它在手挪进卡里时不收）
  onHover?: (inside: boolean) => void;
  /// 装一张长列表、锚在键上的对话框浮层：最高 480（`LIST_LAYER_CAP`），朝向那一侧不够高时
  /// 沿窗口往回挪到够高为止、可以盖住触发键——最小窗口里中间也露得出六七行（走查 2026-10-08）
  list?: boolean;
  /// 先让位给一个填短表单的弹窗（选模型浮层里的 `+ 提供商`）：浮层不关、藏起来（内容、滚动位置都留着）、不能操作
  /// （inert），点外面、Esc、滚动、Tab 都归弹窗；弹窗收起后原样回来。同一时刻只有一层（2026-10-08 画板 v59）
  paused?: boolean;
  /// 放在窗口正中（选模型浮层：大、背后有淡遮罩，锚在键上会被窗口边挤矮，2026-10-08 真机）：不跟触发控件走，
  /// 页面滚动不关、改窗口大小时重新居中。焦点照旧还给触发控件（`trigger`），点外面、Esc 照旧关
  centered?: boolean;
  /// 页面一滚就关（悬浮卡：手没在它上面，滚动就是用户在看别处）。默认不关：浮层跟着触发控件重新定位
  closeOnScroll?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<LayerPlacement | null>(null);
  /// 居中的：改窗口大小时重画一次、重新居中
  const [, setViewport] = useState(0);
  /// 页面滚动时加一，逼下面那个每次渲染都量的 layout effect 按触发控件的新位置重放
  const [, setScrolled] = useState(0);
  /// 滚动边缘渐隐：上面 / 下面还有被裁掉的行时，那一边出 16px 渐隐
  const fade = useEdgeFades(scrollRef);

  // 每次渲染后重量一次：内容变了（MCP 差异取回来、勾选改了行）也按新尺寸放。
  // 自然高度＝外框高 − 滚动区可见高 + 滚动区内容高，不受当前最大高度影响；位置没变就不 setState
  useLayoutEffect(() => {
    const el = ref.current;
    const scroll = scrollRef.current;
    if (!el || !scroll) return;
    const size = {
      width: el.offsetWidth,
      height: el.offsetHeight - scroll.clientHeight + scroll.scrollHeight,
    };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    // 触发键在提示条里（退回不完整那一窗句首的「!」，#498）：挨着整个提示条放，不挨键——挨键会压在提示条上半截
    const a = (trigger.closest<HTMLElement>(".ss-toast") ?? trigger).getBoundingClientRect();
    const next = centered
      ? centerLayer(size, viewport)
      : placeLayer(
          { top: a.top, bottom: a.bottom, left: a.left, right: a.right },
          size,
          viewport,
          list ? { align, cap: LIST_LAYER_CAP, slide: true } : { align },
        );
    setPos((prev) =>
      prev &&
      prev.top === next.top &&
      prev.left === next.left &&
      prev.maxHeight === next.maxHeight &&
      prev.side === next.side
        ? prev
        : next,
    );
  });

  useEffect(() => {
    if (paused) return;
    // 锚在原处的提示条（FloatingToast）挂在 body 上、不在浮层里：点它的键（`撤销`、×）不算点外面——不然选模型浮层里
    // 「已恢复默认顺序 · 撤销」一按，浮层就收起了（2026-10-08 真机）
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (ref.current?.contains(target) ||
        trigger.contains(target) ||
        (target instanceof Element && target.closest(".ss-floattoast") !== null));
    const onKeyDown = (event: KeyboardEvent) => {
      // `dialog`（详情的原文）：焦点留在浮层里转圈，Tab 不会走到后面的列表、也不会因滚动把浮层关掉（Codex 复审 7/7）
      if (event.key === "Tab" && role === "dialog" && ref.current) {
        // 自己管键盘的一行（选模型浮层的已选区：一个 Tab 站）把里面的键标成 tabIndex -1，Tab 不停在它们上面
        const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
          (el) => el.tabIndex >= 0,
        );
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = cycleFocus(items.length, at, event.shiftKey);
        if (next >= 0) {
          event.preventDefault();
          event.stopPropagation();
          items[next].focus({ preventScroll: true });
        }
        return;
      }
      if (event.key !== "Escape") return;
      // 捕获阶段接走：不让页面把 Esc 当成返回 / 取消选择
      event.stopPropagation();
      event.preventDefault();
      const giveBack = focusWasInside(document.activeElement, ref.current, trigger);
      onClose();
      if (giveBack) trigger.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!inside(event.target)) onClose();
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      const a = trigger.getBoundingClientRect();
      const gone = anchorOutOfView(a, { width: window.innerWidth, height: window.innerHeight });
      if (closeOnScroll || gone) onClose();
      else setScrolled((n) => n + 1);
    };
    // 居中的不跟触发控件：页面滚动不关，改窗口大小时重新居中
    const onResize = centered ? () => setViewport((n) => n + 1) : onClose;
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    if (!centered) document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [trigger, onClose, role, paused, centered, closeOnScroll]);

  // `dialog` 一摆好位置（之前是 visibility: hidden，聚焦不了）就把焦点放进去：标了 `data-layer-focus` 的那一块里第一个
  // 能聚焦的（选模型浮层的搜索框），没标就是整个浮层里第一个（详情的原文）。
  // 程序放的焦点不滚动页面，焦点框按输入方式画（inputModality）
  const focused = useRef(false);
  useEffect(() => {
    if (role !== "dialog" || !autoFocus || pos === null || focused.current) return;
    focused.current = true;
    const root = ref.current;
    const marked = root?.querySelector("[data-layer-focus]");
    (
      marked?.querySelector<HTMLElement>(FOCUSABLE) ?? root?.querySelector<HTMLElement>(FOCUSABLE)
    )?.focus({ preventScroll: true });
  }, [role, autoFocus, pos]);

  // 从确认框里打开的（确认框里的「更多」项目列表）：浮在确认框上面，不被它盖住；从提示条里打开的（「!」的原文）同理
  const over = trigger.closest(".ss-confirm")
    ? " ss-layer--over-confirm"
    : trigger.closest(".ss-toast")
      ? " ss-layer--over-toast"
      : "";
  const layer = (
    <div
      ref={ref}
      className={`ss-layer${over}`}
      role={role}
      aria-label={label}
      aria-describedby={describedBy}
      inert={paused || undefined}
      onPointerEnter={onHover ? () => onHover(true) : undefined}
      onPointerLeave={onHover ? () => onHover(false) : undefined}
      style={
        pos && !paused
          ? { top: pos.top, left: pos.left, maxHeight: pos.maxHeight }
          : { ...pos, visibility: "hidden" }
      }
    >
      <FadeViewport fade={fade}>
        <div
          ref={scrollRef}
          className={className ? `ss-layer__scroll ${className}` : "ss-layer__scroll"}
        >
          <InLayerContext.Provider value={role === "menu"}>{children}</InLayerContext.Provider>
        </div>
      </FadeViewport>
    </div>
  );
  return typeof document === "undefined" ? layer : createPortal(layer, document.body);
}

/// 淡遮罩（DESIGN「Elevation」：--veil × --veil-soft）：浮层背后整窗一层，只把页面推后一点，不是弹窗的遮罩。
/// 挂到 body 上；点它＝点外面，由浮层自己接。`away`：先藏起来（浮层让位给填短表单的弹窗时，弹窗自己有遮罩）。
/// 选模型浮层、每页顶部提示的浮层（#579）共用
export function Veil({ away = false }: { away?: boolean }) {
  const veil = <div className="ss-veil" data-away={away || undefined} aria-hidden="true" />;
  return typeof document === "undefined" ? veil : createPortal(veil, document.body);
}
