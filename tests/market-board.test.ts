/// 发现页货架与榜单的视图模型（#390；DESIGN「发现与安装 › skill：首屏是货架」）
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  boardRows,
  boardStatus,
  boardUpdated,
  collectionAction,
  defaultPicks,
  FOLD_AT,
  groupNote,
  groupStartsOpen,
  foldedOut,
  hiddenRows,
  openTruncated,
  PEEK,
  peekCount,
  heatText,
  heatUnit,
  installManyTitle,
  memberGroups,
  memberOrder,
  membersState,
  repoDesc,
  repoMeta,
  searchMeta,
  shelfTitle,
  siblingsText,
  topOneTip,
} from "../src/market/discoverView.ts";
import { setLocale } from "../src/i18n.ts";

afterEach(() => setLocale("zh-Hans"));

const repo = (
  over: Partial<{ official: boolean; skillCount: number | null; heat: number }> = {},
) => ({
  official: true,
  skillCount: 19 as number | null,
  heat: 99_000,
  ...over,
});

test("热度：近一周与总榜，中文一万起写「万」", () => {
  setLocale("zh-Hans");
  assert.equal(heatText(99_000, true), "近一周 9.9 万人安装");
  assert.equal(heatText(812, true), "近一周 812 人安装");
  assert.equal(heatText(62_000, false), "6.2 万人安装过");
  assert.equal(heatText(812, false), "812 人安装过");
  assert.equal(heatUnit(true), "近一周安装");
  assert.equal(heatUnit(false), "人安装过");
});

test("热度：English 用紧凑数字，按数量分单复数", () => {
  setLocale("en");
  assert.equal(heatText(12_400, true, "en"), "Installed by 12K this week");
  assert.equal(heatText(62_000, false, "en"), "62K installs");
  assert.equal(heatText(1, false, "en"), "1 install");
  assert.equal(heatUnit(true), "weekly installs");
});

test("繁體：近一週 / 萬", () => {
  setLocale("zh-Hant");
  assert.equal(heatText(99_000, true, "zh-Hant"), "近一週 9.9 萬人安裝");
  assert.equal(heatUnit(false), "人安裝過");
});

test("来历：官方 · N 个 skill · 热度；装了一部分时换成已安装 k / N", () => {
  setLocale("zh-Hans");
  const none = { state: "none" as const, installed: 0 };
  assert.equal(repoMeta(repo(), none, true).text, "官方 · 19 个 skill · 近一周 9.9 万人安装");
  assert.equal(repoMeta(repo(), none, true).multi, true);
  assert.equal(
    repoMeta(repo(), { state: "partial", installed: 3 }, false).text,
    "官方 · 已安装 3 / 19 · 9.9 万人安装过",
  );
  // 全装了不再写已装 k / N（卡右端是 ✓ 已安装）
  assert.equal(repoMeta(repo(), { state: "all", installed: 19 }, false).lead, "官方 · 19 个 skill");
});

test("来历：1 个 skill 或不知道个数时不写个数、热度也不挂「其中最多」", () => {
  setLocale("zh-Hans");
  const none = { state: "none" as const, installed: 0 };
  const one = repoMeta(repo({ official: false, skillCount: 1, heat: 812 }), none, false);
  assert.equal(one.text, "812 人安装过");
  assert.equal(one.multi, false);
  assert.equal(repoMeta(repo({ skillCount: null }), none, true).lead, "官方");
});

test("来历：English 个数按单复数", () => {
  setLocale("en");
  const none = { state: "none" as const, installed: 0 };
  assert.equal(
    repoMeta(repo({ heat: 12_400 }), none, true, "en").text,
    "Official · 19 skills · Installed by 12K this week",
  );
  assert.equal(
    repoMeta(repo({ skillCount: 2 }), { state: "partial", installed: 1 }, false, "en").lead,
    "Official · 1 of 2 installed",
  );
  assert.equal(topOneTip(), "The most-installed one among them");
});

test("搜索结果的来历与同仓库提示", () => {
  setLocale("zh-Hans");
  assert.equal(searchMeta("anthropics/skills", true), "官方 · anthropics/skills");
  assert.equal(searchMeta("a/b", false), "a/b");
  assert.equal(siblingsText(18), "同一个仓库里还有 18 个 skill");
  setLocale("en");
  assert.equal(siblingsText(1), "1 more skill in this repository");
  assert.equal(siblingsText(18), "18 more skills in this repository");
});

test("合集的安装键：已全部安装 / 先勾选 / 安装 N 个", () => {
  setLocale("zh-Hans");
  assert.deepEqual(collectionAction(5, "all"), {
    kind: "done",
    label: "已全部安装",
    reason: null,
  });
  assert.deepEqual(collectionAction(0, "none"), {
    kind: "none",
    label: "安装",
    reason: "先勾选要安装的",
  });
  assert.deepEqual(collectionAction(0, "partial").kind, "none");
  assert.deepEqual(collectionAction(16, "partial"), {
    kind: "install",
    label: "安装 16 个",
    reason: null,
  });
  setLocale("en");
  assert.equal(collectionAction(16, "none").label, "Install 16");
});

test("组名、榜单页更新时间、安装页多个", () => {
  setLocale("zh-Hans");
  assert.equal(shelfTitle(true), "近一周热门");
  assert.equal(shelfTitle(false), "总榜");
  const now = new Date(1_000_000 * 1000);
  assert.equal(boardUpdated(null, now), null);
  assert.match(boardUpdated(1_000_000 - 180, now) ?? "", /更新$/);
  assert.equal(installManyTitle("anthropics/skills"), "安装 anthropics/skills");
  setLocale("en");
  assert.equal(shelfTitle(true), "Popular this week");
});

test("榜单页更新时间：随包快照写「随包附带的列表」", () => {
  const now = new Date(1_000_000 * 1000);
  assert.equal(boardStatus(null, now), "随包附带的列表");
  assert.equal(boardStatus(1_000_000 - 180, now), boardUpdated(1_000_000 - 180, now));
});

test("卡的说明：有简介用简介，为空时写前几个成员名，都没有不占位", () => {
  assert.equal(
    repoDesc({ description: " Public repository ", memberNames: ["a"] }),
    "Public repository",
  );
  assert.equal(
    repoDesc({ description: null, memberNames: ["pdf", "docx", "xlsx", "pptx"] }),
    "pdf、docx、xlsx",
  );
  assert.equal(repoDesc({ description: "", memberNames: [] }), null);
});

test("合集已装状态与成员先后：能装的在前、已装的沉底，各自保持原先后", () => {
  assert.equal(membersState(0, 19), "none");
  assert.equal(membersState(3, 19), "partial");
  assert.equal(membersState(19, 19), "all");
  assert.equal(membersState(0, 0), "none");
  const m = (name: string, installed: boolean) => ({
    name,
    installedIn: installed ? ["global"] : [],
  });
  const members = [m("a", true), m("b", false), m("c", true), m("d", false)];
  assert.deepEqual(
    memberOrder(members).map((x) => x.name),
    ["b", "d", "a", "c"],
  );
  assert.deepEqual(
    members.map((x) => x.name),
    ["a", "b", "c", "d"],
  );
});

test("完整榜单当前组的行：近一周与总榜各取各的，没有就空", () => {
  const board = { weekFull: ["w1", "w2"], totalFull: ["t1"] };
  assert.deepEqual(boardRows(board, true), ["w1", "w2"]);
  assert.deepEqual(boardRows(board, false), ["t1"]);
  assert.deepEqual(boardRows({ weekFull: null, totalFull: ["t1"] }, true), []);
  assert.deepEqual(boardRows(null, false), []);
});

// ── 合集分节、默认勾作者推荐的（#651） ──

/// mattpocock/skills 那样：两节推荐的、两节清单外的
const mp = (path: string, installed: boolean, recommended: boolean) => ({
  name: path.split("/").pop() ?? path,
  path,
  installedIn: installed ? ["global"] : [],
  recommended,
});
const mattSections = [
  { name: "engineering", recommended: true, paths: ["e/a", "e/b"] },
  { name: "productivity", recommended: true, paths: ["p/c"] },
  { name: "in-progress", recommended: false, paths: ["i/d"] },
  { name: "misc", recommended: false, paths: ["m/e"] },
];

test("合集分节：没装过时按后端给的先后，默认只勾推荐的", () => {
  const members = [
    mp("e/a", false, true),
    mp("e/b", false, true),
    mp("i/d", false, false),
    mp("m/e", false, false),
    mp("p/c", false, true),
  ];
  const groups = memberGroups(members, mattSections);
  assert.deepEqual(
    groups.map((g) => [g.name, g.members.length, g.done, groupNote(g)]),
    [
      ["engineering", 2, false, null],
      ["productivity", 1, false, null],
      ["in-progress", 1, false, null],
      ["misc", 1, false, null],
    ],
  );
  assert.deepEqual(defaultPicks(members), ["e/a", "e/b", "p/c"]);
});

test("合集分节：节都摊开（清单外的、全装了的也是）；节多于 FOLD_AT 全部收起", () => {
  assert.equal(groupStartsOpen(4), true);
  assert.equal(groupStartsOpen(FOLD_AT), true);
  assert.equal(groupStartsOpen(FOLD_AT + 1), false);
});

test("长的节先显示 PEEK 个：多 1 个不截；后面有默认勾上的不截（勾上的不藏）", () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `s/${i}` }));
  assert.equal(peekCount(list(PEEK + 1), new Set()), null);
  assert.equal(peekCount(list(PEEK + 2), new Set()), PEEK);
  assert.equal(peekCount(list(20), new Set(["s/0", "s/4"])), PEEK);
  assert.equal(peekCount(list(20), new Set(["s/5"])), null);
});

test("长节收起：藏前 PEEK 个之后没勾上的；拉开时勾上的照样看得见；全勾上或只藏得下 1 个就不收", () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `s/${i}` }));
  // 拉开时勾了 s/6、s/8：收起后它们留着，其余 5 个藏起来
  assert.deepEqual(foldedOut(list(PEEK + 6), new Set(["s/1", "s/6", "s/8"])), [
    "s/5",
    "s/7",
    "s/9",
    "s/10",
  ]);
  // 前 5 个之后全勾上：没东西可藏，不出「收起」
  const all = list(PEEK + 4);
  assert.deepEqual(foldedOut(all, new Set(all.map((m) => m.path))), []);
  // 刚好多 1 个：不收（不写「其余 1 个」），同开页时不截
  assert.deepEqual(foldedOut(list(PEEK + 1), new Set()), []);
  assert.equal(peekCount(list(PEEK + 1), new Set()), null);
  // 只剩 1 个没勾：也不收
  const many = list(PEEK + 3);
  assert.deepEqual(foldedOut(many, new Set(["s/5", "s/6"])), []);
});

test("标题行全选后去勾任意两行，一个都不藏；全不选回到开页时的样子", () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `s/${i}` }));
  const section = list(PEEK + 4); // 9 个，开页时一个都没默认勾（mattpocock 的 in-progress）
  const picks = new Set<string>();
  const groups = [
    { name: "in-progress", members: section },
    { name: "short", members: list(3) },
  ];
  // 开页：先显示 5 个，藏 4 个
  assert.deepEqual([...hiddenRows(section, picks, undefined)], ["s/5", "s/6", "s/7", "s/8"]);
  // 标题行全选勾上：截过的长节记成拉开（短节不记），一个都不藏
  const folds = openTruncated(groups, picks, {});
  assert.deepEqual(folds, { "in-progress": { open: true } });
  assert.equal(hiddenRows(section, picks, folds["in-progress"]).size, 0);
  // 去勾 s/6、s/8：哪几行看得见只看开合与开页时的勾选，不看此刻的勾选——还是一个都不藏
  assert.equal(hiddenRows(section, picks, folds["in-progress"]).size, 0);
  // 拉开着、去勾了两行：可以 `收起`，收起后藏那两行之外没勾的
  const unticked = new Set(["s/0", "s/1", "s/2", "s/3", "s/4", "s/5", "s/7"]);
  assert.deepEqual(foldedOut(section, unticked), ["s/6", "s/8"]);
  // 全不选（页面清掉开合记录）：回到开页时的样子
  assert.deepEqual([...hiddenRows(section, picks, undefined)], ["s/5", "s/6", "s/7", "s/8"]);
  // 收着、收起时勾着 s/6：s/6 照样显示
  assert.deepEqual(
    [...hiddenRows(section, picks, { open: false, kept: ["s/6"] })],
    ["s/5", "s/7", "s/8"],
  );
  // 后面有默认勾的、刚好多 1 个的节不截：没有可藏的
  assert.equal(hiddenRows(section, new Set(["s/7"]), undefined).size, 0);
  assert.equal(hiddenRows(list(PEEK + 1), picks, undefined).size, 0);
});

test("合集分节：插件节第二行写插件的说明，状态句优先", () => {
  const sections = [
    { name: "python", recommended: true, paths: ["py/a"], description: "Python tools" },
    { name: "docs", recommended: true, paths: ["d/b"], description: null },
  ];
  const groups = memberGroups([mp("py/a", false, true), mp("d/b", false, true)], sections);
  assert.deepEqual(
    groups.map((g) => groupNote(g)),
    ["Python tools", null],
  );
  const done = memberGroups([mp("py/a", true, true), mp("d/b", false, true)], sections);
  assert.equal(groupNote(done[1]), "全部已安装");
});

test("合集分节：推荐的都装了，那两节收起沉底、写 全部已安装；默认一个都不勾", () => {
  const members = [
    mp("e/a", true, true),
    mp("e/b", true, true),
    mp("i/d", false, false),
    mp("m/e", false, false),
    mp("p/c", true, true),
  ];
  const groups = memberGroups(members, mattSections);
  assert.deepEqual(
    groups.map((g) => [g.name, g.done, g.installable]),
    [
      ["in-progress", false, ["i/d"]],
      ["misc", false, ["m/e"]],
      ["engineering", true, []],
      ["productivity", true, []],
    ],
  );
  assert.equal(groupNote(groups[2]), "全部已安装");
  assert.deepEqual(defaultPicks(members), []);
  assert.equal(collectionAction(0, membersState(3, 5)).kind, "none");
});

test("合集分节：节内能装的在前、已装的沉底；没有分节时整张列表一节、不画节头，默认能装的全勾", () => {
  const members = [mp("e/a", true, true), mp("e/b", false, true)];
  const [g] = memberGroups(members, mattSections.slice(0, 1));
  assert.deepEqual(
    g.members.map((m) => m.path),
    ["e/b", "e/a"],
  );
  const flat = memberGroups(members, []);
  assert.equal(flat.length, 1);
  assert.equal(flat[0].name, null);
  assert.equal(groupNote(flat[0]), null);
  // 没有清单（recommended 都是 true，或旧数据没有这一项）：能装的全勾
  assert.deepEqual(defaultPicks([{ path: "x", installedIn: [] }, mp("y", true, true)]), ["x"]);
});

test("合集分节：没落进任何一节的成员排进最后一节，不丢", () => {
  const members = [mp("e/a", false, true), mp("z/q", false, true)];
  const groups = memberGroups(members, mattSections.slice(0, 1));
  assert.deepEqual(
    groups.flatMap((g) => g.members.map((m) => m.path)),
    ["e/a", "z/q"],
  );
});

test("合集分节节头第二行：英文与繁体", () => {
  setLocale("en");
  assert.equal(groupNote({ done: false, description: null }), null);
  assert.equal(groupNote({ done: true, description: null }), "All installed");
  setLocale("zh-Hant");
  assert.equal(groupNote({ done: true, description: "x" }), "全部已安裝");
});
