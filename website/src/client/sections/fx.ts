// 三块演示共用的手感（原型 sections-real.src.html 的 M 与小工具原样移植）：按下有回应、落地有弹、飞进去是一道弧
// （应用的「加入」）、提示条、提示框。减少动态时一律直接到位。演示自己的状态在 demos/*Demo.ts，这里只管动。
import { gsap } from "gsap";
import { $, $$, M, mk } from "../motion.ts";

export { gsap };
export { $, $$, M, mk } from "../motion.ts";

const reduceQuery = matchMedia("(prefers-reduced-motion: reduce)");
export const isRM = () => reduceQuery.matches;

export const press = (el: Element | null) => {
  if (isRM() || !el) return;
  gsap.fromTo(
    el,
    { scale: 0.93 },
    { scale: 1, duration: 0.45, ease: M.snap, overwrite: "auto", clearProps: "scale" },
  );
};
export const pop = (el: Element | null, from = 0.6, delay = 0) => {
  if (isRM() || !el) return;
  gsap.fromTo(
    el,
    { scale: from, opacity: 0 },
    { scale: 1, opacity: 1, duration: 0.5, delay, ease: M.snap, clearProps: "scale,opacity" },
  );
};
export const nudge = (el: Element | null) => {
  if (isRM() || !el) return;
  gsap.fromTo(el, { x: -4 }, { x: 0, duration: 0.5, ease: "elastic.out(1, 0.3)", clearProps: "x" });
};

/// 「加入」（DESIGN-components，ui/join.ts）：一枚小片从起点冒出，先被抛开一小段再被吸向目标，边飞边缩、微微倾斜，
/// 落地那一刻目标才变
export function fly(
  stage: HTMLElement,
  from: Element,
  to: Element,
  html: string,
  { delay = 0, dur = 0.62, onLand }: { delay?: number; dur?: number; onLand?: () => void } = {},
) {
  if (isRM()) {
    onLand?.();
    return;
  }
  const s = stage.getBoundingClientRect();
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const el = mk("span", "flychip", html);
  stage.append(el);
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const p0 = { x: a.left + a.width / 2 - s.left, y: a.top + a.height / 2 - s.top };
  const p2 = { x: b.left + Math.min(b.width, 140) / 2 - s.left, y: b.top + b.height / 2 - s.top };
  const c = { x: p0.x + (p2.x - p0.x) * 0.15 - 70, y: Math.max(p0.y, p2.y) + 40 };
  const o = { t: 0 };
  gsap.set(el, { opacity: 0 });
  gsap.to(o, {
    t: 1,
    duration: dur,
    delay,
    ease: "none",
    onUpdate() {
      const t = o.t;
      const u = t * t;
      const x = (1 - u) * (1 - u) * p0.x + 2 * (1 - u) * u * c.x + u * u * p2.x;
      const y = (1 - u) * (1 - u) * p0.y + 2 * (1 - u) * u * c.y + u * u * p2.y;
      const sc = t < 0.1 ? 0.85 + 1.5 * t : 1 - (0.5 * (t - 0.1)) / 0.9;
      el.style.opacity = String(t < 0.1 ? t / 0.1 : t > 0.86 ? (1 - t) / 0.14 : 1);
      el.style.transform = `translate(${x - w / 2}px, ${y - h / 2}px) scale(${sc}) rotate(${-10 * Math.min(1, t * 1.2)}deg)`;
    },
    onComplete() {
      el.remove();
      onLand?.();
    },
  });
}

/// 提示条：纸面一句；带撤销时多一颗键（没有顺手的反操作时才给，同应用）。一次只一条：新的一句顶掉旧的。
/// `onGone`：这一窗真正没了（到点淡出、点了撤销、被下一句顶掉）时调一次——撤销随提示条走，调用方在这里作废它
export function makeToast(stage: HTMLElement, undoLabel: string) {
  const el = mk("div", "toast app");
  el.setAttribute("role", "status");
  stage.append(el);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone: (() => void) | undefined;
  const leave = () => {
    const g = gone;
    gone = undefined;
    g?.();
  };
  const hide = () => {
    leave();
    gsap.to(el, {
      opacity: 0,
      y: 6,
      duration: isRM() ? 0 : 0.25,
      overwrite: true,
      onComplete: () => el.classList.remove("live"),
    });
  };
  const show = (
    html: string,
    {
      keep = 2600,
      onUndo,
      onGone,
    }: { keep?: number; onUndo?: () => void; onGone?: () => void } = {},
  ) => {
    clearTimeout(timer);
    leave();
    gone = onGone;
    el.innerHTML = html;
    el.classList.toggle("live", !!onUndo);
    if (onUndo) {
      const u = mk("button", "abtn c", undoLabel);
      u.setAttribute("type", "button");
      u.onclick = () => {
        onUndo();
        hide();
      };
      el.append(u);
    }
    if (isRM()) gsap.set(el, { opacity: 1, y: 0 });
    else
      gsap.fromTo(
        el,
        { opacity: 0, y: 10, scale: 0.97 },
        { opacity: 1, y: 0, scale: 1, duration: 0.42, ease: M.spring, overwrite: true },
      );
    timer = setTimeout(hide, keep);
  };
  return Object.assign(show, { hide });
}

/// 演示里的模态层（选模型浮层、删原件确认框）：背后的东西 inert（Tab 进不去、点不到），Esc 收起。
/// Esc 挂在 document 上：点了键以后焦点可能落回 body（Safari、Firefox 点按钮不聚焦）。返回放开的办法；
/// 舞台被重画、层已经不在时，下一次按键自己放开
export function holdModal(stage: HTMLElement, layer: Element[], onEsc: () => void): () => void {
  const held = [...stage.children].filter((c) => !layer.includes(c) && !c.hasAttribute("inert"));
  held.forEach((c) => c.setAttribute("inert", ""));
  const key = (e: KeyboardEvent) => {
    if (!layer[0]?.isConnected) return release();
    if (e.key !== "Escape") return;
    e.preventDefault();
    onEsc();
  };
  document.addEventListener("keydown", key);
  function release() {
    document.removeEventListener("keydown", key);
    held.forEach((c) => c.removeAttribute("inert"));
  }
  return release;
}

/// 提示框（墨窗）：指着一个元素说一句
export function makeTip(stage: HTMLElement) {
  const el = mk("div", "tip");
  el.setAttribute("aria-hidden", "true");
  stage.append(el);
  let t: ReturnType<typeof setTimeout> | undefined;
  const show = (target: Element, text: string) => {
    el.textContent = text;
    const s = stage.getBoundingClientRect();
    const r = target.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const x = Math.max(8, Math.min(s.width - w - 8, r.left + r.width / 2 - s.left - w / 2));
    const y = r.top - s.top - h - 6;
    gsap.set(el, { x, y });
    gsap.to(el, { opacity: 1, duration: isRM() ? 0 : 0.12, overwrite: true });
  };
  const hide = () => gsap.to(el, { opacity: 0, duration: isRM() ? 0 : 0.1, overwrite: true });
  return {
    show,
    hide,
    flash(target: Element, text: string, ms = 1800) {
      show(target, text);
      clearTimeout(t);
      t = setTimeout(hide, ms);
    },
  };
}
export type Tip = ReturnType<typeof makeTip>;

export function bindTip(tip: Tip, el: Element, textOf: () => string) {
  el.addEventListener("mouseenter", () => {
    const t = textOf();
    if (t) tip.show(el, t);
  });
  el.addEventListener("mouseleave", () => tip.hide());
  el.addEventListener("focus", () => {
    const t = textOf();
    if (t) tip.show(el, t);
  });
  el.addEventListener("blur", () => tip.hide());
}

/// 一块演示。状态由演示自己留在 render 外面：
/// - build 清掉舞台（复位键除外），按当前状态重画并接线（跨过版式断点时用，不复位）
/// - reset 回到开场的状态再画（复位键）；relayout 同一版式里宽度变了，只重新摆位置（render 返回的那个）
/// - touch 让复位键出现；fresh 是还没动过（只在这时出提示光晕）
export interface Demo {
  stage: HTMLElement;
  build: () => void;
  reset: () => void;
  relayout: () => void;
  touch: () => void;
  fresh: () => boolean;
}
export interface DemoImpl {
  /** 回到开场的状态 */
  reset: () => void;
  /** 按当前状态画出舞台并接线；可以返回同一版式里重新摆位置的办法 */
  render: (d: Demo) => (() => void) | void;
}
export function mountDemo(stage: HTMLElement, impl: DemoImpl): Demo {
  const resetKey = $("[data-reset]", stage);
  let relayout: () => void = () => {};
  const d: Demo = {
    stage,
    build() {
      gsap.killTweensOf($$("*", stage));
      [...stage.children].forEach((e) => e !== resetKey && e.remove());
      relayout = impl.render(d) ?? (() => {});
    },
    reset() {
      impl.reset();
      stage.classList.remove("dirty");
      d.build();
    },
    relayout: () => relayout(),
    touch: () => stage.classList.add("dirty"),
    fresh: () => !stage.classList.contains("dirty"),
  };
  resetKey.addEventListener("click", () => d.reset());
  d.reset();
  return d;
}

/// 演示的文案（组件在构建时取好、放在舞台的 data-labels 里）
export const labelsOf = <T>(stage: HTMLElement): T => JSON.parse(stage.dataset.labels!) as T;
