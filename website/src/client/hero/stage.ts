/// 首屏短片的舞台：机位层、量位置、机位推拉，以及一轮播放的生命周期（原型 concepts.src.html 的 mountFilm）。
/// 每次开播都把动态区块恢复成静态 HTML 的样子再重新编排（DOM 每轮重建），所有补间都在 gsap.context 里，重播时整片撤销。
import { camOffset } from "../../demos/heroFilm.ts";
import { $, $$, M as BASE, mk } from "../motion.ts";

export { $, $$, mk };
/// 共用的动效语言（client/motion.ts，三块演示与首屏一套）+ 首屏自己的机位推拉
export const M = { ...BASE, cam: "power3.inOut", camDur: 0.9 } as const;

export type TL = gsap.core.Timeline;
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const css = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const svgNS = "http://www.w3.org/2000/svg";
export function mks(
  tag: string,
  attrs: Record<string, string | number> = {},
): SVGElement & SVGGeometryElement {
  const e = document.createElementNS(svgNS, tag) as SVGElement & SVGGeometryElement;
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  return e;
}

export class Stage {
  readonly el: HTMLElement;
  readonly cam: HTMLElement;
  readonly fx: HTMLElement;
  ctx: gsap.Context | null = null;
  tl: TL | null = null;
  /// 撤销时要跑的收尾（摘掉每帧回调之类）
  offs: (() => void)[] = [];
  /// 动态区块的静态 HTML（开播前恢复，DOM 每轮重建）
  private readonly snapshot: [HTMLElement, string][];

  constructor(el: HTMLElement, dynamic: HTMLElement[]) {
    this.el = el;
    this.cam = $(".cam", el);
    this.fx = $(".fx", el);
    this.snapshot = dynamic.map((d) => [d, d.innerHTML]);
  }

  W = () => this.cam.offsetWidth;
  H = () => this.cam.offsetHeight;
  narrow = () => this.el.offsetWidth <= 520;

  /// 元素在机位层里的中心与大小（扣掉机位的推拉与页面缩放）
  at(el: Element | Range): Box {
    const c = this.cam.getBoundingClientRect(),
      r = el.getBoundingClientRect(),
      s = c.width / (this.cam.offsetWidth || 1) || 1;
    return {
      x: (r.left + r.width / 2 - c.left) / s,
      y: (r.top + r.height / 2 - c.top) / s,
      w: r.width / s,
      h: r.height / s,
    };
  }

  /// 机位：把 (cx, cy) 放到画面中心、放大 s 倍，不露出舞台外
  camTo(tl: TL, cx: number, cy: number, s: number, at: number, dur: number = M.camDur): void {
    const o = camOffset(this.W(), this.H(), cx, cy, s);
    tl.to(this.cam, { x: o.x, y: o.y, scale: s, duration: dur, ease: M.cam }, at);
  }

  /// 撤掉这一轮：收尾回调、全部补间与它们写的内联样式，动态区块恢复成静态 HTML
  stop(): void {
    this.offs.forEach((fn) => fn());
    this.offs = [];
    this.ctx?.revert();
    this.ctx = null;
    this.tl = null;
    for (const [el, html] of this.snapshot) el.innerHTML = html;
  }
}
