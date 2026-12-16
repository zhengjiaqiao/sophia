import type { ReactNode } from "react";
import { IconTriangleAlert } from "./icons.tsx";

/// 风险提醒（DESIGN-components「风险提醒 `RiskNote`」）：句首红三角（`IconTriangleAlert` 14，`bad`）+ 一句正文色的话，
/// 说一件会带来后果、灰字容易被略过的事——MCP 提交状态浮层里的「包含 API Key，会随仓库提交」（#495）、
/// 安装页的「已经有 pdf，内容不同，将被覆盖」（#511）。字号随所在处，外距归所在的页。
/// 默认排进句子里（行内）；`block` 时独占一行（菜单顶上的提示段 `Menu notice`、菜单项副行）。三角后 4；
/// 在菜单提示段里 8，同项里图标后的间距，字与项的名字同一条左沿（#675）
export function RiskNote({ children, block = false }: { children: ReactNode; block?: boolean }) {
  return (
    <span className={block ? "ss-risk ss-risk--block" : "ss-risk"}>
      <IconTriangleAlert size={14} className="ss-risk__mark" />
      <span>{children}</span>
    </span>
  );
}
