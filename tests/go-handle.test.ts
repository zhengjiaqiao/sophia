// issue #111：装完提示「去处理」直达同名那一行（画板 #105 第七稿第 2、3 节）。
// 有「没链上」时底部居中提示条两行（「已安装 pdf」/「Claude Code 没链上：那里已有同名的」在左，键与 × 在右侧跨两行居中），
// 紧凑键「去处理」排在「撤销」前；点了切到 SKILLS · 我的，按位置 key + skill 名找到那一行、拉开抽屉；
// 抽屉里同名几份是一段话 + 并排的 `只留X那份`（画板「skill 同名两份」1A，取代差异表）
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { render } from "./ui-render.ts";
import {
  mcpInstalledRow,
  skillHandleTarget,
  skillInstalledRow,
  skillInstalledToast,
  withTakenSkipped,
} from "../src/market/installView.ts";
import { DEFAULT_NAV, goFace, goLocation, goDestination, goRow } from "../src/shell/nav.ts";
import { rowForHandle, type SkillRow } from "../src/skillsView.ts";
import { adviceHolds, skillDiffTable, skillDupChoice } from "../src/skillDiffTable.ts";
import type { CellState, InstallOutcome } from "../src/types.ts";
import type { MarketService } from "../src/market/service.ts";

const noop = () => {};
const uiCss = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
function cssRule(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `ui.css 里没有 ${selector}`);
  return css.slice(at, css.indexOf("}", at));
}

const { InstalledToast } = await import("../src/market/InstalledToast.tsx");
const { NoticeLines } = await import("../src/ui/Toast.tsx");

const PROJECT = "project:/Users/you/Project/CardBox";
const taken = "已有同名的 skill";
const outcome = (unlinked: InstallOutcome["unlinked"], failed: Record<string, string> = {}) =>
  ({
    installed: ["pdf"],
    failed,
    links: { entries: [] },
    unlinked,
    records: [],
    undoId: "u1",
  }) satisfies InstallOutcome;

// ───────── 去处理去哪 ─────────

test("去处理的目标：装到的位置 + 没链上的那个 skill；没有「没链上」时没有目标", () => {
  const one = outcome([{ harnessId: "claude-code", name: "pdf", reason: taken }]);
  assert.deepEqual(skillHandleTarget(one, "global"), { domainKey: "global", skill: "pdf" });
  // 装到项目：位置 key 就是项目的域 key
  assert.deepEqual(skillHandleTarget(one, PROJECT), { domainKey: PROJECT, skill: "pdf" });
  // 几个 agent 没链上同一个 skill：同一行
  const two = outcome([
    { harnessId: "claude-code", name: "pdf", reason: taken },
    { harnessId: "cursor", name: "pdf", reason: taken },
  ]);
  assert.deepEqual(skillHandleTarget(two, "global"), { domainKey: "global", skill: "pdf" });
  // 都链上了：没有去处理
  assert.equal(skillHandleTarget(outcome([]), "global"), null);
  // 有没装上的、但没有「没链上」的：没有去处理
  assert.equal(skillHandleTarget(outcome([], { docx: "下载失败" }), "global"), null);
});

test("先在 Claude Code 放了 pdf 再装 pdf：那一行不能勾、没交给后端，装完照样说 Claude Code 没链上、给去处理", () => {
  const dirs = [
    { harnessId: "claude-code", dir: "/h/.claude/skills", chosen: false, taken: ["pdf"] },
    { harnessId: "cursor", dir: "/h/.cursor/skills", chosen: true, taken: [] },
  ];
  // 后端只拿到 cursor：它那里链上了，unlinked 是空的
  const reply = outcome([]);
  const merged = withTakenSkipped(reply, dirs, ["claude-code"]);
  assert.deepEqual(merged.unlinked, [{ harnessId: "claude-code", name: "pdf", reason: taken }]);
  const toast = skillInstalledToast(merged, [{ id: "claude-code", name: "Claude Code" }]);
  assert.equal(toast.kind, "partial");
  assert.equal(toast.reason, "加到 Claude Code 失败 · 已有同名的 skill");
  assert.deepEqual(skillHandleTarget(merged, "global"), { domainKey: "global", skill: "pdf" });
  // 后端已经报过的不重复；没被拿掉的 agent 不算
  const already = outcome([{ harnessId: "claude-code", name: "pdf", reason: taken }]);
  assert.equal(withTakenSkipped(already, dirs, ["claude-code"]).unlinked.length, 1);
  assert.deepEqual(withTakenSkipped(reply, dirs, []).unlinked, []);
});

test("去处理落到 SKILLS · 我的；当前位置看不见那一行时换到它的位置，看得见就不动", () => {
  const projects = [PROJECT];
  // 在 SKILLS 的发现一面装的
  const discover = goFace(DEFAULT_NAV, "discover");
  const fromAll = goRow(discover, PROJECT, projects);
  assert.equal(fromAll.destination, "skills");
  assert.equal(fromAll.face, "mine");
  assert.equal(fromAll.location.skills, "all", "全部里本来就有这个项目，不动");
  // 当前停在用户级、装到了项目：换到这个项目
  const onUser = goLocation(discover, "user");
  assert.equal(goRow(onUser, PROJECT, projects).location.skills, PROJECT);
  // 当前停在另一个项目、装到了用户级：换到用户级
  const onOther = goLocation(discover, "project:/w/other");
  assert.equal(goRow(onOther, "global", projects).location.skills, "user");
  // MCP 页的位置不跟着动
  const fromMcp = goDestination(goLocation(goDestination(DEFAULT_NAV, "mcp"), PROJECT), "mcp");
  const went = goRow(fromMcp, "global", projects);
  assert.equal(went.location.mcp, PROJECT);
  assert.equal(went.face, "mine");
});

test("#624 从 我的 推入的那一页装完落到哪一行：装到的位置 + 第一个装上的；MCP 是第一条写成的；一个都没有时不跳", () => {
  assert.deepEqual(skillInstalledRow(outcome([]), PROJECT), { domainKey: PROJECT, name: "pdf" });
  assert.equal(skillInstalledRow({ ...outcome([]), installed: [] }, "global"), null);
  const entry = (name: string, outcome: "created" | "skipped" | "failed") => ({
    name,
    targetId: "global::cursor",
    outcome,
    message: "",
    backupPath: null,
  });
  assert.deepEqual(
    mcpInstalledRow(
      {
        entries: [entry("a", "failed"), entry("brave", "created"), entry("c", "created")],
        undoId: null,
      },
      "global",
    ),
    { domainKey: "global", name: "brave" },
  );
  assert.equal(mcpInstalledRow({ entries: [entry("a", "skipped")], undoId: null }, "global"), null);
});

test("#624 goRow 也能落到 MCP · 我的：位置看不见那一行时换过去，SKILLS 的位置不动", () => {
  const projects = [PROJECT];
  const skillsOn = goLocation(goFace(DEFAULT_NAV, "discover"), "user");
  const mcpOnOther = goLocation(goDestination(skillsOn, "mcp"), "project:/w/other");
  const went = goRow(mcpOnOther, PROJECT, projects, "mcp");
  assert.equal(went.destination, "mcp");
  assert.equal(went.face, "mine");
  assert.equal(went.location.mcp, PROJECT);
  assert.equal(went.location.skills, "user");
  // 全部里本来就看得见：不动
  const all = goLocation(goDestination(DEFAULT_NAV, "mcp"), "all");
  assert.equal(goRow(all, PROJECT, projects, "mcp").location.mcp, "all");
});

const cell = (targetId: string, state: CellState) => ({
  sourceId: "",
  skill: "pdf",
  targetId,
  path: "",
  state,
  pointsTo: null,
});
const row = (domainKey: string, sourceId: string, skill: string, states: CellState[]): SkillRow =>
  ({
    domainKey,
    sourceId,
    skill,
    cells: states.map((s, i) => cell(`t${i}`, s)),
  }) as unknown as SkillRow;

test("按位置 key + skill 名找那一行：同名几份里先找没链上的那一份（装进来的），找不到时取第一份", () => {
  const agents = row("global", "/h/.agents/skills", "pdf", ["duplicate", "linked"]);
  const claude = row("global", "/h/.claude/skills", "pdf", ["own", "missing"]);
  const inProject = row(PROJECT, "/p/.agents/skills", "pdf", ["duplicate"]);
  const docx = row("global", "/h/.agents/skills", "docx", ["linked"]);
  const rows = [claude, docx, agents, inProject];
  assert.equal(rowForHandle(rows, { domainKey: "global", skill: "pdf" }), agents);
  assert.equal(rowForHandle(rows, { domainKey: PROJECT, skill: "pdf" }), inProject);
  assert.equal(rowForHandle([claude], { domainKey: "global", skill: "pdf" }), claude);
  assert.equal(rowForHandle(rows, { domainKey: "global", skill: "xlsx" }), null);
  // 正在「只留这份」、先藏起来的那一份不算
  assert.equal(
    rowForHandle(
      rows,
      { domainKey: "global", skill: "pdf" },
      new Set(["global|/h/.agents/skills|pdf"]),
    ),
    claude,
  );
});

// ───────── 抽屉里的那段话与键 ─────────

test("同名几份：与表格同序，位置名、路径照原样；两份时每份的对家是另一份", () => {
  const table = skillDiffTable([
    { id: "a", place: "~/.agents", path: "/Users/you/.agents/skills/pdf" },
    { id: "b", place: "Claude Code", path: "/Users/you/.claude/skills/pdf" },
  ]);
  assert.deepEqual(
    table.rows.map((r) => [r.id, r.place, r.path, r.keepBlocked]),
    [
      ["a", "~/.agents", "/Users/you/.agents/skills/pdf", null],
      ["b", "Claude Code", "/Users/you/.claude/skills/pdf", null],
    ],
  );
  assert.equal(table.keep, true);
  // 「只留这份」的对家：两份时就是另一份
  assert.equal(table.rows[0].otherId, "b");
  assert.equal(table.rows[1].otherId, "a");
});

test("同名几份：另一份在应用包里时这一份的键禁用并说原因；三份以上没有对家", () => {
  const app = skillDiffTable([
    { id: "a", place: "~/.agents", path: "/Users/you/.agents/skills/ego" },
    { id: "b", place: "ego lite", path: "/Applications/ego lite.app/Contents/skills/ego" },
  ]);
  assert.match(app.rows[0].keepBlocked ?? "", /ego lite\.app/, "留 a 就要删 b，b 在应用包里");
  assert.equal(app.rows[1].keepBlocked, null, "留 b 删的是 a，照常能按");
  const three = skillDiffTable([
    { id: "a", place: "~/.agents", path: "/a/pdf" },
    { id: "b", place: "Claude Code", path: "/b/pdf" },
    { id: "c", place: "WeiboAP", path: "/c/pdf" },
  ]);
  assert.equal(three.rows.length, 3);
  assert.equal(three.keep, false);
  assert.equal(three.rows[0].otherId, null);
});

test("抽屉那段话：几处各有一份、哪里不一样、只能用上一份、推荐留哪份与为什么；推荐那颗在前、是墨键", () => {
  const now = new Date(2026, 8, 30, 12);
  const sep20 = new Date(2026, 8, 20, 9).getTime();
  const aug30 = new Date(2026, 7, 30, 9).getTime();
  const two = skillDiffTable([
    { id: "a", place: "通用仓库", path: "/u/.agents/skills/xlsx" },
    { id: "b", place: "Claude Code", path: "/u/.claude/skills/xlsx" },
  ]);
  const differ = skillDupChoice(
    "xlsx",
    two,
    [
      { entries: 14, modified: sep20, content: "x" },
      { entries: 12, modified: aug30, content: "y" },
    ],
    { keep: "a", why: "它改得最近" },
    now,
  );
  assert.equal(
    differ.para,
    "通用仓库和 Claude Code 各有一份 xlsx，内容不一样：通用仓库那份改于 9月20日、14 个文件；" +
      "Claude Code 那份改于 8月30日、12 个文件。同一个生效范围里只能用上一份，推荐留通用仓库那份：它改得最近。",
  );
  assert.deepEqual(
    differ.keys.map((k) => [k.id, k.label, k.recommended]),
    [
      ["a", "只留通用仓库那份", true],
      ["b", "只留 Claude Code 那份", false],
    ],
  );
  // 推荐的是第二份：它的键排到前面
  const same = skillDupChoice(
    "xlsx",
    two,
    [
      { entries: 14, modified: sep20, content: "x" },
      { entries: 14, modified: aug30, content: "x" },
    ],
    { keep: "b", why: "它较新（9月20日）" },
    now,
  );
  assert.equal(
    same.para,
    "通用仓库和 Claude Code 各有一份 xlsx，一模一样。同一个生效范围里只能用上一份，推荐留 Claude Code 那份：它较新（9月20日）。",
  );
  assert.deepEqual(
    same.keys.map((k) => [k.id, k.recommended]),
    [
      ["b", true],
      ["a", false],
    ],
  );
  // 读数还没取到：不说一模一样还是不一样；没有推荐就没有墨键
  const pending = skillDupChoice("xlsx", two, [undefined, undefined], undefined, now);
  assert.equal(
    pending.para,
    "通用仓库和 Claude Code 各有一份 xlsx。同一个生效范围里只能用上一份。",
  );
  assert.ok(pending.keys.every((k) => !k.recommended));
  // 三份：照说推荐，没有键（「只留这份」一次只挪走一份）
  const three = skillDiffTable([
    { id: "a", place: "通用仓库", path: "/a/xlsx" },
    { id: "b", place: "Claude Code", path: "/b/xlsx" },
    { id: "c", place: "WeiboAP", path: "/c/xlsx" },
  ]);
  const many = skillDupChoice("xlsx", three, [undefined, undefined, undefined], {
    keep: "a",
    why: "它改得最近",
  });
  assert.match(many.para, /^通用仓库、Claude Code 和 WeiboAP 各有一份 xlsx。.*推荐留通用仓库那份/);
  assert.deepEqual(many.keys, []);
});

test("推荐的那份按不了（要挪走的在应用包里）时不推荐：没有墨键，那颗键灰着，段落补一句原因", () => {
  const app = skillDiffTable([
    { id: "a", place: "通用仓库", path: "/u/.agents/skills/ego" },
    { id: "b", place: "ego lite", path: "/Applications/ego lite.app/Contents/skills/ego" },
  ]);
  assert.equal(adviceHolds(app, "a"), false, "留 a 要删应用包里的 b");
  assert.equal(adviceHolds(app, "b"), true);
  const choice = skillDupChoice("ego", app, [undefined, undefined], {
    keep: "a",
    why: "多数 agent 直接读这里",
  });
  assert.equal(
    choice.para,
    "通用仓库和 ego lite 各有一份 ego。同一个生效范围里只能用上一份。" +
      "ego lite 那份在 ego lite.app 里面，是应用自己带的，Sophia 不改别的应用。",
  );
  assert.deepEqual(
    choice.keys.map((k) => [k.label, k.recommended, k.disabledReason !== undefined]),
    [
      ["只留通用仓库那份", false, true],
      ["只留 ego lite 那份", false, false],
    ],
  );
});

test("抽屉那一段走共用的 KeepChoice（同 MCP 两处都有）；差异表与「N 份不一样」小标去掉", () => {
  const dv = readFileSync(new URL("../src/DomainView.tsx", import.meta.url), "utf8");
  assert.match(dv, /<KeepChoice/);
  assert.match(dv, /skillDupChoice\(/);
  assert.doesNotMatch(dv, /<DiffTable|skills\.dup\.differ|mx-copies/);
  // 推荐按不了时行上的 `推荐保留` 也不挂
  assert.match(dv, /adviceHolds\(table, rawAdvice\.keep\)/);
  const mcp = readFileSync(new URL("../src/McpDiffPanel.tsx", import.meta.url), "utf8");
  assert.match(mcp, /<KeepChoice/);
});

// ───────── 装完那一窗 ─────────

const service = {
  undoSkill: async () => ({ entries: [] }),
  undoMcp: async () => ({ outcome: "undone" }),
} as unknown as MarketService;
const partial = {
  tier: "notice" as const,
  kind: "partial" as const,
  sentence: "market.toast.installPartial" as const,
  names: ["pdf"],
  agents: [],
  reason: "加到 Claude Code 失败 · 已有同名的 skill",
};

test("有「没链上」时提示条里有「去处理」，排在「撤销」前；没有时没有", () => {
  const html = render(InstalledToast, {
    notice: {
      kind: "skill",
      toast: partial,
      undoId: "u1",
      handle: { domainKey: "global", skill: "pdf" },
    },
    onDismiss: noop,
    onHandle: noop,
    service,
  });
  const go = html.indexOf(">去处理<");
  const undo = html.indexOf(">撤销<");
  assert.ok(go > 0, "有去处理");
  assert.ok(undo > go, "去处理在撤销前");
  assert.match(html, /class="ss-btn ss-btn--compact">去处理</);
  const plain = render(InstalledToast, {
    notice: { kind: "skill", toast: { ...partial, reason: undefined }, undoId: "u1", handle: null },
    onDismiss: noop,
    onHandle: noop,
    service,
  });
  assert.doesNotMatch(plain, /去处理/);
  assert.match(plain, />撤销</);
});

test("底部居中两行：字在左（第一行「已安装 pdf」、第二行「Claude Code 没链上：…」），键与 × 在右侧一格", () => {
  const html = render(NoticeLines, {
    wrapped: true,
    main: createElement("span", { className: "probe-main" }, "已安装 pdf"),
    reason: "加到 Claude Code 失败 · 已有同名的 skill",
    go: { label: "去处理", onClick: noop },
    action: { label: "撤销", onClick: noop },
    onClose: noop,
  });
  assert.match(
    html,
    /^<div class="ss-toast__body is-two"><div class="ss-toast__text"><div class="ss-toast__main"><span class="probe-main">已安装 pdf<\/span><\/div><div class="ss-toast__sub">加到 Claude Code 失败 · 已有同名的 skill<\/div><\/div><span class="ss-toast__actions">/,
  );
  assert.ok(html.indexOf(">去处理<") < html.indexOf(">撤销<"));
  assert.ok(html.indexOf(">撤销<") < html.indexOf('aria-label="关闭"'));
  // 一行时（放得下）：原因照旧接在 ` · ` 后，键与 × 在主行右端
  const flat = render(NoticeLines, {
    wrapped: false,
    main: createElement("span", null, "已安装 pdf"),
    reason: "原因",
    action: { label: "撤销", onClick: noop },
  });
  assert.match(flat, /^<div class="ss-toast__body"><div class="ss-toast__main">/);
  assert.match(flat, /class="ss-toast__reason">原因</);
  // 两行：字一格、键一格，键跨两行上下居中；第二行 12 ink-mute
  const two = cssRule(uiCss, ".ss-toast__body.is-two");
  assert.match(two, /display: grid;/);
  assert.match(two, /grid-template-columns: minmax\(0, 1fr\) auto;/);
  assert.match(two, /align-items: center;/);
  const sub = cssRule(uiCss, ".ss-toast__sub");
  assert.match(sub, /font-size: var\(--size-label\);/);
  assert.match(sub, /color: var\(--ink-mute\);/);
  // 一行时主行不折（折了量不出放不下），放不下由组件改两行
  assert.match(
    uiCss,
    /\.ss-toast--notice:not\(\.is-wrapped\) \.ss-toast__main \{\s*flex-wrap: nowrap;/,
  );
});

test("文案三种语言同一套键：去处理、同名那段话", async () => {
  for (const lang of ["zh-Hans", "zh-Hant", "en"]) {
    const market = JSON.parse(
      readFileSync(new URL(`../locales/${lang}/market.json`, import.meta.url), "utf8"),
    );
    const skills = JSON.parse(
      readFileSync(new URL(`../locales/${lang}/skills.json`, import.meta.url), "utf8"),
    );
    assert.ok(market["market.action.handle"], `${lang} market.action.handle`);
    assert.ok(skills["skills.dup.para.differ"], `${lang} skills.dup.para.differ`);
  }
});
