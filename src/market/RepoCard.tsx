/// 线框卡（DESIGN「发现与安装 › 卡里三行」，2026-10-09 R39–R42、R53–R54）：skill 货架一个仓库一张，MCP 一个服务一张（#695）。
/// 名字 + 右端 `安装` / `✓ 已安装` ｜ 说明（两行截断）｜ 头像 + 来历（+ 标识）。点卡（键之外）打开。
/// 读屏结构照 DESIGN-components「整张卡可点的入口卡」：一颗透明、盖满整卡的键（读屏名＝名字 + 来历）与卡里的
/// `安装` 键做兄弟元素，不把键套在 `role=button` 里；焦点环画在整卡键上（全局 1px accent、偏移 2、圆角随卡）
import { useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { Tooltip } from "../ui/index.ts";

export interface RepoCardProps {
  /// skill：`owner/repo`（很多仓库都叫 skills，只写仓库名分不出）；MCP：服务名
  name: string;
  /// 已安装：名字退到 `ink-mute`
  installed?: boolean;
  /// 右端：`安装` 键或 `InstalledMark`
  action: ReactNode;
  /// 说明（两行截断，截断处悬停补到 8 行，全文在点进的介绍页）；空着不占位
  desc?: string | null;
  /// 头像（`OwnerAvatar`）
  avatar: ReactNode;
  /// 来历文字（skill：`官方 · 19 个 skill`，不含热度；MCP：发布方）
  lead?: string;
  /// 热度（`近一周 9.9 万人安装`）；没有热度的卡（MCP）不给，也不画它前面的 ` · `
  heat?: string;
  /// 热度悬停说的（多个 skill 的 `其中安装最多的一个`）
  heatTip?: string;
  /// 来历后面的标识（MCP 的 `要填密钥`）：前面有 ` · `，窄时发布方先省略、它不缩
  badge?: ReactNode;
  /// 整卡键的读屏名：名字 + 来历（`rowLabel`）；不给是名字
  label?: string;
  onOpen: () => void;
}

/// 说明放不下两行时才出提示（提示框最多 8 行，DESIGN-components「提示框」）：量的是行数（高度），不是宽度，所以不用 `TruncTip`
function ClampedDesc({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);
  return (
    <Tooltip content={clamped ? text : undefined} fit="grow">
      <span ref={ref} className="dsc-card__desc">
        {text}
      </span>
    </Tooltip>
  );
}

export function RepoCard({
  name,
  installed = false,
  action,
  desc,
  avatar,
  lead,
  heat,
  heatTip,
  badge,
  label,
  onOpen,
}: RepoCardProps) {
  // 卡上的字（说明、热度）浮在整卡键上面才接得到悬停提示；点它们同点卡，所以点击由卡接（键之外）
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest(".dsc-card__action")) return;
    onOpen();
  };
  const heatEl = heat ? <span className="dsc-card__heat">{heat}</span> : null;
  return (
    <div role="listitem" className="dsc-card" onClick={onClick}>
      <button type="button" className="dsc-card__open" aria-label={label ?? name} />
      <span className="dsc-card__head">
        <span className={installed ? "dsc-card__name is-installed" : "dsc-card__name"}>{name}</span>
        <span className="dsc-card__action">{action}</span>
      </span>
      {desc ? <ClampedDesc text={desc} /> : null}
      <span className="dsc-card__meta">
        {avatar}
        <span className="dsc-card__origin">
          {lead ? <span className="dsc-card__lead">{lead}</span> : null}
          {heatEl ? (
            <>
              {lead ? <span className="dsc-card__sep">{" · "}</span> : null}
              {heatTip ? (
                <Tooltip content={heatTip} focusable fit="shrink">
                  {heatEl}
                </Tooltip>
              ) : (
                heatEl
              )}
            </>
          ) : null}
          {badge ? (
            <>
              {lead || heatEl ? <span className="dsc-card__sep">{" · "}</span> : null}
              <span className="dsc-card__badge">{badge}</span>
            </>
          ) : null}
        </span>
      </span>
    </div>
  );
}
