// MCP 的几处怎么叫、抽屉第一行怎么说（#591；#598 起几份不一样不在抽屉里提示，差异那一段的测试随之删除）
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { mcpAboutSentence, mcpCopyName } from "../src/mcpDiffTable.ts";
import type { McpLocation } from "../src/types.ts";

const at = (id: string, label: string, harnessId: string, domain: string): McpLocation => ({
  id,
  label,
  harnessId,
  domain,
  path: `/${id}`,
});

test("一份叫什么：位置 · agent；项目里 Claude Code 的本地配置另说（#495）", () => {
  const P = "project:/w/sophia";
  assert.equal(
    mcpCopyName("用户级", at("claude-code", "Claude Code · User MCPs", "claude-code", "global")),
    "用户级 · Claude Code",
  );
  assert.equal(mcpCopyName("用户级", at("codex", "Codex", "codex", "global")), "用户级 · Codex");
  assert.equal(
    mcpCopyName(
      "sophia",
      at(`${P}::claude-code:local`, "Claude Code · Local MCPs", "claude-code", P),
    ),
    "sophia · Claude Code 本地配置",
  );
  assert.equal(
    mcpCopyName("sophia", at(`${P}::claude-code`, "Claude Code · Project MCPs", "claude-code", P)),
    "sophia · Claude Code",
  );
  assert.equal(mcpCopyName("sophia", at(`${P}::cursor`, "Cursor", "cursor", P)), "sophia · Cursor");
});

test("是什么：说人话，不写 url / args 这类原名", () => {
  assert.equal(mcpAboutSentence({ kind: "host", subject: "mcp.example.com", catalog: null }), "连接 mcp.example.com");
  assert.equal(
    mcpAboutSentence({ kind: "npm", subject: "@playwright/mcp", catalog: null }),
    "运行 npm 包 @playwright/mcp",
  );
  assert.equal(
    mcpAboutSentence({ kind: "app", subject: "Codex Computer Use", catalog: null }),
    "运行 Codex Computer Use 应用里的程序",
  );
});

const DESIGN_COMPONENTS = new URL("../docs/DESIGN-components.md", import.meta.url);

test(
  "DESIGN 有差异表的条目",
  { skip: !existsSync(DESIGN_COMPONENTS) && "没有 docs/DESIGN-components.md（公开仓库）" },
  () => {
    const spec = readFileSync(DESIGN_COMPONENTS, "utf8");
    assert.match(spec, /### 差异表 `DiffTable`/);
  },
);
