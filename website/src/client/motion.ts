// 首屏短片与三块演示共用的动效语言与小工具（一份）：曲线 M、取元素 $ / $$、造元素 mk。
// 首屏另加机位（client/hero/stage.ts），演示另加按下、弹出、加入、提示条（client/sections/fx.ts）。

/// 落地 expo、按下回弹 back、果冻 elastic、滑块弹簧、发射前的蓄力
export const M = {
  land: "expo.out",
  snap: "back.out(2.2)",
  settle: "elastic.out(1, 0.45)",
  spring: "back.out(1.6)",
  launch: "power3.in",
} as const;

export const $ = <T extends Element = HTMLElement>(sel: string, el: ParentNode = document) =>
  el.querySelector<T>(sel)!;
export const $$ = <T extends Element = HTMLElement>(sel: string, el: ParentNode = document) => [
  ...el.querySelectorAll<T>(sel),
];
export function mk(tag: string, cls?: string, html?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}
