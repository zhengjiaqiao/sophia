/// 下载区插图（demos/installArt.ts）：猫扒在线稿文件夹沿上、尾巴搭出箱外。期望值取自定稿原型
/// docs/specs/2026-10-09-website-features/install.html（55214256）构建出来的静止帧。
import assert from "node:assert/strict";
import test from "node:test";
import { brewSegments, stillCat, TAIL_STILL, tailD } from "../src/demos/installArt.ts";

// 原型静止帧里那条箱外的尾巴（tailD(0, 0, 4.5)）
const PROTO_TAIL =
  "M160.00 59.00L160.93 56.02L162.17 53.57L163.66 51.66L165.33 50.26L167.14 49.38L169.00 49.00L170.86 49.12L172.67 49.74L174.34 50.84L175.83 52.43L177.07 54.48L178.00 57.00L178.55 58.73L178.97 60.42L179.26 62.08L179.43 63.70L179.48 65.30L179.44 66.88L179.30 68.43L179.07 69.96L178.77 71.48L178.41 73.00L177.98 74.50L177.50 76.00L177.34 77.87L177.65 79.68L178.39 81.31L179.47 82.67L180.83 83.68L182.35 84.31L183.94 84.52L185.48 84.34L186.88 83.79L188.06 82.94L188.96 81.85L189.53 80.62L189.77 79.32L189.68 78.06L189.28 76.90L188.63 75.92L187.79 75.17L186.82 74.68";

test("静止帧的尾巴与定稿原型一模一样：从沿后面升起、翻过右上角、垂在右壁外、尾尖往外卷", () => {
  assert.equal(tailD(TAIL_STILL.a, TAIL_STILL.lift, TAIL_STILL.curl), PROTO_TAIL);
});

test("尾巴摆起来、随身子冒头时，根部跟着往上，末端仍在右壁（x 172）外面", () => {
  const pts = (d: string) =>
    d
      .slice(1)
      .split("L")
      .map((p) => p.split(" ").map(Number));
  for (const a of [-0.07, 0.07]) {
    const p = pts(tailD(a, 0, 4.5));
    assert.ok(
      p.slice(-19).every(([x]) => x > 172),
      `a=${a}`,
    );
  }
  assert.equal(pts(tailD(0, 4, 4.5))[0][1], 55);
});

test("静止帧的猫：不带骨架自己的尾巴，按原型的变换放到文件夹沿上（头心 x 122、沿 y 57、身高 80）", () => {
  const svg = stillCat();
  assert.ok(
    svg.startsWith(
      '<g class="cat-still" transform="translate(122 57) scale(0.08734) translate(-2122 -126.32)">',
    ),
    svg.slice(0, 120),
  );
  assert.doesNotMatch(svg, /stroke-width="77.86"/);
  assert.doesNotMatch(svg, /#[0-9a-f]{3,6}\b/i);
});

test("brew 命令在 tap 路径前分两段（很窄时在这里折行），拼回去就是原命令", () => {
  const cmd = "brew install --cask zhengjiaqiao/tap/sophia";
  assert.deepEqual(brewSegments(cmd), ["brew install --cask", "zhengjiaqiao/tap/sophia"]);
  assert.equal(brewSegments(cmd).join(" "), cmd);
});
