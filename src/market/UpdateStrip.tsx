import { t } from "../i18n.ts";
import { FloatingToast, NoticePanel, Toast } from "../ui/index.ts";
import type { NoticeSwap } from "../ui/index.ts";
import type { UpdateFailure, UpdateProgress } from "../types.ts";
import {
  failureSentence,
  failureTip,
  onlyTheseLabel,
  progressLabel,
  stripKeys,
  stripPieces,
  stripTip,
} from "./updateView.ts";
import "./Update.css";

/// 有更新的一次性提示条（DESIGN「发现与安装 › 有更新」，画板 01 / 11）：筛选行下，灰面板的一次性说明用法
/// （`NoticePanel` 没有 `!`、能关、能进出，上下各 16、宽 776），两颗紧凑默认键：`2 个 skill 有新版本` · `只看这些` · `全部更新` · ×。
///
/// - 句子写名字（#605）：1 个 `web-access 有新版本`，键换成单数 `只看这个` · `更新`；2 个两个名字都写；3 个及以上
///   `ask-matt 等 18 个 skill 有新版本`（名字按表格里的先后，写排在最前的）。名字最宽 200，放不下截「…」，提示框里写全
/// - `全部更新` 在等时原位 `正在更新 3 / 18`（#605，每处理完一个加一）
/// - `全部更新` 之后有没更新成的：这一条换成红三角 + `N 个 skill 没更新：名字 原因`（按原因归并，提示框一个原因一行）+
///   `只看这些` + 有能重试的才给的 `再试一次` + ×；× ＝收起，这一批也不再提（#605 画板 2A）
///
/// - `只看这些` 让表格只列这些行，键换成 `显示全部`（过滤由页面做，这里只报按下）
/// - × ＝这一批不再提（`useSkillUpdates().dismiss`：记下此刻各个新版本的 tree SHA）；之后出了不同的版本才再出
/// - `全部更新` 在等时原位 `正在更新`；被限流 / 做不成时 `notice` 浮在条下右端（在触发处说，不弹窗、不重试）
/// - 与表格上方别的提示排一个队（#418，`useNoticeQueue`）：失效链接在它前面，一次只露一条（页面排）
///
/// 接法（T11）：
/// ```tsx
/// const u = useSkillUpdates({ active: true, onFilesChanged: rescan });
/// const scoped = scopeUpdates(u.updates, scope);
/// <UpdateStrip
///   open={stripOpen(u.stripVisible, scoped)}
///   names={scoped.map((u) => u.name)}
///   onlyThese={u.onlyThese}
///   onToggleOnly={() => u.setOnlyThese(!u.onlyThese)}
///   onUpdateAll={() => u.updateAll(scoped)}
///   onDismiss={u.dismiss}
///   busy={u.busy === "strip"}
///   notice={u.noticeFor("strip")}
///   noticeAt={u.notice?.at}
///   onNoticeDone={u.clearNotice}
/// />
/// ```
export interface UpdateStripProps {
  open: boolean;
  /// 当前位置里有新版本的 skill 名，按表格里的先后
  names: string[];
  /// 表格此刻只列这些行
  onlyThese: boolean;
  onToggleOnly: () => void;
  onUpdateAll: () => void;
  /// 按 ×
  onDismiss: () => void;
  /// `全部更新` 在等
  busy?: boolean;
  /// 在等时的进度：`正在更新 3 / 18`
  progress?: UpdateProgress | null;
  /// `全部更新` 之后没更新成的（当前位置里的）：给了且不空，这一条换成说它们
  failures?: UpdateFailure[] | null;
  /// 「没更新」那一条的 `再试一次`（只在有能重试的时出）
  onRetry?: () => void;
  /// 「没更新」那一条的 ×
  onDismissFailures?: () => void;
  /// 在这里按下之后要说的一句（`GitHub 暂时限流，稍后再试`）
  notice?: string | null;
  /// 这一句是哪一刻出的：换了就从头计时
  noticeAt?: number;
  onNoticeDone?: () => void;
  /// 上方的间距归宿主（紧跟位置页的筛选行时）
  flush?: boolean;
  /// 下面还压着几条提示（排队，见 NoticePanel `useNoticeQueue`）
  stacked?: number;
  /// 排队的换条，原样交给 NoticePanel（「还有 N 条」那根拉绳归队位，见 `NoticeQueueCord`）
  swap?: NoticeSwap;
}

export function UpdateStrip({
  open,
  names,
  onlyThese,
  onToggleOnly,
  onUpdateAll,
  onDismiss,
  busy = false,
  progress = null,
  failures = null,
  onRetry,
  onDismissFailures,
  notice = null,
  noticeAt,
  onNoticeDone,
  flush = false,
  stacked = 0,
  swap,
}: UpdateStripProps) {
  const failing = failures !== null && failures.length > 0;
  const busyLabel = busy ? progressLabel(progress) : undefined;
  const keys = stripKeys(names.length, onlyThese);
  // 更新不成的那一句锚在被按的那颗键下（灰面板键的公开钩子 data-hint-action；2026-09-30：原来锚在整条、
  // 右对齐到 ×）；键不在了（提示条收起）就落在提示条上
  const anchorLabel = failing ? t("market.action.retry") : keys.update;
  const panel = failing ? (
    <NoticePanel
      scope="section"
      open={open}
      onClose={onDismissFailures ?? onDismiss}
      flush={flush}
      stacked={stacked}
      swap={swap}
      oneLine
      message={failureSentence(failures)}
      tip={failureTip(failures).map((line) => (
        <div key={line}>{line}</div>
      ))}
      action={{ label: onlyTheseLabel(onlyThese), onClick: onToggleOnly }}
      secondary={
        failures.some((f) => f.retryable) && onRetry
          ? { label: t("market.action.retry"), onClick: onRetry, busy: busyLabel }
          : undefined
      }
    />
  ) : (
    <NoticePanel
      scope="section"
      mark="new"
      open={open}
      onClose={onDismiss}
      flush={flush}
      stacked={stacked}
      swap={swap}
      oneLine
      dismissTitle={t("market.update.dismiss")}
      action={{ label: keys.only, onClick: onToggleOnly }}
      secondary={{ label: keys.update, onClick: onUpdateAll, busy: busyLabel }}
      message={stripPieces(names).map((piece, i) =>
        typeof piece === "string" ? (
          piece
        ) : (
          <span key={i} className="update-strip__name">
            {piece.name}
          </span>
        ),
      )}
      tip={stripTip(names)}
    />
  );
  // 不另包一层：宿主据灰面板根上的 `data-hint="open"` 写 `:has(> …)` 让间距（`flush`），多包一层就认不到了
  return (
    <>
      {panel}
      {notice !== null && open ? (
        <FloatingToast
          key={noticeAt}
          align="end"
          anchor={(probe) =>
            probe.previousElementSibling?.querySelector(`[data-hint-action="${anchorLabel}"]`) ??
            probe.previousElementSibling
          }
        >
          <Toast kind="cannot" message={notice} onDismiss={onNoticeDone} />
        </FloatingToast>
      ) : null}
    </>
  );
}
