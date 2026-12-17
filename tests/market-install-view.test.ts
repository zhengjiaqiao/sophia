import assert from "node:assert/strict";
import test from "node:test";
import { t as say } from "../src/i18n.ts";
import { sentenceSaid } from "./copy.ts";
import { setHome } from "../src/pathText.ts";
import {
  notLinkedReason,
  addLabel,
  agentRows,
  checkedInRows,
  branchOfUrl,
  connectionText,
  defaultChecked,
  defaultInstallLocation,
  downloadLine,
  downloadTip,
  fieldTag,
  fieldText,
  foundLine,
  formatSize,
  githubTreeUrl,
  installLabel,
  jsonHeader,
  landingParts,
  landingTip,
  linkState,
  linkUnrecognized,
  locationOfNav,
  looksLikeGithub,
  mcpInstallBlock,
  mcpInstalledToast,
  keyHintTip,
  keyTrackedNote,
  mcpKeyHint,
  mcpKeyHintClaude,
  mcpTrackedFiles,
  mcpOrigin,
  mcpRowView,
  navOfLocation,
  noAgent,
  noServer,
  noSkill,
  packageOf,
  parseErrorLine,
  parseGithubLink,
  pickAllState,
  pickHeader,
  pickNotice,
  pickOrder,
  placeNotice,
  placeholderFields,
  sameNote,
  skillInstallBlock,
  skillPlanPending,
  skillInstalledToast,
  skillUndoFailure,
  skillNameOf,
  skillRowView,
  takenAgents,
  USER_LOCATION,
  writableCount,
} from "../src/market/installView.ts";
import type {
  AgentDir,
  InstallOutcome,
  McpDefinitionInput,
  McpReport,
  McpTargetCheck,
  SkillInstallPreview,
} from "../src/types.ts";

const HOME = "/Users/you";
const CLAUDE_DESKTOP = "claude-desktop";
setHome(HOME);

const agent = (id: string, name: string, skills = true, mcp = true) => ({
  id,
  name,
  skills,
  mcp,
  mcpTrust: false,
  brand: id,
  brandName: name,
  skillUser: skills ? id : null,
  skillProject: skills ? id : null,
});
const CC = agent("claude-code", "Claude Code");
const CODEX = agent("codex", "Codex");
const CURSOR = agent("cursor", "Cursor");
const GEMINI = agent("gemini-cli", "Gemini CLI");
const OPENCODE = agent("opencode", "OpenCode", true, false);
const CLINE = agent("cline", "Cline", true, false);
const DESKTOP = agent(CLAUDE_DESKTOP, "Claude Desktop", false, true);
const COPILOT = agent("github-copilot", "GitHub Copilot");
/// 已安装的产品（品牌的先后，同一品牌的挨着：Claude Desktop 紧跟 Claude Code）
const INSTALLED = [CC, DESKTOP, CODEX, CURSOR, GEMINI, OPENCODE, CLINE, COPILOT];
/// 设置里 `显示的 agent`
const SHOWN = ["claude-code", "codex", "cursor", "gemini-cli"];
const PROJECT = "project:/Users/you/Project/CardBox";

// ───────── 位置 ─────────

test("位置默认取当前 我的 的位置；全部 时是用户级（R9）", () => {
  assert.equal(defaultInstallLocation("all"), "global");
  assert.equal(defaultInstallLocation("user"), "global");
  assert.equal(defaultInstallLocation(PROJECT), PROJECT);
  // 复用位置页的筛选行：global ↔ user
  assert.equal(navOfLocation("global"), "user");
  assert.equal(navOfLocation(PROJECT), PROJECT);
  assert.equal(locationOfNav("user"), "global");
  assert.equal(locationOfNav("all"), "global");
});

test("生效范围下面：先一句结果，再一行落点路径（#275：用户级 所有项目都能用；项目 只在 CardBox 中能用）", () => {
  assert.deepEqual(landingParts("global", "pdf"), {
    result: "所有项目都能用",
    path: "~/.agents/skills/pdf",
  });
  assert.deepEqual(landingParts(PROJECT, "pdf"), {
    result: "只在 CardBox 中能用",
    path: "~/Project/CardBox/.agents/skills/pdf",
  });
  // 项目名取筛选行的写法（同名项目带区分）；取不到时用文件夹名
  assert.equal(
    landingParts(PROJECT, "pdf", () => "CardBox（工作）").result,
    "只在 CardBox（工作）中能用",
  );
  assert.equal(landingParts(PROJECT, "pdf", () => undefined).result, "只在 CardBox 中能用");
  // 装好几个（从链接安装）：名字写 <名字>
  assert.equal(landingParts("global", null).path, "~/.agents/skills/<名字>");
  // 悬停项目胶囊：这个位置的完整落点
  assert.equal(
    landingTip("/Users/you/Project/CardBox/", "pdf"),
    "/Users/you/Project/CardBox/.agents/skills/pdf",
  );
});

// ───────── 给谁用 / 写进哪些 agent ─────────

test("勾选行：只列名单里的、按名单的先后；skill 只列有 skill 目录的（不列 Claude Desktop）", () => {
  const rows = agentRows("skill", INSTALLED, SHOWN).map((a) => a.id);
  assert.deepEqual(rows, ["claude-code", "codex", "cursor", "gemini-cli"]);
  assert.deepEqual(
    agentRows("skill", INSTALLED, ["gemini-cli", "claude-code"]).map((a) => a.id),
    ["gemini-cli", "claude-code"],
  );
});

// #726：在设置里关掉的 agent（装了、不在名单里）安装页上不列，同表格的列——以前排在后面，MCP 那边还被说成 `没有找到…`
test("勾选行：设置里关掉的已装 agent 不列（skill 与 MCP 都是）；名单里有、没装的也不列", () => {
  const shown = ["claude-code", CLAUDE_DESKTOP, "codex"];
  const ids = (kind: "skill" | "mcp") => agentRows(kind, INSTALLED, shown).map((a) => a.id);
  assert.deepEqual(ids("mcp"), ["claude-code", CLAUDE_DESKTOP, "codex"]);
  assert.deepEqual(ids("skill"), ["claude-code", "codex"]);
  for (const hidden of ["cursor", "gemini-cli", "github-copilot"]) {
    assert.ok(!ids("mcp").includes(hidden), hidden);
    assert.ok(!ids("skill").includes(hidden), hidden);
  }
  // 名单里有、此刻没装的（不在已安装里）不出行
  assert.deepEqual(
    agentRows("mcp", [CC, CODEX], ["claude-code", "cursor", "codex"]).map((a) => a.id),
    ["claude-code", "codex"],
  );
  // 名单是空的：一行都没有
  assert.deepEqual(agentRows("mcp", INSTALLED, []), []);
});

test("勾着的只算此刻在列的：页面开着时在设置里关掉的那家不再算勾着、不交给后端（#726）", () => {
  const before = agentRows("mcp", INSTALLED, ["claude-code", "codex", "cursor"]);
  const checked = defaultChecked(before, ["claude-code", "codex", "cursor"]);
  assert.deepEqual(checked, ["claude-code", "codex", "cursor"]);
  // 关掉 Cursor：名单变了，行跟着变；之前勾着的 cursor 不再算
  const after = agentRows("mcp", INSTALLED, ["claude-code", "codex"]);
  assert.deepEqual(checkedInRows(checked, after), ["claude-code", "codex"]);
});

test("MCP 勾选行：只列能写 MCP 的；名单按品牌，勾着 Claude 时 Claude Desktop 跟 Claude Code 一起在前（#251）", () => {
  const shown = ["claude-code", CLAUDE_DESKTOP, "codex", "gemini-cli", "opencode"];
  const rows = agentRows("mcp", INSTALLED, shown);
  assert.deepEqual(
    rows.map((a) => a.id),
    ["claude-code", CLAUDE_DESKTOP, "codex", "gemini-cli"],
  );
  // 没装 Claude Desktop 就没有这一行
  assert.ok(!agentRows("mcp", [CC, CODEX], SHOWN).some((a) => a.id === CLAUDE_DESKTOP));
  // 能不能写 MCP 看 core 给的标记，不看前端的名单：新接的 agent 只要 core 支持就出现
  const workbuddy = agent("workbuddy", "WorkBuddy");
  assert.deepEqual(
    agentRows("mcp", [CC, workbuddy, OPENCODE], ["claude-code", "workbuddy", "opencode"]).map(
      (a) => a.id,
    ),
    ["claude-code", "workbuddy"],
  );
});

// 评审 #13（#251）：skill 勾选行按「这个位置的 skill 文件夹」出——同一品牌共用一处的合成一行、写品牌名，
// 这个位置没有 skill 文件夹的产品不列（Kimi 桌面版没有项目级）
test("skill 勾选行：Kimi Code 与 Kimi 桌面版在用户级合成一行 `Kimi`；装到项目时只有 Kimi Code；只装了桌面版时项目里不列", () => {
  const kimi = (id: string, name: string, project: string | null) => ({
    ...agent(id, name, true, true),
    brand: "kimi",
    brandName: "Kimi",
    skillUser: "kimi-cli",
    skillProject: project,
  });
  const code = kimi("kimi-cli", "Kimi Code", "kimi-cli");
  const desktop = kimi("kimi-desktop", "Kimi 桌面版", null);
  const both = ["codex", "kimi-cli", "kimi-desktop"];
  const user = agentRows("skill", [CODEX, code, desktop], both, USER_LOCATION);
  assert.deepEqual(
    user.map((a) => [a.id, a.name]),
    [
      ["codex", "Codex"],
      ["kimi-cli", "Kimi"],
    ],
  );
  const project = agentRows("skill", [CODEX, code, desktop], both, PROJECT);
  assert.deepEqual(
    project.map((a) => [a.id, a.name]),
    [
      ["codex", "Codex"],
      ["kimi-cli", "Kimi Code"],
    ],
  );
  assert.deepEqual(
    agentRows("skill", [desktop], ["kimi-desktop"], PROJECT).map((a) => a.id),
    [],
  );
  // 只装了桌面版：用户级那一行照列，名字是它自己的；名单里勾着它，这一行默认勾上
  const alone = agentRows("skill", [desktop], ["kimi-desktop"], USER_LOCATION);
  assert.deepEqual(
    alone.map((a) => [a.id, a.name]),
    [["kimi-cli", "Kimi 桌面版"]],
  );
  assert.deepEqual(defaultChecked(alone, ["kimi-desktop"]), ["kimi-cli"]);
  assert.deepEqual(defaultChecked(user, ["kimi-desktop"]), ["kimi-cli"]);
});

test("默认勾：只勾设置里名单上的（不记上次的选择）；名单按品牌给出产品，不另写谁跟着谁", () => {
  const skillRows = agentRows("skill", INSTALLED, SHOWN);
  assert.deepEqual(defaultChecked(skillRows, SHOWN), SHOWN);
  const withClaude = ["claude-code", CLAUDE_DESKTOP, "codex", "cursor", "gemini-cli"];
  // skill 那边 Claude Desktop 不在勾选行里，名单里有它也不勾
  assert.deepEqual(defaultChecked(skillRows, withClaude), SHOWN);
  const mcpRows = agentRows("mcp", INSTALLED, withClaude);
  assert.deepEqual(defaultChecked(mcpRows, withClaude), withClaude);
  // 名单里没有 Claude：两个都不勾
  assert.deepEqual(defaultChecked(mcpRows, ["codex"]), ["codex"]);
  // 谁勾不勾只看名单，不再写死「Claude Desktop 跟着 Claude Code」
  assert.deepEqual(defaultChecked(mcpRows, ["claude-code"]), ["claude-code"]);
  // 名单里有、但此刻不在列的不勾
  assert.deepEqual(defaultChecked(skillRows, ["gone", "codex"]), ["codex"]);
});

const check = (
  harnessId: string,
  status: McpTargetCheck["status"],
  extra: Partial<McpTargetCheck> = {},
): McpTargetCheck => ({
  harnessId,
  locationId: `global::${harnessId}`,
  status,
  configPath: null,
  writes: status === "ok" || status === "partial" ? ["brave-search"] : [],
  reason: null,
  note: null,
  keyHint: "quiet",
  gitignoreLine: null,
  ...extra,
});

test("MCP 勾选行后面那一句：写不过去的不能勾、就地说原因；部分的能勾、名字后「!」说只写哪几个（#512）；Desktop 勾上才说生效时机", () => {
  const blocked = mcpRowView(
    check("codex", "blocked", { reason: "Codex 里已经有一个不一样的 brave-search" }),
    true,
  );
  assert.equal(blocked.disabledReason, "Codex 里已经有一个不一样的 brave-search");
  assert.equal(blocked.note, "Codex 里已经有一个不一样的 brave-search");

  const reason =
    "只写 filesystem · github 是远程服务器，要在 Claude Desktop 自己的「连接器」里添加";
  const partial = check(CLAUDE_DESKTOP, "partial", { reason, note: "重启 Claude 桌面应用后生效" });
  // 部分写不过去：行后不写小字，名字后一枚「!」——短词 `部分无法添加`，提示框一句一行、各带句号
  const mark = {
    label: "部分无法添加",
    lines: [
      "只写 filesystem。",
      "github 是远程服务器，要在 Claude Desktop 自己的「连接器」里添加。",
    ],
  };
  assert.deepEqual(mcpRowView(partial, false), { mark });
  assert.deepEqual(mcpRowView(partial, true), { note: "重启 Claude 桌面应用后生效", mark });

  const desktop = check(CLAUDE_DESKTOP, "ok", { note: "重启 Claude 桌面应用后生效" });
  assert.deepEqual(mcpRowView(desktop, true), { note: "重启 Claude 桌面应用后生效" });
  assert.deepEqual(mcpRowView(desktop, false), {});
  assert.deepEqual(mcpRowView(check("claude-code", "same"), true), { note: sameNote() });
  assert.deepEqual(mcpRowView(undefined, true), {});
});

test("MCP 勾选行悬停：能勾的行带配置文件路径（主目录写 ~），不能勾的行只说原因（#276）", () => {
  const codex = check("codex", "ok", { configPath: "/Users/you/.codex/config.toml" });
  assert.deepEqual(mcpRowView(codex, true), { path: "~/.codex/config.toml" });
  assert.deepEqual(mcpRowView(codex, false), { path: "~/.codex/config.toml" });
  const same = check("cursor", "same", { configPath: "/Users/you/.cursor/mcp.json" });
  assert.deepEqual(mcpRowView(same, true), { note: sameNote(), path: "~/.cursor/mcp.json" });
  const blocked = mcpRowView(
    check("codex", "blocked", {
      reason: "Codex 里已经有一个不一样的 brave-search",
      configPath: "/Users/you/.codex/config.toml",
    }),
    true,
  );
  assert.equal(blocked.path, undefined);
  assert.equal(
    say("market.mcp.writesTo", { path: "~/.codex/config.toml" }),
    "写入 ~/.codex/config.toml",
  );
});

test("能写的有几个：只数勾上的、能写或部分能写的（一个都没有时安装不可点）", () => {
  const checks = [
    check("claude-code", "ok"),
    check("codex", "blocked"),
    check("gemini-cli", "same"),
    check(CLAUDE_DESKTOP, "partial"),
    check("cursor", "ok"),
  ];
  assert.equal(writableCount(checks, ["claude-code", "codex", "gemini-cli", CLAUDE_DESKTOP]), 2);
  // 检查还没回来：先按勾了几个说
  assert.equal(writableCount(null, ["a", "b", "c"]), 3);
});

test("贴底（skill，#275）：从 GitHub 下载 · 大小；主机名与分支进悬停；计划没回来时只写已知的", () => {
  const preview = (sizeBytes: number | null): SkillInstallPreview => ({
    plan: {
      location: "global",
      storeDir: "/Users/you/.agents/skills",
      createsStore: false,
      items: [],
      directReaders: [],
      links: [],
      agentDirs: [],
    },
    branch: "main",
    downloadUrl: "https://codeload.github.com/anthropics/skills/tar.gz/refs/heads/main",
    sizeBytes,
  });
  assert.equal(downloadLine(preview(2_100_000)), "从 GitHub 下载 · 2.1 MB");
  assert.equal(downloadLine(preview(null)), "从 GitHub 下载");
  assert.equal(downloadLine(null), "从 GitHub 下载");
  // 悬停：主机名 + 分支（计划给的 → 地址里认的 → 调用方知道的）
  assert.deepEqual(downloadTip(preview(2_100_000), null), {
    host: "codeload.github.com",
    branch: "main",
  });
  assert.deepEqual(downloadTip(null, "dev"), { host: "codeload.github.com", branch: "dev" });
  assert.deepEqual(downloadTip(null, null), { host: "codeload.github.com", branch: null });
  // 读链接的结果（从链接安装）同样带下载地址与大小；分支为空时从地址里认
  const link = {
    downloadUrl: "https://codeload.github.com/o/r/tar.gz/refs/heads/trunk",
    sizeBytes: 850_000,
  };
  assert.equal(downloadLine(link), "从 GitHub 下载 · 850 KB");
  assert.deepEqual(downloadTip(link, null), { host: "codeload.github.com", branch: "trunk" });
  assert.equal(
    say("market.install.downloadTip", { host: "codeload.github.com", branch: "main" }),
    "codeload.github.com · 分支 main",
  );
  assert.equal(
    branchOfUrl("https://codeload.github.com/o/r/tar.gz/refs/heads/feature/x"),
    "feature/x",
  );
  assert.equal(formatSize(320), "320 B");
  assert.equal(formatSize(850_000), "850 KB");
  assert.equal(formatSize(2_000_000), "2 MB");
  assert.equal(formatSize(49_950_000), "50 MB");
});

// ───────── 主动作的禁用原因 ─────────

test("安装不可点：落点已有同名 → 原因就是那一句；一个 agent 没勾；一个没选", () => {
  const taken = { blocked: "用户级的通用仓库里已经有 pdf" };
  assert.equal(
    skillInstallBlock({ items: [taken], selected: 1, agents: 2 }),
    "用户级的通用仓库里已经有 pdf",
  );
  assert.equal(
    skillInstallBlock({ items: [{ blocked: null }], selected: 1, agents: 0 }),
    noAgent(),
  );
  assert.equal(skillInstallBlock({ items: [], selected: 0, agents: 2 }), noSkill());
  // 几个里有一个能装：能按
  assert.equal(
    skillInstallBlock({ items: [taken, { blocked: null }], selected: 2, agents: 1 }),
    null,
  );
  // 计划还没回来：不拦（后端装时再判一次）
  assert.equal(skillInstallBlock({ items: [], selected: 1, agents: 1 }), null);
});

test("MCP 不可点：必填的空着、一个 agent 没勾、没名字、勾上的都已经有一样的或都写不进", () => {
  const field = { key: "BRAVE_API_KEY", kind: "env" as const, required: true, secret: true };
  const base = {
    names: ["brave-search"],
    checked: ["claude-code"],
    checks: [check("claude-code", "ok")],
    fields: [field],
    values: {},
  };
  // 没有说明：退回键名
  assert.equal(mcpInstallBlock(base), "请填写 BRAVE_API_KEY");
  assert.equal(
    mcpInstallBlock({ ...base, values: { BRAVE_API_KEY: "   " } }),
    "请填写 BRAVE_API_KEY",
  );
  // 有说明：用说明当名字（#276）
  const token = {
    key: "GITHUB_TOKEN",
    kind: "header" as const,
    required: true,
    secret: true,
    description: "GitHub 访问令牌，在 github.com/settings/personal-access-tokens 生成",
  };
  assert.equal(mcpInstallBlock({ ...base, fields: [token] }), "请填写 GitHub 访问令牌");
  assert.equal(
    mcpInstallBlock({ ...base, fields: [{ ...token, description: "Brave Search API key" }] }),
    "请填写 Brave Search API key",
  );
  assert.equal(mcpInstallBlock({ ...base, values: { BRAVE_API_KEY: "k" } }), null);
  assert.equal(mcpInstallBlock({ ...base, checked: [] }), noAgent());
  assert.equal(mcpInstallBlock({ ...base, names: [] }), noServer());
  assert.equal(mcpInstallBlock({ ...base, names: [""] }), "先给它起个名字");
  assert.equal(
    mcpInstallBlock({ ...base, fields: [], checks: [check("claude-code", "same")] }),
    "勾上的 agent 里已经有一样的 brave-search",
  );
  assert.equal(
    mcpInstallBlock({ ...base, fields: [], checks: [check("claude-code", "blocked")] }),
    "勾上的 agent 都无法写入 brave-search",
  );
  // 选填的空着不拦
  assert.equal(mcpInstallBlock({ ...base, fields: [{ ...field, required: false }] }), null);
  // 填的值里自己带 `${…}`：写进去会被当成变量，同 core 的规则拦住（#428），选填的也拦
  assert.equal(
    mcpInstallBlock({ ...base, values: { BRAVE_API_KEY: "${MY_TOKEN}" } }),
    "BRAVE_API_KEY 的值里有 ${…}，写入后会被当成变量",
  );
  assert.equal(
    mcpInstallBlock({
      ...base,
      fields: [{ ...field, required: false }],
      values: { BRAVE_API_KEY: "Bearer ${X}" },
    }),
    "BRAVE_API_KEY 的值里有 ${…}，写入后会被当成变量",
  );
  assert.equal(mcpInstallBlock({ ...base, values: { BRAVE_API_KEY: "$X {Y}" } }), null);
});

// ───────── 从链接安装 ─────────

test("就地认链接：四种写法认得出，认不出的不发请求（AC7）", () => {
  assert.deepEqual(parseGithubLink("anthropics/skills"), {
    repo: "anthropics/skills",
    branch: null,
    path: null,
  });
  assert.deepEqual(parseGithubLink(" https://github.com/anthropics/skills.git/ "), {
    repo: "anthropics/skills",
    branch: null,
    path: null,
  });
  assert.deepEqual(parseGithubLink("https://github.com/anthropics/skills/tree/main/skills/pdf"), {
    repo: "anthropics/skills",
    branch: "main",
    path: "skills/pdf",
  });
  assert.deepEqual(
    parseGithubLink("https://github.com/anthropics/skills/blob/main/skills/pdf/SKILL.md?plain=1"),
    { repo: "anthropics/skills", branch: "main", path: "skills/pdf" },
  );
  assert.deepEqual(parseGithubLink("github.com/o/r/tree/dev"), {
    repo: "o/r",
    branch: "dev",
    path: null,
  });
  for (const bad of [
    "",
    "https://example.com",
    "https://example.com/o/r",
    "ftp://github.com/o/r",
    "o/r/extra",
    "o r",
    "https://github.com/o",
    "https://github.com/o/r/blob/main/README.md",
    "https://github.com/o/r/tree/main/..",
    "-o/r",
  ]) {
    assert.equal(parseGithubLink(bad), null, bad);
  }
  assert.ok(looksLikeGithub("anthropics/skills"));
  assert.ok(!looksLikeGithub("随便一段话"));
  assert.deepEqual(linkState(""), { kind: "empty" });
  assert.deepEqual(linkState("https://example.com"), { kind: "unrecognized" });
  assert.equal(linkState("o/r").kind, "reading");
  assert.equal(linkUnrecognized(), "只认 GitHub 上的仓库或文件夹链接");
});

test("从链接安装的几句：认出一行、列表表头、主动作、在 GitHub 打开", () => {
  const resolved = {
    repo: "anthropics/skills",
    branch: "main",
    skills: Array.from({ length: 17 }, (_, i) => ({ name: `s${i}`, path: `skills/s${i}` })),
  };
  assert.equal(foundLine(resolved), "anthropics/skills · main · 找到 17 个 skill");
  assert.equal(foundLine({ ...resolved, skills: [] }), "anthropics/skills · main · 没有找到 skill");
  assert.equal(pickHeader(17, 3), "17 个里选了 3");
  assert.equal(installLabel(1), "安装");
  assert.equal(installLabel(3), "安装 3 个");
  assert.equal(
    githubTreeUrl("anthropics/skills", "main", "skills/pdf"),
    "https://github.com/anthropics/skills/tree/main/skills/pdf",
  );
  assert.equal(githubTreeUrl("o/r", null, "a"), "https://github.com/o/r/tree/HEAD/a");
  assert.equal(githubTreeUrl("o/r", "main", null), "https://github.com/o/r");
  assert.equal(skillNameOf("anthropics/skills", "skills/pdf/"), "pdf");
  assert.equal(skillNameOf("me/my-skill", null), "my-skill");
});

// ───────── 粘贴 MCP 配置 ─────────

const github: McpDefinitionInput = {
  name: "github",
  transport: "http",
  url: "https://api.githubcopilot.com/mcp/",
  headers: { Authorization: "Bearer ${GITHUB_PAT}" },
};
const filesystem: McpDefinitionInput = {
  name: "filesystem",
  transport: "stdio",
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-filesystem", "~/My Documents"],
  env: { ROOT: "${ROOT_DIR}", TOKEN: "${GITHUB_PAT}" },
};

test("#320 粘贴配置的错误行：后端的一句已以「第 N 行：」开头（core `parse_error`），只出现一次", () => {
  const message = say("mcp.parse.atLine", { line: 4, message: "少了一个逗号" });
  assert.equal(parseErrorLine({ line: 4, message }), "第 4 行：少了一个逗号");
});

test("粘贴 MCP 配置的几句：表头、主动作、第几行错、连接方式", () => {
  assert.equal(jsonHeader(2, 2), "2 个 · 已选 2");
  assert.equal(addLabel(2), "添加 2 个");
  assert.equal(parseErrorLine({ line: null, message: "认不出这段配置" }), "认不出这段配置");
  assert.equal(connectionText(github), "在线服务 · https://api.githubcopilot.com/mcp/");
  assert.equal(
    connectionText(filesystem),
    '本地运行 · npx -y @modelcontextprotocol/server-filesystem "~/My Documents"',
  );
});

test("要填的：只有空着的 ${…} 占位时才有；同名只列一次，像 API Key 的遮住", () => {
  assert.deepEqual(placeholderFields([{ ...filesystem, env: {} }]), []);
  const fields = placeholderFields([github, filesystem]);
  assert.deepEqual(
    fields.map((f) => [f.key, f.kind, f.secret]),
    [
      ["GITHUB_PAT", "header", true],
      ["ROOT_DIR", "env", false],
    ],
  );
  assert.ok(fields.every((f) => f.required));
  assert.equal(fieldTag({ required: true, secret: true }), "必填 · API Key");
  assert.equal(fieldTag({ required: true, secret: false }), "必填");
  assert.equal(fieldTag({ required: false, secret: false }), "选填");
});

test("要填的一项的写法（#276）：说明当标签、逗号后常显在框下；没有逗号整句当标签；没有说明退回键名", () => {
  assert.deepEqual(
    fieldText({
      key: "GITHUB_TOKEN",
      description: "GitHub 访问令牌，在 github.com/settings/personal-access-tokens 生成",
    }),
    {
      label: "GitHub 访问令牌",
      help: "在 github.com/settings/personal-access-tokens 生成",
      keyed: false,
    },
  );
  assert.deepEqual(fieldText({ key: "BRAVE_API_KEY", description: "Brave Search API key" }), {
    label: "Brave Search API key",
    help: null,
    keyed: false,
  });
  // 官方目录的英文说明里的半角逗号不拆
  assert.deepEqual(fieldText({ key: "K", description: "Your key, from the dashboard" }), {
    label: "Your key, from the dashboard",
    help: null,
    keyed: false,
  });
  for (const description of [undefined, null, "", "   "]) {
    assert.deepEqual(fieldText({ key: "BRAVE_API_KEY", description }), {
      label: "BRAVE_API_KEY",
      help: null,
      keyed: true,
    });
  }
});

test("安装 MCP 的来历（#276）：发布方 + 查看说明（npm / PyPI 上的包指向包的说明页，悬停是包名；其余指向主页）", () => {
  const brave = {
    publisher: "Brave",
    homepage: null,
    definition: {
      name: "brave-search",
      transport: "stdio" as const,
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-brave-search"],
    },
  };
  assert.deepEqual(mcpOrigin(brave), {
    publisher: "Brave",
    leave: {
      label: "查看说明",
      url: "https://www.npmjs.com/package/@modelcontextprotocol/server-brave-search",
      tip: "@modelcontextprotocol/server-brave-search",
    },
  });
  assert.deepEqual(
    mcpOrigin({
      ...brave,
      definition: { name: "f", transport: "stdio", command: "uvx", args: ["mcp-server-fetch"] },
    }).leave,
    {
      label: "查看说明",
      url: "https://pypi.org/project/mcp-server-fetch/",
      tip: "mcp-server-fetch",
    },
  );
  assert.deepEqual(
    packageOf({ name: "x", transport: "stdio", command: "uvx", args: ["mcp-server-fetch"] }),
    {
      registry: "pypi",
      name: "mcp-server-fetch",
    },
  );
  assert.deepEqual(
    packageOf({
      name: "x",
      transport: "stdio",
      command: "docker",
      args: ["run", "-i", "--rm", "-e", "TOKEN", "ghcr.io/github/github-mcp-server"],
    }),
    { registry: "oci", name: "ghcr.io/github/github-mcp-server" },
  );
  assert.deepEqual(
    packageOf({ name: "x", transport: "stdio", command: "npx", args: ["-y", "pkg@1.2.0"] }),
    {
      registry: "npm",
      name: "pkg",
    },
  );
  const remote = mcpOrigin({
    publisher: "GitHub",
    homepage: "https://github.com/github/github-mcp-server",
    definition: github,
  });
  assert.deepEqual(remote.leave, {
    label: "查看说明",
    url: "https://github.com/github/github-mcp-server",
    tip: "https://github.com/github/github-mcp-server",
  });
  // 既没有包也没有主页：没有离开键
  assert.equal(mcpOrigin({ publisher: "GitHub", homepage: null, definition: github }).leave, null);
});

// ───────── 装完那一窗 ─────────

const outcome = (
  installed: string[],
  failed: Record<string, string> = {},
  unlinked: InstallOutcome["unlinked"] = [],
): InstallOutcome => ({
  installed,
  failed,
  links: { entries: [] },
  unlinked,
  records: [],
  undoId: installed.length > 0 ? "u1" : null,
});

test("装 skill 之后：✓ 已安装 pdf（例行）；部分没装上是部分失败；全没装上是 pdf 安装失败 + 原因", () => {
  const ok = skillInstalledToast(outcome(["pdf"]));
  assert.equal(ok.kind, "success");
  assert.equal(ok.tier, "routine");
  assert.equal(say(ok.sentence, { names: "pdf" }), "已安装 pdf");
  assert.deepEqual(ok.names, ["pdf"]);
  const partial = skillInstalledToast(
    outcome(["docx", "pptx"], { pdf: "用户级的通用仓库里已经有 pdf" }),
  );
  assert.equal(partial.kind, "partial");
  assert.deepEqual(partial.tally, { done: 2, failed: 1 });
  assert.equal(partial.reason, "pdf：用户级的通用仓库里已经有 pdf");
  const none = skillInstalledToast(outcome([], { pdf: "下载失败" }));
  assert.equal(none.kind, "cannot");
  assert.equal(say(none.sentence, { names: "pdf" }), "pdf 安装失败");
  assert.equal(none.reason, "下载失败");
});

test("M14 装完：勾了的 agent 那里已有同名的没链上，是部分失败一窗：已安装 pdf · Claude Code 没链上：那里已有同名的", () => {
  const taken = "已有同名的 skill";
  const one = skillInstalledToast(
    outcome(["pdf"], {}, [{ harnessId: "claude-code", name: "pdf", reason: taken }]),
    INSTALLED,
  );
  assert.equal(one.kind, "partial");
  assert.equal(one.tier, "notice");
  assert.equal(say(one.sentence, { names: "pdf" }), "已安装 pdf");
  assert.deepEqual(one.names, ["pdf"]);
  assert.equal(one.tally, undefined, "没有没装上的，不写 1 ✓ · 0 ⊘");
  assert.equal(one.reason, "加到 Claude Code 失败 · 已有同名的 skill");

  const two = skillInstalledToast(
    outcome(["pdf"], {}, [
      { harnessId: "claude-code", name: "pdf", reason: taken },
      { harnessId: "cursor", name: "pdf", reason: taken },
    ]),
    INSTALLED,
  );
  assert.equal(two.kind, "partial");
  assert.equal(two.reason, "加到 Claude Code、Cursor 失败 · 已有同名的 skill");

  // 别的原因照抄后端那一句，按原因分开说
  const mixed = skillInstalledToast(
    outcome(["pdf"], {}, [
      { harnessId: "claude-code", name: "pdf", reason: taken },
      { harnessId: "codex", name: "pdf", reason: "无法写入 Codex 的 skills 目录" },
    ]),
    INSTALLED,
  );
  assert.equal(
    mixed.reason,
    "加到 Claude Code 失败 · 已有同名的 skill；加到 Codex 失败 · 无法写入 Codex 的 skills 目录",
  );
});

test("M14 复审：计划还没回来（不知道哪个 agent 那里已有同名的）时 安装 不能按，说正在检查", () => {
  assert.equal(skillPlanPending(null, null), true);
  assert.equal(skillPlanPending(null, "读不到仓库"), false, "出错了不算在检查，照旧交给后端再判");
  // 换了位置、旧计划还没清掉的那一下：手里的计划（或出错）是上一个位置的，不作数
  assert.equal(skillPlanPending({}, null, true), true);
  assert.equal(skillPlanPending(null, "读不到仓库", true), true);
  assert.equal(skillPlanPending({}, null, false), false);
  assert.equal(
    skillInstallBlock({ items: [], selected: 1, agents: 2, checking: true }),
    "正在检查各 agent",
  );
  // 还没选要装的：先说没选
  assert.equal(skillInstallBlock({ items: [], selected: 0, agents: 2, checking: true }), noSkill());
  assert.equal(
    skillInstallBlock({ items: [{ blocked: null }], selected: 1, agents: 2, checking: false }),
    null,
  );
});

test("M14 装完：全都链上了照旧是 ✓ 已安装 pdf", () => {
  const ok = skillInstalledToast(outcome(["pdf"]), INSTALLED);
  assert.equal(ok.kind, "success");
  assert.equal(ok.tier, "routine");
  assert.equal(ok.reason, undefined);
  assert.equal(say(ok.sentence, { names: "pdf" }), "已安装 pdf");
});

test("M14 装之前：那里已有同名 skill 的 agent 不能勾，名字后就地说原因", () => {
  const dirs: AgentDir[] = [
    { harnessId: "claude-code", dir: "/Users/you/.claude/skills", chosen: false, taken: ["pdf"] },
    { harnessId: "codex", dir: "/Users/you/.codex/skills", chosen: false, taken: [] },
  ];
  const cc = skillRowView(dirs, "claude-code", ["pdf"]);
  assert.equal(cc.disabledReason, "已有同名的 pdf，不会覆盖");
  assert.equal(cc.note, "已有同名的 pdf，不会覆盖");
  assert.deepEqual(skillRowView(dirs, "codex", ["pdf"]), {});
  // 不在表里的（直接读取的、计划还没回来）照常能勾
  assert.deepEqual(skillRowView(dirs, "cline", ["pdf"]), {});
  assert.deepEqual(skillRowView(undefined, "claude-code", ["pdf"]), {});
  // 什么都还没选：不禁用
  assert.deepEqual(skillRowView(dirs, "claude-code", []), {});
  // 装好几个、只有一部分被占：照样能勾（装完的那一窗说哪一个没链上）
  assert.deepEqual(skillRowView(dirs, "claude-code", ["pdf", "docx"]), {});
  assert.deepEqual(takenAgents(dirs, ["pdf"]), ["claude-code"]);
  assert.deepEqual(takenAgents(dirs, ["pdf", "docx"]), []);
});

test("#511 本地已有内容不同的同名：勾选行照常能勾、名字后一句风险提醒；不能替换的照旧不能勾", () => {
  const dirs: AgentDir[] = [
    {
      harnessId: "claude-code",
      dir: "/Users/you/.claude/skills",
      chosen: true,
      taken: [],
      replaces: ["pdf", "docx"],
    },
    { harnessId: "trae", dir: "/Users/you/.trae/skills", chosen: true, taken: ["pdf"] },
  ];
  assert.deepEqual(skillRowView(dirs, "claude-code", ["pdf"]), {
    warn: "已经有 pdf，内容不同，将被覆盖",
  });
  assert.deepEqual(skillRowView(dirs, "claude-code", ["pdf", "docx", "xlsx"]), {
    warn: "已经有 pdf、docx，内容不同，将被覆盖",
  });
  assert.equal(skillRowView(dirs, "trae", ["pdf"]).disabledReason, "已有同名的 pdf，不会覆盖");
  assert.deepEqual(takenAgents(dirs, ["pdf"]), ["trae"], "能替换的不算被占：照样交给后端");
});

test("#552 要被替换的那份有别家的软链接指向它：风险提醒里点名它们；跟着走的那一家照常能勾", () => {
  const agents = [
    { id: "claude-code", name: "Claude Code" },
    { id: "trae", name: "Trae" },
    { id: "cursor", name: "Cursor" },
  ];
  const dirs: AgentDir[] = [
    {
      harnessId: "claude-code",
      dir: "/Users/you/.claude/skills",
      chosen: false,
      taken: [],
      replaces: ["pdf", "docx"],
      linkedBy: { pdf: ["trae"], docx: ["trae", "cursor"] },
    },
    { harnessId: "trae", dir: "/Users/you/.trae/skills", chosen: false, taken: [], has: ["pdf"] },
  ];
  assert.deepEqual(skillRowView(dirs, "claude-code", ["pdf"], agents), {
    warn: "已经有 pdf，内容不同，将被覆盖；Trae 的软链接指向它，覆盖后都将使用新版",
  });
  assert.deepEqual(skillRowView(dirs, "claude-code", ["pdf", "docx"], agents), {
    warn: "已经有 pdf、docx，内容不同，将被覆盖；Trae、Cursor 的软链接指向它，覆盖后都将使用新版",
  });
  assert.deepEqual(skillRowView(dirs, "trae", ["pdf"], agents), {});
  assert.deepEqual(takenAgents(dirs, ["pdf"]), []);
});

test("#511 落点那一句：内容不同是风险提醒（有软链接指向它时另起一句后果），内容相同一句灰字，拒绝的照旧", () => {
  const agents = [
    { id: "claude-code", name: "Claude Code" },
    { id: "codex", name: "Codex" },
  ];
  const base = { name: "pdf", dest: "/Users/you/.agents/skills/pdf", blocked: null };
  const risk = placeNotice(
    { ...base, overwrites: true, linkedBy: ["claude-code", "codex"] },
    "用户级的通用仓库",
    agents,
  );
  assert.equal(risk?.tone, "risk");
  assert.equal(risk?.text, "用户级的通用仓库里已经有 pdf，内容不同，安装后将被覆盖");
  assert.equal(risk?.consequence, "Claude Code、Codex 的软链接指向这里，覆盖后都将使用新版");
  assert.equal(
    placeNotice({ ...base, overwrites: true }, "用户级的通用仓库", agents)?.consequence,
    undefined,
  );
  const same = placeNotice({ ...base, same: true }, "CardBox 的通用仓库", agents);
  assert.deepEqual(same, {
    tone: "same",
    text: "CardBox 的通用仓库里已经有 pdf，内容相同",
    path: base.dest,
  });
  assert.equal(
    placeNotice({ ...base, blocked: "用户级的通用仓库里已经有 pdf" }, "x", agents)?.tone,
    "blocked",
  );
  assert.equal(placeNotice(base, "x", agents), null);
});

test("#511 勾选列表那一句：落点与勾着的 agent 里会被覆盖的几处连成一句；只勾着的才算；同一份一句灰字", () => {
  const agents = [{ id: "claude-code", name: "Claude Code" }];
  const dirs: AgentDir[] = [
    { harnessId: "claude-code", dir: "/c", chosen: true, taken: [], replaces: ["docx", "pdf"] },
  ];
  const store = "用户级的通用仓库";
  assert.deepEqual(
    pickNotice({ name: "pdf", overwrites: true }, store, dirs, ["claude-code"], agents),
    {
      tone: "risk",
      text: "用户级的通用仓库、Claude Code 里已经有，内容不同，将被覆盖",
    },
  );
  assert.deepEqual(pickNotice({ name: "docx" }, store, dirs, ["claude-code"], agents), {
    tone: "risk",
    text: "Claude Code 里已经有，内容不同，将被覆盖",
  });
  assert.equal(
    pickNotice({ name: "docx" }, store, dirs, [], agents),
    null,
    "没勾 Claude Code：不覆盖它",
  );
  assert.deepEqual(pickNotice({ name: "xlsx", same: true }, store, dirs, [], agents), {
    tone: "same",
    text: "用户级的通用仓库里已经有，内容相同",
  });
  assert.equal(pickNotice(undefined, store, dirs, [], agents), null);
});

test("#511 装完那一窗：替换了原有同名文件夹时成功句后接一段", () => {
  const one = skillInstalledToast({ ...outcome(["pdf"]), replaced: 1 });
  assert.deepEqual(one.trail, ["替换了原来那份"]);
  const two = skillInstalledToast({ ...outcome(["pdf", "docx"]), replaced: 2 });
  assert.deepEqual(two.trail, ["替换了原来的 2 份"]);
  assert.equal(skillInstalledToast(outcome(["pdf"])).trail, undefined);
  // 部分失败、有没链上的也说：用户要知道有东西被换走、可以撤销
  const partial = skillInstalledToast({
    ...outcome(["pdf"], {}, [{ harnessId: "trae", name: "pdf", reason: "已有同名的 skill" }]),
    replaced: 1,
  });
  assert.equal(partial.kind, "partial");
  assert.deepEqual(partial.trail, ["替换了原来那份"]);
});

const entry = (
  name: string,
  targetId: string,
  outcome: McpReport["entries"][number]["outcome"],
  message = "",
) => ({
  name,
  targetId,
  outcome,
  message,
  backupPath: null,
});

test("加 MCP 之后（#276）：✓ 已加到 [图标…] brave-search，Desktop 接生效时机；已有一样的跳过不算失败", () => {
  const checks = [
    check("claude-code", "ok"),
    check("codex", "ok"),
    check(CLAUDE_DESKTOP, "ok", { note: "重启 Claude 桌面应用后生效" }),
    check("cursor", "same"),
  ];
  const report: McpReport = {
    entries: [
      entry("brave-search", "global::claude-code", "created"),
      entry("brave-search", "global::codex", "created"),
      entry("brave-search", `global::${CLAUDE_DESKTOP}`, "created"),
      entry("brave-search", "global::cursor", "skipped", "已有一样的定义，跳过"),
    ],
    undoId: "w1",
  };
  const t = mcpInstalledToast(report, checks, [CC, CODEX, DESKTOP, CURSOR], "global");
  assert.equal(t.kind, "success");
  assert.equal(sentenceSaid(t.sentence!), "已加到 [图] 名字");
  assert.deepEqual(t.names, ["brave-search"]);
  assert.deepEqual(
    t.agents.map((a) => a.id),
    ["claude-code", "codex", CLAUDE_DESKTOP],
  );
  // Claude Code 与 Claude 桌面应用同一枚星形：各挂列头那枚角标，Codex 不挂（#500，同 MCP 页的提示条）
  assert.deepEqual(
    t.agents.map((a) => [a.id, a.badge]),
    [
      ["claude-code", "terminal"],
      ["codex", undefined],
      [CLAUDE_DESKTOP, "monitor"],
    ],
  );
  assert.deepEqual(t.trail, ["重启 Claude 桌面应用后生效"]);
  assert.equal(t.reason, undefined);
  // Claude Desktop 第三方模式那一份没写成：仍是成功一行，那一句接在原因的位置（spec 2026-10-05-mcp-claude-3p）
  const NOTE = "第三方模式的那一份没写成：目标配置无法解析或不安全";
  const mirrored = mcpInstalledToast(
    {
      entries: [
        entry("brave-search", "global::claude-code", "created"),
        { ...entry("brave-search", `global::${CLAUDE_DESKTOP}`, "created"), mirrorFailed: NOTE },
      ],
      undoId: "w3",
    },
    checks,
    [CC, DESKTOP],
    "global",
  );
  assert.equal(mirrored.kind, "success");
  assert.equal(mirrored.reason, NOTE);
  assert.deepEqual(mirrored.trail, ["重启 Claude 桌面应用后生效"]);

  const partial = mcpInstalledToast(
    {
      entries: [
        entry("brave-search", "global::claude-code", "created"),
        entry("brave-search", "global::codex", "failed", "无法写入 Codex 的配置文件"),
      ],
      undoId: "w2",
    },
    checks,
    [CC, CODEX],
    "global",
  );
  assert.equal(partial.kind, "partial");
  assert.equal(partial.reason, "无法写入 Codex 的配置文件");
  const none = mcpInstalledToast(
    {
      entries: [entry("brave-search", "global::codex", "failed", "无法写入 Codex 的配置文件")],
      undoId: null,
    },
    checks,
    [CODEX],
    "global",
  );
  assert.equal(none.kind, "cannot");
  assert.equal(sentenceSaid(none.sentence!), "名字 添加失败");
  assert.deepEqual(
    none.agents.map((a) => a.id),
    ["codex"],
  );
  // 写入时被拒（core 记 failed，#428）：一处都没写成，旁边已有一样的跳过也不算成功
  const REFUSED = "GITHUB_TOKEN 的值里有 ${…}，写入后会被当成变量";
  const refused = mcpInstalledToast(
    {
      entries: [
        entry("github", "global::claude-code", "failed", REFUSED),
        entry("github", "global::cursor", "skipped", "已有一样的定义，跳过"),
      ],
      undoId: null,
    },
    checks,
    [CC, CURSOR],
    "global",
  );
  assert.equal(refused.kind, "cannot");
  assert.deepEqual(refused.names, ["github"]);
  assert.equal(refused.reason, REFUSED);
  // 全是已有一样的跳过：照旧不算失败
  const same = mcpInstalledToast(
    {
      entries: [entry("github", "global::cursor", "skipped", "已有一样的定义，跳过")],
      undoId: null,
    },
    checks,
    [CURSOR],
    "global",
  );
  assert.equal(same.kind, "success");
});

test("从链接安装的列表：能装的排前面、装过的沉底，各自保持先后；全选只看能装的（空框 / 半选 / 勾）", () => {
  const skills = ["a", "b", "c", "d", "e"].map((name) => ({ path: `skills/${name}`, name }));
  const done = new Set(["skills/a", "skills/c"]);
  const blockedOf = (path: string) => (done.has(path) ? "已经有了" : null);
  assert.deepEqual(
    pickOrder(skills, blockedOf).map((s) => s.name),
    ["b", "d", "e", "a", "c"],
  );
  assert.equal(pickAllState(0, 3), false);
  assert.equal(pickAllState(2, 3), "mixed");
  assert.equal(pickAllState(3, 3), true);
  // 一个能装的都没有：空框（那一行灰着说原因）
  assert.equal(pickAllState(0, 0), false);
});

test("全选那一行：三态框、钉在顶上、个数；都装过了时灰着说原因", async () => {
  const { render } = await import("./ui-render.ts");
  const { PickRow } = await import("../src/market/InstallParts.tsx");
  const base = {
    label: "全部可安装的",
    name: "全部可安装的",
    onChange: () => undefined,
    pinned: true,
  };
  const mixed = render(PickRow, { ...base, checked: "mixed" as const, detail: "12 个" });
  assert.match(mixed, /class="install-pick is-pinned"/);
  assert.match(mixed, /aria-checked="mixed"/);
  assert.match(mixed, /12 个/);
  const none = render(PickRow, { ...base, checked: false, blocked: "都已经装过了" });
  assert.match(none, /class="install-pick is-blocked is-pinned"/);
  assert.match(none, /都已经装过了/);
});

test("从链接安装的一行：仓库内路径不常显，悬停名字时出（第二层，等宽，#321）；不能勾的行也出", async () => {
  const { render } = await import("./ui-render.ts");
  const { PickRow } = await import("../src/market/InstallParts.tsx");
  const { Mono } = await import("../src/ui/index.ts");
  const { createElement } = await import("react");
  const base = { label: "docx", name: "docx", onChange: () => undefined, checked: true };
  const tip = createElement(Mono, { inherit: true }, "skills/docx");
  const row = render(PickRow, { ...base, tip });
  assert.match(row, /<span class="install-pick__detail"><\/span>/);
  assert.match(row, /role="tooltip"[^>]*><span class="ss-mono[^"]*">skills\/docx</);
  const blocked = render(PickRow, { ...base, tip, blocked: "用户级的通用仓库里已经有 docx" });
  assert.match(blocked, /用户级的通用仓库里已经有 docx/);
  assert.match(blocked, /role="tooltip"[^>]*><span class="ss-mono[^"]*">skills\/docx</);
});

test("MCP 勾选行：主句只说结果，无法保留的字段名进第二层（悬停，#321）", async () => {
  const { mcpRowView } = await import("../src/market/installView.ts");
  const base = {
    harnessId: "codex",
    locationId: "global::codex",
    configPath: "/Users/me/.codex/config.toml",
    writes: [],
    note: null,
    keyHint: "quiet" as const,
    gitignoreLine: null,
  };
  const blocked = mcpRowView(
    { ...base, status: "blocked", reason: "部分设置无法保留", detail: "disabled、trust" },
    false,
  );
  assert.deepEqual(blocked, {
    disabledReason: "部分设置无法保留",
    note: "部分设置无法保留",
    detail: "disabled、trust",
  });
  const ok = mcpRowView({ ...base, status: "ok", reason: null, detail: null }, true);
  assert.equal(ok.detail, undefined);
  assert.match(ok.path ?? "", /\.codex\/config\.toml$/);
});

test("API Key 提醒（S19、#492）：只有「第一次暴露进仓库」才出「不随仓库提交」；没勾、写不过去的不算", async () => {
  const remind = (id: string, line: string, extra: Partial<McpTargetCheck> = {}) =>
    check(id, "ok", { keyHint: "remind", gitignoreLine: line, ...extra });
  const cases: [McpTargetCheck["keyHint"], boolean][] = [
    ["quiet", false],
    ["sourceCommitted", false],
    ["autoIgnore", false],
    ["tracked", false],
    ["remind", true],
  ];
  for (const [keyHint, shown] of cases) {
    const files = mcpKeyHint([remind("cursor", ".cursor/mcp.json", { keyHint })], ["cursor"]);
    assert.equal(files.length > 0, shown, keyHint);
  }
  // 要写进仓库的那个 agent 没勾、或整个写不过去：不出
  assert.deepEqual(mcpKeyHint([remind("cursor", ".cursor/mcp.json")], []), []);
  assert.deepEqual(
    mcpKeyHint([remind("cursor", ".cursor/mcp.json", { status: "blocked" })], ["cursor"]),
    [],
  );
  assert.deepEqual(
    mcpKeyHint([remind("cursor", ".cursor/mcp.json", { status: "partial" })], ["cursor"]),
    [".cursor/mcp.json"],
  );
  // 检查还没回来：先不出
  assert.deepEqual(mcpKeyHint(null, ["cursor"]), []);
  // Claude Code 不在 .gitignore 的文件里（勾上改存到本地配置，#492）：另有一问
  const checks = [remind("claude-code", "/.mcp.json"), remind("cursor", ".cursor/mcp.json")];
  const both = mcpKeyHint(checks, ["claude-code", "cursor"]);
  assert.deepEqual(both, [".cursor/mcp.json"]);
  assert.equal(mcpKeyHintClaude(checks, ["claude-code", "cursor"]), true);
  assert.equal(mcpKeyHintClaude(checks, ["cursor"]), false, "没勾 Claude Code");
  assert.equal(mcpKeyHintClaude([check("claude-code", "ok")], ["claude-code"]), false);
  // .mcp.json 已被跟踪的 Claude Code 也给勾选：改写本地配置挡得住（#495 审查 D5）
  assert.equal(
    mcpKeyHintClaude(
      [remind("claude-code", "/.mcp.json", { keyHint: "tracked" })],
      ["claude-code"],
    ),
    true,
  );

  // 提示框：不勾会怎样、勾上各家怎么处理（Claude Code 改存本地配置，别的文件加进项目的 .gitignore）
  const HEAD = "不勾的话，API Key 等敏感信息会随下一次提交进仓库。";
  assert.equal(
    keyHintTip(both, "sophia", true),
    `${HEAD}勾上就只留在这台电脑上：Claude Code 改存到本地配置，.cursor/mcp.json 加进 sophia 的 .gitignore`,
  );
  assert.equal(
    keyHintTip(both, "我的项目"),
    `${HEAD}勾上就把 .cursor/mcp.json 加进我的项目的 .gitignore，只留在这台电脑上`,
  );
  assert.equal(keyHintTip([], "sophia", true), `${HEAD}勾上就改存到本地配置，只留在这台电脑上`);

  // 没有灰字句；勾选行默认不勾，解释在提示框里
  const { render } = await import("./ui-render.ts");
  const { KeyHintBlock } = await import("../src/market/InstallParts.tsx");
  const tip = keyHintTip(both, "sophia", true);
  const html = render(KeyHintBlock, {
    checked: false,
    onChange: () => undefined,
    tip,
    tracked: null,
  });
  assert.doesNotMatch(html, /会随仓库提交/);
  assert.doesNotMatch(html, /ss-note/);
  assert.match(html, /role="checkbox" aria-checked="false"/);
  // 表单里附加的一个选项：勾选行小档（名字 13，跟着「要填的」的小字走）
  assert.match(html, /class="ss-checkrow ss-checkrow--small"/);
  assert.match(html, /不随仓库提交/);
  assert.match(html, /role="tooltip"/);
  assert.ok(html.includes("Claude Code 改存到本地配置"));
  assert.match(
    render(KeyHintBlock, { checked: true, onChange: () => undefined, tip, tracked: null }),
    /aria-checked="true"/,
  );

  // 有「要填的」时放在那一块最后（说明句下面）；没有时由页面放在「给谁用」最后
  const { FieldsBlock } = await import("../src/market/InstallParts.tsx");
  const fields = render(FieldsBlock, {
    fields: [{ key: "BRAVE_API_KEY", kind: "env", required: true, secret: true }],
    values: {},
    onChange: () => undefined,
    footer: "＠勾选",
  });
  assert.ok(
    fields.indexOf("API Key 只保存在所选 agent 中，Sophia 不保留") < fields.indexOf("＠勾选"),
    "勾选在说明句下面",
  );
});

test("勾了「不随仓库提交」却没加进 .gitignore：仍是成功一行，原因接在后面", () => {
  const FAIL = "没能加进 .gitignore：没有写入权限，没动";
  const t = mcpInstalledToast(
    {
      entries: [entry("brave-search", "project:/p::cursor", "created")],
      undoId: "w9",
      gitignoreFailed: FAIL,
    },
    [check("cursor", "ok", { locationId: "project:/p::cursor", keyHint: "remind" })],
    [CURSOR],
    "project:/p",
  );
  assert.equal(t.kind, "success");
  assert.equal(t.reason, FAIL);
  // 同时另一处没写成（部分失败）、或第三方模式那一份也没写成：两句都说，不互相遮住
  const partial = mcpInstalledToast(
    {
      entries: [
        entry("brave-search", "project:/p::cursor", "created"),
        entry("brave-search", "project:/p::codex", "failed", "无法写入 Codex 的配置文件"),
      ],
      undoId: "w10",
      gitignoreFailed: FAIL,
    },
    [check("cursor", "ok"), check("codex", "ok")],
    [CURSOR, CODEX],
    "project:/p",
  );
  assert.equal(partial.kind, "partial");
  assert.equal(partial.reason, `无法写入 Codex 的配置文件 · ${FAIL}`);
  const NOTE = "第三方模式的那一份没写成：目标配置无法解析或不安全";
  const both = mcpInstalledToast(
    {
      entries: [{ ...entry("brave-search", "project:/p::cursor", "created"), mirrorFailed: NOTE }],
      undoId: "w11",
      gitignoreFailed: FAIL,
    },
    [check("cursor", "ok")],
    [CURSOR],
    "project:/p",
  );
  assert.equal(both.reason, `${NOTE} · ${FAIL}`);
});

test("API Key 提醒：目标文件已被 git 跟踪（加进 .gitignore 也挡不住）——不出勾选，换成一句说明", async () => {
  const tracked = (id: string, line: string, extra: Partial<McpTargetCheck> = {}) =>
    check(id, "ok", { keyHint: "tracked", gitignoreLine: line, ...extra });
  assert.deepEqual(mcpTrackedFiles([tracked("cursor", ".cursor/mcp.json")], ["cursor"]), [
    ".cursor/mcp.json",
  ]);
  // Claude Code 的 .mcp.json 被跟踪：不在这一句里，给的是勾选（改写本地配置，#495 审查 D5）
  assert.deepEqual(mcpTrackedFiles([tracked("claude-code", "/.mcp.json")], ["claude-code"]), []);
  // 没勾、写不过去、检查没回来、不是 tracked 的：不算
  assert.deepEqual(mcpTrackedFiles([tracked("cursor", ".cursor/mcp.json")], []), []);
  assert.deepEqual(
    mcpTrackedFiles([tracked("cursor", ".cursor/mcp.json", { status: "blocked" })], ["cursor"]),
    [],
  );
  assert.deepEqual(mcpTrackedFiles(null, ["cursor"]), []);
  assert.deepEqual(
    mcpTrackedFiles(
      [check("cursor", "ok", { keyHint: "remind", gitignoreLine: ".cursor/mcp.json" })],
      ["cursor"],
    ),
    [],
  );
  // 一律写出是哪几个文件（去掉开头的 `/`）：这一句在「!」的提示框里，「这个文件」指不清（#512）；句子的单复数跟着文件数
  assert.equal(
    keyTrackedNote(["/.mcp.json"]),
    ".mcp.json 已在仓库里，API Key 等敏感信息会随下一次提交上去",
  );
  assert.equal(
    keyTrackedNote(["/.mcp.json", ".cursor/mcp.json"]),
    ".mcp.json、.cursor/mcp.json 已在仓库里，API Key 等敏感信息会随下一次提交上去",
  );
  // 在原来勾选的位置：一枚「!」说明记号键（#512 对齐 #498），短词 `含 API Key`，那一句（补上句号）进提示框与读屏名
  const { render } = await import("./ui-render.ts");
  const { KeyHintBlock } = await import("../src/market/InstallParts.tsx");
  const note = keyTrackedNote(["/.mcp.json"]);
  const only = render(KeyHintBlock, {
    checked: false,
    onChange: () => undefined,
    tip: null,
    tracked: note,
  });
  const sentence = ".mcp.json 已在仓库里，API Key 等敏感信息会随下一次提交上去。";
  assert.doesNotMatch(only, /class="ss-note"/);
  assert.match(only, /class="install-keyhint-mark"><span class="ss-tipwrap is-explain"><button type="button" class="ss-hintmark ss-hintmark--warn has-label"/);
  assert.ok(only.includes(`aria-label="${sentence}"`));
  assert.match(only, /class="ss-hintmark__label">含 API Key</);
  assert.doesNotMatch(only, /role="checkbox"/);
  // 有要提醒的另一个文件时：勾选照出，记号跟在勾选行名字后、在行这颗键外面（不套按钮），勾选行一并念出那一句
  const both = render(KeyHintBlock, {
    checked: false,
    onChange: () => undefined,
    tip: keyHintTip([".cursor/mcp.json"], "sophia"),
    tracked: note,
  });
  assert.doesNotMatch(both, /class="ss-note"/);
  const row = both.slice(both.indexOf('role="checkbox"'), both.indexOf("</button>"));
  assert.doesNotMatch(row, /ss-hintmark/);
  assert.match(both, /<span class="ss-checkrow__after"><span class="ss-tipwrap is-explain"><button[^>]*class="ss-hintmark ss-hintmark--warn/);
  const described = /role="checkbox" aria-checked="false" aria-describedby="([^"]+)"/.exec(both);
  assert.ok(described, both);
  const ids = described[1].split(" ");
  assert.ok(ids.some((id) => both.includes(`id="${id}" hidden="">${sentence}<`)), both);
});

test("没链上：分不出原因（原因为空）只写主句，不带冒号", () => {
  const agents = [{ id: "codex", name: "Codex" }];
  assert.equal(
    notLinkedReason([{ harnessId: "codex", name: "pdf", reason: "" }], agents),
    "加到 Codex 失败",
  );
});

// ---- 撤销 skill 的报告（#561）：后端撤不成也返回 Ok(SyncReport)，失败在条目里 ----

const undoEntry = (
  kind: "create" | "deleteSource" | "unlink",
  name: string,
  outcome: { status: "created" | "removed" | "skipped" } | { status: "failed"; reason: string },
) => ({
  action: { kind, itemName: name, sourcePath: `/held/${name}`, targetPath: `/s/${name}`, target: "/s" },
  outcome,
});

test("撤销 skill：报告里都成了（或跳过）时不算失败", () => {
  assert.equal(skillUndoFailure({ entries: [] }), null);
  assert.equal(
    skillUndoFailure({
      entries: [
        undoEntry("unlink", "pdf", { status: "removed" }),
        undoEntry("deleteSource", "pdf", { status: "removed" }),
        undoEntry("create", "pdf", { status: "created" }),
        undoEntry("unlink", "pdf", { status: "skipped" }),
      ],
    }),
    null,
  );
});

test("撤销 skill：有失败条目时说原因；放回旧版那一条先于新版挪不走那一条（说清旧版没放回）", () => {
  const occupied = say("market.undo.origOccupied");
  assert.equal(
    skillUndoFailure({
      entries: [
        undoEntry("deleteSource", "pdf", { status: "failed", reason: say("market.undo.placedGone") }),
        undoEntry("create", "pdf", { status: "failed", reason: occupied }),
      ],
    }),
    occupied,
  );
  // 没有放回那一步（新装的）：第一条失败的原因
  assert.equal(
    skillUndoFailure({
      entries: [
        undoEntry("unlink", "pdf", { status: "removed" }),
        undoEntry("deleteSource", "pdf", { status: "failed", reason: "移走已安装的文件夹失败" }),
      ],
    }),
    "移走已安装的文件夹失败",
  );
});

test("撤销 skill：一部分撤成了时说清哪几份没撤成", () => {
  const reason = skillUndoFailure({
    entries: [
      undoEntry("deleteSource", "pdf", { status: "removed" }),
      undoEntry("deleteSource", "docx", { status: "removed" }),
      undoEntry("deleteSource", "xlsx", { status: "failed", reason: "移走已安装的文件夹失败" }),
    ],
  });
  assert.equal(reason, "已撤销 pdf 和 docx，xlsx 未撤销 · 移走已安装的文件夹失败");
});
