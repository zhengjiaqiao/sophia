import assert from "node:assert/strict";
import test from "node:test";
import {
  afterUncommit,
  askedTargets,
  cellKeyHint,
  keyHintNote,
  keyHintNoteAsked,
  scopeKeyHintTip,
  scopeTrackedNote,
} from "../src/mcpKeyHint.ts";
import type { McpKeyHint } from "../src/types.ts";

/// API Key 提醒接到移动 / 复制与自动同步规则（spec 2026-10-05-skill-mcp-batch2「API Key 提醒（S19）」，issue #113）

const hint = (
  hint: McpKeyHint["hint"],
  project = "/Users/you/Project/CardBox",
  gitignoreLine = ".cursor/mcp.json",
  targetId = `project:${project}::cursor`,
): McpKeyHint => ({
  targetId,
  hint,
  project,
  gitignoreLine,
  // Claude Code 的 .mcp.json：「不随仓库提交」改存到本地配置（#492）
  ...(targetId.endsWith("::claude-code") ? { local: true } : {}),
});

const TIP_HEAD = "不勾的话，API Key 等敏感信息会随下一次提交进仓库。";

test("确认框：只有去处里有「第一次暴露」（remind）才出「不随仓库提交」", () => {
  assert.equal(scopeKeyHintTip(null), null, "检查没回来先不出");
  assert.equal(scopeKeyHintTip([]), null);
  for (const quiet of ["quiet", "sourceCommitted", "autoIgnore", "tracked"] as const) {
    assert.equal(scopeKeyHintTip([hint(quiet)]), null, `${quiet} 不出勾选`);
  }
  // 提示框同安装页一套文案：不勾会怎样、勾上把哪个文件加进哪个项目的 .gitignore
  assert.equal(
    scopeKeyHintTip([hint("quiet", "/w/other"), hint("remind")]),
    `${TIP_HEAD}勾上就把 .cursor/mcp.json 加进 CardBox 的 .gitignore，只留在这台电脑上`,
  );
  // 有 Claude Code 的 .mcp.json（#492）：它改存到本地配置，不进 .gitignore；几个项目按列举写
  assert.equal(
    scopeKeyHintTip([
      hint("remind", "/w/CardBox"),
      hint("remind", "/w/CardBox", "/.mcp.json", "project:/w/CardBox::claude-code"),
      hint("remind", "/w/sophia"),
    ]),
    `${TIP_HEAD}勾上就只留在这台电脑上：Claude Code 改存到本地配置，.cursor/mcp.json 加进 CardBox、sophia 的 .gitignore`,
  );
  // 只有 Claude Code
  assert.equal(
    scopeKeyHintTip([
      hint("remind", "/w/CardBox", "/.mcp.json", "project:/w/CardBox::claude-code"),
    ]),
    `${TIP_HEAD}勾上就改存到本地配置，只留在这台电脑上`,
  );
});

test("移动 / 复制的提示条：自动加进 .gitignore 的接「已加进 .gitignore」；没勾的不说", () => {
  assert.equal(keyHintNote({}, false), undefined);
  assert.equal(keyHintNote({ autoIgnored: true }, false), "已加进 .gitignore");
  // 确认框里出了勾选、用户自己决定不勾：不再唠叨
  assert.equal(keyHintNote({ keyExposed: true }, false), undefined);
  // 确认框没出勾选（检查之后来源又变了），写的时候却是第一次暴露：照样说
  assert.equal(keyHintNote({ keyExposed: true }, true), "API Key 等敏感信息会随仓库提交");
  // 没加成：原因接在后面，不互相遮住
  assert.equal(
    keyHintNote(
      { autoIgnored: false, gitignoreFailed: "没能加进 .gitignore：没有写入权限，没动" },
      false,
    ),
    "没能加进 .gitignore：没有写入权限，没动",
  );
});

test("自动同步的提示条：自动加的说「已加进 .gitignore」，第一次暴露的说 API Key 等敏感信息会随仓库提交", () => {
  assert.equal(keyHintNote({ autoIgnored: true }, true), "已加进 .gitignore");
  assert.equal(keyHintNote({ keyExposed: true }, true), "API Key 等敏感信息会随仓库提交");
  assert.equal(
    keyHintNote({ autoIgnored: true, keyExposed: true }, true),
    "已加进 .gitignore · API Key 等敏感信息会随仓库提交",
  );
  assert.equal(keyHintNote({}, true), undefined);
});

test("确认框里的勾选：同安装页一块（KeyHintBlock），小档，默认不勾，解释在提示框里", async () => {
  const { render } = await import("./ui-render.ts");
  const { KeyHintBlock } = await import("../src/market/InstallParts.tsx");
  const tip = scopeKeyHintTip([hint("remind")]) ?? "";
  const html = render(KeyHintBlock, { checked: false, onChange: () => undefined, tip });
  assert.match(html, /class="ss-checkrow ss-checkrow--small"/);
  assert.match(html, /role="checkbox" aria-checked="false"/);
  assert.match(html, /不随仓库提交/);
  assert.match(html, /role="tooltip"/);
  assert.ok(html.includes("勾上就把 .cursor/mcp.json 加进 CardBox 的 .gitignore"));
});

// ===== 目标文件已被 git 跟踪（产品负责人 2026-10-06）：加进 .gitignore 也挡不住，不出勾选，换成一句说明 =====

test("确认框：目标已被跟踪的不出勾选，说一句，一律写出是哪几个文件（这一句在「!」的提示框里，#512）", () => {
  assert.equal(scopeTrackedNote(null), null);
  assert.equal(scopeTrackedNote([hint("remind"), hint("autoIgnore")]), null);
  assert.equal(
    scopeTrackedNote([hint("tracked")]),
    ".cursor/mcp.json 已在仓库里，API Key 等敏感信息会随下一次提交上去",
  );
  const codex = (project: string) =>
    hint("tracked", project, ".codex/config.toml", `project:${project}::codex`);
  assert.equal(
    scopeTrackedNote([hint("tracked", "/w/CardBox"), codex("/w/CardBox")]),
    ".cursor/mcp.json、.codex/config.toml 已在仓库里，API Key 等敏感信息会随下一次提交上去",
  );
  // 有要提醒的、也有已被跟踪的：勾选与说明各管各的
  const mixed = [hint("remind", "/w/CardBox"), codex("/w/CardBox")];
  assert.ok(scopeKeyHintTip(mixed)?.includes("把 .cursor/mcp.json 加进 CardBox 的 .gitignore"));
  // 和勾选同时出现：同样点名
  assert.equal(
    scopeTrackedNote(mixed),
    ".codex/config.toml 已在仓库里，API Key 等敏感信息会随下一次提交上去",
  );
  // 目标不止一个（同一个文件名在两个项目里）：文件名去重
  assert.equal(
    scopeTrackedNote([codex("/w/A"), codex("/w/B")]),
    ".codex/config.toml 已在仓库里，API Key 等敏感信息会随下一次提交上去",
  );
  // Claude Code 的 .mcp.json 已被跟踪：不说那一句，给勾选（改写本地配置挡得住，#495 审查 D5）
  const team = hint("tracked", "/w/CardBox", "/.mcp.json", "project:/w/CardBox::claude-code");
  assert.equal(scopeTrackedNote([team]), null);
  assert.equal(
    scopeKeyHintTip([team]),
    "不勾的话，API Key 等敏感信息会随下一次提交进仓库。勾上就改存到本地配置，只留在这台电脑上",
  );
});

test("「保留这份」确认框里的说明（#512）：「!」说明记号键（含 API Key），那一句进提示框；有勾选时跟在勾选行后，默认档", async () => {
  const { render } = await import("./ui-render.ts");
  const { KeyHintBlock } = await import("../src/market/InstallParts.tsx");
  const tracked = scopeTrackedNote([hint("tracked")]);
  const only = render(KeyHintBlock, {
    checked: false,
    onChange: () => undefined,
    tip: null,
    tracked,
    size: "list",
  });
  assert.doesNotMatch(only, /class="ss-note"/);
  assert.doesNotMatch(only, /role="checkbox"/);
  assert.match(only, /class="ss-hintmark__label">含 API Key</);
  assert.ok(only.includes('aria-label=".cursor/mcp.json 已在仓库里，API Key 等敏感信息会随下一次提交上去。"'));
  const both = render(KeyHintBlock, {
    checked: false,
    onChange: () => undefined,
    tip: scopeKeyHintTip([hint("remind", "/w/CardBox", "/.mcp.json", "project:/w/CardBox::claude-code")]),
    tracked,
    size: "list",
  });
  assert.match(both, /class="ss-checkrow ss-checkrow--list"/);
  assert.match(both, /<span class="ss-checkrow__after"><span class="ss-tipwrap is-explain"><button[^>]*class="ss-hintmark/);
});

test("提示条：目标已被跟踪的，没问过用户时说「API Key 等敏感信息会随仓库提交（这个文件已在仓库里）」", () => {
  assert.equal(keyHintNote({ keyTracked: true }, true), "API Key 等敏感信息会随仓库提交（这个文件已在仓库里）");
  // 确认框里已经出过那句说明：不重复
  assert.equal(keyHintNote({ keyTracked: true }, false), undefined);
});

// ===== 点格子写入（产品负责人 2026-10-06；#492）：写成那一条的原因位置接一句，第一次暴露的多一颗「改为不提交」 =====

test("格子写入：第一次暴露的说一句并给「改为不提交」；自动加的、已被跟踪的只说；其余什么都不说", () => {
  const id = "project:/w/CardBox::cursor";
  assert.deepEqual(cellKeyHint({ keyExposed: true, ignorable: [id] }), {
    note: "API Key 等敏感信息会随仓库提交",
    addGitignore: true,
  });
  assert.deepEqual(cellKeyHint({ autoIgnored: true, ignorable: [] }), {
    note: "已加进 .gitignore",
    addGitignore: false,
  });
  assert.deepEqual(cellKeyHint({ keyTracked: true }), {
    note: "API Key 等敏感信息会随仓库提交（这个文件已在仓库里）",
    addGitignore: false,
  });
  // 来源已提交过、没有 API Key、目标不是仓库：报告里什么都没有
  assert.deepEqual(cellKeyHint({}), { note: undefined, addGitignore: false });
  // 点了「改为不提交」：换成「已改为不提交」，键收起
  const written = { keyExposed: true, ignorable: [id] };
  assert.deepEqual(cellKeyHint(afterUncommit(written, {})), {
    note: "已改为不提交",
    addGitignore: false,
  });
  // 写成之后文件又被跟踪了（加了也挡不住）：不说「已改为不提交」，照实说
  assert.deepEqual(cellKeyHint(afterUncommit(written, { keyTracked: true })), {
    note: "API Key 等敏感信息会随仓库提交（这个文件已在仓库里）",
    addGitignore: false,
  });
  // 没加成：说原因，键收起
  assert.deepEqual(
    cellKeyHint(
      afterUncommit(written, { gitignoreFailed: "没能加进 .gitignore：没有写入权限，没动" }),
    ),
    {
      note: "API Key 等敏感信息会随仓库提交 · 没能加进 .gitignore：没有写入权限，没动",
      addGitignore: false,
    },
  );
});

test("保留这份的提示条：确认框里对哪个目标说过的不再说，没说过的照样说", () => {
  const none = { remind: [], tracked: [], local: [] };
  const a = "project:/w/a::cursor";
  const b = "project:/w/b::cursor";
  const exposed = { keyExposed: true, ignorable: [b] };
  const tracked = { keyTracked: true, trackedTargets: [b] };
  assert.equal(keyHintNoteAsked({ autoIgnored: true }, none), "已加进 .gitignore");
  // 出过勾选、用户没勾：不再说
  assert.equal(keyHintNoteAsked(exposed, { remind: [b], tracked: [], local: [] }), undefined);
  // 确认框没对它出勾选（检查之后来源又变了）：照样说
  assert.equal(keyHintNoteAsked(exposed, none), "API Key 等敏感信息会随仓库提交");
  // 对 B 出过勾选、确认前 B 被跟踪了：勾选的保护没做成，要说那一句——就算确认框里对别的目标（A）出过那一句
  assert.equal(
    keyHintNoteAsked(tracked, { remind: [b], tracked: [a], local: [] }),
    "API Key 等敏感信息会随仓库提交（这个文件已在仓库里）",
  );
  // 对 B 出过那一句的不再说
  assert.equal(keyHintNoteAsked(tracked, { remind: [], tracked: [a, b], local: [] }), undefined);
});

test("修改生效范围：出过勾选、确认前目标被跟踪了，提示条按目标说那一句（issue #155）", () => {
  const a = "project:/w/a::cursor";
  const b = "project:/w/b::codex";
  // 确认框里：A 出了勾选、B 出了已被跟踪那一句；记的是目标，两个入口（保留这份、修改生效范围）同一份
  const asked = askedTargets([
    hint("remind", "/w/a", ".cursor/mcp.json", a),
    hint("tracked", "/w/b", ".codex/config.toml", b),
  ]);
  assert.deepEqual(asked, { remind: [a], tracked: [b], local: [] });
  assert.deepEqual(askedTargets(null), { remind: [], tracked: [], local: [] });
  assert.deepEqual(askedTargets([hint("quiet"), hint("autoIgnore"), hint("sourceCommitted")]), {
    remind: [],
    tracked: [],
    local: [],
  });
  // 勾了「不随仓库提交」时改写本地配置的 Claude Code .mcp.json（#492）
  const team = "project:/w/a::claude-code";
  assert.deepEqual(askedTargets([hint("remind", "/w/a", "/.mcp.json", team)]).local, [team]);
  // 被跟踪的 Claude Code .mcp.json 同样出勾选、勾上改写本地配置（#495 审查 D5）
  assert.deepEqual(askedTargets([hint("tracked", "/w/a", "/.mcp.json", team)]), {
    remind: [team],
    tracked: [],
    local: [team],
  });
  // 写入时 A 仍是第一次暴露、没勾；B 的那一句确认框里说过了：都不再说
  const quiet = { keyExposed: true, ignorable: [a], keyTracked: true, trackedTargets: [b] };
  assert.equal(keyHintNoteAsked(quiet, asked), undefined);
  // 确认框里对 A 出过勾选，确认前 A 被 `git add` 了：写入时按已被跟踪跳过追加，提示条说那一句
  assert.equal(
    keyHintNoteAsked({ keyTracked: true, trackedTargets: [a] }, asked),
    "API Key 等敏感信息会随仓库提交（这个文件已在仓库里）",
  );
});
