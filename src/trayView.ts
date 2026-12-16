/// 菜单栏面板要显示什么（DESIGN「托盘面板」，画板 VhQmpe8EWrcGTUXGD3jXoP「用量与托盘」）。纯函数，tests/tray-view.test.ts 直接测。
///
/// 面板分两段（2026-10-08 #313 R38，取代「一个 agent 一块、块内用量与第三方模型各一行」）：
/// - 上段 `用量`：只放菜单栏上那两项（agent 或模型提供商，用量视图里 `inMenuBar` 的），每项一块、窗口全列；
///   末尾一行 `查看全部用量`，右侧 `还有 N 项 ›`（没进菜单栏的项数）。用量的项不是 agent，不走注册表
/// - 下段 `第三方模型`：每个能接第三方模型的 agent 一行开关，从外壳的 agent 注册表生成（`src/shell/agents.tsx`，
///   与模型页同一份名单与顺序），与用量选了哪两项无关
/// 能力行的文案与判断一律取自 modelsView，面板与模型页说同一句话。
import type { ComponentType } from "react";
import { availableSections, modelsNameOf } from "./shell/agentRegistry.ts";
import type { AgentEntry, AgentState, TrayRowProps } from "./shell/agentRegistry.ts";
import { claudeKeyKind, claudeSwitchReason } from "./claudeView.ts";
import type { ClaudeKeyKind } from "./claudeView.ts";
import {
  codexKeyKind,
  codexSwitchOn,
  routerUnavailable,
  switchDisabledReason,
} from "./modelsView.ts";
import { reasonBeyond } from "./backendError.ts";
import type {
  ClaudeGatewayView,
  GatewayState,
  GatewayUnreadable,
  UsageItemView,
  UsageView,
} from "./types.ts";

export { launchTimeout, launchTip, restartConsequence, restartTip } from "./modelsView.ts";

// ===== 上段 `用量`：菜单栏上那两项 =====

export interface TrayUsage {
  /// 选进菜单栏的项（最多 2 项，后端按页面顺序排好），每项一块
  items: UsageItemView[];
  /// 没选进菜单栏的项数：`查看全部用量` 右侧的 `还有 N 项 ›`；0 不写
  rest: number;
}

/// 用量视图 → 上段。用量还没读回来、或这台机器一项用量都没有：整段不出（连同下面那道分隔线）。
/// 一项都没选进菜单栏时只剩 `查看全部用量` 一行
export function trayUsage(usage: UsageView | null): TrayUsage | null {
  if (usage === null || usage.items.length === 0) return null;
  const items = usage.items.filter((item) => item.inMenuBar);
  return { items, rest: usage.items.length - items.length };
}

// ===== 下段 `第三方模型`：从 agent 注册表生成 =====

/// 下段的一行：一个 agent 的一节（带 `trayRow` 画法的那一节，今天只有 `第三方模型`）
export interface TrayModelRow {
  /// 稳定的键：agent id + 节 id
  key: string;
  /// 这一行是哪个 agent（注册表的 id，`AgentIcon` 按它取图标）
  agent: string;
  /// 行名：这一家在模型页里的名字（`Codex`、`Claude 桌面应用`）
  name: string;
  /// 节名（`第三方模型`）：开关的读屏名用
  title: string;
  Row: ComponentType<TrayRowProps>;
}

/// 注册表 → 下段的行。行的画法就在注册表的节上（`trayRow`），面板不认得具体哪一节。此刻可用的 agent、
/// 此刻可用的节才成行（节级 `available`：没装 Claude 桌面应用就没有那一行）；没有 `trayRow` 的节不进托盘（WorkBuddy）
export function trayModelRows(registry: ReadonlyArray<AgentEntry>, s: AgentState): TrayModelRow[] {
  return registry
    .filter((agent) => agent.available(s) === true)
    .flatMap((agent) =>
      availableSections(agent, s).flatMap((section) =>
        section.trayRow
          ? [
              {
                key: `${agent.id}:${section.id}`,
                agent: agent.id,
                name: modelsNameOf(agent),
                title: section.title,
                Row: section.trayRow,
              },
            ]
          : [],
      ),
    );
}

/// 面板手里的模型状态与用量视图 → 注册表的只读状态（支不支持第三方模型＝后端说的 `supported`）。
/// `unreadable`：模型状态整个读不回来（命令本身失败；不支持的系统上命令不会失败）
export const trayAgentState = (
  state: GatewayState | null,
  usage: UsageView | null = null,
  unreadable: GatewayUnreadable | null = null,
): AgentState => ({
  gateway: state,
  modelsSupported: state ? state.supported : null,
  usage,
  gatewayError: state === null ? unreadable : null,
});

/// `第三方模型` 段名下那一行（#472 Q3，DESIGN「托盘面板」）：影响每一家的事，一句灰字 + 一颗键，在各家那几行之上。
/// - `unreadable` 状态整个读不回来：这一段照样在（不然开关整段消失，看着像没这功能），`无法读取状态` + `打开 Sophia`
///   （到模型页，那里说原因、给修复的键）
/// - `router` 有一家开着而路由没在跑：`无法连接第三方模型`（同模型页）+ `重启`（重新接上路由）
/// 有新版本托盘里不表示（侧栏的更新键与设置「关于」说）。没有为 null
export type TrayModelsNotice = "unreadable" | "router";
export function trayModelsNotice(s: AgentState): TrayModelsNotice | null {
  if (s.gateway === null) return s.gatewayError ? "unreadable" : null;
  return routerUnavailable(s.gateway) ? "router" : null;
}

// ===== Codex 那一行（`第三方模型` 段） =====

export interface TrayToggle {
  /// 开关现在开着没有
  on: boolean;
  /// 按不动的原因；能按则为 null。禁用必须同时说原因（进开关的提示框）
  disabledReason: string | null;
}

export interface TrayRow {
  toggle: TrayToggle;
  /// 「重启生效」键：按钮即状态，只在改动等着生效时出现。启用和停用都算——
  /// 停用之后 Codex 的列表同样要重启才会变回去
  showRestart: boolean;
  /// 「启动 Codex」：开着、Codex 桌面应用没在跑（与 Codex 页同一规则，`showLaunchKey`）
  showLaunch: boolean;
}

export function trayRow(state: GatewayState): TrayRow {
  // 与 Codex 页同一个判断（modelsView）：开着时永远能关；两颗键占同一位
  const key = codexKeyKind(state, { kind: "idle" });
  return {
    toggle: { on: codexSwitchOn(state), disabledReason: switchDisabledReason(state) },
    showRestart: key === "restart",
    showLaunch: key === "launch",
  };
}

// ===== Claude 桌面应用那一行（`第三方模型` 段）（spec 2026-09-29 R44；DESIGN「托盘面板」「Claude 的页：桌面应用」） =====
//
// 判断与文案（开关提示框、重启确认正文、键的提示框、拨开关的两句）取自 claudeView：与 Claude 的页、列表行说同一句话

export interface TrayClaudeRow {
  toggle: TrayToggle;
  /// 开关左边 12 那一位：`restart` / `launch`（托盘键上写 `重启` / `启动`，同一位、不同时出现，`restart` 优先）；没有是 null
  key: ClaudeKeyKind | null;
  /// 开着：第二行灰字 `账号里的对话暂时看不到`（代价写在明处）
  cost: boolean;
}

export function trayClaudeRow(view: ClaudeGatewayView): TrayClaudeRow {
  return {
    // 按不动时说「怎么办」；别家配置在生效时说去模型页接管（托盘里「进去」指代不清）
    toggle: { on: view.enabled, disabledReason: claudeSwitchReason(view, "tray") },
    key: claudeKeyKind(view),
    cost: view.enabled,
  };
}

/// 灰面板那一句交给读屏区时的写法：主句 · 原因；原因与主句一样时只念主句（同灰面板本身的去重）
export function sayNotice(message: string, reason: string): string {
  const why = reasonBeyond(message, reason);
  return why ? `${message} · ${why}` : message;
}
