/// 站点配置：页面与检查脚本共用的一处事实。
/// 数字类说法一律从仓库数据算，不手写（spec R4）：最低系统版本取自应用配置，服务商数取自内置预设。
/// 这个文件要同时被 Astro（vite）与 node 脚本加载，所以 JSON 一律用 `with { type: "json" }` 引入。
import tauriConf from "../../src-tauri/tauri.conf.json" with { type: "json" };
import presets from "../../crates/core/data/provider-presets.json" with { type: "json" };
import { LATEST_DMG } from "../../packaging/cos-manifest.mjs";
import { LANGS, type Lang } from "./lib/langs.ts";
import { OFFICIAL_URL, siteUrl } from "./lib/siteUrl.ts";

/// "14.0" → "14"：整数版本不写小数
export const macosLabel = (v: string) => v.replace(/\.0+$/, "");
/// 向下取整到十：74 → 70（页面写「70 多家」）
export const floorToTen = (n: number) => Math.floor(n / 10) * 10;

/// 语言的自称（菜单里各语言按自己的写法显示）
const LANG_LABELS: Record<Lang, string> = {
  en: "English",
  "zh-Hans": "简体中文", // i18n-exempt: 语言的自称
  "zh-Hant": "繁體中文", // i18n-exempt: 语言的自称
};

const REPO = "https://github.com/zhengjiaqiao/sophia";

/// 腾讯云 COS 桶：取自应用更新的 COS 线路（tauri.conf.json 里那条 myqcloud.com 的清单地址），桶只写这一处
const COS_BASE = new URL(
  ".",
  tauriConf.plugins.updater.endpoints.find((u) => u.includes(".myqcloud.com/"))!,
).href;

/// 部署地址（SITE_URL，见 lib/siteUrl.ts）：GitHub Pages 带子路径 /sophia/，正式域名不带
const DEPLOY = siteUrl(process.env.SITE_URL);

/// 固定文件名的最新版 .dmg：COS 上是 LATEST_DMG 的键，GitHub Release 上是同一个文件名（发版时多传一份，#548）
const latestName = (key: string) => key.slice(key.lastIndexOf("/") + 1);
export const DOWNLOADS = {
  /// 本站路径：正式地址的两份各自跳转，服务器（境内）跳 COS（website/deploy/nginx/sophiakit.com.conf），
  /// Cloudflare Pages（境外）跳 GitHub（website/public/_redirects）
  path: { arm64: "/download/mac-arm64", x64: "/download/mac-x64" },
  cos: { arm64: COS_BASE + LATEST_DMG.aarch64, x64: COS_BASE + LATEST_DMG.x64 },
  github: {
    arm64: `${REPO}/releases/latest/download/${latestName(LATEST_DMG.aarch64)}`,
    x64: `${REPO}/releases/latest/download/${latestName(LATEST_DMG.x64)}`,
  },
} as const;

/// 页面上的下载链接：发在正式地址时指向本站路径（两边跳到各自的线路）；
/// GitHub Pages 跑不了跳转，直链 COS（境内能下）
export function downloadHrefFor(origin: string): { arm64: string; x64: string } {
  return origin === new URL(OFFICIAL_URL).origin ? DOWNLOADS.path : DOWNLOADS.cos;
}

export const SITE = {
  origin: DEPLOY.origin,
  /// 子路径（`/` 或 `/sophia/`）；站内链接一律经 href 加上它
  base: DEPLOY.base,
  href: DEPLOY.href,
  repo: REPO,
  links: {
    github: REPO,
    releases: `${REPO}/releases`,
    issues: `${REPO}/issues`,
    privacy: `${REPO}/blob/main/PRIVACY.md`,
    notice: `${REPO}/blob/main/NOTICE`,
  },
  /// ICP 备案号（原文，三种语言都显示这一串，不进文案目录）与工信部备案系统
  icp: { number: "新ICP备2026009550号-1", href: "https://beian.miit.gov.cn/" }, // i18n-exempt: 备案号原文
  brewCommand: "brew install --cask zhengjiaqiao/tap/sophia",
  minMacos: macosLabel(tauriConf.bundle.macOS.minimumSystemVersion),
  providerFloor: floorToTen(presets.providers.length),

  /// 下载链接（见 DOWNLOADS）：都指向固定文件名的最新版 .dmg，所以页面不写版本号、发版后网站不用改，关 JS 也能下
  downloadHref: downloadHrefFor(DEPLOY.origin),
  get downloadHrefs() {
    return [...new Set([this.downloadHref.arm64, this.downloadHref.x64])];
  },

  /// 构建检查允许出现的外部域名（R22：不依赖境外 CDN），**精确匹配、子域不算**。每一项为什么在：
  ///   github.com      仓库、Releases、PRIVACY 等链接（用户点出去的，不是页面加载的资源）
  ///   www.sophiakit.com  正式地址：canonical 与 hreflang（主域名只做跳转，页面里不出现，#187）
  ///   zhengjiaqiao.github.io  备案下来之前发到 GitHub Pages 时的地址：canonical 与 hreflang（#286）
  ///   COS 桶的默认域名  下载键直链的 .dmg（用户点出去的，不是页面加载的资源）
  ///   www.w3.org      SVG 的 xmlns 命名空间，不是请求
  /// GSAP 的 gsap.com 只作为字符串出现在许可声明与告警文字里，不在这里放行，见 scripts/check-site.ts 的 INERT_HOSTS
  allowedHosts: [
    "github.com",
    "www.sophiakit.com",
    "beian.miit.gov.cn", // i18n-exempt: 页脚备案号链接，用户点出去的
    "zhengjiaqiao.github.io",
    new URL(COS_BASE).host,
    "www.w3.org",
  ],

  /// R17.1：模型区与首屏短片里写的 agent，都得是真能接第三方模型的（应用 model_providers/picks.rs 的 MODEL_AGENTS）。
  /// 名单只在这里写一处；显示名不在这里，取 lib/appCopy.ts 的 agentName（「Claude 桌面应用」三语不同，#456）。
  /// `restart`：打开后要重启它才读到新配置（Codex、Claude 桌面应用；WorkBuddy 自己重读，马上生效）
  agents: [
    { id: "codex", restart: true },
    { id: "claude", restart: true },
    { id: "workbuddy", restart: false },
  ],

  /// 语言菜单与 hreflang 用：码、路径、hreflang 来自 lib/langs.ts（唯一定义），这里只加自称
  langs: LANGS.map((l) => ({ ...l, label: LANG_LABELS[l.code] })),
} as const;
