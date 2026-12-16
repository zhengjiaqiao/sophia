/// 首屏片尾的猫：从字标 H 后面探头（原型 concepts.src.html 的 makeCat）。这里放两样纯东西：
///   1. 落点与姿势的常量（客户端画布上的猫与静止帧共用一份）
///   2. 静止帧（关 JS、减少动态，AC14）里的那只猫：拿 client/catRig.ts 的骨架在构建时画一帧「探头」的终态，
///      记录成矢量 SVG，放进字标的 viewBox 里——同一只猫、同一个姿势，颜色用类名取 token（深浅跟着系统换）。
import { CatRig } from "../client/catRig.ts";

/// H 的左右缘与顶边（字标 viewBox 单位），字标 viewBox 的宽高
export const PEEK = { left: 1926, right: 2318, top: 108 } as const;
export const WMBOX = { w: 3304, h: 916 } as const;
/// 猫脚下那道「台沿」比 H 顶边低一点（字标高的 2%），头往右偏猫身高的 18%
export const LEDGE_INSET = 0.02;
export const HEAD_DX = 0.18;
/// H 顶边（猫露出来的下沿），viewBox 单位
export const PEEK_LEDGE = PEEK.top + WMBOX.h * LEDGE_INSET;
/// 猫脚底在台沿下多深（猫身高的倍数）：藏着 → 露耳朵 → 露眼睛 → 探头
export const DEPTH = { hidden: 1.25, ears: 1.0, eyes: 0.68, peek: 0.6 } as const;
/// 窄屏（舞台 ≤ 520px）字标小，猫放大 1.3 倍
export const NARROW_CAT = 1.3;

/// 猫的姿势（CatRig.st 的字段）：开场坐着、朝左、看右边，尾巴翘着
export const CAT_START = {
  fx: -1,
  moving: 0,
  sit: 1,
  lean: 0,
  squash: 1,
  tilt: 0,
  lookX: 1,
  lookY: 0,
  lookK: 1,
  blink: 1,
  earL: 0,
  earR: 0,
  tail: 1.75,
  tailCurl: 3.8,
  headDip: 0,
  sniff: 0,
  pawUp: 0,
  hop: 0,
  earBack: 0,
  puff: 0,
  eyeWide: 0,
  opacity: 1,
};
/// 探头的终态：正视镜头、歪头、尾巴放下
export const CAT_FINAL = { ...CAT_START, lookK: 0, tilt: 0.35, tail: 0 };

// ---------- 把画布的调用记成 SVG ----------

type Mat = [number, number, number, number, number, number];
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const f2 = (v: number) => (Math.round(v * 100) / 100).toString();
/// 椭圆的四分之一弧用三次贝塞尔近似的控制柄比例
const KAPPA = 0.5522847498;

/// 只实现 CatRig.silhouette 用到的那几样 Canvas 2D 调用：路径点在加入时就换算到外层坐标，
/// 填充与描边各出一条 <path>；fillStyle / strokeStyle 是颜色的「名字」（b 身体、e 眼白、m 须子），出类名
class Recorder {
  m: Mat;
  stack: { m: Mat; fillStyle: string; strokeStyle: string; lineWidth: number }[] = [];
  d = "";
  out: string[] = [];
  fillStyle = "b";
  strokeStyle = "b";
  lineWidth = 1;
  lineCap = "butt";
  lineJoin = "miter";
  box = { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity };
  constructor(m: Mat) {
    this.m = m;
  }
  save() {
    this.stack.push({
      m: this.m,
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
    });
  }
  restore() {
    Object.assign(this, this.stack.pop()!);
  }
  translate(x: number, y: number) {
    this.m = mul(this.m, [1, 0, 0, 1, x, y]);
  }
  rotate(a: number) {
    this.m = mul(this.m, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]);
  }
  scale(x: number, y: number) {
    this.m = mul(this.m, [x, 0, 0, y, 0, 0]);
  }
  private pt(x: number, y: number): string {
    const m = this.m;
    const X = m[0] * x + m[2] * y + m[4];
    const Y = m[1] * x + m[3] * y + m[5];
    this.box.top = Math.min(this.box.top, Y);
    this.box.bottom = Math.max(this.box.bottom, Y);
    this.box.left = Math.min(this.box.left, X);
    this.box.right = Math.max(this.box.right, X);
    return `${f2(X)} ${f2(Y)}`;
  }
  beginPath() {
    this.d = "";
  }
  moveTo(x: number, y: number) {
    this.d += `M${this.pt(x, y)}`;
  }
  lineTo(x: number, y: number) {
    this.d += `L${this.pt(x, y)}`;
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
    this.d += `Q${this.pt(cx, cy)} ${this.pt(x, y)}`;
  }
  closePath() {
    this.d += "Z";
  }
  /// 只画整圈（silhouette 里的椭圆与圆都是 0 → 2π）
  ellipse(cx: number, cy: number, rx: number, ry: number, rot: number) {
    const c = Math.cos(rot),
      s = Math.sin(rot);
    const P = (t: number) =>
      [
        cx + c * rx * Math.cos(t) - s * ry * Math.sin(t),
        cy + s * rx * Math.cos(t) + c * ry * Math.sin(t),
      ] as const;
    const D = (t: number) =>
      [
        -c * rx * Math.sin(t) - s * ry * Math.cos(t),
        -s * rx * Math.sin(t) + c * ry * Math.cos(t),
      ] as const;
    const [x0, y0] = P(0);
    this.d += `${this.d ? "L" : "M"}${this.pt(x0, y0)}`;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2,
        b = a + Math.PI / 2;
      const [ax, ay] = P(a),
        [bx, by] = P(b),
        [dax, day] = D(a),
        [dbx, dby] = D(b);
      const k = KAPPA;
      this.d += `C${this.pt(ax + dax * k, ay + day * k)} ${this.pt(bx - dbx * k, by - dby * k)} ${this.pt(bx, by)}`;
    }
    this.d += "Z";
  }
  arc(cx: number, cy: number, r: number) {
    this.ellipse(cx, cy, r, r, 0);
  }
  /// 眼睛里的瞳孔裁在眼白里；终态睁着眼、瞳孔本来就在眼白里，裁不裁一样
  clip() {}
  fill() {
    this.out.push(`<path class="cat-${this.fillStyle}" d="${this.d}"/>`);
  }
  stroke() {
    const m = this.m;
    const w = this.lineWidth * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    this.out.push(
      `<path class="cat-${this.strokeStyle}s" d="${this.d}" stroke-width="${f2(w)}" stroke-linecap="${this.lineCap}" stroke-linejoin="${this.lineJoin}"/>`,
    );
  }
}

export interface CatStill {
  /// 放进字标 <svg viewBox="0 0 3304 916"> 里的一组（含自己的裁切与轮廓光滤镜）
  markup: string;
  /// 猫画出来的外框（viewBox 单位，未裁切）
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/// 探头终态的猫。scale：猫身高是字标高的几倍（宽屏 1、窄屏 NARROW_CAT）；rim：轮廓光的粗细（viewBox 单位，约 1.4 个屏幕像素）；
/// id：裁切与滤镜的 id 前缀（同一页面里不重复）；tail：画不画骨架自己的尾巴（下载区的猫不画，另画搭出箱外的那条）
export function catStill({
  scale,
  rim,
  id,
  tail = true,
}: {
  scale: number;
  rim: number;
  id: string;
  tail?: boolean;
}): CatStill {
  const s = WMBOX.h * scale;
  const st = { ...CAT_FINAL, s, x: 0, gy: 0 };
  const self = {
    st,
    noTail: !tail,
    col: { ink: "b", paper: "e", mute: "m", rim: "rim" },
    phase: 0,
    breath: 0,
    clock: 0,
    tailA: st.tail,
    autoBlink: 1,
    sac: [0, 0],
  };
  const origin: Mat = [
    1,
    0,
    0,
    1,
    (PEEK.left + PEEK.right) / 2 + HEAD_DX * s,
    PEEK_LEDGE + DEPTH.peek * s,
  ];
  // CatRig 是原样移植的 JS（关了类型检查），按 any 调它的 silhouette：先画身子，再画不描边的须子
  const silhouette = (CatRig as any).prototype.silhouette as (g: Recorder, whisk: boolean) => void;
  const body = new Recorder(origin);
  silhouette.call(self, body, false);
  const whisk = new Recorder(origin);
  silhouette.call(self, whisk, true);
  const big = 10000;
  const markup =
    `<g class="wm-cat"><defs><clipPath id="${id}-clip"><rect x="-${big}" y="-${big}" width="${2 * big}" height="${(big + PEEK_LEDGE).toFixed(2)}"/></clipPath>` +
    `<filter id="${id}-rim" x="-20%" y="-20%" width="140%" height="140%"><feMorphology in="SourceAlpha" operator="dilate" radius="${rim}" result="d"/>` +
    `<feFlood class="cat-rim"/><feComposite in2="d" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>` +
    `<g clip-path="url(#${id}-clip)"><g filter="url(#${id}-rim)">${body.out.join("")}</g>${whisk.out.join("")}</g></g>`;
  return { markup, ...body.box };
}
