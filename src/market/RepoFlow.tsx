/// `我的` 抽屉里 `来自 owner/repo ›` 推入的合集那一叠（#703；DESIGN「表格 › 行详情抽屉」skill 一条）：
/// 同 `发现` 的那一叠（`useLayerStack`：合集页 → skill 介绍页 → 安装页，`←` / Esc / ⌘[ 一次退一层），只是最底下那一层
/// 盖住 `我的` 的表格。`我的` 不卸下，退到底露出原来那一行：抽屉仍拉开、滚动位置与筛选不变，焦点回到 `来自 …` 那颗键。
///
/// - 不切到 `发现`：页面头的 `我的 ｜ 发现` 滑槽在推入页底下，退回来仍亮 `我的`（同「从链接安装」，#624）
/// - 装完：整叠滑回 `我的` 原来那一行，底部居中那一窗是 `我的` 这一面那一窗（`PasteInstall` 经 `layers` 交来的 `onDone`），
///   表格重扫、新装的出现在列表里；不跳到新装的那一行——人是从原来那一行进来的，回到它
/// - 推入要在点击处理里直接调（`openRepo`）：入口从这一次点击记下，返回时焦点还给它
import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import type { McpRow } from "../types.ts";
import type { InstallContext } from "./DiscoverFlow.tsx";
import type { InstalledNotice } from "./InstalledToast.tsx";
import type { MarketService } from "./service.ts";
import { useLayerStack } from "./useLayerStack.tsx";

export interface RepoFlowHandle {
  /// 推入这个仓库（`owner/repo`）的合集页
  openRepo: (repo: string) => void;
  /// 推入这个 MCP 服务的介绍页（MCP `我的` 抽屉里的 `来自 owner ›`，#712）：同一叠，`安装` 往上推安装页
  openMcp: (item: McpRow) => void;
  /// 整叠当场拿掉（另开存放位置页、从链接安装之前：同一面的推入页同一时刻只开一处）
  closeRepo: () => void;
}

export interface RepoFlowProps {
  ref?: Ref<RepoFlowHandle>;
  context: InstallContext;
  /// 装上、撤销之后加一：合集页重取 `✓ 已安装`
  reloadKey: number;
  /// 装上了：`我的` 这一面底部居中那一窗
  onDone: (notice: InstalledNotice) => void;
  /// 这一叠开着没有（盖着表格：筛选框、表格的快捷键不归页面）：变了报一次
  onOpen?: (open: boolean) => void;
  service?: MarketService;
}

export function RepoFlow({ ref, context, reloadKey, onDone, onOpen, service }: RepoFlowProps) {
  const stack = useLayerStack({ context, reloadKey, onDone, service });
  const { push, clear } = stack;
  useImperativeHandle(
    ref,
    () => ({
      openRepo: (repo) => push({ kind: "collection", repo, seed: null }),
      openMcp: (item) => push({ kind: "mcpIntro", item }),
      closeRepo: clear,
    }),
    [push, clear],
  );
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  useEffect(() => onOpenRef.current?.(stack.open), [stack.open]);
  return <>{stack.layers}</>;
}
