/// 模型区演示的标记：Astro 出静态的一帧（关 JS、减少动态时是做好的样子），浏览器脚本复位时用同一份重画。
/// 文案由组件在构建时取好（区块句子来自官网目录，应用界面上的字来自应用目录，见 lib/appCopy.ts），
/// 句中要在浏览器里填的写成 `[[x]]`，由 `fillSpaced` 按中西文空格规则填。
import { esc, fillSpaced, joinList } from "../lib/template.ts";
import { CHEV, ico, OK } from "./marks.ts";
import {
  DEMO_KEY_MASK,
  isPicked,
  resultOf,
  rowView,
  type ModelAgent,
  type ModelsState,
} from "./modelsDemo.ts";

export interface ModelsLabels {
  lang: string;
  seps: { enum: string; and: string };
  providersTitle: string;
  keyPlaceholder: string;
  /** 已加上[[name]] */
  added: string;
  pageTitle: string;
  official: string;
  rowNone: string;
  choose: string;
  /** 已选 [[count]] 个模型（英文分单复数） */
  picked: { one: string; other: string };
  restartKey: string;
  needsModels: string;
  /** 还没加提供商就点「选模型」：先加一家模型提供商（应用的空态标题） */
  needsProvider: string;
  /** 选模型浮层：[[agent]]的模型 / 已选 [[n]] / 全部 / 在[[name]]里搜索 / 一个都没选时的虚线空位 */
  pickTitle: string;
  pickCount: string;
  pickAll: string;
  pickSearchIn: string;
  pickNone: string;
  /** 模型片 × 的读屏名：移除[[name]] */
  chipRemove: string;
  /** 每个 agent 已选区里的官方模型（WorkBuddy 自带的固定在最前、没有 ×）与左栏「官方」后的个数 */
  officials: Record<string, { names: string[]; fixed: boolean; listed: number }>;
  /** [[agent]] 用第三方模型 */
  switchLabel: string;
  ok: string;
  off: string;
  /** [[live]]已生效。 */
  live: string;
  /** [[later]]重启后生效。 */
  later: string;
  /** 两半都有 */
  both: string;
  providers: { id: string; name: string; mark: string; model: string; models: string[] }[];
  agents: (ModelAgent & { name: string })[];
}

const provName = (L: ModelsLabels, id: string | null) =>
  L.providers.find((p) => p.id === id)?.name ?? "";

export function subText(s: ModelsState, a: ModelAgent, L: ModelsLabels): string {
  const r = rowView(s, a);
  if (!r.counts) return L.rowNone;
  return r.counts
    .map((c) => `${"official" in c ? L.official : provName(L, c.provider)} ${c.n}`)
    .join(" · ");
}

export function pickText(s: ModelsState, a: ModelAgent, L: ModelsLabels): string {
  const n = rowView(s, a).picked;
  if (n === null) return L.choose;
  const form = new Intl.PluralRules(L.lang).select(n) === "one" ? L.picked.one : L.picked.other;
  return fillSpaced(form, { count: n });
}

export const addedText = (s: ModelsState, L: ModelsLabels) =>
  fillSpaced(L.added, { name: provName(L, s.prov) });

/// 结果句：照实说——马上生效的、重启后生效的分开说；全关是「已改回官方模型。」；开头的「好了。」加粗
export function resultHTML(s: ModelsState, L: ModelsLabels): string {
  const r = resultOf(s, L.agents);
  if (r.kind === "none") return "";
  if (r.kind === "off") return esc(L.off);
  const names = (ids: string[]) =>
    joinList(
      ids.map((id) => L.agents.find((a) => a.id === id)!.name),
      L.lang,
      L.seps,
      "enum",
    );
  const live = names(r.live);
  const later = names(r.later);
  const tpl = r.live.length && r.later.length ? L.both : r.live.length ? L.live : L.later;
  return `<b>${esc(L.ok)}</b>${esc(fillSpaced(tpl, { live, later }))}`;
}

const swHTML = (label: string, on: boolean) =>
  `<button type="button" class="sw" role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="sw__track"></span><span class="sw__scribe"></span><span class="sw__knob"></span></button>`;

/// 舞台里的全部内容（不含复位键）
export function modelsStage(s: ModelsState, L: ModelsLabels): string {
  const chips = L.providers
    .map(
      (p) =>
        `<button type="button" class="chip${p.id === s.prov ? " on" : ""}" data-p="${esc(p.id)}" aria-pressed="${p.id === s.prov}">${p.mark}<span>${esc(p.name)}</span></button>`,
    )
    .join("");
  const field = s.prov ? esc(DEMO_KEY_MASK) : `<span class="phd">${esc(L.keyPlaceholder)}</span>`;
  const rows = L.agents
    .map((a) => {
      const r = rowView(s, a);
      return `<div class="mrow" data-a="${esc(a.id)}">
<span class="mrow__icon">${ico(a.id)}</span>
<span class="mrow__content"><span class="mrow__name">${esc(a.name)}</span><span class="mrow__sub">${esc(subText(s, a, L))}</span></span>
<span class="mrow__end"><span class="abtn c deco mrow__key"${r.restartKey ? "" : " hidden"}>${esc(L.restartKey)}</span><button type="button" class="abtn c mrow__pick" aria-haspopup="dialog" aria-expanded="false"><span class="lb">${esc(pickText(s, a, L))}</span>${CHEV}</button>${swHTML(fillSpaced(L.switchLabel, { agent: a.name }), r.checked)}</span>
</div>`;
    })
    .join("");
  return `<div class="mp app">
<div class="flabel">${esc(L.providersTitle)}</div>
<div class="pchips">${chips}</div>
<div class="keyrow"><div class="field">${field}</div><span class="okline${s.prov ? "" : " pending"}">${OK}<span>${esc(s.prov ? addedText(s, L) : "")}</span></span></div>
</div>
<div class="face mpage app">
<div class="mhead">${esc(L.pageTitle)}</div>
<div class="mlist">${rows}</div>
</div>
<div class="mresult" aria-live="polite">${resultHTML(s, L)}</div>`;
}

/// 「全部」的标记（应用 `IconAll`：2×2 格子）
const ICON_ALL =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>';
/// 勾选框里的勾（应用 `CheckboxGlyph`）
const TICK =
  '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.6 9.6 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/// 已选区的一枚模型片（应用 `ModelChip`）：标志 + 名字；第三方模型带 ×（点了移除，同取消勾选）。
/// WorkBuddy 自带的平贴灰底；官方模型在演示里不画 ×（演示不记官方模型的取舍，画了点不动）
export function modelChipHTML(
  mark: string,
  name: string,
  opts: { fixed?: boolean; ref?: { prov: string; model: string }; removeLabel?: string } = {},
): string {
  const x = opts.ref
    ? `<button type="button" class="mchip__x" data-p="${esc(opts.ref.prov)}" data-m="${esc(opts.ref.model)}" aria-label="${esc(fillSpaced(opts.removeLabel ?? "", { name }))}">×</button>`
    : "";
  return `<span class="mchip${opts.fixed ? " fixed" : ""}"><span class="mchip__mark">${mark}</span><span class="mchip__name">${esc(name)}</span>${x}</span>`;
}

export const pickCountText = (s: ModelsState, id: string, L: ModelsLabels) =>
  fillSpaced(L.pickCount, { n: L.officials[id].names.length + (s.picks[id] ?? []).length });

/// 选模型浮层（应用 PickModels：顶上已选区横跨两栏，左栏官方与这家，右栏这家的模型勾选列表），铺在舞台里、背后一层淡遮罩。
/// 只列刚加上的那一家（演示里只有它），`hint` 的那个模型带提示光晕
export function pickerHTML(
  s: ModelsState,
  id: string,
  L: ModelsLabels,
  hint: string | null,
): string {
  const agent = L.agents.find((a) => a.id === id)!;
  const prov = L.providers.find((p) => p.id === s.prov)!;
  const off = L.officials[id];
  const chips = [
    ...off.names.map((n) => modelChipHTML(ico(id), n, { fixed: off.fixed })),
    ...(s.picks[id] ?? []).map((p) => {
      const pv = L.providers.find((x) => x.id === p.prov)!;
      return modelChipHTML(pv.mark, p.model, { ref: p, removeLabel: L.chipRemove });
    }),
  ].join("");
  const rows = prov.models
    .map((m) => {
      const on = isPicked(s, id, { prov: prov.id, model: m });
      return `<button type="button" class="pick__row" role="checkbox" aria-checked="${on}" data-m="${esc(m)}"><span class="pick__box${m === hint ? " hint-ring" : ""}">${TICK}</span><span class="pick__id">${esc(m)}</span></button>`;
    })
    .join("");
  const title = fillSpaced(L.pickTitle, { agent: agent.name });
  return `<div class="pveil" data-close></div>
<div class="pick" role="dialog" aria-modal="true" aria-label="${esc(title)}">
<div class="pick__band"><div class="pick__head"><span class="pick__title">${esc(title)}</span><span class="pick__count">${esc(pickCountText(s, id, L))}</span></div>
<div class="pick__chips">${chips || `<p class="pick__empty">${esc(L.pickNone)}</p>`}</div></div>
<div class="pick__cols">
<div class="pick__side"><span class="pick__item"><span class="pick__mark">${ICON_ALL}</span><span class="pick__name">${esc(L.pickAll)}</span></span><span class="pick__sep"></span>
<span class="pick__item"><span class="pick__mark">${ico(id)}</span><span class="pick__name">${esc(L.official)}</span><b>${off.listed}</b></span>
<span class="pick__item on"><span class="pick__mark">${prov.mark}</span><span class="pick__name">${esc(prov.name)}</span><b>${prov.models.length}</b></span></div>
<div class="pick__main"><div class="field pick__search"><span class="phd">${esc(fillSpaced(L.pickSearchIn, { name: prov.name }))}</span></div><div class="pick__list">${rows}</div></div>
</div></div>`;
}
