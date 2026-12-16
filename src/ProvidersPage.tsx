import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api } from "./api.ts";
import { t } from "./i18n.ts";
import { copyDetails } from "./diagnostics.ts";
import { parseBackendError } from "./backendError.ts";
import { bodyLayer } from "./bodyLayer.tsx";
import { ProviderDialog } from "./ProviderDialog.tsx";
import { providerIconId } from "./providerBrand.ts";
import {
  addedLead,
  fetchDetail,
  fetchFailed,
  fetchPanel,
  keyProblem,
  providerSubline,
  removeConfirm,
} from "./providersView.ts";
import { useLeaveGuard, type Proceed } from "./shell/leaveGuard.ts";
import { usePageCommand, useMenuFlag } from "./shell/menuBus.ts";
import type { ProviderRow } from "./types.ts";
import {
  AddButton,
  AgentIcon,
  BusySlot,
  Confirm,
  CornerToast,
  Details,
  Empty,
  IconButton,
  IconTriangleAlert,
  IconEdit,
  IconTrash,
  ListRow,
  NoticePanel,
  PushedPage,
  Toast,
  Tooltip,
  motionMs,
  usePushedPage,
} from "./ui/index.ts";
import "./gatewayForm.css";
import "./ProvidersPage.css";

/// 模型提供商页（#252，ADR 0003；DESIGN「模型 › 模型提供商页」，spec 2026-10-08-models-rework R1–R4、R9）：
/// 模型页页面头 `模型提供商` 推入的一页。全局只有一份名单，所有 agent 共用。**只管连接**，没有「启用」。
///
/// - 页面头：`←` + `模型提供商`，右端 `+ 提供商`（一家都没有时不放，键在空态里）
/// - 一家一行：单色标志 + 名字；第二行 `地址 · 获取到 N 个模型`；行尾只有铅笔与垃圾桶
/// - 拿不到列表：行下灰面板 `无法从这个地址获取模型列表` + `再试一次`，原文进 `!`（占满列表宽）
/// - 密钥有问题（无效、没有、读不出）：第二行地址后面接 `· ! 密钥无效`，不起面板、不放键——行尾的铅笔就是去改的地方
/// - 添加（`+ 提供商`）与编辑（铅笔）都在窗口正中的弹窗里（`ProviderDialog`）：只有连接信息；保存不等联网，
///   弹窗关后这里在后台获取模型，成功时提示条 `已加上 Kimi，获取到 4 个模型`；拿不到照样已经保存
/// - 页尾一句 `经本机端口 47328 转接 · 模型在各 agent 的「选模型」里挑`（至少有一家提供商时才出，#652）

const describe = (error: unknown) => parseBackendError(String(error));

/// 第二行地址后的密钥问题：`! 密钥无效` / `! 还没有密钥` / `! 密钥不可用`（`keyProblem`；DESIGN「模型提供商页」，#472 Q2）。
/// 后端记着原文时「!」是详情键（停上去出原文卡、可复制，#447 U07-02），没有时是静态记号。
/// 前面的 ` · ` 由调用方写在这一块外面：它是 inline-flex，块里打头的空格会被吞掉（`模型· ! 密钥无效`，#472）；
/// 第二行本身也是 flex，点号后的空格写成不换行空格，否则同样被吞
export function KeyProblemMark({ text, detail }: { text: string; detail: string | null }) {
  return (
    <span className="providers__keybad">
      {detail ? (
        <Details size="row" text={detail} onCopy={(text) => copyDetails(text)} />
      ) : (
        <IconTriangleAlert size={13} />
      )}
      {text}
    </span>
  );
}

export interface ProvidersPageProps {
  /// 路由端口（页尾那一句）
  port: number;
  /// agent id → 显示名（删除确认点名用）
  nameOf: (agent: string) => string;
  /// 挂到机面上、盖住模型页；不给就地画（测试）
  host?: () => Element | null;
  covers?: () => Element | null;
  /// 返回时焦点还给的入口键（页面头的 `模型提供商`）
  returnFocus?: () => HTMLElement | null;
  onClose: () => void;
}

interface RowError {
  id: string;
  message: string;
  detail?: string;
}

export function ProvidersPage({
  port,
  nameOf,
  host,
  covers,
  returnFocus,
  onClose,
}: ProvidersPageProps) {
  const pushed = usePushedPage(onClose);
  const [rows, setRows] = useState<ProviderRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /// 弹窗开着没有：`row` 为 null 是添加，别的是正在改的那一家
  const [dialog, setDialog] = useState<{ row: ProviderRow | null } | null>(null);
  const [dirty, setDirty] = useState(false);
  /// 想离开但弹窗里还有改动：弹窗问完之后继续走的那一下
  const [leaveTo, setLeaveTo] = useState<Proceed | null>(null);
  /// 刚加进来、正在闪的那一行
  const [flashId, setFlashId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ProviderRow | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  /// 正在后台获取模型的那一家
  const [fetching, setFetching] = useState<string | null>(null);
  /// 删除失败的原因（挂在那一行下）
  const [rowError, setRowError] = useState<RowError | null>(null);
  /// 刚才这一下获取失败的原因（后端没记下时也有一块面板可看）
  const [fetchError, setFetchError] = useState<RowError | null>(null);
  const [toast, setToast] = useState<{ seq: number; node: ReactNode } | null>(null);
  const seq = useRef(0);

  const leave = () => {
    if (dirty) setLeaveTo(() => pushed.leave);
    else pushed.leave();
  };
  usePageCommand("back", leave);
  useMenuFlag("back", !pushed.leaving);
  useLeaveGuard(dirty, (proceed) => setLeaveTo(() => proceed));

  const load = useCallback(async () => {
    try {
      setRows(await api.providersList());
      setLoadError(null);
    } catch (error) {
      setLoadError(describe(error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // 新的一行闪完撤掉标记（时长取 --dur-flash，减少动效时为 0）
  useEffect(() => {
    if (flashId === null) return;
    const timer = window.setTimeout(() => setFlashId(null), motionMs("--dur-flash"));
    return () => window.clearTimeout(timer);
  }, [flashId]);

  const showToast = (node: ReactNode) => {
    seq.current += 1;
    setToast({ seq: seq.current, node });
  };
  const dismissToast = () => setToast(null);

  const closeDialog = () => {
    setDialog(null);
    setDirty(false);
    setLeaveTo(null);
  };

  /// 获取这一家的模型（保存后在后台、`再试一次`）。`added` 是刚加的那一家的名字：成功时提示条说获取到几个，
  /// 拿不到时只说已加上（原因在那一行）
  /// `再试一次`：重新获取这一家的模型
  const fetchModels = async (id: string) => {
    setFetching(id);
    try {
      setRows(await api.providersRefetch(id));
      setFetchError(null);
    } catch (error) {
      const parsed = describe(error);
      setFetchError({ id, message: parsed.message, detail: parsed.detail });
      await load();
    } finally {
      setFetching(null);
    }
  };

  const remove = async (row: ProviderRow) => {
    setConfirming(null);
    setRemoving(row.id);
    try {
      setRows(await api.providersRemove(row.id));
      setRowError(null);
    } catch (error) {
      const parsed = describe(error);
      setRowError({ id: row.id, message: parsed.message, detail: parsed.detail });
    } finally {
      setRemoving(null);
    }
  };

  const removeText = confirming === null ? null : removeConfirm(confirming, nameOf);
  const addProps = {
    noun: t("models.providers.addNoun"),
    label: t("models.providers.addLabel"),
    onClick: () => setDialog({ row: null }),
  };
  const empty = rows !== null && rows.length === 0;

  /// 行下的灰面板（`section` 档，占满列表宽）：删除失败 > 拿不到模型列表（再试一次）。密钥的问题不在这里，在第二行
  const noticeFor = (row: ProviderRow): ReactNode => {
    if (rowError?.id === row.id) {
      return (
        <NoticePanel
          scope="section"
          message={rowError.message}
          technical={rowError.detail}
          onCopy={(text) => copyDetails(text)}
          onClose={() => setRowError(null)}
        />
      );
    }
    const justFailed = fetchError?.id === row.id;
    if (fetching !== row.id && fetchPanel(row, justFailed)) {
      // 原因跟在主句后（同选模型浮层），后端没记下时用刚才那一句（2026-10-08 真机：只写「无法从这个地址获取模型列表」，
      // 看不出是什么问题）。密钥无效不在这里，在第二行（`fetchPanel`）
      return (
        <NoticePanel
          scope="section"
          message={t("models.providers.fetchFailed")}
          reason={row.unreachable ?? (justFailed ? fetchError.message : undefined)}
          technical={fetchDetail(row, justFailed ? fetchError.detail : undefined)}
          onCopy={(text) => copyDetails(text)}
          action={{ label: t("models.gateway.retry"), onClick: () => void fetchModels(row.id) }}
        />
      );
    }
    return undefined;
  };

  return (
    <PushedPage
      {...pushed}
      leave={leave}
      title={t("models.providers.title")}
      host={host}
      covers={covers}
      returnFocus={returnFocus}
      escape={confirming === null && dialog === null}
      actions={empty ? undefined : <AddButton {...addProps} />}
    >
      <div className="providers">
        {loadError !== null ? (
          <NoticePanel
            scope="section"
            oneLine
            message={loadError}
            action={{
              label: t("models.gateway.retry"),
              onClick: () => void load(),
            }}
          />
        ) : null}
        {empty ? (
          // 插图：猫踩在两个虚线框之间的一根线上（还没有提供商，加一家）
          <Empty
            art="noProviders"
            description={t("models.providers.empty")}
            hint={t("models.providers.emptyHint")}
            add={addProps}
          />
        ) : null}
        {rows !== null && rows.length > 0 ? (
          <div className="providers__list">
            {rows.map((row) => {
              const keyMark = keyProblem(row, fetching === row.id);
              return (
                <ListRow
                  key={row.id}
                  drawerColumn={false}
                  flash={flashId === row.id}
                  title={
                    <span className="providers__name">
                      <AgentIcon id={providerIconId(row.preset, row.baseUrl)} name={row.name} />
                      {row.name}
                    </span>
                  }
                  sub={
                    <>
                      {providerSubline(
                        row,
                        fetching === row.id,
                        fetchFailed(row, fetchError?.id === row.id),
                      )}
                      {keyMark ? (
                        <>
                          {/* 第二行是 flex：这一段文字的末尾空格会被吞，点号后写不换行空格 */}
                          {" ·\u00a0"}
                          <KeyProblemMark text={keyMark.text} detail={keyMark.detail} />
                        </>
                      ) : null}
                    </>
                  }
                  actions={
                    <>
                      <IconButton
                        icon={<IconEdit />}
                        title={t("models.providers.editLabel")}
                        label={t("models.providers.editTitle", { name: row.name })}
                        onClick={() => setDialog({ row })}
                      />
                      <BusySlot busy={removing === row.id} label={t("models.gateway.removing")}>
                        <IconButton
                          icon={<IconTrash />}
                          title={t("models.providers.removeButton")}
                          label={t("models.providers.removeRow", { name: row.name })}
                          onClick={() => setConfirming(row)}
                        />
                      </BusySlot>
                    </>
                  }
                  notice={noticeFor(row)}
                />
              );
            })}
          </div>
        ) : null}
        {/* 页尾一句只在有提供商时出（#652）。端口那半句悬停说清转接的是什么（spec #239 第 11 条、DESIGN「文案旧词表」） */}
        {rows !== null && rows.length > 0 ? (
          <p className="providers__via">
            <Tooltip content={t("models.providers.viaTip", { port })} focusable>
              <span>{t("models.providers.viaPort", { port })}</span>
            </Tooltip>
            {" · "}
            {t("models.providers.viaPick")}
          </p>
        ) : null}
      </div>
      {dialog !== null && rows !== null ? (
        <ProviderDialog
          key={dialog.row?.id ?? "new"}
          row={dialog.row}
          rows={rows}
          onDirty={setDirty}
          ask={leaveTo}
          onWithdraw={() => setLeaveTo(null)}
          onClose={closeDialog}
          onSaved={(next, info) => {
            setRows(next);
            // 保存时已重新获取过：这一家刚才那一下的失败作废，原因与原文以后端记下的为准
            const saved = dialog.row?.id;
            setFetchError((error) => (error !== null && error.id === saved ? null : error));
            closeDialog();
            if (info.added) {
              // 保存时已获取过一次（拿到的已并入、拿不到的原因记在那一行上），不再接着获取
              setFlashId(info.added.id);
              showToast(
                <Toast
                  kind="success"
                  message={addedLead(info.added, info.total ?? null)}
                  onDismiss={dismissToast}
                />,
              );
            }
          }}
        />
      ) : null}
      {confirming !== null && removeText !== null
        ? bodyLayer(
            <Confirm
              title={removeText.title}
              confirmLabel={t("models.providers.removeLabel")}
              onConfirm={() => void remove(confirming)}
              onCancel={() => setConfirming(null)}
            >
              {removeText.body}
            </Confirm>,
          )
        : null}
      {toast ? <CornerToast key={toast.seq}>{toast.node}</CornerToast> : null}
    </PushedPage>
  );
}
