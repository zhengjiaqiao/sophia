/// 状态大脸与额度（原型「片 3 · 用量」的 setFace / react / burst，首屏第 ④ 拍用）：
/// 托盘小脸、菜单栏数字、读数与额度条同步；六档（#628 / #630）换档有表情动作（DESIGN「官网演示里的状态小脸：例外」）。
/// 用掉额度的四件事各有自己的碎片：材质、轨迹、节奏都不一样（burst）。
import { gsap } from "gsap";
import { CODE_GLYPHS, PIECE_HTML, tinyFace, TASKS, type TaskKey } from "../../demos/heroArt.ts";
import { bez, rng } from "../../demos/heroFilm.ts";
import { faceOf, moodVar, type FaceLevel } from "../../demos/marks.ts";
import { fillTemplate } from "../../lib/template.ts";
import { $, $$, css, M, mk, type Box, type Stage, type TL } from "./stage.ts";

const LEVELS: readonly FaceLevel[] = ["full", "plenty", "half", "low", "last", "out"];

export interface FaceText {
  left: string;
  leftShort: string;
  usedUp: string;
}

export interface Face {
  wrap: HTMLElement;
  squash: HTMLElement;
  bob: HTMLElement;
  svg: SVGSVGElement;
  bg: Element;
  bg2: Element;
  fill: Element;
  /// 眼睛：笑眯眼、圆点眼、竖眼、叉叉眼（墨镜单独一组）
  sq: Element;
  rd: Element;
  v: Element;
  x: Element;
  mo: Record<FaceLevel, Element>;
  sweat: SVGPathElement;
  trail: SVGPathElement;
  dizzy: Element;
  dots: SVGCircleElement[];
  glasses: Element;
  glint: Element;
  spark: Element;
  shadow: HTMLElement;
}

export interface UsageUI {
  num: HTMLElement;
  bar: HTMLElement;
  /// 四件事的选择片（按 TASKS 的先后）、四片那一层、用完时的「快进」键
  chips: HTMLElement[];
  tasks: HTMLElement;
  skip: HTMLElement;
  /// 碎片层：在读数与选择片底下（碎片钻进片底、条底，永远不盖住读数和片）
  fx: HTMLElement;
  mbNum: HTMLElement;
  mbItem: HTMLElement;
  clock: HTMLElement;
  tray: HTMLElement;
  tinyWrap: HTMLElement;
  mini: HTMLElement;
  pct: HTMLElement;
}

export interface Usage {
  f: Stage;
  face: Face;
  ui: UsageUI;
  text: FaceText;
  /// 量好的位置（机位层坐标）：四片那一排、额度条、读数文字、读数区、大脸、托盘
  geo: { row: Box; bar: Box; num: Box; read: Box; face: Box; tray: Box };
  state: { rem: number; lv: FaceLevel };
}

export function makeFace(root: HTMLElement): Face {
  const bob = $(".u-bob", root);
  return {
    wrap: root,
    squash: $(".u-squash", root),
    bob,
    svg: $<SVGSVGElement>(".bigface", bob),
    bg: $(".bg", bob),
    bg2: $(".bg2", bob),
    fill: $(".fillrect", bob),
    sq: $(".e-sq", bob),
    rd: $(".e-rd", bob),
    v: $(".e-v", bob),
    x: $(".e-x", bob),
    mo: Object.fromEntries(LEVELS.map((l) => [l, $(`.m-${l}`, bob)])) as Record<FaceLevel, Element>,
    sweat: $<SVGPathElement>(".sweat", bob),
    trail: $<SVGPathElement>(".trail", bob),
    dizzy: $(".dizzy", bob),
    dots: $$<SVGCircleElement>(".dizzy circle", bob),
    glasses: $(".glasses", bob),
    glint: $(".glint", bob),
    spark: $(".spark", bob),
    shadow: $(".u-shadow", root),
  };
}

/// 正在做的那件事（选择片墨色实心）；-1 = 一件都不亮
export function setTask(u: Usage, i: number): void {
  u.ui.chips.forEach((c, k) => c.classList.toggle("on", k === i));
}

/// 读数：大数字、额度条、菜单栏数字、托盘一行
export function renderRem(u: Usage, rem: number): void {
  const r = Math.round(rem);
  const { ui, text } = u;
  if (r > 0) {
    ui.num.innerHTML = "";
    ui.num.append(mk("small"), `${r}%`);
    ui.num.firstChild!.textContent = text.leftShort;
  } else ui.num.textContent = text.usedUp;
  gsap.set(ui.bar, { scaleX: Math.max(0, rem) / 100 });
  gsap.set(ui.mini, { scaleX: Math.max(0, rem) / 100 });
  ui.mbNum.textContent = `${r}%`;
  ui.pct.textContent = r > 0 ? fillTemplate(text.left, { percent: `${r}%` }) : text.usedUp;
}

const setTiny = (u: Usage, lv: FaceLevel) => (u.ui.tinyWrap.innerHTML = tinyFace(lv));

/// 晕圈的三颗小点绕头顶转到角度 a
function placeDots(F: Face, a0: number): void {
  F.dots.forEach((c, i) => {
    const a = a0 + i * 2.09;
    c.setAttribute("cx", String(10 + Math.cos(a) * 5.6));
    c.setAttribute("cy", String(0.6 + Math.sin(a) * 1.3));
    c.style.opacity = String(0.45 + (0.55 * (Math.sin(a) + 1)) / 2);
  });
}

/// 直接摆成某一档（不动画）
export function setFace(u: Usage, lv: FaceLevel): void {
  const F = u.face;
  gsap.set(F.bg, { fill: css(moodVar(lv)) });
  gsap.set(F.fill, { attr: { y: 20 } });
  gsap.set([F.sq, F.rd, F.v, F.x, F.sweat, F.dizzy, ...Object.values(F.mo)], {
    opacity: 0,
    scale: 1,
    x: 0,
    y: 0,
    rotation: 0,
    transformOrigin: "50% 50%",
  });
  gsap.set(F.glasses, {
    opacity: lv === "full" ? 1 : 0,
    x: 0,
    y: 0,
    rotation: 0,
    transformOrigin: "50% 50%",
  });
  if (lv === "plenty") gsap.set(F.sq, { opacity: 1 });
  if (lv === "half") gsap.set(F.rd, { opacity: 1 });
  if (lv === "low") gsap.set(F.v, { opacity: 1 });
  if (lv === "last") gsap.set([F.v, F.sweat], { opacity: 1 });
  if (lv === "out") {
    gsap.set([F.x, F.dizzy], { opacity: 1 });
    placeDots(F, 0);
  }
  gsap.set(F.mo[lv], { opacity: 1 });
  gsap.set(F.trail, { opacity: 0 });
  gsap.set(F.glint, { x: 0 });
  gsap.set(F.spark, { opacity: 0, scale: 0, transformOrigin: "50% 50%" });
  setTiny(u, lv);
}

/// 墨镜反光：亮带从左上往右下扫过两片镜片；strong＝刚戴上那一下（更亮、扫完右镜片角上闪一颗星）
function glintSweep(tl: TL, F: Face, at: number, strong: boolean): void {
  tl.set(F.glint, { x: 0, opacity: strong ? 1 : 0.6 }, at).to(
    F.glint,
    { x: 21, duration: strong ? 0.62 : 0.8, ease: "power2.inOut" },
    at,
  );
  if (strong)
    tl.fromTo(
      F.spark,
      { opacity: 1, scale: 0, rotation: -40 },
      { scale: 0.75, rotation: 15, duration: 0.2, ease: "back.out(3)", immediateRender: false },
      at + 0.42,
    ).to(F.spark, { scale: 0, opacity: 0, duration: 0.2, ease: "power2.in" }, at + 0.62);
}

function tinyPulse(tl: TL, u: Usage, lv: FaceLevel, at: number): void {
  tl.call(() => setTiny(u, lv), undefined, at)
    .fromTo(
      u.ui.tinyWrap,
      { scale: 1.6 },
      { scale: 1, duration: 0.5, ease: M.snap, immediateRender: false },
      at,
    )
    .fromTo(
      u.ui.mbItem,
      { backgroundColor: css("--track") },
      { backgroundColor: "rgba(0,0,0,0)", duration: 0.8, immediateRender: false },
      at,
    );
}

/// 先收旧嘴（0.1 秒），再出新嘴：任何时刻只有一张嘴
function swapMouth(tl: TL, u: Usage, from: FaceLevel, to: FaceLevel, at: number | string): void {
  const t1 = typeof at === "number" ? at + 0.1 : `${at}+=0.1`;
  tl.to(u.face.mo[from], { opacity: 0, duration: 0.1 }, at).fromTo(
    u.face.mo[to],
    { opacity: 0, scaleX: 0.6 },
    {
      opacity: 1,
      scaleX: 1,
      duration: 0.35,
      ease: M.snap,
      transformOrigin: "50% 50%",
      immediateRender: false,
    },
    t1,
  );
}

/// 冒汗（剩 10% 以内）：太阳穴上慢慢冒出来，像表面张力一样晃两下；顺着脸的弧线滑下去、后面留一道淡的湿痕，
/// 到下颌离开脸；还是快用完了，同一处再冒出一颗挂着。at 是冒出来的时刻，整套约 2.15 秒
function sweatRun(tl: TL, F: Face, at: number): void {
  tl.fromTo(
    F.sweat,
    { opacity: 1, scale: 0, x: 0, y: 0, rotation: 0, transformOrigin: "50% 100%" },
    { scale: 1, duration: 0.45, ease: "back.out(2)", immediateRender: false },
    at,
  ).to(
    F.sweat,
    {
      keyframes: [
        { scaleX: 1.14, scaleY: 0.88, duration: 0.12 },
        { scaleX: 0.93, scaleY: 1.07, duration: 0.12 },
        { scaleX: 1, scaleY: 1, duration: 0.12 },
      ],
      ease: "sine.inOut",
    },
    at + 0.32,
  );
  // 顺着脸的弧线往下滑：越滑越快、越拉越长
  const R = 8.2,
    th0 = (-35 * Math.PI) / 180,
    th1 = (45 * Math.PI) / 180,
    P0 = { x: 10 + R * Math.cos(th0), y: 10 + R * Math.sin(th0) };
  const len = F.trail.getTotalLength ? F.trail.getTotalLength() : 12;
  // 沿弧线取 8 个点做关键帧（越往后点越密的时间 = 越滑越快），直接动汗珠本身
  const kf: gsap.TweenVars[] = [];
  for (let i = 1; i <= 8; i++) {
    const v = i / 8,
      th = th0 + (th1 - th0) * v;
    kf.push({
      x: 10 + R * Math.cos(th) - P0.x,
      y: 10 + R * Math.sin(th) - P0.y,
      rotation: 22 * v,
      scaleY: 1 + 0.45 * v,
      scaleX: 1 - 0.2 * v,
      duration: 0.75 * (Math.sqrt(v) - Math.sqrt((i - 1) / 8)),
      ease: "none",
    });
  }
  const s = at + 0.7;
  tl.set(F.sweat, { transformOrigin: "50% 50%" }, s)
    .set(F.trail, { opacity: 0.32, strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, s)
    .to(F.sweat, { keyframes: kf }, s)
    .to(F.trail, { strokeDashoffset: 0, duration: 0.75, ease: "power2.in" }, s)
    // 到下颌离开脸：往下一坠、压扁、淡出；湿痕跟着淡掉
    .to(
      F.sweat,
      { y: "+=4", scaleY: 0.7, scaleX: 1.3, opacity: 0, duration: 0.25, ease: "power2.in" },
      s + 0.75,
    )
    .to(F.trail, { opacity: 0, duration: 0.5 }, s + 0.7)
    .set(
      F.sweat,
      { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, transformOrigin: "50% 100%" },
      s + 1.0,
    )
    .fromTo(
      F.sweat,
      { opacity: 1, scale: 0 },
      { scale: 1, duration: 0.45, ease: "back.out(2)", immediateRender: false },
      s + 1.0,
    );
}

/// 同一件事里一口气跨两档时，后一个动作至少等前一个做到这么久（秒，按前一个换到哪一档）：脸一次只演一个
export const REACT_GAP: Record<FaceLevel, number> = {
  full: 4.2,
  plenty: 0.95,
  half: 0.8,
  low: 0.6,
  last: 1.0,
  out: 1.0,
};

/// 换档的表演（相邻两档，外加回满 out → full）：墨镜飞走 / 笑容收住、睁眼 / 瞪成竖眼、抖 / 冒汗、滑汗 /
/// 叉叉眼、晕 / 回满、墨镜从天而降（#630 画板）
export function react(u: Usage, from: FaceLevel, to: FaceLevel): TL {
  const F = u.face,
    tl = gsap.timeline();
  const refill = from === "out" && to === "full";
  if (refill) {
    tl.set(F.bg2, { fill: css(moodVar("full")) }, 0)
      .fromTo(
        F.fill,
        { attr: { y: 20 } },
        { attr: { y: -2 }, duration: 1.4, ease: "power2.inOut", immediateRender: false },
        0,
      )
      .set(F.bg, { fill: css(moodVar("full")) }, 1.42)
      .set(F.fill, { attr: { y: 20 } }, 1.43);
  } else tl.to(F.bg, { fill: css(moodVar(to)), duration: 0.18, ease: "power1.out" }, 0.04);
  // 托盘里的小脸与大脸同一刻换：回满时等大脸醒过来再换
  tinyPulse(tl, u, to, refill ? 1.1 : 0);
  if (to === "plenty") {
    // 墨镜往上一顶、甩飞出去，脸一伸，笑眯眼弹出来、眨一下
    tl.to(F.glasses, { y: 0.8, duration: 0.14, ease: "power2.out" }, 0)
      .to(F.glasses, { x: -9, y: -26, rotation: -70, duration: 0.55, ease: "power2.out" }, 0.16)
      .to(F.glasses, { opacity: 0, duration: 0.2 }, 0.38)
      .fromTo(
        F.squash,
        { scaleY: 1.08, scaleX: 0.94 },
        { scaleY: 1, scaleX: 1, duration: 0.8, ease: M.settle, immediateRender: false },
        0.16,
      )
      .fromTo(
        F.sq,
        { opacity: 1, scaleY: 0 },
        { scaleY: 1, duration: 0.35, ease: "back.out(3)", immediateRender: false },
        0.6,
      )
      .to(F.sq, { scaleY: 0.12, duration: 0.07, yoyo: true, repeat: 1 }, 1.0);
    swapMouth(tl, u, "full", "plenty", 0.2);
  } else if (to === "half") {
    // 笑容收住：笑眯眼一合、睁成两颗圆点，脸一顿；眼珠往右瞟一眼读数，停半拍再回来；嘴收平
    tl.to(F.sq, { scaleY: 0, duration: 0.1 }, 0)
      .set(F.sq, { opacity: 0 }, 0.1)
      .fromTo(
        F.rd,
        { opacity: 1, scale: 0, x: 0, y: 0 },
        { scale: 1, duration: 0.35, ease: "back.out(3)", immediateRender: false },
        0.1,
      )
      .fromTo(
        F.squash,
        { scaleY: 0.95, scaleX: 1.04 },
        { scaleY: 1, scaleX: 1, duration: 0.7, ease: M.settle, immediateRender: false },
        0.1,
      )
      .to(F.rd, { x: 0.9, y: -0.2, duration: 0.16, ease: "power2.out" }, 0.55)
      .to(F.rd, { x: 0, y: 0, duration: 0.2, ease: "power2.inOut" }, 1.05);
    swapMouth(tl, u, "plenty", "half", 0.05);
  } else if (to === "low") {
    // 瞪大眼：圆点往上下一拉成竖眼，脸左右抖；嘴撇下来
    tl.to(F.rd, { opacity: 0, duration: 0.06 }, 0.08)
      .fromTo(
        F.v,
        { opacity: 1, scaleY: 0.5 },
        { scaleY: 1, duration: 0.45, ease: "back.out(4)", immediateRender: false },
        0.08,
      )
      .fromTo(
        F.squash,
        { x: -5 },
        { x: 5, duration: 0.045, repeat: 9, yoyo: true, ease: "none", immediateRender: false },
        0.05,
      )
      .to(F.squash, { x: 0, duration: 0.05 }, 0.5);
    swapMouth(tl, u, "half", "low", 0.05);
  } else if (to === "last") {
    // 竖眼缩一下、脸一缩，冒汗、滑汗、再冒一颗；嘴撇得更深
    tl.to(
      F.v,
      { scaleY: 0.75, duration: 0.08, yoyo: true, repeat: 1, ease: "sine.inOut" },
      0.05,
    ).fromTo(
      F.squash,
      { scaleY: 0.95, scaleX: 1.04 },
      { scaleY: 1, scaleX: 1, duration: 0.6, ease: M.settle, immediateRender: false },
      0.05,
    );
    sweatRun(tl, F, 0.3);
    swapMouth(tl, u, "low", "last", 0.05);
  } else if (to === "out") {
    tl.to([F.v, F.sweat], { opacity: 0, scale: 0.4, duration: 0.12 }, 0)
      .set(F.trail, { opacity: 0 }, 0)
      .set(F.sweat, { opacity: 0 }, 0.15)
      .fromTo(
        F.x,
        { opacity: 1, scale: 0, rotation: 90 },
        { scale: 1, rotation: 0, duration: 0.45, ease: "back.out(3)", immediateRender: false },
        0.14,
      )
      .to(F.squash, { scaleY: 0.92, scaleX: 1.05, duration: 0.35, ease: "power2.out" }, 0.05)
      .to(
        F.squash,
        {
          keyframes: [
            { rotation: 11 },
            { rotation: -9 },
            { rotation: 7 },
            { rotation: -5 },
            { rotation: 3 },
            { rotation: 0 },
          ],
          duration: 1.6,
          ease: "sine.inOut",
        },
        0.2,
      )
      .set(F.dizzy, { opacity: 1 }, 0.2);
    const o = { a: 0 };
    tl.to(
      o,
      { a: Math.PI * 4, duration: 2.2, ease: "power1.out", onUpdate: () => placeDots(F, o.a) },
      0.2,
    );
    swapMouth(tl, u, "last", "out", 0.05);
  } else if (refill) {
    // 先像杯子一样从下往上灌满，灌到一半醒过来
    tl.to(F.squash, { scaleY: 1, scaleX: 1, rotation: 0, duration: 0.2 }, 0)
      .to(F.dizzy, { opacity: 0, duration: 0.2 }, 0)
      .to(F.x, { opacity: 0, scale: 0.6, duration: 0.1 }, 0.7)
      // 困一下：半睁的眼皮颤两下（不到 0.3 秒）
      .fromTo(
        F.sq,
        { opacity: 1, scaleY: 0 },
        { scaleY: 0.25, duration: 0.12, immediateRender: false },
        0.82,
      )
      .to(F.sq, { scaleY: 0.12, duration: 0.07, yoyo: true, repeat: 1, ease: "sine.inOut" }, 0.94)
      // 醒过来：眼睛睁开、脸一弹，紧接着眨一下
      .to(F.sq, { scaleY: 1, duration: 0.24, ease: "back.out(3)" }, 1.1)
      .fromTo(
        F.squash,
        { scale: 0.88 },
        { scale: 1, duration: 0.8, ease: M.settle, immediateRender: false },
        1.1,
      )
      .to(F.sq, { scaleY: 0.15, duration: 0.07, yoyo: true, repeat: 1 }, 1.42);
    swapMouth(tl, u, "out", "plenty", 0.45);
    // 抬头：先往上看（眼睛上移、脸微微后仰），这一拍就是留给观众的「要来了」
    tl.to(F.sq, { y: -0.9, duration: 0.25, ease: "power2.out" }, 1.62)
      .to(F.squash, { rotation: -3, yPercent: -1.5, duration: 0.3, ease: "power2.out" }, 1.62)
      // 墨镜从上面掉下来：重力加速，0.4 秒落到脸上，只歪一点
      .set(F.glasses, { opacity: 1, x: -1, y: -17, rotation: -7 }, 2.0)
      .to(F.glasses, { y: 0, x: 0, rotation: 0, duration: 0.4, ease: "power3.in" }, 2.0)
      .to(F.squash, { rotation: 0, yPercent: 0, duration: 0.25, ease: "power2.in" }, 2.15)
      // 砸上：脸挤扁、回弹，再左右晃两下收住
      .addLabel("clack", 2.4)
      .set(F.sq, { opacity: 0, y: 0 }, "clack")
      .fromTo(
        F.squash,
        { scaleY: 0.82, scaleX: 1.14 },
        { scaleY: 1, scaleX: 1, duration: 0.9, ease: M.settle, immediateRender: false },
        "clack",
      )
      .fromTo(
        F.glasses,
        { y: 0 },
        {
          keyframes: [
            { y: -1.6, duration: 0.15, ease: "power2.out" },
            { y: 0, duration: 0.22, ease: "bounce.out" },
          ],
          immediateRender: false,
        },
        "clack",
      )
      .to(
        F.squash,
        {
          keyframes: [
            { rotation: 3.5, duration: 0.16 },
            { rotation: -2, duration: 0.16 },
            { rotation: 0, duration: 0.22 },
          ],
          ease: "sine.inOut",
        },
        "clack+=0.12",
      )
      .fromTo(
        F.shadow,
        { scaleX: 1.28, opacity: 0.13 },
        { scaleX: 1, opacity: 0.07, duration: 0.6, immediateRender: false },
        "clack",
      );
    swapMouth(tl, u, "plenty", "full", "clack");
    // 反光单独一拍
    glintSweep(tl, F, 2.85, true);
    // 开心地跳两下，然后停住（大脸仍在轻轻起伏）
    [3.4, 3.8].forEach((t0, i) => {
      tl.to(F.squash, { yPercent: -10 + i * 4, duration: 0.2, ease: "power2.out" }, t0)
        .to(F.squash, { yPercent: 0, duration: 0.2, ease: "power2.in" }, t0 + 0.2)
        .fromTo(
          F.squash,
          { scaleY: 0.92, scaleX: 1.06 },
          { scaleY: 1, scaleX: 1, duration: 0.4, ease: M.settle, immediateRender: false },
          t0 + 0.4,
        );
    });
  }
  return tl;
}

/// 一颗碎片的出发、飞行时长（落进额度条在 t0 + d）
interface Shot {
  i: number;
  t0: number;
  d: number;
  after: number;
}
interface Pt {
  x: number;
  y: number;
}
/// 碎片的空域：额度条右段的上空，读数的右边，躲开大脸与托盘。碎片从选择片那一排的右上角钻出来，
/// 只在这块里飞，落进额度条的右端；贝塞尔的控制点都在读数右边，整条弧就不会从读数上面过
export interface Zone {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
interface Route {
  /// 出发（选择片那一排的右上角，藏在片与额度条之间的缝里、条的底下）
  s: Pt;
  /// 落点（额度条右端，碎片钻进条底下）
  t: Pt;
  z: Zone;
}
/// 一件事的碎片怎么做、怎么飞：n 颗，plan 排出发与时长，make 造元素，fly 把它沿 Route 送到（t0 + d 那一刻正好到）
interface Style {
  n: number;
  plan: (i: number, rand: () => number) => { t0: number; d: number };
  make: (i: number, rand: () => number) => HTMLElement;
  fly: (tl: TL, p: HTMLElement, q: Shot, r: Route, rand: () => number) => void;
}

/// 空域：左边界是读数文字的右端（窄版大脸挡着时再往右让到大脸外），右边界是读数区的右端，
/// 下边界是额度条顶，上边界取 lift 高，碰到横向重叠的大脸、托盘就压到它们底下
export function zoneOf(
  g: { bar: Box; num: Box; read: Box; face: Box; tray: Box },
  lift: number,
): Zone {
  const right = (b: Box) => b.x + b.w / 2,
    bottom = (b: Box) => b.y + b.h / 2;
  const x1 = right(g.read);
  let x0 = right(g.num) + 8;
  if (right(g.face) + 6 > x0 && x1 - (right(g.face) + 6) >= 60) x0 = right(g.face) + 6;
  const y1 = g.bar.y - g.bar.h / 2 - 4;
  let y0 = y1 - lift;
  for (const b of [g.face, g.tray])
    if (b.x - b.w / 2 < x1 && right(b) > x0 && bottom(b) > y0) y0 = bottom(b) + 6;
  return { x0, x1, y0: Math.min(y0, y1 - 36), y1 };
}

/// 沿三次贝塞尔飞（每帧算位置；extra 给转角、缩放之类）
function along(
  tl: TL,
  p: HTMLElement,
  g: Pt[],
  t0: number,
  d: number,
  ease: string,
  extra: (t: number) => gsap.TweenVars = () => ({}),
): void {
  const pr = { t: 0 };
  tl.to(
    pr,
    {
      t: 1,
      duration: d,
      ease,
      onUpdate: () => {
        const c = bez(g, pr.t);
        gsap.set(p, { x: c.x, y: c.y, ...extra(pr.t) });
      },
    },
    t0,
  );
}

const piece = (cls: string, html = "") => mk("span", `pt ${cls}`, html);
/// 表格的格子从小表上落进条里要多久
const SHEET_FALL = 0.18;

const STYLES: Record<TaskKey, Style> = {
  // 写代码：一股又快又密的等宽字符流，从右端往上喷、在空域里打个弯扎回条的右端（像一道喷泉），不转
  code: {
    n: 18,
    plan: (i, rand) => ({ t0: 0.05 + i * 0.035, d: 0.4 + rand() * 0.08 }),
    make: (i) => {
      const p = piece("pt-code");
      // 代码字符按文字放（「</>」当 HTML 会被吃掉）
      p.textContent = CODE_GLYPHS[i % CODE_GLYPHS.length]!;
      return p;
    },
    fly: (tl, p, q, { s, t, z }, rand) => {
      const zw = z.x1 - z.x0;
      const g = [
        s,
        { x: s.x + 2, y: z.y0 + (z.y1 - z.y0) * 0.05 },
        { x: z.x0 + zw * (0.3 + rand() * 0.06), y: z.y0 },
        t,
      ];
      tl.fromTo(
        p,
        { scale: 0.5 },
        { scale: 1, duration: 0.12, ease: "power2.out", immediateRender: false },
        q.t0,
      );
      along(tl, p, g, q.t0, q.d, "power1.in");
    },
  },
  // 改文档：几页纸飘到空域高处，一边飘一边翻、左右晃，再落进条里
  doc: {
    n: 6,
    plan: (i, rand) => ({ t0: 0.06 + i * 0.11, d: 0.8 + rand() * 0.15 }),
    make: () => piece("pt-doc", PIECE_HTML.doc),
    fly: (tl, p, q, { s, t, z }, rand) => {
      const zw = z.x1 - z.x0,
        zh = z.y1 - z.y0;
      const g = [
        s,
        { x: z.x0 + zw * (0.75 + rand() * 0.2), y: z.y0 - zh * 0.1 },
        { x: z.x0 + zw * (0.1 + rand() * 0.25), y: z.y0 + zh * 0.35 },
        t,
      ];
      const spin = (q.i % 2 ? 1 : -1) * (14 + rand() * 10);
      gsap.set(p, { transformPerspective: 260 });
      along(tl, p, g, q.t0, q.d, "sine.inOut", (k) => ({
        // 飘：转角来回摆、纸面前后翻（像在空中打着旋落下）
        rotation: spin * Math.sin(k * Math.PI * 2.4),
        rotationX: 48 * Math.sin(k * Math.PI * 3.2),
      }));
      tl.fromTo(
        p,
        { scale: 0.4 },
        { scale: 1, duration: 0.25, ease: "back.out(2)", immediateRender: false },
        q.t0,
      );
    },
  },
  // 做 PPT：一张张小幻灯片翻着出来（侧面转到正面），在空域里抛一道高弧，落下前再翻一圈
  ppt: {
    n: 6,
    plan: (i, rand) => ({ t0: 0.06 + i * 0.12, d: 0.62 + rand() * 0.1 }),
    make: () => piece("pt-ppt", PIECE_HTML.ppt),
    fly: (tl, p, q, { s, t, z }, rand) => {
      const zw = z.x1 - z.x0;
      const g = [
        s,
        { x: z.x0 + zw * (0.05 + rand() * 0.2), y: z.y0 - (z.y1 - z.y0) * 0.25 },
        { x: z.x0 + zw * (0.55 + rand() * 0.2), y: z.y0 },
        t,
      ];
      gsap.set(p, { transformPerspective: 300 });
      tl.fromTo(
        p,
        { rotationY: 90, scale: 0.7 },
        { rotationY: 0, scale: 1, duration: 0.28, ease: "back.out(1.6)", immediateRender: false },
        q.t0,
      ).to(p, { rotationY: -360, duration: 0.3, ease: "power2.in" }, q.t0 + q.d - 0.3);
      along(tl, p, g, q.t0, q.d, "power2.inOut", (k) => ({ rotation: (k - 0.5) * 16 }));
    },
  },
  // 分析表格：格子先弹到空域里排成一张小表（表头一行填灰），停一下，再一列一列落进条的右端、咔一下卡进去
  sheet: {
    n: 12,
    plan: (i) => {
      const col = i % 4,
        row = Math.floor(i / 4);
      // 落下按列（同一列从下往上紧跟着）；落进条里在 0.7 + 0.08·列 + 0.025·(2 − 行) + 落下的时长
      return {
        t0: 0.04 + i * 0.03,
        d: 0.66 + col * 0.08 + (2 - row) * 0.025 + SHEET_FALL - i * 0.03,
      };
    },
    make: (i) => {
      const p = piece("pt-sheet");
      if (i < 4) p.classList.add("hd");
      return p;
    },
    fly: (tl, p, q, { s, t, z }) => {
      const col = q.i % 4,
        row = Math.floor(q.i / 4);
      // 格子挨着排（边线叠在一起），拼成一张 4 × 3 的小表，摆在空域正中
      const cell = p.offsetWidth - 1.5;
      const gx = (z.x0 + z.x1) / 2 + (col - 1.5) * cell,
        gy = z.y0 + (z.y1 - z.y0) * 0.5 + (row - 1) * cell - cell;
      const form = 0.3;
      const fall = q.t0 + q.d - SHEET_FALL;
      tl.fromTo(
        p,
        { x: s.x, y: s.y, scale: 0.3 },
        { x: gx, y: gy, scale: 1, duration: form, ease: "back.out(2.4)", immediateRender: false },
        q.t0,
      )
        // 卡到位：一下压扁回弹
        .fromTo(
          p,
          { scaleY: 0.7, scaleX: 1.2 },
          { scaleY: 1, scaleX: 1, duration: 0.25, ease: M.snap, immediateRender: false },
          q.t0 + form,
        )
        .to(p, { y: gy - cell * 0.4, duration: 0.08, ease: "power2.out" }, fall - 0.08)
        .to(p, { x: t.x, y: t.y, duration: SHEET_FALL, ease: "power3.in" }, fall);
    },
  },
};

/// 一件事：选择片按下 → 这件事自己的碎片一颗颗飞进额度条，条一口一口被吃掉；跨档那一口触发表情
export function burst(u: Usage, from: number, to: number, ti: number): TL {
  const f = u.f,
    tl = gsap.timeline(),
    H = f.H(),
    task = TASKS[ti % TASKS.length]!,
    style = STYLES[task],
    chip = u.ui.chips[ti]!;
  tl.call(() => setTask(u, ti), undefined, 0);
  const { bar, row } = u.geo;
  const n = style.n,
    rand = rng(Math.round(from * 13 + to));
  // 空域高度：宽版舞台高的 0.3，窄版 0.15（读数在大脸下面，再高会扫过脸）
  const z = zoneOf(u.geo, H * (f.narrow() ? 0.15 : 0.3));
  tl.to(chip, { scale: 0.93, duration: 0.09, ease: "power2.out" }, 0).to(
    chip,
    { scale: 1, duration: 0.5, ease: M.settle },
    0.09,
  );
  const st = { rem: from };
  const step = (from - to) / n;
  // 先排好每颗的出发与飞行时长，再按「到达先后」分配每一口吃掉多少（先到先吃）
  const plan: Shot[] = Array.from({ length: n }, (_, i) => ({
    i,
    ...style.plan(i, rand),
    after: 0,
  }));
  plan
    .slice()
    .sort((x, y) => x.t0 + x.d - (y.t0 + y.d))
    .forEach((q, k) => (q.after = k === n - 1 ? to : from - step * (k + 1)));
  for (const q of plan) {
    const { i, t0, d, after } = q;
    const p = style.make(i, rand);
    u.ui.fx.append(p);
    const r: Route = {
      s: { x: row.x + row.w / 2 - 10 - rand() * 6, y: row.y - row.h / 2 - 2 },
      t: { x: bar.x + bar.w / 2 - 4 - rand() * bar.w * 0.06, y: bar.y },
      z,
    };
    tl.set(p, { opacity: 0, x: r.s.x, y: r.s.y, xPercent: -50, yPercent: -50 }, 0).set(
      p,
      { opacity: 1 },
      t0,
    );
    style.fly(tl, p, q, r, rand);
    tl.to(p, { scale: 0, opacity: 0, duration: 0.1 }, t0 + d)
      .to(
        st,
        { rem: after, duration: 0.1, ease: "none", onUpdate: () => renderRem(u, st.rem) },
        t0 + d,
      )
      .fromTo(
        u.ui.bar.parentElement!,
        { y: -2 },
        { y: 0, duration: 0.25, ease: M.settle, immediateRender: false },
        t0 + d,
      )
      .call(() => p.remove(), undefined, t0 + d + 0.12);
  }
  // 跨档的那几口（按落下先后）：每跨一档脸换一次；一口气跨两档时脸排队，前一个动作做到 REACT_GAP 再做下一个
  let cur = faceOf(from),
    free = 0;
  for (const q of plan.slice().sort((x, y) => x.t0 + x.d - (y.t0 + y.d))) {
    const next = faceOf(Math.max(0, Math.round(q.after * 100) / 100));
    if (next === cur) continue;
    const at = Math.max(q.t0 + q.d, free);
    tl.add(react(u, cur, next), at);
    free = at + REACT_GAP[next];
    cur = next;
  }
  // 最后一颗落下：额度用完就把四片换成「快进」键
  const lastHit = Math.max(...plan.map((q) => q.t0 + q.d)) + 0.12;
  tl.call(
    () => {
      u.state.rem = to;
      u.state.lv = faceOf(to);
    },
    undefined,
    lastHit,
  );
  if (to <= 0) {
    tl.to(u.ui.tasks, { opacity: 0, y: 6, duration: 0.25, ease: "power2.in" }, lastHit)
      .set(u.ui.skip, { visibility: "visible" }, lastHit + 0.15)
      .fromTo(
        u.ui.skip,
        { opacity: 0, scale: 0.8 },
        { opacity: 1, scale: 1, duration: 0.35, ease: M.snap, immediateRender: false },
        lastHit + 0.15,
      );
  }
  return tl;
}
