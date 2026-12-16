import assert from "node:assert/strict";
import test from "node:test";
import { render } from "./ui-render.ts";
import { mergeSkillPages, skillCount } from "../src/skillsView.ts";
import type { DomainPage, Target } from "../src/types.ts";

/// 失效链接不算 skill（#421，产品负责人 2026-10-09）：孤链行照旧在矩阵里成一行、点格清除，
/// 但不计入新手提示条「找到 N 个 skill」，也不计入列头 `名称 N`；两数同源（`skillCount`）

const { default: DomainView } = await import("../src/DomainView.tsx");

const target = (h: string, label: string): Target => ({
  id: h,
  label,
  path: `/h/.${h}/skills`,
  scope: { type: "global", harnessId: h },
  exists: true,
  linkedWholeTo: null,
});
const targets = [target("claude-code", "Claude Code"), target("codex", "Codex")];
const row = (skill: string) => ({
  sourceId: "/u",
  skill,
  own: false,
  cells: targets.map((t) => ({
    sourceId: "/u",
    skill,
    targetId: t.id,
    path: `${t.path}/${skill}`,
    state: "linked" as const,
    pointsTo: `/u/${skill}`,
  })),
});
// 两个真实的 skill + 一条没有对应行的失效链接（夹具里的 ghost-skill）
const page: DomainPage = {
  key: "global",
  label: "用户级",
  targets,
  rows: [row("docx"), row("pdf")],
  broken: [
    {
      kind: "brokenLink",
      itemName: "ghost-skill",
      sourcePath: "/gone/ghost-skill",
      targetPath: "/h/.codex/skills/ghost-skill",
      target: "/h/.codex/skills",
    },
  ],
};
const view = mergeSkillPages([page]);

test("孤链存在时：提示条的数与列头 `名称 N` 相等，都不含孤链；孤链行照旧显示、格可点清除", () => {
  assert.equal(view.orphans.length, 1);
  const html = render(DomainView, {
    overview: { domains: [], sources: [] },
    view,
    rows: view.rows,
    emptyText: "",
    stateOf: (_r: unknown, a: string) => a,
    hiddenRows: new Set<string>(),
    dupReadout: new Map<string, string>(),
    onDupHover: () => undefined,
    onKeepThis: () => undefined,
    orphans: view.orphans,
    onClearOrphan: () => undefined,
    filterText: "",
    onFilterText: () => undefined,
    onClearFilter: () => undefined,
    onReveal: () => undefined,
    onCopyPath: () => undefined,
    onManageSources: () => undefined,
    selected: new Set<string>(),
    onSelectionChange: () => undefined,
    onCell: () => undefined,
    onBatch: () => undefined,
    onUndo: () => undefined,
    canUndo: false,
    shortcuts: false,
  });
  const header = Number(/class="mx-namecount">(\d+)</.exec(html)?.[1]);
  // 提示条用的数（SkillsTab 的 hintCtx.skills）
  const hint = skillCount(view.rows, new Set());
  assert.equal(header, 2);
  assert.equal(hint, header);
  // 孤链行还在，Codex 那一格是可点的失效格
  assert.match(html, /ghost-skill/);
  assert.match(html, /aria-label="ghost-skill · Codex：[^"]*"/);
});

test("`skillCount`：「只留这份」挂起时藏起来的行不算（同表里不出现）", () => {
  const hidden = new Set([`global|/u|pdf`]);
  assert.equal(skillCount(view.rows, hidden), 1);
});
