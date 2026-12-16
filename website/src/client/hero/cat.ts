/// 片尾的猫（原型 makeCat）：CatRig 每帧算「生理」，这里的时间线改参数演「探头」；画布在字标下面一层，
/// 裁到 H 的顶边以上。落点常量与静止帧的那只共用（demos/catStill.ts）。
import { gsap } from "gsap";
import { CatRig } from "../catRig.ts";
import {
  CAT_FINAL,
  CAT_START,
  DEPTH,
  HEAD_DX,
  LEDGE_INSET,
  NARROW_CAT,
  PEEK,
  WMBOX,
} from "../../demos/catStill.ts";
import { css, type Stage, type TL } from "./stage.ts";

export interface Cat {
  place(): void;
  colors(): void;
  step(dt: number): void;
  render(): void;
  clear(): void;
  /// 探头约 3.75 秒；2.6 秒处该落字（落字由主时间线在同一时刻放）
  timeline(): TL;
}

export function makeCat(f: Stage, canvas: HTMLCanvasElement, wmEl: Element): Cat {
  // CatRig 是原样移植的 JS（catRig.ts 里关了类型检查），按 any 用
  const rig: any = new (CatRig as any)(canvas);
  const pos = { depth: DEPTH.hidden as number };
  const colors = () =>
    rig.setColors({
      ink: css("--cat-body"),
      paper: css("--cat-eye"),
      mute: css("--ink-mute"),
      rim: css("--cat-rim"),
    });
  const place = () => {
    const d = rig.dpr || 1;
    if (
      !rig.dpr ||
      Math.round(canvas.clientWidth * d) !== canvas.width ||
      Math.round(canvas.clientHeight * d) !== canvas.height
    )
      rig.resize();
    const c = canvas.getBoundingClientRect(),
      w = wmEl.getBoundingClientRect();
    // 窄屏上字标小，猫放大 1.3 倍（400 宽时只露出一点点头，看不清）
    const s = w.height * (f.narrow() ? NARROW_CAT : 1) * rig.dpr;
    const ledge = w.top - c.top + w.height * (PEEK.top / WMBOX.h + LEDGE_INSET);
    const mid = w.left - c.left + (w.width * (PEEK.left + PEEK.right)) / 2 / WMBOX.w;
    rig.st.s = s;
    rig.st.gy = ledge * rig.dpr + pos.depth * s;
    rig.st.x = mid * rig.dpr + HEAD_DX * s;
    canvas.style.clipPath = `inset(0px 0px ${Math.max(0, c.height - ledge).toFixed(1)}px 0px)`;
  };
  const pose = (state: typeof CAT_START) => {
    Object.assign(rig.st, state);
    rig.lastX = null;
    rig._px = null;
    rig._vx = 0;
    rig.phase = 0;
    rig.tailA = state.tail;
    rig.tailV = 0;
  };
  colors();
  return {
    place,
    colors,
    step: (dt) => rig.step(dt),
    render: () => rig.render(),
    clear() {
      rig.st.opacity = 0;
      rig.resize();
      rig.render();
    },
    timeline() {
      const st = rig.st;
      return gsap
        .timeline()
        .call(
          () => {
            colors();
            pose(CAT_START);
            pos.depth = DEPTH.hidden;
          },
          undefined,
          0,
        )
        .to(pos, { depth: DEPTH.ears, duration: 0.3, ease: "power2.out" }, 0.1)
        .to(st, { earR: -0.4, duration: 0.07, ease: "power2.out" }, 0.48)
        .to(st, { earR: 0, duration: 0.3, ease: "back.out(3)" }, 0.55)
        .to(st, { earL: 0.32, duration: 0.07, ease: "power2.out" }, 0.7)
        .to(st, { earL: 0, duration: 0.3, ease: "back.out(3)" }, 0.77)
        .to(pos, { depth: DEPTH.eyes, duration: 0.45, ease: "sine.inOut" }, 0.92)
        .to(st, { lookX: -1, lookY: 0.1, duration: 0.16, ease: "power2.inOut" }, 1.45)
        .to(st, { lookX: 1, lookY: -0.05, duration: 0.16, ease: "power2.inOut" }, 1.8)
        .to(
          st,
          { lookK: 0, eyeWide: 1, earL: 0.14, earR: 0.14, duration: 0.12, ease: "power2.out" },
          2.12,
        )
        .to(pos, { depth: DEPTH.peek, duration: 0.22, ease: "back.out(2.6)" }, 2.12)
        .to(st, { eyeWide: 0, earL: 0, earR: 0, duration: 0.4, ease: "power2.out" }, 2.34)
        .to(st, { tilt: 1, duration: 0.45, ease: "power2.out" }, 2.5)
        .to(st, { blink: 0.06, duration: 0.22, ease: "power2.in" }, 2.62)
        .to(st, { blink: 1, duration: 0.32, ease: "power2.out" }, 2.92)
        .to(st, { tilt: CAT_FINAL.tilt, duration: 0.5, ease: "sine.inOut" }, 2.92)
        .to(st, { tail: 0, duration: 0.3, ease: "power2.out" }, 2.95)
        .to(st, { tailCurl: 4.6, duration: 0.3, ease: "sine.inOut", yoyo: true, repeat: 1 }, 3.15);
    },
  };
}
