/// Skills「我的」的 `来源` 筛选与抽屉里的 `来自 … ›`（#692；#703 起推入合集页，决策记录 docs/decisions/2026-12-15-692-filter-by-source.md）。
/// 来源＝skill 从哪里装的（core `Overview.installedFrom`，按原件路径认）；代码里的 `source` 多是存放位置的旧叫法，
/// 这里一律叫 `from`。纯逻辑，不碰 React（tests/skill-from.test.ts）
import { locale } from "./i18n.ts";
import type { SkillFrom } from "./types.ts";

/// `未知`（无法识别来源）那一项的值：不用界面上的字（换了语言、或真有个来源就叫这几个字时会撞）
export const UNKNOWN_FROM = "\u0000unknown";

/// 单子里的一项：`key` 是来源名的小写（同一个仓库大小写写法不同算一个），`label` 是先见到的那种写法；
/// `未知` 的 `key` 是 UNKNOWN_FROM、`label` 为空（界面上写 `未知` + 灰字 `无法识别来源`）
export interface FromOption {
  key: string;
  label: string;
  count: number;
  /// 名字前放谁的头像（`fromOwner`，#708）；不在 GitHub 上的、`未知` 为 null
  owner: string | null;
}

/// 来源名前放谁的头像（#708）：GitHub 上的取 `owner/repo` 的 owner；不在 GitHub 上的（GitLab、下载地址等）
/// 没有头像（null）——只向 GitHub 请求作者头像
export function fromOwner(from: SkillFrom): string | null {
  if (!from.github) return null;
  const owner = from.label.split("/")[0].trim();
  return owner === "" ? null : owner;
}

/// 一行的来源值（单子与筛选按它认）：认不出的是 UNKNOWN_FROM
export const fromKey = (from: SkillFrom | null | undefined): string =>
  from ? from.label.toLowerCase() : UNKNOWN_FROM;

/// 当前视图里有哪些来源：按个数从多到少、同数按名字（不分大小写，按界面语言排），`未知` 永远在最后。
/// 一个认得的来源都没有时只剩 `未知`（或空）：下拉照样常驻、单子里只有 `全部`（+ `未知`），同 `存放位置`（#704）
export function fromOptions(froms: ReadonlyArray<SkillFrom | null | undefined>): FromOption[] {
  const known = new Map<string, FromOption>();
  let unknown = 0;
  for (const from of froms) {
    if (!from) {
      unknown += 1;
      continue;
    }
    const key = fromKey(from);
    const hit = known.get(key);
    if (hit) hit.count += 1;
    else known.set(key, { key, label: from.label, count: 1, owner: fromOwner(from) });
  }
  const sorted = [...known.values()].sort(
    (a, b) =>
      b.count - a.count ||
      a.label.localeCompare(b.label, locale(), { sensitivity: "base" }) ||
      a.label.localeCompare(b.label),
  );
  return unknown > 0
    ? [...sorted, { key: UNKNOWN_FROM, label: "", count: unknown, owner: null }]
    : sorted;
}

/// 此刻生效的来源：选过的还在当前视图里就是它；换了生效范围、存放位置后不在了回到 `全部`（null）
export const resolveFrom = (
  picked: string | null,
  options: ReadonlyArray<FromOption>,
): string | null => (picked !== null && options.some((o) => o.key === picked) ? picked : null);

/// 单子里来源（含 `未知`）超过这么多个才在顶上出搜索框（同末位单子的 SEARCH_FROM）
export const FROM_SEARCH_FROM = 8;

export const fromSearchable = (options: ReadonlyArray<FromOption>): boolean =>
  options.length > FROM_SEARCH_FROM;

/// 单子里的搜索：只匹配行上看得见的字（`owner/repo` 的任意部分；`未知` 那一项是 `未知` 与灰字），不分大小写
export function matchFrom(visible: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  return q === "" || visible.toLowerCase().includes(q);
}

/// 抽屉里 `来自 owner/repo ›` 推入的合集页是哪个仓库（`owner/repo`，#703）；不在 GitHub 上的、认不成两段的
/// 没有合集页（null），只写字
export function fromRepo(from: SkillFrom): string | null {
  if (!from.github) return null;
  const parts = from.label.split("/");
  if (parts.length !== 2 || parts.some((p) => p === "")) return null;
  return from.label;
}
