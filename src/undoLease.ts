/// 撤销随提示条走（DESIGN「撤销：再点一次能不能准确复原」，#509）：带暂存的撤销（删原件、市场装 / 更新），
/// 带 `撤销` 的那一窗提示条在，撤销就在；那一窗真正消失（到点淡出、被关掉、被下一窗顶掉、切走卸下）时撤销作废，
/// 后端暂存的那几份当场移进废纸篓，⌘Z 也不再指着它——看得见撤销键才能撤销。
/// 悬停 / 焦点在提示条上时它停表不走，撤销照旧在。
///
/// 提示条挂上与卸下由 `Toast` 报（`ToastAction.lease`：`show` / `hide`）。卸下之后等一拍再作废：
/// 开发版的 StrictMode 会把刚挂上的提示条卸一次再挂回来，同一个提示条换一份位置重挂也是先卸后挂，都不算消失。
/// 一直没挂上（结果出来时页面已切走）的，过 `UNSHOWN_MS` 作废：不让暂存的东西留到退出。

/// 一直没挂上提示条的撤销多久作废：比带撤销的那一窗停留（6 秒）长，给结果出来之后重扫、挂上留足时间
export const UNSHOWN_MS = 20_000;

export interface UndoLease {
  /// 撤销键、⌘Z 要撤时先拿：撤销还在就拿走（之后提示条消失不再收尾）、返回 true；已作废或已撤过返回 false
  take(): boolean;
  /// 带这个撤销的提示条挂上了
  show(): void;
  /// 带这个撤销的提示条卸下了：等一拍，那时没有再挂上就作废
  hide(): void;
  /// 不经提示条直接作废（结果没挂成提示条、页面收起）
  end(): void;
  /// 撤销此刻还在（没作废、没撤过）
  readonly live: boolean;
}

/// `onEnd` 只在作废时调一次（撤过的不调）：告诉后端收尾（`api.releaseUndo`）、⌘Z 不再指着它。
/// `later` 是「过 ms 毫秒再跑」（不给 ms 是等一拍），测试里换成手动的
export function undoLease(
  onEnd: () => void,
  later: (fn: () => void, ms?: number) => void = runLater,
): UndoLease {
  let state: "live" | "taken" | "ended" = "live";
  let shown = 0;
  let everShown = false;
  const end = () => {
    if (state !== "live") return;
    state = "ended";
    onEnd();
  };
  later(() => {
    if (!everShown) end();
  }, UNSHOWN_MS);
  return {
    take() {
      if (state !== "live") return false;
      state = "taken";
      return true;
    },
    show() {
      shown += 1;
      everShown = true;
    },
    hide() {
      shown = Math.max(0, shown - 1);
      later(() => {
        if (shown === 0) end();
      });
    },
    end,
    get live() {
      return state === "live";
    },
  };
}

/// 默认的「过一会儿再跑」。在 node 里（测试）不为它留着进程
function runLater(fn: () => void, ms?: number) {
  const timer: unknown = setTimeout(fn, ms ?? 0);
  (timer as { unref?: () => void }).unref?.();
}
