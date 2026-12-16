/// 完整榜单（spec 2026-10-08-ui-polish R44；DESIGN「发现与安装 › 完整榜单」）：首屏组名右端 `查看全部` 推入。
///
/// ```
/// ←  近一周热门                       3 分钟前更新 ↻   [近一周热门 | 总榜]
/// ─────────────────────────────────────────────────────────── hairline
///  1  anthropics/skills                                   96.6 万   [安装]
///     Public repository for Agent Skills                 近一周安装
///     ▲ 官方 · 19 个 skill
///  …（单列，一行一个仓库，整页滚到榜尾）
/// ```
///
/// - `PushedPage`，页面名＝当前组名；页头右端 `N 分钟前更新 ↻`（从首屏挪来：按了 ↻ 超过 0.3 秒原位换成转圈），
///   再隔 12 放 `近一周热门 | 总榜` 分段控件（`Tabs compact`，#419）：初值是从哪组的 `查看全部` 进来的，
///   切换只换列表与页面名并滚回榜首（搜索框、已装档归首屏，不受影响）；两组数据不全（随包快照没有近一周）不画控件
/// - 一行是「榜单行」（`RankRow`）：名次 ｜ `owner/repo` + 一行说明 + 来历 ｜ 读数 + 单位 ｜ `安装` 或 `✓ 已安装`
/// - 点行（键之外）同点卡：推入合集介绍页，只有 1 个 skill 的推入它的介绍页
/// - 先画推入那一刻首屏的数据，再自己读一遍缓存；后台补完仓库摘要后跟着重读
/// - MCP（#695）同一页：一行一个服务，读数是 star（`近一周新增 star` / `GitHub star`，没有写 `—` + `暂无 star`），
///   点行推入 MCP 介绍页
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import type { McpBoardList, McpRow, SkillList } from "../types";
import {
  FadeViewport,
  IconButton,
  IconRefresh,
  PushedPage,
  RefreshSpin,
  useBusyShown,
  useEdgeFades,
} from "../ui";
import {
  CardAction,
  cardView,
  ListNotice,
  McpAction,
  mcpRowOrigin,
  useMcpList,
  useSkillList,
} from "./DiscoverPane";
import { cardInstallLayer, cardLayer, type DiscoverLayer } from "./discoverNav";
import {
  boardRows,
  boardStatus,
  fallbackText,
  formatInstalls,
  heatUnit,
  isInstalled,
  mcpKey,
  mcpRowLabel,
  shelfTitle,
  starFigure,
  starText,
} from "./discoverView";
import { BoardSwitch } from "./BoardSwitch.tsx";
import { localText } from "./installView";
import { OwnerAvatar } from "./OwnerAvatar";
import { RankRow } from "./RankRow";
import { FACE, FACE_SCROLL, useLayerPage, type LayerSlot } from "./useLayer";

interface BoardProps<D> {
  /// 哪一组：`近一周热门` / `总榜`
  week: boolean;
  /// 推入那一刻首屏的数据（先画它，不闪忙碌）
  seed: D | null;
  /// 变了就重读（装上、撤销之后：`✓ 已安装` 跟着变）
  reloadKey?: number;
  /// 按 ↻ 刷新成功：首屏跟着重读（不然退回去还是旧的）
  onRefreshed?: () => void;
  onPush: (layer: DiscoverLayer) => void;
  onClose: () => void;
  slot?: LayerSlot;
}

export type BoardPageProps = BoardProps<SkillList>;

/// 两种榜单共用的读取状态（`useSkillList` / `useMcpList` 的返回）
interface BoardList {
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  hasData: boolean;
  refresh: () => void;
  fallback: { text: string; detail?: string | null } | null;
}

/// 页的骨架：页头（页面名、`N 分钟前更新 ↻`、两组切换）、灰面板、可滚的单列榜单。行由各家自己画（`children(week)`）
function BoardShell({
  entryWeek,
  list,
  board,
  updatedAt,
  onRefreshed,
  onClose,
  slot,
  children,
}: {
  entryWeek: boolean;
  list: BoardList;
  board: { weekFull?: unknown[] | null; totalFull?: unknown[] | null } | null;
  updatedAt: number | null;
  onRefreshed?: () => void;
  onClose: () => void;
  slot?: LayerSlot;
  children: (week: boolean) => ReactNode;
}) {
  const page = useLayerPage(slot, onClose);
  // 从哪组的 `查看全部` 进来就先选哪组；切换只换列表（搜索框、已装档归首屏，照旧）
  const [week, setWeek] = useState(entryWeek);
  const title = shelfTitle(week);
  const refreshShown = useBusyShown(list.refreshing);
  // 这一页按的 ↻ 收起了、没出错：首屏跟着重读
  const live = useRef(onRefreshed);
  live.current = onRefreshed;
  const wasRefreshing = useRef(list.refreshing);
  useEffect(() => {
    if (wasRefreshing.current && !list.refreshing && list.error === null) live.current?.();
    wasRefreshing.current = list.refreshing;
  }, [list.refreshing, list.error]);
  const ref = useRef<HTMLDivElement>(null);
  const fade = useEdgeFades(ref);
  // 换组从榜首看起
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [week]);

  const status = (
    <span className="dsc-board__status">
      <span className="dsc-board__updated">{boardStatus(updatedAt)}</span>
      {refreshShown ? (
        <RefreshSpin label={t("market.busy.refreshing")} className="dsc-board__glyph" />
      ) : (
        <IconButton
          icon={<IconRefresh size={12} className="dsc-board__glyph" />}
          title={t("market.action.refresh")}
          onClick={list.refresh}
          disabledReason={
            list.loading && !list.hasData
              ? t("market.busy.readingPopular")
              : list.refreshing
                ? t("market.busy.refreshing")
                : undefined
          }
        />
      )}
    </span>
  );
  const actions = (
    <>
      {status}
      <BoardSwitch board={board} week={week} onChange={setWeek} />
    </>
  );

  return (
    <PushedPage
      {...page}
      title={title}
      actions={actions}
      escape={slot?.escape}
      returnFocus={slot?.returnFocus}
      returnFirst={slot?.returnFirst}
      host={FACE}
      covers={slot?.covers ?? FACE_SCROLL}
    >
      <div className="dsc-board" data-nav-layer={slot?.id}>
        <ListNotice
          fallback={list.fallback?.text ?? null}
          detail={list.fallback?.detail}
          error={list.error}
        />
        <FadeViewport fade={fade} tone="face" className="dsc-board__fade">
          <div ref={ref} className="dsc-board__scroll">
            <div className="dsc-board__list" role="list" data-rank-scope aria-label={title}>
              {children(week)}
            </div>
          </div>
        </FadeViewport>
      </div>
    </PushedPage>
  );
}

const shellList = (
  list: ReturnType<typeof useSkillList> | ReturnType<typeof useMcpList>,
): BoardList => ({
  loading: list.loading,
  refreshing: list.refreshing,
  error: list.error,
  hasData: list.data !== null,
  refresh: list.refresh,
  fallback: list.data?.fallback
    ? { text: fallbackText(list.data.fallback), detail: list.data.fallback.detail }
    : null,
});

export function BoardPage({
  week: entryWeek,
  seed,
  reloadKey = 0,
  onRefreshed,
  onPush,
  onClose,
  slot,
}: BoardPageProps) {
  const list = useSkillList("", reloadKey, { seed, periodic: false });
  const board = list.data?.board ?? null;
  return (
    <BoardShell
      entryWeek={entryWeek}
      list={shellList(list)}
      board={board}
      updatedAt={board?.updatedAt ?? null}
      onRefreshed={onRefreshed}
      onClose={onClose}
      slot={slot}
    >
      {(week) =>
        boardRows(board, week).map((card, i) => {
          const view = cardView(card, week);
          return (
            <RankRow
              key={card.repo}
              rank={i + 1}
              name={card.repo}
              installed={view.installed}
              label={view.label}
              desc={view.desc}
              avatar={<OwnerAvatar owner={view.owner} />}
              meta={view.lead}
              figure={{
                value: formatInstalls(card.heat),
                unit: heatUnit(week),
                tip: view.heatTip,
              }}
              action={<CardAction card={card} onInstall={() => onPush(cardInstallLayer(card))} />}
              onOpen={() => onPush(cardLayer(card))}
            />
          );
        })
      }
    </BoardShell>
  );
}

/// MCP 的完整榜单（#695）：一行一个服务，读数是 star
export function McpBoardPage({
  week: entryWeek,
  seed,
  reloadKey = 0,
  onRefreshed,
  onPush,
  onClose,
  slot,
}: BoardProps<McpBoardList>) {
  const list = useMcpList("", reloadKey, { seed, periodic: false });
  // 这一页只读首屏那份（query 恒为空），搜索结果的形状不会出现
  const board = list.data && "board" in list.data ? list.data.board : null;
  const row = (item: McpRow, i: number, week: boolean) => {
    const origin = mcpRowOrigin(item);
    return (
      <RankRow
        key={mcpKey(item)}
        rank={i + 1}
        name={item.name}
        installed={isInstalled(item)}
        label={mcpRowLabel(item, starText(item, week))}
        desc={localText(item.description)}
        avatar={origin.avatar}
        meta={item.publisher}
        badge={origin.badge}
        figure={starFigure(item, week)}
        action={<McpAction row={item} onInstall={(m) => onPush({ kind: "mcp", item: m })} />}
        onOpen={() => onPush({ kind: "mcpIntro", item })}
      />
    );
  };
  return (
    <BoardShell
      entryWeek={entryWeek}
      list={shellList(list)}
      board={board}
      updatedAt={board?.updatedAt ?? null}
      onRefreshed={onRefreshed}
      onClose={onClose}
      slot={slot}
    >
      {(week) => boardRows(board, week).map((item, i) => row(item, i, week))}
    </BoardShell>
  );
}
