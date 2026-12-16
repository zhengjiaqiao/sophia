/// 发现一面推入层栈里的一层（`discoverNav.ts`）：介绍页、完整榜单、合集介绍页共用的外框接线——
/// 返回（`←`、Esc、菜单「返回」⌘[ 只归最上面那一层）、整叠收起时跟着滑回、⌘F 不落到被盖住的搜索框上
import { useEffect } from "react";
import { useMenuFlag, usePageCommand } from "../shell/menuBus.ts";
import { usePushedPage } from "../ui/index.ts";

/// 调用方（`DiscoverFlow`）交给这一层的：它在栈里的位置
export interface LayerSlot {
  /// 这一层的 id：内容外层带 `data-nav-layer`，上面那一层据它找到要盖住的这一页
  id: number;
  /// 此刻 Esc 归不归这一层（上面叠着别的页时给 false）
  escape: boolean;
  /// 整叠收起（装完）：跟着一起滑回
  leaving: boolean;
  /// 盖住的那一页：最底下那一层是列表（机面的滚动区），其余是下面那一层
  covers: () => Element | null;
  /// 返回时焦点还给的入口（推入这一层时按下的键或点的卡，`entryFocus`）
  returnFocus: () => HTMLElement | null;
  /// 整叠收起：焦点先还给入口卡，不看进页前那颗键
  returnFirst: boolean;
}

export const FACE = () => document.querySelector(".face");
export const FACE_SCROLL = () => document.querySelector(".face__scroll");

/// 某一层内容所在的那一页（推入页是一个 region）。另一页的 `发现` 留在后台时（`<Activity mode="hidden">`，#684）
/// 它那一叠里可能有同号的层：只认看得见的（藏起来的没有盒子）
export const layerRegion = (id: number) => () => {
  for (const el of document.querySelectorAll(`[data-nav-layer="${id}"]`)) {
    const region = el.closest('[role="region"]');
    if (region && region.getClientRects().length > 0) return region;
  }
  return null;
};

export function useLayerPage(slot: LayerSlot | undefined, onClose: () => void) {
  const page = usePushedPage(onClose);
  const { leave } = page;
  const leaving = slot?.leaving ?? false;
  useEffect(() => {
    if (leaving) leave();
  }, [leaving, leave]);
  // 菜单「返回」（⌘[）归最上面那一层：后挂上的先接；⌘F 不落到被盖住的搜索框上
  usePageCommand("back", leave);
  usePageCommand("filter", () => {});
  useMenuFlag("back", !page.leaving);
  return page;
}
