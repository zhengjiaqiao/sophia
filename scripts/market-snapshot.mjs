#!/usr/bin/env node
// 热门 skill 快照（spec R5、R21、R22、R39–R43）：发布前跑一次，重写 crates/core/data/market/skills-popular.json。
// 用法：node scripts/market-snapshot.mjs [--out 路径] [--top 200]
//
// 与运行时同一来源：抓 https://www.skills.sh/ 内嵌的 initialSkills（同 src-tauri/src/market/popular.rs），
// 再用 GitHub API 补仓库摘要。快照不写近一周数据（发版时的近一周会过时，没有它首屏只出总榜）。
// 需要 GITHUB_TOKEN 环境变量（没有就用 `gh auth token`）；token 不写进文件也不打印。
// 只用 Node 自带的 fetch，不加依赖。

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOME_URL = "https://www.skills.sh/";
const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argValue = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = argValue("--out", join(HERE, "..", "crates", "core", "data", "market", "skills-popular.json"));
const TOP = Number(argValue("--top", "200"));
const CONCURRENCY = 6;
const UA = "sophia-market-snapshot";

function githubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    const t = execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (t) return t;
  } catch {}
  throw new Error("没有 GitHub token：设置环境变量 GITHUB_TOKEN，或先 `gh auth login`（未认证每小时只有 60 次请求，不够用）");
}
const TOKEN = githubToken();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/// 带重试的 GET：429 / 5xx / 网络错误退避重试，最多 3 次；返回 Response（可能是 404 等）
async function get(url, headers = {}) {
  let last;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(url, { headers: { "user-agent": UA, ...headers } });
      const limited = res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0");
      if (!limited && res.status < 500) return res;
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const retry = Number(res.headers.get("retry-after"));
      let wait = 5000 * (attempt + 1);
      if (retry > 0) wait = retry * 1000;
      else if (limited && reset > 0) wait = Math.max(wait, reset * 1000 - Date.now() + 1000);
      if (wait > 120_000) throw new Error(`限流过久（${Math.round(wait / 1000)} 秒）：${url}`);
      last = new Error(`HTTP ${res.status}：${url}`);
      await sleep(wait);
    } catch (e) {
      if (String(e.message).startsWith("限流过久")) throw e;
      last = e;
      await sleep(3000 * (attempt + 1));
    }
  }
  throw last;
}
const gh = (path) => get(`https://api.github.com/${path}`, {
  authorization: `Bearer ${TOKEN}`,
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
});

/// 首页里的 initialSkills：script 里的 JSON 字符串字面量解码后找 `"initialSkills":[…]`
function parseInitialSkills(html) {
  const scripts = html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g);
  for (const [, script] of scripts) {
    for (const lit of script.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
      if (!lit[0].includes("initialSkills")) continue;
      let decoded;
      try { decoded = JSON.parse(lit[0]); } catch { continue; }
      const at = decoded.indexOf('"initialSkills"');
      if (at < 0) continue;
      const rest = decoded.slice(at + '"initialSkills"'.length).replace(/^\s*:\s*/, "");
      // 取出第一个完整的 JSON 数组
      let depth = 0, inStr = false, esc = false, end = -1;
      for (let i = 0; i < rest.length; i += 1) {
        const c = rest[i];
        if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
        if (c === '"') inStr = true;
        else if (c === "[") depth += 1;
        else if (c === "]") { depth -= 1; if (depth === 0) { end = i + 1; break; } }
      }
      if (end < 0) continue;
      const arr = JSON.parse(rest.slice(0, end));
      if (Array.isArray(arr) && arr.length) return arr;
    }
  }
  throw new Error("首页里没找到 initialSkills（页面结构变了？）");
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const validRepo = (s) => typeof s === "string" && REPO_RE.test(s) && !s.split("/").some((p) => p === "." || p === "..");

const loose = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
// 合集成员的认法，照 core 的 market::discover::listed_dirs（照 npx skills 的 discoverSkills）：两处要一起改
const CONTAINERS = [
  "skills", "skills/.curated", "skills/.experimental", "skills/.system",
  ".aider-desk/skills", ".agents/skills", "data/skills", ".autohand/skills", ".augment/skills",
  ".bob/skills", ".claude/skills", ".codeartsdoer/skills", ".codebuddy/skills",
  ".codemaker/skills", ".codestudio/skills", ".commandcode/skills", ".continue/skills",
  ".cortex/skills", ".crush/skills", ".devin/skills", "agent/skills", ".forge/skills",
  ".fx/skills", ".goose/skills", ".grok/skills", ".hermes/skills", ".inferencesh/skills",
  ".jazz/skills", ".junie/skills", ".iflow/skills", ".kimchi/skills", ".kiro/skills",
  ".kode/skills", ".lingma/skills", ".mcpjam/skills", ".minimax/skills", ".vibe/skills",
  ".moxby/skills", ".mux/skills", ".openhands/skills", ".ona/skills",
  ".posit/assistant/skills", ".qoder/skills", ".qwen/skills", ".reasonix/skills",
  ".rovodev/skills", ".roo/skills", ".tabnine/agent/skills", ".terramind/skills",
  ".tinycloud/skills", ".trae/skills", ".windsurf/skills", ".zcode/skills",
  ".zencoder/skills", ".neovate/skills", ".pochi/skills", ".adal/skills",
];
const EXCLUDED = ["deprecated", "archive", "archived", "template"];
const trim = (d) => d.replace(/^\/+|\/+$/g, "");
// 根目录下一层排最前（0）；其余容器下最多三层；不在任何容器里返回 null
const containerDepth = (dir) => {
  const d = trim(dir);
  let best = null;
  CONTAINERS.forEach((c, i) => {
    if (!d.startsWith(c + "/")) return;
    const depth = d.slice(c.length + 1).split("/").length;
    if (depth >= 1 && depth <= 3 && (!best || c.length > best[2])) best = [i + 1, depth, c.length];
  });
  if (best) return [best[0], best[1]];
  return d && !d.includes("/") ? [0, 1] : null;
};
const dedup = (list, shadow) => {
  const kept = [];
  const names = new Set();
  for (const d of list) {
    const t = trim(d);
    if (shadow && kept.some((k) => t.startsWith(trim(k) + "/"))) continue;
    const name = (t.split("/").pop() ?? "").toLowerCase();
    if (names.has(name)) continue;
    names.add(name);
    kept.push(d);
  }
  return kept;
};
const listed = (dirs) => {
  const usable = dirs.filter((d) => !d.split("/").some((seg) => EXCLUDED.includes(seg.toLowerCase())));
  const root = usable.find((d) => trim(d) === "");
  if (root !== undefined) return [root];
  const found = usable
    .map((d) => [containerDepth(d), d])
    .filter(([cd]) => cd)
    .sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1])
    .map(([, d]) => d);
  let kept = dedup(found, true);
  if (kept.length === 0) kept = dedup(usable.filter((d) => trim(d).split("/").length <= 5), false);
  return dirs.filter((d) => kept.includes(d));
};
const lastSeg = (dir, repo) => dir.replace(/^\/+|\/+$/g, "").split("/").pop() || repo.split("/")[1];

/// 目录里名字对得上 wanted 的那一个：先文件夹名完全相同，再 loose 相同（同 core 的 match_skill_dir，只在排除后的目录里找）
function matchDir(dirs, wanted, repo) {
  const exact = dirs.find((d) => wanted.includes(lastSeg(d, repo)));
  if (exact !== undefined) return exact;
  const w = wanted.map(loose);
  return dirs.find((d) => loose(lastSeg(d, repo)) && w.includes(loose(lastSeg(d, repo))));
}

/// SKILL.md frontmatter 的 description，单行化；取不到返回 null
function frontmatterDescription(md) {
  return frontmatterField(md, "description");
}

/// frontmatter 里某个键的值，单行化
function frontmatterField(md, key) {
  const m = md.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const lines = m[1].split("\n");
  const i = lines.findIndex((l) => new RegExp(`^${key}\\s*:`).test(l));
  if (i < 0) return null;
  let value = lines[i].replace(new RegExp(`^${key}\\s*:\\s*`), "");
  if (/^[>|][+-]?\s*$/.test(value) || value === "") {
    const parts = [];
    for (let j = i + 1; j < lines.length && (/^\s/.test(lines[j]) || lines[j] === ""); j += 1) parts.push(lines[j].trim());
    value = parts.join(" ");
  } else if (/^["']/.test(value)) {
    const q = value[0];
    let j = i + 1;
    while (!(value.length > 1 && value.endsWith(q)) && j < lines.length && /^\s/.test(lines[j])) value += " " + lines[j++].trim();
    value = value.slice(1, value.endsWith(q) ? -1 : undefined);
    if (q === '"') value = value.replace(/\\(["\\])/g, "$1"); else value = value.replace(/''/g, "'");
  } else {
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j += 1) value += " " + lines[j].trim();
  }
  value = value.replace(/\s+/g, " ").trim();
  return value || null;
}

async function pool(items, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

async function main() {
  const res = await get(HOME_URL);
  if (!res.ok) throw new Error(`首页 HTTP ${res.status}`);
  const raw = parseInitialSkills(await res.text());

  // 过滤、去重（同 popular.rs：owner/repo 形态；按仓库 + skillId 去重）
  const seen = new Set();
  const entries = [];
  const official = new Set();
  for (const e of raw) {
    if (!validRepo(e.source) || !Number.isFinite(e.installs)) continue;
    const skillId = e.skillId || e.name;
    const name = e.name || e.skillId;
    if (!name) continue;
    const key = `${e.source.toLowerCase()}/${skillId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.isOfficial === true) official.add(e.source);
    entries.push({ name, repo: e.source, installs: e.installs, skillId });
  }
  entries.sort((a, b) => b.installs - a.installs || a.repo.localeCompare(b.repo) || a.name.localeCompare(b.name));
  const repoNames = [...new Set(entries.map((e) => e.repo))].sort();

  // 仓库摘要
  const repos = {};
  const truncated = [];
  const failed = [];
  await pool(repoNames, async (repo) => {
    const r = await gh(`repos/${repo}`);
    if (!r.ok) {
      // 取不到（仓库改名或删除）：留一条空摘要，保证 skills 里的每个仓库在 repos 里都有条目
      failed.push(`${repo}（repo ${r.status}）`);
      repos[repo] = { stars: null, description: null, branch: null, skillDirs: [] };
      return;
    }
    const meta = await r.json();
    const branch = meta.default_branch;
    const info = { stars: meta.stargazers_count, description: meta.description ?? null, branch, skillDirs: [] };
    const t = await gh(`repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    if (t.ok) {
      const tree = await t.json();
      if (tree.truncated) truncated.push(repo);
      else {
        info.skillDirs = tree.tree
          .filter((n) => n.type === "blob" && (n.path === "SKILL.md" || n.path.endsWith("/SKILL.md")))
          .map((n) => n.path === "SKILL.md" ? "" : n.path.slice(0, -"/SKILL.md".length))
          .sort();
      }
    } else failed.push(`${repo}（tree ${t.status}）`);
    repos[repo] = info;
  });

  // skills：对 path
  let unmatched = 0;
  for (const e of entries) {
    const dirs = repos[e.repo]?.skillDirs ?? [];
    const hit = matchDir(listed(dirs), [e.skillId, e.name], e.repo);
    if (hit !== undefined) e.path = hit;
    else unmatched += 1;
  }

  // 补漏：skillId 取自 SKILL.md 的 name，常与目录名不同。对没对上的条目，取所在仓库各候选目录的 SKILL.md，用 name 对
  const rawUrl = (repo, p) => {
    const file = p ? `${p}/SKILL.md` : "SKILL.md";
    return `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(repos[repo].branch)}/${file.split("/").map(encodeURIComponent).join("/")}`;
  };
  const fm = new Map(); // `${repo}\0${dir}` → { name, description }
  const jobs = [];
  for (const repo of new Set(entries.filter((e) => e.path === undefined).map((e) => e.repo))) {
    if (!repos[repo]?.branch) continue;
    const taken = new Set(entries.filter((e) => e.repo === repo && e.path !== undefined).map((e) => e.path));
    for (const d of listed(repos[repo].skillDirs)) if (!taken.has(d)) jobs.push([repo, d]);
  }
  await pool(jobs, async ([repo, d]) => {
    try {
      const r = await get(rawUrl(repo, d));
      if (!r.ok) return;
      const md = await r.text();
      fm.set(`${repo}\0${d}`, { name: frontmatterField(md, "name"), description: frontmatterDescription(md) });
    } catch {}
  });
  for (const e of entries) {
    if (e.path !== undefined) continue;
    const w = [loose(e.skillId), loose(e.name)];
    const claimed = new Set(entries.filter((x) => x.repo === e.repo && x.path !== undefined).map((x) => x.path));
    const hit = listed(repos[e.repo]?.skillDirs ?? []).find((d) => {
      if (claimed.has(d)) return false;
      const n = fm.get(`${e.repo}\0${d}`)?.name;
      return n && w.includes(loose(n));
    });
    if (hit !== undefined) { e.path = hit; unmatched -= 1; e.fmDescription = fm.get(`${e.repo}\0${hit}`).description; }
  }

  // 说明：前 TOP 条，与只有 1 个 skill 的仓库的那一条
  const wanted = new Set(entries.slice(0, TOP));
  for (const repo of repoNames) {
    const dirs = listed(repos[repo]?.skillDirs ?? []);
    if (dirs.length !== 1) continue;
    const mine = entries.filter((e) => e.repo === repo);
    const one = mine.find((e) => e.path === dirs[0]) ?? mine[0];
    if (one.path === undefined) one.descPath = dirs[0];
    wanted.add(one);
  }
  let described = 0;
  await pool([...wanted], async (e) => {
    if (e.fmDescription) { e.description = e.fmDescription; described += 1; return; }
    const p = e.path ?? e.descPath;
    if (p === undefined) return;
    const branch = repos[e.repo]?.branch;
    if (!branch) return;
    const file = p ? `${p}/SKILL.md` : "SKILL.md";
    const url = `https://raw.githubusercontent.com/${e.repo}/${encodeURIComponent(branch)}/${file.split("/").map(encodeURIComponent).join("/")}`;
    const r = await get(url);
    if (!r.ok) return;
    const d = frontmatterDescription(await r.text());
    if (d) { e.description = d; described += 1; }
  });

  const out = {
    note: "热门快照（spec R5、R21、R22、R39–R43）：scripts/market-snapshot.mjs 生成，勿手改。发布前重跑。不含近一周数据（发版时会过时）。",
    source:
      "skills.sh 首页内嵌的 initialSkills（与运行时同一来源）；仓库摘要来自 GitHub API（stars、简介、默认分支、含 SKILL.md 的目录），说明取自 SKILL.md 的 frontmatter（前 " +
      TOP + " 条与只有 1 个 skill 的仓库的那一条）。",
    generatedAt: new Date().toISOString(),
    officialRepos: [...official].sort(),
    skills: entries.map(({ name, repo, installs, skillId, path, description }) => {
      const o = { name, repo, installs, skillId };
      if (path !== undefined) o.path = path;
      if (description !== undefined) o.description = description;
      return o;
    }),
    repos: Object.fromEntries(Object.keys(repos).sort().map((k) => [k, repos[k]])),
  };
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(
    `条目 ${entries.length}，仓库 ${repoNames.length}（拿到摘要 ${Object.keys(repos).length}），官方仓库 ${official.size}，` +
    `带说明条目 ${described}，对不上 path 的条目 ${unmatched}\n` +
    `trees 截断的仓库（skillDirs 记为空）：${truncated.length ? truncated.join(", ") : "无"}\n` +
    `取摘要失败的仓库：${failed.length ? failed.join(", ") : "无"}\n写入 ${OUT}`,
  );
}

main().catch((err) => {
  console.error(`快照失败，未写文件：${err.message}`);
  process.exit(1);
});
