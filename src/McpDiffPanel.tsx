import { useEffect, useRef, useState } from "react";
import type { McpEndpoint, McpFrom, McpRow } from "./types.ts";
import { t, tRich } from "./i18n.ts";
import { localText } from "./market/installView.ts";
import { OwnerAvatar } from "./market/OwnerAvatar.tsx";
import { fromOwner } from "./skillFromView.ts";
import { mcpAboutSentence } from "./mcpDiffTable.ts";
import { KeepChoice } from "./KeepChoice.tsx";
import { SentenceKey } from "./ui/index.ts";
import "./McpDiffPanel.css";

/// MCP 行详情（#591 每一行都能拉开，与 skill 同宽、同一套字号层级；#598 去掉来历一行）：
///
/// - 第一行（说明 14）：随包榜单快照里认得的写目录的说明，否则是从定义推出来的一句（`连接 mcp.example.com`、
///   `运行 npm 包 @playwright/mcp`）
/// - 第二行（13）只在认得从哪来时出：`来自 [头像] microsoft ›`（#712，取代 #598 的 `microsoft 发布 · 主页 ↗`）。不写来历（`来自 Codex` / `… 各有一份`：矩阵上的 ●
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

/// 抽屉的第一行是什么；认得从哪来时第二行 `来自 [头像] owner ›`（#712，同 skill 抽屉的 `来自 owner/repo ›`）：整句键，
/// 推入发现里这个服务的介绍页（那一页有 `查看说明 ↗`，这里不再另放 `主页 ↗`），返回回到这一行、抽屉仍开着。
/// 认不出的不出这一行（不写「未知」）；介绍页那一条取回来之前、没给 `onFrom` 时只写字
export function McpAboutLines({
  name,
  locationId,
  load,
  reloadKey,
  from,
  loadRow,
  onFrom,
}: {
  name: string;
  /// 读哪一处的定义（这一行归属的那一处）
  locationId: string;
  load: (name: string, locationId: string) => Promise<McpEndpoint | null>;
  reloadKey?: unknown;
  /// 从哪来（扫描结果的 `McpEntry.from`）
  from?: McpFrom | null;
  /// 取介绍页要的那一条（`api.marketMcpRow`）：拉开抽屉时先取好，点下去当场推入（入口从这一次点击记下）
  loadRow?: (id: string) => Promise<McpRow | null>;
  onFrom?: (item: McpRow) => void;
}) {
  const endpoint = useEndpoint(name, locationId, load, reloadKey);
  const row = useCatalogRow(onFrom ? (from?.id ?? null) : null, loadRow, reloadKey);
  const catalog = endpoint?.about.catalog ?? null;
  const description = catalog
    ? localText(catalog.description)
    : endpoint
      ? mcpAboutSentence(endpoint.about)
      : "";
  return (
    <>
      {description ? <div className="mx-detail__desc">{description}</div> : null}
      {from ? (
        <div className="mx-detail__readout mcp-about__meta">
          <FromLine from={from} onOpen={row && onFrom ? () => onFrom(row) : undefined} />
        </div>
      ) : null}
    </>
  );
}

/// 介绍页那一条：`id` 变了先清掉旧的；`reloadKey` 变了重取（重扫之后：`✓ 已安装` 跟着变）。取不到为 null
function useCatalogRow(
  id: string | null,
  load: ((id: string) => Promise<McpRow | null>) | undefined,
  reloadKey: unknown,
): McpRow | null {
  const [row, setRow] = useState<McpRow | null>(null);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (shown.current !== id) setRow(null);
    shown.current = id;
    if (id === null || load === undefined) return;
    let alive = true;
    load(id).then(
      (found) => alive && setRow(found),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [id, load, reloadKey]);
  return row;
}

/// `来自 [头像] owner`：GitHub 账号前放头像（同 skill 的 `FromText`，头像与名字不拆行）；发布方（没有仓库的）只写名字
function FromLine({ from, onOpen }: { from: McpFrom; onOpen?: () => void }) {
  const owner = fromOwner(from);
  const text =
    owner === null
      ? t("skills.detail.from", { repo: from.label })
      : tRich("skills.detail.from", {
          repo: (
            <span className="mx-detail__from">
              <span className="mx-detail__from-avatar">
                <OwnerAvatar owner={owner} />
              </span>
              {from.label}
            </span>
          ),
        });
  if (onOpen === undefined) return <span>{text}</span>;
  return (
    <SentenceKey
      inline
      ariaLabel={t("mcp.detail.fromName", { publisher: from.label })}
      onClick={onOpen}
    >
      {/* 整句包一层：整句键是 flex 容器，头像插进句子后 `来自 ` 会自成一项、句尾空格被吃掉（CODING_STANDARDS） */}
      <span>{text}</span>
    </SentenceKey>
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
