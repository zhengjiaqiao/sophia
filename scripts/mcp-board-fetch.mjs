#!/usr/bin/env node
// MCP 发现的每日数据（#695）：取两份目录的原始数据，交给 `mcp-board board` / `mcp-board index`（crates/core/src/bin/mcp-board.rs）过滤、排、裁。
// 这里只联网、只落原文，不做任何判断（规则都在 core，见 crates/core/src/market/mcp_board/）。
//
// 用法：
//   node scripts/mcp-board-fetch.mjs github <out.json>
//     GitHub MCP Registry 全量（https://api.mcp.github.com/v0.1/servers，page / per_page 翻页），
//     每条去掉 `_meta…github.readme`（体积的大头；Sophia 不转发它）
//   node scripts/mcp-board-fetch.mjs official <out.json> [--since <RFC 3339 时刻>]
//     官方 MCP Registry（https://registry.modelcontextprotocol.io/v0.1/servers，cursor 翻页，version=latest）；
//     给了 --since 只取那之后改过的（updated_since，增量）
//
// 只用 Node 自带的 fetch，不加依赖；不需要 token（两处都是公开接口）。失败退出码非 0，不写半份文件。

import { writeFileSync } from "node:fs";

const UA = "sophia-mcp-board";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/// 带重试的 GET → JSON：429 / 5xx / 网络错误退避重试，最多 5 次
async function getJson(url) {
  let last;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" } });
      if (res.ok) return await res.json();
      last = new Error(`HTTP ${res.status}: ${url}`);
      if (res.status !== 429 && res.status < 500) throw last;
      const retry = Number(res.headers.get("retry-after"));
      await sleep(retry > 0 ? Math.min(retry, 120) * 1000 : 3000 * (attempt + 1));
    } catch (e) {
      last = e;
      if (String(e.message).startsWith("HTTP 4") && !String(e.message).startsWith("HTTP 429")) throw e;
      await sleep(3000 * (attempt + 1));
    }
  }
  throw last;
}

const GH_META = "io.modelcontextprotocol.registry/publisher-provided";

async function github(out) {
  const servers = [];
  let total = Infinity;
  for (let page = 1; servers.length < total; page += 1) {
    const body = await getJson(`https://api.mcp.github.com/v0.1/servers?per_page=100&page=${page}`);
    const got = body.servers ?? [];
    total = body.metadata?.total ?? 0;
    for (const item of got) {
      const gh = item.server?._meta?.[GH_META]?.github;
      if (gh) delete gh.readme;
      servers.push(item);
    }
    if (got.length === 0 || page >= (body.metadata?.total_pages ?? page)) break;
  }
  if (servers.length === 0) throw new Error("GitHub MCP Registry 一条也没取到");
  if (servers.length < total) throw new Error(`GitHub MCP Registry 只取到 ${servers.length} / ${total} 条`);
  writeFileSync(out, JSON.stringify({ fetchedAt: new Date().toISOString(), servers }));
  console.error(`github: ${servers.length} 条`);
}

async function official(out, since) {
  const servers = [];
  let cursor = null;
  const started = new Date().toISOString();
  for (;;) {
    const q = new URLSearchParams({ limit: "100", version: "latest" });
    if (since) q.set("updated_since", since);
    if (cursor) q.set("cursor", cursor);
    const body = await getJson(`https://registry.modelcontextprotocol.io/v0.1/servers?${q}`);
    servers.push(...(body.servers ?? []));
    cursor = body.metadata?.nextCursor;
    if (!cursor || (body.servers ?? []).length === 0) break;
    // 官方说明请下游同步、不要压它：翻页之间稍停
    await sleep(100);
  }
  // fetchedAt 取开始那一刻：翻页期间新改的，下次增量还会再取到
  writeFileSync(out, JSON.stringify({ fetchedAt: started, since: since ?? null, servers }));
  console.error(`official: ${servers.length} 条${since ? `（${since} 之后改过的）` : ""}`);
}

const [kind, out, ...rest] = process.argv.slice(2);
const sinceAt = rest.indexOf("--since");
const since = sinceAt >= 0 ? rest[sinceAt + 1] : null;
if (kind === "github" && out) await github(out);
else if (kind === "official" && out) await official(out, since);
else {
  console.error("用法：mcp-board-fetch.mjs github <out.json> | official <out.json> [--since <时刻>]");
  process.exit(2);
}
