/// `我的` 一面的「从链接安装」（SKILLS）/「从配置安装」（MCP）（2026-11-12 #624；DESIGN「位置页 › 页面头」
/// 「发现与安装 › 从链接安装 · 从配置安装」）：页面头最右端的添加键、它推入的那一页、装完底部居中那一窗。
/// 原在 `发现` 的页面头（#397），挪过来以后推入页（`LinkPage` / `JsonPage`）与装完那一套（`useInstalled`）
/// 仍和 `发现` 一面共用，不另写一份。
///
/// - 开没开归页面（`open`）：应用菜单「从链接安装… / 从配置安装…」在切到 `我的` 之前就交给页面
/// - 装完：推入页滑回，底部居中那一窗照常，撤销随它走（#509）；表格跳到新装的那一行（`onLanded`），
///   跳过去不收起那一窗、不作废撤销
/// - 抽屉里 `来自 owner/repo ›` 推入的合集那一叠（#703，`RepoFlow`）经 `layers` 挂进来：与上面两页共用装完那一窗
///   （这一面只一窗、⌘Z 只指一份）
import type { ReactNode, RefObject } from "react";
import { t } from "../i18n.ts";
import type { AppFault } from "../backendError.ts";
import { AddButton } from "../ui/index.ts";
import type { InstallContext } from "./DiscoverFlow.tsx";
import type { InstalledNotice } from "./InstalledToast.tsx";
import type { InstalledRow, SkillHandle } from "./installView.ts";
import { JsonPage } from "./JsonPage.tsx";
import { LinkPage } from "./LinkPage.tsx";
import type { MarketService } from "./service.ts";
import { useInstalled } from "./useInstalled.tsx";

const titleOf = (domain: "skills" | "mcp") =>
  domain === "skills" ? t("market.link.title") : t("market.json.title");

/// 页面头最右端那颗键：添加键（`+` + 全名，画板 #624 定两颗都用 `+`），在 `存放位置` / `配置文件` 右边。
/// 包一层 span 给调用方找回这颗键（推入页返回时焦点还给它）
export function PasteKey({
  domain,
  onClick,
  keyRef,
}: {
  domain: "skills" | "mcp";
  onClick: () => void;
  keyRef?: RefObject<HTMLSpanElement | null>;
}) {
  const label = titleOf(domain);
  return (
    <span ref={keyRef} className="mx-sourcekey">
      <AddButton noun={label} label={label} onClick={onClick} />
    </span>
  );
}

export interface PasteInstallProps {
  domain: "skills" | "mcp";
  /// 推入页开着没有
  open: boolean;
  /// 滑回播完：调用方把 `open` 放回 false
  onClose: () => void;
  context: InstallContext;
  /// 装上、撤销之后：这一页重扫
  onChanged: () => void | Promise<void>;
  onUndoable?: (undo: (() => void) | null) => void;
  onUndoGone?: (undo: () => void) => void;
  onError?: (text: string, more?: Omit<AppFault, "text">) => void;
  placeOfPath?: (path: string) => string | undefined;
  /// 装完那一窗的 `去处理`（SKILLS 给）
  onHandle?: (target: SkillHandle) => void;
  /// 装完：表格跳到新装的那一行
  onLanded?: (row: InstalledRow) => void;
  /// 返回时焦点还给的入口（页面头那颗键）
  returnFocus?: () => HTMLElement | null;
  /// 同一面别的推入页（合集那一叠，`RepoFlow`）：拿到这里的「装上了」（底部居中那一窗），画在推入页与那一窗之间
  layers?: (done: (notice: InstalledNotice) => void) => ReactNode;
  service?: MarketService;
}

export function PasteInstall({
  domain,
  open,
  onClose,
  context,
  onChanged,
  onUndoable,
  onUndoGone,
  onError,
  placeOfPath,
  onHandle,
  onLanded,
  returnFocus,
  layers,
  service,
}: PasteInstallProps) {
  const installed = useInstalled({
    onChanged: () => void onChanged(),
    onUndoable,
    onUndoGone,
    onError,
    placeOfPath,
    onHandle,
    service,
  });
  const base = {
    mine: context.mine,
    places: context.places,
    agents: context.agents,
    shown: context.shown,
    onClose,
    service,
    returnFocus,
  };
  const land = (row: InstalledRow | null | undefined) => {
    if (row) onLanded?.(row);
  };
  return (
    <>
      {open ? (
        domain === "skills" ? (
          <LinkPage
            {...base}
            onDone={(_outcome, notice) => {
              installed.done(notice);
              land(notice.land);
            }}
          />
        ) : (
          <JsonPage
            {...base}
            onDone={(_report, notice) => {
              installed.done(notice);
              land(notice.land);
            }}
          />
        )
      ) : null}
      {layers?.(installed.done)}
      {installed.toasts}
    </>
  );
}
