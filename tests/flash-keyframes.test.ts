import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// DESIGN-components「格子记号 › 刚写入」（#427，取代整格 120ms 反色闪）：加上时实心从中心长出来
// （260ms 弹簧）、○ 的细环 160ms 淡出、一块 ctl-edge 浅灰圆面涟漪 1 → 2.6 倍淡出（#461）；去掉时实心缩回、细环淡入。
// 这里钉住关键帧、时长与曲线，防止退化成默认 transition 或整格反色。
const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
const tokens = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");

function keyframes(name: string): string {
  const m = css.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `缺少 @keyframes ${name}`);
  return m[1];
}

function rule(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(`(?:^|\\n)${esc} \\{([^}]*)\\}`));
  assert.ok(m, `找不到规则 ${selector}`);
  return m[1];
}

test("实心从 0 长到 1、缩回从 1 到 0：只动 transform", () => {
  assert.match(
    keyframes("ss-fill-grow"),
    /from \{\s*transform: scale\(0\);\s*\}\s*to \{\s*transform: scale\(1\);/,
  );
  assert.match(
    keyframes("ss-fill-shrink"),
    /from \{\s*transform: scale\(1\);\s*\}\s*to \{\s*transform: scale\(0\);/,
  );
});

test("涟漪：从 1 倍、起始不透明度 --ripple-o 扩到 2.6 倍（10 → 26px）并淡出", () => {
  const body = keyframes("ss-fill-ripple");
  assert.match(body, /from \{\s*opacity: var\(--ripple-o\);\s*transform: scale\(1\);/);
  assert.match(body, /to \{\s*opacity: 0;\s*transform: scale\(2\.6\);/);
});

test("涟漪是 ctl-edge 圆面无描边；face 行 .6、勾选中的行（surface 底）.8", () => {
  const base = rule(".ss-dot__ripple");
  assert.match(base, /--ripple-o: 0\.6;/);
  assert.match(base, /fill: var\(--ctl-edge\);/);
  assert.match(base, /stroke: none;/);
  assert.match(rule(".ss-dot.is-in-checked-row .ss-dot__ripple"), /--ripple-o: 0\.8;/);
});

test("加上：实心用弹簧、细环与涟漪用机械缓动，都带上按行错开的延迟", () => {
  assert.match(
    rule("[data-flash] .ss-dot--linked .ss-dot__fill"),
    /animation: ss-fill-grow var\(--dur-fill\) var\(--spring-slide\) var\(--flash-delay, 0ms\) both;/,
  );
  assert.match(
    rule("[data-flash] .ss-dot--linked .ss-dot__ring"),
    /animation: ss-fill-ring-out var\(--dur-fill-ring\) var\(--ease-mech\) var\(--flash-delay, 0ms\) both;/,
  );
  assert.match(
    rule("[data-flash] .ss-dot--linked .ss-dot__ripple"),
    /animation: ss-fill-ripple var\(--dur-fill-ripple\) var\(--ease-mech\) var\(--flash-delay, 0ms\) forwards;/,
  );
});

test("去掉：只在上一个样子是 ● 时缩回、细环淡入，不出涟漪", () => {
  assert.match(
    rule('[data-flash] .ss-dot--missing[data-from="linked"] .ss-dot__fill'),
    /animation: ss-fill-shrink var\(--dur-fill\) var\(--spring-slide\)/,
  );
  assert.match(
    rule('[data-flash] .ss-dot--missing[data-from="linked"] .ss-dot__ring'),
    /animation: ss-fill-ring-in var\(--dur-fill-ring\) var\(--ease-mech\)/,
  );
  assert.doesNotMatch(css, /\.ss-dot--missing[^{]*\.ss-dot__ripple \{/);
});

test("时长 token：260 / 160 / 520 / 错开 25、封顶 300，减少动效时全置 0", () => {
  assert.match(tokens, /--dur-fill: 260ms;/);
  assert.match(tokens, /--dur-fill-stagger-max: 300ms;/);
  assert.match(tokens, /--dur-fill-ring: 160ms;/);
  assert.match(tokens, /--dur-fill-ripple: 520ms;/);
  assert.match(tokens, /--dur-fill-stagger: 25ms;/);
  const reduced = tokens.slice(tokens.indexOf("@media (prefers-reduced-motion: reduce)"));
  for (const name of [
    "--dur-fill",
    "--dur-fill-ring",
    "--dur-fill-ripple",
    "--dur-fill-stagger",
    "--dur-fill-stagger-max",
  ])
    assert.match(reduced, new RegExp(`${name}: 0ms;`), name);
});

test("减少动效：[data-flash] 下实心、细环、涟漪的动画用 !important 关掉（压得过更高特异性的播放规则）", () => {
  const at = css.indexOf("@media (prefers-reduced-motion: reduce)", css.indexOf("13.1 刚写入"));
  assert.ok(at > 0, "缺少 reduce 媒体查询");
  assert.match(
    css.slice(at),
    /\[data-flash\] \.ss-dot__fill,\s*\[data-flash\] \.ss-dot__ring,\s*\[data-flash\] \.ss-dot__ripple \{\s*animation: none !important;/,
  );
});

test("勾选行的涟漪 .8：StateDot 的 checkedRow 钩子，表格按行勾选状态传入；选择行的 SelDot 不挂", () => {
  const dot = readFileSync(new URL("../src/ui/StateDot.tsx", import.meta.url), "utf8");
  assert.match(dot, /if \(checkedRow\) classes\.push\("is-in-checked-row"\)/);
  const matrix = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  assert.match(matrix, /checkedRow=\{isSelected\}/);
  assert.doesNotMatch(css, /\.is-on-surface \.ss-dot__ripple/);
});
