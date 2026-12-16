import { ClaudeListControls, ClaudeRowTodos } from "../claudeControls.tsx";
import { claudeListStatus, claudeModelsName, claudeOf, claudeTradeoff } from "../claudeView.ts";
import { CodexListControls, CodexRowTodos } from "../codexControls.tsx";
import { t } from "../i18n.ts";
import { codexListStatus, modeNote, portMovedNote, quotaNote } from "../modelsView.ts";
import { agentInstalled } from "../pickView.ts";
import { TrayClaudeModels, TrayThirdPartyModels } from "../TrayModelsRow.tsx";
import { gatewayOn } from "../types.ts";
import { WorkBuddyListControls, WorkBuddyRowTodos } from "../workbuddyControls.tsx";
import { workbuddyListStatus } from "../workbuddyView.ts";
import type { AgentEntry } from "./agentRegistry.ts";

/// agent 注册表（扩展点，见 agentRegistry.ts）：模型页的行、托盘面板 `第三方模型` 段的行都从这里生成。
/// - Codex：`第三方模型`（模型页一行、托盘一行；只在 macOS 上、装了 Codex 才有）
/// - Claude（id `claude-code`，网关的家 `claude`）：`第三方模型`（桌面应用；模型页一行、托盘一行；只在 macOS 上、
///   装了桌面应用才有——没装的不再列出灰开关，#259）
/// 用量不在这张表里：它有自己的一页（侧栏「用量」⌘4），托盘的 `用量` 段按用量视图画（菜单栏上那两项，#313 R38）
/// - WorkBuddy：`第三方模型`（模型页一行；只在 macOS 上、装了 WorkBuddy 才有；改了它自动重读，没有重启键）
/// 能接第三方模型的 agent 在后端也有一张表（core `model_providers::picks::MODEL_AGENTS`）：加一个 agent
/// ＝两边各加一行

export const AGENTS: ReadonlyArray<AgentEntry> = [
  {
    id: "codex",
    name: "Codex",
    gateway: "codex",
    available: (s) => s.modelsSupported,
    indicator: (s) => gatewayOn(s.gateway, "codex"),
    sections: [
      {
        id: "third-party-models",
        get title() {
          return t("shell.agents.thirdPartyModels");
        },
        available: (s) => agentInstalled(s.gateway, s.modelsSupported, "codex"),
        listRow: {
          status: codexListStatus,
          note: (s) =>
            s.gateway === null
              ? null
              : (portMovedNote(s.gateway, "codex") ??
                quotaNote(s.gateway, s.usage) ??
                modeNote(s.gateway)),
          Controls: CodexListControls,
          Todos: CodexRowTodos,
        },
        trayRow: TrayThirdPartyModels,
      },
    ],
  },
  {
    // id 仍是 `claude-code`（与用量的 agent 同一个 id），第三方模型读网关状态里的家 `claude`（spec R45）
    id: "claude-code",
    name: "Claude",
    // 模型页与托盘 `第三方模型` 段里的名字（这一行只改桌面应用）；用量里的 `Claude` 由用量视图给
    modelsName: claudeModelsName,
    gateway: "claude",
    available: (s) => s.modelsSupported,
    indicator: (s) => gatewayOn(s.gateway, "claude"),
    sections: [
      {
        id: "third-party-models",
        get title() {
          return t("shell.agents.thirdPartyModels");
        },
        available: (s) => agentInstalled(s.gateway, s.modelsSupported, "claude"),
        listRow: {
          status: claudeListStatus,
          note: (s) => {
            const view = claudeOf(s);
            if (view === null || s.gateway === null) return null;
            return portMovedNote(s.gateway, "claude") ?? (view.enabled ? claudeTradeoff() : null);
          },
          Controls: ClaudeListControls,
          Todos: ClaudeRowTodos,
        },
        trayRow: TrayClaudeModels,
      },
    ],
  },
  {
    // WorkBuddy（#266）：只有 `第三方模型`，模型页一行；装了才有。没有托盘行（托盘不出这一行，DESIGN「模型」）
    id: "workbuddy",
    name: "WorkBuddy",
    gateway: "workbuddy",
    available: (s) => agentInstalled(s.gateway, s.modelsSupported, "workbuddy"),
    indicator: (s) => gatewayOn(s.gateway, "workbuddy"),
    sections: [
      {
        id: "third-party-models",
        get title() {
          return t("shell.agents.thirdPartyModels");
        },
        listRow: {
          status: workbuddyListStatus,
          Controls: WorkBuddyListControls,
          Todos: WorkBuddyRowTodos,
        },
      },
    ],
  },
];
