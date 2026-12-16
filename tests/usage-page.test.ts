import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  MAX_MENU_BAR_ITEMS,
  agentChoices,
  usageNoteAction,
  menuBarAgents,
  primaryOptions,
  secondaryOptions,
  shownPrimary,
  shownSecondary,
  displayLayout,
  setLayout,
  choosePrimary,
  setAgentDisplay,
  toggleMenuBarAgent,
} from "../src/usage/usageView.ts";
import type {
  TrayWindowRow,
  UsageAgentId,
  UsageItemView,
  UsageView,
  UsageWindow,
} from "../src/types.ts";

/// 用量页（spec 2026-09-26-menubar-usage R11 R12）的纯逻辑

/// 托盘 / 当前用量里一个窗口行（后端算好的文字）
const windowRow = (patch: Partial<TrayWindowRow> = {}): TrayWindowRow => ({
  key: "session",
  label: "5 小时",
  percentText: "剩 93%",
  gaugePercent: 93,
  level: "great",
  face: "full",
  emphasize: false,
  resetText: "2:58 后重置",
  amountText: null,
  ...patch,
});

/// 后端给的一项（agent）
const usageItem = (agent: UsageAgentId, patch: Partial<UsageItemView> = {}): UsageItemView => ({
  key: `agent:${agent}`,
  id: `agent:${agent}`,
  accountText: null,
  kind: "agent",
  group: "agent",
  name: agent === "codex" ? "Codex" : "Claude",
  brand: agent,
  inMenuBar: true,
  updatedText: null,
  windows: [],
  note: null,
  hint: null,
  briefHint: null,
  switched: false,
  retry: false,
  installUrl: null,
  connect: null,
  problem: null,
  stale: false,
  dim: false,
  balance: null,
  layout: "one",
  ...patch,
});

/// 一项提供商（后端给的）
const providerItem = (patch: Partial<UsageItemView> = {}): UsageItemView => ({
  ...usageItem("codex"),
  key: "provider:kimi-1",
  kind: "provider",
  group: "provider",
  name: "Kimi 编程套餐",
  brand: "kimi",
  ...patch,
});

const win = (key: string, label: string): UsageWindow => ({
  key,
  label,
  usedPercent: 10,
  resetsAt: null,
  windowMinutes: null,
  severity: "normal",
  active: false,
});

const view = (overrides: Partial<UsageView> = {}): UsageView => ({
  state: {
    agents: [
      {
        agent: "claude-code",
        status: { kind: "ok" },
        reading: {
          agent: "claude-code",
          source: "getUsage",
          observedAt: 0,
          windows: [
            win("session", "5 小时"),
            win("weekly", "本周"),
            win("model:Fable", "本周 · Fable"),
          ],
          plan: "max",
        },
        attemptedAt: 0,
      },
      { agent: "codex", status: { kind: "ok" }, reading: null, attemptedAt: null },
    ],
  },
  settings: {
    menuBarEnabled: true,
    displayMode: "remaining",
    items: null,
    perItem: {},
    refresh: "auto",
  },
  signedIn: ["agent:claude-code", "agent:codex"],
  items: [],
  menuBar: { segments: [] },
  ...overrides,
});

test("R12 显示哪些 agent：没配过取已登录的（注册表顺序，最多 3 个）；配过就用配的", () => {
  assert.deepEqual(menuBarAgents(view()), ["agent:claude-code", "agent:codex"]);
  assert.deepEqual(
    menuBarAgents(view({ settings: { ...view().settings, items: ["agent:codex"] } })),
    ["agent:codex"],
  );
  assert.equal(MAX_MENU_BAR_ITEMS, 2);
});

test("R11 选 agent 的片：已登录的与配过的都列出；点了切换，按注册表顺序存", () => {
  const v = view({ settings: { ...view().settings, items: ["agent:codex"] } });
  assert.deepEqual(
    agentChoices(v).map((c) => [c.id, c.name, c.selected, c.refuseReason]),
    [
      ["agent:claude-code", "Claude", false, null],
      ["agent:codex", "Codex", true, null],
    ],
  );
  assert.deepEqual(toggleMenuBarAgent(v.settings, v.signedIn, "agent:claude-code").items, [
    "agent:claude-code",
    "agent:codex",
  ]);
  assert.deepEqual(toggleMenuBarAgent(v.settings, v.signedIn, "agent:codex").items, []);
  // 没配过时第一次点：从默认名单（已登录的）起算，而不是从空起算
  assert.deepEqual(toggleMenuBarAgent(view().settings, view().signedIn, "agent:codex").items, [
    "agent:claude-code",
  ]);
});

test("满额（R15 推广，#353）：其余的片照常、不禁用，带上按下要说的原因「最多显示 N 项，先取消一个」", () => {
  const full = agentChoices(view(), 1);
  assert.deepEqual(
    full.map((c) => [c.id, c.selected, c.refuseReason]),
    [
      ["agent:claude-code", true, null],
      ["agent:codex", true, null],
    ],
  );
  const one = view({ settings: { ...view().settings, items: ["agent:claude-code"] } });
  assert.deepEqual(
    agentChoices(one, 1).map((c) => c.refuseReason),
    [null, "最多显示 1 项，先取消一个"],
  );
  assert.equal("disabledReason" in agentChoices(one, 1)[1], false);
});

/// 用量页那份读数（`items`）里的一项：窗口带键
const withItems = (items: UsageItemView[], overrides: Partial<UsageView> = {}) =>
  view({ items, ...overrides });
const kimi = (patch: Partial<UsageItemView> = {}) =>
  providerItem({
    windows: [
      windowRow({ key: "minutes:300", label: "5 小时" }),
      windowRow({ key: "weekly", label: "本周" }),
    ],
    ...patch,
  });

test("窗口选项按这一项读数卡里的窗口生成（提供商也有）；主窗口没有「自动」，没选过时第一个选中；第二窗口不列主窗口、没有「无」", () => {
  assert.deepEqual(
    primaryOptions(view(), "agent:claude-code").map((o) => [o.id, o.label]),
    [
      ["session", "5 小时"],
      ["weekly", "本周"],
      ["model:Fable", "本周 · Fable"],
    ],
  );
  assert.equal(shownPrimary(view(), "agent:claude-code"), "session");
  assert.deepEqual(
    secondaryOptions(view(), "agent:claude-code").map((o) => o.id),
    ["weekly", "model:Fable"],
  );
  const v = withItems([kimi()]);
  assert.deepEqual(
    primaryOptions(v, "provider:kimi-1").map((o) => [o.id, o.label]),
    [
      ["minutes:300", "5 小时"],
      ["weekly", "本周"],
    ],
  );
  assert.deepEqual(
    secondaryOptions(v, "provider:kimi-1").map((o) => o.id),
    ["weekly"],
  );
  // 还没有读数、没选过：主窗口没有可选的
  assert.deepEqual(primaryOptions(view(), "agent:codex"), []);
  assert.equal(shownPrimary(view(), "agent:codex"), null);
  // 配过但此刻拿不到的窗口也保留，免得选中项凭空消失
  const codex = view({
    settings: {
      ...view().settings,
      perItem: {
        "agent:codex": { primary: "weekly", secondary: null, stacked: false, stackedSize: "small" },
      },
    },
  });
  assert.deepEqual(
    primaryOptions(codex, "agent:codex").map((o) => [o.id, o.label]),
    [["weekly", "weekly"]],
  ); // 有窗口、配过的那个却不在了：同 core 回落到第一个，过期的键不列
  const stale = withItems([kimi()], {
    settings: {
      ...view().settings,
      perItem: {
        "provider:kimi-1": {
          primary: "minutes:60",
          secondary: null,
          stacked: false,
          stackedSize: "small",
        },
      },
    },
  });
  assert.equal(shownPrimary(stale, "provider:kimi-1"), "minutes:300");
  assert.deepEqual(
    primaryOptions(stale, "provider:kimi-1").map((o) => o.id),
    ["minutes:300", "weekly"],
  );
});

test("排法：此刻的排法取后端算好的 layout（两项时并排按叠放），没有这一项时按设置推；设成一个 / 并排 / 叠放", () => {
  const two = (stacked: boolean) => ({
    ...view().settings,
    perItem: {
      "agent:claude-code": {
        primary: "session",
        secondary: "weekly",
        stacked,
        stackedSize: "small" as const,
      },
    },
  });
  // 后端说按叠放画（菜单栏上两项），存的仍是并排
  const shown = withItems([usageItem("claude-code", { layout: "stacked" })], {
    settings: two(false),
  });
  assert.equal(displayLayout(shown, "agent:claude-code"), "stacked");
  assert.equal(shown.settings.perItem["agent:claude-code"]?.stacked, false);
  // 后端没列这一项：按设置推
  assert.equal(displayLayout(view({ settings: two(false) }), "agent:claude-code"), "sideBySide");
  assert.equal(displayLayout(view({ settings: two(true) }), "agent:claude-code"), "stacked");
  assert.equal(displayLayout(view(), "agent:claude-code"), "one");
  // 一个 → 并排：第二窗口补主窗口以外的第一个
  const side = setLayout(view(), "agent:claude-code", "sideBySide").perItem["agent:claude-code"];
  assert.deepEqual([side?.secondary, side?.stacked], ["weekly", false]);
  // 并排 → 叠放：第二窗口不变，只打开叠放
  const stacked = setLayout(view({ settings: two(false) }), "agent:claude-code", "stacked").perItem[
    "agent:claude-code"
  ];
  assert.deepEqual([stacked?.secondary, stacked?.stacked], ["weekly", true]);
  // → 一个：第二窗口清掉
  assert.equal(
    setLayout(view({ settings: two(true) }), "agent:claude-code", "one").perItem[
      "agent:claude-code"
    ]?.secondary,
    null,
  );
  // 第二窗口此刻是哪个：设置里那个，拿不到了补主窗口以外的第一个；「一个」时没有
  assert.equal(shownSecondary(view({ settings: two(false) }), "agent:claude-code"), "weekly");
  assert.equal(shownSecondary(view(), "agent:claude-code"), null);
});

test("选窗口：主窗口选成和第二窗口同一个时，第二窗口换成另一个（不变成「一个」）；「一个」时第二窗口照旧没有", () => {
  const v = view({
    settings: {
      ...view().settings,
      perItem: {
        "agent:claude-code": {
          primary: "session",
          secondary: "weekly",
          stacked: true,
          stackedSize: "small",
        },
      },
    },
  });
  const next = choosePrimary(v, "agent:claude-code", "weekly").perItem["agent:claude-code"];
  assert.deepEqual([next?.primary, next?.secondary], ["weekly", "session"]);
  const keep = choosePrimary(v, "agent:claude-code", "model:Fable").perItem["agent:claude-code"];
  assert.deepEqual([keep?.primary, keep?.secondary], ["model:Fable", "weekly"]);
  const single = choosePrimary(view(), "agent:claude-code", "weekly").perItem["agent:claude-code"];
  assert.deepEqual([single?.primary, single?.secondary], ["weekly", null]);
});

test("R12 改一个 agent 的显示：没配过的从默认值起，别的 agent 不动", () => {
  const next = setAgentDisplay(view().settings, "agent:codex", { secondary: "weekly" });
  assert.deepEqual(next.perItem["agent:codex"], {
    primary: null,
    secondary: "weekly",
    stacked: false,
    stackedSize: "small",
  });
  assert.equal(next.perItem["agent:claude-code"], undefined);
});

// ===== 渲染（#352：三节「菜单栏 ｜ Agent ｜ 模型提供商」、读数卡、菜单栏卡；设置在推入页） =====

const { render } = await import("./ui-render.ts");
const { UsageBody, UsageModeTabs, MenuBarPreview } = await import("../src/usage/UsagePage.tsx");
const { MenuBarSettings } = await import("../src/usage/MenuBarPage.tsx");

/// 一节（节名到下一节名之间）
const section = (html: string, name: string) => {
  const at = html.indexOf(`usage-page__secname">${name}<`);
  assert.ok(at >= 0, `没有「${name}」一节`);
  const next = html.indexOf("usage-page__secname", at + 30);
  return html.slice(at, next < 0 ? undefined : next);
};

test("三节：菜单栏 → Agent → 模型提供商（节名 h2）；没有提供商的读数时不出「模型提供商」", () => {
  const html = render(UsageBody, {
    view: view({ items: [usageItem("claude-code"), providerItem()] }),
    onChange: () => undefined,
  });
  const at = (name: string) => html.indexOf(`<h2 class="usage-page__secname">${name}</h2>`);
  assert.ok(at("菜单栏") >= 0 && at("菜单栏") < at("Agent") && at("Agent") < at("模型提供商"));
  assert.match(section(html, "模型提供商"), /aria-label="Kimi 编程套餐的用量"/);
  assert.doesNotMatch(section(html, "Agent"), /Kimi/);
  const agentsOnly = render(UsageBody, {
    view: view({ items: [usageItem("claude-code")] }),
    onChange: () => undefined,
  });
  assert.doesNotMatch(agentsOnly, /模型提供商/);
  // 一项都没有：Agent 节下说一句，不画空卡
  const none = render(UsageBody, {
    view: view({ signedIn: [], items: [] }),
    onChange: () => undefined,
  });
  assert.match(section(none, "Agent"), /还没有检测到登录了的 Claude Code 或 Codex/);
  assert.doesNotMatch(none, /usage-card/);
  // #472 Q4：一项都没有是空态组件——插图 + 一句；#608 起不给键（没装 Claude Code 时不替用户装，
  // 装了没登录的 Claude 有自己的卡和登录键，走不到空态）
  const empty = render(UsageBody, {
    view: view({ signedIn: [], items: [] }),
    onChange: () => undefined,
    connect: { start: () => {}, starting: false, cancel: () => {}, reopen: () => {} },
  });
  assert.match(
    section(empty, "Agent"),
    /<div class="ss-empty has-art"[^>]*><img[^]*empty-providers\.png[^]*还没有检测到登录了的 Claude Code 或 Codex<\/div><\/div>/,
  );
  assert.doesNotMatch(section(empty, "Agent"), /ss-empty__actions|<button/);
  // 只有模型提供商的读数：Agent 节下照旧一句灰字，不放插图
  const providersOnly = render(UsageBody, {
    view: view({ items: [providerItem()] }),
    onChange: () => undefined,
  });
  assert.match(section(providersOnly, "Agent"), /usage-page__hint/);
  assert.doesNotMatch(section(providersOnly, "Agent"), /ss-empty/);
});

test("菜单栏小样的 Sophia 标志是模板图作蒙版、填字色：深色下随字变浅（#472）", () => {
  const html = render(MenuBarPreview, { menuBar: { segments: [] } });
  assert.match(
    html,
    /<span class="usage-preview__icon" aria-hidden="true" style="mask-image:url\(&quot;tray\.png&quot;\)/,
  );
  assert.doesNotMatch(html, /<img/);
  const css = readFileSync(new URL("../src/usage/UsagePage.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.usage-preview__icon \{[^}]*background: currentColor;[^}]*mask-size: contain;/,
  );
});

test("余额卡（#351）：一行「余额 …… ¥23.50」+ 明细一行，没有用量条、没有小脸、不写「够用」、不加粗；用尽时右端写「已用尽」", () => {
  const balanceItem = (level: "great" | "out", readingText: string, detailText: string | null) =>
    providerItem({
      key: "provider:ds",
      name: "DeepSeek",
      brand: "deepseek",
      balance: { label: "余额", amountText: "¥23.50", readingText, detailText, level },
    });
  const html = render(UsageBody, {
    view: view({
      items: [usageItem("codex"), balanceItem("great", "¥23.50", "赠送 ¥10.00 · 充值 ¥13.50")],
    }),
    onChange: () => undefined,
  });
  const card = section(html, "模型提供商");
  assert.match(
    card,
    /usage-win is-great"><span class="usage-win__line"><span class="usage-win__label">余额<\/span><span class="usage-win__text"><span class="usage-win__pct">¥23\.50<\/span><\/span><\/span><span class="usage-win__detail">赠送 ¥10\.00 · 充值 ¥13\.50<\/span>/,
  );
  assert.doesNotMatch(card, /usage-win__bar|usage-face|够用|is-bold/);
  const out = section(
    render(UsageBody, {
      view: view({ items: [usageItem("codex"), balanceItem("out", "已用尽", null)] }),
      onChange: () => undefined,
    }),
    "模型提供商",
  );
  assert.match(
    out,
    /usage-win is-out"><span class="usage-win__line"><span class="usage-win__label">余额<\/span><span class="usage-win__text"><span class="usage-win__pct">已用尽</,
  );
  assert.doesNotMatch(out, /usage-win__dot|usage-win__detail/);
});

test("页面头右端「剩余 ｜ 已用」：紧凑页签、原样（plain），读屏名「剩余或已用」；用量页里不再有「数字」一行", () => {
  const html = render(UsageModeTabs, { settings: view().settings, onChange: () => undefined });
  assert.match(
    html,
    /ss-tabs ss-tabs--compact[^]*aria-label="剩余或已用"[^]*aria-current="page">剩余<[^]*>已用</,
  );
  assert.doesNotMatch(html, /ss-cap/);
  const body = render(UsageBody, { view: view(), onChange: () => undefined });
  assert.doesNotMatch(body, />数字<|用尽时菜单栏自动改显示倒计时/);
});

test("菜单栏卡：卡头「菜单栏显示用量」+ 开关在前，卡身一颗按钮（读屏名「菜单栏显示用量设置」）装着小样与 ›；开关不套在按钮里", () => {
  const html = render(UsageBody, { view: view(), onChange: () => undefined });
  const card = section(html, "菜单栏");
  assert.match(
    card,
    /<div class="usage-mbcard"><div class="usage-mbcard__head"><span class="usage-mbcard__name">菜单栏显示用量<\/span><span class="usage-mbcard__switch">[^]*?role="switch" aria-checked="true"[^>]*aria-label="菜单栏显示用量"[^]*?<\/div><button type="button" class="usage-mbcard__open" aria-label="菜单栏显示用量设置"><span class="usage-mbcard__preview"><span class="usage-preview">[^]*?<span class="usage-mbcard__chevron" aria-hidden="true">›<\/span><\/button><\/div>/,
  );
  const button = card.slice(
    card.indexOf('<button type="button" class="usage-mbcard__open'),
    card.lastIndexOf("</button>"),
  );
  assert.doesNotMatch(button, /role="switch"/);
  // 卡上没有「这就是菜单栏上会显示的样子」、没有勾选
  assert.doesNotMatch(html, /这就是菜单栏上会显示的样子|显示在菜单栏|ss-checkbox/);
});

test("菜单栏显示关着：小样整体调淡（画的仍是配好的那一截），卡照常可点，页面上没有 inert", () => {
  const off = render(UsageBody, {
    view: view({ settings: { ...view().settings, menuBarEnabled: false } }),
    onChange: () => undefined,
  });
  assert.match(off, /usage-mbcard__preview is-off"><span class="usage-preview">/);
  assert.match(off, /role="switch" aria-checked="false"/);
  assert.doesNotMatch(off, /inert|菜单栏没显示用量/);
  const on = render(UsageBody, { view: view(), onChange: () => undefined });
  assert.doesNotMatch(on, /is-off/);
});

test("读数卡：卡头标志 + 名字 ……… 更新时间；一个窗口一行「窗口名 … 剩 45% · 1,100 / 2,000 次 · 重置」，下面一根用量条", () => {
  const html = render(UsageBody, {
    view: view({
      items: [
        providerItem({
          updatedText: "3 分钟前更新",
          windows: [
            windowRow({
              percentText: "剩 45%",
              gaugePercent: 45,
              face: "half",
              amountText: "1,100 / 2,000 次",
              resetText: "2 小时 40 分后重置",
            }),
          ],
        }),
      ],
    }),
    onChange: () => undefined,
  });
  assert.match(
    html,
    /<article class="usage-card" aria-label="Kimi 编程套餐的用量"><div class="usage-card__head"><span class="usage-card__name">[^]*?Kimi 编程套餐<\/span><span class="usage-card__updated">3 分钟前更新<\/span><\/div>/,
  );
  assert.match(
    html,
    /class="usage-wins usage-wins--card"><div class="usage-win is-great"><span class="usage-win__line">[^]*?>5 小时<[^]*?<span class="usage-win__reset">1,100 \/ 2,000 次 · 2 小时 40 分后重置<\/span><\/span><span class="usage-win__gauge"><span class="usage-win__bar" aria-hidden="true"><i style="width:45%"><\/i><\/span><svg class="ss-face ss-face--half" width="20" height="20" viewBox="0 0 20 20"[^>]*role="img" aria-label="额度充裕">[^]*?<\/svg><span class="usage-win__pct">剩 45%<\/span><\/span>/,
  );
  assert.doesNotMatch(html, /usage-win__dot/, "不画用尽红点");
});

test("#606 每个账号一块：同一个 agent 两块（key 相同、id 不同）都画；名字下一行写账号与来源，没认出账号的不写", () => {
  const html = render(UsageBody, {
    view: view({
      items: [
        usageItem("claude-code", {
          id: "agent:claude-code@a.u",
          accountText: "zheng@example.com · 来自 Claude Code",
          updatedText: "3 分钟前更新",
        }),
        usageItem("claude-code", {
          id: "agent:claude-code@b.",
          accountText: "来自 Claude 桌面应用",
          updatedText: "3 小时前",
        }),
        usageItem("codex"),
      ],
    }),
    onChange: () => undefined,
  });
  assert.match(
    html,
    /<span class="usage-card__updated">3 分钟前更新<\/span><\/div><p class="usage-card__account">zheng@example\.com · 来自 Claude Code<\/p>/,
  );
  assert.match(
    html,
    /<span class="usage-card__updated">3 小时前<\/span><\/div><p class="usage-card__account">来自 Claude 桌面应用<\/p>/,
  );
  assert.equal(
    html.match(/class="usage-card__account"/g)?.length,
    2,
    "Codex 没认出账号：不写账号行",
  );
});

test("档位与小脸：行上带 level（is-great / is-fine / is-tight / is-out），条后 20px 状态小脸按 face 画（#628 六档）、读屏读出档位词；紧张与用尽加粗；用尽不画红点", () => {
  const html = render(UsageBody, {
    view: view({
      items: [
        usageItem("claude-code", {
          windows: [
            windowRow({ label: "5 小时", level: "tight", face: "low", emphasize: true }),
            windowRow({
              label: "本周",
              level: "out",
              face: "out",
              emphasize: true,
              gaugePercent: 0,
            }),
            windowRow({ label: "本周 · Opus", level: "fine", face: "half" }),
          ],
        }),
      ],
    }),
    onChange: () => undefined,
  });
  assert.match(
    html,
    /<div class="usage-win is-tight is-bold"><span class="usage-win__line"><span[^>]*>[^]*?>5 小时</,
  );
  assert.match(
    html,
    /<div class="usage-win is-out is-bold"><span class="usage-win__line"><span[^>]*>[^]*?>本周</,
  );
  assert.match(html, /<div class="usage-win is-fine"><span class="usage-win__line">/, "够用不加粗");
  const faces = [
    ...html.matchAll(/<svg class="ss-face ss-face--(\w+)" width="(\d+)"[^>]*aria-label="([^"]+)"/g),
  ];
  assert.deepEqual(
    faces.map((m) => [m[1], m[2], m[3]]),
    [
      ["low", "20", "快用完了"],
      ["out", "20", "已用尽"],
      ["half", "20", "够用"],
    ],
  );
  assert.doesNotMatch(html, /usage-win__dot/);
});

test("边缘状态：读不到新数（过期 / 提供商出错 / 有原因行）读数调淡、原文挂在句首「!」；Claude 待连接不调淡", () => {
  const html = render(UsageBody, {
    view: view({
      items: [
        usageItem("claude-code", {
          windows: [windowRow()],
          note: "连接后可以看到实时用量和重置时间",
          connect: { kind: "offer" },
        }),
        usageItem("codex", { windows: [windowRow()], stale: true, dim: true }),
        providerItem({
          windows: [windowRow()],
          note: "网络不通，无法读取额度",
          retry: true,
          dim: true,
          problem: {
            kind: "network",
            detail: "GET https://api.kimi.com/coding/v1/usages · timed out",
          },
        }),
      ],
    }),
    onChange: () => undefined,
    onRetry: () => undefined,
  });
  assert.match(
    html,
    /<article class="usage-card" aria-label="Claude的用量|<article class="usage-card" aria-label="Claude 的用量/,
  );
  assert.match(html, /<article class="usage-card is-dim" aria-label="Codex ?的用量"/);
  const kimi = html.slice(html.indexOf("Kimi 编程套餐"));
  assert.match(html, /<article class="usage-card is-dim" aria-label="Kimi 编程套餐的用量"/);
  assert.match(
    kimi,
    /usage-note usage-note--retry"><span class="usage-note__text"><span class="usage-note__mark">[^]*?ss-markbtn[^]*?<\/span>网络不通，无法读取额度<\/span>[^]*?>再试一次</,
  );
});

test("R9 预览与菜单栏同一份文字：两行叠放上下两行、按档位取字号，过期的那段变淡", () => {
  const html = render(MenuBarPreview, {
    menuBar: {
      segments: [
        {
          key: "agent:claude-code",
          brand: "claude-code",
          name: "Claude",
          lines: ["95%", "98%"],
          stale: true,
          stackedSize: "small",
        },
        {
          key: "agent:codex",
          brand: "codex",
          name: "Codex",
          lines: ["72%"],
          stale: false,
          stackedSize: "small",
        },
        {
          key: "provider:my-glm",
          brand: "",
          name: "公司 GLM",
          lines: ["40%"],
          stale: false,
          stackedSize: "small",
        },
      ],
    },
  });
  assert.match(
    html,
    /usage-preview__seg is-stale"[^]*is-stacked is-small"><span>95%<\/span><span>98%<\/span>/,
  );
  assert.match(html, /class="usage-preview__seg"[^]*usage-preview__nums"><span>72%<\/span>/);
  // 提供商没有标志：首字母方块取它的名字（#326，同菜单栏），不是预设 id
  assert.match(html, /ss-mark__box[^]*公[^]*<span>40%<\/span>/);
  assert.doesNotMatch(html, /title=/, "没有悬停提示（点一下就出面板）");
});

// ===== 推入页「菜单栏显示用量」（#353，画板第 14 版布局 v2） =====

/// Claude（三个窗口）与 Codex（一个窗口）的读数，窗口带键
const claudeItem = (patch: Partial<UsageItemView> = {}) =>
  usageItem("claude-code", {
    windows: [
      windowRow({ key: "session", label: "5 小时" }),
      windowRow({ key: "weekly", label: "本周" }),
      windowRow({ key: "model:Fable", label: "本周 · Fable" }),
    ],
    ...patch,
  });
const codexItem = () =>
  usageItem("codex", { windows: [windowRow({ key: "weekly", label: "本周" })] });
const pushedView = (overrides: Partial<UsageView> = {}) =>
  view({ items: [claudeItem(), codexItem()], sideBySideAllowed: false, ...overrides });
/// 推入页里一家的那一节
const itemSection = (html: string, name: string) => {
  const at = html.indexOf(`usage-mbpage__item" aria-label="${name}"`);
  assert.ok(at >= 0, `没有「${name}」一节`);
  const next = html.indexOf("usage-mbpage__item", at + 30);
  return html.slice(at, next < 0 ? undefined : next);
};

test("推入页固定行：左边小样（关着时调淡），右端「刷新」自动 ｜ 打开时 ｜ 5 / 10 / 15 分钟；长说明拆进「自动」「打开时」的提示框", () => {
  const html = render(MenuBarSettings, { view: pushedView(), onChange: () => undefined });
  const bar = html.slice(html.indexOf("usage-mbpage__bar"), html.indexOf("usage-mbpage__fade"));
  assert.match(bar, /usage-mbpage__preview"><span class="usage-preview">/);
  assert.match(
    bar,
    /usage-mbpage__rlabel" aria-hidden="true">刷新<[^]*?aria-label="刷新"[^]*?>自动<[^]*?按你看菜单的频率自动调快调慢，最慢 30 分钟一次；低电量时更慢[^]*?>打开时<[^]*?只在打开菜单时更新[^]*?>5 分钟<[^]*?>10 分钟<[^]*?>15 分钟</,
  );
  assert.doesNotMatch(html, />关<|>数字<|手动档|inert/);
  const off = render(MenuBarSettings, {
    view: pushedView({ settings: { ...view().settings, menuBarEnabled: false } }),
    onChange: () => undefined,
  });
  assert.match(off, /usage-mbpage__preview is-off"/);
});

test("推入页「显示哪些」：节名下一排胶囊（标志 + 名字），选中墨色；下一句「最多 2 项」", () => {
  const html = render(MenuBarSettings, { view: pushedView(), onChange: () => undefined });
  assert.match(html, /<h2 class="usage-page__secname">显示哪些<\/h2>/);
  assert.match(
    html,
    /usage-mbpage__chips" role="group" aria-label="显示哪些">(<span class="ss-tipwrap is-idle">)?<button type="button" class="ss-chip is-selected" aria-pressed="true">[^]*?Claude[^]*?ss-chip is-selected"[^]*?Codex/,
  );
  assert.match(html, /usage-mbpage__max">最多 2 项</);
});

test("推入页里余额类（#351）：节名右端灰字写「余额」，没有「显示」页签、不出设置行", () => {
  const ds = providerItem({
    key: "provider:ds",
    name: "DeepSeek",
    brand: "deepseek",
    balance: {
      label: "余额",
      amountText: "¥23.50",
      readingText: "¥23.50",
      detailText: null,
      level: "great",
    },
  });
  const v = pushedView({
    items: [codexItem(), ds],
    signedIn: ["agent:codex", "provider:ds"],
    settings: { ...pushedView().settings, items: ["agent:codex", "provider:ds"] },
  });
  const html = render(MenuBarSettings, { view: v, onChange: () => undefined });
  const item = itemSection(html, "DeepSeek");
  assert.match(item, /DeepSeek<\/h3><span class="usage-mbpage__ival">余额<\/span>/);
  assert.doesNotMatch(item, /ss-tabs|usage-mbpage__rowname/);
});

test("满 2 项：其余胶囊照常（不禁用、不变灰），按下当即说「最多显示 2 项，先取消一个」", () => {
  const v = pushedView({
    items: [claudeItem(), codexItem(), providerItem({ windows: [windowRow()] })],
    signedIn: ["agent:claude-code", "agent:codex", "provider:kimi-1"],
  });
  const html = render(MenuBarSettings, { view: v, onChange: () => undefined });
  const kimi = html.slice(
    html.lastIndexOf('<span class="ss-tipwrap', html.indexOf("Kimi 编程套餐")),
  );
  assert.match(
    kimi,
    /^<span class="ss-tipwrap is-explain"><button type="button" class="ss-chip" aria-pressed="false" aria-describedby="[^"]+">[^]*?Kimi 编程套餐[^]*?role="tooltip"[^>]*>最多显示 2 项，先取消一个</,
  );
  assert.doesNotMatch(kimi.slice(0, kimi.indexOf("</button>")), /disabled/);
});

test("每家一节（只列选中的，两列）：节名 ……「显示」；菜单栏上两项时没有「两个并排」；只有一个窗口的写窗口名、不出行", () => {
  const html = render(MenuBarSettings, { view: pushedView(), onChange: () => undefined });
  assert.match(
    html,
    /usage-mbpage__items"><section class="usage-mbpage__item" aria-label="Claude">[^]*<section class="usage-mbpage__item" aria-label="Codex">/,
  );
  const claude = itemSection(html, "Claude");
  assert.match(
    claude,
    /<h3 class="usage-mbpage__iname">[^]*?Claude<\/h3><nav class="ss-tabs ss-tabs--compact"[^>]*aria-label="Claude ?显示几个"[^]*?>一个<[^]*?>两行叠放</,
  );
  assert.doesNotMatch(claude, /两个并排/);
  // 一个 → 只有「窗口」一行，没选过时第一个窗口选中
  assert.match(
    claude,
    /usage-mbpage__rowname">窗口<[^]*?aria-label="Claude ?窗口"[^]*?aria-current="page">5 小时<[^]*?>本周<[^]*?>本周 · Fable</,
  );
  assert.doesNotMatch(claude, /自动|主窗口|第二窗口|>无</);
  const codex = itemSection(html, "Codex");
  assert.match(codex, /Codex<\/h3><span class="usage-mbpage__ival">本周<\/span>/);
  assert.doesNotMatch(codex, /ss-tabs|usage-mbpage__row/);
  // 只有一项时给「两个并排」
  const single = render(MenuBarSettings, {
    view: pushedView({
      sideBySideAllowed: true,
      settings: { ...view().settings, items: ["agent:claude-code"] },
    }),
    onChange: () => undefined,
  });
  assert.match(itemSection(single, "Claude"), />一个<[^]*?>两个并排<[^]*?>两行叠放</);
});

test("排法决定下面的行：并排 → 左边 / 右边（右边不列左边那个）；叠放 → 上一行 / 下一行 / 字号；页签组读屏名带家名与行名", () => {
  const settings = (stacked: boolean) => ({
    ...view().settings,
    items: ["agent:claude-code"],
    perItem: {
      "agent:claude-code": {
        primary: "session",
        secondary: "weekly",
        stacked,
        stackedSize: "small" as const,
      },
    },
  });
  const side = itemSection(
    render(MenuBarSettings, {
      view: pushedView({
        sideBySideAllowed: true,
        items: [claudeItem({ layout: "sideBySide" }), codexItem()],
        settings: settings(false),
      }),
      onChange: () => undefined,
    }),
    "Claude",
  );
  assert.match(side, /aria-current="page">两个并排</);
  assert.match(
    side,
    /rowname">左边<[^]*?aria-label="Claude ?左边"[^]*?aria-current="page">5 小时</,
  );
  const right = side.slice(side.indexOf('rowname">右边<'));
  assert.match(right, /aria-label="Claude ?右边"[^]*?aria-current="page">本周<[^]*?>本周 · Fable</);
  assert.doesNotMatch(right, />5 小时</);
  assert.doesNotMatch(side, /上一行|字号/);
  const stacked = itemSection(
    render(MenuBarSettings, {
      view: pushedView({
        items: [claudeItem({ layout: "stacked" }), codexItem()],
        settings: settings(true),
      }),
      onChange: () => undefined,
    }),
    "Claude",
  );
  assert.match(
    stacked,
    /rowname">上一行<[^]*?rowname">下一行<[^]*?rowname">字号<[^]*?aria-current="page">小<[^]*?>中<[^]*?>大</,
  );
  assert.doesNotMatch(stacked, /左边|右边/);
});

test("第三批 3A：剩余 / 已用、刷新、窗口、字号这几组分段是内容、原样显示（plain）——English 不被 Cap 整段转大写", async () => {
  const { setLocale } = await import("../src/i18n.ts");
  const stacked = view({
    settings: {
      ...view().settings,
      perItem: {
        "agent:claude-code": {
          primary: "session",
          secondary: "weekly",
          stacked: true,
          stackedSize: "medium",
        },
      },
    },
  });
  const tabs = (html: string) =>
    [...html.matchAll(/<nav class="ss-tabs[^]*?<\/nav>/g)].map((m) => m[0]);
  const all = () =>
    tabs(render(UsageModeTabs, { settings: stacked.settings, onChange: () => undefined })).concat(
      tabs(render(MenuBarSettings, { view: stacked, onChange: () => undefined })),
    );
  const zh = all();
  assert.ok(zh.length >= 5, "剩余 / 已用、刷新，每一项的主窗口、第二窗口、字号");
  for (const nav of zh) assert.doesNotMatch(nav, /ss-cap/);
  assert.match(zh[0], /aria-current="page">剩余<\/button>/);
  setLocale("en");
  try {
    const en = all();
    assert.match(en[0], />Remaining<\/button>/);
    assert.ok(en.some((nav) => />On open<\/button>/.test(nav)));
    assert.ok(en.some((nav) => />Small<\/button>[^]*>Medium<\/button>/.test(nav)));
    for (const nav of en) assert.doesNotMatch(nav, /ss-cap/);
  } finally {
    setLocale("zh-Hans");
  }
});

// ===== 「再试一次」（2026-10-03 产品负责人；原因行右端） =====

const failing = (overrides: Partial<UsageItemView> = {}, agent: UsageAgentId = "claude-code") =>
  usageItem(agent, {
    updatedText: "2 小时前更新",
    windows: [windowRow()],
    note: "Claude Code 没有回应",
    retry: true,
    ...overrides,
  });

test("原因行右端：后端说能再试才给「再试一次」；正在读取时换成「正在读取」；没有原因行就什么都不给", () => {
  assert.equal(usageNoteAction(failing(), false), "retry");
  assert.equal(usageNoteAction(failing(), true), "retrying");
  // 被限流、没有订阅额度、要登录、还没有读数：后端给 retry=false
  assert.equal(
    usageNoteAction(failing({ note: "被限流，约 5 分钟后再试", retry: false }), false),
    null,
  );
  assert.equal(usageNoteAction(failing({ note: "还没有读数", retry: false }), false), null);
  // 取到了（原因行没了）：正常画，不留「正在读取」
  assert.equal(usageNoteAction(failing({ note: null, retry: false }), true), null);
  assert.equal(usageNoteAction(failing({ note: null, retry: false }), false), null);
});

test("读数卡：能再试的原因行右端一颗紧凑默认键「再试一次」（上一次的读数照画、调淡）；不能再试的不给", () => {
  const html = render(UsageBody, {
    view: view({
      items: [failing(), failing({ note: "被限流，约 5 分钟后再试", retry: false }, "codex")],
    }),
    onChange: () => undefined,
    onRetry: () => undefined,
    retrying: () => false,
  });
  const now = section(html, "Agent");
  const claude = now.slice(now.indexOf("Claude"), now.indexOf("Codex"));
  assert.match(claude, />剩 93%</, "上一次的读数照画");
  assert.match(
    claude,
    /<p class="usage-note usage-note--retry"><span class="usage-note__text">Claude Code 没有回应<\/span><span class="ss-busyhost" data-busyslot=""><span class="ss-tipwrap is-idle"><button type="button" class="ss-btn ss-btn--compact">再试一次<\/button><\/span><\/span><\/p>/,
  );
  const codex = now.slice(now.indexOf("Codex"));
  assert.match(codex, /<p class="usage-note">被限流，约 5 分钟后再试<\/p>/);
  assert.doesNotMatch(codex, /再试一次/);
});

test("读数卡：正在读取时键锁住（再按不起作用，过了忙碌门槛换成刻度 +「正在读取」）", () => {
  const html = render(UsageBody, {
    view: view({ items: [failing()] }),
    onChange: () => undefined,
    onRetry: () => undefined,
    retrying: (agent: string) => agent === "agent:claude-code",
  });
  assert.match(
    html,
    /usage-note__text">Claude Code 没有回应<\/span><span class="ss-locked" data-busyslot="" aria-busy="true"><span class="ss-tipwrap is-idle"><button[^>]*>再试一次<\/button><\/span><\/span><\/p>/,
  );
});

test("「再试一次」三种语言", async () => {
  const { setLocale, t } = await import("../src/i18n.ts");
  try {
    for (const [lang, retry, retrying] of [
      ["zh-Hans", "再试一次", "正在读取"],
      ["zh-Hant", "再試一次", "正在讀取"],
      ["en", "Try again", "Reading"],
    ] as const) {
      setLocale(lang);
      assert.equal(t("usage.retry"), retry, lang);
      assert.equal(t("usage.retrying"), retrying, lang);
    }
  } finally {
    setLocale("zh-Hans");
  }
});

test("Chip refuseReason：没选的被拒（包层按下钉出原因、按钮不带点击）；选中的那颗照常可点（取消它就是腾位置）", async () => {
  const { Chip } = await import("../src/ui/Chip.tsx");
  const refused = render(Chip, { refuseReason: "最多显示 2 项，先取消一个", children: "Kimi" });
  assert.match(
    refused,
    /^<span class="ss-tipwrap is-explain"><button type="button" class="ss-chip" aria-pressed="false"/,
  );
  assert.doesNotMatch(refused, /disabled/);
  const selected = render(Chip, {
    selected: true,
    refuseReason: "最多显示 2 项，先取消一个",
    children: "Claude",
  });
  assert.doesNotMatch(selected, /is-explain|最多显示/);
  assert.match(selected, /ss-chip is-selected" aria-pressed="true"/);
});
