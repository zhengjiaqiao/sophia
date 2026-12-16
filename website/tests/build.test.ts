/// 构建产物测试（AC9、AC14、R22）：真的把站点构建到临时目录，再用 CLI 跑一遍构建检查；
/// 然后在产物与文案目录里造错，确认检查会失败并指出是哪个。需要先 `npm ci`（make test-site 会保证）。
/// 构建两份：不带子路径（以后的 Cloudflare Pages 与阿里云服务器），和 GitHub Pages 的子路径 /sophia/（#286）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before } from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { DOWNLOADS, SITE } from "../src/site.config.ts";
import { agentName } from "../src/lib/appCopy.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const GH_PAGES = "https://zhengjiaqiao.github.io/sophia/";
// 不带子路径的那份不能受外面设的 SITE_URL 影响
const { SITE_URL: _, ...outer } = process.env;
const env = { ...outer, ASTRO_TELEMETRY_DISABLED: "1" };
const ghEnv = { ...env, SITE_URL: GH_PAGES };
let dist = "";
let ghDist = "";

const check = (args: string[], e: NodeJS.ProcessEnv = env) =>
  spawnSync(process.execPath, [join(root, "scripts/check-site.ts"), ...args], {
    encoding: "utf8",
    env: e,
  });

function build(e: NodeJS.ProcessEnv): string {
  const out = mkdtempSync(join(tmpdir(), "sophia-site-"));
  const r = spawnSync(
    process.execPath,
    [join(root, "node_modules/astro/bin/astro.mjs"), "build", "--outDir", out],
    {
      cwd: root,
      encoding: "utf8",
      env: e,
    },
  );
  assert.equal(r.status, 0, `astro build 失败：\n${r.stdout}\n${r.stderr}`);
  return out;
}

before(() => {
  dist = build(env);
  ghDist = build(ghEnv);
});

test("真构建的产物通过检查：三个语言页都在", () => {
  const r = check(["--dist", dist]);
  assert.equal(r.status, 0, r.stderr);
  for (const f of ["index.html", "zh-hans/index.html", "zh-hant/index.html"])
    assert.ok(readFileSync(join(dist, f), "utf8").includes("<html"), f);
});

test("AC14：产物里没有境外 CDN，字体是自带的 woff2", () => {
  const html = readFileSync(join(dist, "zh-hans/index.html"), "utf8");
  assert.doesNotMatch(html, /fonts\.googleapis|cdnjs|unpkg|jsdelivr/);
  assert.match(html, /\/_astro\/[^"']*\.css/);
});

test("AC9：产物里出现残留 {占位符} 时失败并指出页面与占位符", () => {
  const copy = mkdtempSync(join(tmpdir(), "sophia-site-bad-"));
  cpSync(dist, copy, { recursive: true });
  const p = join(copy, "zh-hant/index.html");
  writeFileSync(p, readFileSync(p, "utf8").replace("<main>", "<main><p>{agent}</p>"));
  const r = check(["--dist", copy]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /zh-hant\/index\.html：残留占位符 \{agent\}/);
});

test("AC9：产物里出现白名单外的域名时失败并指出是哪个", () => {
  const copy = mkdtempSync(join(tmpdir(), "sophia-site-bad-"));
  cpSync(dist, copy, { recursive: true });
  const p = join(copy, "index.html");
  writeFileSync(
    p,
    readFileSync(p, "utf8").replace(
      "</head>",
      '<script src="https://cdn.example.com/a.js"></script></head>',
    ),
  );
  const r = check(["--dist", copy]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /index\.html：白名单外的域名 cdn\.example\.com/);
});

test("AC9：某语言的文案缺一个键时失败并指出是哪个键", () => {
  const loc = mkdtempSync(join(tmpdir(), "sophia-site-loc-"));
  cpSync(join(root, "locales"), loc, { recursive: true });
  const p = join(loc, "en.json");
  const en = JSON.parse(readFileSync(p, "utf8"));
  delete en.install.copy;
  writeFileSync(p, JSON.stringify(en));
  const r = check(["--dist", dist, "--locales", loc]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /en 缺 install\.copy/);
});

test("AC12：模型区的服务商数与预设对不上时失败（真产物里把「70+」改成「100+」）", () => {
  const copy = mkdtempSync(join(tmpdir(), "sophia-site-bad-"));
  cpSync(dist, copy, { recursive: true });
  const p = join(copy, "index.html");
  const html = readFileSync(p, "utf8");
  const floor = SITE.providerFloor;
  assert.match(html, new RegExp(`${floor}\\+ model providers`));
  // 全部换掉（首屏短片的读屏标签里也有这句）
  writeFileSync(p, html.replaceAll(`${floor}+ model providers`, "100+ model providers"));
  const r = check(["--dist", copy]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /index\.html：静态 HTML 里没有服务商数的说法/);
});

test("AC14：三块演示在静态 HTML 里就是一帧完整的画面（关 JS、减少动态时看到的）", () => {
  const html = readFileSync(join(dist, "zh-hans/index.html"), "utf8");
  const part = (id: string) =>
    html.slice(
      html.indexOf(`data-demo="${id}"`),
      html.indexOf("data-reset", html.indexOf(`data-demo="${id}"`)),
    );
  // 模型：做好的样子——名单里的 agent 一行一个、开关全开，结果句照实分两半
  const models = part("models");
  for (const a of SITE.agents)
    assert.match(models, new RegExp(`data-a="${a.id}"[\\s\\S]*?role="switch" aria-checked="true"`));
  assert.match(models, /<b>好了。<\/b>WorkBuddy 已生效，Codex、Claude 桌面应用重启后生效。/);
  assert.match(models, /已加上 DeepSeek/);
  // skill：「发现」三张卡（随包快照里的真名与装过的人）+ 矩阵
  const skills = part("skills");
  assert.match(skills, /find-skills[\s\S]*376\.4 万人安装过/);
  assert.equal((skills.match(/class="mx__row"/g) ?? []).length, 4);
  // 用量：开场 Claude、Codex 都选着，菜单栏两段，托盘两块
  const usage = part("usage");
  assert.match(usage, /菜单栏显示用量/);
  assert.equal((usage.match(/class="seg"/g) ?? []).length, 2);
  assert.equal((usage.match(/class="t-agent"/g) ?? []).length, 2);
});

test("R17.1、#456：首屏短片第 ② 拍的 agent 就是 SITE.agents，按各语言的显示名（Claude 桌面应用 / Claude Desktop）", () => {
  for (const [file, lang] of [
    ["index.html", "en"],
    ["zh-hans/index.html", "zh-Hans"],
    ["zh-hant/index.html", "zh-Hant"],
  ] as const) {
    const html = readFileSync(join(dist, file), "utf8");
    const hero = html.slice(html.indexOf('class="h-agents"'), html.indexOf('class="h-plaza"'));
    const names = [...hero.matchAll(/<div class="m-name"[^>]*>([^<]*)<\/div>/g)].map((m) => m[1]);
    assert.deepEqual(
      names,
      SITE.agents.map((a) => agentName(lang, a.id)),
      file,
    );
  }
});

test("#456 评审：图标键与只写动词的键都有读屏名（GitHub、「安装」带上 skill 名，照应用的说法）", () => {
  for (const [file, install] of [
    ["index.html", "Install find-skills"],
    ["zh-hans/index.html", "安装 find-skills"],
    ["zh-hant/index.html", "安裝 find-skills"],
  ] as const) {
    const html = readFileSync(join(dist, file), "utf8");
    assert.match(html, /class="nav__gh"[^>]*aria-label="GitHub"/, file);
    assert.match(html, new RegExp(`data-install aria-label="${install}"`), file);
  }
});

test("#456：首屏短片静态 HTML 里五拍字幕齐全，静止帧是字标 + 探头的猫（宽窄各一只矢量）+ 落字；关 JS 不出控件", () => {
  const html = readFileSync(join(dist, "zh-hans/index.html"), "utf8");
  assert.deepEqual(
    [...html.matchAll(/class="h-cap"[^>]*data-cap="(\w+)"/g)].map((m) => m[1]),
    ["b1", "b2", "b3", "b4", "b4b"],
  );
  // 下载区的静止帧也是同一只猫（另有一只），只数首屏的
  const film = html.slice(0, html.indexOf('id="install"'));
  assert.equal(film.match(/<g class="wm-cat">/g)?.length, 2);
  assert.match(html, /<p class="h-line"[^>]*>你的 agent(?:\u00a0|&nbsp;|&#160;)<em>配置管家。<\/em><\/p>/);
  // 只有「有 JS 且没开减少动态」时才标 data-live（控件、接管都看它）
  assert.match(html, /prefers-reduced-motion: reduce[\s\S]{0,80}setAttribute\("data-live"/);
  assert.doesNotMatch(html, /class="hf"[^>]*data-live/);
});

test("R12：下载区静态 HTML 是一帧完整的画面——线稿文件夹、扒在沿上的矢量猫（不带骨架的尾巴）、箱外的尾巴、两只爪；不再是位图", () => {
  for (const file of ["index.html", "zh-hans/index.html", "zh-hant/index.html"]) {
    const html = readFileSync(join(dist, file), "utf8");
    const sec = html.slice(
      html.indexOf('id="install"'),
      html.indexOf("</section>", html.indexOf('id="install"')),
    );
    assert.doesNotMatch(sec, /<img/, file);
    assert.equal(sec.match(/<g class="cat-still"/g)?.length, 1, file);
    assert.doesNotMatch(sec, /stroke-width="77.86"/, file);
    // 箱外的尾巴：墨身与外圈各一条，静止帧的路径在构建时填好
    assert.equal(sec.match(/class="tail-(rim|ink)" d="M160\.00 59\.00L/g)?.length, 2, file);
    assert.equal(sec.match(/class="paw"/g)?.length, 2, file);
    assert.match(sec, /<canvas class="art-cat"/, file);
    // 命令分两段（很窄时在 tap 路径前折行），读出来仍是整条命令
    assert.match(
      sec,
      /<code id="brew-cmd"><span class="seg">brew install --cask<\/span> <span class="seg">zhengjiaqiao\/tap\/sophia<\/span><\/code>/,
      file,
    );
  }
});

test("#286：带子路径 /sophia/ 构建的产物通过检查；站内链接、资源、canonical 都带上子路径", () => {
  const r = check(["--dist", ghDist], ghEnv);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(ghDist, "zh-hans/index.html"), "utf8");
  assert.match(html, /href="\/sophia\/_astro\/[^"]*\.css"/);
  assert.match(html, /<a href="\/sophia\/zh-hant\/" hreflang="zh-Hant"/);
  assert.match(
    html,
    /<link rel="canonical" href="https:\/\/zhengjiaqiao\.github\.io\/sophia\/zh-hans\/"/,
  );
  const css = readFileSync(
    join(ghDist, html.match(/href="\/sophia\/(_astro\/[^"]*\.css)"/)![1]),
    "utf8",
  );
  assert.match(css, /url\(\/sophia\/_astro\/[^)]*\.woff2\)/);
});

test("#286：带子路径构建的产物里有站内地址漏了子路径时失败并指出是哪个", () => {
  const copy = mkdtempSync(join(tmpdir(), "sophia-site-bad-"));
  cpSync(ghDist, copy, { recursive: true });
  const p = join(copy, "zh-hant/index.html");
  writeFileSync(p, readFileSync(p, "utf8").replace('href="/sophia/zh-hans/"', 'href="/zh-hans/"'));
  const r = check(["--dist", copy], ghEnv);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /zh-hant\/index\.html：站内地址 \/zh-hans\/ 没带子路径 \/sophia\//);
});

test("#548：正式地址的下载键是本站路径（两份各自跳转），GitHub Pages 那份直链 COS；跳转规则文件随构建产出", () => {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  for (const a of ["arm64", "x64"] as const) {
    assert.ok(html.includes(`href="${DOWNLOADS.path[a]}"`));
    assert.ok(!html.includes(DOWNLOADS.cos[a]));
  }
  assert.ok(existsSync(join(dist, "_redirects")));
  const gh = readFileSync(join(ghDist, "index.html"), "utf8");
  for (const a of ["arm64", "x64"] as const) assert.ok(gh.includes(`href="${DOWNLOADS.cos[a]}"`));
});

/// 取英文页 head 里内联的跳转脚本，在假的 window 里跑一遍，返回它跳去的地址
function runRedirect(
  file: string,
  w: { languages: string[]; cookie?: string; hash?: string },
): string[] {
  const html = readFileSync(file, "utf8");
  const script = html.match(/<head><meta charset="utf-8"><script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, `${file} 的 head 最前面应有语言跳转脚本`);
  const went: string[] = [];
  const window = {
    document: { cookie: w.cookie ?? "" },
    navigator: { languages: w.languages },
    location: { search: "", hash: w.hash ?? "", replace: (u: string) => went.push(u) },
  };
  runInNewContext(script, { window });
  return went;
}

test("#286：首页按浏览器语言跳转，选过的语言优先；只有英文页带这段脚本", () => {
  const home = join(ghDist, "index.html");
  assert.deepEqual(runRedirect(home, { languages: ["zh-CN"], hash: "#install" }), [
    "/sophia/zh-hans/#install",
  ]);
  assert.deepEqual(runRedirect(home, { languages: ["zh-TW"] }), ["/sophia/zh-hant/"]);
  assert.deepEqual(runRedirect(home, { languages: ["en-US"] }), []);
  assert.deepEqual(runRedirect(home, { languages: ["zh-CN"], cookie: "lang=en" }), []);
  assert.deepEqual(runRedirect(join(dist, "index.html"), { languages: ["zh-CN"] }), ["/zh-hans/"]);
  for (const f of ["zh-hans/index.html", "zh-hant/index.html"])
    assert.doesNotMatch(readFileSync(join(ghDist, f), "utf8"), /homeRedirect/);
});
