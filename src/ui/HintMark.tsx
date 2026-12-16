import type { ReactNode } from "react";
import { Button } from "./Button.tsx";
import { HoverCard } from "./HoverCard.tsx";
import { IconFolderGit, IconTriangleAlert } from "./icons.tsx";
import { Tooltip } from "./Tooltip.tsx";

/// 说明记号键（2026-10-12 #498 产品负责人：「下面的提示文案，可以都变成悬浮文案」「现在用户更不会看，灰色且很长，
/// 反而异常图标更会看」）：一枚图标键，停上去（或键盘停够了）出提示框，按下当即钉出（同「按下即说」，`Tooltip explain`）；
/// 提示框是纯文字、一条一行，没有复制——技术原文用 `Details`（悬浮卡 + `复制详情`），这里说的是给人看的风险与影响。
///
/// - `warn`：小三角警示（`IconTriangleAlert`），`bad` 红（同 MCP 提交状态浮层的风险提醒，#495）——冲突与风险，属「要你注意」
///   （会被替换、有 agent 会失去它、API Key 会随仓库提交）。同一个三角也是出错、技术原文的「!」（`Details`，#513：异常记号全应用一种）；这颗键的提示框是给人看的影响，不是原文
/// - `git`：带分叉的文件夹（`IconFolderGit`，lucide `folder-git-2`），`ink-mute`，悬停转 `ink`
///
/// 20 见方、14 图形，无边无底（同图标键）；手放上去 `hairline` 底（放它的行悬停时已是 `surface`）。
/// 可带一个短词（`label`，13 号，紧跟图形；正文色 `ink`，红色只上小三角（2026-11-14 #633 产品负责人：别处的警示都是红色警示符 + 黑字，统一；
/// 取代 2026-10-12「警示图标加红色字更好」）；
/// 修改生效范围里只有 `warn` 带，git 记号只留图标）：
/// 短词与图形是同一颗键、同一个命中区，点短词也钉出提示框。读屏名仍是这几句（完整句子），短词只是看得见的摘要。读屏名就是这几句
/// （`aria-label`；提示框因此不再挂描述，`Tooltip named`）。放它的那一行要在选中时一并念出这几句的，自己另挂描述
/// （`RadioRow describedBy`）。提示框是宽档（`Tooltip wide`，最宽 344、在弹窗里与正文同宽对齐）：一条尽量一到两行
export type HintMarkKind = "warn" | "git";

/// 记号的图形（2026-10-12 #498：产品负责人说圆圈「!」「和整体风格不搭」，对比画板选定变体 C 小三角；#513 起全应用的「!」
/// 都是这个三角，图形本身在 `IconTriangleAlert`）
const GLYPH: Record<HintMarkKind, () => ReactNode> = {
  warn: () => <IconTriangleAlert size={14} />,
  git: () => <IconFolderGit size={14} />,
};

export interface HintMarkProps {
  kind: HintMarkKind;
  /// 提示框里的几句，一条一行（各带句号）
  lines: ReadonlyArray<string>;
  /// 一条怎么画（不给就是原文）：修改生效范围里带连字符的名字（`release-notes`）不在连字符处折行（`Unbroken`）
  renderLine?: (line: string) => ReactNode;
  /// 紧跟图形的短词（`将替换同名`）；不给只画图形
  label?: string;
  /// 各条能在访达中显示的那一处（与 `lines` 一一对应，null＝这一条没有）：有一条给了就不出墨色提示框，按下钉出悬浮卡
  /// （`HoverCard`，纸卡、能点），每条句子下面靠右一颗浅键（#633：修改生效范围里被替换的同名文件夹、文件、软链接）
  reveal?: {
    label: string;
    paths: ReadonlyArray<string | null>;
    onReveal: (path: string) => void;
  };
}

export function HintMark({ kind, lines, renderLine, label, reveal }: HintMarkProps) {
  const glyph = (
    <>
      {GLYPH[kind]()}
      {label ? <span className="ss-hintmark__label">{label}</span> : null}
    </>
  );
  const className = `ss-hintmark ss-hintmark--${kind}${label ? " has-label" : ""}`;
  if (reveal && reveal.paths.some((p) => p !== null)) {
    const said = lines.join(" ");
    return (
      <HoverCard
        label={said}
        triggerLabel={said}
        className={className}
        cardClassName="ss-hintmark__card"
        content={
          <div className="ss-hintmark__items">
            {lines.map((line, i) => {
              const path = reveal.paths[i] ?? null;
              return (
                <div key={line} className="ss-hintmark__item">
                  <p className="ss-hintmark__text">{renderLine ? renderLine(line) : line}</p>
                  {path !== null ? (
                    <span className="ss-hintmark__actions">
                      <Button variant="quiet" onClick={() => reveal.onReveal(path)}>
                        {reveal.label}
                      </Button>
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        }
      >
        {glyph}
      </HoverCard>
    );
  }
  return (
    <Tooltip
      explain
      wide
      named
      content={
        <span className="ss-hintmark__lines">
          {lines.map((line) => (
            <span key={line}>{renderLine ? renderLine(line) : line}</span>
          ))}
        </span>
      }
    >
      <button type="button" className={className} aria-label={lines.join(" ")}>
        {glyph}
      </button>
    </Tooltip>
  );
}
