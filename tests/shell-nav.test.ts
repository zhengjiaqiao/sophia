import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_NAV,
  GLOBAL_KEY,
  faceOf,
  goDestination,
  goFace,
  goLocation,
  goSlot,
  locationOf,
  locationsOf,
  migrateFromPlace,
  migrateScope,
  parseNav,
  resolveNav,
  serializeNav,
  slotOf,
} from "../src/shell/nav.ts";

/// 导航状态（spec 2026-09-26-object-first-navigation R3 R12；2026-09-27-skill-mcp-market R1–R3）：
/// 目的地、位置分开记；面（`我的 ｜ 发现`）只属于此刻这一页、这一趟（#684）

const A = "project:/w/a";
const B = "project:/w/b";
const CB = "project:/p/CardBox";

test("AC23 首次打开（没有记录、记录坏了）：落在 SKILLS · 我的 · 全部", () => {
  for (const raw of [null, "", "{不是 json", "42", "[]"]) {
    assert.deepEqual(parseNav(raw), DEFAULT_NAV, String(raw));
  }
  assert.equal(DEFAULT_NAV.destination, "skills");
  assert.deepEqual(DEFAULT_NAV.location, { skills: "all", mcp: "all" });
  assert.equal(DEFAULT_NAV.face, "mine");
});

test("R12 目的地与位置分开记：从模型页回到 SKILLS，位置仍是上次的", () => {
  const n = goDestination(goLocation(DEFAULT_NAV, A), "models");
  const back = parseNav(serializeNav(n));
  assert.deepEqual(back, n);
  assert.equal(locationOf(goDestination(back, "skills")), A);
});

test("认不得的字段逐项回到默认", () => {
  const n = parseNav(JSON.stringify({ destination: "用量", location: "/etc", face: "市场" }));
  assert.deepEqual(n, DEFAULT_NAV);
  const u = parseNav(JSON.stringify({ destination: "mcp", location: "user" }));
  assert.deepEqual(
    u,
    { ...DEFAULT_NAV, destination: "mcp", location: { skills: "user", mcp: "user" } },
    "旧形状（两页共用一个位置）：两页都从它起步",
  );
});

test("位置两页各记各的（产品负责人：skill 和 mcp 的筛选项不绑定）", () => {
  const skillsOnA = goLocation(DEFAULT_NAV, A);
  assert.equal(locationOf(skillsOnA), A);
  const onMcp = goDestination(skillsOnA, "mcp");
  assert.equal(locationOf(onMcp), "all", "MCP 页没选过，仍是 全部");
  const mcpOnB = goLocation(onMcp, B);
  assert.equal(locationOf(goDestination(mcpOnB, "skills")), A, "回到 SKILLS 仍是 A");
  assert.deepEqual(parseNav(serializeNav(mcpOnB)), mcpOnB);
  const models = goDestination(DEFAULT_NAV, "models");
  assert.equal(goLocation(models, A), models, "模型页没有位置");
  const bad = parseNav(
    JSON.stringify({ destination: "skills", location: { skills: "/etc", mcp: A } }),
  );
  assert.deepEqual(bad.location, { skills: "all", mcp: A }, "逐页认");
});

test("#684 从外面进 SKILLS / MCP 一律落在 我的：发现 不跨页记住；页内切换照旧", () => {
  const skillsDiscover = goFace(DEFAULT_NAV, "discover");
  assert.equal(faceOf(skillsDiscover), "discover");
  assert.equal(
    goFace(skillsDiscover, "discover"),
    skillsDiscover,
    "已经在那一面：原样返回同一个对象",
  );
  assert.equal(faceOf(goFace(skillsDiscover, "mine")), "mine", "页内切回 我的");
  for (const away of ["mcp", "models", "usage", "settings"] as const) {
    const out = goDestination(skillsDiscover, away);
    assert.equal(faceOf(out), "mine", `到 ${away}`);
    assert.equal(faceOf(goDestination(out, "skills")), "mine", `从 ${away} 回 SKILLS 落 我的`);
  }
  const mcpDiscover = goFace(goDestination(DEFAULT_NAV, "mcp"), "discover");
  assert.equal(faceOf(goDestination(mcpDiscover, "skills")), "mine", "从 MCP · 发现 到 SKILLS");
  assert.equal(
    faceOf(goDestination(goDestination(mcpDiscover, "models"), "mcp")),
    "mine",
    "MCP 也一样",
  );
  const models = goDestination(DEFAULT_NAV, "models");
  assert.equal(goFace(models, "discover"), models, "模型页没有面");
  assert.equal(faceOf(models), "mine");
});

test("#684 停在 发现 时再点一次侧栏里已选中的那一项回到 我的；停在 我的 时再点不变（同一个对象）", () => {
  for (const page of ["skills", "mcp"] as const) {
    const mine = goDestination(DEFAULT_NAV, page);
    assert.equal(goDestination(mine, page), mine, `${page}：在 我的 再点不变`);
    const discover = goFace(mine, "discover");
    const back = goDestination(discover, page);
    assert.equal(back.destination, page);
    assert.equal(faceOf(back), "mine", `${page}：在 发现 再点回 我的`);
  }
  const settings = goDestination(DEFAULT_NAV, "settings");
  assert.equal(goDestination(settings, "settings"), settings, "没有面的页再点不变");
});

test("#684 面不存盘：应用打开时一律落在 我的；旧记录里的 discover 也落 我的；位置照旧记住", () => {
  const n = goFace(goLocation(goDestination(DEFAULT_NAV, "mcp"), A), "discover");
  const saved = JSON.parse(serializeNav(n)) as Record<string, unknown>;
  assert.equal("face" in saved, false, "不写面");
  const back = parseNav(serializeNav(n));
  assert.equal(back.destination, "mcp");
  assert.equal(faceOf(back), "mine");
  assert.equal(locationOf(back), A, "位置照旧记住");
  const old = parseNav(
    JSON.stringify({
      destination: "skills",
      location: { skills: A, mcp: "all" },
      face: { skills: "discover", mcp: "discover" },
    }),
  );
  assert.equal(faceOf(old), "mine", "#684 之前存下的 发现 不读");
  assert.equal(locationOf(old), A);
});

test("#684 模型页 / 用量页不可用时落回 SKILLS 也是 我的", () => {
  const m = goDestination(goFace(DEFAULT_NAV, "discover"), "models");
  assert.equal(faceOf(resolveNav(m, [], false)), "mine");
});

test("AC4 R3 旧范围换算成位置：全部 / 项目级（未选）→ 全部；选了项目 → 它；用户级 → 用户级", () => {
  assert.equal(migrateScope({ level: "all", project: null }), "all");
  assert.equal(migrateScope({ level: "all", project: CB }), CB, "全部 + 项目 X → X");
  assert.equal(migrateScope({ level: "user", project: null }), "user");
  assert.equal(migrateScope({ level: "project", project: null }), "all", "项目级（未选）→ 全部");
  assert.equal(migrateScope({ level: "project", project: CB }), CB, "项目级 + CardBox → CardBox");
  assert.equal(migrateScope({ level: "everything" }), "all");
  assert.equal(migrateScope(null), "all");
});

test("AC4 R3 升级后打开：存着的旧形状（带 scope）直接换算；面默认 我的", () => {
  const old = (scope: unknown, destination = "mcp") =>
    parseNav(JSON.stringify({ destination, scope }));
  assert.deepEqual(old({ level: "project", project: CB }), {
    ...DEFAULT_NAV,
    destination: "mcp",
    location: { skills: CB, mcp: CB },
  });
  assert.equal(old({ level: "project", project: null }).location.mcp, "all");
  assert.equal(old({ level: "all", project: A }).location.skills, A);
  assert.equal(old({ level: "user", project: A }).location.mcp, "user");
  assert.equal(old({ level: "all", project: null }, "models").destination, "models");
});

test("AC4 R3 旧项目已经不在：项目列表读回来之后落回 全部", () => {
  const n = parseNav(
    JSON.stringify({ destination: "skills", scope: { level: "project", project: CB } }),
  );
  assert.equal(resolveNav(n, null, null), n, "还没读回来之前不动");
  assert.deepEqual(resolveNav(n, [A], null).location, { skills: "all", mcp: "all" });
});

test("AC24 更早的落点（sophia.shell.place）照样换算，读不懂的落默认、不报错", () => {
  const old = (o: unknown) => migrateFromPlace(JSON.stringify(o));
  assert.deepEqual(old({ view: "location", locationKey: "global", tab: "mcp", agentId: "codex" }), {
    ...DEFAULT_NAV,
    destination: "mcp",
    location: { skills: "user", mcp: "user" },
  });
  assert.deepEqual(old({ view: "location", locationKey: A, tab: "skills", agentId: "codex" }), {
    ...DEFAULT_NAV,
    destination: "skills",
    location: { skills: A, mcp: A },
  });
  assert.deepEqual(old({ view: "agent", locationKey: "global", tab: "skills", agentId: "codex" }), {
    ...DEFAULT_NAV,
    destination: "models",
    location: { skills: "user", mcp: "user" },
  });
  assert.deepEqual(old({ view: "settings", locationKey: A, tab: "mcp" })?.destination, "settings");
  assert.deepEqual(migrateFromPlace("一段读不懂的字符串"), DEFAULT_NAV);
  assert.equal(migrateFromPlace(null), null, "没有旧记忆就不迁移");
});

test("AC25 记着的项目不在了：回到全部；项目列表没读回来之前不动", () => {
  const proj = goLocation(DEFAULT_NAV, A);
  assert.equal(resolveNav(proj, null, null), proj);
  assert.equal(resolveNav(proj, [A, B], null), proj, "还在就原样返回同一个对象");
  assert.deepEqual(resolveNav(proj, [B], null).location, { skills: "all", mcp: "all" });
  const mcpOnA = goLocation(goDestination(DEFAULT_NAV, "mcp"), A);
  assert.deepEqual(
    resolveNav(goLocation(goDestination(mcpOnA, "skills"), B), [B], null).location,
    { skills: B, mcp: "all" },
    "只落回不在了的那一页",
  );
  const user = goLocation(DEFAULT_NAV, "user");
  assert.equal(resolveNav(user, [], null), user, "用户级、全部不看项目列表");
});

test("AC3 模型页不可用（非 macOS）：落到 SKILLS；还不知道时不动", () => {
  const m = goDestination(DEFAULT_NAV, "models");
  assert.equal(resolveNav(m, [], null), m);
  assert.equal(resolveNav(m, [], true), m);
  assert.equal(resolveNav(m, [], false).destination, "skills");
});

test("R11 用量页（⌘4）：落点记得住；这台机器没有用量（非 macOS）时落到 SKILLS，还不知道时不动", () => {
  const u = goDestination(DEFAULT_NAV, "usage");
  assert.equal(parseNav(serializeNav(u)).destination, "usage");
  assert.equal(resolveNav(u, [], null, null), u);
  assert.equal(resolveNav(u, [], null, true), u);
  assert.equal(resolveNav(u, [], null, false).destination, "skills");
  // 模型不可用不影响停在用量页
  assert.equal(resolveNav(u, [], false, true), u);
});

test("R2 位置算出这一屏涉及的位置：全部＝用户级 + 全部项目；用户级＝只有它；某个项目＝只有它", () => {
  const projects = [A, B];
  assert.deepEqual(locationsOf("all", projects), [GLOBAL_KEY, A, B]);
  assert.deepEqual(locationsOf("all", []), [GLOBAL_KEY], "没有项目时全部就是用户级");
  assert.deepEqual(locationsOf("user", projects), [GLOBAL_KEY]);
  assert.deepEqual(locationsOf(B, projects), [B], "某个项目不带用户级");
});

test("#671 末位记住的项目：两页各记各的，存下来再读回来一样；升级前的记录没有这一项时都是没记", () => {
  const n = goSlot(goDestination(DEFAULT_NAV, "skills"), A);
  assert.equal(slotOf(n), A);
  assert.equal(slotOf(goDestination(n, "mcp")), null, "MCP 那一页没记");
  assert.deepEqual(parseNav(serializeNav(n)), n, "重开应用还在");
  const old = parseNav(JSON.stringify({ destination: "mcp", location: { skills: A, mcp: "all" } }));
  assert.deepEqual(old.slot, { skills: null, mcp: null });
  assert.equal(old.location.skills, A, "旧记录别的项照读");
  assert.deepEqual(
    parseNav(JSON.stringify({ ...DEFAULT_NAV, slot: { skills: "/etc", mcp: 3 } })).slot,
    { skills: null, mcp: null },
    "认不得的值当没记",
  );
});

test("#671 goSlot 没变、不在 SKILLS / MCP 时原样返回同一个对象（不白白重画、不触发保存）", () => {
  const n = goSlot(DEFAULT_NAV, A);
  assert.equal(goSlot(n, A), n);
  const settings = goDestination(n, "settings");
  assert.equal(goSlot(settings, B), settings);
});

test("#671 末位记住的项目被取消勾选、文件夹没了：项目列表读回来之后忘掉；没读回来之前不动", () => {
  const n = goSlot(goSlot(goDestination(DEFAULT_NAV, "mcp"), B), B);
  const both = { ...n, slot: { skills: A, mcp: B } };
  assert.equal(resolveNav(both, null, null), both, "没读回来不动");
  assert.equal(resolveNav(both, [A, B], null), both, "都在：同一个对象");
  assert.deepEqual(resolveNav(both, [CB, A], null).slot, { skills: A, mcp: null });
});
