/// 三块演示在改窗口大小时怎么办（website/src/demos/layout.ts）：只有跨过版式断点（页面 980、舞台 520）才按新版式重画，
/// 同一档里宽度变了只重新摆位置，不丢访客点出来的状态
import assert from "node:assert/strict";
import test from "node:test";
import { demoLayout, onResize } from "../src/demos/layout.ts";

test("同一档里改宽度：只重新摆位置", () => {
  assert.equal(onResize(demoLayout(1440, 700), demoLayout(1280, 640)), "relayout");
  assert.equal(onResize(demoLayout(800, 600), demoLayout(700, 560)), "relayout");
});

test("页面宽跨过 980（两栏 ↔ 一栏）：按新版式重画", () => {
  assert.equal(onResize(demoLayout(1000, 560), demoLayout(980, 560)), "rebuild");
  assert.equal(onResize(demoLayout(980, 600), demoLayout(981, 600)), "rebuild");
});

test("舞台宽跨过 520（宽版 ↔ 窄版）：按新版式重画", () => {
  assert.equal(onResize(demoLayout(700, 521), demoLayout(700, 520)), "rebuild");
  assert.equal(onResize(demoLayout(500, 470), demoLayout(600, 568)), "rebuild");
});

test("断点本身归窄的一档（同样式里的 max-width: 980px / 520px）", () => {
  assert.equal(onResize(demoLayout(980, 520), demoLayout(700, 400)), "relayout");
});
