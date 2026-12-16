import assert from "node:assert/strict";
import test from "node:test";
import { mcpDomains, mcpGroupOf } from "../src/mcpView.ts";
import type { McpCell, McpEntry, McpLocation, McpOverview } from "../src/types.ts";

const loc = (id: string, domain = "global"): McpLocation => ({
  id,
  domain,
  label: id.toUpperCase(),
  harnessId: id,
  path: `/${id}.json`,
});
const entry = (sourceId: string, name: string, cells: McpCell[]): McpEntry => ({
  sourceId,
  name,
  transport: "http",
  reason: null,
  cells,
});
const cell = (
  targetId: string,
  state: McpCell["state"],
  reason: string | null = null,
  reasonKind?: McpCell["reasonKind"],
): McpCell => ({
  targetId,
  state,
  reason,
  ...(reasonKind ? { reasonKind } : {}),
});

const overview = (): McpOverview => ({
  locations: [loc("cc"), loc("cline"), loc("codex", "project:/p")],
  entries: [
    entry("cc", "notion", [cell("cc", "own"), cell("cline", "conflict", "URL 不同", "urlDiffers")]),
    entry("cline", "notion", [
      cell("cline", "own"),
      cell("cc", "conflict", "URL 不同", "urlDiffers"),
    ]),
    entry("cc", "figma", [cell("cc", "own"), cell("cline", "missing")]),
  ],
  issues: [
    { locationId: "codex", name: null, message: "坏了" },
    { locationId: "cline", name: "x", message: "不是对象" },
  ],
});

test("mcpGroupOf：行的原件是第一份定义所在的位置", () => {
  const page = mcpDomains(overview())[0];
  const notion = page.rows.find((r) => r.name === "notion");
  assert.ok(notion);
  assert.equal(mcpGroupOf(notion), "cc");
});
