/// 首屏短片的接线（HeroFilm.astro）：播放 / 暂停键、五段进度条（点一段跳到那一拍）、点舞台暂停、
/// 进入视口自动开播（字体到位之后）、出视口自动暂停、舞台宽度变了重排重播。
/// 「减少动态」时什么都不做：静态 HTML 就是静止帧（字标 + 探头的猫 + 落字），控件不出现。
import { HeroFilm, type FilmData } from "./film.ts";

function init(root: HTMLElement): void {
  if (!root.hasAttribute("data-live")) return;
  const data = JSON.parse(root.querySelector(".hf-data")!.textContent!) as FilmData;
  const film = new HeroFilm(root, data);
  const play = root.querySelector<HTMLButtonElement>(".play")!;
  const stage = root.querySelector<HTMLElement>(".stage")!;

  film.onState = () => {
    const on = film.playing;
    play.dataset.playing = String(on);
    play.setAttribute("aria-label", on ? play.dataset.labelPause! : play.dataset.labelPlay!);
  };
  play.addEventListener("click", () => film.toggle());
  stage.addEventListener("click", () => film.toggle());
  root
    .querySelectorAll<HTMLButtonElement>(".reel button")
    .forEach((b, i) => b.addEventListener("click", () => film.seek(i)));

  // 出视口暂停、回来接着放
  new IntersectionObserver((es) => es.forEach((e) => film.visible(e.isIntersecting)), {
    threshold: 0.3,
  }).observe(stage);
  // 第一次进视口（字体到位之后量，不然位置会过期）才开播
  const first = new IntersectionObserver(
    (es, obs) => {
      if (!es.some((e) => e.isIntersecting) || film.started) return;
      obs.disconnect();
      film.start();
    },
    { threshold: 0.5 },
  );
  void (document.fonts ? document.fonts.ready : Promise.resolve()).then(() => first.observe(stage));

  // 舞台尺寸变了（改窗口、字体晚到、旁边的栏换行、滚动条出现，不一定有 resize 事件）：重排重播，不让开头量的位置过期
  let timer = 0;
  let lastW: number | null = null;
  new ResizeObserver((es) => {
    const w = Math.round(es[0]!.contentRect.width);
    const prev = lastW;
    lastW = w;
    if (prev == null || Math.abs(prev - w) < 2) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => film.started && film.start(), 250);
  }).observe(stage);
}

const root = document.querySelector<HTMLElement>("[data-hero-film]");
if (root) init(root);
