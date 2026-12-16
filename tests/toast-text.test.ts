import assert from "node:assert/strict";
import test from "node:test";
import {
  clearFailedLine,
  linksFailedLine,
  splitFailedLine,
  toastFor,
  type ToastText,
} from "../src/toastText.ts";
import { sentenceSaid } from "./copy.ts";

/// 整句读出来（图标组写 `[图]`、名字写 `名字`）：断言的是提示条上真会读到的那一句
const said = (text: ToastText) => {
  assert.ok(text.sentence, "toastFor 给的是整句");
  return sentenceSaid(text.sentence);
};

const cc = { id: "claude-code", name: "Claude Code" };
const codex = { id: "codex", name: "Codex" };

test("例行成功：动词与键一致，走 routine 一行字，名字与图标去重保序", () => {
  const t = toastFor("write", {
    done: [
      { name: "excalidraw", agent: codex },
      { name: "notion", agent: codex },
      { name: "excalidraw", agent: cc },
    ],
  });
  assert.equal(t.tier, "routine");
  assert.equal(t.kind, "success");
  assert.equal(said(t), "加到 [图] 名字");
  assert.deepEqual(t.names, ["excalidraw", "notion"]);
  assert.deepEqual(
    t.agents.map((a) => a.id),
    ["codex", "claude-code"],
  );
  // 动词带方向：加到 [图标] 名字 / 从 [图标] 移除 名字（一整句，图标与名字由 Toast 嵌进去）
  const off = toastFor("unlink", { done: [{ name: "x" }] });
  assert.equal(said(off), "从 [图] 移除 名字");
  const on = toastFor("link", { done: [{ name: "x" }] });
  assert.equal(said(on), "加到 [图] 名字");
});

test("图标组里同一品牌出现两个产品时各挂角标（#500）；只出现一个时原样", () => {
  const desktop = { id: "claude-desktop", name: "Claude Desktop" };
  const both = toastFor("write", {
    done: [
      { name: "context7", agent: cc },
      { name: "context7", agent: desktop },
      { name: "context7", agent: codex },
    ],
  });
  assert.deepEqual(both.agents, [
    { ...cc, badge: "terminal" },
    { ...desktop, badge: "monitor" },
    codex,
  ]);
  const one = toastFor("write", { done: [{ name: "context7", agent: cc }] });
  assert.deepEqual(one.agents, [cc]);
  // 没做成的那一组同一个规矩
  const failed = toastFor("link", {
    done: [],
    failed: [
      { name: "pdf", agent: { id: "trae", name: "Trae" }, reason: "x" },
      { name: "pdf", agent: { id: "trae-cn", name: "Trae CN" }, reason: "x" },
    ],
  });
  assert.deepEqual(failed.agents, [
    { id: "trae", name: "Trae", badge: "globe" },
    { id: "trae-cn", name: "Trae CN" },
  ]);
});

test("单格例行一行省名字：行里已写着对象，只写动词 + agent 图标", () => {
  const on = toastFor("link", { done: [{ name: "docx", agent: codex }], omitNames: true });
  assert.deepEqual(on.names, []);
  assert.equal(said(on), "加到 [图]");
  assert.deepEqual(on.agents, [codex]);
  const off = toastFor("unlink", { done: [{ name: "docx", agent: codex }], omitNames: true });
  assert.equal(said(off), "从 [图] 移除");
  assert.deepEqual(off.names, []);
  assert.deepEqual(
    toastFor("write", { done: [{ name: "notion", agent: cc }], omitNames: true }).names,
    [],
  );
});

test("全部没成：黑窗 + 否定动词 + 一句原因（失败里写「加到」会被读成已加上）", () => {
  const t = toastFor("link", {
    done: [],
    failed: [{ name: "defuddle", agent: codex, reason: "无法写入 Codex 的 skills 目录" }],
  });
  assert.equal(t.tier, "notice");
  assert.equal(t.kind, "cannot");
  assert.equal(said(t), "名字 加到 [图] 失败");
  assert.equal(
    said(toastFor("unlink", { done: [], failed: [{ name: "x", reason: "r" }] })),
    "名字 从 [图] 移除失败",
  );
  assert.equal(t.reason, "无法写入 Codex 的 skills 目录");
  assert.deepEqual(t.names, ["defuddle"]);
});

test("部分失败：黑窗 + 肯定动词 + 读数 + 第一条原因", () => {
  const t = toastFor("write", {
    done: [{ name: "a" }, { name: "b" }],
    failed: [{ name: "c", reason: "读不出来" }],
  });
  assert.equal(t.tier, "notice");
  assert.equal(t.kind, "partial");
  assert.equal(said(t), "加到 [图] 名字");
  assert.deepEqual(t.tally, { done: 2, failed: 1 });
  assert.equal(t.reason, "读不出来");
  // skill 的部分失败汇总用不带方向的动词：加上 2 ✓ · 1 ⊘
  const mixed = toastFor("link", {
    done: [{ name: "a" }, { name: "b" }],
    failed: [{ name: "c", reason: "r" }],
  });
  assert.equal(said(mixed), "加上 [图] 名字");
});

test("所有成功都是例行一行（含只留这份、自动规则）；黑窗只给失败。只留这份把来源拼进名字", () => {
  const keep = toastFor("keepThis", { done: [{ name: "defuddle" }], keepLabel: "通用仓库" });
  assert.equal(keep.tier, "routine");
  assert.equal(said(keep), "只留 名字");
  assert.deepEqual(keep.names, ["通用仓库的 defuddle"]);
  assert.equal(toastFor("autoLink", { done: [{ name: "x" }] }).tier, "routine");
  assert.equal(toastFor("autoWrite", { done: [{ name: "x" }] }).tier, "routine");
  // 失败照旧黑窗
  const failed = [{ name: "x", reason: "r" }];
  assert.equal(toastFor("keepThis", { done: [], failed }).tier, "notice");
  assert.equal(toastFor("autoLink", { done: [{ name: "y" }], failed }).tier, "notice");
  assert.equal(said(toastFor("autoLink", { done: [{ name: "x" }] })), "自动加到 [图] 名字");
  assert.equal(said(toastFor("autoWrite", { done: [{ name: "x" }] })), "自动加到 [图] 名字");
});

test("只留这份的确认框：标题问留哪份；正文只说原来用另一份的 agent 将改用留下的，不说链接条数；没有要改用的就不写正文", async () => {
  const { keepThisConfirm } = await import("../src/toastText.ts");
  const base = {
    kept: { name: "通用仓库", seg: "", path: "/Users/jia/.agents/skills/defuddle" },
    other: { name: "WeiboAP", seg: "", path: "/Users/jia/WeiboAP/skills/defuddle" },
    skill: "defuddle",
  };
  const t = keepThisConfirm({ ...base, relinked: 3 });
  assert.equal(t.title, "只留通用仓库的 defuddle？");
  assert.equal(t.body, "原来使用 WeiboAP 那份的 agent 将改用留下的这一份。");
  assert.doesNotMatch(t.body, /链接|废纸篓|3/);
  assert.equal(keepThisConfirm({ ...base, relinked: 0 }).body, "");
});

test("只留这份的确认框：标题下两行写两份的完整路径，主目录写 ~，不截断", async () => {
  const { keepThisConfirm } = await import("../src/toastText.ts");
  const { setHome } = await import("../src/pathText.ts");
  setHome("/Users/jia");
  const long = `/Users/jia/${"very-long-folder/".repeat(8)}skills/defuddle`;
  const t = keepThisConfirm({
    kept: { name: "通用仓库", seg: "", path: "/Users/jia/.agents/skills/defuddle" },
    other: { name: "WeiboAP", seg: "", path: long },
    skill: "defuddle",
    relinked: 0,
  });
  assert.deepEqual(t.paths, [
    { label: "留下", path: "~/.agents/skills/defuddle" },
    { label: "移到废纸篓", path: `~/${"very-long-folder/".repeat(8)}skills/defuddle` },
  ]);
  setHome(null);
});

test("只留这份的确认框：同名来源在标题和后果句里用区分片段", async () => {
  const { keepThisConfirm } = await import("../src/toastText.ts");
  const t = keepThisConfirm({
    kept: { name: "ego lite", seg: "0.5.1.11", path: "/e/0.5.1.11/skills/ego-browser" },
    other: { name: "ego lite", seg: "0.5.0.32", path: "/e/0.5.0.32/skills/ego-browser" },
    skill: "ego-browser",
    relinked: 2,
  });
  assert.equal(t.title, "只留 ego lite · 0.5.1.11 的 ego-browser？");
  assert.equal(t.body, "原来使用 ego lite · 0.5.0.32 那份的 agent 将改用留下的这一份。");
});

test("拆开的确认框：标题问拆哪个 agent 的 skills 文件夹，正文说后果", async () => {
  const { splitConfirm } = await import("../src/toastText.ts");
  assert.deepEqual(splitConfirm("Codex"), {
    title: "拆开 Codex 的 skills 文件夹？",
    body: "把软链接换成真文件夹，里面的内容原样复制过来",
  });
});

test("拆开成功：例行一行 `拆开 [Codex] 的 skills 文件夹`，走 routine，不带撤销（拆开不是可逆的开关）", () => {
  const t = toastFor("split", { done: [{ name: "的 skills 文件夹", agent: codex }] });
  assert.equal(t.tier, "routine");
  assert.equal(t.kind, "success");
  assert.equal(said(t), "拆开 [图] 名字");
  assert.deepEqual(t.names, ["的 skills 文件夹"]);
  assert.deepEqual(
    t.agents.map((a) => a.id),
    ["codex"],
  );
  // 全部没成是自己的一句：名字在前，句尾「失败」
  assert.equal(
    said(toastFor("split", { done: [], failed: [{ name: "x", reason: "r" }] })),
    "名字 拆开 [图] 失败",
  );
});

// ---- 删除原件（DESIGN「删除原件」，2026-09-25） ----

test("点原件格的确认框（#481）：正文一句原因 + 后果，原因只两种说法；两种都有合成一句；不写路径、git、撤销", async () => {
  const { deleteCellConfirm } = await import("../src/toastText.ts");
  const read = deleteCellConfirm({
    skill: "release-notes",
    agent: "Claude Code",
    alsoRead: ["Cursor", "OpenCode"],
    linkHere: [],
  });
  assert.equal(read.title, "删除 release-notes？");
  assert.equal(read.body, "Cursor 和 OpenCode 也读取这个文件夹，删除后将无法使用它。");
  assert.equal(read.choices, undefined, "不能只从这里删时没有单选");
  const link = deleteCellConfirm({
    skill: "release-notes",
    agent: "Claude Code",
    alsoRead: [],
    linkHere: ["Codex"],
  });
  assert.equal(link.body, "Codex 的软链接指向这里，删除后将无法使用它。");
  const both = deleteCellConfirm({
    skill: "release-notes",
    agent: "Claude Code",
    alsoRead: ["Cursor", "OpenCode"],
    linkHere: ["Codex"],
  });
  assert.equal(
    both.body,
    "Cursor 和 OpenCode 也读取这个文件夹，Codex 的软链接指向这里，删除后都将无法使用它。",
  );
  // 名单至多两家，再多写「等 N 个」
  const many = deleteCellConfirm({
    skill: "brainstorming",
    agent: "Cursor",
    alsoRead: ["Codex", "Cline", "Gemini CLI"],
    linkHere: ["Claude Code", "Trae", "WorkBuddy"],
  });
  assert.equal(
    many.body,
    "Codex、Cline 等 3 个 agent 也读取这个文件夹，Claude Code、Trae 等 3 个 agent 的软链接指向这里，删除后都将无法使用它。",
  );
  for (const text of [read.body, link.body, both.body, many.body])
    assert.doesNotMatch(text, /git|撤销|废纸篓|~\/|\.agents\/skills/);
});

test("点原件格的确认框（#481）：能只从这里删时两个单选，名字 + 灰字后果；会开始能用它的接在后面，多于两家写等 N 个", async () => {
  const { deleteCellConfirm } = await import("../src/toastText.ts");
  const text = deleteCellConfirm({
    skill: "release-notes",
    agent: "Claude Code",
    alsoRead: ["Cursor"],
    linkHere: ["Codex"],
    only: { gained: ["Cline", "Gemini CLI"], share: false },
  });
  assert.deepEqual(text.choices, {
    all: { label: "全部删除", text: "Claude Code 和这些 agent 都将无法使用它。" },
    only: {
      label: "只从 Claude Code 删除",
      text: "原件会移到通用仓库（.agents），这些 agent 仍可使用；Cline 和 Gemini CLI 也将可以使用它。",
    },
  });
  const none = deleteCellConfirm({
    skill: "x",
    agent: "Claude Code",
    alsoRead: ["Cursor"],
    linkHere: [],
    only: { gained: [], share: false },
  });
  assert.equal(none.choices?.only.text, "原件会移到通用仓库（.agents），这些 agent 仍可使用。");
  const lots = deleteCellConfirm({
    skill: "x",
    agent: "Claude Code",
    alsoRead: ["Cursor"],
    linkHere: [],
    only: { gained: ["Cline", "Gemini CLI", "Amp"], share: false },
  });
  assert.equal(
    lots.choices?.only.text,
    "原件会移到通用仓库（.agents），这些 agent 仍可使用；Cline、Gemini CLI 等 3 个 agent 也将可以使用它。",
  );
  const shared = deleteCellConfirm({
    skill: "x",
    agent: "Claude Code",
    alsoRead: [],
    linkHere: ["Trae"],
    only: { gained: [], share: true },
  });
  assert.equal(
    shared.choices?.only.text,
    "通用仓库（.agents）里已有同样的一份，这些 agent 将改用那一份。",
  );
});

test("点原件格的确认框（#481 拍板 A）：别处有内容不同的同名原件时说谁会改用它；在通用仓库写（.agents），别处写那处的名字；与原因句各一句", async () => {
  const { deleteCellConfirm } = await import("../src/toastText.ts");
  const store = deleteCellConfirm({
    skill: "pdf",
    agent: "Claude Code",
    alsoRead: [],
    linkHere: [],
    switchTo: { agents: ["Claude Code", "Codex"] },
  });
  assert.equal(
    store.body,
    "Claude Code 和 Codex 将改用通用仓库（.agents）里另一份内容不同的 pdf。",
  );
  assert.equal(store.note, undefined);
  const at = deleteCellConfirm({
    skill: "pdf",
    agent: "Codex",
    alsoRead: [],
    linkHere: [],
    switchTo: { agents: ["Codex", "Cursor", "Trae"], place: "Claude Code" },
  });
  assert.equal(at.body, "Codex、Cursor 等 3 个 agent 将改用 Claude Code 中另一份内容不同的 pdf。");
  const both = deleteCellConfirm({
    skill: "pdf",
    agent: "Claude Code",
    alsoRead: ["Cursor"],
    linkHere: [],
    switchTo: { agents: ["Codex"] },
  });
  assert.equal(both.body, "Cursor 也读取这个文件夹，删除后将无法使用它。");
  assert.equal(both.note, "Codex 将改用通用仓库（.agents）里另一份内容不同的 pdf。");
});

test("点原件格的确认框英文：软链接原因写 have / has symlinks pointing here；会开始能用它的多于两家是整句，不在片段里拼标点", async () => {
  const { setLocale } = await import("../src/i18n.ts");
  const { deleteCellConfirm } = await import("../src/toastText.ts");
  setLocale("en");
  try {
    const one = deleteCellConfirm({
      skill: "x",
      agent: "Claude Code",
      alsoRead: [],
      linkHere: ["Codex"],
    });
    assert.equal(
      one.body,
      "Codex has a symlink pointing here, so that agent won't be able to use it after it's deleted.",
    );
    const two = deleteCellConfirm({
      skill: "x",
      agent: "Claude Code",
      alsoRead: [],
      linkHere: ["Codex", "Trae"],
    });
    assert.match(two.body, /^Codex and Trae have symlinks pointing here, so those agents/);
    const gains = deleteCellConfirm({
      skill: "x",
      agent: "Claude Code",
      alsoRead: ["Cursor"],
      linkHere: [],
      only: { gained: ["Cline", "Gemini CLI", "Amp"], share: false },
    });
    assert.equal(
      gains.choices?.only.text,
      "The original moves to the shared folder (.agents), and these agents can still use it. 3 agents, including Cline and Gemini CLI, will be able to use it too.",
    );
    const sw = deleteCellConfirm({
      skill: "pdf",
      agent: "Claude Code",
      alsoRead: [],
      linkHere: [],
      switchTo: { agents: ["Codex"] },
    });
    assert.equal(sw.body, "Codex will switch to a different pdf in the shared folder (.agents).");
  } finally {
    setLocale("zh-Hans");
  }
});
test("删完原件的提示条：只从某个 agent 删除时说从哪删的（带图标），其余照旧", async () => {
  const { deletedOriginalToast } = await import("../src/toastText.ts");
  const from = deletedOriginalToast("pdf", true, { id: "claude-code", name: "Claude Code" });
  assert.equal(from.sentence, "toast.line.deleteOriginal.successFrom");
  assert.deepEqual(from.agents, [{ id: "claude-code", name: "Claude Code" }]);
  const all = deletedOriginalToast("pdf", true);
  assert.equal(all.sentence, "toast.line.deleteOriginal.success");
  assert.deepEqual(all.agents, []);
});

// #487：移除一条链接会让别的 agent 一起失去它时的确认：名单至多两家，再多写「等 N 个」；不写路径
test("移除链接的确认句：带上原因（也读取这个文件夹）、只列会失去它的（产品名），至多两家 + 等 N 个；不写路径", async () => {
  const { unlinkSharedConfirm } = await import("../src/toastText.ts");
  const one = unlinkSharedConfirm("pdf", "Cursor", ["Claude Code"]);
  assert.equal(one.title, "从 Cursor 移除 pdf？");
  assert.equal(one.body, "Claude Code 也读取这个文件夹，移除后将无法使用它。");
  assert.equal(
    unlinkSharedConfirm("pdf", "Claude", ["Cursor", "OpenCode"]).body,
    "Cursor 和 OpenCode 也读取这个文件夹，移除后将无法使用它。",
  );
  assert.equal(
    unlinkSharedConfirm("pdf", "Claude", ["Cursor", "OpenCode", "Amp"]).body,
    "Cursor、OpenCode 等 3 个 agent 也读取这个文件夹，移除后将无法使用它。",
  );
  // 不写路径
  for (const losers of [["Cursor"], ["Cursor", "OpenCode", "Amp"]])
    assert.doesNotMatch(unlinkSharedConfirm("pdf", "Claude", losers).body, /~|\//);
});

test("删除 skill 原件：能撤销时一行 ✓ 已删除（撤销键由调用方挂）；进了废纸篓才说在废纸篓里", async () => {
  const { deletedOriginalToast } = await import("../src/toastText.ts");
  const held = deletedOriginalToast("defuddle", true);
  assert.equal(held.tier, "routine");
  assert.equal(held.kind, "success");
  assert.equal(said(held), "已删除 名字");
  assert.deepEqual(held.names, ["defuddle"]);
  assert.equal(held.reason, undefined);
  assert.equal(deletedOriginalToast("defuddle").reason, "在废纸篓里");
});

test("撤销删原件：全回来 ✓ 已恢复；链接没回来是部分失败；原件没放回是做不成", async () => {
  const { restoredOriginalToast } = await import("../src/toastText.ts");
  const ok = restoredOriginalToast("defuddle", { bodyBack: true, failed: [] });
  assert.equal(ok.kind, "success");
  assert.equal(said(ok), "已恢复 名字");
  const part = restoredOriginalToast("defuddle", {
    bodyBack: true,
    failed: ["链接之后又被改过，未还原"],
  });
  assert.equal(part.kind, "partial");
  assert.equal(part.reason, "1 个 agent 恢复失败 · 链接之后又被改过，未还原");
  const no = restoredOriginalToast("defuddle", {
    bodyBack: false,
    failed: ["原处已经有同名的东西，没有放回"],
  });
  assert.equal(no.kind, "cannot");
  assert.equal(said(no), "名字 恢复失败");
  assert.equal(no.reason, "原处已经有同名的东西，没有放回");
});

/// DESIGN「删除原件」MCP：点任何一格 ● 都先确认，正文说后果（不能再用 + 别处怎样 / 会从列表里移除）
test("点 MCP ● 的确认框：说后果——别的 agent 里有同名的不受影响、没有就说会从列表里移除；不写配置路径、不写可以撤销", async () => {
  const { deleteMcpOriginalConfirm, deletedMcpOriginalToast } = await import("../src/toastText.ts");
  const { setHome } = await import("../src/pathText.ts");
  setHome("/Users/jia");
  const codexDel = deleteMcpOriginalConfirm({
    agent: "Codex",
    name: "weibo-search",
    others: ["Claude Code"],
  });
  assert.equal(codexDel.title, "从 Codex 删除 weibo-search？");
  assert.equal(codexDel.body, "删除后 Codex 不能再用它；Claude Code 里的那份不受影响");
  assert.equal("paths" in codexDel, false);
  const local = deleteMcpOriginalConfirm({
    agent: "Claude Code local",
    name: "weibo-search",
    others: [],
  });
  assert.equal(local.title, "从 Claude Code local 删除 weibo-search？");
  assert.equal(local.body, "删除后 Claude Code local 不能再用它，这个 MCP 也会从列表里移除");
  setHome(null);
  // 删完：`✓ 已从 [Codex] 删除 weibo-search`（撤销由调用方给，一律给）
  const t = deletedMcpOriginalToast("weibo-search", codex);
  assert.equal(t.tier, "routine");
  assert.equal(t.kind, "success");
  assert.equal(said(t), "已从 [图] 删除 名字");
  assert.deepEqual(t.names, ["weibo-search"]);
  assert.deepEqual(t.agents, [codex]);
});

/// DESIGN「表格」MCP 条「选择行」：全有（●）时按下确认一次，标题带数量，正文先列名字再说后果
test("选择行批量删除的确认框：标题 `从 Codex 删除 3 个 MCP？`，正文先列名字，后果同单格", async () => {
  const { deleteMcpBatchConfirm } = await import("../src/toastText.ts");
  const { setHome } = await import("../src/pathText.ts");
  setHome("/Users/jia");
  const some = deleteMcpBatchConfirm({
    agents: ["Codex"],
    names: ["weibo-search", "notion", "fmt"],
    others: ["Claude Code"],
    leaving: 1,
  });
  assert.equal(some.title, "从 Codex 删除 3 个 MCP？");
  assert.equal(
    some.body,
    "weibo-search、notion、fmt。删除后 Codex 不能再用它们；其中 1 个会从列表里移除；Claude Code 里的同名定义不受影响",
  );
  assert.equal("paths" in some, false);
  // 「所有位置」：几个 agent 一起写；别处都没有了
  const all = deleteMcpBatchConfirm({
    agents: ["Codex", "Claude Code local"],
    names: ["notion", "fmt"],
    others: [],
    leaving: 2,
  });
  assert.equal(all.title, "从 Codex、Claude Code local 删除 2 个 MCP？");
  assert.equal(
    all.body,
    "notion、fmt。删除后 Codex、Claude Code local 不能再用它们，这些 MCP 也会从列表里移除",
  );
  setHome(null);
  // 名字太多：列前 12 个，其余写 `等 N 个`（标题已有总数）
  const many = deleteMcpBatchConfirm({
    agents: ["Codex"],
    names: Array.from({ length: 14 }, (_, i) => `m${i + 1}`),
    others: [],
    paths: [],
  });
  assert.equal(many.title, "从 Codex 删除 14 个 MCP？");
  assert.ok(many.body.startsWith("m1、m2、m3、m4、m5、m6、m7、m8、m9、m10、m11、m12 等 14 个。"));
});

test("批量删除的结果：`✓ 已从 [Codex] 删除`（调用方写数量、给撤销）；全没删掉是 `从 [Codex] 删除失败`；部分失败带计数", async () => {
  const { toastFor, batchBusyText } = await import("../src/toastText.ts");
  const ok = toastFor("delete", {
    done: [
      { name: "notion", agent: codex },
      { name: "fmt", agent: codex },
    ],
  });
  assert.equal(ok.tier, "routine");
  assert.equal(ok.kind, "success");
  assert.equal(said(ok), "已从 [图] 删除 名字");
  assert.deepEqual(ok.agents, [codex]);
  const none = toastFor("delete", {
    done: [],
    failed: [{ name: "fmt", agent: codex, reason: "这一项的写法无法安全地单独拿掉，没有改动" }],
  });
  assert.equal(none.kind, "cannot");
  assert.equal(said(none), "名字 从 [图] 删除失败");
  const partial = toastFor("delete", {
    done: [{ name: "notion", agent: codex }],
    failed: [{ name: "fmt", agent: codex, reason: "配置在预览后发生变化" }],
  });
  assert.equal(partial.kind, "partial");
  assert.equal(said(partial), "删除 [图] 名字");
  assert.deepEqual(partial.tally, { done: 1, failed: 1 });
  assert.equal(batchBusyText("delete", "Codex"), "正在从 Codex 删除");
});

test("没处理好的链接：有原因接 ` · 原因`，原因为空只写主句", () => {
  assert.equal(linksFailedLine("relink", 2, "磁盘满了"), "2 个 agent 改用另一份失败 · 磁盘满了");
  assert.equal(linksFailedLine("relink", 2, ""), "2 个 agent 改用另一份失败");
  assert.equal(linksFailedLine("clear", 1, ""), "1 个 agent 中的入口清除失败");
  assert.equal(linksFailedLine("trashClear", 1, ""), "已移到废纸篓，1 个 agent 中的入口清除失败");
  assert.equal(
    linksFailedLine("trashRelink", 3, "没有权限"),
    "已移到废纸篓，3 个 agent 改用另一份失败 · 没有权限",
  );
  assert.equal(clearFailedLine("没有权限"), "清除失败：没有权限");
  assert.equal(clearFailedLine(""), "清除失败");
});

test("拆开没做成：有原因接原因，原因为空只写主句", () => {
  assert.equal(splitFailedLine(0, 1, ""), "拆开失败");
  assert.equal(splitFailedLine(0, 1, "没有权限"), "拆开失败 · 没有权限");
  assert.equal(splitFailedLine(2, 1, ""), "已拆开，1 个 skill 复制失败");
  assert.equal(splitFailedLine(2, 1, "磁盘满了"), "已拆开，1 个 skill 复制失败 · 磁盘满了");
});
