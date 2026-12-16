import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { McpEndpoint } from "./types.ts";
import { t } from "./i18n.ts";
import { localText } from "./market/installView.ts";
import { mcpAboutSentence } from "./mcpDiffTable.ts";
import { KeepChoice } from "./KeepChoice.tsx";
import { Button } from "./ui/index.ts";
import "./McpDiffPanel.css";

/// MCP 行详情（#591 每一行都能拉开，与 skill 同宽、同一套字号层级；#598 去掉来历一行）：
///
/// - 第一行（说明 14）：随包榜单快照里认得的写目录的说明，否则是从定义推出来的一句（`连接 mcp.example.com`、
///   `运行 npm 包 @playwright/mcp`）
/// - 第二行（13）只在目录认得时出：`Microsoft 发布 · 主页 ↗`。不写来历（`来自 Codex` / `… 各有一份`：矩阵上的 ●
///   已经说了）、不带 `打开 ↗`（MCP 的定义只是大配置文件里的一段，路径在右键「在访达中显示配置文件 · 拷贝路径」）
/// - 两处都有：下面一段话 + 并排两颗键，推荐只留本地配置那份（它是正在用的那份，墨键里带一个小字「推荐」）
/// - 几份不一样不提示（#598，产品负责人 11-02：每一份本来就独立，Sophia 判断不了哪份对）
/// - 提交状态不进抽屉（产品负责人 11-01）：含 API Key 的行名字后的钥匙已经说了、点钥匙改
///
/// 不碰 api：定义由调用方懒取（`api.mcpEndpoint`）后传进来

/// 读回来之前、读不出来时不写那一行，不写「读取中」「未知」——读本机文件是毫秒级，闪一下占位是噪音。
/// `reloadKey` 变了就重读一次（重扫之后：定义可能改了）；读回来之前留着旧值
function useEndpoint(
  name: string,
  locationId: string,
  load: (name: string, locationId: string) => Promise<McpEndpoint | null>,
  reloadKey: unknown,
): McpEndpoint | null {
  const [endpoint, setEndpoint] = useState<McpEndpoint | null>(null);
  const shown = useRef("");
  useEffect(() => {
    let alive = true;
    const what = `${name}\n${locationId}`;
    if (shown.current !== what) setEndpoint(null);
    shown.current = what;
    load(name, locationId).then(
      (found) => alive && setEndpoint(found),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [name, locationId, load, reloadKey]);
  return endpoint;
}

/// 抽屉的第一行是什么；快照认得时第二行 `microsoft 发布 · 主页 ↗`
export function McpAboutLines({
  name,
  locationId,
  load,
  reloadKey,
}: {
  name: string;
  /// 读哪一处的定义（这一行归属的那一处）
  locationId: string;
  load: (name: string, locationId: string) => Promise<McpEndpoint | null>;
  reloadKey?: unknown;
}) {
  const endpoint = useEndpoint(name, locationId, load, reloadKey);
  const catalog = endpoint?.about.catalog ?? null;
  const description = catalog
    ? localText(catalog.description)
    : endpoint
      ? mcpAboutSentence(endpoint.about)
      : "";
  return (
    <>
      {description ? <div className="mx-detail__desc">{description}</div> : null}
      {catalog ? (
        <div className="mx-detail__readout mcp-about__meta">
          {t("mcp.detail.publisher", { publisher: catalog.publisher })}
          {/* 外链跟在这一句后面：句后浅键（inline，#673），· 跟着键走、折行时不孤零零留在行尾 */}
          {catalog.homepage ? (
            <span className="mcp-about__leave">
              <span className="mcp-about__sep" aria-hidden="true">
                ·
              </span>
              <Button
                variant="quiet"
                inline
                title={catalog.homepage}
                onClick={() => void openUrl(catalog.homepage ?? "").catch(() => {})}
              >
                {t("mcp.detail.homepage")}
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/// 两处都有（不是 git 仓库的项目，本地配置与 .mcp.json 各一份）：一段话说在哪、为什么推荐只留本地配置那份，
/// 下面并排两颗键——推荐的那颗在前、是墨键，键里带一个小字「推荐」；另一颗默认键。按下删除另一份、不确认
export function McpBothSection({
  same,
  onKeepSelf,
  onKeepTeam,
}: {
  /// 两份的定义一样（不一样时句子说「内容不一样」）
  same: boolean;
  onKeepSelf: () => void;
  onKeepTeam: () => void;
}) {
  return (
    <KeepChoice
      para={t(same ? "mcp.both.para" : "mcp.both.paraDiffer")}
      keys={[
        { id: "self", label: t("mcp.claude.keepSelf"), recommended: true },
        { id: "team", label: t("mcp.claude.keepTeam") },
      ]}
      onPress={(id) => (id === "self" ? onKeepSelf() : onKeepTeam())}
    />
  );
}
