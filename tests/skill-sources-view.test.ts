/// 存放位置页（#638）的纯逻辑：`+ 文件夹` 菜单里的范围、停在哪一项、加上 / 加不进来那一窗、开关的读屏名；
/// 节头「自动同步到」与开关的提示框（#640）；配置文件页（#646）的说法、跳过来源自己那家、菜单副行
import assert from "node:assert/strict";
import test from "node:test";
import {
  addFailedToast,
  addedToast,
  addedTrail,
  defaultChoice,
  folderName,
  pickAgent,
  pickFailedToast,
  scopeChoices,
  countText,
  syncBoxTip,
  syncItemSub,
  syncMenuTitle,
  syncTip,
  syncIconId,
  syncNone,
  syncTargetsLabel,
  syncLabel,
  syncSwitchReason,
  syncSwitchTip,
} from "../src/pages/skillSourcesView.ts";

const names: Record<string, string> = {
  global: "用户级",
  "project:/p/CardBox": "CardBox",
  "project:/p/mini": "weibo_mini_program",
};
const keys = Object.keys(names);

test("菜单列全部范围、还没有文件夹的行尾写 `还没有 skill`；还没读回来的不算空", () => {
  const counts = new Map<string, number | null>([
    ["global", 4],
    ["project:/p/CardBox", 1],
    ["project:/p/mini", 0],
  ]);
  assert.deepEqual(
    scopeChoices(keys, (k) => names[k], counts),
    [
      { key: "global", label: "用户级", empty: false },
      { key: "project:/p/CardBox", label: "CardBox", empty: false },
      { key: "project:/p/mini", label: "weibo_mini_program", empty: true },
    ],
  );
  const reading = scopeChoices(keys, (k) => names[k], new Map([["project:/p/mini", null]]));
  assert.ok(reading.every((c) => !c.empty));
});

test("菜单停在进来时表格的范围；不在这一页的（`全部`、项目已隐藏）停在用户级", () => {
  assert.equal(defaultChoice(keys, "project:/p/CardBox"), 1);
  assert.equal(defaultChoice(keys, "global"), 0);
  assert.equal(defaultChoice(keys, "project:/gone"), 0);
});

test("加上了：`已添加 名字 · N 个 skill`；加不进来：名字取文件夹最后一级、原因原样", () => {
  assert.deepEqual(addedToast("team-skills"), {
    tier: "routine",
    kind: "success",
    sentence: "sources.added.done",
    names: ["team-skills"],
  });
  assert.deepEqual(addedTrail(7), ["7 个 skill"]);
  assert.equal(folderName("/Users/me/Downloads/team-skills/"), "team-skills");
  assert.equal(folderName("C:\\Users\\me\\skills"), "skills");
  assert.deepEqual(addFailedToast("empty", "这个文件夹里没有 skill"), {
    tier: "notice",
    kind: "cannot",
    sentence: "sources.add.cannot",
    names: ["empty"],
    reason: "这个文件夹里没有 skill",
  });
});

test("开关的读屏名带生效范围：两节里同名的通用仓库分得开", () => {
  assert.equal(syncLabel("CardBox", "通用仓库"), "CardBox 的通用仓库自动同步");
  assert.notEqual(syncLabel("用户级", "通用仓库"), syncLabel("CardBox", "通用仓库"));
});

const agents = [
  { id: "claude-code", label: "Claude Code", on: true },
  { id: "codex", label: "Codex", on: true },
  { id: "cursor", label: "Cursor", on: false },
];

test("节头的框只画图标，完整名字在提示框与读屏名里；一家都没勾写 `不同步`、不出提示框，这一节的开关停用", () => {
  assert.equal(syncBoxTip(agents), "自动同步到 Claude Code、Codex");
  assert.equal(syncTargetsLabel("CardBox", agents), "CardBox 自动同步到 Claude Code、Codex");
  assert.equal(syncSwitchReason("skill", agents), undefined);
  const none = agents.map((a) => ({ ...a, on: false }));
  assert.equal(syncNone(), "不同步");
  assert.equal(syncBoxTip(none), undefined);
  assert.equal(syncTargetsLabel("用户级", none), "用户级不自动同步");
  assert.equal(syncSwitchReason("skill", none), "先在上面选同步到哪些 agent");
  // 项目里一家 skill 文件夹都还没有：没得选，不叫人去点一个空菜单
  assert.equal(syncSwitchReason("skill", []), "这个项目里还没有哪家 agent 的 skill 文件夹");
});

test("开关的提示框点名文件夹与去向；关着说不会自动链接", () => {
  assert.equal(
    syncSwitchTip("skill", "用户级", "WeiboAPNext", agents, true),
    "WeiboAPNext 里以后新出现的 skill，会自动链接到 Claude Code、Codex。",
  );
  assert.equal(
    syncSwitchTip("skill", "用户级", "通用仓库", agents, false),
    "通用仓库里以后新出现的 skill 不会自动链接。",
  );
});

test("菜单里点一项：只改那一家；改不成说是加上还是去掉", () => {
  assert.deepEqual(
    pickAgent(agents, "cursor", true).map((a) => a.on),
    [true, true, true],
  );
  assert.deepEqual(
    pickAgent(agents, "codex", false).map((a) => a.on),
    [true, false, false],
  );
  assert.deepEqual(pickFailedToast("Cursor", true, "原因"), {
    tier: "notice",
    kind: "cannot",
    sentence: "skills.folderSync.pickOnCannot",
    names: ["Cursor"],
    reason: "原因",
  });
});

test("框与菜单里的图标同 Skills 列头：按目标 id 查列的 agent；查不到时从目标 id 取", () => {
  const known = new Map([["project:/p/CardBox::trae", "trae-cn"]]);
  assert.equal(syncIconId("project:/p/CardBox::trae", known), "trae-cn");
  assert.equal(syncIconId("project:/p/CardBox::claude-code", known), "claude-code");
  assert.equal(syncIconId("codex", known), "codex");
});

test("配置文件页（#646）：节头提示与菜单标题说服务；行上 `N 个服务`；项目里 Claude Code 那一项带副行", () => {
  assert.equal(
    syncTip("MCP"),
    "开着的配置文件里以后新出现的服务，会自动加到这里选的 agent。在某家删除的不再加回。",
  );
  assert.equal(syncMenuTitle("MCP"), "以后新出现的服务同步到");
  assert.equal(syncMenuTitle("skill"), "以后新出现的 skill 同步到");
  assert.equal(countText("MCP", 6), "6 个服务");
  assert.equal(countText("skill", 57), "57 个 skill");
  assert.equal(
    syncItemSub({ id: "claude-code", label: "Claude Code", on: true, local: true }),
    "写入本地配置，不进 git",
  );
  assert.equal(syncItemSub({ id: "codex", label: "Codex", on: true }), undefined);
  assert.equal(syncSwitchReason("MCP", []), "这个项目里还没有哪家 agent 的 MCP 配置文件");
});

test("配置文件页（#646）：开关提示点名范围、配置文件与去向，不含来源自己那家；只勾了自家时那一行停用", () => {
  const mcp = [
    { id: "claude-code", label: "Claude Code", on: true },
    { id: "codex", label: "Codex", on: true },
  ];
  assert.equal(
    syncSwitchTip("MCP", "CardBox", "Claude Code 本地配置", mcp, true, "claude-code"),
    "CardBox 的 Claude Code 本地配置里以后新出现的服务，会自动加到 Codex。",
  );
  assert.equal(
    syncSwitchTip("MCP", "CardBox", "Codex", mcp, false, "codex"),
    "CardBox 的 Codex 里以后新出现的服务不会自动加到别家。",
  );
  assert.equal(syncSwitchReason("MCP", mcp, "codex"), undefined);
  const onlyCodex = [
    { id: "claude-code", label: "Claude Code", on: false },
    { id: "codex", label: "Codex", on: true },
  ];
  assert.equal(
    syncSwitchReason("MCP", onlyCodex, "codex"),
    "这里只勾了 Codex 自己，没有别家可同步",
  );
  assert.equal(syncSwitchReason("MCP", onlyCodex, "claude-code"), undefined);
  // 一家都没勾：同存放位置页，全部停用
  assert.equal(
    syncSwitchReason(
      "MCP",
      onlyCodex.map((a) => ({ ...a, on: false })),
      "codex",
    ),
    "先在上面选同步到哪些 agent",
  );
});
