import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { withCopy } from "./copy.ts";
import { createElement } from "react";
import {
  trayAgentState,
  trayClaudeRow,
  trayModelRows,
  trayModelsNotice,
  trayRow,
  trayUsage,
  restartConsequence,
  restartTip,
} from "../src/trayView.ts";
// Claude 行的文案定义在 claudeView（Claude 的页、列表行、托盘说同一句，P5c 挪过去），托盘从那里取
import {
  claudeRestartConsequence,
  claudeSwitchTip,
  claudeAccountCost,
  claudeLaunchTip,
} from "../src/claudeView.ts";
import { enableDisabledReason, enableNeedsModels } from "../src/modelsView.ts";
import type { AgentEntry } from "../src/shell/agentRegistry.ts";
import { claudeGateway } from "../src/types.ts";
import type { AgentGatewayView, GatewayState, UsageItemView, UsageView } from "../src/types.ts";
import {
  CLAUDE_OFF,
  NO_MODELS,
  gatewayFixture,
  picked,
  type CodexFixture,
} from "./gateway-fixture.ts";
import { render } from "./ui-render.ts";
import * as i18n from "../src/i18n.ts";

const { AGENTS } = await import("../src/shell/agents.tsx");

// 用例按 Codex 的平铺字段写，夹具拼成按家拆开的 GatewayState（tests/gateway-fixture.ts）
type Fixture = Partial<CodexFixture>;
const state = (overrides: Fixture = {}): GatewayState => {
  return gatewayFixture({
    supported: true,
    models: NO_MODELS,
    enabled: false,
    needsCodexRestart: false,
    router: { running: false, port: 47328, error: "" },
    codex: { version: "26.0", running: false, catalogVersion: "1", drift: false },
    conflict: "",
    takeover: null,
    // 装着 Claude 桌面应用（没装的不出第三方模型那一行，#259）
    claude: { ...CLAUDE_OFF, installed: true },
    ...overrides,
  });
};

/// Codex 选了 n 个第三方模型（一家提供商 Kimi）
const withModels = (n: number, overrides: Fixture = {}) =>
  state({ models: picked(...[...Array(n)].map((_, i) => `Kimi/m${i}`)), ...overrides });

// UI v4：托盘与模型页同一行的缩小版——开关是 page Switch（不再是「启用 / 已启用」pill），
// 没有状态句（DESIGN「托盘面板」）。原先钉 label / status / needsSetup 的断言属于被推翻的行为，按新规范改写
test("AC1 已启用：开关开着、可点", () => {
  const row = trayRow(
    withModels(3, {
      enabled: true,
      router: { running: true, port: 47328, error: "" },
    }),
  );
  assert.equal(row.toggle.on, true);
  assert.equal(row.toggle.disabledReason, null);
  assert.equal("status" in row, false, "托盘没有状态句");
});

test("可以启用：开关关着、可点", () => {
  const row = trayRow(withModels(2));
  assert.equal(row.toggle.on, false);
  assert.equal(row.toggle.disabledReason, null);
});

// 原因的文案归 modelsView（与模型页那一行同一句），这里只钉「禁用、且说的是同一句」
test("没选第三方模型：开关禁用并说原因（与模型页同一句）；只选了官方模型也一样", () => {
  for (const s of [withModels(0), state({ models: picked("官方/gpt-6") })]) {
    const row = trayRow(s);
    assert.equal(row.toggle.on, false);
    assert.equal(row.toggle.disabledReason, enableDisabledReason(s));
    assert.equal(row.toggle.disabledReason, enableNeedsModels());
  }
});

test("AC3 由 agents-manager 启用：开关禁用，原因是先接管", () => {
  const row = trayRow(withModels(2, { takeover: { baseUrl: "https://x", selectedCount: 2 } }));
  assert.match(row.toggle.disabledReason ?? "", /接管/);
});

test("已启用时永远能关：哪怕模型清空了", () => {
  const row = trayRow(state({ enabled: true }));
  assert.equal(row.toggle.on, true);
  assert.equal(row.toggle.disabledReason, null);
});

test("#445 开着时设置被别处改了：托盘开关仍开着、能关（同 Codex 页）", () => {
  const row = trayRow(
    withModels(2, { enabled: false, wanted: true, overridden: true, conflict: "冲突" }),
  );
  assert.equal(row.toggle.on, true);
  assert.equal(row.toggle.disabledReason, null);
});

// ===== 用量（spec 2026-09-26-menubar-usage R10） =====

/// 后端给的一项（agent）里与画法无关的那几个字段：键、种类、名字、标志、选进菜单栏、出错类别、过期
const itemHead = (agent: "claude-code" | "codex") => ({
  key: `agent:${agent}`,
  id: `agent:${agent}`,
  accountText: null,
  kind: "agent" as const,
  group: "agent" as const,
  name: agent === "codex" ? "Codex" : "Claude",
  brand: agent,
  inMenuBar: true,
  problem: null,
  stale: false,
  dim: false,
  hint: null,
  briefHint: null,
  installUrl: null,
  switched: false,
});

const usageView = (overrides: Partial<UsageView> = {}): UsageView => ({
  state: { agents: [] },
  settings: {
    menuBarEnabled: false,
    displayMode: "remaining",
    items: null,
    perItem: {},
    refresh: "auto",
  },
  signedIn: ["agent:claude-code", "agent:codex"],
  items: [
    {
      ...itemHead("claude-code"),
      updatedText: "2 小时前更新",
      windows: [
        {
          label: "5 小时",
          percentText: "剩 93%",
          gaugePercent: 93,
          level: "great",
          face: "full",
          emphasize: false,
          amountText: null,
          resetText: "2:58 后重置",
        },
        {
          label: "本周",
          percentText: "剩 10%",
          gaugePercent: 10,
          level: "tight",
          face: "last",
          emphasize: true,
          amountText: null,
          resetText: "3 天后重置",
        },
      ],
      note: null,
      retry: false,
      connect: null,
    },
    {
      ...itemHead("codex"),
      updatedText: "1 分钟前更新",
      windows: [
        {
          label: "本周",
          percentText: "剩 100%",
          gaugePercent: 100,
          level: "great",
          face: "full",
          emphasize: false,
          amountText: null,
          resetText: "7 天后重置",
        },
      ],
      note: null,
      retry: false,
      connect: null,
    },
  ],
  menuBar: { segments: [] },
  ...overrides,
});

// 2026-10-08 #313 R38：托盘分两段——`用量`（菜单栏上那两项，按用量视图画）与 `第三方模型`（每个能接的 agent 一行，
// 按注册表画），取代「一个 agent 一块、块内用量与第三方模型各一行」
test("R38 `第三方模型` 段从注册表生成：每个能接的 agent 一行（行名是模型页里的名字），与用量无关；没装桌面应用不出 Claude 那一行；这台机器不支持、状态没读回来时整段不出", () => {
  const rows = (s: GatewayState | null, usage: UsageView | null = usageView()) =>
    trayModelRows(AGENTS, trayAgentState(s, usage)).map((r) => [r.agent, r.name, r.title]);
  assert.deepEqual(rows(state()), [
    ["codex", "Codex", "第三方模型"],
    ["claude-code", "Claude 桌面应用", "第三方模型"],
  ]);
  const all = trayModelRows(AGENTS, trayAgentState(state(), usageView()));
  assert.equal(all[0].Row, AGENTS[0].sections[0].trayRow);
  assert.equal(all[1].Row, AGENTS[1].sections[0].trayRow);
  // 与用量选了哪两项、读没读回来无关
  assert.deepEqual(rows(state(), null), rows(state()));
  assert.deepEqual(
    rows(
      state(),
      usageView({
        items: usageView().items.map((i) => ({ ...i, inMenuBar: false })),
      }),
    ),
    rows(state()),
  );
  // 没装 Claude 桌面应用（#259）：只剩 Codex
  assert.deepEqual(rows(state({ claude: CLAUDE_OFF })), [["codex", "Codex", "第三方模型"]]);
  assert.deepEqual(rows(state({ supported: false })), []);
  assert.deepEqual(rows(null), []);
});

test("R38 `用量` 段：只放选进菜单栏的项（agent 或模型提供商，按页面顺序），其余记成 `还有 N 项`；一项都没选时只剩 `查看全部用量`；没有用量、还没读回来时整段不出", () => {
  const [claude, codex] = usageView().items;
  const kimi: UsageItemView = {
    ...codex,
    key: "provider:kimi",
    kind: "provider",
    group: "provider",
    name: "Kimi 编程套餐",
    brand: "kimi",
    inMenuBar: false,
  };
  const keys = (u: UsageView | null) => {
    const part = trayUsage(u);
    return part && { items: part.items.map((i) => i.key), rest: part.rest };
  };
  assert.deepEqual(keys(usageView()), {
    items: ["agent:claude-code", "agent:codex"],
    rest: 0,
  });
  assert.deepEqual(
    keys(
      usageView({
        items: [claude, { ...codex, inMenuBar: false }, { ...kimi, inMenuBar: true }],
      }),
    ),
    { items: ["agent:claude-code", "provider:kimi"], rest: 1 },
  );
  assert.deepEqual(
    keys(
      usageView({
        items: [claude, codex, kimi].map((i) => ({ ...i, inMenuBar: false })),
      }),
    ),
    { items: [], rest: 3 },
  );
  assert.equal(trayUsage(null), null);
  assert.equal(trayUsage(usageView({ items: [] })), null);
});

const trayHost = {
  applyGateway: () => undefined,
  idle: async () => undefined,
  alive: () => true,
  openedAt: 0,
  failOver: () => undefined,
  rereadUsage: async () => undefined,
};

/// 托盘面板菜单之上的两段（TrayBody），按真表画
const renderBody = async (s: GatewayState | null, usage: UsageView | null = usageView()) => {
  const { TrayBody } = await import("../src/TrayPanel.tsx");
  return render(TrayBody, { state: trayAgentState(s, usage), host: trayHost });
};
/// `用量` 段里名为 name 的那一块（块与块不嵌套）
const usageBlock = (html: string, name: string) =>
  html.match(
    new RegExp(`<section class="tray__block" aria-label="${name}">[^]*?</section>`),
  )?.[0] ?? "";
/// `第三方模型` 段（段名起到段尾）
const modelsPart = (html: string) => {
  const at = html.indexOf(">第三方模型</h2>");
  return at < 0 ? "" : html.slice(at, html.indexOf("</section>", at));
};

test("R38 两段的样子：段名 `用量` / `第三方模型`，各段下一道分隔线；`用量` 段末尾 `查看全部用量` 是菜单项、右侧 `还有 N 项 ›`（0 项不写）", async () => {
  const [claude, codex] = usageView().items;
  const html = await renderBody(
    state(),
    usageView({ items: [claude, { ...codex, inMenuBar: false }] }),
  );
  assert.match(
    html,
    /^<section class="tray__section" aria-labelledby="[^"]+"><h2 class="tray__title" id="[^"]+">用量<\/h2><section class="tray__block" aria-label="Claude">[^]*<\/section><div class="ss-menulist ss-menulist--panel" role="menu" aria-label="用量"><button[^>]*role="menuitem"[^]*>查看全部用量<\/span><\/span><span class="ss-menuitem__count">还有 1 项 ›<\/span><\/button><\/div><\/section><hr class="tray__rule"\/><section class="tray__section"[^>]*><h2 class="tray__title"[^>]*>第三方模型<\/h2>[^]*<\/section><hr class="tray__rule"\/>$/,
  );
  assert.doesNotMatch(html, /aria-label="Codex"/, "没进菜单栏的项不在托盘里");
  const none = await renderBody(state());
  assert.match(none, />查看全部用量<\/span><\/span><\/button>/, "都在菜单栏上：不写还有几项");
  // 没有用量：只剩 `第三方模型` 段；两段都没有：什么都不画（只剩菜单）
  const noUsage = await renderBody(state(), null);
  assert.doesNotMatch(noUsage, /用量|tray__block/);
  assert.match(noUsage, /^<section class="tray__section"[^>]*><h2[^>]*>第三方模型</);
  assert.equal(await renderBody(state({ supported: false }), null), "");
  // 本机不支持第三方模型：只剩 `用量` 段
  const usageOnly = await renderBody(state({ supported: false }));
  assert.doesNotMatch(usageOnly, /第三方模型/);
  assert.equal(usageOnly.split('<hr class="tray__rule"/>').length - 1, 1);
});

test('`查看全部用量`：去主窗口的用量页（托盘 → tray_open_main("usage")，主窗口切过去、回到用量页本身）', () => {
  const src = withCopy(readFileSync(new URL("../src/TrayPanel.tsx", import.meta.url), "utf8"));
  assert.match(src, /api\.trayOpenMain\("usage", null\)/);
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const tray = app.slice(app.indexOf('"tray-navigate"'), app.indexOf("兜底：在 Finder 里"));
  assert.match(tray, /payload\.page === "usage"[^]*setUsageVisit\([^]*goDestination\(n, "usage"\)/);
  assert.match(app, /<UsagePage key=\{usageVisit\}/);
});

test("R10 块头：标志 + 名字后总写「N 分钟前更新」（弱字，不是控件）；提供商也成块（标志按 brand 取，取不到用首字母）", async () => {
  const [claude, codex] = usageView().items;
  const kimi: UsageItemView = {
    ...codex,
    key: "provider:kimi",
    kind: "provider",
    group: "provider",
    name: "Kimi 编程套餐",
    brand: "kimi",
    updatedText: "3 分钟前更新",
  };
  const html = await renderBody(state(), usageView({ items: [claude, kimi] }));
  assert.match(
    usageBlock(html, "Claude"),
    /tray__name">Claude<\/span><span class="tray__head-note">2 小时前更新</,
  );
  assert.match(
    usageBlock(html, "Kimi 编程套餐"),
    /tray__head">[^]*?<\/span><span class="tray__name">Kimi 编程套餐<\/span><span class="tray__head-note">3 分钟前更新</,
  );
  // 块的先后＝后端排好的页面顺序
  assert.ok(html.indexOf('aria-label="Claude"') < html.indexOf('aria-label="Kimi 编程套餐"'));
});

test("用量行：能再试的原因行右端一颗托盘小按键「再试一次」（同 `重启生效` 那种键），上一次的读数照画；被限流的不给", async () => {
  const [claude, codex] = usageView().items;
  const html = await renderBody(
    state(),
    usageView({
      items: [
        {
          ...claude,
          note: "Claude Code 版本可能太旧，更新后再试",
          retry: true,
        },
        {
          ...codex,
          windows: [],
          note: "被限流，约 5 分钟后再试",
          retry: false,
        },
      ],
    }),
  );
  const claudeHtml = usageBlock(html, "Claude");
  assert.match(claudeHtml, /usage-wins--stacked[^]*>剩 93%</, "上一次的读数照画");
  assert.match(
    claudeHtml,
    /<p class="usage-note usage-note--retry"><span class="usage-note__text">Claude Code 版本可能太旧，更新后再试<\/span><span class="ss-busyhost" data-busyslot=""><span class="ss-tipwrap is-idle"><button type="button" class="ss-btn ss-btn--compact">再试一次<\/button><\/span><\/span><\/p>/,
  );
  const codexHtml = usageBlock(html, "Codex");
  assert.match(codexHtml, /<p class="usage-note">被限流，约 5 分钟后再试<\/p>/);
  assert.doesNotMatch(codexHtml, /再试一次/);
});

test("只登录了桌面应用（画板 #206 状态 1、2）：块头写来源与时间、窗口行不写重置时间；超过一天只剩一句，块头不写时间", async () => {
  const [, codex] = usageView().items;
  const row = (label: string, pct: number) => ({
    label,
    percentText: `剩 ${pct}%`,
    gaugePercent: pct,
    level: "great" as const,
    face: "full" as const,
    emphasize: false,
    resetText: null,
    amountText: null,
  });
  const desktop: UsageItemView = {
    ...itemHead("claude-code"),
    updatedText: "来自 Claude 桌面应用 · 3 小时前",
    windows: [row("5 小时", 58), row("本周", 81)],
    note: null,
    retry: false,
    connect: null,
  };
  const claudePart = async (claude: UsageItemView) =>
    usageBlock(await renderBody(state(), usageView({ items: [claude, codex] })), "Claude");
  const fresh = await claudePart(desktop);
  assert.match(fresh, /tray__head-note">来自 Claude 桌面应用 · 3 小时前</);
  assert.match(fresh, /usage-wins--stacked[^]*>剩 58%<[^]*>剩 81%</);
  assert.doesNotMatch(fresh, /usage-win__reset|usage-note/);
  const old = await claudePart({
    ...desktop,
    updatedText: null,
    windows: [],
    note: "Claude 桌面应用 2 天没更新用量",
  });
  assert.doesNotMatch(old, /tray__head-note/);
  assert.doesNotMatch(old, /usage-wins/);
  assert.match(old, /<p class="usage-note">Claude 桌面应用 2 天没更新用量<\/p>/);
});

test("用量行（两行版式）正在读取：键锁住、aria-busy，过了忙碌门槛换成刻度 +「正在读取」", async () => {
  const { UsageWindows } = await import("../src/usage/UsageWindows.tsx");
  const [claude] = usageView().items;
  const usage = { ...claude, note: "Claude Code 没有回应", retry: true };
  const html = render(UsageWindows, {
    usage,
    stacked: true,
    retrying: true,
    onRetry: () => undefined,
  });
  assert.match(
    html,
    /<span class="ss-locked" data-busyslot="" aria-busy="true"><span class="ss-tipwrap is-idle"><button[^>]*>再试一次<\/button><\/span><\/span><\/p>/,
  );
  // 没给 onRetry（不在托盘或用量页里）：只有原因，不出键
  assert.doesNotMatch(render(UsageWindows, { usage, stacked: true }), /再试一次/);
});

test("R10 用量：托盘里一个窗口两行（#578 K′：上一行名字 + 「2:58 后重置」，下一行条 + 小脸 +「剩 93%」），紧张的那个加粗；条与文字同一刻度", async () => {
  const html = await renderBody(state());
  const claude = usageBlock(html, "Claude");
  assert.match(
    claude,
    /usage-wins--stacked[^]*?class="usage-win is-great">[^]*?>5 小时<[^]*?>2:58 后重置<[^]*?width:93%[^]*?>剩 93%<[^]*?class="usage-win is-tight is-bold">[^]*?>本周<[^]*?>3 天后重置<[^]*?width:10%[^]*?>剩 10%</,
  );
  // 条后 16px 状态小脸（#578 K′），按 face 画（#628），读屏读出档位词；百分比紧跟在它后面
  assert.match(
    claude,
    /usage-win__gauge"><span class="usage-win__bar"[^]*?<\/span><svg class="ss-face ss-face--full" width="16" height="16" viewBox="0 0 16 16"[^>]*aria-label="额度充裕">[^]*?<\/svg><span class="usage-win__pct">剩 93%</,
  );
  assert.match(claude, /ss-face--last" width="16"[^>]*aria-label="快用完了"/);
  assert.doesNotMatch(html, /tray__usage is-dim/, "读数是新的：不调淡");
  // `用量` 段在 `第三方模型` 段之前
  assert.match(html, /tray__usage[^]*剩 100%[^]*>第三方模型<\/h2>/);
});

test("R7 用量行下一句状态：被限流、失败原因、没有订阅额度；Codex 没登录（用量视图里没有它）时没有 Codex 那一块", async () => {
  const [claude] = usageView().items;
  const html = await renderBody(
    state(),
    usageView({
      signedIn: ["agent:claude-code"],
      items: [{ ...claude, windows: [], note: "被限流，约 5 分钟后再试" }],
    }),
  );
  assert.match(html, /usage-note">被限流，约 5 分钟后再试</);
  assert.doesNotMatch(html, /usage-wins/, "没有窗口就不画空的一排");
  assert.equal(usageBlock(html, "Codex"), "");
});

test("用量行按 core 给的 dim 调淡读数、条与小脸（同用量页；规则在 core `UsageItemView::dim`）", async () => {
  const [claude, codex] = usageView().items;
  const part = (items: UsageItemView[]) => renderBody(state(), usageView({ items }));
  const dimmed = await part([claude, { ...codex, stale: true, dim: true }]);
  assert.match(usageBlock(dimmed, "Codex"), /tray__usage is-dim/);
  assert.doesNotMatch(usageBlock(dimmed, "Claude"), /tray__usage is-dim/);
  // 原因行在、dim 却是 false（画的是桌面应用的新数，#606 画板 4B）：不调淡
  const noted = await part([{ ...claude, note: "Claude Code 没有回应", retry: true }, codex]);
  assert.doesNotMatch(noted, /tray__usage is-dim/);
});

test("往注册表加一个 agent、给它一节带 trayRow 的节：`第三方模型` 段按表的先后多一行、画出那一行，面板代码不改；没有 trayRow 的节不进托盘", async () => {
  const { TrayBody } = await import("../src/TrayPanel.tsx");
  const Section = () => createElement("p");
  const FakeRow = ({ name, title }: { name: string; title: string }) =>
    createElement("div", { className: "fake-row" }, `${name} · ${title}`);
  const registry: AgentEntry[] = [
    AGENTS[0],
    {
      id: "cursor",
      name: "Cursor",
      available: () => true,
      indicator: () => false,
      sections: [
        {
          id: "third-party-models",
          title: "第三方模型",
          Component: Section,
          trayRow: FakeRow,
        },
      ],
    },
    // 有节、但没有一节带托盘画法：不成行
    {
      id: "kiro",
      name: "Kiro",
      available: () => true,
      indicator: () => false,
      sections: [{ id: "third-party-models", title: "第三方模型", Component: Section }],
    },
  ];
  const agentState = trayAgentState(state(), null);
  assert.deepEqual(
    trayModelRows(registry, agentState).map((r) => r.name),
    ["Codex", "Cursor"],
  );
  const html = render(TrayBody, {
    state: agentState,
    host: trayHost,
    registry,
  });
  assert.match(
    modelsPart(html),
    /tray__cap-title">Codex<[^]*class="fake-row">Cursor · 第三方模型</,
  );
  assert.doesNotMatch(html, /Kiro/);
});

test("AC4 重启 Codex 的后果句：说会发生什么，不写「确定吗」；提示框写明只管桌面应用", () => {
  assert.match(restartConsequence("Codex"), /中断/);
  assert.doesNotMatch(restartConsequence("Codex"), /确定|是否/);
  assert.equal(restartTip("Codex"), "重启 Codex 桌面应用让改动生效，进行中的对话会中断");
});

// 「重启生效」只在有改动等着生效时出现：平时摆着是噪音，还多一个误触的机会
test("R4 没有改动等着生效：不出现「重启生效」", () => {
  assert.equal(trayRow(withModels(2)).showRestart, false);
  assert.equal(trayRow(withModels(2, { enabled: true })).showRestart, false);
});

test("R4 刚启用、Codex 还开着旧配置：出现「重启生效」", () => {
  const row = trayRow(
    withModels(2, {
      enabled: true,
      needsCodexRestart: true,
      router: { running: true, port: 47328, error: "" },
    }),
  );
  assert.equal(row.showRestart, true);
});

test("R4 刚停用也一样：Codex 的列表要重启才会变回去", () => {
  const row = trayRow(withModels(2, { enabled: false, needsCodexRestart: true }));
  assert.equal(row.showRestart, true);
});

test("托盘拨开关：拨了就写（switchGateway，不确认、不重启），滑块当即过去；确认只在「重启生效」上（同 Codex 页）", () => {
  const src = withCopy(readFileSync(new URL("../src/TrayModelsRow.tsx", import.meta.url), "utf8"));
  assert.doesNotMatch(src, /confirmSwitch|gatewayConfirmText|重启并|switched/);
  assert.match(src, /reason = await switchGateway\(next, \{/);
  // 开关与 Codex 页同一份（codexControls）：写配置期间滑块已在拨过去的那一侧
  assert.match(
    src,
    /<CodexSwitch[^>]*switching=\{phase\.kind === "switching" \? phase\.next : null\}/,
  );
  const shared = withCopy(
    readFileSync(new URL("../src/codexControls.tsx", import.meta.url), "utf8"),
  );
  // 状态按家拆开（spec R39）：开关读 Codex 那一份；开着时被别处改了也画开（#445，codexSwitchOn）
  assert.match(shared, /const on = switching \?\? codexSwitchOn\(state\);/);
  assert.match(shared, /checked=\{on\}/);
  // 面板里只剩一种确认：重启 Codex，用组件库确认框的窄面板形态
  assert.equal(src.match(/<Confirm\b/g)?.length, 1);
  assert.match(
    src,
    /<Confirm\s+inline\s+id=\{confirmId\}\s+title=\{t\("重启\{app\}？", \{ app: codexAppName\(current\) \}\)\}/,
  );
  assert.match(src, /\{restartConsequence\(codexAppName\(current\)\)\}\s*<\/Confirm>/);
  assert.doesNotMatch(src, /confirmPanel|tray__confirm-/);
});

test("托盘没有「卸下后台服务」（路由在 Sophia 进程里，没有要卸的后台服务）：关着时键位空着", () => {
  const router = { running: false, port: 47328, error: "" };
  const row = trayRow(withModels(2, { enabled: false, router }));
  assert.equal(row.showRestart, false);
  assert.equal(row.showLaunch, false);
  assert.ok(!("showUninstall" in row));
});

test("「启动 Codex」：开着、Codex 没在跑、不等重启时出现；关着不出现（与 Codex 页同一规则）", () => {
  assert.equal(trayRow(withModels(2, { enabled: true })).showLaunch, true);
  assert.equal(trayRow(withModels(2, { enabled: false })).showLaunch, false);
  const running = { version: "26.0", running: true, catalogVersion: "1", drift: false };
  assert.equal(trayRow(withModels(2, { enabled: true, codex: running })).showLaunch, false);
  assert.equal(
    trayRow(withModels(2, { enabled: true, needsCodexRestart: true })).showLaunch,
    false,
  );
});

// 2026-09-25 简化（DESIGN「托盘面板」）：不列在用的模型；键位在能力行里、开关左边，不另起一行
// 2026-10-09 产品负责人定稿（#403）：一家一行——图标 + 名字（全称）…… [键位 12 开关]，各行开关对成一列；
// 键上只写短名 `启动` / `重启`，读屏名与提示框用全称；第二行只放灰字。家与家之间 8（同用量段块与块之间）
test("一家一行：`重启` 在开关左边、同一行，读屏名是全称 `重启 Codex`（包含短名）；一家一组；Codex 没有第二行；不列在用的模型", async () => {
  const running = { version: "26.0", running: true, catalogVersion: "1", drift: false };
  const html = modelsPart(
    await renderBody(
      withModels(2, { enabled: true, needsCodexRestart: true, codex: running }),
      null,
    ),
  );
  assert.match(
    html,
    /<div class="tray__agent"><div class="tray__cap">[^]*?tray__cap-title">Codex<\/span><span class="tray__end">[^]*?aria-label="重启 Codex"[^>]*>重启<\/button>[^]*?<span class="codex-switch">[^]*?<\/div><span class="tray__live" role="status"><\/span><\/div><div class="tray__agent"><div class="tray__cap">/,
  );
  assert.doesNotMatch(html.slice(0, html.indexOf("Claude 桌面应用")), /tray__sub/);
  assert.doesNotMatch(html, />重启生效</, "托盘键上不写「重启生效」");
  assert.doesNotMatch(html, />m0|m0、m1/, "模型名不进托盘");
  // Codex 开着、没在跑：`启动`，读屏全称 `启动 Codex`
  const launch = modelsPart(await renderBody(withModels(2, { enabled: true }), null));
  assert.match(launch, /aria-label="启动 Codex"[^>]*>启动<\/button>/);
});

test("托盘的键名只有两种（三语）：启动 / 重启、啟動 / 重啟、Launch / Restart；全称包含短名（Label-in-Name）；模型页的键名不动", () => {
  const { t } = i18n;
  const cases: [string, string, string, string, string][] = [
    ["zh-Hans", "启动", "重启", "启动 Codex", "重启 Codex"],
    ["zh-Hant", "啟動", "重啟", "啟動 Codex", "重啟 Codex"],
    ["en", "Launch", "Restart", "Launch Codex", "Restart Codex"],
  ];
  try {
    for (const [lang, launch, restart, launchName, restartName] of cases) {
      i18n.setLocale(lang as never);
      assert.equal(t("tray.key.launch"), launch, lang);
      assert.equal(t("tray.key.restart"), restart, lang);
      assert.equal(t("models.control.launchKey", { app: "Codex" }), launchName, lang);
      assert.equal(t("tray.key.restartName", { app: "Codex" }), restartName, lang);
      assert.ok(launchName.includes(launch) && restartName.includes(restart), lang);
    }
    i18n.setLocale("zh-Hans");
    assert.equal(t("models.control.restartKey"), "重启生效", "模型页那颗键不改");
  } finally {
    i18n.setLocale("zh-Hans");
  }
});

test("托盘的键忙碌：还是那一颗键（不重挂）、aria-disabled、读屏名换成「正在启动 Codex」（不再挂同一句的描述），过了门槛平贴 + 键里的 14 宽刻度；空闲时提示框的描述转给键", async () => {
  const { CodexKeySlot } = await import("../src/codexControls.tsx");
  const props = {
    state: withModels(2, { enabled: true }),
    busy: false,
    onRestart: () => undefined,
    onLaunch: () => undefined,
    onDoneDismiss: () => undefined,
    place: "tray" as const,
  };
  const idle = render(CodexKeySlot, { ...props, phase: { kind: "idle" } });
  const busy = render(CodexKeySlot, { ...props, busy: true, phase: { kind: "launching" } });
  // 同一棵树：Tooltip 包层 > BusySlot key 包层 > <button>；忙时只换属性
  const shape = (html: string) => html.replace(/ [a-z-]+="[^"]*"/g, "").replace(/>[^<]+</g, "><");
  assert.equal(shape(idle).split("<button")[0], shape(busy).split("<button")[0]);
  assert.match(
    idle,
    /<span class="ss-busyslot-key"><span class="ss-tipwrap is-idle"><button type="button" class="ss-btn ss-btn--compact" aria-label="启动 Codex" aria-describedby="[^"]+">启动<\/button>/,
  );
  assert.match(
    busy,
    /<span class="ss-busyslot-key" aria-busy="true"><span class="ss-tipwrap is-idle"><button type="button" class="ss-btn ss-btn--compact" aria-label="正在启动 Codex" aria-disabled="true">启动<\/button>/,
  );
  assert.doesNotMatch(busy, /disabled=""/, "不用 disabled：留在 Tab 顺序与可访问树里");
  assert.doesNotMatch(
    busy.match(/<button[^>]*>/)?.[0] ?? "",
    /aria-describedby/,
    "读屏名就是那一句，不再挂同一句的描述",
  );
  assert.match(busy, /role="tooltip"[^>]*>正在启动 Codex</);
  const src = readFileSync(new URL("../src/ui/BusySlot.tsx", import.meta.url), "utf8");
  assert.match(src, /export type BusyMode = "replace" \| "dim" \| "float" \| "key";/);
  assert.doesNotMatch(src, /ss-busyslot-key__keep/);
  const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /ss-busyslot-key__keep|visibility: hidden;\s*\}\s*\.ss-busyslot-key/);
  const flat =
    css.match(/\.ss-busyslot-key\.is-busy \.ss-btn:not\(:focus-visible\) \{([^}]*)\}/)?.[1] ?? "";
  assert.ok(flat.includes("outline: var(--border-disabled);"), "平贴禁用的样子，焦点环照旧");
  const tick = css.match(/\.ss-busyslot-key__tick \{([^}]*)\}/)?.[1] ?? "";
  assert.ok(
    tick.includes("position: absolute;") && tick.includes("pointer-events: none;"),
    "刻度画在键里",
  );
  const button = readFileSync(new URL("../src/ui/Button.tsx", import.meta.url), "utf8");
  assert.match(button, /aria-disabled=\{ariaDisabled \|\| undefined\}/);
  assert.match(button, /onClick=\{disabled \|\| ariaDisabled \? undefined : onClick\}/);
  for (const file of ["TrayClaudeRow.tsx", "codexControls.tsx"]) {
    const row = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    assert.match(row, /<BusySlot busy=\{working\} mode="key" label=\{busyLabel\}>/, file);
    assert.match(row, /ariaDisabled=\{working\}/, file);
  }
  // 做完键消失：焦点有灰面板给它的键、没有给开关，程序放的焦点不唤起提示框；结果进一直挂着的读屏区
  const panel = readFileSync(new URL("../src/TrayPanel.tsx", import.meta.url), "utf8");
  assert.match(
    panel,
    /function TrayAgentGroup[^]*MutationObserver[^]*\[data-hint-action\] button:not\(\[disabled\]\)[^]*focusQuietly\(target\)/,
  );
  assert.match(panel, /<span className="tray__live" role="status">\s*\{said\}\s*<\/span>/);
  const modality = readFileSync(new URL("../src/inputModality.ts", import.meta.url), "utf8");
  assert.match(modality, /keyboardModality = \(\): boolean => !quiet && current === "keyboard"/);
});

test("灰面板：原因与主句一字不差时不写原因（`ChatGPT 启动失败 · ChatGPT 启动失败`），读屏区那一句同一处去重", async () => {
  const { NoticePanel } = await import("../src/ui/index.ts");
  const { sayNotice } = await import("../src/trayView.ts");
  const same = render(NoticePanel, {
    scope: "section",
    message: "ChatGPT 启动失败",
    reason: "ChatGPT 启动失败",
  });
  assert.doesNotMatch(same, /ss-noticepanel__reason/);
  const other = render(NoticePanel, {
    scope: "section",
    message: "ChatGPT 启动失败",
    reason: "ChatGPT 未在 20 秒内启动",
  });
  assert.match(other, /ss-noticepanel__reason"> · ChatGPT 未在 20 秒内启动</);
  assert.equal(sayNotice("ChatGPT 启动失败", "ChatGPT 启动失败"), "ChatGPT 启动失败");
  assert.equal(
    sayNotice("ChatGPT 启动失败", "ChatGPT 未在 20 秒内启动"),
    "ChatGPT 启动失败 · ChatGPT 未在 20 秒内启动",
  );
});

test("一行：行首 16px 标志 + 模型页里的名字（全称、不截断、不折行）…… 开关贴右；第二行只放灰字；开关的读屏名仍带节名", async () => {
  const html = await renderBody(withModels(2), null);
  assert.match(
    html,
    /<div class="tray__cap"><span class="ss-mark__glyph" style="width:16px;height:16px"><svg[^>]*aria-hidden="true"[^]*?<\/svg><\/span><span class="tray__cap-title">Codex<\/span><span class="tray__end">/,
  );
  assert.match(html, /<span class="tray__cap-title">Claude 桌面应用<\/span>/);
  assert.match(html, /aria-label="启用 Codex 的第三方模型"/);
  const css = readFileSync(new URL("../src/TrayPanel.css", import.meta.url), "utf8");
  const cap = css.match(/\.tray__cap \{([^}]*)\}/)?.[1] ?? "";
  assert.ok(cap.includes("height: 24px;"), "原生菜单的行高 24（#618）");
  assert.doesNotMatch(cap, /flex-wrap/, "不折行");
  const title = css.match(/\.tray__cap-title \{([^}]*)\}/)?.[1] ?? "";
  assert.ok(title.includes("white-space: nowrap;"));
  assert.doesNotMatch(title, /ellipsis|overflow/, "agent 名不截断");
  const end = css.match(/\.tray__end \{([^}]*)\}/)?.[1] ?? "";
  assert.ok(end.includes("margin-left: auto;"), "开关贴右沿，各行对成一列");
  assert.ok(end.includes("gap: var(--space-sm);"), "键与开关间 12");
  // 第二行灰字：左沿与名字对齐（16 + 图标 16 + 8），不另设高；紧贴第一行（上提 3、下补 3，行高 14 的 11 号字，#618）
  const sub = css.match(/\.tray__sub \{([^}]*)\}/)?.[1] ?? "";
  assert.match(sub, /calc\(var\(--space-md\) \* 2 \+ var\(--space-xs\)\)/);
  assert.doesNotMatch(sub, /min-height|nowrap|display: flex/);
  assert.match(sub, /margin: -3px 0 0;[^]*padding: 0 var\(--space-md\) 3px /);
  const gap = css.match(/\.tray__agent \+ \.tray__agent \{([^}]*)\}/)?.[1] ?? "";
  assert.ok(gap.includes("margin-top: var(--space-xs);"), "家与家之间 8，同用量段块与块之间");
});

test("托盘面板只用组件库：菜单两项是 Menu（面板形态），确认是 Confirm 窄面板，失败是 NoticePanel section；不再覆盖内部类", async () => {
  const { default: TrayPanel } = await import("../src/TrayPanel.tsx");
  const html = render(TrayPanel, {});
  assert.match(
    html,
    /class="ss-menulist ss-menulist--panel" role="menu" aria-label="Sophia"[^]*role="menuitem"[^]*>打开 Sophia<[^]*role="menuitem"[^]*>退出</,
  );
  assert.doesNotMatch(html, /⌘Q/);
  for (const file of ["TrayPanel.tsx", "TrayPanel.css", "TrayModelsRow.tsx"]) {
    const src = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /\bss-[a-z]/, file);
    assert.doesNotMatch(src, /<svg/, file);
  }
  const row = withCopy(readFileSync(new URL("../src/TrayModelsRow.tsx", import.meta.url), "utf8"));
  assert.match(row, /<NoticePanel\s+scope="section"/);
});

// AC16：面板窗口在应用启动时就建好、藏着（tray.rs），它加载不等于「打开托盘」。
// 加载时只读现有的用量视图，不让后端补取；真正弹出（拿到焦点）才算打开（2026-09-29 真机发现启动即取数）
test("AC16 面板加载时不触发取数，弹出时才触发", () => {
  const src = withCopy(readFileSync(new URL("../src/TrayPanel.tsx", import.meta.url), "utf8"));
  const mount = src.slice(src.indexOf("mounted.current = true;"), src.indexOf("onFocusChanged"));
  assert.match(mount, /readUsage\(false\)/);
  assert.doesNotMatch(mount, /readUsage\(true\)/);
  const focus = src.slice(
    src.indexOf("onFocusChanged"),
    src.indexOf("return () => {", src.indexOf("onFocusChanged")),
  );
  assert.match(focus, /if \(!focused\) \{[^]*?return;\s*\}[^]*readUsage\(true\)/);
  // 面板收起时「已登录为 邮箱」看过了（#608 画板 B1）
  assert.match(focus, /if \(!focused\) \{[^]*api\.usageConnectSeen\(\)[^]*return;/);
});

// ===== `第三方模型` 段里 Claude 桌面应用那一行（spec 2026-09-29 R44、AC45；DESIGN「托盘面板」「Claude 的页：桌面应用」） =====

const claudeDesktop = (
  overrides: Partial<NonNullable<AgentGatewayView["claude"]>["desktop"]> = {},
) => ({ ...CLAUDE_OFF.claude!.desktop, version: "1.2.0", ...overrides });

/// Claude 那一份：默认装着、没在跑、关着、选了 1 个模型
const claudeView = (
  overrides: Partial<AgentGatewayView> = {},
  desktop: Parameters<typeof claudeDesktop>[0] = {},
): AgentGatewayView => ({
  ...CLAUDE_OFF,
  installed: true,
  models: picked("Kimi/kimi"),
  ...overrides,
  claude: { ...CLAUDE_OFF.claude!, desktop: claudeDesktop(desktop) },
});

const withClaude = (view: AgentGatewayView) => withModels(2, { claude: view });
const claudeRowOf = (view: AgentGatewayView) => trayClaudeRow(claudeGateway(withClaude(view))!);

test("R44 Claude 行：关着、装好、选了模型——开关关着可拨，没有键位、没有代价那句", () => {
  const row = claudeRowOf(claudeView());
  assert.deepEqual(row, { toggle: { on: false, disabledReason: null }, key: null, cost: false });
});

test("R44 Claude 行：开着时下一行说代价；在运行且待生效出重启键，没在运行出启动键（同 Claude 的页）", () => {
  const running = claudeRowOf(
    claudeView({ enabled: true }, { running: true, pending: true, needsRestart: true }),
  );
  assert.equal(running.toggle.on, true);
  assert.equal(running.key, "restart");
  assert.equal(running.cost, true);
  assert.equal(claudeAccountCost(), "账号里的对话暂时看不到");
  assert.equal(claudeRowOf(claudeView({ enabled: true })).key, "launch");
  assert.equal(claudeRowOf(claudeView({ enabled: true }, { running: true })).key, null);
  // 关着但在运行、还没切回（切回记为待生效）：同样是 `重启生效`
  assert.equal(
    claudeRowOf(claudeView({}, { running: true, pending: true, needsRestart: true })).key,
    "restart",
  );
});

test("R41 R44 Claude 开关按不动时说「怎么办」（与列表行同一句）；开着时永远能关", () => {
  const reason = (view: AgentGatewayView) => claudeRowOf(view).toggle.disabledReason;
  assert.equal(reason(claudeView({ installed: false })), "安装 Claude 桌面应用后再来打开");
  assert.equal(
    reason(claudeView({}, { managed: true })),
    "这台电脑上的 Claude 由组织统一配置，不能在这里切换",
  );
  assert.equal(reason(claudeView({}, { tooOld: true })), "先把 Claude 更新到最新版");
  assert.equal(
    reason(claudeView({}, { foreign: { id: "x" } })),
    // P5c：托盘里「进去」指代不清，改说去哪里接管（列表行上仍是 `进去接管后才能打开`）；
    // 2026-09-30 侧栏仍叫「模型」，托盘说的那一页也叫模型页
    "在模型页里接管后才能打开",
  );
  assert.equal(reason(claudeView({ models: NO_MODELS })), enableNeedsModels());
  assert.equal(reason(claudeView({ enabled: true, installed: false, models: NO_MODELS })), null);
});

test("R44 Claude 行的几句话：开关提示框两段、重启确认正文按方向、`启动 Claude` 的提示框（DESIGN 原话）", () => {
  assert.deepEqual(claudeSwitchTip(false), {
    main: "打开后，Claude 桌面应用将使用所选模型，Claude 账号中的对话暂不显示，关闭后重新显示。重启 Claude 后生效。需保持 Sophia 运行。",
    detail: "切过去后没有语音、手机端和 claude.ai 的连接器 · 联网搜索要看模型提供商",
  });
  assert.deepEqual(claudeSwitchTip(true), {
    main: "关闭后，Claude 桌面应用将恢复使用你的 Claude 账号。重启 Claude 后生效。",
    detail: null,
  });
  assert.equal(
    claudeRestartConsequence(true),
    "Claude 桌面应用会退出再打开，之后改用这里选的模型、不登录 Claude 账号；账号里的对话暂时看不到，切回即恢复。切换期间的对话只存在这台电脑上",
  );
  assert.equal(
    claudeRestartConsequence(false),
    "Claude 桌面应用会退出再打开，回到 Claude 账号；切换期间的对话留在这台电脑上，下次切过来还在",
  );
  assert.equal(claudeLaunchTip(), "启动 Claude 桌面应用，它会用上现在的模型设置");
  assert.doesNotMatch(claudeRestartConsequence(true), /确定|是否/);
});

const renderTray = (s: GatewayState, usage: UsageView | null = usageView()) => renderBody(s, usage);
/// `第三方模型` 段里 Claude 桌面应用那一行（连同它下面的代价、确认、灰面板，到段尾）
const claudeRow = (html: string) => {
  const part = modelsPart(html);
  const at = part.indexOf(">Claude 桌面应用</span>");
  return at < 0 ? "" : part.slice(part.lastIndexOf('<div class="tray__cap">', at));
};

// 2026-09-30 产品负责人：模型页里第二家按产品名叫（这一行只改桌面应用），用量里的那一块装的是 Claude 账号的额度，仍叫 `Claude`；
// 注册表里的 name 不动，模型页（与 2026-10-08 #313 R38 起托盘的 `第三方模型` 段）的名字由 `modelsName` 单给。
// 产品名照界面语言（画板 #259：`Claude 桌面应用`，评审 #18）
test("模型页里第二家叫 `Claude 桌面应用`（列表行、托盘 `第三方模型` 段那一行），托盘 `用量` 段的块头仍是 `Claude`", async () => {
  const { ModelsPage } = await import("../src/shell/ModelsPage.tsx");
  const { modelsNameOf } = await import("../src/shell/agentRegistry.ts");
  const claude = AGENTS.find((a) => a.id === "claude-code")!;
  const codex = AGENTS.find((a) => a.id === "codex")!;
  assert.equal(claude.name, "Claude");
  assert.equal(modelsNameOf(claude), "Claude 桌面应用");
  assert.equal(modelsNameOf(codex), "Codex");
  const gateway = withClaude(claudeView());
  const list = render(ModelsPage, {
    entries: AGENTS,
    state: { gateway, modelsSupported: true, usage: null },
    onError: () => undefined,
    onGatewayState: () => undefined,
  });
  assert.match(list, /class="models-row__name">Codex</);
  assert.match(list, /class="models-row__name">Claude 桌面应用</);
  assert.doesNotMatch(list, /models-row__name">Claude</);
  assert.match(list, /aria-label="Claude 桌面应用 · 第三方模型"/);
  const tray = await renderTray(gateway);
  assert.match(usageBlock(tray, "Claude"), /class="tray__name">Claude</);
  assert.doesNotMatch(tray, /tray__name">Claude 桌面应用/);
  assert.match(modelsPart(tray), /tray__cap-title">Claude 桌面应用</);
});

test("AC45 托盘：Claude 桌面应用那一行——名字 …… [重启 12 开关]，开着时第二行 `账号里的对话暂时看不到`", async () => {
  const html = claudeRow(
    await renderTray(
      withClaude(
        claudeView({ enabled: true }, { running: true, pending: true, needsRestart: true }),
      ),
    ),
  );
  assert.match(
    html,
    /^<div class="tray__cap">[^]*?<span class="tray__cap-title">Claude 桌面应用<\/span><span class="tray__end">[^]*?aria-label="重启 Claude"[^>]*>重启<\/button>[^]*?role="switch"[^]*?<\/div><p class="tray__sub">账号里的对话暂时看不到<\/p>/,
  );
  assert.match(html, /aria-label="启用 Claude 的第三方模型"/);
  assert.doesNotMatch(html, />kimi</, "模型名不进托盘");
  // Codex 开着也不写这一句：代价只属于 Claude（切过去不登录 Claude 账号）
  const both = await renderTray(
    withModels(2, { enabled: true, claude: claudeView({ enabled: true }) }),
  );
  assert.equal(both.split('class="tray__sub"').length - 1, 1, "只有 Claude 那一家有");
});

test("AC45 托盘：Claude 开着、桌面应用没在跑——同一行 `启动`（读屏 `启动 Claude`）+ 第二行那句；关着——没有键、没有第二行", async () => {
  const on = claudeRow(await renderTray(withClaude(claudeView({ enabled: true }))));
  assert.match(
    on,
    /<span class="tray__end">[^]*?aria-label="启动 Claude"[^>]*>启动<\/button>[^]*?role="switch"[^]*?<\/div><p class="tray__sub">账号里的对话暂时看不到<\/p>/,
  );
  assert.doesNotMatch(on, />重启</);
  const off = claudeRow(await renderTray(withClaude(claudeView())));
  // 提示框（悬停才出）里说代价是另一回事：这里只看画出来的键与灰字
  assert.doesNotMatch(off, />重启<|>启动<|tray__sub/);
  assert.match(off, /tray__cap-title">Claude 桌面应用<[^]*role="switch"[^]*aria-checked="false"/);
});

test("AC42 不出空行：本机支持、桌面应用没装——没装的不出 Claude 那一行（#259）；Claude 用量没登录时 `用量` 段也没有它", async () => {
  const codexOnly = usageView({ signedIn: ["agent:codex"], items: usageView().items.slice(1) });
  for (const view of [claudeView({ installed: false, models: NO_MODELS }), CLAUDE_OFF]) {
    const html = await renderTray(withClaude(view), codexOnly);
    assert.doesNotMatch(html, /Claude/);
    assert.equal(html.split('<div class="tray__cap">').length - 1, 1, "只有 Codex 那一行");
    assert.equal(html.split('<section class="tray__block"').length - 1, 1, "只有 Codex 那一块");
  }
});

test("R44 托盘的 Claude 行：拨了就写（gatewayEnable / gatewayRestore 带 claude）、不确认；`重启` 在面板里当场展开 `重启 Claude？`；`启动` 不确认；失败灰面板 + `再试一次`", () => {
  const src = readFileSync(new URL("../src/TrayClaudeRow.tsx", import.meta.url), "utf8");
  assert.match(src, /api\.gatewayEnable\("claude"\)/);
  assert.match(src, /api\.gatewayRestore\("claude"\)/);
  assert.match(src, /api\.gatewayRestartClaude\(\)/);
  assert.match(src, /api\.gatewayLaunchClaude\(\)/);
  // 只有一种确认：重启，窄面板形态，正文按方向
  assert.equal(src.match(/<Confirm\b/g)?.length, 1);
  assert.match(
    src,
    /<Confirm\s+inline\s+id=\{confirmId\}\s+title=\{t\("models\.restart\.confirmTitle", \{ app: "Claude" \}\)\}/,
  );
  assert.match(src, /\{claudeRestartConsequence\(view\.enabled\)\}\s*<\/Confirm>/);
  // 乐观翻转：写的时候滑块已经在拨过去的那一侧
  assert.match(src, /const on = phase\.kind === "switching" \? phase\.next : view\.enabled;/);
  assert.match(src, /<NoticePanel\s+scope="section"/);
  assert.match(src, /label: t\("models\.notice\.retry"\)/);
  // Esc 先收回那一问（捕获阶段）；面板每次弹出上次没答的确认作废
  assert.match(src, /addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(src, /\[tray\.openedAt\]/);
  // 注册表经 TrayModelsRow 取这一行
  const row = readFileSync(new URL("../src/TrayModelsRow.tsx", import.meta.url), "utf8");
  assert.match(row, /export \{ TrayClaudeModels \} from "\.\/TrayClaudeRow\.tsx";/);
  assert.equal(AGENTS[1].sections[0].trayRow?.name, "TrayClaudeModels");
  assert.doesNotMatch(src, /\bss-[a-z]/);
  assert.doesNotMatch(src, /<svg/);
});

test("托盘两家的那一行同一骨架：行首标志 + 名字（不截断）…… [键位 12 开关]", () => {
  for (const file of ["TrayModelsRow.tsx", "TrayClaudeRow.tsx"]) {
    const src = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    assert.match(
      src,
      /<div className="tray__cap">\s*\{\/\*[^]*?\*\/\}\s*<AgentIcon id=\{agent\} name=\{name\} size=\{16\} \/>\s*<span className="tray__cap-title">\{name\}<\/span>\s*<span className="tray__end">/,
      file,
    );
    assert.doesNotMatch(src, /TruncTip|tray__sub-key|codexKeyShown/, file);
  }
});

// ===== 登录 Claude Code（#608；前身是票 #208 的「连接 Claude 用量」） =====

const connectHandlers = {
  start: () => undefined,
  starting: false,
  cancel: () => undefined,
  reopen: () => undefined,
};

const NOT_SIGNED_IN = "Claude Code 没有登录，登录后可以看到实时用量和重置时间";
const WHICH = "会用浏览器里当前登录的 claude.ai 账号，登录这台电脑上的 Claude Code";
const TRAY_WHICH = "会用浏览器里当前登录的 claude.ai 账号";

/// 命令行没登录的 Claude：没有读数，原因 + 登录键 + 下一行说会用哪个账号（画板 A1）
const signedOutClaude = (patch: Partial<UsageItemView>): UsageItemView => ({
  ...itemHead("claude-code"),
  updatedText: null,
  windows: [],
  note: NOT_SIGNED_IN,
  hint: WHICH,
  // 托盘那一句短说明由后端给（#687 起）；不给说明时两句一起没有
  briefHint: patch.hint === null ? null : TRAY_WHICH,
  // 后端只在给键、取首轮用量时给托盘的短句（#618）
  brief: [undefined, "offer", "finishing"].includes(patch.connect?.kind)
    ? "Claude Code 没有登录"
    : null,
  retry: false,
  connect: { kind: "offer" },
  ...patch,
});

test("#608 Claude 没登录（不在 signedIn）、选进了菜单栏——照样成块；托盘里句子与键同一行、键面短名「登录」读屏全称、下一行短说明（#618）；本机不支持第三方模型也一样", async () => {
  const [, codex] = usageView().items;
  const view = usageView({ signedIn: ["agent:codex"], items: [signedOutClaude({}), codex] });
  const html = await renderBody(state({ supported: false }), view);
  assert.doesNotMatch(html, /第三方模型/);
  assert.match(
    usageBlock(html, "Claude"),
    new RegExp(
      `<p class="usage-note usage-note--retry"><span class="usage-note__text">Claude Code 没有登录</span><span class="ss-busyhost" data-busyslot=""><span class="ss-busyslot-dim">[^]*<button type="button" class="ss-btn ss-btn--compact" aria-label="登录 Claude Code"[^>]*>登录</button>[^]*</p><p class="usage-note usage-note--hint">会用浏览器里当前登录的 claude.ai 账号</p>`,
    ),
  );
});

test("#608 用量页的卡（不是 stacked）：句子与键同一行，说明在下一行", async () => {
  const { UsageWindows } = await import("../src/usage/UsageWindows.tsx");
  const html = render(UsageWindows, { usage: signedOutClaude({}), connect: connectHandlers });
  assert.match(
    html,
    new RegExp(
      `<p class="usage-note usage-note--retry"><span class="usage-note__text">${NOT_SIGNED_IN}</span>[^]*>登录 Claude Code</button>[^]*</p><p class="usage-note">${WHICH}</p>`,
    ),
  );
  assert.doesNotMatch(html, /usage-note--key/);
});

test("登录那一处：给键 / 等授权（刻度 + 取消，拿到地址才有「再打开 ↗」，不带说明）/ 取首轮用量（键原位锁住）", async () => {
  const { UsageWindows } = await import("../src/usage/UsageWindows.tsx");
  const offer = render(UsageWindows, {
    usage: signedOutClaude({}),
    stacked: true,
    connect: connectHandlers,
  });
  assert.match(offer, /aria-label="登录 Claude Code"[^>]*>登录</);
  assert.match(offer, /role="tooltip"[^>]*>登录 Claude Code</, "提示框写全称");
  assert.doesNotMatch(offer, /再试一次/);

  const waiting = (reopen: boolean) =>
    render(UsageWindows, {
      usage: signedOutClaude({
        note: "在浏览器里登录并点授权",
        hint: null,
        connect: { kind: "waiting", reopen },
      }),
      stacked: true,
      connect: connectHandlers,
    });
  assert.match(
    waiting(true),
    /<p class="usage-note usage-note--retry"><span class="usage-note__text usage-note__wait"><span aria-hidden="true">[^]*<span role="status">在浏览器里登录并点授权<\/span><\/span>[^]*>取消<\/button>[^]*<p class="usage-note">没看到授权页 ·[^]*>再打开</,
  );
  assert.doesNotMatch(waiting(false), /没看到授权页/, "拿不到授权页地址就不给这一句");
  // 读屏只读一遍：刻度连同它的读屏文本藏起来，只读紧挨着的那句可见文字
  assert.match(waiting(false), /<span aria-hidden="true"><svg class="ss-spinner/);

  // 登录成功、在取首轮用量：句子与说明留着、键原位锁住，没有「取消」
  const finishing = render(UsageWindows, {
    usage: signedOutClaude({ connect: { kind: "finishing" } }),
    stacked: true,
    connect: connectHandlers,
  });
  assert.match(
    finishing,
    /usage-note--retry"><span class="usage-note__text">[^]*<span class="ss-locked" data-busyslot="" aria-busy="true">[^]*>登录<[^]*会用浏览器里/,
  );
  assert.doesNotMatch(finishing, />取消</);
});

test("登录失败：原文挂在句首「!」上、版本太旧时句后「安装方法 ↗」、总有「再试一次」；不另起一行 VPN 的句子", async () => {
  const { UsageWindows } = await import("../src/usage/UsageWindows.tsx");
  const network = render(UsageWindows, {
    usage: signedOutClaude({
      note: "登录失败 · 无法访问 Claude 的服务器 · 检查网络或 VPN 后再试",
      hint: null,
      connect: {
        kind: "failed",
        detail: "Login failed: connect ECONNREFUSED",
        manualInstall: null,
      },
    }),
    connect: connectHandlers,
  });
  assert.match(
    network,
    /usage-note__mark[^]*ss-markbtn[^]*登录失败 · 无法访问 Claude 的服务器 · 检查网络或 VPN 后再试<\/span>[^]*>再试一次<\/button>/,
  );
  assert.equal(network.split('<p class="usage-note').length - 1, 1, "只有原因这一行");
  assert.doesNotMatch(network, /安装方法/);
  const outdated = render(UsageWindows, {
    usage: signedOutClaude({
      note: "登录失败 · Claude Code 版本太旧，更新后再试",
      hint: null,
      connect: {
        kind: "failed",
        detail: null,
        manualInstall: "https://code.claude.com/docs/en/setup",
      },
    }),
    stacked: true,
    connect: connectHandlers,
  });
  assert.match(
    outdated,
    /usage-note--retry"><span class="usage-note__text">[^]*版本太旧[^]*>安装方法<[^]*<\/span>[^]*>再试一次</,
  );
  assert.doesNotMatch(outdated, /usage-note--key/, "托盘里键与句子同一行（#618）");
  assert.doesNotMatch(outdated, /ss-markbtn/);
  // 不在托盘或用量页里（没给动作）：只写句子
  const bare = render(UsageWindows, { usage: signedOutClaude({}), stacked: true });
  assert.match(bare, new RegExp(`<p class="usage-note">${NOT_SIGNED_IN}</p>`));
  assert.doesNotMatch(bare, /<button/);
});

test("#608 没找到 Claude Code（以前登录过）：原因句后「安装方法 ↗」+「再试一次」；刚登上时一句「已登录为」", async () => {
  const { UsageWindows } = await import("../src/usage/UsageWindows.tsx");
  const missing = render(UsageWindows, {
    usage: signedOutClaude({
      note: "没找到 Claude Code",
      hint: null,
      connect: null,
      retry: true,
      installUrl: "https://code.claude.com/docs/en/setup",
    }),
    stacked: true,
    onRetry: () => undefined,
    connect: connectHandlers,
  });
  assert.match(
    missing,
    /没找到 Claude Code ·[^]*>安装方法<svg[^]*<\/span><\/span><span class="ss-busyhost"[^]*>再试一次</,
  );
  const signedIn = render(UsageWindows, {
    usage: signedOutClaude({ note: "已登录为 zheng@example.com", hint: null, connect: null }),
    stacked: true,
    connect: connectHandlers,
  });
  assert.match(signedIn, /<p class="usage-note">已登录为 zheng@example\.com<\/p>/);
  assert.doesNotMatch(signedIn, /<button/);
});

test("#687 给键时说上次登录的账号：用量页与托盘各用后端给的那一句；登上后换了账号，那一句加重", async () => {
  const { UsageWindows } = await import("../src/usage/UsageWindows.tsx");
  const withLast = signedOutClaude({
    hint: `${WHICH}。上次登录的是 old@example.com`,
    briefHint: `${TRAY_WHICH}。上次登录的是 old@example.com`,
  });
  const page = render(UsageWindows, { usage: withLast, connect: connectHandlers });
  assert.match(page, /<p class="usage-note">[^<]*Claude Code。上次登录的是 old@example\.com<\/p>/);
  const tray = render(UsageWindows, { usage: withLast, stacked: true, connect: connectHandlers });
  assert.match(
    tray,
    /<p class="usage-note usage-note--hint">会用浏览器里当前登录的 claude\.ai 账号。上次登录的是 old@example\.com<\/p>/,
  );
  for (const stacked of [false, true]) {
    const switched = render(UsageWindows, {
      usage: signedOutClaude({
        note: "这次登录的是 new@example.com，和上次的 old@example.com 不同",
        hint: null,
        connect: null,
        switched: true,
      }),
      stacked,
      connect: connectHandlers,
    });
    assert.match(
      switched,
      /<p class="usage-note usage-note--switched">这次登录的是 new@example\.com，和上次的 old@example\.com 不同<\/p>/,
    );
    assert.doesNotMatch(switched, /<button/);
  }
});
// ===== #472 Q3：`第三方模型` 段的两种异常 =====

test("#472 状态读不到：`第三方模型` 段照样在，段名下一句「无法读取状态」+ `查看`（读屏 `在 Sophia 中查看`，到模型页，不与菜单项重名）；不再一读不到就把主窗口叫出来", async () => {
  const { TrayBody } = await import("../src/TrayPanel.tsx");
  const unreadable = {
    kind: "other" as const,
    path: "",
    line: null,
    reason: "",
    detail: "EACCES",
  };
  const s = trayAgentState(null, null, unreadable);
  assert.equal(trayModelsNotice(s), "unreadable");
  const html = render(TrayBody, { state: s, host: trayHost });
  const part = modelsPart(html);
  assert.match(
    part,
    /<div class="tray__line"><span class="tray__note">无法读取状态<\/span><span class="tray__end">[^]*aria-label="在 Sophia 中查看"[^>]*>查看<\/button>[^]*<span class="tray__switch-gap" aria-hidden="true"><\/span><\/span><\/div>/,
  );
  assert.doesNotMatch(part, /aria-label="启用/, "没有状态就没有开关");
  // 只是还没读回来（没出错）：整段不出
  assert.equal(trayModelsNotice(trayAgentState(null, null)), null);
  assert.equal(render(TrayBody, { state: trayAgentState(null, null), host: trayHost }), "");
  // 读回来了：那一句随之撤掉
  assert.equal(trayModelsNotice(trayAgentState(state(), null, unreadable)), null);
  const panel = readFileSync(new URL("../src/TrayPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /trayOpenMain\("models", null\)/);
  assert.doesNotMatch(
    panel.slice(panel.indexOf("const refresh = useCallback"), panel.indexOf("/// 读用量视图")),
    /failOver/,
    "读不到状态不再把主窗口叫到前面",
  );
});

test("#472 路由没在跑（有一家开着）：段名下一句「无法连接第三方模型」+ 键位上的 `重启`（开关那一格空着；读屏与提示框全称 `重启第三方模型的连接`），在各家之上；都关着不出", async () => {
  const down = withModels(2, {
    enabled: true,
    router: { running: false, port: 47328, error: "" },
  });
  assert.equal(trayModelsNotice(trayAgentState(down)), "router");
  const part = modelsPart(await renderBody(down, null));
  assert.match(
    part,
    /<div class="tray__line"><span class="tray__note">无法连接第三方模型<\/span><span class="tray__end">[^]*aria-label="重启第三方模型的连接"[^>]*>重启<\/button>[^]*<span class="tray__switch-gap" aria-hidden="true"><\/span><\/span><\/div>/,
  );
  assert.ok(part.indexOf("无法连接第三方模型") < part.indexOf("Codex"), "在各家那几行之上");
  const up = withModels(2, {
    enabled: true,
    router: { running: true, port: 47328, error: "" },
  });
  assert.equal(trayModelsNotice(trayAgentState(up)), null);
  assert.equal(trayModelsNotice(trayAgentState(state())), null, "都关着：路由不跑是常态");
  // 全称包含短名（Label-in-Name），三语
  try {
    for (const lang of ["zh-Hans", "zh-Hant", "en"] as const) {
      i18n.setLocale(lang);
      assert.ok(i18n.t("tray.router.restartName").includes(i18n.t("tray.key.restart")), lang);
      assert.ok(i18n.t("tray.models.viewName").includes(i18n.t("tray.models.view")), lang);
    }
  } finally {
    i18n.setLocale("zh-Hans");
  }
});

// #472 审查：英文放不下时那一行跟着长高（不定高 26），键在键位上、开关那一格空着
test("#472 段名下那一行不定高：最矮 24（#618 原生菜单的行高）、灰字可折行；开关那一格宽 34（标准开关）", () => {
  const css = readFileSync(new URL("../src/TrayPanel.css", import.meta.url), "utf8");
  const line = css.match(/\.tray__line \{([^}]*)\}/)?.[1] ?? "";
  assert.match(line, /min-height: 24px;/);
  assert.doesNotMatch(line, /(^|[^-])height:/);
  assert.match(css, /\.tray__note \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;/);
  assert.doesNotMatch(css.match(/\.tray__note \{([^}]*)\}/)?.[1] ?? "", /nowrap/);
  assert.match(css, /\.tray__switch-gap \{[^}]*width: 34px;/);
  const ui = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  assert.match(ui, /\.ss-switch \{\s*--groove-w: 34px;/, "空格与标准开关同宽");
});
