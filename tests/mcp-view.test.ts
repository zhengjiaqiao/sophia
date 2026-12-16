import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  canSupplement,
  mcpDomainLabel,
  mcpDomains,
  pickChoices,
  pickDiffText,
  pickTip,
  pickTitle,
  sourceForMissing,
  sourceForMissingTarget,
  supplementSourcesForTarget,
} from "../src/mcpView.ts";
import type {
  McpCellState,
  McpDiff,
  McpEntry,
  McpLocation,
  McpOverview,
  McpUndoFileResult,
} from "../src/types.ts";
import { placeCount, rowsByPlace } from "../src/scopeView.ts";

const location = (id: string, domain = "global"): McpLocation => ({
  id,
  domain,
  label: id,
  harnessId: id,
  path: `/${id}`,
});

const entry = (
  sourceId: string,
  name: string,
  states: Record<string, McpCellState>,
  transport: McpEntry["transport"] = "stdio",
): McpEntry => ({
  sourceId,
  name,
  transport,
  reason: transport === "unsupported" ? "不支持" : null,
  cells: Object.entries(states).map(([targetId, state]) => ({ targetId, state, reason: null })),
});

const overview = (locations: McpLocation[], entries: McpEntry[] = []): McpOverview => ({
  locations,
  entries,
  issues: [],
});

test("域保留空项目、全局在前，并且项目绝不显示外域来源", () => {
  const result = mcpDomains(
    overview(
      [
        location("project-a", "project:/work/a"),
        location("global-a"),
        location("project-b", "project:/work/b"),
      ],
      [
        entry("global-a", "global-service", {
          "global-a": "own",
          "project-a": "missing",
          "project-b": "missing",
        }),
        entry("project-a", "a-service", {
          "global-a": "missing",
          "project-a": "own",
          "project-b": "missing",
        }),
      ],
    ),
  );

  assert.deepEqual(
    result.map((page) => page.key),
    ["global", "project:/work/a", "project:/work/b"],
  );
  assert.equal(result[0].label, "用户级");
  assert.equal(result[1].label, "项目 · a");
  assert.deepEqual(
    result[0].rows.map((row) => row.name),
    ["global-service"],
  );
  assert.deepEqual(
    result[1].rows.map((row) => row.name),
    ["a-service"],
  );
  assert.equal(result[2].rows.length, 0);
  assert.deepEqual(
    result[1].rows[0].entries[0].cells.map((cell) => cell.targetId),
    ["project-a"],
  );
});

test("隐藏的 Claude Project 位置不进入矩阵目标", () => {
  const result = mcpDomains(
    overview([
      location("claude-local"),
      { ...location("claude-project", "project:/work/a"), matrixHidden: true },
    ]),
  );

  assert.deepEqual(
    result.map((page) => page.targets.map((target) => target.id)),
    [["claude-local"], []],
  );
});

test("同名的域内等价副本合并为一行，保留两份来源并可补齐", () => {
  const result = mcpDomains(
    overview(
      [location("a"), location("b"), location("c")],
      [
        entry("a", "service", { a: "own", b: "equal", c: "missing" }),
        entry("b", "service", { a: "equal", b: "own", c: "missing" }),
      ],
    ),
  );

  assert.equal(result[0].rows.length, 1);
  assert.deepEqual(
    result[0].rows[0].entries.map((entry) => entry.sourceId),
    ["a", "b"],
  );
  assert.deepEqual(
    result[0].rows[0].entries[0].cells.map((cell) => cell.state),
    ["own", "equal", "missing"],
  );
  assert.equal(sourceForMissing(result[0].rows[0], result[0].targets)?.sourceId, "a");
});

test("同名冲突和多个可迁移的非等价来源保留在同一行且不擅自选来源", () => {
  const result = mcpDomains(
    overview(
      [location("a"), location("b"), location("c")],
      [
        entry("a", "conflict", { a: "own", b: "conflict", c: "missing" }),
        entry("b", "conflict", { a: "conflict", b: "own", c: "missing" }),
        entry("a", "uncertain", { a: "own", b: "unsupported", c: "missing" }),
        entry("b", "uncertain", { a: "unsupported", b: "own", c: "missing" }),
        entry("a", "unsupported", { a: "own", b: "unsupported", c: "missing" }, "unsupported"),
        entry("b", "unsupported", { a: "unsupported", b: "own", c: "missing" }, "unsupported"),
        entry("a", "mixed", { a: "own", b: "unsupported", c: "missing" }),
        entry("b", "mixed", { a: "unsupported", b: "own", c: "missing" }, "unsupported"),
      ],
    ),
  );

  assert.deepEqual(
    result[0].rows.map(
      (row) => `${row.name}:${row.entries.map((entry) => entry.sourceId).join(",")}`,
    ),
    ["conflict:a,b", "uncertain:a,b", "unsupported:a,b", "mixed:a,b"],
  );
  assert.equal(sourceForMissing(result[0].rows[0], result[0].targets), null);
  assert.equal(sourceForMissing(result[0].rows[1], result[0].targets), null);
  assert.equal(sourceForMissing(result[0].rows[3], result[0].targets)?.sourceId, "a");
});

test("动态或不支持的同名副本不阻止静态来源向缺失目标补齐", () => {
  const [page] = mcpDomains(
    overview(
      [location("claude"), location("codex"), location("cursor")],
      [
        entry(
          "claude",
          "comments",
          {
            claude: "own",
            codex: "unsupported",
            cursor: "missing",
          },
          "http",
        ),
        entry(
          "codex",
          "comments",
          {
            claude: "unsupported",
            codex: "own",
            cursor: "missing",
          },
          "unsupported",
        ),
      ],
    ),
  );
  const row = page.rows[0];

  assert.deepEqual(
    supplementSourcesForTarget(row, "cursor").map((candidate) => candidate.sourceId),
    ["claude"],
  );
  assert.equal(sourceForMissing(row, page.targets)?.sourceId, "claude");
  assert.equal(sourceForMissingTarget(row, "cursor")?.sourceId, "claude");
});

test("一个缺失格有多个非等价可迁移来源时必须明确选源", () => {
  const [page] = mcpDomains(
    overview(
      [location("claude"), location("codex"), location("cursor")],
      [
        entry("claude", "search", { claude: "own", codex: "conflict", cursor: "missing" }),
        entry("codex", "search", { claude: "conflict", codex: "own", cursor: "missing" }),
      ],
    ),
  );

  assert.equal(sourceForMissingTarget(page.rows[0], "cursor"), null);
});

test("同一端点请求头待核对属于已定义，但绝不当作 equal 自动选源", () => {
  const [page] = mcpDomains(
    overview(
      [location("a"), location("b"), location("c")],
      [
        entry("a", "service", { a: "own", b: "sameEndpoint", c: "missing" }),
        entry("b", "service", { a: "sameEndpoint", b: "own", c: "missing" }),
      ],
    ),
  );

  assert.equal(sourceForMissingTarget(page.rows[0], "c"), null);
  assert.equal(canSupplement(page.rows[0].entries[0], new Set(["b"])), false);
});

test("部分已引入的来源仍可向选中的缺失目标补齐", () => {
  const result = mcpDomains(
    overview(
      [location("claude"), location("codex"), location("cursor")],
      [
        entry("claude", "comments", {
          claude: "own",
          codex: "equal",
          cursor: "missing",
        }),
      ],
    ),
  );
  const source = result[0].rows[0].entries[0];

  assert.equal(canSupplement(source, new Set(["cursor"])), true);
  assert.equal(canSupplement(source, new Set(["claude", "codex"])), false);
});

test("共用同一份配置文件的两个项目位置仍是独立域", () => {
  const sharedDb = "/Users/me/shared/agents.db";
  const agentOne = {
    id: "project:/Users/me/work/agent-1::claude-code",
    label: "Claude Code",
    harnessId: "claude-code",
    domain: "project:/Users/me/work/agent-1",
    path: sharedDb,
  };
  const agentTwo = {
    id: "project:/Users/me/work/agent-2::claude-code",
    label: "Claude Code",
    harnessId: "claude-code",
    domain: "project:/Users/me/work/agent-2",
    path: sharedDb,
  };
  const [first, second] = mcpDomains(
    overview(
      [agentOne, agentTwo],
      [
        entry(agentOne.id, "same-service", { [agentOne.id]: "own", [agentTwo.id]: "conflict" }),
        entry(agentTwo.id, "same-service", { [agentOne.id]: "conflict", [agentTwo.id]: "own" }),
      ],
    ),
  );

  assert.equal(agentOne.path, agentTwo.path);
  assert.deepEqual([first.key, second.key], [agentOne.domain, agentTwo.domain]);
  assert.deepEqual(
    [first.label, second.label],
    [mcpDomainLabel(agentOne.domain), mcpDomainLabel(agentTwo.domain)],
  );
  assert.deepEqual(
    [first.rows[0].entries[0].sourceId, second.rows[0].entries[0].sourceId],
    [agentOne.id, agentTwo.id],
  );
});

test("订阅着的别处来源：它的全部服务进本域列表，没写进的是 missing；同名时自己的那份在前", () => {
  const [global, project, other] = mcpDomains({
    ...overview(
      [location("user"), location("proj", "project:/work/a"), location("far", "project:/work/b")],
      [
        entry("user", "docs", { user: "own", proj: "equal", far: "missing" }),
        entry("user", "search", { user: "own", proj: "missing", far: "missing" }),
        entry("proj", "docs", { user: "equal", proj: "own", far: "missing" }),
        entry("far", "x", { user: "missing", proj: "missing", far: "own" }),
      ],
    ),
    subscribed: { "project:/work/a": ["user"] },
  });

  assert.deepEqual(
    project.rows.map((row) => [row.name, row.entries.map((e) => e.sourceId)]),
    [
      ["docs", ["proj", "user"]],
      ["search", ["user"]],
    ],
  );
  // 格只留本域的列
  assert.deepEqual(project.rows[1].entries[0].cells, [
    { targetId: "proj", state: "missing", reason: null },
  ]);
  // 没订阅的位置照旧只列自己的
  assert.deepEqual(
    global.rows.map((row) => row.name),
    ["docs", "search"],
  );
  assert.deepEqual(
    other.rows.map((row) => row.name),
    ["x"],
  );
});

test("同名多份：只列互不等价的几份，等价的并成一份", () => {
  const [page] = mcpDomains(
    overview(
      [location("a"), location("b"), location("c"), location("d")],
      [
        entry("a", "notion", { a: "own", b: "equal", c: "conflict", d: "missing" }),
        entry("b", "notion", { a: "equal", b: "own", c: "conflict", d: "missing" }),
        entry("c", "notion", { a: "conflict", b: "conflict", c: "own", d: "missing" }),
      ],
    ),
  );
  const row = page.rows[0];
  assert.equal(sourceForMissingTarget(row, "d"), null);
  assert.deepEqual(
    pickChoices(row, "d").map((e) => e.sourceId),
    ["a", "c"],
  );
  // 只有一份可写（或都等价）时不用挑
  const [single] = mcpDomains(
    overview([location("a"), location("b")], [entry("a", "x", { a: "own", b: "missing" })]),
  );
  assert.equal(pickChoices(single.rows[0], "b").length, 1);
});

test("挑选浮层的标题与格子提示框", () => {
  assert.equal(pickTitle("notion", 2), "notion 有 2 份不一样的，加哪一份？");
  assert.equal(pickTip("notion", 3), "有 3 份不一样的同名 notion · 点一下挑一份");
});

const diff = (
  locationIds: string[],
  fields: McpDiff["fields"],
  extra: Partial<McpDiff> = {},
): McpDiff => ({
  name: "notion",
  locationIds,
  fields,
  dynamicAuth: false,
  unreadable: [],
  ...extra,
});
const plain = (text: string) => ({ kind: "plain" as const, text });

test("差异摘要：两份时列出全部不同的字段，凭据只给字段名", () => {
  const d = diff(
    ["a", "b"],
    [
      { field: "url", values: [plain("https://a"), plain("https://b")] },
      {
        field: "headers.Authorization",
        values: [
          { kind: "secret", last4: "abcd" },
          { kind: "secret", last4: "wxyz" },
        ],
      },
    ],
  );
  assert.equal(pickDiffText(d, "a"), "url、headers.Authorization 不同");
  assert.equal(pickDiffText(d, "b"), "url、headers.Authorization 不同");
  assert.ok(!pickDiffText(d, "a").includes("abcd"));
});

test("差异摘要：三份时只列这一份独有的，没有独有的退回全部", () => {
  const d = diff(
    ["a", "b", "c"],
    [
      { field: "url", values: [plain("x"), plain("x"), plain("y")] },
      { field: "command", values: [plain("1"), plain("2"), plain("1")] },
    ],
  );
  assert.equal(pickDiffText(d, "c"), "url 不同");
  assert.equal(pickDiffText(d, "b"), "command 不同");
  assert.equal(pickDiffText(d, "a"), "url、command 不同");
});

test("差异摘要：取不到、读不出来或比不了时说清楚", () => {
  assert.equal(pickDiffText(null, "a"), "配置不一样");
  assert.equal(pickDiffText(diff(["a", "b"], [], { unreadable: ["a"] }), "a"), "配置不一样");
  assert.equal(
    pickDiffText(diff(["a", "b"], [], { dynamicAuth: true }), "a"),
    "认证头要到运行时才生成，无法逐字比对",
  );
});

// ===== 多位置（spec 2026-09-26-object-first-navigation R6 AC16）：位置 id 与 core 同一写法 =====

const { mergeMcpDomains, mcpColumnOf, mcpRowKey } = await import("../src/mcpView.ts");

const CB = "project:/w/CardBox";
const real = (id: string, label: string, harnessId: string, domain: string): McpLocation => ({
  id,
  label,
  harnessId,
  domain,
  path: `/${id}`,
});
const userCC = real("claude-code", "Claude Code · User MCPs", "claude-code", "global");
const userCX = real("codex", "Codex", "codex", "global");
const cbLocal = real(`${CB}::claude-code:local`, "Claude Code · Local MCPs", "claude-code", CB);
const cbProject = real(`${CB}::claude-code`, "Claude Code · Project MCPs", "claude-code", CB);
const cbCX = real(`${CB}::codex`, "Codex", "codex", CB);
const both = mcpDomains(
  overview(
    [userCC, userCX, cbLocal, cbProject, cbCX],
    [
      entry("claude-code", "notion", {
        "claude-code": "own",
        codex: "missing",
        [cbLocal.id]: "missing",
        [cbProject.id]: "missing",
        [cbCX.id]: "missing",
      }),
      entry(cbProject.id, "notion", {
        "claude-code": "equal",
        codex: "missing",
        [cbLocal.id]: "missing",
        [cbProject.id]: "own",
        [cbCX.id]: "missing",
      }),
    ],
  ),
);

test("位置 id → 列：Claude Code 的用户级、项目的本地配置与 .mcp.json 是一列（#495，取代 spec 2026-09-30-mcp-claude-self-team R1）", () => {
  assert.equal(mcpColumnOf("claude-code"), "claude-code");
  assert.equal(mcpColumnOf(cbLocal.id), "claude-code");
  assert.equal(mcpColumnOf(cbProject.id), "claude-code");
  assert.equal(mcpColumnOf(cbCX.id), "codex");
});

test("AC16 全部：Claude Code 一列——用户级行写用户级配置，项目行写 .mcp.json、本地配置是同一格里另一处", () => {
  const table = mergeMcpDomains(both);
  assert.deepEqual(
    table.columns.map((c) => [c.id, c.name, c.badge ?? null, [...c.targets.keys()]]),
    [
      ["claude-code", "Claude Code", null, ["global", CB]],
      ["codex", "Codex", null, ["global", CB]],
    ],
  );
  const code = table.columns.find((c) => c.id === "claude-code")!;
  const userRow = table.rows.find((r) => r.domainKey === "global")!;
  const cbRow = table.rows.find((r) => r.domainKey === CB)!;
  assert.equal(code.targets.get(userRow.domainKey)?.id, userCC.id);
  assert.equal(code.targets.get(cbRow.domainKey)?.id, cbProject.id);
  assert.equal(code.alt?.get(cbRow.domainKey)?.id, cbLocal.id);
  assert.equal(code.alt?.get(userRow.domainKey), undefined, "用户级没有本地配置");
});

test("AC13 同一个服务在用户级与 CardBox：两行，行键带位置、不重复；位置名写在每行上", () => {
  const table = mergeMcpDomains(both);
  const keys = table.rows.map((r) => mcpRowKey(r.domainKey, r.name));
  assert.deepEqual(keys, ["global|notion", `${CB}|notion`]);
  assert.deepEqual(
    table.rows.map((r) => table.places.get(r.domainKey)),
    ["用户级", "CardBox"],
  );
});

test("#665「更多」浮层的个数与这一页在那个位置列出的行数一致：同名服务在用户级与项目里各算一行，`全部` 是各位置之和", () => {
  const rows = rowsByPlace(both);
  const listed = (keys: string[]) =>
    mergeMcpDomains(both.filter((d) => keys.includes(d.key))).rows.length;
  assert.equal(placeCount("all", rows), listed(["global", CB]));
  assert.equal(placeCount("all", rows), 2);
  assert.equal(placeCount("user", rows), listed(["global"]));
  assert.equal(placeCount(CB, rows), listed([CB]));
  assert.equal(placeCount("project:/w/none", rows), 0, "这一页没有这个位置是 0");
});

test("AC17 只有一个项目：Claude Code 一列，同 全部；照样有位置名（位置列一直在，2026-09-30）", () => {
  const table = mergeMcpDomains(both.filter((d) => d.key === CB));
  assert.deepEqual([...table.places], [[CB, "CardBox"]]);
  assert.deepEqual(
    table.columns.map((c) => [c.name, c.badge ?? null, c.sentence]),
    [
      ["Claude Code", null, "Claude Code"],
      ["Codex", null, "Codex"],
    ],
  );
  const user = mergeMcpDomains(both.filter((d) => d.key === "global"));
  assert.deepEqual(
    user.columns.map((c) => [c.name, c.badge ?? null]),
    [
      ["Claude Code", null],
      ["Codex", null],
    ],
  );
});

test("修改生效范围：每个亮着的 agent 放到目标同一列；没有那一级的留下；Claude Code 到项目写 .mcp.json（#495、#492）", async () => {
  const {
    scopeMovePlan,
    scopeMoveBlocked,
    scopeMovedTrail,
    scopeStaysText,
    scopeRowBlocked,
    scopeStaying,
    scopeCantNotes,
  } = await import("../src/mcpView.ts");
  const loc = (id: string, domain: string, harnessId: string, label = id): McpLocation => ({
    id,
    domain,
    label,
    harnessId,
    path: `/${id}`,
  });
  const P = "project:/p/CardBox";
  const Q = "project:/p/weibo";
  const user = [
    loc("claude-code", "global", "claude-code", "Claude Code · User MCPs"),
    loc("claude-desktop", "global", "claude-desktop", "Claude Desktop"),
    loc("codex", "global", "codex", "Codex"),
  ];
  const proj = (d: string) => [
    loc(`${d}::claude-code:local`, d, "claude-code", "Claude Code · Local MCPs"),
    loc(`${d}::claude-code`, d, "claude-code", "Claude Code · Project MCPs"),
    loc(`${d}::codex`, d, "codex", "Codex"),
  ];
  const all = [...user, ...proj(P), ...proj(Q)];
  const states = (own: string[]) =>
    Object.fromEntries(all.map((l) => [l.id, own.includes(l.id) ? "own" : "missing"])) as Record<
      string,
      McpCellState
    >;
  const ov = overview(all, [
    ...["claude-code", "claude-desktop", "codex"].map((id) =>
      entry(id, "filesystem", states(["claude-code", "claude-desktop", "codex"])),
    ),
    ...[`${P}::claude-code:local`, `${P}::claude-code`].map((id) =>
      entry(id, "both", states([`${P}::claude-code:local`, `${P}::claude-code`])),
    ),
    entry(`${Q}::codex`, "filesystem", states([`${Q}::codex`])),
  ]);
  const [g, p, q] = mcpDomains(ov);
  const labelOf = (id: string) => id;
  const nameOf = (l: McpLocation) => (l.harnessId === "claude-desktop" ? "Claude Desktop" : l.id);
  const fs = g.rows.find((r) => r.name === "filesystem")!;
  // 到项目：Claude Code 写进项目的 .mcp.json（各 agent 统一默认放项目文件，#492）
  const toP = scopeMovePlan(fs, g, p, labelOf, nameOf);
  assert.deepEqual(toP.selections, [
    { sourceId: "claude-code", name: "filesystem", targetId: `${P}::claude-code` },
    { sourceId: "codex", name: "filesystem", targetId: `${P}::codex` },
  ]);
  assert.deepEqual(toP.stays, ["Claude Desktop"]);
  assert.equal(scopeMoveBlocked(fs, toP, g, p, "CardBox", labelOf), null);
  // 选中那一项的「!」：留下的那几家一句（移过去的动作句 2026-10-12 起不说）
  assert.equal(scopeStaysText(toP, "用户级"), "Claude Desktop 那份留在用户级。");
  // 目标已有同名、就是当前所在：选不了
  assert.deepEqual(
    scopeMoveBlocked(fs, scopeMovePlan(fs, g, q, labelOf, nameOf), g, q, "weibo", labelOf),
    { why: "weibo 里已有同名的 filesystem", note: "已有同名的 filesystem" },
  );
  assert.deepEqual(scopeMoveBlocked(fs, toP, g, g, "用户级", labelOf), {
    why: "现在在这里",
    note: "现在在这里",
  });
  // 项目里本地配置与 .mcp.json 都有，改到用户级：两份落到同一处——只动第一份，另一份留着
  const both = p.rows.find((r) => r.name === "both")!;
  const toG = scopeMovePlan(both, p, g, labelOf, nameOf);
  assert.deepEqual(toG.selections, [
    { sourceId: `${P}::claude-code:local`, name: "both", targetId: "claude-code" },
  ]);
  assert.deepEqual(toG.stays, [`${P}::claude-code`]);
  // .mcp.json 那份挪到另一个项目：写进那边的 .mcp.json
  const teamRow = {
    name: "t",
    entries: [entry(`${P}::claude-code`, "t", states([`${P}::claude-code`]))],
  };
  assert.deepEqual(
    scopeMovePlan(teamRow, p, q, labelOf, nameOf).selections.map((sel) => sel.targetId),
    [`${Q}::claude-code`],
  );
  // 都写得过去：没有留在原处那一句
  assert.equal(scopeStaysText(scopeMovePlan(teamRow, p, g, labelOf, nameOf), "CardBox"), undefined);
  // 只有没有那一级的 agent 亮着：说清为什么
  const desk = { name: "d", entries: [entry("claude-desktop", "d", states(["claude-desktop"]))] };
  assert.deepEqual(
    scopeMoveBlocked(desk, scopeMovePlan(desk, g, p, labelOf, nameOf), g, p, "CardBox", labelOf),
    { why: "Claude Desktop 没有项目级的配置", note: "没有项目级的配置" },
  );
  // 整行哪儿都去不了（只在 Claude Desktop 里，每个项目都因此去不了）：`修改` 禁用、说这一句；有一处去得了就不拦
  const deskPlan = scopeMovePlan(desk, g, p, labelOf, nameOf);
  assert.equal(
    scopeRowBlocked(desk, g, [
      { key: "global", why: "现在在这里", noLevel: [] },
      { key: P, why: "Claude Desktop 没有项目级的配置", noLevel: deskPlan.stays },
      { key: Q, why: "Claude Desktop 没有项目级的配置", noLevel: deskPlan.stays },
    ]),
    "Claude Desktop 没有项目级的配置，d 无法移到项目",
  );
  assert.equal(
    scopeRowBlocked(fs, g, [
      { key: P, why: null, noLevel: [] },
      { key: Q, why: "weibo 里已有同名的 filesystem", noLevel: [] },
    ]),
    null,
  );
  // 扫描已经知道写不过去的（Codex 不支持迁移字段 cwd）：不进写入，确认框先说；一份都写不过去时选不了
  // core 在条目上给出搬不了的字段名（`unsupportedField`），界面那一句按它说，不从原因句里抠
  const cellAt = (sourceId: string, _name: string, targetId: string) =>
    sourceId === "codex" && targetId === `${P}::codex`
      ? {
          cell: {
            targetId,
            state: "unsupported" as const,
            reason: "来源条目无法无损转换",
            reasonKind: "sourceLossy" as const,
          },
          unsupportedField: "cwd",
        }
      : { cell: { targetId, state: "missing" as const, reason: null }, unsupportedField: null };
  const withCant = scopeMovePlan(fs, g, p, labelOf, nameOf, cellAt);
  assert.deepEqual(
    withCant.selections.map((sel) => sel.targetId),
    [`${P}::claude-code`],
  );
  // 与表格里那一格同一句（「里外提示对不上」）：说是哪个字段、是 Sophia 还搬不了
  const why = "filesystem 带有 Sophia 暂不支持的 cwd 字段，无法原样加到其他 agent";
  assert.deepEqual(withCant.cant, [{ agent: "codex", reason: why }]);
  // 写不过去的并进「留在原处」那一句；原因跟在它后面（同在「!」里），补上句号
  assert.equal(scopeStaysText(withCant, "用户级"), "Claude Desktop、codex 那份留在用户级。");
  assert.deepEqual(scopeCantNotes(withCant), [`${why}。`]);
  // 做完的提示条说同一份名单
  assert.deepEqual(scopeStaying(withCant), ["Claude Desktop", "codex"]);
  const onlyCodex = { name: "c", entries: [entry("codex", "c", states(["codex"]))] };
  const codexPlan = scopeMovePlan(onlyCodex, g, p, labelOf, nameOf, cellAt);
  assert.equal(
    scopeMoveBlocked(onlyCodex, codexPlan, g, p, "CardBox", labelOf)?.why,
    "c 带有 Sophia 暂不支持的 cwd 字段，无法原样加到其他 agent",
  );
  // 提示条只接留在原处的那几家（「只在 CardBox 里能用了」不写，弹窗里已说）
  assert.deepEqual(scopeMovedTrail("用户级", ["Claude Desktop"]), [
    "Claude Desktop 那份留在用户级",
  ]);
  assert.deepEqual(scopeMovedTrail("CardBox", []), []);
});

test("搬不过去的那一句：认得出字段说字段；认不出说只有来源支持的写法", async () => {
  const { unportableText, viewOf } = await import("../src/mcpCellState.ts");
  assert.equal(
    unportableText("computer-use", "Codex", "cwd"),
    "computer-use 带有 Sophia 暂不支持的 cwd 字段，无法原样加到其他 agent",
  );
  assert.equal(
    unportableText("x", "Codex", null),
    "x 用了只有 Codex 支持的写法，无法原样加到其他 agent",
  );
  // 格子上同一句
  assert.equal(
    viewOf("unsupported", {
      service: "computer-use",
      location: "Claude Code",
      source: "Codex",
      unsupportedField: "cwd",
    }).reason,
    "computer-use 带有 Sophia 暂不支持的 cwd 字段，无法原样加到其他 agent",
  );
});

// ===== 界面说人话（spec #239 第 41–44 条，#277）=====

/// core 给的位置（`discover_locations`）：Claude Code 的 label 带英文作用域
const core = {
  user: {
    id: "claude-code",
    domain: "global",
    label: "Claude Code · User MCPs",
    harnessId: "claude-code",
    path: "/Users/me/.claude.json",
  },
  local: {
    id: "project:/Users/me/CardBox::claude-code:local",
    domain: "project:/Users/me/CardBox",
    label: "Claude Code · Local MCPs",
    harnessId: "claude-code",
    path: "/Users/me/.claude.json",
  },
  team: {
    id: "project:/Users/me/CardBox::claude-code",
    domain: "project:/Users/me/CardBox",
    label: "Claude Code · Project MCPs",
    harnessId: "claude-code",
    path: "/Users/me/CardBox/.mcp.json",
  },
  codex: {
    id: "project:/Users/me/CardBox::codex",
    domain: "project:/Users/me/CardBox",
    label: "Codex",
    harnessId: "codex",
    path: "/Users/me/CardBox/.codex/config.toml",
  },
} satisfies Record<string, McpLocation>;

test("「配置文件」列写位置名、不写路径：用户级只写 agent，项目里写 项目 · agent（与确认框同一套）", async () => {
  const { mcpOriginName } = await import("../src/mcpDiffTable.ts");
  const names = [
    mcpOriginName("用户级", core.user),
    mcpOriginName("CardBox", core.local),
    mcpOriginName("CardBox", core.team),
    mcpOriginName("CardBox", core.codex),
  ];
  assert.deepEqual(names, [
    "Claude Code",
    "CardBox · Claude Code 本地配置",
    "CardBox · Claude Code",
    "CardBox · Codex",
  ]);
  for (const name of names) {
    assert.doesNotMatch(name, /MCPs|User|Local|Project|\//);
  }
});

test("确认框清单与挑选浮层：中文位置名，不出现 `Claude Code · User MCPs`", async () => {
  const { mcpCopyName } = await import("../src/mcpDiffTable.ts");
  const { mcpAgentName } = await import("../src/mcpView.ts");
  const names = Object.values(core).map((l) =>
    mcpCopyName(l.domain === "global" ? "用户级" : "CardBox", l),
  );
  assert.deepEqual(names, [
    "用户级 · Claude Code",
    "CardBox · Claude Code 本地配置",
    "CardBox · Claude Code",
    "CardBox · Codex",
  ]);
  for (const name of names) assert.doesNotMatch(name, /MCPs/);
  // 原因句与提示条里的 agent：只写 agent 名
  assert.equal(mcpAgentName(core.user), "Claude Code");
  // 确认框清单、跳过的那几句与挑选浮层都取同一个名字（不是 core 的 label、也不是来源页的 `Claude Code · User`）
  const tab = readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8");
  assert.match(tab, /\{action\.name\} → \{copyNameOf\(action\.targetId\)\}/);
  assert.match(tab, /name: issue\.name \?\? copyNameOf\(issue\.locationId\)/);
  assert.match(tab, /<McpPickLayer[^]*?labelOf=\{copyNameOf\}/);
  assert.doesNotMatch(tab, /mcpLocationName/);
});

test("⊘ 格悬停：第一行说人话，第二行写具体原因；联网的 MCP 进不了 Claude Desktop 时直接说去哪加", async () => {
  const { mcpBlockedTip } = await import("../src/mcpView.ts");
  assert.deepEqual(
    mcpBlockedTip(
      {
        reason: "Claude Desktop 的远程服务器要在它自己的「连接器」里添加",
        reasonKind: "desktopRemote",
      },
      "Claude Desktop",
    ),
    { tip: "联网的 MCP 需在 Claude 桌面应用的「设置 › 连接器」中添加" },
  );
  assert.deepEqual(
    mcpBlockedTip({ reason: "Cursor 不支持 SSE 传输", reasonKind: "sseUnsupported" }, "Cursor"),
    { tip: "无法加到 Cursor", detail: "Cursor 不支持 SSE 传输" },
  );
  assert.deepEqual(
    mcpBlockedTip(
      {
        reason: "带有 ${…} 这类变量，只在 Codex 之间复制",
        reasonKind: "crossAgentVariables",
      },
      "Cursor",
    ),
    {
      tip: "无法加到 Cursor",
      detail: "带有 ${…} 这类变量，只在 Codex 之间复制",
    },
  );
});

test("写入失败：分不出原因的（core 给了原文）提示条只写失败句；分得出的接人话原因", async () => {
  const { mcpEntryReason, mcpFailedAt } = await import("../src/mcpView.ts");
  const told = { message: "没有写入权限，没动" };
  const raw = {
    message: "原子写入失败",
    detail: "Input/output error (os error 5)",
  };
  assert.equal(mcpEntryReason(told), "没有写入权限，没动");
  assert.equal(mcpEntryReason(raw), undefined);
  assert.equal(mcpFailedAt("Codex", told), "加到 Codex 失败 · 没有写入权限，没动");
  assert.equal(mcpFailedAt("Codex", raw), "加到 Codex 失败");
  assert.doesNotMatch(mcpFailedAt("Codex", raw), /原子写入|os error/);
});

test("#320 MCP 撤销只还原了一部分：说清哪几份已还原、哪份没有，位置名分得开，路径进副行；一份都没还原的照旧只说原因", async () => {
  const { mcpUndoFailure, mcpUndoPlaceOf } = await import("../src/mcpView.ts");
  const { mcpCopyName } = await import("../src/mcpDiffTable.ts");
  const loc = (
    id: string,
    label: string,
    harnessId: string,
    domain: string,
    path: string,
    mirrors?: string[],
  ) =>
    ({
      id,
      label,
      harnessId,
      domain,
      path,
      ...(mirrors ? { mirrors } : {}),
    }) as McpLocation;
  const desktop = "/h/Library/Application Support/Claude/claude_desktop_config.json";
  const desktop3p = "/h/Library/Application Support/Claude-3p/claude_desktop_config.json";
  const locations = [
    loc("claude-code", "Claude Code · User MCPs", "claude-code", "global", "/h/.claude.json"),
    loc("codex", "Codex", "codex", "global", "/h/.codex/config.toml"),
    loc(
      "project:/w/sophia::codex",
      "Codex",
      "codex",
      "project:/w/sophia",
      "/w/sophia/.codex/config.toml",
    ),
    loc("claude-desktop", "Claude Desktop", "claude-desktop", "global", desktop, [desktop3p]),
  ];
  const placeName = (domain: string) => (domain === "global" ? "用户级" : "sophia");
  const placeOf = mcpUndoPlaceOf(locations, (l) => mcpCopyName(placeName(l.domain), l));
  const file = (targetPath: string, outcome: string, message = "", detail?: string) => ({
    targetPath,
    backupPath: null,
    outcome: outcome as "restored",
    message,
    ...(detail === undefined ? {} : { detail }),
  });
  const changedSince = "写入之后文件又被改过，无法安全撤销";
  // 用户级与项目里同是 Codex：位置名分得开，不会说成「已还原 Codex，Codex 的配置文件…」
  const changed = {
    outcome: "failed" as const,
    message: changedSince,
    files: [
      file("/h/.codex/config.toml", "restored", "已还原为写入前的内容"),
      file("/w/sophia/.codex/config.toml", "changed", changedSince),
    ],
  };
  assert.deepEqual(mcpUndoFailure(changed, placeOf), {
    reason: "已还原用户级 · Codex，sophia · Codex 的配置文件之后又被改过",
    paths: ["/w/sophia/.codex/config.toml"],
  });
  // Claude 桌面应用第三方模式那一份（mirrors）有可读的名字，不写文件名
  const mirror = {
    outcome: "failed" as const,
    message: "没有写入权限",
    files: [
      file(desktop, "restored", "已还原为写入前的内容"),
      file(desktop3p, "failed", "没有写入权限"),
    ],
  };
  assert.deepEqual(mcpUndoFailure(mirror, placeOf), {
    reason:
      "已还原用户级 · Claude 桌面应用，用户级 · Claude 桌面应用（第三方模型）的配置文件未还原 · 没有写入权限",
    paths: [desktop3p],
  });
  // 写不进（说得出原因），后面的没尝试：都算未还原；认不出位置的写文件名
  const failed = {
    outcome: "failed" as const,
    message: "没有写入权限",
    files: [
      file("/h/.claude.json", "removed", "已删除这次写入新建的文件"),
      file("/h/.codex/config.toml", "failed", "没有写入权限"),
      file("/w/sophia/.gitignore", "skipped", "前面的文件撤销失败，未尝试"),
    ],
  };
  assert.equal(
    mcpUndoFailure(failed, placeOf).reason,
    "已还原用户级 · Claude Code，用户级 · Codex 的配置文件和 .gitignore 未还原 · 没有写入权限",
  );
  // .gitignore 排第一项：「已还原 .gitignore」，半角点也算西文、隔一个空格
  const ignoreFirst = {
    outcome: "failed" as const,
    message: changedSince,
    files: [
      file("/w/sophia/.gitignore", "restored"),
      file("/h/.codex/config.toml", "changed", changedSince),
    ],
  };
  assert.equal(
    mcpUndoFailure(ignoreFirst, placeOf).reason,
    "已还原 .gitignore，用户级 · Codex 的配置文件之后又被改过",
  );
  // 分不出原因的（core 给了原文）不接原因，原文不上去
  const raw = {
    outcome: "failed" as const,
    message: "撤销失败，文件保持原样",
    detail: "Input/output error (os error 5)",
    files: [
      file("/h/.claude.json", "restored"),
      file(
        "/h/.codex/config.toml",
        "failed",
        "撤销失败，文件保持原样",
        "Input/output error (os error 5)",
      ),
    ],
  };
  const told = mcpUndoFailure(raw, placeOf).reason ?? "";
  assert.equal(told, "已还原用户级 · Claude Code，用户级 · Codex 的配置文件未还原");
  assert.doesNotMatch(told, /os error|保持原样/);
  // 一份都没还原：照旧只说那一份的原因（分不出原因的不说），不带副行
  const none = {
    outcome: "failed" as const,
    message: "没有写入权限",
    files: [file("/h/.codex/config.toml", "failed", "没有写入权限")],
  };
  assert.deepEqual(mcpUndoFailure(none, placeOf), {
    reason: "没有写入权限",
    paths: [],
  });
  assert.deepEqual(mcpUndoFailure({ ...raw, files: [raw.files[1]] }, placeOf), {
    reason: undefined,
    paths: [],
  });
});
test("撤销没撤成时「在访达中显示备份」打开没还原的那份（#429）：优先 failed / changed，没有再退回第一份", async () => {
  const { mcpUndoBackup } = await import("../src/mcpView.ts");
  const file = (
    targetPath: string,
    outcome: McpUndoFileResult["outcome"],
    backupPath: string | null,
  ): McpUndoFileResult => ({ targetPath, backupPath, outcome, message: "" });
  // 部分失败：Codex 已还原、Gemini 没还原，打开 Gemini 的备份
  assert.equal(
    mcpUndoBackup([
      file("~/.codex/config.toml", "restored", "/b/codex"),
      file("~/.gemini/settings.json", "failed", "/b/gemini"),
    ]),
    "/b/gemini",
  );
  // 整体拒绝：打开写后又被改过的那份
  assert.equal(
    mcpUndoBackup([
      file("~/.codex/config.toml", "unchanged", "/b/codex"),
      file("~/.claude.json", "changed", "/b/claude"),
    ]),
    "/b/claude",
  );
  // 没还原的那份没有备份（新建的文件）：退回第一份有备份的
  assert.equal(
    mcpUndoBackup([
      file("~/a", "removed", null),
      file("~/b", "restored", "/b/b"),
      file("~/c", "failed", null),
    ]),
    "/b/b",
  );
  assert.equal(mcpUndoBackup([file("~/a", "failed", null)]), null);
  // MCP 页「在访达中显示」失败：横幅之外，系统原文写进日志（照来源管理页）
  const tab = readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8");
  assert.match(tab, /logError\(`reveal-in-dir failed: \$\{String\(e\)\}`\)/);
  assert.doesNotMatch(tab, /report\.files\.find\(/);
});
test("写入的命令本身出错：横幅一句是「加到 X 失败」，原文与文件完整路径进「!」", async () => {
  const { mcpWriteFault } = await import("../src/mcpView.ts");
  const { appFaultView } = await import("../src/backendError.ts");
  const fault = mcpWriteFault("Permission denied (os error 13)", "加到 Codex 失败", [
    "~/CardBox/.codex/config.toml",
  ]);
  assert.deepEqual(appFaultView(fault), {
    message: "加到 Codex 失败",
    technical: "Permission denied (os error 13)\n~/CardBox/.codex/config.toml",
  });
  // 后端已经分好两层的（`[invalid] 一句`）原样交给横幅
  assert.deepEqual(
    appFaultView(mcpWriteFault("[invalid] 配置已变化，请重试", "加到 Codex 失败", ["~/a"])),
    { message: "配置已变化，请重试" },
  );
});

test("MCP 页命令本身出错（#302）：扫描、撤销、删除、拷贝路径、在访达中显示的横幅一句是该处的失败句，原文进「!」", async () => {
  const { mcpCommandFault } = await import("../src/mcpView.ts");
  const { appFaultView } = await import("../src/backendError.ts");
  const { t } = await import("../src/i18n.ts");
  const sentences = {
    scan: t("mcp.line.scanFailed"),
    undo: t("mcp.line.undoCannot"),
    delete: t("mcp.line.deleteFailed"),
    copyPath: t("mcp.line.copyPathFailed"),
    reveal: t("mcp.line.revealFailed"),
  };
  assert.deepEqual(sentences, {
    scan: "MCP 配置读取失败",
    undo: "撤销失败",
    delete: "删除失败",
    copyPath: "路径拷贝失败",
    reveal: "在访达中显示失败",
  });
  // 还没分两层的命令（原样返回系统原文）：一句换成失败句，原文整段进「!」
  assert.deepEqual(
    appFaultView(mcpCommandFault("No such file or directory (os error 2)", sentences.reveal)),
    { message: "在访达中显示失败", technical: "No such file or directory (os error 2)" },
  );
  // 后端已经分好两层的（`[internal] 一句\n[detail] 原文`）：照它的一句，原文进「!」
  assert.deepEqual(
    appFaultView(
      mcpCommandFault(
        "[internal] 撤销失败\n[detail] Input/output error (os error 5)",
        sentences.undo,
      ),
    ),
    { message: "撤销失败", technical: "Input/output error (os error 5)" },
  );
  // 第一层不出现系统英文原文：McpTab 里不再有把原文当一句的 `onError(String(…))`
  const tab = readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(tab, /onError\(String\(/);
  // 删除、保留这份、撤销的结果：提示条里的原因一律经 `mcpEntryReason`（core 给了原文 `detail` 的只写失败句），
  // 不再直接拿结果的 `message`；撤销失败不再拼成「撤销失败：撤销没有全部完成，请逐个查看」
  assert.doesNotMatch(tab, /reason: failed\[i\]\.message/);
  assert.doesNotMatch(tab, /message: e\.message \}/);
  assert.doesNotMatch(tab, /result\.entries\[0\]\?\.message/);
  assert.doesNotMatch(tab, /mcp\.undo\.failed"?, \{ message: report\.message/);
  assert.doesNotMatch(tab, /reason=\{report\.message\}/);
});

test("撤销修改生效范围时去处那几份没删成：分得出原因接人话原因，分不出只写失败句（提示条不放原文）", async () => {
  const { mcpTakeBackFailed } = await import("../src/mcpView.ts");
  assert.equal(
    mcpTakeBackFailed("CardBox", { message: "没有写入权限，没动" }),
    "从 CardBox 删除失败 · 没有写入权限，没动",
  );
  assert.equal(
    mcpTakeBackFailed("用户级", {
      message: "原子写入失败",
      detail: "Input/output error (os error 5)",
    }),
    "从用户级删除失败",
  );
});

test("Claude Desktop 在句子里简体叫「Claude 桌面应用」（#306，spec #239 第 48 条），繁體、English 照术语表", async () => {
  const { mcpAgentName, mcpBlankTip, mcpLocationSentence } = await import("../src/mcpView.ts");
  const { mcpCopyName, mcpOriginName } = await import("../src/mcpDiffTable.ts");
  const { setLocale } = await import("../src/i18n.ts");
  const { readdirSync } = await import("node:fs");
  const desktop = {
    id: "claude-desktop",
    label: "Claude Desktop",
    harnessId: "claude-desktop",
    domain: "global",
  };
  assert.equal(mcpLocationSentence(desktop), "Claude 桌面应用");
  assert.equal(mcpAgentName(desktop), "Claude 桌面应用");
  assert.equal(mcpOriginName("用户级", desktop), "Claude 桌面应用");
  assert.equal(mcpCopyName("用户级", desktop), "用户级 · Claude 桌面应用");
  assert.deepEqual(
    mcpBlankTip("CardBox", {
      id: "claude-desktop",
      harnessId: "claude-desktop",
      sentence: mcpAgentName(desktop),
      targets: new Map([["global", desktop as never]]),
    }),
    { tip: "Claude 桌面应用没有项目级的 MCP" },
  );
  try {
    setLocale("zh-Hant");
    assert.equal(mcpLocationSentence(desktop), "Claude 桌面應用程式");
    setLocale("en");
    assert.equal(mcpLocationSentence(desktop), "Claude Desktop");
  } finally {
    setLocale("zh-Hans");
  }
  // 简体目录里没有一句写着 Claude Desktop
  const dir = new URL("../locales/zh-Hans/", import.meta.url);
  const hits = readdirSync(dir).flatMap((f) =>
    Object.entries(JSON.parse(readFileSync(new URL(f, dir), "utf8")) as Record<string, unknown>)
      .filter(([, v]) => JSON.stringify(v).includes("Claude Desktop"))
      .map(([k]) => k),
  );
  assert.deepEqual(hits, []);
});
