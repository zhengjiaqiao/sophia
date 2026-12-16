/// 首屏短片与三块演示共用的标志（website/src/demos/marks.ts，只此一份）：agent 标志与状态小脸的 path 都还在应用的源文件里，
/// 应用换了图形这里会提醒（官网不能直接引 .tsx）；托盘图标取自 assets/logo/tray.svg
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bigFace, tinyFace } from "../src/demos/heroArt.ts";
import { parseLogo } from "../src/demos/heroData.ts";
import {
  CLAUDE_PATH,
  CURSOR_PATHS,
  GEMINI_PATH,
  glyph,
  KNOT,
  trayGlyph,
} from "../src/demos/marks.ts";
import { faceSVG } from "../src/demos/usageView.ts";

const app = (p: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${p}`, import.meta.url)), "utf8");

test("agent 标志照抄 AgentIcon.tsx 的官方 path", () => {
  const src = app("ui/AgentIcon.tsx");
  for (const d of [KNOT, CLAUDE_PATH, ...CURSOR_PATHS, GEMINI_PATH])
    assert.ok(src.includes(d), d.slice(0, 40));
});

test("首屏短片的 agent 标志与三块演示是同一份", () => {
  assert.ok(glyph("codex").includes(KNOT));
  assert.ok(glyph("claude-code") === glyph("claude"));
  assert.ok(glyph("gemini-cli").includes(GEMINI_PATH));
});

test("状态小脸照抄 UsageFace.tsx：托盘小脸的 16 网格（用量区与首屏短片）、大脸的 20 网格五官", () => {
  const src = app("ui/UsageFace.tsx");
  const paths = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]!);
  for (const lv of ["full", "plenty", "half", "low", "last", "out"] as const)
    for (const svg of [faceSVG(lv, lv), tinyFace(lv)])
      for (const d of paths(svg)) assert.ok(src.includes(d), `${lv} ${d}`);
  // 大脸里只有湿痕与反光的星是官网自己的（应用的小脸没有动效）
  const own = /class="(trail|spark)[^"]*"/;
  for (const m of bigFace("t").matchAll(/<path ([^>]*)>/g))
    if (!own.test(m[1]!)) {
      const d = / d="([^"]+)"/.exec(m[1]!)![1]!;
      assert.ok(src.includes(d), `big ${d}`);
    }
});

test("托盘图标取自 assets/logo/tray.svg：两条路径、变换与重影透明度原样", () => {
  const raw = readFileSync(
    fileURLToPath(new URL("../../assets/logo/tray.svg", import.meta.url)),
    "utf8",
  );
  const out = trayGlyph(raw);
  const logo = parseLogo(raw);
  assert.equal(logo.paths.length, 2);
  for (const p of logo.paths) {
    assert.ok(out.includes(`d="${p.d}" transform="${p.transform}"`));
  }
  assert.ok(out.includes('fill-opacity="0.45"'));
  assert.ok(out.includes(`viewBox="${logo.viewBox}"`));
});
