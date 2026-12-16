/// 模型区的演示（website/src/demos/modelsDemo.ts）：选一家模型提供商 → 密钥自动填 → 每个 agent 一个开关 → 照实的结果句
import assert from "node:assert/strict";
import test from "node:test";
import presets from "../../crates/core/data/provider-presets.json" with { type: "json" };
import { BRAND_MARKS } from "../../src/ui/brandMarks.ts";
import {
  finalModels,
  initialModels,
  pickProvider,
  resultOf,
  rowView,
  toggleSwitch,
  togglePick,
  DEMO_OFFICIAL,
  type ModelAgent,
} from "../src/demos/modelsDemo.ts";
import { DEMO_OFFICIAL_MODELS, DEMO_PROVIDERS } from "../src/demos/modelsData.ts";
import { readFileSync } from "node:fs";

const AGENTS: ModelAgent[] = [
  { id: "codex", restart: true },
  { id: "claude", restart: true },
  { id: "workbuddy", restart: false },
];
const ids = AGENTS.map((a) => a.id);

test("示例提供商取自应用预设：名字、标志、模型都对得上", () => {
  assert.deepEqual(
    DEMO_PROVIDERS.map((p) => p.name),
    ["DeepSeek", "Kimi", "Zhipu GLM", "MiniMax"],
  );
  for (const p of DEMO_PROVIDERS) {
    const preset = presets.providers.find((x) => x.id === p.id)!;
    assert.ok(preset, p.id);
    assert.ok(preset.recommendedModels?.includes(p.model), `${p.id} ${p.model}`);
    assert.ok(BRAND_MARKS[p.brand], `${p.id} 的标志 ${p.brand}`);
    // 浮层里这家列出的就是预设的推荐模型，提示去勾的那个在里面
    assert.deepEqual(p.models, preset.recommendedModels);
  }
});

test("浮层里的官方模型照应用：个数与行的计数一致，WorkBuddy 自带的四个取自 picks.rs 的 official_preview", () => {
  for (const [id, n] of Object.entries(DEMO_OFFICIAL))
    assert.equal(DEMO_OFFICIAL_MODELS[id].names.length, n, id);
  const picks = readFileSync(
    new URL("../../crates/core/src/model_providers/picks.rs", import.meta.url),
    "utf8",
  );
  const wb = picks.slice(picks.indexOf('id: "workbuddy"'));
  const preview = wb
    .match(/official_preview: &\[([^\]]*)\]/)![1]
    .match(/"([^"]+)"/g)!
    .map((x) => x.slice(1, -1));
  assert.deepEqual(DEMO_OFFICIAL_MODELS.workbuddy.names, preview);
  assert.equal(DEMO_OFFICIAL_MODELS.workbuddy.fixed, true);
  const cl = picks.slice(picks.indexOf('id: "claude"'));
  const clPreview = cl.match(/official_preview: &\[([^\]]*)\]/)![1].match(/"([^"]+)"/g)!;
  assert.equal(DEMO_OFFICIAL_MODELS.claude.listed, clPreview.length);
});

test("开场：没选提供商，开关全关，每行写「还没选」、键写「选模型」，没有结果句", () => {
  const s = initialModels(ids);
  assert.equal(s.prov, null);
  for (const a of AGENTS) {
    const r = rowView(s, a);
    assert.deepEqual(r.counts, null);
    assert.equal(r.picked, null);
    assert.equal(r.checked, false);
    assert.equal(r.restartKey, false);
  }
  assert.deepEqual(resultOf(s, AGENTS), { kind: "none" });
});

test("没选模型时拨开关：按不动（blocked），先选提供商也一样——提供商不替任何 agent 选模型", () => {
  const a = toggleSwitch(initialModels(ids), "codex");
  assert.equal(a.blocked, true);
  assert.equal(a.state.on.codex, false);
  const s = pickProvider(initialModels(ids), "deepseek").state;
  for (const ag of AGENTS) {
    assert.deepEqual(rowView(s, ag).counts, null, `${ag.id} 还没选`);
    assert.equal(toggleSwitch(s, ag.id).blocked, true);
  }
});

const DS = { prov: "deepseek", model: "deepseek-v4-pro" };

test("每个 agent 自己选：勾了这一行按提供商计数（官方几个 · 这家几个），别的行不变；关着照样写计数", () => {
  let s = pickProvider(initialModels(ids), "deepseek").state;
  const t = togglePick(s, "codex", DS);
  assert.equal(t.added, true);
  s = t.state;
  assert.deepEqual(rowView(s, AGENTS[0]).counts, [
    { official: true, n: 2 },
    { provider: "deepseek", n: 1 },
  ]);
  assert.equal(rowView(s, AGENTS[0]).picked, 3);
  assert.deepEqual(rowView(s, AGENTS[1]).counts, null);
  // Claude 桌面应用的官方模型不进「已选」：只有这一家；WorkBuddy 自带 4 个
  s = togglePick(s, "claude", DS).state;
  assert.deepEqual(rowView(s, AGENTS[1]).counts, [{ provider: "deepseek", n: 1 }]);
  s = togglePick(s, "workbuddy", DS).state;
  assert.equal(rowView(s, AGENTS[2]).picked, 5);
  // 同一家勾两个：合成一组
  s = togglePick(s, "codex", { prov: "deepseek", model: "deepseek-flash" }).state;
  assert.deepEqual(rowView(s, AGENTS[0]).counts, [
    { official: true, n: 2 },
    { provider: "deepseek", n: 2 },
  ]);
});

test("开着时取消最后一个第三方模型＝关掉这一家；还有别的就照旧开着", () => {
  let s = pickProvider(initialModels(ids), "deepseek").state;
  s = togglePick(s, "codex", DS).state;
  s = togglePick(s, "codex", { prov: "deepseek", model: "deepseek-flash" }).state;
  s = toggleSwitch(s, "codex").state;
  s = togglePick(s, "codex", DS).state;
  assert.equal(s.on.codex, true);
  const t = togglePick(s, "codex", { prov: "deepseek", model: "deepseek-flash" });
  assert.equal(t.added, false);
  assert.equal(t.state.on.codex, false);
  assert.deepEqual(resultOf(t.state, AGENTS), { kind: "off" });
});

test("选同一家第二次：不算换（changed=false）；换一家：changed，第一次选是 first；已选的模型不丢", () => {
  const a = pickProvider(initialModels(ids), "kimi");
  assert.equal(a.first, true);
  assert.equal(a.changed, true);
  const b = pickProvider(a.state, "kimi");
  assert.equal(b.changed, false);
  const picked = togglePick(a.state, "codex", { prov: "kimi", model: "kimi-k3" }).state;
  const c = pickProvider(picked, "minimax");
  assert.equal(c.changed, true);
  assert.equal(c.first, false);
  assert.equal(c.state.prov, "minimax");
  assert.deepEqual(rowView(c.state, AGENTS[0]).counts, [
    { official: true, n: 2 },
    { provider: "kimi", n: 1 },
  ]);
});

const allPicked = () => {
  let s = pickProvider(initialModels(ids), "deepseek").state;
  for (const id of ids) s = togglePick(s, id, DS).state;
  return s;
};

test("拨开关：Codex、Claude 出「重启生效」，WorkBuddy 不出；结果句照实分两半", () => {
  let s = allPicked();
  s = toggleSwitch(s, "codex").state;
  assert.equal(rowView(s, AGENTS[0]).restartKey, true);
  assert.deepEqual(resultOf(s, AGENTS), { kind: "done", live: [], later: ["codex"] });
  s = toggleSwitch(s, "workbuddy").state;
  assert.equal(rowView(s, AGENTS[2]).restartKey, false);
  assert.deepEqual(resultOf(s, AGENTS), { kind: "done", live: ["workbuddy"], later: ["codex"] });
  s = toggleSwitch(s, "claude").state;
  assert.deepEqual(resultOf(s, AGENTS), {
    kind: "done",
    live: ["workbuddy"],
    later: ["codex", "claude"],
  });
});

test("动过又全关：「已改回官方模型」", () => {
  let s = allPicked();
  s = toggleSwitch(s, "workbuddy").state;
  s = toggleSwitch(s, "workbuddy").state;
  assert.deepEqual(resultOf(s, AGENTS), { kind: "off" });
});

test("终态（关 JS、减少动态）：第一家、每行都选了这家的一个模型、全开", () => {
  const s = finalModels(ids);
  assert.equal(s.prov, "deepseek");
  for (const id of ids) assert.deepEqual(s.picks[id], [DS]);
  assert.deepEqual(resultOf(s, AGENTS), {
    kind: "done",
    live: ["workbuddy"],
    later: ["codex", "claude"],
  });
});
