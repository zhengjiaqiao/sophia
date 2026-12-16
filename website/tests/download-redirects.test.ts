/// 下载键的两处跳转（#548）：页面上是本站路径，服务器（境内）的 nginx 跳 COS，Cloudflare Pages（境外）的 _redirects 跳 GitHub。
/// 两个文件都是手写的，这里核对它们的路径与目标和 site.config 的 DOWNLOADS 逐字一致，改了一边忘了另一边就红
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DOWNLOADS } from "../src/site.config.ts";

const read = (p: string) =>
  readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");
const arches = ["arm64", "x64"] as const;

test("Cloudflare Pages 的 _redirects：两个下载路径 302 到 GitHub 最新版的固定文件名 dmg，没有别的规则", () => {
  const rules = read("public/_redirects")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => l.split(/\s+/));
  assert.deepEqual(
    rules,
    arches.map((a) => [DOWNLOADS.path[a], DOWNLOADS.github[a], "302"]),
  );
});

test("服务器 nginx：两个下载路径精确匹配，302 到 COS 上固定文件名的 dmg", () => {
  const conf = read("deploy/nginx/sophiakit.com.conf");
  for (const a of arches) {
    const block = new RegExp(
      `location = ${DOWNLOADS.path[a].replace(/[/.]/g, "\\$&")} \\{\\s*return 302 ([^;\\s]+);\\s*\\}`,
    ).exec(conf);
    assert.ok(block, `nginx 里没有 location = ${DOWNLOADS.path[a]}`);
    assert.equal(block[1], DOWNLOADS.cos[a]);
  }
});
