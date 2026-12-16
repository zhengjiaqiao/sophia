/// 「有更新」的状态与动作（spec 2026-09-27-skill-mcp-market R14 R15 R16）。
///
/// - **何时查**：SKILLS 页挂上时调一次 `marketCheckUpdates(false)`——距上次超过 6 小时、开关开着才真去联网，
///   这两条由 core 管；设置里的 `立即检查` 传 true。自动检查的失败与限流一句不说（检查本身不另外提示）。
/// - **在触发处说**：用户按下的（`立即检查`、提示条的 `全部更新`、抽屉的 `更新`）被限流或做不成，`notice`
///   记下是哪一处按的，那一处浮起一句；不弹窗、不自动重试。
/// - **更新**：涉及的 skill 本地都没改过就直接更新、底部居中纸窗带 `撤销`；有改过的先出确认框（`confirm`），
///   按了才传 `overwriteModified`。后端每处理完一个报一次是哪一个、成没成（#619）：更新成的当场从列表里拿掉
///   （那一行的键随之消失），没成的当场记下原因；还没处理完的各行在 `rows` 里（排队中 / 正在更新）。撤销仍是整批一次、
///   把拿掉的放回。撤销随纸窗走（#509，`undoLease`）：
///   纸窗消失（到点、被下一次更新顶掉、页面卸下）撤销就作废，换下的旧版当场移进废纸篓，⌘Z 也不再撤它。
///
/// 状态放在模块里的一份 store（`createUpdateStore`）：SKILLS 页与设置页看的是同一份结果——设置里查完，
/// 回到 SKILLS 页提示条就在。store 不碰 React，tests/market-update.test.ts 换假的 core 直接测。

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api.ts";
import { errorSentence } from "../backendError.ts";
import { subscribeLocale, t } from "../i18n.ts";
import { undoLease, type UndoLease } from "../undoLease.ts";
import type {
  InstallOutcome,
  SyncReport,
  UpdateCheck,
  UpdateFailure,
  UpdateInfo,
  UpdateProgress,
  UpdateTarget,
} from "../types.ts";
import { skillUndoFailure } from "./installView.ts";
import {
  afterUpdate,
  dismissBatch,
  fallbackNotice,
  needsConfirm,
  restoreUpdates,
  resultsOf,
  updateKey,
  updatedToast,
  type UpdateToastModel,
} from "./updateView.ts";

/// 这一批里还没处理完的一行：排队中（键锁住变淡）、正在更新（键原位换成刻度 + `正在更新`），#619
export type RowPhase = "queued" | "updating";

/// 谁按的：自动检查、设置的 `立即检查`、提示条的 `全部更新`、某一行抽屉的 `更新`（`row:` + updateKey）
export type UpdateTrigger = "auto" | "settings" | "strip" | `row:${string}`;

export function rowTrigger(u: { location: string; name: string }): UpdateTrigger {
  return `row:${updateKey(u)}`;
}

/// 接 core 的几条命令；默认是 api.ts，测试里换成假的
export interface UpdateBackend {
  check(force: boolean): Promise<UpdateCheck>;
  /// 每处理完一个调一次 `progress`（#605）
  update(
    targets: UpdateTarget[],
    overwriteModified: boolean,
    progress: (p: UpdateProgress) => void,
  ): Promise<InstallOutcome>;
  undo(undoId: string): Promise<SyncReport>;
  /// 纸窗消失、撤销作废：换下的旧版当场移进废纸篓
  release(undoId: string): Promise<unknown>;
  dismiss(treeShas: string[]): Promise<void>;
}

export interface UpdateSnapshot {
  /// 拿到过一次查更新的结果（设置里 `· 2 个有更新` 只在拿到之后写）
  loaded: boolean;
  /// 全部位置的新版本；当前位置的由页面按 `scopeUpdates` 筛
  updates: UpdateInfo[];
  checkedAt: number | null;
  /// core 说这一批没被 × 掉
  stripVisible: boolean;
  /// 正在查：谁按的
  checking: UpdateTrigger | null;
  /// 正在更新：谁按的
  busy: UpdateTrigger | null;
  /// 正在更新的进度（处理完几个 / 一共几个，#605）；还没收到时为 null
  progress: UpdateProgress | null;
  /// 正在更新的这一批（开始时的那几条，#619）：整批进行中提示条那一句、`只看这些` 按它，行逐个拿掉也不跳；
  /// 不在更新时为 null
  batch: UpdateInfo[] | null;
  /// 这一批里还没处理完的各行（`updateKey` → 排队中 / 正在更新，#619）；处理完的（成没成）不在里面
  rows: Record<string, RowPhase>;
  /// 每个 skill 最近一次没更新成的原因（`updateKey` → 那一条）：抽屉末尾说 `上次没更新成：原因`；再更新时换掉
  failed: Record<string, UpdateFailure>;
  /// `全部更新` 之后没更新成的那几个（#605 画板 2A）：提示条换成说它们，关掉或都更新成了才收起
  failureStrip: UpdateFailure[] | null;
  /// 在触发处浮起的一句（限流、做不成）；`at` 让同一处连着两次时从头计时
  notice: { trigger: UpdateTrigger; text: string; at: number } | null;
  /// 有本地改动，等用户确认
  confirm: { targets: UpdateInfo[]; trigger: UpdateTrigger } | null;
  /// 更新之后底部居中那一窗；`undoId` 非空才给 `撤销`，`lease` 是这次撤销（随这一窗走，交给 `撤销` 键）
  result: {
    toast: UpdateToastModel;
    undoId: string | null;
    at: number;
    lease: UndoLease | null;
  } | null;
  /// 撤销在等
  undoing: boolean;
  /// 设置里按了 `查看 N 个更新`：SKILLS 页挂上时打开 `只看这些`，接过去就清掉
  wantOnlyThese: boolean;
}

const EMPTY: UpdateSnapshot = {
  loaded: false,
  updates: [],
  checkedAt: null,
  stripVisible: false,
  checking: null,
  busy: null,
  progress: null,
  batch: null,
  rows: {},
  failed: {},
  failureStrip: null,
  notice: null,
  confirm: null,
  result: null,
  undoing: false,
  wantOnlyThese: false,
};

export interface UpdateStore {
  get(): UpdateSnapshot;
  subscribe(listener: () => void): () => void;
  /// 文件真的变了（更新、撤销成了）：页面据此重扫
  onFilesChanged(listener: () => void): () => void;
  /// 查一次。同一时刻只查一次，重复的按下直接等那一次
  check(force: boolean, trigger: UpdateTrigger): Promise<void>;
  /// 按 ×：这一批不再提
  dismiss(): Promise<void>;
  /// 「没更新」那一条的 ×：收起，这一批也不再提
  dismissFailures(): Promise<void>;
  /// 「没更新」那一条的 `再试一次`：只重试能重试的
  retryFailed(): Promise<void>;
  /// 设置的 `查看 N 个更新`：请 SKILLS 页打开 `只看这些`（`take` 接过去）
  askOnlyThese(): void;
  takeOnlyThese(): boolean;
  /// 按 `全部更新` / `更新`：有本地改动先确认，否则直接更新
  request(targets: UpdateInfo[], trigger: UpdateTrigger): Promise<void>;
  /// 确认框里按了 `全部更新` / `更新`
  confirm(): Promise<void>;
  cancel(): void;
  /// 纸窗里的 `撤销`（也是 ⌘Z，只在纸窗还在时）
  undo(): Promise<void>;
  clearNotice(): void;
  /// 纸窗消失：带撤销的那一次随之作废
  clearResult(): void;
  /// 页面卸下：确认框、纸窗、浮起的一句都收起（结果留着）
  clearTransient(): void;
}

export function createUpdateStore(
  backend: UpdateBackend,
  /// 撤销作废之前等的那一拍（`undoLease`）；测试里换成手动的
  later?: (fn: () => void) => void,
): UpdateStore {
  let state: UpdateSnapshot = EMPTY;
  const listeners = new Set<() => void>();
  const changed = new Set<() => void>();
  let inflight: Promise<void> | null = null;
  /// 上一次更新拿掉的：撤销时放回（整批进行中逐个记进来）
  let removed: UpdateInfo[] = [];
  /// 第几次更新：进度只认这一次的
  let runs = 0;

  const set = (patch: Partial<UpdateSnapshot>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  const say = (trigger: UpdateTrigger, text: string) =>
    trigger === "auto" ? undefined : set({ notice: { trigger, text, at: Date.now() } });
  const filesChanged = () => changed.forEach((l) => l());
  /// 纸窗要收起：它带的撤销随之作废（撤过的、没有撤销的什么都不做）
  const dropResult = () => {
    state.result?.lease?.end();
    set({ result: null });
  };
  /// 这次更新的撤销：作废时告诉后端收尾、纸窗还是这一窗就收起（它已卸下，比如页面切走了）
  const leaseFor = (undoId: string) => {
    const lease = undoLease(() => {
      void backend.release(undoId).catch(() => undefined);
      if (state.result?.lease === lease) set({ result: null });
    }, later);
    return lease;
  };

  /// 后端报来一次进度（#619）：开始下载的那几行换成正在更新；更新成的当场拿掉（记下，撤销放回）；没成的当场记原因
  const onProgress = (run: number, p: UpdateProgress) => {
    if (run !== runs || state.busy === null) return;
    const rows = { ...state.rows };
    for (const s of p.started ?? []) {
      if (rows[updateKey(s)]) rows[updateKey(s)] = "updating";
    }
    let updates = state.updates;
    let failed = state.failed;
    if (p.updated) {
      const key = updateKey(p.updated);
      delete rows[key];
      const { rest, removed: gone } = afterUpdate(updates, [p.updated]);
      updates = rest;
      removed = [...removed, ...gone];
      if (failed[key]) {
        failed = { ...failed };
        delete failed[key];
      }
    }
    if (p.failed) {
      delete rows[updateKey(p.failed)];
      failed = { ...failed, [updateKey(p.failed)]: p.failed };
    }
    set({ progress: { done: p.done, total: p.total }, rows, updates, failed });
  };

  const run = async (targets: UpdateInfo[], overwrite: boolean, trigger: UpdateTrigger) => {
    dropResult();
    const thisRun = ++runs;
    removed = [];
    // 又按了 `全部更新`：上一次的「没更新」先收起，等这一次的结果
    set({
      busy: trigger,
      progress: null,
      batch: targets,
      rows: Object.fromEntries(targets.map((u) => [updateKey(u), "queued" as const])),
      notice: null,
      failureStrip: trigger === "strip" ? null : state.failureStrip,
    });
    const asked = targets.map((u) => ({ location: u.location, name: u.name }));
    try {
      const outcome = await backend.update(asked, overwrite, (p) => onProgress(thisRun, p));
      const { updated, failures } = resultsOf(outcome, asked);
      // 逐个报来时已经拿掉的不在 `state.updates` 里了；这里收拾没报到的（老的后端只报数）
      const { rest, removed: gone } = afterUpdate(state.updates, updated);
      removed = [...removed, ...gone];
      const failed = { ...state.failed };
      for (const a of asked) delete failed[updateKey(a)];
      for (const f of failures) failed[updateKey(f)] = f;
      // 批量的「没更新」：这一次 `全部更新` 没成的；别处更新成了的从上一次的里拿掉
      const still = new Set(rest.map(updateKey));
      const strip =
        trigger === "strip" && failures.length > 0
          ? failures
          : (state.failureStrip ?? []).filter(
              (f) => still.has(updateKey(f)) && failed[updateKey(f)],
            );
      const quiet = trigger === "strip" && failures.length > 0;
      const toast = updatedToast(outcome, { quiet, targets: asked });
      const undoId = toast.undoable ? outcome.undoId : null;
      set({
        busy: null,
        progress: null,
        batch: null,
        rows: {},
        updates: rest,
        failed,
        failureStrip: strip.length > 0 ? strip : null,
        stripVisible: state.stripVisible && rest.length > 0,
        result: { toast, undoId, at: Date.now(), lease: undoId ? leaseFor(undoId) : null },
      });
      if (updated.length > 0) filesChanged();
    } catch (e) {
      // 整批出错（记录没存上等）：逐个拿掉的放回——后端这时还没把它们从「有更新」里去掉；文件可能动过，页面重扫
      const back = removed;
      removed = [];
      set({
        busy: null,
        progress: null,
        batch: null,
        rows: {},
        updates: restoreUpdates(state.updates, back),
      });
      if (back.length > 0) filesChanged();
      say(trigger, errorSentence(e));
    }
  };

  const store: UpdateStore = {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onFilesChanged(listener) {
      changed.add(listener);
      return () => changed.delete(listener);
    },
    check(force, trigger) {
      if (inflight) return inflight;
      set({ checking: trigger, notice: trigger === "auto" ? state.notice : null });
      inflight = (async () => {
        try {
          const r = await backend.check(force);
          // 设置里按 `立即检查` 是主动要看（2026-09-27 产品负责人：检查完回到 skill 列表要有提示）：
          // 查到的这一批即使以前 × 掉过，也重新提示，关掉的记录一并清掉
          const manual = trigger === "settings" && r.updates.length > 0;
          set({
            loaded: true,
            updates: r.updates,
            checkedAt: r.checkedAt,
            stripVisible: manual || r.stripVisible,
            checking: null,
          });
          if (manual && !r.stripVisible) {
            await backend.dismiss([]).catch(() => undefined);
          }
          const notice = fallbackNotice(r.fallback);
          if (notice !== null) say(trigger, notice);
        } catch (e) {
          set({ checking: null });
          say(trigger, errorSentence(e));
        } finally {
          inflight = null;
        }
      })();
      return inflight;
    },
    async dismiss() {
      const batch = dismissBatch(state.updates);
      set({ stripVisible: false });
      try {
        await backend.dismiss(batch);
      } catch (e) {
        // 没记下：这一程照样收起，下次打开还会再出（不为一条提示条打断用户）
        console.warn(t("market.update.dismissNotSaved"), e);
      }
    },
    async dismissFailures() {
      set({ failureStrip: null });
      await store.dismiss();
    },
    async retryFailed() {
      const keys = new Set((state.failureStrip ?? []).filter((f) => f.retryable).map(updateKey));
      await store.request(
        state.updates.filter((u) => keys.has(updateKey(u))),
        "strip",
      );
    },
    askOnlyThese() {
      set({ wantOnlyThese: true, stripVisible: state.updates.length > 0 || state.stripVisible });
    },
    takeOnlyThese() {
      if (!state.wantOnlyThese) return false;
      set({ wantOnlyThese: false });
      return true;
    },
    async request(targets, trigger) {
      if (targets.length === 0 || state.busy !== null) return;
      if (needsConfirm(targets)) {
        set({ confirm: { targets, trigger }, notice: null });
        return;
      }
      await run(targets, false, trigger);
    },
    async confirm() {
      const pending = state.confirm;
      if (pending === null) return;
      set({ confirm: null });
      await run(pending.targets, true, pending.trigger);
    },
    cancel() {
      set({ confirm: null });
    },
    async undo() {
      const undoId = state.result?.undoId;
      if (!undoId || state.undoing || !state.result?.lease?.take()) return;
      set({ undoing: true });
      const cannot = (reason: string): UpdateSnapshot["result"] => ({
        toast: {
          kind: "cannot",
          sentence: "market.toast.undoCannot",
          reason,
          undoable: false,
        },
        undoId: null,
        at: Date.now(),
        lease: null,
      });
      try {
        const report = await backend.undo(undoId);
        // 撤不成也返回报告、失败在条目里（#561）：照样说一句。「有更新」跟后端一样放回，文件可能动过，页面重扫
        const failure = skillUndoFailure(report);
        const back = removed;
        removed = [];
        set({
          undoing: false,
          result: failure === null ? null : cannot(failure),
          updates: restoreUpdates(state.updates, back),
        });
        filesChanged();
      } catch (e) {
        set({ undoing: false, result: cannot(errorSentence(e)) });
      }
    },
    clearNotice() {
      set({ notice: null });
    },
    clearResult() {
      dropResult();
    },
    clearTransient() {
      dropResult();
      set({ notice: null, confirm: null });
    },
  };
  return store;
}

/// 全应用一份，接 core
export const updateStore = createUpdateStore({
  check: (force) => api.marketCheckUpdates(force),
  update: (targets, overwrite, progress) => api.marketUpdateSkills(targets, overwrite, progress),
  undo: (undoId) => api.marketUndo(undoId),
  release: (undoId) => api.releaseUndo(undoId),
  dismiss: (treeShas) => api.marketDismissUpdates(treeShas),
});

// 浮起的那一句（`notice`）存的是成句：换了界面语言就收起，不留一句旧语言的话
subscribeLocale(() => updateStore.clearNotice());

export interface SkillUpdatesOptions {
  /// SKILLS 页此刻挂着：挂上时查一次（force=false，6 小时与开关归 core）。设置页不给
  active?: boolean;
  /// 更新 / 撤销成了，文件变了：页面重扫
  onFilesChanged?: () => void;
}

export interface SkillUpdates extends UpdateSnapshot {
  /// 表格只列有更新的行（提示条的 `只看这些`）；这一页自己的，不进 store
  onlyThese: boolean;
  setOnlyThese: (on: boolean) => void;
  /// 设置的 `立即检查`
  refresh: () => void;
  /// 设置的 `查看 N 个更新`：请 SKILLS 页打开 `只看这些`、提示条亮着
  showInList: () => void;
  /// 提示条的 `全部更新`：传当前位置的那几条
  updateAll: (targets: UpdateInfo[]) => void;
  /// 抽屉末行的 `更新`
  updateOne: (u: UpdateInfo) => void;
  /// 提示条的 ×
  dismiss: () => void;
  /// 「没更新」那一条的 ×（这一批也不再提）
  dismissFailures: () => void;
  /// 「没更新」那一条的 `再试一次`
  retryFailed: () => void;
  confirmUpdate: () => void;
  cancelUpdate: () => void;
  /// 纸窗里的 `撤销`（也是 ⌘Z，纸窗收起就没了）；此刻没有可撤销的更新时为 null（页面据此亮 ⌘Z）
  undo: (() => void) | null;
  clearNotice: () => void;
  clearResult: () => void;
  /// 某一处此刻要浮起的一句
  noticeFor: (trigger: UpdateTrigger) => string | null;
}

/// 一页只用一份（卸下时收起确认框与纸窗）：SKILLS 页给 `active`，设置页不给
export function useSkillUpdates(
  { active = false, onFilesChanged }: SkillUpdatesOptions = {},
  store: UpdateStore = updateStore,
): SkillUpdates {
  const snap = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [onlyThese, setOnlyThese] = useState(false);

  useEffect(() => {
    if (active) void store.check(false, "auto");
  }, [active, store]);

  // 设置里按了 `查看 N 个更新`：这一页挂上时接过去，打开 `只看这些`
  useEffect(() => {
    if (active && snap.wantOnlyThese && store.takeOnlyThese()) setOnlyThese(true);
  }, [active, snap.wantOnlyThese, store]);

  // 回调每次渲染可以是新函数：经 ref 读最新的，只订一次
  const filesChanged = useRef(onFilesChanged);
  filesChanged.current = onFilesChanged;
  useEffect(() => store.onFilesChanged(() => filesChanged.current?.()), [store]);

  // 页面卸下：确认框、纸窗、浮起的一句跟着收起
  useEffect(() => () => store.clearTransient(), [store]);

  // 都更新完了（或都没了）：回到全部。整批进行中不动（#619：更新成的行留到整批结束）
  useEffect(() => {
    if (snap.updates.length === 0 && snap.busy === null) setOnlyThese(false);
  }, [snap.updates.length, snap.busy]);

  // 交给子组件当 effect 依赖的（纸窗的 onDismiss 等）：身份不随渲染变，否则计时每次重来
  const actions = useMemo(
    () => ({
      refresh: () => void store.check(true, "settings"),
      showInList: () => store.askOnlyThese(),
      updateAll: (targets: UpdateInfo[]) => void store.request(targets, "strip"),
      updateOne: (u: UpdateInfo) => void store.request([u], rowTrigger(u)),
      dismiss: () => {
        setOnlyThese(false);
        void store.dismiss();
      },
      confirmUpdate: () => void store.confirm(),
      cancelUpdate: () => store.cancel(),
      runUndo: () => void store.undo(),
      dismissFailures: () => {
        setOnlyThese(false);
        void store.dismissFailures();
      },
      retryFailed: () => void store.retryFailed(),
      clearNotice: () => store.clearNotice(),
      clearResult: () => store.clearResult(),
    }),
    [store],
  );
  const { runUndo, ...rest } = actions;

  return {
    ...snap,
    ...rest,
    onlyThese,
    setOnlyThese,
    // 撤销在等时键还在（原位忙碌），store 那边已拿走、不会再撤一次
    undo: snap.result?.undoId ? runUndo : null,
    noticeFor: (trigger) => (snap.notice?.trigger === trigger ? snap.notice.text : null),
  };
}
