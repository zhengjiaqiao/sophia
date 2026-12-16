/// skill 区演示的标记：「发现」三张卡 + 「我的」矩阵。Astro 出静态的一帧，浏览器脚本复位、加行时用同一份。
/// 文案构建时取好（应用界面上的字取自应用目录），句中浏览器里再填的写成 `[[x]]`。
import { esc, fillSpaced, joinList } from "../lib/template.ts";
import { ico, OK } from "./marks.ts";
import { counts, deleteLosers, type Cell, type MxRow, type SkillsState } from "./skillsDemo.ts";

/// 随个数变的一句（英文分单复数；中文两份相同）
export type Plural = { one: string; other: string };

export interface SkillsLabels {
  lang: string;
  seps: { enum: string; and: string };
  discover: string;
  install: string;
  /** 「安装」键的读屏名：安装[[name]]（应用 market.install.title） */
  installName: string;
  installed: string;
  official: string;
  nameCol: string;
  undo: string;
  legend: Record<Cell, string>;
  /** 悬停在格子上的一句：加到[[agent]] / 从[[agent]]移除 / 链接失效… / 原件在[[agent]]中 · 删除…（照应用） */
  verb: Record<Cell, string>;
  /** 原件：删了没有别的 agent 会失去它（不弹框）时动词不带「…」 */
  verbOwnNow: string;
  /** 删原件的确认框（应用 `deleteCellConfirm`）：标题、原因（经软链接用它的，至多两家，再多写「等 N 个」）、整句、两颗键 */
  delTitle: string;
  delLink: Plural;
  delLinkMany: Plural;
  delOne: Plural;
  delConfirm: string;
  cancel: string;
  /** 已删除[[names]] */
  toastDeleted: string;
  /** [[name]]，[[agent]]：[[state]] */
  cellLabel: string;
  /** 加到[[agents]] / 从[[agents]]移除 */
  toastAdd: string;
  toastRemove: string;
  /** 已安装[[names]] */
  toastInstalled: string;
  cards: { name: string; repo: string; official: boolean; heat: string }[];
  agents: { id: string; name: string }[];
}

/// 格子记号照应用（#488 D-a，`src/ui/StateDot.tsx`）：原件与已加上都是 12px 实心圆（10 方视框里 r 6、溢出 1），
/// 已加上（软链接）在圆里用遮罩挖空一枚斜链环，透出格子此刻的底。遮罩全页一份（`LINK_DEFS`，矩阵开头），
/// 链环是 lucide `link` 的两段路径（同应用 `src/ui/icons.tsx` 的 `LINK_PATHS`），画框 7.4、画出来的线宽 1.15
const LINK_MASK = "demo-link";
const LINK_K = 7.4 / 24;
const LINK_OFF = 5 - 12 * LINK_K;
const LINK_DEFS = `<svg class="defs" width="0" height="0" aria-hidden="true" focusable="false"><defs><mask id="${LINK_MASK}" maskUnits="userSpaceOnUse" x="-2" y="-2" width="14" height="14"><rect x="-2" y="-2" width="14" height="14" fill="white"/><g transform="translate(${LINK_OFF.toFixed(4)} ${LINK_OFF.toFixed(4)}) scale(${LINK_K.toFixed(4)})" fill="none" stroke="black" stroke-width="${(1.15 / LINK_K).toFixed(4)}" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></g></mask></defs></svg>`;
const LINKED_FILL = `<g class="fl"><circle cx="5" cy="5" r="6" mask="url(#${LINK_MASK})"/></g>`;
const DOT = `<svg viewBox="0 0 10 10" aria-hidden="true"><circle class="rg" cx="5" cy="5" r="4.35"/><circle class="core" cx="5" cy="5" r="6"/>${LINKED_FILL}</svg>`;
const LEGEND_DOT: Record<Cell, string> = {
  linked: `<svg viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="6" fill="var(--ink)" mask="url(#${LINK_MASK})"/></svg>`,
  missing:
    '<svg viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4.35" fill="none" stroke="var(--ctl-edge)"/></svg>',
  own: '<svg viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="6" fill="var(--ink)"/></svg>',
  broken:
    '<svg viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4.35" fill="none" stroke="var(--bad)" stroke-width="1.3" stroke-dasharray="5.33 1.5" transform="rotate(-45 5 5)"/></svg>',
};

/// 悬停那一句。原件格看这一行有没有别的 agent 会失去它：有就带「…」（还要确认一步），没有就不带
export const verbText = (L: SkillsLabels, s: Cell, col: number, losers = 1) =>
  fillSpaced(s === "own" && losers === 0 ? L.verbOwnNow : L.verb[s], { agent: L.agents[col].name });

const plural = (L: SkillsLabels, p: Plural, n: number) =>
  new Intl.PluralRules(L.lang).select(n) === "one" ? p.one : p.other;

/// 删原件确认框的那一句原因：「Codex 和 Gemini CLI 的软链接指向这里，删除后将无法使用它。」（三家及以上「A、B 等 3 个 agent」）
export function deleteReasonText(L: SkillsLabels, cols: number[]): string {
  const names = cols.map((i) => L.agents[i].name);
  const reason =
    names.length > 2
      ? fillSpaced(plural(L, L.delLinkMany, names.length), {
          agents: joinList(names.slice(0, 2), L.lang, L.seps, "enum"),
          count: names.length,
        })
      : fillSpaced(plural(L, L.delLink, names.length), {
          agents: joinList(names, L.lang, L.seps, "and"),
        });
  return fillSpaced(plural(L, L.delOne, names.length), { reason });
}

/// 删原件的确认框（应用 `Confirm`，标准 384 宽，窗口正中 → 舞台正中）：标题、一句原因、「取消」（默认键）与墨键「删除」
export function deleteConfirmHTML(L: SkillsLabels, s: SkillsState, row: string): string {
  return `<div class="cveil" data-close></div>
<div class="confirm" role="alertdialog" aria-modal="true" aria-labelledby="demo-del-t" aria-describedby="demo-del-b">
<h3 class="confirm__title" id="demo-del-t">${esc(fillSpaced(L.delTitle, { skill: row }))}</h3>
<p class="confirm__body" id="demo-del-b">${esc(deleteReasonText(L, deleteLosers(s, row)))}</p>
<div class="confirm__foot"><button type="button" class="abtn" data-cancel>${esc(L.cancel)}</button><button type="button" class="abtn ink" data-delete>${esc(L.delConfirm)}</button></div>
</div>`;
}

export const deletedToastHTML = (L: SkillsLabels, name: string) =>
  OK + esc(fillSpaced(L.toastDeleted, { names: name }));

/// 格子的读屏名：「brainstorming，Codex：已加上」；原件格说点了会怎样（「原件在 Claude Code 中 · 删除…」）
export const cellLabelText = (L: SkillsLabels, row: string, col: number, s: Cell) =>
  fillSpaced(L.cellLabel, {
    name: row,
    agent: L.agents[col].name,
    state: s === "own" ? verbText(L, "own", col) : L.legend[s],
  });

/// 单格操作后的提示条：一句，agent 名字前带它的标志；加上时开头一个对勾
export function cellToastHTML(L: SkillsLabels, col: number, linked: boolean): string {
  const a = L.agents[col];
  const text = esc(fillSpaced(linked ? L.toastAdd : L.toastRemove, { agents: a.name }));
  return (linked ? OK : "") + text.replace(esc(a.name), `${ico(a.id)}${esc(a.name)}`);
}

export const installedToastHTML = (L: SkillsLabels, name: string) =>
  OK + esc(fillSpaced(L.toastInstalled, { names: name }));

export function cardButtonHTML(L: SkillsLabels, installed: boolean, name: string): string {
  return installed
    ? `<span class="done">${OK}${esc(L.installed)}</span>`
    : `<button type="button" class="abtn c" data-install aria-label="${esc(fillSpaced(L.installName, { name }))}">${esc(L.install)}</button>`;
}

export function rowHTML(L: SkillsLabels, r: MxRow): string {
  const cells = r.cells
    .map(
      (s, i) =>
        `<button type="button" class="cell" data-s="${s}" data-i="${i}" aria-label="${esc(cellLabelText(L, r.name, i, s))}"><span class="dot">${DOT}</span></button>`,
    )
    .join("");
  return `<div class="mx__row" data-row="${esc(r.name)}"><span class="nm">${esc(r.name)}${r.mcp ? " <small>MCP</small>" : ""}</span>${cells}</div>`;
}

export function skillsStage(s: SkillsState, L: SkillsLabels): string {
  const c = counts(s);
  const cards = L.cards
    .map(
      (
        p,
        i,
      ) => `<div class="dcard" data-i="${i}"><span class="dcard__head"><span class="dcard__name">${esc(p.name)}</span>${cardButtonHTML(
        L,
        s.rows.some((r) => r.name === p.name),
        p.name,
      )}</span>
<span class="dcard__meta dcard__repo"><span class="avatar" aria-hidden="true">${esc(p.repo[0].toUpperCase())}</span><span>${esc(p.repo)}${p.official ? ` · ${esc(L.official)}` : ""}</span></span>
<span class="dcard__meta dcard__heat"><span>${esc(p.heat)}</span></span></div>`,
    )
    .join("");
  const head = L.agents
    .map(
      (a, i) =>
        `<span class="mx__col">${ico(a.id)}<span class="nm">${esc(a.name)}</span><b data-c="${i}">${c.cols[i]}</b></span>`,
    )
    .join("");
  const legend = (["linked", "missing", "own", "broken"] as const)
    .map((k) => `<span>${LEGEND_DOT[k]}${esc(L.legend[k])}</span>`)
    .join("");
  return `<div class="app">
<div class="flabel">${esc(L.discover)}</div>
<div class="dcards">${cards}</div>
<div class="face mx mxface">${LINK_DEFS}
<div class="mx__head"><span class="nm0">${esc(L.nameCol)} <b data-total>${c.total}</b></span>${head}</div>
<div class="mx__body">${s.rows.map((r) => rowHTML(L, r)).join("")}</div>
<div class="legend">${legend}</div>
</div>
</div>`;
}
