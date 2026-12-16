import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button, Details, HintMark, RadioRow, SentenceKey } from "./ui/index.ts";
import {
  markLabels,
  markLines,
  markReveals,
  markSteps,
  SCOPE_FOLDED,
  scopeDestList,
  type DestProject,
  type ScopeFold,
  type ScopeMarks,
} from "./scopeDialogView.ts";
import { copyDetails } from "./diagnostics.ts";
import { t, tn } from "./i18n.ts";
import "./ScopeDialog.css";

/// 修改生效范围确认框两页共用的几块（MCP 的 `McpScopeDialog`、Skills 的 `SkillScopeDialog`，#498 第二版画板、#663）：
/// 去处列表（一列单选行 + `其余 N 个 ˅` 原地显示）、选中那一项名字后的「!」与 git 记号。各页自己算每一项能不能去、
/// 记号里说什么；这里只管长相与交互

/// 一个去处单选行此刻的样子：灰着的原因（悬停、按下即说）、名字后的小字（去不了的短句）、
/// 选上之后的悬停提示框（第二层：路径）
export interface ScopeRowView {
  disabledReason?: string;
  note?: string;
  tip?: ReactNode;
}

/// 去处列表：一列单选行（RadioRow 列表档）——`所有项目（用户级）`、现在所在的项目、最近活跃的 3 个，其余收着（`scopeDestList`）。
/// 不带块名（#663：标题已说是修改生效范围，现在所在的那一项选着，不再写 `移到`），读屏名 `生效范围`。
/// - 现在所在的那一项照常墨色、**打开时选着它**，名字后小字 `现在在这里`；选回它就是没改（墨键灰着，各页用 `scopeDest`）。
///   打开时焦点落在它上面（`Confirm` 的 `initialFocus="checked"`），上下键在能选的单选行之间移动（`RadioRow`）
/// - 去不了的灰着（原生 disabled：读屏报不可用、键盘选不上，原因经提示框说）
/// - 列表下一句 `其余 N 个 ˅`（整句键 `SentenceKey`，字与单选行的名字左对齐）：按下其余项目原地接在后面、同一种单选行，
///   焦点落到第一个新出现的那一行（灰着的落到它接焦点的提示框包层）；这一句挪到最后、换成 `收起 ˄`，按下收回——
///   收着时选中的那一项不藏；这一句留在视口里原来的位置、焦点留在它上面（同合集页的长节，#657）。高过窗口时随正文滚
/// - 选中的那一项名字后跟 `marks`（`ScopeMarkKeys`）
export function ScopeDests({
  places,
  fromKey,
  fromName,
  picked,
  onPick,
  rowView,
  marks,
  onRetry,
  onReveal,
}: {
  places: { recent: ReadonlyArray<DestProject>; sorted: ReadonlyArray<DestProject> };
  /// 这一行现在所在的生效范围
  fromKey: string;
  fromName: string;
  /// 选着的那一项：打开时是 `fromKey`
  picked: string;
  onPick: (key: string) => void;
  /// 别的去处的样子（现在所在的那一项不问：照常可选、名字后 `现在在这里`）
  rowView: (key: string) => ScopeRowView;
  /// 选中那一项名字后的记号；计划回来之前给空的（不出）
  marks: ScopeMarks;
  /// 计划问不出来（`marks.fault`）时 `再试一次`：重新问一次
  onRetry?: () => void;
  /// 「!」里的 `在访达中显示`（#633：被替换的那几处）；不给就不出
  onReveal?: (path: string) => void;
}) {
  const [fold, setFold] = useState<ScopeFold>(SCOPE_FOLDED);
  const { list, hidden, key } = scopeDestList(places, fromKey, fromName, picked, fold);
  const group = useRef<HTMLDivElement>(null);
  const groupId = useId();
  const marksId = useId();
  const marked = marks.warn.length > 0 || marks.git.length > 0 || marks.fault !== undefined;
  // 拉开后焦点落到哪一行（第一个新出现的）；收起时这一句在视口里的位置（收起后把滚动补回去，焦点放回它上面）
  const focusRow = useRef<string | null>(null);
  const keepAt = useRef<{ el: HTMLElement; top: number } | null>(null);
  const listNow = useRef(list);
  listNow.current = list;
  useLayoutEffect(() => {
    const keep = keepAt.current;
    keepAt.current = null;
    if (keep) {
      // WKWebView 没有滚动锚定：上面的行没了，这一句会整个往上缩，补回滚动让它留在原处
      const scroller = scrollerOf(keep.el);
      if (scroller) scroller.scrollTop += keep.el.getBoundingClientRect().top - keep.top;
      // 点鼠标时 WebKit 不把焦点给按钮：明确放回这一句
      keep.el.focus({ preventScroll: true });
    }
    const at = focusRow.current;
    focusRow.current = null;
    if (at === null) return;
    const i = listNow.current.findIndex((p) => p.key === at);
    const row = group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[i];
    if (row === undefined) return;
    const target = row.disabled ? row.closest<HTMLElement>("[tabindex]") : row;
    target?.focus();
  }, [fold]);
  return (
    <div className="mcp-scope__destblock">
      <div
        ref={group}
        id={groupId}
        role="radiogroup"
        aria-label={t("mcp.scope.destLabel")}
        className="mcp-scope__dests"
      >
        {list.map((p) => {
          const v: ScopeRowView =
            p.key === fromKey ? { note: t("mcp.scope.here") } : rowView(p.key);
          return (
            <RadioRow
              key={p.key}
              checked={picked === p.key}
              onSelect={() => onPick(p.key)}
              disabledReason={v.disabledReason}
              note={v.note}
              tip={v.tip}
              after={
                picked === p.key && marked ? (
                  <ScopeMarkKeys marks={marks} onRetry={onRetry} onReveal={onReveal} />
                ) : null
              }
              describedBy={picked === p.key && marked ? marksId : undefined}
            >
              {p.label}
            </RadioRow>
          );
        })}
        <span id={marksId} hidden>
          {[marks.fault?.short ?? "", ...markLines(marks.warn), ...marks.git]
            .filter(Boolean)
            .join(" ")}
        </span>
      </div>
      {key !== null ? (
        <div className="mcp-scope__rest">
          <SentenceKey
            glyph={key === "more" ? "down" : "up"}
            expanded={key === "less"}
            controls={groupId}
            onClick={(e) => {
              if (key === "more") {
                focusRow.current = hidden[0]?.key ?? null;
                setFold({ open: true, kept: null });
              } else {
                keepAt.current = {
                  el: e.currentTarget,
                  top: e.currentTarget.getBoundingClientRect().top,
                };
                setFold({ open: false, kept: picked });
              }
            }}
          >
            {key === "more" ? tn("common.rest.count", hidden.length) : t("common.rest.less")}
          </SentenceKey>
        </div>
      ) : null}
    </div>
  );
}

/// 一个元素外面最近的那层滚动容器（确认框钉住标题与键区时滚的正文）
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if (overflow === "auto" || overflow === "scroll") return p;
  }
  return null;
}

/// 句中带连字符的名字（skill 名 `release-notes`、项目名 `sophia-site`）：WebKit 会在连字符处折行，名字被拆成两半。
/// 这样的词各包一层不折行的 span，别处照常折
const HYPHENATED = /[\w.@]+(?:-[\w.@]+)+/g;

export function Unbroken({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(HYPHENATED)) {
    const i = m.index ?? 0;
    if (i > at) out.push(text.slice(at, i));
    out.push(
      <span key={i} className="mcp-scope__word">
        {m[0]}
      </span>,
    );
    at = i + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/// 提示框里的一条：名字不在连字符处折行
export const unbroken = (text: string) => <Unbroken text={text} />;

/// 选中那一项名字后至多两枚说明记号键（`HintMark`，#498 2026-10-12）：「!」在前、git 在后；哪一样没有句子就不出那一枚。
/// 「!」带一个短词（取最要紧的一件，`markLabels`），git 只有图标（2026-10-12 产品负责人：git 记号不用说明），完整的句子
/// 在提示框里。原来后果区是 `aria-live` 的，挪进提示框后另挂一段（藏着的）给选中的单选行作 `aria-describedby`，选中时一并念出。
///
/// **短词放不下时依次收**（384 宽的弹窗，长项目名 + 短词时；DESIGN-components「说明记号键」）：把「!」的短词换成更短的写法
/// （拦下的原因换成 `无法移到 X`），还放不下只留图标——不折行、不把行撑高。
/// 量的是这一行：任何一段被挤得溢出（名字被压、短词出界）就退一步；记号内容一变从头量。
///
/// 计划问不出来、又说不清原因（`marks.fault`）：「!」换成详情（原文 + `复制详情`），短词 `读取 X 时出错`，后面一颗紧凑默认键
/// `再试一次`（照「出错要给出口」）
export function ScopeMarkKeys({
  marks,
  onRetry,
  onReveal,
}: {
  marks: ScopeMarks;
  onRetry?: () => void;
  onReveal?: (path: string) => void;
}) {
  const fault = marks.fault;
  const steps = markSteps(fault ? [fault.short, fault.compact] : markLabels(marks.warn));
  const key = JSON.stringify(steps);
  const [fit, setFit] = useState({ key, step: 0 });
  const step = fit.key === key ? fit.step : 0;
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (step >= steps.length - 1) return;
    // 这一行：去处列表里的一项（单选行外面那一层，名字与记号都在里面）
    const line = box.current?.closest<HTMLElement>('[role="radiogroup"] > *');
    if (!line) return;
    const over = [line, ...Array.from(line.querySelectorAll<HTMLElement>("*"))].some(
      (el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1,
    );
    if (over) setFit({ key, step: step + 1 });
  }, [key, step, steps.length]);
  const label = steps[step] ?? undefined;
  const warnLines = markLines(marks.warn);
  const gitLines = marks.git;
  return (
    <span ref={box} className="mcp-scope__marks">
      {/* git 在前、警示在后（2026-10-12 产品负责人） */}
      {gitLines.length > 0 ? <HintMark kind="git" lines={gitLines} renderLine={unbroken} /> : null}
      {fault ? (
        <>
          <Details
            size="row"
            text={fault.detail}
            label={label}
            onCopy={(raw) => copyDetails(raw)}
          />
          {onRetry ? (
            <span className="mcp-scope__retry">
              <Button size="compact" onClick={onRetry}>
                {t("common.data.retry")}
              </Button>
            </span>
          ) : null}
        </>
      ) : warnLines.length > 0 ? (
        <HintMark
          kind="warn"
          lines={warnLines}
          label={label}
          renderLine={unbroken}
          reveal={
            onReveal
              ? {
                  label: t("skills.scope.revealReplaced"),
                  paths: markReveals(marks.warn),
                  onReveal,
                }
              : undefined
          }
        />
      ) : null}
    </span>
  );
}
