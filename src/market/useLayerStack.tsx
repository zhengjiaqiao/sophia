/// 推入层栈的接线（`discoverNav.ts` 的纯数据 + 各层页面）：`发现` 一面（`DiscoverFlow`）与 `我的` 一面
/// 抽屉里 `来自 owner/repo ›` 推入的合集页（`RepoFlow`，#703）共用这一份，不另写一份。
///
/// - 推入的页按顺序叠成一栈（DESIGN-components「推入页 › 可以按顺序往上叠」）：每一层盖住下面那一层，最底下那一层盖住
///   机面的滚动区（`发现` 的列表，或 `我的` 的表格）；`←` / Esc / ⌘[ 只归最上面那一层，一次退一层；装完整叠一起滑回最底下
/// - 返回时焦点还给推入这一层的入口（按下的键；点卡 / 榜单行时是整卡键）；装完整叠收起时还给最底层的入口卡。
///   鼠标点进来时 WebKit 不给按钮焦点，所以入口从点击记下（捕获阶段先于 React 的点击处理）
/// - 装完那一窗与重扫归调用方（`useInstalled` 各一面一份）：这里只在装完时交出那一窗（`onDone`），列表的 `✓ 已安装`
///   跟着调用方给的 `reloadKey` 重取
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BoardPage, McpBoardPage } from "./BoardPage.tsx";
import { CollectionPage } from "./CollectionPage.tsx";
import type { InstallContext } from "./DiscoverFlow.tsx";
import {
  below,
  closeLayer,
  collapseAll,
  emptyNav,
  entryFocus,
  entryOf,
  hasInstallWork,
  isTop,
  pushLayer,
  skillTargetOf,
  type DiscoverLayer,
  type LayerEntry,
  type Nav,
  type NavEntry,
} from "./discoverNav.ts";
import { InstallManyPage, InstallPage } from "./InstallPage.tsx";
import type { InstalledNotice } from "./InstalledToast.tsx";
import { IntroPage } from "./IntroPage.tsx";
import { McpInstallPage } from "./McpInstallPage.tsx";
import { marketService, type MarketService } from "./service.ts";
import { FACE_SCROLL, layerRegion, type LayerSlot } from "./useLayer.ts";

export interface LayerStackOptions {
  context: InstallContext;
  /// 装上、撤销之后加一：各层（榜单、合集页）重取 `✓ 已安装`
  reloadKey: number;
  /// 装上了：底部居中那一窗（调用方的 `useInstalled().done`）；整叠随之滑回
  onDone: (notice: InstalledNotice) => void;
  /// 完整榜单上按 ↻ 刷新成功（`发现` 的首屏跟着重读缓存）
  onRefreshed?: () => void;
  service?: MarketService;
}

export function useLayerStack({
  context,
  reloadKey,
  onDone,
  onRefreshed,
  service = marketService,
}: LayerStackOptions): {
  /// 推入一层，叠在最上面（入口取这一次点击按下的那一处）
  push: (layer: DiscoverLayer) => void;
  /// 整叠当场拿掉（不播滑回）：另开一页推入页之前先收起它（同 `我的` 里其余推入页互斥的做法）
  clear: () => void;
  /// 栈里有没有层（含正在滑回的）：有就盖着下面那一页
  open: boolean;
  /// 有没有进行中的工作（栈里有没滑回的安装页，#684）
  work: boolean;
  /// 各层；调用方放在自己的树里
  layers: ReactNode;
} {
  const [nav, setNav] = useState<Nav>(emptyNav);
  const live = useRef({ onDone, onRefreshed });
  live.current = { onDone, onRefreshed };

  /// 装上了：整叠一起滑回最底下，底部居中那一窗（顶掉上一窗：它的撤销随之作废）
  const done = (next: InstalledNotice) => {
    live.current.onDone(next);
    setNav(collapseAll);
  };

  /// 刚点的那一处：推入时据它记下入口。只在这一次点击里有效（点击处理都跑完就清掉），
  /// 不是点出来的推入不拿上一次的
  const clicked = useRef<Element | null>(null);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      clicked.current = event.target instanceof Element ? event.target : null;
      setTimeout(() => (clicked.current = null));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  /// 每一层的入口（按层 id）
  const entries = useRef(new Map<number, LayerEntry<HTMLElement>>());

  const push = useCallback((layer: DiscoverLayer) => {
    const entry = entryOf(clicked.current as HTMLElement | null);
    setNav((n) => {
      entries.current.set(n.next, entry);
      return pushLayer(n, layer);
    });
  }, []);

  const clear = useCallback(() => {
    entries.current.clear();
    setNav((n) => (n.entries.length === 0 ? n : { ...n, entries: [] }));
  }, []);

  /// 栈里的一层：盖住下面那一层（最底下那一层盖住机面的滚动区）；滑回播完拿掉
  const renderLayer = (entry: NavEntry) => {
    const under = below(nav, entry.id);
    const from = entries.current.get(entry.id) ?? { key: null, card: null };
    const slot: LayerSlot = {
      id: entry.id,
      escape: isTop(nav, entry.id),
      leaving: entry.leaving,
      covers: under ? layerRegion(under.id) : FACE_SCROLL,
      returnFocus: () => entryFocus(from, entry.leaving),
      returnFirst: entry.leaving,
    };
    const onClose = () => {
      // 拿掉这一层连同它上面的：入口也一起忘掉
      for (const id of entries.current.keys()) if (id >= entry.id) entries.current.delete(id);
      setNav((n) => closeLayer(n, entry.id));
    };
    const base = {
      mine: context.mine,
      places: context.places,
      agents: context.agents,
      shown: context.shown,
      onClose,
      service,
      covers: slot.covers,
      escape: slot.escape,
      returnFocus: slot.returnFocus,
      returnFirst: slot.returnFirst,
    };
    const refreshed = () => live.current.onRefreshed?.();
    const { layer } = entry;
    switch (layer.kind) {
      case "board":
        return (
          <BoardPage
            key={entry.id}
            week={layer.week}
            seed={layer.seed}
            reloadKey={reloadKey}
            onRefreshed={refreshed}
            onPush={push}
            onClose={onClose}
            slot={slot}
          />
        );
      case "mcpBoard":
        return (
          <McpBoardPage
            key={entry.id}
            week={layer.week}
            seed={layer.seed}
            reloadKey={reloadKey}
            onRefreshed={refreshed}
            onPush={push}
            onClose={onClose}
            slot={slot}
          />
        );
      case "collection":
        return (
          <CollectionPage
            key={entry.id}
            repo={layer.repo}
            seed={layer.seed}
            reloadKey={reloadKey}
            onPush={push}
            onClose={onClose}
            slot={slot}
          />
        );
      case "intro":
        return (
          <IntroPage
            key={entry.id}
            kind="skill"
            item={layer.item}
            onClose={onClose}
            onInstall={(item) => push({ kind: "skill", target: skillTargetOf(item) })}
            onCollection={(repo) => push({ kind: "collection", repo, seed: null })}
            fromCollection={layer.fromCollection}
            slot={slot}
          />
        );
      case "mcpIntro":
        return (
          <IntroPage
            key={entry.id}
            kind="mcp"
            item={layer.item}
            onClose={onClose}
            onInstall={(item) => push({ kind: "mcp", item })}
            slot={slot}
          />
        );
      case "skill":
        return (
          <InstallPage
            key={entry.id}
            {...base}
            skill={layer.target}
            onDone={(_outcome, n) => done(n)}
          />
        );
      case "many":
        return (
          <InstallManyPage
            key={entry.id}
            {...base}
            target={layer.target}
            onDone={(_outcome, n) => done(n)}
          />
        );
      case "mcp":
        return (
          <McpInstallPage
            key={entry.id}
            {...base}
            entry={layer.item}
            onDone={(_report, n) => done(n)}
          />
        );
    }
  };

  return {
    push,
    clear,
    open: nav.entries.length > 0,
    work: hasInstallWork(nav),
    layers: nav.entries.map(renderLayer),
  };
}
