/// 修改生效范围确认框两页共用的纯逻辑（#498 第二版画板）：一层去处列表排哪几项、墨键上写什么
import assert from "node:assert/strict";
import test from "node:test";
import { setLocale } from "../src/i18n.ts";
import {
  asSentence,
  blockedNote,
  cantMoveShort,
  markLabels,
  markSteps,
  placeInSentence,
  planFailure,
  scopeConfirmLabel,
  scopeConfirmReason,
  scopeDest,
  scopeDestList,
} from "../src/scopeDialogView.ts";

setLocale("zh-Hans");

const p = (name: string) => ({ key: `project:/w/${name}`, label: name });
const recent = ["CardBox", "weibo_assistant", "sophia-site", "notes", "acme-web", "data-lab"].map(
  p,
);
const sorted = [...recent, p("blog"), p("video-lab")];

const FOLDED = { open: false, kept: null };
const OPEN = { open: true, kept: null };

test("去处列表：用户级在最前，再是现在所在的项目、最近活跃的 3 个；其余收着，拉开后接在后面", () => {
  const fromUser = scopeDestList({ recent, sorted }, "global", "用户级", "global", FOLDED);
  assert.deepEqual(
    fromUser.list.map((r) => r.label),
    ["所有项目（用户级）", "CardBox", "weibo_assistant", "sophia-site"],
  );
  assert.equal(fromUser.key, "more");
  // 藏着的按列表顺序：拉开后焦点落到第一个
  assert.deepEqual(
    fromUser.hidden.map((r) => r.label),
    ["notes", "acme-web", "data-lab", "blog", "video-lab"],
  );
  const open = scopeDestList({ recent, sorted }, "global", "用户级", "global", OPEN);
  assert.deepEqual(
    open.list.slice(4).map((r) => r.label),
    ["notes", "acme-web", "data-lab", "blog", "video-lab"],
  );
  assert.deepEqual(open.hidden, []);
  assert.equal(open.key, "less");
  // 项目的行：现在所在的紧跟用户级（不算在 3 个里）
  const fromData = scopeDestList(
    { recent, sorted },
    "project:/w/data-lab",
    "data-lab",
    "project:/w/data-lab",
    FOLDED,
  );
  assert.deepEqual(
    fromData.list.map((r) => r.label),
    ["所有项目（用户级）", "data-lab", "CardBox", "weibo_assistant", "sophia-site"],
  );
  // 现在所在的项目不在名单里（没勾着显示）也列出来，用表里的名字
  const hidden = scopeDestList(
    { recent: [], sorted: [] },
    "project:/x/y",
    "y",
    "project:/x/y",
    FOLDED,
  );
  assert.deepEqual(
    hidden.list.map((r) => r.label),
    ["所有项目（用户级）", "y"],
  );
  assert.equal(hidden.key, null);
});

test("去处列表收起时选中的不藏；之后改选别的它也不藏回去；藏不到 2 个就都列出、不出那一句", () => {
  const blog = "project:/w/blog";
  // 拉开后选了后半段的 blog，再收起：blog 留着，其余 4 个藏
  const kept = scopeDestList({ recent, sorted }, "global", "用户级", blog, {
    open: false,
    kept: blog,
  });
  assert.deepEqual(
    kept.list.map((r) => r.label),
    ["所有项目（用户级）", "CardBox", "weibo_assistant", "sophia-site", "blog"],
  );
  assert.equal(kept.hidden.length, 4);
  assert.equal(kept.key, "more");
  // 收起后又改选了上面的一项：blog 照样显示（记在收起那一刻）
  const moved = scopeDestList({ recent, sorted }, "global", "用户级", "global", {
    open: false,
    kept: blog,
  });
  assert.ok(moved.list.some((r) => r.key === blog));
  // 只多 1 个：不截，也不写「其余 1 个」
  const four = sorted.slice(0, 4);
  const one = scopeDestList({ recent, sorted: four }, "global", "用户级", "global", FOLDED);
  assert.equal(one.list.length, 1 + 4);
  assert.equal(one.key, null);
  // 拉开着、选中的是后半段的一个，收起后只剩 1 个能藏：不出 `收起`
  const five = sorted.slice(0, 5);
  const tail = "project:/w/acme-web";
  const open = scopeDestList({ recent, sorted: five }, "global", "用户级", tail, OPEN);
  assert.equal(open.key, null);
  const head = scopeDestList({ recent, sorted: five }, "global", "用户级", "global", OPEN);
  assert.equal(head.key, "less");
});

test("墨键能不能按：选着现在所在的那一项说先选一个别的；去不了说原因；影响没查完说正在查看", () => {
  assert.equal(scopeDest("global", "global"), null);
  assert.equal(scopeDest("project:/w/notes", "global"), "project:/w/notes");
  assert.equal(scopeConfirmReason(null, null, false), "先选一个别的生效范围");
  assert.equal(
    scopeConfirmReason("project:/w/notes", "已有同名的 filesystem", false),
    "已有同名的 filesystem",
  );
  assert.equal(scopeConfirmReason("project:/w/notes", null, true), "正在查看影响");
  assert.equal(scopeConfirmReason("project:/w/notes", null, false), undefined);
  setLocale("en");
  try {
    assert.equal(scopeConfirmReason(null, null, false), "Pick a different scope first");
  } finally {
    setLocale("zh-Hans");
  }
});

test("墨键：没选写移动；选了写移到 X，内容不同写替换并移到 X；句中的用户级", () => {
  assert.equal(scopeConfirmLabel(null, false), "移动");
  assert.equal(scopeConfirmLabel("notes", false), "移到 notes");
  assert.equal(scopeConfirmLabel("sophia-site", true), "替换并移到 sophia-site");
  assert.equal(placeInSentence("global", "用户级"), "用户级");
  assert.equal(placeInSentence("project:/w/notes", "notes"), "notes");
  setLocale("en");
  try {
    assert.equal(placeInSentence("global", "User"), "the User scope");
    assert.equal(scopeConfirmLabel("notes", false), "Move to notes");
    assert.equal(asSentence("Pick a scope first"), "Pick a scope first.");
  } finally {
    setLocale("zh-Hans");
  }
  assert.equal(asSentence("在外置磁盘上，暂不支持"), "在外置磁盘上，暂不支持。");
  assert.equal(asSentence("它会随 weibo 仓库提交。"), "它会随 weibo 仓库提交。");
});

test("记号旁的短词：一件写它自己的（放不下换更短的写法）；几件取第一件 + 等 N 项", () => {
  const replace = { short: "将替换同名", lines: ["…将被替换。"] };
  const lost = { short: "3 个 agent 将无法使用", lines: ["…将无法使用它。"] };
  assert.deepEqual(markLabels([]), []);
  assert.deepEqual(markLabels([replace]), ["将替换同名"]);
  assert.deepEqual(markLabels([replace, lost]), ["将替换同名等 2 项"]);
  const blocked = blockedNote("确认之后情况有变，未改动，请重新打开再试", "sophia-site");
  assert.deepEqual(markLabels([blocked]), [
    "确认之后情况有变，未改动，请重新打开再试",
    "无法移到 sophia-site",
  ]);
  assert.deepEqual(blocked.lines, ["确认之后情况有变，未改动，请重新打开再试。"]);
  assert.equal(cantMoveShort(["Codex"]), "Codex 无法移动");
  assert.equal(
    cantMoveShort(["Claude Desktop", "Codex", "Cursor"]),
    "Claude Desktop 等 3 个无法移动",
  );
});

test("「!」旁的短词放不下时依次收：换更短的写法，最后只留图标（git 记号不带短词）", () => {
  assert.deepEqual(markSteps(["将替换同名"]), ["将替换同名", null]);
  assert.deepEqual(markSteps(["很长的原因句", "无法移到 X"]), ["很长的原因句", "无法移到 X", null]);
  assert.deepEqual(markSteps([]), [null]);
});

test("计划问不出来（出错要给出口）：给人看的原因句直接进「!」；说不清的内部错误短词说读取哪里出错、原文进详情", () => {
  // [invalid]：core 的一句（生效范围已经不在、确认之后情况有变……）
  const said = planFailure("[invalid] 这个生效范围已经不在了，请刷新", "sophia-site");
  assert.equal(said.blocked, "这个生效范围已经不在了，请刷新");
  assert.equal(said.marks.fault, undefined);
  assert.deepEqual(markLabels(said.marks.warn), [
    "这个生效范围已经不在了，请刷新",
    "无法移到 sophia-site",
  ]);
  assert.deepEqual(said.marks.warn[0].lines, ["这个生效范围已经不在了，请刷新。"]);
  // 没有前缀的（core 直接给的一句）同上
  assert.equal(
    planFailure("还没有选要改到哪个生效范围", "notes").blocked,
    "还没有选要改到哪个生效范围",
  );
  // [internal] + [detail]：短词 读取 X 时出错，原文给详情；不再有泛泛的「无法查看这次修改的影响」
  const inner = planFailure(
    "[internal] Sophia 的数据读取失败\n[detail] Permission denied (os error 13)",
    "sophia-site",
  );
  assert.equal(inner.blocked, "读取 sophia-site 时出错");
  assert.deepEqual(inner.marks.warn, []);
  assert.deepEqual(inner.marks.fault, {
    short: "读取 sophia-site 时出错",
    compact: "读取时出错",
    detail: "Permission denied (os error 13)",
  });
  setLocale("en");
  try {
    assert.equal(
      planFailure("[internal] x\n[detail] y", "notes").marks.fault?.short,
      "Couldn't read notes",
    );
    assert.deepEqual(markLabels([blockedNote("Gone", "notes")]), ["Gone", "Can't move to notes"]);
    assert.equal(cantMoveShort(["Codex", "Cursor"]), "2 can't be moved, incl. Codex");
  } finally {
    setLocale("zh-Hans");
  }
});
