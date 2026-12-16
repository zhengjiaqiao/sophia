/// `发现` 列表与介绍页的视图模型（spec 2026-09-27-skill-mcp-market R5 R5B R7 R16，AC5）
import assert from "node:assert/strict";
import test from "node:test";
import {
  errorText,
  fallbackText,
  formatInstalls,
  githubUrl,
  installedLine,
  installsText,
  isInstalled,
  mcpConnection,
  mcpFieldFacts,
  mcpNeeds,
  mcpRowLabel,
  mcpSourceLabel,
  needsDocker,
  starFigure,
  starText,
  shownError,
  placeName,
  rateLimited,
  skillKey,
  skillQuery,
  sortSkills,
} from "../src/market/discoverView.ts";
import type { McpDefinitionInput, SkillRow } from "../src/types.ts";

const row = (name: string, installs: number, installedIn: string[] = []): SkillRow => ({
  name,
  repo: "anthropics/skills",
  path: `skills/${name}`,
  installs,
  skillId: null,
  installedIn,
});

test("装过的人：一万以下写整数，一万起写「万」并去掉 .0", () => {
  assert.equal(formatInstalls(0), "0");
  assert.equal(formatInstalls(812), "812");
  assert.equal(formatInstalls(9_999), "9999");
  assert.equal(formatInstalls(10_000), "1 万");
  assert.equal(formatInstalls(124_000), "12.4 万");
  assert.equal(formatInstalls(76_049), "7.6 万");
  assert.equal(formatInstalls(3_577_826), "357.8 万");
  assert.equal(formatInstalls(12_345_678), "1235 万");
  assert.equal(installsText(62_000), "6.2 万人安装过");
  assert.equal(installsText(812), "812 人安装过");
});

test("装过的人：非中文语言没有「万」，数字交给 Intl 的紧凑写法", () => {
  assert.equal(formatInstalls(0, "en"), "0");
  assert.equal(formatInstalls(812, "en"), "812");
  assert.equal(formatInstalls(124_000, "en"), "124K");
  assert.equal(formatInstalls(3_577_826, "en"), "3.6M");
  assert.equal(formatInstalls(Number.NaN, "en"), "0");
  // 句子仍走整句键（数字文本作参数、原数选单复数）；目录里现在只有简体，句子沿用其写法
  assert.match(installsText(62_000, "en"), /^62K /);
  assert.match(installsText(812, "en"), /^812 /);
  // 繁体同样按「万」进位（写法归目录）
  assert.equal(formatInstalls(124_000, "zh-Hant"), "12.4 万");
});

test("已安装：installedIn 非空才算装过（安装键换成状态）", () => {
  assert.equal(isInstalled(row("pdf", 1)), false);
  assert.equal(isInstalled(row("pdf", 1, ["global"])), true);
  assert.equal(isInstalled(row("pdf", 1, ["project:/Users/you/CardBox"])), true);
});

test("排序：装过的人从多到少，一样多时保持原来的先后，不改入参", () => {
  const items = [row("a", 5), row("b", 50), row("c", 5), row("d", 500)];
  const sorted = sortSkills(items);
  assert.deepEqual(
    sorted.map((r) => r.name),
    ["d", "b", "a", "c"],
  );
  assert.deepEqual(
    items.map((r) => r.name),
    ["a", "b", "c", "d"],
  );
});

test("搜 skill 的词：不到 2 个字当没输入，列热门", () => {
  assert.equal(skillQuery(""), "");
  assert.equal(skillQuery(" p "), "");
  assert.equal(skillQuery("表"), "");
  assert.equal(skillQuery(" pdf "), "pdf");
  assert.equal(skillQuery("表格"), "表格");
});

test("行的身份：同名不同仓库、不同路径是两条", () => {
  const a = row("pdf", 1);
  assert.equal(skillKey(a), skillKey({ ...a, installs: 99 }));
  assert.notEqual(skillKey(a), skillKey({ ...a, repo: "x/y" }));
  assert.notEqual(skillKey(a), skillKey({ ...a, path: null }));
});

test("灰面板：连不上时说上次的结果与多久前；没有缓存说随包列表；限流说固定句", () => {
  const now = new Date(2026, 8, 27, 18);
  const sixHoursAgo = now.getTime() / 1000 - 6 * 3600;
  assert.equal(
    fallbackText({ service: "skills.sh", cachedAt: sixHoursAgo, rateLimited: false }, now),
    "现在无法连接 skills.sh，显示的是上次的结果 · 6 小时前",
  );
  assert.equal(
    fallbackText({ service: "MCP 目录", cachedAt: sixHoursAgo, rateLimited: false }, now),
    "现在无法连接 MCP 目录，显示的是上次的结果 · 6 小时前",
  );
  assert.equal(
    fallbackText({ service: "skills.sh", cachedAt: null, rateLimited: false }, now),
    "现在无法连接 skills.sh，显示的是随包附带的列表",
  );
  assert.equal(
    fallbackText({ service: "GitHub", cachedAt: sixHoursAgo, rateLimited: true }, now),
    rateLimited(),
  );
  assert.equal(rateLimited(), "GitHub 暂时限流，稍后再试");
  assert.equal(
    fallbackText({ service: "skills.sh", cachedAt: sixHoursAgo, rateLimited: true }, now),
    "skills.sh 暂时限流，稍后再试",
  );
});

// spec 2026-10-04-local-diagnostics R10 / AC9：读不懂、读到一半断了、限流各说各的，不再一律「无法连接」
test("灰面板：后端给了原因就按原因说（读不懂 / 断了 / 超时接上缓存或随包；限流带等待时间）", () => {
  const now = new Date(2026, 8, 27, 18);
  const sixHoursAgo = now.getTime() / 1000 - 6 * 3600;
  assert.equal(
    fallbackText(
      {
        service: "skills.sh",
        cachedAt: sixHoursAgo,
        rateLimited: false,
        reason: "无法识别 skills.sh 返回的内容",
        detail: "GET https://skills.sh/api/search?… → 200 OK",
      },
      now,
    ),
    "无法识别 skills.sh 返回的内容，显示的是上次的结果 · 6 小时前",
  );
  assert.equal(
    fallbackText(
      {
        service: "skills.sh",
        cachedAt: null,
        rateLimited: false,
        reason: "读取 skills.sh 的内容时连接中断",
      },
      now,
    ),
    "读取 skills.sh 的内容时连接中断，显示的是随包附带的列表",
  );
  assert.equal(
    fallbackText(
      {
        service: "skills.sh",
        cachedAt: sixHoursAgo,
        rateLimited: true,
        reason: "skills.sh 限流了，约 1 分钟后再试",
      },
      now,
    ),
    "skills.sh 限流了，约 1 分钟后再试",
  );
  // 只是连不上：照旧
  assert.equal(
    fallbackText({ service: "skills.sh", cachedAt: null, rateLimited: false, reason: null }, now),
    "现在无法连接 skills.sh，显示的是随包附带的列表",
  );
});

test("命令的错：中文句原样，其余换成兜底句", () => {
  assert.equal(errorText("GitHub 暂时限流，稍后再试", "x"), rateLimited());
  assert.equal(errorText(new Error("网络不通"), "x"), "网络不通");
  assert.equal(errorText("TypeError: fetch failed", "现在取不到"), "现在取不到");
  assert.equal(errorText(undefined, "现在取不到"), "现在取不到");
});

test("装在哪：用户级排前，项目写文件夹名，重名只写一次", () => {
  assert.equal(placeName("global"), "用户级");
  assert.equal(placeName("project:/Users/you/Projects/CardBox"), "CardBox");
  assert.equal(placeName("project:C:\\code\\WeiboAP\\"), "WeiboAP");
  assert.equal(installedLine([]), null);
  assert.equal(installedLine(["project:/Users/you/CardBox", "global"]), "安装在用户级、CardBox");
  assert.equal(installedLine(["global", "global"]), "安装在用户级");
});

const npx: McpDefinitionInput = {
  name: "playwright",
  transport: "stdio",
  command: "npx",
  args: ["-y", "@playwright/mcp@latest"],
};
const remote: McpDefinitionInput = {
  name: "github",
  transport: "http",
  url: "https://api.githubcopilot.com/mcp/",
  headers: { Authorization: "Bearer ${GITHUB_TOKEN}" },
};

test("MCP 要填什么：要登录优先，其次有 API Key，都不是就没有", () => {
  const secret = {
    key: "GITHUB_TOKEN",
    kind: "header" as const,
    required: true,
    secret: true,
  };
  const plain = { key: "ROOT", kind: "env" as const, required: true, secret: false };
  assert.equal(mcpNeeds({ fields: [secret], signIn: false }), "要填 API Key");
  assert.equal(mcpNeeds({ fields: [], signIn: true }), "需要登录");
  assert.equal(mcpNeeds({ fields: [secret], signIn: true }), "需要登录");
  assert.equal(mcpNeeds({ fields: [plain], signIn: false }), null);
  assert.equal(mcpNeeds({ fields: [], signIn: false }), null);
});

test("MCP 运行方式（#276）：本地运行 + 命令，在线服务 + 地址（命令与地址进悬停）", () => {
  assert.deepEqual(mcpConnection(npx), {
    kind: "本地运行",
    text: "npx -y @playwright/mcp@latest",
  });
  assert.deepEqual(mcpConnection(remote), {
    kind: "在线服务",
    text: "https://api.githubcopilot.com/mcp/",
  });
});

test("MCP 要填的：说明当名字（没有说明退回键名）+ 必填 · API Key；没有时说不用填（要登录时补一句）", () => {
  assert.deepEqual(
    mcpFieldFacts({
      fields: [
        {
          key: "GITHUB_TOKEN",
          kind: "header",
          required: true,
          secret: true,
          description: "GitHub 访问令牌，在 github.com/settings/personal-access-tokens 生成",
        },
        { key: "REGION", kind: "env", required: false, secret: false },
      ],
      signIn: false,
    }),
    [
      { key: "GITHUB_TOKEN", label: "GitHub 访问令牌", keyed: false, note: "必填 · API Key" },
      { key: "REGION", label: "REGION", keyed: true, note: "选填" },
    ],
  );
  assert.equal(mcpFieldFacts({ fields: [], signIn: false }), "不用填");
  assert.equal(mcpFieldFacts({ fields: [], signIn: true }), "不用填 · 首次使用时在浏览器里登录");
});

test("离开键：仓库地址指到文件夹", () => {
  assert.equal(githubUrl("anthropics/skills", null), "https://github.com/anthropics/skills");
  assert.equal(
    githubUrl("anthropics/skills", "skills/pdf"),
    "https://github.com/anthropics/skills/tree/HEAD/skills/pdf",
  );
  assert.equal(
    githubUrl("anthropics/skills", "/skills/pdf", "main"),
    "https://github.com/anthropics/skills/tree/main/skills/pdf",
  );
});

test("starText / starFigure：卡来历末尾与榜单读数是 star，近一周写新增；没有 star 写 —、暂无 star（#695）", () => {
  const row = { stars: 66442, weekly: 1234 };
  assert.equal(starText(row, false, "zh-Hans"), "6.6 万 star");
  assert.equal(starText(row, true, "zh-Hans"), "近一周新增 1234 star");
  assert.deepEqual(starFigure(row, false, "zh-Hans"), { value: "6.6 万", unit: "GitHub star" });
  assert.deepEqual(starFigure(row, true, "zh-Hans"), { value: "1234", unit: "近一周新增 star" });
  const none = { stars: null, weekly: null };
  assert.equal(starText(none, false), null);
  assert.deepEqual(starFigure(none, false), { value: "—", unit: "暂无 star" });
  assert.deepEqual(starFigure(none, true), { value: "—", unit: "暂无 star" });
});

test("needsDocker：本机命令是 docker 的要先装 Docker；远程不算", () => {
  assert.equal(needsDocker({ transport: "stdio", command: "docker" }), true);
  assert.equal(needsDocker({ transport: "stdio", command: "npx" }), false);
  assert.equal(needsDocker({ transport: "http", command: null }), false);
});

test("mcpSourceLabel：介绍页署名写数据来自哪份目录，没有 精选 / 官方目录（#695）", () => {
  assert.equal(mcpSourceLabel("github"), "数据来自 GitHub MCP Registry");
  assert.equal(mcpSourceLabel("official"), "数据来自 Official MCP Registry");
});

test("mcpRowLabel：名字 + 发布方，要填 API Key / 需要登录时带上", () => {
  const secret = { key: "K", kind: "env" as const, required: true, secret: true };
  const base = { name: "fetch", publisher: "Anthropic", fields: [], signIn: false };
  assert.equal(mcpRowLabel(base), "fetch，Anthropic");
  assert.equal(mcpRowLabel({ ...base, fields: [secret] }), "fetch，Anthropic，要填 API Key");
  assert.equal(mcpRowLabel({ ...base, signIn: true }), "fetch，Anthropic，需要登录");
  assert.equal(mcpRowLabel(base, "3.4 万 star"), "fetch，Anthropic，3.4 万 star");
});

test("shownError：几路都出错只说一句（排在前面的），相同的句子也只是一句；没错是 null", () => {
  assert.equal(shownError(["精选读不出", "目录读不出"]), "精选读不出");
  assert.equal(shownError([null, "目录读不出"]), "目录读不出");
  assert.equal(shownError(["同一句", "同一句"]), "同一句");
  assert.equal(shownError([null, null]), null);
});
