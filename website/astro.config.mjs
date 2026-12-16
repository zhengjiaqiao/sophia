import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import { siteUrl } from "./src/lib/siteUrl.ts";

// 部署地址由 SITE_URL 指定（见 src/lib/siteUrl.ts）：GitHub Pages 构建时带子路径 /sophia/，资源与样式里的地址跟着走
const deploy = siteUrl(process.env.SITE_URL);

// 静态输出：三个语言页在构建时生成（/、/zh-hans/、/zh-hant/），关掉 JS 也能读到全部文案与下载链接。
// format preserve：index.astro 照样出 index.html，404.astro 出同目录的 404.html（不是 404/index.html），
// Cloudflare Pages 按就近的 404.html 回、nginx 按路径前缀选，三种语言各一份（#189）
export default defineConfig({
  site: deploy.origin,
  base: deploy.base,
  output: "static",
  trailingSlash: "always",
  build: { format: "preserve" },
  vite: {
    resolve: {
      // 应用的 tokens.css（../src/tokens.css）里 @import 了 @fontsource 的 woff2 字体；
      // 它在 website/ 之外，解析不到 website/node_modules，这里指过来。字体随站发布，不走 CDN（R22）
      alias: { "@fontsource": fileURLToPath(new URL("./node_modules/@fontsource", import.meta.url)) },
    },
    server: { fs: { allow: [".."] } },
  },
});
