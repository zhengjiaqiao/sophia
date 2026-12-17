/// 发现页推入层栈（#390；DESIGN-components「推入页 › 可以按顺序往上叠」）
import assert from "node:assert/strict";
import test from "node:test";
import {
  below,
  cardInstalled,
  cardInstallLayer,
  cardLayer,
  closeLayer,
  collapseAll,
  emptyNav,
  entryFocus,
  entryOf,
  hasInstallWork,
  isTop,
  pushLayer,
  topLayer,
} from "../src/market/discoverNav.ts";

const ids = (nav: { entries: ReadonlyArray<{ id: number }> }) => nav.entries.map((e) => e.id);

test("推入：一层层叠上去，最上面那一层接 Esc；下面那一层是它盖住的", () => {
  let nav = emptyNav<string>();
  assert.equal(topLayer(nav), null);
  nav = pushLayer(nav, "board");
  nav = pushLayer(nav, "collection");
  nav = pushLayer(nav, "install");
  assert.deepEqual(
    nav.entries.map((e) => e.layer),
    ["board", "collection", "install"],
  );
  const [board, collection, install] = nav.entries;
  assert.equal(topLayer(nav)?.layer, "install");
  assert.equal(isTop(nav, install.id), true);
  assert.equal(isTop(nav, collection.id), false);
  assert.equal(below(nav, install.id)?.id, collection.id);
  assert.equal(below(nav, collection.id)?.id, board.id);
  assert.equal(below(nav, board.id), null, "最底下那一层盖住的是列表");
});

test("一次退一层：最上面那一层滑回播完才拿掉，下面那一层随即接 Esc", () => {
  let nav = emptyNav<string>();
  nav = pushLayer(nav, "intro");
  nav = pushLayer(nav, "collection");
  nav = pushLayer(nav, "install");
  const [intro, collection, install] = nav.entries;
  nav = closeLayer(nav, install.id);
  assert.deepEqual(ids(nav), [intro.id, collection.id]);
  assert.equal(isTop(nav, collection.id), true);
  nav = closeLayer(nav, collection.id);
  assert.equal(isTop(nav, intro.id), true);
  nav = closeLayer(nav, intro.id);
  assert.deepEqual(ids(nav), []);
  assert.equal(closeLayer(nav, 99), nav, "不在栈里的不动");
});

test("拿掉下面一层时，叠在它上面的一起拿掉", () => {
  let nav = emptyNav<string>();
  nav = pushLayer(nav, "board");
  nav = pushLayer(nav, "collection");
  nav = pushLayer(nav, "install");
  nav = closeLayer(nav, nav.entries[1].id);
  assert.deepEqual(
    nav.entries.map((e) => e.layer),
    ["board"],
  );
});

test("装完回底：每一层都标成正在滑回，没有哪一层再接 Esc；各层播完拿掉后栈空", () => {
  let nav = emptyNav<string>();
  nav = pushLayer(nav, "search-intro");
  nav = pushLayer(nav, "collection");
  nav = pushLayer(nav, "install");
  nav = collapseAll(nav);
  assert.ok(nav.entries.every((e) => e.leaving));
  assert.equal(topLayer(nav), null);
  assert.equal(collapseAll(nav), nav, "已经都在滑回：不再变");
  // 播完的先后不定
  for (const id of [nav.entries[1].id, nav.entries[2].id, nav.entries[0].id]) {
    nav = closeLayer(nav, id);
  }
  assert.deepEqual(ids(nav), []);
});

test("id 只增不减：滑回中的旧层与新推入的不会撞", () => {
  let nav = emptyNav<string>();
  nav = pushLayer(nav, "a");
  const first = nav.entries[0].id;
  nav = closeLayer(nav, first);
  nav = pushLayer(nav, "b");
  assert.notEqual(nav.entries[0].id, first);
});

const single = {
  name: "canvas-design",
  repo: "x/canvas",
  path: "",
  installs: 10,
  skillId: "canvas-design",
  installedIn: [],
  official: false,
};
const card = (one: boolean) => ({
  repo: one ? "x/canvas" : "anthropics/skills",
  official: !one,
  heat: 10,
  members: [],
  skillCount: one ? 1 : 19,
  description: null,
  memberNames: [],
  installedCount: 0,
  installState: "none" as const,
  recommendedState: "none" as const,
  toInstall: null as number | null,
  single: one ? single : null,
});

test("点卡：一个还是多个 skill 都进仓库页（#651 后续，取代 R41 单个直接进介绍页）", () => {
  const one = card(true);
  assert.deepEqual(cardLayer(one), { kind: "collection", repo: "x/canvas", seed: one });
  const many = card(false);
  assert.deepEqual(cardLayer(many), { kind: "collection", repo: "anthropics/skills", seed: many });
});

test("卡上的安装：单个的装那一个；多个的一次装全部（成员由安装页去取）", () => {
  assert.deepEqual(cardInstallLayer(card(true)), {
    kind: "skill",
    target: {
      name: "canvas-design",
      repo: "x/canvas",
      path: "",
      skillId: "canvas-design",
      branch: null,
      description: null,
    },
  });
  assert.deepEqual(cardInstallLayer(card(false)), {
    kind: "many",
    target: { repo: "anthropics/skills", branch: null, members: null, expected: 19 },
  });
  // 作者有推荐清单（#651）：个数是推荐的里还没装的
  assert.deepEqual(cardInstallLayer({ ...card(false), installedCount: 3, toInstall: 13 }), {
    kind: "many",
    target: { repo: "anthropics/skills", branch: null, members: null, expected: 13 },
  });
});

/// 票 #725 的四种情况（2026-12-17 产品负责人：全装了才算已安装，取代 #651 按推荐清单算）。
/// 仓库 38 个 skill、作者推荐 27 个（mattpocock/skills 的形状）
const listed = (installedCount: number, rec: "none" | "partial" | "all", toInstall: number) => ({
  ...card(false),
  repo: "mattpocock/skills",
  skillCount: 38,
  installedCount,
  installState: (installedCount === 38 ? "all" : installedCount > 0 ? "partial" : "none") as
    "none" | "partial" | "all",
  recommendedState: rec,
  toInstall,
});

test("#725 仓库里全装了：`✓ 已安装`", () => {
  assert.equal(cardInstalled(listed(38, "all", 0)), true);
  // 没有推荐清单的也一样
  assert.equal(
    cardInstalled({
      ...card(false),
      installedCount: 19,
      installState: "all",
      recommendedState: "all",
    }),
    true,
  );
});

test("#725 有推荐清单、清单里还有没装的：`安装`，推入一次装多个（默认勾清单里没装的）", () => {
  const c = listed(20, "partial", 7);
  assert.equal(cardInstalled(c), false);
  assert.deepEqual(cardInstallLayer(c), {
    kind: "many",
    target: { repo: "mattpocock/skills", branch: null, members: null, expected: 7 },
  });
});

test("#725 有推荐清单、清单里的都装了、仓库里还有没装的：`安装`，推入合集介绍页（同点整卡），不推入一个都没勾的安装页", () => {
  const c = listed(27, "all", 0);
  assert.equal(cardInstalled(c), false);
  assert.deepEqual(cardInstallLayer(c), { kind: "collection", repo: "mattpocock/skills", seed: c });
  assert.deepEqual(cardInstallLayer(c), cardLayer(c));
});

test("#725 没有推荐清单：照旧，全装了 `✓`，否则 `安装` 一次装全部", () => {
  // 推荐的已装状态同 installState
  const partial = {
    ...card(false),
    installedCount: 3,
    installState: "partial" as const,
    recommendedState: "partial" as const,
    toInstall: 16,
  };
  assert.equal(cardInstalled(partial), false);
  assert.deepEqual(cardInstallLayer(partial), {
    kind: "many",
    target: { repo: "anthropics/skills", branch: null, members: null, expected: 16 },
  });
  assert.equal(cardInstalled(card(false)), false);
  // 单个 skill 的仓库照旧装那一个
  assert.equal(cardInstallLayer(card(true)).kind, "skill");
  // 不知道仓库里有哪些 skill（没有摘要）：装了上榜的某个也只是 partial，不说 `✓`
  const unknown = {
    ...card(false),
    skillCount: null,
    installedCount: 1,
    installState: "partial" as const,
    recommendedState: "partial" as const,
  };
  assert.equal(cardInstalled(unknown), false);
  assert.equal(cardInstallLayer(unknown).kind, "many");
});

// ── 返回时焦点还给谁（#438）──

/// 假 DOM：一棵只认 class、role、标签的小树，`closest` 往上找、`querySelector` 往下找
interface Fake {
  name: string;
  tag: string;
  cls: string[];
  role?: string;
  href?: boolean;
  parent: Fake | null;
  kids: Fake[];
  isConnected: boolean;
  closest(selector: string): Fake | null;
  querySelector(selector: string): Fake | null;
}
const matches = (node: Fake, selector: string) =>
  selector.split(",").some((one) => {
    const s = one.trim();
    if (s === "button") return node.tag === "button";
    if (s === "a[href]") return node.tag === "a" && node.href === true;
    if (s === '[role="listitem"]') return node.role === "listitem";
    if (s.startsWith(".")) return node.cls.includes(s.slice(1));
    throw new Error(`假 DOM 不认 ${s}`);
  });
function el(name: string, tag: string, attrs: Partial<Fake>, kids: Fake[] = []): Fake {
  const node: Fake = {
    name,
    tag,
    cls: [],
    parent: null,
    kids,
    isConnected: true,
    ...attrs,
    closest(selector) {
      for (let at: Fake | null = node; at; at = at.parent) if (matches(at, selector)) return at;
      return null;
    },
    querySelector(selector) {
      for (const kid of node.kids) {
        if (matches(kid, selector)) return kid;
        const deep = kid.querySelector(selector);
        if (deep) return deep;
      }
      return null;
    },
  };
  for (const kid of kids) kid.parent = node;
  return node;
}

/// 一张卡（RepoCard）：整卡键、名字、右端 `安装`、说明
function repoCard() {
  const open = el("open", "button", { cls: ["dsc-card__open"] });
  const install = el("install", "button", { cls: ["ss-btn"] });
  const label = el("installLabel", "span", {});
  install.kids = [label];
  label.parent = install;
  const action = el("action", "span", { cls: ["dsc-card__action"] }, [install]);
  const desc = el("desc", "span", { cls: ["dsc-card__desc"] });
  const card = el("card", "div", { role: "listitem", cls: ["dsc-card"] }, [
    open,
    el("head", "span", {}, [action]),
    desc,
  ]);
  el("list", "div", { role: "list" }, [card]);
  return { open, install, label, desc };
}

test("入口：点卡（整卡键或卡上的字）是整卡键；点卡上的 `安装` 是那颗键，卡是整卡键", () => {
  const c = repoCard();
  assert.deepEqual(entryOf(c.open), { key: c.open, card: c.open });
  // 说明浮在整卡键上面，点它同点卡
  assert.deepEqual(entryOf(c.desc), { key: c.open, card: c.open });
  // 点在键里的字上（WebKit 的点击目标可能是键里的 span）
  assert.deepEqual(entryOf(c.label), { key: c.install, card: c.open });
  assert.deepEqual(entryOf(c.install), { key: c.install, card: c.open });
});

test("入口：榜单行（RankRow）同卡；不在卡里的键（节头 `全部 ›`、`从链接安装`、介绍页的 `安装`）卡就是它自己", () => {
  const open = el("rowOpen", "button", { cls: ["dsc-rank__open"] });
  const name = el("name", "span", { cls: ["dsc-rank__name"] });
  el("row", "div", { role: "listitem", cls: ["dsc-rank"] }, [open, name]);
  assert.deepEqual(entryOf(name), { key: open, card: open });
  const viewAll = el("viewAll", "button", {});
  el("shelfHead", "div", {}, [viewAll]);
  assert.deepEqual(entryOf(viewAll), { key: viewAll, card: viewAll });
  // 不是点出来的推入（没有点击目标）、点在空白处：没有入口
  assert.deepEqual(entryOf(null), { key: null, card: null });
  assert.deepEqual(entryOf(el("blank", "div", {})), { key: null, card: null });
});

test("返回还给入口键；入口键不在了（重取列表换了卡）还给卡；整叠收起（装完）还给入口卡，不还给 `安装`", () => {
  const c = repoCard();
  const entry = entryOf(c.install);
  assert.equal(entryFocus(entry, false), c.install);
  assert.equal(entryFocus(entry, true), c.open);
  c.install.isConnected = false;
  assert.equal(entryFocus(entry, false), c.open);
  c.open.isConnected = false;
  assert.equal(entryFocus(entry, false), null);
  assert.equal(entryFocus(entry, true), null);
  assert.equal(entryFocus({ key: null, card: null }, false), null);
});

test("#684 进行中的工作＝栈里有没滑回的安装页：只有介绍页、榜单、合集时没有；装完整叠滑回也没有", () => {
  const row = { id: "x" } as never;
  let nav = emptyNav();
  assert.equal(hasInstallWork(nav), false, "发现 首屏");
  nav = pushLayer(nav, { kind: "intro", item: row });
  nav = pushLayer(nav, { kind: "collection", repo: "a/b", seed: null });
  assert.equal(hasInstallWork(nav), false, "只是在逛");
  const intro = nav;
  for (const layer of [
    { kind: "skill", target: row },
    { kind: "many", target: row },
    { kind: "mcp", item: row },
  ] as const) {
    const withInstall = pushLayer(intro, layer);
    assert.equal(hasInstallWork(withInstall), true, layer.kind);
    assert.equal(hasInstallWork(collapseAll(withInstall)), false, `${layer.kind}：装完整叠滑回`);
    const top = withInstall.entries[withInstall.entries.length - 1];
    assert.equal(hasInstallWork(closeLayer(withInstall, top.id)), false, `${layer.kind}：退回`);
  }
});
