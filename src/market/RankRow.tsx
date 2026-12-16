/// 榜单行（DESIGN-components「榜单行」，2026-10-09 R44、R45）：完整榜单与搜索结果的一行。
/// 名次 ｜ 名字 + 一行说明 + 来历 ｜ 读数 + 单位 ｜ 动作；整行可点，回车 / 空格打开，上下键在行间移动。
/// 搜索结果没有名次列（不给 `rank`）。动作列里的点击不算点行。
/// 读屏结构同「整张卡可点的入口卡」：一颗透明、盖满整行（连同左右外扩 8 的行带）的键（读屏名＝名字 + 来历）
/// 与动作列的键做兄弟元素；键盘焦点到它时整行出行带（同表格行）
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { Tooltip, TruncTip } from "../ui/index.ts";

export interface RankRowProps {
  /// 名次（从 1 起）；不给＝没有名次列（搜索结果）
  rank?: number;
  name: string;
  /// 已安装：名字退到 `ink-mute`
  installed?: boolean;
  /// 一行说明（14 ink-faint，截断处悬停补到 8 行，全文在点进的介绍页）；空着不占位
  desc?: string | null;
  /// 来历一行的头像（`OwnerAvatar` 等）
  avatar?: ReactNode;
  /// 来历文字（13 ink-faint）；窄时它先省略
  meta?: string | null;
  /// 来历后面的标识（MCP 的 `要填密钥`）：前面有 ` · `，窄时发布方先省略、它不缩（同 `RepoCard`）
  badge?: ReactNode;
  /// 读数与它下面的单位；`tip` 悬停出（多个 skill 的 `其中安装最多的一个`）；不给＝没有读数格（MCP 搜索结果）
  figure?: { value: string; unit: string; tip?: string };
  /// 动作列：`安装` 键或 `InstalledMark`
  action?: ReactNode;
  onOpen: () => void;
  /// 整行键的读屏名：名字 + 来历（`rowLabel`）；默认是名字
  label?: string;
}

/// 前三名名次用 `ink`，其余 `ink-faint`
export const TOP_RANKS = 3;

/// 整行键（每行一颗）：上下键在它们之间移动
const OPEN = ".dsc-rank__open";

/// 上下键在行间移动；回车 / 空格是整行键自己的点击
/// 能移动的范围由调用方在容器上标 `data-rank-scope`（MCP 搜索分几节、每节一个 list，上下键要跨得过节）；
/// 没标就退回所在的 list
function rowKeys(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const scope =
    event.currentTarget.closest("[data-rank-scope]") ??
    event.currentTarget.closest('[role="list"]');
  const rows = Array.from(scope?.querySelectorAll<HTMLElement>(OPEN) ?? []);
  const next = rows[rows.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

export function RankRow({
  rank,
  name,
  installed = false,
  desc,
  avatar,
  meta,
  badge,
  figure,
  action,
  onOpen,
  label,
}: RankRowProps) {
  // 说明、读数浮在整行键上面才接得到悬停提示；点它们同点行，所以点击由行接（动作列之外）
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest(".dsc-rank__action")) return;
    onOpen();
  };
  const classes = ["dsc-rank"];
  if (rank === undefined) classes.push("dsc-rank--bare");
  if (!figure) classes.push("dsc-rank--nofigure");
  return (
    <div role="listitem" className={classes.join(" ")} onClick={onClick}>
      <button
        type="button"
        className="dsc-rank__open"
        aria-label={label ?? name}
        onKeyDown={rowKeys}
      />
      {rank !== undefined ? (
        <span className={rank <= TOP_RANKS ? "dsc-rank__no is-top" : "dsc-rank__no"}>{rank}</span>
      ) : null}
      <span className="dsc-rank__main">
        <span className={installed ? "dsc-rank__name is-installed" : "dsc-rank__name"}>{name}</span>
        {desc ? (
          <TruncTip content={desc} fit="grow">
            <span className="dsc-rank__desc">{desc}</span>
          </TruncTip>
        ) : null}
        {avatar || meta || badge ? (
          <span className="dsc-rank__meta">
            {avatar}
            {meta || badge ? (
              <span className="dsc-rank__origin">
                {meta ? <span className="dsc-rank__lead">{meta}</span> : null}
                {badge ? (
                  <>
                    {meta ? <span className="dsc-rank__sep">{" · "}</span> : null}
                    <span className="dsc-rank__badge">{badge}</span>
                  </>
                ) : null}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      {figure ? (
        <span className="dsc-rank__figure">
          {figure.tip ? (
            <Tooltip content={figure.tip} focusable>
              <span className="dsc-rank__value">{figure.value}</span>
            </Tooltip>
          ) : (
            <span className="dsc-rank__value">{figure.value}</span>
          )}
          <span className="dsc-rank__unit">{figure.unit}</span>
        </span>
      ) : null}
      <span className="dsc-rank__action">{action}</span>
    </div>
  );
}
