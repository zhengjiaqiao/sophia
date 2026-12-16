/// 首屏短片里的事实都取自仓库数据（spec R4、#456「事实」）：名字球的提供商来自内置预设、广场卡片来自内置的热门快照、
/// 字标与托盘图标来自 assets/logo。这里测「取数」与原资产对得上。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import presets from "../../crates/core/data/provider-presets.json" with { type: "json" };
import skills from "../../crates/core/data/market/skills-popular.json" with { type: "json" };
import mcpBoard from "../../crates/core/data/market/mcp-board.json" with { type: "json" };
import { mcpCard, parseLogo, plazaCards, PLAZA_ROW, providerTiers } from "../src/demos/heroData.ts";

const logo = (name: string) =>
  readFileSync(new URL(`../../assets/logo/${name}`, import.meta.url), "utf8");

test("名字球：全部预设都在，一家一次；大字、中字的几家都是预设里真有的", () => {
  const t = providerTiers(presets.providers);
  assert.equal(t.all.length, presets.providers.length);
  assert.equal(new Set(t.all).size, t.all.length);
  assert.equal(t.near.length, 8);
  assert.equal(t.mid.length, 12);
  for (const n of [...t.near, ...t.mid]) assert.ok(t.all.includes(n), n);
  // 第 ② 拍点名接的三家
  for (const n of ["DeepSeek", "Kimi", "Zhipu GLM"]) assert.ok(t.near.includes(n), n);
});

test("广场卡片：名字与人数取自热门快照，MCP 写发布方；原型那一排的次序（skill、MCP 穿插）", () => {
  const cards = plazaCards(
    skills.skills,
    mcpBoard.servers.map((s) => mcpCard(s.server.name)),
  );
  assert.equal(cards.length, PLAZA_ROW.length);
  assert.deepEqual(cards[0], { kind: "skill", name: "find-skills", installs: 3764110 });
  assert.deepEqual(cards[1], { kind: "MCP", name: "context7", publisher: "upstash" });
  assert.ok(cards.some((c) => c.name === "frontend-design" && c.kind === "skill"));
});

test("广场卡片：快照里没有的名字直接跳过（快照重跑后不出假卡）", () => {
  const cards = plazaCards(
    [{ name: "tdd", installs: 5 }],
    [{ name: "github-mcp-server", publisher: "github" }],
  );
  assert.deepEqual(cards, [
    { kind: "skill", name: "tdd", installs: 5 },
    { kind: "MCP", name: "github-mcp-server", publisher: "github" },
  ]);
});

test("字标：从 assets/logo/wordmark.svg 拆出重影、S、重合处与 O P H I A 五个字母（路径与位置原样）", () => {
  const svg = logo("wordmark.svg");
  const w = parseLogo(svg);
  assert.equal(w.viewBox, "0 0 3304 916");
  assert.equal(w.paths.length, 8);
  const [ghost, s, ...rest] = w.paths;
  assert.equal(ghost!.transform, "translate(36.0 874.8266666666667) scale(1 -1)");
  assert.equal(s!.transform, "translate(215 808) scale(1 -1)");
  // 最后一条是裁在 S 里的重合处
  assert.equal(rest.at(-1)!.transform, ghost!.transform);
  assert.deepEqual(
    rest.slice(0, 5).map((p) => p.transform),
    [754, 1322, 1882, 2457, 2782].map((x) => `translate(${x} 808) scale(1 -1)`),
  );
  for (const p of w.paths) assert.ok(svg.includes(p.d));
});

test("托盘图标：从 assets/logo/tray.svg 取两条路径与重影透明度", () => {
  const t = parseLogo(logo("tray.svg"));
  assert.equal(t.viewBox, "0 0 705 705");
  assert.equal(t.paths.length, 2);
  assert.equal(t.paths[0]!.opacity, "0.45");
  assert.equal(t.paths[1]!.opacity, undefined);
});

test("mcpCard：卡上的名字与发布方同应用（#695）", () => {
  assert.deepEqual(mcpCard("io.github.upstash/context7"), {
    name: "context7",
    publisher: "upstash",
  });
  assert.deepEqual(mcpCard("microsoft/playwright-mcp"), {
    name: "playwright-mcp",
    publisher: "microsoft",
  });
  assert.deepEqual(mcpCard("com.notion/mcp"), { name: "notion-com-mcp", publisher: "notion.com" });
});
