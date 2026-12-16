/// 存放位置页 / 配置文件页（DESIGN「位置页 › 存放位置页」「配置文件页」）：二级页，按生效范围分节（`ScopedSources.tsx`），
/// 节头「自动同步到」选这个范围同步到哪些 agent，每行＝名字 + 数 + 悬停才出的 `打开 ↗` `移除` ｜ 自动同步开关。
/// 配置文件页（#646）照存放位置页改：没有 `+`、开关默认关、勾的是 agent、跳过来源自己那家
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { render } from "./ui-render.ts";

const { McpSourcesPage } = await import("../src/pages/McpSourcesPage.tsx");
const { SourceLine } = await import("../src/pages/ScopedSources.tsx");

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const row = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  path: `/Users/me/code/CardBox/${id}`,
  own: true,
  items: [{ name: "a" }, { name: "b" }, { name: "c" }],
  autoSync: false,
  ...over,
});

const state = (noun: "skill" | "MCP") => ({
  data: null,
  model: { noun },
  domain: { key: "project:/Users/me/code/CardBox", label: "CardBox" },
  askRemove: async () => undefined,
  removeBusy: null,
  host: null,
  pageHost: null,
  claimHost: () => () => undefined,
  confirming: false,
  say: () => undefined,
});

const line = (
  noun: "skill" | "MCP",
  r: ReturnType<typeof row>,
  agents: { id: string; label: string; on: boolean }[],
  on = r.autoSync,
) =>
  render(SourceLine, {
    state: state(noun) as never,
    row: r as never,
    place: "CardBox",
    on,
    agents,
    landed: false,
    onToggle: () => undefined,
    onReveal: () => undefined,
  });

const both = [
  { id: "claude-code", label: "Claude Code", on: true },
  { id: "codex", label: "Codex", on: true },
];

test("配置文件页：页名 `配置文件`、没有 `+`（MCP 不再添加来源）；分节与存放位置页同一套组件", () => {
  const html = render(McpSourcesPage, {
    keys: ["global", "project:/Users/me/code/CardBox"],
    placeName: (k: string) => (k === "global" ? "用户级" : "CardBox"),
    modelOf: () => ({ noun: "MCP" }) as never,
    version: 0,
    onChange: async () => undefined,
    onClose: () => undefined,
  });
  assert.match(html, /role="region" aria-label="配置文件"/);
  assert.match(html, /aria-label="返回"/);
  assert.doesNotMatch(html, /ss-btn--add/);
  // 旧的表格排法（范围胶囊、列头、目标框一行一个）整个去掉
  assert.doesNotMatch(html, /按生效范围筛选|srcpage__|srcline/);
  for (const page of ["../src/pages/McpSourcesPage.tsx", "../src/pages/SkillSourcesPage.tsx"])
    assert.match(read(page), /<SourcesSection\b/, page);
});

test("配置文件页一行：名字 + `N 个服务` + 开关；`打开 ↗` 悬停才出；自己的配置没有 `移除`、订阅的别处配置有", () => {
  const own = line("MCP", row("local", "Claude Code 本地配置"), both);
  assert.match(own, /scopesrc__label">Claude Code 本地配置</);
  assert.match(own, /scopesrc__count">3 个服务</);
  assert.match(own, /打开/);
  assert.doesNotMatch(own, /sources\.folder\.remove|>移除</);
  const other = line("MCP", row("u", "用户级 · Claude Code", { own: false }), both);
  assert.match(other, />移除</);
});

test("配置文件页的开关默认关，提示框点名范围、文件与去向（不含来源自己那家）", () => {
  const off = line("MCP", row("local", "Claude Code 本地配置", { agent: "claude-code" }), both);
  assert.match(off, /role="switch"[^>]*aria-checked="false"/);
  assert.match(off, /CardBox 的 Claude Code 本地配置里以后新出现的服务不会自动加到别家。/);
  const on = line(
    "MCP",
    row("local", "Claude Code 本地配置", { agent: "claude-code", autoSync: true }),
    both,
  );
  assert.match(on, /role="switch"[^>]*aria-checked="true"/);
  assert.match(on, /CardBox 的 Claude Code 本地配置里以后新出现的服务，会自动加到 Codex。/);
});

test("这一节只勾了来源自己那家：那一行开关停用、说原因；一家都没勾：全部停用", () => {
  const onlyCodex = [
    { id: "claude-code", label: "Claude Code", on: false },
    { id: "codex", label: "Codex", on: true },
  ];
  const self = line("MCP", row("codex", "Codex", { agent: "codex" }), onlyCodex);
  assert.match(self, /role="switch"[^>]*disabled=""/);
  assert.match(self, /这里只勾了 Codex 自己，没有别家可同步/);
  const fine = line(
    "MCP",
    row("local", "Claude Code 本地配置", { agent: "claude-code" }),
    onlyCodex,
  );
  assert.doesNotMatch(fine, /role="switch"[^>]*disabled=""/);
  const none = line(
    "MCP",
    row("local", "Claude Code 本地配置", { agent: "claude-code" }),
    onlyCodex.map((a) => ({ ...a, on: false })),
  );
  assert.match(none, /先在上面选同步到哪些 agent/);
});

test("存放位置页一行照旧：`N 个 skill`、开关提示说链接", () => {
  const html = line("skill", row("u", "通用仓库", { autoSync: true }), both);
  assert.match(html, /scopesrc__count">3 个 skill</);
  assert.match(html, /通用仓库里以后新出现的 skill，会自动链接到 Claude Code、Codex。/);
});

test("「自动同步到」菜单：项目里的 Claude Code 那一项带副行；菜单标题按页说 skill / 服务", () => {
  const src = read("../src/pages/ScopedSources.tsx");
  assert.match(src, /<MenuItem[^>]*\n?[^>]*kind="check"[\s\S]*?sub=\{syncItemSub\(a\)\}/);
  assert.match(src, /const menuTitle = syncMenuTitle\(noun\);/);
  // 勾选与开关走数据源，两页各接各的命令
  const model = read("../src/pages/sourcesModel.ts");
  assert.match(
    model,
    /setAutoSync: \(row, on\) => api\.setMcpSourceSync\(domain\.key, row\.id, on\)/,
  );
  assert.match(
    model,
    /setSyncAgent: \(id, on\) => api\.setMcpScopeSyncAgent\(domain\.key, id, on\)/,
  );
});
