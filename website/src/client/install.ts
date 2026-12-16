// 下载区的客户端（原型 docs/specs/2026-10-09-website-features/install.src.html 原样移植）：
// 首屏那副猫骨架（catRig）扒在文件夹沿上——「生理」（呼吸、眨眼、瞳孔微动）由骨架每帧算，这里每帧只定看哪儿、
// 悬停时探身、冒头，再重画箱外的尾巴（demos/installArt.ts 的 tailD）；入场一次；按键手感；复制键换字。
// 有 JS 且不减少动态时 html 上有 inst-live（Install.astro 的内联脚本加）；减少动态时只换字、不动。
import { gsap } from "gsap";
import { CatRig } from "./catRig.ts";
import { $, $$, M } from "./motion.ts";
import { CAT_FINAL, DEPTH, HEAD_DX } from "../demos/catStill.ts";
import { ART, TAIL_STILL, tailD } from "../demos/installArt.ts";
import { copyCommand } from "../lib/copyCommand.ts";

const root = document.documentElement;
const reduceQuery = matchMedia("(prefers-reduced-motion: reduce)");
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const isRM = () => reduceQuery.matches;
const live = () => root.classList.contains("inst-live") && !isRM();
const tok = (n: string) => getComputedStyle(root).getPropertyValue(n).trim();

const sec = $("#install");
const art = $(".art", sec);
const canvas = $<HTMLCanvasElement>(".art-cat", sec);
const pawEls = $$<SVGEllipseElement>(".paw", sec);
const tailEls = $$<SVGPathElement>(".tail path", sec);

// 猫：同一副骨架，扒在文件夹沿上。ART：插图坐标（250 × 110），mid 头心 x、edge 文件夹沿 y、s 猫身高
// CatRig 是原样移植的 JS（catRig.ts 里关了类型检查），按 any 用
const rig: any = new (CatRig as any)(canvas);
const st = rig.st;
// 骨架自己的尾巴不画，箱外那条由 tailD() 画
rig.noTail = true;
/// depth：猫脚底在沿下几个身高（同首屏 DEPTH：藏着 1.25 → 探头 0.6）；lift：悬停时往上探的那一点（每帧缓动）
const pos = { depth: DEPTH.peek as number, lift: 0 };
/// 两只爪：dy 入场时从上面拍到沿上（插图单位）、o 透明度
const paws = [
  { dy: 0, o: 1 },
  { dy: 0, o: 1 },
];
/// 爪子压扁的程度（0 原样 … 1 压到最扁）
const pawSq = { v: 0 };
const look = {
  hover: null as HTMLElement | null,
  hoverK: 0,
  side: 0,
  px: 0,
  py: 0,
  pt: -1e9,
};

function catColors() {
  rig.setColors({
    ink: tok("--cat-body"),
    paper: tok("--cat-eye"),
    mute: tok("--ink-mute"),
    rim: tok("--cat-rim"),
  });
}
function catPose() {
  Object.assign(st, CAT_FINAL);
  rig.lastX = null;
  rig._px = null;
  rig._vx = 0;
  rig.phase = 0;
  rig.tailA = st.tail;
  rig.tailV = 0;
}
function geom() {
  const r = art.getBoundingClientRect();
  return { r, u: r.width / ART.w };
}
/// 头心在屏幕上的位置（CSS 像素）：坐姿头心在脚底上方 0.79 个身高
function headAt() {
  const { r, u } = geom();
  return {
    x: r.left + ART.mid * u,
    y: r.top + (ART.edge + (pos.depth - pos.lift - 0.79 - st.hop) * ART.s) * u,
    u,
  };
}
function catPlace() {
  const d = rig.dpr || 1;
  if (
    !rig.dpr ||
    Math.round(canvas.clientWidth * d) !== canvas.width ||
    Math.round(canvas.clientHeight * d) !== canvas.height
  )
    rig.resize();
  const c = canvas.getBoundingClientRect(),
    { r, u } = geom();
  const s = ART.s * u * rig.dpr;
  const ledge = r.top - c.top + ART.edge * u,
    mid = r.left - c.left + ART.mid * u;
  st.s = s;
  st.gy = ledge * rig.dpr + (pos.depth - pos.lift) * s;
  st.x = mid * rig.dpr + HEAD_DX * s;
  canvas.style.clipPath = `inset(0px 0px ${Math.max(0, c.height - ledge).toFixed(1)}px 0px)`;
  // 爪子一直扒在沿上（冒头、探身都不离开），只在蓄力与落回时以爪底为轴压扁一点
  pawEls.forEach((el, i) => {
    const q = pawSq.v,
      cx = +el.getAttribute("cx")!,
      by = +el.getAttribute("cy")! + +el.getAttribute("ry")!;
    el.setAttribute(
      "transform",
      `translate(0 ${paws[i].dy.toFixed(2)}) translate(${cx} ${by}) scale(${(1 + 0.12 * q).toFixed(3)} ${(1 - 0.22 * q).toFixed(3)}) translate(${-cx} ${-by})`,
    );
    el.style.opacity = String(paws[i].o);
  });
}
const ease = (cur: number, to: number, rate: number, dt: number) =>
  cur + (to - cur) * Math.min(1, rate * dt);
/// 每帧：看哪儿（悬停 / 聚焦的下载键 > 最近 2.5 秒里动过的指针 > 正视镜头）、悬停时朝那颗键探身歪头
function catLook(dt: number) {
  const h = headAt(),
    now = performance.now();
  let tx: number | null = null,
    ty = 0;
  if (look.hover) {
    const b = look.hover.getBoundingClientRect();
    tx = b.left + b.width / 2;
    ty = b.top + b.height / 2;
  } else if (now - look.pt < 2500) {
    tx = look.px;
    ty = look.py;
  }
  if (tx != null) {
    const dx = tx - h.x,
      dy = ty - h.y,
      dd = Math.hypot(dx, dy) || 1;
    // 瞳孔方向在骨架自己的坐标里（朝左 fx = -1 时横向是镜像的）；离得很近时偏离量小一点
    st.lookX = ease(st.lookX, (st.fx * dx) / dd, 14, dt);
    st.lookY = ease(st.lookY, dy / dd, 14, dt);
    st.lookK = ease(st.lookK, Math.min(1, dd / (36 * h.u)), 10, dt);
  } else st.lookK = ease(st.lookK, 0, 4, dt);
  // 悬停：hoverK 0 → 1，side 左键 -1 / 右键 +1
  look.hoverK = ease(look.hoverK, look.hover ? 1 : 0, look.hover ? 9 : 6, dt);
  const k = look.hoverK;
  st.tilt = CAT_FINAL.tilt + look.side * 0.55 * k;
  st.headDip = 0.55 * k;
  st.lean = -look.side * 0.22 * k;
  pos.lift = 0.07 * k;
}

/// 尾巴的摆：弹簧跟着一条慢正弦（懒懒地晃），冒头时给一下冲量甩一下
const tailS = { a: TAIL_STILL.a as number, v: 0, curl: 0 };
function tailStep(dt: number) {
  const c = rig.clock;
  const target = 0.07 * Math.sin(c * 0.9);
  tailS.v += ((target - tailS.a) * 30 - tailS.v * 4) * dt;
  tailS.a += tailS.v * dt;
  const d = tailD(
    tailS.a,
    st.hop * ART.s * 0.6,
    TAIL_STILL.curl + 0.25 * Math.sin(c * 0.7) + tailS.curl,
  );
  tailEls.forEach((el) => el.setAttribute("d", d));
}
function tailRest() {
  tailS.a = TAIL_STILL.a;
  tailS.v = 0;
  tailS.curl = 0;
  const d = tailD(TAIL_STILL.a, TAIL_STILL.lift, TAIL_STILL.curl);
  tailEls.forEach((el) => el.setAttribute("d", d));
}

let ticking = false,
  lastT = 0;
function frame(t: number) {
  const dt = Math.min(0.05, lastT ? (t - lastT) / 1000 : 0.016);
  lastT = t;
  rig.step(dt);
  catLook(dt);
  catPlace();
  tailStep(dt);
  rig.render();
}
const tick = () => frame(performance.now());
function startCat() {
  if (ticking || !live()) return;
  ticking = true;
  lastT = 0;
  gsap.ticker.add(tick);
}
function stopCat() {
  ticking = false;
  gsap.ticker.remove(tick);
}

// 冒一下：点下载键或复制时。爪子扒着沿不动，头和身子蓄力往下一沉（爪子压扁）→ 往上冒一小截（耳朵竖、眼睛一亮、尾巴卷一下）
// → 落回去一压再弹好。冒的高度小（0.07 个身高），不露出臀部
let hopTl: gsap.core.Timeline | null = null;
function hop() {
  if (!live()) return;
  if (hopTl) hopTl.progress(1).kill();
  const b = DEPTH.peek;
  hopTl = gsap
    .timeline()
    .to(pos, { depth: b + 0.045, duration: 0.09, ease: "power2.in" }, 0)
    .to(pawSq, { v: 1, duration: 0.09, ease: "power2.in" }, 0)
    .to(st, { earBack: 0.35, duration: 0.09, ease: "power2.in" }, 0)
    .to(st, { hop: 0.07, duration: 0.17, ease: "power2.out" }, 0.09)
    .to(pos, { depth: b, duration: 0.17, ease: "power2.out" }, 0.09)
    .to(pawSq, { v: 0, duration: 0.3, ease: "back.out(3)" }, 0.09)
    .to(
      st,
      { earBack: 0, earL: -0.14, earR: -0.14, eyeWide: 0.6, duration: 0.16, ease: "power2.out" },
      0.09,
    )
    .call(
      () => {
        tailS.v -= 3.2;
      },
      undefined,
      0.09,
    )
    .to(tailS, { curl: 1.1, duration: 0.24, ease: "sine.inOut", yoyo: true, repeat: 1 }, 0.09)
    .to(st, { hop: 0, duration: 0.18, ease: "power2.in" }, 0.26)
    .to(pos, { depth: b + 0.03, duration: 0.07, ease: "power1.out" }, 0.44)
    .to(pawSq, { v: 0.55, duration: 0.07, ease: "power1.out" }, 0.44)
    .to(pos, { depth: b, duration: 0.42, ease: M.snap }, 0.51)
    .to(pawSq, { v: 0, duration: 0.42, ease: M.snap }, 0.51)
    .to(st, { earL: 0, earR: 0, eyeWide: 0, duration: 0.4, ease: "power2.out" }, 0.44);
}

/* 闲着：每 5–9 秒一个小动作（一只耳朵抽一下 / 尾巴卷一下），眨眼与呼吸由骨架自己来 */
let idleTimer: ReturnType<typeof setTimeout> | undefined;
function idleLoop() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(
    () => {
      if (ticking && live() && !hopTl?.isActive()) {
        const r = Math.random();
        if (r < 0.4)
          gsap
            .timeline()
            .to(st, { earR: -0.4, duration: 0.07, ease: "power2.out" })
            .to(st, { earR: 0, duration: 0.3, ease: "back.out(3)" });
        else if (r < 0.75)
          gsap
            .timeline()
            .to(st, { earL: 0.32, duration: 0.07, ease: "power2.out" })
            .to(st, { earL: 0, duration: 0.3, ease: "back.out(3)" });
        else
          gsap.to(tailS, { curl: 0.8, duration: 0.35, ease: "sine.inOut", yoyo: true, repeat: 1 });
      }
      idleLoop();
    },
    5000 + Math.random() * 4000,
  );
}

// 入场：区块第一次进视口 30% 时一次。同三个功能区叠成一栏的样子：往上升 32px、0.7s expo.out、各隔 90ms；
// 标题两行是一块，在遮罩里一起升上来。插图先到，猫随后从沿下探头、两只爪拍到沿上、眨一下
const parts = () => ({
  h2: $(".h2", sec),
  h2in: $(".h2__in", sec),
  keys: $$(".dl > *", sec),
  meta: $(".meta", sec),
});
const ENTER = { dur: 0.7, ease: "expo.out", step: 0.09, dy: 32 };
function hideSection() {
  const p = parts();
  gsap.set(art, { y: ENTER.dy, opacity: 0 });
  gsap.set(p.h2, { opacity: 0 });
  gsap.set(p.h2in, { yPercent: 100 });
  gsap.set(p.keys, { y: ENTER.dy * 0.75, opacity: 0 });
  gsap.set(p.meta, { y: ENTER.dy * 0.5, opacity: 0 });
  pos.depth = DEPTH.hidden;
  paws.forEach((w) => {
    w.dy = -9;
    w.o = 0;
  });
}
function showAll() {
  const p = parts();
  gsap.set([art, p.h2, p.h2in, ...p.keys, p.meta], { clearProps: "transform,opacity" });
  pos.depth = DEPTH.peek;
  paws.forEach((w) => {
    w.dy = 0;
    w.o = 1;
  });
}
let enterTl: gsap.core.Timeline | null = null;
function enterSection() {
  sec.dataset.entered = "1";
  if (!live()) {
    showAll();
    return;
  }
  const p = parts(),
    { dur, ease: e, step } = ENTER,
    to = { y: 0, opacity: 1, duration: dur, ease: e };
  catPose();
  enterTl = gsap
    .timeline()
    .to(art, to, 0)
    .to(p.h2, { opacity: 1, duration: dur, ease: e }, step)
    .to(p.h2in, { yPercent: 0, duration: dur, ease: e }, step)
    .to(p.keys[0], to, step * 2)
    .to(p.keys[1], to, step * 2 + 0.06)
    .to(p.keys[2], to, step * 3)
    .to(p.meta, to, step * 4)
    // 猫：露耳朵（耳朵抽一下）→ 探出来 → 两只爪拍到沿上 → 眨一下
    .to(pos, { depth: DEPTH.ears, duration: 0.28, ease: "power2.out" }, 0.3)
    .to(st, { earR: -0.4, duration: 0.07, ease: "power2.out" }, 0.56)
    .to(st, { earR: 0, duration: 0.3, ease: "back.out(3)" }, 0.63)
    .to(pos, { depth: DEPTH.peek, duration: 0.34, ease: M.snap }, 0.72)
    // 爪子不淡入（墨色半透明叠在脸上是一块灰影）：出现即实心，从沿上方拍下来
    .set(paws[0], { o: 1 }, 0.9)
    .to(paws[0], { dy: 0, duration: 0.24, ease: "back.out(2.6)" }, 0.9)
    .set(paws[1], { o: 1 }, 0.98)
    .to(paws[1], { dy: 0, duration: 0.24, ease: "back.out(2.6)" }, 0.98)
    .to(st, { blink: 0.06, duration: 0.09, ease: "power2.in" }, 1.25)
    .to(st, { blink: 1, duration: 0.16, ease: "power2.out" }, 1.34);
}

// 按键手感：靠近抬 1.5px；按下往下一沉、缩一点（蓄力）；松开弹簧回来。点下去猫冒一下；悬停 / 键盘聚焦时猫看着这颗键
const press = (el: Element) =>
  gsap.to(el, { scale: 0.965, y: 0.5, duration: 0.1, ease: "power2.out", overwrite: "auto" });
const release = (el: Element, hover: boolean) =>
  gsap.to(el, {
    scale: 1,
    y: hover ? -1.5 : 0,
    duration: 0.55,
    ease: "back.out(3)",
    overwrite: "auto",
  });
for (const b of $$<HTMLAnchorElement>("[data-dl]", sec)) {
  const side = b.dataset.dl === "arm64" ? -1 : 1;
  let over = false;
  const aim = (on: boolean) => {
    look.hover = on ? b : look.hover === b ? null : look.hover;
    if (on) look.side = side;
  };
  b.addEventListener("pointerenter", (e) => {
    if (!live()) return;
    over = e.pointerType === "mouse";
    aim(true);
    if (over) gsap.to(b, { y: -1.5, duration: 0.25, ease: "power2.out", overwrite: "auto" });
  });
  b.addEventListener("pointerleave", () => {
    if (!live()) return;
    over = false;
    aim(false);
    b.classList.remove("down");
    release(b, false);
  });
  b.addEventListener("pointerdown", () => {
    if (!live()) return;
    b.classList.add("down");
    press(b);
  });
  b.addEventListener("pointerup", (e) => {
    if (!live()) return;
    b.classList.remove("down");
    release(b, over);
    if (e.pointerType !== "mouse") aim(false);
  });
  b.addEventListener("focus", () => {
    if (b.matches(":focus-visible")) aim(true);
  });
  b.addEventListener("blur", () => aim(false));
  b.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !live()) return;
    b.classList.add("down");
    press(b);
    setTimeout(() => {
      b.classList.remove("down");
      release(b, false);
    }, 110);
  });
  // 真的下载（直链），猫冒一下
  b.addEventListener("click", hop);
}

/* 复制：能写剪贴板就写、键上换成「✓ 已复制」；写不进就选中命令、换成「按 ⌘C 复制」（AC8，不谎报）。2.4 秒后换回 */
const CHECK =
  '<svg class="ck" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6.4 4.9 9 9.8 3.2" pathLength="1"/></svg>';
function setLabel(btn: HTMLElement, text: string, kind: "copied" | "manual" | "copy") {
  const old = $$(".lbl", btn);
  const w0 = btn.offsetWidth;
  const nx = document.createElement("span");
  nx.className = "lbl";
  if (kind === "copied") nx.innerHTML = CHECK;
  nx.append(text);
  btn.append(nx);
  if (isRM()) {
    old.forEach((o) => o.remove());
    return;
  }
  // 旧字退出排版（绝对定位叠在原处），键宽从旧字的宽弹到新字的宽，不一下跳过去
  old.forEach((o) => o.classList.add("out"));
  gsap.fromTo(
    btn,
    { width: w0 },
    { width: btn.offsetWidth, duration: 0.32, ease: M.spring, clearProps: "width" },
  );
  old.forEach((o) => {
    o.setAttribute("aria-hidden", "true");
    gsap.to(o, {
      yPercent: -110,
      opacity: 0,
      duration: 0.18,
      ease: "power2.in",
      overwrite: true,
      onComplete: () => o.remove(),
    });
  });
  gsap.fromTo(
    nx,
    { yPercent: 110, opacity: 0 },
    { yPercent: 0, opacity: 1, duration: 0.42, delay: 0.05, ease: "back.out(2.4)" },
  );
  const ck = nx.querySelector(".ck path");
  if (ck)
    gsap.fromTo(
      ck,
      { strokeDasharray: 1, strokeDashoffset: 1 },
      { strokeDashoffset: 0, duration: 0.26, delay: 0.16, ease: "power2.out" },
    );
  if (kind === "manual")
    gsap.fromTo(
      $("#brew-cmd"),
      { x: -3 },
      { x: 0, duration: 0.5, ease: "elastic.out(1, 0.3)", clearProps: "x" },
    );
}
for (const btn of $$<HTMLButtonElement>("[data-copy-target]", sec)) {
  const code = document.getElementById(btn.dataset.copyTarget!);
  if (!code) continue;
  let timer: ReturnType<typeof setTimeout> | undefined;
  btn.addEventListener("pointerdown", () => {
    if (!isRM())
      gsap.to(btn, { scale: 0.94, duration: 0.08, ease: "power2.out", overwrite: "auto" });
  });
  const up = () => {
    if (!isRM())
      gsap.to(btn, {
        scale: 1,
        duration: 0.45,
        ease: M.snap,
        overwrite: "auto",
        clearProps: "scale",
      });
  };
  btn.addEventListener("pointerup", up);
  btn.addEventListener("pointerleave", up);
  btn.addEventListener("click", async () => {
    const result = await copyCommand(code.textContent ?? "", {
      writeText: navigator.clipboard?.writeText?.bind(navigator.clipboard),
      select: () => {
        const range = document.createRange();
        range.selectNodeContents(code);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      },
    });
    setLabel(
      btn,
      result === "copied" ? btn.dataset.labelCopied! : btn.dataset.labelManual!,
      result,
    );
    hop();
    clearTimeout(timer);
    timer = setTimeout(() => setLabel(btn, btn.dataset.labelCopy!, "copy"), 2400);
  });
}

/* 指针：眼睛跟着（帧只在下载区附近才跑） */
addEventListener(
  "pointermove",
  (e) => {
    look.px = e.clientX;
    look.py = e.clientY;
    look.pt = performance.now();
  },
  { passive: true },
);

// 接线：进视口附近才跑帧；首帧前的隐藏态由 html.inst-pre 撑着，字体就绪后接手。
// 深浅跟系统换时重取颜色；系统改成减少动态时退回静止帧，改回来活猫再接手
const near = new IntersectionObserver(
  (es) => es.forEach((e) => (e.isIntersecting ? startCat() : stopCat())),
  { rootMargin: "240px 0px" },
);
const io = new IntersectionObserver(
  (es) =>
    es.forEach((e) => {
      if (e.isIntersecting && !sec.dataset.entered) {
        io.unobserve(sec);
        enterSection();
      }
    }),
  { threshold: 0.3 },
);
darkQuery.addEventListener("change", catColors);
reduceQuery.addEventListener("change", () => {
  if (isRM()) {
    stopCat();
    enterTl?.progress(1);
    hopTl?.progress(1);
    root.classList.remove("inst-live", "inst-pre");
    showAll();
    tailRest();
    gsap.set($$("[data-dl]", sec), { clearProps: "transform" });
  } else {
    root.classList.add("inst-live");
    catPose();
    showAll();
    near.unobserve(sec);
    near.observe(sec);
    idleLoop();
  }
});
function boot() {
  root.dataset.instBooted = "1";
  catColors();
  catPose();
  // 4 秒兜底已经退回静止帧，或减少动态：不接手，静止帧就是终态
  if (!live()) {
    root.classList.remove("inst-pre");
    sec.dataset.entered = "1";
    return;
  }
  if (root.classList.contains("inst-pre")) {
    hideSection();
    root.classList.remove("inst-pre");
  }
  near.observe(sec);
  io.observe(sec);
  idleLoop();
}
(document.fonts ? document.fonts.ready : Promise.resolve()).then(boot);
