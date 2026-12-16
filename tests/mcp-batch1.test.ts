// MCP 第一批（spec 2026-09-27-mcp-batch1）：写进之后什么时候生效（R8）、Copilot 列头多一行（R6）、
// Claude Desktop 在项目行上空着（R5）、Claude Desktop 用 Claude 的标志
import assert from "node:assert/strict";
import test from "node:test";
import { mcpEffectTrail, toastFor } from "../src/toastText.ts";
import { mcpBlankTip, mcpColumnNote, mcpDomains, mergeMcpDomains } from "../src/mcpView.ts";
import type { McpLocation, McpOverview } from "../src/types.ts";

const agent = (id: string, name: string) => ({ id, name });
const desktop = agent("claude-desktop", "Claude Desktop");
const gemini = agent("gemini-cli", "Gemini CLI");
const copilot = agent("github-copilot", "GitHub Copilot");
const codex = agent("codex", "Codex");

test("AC12：写进 Claude Desktop 的例行提示条末尾说重启后生效", () => {
  const t = toastFor("write", { done: [{ name: "fs", agent: desktop }], omitNames: true });
  assert.equal(t.kind, "success");
  assert.deepEqual(t.trail, ["重启 Claude 桌面应用后生效"]);
});

test("R8：Gemini、Copilot 新开会话后生效；Copilot 的项目文件还要信任文件夹；同一句只说一次", () => {
  assert.deepEqual(mcpEffectTrail([{ name: "fs", agent: gemini }]), ["新开会话后生效"]);
  assert.deepEqual(mcpEffectTrail([{ name: "fs", agent: copilot }]), ["新开会话后生效"]);
  assert.deepEqual(mcpEffectTrail([{ name: "fs", agent: copilot, project: true }]), [
    "新开会话后生效",
    "在 Copilot 里信任这个文件夹后生效",
  ]);
  assert.deepEqual(
    mcpEffectTrail([
      { name: "a", agent: gemini },
      { name: "a", agent: desktop },
      { name: "b", agent: copilot, project: true },
    ]),
    ["新开会话后生效", "重启 Claude 桌面应用后生效", "在 Copilot 里信任这个文件夹后生效"],
  );
  // 自动规则在背后写进的也说
  assert.deepEqual(toastFor("autoWrite", { done: [{ name: "fs", agent: desktop }] }).trail, [
    "重启 Claude 桌面应用后生效",
  ]);
});

test("#258：写进 DeepSeek Harness、另有全机补丁时，成功句后说明以哪一个为准（同一句只说一次）", () => {
  const dsh = agent("deepseek-harness", "DeepSeek Harness");
  const trail = "全机那份为准";
  assert.deepEqual(
    mcpEffectTrail([
      { name: "a", agent: dsh, trail },
      { name: "b", agent: dsh, trail },
    ]),
    [trail],
  );
  assert.deepEqual(mcpEffectTrail([{ name: "a", agent: dsh }]), []);
});

test("R8：现有三家、失败、skill 的提示条都不接这一句", () => {
  const t = toastFor("write", { done: [{ name: "fs", agent: codex }] });
  assert.equal(t.trail, undefined);
  assert.equal("trail" in t, false, "没有就不带这个键，现有提示条一个字不变");
  const failed = toastFor("write", {
    done: [],
    failed: [{ name: "fs", agent: desktop, reason: "没写成" }],
  });
  assert.equal(failed.trail, undefined);
  assert.equal(toastFor("link", { done: [{ name: "x", agent: gemini }] }).trail, undefined);
});

const loc = (id: string, harnessId: string, label: string, domain = "global"): McpLocation => ({
  id,
  domain,
  label,
  harnessId,
  path: `/${id}`,
});

/// 产品与品牌（core `list_harnesses`）：MCP 页按品牌合组
const product = (id: string, name: string, brand = id, brandName = name) => ({
  id,
  name,
  brand,
  brandName,
});
const PRODUCTS = [
  product("claude-code", "Claude Code", "claude", "Claude"),
  product("claude-desktop", "Claude Desktop", "claude", "Claude"),
  product("codex", "Codex"),
  product("cursor", "Cursor"),
  product("gemini-cli", "Gemini CLI"),
  product("github-copilot", "GitHub Copilot"),
  product("kimi-cli", "Kimi Code", "kimi", "Kimi"),
  product("kimi-desktop", "Kimi Desktop", "kimi", "Kimi"),
];

const overview = (locations: McpLocation[]): McpOverview => ({
  locations,
  entries: [],
  issues: [],
  subscribed: {},
});

test("R5 R6：多位置表里 Copilot 列头多一行 .mcp.json 的说明，Claude Desktop 在项目行上空着并说原因", () => {
  const p = "project:/w/app";
  const table = mergeMcpDomains(
    mcpDomains(
      overview([
        loc("claude-code", "claude-code", "Claude Code · User MCPs"),
        loc("claude-desktop", "claude-desktop", "Claude Desktop"),
        loc("github-copilot", "github-copilot", "GitHub Copilot"),
        loc(`${p}::claude-code`, "claude-code", "Claude Code · Project MCPs", p),
        loc(`${p}::github-copilot`, "github-copilot", "GitHub Copilot", p),
      ]),
    ),
    PRODUCTS,
  );
  const column = (id: string) => table.columns.find((c) => c.id === id)!;
  // Claude 一组（#251）：组里每格的名字是它自己的产品名，组头写品牌名
  // Claude Code 只占一列（#495）：用户级与项目都在这一列
  assert.deepEqual(
    table.columns.map((c) => [c.id, c.name, c.group?.name ?? ""]),
    [
      ["claude-code", "Claude Code", "Claude"],
      ["claude-desktop", "Claude Desktop", "Claude"],
      ["github-copilot", "GitHub Copilot", ""],
    ],
  );
  assert.equal(
    mcpColumnNote(column("github-copilot")),
    "Copilot 也会读这个项目的 .mcp.json（Claude Code 那一份）",
  );
  // 合成一列后列头不再分「存在哪」
  assert.equal(mcpColumnNote(column("claude-code")), undefined);
  // Claude Desktop 只有用户级：项目行上没有它的格
  assert.equal(column("claude-desktop").targets.has(p), false);
  assert.deepEqual(mcpBlankTip("app", column("claude-desktop")), {
    tip: "Claude 桌面应用没有项目级的 MCP",
  });
  // 别的列照旧
  assert.deepEqual(mcpBlankTip("用户级", { id: "codex", harnessId: "codex", sentence: "Codex" }), {
    tip: "用户级没有 Codex 的配置位置",
  });
});

test("R6：只有用户级时 Copilot 列头不说 .mcp.json", () => {
  const table = mergeMcpDomains(
    mcpDomains(overview([loc("github-copilot", "github-copilot", "GitHub Copilot")])),
  );
  assert.equal(mcpColumnNote(table.columns[0]), undefined);
});

test("Claude Desktop 的图标就是 Claude 的标志（与 Claude Code 同一个定义）", async () => {
  const { render } = await import("./ui-render.ts");
  const { AgentIcon, hasAgentIcon } = await import("../src/ui/AgentIcon.tsx");
  assert.equal(hasAgentIcon("claude-desktop"), true);
  const mark = (id: string) =>
    render(AgentIcon, { id, name: "x" }).replace(/aria-label="[^"]*"/, "");
  assert.equal(mark("claude-desktop"), mark("claude-code"));
});

// ===== Claude 合组列头与格宽（spec 2026-09-27-mcp-batch1 R7，DESIGN「MCP 支持哪些 agent」）=====

/// 范围里的几页并成一张表（`keys` 是位置，按 McpTab 的次序：用户级在前）
const tableOf = (locations: McpLocation[], keys: string[]) => {
  const domains = mcpDomains(overview(locations));
  return mergeMcpDomains(
    keys.flatMap((key) => domains.find((d) => d.key === key) ?? []),
    PRODUCTS,
  );
};
const heads = (table: ReturnType<typeof mergeMcpDomains>) =>
  table.columns.map((c) => [c.id, c.badge ?? "", c.group?.name ?? ""]);

const P = "project:/w/app";

// ===== #494：合组列头的角标（取代 #405 的小标） =====

test("#494 合组角标：Code 带框终端、Desktop / 桌面版 显示器，不随界面语言、不写小字", () => {
  const zhProducts = PRODUCTS.map((p) =>
    p.id === "claude-desktop"
      ? { ...p, name: "Claude 桌面应用" }
      : p.id === "kimi-desktop"
        ? { ...p, name: "Kimi 桌面版" }
        : p,
  );
  const locations = [
    loc("claude-code", "claude-code", "Claude Code · User MCPs"),
    loc("claude-desktop", "claude-desktop", "Claude Desktop"),
    loc("kimi-cli", "kimi-cli", "Kimi Code"),
    loc("kimi-desktop", "kimi-desktop", "Kimi Desktop"),
  ];
  const table = mergeMcpDomains(
    mcpDomains(overview(locations)).filter((d) => d.key === "global"),
    zhProducts,
  );
  assert.deepEqual(
    table.columns.map((c) => c.badge),
    ["terminal", "monitor", "terminal", "monitor"],
  );
});

/// core 的位置先后：agent 一家一家来，用户级在前、各项目在后；Claude Desktop 紧跟 Claude Code（mcp_columns）
const allLocations = (withDesktop: boolean): McpLocation[] => [
  loc("claude-code", "claude-code", "Claude Code · User MCPs"),
  loc(`${P}::claude-code:local`, "claude-code", "Claude Code · Local MCPs", P),
  loc(`${P}::claude-code`, "claude-code", "Claude Code · Project MCPs", P),
  ...(withDesktop ? [loc("claude-desktop", "claude-desktop", "Claude Desktop")] : []),
  loc("codex", "codex", "Codex"),
  loc(`${P}::codex`, "codex", "Codex", P),
  loc("cursor", "cursor", "Cursor"),
  loc(`${P}::cursor`, "cursor", "Cursor", P),
  loc("gemini-cli", "gemini-cli", "Gemini CLI"),
  loc(`${P}::gemini-cli`, "gemini-cli", "Gemini CLI", P),
];

test("用户级：同属 Claude 的 Claude Code、Claude Desktop 合组，组 Claude、角标 终端 / 显示器（#251、#494）", async () => {
  const table = tableOf(allLocations(true), ["global"]);
  assert.deepEqual(heads(table), [
    ["claude-code", "terminal", "Claude"],
    ["claude-desktop", "monitor", "Claude"],
    ["codex", "", ""],
    ["cursor", "", ""],
    ["gemini-cli", "", ""],
  ]);
  // 句子里的名字是产品名（Claude Desktop 照界面语言说「Claude 桌面应用」，#306），不带小标
  assert.deepEqual(
    table.columns.map((c) => c.sentence),
    ["Claude Code", "Claude 桌面应用", "Codex", "Cursor", "Gemini CLI"],
  );
  assert.equal(mcpColumnNote(table.columns[0]), undefined);
});

test("一个品牌只有一列：列头写品牌名、不画组，句子里仍是产品名（只装了 Claude Code，或只装了 Claude Desktop）", () => {
  const code = tableOf(allLocations(false), ["global"]);
  assert.deepEqual(heads(code)[0], ["claude-code", "", ""]);
  assert.equal(code.columns[0].name, "Claude");
  assert.equal(code.columns[0].sentence, "Claude Code");
  const desktopOnly = tableOf(
    [loc("claude-desktop", "claude-desktop", "Claude Desktop"), loc("codex", "codex", "Codex")],
    ["global"],
  );
  assert.deepEqual(
    desktopOnly.columns.map((c) => [c.name, c.sentence, c.group?.name ?? ""]),
    [
      ["Claude", "Claude 桌面应用", ""],
      ["Codex", "Codex", ""],
    ],
  );
});

test("全部：Claude 一组——Claude Code 一列挂终端（#495 合成一列），Claude Desktop 挂显示器", async () => {
  const table = tableOf(allLocations(true), ["global", P]);
  assert.deepEqual(heads(table), [
    ["claude-code", "terminal", "Claude"],
    ["claude-desktop", "monitor", "Claude"],
    ["codex", "", ""],
    ["cursor", "", ""],
    ["gemini-cli", "", ""],
  ]);
  // 写进去的那一处：用户级配置、项目的 .mcp.json；项目的本地配置是同一格里另一处（有它也画 ●）
  const code = table.columns[0];
  assert.deepEqual(
    [...code.targets.values()].map((t) => t.id),
    ["claude-code", `${P}::claude-code`],
  );
  assert.deepEqual(
    [...(code.alt?.values() ?? [])].map((t) => t.id),
    [`${P}::claude-code:local`],
  );
  // 读屏与提示条里的名字就是产品名
  assert.deepEqual(
    table.columns.slice(0, 2).map((c) => c.sentence),
    ["Claude Code", "Claude 桌面应用"],
  );
});

test("只看某个项目：Claude Code 一列，同 全部；没有 Claude Desktop", () => {
  const table = tableOf(allLocations(true), [P]);
  assert.equal(
    table.columns.some((c) => c.harnessId === "claude-desktop"),
    false,
  );
  assert.deepEqual(heads(table), [
    ["claude-code", "", ""],
    ["codex", "", ""],
    ["cursor", "", ""],
    ["gemini-cli", "", ""],
  ]);
  assert.equal(table.columns[0].name, "Claude");
});

test("没装 Claude Desktop：全部 下 Claude 只有 Claude Code 一列，写品牌名、不合组", () => {
  const table = tableOf(allLocations(false), ["global", P]);
  assert.deepEqual(
    table.columns.map((c) => c.id),
    ["claude-code", "codex", "cursor", "gemini-cli"],
  );
  assert.equal(table.columns[0].group, undefined);
  assert.equal(table.columns[0].name, "Claude");
});

test("列只由位置数据推出（#251）：同一品牌两个产品各有一份配置文件就合组，各挂自己产品的角标", () => {
  // 以 Kimi 为例：Kimi Code 与 Kimi 桌面版各写各的 mcp.json（#257 只需在 core 加位置）
  const table = tableOf(
    [
      loc("codex", "codex", "Codex"),
      loc("kimi-cli", "kimi-cli", "Kimi Code"),
      loc("kimi-desktop", "kimi-desktop", "Kimi Desktop"),
    ],
    ["global"],
  );
  assert.deepEqual(heads(table), [
    ["codex", "", ""],
    ["kimi-cli", "terminal", "Kimi"],
    ["kimi-desktop", "monitor", "Kimi"],
  ]);
  assert.equal(table.columns[1].group?.agentId, "kimi-cli");
});

test("品牌名单还没读回来：各列照位置名，不合组（Claude Code 一列）", () => {
  const domains = mcpDomains(overview(allLocations(true)));
  const table = mergeMcpDomains(domains.filter((d) => d.key === "global" || d.key === P));
  assert.deepEqual(
    table.columns.map((c) => [c.id, c.name, c.badge ?? "", c.group?.name ?? ""]),
    [
      ["claude-code", "Claude Code", "", ""],
      ["claude-desktop", "Claude Desktop", "", ""],
      ["codex", "Codex", "", ""],
      ["cursor", "Cursor", "", ""],
      ["gemini-cli", "Gemini CLI", "", ""],
    ],
  );
});

test("位置 id → 列：Claude Code 的用户级、项目的 .mcp.json 与本地配置都是一列（#495）；句子里本地配置分得开", async () => {
  const { mcpColumnOf, mcpLocationSentence, isClaudeLocal } = await import("../src/mcpView.ts");
  assert.equal(mcpColumnOf("claude-code"), "claude-code");
  assert.equal(mcpColumnOf(`${P}::claude-code:local`), "claude-code");
  assert.equal(mcpColumnOf(`${P}::claude-code`), "claude-code");
  assert.equal(mcpColumnOf(`${P}::codex`), "codex");
  const local = loc(`${P}::claude-code:local`, "claude-code", "Claude Code · Local MCPs", P);
  assert.equal(isClaudeLocal({ ...local, selector: "/w/app" }), true);
  assert.equal(mcpLocationSentence(local), "Claude Code 本地配置");
  assert.equal(
    mcpLocationSentence(loc(`${P}::claude-code`, "claude-code", "Claude Code · Project MCPs", P)),
    "Claude Code",
  );
});

test("#494 列头 B′：每一列都画自己的品牌标志，同品牌几列在标志右下角挂角标、不写小字；不画组头与横线；两排、所有列同高", async () => {
  const { default: Matrix } = await import("../src/Matrix.tsx");
  const { render } = await import("./ui-render.ts");
  const claude = { id: "claude", agentId: "claude-code", name: "Claude" };
  const columns = [
    {
      id: "claude-code",
      agentId: "claude-code",
      name: "Claude Code",
      badge: "terminal" as const,
      group: claude,
      count: 3,
      tip: "Claude Code · 3 个已加上",
    },
    {
      id: "claude-desktop",
      agentId: "claude-desktop",
      name: "Claude Desktop",
      badge: "monitor" as const,
      group: claude,
      count: 1,
      tip: "Claude Desktop · 1 个已加上",
    },
    { id: "codex", agentId: "codex", name: "Codex", count: 2, tip: "Codex · 2 个已加上" },
  ];
  const html = render(Matrix, {
    columns,
    rows: [],
    nameLabel: "名称",
    filterText: "",
    onFilterText: () => undefined,
    selected: new Set<string>(),
    onSelectionChange: () => undefined,
    onCell: () => undefined,
    dotWords: "mcp" as const,
  });
  // 没有组头、没有横线
  assert.doesNotMatch(html, /mx-head__group|mx-headgroup/);
  const head = (id: string) => {
    const at = html.indexOf(`data-col="${id}" class="mx-head__col"`);
    return html.slice(at, html.indexOf("</button>", at));
  };
  // 每列：标志（角标挂在标志框里）/ 计数两排，各是一颗排序键；不写名字（#468）、不写小字（#494）
  assert.match(
    head("claude-code"),
    /mx-colbtn__icon[^]*<svg class="mx-colbtn__badge" width="11"[^]*<\/span><span class="mx-colbtn__count">3</,
  );
  assert.match(head("claude-desktop"), /mx-colbtn__badge[^]*mx-colbtn__count">1</);
  assert.doesNotMatch(head("codex"), /mx-colbtn__badge/);
  assert.doesNotMatch(html, /mx-colbtn__scope|mx-colbtn__slot|>Code<|>Desktop</);
  assert.doesNotMatch(html, /Claude Code<\/span>|Claude Desktop<\/span>|>Codex</);
  // 不留品牌间空：各列等宽
  assert.doesNotMatch(html, /padding-right:10px/);
  // 两排各自定高：标志 18 + 下距 4、计数一行高——靠构造等高，不靠内容撑
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  const line = "calc\\(var\\(--size-label\\) \\* var\\(--leading-label\\)\\)";
  assert.match(
    css,
    /\.mx-colbtn__icon \{[^}]*height: 18px;[^}]*margin-bottom: var\(--space-xxs\);/,
  );
  assert.match(css, new RegExp(`\\.mx-colbtn__count \\{[^}]*\\bheight: ${line};`));
  assert.doesNotMatch(css, /mx-colbtn__scope|mx-colbtn__slot|min-height: 19px/);
});

test("没有合组时列头与今天相同：不留小标空位", async () => {
  const { default: Matrix } = await import("../src/Matrix.tsx");
  const { render } = await import("./ui-render.ts");
  const html = render(Matrix, {
    columns: [{ id: "codex", agentId: "codex", name: "Codex", count: 2, tip: "Codex" }],
    rows: [],
    nameLabel: "名称",
    filterText: "",
    onFilterText: () => undefined,
    selected: new Set<string>(),
    onSelectionChange: () => undefined,
    onCell: () => undefined,
  });
  assert.doesNotMatch(html, /mx-head__group|mx-colbtn__slot/);
});
