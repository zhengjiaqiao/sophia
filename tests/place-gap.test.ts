import assert from "node:assert/strict";
import test from "node:test";
import { render } from "./ui-render.ts";
import { mergeSkillPages } from "../src/skillsView.ts";
import type { DomainPage, Target } from "../src/types.ts";

/// 多位置的表里，这一行的位置没有这一列的 agent（产品负责人 2026-09-27：多出一种短横、悬停也没说明）：
/// 空着、悬停说原因（spec 2026-09-26-object-first-navigation AC16「空格且不可点」）

const { default: DomainView } = await import("../src/DomainView.tsx");

const target = (key: string, h: string, label: string): Target => ({
  id: key === "global" ? h : `${key}::${h}`,
  label,
  path: `/x/${h}`,
  scope:
    key === "global"
      ? { type: "global", harnessId: h }
      : { type: "project", project: "/p/CardBox", harnessId: h },
  exists: true,
  linkedWholeTo: null,
});
const CB = "project:/p/CardBox";
const page = (key: string, label: string, targets: Target[]): DomainPage => ({
  key,
  label,
  targets,
  rows: [
    {
      sourceId: "/u",
      skill: "pdf",
      own: false,
      cells: targets.map((t) => ({
        sourceId: "/u",
        skill: "pdf",
        targetId: t.id,
        path: `${t.path}/pdf`,
        state: "missing" as const,
        pointsTo: null,
      })),
    },
  ],
  broken: [],
});
const view = mergeSkillPages([
  page("global", "用户级", [
    target("global", "claude-code", "Claude Code"),
    target("global", "codex", "Codex"),
  ]),
  page(CB, "CardBox", [target(CB, "codex", "Codex")]),
]);

test("CardBox 没有 Claude Code 目标：那一格画 ⊘（与写不进去的同一个样子），读屏与提示框说「Claude Code 不读项目里的 skill」", () => {
  const html = render(DomainView, {
    overview: { domains: [], sources: [] },
    view,
    rows: view.rows,
    emptyText: "这几个生效范围里还没有 skill",
    stateOf: (_r: unknown, a: string) => a,
    hiddenRows: new Set<string>(),
    dupReadout: new Map<string, string>(),
    onDupHover: () => undefined,
    onKeepThis: () => undefined,
    orphans: [],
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
  assert.match(html, /aria-label="pdf · Claude Code：受阻。Claude Code 不读项目里的 skill"/);
  assert.match(html, /ss-dot--blocked/);
  assert.doesNotMatch(html, /ss-dot--none/);
});

/// #494：项目里 Trae 与 Trae CN 读同一个 `.trae/skills`（core 一个目标，`userColumns` 两列）：`全部` 下项目行在国际版、CN
/// 两列各画一格，动词点名两家，读屏名带上「这个项目里 Trae、Trae CN 都读 .trae/skills」
test("Trae 项目行的两格：同一个目标，动词 `加到 Trae、Trae CN`，说明两家都读 .trae/skills", () => {
  const trae: Target = {
    id: `${CB}::trae`,
    label: "Trae",
    path: "/p/CardBox/.trae/skills",
    scope: { type: "project", project: "/p/CardBox", harnessId: "trae" },
    exists: true,
    linkedWholeTo: null,
    readers: ["trae", "trae-cn"],
    userColumns: ["trae", "trae-cn"],
  };
  const spreadView = mergeSkillPages([
    page("global", "用户级", [
      target("global", "trae", "Trae"),
      target("global", "trae-cn", "Trae CN"),
    ]),
    page(CB, "CardBox", [trae]),
  ]);
  const html = render(DomainView, {
    overview: { domains: [], sources: [] },
    view: spreadView,
    rows: spreadView.rows,
    emptyText: "",
    stateOf: (_r: unknown, a: string) => a,
    hiddenRows: new Set<string>(),
    dupReadout: new Map<string, string>(),
    onDupHover: () => undefined,
    onKeepThis: () => undefined,
    orphans: [],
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
    productName: (id: string) => ({ trae: "Trae", "trae-cn": "Trae CN" })[id] ?? id,
  });
  const labels = html.match(/aria-label="pdf · [^"]*"/g) ?? [];
  // 项目行两格（国际版、CN 两列）说的是同一句；用户级的两格各说各的
  const both = labels.filter((l) =>
    /加到 Trae、Trae CN[^"]*这个项目里 Trae、Trae CN 都读 \.trae\/skills/.test(l),
  );
  assert.equal(both.length, 2, labels.join("\n"));
  assert.ok(
    labels.some((l) => /pdf · Trae CN：[^"]*加到 Trae CN(?!、)/.test(l)),
    labels.join("\n"),
  );
});
