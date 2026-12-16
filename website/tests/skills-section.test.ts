/// skill 与 MCP 区的演示（website/src/demos/skillsDemo.ts）：「发现」里装一个 → 矩阵新增一行、四个 agent 都加上；
/// 矩阵的格子照应用：○ 加上、● 移除、失效链接点一下重建、原件点了是删原件；撤销只有一级（#189）
import assert from "node:assert/strict";
import test from "node:test";
import {
  cellAt,
  clickCell,
  counts,
  deleteLosers,
  deleteOriginal,
  expire,
  initialSkills,
  install,
  linkCell,
  uninstall,
  undo,
} from "../src/demos/skillsDemo.ts";
import { deleteReasonText, verbText, type SkillsLabels } from "../src/demos/skillsView.ts";

test("开场的矩阵：四行，计数含这台电脑上行外的那些", () => {
  const s = initialSkills();
  assert.deepEqual(
    s.rows.map((r) => r.name),
    ["brainstorming", "code-review", "tdd", "playwright"],
  );
  assert.deepEqual(counts(s), { total: 20, cols: [18, 13, 8, 10] });
});

test("点 ○ 加上、点 ● 移除，计数跟着变", () => {
  let r = clickCell(initialSkills(), "code-review", 2);
  assert.equal(r.effect, "linked");
  assert.equal(cellAt(r.state, "code-review", 2), "linked");
  assert.deepEqual(counts(r.state).cols, [18, 13, 9, 10]);
  r = clickCell(r.state, "code-review", 0);
  assert.equal(r.effect, "removed");
  assert.equal(cellAt(r.state, "code-review", 0), "missing");
});

test("失效的链接点一下重新链接", () => {
  const r = clickCell(initialSkills(), "tdd", 1);
  assert.equal(r.effect, "fixed");
  assert.equal(cellAt(r.state, "tdd", 1), "linked");
});

test("点原件格：状态不变，交给删原件；链着它的列就是会失去它的", () => {
  const s0 = initialSkills();
  const r = clickCell(s0, "brainstorming", 0);
  assert.equal(r.effect, "original");
  assert.equal(r.state, s0);
  assert.deepEqual(deleteLosers(s0, "brainstorming"), [1, 3]);
  // 把两条链接都移除以后没有人会失去它：不弹框直接删
  let s = clickCell(s0, "brainstorming", 1).state;
  s = clickCell(s, "brainstorming", 3).state;
  assert.deepEqual(deleteLosers(s, "brainstorming"), []);
});

test("删原件：整行拿掉、计数跟着减；撤销整行回到原处，撤过就没有了", () => {
  const s = deleteOriginal(initialSkills(), "brainstorming");
  assert.deepEqual(
    s.rows.map((r) => r.name),
    ["code-review", "tdd", "playwright"],
  );
  assert.deepEqual(counts(s), { total: 19, cols: [17, 12, 8, 9] });
  const u = undo(s)!;
  assert.equal(u.undone.kind, "delete");
  assert.deepEqual(
    u.state.rows.map((r) => r.name),
    ["brainstorming", "code-review", "tdd", "playwright"],
  );
  assert.deepEqual(u.state, initialSkills());
  assert.equal(undo(u.state), null);
});

test("删原件的撤销随提示条走：提示条没了就作废；别的操作留下的不受影响", () => {
  const s = deleteOriginal(initialSkills(), "brainstorming");
  assert.equal(undo(expire(s, s.last!)), null);
  const after = clickCell(s, "tdd", 2).state;
  assert.equal(expire(after, s.last!), after);
  assert.notEqual(undo(after), null);
});

test("撤销只有一级：只撤最近一次，撤过就没有了", () => {
  let s = clickCell(initialSkills(), "code-review", 2).state;
  s = clickCell(s, "playwright", 0).state;
  const u = undo(s)!;
  assert.deepEqual(u.undone, { kind: "cell", row: "playwright", col: 0, prev: "linked" });
  assert.equal(cellAt(u.state, "code-review", 2), "linked");
  assert.equal(undo(u.state), null);
});

test("点一行已经不在的格子（正在收起）：什么也不做，不当成点原件", () => {
  const s = deleteOriginal(initialSkills(), "brainstorming");
  const r = clickCell(s, "brainstorming", 0);
  assert.equal(r.effect, "none");
  assert.equal(r.state, s);
});

test("修好失效链接之后没有可撤的（应用如此）", () => {
  let s = clickCell(initialSkills(), "code-review", 2).state;
  s = clickCell(s, "tdd", 1).state;
  assert.equal(undo(s), null);
});

const L = {
  lang: "zh-Hans",
  seps: { enum: "、", and: "和" },
  agents: [
    { id: "claude-code", name: "Claude Code" },
    { id: "codex", name: "Codex" },
    { id: "cursor", name: "Cursor" },
    { id: "gemini-cli", name: "Gemini CLI" },
  ],
  verb: { own: "原件在[[agent]]中 · 删除…" },
  verbOwnNow: "原件在[[agent]]中 · 删除",
  delLink: { one: "[[agents]]的软链接指向这里", other: "[[agents]]的软链接指向这里" },
  delLinkMany: {
    one: "[[agents]]等 [[count]] 个 agent 的软链接指向这里",
    other: "[[agents]]等 [[count]] 个 agent 的软链接指向这里",
  },
  delOne: { one: "[[reason]]，删除后将无法使用它。", other: "[[reason]]，删除后将无法使用它。" },
} as unknown as SkillsLabels;

test("确认框的原因句照应用：至多两家，再多写「A、B 等 N 个 agent」", () => {
  assert.equal(
    deleteReasonText(L, [1, 3]),
    "Codex 和 Gemini CLI 的软链接指向这里，删除后将无法使用它。",
  );
  assert.equal(deleteReasonText(L, [1]), "Codex 的软链接指向这里，删除后将无法使用它。");
  assert.equal(
    deleteReasonText(L, [1, 2, 3]),
    "Codex、Cursor 等 3 个 agent 的软链接指向这里，删除后将无法使用它。",
  );
});

test("原件格的悬停：有人会失去它带「…」（还要确认），没有就不带", () => {
  assert.equal(verbText(L, "own", 0, 2), "原件在 Claude Code 中 · 删除…");
  assert.equal(verbText(L, "own", 0, 0), "原件在 Claude Code 中 · 删除");
});

test("安装：矩阵顶上多一行（先未加上），四格依次加上；撤销安装整行拿掉", () => {
  let s = install(initialSkills(), "find-skills");
  assert.equal(s.rows[0].name, "find-skills");
  assert.deepEqual(s.rows[0].cells, ["missing", "missing", "missing", "missing"]);
  assert.equal(counts(s).total, 21);
  for (let i = 0; i < 4; i++) s = linkCell(s, "find-skills", i);
  assert.deepEqual(counts(s).cols, [19, 14, 9, 11]);
  s = clickCell(s, "find-skills", 2).state;
  s = uninstall(s, "find-skills");
  assert.equal(s.rows.length, 4);
  assert.deepEqual(counts(s), { total: 20, cols: [18, 13, 8, 10] });
  // 撤销记录里指向那一行的也一并丢掉
  assert.equal(undo(s), null);
});

test("安装也是最近一次可撤的：撤销整行拿掉；提示条没了就作废", () => {
  const s = install(initialSkills(), "grill-me");
  const u = undo(s)!;
  assert.equal(u.undone.kind, "install");
  assert.equal(u.state.rows.length, 4);
  assert.equal(undo(expire(s, s.last!)), null);
});

test("「发现」三张卡取自随包快照：真名、仓库、官方、装过的人（写法同应用）", async () => {
  const { POPULAR, installsText } = await import("../src/demos/skillsData.ts");
  assert.deepEqual(
    POPULAR.map((p) => [p.name, p.repo, p.official]),
    [
      ["find-skills", "vercel-labs/skills", true],
      ["grill-me", "mattpocock/skills", false],
      ["frontend-design", "anthropics/skills", true],
    ],
  );
  assert.equal(installsText("zh-Hans", 3_764_110), "376.4 万人安装过");
  assert.equal(installsText("zh-Hans", 812), "812 人安装过");
  assert.equal(installsText("zh-Hans", 1_000_000), "100 万人安装过");
  assert.equal(installsText("zh-Hant", 966_759), "96.7 萬人安裝過");
  assert.equal(installsText("en", 3_764_110), "3.8M installs");
});

test("同一个装两次不会多出两行", () => {
  const s = install(install(initialSkills(), "grill-me"), "grill-me");
  assert.equal(s.rows.filter((r) => r.name === "grill-me").length, 1);
});
