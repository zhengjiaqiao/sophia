/// Skills 修改生效范围（#498）弹窗的纯逻辑：选的去处 → 请求、core 的计划 → 选中那一项的「!」与 git 记号的提示框 /
/// 去处行 / 同名清单 / 提示条。例子照第二版画板 2026-10-11 各节（名单来自 core 的 `agents`，这里只核对怎么说、进哪一枚）
import assert from "node:assert/strict";
import test from "node:test";
import { setLocale } from "../src/i18n.ts";
import {
  placesText,
  skillSameList,
  skillScopeMarks,
  skillScopeReplaces,
  skillScopeRequest,
  skillScopeRow,
  skillScopeRowTip,
  skillScopeToast,
  toggleSame,
  type ScopeNames,
} from "../src/skillScopeView.ts";
import type { ScopeAgentReach, ScopeChanged, ScopeDestPlan, ScopeView } from "../src/types.ts";
import { markLabels, markLines, type ScopeMarks } from "../src/scopeDialogView.ts";

setLocale("zh-Hans");

/// 两枚记号的提示框里各是哪几句（「!」一件一条的 `ScopeNote` 摊平；git 一件一句）
const flat = (m: ScopeMarks) => ({ warn: markLines(m.warn), git: m.git });
/// 「!」旁的短词（放得下时的第一候选）；git 记号不带短词
const short = (m: ScopeMarks) => markLabels(m.warn)[0];

const P = (name: string) => `project:/w/${name}`;
const W = P("weibo_assistant");
const S = P("sophia-site");
/// 目标 id `<范围>::<产品>`，用户级的就是产品 id
const names: ScopeNames = {
  place: (key) => (key === "global" ? "用户级" : key.replace(/^project:\/w\//, "")),
  agent: (a) => a.label,
  product: (id) => id.split("::").pop(),
  label: (id) =>
    ({ "claude-code": "Claude Code", codex: "Codex", "kimi-code": "Kimi Code" })[
      id.split("::").pop() ?? ""
    ],
};
const key = (label: string) => label.toLowerCase().replace(/ /g, "-");
const reach = (label: string, before: string[], after: string[]): ScopeAgentReach => ({
  key: key(label),
  label,
  before,
  after,
});
const dest = (over: Partial<ScopeDestPlan>): ScopeDestPlan => ({
  key: W,
  label: "weibo_assistant",
  method: "moveOriginal",
  landing: "/w/weibo_assistant/.agents/skills/release-notes",
  pointsTo: "/w/weibo_assistant/.agents/skills/release-notes",
  links: [],
  noFolder: [],
  noLevel: [],
  conflict: { type: "none" },
  repo: null,
  commits: false,
  exclude: [],
  nobody: false,
  ...over,
});
const view = (over: Partial<ScopeView>): ScopeView => ({
  skill: "release-notes",
  from: "global",
  fromLabel: "用户级",
  original: "/h/.agents/skills/release-notes",
  managed: true,
  dest: null,
  sameNames: [],
  leavesRepo: null,
  stays: false,
  lost: [],
  gained: [],
  agents: [],
  options: [],
  blocked: null,
  ...over,
});
/// 用户级移到 W：Claude Code、Codex、Cursor、OpenCode 只能在 W 里用，Kimi Code、Trae（W 里没有它们的文件夹）、
/// Kimi 桌面版（不读项目）将无法使用
const four = [
  reach("Claude Code", ["global"], [W]),
  reach("Codex", ["global"], [W]),
  reach("Cursor", ["global"], [W]),
  reach("OpenCode", ["global"], [W]),
];
const done = (over: Partial<ScopeChanged> = {}): ScopeChanged => ({
  report: { entries: [] },
  undoId: "1",
  rolledBack: false,
  unrestored: [],
  ...over,
});
const failedEntry = (reason: string) => ({
  action: {
    kind: "deleteSource" as const,
    itemName: "x",
    sourcePath: "/b",
    targetPath: "/b",
    target: "/",
  },
  outcome: { status: "failed" as const, reason },
});

test("请求：只发一个去处（还没选为 null）；同名清单动过勾选才发 cleanup（全取消也发空的）", () => {
  const row = { sourceId: "s", skill: "x", from: P("a") };
  assert.deepEqual(skillScopeRequest(row, P("b"), null), {
    sourceId: "s",
    skill: "x",
    from: P("a"),
    dest: P("b"),
  });
  assert.deepEqual(skillScopeRequest(row, "global", ["/w/b/x"]).cleanup, ["/w/b/x"]);
  assert.deepEqual(skillScopeRequest(row, "global", []).cleanup, []);
  assert.equal(skillScopeRequest(row, null, ["/w/b/x"]).dest, null);
  assert.equal(skillScopeRequest(row, null, ["/w/b/x"]).cleanup, undefined);
});

test("第 2 节 · 没有影响：选中项后面什么都不出（「谁将在哪里使用它」不再说）", () => {
  const notes = P("notes");
  const v = view({
    skill: "pdf",
    dest: dest({ key: notes }),
    agents: four.map((a) => ({ ...a, after: [notes] })),
  });
  assert.deepEqual(flat(skillScopeMarks(v, names)), { warn: [], git: [] });
  assert.deepEqual(skillScopeMarks(view({}), names), { warn: [], git: [] }, "还没有去处");
});

test("第 4 节 a · 有 agent 将无法使用进「!」：名单 + 原因（各家原因相同才接）；放进 git 仓库进 git 记号", () => {
  const v = view({
    dest: dest({
      repo: "/w/weibo_assistant",
      commits: true,
      noFolder: [`${W}::kimi-code`, `${W}::trae`, `${W}::kimi-desktop`],
    }),
    agents: [
      ...four,
      reach("Kimi Code", ["global"], []),
      reach("Trae", ["global"], []),
      reach("Kimi Desktop", ["global"], []),
    ],
  });
  assert.deepEqual(flat(skillScopeMarks(v, names)), {
    warn: [
      "Kimi Code、Trae 等 3 个 agent 将无法使用它，weibo_assistant 里没有它们的 skill 文件夹。",
    ],
    git: ["它会放进 weibo_assistant 的 git 仓库。"],
  });
  assert.equal(short(skillScopeMarks(v, names)), "3 个 agent 将无法使用");
  // 一家：它；原因不同（一家没有文件夹、一家不读项目）不接
  const one = view({
    dest: dest({ noFolder: [`${W}::trae`] }),
    agents: [...four, reach("Trae", ["global"], [])],
  });
  assert.deepEqual(flat(skillScopeMarks(one, names)).warn, [
    "Trae 将无法使用它，weibo_assistant 里没有它的 skill 文件夹。",
  ]);
  const mixed = view({
    dest: dest({ noFolder: [`${W}::trae`], noLevel: ["kimi-desktop"] }),
    agents: [...four, reach("Trae", ["global"], []), reach("Kimi Desktop", ["global"], [])],
  });
  assert.deepEqual(flat(skillScopeMarks(mixed, names)).warn, [
    "Trae 和 Kimi Desktop 将无法使用它。",
  ]);
  const level = view({
    dest: dest({ noLevel: ["kimi-desktop"] }),
    agents: [...four, reach("Kimi Desktop", ["global"], [])],
  });
  assert.deepEqual(flat(skillScopeMarks(level, names)).warn, [
    "Kimi Desktop 将无法使用它，它不读项目里的 skill。",
  ]);
});

test("第 4 节 b、a+b · 替换进「!」：点名被替换的那份（带它的修改时间）；两种都有时替换在前、失去在后，都列全", () => {
  const now = new Date(2026, 9, 12, 12);
  const replaced = {
    type: "different" as const,
    replaced: [
      {
        path: "/w/s/x",
        kind: "skill" as const,
        column: null,
        pointsInto: null,
        tracked: false,
        modified: now.getTime() - 3 * 86_400_000,
      },
    ],
  };
  const b = view({
    skill: "pdf",
    dest: dest({ key: S, conflict: replaced, repo: "/w/sophia-site", commits: true }),
    agents: four.map((a) => ({ ...a, after: [S] })),
  });
  assert.deepEqual(flat(skillScopeMarks(b, names, now)), {
    warn: ["sophia-site 里已有一份内容不同的 pdf（3 天前改过），将被替换。"],
    git: ["它会放进 sophia-site 的 git 仓库。"],
  });
  assert.equal(skillScopeReplaces(b, S), true, "墨键写替换并移到");
  assert.equal(skillScopeReplaces(b, W), false, "计划不是这一项的");
  assert.equal(skillScopeReplaces(null, S), false, "计划还没回来");
  // 修改时间读不到：不带括号
  const unknown = view({
    skill: "pdf",
    dest: dest({
      key: S,
      conflict: {
        type: "different",
        replaced: [
          {
            path: "/w/s/x",
            kind: "skill" as const,
            column: null,
            pointsInto: null,
            tracked: false,
            modified: null,
          },
        ],
      },
    }),
    agents: four.map((a) => ({ ...a, after: [S] })),
  });
  assert.deepEqual(flat(skillScopeMarks(unknown, names, now)).warn, [
    "sophia-site 里已有一份内容不同的 pdf，将被替换。",
  ]);
  const ab = view({
    dest: dest({
      key: S,
      conflict: replaced,
      repo: "/w/sophia-site",
      commits: true,
      noFolder: [`${S}::kimi-code`, `${S}::trae`, `${S}::kimi-desktop`],
    }),
    agents: [
      ...four.map((a) => ({ ...a, after: [S] })),
      reach("Kimi Code", ["global"], []),
      reach("Trae", ["global"], []),
      reach("Kimi Desktop", ["global"], []),
    ],
  });
  assert.deepEqual(flat(skillScopeMarks(ab, names, now)), {
    warn: [
      "sophia-site 里已有一份内容不同的 release-notes（3 天前改过），将被替换。",
      "Kimi Code、Trae 等 3 个 agent 将无法使用它，sophia-site 里没有它们的 skill 文件夹。",
    ],
    git: ["它会放进 sophia-site 的 git 仓库。"],
  });
  // 「!」旁的短词（2026-10-12）：一件写它自己的，几件取最要紧的一件（替换在前）+ 等 N 项
  assert.equal(short(skillScopeMarks(b, names, now)), "将替换同名");
  assert.equal(short(skillScopeMarks(ab, names, now)), "将替换同名等 2 项");
});

test("第 4 节 c、d · 移出 git 仓库说会从仓库里删除；项目 → 项目两边都是 git 时两句都在 git 记号里", () => {
  const c = view({
    skill: "card-render",
    from: P("CardBox"),
    dest: dest({ key: "global" }),
    leavesRepo: "/w/CardBox",
    agents: [reach("Claude Code", [P("CardBox")], ["global"])],
  });
  assert.deepEqual(flat(skillScopeMarks(c, names)), {
    warn: [],
    git: ["card-render 会从 CardBox 的 git 仓库里删除。"],
  });
  const d = view({
    skill: "pdf",
    from: P("CardBox"),
    leavesRepo: "/w/CardBox",
    dest: dest({ repo: "/w/weibo_assistant", commits: true }),
    agents: four,
  });
  assert.deepEqual(flat(skillScopeMarks(d, names)).git, [
    "pdf 会从 CardBox 的 git 仓库里删除。",
    "它会放进 weibo_assistant 的 git 仓库。",
  ]);
});

test("第 4 节 f、f′ · 外部来源进 git 项目只说这台电脑；替换了被跟踪的同名：git 说那一句，「!」说替换", () => {
  const f = view({
    skill: "xlsx",
    managed: false,
    dest: dest({
      method: "linksOnly",
      landing: null,
      repo: "/w/weibo_assistant",
      exclude: [".claude/skills/xlsx"],
    }),
    agents: [reach("Claude Code", ["global"], [W])],
  });
  assert.deepEqual(flat(skillScopeMarks(f, names)), {
    warn: [],
    git: ["它只在这台电脑上能用，不会放进 git 仓库。"],
  });
  const tracked = view({
    skill: "xlsx",
    managed: false,
    dest: dest({
      method: "linksOnly",
      landing: null,
      repo: "/w/weibo_assistant",
      exclude: [".claude/skills/xlsx"],
      conflict: {
        type: "different",
        replaced: [
          {
            path: "/w/x",
            kind: "skill" as const,
            column: null,
            pointsInto: null,
            tracked: true,
            modified: null,
          },
        ],
      },
    }),
    agents: [reach("Claude Code", ["global"], [W])],
  });
  assert.deepEqual(flat(skillScopeMarks(tracked, names)), {
    warn: ["weibo_assistant 里已有一份内容不同的 xlsx，将被替换。"],
    git: ["新的这份只在这台电脑上能用；原来那份会从 weibo_assistant 的 git 仓库里删除。"],
  });
  assert.equal(short(skillScopeMarks(f, names)), undefined);
  assert.equal(short(skillScopeMarks(tracked, names)), "将替换同名");
});

test("第 4 节 e · 项目 → 用户级：同名清单——内容相同的合成一行（默认勾上），其余一项一行默认不勾，在 git 里的带 git 记号；外置盘上的不列", () => {
  const now = new Date(2026, 9, 12, 12);
  const same = (key: string, path: string, checked = true) => ({
    key,
    label: key,
    path,
    fate: "same" as const,
    checked,
    modified: null,
  });
  const v = view({
    skill: "sql-helper",
    from: P("data-lab"),
    dest: dest({ key: "global" }),
    sameNames: [
      same(P("blog"), "/w/blog/x"),
      { key: W, label: "w", path: "/w/w/x", fate: "inGit", checked: false, modified: null },
      same(P("acme-web"), "/w/a/x"),
      {
        key: P("video-lab"),
        label: "v",
        path: "/w/v/x",
        fate: "otherDisk",
        checked: false,
        modified: null,
      },
      {
        key: S,
        label: "s",
        path: "/w/s/x",
        fate: "different",
        checked: false,
        modified: now.getTime() - 3 * 86_400_000,
      },
    ],
  });
  const list = skillSameList(v, names, null, now);
  assert.equal(list?.title, "这些项目里也有一份，勾上的将删除：");
  assert.deepEqual(
    list?.rows.map((r) => [r.label, r.note, r.git, r.checked, r.paths]),
    [
      ["blog、acme-web 里的那份", "内容相同", undefined, true, ["/w/blog/x", "/w/a/x"]],
      // 在 git 仓库里：不写小字，名字后一枚 git 记号，提示框说那份在 git 仓库里
      ["weibo_assistant", undefined, "weibo_assistant 里的那份在 git 仓库里。", false, ["/w/w/x"]],
      ["sophia-site", "内容不同 · 3 天前改过", undefined, false, ["/w/s/x"]],
    ],
  );
  // 勾上内容不同的、取消合成的那一行：发给 core 的是此刻勾着的
  assert.deepEqual(toggleSame(v, null, ["/w/s/x"], true), ["/w/blog/x", "/w/a/x", "/w/s/x"]);
  assert.deepEqual(toggleSame(v, null, ["/w/blog/x", "/w/a/x"], false), []);
  // 计划还没回来时连点：照弹窗里已动过的那一份算，勾选框也照它画
  const first = toggleSame(v, null, ["/w/s/x"], true);
  assert.deepEqual(toggleSame(v, first, ["/w/w/x"], true), [
    "/w/blog/x",
    "/w/a/x",
    "/w/s/x",
    "/w/w/x",
  ]);
  assert.deepEqual(
    skillSameList(v, names, first, now)?.rows.map((r) => r.checked),
    [true, false, true],
  );
  // 名单多时「A、B 等 N 个项目里的那份」
  const many = view({
    skill: "x",
    dest: dest({ key: "global" }),
    sameNames: [same(P("a"), "/a"), same(P("b"), "/b"), same(P("c"), "/c")],
  });
  assert.equal(skillSameList(many, names)?.rows[0].label, "a、b 等 3 个项目里的那份");
  // 只有外置盘上的：不出清单
  const disk = view({
    dest: dest({ key: "global" }),
    sameNames: [
      { key: P("v"), label: "v", path: "/v", fate: "otherDisk", checked: false, modified: null },
    ],
  });
  assert.equal(skillSameList(disk, names), null);
  assert.equal(placesText(["a", "b", "c"]), "a、b 等 3 个项目");
});

test("用户级已有同样的一份：不出记号（改用那一份不是冲突），悬停给那一份的路径", () => {
  const existing = view({
    skill: "pdf",
    from: P("notes"),
    dest: dest({
      key: "global",
      method: "useExisting",
      conflict: { type: "same", path: "/h/x/pdf", replaced: [] },
    }),
    agents: [
      reach("Claude Code", [P("notes")], ["global"]),
      reach("Cursor", [P("notes")], ["global"]),
      reach("Codex", [P("notes")], ["global"]),
    ],
  });
  assert.deepEqual(flat(skillScopeMarks(existing, names)), { warn: [], git: [] });
  assert.equal(skillScopeReplaces(existing, "global"), false);
  assert.deepEqual(skillScopeRowTip(existing, "global"), { head: "改用这一份", path: "/h/x/pdf" });
});

test("去处行：外置盘上的灰着、名字后写原因；能选的不写小字；悬停给落点", () => {
  const v = view({
    options: [
      { key: W, label: "w", off: null },
      { key: S, label: "s", off: null },
      { key: P("video-lab"), label: "v", off: "在外置磁盘上，暂不支持" },
    ],
    dest: dest({}),
  });
  // 现在所在的那一项不问这里（#663：照常可选，`ScopeDests` 写 `现在在这里`）
  assert.deepEqual(skillScopeRow(v, W), {});
  assert.deepEqual(skillScopeRow(v, S), {});
  assert.deepEqual(skillScopeRow(v, P("video-lab")), {
    disabledReason: "在外置磁盘上，暂不支持",
    note: "在外置磁盘上，暂不支持",
  });
  assert.deepEqual(skillScopeRow(null, W), {});
  assert.deepEqual(skillScopeRowTip(v, W), {
    head: "原件放到",
    path: "/w/weibo_assistant/.agents/skills/release-notes",
  });
  assert.equal(skillScopeRowTip(v, S), null);
});

test("提示条：成功只接做完才确定的事（同名清单里删的、替换）；都退回了原因直接说；退回不完整说几处、路径进「!」", () => {
  const v = view({
    from: P("data-lab"),
    skill: "sql-helper",
    dest: dest({ key: "global" }),
    sameNames: [
      { key: P("blog"), label: "blog", path: "/b", fate: "same", checked: true, modified: null },
      { key: S, label: "s", path: "/s", fate: "different", checked: false, modified: null },
    ],
  });
  assert.deepEqual(skillScopeToast(v, done(), names), {
    kind: "success",
    sentence: "mcp.scope.toastMove",
    place: "用户级",
    names: ["sql-helper"],
    trail: ["blog 里的那份已删除"],
  });
  const plain = view({ skill: "pdf", dest: dest({ key: P("notes") }) });
  assert.deepEqual(skillScopeToast(plain, done(), names), {
    kind: "success",
    sentence: "mcp.scope.toastMove",
    place: "notes",
    names: ["pdf"],
  });
  const back = skillScopeToast(
    v,
    done({
      report: { entries: [failedEntry("无法暂存，改了将无法撤销")] },
      undoId: null,
      rolledBack: true,
    }),
    names,
  );
  assert.equal(back.kind, "cannot");
  assert.equal(back.sentence, "mcp.scope.toastMoveCannot");
  assert.equal(back.reason, "无法暂存，改了将无法撤销");
  const half = skillScopeToast(
    v,
    done({
      report: { entries: [failedEntry("没有写入权限")] },
      undoId: null,
      rolledBack: false,
      unrestored: ["/w/a/x", "/w/b/x"],
    }),
    names,
  );
  assert.equal(half.kind, "partial");
  assert.equal(half.sentence, "mcp.scope.toastMoveCannot");
  assert.equal(half.reason, "没有写入权限，有 2 处未能退回");
  assert.equal(half.details, "/w/a/x\n/w/b/x");
});

test("English：名单、原因与 git 句；用户级在句中写 the User scope；同名清单", () => {
  setLocale("en");
  try {
    const v = view({
      dest: dest({ repo: "/w/weibo_assistant", commits: true, noFolder: [`${W}::trae`] }),
      agents: [...four, reach("Trae", ["global"], [])],
    });
    assert.deepEqual(flat(skillScopeMarks(v, names)), {
      warn: ["Trae won't be able to use it, because weibo_assistant has no skills folder for it."],
      git: ["It will be added to the weibo_assistant git repo."],
    });
    assert.equal(short(skillScopeMarks(v, names)), "1 agent can't use it");
    // 同名清单：合成的一行按份数分单复数，名单两个用 and、多了「N projects including …」（句中不留半个逗号）
    const same = (...ks: string[]) =>
      ks.map((k) => ({
        key: k,
        label: k,
        path: `/${k}/x`,
        fate: "same" as const,
        checked: true,
        modified: null,
      }));
    const row = (sameNames: ScopeView["sameNames"]) =>
      skillSameList(view({ skill: "x", sameNames }), names)?.rows[0];
    assert.equal(row(same(W))?.label, "The copy in weibo_assistant");
    assert.equal(row(same(W, S))?.label, "The copies in weibo_assistant and sophia-site");
    assert.equal(
      row(same(W, S, P("blog")))?.label,
      "The copies in 3 projects including weibo_assistant and sophia-site",
    );
    assert.equal(
      skillSameList(view({ skill: "x", sameNames: same(W) }), names)?.title,
      "Also in these projects — checked ones will be deleted:",
    );
    const git = skillSameList(
      view({
        skill: "x",
        sameNames: [
          { key: W, label: "w", path: "/w", fate: "inGit", checked: false, modified: null },
        ],
      }),
      names,
    );
    assert.equal(git?.rows[0].note, undefined);
    assert.equal(git?.rows[0].git, "The copy in weibo_assistant is in a git repo.");
    assert.equal(
      skillScopeToast(view({ skill: "pdf", dest: dest({ key: "global" }) }), done(), names).place,
      "the User scope",
    );
  } finally {
    setLocale("zh-Hans");
  }
});

// ===== 要写的那几处被不是 skill 的东西占着（#633）=====

const occ = (
  path: string,
  kind: "folder" | "file" | "link" | "broken",
  column: string | null,
  pointsInto: string | null = null,
) => ({ path, kind, column, pointsInto, tracked: false, modified: null });

test("#633 本例：Claude Code 用户级文件夹里一个不是 skill 的同名文件夹——写明在谁那里、是什么、会怎样，带在访达中显示；墨键替换并移到", () => {
  const v = view({
    skill: "data-analysis",
    from: P("CardBox"),
    dest: dest({
      key: "global",
      conflict: {
        type: "different",
        replaced: [occ("/h/.claude/skills/data-analysis", "folder", "claude-code")],
      },
    }),
  });
  const marks = skillScopeMarks(v, names);
  assert.deepEqual(flat(marks).warn, [
    "Claude Code 的用户级文件夹里已有一个 data-analysis 文件夹（不是 skill），将被替换，原来那个移到废纸篓。",
  ]);
  assert.equal(short(marks), "将替换同名");
  assert.deepEqual(marks.warn[0].reveals, ["/h/.claude/skills/data-analysis"]);
  assert.equal(skillScopeReplaces(v, "global"), true);
});

test("#633 四种占用者：项目里写「sophia-site 的 X 文件夹」，落点写通用仓库；文件、软链接、失效软链接各一句", () => {
  const v = view({
    skill: "data-analysis",
    dest: dest({
      key: S,
      conflict: {
        type: "different",
        replaced: [
          occ("/w/s/.agents/skills/data-analysis", "folder", null),
          occ("/w/s/.claude/skills/data-analysis", "file", `${S}::claude-code`),
          occ("/w/s/.kimi/skills/data-analysis", "link", `${S}::kimi-code`),
          occ("/w/s/.codex/skills/data-analysis", "broken", `${S}::codex`),
        ],
      },
    }),
  });
  assert.deepEqual(flat(skillScopeMarks(v, names)).warn, [
    "sophia-site 的通用仓库里已有一个 data-analysis 文件夹（不是 skill），将被替换，原来那个移到废纸篓。",
    "sophia-site 的 Claude Code 文件夹里已有一个名为 data-analysis 的文件，将被替换，原来那个移到废纸篓。",
    "sophia-site 的 Kimi Code 文件夹里已有一个同名的软链接，指向别处，将被换掉。",
    "sophia-site 的 Codex 文件夹里已有一个同名的失效软链接，将被换掉。",
  ]);
});

test("#633 同时撞两处：指向另一处要替换的文件夹的软链接并进那一条；同名 skill 那一条在前、没有在访达中显示", () => {
  const folder = "/h/.agents/skills/data-analysis";
  const v = view({
    skill: "data-analysis",
    dest: dest({
      key: "global",
      conflict: {
        type: "different",
        replaced: [
          {
            path: "/h/.kimi/skills/data-analysis",
            kind: "skill",
            column: "kimi-code",
            pointsInto: null,
            tracked: false,
            modified: null,
          },
          occ(folder, "folder", null),
          occ("/h/.claude/skills/data-analysis", "link", "claude-code", folder),
        ],
      },
    }),
  });
  const marks = skillScopeMarks(v, names);
  assert.deepEqual(flat(marks).warn, [
    "用户级已有一份内容不同的 data-analysis，将被替换。",
    "用户级的通用仓库里已有一个 data-analysis 文件夹（不是 skill），将被替换，原来那个移到废纸篓；Claude Code 里指向它的软链接也将被换掉。",
  ]);
  assert.deepEqual(marks.warn[0].reveals, [null, folder]);
});

test("#633 做完的提示条：一处照旧「原来那份已替换」，几处写「原来的 N 处已替换」", () => {
  const one = view({
    dest: dest({
      key: "global",
      conflict: {
        type: "different",
        replaced: [occ("/h/.claude/skills/x", "folder", "claude-code")],
      },
    }),
  });
  assert.deepEqual(skillScopeToast(one, done(), names).trail, ["原来那份已替换"]);
  const two = view({
    dest: dest({
      key: "global",
      conflict: {
        type: "different",
        replaced: [
          occ("/h/.agents/skills/x", "folder", null),
          occ("/h/.claude/skills/x", "link", "claude-code"),
        ],
      },
    }),
  });
  assert.deepEqual(skillScopeToast(two, done(), names).trail, ["原来的 2 处已替换"]);
});

test("#633 English 与繁體：位置与是什么的写法", () => {
  const v = view({
    skill: "data-analysis",
    dest: dest({
      key: "global",
      conflict: {
        type: "different",
        replaced: [occ("/h/.claude/skills/data-analysis", "folder", "claude-code")],
      },
    }),
  });
  setLocale("en");
  try {
    assert.deepEqual(flat(skillScopeMarks(v, names)).warn, [
      "There's a folder named data-analysis in Claude Code's folder in the User scope that isn't a skill. It will be replaced, and the old one moved to the Trash.",
    ]);
    setLocale("zh-Hant");
    assert.deepEqual(flat(skillScopeMarks(v, names)).warn, [
      "Claude Code 的使用者層級資料夾裡已有一個 data-analysis 資料夾（不是 skill），將被替換，原來那個移到垃圾桶。",
    ]);
  } finally {
    setLocale("zh-Hans");
  }
});
