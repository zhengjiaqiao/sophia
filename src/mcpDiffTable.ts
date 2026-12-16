import { t } from "./i18n.ts";
import { mcpAgentName, mcpLocationSentence } from "./mcpView.ts";
import type { McpAbout, McpLocation } from "./types.ts";

/// MCP 的几处怎么叫、抽屉第一行怎么说。纯数据，不碰 api、不画东西
/// （#598 起几份不一样不再在抽屉里提示，原来的差异表与「都改成 X 的」那一段已删）

/// 表里与确认框里的一份叫什么：`用户级 · Claude Code`、`sophia · Claude Code`、`sophia · Claude Code 本地配置`。
/// 项目里 Claude Code 的本地配置与 .mcp.json 是同一列（#495），句子里要分开说
export function mcpCopyName(
  place: string,
  location: Pick<McpLocation, "id" | "label" | "harnessId" | "domain">,
): string {
  const agent =
    location.domain === "global" ? mcpAgentName(location) : mcpLocationSentence(location);
  return `${place} · ${agent}`;
}

/// 表格「配置文件」列里的值（spec #239 第 41 条，画板第 8 屏）：与确认框、挑选浮层同一套名字，只是用户级不写
/// `用户级 ·`——`Claude Code`、`CardBox · Claude Code`、`CardBox · Claude Code 本地配置`。完整路径在悬停、抽屉与右键菜单里
export function mcpOriginName(
  place: string,
  location: Pick<McpLocation, "id" | "label" | "harnessId" | "domain">,
): string {
  return location.domain === "global" ? mcpAgentName(location) : mcpCopyName(place, location);
}

/// 抽屉第一行：这个服务是什么。随包榜单快照里认得的由调用方用目录的说明，这里是从定义推出来的一句
export function mcpAboutSentence(about: McpAbout): string {
  switch (about.kind) {
    case "host":
      return t("mcp.about.host", { host: about.subject });
    case "npm":
      return t("mcp.about.npm", { name: about.subject });
    case "pypi":
      return t("mcp.about.pypi", { name: about.subject });
    case "app":
      return t("mcp.about.app", { app: about.subject });
    default:
      return t("mcp.about.program", { name: about.subject });
  }
}
