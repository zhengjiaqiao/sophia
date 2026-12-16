/// 网关并入 Sophia 之后的界面（spec 2026-10-03-gateway-in-app）：退出确认的文案选择、确认框的忙碌与单键、
/// 路由那一条待办的几种原因、换端口的灰字、设置页的开机启动一行
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { render } from "./ui-render.ts";
import { setLocale, t } from "../src/i18n.ts";
import {
  quitBusyText,
  quitConfirmText,
  quitFailureDetail,
  quitFailureText,
  quitNeedsConfirm,
} from "../src/quitView.ts";
import { portMovedNote, routerTodo, showRouterTodo } from "../src/modelsView.ts";
import { gatewayFixture, CLAUDE_OFF } from "./gateway-fixture.ts";
import type { CodexFixture } from "./gateway-fixture.ts";
import type { GatewayState, QuitPreview } from "../src/types.ts";

const { Confirm } = await import("../src/ui/Confirm.tsx");

const noop = () => {};
const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

const preview = (over: Partial<QuitPreview> = {}): QuitPreview => ({
  codex: false,
  codexAppRunning: false,
  codexTerminal: false,
  claude: false,
  claudeRunning: false,
  workbuddy: false,
  ...over,
});

const state = (overrides: Partial<CodexFixture> = {}): GatewayState =>
  gatewayFixture({
    supported: true,
    providers: [],
    enabled: false,
    needsCodexRestart: false,
    router: { running: false, port: 47328, error: "" },
    codex: { version: "26.0", running: true, catalogVersion: "1", drift: false, appName: "" },
    conflict: "",
    takeover: null,
    ...overrides,
  });

// ===== 退出确认（R5、R6、R9） =====

test("AC7 两家都没在用第三方模型：不确认，直接退出；有一家在用就确认", () => {
  assert.equal(quitNeedsConfirm(preview()), false);
  assert.equal(quitNeedsConfirm(preview({ codexTerminal: true, codexAppRunning: true })), false);
  assert.equal(quitNeedsConfirm(preview({ codex: true })), true);
  assert.equal(quitNeedsConfirm(preview({ claude: true })), true);
});

test("AC6 确认框：一句合并主句（接了第三方模型的按 Codex、Claude、WorkBuddy 的先后）+ 只写有额外代价的；终端里有 Codex 时补一句（只在 Codex 要改回时）", () => {
  const both = quitConfirmText(preview({ codex: true, claude: true }));
  assert.equal(both.title, "退出 Sophia？");
  assert.equal(
    both.body,
    "Codex、Claude 接入的第三方模型会先移除，下次打开 Sophia 再接回来。Codex 和 Claude 会马上重启，正在进行的对话会中断。",
  );
  assert.equal(
    quitConfirmText(preview({ codex: true })).body,
    "Codex 接入的第三方模型会先移除，下次打开 Sophia 再接回来。Codex 会马上重启，正在进行的对话会中断。",
  );
  assert.equal(
    quitConfirmText(preview({ claude: true })).body,
    "Claude 接入的第三方模型会先移除，下次打开 Sophia 再接回来。Claude 会马上重启，正在进行的对话会中断。",
  );
  assert.equal(
    quitConfirmText(preview({ codex: true, codexTerminal: true })).body,
    "Codex 接入的第三方模型会先移除，下次打开 Sophia 再接回来。Codex 会马上重启，正在进行的对话会中断。终端里的 Codex 也会中断，需要你自己重启。",
  );
  // Codex 不改回时，终端里那个与退出无关
  assert.equal(
    quitConfirmText(preview({ claude: true, codexTerminal: true })).body,
    "Claude 接入的第三方模型会先移除，下次打开 Sophia 再接回来。Claude 会马上重启，正在进行的对话会中断。",
  );
  assert.equal(t("shell.quit.confirm"), "退出");
});

test("#266 WorkBuddy 里写着 Sophia 的模型：退出要确认，主句点名 WorkBuddy；它没有额外代价，不另写一句", () => {
  assert.equal(quitNeedsConfirm(preview({ workbuddy: true })), true);
  assert.equal(
    quitConfirmText(preview({ workbuddy: true })).body,
    "WorkBuddy 接入的第三方模型会先移除，下次打开 Sophia 再接回来。",
  );
  assert.equal(
    quitConfirmText(preview({ codex: true, workbuddy: true, codexTerminal: true })).body,
    "Codex、WorkBuddy 接入的第三方模型会先移除，下次打开 Sophia 再接回来。Codex 会马上重启，正在进行的对话会中断。终端里的 Codex 也会中断，需要你自己重启。",
  );
  assert.equal(
    quitConfirmText(preview({ codex: true, claude: true, workbuddy: true })).body,
    "Codex、Claude、WorkBuddy 接入的第三方模型会先移除，下次打开 Sophia 再接回来。Codex 和 Claude 会马上重启，正在进行的对话会中断。",
  );
  const fail = (agent: "codex" | "workbuddy") => ({
    agent,
    step: agent === "codex" ? ("restart" as const) : ("restore" as const),
    code: "internal",
    message: "…",
  });
  assert.deepEqual(quitFailureText([fail("workbuddy")]), {
    title: "从 WorkBuddy 移除 Sophia 加的模型失败",
    body: "Sophia 退出后 WorkBuddy 里 Sophia 加的模型无法使用，重新打开 Sophia 就能恢复。",
  });
  assert.deepEqual(quitFailureText([fail("codex"), fail("workbuddy")]), {
    title: "Codex 重启失败",
    body: "Codex 已改回官方模型，手动重启它就能用。Sophia 退出后 WorkBuddy 里 Sophia 加的模型无法使用，重新打开 Sophia 就能恢复。",
  });
});

test("忙碌一句跟着 quit-progress 的 step 走", () => {
  assert.equal(quitBusyText("restartingCodex"), "正在重启 Codex");
  assert.equal(quitBusyText("restartingClaude"), "正在重启 Claude");
});

test("AC10 没做成的说明：Codex / Claude / 两家；都做成为 null", () => {
  const fail = (agent: "codex" | "claude") => ({
    agent,
    step: "restart" as const,
    code: "desktop_busy",
    message: "…",
  });
  assert.equal(quitFailureText([]), null);
  assert.deepEqual(quitFailureText([fail("codex")]), {
    title: "Codex 重启失败",
    body: "Codex 已改回官方模型，手动重启它就能用。",
  });
  assert.deepEqual(quitFailureText([fail("claude")]), {
    title: "Claude 改回官方模型失败",
    body: "Sophia 退出后 Claude 暂时无法使用，重新打开 Sophia 就能恢复。",
  });
  assert.deepEqual(quitFailureText([fail("codex"), fail("claude")]), {
    title: "Codex 和 Claude 重启失败",
    body: "Codex 已改回官方模型，手动重启它就能用。Sophia 退出后 Claude 暂时无法使用，重新打开 Sophia 就能恢复。",
  });
});

test("#444 Codex 没改回（设置没写成、仍指着路由）：不说「已改回」，照 Claude 那句说后果与恢复办法；原文进「!」", () => {
  const restore = {
    agent: "codex" as const,
    step: "restore" as const,
    code: "internal",
    message: "配置写入失败",
  };
  const claude = {
    agent: "claude" as const,
    step: null,
    code: "desktop_busy",
    message: "Claude 15 秒内没有退出",
  };
  assert.deepEqual(quitFailureText([restore]), {
    title: "Codex 改回官方模型失败",
    body: "Sophia 退出后 Codex 暂时无法使用，重新打开 Sophia 就能恢复。",
  });
  assert.deepEqual(quitFailureText([restore, claude]), {
    title: "Codex 和 Claude 改回官方模型失败",
    body: "Sophia 退出后 Codex 和 Claude 暂时无法使用，重新打开 Sophia 就能恢复。",
  });
  // Codex 只是重启失败、Claude 没改回：照旧
  assert.deepEqual(
    quitFailureText([
      { ...restore, agent: "claude" },
      { ...restore, step: "restart" },
    ]),
    {
      title: "Codex 和 Claude 重启失败",
      body: "Codex 已改回官方模型，手动重启它就能用。Sophia 退出后 Claude 暂时无法使用，重新打开 Sophia 就能恢复。",
    },
  );
  assert.equal(
    quitFailureDetail([restore, claude]),
    "Codex: 配置写入失败\nClaude: Claude 15 秒内没有退出",
  );
  assert.equal(quitFailureDetail([{ ...restore, message: "" }]), null);
  try {
    setLocale("en");
    assert.deepEqual(quitFailureText([restore]), {
      title: "Couldn't switch Codex back to the official models",
      body: "Codex won't work after Sophia quits. Open Sophia again to restore it.",
    });
    setLocale("zh-Hant");
    assert.equal(quitFailureText([restore, claude])!.title, "Codex 和 Claude 改回官方模型失敗");
  } finally {
    setLocale("zh-Hans");
  }
});

test("English 与繁體：退出写 Quit / 結束，句子之间 English 留空格", () => {
  try {
    setLocale("en");
    const text = quitConfirmText(preview({ codex: true, codexTerminal: true }));
    assert.equal(text.title, "Quit Sophia?");
    assert.match(
      text.body,
      /^Third-party models connected to Codex will be removed for now and connected again the next time you open Sophia\. Codex will restart right away\. Conversations in progress will be interrupted\. Codex in the terminal will be interrupted too\. You'll need to restart it yourself\.$/,
    );
    const both = quitFailureText(
      [
        { agent: "codex", step: "restart", code: "x", message: "" },
        { agent: "claude", step: null, code: "x", message: "" },
      ],
      "Codex",
    );
    assert.match(both!.body, /use it\. Claude/);
    setLocale("zh-Hant");
    assert.equal(t("shell.quit.confirm"), "結束");
  } finally {
    setLocale("zh-Hans");
  }
});

// ===== 确认框：忙碌与单键 =====

test("Confirm 忙碌：键区原位锁住（过了门槛换成刻度 + 一句），忙时没有取消的路", () => {
  const html = render(Confirm, {
    title: "退出 Sophia？",
    confirmLabel: "退出",
    onConfirm: noop,
    onCancel: noop,
    busy: "正在重启 Codex",
  });
  assert.match(html, /ss-confirm__foot"><span class="ss-locked" data-busyslot="" aria-busy="true">/);
  const idle = render(Confirm, {
    title: "退出 Sophia？",
    confirmLabel: "退出",
    onConfirm: noop,
    onCancel: noop,
  });
  assert.doesNotMatch(idle, /ss-locked/);
  assert.equal((idle.match(/<button/g) ?? []).length, 2);
});

test("Confirm 单键：不给 onCancel 就只有主动作一颗键", () => {
  const html = render(Confirm, {
    title: "Codex 重启失败",
    confirmLabel: "退出",
    onConfirm: noop,
  });
  assert.equal((html.match(/<button/g) ?? []).length, 1);
  assert.doesNotMatch(html, />取消</);
  assert.match(html, /ss-btn--primary/);
});

test("#444 Confirm 单键带原文：标题前一颗「!」（同出错页标题），没有原文不画；退出没做成的框把原文交给它", () => {
  const html = render(Confirm, {
    title: "Codex 改回官方模型失败",
    confirmLabel: "退出",
    onConfirm: noop,
    details: { text: "Codex: 配置写入失败", onCopy: noop },
  });
  assert.match(html, /ss-confirm__title ss-confirm__title--details/);
  assert.match(html, /ss-markbtn--title/);
  assert.match(html, /aria-label="查看错误详情"/);
  const plain = render(Confirm, { title: "Codex 重启失败", confirmLabel: "退出", onConfirm: noop });
  assert.doesNotMatch(plain, /ss-markbtn/);
  assert.match(src("QuitFlow.tsx"), /quitFailureDetail\(stage\.failures\)/);
});

test("退出流程：菜单 ⌘Q 经 quit-requested 到主窗口（窗口正中），托盘用同一段流程的窄面板；托盘不再直接退出", () => {
  const app = src("App.tsx");
  assert.match(app, /listen\("quit-requested"/);
  assert.match(app, /useQuitFlow\(\)/);
  const tray = src("TrayPanel.tsx");
  assert.match(tray, /useQuitFlow\(true\)/);
  assert.doesNotMatch(tray, /trayQuit/);
  const flow = src("QuitFlow.tsx");
  assert.match(flow, /listen<\{ step: QuitStep \}>\("quit-progress"/);
  assert.match(flow, /api\.appExitNow\(\)/);
  assert.doesNotMatch(src("api.ts"), /tray_quit/);
  // 托盘里的确认是系统样式（2026-10-03 产品负责人）：不垫底块、顶上一条分隔线、主动作是系统强调色的默认键
  const trayCss = src("TrayPanel.css");
  for (const hook of [
    /--confirm-inline-bg:\s*transparent/,
    /--confirm-inline-rule:\s*block/,
    /--key-primary-bg:\s*var\(--sys-accent\)/,
    /--key-primary-ink:\s*var\(--sys-knob\)/,
  ]) {
    assert.match(trayCss, hook);
  }
});

// ===== 路由那一条待办与换端口的灰字（R4、R13） =====

test("AC5 另一个 Sophia 占着端口：不看开关也出待办（Codex 设置已改回、开关是关的），键是再试一次", () => {
  const s = state({ portNotice: { code: "another_sophia", port: 47328 }, wanted: true });
  assert.deepEqual(routerTodo(s, false, { reason: "原话" }), {
    message: "另一个 Sophia 正在运行",
    reason: "退出它之后再试一次",
    detail: null,
    label: "再试一次",
    busy: "正在重新连接",
  });
  assert.equal(showRouterTodo(s, false), true);
});

test("AC5a 端口都被占：第一层只说结果，端口范围进「!」（#344）", () => {
  const todo = routerTodo(state({ portNotice: { code: "ports_busy" } }), true, null);
  assert.equal(todo?.message, "第三方模型无法使用");
  assert.equal(todo?.reason, "端口被其他程序占用");
  assert.equal(todo?.detail, "端口 47328–47339 均被占用");
});

test("无法连接第三方模型（路由没在跑、没有端口说明）：照旧自愈过一次才出，原因是自愈失败的原话；都好时没有", () => {
  const down = state({ enabled: true });
  assert.equal(routerTodo(down, false, null), null);
  assert.deepEqual(routerTodo(down, true, { reason: "原话", detail: "port 47328: 原文" }), {
    message: "无法连接第三方模型",
    reason: "原话",
    detail: "port 47328: 原文",
    label: "重新连接",
    busy: "正在重新连接",
  });
  assert.equal(
    routerTodo(state({ enabled: true, router: { running: true, port: 1, error: "" } }), true, null),
    null,
  );
});

test("AC4 换了端口：等重启的那一家行上一句灰字，重启过了就不再说", () => {
  const moved = { code: "port_moved", from: 47328, to: 47329 } as const;
  const codexWaiting = state({ enabled: true, needsCodexRestart: true, portNotice: moved });
  assert.equal(
    portMovedNote(codexWaiting, "codex"),
    "原来的端口被别的程序占用了，已自动换一个，重启 Codex 后生效",
  );
  assert.equal(portMovedNote(state({ enabled: true, portNotice: moved }), "codex"), null);
  assert.equal(portMovedNote(state({ enabled: true, needsCodexRestart: true }), "codex"), null);
  const claudeWaiting = state({
    portNotice: moved,
    claude: {
      ...CLAUDE_OFF,
      enabled: true,
      claude: {
        ...CLAUDE_OFF.claude!,
        desktop: { ...CLAUDE_OFF.claude!.desktop, running: true, needsRestart: true },
      },
    },
  });
  assert.equal(
    portMovedNote(claudeWaiting, "claude"),
    "原来的端口被别的程序占用了，已自动换一个，重启 Claude 后生效",
  );
  assert.equal(portMovedNote(state({ portNotice: moved }), "claude"), null);
  // 模型页一层（#259）：两家都由注册表的 `listRow.note` 接到行上的灰字
  const agents = src("shell/agents.tsx");
  assert.match(agents, /portMovedNote\(s\.gateway, "codex"\)/);
  assert.match(agents, /portMovedNote\(s\.gateway, "claude"\)/);
  assert.match(src("shell/ModelsPage.tsx"), /className="models-row__note"/);
});

// ===== 设置页：启动 · 开机启动（R15、R16） =====

test("AC17 开机启动是「通用」一节的第三行（外观之后、`Skills 和 MCP` 一节之前）：读系统的、读回来之前不画开关、写不成读回原样", () => {
  const page = src("pages/SettingsPage.tsx");
  const row = page.indexOf('label={t("settings.startup.autostart")}');
  assert.ok(row > page.indexOf("<AppearanceRow "));
  assert.ok(row < page.indexOf('t("settings.skillsMcp.section")'));
  assert.ok(page.indexOf('t("settings.general.section")') < page.indexOf("<LanguageRow "));
  assert.doesNotMatch(page, /settings\.startup\.section/);
  assert.match(page, /api\.autostartGet\(\)/);
  assert.match(page, /autostart === null \? null : \(\s*<Switch/);
  // 写不成读回原样，再说「设置保存失败」（带「再试一次」，spec #239）
  assert.match(
    page,
    /setAutostart\(!next\);\s*saveFailed\(e, \(\) => void toggleAutostart\(next\)\)/,
  );
  // 设置行：名字与灰字在左、开关在右（2026-10-04 画板 B）
  assert.match(
    page,
    /<SettingRow\s+label=\{t\("settings\.startup\.autostart"\)\}\s+note=\{t\("settings\.startup\.autostartNote"\)\}\s*>\s*\{autostart === null/,
  );
  assert.equal(t("settings.general.section"), "通用");
  assert.equal(t("settings.startup.autostart"), "开机启动");
  assert.equal(t("settings.startup.autostartNote"), "登录后在菜单栏运行，第三方模型开机就能用");
});

test("AC19 文案里不再有后台服务、退出不受影响的说法", () => {
  for (const lang of ["zh-Hans", "zh-Hant", "en"]) {
    for (const block of ["models", "tray", "shell", "settings"]) {
      const text = readFileSync(
        new URL(`../locales/${lang}/${block}.json`, import.meta.url),
        "utf8",
      );
      assert.doesNotMatch(
        text,
        /后台服务|背景服務|background service|退出应用也不受影响|結束應用程式也不受影響|doesn't affect it/i,
        `${lang}/${block}`,
      );
    }
  }
});
