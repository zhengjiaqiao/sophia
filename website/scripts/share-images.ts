#!/usr/bin/env node
/// 分享图（#189，spec 2026-10-06-website R7「截图、分享卡、首屏第一眼都是这一帧」）：每种语言一张 1200 × 630 的 PNG，
/// 内容是首屏短片的静止帧（字标 + 探头的猫 + 落字），放在 public/og/（路径见 lib/langs.ts 的 shareImageOf），页面 head 的 og:image 指向它。
/// 图随仓库提交，不在构建时生成（构建机上不一定有浏览器）；字标、猫或落字改了就重跑一次：
///   cd website && npm run build && node scripts/share-images.ts
/// 做法：本机起一个只读的静态服务（dist），往页面里注一段样式，让舞台铺满 1200 × 630、其余不显示；
/// 用本机 Chrome 无界面截图，页面里的脚本先去掉（看到的就是关 JS 时的静止帧），无界面默认浅色。
/// 舞台铺宽以后字标仍按 700 宽舞台（10:9，高 630）的比例画，位置与字号与页面上的静止帧一致。
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fileOf, LANGS, shareImageOf } from "../src/lib/langs.ts";

export const SHARE_SIZE = { width: 1200, height: 630 } as const;

/// 字标宽：页面上舞台 10:9 时是舞台宽的 72%；铺成 1200 × 630 后按高 630 的 10:9 舞台（宽 700）折回
const WM_WIDTH = `${(72 * (SHARE_SIZE.height * (10 / 9))) / SHARE_SIZE.width}%`;

const SHARE_CSS = `<style>
  html, body { margin: 0 !important; overflow: hidden !important; background: none !important; }
  .nav { display: none !important; }
  .hf .stage {
    position: fixed !important; inset: 0 !important; z-index: 99999;
    width: ${SHARE_SIZE.width}px !important; height: ${SHARE_SIZE.height}px !important;
    aspect-ratio: auto !important; border-radius: 0 !important; box-shadow: none !important;
  }
  .hf .h-wm { width: ${WM_WIDTH} !important; }
</style>`;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

function serve(dist: string) {
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let path = normalize(join(dist, decodeURIComponent(url.pathname)));
    if (!path.startsWith(dist)) return void res.writeHead(403).end();
    try {
      if (statSync(path).isDirectory()) path = join(path, "index.html");
      let body: Buffer | string = readFileSync(path);
      // 去掉脚本＝关 JS 时的样子（Chrome 的 scriptEnabled=false 会让无界面截图什么也不出）
      if (path.endsWith(".html"))
        body = body
          .toString("utf8")
          .replace(/<script\b[\s\S]*?<\/script>/gi, "")
          .replace("</head>", `${SHARE_CSS}</head>`);
      res
        .writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" })
        .end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
}

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const dist = join(root, "dist");
  const server = serve(dist).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as AddressInfo;
  mkdirSync(join(root, "public", "og"), { recursive: true });
  // 单独的用户目录：不带它时，本机开着的 Chrome 会把这次调用接过去、什么也不截
  const profile = mkdtempSync(join(tmpdir(), "sophia-share-"));
  try {
    for (const { code } of LANGS) {
      const out = join(root, "public", shareImageOf(code));
      const page = `http://127.0.0.1:${port}/${fileOf(code)}`;
      // 浏览器子进程异步跑：静态服务在同一个事件循环里应答，不能用同步调用堵住它
      await new Promise<void>((done, fail) => {
        const child = execFile(CHROME, [
          "--headless=new",
          `--user-data-dir=${profile}`,
          "--disable-gpu",
          "--hide-scrollbars",
          "--force-device-scale-factor=1",
          "--force-prefers-reduced-motion",
          `--window-size=${SHARE_SIZE.width},${SHARE_SIZE.height}`,
          "--virtual-time-budget=4000",
          `--screenshot=${out}`,
          page,
        ]);
        child.on("exit", (c) =>
          c === 0 ? done() : fail(new Error(`Chrome 退出码 ${c}：${page}`)),
        );
      });
      console.log(`${code} → ${out}`);
    }
  } finally {
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
}
