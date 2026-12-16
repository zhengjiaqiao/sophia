import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

/// #406：推入页的块名是节名（17 / 600、节下不画线，同设置页），一页里除节名外没有粗字
const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const rule = (css: string, selector: string) => {
  const m = css.match(new RegExp(`${selector.replace(/[.]/g, "\\.")} \\{([^}]*)\\}`));
  assert.ok(m, `缺少 ${selector}`);
  return m[1];
};

test("安装页的块名与存放位置页的范围名是节名：section 档、字本身不画线", () => {
  for (const [file, sel] of [
    ["market/install.css", ".install-block__name"],
    ["pages/ScopedSources.css", ".scopesrc__place"],
  ] as const) {
    const body = rule(read(file), sel);
    assert.match(body, /font-size: var\(--size-section\)/);
    assert.match(body, /font-weight: var\(--weight-section\)/);
    assert.doesNotMatch(body, /border/);
  }
  assert.doesNotMatch(read("market/InstallParts.tsx"), /SectionLabel/);
});

test("存放位置页的列标签（#640 起 `自动同步到`）与选择行的 `已选 N 个` 是 500，列标签 ink-mute、无线", () => {
  const col = rule(read("pages/ScopedSources.css"), ".scopesrc__tolabel");
  assert.match(col, /font-weight: var\(--weight-label\)/);
  assert.match(col, /color: var\(--ink-mute\)/);
  assert.doesNotMatch(col, /border/);
  assert.match(rule(read("Matrix.css"), ".mx-selcount"), /font-weight: 500/);
});
