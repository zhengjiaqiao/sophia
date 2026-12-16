import { test } from "node:test";
import assert from "node:assert/strict";

import {
  listNames,
  mcpCandidateGroups,
  mcpRemoveConfirmBody,
  mcpSourceName,
  mcpSourcesTitle,
  noMcpSourcesText,
  noSourcesText,
  removeConfirmBody,
  removeConfirmTitle,
  sourceNames,
  sourcesTitle,
} from "../src/pages/sourcesView.ts";
import type {
  CandidateSource,
  McpCandidateSource,
  McpSubscribedSource,
  SubscribedSource,
} from "../src/types.ts";

const cardbox = { key: "project:/Users/me/CardBox", label: "CardBox" };
const global = { key: "global", label: "用户级" };

const sub = (over: Partial<SubscribedSource>): SubscribedSource => ({
  id: "/s",
  path: "/s",
  label: "通用仓库",
  shortPath: "~/.agents/skills",
  skills: [],
  skillCount: 0,
  own: false,
  canAutoLink: true,
  autoLink: false,
  autoTargets: [],
  absentVolume: null,
  ...over,
});

const cand = (over: Partial<CandidateSource>): CandidateSource => ({
  id: "/c",
  path: "/c",
  label: "c",
  shortPath: "~/c",
  skills: [],
  skillCount: 0,
  usedIn: [],
  ...over,
});

test("页名固定叫「存放位置」，同页面头那颗键（#503）；空态里专名与汉字之间一个空格，汉字之间不加", () => {
  assert.equal(sourcesTitle(), "存放位置");
  assert.equal(noSourcesText(cardbox), "CardBox 还没有存放位置");
  assert.equal(noSourcesText(global), "用户级还没有存放位置");
});

const WA = "/Users/me/Library/Application Support/WeiboAP";

test("行名与主视图同一个起名函数：项目自己的仓库写来源名，同名来源带去掉共有开头的区分片段", () => {
  const own = sub({
    id: "/cb",
    path: "/Users/me/CardBox/.agents/skills",
    own: true,
    label: "CardBox · 通用仓库",
    shortPath: "~/CardBox/.agents/skills",
    skillCount: 12,
  });
  const a = sub({
    id: "a",
    path: `${WA}/agent_1776847465710_d5z6cowep/skills`,
    label: "WeiboAP",
    shortPath: "~/Library/Application Support/WeiboAP/agent_1776847465710_d5z6cowep/skills",
    skillCount: 29,
  });
  const b = sub({ id: "b", path: `${WA}/agent_1787890675056_m9ac9h594/skills`, label: "WeiboAP" });
  const names = sourceNames([own, a, b, sub({ id: "u" })]);
  assert.deepEqual(
    [...names],
    [
      ["/cb", "CardBox · 通用仓库"],
      // 同名来源的区分片段截短（#575 起同表格页；#484 时这一页写全）
      ["a", "WeiboAP · 1776…"],
      ["b", "WeiboAP · 1787…"],
      ["u", "通用仓库"],
    ],
  );
});

test("同名的 WeiboAP 在 `agent_…/.internal-plugins/skills`：带了 `kind` 不当生效范围，照编号截短（#575）", () => {
  const at = (id: string, agent: string, kind?: SubscribedSource["kind"]) =>
    sub({ id, path: `${WA}/${agent}/.internal-plugins/skills`, label: "WeiboAP", kind });
  const names = sourceNames([
    at("a", "agent_1776847465710_d5z6cowep", { type: "external" }),
    at("b", "agent_1787890675056_m9ac9h594", { type: "external" }),
  ]);
  assert.deepEqual([...names.values()], ["WeiboAP · 1776…", "WeiboAP · 1787…"]);
  // 不带 `kind`（记录里有、这次没发现）时照路径的形状认成生效范围，整段写：core 给 `kind` 就是为了这个
  const guessed = sourceNames([
    at("a", "agent_1776847465710_d5z6cowep"),
    at("b", "agent_1787890675056_m9ac9h594"),
  ]);
  assert.deepEqual(
    [...guessed.values()],
    ["WeiboAP · agent_1776847465710_d5z6cowep", "WeiboAP · agent_1787890675056_m9ac9h594"],
  );
});

test("名字列表：至多 5 个，多了写「等 N 个」", () => {
  assert.equal(listNames(["a", "b"]), "a、b");
  assert.equal(listNames(["a", "b", "c", "d", "e"]), "a、b、c、d、e");
  assert.equal(listNames(["a", "b", "c", "d", "e", "f", "g"]), "a、b、c、d、e 等 7 个");
  assert.equal(listNames([]), "");
});

test("移除的确认标题", () => {
  assert.equal(removeConfirmTitle(cardbox, "WeiboAP"), "在 CardBox 取消订阅 WeiboAP？");
});

test("移除确认正文：skill 与 agent 各自去重；一条都没有时照实说", () => {
  const link = (skill: string | null, agent: string) => ({ skill, agent, targetId: agent });
  assert.equal(
    removeConfirmBody([
      link("excalidraw", "Claude Code"),
      link("excalidraw", "Codex"),
      link("notion", "Claude Code"),
    ]),
    "将从 Claude Code、Codex 中移除这 2 个 skill：excalidraw、notion。文件夹和里面的 skill 都留在原处。",
  );
  // 多于 5 个：等 N 个
  const many = ["a", "b", "c", "d", "e", "f"].map((s) => link(s, "Codex"));
  assert.equal(
    removeConfirmBody(many),
    "将从 Codex 中移除这 6 个 skill：a、b、c、d、e 等 6 个。文件夹和里面的 skill 都留在原处。",
  );
  // 整个 skill 文件夹就是一条软链：另起一句
  assert.equal(
    removeConfirmBody([link("a", "Codex"), link(null, "Cline")]),
    "将从 Codex 中移除这 1 个 skill：a。Cline 将无法使用它的所有 skill。文件夹和里面的 skill 都留在原处。",
  );
  assert.equal(
    removeConfirmBody([]),
    "它的 skill 会从列表中移除，不影响任何 agent。文件夹和里面的 skill 都留在原处。",
  );
});

const mcpSub = (over: Partial<McpSubscribedSource>): McpSubscribedSource => ({
  id: "claude-code",
  label: "Claude Code · User",
  harnessId: "claude-code",
  domain: "global",
  place: "用户级",
  path: "/h/.claude.json",
  unreadable: false,
  services: [],
  own: false,
  autoTargets: [],
  ...over,
});
const mcpCand = (over: Partial<McpCandidateSource>): McpCandidateSource => ({
  ...mcpSub({}),
  usedIn: [],
  ...over,
});

test("MCP 页名与空态", () => {
  // 页名一律「配置文件」，同页面头那颗键（#503；原「管理来源」「自动同步」，MCP 界面不说「同步」）：生效范围在胶囊里
  assert.equal(mcpSourcesTitle(), "配置文件");
  assert.equal(noMcpSourcesText(cardbox), "CardBox 还没有写了 MCP 的配置文件");
});

test("配置文件页的位置名与表格、确认框同一套中文名（#306）：不写 core 的英文 `Claude Code · User`", () => {
  const at = (id: string, label: string, harnessId: string) =>
    mcpSourceName({ id, label, harnessId });
  // Claude Code 合成一列（#495）：用户级与项目的 .mcp.json 都叫 Claude Code，项目的本地配置另说
  assert.equal(at("claude-code", "Claude Code · User MCPs", "claude-code"), "Claude Code");
  assert.equal(
    at("project:/a::claude-code:local", "Claude Code · Local MCPs", "claude-code"),
    "Claude Code 本地配置",
  );
  assert.equal(
    at("project:/a::claude-code", "Claude Code · Project MCPs", "claude-code"),
    "Claude Code",
  );
  assert.equal(at("codex", "Codex", "codex"), "Codex");
  assert.equal(at("project:/a::cursor", "Cursor · Project", "cursor"), "Cursor");
  assert.equal(at("claude-desktop", "Claude Desktop", "claude-desktop"), "Claude 桌面应用");
});

test("MCP 移除：确认正文（服务与位置各自去重；没有时照实说）", () => {
  const item = (name: string, targetId: string) => ({ name, targetId, location: targetId });
  const nameOf = (id: string) => (id === "p" ? "Claude Code 本地配置" : "Codex");
  assert.equal(
    mcpRemoveConfirmBody([item("docs", "p"), item("docs", "c"), item("search", "p")], nameOf),
    "将从 Claude Code 本地配置、Codex 中删除这 2 个服务：docs、search。",
  );
  // 位置名是中文结尾时紧贴（中西文空格只加在西文与汉字之间）
  assert.equal(
    mcpRemoveConfirmBody([item("docs", "d")], () => "Claude 桌面应用"),
    "将从 Claude 桌面应用中删除这 1 个服务：docs。",
  );
  assert.equal(mcpRemoveConfirmBody([], nameOf), "它的服务会从列表中移除，没有需要撤回的配置。");
});

test("MCP 添加来源弹窗的分组：其他项目在用的写在哪用，检测到的写在哪（服务数在行右端），带上服务给来源行外露；空组不出现", () => {
  const groups = mcpCandidateGroups({
    elsewhere: [
      mcpCand({
        id: "codex",
        label: "Codex · User",
        harnessId: "codex",
        usedIn: [{ key: "p", label: "docs-site" }],
      }),
    ],
    detected: [
      mcpCand({
        id: "project:/w/other::cursor",
        label: "Cursor · Project",
        harnessId: "cursor",
        place: "other",
        services: [{ name: "x", portable: true }],
      }),
    ],
  });
  assert.deepEqual(groups, [
    {
      title: "其他项目在用的",
      items: [{ id: "codex", name: "Codex", agent: "Codex", sub: "docs-site 在用", services: [] }],
    },
    {
      title: "检测到的",
      items: [
        {
          id: "project:/w/other::cursor",
          name: "Cursor",
          agent: "Cursor",
          sub: "other",
          services: [{ name: "x", portable: true }],
        },
      ],
    },
  ]);
  assert.deepEqual(mcpCandidateGroups({ elsewhere: [], detected: [] }), []);
});

/// DESIGN「「搬不过去」按目标 agent 判断，不按服务一刀切」：只有几家接得住的服务（用命令生成请求头），
/// 显示的位置里有一家接得住就不标；一家都接不住才标，并说清是哪几家接不住
