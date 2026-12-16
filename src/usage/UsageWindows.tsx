import { useCallback, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../api.ts";
import { copyDetails } from "../diagnostics.ts";
import { t } from "../i18n.ts";
import type { BalanceView, ConnectAction, UsageItemKey, UsageItemView } from "../types.ts";
import { BusySlot, Button, Details, Spinner, Tooltip, TruncTip, UsageFace } from "../ui/index.ts";
import { usageNoteAction } from "./usageView.ts";
import "./UsageWindows.css";

/// 原因行上「登录 Claude Code」的几个动作（`useClaudeConnect` 给）：不给就只写句子、不出键
export interface ConnectHandlers {
  /// 点「登录 Claude Code」或失败后的「再试一次」
  start: () => void;
  /// 点了、后端还没回话：键锁住（过了忙碌门槛换刻度）
  starting: boolean;
  /// 等授权时的「取消」
  cancel: () => void;
  /// 「没看到授权页 · 再打开 ↗」
  reopen: () => void;
}

/// 一项的各窗口与一句状态（spec 2026-09-26-menubar-usage R7 R10；#352 改版）：托盘面板的用量块与用量页的读数卡
/// 共用同一种画法，文字都是后端算好的（`UsageItemView`）。一个窗口两行（#578 画板 K′）：上一行靠左「窗口名 + 8 +
/// 重置」（重置降一档，同卡头的更新时间；厂商给了次数的并在前面「1,100 / 2,000 次 · 2 小时 40 分后重置」）；
/// 下一行用量条（一律中性灰细条，高 4、圆角 2，与文字同一刻度，不按档上色）+ 末尾一枚「状态小脸 + 百分比」
/// （`UsageFace`，画哪一档是后端的 `face`、读屏名按 `level`；用量页 20、托盘 16；用尽写「已用尽」），各行的小脸与百分比在右端对齐成一列
/// （DESIGN「用量 › 用量条」「状态小脸」）。紧张与用尽时窗口名与百分比加粗。
/// 取不到新数、被限流、没有订阅额度、还没有读数时，下面一行灰字说原因；提供商的原文挂在句首「!」上。
/// 没有窗口就不画空的一排。
///
/// `stacked`（托盘，系统菜单风格）只换字号与颜色（托盘用系统字体与系统色，版式同用量页）。
///
/// 窗口名放不下时截断、悬停出全名（服务端给的模型窗口名没有长度上限，如 Codex「5 小时 · GPT-5.3-Codex-Spark」）；
/// 重置与百分比永远完整，不收窄
///
/// 原因行右端（2026-10-03）：原因是再试可能有用的（后端给 `usage.retry`）且给了 `onRetry` 时，一颗紧凑默认键
/// 「再试一次」（托盘里经变量钩子画成系统小按键，同 `重启生效`）；点了之后原位忙碌（BusySlot：键当即锁住，
/// 过了忙碌门槛换成刻度 +「正在读取」），跑完新数照常画上，还是取不到就原因行带着键回来。
/// 没找到 Claude Code 时句后带「安装方法 ↗」（#608，后端给 `usage.installUrl`）
export function UsageWindows({
  usage,
  stacked = false,
  retrying = false,
  onRetry,
  connect,
}: {
  usage: UsageItemView;
  stacked?: boolean;
  /// 这一项的「再试一次」正在跑
  retrying?: boolean;
  /// 不给就只写原因、不出键
  onRetry?: () => void;
  /// 「登录 Claude Code」的动作（只 Claude 有 `usage.connect`）；不给就只写句子
  connect?: ConnectHandlers;
}) {
  const action = onRetry ? usageNoteAction(usage, retrying) : null;
  const detail = usage.problem?.detail ?? null;
  const mark = detail ? (
    <span className="usage-note__mark">
      <Details size="row" text={detail} onCopy={(raw) => copyDetails(raw)} />
    </span>
  ) : null;
  const installUrl = usage.installUrl;
  const install = installUrl ? <InstallLink url={installUrl} /> : null;
  return (
    <>
      {usage.windows.length > 0 ? (
        <div className={`usage-wins${stacked ? " usage-wins--stacked" : " usage-wins--card"}`}>
          {usage.windows.map((w, i) => (
            <div
              key={`${w.label}:${i}`}
              className={`usage-win is-${w.level}${w.emphasize ? " is-bold" : ""}`}
            >
              <span className="usage-win__line">
                <TruncTip content={w.label} fit="shrink">
                  <span className="usage-win__label">{w.label}</span>
                </TruncTip>
                {w.amountText || w.resetText ? (
                  <span className="usage-win__reset">
                    {[w.amountText, w.resetText]
                      .filter((part): part is string => Boolean(part))
                      .join(" · ")}
                  </span>
                ) : null}
              </span>
              <span className="usage-win__gauge">
                <span className="usage-win__bar" aria-hidden="true">
                  <i style={{ width: `${w.gaugePercent}%` }} />
                </span>
                <UsageFace face={w.face} level={w.level} size={stacked ? 16 : 20} />
                <span className="usage-win__pct">{w.percentText}</span>
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {usage.balance ? <BalanceRow balance={usage.balance} stacked={stacked} /> : null}
      {usage.note && usage.connect && connect ? (
        <ConnectRow
          note={stacked ? (usage.brief ?? usage.note) : usage.note}
          hint={stacked ? usage.briefHint : usage.hint}
          action={usage.connect}
          handlers={connect}
          stacked={stacked}
        />
      ) : usage.note && action !== null ? (
        <p className="usage-note usage-note--retry">
          <span className="usage-note__text">
            {mark}
            {usage.note}
            {install}
          </span>
          <BusySlot busy={action === "retrying"} label={t("usage.retrying")}>
            <Button size="compact" onClick={onRetry}>
              {t("usage.retry")}
            </Button>
          </BusySlot>
        </p>
      ) : usage.note ? (
        // 刚登上、换了账号（#687）：这一句加重，同额度紧张时的窗口名
        <p className={`usage-note${usage.switched ? " usage-note--switched" : ""}`}>
          {mark}
          {usage.note}
          {install}
        </p>
      ) : null}
    </>
  );
}

/// 句后「 · 安装方法 ↗」：打开官方安装页（没找到 Claude Code、或版本太旧登录不了时）
function InstallLink({ url }: { url: string }) {
  return (
    <>
      {" ·\u00a0"}
      <Button variant="quiet" inline onClick={() => void openUrl(url).catch(() => undefined)}>
        {t("usage.connect.manual")}
      </Button>
    </>
  );
}

/// 余额一行（#351，spec #322「余额卡」）：同窗口行的上一行「余额 ……… ¥23.50」，用尽时右端写「已用尽」；
/// 来源给了明细时下面一行小字「赠送 ¥10.00 · 充值 ¥13.50」。不画用量条与小脸、不写「够用」、不放大不加粗
/// （DESIGN「用量 › 余额卡」）
function BalanceRow({ balance, stacked }: { balance: BalanceView; stacked: boolean }) {
  return (
    <div className={`usage-wins${stacked ? " usage-wins--stacked" : " usage-wins--card"}`}>
      <div className={`usage-win is-${balance.level}`}>
        <span className="usage-win__line">
          <span className="usage-win__label">{balance.label}</span>
          <span className="usage-win__text">
            <span className="usage-win__pct">{balance.readingText}</span>
          </span>
        </span>
        {balance.detailText ? (
          <span className="usage-win__detail">{balance.detailText}</span>
        ) : null}
      </div>
    </div>
  );
}

/// 原因行上的「登录 Claude Code」（#608，前身是票 #208 的「连接 Claude 用量」，画板 #206 第 2 版 3–12）：句子是
/// 后端算好的 `note`，这里按进行到哪换右端那一处——给键（下一行 `hint` 说会用哪个账号登录哪里，画板 A1）/
/// 句首刻度 + 右端「取消」（下一句「没看到授权页 · 再打开 ↗」）/ 授权后取首轮用量时原位忙碌「正在读取」（不可取消）/
/// 失败的原因（技术原文挂在句首「!」上，网络失败另带一句 PAC 的说明）+ 句后「安装方法 ↗」+ 右端「再试一次」。
/// 托盘（`stacked`）同一行（#618，取代 #608 画板 E1 的「键另起一行」）：登录键面写短名 `登录`、读屏与提示框写全称
/// （同第三方模型的 `重启`），短了就和句子放得进同一行；下一行的说明换成托盘那一句短的
function ConnectRow({
  note,
  hint,
  action,
  handlers,
  stacked,
}: {
  note: string;
  hint: string | null;
  action: ConnectAction;
  handlers: ConnectHandlers;
  stacked: boolean;
}) {
  // 这一键从「给键」到「正在读取」始终是同一颗（外层 BusySlot 常驻、busy 走 prop，键不重挂，
  // 焦点不丢，#440）。外层在忙时换成刻度 + 一句；内层是点了、后端还没回话（一般一瞬间）的那一下：
  // 键锁住、变淡，不换字
  // `fullName`：键面是短名时的全称（读屏名与提示框，Label-in-Name）
  const key = (label: string, busyLabel: string | null = null, fullName?: string) => {
    const button = (
      <Button
        size="compact"
        ariaLabel={fullName}
        onClick={busyLabel === null ? handlers.start : undefined}
      >
        {label}
      </Button>
    );
    return (
      <BusySlot busy={busyLabel !== null} label={busyLabel ?? ""}>
        <BusySlot busy={handlers.starting} label={fullName ?? label} mode="dim">
          {fullName ? (
            <Tooltip content={fullName} placement="bottom">
              {button}
            </Tooltip>
          ) : (
            button
          )}
        </BusySlot>
      </BusySlot>
    );
  };
  // 「登录 Claude Code」：托盘里键面是短名 `登录`
  const signIn = (busyLabel: string | null = null) =>
    stacked
      ? key(t("tray.connect.signIn"), busyLabel, t("usage.connect.action"))
      : key(t("usage.connect.action"), busyLabel);
  const row = (text: ReactNode, end: ReactNode, textClass = "") => (
    <p className="usage-note usage-note--retry">
      <span className={`usage-note__text${textClass ? ` ${textClass}` : ""}`}>{text}</span>
      {end}
    </p>
  );
  const hintLine = !hint ? null : stacked ? (
    <p className="usage-note usage-note--hint">{hint}</p>
  ) : (
    <p className="usage-note">{hint}</p>
  );
  switch (action.kind) {
    case "offer":
      return (
        <>
          {row(note, signIn())}
          {hintLine}
        </>
      );
    case "waiting":
      return (
        <>
          {/* 要等的是人：句首刻度 + 去哪做什么，`取消` 不受忙碌锁 */}
          {row(
            <>
              {/* 读屏读紧挨着的那句可见文字一遍就够：刻度藏起来，不再带同一句 */}
              <span aria-hidden="true">
                <Spinner size={14} label={note} />
              </span>
              <span role="status">{note}</span>
            </>,
            <Button size="compact" onClick={handlers.cancel}>
              {t("common.cancel")}
            </Button>,
            "usage-note__wait",
          )}
          {action.reopen ? (
            <p className="usage-note">
              {t("usage.connect.noPage")} ·{"\u00a0"}
              <Button variant="quiet" inline onClick={handlers.reopen}>
                {t("usage.connect.reopen")}
              </Button>
            </p>
          ) : null}
        </>
      );
    case "finishing":
      // 授权完成、在取首轮用量（后端最多等 60 秒）：键原位锁住，不给「取消」
      return (
        <>
          {row(note, signIn(t("usage.retrying")))}
          {hintLine}
        </>
      );
    case "failed":
      return row(
        <>
          {action.detail ? (
            <span className="usage-note__mark">
              <Details size="row" text={action.detail} onCopy={(raw) => copyDetails(raw)} />
            </span>
          ) : null}
          {note}
          {action.manualInstall ? <InstallLink url={action.manualInstall} /> : null}
        </>,
        key(t("usage.retry")),
      );
  }
}

/// 「登录 Claude Code」的界面一侧（托盘的用量行、用量页共用）：点了问后端，过程的每一步经 `usage-changed` 送达，
/// 这里只在后端回话后重读一次，免得等事件；点了还没回话时键锁着（`starting`），连点不起第二个。
/// 找不到 Claude Code（`notFound`）时后端已让调度再认一次，重读就换成「没找到」
export function useClaudeConnect(reread: () => Promise<void>, onError?: (message: string) => void) {
  const [starting, setStarting] = useState(false);
  const inFlight = useRef(false);
  const start = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setStarting(true);
    try {
      await api.usageConnect();
      await reread();
    } catch (error) {
      onError?.(String(error));
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  }, [reread, onError]);
  const handlers: ConnectHandlers = {
    start: () => void start(),
    starting,
    cancel: () => void api.usageConnectCancel().catch(() => undefined),
    reopen: () => void api.usageConnectReopen().catch((error) => onError?.(String(error))),
  };
  return handlers;
}

/// 「再试一次」的进行状态（托盘的用量行、用量页的「当前用量」共用）：点了先记下这一项（项的键）在读，
/// 后端这一轮跑完（`usage_refresh` 回话）、`reread` 把新视图画上之后再收回——先画新数再收「正在读取」，
/// 不闪回旧原因。正在读时再按不起作用（键锁着只挡指针，键盘回车也挡在这里）
export function useUsageRetry(reread: () => Promise<void>) {
  const [running, setRunning] = useState<ReadonlySet<UsageItemKey>>(() => new Set());
  const inFlight = useRef(new Set<UsageItemKey>());
  const retry = useCallback(
    async (key: UsageItemKey) => {
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      setRunning(new Set(inFlight.current));
      try {
        await api.usageRefresh(key);
        await reread();
      } catch {
        // 回话不了（调度没在跑）也收回：原因行带着键回来，下一次弹出或打开还会读
      } finally {
        inFlight.current.delete(key);
        setRunning(new Set(inFlight.current));
      }
    },
    [reread],
  );
  const retrying = useCallback((key: UsageItemKey) => running.has(key), [running]);
  return { retry, retrying };
}
