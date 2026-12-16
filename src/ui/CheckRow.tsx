import type { KeyboardEvent, ReactNode } from "react";
import { CheckboxGlyph } from "./Switch.tsx";
import { ReasonTip, Tooltip } from "./Tooltip.tsx";

/// 画出来的 14px 勾选框（与 `Checkbox` 同一套 `.ss-checkbox` 样式、同一个记号），给「整行是按钮」的地方用：
/// 命中区是整行（DESIGN「命中区与视觉尺寸是两回事」），方框本身不是按钮——按钮里套按钮不合法。
/// 读屏状态由外层行的 `role` + `aria-checked` 说，这里 aria-hidden。`"mixed"`＝半选，画一道短横。
/// 行悬停时方框「手靠近」：行元素加 `data-checkrow`（行禁用时别加）；行禁用（`:disabled`）时方框自动平贴。
/// 用在 `CheckRow`、`MenuItem kind="check"`；页面里不再手拼 `.ss-checkbox`
export function CheckMark({ on }: { on: boolean | "mixed" }) {
  const classes = ["ss-checkbox", "ss-checkmark"];
  if (on === true) classes.push("is-on");
  if (on === "mixed") classes.push("is-mixed");
  return (
    <span className={classes.join(" ")} aria-hidden="true">
      <CheckboxGlyph checked={on} />
    </span>
  );
}

export interface CheckRowProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  /// 名字（body 15，放不下截断）
  children: ReactNode;
  /// 名字前的图形（agent 图标 16），在勾选框之后
  icon?: ReactNode;
  /// 行尾（模型 id：等宽 12 `ink-faint`，放不下截断）。由调用方给好样子（`Mono`）
  trailing?: ReactNode;
  /// 紧跟名字的一句（12 `ink-mute`，禁用时 `ink-faint`，离名字 8）：安装页的 `直接读取，不用链接`、
  /// 写不过去的原因、`重启 Claude Desktop 后生效`。说后果与原因，所以**不截断**：名字后放得下 10 个字就跟在
  /// 名字后、在那里折行；放不下（窄格子、长名字）整句挪到名字下一行，从名字左沿起铺满（行高随之长高）；
  /// 名字比整块还宽才截
  note?: ReactNode;
  /// 悬停提示框：这一项包含什么（设置里品牌下已装的产品 `包括 Claude Code、Claude 桌面应用`，#313 R14）。
  /// 不占行高，网格等高；读屏经提示框自带的 `aria-describedby`
  tip?: ReactNode;
  /// 给了就不可选：整行平贴、字退到 `ink-faint`、不回应悬停；原因提示框悬停出、按下当即出
  disabledReason?: string;
  /// **按下不改、当即说这一句**，但不画成禁用（DESIGN「Patterns › 名额满了」，#313 R15）：照常的字与框、
  /// 照常回应悬停与焦点，悬停也出同一句（排在 `tip` 后一行）。名额满了的没勾项；设置里一直在的 `用户级` 另加 `locked`。
  /// 与 `disabledReason` 互斥
  refuseReason?: string;
  /// 勾着、不能取消（设置里一直在的 `用户级`，2026-11-12）：方框画成勾着置灰（同禁用的勾上：`ctl-edge` 底、`face` 对勾），
  /// 名字照常墨色——它在用，只是改不了；不回应悬停底。按下说 `refuseReason`，要和它一起给
  locked?: boolean;
  /// 禁用原因背后的精确值（第二层），提示框里原因下另起一行
  reasonDetail?: ReactNode;
  /// 这一行此刻被点名（取消勾选后行下浮起提示的那一会儿）：保持悬停底
  highlighted?: boolean;
  /// list（默认）：列表里一行 34（`--row-h`，模型列表）；grid：设置页的三列网格一格 36。框 → 图标 → 名字各 10。
  /// small：表单里附加的一个选项（跟在 13 / 14 号的标签与说明后面：安装页「不随仓库提交」、修改生效范围确认框
  /// 去处列表下的「不随仓库提交」与同名清单）——名字 14（`caption`）、框与字 8、行高 28、行宽随内容。DESIGN-components「勾选行 › 字号随场景」：名字与旁边的正文同一档
  size?: "list" | "grid" | "small";
  /// 读屏名；不给就用名字的文字
  label?: string;
  /// 外面包的 Tooltip 经 cloneElement 挂上来的（设置「生效范围」的项目格停上去给路径），转给行
  "aria-describedby"?: string;
  /// 跟在名字后的图标键（同 `RadioRow.after`：#498 同名清单里在 git 仓库里的那一行的 git 记号），画在行这颗键外面
  after?: ReactNode;
}

/// 勾选行（DESIGN「勾选框」「命中区与视觉尺寸是两回事」）：**整行可点**的一项多选——左 14px 勾选框（只画状态）+
/// 可选图标 + 名字 + 可选行尾。悬停整行 `surface` 底（`control` 7，行的底左右各外扩 8，框仍与上面的文字左沿对齐），
/// 方框随行「手靠近」。设置页 `显示的 agent`、网关抽屉里的模型勾选列表用它。
/// 一件事：我选了哪些；当场生效的布尔状态用开关，浮层里的多选用 `MenuItem kind="check"`
export function CheckRow({
  checked,
  onChange,
  children,
  icon,
  trailing,
  note,
  tip,
  disabledReason,
  refuseReason,
  locked = false,
  reasonDetail,
  highlighted = false,
  size = "list",
  label,
  "aria-describedby": describedBy,
  after,
}: CheckRowProps) {
  const disabled = disabledReason !== undefined;
  const refused = !disabled && refuseReason !== undefined;
  const classes = ["ss-checkrow", `ss-checkrow--${size}`];
  if (highlighted) classes.push("is-noted");
  if (note) classes.push("has-note");
  if (locked) classes.push("is-locked");
  const name = <span className="ss-checkrow__name">{children}</span>;
  const row = (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      className={classes.join(" ")}
      data-checkrow={disabled || locked ? undefined : ""}
      disabled={disabled}
      onClick={disabled || refused || locked ? undefined : () => onChange(!checked)}
    >
      <CheckMark on={checked} />
      {icon ? <span className="ss-checkrow__icon">{icon}</span> : null}
      {/* 名字与紧跟的一句是一块：名字后放不下一句时，这一句整句挪到名字下一行（ui.css `.ss-checkrow__text`） */}
      {note ? (
        <span className="ss-checkrow__text">
          {name}
          <span className="ss-checkrow__note">{note}</span>
        </span>
      ) : (
        name
      )}
      {trailing ? <span className="ss-checkrow__trailing">{trailing}</span> : null}
    </button>
  );
  // 一个提示框管三种情况，同一棵树（禁用 / 解禁、满了 / 腾出名额时行不重挂，焦点不断）：
  // - 禁用：原因（同 `ReasonTip`：包层接焦点、按下当即出）；原因背后的精确值另起一行
  // - 被拒（refuseReason）：包含什么（tip）与按下为什么不改各一行，按下当即钉出（同 Chip 的名额满了）；按钮自己是唯一的 Tab 位
  // - 都没有：只有 tip 时照普通提示框出，连它也没有时包层不占盒
  const lines = (a: ReactNode, b: ReactNode) =>
    a && b ? (
      <>
        <div>{a}</div>
        <div>{b}</div>
      </>
    ) : (
      a || b
    );
  const content = disabled
    ? lines(disabledReason, reasonDetail)
    : refused
      ? lines(tip, refuseReason)
      : tip;
  const tipped = (
    <Tooltip content={content} focusable={disabled} explain={disabled || refused}>
      {row}
    </Tooltip>
  );
  return after === undefined ? tipped : <AfterLine after={after}>{tipped}</AfterLine>;
}

/// 名字后跟图标键的行（`CheckRow` / `RadioRow` 的 `after`）：键不能套在行这颗键里，画在行外、紧挨名字。
/// 会出键的一列行一律给 `after`（没有键时给 null）：结构不随键出没而变，行这颗键不重挂、焦点不丢
function AfterLine({ after, children }: { after: ReactNode; children: ReactNode }) {
  return (
    <span className={`ss-checkrow__line${after ? " has-after" : ""}`}>
      {children}
      {after ? <span className="ss-checkrow__after">{after}</span> : null}
    </span>
  );
}

/// 画出来的 14px 单选圈（同勾选框的尺寸与重量）：没选是 `paper` 面 + 1px `ink-faint` 圈，选中是 `ink` 实心 + 中间 6px `paper` 点。
/// 给整行是按钮的单选行用（`RadioRow`），读屏状态由行的 `role="radio"` + `aria-checked` 说
export function RadioMark({ on }: { on: boolean }) {
  return <span className={on ? "ss-radiomark is-on" : "ss-radiomark"} aria-hidden="true" />;
}

export interface RadioRowProps {
  checked: boolean;
  onSelect: () => void;
  /// 名字（body 15，放不下截断）
  children: ReactNode;
  /// 给了就不可选：同勾选行
  disabledReason?: string;
  /// list（默认）：一行 34；grid：一格 36（同 `CheckRow`）
  size?: "list" | "grid";
  /// 两行形态（#481，删原件确认框「全部删除 ｜ 只从 Claude Code 删除」）：名字下一行灰字说选它的后果
  /// （14 `ink-faint`，不截断、折行）。单选圈对齐名字那一行，整行仍是命中区
  detail?: ReactNode;
  /// 紧跟名字的一句（同 `CheckRow.note`）：修改生效范围项目单选行的 `现在在这里` `在外置磁盘上，暂不支持`（#498）
  note?: ReactNode;
  /// 悬停提示框（同 `CheckRow.tip`，第二层：路径）；禁用时让给原因
  tip?: ReactNode;
  /// 跟在名字后的图标键（#498 修改生效范围选中那一项的「!」与 git 记号）：画在行这颗键外面（`AfterLine`）；
  /// 有键时行这颗键随内容收窄，悬停带由外面这一层铺满整行
  after?: ReactNode;
  /// 行这颗键的 `aria-describedby`（给了才挂）：修改生效范围选中那一项一并念出名字后记号里的几句
  describedBy?: string;
}

/// 上下键在同一组（`role="radiogroup"`）能选的单选行之间移动焦点，不跨过灰着的；回车 / 空格是行自己的点击（选上）。
/// 同列表行、榜单行的上下键（只移焦点，不像原生单选那样边移边选：修改生效范围每选一项都要问一次计划）
function radioKeys(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const group = event.currentTarget.closest('[role="radiogroup"]');
  const rows = Array.from(
    group?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)') ?? [],
  );
  const next = rows[rows.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

/// 单选行（2026-09-30，MCP「修改生效范围」：「所有项目（用户级）｜ 只在这些项目」）：**互斥的几项**，整行可点，
/// 左 14px 单选圈 + 名字，同勾选行的尺寸、悬停与禁用。放在 `role="radiogroup"`（带读屏名）的容器里；上下键在行间移动（`radioKeys`）。
/// 一件事：几项里选一项且必选其一——可多选的用勾选行（`CheckRow`），缩小列表范围的筛选用胶囊（`Chip`）
export function RadioRow({
  checked,
  onSelect,
  children,
  disabledReason,
  size = "list",
  detail,
  note,
  tip,
  after,
  describedBy,
}: RadioRowProps) {
  const disabled = disabledReason !== undefined;
  const name = <span className="ss-checkrow__name">{children}</span>;
  const row = (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-describedby={describedBy}
      className={`ss-checkrow ss-checkrow--${size} ss-radiorow${detail ? " is-two-line" : ""}${note ? " has-note" : ""}`}
      data-checkrow={disabled ? undefined : ""}
      disabled={disabled}
      onClick={disabled || checked ? undefined : onSelect}
      onKeyDown={radioKeys}
    >
      <RadioMark on={checked} />
      {detail ? (
        <span className="ss-radiorow__text">
          {name}
          <span className="ss-radiorow__detail">{detail}</span>
        </span>
      ) : note ? (
        <span className="ss-checkrow__text">
          {name}
          <span className="ss-checkrow__note">{note}</span>
        </span>
      ) : (
        name
      )}
    </button>
  );
  const tipped = (
    <ReasonTip reason={disabledReason} tip={tip}>
      {row}
    </ReasonTip>
  );
  return after === undefined ? tipped : <AfterLine after={after}>{tipped}</AfterLine>;
}
