/// 发布者头像（DESIGN「发现与安装 › 卡里三行」）：16px、GitHub 主头像原色、圆角 4；
/// 取不到（离线、国内加载另议 #315）换成首字母方块（同 agent 图标降级的那个）
import { useState } from "react";
import { AgentIcon } from "../ui";

export function ownerAvatarUrl(owner: string): string {
  return `https://avatars.githubusercontent.com/${encodeURIComponent(owner)}?s=32`;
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
