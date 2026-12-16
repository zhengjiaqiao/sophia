import type { ReactNode } from "react";
import { IconLeave, IconPlus } from "./icons.tsx";
import { ReasonTip } from "./Tooltip.tsx";

/// 按键（DESIGN「按钮」「控件有重量」，视觉 V4）。
///
/// 控件矩形（`control` 7），Barlow / 苹方 13 / 600，**原样大小写、字距 0**。键分三档，每档一个意思：
/// - `primary` 墨键＝这一面的主动作：`ink` 底、`face` 字、抬起 `raise-ink`。一个面里至多一个
///   （`添加 N 个来源` `保存` 确认框主动作）
/// - `default` 默认键＝在 Sophia 里做一件事：`paper` 面、抬起 `raise`（边由投影的 1px 环给，不画描边）。
///   其余一切能点的字都是它，**含 `取消` `稍后` `撤销` `只留这份` `清除筛选`**
/// - `quiet` 浅键＝离开 Sophia（2026-09-25）：静止是平贴的一小块 `surface` 键面、无边无投影、13 `ink-mute`、
///   高 24、左右 8；手靠近 `paper` + `raise`、字转 `ink`；按下 `raise-pressed` + 按压变形。
///   **末尾一律 10px `↗`，组件自动画**，调用方只写动词（`打开` `在访达中显示` `去发布页`）。
///   只给会跳到 Sophia 外面的动作；`size` 对它不起作用（固定 24）。在灰面板、抽屉里键面自动换 `paper`
///   - `inline`：**跟在一句话后面的**浅键（2026-10-06，`隐私说明 ↗`、发送失败后的 `在 GitHub 提 ↗`）静止不垫底、
///     不带左右留白、字号随所在那一句，看上去就是字 + ↗；手靠近照旧浮起 `paper` + `raise`、字转 `ink`，按下照旧。命中区靠负外距
///     保持 24 高、左右各多 4，不撑高所在那一行。与句子、彼此之间的「 · 」由调用方写（流式文字里写 ` · `，
///     flex 排的行里放一个分隔记号）。按旁边有没有句子给、不按容器：单独放的浅键（灰面板、空态、行尾）不给，
///     抽屉里接在来历一句后面的（`看改动 ↗`、MCP `主页 ↗`，#673）给
/// - 外链默认键（`external`，2026-10-09 产品负责人）：默认键的形 + 末尾 `↗`。键区里和留在 Sophia 里的动作
///   并排、分量相同的外链用它（设置「反馈问题」的 `在 GitHub 提 ↗` 挨着 `写反馈`）；平贴的浅键放在那里显得是次一等的
///
/// 三个尺寸按所在那一行选，不按重要性选：`regular` 28（工具行）、`compact` 24（表格行、
/// 提示条、灰面板、纸窗、抽屉）、`row` 32（确认框与页面级提交）。
///
/// 重量：静止抬起一点；悬停手靠近，影子略重、不位移（墨键在内沿加 1px `ink-mute`）；按下 70ms 贴近机面
/// （影子收紧、下沉 0.5px 并微缩，默认键键面转 `surface`）；松开 180ms 弹簧回位；focus 外 2px 处 1px 环。
/// 全部在 ui.css。
///
/// 破坏性不涂红：分量由信息和按钮文案承担（`删到废纸篓`，不写「确定」）。
///
/// 禁用（给了 `disabledReason`）：平贴、实线 `hairline`、`ink-faint` 字，无投影、按下不动（D20）；
/// 自带原因提示框，悬停出、**按下（点击、空格、回车）当即出**，页面不必再包一层。
/// 外面再包的提示框（「重启生效」的说明）在禁用期间让给原因，同时只出一个。
///
/// 不写原生 `title`（悬停弹系统灰框，2026-10-06）：`title` 参数与图标键的名字都经 `Tooltip` 出。

export type ButtonVariant = "primary" | "default" | "quiet";
export type ButtonSize = "regular" | "compact" | "row";

interface ButtonBase {
  onClick?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /// 悬停说明（键上没写全的：`看改动 ↗` 去的地址），经提示框出；禁用期间让给原因
  title?: string;
  /// 图标在文字左边（`AddButton` 的 `+` 就是这么来的）
  icon?: ReactNode;
  /// 外面包的 Tooltip 经 cloneElement 挂上来的，转给 <button>
  "aria-describedby"?: string;
  /// 点不动、但留在 Tab 顺序与可访问树里（`aria-disabled`，不用 disabled）：忙碌中的键（`BusySlot mode="key"`），
  /// 键盘按下后焦点留在它上面
  ariaDisabled?: boolean;
  /// 同 `ariaDisabled`，并带一句原因进提示框（忙碌期间原本给的理由：`正在发送`）；键不卸、焦点不丢
  ariaDisabledReason?: string;
  /// 开关式的键（`管理来源` / `收起`）：展开着没有、展开的是哪一块
  ariaExpanded?: boolean;
  ariaControls?: string;
  /// 按下弹出一个浮层（`详情` 弹出原文浮层：`dialog`）
  ariaHasPopup?: "dialog" | "menu";
  /// 只对浅键：跟在一句话后面，静止不垫底、不带左右留白（见上）
  inline?: boolean;
  /// 只对默认键：会离开 Sophia，末尾画 `↗`（外链默认键，见上）
  external?: boolean;
  /// 只对默认键：平贴纸面键——`paper` 面 + 1px hairline、不带投影，悬停才浮起，高 22、13 号 `ink`；
  /// 给表格行里常驻的小键（有更新的 `更新`）。行悬停的底色是 surface，键悬停仍是 paper，才看得出是键在亮
  flat?: boolean;
}

/// 禁用必须同时给出原因（DESIGN：禁用必须同时说明原因，类型上强制）
type DisabledProps =
  { disabled: true; disabledReason: string } | { disabled?: false; disabledReason?: never };

/// 键一定有字；纯图标的工具走 `IconButton`（旧的无字写法已删，2026-09-25）。
/// `ariaLabel` 给读屏补全字面没说全的对象（`打开` → `在访达中显示 ~/code/CardBox`）
interface LabelProps {
  children: ReactNode;
  ariaLabel?: string;
}

export type ButtonProps = ButtonBase & DisabledProps & LabelProps;

export function Button(props: ButtonProps) {
  const {
    children,
    onClick,
    variant = "default",
    size = "regular",
    title,
    icon,
    ariaLabel,
    disabled,
    disabledReason,
    "aria-describedby": describedBy,
    ariaDisabled: ariaDisabledProp,
    ariaDisabledReason,
    ariaExpanded,
    ariaControls,
    ariaHasPopup,
    inline = false,
    external = false,
    flat = false,
  } = props;

  const ariaDisabled = ariaDisabledProp || ariaDisabledReason !== undefined;
  const classes = ["ss-btn"];
  if (variant === "primary") classes.push("ss-btn--primary");
  // 浅键（离开 Sophia）固定 24 高：尺寸不叠加
  const leave = variant === "quiet";
  if (leave) classes.push("ss-btn--quiet");
  if (leave && inline) classes.push("ss-btn--inline");
  const isFlat = flat && variant === "default";
  if (isFlat) classes.push("ss-btn--flat");
  if (size === "compact" && !leave && !isFlat) classes.push("ss-btn--compact");
  if (size === "row" && !leave && !isFlat) classes.push("ss-btn--row");

  return (
    <ReasonTip
      reason={disabled ? disabledReason : ariaDisabledReason}
      tip={title}
      selfFocusable={!disabled && ariaDisabledReason !== undefined}
    >
      <button
        type="button"
        className={classes.join(" ")}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        aria-haspopup={ariaHasPopup}
        aria-expanded={ariaExpanded}
        aria-controls={ariaControls}
        aria-disabled={ariaDisabled || undefined}
        disabled={disabled}
        onClick={disabled || ariaDisabled ? undefined : onClick}
      >
        {icon ? <span className="ss-btn__icon">{icon}</span> : null}
        {children}
        {leave || (external && variant === "default") ? (
          <IconLeave className="ss-btn__external" />
        ) : null}
      </button>
    </ReasonTip>
  );
}

export interface IconButtonProps {
  /// 16px 图形，用 icons.tsx 词表里的
  icon: ReactNode;
  /// **必填**：提示框的字，同时作 `aria-label`。图标不替代文案，文案挪到这里
  title: string;
  /// 读屏名另写（列表行里的图标键带上对象名：`编辑 Kimi`，DESIGN-components「图标按钮」，#472）；
  /// 要包含提示框的字（Label-in-Name）。不给就同 `title`
  label?: string;
  onClick?: () => void;
  /// 给了就禁用，原因提示框悬停出、按下当即出（禁用必带原因）
  disabledReason?: string;
  /// 禁用原因提示框的优先方向（默认上方）
  tipPlacement?: "top" | "bottom";
  /// 禁用原因按画板单行显示，不受 240 上限折行（来源管理页行尾的 ×）
  tipNowrap?: boolean;
  /// 外面包的 Tooltip 经 cloneElement 挂上来的，转给 <button>
  "aria-describedby"?: string;
}

/// 图标按钮（DESIGN「图标按钮」）：16px 图形、1.4 描边、28×28 命中区、无描边无底，图形 `ink-mute`；
/// 悬停 `surface` 底（`control` 7）、图形转 `ink`。它是工具不是键：不抬起、按下不动。
/// 设置齿轮、提示条与侧栏的 × 都是它
export function IconButton({
  icon,
  title,
  label,
  onClick,
  disabledReason,
  tipPlacement,
  tipNowrap,
  "aria-describedby": describedBy,
}: IconButtonProps) {
  const classes = ["ss-iconbtn"];
  const disabled = Boolean(disabledReason);
  return (
    <ReasonTip reason={disabledReason} tip={title} placement={tipPlacement} nowrap={tipNowrap}>
      <button
        type="button"
        className={classes.join(" ")}
        aria-label={label ?? title}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={disabled ? undefined : onClick}
      >
        <span className="ss-iconbtn__glyph">{icon}</span>
      </button>
    </ReasonTip>
  );
}

export interface AddButtonProps {
  /// 键上的字（名词）：`存放位置` `配置文件` `网关`
  noun: string;
  onClick?: () => void;
  /// 读屏名的整句（`添加 存放位置`）：由调用方按名词取整句键，这里不拼。键上 `+ 名词` 已说全，不另出提示框
  label: string;
  /// 给了就禁用，原因提示框悬停出、按下当即出（禁用必带原因）
  disabledReason?: string;
  /// 紧凑 24（浮层、栏底里的添加键：选模型浮层左栏底的 `+ 提供商`、列表下的 `+ 填模型 id`）
  compact?: boolean;
}

/// 「开始一个添加流程」只有这一种长相（DESIGN「添加只有两种长相」）：
/// 默认按钮（工具行 28）+ 12px `+`（词表里的 `IconPlus`）+ 名词。不是灰色文字链，也不是光秃秃的图标按钮
export function AddButton({
  noun,
  onClick,
  label,
  disabledReason,
  compact = false,
}: AddButtonProps) {
  const disabled = Boolean(disabledReason);
  return (
    <ReasonTip reason={disabledReason}>
      <button
        type="button"
        className={compact ? "ss-btn ss-btn--add ss-btn--compact" : "ss-btn ss-btn--add"}
        aria-label={label}
        disabled={disabled}
        onClick={disabled ? undefined : onClick}
      >
        <IconPlus size={12} />
        {noun}
      </button>
    </ReasonTip>
  );
}
