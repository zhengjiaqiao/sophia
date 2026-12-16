/// `发现` 列表与介绍页的纯逻辑（spec 2026-09-27-skill-mcp-market R5 R5B R7 R16；DESIGN「发现与安装」）：
/// 表头、排序、`✓ 已安装` 的判断、灰面板那一句、来历行的读数、MCP 的连接方式与要填的。
/// 不碰 api、不碰 DOM，node:test 直接测（tests/market-discover.test.ts）
import { relativeTime } from "../dateText.ts";
import { listText, locale, t, tn } from "../i18n.ts";
import { fieldText } from "./installView.ts";
import type {
  BoardRepo,
  InstallState,
  LocationKey,
  MarketFallback,
  McpDefinitionInput,
  McpFieldSpec,
  McpRow,
  RepoMember,
  SkillRow,
} from "../types.ts";

/// GitHub 限流时在触发处说的那一句（R16）
export const rateLimited = () => t("market.rateLimited");

/// 装过的人：中文一万以下写整数，一万起写 `12.4 万`（去掉末尾的 .0）；其他语言按 `Intl` 的紧凑写法（`12K`）
export function formatInstalls(n: number, lang: string = locale()): string {
  const { text, wan } = installsParts(n, lang);
  return wan ? t("market.installs.wan", { value: text }) : text;
}

/// 数字部分与是否按「万」写（中文一万起）：`12.4` + 万 / `812`。非中文语言没有「万」，数字交给 `Intl`
function installsParts(n: number, lang: string): { text: string; wan: boolean } {
  if (!Number.isFinite(n) || n < 0) return { text: "0", wan: false };
  if (!lang.startsWith("zh")) {
    return {
      text: new Intl.NumberFormat(lang, { notation: "compact" }).format(Math.round(n)),
      wan: false,
    };
  }
  if (n < 10_000) return { text: String(Math.round(n)), wan: false };
  const value = Math.round(n / 1_000) / 10;
  const text = value >= 1_000 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return { text, wan: true };
}

/// 来历行的「安装过的人」：`6.2 万人安装过` / `812 人安装过`。数字文本是格式化后的，`count` 传原数以选单复数
export function installsText(n: number, lang: string = locale()): string {
  const { text, wan } = installsParts(n, lang);
  const count = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  return tn(wan ? "market.installs.peopleWan" : "market.installs.people", count, { value: text });
}

/// 装过了没有：`installedIn` 非空＝装过（`安装` 换成状态 `✓ 已安装`，R5）
export function isInstalled(row: { installedIn: ReadonlyArray<LocationKey> }): boolean {
  return row.installedIn.length > 0;
}

/// skill 列表按装过的人从多到少排；一样多时保持原来的先后（稳定）。不改入参
export function sortSkills<T extends { installs: number }>(items: ReadonlyArray<T>): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => b.item.installs - a.item.installs || a.index - b.index)
    .map(({ item }) => item);
}

/// skills.sh 不到 2 个字直接报错：这时列热门
export const MIN_SKILL_QUERY = 2;

/// 实际拿去搜 skill 的词：去掉首尾空白；不到 2 个字当没输入（列热门）
export function skillQuery(query: string): string {
  const q = query.trim();
  return [...q].length < MIN_SKILL_QUERY ? "" : q;
}

/// 一行的身份：列表刷新后介绍页据它找回同一条（装完 `installedIn` 会变）
export function skillKey(row: Pick<SkillRow, "repo" | "name" | "path">): string {
  return `${row.repo}\u0000${row.path ?? ""}\u0000${row.name}`;
}
export function mcpKey(row: Pick<McpRow, "id">): string {
  return row.id;
}

/// skill 来自谁（#307）：`owner/repo` 的作者那一段。列表 `来自` 一列、来历行的第一层只写它
export function repoOwner(repo: string): string {
  const cut = repo.indexOf("/");
  return cut > 0 ? repo.slice(0, cut) : repo;
}

/// 介绍页 / 安装页来历行的第一段（#307）：第一层 `来自 anthropics`；第二层（悬停，等宽）是精确值
/// `anthropics/skills · skills/pdf`（仓库与仓库内路径；还不知道路径或在仓库根时只有仓库）
export function skillOrigin(repo: string, path: string | null): { from: string; exact: string } {
  return {
    from: t("market.origin.from", { owner: repoOwner(repo) }),
    exact: path ? `${repo} · ${path}` : repo,
  };
}

/// 位置的名字：`global` → `用户级`；`project:<路径>` → 项目文件夹名
export function placeName(key: LocationKey): string {
  if (key === "global") return t("market.place.user");
  const path = key.startsWith("project:") ? key.slice("project:".length) : key;
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

/// 介绍页来历行下的那一句：`安装在 用户级、CardBox`；没装过为 null。用户级排最前，其余按原先后
export function installedLine(keys: ReadonlyArray<LocationKey>): string | null {
  if (keys.length === 0) return null;
  const ordered = [...keys.filter((k) => k === "global"), ...keys.filter((k) => k !== "global")];
  const names: string[] = [];
  for (const key of ordered) {
    const name = placeName(key);
    if (!names.includes(name)) names.push(name);
  }
  return t("market.installed.at", { places: listText(names, "enum") });
}

/// 列表上方灰面板的那一句（R16）：
/// - 限流：后端给的原因（`skills.sh 限流了，约 1 分钟后再试`），没有时 `skills.sh 暂时限流，稍后再试` 等
/// - 有上次的缓存：`现在无法连接 skills.sh，显示的是上次的结果 · 6 小时前`
/// - 没有缓存（随包数据）：`现在无法连接 skills.sh，显示的是随包附带的列表`
/// - 不是连不上（spec 2026-10-04-local-diagnostics R10）：原因换掉「现在无法连接 …」——
///   `skills.sh 返回的内容读不懂，显示的是上次的结果 · 10:42`
/// 画板写的是「连不上」；文案语域（D24）的旧词表里「连不上」换成「无法连接」
export function fallbackText(fallback: MarketFallback, now: Date = new Date()): string {
  const { service } = fallback;
  const reason = fallback.reason || null;
  if (fallback.rateLimited) return reason ?? t("market.fallback.limited", { service });
  if (fallback.cachedAt === null) {
    return reason === null
      ? t("market.fallback.bundled", { service })
      : t("market.fallback.bundledBecause", { reason });
  }
  const time = relativeTime(fallback.cachedAt * 1000, now, true);
  return reason === null
    ? t("market.fallback.cached", { service, time })
    : t("market.fallback.cachedBecause", { reason, time });
}

/// Tauri 通道与 JS 运行时自己抛的原始错误的样子：`TypeError: fetch failed`、`Command x not found`、
/// `invalid args …`。命令层返回的 Err 一律是整句话（系统错误是包在句子里的），不会以这几种开头
const RAW_ERROR =
  /^\s*(?:\w*Error\b|Command\b|invalid args\b|missing required\b|unknown command\b)/i;

/// 命令本身抛出来的错：后端约定是一句给用户看的话，不看它用哪种文字写；
/// 是空的或原始错误的样子时换成 `fallback`
export function errorText(error: unknown, fallback: string): string {
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  return text.trim() === "" || RAW_ERROR.test(text) ? fallback : text;
}

// ── MCP ──

/// MCP 一行后面的弱标识（R7）：要在浏览器里登录的远程服务器（`signIn`）`需要登录`；
/// 否则有密钥要填 `要填密钥`（#276）；都不是为 null
export function mcpNeeds(entry: Pick<McpRow, "fields" | "signIn">): string | null {
  if (entry.signIn) return t("market.mcp.needsSignIn");
  if (entry.fields.some((f) => f.secret)) return t("market.mcp.needsKey");
  return null;
}

/// 远程还是本机命令
export function isRemote(def: Pick<McpDefinitionInput, "transport">): boolean {
  return def.transport !== "stdio";
}

/// 要先装好 Docker 才跑得起来（Registry 里 `oci` 包翻成 `docker run …`，#695）
export function needsDocker(def: Pick<McpDefinitionInput, "transport" | "command">): boolean {
  return def.transport === "stdio" && def.command === "docker";
}

/// 命令行：`npx -y @playwright/mcp@latest`
export function commandLine(def: Pick<McpDefinitionInput, "command" | "args">): string {
  return [def.command ?? "", ...(def.args ?? [])].filter((part) => part !== "").join(" ");
}

/// 介绍页事实行 `运行方式`（#276）：`本地运行` / `在线服务`，命令与地址（`text`）进悬停
export function mcpConnection(def: McpDefinitionInput): { kind: string; text: string } {
  if (isRemote(def)) return { kind: t("market.mcp.connRemote"), text: def.url ?? "" };
  return { kind: t("market.mcp.connLocal"), text: commandLine(def) };
}

/// 介绍页事实行 `要填的`：每项标签（同安装页 `fieldText`：有说明用说明，没有退回键名）+ 等宽键名 +
/// `必填 · 密钥`；没有要填的时说 `不用填`（要登录时补一句）
export function mcpFieldFacts(
  entry: Pick<McpRow, "fields" | "signIn">,
): { key: string; label: string; keyed: boolean; note: string }[] | string {
  if (entry.fields.length === 0)
    return entry.signIn ? t("market.mcp.noFieldsSignIn") : t("market.mcp.noFields");
  return entry.fields.map((f: McpFieldSpec) => {
    const { label, keyed } = fieldText(f);
    const note = [
      f.required ? t("market.field.required") : t("market.field.optional"),
      f.secret ? t("market.field.secret") : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return { key: f.key, label, keyed, note };
  });
}

/// 介绍页来历行末尾的署名（#695）：数据来自哪一份目录。榜单与搜索里 GitHub 收录的写 `github`，
/// 只在官方 Registry 里的写 `official`
export function mcpSourceLabel(source: string): string {
  return source === "official" ? t("market.mcp.sourceOfficial") : t("market.mcp.sourceGithub");
}

// ── 离开键 ──

/// 仓库在 GitHub 上的页：有路径时指到那个文件夹（分支不知道时用 HEAD）
export function githubUrl(repo: string, path: string | null, branch?: string | null): string {
  const base = `https://github.com/${repo}`;
  if (!path) return base;
  return `${base}/tree/${branch ?? "HEAD"}/${path.replace(/^\/+/, "")}`;
}

// ── 货架与榜单（2026-10-09 #390；DESIGN「发现与安装 › skill：首屏是货架」） ──

/// 来历各段之间的分隔
const META_SEP = " · ";

/// 热度（安装次数）的一句：近一周 `近一周 9.9 万人安装`；总榜 `6.2 万人安装过`（复用 `installsText`）
export function heatText(n: number, week: boolean, lang: string = locale()): string {
  if (!week) return installsText(n, lang);
  const { text, wan } = installsParts(n, lang);
  const count = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  return tn(wan ? "market.heat.weekWan" : "market.heat.week", count, { value: text });
}

/// 榜单行读数下面的单位：`近一周安装` / `人安装过`；读数本身是 `formatInstalls`
export function heatUnit(week: boolean): string {
  return t(week ? "market.heat.unitWeek" : "market.heat.unitTotal");
}

/// 一个合集（仓库）装了多少：`installed` 是已装的 skill 个数
export interface RepoInstall {
  state: InstallState;
  installed: number;
}

/// 卡 / 榜单行来历里 `官方 · N 个 skill`（装了一部分时 `N 个 skill` 换成 `已安装 k / N`）和热度两段。
/// 只有 1 个 skill 或不知道个数时不写 `N 个 skill`；不重复 `owner/repo`。
/// 多个 skill 的热度悬停出 `其中安装最多的一个`（`multi` 告诉调用方要不要挂）
export function repoMeta(
  repo: Pick<BoardRepo, "official" | "skillCount" | "heat">,
  install: RepoInstall,
  week: boolean,
  lang: string = locale(),
): { lead: string; heat: string; multi: boolean; text: string } {
  const total = repo.skillCount;
  const multi = total !== null && total > 1;
  const parts: string[] = [];
  if (repo.official) parts.push(t("market.meta.official"));
  if (multi) {
    parts.push(
      install.state === "partial"
        ? t("market.meta.partial", { installed: install.installed, total })
        : tn("market.meta.skills", total),
    );
  }
  const lead = parts.join(META_SEP);
  const heat = heatText(repo.heat, week, lang);
  return { lead, heat, multi, text: [lead, heat].filter(Boolean).join(META_SEP) };
}

/// 悬停多个 skill 的读数时说的：这个数是成员里最高的那个
export const topOneTip = () => t("market.meta.topOne");

/// 搜索结果行的来历：`官方 · owner/repo`（`官方` 在来历行开头，同卡与榜单行，R39）
export function searchMeta(repo: string, official: boolean): string {
  return official ? [t("market.meta.official"), repo].join(META_SEP) : repo;
}

/// 卡、榜单行、搜索结果行那颗整卡键的读屏名：名字 + 来历（`anthropics/skills，官方 · 17 个 skill · 31.2 万人安装过`）
export const rowLabel = (name: string, meta: string) =>
  meta ? t("market.row.metaLabel", { name, meta }) : name;

/// 合集介绍页的一个成员 → skill 介绍页要的那一行（#479）。成员没有各自的安装数，写 0（介绍页不写「0 人安装过」）
export function memberRow(repo: string, member: RepoMember, official: boolean): SkillRow {
  return {
    name: member.name,
    repo,
    path: member.path,
    installs: 0,
    skillId: null,
    installedIn: member.installedIn,
    official,
  };
}

/// MCP 卡来历末尾的 star（#695）：近一周 `近一周新增 1.2 万 star`，总榜 `3.4 万 star`（数字同 `formatInstalls`）；
/// 没有 star（GitHub 收录里没有这个仓库）为 null，不写
export function starText(
  row: Pick<McpRow, "stars" | "weekly">,
  week: boolean,
  lang: string = locale(),
): string | null {
  const n = week ? row.weekly : row.stars;
  if (n == null) return null;
  return t(week ? "market.mcp.starsWeek" : "market.mcp.stars", { value: formatInstalls(n, lang) });
}

/// 榜单行与搜索结果右列的读数（#695）：数字 + 单位（`近一周新增 star` / `GitHub star`）；没有 star 写 `—` + `暂无 star`
export function starFigure(
  row: Pick<McpRow, "stars" | "weekly">,
  week: boolean,
  lang: string = locale(),
): { value: string; unit: string } {
  const n = week ? row.weekly : row.stars;
  if (n == null) return { value: "—", unit: t("market.mcp.noStars") };
  return {
    value: formatInstalls(n, lang),
    unit: t(week ? "market.mcp.unitWeek" : "market.mcp.unitTotal"),
  };
}

/// 卡与榜单行的整卡键读屏名：名字 + 发布方（+ 要填密钥 / 需要登录）（+ star，`heat` 给了时）
export function mcpRowLabel(
  row: Pick<McpRow, "name" | "publisher" | "fields" | "signIn">,
  heat?: string | null,
): string {
  const needs = mcpNeeds(row);
  const base = needs
    ? t("market.row.mcpNeedsLabel", { name: row.name, publisher: row.publisher, needs })
    : t("market.row.mcpLabel", { name: row.name, publisher: row.publisher });
  return heat ? rowLabel(base, heat) : base;
}

/// 列表上方灰面板这一次说哪一句：几路读取都出错时只说排在前面的一句（每页顶部的提示一次只露一条），
/// 一颗 `再试一次` 重读出错的那几路；都没出错为 null
export function shownError(errors: ReadonlyArray<string | null | undefined>): string | null {
  return errors.find((m) => !!m) ?? null;
}

/// 介绍页 `同一个仓库里还有 N 个 skill`（N＝仓库全部减去这一个）
export const siblingsText = (n: number) => tn("market.siblings", n);

/// 货架组名：`近一周热门` / `总榜`
export const shelfTitle = (week: boolean) => t(week ? "market.shelf.week" : "market.shelf.total");
/// 完整榜单页当前组的行：两组各有完整数据；没有就空
export const boardRows = <T>(
  board: { weekFull?: T[] | null; totalFull?: T[] | null } | null,
  week: boolean,
): T[] => (week ? board?.weekFull : board?.totalFull) ?? [];
/// 节头右端的整句键 `全部 ›`（#658）：可见的字只说「全部」（› 由组件画），读屏名说全是哪一组的全部
export const viewAllLabel = () => t("market.shelf.viewAll");
export const viewAllName = (week: boolean) =>
  t("market.shelf.viewAllName", { shelf: shelfTitle(week) });
export const viewCollectionLabel = () => t("market.shelf.viewCollection");

/// 搜索结果表头：`搜索结果 N`（计数 13 ink-faint 由页面画）
export const searchHeader = (count: number) => ({ label: t("market.header.results"), count });

/// 完整榜单页头右端：`3 分钟前更新`；还没取到过在线榜单为 null
export function boardUpdated(updatedAt: number | null, now: Date = new Date()): string | null {
  return updatedAt == null
    ? null
    : t("market.board.updatedAt", { time: relativeTime(updatedAt * 1000, now, true) });
}

/// 完整榜单页头右端那一句：`3 分钟前更新`；随包快照（还没取到过在线榜单）写 `随包附带的列表`
export function boardStatus(updatedAt: number | null, now: Date = new Date()): string {
  return boardUpdated(updatedAt, now) ?? t("market.popular.bundled");
}

/// 卡 / 榜单行的说明（R40）：有就用；为空时写前几个成员名；都没有为 null（不占位）
export function repoDesc(repo: Pick<BoardRepo, "description" | "memberNames">): string | null {
  const text = repo.description?.trim();
  if (text) return text;
  const names = repo.memberNames.slice(0, 3);
  return names.length > 0 ? listText(names, "enum") : null;
}

/// 合集的已装状态（R42）：全装了 `all`，装了一部分 `partial`，一个没装 `none`（成员为 0 时算 none）
export function membersState(installed: number, total: number): InstallState {
  if (total > 0 && installed >= total) return "all";
  return installed > 0 ? "partial" : "none";
}

/// 合集成员的先后（R41）：能装的在前、已装的沉底，各自保持仓库里的先后。不改入参
export function memberOrder<T extends { installedIn: ReadonlyArray<unknown> }>(
  members: ReadonlyArray<T>,
): T[] {
  return [
    ...members.filter((m) => m.installedIn.length === 0),
    ...members.filter((m) => m.installedIn.length > 0),
  ];
}

/// 合集介绍页的一节（#651）：节头 + 成员（能装的在前、已装的沉底）
export interface MemberGroup<T> {
  /// 节名；不分节（平的列表）时为 null，不画节头
  name: string | null;
  /// 有作者的推荐清单、这一节一个都不在里面时为 false：默认不勾、排在后面（不再因此先收起）
  recommended: boolean;
  members: T[];
  /// 这一节还能装的（路径，按成员的先后）
  installable: string[];
  /// 这一节全装了：节头换成绿色对勾、写 `全部已安装`、默认收起、沉到最后
  done: boolean;
  /// 插件节的说明（插件的 `description`）；没有为 null
  description: string | null;
}

/// 成员按节摆（#651，DESIGN「发现与安装 › 合集介绍页」）：`sections` 为空时整张列表是一节（null，不画节头）；
/// 否则照后端给的先后（推荐的节在前），全装了的节沉到最后；节内能装的在前、已装的沉底。
/// 没落进任何一节的成员（不该有）排进最后一节，不丢
export function memberGroups<T extends { path: string; installedIn: ReadonlyArray<unknown> }>(
  members: ReadonlyArray<T>,
  sections: ReadonlyArray<{
    name: string;
    recommended: boolean;
    paths: ReadonlyArray<string>;
    description?: string | null;
  }>,
): MemberGroup<T>[] {
  const group = (
    name: string | null,
    recommended: boolean,
    list: T[],
    description: string | null,
  ): MemberGroup<T> => {
    const ordered = memberOrder(list);
    const installable = ordered.filter((m) => m.installedIn.length === 0).map((m) => m.path);
    return {
      name,
      recommended,
      members: ordered,
      installable,
      done: installable.length === 0,
      description,
    };
  };
  if (sections.length === 0) return [group(null, true, [...members], null)];
  const byPath = new Map(members.map((m) => [m.path, m]));
  const seen = new Set<string>();
  const groups = sections.map((s) => {
    const list = s.paths.flatMap((p) => {
      const m = byPath.get(p);
      if (!m || seen.has(p)) return [];
      seen.add(p);
      return [m];
    });
    return { s, list };
  });
  const left = members.filter((m) => !seen.has(m.path));
  if (left.length > 0 && groups.length > 0) groups[groups.length - 1].list.push(...left);
  const built = groups
    .filter((g) => g.list.length > 0)
    .map((g) => group(g.s.name, g.s.recommended, g.list, g.s.description ?? null));
  return [...built.filter((g) => !g.done), ...built.filter((g) => g.done)];
}

/// 合集默认勾哪些（#651）：能装的里作者推荐的；没有推荐清单时成员都算推荐的，就是能装的全部
export function defaultPicks<
  T extends { path: string; installedIn: ReadonlyArray<unknown>; recommended?: boolean },
>(members: ReadonlyArray<T>): string[] {
  return members
    .filter((m) => m.installedIn.length === 0 && m.recommended !== false)
    .map((m) => m.path);
}

/// 节头那一行的第二行：全装了 `全部已安装`；否则插件节写插件的说明，文件夹节没有。清单外的节不另写一句
/// （「推荐清单」是 plugin.json 里的东西，用户看不到；默认不勾已经说明了，2026-12-02 产品负责人）
export function groupNote(g: Pick<MemberGroup<unknown>, "done" | "description">): string | null {
  return g.done ? t("market.collection.groupDone") : g.description;
}

/// 节多于这么多时一律先收起：九十多个插件的仓库（wshobson/agents）打开先是一张节的目录
export const FOLD_AT = 6;

/// 一节默认拉开没有（DESIGN「合集介绍页 › 节」）：节多于 `FOLD_AT` 时全部先收起（节名后出拉手，勾选框照样管整节）；
/// 否则节都摊开，长的节先显示 `PEEK` 个（`peekCount`）。`count` 是这一页有几节
export function groupStartsOpen(count: number): boolean {
  return count <= FOLD_AT;
}

/// 长的节先显示几个（2026-12-04 产品负责人选的不垫底版，参照 Claude 插件页）
export const PEEK = 5;

/// 一节开页时先显示几个，不截时为 null：多于 `PEEK + 1` 个、而且后面那些里没有默认勾上的才截——
/// 勾上的不藏（藏起来的会被装上却看不见）；只多 1 个不截（不写「其余 1 个」）。
/// 按默认勾选算、不按当前勾选：开页时定下，之后勾单行不改哪几行看得见（只有点 `其余 N 个`、勾整节或勾上标题行的全选才全显示）
export function peekCount(
  members: ReadonlyArray<{ path: string }>,
  picks: ReadonlySet<string>,
): number | null {
  if (members.length <= PEEK + 1) return null;
  return members.slice(PEEK).some((m) => picks.has(m.path)) ? null : PEEK;
}

/// 截过的长节点 `收起` 时藏哪些（路径，按成员的先后）：前 `PEEK` 个之后、当时没勾上的——拉开时勾上的收起后照样看得见
/// （同「后面有默认勾的不截」：勾上的不藏）。藏不到 2 个时一个都不藏、不出 `收起`（不写「其余 1 个」）
export function foldedOut(
  members: ReadonlyArray<{ path: string }>,
  kept: ReadonlySet<string>,
): string[] {
  const out = members
    .slice(PEEK)
    .filter((m) => !kept.has(m.path))
    .map((m) => m.path);
  return out.length >= 2 ? out : [];
}

/// 截过的长节的开合（按节名记）：拉开，或收着（`kept`：点 `收起` 时勾着的，收起后照样显示）。没动过的节没有记录
export type Fold = { open: true } | { open: false; kept: string[] };

/// 一节此刻藏哪些行：开页时截了的长节（`peekCount`）没拉开时藏 `foldedOut`。只看开页时的默认勾选与收起时的勾选，
/// 不看此刻的勾选——去勾不把行藏回去（行不会从指针下消失、焦点不丢）
export function hiddenRows(
  members: ReadonlyArray<{ path: string }>,
  picks: ReadonlySet<string>,
  fold: Fold | undefined,
): ReadonlySet<string> {
  if (peekCount(members, picks) === null || fold?.open) return new Set();
  return new Set(foldedOut(members, fold ? new Set(fold.kept) : picks));
}

/// 标题行的全选勾上时：每个截过的长节都记成拉开（同勾整节顺带拉开）——勾上的都看得见，之后去勾也不藏回去
export function openTruncated(
  groups: ReadonlyArray<{ name: string | null; members: ReadonlyArray<{ path: string }> }>,
  picks: ReadonlySet<string>,
  folds: Readonly<Record<string, Fold>>,
): Record<string, Fold> {
  const next: Record<string, Fold> = { ...folds };
  for (const g of groups) {
    if (peekCount(g.members, picks) !== null) next[g.name ?? ""] = { open: true };
  }
  return next;
}

/// 合集介绍页头 / 合集卡 `安装` 键的三态（R42）：全装了＝状态 `已全部安装`；一个都没勾＝键不可按、
/// 按下说 `先勾选要安装的`；否则 `安装 N 个`
export function collectionAction(
  checked: number,
  state: InstallState,
): { kind: "done" | "none" | "install"; label: string; reason: string | null } {
  if (state === "all")
    return { kind: "done", label: t("market.collection.allInstalled"), reason: null };
  if (checked <= 0)
    return {
      kind: "none",
      label: t("market.install.label"),
      reason: t("market.collection.pickFirst"),
    };
  return { kind: "install", label: tn("market.install.labelMany", checked), reason: null };
}

/// 安装页一次装多个：页面名 `安装 anthropics/skills`；第一块同从链接安装的勾选列表（`安装哪几个 · 3 个里选了 2`，#511），
/// 装完那一窗用 `toast.count.skills`
export const installManyTitle = (repo: string) => t("market.install.title", { name: repo });
