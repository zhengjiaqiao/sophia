/// 按内容定宽的表格怎么分宽（#494 列宽 ③ 抽出来，#503）：各列先取想要的宽（内容宽，上下限由调用方按页夹好），
/// 放不下时按 `shrink` 的顺序一步一步收，有余量时按 `grow` 的顺序依次给，再有余留在表格右边。纯函数，不量字。
///
/// 用在位置页的表格（存放位置页 / 配置文件页原来的表格排法 `SourcesPage` 已随 #638 / #646 的分节改版去掉）：
/// - 位置页的表格（`Matrix.tsx` `matrixLayout`）：复选列 34 是 `fixed`；名称列想要内容宽（夹在 200–360），有余量时至多
///   内容宽 + 80（`max`）；agent 列是同宽的一组（`count`），起步 44、至多 64，余量平分、取整零头留右；生效范围、存放位置
///   不吃余量（不给 `max`）。收列顺序 Skills 是「存放位置 → 生效范围 72 → 名称 200」，存放位置只差几 px 时从名称让出
///   （`borrow`）；MCP 没有存放位置，是「名称 246 → 生效范围 72 → 名称 200」。选择行左段横跨的几列用 `span`
export interface FitColumn {
  id: string;
  /// 同宽的几列（agent 列）算一组：宽是每一列的，收与加都按列平分。不给就是 1
  count?: number;
  /// 想要的宽（每一列）
  want: number;
  /// 有余量时加到多宽为止（每一列）；不给＝不吃余量
  max?: number;
}

/// 放不下时的一步：把 `id` 这一列收到 `to` 为止（已经比它窄的不动）。同一列可以出现几次、每次收到不同的下限
/// （MCP：名称先收到 246，生效范围收完再收到 200）
export interface FitStep {
  id: string;
  to: number;
}

export interface FitOptions {
  /// 能用的宽（面板）
  width: number;
  /// 不参与分配的固定宽（复选列）
  fixed?: number;
  columns: ReadonlyArray<FitColumn>;
  /// 放不下时依次收；都收完还放不下，表格就超出 `width`（下限优先于不超宽）
  shrink: ReadonlyArray<FitStep>;
  /// 有余量时依次给谁（每列加到自己的 `max`）；空＝余量全留右
  grow: ReadonlyArray<string>;
  /// 例外：`to` 列收到比 `target`（不给就是它想要的宽）窄、差得不超过 `within` 时，改从 `from` 列让出这几 px，
  /// 把 `to` 补到 `target`（`from` 不低于 `floor`）。Skills 的 `target` 是存放位置的短形宽（每行至少写全 `来源名 · keep`）
  borrow?: { to: string; from: string; within: number; floor: number; target?: number };
  /// 几列合起来至少这么宽（选择行左段横跨名称 + 生效范围 + 存放位置）：不够时只用余量加宽 `widen`，加的部分算进它的 `max`
  span?: { ids: ReadonlyArray<string>; atLeast: number; widen: string };
}

export interface FitResult {
  /// 列 id → 每一列的宽（`count` 一组里各列等宽）
  widths: Record<string, number>;
  /// 表格的宽：`fixed` + 各列合计
  total: number;
}

export function fitColumns(options: FitOptions): FitResult {
  const { width, fixed = 0, columns, shrink, grow, borrow, span } = options;
  const w: Record<string, number> = {};
  const count: Record<string, number> = {};
  const max: Record<string, number | undefined> = {};
  for (const col of columns) {
    w[col.id] = Math.max(0, col.want);
    count[col.id] = col.count ?? 1;
    max[col.id] = col.max;
  }
  const has = (id: string) => id in w;
  const sum = () => fixed + columns.reduce((acc, col) => acc + w[col.id] * count[col.id], 0);

  // 放不下：按步收，每步收到它的下限为止
  let over = sum() - width;
  for (const step of shrink) {
    if (over <= 0) break;
    if (!has(step.id) || count[step.id] === 0) continue;
    const n = count[step.id];
    const cut = Math.min(Math.max(0, w[step.id] - step.to), Math.ceil(over / n));
    w[step.id] -= cut;
    over -= cut * n;
  }

  // 只差几 px：从另一列让出，`to` 补到目标宽
  if (borrow && has(borrow.to) && has(borrow.from)) {
    const want = columns.find((c) => c.id === borrow.to)!.want;
    const target = Math.min(want, borrow.target ?? want);
    const short = target - w[borrow.to];
    if (short > 0 && short <= borrow.within && w[borrow.from] - short >= borrow.floor) {
      w[borrow.from] -= short;
      w[borrow.to] = target;
    }
  }

  // 几列合起来要放得下的：只用余量加宽
  if (span && has(span.widen)) {
    const got = span.ids.filter(has).reduce((acc, id) => acc + w[id], 0);
    const add = Math.min(Math.max(0, span.atLeast - got), Math.max(0, width - sum()));
    w[span.widen] += add;
  }

  // 有余量：依次给，各加到自己的上限；一组平分（取整的零头留右）
  for (const id of grow) {
    const free = width - sum();
    if (free <= 0) break;
    if (!has(id) || count[id] === 0 || max[id] === undefined) continue;
    const per = Math.min(Math.max(0, max[id]! - w[id]), Math.floor(free / count[id]));
    w[id] += per;
  }

  return { widths: w, total: sum() };
}
