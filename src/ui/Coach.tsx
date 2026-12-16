import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { t } from "../i18n.ts";
import { Button } from "./Button.tsx";

/// 箭头离气泡边的距离（箭头中线）：气泡往左展开时箭头在右端这么远，往右展开时在左端这么远
const ARROW_INSET = 28;
/// 气泡离窗口四边至少这么远（同提示框、浮层）
const EDGE = 16;
/// 气泡顶离目标底的距离（箭头尖露在这一段里）
const GAP = 10;

/// 气泡摆在哪：目标正下方 10，箭头对着目标的中线。先往左展开（箭头在右端，目标多在行尾、表格的格子多在右侧），
/// 左边放不下才往右展开；再夹进窗口四边各留 16。给了 `bounds`（浮层、表格面板的左右沿）时夹进它左右各 16——
/// 挂在浮层里时伸出浮层的那一截会被浮层裁掉（走查 2026-10-07）。`arrowX` 是箭头中线离气泡左沿的距离
export function placeCoach(
  anchor: { left: number; right: number; bottom: number },
  size: { width: number },
  viewport: { width: number },
  bounds?: { left: number; right: number },
): { left: number; top: number; arrowX: number } {
  const center = (anchor.left + anchor.right) / 2;
  const min = Math.max(EDGE, (bounds?.left ?? 0) + EDGE);
  const max = Math.min(viewport.width, bounds?.right ?? viewport.width) - EDGE - size.width;
  let left = center - (size.width - ARROW_INSET);
  if (left < min) left = center - ARROW_INSET;
  left = Math.max(min, Math.min(left, max));
  const arrowX = Math.max(ARROW_INSET / 2, Math.min(center - left, size.width - ARROW_INSET / 2));
  return { left, top: anchor.bottom + GAP, arrowX };
}

/// 从探针（气泡外层那个一直在的 status 区）找元素：目标、夹在谁的左右沿之内
type Finder = (probe: HTMLElement) => Element | null | undefined;

export interface CoachProps {
  /// 箭头指着的控件（skill 表里刚变成软链接的那一格）：元素，或从探针找它；找不到时不出
  anchor: HTMLElement | null | Finder;
  /// 水平夹在哪个元素的左右沿之内（表格面板）；不给时在浮层里夹进浮层（`.ss-layer`），否则夹进窗口
  bounds?: Finder;
  /// 此刻出不出（只出一次由调用方经 `coachStore` 管）
  open: boolean;
  /// 一句话：做完这件事之后发生了什么、下一步在哪
  children: ReactNode;
  /// 点「知道了」；出着的时候页面滚动（任一滚动容器）或窗口改大小也收起，走同一个出口
  onDismiss: () => void;
  /// 真正摆出来了（量到目标、写好位置）的那一刻，每次打开调一次：调用方此时才记「看过」
  onPlaced?: () => void;
  /// 打开那一刻目标不在窗口里（滚走了、找不到）：这一次不出，调用方照常出提示条、不记看过。
  /// 不给时等下一次渲染再量（样张页里目标元素晚一轮才有）
  onMissed?: () => void;
}

/// 引导气泡（DESIGN-components「引导气泡 Coach」，#265 立、#342 退役、#488 复活）：用户第一次做完某件事后，指着某个控件
/// 说一句话——纸面 + hairline 边 + 浮层投影 + 指向目标的小箭头，一句话（13 `ink`）+ `知道了`。它替代常挂的说明句；
/// 全应用每种只出一次（`src/coach.ts`，记在设置里）。不抢焦点；读屏把这句话当提示读出（外层是一直在的 `status` 区，
/// 句子出来时读）。出现时淡入并下落 4px（`--dur-push`），减少动态效果时直接出现。
/// 挂在调用方的 DOM 里（不挂 body）：在浮层里时点它不算点外面、Tab 也走得到 `知道了`；位置是 fixed，
/// **出现的那一刻量一次目标**；之后页面一滚动、窗口一改大小就收起（指着的那一格挪走了，气泡不悬在别处）。
/// 目标不在窗口里时这次不出（`onMissed`），被二级页盖住（`inert`）时藏着、收起后再出。
/// 调用方让它一直挂着、只切 `open`：`status` 区先在，句子后来才填进去，读屏才会读
export function Coach({
  anchor,
  bounds,
  open,
  children,
  onDismiss,
  onPlaced,
  onMissed,
}: CoachProps) {
  const liveRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; arrowX: number } | null>(null);
  const [covered, setCovered] = useState(false);
  // 这一次打开已经报过「摆好了 / 不出」：每次打开各报一次
  const told = useRef(false);

  // 还没摆好时每次渲染都试一次（目标元素可能下一轮渲染才有）；摆好之后不再量
  useLayoutEffect(() => {
    if (!open) {
      told.current = false;
      if (pos !== null) setPos(null);
      return;
    }
    const probe = liveRef.current;
    if (pos !== null || !probe || !ref.current || probe.closest("[inert]")) return;
    const target = typeof anchor === "function" ? anchor(probe) : anchor;
    const a = target?.getBoundingClientRect();
    if (!a || a.bottom <= 0 || a.top >= window.innerHeight) {
      if (onMissed && !told.current) {
        told.current = true;
        onMissed();
      }
      return;
    }
    // 夹在谁的左右沿之内：调用方给的，或它所在的浮层（浮层会裁掉伸出去的部分）
    const box = (bounds?.(probe) ?? probe.closest(".ss-layer"))?.getBoundingClientRect();
    setPos(
      placeCoach(
        { left: a.left, right: a.right, bottom: a.bottom },
        { width: ref.current.offsetWidth },
        { width: window.innerWidth },
        box ? { left: box.left, right: box.right } : undefined,
      ),
    );
    if (onPlaced && !told.current) {
      told.current = true;
      onPlaced();
    }
  });

  // 摆出来之后：页面滚动（捕获阶段，任一滚动容器都算）或窗口改大小就收起，指着的那一格已经不在原处
  const placed = open && pos !== null;
  useEffect(() => {
    if (!placed) return;
    const close = () => onDismiss();
    document.addEventListener("scroll", close, { capture: true, passive: true });
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("scroll", close, { capture: true });
      window.removeEventListener("resize", close);
    };
  }, [placed, onDismiss]);

  // 被二级页盖住（#root 加了 inert）时藏起来，收起再露出来
  useEffect(() => {
    const probe = liveRef.current;
    if (!open || !probe || typeof MutationObserver === "undefined") return;
    const check = () => setCovered(probe.closest("[inert]") !== null);
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["inert"],
      subtree: true,
    });
    return () => observer.disconnect();
  }, [open]);

  const style: CSSProperties | undefined =
    pos && !covered
      ? ({ left: pos.left, top: pos.top, "--arrow-x": `${pos.arrowX}px` } as CSSProperties)
      : { visibility: "hidden" };

  return (
    <div ref={liveRef} className="ss-coach-live" role="status">
      {open ? (
        <div ref={ref} className="ss-coach" style={style}>
          <span className="ss-coach__text">{children}</span>
          <Button size="compact" onClick={onDismiss}>
            {t("common.coach.ok")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
