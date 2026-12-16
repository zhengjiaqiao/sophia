/// 首屏短片的主时间线（原型 concepts.src.html 的 HERO：五拍连成一条预告片，约 30 秒一轮）：
/// ① 「70」炸开成名字球 → ② 三家各飞进一个 agent → ③ 广场里一张卡连到四个 agent
/// → ④ 托盘小脸长成大脸，写代码 / 改文档 / 做 PPT / 分析表格用完额度，5 小时后回满、墨镜砸回 → ⑤ 大脸缩成字标的 S，字母推出，猫从 H 后面探头，落字。
/// 同一套动效语言：机位、蓄力、弧线、撞上回弹、每拍一块两行字幕。纯算式在 demos/heroFilm.ts。
import { gsap } from "gsap";
import {
  activeBeat,
  beatStarts,
  BEATS,
  bez,
  BURSTS,
  clockText,
  letterStartX,
  loupeCone,
  segmentFills,
} from "../../demos/heroFilm.ts";
import { makeCat, type Cat } from "./cat.ts";
import {
  burst,
  makeFace,
  react,
  renderRem,
  setFace,
  setTask,
  type FaceText,
  type Usage,
} from "./face.ts";
import { makeSphere, type Sphere } from "./sphere.ts";
import { $, $$, css, M, mk, mks, Stage, type Box, type TL } from "./stage.ts";
import { fillTemplate } from "../../lib/template.ts";

export interface FilmData {
  providers: string[];
  near: string[];
  mid: string[];
  pick: string;
  text: FaceText;
}

interface Tile {
  el: HTMLElement;
  b: HTMLElement;
  dot: HTMLElement;
  plan: string | null;
}

const Z0: Box = { x: 0, y: 0, w: 0, h: 0 };
/// 字标里 S（含重影）的中心与高（viewBox 比例），脸缩进去时对准它
const S_BOX = { cx: 349 / 3304, cy: 491.5 / 916, h: 783 / 916 };
/// O P H I A 在字标 viewBox 里的横坐标（assets/logo/wordmark.svg 的 translate）
const LX = [754, 1322, 1882, 2457, 2782];

/// 元素在 root 里的布局位置（CSS px）：沿 offsetParent 链往上累加，绝对定位的取算出来的 left / top（带小数，不取整），
/// 其余取 offsetLeft / offsetTop。布局坐标不经过屏幕：页面缩放、设备像素比、机位推拉（祖先的 transform）都不进来
function layoutBox(el: HTMLElement, root: HTMLElement): Box {
  const cs = getComputedStyle(el);
  const w = parseFloat(cs.width) || el.offsetWidth,
    h = parseFloat(cs.height) || el.offsetHeight;
  let x = 0,
    y = 0;
  for (let e: HTMLElement | null = el; e && e !== root; e = e.offsetParent as HTMLElement | null) {
    const c = getComputedStyle(e);
    if (c.position === "absolute" && c.left !== "auto") {
      x += parseFloat(c.left) + parseFloat(c.marginLeft);
      y += parseFloat(c.top) + parseFloat(c.marginTop);
    } else {
      x += e.offsetLeft;
      y += e.offsetTop;
    }
    const p = e.offsetParent as HTMLElement | null;
    if (p && p !== root) {
      x += p.clientLeft;
      y += p.clientTop;
    }
  }
  return { x: x + w / 2, y: y + h / 2, w, h };
}

/// 补间写在元素上的位移（x / y / xPercent / yPercent，GSAP 的 transform 不进布局）
function shift(el: Element, w: number, h: number): { x: number; y: number } {
  const g = (k: string) => Number(gsap.getProperty(el, k)) || 0;
  return { x: g("x") + (g("xPercent") * w) / 100, y: g("y") + (g("yPercent") * h) / 100 };
}

/// 放大镜：托盘小脸 → 大脸。圈是小脸格子的子元素、由 CSS 居中（hero-film.css 的 .lens-ring），不用量；
/// 锥画在机位层里的 svg 上，两头都按布局坐标现算（layoutBox），和两张脸同一个坐标系：
/// 小脸那头切圈（半径 = 格子一半 + --lens-pad），大脸那头切大脸外 pad 处，跟着大脸的起伏、跳动、缩进字标走。
/// 每帧重算（机位推拉、改窗口、字体晚到、大脸在动都跟得上）
function liveLoupe(
  f: Stage,
  svg: SVGSVGElement,
  cell: HTMLElement,
  face: { wrap: HTMLElement; squash: HTMLElement; bob: HTMLElement },
  pad: number,
): void {
  svg.innerHTML = "";
  svg.removeAttribute("viewBox");
  const cone = mks("path", { class: "loupe" }),
    edge = mks("path", { class: "loupe-edge" });
  svg.append(cone, edge);
  const draw = () => {
    if (getComputedStyle(svg).opacity === "0") return;
    // svg 铺满它的父层（inset: 0），原点就是父层的左上角
    const o = layoutBox(svg.parentElement!, f.cam);
    const t = layoutBox(cell, f.cam);
    if (!t.w) return;
    const lensPad = parseFloat(getComputedStyle(cell).getPropertyValue("--lens-pad")) || 0;
    const tu = shift($(".u-tray", f.el), 0, 0);
    const b = layoutBox(face.wrap, f.cam);
    const k = Number(gsap.getProperty(face.wrap, "scale")) || 1;
    let bx = b.x,
      by = b.y;
    for (const e of [face.wrap, face.squash, face.bob]) {
      const d = shift(e, b.w, b.h);
      bx += d.x;
      by += d.y;
    }
    const c = loupeCone(
      { x: t.x + tu.x - (o.x - o.w / 2), y: t.y + tu.y - (o.y - o.h / 2), r: t.w / 2 + lensPad },
      { x: bx - (o.x - o.w / 2), y: by - (o.y - o.h / 2), r: (b.w / 2) * k + pad },
    );
    cone.setAttribute("d", c ? c.fill : "");
    edge.setAttribute("d", c ? c.edge : "");
  };
  gsap.ticker.add(draw);
  f.offs.push(() => gsap.ticker.remove(draw));
  draw();
}

/// 一次接线：名字蓄力 → 变成一枚卡片沿弧线飞过去（尾迹是橙色的「接通」）→ 撞进 agent 的槽，旧的弹飞
function fly(
  f: Stage,
  wires: SVGSVGElement,
  nameEl: HTMLElement,
  tile: Tile,
  {
    dur = 0.7,
    quick = false,
    vertical,
    lift = 0.3,
  }: { dur?: number; quick?: boolean; vertical?: boolean; lift?: number },
): TL {
  const tl = gsap.timeline();
  const label = nameEl.dataset.name!;
  const chip = mk("div", "chip");
  chip.textContent = label;
  f.fx.append(chip);
  gsap.set(chip, { opacity: 0 });
  const wire = mks("path", { class: "wire" }),
    tail = mks("path", { class: "tail" });
  wires.append(wire, tail);
  const ring = mk("div", "m-ring");
  f.fx.append(ring);
  const oldLabel = tile.plan;
  tile.plan = label;
  const old = oldLabel ? mk("span", "eject") : null;
  if (old) {
    old.textContent = oldLabel;
    f.fx.append(old);
    gsap.set(old, { opacity: 0 });
  }
  const vert = () => vertical ?? f.narrow();
  let g: { x: number; y: number }[] | null = null,
    len = 1,
    cw = 0,
    ch = 0;
  const pr = { p: 0 };
  const geo = () => {
    const a = f.at(nameEl),
      b = f.at(tile.b.parentElement!);
    const W = f.W(),
      H = f.H();
    const p0 = { x: a.x, y: a.y };
    const p3 = { x: b.x - b.w / 2 + Math.min(b.w * 0.35, 60), y: b.y };
    g = vert()
      ? [
          p0,
          { x: p0.x + (p0.x - p3.x) * 0.25, y: p0.y - H * 0.16 },
          { x: p3.x, y: p3.y - H * 0.34 },
          p3,
        ]
      : [
          p0,
          { x: p0.x - W * 0.08, y: p0.y - H * lift },
          { x: p3.x + W * 0.26, y: p3.y - H * 0.04 },
          p3,
        ];
    const d = `M${g[0]!.x},${g[0]!.y} C${g[1]!.x},${g[1]!.y} ${g[2]!.x},${g[2]!.y} ${g[3]!.x},${g[3]!.y}`;
    wire.setAttribute("d", d);
    tail.setAttribute("d", d);
    len = wire.getTotalLength();
    cw = chip.offsetWidth;
    ch = chip.offsetHeight;
    wire.style.strokeDasharray = `0 ${len}`;
    tail.style.strokeDasharray = `0 ${len}`;
    gsap.set(chip, { x: p0.x - cw / 2, y: p0.y - ch / 2 });
  };
  const draw = () => {
    // 撤销（重播）时补间会倒回起点再触发一次更新，那时还没量过
    if (!g) return;
    const pt = bez(g, pr.p),
      ah = bez(g, Math.min(1, pr.p + 0.02));
    const ang = (Math.atan2(ah.y - pt.y, ah.x - pt.x) * 180) / Math.PI;
    gsap.set(chip, {
      x: pt.x - cw / 2,
      y: pt.y - ch / 2,
      rotation: gsap.utils.clamp(-14, 14, (ang - (vert() ? 90 : 180)) * 0.12),
    });
    const done = len * pr.p,
      trail = Math.min(len * 0.28, done);
    wire.style.strokeDasharray = `${done} ${len}`;
    tail.style.strokeDasharray = `${trail} ${len}`;
    tail.style.strokeDashoffset = `${-(done - trail)}`;
  };
  // 蓄力：缩一下、抖两下
  tl.to(nameEl, { scale: 0.82, duration: quick ? 0.12 : 0.22, ease: "power2.out" })
    .to(
      nameEl,
      { x: "+=1.6", duration: 0.035, repeat: quick ? 1 : 3, yoyo: true, ease: "none" },
      "<+0.06",
    )
    .call(geo)
    // 弹出：字变成一枚卡片
    .to(nameEl, { opacity: 0.18, scale: 1, duration: 0.2 })
    .fromTo(
      chip,
      { opacity: 0, scale: 0.5 },
      { opacity: 1, scale: 1.12, duration: 0.2, ease: "back.out(3)", immediateRender: false },
      "<",
    )
    // 飞
    .to(pr, { p: 1, duration: dur, ease: "power2.inOut", onUpdate: draw }, "<+0.05")
    .to(chip, { scale: 0.95, duration: dur, ease: "power1.in" }, "<")
    // 撞上
    .addLabel("hit")
    .to(chip, { scale: 0.4, opacity: 0, duration: 0.14, ease: "power2.in" }, "hit")
    .call(
      () => {
        if (old) {
          const r = f.at(tile.b);
          gsap.set(old, { x: r.x - r.w / 2, y: r.y - old.offsetHeight / 2, opacity: 1 });
        }
        tile.b.textContent = label;
        tile.b.classList.remove("empty");
        const r = f.at(tile.b.parentElement!);
        gsap.set(ring, { x: g![3]!.x, y: r.y });
      },
      undefined,
      "hit+=0.04",
    )
    .fromTo(
      tile.b,
      { scale: 1.35, opacity: 0.4 },
      { scale: 1, opacity: 1, duration: 0.7, ease: M.settle, immediateRender: false },
      "hit+=0.04",
    )
    .fromTo(
      tile.el,
      { scaleX: 1.045, scaleY: 0.9 },
      { scaleX: 1, scaleY: 1, duration: 0.8, ease: M.settle, immediateRender: false },
      "hit+=0.04",
    )
    .fromTo(
      ring,
      { scale: 0.3, opacity: 0.9 },
      { scale: 2.2, opacity: 0, duration: 0.6, ease: "expo.out", immediateRender: false },
      "hit+=0.04",
    )
    .to(tile.dot, { scale: 1, duration: 0.45, ease: M.snap }, "hit+=0.08")
    .to([wire, tail], { opacity: 0, duration: 0.45 }, "hit+=0.05")
    .to(nameEl, { opacity: 1, duration: 0.5 }, "hit+=0.2");
  // 旧的那家被顶飞：往上一蹦、翻着落出画面
  if (old)
    tl.to(
      old,
      { yPercent: -220, xPercent: 12, rotation: -16, duration: 0.24, ease: "power2.out" },
      "hit+=0.05",
    ).to(
      old,
      { yPercent: 520, xPercent: 40, rotation: 42, opacity: 0, duration: 0.6, ease: "power2.in" },
      "hit+=0.29",
    );
  tl.call(() => {
    chip.remove();
    ring.remove();
    wire.remove();
    tail.remove();
    old?.remove();
  });
  return tl;
}

/// 原件（中间那张卡）到某个 agent 槽里那一条的连线
function linkD(
  f: Stage,
  from: { x: number; y: number },
  chip: { y: number },
  slot: { x: number; y: number; w: number; h: number },
): string {
  if (f.narrow()) {
    const left = slot.x < from.x,
      ex = left ? slot.x + slot.w / 2 : slot.x - slot.w / 2,
      ey = chip.y;
    return `M${from.x},${from.y} C${from.x},${ey} ${from.x},${ey} ${ex},${ey}`;
  }
  const ex = slot.x,
    ey = slot.y - slot.h / 2,
    my = (from.y + ey) / 2;
  return `M${from.x},${from.y} C${from.x},${my} ${ex},${my} ${ex},${ey}`;
}

/// 画一条连线：跟着飞出去的那张一起长过去，落地处一个小圆点
function addLink(
  tl: TL,
  svg: SVGSVGElement,
  d: string,
  t0: number,
  dur: number,
  hit: number,
): void {
  const path = mks("path", { class: "s-link", d });
  svg.append(path);
  const len = path.getTotalLength();
  const end = path.getPointAtLength(len);
  const dot = mks("circle", { class: "s-link s-dot", cx: end.x, cy: end.y, r: 3.2 });
  svg.append(dot);
  // 圆头的虚线在「长度为 0」的那一段也会画出一个点：开画之前整条藏起来
  gsap.set(path, { strokeDasharray: len, strokeDashoffset: len, opacity: 0 });
  gsap.set(dot, { opacity: 0 });
  tl.set(path, { stroke: css("--accent"), opacity: 1 }, t0)
    .to(path, { strokeDashoffset: 0, duration: dur, ease: M.launch }, t0)
    .to(path, { stroke: css("--ink-mute"), duration: 0.5, ease: "power1.out" }, hit + 0.05)
    .fromTo(
      dot,
      { opacity: 1, scale: 0, transformOrigin: "50% 50%" },
      { scale: 1, duration: 0.35, ease: "back.out(3)", immediateRender: false },
      hit,
    );
}

export class HeroFilm {
  readonly f: Stage;
  readonly data: FilmData;
  readonly segStarts = beatStarts();
  /// 访客按了暂停（不因进出视口改变）
  userPaused = false;
  /// 一轮放完时不在视口里：等回到视口再接着循环
  wantLoop = false;
  inView = true;
  started = false;
  /// 播放状态变了（开播、暂停、放完）时通知控件
  onState: () => void = () => {};

  private sph!: Sphere;
  private tiles!: Tile[];
  private use!: Usage;
  private cat!: Cat;
  private catOn = false;
  private wires!: SVGSVGElement;
  private caps!: Record<string, HTMLElement>;
  private readonly bars: HTMLElement[];
  /// 五段进度条的键：正在放的那一段标 aria-current
  private readonly segs: HTMLElement[];
  private current = -1;

  constructor(root: HTMLElement, data: FilmData) {
    const stage = $(".stage", root);
    const dyn = $$(".cam > *", stage).concat($$(".h-caps", stage));
    this.f = new Stage(stage, dyn);
    this.data = data;
    this.bars = $$(".reel b", root);
    this.segs = $$(".reel button", root);
  }

  get playing(): boolean {
    return !!this.f.tl && !this.userPaused && !this.f.tl.paused();
  }

  /// 从头开一轮（重排、重新量、重新编排）
  start(): void {
    const f = this.f;
    f.stop();
    this.started = true;
    f.el.parentElement!.setAttribute("data-started", "");
    f.ctx = gsap.context(() => {
      gsap.set(f.cam, { x: 0, y: 0, scale: 1 });
      this.layout();
      const tl = this.master();
      f.tl = tl;
      // 重排重播（改了窗口大小）时保持访客按下的暂停
      if (this.userPaused || !this.inView) tl.paused(true);
      tl.eventCallback("onComplete", () => {
        f.tl = null;
        f.ctx?.add(() => this.idle());
        this.onState();
      });
    }, f.el);
    this.onState();
  }

  /// 跳到第 i 拍：从头重排，再把时间线拨到那一拍的起点
  seek(i: number): void {
    this.userPaused = false;
    this.wantLoop = false;
    this.start();
    this.f.tl?.seek(this.segStarts[i]!);
    this.onState();
  }

  toggle(): void {
    if (!this.f.tl) {
      this.userPaused = false;
      this.wantLoop = false;
      this.start();
    } else {
      this.userPaused = !this.userPaused;
      this.f.tl.paused(this.userPaused);
    }
    this.onState();
  }

  /// 进出视口：出去就停，回来接着放（访客按了暂停的除外）
  visible(on: boolean): void {
    this.inView = on;
    if (!this.f.tl) {
      if (on && this.wantLoop && !this.userPaused) {
        this.wantLoop = false;
        this.start();
      }
      return;
    }
    this.f.tl.paused(!on || this.userPaused);
    this.onState();
  }

  /// 一轮放完：进度条满格，0.25 秒后从「70」重新开始
  private idle(): void {
    this.bars.forEach((b) => gsap.set(b, { scaleX: 1 }));
    gsap.delayedCall(0.25, () => {
      if (!this.userPaused && this.inView) this.start();
      else this.wantLoop = true;
    });
  }

  /// 进度条上正在放的那一段（读屏念「当前」）
  private mark(i: number): void {
    if (i === this.current) return;
    this.current = i;
    this.segs.forEach((b, k) => {
      if (k === i) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
    });
  }

  private layout(): void {
    const f = this.f,
      st = f.el,
      data = this.data;
    this.wires = $<SVGSVGElement>(".cam > svg.wires:not(.h-loupe)", st);
    this.wires.innerHTML = "";
    this.wires.setAttribute("viewBox", `0 0 ${f.W()} ${f.H()}`);
    // 字幕：一开始就藏好（升起之前不闪）
    this.caps = Object.fromEntries($$(".h-cap", st).map((c) => [c.dataset.cap!, c]));
    for (const c of Object.values(this.caps)) {
      gsap.set(c, { opacity: 0 });
      gsap.set($$(".i", c), { yPercent: 110 });
    }
    // ① 名字球（正圆；首屏里不能拖，点舞台是暂停）
    const field = $(".h-field", st);
    const ball = mk("div", "h-ball");
    field.append(ball);
    this.sph = makeSphere(f, ball, { all: data.providers, near: data.near, mid: data.mid }, 11);
    // ② 三个能接第三方模型的 agent
    this.tiles = $$(".h-agents .m-tile", st).map((el) => ({
      el,
      b: $("b", el),
      dot: $(".m-dot", el),
      plan: null,
    }));
    // ④ 菜单栏 + 托盘 + 大脸 + 读数（与用量区同一套部件）
    const use = $(".h-use", st);
    this.use = {
      f,
      face: makeFace($(".h-face", st)),
      ui: {
        num: $(".u-num", use),
        bar: $(".u-bar i", use),
        chips: $$(".u-tasks .u-chip", use),
        tasks: $(".u-tasks", use),
        skip: $(".u-skip", use),
        fx: $(".u-fx", use),
        mbNum: $(".u-mb-num", use),
        mbItem: $(".u-tray-icon", use),
        clock: $(".u-mb-clock", use),
        tray: $(".u-tray", use),
        tinyWrap: $(".tiny-wrap", use),
        mini: $(".u-tray .mini i", use),
        pct: $(".u-tray .pct", use),
      },
      text: data.text,
      geo: { row: Z0, bar: Z0, num: Z0, read: Z0, face: Z0, tray: Z0 },
      state: { rem: 82, lv: "full" },
    };
    const u = this.use;
    gsap.to(u.face.bob, {
      yPercent: -2.5,
      duration: 1.7,
      repeat: -1,
      yoyo: true,
      ease: "sine.inOut",
    });
    setFace(u, "full");
    renderRem(u, 82);
    setTask(u, 0);
    // 读数取文字本身的范围（窄版读数块占满一行、文字居中）
    const numText = document.createRange();
    numText.selectNodeContents(u.ui.num);
    u.geo = {
      row: f.at(u.ui.tasks),
      bar: f.at(u.ui.bar.parentElement!),
      num: f.at(numText),
      read: f.at($(".u-read", use)),
      face: f.at(u.face.wrap),
      tray: f.at(u.ui.tray),
    };
    liveLoupe(f, $<SVGSVGElement>(".h-loupe", st), $(".tiny-cell", use), u.face, 8);
    // ⑤ 字标 + 猫
    this.cat = makeCat(f, $<HTMLCanvasElement>(".h-cat", st), $(".h-wm svg", st));
    this.catOn = false;
    this.cat.clear();
  }

  /// 猫每帧：跟着字标的实际位置摆、推进「生理」（暂停时不推进）、画
  private ticker(): void {
    let last = performance.now(),
      n = 0;
    const tick = () => {
      const now = performance.now(),
        dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!this.catOn) return;
      if (++n % 30 === 0) this.cat.colors();
      this.cat.place();
      if (!(this.f.tl && this.f.tl.paused()) && !this.userPaused) this.cat.step(dt);
      this.cat.render();
    };
    gsap.ticker.add(tick);
    this.f.offs.push(() => gsap.ticker.remove(tick));
  }

  /// 字幕：先升起来，整拍留着，下一拍开始时升出去
  private cap(tl: TL, k: string, at: number, out: number | null): void {
    const c = this.caps[k]!,
      ins = $$(".i", c);
    tl.set(c, { opacity: 1 }, at).fromTo(
      ins,
      { yPercent: 110 },
      { yPercent: 0, duration: 0.65, ease: "expo.out", immediateRender: false },
      at,
    );
    if (out != null)
      tl.fromTo(
        ins,
        { yPercent: 0 },
        { yPercent: -110, duration: 0.3, ease: "power2.in", immediateRender: false },
        out,
      ).set(c, { opacity: 0 }, out + 0.3);
  }

  private master(): TL {
    const f = this.f,
      tl = gsap.timeline(),
      st = f.el,
      W = f.W(),
      H = f.H(),
      N = f.narrow(),
      u = this.use;
    const LEN = Object.fromEntries(BEATS.map((b) => [b.key, b.len])) as Record<
      (typeof BEATS)[number]["key"],
      number
    >;
    const T = Object.fromEntries(BEATS.map((b, i) => [b.key, this.segStarts[i]!])) as typeof LEN;
    const field = $(".h-field", st),
      agents = $(".h-agents", st),
      plazaEl = $(".h-plaza", st),
      sk = $(".h-skill", st),
      use = $(".h-use", st);
    const faceEl = u.face.wrap,
      wmBox = $(".h-wm", st),
      line = $(".h-line", st),
      read = $(".h-use .u-read", st),
      // 放大镜：锥（机位层里的 svg）+ 圈（托盘小脸格子里）一起出、一起收
      loupe = [$(".h-loupe", st), $(".h-use .lens-ring", st)];
    const count = $(".h-count", st),
      num = $(".num", count);
    const wmEl = $(".h-wm svg", st),
      wmS = $(".wm-s", st);
    const card = $(".h-card", st),
      ptrack = $(".h-plaza .s-track", st),
      pcs = $$(".h-plaza .pc", st);
    const slots = $$(".h-skill .h-slot", st).map((el) => ({
      el,
      well: $(".well", el),
      tick: $(".tick", el),
    }));
    // 先量（from 类的补间会立刻生效）
    // 宽屏：球在第 1 拍先摆到舞台正中，第 2 拍再挪回右边给 agent 让位
    const fr0 = f.at(field),
      fieldShift = N ? 0 : W / 2 - fr0.x;
    gsap.set(field, { x: fieldShift });
    const cr = f.at(card);
    const chips = slots.map((s) => {
      const c = mk("div", "chip2");
      c.textContent = this.data.pick;
      s.well.prepend(c);
      gsap.set(c, { opacity: 0 });
      return c;
    });
    const chipR = chips.map((c) => f.at(c)),
      slotR = slots.map((s) => f.at(s.el));
    const p6 = pcs.find((p) => p.dataset.name === this.data.pick) ?? pcs[0]!;
    const pr6 = p6.offsetLeft + p6.offsetWidth / 2,
      plr = f.at(plazaEl);
    const trackEnd = plr.w / 2 - pr6;
    const fr = f.at(faceEl),
      tr = f.at(u.ui.tinyWrap.querySelector(".tiny")!),
      wr = f.at(wmEl);
    const S = {
      x: wr.x - wr.w / 2 + wr.w * S_BOX.cx,
      y: wr.y - wr.h / 2 + wr.h * S_BOX.cy,
      h: wr.h * S_BOX.h,
    };
    this.ticker();
    gsap.set([agents, plazaEl, sk, use, wmBox, line, ...loupe], { opacity: 0 });
    gsap.set(wmS, { opacity: 0, svgOrigin: "349 491", scale: 1 });
    gsap.set($$(".wm-rest .wl", st), { opacity: 0 });

    // ① 70 多家模型提供商：数字数上去，炸开成名字球
    let t0 = T.b1;
    this.cap(tl, "b1", t0, t0 + LEN.b1 - 0.05);
    const c = { v: 0 };
    const target = Number(num.dataset.count ?? 70);
    tl.fromTo(
      count,
      { opacity: 0, scale: 0.7 },
      { opacity: 1, scale: 1, duration: 0.35, ease: M.snap },
      t0 + 0.35,
    )
      .to(
        c,
        {
          v: target,
          duration: 0.7,
          ease: "power2.out",
          onUpdate: () => (num.textContent = String(Math.round(c.v))),
        },
        t0 + 0.37,
      )
      .to(count, { scale: 0.86, duration: 0.14, ease: "power2.out" }, t0 + 1.1)
      .to(
        count,
        { scale: 4, opacity: 0, filter: "blur(10px)", duration: 0.3, ease: "power3.in" },
        t0 + 1.24,
      )
      .fromTo(
        f.cam,
        { x: 0 },
        {
          keyframes: [
            { x: -6, y: 4 },
            { x: 5, y: -3 },
            { x: -3, y: 2 },
            { x: 0, y: 0 },
          ],
          duration: 0.28,
          ease: "none",
          immediateRender: false,
        },
        t0 + 1.34,
      );
    // 数字炸开的那一刻，名字球从数字的位置胀开、转起来
    const SPH = this.sph.S,
      ballEl = $(".h-ball", st);
    SPH.auto = 0;
    gsap.set(ballEl, { opacity: 0 });
    tl.set(ballEl, { opacity: 1 }, t0 + 1.28)
      .fromTo(
        SPH,
        { k: 0.04 },
        { k: 1, duration: 0.95, ease: "expo.out", immediateRender: true },
        t0 + 1.28,
      )
      .fromTo(
        SPH,
        { yaw: SPH.yaw - 2.6 },
        { yaw: SPH.yaw, duration: 1.6, ease: "power3.out", immediateRender: true },
        t0 + 1.28,
      );

    // ② 挑一家接到 agent 上
    t0 = T.b2;
    this.cap(tl, "b2", t0 + 0.4, t0 + LEN.b2);
    tl.to(field, { x: 0, duration: 0.7, ease: M.cam }, t0 + 0.05)
      .set(agents, { opacity: 1 }, t0)
      .from(
        this.tiles.map((x) => x.el),
        { x: N ? 0 : -50, y: N ? 70 : 0, opacity: 0, duration: 0.7, stagger: 0.08, ease: M.land },
        t0 + 0.3,
      );
    // 一家一家接上三个 agent：每次先把那一家转到正前方，再飞
    const fo = { vertical: N, lift: 0.12 };
    const [n1, n2, n3] = this.data.near;
    this.sph.present(tl, n1!, t0 + 0.25, 0.5);
    tl.add(
      fly(f, this.wires, this.sph.byName(n1!), this.tiles[0]!, { ...fo, dur: 0.55 }),
      t0 + 0.75,
    );
    this.sph.present(tl, n2!, t0 + 1.3, 0.48);
    tl.add(fly(f, this.wires, this.sph.byName(n2!), this.tiles[1]!, { ...fo, dur: 0.5 }), t0 + 1.8);
    this.sph.present(tl, n3!, t0 + 2.3, 0.48);
    tl.add(
      fly(f, this.wires, this.sph.byName(n3!), this.tiles[2]!, { ...fo, dur: 0.48 }),
      t0 + 2.8,
    );

    // ③ 热门 skill 和 MCP，一键加到多个 agent
    t0 = T.b3;
    this.cap(tl, "b3", t0 + 0.4, t0 + LEN.b3);
    tl.to([field, agents], { opacity: 0, duration: 0.35 }, t0)
      .set(plazaEl, { opacity: 1 }, t0 + 0.1)
      .fromTo(
        ptrack,
        { x: trackEnd + W * 0.9 },
        { x: trackEnd, duration: 0.9, ease: "power3.out", immediateRender: false },
        t0 + 0.1,
      )
      .set(sk, { opacity: 1 }, t0 + 0.2);
    slots.forEach((s, i) =>
      tl.fromTo(
        s.el,
        { y: 40, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.6, ease: M.land, immediateRender: false },
        t0 + 0.25 + i * 0.06,
      ),
    );
    gsap.set(
      slots.map((s) => s.el),
      { opacity: 0 },
    );
    const cw = card.offsetWidth,
      ch = card.offsetHeight;
    tl.call(() => p6.classList.add("pick"), undefined, t0 + 1.05)
      .to(p6, { y: -6, scale: 1.08, duration: 0.2, ease: "power2.out" }, t0 + 1.05)
      .call(
        () => {
          const r = f.at(p6);
          gsap.set(card, { x: r.x - cr.x, y: r.y - cr.y, scale: (r.h / ch) * 1.15, opacity: 1 });
          gsap.set(p6, { opacity: 0.25 });
        },
        undefined,
        t0 + 1.25,
      )
      .to(card, { x: 0, y: 0, scale: 1, duration: 0.55, ease: M.cam }, t0 + 1.26)
      .to(card, { y: -8, duration: 0.28, ease: "sine.inOut", yoyo: true, repeat: 1 }, t0 + 1.85)
      .to(card, { scaleY: 0.84, scaleX: 1.1, duration: 0.17, ease: "power2.in" }, t0 + 2.42);
    gsap.set(card, { opacity: 0 });
    const clones = slots.map(() => {
      const k = card.cloneNode(true) as HTMLElement;
      k.style.cssText = `position:absolute;inset:auto;left:0;top:0;width:${cw}px;height:${ch}px;transform:none;translate:none`;
      f.fx.append(k);
      gsap.set(k, { x: cr.x - cw / 2, y: cr.y - ch / 2, opacity: 0 });
      return k;
    });
    const pop = t0 + 2.6;
    tl.to(card, { scaleX: 0.72, scaleY: 0.72, duration: 0.45, ease: M.settle }, pop).set(
      clones,
      { opacity: 1 },
      pop,
    );
    const hubBottom = { x: cr.x, y: cr.y + (ch * 0.72) / 2 };
    clones.forEach((k, i) =>
      tl.to(
        k,
        {
          x: cr.x - cw / 2 + (i - 1.5) * W * 0.08,
          rotation: [-22, -8, 8, 22][i]!,
          duration: 0.22,
          ease: "back.out(2.4)",
        },
        pop,
      ),
    );
    clones.forEach((k, i) => {
      const s0 = pop + 0.3 + i * 0.12,
        hit = s0 + 0.3,
        sr = chipR[i]!,
        s = slots[i]!;
      addLink(tl, this.wires, linkD(f, hubBottom, sr, slotR[i]!), s0, 0.3, hit);
      tl.to(
        k,
        {
          x: sr.x - cw / 2,
          y: sr.y - ch / 2,
          rotation: 0,
          scale: Math.min(1, sr.w / cw) * 0.95,
          duration: 0.3,
          ease: M.launch,
        },
        s0,
      )
        .set(k, { opacity: 0 }, hit)
        .fromTo(
          chips[i]!,
          { opacity: 1, scaleX: 1.22, scaleY: 0.5 },
          { scaleX: 1, scaleY: 1, duration: 0.6, ease: M.settle, immediateRender: false },
          hit,
        )
        .fromTo(
          s.el,
          { scale: 0.94 },
          { scale: 1, duration: 0.55, ease: M.settle, immediateRender: false },
          hit,
        )
        .fromTo(
          $(".emblem", s.el),
          { opacity: 0.24, scale: 1.12 },
          { opacity: 0.06, scale: 1, duration: 0.7, immediateRender: false },
          hit,
        )
        .fromTo(
          s.tick,
          { opacity: 0, scale: 0.2, rotation: -30 },
          {
            opacity: 1,
            scale: 1,
            rotation: 0,
            duration: 0.45,
            ease: "back.out(3)",
            immediateRender: false,
          },
          hit + 0.12,
        );
      const ring = mk("div", "s-ring");
      f.fx.append(ring);
      tl.set(ring, { x: sr.x, y: sr.y }, hit).fromTo(
        ring,
        { scale: 0.4, opacity: 0.5 },
        { scale: 2.6, opacity: 0, duration: 0.5, ease: "expo.out", immediateRender: false },
        hit,
      );
    });
    tl.set(p6, { opacity: 1, y: 0, scale: 1 }, pop).call(
      () => p6.classList.remove("pick"),
      undefined,
      pop,
    );

    // ④ 额度还剩多少，菜单栏上一眼就能看到
    t0 = T.b4;
    // 字幕换成「5 小时后……」、时钟往前走、按下「快进」都在 SKIP 这一刻；R 起条与脸一起灌满
    const SKIP = t0 + 8.95,
      R = t0 + 9.4;
    this.cap(tl, "b4", t0 + 0.4, SKIP - 0.35);
    this.cap(tl, "b4b", SKIP, t0 + LEN.b4);
    const trayR = f.at(u.ui.tray);
    tl.to(
      [field, agents, plazaEl, sk, ...$$(".s-link", st)],
      { opacity: 0, duration: 0.18 },
      t0,
    ).set(use, { opacity: 1 }, t0 + 0.18);
    // 先推近在菜单栏与托盘上：它住在这里（上一拍收完那一刻切过来，菜单栏紧接着落下）。
    // 机位按托盘居中；菜单栏右端的时钟会出画时往右挪到它整个露出来（右边留 14px）
    const zoom4 = N ? 1.5 : 1.9;
    const clockR = f.at($(".h-use .u-mb-clock", st));
    const cam4 = Math.max(trayR.x, clockR.x + clockR.w / 2 + 14 / zoom4 - W / (2 * zoom4));
    f.camTo(tl, cam4, trayR.y - trayR.h * 0.55, zoom4, t0 + 0.18, 0);
    const menubar = $(".h-use .u-menubar", st);
    tl.fromTo(
      menubar,
      { y: -16, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.3, ease: M.land, immediateRender: false },
      t0 + 0.18,
    )
      .fromTo(
        u.ui.mbItem,
        { backgroundColor: "rgba(0,0,0,0)" },
        { backgroundColor: css("--track"), duration: 0.12, immediateRender: false },
        t0 + 0.55,
      )
      .fromTo(
        u.ui.tray,
        { scaleY: 0.2, opacity: 0, y: -8 },
        { scaleY: 1, opacity: 1, y: 0, duration: 0.45, ease: M.snap, immediateRender: false },
        t0 + 0.6,
      )
      .fromTo(
        u.ui.tinyWrap,
        { scale: 1 },
        {
          scale: 1.6,
          duration: 0.22,
          yoyo: true,
          repeat: 1,
          ease: "power2.inOut",
          immediateRender: false,
        },
        t0 + 1.05,
      );
    gsap.set([menubar, u.ui.tray, faceEl, read], { opacity: 0 });
    // 托盘里的小脸长成大脸（同一张脸），镜头同时拉远；放大镜的锥连着两头
    const ghost = mk("div");
    ghost.append(u.face.svg.cloneNode(true));
    ghost.style.width = `${fr.w}px`;
    ghost.style.height = `${fr.h}px`;
    f.fx.append(ghost);
    gsap.set(ghost, {
      x: tr.x - fr.w / 2,
      y: tr.y - fr.h / 2,
      scale: 16 / fr.w,
      opacity: 0,
      transformOrigin: "50% 50%",
    });
    f.camTo(tl, W / 2, H / 2, 1, t0 + 1.45, 1.0);
    tl.set(ghost, { opacity: 1 }, t0 + 1.45)
      .to(
        ghost,
        { x: fr.x - fr.w / 2, y: fr.y - fr.h / 2, scale: 1, duration: 1.0, ease: "power3.inOut" },
        t0 + 1.45,
      )
      .set(ghost, { opacity: 0 }, t0 + 2.45)
      .set(faceEl, { opacity: 1 }, t0 + 2.45)
      .fromTo(
        u.face.squash,
        { scaleY: 0.88, scaleX: 1.1 },
        { scaleY: 1, scaleX: 1, duration: 0.8, ease: M.settle, immediateRender: false },
        t0 + 2.45,
      )
      .fromTo(
        loupe,
        { opacity: 0 },
        { opacity: 1, duration: 0.5, immediateRender: false },
        t0 + 2.15,
      )
      .fromTo(
        read,
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.5, ease: M.land, immediateRender: false },
        t0 + 2.5,
      );
    // 写代码、改文档、做 PPT、分析表格：依次按下那一片，各自的碎片飞进额度条，跨档那一口脸跟着变；
    // 菜单栏的数字与托盘的小脸同步
    BURSTS.forEach((b, i) => tl.add(burst(u, b.from, b.to, i), t0 + b.at));
    // 停在叉叉眼上；按下「快进」，字幕换成「5 小时后，又是一条好汉。」，菜单栏的时间往前走 5 小时
    tl.to(u.ui.skip, { scale: 0.93, duration: 0.09, ease: "power2.out" }, SKIP).to(
      u.ui.skip,
      { scale: 1, duration: 0.5, ease: M.settle },
      SKIP + 0.09,
    );
    const clk = { m: 0 };
    tl.to(
      clk,
      {
        m: 300,
        duration: 1.0,
        ease: "power2.inOut",
        onUpdate: () => (u.ui.clock.textContent = clockText(14 * 60 + 20, clk.m)),
      },
      SKIP,
    ).fromTo(
      u.ui.mbItem,
      { backgroundColor: "rgba(0,0,0,0)" },
      {
        backgroundColor: css("--track"),
        duration: 0.2,
        yoyo: true,
        repeat: 1,
        immediateRender: false,
      },
      SKIP + 0.8,
    );
    // 慢慢灌满（条与脸一起涨），醒过来，墨镜落下砸上；「快进」收起，四片回来
    const q = { r: 0 };
    const text = this.data.text;
    tl.fromTo(
      u.ui.bar,
      { scaleX: 0 },
      { scaleX: 1, duration: 1.4, ease: "power2.inOut", immediateRender: false },
      R,
    )
      .to(
        q,
        {
          r: 100,
          duration: 1.4,
          ease: "power2.inOut",
          onUpdate: () => {
            const r = Math.round(q.r);
            u.ui.num.innerHTML = "";
            u.ui.num.append(mk("small"), `${r}%`);
            u.ui.num.firstChild!.textContent = text.leftShort;
            u.ui.mbNum.textContent = `${r}%`;
            u.ui.pct.textContent = fillTemplate(text.left, { percent: `${r}%` });
            gsap.set(u.ui.mini, { scaleX: q.r / 100 });
          },
        },
        R,
      )
      .call(() => setTask(u, 0), undefined, R)
      .to(u.ui.skip, { opacity: 0, scale: 0.9, duration: 0.2, ease: "power2.in" }, R)
      .set(u.ui.skip, { visibility: "hidden" }, R + 0.2)
      .fromTo(
        u.ui.tasks,
        { opacity: 0, y: 6 },
        { opacity: 1, y: 0, duration: 0.4, ease: M.land, immediateRender: false },
        R + 0.15,
      )
      .add(react(u, "out", "full"), R);

    // ⑤ 脸缩成 S，SOPHIA 展开，猫探头，落字
    t0 = T.b5;
    const catAt = t0 + 1.6;
    tl.to([use, read, ...loupe], { opacity: 0, duration: 0.3 }, t0)
      .set(faceEl, { opacity: 1 }, t0)
      .set(wmBox, { opacity: 1 }, t0)
      .to(
        faceEl,
        {
          x: S.x - fr.x,
          y: S.y - fr.y,
          scale: (S.h * 0.94) / fr.w,
          duration: 0.5,
          ease: "power3.inOut",
        },
        t0 + 0.05,
      )
      .set(faceEl, { opacity: 0 }, t0 + 0.55)
      .set(wmS, { opacity: 1 }, t0 + 0.55)
      .fromTo(
        wmS,
        { scale: 1.22, svgOrigin: "349 491" },
        { scale: 1, svgOrigin: "349 491", duration: 0.7, ease: M.settle, immediateRender: false },
        t0 + 0.55,
      )
      // S 落定后往左一缩（把字母放出去的反作用），再弹回原位
      .to(wmS, { x: -26, duration: 0.12, ease: "power2.out" }, t0 + 0.68)
      .to(wmS, { x: 0, duration: 0.7, ease: M.settle }, t0 + 0.8);
    // O、P、H、I、A 从 S 后面被推出来：起点是挤在一起的一列（最前面的 A 藏在 S 后面），
    // 越靠左的越晚出发、走得越短，字母之间只会拉开、不会互相穿过；冲过头一点再回来，落地时压扁一下
    $$(".wm-rest .wl", st).forEach((g, i) => {
      const fromX = letterStartX(LX, i);
      const at = t0 + 0.72 + (4 - i) * 0.055;
      // 没出发的字母先停在起点（藏在 S 后面），不然会在终点提前露出来
      tl.set(g, { opacity: 1, x: fromX }, t0 + 0.72)
        .fromTo(
          g,
          { x: fromX },
          { x: 0, duration: 0.62, ease: "back.out(1.35)", immediateRender: false },
          at,
        )
        .fromTo(
          g,
          { scaleX: 1.07, scaleY: 0.9, transformOrigin: "50% 100%" },
          {
            scaleX: 1,
            scaleY: 1,
            transformOrigin: "50% 100%",
            duration: 0.55,
            ease: M.settle,
            immediateRender: false,
          },
          at + 0.34,
        );
    });
    // 整个字落定：一下轻轻的点头，然后猫才探头
    tl.fromTo(
      wmEl,
      { y: 0 },
      {
        keyframes: [
          { y: 5, duration: 0.09, ease: "power2.out" },
          { y: 0, duration: 0.45, ease: M.settle },
        ],
        immediateRender: false,
      },
      t0 + 1.42,
    )
      .call(() => (this.catOn = true), undefined, catAt)
      .add(this.cat.timeline(), catAt)
      .fromTo(
        line,
        { opacity: 0, y: 12 },
        { opacity: 1, y: 0, duration: 0.6, ease: M.land },
        catAt + 2.6,
      )
      // 停一下，然后整幅淡出，循环从「70」重新开始
      .to(
        [wmBox, line, $(".h-cat", st)],
        { opacity: 0, duration: 0.45, ease: "power2.in" },
        catAt + 4.25,
      );
    tl.eventCallback("onUpdate", () => {
      segmentFills(tl.time(), this.segStarts, tl.duration()).forEach((v, i) =>
        gsap.set(this.bars[i]!, { scaleX: v }),
      );
      this.mark(activeBeat(tl.time(), this.segStarts));
    });
    return tl;
  }
}
