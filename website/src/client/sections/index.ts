// 三个功能区的客户端入口：接上三块演示，每块第一次进视口时入场一次。
// 入场：文字从自己那一侧滑进来——小标 → 标题（两行是一块，同起同止，在遮罩里升上来）→ 一句话，各隔 90ms；
// 舞台晚一拍从另一侧进来。叠成一栏时（≤980）一律往上升。减少动态：不滑，直接出现（html 上不会有 feat-pre）。
import { demoLayout, onResize } from "../../demos/layout.ts";
import { $, $$, gsap, isRM, type Demo } from "./fx.ts";
import { mountModels } from "./models.ts";
import { mountSkills } from "./skills.ts";
import { mountUsage } from "./usage.ts";

const root = document.documentElement;
const MOUNT: Record<string, (stage: HTMLElement) => Demo> = {
  models: mountModels,
  skills: mountSkills,
  usage: mountUsage,
};

const ENTER = { dur: 0.7, ease: "expo.out", step: 0.09, dx: 56, dy: 32, stageAt: 0.27 };
const stackedOf = (sec: HTMLElement) =>
  getComputedStyle($(".feat__grid", sec)).gridTemplateColumns.trim().split(/\s+/).length === 1;

function enterFrom(sec: HTMLElement) {
  const stacked = stackedOf(sec);
  const dir = sec.classList.contains("feat--flip") ? 1 : -1;
  const off = (d: number) => (stacked ? { x: 0, y: ENTER.dy } : { x: dir * d, y: 0 });
  return {
    text: off(ENTER.dx),
    sub: off(ENTER.dx * 0.7),
    stage: stacked ? { x: 0, y: 44 } : { x: -dir * 48, y: 0 },
  };
}
function hideSection(sec: HTMLElement) {
  const o = enterFrom(sec);
  gsap.set($(".kicker", sec), { ...o.text, opacity: 0 });
  gsap.set($(".h2", sec), { x: o.text.x, y: 0, opacity: 0 });
  gsap.set($(".h2__in", sec), { yPercent: 100 });
  gsap.set($(".sub", sec), { ...o.sub, opacity: 0 });
  gsap.set($(".demo-stage", sec), { ...o.stage, opacity: 0 });
}
function enterSection(sec: HTMLElement) {
  sec.dataset.entered = "1";
  const parts = [
    $(".kicker", sec),
    $(".h2", sec),
    $(".h2__in", sec),
    $(".sub", sec),
    $(".demo-stage", sec),
  ];
  if (isRM()) {
    gsap.set(parts, { clearProps: "all" });
    return;
  }
  const { dur, ease, step } = ENTER;
  const to = { x: 0, y: 0, opacity: 1, duration: dur, ease };
  gsap
    .timeline()
    .to(parts[0], to, 0)
    .to(parts[1], to, step)
    .to(parts[2], { yPercent: 0, duration: dur, ease }, step)
    .to(parts[3], to, step * 2)
    .to(parts[4], { ...to, duration: 0.85, clearProps: "transform" }, ENTER.stageAt);
}

const sections = $$(".feat[data-feat]");
const demos: Demo[] = [];
for (const sec of sections) {
  const stage = sec.querySelector<HTMLElement>(".demo-stage[data-demo]");
  const mount = stage && MOUNT[stage.dataset.demo!];
  if (mount) demos.push(mount(stage));
}
// 窗口宽度变了：跨过版式断点（页面 980 / 舞台 520，demos/layout.ts）的那块按新版式、从当前状态重画（不复位），
// 同一档里只重新摆位置；访客点出来的状态都留着
const site = document.querySelector<HTMLElement>(".site") ?? root;
const layoutOf = (d: Demo) => demoLayout(site.clientWidth, d.stage.parentElement!.clientWidth);
const layouts = new Map(demos.map((d) => [d, layoutOf(d)]));
let resizeTimer: ReturnType<typeof setTimeout> | undefined;
let lastW = innerWidth;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (innerWidth === lastW) return;
    lastW = innerWidth;
    for (const d of demos) {
      const next = layoutOf(d);
      if (onResize(layouts.get(d)!, next) === "rebuild") d.build();
      else d.relayout();
      layouts.set(d, next);
    }
  }, 250);
});

const io = new IntersectionObserver(
  (es) =>
    es.forEach((e) => {
      const sec = e.target as HTMLElement;
      if (e.isIntersecting && !sec.dataset.entered) {
        io.unobserve(sec);
        enterSection(sec);
      }
    }),
  { threshold: 0.3 },
);
/* 等字体就绪再接手：隐藏态由 html.feat-pre 撑着，换字体不会在画面上跳一下 */
const boot = () => {
  if (root.classList.contains("feat-pre")) {
    sections.forEach(hideSection);
    root.classList.remove("feat-pre");
  }
  sections.forEach((s) => io.observe(s));
};
(document.fonts ? document.fonts.ready : Promise.resolve()).then(boot);
