import { test } from "node:test";
import assert from "node:assert/strict";
import { addFlash, cellFlash, dropExpired, dropKeys, staggerStep } from "../src/cellFlash.ts";

// DESIGN-components「格子记号 › 刚写入」（#427 审查）：按格合并、各自到点；错开整批封顶 300ms；弹回的格摘掉
const T = { ripple: 520, stagger: 25, staggerMax: 300 };

test("错开步长：一行不错开；行少时 25ms；行多时整批封顶 300ms", () => {
  assert.equal(staggerStep(1, 25, 300), 0);
  assert.equal(staggerStep(2, 25, 300), 25);
  assert.equal(staggerStep(13, 25, 300), 25);
  assert.equal(staggerStep(14, 25, 300), 300 / 13);
  assert.ok(Math.abs(staggerStep(200, 25, 300) * 199 - 300) < 1e-9);
  // 减少动态效果：全是 0
  assert.equal(staggerStep(200, 0, 0), 0);
});

test("200 行一批：最后一行 300ms 起播，约 300 + 520ms 内全部到点", () => {
  const keys = Array.from({ length: 200 }, (_, i) => `r${i}`);
  const rank = new Map(keys.map((k, i) => [k, i]));
  const m = addFlash(new Map(), cellFlash([keys, "linked"]).to, rank, 1000, T);
  assert.equal(m.get("r0")?.delay, 0);
  assert.ok(Math.abs((m.get("r199")?.delay ?? 0) - 300) < 1e-9);
  const last = Math.max(...[...m.values()].map((f) => f.until));
  assert.ok(last - 1000 <= 820 + 1e-9);
  assert.equal(dropExpired(m, 1000 + 821).size, 0);
});

test("按格合并：批量播到一半再点别的格，前一批不被截断，各自到点摘", () => {
  const batch = addFlash(
    new Map(),
    cellFlash([["a", "b", "c"], "missing"]).to,
    new Map([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]),
    0,
    T,
  );
  const merged = addFlash(batch, cellFlash([["x"], "linked"]).to, new Map([["x", 0]]), 200, T);
  assert.deepEqual([...merged.keys()].sort(), ["a", "b", "c", "x"]);
  assert.equal(merged.get("x")?.to, "linked");
  // a 在 520 到点、x 在 720 到点：530 时 a 摘掉，b、c、x 还在
  assert.deepEqual([...dropExpired(merged, 530).keys()].sort(), ["b", "c", "x"]);
});

test("一批里带每格写成后的样子；弹回的格摘掉，没有要摘的原样返回", () => {
  const f = cellFlash([["to"], "linked"], [["from"], "missing"]);
  assert.deepEqual(f.to, { to: "linked", from: "missing" });
  const m = addFlash(new Map(), f.to, new Map(), 0, T);
  assert.deepEqual([...dropKeys(m, [["from", "missing"]]).keys()], ["to"]);
  assert.equal(dropKeys(m, [["nope", "linked"]]), m);
});

test("快速反向再点会重播：旧名单里的弹回只摘仍在等旧样子的条目，新并进来的反向那一条留着", () => {
  // 点下加上（等 ●）；100ms 后反向再点：渲染时看到点是 ○、条目还在等 ● → 记成弹回 [a, linked]
  const first = addFlash(new Map(), cellFlash([["a"], "linked"]).to, new Map(), 0, T);
  // 同一轮里 layout effect 先把反向的一条并进来（等 ○），之后那份旧名单才去摘
  const again = addFlash(first, cellFlash([["a"], "missing"]).to, new Map(), 100, T);
  const after = dropKeys(again, [["a", "linked"]]);
  assert.equal(after, again);
  assert.equal(after.get("a")?.to, "missing");
  // 真弹回（写入失败，条目仍在等 ●）照样摘
  assert.equal(dropKeys(first, [["a", "linked"]]).size, 0);
});
