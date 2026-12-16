import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { changeGate } from "../src/shell/changeGate.ts";

/// 应用菜单「添加来源…」从设置 / MCP 等页按下时（#525）：命令在 SKILLS 页挂上那一拍才交到，
/// 页面里「换范围就清掉添加页」的 effect 在挂载时不能再跑一遍

test("changeGate：挂载那一拍不算变，同值不算变，换了值才算", () => {
  const gate = changeGate("all");
  assert.equal(gate("all"), false); // 挂载（StrictMode 下 effect 再跑一遍也一样）
  assert.equal(gate("all"), false);
  assert.equal(gate("user"), true);
  assert.equal(gate("user"), false);
  assert.equal(gate("all"), true);
});

test("SKILLS 页收起存放位置页的 effect 走闸，不在挂载时无条件收（菜单「添加 skill 文件夹…」刚把它打开）", () => {
  const src = readFileSync(new URL("../src/SkillsTab.tsx", import.meta.url), "utf8");
  const at = src.indexOf("closeManage();\n    setKeepPane(null)");
  assert.ok(at > 0, "找不到收起存放位置页的 effect");
  const head = src.slice(Math.max(0, at - 120), at);
  assert.match(head, /if \(!scopeGate\(scopeKey\)\) return;/);
});
