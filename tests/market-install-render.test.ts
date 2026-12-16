import assert from "node:assert/strict";
import test from "node:test";
import { render } from "./ui-render.ts";
import type { MarketService } from "../src/market/service.ts";

const { InstallPage, InstallManyPage } = await import("../src/market/InstallPage.tsx");
const { McpInstallPage } = await import("../src/market/McpInstallPage.tsx");
const { LinkPage } = await import("../src/market/LinkPage.tsx");
const { JsonPage } = await import("../src/market/JsonPage.tsx");

/// 静态渲染只画第一帧：计划、解析这些要等 effect 的都还没回来
const never = <T>() => new Promise<T>(() => {});
const service: MarketService = {
  planSkillInstall: never,
  installSkill: never,
  resolveLink: never,
  planMcpInstall: never,
  installMcp: never,
  parseMcpJson: never,
  undoSkill: never,
  undoMcp: never,
  reveal: () => {},
  openUrl: () => {},
  readClipboard: async () => "",
};

const places = {
  recent: [
    {
      key: "project:/Users/you/Project/CardBox",
      label: "CardBox",
      path: "/Users/you/Project/CardBox",
    },
  ],
  sorted: [
    {
      key: "project:/Users/you/Project/CardBox",
      label: "CardBox",
      path: "/Users/you/Project/CardBox",
    },
  ],
};
/// 已安装的产品（品牌的先后）：能不能装 skill、写 MCP、属于哪个品牌由 core 给
const agents = [
  {
    id: "claude-code",
    name: "Claude Code",
    skills: true,
    mcp: true,
    brand: "claude",
    brandName: "Claude",
    skillUser: "claude-code",
    skillProject: "claude-code",
  },
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    skills: false,
    mcp: true,
    brand: "claude",
    brandName: "Claude",
    skillUser: null,
    skillProject: null,
  },
  {
    id: "codex",
    name: "Codex",
    skills: true,
    mcp: true,
    brand: "codex",
    brandName: "Codex",
    skillUser: "codex",
    skillProject: "codex",
  },
  {
    id: "cline",
    name: "Cline",
    skills: true,
    mcp: false,
    brand: "cline",
    brandName: "Cline",
    skillUser: "cline",
    skillProject: "cline",
  },
];
const base = {
  mine: "all" as const,
  places,
  agents,
  /// 设置里勾着 Claude、Codex 两个品牌：名单给出这两个品牌下装了的产品
  shown: ["claude-code", "claude-desktop", "codex"],
  onClose: () => {},
  service,
};

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("安装 skill（画板 06；#275）：来历、生效范围（没有 全部）、结果一句 + 落点路径、给谁用、贴底 取消 + 安装", () => {
  const html = render(InstallPage, {
    ...base,
    skill: {
      name: "pdf",
      repo: "anthropics/skills",
      path: "skills/pdf",
      branch: "main",
      description: "读、写、合并、拆分 PDF，填表单、抽表格。",
    },
    onDone: () => {},
  });
  const t = text(html);
  assert.match(t, /安装 pdf/);
  assert.match(t, /anthropics\/skills/);
  assert.match(t, /skills\/pdf/);
  assert.match(t, /在 GitHub 打开/);
  assert.match(t, /读、写、合并、拆分 PDF/);
  assert.match(t, /生效范围/);
  assert.match(t, /用户级/);
  assert.doesNotMatch(t, /全部/);
  // 结果一句（13 墨）+ 落点路径（等宽灰字，常显）
  assert.match(
    html,
    /<p class="install-landing__result">所有项目都能用<\/p><p class="install-landing__path"><span class="ss-mono ss-selectable">\S*\.agents\/skills\/pdf<\/span><\/p>/,
  );
  assert.match(t, /给谁用/);
  // 名单里的勾上，其余不勾；skill 不列 Claude Desktop
  assert.match(html, /aria-checked="true"[^>]*aria-label="Claude Code"/);
  assert.match(html, /aria-checked="false"[^>]*aria-label="Cline"/);
  assert.doesNotMatch(t, /Claude Desktop/);
  // 贴底：下载去向 + 取消 + 墨键安装（推入页根上带 data-footer）；主机名与分支只在悬停里
  assert.match(t, /从 GitHub 下载/);
  assert.match(html, /role="tooltip"[^>]*>(?:(?!<\/span><\/span>)[^])*codeload\.github\.com/);
  assert.match(t, /codeload\.github\.com · 分支 main/);
  // 贴底那一句本身只有「从 GitHub 下载」（大小要等计划回来）
  assert.match(html, /<span class="install-foot__line">从 GitHub 下载<\/span>/);
  assert.match(t, /取消/);
  assert.match(html, /data-footer/);
});

test("安装 MCP（画板 09；#276）：运行方式、给谁用（勾着 Claude 品牌时 Desktop 也勾上）、要填的（API Key 遮住、能看一眼）", () => {
  const html = render(McpInstallPage, {
    ...base,
    entry: {
      name: "brave-search",
      publisher: "Brave",
      description: "网页与新闻搜索",
      source: "curated",
      homepage: null,
      definition: {
        name: "brave-search",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-brave-search"],
        env: { BRAVE_API_KEY: "${BRAVE_API_KEY}" },
      },
      fields: [{ key: "BRAVE_API_KEY", kind: "env", required: true, secret: true }],
    },
    onDone: () => {},
  });
  const t = text(html);
  assert.match(t, /安装 brave-search/);
  // 来历：发布方 · 查看说明；包名只在它的悬停里
  assert.match(t, /Brave · 查看说明/);
  assert.match(
    html,
    /role="tooltip"[^>]*><span class="ss-mono[^"]*">@modelcontextprotocol\/server-brave-search</,
  );
  // 运行方式：本地运行，命令只在悬停里
  assert.match(html, /<p class="install-lede">(?:(?!<\/p>)[^])*本地运行/);
  assert.match(
    html,
    /role="tooltip"[^>]*><span class="ss-mono[^"]*">npx -y @modelcontextprotocol\/server-brave-search</,
  );
  assert.doesNotMatch(t, /本机命令|npm 上的说明|写进/);
  assert.match(t, /给谁用/);
  assert.match(html, /aria-checked="true"[^>]*aria-label="Claude Desktop"/);
  // Cline 不能写 MCP：不列
  assert.doesNotMatch(t, /Cline/);
  assert.match(t, /要填的/);
  assert.match(t, /BRAVE_API_KEY/);
  assert.match(t, /必填 · API Key/);
  assert.match(html, /type="password"/);
  assert.match(html, /aria-label="显示"/);
  assert.match(t, /API Key 只保存在所选 agent 中，Sophia 不保留/);
  // 必填的空着：安装不可点、带原因（没有说明：退回键名）
  assert.match(html, /role="tooltip"[^>]*>请填写 BRAVE_API_KEY</);
});

test("从链接安装（画板 07）：认不出的链接当即说明，不发请求；安装不可点", () => {
  let asked = 0;
  const html = render(LinkPage, {
    ...base,
    service: { ...service, resolveLink: () => ((asked += 1), never()) },
    initial: "https://example.com",
    onDone: () => {},
  });
  const t = text(html);
  assert.match(t, /从链接安装/);
  assert.match(t, /只认 GitHub 上的仓库或文件夹链接/);
  assert.match(html, /value="https:\/\/example.com"/);
  assert.match(html, /role="tooltip"[^>]*>请先粘贴 GitHub 上的仓库或文件夹链接</);
  assert.equal(asked, 0);
});

test("粘贴 MCP 配置（画板 10）：等宽框填着剪贴板来的内容；还没认出时不出列表，主动作不可点", () => {
  const html = render(JsonPage, {
    ...base,
    initial: '{ "mcpServers": {} }',
    onDone: () => {},
  });
  const t = text(html);
  assert.match(t, /粘贴 MCP 配置/);
  assert.match(html, /<textarea[^>]*aria-label="MCP 配置"/);
  assert.match(t, /添加 0 个/);
  assert.doesNotMatch(t, /写进/);
  assert.doesNotMatch(t, /给谁用/);
});

test("安装到项目：Claude Code 后面不再有「仅自己 / 团队共享」一组（#492：默认写项目文件，带 API Key 时由「不随仓库提交」决定）", async () => {
  const { AgentChecks } = await import("../src/market/InstallParts.tsx");
  const rows = [
    { id: "claude-code", name: "Claude Code" },
    { id: "codex", name: "Codex" },
  ];
  const html = render(AgentChecks, {
    rows,
    onToggle: () => undefined,
    viewOf: () => ({}),
    checked: ["claude-code", "codex"],
  });
  assert.doesNotMatch(html, /写到哪一格|仅自己|团队共享|ss-chip/);
});

test("安装 skill 到项目（#275）：结果一句写 只在 <项目> 中能用，路径是项目里的 .agents", () => {
  const html = render(InstallPage, {
    ...base,
    mine: "project:/Users/you/Project/CardBox",
    skill: { name: "pdf", repo: "anthropics/skills", path: "skills/pdf", branch: "main" },
    onDone: () => {},
  });
  assert.match(html, /<p class="install-landing__result">只在 CardBox 中能用<\/p>/);
  assert.match(html, /\/Project\/CardBox\/\.agents\/skills\/pdf<\/span><\/p>/);
});

test("#511 本地已有内容不同的同名：落点那一句与勾选行名字后那一句都是风险提醒（红三角 + 正文色），后果另起一行", async () => {
  const { PlaceBlock, AgentChecks } = await import("../src/market/InstallParts.tsx");
  const html = render(PlaceBlock, {
    places,
    value: "global",
    onChange: () => undefined,
    name: "pdf",
    notice: {
      tone: "risk",
      text: "用户级的通用仓库里已经有 pdf，内容不同，安装后将被覆盖",
      path: "/Users/you/.agents/skills/pdf",
      consequence: "Claude Code 的软链接指向这里，覆盖后都将使用新版",
    },
  });
  // 全应用一个风险提醒组件（RiskNote）：MCP 提交状态浮层那句与这里同一份
  assert.match(
    html,
    /<p class="install-blocked"><span><span class="ss-risk"><svg[^>]*class="ss-risk__mark"/,
  );
  assert.match(text(html), /用户级的通用仓库里已经有 pdf，内容不同，安装后将被覆盖 · 在访达中显示/);
  assert.match(
    html,
    /<p class="install-consequence">Claude Code 的软链接指向这里，覆盖后都将使用新版<\/p>/,
  );
  const rows = render(AgentChecks, {
    rows: [{ id: "claude-code", name: "Claude Code" }],
    onToggle: () => undefined,
    viewOf: () => ({ warn: "已经有 pdf，内容不同，将被覆盖" }),
    checked: ["claude-code"],
  });
  assert.match(rows, /aria-checked="true"/, "照常勾着");
  assert.match(rows, /class="ss-risk"><svg[^>]*ss-risk__mark/);
  assert.doesNotMatch(rows, /disabled/);
  // #527：名字由 aria-label 给，行里的提醒读屏念不到：另挂 aria-describedby 指向同一句
  const id = rows.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(id, "勾着的风险行挂 aria-describedby");
  assert.match(
    rows,
    new RegExp(`<span id="${id}" hidden="">已经有 pdf，内容不同，将被覆盖</span>`),
  );
  // 没勾的那一行不会覆盖：不出风险提醒
  const off = render(AgentChecks, {
    rows: [{ id: "claude-code", name: "Claude Code" }],
    onToggle: () => undefined,
    viewOf: () => ({ warn: "已经有 pdf，内容不同，将被覆盖" }),
    checked: [],
  });
  assert.doesNotMatch(off, /ss-risk/);
  assert.doesNotMatch(off, /aria-describedby/);
});

test("#527 名字后的字读屏也念得到：不能勾行的原因、勾选列表行的路径 / 原因都挂 aria-describedby", async () => {
  const { AgentChecks, PickRow } = await import("../src/market/InstallParts.tsx");
  const taken = render(AgentChecks, {
    rows: [{ id: "trae", name: "Trae" }],
    onToggle: () => undefined,
    viewOf: () => ({
      note: "已有同名的 pdf，不会覆盖",
      disabledReason: "已有同名的 pdf，不会覆盖",
    }),
    checked: [],
  });
  const id = taken.match(/aria-describedby="([^" ]+-trae)/)?.[1];
  assert.ok(id, "不能勾的行也挂");
  assert.match(taken, new RegExp(`<span id="${id}" hidden="">已有同名的 pdf，不会覆盖</span>`));
  const none = render(AgentChecks, {
    rows: [{ id: "trae", name: "Trae" }],
    onToggle: () => undefined,
    viewOf: () => ({}),
    checked: [],
  });
  assert.doesNotMatch(none, /aria-describedby="[^"]*-trae/);
  const pick = render(PickRow, {
    checked: true,
    onChange: () => undefined,
    name: "pdf",
    label: "pdf",
    detail: "skills/pdf",
  });
  const pid = pick.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(pid, "勾选列表行的框指向名字后那一句");
  assert.match(pick, new RegExp(`id="${pid}" class="install-pick__detail"`));
  const blocked = render(PickRow, {
    checked: false,
    onChange: () => undefined,
    name: "pdf",
    label: "pdf",
    blocked: "用户级的通用仓库里已经有 pdf",
  });
  assert.match(blocked, /aria-describedby=/);
  const bare = render(PickRow, {
    checked: false,
    onChange: () => undefined,
    name: "x",
    label: "x",
  });
  assert.doesNotMatch(bare, /aria-describedby/);
});

test("给谁用（skill，#275）：直接读取的一组说 无需选择，勾选区小标 同时加到，不说 链接给", async () => {
  const { SkillAgents } = await import("../src/market/InstallParts.tsx");
  const html = render(SkillAgents, {
    rows: [
      { id: "claude-code", name: "Claude Code" },
      { id: "codex", name: "Codex" },
    ],
    direct: ["codex"],
    checked: ["claude-code"],
    onToggle: () => undefined,
  });
  const t = text(html);
  assert.match(t, /这些 agent 直接读取这个文件夹，无需选择 Codex/);
  assert.match(t, /同时加到 Claude Code/);
  assert.doesNotMatch(t, /链接给|不用选/);
});

test("要填的（#276）：说明当标签、键名降成等宽小字、说明后半句常显在框下（不放占位）；没有说明退回键名", async () => {
  const { FieldsBlock } = await import("../src/market/InstallParts.tsx");
  const html = render(FieldsBlock, {
    fields: [
      {
        key: "GITHUB_TOKEN",
        kind: "header",
        required: true,
        secret: true,
        description: "GitHub 访问令牌，在 github.com/settings/personal-access-tokens 生成",
      },
      { key: "ALLOWED_DIR", kind: "arg", required: false, secret: false },
    ],
    values: {},
    onChange: () => undefined,
  });
  // 标签是说明；键名在标签下那一行，等宽小字（不随标签的字号颜色）
  assert.match(
    html,
    /<label class="install-field__label"[^>]*><span>GitHub 访问令牌<\/span><span class="install-field__meta"><span class="ss-tag ss-tag--weak">必填 · API Key<\/span><span class="ss-mono ss-selectable">GITHUB_TOKEN<\/span><\/span><\/label>/,
  );
  assert.match(
    html,
    /<p class="install-field__help">在 github\.com\/settings\/personal-access-tokens 生成<\/p>/,
  );
  assert.doesNotMatch(html, /placeholder=/);
  // 没有说明：标签就是键名（等宽），不再另写一遍
  assert.match(
    html,
    /<label class="install-field__label"[^>]*><span class="ss-mono ss-selectable ss-mono--inherit">ALLOWED_DIR<\/span><span class="install-field__meta"><span class="ss-tag ss-tag--weak">选填<\/span><\/span><\/label>/,
  );
  assert.match(text(html), /API Key 只保存在所选 agent 中，Sophia 不保留/);
});

test("给谁用（MCP，#512）：部分写不过去的行名字后一枚「!」，放在行这颗键外面，读屏一并念出那几句", async () => {
  const { AgentChecks } = await import("../src/market/InstallParts.tsx");
  const lines = [
    "只写 filesystem。",
    "github 是远程服务器，要在 Claude 桌面应用自己的「连接器」里添加。",
  ];
  const html = render(AgentChecks, {
    rows: [
      { id: "claude-desktop", name: "Claude Desktop" },
      { id: "codex", name: "Codex" },
    ],
    checked: ["claude-desktop", "codex"],
    onToggle: () => undefined,
    viewOf: (id: string) =>
      id === "claude-desktop"
        ? {
            note: "重启 Claude 桌面应用后生效",
            path: "~/Library/Application Support/Claude/claude_desktop_config.json",
            mark: { label: "部分无法添加", lines },
          }
        : { path: "~/.codex/config.toml" },
  });
  // 只有部分写不过去的那一行出键；短词红字、提示框一句一行
  assert.equal(html.match(/class="ss-hintmark /g)?.length, 1);
  assert.match(html, /class="ss-hintmark__label">部分无法添加</);
  assert.ok(html.includes(`aria-label="${lines.join(" ")}"`));
  // 键在行外的槽里，不套在勾选行这颗键里
  const row = html.slice(html.indexOf('role="checkbox"'), html.indexOf("</button>"));
  assert.doesNotMatch(row, /ss-hintmark/);
  assert.match(
    html,
    /<span class="ss-checkrow__after"><span class="ss-tipwrap is-explain"><button[^>]*class="ss-hintmark/,
  );
  // 那一行挂上描述，指向同样几句（藏着的）
  const described = /aria-label="Claude Desktop" aria-describedby="([^"]+)"/.exec(html);
  assert.ok(described, html);
  assert.ok(
    described[1]
      .split(" ")
      .some((id) =>
        html.includes(`id="${id}" hidden="">重启 Claude 桌面应用后生效 ${lines.join(" ")}<`),
      ),
    html,
  );
  // 原来行后那句小字不再出现，生效时机照旧写在名字后
  assert.doesNotMatch(html, /ss-checkrow__note">只写/);
  assert.match(html, /ss-checkrow__note">重启 Claude 桌面应用后生效</);
});

test("给谁用（MCP，#276）：能勾的行悬停 写入 <配置文件>；不能勾的行只说原因", async () => {
  const { AgentChecks } = await import("../src/market/InstallParts.tsx");
  const html = render(AgentChecks, {
    rows: [
      { id: "claude-code", name: "Claude Code" },
      { id: "codex", name: "Codex" },
    ],
    checked: ["claude-code", "codex"],
    onToggle: () => undefined,
    viewOf: (id: string) =>
      id === "codex"
        ? { path: "~/.codex/config.toml" }
        : { disabledReason: "Claude Code 里已经有一个不一样的 github", note: "x" },
  });
  assert.match(
    html,
    /role="tooltip"[^>]*>写入 <span class="ss-mono ss-selectable ss-mono--inherit">~\/\.codex\/config\.toml<\/span>/,
  );
  assert.doesNotMatch(html, /写入 [^<]*Claude/);
  assert.match(html, /role="tooltip"[^>]*>Claude Code 里已经有一个不一样的 github</);
});

test("安装 MCP（#276）：要填的有说明时，禁用原因与标签都用说明，界面上不拿键名当标签", () => {
  const html = render(McpInstallPage, {
    ...base,
    entry: {
      name: "github",
      publisher: "GitHub",
      description: "GitHub 上的仓库",
      source: "curated",
      homepage: "https://github.com/github/github-mcp-server",
      signIn: false,
      definition: {
        name: "github",
        transport: "http",
        url: "https://api.githubcopilot.com/mcp/",
        headers: { Authorization: "Bearer ${GITHUB_TOKEN}" },
      },
      fields: [
        {
          key: "GITHUB_TOKEN",
          kind: "header",
          required: true,
          secret: true,
          description: "GitHub 访问令牌，在 github.com/settings/personal-access-tokens 生成",
        },
      ],
    },
    onDone: () => {},
  });
  const t = text(html);
  assert.match(t, /GitHub · 查看说明/);
  assert.match(html, /<p class="install-lede">(?:(?!<\/p>)[^])*在线服务/);
  assert.match(
    html,
    /role="tooltip"[^>]*><span class="ss-mono[^"]*">https:\/\/api\.githubcopilot\.com\/mcp\/</,
  );
  assert.match(html, /role="tooltip"[^>]*>请填写 GitHub 访问令牌</);
  assert.doesNotMatch(html, /<label class="install-field__label"[^>]*><span class="ss-mono/);
  assert.doesNotMatch(t, /需要 API key|写进/);
});

/// #335：下载 skill 失败不是网络那三类时，带原文就是同一块灰面板（左端「!」看原文、能复制，不给「开着代理再试一次」）；
/// 没有原文照旧一行字。坏包经后端 `[internal] 一句\n[detail] 原文` 过来，主句不带原文
test("下载失败：非网络错误带原文时进「!」，没有原文时一行字", async () => {
  const { DownloadFailure } = await import("../src/market/InstallParts.tsx");
  const { skillDownloadFailure } = await import("../src/netFailure.ts");
  const broken = skillDownloadFailure("[internal] 压缩包解压失败\n[detail] invalid gzip header");
  assert.deepEqual(broken, {
    message: "压缩包解压失败",
    retryWithProxy: false,
    detail: "invalid gzip header",
  });
  const html = render(DownloadFailure, {
    failure: broken,
    className: "install-status is-error",
    onRetry: () => {},
  });
  assert.match(html, /class="ss-noticepanel ss-noticepanel--section"/);
  // 「!」是看原文的图标键（悬浮卡要停上去才画，静态渲染里只有键）
  assert.match(html, /<span class="ss-noticepanel__mark"><button[^>]*aria-label="查看错误详情"/);
  assert.doesNotMatch(html, /开着代理再试一次/);
  assert.match(html, /class="ss-noticepanel__message"[^>]*>压缩包解压失败</);

  const plain = render(DownloadFailure, {
    failure: { message: "仓库或分支不存在", retryWithProxy: false, detail: null },
    className: "install-status is-error",
    onRetry: () => {},
  });
  assert.equal(plain, '<p class="install-status is-error">仓库或分支不存在</p>');
});

test("一次装多个（#390 / #511）：页面名 安装 owner/repo，来历写仓库，第一块同从链接安装的勾选列表、默认都勾上，贴底 安装 N 个", () => {
  const html = render(InstallManyPage, {
    ...base,
    target: {
      repo: "anthropics/skills",
      branch: "main",
      members: [
        { name: "algorithmic-art", path: "skills/algorithmic-art" },
        { name: "canvas-design", path: "skills/canvas-design" },
      ],
    },
    onDone: () => {},
  });
  const t = text(html);
  assert.match(t, /安装 anthropics\/skills/);
  assert.match(t, /来自 anthropics/);
  // 同从链接安装的勾选列表（#511）：默认都勾上
  assert.match(t, /安装哪几个/);
  assert.match(t, /2 个里选了 2/);
  assert.match(html, /aria-label="algorithmic-art"/);
  assert.match(t, /canvas-design/);
  assert.match(t, /生效范围/);
  assert.match(t, /给谁用/);
  assert.match(t, /安装 2 个/);
});

test("一次装多个：合集卡上按的（没给成员）先读仓库成员，`安装` 不能按", () => {
  const html = render(InstallManyPage, {
    ...base,
    target: { repo: "anthropics/skills", branch: null, members: null, expected: 16 },
    onDone: () => {},
  });
  const t = text(html);
  assert.match(t, /安装 anthropics\/skills/);
  // 成员取到之前先写卡上算的个数（19 个里装了 3 个）
  assert.match(t, /安装哪几个/);
  assert.match(t, /16 个/);
  assert.match(t, /正在读取/);
});

test("从链接安装（#644 方案 C）：占位符是一句带例子的话，框下不另加引导；例子是认得出的链接", async () => {
  const html = render(LinkPage, { ...base, initial: "", onDone: () => {} });
  assert.match(
    html,
    /<input[^>]*placeholder="粘贴 GitHub 仓库或文件夹链接，比如 anthropics\/skills"/,
  );
  assert.doesNotMatch(text(html), /去发现看看|不知道装什么/);
  const { linkState } = await import("../src/market/installView.ts");
  assert.equal(linkState("anthropics/skills").kind, "reading");
});

test("从配置安装（#644 方案 C）：占位符第一行一句话，下面一段排好的 context7 配置", async () => {
  const { PLACEHOLDER_EXAMPLE } = await import("../src/market/JsonPage.tsx");
  assert.deepEqual(Object.keys(JSON.parse(PLACEHOLDER_EXAMPLE).mcpServers), ["context7"]);
  assert.equal(PLACEHOLDER_EXAMPLE.split("\n").length, 5, "排好格式：五行");
  const html = render(JsonPage, { ...base, initial: "", onDone: () => {} });
  const placeholder = /<textarea[^>]*placeholder="([^"]*)"/.exec(html)?.[1] ?? "";
  const lines = placeholder.replace(/&quot;/g, '"').split("\n");
  assert.equal(lines[0], "粘贴 MCP 的 JSON 配置，比如：");
  assert.equal(lines.slice(1).join("\n"), PLACEHOLDER_EXAMPLE);
});

test("从链接安装 · 从配置安装（#644）：框里的 Esc 是返回，输入法组字时的不算", async () => {
  const { isLeaveEscape } = await import("../src/market/installView.ts");
  const key = (key: string, keyCode: number, isComposing = false) => ({
    key,
    keyCode,
    nativeEvent: { isComposing },
  });
  assert.equal(isLeaveEscape(key("Escape", 27)), true);
  assert.equal(isLeaveEscape(key("Escape", 27, true)), false);
  assert.equal(isLeaveEscape(key("Escape", 229)), false);
  assert.equal(isLeaveEscape(key("Enter", 13)), false);
});
