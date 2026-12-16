/// 首屏短片的纯逻辑（原型 docs/specs/2026-10-09-website-features/concepts.src.html 的首屏一节）：
/// 拍子与进度条、名字球的几何、放大镜的锥、机位不出舞台、字母推出的起点、用掉额度的四件事、菜单栏时钟。
/// 节奏与样子由产品负责人在真机上看，这里只测算式。
import assert from "node:assert/strict";
import test from "node:test";
import {
  activeBeat,
  BEATS,
  beatStarts,
  BURSTS,
  camOffset,
  clockText,
  faceAngles,
  letterStartX,
  loupeCone,
  project,
  segmentFills,
  sphereOrder,
  spherePoints,
  tierOf,
} from "../src/demos/heroFilm.ts";
import { faceOf } from "../src/demos/marks.ts";

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

// ---------- 拍子与进度条 ----------

test("五拍依次排开：每拍的起点是前几拍时长之和（约 30 秒一轮）", () => {
  assert.deepEqual(
    BEATS.map((b) => b.key),
    ["b1", "b2", "b3", "b4", "b5"],
  );
  const s = beatStarts();
  assert.deepEqual(
    s.map((x) => Math.round(x * 10) / 10),
    [0, 2.6, 6.9, 11, 25.1],
  );
});

test("进度条：走过的段满格、当前段按比例、后面的空；最后一段到整条时间线结束才满", () => {
  const s = [0, 2, 5];
  assert.deepEqual(segmentFills(3.5, s, 9), [1, 0.5, 0]);
  assert.deepEqual(segmentFills(7, s, 9), [1, 1, 0.5]);
  assert.deepEqual(segmentFills(0, s, 9), [0, 0, 0]);
  assert.deepEqual(segmentFills(99, s, 9), [1, 1, 1]);
});

test("当前在第几拍（进度条上标 aria-current 的那一段）：起点那一刻就算这一拍", () => {
  const s = [0, 2, 5];
  assert.equal(activeBeat(0, s), 0);
  assert.equal(activeBeat(1.99, s), 0);
  assert.equal(activeBeat(2, s), 1);
  assert.equal(activeBeat(7, s), 2);
  assert.equal(activeBeat(99, s), 2);
});

// ---------- 名字球 ----------

test("球面上的点均匀铺满：都在单位球面上，上下从一头到另一头", () => {
  const pts = spherePoints(74);
  assert.equal(pts.length, 74);
  for (const p of pts) near(Math.hypot(p.x, p.y, p.z), 1, 1e-9);
  assert.ok(pts[0]!.y > 0.98 && pts[73]!.y < -0.98);
});

test("排位：大字的几家与中字的几家均匀散开、不挤在一起，其余补满；每家恰好一次", () => {
  const all = Array.from({ length: 20 }, (_, i) => `p${i}`);
  const order = sphereOrder(all, ["p3", "p7"], ["p1", "p2", "p9", "p11"], () => 0.5);
  assert.equal(order.length, 20);
  assert.deepEqual([...order].sort(), [...all].sort());
  // 两家大字相距约半圈
  const gap = Math.abs(order.indexOf("p3") - order.indexOf("p7"));
  assert.ok(gap >= 9 && gap <= 11, `gap ${gap}`);
});

test("投影：正前方的点在中心、离镜头最近（d = 1，最清楚的一档）；背面最远", () => {
  const front = project({ x: 0, y: 0, z: 1 }, 0, 0);
  near(front.x, 0);
  near(front.y, 0);
  near(front.d, 1);
  assert.equal(tierOf(front.d), 0);
  const back = project({ x: 0, y: 0, z: -1 }, 0, 0);
  near(back.d, 0);
  assert.equal(tierOf(back.d), 2);
  assert.equal(tierOf(0.5), 1);
});

test("把某一家转到正前方：转完它在中心，并且就近转（不多绕一圈）", () => {
  const p = { x: 0.6, y: 0.3, z: Math.sqrt(1 - 0.36 - 0.09) };
  const { yaw, pitch } = faceAngles(p, 0);
  const q = project(p, yaw, pitch / 0.85);
  near(q.x, 0, 1e-9);
  // 俯仰只转 85%（原型：留一点角度，不正对死）
  const r = project(p, yaw, pitch);
  near(r.x, 0, 1e-9);
  assert.ok(r.d > 0.85);
  // 当前已经转了 10 圈：目标落在同一圈
  const far = faceAngles(p, 20 * Math.PI);
  assert.ok(Math.abs(far.yaw - 20 * Math.PI) < Math.PI);
});

// ---------- 放大镜：托盘小脸到大脸的锥 ----------

/// SVG 弧（rx = ry = r、不转）的圆心：按端点、半径、两个标志换算（SVG 规范附录 F.6.5）
function arcCenter(
  x1: number,
  y1: number,
  r: number,
  fa: number,
  fs: number,
  x2: number,
  y2: number,
) {
  const hx = (x1 - x2) / 2,
    hy = (y1 - y2) / 2;
  const k =
    Math.sqrt(Math.max(0, (r * r - hx * hx - hy * hy) / (hx * hx + hy * hy))) *
    (fa !== fs ? 1 : -1);
  return { x: k * hy + (x1 + x2) / 2, y: -k * hx + (y1 + y2) / 2 };
}

test("锥：两圆的外公切线，起止点各在两个圆上；两段弧都在各自的圆上（不走镜像圆横穿小脸），描边不描小圆那头", () => {
  for (const [t, b] of [
    [
      { x: 0, y: 0, r: 10 },
      { x: 100, y: 0, r: 30 },
    ],
    // 首屏的真实比例：托盘小脸在右上，大脸在左下
    [
      { x: 352, y: 199, r: 12 },
      { x: 194, y: 402, r: 124 },
    ],
  ] as const) {
    const cone = loupeCone(t, b)!;
    assert.ok(cone);
    assert.ok(cone.fill.startsWith(cone.edge));
    assert.equal(cone.edge.match(/A/g)!.length, 1, "描边只有大圆那段弧");
    const n = cone.fill.match(/-?\d+(\.\d+)?/g)!.map(Number);
    // M t1  L b1  A r r 0 fa fs b2  L t2  A r r 0 fa fs t1
    const [t1x, t1y, b1x, b1y, , , , fa1, fs1, b2x, b2y, t2x, t2y, , , , fa2, fs2] = n as number[];
    near(Math.hypot(t1x! - t.x, t1y! - t.y), t.r, 0.02);
    near(Math.hypot(b1x! - b.x, b1y! - b.y), b.r, 0.02);
    const cb = arcCenter(b1x!, b1y!, b.r, fa1!, fs1!, b2x!, b2y!);
    near(cb.x, b.x, 0.05);
    near(cb.y, b.y, 0.05);
    const ct = arcCenter(t2x!, t2y!, t.r, fa2!, fs2!, t1x!, t1y!);
    near(ct.x, t.x, 0.05);
    near(ct.y, t.y, 0.05);
  }
});

test("锥：小圆整个在大圆里时不画（返回空）", () => {
  assert.equal(loupeCone({ x: 0, y: 0, r: 5 }, { x: 3, y: 0, r: 30 }), null);
});

// ---------- 机位、字母、档位、时钟 ----------

test("机位：把一点推到画面中心并放大，但不露出舞台外", () => {
  // 舞台 400×300，推到 (200,150) 放大 2 倍：正中
  assert.deepEqual(camOffset(400, 300, 200, 150, 2), { x: -200, y: -150 });
  // 推到左上角：被拦在 0
  assert.deepEqual(camOffset(400, 300, 10, 10, 2), { x: 0, y: 0 });
  // 推到右下角：被拦在 W − W·s
  assert.deepEqual(camOffset(400, 300, 390, 290, 2), { x: -400, y: -300 });
});

test("字母推出：都从 S 后面一列出发，越靠右的走得越远，字母之间只拉开不穿过", () => {
  const LX = [754, 1322, 1882, 2457, 2782];
  const starts = LX.map((x, i) => x + letterStartX(LX, i));
  // 最右的 A 起点藏在 S 后面（x = 380）
  near(starts[4]!, 380);
  for (let i = 1; i < 5; i++) assert.ok(starts[i]! > starts[i - 1]!, "起点从左到右依次排开");
});

test("用掉额度的四件事：82% 起一口口接上吃到 0，小脸的五次换档（墨镜 → 笑眯眼 → 圆点眼 → 竖眼 → 冒汗 → 叉叉眼）都在里面，写代码一口吃两档，按下的先后不倒", () => {
  assert.deepEqual(
    BURSTS.map((b) => b.task),
    ["code", "doc", "ppt", "sheet"],
  );
  assert.equal(BURSTS[0]!.from, 82);
  assert.equal(BURSTS.at(-1)!.to, 0);
  BURSTS.forEach((b, i) => {
    if (i) assert.equal(b.from, BURSTS[i - 1]!.to, "接着上一件剩下的吃");
    if (i) assert.ok(b.at > BURSTS[i - 1]!.at, "一件一件按下");
  });
  assert.deepEqual(
    BURSTS.map((b) => `${faceOf(b.from)}>${faceOf(b.to)}`),
    ["full>half", "half>low", "low>last", "last>out"],
  );
});

test("菜单栏时钟：从 14:20 往前走，分钟补零，过了整点进位", () => {
  assert.equal(clockText(14 * 60 + 20, 0), "14:20");
  assert.equal(clockText(14 * 60 + 20, 45), "15:05");
  assert.equal(clockText(14 * 60 + 20, 300), "19:20");
});
