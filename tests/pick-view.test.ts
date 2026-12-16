import assert from "node:assert/strict";
import test from "node:test";
import { setLocale, t } from "../src/i18n.ts";
import {
  ALL_SCOPE,
  PICK_CAP,
  agentInstalled,
  atCap,
  blockedText,
  canSort,
  canType,
  capText,
  chipDropIndex,
  nearestChip,
  clampOrigin,
  fixedCount,
  groupName,
  landedCount,
  listCounts,
  moveBy,
  moveChip,
  moveTo,
  officialOnHold,
  rowTicked,
  noMatchText,
  noProviders,
  pickButtonLabel,
  typedFailedText,
  pickCounts,
  pickOptimistic,
  pickedCountText,
  positionText,
  reorderOptimistic,
  scopeGroups,
  scopeItems,
  searchLabel,
  sortHint,
  thirdPartyCount,
  unpicksLast,
} from "../src/pickView.ts";
import type { AgentModels, PickGroup, PickedModel } from "../src/types.ts";
import { CLAUDE_OFF, NO_MODELS, gatewayFixture, picked } from "./gateway-fixture.ts";

// 模型页一层与两栏的选模型浮层的纯逻辑（#259；2026-10-08 spec models-rework R5、R7、R8，画板第 46 版）：
// 按钮上的字、第二行计数、左栏的各项与计数、右栏的范围与搜索、置灰原因、空态、上限、勾选与排序的乐观更新

const group = (
  provider: string,
  name: string,
  ids: string[],
  blocked: PickGroup["blocked"] = null,
  unreachable: string | null = null,
): PickGroup => ({
  provider,
  name,
  preset: null,
  baseUrl: "",
  blocked,
  unreachable,
  unreachableDetail: null,
  keyInvalid: false,
  models: ids.map((id) => ({
    ref: { provider, model: id },
    displayName: id,
    contextWindow: null,
    picked: false,
  })),
});

const fixedItem = (name: string): PickedModel => ({
  ref: { provider: "@official", model: name },
  displayName: name,
  providerName: "",
  fixed: true,
});

test("行尾按钮：一个没选 `选模型`，否则 `已选 N 个模型`（官方模型也算）", () => {
  assert.equal(pickButtonLabel(NO_MODELS), "选模型");
  assert.equal(pickButtonLabel(picked("官方/gpt-6", "Kimi/k2")), "已选 2 个模型");
  assert.equal(pickButtonLabel(picked("Kimi/k2")), "已选 1 个模型");
  // 只有官方模型：还是「选模型」（第二行写 `官方 N`）
  assert.equal(pickButtonLabel(picked("官方/gpt-6", "官方/gpt-5")), "选模型");
});

test("第二行计数：按提供商、按「已选」里第一次出现的先后，官方算一组 `官方 2 · Kimi 2 · DeepSeek 1`；一个没选为 null", () => {
  const five = picked("Kimi/k2", "官方/gpt-6", "Kimi/kfc", "官方/mini", "DeepSeek/v4");
  assert.equal(pickCounts(five.picked), "Kimi 2 · 官方 2 · DeepSeek 1");
  assert.equal(pickCounts([]), null);
  assert.equal(thirdPartyCount(five), 3);
  assert.equal(thirdPartyCount(picked("官方/gpt-6")), 0);
});

// R5（2026-10-08 产品负责人改）：只选了官方也照写计数，同按钮上的「已选 N 个模型」；一个都没选才说还没选
test("第二行：选了第三方才按提供商计数（官方也算）；只有官方、一个都没选都写 `还没选第三方模型`", () => {
  assert.equal(listCounts(picked("官方/gpt-6", "Kimi/k2")), "官方 1 · Kimi 1");
  assert.equal(listCounts(picked("官方/gpt-6", "官方/mini")), "还没选第三方模型");
  assert.equal(listCounts(NO_MODELS), "还没选第三方模型");
  const workbuddy: AgentModels = {
    ...picked("Kimi/k2"),
    picked: [fixedItem("Hunyuan"), fixedItem("GLM"), ...picked("Kimi/k2").picked],
  };
  assert.equal(listCounts(workbuddy), "官方 2 · Kimi 1", "自带的算官方");
});

test("已选区计数：`已选 N`，剩 5 个名额起 `已选 16 / 20`；上限 20 含官方，满了按下即说", () => {
  assert.equal(pickedCountText(5), "已选 5");
  assert.equal(pickedCountText(14), "已选 14");
  assert.equal(pickedCountText(15), "已选 15 / 20");
  assert.equal(pickedCountText(20), "已选 20 / 20");
  const full: AgentModels = {
    ...NO_MODELS,
    picked: Array.from({ length: PICK_CAP }, (_, i) => fixedItem(`m${i}`)),
  };
  assert.equal(atCap(full), true);
  assert.equal(atCap(picked("Kimi/a")), false);
  assert.equal(capText(), "最多选 20 个（含官方模型），先取消一个");
});

// 走查 2026-10-07 第 8 条：「加入」飞行中计数只扣掉已经在「已选」里、还没落地的那几枚
test("飞行中的计数：只扣「已选」里正在飞的，旧状态里还没有它就不扣", () => {
  const before = picked("DeepSeek/flash", "DeepSeek/pro", "QA/fake-a", "QA/fake-c");
  const after = picked("DeepSeek/flash", "DeepSeek/pro", "QA/fake-a", "QA/fake-c", "QA/fake-b");
  const flying = [{ provider: "qa", model: "fake-b" }];
  assert.equal(landedCount(after.picked, flying), 4, "飞着：先不加");
  assert.equal(landedCount(before.picked, flying), 4, "旧状态里还没有它：照实 4，不是 3");
  assert.equal(landedCount(after.picked, []), 5, "落地");
});

test("左栏：全部、官方、各家；数的是这一家列出的模型总数（0 也写、全部不写），拿不到列表的带 `!`", () => {
  const m: AgentModels = {
    ...picked("官方/gpt-6", "Kimi/a", "Kimi/b"),
    groups: [
      group("@official", "", ["gpt-6"]),
      group("kimi", "Kimi", ["a", "b", "c"]),
      group("mm", "MiniMax", [], null, "无法从这个地址获取模型列表"),
    ],
  };
  assert.deepEqual(
    scopeItems(m).map((s) => [s.id, s.name, s.total, s.failed]),
    [
      [ALL_SCOPE, "全部", null, false],
      ["@official", "官方", 1, false],
      ["kimi", "Kimi", 3, false],
      ["mm", "MiniMax", 0, true],
    ],
  );
  assert.equal(searchLabel(scopeItems(m)[0]), "搜索所有提供商的模型");
  assert.equal(searchLabel(scopeItems(m)[2]), "在 Kimi 里搜索");
});

test("右栏范围：全部下每家都列（拿不到列表的只有组头），搜索只留搜到的；单独一家只有那一组；按显示名与 id、不分大小写", () => {
  const groups = [
    group("@official", "", ["gpt-6", "gpt-6-mini"]),
    group("kimi", "Kimi", ["kimi-k2.6", "kimi-for-coding"]),
    group("packy", "PackyCode", ["claude-opus-5"], "protocol"),
    group("empty", "空的", []),
    group("mm", "MiniMax", [], null, "连不上"),
  ];
  const m: AgentModels = { picked: [], groups, providers: 4 };
  assert.deepEqual(
    scopeGroups(m, ALL_SCOPE, "").map((g) => g.provider),
    ["@official", "kimi", "packy", "mm"],
  );
  assert.deepEqual(
    scopeGroups(m, ALL_SCOPE, " KIMI ").map((g) => [g.provider, g.models.length]),
    [["kimi", 2]],
  );
  assert.deepEqual(
    scopeGroups(m, "kimi", "coding").map((g) => g.models.map((x) => x.ref.model)),
    [["kimi-for-coding"]],
  );
  assert.deepEqual(scopeGroups(m, "kimi", "glm")[0].models, [], "单独一家搜不到也给空组");
  assert.deepEqual(scopeGroups(m, "gone", ""), [], "选中的那一家不在了");
  assert.equal(noMatchText(scopeGroups(m, ALL_SCOPE, "glm-5.3"), "glm-5.3"), "没有找到「glm-5.3」");
  assert.equal(noMatchText(scopeGroups(m, ALL_SCOPE, "kimi"), "kimi"), null);
  assert.equal(noMatchText(scopeGroups(m, ALL_SCOPE, ""), ""), null);
  assert.equal(groupName(groups[0]), "官方");
  assert.equal(groupName(groups[1]), "Kimi");
  // `+ 填模型 id` 只在单独一家、能用、拿得到列表时
  assert.equal(canType(groups[1]), true);
  assert.equal(canType(groups[0]), false);
  assert.equal(canType(groups[2]), false);
  assert.equal(canType(groups[4]), false);
  assert.equal(canType(undefined), false);
  // API Key 无效的那一家列表照旧在、`+ 填模型 id` 照旧在（#446）：出口是去改 API Key，不是藏掉
  const keyBad = {
    ...group("kimi", "Kimi", ["k2"], null, "API Key 无效，请换一个 API Key"),
    keyInvalid: true,
  };
  assert.equal(canType(keyBad), true);
});

test("置灰组的原因：没登录 / 接第三方时官方用不了 / 它自己管 / 协议接不上，各一句、说的是这一行的名字", () => {
  assert.equal(
    blockedText("signedOut", "Codex"),
    "Codex 没登录 OpenAI，官方模型无法使用，登录后恢复之前选的",
  );
  assert.equal(
    blockedText("officialUnavailable", "Claude Desktop"),
    "接第三方模型时无法使用，关闭这一行的开关后恢复",
  );
  assert.equal(blockedText("readOnly", "WorkBuddy"), "由 WorkBuddy 自行管理，无法在这里修改");
  assert.equal(blockedText("protocol", "WorkBuddy"), "WorkBuddy 无法使用：它不支持这家的接口");
  // 名字以汉字收尾时不空格（走查 2026-10-08）
  assert.equal(
    blockedText("protocol", "Claude 桌面应用"),
    "Claude 桌面应用无法使用：它不支持这家的接口",
  );
});

test("一家提供商都没有：全部下官方组后面一句、不带键", () => {
  const m: AgentModels = { picked: [], groups: [group("@official", "", ["gpt-6"])], providers: 0 };
  assert.equal(noProviders(m), true);
  assert.equal(noProviders({ ...m, providers: 1 }), false);
  assert.equal(t("models.pick.noProviders"), "还没有模型提供商");
});

test("勾选先画：勾上追加到「已选」末尾、对应格打勾；取消拿掉；重复勾不重复加；取消最后一个第三方模型才算关掉", () => {
  const m: AgentModels = {
    picked: [
      {
        ref: { provider: "kimi", model: "a" },
        displayName: "a",
        providerName: "Kimi",
        fixed: false,
      },
    ],
    groups: [group("kimi", "Kimi", ["a", "b"])],
    providers: 1,
  };
  const b = { provider: "kimi", model: "b" };
  const on = pickOptimistic(m, b, true, { displayName: "b", providerName: "Kimi" });
  assert.deepEqual(
    on.picked.map((p) => [p.ref.model, p.fixed]),
    [
      ["a", false],
      ["b", false],
    ],
  );
  assert.equal(on.groups[0].models[1].picked, true);
  assert.equal(
    pickOptimistic(on, b, true, { displayName: "b", providerName: "Kimi" }).picked.length,
    2,
  );
  const off = pickOptimistic(on, b, false, { displayName: "b", providerName: "Kimi" });
  assert.deepEqual(
    off.picked.map((p) => p.ref.model),
    ["a"],
  );
  assert.equal(off.groups[0].models[1].picked, false);
  assert.equal(unpicksLast(on, b), false);
  assert.equal(unpicksLast(m, { provider: "kimi", model: "a" }), true);
  const withOfficial = picked("官方/gpt-6", "Kimi/a");
  assert.equal(
    unpicksLast(withOfficial, { provider: "kimi", model: "a" }),
    true,
    "只剩官方的也算关掉",
  );
  assert.equal(unpicksLast(withOfficial, { provider: "@official", model: "gpt-6" }), false);
});

test("「加入」的起飞点夹在列表的可见区里：滚出上沿的从上沿飞、滚出下沿的从下沿飞", () => {
  const view = { top: 100, bottom: 400 };
  assert.equal(clampOrigin({ left: 0, top: 50, width: 10, height: 32 }, view).top, 100);
  assert.equal(clampOrigin({ left: 0, top: 500, width: 10, height: 32 }, view).top, 368);
  assert.equal(clampOrigin({ left: 0, top: 200, width: 10, height: 32 }, view).top, 200);
});

// 评审 #18（#259）：英文的句子是正常的句子，不拿「; 」把两句拼起来
test("英文：浮层里的说明句不拿「; 」拼句", () => {
  try {
    setLocale("en");
    for (const key of [
      "models.pick.officialUnavailable",
      "models.pick.officialUnavailableNote",
      "models.pick.sortHintClaude",
      "models.providers.namePresetHint",
    ] as const) {
      assert.doesNotMatch(t(key, { agent: "Codex" }), /; /, key);
    }
  } finally {
    setLocale("zh-Hans");
  }
});

test("模型页列不列这一家：本机支持、且这个 agent 装了；还不知道为 null（不看设置）", () => {
  const g = gatewayFixture({
    supported: true,
    enabled: false,
    needsCodexRestart: false,
    router: { running: false, port: 47328, error: "" },
    codex: { version: "26.0", running: false, catalogVersion: "", drift: false },
    conflict: "",
    takeover: null,
    claude: CLAUDE_OFF,
  });
  assert.equal(agentInstalled(g, true, "codex"), true);
  assert.equal(agentInstalled(g, true, "claude"), false);
  assert.equal(agentInstalled(g, false, "codex"), false);
  assert.equal(agentInstalled(null, true, "codex"), null);
  assert.equal(agentInstalled(g, null, "codex"), null);
});

// ---- 排序（R7：已选区的模型片） ----

test("排序态那一句照各家的事实写；⇅ 少于 2 个能挪的就隐去（WorkBuddy 自带的不算）", () => {
  assert.equal(sortHint("codex"), "拖动调整顺序 · 新选的排在最后");
  assert.equal(sortHint("claude"), "拖动调整顺序 · 第一个是切过去时先用的模型");
  assert.equal(sortHint("workbuddy"), "自带的模型固定在最前，拖动调整后面的顺序");
  const one = picked("Kimi/a").picked;
  const fixedFour = ["Hunyuan", "GLM", "Kimi", "DeepSeek"].map(fixedItem);
  assert.equal(canSort(picked("Kimi/a", "Kimi/b").picked), true);
  assert.equal(canSort(one), false);
  assert.equal(canSort([...fixedFour, ...one]), false);
  assert.equal(fixedCount([...fixedFour, ...one]), 4);
});

test("⌥← / ⌥→：挪一格，返回新顺序与它的新位置；到头不动（null）；固定在最前的不动、别的也挪不到它们前面", () => {
  assert.deepEqual(moveBy(["a", "b", "c"], 1, -1), { list: ["b", "a", "c"], index: 0 });
  assert.deepEqual(moveBy(["a", "b", "c"], 1, 1), { list: ["a", "c", "b"], index: 2 });
  assert.equal(moveBy(["a", "b", "c"], 0, -1), null);
  assert.equal(moveBy(["a", "b", "c"], 2, 1), null);
  const list = ["F1", "F2", "a", "b"];
  assert.equal(moveChip(list, 2, -1, 2), null, "插不到固定的前面");
  assert.equal(moveChip(list, 1, 1, 2), null, "固定的不动");
  assert.deepEqual(moveChip(list, 2, 1, 2), { list: ["F1", "F2", "b", "a"], index: 3 });
});

test("拖动：指针在目标的左半插到它前面、右半插到后面（在去掉被拖那一颗的列表里数）；插不到固定的前面", () => {
  const keys = ["a", "b", "c", "d"];
  assert.equal(chipDropIndex(keys, "a", "c", false, 0), 1);
  assert.equal(chipDropIndex(keys, "a", "c", true, 0), 2);
  assert.equal(chipDropIndex(keys, "d", "a", false, 0), 0);
  assert.equal(chipDropIndex(keys, "d", "b", true, 0), 2);
  assert.equal(chipDropIndex(keys, "d", "zz", true, 0), null);
  // 前两颗固定：拖到第一颗左半也只落在第 3 位（下标 2）
  assert.equal(chipDropIndex(keys, "d", "a", false, 2), 2);
  assert.deepEqual(moveTo(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(moveTo(["a", "b", "c", "d"], 3, 1), ["a", "d", "b", "c"]);
  assert.deepEqual(moveTo(["a", "b"], 1, 1), ["a", "b"]);
});

test("读屏报位置：「第 2 个，共 5 个」", () => {
  assert.equal(positionText(1, 5), "第 2 个，共 5 个");
});

test("排序先画：「已选」按给的顺序排，给的里没有的原地不动（同后端）", () => {
  const m = picked("官方/gpt-6", "Kimi/a", "Kimi/b", "DeepSeek/c");
  const kimi = (model: string) => ({ provider: "kimi", model });
  const next = reorderOptimistic(m, [{ provider: "deepseek", model: "c" }, kimi("a"), kimi("b")]);
  assert.deepEqual(
    next.picked.map((p) => p.ref.model),
    ["gpt-6", "c", "a", "b"],
  );
  assert.equal(next.groups, m.groups, "分组不动");
});

test("填模型 id 试不通：按原因说一句（提示条），原文不进", () => {
  assert.equal(typedFailedText("model"), "这家没有这个模型 id，要填完整的 id");
  assert.equal(
    typedFailedText("model", "azure/gpt-4.1"),
    "这家没有这个模型 id，要填完整的 id，比如 azure/gpt-4.1",
  );
  assert.equal(typedFailedText("auth"), "这家的 API Key 无效");
  assert.equal(typedFailedText("network"), "无法连接这家模型提供商");
  assert.equal(typedFailedText("upstream"), "当前账号无法使用这个模型");
  // 别的原因（地址用不了、模型提供商出问题、额度用完）用后端那一句
  assert.equal(typedFailedText("upstream", null, "账户余额不足"), "账户余额不足");
  // 403（`forbidden`）：id 是对的、这个账号用不了，不说「没有这个模型 id」（#446）
  assert.equal(
    typedFailedText("forbidden", "azure/gpt-4.1", "当前账号无法使用这个模型"),
    "当前账号无法使用这个模型",
  );
});

test("nearestChip: 按拖着那一颗的中心找最近的一颗，同一行优先；左边插前、右边插后", () => {
  const row = (key: string, left: number, top: number) => ({
    key,
    left,
    top,
    width: 100,
    height: 26,
  });
  const boxes = [row("a", 0, 0), row("b", 110, 0), row("c", 0, 32)];
  assert.deepEqual(nearestChip(140, 13, boxes), { key: "b", after: false });
  assert.deepEqual(nearestChip(200, 13, boxes), { key: "b", after: true });
  // 行尾右边的空处：仍落在这一行最后一颗后面
  assert.deepEqual(nearestChip(400, 13, boxes), { key: "b", after: true });
  // 竖向距离加倍：偏到两行之间时落在同一行的那颗
  assert.deepEqual(nearestChip(60, 26, boxes), { key: "a", after: true });
  assert.equal(nearestChip(0, 0, []), null);
});

test("暂时用不了的官方模型（没登录）不勾、能用的照旧；别的置灰原因不动（#536）", () => {
  assert.equal(officialOnHold("signedOut"), true);
  assert.equal(officialOnHold("officialUnavailable"), true);
  assert.equal(rowTicked("officialUnavailable", true), false);
  for (const b of ["accountOnly", "readOnly", "protocol", null] as const) {
    assert.equal(officialOnHold(b), false, String(b));
  }
  assert.equal(rowTicked("signedOut", true), false);
  assert.equal(rowTicked(null, true), true);
  assert.equal(rowTicked(null, false), false);
  // WorkBuddy 自带的在「已选」里，列表里照旧勾着置灰
  assert.equal(rowTicked("readOnly", true), true);
});
