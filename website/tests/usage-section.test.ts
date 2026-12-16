/// 用量区的演示（website/src/demos/usageDemo.ts）：「菜单栏显示用量」的设置 ↔ 菜单栏读数 + 托盘面板。
/// 规则照应用：最多 2 项；菜单栏上有两项时没有「两个并排」（选着并排的按叠放画，记着原来的选择）；字号只在两行叠放时有
import assert from "node:assert/strict";
import test from "node:test";
import {
  effMode,
  initialUsage,
  levelOf,
  menubar,
  setMode,
  setSize,
  tabsView,
  toggleItem,
  tray,
  hintAfter,
} from "../src/demos/usageDemo.ts";
import { faceOf } from "../src/demos/marks.ts";

test("开场：Claude、Codex 都选着，Claude 显示一个，提示指向「两行叠放」", () => {
  const s = initialUsage();
  assert.deepEqual(s.sel, ["claude", "codex"]);
  assert.deepEqual(menubar(s), [
    { id: "claude", lines: ["18%"], stacked: false },
    { id: "codex", lines: ["85%"], stacked: false },
  ]);
  assert.equal(hintAfter(s, null), "stack");
});

test("两项时没有「两个并排」，字号行不出；只剩 Claude 时有", () => {
  const s = initialUsage();
  assert.deepEqual(tabsView(s), { side: false, active: "one", size: false, claude: true });
  const only = toggleItem(s, "codex");
  assert.deepEqual(only.sel, ["claude"]);
  assert.equal(tabsView(only).side, true);
});

test("两个并排：一行写两个窗口；再加上 Codex 就按叠放画，拿掉又回到并排", () => {
  let s = setMode(toggleItem(initialUsage(), "codex"), "side");
  assert.deepEqual(menubar(s), [{ id: "claude", lines: ["5h 18% | 7d 46%"], stacked: false }]);
  s = toggleItem(s, "codex");
  assert.equal(effMode(s), "stack");
  assert.deepEqual(menubar(s)[0], { id: "claude", lines: ["5h 18%", "7d 46%"], stacked: true });
  assert.equal(tabsView(s).active, "stack");
  s = toggleItem(s, "codex");
  assert.equal(effMode(s), "side");
});

test("两行叠放：上下两行，字号默认小，提示接着指向字号「大」，点了大就不再提示", () => {
  let s = setMode(initialUsage(), "stack");
  assert.equal(tabsView(s).size, true);
  assert.equal(s.size, "small");
  assert.equal(hintAfter(s, "mode"), "large");
  s = setSize(s, "large");
  assert.equal(s.size, "large");
  assert.equal(hintAfter(s, "size"), null);
});

test("拿掉 Claude：Claude 那一节不可点，字号行收起；菜单栏、面板只剩 Codex", () => {
  const s = toggleItem(setMode(initialUsage(), "stack"), "claude");
  assert.deepEqual(tabsView(s), { side: true, active: "stack", size: false, claude: false });
  assert.deepEqual(menubar(s), [{ id: "codex", lines: ["85%"], stacked: false }]);
  assert.deepEqual(
    tray(s).map((b) => b.id),
    ["codex"],
  );
});

test("加回来的照页面先后排：Claude 在 Codex 前", () => {
  const s = toggleItem(toggleItem(initialUsage(), "claude"), "claude");
  assert.deepEqual(s.sel, ["claude", "codex"]);
});

test("额度档位照应用（按已用：<50 充裕、50–<70 够用、70–<100 快用完了、100 用尽）", () => {
  assert.equal(levelOf(85), "great");
  assert.equal(levelOf(51), "great");
  assert.equal(levelOf(50), "fine");
  assert.equal(levelOf(31), "fine");
  assert.equal(levelOf(30), "tight");
  assert.equal(levelOf(1), "tight");
  assert.equal(levelOf(0), "out");
});

test("小脸画哪一档照应用的六档（剩 > 80 墨镜、> 50 笑眯眼、> 30 圆点眼、> 10 竖眼、> 0 竖眼加汗、0 叉叉眼）", () => {
  assert.deepEqual([100, 81, 80, 51, 50, 31, 30, 11, 10, 1, 0.4, 0].map(faceOf), [
    "full",
    "full",
    "plenty",
    "plenty",
    "half",
    "half",
    "low",
    "low",
    "last",
    "last",
    "last",
    "out",
  ]);
  // 六档的边界都在四档里面：一档表情不会和读屏词、加粗说两样
  const within = {
    full: "great",
    plenty: "great",
    half: "fine",
    low: "tight",
    last: "tight",
    out: "out",
  };
  for (let r = 0; r <= 100; r += 0.5) assert.equal(levelOf(r), within[faceOf(r)], `剩 ${r}`);
});

test("面板：每个窗口一行，快用完了的加粗；剩余写百分比", () => {
  const [claude, codex] = tray(initialUsage());
  assert.deepEqual(
    claude.wins.map((w) => [w.win, w.rem, w.level, w.face, w.bold]),
    [
      ["session", 18, "tight", "low", true],
      ["weekly", 46, "fine", "half", false],
    ],
  );
  assert.deepEqual(
    codex.wins.map((w) => [w.win, w.rem, w.level, w.face, w.bold]),
    [["weekly", 85, "great", "full", false]],
  );
});
