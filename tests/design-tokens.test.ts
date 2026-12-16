/// 规范与 token 不漂开（#349，2026-10-09 复盘：origin/main 上 tokens.css 落后于 DESIGN.md front-matter——
/// 页面名 20 + Condensed 对 22 Barlow、说明 13 对 14、小标 12 对 13、没有 ok / bad）。
/// front-matter 的 colors 与 typography 逐项对 tokens.css 浅色块里的同名变量：
/// 色 `name` ↔ `--name`（别名 `{colors.x}` 对 `var(--x)` 展开后的值）；字的一档 `name` ↔ `--size-name`、`--weight-name`、`--family-name`（首选字族），
/// 有 `--leading-name` 时再对行高
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

// 设计规范只在开发仓库里；公开仓库只有代码，没有它就跳过（同 hints.test.ts）
const DESIGN_URL = new URL("../docs/DESIGN.md", import.meta.url);
const skip = !existsSync(DESIGN_URL) && "没有 docs/DESIGN.md（公开仓库）";
const design = skip ? "" : readFileSync(DESIGN_URL, "utf8");
const css = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");

const front = design.slice(4, design.indexOf("\n---\n", 4));
/// front-matter 里一节（`colors:`、`typography:`）的各行，到下一个顶格键为止
function block(name: string): string[] {
  if (skip) return [];
  const at = front.indexOf(`\n${name}:\n`);
  assert.ok(at >= 0, `DESIGN.md front-matter 里没有 ${name}`);
  const rest = front.slice(at + name.length + 3).split("\n");
  const end = rest.findIndex((l) => /^\S/.test(l));
  return rest.slice(0, end < 0 ? rest.length : end).filter((l) => l.trim());
}

/// tokens.css 浅色块（深色块另有 tokens-contrast 管「深色重定义每一个」）里的变量，`var(--x)` 展开
const light = css.slice(0, css.indexOf("@media (prefers-color-scheme: dark)"));
const vars = new Map(
  [...light.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
);
function value(name: string): string | undefined {
  const v = vars.get(name);
  return v?.replace(/var\(--([a-z0-9-]+)\)/g, (_, n) => value(n) ?? "");
}
/// 字族栈里的首选字族（去引号）
const firstFamily = (stack: string) => stack.split(",")[0].trim().replace(/^"|"$/g, "");

/// 一行色是字面值 `"#rrggbb"`，或语义别名 `"{colors.x}"`（2026-10-09 起 `gauge-fill` 这类）：别名展开成 x 的值
const raw = new Map(
  block("colors").map((l) => {
    const m = l.match(/^\s+([a-z-]+):\s*"(#[0-9A-Fa-f]{6}|\{colors\.[a-z-]+\})"/);
    assert.ok(m, `认不出这一行色：${l}`);
    return [m[1], m[2]] as const;
  }),
);
const resolve = (v: string): string =>
  v.startsWith("{") ? resolve(raw.get(v.slice(8, -1)) ?? "") : v;
const colors = [...raw].map(([name, v]) => [name, resolve(v)] as const);

const levels = block("typography").map((l) => {
  const m = l.match(/^\s+([a-z-]+):\s*\{(.*)\}\s*$/);
  assert.ok(m, `认不出这一档字：${l}`);
  const field = (k: string) =>
    m[2]
      .match(new RegExp(`\\b${k}:\\s*("[^"]*"|[^,}]+)`))?.[1]
      .trim()
      .replace(/^"|"$/g, "");
  return {
    name: m[1],
    family: field("fontFamily"),
    size: field("fontSize"),
    weight: field("fontWeight"),
    leading: field("lineHeight"),
  };
});

test("front-matter 的每个色在 tokens.css 里有同名变量、同一个值", { skip }, () => {
  assert.ok(colors.length > 0);
  for (const [name, hex] of colors)
    assert.equal(value(name)?.toLowerCase(), hex.toLowerCase(), `--${name}`);
});

test(
  "front-matter 的每一档字在 tokens.css 里字号、字重、首选字族一致；有行高变量的行高也一致",
  { skip },
  () => {
    assert.ok(levels.length > 0);
    for (const l of levels) {
      assert.equal(value(`size-${l.name}`), l.size, `--size-${l.name}`);
      assert.equal(value(`weight-${l.name}`), l.weight, `--weight-${l.name}`);
      assert.ok(l.family, `${l.name} 没写 fontFamily`);
      assert.equal(
        firstFamily(value(`family-${l.name}`) ?? ""),
        firstFamily(l.family!),
        `--family-${l.name}`,
      );
      if (vars.has(`leading-${l.name}`))
        assert.equal(value(`leading-${l.name}`), l.leading, `--leading-${l.name}`);
    }
  },
);
