/// 首屏短片里的事实，构建时从仓库数据取（spec R4、#456「事实」），不手写：
/// 名字球的提供商 ← crates/core/data/provider-presets.json；广场卡片 ← crates/core/data/market/ 的热门快照；
/// 字标与托盘图标 ← assets/logo/。纯函数，测试在 tests/hero-data.test.ts。

// ---------- 名字球 ----------

/// 大字（前景）的几家：常见的那几家。用预设 id 写（名字会改，id 不会）
const NEAR_IDS = [
  "deepseek",
  "kimi",
  "zhipu-glm",
  "minimax",
  "qwen-ai",
  "xiaomi-mimo",
  "stepfun",
  "volcengine-doubao",
];
/// 中字的几家
const MID_IDS = [
  "siliconflow",
  "openrouter",
  "tencent-hunyuan",
  "baidu-qianfan",
  "mistral",
  "groq",
  "modelscope",
  "longcat",
  "ppio",
  "together",
  "xai-grok",
  "qiniu",
];

export interface Tiers {
  all: string[];
  near: string[];
  mid: string[];
}

/// 全部预设的名字（预设的先后）+ 大字、中字的几家。预设里没有的 id 跳过
export function providerTiers(providers: readonly { id: string; name: string }[]): Tiers {
  const byId = new Map(providers.map((p) => [p.id, p.name]));
  const pick = (ids: string[]) =>
    ids.map((id) => byId.get(id)).filter((n): n is string => n !== undefined);
  return { all: providers.map((p) => p.name), near: pick(NEAR_IDS), mid: pick(MID_IDS) };
}

// ---------- 广场卡片 ----------

export type PlazaCard =
  | { kind: "skill"; name: string; installs: number }
  | { kind: "MCP"; name: string; publisher: string };

/// 原型定稿的那一排（skill 与 MCP 穿插）；名字、人数、发布方从快照查
export const PLAZA_ROW: readonly { kind: "skill" | "MCP"; name: string }[] = [
  { kind: "skill", name: "find-skills" },
  { kind: "MCP", name: "context7" },
  { kind: "skill", name: "grill-me" },
  { kind: "skill", name: "agent-browser" },
  { kind: "MCP", name: "playwright-mcp" },
  { kind: "skill", name: "tdd" },
  { kind: "skill", name: "frontend-design" },
  { kind: "skill", name: "handoff" },
  { kind: "MCP", name: "github-mcp-server" },
];

/// 一张卡被挑出来、一次加到四个 agent 的那张
export const PLAZA_PICK = "frontend-design";

/// MCP 榜单快照里一条的全名 → 卡上的名字与发布方，同应用（core `mcp_board::translate` 的 `server_name` /
/// `publisher_of`，#695）：名字是 `/` 之后那段，太泛的前面加发布方；发布方是 `io.github.<owner>` 的 owner，
/// 否则把反写的域名正过来（`com.notion` → `notion.com`）
export function mcpCard(fullName: string): { name: string; publisher: string } {
  const namespace = fullName.split("/")[0] ?? fullName;
  const publisher = namespace.startsWith("io.github.")
    ? namespace.slice("io.github.".length)
    : namespace.split(".").reverse().join(".");
  const slug = fullName.split("/").pop() ?? fullName;
  const generic = slug === "mcp" || slug === "server" || slug === "mcp-server";
  return { name: generic ? `${publisher.replaceAll(".", "-")}-${slug}` : slug, publisher };
}

/// 按 PLAZA_ROW 的次序从快照里取卡；快照里没有的跳过
export function plazaCards(
  skills: readonly { name: string; installs: number }[],
  servers: readonly { name: string; publisher: string }[],
): PlazaCard[] {
  return PLAZA_ROW.flatMap((c): PlazaCard[] => {
    if (c.kind === "skill") {
      const s = skills.find((x) => x.name === c.name);
      return s ? [{ kind: "skill", name: s.name, installs: s.installs }] : [];
    }
    const m = servers.find((x) => x.name === c.name);
    return m ? [{ kind: "MCP", name: m.name, publisher: m.publisher }] : [];
  });
}

// ---------- 标志 ----------

export interface LogoPath {
  d: string;
  transform: string;
  opacity?: string;
}

/// 读 assets/logo 里的一张图：viewBox 与每条 path（按出现顺序，含 clipPath 里的那条之外的）。
/// 字标 8 条：重影、S、O、P、H、I、A、重合处（裁在 S 里）；托盘图标 2 条：重影（45%）、主体
export function parseLogo(svg: string): { viewBox: string; paths: LogoPath[] } {
  const viewBox = /viewBox="([^"]+)"/.exec(svg)![1]!;
  const body = svg.replace(/<defs>[\s\S]*?<\/defs>/g, "");
  const paths = [...body.matchAll(/<path\b([^>]*)\/?>/g)].map((m) => {
    const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`).exec(m[1]!)?.[1];
    const p: LogoPath = { d: attr("d")!, transform: attr("transform") ?? "" };
    const o = attr("fill-opacity");
    if (o !== undefined) p.opacity = o;
    return p;
  });
  return { viewBox, paths };
}
