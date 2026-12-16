/// 用量区演示的标记：「菜单栏显示用量」的设置 + 菜单栏 + 托盘面板。Astro 出静态的一帧（开场的样子），
/// 浏览器脚本复位、改设置时用同一份。文案构建时取好（应用界面上的字取自应用目录）。
import { esc, fillSpaced } from "../lib/template.ts";
import { FACE16, ico, moodVar, type FaceLevel } from "./marks.ts";
import {
  effMode,
  menubar,
  STACK_FONT,
  tabsView,
  tray,
  type ItemId,
  type Level,
  type Mode,
  type Size,
  type UsageState,
} from "./usageDemo.ts";

export interface UsageLabels {
  title: string;
  show: string;
  max: string;
  modes: Record<Mode, string>;
  size: string;
  sizes: Record<Size, string>;
  /** [[name]]显示几个 / [[name]]叠放字号（页签组的读屏名） */
  layoutLabel: string;
  sizeLabel: string;
  trayTitle: string;
  trayAll: string;
  modelsTitle: string;
  open: string;
  quit: string;
  /** 剩 [[percent]] */
  remaining: string;
  usedUp: string;
  faces: Record<Level, string>;
  /** Sophia 托盘图标的 SVG（构建时从 assets/logo/tray.svg 取，marks.ts 的 trayGlyph） */
  trayIcon: string;
  /** 菜单栏这一条的读屏名（Sophia 菜单栏） */
  barLabel: string;
  /** 菜单栏左边的系统菜单与时钟 */
  menus: string[];
  clock: string;
  /** 托盘「第三方模型」里的两行：Codex、Claude 桌面应用 */
  models: { id: string; name: string; label: string }[];
  /** 每一项：名字、几分钟前更新、每个窗口的名字与重置时间（构建时按应用目录写好） */
  items: { id: ItemId; name: string; updated: string; wins: { label: string; reset: string }[] }[];
}

/// 托盘小脸：画哪一档按 face（六档），读屏名是 level（四档）的词，同应用 UsageFace
export const faceSVG = (face: FaceLevel, label: string) =>
  `<svg class="mood" viewBox="0 0 16 16" role="img" aria-label="${esc(label)}"><circle class="bg" cx="8" cy="8" r="7.6" style="fill:var(${moodVar(face)})"/>${FACE16[face]}</svg>`;

const WIFI =
  '<span class="sysg" aria-hidden="true"><svg viewBox="0 0 16 12"><path d="M1.5 4.6a9.5 9.5 0 0 1 13 0M3.9 7.1a6 6 0 0 1 8.2 0M6.3 9.5a2.4 2.4 0 0 1 3.4 0"/></svg></span>';

const item = (L: UsageLabels, id: ItemId) => L.items.find((x) => x.id === id)!;

/// 菜单栏 Sophia 图标后的分段
export function segsHTML(s: UsageState): string {
  return menubar(s)
    .map((seg) => {
      const nums = seg.stacked
        ? `<span class="nums st" style="font-size:${STACK_FONT[s.size]}px">${seg.lines.map((l) => `<span>${esc(l)}</span>`).join("")}</span>`
        : `<span class="nums">${esc(seg.lines[0])}</span>`;
      return `<span class="seg" data-seg="${seg.id}">${ico(seg.id)}${nums}</span>`;
    })
    .join("");
}

/// 托盘面板里一项的一块
export function blockHTML(s: UsageState, L: UsageLabels, id: ItemId): string {
  const b = tray({ ...s, sel: [id] })[0];
  const it = item(L, id);
  const wins = b.wins
    .map((w, i) => {
      const pct = w.rem > 0 ? fillSpaced(L.remaining, { percent: `${w.rem}%` }) : L.usedUp;
      return `<div class="t-win${w.bold ? " bold" : ""}"><div class="t-line"><span class="lb">${esc(it.wins[i].label)}</span><span class="tx"><span class="pct">${esc(pct)}</span><span class="rs"> · ${esc(it.wins[i].reset)}</span></span></div>
<div class="t-gauge">${faceSVG(w.face, L.faces[w.level])}<span class="t-bar"><i style="width:${w.rem}%"></i></span></div></div>`;
    })
    .join("");
  return `<div class="t-agent" data-b="${id}"><div class="t-in"><div class="t-head">${ico(id)}<b>${esc(it.name)}</b><small>${esc(it.updated)}</small></div><div class="t-wins">${wins}</div></div></div>`;
}

const tabHTML = (attr: string, v: string, text: string, on: boolean, hidden = false) =>
  `<button type="button" class="tabs__tab${on ? " on" : ""}" ${attr}="${v}" aria-pressed="${on}"${hidden ? " hidden" : ""}>${esc(text)}</button>`;

export function usageStage(s: UsageState, L: UsageLabels): string {
  const tv = tabsView(s);
  const m = effMode(s);
  const claude = item(L, "claude").name;
  const chips = L.items
    .map(
      (it) =>
        `<button type="button" class="chip${s.sel.includes(it.id) ? " on" : ""}" data-u="${it.id}" aria-pressed="${s.sel.includes(it.id)}">${ico(it.id)}<span>${esc(it.name)}</span></button>`,
    )
    .join("");
  const modeTabs = (["one", "side", "stack"] as const)
    .map((k) => tabHTML("data-m", k, L.modes[k], k === m, k === "side" && !tv.side))
    .join("");
  const sizeTabs = (["small", "medium", "large"] as const)
    .map((k) => tabHTML("data-z", k, L.sizes[k], k === s.size))
    .join("");
  const caps = L.models
    .map(
      (c) =>
        `<div class="t-cap">${ico(c.id)}<span>${esc(c.name)}</span><span class="sp"></span><button type="button" class="tsw" role="switch" aria-checked="true" aria-label="${esc(c.label)}"><i></i></button></div>`,
    )
    .join("");
  return `<div class="mbar" role="group" aria-label="${esc(L.barLabel)}"><span class="menus" aria-hidden="true">${L.menus.map((x, i) => (i ? `<span>${esc(x)}</span>` : `<b>${esc(x)}</b>`)).join("")}</span><span class="sp"></span>
<span class="sophia"><span class="ico">${L.trayIcon}</span><span class="segs">${segsHTML(s)}</span></span>${WIFI}<span class="clock">${esc(L.clock)}</span></div>
<div class="face uset app">
<div class="ttl">${esc(L.title)}</div>
<div class="flabel">${esc(L.show)}</div>
<div class="chips">${chips}</div>
<div class="max">${esc(L.max)}</div>
<div class="sec${tv.claude ? "" : " off"}"><span class="nm">${ico("claude")}${esc(claude)}</span><span class="tabs" data-tabs role="group" aria-label="${esc(fillSpaced(L.layoutLabel, { name: claude }))}"><span class="tabs__thumb"></span>${modeTabs}</span>
<div class="sizerow${tv.size ? " open" : ""}"><span class="lbl">${esc(L.size)}</span><span class="tabs" data-size role="group" aria-label="${esc(fillSpaced(L.sizeLabel, { name: claude }))}"><span class="tabs__thumb"></span>${sizeTabs}</span></div></div>
</div>
<div class="tray">
<div class="t-title"${s.sel.length ? "" : " hidden"}>${esc(L.trayTitle)}</div>
<div class="t-blocks">${s.sel.map((id) => blockHTML(s, L, id)).join("")}</div>
<div class="t-item">${esc(L.trayAll)}</div>
<div class="t-rule"></div>
<div class="t-title">${esc(L.modelsTitle)}</div>
${caps}
<div class="t-rule"></div>
<div class="t-item">${esc(L.open)}</div><div class="t-item">${esc(L.quit)}</div>
</div>`;
}
