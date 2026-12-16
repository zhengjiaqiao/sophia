/// 装完之后的那一套（DESIGN「发现与安装 › 安装页 › 装完」）：底部居中 `✓ 已安装 pdf` + `撤销`（`InstalledToast`）、
/// 写进 WorkBuddy 时另一窗去点「信任」（`McpTrustToast`，#256）、撤不成时那一句。`发现` 一面（`DiscoverFlow`）与
/// `我的` 一面推入的「从链接安装 / 从配置安装」（`PasteInstall`，#624）共用这一份。
///
/// - 撤销与 ⌘Z 是同一件事：交给页面的撤销栈（`onUndoable`），撤了那一窗直接消失，不另出「已撤销」。
///   撤销随那一窗走（#509，`undoLease`）：那一窗消失（到点、×、`去处理`、下一次装上顶掉、切走卸下）撤销就作废，
///   ⌘Z 不再指着它（`onUndoGone`），装 skill 的交给后端收尾
/// - 有 agent 没链上：那一窗 `撤销` 前多一颗 `去处理`（issue #111），交给页面带到 `我的` 里那一行（`onHandle`）
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n.ts";
import { parseBackendError, sentenceFault, type AppFault } from "../backendError.ts";
import { mcpUndoFailure } from "../mcpView.ts";
import type { McpUndoReport, SyncReport } from "../types.ts";
import { CornerToast, Toast } from "../ui/index.ts";
import type { TrustNotice } from "../mcpTrust.ts";
import { McpTrustToast } from "../McpTrustToast.tsx";
import { undoLease, type UndoLease } from "../undoLease.ts";
import { InstalledToast, type InstalledNotice } from "./InstalledToast.tsx";
import { skillUndoFailure, type SkillHandle } from "./installView.ts";
import { errorText, marketService, type MarketService } from "./service.ts";

export interface InstalledOptions {
  /// 装上、撤销之后：`我的` 重扫（发现一面还让列表重取 `✓ 已安装`）
  onChanged: () => void;
  /// 最近一次可撤销的安装（⌘Z 与纸窗的 `撤销` 是同一件事）；撤过了交 null
  onUndoable?: (undo: (() => void) | null) => void;
  /// 这一次的撤销随那一窗作废了：页面的撤销栈还指着它（交过来的那个 `undo`）就清掉，指着别的不动
  onUndoGone?: (undo: () => void) => void;
  /// 这一面已卸下之后 ⌘Z 撤不成：交给壳的错误横幅（一句给人看，原文进「!」）
  onError?: (text: string, more?: Omit<AppFault, "text">) => void;
  /// MCP 撤销只还原了一部分时，句子里说清哪几份已还原（`mcpUndoFailure`）：文件路径 → 位置名（`mcpUndoPlaceOf`）
  placeOfPath?: (path: string) => string | undefined;
  /// 装完那一窗的 `去处理`：带到 `我的` 里那一行（SKILLS 给；不给就没有这颗键）
  onHandle?: (target: SkillHandle) => void;
  service?: MarketService;
}

export function useInstalled({
  onChanged,
  onUndoable,
  onUndoGone,
  onError,
  placeOfPath,
  onHandle,
  service = marketService,
}: InstalledOptions): {
  /// 装上了：底部居中那一窗（顶掉上一窗：它的撤销随之作废），重扫
  done: (next: InstalledNotice) => void;
  /// 底部居中那几窗；调用方放在自己的树里
  toasts: ReactNode;
} {
  const [notice, setNotice] = useState<
    (InstalledNotice & { at: number; lease: UndoLease | null }) | null
  >(null);
  const [undoFailed, setUndoFailed] = useState<{ reason?: string; at: number } | null>(null);
  // 写进了 WorkBuddy：去它里面点「信任」那一窗（#256），与装完那一窗各自一窗、各自消失
  const [trust, setTrust] = useState<(TrustNotice & { at: number }) | null>(null);
  const dismissTrust = useCallback(() => setTrust(null), []);

  const live = useRef({ onChanged, onUndoable, onUndoGone, onError, placeOfPath });
  live.current = { onChanged, onUndoable, onUndoGone, onError, placeOfPath };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const changed = useCallback(() => live.current.onChanged(), []);

  /// 撤过了（纸窗的 `撤销` 或 ⌘Z）：那一窗消失；撤不成的在底部居中说一句（会自己消失，只写给人看的原因）。
  /// 这一面已卸下时交给壳的横幅：原文进「!」（#320）
  const undone = useCallback(
    (result: { report: SyncReport | McpUndoReport | null; error: string | null }) => {
      const { report } = result;
      let failure: { reason?: string; detail?: string } | null = null;
      if (result.error !== null) {
        const { message, detail } = parseBackendError(result.error);
        failure = { reason: message, detail };
      } else if (report && "outcome" in report) {
        // 分不出原因的（core 给了原文）只写失败句；已还原了一部分的说清哪几份（#320）
        if (report.outcome !== "undone") {
          const placeOf = live.current.placeOfPath ?? (() => undefined);
          failure = { reason: mcpUndoFailure(report, placeOf).reason, detail: report.detail };
        }
      } else if (report) {
        // skill 撤不成也返回报告，失败在条目里（#561）
        const reason = skillUndoFailure(report);
        if (reason !== null) failure = { reason };
      }
      if (failure !== null) {
        const { reason, detail } = failure;
        if (mounted.current) setUndoFailed({ reason, at: Date.now() });
        else {
          const sentence = reason
            ? t("market.undo.failed", { reason })
            : t("market.toast.undoCannot");
          const { text, ...more } = sentenceFault(sentence, detail);
          live.current.onError?.(text, more);
        }
      }
      changed();
    },
    [changed],
  );

  /// ⌘Z 撤最近这一次安装：与纸窗的 `撤销` 同一条路，只到那一窗消失为止。返回这次撤销（交给那一窗）
  const undoRef = useRef<(() => void) | null>(null);
  const offerUndo = (next: InstalledNotice): UndoLease | null => {
    const undoId = next.undoId;
    if (!undoId) {
      undoRef.current = null;
      live.current.onUndoable?.(null);
      return null;
    }
    const lease = undoLease(() => {
      if (next.kind === "skill") void service.releaseSkill?.(undoId).catch(() => undefined);
      if (undoRef.current === run) undoRef.current = null;
      live.current.onUndoGone?.(run);
      setNotice((n) => (n?.lease === lease ? null : n));
    });
    const run = () => {
      if (undoRef.current !== run || !lease.take()) return;
      undoRef.current = null;
      live.current.onUndoable?.(null);
      setNotice((n) => (n?.undoId === undoId ? null : n));
      void (next.kind === "skill" ? service.undoSkill(undoId) : service.undoMcp(undoId)).then(
        (report) => undone({ report, error: null }),
        (error: unknown) =>
          undone({ report: null, error: typeof error === "string" ? error : errorText(error) }),
      );
    };
    undoRef.current = run;
    live.current.onUndoable?.(run);
    return lease;
  };

  const done = (next: InstalledNotice) => {
    setNotice({ ...next, at: Date.now(), lease: offerUndo(next) });
    setTrust(next.trust ? { ...next.trust, at: Date.now() } : null);
    setUndoFailed(null);
    changed();
  };

  // 纸窗里的 `撤销` 撤完了：⌘Z 不再指着它
  const undoneByToast = (result: {
    report: SyncReport | McpUndoReport | null;
    error: string | null;
  }) => {
    undoRef.current = null;
    live.current.onUndoable?.(null);
    undone(result);
  };
  const dismissNotice = useCallback(() => setNotice(null), []);
  const dismissFailed = useCallback(() => setUndoFailed(null), []);

  const toasts = (
    <>
      {notice ? (
        <InstalledToast
          key={notice.at}
          notice={notice}
          service={service}
          onDismiss={dismissNotice}
          onUndone={undoneByToast}
          onHandle={onHandle}
        />
      ) : null}
      {trust ? (
        <McpTrustToast
          key={trust.at}
          notice={trust}
          onDismiss={dismissTrust}
          onError={(message) => live.current.onError?.(message)}
        />
      ) : null}
      {undoFailed ? (
        <CornerToast>
          <Toast
            key={undoFailed.at}
            kind="cannot"
            sentence="market.toast.undoCannot"
            reason={undoFailed.reason}
            onDismiss={dismissFailed}
            onClose={dismissFailed}
          />
        </CornerToast>
      ) : null}
    </>
  );
  return { done, toasts };
}
