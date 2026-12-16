/// 位置页来源的两种数据源（skill / MCP）：存放位置页（`SkillSourcesPage.tsx`）与配置文件页（`McpSourcesPage.tsx`），
/// 两页同一套分节（`ScopedSources.tsx`）。这里把两边的命令与造句换成同一种行、开关、勾选与移除，页面只认这一种形状。不产 JSX。
import { api } from "../api.ts";
import { t, tn } from "../i18n.ts";
import { mcpAgentName } from "../mcpView.ts";
import { mcpCopyName } from "../mcpDiffTable.ts";
import type { McpLocation, McpReport, SyncAgent, SyncReport, Target } from "../types";
import type { ToastProps } from "../ui";
import type { ToastTier } from "../toastText";
import {
  mcpRemoveConfirmBody,
  mcpSourceName,
  noMcpSourcesText,
  noSourcesText,
  removeConfirmBody,
  sourceNames,
  type DomainRef,
} from "./sourcesView.ts";

/// 提示条的内容；到点消失与关闭由页面补上。`tier` 是页面自己的（notice 档才给 ×），Toast 只看 kind
export type ToastText = Pick<ToastProps, "kind" | "sentence" | "names" | "reason" | "tally"> & {
  tier: ToastTier;
};

/// 列表里的一行
export interface SourceRow {
  /// 行键，也是移除时交给 core 的来源 id
  id: string;
  /// 行上、确认框、提示条、读屏标签同一个名字（同名的带截短的区分片段 `WeiboAP · 1776…`，#575）
  name: string;
  /// 完整路径，给 `打开 ↗` 的提示框（#575 起行上不写路径）
  path: string;
  /// 这个位置自己的：不能移除（行上不出 `移除`，#575）
  own: boolean;
  /// 文件夹暂时读不到（所在的磁盘没接上，#583）：名字后挂的弱标识与它的提示框；数那一格空着
  absent?: { text: string; tip: string };
  /// 里面的 skill / 服务名（行上只写个数）
  items: { name: string }[];
  /// 自动同步开着没有：存放位置页没被用户在这里关掉就算开着（#638）；配置文件页默认关，开了才算（#646）
  autoSync: boolean;
  /// 配置文件页（#646）：同步时要跳过的那家（来源自己那家，只在来源与这个范围同处或是用户级时给；别的项目订阅来的不给）。
  /// 开关的提示框与「只勾了自家」的停用原因据此说
  agent?: string;
  /// 开关打不开的原因（来源自己的问题）；undefined＝能开
  switchReason?: string;
}

export interface SourcesData {
  rows: SourceRow[];
  /// 节头「自动同步到」菜单里这个范围能选的 agent 与勾没勾（存放位置页 #640、配置文件页 #646）
  agents: SyncAgent[];
}

export interface SourcesModel {
  emptyText: string;
  /// 来源的种类 skill / MCP：数量、开关与「自动同步到」的说法各按种类取整句
  noun: "skill" | "MCP";
  load: () => Promise<SourcesData>;
  /// 「自动同步到」框里与菜单里那一家画哪枚图标：同 Skills 列头，按目标 id 查（MCP 的 id 就是 agent，查不到时取 id）
  syncIcons: ReadonlyMap<string, string>;
  /// 一行的自动同步开关
  setAutoSync: (row: SourceRow, on: boolean) => Promise<void>;
  /// 节头「自动同步到」菜单里勾上 / 取消一家，改的是整个范围
  setSyncAgent: (agentId: string, on: boolean) => Promise<void>;
  /// 移除前的清单：确认框正文，以及确认后要执行的那一步（返回提示条内容，不含名字）
  planRemove: (row: SourceRow) => Promise<{ body: string; commit: () => Promise<ToastText> }>;
}

/// 做完一批：全部成了是例行一行；有没成的说几个没成、第一个的原因。
/// `reasonKey`：skill 是 `有 N 处入口清除失败 · …`，MCP 是 `有 N 项移除失败 · …`
function removalToast(
  total: number,
  failed: string[],
  reasonKey: "sources.removal.failedLinks" | "sources.removal.failedItems",
): ToastText {
  if (failed.length === 0) {
    return { tier: "routine", kind: "success", sentence: "sources.removal.done" };
  }
  return {
    tier: "notice",
    kind: "partial",
    sentence: "sources.removal.partial",
    tally: { done: total - failed.length, failed: failed.length },
    // 分不出原因（core 给空串）只写主句；MCP 那条的原因来自写入报告，不会为空
    reason:
      reasonKey === "sources.removal.failedLinks" && !failed[0]
        ? tn("sources.removal.failedLinksPlain", failed.length)
        : tn(reasonKey, failed.length, { first: failed[0] }),
  };
}

/// skill：来源是一个放着 skill 的文件夹，「自动同步到」勾的是这个位置的 agent 列
export function skillSourcesModel(domain: DomainRef, targets: Target[]): SourcesModel {
  return {
    emptyText: noSourcesText(domain),
    noun: "skill",
    load: async () => {
      const list = await api.listSources(domain.key);
      const names = sourceNames(list.subscribed);
      return {
        rows: list.subscribed.map((s) => ({
          id: s.id,
          name: names.get(s.id) ?? s.label,
          path: s.path,
          own: s.own,
          items: s.skills.map((name) => ({ name })),
          absent: s.absentVolume
            ? {
                text: t("sources.skill.volumeAbsent", { volume: s.absentVolume }),
                tip: t("sources.skill.volumeAbsentTip", { volume: s.absentVolume }),
              }
            : undefined,
          autoSync: s.autoLink,
          switchReason: s.absentVolume
            ? t("sources.skill.volumeAbsent", { volume: s.absentVolume })
            : s.canAutoLink
              ? undefined
              : t("sources.skill.switchNoAuto"),
        })),
        agents: list.agents,
      };
    },
    // 图标与角标同 Skills 列头（目标的 `scope.harnessId`）
    syncIcons: new Map(targets.map((tg) => [tg.id, tg.scope.harnessId])),
    setAutoSync: (row, on) => api.setSourceAutoSync(domain.key, row.id, on),
    setSyncAgent: (id, on) => api.setScopeSyncAgent(domain.key, id, on),
    planRemove: async (row) => {
      const removal = await api.planRemoveSource(domain.key, row.id);
      return {
        body: removeConfirmBody(removal.links),
        commit: async () => {
          const report: SyncReport = await api.removeSource(domain.key, row.id);
          const failed = report.entries.flatMap((e) =>
            e.outcome.status === "failed" ? [e.outcome.reason] : [],
          );
          return removalToast(report.entries.length, failed, "sources.removal.failedLinks");
        },
      };
    },
  };
}

/// MCP（#646）：来源是一处配置文件，「自动同步到」勾的是 agent（写进哪一处由 core 定，项目里的 Claude Code 写本地配置），
/// 同步时跳过来源自己那家。订阅的别处配置（以前的「来源」）名字前带它的生效范围，与这个范围自己的同名配置分开
export function mcpSourcesModel(domain: DomainRef, locations: McpLocation[]): SourcesModel {
  const nameOf = (id: string) => {
    const l = locations.find((x) => x.id === id);
    return l ? mcpSourceName(l) : id;
  };
  return {
    emptyText: noMcpSourcesText(domain),
    noun: "MCP",
    load: async () => {
      const list = await api.listMcpSources(domain.key);
      return {
        rows: list.subscribed.map((s) => ({
          id: s.id,
          name: s.domain === domain.key ? mcpSourceName(s) : mcpCopyName(s.place, s),
          path: s.path,
          own: s.own,
          items: s.services.map((x) => ({ name: x.name })),
          autoSync: s.autoSync,
          // 跳过来源自家只在来源与这个范围同处、或来源是用户级时（同 core `mcp::sync::own_agent`）：
          // 别的项目订阅来的配置，这个项目里的同一家并不读它
          agent: s.domain === domain.key || s.domain === "global" ? s.harnessId : undefined,
          switchReason: s.unreadable ? t("sources.mcp.unreadable") : undefined,
        })),
        agents: list.agents.map((a): SyncAgent => ({
          ...a,
          label: mcpAgentName({ label: a.label, harnessId: a.id }),
        })),
      };
    },
    // MCP 菜单里的 id 就是 agent（harness id），图标直接用它
    syncIcons: new Map(),
    setAutoSync: (row, on) => api.setMcpSourceSync(domain.key, row.id, on),
    setSyncAgent: (id, on) => api.setMcpScopeSyncAgent(domain.key, id, on),
    planRemove: async (row) => {
      const removal = await api.planRemoveMcpSource(domain.key, row.id);
      return {
        body: mcpRemoveConfirmBody(removal.items, nameOf),
        commit: async () => {
          const report: McpReport = await api.removeMcpSource(domain.key, row.id, removal.items);
          const failed = report.entries.flatMap((e) =>
            e.outcome === "removed"
              ? []
              : [
                  t("sources.mcp.removeFailedItem", {
                    name: e.name,
                    place: nameOf(e.targetId),
                    message: e.message,
                  }),
                ],
          );
          return removalToast(report.entries.length, failed, "sources.removal.failedItems");
        },
      };
    },
  };
}
