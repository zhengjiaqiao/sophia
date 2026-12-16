/// 首屏短片的纯逻辑（原型定稿：docs/specs/2026-10-09-website-features/concepts.src.html 的首屏一节，#456）。
/// 不碰 DOM、不 import GSAP：拍子与进度条、名字球的几何、放大镜的锥、机位、字母推出、用掉额度的四件事、时钟。
/// 时间线与 DOM 在 src/client/hero/，测试在 tests/hero-film.test.ts。

// ---------- 拍子 ----------

/// 五拍，每拍时长（秒）：① 「70」炸开成名字球 ② 三家各接一个 agent ③ 广场卡片一张连到四个 agent
/// ④ 托盘小脸长成大脸，用完、五小时后回满 ⑤ 大脸缩成 S，字母推出，猫探头，落字。
/// 第 5 拍的进度段一直到整条时间线结束（猫探头、落字、停一下、淡出，约 30 秒一轮）
export const BEATS = [
  { key: "b1", len: 2.6 },
  { key: "b2", len: 4.3 },
  { key: "b3", len: 4.1 },
  { key: "b4", len: 14.1 },
  { key: "b5", len: 6.1 },
] as const;

export type BeatKey = (typeof BEATS)[number]["key"];

/// 每拍的起点（秒）
export function beatStarts(): number[] {
  let acc = 0;
  return BEATS.map((b) => {
    const at = acc;
    acc += b.len;
    return at;
  });
}

/// 进度条每段的填充（0–1）：time 是时间线当前时刻，最后一段到 total（时间线总长）才满
export function segmentFills(time: number, starts: readonly number[], total: number): number[] {
  const ends = [...starts.slice(1), total];
  return starts.map((s, i) => Math.min(1, Math.max(0, (time - s) / (ends[i]! - s))));
}

/// 当前在第几拍：起点不晚于 time 的最后一拍（进度条上这一段标 aria-current）
export function activeBeat(time: number, starts: readonly number[]): number {
  let i = 0;
  while (i + 1 < starts.length && time >= starts[i + 1]!) i++;
  return i;
}

// ---------- 名字球 ----------

export interface P3 {
  x: number;
  y: number;
  z: number;
}

/// n 个点均匀铺在单位球面上（斐波那契球）
export function spherePoints(n: number): P3[] {
  const ga = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const a = i * ga;
    return { x: Math.cos(a) * r, y, z: Math.sin(a) * r };
  });
}

/// 名字在球面上的先后：大字的几家、中字的几家各自均匀分到球面各处，其余（打乱后）补空
export function sphereOrder(
  all: readonly string[],
  big: readonly string[],
  mid: readonly string[],
  rand: () => number,
): string[] {
  const n = all.length;
  const order: (string | null)[] = new Array(n).fill(null);
  const place = (list: readonly string[], offset: number) =>
    list.forEach((name, i) => {
      let k = Math.round(((i + offset) * n) / list.length) % n;
      while (order[k]) k = (k + 1) % n;
      order[k] = name;
    });
  place(big, 0.15);
  place(mid, 0.55);
  const rest = all.filter((x) => !big.includes(x) && !mid.includes(x)).sort(() => rand() - 0.5);
  let ri = 0;
  return order.map((x) => x ?? rest[ri++]!);
}

/// 球转了 yaw（绕竖轴）、pitch（绕横轴）之后，点在画面上的位置（单位球，x 向右、y 向下为正）与远近 d（0 最远 … 1 最近）
export function project(p: P3, yaw: number, pitch: number): { x: number; y: number; d: number } {
  const c1 = Math.cos(yaw),
    s1 = Math.sin(yaw),
    c2 = Math.cos(pitch),
    s2 = Math.sin(pitch);
  const x1 = p.x * c1 + p.z * s1;
  const z1 = -p.x * s1 + p.z * c1;
  const y2 = p.y * c2 - z1 * s2;
  const z2 = p.y * s2 + z1 * c2;
  return { x: x1, y: y2, d: (z2 + 1) / 2 };
}

/// 远近分三档：0 朝前（清楚、可点）、1 侧面、2 背面（淡、小、虚）
export const tierOf = (d: number): 0 | 1 | 2 => (d > 0.62 ? 0 : d > 0.4 ? 1 : 2);

/// 把某一点转到正前方要的角度：转向离当前 yaw 最近的那一圈；俯仰只转 85%（不正对死）
export function faceAngles(p: P3, currentYaw: number): { yaw: number; pitch: number } {
  let yaw = Math.atan2(-p.x, p.z);
  yaw += Math.round((currentYaw - yaw) / (2 * Math.PI)) * 2 * Math.PI;
  const pitch = Math.atan2(p.y, Math.hypot(p.x, p.z)) * 0.85;
  return { yaw, pitch };
}

// ---------- 放大镜：托盘小脸 → 大脸的锥 ----------

export interface Circle {
  x: number;
  y: number;
  r: number;
}

/// 放大镜的锥：小圆 t（小脸那头的圈）与大圆 b（大脸外一圈）的两条外公切线围成的一块；小圆整个在大圆里时返回 null（不画）。
/// fill 是填充：两条切线 + 两个圆各自朝着对方的那段弧，锥不盖住小脸、也不盖住大脸。
/// 小圆比大圆小时，切点落在小圆背着大圆的那半边，朝大圆的那段弧超过半圈，是大弧（large-arc = 1）；
/// 写成小弧时 SVG 会改走同半径、过同两点的镜像圆，弧线横穿小脸，看起来像圈偏了、线不相切。大圆那头反过来。
/// edge 是描边：两条切线 + 大圆那段弧；小圆那头不描，圈由 CSS 画在小脸格子里（hero-film.css 的 .lens-ring）
export function loupeCone(t: Circle, b: Circle): { fill: string; edge: string } | null {
  const dx = b.x - t.x,
    dy = b.y - t.y,
    d = Math.hypot(dx, dy);
  if (d <= b.r - t.r) return null;
  const th = Math.atan2(dy, dx),
    al = Math.acos((t.r - b.r) / d);
  const P = (c: Circle, a: number) =>
    `${(c.x + c.r * Math.cos(a)).toFixed(2)},${(c.y + c.r * Math.sin(a)).toFixed(2)}`;
  // 小圆：从 th − al 顺着角度增大走到 th + al（经过 th，朝大圆），转过 2·al；大圆：从 th + al 走到 th − al + 2π（经过 th + π），转过 2π − 2·al
  const bigT = 2 * al > Math.PI ? 1 : 0,
    bigB = 2 * Math.PI - 2 * al > Math.PI ? 1 : 0;
  const edge = `M${P(t, th + al)} L${P(b, th + al)} A${b.r} ${b.r} 0 ${bigB} 1 ${P(b, th - al)} L${P(t, th - al)}`;
  return { fill: `${edge} A${t.r} ${t.r} 0 ${bigT} 1 ${P(t, th + al)}Z`, edge };
}

// ---------- 机位、字母、档位、时钟 ----------

/// 机位：把 (cx, cy) 放到 W×H 画面中心、放大 s 倍时机位层的位移；不露出舞台外
export function camOffset(
  W: number,
  H: number,
  cx: number,
  cy: number,
  s: number,
): { x: number; y: number } {
  const x = Math.min(0, Math.max(W - W * s, W / 2 - cx * s));
  const y = Math.min(0, Math.max(H - H * s, H / 2 - cy * s));
  return { x: x + 0, y: y + 0 };
}

/// 字标 O、P、H、I、A（viewBox 横坐标 LX）被 S 推出来时第 i 个的起点位移：挤成一列藏在 S 后面（A 在 380），
/// 越靠左的离终点越近，字母之间只拉开、不穿过
export function letterStartX(LX: readonly number[], i: number): number {
  const last = LX[LX.length - 1]!;
  return 380 - (last - LX[i]!) * 0.5 - LX[i]!;
}

/// 第 4 拍里用掉额度的四件事（at 是从这一拍起点算的秒数）。小脸六档（marks.ts 的 faceOf）有五次换档，四件事只按四次：
/// 写代码吃得最多，一口吃两档（墨镜飞走，紧接着睁成圆点眼，face.ts 让脸排队），改文档瞪成竖眼，做 PPT 冒汗，
/// 分析表格吃到已用尽（#630 画板方案 A）。每件事的碎片自己飞完要 1.1–1.6 秒，下一件在上一件落完前就按下；
/// 冒汗到已用尽之间留够 2.4 秒（汗珠滑下、再冒一颗挂着），所以分析表格比前三件的节奏晚 0.8 秒
export const BURSTS = [
  { task: "code", from: 82, to: 46, at: 2.95 },
  { task: "doc", from: 46, to: 11, at: 4.05 },
  { task: "ppt", from: 11, to: 3, at: 5.4 },
  { task: "sheet", from: 3, to: 0, at: 7.4 },
] as const;

/// 菜单栏时钟：从 base（当天第几分钟）往前走 m 分钟
export function clockText(base: number, m: number): string {
  const t = base + Math.round(m);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

/// 三次贝塞尔上 t 处的点
export function bez(g: readonly { x: number; y: number }[], t: number): { x: number; y: number } {
  const u = 1 - t;
  const [a, b, c, d] = g as [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ];
  return {
    x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
    y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
  };
}

/// 种子随机数（同原型：每轮的散布一样）
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}
