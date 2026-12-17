/// `发现` 一面的列表（spec 2026-09-27-skill-mcp-market R5 R7 R16、2026-10-08-ui-polish R22、R39–R46；
/// DESIGN「发现与安装 › `发现` 的页面头与列表」）。页面头（搜索框、`从链接安装` / `从配置安装`）归 `DiscoverFrame`
/// （LocationFrame.tsx），这里拿到搜索词、画列表：
/// - skill 没有搜索词：首屏是货架——`近一周热门`、`总榜` 两组（没有近一周数据时只出总榜），组名右端整句键 `全部 ›`
///   （推入完整榜单 `BoardPage`）；每组 6 张线框卡（`RepoCard`，一个仓库一张），两列。点卡推入合集介绍页
///   （只有 1 个 skill 的直接推入它的介绍页）；卡右端 `安装`（单个的装那一个，多个的一次装全部）或 `✓ 已安装`
///   （全装了才是，#725）
/// - skill 有搜索词：表头 `搜索结果 N`，一行一个 skill（`RankRow`，没有名次）：来历 `官方 · owner/repo`，
///   右列装过的人，可直接装；点行推入介绍页
/// - MCP（#695）：同 skill——首屏 `近一周热门`、`总榜` 两组（按 GitHub star；没有近一周数据时只出总榜），
///   卡来历 = 头像 + 发布方 + star（+ `要填 API Key` / `需要登录`）；搜索一节 `搜索结果 N`，读数是累计 star
/// - 装过的：`安装` 换成状态 `✓ 已安装`（平贴、按不下，发现里不装第二份）
/// - 推入的页（介绍页、完整榜单、合集介绍页、安装页）都交给 `DiscoverFlow` 叠在推入层栈上（`onPush`）
/// - 输入停 300ms 才查；空词回到货架。连不上时列表上方灰面板说一句（`fallbackText`），
///   货架没取到时面板右端 `再试一次`
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, MARKET_BOARD_UPDATED } from "../api";
import { t } from "../i18n";
import type { BoardCard, McpBoardList, McpRow, McpSearchList, SkillList, SkillRow } from "../types";
import {
  AgentIcon,
  BusySlot,
  Button,
  Note,
  NoticePanel,
  SectionLabel,
  SentenceKey,
  Tag,
} from "../ui";
import {
  fallbackText,
  formatInstalls,
  heatUnit,
  installsText,
  isInstalled,
  mcpKey,
  mcpNeeds,
  mcpRowLabel,
  repoDesc,
  repoMeta,
  repoOwner,
  rowLabel,
  searchHeader,
  searchMeta,
  shownError,
  shelfTitle,
  skillKey,
  skillQuery,
  sortSkills,
  starFigure,
  starText,
  topOneTip,
  viewAllLabel,
  viewAllName,
} from "./discoverView";
import {
  cardInstalled,
  cardInstallLayer,
  cardLayer,
  skillTargetOf,
  type DiscoverLayer,
} from "./discoverNav";
import { InstalledMark } from "./InstalledMark";
import { localText } from "./installView";
import { OwnerAvatar } from "./OwnerAvatar";
import {
  createSkillLoader,
  POPULAR_CHECK_MS,
  type LoadErrors,
  type SkillLoadState,
} from "./popularRefresh";
import { RankRow } from "./RankRow";
import { RepoCard } from "./RepoCard";
import "./DiscoverPane.css";
import { copyDetails } from "../diagnostics.ts";

/// 输入停多久才查（R5）
export const SEARCH_DELAY_MS = 300;

/// 两种列表共有的
interface DiscoverShared {
  /// 页面头搜索框里此刻的词
  query: string;
  /// 变了就重取一次（装上、撤销之后：`✓ 已安装` 跟着变）；列表照旧显示，不闪忙碌
  reloadKey?: number;
  /// 推入一页（介绍页、完整榜单、合集介绍页、安装页）：叠在推入层栈上
  onPush?: (layer: DiscoverLayer) => void;
}

export type DiscoverPaneProps = DiscoverShared & { domain: "skills" | "mcp" };

export function DiscoverPane(props: DiscoverPaneProps) {
  return props.domain === "skills" ? <SkillDiscover {...props} /> : <McpDiscover {...props} />;
}

/// 一种列表从哪读：首屏（榜单）与搜索两个命令、读不到时的两句，后台补完摘要后要不要重读（只有 skill 有）。
/// 放模块级常量，effect 不因它重跑
interface ListSource<D> {
  popular: (refresh?: boolean, force?: boolean) => Promise<D>;
  search: (query: string) => Promise<D>;
  errors?: () => LoadErrors;
  boardEvent: boolean;
}

const SKILL_SOURCE: ListSource<SkillList> = {
  popular: (refresh = false, force = false) => api.marketPopular({ refresh, force }),
  search: api.marketSearchSkills,
  boardEvent: true,
};

/// MCP（#695）：首屏两组同 skill，搜索是一节（榜单快照 + 官方索引在本机查）。搜索结果没有 `popular`，形状对得上
const MCP_SOURCE: ListSource<McpBoardList | McpSearchList> = {
  popular: (refresh = false, force = false) => api.marketMcpBoard({ refresh, force }),
  search: api.marketSearchMcp,
  errors: () => ({
    list: t("market.error.mcpList"),
    update: t("market.error.mcpBoardUpdate"),
  }),
  boardEvent: false,
};

/// 货架 / 榜单先读本地缓存再更新；搜索与页面离开都会使晚到结果失效。
/// 后台补完仓库摘要（`MARKET_BOARD_UPDATED`，只有 skill）后再读一次缓存（不联网）。
/// 完整榜单页也用它：`seed` 是推入那一刻首屏的数据（先画它，不闪忙碌），`periodic: false` 不另起定时检查（首屏已在查）
function useDiscoverList<D extends object>(
  source: ListSource<D>,
  query: string,
  reloadKey: number,
  opts: { seed?: D | null; periodic?: boolean } = {},
) {
  const [state, setState] = useState<SkillLoadState<D>>(() => ({
    query,
    data: opts.seed ?? null,
    error: null,
    loading: !opts.seed,
    refreshing: false,
  }));
  const loader = useRef<ReturnType<typeof createSkillLoader<D>> | null>(null);
  const liveState = useRef(state);
  liveState.current = state;
  const periodic = opts.periodic ?? true;
  // 后台补完仓库摘要：只有货架 / 榜单要重读
  const [boardTick, setBoardTick] = useState(0);
  useEffect(() => {
    if (query !== "" || !source.boardEvent) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen(MARKET_BOARD_UPDATED, () => setBoardTick((n) => n + 1))
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [query, source]);
  useEffect(() => {
    // 每轮 effect 有独立生命周期，兼容 StrictMode 的挂载检查。
    const current = createSkillLoader<D>(
      source.popular,
      source.search,
      setState,
      liveState.current,
      source.errors,
    );
    loader.current = current;
    const timer = query === "" ? null : setTimeout(() => current.load(query), SEARCH_DELAY_MS);
    if (query === "") current.load("");
    const interval =
      query === "" && periodic ? setInterval(() => current.refresh(), POPULAR_CHECK_MS) : null;
    return () => {
      if (timer !== null) clearTimeout(timer);
      if (interval !== null) clearInterval(interval);
      current.dispose();
      if (loader.current === current) loader.current = null;
    };
  }, [source, query, reloadKey, boardTick, periodic]);
  return {
    ...state,
    refresh: () => loader.current?.refresh(true),
    reload: () => loader.current?.load(state.query, true),
  };
}

export function useSkillList(
  query: string,
  reloadKey: number,
  opts: { seed?: SkillList | null; periodic?: boolean } = {},
) {
  return useDiscoverList(SKILL_SOURCE, query, reloadKey, opts);
}

/// MCP 的首屏 / 搜索（#695）。`data` 在首屏时是 `McpBoardList`，搜索时是 `McpSearchList`（看 `query`）
export function useMcpList(
  query: string,
  reloadKey: number,
  opts: { seed?: McpBoardList | null; periodic?: boolean } = {},
) {
  return useDiscoverList<McpBoardList | McpSearchList>(MCP_SOURCE, query, reloadKey, opts);
}

/// 搜索结果的表头（skill 与 MCP 一样）：区块小标 `搜索结果` + 计数，下 7 一条结构线托住下面的列表
function ResultsHead({ count }: { count: number }) {
  return (
    <SectionLabel rule>
      {t("market.header.results")} <span className="dsc-results__count">{count}</span>
    </SectionLabel>
  );
}

/// `再试一次` 成功后灰面板收起、键没了：焦点落到列表里的第一张卡（榜单是第一项）的开关键上，不掉到 body（#440）
const firstResultKey = () =>
  document.querySelector<HTMLElement>(
    '.dsc [role="listitem"] button, .dsc-board [role="listitem"] button, .dsc-board__list button',
  );

/// 列表上方：灰面板（连不上 / 读不懂 / 限流……）或整个取不到时的一句。有技术原文时主键之前一颗 `详情`
/// （点开是浮层，spec 2026-10-04-local-diagnostics R13）
export function ListNotice({
  fallback,
  detail,
  error,
  retry,
}: {
  fallback: string | null;
  /// 降级的技术原文（后端已去隐私）
  detail?: string | null;
  /// 一条或几条：只露排在前面的那一句
  error: string | ReadonlyArray<string | null> | null;
  /// 热门榜单没取到时灰面板上的 `再试一次`（默认键紧凑 24），按下原位 `正在刷新`
  retry?: { onClick: () => void; busy: boolean };
}) {
  // 每页顶部的提示一次只露一条：几路都出错时说排在前面的那一句，一颗 `再试一次` 重读出错的那几路
  const shownMessage = shownError(Array.isArray(error) ? error : [error]);
  const action = (message: string, technical?: string | null) => (
    <NoticePanel
      scope="section"
      oneLine
      message={message}
      technical={technical ?? undefined}
      onCopy={(text) => copyDetails(text)}
      action={retry ? { label: t("market.action.retry"), onClick: retry.onClick } : undefined}
      busy={retry?.busy ? t("market.busy.refreshing") : undefined}
      fallbackFocus={firstResultKey}
    />
  );
  return (
    <>
      {fallback ? <div className="dsc-notice">{action(fallback, detail)}</div> : null}
      {shownMessage ? <div className="dsc-notice">{action(shownMessage)}</div> : null}
    </>
  );
}

// ── skill ──

/// 卡 / 榜单行右端：仓库里的全装了是状态 `✓ 已安装`，否则 `安装`（R40、R42；#725 取代 #651 按推荐清单算）。
/// 按下推入哪一页由 `cardInstallLayer` 定（推荐的都装了、还有剩下的进合集介绍页）
export function CardAction({ card, onInstall }: { card: BoardCard; onInstall?: () => void }) {
  if (cardInstalled(card)) return <InstalledMark />;
  return (
    <Button size="compact" onClick={onInstall}>
      {t("market.action.install")}
    </Button>
  );
}

/// 卡与榜单行共用的读数：来历（`官方 · N 个 skill`，装了一部分时 `已安装 k / N`）、热度、说明；名字退到 `ink-mute` 按全装了算（#725）
export function cardView(card: BoardCard, week: boolean) {
  const meta = repoMeta(card, { state: card.installState, installed: card.installedCount }, week);
  return {
    owner: repoOwner(card.repo),
    installed: cardInstalled(card),
    desc: repoDesc(card),
    lead: meta.lead,
    heat: meta.heat,
    heatTip: meta.multi ? topOneTip() : undefined,
    /// 整卡键 / 整行键的读屏名：名字 + 来历
    label: rowLabel(card.repo, meta.text),
  };
}

/// 首屏一组：组名（节标题）+ 右端整句键 `全部 ›`（灰字加箭头，不是键面；#658）；6 张卡，两列
function Shelf({
  week,
  cards,
  onViewAll,
  onPush,
}: {
  week: boolean;
  cards: ReadonlyArray<BoardCard>;
  onViewAll: () => void;
  onPush?: (layer: DiscoverLayer) => void;
}) {
  const title = shelfTitle(week);
  return (
    <section className="dsc-shelf" aria-label={title}>
      <div className="dsc-shelf__head">
        <h3 className="dsc-shelf__name">{title}</h3>
        <SentenceKey ariaLabel={viewAllName(week)} onClick={onViewAll}>
          {viewAllLabel()}
        </SentenceKey>
      </div>
      <div className="dsc-cards" role="list" aria-label={title}>
        {cards.map((card) => {
          const view = cardView(card, week);
          return (
            <RepoCard
              key={card.repo}
              name={card.repo}
              installed={view.installed}
              action={
                <CardAction
                  card={card}
                  onInstall={onPush ? () => onPush(cardInstallLayer(card)) : undefined}
                />
              }
              desc={view.desc}
              avatar={<OwnerAvatar owner={view.owner} />}
              lead={view.lead}
              heat={view.heat}
              heatTip={view.heatTip}
              label={view.label}
              onOpen={() => onPush?.(cardLayer(card))}
            />
          );
        })}
      </div>
    </section>
  );
}

/// 搜索结果：一行一个 skill（不合成仓库，R45），没有名次；来历 `官方 · owner/repo`，右列装过的人
function SearchResults({
  rows,
  query,
  onPush,
}: {
  rows: ReadonlyArray<SkillRow>;
  query: string;
  onPush?: (layer: DiscoverLayer) => void;
}) {
  const header = searchHeader(rows.length);
  return (
    <div className="dsc-results">
      <ResultsHead count={header.count} />
      {rows.length === 0 ? (
        <div className="dsc-empty">
          <Note>{t("market.discover.noSkill", { query })}</Note>
        </div>
      ) : (
        <div role="list" aria-label={`${header.label} ${header.count}`}>
          {rows.map((row) => (
            <RankRow
              key={skillKey(row)}
              name={row.name}
              installed={isInstalled(row)}
              label={rowLabel(
                row.name,
                [searchMeta(row.repo, row.official), installsText(row.installs)].join(" · "),
              )}
              avatar={<OwnerAvatar owner={repoOwner(row.repo)} />}
              meta={searchMeta(row.repo, row.official)}
              figure={{ value: formatInstalls(row.installs), unit: heatUnit(false) }}
              action={
                isInstalled(row) ? (
                  <InstalledMark />
                ) : (
                  <Button
                    size="compact"
                    onClick={() => onPush?.({ kind: "skill", target: skillTargetOf(row) })}
                  >
                    {t("market.action.install")}
                  </Button>
                )
              }
              onOpen={() => onPush?.({ kind: "intro", item: row })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SkillDiscover({ query, onPush, reloadKey = 0 }: DiscoverShared) {
  // 不到 2 个字 skills.sh 不搜：当没输入，画货架
  const q = skillQuery(query);
  const list = useSkillList(q, reloadKey);
  const fallback = list.data?.fallback ? fallbackText(list.data.fallback) : null;
  const shelf = q === "" && list.query === "" && list.data !== null;
  const board = shelf ? (list.data?.board ?? null) : null;
  const searching = list.data !== null && list.query !== "";
  const viewAll = (week: boolean) =>
    onPush?.({ kind: "board", week, seed: list.data && list.query === "" ? list.data : null });
  return (
    <div className="dsc" data-rank-scope>
      <ListNotice
        fallback={fallback}
        detail={list.data?.fallback?.detail}
        error={list.error}
        retry={
          shelf
            ? { onClick: list.refresh, busy: list.refreshing }
            : { onClick: list.reload, busy: list.loading }
        }
      />
      {/* 还没有可画的：头一回读货架，或从货架换到搜索、结果还没回来（搜索之间照旧画上一次的结果） */}
      {list.error === null && (list.data === null || (q !== "" && list.query === "")) ? (
        <BusySlot
          busy
          label={q === "" ? t("market.busy.readingPopular") : t("market.busy.searching")}
        >
          <span />
        </BusySlot>
      ) : null}
      {board ? (
        <>
          {/* 没有近一周数据（随包快照、旧缓存）时只出总榜 */}
          {board.weekShelf ? (
            <Shelf week cards={board.weekShelf} onViewAll={() => viewAll(true)} onPush={onPush} />
          ) : null}
          <Shelf
            week={false}
            cards={board.totalShelf}
            onViewAll={() => viewAll(false)}
            onPush={onPush}
          />
        </>
      ) : null}
      {searching && list.data ? (
        <SearchResults rows={sortSkills(list.data.items)} query={list.query} onPush={onPush} />
      ) : null}
    </div>
  );
}

// ── MCP（#695：同 skill，首屏两组榜单 + 完整榜单 + 搜索，读数是 GitHub star） ──

/// MCP 的来历：头像（源码仓库的 GitHub owner；不在 GitHub 上的首字母方块）+ 发布方；`要填 API Key` / `需要登录` 是标识
export function mcpRowOrigin(row: McpRow) {
  const needs = mcpNeeds(row);
  return {
    avatar: row.owner ? (
      <OwnerAvatar owner={row.owner} />
    ) : (
      <AgentIcon id={`owner:${row.publisher}`} name={row.publisher} size={16} />
    ),
    badge: needs ? <Tag tone="weak">{needs}</Tag> : null,
  };
}

/// 卡 / 行右端：`安装` 或 `✓ 已安装`
export function McpAction({ row, onInstall }: { row: McpRow; onInstall?: (item: McpRow) => void }) {
  if (isInstalled(row)) return <InstalledMark />;
  return (
    <Button size="compact" onClick={onInstall ? () => onInstall(row) : undefined}>
      {t("market.action.install")}
    </Button>
  );
}

interface McpListProps {
  rows: ReadonlyArray<McpRow>;
  onOpen: (row: McpRow) => void;
  onInstall?: (item: McpRow) => void;
}

/// 首屏一组：组名 + 右端 `全部 ›`；6 张卡，两列，来历 `发布方 · 近一周新增 N star` / `发布方 · N star`
function McpShelf({
  week,
  rows,
  onViewAll,
  onOpen,
  onInstall,
}: McpListProps & { week: boolean; onViewAll: () => void }) {
  const title = shelfTitle(week);
  return (
    <section className="dsc-shelf" aria-label={title}>
      <div className="dsc-shelf__head">
        <h3 className="dsc-shelf__name">{title}</h3>
        <SentenceKey ariaLabel={viewAllName(week)} onClick={onViewAll}>
          {viewAllLabel()}
        </SentenceKey>
      </div>
      <div className="dsc-cards" role="list" aria-label={title}>
        {rows.map((row) => {
          const origin = mcpRowOrigin(row);
          const heat = starText(row, week) ?? undefined;
          return (
            <RepoCard
              key={mcpKey(row)}
              name={row.name}
              installed={isInstalled(row)}
              action={<McpAction row={row} onInstall={onInstall} />}
              desc={localText(row.description)}
              avatar={origin.avatar}
              lead={row.publisher}
              heat={heat}
              badge={origin.badge}
              label={mcpRowLabel(row, heat)}
              onOpen={() => onOpen(row)}
            />
          );
        })}
      </div>
    </section>
  );
}

/// 搜索结果：一节 `搜索结果 N`，榜单行没有名次，右列是累计 star（没有写 `—` + `暂无 star`）
function McpResults({ rows, query, onOpen, onInstall }: McpListProps & { query: string }) {
  const header = searchHeader(rows.length);
  return (
    <div className="dsc-results">
      <ResultsHead count={header.count} />
      {rows.length === 0 ? (
        <div className="dsc-empty">
          <Note>{t("market.discover.noMcp", { query })}</Note>
        </div>
      ) : (
        <div role="list" aria-label={`${header.label} ${header.count}`}>
          {rows.map((row) => {
            const origin = mcpRowOrigin(row);
            return (
              <RankRow
                key={mcpKey(row)}
                name={row.name}
                installed={isInstalled(row)}
                desc={localText(row.description)}
                label={mcpRowLabel(row, starText(row, false))}
                avatar={origin.avatar}
                meta={row.publisher}
                badge={origin.badge}
                figure={starFigure(row, false)}
                action={<McpAction row={row} onInstall={onInstall} />}
                onOpen={() => onOpen(row)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function McpDiscover({ query, onPush, reloadKey = 0 }: DiscoverShared) {
  const q = query.trim();
  const list = useMcpList(q, reloadKey);
  const data = list.data;
  const fallback = data?.fallback ? fallbackText(data.fallback) : null;
  const shelf = q === "" && list.query === "" && data !== null && "board" in data;
  const board = shelf ? (data as McpBoardList).board : null;
  const results = data !== null && list.query !== "" && "items" in data ? data.items : null;
  const open = (item: McpRow) => onPush?.({ kind: "mcpIntro", item });
  const onInstall = onPush ? (item: McpRow) => onPush({ kind: "mcp", item }) : undefined;
  const viewAll = (week: boolean) =>
    onPush?.({ kind: "mcpBoard", week, seed: shelf ? (data as McpBoardList) : null });
  return (
    <div className="dsc" data-rank-scope>
      <ListNotice
        fallback={fallback}
        detail={data?.fallback?.detail}
        error={list.error}
        retry={
          shelf
            ? { onClick: list.refresh, busy: list.refreshing }
            : { onClick: list.reload, busy: list.loading }
        }
      />
      {/* 还没有可画的：头一回读首屏，或从首屏换到搜索、结果还没回来（搜索之间照旧画上一次的结果） */}
      {list.error === null && (data === null || (q !== "" && list.query === "")) ? (
        <BusySlot
          busy
          label={q === "" ? t("market.busy.readingPopular") : t("market.busy.searching")}
        >
          <span />
        </BusySlot>
      ) : null}
      {board ? (
        <>
          {/* 没有近一周数据（上线第一天、随包快照）时只出总榜 */}
          {board.weekShelf ? (
            <McpShelf
              week
              rows={board.weekShelf}
              onViewAll={() => viewAll(true)}
              onOpen={open}
              onInstall={onInstall}
            />
          ) : null}
          <McpShelf
            week={false}
            rows={board.totalShelf}
            onViewAll={() => viewAll(false)}
            onOpen={open}
            onInstall={onInstall}
          />
        </>
      ) : null}
      {results ? (
        <McpResults rows={results} query={list.query} onOpen={open} onInstall={onInstall} />
      ) : null}
    </div>
  );
}
