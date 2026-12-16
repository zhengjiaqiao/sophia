// 模型区演示的接线：选一家模型提供商 → 密钥（打码）自动填上 →「已加上 …」→ 某一行点「选模型」，浮层里勾一个模型 →
// 拨这一行的开关。应用里提供商只管连接、不替任何 agent 选模型，所以每一行要自己选（#189 对齐应用）。
// 状态与句子在 demos/modelsDemo.ts、modelsView.ts；这里只把点击转成状态、把状态画出来、配上动效。
import {
  DEMO_KEY_MASK,
  finalModels,
  initialModels,
  isPicked,
  pickProvider,
  rowView,
  toggleSwitch,
  togglePick,
  type ModelsState,
} from "../../demos/modelsDemo.ts";
import {
  addedText,
  modelChipHTML,
  modelsStage,
  pickCountText,
  pickerHTML,
  pickText,
  resultHTML,
  subText,
  type ModelsLabels,
} from "../../demos/modelsView.ts";
import {
  $,
  $$,
  bindTip,
  fly,
  gsap,
  isRM,
  labelsOf,
  M,
  makeTip,
  holdModal,
  mountDemo,
  nudge,
  pop,
  press,
} from "./fx.ts";
import { esc } from "../../lib/template.ts";

/// 勾上一个以后浮层自己收起的停顿（演示的节奏；应用里点外面或 Esc 收起）
const AUTO_CLOSE_MS = 800;

export function mountModels(stage: HTMLElement) {
  const L = labelsOf<ModelsLabels>(stage);
  const ids = L.agents.map((a) => a.id);
  let S: ModelsState;
  return mountDemo(stage, {
    reset: () => {
      S = isRM() ? finalModels(ids, L.providers[0].id, L.providers[0].model) : initialModels(ids);
    },
    render: (d) => {
      stage.insertAdjacentHTML("afterbegin", modelsStage(S, L));
      const chips = $$<HTMLButtonElement>(".chip", stage);
      const field = $(".field", stage);
      const okline = $(".okline", stage);
      const result = $(".mresult", stage);
      const rows = L.agents.map((a) => {
        const el = $(`[data-a="${a.id}"]`, stage);
        return {
          a,
          sub: $(".mrow__sub", el),
          lb: $(".lb", el),
          key: $(".mrow__key", el),
          pick: $<HTMLButtonElement>(".mrow__pick", el),
          sw: $(".sw", el),
        };
      });
      type Row = (typeof rows)[number];
      const tip = makeTip(stage);
      let resultNow = result.innerHTML;
      let closePicker: (() => void) | null = null;

      function paintRow(r: Row, animate: boolean) {
        const v = rowView(S, r.a);
        const sub = subText(S, r.a, L);
        const changed = r.sub.textContent !== sub;
        r.sub.textContent = sub;
        r.lb.textContent = pickText(S, r.a, L);
        r.sw.setAttribute("aria-checked", String(v.checked));
        r.key.hidden = !v.restartKey;
        if (animate && changed && !isRM())
          gsap.fromTo(
            r.sub,
            { opacity: 0.2, x: -6 },
            { opacity: 1, x: 0, duration: 0.4, ease: M.land },
          );
      }
      function paintResult(animate: boolean) {
        const html = resultHTML(S, L);
        if (resultNow === html) return;
        resultNow = html;
        if (!animate || isRM()) {
          result.innerHTML = html;
          return;
        }
        gsap.to(result, {
          opacity: 0,
          y: -4,
          duration: 0.12,
          overwrite: true,
          onComplete() {
            result.innerHTML = html;
            gsap.fromTo(
              result,
              { opacity: 0, y: 6 },
              { opacity: 1, y: 0, duration: 0.4, ease: M.land },
            );
          },
        });
      }
      function typeKey() {
        if (isRM()) {
          field.textContent = DEMO_KEY_MASK;
          return;
        }
        const o = { n: 0 };
        gsap.to(o, {
          n: DEMO_KEY_MASK.length,
          duration: 0.42,
          ease: "power1.in",
          onUpdate: () => {
            field.textContent = DEMO_KEY_MASK.slice(0, Math.round(o.n));
          },
        });
      }
      const clearHints = () =>
        $$(".hint-ring", stage).forEach((x) => x.classList.remove("hint-ring"));
      const anyPicked = () => ids.some((id) => (S.picks[id] ?? []).length > 0);

      chips.forEach((c) =>
        c.addEventListener("click", () => {
          d.touch();
          clearHints();
          const picked = pickProvider(S, c.dataset.p!);
          press(c);
          if (!picked.changed) return;
          S = picked.state;
          chips.forEach((x) => {
            x.classList.toggle("on", x === c);
            x.setAttribute("aria-pressed", String(x === c));
          });
          typeKey();
          $("span", okline).textContent = addedText(S, L);
          okline.classList.remove("pending");
          gsap.fromTo(
            okline,
            { opacity: 0, x: -6 },
            {
              opacity: 1,
              x: 0,
              duration: isRM() ? 0 : 0.4,
              delay: isRM() ? 0 : 0.45,
              ease: M.land,
            },
          );
          // 提供商只管连接：接着去第一行选模型（选模型一定做得成）；那时已经选过了就不提示
          if (!isRM())
            setTimeout(() => {
              if (rows[0].pick.isConnected && !anyPicked() && !closePicker)
                rows[0].pick.classList.add("hint-ring");
            }, 900);
        }),
      );

      // ---- 选模型浮层：铺在舞台里，背后淡遮罩；勾一个＝模型片飞进已选那一排末尾，落地后停一下自己收起
      function openPicker(r: Row) {
        const prov = L.providers.find((p) => p.id === S.prov)!;
        const hint = (S.picks[r.a.id] ?? []).length ? null : prov.model;
        stage.insertAdjacentHTML("beforeend", pickerHTML(S, r.a.id, L, isRM() ? null : hint));
        const veil = $$(".pveil", stage).pop()!;
        const box = $$(".pick", stage).pop()!;
        const band = $(".pick__chips", box);
        const count = $(".pick__count", box);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let closing = false;
        r.pick.setAttribute("aria-expanded", "true");
        const release = holdModal(stage, [veil, box], () => close());
        function close() {
          if (closing || !box.isConnected) return;
          closing = true;
          clearTimeout(timer);
          release();
          r.pick.setAttribute("aria-expanded", "false");
          closePicker = null;
          const hadFocus = box.contains(document.activeElement);
          const done = () => {
            veil.remove();
            box.remove();
            paintRow(r, true);
            paintResult(true);
            if (hadFocus) r.pick.focus({ preventScroll: true });
            // 选好了、开关还关着：提示指向这一行的开关
            if (!isRM() && (S.picks[r.a.id] ?? []).length && !S.on[r.a.id])
              r.sw.classList.add("hint-ring");
          };
          if (isRM()) return done();
          gsap.to(veil, { opacity: 0, duration: 0.18 });
          gsap.to(box, {
            opacity: 0,
            scale: 0.97,
            duration: 0.18,
            ease: "power2.in",
            onComplete: done,
          });
        }
        closePicker = close;
        veil.addEventListener("click", close);
        const ensureEmpty = () => {
          if (!band.children.length)
            band.insertAdjacentHTML("beforeend", `<p class="pick__empty">${esc(L.pickNone)}</p>`);
        };
        /// 取消一个（列表里取消勾选，或点模型片的 ×）：那枚缩小淡出
        function unpick(ref: { prov: string; model: string }) {
          clearTimeout(timer);
          S = togglePick(S, r.a.id, ref).state;
          count.textContent = pickCountText(S, r.a.id, L);
          const row = box.querySelector<HTMLElement>(
            `.pick__row[data-m="${CSS.escape(ref.model)}"]`,
          );
          if (row && ref.prov === prov.id) row.setAttribute("aria-checked", "false");
          const chip = band
            .querySelector<HTMLElement>(
              `.mchip__x[data-p="${CSS.escape(ref.prov)}"][data-m="${CSS.escape(ref.model)}"]`,
            )
            ?.closest<HTMLElement>(".mchip");
          if (!chip) return;
          if (isRM()) {
            chip.remove();
            ensureEmpty();
            return;
          }
          gsap.to(chip, {
            scale: 0.6,
            opacity: 0,
            duration: 0.2,
            ease: "power2.in",
            onComplete: () => {
              chip.remove();
              ensureEmpty();
            },
          });
        }
        band.addEventListener("click", (e) => {
          const x = (e.target as Element).closest<HTMLButtonElement>(".mchip__x");
          if (
            !x ||
            !S.picks[r.a.id]?.some((p) => p.prov === x.dataset.p && p.model === x.dataset.m)
          )
            return;
          unpick({ prov: x.dataset.p!, model: x.dataset.m! });
        });
        for (const btn of $$<HTMLButtonElement>(".pick__row", box)) {
          btn.addEventListener("click", () => {
            clearTimeout(timer);
            $$(".hint-ring", box).forEach((x) => x.classList.remove("hint-ring"));
            const ref = { prov: prov.id, model: btn.dataset.m! };
            if (isPicked(S, r.a.id, ref)) {
              press($(".pick__box", btn));
              unpick(ref);
              return;
            }
            S = togglePick(S, r.a.id, ref).state;
            btn.setAttribute("aria-checked", "true");
            press($(".pick__box", btn));
            count.textContent = pickCountText(S, r.a.id, L);
            // 加入：先在末尾放一枚看不见的，小片飞过去，落地那一刻它才出现
            $(".pick__empty", band)?.remove();
            band.insertAdjacentHTML(
              "beforeend",
              modelChipHTML(prov.mark, ref.model, { ref, removeLabel: L.chipRemove }),
            );
            const chip = band.lastElementChild as HTMLElement;
            const land = () => {
              chip.style.visibility = "";
              pop(chip, 0.7);
              pop(count, 1.3);
              clearTimeout(timer);
              timer = setTimeout(close, AUTO_CLOSE_MS);
            };
            if (isRM()) return land();
            chip.style.visibility = "hidden";
            fly(stage, $(".pick__box", btn), chip, `${prov.mark}<span>${esc(ref.model)}</span>`, {
              dur: 0.5,
              onLand: land,
            });
          });
        }
        if (!isRM()) {
          gsap.fromTo(veil, { opacity: 0 }, { opacity: 1, duration: 0.2 });
          gsap.fromTo(
            box,
            { opacity: 0, scale: 0.97 },
            { opacity: 1, scale: 1, duration: 0.32, ease: M.land },
          );
        }
        // 焦点放在提示要勾的那一个上（回车就勾它）；已经选过的就放在第一个
        const first = hint
          ? box.querySelector<HTMLButtonElement>(`.pick__row[data-m="${CSS.escape(hint)}"]`)
          : null;
        (first ?? $<HTMLButtonElement>(".pick__row", box)).focus({ preventScroll: true });
      }

      for (const r of rows) {
        r.pick.addEventListener("click", () => {
          d.touch();
          clearHints();
          press(r.pick);
          // 还没加提供商：应用里会先请你加一家（这里提示指回上面的提供商）
          if (!S.prov) {
            tip.flash(r.pick, L.needsProvider);
            nudge(r.pick);
            chips[0].classList.add("hint-ring");
            return;
          }
          openPicker(r);
        });
        r.sw.addEventListener("click", () => {
          d.touch();
          clearHints();
          const t = toggleSwitch(S, r.a.id);
          // 这一行一个第三方模型都没选：开关按不动，按下即说原因（应用：「先选一个第三方模型」），提示指向这一行的「选模型」
          if (t.blocked) {
            tip.flash(r.sw, L.needsModels);
            nudge($(".sw__knob", r.sw));
            (S.prov ? r.pick : chips[0]).classList.add("hint-ring");
            return;
          }
          S = t.state;
          paintRow(r, false);
          if (r.a.restart && S.on[r.a.id]) pop(r.key, 0.55);
          paintResult(true);
        });
        bindTip(tip, r.sw, () => ((S.picks[r.a.id] ?? []).length ? "" : L.needsModels));
      }
      rows.forEach((r) => paintRow(r, false));
      if (!isRM() && d.fresh()) chips[0].classList.add("hint-ring");
    },
  });
}
