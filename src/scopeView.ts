/// 筛选行（spec 2026-09-27-skill-mcp-market R2；DESIGN「位置页 › 筛选行」）的纯逻辑：
/// - `生效范围` 胶囊：`全部` `用户级` + 最近活跃的前几个项目（至多 6 个，这一行放不下时提前少放几颗，不折行），
///   **前面的胶囊永远不动**（#671）：选了哪个都不挪进、挤出；
/// - 最后一颗「末位」（#671）：其余项目的专属位置。没选过写 `更多 ˅`；从它的单子里选过就写那个项目名并记住，
///   点前面的胶囊时变灰、仍写那个名字；记住的排进了前面或不在了，回到 `更多 ˅`；窗口变宽窄不改记着的；
/// - 末位的单子只列没露出来的项目；⌘P「切换项目…」列全部项目（搜索、重名灰字、每一项的个数）；
/// - `存放位置` 下拉：只列当前位置里有的来源（带条数）；换了位置、原来选的来源不在了，回到 `全部`。
/// 不碰 api、不产 JSX，tests/scope-view.test.ts 直接测。

import { locale } from "./i18n.ts";

export interface ScopeProject {
  /// 域 key：`project:<路径>`
  key: string;
  label: string;
  path: string;
}

/// 一行里最多露出几个项目片（`全部` `用户级` 与末位不算）
export const MAX_CHIPS = 6;

/// `ordered` 已按最近活跃排好；`limit` 是这一行放得下几个项目片（默认 6）。
/// 前 `limit` 个是前面的胶囊，其余（`rest`）收进末位；与选中哪个无关，前面不跟着选中项挪（#671）
export function chipProjects(
  ordered: ReadonlyArray<ScopeProject>,
  limit: number = MAX_CHIPS,
): { chips: ScopeProject[]; rest: ScopeProject[] } {
  const n = Math.max(0, Math.min(limit, MAX_CHIPS));
  return { chips: ordered.slice(0, n), rest: ordered.slice(n) };
}

/// 量出来的这一行（`FilterRow` 在隐藏的量尺里量真实的胶囊）
export interface ChipMetrics {
  /// 胶囊能用的宽（`chipRoom`；不量胶囊那一格：它随 `来源` 的值变宽变窄）
  width: number;
  /// 行首标签 + 8 + `全部` + 间隔 + `用户级`：任何时候都在
  fixed: number;
  /// 胶囊间隔（6）
  gap: number;
  /// 给末位预留的宽：`更多 ˅` 与「名字截到上限 + ˅」两者中宽的那个（#671：不按此刻的文字算，
  /// 末位从 `更多` 变成长名字时前面不被挤掉一颗）
  slot: number;
  /// 某个项目片的宽；量尺里没有它时给 0（不会发生：量尺里放的就是前 6 个）
  widthOf: (key: string) => number;
}

/// 胶囊能用的宽（#704）：这一行的宽减去右端下拉占的宽与间隔。
/// - `rest`：`来源` 右沿到行尾（`存放位置` 下拉 + 与 `来源` 间的 8 − 右端向外扩的 8，真机 128）；右端什么都没有时为 0；
/// - `fromBase`：`来源` 下拉按值留最小宽度（8ch，`全部` 更宽时按 `全部`）的宽算（量尺里量），不按此刻的值；
///   没有 `来源`（MCP 页、安装页）为 null。选了长名字、这一范围里一个认得的来源都没有，前面放几颗都不变；
///   长名字先用胶囊右边空着的地方，不够就截断，至少看得到约 8 个字符
export function chipRoom(m: { row: number; gap: number; rest: number; fromBase: number | null }) {
  const right = m.rest + (m.fromBase ?? 0);
  return right > 0 ? m.row - m.gap - right : m.row;
}

/// 这一行放得下几个项目片（0–6）：从 6 个往下试，有收起来的项目时连同末位的预留宽一起算，放得下为止
export function fitChips(ordered: ReadonlyArray<ScopeProject>, m: ChipMetrics): number {
  for (let n = Math.min(MAX_CHIPS, ordered.length); n > 0; n -= 1) {
    const used =
      m.fixed +
      ordered.slice(0, n).reduce((sum, p) => sum + m.gap + m.widthOf(p.key), 0) +
      (ordered.length > n ? m.gap + m.slot : 0);
    if (used <= m.width) return n;
  }
  return 0;
}

/// 量尺里要量哪几个项目：前 6 个（末位按预留宽算，不量它此刻的名字）
export const measuredProjects = (ordered: ReadonlyArray<ScopeProject>): ScopeProject[] =>
  ordered.slice(0, MAX_CHIPS);

/// 末位此刻的样子（#671）：
/// - `none`：项目都露出来了，没有末位；
/// - `more`：`更多 ˅`（从没选过，或记住的那个排进了前面、不在了）；
/// - `project`：写这个项目名；`selected` 时是选中态（墨色），否则灰着（选的是前面的某一颗）。
/// 选中的项目没露出来时末位一定写它（不管经哪条路选上的：⌘P、添加项目、去处理、升级前记着的），
/// 保证任何时候都有一颗亮着
export type SlotView =
  | { kind: "none" }
  | { kind: "more" }
  | { kind: "project"; project: ScopeProject; selected: boolean };

export function slotView(
  rest: ReadonlyArray<ScopeProject>,
  location: string,
  remembered: string | null,
): SlotView {
  if (rest.length === 0) return { kind: "none" };
  const picked = rest.find((p) => p.key === location);
  if (picked) return { kind: "project", project: picked, selected: true };
  const kept = remembered === null ? undefined : rest.find((p) => p.key === remembered);
  return kept ? { kind: "project", project: kept, selected: false } : { kind: "more" };
}

/// 末位的记忆（#671）：`slot` 记住的项目，`seen` 上回认过的选中项（null＝还没认过，刚打开）。
export interface SlotMemory {
  slot: string | null;
  seen: string | null;
}

/// 末位该记住哪个（#671）：只在**选中项换了的那一刻**认一次——选上的此刻收在末位就记它
/// （单子、⌘P、添加项目、去处理都是这样选上的）。选中项没换时什么都不改：窗口变宽窄、项目列表变了，
/// 前面放几颗跟着变，选中的前排项目被挤进末位只是暂时写在那里（见 `slotView`），拉宽回来末位仍写原来记住的那个；
/// 记着的排进了前面也不忘（它在前面时末位写 `更多`）。
/// 刚打开（`seen` 为 null）时只在还没记过时认（升级前就选着收起来的项目）：窗口窄、前排的选中项落在末位，不顶掉记着的。
/// 选中的项目还不在列表里（刚添加、列表没读回来）先不认，等它出现
export function trackSlot(
  mem: SlotMemory,
  ordered: ReadonlyArray<ScopeProject>,
  rest: ReadonlyArray<ScopeProject>,
  location: string,
): SlotMemory {
  if (location === mem.seen) return mem;
  if (location.startsWith("project:") && !ordered.some((p) => p.key === location)) return mem;
  const hidden = rest.some((p) => p.key === location);
  const slot = hidden && (mem.seen !== null || mem.slot === null) ? location : mem.slot;
  return { slot, seen: location };
}

/// 单子里的搜索：名字里有就算，不分大小写；空查询全留。路径只在悬停提示框里，不参与匹配
export function matchProject(p: Pick<ScopeProject, "label">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return p.label.toLowerCase().includes(q);
}

/// 项目单子（末位的、⌘P 的）：项目超过这么多个才在顶上出搜索框
export const SEARCH_FROM = 8;

/// 这么多个项目时出不出搜索框
export const listSearchable = (projects: number): boolean => projects > SEARCH_FROM;

/// 单子此刻列哪几个项目：没输入时全列；输入后只列名字匹配的。重名项目名字后的灰字（`notes`，`dupNotes` 的结果）
/// 是行上看得见的名字的一部分，也参与匹配（`web shop` 搜 `shop` 找得到）
export function listProjects(
  projects: ReadonlyArray<ScopeProject>,
  query: string,
  notes: ReadonlyMap<string, string> = new Map(),
): ScopeProject[] {
  return projects.filter((p) => {
    const note = notes.get(p.key);
    return matchProject({ label: note === undefined ? p.label : `${p.label} ${note}` }, query);
  });
}

/// 重名的项目在名字后跟的灰字（#665；#671 起按全部项目算：前面的胶囊与单子里同名也要分开）：上一级文件夹名；一组同名的上一级也一样就再往上取，取到这一组各不相同为止
/// （`web` → `shop` / `admin`）。名字不重的不在结果里。到了根还分不开的，写整个上级路径
export function dupNotes(projects: ReadonlyArray<ScopeProject>): Map<string, string> {
  const out = new Map<string, string>();
  const groups = new Map<string, ScopeProject[]>();
  for (const p of projects) groups.set(p.label, [...(groups.get(p.label) ?? []), p]);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // 每一项的上级，从近到远
    const ups = group.map((p) => p.path.split(/[\\/]/).filter(Boolean).slice(0, -1).reverse());
    const deepest = Math.max(...ups.map((u) => u.length));
    let notes: string[] | null = null;
    for (let d = 0; d < deepest && notes === null; d += 1) {
      const names = ups.map((u) => u[d] ?? "/");
      if (new Set(names).size === names.length) notes = names;
    }
    group.forEach((p, i) => out.set(p.key, notes?.[i] ?? ups[i].slice().reverse().join("/")));
  }
  return out;
}

/// 每个位置（域 key）里有几行（#665）：这一页的各位置页，`keep` 是当前的存放位置筛选（Skills 按来源；MCP 不筛）
export function rowsByPlace<R>(
  pages: ReadonlyArray<{ key: string; rows: ReadonlyArray<R> }>,
  keep: (row: R) => boolean = () => true,
): Map<string, number> {
  return new Map(pages.map((page) => [page.key, page.rows.filter(keep).length]));
}

/// 单子一项行尾的个数（#665，口径同 `存放位置` 下拉：在当前存放位置筛选下数）：`user` 是用户级那一页，
/// `all` 是全部位置之和，项目是它自己那一页；这一页没有这个位置（只配了 MCP 的项目在 Skills 页）是 0
export function placeCount(location: string, rows: ReadonlyMap<string, number>): number {
  if (location === "all") return [...rows.values()].reduce((sum, n) => sum + n, 0);
  return rows.get(location === "user" ? "global" : location) ?? 0;
}

/// 从末位的单子加了一个项目之后切到哪一个（#665）：`wanted` 是 `project:<加进去的路径>`，在 `keys`（重扫回来的项目列表）里
/// 就是它；不在（同一个文件夹此前按另一种写法被检测到过，取消勾后又勾回来）就认这次新出现、加之前（`before`）没有的那一个。
/// 还认不出（扫描没回来、新出现的不止一个）是 null
export function addedProject(
  wanted: string,
  before: ReadonlySet<string>,
  keys: ReadonlyArray<string>,
): string | null {
  if (keys.includes(wanted)) return wanted;
  const fresh = keys.filter((k) => !before.has(k));
  return fresh.length === 1 ? fresh[0] : null;
}

/// 来源下拉的一项：来源名（与表格「来源」列同一个写法）+ 这个位置里有几行
export interface SourceOption {
  label: string;
  count: number;
}

/// 当前位置里有哪些来源：每一行的来源名 → 按行数从多到少，同数按名字
export function sourceOptions(labels: ReadonlyArray<string>): SourceOption[] {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, locale()));
}

/// 此刻生效的来源筛选：选过的还在当前位置里就是它，不在了（换了位置、来源被移除）回到 `全部`（null）
export const resolveSource = (
  picked: string | null,
  options: ReadonlyArray<SourceOption>,
): string | null => (picked !== null && options.some((o) => o.label === picked) ? picked : null);
