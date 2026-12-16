import { useEffect, useId, useRef, useState } from "react";
import { CheckRow, Confirm, HintMark, Mono } from "./ui/index.ts";
import { ScopeDests, Unbroken, unbroken } from "./ScopeDialogParts.tsx";
import {
  NO_MARKS,
  blockedNote,
  planFailure,
  scopeConfirmLabel,
  scopeConfirmReason,
  scopeDest,
  type DestProject,
  type ScopeMarks,
} from "./scopeDialogView.ts";
import { api } from "./api.ts";
import { t, tn } from "./i18n.ts";
import {
  skillSameList,
  skillScopeMarks,
  skillScopeReplaces,
  skillScopeRequest,
  skillScopeRow,
  skillScopeRowTip,
  toggleSame,
  type ScopeNames,
} from "./skillScopeView.ts";
import type { LocationKey, PlannedScope, ScopeRequest, ScopeView } from "./types.ts";

/// 选择变了多久之后再问 core（连点几个去处、连勾几次时只问最后那一次）
const PLAN_DELAY_MS = 120;

/// 同名清单最多露几行，其余收进 `还有 N 个`（弹窗在最小窗口 1100 × 560 下不滚动，DESIGN-components「确认框」）
const SAME_ROWS = 3;

/// Skills「修改生效范围」的确认框（#498 第二版画板，与 MCP 同一个样子，`ScopeDialogParts`）：标题 `修改 pdf 的生效范围`，
/// 一列去处单选行（#663：打开时选着现在所在的那一项，选着它时墨键 `移动` 灰着、按下说 `先选一个别的生效范围`），
/// 选中那一项名字后至多两枚记号键（「!」与 git，提示框里说影响），墨键写动作本身。
/// - 打开时问一次还没选去处的计划（各去处的灰项；不比内容，很快）。选一项即问 core 一次计划（只读，防抖，命令在
///   阻塞线程池里跑、不卡窗口）；回来之前墨键灰着 `正在查看影响`、记号不出（换了去处，上一项的记号跟着它走）。
///   请求按选择编号：选择一变就不算新的，只有最近一次发出的那个请求的回答才算（core 按计划号留最近几份，确认时凭号取）
/// - 「内容不同」要比内容，core 只给选着的那一项：由「!」说，墨键随之写 `替换并移到 X`
/// - 不问给谁用：core 用现在用着它的 agent；目标里没有它们的 skill 文件夹的在「!」里说
/// - 项目 → 用户级：去处列表下一张同名清单（`skillSameList`），勾上的删掉；最多露 3 行，其余在 `还有 N 个`；
///   在 git 仓库里的那一行名字后一枚 git 记号键（提示框说那份在 git 仓库里）
/// - 名单（谁不能用）一律来自 core，这里不另算
export function SkillScopeDialog({
  row,
  places,
  fromName,
  names,
  onConfirm,
  onCancel,
  onReveal,
}: {
  row: { sourceId: string; skill: string; domainKey: LocationKey };
  places: { recent: ReadonlyArray<DestProject>; sorted: ReadonlyArray<DestProject> };
  fromName: string;
  names: ScopeNames;
  /// 确认了：凭 core 存着的那份计划执行
  onConfirm: (planId: string, view: ScopeView) => void;
  onCancel: () => void;
  /// 「!」里被替换的那几处的 `在访达中显示`（#633）
  onReveal: (path: string) => void;
}) {
  const from = row.domainKey;
  // 选着的那一项（打开时是现在所在的）与去处（选回现在所在的就没有去处，问的是不带去处的计划）
  const [picked, setPicked] = useState<string>(from);
  const dest = scopeDest(picked, from);
  // 同名清单里勾上的那几份的路径；null＝还没动过，按 core 的默认
  const [cleanup, setCleanup] = useState<string[] | null>(null);
  const [allSame, setAllSame] = useState(false);
  const request: ScopeRequest = skillScopeRequest(
    { sourceId: row.sourceId, skill: row.skill, from },
    dest,
    cleanup,
  );
  const requestKey = JSON.stringify(request);
  // 选择的编号：请求一变（这一次渲染里就）加一，之前的回答都不再算新的
  const [asked, setAsked] = useState({ key: requestKey, n: 0 });
  if (asked.key !== requestKey) setAsked({ key: requestKey, n: asked.n + 1 });
  const [plan, setPlan] = useState<{ asked: number; planned: PlannedScope } | null>(null);
  // 计划问不出来：错误串原样留着（两层，`planFailure` 拆）
  const [failure, setFailure] = useState<{ asked: number; error: string } | null>(null);
  useEffect(() => {
    let live = true;
    const n = asked.n;
    const timer = window.setTimeout(
      () => {
        api.planSkillScope(JSON.parse(asked.key) as ScopeRequest).then(
          (planned) => {
            if (!live) return;
            setPlan({ asked: n, planned });
            setFailure(null);
          },
          (error) => live && setFailure({ asked: n, error: String(error) }),
        );
      },
      plan === null ? 0 : PLAN_DELAY_MS,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // 只随选择的编号变：计划回来不再触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked.n]);

  const current = asked.key === requestKey ? asked.n : asked.n + 1;
  const fresh = plan !== null && plan.asked === current;
  // 这一次的计划问不出来（照「出错要给出口」）：原因句进「!」；说不清的内部错误原文进详情、旁边 `再试一次`
  const failed =
    dest !== null && failure !== null && failure.asked === current
      ? planFailure(failure.error, names.place(dest))
      : null;
  // 手上最近的一份（可能过期）：只认选上的那一项自己的（勾同名清单时去处没变，记号与清单不闪）；
  // 换了去处、新的回来之前没有，记号不出
  const view = plan?.planned.view ?? null;
  const shaped = dest !== null && view?.dest?.key === dest ? view : null;
  const same = skillSameList(shaped, names, cleanup);
  const sameRows = same === null ? [] : allSame ? same.rows : same.rows.slice(0, SAME_ROWS);
  const sameHidden = same === null ? 0 : same.rows.length - sameRows.length;
  const blocked =
    dest === null ? null : (failed?.blocked ?? (fresh ? (view?.blocked ?? null) : null));
  // 拦下的原因（core 的一句，或问不出来）进「!」，墨键的提示框照样说
  const marks: ScopeMarks =
    dest === null
      ? NO_MARKS
      : failed !== null
        ? failed.marks
        : blocked !== null
          ? { warn: [blockedNote(blocked, names.place(dest))], git: [] }
          : shaped === null
            ? NO_MARKS
            : skillScopeMarks(shaped, names);
  const label = scopeConfirmLabel(
    dest === null ? null : names.place(dest),
    skillScopeReplaces(shaped, dest),
  );
  // 按下 `还有 N 个`：焦点落到第一个新出现的那一行（那颗键没了，不掉回页面开头）
  const sameBox = useRef<HTMLDivElement>(null);
  // 在 git 仓库里的那几行：git 记号的那一句也挂成行的描述，读屏念到这一行时一并念出
  const gitTipId = useId();
  const firstNewSame = useRef<number | null>(null);
  useEffect(() => {
    const at = firstNewSame.current;
    if (at === null || !allSame) return;
    firstNewSame.current = null;
    sameBox.current?.querySelectorAll<HTMLElement>('[role="checkbox"]')[at]?.focus();
  }, [allSame]);

  return (
    <Confirm
      scrollBody
      initialFocus="checked"
      title={t("mcp.scope.title", { name: row.skill })}
      confirmLabel={label}
      confirmDisabledReason={scopeConfirmReason(dest, blocked, !fresh)}
      onConfirm={() => {
        if (dest !== null && blocked === null && fresh && plan !== null)
          onConfirm(plan.planned.planId, plan.planned.view);
      }}
      onCancel={onCancel}
    >
      <div className="mcp-scope">
        <ScopeDests
          places={places}
          fromKey={from}
          fromName={fromName}
          picked={picked}
          onPick={(key) => {
            setPicked(key);
            setCleanup(null);
            setAllSame(false);
          }}
          rowView={(key) => {
            const tip = dest === key ? skillScopeRowTip(shaped, key) : null;
            return {
              ...skillScopeRow(view, key),
              tip:
                tip === null ? undefined : (
                  <>
                    <div>{tip.head}</div>
                    <Mono path inherit>
                      {tip.path}
                    </Mono>
                  </>
                ),
            };
          }}
          marks={marks}
          onRetry={() => setAsked({ key: requestKey, n: asked.n + 1 })}
          onReveal={onReveal}
        />
        {blocked === null && same !== null ? (
          <div className="mcp-scope__same">
            <p className="mcp-scope__sametitle">
              <Unbroken text={same.title} />
            </p>
            <div className="mcp-scope__check" ref={sameBox}>
              {sameRows.map((r, i) => (
                <CheckRow
                  key={r.id}
                  size="small"
                  checked={r.checked}
                  onChange={(on) => setCleanup(toggleSame(shaped, cleanup, r.paths, on))}
                  note={r.note}
                  after={
                    r.git === undefined ? null : (
                      <HintMark kind="git" lines={[r.git]} renderLine={unbroken} />
                    )
                  }
                  aria-describedby={r.git === undefined ? undefined : `${gitTipId}-${i}`}
                >
                  {r.label}
                </CheckRow>
              ))}
              {sameRows.map((r, i) =>
                r.git === undefined ? null : (
                  <span key={r.id} id={`${gitTipId}-${i}`} hidden>
                    {r.git}
                  </span>
                ),
              )}
            </div>
            {sameHidden > 0 ? (
              <span className="mcp-scope__more">
                <button
                  type="button"
                  className="mcp-scope__morekey"
                  onClick={() => {
                    firstNewSame.current = sameRows.length;
                    setAllSame(true);
                  }}
                >
                  {tn("skills.scope.sameMore", sameHidden)}
                </button>
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </Confirm>
  );
}
