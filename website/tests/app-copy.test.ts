/// 演示里照搬应用界面的字（website/src/lib/appCopy.ts）：取自应用目录 locales/<语言>/*.json，
/// 填参数按应用 formatMessage 的中西文空格规则；浏览器里填记号（[[x]]）用同一条规则
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { agentName, appT, appTn, joinNames } from "../src/lib/appCopy.ts";
import { fillSpaced, slot } from "../src/lib/template.ts";

test("取应用原句：三种语言各取各的", () => {
  assert.equal(appT("zh-Hans", "usage.display.stacked"), "两行叠放");
  assert.equal(appT("zh-Hant", "usage.display.stacked"), "兩行疊放");
  assert.equal(appT("en", "usage.display.stacked"), "Two lines");
});

test("嵌名字：西文名与汉字之间补空格，汉字名紧贴（同应用）", () => {
  assert.equal(appT("zh-Hans", "skills.verb.addTo", { agent: "Codex" }), "加到 Codex");
  assert.equal(appT("zh-Hans", "models.providers.added", { name: "DeepSeek" }), "已加上 DeepSeek");
  assert.equal(appT("en", "skills.verb.addTo", { agent: "Codex" }), "Add to Codex");
});

test("按数量选写法：英文单复数", () => {
  assert.equal(appTn("en", "models.pick.button", 1), "1 model picked");
  assert.equal(appTn("en", "models.pick.button", 3), "3 models picked");
  assert.equal(appTn("zh-Hans", "models.pick.button", 3), "已选 3 个模型");
});

test("缺键：构建时报错并写明键名", () => {
  assert.throws(() => appT("en", "no.such.key"), /no\.such\.key/);
});

test("参数是浏览器里再填的记号时原样放进去，不在这时补空格", () => {
  assert.equal(appT("zh-Hans", "skills.verb.addTo", { agent: slot("agent") }), "加到[[agent]]");
});

test("浏览器里填记号：同一条空格规则", () => {
  assert.equal(fillSpaced("加到[[agent]]", { agent: "Codex" }), "加到 Codex");
  assert.equal(
    fillSpaced("[[agents]]重启后生效", { agents: "Codex、Claude 桌面应用" }),
    "Codex、Claude 桌面应用重启后生效",
  );
  assert.equal(fillSpaced("[[agents]]已生效", { agents: "WorkBuddy" }), "WorkBuddy 已生效");
  assert.equal(fillSpaced("Add to [[agent]]", { agent: "Codex" }), "Add to Codex");
});

test("并列几个名字：中文用顿号与「和」，英文按 Intl", () => {
  assert.equal(joinNames("zh-Hans", ["Codex", "Claude 桌面应用"]), "Codex 和 Claude 桌面应用");
  assert.equal(
    joinNames("zh-Hans", ["Codex", "Claude 桌面应用", "WorkBuddy"]),
    "Codex、Claude 桌面应用和 WorkBuddy",
  );
  assert.equal(joinNames("en", ["Codex", "Claude Desktop"]), "Codex and Claude Desktop");
  assert.equal(joinNames("en", ["Codex"]), "Codex");
});

test("agent 显示名：品牌名三语原样；Claude 桌面应用取应用目录；用量里的 Claude 同应用用量页", () => {
  assert.equal(agentName("zh-Hans", "claude-code"), "Claude Code");
  assert.equal(agentName("en", "gemini-cli"), "Gemini CLI");
  assert.equal(agentName("zh-Hans", "claude"), "Claude 桌面应用");
  assert.equal(agentName("zh-Hant", "claude"), "Claude 桌面應用程式");
  assert.equal(agentName("en", "claude"), "Claude Desktop");
  const usage = readFileSync(
    fileURLToPath(new URL("../../src/usage/usageView.ts", import.meta.url)),
    "utf8",
  );
  assert.ok(
    usage.includes(`{ id: "claude-code", name: "${agentName("en", "claude-usage")}" }`),
    "应用用量页里 Claude 的名字变了",
  );
});
