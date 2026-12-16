import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { render } from "./ui-render.ts";
import type { AgentEntry, AgentListRowProps, AgentState } from "../src/shell/agentRegistry.ts";
import type { AgentModels, GatewayState } from "../src/types.ts";
import { NO_MODELS, gatewayFixture, picked, type CodexFixture } from "./gateway-fixture.ts";

// 模型页一层（#259，画板 9UGdeLt4rvg2dm8SpStvHo 第 1、1′、2 屏；DESIGN「### 模型」）：一个 agent 一行、没有二级页，
// 行尾 `已选 N 个模型 ▾` 打开选模型浮层

const { ModelsPage } = await import("../src/shell/ModelsPage.tsx");
const { PickModels } = await import("../src/PickModels.tsx");
const { CodexListControls } = await import("../src/codexControls.tsx");
const PICK = await import("../src/pickView.ts");

const noop = () => undefined;

const gateway = (overrides: Partial<CodexFixture> = {}): GatewayState =>
  gatewayFixture({
    supported: true,
    models: picked("官方/gpt-6", "Kimi/kimi-k2.6", "DeepSeek/v4"),
    enabled: false,
    needsCodexRestart: false,
    router: { running: false, port: 47328, error: "" },
    codex: { version: "26.0", running: true, catalogVersion: "1", drift: false },
    conflict: "",
    takeover: null,
    ...overrides,
  });

const stateOf = (g: GatewayState | null): AgentState => ({
  gateway: g,
  modelsSupported: true,
  usage: null,
});

/// 右端控件列的替身：画出它拿到的 agent 与行尾的选模型键，断言控件列落在哪、选模型键夹在中间
const Stub = ({ agent, pick }: AgentListRowProps) =>
  createElement("i", null, `键-${agent}`, pick, `开关-${agent}`);
const Todo = ({ agent }: AgentListRowProps) => createElement("b", null, `待办-${agent}`);

const entry = (
  id: string,
  name: string,
  gatewayAgent: "codex" | "claude",
  status: string,
  note: string | null = null,
): AgentEntry => ({
  id,
  name,
  gateway: gatewayAgent,
  available: () => true,
  indicator: () => false,
  sections: [
    { id: "usage", title: "用量", trayRow: () => createElement("p", null, "托盘行") },
    {
      id: "third-party-models",
      title: "第三方模型",
      listRow: { status: () => status, note: () => note, Controls: Stub, Todos: Todo },
    },
  ],
});

const page = (entries: AgentEntry[], g: GatewayState | null = gateway()) =>
  render(ModelsPage, { entries, state: stateOf(g), onError: noop, onGatewayState: noop });

/// 列表里每一行的 HTML，按出现顺序
const rows = (html: string) => html.split(/(?=<div class="models-row[" ])/).slice(1);

test("一层：页面头 `模型` + `模型提供商`；一个 agent 一行——图标 + 名字，第二行按提供商计数后接灰字；右端 [条件键 · 已选 N 个模型 ▾ · 开关]；行下待办条；没有推入页", () => {
  const html = page([
    entry("codex", "Codex", "codex", "官方 1 · Kimi 1 · DeepSeek 1"),
    entry(
      "claude-code",
      "Claude Desktop",
      "claude",
      "没接第三方模型",
      "切换期间不登录 Claude 账号",
    ),
  ]);
  assert.match(html, /page-head__title[^>]*>模型</);
  assert.match(html, />模型提供商</);
  assert.doesNotMatch(html, /aria-label="返回"|models-row__open/);
  const [codex, claude] = rows(html);
  assert.equal(rows(html).length, 2);
  assert.match(codex, /class="models-row__name">Codex</);
  assert.match(
    codex,
    /models-row__sub"><span class="models-row__counts">官方 1 · Kimi 1 · DeepSeek 1</,
  );
  assert.match(
    codex,
    /models-row__end"><i>键-codex<span class="models-row__pick">[^]*aria-haspopup="dialog"[^]*>已选 3 个模型[^]*<\/span>开关-codex<\/i>/,
  );
  assert.match(codex, /models-row__todos"><b>待办-codex<\/b>/);
  // Claude 那一份没选：按钮写 `选模型`；灰字接在第二行后面
  assert.match(claude, />选模型</);
  assert.match(
    claude,
    /models-row__sub"><span class="models-row__counts">没接第三方模型<\/span><span class="models-row__note">切换期间不登录 Claude 账号<\/span>/,
  );
  // 图标在名字前
  assert.ok(codex.indexOf("<svg") < codex.indexOf("models-row__name"));
  assert.doesNotMatch(html, /drawerhandle|›|托盘行/);
});

test("没装、或本机没有能接第三方模型的 agent：一行都没有时说一句（安装 Codex 或 Claude 桌面应用后再来）", () => {
  const html = page([]);
  assert.match(html, /这台电脑上还没有能接第三方模型的 agent/);
  assert.equal(rows(html).length, 0);
});

test("行的样式：不推入任何页，整行不悬停；行间 row-line、表头位置一条 hairline；没有推入页的接线", () => {
  const css = readFileSync(new URL("../src/shell/ModelsPage.css", import.meta.url), "utf8");
  assert.match(css, /\.models-list \{[^}]*border-top: var\(--border-structure\)/);
  assert.match(css, /\.models-row \{[^}]*border-bottom: var\(--border-row\)/);
  assert.doesNotMatch(css, /models-row__main:hover|cursor:\s*pointer|models-agent/);
  const tsx = readFileSync(new URL("../src/shell/ModelsPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(tsx, /usePushedPage\(|AgentPage|PushedAgent|navigate\(|goDestination/);
  // 勾选先画成做成之后的样子，再写；没成重读、行下说原因
  assert.match(tsx, /pickOptimistic\(/);
  assert.match(tsx, /api\.gatewayPick\(agent, ref, on\)/);
});

// ===== 选模型浮层（spec 2026-10-08-models-rework R7、R8，画板 My1eocPRf1hwfMaMdGy6Ju 第 46 版） =====

const trigger = { closest: () => null } as unknown as HTMLElement;
const pickedOf = (provider: string, model: string, providerName: string, fixed = false) => ({
  ref: { provider, model },
  displayName: model,
  providerName,
  fixed,
});
const groupOf = (
  provider: string,
  name: string,
  ids: Array<[string, boolean]>,
  blocked: AgentModels["groups"][number]["blocked"] = null,
  unreachable: string | null = null,
) => ({
  provider,
  name,
  preset: null,
  baseUrl: "",
  blocked,
  unreachable,
  unreachableDetail: unreachable ? "connect ECONNREFUSED" : null,
  keyInvalid: false,
  models: ids.map(([id, on]) => ({
    ref: { provider, model: id },
    displayName: id,
    contextWindow: id === "kimi-k2.6" ? 262144 : null,
    picked: on,
  })),
});
const models = (over: Partial<AgentModels> = {}): AgentModels => ({
  picked: [pickedOf("@official", "gpt-6", ""), pickedOf("kimi", "kimi-k2.6", "Kimi")],
  groups: [
    groupOf("@official", "", [
      ["gpt-6", true],
      ["gpt-6-mini", false],
    ]),
    groupOf("kimi", "Kimi", [
      ["kimi-k2.6", true],
      ["kimi-for-coding", false],
    ]),
    groupOf("packy", "PackyCode", [["claude-opus-5", false]], "protocol"),
    groupOf("mm", "MiniMax", [], null, "无法连接这个地址"),
  ],
  providers: 3,
  ...over,
});
const layer = (m: AgentModels, agent: "codex" | "claude" | "workbuddy" = "codex", name = "Codex") =>
  render(PickModels, {
    agent,
    name,
    icon: agent,
    models: m,
    trigger,
    onPick: noop,
    onReorder: noop,
    onRestoreOrder: noop,
    onPickTyped: async () => undefined,
    onLoadProviders: async () => [],
    onProviderAdded: async () => {},
    onRetryFetch: async () => undefined,
    onClose: noop,
  });

test("浮层：两栏的对话框，背后淡遮罩；已选区在最上面横跨两栏——标题 `Codex 的模型` + `已选 2` + ⇅，下面一排模型片（标志 + 名字 + ×）", () => {
  const html = layer(models());
  // 淡遮罩是组件库的 Veil（与每页顶部提示的浮层共用，#579）
  assert.match(html, /class="ss-veil"/);
  assert.match(html, /role="dialog" aria-label="Codex 的模型"/);
  const band = html.slice(
    html.indexOf('class="pick-band"'),
    html.indexOf('class="pick-layer__cols"'),
  );
  assert.match(band, /pick-band__title">Codex 的模型</);
  assert.match(band, /pick-band__count">已选 2</);
  assert.match(band, /aria-label="排序"/);
  // 片：等宽名字，前面一枚提供商标志；× 不进 Tab 顺序（已选区一个 Tab 站）
  assert.match(band, /ss-modelchip ss-modelchip--mono[^]*ss-modelchip__mark[^]*>gpt-6</);
  assert.match(band, /aria-label="移除 kimi-k2.6" tabindex="-1"/);
  assert.match(
    band,
    /role="listitem"[^>]*tabindex="0"[^>]*aria-label="gpt-6，官方，第 1 个，共 2 个"/,
  );
  // 名字以汉字收尾时不再空一格（走查 2026-10-08：「Claude 桌面应用 的模型」）
  assert.match(
    layer(models(), "claude", "Claude 桌面应用"),
    /pick-band__title">Claude 桌面应用的模型</,
  );
  const css = readFileSync(new URL("../src/PickModels.css", import.meta.url), "utf8");
  // 已选区最少两行高、多了往下长，不区内滚
  assert.match(css, /\.pick-band__chips \{[^}]*min-height: 62px;/);
  assert.doesNotMatch(css, /\.pick-band__chips \{[^}]*overflow/);
  assert.match(css, /\.pick-layer__frame \{[^}]*height: min\(480px, calc\(100vh - 48px\)\)/);
  assert.match(css, /\.pick-layer__cols \{[^}]*grid-template-columns: 184px minmax\(0, 1fr\)/);
  assert.match(
    readFileSync(new URL("../src/ui/FloatingLayer.css", import.meta.url), "utf8"),
    /\.ss-veil \{[^}]*opacity: var\(--veil-soft\)/,
  );
});

test("已选区：一个没选说一句；少于 2 个能挪的 ⇅ 隐去（占位保留）；剩 5 个名额起写 `N / 20`", () => {
  const none = layer(models({ picked: [] }));
  assert.match(none, /pick-band__empty">还没选模型，在下面勾选，选上的会排在这里</);
  assert.match(none, /pick-band__sort" data-gone="true"/);
  const many = models({
    picked: Array.from({ length: 16 }, (_, i) => pickedOf("kimi", `m${i}`, "Kimi")),
  });
  assert.match(layer(many), /pick-band__count">已选 16 \/ 20</);
  assert.doesNotMatch(layer(many), /data-gone/);
});

test("左栏：全部、分隔线、官方、各家（这一家列出的模型总数，一律写；拿不到列表的带 `!`；全部不写数），底部常驻 `+ 提供商`", () => {
  const html = layer(models());
  const side = html.slice(html.indexOf('class="pick-side"'), html.indexOf('class="pick-main"'));
  const names = [...side.matchAll(/pick-side__name">([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(names, ["全部", "官方", "Kimi", "PackyCode", "MiniMax"]);
  assert.match(side, /aria-current="true"[^>]*>[^]*?pick-side__name">全部</);
  assert.match(
    side,
    /pick-side__name">全部<\/span><\/button><\/span><span class="pick-side__sep" role="separator"/,
  );
  assert.match(side, /pick-side__name">官方<\/span><span class="pick-side__count">2</);
  assert.match(side, /pick-side__name">Kimi<\/span><span class="pick-side__count">2</);
  assert.match(side, /pick-side__name">PackyCode<\/span><span class="pick-side__count">1</);
  assert.match(side, /pick-side__name">全部<\/span><\/button>/, "全部不写数");
  assert.match(
    side,
    /pick-side__name">MiniMax<\/span><span class="pick-side__bang" aria-label="无法连接这个地址"/,
  );
  assert.match(side, /pick-side__foot">[^]*aria-label="添加 提供商"[^]*>提供商</);
  // `全部` 留空位；`官方` 与官方组头用这个 agent 自己的图标（Codex 的绳结），不是首字母方块
  assert.match(
    side,
    /pick-side__mark"><svg[^]*?<rect[^]*?<\/svg><\/span><span class="pick-side__name">全部</,
  );
  assert.match(
    side,
    /pick-side__mark"><span class="ss-mark__glyph"[^]*?<\/span><\/span><span class="pick-side__name">官方</,
  );
  assert.match(
    html,
    /pick-group__toggle"[^>]*><span class="pick-group__mark"><span class="ss-mark__glyph"[^]*?pick-group__name">官方</,
  );
  // 放在窗口正中，不挂在键上
  const tsx = readFileSync(new URL("../src/PickModels.tsx", import.meta.url), "utf8");
  assert.match(tsx, /role="dialog"\s+centered/);
});

test("右栏「全部」：搜索所有家；按提供商分组、官方一组在前，组头吸顶、名字后折叠箭头（不写数字）；用不了的组置灰、原因在组头说一次；拿不到列表的那家只有组头与原因", () => {
  const html = layer(models());
  assert.match(html, /placeholder="搜索所有提供商的模型"/);
  const order = [
    'pick-group__name">官方<',
    'pick-group__name">Kimi<',
    'pick-group__name">PackyCode<',
  ].map((s) => html.indexOf(s));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], String(order));
  assert.match(
    html,
    /<button type="button" class="pick-group__toggle" aria-expanded="true" aria-label="Kimi 的模型">[^]*?pick-group__name">Kimi<\/span><svg class="ss-chevron pick-group__chevron" width="10"/,
  );
  assert.match(html, /PackyCode<\/span>[^]*?pick-group__why">Codex 无法使用：它不支持这家的接口</);
  assert.match(html, /claude-opus-5[^]*?disabled|disabled[^]*claude-opus-5/);
  assert.match(
    html,
    /pick-group__name">MiniMax<\/span><span class="pick-group__why">[^]*无法连接这个地址/,
  );
  assert.match(html, /256K/);
  // 没有整组全选、没有页签与底栏
  assert.doesNotMatch(html, /全选|ss-tabs|管理模型提供商|pick-layer__foot/);
  // 「全部」下没有 `+ 填模型 id`
  assert.doesNotMatch(html, />填模型 id</);
  const css = readFileSync(new URL("../src/PickModels.css", import.meta.url), "utf8");
  assert.match(css, /\.pick-group__head \{[^}]*position: sticky;[^}]*top: 0;/);
  // 折叠箭头 10、同组头的字色，收起转 −90°；命中区是整个组头
  assert.match(css, /\.pick-group__chevron \{[^}]*color: var\(--ink-mute\)/);
  assert.match(css, /aria-expanded="false"\] \.pick-group__chevron \{[^}]*rotate\(-90deg\)/);
  assert.doesNotMatch(html, /ss-drawerhandle/);
});

test("浮层：Codex 没登录时已选过的官方模型画成空的禁用框（不勾），能用时照常勾着（#536）", () => {
  const usable = models();
  const ticked = (html: string) => {
    const row = html.slice(html.indexOf("pick-main__check"));
    return row.match(/aria-checked="(true|false)"/)?.[1];
  };
  assert.equal(usable.groups[0].models[0].picked, true, "夹具里官方第一个是勾着的");
  assert.equal(ticked(layer(usable)), "true");
  assert.doesNotMatch(layer(usable), /is-onhold/);
  const signedOut = models();
  signedOut.groups[0] = { ...signedOut.groups[0], blocked: "signedOut" };
  const html = layer(signedOut);
  assert.match(html, /pick-main__check is-onhold/);
  assert.equal(ticked(html), "false");
  assert.match(html, /disabled/);
  // 存着的选择不动：已选区里还是它，只是此刻没勾
  assert.equal(signedOut.groups[0].models[0].picked, true);
});

test("浮层：Codex 没登录 OpenAI 时官方组置灰并说明；Claude 的官方组接第三方时用不了", () => {
  const signedOut = models();
  signedOut.groups[0] = { ...signedOut.groups[0], blocked: "signedOut" };
  assert.match(
    layer(signedOut),
    /官方<\/span>[^]*?pick-group__note">Codex 没登录 OpenAI，官方模型无法使用，登录后恢复之前选的</,
  );
  const claude = models({ picked: [pickedOf("kimi", "kimi-k2.6", "Kimi")] });
  claude.groups[0] = {
    ...claude.groups[0],
    blocked: "officialUnavailable",
    models: claude.groups[0].models.map((m) => ({ ...m, picked: false })),
  };
  // Claude 要讲清机制（官方要登录账号、和第三方二选一）：组头右边不写，组头下面一整句灰面板
  const on = layer(claude, "claude", "Claude Desktop");
  assert.match(on, /pick-group__note[^]*?正在用第三方模型，关掉开关就用回官方模型/);
  assert.doesNotMatch(on, /官方<\/span>[^<]*<[^>]*>[^<]*<\/[^>]*>\s*<span class="pick-group__why"/);
  const off = models({ picked: [] });
  off.groups[0] = {
    ...off.groups[0],
    blocked: "accountOnly",
    models: off.groups[0].models.map((m) => ({ ...m, picked: false })),
  };
  assert.match(
    layer(off, "claude", "Claude Desktop"),
    /pick-group__note[^]*?接入第三方模型时无法使用官方模型，账号里的对话看不到，切回后恢复/,
  );
});

test("WorkBuddy：自带的排在已选最前、灰底平贴、没有 ×；算进「已选 N」", () => {
  const fixed = ["Hunyuan", "GLM"].map((n) => pickedOf("@official", n, "", true));
  const html = layer(
    models({ picked: [...fixed, pickedOf("kimi", "kimi-k2.6", "Kimi")] }),
    "workbuddy",
    "WorkBuddy",
  );
  assert.match(html, /pick-band__count">已选 3</);
  assert.match(
    html,
    /ss-modelchip ss-modelchip--fixed ss-modelchip--mono[^]*?>Hunyuan<\/span><\/span>/,
  );
  assert.doesNotMatch(html, /aria-label="移除 Hunyuan"/);
  assert.match(html, /aria-label="移除 kimi-k2.6"/);
  // 只有一个能挪的：⇅ 隐去
  assert.match(html, /pick-band__sort" data-gone="true"/);
});

test("一家提供商都没有：官方组下面一句 `还没有模型提供商`，不带键（加一家只用左栏底的 `+ 提供商`）", () => {
  const html = layer(models({ groups: [models().groups[0]], providers: 0, picked: [] }));
  assert.match(html, /pick-group__name">官方<[^]*pick-main__empty">还没有模型提供商</);
  assert.equal(html.match(/>提供商</g)?.length, 1, "只有左栏底那一颗");
});

test("勾选行：CheckRow、名字等宽；页面 CSS 不写行与悬停带（勾选行的带由组件给，容器让出 8）", () => {
  const html = layer(models());
  assert.match(
    html,
    /class="pick-main__check">(<span class="ss-tipwrap is-idle">)+<button type="button" role="checkbox"/,
  );
  assert.match(
    html,
    /role="checkbox" aria-checked="true" aria-label="kimi-k2.6"[^]*?ss-mono ss-selectable ss-mono--inherit">kimi-k2.6</,
  );
  const css = readFileSync(new URL("../src/PickModels.css", import.meta.url), "utf8");
  assert.match(css, /\.pick-main__check \{[^}]*margin-inline: calc\(var\(--space-xs\) \* -1\)/);
  assert.doesNotMatch(css, /pick-main__check[^{]*:hover/);
  // 左栏的项没有现成行组件：悬停带经 ui 的 data-rowband 钩子
  const tsx = readFileSync(new URL("../src/PickModels.tsx", import.meta.url), "utf8");
  assert.match(tsx, /className="pick-side__item"\s+data-rowband=""/);
  assert.doesNotMatch(css, /\.pick-side__item:hover/);
});

test("Codex 那一行的右端控件：条件键 · 选模型键 · 开关；没选第三方模型时开关按下说「先选一个第三方模型」", () => {
  const html = render(CodexListControls, {
    agent: "codex",
    state: stateOf(gateway({ models: picked("官方/gpt-6") })),
    pick: createElement("span", { className: "pick-here" }, "已选 1 个模型"),
    onNotice: noop,
    onError: noop,
    onGatewayState: noop,
  });
  assert.match(html, /pick-here[^]*role="switch"/);
  assert.match(html, /role="tooltip"[^>]*>先选一个第三方模型</);
  assert.equal(NO_MODELS.picked.length, 0);
  assert.equal(PICK.PICK_CAP, 20);
});

// ===== 无法读取第三方模型的状态（spec 2026-10-04-local-diagnostics R11 / AC10，画板 AuPbAQHePv3L1U3g1PAtH8）=====
// 入口不消失；页面顶上一块灰面板说是哪个文件、为什么，按种类给往前走的路；原文从左端的 `!` 看（停上去出悬浮卡）

const unreadable = (kind: "permission" | "format" | "other", reason: string): GatewayState => ({
  ...gateway(),
  unreadable: {
    kind,
    path: "/Users/me/.codex/config.toml",
    line: kind === "format" ? 3 : null,
    reason,
    detail: "open ~/.codex/config.toml\nPermission denied (os error 13)",
  },
});

// 2026-10-09 #418：页面头下的提示始终一行——主句只说结果，原因（哪个文件、哪一种）进停在句子上出的提示框
test("读不到状态 · 没权限：灰面板一行「无法读取第三方模型的状态」（左端 `!` 是入口），原因「<文件> 不归你的账户所有…」在悬停里 + `修复权限`；列表照常", () => {
  const reason = "~/.codex/config.toml 不归你的账户所有，读不了（多半是用 sudo 运行过 Codex）";
  const html = page([entry("codex", "Codex", "codex", "Kimi 1")], unreadable("permission", reason));
  assert.match(
    html,
    new RegExp(
      `ss-noticepanel--section[^]*ss-markbtn[^]*<span class="ss-noticepanel__message ss-noticepanel__message--line"[^>]*>无法读取第三方模型的状态</span><span[^>]*role="tooltip"[^>]*>${reason.replace(/[()]/g, "\\$&")}</span>`,
    ),
  );
  assert.doesNotMatch(html, /ss-noticepanel__reason/, "原因不跟在句后");
  assert.match(html, /ss-noticepanel__actions">[^]*>修复权限</);
  assert.doesNotMatch(html, />详情</);
  assert.doesNotMatch(html, /Permission denied/, "原文只在悬浮卡里");
  assert.doesNotMatch(html, />再试一次</);
  assert.equal(rows(html).length, 1);
});

test("读不到状态 · 格式有误：`打开文件 ↗`（浅键，离开 Sophia）+ `再试一次`", () => {
  const html = page(
    [entry("codex", "Codex", "codex", "")],
    unreadable("format", "~/.codex/config.toml 第 3 行格式有误"),
  );
  assert.match(html, /第 3 行格式有误/);
  assert.match(
    html,
    /ss-noticepanel__actions">[^]*class="ss-btn ss-btn--quiet"[^>]*>打开文件<[^]*>再试一次</,
  );
});

test("读不到状态 · 别的：`再试一次`（原文从 `!` 看）；状态整个读不回来（IPC 失败）也照样出这块，入口不消失", () => {
  const html = page(
    [entry("codex", "Codex", "codex", "")],
    unreadable("other", "无法读取 ~/.codex/config.toml"),
  );
  assert.match(html, /ss-markbtn[^]*>再试一次</);
  assert.doesNotMatch(html, /修复权限|打开文件|>详情</);
  const lost = render(ModelsPage, {
    entries: [entry("codex", "Codex", "codex", "")],
    state: {
      ...stateOf(null),
      gatewayError: { kind: "other", path: "", line: null, reason: "", detail: "[internal] boom" },
    },
    onError: noop,
    onGatewayState: noop,
  });
  assert.match(lost, /无法读取第三方模型的状态/);
  assert.match(lost, /ss-markbtn[^]*>再试一次</);
});

// 走查 2026-10-07 第 11 条：提供商页的左线。提供商行没有抽屉，不留拉手列，名字落在页头分隔线那条左线上
test("左线对齐：提供商行不留拉手列", async () => {
  const { ListRow } = await import("../src/ui/ListRow.tsx");
  const bare = render(ListRow, { title: "DeepSeek", sub: "api.deepseek.com", drawerColumn: false });
  assert.doesNotMatch(bare, /ss-listrow__handle/);
  assert.match(render(ListRow, { title: "DeepSeek" }), /ss-listrow__handle/, "默认照旧留拉手列");
  const page = readFileSync(new URL("../src/ProvidersPage.tsx", import.meta.url), "utf8");
  assert.match(page, /<ListRow[^>]*?\n\s*drawerColumn=\{false\}/);
});

// #447 U07-10、U07-09：排序没成同勾选那条（灰面板左端「!」、复制详情）；修复权限、打开文件没成交给窗口顶上的横幅时带上原文
test("排序失败用勾选那条的灰面板（原文进「!」）；页面头的出错交给横幅时整串带上，原文不丢", () => {
  const tsx = readFileSync(new URL("../src/shell/ModelsPage.tsx", import.meta.url), "utf8");
  assert.match(
    tsx,
    /<FailurePanel\s+message=\{t\("models\.pick\.reorderFailed"\)\}\s+failure=\{failureOf\(error\)\}/,
  );
  assert.doesNotMatch(tsx, /onError\(parsed\.message\)/);
  assert.doesNotMatch(tsx, /onError\(describeError\(/);
});

test("勾选 / 调序没写成（#526）：这一行的选模型浮层开着时，失败面板由浮层自己画，行下不画；收起后回到行下", () => {
  assert.equal(PICK.noticeHome("codex", "codex"), "picker");
  // 开着的是别的行、或浮层没开：照旧在行下
  assert.equal(PICK.noticeHome("claude", "codex"), "row");
  assert.equal(PICK.noticeHome(null, "codex"), "row");

  const failure = createElement("div", { className: "ss-noticepanel" }, "选择 kimi-k2.6 失败");
  const html = render(PickModels, {
    agent: "codex",
    name: "Codex",
    icon: "codex",
    models: models(),
    trigger,
    onPick: noop,
    onReorder: noop,
    onRestoreOrder: noop,
    onPickTyped: async () => undefined,
    onLoadProviders: async () => [],
    onProviderAdded: async () => {},
    onRetryFetch: async () => undefined,
    onProviderEdited: async () => {},
    notice: failure,
    onClose: noop,
  });
  // 在浮层里，落在已选区之下、两栏之上；没有失败时不留空位
  const band = html.indexOf('class="pick-band"');
  const notice = html.indexOf('class="pick-layer__notice"');
  const cols = html.indexOf('class="pick-layer__cols"');
  assert.ok(band >= 0 && band < notice && notice < cols);
  assert.match(html, /pick-layer__notice"><div class="ss-noticepanel">选择 kimi-k2\.6 失败/);
  assert.doesNotMatch(layer(models()), /pick-layer__notice/);

  // 接线：浮层拿到这一行的面板，行自己在浮层开着时不画
  const tsx = readFileSync(new URL("../src/shell/ModelsPage.tsx", import.meta.url), "utf8");
  assert.match(tsx, /notice=\{notices\[pickingRow\.entry\.id\]\}/);
  assert.match(tsx, /noticeHome\(picking\?\.id \?\? null, entry\.id\) === "row"/);
});
