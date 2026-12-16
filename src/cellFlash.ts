import type { Dot } from "./cellState";

/// 刚写入的一批格（DESIGN-components「格子记号 › 刚写入」）：每一格写成后该是什么样子。
/// 表格只在格子当前的点等于它时才播——写入失败弹回原样时不播，弹回的那一格也随即摘掉。
/// `nonce` 变了才算新的一批
export interface CellFlash {
  to: Record<string, Dot>;
  nonce: number;
}

/// 拼一批：几组「这些格 → 写成后的样子」（挪过去：目标格 ●、原处 ○）
export function cellFlash(...groups: (readonly [readonly string[], Dot])[]): CellFlash {
  const to: Record<string, Dot> = {};
  for (const [keys, dot] of groups) for (const key of keys) to[key] = dot;
  return { to, nonce: Date.now() };
}

/// 正在播的一格：写成后的样子、按行错开的延迟、到点摘掉的时刻（毫秒，同 `performance.now()`）
export interface FlashEntry {
  to: Dot;
  delay: number;
  until: number;
}

/// 时长都从 tokens.css 读（`motionMs`），减少动态效果时全是 0
export interface FlashTimings {
  /// 最长的一段（涟漪，`--dur-fill-ripple`）：播完就摘
  ripple: number;
  /// 每行晚多少（`--dur-fill-stagger`）
  stagger: number;
  /// 整批错开的总时长封顶（`--dur-fill-stagger-max`）：行多时每行的步长跟着缩，不拖成多米诺骨牌
  staggerMax: number;
}

/// 每行的步长：一行（含单格）不错开；行少时照旧 `stagger`，行多时 `staggerMax ÷ (行数 − 1)`
export function staggerStep(rows: number, stagger: number, staggerMax: number): number {
  if (rows < 2) return 0;
  return Math.min(stagger, staggerMax / (rows - 1));
}

/// 把新的一批并进正在播的格：按格合并，同一格以新的为准，别的格照旧各自到点摘——
/// 批量播到一半再点别的格，前一批不被截断。`rank`：格键 → 这一格的行在这一批里按表里的顺序排第几（不在表里的算 0）
export function addFlash(
  prev: ReadonlyMap<string, FlashEntry>,
  to: Record<string, Dot>,
  rank: ReadonlyMap<string, number>,
  now: number,
  t: FlashTimings,
): Map<string, FlashEntry> {
  const rows = rank.size === 0 ? 0 : Math.max(...rank.values()) + 1;
  const step = staggerStep(rows, t.stagger, t.staggerMax);
  const next = new Map(prev);
  for (const [key, dot] of Object.entries(to)) {
    const delay = (rank.get(key) ?? 0) * step;
    next.set(key, { to: dot, delay, until: now + delay + t.ripple });
  }
  return next;
}

/// 摘的计时两次之间至少隔这么久：一批几百格、按行错开时到点的时刻各不相同，逐个摘会把整张表重画几百遍。
/// 这不是动效时长（不进 tokens.css）：到点的格晚一点摘看不出来——动画已停在最后一帧，就是静止的样子
export const FLASH_SWEEP_MS = 100;

/// 到点的摘掉；一个都没到点时仍给一份新的（让调用方重新排下一次计时）
export function dropExpired(
  prev: ReadonlyMap<string, FlashEntry>,
  now: number,
): Map<string, FlashEntry> {
  return new Map([...prev].filter(([, f]) => f.until > now));
}

/// 弹回的格（当前的点已不是写成后的样子）摘掉：`bounced` 是看到弹回时那一格的条目还在等的样子。
/// 只摘仍在等那个样子的——快速反向再点（或 ⌘Z 快撤）时同一格已经并进了新的一条（等的是反过来的样子），
/// 那一条要播，不能被前一次渲染的旧名单删掉。一个都没有要摘的时原样返回
export function dropKeys(
  prev: ReadonlyMap<string, FlashEntry>,
  bounced: readonly (readonly [string, Dot])[],
): ReadonlyMap<string, FlashEntry> {
  const stale = bounced.filter(([k, to]) => prev.get(k)?.to === to);
  if (stale.length === 0) return prev;
  const next = new Map(prev);
  for (const [k] of stale) next.delete(k);
  return next;
}
