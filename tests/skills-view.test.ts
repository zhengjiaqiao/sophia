import { test } from "node:test";
import assert from "node:assert/strict";

import {
  columnOfTarget,
  columnPress,
  columnReads,
  columnUnreadable,
  folderOwner,
  linkOwners,
  ruleCells,
  unlinkPlan,
  domainOfTarget,
  mergeSkillPages,
  emptyPlaceText,
  orphanLinkIn,
  placedColumn,
  placedPaths,
  refAt,
  refRowKey,
  skillColumnGroups,
  skillRowKey,
} from "../src/skillsView.ts";
import { productBadge } from "../src/brandsView.ts";
import { setLocale, tn } from "../src/i18n.ts";
import { setHome } from "../src/pathText.ts";
import type { Cell, CellState, DomainPage, Target } from "../src/types.ts";

/// 多位置的 Skills 表（spec 2026-09-26-object-first-navigation R6 R7，AC13–AC15）：
/// 目标 id 与 core 同一写法——用户级 `<harness>`，项目 `project:<路径>::<harness>`

const CARD = "project:/p/CardBox";

const gTarget = (h: string, label: string): Target => ({
  id: h,
  label,
  path: `/h/.${h}/skills`,
  scope: { type: "global", harnessId: h },
  exists: true,
  linkedWholeTo: null,
});
const pTarget = (key: string, h: string, label: string, exists = true): Target => ({
  id: `${key}::${h}`,
  label,
  path: `${key.slice("project:".length)}/.${h}/skills`,
  scope: {
    type: "project",
    project: key.slice("project:".length),
    harnessId: h,
  },
  exists,
  linkedWholeTo: null,
});
const cell = (t: Target, sourceId: string, skill: string, state: CellState): Cell => ({
  sourceId,
  skill,
  targetId: t.id,
  path: `${t.path}/${skill}`,
  state,
  pointsTo: null,
});

const gCC = gTarget("claude-code", "Claude Code");
const gCX = gTarget("codex", "Codex");
const pCX = pTarget(CARD, "codex", "Codex");
const pCU = pTarget(CARD, "cursor", "Cursor", false);

const user: DomainPage = {
  key: "global",
  label: "用户级",
  targets: [gCC, gCX],
  rows: [
    {
      sourceId: "/u",
      skill: "defuddle",
      own: false,
      cells: [cell(gCC, "/u", "defuddle", "linked"), cell(gCX, "/u", "defuddle", "missing")],
    },
    {
      sourceId: "/u",
      skill: "pdf",
      own: false,
      cells: [cell(gCC, "/u", "pdf", "missing"), cell(gCX, "/u", "pdf", "linked")],
    },
  ],
  broken: [],
};
const card: DomainPage = {
  key: CARD,
  label: "CardBox",
  targets: [pCX, pCU],
  rows: [
    {
      sourceId: "/u",
      skill: "defuddle",
      own: false,
      cells: [cell(pCX, "/u", "defuddle", "missing"), cell(pCU, "/u", "defuddle", "missing")],
    },
  ],
  broken: [],
};

test("目标 id 里读出位置与 agent 列：与 core 的写法一致", () => {
  assert.equal(domainOfTarget("codex"), "global");
  assert.equal(columnOfTarget("codex"), "codex");
  assert.equal(domainOfTarget(pCX.id), CARD);
  assert.equal(columnOfTarget(pCX.id), "codex");
  // Windows 盘符的单冒号不算分隔
  assert.equal(domainOfTarget("project:C:\\w\\Card::cursor"), "project:C:\\w\\Card");
  assert.equal(columnOfTarget("project:C:\\w\\Card::cursor"), "cursor");
});

test("AC13 同一个 skill 装在用户级与 CardBox：两行，行键带位置前缀、不重复；位置名写在每行上", () => {
  const view = mergeSkillPages([user, card]);
  const keys = view.rows.map(skillRowKey);
  assert.equal(new Set(keys).size, keys.length);
  const defuddle = view.rows.filter((r) => r.skill === "defuddle");
  assert.deepEqual(
    defuddle.map((r) => [r.domainKey, view.places.get(r.domainKey)]),
    [
      ["global", "用户级"],
      [CARD, "CardBox"],
    ],
  );
  assert.equal(skillRowKey(defuddle[1]), `${CARD}|/u|defuddle`);
});

test("AC13 列按 agent 归并：Codex 两个位置合成一列，只在一处有的 agent 各成一列；首现次序", () => {
  const view = mergeSkillPages([user, card]);
  assert.deepEqual(
    view.columns.map((c) => [c.id, c.label, [...c.targets.keys()]]),
    [
      ["claude-code", "Claude Code", ["global"]],
      ["codex", "Codex", ["global", CARD]],
      ["cursor", "Cursor", [CARD]],
    ],
  );
});

test("AC14 （行，列）找到这一行自己位置的目标：CardBox 行的 Codex 格指向 CardBox 的 Codex；没有目标就没有格", () => {
  const view = mergeSkillPages([user, card]);
  const codex = view.columns.find((c) => c.id === "codex")!;
  const cursor = view.columns.find((c) => c.id === "cursor")!;
  const [userRow, cardRow] = view.rows.filter((r) => r.skill === "defuddle");
  assert.deepEqual(refAt(cardRow, codex), { sourceId: "/u", skill: "defuddle", targetId: pCX.id });
  assert.deepEqual(refAt(userRow, codex), { sourceId: "/u", skill: "defuddle", targetId: "codex" });
  assert.equal(refAt(userRow, cursor), null, "用户级没有 Cursor 目标");
  // 由格反查回行键：落在 CardBox 那一行，不会落到用户级那一行
  assert.equal(refRowKey(refAt(cardRow, codex)!), skillRowKey(cardRow));
});

test("AC15 选中分属两个位置的 3 行，按 Codex 那一点：各行按自己的位置出格，一个不漏", () => {
  const view = mergeSkillPages([user, card]);
  const codex = view.columns.find((c) => c.id === "codex")!;
  const press = columnPress(view.rows, codex, (_ref, actual) => actual);
  assert.deepEqual(
    press.missing.map((c) => c.targetId).sort(),
    ["codex", pCX.id].sort(),
    "用户级 defuddle 与 CardBox defuddle 各自缺",
  );
  assert.deepEqual(
    press.linked.map((c) => [c.skill, c.targetId]),
    [["pdf", "codex"]],
  );
  assert.equal(press.targets.length, 2, "按到了两个位置的目标");
});

// #487：经别的文件夹里的链接已经有了（linkedVia）的格既加不上也移除不了，单列一类，不算受阻
test("选择行按一列：linkedVia 单列一类（已从别处读到），不进能加 / 能移除 / 受阻", () => {
  const view = mergeSkillPages([user, card]);
  const codex = view.columns.find((c) => c.id === "codex")!;
  const press = columnPress(view.rows, codex, (_ref, actual) =>
    actual === "missing" ? "linkedVia" : actual,
  );
  assert.deepEqual(press.missing, []);
  assert.deepEqual(press.blocked, []);
  assert.deepEqual(press.via, ["defuddle", "defuddle"]);
  assert.deepEqual(
    press.linked.map((c) => c.skill),
    ["pdf"],
  );
});

test("AC17 只有一个位置：照样有位置名（位置列一直在，2026-09-30），列与行和那一页一一对应", () => {
  const view = mergeSkillPages([user]);
  assert.deepEqual([...view.places], [["global", "用户级"]]);
  assert.deepEqual(
    view.columns.map((c) => c.id),
    user.targets.map((t) => t.id),
  );
  assert.equal(view.rows.length, user.rows.length);
});

test("同名项目的位置名带短路径区分", () => {
  const other: DomainPage = { ...card, key: "project:/q/CardBox", targets: [], rows: [] };
  const view = mergeSkillPages([user, card, other]);
  assert.equal(view.places.get("global"), "用户级");
  assert.equal(view.places.get(CARD), "CardBox · /p/CardBox");
  assert.equal(view.places.get("project:/q/CardBox"), "CardBox · /q/CardBox");
});

test("孤链行按位置分开：行键带位置前缀，格落在自己位置的列", () => {
  const brokenAt = (t: Target, name: string) => ({
    kind: "brokenLink" as const,
    itemName: name,
    sourcePath: `/gone/${name}`,
    targetPath: `${t.path}/${name}`,
    target: t.path,
  });
  const view = mergeSkillPages([
    { ...user, broken: [brokenAt(gCX, "old")] },
    { ...card, broken: [brokenAt(pCX, "old")] },
  ]);
  assert.deepEqual(
    view.orphans.map((o) => [o.key, o.domainKey, o.links.map((l) => l.targetId)]),
    [
      ["orphan|global|old", "global", ["codex"]],
      [`orphan|${CARD}|old`, CARD, [pCX.id]],
    ],
  );
});

// #422：删完改用留下那份的各处——指向它的链接、原处补上的那一条（被删的在 agent 自己目录里时）、副本
// （谁会改用由 core 的 `DeleteSourcePlan.moved` 给，#487）
test("删原件后改用留下那份的各处：链接、原处补上的一条、副本", () => {
  const plan = {
    affected: [{ path: "/h/.codex/skills/a", style: "absolute" as const }],
    adopt: { path: "/h/.claude/skills/a", style: "absolute" as const },
    copies: ["/h/.continue/skills/a"],
  };
  assert.deepEqual(placedPaths(plan), [
    "/h/.codex/skills/a",
    "/h/.claude/skills/a",
    "/h/.continue/skills/a",
  ]);
  // 旧计划没有这个字段、或没有要补的：照旧只有链接与副本
  assert.deepEqual(placedPaths({ ...plan, adopt: null }), [
    "/h/.codex/skills/a",
    "/h/.continue/skills/a",
  ]);
  assert.deepEqual(placedPaths({ affected: [], copies: [] }), []);
});

// #487 画板「列头悬停」：列头提示框末尾一行小标 + 这个 agent 读的每个文件夹（core 给 `reads`，按它自己的先后）；
// 只读一个文件夹时说「这个」；几个产品合成的一列（读的文件夹集合相同，#251）小标点名读它的产品（`全部` 下见 #667 那条）
test("列头：`读这些文件夹里的 skill：` + 各文件夹；只一个时说「这个」；合成一列时点名产品", () => {
  const name = (id: string) => ({ trae: "Trae", "trae-cn": "Trae CN" })[id] ?? id;
  const cursor = {
    ...gTarget("cursor", "Cursor"),
    path: "/x/.cursor/skills",
    reads: ["/x/.agents/skills", "/x/.cursor/skills", "/x/.claude/skills", "/x/.codex/skills"],
  };
  const page = (targets: Target[], key = "global") =>
    ({
      ...user,
      key,
      label: key,
      targets,
      rows: [],
      orphans: [],
      broken: [],
      agentCopies: [],
    }) as unknown as DomainPage;
  assert.deepEqual(columnReads(mergeSkillPages([page([cursor])]).columns[0], name), {
    label: "读这些文件夹里的 skill：",
    sections: [{ paths: cursor.reads }],
  });
  // 没有 reads（旧数据、只读自己的）：就是这一列的文件夹
  assert.deepEqual(columnReads(mergeSkillPages([page([gCC])]).columns[0], name), {
    label: "读这个文件夹里的 skill：",
    sections: [{ paths: [gCC.path] }],
  });
  // 合成一列：Trae 与 Trae CN 在项目里都读 .trae/skills
  const shared = {
    ...pTarget(CARD, "trae", "Trae"),
    readers: ["trae", "trae-cn"],
  };
  assert.deepEqual(columnReads(mergeSkillPages([page([shared], CARD)]).columns[0], name), {
    label: "Trae、Trae CN 都读这个文件夹里的 skill：",
    sections: [{ paths: [shared.path] }],
  });
});

// #667：`全部` 下按相对路径合并——用户级相对主目录、项目相对项目文件夹，行数不随项目数增长；只一个位置照旧完整路径
test("列头 `全部`：读的相对路径合并成段，行数不随项目数增长；只一个位置照旧完整路径", () => {
  setHome("/h");
  try {
    const name = (id: string) => ({ trae: "Trae", "trae-cn": "Trae CN" })[id] ?? id;
    const DIRS = [".agents/skills", ".cursor/skills", ".claude/skills", ".codex/skills"];
    const page = (targets: Target[], key = "global", label = key) =>
      ({
        ...user,
        key,
        label,
        targets,
        rows: [],
        orphans: [],
        broken: [],
        agentCopies: [],
      }) as unknown as DomainPage;
    const gCursor = {
      ...gTarget("cursor", "Cursor"),
      reads: DIRS.map((d) => `/h/${d}`),
    };
    const pCursor = (key: string, dirs = DIRS) => ({
      ...pTarget(key, "cursor", "Cursor"),
      reads: dirs.map((d) => `${key.slice("project:".length)}/${d}`),
    });
    const ICLOUD = "project:/h/Library/Mobile Documents/iCloud~md~obsidian/Documents/CardBox";
    const projects = [CARD, ICLOUD, "project:/p/web", "project:/p/blog"];
    const view = mergeSkillPages([
      page([gCursor]),
      ...projects.map((k) => page([pCursor(k)], k, k.split("/").pop())),
    ]);
    const reads = (v: ReturnType<typeof mergeSkillPages>, i = 0) =>
      columnReads(v.columns[i], name, (k) => v.places.get(k) ?? k);

    // 用户级与项目读的集合相同：一段相对路径，小标点明起点；4 个项目也只有 4 行
    assert.deepEqual(reads(view), {
      label: "读这些文件夹里的 skill（用户级在 ~ 下，项目在各自的文件夹下）：",
      sections: [{ paths: DIRS }],
    });

    // 两者不同（Codex：用户级读 ~/.agents 与 ~/.codex，项目里只读 .agents）：用户级完整路径、项目里相对路径
    const gCodex = { ...gCX, reads: ["/h/.agents/skills", "/h/.codex/skills"] };
    const pCodex = (key: string) => ({
      ...pTarget(key, "codex", "Codex"),
      path: `${key.slice("project:".length)}/.agents/skills`,
    });
    const codex = mergeSkillPages([page([gCodex]), ...projects.map((k) => page([pCodex(k)], k))]);
    assert.deepEqual(reads(codex), {
      label: "读这些文件夹里的 skill：",
      sections: [
        { title: "用户级：", paths: ["~/.agents/skills", "~/.codex/skills"] },
        { title: "项目里：", paths: [".agents/skills"] },
      ],
    });

    // 某个项目读的和别的项目不一样：相同的合成一段，它单独一段、写项目名
    const odd = mergeSkillPages([
      page([gCursor]),
      ...projects.map((k) =>
        page(
          [k === "project:/p/web" ? pCursor(k, DIRS.slice(0, 2)) : pCursor(k)],
          k,
          k.split("/").pop(),
        ),
      ),
    ]);
    assert.deepEqual(reads(odd), {
      label: "读这些文件夹里的 skill（用户级在 ~ 下，项目在各自的文件夹下）：",
      sections: [{ paths: DIRS }, { title: "web：", paths: DIRS.slice(0, 2) }],
    });
    // 几个项目各不相同、没有多数：每段都写项目名
    const apart = mergeSkillPages([
      page([pCursor(CARD, DIRS.slice(0, 1))], CARD, "CardBox"),
      page([pCursor("project:/p/web", DIRS.slice(1, 2))], "project:/p/web", "web"),
    ]);
    assert.deepEqual(reads(apart), {
      label: "读这些文件夹里的 skill：",
      sections: [
        { title: "CardBox：", paths: [DIRS[0]] },
        { title: "web：", paths: [DIRS[1]] },
      ],
    });

    // 只选一个位置：照旧完整路径，每个一行
    assert.deepEqual(reads(mergeSkillPages([page([pCursor(ICLOUD)], ICLOUD)])), {
      label: "读这些文件夹里的 skill：",
      sections: [
        {
          paths: DIRS.map(
            (d) => `~/Library/Mobile Documents/iCloud~md~obsidian/Documents/CardBox/${d}`,
          ),
        },
      ],
    });
    assert.deepEqual(reads(mergeSkillPages([page([gCursor])])).sections, [
      { paths: DIRS.map((d) => `~/${d}`) },
    ]);

    // 多产品合列（readsBy）：几个项目里 Trae 与 Trae CN 共用的 .trae/skills，小标照旧点名产品
    const shared = (key: string) => ({
      ...pTarget(key, "trae", "Trae"),
      readers: ["trae", "trae-cn"],
    });
    assert.deepEqual(reads(mergeSkillPages(projects.map((k) => page([shared(k)], k)))), {
      label: "Trae、Trae CN 都读这个文件夹里的 skill（在各个项目的文件夹下）：",
      sections: [{ paths: [".trae/skills"] }],
    });
  } finally {
    setHome(null);
  }
});

// #468、#494：Trae 与 Trae CN 同一品牌，用户级各读各的文件夹、各一列——合组，每列画自己的标志，国际版挂地球角标，
// CN 不挂；Kimi 两列挂 终端 / 显示器；只占一列的品牌不画组
test("同一品牌占几列时合组：Trae 国际版挂地球角标、CN 不挂；只占一列的品牌不画组", () => {
  const products = [
    {
      id: "claude-code",
      name: "Claude Code",
      brand: "claude",
      brandName: "Claude",
    },
    { id: "kimi-cli", name: "Kimi Code", brand: "kimi", brandName: "Kimi" },
    {
      id: "kimi-desktop",
      name: "Kimi 桌面版",
      brand: "kimi",
      brandName: "Kimi",
    },
    { id: "trae", name: "Trae", brand: "trae", brandName: "Trae" },
    { id: "trae-cn", name: "Trae CN", brand: "trae", brandName: "Trae" },
  ];
  const view = mergeSkillPages([
    {
      ...user,
      targets: [
        gCC,
        gTarget("kimi-cli", "Kimi Code"),
        gTarget("kimi-desktop", "Kimi Desktop"),
        gTarget("trae", "Trae"),
        gTarget("trae-cn", "Trae CN"),
      ],
    },
  ]);
  const groups = skillColumnGroups(view.columns, products);
  const kimi = { id: "kimi", agentId: "kimi-cli", name: "Kimi" };
  const trae = { id: "trae", agentId: "trae", name: "Trae" };
  assert.deepEqual(
    [...groups],
    [
      ["kimi-cli", { group: kimi, badge: "terminal" }],
      ["kimi-desktop", { group: kimi, badge: "monitor" }],
      ["trae", { group: trae, badge: "globe" }],
      ["trae-cn", { group: trae, badge: undefined }],
    ],
  );
  // 品牌名单还没读回来：各列各自成列
  assert.equal(skillColumnGroups(view.columns, []).size, 0);
  // 角标不随界面语言；MCP 页的合组用同一张表
  assert.equal(productBadge("claude-code"), "terminal");
  assert.equal(productBadge("claude-desktop"), "monitor");
  assert.equal(productBadge("trae-cn"), undefined);
  assert.equal(productBadge("codex"), undefined);
});

// #494：项目里 Trae 与 Trae CN 读同一个 `.trae/skills`，core 给一个目标（列 id `trae`，`userColumns` 是装了的几家用户级
// 那几列）。`全部` 下它画进国际版、CN 两列（不再有「共用」列），两格是同一个目标、一起变；只看项目时它一列、不画组
test("Trae 项目里的 .trae/skills：`全部` 下画进国际版、CN 两列（同一个目标）；只看项目时一列 Trae", () => {
  const products = [
    { id: "trae", name: "Trae", brand: "trae", brandName: "Trae" },
    { id: "trae-cn", name: "Trae CN", brand: "trae", brandName: "Trae" },
    { id: "codex", name: "Codex", brand: "codex", brandName: "Codex" },
  ];
  const card = (targets: Target[]) =>
    ({
      key: CARD,
      label: "CardBox",
      targets,
      rows: [],
      orphans: [],
      broken: [],
      agentCopies: [],
    }) as unknown as DomainPage;
  const traeDir = (h: string, userColumns: string[]): Target => ({
    ...pTarget(CARD, h, "Trae"),
    id: `${CARD}::trae`,
    path: "/p/CardBox/.trae/skills",
    ...(userColumns.length > 1 ? { readers: ["trae", "trae-cn"] } : {}),
    userColumns,
  });
  const both = mergeSkillPages(
    [
      {
        ...user,
        targets: [gTarget("trae", "Trae"), gTarget("trae-cn", "Trae CN"), gCX],
      },
      card([traeDir("trae", ["trae", "trae-cn"]), pCX]),
    ],
    products,
  );
  assert.deepEqual(
    both.columns.map((c) => [c.id, c.agentId, [...c.targets.keys()], [...(c.spread ?? [])]]),
    [
      ["trae", "trae", ["global", CARD], [CARD]],
      ["trae-cn", "trae-cn", ["global", CARD], [CARD]],
      ["codex", "codex", ["global", CARD], []],
    ],
  );
  // 两格指同一个目标：点哪格都写同一处，另一格跟着变
  assert.equal(both.columns[0].targets.get(CARD), both.columns[1].targets.get(CARD));
  const row = {
    domainKey: CARD,
    sourceId: "s",
    skill: "pdf",
    own: false,
    cells: [{ targetId: `${CARD}::trae` }],
  };
  assert.deepEqual(refAt(row as never, both.columns[0]), refAt(row as never, both.columns[1]));
  const badges = (view: ReturnType<typeof mergeSkillPages>) =>
    [...skillColumnGroups(view.columns, products)].map(([id, g]) => [id, g.badge]);
  assert.deepEqual(badges(both), [
    ["trae", "globe"],
    ["trae-cn", undefined],
  ]);
  // 列头提示框：画进来的那一处说的是这一列自己的产品，不写「Trae、Trae CN 都读」
  const name = (id: string) => ({ trae: "Trae", "trae-cn": "Trae CN" })[id] ?? id;
  assert.equal(columnReads(both.columns[0], name).label, "读这些文件夹里的 skill：");
  // `全部` 下按段写（#667）：用户级读自己的、项目里读共用的 .trae/skills，集合不同，分两段
  assert.deepEqual(columnReads(both.columns[1], name).sections, [
    { title: "用户级：", paths: ["/h/.trae-cn/skills"] },
    { title: "项目里：", paths: [".trae/skills"] },
  ]);
  // 只装了 Trae CN：只画进 CN 那一列，不多出一列
  const onlyCn = mergeSkillPages(
    [
      { ...user, targets: [gTarget("trae-cn", "Trae CN"), gCX] },
      card([traeDir("trae-cn", ["trae-cn"]), pCX]),
    ],
    products,
  );
  assert.deepEqual(
    onlyCn.columns.map((c) => [c.id, c.label, [...c.targets.keys()]]),
    [
      ["trae-cn", "Trae CN", ["global", CARD]],
      ["codex", "Codex", ["global", CARD]],
    ],
  );
  // 只看项目：Trae 一列（列 id `trae`、名字 Trae），不画组；提示框说两家都读这个文件夹
  const project = mergeSkillPages([card([traeDir("trae", ["trae", "trae-cn"]), pCX])], products);
  assert.deepEqual(
    project.columns.map((c) => [c.id, c.label]),
    [
      ["trae", "Trae"],
      ["codex", "Codex"],
    ],
  );
  assert.equal(project.columns[0].spread, undefined);
  assert.equal(skillColumnGroups(project.columns, products).size, 0);
  assert.equal(
    columnReads(project.columns[0], name).label,
    "Trae、Trae CN 都读这个文件夹里的 skill：",
  );
});

test("没有 agent 目录时的空态一句（#304）：本机、一个位置写名字、几个位置合起来说；English 几个位置是复数主语，主谓一致", () => {
  assert.equal(emptyPlaceText({ kind: "machine" }), "本机还没有 skill");
  assert.equal(emptyPlaceText({ kind: "one", label: "CardBox" }), "CardBox 还没有 skill");
  assert.equal(emptyPlaceText({ kind: "one", label: "用户级" }), "用户级还没有 skill");
  assert.equal(emptyPlaceText({ kind: "several" }), "这几个生效范围里还没有 skill");
  setLocale("zh-Hant");
  try {
    assert.equal(emptyPlaceText({ kind: "several" }), "這幾個生效範圍裡還沒有 skill");
    setLocale("en");
    assert.equal(emptyPlaceText({ kind: "machine" }), "This Mac has no skills yet");
    assert.equal(emptyPlaceText({ kind: "one", label: "CardBox" }), "CardBox has no skills yet");
    assert.equal(emptyPlaceText({ kind: "several" }), "These scopes have no skills yet");
  } finally {
    setLocale("zh-Hans");
  }
});

// #487：点 ● 删掉的链接在已安装没显示的那一家（Claude Code）自己的文件夹里，它的「自动加到」规则也要记排除；
// 撤销时把同一批放回（ruleCells(…, true) 认得出已排除的）
test("点 ● 删净：没显示的 Claude Code 文件夹里那条被删时，它的自动加到规则一起记排除", () => {
  const cursor = gTarget("cursor", "Cursor");
  const claude = { ...gTarget("claude-code", "Claude Code"), path: "/h/.claude/skills" };
  const page = { targets: [cursor], hiddenTargets: [claude] };
  const ref = { sourceId: "/m", skill: "pdf", targetId: "cursor" };
  const owners = linkOwners(ref, [{ target: "/h/.claude/skills" }], page);
  assert.deepEqual(
    owners.map((r) => r.targetId),
    ["cursor", "claude-code"],
  );
  const rules = [{ source: "/m", targets: ["claude-code"], targetExcluded: {} }];
  assert.deepEqual(ruleCells(owners, rules, false), [
    { source: "/m", target: "claude-code", skill: "pdf" },
  ]);
  // 记过排除之后：撤销时按「已排除的」放回
  const after = [{ ...rules[0], targetExcluded: { "claude-code": ["pdf"] } }];
  assert.deepEqual(ruleCells(owners, after, false), []);
  assert.deepEqual(ruleCells(owners, after, true), [
    { source: "/m", target: "claude-code", skill: "pdf" },
  ]);
});

// #487 三轮审查补测：linkOwners——共用文件夹几列都算、无主的文件夹（旧版的 ~/.agents）不认任何列、被点的那一格永远在
test("linkOwners：共用文件夹的几列都算；没人自己的文件夹不认列；被点的那一格在最前、不重复", () => {
  const amp = { ...gTarget("amp", "Amp"), path: "/h/.config/agents/skills" };
  const replit = { ...gTarget("replit", "Replit"), path: "/h/.config/agents/skills" };
  const claude = { ...gTarget("claude-code", "Claude Code"), path: "/h/.claude/skills" };
  const page = { targets: [amp, replit], hiddenTargets: [claude] };
  const ref = { sourceId: "/m", skill: "pdf", targetId: "amp" };
  assert.deepEqual(
    linkOwners(
      ref,
      [
        { target: "/h/.config/agents/skills" },
        { target: "/h/.agents/skills" },
        { target: "/h/.claude/skills" },
      ],
      page,
    ).map((r) => r.targetId),
    ["amp", "replit", "claude-code"],
  );
  assert.equal(folderOwner("/h/.agents/skills", page), null);
  assert.equal(folderOwner("/h/.claude/skills", page), "claude-code");
});

// ruleCells 排除 / 放回对称：记排除前取的那一批，记过之后正好就是放回要取的那一批
test("ruleCells：排除与放回对称；规则没有这个目标的不取", () => {
  const cells = [
    { sourceId: "/m", skill: "pdf", targetId: "claude-code" },
    { sourceId: "/m", skill: "pdf", targetId: "cursor" },
  ];
  const before = [{ source: "/m", targets: ["claude-code"], targetExcluded: {} }];
  const toExclude = ruleCells(cells, before, false);
  assert.deepEqual(toExclude, [{ source: "/m", target: "claude-code", skill: "pdf" }]);
  assert.deepEqual(ruleCells(cells, before, true), []);
  const after = [{ ...before[0], targetExcluded: { "claude-code": ["pdf"] } }];
  assert.deepEqual(ruleCells(cells, after, true), toExclude);
  assert.deepEqual(ruleCells(cells, after, false), []);
});

// 单点点 ● 的「动作 → 要排除的格」：删到没显示那家与共用文件夹时，它们的规则一并记排除
test("unlinkPlan：删掉的链接落在谁的文件夹，谁的规则就一起记排除", () => {
  const cursor = gTarget("cursor", "Cursor");
  const claude = { ...gTarget("claude-code", "Claude Code"), path: "/h/.claude/skills" };
  const ref = { sourceId: "/m", skill: "pdf", targetId: "cursor" };
  const plan = unlinkPlan(
    ref,
    [{ target: cursor.path }, { target: "/h/.claude/skills" }],
    { targets: [cursor], hiddenTargets: [claude] },
    [{ source: "/m", targets: ["claude-code", "cursor"], targetExcluded: {} }],
  );
  assert.deepEqual(
    plan.owners.map((r) => r.targetId),
    ["cursor", "claude-code"],
  );
  assert.deepEqual(
    plan.exclude.map((r) => r.target),
    ["cursor", "claude-code"],
  );
});

// #494 审查：单格的提示条、失败原因、忙碌、引导气泡按目标所在的列（`trae`）记，要落回表里被点的那一格——只装 Trae CN 时
// `trae` 不在表里，落到 CN 那一列；两家都装时点的是 CN 那一格就落在 CN；孤链行同理
test("Trae 项目格的单格反馈落回被点的那一列：只装 CN 时落 CN；两家都装时点哪格落哪格", () => {
  const products = [
    { id: "trae", name: "Trae", brand: "trae", brandName: "Trae" },
    { id: "trae-cn", name: "Trae CN", brand: "trae", brandName: "Trae" },
  ];
  const card = (target: Target) =>
    ({
      key: CARD,
      label: "CardBox",
      targets: [target],
      rows: [],
      orphans: [],
      broken: [],
      agentCopies: [],
    }) as unknown as DomainPage;
  const traeDir = (h: string, userColumns: string[]): Target => ({
    ...pTarget(CARD, h, "Trae"),
    id: `${CARD}::trae`,
    userColumns,
  });
  const onlyCn = mergeSkillPages(
    [{ ...user, targets: [gTarget("trae-cn", "Trae CN")] }, card(traeDir("trae-cn", ["trae-cn"]))],
    products,
  );
  // 写的一方按目标的列 `trae` 记；表里没有这一列 → 项目行落到 CN 那一列，用户级的行不挪
  assert.equal(placedColumn(onlyCn, CARD, "trae"), "trae-cn");
  assert.equal(placedColumn(onlyCn, "global", "trae-cn"), "trae-cn");
  assert.equal(placedColumn(onlyCn, undefined, "trae"), "trae");
  const both = mergeSkillPages(
    [
      { ...user, targets: [gTarget("trae", "Trae"), gTarget("trae-cn", "Trae CN")] },
      card(traeDir("trae", ["trae", "trae-cn"])),
    ],
    products,
  );
  // 点的是 CN 那一格：落在 CN；没记下被点哪一列（撤销重放）照目标那一列
  assert.equal(placedColumn(both, CARD, "trae", "trae-cn"), "trae-cn");
  assert.equal(placedColumn(both, CARD, "trae"), "trae");
  // 孤链行：CN 那一列也认得这条失效链接（同一个目标）
  const links = [{ targetId: `${CARD}::trae` }];
  assert.equal(orphanLinkIn(links, CARD, onlyCn.columns[0]), links[0]);
  assert.equal(orphanLinkIn(links, CARD, both.columns[1]), links[0]);
  assert.equal(orphanLinkIn(links, "global", both.columns[1]), undefined);
});
/// #522 列头「目录还不存在」（虚线图标、计数空）：只在这一列真的什么都读不到时
const gCL = { ...gTarget("cline", "Cline"), exists: false };
const gGM = { ...gTarget("gemini-cli", "Gemini CLI"), exists: false };
const readsPage = (clState: CellState): DomainPage => ({
  key: "global",
  label: "用户级",
  targets: [gCC, gCL, gGM],
  rows: [
    {
      sourceId: "/u",
      skill: "pdf",
      own: false,
      cells: [
        cell(gCC, "/u", "pdf", "linked"),
        { ...cell(gCL, "/u", "pdf", clState), via: "/h/.agents/skills" },
        cell(gGM, "/u", "pdf", "missing"),
      ],
    },
  ],
  broken: [],
});

test("#522 自己的文件夹不存在、但读别处的 skill 读得到：不算目录还不存在", () => {
  for (const state of ["linkedVia", "own"] as const) {
    const view = mergeSkillPages([readsPage(state)]);
    const col = view.columns.find((c) => c.id === "cline")!;
    assert.equal(columnUnreadable(col, view.rows), false, state);
  }
});

test("#522 自己的文件夹不存在、什么都读不到：目录还不存在", () => {
  const view = mergeSkillPages([readsPage("linkedVia")]);
  const gemini = view.columns.find((c) => c.id === "gemini-cli")!;
  assert.equal(columnUnreadable(gemini, view.rows), true);
  // 自己的文件夹在：没有 skill 也不是「目录还不存在」
  const cc = view.columns.find((c) => c.id === "claude-code")!;
  assert.equal(columnUnreadable(cc, view.rows), false);
});
