/// 首屏短片与三块演示共用的标志（单色、currentColor），只此一份：agent 标志照抄应用 src/ui/AgentIcon.tsx 的官方 path
/// （那是 .tsx，官网不能直接引），状态小脸的 16 网格照抄 src/ui/UsageFace.tsx，测试逐条核对它们还在应用的源文件里；
/// WorkBuddy 没有标志，照规范画首字母方块。模型提供商的标志由构建时从应用的 brandMarks.ts 取（`brandSvg`），
/// Sophia 托盘图标由构建时从 assets/logo/tray.svg 取（`trayGlyph`），都不在这里抄。
/// 浏览器脚本也 import 这个文件，所以不引任何 JSON、SVG 文件或大数据。
import { parseLogo } from "./heroData.ts";

export const KNOT =
  "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z";
export const CLAUDE_PATH =
  "M8 1.3v13.4M4.3 13.1L11.7 2.9M2.5 9.8l11-3.6M2.5 6.2l11 3.6M4.3 2.9l7.4 10.2";
export const CURSOR_PATHS = [
  "M8 1.6l5.5 3.2v6.4L8 14.4 2.5 11.2V4.8Z",
  "M8 8v6.4M8 8l5.5-3.2M8 8L2.5 4.8",
];
export const GEMINI_PATH =
  "M8 1.1C8.5 5.1 10.9 7.5 14.9 8C10.9 8.5 8.5 10.9 8 14.9C7.5 10.9 5.1 8.5 1.1 8C5.1 7.5 7.5 5.1 8 1.1Z";

const svg = (attrs: string, body: string) => `<svg ${attrs} aria-hidden="true">${body}</svg>`;

const GLYPHS: Record<string, string> = {
  codex: svg('viewBox="-1.5 -1.5 27 27" fill="currentColor"', `<path d="${KNOT}"/>`),
  claude: svg(
    'viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"',
    `<path d="${CLAUDE_PATH}"/>`,
  ),
  cursor: svg(
    'viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"',
    CURSOR_PATHS.map((d) => `<path d="${d}"/>`).join(""),
  ),
  gemini: svg('viewBox="0 0 16 16" fill="currentColor"', `<path d="${GEMINI_PATH}"/>`),
  workbuddy: '<span class="initial" aria-hidden="true">W</span>',
};
/// 同一个标志的别名：Claude Code、Claude 桌面应用都是 Claude 的星；Gemini CLI 的 id
GLYPHS["claude-code"] = GLYPHS.claude;
GLYPHS["gemini-cli"] = GLYPHS.gemini;

/// 一枚标志的 SVG（首屏短片放进自己的 .glyph 里）
export function glyph(id: string): string {
  const g = GLYPHS[id];
  if (!g) throw new Error(`no glyph ${id}`);
  return g;
}

/// 一枚标志（包在 .ico 里，尺寸由样式定）
export const ico = (id: string): string => `<span class="ico">${glyph(id)}</span>`;

/// Sophia 托盘图标：assets/logo/tray.svg 的两条路径（重影留透明度），单色 currentColor。
/// 构建时传入文件内容（`?raw`）；浏览器里要画的由组件取好放进 data-labels
export function trayGlyph(traySvg: string): string {
  const t = parseLogo(traySvg);
  const paths = t.paths
    .map(
      (p) =>
        `<path d="${p.d}" transform="${p.transform}"${p.opacity ? ` fill-opacity="${p.opacity}"` : ""}/>`,
    )
    .join("");
  return svg(`viewBox="${t.viewBox}" fill="currentColor"`, paths);
}

/// 状态小脸画哪一档（应用 core 的 `QuotaFace`，#628 六档）：剩 > 80% 墨镜、50–80% 笑眯眼、30–50% 圆点眼、10–30% 竖眼、
/// 0–10% 竖眼加汗、用尽叉叉眼
export type FaceLevel = "full" | "plenty" | "half" | "low" | "last" | "out";

/// 剩余百分比 → 画哪一档（同 core usage/format.rs 的 quota_face，按已用：< 20、< 50、< 70、< 90、< 100、用尽，这里按剩余换算）
export const faceOf = (rem: number): FaceLevel =>
  rem > 80
    ? "full"
    : rem > 50
      ? "plenty"
      : rem > 30
        ? "half"
        : rem > 10
          ? "low"
          : rem > 0
            ? "last"
            : "out";

/// 一档的底色记号（应用 src/tokens.css）：用尽和剩 10% 以内同一个玫瑰色，靠五官分（同应用 ui.css 的 .ss-face--out）
export const moodVar = (f: FaceLevel): string => `--mood-${f === "out" ? "last" : f}`;

/// 状态小脸的 16 网格五官（应用 src/ui/UsageFace.tsx 的 G16，原样）：用量区托盘与首屏短片的托盘小脸共用
export const FACE16: Record<FaceLevel, string> = {
  full: '<g class="so"><rect x="4" y="6" width="8" height="1.2"/><rect x="4" y="6" width="3.2" height="2.4" rx="1"/><rect x="8.8" y="6" width="3.2" height="2.4" rx="1"/></g><path class="ln" d="M5.65 10Q8 12.35 10.35 10"/>',
  plenty:
    '<path class="ln" d="M5 7.5q1.05-1.5 2.1 0M8.9 7.5q1.05-1.5 2.1 0"/><path class="ln" d="M5.8 10.3Q8 11.45 10.2 10.3"/>',
  half: '<g class="so"><circle cx="6" cy="7.2" r="1"/><circle cx="10" cy="7.2" r="1"/></g><path class="ln" d="M5.9 10.6h4.2"/>',
  low: '<g class="so"><rect x="5" y="5.4" width="2" height="3.4" rx="1"/><rect x="9" y="5.4" width="2" height="3.4" rx="1"/></g><path class="ln" d="M5.9 10.85Q8 9.9 10.1 10.85"/>',
  last: '<g class="so"><rect x="5" y="5.4" width="2" height="3.4" rx="1"/><rect x="9" y="5.4" width="2" height="3.4" rx="1"/><path d="M12.9 2.6q1.4 1.8 0 2.9q-1.4-1.1 0-2.9z"/></g><path class="ln" d="M5.9 11Q8 9.35 10.1 11"/>',
  out: '<path class="ln" d="M4.9 6.3l1.8 1.8M6.7 6.3l-1.8 1.8M9.3 6.3l1.8 1.8M11.1 6.3l-1.8 1.8"/><ellipse class="so" cx="8" cy="10.7" rx="1.1" ry=".9"/>',
};

/// 提供商标志：brandMarks.ts 的一项（viewBox + path）画成单色 SVG，包在 .ico 里
export function brandSvg(mark: {
  viewBox: string;
  paths: ReadonlyArray<string | { d: string; opacity: number }>;
  rule?: "nonzero";
}): string {
  const paths = mark.paths
    .map((p) =>
      typeof p === "string" ? `<path d="${p}"/>` : `<path d="${p.d}" fill-opacity="${p.opacity}"/>`,
    )
    .join("");
  const rule = mark.rule === "nonzero" ? "" : ' fill-rule="evenodd"';
  return `<span class="ico">${svg(`viewBox="${mark.viewBox}" fill="currentColor"${rule}`, paths)}</span>`;
}

export const CHEV =
  '<svg class="chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 3.8l2.5 2.5 2.5-2.5"/></svg>';
export const OK =
  '<svg class="ok" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.3 6.3l2.4 2.4 5-5.2"/></svg>';
