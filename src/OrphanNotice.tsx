import { t, tn } from "./i18n.ts";
import { NoticePanel, type NoticeSlot } from "./ui/index.ts";

/// 失效链接的提示（2026-09-27 产品负责人：孤链散在表里没有提示；提示条能关掉就找不回入口）：
/// 当前范围里有原件已不在的失效链接时，表格上方一块灰面板：一句现状 + `只看这些` + `全部清除`。
/// **不能关**：它说的是眼下的问题，不是教一次就够的新手提示——让它消失的办法就是把链接清掉。
/// 与模型页「路由没在跑」同一种（2026-10-03 产品负责人，画板 HqfEseaJe9ti6mhk4wjLv4：不能关的提示全应用只有灰面板这一种）。
/// 2026-10-09 #418：不再单独常驻在最上面，进表格上方的队（带 `!`、排在最前），始终一行——主句只说几条失效链接，
/// 几个 skill 的原件不在了进悬停。页面层组件：清除与筛选的状态、排队归 SkillsTab

export interface OrphanNoticeProps extends Partial<NoticeSlot> {
  /// 原件已不在的 skill 个数（孤链行数）
  skills: number;
  /// 失效链接条数（一个 skill 在几个 agent 里各有一条）
  links: number;
  /// 表格此刻只列孤链行
  only: boolean;
  onToggleOnly: () => void;
  /// `at`：被按下的键（结果浮在它下面）
  onClearAll: (at: HTMLElement | null) => void;
}

export function OrphanNotice({
  skills,
  links,
  only,
  onToggleOnly,
  onClearAll,
  ...slot
}: OrphanNoticeProps) {
  /// `全部清除` 这颗键：结果锚在它下面（灰面板键的公开钩子 data-hint-action；不另包一层——
  /// 宿主据灰面板根上的 `data-hint="open"` 让间距，多包一层就认不到了）
  const clearKey = () =>
    document.querySelector<HTMLElement>(
      `[data-hint-action="${t("skills.orphan.clearAll")}"] button`,
    );
  // 读屏：带 `!` 的灰面板自带 role="status"；压在队里下面时由队位的读屏区念（NoticeQueueLive）
  return (
    <NoticePanel
      scope="section"
      open={slot.open ?? true}
      stacked={slot.stacked}
      swap={slot.swap}
      queueKey={slot.queueKey}
      quiet={slot.quiet}
      flush
      oneLine
      message={tn("skills.orphan.notice", links)}
      tip={tn("skills.orphan.noticeTip", skills)}
      action={{
        label: only ? t("skills.orphan.showAll") : t("skills.orphan.onlyThese"),
        onClick: onToggleOnly,
      }}
      secondary={{ label: t("skills.orphan.clearAll"), onClick: () => onClearAll(clearKey()) }}
    />
  );
}
