import { test } from "node:test";
import assert from "node:assert/strict";

import { ORPHAN_KEY_PREFIX, orphanRows, orphanTotals } from "../src/orphanRows.ts";
import type { DomainPage, PlannedAction } from "../src/types.ts";

const target = (id: string, label: string) => ({
  id,
  label,
  path: `/t/${id}`,
  scope: { type: "global" as const, harnessId: id },
  exists: true,
  linkedWholeTo: null,
});

const broken = (targetId: string, name: string, pointedTo: string): PlannedAction => ({
  kind: "brokenLink",
  itemName: name,
  sourcePath: pointedTo,
  targetPath: `/t/${targetId}/${name}`,
  target: `/t/${targetId}`,
});

const page = (actions: PlannedAction[]): DomainPage => ({
  key: "global",
  label: "用户级",
  targets: [target("codex", "Codex"), target("cursor", "Cursor")],
  rows: [
    {
      sourceId: "/u",
      skill: "docx",
      own: true,
      cells: [
        {
          sourceId: "/u",
          skill: "docx",
          targetId: "codex",
          path: "/t/codex/docx",
          state: "broken",
          pointsTo: null,
        },
        {
          sourceId: "/u",
          skill: "docx",
          targetId: "cursor",
          path: "/t/cursor/docx",
          state: "missing",
          pointsTo: null,
        },
      ],
    },
  ],
  broken: actions,
});

test("孤链：落在某一行格上的失效链接不成行（那一格自己画虚线环、点一下重新链接）", () => {
  assert.deepEqual(orphanRows(page([broken("codex", "docx", "/u/docx")])), []);
});

test("孤链：没有对应行的失效链接照样成一行，清除动作原样带着", () => {
  const gone = broken("cursor", "old-skill", "/gone/old-skill");
  const rows = orphanRows(page([broken("codex", "docx", "/u/docx"), gone]));
  assert.deepEqual(rows, [
    {
      key: `${ORPHAN_KEY_PREFIX}old-skill`,
      skill: "old-skill",
      pointedTo: "/gone/old-skill",
      links: [{ targetId: "cursor", clear: gone }],
    },
  ]);
});

test("孤链：同一个名字在几个 agent 下各有一条，合成一行、各格各清各的", () => {
  const a = broken("codex", "old-skill", "/gone/old-skill");
  const b = broken("cursor", "old-skill", "/gone/old-skill");
  const rows = orphanRows(page([a, b]));
  assert.equal(rows.length, 1);
  assert.deepEqual(
    rows[0].links.map((l) => [l.targetId, l.clear]),
    [
      ["codex", a],
      ["cursor", b],
    ],
  );
});

test("孤链：找不到所在列的不硬塞进别的列", () => {
  const stray: PlannedAction = { ...broken("codex", "x", "/gone/x"), target: "/elsewhere" };
  assert.deepEqual(orphanRows(page([stray])), []);
});

// #487：失效链接在一个不是哪一列自己的、但有列读它的文件夹里（只显示 Cursor 时 Claude Code 的文件夹）：落在读它的每一列
test("孤链：在别家文件夹里的失效链接落在读那个文件夹的列上", () => {
  const p = page([broken("claude", "gone", "/x/gone")]);
  p.targets = [
    { ...target("codex", "Codex"), reads: ["/t/codex"] },
    { ...target("cursor", "Cursor"), reads: ["/t/cursor", "/t/claude"] },
  ];
  const rows = orphanRows(p);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    rows[0].links.map((l) => l.targetId),
    ["cursor"],
  );
});

// #487 二轮审查：两列都读那个文件夹时，同一条失效链接落在两格上，计数与「全部清除」只算一条
test("孤链：两列都读的文件夹里的一条失效链接，计数与清除按路径去重", () => {
  const p = page([broken("claude", "gone", "/x/gone")]);
  p.targets = [
    { ...target("codex", "Codex"), reads: ["/t/codex", "/t/claude"] },
    { ...target("cursor", "Cursor"), reads: ["/t/cursor", "/t/claude"] },
  ];
  const rows = orphanRows(p);
  assert.deepEqual(
    rows[0].links.map((l) => l.targetId),
    ["codex", "cursor"],
  );
  const totals = orphanTotals(rows);
  assert.equal(totals.links, 1);
  assert.deepEqual(
    totals.clears.map((c) => c.targetPath),
    ["/t/claude/gone"],
  );
});
