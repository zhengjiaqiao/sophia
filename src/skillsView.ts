/// Skills 的位置集合 → 一张表（spec 2026-09-26-object-first-navigation R6 R7）。
///
/// 范围里可能不止一个位置（`全部` = 用户级 + 选中的项目）。每个位置是一页（`DomainPage`）；
/// 这里把几页并成一张表：行带上自己的位置（同一个 skill 装在两处就是两行，不合并），
/// 列按 agent 归并（Codex 在用户级与 CardBox 的两个目标同一列），（行，列）落到这一行自己位置的目标上。
/// 只有一个位置时与那一页一一对应，不出位置列。
///
/// 目标 id 本身带位置（core `discovery` / `skills` 同一写法）：用户级是 `<harness>`，
/// 项目是 `project:<路径>::<harness>`。所以 `CellRef` 不用改，写入 api 也不用改——
/// 一批格可以跨位置，core 按每一格自己的目标 id 去写。
///
/// 纯逻辑，不碰 api、不产 JSX。
import { productBadge } from "./brandsView.ts";
import { listText, t } from "./i18n.ts";
import { orphanRows, ORPHAN_KEY_PREFIX, type OrphanRow } from "./orphanRows.ts";
import { displayPath, shortPath } from "./pathText.ts";
import type { ColumnBadge } from "./ui/icons.tsx";
import type {
  AgentCopy,
  AutoLink,
  CellRef,
  CellState,
  DeleteSourcePlan,
  DomainPage,
  DomainRow,
  PlannedAction,
  Target,
} from "./types.ts";

export const GLOBAL_KEY = "global";
const PROJECT_PREFIX = "project:";
const SEP = "::";

/// 目标所在的位置（域 key）
export function domainOfTarget(targetId: string): string {
  if (!targetId.startsWith(PROJECT_PREFIX)) return GLOBAL_KEY;
  const at = targetId.lastIndexOf(SEP);
  return at < 0 ? targetId : targetId.slice(0, at);
}

/// 目标归到哪一列：按 agent（harness id）归并
export function columnOfTarget(targetId: string): string {
  const at = targetId.lastIndexOf(SEP);
  return at < 0 ? targetId : targetId.slice(at + SEP.length);
}

/// 空态里说的地方：选 `全部` 是本机，一个位置是它的名字，几个位置合起来说
export type EmptyPlace = { kind: "machine" } | { kind: "one"; label: string } | { kind: "several" };

/// 一个 skill 都没有时空态的一句（`本机还没有 skill`、`CardBox 还没有 skill`），有没有 agent 目录都用它（#612）。
/// 几个位置合起来说是复数主语，单独一整句（英文 `These scopes have…`），不套进单数谓语的句子（#304）
export function emptyPlaceText(place: EmptyPlace): string {
  switch (place.kind) {
    case "machine":
      return t("skills.empty.place", { place: t("skills.place.machine") });
    case "one":
      return t("skills.empty.place", { place: place.label });
    case "several":
      return t("skills.empty.severalPlaces");
  }
}

/// 还没扫描出页的位置的显示名：项目取文件夹名（`project:/…/CardBox` → `CardBox`）
export const folderLabel = (key: string): string =>
  key === GLOBAL_KEY
    ? t("skills.scope.user")
    : (key
        .replace(/^project:/, "")
        .split(/[/\\]+/)
        .filter(Boolean)
        .pop() ?? key);

export interface SkillRow extends DomainRow {
  domainKey: string;
}

/// 孤链行，带上它所在的位置
export interface PlacedOrphan extends OrphanRow {
  domainKey: string;
}

/// agent 自己目录里的同名 skill（issue #153），带上它所在的位置与 agent 名（目标的名字）
export interface PlacedAgentCopy extends AgentCopy {
  domainKey: string;
  agent: string;
}

/// agent 自己那一份在同名差异表里的行键（与 `skillRowKey` 分得开：表格里没有它那一行）
export const agentCopyKey = (copy: { domainKey: string; targetId: string; skill: string }) =>
  `agent|${copy.domainKey}|${copy.targetId}|${copy.skill}`;

/// 这一位置下这个名字的、agent 自己目录里的几份；`hidden` 里的（「只留这份」挂起时先藏起来的）不算
export function agentCopiesOf(
  view: Pick<SkillsView, "agentCopies">,
  row: { domainKey: string; skill: string },
  hidden: ReadonlySet<string> = new Set(),
): PlacedAgentCopy[] {
  return view.agentCopies.filter(
    (c) => c.domainKey === row.domainKey && c.skill === row.skill && !hidden.has(agentCopyKey(c)),
  );
}

/// 「只留这份」的一方：表格里的一行（某个存放位置里的那一份），或 agent 自己目录里不在任何存放位置里的那一份（issue #153）
export type KeepSide = { row: SkillRow } | { copy: PlacedAgentCopy };

/// 这一方在同名差异表里的行键
export const keepSideKey = (side: KeepSide) =>
  "row" in side ? skillRowKey(side.row) : agentCopyKey(side.copy);

export interface SkillColumn {
  /// 列 id：agent 的 harness id
  id: string;
  agentId: string;
  label: string;
  /// 位置 key → 这个 agent 在那个位置的目标（按页的次序）
  targets: Map<string, Target>;
  /// 哪些位置的目标是画进来的（`全部` 下项目里 Trae 与 Trae CN 读同一个 `.trae/skills`，core `Target.userColumns`，
  /// #494）：同一个目标同时在这几列，一起变；这一列只是借画，读它的产品照这一列算
  spread?: Set<string>;
}

export interface SkillsView {
  /// 位置 key → 位置列里写的名字；每个位置都有（位置列一直在，R7 2026-09-30）
  places: Map<string, string>;
  columns: SkillColumn[];
  rows: SkillRow[];
  orphans: PlacedOrphan[];
  /// 各位置扫到的失效链接（点失效格重新链接时，先清掉的那条）
  broken: PlannedAction[];
  /// 各位置里 agent 自己目录里的同名 skill（issue #153）
  agentCopies: PlacedAgentCopy[];
}

/// 行键：位置 + 本体位置 + skill（同一个 skill 在两个位置是两行）
export const skillRowKey = (row: { domainKey: string; sourceId: string; skill: string }) =>
  `${row.domainKey}|${row.sourceId}|${row.skill}`;

/// 表里的 skill 数：新手提示条「找到 N 个 skill」与列头 `名称 N` 同用这一个（#421）。
/// 只数真实的 skill 行——孤链行（失效链接）在 `SkillsView.orphans`，照旧成一行但不算 skill；
/// 「只留这份」挂起时藏起来的行不算（表里也不出现）
export const skillCount = (
  rows: ReadonlyArray<{ domainKey: string; sourceId: string; skill: string }>,
  hiddenRows: ReadonlySet<string>,
): number => rows.filter((row) => !hiddenRows.has(skillRowKey(row))).length;

/// 「去处理」落在哪一行（issue #111）：这个位置下这个 skill 的行（位置 key + skill 名）。同名有几份时先取
/// 有格子被同名占着的那一份（`duplicate`：就是刚装进来、没链上的那一份），没有就取第一份；`hidden` 里的
/// （「只留这份」挂起时先藏起来的）不算。找不到（还没重扫出来、位置不在范围里）返回 null
export function rowForHandle<R extends SkillRow>(
  rows: ReadonlyArray<R>,
  target: { domainKey: string; skill: string },
  hidden: ReadonlySet<string> = new Set(),
): R | null {
  const same = rows.filter(
    (row) =>
      row.domainKey === target.domainKey &&
      row.skill === target.skill &&
      !hidden.has(skillRowKey(row)),
  );
  return same.find((row) => row.cells.some((c) => c.state === "duplicate")) ?? same[0] ?? null;
}

/// 一格所在那一行的键：位置从目标 id 里读
export const refRowKey = (ref: CellRef) =>
  skillRowKey({
    domainKey: domainOfTarget(ref.targetId),
    sourceId: ref.sourceId,
    skill: ref.skill,
  });

/// 位置列里的名字：同名项目带短路径区分（与项目单子同一个短路径）。给全部位置时就是生效范围列要放得下的那些名字
/// （#494：列宽不随当前选中的范围变）
export function placeNames(pages: ReadonlyArray<DomainPage>): Map<string, string> {
  const out = new Map<string, string>();
  const count = new Map<string, number>();
  for (const p of pages) count.set(p.label, (count.get(p.label) ?? 0) + 1);
  for (const p of pages) {
    const dup = (count.get(p.label) ?? 0) > 1 && p.key !== GLOBAL_KEY;
    out.set(p.key, dup ? `${p.label} · ${shortPath(p.key.slice(PROJECT_PREFIX.length))}` : p.label);
  }
  return out;
}

/// 列头提示框里读取文件夹的一段：可选一行小标（`用户级：`、`项目里：`、`CardBox：`）+ 每个文件夹一行
export interface ReadsSection {
  title?: string;
  paths: string[];
}

/// 列头提示框末尾的读取文件夹：一行小标 + 几段
export interface ColumnReads {
  label: string;
  sections: ReadsSection[];
}

/// 读取的文件夹相对它所在位置的写法（#667）：用户级相对主目录、项目相对项目文件夹，一律用 `/`；
/// 不在那下面的（`$XDG_CONFIG_HOME` 指到别处、项目读主目录里的）照旧写完整路径。`base` 为 null 是用户级
function readsRelative(path: string, base: string | null): string {
  if (base === null) {
    const shown = displayPath(path);
    return /^~[\\/]/.test(shown) ? shown.slice(2).replace(/\\/g, "/") : shown;
  }
  const root = base.replace(/[\\/]+$/, "");
  for (const sep of ["/", "\\"]) {
    if (path.startsWith(root + sep)) return path.slice(root.length + 1).replace(/\\/g, "/");
  }
  return displayPath(path);
}

/// 列头提示框末尾（#487，画板「列头悬停」）：这一列的 agent 读哪些文件夹——一行小标 + 每个文件夹一行路径
/// （`读这些文件夹里的 skill：` / 只一个时 `读这个文件夹里的 skill：`）。文件夹由 core 给（`Target.reads`，按 agent 自己的先后；
/// 没有就是这一列的文件夹），去重。几个产品合成的一列（读的文件夹集合相同，项目里的 Trae 与
/// Trae CN）小标点名读它的产品（`Trae、Trae CN 都读这些文件夹里的 skill：`，#251 那句合进这一种写法）。
///
/// 只有一个位置时一段、完整路径。几个位置（`全部`）时按相对路径合并，行数不随项目数增长（#667）：
/// - 用户级与各项目读的相对路径集合相同：一段相对路径，小标点明起点（`…（用户级在 ~ 下，项目在各自的文件夹下）：`）；
/// - 不同：`用户级：` + 完整路径一段，`项目里：` + 相对路径一段；
/// - 个别项目读的和多数项目不一样：它（们）另起一段，小标写项目名。没有「多数」（几个项目各不相同）时每段都写项目名。
///
/// `nameOf`：产品 id → 界面上的名字；`placeOf`：位置 key → 位置列里的名字（`SkillsView.places`）
export function columnReads(
  column: SkillColumn,
  nameOf: (id: string) => string,
  placeOf: (key: string) => string = (key) => key,
): ColumnReads {
  const unique = (xs: string[]) => [...new Set(xs)];
  const sameSet = (a: string[], b: string[]) =>
    a.length === b.length && a.every((x) => b.includes(x));
  const readsOf = (x: Target) => (x.reads?.length ? x.reads : [x.path]);
  // 画进来的那一格（#494）说的是这一列自己的产品：`全部` 下国际版那一列不写「Trae、Trae CN 都读」
  const readers = unique(
    [...column.targets].flatMap(([key, x]) =>
      column.spread?.has(key)
        ? [column.agentId]
        : x.readers?.length
          ? x.readers
          : [x.scope.harnessId],
    ),
  );
  const by = readers.length >= 2 ? { products: listText(readers.map(nameOf)) } : null;
  const lines = (sections: ReadsSection[]) => sections.reduce((n, s) => n + s.paths.length, 0);
  /// 小标：几个文件夹 / 一个；点名产品；`where` 给了就在括号里点明起点
  const labelOf = (sections: ReadsSection[], where?: string) => {
    const one = lines(sections) <= 1;
    const params = { ...by, ...(where ? { where } : {}) };
    if (where) {
      if (by) return t(one ? "skills.column.readsOneByIn" : "skills.column.readsByIn", params);
      return t(one ? "skills.column.readsOneIn" : "skills.column.readsIn", params);
    }
    if (by) return t(one ? "skills.column.readsOneBy" : "skills.column.readsBy", params);
    return t(one ? "skills.column.readsOne" : "skills.column.reads");
  };

  const entries = [...column.targets];
  if (entries.length <= 1) {
    const sections = [{ paths: unique(entries.flatMap(([, x]) => readsOf(x))).map(displayPath) }];
    return { label: labelOf(sections), sections };
  }

  // `全部`：各位置读的文件夹写成相对它自己起点的路径
  const spots = entries.map(([key, x]) => ({
    key,
    target: x,
    rel: unique(
      readsOf(x).map((p) => readsRelative(p, x.scope.type === "project" ? x.scope.project : null)),
    ),
  }));
  const user = spots.find((s) => s.target.scope.type === "global");
  // 项目按读的集合分组（页的先后）；人数最多、且只有一组最多的那组是「多数」
  const groups: { keys: string[]; rel: string[] }[] = [];
  for (const s of spots) {
    if (s === user) continue;
    const g = groups.find((g) => sameSet(g.rel, s.rel));
    if (g) g.keys.push(s.key);
    else groups.push({ keys: [s.key], rel: s.rel });
  }
  const top = Math.max(0, ...groups.map((g) => g.keys.length));
  const tops = groups.filter((g) => g.keys.length === top);
  const common = tops.length === 1 ? tops[0] : undefined;
  const named = groups
    .filter((g) => g !== common)
    .map((g) => ({
      title: t("skills.column.readsPlace", { place: listText(g.keys.map(placeOf)) }),
      paths: g.rel,
    }));

  if (common && (!user || sameSet(user.rel, common.rel))) {
    const sections = [{ paths: common.rel }, ...named];
    const where = t(user ? "skills.column.where.userAndProjects" : "skills.column.where.projects");
    return { label: labelOf(sections, where), sections };
  }
  const sections: ReadsSection[] = [
    ...(user
      ? [
          {
            title: t("skills.column.readsUser"),
            paths: unique(readsOf(user.target)).map(displayPath),
          },
        ]
      : []),
    ...(common ? [{ title: t("skills.column.readsProjects"), paths: common.rel }] : []),
    ...named,
  ];
  return { label: labelOf(sections), sections };
}

/// 一个产品属于哪个品牌（core `list_harnesses`，同 MCP 页的 `McpProduct`）
export interface SkillProduct {
  id: string;
  name: string;
  brand: string;
  brandName: string;
}

/// 同一品牌占几列时合组（#468、#482、#494 列头 B′，DESIGN「表格 › agent 列头」）：每列画自己的标志，标志右下角挂一枚
/// 角标说这一列是哪个产品的文件夹（`productBadge`：Kimi Code 终端、Kimi 桌面版 显示器、Trae 国际版 地球，Trae CN 不挂）。
/// 只有一列的品牌不画组（项目里只有 Kimi Code 一列；只看项目时 Trae 一列）。
/// 列已按品牌挨着（`mergeSkillPages`）。返回列 id → 组与角标；品牌名单还没读回来时为空
export function skillColumnGroups(
  columns: ReadonlyArray<Pick<SkillColumn, "id" | "agentId" | "label">>,
  products: ReadonlyArray<SkillProduct>,
): Map<
  string,
  { group: { id: string; agentId: string; name: string }; badge: ColumnBadge | undefined }
> {
  const out = new Map<
    string,
    { group: { id: string; agentId: string; name: string }; badge: ColumnBadge | undefined }
  >();
  const productOf = (c: Pick<SkillColumn, "agentId">) => products.find((p) => p.id === c.agentId);
  let i = 0;
  while (i < columns.length) {
    const brand = productOf(columns[i])?.brand;
    let j = i + 1;
    while (brand !== undefined && j < columns.length && productOf(columns[j])?.brand === brand) j++;
    if (j - i > 1) {
      const first = productOf(columns[i])!;
      const group = { id: first.brand, agentId: columns[i].agentId, name: first.brandName };
      for (const col of columns.slice(i, j))
        out.set(col.id, { group, badge: productBadge(col.agentId) });
    }
    i = j;
  }
  return out;
}

/// 各位置的页并成一张表：同一列 id（目标 id 的末段）的目标并成一列，标志取写进去的产品。`products` 给了时
/// 同一品牌的列挨着排（#468）。`全部`（含用户级）下，项目里几个产品读同一个文件夹、用户级各一列的目标（core
/// `Target.userColumns`：Trae 与 Trae CN 的 `.trae/skills`，#494）画进那几列、不自成一列；只看项目时它照旧一列
export function mergeSkillPages(
  pages: ReadonlyArray<DomainPage>,
  products: ReadonlyArray<SkillProduct> = [],
): SkillsView {
  const columns = new Map<string, SkillColumn>();
  const spreading = pages.some((page) => page.key === GLOBAL_KEY);
  for (const page of pages) {
    for (const target of page.targets) {
      const into = spreading && target.userColumns?.length ? target.userColumns : null;
      for (const id of into ?? [columnOfTarget(target.id)]) {
        const col: SkillColumn = columns.get(id) ?? {
          id,
          // 用户级的列 id 就是那个产品的 id（core `column_owner`）
          agentId: into ? id : target.scope.harnessId,
          label: target.label,
          targets: new Map(),
        };
        col.targets.set(page.key, target);
        if (into) (col.spread ??= new Set()).add(page.key);
        columns.set(id, col);
      }
    }
  }
  const list = [...columns.values()];
  const brandOf = (c: SkillColumn) => products.find((p) => p.id === c.agentId)?.brand ?? c.agentId;
  const brands = [...new Set(list.map(brandOf))];
  return {
    places: placeNames(pages),
    columns: brands.flatMap((b) => list.filter((c) => brandOf(c) === b)),
    rows: pages.flatMap((page) => page.rows.map((row) => ({ ...row, domainKey: page.key }))),
    orphans: pages.flatMap((page) =>
      orphanRows(page).map((o) => ({
        ...o,
        key: `${ORPHAN_KEY_PREFIX}${page.key}|${o.skill}`,
        domainKey: page.key,
      })),
    ),
    broken: pages.flatMap((page) => page.broken),
    // 测试夹具里的页可能没有这一项
    agentCopies: pages.flatMap((page) =>
      (page.agentCopies ?? []).map((c) => ({
        ...c,
        domainKey: page.key,
        agent: page.targets.find((t) => t.id === c.targetId)?.label ?? columnOfTarget(c.targetId),
      })),
    ),
  };
}

/// 这一行在这一列的格：这一行自己位置里这个 agent 的目标；那个位置没有这个 agent、或这一行在它上面没有格，就是 null
/// 单格的提示条、失败原因、忙碌、引导气泡按「行 + 列」找格；写的一方按目标所在的列记（`columnOfTarget`）。`全部` 下
/// 画进几列的目标（#494：项目里 Trae 与 Trae CN 的 `.trae/skills`，列 id `trae`）要落回表里的那一格：被点的是哪一列
/// 就落在哪一列（`clicked`）；没记下（撤销重放、批量）而目标那一列不在表里（只装了 Trae CN）时，落到画进这一行位置的那一列
/// `domainKey`：这一行的位置（孤链行也有）；不知道时为 undefined
export function placedColumn(
  view: Pick<SkillsView, "columns">,
  domainKey: string | undefined,
  columnId: string,
  clicked?: string,
): string {
  if (clicked !== undefined && view.columns.some((c) => c.id === clicked)) return clicked;
  if (view.columns.some((c) => c.id === columnId)) return columnId;
  if (domainKey === undefined) return columnId;
  const into = view.columns.find(
    (c) => c.spread?.has(domainKey) && columnOfTarget(c.targets.get(domainKey)!.id) === columnId,
  );
  return into?.id ?? columnId;
}

/// 孤链行在这一列的那条失效链接：目标在这一列（含 `全部` 下画进来的，#494）
export function orphanLinkIn<L extends { targetId: string }>(
  links: ReadonlyArray<L>,
  domainKey: string,
  column: Pick<SkillColumn, "id" | "targets">,
): L | undefined {
  const target = column.targets.get(domainKey)?.id;
  return links.find((l) => columnOfTarget(l.targetId) === column.id || l.targetId === target);
}

export function refAt(row: SkillRow, column: SkillColumn): CellRef | null {
  const target = column.targets.get(row.domainKey);
  if (!target || !row.cells.some((c) => c.targetId === target.id)) return null;
  return { sourceId: row.sourceId, skill: row.skill, targetId: target.id };
}

/// 列头画「目录还不存在」（虚线图标；计数照写，#612）：这一列真的什么都读不到——自己的文件夹在范围里一个都不存在，
/// 而且表里没有任何一行在它这儿有（原件、链接，或经它读的别处的文件夹读到，#487）。
/// 只看自己的文件夹会把「自己的不存在、读别处（`.agents`）有 skill」的列误画成虚线（#522）；
/// 拿全部行判断（不随筛选），筛选不会让图标闪成虚线
export function columnUnreadable(column: SkillColumn, rows: ReadonlyArray<SkillRow>): boolean {
  const own = [...column.targets.values()];
  if (own.some((t) => t.exists)) return false;
  const ids = new Set(own.map((t) => t.id));
  return !rows.some((row) =>
    row.cells.some(
      (c) =>
        ids.has(c.targetId) &&
        (c.state === "own" || c.state === "linked" || c.state === "linkedVia"),
    ),
  );
}

/// 选中的行 × 一列（选择行里那一点）：按各行自己位置的格分成能加的、能移除的、原件、受阻
export function columnPress(
  rows: ReadonlyArray<SkillRow>,
  column: SkillColumn,
  stateOf: (ref: CellRef, actual: CellState) => CellState,
): {
  linked: CellRef[];
  missing: CellRef[];
  own: string[];
  via: string[];
  blocked: string[];
  targets: Target[];
} {
  const linked: CellRef[] = [];
  const missing: CellRef[] = [];
  const own: string[] = [];
  // 经它读的别的文件夹里的链接已经有了（#487）：加不上、也移除不了，同原件一样不计入
  const via: string[] = [];
  const blocked: string[] = [];
  const targets = new Set<Target>();
  for (const row of rows) {
    const ref = refAt(row, column);
    if (ref === null) continue;
    targets.add(column.targets.get(row.domainKey)!);
    const actual = row.cells.find((c) => c.targetId === ref.targetId)!.state;
    const s = stateOf(ref, actual);
    if (s === "linked") linked.push(ref);
    else if (s === "missing") missing.push(ref);
    else if (s === "own") own.push(row.skill);
    else if (s === "linkedVia") via.push(row.skill);
    else blocked.push(row.skill);
  }
  return { linked, missing, own, via, blocked, targets: [...targets] };
}

/// 点 ● 删掉的那几条链接（core `propose_unlinks` 的动作）所在文件夹是哪些列自己的：被点的那一格之外，再加上
/// 那些列的同一格——显示的与已安装没显示的（`DomainPage.hiddenTargets`，#487 拍板 A）都算，它们的「自动加到」
/// 要一起记排除，不然下一轮（或那一家以后再显示时）又把链接补回来
export function linkOwners(
  ref: CellRef,
  actions: ReadonlyArray<Pick<PlannedAction, "target">>,
  page: Pick<DomainPage, "targets" | "hiddenTargets"> | undefined,
): CellRef[] {
  const all = [...(page?.targets ?? []), ...(page?.hiddenTargets ?? [])];
  const out: CellRef[] = [ref];
  for (const a of actions)
    for (const t of all)
      if (t.path === a.target && !out.some((r) => r.targetId === t.id))
        out.push({ ...ref, targetId: t.id });
  return out;
}

/// 单点点 ● 之前要做的（#487）：预览出的删除动作所在文件夹是哪些列自己的（`linkOwners`），这些格里在规则范围内、
/// 还没排除的要先记排除；没删成或撤销时把同一批放回
export function unlinkPlan(
  ref: CellRef,
  actions: ReadonlyArray<Pick<PlannedAction, "target">>,
  page: Pick<DomainPage, "targets" | "hiddenTargets"> | undefined,
  rules: ReadonlyArray<Pick<AutoLink, "source" | "targets" | "targetExcluded">>,
): { owners: CellRef[]; exclude: { source: string; target: string; skill: string }[] } {
  const owners = linkOwners(ref, actions, page);
  return { owners, exclude: ruleCells(owners, rules, false) };
}

/// 这个文件夹是哪一列自己的（显示的与已安装没显示的）：失败句里写那一家的名字，不写路径；谁的都不是时为 null
export function folderOwner(
  dir: string,
  page: Pick<DomainPage, "targets" | "hiddenTargets"> | undefined,
): string | null {
  return (
    [...(page?.targets ?? []), ...(page?.hiddenTargets ?? [])].find((t) => t.path === dir)?.id ??
    null
  );
}

/// 这批格里在某条「自动加到」规则范围内的（规则有这个目标）：`excluded` 为 false 时取还没在这个目标上排除的
/// （移除前要记排除），为 true 时取已经排除的（加上时放回规则）。按（来源, 目标, skill）去重
export function ruleCells(
  cells: ReadonlyArray<CellRef>,
  rules: ReadonlyArray<Pick<AutoLink, "source" | "targets" | "targetExcluded">>,
  excluded: boolean,
): { source: string; target: string; skill: string }[] {
  const out = new Map<string, { source: string; target: string; skill: string }>();
  for (const c of cells) {
    const covered = rules.some(
      (r) =>
        r.source === c.sourceId &&
        (r.targetExcluded?.[c.targetId]?.includes(c.skill) ?? false) === excluded &&
        r.targets.includes(c.targetId),
    );
    if (covered)
      out.set(`${c.sourceId}|${c.targetId}|${c.skill}`, {
        source: c.sourceId,
        target: c.targetId,
        skill: c.skill,
      });
  }
  return [...out.values()];
}

/// 删原件后改用留下那份（或没有留下的、一起失去它）的各处：指向它的链接、原处补上的那一条
/// （被删的那份在某个 agent 自己的目录里、别处有同名时，#422）、Sophia 放的副本（只留这份的提示条按它数改指了几处）
export function placedPaths(
  plan: Pick<DeleteSourcePlan, "affected" | "copies"> & Partial<Pick<DeleteSourcePlan, "adopt">>,
): string[] {
  return [
    ...plan.affected.map((link) => link.path),
    ...(plan.adopt ? [plan.adopt.path] : []),
    ...plan.copies,
  ];
}
