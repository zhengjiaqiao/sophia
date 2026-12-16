/// 位置页来源（来源片、来源行、添加来源页）的纯逻辑：行上的两行字、同名、移除的提示与确认造句、
/// 添加来源页的候选分组。不碰 api、不产 JSX。
import type {
  McpCandidateSource,
  McpRemovalItem,
  McpSourceList,
  RemovalLink,
  SubscribedSource,
} from "../types.ts";
import { listText, locale, t, tn } from "../i18n.ts";
import { originNames, originText } from "../originName.ts";
import { mcpAgentName, mcpLocationSentence } from "../mcpView.ts";

/// 位置的最小描述：页面上只用得到 key 与显示名
export interface DomainRef {
  key: string;
  /// `全局` / `CardBox`
  label: string;
}

/// 页名：一律 `存放位置`，同页面头那颗键（#503 命名 C：页名＝键名，生效范围只在胶囊里说，不随胶囊变）
export function sourcesTitle(): string {
  return t("sources.manage.skills");
}

/// 空态的一句现状：`CardBox 还没有来源`
export function noSourcesText(domain: DomainRef): string {
  return t("sources.empty", { place: domain.label });
}

/// 行名：与主视图同一个起名函数（`originNames`），按这个位置已订阅的来源成组；同名来源的区分片段同 Skills 表格截短
/// （`WeiboAP · 1776…`，#575 取代 #484 的「这一页写全」：全 id 在悬停名字的提示框里，路径带着它）——行上、移除确认与结果、
/// 读屏标签都用这一个写法。按一个生效范围成组：用户级与 CardBox 各一个的 `通用仓库` 都写 `通用仓库`，这一页靠生效范围列
/// 分开（同 Skills 表格），读屏标签另带上范围（#503）。来源带着类别（core `SourceSummary.kind`）：WeiboAP 的
/// `agent_…/.internal-plugins/skills` 不再被当成项目、整段写出（#575）
export function sourceNames(subscribed: SubscribedSource[]): Map<string, string> {
  const names = originNames(
    subscribed.map((s) => s.id),
    subscribed,
  );
  return new Map(subscribed.map((s) => [s.id, originText(names.get(s.id)!)]));
}

/// 名字列表至多写 5 个，多了写 `前 5 个 等 N 个`
export const LISTED_MAX = 5;

export function listNames(names: string[], max = LISTED_MAX): string {
  const head = listText(names.slice(0, max), "enum");
  return names.length > max ? tn("sources.list.more", names.length, { head }) : head;
}

/// 位置页页面头的 `管理来源`（按下进来源管理页）与来源项右键菜单的第一项
export const manageSources = () => t("sources.manage.skills");

/// 移除确认的标题：`在 CardBox 取消订阅 WeiboAP？`
export function removeConfirmTitle(domain: DomainRef, name: string): string {
  return t("sources.removeConfirm", { place: domain.label, name });
}

/// 移除确认的正文：哪些 agent 将无法再用哪些 skill（说结果不说软链，DESIGN「文案表达」）。
/// - 逐个 skill 的：`将从 Claude Code、Codex 中移除这 5 个 skill：excalidraw、notion…。`，
///   多于 5 个写「等 N 个」
/// - 整个 skill 文件夹就是指向它的一条软链的 agent 另起一句：`Cline 将无法使用它的所有 skill。`
/// - 一条都没有：`它的 skill 会从列表中移除，不影响任何 agent。`
/// 确认框正文是完整句，每句带句号（DESIGN「文案表达 › 句式与标点」），几句接着写：中文句号后不空格，其他语言空一格
export function removeConfirmBody(links: RemovalLink[]): string {
  const uniq = (xs: string[]) => [...new Set(xs)];
  const perSkill = links.filter((l) => l.skill !== null);
  const whole = uniq(links.filter((l) => l.skill === null).map((l) => l.agent));
  const parts: string[] = [];
  if (perSkill.length > 0) {
    const skills = uniq(perSkill.map((l) => l.skill as string));
    const agents = uniq(perSkill.map((l) => l.agent));
    parts.push(
      tn("sources.removeBody.perSkill", skills.length, {
        agents: listText(agents, "enum"),
        skills: listNames(skills),
      }),
    );
  }
  if (whole.length > 0) {
    parts.push(t("sources.removeBody.whole", { agents: listText(whole, "enum") }));
  }
  if (parts.length === 0) parts.push(t("sources.removeBody.none"));
  // 文件夹与 skill 原件都不动：一句，只在末尾出现一次
  parts.push(t("sources.removeBody.keep"));
  return parts.join(locale().startsWith("zh") ? "" : " ");
}

/// 读来源时的一句（转圈旁）
export const readingText = (noun: "skill" | "MCP") =>
  t(noun === "MCP" ? "sources.page.readingMcp" : "sources.page.readingSkill");

/// 第二行灰字：`weibo_assistant 在用`
const usedInText = (c: { usedIn: { label: string }[] }) =>
  t("sources.candidate.usedIn", {
    places: listText(
      c.usedIn.map((d) => d.label),
      "enum",
    ),
  });

// ===== MCP 来源管理页（DESIGN「来源管理页 › MCP 同一套」）：来源＝一处配置 =====

/// MCP 的这一页叫「配置文件」，同页面头那颗键（2026-09-30 起叫「自动同步」，#503 改：MCP 界面不说「同步」，R3）；
/// 生效范围在页面头下的胶囊里，页名不跟着变
export function mcpSourcesTitle(): string {
  return t("sources.manage.mcp");
}

/// 空态的一句现状：`CardBox 还没有写了 MCP 的配置文件`
export function noMcpSourcesText(domain: DomainRef): string {
  return t("sources.mcpEmpty", { place: domain.label });
}

/// 配置文件页上一处配置的名字：与表格、确认框同一套中文位置名（`Claude Code`、`Claude Code 本地配置`、`Codex`、
/// `Claude 桌面应用`，#306），不用 core 给的英文 `Claude Code · User`
export function mcpSourceName(location: { id: string; label: string; harnessId: string }): string {
  return mcpLocationSentence(location);
}

/// 移除确认的正文：会删除哪些配置（服务名 × 位置）。
/// - `将从 Claude Code 本地配置、Codex 中删除这 2 个服务：docs、search`，多于 5 个写「等 N 个」
/// - 一项都没有：`它的服务会从列表中移除，没有需要撤回的配置`
/// 与来源已经不一样了的那几份不在清单里，也不会动
export function mcpRemoveConfirmBody(
  items: McpRemovalItem[],
  locationName: (targetId: string) => string,
): string {
  if (items.length === 0) return t("sources.mcpRemoveBody.none");
  const names = [...new Set(items.map((i) => i.name))];
  const places = [...new Set(items.map((i) => locationName(i.targetId)))];
  return tn("sources.mcpRemoveBody.some", names.length, {
    places: listText(places, "enum"),
    names: listNames(names),
  });
}

/// 添加 MCP 来源页 `建议的来源` 里的一行：订阅时传位置 id
export interface McpCandidateItem {
  id: string;
  name: string;
  /// 它是哪个 agent（`不支持` 提示框里说「只有 Codex 支持」）
  agent: string;
  /// 第二行灰字：`CardBox 在用`；检测到的写它在哪
  sub: string;
  /// 行里外露 / 展开的：它的全部服务
  services: McpCandidateSource["services"];
}

/// 添加 MCP 来源页 `建议的来源` 的分组：`其他项目在用的`、`检测到的`；空的组不出现
export function mcpCandidateGroups(
  list: Pick<McpSourceList, "elsewhere" | "detected">,
): { title: string; items: McpCandidateItem[] }[] {
  const item = (c: McpCandidateSource, sub: string) => ({
    id: c.id,
    name: mcpSourceName(c),
    agent: mcpAgentName(c),
    sub,
    services: c.services,
  });
  return [
    {
      title: t("sources.group.elsewhere"),
      items: list.elsewhere.map((c) => item(c, usedInText(c))),
    },
    {
      title: t("sources.group.detected"),
      // 服务数写在行右端，第二行只写在哪
      items: list.detected.map((c) => item(c, c.place)),
    },
  ].filter((g) => g.items.length > 0);
}
