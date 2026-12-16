/// WorkBuddy 的第三方模型（spec #247「四」、#266）：模型页那一行的纯逻辑。纯函数，tests 直接测。
///
/// 和 Codex、Claude 一样经本机路由转接；Sophia 往 `~/.workbuddy/models.json` 写指向路由的条目，WorkBuddy 自动重读，
/// 所以这一行没有「重启生效」。官方模型它自己管，只能看（选模型浮层里官方组置灰）。
import { t } from "./i18n.ts";
import { enableNeedsModels } from "./modelsView.ts";
import type { SwitchTip } from "./modelsView.ts";
import { listCounts, thirdPartyCount } from "./pickView.ts";
import type { AgentState } from "./shell/agentRegistry.ts";
import { workbuddyGateway } from "./types.ts";
import type { WorkBuddyGatewayView } from "./types.ts";

/// 注册表只读状态里的 WorkBuddy 那一份；状态还没读回来、或本机不支持是 null
export const workbuddyOf = (s: AgentState): WorkBuddyGatewayView | null =>
  s.gateway === null ? null : workbuddyGateway(s.gateway);

/// 那一行的第二行（R5）：按提供商计数 `官方 4 · Kimi 2 · DeepSeek 1`（自带的算官方；开着关着同一句，关着由行变淡；
/// 只有自带的也照写 `官方 4`）
export function workbuddyListStatus(s: AgentState): string {
  const view = workbuddyOf(s);
  if (view === null) return "";
  return listCounts(view.models);
}

/// 开关按不动的原因（能按为 null）。开着时永远能关；关着时：models.json 读不懂 > 一个模型都没选
export function workbuddySwitchReason(view: WorkBuddyGatewayView): string | null {
  if (view.enabled) return null;
  if (view.conflict) return view.conflict;
  if (thirdPartyCount(view.models) === 0) return enableNeedsModels();
  return null;
}

/// 开关的提示框：拨下去会怎样（不用重启 WorkBuddy），打开前再说 Sophia 要开着
export const workbuddySwitchTip = (on: boolean): SwitchTip => ({
  main: on ? t("models.workbuddy.switchOnTip") : t("models.workbuddy.switchOffTip"),
  detail: null,
});

/// 拨开关那一格的两句：写的时候（过了 0.3 秒门槛原位刻度旁）、没成（灰面板的主句）
export const workbuddySwitchText = (next: boolean): { busy: string; failed: string } =>
  next
    ? { busy: t("models.workbuddy.switching"), failed: t("models.workbuddy.switchFailed") }
    : {
        busy: t("models.workbuddy.switchingBack"),
        failed: t("models.workbuddy.switchBackFailed"),
      };

/// 行下一块说明（没有键）：开着、用户自带的可用模型名单挡住了 Sophia 加的模型（不替用户改名单）。没有为 null
export function workbuddyAllowListNote(
  view: WorkBuddyGatewayView,
): { message: string; reason: string } | null {
  if (!view.enabled || !view.workbuddy.hiddenByAllowList) return null;
  return {
    message: t("models.workbuddy.allowListHides"),
    reason: t("models.workbuddy.allowListReason"),
  };
}

/// 行下的待办条：开着、文件里却没有 Sophia 的条目了（被删除、被改动）+ `修复`；文件读不懂时主句换成那一种，
/// 哪份文件、哪里读不懂进左端的「!」（#447 U08-05）；没有原文（读不出）时那一句跟在后面。没有为 null
export function workbuddyTodo(view: WorkBuddyGatewayView): {
  message: string;
  reason: string | null;
  technical: string | null;
  label: string;
  busy: string;
  tip: string;
} | null {
  if (!view.enabled || view.workbuddy.written) return null;
  const { fileIssue: issue, fileIssueDetail: detail } = view.workbuddy;
  return {
    message: issue ? t("models.workbuddy.fileBroken") : t("models.todo.drift"),
    reason: (!detail && issue) || null,
    technical: detail || null,
    label: t("models.issue.rewrite"),
    busy: t("models.todo.rewriting"),
    tip: t("models.issue.rewriteTipWorkBuddy"),
  };
}
