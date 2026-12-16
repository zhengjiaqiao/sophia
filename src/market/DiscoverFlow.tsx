/// `发现` 一面的接线（spec 2026-09-27-skill-mcp-market R4–R11、2026-10-08-ui-polish R40–R46；DESIGN「发现与安装」）：
/// 页面头（`DiscoverFrame`）、列表（`DiscoverPane`）、推入层栈、装完底部居中那一窗，SKILLS 与 MCP 共用这一份。
///
/// - 推入的页按顺序叠成一栈（`discoverNav.ts`，DESIGN-components「推入页 › 可以按顺序往上叠」）：
///   列表 → 完整榜单 → 合集介绍页 → 安装页；搜索 → skill 介绍页 → 合集介绍页 → 安装页；MCP 发现页 → 介绍页 → 安装页。
///   每一层盖住下面那一层；`←` / Esc / ⌘[ 只归最上面那一层，一次退一层；装完整叠一起滑回列表
/// - 返回时焦点还给推入这一层的入口（按下的键；点卡 / 榜单行时是整卡键）；装完整叠收起时还给最底层的入口卡。
///   鼠标点进来时 WebKit 不给按钮焦点，所以入口从点击记下（捕获阶段先于 React 的点击处理）
/// - 装上了：底部居中那一窗与撤销（`useInstalled`，`我的` 推入的「从链接安装 / 从配置安装」也用它）；列表重取（`✓ 已安装`）。
///   `从链接安装` / `从配置安装` 2026-11-12 #624 起挪到 `我的` 的页面头（`PasteInstall`），这一面不再有
/// - 离开时有进行中的工作（栈里有安装页：勾选着、或正在装）不丢（#684）：报给页面（`onWork`），页面与壳据它把这一面
///   留在 `<Activity mode="hidden">` 里（state 留着，effect 拆掉：Esc、⌘[、⌘Z、菜单亮灭、遮盖都放手），回来切到 `发现`
///   仍是那一页；没有进行中的工作就照旧卸下，再来是 `发现` 首屏
import { useCallback, useEffect, useRef, useState } from "react";
import { DiscoverFrame } from "../LocationFrame.tsx";
import type { AppFault } from "../backendError.ts";
import type { Location } from "../shell/nav.ts";
import { useMenuFlag, usePageCommand } from "../shell/menuBus.ts";
import { BoardPage, McpBoardPage } from "./BoardPage.tsx";
import { CollectionPage } from "./CollectionPage.tsx";
import { DiscoverPane } from "./DiscoverPane.tsx";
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
import type { InstallPlaces } from "./InstallParts.tsx";
import type { InstalledNotice } from "./InstalledToast.tsx";
import type { InstallAgent, SkillHandle } from "./installView.ts";
import { IntroPage } from "./IntroPage.tsx";
import { McpInstallPage } from "./McpInstallPage.tsx";
import { marketService, type MarketService } from "./service.ts";
import { useInstalled } from "./useInstalled.tsx";
import { FACE_SCROLL, layerRegion, type LayerSlot } from "./useLayer.ts";

export { skillTargetOf } from "./discoverNav.ts";

/// 安装类推入页要的、来自壳的那几样
export interface InstallContext {
  /// 当前 `我的` 的位置：默认装到这里，`全部` 时装到用户级
  mine: Location;
  places: InstallPlaces;
  /// 已安装的产品（品牌的先后，含只有 MCP 的 Claude Desktop）：勾选行与 MCP 页的品牌合组都从这里取
  agents: ReadonlyArray<InstallAgent>;
  /// 设置里 `显示的 agent`：勾着的品牌下已安装的产品（harness id）
  shown: ReadonlyArray<string>;
}

export interface DiscoverFlowProps {
  domain: "skills" | "mcp";
  context: InstallContext;
  /// 装上 / 撤销之后，`我的` 重扫
  onChanged: () => void | Promise<void>;
  /// 最近一次可撤销的安装（⌘Z 与纸窗的 `撤销` 是同一件事）；撤过了交 null
  onUndoable?: (undo: (() => void) | null) => void;
  /// 这一次的撤销随那一窗作废了：页面的撤销栈还指着它（交过来的那个 `undo`）就清掉，指着别的不动
  onUndoGone?: (undo: () => void) => void;
  /// 已切回 `我的`（这一面卸下了）之后 ⌘Z 撤不成：交给壳的错误横幅（一句给人看，原文进「!」）
  onError?: (text: string, more?: Omit<AppFault, "text">) => void;
  /// MCP 撤销只还原了一部分时，句子里说清哪几份已还原（`mcpUndoFailure`）：文件路径 → 位置名（`mcpUndoPlaceOf`）
  placeOfPath?: (path: string) => string | undefined;
  /// 装完那一窗的 `去处理`：带到 `我的` 里那一行（SKILLS 给；不给就没有这颗键）
  onHandle?: (target: SkillHandle) => void;
  /// 有没有进行中的工作（栈里有没滑回的安装页，#684）：变了报一次。只在这一面看得见时报
  /// （隐藏时 effect 不跑：离开期间装完了，回来看见时再报 false）
  onWork?: (work: boolean) => void;
  service?: MarketService;
}

export function DiscoverFlow({
  domain,
  context,
  onChanged,
  onUndoable,
  onUndoGone,
  onError,
  onHandle,
  placeOfPath,
  onWork,
  service = marketService,
}: DiscoverFlowProps) {
  const [nav, setNav] = useState<Nav>(emptyNav);
  const work = hasInstallWork(nav);
  const onWorkRef = useRef(onWork);
  onWorkRef.current = onWork;
  useEffect(() => onWorkRef.current?.(work), [work]);
  const [reloadKey, setReloadKey] = useState(0);
  /// 完整榜单上按 ↻ 刷新成功：首屏跟着重读缓存（不联网）
  const [shelfKey, setShelfKey] = useState(0);
  /// 装上、撤销之后：列表重取（`✓ 已安装`），`我的` 重扫
  const live = useRef(onChanged);
  live.current = onChanged;
  const changed = useCallback(() => {
    setReloadKey((k) => k + 1);
    void live.current();
  }, []);
  const installed = useInstalled({
    onChanged: changed,
    onUndoable,
    onUndoGone,
    onError,
    placeOfPath,
    onHandle,
    service,
  });

  /// 装上了：整叠一起滑回列表，底部居中那一窗（顶掉上一窗：它的撤销随之作废）
  const done = (next: InstalledNotice) => {
    installed.done(next);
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

  /// 栈里的一层：盖住下面那一层（最底下那一层盖住列表）；滑回播完拿掉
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
    const { layer } = entry;
    switch (layer.kind) {
      case "board":
        return (
          <BoardPage
            key={entry.id}
            week={layer.week}
            seed={layer.seed}
            reloadKey={reloadKey}
            onRefreshed={() => setShelfKey((k) => k + 1)}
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
            onRefreshed={() => setShelfKey((k) => k + 1)}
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

  return (
    <>
      <DiscoverFrame domain={domain}>
        {(query) => (
          <DiscoverPane
            domain={domain}
            query={query}
            reloadKey={reloadKey + shelfKey}
            onPush={push}
          />
        )}
      </DiscoverFrame>
      {nav.entries.map(renderLayer)}
      {installed.toasts}
    </>
  );
}

/// 页面的撤销栈接到菜单「撤销」（⌘Z）：`我的` 由表格（Matrix）接；`发现` 一面没有表格，由这里接
export function PageUndo({ run, can }: { run: () => void; can: boolean }) {
  usePageCommand("undo", run);
  useMenuFlag("undo", can);
  return null;
}
