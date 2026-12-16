import type { TrayHost } from "../shell/agentRegistry.ts";
import type { UsageItemView } from "../types.ts";
import { AgentIcon } from "../ui/index.ts";
import { UsageWindows, useClaudeConnect, useUsageRetry } from "./UsageWindows.tsx";

/// 托盘面板 `用量` 段里的一块（DESIGN「托盘面板」「用量 › 托盘」；#313 R38）：菜单栏上那两项（agent 或模型提供商）
/// 每项一块（同一个 agent 登着几个账号就几块，#606）。块头 16px 标志 + 名字（13 / 600）+ 贴右沿 `N 分钟前更新`，
/// 块头下一行账号与来源「邮箱 · 来自 Claude Code」，
/// 下面窗口全列（与用量页读数卡共用 UsageWindows，两行版式）。外框样式在 TrayPanel.css。
/// 原因行右端的「再试一次」跑完先经面板重读用量视图，再收回「正在读取」。读不到新数时读数、条与小脸调淡（同用量页）。
/// Claude 命令行没登录、走 API Key 时有「登录 Claude Code」（#608）：键在句子右端、键面短名「登录」，下一行说会用哪个账号（#618）
export function UsageTrayBlock({ usage, tray }: { usage: UsageItemView; tray: TrayHost }) {
  const { retry, retrying } = useUsageRetry(tray.rereadUsage);
  // 托盘里点不成（命令本身失败）不另外报：原因行照旧，再点一次即可
  const connect = useClaudeConnect(tray.rereadUsage);
  return (
    <section className="tray__block" aria-label={usage.name}>
      <div className="tray__head">
        <AgentIcon id={usage.brand} name={usage.name} size={16} />
        <span className="tray__name">{usage.name}</span>
        {/* 名字后一段弱字（读数是多久前的），不是控件 */}
        {usage.updatedText ? <span className="tray__head-note">{usage.updatedText}</span> : null}
      </div>
      {/* 账号与来源（#606 画板 7B）：块头下一行，与名字左对齐，字号同块头的时间 */}
      {usage.accountText ? <p className="tray__account">{usage.accountText}</p> : null}
      <div className={`tray__usage${usage.dim ? " is-dim" : ""}`}>
        <UsageWindows
          usage={usage}
          stacked
          retrying={retrying(usage.key)}
          onRetry={() => void retry(usage.key)}
          connect={connect}
        />
      </div>
    </section>
  );
}
