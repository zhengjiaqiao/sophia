/// 全局模型提供商页的纯逻辑（#252，画板第 3 屏）：行上的一行字、加完的提示条、「启用模型」浮层顶上那一句、
/// 名称规则（默认名、同名）、删除与取消启用的确认、浮层的搜索
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { ProviderPreset, ProviderRow } from "../src/types.ts";

const {
  addedLead,
  draftDirty,
  keyChecksNow,
  keyHintText,
  keyShapeText,
  saveBlocked,
  customNamePlaceholder,
  defaultNameFor,
  fetchDetail,
  fetchFailed,
  keyProblem,
  nameTakenText,
  providerSubline,
  removeConfirm,
} = await import("../src/providersView.ts");

const row = (over: Partial<ProviderRow> = {}): ProviderRow => ({
  id: "kimi",
  name: "Kimi",
  baseUrl: "https://api.moonshot.cn/v1",
  protocol: "chat",
  preset: "kimi",
  key: "set",
  keyProblem: null,
  total: 98,
  agents: ["codex", "claude", "workbuddy"],
  unreachable: null,
  unreachableDetail: null,
  keyInvalid: false,
  ...over,
});

const names: Record<string, string> = {
  codex: "Codex",
  claude: "Claude 桌面应用",
  workbuddy: "WorkBuddy",
};
const nameOf = (id: string) => names[id] ?? id;

test("行上第二行：地址 · 获取到 N 个模型；正在获取时说正在获取", () => {
  assert.equal(providerSubline(row()), "api.moonshot.cn/v1 · 获取到 98 个模型");
  assert.equal(providerSubline(row({ total: 0 })), "api.moonshot.cn/v1 · 获取到 0 个模型");
  assert.equal(providerSubline(row(), true), "api.moonshot.cn/v1 · 正在获取模型");
  // 获取失败：只写地址，旧的数不挂（灰面板说原因）
  assert.equal(providerSubline(row(), false, true), "api.moonshot.cn/v1");
  assert.equal(providerSubline(row(), true, true), "api.moonshot.cn/v1 · 正在获取模型");
});

test("加完一家的提示条：获取到几个就说几个；没拿到列表只说加上了", () => {
  assert.equal(addedLead({ name: "DeepSeek" }, 4), "已加上 DeepSeek，获取到 4 个模型");
  assert.equal(addedLead({ name: "我的中转" }, 2), "已加上「我的中转」，获取到 2 个模型");
  assert.equal(addedLead({ name: "DeepSeek" }, null), "已加上 DeepSeek");
});

test("拿不到列表的灰面板：后端记着原因，或刚才这一下失败了", () => {
  assert.equal(fetchFailed(row(), false), false);
  assert.equal(fetchFailed(row({ unreachable: "连不上" }), false), true);
  assert.equal(fetchFailed(row(), true), true);
});

// 走查 2026-10-08：API Key 不像 API Key（含空白、太短）时不拉列表，API Key 框下就地一句，保存禁用并说同一句
test("API Key 的形状：含空白或不到 8 位不像 API Key（同后端 keystore::validate_shape）；空着不说", () => {
  const said = "这看起来不是 API Key（含空白字符或太短）。请确认复制的是 API Key 本身，而不是命令";
  assert.equal(keyShapeText(""), null);
  assert.equal(keyShapeText("   "), null);
  assert.equal(keyShapeText("sk-1234"), said);
  assert.equal(keyShapeText("export KEY=sk-12345678"), said);
  assert.equal(keyShapeText(" sk-12345678 "), null);
});

// 产品负责人 2026-10-08：API Key 框那一句不边打边报。粘贴（一次进来多个字符）当即判断；手打等离开 API Key 框、或停手 0.4 秒
test("API Key 那一句什么时候判断：一次进来多个字符（粘贴、选中后粘贴替换）当即判断；逐个打、删字等一会儿", () => {
  assert.equal(keyChecksNow("", "export KEY=sk-1"), true);
  assert.equal(keyChecksNow("sk-aaaaaaaa", "sk-bbbbbbbb"), true, "选中整段后粘贴替换");
  assert.equal(keyChecksNow("sk-1", "sk-12"), false);
  assert.equal(keyChecksNow("", "s"), false);
  assert.equal(keyChecksNow("sk-123", "sk-12"), false, "删字");
  assert.equal(keyChecksNow("sk-123", ""), false);
});

test("API Key 框下那一句只说判断过的那一份：还在打（判断的是旧的）不说；保存键的禁用照旧实时", () => {
  const said = "这看起来不是 API Key（含空白字符或太短）。请确认复制的是 API Key 本身，而不是命令";
  assert.equal(keyHintText("sk-1234", "sk-123"), null);
  assert.equal(keyHintText("sk-1234", "sk-1234"), said);
  assert.equal(keyHintText("sk-12345678", "sk-12345678"), null);
  assert.equal(
    saveBlocked({ adding: true, baseUrl: "https://a", key: "sk-1234", taken: null }),
    said,
  );
});

test("弹窗里有没有没保存的改动：选了预设没动不算；填了 API Key、改了名称或地址算；编辑时对照原值", () => {
  const preset = {
    id: "deepseek",
    name: "DeepSeek",
    website: "",
    region: "cn",
    openai: { apiBase: "https://api.deepseek.com" },
    anthropic: null,
  } as unknown as ProviderPreset;
  const draft = { name: "DeepSeek", baseUrl: "https://api.deepseek.com", key: "" };
  assert.equal(draftDirty(null, null, { name: "", baseUrl: "", key: "" }), false);
  assert.equal(draftDirty(null, preset, draft), false);
  assert.equal(draftDirty(null, preset, { ...draft, key: "sk" }), true);
  assert.equal(draftDirty(null, preset, { ...draft, name: "DS" }), true);
  assert.equal(draftDirty(null, "custom", { name: "", baseUrl: "", key: "" }), false);
  assert.equal(draftDirty(null, "custom", { name: "", baseUrl: "https://r", key: "" }), true);
  const editing = row();
  const same = { name: editing.name, baseUrl: editing.baseUrl, key: "" };
  assert.equal(draftDirty(editing, "custom", same), false);
  assert.equal(draftDirty(editing, "custom", { ...same, key: "sk-new" }), true);
  assert.equal(draftDirty(editing, "custom", { ...same, baseUrl: "https://x" }), true);
  // 改了又改回原样（只差首尾空白、API Key 框打了又删光）不算改动：点遮罩、Esc 直接收起，不问
  assert.equal(
    draftDirty(editing, "custom", { ...same, name: ` ${editing.name} `, key: "  " }),
    false,
  );
});

test("保存按不了的原因：先填地址；添加时先粘贴 API Key；API Key 不像 API Key；同名", () => {
  assert.equal(saveBlocked({ adding: true, baseUrl: " ", key: "sk", taken: null }), "先填地址");
  const shape = "这看起来不是 API Key（含空白字符或太短）。请确认复制的是 API Key 本身，而不是命令";
  assert.equal(saveBlocked({ adding: true, baseUrl: "https://a", key: "sk", taken: null }), shape);
  // 编辑时 API Key 留空＝不改，可以保存；填了就得像 API Key
  assert.equal(saveBlocked({ adding: false, baseUrl: "https://a", key: "sk", taken: null }), shape);
  assert.equal(
    saveBlocked({ adding: true, baseUrl: "https://a", key: "sk-12345678", taken: null }),
    null,
  );
  assert.equal(
    saveBlocked({ adding: true, baseUrl: "https://a", key: "", taken: null }),
    "请先粘贴 API Key",
  );
  assert.equal(saveBlocked({ adding: false, baseUrl: "https://a", key: "", taken: null }), null);
  assert.equal(
    saveBlocked({
      adding: true,
      baseUrl: "https://a",
      key: "sk-12345678",
      taken: "已经有一家叫 Kimi 了，换个名字",
    }),
    "已经有一家叫 Kimi 了，换个名字",
  );
});

test("名称：自定义的不填取地址主体；同名不让保存", () => {
  assert.equal(defaultNameFor("https://relay.example.com/v1"), "relay");
  assert.equal(defaultNameFor("https://api.moonshot.cn/v1"), "moonshot");
  assert.equal(defaultNameFor("http://127.0.0.1:4000/v1"), "127.0.0.1");
  assert.equal(defaultNameFor("not a url"), null);
  assert.equal(
    customNamePlaceholder("https://relay.example.com/v1"),
    "比如：我的中转（不填就叫 relay）",
  );
  assert.equal(customNamePlaceholder(""), "比如：我的中转");
  const rows = [row(), row({ id: "relay", name: "我的中转" })];
  assert.equal(nameTakenText(rows, " kimi ", null), "已经有一家叫 Kimi 了，换个名字");
  assert.equal(nameTakenText(rows, "Kimi", "kimi"), null, "改自己的名字不算撞");
  assert.equal(nameTakenText(rows, "", null), null);
  // 名称空着时按默认名查
  assert.equal(
    nameTakenText([row({ id: "r", name: "relay" })], "", null, "https://relay.example.com/v1"),
    "已经有一家叫 relay 了，换个名字",
  );
});

test("删除确认：点名受影响的 agent，说清 API Key 一并删除且无法恢复", () => {
  assert.deepEqual(removeConfirm(row(), nameOf), {
    title: "删除 Kimi？",
    body: "Codex、Claude 桌面应用、WorkBuddy 选了它的模型，删除后会从中移除。它的 API Key 一并删除，无法恢复。",
  });
  // 只有一个 agent 时不再说「这几个」（中文没有单复数，用不带数量的写法）
  assert.equal(
    removeConfirm(row({ agents: ["codex"] }), nameOf).body,
    "Codex 选了它的模型，删除后会从中移除。它的 API Key 一并删除，无法恢复。",
  );
  assert.deepEqual(removeConfirm(row({ agents: [] }), nameOf), {
    title: "删除 Kimi？",
    body: "它的 API Key 一并删除，无法恢复。",
  });
});

// #447 U07-03：「!」里的原文以后端记下的为准（改完 API Key 保存后马上悬停，不再是上一次的）；后端没记下时才用刚才这一下的
test("拿不到列表的原文：后端记着的优先，没有时用刚才这一下的，再没有用后端那一句", () => {
  const stale = "GET …/models → 401 Unauthorized";
  const now = "GET …/models → 500 Internal Server Error";
  assert.equal(fetchDetail(row({ unreachable: "出了问题", unreachableDetail: now }), stale), now);
  assert.equal(fetchDetail(row({ unreachable: "出了问题" }), stale), stale);
  assert.equal(fetchDetail(row({ unreachable: "出了问题" })), "出了问题");
  assert.equal(fetchDetail(row()), undefined);
});

// #447 U07-02：API Key 无效那一行的「!」是详情键（停上去出原文卡、可复制）；后端没记原文时照旧是静态记号
test("API Key 无效：有原文时「!」是详情键，没有时是静态记号", async () => {
  const { render } = await import("./ui-render.ts");
  const { KeyProblemMark } = await import("../src/ProvidersPage.tsx");
  const live = render(KeyProblemMark, {
    text: "API Key 无效",
    detail: "GET …/models → 401 Unauthorized",
  });
  assert.match(live, /ss-markbtn[^]*API Key 无效/);
  assert.doesNotMatch(live, /401 Unauthorized/, "原文只在悬浮卡里");
  const bare = render(KeyProblemMark, { text: "API Key 无效", detail: null });
  assert.doesNotMatch(bare, /ss-markbtn/);
  assert.match(bare, /API Key 无效/);
  // ` · ` 不在这一块里：它是 inline-flex，打头的空格会被吞掉（#472：`获取到 4 个模型· ! API Key 无效`）
  assert.doesNotMatch(bare, /·/);
  const page = readFileSync(new URL("../src/ProvidersPage.tsx", import.meta.url), "utf8");
  // 第二行是 flex：点号后的空格写成不换行空格（普通空格在一段文字末尾会被吞）
  assert.match(page, /\{" ·\\u00a0"\}\s*<KeyProblemMark/);
});

// #472 Q2：没有 API Key、API Key 读不出接在第二行（同 `! API Key 无效`），不再起灰面板 + `编辑`
test("API Key 的问题都在第二行：没有 API Key、读不出、无效；正在获取时不说无效", () => {
  assert.deepEqual(keyProblem(row({ key: "missing" })), { text: "还没有 API Key", detail: null });
  assert.deepEqual(keyProblem(row({ key: "unreadable", keyProblemDetail: "errSecAuthFailed" })), {
    text: "API Key 不可用",
    detail: "errSecAuthFailed",
  });
  assert.deepEqual(
    keyProblem(row({ key: "unreadable", keyProblem: "钥匙串被锁住了", keyProblemDetail: null })),
    { text: "钥匙串被锁住了", detail: null },
  );
  const invalid = row({ keyInvalid: true, unreachableDetail: "401" });
  assert.deepEqual(keyProblem(invalid), { text: "API Key 无效", detail: "401" });
  assert.equal(keyProblem(invalid, true), null);
  assert.equal(keyProblem(row()), null);
  const page = readFileSync(new URL("../src/ProvidersPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /row\.key === "missing"/, "灰面板那一支已拿掉");
});

// #472：行下的灰面板占满列表宽（section 档）；列表行里的图标键读屏名带上这一家的名字
test("提供商页：行下灰面板是 section 档、图标键读屏名带名字、页面头到列表线 24", () => {
  const page = readFileSync(new URL("../src/ProvidersPage.tsx", import.meta.url), "utf8");
  assert.equal(page.match(/<NoticePanel\s+scope="section"/g)?.length, 3);
  assert.match(page, /label=\{t\("models\.providers\.editTitle", \{ name: row\.name \}\)\}/);
  assert.match(page, /label=\{t\("models\.providers\.removeRow", \{ name: row\.name \}\)\}/);
  const css = readFileSync(new URL("../src/ProvidersPage.css", import.meta.url), "utf8");
  assert.match(css, /\.providers__list \{\s*margin-top: var\(--space-xl\);/);
  const ui = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  assert.match(ui, /\.ss-listrow__notice \{[^}]*flex-direction: column;/);
});

// #652：页尾那句只在列表里至少有一家时出。静态渲染不跑副作用，停在读取中（rows 还是 null）
test("提供商页：读取中不出页尾端口那句", async () => {
  const { render } = await import("./ui-render.ts");
  const { ProvidersPage } = await import("../src/ProvidersPage.tsx");
  const html = render(ProvidersPage, { port: 47328, nameOf: (id: string) => id, onClose() {} });
  assert.match(html, /模型提供商/, "页面本身画出来了");
  assert.doesNotMatch(html, /providers__via|47328/);
});

// #447 U07-03：编辑弹窗保存后，这一家刚才那一下的失败作废（保存时已重新获取过）
test("保存一家后清掉这一家刚才的获取失败", () => {
  const page = readFileSync(new URL("../src/ProvidersPage.tsx", import.meta.url), "utf8");
  assert.match(page, /onSaved=\{\(next, info\) => \{[^]*?setFetchError\(/);
});

test("删除确认（英文）：一个 agent 用单数，两个、三个按英文列法写", async () => {
  const { setLocale } = await import("../src/i18n.ts");
  const en = (agents: string[]) => removeConfirm(row({ agents }), (id) => id).body;
  const tail = " Its API key will be deleted too. This can't be undone.";
  setLocale("en");
  try {
    assert.equal(en(["A"]), "A uses models from this provider. They'll be removed from A." + tail);
    assert.equal(
      en(["A", "B"]),
      "A and B use models from this provider. They'll be removed from those agents." + tail,
    );
    assert.equal(
      en(["A", "B", "C"]),
      "A, B, and C use models from this provider. They'll be removed from those agents." + tail,
    );
  } finally {
    setLocale("zh-Hans");
  }
});
