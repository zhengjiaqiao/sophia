import type { MouseEvent, ReactNode } from "react";
import { IconChevronDown } from "./icons.tsx";

/// 整句键（DESIGN-components「拉手」句末补充式、「按钮」默认键的例外）：一句灰字 + 6 + 线形箭头，整句一颗键，
/// 不画键面、不抬起。长相与提示队列的 `还有 N 条 ˅`、设置的 `未安装的 N 个 ›` 是同一种（14 `ink-mute`，
/// 悬停 / 键盘焦点转 `ink`），样式与 `.ss-noticequeue__key` 共用一条规则，不另写一份。
///
/// 箭头是抽屉拉手那一枚（`IconChevronDown`），按 `glyph` 定朝向、不转动：
/// - `forward` ›（默认）：在 Sophia 里是「跳到别处」（托盘 `还有 N 项 ›` 去用量页），点了推入另一页——
///   发现页节头的 `全部 ›`（2026-12-04 #658）、Skills 抽屉来历行的 `来自 owner/repo ›`（推入合集页，#703；
///   放在 13 号的来历一句里，给 `inline`）
/// - `down` ˅ / `up` ˄：原位显示其余的 `其余 N 个 ˅`、收回的 `收起 ˄`——合集页的长节（#651）、修改生效范围的
///   去处列表（#663）。一颗键两种状态，调用方给 `expanded` 与 `controls`
export interface SentenceKeyProps {
  children: ReactNode;
  /// 拿得到这颗键（收起时量它在视口里的位置、把焦点放回它上面）
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  /// 读屏名：可见的字只说「全部」，读屏要说全是什么的全部（`查看全部近一周热门`）；须含可见的字
  ariaLabel?: string;
  glyph?: "forward" | "down" | "up";
  /// 原位开合的那一种：`aria-expanded`
  expanded?: boolean;
  /// 原位开合的那一种：`aria-controls` 指向它开合的列表
  controls?: string;
  /// 放在一句话里（抽屉来历行的 `来自 owner/repo ›`）：字号、行高随那一句，不取单独放时的 14（同句后浅键，#679）
  inline?: boolean;
}

export function SentenceKey({
  children,
  onClick,
  ariaLabel,
  glyph = "forward",
  expanded,
  controls,
  inline = false,
}: SentenceKeyProps) {
  return (
    <button
      type="button"
      className={inline ? "ss-sentencekey ss-sentencekey--inline" : "ss-sentencekey"}
      aria-label={ariaLabel}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onClick}
    >
      {children}
      <IconChevronDown className={`ss-sentencekey__glyph is-${glyph}`} />
    </button>
  );
}
