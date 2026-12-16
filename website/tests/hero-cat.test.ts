/// 静止帧里的猫（关 JS、减少动态，AC14）：拿片尾那只猫的骨架（client/catRig.ts）在构建时画一帧「从 H 后面探头」，
/// 写成矢量 SVG 放进字标里——同一只猫、同一个姿势，颜色跟着深浅走，不用位图。
import assert from "node:assert/strict";
import test from "node:test";
import { catStill, PEEK_LEDGE } from "../src/demos/catStill.ts";

test("只露出 H 顶边以上：裁切框的下沿就是 H 的顶边（字标 viewBox 单位）", () => {
  const c = catStill({ scale: 1, rim: 10, id: "a" });
  assert.match(
    c.markup,
    new RegExp(
      `<clipPath id="a-clip"><rect x="-10000" y="-10000" width="20000" height="${(10000 + PEEK_LEDGE).toFixed(2)}"`,
    ),
  );
  // 头顶在 H 顶边上面（探出头来），身子在下面（被裁掉）
  assert.ok(c.top < PEEK_LEDGE - 200, `top ${c.top}`);
  assert.ok(c.bottom > PEEK_LEDGE + 300, `bottom ${c.bottom}`);
});

test("横向落在 H 的上方（H 在 viewBox 的 1882–2318 一带）", () => {
  const c = catStill({ scale: 1, rim: 10, id: "a" });
  const mid = (c.left + c.right) / 2;
  assert.ok(mid > 1800 && mid < 2700, `mid ${mid}`);
});

test("窄屏的猫是 1.3 倍（字标小，原型同此）", () => {
  const a = catStill({ scale: 1, rim: 10, id: "a" });
  const b = catStill({ scale: 1.3, rim: 15, id: "b" });
  const h = (c: typeof a) => c.bottom - c.top;
  assert.ok(Math.abs(h(b) / h(a) - 1.3) < 0.02, `${h(b) / h(a)}`);
});

test("颜色不写死：身体、眼白、须子、轮廓光都用类名，样式里取 token（深浅跟着系统换）", () => {
  const { markup } = catStill({ scale: 1, rim: 10, id: "a" });
  assert.doesNotMatch(markup, /#[0-9a-f]{3,6}\b/i);
  for (const cls of ["cat-b", "cat-e", "cat-m", "cat-rim"]) assert.ok(markup.includes(cls), cls);
});

test("每次画出来都一样（构建结果稳定，不带随机）", () => {
  assert.equal(
    catStill({ scale: 1, rim: 10, id: "a" }).markup,
    catStill({ scale: 1, rim: 10, id: "a" }).markup,
  );
});

test("tail: false 不画骨架自己的尾巴（下载区的猫换成搭出箱外的那条），身子、头、眼睛照旧", () => {
  const withTail = catStill({ scale: 1, rim: 10, id: "a" }).markup;
  const noTail = catStill({ scale: 1, rim: 10, id: "a", tail: false }).markup;
  // 尾巴是唯一一条描边粗 0.085 个身高（916 × 0.085 = 77.86）的路径
  assert.match(withTail, /stroke-width="77.86"/);
  assert.doesNotMatch(noTail, /stroke-width="77.86"/);
  assert.equal(
    (noTail.match(/<path /g) ?? []).length,
    (withTail.match(/<path /g) ?? []).length - 1,
  );
  for (const cls of ["cat-b", "cat-e", "cat-m", "cat-rim"]) assert.ok(noTail.includes(cls), cls);
});
