/// 孤链成行（DESIGN「没有收件箱、待处理页和「忽略」」那张表：链接失效，原件已不在）。
///
/// 扫描把 agent 目录里解析不到的链接都算成了清除动作（`DomainPage.broken`）。原件还在的那些
/// 落在某一行的格上（虚线环，点一下重新链接）；**没有哪一行的格对得上的**就是孤链——原件早就不在了，
/// 矩阵里照样给它成一行：名字 + 存放位置写「不在了」，该 agent 格是虚线环，点格＝清除这条链接。
/// 同一个名字在几个 agent 下都有孤链，合成一行、各格各清各的。
///
/// 纯逻辑，不碰 api、不产 JSX。
import { t } from "./i18n.ts";
import type { DomainPage, PlannedAction } from "./types.ts";

/// 孤链行的行键前缀。真行的键是「来源路径|skill」，来源路径不会以它开头
export const ORPHAN_KEY_PREFIX = "orphan|";

/// 存放位置格里写的字（`ink-faint`）
export const orphanOrigin = () => t("skills.orphan.origin");

/// 孤链格的提示框：不确认——链接本来就指向空处
export const orphanTip = () => t("skills.orphan.tip");

/// 勾选框为什么勾不动：这一行没有原件，没有可加上或移除的
export const orphanSelectReason = () => t("skills.orphan.selectReason");

/// 一条孤链：在哪一列、清它要执行的动作（原样交给 `api.applyAll([clear], true)`）
export interface OrphanLink {
  targetId: string;
  clear: PlannedAction;
}

export interface OrphanRow {
  key: string;
  skill: string;
  /// 原件原来在哪（链接指向的那个已经不存在的位置），给存放位置格的提示框
  pointedTo: string;
  links: OrphanLink[];
}

export function orphanRows(page: DomainPage): OrphanRow[] {
  // 已经落在某一行格上的链接不算孤链：那一格自己画虚线环、点一下重新链接
  const covered = new Set(page.rows.flatMap((row) => row.cells.map((cell) => cell.path)));
  const out = new Map<string, OrphanRow>();
  for (const action of page.broken) {
    if (action.kind !== "brokenLink" || covered.has(action.targetPath)) continue;
    // 落在哪一列：这个文件夹是哪一列自己的就是那一列；不是谁自己的（#487：只显示 Cursor 时 Claude Code 的文件夹）
    // 就落在读它的每一列，各格清的是同一条。找不到列就没有格可放：不硬塞进别的列
    const own = page.targets.filter((t) => t.path === action.target);
    const columns = own.length ? own : page.targets.filter((t) => t.reads?.includes(action.target));
    if (columns.length === 0) continue;
    const key = ORPHAN_KEY_PREFIX + action.itemName;
    const row = out.get(key) ?? {
      key,
      skill: action.itemName,
      pointedTo: action.sourcePath,
      links: [],
    };
    for (const target of columns)
      if (!row.links.some((link) => link.targetId === target.id))
        row.links.push({ targetId: target.id, clear: action });
    out.set(key, row);
  }
  return [...out.values()];
}

/// 表格上方那一句的读数（`OrphanNotice`）：几个 skill、几条失效链接，以及「全部清除」要执行的全部动作。
/// 一条失效链接可能落在读那个文件夹的几列上（#487），按它的路径只算一条、只清一次
export function orphanTotals(orphans: ReadonlyArray<OrphanRow>): {
  skills: number;
  links: number;
  clears: PlannedAction[];
} {
  const clears = [
    ...new Map(
      orphans.flatMap((o) => o.links.map((l) => [l.clear.targetPath, l.clear] as const)),
    ).values(),
  ];
  return { skills: orphans.length, links: clears.length, clears };
}
