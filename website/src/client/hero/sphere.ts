/// 名字球（原型 makeSphere，首屏里不能拖）：全部预设均匀撒在球面上（斐波那契），每帧只改每个名字外层的
/// transform、opacity 与叠放次序；远近分三档（远处的淡、小、略虚），只在换档时改 class。几何在 demos/heroFilm.ts。
import { gsap } from "gsap";
import {
  faceAngles,
  project,
  rng,
  sphereOrder,
  spherePoints,
  tierOf,
  type P3,
} from "../../demos/heroFilm.ts";
import { M, mk, type Stage, type TL } from "./stage.ts";

export interface SphereState {
  yaw: number;
  pitch: number;
  /// 半径倍数（胀开用）
  k: number;
  /// 自转速度
  auto: number;
}

export interface Sphere {
  S: SphereState;
  byName(n: string): HTMLElement;
  /// 在时间线上把某一家转到正前方（转向就近的那一圈）
  present(tl: TL, name: string, at: number, dur?: number): void;
}

export function makeSphere(
  f: Stage,
  box: HTMLElement,
  names: { all: string[]; near: string[]; mid: string[] },
  seed: number,
): Sphere {
  box.innerHTML = "";
  const order = sphereOrder(names.all, names.near, names.mid, rng(seed));
  const pts = spherePoints(order.length);
  const items = order.map((n, i) => {
    const lv = names.near.includes(n) ? 0 : names.mid.includes(n) ? 1 : 2;
    const outer = mk("span", "sp t2");
    const inner = mk("span", `nm l${lv}`);
    inner.textContent = n;
    inner.dataset.name = n;
    outer.append(inner);
    box.append(outer);
    return { n, outer, inner, p: pts[i]! as P3, tier: 2 };
  });
  const S: SphereState = { yaw: 0.4, pitch: -0.22, k: 1, auto: 0 };
  const p0 = -0.22;
  let cx = 0,
    cy = 0,
    rx = 1,
    ry = 1;
  // 正圆：任何宽度都取盒子短边，不被压扁
  const measure = () => {
    cx = box.offsetWidth / 2;
    cy = box.offsetHeight / 2;
    rx = ry = Math.min((box.offsetWidth / 2) * 0.86, (box.offsetHeight / 2) * 0.84);
  };
  measure();
  const render = () => {
    for (const it of items) {
      const q = project(it.p, S.yaw, S.pitch);
      it.outer.style.transform = `translate3d(${(cx + q.x * rx * S.k).toFixed(1)}px, ${(cy + q.y * ry * S.k).toFixed(1)}px, 0) translate(-50%, -50%) scale(${(0.42 + 0.68 * q.d).toFixed(3)})`;
      it.outer.style.opacity = (0.1 + 0.9 * q.d * q.d).toFixed(3);
      it.outer.style.zIndex = String(Math.round(q.d * 100));
      const tier = tierOf(q.d);
      if (tier !== it.tier) {
        it.outer.className = `sp t${tier}`;
        it.tier = tier;
      }
    }
  };
  let last = performance.now();
  const tick = () => {
    const now = performance.now(),
      dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    S.yaw += S.auto * dt;
    if (S.auto > 0) S.pitch += (p0 - S.pitch) * (1 - Math.pow(0.35, dt));
    render();
  };
  gsap.ticker.add(tick);
  f.offs.push(() => gsap.ticker.remove(tick));
  let planYaw = S.yaw;
  render();
  return {
    S,
    byName: (n) => items.find((x) => x.n === n)!.inner,
    present(tl, name, at, dur = 0.55) {
      const it = items.find((x) => x.n === name);
      if (!it) return;
      const a = faceAngles(it.p, planYaw);
      planYaw = a.yaw;
      tl.to(S, { yaw: a.yaw, pitch: a.pitch, duration: dur, ease: M.cam }, at);
    },
  };
}
