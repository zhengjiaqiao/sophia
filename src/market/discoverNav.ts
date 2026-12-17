/// `发现` 一面的推入层栈（DESIGN-components「推入页 › 可以按顺序往上叠」，2026-10-09 #390）：
/// 列表 → 完整榜单 → 合集介绍页 → skill 介绍页 → 安装页；搜索 → skill 介绍页 → 合集介绍页 → 安装页；
/// MCP：列表 → 完整榜单 → 介绍页 → 安装页。
///
/// - 推入：叠在最上面（`pushLayer`）
/// - `←` / Esc / ⌘[ 只归最上面那一层（`isTop`），一次退一层：那一层滑回播完由调用方 `closeLayer`
/// - 最上层做完了一件结束整个任务的事（装完）：整叠一起滑回最底下的列表（`collapseAll` 把每一层都标成正在滑回，
///   各层自己播完再 `closeLayer`）
/// - 每一层盖住它下面那一层（`below`）；最底下那一层盖住列表
/// - 每一层记下推入它的入口（`entryOf`）：返回时焦点还给它（`entryFocus`）；整叠收起时还给最底层的入口卡
///
/// 纯数据，不碰 React 与 DOM，node:test 直接测（tests/market-discover-nav.test.ts）
import type { BoardCard, McpBoardList, McpRow, SkillList, SkillRow } from "../types.ts";

/// 安装页要装的那个 skill
export interface SkillTarget {
  name: string;
  /// `owner/repo`
  repo: string;
  /// 仓库内路径（仓库根是空串）；不知道（搜索结果）时为 null，按 `skillId` 或名字让后端去包里找
  path: string | null;
  /// skills.sh 的 id（搜索结果才有）
  skillId?: string | null;
  /// 不知道时为 null（后端取默认分支）
  branch: string | null;
  /// 一句说明（frontmatter 的 description）；没有就不写
  description?: string | null;
}

/// 一次装多个（合集卡的 `安装`、合集介绍页的 `安装 N 个`）
export interface ManyTarget {
  /// `owner/repo`
  repo: string;
  /// 不知道时为 null（后端取默认分支）
  branch: string | null;
  /// 这次要装的；为 null＝合集卡上按的，装仓库里还没装的全部（安装页自己去取成员）
  members: ReadonlyArray<{ name: string; path: string }> | null;
  /// 成员取到之前先写的个数（卡上知道仓库里有几个、装了几个时）
  expected?: number | null;
}

/// 栈里的一层
export type DiscoverLayer =
  /// 完整榜单（节头 `全部 ›`）：`seed` 是推入那一刻首屏的数据，先画它，再自己读一遍
  | { kind: "board"; week: boolean; seed: SkillList | null }
  /// MCP 的完整榜单（#695）：同 skill，一行一个服务，读数是 star
  | { kind: "mcpBoard"; week: boolean; seed: McpBoardList | null }
  /// 合集介绍页：`seed` 是点的那张卡（先画来历行），从介绍页 `查看合集` 进来时没有
  | { kind: "collection"; repo: string; seed: BoardCard | null }
  /// skill 介绍页；`fromCollection`：从合集介绍页的成员行进来，`查看合集` 换成回到原来的合集（＝`←`，不再叠一层）
  | { kind: "intro"; item: SkillRow; fromCollection?: boolean }
  /// MCP 介绍页
  | { kind: "mcpIntro"; item: McpRow }
  /// 安装一个 skill
  | { kind: "skill"; target: SkillTarget }
  /// 一次装多个
  | { kind: "many"; target: ManyTarget }
  /// 安装一个 MCP
  | { kind: "mcp"; item: McpRow };

export interface NavEntry<L = DiscoverLayer> {
  id: number;
  layer: L;
  /// 正在滑回（整叠收起时每一层都标上）
  leaving: boolean;
}

export interface Nav<L = DiscoverLayer> {
  entries: ReadonlyArray<NavEntry<L>>;
  /// 下一层的 id（只增不减：滑回中的旧层与新推入的不会撞）
  next: number;
}

export function emptyNav<L = DiscoverLayer>(): Nav<L> {
  return { entries: [], next: 1 };
}

/// 推入一层，叠在最上面
export function pushLayer<L>(nav: Nav<L>, layer: L): Nav<L> {
  return { entries: [...nav.entries, { id: nav.next, layer, leaving: false }], next: nav.next + 1 };
}

/// 那一层滑回播完：拿掉它，连同叠在它上面的（下面那一层没了，上面的也就没有可回的地方）
export function closeLayer<L>(nav: Nav<L>, id: number): Nav<L> {
  const at = nav.entries.findIndex((e) => e.id === id);
  if (at < 0) return nav;
  return { ...nav, entries: nav.entries.slice(0, at) };
}

/// 装完：整叠一起滑回最底下的列表
export function collapseAll<L>(nav: Nav<L>): Nav<L> {
  if (nav.entries.every((e) => e.leaving)) return nav;
  return { ...nav, entries: nav.entries.map((e) => (e.leaving ? e : { ...e, leaving: true })) };
}

/// 栈里有这几种层＝有进行中的工作：安装页里勾选着（生效范围、给谁用、MCP 填的值），或正在装
const INSTALL_LAYERS: ReadonlySet<DiscoverLayer["kind"]> = new Set(["skill", "many", "mcp"]);

/// 这一叠里有没有进行中的工作（#684）：有没滑回的安装页。有就离开时不卸下（`DiscoverFlow` 的 `onWork`）
export const hasInstallWork = (nav: Nav): boolean =>
  nav.entries.some((e) => !e.leaving && INSTALL_LAYERS.has(e.layer.kind));

/// 最上面那一层（不算正在滑回的）；没有为 null
export function topLayer<L>(nav: Nav<L>): NavEntry<L> | null {
  for (let i = nav.entries.length - 1; i >= 0; i--) {
    if (!nav.entries[i].leaving) return nav.entries[i];
  }
  return null;
}

/// 此刻 Esc、`←`、⌘[ 归不归这一层
export function isTop<L>(nav: Nav<L>, id: number): boolean {
  return topLayer(nav)?.id === id;
}

/// 这一层下面那一层（它盖住的）；最底下那一层为 null（盖住的是列表）
export function below<L>(nav: Nav<L>, id: number): NavEntry<L> | null {
  const at = nav.entries.findIndex((e) => e.id === id);
  return at > 0 ? nav.entries[at - 1] : null;
}

// ── 从列表推入哪一层 ──

/// 发现列表里的一行 → 安装页要装的那个 skill（分支不知道，交给后端取默认分支）
export function skillTargetOf(row: SkillRow): SkillTarget {
  return {
    name: row.name,
    repo: row.repo,
    path: row.path,
    skillId: row.skillId,
    branch: null,
    description: null,
  };
}

/// 点卡 / 榜单行（键之外）：一律推入仓库页（合集介绍页）。卡长得一样，点进去也是同一张页，只差内容多少
/// （#651 后续 2026-12-04 产品负责人，取代 R41「只有 1 个 skill 的直接推入它的介绍页」）
export function cardLayer(card: BoardCard): DiscoverLayer {
  return { kind: "collection", repo: card.repo, seed: card };
}

/// 卡 / 榜单行右端是不是 `✓ 已安装`：仓库里的 skill 全装了才算（2026-12-17 #725，取代 #651「推荐清单里的都装了就算」）。
/// 装过的名字退到 `ink-mute` 也按它
export function cardInstalled(card: BoardCard): boolean {
  return card.installState === "all";
}

/// 卡上的 `安装`（R40）：单个 skill 的仓库装那一个；多个的一次装多个（成员由安装页去取）：作者有推荐清单时默认勾推荐的里
/// 还没装的，没有时勾其余的全部（#651，个数是卡上的 `toInstall`）。推荐的都装了、仓库里还有没装的（#725）：
/// 推入合集介绍页（同点整卡），让用户自己勾剩下的，不推入一个都没勾的安装页
export function cardInstallLayer(card: BoardCard): DiscoverLayer {
  if (card.recommendedState === "all" && !cardInstalled(card)) return cardLayer(card);
  return card.single
    ? { kind: "skill", target: skillTargetOf(card.single) }
    : {
        kind: "many",
        target: {
          repo: card.repo,
          branch: null,
          members: null,
          expected:
            card.toInstall ??
            (card.skillCount !== null ? card.skillCount - card.installedCount : null),
        },
      };
}

// ── 返回时焦点还给谁 ──

/// 入口的最小接口（真 DOM 元素满足；测试用假对象）
export interface EntryNode {
  readonly isConnected: boolean;
  closest(selector: string): EntryNode | null;
  querySelector(selector: string): EntryNode | null;
}

/// 推入一层的入口
export interface LayerEntry<T> {
  /// 按下的那颗键（卡上的 `安装`、节头的 `全部 ›`、`从链接安装`；点卡 / 榜单行时是整卡键）
  key: T | null;
  /// 那颗键所在的卡 / 榜单行的整卡键；不在卡里时同 `key`
  card: T | null;
}

/// 卡与榜单行的整卡键（`RepoCard`、`RankRow`：一颗透明、盖满整卡的键；合集介绍页已装成员行的整行键 `ListRow` 的 `onOpen`）
const CARD_KEY = ".dsc-card__open, .dsc-rank__open, [data-row-open]";

/// 点击落在哪 → 入口：点在键上就是那颗键；点在卡上的字（说明、热度浮在整卡键上面）是整卡键
export function entryOf<T extends EntryNode>(target: T | null): LayerEntry<T> {
  const card = (target?.closest('[role="listitem"]')?.querySelector(CARD_KEY) ?? null) as T | null;
  const key = (target?.closest("button, a[href]") ?? null) as T | null;
  return { key: key ?? card, card: card ?? key };
}

/// 返回时还给哪一颗：平时是按下的那颗键，它不在了（重取列表时卡换了）就还给卡；
/// 整叠收起（装完）时还给卡——装完卡上的 `安装` 会变成 `✓ 已安装`
export function entryFocus<T extends EntryNode>(
  entry: LayerEntry<T>,
  collapsing: boolean,
): T | null {
  if (!collapsing && entry.key?.isConnected) return entry.key;
  return entry.card?.isConnected ? entry.card : null;
}
