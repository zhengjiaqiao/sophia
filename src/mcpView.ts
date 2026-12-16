import { listText, t, tn } from "./i18n.ts";
import {
  presentView,
  unportableText,
  viewOf,
  type McpCellView,
  type McpDotState,
} from "./mcpCellState.ts";
import { shortPath } from "./pathText.ts";
import { asSentence, placeInSentence } from "./scopeDialogView.ts";
import { productBadge } from "./brandsView.ts";
import type { ColumnBadge } from "./ui/icons.tsx";
import type { AppFault } from "./backendError.ts";
import type {
  McpCell,
  McpDiff,
  McpEntry,
  McpFieldValue,
  McpLocation,
  McpOverview,
  McpReasonKind,
  McpUndoFileResult,
  McpUndoReport,
} from "./types.ts";

export interface McpDomainRow {
  name: string;
  /** 同名服务的每一个真实来源；不能用任意一个来源掩盖其余状态。 */
  entries: McpEntry[];
}

export interface McpDomain {
  key: string;
  label: string;
  targets: McpLocation[];
  rows: McpDomainRow[];
}

/// core 在格上兜底的两种原因（`reasonKind`）：不说具体原因，由 `viewOf` 换成「用了只有 X 支持的写法」
const isGenericKind = (kind: McpReasonKind | undefined) =>
  kind === "sourceLossy" || kind === "targetLossy";

/**
 * 格上用 core 给这一格的原因：按目标 agent 判断的那句（`Cursor 不支持用命令生成请求头`、
 * `Claude Desktop 不展开 ${…} 这类变量`）比笼统的一句准。core 只给了兜底那两种时不用
 */
export const ownCellReason = (cell: McpCell): string | undefined =>
  cell.reason !== null && !isGenericKind(cell.reasonKind) ? cell.reason : undefined;

/**
 * 一行在一列上的圆点。同名服务合并成一行后，这一列上每个来源各有一个格，要合成一个圆点：
 * - 这一列自己有一份定义（它是本行的来源 `mcpGroupOf`，或它自己的条目带 `own`，或别的来源看它是
 *   `equal` / `sameEndpoint` / `conflict`）：●、可点（点＝确认后从这个 agent 的配置里删掉）。
 *   是不是来源、和来源那份一不一样都不影响（DESIGN「MCP 格子只有两种：● 有、○ 没有」）——
 *   差异是行级事实，交给 `differingSourceIds`，抽屉里那段话说各份是什么（#591 起行上不标）
 * - 再看「这儿还没有」，最后才是两种不可点的异常
 */
export function cellViewOf(
  row: McpDomainRow,
  targetId: string,
  labelOf: (locationId: string) => string,
): McpCellView | null {
  const cells = row.entries.flatMap((entry) => {
    const cell = entry.cells.find((candidate) => candidate.targetId === targetId);
    return cell === undefined
      ? []
      : [
          {
            sourceId: entry.sourceId,
            state: cell.state,
            cellReason: ownCellReason(cell),
            cellReasonKind: cell.reasonKind,
            unsupportedField: entry.unsupportedField,
          },
        ];
  });
  // 无格态：这一行在这一列没有格，例如来源属于另一个域
  if (cells.length === 0) return null;
  const ctx = {
    service: row.name,
    location: labelOf(targetId),
    source: labelOf(mcpGroupOf(row)),
  };
  const holds = cells.some(
    (cell) =>
      cell.state === "own" ||
      cell.state === "equal" ||
      cell.state === "sameEndpoint" ||
      cell.state === "conflict",
  );
  if (targetId === mcpGroupOf(row) || holds) return presentView();
  // 剩下的这一列上都还没有定义；conflict 已在上面摘掉，类型上也进不了 viewOf
  const dots = cells.filter(
    (cell): cell is (typeof cells)[number] & { state: McpDotState } => cell.state !== "conflict",
  );
  const pick = (...states: McpDotState[]) => dots.find((cell) => states.includes(cell.state));
  const found = pick("missing") ?? pick("invalid", "unsupported");
  if (found === undefined) return null;
  return viewOf(found.state, {
    ...ctx,
    source: labelOf(found.sourceId),
    cellReason: found.cellReason,
    cellReasonKind: found.cellReason === undefined ? undefined : found.cellReasonKind,
    unsupportedField: found.unsupportedField,
  });
}

/**
 * 本行在本域里互不一致的那几处副本（spec R2）。返回位置 id，顺序按行内出现的先后。
 * 非空即在服务名后挂纯文字记号「N 份不一样」，点它拉开这一行的抽屉看差异。
 */
export function differingSourceIds(row: McpDomainRow, targetIds: Set<string>): string[] {
  const ids: string[] = [];
  const add = (id: string) => {
    if (!ids.includes(id)) ids.push(id);
  };
  for (const entry of row.entries) {
    for (const cell of entry.cells) {
      if (cell.state !== "conflict" || !targetIds.has(cell.targetId)) continue;
      add(entry.sourceId);
      add(cell.targetId);
    }
  }
  return ids;
}

/// 域名：用户级 / 项目 · <目录名>。侧栏、导入页、跨域说明共用这一份
export const mcpDomainLabel = (key: string): string => {
  if (key === "global") return t("mcp.domain.user");
  const path = key.startsWith("project:") ? key.slice("project:".length) : key;
  return t("mcp.domain.project", { name: path.split(/[\\/]/).filter(Boolean).pop() ?? path });
};

const hasMissingTarget = (entry: McpEntry, targetIds: Set<string>) =>
  entry.cells.some((cell) => targetIds.has(cell.targetId) && cell.state === "missing");

/** 已在本域部分导入的来源，仍可向选中的缺失目标补齐。 */
export const canSupplement = (entry: McpEntry, targetIds: Set<string>) =>
  entry.reason === null && entry.transport !== "unsupported" && hasMissingTarget(entry, targetIds);

/** 指定目标上可安全迁移的来源。动态 helper/不支持的同名副本不在候选内。 */
export const supplementSourcesForTarget = (row: McpDomainRow, targetId: string) =>
  row.entries.filter((entry) => canSupplement(entry, new Set([targetId])));

/// 扫描结果中两个来源彼此明确为 equal，才可把它们视为同一份定义。
const equivalent = (a: McpEntry, b: McpEntry): boolean => {
  const aToB = a.cells.find((cell) => cell.targetId === b.sourceId)?.state;
  const bToA = b.cells.find((cell) => cell.targetId === a.sourceId)?.state;
  return aToB === "equal" && bToA === "equal";
};

/**
 * 为主表“补齐”选择安全的明确来源。
 * 多个能补齐的来源只有在扫描已证明完全等价时才自动使用；否则要求从导入弹窗选来源。
 */
export function sourceForMissing(row: McpDomainRow, targets: McpLocation[]): McpEntry | null {
  const targetIds = new Set(targets.map((target) => target.id));
  const candidates = row.entries.filter((entry) => canSupplement(entry, targetIds));
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const allEquivalent = candidates.every((entry, index) =>
    candidates.slice(index + 1).every((other) => equivalent(entry, other)),
  );
  if (allEquivalent) {
    return candidates[0];
  }
  return null;
}

/**
 * 为一个缺失格选择来源。只有该格上的多个可迁移来源定义不等价时才要求用户选源。
 */
export function sourceForMissingTarget(row: McpDomainRow, targetId: string): McpEntry | null {
  const candidates = supplementSourcesForTarget(row, targetId);
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  return candidates.every((entry, index) =>
    candidates.slice(index + 1).every((other) => equivalent(entry, other)),
  )
    ? candidates[0]
    : null;
}

/**
 * 一个缺失格上能写的几份同名定义里**互不等价**的那几份（等价的只留第一份，顺序按行内先后）。
 * 多于一份就不替用户挑，点格出挑选浮层（DESIGN「MCP 同名多份时就地挑一份写进去」）。
 */
export function pickChoices(row: McpDomainRow, targetId: string): McpEntry[] {
  const out: McpEntry[] = [];
  for (const entry of supplementSourcesForTarget(row, targetId)) {
    if (!out.some((kept) => equivalent(kept, entry))) out.push(entry);
  }
  return out;
}

/// 挑选浮层的标题
export const pickTitle = (name: string, count: number): string =>
  tn("mcp.pick.title", count, { name });

/// 这种格的提示框
export const pickTip = (name: string, count: number): string => tn("mcp.pick.tip", count, { name });

const sameValue = (a: McpFieldValue, b: McpFieldValue) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 挑选浮层里一项的差异摘要：这一份与其他几份差在哪几个字段（`url 不同`，字段名写法同「只标差异」）。
 * 只列这一份独有的值；两份时就是全部不同的字段。三份以上一个独有的都没有（每个值都和另一份撞上），
 * 退回列出全部不同的字段。只给字段名，令牌、密钥的值一概不出现。
 */
export function pickDiffText(diff: McpDiff | null, sourceId: string): string {
  const fallback = diff?.dynamicAuth ? t("mcp.pick.dynamicAuth") : t("mcp.pick.different");
  if (diff === null) return fallback;
  const index = diff.locationIds.indexOf(sourceId);
  if (index < 0 || diff.unreadable.includes(sourceId)) return fallback;
  const readable = diff.locationIds
    .map((id, i) => ({ id, i }))
    .filter(({ id, i }) => i !== index && !diff.unreadable.includes(id))
    .map(({ i }) => i);
  const own = diff.fields
    .filter((f) => readable.every((i) => !sameValue(f.values[i], f.values[index])))
    .map((f) => f.field);
  const fields = own.length > 0 ? own : diff.fields.map((f) => f.field);
  return fields.length > 0
    ? t("mcp.pick.fieldsDiffer", { fields: listText(fields, "enum") })
    : fallback;
}

const domainRows = (entries: McpEntry[]): McpDomainRow[] => {
  const rows = new Map<string, McpDomainRow>();
  for (const entry of entries) {
    const row = rows.get(entry.name);
    if (row) row.entries.push(entry);
    else rows.set(entry.name, { name: entry.name, entries: [entry] });
  }
  return [...rows.values()];
};

/// 按配置域派生表格内容；同名服务合并为一行，但保留本域每个真实来源。
/// 行＝本域自己位置里的服务 ∪ 本域订阅着的别处来源（`overview.subscribed`）的**全部**服务；
/// 同名时自己的那份排在前面（来源列写它）。格只留本域的列
export function mcpDomains(overview: McpOverview): McpDomain[] {
  const locationsByDomain = new Map<string, McpLocation[]>();
  for (const location of overview.locations) {
    const locations = locationsByDomain.get(location.domain);
    if (locations) locations.push(location);
    else locationsByDomain.set(location.domain, [location]);
  }
  const keys = [...locationsByDomain.keys()].sort((a, b) =>
    a === "global" ? -1 : b === "global" ? 1 : 0,
  );
  return keys.map((key) => {
    const targets = (locationsByDomain.get(key) ?? []).filter((location) => !location.matrixHidden);
    const targetIds = new Set(targets.map((target) => target.id));
    const subscribed = new Set(overview.subscribed?.[key] ?? []);
    const own = overview.entries.filter((entry) => targetIds.has(entry.sourceId));
    const foreign = overview.entries.filter((entry) => subscribed.has(entry.sourceId));
    return {
      key,
      label: mcpDomainLabel(key),
      targets,
      rows: domainRows(
        [...own, ...foreign].map((entry) => ({
          ...entry,
          cells: entry.cells.filter((cell) => targetIds.has(cell.targetId)),
        })),
      ),
    };
  });
}

/// 行的来源位置（「来源」列写它）：第一份定义所在的位置（扫描按位置顺序产出条目，第一份就是「原件」那一格）
export const mcpGroupOf = (row: McpDomainRow): string => row.entries[0]?.sourceId ?? "";

// ===== 多位置（spec 2026-09-26-object-first-navigation R6 R7）=====
// 范围里可能不止一个位置（`全部` = 用户级 + 选中的项目）。每个位置一页（`McpDomain`），这里把几页并成一张表：
// 行带上自己的位置（同一个服务在两处就是两行），列按 agent 归并。
// 位置 id 与 core 同一写法：用户级 `<harness>`，项目 `project:<路径>::<harness>`（Claude Code 的本地配置是
// `::claude-code:local`），id 的末段就是列。Claude Code 只占一列（#495，取代 spec 2026-09-30-mcp-claude-self-team R1 的
// 「仅自己 / 团队共享」两列）：用户级配置、项目的 `.mcp.json` 与项目的本地配置都归到 `claude-code`，项目里那一格
// 本地配置与 `.mcp.json` 有一处有就是 ●（`McpColumn.alt`）

/// Claude Code 那一列
export const CLAUDE_CODE = "claude-code";

/// 位置 id → 它归到哪一列
export function mcpColumnOf(locationId: string): string {
  const at = locationId.lastIndexOf("::");
  const tail = at < 0 ? locationId : locationId.slice(at + 2);
  return tail === "claude-code:local" ? CLAUDE_CODE : tail;
}

/// Claude Code 在项目里的本地配置（`~/.claude.json` 里这个项目那一段）：不随仓库提交，与 `.mcp.json` 同一列
export const isClaudeLocal = (l: { id: string; harnessId: string; selector?: string }): boolean =>
  l.harnessId === "claude-code" &&
  ((l.selector !== undefined && l.selector !== null) || l.id.endsWith("::claude-code:local"));

/// 一个配置位置在句子里的名字（改生效范围的菜单与提示条、配置文件页）：Claude Code 的本地配置说
/// `Claude Code 本地配置`（与 .mcp.json 那一处分得开），别家写 agent 名（Claude Desktop 照界面语言说，见 `mcpAgentName`）
export function mcpLocationSentence(l: {
  id: string;
  label: string;
  harnessId: string;
  selector?: string;
}): string {
  if (l.harnessId === "claude-code")
    return isClaudeLocal(l)
      ? t("mcp.claude.localSentence", { agent: "Claude Code" })
      : "Claude Code";
  return mcpAgentName(l);
}

/// 一个配置位置是哪个 agent（格子原因句、提示条的 agent 图标）：位置名里 agent 那一段（`Claude Code`），
/// 不带 core 给的英文作用域（`Claude Code · User MCPs`，spec #239 第 42 条）。Claude Desktop 在句子里
/// 简体叫「Claude 桌面应用」（spec #239 第 48 条）；列头仍是它自己的名字（`groupClaudeColumns`）
export const mcpAgentName = (l: { label: string; harnessId?: string }): string =>
  l.harnessId === "claude-desktop" ? t("common.term.claudeDesktop") : l.label.split(" · ")[0];

/// MCP 页命令本身出错（扫描、撤销、删除、拷贝路径、在访达中显示）交给窗口顶上横幅的一条：一句是该处的失败句
/// `sentence`，原文进「!」；后端已经分好两层的（`[code] 一句`）照它的一句（spec #239「错误怎么分两层」，#302）
export const mcpCommandFault = (error: unknown, sentence: string): AppFault => ({
  text: String(error),
  fallback: sentence,
});

/// 一条写入 / 删除结果在提示条里能说的原因：分不出原因的（core 给了原文 `detail`）不说，只写失败句（spec #239 第 43 条，
/// DESIGN「文案表达 › 出错的时候」）——`原子写入失败` 这类兜底句与系统原文不进提示条，原文已进日志
export const mcpEntryReason = (entry: { message: string; detail?: string }): string | undefined =>
  entry.detail === undefined && entry.message !== "" ? entry.message : undefined;

/// 撤销没撤成（`failed`）时提示条说什么（#320）。一次撤销涉及几个文件、前面几份已还原、到某一份停下时，
/// 说清哪几份已还原、哪几份没有：`已还原 用户级 · Claude Code，用户级 · Codex 的配置文件之后又被改过`；没还原成的那份
/// 说得出原因时接在后面（`… 未还原 · 没有写入权限`），分不出的不说（原文已进日志）。没还原的那几份的完整路径进副行
/// （`paths`，提示条的 `stats`）。一份都没还原的照旧只说那一份的原因、不带副行。
/// `placeOf`：文件路径 → 句子里的名字（`mcpUndoPlaceOf`）；认不出的（`.gitignore`）写文件名
export function mcpUndoFailure(
  report: McpUndoReport,
  placeOf: (path: string) => string | undefined,
): { reason?: string; paths: string[] } {
  const restored = report.files.filter((f) => f.outcome === "restored" || f.outcome === "removed");
  const stopped = report.files.find((f) => f.outcome === "failed" || f.outcome === "changed");
  if (restored.length === 0 || stopped === undefined)
    return { reason: mcpEntryReason(report), paths: [] };
  const skipped = report.files.filter((f) => f.outcome === "skipped");
  const fileName = (path: string) => path.split(/[/\\]/).pop() ?? path;
  // 按文件去重（同一个文件只说一次），不按名字：两处同名时各说各的
  const paths = (files: McpUndoFileResult[]) => [...new Set(files.map((f) => f.targetPath))];
  const names = (files: McpUndoFileResult[], config: boolean) =>
    listText(
      paths(files).map((path) => {
        const place = placeOf(path);
        if (place === undefined) return fileName(path);
        return config ? t("mcp.undo.configOf", { agent: place }) : place;
      }),
      "and",
    );
  const done = names(restored, false);
  const left = [stopped, ...skipped];
  if (stopped.outcome === "changed" && skipped.length === 0)
    return {
      reason: t("mcp.undo.partialChanged", {
        restored: done,
        changed: names([stopped], true),
      }),
      paths: paths(left),
    };
  const sentence = t("mcp.undo.partialFailed", { restored: done, failed: names(left, true) });
  const why = mcpEntryReason(stopped);
  return { reason: why === undefined ? sentence : `${sentence} · ${why}`, paths: paths(left) };
}

/// 撤销没撤成时「在访达中显示备份」打开哪一份（#429）：没还原的那份（`failed` / `changed`）的备份；它没有备份
/// （新建文件的写入）时退回第一份有备份的
export const mcpUndoBackup = (files: readonly McpUndoFileResult[]): string | null =>
  files.find((f) => (f.outcome === "failed" || f.outcome === "changed") && f.backupPath !== null)
    ?.backupPath ??
  files.find((f) => f.backupPath !== null)?.backupPath ??
  null;

/// 撤销结果里的一个文件在句子里叫什么（`mcpUndoFailure`）：与表格同一套位置名（`copyName`，`用户级 · Codex`、
/// `sophia · Codex`），项目、用户级分得开；Claude 桌面应用第三方模式那一份（`mirrors`）写
/// `用户级 · Claude 桌面应用（第三方模型）`。不是哪个位置的（`.gitignore`）为 undefined
export function mcpUndoPlaceOf(
  locations: readonly McpLocation[],
  copyName: (location: McpLocation) => string,
): (path: string) => string | undefined {
  return (path) => {
    const own = locations.find((l) => l.path === path);
    if (own) return copyName(own);
    const mirrored = locations.find((l) => l.mirrors?.includes(path));
    return mirrored ? t("mcp.undo.thirdPartyCopy", { name: copyName(mirrored) }) : undefined;
  };
}

/// 批量写入里没写成的那一处：`加到 Codex 失败 · 没有写入权限，没动`；分不出原因时只写 `加到 Codex 失败`
export function mcpFailedAt(location: string, entry: { message: string; detail?: string }): string {
  const message = mcpEntryReason(entry);
  return message === undefined
    ? t("mcp.write.failedAtPlain", { location })
    : t("mcp.write.failedAt", { location, message });
}

/// 写入的命令本身出错（不是某一处没写成）时交给窗口顶上横幅的那一条（spec #239 第 43 条）：后端给的是没有
/// `[code]` 前缀的原文时，一句换成该处的失败句（`加到 Codex 失败`），原文连同要写的文件完整路径进「!」；
/// 后端已经分好两层的原样交给横幅
export function mcpWriteFault(error: string, sentence: string, paths: readonly string[]): AppFault {
  if (/^\[[a-z_]+]/.test(error)) return { text: error };
  return { text: [error, ...paths].join("\n"), fallback: sentence };
}

/// 撤销「修改生效范围」时，去处那几份没删成：`从 CardBox 删除失败 · 没有写入权限，未改动`；分不出原因时只写
/// `从 CardBox 删除失败`（原文已进日志，提示条不放「!」）
export function mcpTakeBackFailed(
  place: string,
  entry: { message: string; detail?: string },
): string {
  const message = mcpEntryReason(entry);
  return message === undefined
    ? t("mcp.scope.takeBackFailedPlain", { place })
    : t("mcp.scope.takeBackFailed", { place, message });
}

/// ⊘ 格的提示框（spec #239 第 44 条）：第一行说人话，第二行写具体原因（SSE 传输、`${…}` 变量、字段名，
/// core 按目标 agent 给的那一句）。联网的 MCP 进不了 Claude Desktop 的配置文件：第一行直接说去哪加，不再要第二行
export function mcpBlockedTip(
  view: { reason?: string; reasonKind?: McpReasonKind },
  target: string,
): { tip: string; detail?: string } {
  if (view.reasonKind === "desktopRemote") return { tip: t("mcp.cell.desktopRemote") };
  const tip = t("mcp.batch.cantWrite", { target });
  return view.reason ? { tip, detail: view.reason } : { tip };
}

/// 行键：位置 + 服务名（同名服务在一个位置里合成一行）
export const mcpRowKey = (domainKey: string, name: string) => `${domainKey}|${name}`;

export interface McpPlacedRow extends McpDomainRow {
  domainKey: string;
}

export interface McpColumn {
  /// 列 id：位置 id 的末段（`claude-code` / `claude-code:local` / `codex`）
  id: string;
  harnessId: string;
  /// 列头：一个品牌只有这一列时是品牌名（`Claude`），合组时是这一格自己的产品名（`Claude Code`，读屏与图标用）
  name: string;
  /// 品牌名单还没读回来、两列同名时区分它们的那一段（位置名 ` · ` 后的 `Local`），只进句子里的名字（`sentence`）
  scope?: string;
  /// 合组时组里这一格标志右下角的角标（#494 列头 B′）：`Code` 终端、`Desktop` 显示器（`productBadge`）
  badge?: ColumnBadge;
  /// 合组列头（`groupBrandColumns`）：同一品牌的几列各画自己的标志，靠角标区分
  group?: McpColumnGroup;
  /// 列在句子里的名字（提示框、提示条、读屏）：`Claude Code` / `Codex`
  sentence: string;
  /// 列头提示框与选择行用的名字：只有一个位置时是那个位置名（`Claude Code · Local MCPs`），否则同 `sentence`
  label: string;
  /// 位置 key → 这一列在那个位置的配置位置（写进去的那一处；Claude Code 在项目里是 `.mcp.json`）
  targets: Map<string, McpLocation>;
  /// 位置 key → 同一格里另一处（Claude Code 在项目里的本地配置，#495）：有它的也画 ●，点 ● 一起删
  alt?: Map<string, McpLocation>;
}

export interface McpTable {
  /// 并进来的各页（按范围的次序）
  pages: McpDomain[];
  /// 位置 key → 位置列里写的名字；每个位置都有（位置列一直在，R7 2026-09-30）
  places: Map<string, string>;
  columns: McpColumn[];
  rows: McpPlacedRow[];
}

/// 位置名：用户级 / 项目文件夹名（`添加 MCP 来源到 CardBox`）
export const mcpPlaceName = (page: McpDomain): string =>
  page.key === "global"
    ? t("mcp.domain.user")
    : (page.key
        .replace(/^project:/, "")
        .split(/[/\\]+/)
        .filter(Boolean)
        .pop() ?? page.label);

const headOf = (l: McpLocation) => l.label.split(" · ")[0];
const scopeOf = (l: McpLocation) => l.label.split(" · ")[1]?.replace(/ MCPs$/, "");

/// 一个产品属于哪个品牌（core `list_harnesses`）：MCP 页按品牌合组
export interface McpProduct {
  id: string;
  name: string;
  brand: string;
  brandName: string;
}

/// 位置 key → 位置列里写的名字（位置列一直在，R7 2026-09-30）；同名项目按短路径区分。给全部位置时就是生效范围列
/// 要放得下的那些名字（#494：列宽不随当前选中的范围变）
export function mcpPlaces(pages: ReadonlyArray<McpDomain>): Map<string, string> {
  const places = new Map<string, string>();
  const names = pages.map(mcpPlaceName);
  pages.forEach((page, i) => {
    const dup = names.filter((n) => n === names[i]).length > 1 && page.key !== "global";
    places.set(
      page.key,
      dup ? `${names[i]} · ${shortPath(page.key.replace(/^project:/, ""))}` : names[i],
    );
  });
  return places;
}

/// `products`：已安装产品的品牌（#251）。还没读回来时为空，各列各自成列
export function mergeMcpDomains(
  pages: ReadonlyArray<McpDomain>,
  products: ReadonlyArray<McpProduct> = [],
): McpTable {
  const byId = new Map<string, Omit<McpColumn, "scope" | "sentence" | "label">>();
  for (const page of pages) {
    for (const target of page.targets) {
      const id = mcpColumnOf(target.id);
      const col = byId.get(id) ?? {
        id,
        harnessId: target.harnessId,
        name: headOf(target),
        targets: new Map<string, McpLocation>(),
      };
      // Claude Code 的本地配置与 .mcp.json 同一格：写进去的是 .mcp.json，本地配置是同一格里另一处
      if (isClaudeLocal(target)) {
        col.alt ??= new Map<string, McpLocation>();
        col.alt.set(page.key, target);
      } else col.targets.set(page.key, target);
      byId.set(id, col);
    }
  }
  const raw = [...byId.values()];
  const columns = raw.map((col): McpColumn => {
    const clash = raw.filter((other) => other.name === col.name).length > 1;
    const scopes = new Set([...col.targets.values()].map(scopeOf));
    // Claude Code 一列（#495）：位置名里的 `User MCPs` / `Project MCPs` 不进名字
    if (col.harnessId === "claude-code") scopes.clear();
    const scope = clash && scopes.size === 1 ? [...scopes][0] : undefined;
    const sentence = scope
      ? `${col.name} ${scope.toLowerCase()}`
      : mcpAgentName({ label: col.name, harnessId: col.harnessId });
    const only = col.targets.size === 1 ? [...col.targets.values()][0] : undefined;
    return { ...col, scope, sentence, label: only?.label ?? sentence };
  });
  return {
    pages: [...pages],
    places: mcpPlaces(pages),
    columns: groupBrandColumns(columns, products),
    rows: pages.flatMap((page) => page.rows.map((row) => ({ ...row, domainKey: page.key }))),
  };
}

// ===== 按品牌合组的列头（#251；DESIGN「MCP 支持哪些 agent › 列头」）=====

export interface McpColumnGroup {
  id: string;
  /// 这一组的代表图标：组里第一格的产品（选择行「所有 agent」键上一组只画一枚）
  agentId: string;
  /// 品牌名（原样）
  name: string;
}

/**
 * 列按品牌排在一起，位置在这个品牌第一列原来的位置；组里按产品先后。
 * - 一个品牌只有一列：列头写品牌名，不画组（只装了 Claude Code：`Claude`）
 * - 一个品牌有几列：合组——每格画品牌标志，右下角挂产品的角标（`Code` 终端、`Desktop` 显示器，#494）
 * 品牌名单还没读回来时每个产品自成一个品牌、名字取位置名
 */
export function groupBrandColumns(
  columns: McpColumn[],
  products: ReadonlyArray<McpProduct>,
): McpColumn[] {
  const brandOf = (c: McpColumn) => {
    const p = products.find((x) => x.id === c.harnessId);
    return p ?? { id: c.harnessId, name: c.name, brand: c.harnessId, brandName: c.name };
  };
  const harnessOrder = [...new Set(columns.map((c) => c.harnessId))];
  const rank = (c: McpColumn) => harnessOrder.indexOf(c.harnessId);
  const brands = [...new Set(columns.map((c) => brandOf(c).brand))];
  return brands.flatMap((brand) => {
    const run = columns.filter((c) => brandOf(c).brand === brand).sort((x, y) => rank(x) - rank(y));
    const info = brandOf(run[0]);
    const group: McpColumnGroup | undefined =
      run.length > 1 ? { id: brand, agentId: run[0].harnessId, name: info.brandName } : undefined;
    return run.map((col): McpColumn => {
      const product = brandOf(col);
      return group
        ? { ...col, name: product.name, badge: productBadge(col.harnessId), group }
        : { ...col, name: info.brandName, group: undefined };
    });
  });
}

/// 项目里 Claude Code 那一格点了会写进 `.mcp.json`（写进 / 挑一份写进）时，提示框第二行末尾接的一句（#115）：
/// Claude Code 对项目 `.mcp.json` 里的服务第一次会问要不要用，写进去之后还要在那边启用才生效。
/// 用户级、别的 agent 写进去就生效、点了是删的格子，原样返回
export function withEnableNote(
  detail: string | null,
  columnId: string,
  domainKey: string,
  writes: boolean,
): string | null {
  if (!writes || columnId !== CLAUDE_CODE || domainKey === "global") return detail;
  const note = t("mcp.claude.enableNote");
  return detail === null ? note : `${detail} · ${note}`;
}

/// 设置里 `显示的 agent` 勾了 OpenCode：MCP 页还写不了它（core `mcp::supports`），没有它的列，筛选行下说一声（#115）
export const openCodeNoticeWanted = (shown: readonly string[]): boolean =>
  shown.includes("opencode");

/// 成了的几条里第一条「第三方模式那一份没写成」的整句（`McpReportEntry.mirrorFailed`，spec 2026-10-05-mcp-claude-3p）：
/// 成功的提示条借 `reason` 的位置接它。没有就是 undefined
export const mirrorFailedNote = (
  entries: ReadonlyArray<{ outcome: string; mirrorFailed?: string }>,
): string | undefined =>
  entries.find((e) => (e.outcome === "created" || e.outcome === "removed") && e.mirrorFailed)
    ?.mirrorFailed;

// ===== 第一批新加的三家（DESIGN「MCP 支持哪些 agent」，spec 2026-09-27-mcp-batch1 R5 R6）=====

/// 列头提示框另起的一行：项目位置下的 Copilot 列说一句它也读 Claude Code 的 `.mcp.json`——
/// Copilot 的项目格只反映 `.github/mcp.json`，一个服务可能在 Copilot 里能用、格子却是 ○
export function mcpColumnNote(
  column: Pick<McpColumn, "harnessId" | "targets"> & Partial<Pick<McpColumn, "id">>,
): string | undefined {
  if (column.harnessId !== "github-copilot") return undefined;
  return [...column.targets.keys()].some((key) => key !== "global")
    ? t("mcp.column.copilotNote", { copilot: "Copilot", claude: "Claude Code" })
    : undefined;
}

/// 多位置时这一行的位置没有这一列（空着、不可点）的提示框。只有用户级的产品（Claude Desktop）没有项目级：直说
/// （列在句子里的名字，Claude Desktop 照界面语言说「Claude 桌面应用」，见 `mcpAgentName`）
export function mcpBlankTip(
  place: string,
  column: Pick<McpColumn, "id" | "harnessId" | "sentence"> & Partial<Pick<McpColumn, "targets">>,
): { tip: string; detail?: string } {
  // 只在用户级有配置位置的产品（Claude Desktop）：它没有项目级，不按产品名特判
  const userOnly =
    column.targets !== undefined && [...column.targets.keys()].every((key) => key === "global");
  if (userOnly) return { tip: t("mcp.blank.noProjectLevel", { agent: column.sentence }) };
  return { tip: t("mcp.blank.noLocation", { place, column: column.sentence }) };
}

// ===== 修改生效范围：移过去整行（spec 2026-09-30-mcp-config-scope R3 R4；2026-10-11 起只有移过去，#498）=====

/// 移过去的计划：每个亮着的 agent 一项（源是它自己在这边的那份，写进目标那一级同一个 agent 的配置），写成之后从这边删掉。
/// 目标那一级没有它的配置位置的留在原处（#498 第二版起不问给谁用）
export interface ScopeMove {
  /// 要写进目标的几项（`sourceId` 就是写成之后要从这边删掉的那一份）
  selections: Array<{ sourceId: string; name: string; targetId: string }>;
  /// 留在原处的：列在句子里的名字（`Claude Desktop`）——目标那一级没有它的配置位置
  stays: string[];
  /// 有位置、但这份配置写不过去的（扫描时就知道：`Codex 不支持迁移字段 cwd`）：也留在原处，原因照实说
  cant: Array<{ agent: string; reason: string }>;
}

/// 扫描里一份定义放到某个位置时的格（跨生效范围的格也在扫描里：`overview.entries[].cells`）
export type ScopeCellAt = (
  sourceId: string,
  name: string,
  targetId: string,
) => { cell: McpCell; unsupportedField?: string | null } | undefined;

/// 去处里这一列写进去的那一处：Claude Code 在项目里写 `.mcp.json`（同各 agent 默认放项目文件，#492），
/// 不写本地配置（勾了「不随仓库提交」时由调用方换成本地配置）
const columnTarget = (targets: ReadonlyArray<McpLocation>, column: string) =>
  targets.find((t) => mcpColumnOf(t.id) === column && !isClaudeLocal(t)) ??
  targets.find((t) => mcpColumnOf(t.id) === column);

/// 这一行在这边亮着的几份
const litSources = (row: McpDomainRow, from: McpDomain, labelOf: (id: string) => string) =>
  from.targets.filter((source) => cellViewOf(row, source.id, labelOf)?.dot === "linked");

/// 扫描说这一份写不过去时的原因；能写（或扫描里没有这一格）时为 null
const cantReason = (
  row: McpDomainRow,
  source: McpLocation,
  dest: McpLocation,
  nameOf: (location: McpLocation) => string,
  cellAt?: ScopeCellAt,
): string | null => {
  const at = cellAt?.(source.id, row.name, dest.id);
  if (at === undefined || at.cell.state === "missing") return null;
  return ownCellReason(at.cell) ?? unportableText(row.name, nameOf(source), at.unsupportedField);
};

export function scopeMovePlan(
  row: McpDomainRow,
  from: McpDomain,
  to: McpDomain,
  labelOf: (locationId: string) => string,
  nameOf: (location: McpLocation) => string,
  cellAt?: ScopeCellAt,
): ScopeMove {
  const selections: ScopeMove["selections"] = [];
  const stays: string[] = [];
  const cant: ScopeMove["cant"] = [];
  const destOf = (column: string) => columnTarget(to.targets, column);
  for (const source of litSources(row, from, labelOf)) {
    const dest = destOf(mcpColumnOf(source.id));
    // 目标那一级没有的、两份落到同一处（项目里本地配置与 .mcp.json 都有）：只动第一份，另一份留着，不替用户丢掉
    if (dest === undefined || selections.some((sel) => sel.targetId === dest.id)) {
      stays.push(nameOf(source));
      continue;
    }
    // 扫描已经知道写不过去的（这一家不支持那种写法）：不等写入失败，确认框里先说
    const why = cantReason(row, source, dest, nameOf, cellAt);
    if (why !== null) {
      cant.push({ agent: nameOf(source), reason: why });
      continue;
    }
    selections.push({ sourceId: source.id, name: row.name, targetId: dest.id });
  }
  return { selections, stays, cant };
}

/// 确认框里这个去处为什么不能选：`why` 整句（悬停、按下即说），`note` 名字后的短句（`已有同名的 filesystem`）；能选时为 null
export function scopeMoveBlocked(
  row: McpDomainRow,
  plan: ScopeMove,
  from: McpDomain,
  to: McpDomain,
  toName: string,
  labelOf: (locationId: string) => string,
): { why: string; note: string } | null {
  if (to.key === from.key) {
    const here = t("mcp.scope.here");
    return { why: here, note: here };
  }
  const taken = to.rows.some(
    (r) =>
      r.name === row.name && to.targets.some((t) => cellViewOf(r, t.id, labelOf)?.dot === "linked"),
  );
  // English 不拿 User 当主语、也不写 in User：用户级写 `the User scope`
  if (taken)
    return {
      why: t("mcp.scope.taken", { place: placeInSentence(to.key, toName), name: row.name }),
      note: t("mcp.scope.takenNote", { name: row.name }),
    };
  if (plan.selections.length === 0 && plan.cant.length > 0)
    return { why: plan.cant[0].reason, note: plan.cant[0].reason };
  if (plan.selections.length === 0) {
    if (plan.stays.length === 0) {
      const nothing = t("mcp.scope.nothingToMove");
      return { why: nothing, note: nothing };
    }
    const user = to.key === "global";
    return {
      why: t(user ? "mcp.scope.agentsNoUserLevel" : "mcp.scope.agentsNoProjectLevel", {
        agents: listText(plan.stays),
      }),
      note: t(user ? "mcp.scope.noUserLevel" : "mcp.scope.noProjectLevel"),
    };
  }
  return null;
}

/// 整行哪儿都去不了（第 9 节第 4 条）：确认框里每个别的去处都去不了时，生效范围格的 `修改` 禁用、悬停与按下说这一句，
/// 不打开一个全灰的弹窗。这一行在用户级、只在没有项目级的 agent 里（Claude Desktop）时说
/// `Claude Desktop 没有项目级的配置，github 无法移到项目`；别的情形说第一个去处的原因。
/// `blocked` 按列表顺序给每个别的去处的原因（能去为 null）；一个能去的都没有才返回原因
export function scopeRowBlocked(
  row: McpDomainRow,
  from: McpDomain,
  blocked: ReadonlyArray<{ key: string; why: string | null; noLevel: string[] }>,
): string | null {
  const others = blocked.filter((b) => b.key !== from.key);
  if (others.length === 0 || others.some((b) => b.why === null)) return null;
  // 只在没有项目级的 agent 里（Claude Desktop）：有配置位置的项目都因此去不了（别的项目本来就没有能写 MCP 的位置）
  const agents = others.find((b) => b.key !== "global" && b.noLevel.length > 0)?.noLevel ?? [];
  if (from.key === "global" && agents.length > 0)
    return tn("mcp.scope.rowNoProject", agents.length, {
      agents: listText(agents),
      name: row.name,
    });
  return others[0].why;
}

/// 确认框里选中那一项名字后「!」的一句：留在原处的那几家——目标那一级没有它的配置位置的与写不过去的（`cant`）并进
/// 同一句 `Claude Desktop、Codex 那份留在用户级。`，写不过去的原因另见 `scopeCantNotes`；都写得过去时没有这一句
export function scopeStaysText(plan: ScopeMove, fromName: string): string | undefined {
  const stays = scopeStaying(plan);
  return stays.length > 0
    ? tn("mcp.scope.consStays", stays.length, { agents: listText(stays), from: fromName })
    : undefined;
}

/// 留在原处的那几家：目标那一级没有它的配置位置的，与写不过去的（确认框与做完的提示条说同一份名单）
export const scopeStaying = (plan: ScopeMove): string[] => [
  ...new Set([...plan.stays, ...plan.cant.map((c) => c.agent)]),
];

/// 写不过去的原因（`Codex 不支持迁移字段 cwd` 那一类，补上句号）：跟在「!」里留在原处那一句后面，同一句只说一次
export function scopeCantNotes(plan: ScopeMove): string[] {
  return [...new Set(plan.cant.map((c) => asSentence(c.reason)))];
}

/// 做完之后提示条接的一句：只接做完才确定的事——留在原处的那几家（`Claude Desktop 那份留在用户级`）。
/// 「只在 X 里能用了」不写：弹窗里已经说过（#498 第二版画板第 3 节）
export function scopeMovedTrail(fromName: string, stays: string[]): string[] {
  return stays.length > 0
    ? [tn("mcp.scope.trailStays", stays.length, { agents: listText(stays), from: fromName })]
    : [];
}
