/// 提交状态（#495）：二选一浮层，从含 API Key 的行名称后的钥匙（#577）或详情里的「提交」一行打开。判断在 core
/// （`mcp::commit`），这里核对怎么说：挂哪把钥匙、现在是哪一边、没选那项的灰字动作（#599：选中的不写）、做不了时禁用
/// 并写原因、顶上说 API Key 去哪与「另有一份本地配置」
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setLocale } from "../src/i18n.ts";
import {
  commitBlockText,
  commitMenu,
  commitRowOf,
  commitSkippedText,
  isRepo,
} from "../src/mcpCommitView.ts";
import type { McpCommitPart, McpCommitRow } from "../src/types.ts";

const D = "project:/w/CardBox";
const part = (over: Partial<McpCommitPart>): McpCommitPart => ({
  locationId: `${D}::claude-code`,
  harnessId: "claude-code",
  file: ".mcp.json",
  local: false,
  committed: true,
  ...over,
});
const local = part({
  locationId: `${D}::claude-code:local`,
  file: "",
  local: true,
  committed: false,
});
const cursor = (over: Partial<McpCommitPart> = {}) =>
  part({ locationId: `${D}::cursor`, harnessId: "cursor", file: ".cursor/mcp.json", ...over });
const row = (over: Partial<McpCommitRow>): McpCommitRow => ({
  domain: D,
  name: "team-docs",
  committed: true,
  keyed: false,
  localKeyed: false,
  localToo: false,
  parts: [part({})],
  onKeyedOthers: 0,
  ...over,
});

test("Claude Code 随仓库提交：不含 API Key 不挂钥匙；选中那项不写，另一项写怎么做", () => {
  const m = commitMenu(row({}));
  assert.equal(m.committed, true);
  assert.equal(m.key, null);
  assert.equal(m.keyLabel, null);
  assert.equal(m.warn, null);
  assert.deepEqual(m.notes, []);
  assert.deepEqual(m.options, [
    { commit: true, sub: "", disabled: undefined },
    { commit: false, sub: "挪到 ~/.claude.json", disabled: undefined },
  ]);
});

test("Claude Code 不提交（只在本地配置里）：改回＝挪回 .mcp.json；顶上灰字说 API Key 不随仓库提交", () => {
  const m = commitMenu(row({ committed: false, localKeyed: true, parts: [local] }));
  assert.equal(m.committed, false);
  assert.equal(m.warn, null);
  assert.deepEqual(m.notes, ["包含 API Key，不随仓库提交"]);
  assert.equal(m.options[0].sub, "挪回 .mcp.json");
  assert.equal(m.options[1].sub, "");
});

test("本地与 .mcp.json 各一份：算随仓库提交，顶上一行灰字；不提交＝删除 .mcp.json 那份", () => {
  const m = commitMenu(row({ localToo: true, parts: [local, part({})] }));
  assert.equal(m.committed, true);
  assert.deepEqual(m.notes, ["这台电脑上另有一份本地配置，优先生效"]);
  assert.equal(m.options[1].sub, "删除 .mcp.json 那份");
});

test("包含 API Key、随仓库提交：顶上一行提醒（在「另有一份本地配置」之前说）", () => {
  const m = commitMenu(row({ keyed: true, localToo: true, parts: [local, part({})] }));
  assert.equal(m.warn, "包含 API Key，会随仓库提交");
  assert.deepEqual(m.notes, ["这台电脑上另有一份本地配置，优先生效"]);
  // 不提交时不提醒
  assert.equal(commitMenu(row({ localKeyed: true, committed: false, parts: [local] })).warn, null);
});

test("Cursor：不提交＝整个文件加进 .gitignore；已被跟踪的禁用并写原因；被通配规则忽略的改回禁用", () => {
  const on = commitMenu(row({ parts: [cursor()] }));
  assert.equal(on.options[0].sub, "");
  assert.equal(on.options[1].sub, ".cursor/mcp.json 整个加进 .gitignore");
  const block = { kind: "tracked" as const, file: ".cursor/mcp.json" };
  const tracked = commitMenu(row({ parts: [cursor({ blocked: block })], offBlocked: block }));
  assert.equal(
    tracked.options[1].disabled,
    "这个文件已在仓库里，加进 .gitignore 也挡不住；要不再提交，得先把它移出仓库",
  );
  assert.equal(tracked.options[0].disabled, undefined);
  const rule = { kind: "rule" as const, file: ".cursor/mcp.json", rule: ".cursor/" };
  const ignored = commitMenu(
    row({
      committed: false,
      parts: [cursor({ committed: false, blocked: rule, rule: ".cursor/" })],
      onBlocked: rule,
    }),
  );
  assert.equal(ignored.options[0].disabled, "被忽略规则 .cursor/ 管着，要提交得先改掉这条规则");
  // 选中的那项不写现在在哪
  assert.equal(ignored.options[1].sub, "");
  // 问不出是哪条规则：不写空括号
  const unknown = { kind: "rule" as const, file: ".cursor/mcp.json", rule: "" };
  assert.equal(commitBlockText(unknown, false), "被忽略规则管着，要提交得先改掉那条规则");
  // 单独一行精确匹配的：能改回，整个文件移出 .gitignore
  const exact = commitMenu(
    row({
      committed: false,
      parts: [cursor({ committed: false, unignore: true, rule: ".cursor/mcp.json" })],
    }),
  );
  assert.equal(exact.options[0].sub, ".cursor/mcp.json 整个移出 .gitignore");
  assert.equal(exact.options[0].disabled, undefined);
  assert.equal(exact.options[1].sub, "");
});

test("改回随仓库提交会带上同文件里别的带 API Key 的服务：动作后补半句（#495 审查 D4、#599）", () => {
  const m = commitMenu(
    row({
      committed: false,
      localKeyed: true,
      parts: [cursor({ committed: false, unignore: true })],
      onKeyedOthers: 2,
    }),
  );
  assert.equal(
    m.options[0].sub,
    ".cursor/mcp.json 整个移出 .gitignore，另有 2 个服务的 API Key 也会提交",
  );
  assert.equal(m.warn, null);
  // Claude Code 挪进被单独一行忽略的 .mcp.json：挪回去，再把 .mcp.json 整个移出 .gitignore
  const into = commitMenu(row({ committed: false, parts: [{ ...local, unignore: true }] }));
  assert.equal(into.options[0].sub, "挪回 .mcp.json；.mcp.json 整个移出 .gitignore");
});

test("一行同时在几处：合成一句，文件只点一次名；只有几处做不了的不禁用整项", () => {
  const codex = (over: Partial<McpCommitPart> = {}) =>
    part({ locationId: `${D}::codex`, harnessId: "codex", file: ".codex/config.toml", ...over });
  // 截图那一行：Claude Code + Codex
  const m = commitMenu(row({ keyed: true, parts: [part({}), codex()] }));
  assert.equal(m.options[0].sub, "");
  assert.equal(m.options[1].sub, "挪到 ~/.claude.json；.codex/config.toml 整个加进 .gitignore");
  // 三处：两个项目文件合成一句
  const three = commitMenu(row({ parts: [part({}), cursor(), codex()] }));
  assert.equal(
    three.options[1].sub,
    "挪到 ~/.claude.json；.cursor/mcp.json 和 .codex/config.toml 整个加进 .gitignore",
  );
  // Cursor 已被跟踪、Claude Code 能挪：不禁用，只说能做的那一处
  const block = { kind: "tracked" as const, file: ".cursor/mcp.json" };
  const partial = commitMenu(row({ parts: [part({}), cursor({ blocked: block })] }));
  assert.equal(partial.options[1].disabled, undefined);
  assert.equal(partial.options[1].sub, "挪到 ~/.claude.json");
  // 都做不了：禁用，几个文件时点名
  const all = commitMenu(
    row({
      parts: [
        cursor({ blocked: block }),
        codex({ blocked: { kind: "tracked", file: ".codex/config.toml" } }),
      ],
      offBlocked: block,
    }),
  );
  assert.equal(
    all.options[1].disabled,
    ".cursor/mcp.json 已在仓库里，加进 .gitignore 也挡不住；要不再提交，得先把它移出仓库",
  );
  // 切换后跳过的几处：提示条点名说
  assert.equal(
    commitSkippedText([block]),
    ".cursor/mcp.json 已在仓库里，加进 .gitignore 也挡不住；要不再提交，得先把它移出仓库",
  );
  assert.equal(commitSkippedText([]), undefined);
});

test("只有 git 仓库项目有：按位置 + 名字取一行", () => {
  const view = { repos: [D], rows: [row({})] };
  assert.equal(isRepo(view, D), true);
  assert.equal(isRepo(view, "project:/w/plain"), false);
  assert.equal(isRepo(undefined, D), false);
  assert.equal(commitRowOf(view, D, "team-docs")?.name, "team-docs");
  assert.equal(commitRowOf(view, "global", "team-docs"), undefined);
});

test("钥匙说 API Key 去哪（#577）：会随仓库提交 / 不随仓库提交，与整行状态无关", () => {
  const up = commitMenu(row({ keyed: true }));
  assert.equal(up.key, "commit");
  assert.equal(up.keyLabel, "包含 API Key，会随仓库提交 · 更改");
  const kept = commitMenu(row({ committed: false, localKeyed: true, parts: [local] }));
  assert.equal(kept.key, "local");
  assert.equal(kept.keyLabel, "包含 API Key，不随仓库提交 · 更改");
  // 各一份、只有本地那份含 API Key：整行随仓库提交（✓ 在随仓库提交、没有红色提醒），钥匙却是不随仓库提交，
  // 顶上那句跟钥匙走（#599）
  const both = commitMenu(row({ localToo: true, localKeyed: true, parts: [local, part({})] }));
  assert.equal(both.committed, true);
  assert.equal(both.warn, null);
  assert.equal(both.key, "local");
  assert.deepEqual(both.notes, [
    "包含 API Key，不随仓库提交",
    "这台电脑上另有一份本地配置，优先生效",
  ]);
});

test("English：Commit with repo / Don't commit", () => {
  try {
    setLocale("en");
    const m = commitMenu(row({ keyed: true }));
    assert.equal(m.keyLabel, "Contains an API key that will be committed with the repo · change");
    assert.equal(m.warn, "Contains an API key that will be committed with the repo.");
    assert.equal(m.options[1].sub, "Move to ~/.claude.json");
    const two = commitMenu(
      row({
        committed: false,
        parts: [cursor({ committed: false, unignore: true })],
        onKeyedOthers: 1,
      }),
    );
    assert.equal(
      two.options[0].sub,
      "Take all of .cursor/mcp.json out of .gitignore, and 1 other server's API key will be committed too",
    );
  } finally {
    setLocale("zh-Hans");
  }
});

test("钥匙键：只给含 API Key 的行；14 的图标、读屏名、可展开；浮层没开时不渲染菜单", async () => {
  const { render } = await import("./ui-render.ts");
  const { McpCommitKey } = await import("../src/McpCommitKey.tsx");
  // 不含 API Key 的行不挂，抽屉里也没有提交那一行（#591：提不提交无所谓）
  assert.equal(render(McpCommitKey, { row: row({}), onPick: () => undefined }), "");
  const tab = readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(tab, /McpCommitField/);
  const html = render(McpCommitKey, { row: row({ keyed: true }), onPick: () => undefined });
  assert.match(html, /class="mcp-commitkey"/);
  assert.match(html, /aria-label="包含 API Key，会随仓库提交 · 更改"/);
  assert.match(html, /aria-haspopup="menu" aria-expanded="false"/);
  assert.match(html, /width="14" height="14"/);
  assert.doesNotMatch(html, /menuitemradio/);
});

// #680：浮层里的 Menu 不再叠 role="menu"，提示段的读屏说明要挂在真正 role="menu" 的浮层根上
test("提交状态浮层：浮层根（role=menu）的 aria-describedby 指向提示段；没有提示段不挂", async () => {
  const { render } = await import("./ui-render.ts");
  const { CommitLayer } = await import("../src/McpCommitKey.tsx");
  // 静态渲染不走 portal，只用到触发键的 closest
  const trigger = { closest: () => null, contains: () => false } as unknown as HTMLElement;
  const layer = (r: McpCommitRow) =>
    render(CommitLayer, {
      menu: commitMenu(r),
      trigger,
      onClose: () => undefined,
      onPick: () => undefined,
    });

  const html = layer(row({ keyed: true }));
  const root = html.match(/<div class="ss-layer"[^>]*>/)![0];
  assert.match(root, /role="menu"/);
  const id = root.match(/aria-describedby="([^"]+)"/)![1];
  assert.equal(html.split(`id="${id}"`).length - 1, 1, "只有一个元素用这个 id");
  const at = html.indexOf(`id="${id}"`);
  assert.ok(html.slice(html.lastIndexOf("<div", at), at).includes('class="ss-menulist__notice"'));
  assert.ok(html.slice(at).startsWith(`id="${id}">`));
  const notice = html.slice(at, html.indexOf('<div class="ss-menusep"', at));
  assert.match(notice, /包含 API Key，会随仓库提交/);
  // 浮层里的 Menu 自己不再是 menu，也不另挂说明
  assert.equal(html.split('role="menu"').length - 1, 1);
  assert.equal(html.split("aria-describedby=").length - 1, 1);

  const plain = layer(row({}));
  assert.match(plain, /<div class="ss-layer" role="menu"/);
  assert.doesNotMatch(plain, /ss-menulist__notice/);
  assert.doesNotMatch(plain, /aria-describedby/);
});
