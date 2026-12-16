/// 发布者头像（DESIGN「发现与安装 › 卡里三行」）：16px、GitHub 主头像原色、圆角 4；
/// 取不到（离线、账号不存在、国内加载另议 #315）换成首字母方块（同 agent 图标降级的那个）。
/// 发现页的卡与合集页、「我的」的来源单子与抽屉来源行（#708）共用。
/// 只发给 GitHub、不带 referrer；不带 cookie：页面跨站请求 github.com，那几个 cookie 都是 SameSite=Lax，子资源请求不带
import { useState } from "react";
import { AgentIcon } from "../ui/index.ts";
import "./OwnerAvatar.css";

/// `github.com/<名字>.png` 先查账号再跳到 `avatars.githubusercontent.com/u/<id>`，个人与组织都是真头像，
/// 不存在的账号 404（走首字母方块）。#708 前用的 `avatars.githubusercontent.com/<名字>` 对组织账号
/// （anthropics、microsoft、github……）一律给默认章鱼猫，与不存在的账号是同一张图（2026-12-16 实测）
export function ownerAvatarUrl(owner: string): string {
  return `https://github.com/${encodeURIComponent(owner)}.png?size=32`;
}

export function OwnerAvatar({ owner }: { owner: string }) {
  // 记的是哪个 owner 失败了：换了 owner 自然重试
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === owner) {
    // id 不是任何 agent，AgentIcon 走首字母方块的降级
    return <AgentIcon id={`owner:${owner}`} name={owner} size={16} />;
  }
  return (
    <img
      className="dsc-avatar"
      src={ownerAvatarUrl(owner)}
      width={16}
      height={16}
      alt=""
      aria-hidden="true"
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(owner)}
    />
  );
}
