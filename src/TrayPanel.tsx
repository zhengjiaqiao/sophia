import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "./api.ts";
import { t, tn, useOnLocaleChange } from "./i18n.ts";
import { parseBackendError } from "./backendError.ts";
import { focusQuietly } from "./inputModality.ts";
import { useQuitFlow } from "./QuitFlow.tsx";
import { createSelectionWriter } from "./selectionWrites.ts";
import { AGENTS } from "./shell/agents.tsx";
import type { AgentEntry, AgentState, TrayHost } from "./shell/agentRegistry.ts";
import { trayAgentState, trayModelRows, trayModelsNotice, trayUsage } from "./trayView.ts";
import type { TrayModelRow, TrayModelsNotice, TrayUsage } from "./trayView.ts";
import type { GatewayState, GatewayUnreadable, UsageView } from "./types.ts";
import { BusySlot, Button, Menu, MenuItem, Tooltip } from "./ui/index.ts";
import { UsageTrayBlock } from "./usage/UsageTrayBlock.tsx";
import "./TrayPanel.css";

/// 菜单栏面板（DESIGN「托盘面板」；2026-09-30 起是 macOS 菜单风格，#618 起照 macOS 26 原生菜单的度量）。宽 300；
/// 底是系统材质（macOS 26 起新玻璃、圆角 12，更早的系统老菜单材质、圆角 10；原生窗口是不激活应用的 NSPanel，材质、圆角与位置在 tray.rs）。
///
/// **分两段**（2026-10-08 #313 R38，画板「用量与托盘」），段间一道系统分隔线：
/// - `用量`：只放菜单栏上那两项（agent 或模型提供商），每项一块、窗口全列（UsageTrayBlock）；末尾一行
///   `查看全部用量`（右侧 `还有 N 项 ›`）去用量页。没选进菜单栏的项不在托盘里
/// - `第三方模型`：每个能接的 agent 一行开关，从外壳的 agent 注册表生成（节的 `trayRow` → TrayModelsRow.tsx），
///   与用量选了哪两项无关
/// **一条左沿**：段名、块头图标、行首图标、菜单项的字都从面板内 16 起（2026-09-25，三条左沿就是乱）。不列在用的模型。
///
/// 面板只管面板级的事：读回状态（每次弹出都重读）、把后端给的新状态画上去并广播给主窗口、焦点落在面板本身、
/// Esc 收起、高度跟着内容走。最下面是菜单两项 `打开 Sophia` `退出`（退出的确认在菜单下当场展开，
/// 同主窗口的退出流程，QuitFlow.tsx）。没有 `设置`
/// （D9，经 `打开 Sophia` 一步可达）；`退出` 后不写 `⌘Q`（面板不激活 Sophia，⌘Q 退出的是前台那个应用）。

/// 面板里的动作做不成：主窗口到前面、切到 Codex 页、把原话带过去（面板放不下一段解释）
const failOver = (error: unknown) =>
  void api.trayOpenMain("models", parseBackendError(String(error)).message);

/// 面板开着时倒计时（「2:58 后重置」）与「N 分钟前更新」按分钟走：到点重读一次用量视图
const USAGE_TICK_MS = 60_000;

export default function TrayPanel() {
  const [state, setState] = useState<GatewayState | null>(null);
  /// 模型状态整个读不回来（命令本身失败）：`第三方模型` 段照样在，说读不到、给 `打开 Sophia`（#472 Q3）。
  /// 原来一读不到就把主窗口叫到前面，每次弹出面板都跳一次
  const [unreadable, setUnreadable] = useState<GatewayUnreadable | null>(null);
  /// 用量视图（文字在后端算好）；还没读回来、或这台机器没有用量是 null
  const [usage, setUsage] = useState<UsageView | null>(null);
  /// 第几次弹出：行据此收回上次没答的确认
  const [openedAt, setOpenedAt] = useState(0);
  const mounted = useRef(true);
  /// 后端给的状态一律经它：画上去、广播给主窗口（与 Codex 页同一个入口）
  const [writer] = useState(() =>
    createSelectionWriter<GatewayState>({
      paint: (next) => setState(next),
      report: () => void emit("gateway-changed"),
      reread: () => api.gatewayState(),
      onDone: () => undefined,
      onFail: (_message, error) => failOver(error),
      alive: () => mounted.current,
    }),
  );
  const applyState = writer.accept;
  const alive = useCallback(() => mounted.current, []);
  const idle = useCallback(() => writer.idle(), [writer]);

  const refresh = useCallback(async () => {
    try {
      const next = await api.gatewayState();
      if (!mounted.current) return;
      setUnreadable(null);
      applyState(next);
    } catch (error) {
      if (!mounted.current) return;
      const parsed = parseBackendError(String(error));
      setUnreadable({
        kind: "other",
        path: "",
        line: null,
        reason: "",
        detail: parsed.detail ?? String(error),
      });
    }
  }, [applyState]);

  /// 读用量视图。`opened`：刚弹出，顺带让后端补取一次（R6），新数经 `usage-changed` 到
  const readUsage = useCallback(async (opened: boolean) => {
    try {
      const next = await api.usageView(opened);
      if (mounted.current) setUsage(next);
    } catch {
      // 读不到用量不挡面板：用量行不出，第三方模型照旧
    }
  }, []);

  // 换了界面语言：用量与模型状态里的文字是后端按语言算好的，重读
  useOnLocaleChange(() => {
    void refresh();
    void readUsage(false);
  });

  // 后端取到新数（或状态变了）：重读算好的文字；面板开着时按分钟重读，倒计时跟着走
  useEffect(() => {
    const pending = listen("usage-changed", () => void readUsage(false));
    const timer = window.setInterval(() => {
      if (document.hasFocus()) void readUsage(false);
    }, USAGE_TICK_MS);
    return () => {
      window.clearInterval(timer);
      void pending.then((un) => un());
    };
  }, [readUsage]);

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    // 面板窗口在应用启动时就建好、藏着（tray.rs）：加载不算「打开托盘」，只读现有的，不让后端补取（AC16）
    void readUsage(false);
    // 每次弹出都重读：主窗口、命令行、别的程序都可能改过状态；外部重启 / 打开了 Codex，键要自己消失
    const pending = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) {
        // 面板收起：刚登上时那一行「已登录为 邮箱」看过了，收起（#608 画板 B1）。在浏览器里授权时面板也会
        // 失焦收起，那时还在等授权，后端不动；授权完再弹出时照样看得到
        void api.usageConnectSeen().catch(() => undefined);
        return;
      }
      // 弹出时焦点落在面板本身，不落在任何控件上：否则 WebKit 把它交给第一个能聚焦的东西
      // （禁用开关的原因包层），一弹出就是焦点框 + 原因提示。Tab 仍从第一个控件开始
      // 窗口变成键窗口之后 WebKit 才挑初始焦点，所以下一帧再收一次
      rootRef.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }));
      setOpenedAt((n) => n + 1);
      void refresh();
      // 真正弹出才算打开托盘：顺带补取一次（R6）
      void readUsage(true);
    });
    return () => {
      mounted.current = false;
      void pending.then((un) => un());
    };
  }, [refresh, readUsage]);

  // Esc 收起面板（行里有确认开着时，那一行在捕获阶段先接住、只收回那一问）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void api.trayHide();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // 面板高度跟着内容走：确认、灰面板展开时高一点
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const report = () => void api.traySetHeight(Math.ceil(root.getBoundingClientRect().height));
    const observer = new ResizeObserver(report);
    observer.observe(root);
    report();
    return () => observer.disconnect();
  }, []);

  /// `退出`：同主窗口的退出流程，确认在面板里当场展开（窄面板形态）
  const quit = useQuitFlow(true);
  // 面板重新打开：上次没回答的退出确认不留着（同重启确认）
  const dismissQuit = quit.dismiss;
  useEffect(() => dismissQuit(), [openedAt, dismissQuit]);

  const agentState = trayAgentState(state, usage, unreadable);
  const bare =
    trayUsage(usage) === null &&
    trayModelRows(AGENTS, agentState).length === 0 &&
    trayModelsNotice(agentState) === null;
  const rereadUsage = useCallback(() => readUsage(false), [readUsage]);
  const host: TrayHost = {
    applyGateway: applyState,
    idle,
    alive,
    openedAt,
    failOver,
    rereadUsage,
  };

  return (
    <div className={`tray${bare ? " tray--bare" : ""}`} ref={rootRef} tabIndex={-1}>
      <TrayBody state={agentState} host={host} />
      {/* 菜单两项（Menu 常驻在面板里：项高 24、13 号字、高亮条左右缩 5，字与段名同一条左沿 16） */}
      <Menu context="panel" label="Sophia">
        <MenuItem onSelect={() => void api.trayOpenMain(null, null)}>
          {t("tray.menu.open")}
        </MenuItem>
        <MenuItem onSelect={quit.start}>{t("tray.menu.quit")}</MenuItem>
      </Menu>
      {quit.dialog ? <div className="tray__confirm">{quit.dialog}</div> : null}
    </div>
  );
}

/// 菜单之上的两段：`用量`（有用量的项才有）与 `第三方模型`（有能接的 agent 才有），每段下面一道分隔线。
/// `registry` 默认是真表，测试可换
export function TrayBody({
  state,
  host,
  registry = AGENTS,
}: {
  state: AgentState;
  host: TrayHost;
  registry?: ReadonlyArray<AgentEntry>;
}) {
  const usage = trayUsage(state.usage);
  const rows = trayModelRows(registry, state);
  const notice = trayModelsNotice(state);
  return (
    <>
      {usage ? (
        <>
          <TrayUsageSection usage={usage} host={host} />
          <hr className="tray__rule" />
        </>
      ) : null}
      {rows.length > 0 || notice === "unreadable" ? (
        <>
          <TrayModelsSection rows={rows} state={state} host={host} notice={notice} />
          <hr className="tray__rule" />
        </>
      ) : null}
    </>
  );
}

/// 段名：11 / 600 系统次要色（系统菜单的小标题，不转大写），左沿 16
function TraySection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="tray__section" aria-labelledby={id}>
      <h2 className="tray__title" id={id}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/// `用量` 段：菜单栏上那两项各一块，末尾 `查看全部用量`（菜单项，悬停整行强调色）+ 右侧 `还有 N 项 ›`
function TrayUsageSection({ usage, host }: { usage: TrayUsage; host: TrayHost }) {
  return (
    <TraySection title={t("tray.usage.title")}>
      {usage.items.map((item) => (
        <UsageTrayBlock key={item.id} usage={item} tray={host} />
      ))}
      <Menu context="panel" label={t("tray.usage.title")}>
        <MenuItem
          count={usage.rest > 0 ? tn("tray.usage.more", usage.rest) : undefined}
          onSelect={() => void api.trayOpenMain("usage", null)}
        >
          {t("tray.usage.all")}
        </MenuItem>
      </Menu>
    </TraySection>
  );
}

/// `第三方模型` 段：每个能接的 agent 一行（行首图标 + 模型页里的名字 + 右端 [键位 12 开关]），画法在注册表的节上
function TrayModelsSection({
  rows,
  state,
  host,
  notice,
}: {
  rows: TrayModelRow[];
  state: AgentState;
  host: TrayHost;
  /// 段名下那一行（读不到状态 / 路由没在跑），在各家之上
  notice: TrayModelsNotice | null;
}) {
  return (
    <TraySection title={t("tray.models.title")}>
      {notice ? <TrayModelsNoticeLine notice={notice} host={host} /> : null}
      {/* 一家一组：家与家之间留空（同 `用量` 段块与块之间） */}
      {rows.map((row) => (
        <TrayAgentGroup key={row.key}>
          {(announce) => (
            <row.Row
              agent={row.agent}
              name={row.name}
              title={row.title}
              state={state}
              tray={host}
              announce={announce}
            />
          )}
        </TrayAgentGroup>
      ))}
    </TraySection>
  );
}

/// `第三方模型` 段名下那一行（#472 Q3）：一句灰字（12 系统次要色，同第二行的灰字，放不下照常折行、这一行跟着长高）
/// …… 右端一颗系统小按键，**放在键位上**（开关左边 12，开关那一格空着），与各家的 `启动` / `重启` 对成一列。
/// - 读不到状态：`无法读取状态` + `查看`（读屏与提示框 `在 Sophia 中查看`；主窗口到前面、切到模型页，那里说原因、
///   给修复的键）。键面不写 `打开 Sophia`：下面的菜单项就叫这个
/// - 路由没在跑：`无法连接第三方模型` + `重启`（托盘的键名只有 `启动` / `重启` 两种；读屏与提示框全称
///   `重启第三方模型的连接`，包含键面的字），重新接上路由。重启没成：同面板里别的做不成，主窗口到前面把原话带过去
function TrayModelsNoticeLine({ notice, host }: { notice: TrayModelsNotice; host: TrayHost }) {
  const [busy, setBusy] = useState(false);
  const restart = async () => {
    setBusy(true);
    try {
      await host.idle();
      const next = await api.gatewayRestart();
      if (host.alive()) host.applyGateway(next);
    } catch (error) {
      host.failOver(error);
    } finally {
      if (host.alive()) setBusy(false);
    }
  };
  const unreadable = notice === "unreadable";
  const fullName = unreadable ? t("tray.models.viewName") : t("tray.router.restartName");
  const busyLabel = t("models.todo.routerRestarting");
  return (
    <div className="tray__line">
      <span className="tray__note">
        {unreadable ? t("tray.models.unreadable") : t("models.todo.routerDown")}
      </span>
      <span className="tray__end">
        {unreadable ? (
          <Tooltip content={fullName} placement="bottom">
            <Button
              size="compact"
              ariaLabel={fullName}
              onClick={() => void api.trayOpenMain("models", null)}
            >
              {t("tray.models.view")}
            </Button>
          </Tooltip>
        ) : (
          <Tooltip content={busy ? busyLabel : fullName} placement="bottom">
            <BusySlot busy={busy} mode="key" label={busyLabel}>
              <Button
                size="compact"
                ariaDisabled={busy}
                ariaLabel={busy ? busyLabel : fullName}
                onClick={busy ? undefined : () => void restart()}
              >
                {t("tray.key.restart")}
              </Button>
            </BusySlot>
          </Tooltip>
        )}
        {/* 开关那一格空着：键落在各家的键位上，对成一列 */}
        <span className="tray__switch-gap" aria-hidden="true" />
      </span>
    </div>
  );
}

/// 一家一组。
/// - 读屏区：一直挂着、先空着（`role="status"`），没做成的那一句（灰面板）由这一家的行经 `announce`
///   填进来——不连同内容一起插进去，VoiceOver 才不漏念
/// - 焦点：键盘焦点在这一组里、而它所在的那颗键做完就消失了（`✓ 已启动`、或让给灰面板）时，焦点不掉到 body：
///   有灰面板给它的键（`再试一次`），没有给这一家的开关；程序放的焦点不唤起提示框（`focusQuietly`），不盖住结果。
///   忙碌期间键不重挂，焦点本来就留在键上（BusySlot key）
function TrayAgentGroup({
  children,
}: {
  children: (announce: (text: string) => void) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState("");
  // 同一句再说一次也要念：先清空，下一帧再填
  const announce = useCallback((text: string) => {
    setSaid("");
    requestAnimationFrame(() => setSaid(text));
  }, []);
  useEffect(() => {
    const group = ref.current;
    if (!group) return;
    let inside = false;
    const onIn = () => {
      inside = true;
    };
    // 焦点去了别处才算离开；被移走的元素不带去向（relatedTarget 为 null），不算
    const onOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && !group.contains(next)) inside = false;
    };
    const observer = new MutationObserver(() => {
      if (!inside) return;
      const active = document.activeElement;
      if (active && active !== document.body) {
        if (!group.contains(active)) inside = false;
        return;
      }
      const target =
        group.querySelector<HTMLElement>("[data-hint-action] button:not([disabled])") ??
        group.querySelector<HTMLElement>('button:not([disabled]), [tabindex="0"]');
      if (target) focusQuietly(target);
    });
    group.addEventListener("focusin", onIn);
    group.addEventListener("focusout", onOut);
    observer.observe(group, { childList: true, subtree: true });
    return () => {
      group.removeEventListener("focusin", onIn);
      group.removeEventListener("focusout", onOut);
      observer.disconnect();
    };
  }, []);
  return (
    <div ref={ref} className="tray__agent">
      {children(announce)}
      <span className="tray__live" role="status">
        {said}
      </span>
    </div>
  );
}
