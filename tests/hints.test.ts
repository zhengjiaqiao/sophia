/// 新手提示的规则与提示条（DESIGN-components「灰面板 NoticePanel › 一次性说明的用法」；src/hints.ts、src/ui/NoticePanel.tsx）
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import * as React from "react";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { render } from "./ui-render.ts";

const {
  HINTS,
  HINT_ORDER,
  createHintStore,
  firstScanHint,
  pickHint,
  seenFromStored,
  shouldYield,
  wantsHint,
} = await import("../src/hints.ts");
const { NoticePanel, NoticeQueueLive, NoticeQueueMore, noticeQueueOrder, useNoticeQueue } =
  await import("../src/ui/NoticePanel.tsx");

/// 假的 core：记下每次调用；list / mark 的结果可控
function fakePersist(initial: string[] = []) {
  const calls: string[] = [];
  let stored = [...initial];
  let failList = false;
  let failMark = false;
  const persist = {
    async list() {
      calls.push("list");
      if (failList) throw new Error("读不到");
      return [...stored];
    },
    async mark(id: string) {
      calls.push(`mark:${id}`);
      if (failMark) throw new Error("写不进");
      if (!stored.includes(id)) stored.push(id);
    },
  };
  return {
    persist,
    calls,
    stored: () => stored,
    failList: (v: boolean) => (failList = v),
    failMark: (v: boolean) => (failMark = v),
  };
}

/// 让挂起的 promise 回调都跑完
const flush = () => new Promise((r) => setTimeout(r, 0));

async function loadedStore(initial: string[] = []) {
  const f = fakePersist(initial);
  const store = createHintStore(f.persist);
  await store.load();
  return { store, ...f };
}

// ---- 登记表 ----

const EXAMPLE = { agents: ["Claude Code", "Codex", "OpenCode"], skills: 31 };

// 设计规范只在开发仓库里；公开仓库只有代码，没有它就跳过这一条
const DESIGN_URL = new URL("../docs/DESIGN.md", import.meta.url);

test(
  "登记表三条，句子（用 DESIGN 表头的例子数据）与 DESIGN 表逐字一致",
  { skip: !existsSync(DESIGN_URL) && "没有 docs/DESIGN.md（公开仓库）" },
  () => {
    const design = readFileSync(DESIGN_URL, "utf8");
    assert.deepEqual(Object.keys(HINTS).sort(), [...HINT_ORDER].sort());
    assert.equal(HINT_ORDER.length, 3);
    for (const id of HINT_ORDER) {
      const row = design.split("\n").find((l) => l.startsWith(`| \`${id}\` |`));
      assert.ok(row, `DESIGN 表里没有 ${id}`);
      const cells = row.split("|").map((c) => c.trim());
      // | id | 位置 | 何时出 | 说明句 | 做了就算学会 |
      assert.equal(cells[4], `\`${HINTS[id](EXAMPLE)}\``, id);
    }
  },
);

test("句子一行、只说结果：扫描只说在哪些 agent 中找到几个；不讲「读了目录」的机制、不写「没有改动任何文件」、不写小标", () => {
  const scan = HINTS["first-scan-skills"](EXAMPLE);
  assert.equal(scan, "在 Claude Code、Codex、OpenCode 中找到 31 个 skill");
  assert.doesNotMatch(scan, /一行一个|一列一个|第一次用|链接|原件|读了|目录|改动/);
  assert.equal(HINTS["first-scan-skills"]({ agents: [], skills: 3 }), "在本机找到 3 个 skill");
  // 模型页：几家通用，只说结果；配置文件路径挪到开关的提示框（models-view 测试）
  // 提示条始终一行（#418）：主句只说结果，「改一处设置、关掉恢复、Sophia 要开着」进悬停（hints.firstModelsTip）
  assert.equal(HINTS["first-models"](EXAMPLE), "打开一个 agent 的开关，它就能用第三方模型");
  // 不讲机制（不点名配置文件）；「Sophia 要保持开着」是用户要做的事、不是机制，2026-10-08 产品负责人换掉了「要重启才生效的，行上会提示」
  // （重启键本来就会出现在行上）
  assert.doesNotMatch(HINTS["first-models"](EXAMPLE), /config\.toml|重启/);
});

test("首次扫描那条只说找到几个；查找过的文件夹放悬停（#274）", () => {
  const folders = ["~/.claude/skills", "~/.codex/skills"];
  const found = firstScanHint({ agents: ["Claude Code", "Codex"], skills: 12, folders });
  assert.equal(found.message, "在 Claude Code、Codex 中找到 12 个 skill");
  assert.deepEqual(found.tip, { title: "已查找的文件夹", folders });
  assert.deepEqual(firstScanHint({ agents: ["Codex"], skills: 3 }).tip.folders, []);
});

test("一个 skill 都没有时不出提示条（#612）：空表说位置并常驻「前往发现」，有没有 agent 目录都一样", async () => {
  // 没有空库那条了：登记表里没有，页面也不争它
  assert.ok(!(HINT_ORDER as readonly string[]).includes("first-scan-empty"));
  const tab = readFileSync(new URL("../src/SkillsTab.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(tab, /first-scan-empty|emptyHint|emptyQueue/);
  // 首次扫描那条只在表里有 skill 时争
  assert.match(tab, /useHint\("first-scan-skills", \{\s*eligible: onPage && hasSkills,/);
  // 空表：一句说位置（与没有 agent 目录时同一句），带 `前往发现`，只差插图；没有 × 可关
  const { TableEmpty } = await import("../src/DomainView.tsx");
  const { t } = await import("../src/i18n.ts");
  const html = render(TableEmpty, {
    text: t("skills.empty.place", { place: t("skills.place.machine") }),
    art: "emptyFolder",
    action: { label: t("skills.empty.goDiscover"), onClick: () => {} },
  });
  assert.match(html, /class="ss-empty__description">本机还没有 skill</);
  assert.match(
    html,
    /class="ss-empty__actions">[^]*?<button type="button" class="ss-btn">前往发现</,
  );
  assert.doesNotMatch(html, /不再提示|ss-noticepanel/);
  const dv = readFileSync(new URL("../src/DomainView.tsx", import.meta.url), "utf8");
  assert.match(dv, /text=\{props\.emptyText\}/);
  assert.match(dv, /art=\{noAgentDirs \? "noDirs" : "emptyFolder"\}/);
  // 空表不画表头（#612 追加），查了哪些文件夹放句子的悬停：有目录时 `已查找的文件夹`，一个都没有时 `会自动创建`
  assert.match(dv, /bareEmpty=\{query === "" && noSkills\}/);
  // 「一个都没有」按筛选前的行算（Spec 评审）：来源、`只看这些` 把行筛空时 skill 是有的，照旧画表头、说「还没有 skill」，
  // 不说「本机还没有」、不带 `前往发现`
  assert.match(
    dv,
    /const noSkills = view\.rows\.every\(\(row\) => props\.hiddenRows\.has\(skillRowKey\(row\)\)\);/,
  );
  assert.match(
    dv,
    /\) : !noSkills \? \(\s*<TableEmpty text=\{t\("skills\.empty\.none"\)\} art="emptyFolder" \/>/,
  );
  assert.match(
    dv,
    /title: t\("hints\.firstScan\.searched"\), folders: foldersOf\(targets\.filter\(\(x\) => x\.exists\)\)/,
  );
  assert.match(dv, /title: t\("skills\.empty\.autoCreateTip"\), folders: foldersOf\(targets\)/);
});

test("MCP 页同类排查（#612）：一个 MCP 都没有（不带筛选）时同样不画表头，图的上距从页面头下量", () => {
  const mcp = readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8");
  assert.match(mcp, /<Matrix[^]*?bareEmpty=\{query === ""\}/);
  assert.match(mcp, /label: t\("mcp\.empty\.goDiscover"\)[^]*?art="emptyFolder"\s+bare\s+\/>/);
});

test("「前往发现」切到「发现」页签：壳把 SKILLS 这一页换到发现一面；两种空态都接这一个", async () => {
  const { DEFAULT_NAV, faceOf, goFace } = await import("../src/shell/nav.ts");
  assert.equal(faceOf(goFace(DEFAULT_NAV, "discover")), "discover");
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /onDiscover=\{\(\) => navigate\(\(n\) => goFace\(n, "discover"\)\)\}/);
  const tab = readFileSync(new URL("../src/SkillsTab.tsx", import.meta.url), "utf8");
  assert.match(tab, /<DomainView[^]*?onDiscover=\{onDiscover\}/);
  const dv = readFileSync(new URL("../src/DomainView.tsx", import.meta.url), "utf8");
  assert.match(dv, /label: t\("skills\.empty\.goDiscover"\), onClick: props\.onDiscover/);
});

test("没有扫描页时的空态（LocationFrame）同样只说结果并给「前往发现」：空态现成的默认键", async () => {
  // LocationFrame 把 `empty.action` 交给 Empty 的第二个动作（它的导入不带扩展名，node 里挂不上，这里画 Empty 本身）
  const frame = readFileSync(new URL("../src/LocationFrame.tsx", import.meta.url), "utf8");
  assert.match(frame, /secondary=\{empty\.action\}/);
  const { Empty } = await import("../src/ui/Empty.tsx");
  const { t } = await import("../src/i18n.ts");
  const html = render(Empty, {
    description: t("skills.empty.place", { place: "用户级" }),
    art: "noDirs",
    secondary: { label: t("skills.empty.goDiscover"), onClick: () => {} },
  });
  assert.match(html, /class="ss-empty__description">用户级还没有 skill</);
  assert.match(
    html,
    /class="ss-empty__actions">[^]*?<button type="button" class="ss-btn">前往发现</,
  );
  assert.doesNotMatch(html, /自动创建|agent 的 skill 目录/);
  // 页面里接上：没有扫描页的分支把 `前往发现` 交给空态
  const tab = readFileSync(new URL("../src/SkillsTab.tsx", import.meta.url), "utf8");
  assert.match(
    tab,
    /art: "noDirs",\s*action: onDiscover\s*\?\s*\{ label: t\("skills\.empty\.goDiscover"\), onClick: onDiscover \}/,
  );
});

test("登记表顺序：首次扫描在前，模型页、MCP 页的 OpenCode 说明在后", () => {
  assert.deepEqual(HINT_ORDER, ["first-scan-skills", "first-models", "mcp-opencode"]);
});

// ---- 纯规则 ----

test("看过表里的老 id first-scan-empty 照旧认：当 first-scan-skills 也看过，老 id 原样留着（#612）", () => {
  assert.deepEqual([...seenFromStored(["first-scan-empty"])].sort(), [
    "first-scan-empty",
    "first-scan-skills",
  ]);
  assert.deepEqual([...seenFromStored(["first-models", ""])], ["first-models"]);
});

test("看过表没读到时一条都不出", () => {
  assert.equal(pickHint(["first-models"], null), null);
});

test("一次只出一条：几条同时有资格按登记表顺序取第一条", () => {
  const none = new Set<string>();
  assert.equal(pickHint(["mcp-opencode", "first-models"], none), "first-models");
  assert.equal(pickHint(["first-models", "first-scan-skills"], none), "first-scan-skills");
  assert.equal(pickHint([], none), null);
});

test("看过的跳过，轮到下一条", () => {
  const seen = new Set<string>(["first-scan-skills"]);
  assert.equal(pickHint(["first-scan-skills", "first-models"], seen), "first-models");
  assert.equal(pickHint(["first-scan-skills"], seen), null);
});

test("让位：本该出却有灰面板 / 确认时让位；没资格、没读到、已看过都谈不上让位", () => {
  const base = { eligible: true, blocked: true, loaded: true, seen: false };
  assert.equal(shouldYield(base), true);
  assert.equal(shouldYield({ ...base, blocked: false }), false);
  assert.equal(shouldYield({ ...base, eligible: false }), false);
  assert.equal(shouldYield({ ...base, loaded: false }), false);
  assert.equal(shouldYield({ ...base, seen: true }), false);
});

test("争不争：有资格、没被挡、这次没让过位、没看过才争", () => {
  const base = { eligible: true, blocked: false, yielded: false, seen: false };
  assert.equal(wantsHint(base), true);
  assert.equal(wantsHint({ ...base, eligible: false }), false);
  assert.equal(wantsHint({ ...base, blocked: true }), false);
  // 让过位的：挡它的东西没了也不再出，等下次到访
  assert.equal(wantsHint({ ...base, yielded: true }), false);
  assert.equal(wantsHint({ ...base, seen: true }), false);
});

// ---- store ----

test("读到看过表之前不出；读到后有资格的那条出", async () => {
  const f = fakePersist();
  const store = createHintStore(f.persist);
  store.claim("first-models");
  assert.equal(store.getSnapshot().visible, null);
  assert.equal(store.getSnapshot().loaded, false);
  await store.load();
  assert.equal(store.getSnapshot().visible, "first-models");
});

test("看过表只读一次", async () => {
  const f = fakePersist();
  const store = createHintStore(f.persist);
  await Promise.all([store.load(), store.load()]);
  await store.load();
  assert.deepEqual(f.calls, ["list"]);
});

test("读失败：安静不出，下次再读", async () => {
  const f = fakePersist();
  f.failList(true);
  const store = createHintStore(f.persist);
  store.claim("first-models");
  const orig = console.error;
  console.error = () => {};
  try {
    await store.load();
  } finally {
    console.error = orig;
  }
  assert.equal(store.getSnapshot().loaded, false);
  assert.equal(store.getSnapshot().visible, null);
  f.failList(false);
  await store.load();
  assert.equal(store.getSnapshot().visible, "first-models");
  assert.deepEqual(f.calls, ["list", "list"]);
});

test("core 里已看过的不出；空串忽略", async () => {
  const { store } = await loadedStore(["first-models", ""]);
  store.claim("first-models");
  assert.equal(store.getSnapshot().visible, null);
  assert.deepEqual([...store.getSnapshot().seen], ["first-models"]);
});

test("整个应用同一时刻最多一条：撤回排在前面的，后面的接上", async () => {
  const { store } = await loadedStore();
  const releaseScan = store.claim("first-scan-skills");
  store.claim("first-models");
  assert.equal(store.getSnapshot().visible, "first-scan-skills");
  releaseScan();
  assert.equal(store.getSnapshot().visible, "first-models");
});

test("× 关掉首次扫描那条：记看过、写进 core，收起", async () => {
  const { store, calls, stored } = await loadedStore();
  store.claim("first-scan-skills");
  store.dismiss("first-scan-skills");
  assert.equal(store.getSnapshot().visible, null);
  await flush();
  assert.deepEqual(stored(), ["first-scan-skills"]);
  assert.deepEqual(calls.slice(1), ["mark:first-scan-skills"]);
});

test("core 里存着老 id first-scan-empty：首次扫描那条不出，也不往 core 补写（#612）", async () => {
  const { store, calls } = await loadedStore(["first-scan-empty"]);
  store.claim("first-scan-skills");
  assert.equal(store.getSnapshot().visible, null);
  store.learn("first-scan-skills");
  await flush();
  assert.deepEqual(calls, ["list"]);
});

test("关掉 Codex 那条只记它自己", async () => {
  const { store, stored } = await loadedStore();
  store.claim("first-models");
  store.dismiss("first-models");
  assert.equal(store.getSnapshot().visible, null);
  await flush();
  assert.deepEqual(stored(), ["first-models"]);
});

test("学会可以反复调：已看过就不再写 core", async () => {
  const { store, calls } = await loadedStore();
  store.learn("first-scan-skills");
  store.learn("first-scan-skills");
  store.learn("first-scan-skills");
  await flush();
  assert.deepEqual(calls, ["list", "mark:first-scan-skills"]);
});

test("乐观更新：写 core 还没回来就已收起；写失败也不回滚", async () => {
  const { store, failMark } = await loadedStore();
  failMark(true);
  const orig = console.error;
  const logged: unknown[] = [];
  console.error = (...a: unknown[]) => logged.push(a);
  try {
    store.claim("first-models");
    store.dismiss("first-models");
    assert.equal(store.getSnapshot().visible, null);
    await flush();
  } finally {
    console.error = orig;
  }
  assert.equal(store.getSnapshot().visible, null);
  assert.ok(store.getSnapshot().seen.has("first-models"));
  assert.equal(logged.length, 1);
});

test("还没读到就关掉：读到后与 core 里的合并，不会又冒出来", async () => {
  const f = fakePersist(["first-models"]);
  const store = createHintStore(f.persist);
  store.claim("first-scan-skills");
  store.dismiss("first-scan-skills");
  await store.load();
  assert.deepEqual([...store.getSnapshot().seen].sort(), ["first-models", "first-scan-skills"]);
  assert.equal(store.getSnapshot().visible, null);
});

test("订阅者在出现 / 收起时收到通知", async () => {
  const { store } = await loadedStore();
  let n = 0;
  const off = store.subscribe(() => n++);
  const release = store.claim("first-models");
  release();
  release(); // 重复撤回不再通知
  off();
  store.claim("first-models");
  assert.equal(n, 2);
});

// ---- 提示条 ----

// 2026-10-04：新手提示条并进灰面板——没有 `!`、能关、能进出的那种用法（`mark={false}` + `onClose` + `open`）
const strip = (open: boolean, over: Record<string, unknown> = {}) =>
  render(NoticePanel, {
    scope: "section",
    mark: false,
    open,
    onClose: () => {},
    message: HINTS["first-scan-skills"](EXAMPLE),
    ...over,
  });

test("提示条：只有说明句 + × 图标键（知道了，不再提示），没有小标、没有 !", () => {
  const html = strip(true);
  assert.match(html, /class="ss-noticepanel-slide"/);
  assert.match(
    html,
    /class="ss-noticepanel ss-noticepanel--section" role="note" aria-label="提示"/,
  );
  assert.doesNotMatch(html, /第一次用/);
  assert.match(
    html,
    /class="ss-noticepanel__message">在 Claude Code、Codex、OpenCode 中找到 31 个 skill/,
  );
  assert.match(
    html,
    /class="ss-iconbtn"[^>]*aria-label="知道了，不再提示"[^]*role="tooltip"[^>]*>知道了，不再提示</,
  );
  // 只有 ×，没有动作键、没有 ! 记号（意思靠两端分：没有 ! ＝一次性说明）
  assert.doesNotMatch(html, /ss-btn\b|ss-noticepanel__mark/);
});

test("提示条：挂上时是收起态，展开由下一帧加 is-open（过渡才有起点）", () => {
  assert.doesNotMatch(strip(true), /is-open/);
});

test("提示条：open=false 挂上时什么都不画", () => {
  assert.equal(strip(false), "");
});

const uiCss = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
const block = (sel: string) => {
  const m = uiCss.match(new RegExp(`\\n${sel.replace(/\./g, "\\.")} \\{([^}]*)\\}`));
  assert.ok(m, `缺 ${sel}`);
  return m[1];
};

test("提示条样式：就是灰面板——surface 底、face 12 圆角、无边无投影、最矮 40 内边距 8 12、13 号 ink；上下 16、260ms ease-mech、减少动效即时", () => {
  const panel = block(".ss-noticepanel");
  assert.match(panel, /background: var\(--surface\)/);
  assert.match(panel, /border-radius: var\(--radius-face\)/);
  assert.match(panel, /min-height: 40px/);
  assert.match(panel, /padding: var\(--space-xs\) var\(--space-sm\)/);
  assert.match(panel, /font-size: var\(--size-caption\)/);
  assert.match(panel, /color: var\(--ink\);/);
  assert.doesNotMatch(panel, /box-shadow|border:/);
  assert.match(block(".ss-noticepanel-slide.is-open"), /margin-block: var\(--space-md\)/);
  // 260ms 只在 tokens.css 写一次（--dur-drawer），组件的 CSS 与 JS 都从那里取
  const slide = block(".ss-noticepanel-slide");
  assert.match(slide, /grid-template-rows var\(--dur-drawer\) var\(--ease-mech\)/);
  assert.match(slide, /opacity var\(--dur-drawer\) var\(--ease-mech\)/);
  assert.doesNotMatch(slide, /\b260ms\b/);
  const reduced = uiCss.slice(uiCss.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.ss-noticepanel-slide \{\s*transition: none;/);
  // 新手提示条的另一套样式已删
  assert.equal(existsSync(new URL("../src/ui/HintStrip.css", import.meta.url)), false);
  assert.equal(existsSync(new URL("../src/ui/HintStrip.tsx", import.meta.url)), false);
  assert.doesNotMatch(uiCss, /\.ss-hint\b/);
});

// ---- 每页顶部的提示排一个队（#418 定稿，取代 2026-09-30 的叠放）：一次只露一条，按重要和紧急程度排，
// 「还有 N 条 ˅」浮起一层列出全部（#579，取代 #535 的拉绳）；刚打开 `只看这些` 的那条提到最前 ----

type Tier = "fix" | "conflict" | "news" | "intro";
const q = (key: string, want: boolean, tier: Tier, say?: string) => ({ key, want, tier, say });

test("排队：出错类（带 !、没有 ×）最前，冲突类（带 !、能关）其次，再是有新东西，一次性说明最后；同一档按登记顺序；不想出的不排", () => {
  assert.deepEqual(
    noticeQueueOrder(
      [
        q("update", true, "news"),
        q("dup", true, "conflict"),
        q("first-scan", true, "intro"),
        q("orphans", true, "fix"),
        q("agents", false, "news"),
      ],
      null,
    ),
    ["orphans", "dup", "update", "first-scan"],
  );
  assert.deepEqual(noticeQueueOrder([q("update", false, "news")], null), []);
});

test("排队：提到最前的那条（#579）排第一，其余照分量；它不再想出就不算", () => {
  const items = [
    q("orphans", true, "fix"),
    q("update", true, "news"),
    q("first-scan", true, "intro"),
  ];
  assert.deepEqual(noticeQueueOrder(items, "update"), ["update", "orphans", "first-scan"]);
  assert.deepEqual(noticeQueueOrder(items, "first-scan"), ["first-scan", "orphans", "update"]);
  assert.deepEqual(
    noticeQueueOrder([q("orphans", true, "fix"), q("update", false, "news")], "update"),
    ["orphans"],
  );
});

test("排队：压着别的提示时，条下露出一两道没有内容的薄边（不露底下那条的字）；「还有 N 条 ˅」不在条里，归队位（#579）；没压着时都没有", () => {
  const one = strip(true, { stacked: 1 });
  assert.equal(one.match(/class="ss-noticepanel-slide__peek"/g)?.length, 1);
  const many = strip(true, { stacked: 3 });
  assert.equal(many.match(/class="ss-noticepanel-slide__peek"/g)?.length, 2, "至多画两道");
  assert.doesNotMatch(many, /还有|ss-noticequeue__more/, "提示条里没有「还有 N 条」");
  assert.doesNotMatch(strip(true), /ss-noticepanel-slide__peek/);
  assert.match(block(".ss-noticepanel-slide__peek"), /height: 4px;/);
  // 深色里薄边加深一档
  assert.match(
    uiCss,
    /@media \(prefers-color-scheme: dark\) \{\s*\.ss-noticepanel-slide__peek \{\s*background: var\(--ctl-border\);/,
  );
});

/// 「还有 N 条 ˅」的读数（只给它要的几样）
const moreQueue = (top: string | null, below: number, layer = false) => ({
  top,
  below,
  order: top === null ? [] : [top, ...Array.from({ length: below }, (_, i) => `n${i}`)],
  layer,
  setLayer: () => {},
  pin: () => {},
});

test("「还有 N 条 ˅」（#579）：句末补充式的一颗键，字 + 线形箭头；读屏名「还有 N 条」、说明会浮起一层；压着的不到一条、最上面那条不在这里时不画", () => {
  const html = renderToStaticMarkup(
    createElement(NoticeQueueMore, {
      queue: moreQueue("orphans", 2),
      keys: ["orphans", "update"],
      render: () => null,
    }),
  );
  assert.match(
    html,
    /^<div class="ss-noticequeue__more"><button type="button" class="ss-noticequeue__key" aria-haspopup="dialog" aria-expanded="false">还有 2 条<svg class="ss-chevron ss-noticequeue__chevron"/,
  );
  assert.doesNotMatch(html, /ss-noticequeue__layer|ss-veil/, "收起时没有浮层、没有遮罩");
  const more = (top: string | null, below: number) =>
    renderToStaticMarkup(
      createElement(NoticeQueueMore, {
        queue: moreQueue(top, below),
        keys: ["orphans"],
        render: () => null,
      }),
    );
  assert.equal(more("orphans", 0), "", "压着的不到一条");
  assert.equal(more("first-scan", 2), "", "最上面那条不在这个宿主里（另一个队位）");
  assert.equal(more(null, 2), "");
  // 字 14 ink-mute，悬停 / 开着转 ink；这一行高 28、到下方内容 16；箭头朝下 ˅
  const key = block(".ss-noticequeue__key");
  assert.match(key, /font-size: var\(--size-caption\)/);
  assert.match(key, /color: var\(--ink-mute\)/);
  assert.match(key, /gap: 6px/);
  assert.match(
    uiCss,
    /\.ss-noticequeue__key:is\(:hover, :focus-visible, \[aria-expanded="true"\]\) \{\s*color: var\(--ink\);/,
  );
  assert.match(
    block(".ss-noticequeue__more"),
    /height: 28px;[^}]*margin-bottom: var\(--space-md\)/,
  );
  // #605：箭头朝下 ˅、不转（› 读着像跳到别处）
  assert.doesNotMatch(block(".ss-noticequeue__chevron"), /rotate/);
  // 有它时展开的那条不带下外距（紧贴薄边）
  assert.match(
    uiCss,
    /\.ss-noticepanel-slide\.is-open:has\(~ \.ss-noticequeue__more\) \{\s*margin-bottom: 0;/,
  );
});

test("「还有 N 条 ˅」的浮层（#579）：小浮层的纸面盖在队的原位，列出全部（浮层里的那一份不播报），背后整窗淡遮罩", () => {
  const seen: Array<[string, unknown]> = [];
  const html = renderToStaticMarkup(
    createElement(NoticeQueueMore, {
      queue: moreQueue("orphans", 2, true),
      keys: ["orphans"],
      render: (key: string, slot: { quiet?: boolean }) => {
        seen.push([key, slot.quiet]);
        return createElement(NoticePanel, { scope: "section", open: true, ...slot, message: key });
      },
    }),
  );
  assert.deepEqual(seen, [
    ["orphans", true],
    ["n0", true],
    ["n1", true],
  ]);
  assert.match(html, /aria-expanded="true" aria-controls="[^"]+"/);
  assert.match(html, /class="ss-layer ss-noticequeue__layer" role="dialog" aria-label="全部提示"/);
  assert.doesNotMatch(html, /role="status"/, "浮层里的那几条不当 status 播报");
  assert.match(html, /data-queue-key="n1"/);
  // 纸面复用小浮层（ss-layer）；在宿主里绝对定位、左右各出 8；各条间 8、内边距 8
  assert.match(
    block(".ss-layer.ss-noticequeue__layer"),
    /position: absolute;\s*right: -8px;\s*left: -8px;/,
  );
  assert.match(
    block(".ss-noticequeue__list"),
    /gap: var\(--space-xs\);\s*padding: var\(--space-xs\);/,
  );
  // 淡遮罩与选模型浮层共用（--veil × --veil-soft）
  const layerCss = readFileSync(new URL("../src/ui/FloatingLayer.css", import.meta.url), "utf8");
  assert.match(
    layerCss,
    /\.ss-veil \{[^}]*background: var\(--veil\);\s*opacity: var\(--veil-soft\);/,
  );
  // 拉绳整套拿掉
  assert.doesNotMatch(
    uiCss,
    /noticequeue__cord|noticequeue__pull|cord-swing|ss-noticepanel-slide--cycle/,
  );
  const tokens = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");
  assert.doesNotMatch(tokens, /--dur-cord-|--dur-queue-/);
});

test("排队：压在下面的要处理的那几条由队位的读屏区念（挂上之后再填字，进页时也念一次）；一次性说明不念", () => {
  // 服务端渲染没有 effect：先挂上一个空的 status 区
  assert.equal(
    renderToStaticMarkup(createElement(NoticeQueueLive, { say: ["4 条失效链接"] })),
    '<span class="ss-noticequeue__live" role="status"></span>',
  );
});

// ---- 排队换条的时序：在内存里驱动 effect（不起浏览器）----

type Hook<P, R> = (props: P) => R;

/// 最小的 hooks 运行器：只实现 useState / useEffect，换掉 React 的当前 dispatcher 调一次 hook，
/// 渲染完按依赖跑 effect；effect 或定时器里 setState 之后由 `flush` 重渲染，直到稳定
function driveHook<P, R>(hook: Hook<P, R>, initial: P) {
  const internals = (React as unknown as Record<string, { H: unknown }>)
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const states: unknown[] = [];
  const effects: { deps?: unknown[]; cleanup?: () => void }[] = [];
  let props = initial;
  let result!: R;
  let dirty = false;
  const renderOnce = () => {
    let si = 0;
    let ei = 0;
    const pending: (() => void)[] = [];
    const dispatcher = {
      useState(init: unknown) {
        const i = si++;
        if (!(i in states))
          states[i] = typeof init === "function" ? (init as () => unknown)() : init;
        const set = (v: unknown) => {
          const nv = typeof v === "function" ? (v as (p: unknown) => unknown)(states[i]) : v;
          if (!Object.is(nv, states[i])) {
            states[i] = nv;
            dirty = true;
          }
        };
        return [states[i], set];
      },
      useEffect(fn: () => void | (() => void), deps?: unknown[]) {
        const i = ei++;
        const prev = effects[i];
        const changed = !prev || !deps || deps.some((d, k) => !Object.is(d, prev.deps?.[k]));
        if (!changed) return;
        pending.push(() => {
          prev?.cleanup?.();
          const cleanup = fn();
          effects[i] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
        });
      },
    };
    const saved = internals.H;
    internals.H = dispatcher;
    try {
      result = hook(props);
    } finally {
      internals.H = saved;
    }
    for (const run of pending) run();
  };
  const flush = () => {
    for (let n = 0; n < 50; n++) {
      dirty = false;
      renderOnce();
      if (!dirty) return result;
    }
    throw new Error("没有稳定下来");
  };
  flush();
  return {
    get: () => result,
    rerender(next: P) {
      props = next;
      return flush();
    },
    flush,
  };
}

/// 文档里的 `--dur-drawer`：减少动效时 tokens.css 把它置 0
function withDrawer<T>(ms: number, run: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document, getComputedStyle: g.getComputedStyle };
  g.window = globalThis;
  g.document = { documentElement: {} };
  g.getComputedStyle = () => ({ getPropertyValue: () => `${ms}ms` });
  try {
    return run();
  } finally {
    Object.assign(g, saved);
  }
}

const want = (update: boolean, scan: boolean, orphans = false) => [
  q("orphans", orphans, "fix", "4 条失效链接"),
  q("update", update, "news"),
  q("first-scan", scan, "intro"),
];
/// 队的读数里只看能比的几样（slot 是函数）
const view = (r: { top: string | null; below: number; buried: string[] }) => ({
  top: r.top,
  below: r.below,
  buried: r.buried,
});

test("排队换条：队里还有时关掉最上面那条，下一条原位换上（不等收起；swap 期间不走高度动画）", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  withDrawer(260, () => {
    const h = driveHook(useNoticeQueue, want(true, true));
    assert.deepEqual(view(h.get()), { top: "update", below: 1, buried: [] });
    const r = h.rerender(want(false, true));
    assert.deepEqual(view(r), { top: "first-scan", below: 0, buried: [] });
    assert.equal(r.slot("first-scan").swap, "fade", "关掉一条：原位淡入");
    t.mock.timers.tick(260);
    assert.equal(h.flush().slot("first-scan").swap, false);
  });
});

test("排队：冲突类（同名原件，#513）压在出错类下面、排在有新版本之前；压着时不进读屏区（能关、不急）", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  withDrawer(260, () => {
    const items = [
      q("orphans", true, "fix", "4 条失效链接"),
      q("update", true, "news"),
      q("dup", true, "conflict", "2 个 skill 有两份同名的"),
    ];
    const h = driveHook(useNoticeQueue, items);
    assert.deepEqual(view(h.get()), { top: "orphans", below: 2, buried: [] });
    assert.deepEqual(h.get().order, ["orphans", "dup", "update"]);
    h.get().pin("dup");
    assert.deepEqual(view(h.flush()), { top: "dup", below: 2, buried: ["4 条失效链接"] });
  });
});

/// 带 `只看这些` 的三条：失效链接、有新版本、首次扫描
const filtering = (orphans: boolean, update: boolean, wantUpdate = true) => [
  { ...q("orphans", true, "fix", "4 条失效链接"), filtering: orphans },
  { ...q("update", wantUpdate, "news"), filtering: update },
  q("first-scan", true, "intro"),
];

test("提到最前（#579）：进页时就在筛的那条第一帧就在最前（设置「查看 N 个更新」）；压在下面的问题照旧念", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  withDrawer(260, () => {
    const h = driveHook(useNoticeQueue, filtering(false, true));
    assert.deepEqual(view(h.get()), { top: "update", below: 2, buried: ["4 条失效链接"] });
    assert.equal(h.get().slot("update").stacked, 2);
  });
});

test("提到最前（#579）：刚打开 `只看这些` 的那条提前；关掉筛选不退回（刚点的那一行不当场换掉）；那条不再想出才回到按分量排", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  withDrawer(260, () => {
    const h = driveHook(useNoticeQueue, filtering(false, false));
    assert.equal(h.get().top, "orphans");
    assert.equal(h.rerender(filtering(false, true)).top, "update", "打开 `只看这些`：提到最前");
    assert.equal(h.get().slot("update").swap, "fade", "原位淡入");
    assert.equal(h.rerender(filtering(false, false)).top, "update", "关掉筛选：留在原处");
    assert.equal(h.rerender(filtering(true, false)).top, "orphans", "另一条打开 `只看这些`：换它");
    assert.equal(h.rerender(filtering(false, false, false)).top, "orphans");
    assert.equal(
      h.rerender(filtering(false, false)).top,
      "orphans",
      "提到最前的那条没了：放下；它再出时照分量排",
    );
  });
});

test("浮层（#579）：开着时读屏区不念压着的（都在浮层里看得见）；只剩一条时浮层收起；按了浮层里一条的键＝那条提到最前", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  withDrawer(260, () => {
    const h = driveHook(useNoticeQueue, filtering(false, false));
    h.get().setLayer(true);
    assert.equal(h.flush().layer, true);
    assert.deepEqual(h.get().buried, []);
    h.get().pin("first-scan");
    h.get().setLayer(false);
    const r = h.flush();
    assert.equal(r.layer, false);
    assert.deepEqual(view(r), { top: "first-scan", below: 2, buried: ["4 条失效链接"] });
    h.get().setLayer(true);
    const one = [q("orphans", true, "fix", "4 条失效链接")];
    assert.equal(h.rerender(one).layer, false, "只剩一条：浮层收起");
  });
});

test("排队：队空了才收起（260ms），收完之前谁都不展开；本来什么都没有时想出的那条当即展开；减少动效时都即时", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  withDrawer(260, () => {
    const h = driveHook(useNoticeQueue, want(true, false));
    assert.equal(h.get().top, "update");
    assert.equal(h.rerender(want(false, false)).top, null);
    assert.equal(h.rerender(want(false, true)).top, null, "上一条没收完不展开");
    t.mock.timers.tick(260);
    assert.equal(h.flush().top, "first-scan");
  });
  withDrawer(260, () => {
    const h = driveHook(useNoticeQueue, want(false, false));
    assert.equal(h.get().top, null);
    assert.equal(h.rerender(want(false, true)).top, "first-scan");
  });
  withDrawer(0, () => {
    const h = driveHook(useNoticeQueue, want(true, false));
    assert.equal(h.rerender(want(false, false)).top, null);
    assert.equal(h.rerender(want(false, true)).top, "first-scan");
    const r = h.rerender(want(true, true));
    assert.equal(r.top, "update");
    assert.equal(r.slot("update").swap, false, "减少动效时换条也是即时的");
  });
});
