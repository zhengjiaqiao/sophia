/// 安装类推入页（安装页 06 / 09、从链接安装 07、粘贴 MCP 配置 10）共用的几块（DESIGN「发现与安装 › 安装页」）：
/// `生效范围`（复用位置页筛选行的胶囊，去掉 `全部`）+ 结果一句与落点路径、勾选行网格、`要填的` 表单、勾选列表的一行、贴底一行。
/// 只吃 props；带业务状态的钩子在 `useInstall.ts`。
import { useId, useRef } from "react";
import type { MouseEvent, ReactNode } from "react";
import { t, tRich } from "../i18n.ts";
import {
  AgentIcon,
  BusySlot,
  Button,
  CheckRow,
  Checkbox,
  FadeViewport,
  FloatingToast,
  HintMark,
  Mono,
  NoticePanel,
  RiskNote,
  Tag,
  TextField,
  TipLines,
  Toast,
  Tooltip,
  TruncTip,
  useEdgeFades,
} from "../ui/index.ts";
import { FilterRow } from "../FilterRow.tsx";
import type { ScopeProject } from "../scopeView.ts";
import type { ToastText } from "../toastText.ts";
import type { LocationKey, McpFieldSpec } from "../types.ts";
import {
  downloadTip,
  fieldTag,
  fieldText,
  landingParts,
  landingTip,
  locationOfNav,
  navOfLocation,
  type AgentRef,
  type DownloadSource,
  type PlaceNotice,
  type RowMark,
} from "./installView.ts";
import { asSentence } from "../scopeDialogView.ts";
import { copyDetails } from "../diagnostics.ts";
import type { SkillDownloadFailure } from "../netFailure.ts";
import "./install.css";

/// 下载 skill 失败（spec #248、issue #253）：网络那三类（连不上、超时、限流）是灰面板——左端 `!` 看原文、
/// 按类说的主句、「开着代理再试一次」；别的（仓库或分支不在、仓库太大、压缩包解压失败）带原文时同一块灰面板、
/// 不给键（再试一次结果一样，#335），没有原文时照旧一行字，`className` 是那一行的样子。
/// `alwaysRetry`：读的是会变的东西（合集介绍页读仓库的成员，#399），别的原因也给 `再试一次`，一律灰面板
export function DownloadFailure({
  failure,
  className,
  onRetry,
  alwaysRetry = false,
}: {
  failure: SkillDownloadFailure;
  className: string;
  onRetry: () => void;
  alwaysRetry?: boolean;
}) {
  if (!failure.retryWithProxy && !failure.detail && !alwaysRetry)
    return <p className={className}>{failure.message}</p>;
  return (
    <div className="install-failure">
      <NoticePanel
        scope="section"
        message={failure.message}
        technical={failure.detail ?? undefined}
        onCopy={(text) => copyDetails(text)}
        action={
          failure.retryWithProxy
            ? { label: t("common.net.retryWithProxy"), onClick: onRetry }
            : alwaysRetry
              ? { label: t("common.net.retry"), onClick: onRetry }
              : undefined
        }
      />
    </div>
  );
}

/// 位置胶囊要的项目（与位置页筛选行同一份数据，调用方从壳里拿）
export interface InstallPlaces {
  /// 按最近活跃排好的项目（胶囊取前几个，其余收进末位）
  recent: ReadonlyArray<ScopeProject>;
  /// 全部项目，修改生效范围的 `其余 N 个` 用。#665 起没有排序切换，与 `recent` 是同一份（都按最近活跃）
  sorted: ReadonlyArray<ScopeProject>;
}

/// 区块：节名（17 / 600，节下不画线，同设置页，#406）+ 内容。
/// `count`：块名后的计数（`17 个里选了 3`），灰字（`count` 13 / 400 `ink-faint`）
export function InstallBlock({
  label,
  count,
  children,
}: {
  label: string;
  count?: string;
  children: ReactNode;
}) {
  return (
    <section className="install-block">
      <h2 className="install-block__name">
        {label}
        {count ? <span className="install-block__count">{count}</span> : null}
      </h2>
      <div className="install-block__body">{children}</div>
    </section>
  );
}

/// `生效范围`：与 `我的` 筛选行同一种单选胶囊，去掉 `全部`（R9）；悬停项目胶囊，提示框出这个位置的完整落点。
/// `name`：给了（装一个时是名字，几个时是 null）就在胶囊下写两行——结果一句（13 `ink`：`所有项目都能用` /
/// `只在 CardBox 中能用`）+ 落点路径（等宽 12 `ink-faint`，常显，#275）；不给（MCP）就不写。
/// `notice`：落点已有同名的那一句 + `在访达中显示 ↗`（`placeNotice`）——拒绝的、内容相同的一句 13 `ink`；
/// 内容不同的是风险提醒（句首红三角，#511：按安装就覆盖），有软链接指向它时下一行灰字一句后果
export function PlaceBlock({
  places,
  value,
  onChange,
  name,
  notice,
  onReveal,
}: {
  places: InstallPlaces;
  value: LocationKey;
  onChange: (key: LocationKey) => void;
  name?: string | null;
  notice?: PlaceNotice | null;
  onReveal?: (path: string) => void;
}) {
  const landing =
    name === undefined
      ? null
      : landingParts(value, name, (key) => places.sorted.find((p) => p.key === key)?.label);
  return (
    <InstallBlock label={t("market.install.blockPlace")}>
      <FilterRow
        recent={places.recent}
        location={navOfLocation(value)}
        onLocation={(l) => onChange(locationOfNav(l))}
        all={false}
        rowLabel={null}
        tipOf={(p) => landingTip(p.path, name ?? null)}
      />
      {landing ? (
        <div className="install-landing">
          <p className="install-landing__result">{landing.result}</p>
          <p className="install-landing__path">
            <Mono>{landing.path}</Mono>
          </p>
        </div>
      ) : null}
      {notice ? (
        <p className="install-blocked">
          {/* 句后浅键：不垫底，与句子之间一个「 · 」（2026-10-06）；`·` 跟着键走、不留在行尾 */}
          <span>
            {notice.tone === "risk" ? (
              <RiskNote>
                {notice.text}
                {" ·\u00a0"}
                <Button variant="quiet" inline onClick={() => onReveal?.(notice.path)}>
                  {t("market.install.reveal")}
                </Button>
              </RiskNote>
            ) : (
              <>
                {notice.text}
                {" ·\u00a0"}
                <Button variant="quiet" inline onClick={() => onReveal?.(notice.path)}>
                  {t("market.install.reveal")}
                </Button>
              </>
            )}
          </span>
        </p>
      ) : null}
      {notice?.consequence ? <p className="install-consequence">{notice.consequence}</p> : null}
    </InstallBlock>
  );
}

/// 勾选列表那一句是风险提醒（#511）：那一句整句读全、折行，不截断（`install-pick__risk`）
export function PickRisk({ children }: { children: ReactNode }) {
  return (
    <span className="install-pick__risk">
      <RiskNote>{children}</RiskNote>
    </span>
  );
}

/// 一行勾选行此刻的样子：名字后那一句，与不能勾的原因；`path`（MCP）：这个 agent 的配置文件，悬停这一行出
/// `写入 ~/.codex/config.toml`（第二层，#276；不能勾的行悬停出原因，不出它）
export interface AgentRowView {
  note?: string;
  /// 名字后那一句是风险提醒（#511：那里有一份内容不同的同名，勾着就覆盖）
  warn?: string;
  disabledReason?: string;
  path?: string;
  /// 原因背后的精确值（第二层，等宽）：悬停这一行时在原因或 `写入 <路径>` 下另起一行
  detail?: string;
  /// 名字后的「!」说明记号键（MCP 部分写不过去，#512）
  mark?: RowMark;
}

/// 一行名字后的那几句（读屏用）：复选键有 `aria-label`，行里的字不进可访问名，另挂 `aria-describedby` 念出来（#527）。
/// 风险提醒只算勾着的；写不过去的原因 / 说明（`note`）照常；「!」记号键的几句在不能勾的行不出
function rowSay(view: AgentRowView, checked: boolean): string[] {
  const disabled = view.disabledReason !== undefined;
  const first = view.warn && checked && !disabled ? view.warn : view.note;
  return [...(first ? [first] : []), ...(disabled ? [] : (view.mark?.lines ?? []))];
}

/// `给谁用`：勾选行（勾选框 + agent 图标 + 名字 + 名字后一句），两列或一列（粘贴 MCP 配置：
/// 放得下原因句）。不能勾的行画成没勾。
/// 部分写不过去的行名字后一枚「!」说明记号键（`mark`，#512 对齐 #498）：键不能套在行这颗键里，放在行外的槽
/// （`after`）；这一行另挂 `aria-describedby` 指向同样几句，读屏念到这一行时一并念出。每一行都给槽（没有键时给
/// null）：检查回来、换生效范围时结构不变，焦点不丢
export function AgentChecks({
  rows,
  checked,
  onToggle,
  viewOf,
  columns = 2,
}: {
  rows: ReadonlyArray<AgentRef>;
  checked: ReadonlyArray<string>;
  onToggle: (id: string, on: boolean) => void;
  viewOf: (id: string) => AgentRowView;
  columns?: 1 | 2;
}) {
  const markId = useId();
  const views = rows.map((a) => ({ a, view: viewOf(a.id) }));
  return (
    <>
      <div className={columns === 1 ? "install-agents install-agents--one" : "install-agents"}>
        {views.map(({ a, view }) => {
          const disabled = view.disabledReason !== undefined;
          const writesTo = view.path
            ? tRich("market.mcp.writesTo", { path: <Mono inherit>{view.path}</Mono> })
            : null;
          const detail = view.detail ? <Mono inherit>{view.detail}</Mono> : null;
          // 悬停这一行：`写入 <路径>` 与精确值（能勾的行；不能勾的行由原因与精确值占着）
          const tip =
            writesTo && detail ? (
              <>
                <div>{writesTo}</div>
                <div>{detail}</div>
              </>
            ) : (
              (writesTo ?? detail)
            );
          const mark = disabled ? undefined : view.mark;
          // 风险提醒只给勾着的：没勾就不会覆盖。名字由 aria-label 给，里面的提醒读屏念不到，另挂 aria-describedby（#527）
          const warn = view.warn && checked.includes(a.id) && !disabled ? view.warn : undefined;
          const described = rowSay(view, checked.includes(a.id)).length > 0;
          return (
            <CheckRow
              key={a.id}
              size="grid"
              checked={!disabled && checked.includes(a.id)}
              onChange={(on) => onToggle(a.id, on)}
              icon={<AgentIcon id={a.id} name={a.name} />}
              note={warn ? <RiskNote>{warn}</RiskNote> : view.note}
              tip={disabled ? undefined : (tip ?? undefined)}
              disabledReason={view.disabledReason}
              reasonDetail={detail ?? undefined}
              label={a.name}
              after={mark ? <HintMark kind="warn" label={mark.label} lines={mark.lines} /> : null}
              aria-describedby={described ? `${markId}-${a.id}` : undefined}
            >
              {a.name}
            </CheckRow>
          );
        })}
      </div>
      {views.map(({ a, view }) => {
        const lines = rowSay(view, checked.includes(a.id));
        return lines.length > 0 ? (
          <span key={a.id} id={`${markId}-${a.id}`} hidden>
            {lines.join(" ")}
          </span>
        ) : null;
      })}
    </>
  );
}

/// skill 的 `给谁用`（2026-09-27 产品负责人：直接读通用仓库的 agent 不用勾，告诉用户它们会读，其余再勾——
/// 同 `npx skills` 的 Universal 一组）：上面一句 `这些 agent 直接读取这个文件夹，无需选择` + 一排图标与名字（不能点）；
/// 下面其余 agent 的勾选行，有上面一组时加小标 `同时加到`（#275：不说「链接给」，这一页还有「从链接安装」）。直接读取的照样放进安装请求（计划里它们不建链接）。
/// 用户级只有 Cline 这类读 `~/.agents/skills`；项目里 Codex、Cursor、Gemini CLI 等都读 `.agents/skills`
export function SkillAgents({
  rows,
  direct,
  checked,
  onToggle,
  viewOf = () => ({}),
}: {
  rows: ReadonlyArray<AgentRef>;
  direct: ReadonlyArray<string>;
  checked: ReadonlyArray<string>;
  onToggle: (id: string, on: boolean) => void;
  /// 那里已有同名的那一行不能勾、名字后说原因（M14）
  viewOf?: (id: string) => AgentRowView;
}) {
  const readers = rows.filter((a) => direct.includes(a.id));
  const others = rows.filter((a) => !direct.includes(a.id));
  return (
    <>
      {readers.length > 0 ? (
        <div className="install-direct">
          <p className="install-direct__say">{t("market.install.directSay")}</p>
          <ul className="install-direct__list">
            {readers.map((a) => (
              <li key={a.id} className="install-direct__item">
                <AgentIcon id={a.id} name={a.name} />
                <span>{a.name}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {others.length > 0 ? (
        <>
          {readers.length > 0 ? (
            <p className="install-direct__more">{t("market.install.alsoAdd")}</p>
          ) : null}
          <AgentChecks rows={others} checked={checked} onToggle={onToggle} viewOf={viewOf} />
        </>
      ) : null}
    </>
  );
}

/// `要填的`（R10；#276）：两列——左：标签（目录里的说明，`ink`）+ 下一行 `必填 · 密钥` 与键名（等宽 12 `ink-faint`）；
/// 没有说明时标签就是键名（等宽），不再另写一遍。右：输入框（密钥遮住，眼睛看一眼），说明的后半句常显在框下
/// （不放占位里：一打字就没了）。块下一句 `密钥只保存在所选 agent 中，Sophia 不保留`
export function FieldsBlock({
  fields,
  values,
  onChange,
  footer,
}: {
  fields: ReadonlyArray<McpFieldSpec>;
  values: Readonly<Record<string, string>>;
  onChange: (key: string, value: string) => void;
  /// 说明句下面、这一块的最后（「不随仓库提交」）
  footer?: ReactNode;
}) {
  return (
    <InstallBlock label={t("market.install.blockFields")}>
      <div className="install-fields">
        {fields.map((f) => {
          const id = `install-field-${f.key}`;
          const text = fieldText(f);
          return (
            <div key={f.key} className="install-field">
              <label className="install-field__label" id={`${id}-label`} htmlFor={id}>
                {text.keyed ? <Mono inherit>{text.label}</Mono> : <span>{text.label}</span>}
                <span className="install-field__meta">
                  <Tag tone="weak">{fieldTag(f)}</Tag>
                  {text.keyed ? null : <Mono>{f.key}</Mono>}
                </span>
              </label>
              <div className="install-field__input">
                <TextField
                  id={id}
                  labelledBy={`${id}-label`}
                  value={values[f.key] ?? ""}
                  onChange={(v) => onChange(f.key, v)}
                  type={f.secret ? "password" : "text"}
                  revealable={f.secret}
                  mono
                  spellCheck={false}
                  autoComplete="off"
                />
                {text.help ? <p className="install-field__help">{text.help}</p> : null}
              </div>
            </div>
          );
        })}
      </div>
      <p className="install-fields__note">{t("market.install.fieldsNote")}</p>
      {footer}
    </InstallBlock>
  );
}

/// 密钥提醒（S19，spec 2026-10-05-skill-mcp-batch2；#492）：往 git 仓库里的项目文件写像密钥的值时，一个默认不勾的
/// 勾选行「不随仓库提交」，管给谁用里所有会写项目文件的 agent：Claude Code 勾上改存到本地配置，别的 agent 勾上把各自的
/// 项目文件加进 .gitignore。解释不常显，进提示框（悬停这一行、键盘焦点到它时出）：不勾会怎样、勾上各家怎么处理
/// （`keyHintTip`）。放在 `要填的` 最后——先填密钥，再决定要不要；没有那一块时放在 `给谁用` 最后。
/// 想自用的人勾一下，想共享给队友的不受影响。
/// 目标文件已被 git 跟踪的（`tracked`，加进 .gitignore 也挡不住）不出勾选，那一句进一枚「!」说明记号键（短词
/// `含 API Key`，#512 对齐 #498 修改生效范围）：有勾选时跟在勾选行名字后（行外的槽，勾选行另挂 `aria-describedby`
/// 一并念出），没有勾选时单独放在同一个位置。
/// 修改生效范围、「保留这份」的确认框也用这一块（原 `ScopeKeyHint`，#512 合在一处）：勾选行的档与紧挨的正文同一档
/// （DESIGN-components「勾选行 › 字号随场景」）——安装页与修改生效范围跟在 13 / 14 号的字后，小档；「保留这份」紧挨
/// 15 号的确认框正文，默认档（`size="list"`）
export function KeyHintBlock({
  checked,
  onChange,
  tip,
  tracked,
  size = "small",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /// 勾选的提示框文字（`keyHintTip` / `scopeKeyHintTip`）；没有要提醒的为 null，不出勾选
  tip: string | null;
  /// 已被跟踪的那一句（`keyTrackedNote` / `scopeTrackedNote`）；没有为 null
  tracked?: string | null;
  size?: "small" | "list";
}) {
  const markId = useId();
  const line = tracked ? asSentence(tracked) : null;
  const mark =
    line !== null ? <HintMark kind="warn" label={t("mcp.scope.markKey")} lines={[line]} /> : null;
  return (
    <>
      {tip !== null ? (
        <div className="install-keyhint">
          <CheckRow
            size={size}
            checked={checked}
            onChange={onChange}
            tip={tip}
            after={mark}
            aria-describedby={line !== null ? markId : undefined}
          >
            {t("market.install.noCommit")}
          </CheckRow>
          {line !== null ? (
            <span id={markId} hidden>
              {line}
            </span>
          ) : null}
        </div>
      ) : mark ? (
        <div className="install-keyhint-mark">{mark}</div>
      ) : null}
    </>
  );
}

/// 勾选列表的一行（从链接安装的 skill、粘贴 MCP 配置的 MCP）：勾选框 + 名字 + 一句（等宽）+ 可选行尾动作。
/// 整行可点（行里的键与输入框除外）；不能勾的行平贴、不回应悬停，原因写在那一句的位置
export function PickRow({
  checked,
  onChange,
  name,
  label,
  detail,
  blocked,
  action,
  tip,
  pinned = false,
}: {
  /// `"mixed"`＝半选（只有全选那一行用：选了一部分）
  checked: boolean | "mixed";
  onChange: (next: boolean) => void;
  /// 名字；要现起名字时是一个输入框
  name: ReactNode;
  /// 读屏名
  label: string;
  /// 名字后那一句：路径、连接方式（等宽）
  detail?: ReactNode;
  /// 不能勾的原因（`用户级的通用仓库里已经有 pdf`），写在那一句的位置
  blocked?: string | null;
  /// 行尾动作（`在访达中显示 ↗`）
  action?: ReactNode;
  /// 悬停名字时的提示框（第二层：从链接安装每行的仓库内路径，等宽）；不能勾的行也出。
  /// 名字被截断时提示框先写全名、下一行写它
  tip?: ReactNode;
  /// 钉在列表顶上、不随列表滚走（全选那一行）
  pinned?: boolean;
}) {
  const disabled = Boolean(blocked);
  const onRow = (e: MouseEvent<HTMLDivElement>) => {
    if (disabled) return;
    const target = e.target as Element;
    if (target.closest("button, input, textarea, a, label")) return;
    // 半选时点行同点框：全选
    onChange(checked !== true);
  };
  const sayId = useId();
  const says = Boolean(blocked ?? detail);
  const classes = ["install-pick"];
  if (disabled) classes.push("is-blocked");
  if (pinned) classes.push("is-pinned");
  return (
    <div className={classes.join(" ")} data-checkrow={disabled ? undefined : ""} onClick={onRow}>
      <span className="install-pick__box">
        <Checkbox
          checked={!disabled && checked}
          onChange={onChange}
          label={label}
          describedBy={says ? sayId : undefined}
          disabledReason={blocked ?? undefined}
        />
      </span>
      {/* 没有提示框时包层不占盒（display: contents），名字自己是列表网格里的一格。
          名字超过列宽上限被截断时，悬停名字出全名（有 `tip` 时第二行照旧写它）；没截断时只出 `tip` */}
      <Tooltip content={tip}>
        {typeof name === "string" ? (
          <TruncTip content={tip ? <TipLines main={name} detail={tip} /> : name} fit="shrink">
            <span className="install-pick__name">{name}</span>
          </TruncTip>
        ) : (
          <span className="install-pick__name">{name}</span>
        )}
      </Tooltip>
      <span id={says ? sayId : undefined} className="install-pick__detail">
        {blocked ?? detail}
      </span>
      {action ? <span className="install-pick__action">{action}</span> : null}
    </div>
  );
}

/// 自己滚的勾选列表：露 6 行半，被切掉的半行就是「下面还有」——**不加渐隐**（渐隐会把最后一行画成禁用的样子）
export function PickList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="install-picklist" role="group" aria-label={label}>
      {children}
    </div>
  );
}

/// 推入页的滚动区（贴底行上面那一块）：上下被裁掉时边缘渐隐
export function InstallScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const fade = useEdgeFades(ref);
  return (
    <FadeViewport fade={fade} tone="face" className="install-scroll-fade">
      <div ref={ref} className="install-scroll">
        <div className="install-scroll__inner">{children}</div>
      </div>
    </FadeViewport>
  );
}

/// 悬停贴底那一句（skill，#275）出的提示框：`codeload.github.com · 分支 main`，主机名与分支等宽；分支不知道时只写主机名
export function DownloadTip({
  source,
  branch,
}: {
  source: DownloadSource | null;
  branch: string | null;
}) {
  const tip = downloadTip(source, branch);
  const host = <Mono inherit>{tip.host}</Mono>;
  if (tip.branch === null) return host;
  return (
    <>{tRich("market.install.downloadTip", { host, branch: <Mono inherit>{tip.branch}</Mono> })}</>
  );
}

/// 做不成时浮在主动作上方那一窗（8 秒，悬停停表）
export interface InstallFailure {
  key: number;
  toast: ToastText;
}

/// 贴底一行：左边灰字一句去向（skill：`从 GitHub 下载 · 2.1 MB`，悬停出 `tip`——主机名与分支，#275；
/// MCP 不写：勾选行已经说清给谁了，#276）；右边 `取消`（默认键）+ 8 + 墨键主动作。主动作不能按时带原因；
/// 在装时原位换成刻度 + 一句
export function InstallFooter({
  line = "",
  tip,
  label,
  block,
  busy,
  busyLabel,
  failure,
  onDismissFailure,
  onCancel,
  onSubmit,
}: {
  line?: string;
  /// 悬停那一句出的提示框（第二层）；不给时只在一行放不下被截断时出全句
  tip?: ReactNode;
  label: string;
  block: string | null;
  busy: boolean;
  busyLabel: string;
  failure: InstallFailure | null;
  onDismissFailure: () => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  // 第一层没有要等宽的读数（「GitHub」是名字、大小是正文里的数）；主机名与分支在提示框里等宽
  const lineText = <span className="install-foot__line">{line}</span>;
  return (
    <div className="install-foot">
      {tip ? (
        <span className="install-foot__lead">
          <Tooltip content={tip} placement="top" fit="shrink" focusable>
            {lineText}
          </Tooltip>
        </span>
      ) : (
        // 一行放不下截断时悬停出全句（不写原生 title：悬停弹系统灰框）
        <TruncTip content={line} fit="grow">
          {lineText}
        </TruncTip>
      )}
      <span className="install-foot__keys">
        <Button size="row" onClick={onCancel}>
          {t("market.action.cancel")}
        </Button>
        <span className="install-foot__primary">
          {failure ? (
            <FloatingToast key={failure.key} align="end">
              <Toast {...failure.toast} onDismiss={onDismissFailure} onClose={onDismissFailure} />
            </FloatingToast>
          ) : null}
          {/* BusySlot 常驻、busy 走 prop：键忙闲都是同一颗，焦点不丢（#440） */}
          <BusySlot busy={busy} label={busyLabel} className="install-foot__busy">
            {block && !busy ? (
              <Button variant="primary" size="row" disabled disabledReason={block}>
                {label}
              </Button>
            ) : (
              <Button variant="primary" size="row" onClick={() => !busy && onSubmit()}>
                {label}
              </Button>
            )}
          </BusySlot>
        </span>
      </span>
    </div>
  );
}

/// 来历一行：`来自 <作者>`（skill，#307）/ 发布方（MCP）· 句后浅键（`在 GitHub 打开 ↗` / `查看说明 ↗`，不垫底）。
/// 一段带 `tip` 时悬停出它（skill 的 `owner/repo · 仓库内路径`）；浅键带 `tip` 时同样（MCP 的包名，#276）
export function OriginLine({
  parts,
  leave,
}: {
  parts: ReadonlyArray<{ text: string; tip?: ReactNode }>;
  leave?: { label: string; onClick: () => void; tip?: ReactNode } | null;
}) {
  return (
    <p className="install-origin">
      {parts.map((p, i) => (
        <span key={i} className="install-origin__part">
          {i > 0 ? <span className="install-origin__dot">·</span> : null}
          {p.tip ? (
            <Tooltip content={p.tip} focusable>
              <span>{p.text}</span>
            </Tooltip>
          ) : (
            <span>{p.text}</span>
          )}
        </span>
      ))}
      {/* 末尾的外链是这一行的最后一项：句后浅键，不垫底，同样一个 · 隔开（2026-10-06） */}
      {leave ? (
        <span className="install-origin__part">
          <span className="install-origin__dot">·</span>
          <Tooltip content={leave.tip ?? null}>
            <Button variant="quiet" inline onClick={leave.onClick}>
              {leave.label}
            </Button>
          </Tooltip>
        </span>
      ) : null}
    </p>
  );
}
