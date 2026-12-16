/// 撤销随提示条走（#509，src/undoLease.ts；DESIGN「撤销：再点一次能不能准确复原」）：带暂存的撤销，
/// 带 `撤销` 的那一窗在，撤销就在；那一窗真正消失就作废（后端收尾一次），之后撤销键与 ⌘Z 都撤不了
import assert from "node:assert/strict";
import test from "node:test";
import { undoLease } from "../src/undoLease.ts";

/// 手动的「等一拍」：`tick()` 时才跑卸下之后排着的检查
function lease() {
  const queued: Array<() => void> = [];
  let ended = 0;
  const l = undoLease(
    () => (ended += 1),
    (fn) => queued.push(fn),
  );
  return {
    l,
    ended: () => ended,
    tick: () => queued.splice(0).forEach((fn) => fn()),
  };
}

test("提示条消失（到点淡出、被关掉、被下一窗顶掉都是卸下）：撤销作废、收尾一次，之后 ⌘Z 撤不了", () => {
  const { l, ended, tick } = lease();
  l.show();
  assert.equal(l.live, true);
  l.hide();
  assert.equal(ended(), 0, "等一拍再定");
  tick();
  assert.equal(ended(), 1);
  assert.equal(l.live, false);
  assert.equal(l.take(), false, "消失之后撤销键、⌘Z 都撤不了");
  l.end();
  tick();
  assert.equal(ended(), 1, "只收尾一次");
});

test("悬停 / 焦点停表期间提示条一直挂着：撤销照旧在，撤了之后再卸下不收尾", () => {
  const { l, ended, tick } = lease();
  l.show();
  tick();
  assert.equal(l.live, true);
  assert.equal(l.take(), true);
  assert.equal(l.take(), false, "撤一次就没了");
  l.hide();
  tick();
  assert.equal(ended(), 0, "撤过的不交给后端收尾");
});

test("卸下又挂上（开发版 StrictMode、同一窗换位置重挂）不算消失", () => {
  const { l, ended, tick } = lease();
  l.show();
  l.hide();
  l.show();
  tick();
  assert.equal(ended(), 0);
  assert.equal(l.live, true);
  l.hide();
  tick();
  assert.equal(ended(), 1);
});

test("一直没挂上提示条（结果出来时页面已切走）：过一阵作废，不留到退出", () => {
  const { l, ended, tick } = lease();
  tick();
  assert.equal(ended(), 1);
  assert.equal(l.take(), false);
});

test("结果没挂成提示条：直接作废", () => {
  const { l, ended } = lease();
  l.end();
  assert.equal(ended(), 1);
  assert.equal(l.take(), false);
});
