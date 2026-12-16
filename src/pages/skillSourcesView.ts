/// 存放位置页（Skills，DESIGN「位置页 › 存放位置页」，#638）与配置文件页（MCP，#646）的纯逻辑：节的先后、
/// `+ 文件夹` 菜单里的范围、节头「自动同步到」与开关的说法（#640；MCP 的按 `noun` 换句子、跳过来源自己那家）、
/// 开关的读屏名、加上之后那一窗。不碰 api、不产 JSX。
import { listText, t, tn } from "../i18n.ts";
import type { SyncAgent } from "../types.ts";
import type { ToastText } from "./sourcesModel.ts";

/// 两页的来源种类（`SourcesModel.noun`）
export type SourcesNoun = "skill" | "MCP";

/// 节标题行右侧的列标签 `自动同步到` 与它的提示框（只说两句：管什么、不管什么）
export const syncHead = () => t("skills.folderSync.head");
export const syncTip = (noun: SourcesNoun) =>
  noun === "MCP" ? t("sources.mcpSync.tip") : t("skills.folderSync.tip");

/// 名字后的读数：`57 个 skill` / `6 个服务`
export const countText = (noun: SourcesNoun, count: number) =>
  noun === "MCP" ? tn("sources.count.service", count) : tn("sources.count.skill", count);

/// 这个范围勾着的那几家的名字，顿号连接（`Claude Code、Codex`）；一家都没勾为 null（框里写淡字 `不同步`）
export function syncAgentsText(agents: readonly SyncAgent[]): string | null {
  const on = agents.filter((a) => a.on).map((a) => a.label);
  return on.length > 0 ? listText(on, "enum") : null;
}

/// 一家都没勾时框里的淡字 `不同步`（勾着时框里只画图标，#640 之后产品负责人真机：写名字五家就截断）
export const syncNone = () => t("skills.folderSync.none");

/// 悬停框的完整说法：`自动同步到 Claude Code、Codex`；一家都没勾时框里的字已经说了，不出提示框
export function syncBoxTip(agents: readonly SyncAgent[]): string | undefined {
  const to = syncAgentsText(agents);
  return to === null ? undefined : t("skills.folderSync.boxTip", { agents: to });
}

/// 目标框的读屏名带生效范围与勾着的名字（框里只有图标）：`CardBox 自动同步到 Claude Code、Codex`
export function syncTargetsLabel(place: string, agents: readonly SyncAgent[]): string {
  const to = syncAgentsText(agents);
  return to === null
    ? t("skills.folderSync.targetsLabelNone", { place })
    : t("skills.folderSync.targetsLabel", { place, agents: to });
}

/// 框里与菜单里那一家画哪枚图标：同 Skills 列头（目标的 `scope.harnessId`，`known` 里按目标 id 查）；
/// 查不到时从目标 id 取（用户级的 id 就是 agent id，项目里的是 `project:<路径>::<agent>`）
export function syncIconId(id: string, known: ReadonlyMap<string, string>): string {
  const at = id.lastIndexOf("::");
  return known.get(id) ?? (at < 0 ? id : id.slice(at + 2));
}

/// 菜单的标题
export const syncMenuTitle = (noun: SourcesNoun) =>
  noun === "MCP" ? t("sources.mcpSync.menuTitle") : t("skills.folderSync.menuTitle");

/// 菜单里一项的副行：项目里的 Claude Code 写入本地配置（#646）
export const syncItemSub = (agent: SyncAgent) =>
  agent.local ? t("sources.mcpSync.localSub") : undefined;

/// 菜单里一家都没得选（项目里还没有哪家 agent 的 skill 文件夹 / MCP 配置文件）：目标框停用、开关停用，都说这一句
export function syncNoChoice(noun: SourcesNoun, agents: readonly SyncAgent[]): string | undefined {
  if (agents.length > 0) return undefined;
  return noun === "MCP" ? t("sources.mcpSync.noAgentHere") : t("skills.folderSync.noAgentHere");
}

/// 一行真正往哪几家写：勾着的，去掉来源自己那家（MCP，#646：Claude Code 两处它都读，互相复制没有意义）
const othersOf = (agents: readonly SyncAgent[], self: string | undefined) =>
  agents.filter((a) => a.id !== self);

/// 开关打不开的原因：一家都没勾时这个范围的开关全部停用（各文件夹的开 / 关照样记着，勾回来就恢复）；
/// 一家都没得选时说没得选，不让人去点一个空菜单；只勾了来源自己那家时这一行没有别家可同步（#646）
export function syncSwitchReason(
  noun: SourcesNoun,
  agents: readonly SyncAgent[],
  self?: string,
): string | undefined {
  const none = syncNoChoice(noun, agents);
  if (none) return none;
  if (syncAgentsText(agents) === null) return t("skills.folderSync.noAgents");
  const own = agents.find((a) => a.id === self && a.on);
  return own && syncAgentsText(othersOf(agents, self)) === null
    ? t("sources.mcpSync.onlySelf", { agent: own.label })
    : undefined;
}

/// 开关的提示框，点名文件夹与去向（MCP 不含来源自己那家）：开着 `{文件夹}里以后新出现的 skill，会自动链接到{agents}。` /
/// `{范围}的{配置文件}里以后新出现的服务，会自动加到{agents}。`；关着说不会自动链接 / 加
export function syncSwitchTip(
  noun: SourcesNoun,
  place: string,
  name: string,
  agents: readonly SyncAgent[],
  on: boolean,
  self?: string,
): string {
  const to = syncAgentsText(othersOf(agents, self));
  if (noun === "MCP")
    return on && to !== null
      ? t("sources.mcpSync.onTip", { place, name, agents: to })
      : t("sources.mcpSync.offTip", { place, name });
  return on && to !== null
    ? t("skills.folderSync.onTip", { name, agents: to })
    : t("skills.folderSync.offTip", { name });
}

/// 点了菜单里一项、还没重读回来时按点下去的样子画
export function pickAgent(agents: readonly SyncAgent[], id: string, on: boolean): SyncAgent[] {
  return agents.map((a) => (a.id === id ? { ...a, on } : a));
}

/// 改不成：`⊘ 自动同步加上 Cursor 失败 · 原因`
export function pickFailedToast(label: string, on: boolean, reason: string): ToastText {
  return {
    tier: "notice",
    kind: "cannot",
    sentence: on ? "skills.folderSync.pickOnCannot" : "skills.folderSync.pickOffCannot",
    names: [label],
    reason,
  };
}

/// 一行开关的读屏名带上生效范围：两节里同名的 `通用仓库` 靠它分开
export const syncLabel = (place: string, name: string) =>
  t("skills.folderSync.label", { place, name });

/// `+ 文件夹` 菜单里的一项
export interface ScopeChoice {
  key: string;
  label: string;
  /// 还没订阅文件夹：行尾灰字 `还没有 skill`
  empty: boolean;
}

/// 菜单列全部范围（用户级在前，项目按侧栏的次序），还没有文件夹的也列；`counts` 里没有的（还没读回来）不算空
export function scopeChoices(
  keys: readonly string[],
  placeName: (key: string) => string,
  counts: ReadonlyMap<string, number | null>,
): ScopeChoice[] {
  return keys.map((key) => ({ key, label: placeName(key), empty: counts.get(key) === 0 }));
}

/// 菜单打开时停在哪一项：进来时表格的范围；不在这一页的范围里（`全部`、项目刚被隐藏）时第一项（用户级）
export function defaultChoice(keys: readonly string[], initial: string): number {
  const at = keys.indexOf(initial);
  return at < 0 ? 0 : at;
}

/// 加上了：`✓ 已添加 team-skills · 7 个 skill`（数在 `addedTrail`）
export function addedToast(name: string): ToastText {
  return {
    tier: "routine",
    kind: "success",
    sentence: "sources.added.done",
    names: [name],
  };
}

/// 名字后的读数（`7 个 skill`），提示条的 `trail`
export const addedTrail = (count: number) => [tn("sources.count.skill", count)];

/// 加不进来：`⊘ team-skills 添加失败 · 这个文件夹里没有 skill，只认带 SKILL.md 的子目录`
export function addFailedToast(name: string, reason: string): ToastText {
  return { tier: "notice", kind: "cannot", sentence: "sources.add.cannot", names: [name], reason };
}

/// 选的文件夹的名字（失败时还没有来源名，取路径最后一级）
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
