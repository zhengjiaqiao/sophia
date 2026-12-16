/// 首屏短片里的图形（原型 concepts.src.html 原样）：状态大脸与托盘小脸（16 网格、agent 标志、托盘图标都取 marks.ts）、
/// 用掉额度的四件事的图标与碎片。都是静态 SVG 字符串，Astro（静态 HTML）与客户端脚本共用；颜色全用 currentColor 或类名。
import { FACE16, moodVar, type FaceLevel } from "./marks.ts";

/// 大脸（照 src/ui/UsageFace.tsx 的 20 网格，六档的五官形状原样），拆成可以单独动的几组。
/// id 带上实例名：页面里还有别的脸时，共用 id 的 url(#fillclip) 会指到第一张
export const bigFace = (
  uid: string,
): string => `<svg class="bigface" viewBox="0 0 20 20" aria-hidden="true">
<defs><clipPath id="lens-${uid}"><rect x="5" y="8" width="4" height="3" rx="1.2"/><rect x="11" y="8" width="4" height="3" rx="1.2"/></clipPath></defs>
<clipPath id="fillclip-${uid}"><rect class="fillrect" x="0" y="20" width="20" height="22"/></clipPath>
<circle class="bg" cx="10" cy="10" r="9.5"/>
<circle class="bg2" cx="10" cy="10" r="9.5" fill="none" clip-path="url(#fillclip-${uid})"/>
<g class="e-sq"><path class="ln" d="M6.4 9.4q1.2-1.7 2.4 0M11.2 9.4q1.2-1.7 2.4 0"/></g>
<g class="e-rd so"><circle cx="7.5" cy="9" r="1.05"/><circle cx="12.5" cy="9" r="1.05"/></g>
<g class="e-v so"><rect x="6" y="7" width="2" height="4" rx="1"/><rect x="12" y="7" width="2" height="4" rx="1"/></g>
<g class="e-x"><path class="ln" d="M6.2 8l2.2 2.2M8.4 8l-2.2 2.2"/><path class="ln" d="M11.6 8l2.2 2.2M13.8 8l-2.2 2.2"/></g>
<path class="mo m-full ln" d="M7.15 12.6Q10 15.45 12.85 12.6"/>
<path class="mo m-plenty ln" d="M7.3 12.95Q10 14.35 12.7 12.95"/>
<path class="mo m-half ln" d="M7.4 13.3h5.2"/>
<path class="mo m-low ln" d="M7.4 13.6Q10 12.4 12.6 13.6"/>
<path class="mo m-last ln" d="M7.4 13.8Q10 11.75 12.6 13.8"/>
<ellipse class="mo m-out so" cx="10" cy="13.4" rx="1.3" ry="1.1"/>
<path class="trail ln" d="M16.72 5.29A8.2 8.2 0 0 1 15.8 15.8" opacity="0"/>
<path class="sweat so" d="M15.9 3.6q1.6 2.1 0 3.4q-1.6-1.3 0-3.4z"/>
<g class="dizzy so"><circle r=".55"/><circle r=".45"/><circle r=".5"/></g>
<g class="glasses"><g class="so"><rect x="5" y="8" width="10" height="1.4"/><rect x="5" y="8" width="4" height="3" rx="1.2"/><rect x="11" y="8" width="4" height="3" rx="1.2"/></g>
<g clip-path="url(#lens-${uid})"><g class="glint"><g transform="rotate(28 10 10)"><rect x="-4.2" y="3" width="3.6" height="14" fill="#fff" fill-opacity=".22"/><rect x="-3" y="3" width="1.3" height="14" fill="#fff" fill-opacity=".95"/><rect x="-0.9" y="3" width=".45" height="14" fill="#fff" fill-opacity=".8"/></g></g></g>
<path class="spark" d="M0-1.7L.32-.32 1.7 0 .32.32 0 1.7-.32.32-1.7 0-.32-.32Z" fill="#fff" transform="translate(14.4 8.1)" opacity="0"/></g>
</svg>`;

/// 托盘小脸：16 网格五官取 marks.ts 的 FACE16（同应用），线条稍粗一点
export const tinyFace = (lv: FaceLevel): string =>
  `<svg class="tiny bigface" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7.6" style="fill:var(${moodVar(lv)})"/>${FACE16[lv].replace(/class="ln"/g, 'class="ln" style="stroke-width:1.2"')}</svg>`;

export type TaskKey = "code" | "doc" | "ppt" | "sheet";

/// 用掉额度的四件事，按片里按下的先后
export const TASKS: readonly TaskKey[] = ["code", "doc", "ppt", "sheet"];

/// 每件事一枚选择片上的图标（墨色线条）
export const TASK_ICON: Record<TaskKey, string> = {
  code: `<svg viewBox="0 0 24 24"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14"/></svg>`,
  doc: `<svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 11h6M9 14.5h6M9 18h4"/></svg>`,
  ppt: `<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="1.5"/><path d="M7 9h6M7 12.5h4M15 11v3M12 17v3M9 20h6"/></svg>`,
  sheet: `<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M3 10h18M3 14.5h18M9 5v14M15 5v14"/></svg>`,
};

/// 快进到 5 小时后（额度用完时那一枚键）
export const SKIP_ICON = `<svg viewBox="0 0 24 24"><path d="M4 6.5l7 5.5-7 5.5zM13 6.5l7 5.5-7 5.5z"/></svg>`;

/// 写代码喷出去的是一串等宽字符
export const CODE_GLYPHS: readonly string[] = [
  "{",
  "}",
  "=>",
  ";",
  "</>",
  "()",
  "fn",
  "[]",
  "&&",
  "++",
  "::",
  "if",
  "=",
  "//",
  "let",
  "0x",
  "<",
  ">",
];

/// 其余三件事的碎片是小物件（样式在 hero-film.css 的 .pt-doc / .pt-ppt / .pt-sheet）：
/// 文档是一页纸上几行灰字，PPT 是一张有标题条和灰色图表块的小幻灯片，表格是一个描边格子
export const PIECE_HTML: Record<Exclude<TaskKey, "code">, string> = {
  doc: "<i></i><i></i><i></i><i></i>",
  ppt: "<b></b><i><s></s><s></s><s></s></i>",
  sheet: "",
};
