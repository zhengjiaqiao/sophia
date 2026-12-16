/// 存放位置页 / 配置文件页（`pages/ScopedSources.tsx`）一个生效范围的数据与移除流程：`useSources` 读这个范围已订阅的来源
/// 与「自动同步到」的勾选，管移除（先取清单、锚定确认、做完浮一窗结果）。来源项的右键菜单「移除来源…」走同一个确认，
/// 所以移除不能跟着行挂载：确认框与结果小窗由位置页画（`host`），推入页开着时让给它（`pageHost` / `claimHost`）。
/// skill 与 MCP 只差数据源（`SourcesModel`）。
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Confirm, FloatingToast, Toast } from "./ui/index.ts";
import { removeConfirmTitle, type DomainRef } from "./pages/sourcesView.ts";
import type {
  SourceRow as SourceRowData,
  SourcesData,
  SourcesModel,
  ToastText,
} from "./pages/sourcesModel.ts";
import type { AnchorRect, ToastAlign } from "./layerPlace.ts";
import { errorSentence } from "./backendError.ts";
import { t } from "./i18n.ts";

interface PendingRemove {
  row: SourceRowData;
  body: string;
  commit: () => Promise<ToastText>;
  anchor: AnchorRect;
  /// 按下那一刻触发控件的位置：结果锚在这里（行被移除之后也还在原处）
  at: AnchorRect;
  align: ToastAlign;
}

export interface SourcesState {
  data: SourcesData | null;
  /// 数据源与位置（来源管理页用来画行、造句）
  model: SourcesModel;
  domain: DomainRef;
  /// 点 × 或右键「移除来源…」：先取清单（触发控件原位忙碌），再出锚定确认
  askRemove: (
    row: SourceRowData,
    trigger: Element,
    anchor: Element,
    align?: ToastAlign,
  ) => Promise<void>;
  /// 正在为哪一个来源查看影响 / 移除
  removeBusy: { id: string; kind: "planning" | "removing" } | null;
  /// 确认框与结果提示小窗：由页面挂在表格旁边（不跟着来源行挂载）。来源管理页开着时它让出来
  /// （`claimHost`），由那一页画 `pageHost`，同一个确认不画两份
  host: ReactNode;
  /// 来源管理页画的那一份（同 `host` 的内容）
  pageHost: ReactNode;
  /// 来源管理页挂上时认领确认框与结果小窗；返回放手
  claimHost: () => () => void;
  /// 移除确认开着：Esc 先归它（来源管理页的返回让一步）
  confirming: boolean;
  /// 在 `at` 下浮起一窗（规则没改成）
  say: (text: ToastText, at: AnchorRect | null, align: ToastAlign) => void;
}

/// 这个位置已订阅的来源与它们的规则、移除。`version` 变了就重读（位置页每次重扫都给一个新值）；
/// `onChange`：改了规则 / 移除之后让位置页重扫；`onRemoved`：移除确认后（这个来源从来源筛选里去掉）
export function useSources({
  model,
  domain,
  version,
  onChange,
  onRemoved,
}: {
  model: SourcesModel;
  domain: DomainRef;
  version: unknown;
  onChange: () => Promise<void>;
  onRemoved: (id: string) => void;
  /// 旧参数：原地展开的列表收起时接 Esc 用；列表已删，现在不读（调用方的传参随下次改动删）
  keys?: boolean;
}): SourcesState {
  const [data, setData] = useState<SourcesData | null>(null);
  const [removeBusy, setRemoveBusy] = useState<SourcesState["removeBusy"]>(null);
  const [pending, setPending] = useState<PendingRemove | null>(null);
  const [toast, setToast] = useState<{
    key: number;
    text: ToastText;
    at: AnchorRect;
    align: ToastAlign;
  } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await model.load();
      if (alive.current) setData(next);
    } catch {
      // 读不到来源时来源片照常（按表格的行成片），只是没有规则状态与来源行；下次重扫再读
      if (alive.current) setData(null);
    }
  }, [model]);

  useEffect(() => {
    void load();
  }, [load, version]);

  const say = useCallback((text: ToastText, at: AnchorRect | null, align: ToastAlign) => {
    if (at) setToast({ key: Date.now(), text, at, align });
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);

  const confirming = pending !== null;

  const askRemove = async (
    row: SourceRowData,
    trigger: Element,
    anchorEl: Element,
    align: ToastAlign = "end",
  ) => {
    if (removeBusy?.id === row.id) return;
    const c = trigger.getBoundingClientRect();
    const at = { top: c.top, bottom: c.bottom, left: c.left, right: c.right };
    setRemoveBusy({ id: row.id, kind: "planning" });
    try {
      const { body, commit } = await model.planRemove(row);
      const r = anchorEl.getBoundingClientRect();
      if (!alive.current) return;
      setPending({
        row,
        body,
        commit,
        anchor: { top: r.top, left: r.left, right: r.right, bottom: r.bottom },
        at,
        align,
      });
    } catch (e) {
      say(
        {
          tier: "notice",
          kind: "cannot",
          sentence: "sources.removal.cannot",
          names: [row.name],
          reason: errorSentence(e),
        },
        at,
        align,
      );
    } finally {
      setRemoveBusy((prev) => (prev?.id === row.id && prev.kind === "planning" ? null : prev));
    }
  };

  /// 确认之后移除：只有触发它的那颗 × 忙碌，不把整页变暗；结果浮在 × 原来的位置下（不给撤销：
  /// 撤掉的软链一条条链回去不等于原样，⑭ 撤不了就不假装）
  const remove = async ({ row, commit, at, align }: PendingRemove) => {
    setPending(null);
    setRemoveBusy({ id: row.id, kind: "removing" });
    try {
      const text = await commit();
      onRemoved(row.id);
      await Promise.all([onChange(), load()]);
      say({ ...text, names: [row.name] }, at, align);
    } catch (e) {
      say(
        {
          tier: "notice",
          kind: "cannot",
          sentence: "sources.removal.cannot",
          names: [row.name],
          reason: errorSentence(e),
        },
        at,
        align,
      );
    } finally {
      setRemoveBusy((prev) => (prev?.id === row.id ? null : prev));
    }
  };

  /// 来源管理页开着时由它画确认框与结果小窗（位置页那一份让出来）
  const [claims, setClaims] = useState(0);
  const claimHost = useCallback(() => {
    setClaims((n) => n + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setClaims((n) => n - 1);
    };
  }, []);

  const hostNode = (
    <>
      {toast ? (
        <FloatingToast key={toast.key} align={toast.align} anchor={() => toast.at}>
          <Toast
            {...toast.text}
            onDismiss={dismissToast}
            onClose={toast.text.tier === "notice" ? dismissToast : undefined}
          />
        </FloatingToast>
      ) : null}
      {pending ? (
        <Confirm
          title={removeConfirmTitle(domain, pending.row.name)}
          confirmLabel={t("sources.removal.verb")}
          // × 在来源行的右端：确认框右对齐到行尾、出在它下面，不盖来源行
          onConfirm={() => void remove(pending)}
          onCancel={() => setPending(null)}
        >
          {pending.body}
        </Confirm>
      ) : null}
    </>
  );

  return {
    data,
    model,
    domain,
    askRemove,
    removeBusy,
    host: claims > 0 ? null : hostNode,
    pageHost: claims > 0 ? hostNode : null,
    claimHost,
    confirming,
    say,
  };
}
