/// 下载区插图（原型 docs/specs/2026-10-09-website-features/install.src.html）：首屏那只猫扒在线稿文件夹沿上，
/// 尾巴搭出箱外。这里放纯东西，活猫（client/install.ts）与静止帧（Install.astro 构建时）共用一份：
///   - ART：插图坐标（250 × 110，即原来那张空态图的显示尺寸）里的落点
///   - tailD：箱外那条尾巴的路径
///   - stillCat：静止帧（关 JS、减少动态，AC14）里那只猫，同首屏静止帧，只是不画骨架自己的尾巴
///   - brewSegments：brew 命令在很窄时从哪里折行
import { catStill, PEEK, PEEK_LEDGE, WMBOX } from "./catStill.ts";

/// mid 头心 x、edge 文件夹沿 y、s 猫身高（插图单位）
export const ART = { w: 250, h: 110, mid: 122, edge: 57, s: 80 } as const;

/// 箱外的尾巴（插图单位）：a 垂下那段绕右上角摆的角度、lift 根部随身子上冒的高度、curl 尾尖卷几弧度。返回 path 的 d。
/// 从沿后面升上来、翻过右上角，垂在右侧外壁外面，尾尖往外（右）卷
export function tailD(a: number, lift: number, curl: number): string {
  type P = [number, number];
  const bz = (p: P, q: P, r: P, t: P, u: number): P =>
    [0, 1].map(
      (k) =>
        p[k] * (1 - u) ** 3 +
        3 * q[k] * u * (1 - u) ** 2 +
        3 * r[k] * u * u * (1 - u) +
        t[k] * u ** 3,
    ) as P;
  const P1: P = [178, 57 - lift * 0.5];
  const pts: P[] = [];
  for (let i = 0; i <= 12; i++)
    pts.push(bz([160, 59 - lift], [163, 46 - lift * 0.8], [175, 46 - lift * 0.6], P1, i / 12));
  const rot = (p: P, ang: number): P => {
    const c = Math.cos(ang),
      s = Math.sin(ang),
      x = p[0] - P1[0],
      y = p[1] - P1[1];
    return [P1[0] + x * c - y * s, P1[1] + x * s + y * c];
  };
  for (let i = 1; i <= 12; i++) {
    const u = i / 12;
    pts.push(rot(bz(P1, [180.5, 64], [179.5, 70], [177.5, 76], u), a * u));
  }
  // 尾尖往外卷：圆心在末端右侧，半径 7.6 往里收 45%（同骨架的螺旋）
  const E = pts[pts.length - 1],
    Q = pts[pts.length - 2],
    tl = Math.hypot(E[0] - Q[0], E[1] - Q[1]);
  // 法线 (nx, ny)：往下走时指向 +x（箱外一侧）
  const tx = (E[0] - Q[0]) / tl,
    ty = (E[1] - Q[1]) / tl,
    nx = ty,
    ny = -tx;
  const r0 = 7.6,
    cx = E[0] + nx * r0,
    cy = E[1] + ny * r0,
    a0 = Math.atan2(E[1] - cy, E[0] - cx);
  for (let j = 1; j <= 18; j++) {
    const v = j / 18,
      r = r0 * (1 - 0.45 * v),
      an = a0 - v * curl;
    pts.push([cx + r * Math.cos(an), cy + r * Math.sin(an)]);
  }
  return pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join("");
}

/// 静止帧里尾巴的姿势（活的每帧在它附近晃）
export const TAIL_STILL = { a: 0, lift: 0, curl: 4.5 } as const;

/// 静止帧的猫：catStill 的探头终态（不带骨架自己的尾巴），套一层变换放到文件夹沿上。
/// catStill 的猫身高 = 字标高 916，头心 x 在 H 的中线、裁切在 PEEK_LEDGE；轮廓光约 1 个插图单位
export function stillCat(): string {
  const k = ART.s / WMBOX.h;
  const midWm = (PEEK.left + PEEK.right) / 2;
  const cat = catStill({ scale: 1, rim: +(1 / k).toFixed(2), id: "ics", tail: false });
  return (
    `<g class="cat-still" transform="translate(${ART.mid} ${ART.edge}) scale(${k.toFixed(5)}) translate(${-midWm} ${-PEEK_LEDGE.toFixed(2)})">` +
    cat.markup +
    "</g>"
  );
}

/// brew 命令分两段：tap 路径（最后一段）单独一段，很窄时在它前面折行
export function brewSegments(cmd: string): [string, string] {
  const i = cmd.lastIndexOf(" ");
  return [cmd.slice(0, i), cmd.slice(i + 1)];
}
