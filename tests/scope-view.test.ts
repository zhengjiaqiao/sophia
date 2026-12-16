import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_CHIPS,
  addedProject,
  chipProjects,
  chipRoom,
  dupNotes,
  fitChips,
  listProjects,
  listSearchable,
  matchProject,
  measuredProjects,
  placeCount,
  trackSlot,
  resolveSource,
  rowsByPlace,
  slotView,
  sourceOptions,
  type ChipMetrics,
  type ScopeProject,
} from "../src/scopeView.ts";

/// 筛选行的 `位置` 胶囊与 `来源` 下拉（spec 2026-09-26-object-first-navigation R4 R5；2026-09-27-skill-mcp-market R2）

const proj = (n: number): ScopeProject => ({
  key: `project:/w/p${n}`,
  label: `p${n}`,
  path: `/w/p${n}`,
});
const list = (count: number) => Array.from({ length: count }, (_, i) => proj(i + 1));

test("AC7 恰好 6 个项目：全部露出，没有末位", () => {
  assert.equal(MAX_CHIPS, 6);
  const r = chipProjects(list(6));
  assert.deepEqual(
    r.chips.map((p) => p.label),
    ["p1", "p2", "p3", "p4", "p5", "p6"],
  );
  assert.deepEqual(r.rest, []);
  assert.deepEqual(slotView(r.rest, "all", null), { kind: "none" });
});

test("AC7 7 个项目：前 6 个 + 末位里是第 7 个", () => {
  const r = chipProjects(list(7));
  assert.equal(r.chips.length, 6);
  assert.deepEqual(
    r.rest.map((p) => p.label),
    ["p7"],
  );
});

test("#671 胶囊与末位怎么分：只看最近活跃的先后与放得下几颗，选了哪个都不挪进、挤出", () => {
  const r = chipProjects(list(10), 4);
  assert.deepEqual(
    r.chips.map((p) => p.label),
    ["p1", "p2", "p3", "p4"],
  );
  assert.deepEqual(
    r.rest.map((p) => p.label),
    ["p5", "p6", "p7", "p8", "p9", "p10"],
  );
  assert.deepEqual(chipProjects(list(3), 99).rest, [], "上限照旧是 6");
  assert.equal(chipProjects(list(10), 99).chips.length, 6);
});

test("#671 末位显示什么：没选过 更多；选中收起来的那个是它（选中态）；点了前面的仍写记住的名字（灰）", () => {
  const { rest } = chipProjects(list(10), 4);
  assert.deepEqual(slotView(rest, "all", null), { kind: "more" }, "① 从没选过");
  assert.deepEqual(
    slotView(rest, "project:/w/p9", null),
    { kind: "project", project: proj(9), selected: true },
    "③ 选了单子里的一项（还没记住时也写它：任何时候都有一颗亮着）",
  );
  assert.deepEqual(
    slotView(rest, "project:/w/p2", "project:/w/p9"),
    { kind: "project", project: proj(9), selected: false },
    "④ 再点前面的胶囊：末位灰着、仍写 p9",
  );
  assert.deepEqual(slotView(rest, "user", "project:/w/p9"), {
    kind: "project",
    project: proj(9),
    selected: false,
  });
  assert.deepEqual(
    slotView(rest, "project:/w/p7", "project:/w/p9"),
    { kind: "project", project: proj(7), selected: true },
    "选了收起来的另一个：末位换成它",
  );
});

test("#671 边角：记住的排进了前面、不在了，末位回到 更多，同一个项目不出现两次", () => {
  const { chips, rest } = chipProjects(list(10), 4);
  assert.ok(chips.some((p) => p.key === "project:/w/p3"));
  assert.deepEqual(slotView(rest, "all", "project:/w/p3"), { kind: "more" }, "排进了前面");
  assert.deepEqual(slotView(rest, "project:/w/p3", "project:/w/p3"), { kind: "more" });
  assert.deepEqual(
    slotView(rest, "all", "project:/w/gone"),
    { kind: "more" },
    "取消勾选、文件夹没了",
  );
});

test("#671 末位记住哪个：选上收起来的就记它；选前面的、全部、用户级不改记着的（排进前面也不忘）", () => {
  const all = list(10);
  const { rest } = chipProjects(all, 4);
  const pick = (slot: string | null, location: string) =>
    trackSlot({ slot, seen: "all" }, all, rest, location).slot;
  assert.equal(pick(null, "project:/w/p9"), "project:/w/p9");
  assert.equal(pick("project:/w/p9", "project:/w/p7"), "project:/w/p7");
  assert.equal(pick("project:/w/p9", "project:/w/p2"), "project:/w/p9");
  assert.equal(pick("project:/w/p9", "user"), "project:/w/p9");
  assert.equal(pick(null, "user"), null);
  assert.equal(
    trackSlot(
      { slot: "project:/w/p5", seen: "project:/w/p2" },
      all,
      chipProjects(all, 6).rest,
      "project:/w/p2",
    ).slot,
    "project:/w/p5",
    "拉宽窗口、p5 进了前面：记着的不丢，窄回去它还在末位",
  );
});

test("#671 窗口窄→宽一来一回：前排的选中项被挤进末位不顶掉记着的，拉宽回来末位仍写它", () => {
  const all = list(10);
  // 末位记着 p9、灰着，选中前排第 3 颗 p3，放得下 4 颗
  let mem = trackSlot(
    { slot: "project:/w/p9", seen: "project:/w/p3" },
    all,
    chipProjects(all, 4).rest,
    "project:/w/p3",
  );
  // 拉窄到 2 颗：p3 落进末位，暂时写它（选中态），记着的还是 p9
  const narrow = chipProjects(all, 2).rest;
  mem = trackSlot(mem, all, narrow, "project:/w/p3");
  assert.equal(mem.slot, "project:/w/p9");
  assert.deepEqual(slotView(narrow, "project:/w/p3", mem.slot), {
    kind: "project",
    project: proj(3),
    selected: true,
  });
  // 再拉宽：p3 回到前排，末位写 p9（灰）
  const wide = chipProjects(all, 4).rest;
  mem = trackSlot(mem, all, wide, "project:/w/p3");
  assert.deepEqual(slotView(wide, "project:/w/p3", mem.slot), {
    kind: "project",
    project: proj(9),
    selected: false,
  });
});

test("#671 刚打开：还没记过才认收起来的选中项；窗口窄时前排的选中项落在末位不顶掉记着的；列表还没有它先不认", () => {
  const all = list(10);
  const narrow = chipProjects(all, 2).rest;
  assert.equal(
    trackSlot({ slot: null, seen: null }, all, narrow, "project:/w/p9").slot,
    "project:/w/p9",
  );
  assert.equal(
    trackSlot({ slot: "project:/w/p9", seen: null }, all, narrow, "project:/w/p3").slot,
    "project:/w/p9",
  );
  const waiting = trackSlot({ slot: null, seen: "all" }, all, narrow, "project:/w/new");
  assert.deepEqual(waiting, { slot: null, seen: "all" }, "刚添加、列表没读回来：等它出现");
  const added = [...all, { key: "project:/w/new", label: "new", path: "/w/new" }];
  assert.equal(
    trackSlot(waiting, added, chipProjects(added, 2).rest, "project:/w/new").slot,
    "project:/w/new",
  );
});

/// 量出来的一行：776 宽的面板，右端 `来源：全部 ˅` 约 90 + 16；`位置` + 8 + `全部` + 6 + `用户级` 约 130；
/// 胶囊间 6；末位预留 216（名字截到 180 + ˅）
const metrics = (widths: Record<string, number>, width = 776 - 90 - 16): ChipMetrics => ({
  width,
  fixed: 130,
  gap: 6,
  slot: 216,
  widthOf: (key) => widths[key] ?? 0,
});
const even = (count: number, each: number) =>
  Object.fromEntries(list(count).map((p) => [p.key, each]));
const usedBy = (m: ChipMetrics, n: number, total: number) =>
  m.fixed +
  list(total)
    .slice(0, n)
    .reduce((s, p) => s + m.gap + m.widthOf(p.key), 0) +
  (total > n ? m.gap + m.slot : 0);

test("#671 预留宽度：有收起来的项目时末位一律按最大宽算，前面放几颗与末位此刻写什么无关", () => {
  const eight = list(8);
  const m = metrics(even(8, 60));
  const n = fitChips(eight, m);
  // 130 + 5×66 + 222 = 682 > 670；4 颗 616 ≤ 670
  assert.equal(n, 4);
  assert.ok(usedBy(m, n, 8) <= m.width);
  assert.ok(usedBy(m, n + 1, 8) > m.width, "再多一颗就放不下了");
});

test("AC2 项目名很长时收得更早，这一行不折行（露出的连同末位的预留宽放得下）", () => {
  const eight = list(8);
  const m = metrics(even(8, 180));
  const n = fitChips(eight, m);
  assert.ok(n < 6, `收进末位：${n}`);
  assert.ok(usedBy(m, n, 8) <= m.width);
  assert.ok(usedBy(m, n + 1, 8) > m.width);
});

test("AC2 项目都放得下时没有末位，最后一格不用给末位留位", () => {
  const six = list(6);
  // 6 个各 70：130 + 6×76 = 586 ≤ 600；要是还给末位留 222 就超了
  assert.equal(fitChips(six, metrics(even(6, 70), 600)), 6);
  assert.deepEqual(chipProjects(six, 6).rest, []);
});

test("#671 量尺只量前 6 个：末位按预留宽算，不量选中的那个", () => {
  assert.deepEqual(
    measuredProjects(list(10)).map((p) => p.label),
    ["p1", "p2", "p3", "p4", "p5", "p6"],
  );
});

test("一个项目片都放不下：前面一颗都不露，项目全在末位", () => {
  const eight = list(8);
  const m = metrics(even(8, 60), 300);
  assert.equal(fitChips(eight, m), 0);
  assert.deepEqual(chipProjects(eight, 0).chips, []);
  assert.deepEqual(slotView(chipProjects(eight, 0).rest, "project:/w/p8", null), {
    kind: "project",
    project: proj(8),
    selected: true,
  });
});

/// #704 真机量的数（1250 宽窗口，行宽 984，间隔 12）：`生效范围` + `全部` + `用户级` 178、项目片 149 149 72 128、
/// 末位预留 216；`来源` 右沿到行尾 128（`存放位置：全部 ˅` 128 + 与 `来源` 间 8 − 右端向外扩的 8，按 AX 边界读：
/// 1250 宽行尾 1216、`来源` 右沿 1088），`来源：全部 ˅` 100（选了 `mattpocock/skills` 时 182）
const real = (row: number, fromBase: number | null): ChipMetrics => ({
  width: chipRoom({ row, gap: 12, rest: 128, fromBase }),
  fixed: 178,
  gap: 6,
  slot: 216,
  widthOf: (key) => ({ p1: 149, p2: 149, p3: 72, p4: 128 })[key.slice("project:/w/".length)] ?? 0,
});

test("#704 胶囊能用的宽：右端按 `来源：全部 ˅` 算，没有右端时整行都给胶囊", () => {
  assert.equal(chipRoom({ row: 984, gap: 12, rest: 128, fromBase: 100 }), 744);
  // 没有 `来源`（MCP 页）：只减 `存放位置`
  assert.equal(chipRoom({ row: 984, gap: 12, rest: 128, fromBase: null }), 844);
  // 右端什么都没有（安装页、MCP 页还没有存放位置时）：不减间隔
  assert.equal(chipRoom({ row: 984, gap: 12, rest: 0, fromBase: null }), 984);
});

test("#704 项目片个数不随 `来源` 选了什么变：长名字不进算式，1250 宽四个都露出", () => {
  const four = list(4);
  // 修前按胶囊那一格量：选了 182 宽的长名字，格宽 984 - 12 - 128 - 182 = 662，只放得下 1 颗 + 末位
  assert.equal(fitChips(four, { ...real(984, 100), width: 984 - 12 - 128 - 182 }), 1);
  // 修后：不论此刻写的是 `全部` 还是长名字，都按 100 算
  assert.equal(fitChips(four, real(984, 100)), 4);
  // 1100 宽（行宽 834）：放 1 颗 + 末位，长名字用末位预留出来的空当
  assert.equal(fitChips(four, real(834, 100)), 1);
});

test("#704 `来源` 的值至少留 8ch：按 `来源：` + 8ch + `˅`（真机约 130）预留，窗口窄时前面少放", () => {
  const four = list(4);
  // 1250 宽（行宽 984）：四个照样都露出，长名字截到 `mattpoco…`
  assert.equal(fitChips(four, real(984, 130)), 4);
  // 行宽 950（窗口约 1216）：按 `全部` 的 100 算放得下四个，按 130 算放不下，退到 1 颗 + 末位
  // （少的不止一颗：一旦有收起来的，末位按最大宽 216 预留，#671）
  assert.equal(fitChips(four, real(950, 100)), 4);
  assert.equal(fitChips(four, real(950, 130)), 1);
});

test("R2 来源下拉：只列当前位置里有的来源，按行数从多到少，右侧带条数", () => {
  const opts = sourceOptions([
    "通用仓库",
    "WeiboAP",
    "通用仓库",
    "ego lite",
    "通用仓库",
    "WeiboAP",
  ]);
  assert.deepEqual(opts, [
    { label: "通用仓库", count: 3 },
    { label: "WeiboAP", count: 2 },
    { label: "ego lite", count: 1 },
  ]);
  assert.deepEqual(sourceOptions([]), []);
});

test("AC3 选了来源 WeiboAP，换到一个没有它的项目：回到 全部（表不为空）", () => {
  const cardbox = sourceOptions(["WeiboAP", "通用仓库"]);
  assert.equal(resolveSource("WeiboAP", cardbox), "WeiboAP");
  const other = sourceOptions(["通用仓库", "通用仓库"]);
  assert.equal(resolveSource("WeiboAP", other), null, "不在了回到全部");
  assert.equal(resolveSource(null, other), null);
  const rows = ["通用仓库", "通用仓库"];
  const value = resolveSource("WeiboAP", other);
  assert.equal(
    rows.filter((label) => value === null || label === value).length,
    2,
    "回到全部后表不为空",
  );
});

test("AC11 单子里的搜索：只认名字，不分大小写（#665：路径只在提示框里，不参与匹配）", () => {
  const w: ScopeProject = { key: "project:/c/WeiboAP", label: "WeiboAP", path: "/c/WeiboAP" };
  assert.equal(matchProject(w, "weibo"), true);
  assert.equal(matchProject(w, "/c/"), false, "路径不算");
  assert.equal(matchProject(w, "cardbox"), false);
  assert.equal(matchProject(w, "  "), true, "空查询全留");
});

/// #665 / #671 项目单子：搜索框、重名灰字、个数、加了项目切过去

const at = (path: string): ScopeProject => ({
  key: `project:${path}`,
  label: path.split("/").pop()!,
  path,
});

test("#665 项目超过 8 个才出搜索框", () => {
  assert.equal(listSearchable(0), false);
  assert.equal(listSearchable(8), false, "8 个以内方向键直接在单子里走");
  assert.equal(listSearchable(9), true);
});

test("#671 单子列哪几个项目：末位的只给没露出来的，⌘P 的给全部；输入后只列名字匹配的", () => {
  const all = [at("/w/CardBox"), at("/w/user-guide"), at("/w/blog")];
  const { chips, rest } = chipProjects(all, 1);
  assert.deepEqual(
    listProjects(rest, "").map((p) => p.label),
    ["user-guide", "blog"],
    "末位：不列全部、用户级，也不列前面已经平铺出来的",
  );
  assert.ok(!listProjects(rest, "").some((p) => chips.includes(p)));
  assert.deepEqual(
    listProjects(all, "").map((p) => p.label),
    ["CardBox", "user-guide", "blog"],
    "⌘P：全部项目，含前面露出来的",
  );
  assert.deepEqual(
    listProjects(all, "blog").map((p) => p.label),
    ["blog"],
  );
  assert.deepEqual(listProjects(all, "用户"), [], "用户级不在单子里");
});

test("#665 重名项目名字后的灰字也参与搜索：看得见的 `web shop` 搜 `shop` 找得到；路径里的词仍搜不到", () => {
  const list = [at("/w/shop/web"), at("/w/admin/web"), at("/w/CardBox")];
  const notes = dupNotes(list);
  assert.deepEqual(
    listProjects(list, "shop", notes).map((p) => p.path),
    ["/w/shop/web"],
  );
  assert.deepEqual(
    listProjects(list, "w", notes).map((p) => p.path),
    ["/w/shop/web", "/w/admin/web"],
    "w 只按名字（web）认，不认路径里的 /w/",
  );
});

test("#665 重名才区分：名字后跟上一级文件夹，上一级也一样再往上取", () => {
  const notes = dupNotes([
    at("/Users/me/Project/shop/web"),
    at("/Users/me/Work/admin/web"),
    at("/Users/me/CardBox"),
  ]);
  assert.deepEqual(
    [...notes],
    [
      ["project:/Users/me/Project/shop/web", "shop"],
      ["project:/Users/me/Work/admin/web", "admin"],
    ],
    "不重名的 CardBox 不带灰字",
  );
  const deeper = dupNotes([at("/a/x/app/web"), at("/b/x/app/web")]);
  assert.deepEqual([...deeper.values()], ["a", "b"], "上一级、再上一级都一样：取到能分开的那一级");
  const three = dupNotes([at("/a/shop/web"), at("/b/shop/web"), at("/c/admin/web")]);
  assert.deepEqual(
    [...three.values()],
    ["a", "b", "c"],
    "三个同名：要整组各不相同，shop 两个分不开就再往上",
  );
  const root = dupNotes([at("/web"), at("/srv/web")]);
  assert.deepEqual([...root.values()], ["/", "srv"], "上面没有了写根");
});

test("#665 每一项的个数：用户级是 global 那一页，全部是各页之和，没有这一页的项目是 0；先过存放位置筛选", () => {
  const pages = [
    { key: "global", rows: [{ s: "a" }, { s: "b" }, { s: "a" }] },
    { key: "project:/w/CardBox", rows: [{ s: "a" }, { s: "c" }] },
  ];
  const all = rowsByPlace(pages);
  assert.equal(placeCount("user", all), 3);
  assert.equal(placeCount("project:/w/CardBox", all), 2);
  assert.equal(placeCount("all", all), 5);
  assert.equal(placeCount("project:/w/mcp-only", all), 0, "只配了 MCP 的项目在 Skills 页写 0");
  const onlyA = rowsByPlace(pages, (row) => row.s === "a");
  assert.equal(placeCount("user", onlyA), 2);
  assert.equal(placeCount("all", onlyA), 3, "选了存放位置时在它下面数");
});

test("#665 加了项目之后切到哪一个：认加进去的路径；认不到认这次新出现的那一个；还认不出等下一轮", () => {
  const before = new Set(["project:/w/a"]);
  assert.equal(
    addedProject("project:/w/new", before, ["project:/w/a", "project:/w/new"]),
    "project:/w/new",
  );
  assert.equal(
    addedProject("project:/w/a", before, ["project:/w/a"]),
    "project:/w/a",
    "本来就在：切过去",
  );
  assert.equal(
    addedProject("project:/link/new", before, ["project:/w/a", "project:/real/new"]),
    "project:/real/new",
    "同一个文件夹按另一种写法出现",
  );
  assert.equal(addedProject("project:/w/new", before, ["project:/w/a"]), null, "扫描还没回来");
  assert.equal(
    addedProject("project:/w/new", before, ["project:/w/a", "project:/x", "project:/y"]),
    null,
    "新出现的不止一个：不猜",
  );
});
