import { useId, type ReactNode } from "react";

/// 界面图标（DESIGN-components「图标 icons.tsx」）。
///
/// 一律 16px、`currentColor` 取色、1.4 描边、圆头圆角接。两种来源，画出来同一套线：
/// - **自画的**（词表里最早的那些：齿轮、铅笔、垃圾桶……，路径抄自画板 `.superpowers/design/Marks.dc.html`）：16 画布
/// - **Lucide**（2026-10-09 起新加的图形，#397）：取自 Lucide v0.460.0（ISC，许可见仓库根 NOTICE），
///   **path 原样照抄、不手画**，只改画框与描边——24 画布交给 `Glyph` 的 `canvas`，缩到 16px 时描边按比例
///   折合成 1.4（Lucide 原本 2）。不引 npm 包：十来条路径换一个新依赖不划算
///
/// 什么动作能用图形（DESIGN-components「图标」，2026-10-09 放宽）：别的软件里见过、能让用户更快认出或省地方的
/// 就可以用；会被误读的照旧写字（重启、再试一次、拆开、只留这份、撤销；循环箭头只给刷新）。
/// 图标不替代文案的职责——调用方要么图标配文字，要么只有图形时带读屏名与提示框（`IconButton` 的 `title`、
/// `Tabs` 的 `iconOnly`），不用原生 `title`。
///
/// 非 16px 尺寸时按比例反算 strokeWidth，让**画出来的线宽恒为 1.4 CSS px**：
/// 直接把 16 的图放大到 24，笔画会跟着粗到 2.1，和满屏 1px 的 hairline 打架。

export interface IconProps {
  /// 默认 16。改尺寸不改线宽
  size?: number;
  /// 挂在 <svg> 上（调用方据此转朝向、改色）
  className?: string;
}

/// 固定尺寸的小记号（✓ ˅ ↗ ↑↓ 短横）：10px 视框，只收 className——同一个记号在全应用只有一个尺寸
export interface MarkProps {
  className?: string;
}

/// `canvas`：路径的画布边长（自画的 16，Lucide 的 24）。画到 `size` px 时描边按两者之比折合，线宽恒为 `line`
/// （默认 1.4；只有列头角标是 1.0，见 `ColumnBadgeIcon`）
function Glyph({
  size = 16,
  className,
  canvas = 16,
  line = 1.4,
  children,
}: IconProps & { canvas?: number; line?: number; children: ReactNode }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox={`0 0 ${canvas} ${canvas}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={(Math.round(line * 10) * canvas) / (10 * size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/// 关掉 / 移除一片：×（图标键 16、筛选框清除 12、新手提示条 10、模型片 9，同一枚按比例缩）
export function IconClose(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8" />
    </Glyph>
  );
}

/// 刷新：顺时针回转箭头
export function IconRefresh(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M13.5 6a5.7 5.7 0 1 0 .2 3.5M13.5 2.5V6H10" />
    </Glyph>
  );
}

/// 刷新中：一圈浅轨道上一段四分之一弧，由 `RefreshSpin` 转动（只给刷新键：发现页热门榜单、网关行的 ↻，
/// 2026-09-30 产品负责人破例；别处的忙碌是刻度 Spinner）。轨道 `ctl-border`，弧跟 currentColor
export function IconRefreshSpin(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="8" cy="8" r="5.6" style={{ stroke: "var(--ctl-border)" }} />
      <path d="M8 2.4a5.6 5.6 0 0 1 5.6 5.6" />
    </Glyph>
  );
}

/// 删掉：带盖垃圾桶
export function IconTrash(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.6 4.3h10.8" />
      <path d="M6.2 4.3V2.8h3.6v1.5" />
      <path d="M4.1 4.3l.6 9.1h6.6l.6-9.1" />
      <path d="M6.6 6.8v4.2M9.4 6.8v4.2" />
    </Glyph>
  );
}

/// 编辑：45° 斜置的铅笔
export function IconEdit(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M11.1 1.9l3 3-8.3 8.3-3.9.9.9-3.9z" />
      <path d="M9.6 3.4l3 3" />
    </Glyph>
  );
}

/// 返回：推入页（PushedPage）页面头那支左箭头
export function IconArrowLeft(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M13.4 8H2.6M7 3.6 2.6 8 7 12.4" />
    </Glyph>
  );
}

/// 搜索：放大镜（只在输入框内用，`TextField` 的搜索形态）
export function IconSearch(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="7" cy="7" r="4.3" />
      <path d="M10.2 10.2l3.2 3.2" />
    </Glyph>
  );
}

/// 看一眼：眼睛（只在密钥输入框内用，`TextField` 的 `revealable`）。显示着的时候眼睛上加一道斜线＝再按遮住
export function IconEye({ shut = false, ...props }: IconProps & { shut?: boolean }) {
  return (
    <Glyph {...props}>
      <path d="M1.8 8s2.3-4.3 6.2-4.3S14.2 8 14.2 8s-2.3 4.3-6.2 4.3S1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="1.9" />
      {shut ? <path d="M2.8 13.2 13.2 2.8" /> : null}
    </Glyph>
  );
}

/// 添加：+（侧栏 `+ 项目` 14px；`AddButton` 里 12px，同一枚按比例缩）
export function IconPlus(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 2.6v10.8M2.6 8h10.8" />
    </Glyph>
  );
}

/// 设置：侧栏底部那个入口。**必须是有齿圈的齿轮**——第一版画成圆心加八根
/// 放射线，那是太阳，用户看成了「切换日间模式」
export function IconSettings(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M6.41 3.63L6.57 1.81A6.6 6.6 0 0 1 9.43 1.81L9.59 3.63A4.5 4.5 0 0 1 9.97 3.79L11.36 2.61A6.6 6.6 0 0 1 13.39 4.64L12.21 6.03A4.5 4.5 0 0 1 12.37 6.41L14.19 6.57A6.6 6.6 0 0 1 14.19 9.43L12.37 9.59A4.5 4.5 0 0 1 12.21 9.97L13.39 11.36A6.6 6.6 0 0 1 11.36 13.39L9.97 12.21A4.5 4.5 0 0 1 9.59 12.37L9.43 14.19A6.6 6.6 0 0 1 6.57 14.19L6.41 12.37A4.5 4.5 0 0 1 6.03 12.21L4.64 13.39A6.6 6.6 0 0 1 2.61 11.36L3.79 9.97A4.5 4.5 0 0 1 3.63 9.59L1.81 9.43A6.6 6.6 0 0 1 1.81 6.57L3.63 6.41A4.5 4.5 0 0 1 3.79 6.03L2.61 4.64A6.6 6.6 0 0 1 4.64 2.61L6.03 3.79Z" />
      <circle cx="8" cy="8" r="2" />
    </Glyph>
  );
}

// ---- 对勾：全应用只有这一种画法 ----

/// ✓（DESIGN「✓ 只有一种画法」，2026-09-25）：10px 视框、1.8 描边、圆头圆角，`currentColor`。
/// 勾选框里的对勾、提示条句首的 ✓、读数里的 `2 ✓`、菜单的当前项都用它，不用字体里的 ✓ 字符，
/// 也不按 16px 图标的画法另画一枚。尺寸固定 10，不随处缩放
export function IconTick({ className }: MarkProps = {}) {
  return (
    <svg
      className={className ? `ss-tick ${className}` : "ss-tick"}
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2 5.3 4.1 7.4 8 2.8" />
    </svg>
  );
}

/// 下拉 / 展开的记号：全应用只有这一枚（2026-09-25 产品负责人：「这种展开的按钮，箭头应该保持一致」）——
/// 10px 线形 ˅、1.4 描边、圆头圆角，与勾选框的对勾同一套画法。抽屉拉手、目标框、排序下拉都用它；
/// 不用排版字符 ▾ ▸（字形随字体变、粗细对不上）。朝向由调用方转：抽屉拉手收起时转 -90° 成 ›（没有另一枚 ›）
export function IconChevronDown({ className }: MarkProps = {}) {
  return (
    <svg
      className={className ? `ss-chevron ${className}` : "ss-chevron"}
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M1.5 3.5 5 7 8.5 3.5" />
    </svg>
  );
}

/// 离开 Sophia：↗（浅键末尾，`Button variant="quiet"` 自动画；左间距 3 由键的 gap 给）。10px、1.4 描边
export function IconLeave({ className }: MarkProps = {}) {
  return (
    <svg
      className={className}
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 7l4-4M3.6 3H7v3.4" />
    </svg>
  );
}

/// 排序方向：↑ 升序 / ↓ 降序（表格列头，Finder 惯例）。10px、1.4 描边，与 ˅ 同一套画法。
/// 读屏名由调用方给（只在当前排序列上读）；这里只画
export function IconSortArrow({ desc = false, className }: MarkProps & { desc?: boolean }) {
  return (
    <svg
      className={className}
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={desc ? "M5 1.5v7M2 5.5l3 3 3-3" : "M5 8.5v-7M2 4.5l3-3 3 3"} />
    </svg>
  );
}

/// 排序拉手（#265）：两列三行六个点，10×14、点半径 1.2、实心 `currentColor`（不是线形：一排点是「可以按住拖」的
/// 通行写法，访达与系统设置里都这样画）。只用在能排序的列表行首（选模型浮层的「已选」），常显；颜色由行给
/// （静止 `ink-mute`、悬停 `ink`）。和抽屉拉手箭头 ˅ 是两件事：那个是展开，这个是挪位置
export function IconGrip({ className }: MarkProps = {}) {
  return (
    <svg
      className={className ? `ss-grip ${className}` : "ss-grip"}
      width="10"
      height="14"
      viewBox="0 0 10 14"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="3" cy="3" r="1.2" />
      <circle cx="7" cy="3" r="1.2" />
      <circle cx="3" cy="7" r="1.2" />
      <circle cx="7" cy="7" r="1.2" />
      <circle cx="3" cy="11" r="1.2" />
      <circle cx="7" cy="11" r="1.2" />
    </svg>
  );
}

/// 全部（选模型浮层左栏的 `全部`，2026-10-08 产品负责人）：2×2 四个小圆角方块，同 16px 图标的画法。
/// 和旁边各家的标志、`官方` 的 agent 图标同大，是筛选项的标记，不是动作
export function IconAll(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </Glyph>
  );
}

/// 排序（选模型浮层已选区的 ⇅ 图标键，spec 2026-10-08-models-rework R7）：一上一下两支箭头。同 16px 图标的画法
export function IconSort(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5" />
    </Glyph>
  );
}

/// 锁：拖不动的一项（WorkBuddy 自带的模型在排序态里代替拉手）。同 16px 图标的画法，模型片里缩到 11
export function IconLock(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </Glyph>
  );
}

/// 半选：8×2 短横（勾选框半选时画在墨底上，`CheckboxGlyph`）。10px 视框、2 描边、平头
export function IconDash({ className }: MarkProps = {}) {
  return (
    <svg
      className={className}
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M1 5h8" />
    </svg>
  );
}

// ---- 显示窗里的另两个状态记号：只跟在一句话或一个读数前面，不给命中区 ----

/// 做不成：⊘
export function IconCannot(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="8" cy="8" r="6.3" />
      <path d="M3.6 12.4L12.4 3.6" />
    </Glyph>
  );
}

/// 下载（侧栏更新键：有新版、还没下）：向下的箭头落到一道底线上。
/// 画得疏：杆短（6.6）、箭头头窄（5.6，45°）、箭尖离底线留 3.6，底线与箭头头同宽——12px 里不挤
export function IconDownload(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 2.8v6.6" />
      <path d="M5.2 6.8L8 9.6l2.8-2.8" />
      <path d="M4.6 13.2h6.8" />
    </Glyph>
  );
}

/// 升级（侧栏更新键：下好了，点了换成新版）：向上的箭头，与「下载」的向下箭头成对、同一套比例（不带底线）。
/// 画的是结果（到新版），不是过程（重启）——重启没有公认的图形，循环箭头读作「刷新」
export function IconUpgrade(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 12.4V4.2" />
      <path d="M5.2 7L8 4.2l2.8 2.8" />
    </Glyph>
  );
}

/// git 记号：带 git 分叉的文件夹（lucide `folder-git-2`）。说明记号键 `HintMark` 的 `git`（#498、#512）；
/// 2026-10-27 起 MCP 提交状态不再用它（#577 换成钥匙）
export function IconFolderGit(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <path d="M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5" />
      <circle cx="13" cy="12" r="2" />
      <path d="M18 19c-2.8 0-5-2.2-5-5v8" />
      <circle cx="20" cy="19" r="2" />
    </Glyph>
  );
}

/// MCP 提交状态的钥匙（#577，DESIGN-components「图标 › 状态角标」）：只挂在含像 API Key 的值的行上。
/// 同一把钥匙（lucide `key-round`，缩到 0.78），会随仓库提交＝靠左上给右下角一枚 ↑（lucide `arrow-up`，0.62）让位，
/// 钥匙在 ↑ 那一块挖空一圈不让线粘连；不随仓库提交＝没有角标，钥匙居中（#599：靠左上时看着偏上）。两者只差一个 ↑，
/// 大小相同，灰度、色盲下照样分得开。
/// 路径照抄 Lucide、只平移缩放；缩放的那一组描边按比例折回，画出来的线宽仍恒为 1.4
function KeyGlyph({ committed, size = 16, className }: IconProps & { committed: boolean }) {
  const mask = `key-badge-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const line = (14 * 24) / (10 * size);
  return (
    <Glyph size={size} className={className} canvas={24}>
      {committed ? (
        <mask id={mask} maskUnits="userSpaceOnUse" x="-2" y="-2" width="28" height="28">
          <rect x="-2" y="-2" width="28" height="28" fill="white" stroke="none" />
          <circle cx="18.6" cy="17.6" r="6.4" fill="black" stroke="none" />
        </mask>
      ) : null}
      <g
        // 钥匙的外框是 (2, 2)–(22, 22)：居中＝平移 12 × (1 − 0.78)
        transform={
          committed ? "translate(-0.6 -0.6) scale(0.78)" : "translate(2.64 2.64) scale(0.78)"
        }
        strokeWidth={line / 0.78}
        mask={committed ? `url(#${mask})` : undefined}
      >
        <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
        <circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
      </g>
      {committed ? (
        <g transform="translate(11.2 10.2) scale(0.62)" strokeWidth={line / 0.62}>
          <path d="m5 12 7-7 7 7" />
          <path d="M12 19V5" />
        </g>
      ) : null}
    </Glyph>
  );
}

/// 含 API Key、会随仓库提交：钥匙 + ↑
export function IconKeyCommitted(props: IconProps) {
  return <KeyGlyph {...props} committed />;
}

/// 含 API Key、不随仓库提交：只有钥匙（居中）
export function IconKeyLocal(props: IconProps) {
  return <KeyGlyph {...props} committed={false} />;
}

/// 异常记号「!」：三角警示（lucide `triangle-alert`），取 `bad` 红。全应用只这一种（2026-10-12 #513 产品负责人：
/// 「异常图标，感觉一种就够了」「红三角可以」，取代与 ⊘ 同族的圆圈 !）：出错、冲突与风险都用它（灰面板、详情键、
/// 提示条部分失败、说明记号键 `HintMark`、MCP 提交状态浮层……），后面总跟一句短说明（选模型侧栏的计数位除外）
export function IconTriangleAlert(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </Glyph>
  );
}

/// 图片：反馈小窗框下那一行「可以粘贴或拖入截图」句首（配文字，不单独当键用；画板 Feedback）
export function IconImage(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
      <circle cx="6" cy="7" r="1.2" />
      <path d="M13.5 11l-3.5-3.5-5 5" />
    </Glyph>
  );
}

// ---- Lucide v0.460.0（ISC，2026-10-09 #397）：path 原样，24 画布经 Glyph 的 canvas 缩到 16、描边折合 1.4 ----

/// 外观「跟随系统」：显示器（lucide `monitor`）。只有图形的页签项，名字在提示框与读屏名里
export function IconMonitor(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <rect width="20" height="14" x="2" y="3" rx="2" />
      <line x1="8" x2="16" y1="21" y2="21" />
      <line x1="12" x2="12" y1="17" y2="21" />
    </Glyph>
  );
}

/// 外观「浅色」：太阳（lucide `sun`）。设置齿轮第一版被看成太阳的教训在这里反过来用：太阳就是浅色
export function IconSun(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </Glyph>
  );
}

/// 外观「深色」：月亮（lucide `moon`）
export function IconMoon(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </Glyph>
  );
}

/// 侧栏 `Skills`：闪电＝一项能力（lucide `zap`）
export function IconZap(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
    </Glyph>
  );
}

/// 侧栏 `MCP`：插头（lucide `plug`）
export function IconPlug(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <path d="M12 22v-5" />
      <path d="M9 8V2" />
      <path d="M15 8V2" />
      <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
    </Glyph>
  );
}

/// 侧栏 `模型`：机器人（lucide `bot`；2026-10-09 产品负责人由大脑换来）
export function IconBot(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <path d="M12 8V4H8" />
      <rect width="16" height="12" x="4" y="8" rx="2" />
      <path d="M2 14h2" />
      <path d="M20 14h2" />
      <path d="M15 13v2" />
      <path d="M9 13v2" />
    </Glyph>
  );
}

/// 侧栏 `用量`：仪表（lucide `gauge`）
export function IconGauge(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <path d="m12 14 4-4" />
      <path d="M3.34 19a10 10 0 1 1 17.32 0" />
    </Glyph>
  );
}

/// Skills 页面头的 `存放位置`：带齿轮的文件夹＝在 Sophia 里管理文件夹（lucide `folder-cog`）。
/// 不用普通文件夹：那像「在访达中打开」（离开 Sophia 的外链）
export function IconFolderCog(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <circle cx="18" cy="18" r="3" />
      <path d="M10.3 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v3.3" />
      <path d="m21.7 19.4-.9-.3" />
      <path d="m15.2 16.9-.9-.3" />
      <path d="m16.6 21.7.3-.9" />
      <path d="m19.1 15.2.3-.9" />
      <path d="m19.6 21.7-.4-1" />
      <path d="m16.8 15.3-.4-1" />
      <path d="m14.3 19.6 1-.4" />
      <path d="m20.7 16.8 1-.4" />
    </Glyph>
  );
}

/// MCP 页面头的 `配置文件`：带齿轮的文件＝在 Sophia 里管理配置文件（lucide `file-cog`），与 Skills 的 `存放位置`
/// （带齿轮的文件夹）同一句式（#503）。不用普通文件：那像「打开这个文件」
export function IconFileCog(props: IconProps) {
  return (
    <Glyph {...props} canvas={24}>
      <path d="M15 8a1 1 0 0 1-1-1V2a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8z" />
      <path d="M20 8v12a2 2 0 0 1-2 2h-4.182" />
      <path d="m3.305 19.53.923-.382" />
      <path d="M4 10.592V4a2 2 0 0 1 2-2h8" />
      <path d="m4.228 16.852-.924-.383" />
      <path d="m5.852 15.228-.383-.923" />
      <path d="m5.852 20.772-.383.924" />
      <path d="m8.148 15.228.383-.923" />
      <path d="m8.53 21.696-.382-.924" />
      <path d="m9.773 16.852.922-.383" />
      <path d="m9.773 19.148.922.383" />
      <circle cx="7" cy="18" r="3" />
    </Glyph>
  );
}

/// 列头角标（#494，DESIGN「表格 › agent 列头」「图标」）：同一品牌占几列时，挂在品牌标志右下角外侧的一枚小图标，
/// 区分这几列——Code / CLI 带框终端、Desktop / 桌面版 显示器、Trae 国际版 地球（MCP 页 Claude Code 合成一列后不再有一人 / 两人，#495）。
/// 只画图标的 agent 组（提示条、选择行、目标框）经 `AgentIcon` 的 `badge` 挂同一枚（#500）。
/// 图标规范里单开的一档：**11px、画出来的线宽 1.0**（16px 的 1.4 缩到 11 会糊成团）；Lucide v0.460.0 原样，`terminal`
/// 是照 lucide `square-terminal` 的框改画、框里只留放大的 `>`（原样的 `>_` 在 1x 下只剩几个灰点）
export type ColumnBadge = "terminal" | "monitor" | "globe";

const BADGE_PATHS: Record<ColumnBadge, ReactNode> = {
  terminal: (
    <>
      <path d="m9 8 4 4-4 4" />
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
    </>
  ),
  monitor: (
    <>
      <rect width="20" height="14" x="2" y="3" rx="2" />
      <line x1="8" x2="16" y1="21" y2="21" />
      <line x1="12" x2="12" y1="17" y2="21" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </>
  ),
};

export function ColumnBadgeIcon({ kind, className }: { kind: ColumnBadge; className?: string }) {
  return (
    <Glyph size={11} canvas={24} line={1} className={className}>
      {BADGE_PATHS[kind]}
    </Glyph>
  );
}
