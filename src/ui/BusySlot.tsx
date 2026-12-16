import {
  cloneElement,
  isValidElement,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { FocusEvent, ReactNode, RefObject } from "react";
import type { ToastAlign } from "../layerPlace.ts";
import { FloatingToast } from "./FloatingToast.tsx";
import { Spinner, useBusyShown } from "./Spinner.tsx";

/// 触发键原位忙碌（DESIGN「反馈的两种形态 › 忙碌」「忙碌指示：只在用户等的地方，带文字」）。
///
/// **全应用只有这一个 0.3 秒门槛**（`useBusyShown`）：`busy` 一起，这颗键当即点不动、外观不变；
/// 更快做完的什么都不显示（不闪一下）；过了门槛才按形态露出「在忙」。三种形态，按那颗键周围放不放得下一句话选：
/// - `replace`（默认）：键原位换成 14 宽刻度 + 一句（`正在重启 Codex`）。放得下一句话的地方都用它
/// - `dim`：键留在原位、变淡到 `--busy-dim`，不换字——键本身就是那个记号、旁边放不下一句（表格选择行的一点）
/// - `float`：键留在原位锁着，一句话浮在键下方（纸窗 `BusyToast`，同提示条的位置规则）——键很小、
///   结果提示稍后也出在同一个位置（格子）
/// - `key`：键始终是同一颗、不重挂（键盘按下后焦点留在它上面）；过了门槛键原位、宽度不变，平贴禁用的样子，
///   字换成画在键里的 14 宽刻度，不出「正在…」。调用方给键 `ariaDisabled`（不用 disabled：留在 Tab 顺序与可访问树里）、
///   把读屏名换成那一句，并放进提示框（托盘：位置窄、紧挨着刚按下的键；DESIGN-components「忙碌」例外三）
///
/// `replace` 形态的焦点（#440）：键持有焦点时，换形后那一句接住、忙完还给键，见 `ReplaceSlot`。
/// 只给用户发起、正在等的事；后台例行读取不显示忙碌。完成（`busy` 落下）即恢复原样

export type BusyMode = "replace" | "dim" | "float" | "key";

export interface BusySlotProps {
  /// 触发的那颗键此刻在等
  busy: boolean;
  /// 忙什么：`正在重启 Codex`；同时作读屏文本
  label: string;
  /// 触发键本身
  children: ReactNode;
  /// 过了门槛怎么露出「在忙」，见上
  mode?: BusyMode;
  /// `replace`：给那一句换外观时用（默认 13 `ink-mute`、刻度与字间距 6）
  className?: string;
  /// `float`：浮窗的水平对齐（默认居中于键）
  align?: ToastAlign;
  /// `replace`：那一句不做读屏的 live 区（进度会逐次变的，如 `正在下载 0.2.0 · 43%`，由调用方另说一句）
  silent?: boolean;
  /// `replace`：忙完键已经不在了（结果让面板收起）时焦点落哪；不给就找最近的 `data-focus-fallback` 祖先
  fallbackFocus?: FallbackFocus;
  /// 外面包的 Tooltip 经 cloneElement 挂上来的：`key` 形态转给键本身，不吞掉
  "aria-describedby"?: string;
}

export function BusySlot({
  busy,
  label,
  children,
  mode = "replace",
  className,
  align,
  silent = false,
  fallbackFocus,
  "aria-describedby": describedBy,
}: BusySlotProps) {
  const shown = useBusyShown(busy);

  if (mode === "key") {
    // 忙闲同一棵树：包层一直在、键一直是第 0 个孩子，只换类与刻度——键不重挂，焦点不丢。
    // 忙时键的读屏名就是那一句，提示框说的也是它：不再挂描述，免得念两遍
    const key =
      describedBy && !busy && isValidElement<{ "aria-describedby"?: string }>(children)
        ? cloneElement(children, { "aria-describedby": describedBy })
        : children;
    return (
      <span
        className={shown ? "ss-busyslot-key is-busy" : "ss-busyslot-key"}
        aria-busy={busy || undefined}
      >
        {key}
        {shown ? (
          <span className="ss-busyslot-key__tick" aria-hidden="true">
            <Spinner size={14} label={label} />
          </span>
        ) : null}
      </span>
    );
  }

  if (mode === "dim") {
    // 包层一直在（空闲时不带任何样子）：键不因忙闲重挂
    const classes = ["ss-busyslot-dim"];
    if (busy) classes.push("is-locked");
    if (shown) classes.push("is-dim");
    return (
      <span className={classes.join(" ")} aria-busy={busy || undefined}>
        {children}
      </span>
    );
  }

  if (mode === "float") {
    // 包层是浮窗的锚：键照旧、锁着，一句话浮在它下方
    return (
      <span
        className={busy ? "ss-busyslot-float is-locked" : "ss-busyslot-float"}
        aria-busy={busy || undefined}
      >
        {children}
        {shown ? (
          <FloatingToast align={align}>
            <BusyToast label={label} />
          </FloatingToast>
        ) : null}
      </span>
    );
  }

  return (
    <ReplaceSlot
      busy={busy}
      shown={shown}
      label={label}
      className={className}
      silent={silent}
      fallbackFocus={fallbackFocus}
    >
      {children}
    </ReplaceSlot>
  );
}

/// 能接焦点的东西（键、链接、输入、带 tabindex 的）
const FOCUSABLE =
  'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
/// 找祖先时连 `tabindex="-1"` 的（对话框、面板自己）也算
const FOCUSABLE_ANCESTOR = `${FOCUSABLE},[tabindex]`;
/// 读屏的 live 区（忙碌期间给它 `aria-busy`，里面换形不再被念第二遍）
const LIVE_REGION =
  '[role="status"],[role="alert"],[role="log"],[aria-live]:not([aria-live="off"])';

/// 键已经不在时焦点落哪：调用处指定的落点（ref，或返回元素的函数——结果出来、页面换了之后才调，
/// 也会在槽卸掉之前先调一次）。不指定就找最近的、带 `data-focus-fallback`（`tabIndex=-1`、不画焦点环）的祖先
export type FallbackFocus = RefObject<HTMLElement | null> | (() => HTMLElement | null | undefined);

/// 把焦点交给一个落点。落点平时不可聚焦（`data-focus-fallback` 的容器、节名）：放焦点的这一刻才临时给
/// `tabindex=-1`，失焦就摘掉——常驻的 tabindex 会让鼠标点按钮（WebKit 本不给焦点）时焦点被它吸走
function focusLanding(el: HTMLElement) {
  if (!el.matches(FOCUSABLE_ANCESTOR)) {
    el.setAttribute("tabindex", "-1");
    const outline = el.style.outline;
    el.style.outline = "none";
    el.addEventListener(
      "blur",
      () => {
        el.removeAttribute("tabindex");
        el.style.outline = outline;
      },
      { once: true },
    );
  }
  el.focus({ preventScroll: true });
}

function resolveFallback(f: FallbackFocus | undefined): HTMLElement | null {
  try {
    const el = typeof f === "function" ? f() : f?.current;
    return el ?? null;
  } catch {
    return null;
  }
}

/// 替换形态。包层一直在（`display: contents`，不占盒子）：键不因忙闲重挂，焦点不在 0.3 秒门槛前就丢；
/// 过了门槛键被卸掉、换成那一句——若键正持有焦点，那一句（`tabIndex=-1`）当场接住，忙完还给**按下的那颗键**
/// （槽里有几颗键时按序号还）；键已不在（面板、提示条随结果收起）就交给调用处指定的落点，没指定就是最近的
/// `data-focus-fallback` 祖先，再不然最近的能聚焦的祖先（DESIGN-components「忙碌」焦点一条）。
/// 读屏：接住焦点的那一句靠焦点念一次，所以此时关掉它的 live 区（`aria-live="off"`），不再靠播报念第二遍；
/// 没持有焦点（鼠标点的、焦点在别处）仍是 `role="status"` 播报一次。外面若还套着 live 区（提示条、带 ! 的灰面板），
/// 换形期间给它 `aria-busy`（赶在结果写进去之前摘），里面的换形不被它再念一遍
function ReplaceSlot({
  busy,
  shown,
  label,
  className,
  silent,
  fallbackFocus,
  children,
}: {
  busy: boolean;
  shown: boolean;
  label: string;
  className?: string;
  silent: boolean;
  fallbackFocus?: FallbackFocus;
  children: ReactNode;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  // 包层里的东西此刻是否持有焦点（focusin / focusout 记下）；state 只管读屏的 live 区开关
  const held = useRef(false);
  const [holding, setHolding] = useState(false);
  const setHeld = (v: boolean) => {
    held.current = v;
    setHolding(v);
  };
  // 按下的那颗键在槽里是第几个能聚焦的
  const heldIndex = useRef(0);
  // 上一次提交时包层的父节点：自己被卸掉时 ref 已空，要靠它找祖先
  const parent = useRef<HTMLElement | null>(null);
  const wasShown = useRef(false);
  const live = useRef({ busy, fallbackFocus });
  live.current = { busy, fallbackFocus };

  const keys = () =>
    host.current ? Array.from(host.current.querySelectorAll<HTMLElement>(FOCUSABLE)) : [];

  const onFocus = (e: FocusEvent<HTMLSpanElement>) => {
    if (e.target !== status.current) {
      const at = keys().indexOf(e.target as HTMLElement);
      if (at >= 0) heldIndex.current = at;
    }
    setHeld(true);
  };
  const onBlur = (e: FocusEvent<HTMLSpanElement>) => {
    if (e.relatedTarget) {
      setHeld(false);
      return;
    }
    // 没有去处：用户真的挪走（点空白）、持焦点的节点被卸掉了（不算）、还是切到别的 App（整个窗口失焦，不算）
    const target = e.target;
    setTimeout(() => {
      if (target.isConnected && document.hasFocus()) setHeld(false);
    }, 0);
  };

  // 键已不在：落点在摘除之前先算好（调用处的落点、`data-focus-fallback` 祖先、最近的能聚焦的祖先），
  // 等这一轮提交完了再挑第一个还在文档里的放焦点（卸掉的祖先此时才见分晓）
  const fallBack = () => {
    const f = live.current.fallbackFocus;
    const before = resolveFallback(f);
    const chain: HTMLElement[] = [];
    for (let el = parent.current; el; el = el.parentElement) {
      if (el.hasAttribute("data-focus-fallback")) chain.push(el);
    }
    const near = parent.current?.closest<HTMLElement>(FOCUSABLE_ANCESTOR);
    setTimeout(() => {
      const now = document.activeElement;
      if (now && now !== document.body && now.isConnected) return;
      const next = [resolveFallback(f), before, ...chain, near].find((el) => el?.isConnected);
      if (next) focusLanding(next);
    }, 0);
  };

  useLayoutEffect(() => {
    parent.current = host.current?.parentElement ?? null;
    if (shown && !wasShown.current) {
      wasShown.current = true;
      if (held.current) status.current?.focus({ preventScroll: true });
    } else if (!shown && wasShown.current) {
      wasShown.current = false;
      if (held.current) {
        const list = keys();
        const key = list[heldIndex.current] ?? list[0];
        if (key) key.focus({ preventScroll: true });
        else fallBack();
      }
    }
  }, [shown]);

  // 连包层一起卸掉（结果让面板收起）而焦点还在这一槽上（那一句或还没换形的键）：交给落点，不落到 body
  useLayoutEffect(
    () => () => {
      if ((wasShown.current || live.current.busy) && held.current) fallBack();
    },
    [],
  );

  // 外面套着 live 区：换形（过了门槛）期间给它 aria-busy，几处同时忙就数着，最后一处完了才摘。
  // 摘要赶在结果写进去之前：`busy` 落下的这一次渲染里就摘（渲染先于这一次提交的所有 DOM 写入），
  // 不等提交后的清理；槽连同结果一起卸掉时，用插入期清理（比布局期清理早）
  const region = useRef<HTMLElement | null>(null);
  const release = () => {
    const el = region.current;
    if (!el) return;
    region.current = null;
    const next = Number(el.dataset.busyCount ?? 0) - 1;
    if (next > 0) {
      el.dataset.busyCount = String(next);
    } else {
      delete el.dataset.busyCount;
      el.removeAttribute("aria-busy");
    }
  };
  if (!busy) release();
  useInsertionEffect(() => release, []);
  useLayoutEffect(() => {
    if (!shown || region.current) return;
    const el = host.current?.parentElement?.closest<HTMLElement>(LIVE_REGION);
    if (!el) return;
    region.current = el;
    el.dataset.busyCount = String(Number(el.dataset.busyCount ?? 0) + 1);
    el.setAttribute("aria-busy", "true");
  }, [shown]);

  return (
    <span
      ref={host}
      className={busy && !shown ? "ss-locked" : "ss-busyhost"}
      data-busyslot=""
      aria-busy={busy && !shown ? "true" : undefined}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {shown ? (
        <span
          ref={status}
          className={className ? `ss-busyslot ${className}` : "ss-busyslot"}
          role={silent ? undefined : "status"}
          aria-live={holding ? "off" : undefined}
          tabIndex={-1}
        >
          {/* 字就在旁边：刻度自己的读屏名不再念第二遍 */}
          <Spinner size={14} label={label} decorative />
          <span>{label}</span>
        </span>
      ) : (
        children
      )}
    </span>
  );
}

/// 浮起的「在忙」一窗（提示条的忙碌形态，`Toast busy=` 也画它）：同成功提示条的纸窗、单行高 32，
/// 句首 14 宽刻度 + 一句 13 `ink-mute`。不自己消失：忙完由调用方撤下、换成结果提示条（同一个位置）。
/// 位置不归它管：放进 `FloatingToast`（`BusySlot mode="float"` 自己放）
export function BusyToast({ label }: { label: string }) {
  return (
    <div className="ss-toast ss-toast--routine ss-toast--busy" role="status">
      <Spinner size={14} label={label} />
      <span>{label}</span>
    </div>
  );
}
