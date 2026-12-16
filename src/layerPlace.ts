/// 小浮层（来源页的目标浮层、`+ 来源`，MCP 的同名挑选浮层）的定位规则，纯函数、不碰 DOM。
///
/// - 默认从触发控件下方 `gap` 展开；只有下方放不下、上方放得下时才往上翻；
///   两边都放不下时选空间大的一侧，浮层内部滚动。
/// - 最大高度取「朝向那一侧剩余的可用空间」与 `cap`（约 360）中较小的；「放得下」按这个上限比，
///   内容再多也只要求放下 `cap` 那么高。装长列表、锚在键上的对话框浮层 `cap` 480、给 `slide`：
///   朝向那一侧不够高时沿窗口往回挪到够高为止（可以盖住触发控件）。
/// - 左右：左沿对齐触发控件；右边越界时改为右沿对齐触发控件；仍越界就贴着窗口边距。

export interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface LayerPlacement {
  top: number;
  left: number;
  /// 浮层的最大高度；内容更高时在浮层内部滚动
  maxHeight: number;
  side: "below" | "above";
}

export const LAYER_GAP = 6;
/// 离窗口边缘至少留这么多
export const LAYER_MARGIN = 16;
export const LAYER_CAP = 360;
/// 装长列表、锚在键上的对话框浮层的最高（选模型浮层 2026-10-08 起改为窗口正中，见 `centerLayer`）
export const LIST_LAYER_CAP = 480;

/// 触发控件是否已整个滚出窗口（上沿到下沿、左沿到右沿都在可视区外）：浮层锚着的东西看不见了，才没有再留着的意义
export function anchorOutOfView(
  anchor: AnchorRect,
  view: { width: number; height: number },
): boolean {
  return (
    anchor.bottom <= 0 ||
    anchor.top >= view.height ||
    anchor.right <= 0 ||
    anchor.left >= view.width
  );
}

export function placeLayer(
  anchor: AnchorRect,
  /// 浮层不设高度上限时的自然尺寸
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  /// `align`：`start`（默认）左沿对齐触发控件、右边放不下改右对齐；`end` 右沿对齐触发控件、向左展开
  /// （行尾、小标题行右端的触发键），左边放不下改左对齐。最后都夹在窗口左右边距之内
  /// `slide`：朝向那一侧不够 `min(内容, cap)` 高时，沿窗口往回挪到够高为止（夹在窗口边距之内，可以盖住触发控件，
  /// 同 macOS 弹出菜单）——长列表浮层在矮窗口里不至于只露一两行
  opts: {
    gap?: number;
    margin?: number;
    cap?: number;
    align?: "start" | "end";
    slide?: boolean;
  } = {},
): LayerPlacement {
  const gap = opts.gap ?? LAYER_GAP;
  const margin = opts.margin ?? LAYER_MARGIN;
  const cap = opts.cap ?? LAYER_CAP;
  const below = Math.max(0, viewport.height - margin - (anchor.bottom + gap));
  const above = Math.max(0, anchor.top - gap - margin);
  const need = Math.min(size.height, cap);
  const side =
    need <= below ? "below" : need <= above ? "above" : below >= above ? "below" : "above";
  let maxHeight = Math.min(cap, side === "below" ? below : above);
  let height = Math.min(size.height, maxHeight);
  let top = side === "below" ? anchor.bottom + gap : anchor.top - gap - height;
  if (opts.slide && maxHeight < need) {
    height = Math.min(need, Math.max(0, viewport.height - 2 * margin));
    maxHeight = height;
    top = side === "below" ? viewport.height - margin - height : margin;
  }

  const right = viewport.width - margin;
  let left: number;
  if (opts.align === "end") {
    left = anchor.right - size.width;
    if (left < margin) left = anchor.left;
  } else {
    left = anchor.left;
    if (left + size.width > right) left = anchor.right - size.width;
  }
  left = Math.max(margin, Math.min(left, right - size.width));
  return { top, left, maxHeight, side };
}

/// 大浮层放在窗口正中（选模型浮层，同填短表单的弹窗 `FormDialog` 的放法）：最高＝窗口高减上下各 `margin`（24），
/// 水平、垂直都居中；窗口比它窄时贴左边距。不看触发控件——它大、背后有遮罩，锚在键上会被窗口边挤矮（2026-10-08 真机）
export function centerLayer(
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 24,
): LayerPlacement {
  const maxHeight = Math.max(0, viewport.height - 2 * margin);
  const height = Math.min(size.height, maxHeight);
  return {
    top: Math.round((viewport.height - height) / 2),
    left: Math.max(margin, Math.round((viewport.width - size.width) / 2)),
    maxHeight,
    side: "below",
  };
}

// ===== 浮起的提示小窗（DESIGN「反馈的两种形态」「浮起小窗的位置」） =====

/// 提示小窗与锚点的间距：锚点正下方 4
export const TOAST_GAP = 4;
/// 提示小窗离窗口四边至少留这么多（DESIGN「出现的那一刻定位，之后钉在窗口上」：贴窗口四边留 16）
export const TOAST_MARGIN = 16;

/// 水平对齐：
/// - `center` 单格：居中于格；靠近边界右沿放不下时右对齐该格
/// - `start` 一行 / 来源片 / 设置项：左对齐锚点（行的名字）；放不下时右对齐锚点
/// - `end` 批量的键：右对齐该键右沿、向左展开；左边放不下时左对齐锚点
export type ToastAlign = "center" | "start" | "end";

export interface ToastPlacement {
  top: number;
  left: number;
  side: "below" | "above";
}

/// 提示小窗放哪：默认锚点正下方 `gap`；下方放不下、上方放得下才翻到上方——
/// 两种都**不盖住锚点**（被点的控件、它所说的那一格 / 那一行）。水平按 `align`，
/// 再夹进 `bounds`（面板左右沿；不给就是窗口）与窗口四边 16 之内。
/// 只在出现的那一刻算一次（FloatingToast），之后不随滚动重算
export function placeToast(
  anchor: AnchorRect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  opts: {
    align?: ToastAlign;
    gap?: number;
    margin?: number;
    bounds?: { left: number; right: number };
  } = {},
): ToastPlacement {
  return placeFloat(anchor, size, viewport, {
    ...opts,
    prefer: "below",
    gap: opts.gap ?? TOAST_GAP,
    margin: opts.margin ?? TOAST_MARGIN,
  });
}

// ===== 提示框（DESIGN「提示框」） =====

/// 提示框与触发控件的间距：正上方（或正下方）6
export const TIP_GAP = 6;
/// 提示框离窗口四边至少留这么多（与 ui.css `.ss-tip.is-floating` 的最大宽同一个数）
export const TIP_MARGIN = 16;

/// 提示框放哪：默认触发控件正上方 6、水平居中（`prefer` / `align` 可改）；
/// 优先一侧放不下、另一侧放得下才翻过去；居中出窗时对齐外侧边，最后夹进窗口四边 16 之内。
/// 只在出现的那一刻算一次（Tooltip），之后滚动即收起，不重算
/// `bounds`：触发控件在弹窗里时给弹窗的左右沿——提示框不出弹窗（走查 2026-10-08）
export function placeTip(
  anchor: AnchorRect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  opts: {
    prefer?: "above" | "below";
    align?: ToastAlign;
    bounds?: { left: number; right: number };
  } = {},
): ToastPlacement {
  return placeFloat(anchor, size, viewport, {
    prefer: opts.prefer ?? "above",
    align: opts.align,
    gap: TIP_GAP,
    margin: TIP_MARGIN,
    bounds: opts.bounds,
  });
}

/// 弹窗键区里的键的提示框（走查 2026-10-08：禁用的「保存」把原因弹到上方，盖住了键区上面那一句、还出了弹窗）：
/// 放在这一行键左边的空白里（`row`：内容左沿到第一颗键的左沿），右沿离键 `TIP_GAP`，与触发的键上下居中——
/// 同列表行的提示框「放在该行同一行的空白处」。左边那一截放不下给 null，调用方照常放到上方
export function placeTipBeside(
  anchor: AnchorRect,
  size: { width: number; height: number },
  row: { left: number; right: number },
): { top: number; left: number } | null {
  const right = row.right - TIP_GAP;
  if (right - size.width < row.left) return null;
  return {
    top: (anchor.top + anchor.bottom) / 2 - size.height / 2,
    left: right - size.width,
  };
}

/// 提示小窗与提示框共用的一套：锚点上 / 下方 `gap`，`prefer` 一侧放不下、另一侧放得下才翻；
/// 两侧都放不下（窗口太矮）时留在 `prefer` 一侧、夹回窗口里。水平见 `ToastAlign`
function placeFloat(
  anchor: AnchorRect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  opts: {
    prefer: "above" | "below";
    align?: ToastAlign;
    gap: number;
    margin: number;
    bounds?: { left: number; right: number };
  },
): ToastPlacement {
  const align = opts.align ?? "center";
  const { gap, margin } = opts;

  const belowTop = anchor.bottom + gap;
  const aboveTop = anchor.top - gap - size.height;
  const fitsBelow = belowTop + size.height <= viewport.height - margin;
  const fitsAbove = aboveTop >= margin;
  const side =
    opts.prefer === "below"
      ? !fitsBelow && fitsAbove
        ? "above"
        : "below"
      : !fitsAbove && fitsBelow
        ? "below"
        : "above";
  // 两边都放不下（窗口太矮）：最后一招，夹回窗口里（顶边优先）
  const top = Math.max(
    margin,
    Math.min(side === "below" ? belowTop : aboveTop, viewport.height - margin - size.height),
  );

  const lo = Math.max(margin, opts.bounds?.left ?? margin);
  const hi = Math.min(viewport.width - margin, opts.bounds?.right ?? viewport.width - margin);
  const w = size.width;
  let left: number;
  if (align === "center") {
    left = (anchor.left + anchor.right) / 2 - w / 2;
    if (left + w > hi) left = anchor.right - w;
    if (left < lo) left = anchor.left;
  } else if (align === "start") {
    left = anchor.left;
    if (left + w > hi) left = anchor.right - w;
  } else {
    left = anchor.right - w;
    if (left < lo) left = anchor.left;
  }
  left = Math.max(lo, Math.min(left, hi - w));
  return { top, left, side };
}
