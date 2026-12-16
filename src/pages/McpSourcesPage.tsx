import { t } from "../i18n.ts";
import { usePageCommand, useMenuFlag } from "../shell/menuBus.ts";
import { Empty, PushedPage, useBusyShown, usePushedPage } from "../ui/index.ts";
import type { SourcesModel } from "./sourcesModel.ts";
import { mcpSourcesTitle, readingText } from "./sourcesView.ts";
import { SourcesSection, useSectionReports } from "./ScopedSources.tsx";

/// 配置文件页（MCP，DESIGN「位置页 › 配置文件页」，#646 产品负责人看画板定；取代原来与存放位置页共用的 `SourcesPage` 排法）：
///
/// ```
/// ←  配置文件
/// CardBox                               自动同步到 [✳ ⎔ ˅]
/// ───────────────────────────────────────────────────────────── 结构线
/// Claude Code 本地配置  6 个服务                         [开关]
/// Codex  7 个服务  [打开 ↗]                              [开关]   ← 悬停这一行
/// ```
///
/// 骨架同存放位置页（分节、节头、行都是 `ScopedSources.tsx`），不同的三处在数据里（`mcpSourcesModel` 与 core `mcp::sync`）：
/// - 开关默认关：MCP 自动同步是往别家的配置文件里写（项目里的可能进 git，有的 agent 写完还要点「信任」），打开不确认
/// - 节头勾的是 agent，写进哪一处由 core 定：项目里的 Claude Code 写本地配置（不进 git），菜单里那一项带副行说清
/// - 同步时跳过来源自己那家：这一节只勾了它自己时，那一行开关停用
///
/// 没有 `+`：MCP 不再添加来源（spec 2026-09-30-mcp-config-scope R5）；以前订阅的别处配置照旧成行、能移除
export interface McpSourcesPageProps {
  /// 用户级与各项目的域 key，按侧栏的次序
  keys: readonly string[];
  placeName: (key: string) => string;
  modelOf: (key: string) => SourcesModel;
  /// 位置页每次重扫都给一个新值：各范围重读
  version: unknown;
  /// 改了开关、勾选、移除之后：位置页重扫
  onChange: () => Promise<void>;
  onClose(): void;
  returnFocus?: () => HTMLElement | null;
}

export function McpSourcesPage({
  keys,
  placeName,
  modelOf,
  version,
  onChange,
  onClose,
  returnFocus,
}: McpSourcesPageProps) {
  const page = usePushedPage(onClose);
  usePageCommand("back", page.leave);
  useMenuFlag("back", !page.leaving);
  const { confirming, report, loading, total } = useSectionReports(keys);
  const loadingShown = useBusyShown(loading && total === 0);
  return (
    <PushedPage
      {...page}
      title={mcpSourcesTitle()}
      host={() => document.querySelector(".face")}
      covers={() => document.querySelector(".face__scroll")}
      returnFocus={returnFocus}
      // 各节的「自动同步到」菜单与移除确认开着时 Esc 先归它们
      escape={confirming.size === 0}
    >
      <div className="scopesrc">
        {keys.map((key) => (
          <SourcesSection
            key={key}
            domainKey={key}
            place={placeName(key)}
            model={modelOf(key)}
            version={version}
            onChange={onChange}
            onReport={report}
          />
        ))}
        {total > 0 ? null : loading ? (
          loadingShown ? (
            <Empty busy description={readingText("MCP")} />
          ) : null
        ) : (
          <Empty description={t("sources.page.emptyAllMcp")} art="emptyFolder" />
        )}
      </div>
    </PushedPage>
  );
}
