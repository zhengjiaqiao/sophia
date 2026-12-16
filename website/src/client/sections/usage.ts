// 用量区演示的接线：设置（显示哪些 / Claude 怎么显示 / 叠放字号）↔ 菜单栏读数 + 托盘面板。
// 开场 Claude、Codex 都选着；提示只指向一定做得成、菜单栏马上跟着变的动作（先「两行叠放」，叠起来以后字号「大」）。
import {
  effMode,
  hintAfter,
  initialUsage,
  setMode,
  setSize,
  STACK_FONT,
  tabsView,
  toggleItem,
  type ItemId,
  type Mode,
  type Size,
  type UsageState,
} from "../../demos/usageDemo.ts";
import { blockHTML, segsHTML, usageStage, type UsageLabels } from "../../demos/usageView.ts";
import { $, $$, gsap, isRM, labelsOf, M, mountDemo, press } from "./fx.ts";

export function mountUsage(stage: HTMLElement) {
  const L = labelsOf<UsageLabels>(stage);
  let S: UsageState;
  return mountDemo(stage, {
    reset: () => {
      S = initialUsage();
    },
    render: (d) => {
      stage.insertAdjacentHTML("afterbegin", usageStage(S, L));
      const chips = $$<HTMLButtonElement>(".chip", stage);
      const segs = $(".segs", stage);
      const blocks = $(".t-blocks", stage);
      const usageTitle = $(".tray .t-title", stage);
      const tabs = $("[data-tabs]", stage);
      const thumb = $(".tabs__thumb", tabs);
      const tabBtns = $$<HTMLButtonElement>(".tabs__tab", tabs);
      const sec = $(".sec", stage);
      const sizeTabs = $("[data-size]", stage);
      const sizeThumb = $(".tabs__thumb", sizeTabs);
      const sizeBtns = $$<HTMLButtonElement>(".tabs__tab", sizeTabs);
      const sizeRow = $(".sizerow", stage);
      let sizeShown = sizeRow.classList.contains("open");

      const slide = (th: HTMLElement, on: HTMLElement, animate: boolean) => {
        if (!animate) th.style.transition = "none";
        th.style.width = `${on.offsetWidth}px`;
        th.style.transform = `translateX(${on.offsetLeft}px)`;
        if (!animate) {
          void th.offsetWidth;
          th.style.transition = "";
        }
      };

      function paintTabs(animate: boolean) {
        const tv = tabsView(S);
        tabBtns[1].hidden = !tv.side;
        tabBtns.forEach((b) => {
          const on = b.dataset.m === tv.active;
          b.classList.toggle("on", on);
          b.setAttribute("aria-pressed", String(on));
        });
        slide(
          thumb,
          tabBtns.find((b) => b.dataset.m === tv.active)!,
          animate,
        );
        // 字号只在两行叠放时有：那一行展开 / 收起
        if (sizeShown !== tv.size) {
          sizeShown = tv.size;
          sizeRow.classList.remove("open");
          const to = { height: tv.size ? "auto" : 0, opacity: tv.size ? 1 : 0 };
          if (!animate || isRM()) gsap.set(sizeRow, to);
          else gsap.to(sizeRow, { ...to, duration: 0.42, ease: tv.size ? M.spring : "power2.in" });
        }
        sizeBtns.forEach((b) => {
          const on = b.dataset.z === S.size;
          b.classList.toggle("on", on);
          b.setAttribute("aria-pressed", String(on));
        });
        if (tv.size)
          slide(
            sizeThumb,
            sizeBtns.find((b) => b.dataset.z === S.size)!,
            animate && sizeRow.offsetHeight > 0,
          );
        sec.classList.toggle("off", !tv.claude);
      }
      /* 菜单栏：先量旧宽，换内容，再从旧宽弹到新宽；新出现的那一段从上面落下来 */
      function paintBar(added: ItemId | null) {
        const w0 = segs.offsetWidth;
        segs.innerHTML = segsHTML(S);
        if (isRM()) return;
        const w1 = segs.offsetWidth;
        gsap.fromTo(
          segs,
          { width: w0 },
          { width: w1, duration: 0.45, ease: M.spring, clearProps: "width" },
        );
        if (added) {
          const e = segs.querySelector(`[data-seg="${added}"]`);
          if (e)
            gsap.fromTo(
              e,
              { y: -10, opacity: 0 },
              { y: 0, opacity: 1, duration: 0.5, ease: M.snap },
            );
        }
      }
      /* 面板：一项一块（照页面先后）；新加的那块展开，行首的小脸一颗颗弹出来；拿掉的那块收起 */
      function paintBlocks(added: ItemId | null, removed: ItemId | null) {
        if (removed) {
          const el = blocks.querySelector<HTMLElement>(`[data-b="${removed}"]`);
          if (el && !isRM())
            gsap.to(el, {
              height: 0,
              opacity: 0,
              duration: 0.28,
              ease: "power2.in",
              onComplete: () => el.remove(),
            });
          else el?.remove();
        }
        usageTitle.hidden = S.sel.length === 0;
        if (added) {
          const t = document.createElement("template");
          t.innerHTML = blockHTML(S, L, added);
          const el = t.content.firstElementChild as HTMLElement;
          const before = S.sel.slice(0, S.sel.indexOf(added)).reverse();
          const after = before.map((id) => blocks.querySelector(`[data-b="${id}"]`)).find(Boolean);
          if (after) after.after(el);
          else blocks.prepend(el);
          if (!isRM()) {
            const h = el.offsetHeight;
            gsap.fromTo(
              el,
              { height: 0, opacity: 0 },
              { height: h, opacity: 1, duration: 0.42, ease: M.spring, clearProps: "height" },
            );
            $$(".mood", el).forEach((f, i) =>
              gsap.fromTo(
                f,
                { scale: 0, rotation: -30, transformOrigin: "50% 50%" },
                { scale: 1, rotation: 0, duration: 0.6, delay: 0.18 + i * 0.12, ease: M.snap },
              ),
            );
            $$(".t-bar i", el).forEach((b, i) =>
              gsap.fromTo(
                b,
                { scaleX: 0, transformOrigin: "0 50%" },
                { scaleX: 1, duration: 0.7, delay: 0.15 + i * 0.12, ease: M.land },
              ),
            );
          }
        }
      }
      const paintChips = () =>
        chips.forEach((c) => {
          const on = S.sel.includes(c.dataset.u as ItemId);
          c.classList.toggle("on", on);
          c.setAttribute("aria-pressed", String(on));
        });
      const clearHint = () =>
        $$(".hint-ring", stage).forEach((x) => x.classList.remove("hint-ring"));
      const hint = (to: "stack" | "large" | null, delay: number) => {
        if (!to || isRM()) return;
        const el = to === "stack" ? tabBtns[2] : sizeBtns[2];
        setTimeout(() => el.isConnected && el.classList.add("hint-ring"), delay);
      };

      chips.forEach((c) =>
        c.addEventListener("click", () => {
          d.touch();
          clearHint();
          const id = c.dataset.u as ItemId;
          const had = S.sel.includes(id);
          S = toggleItem(S, id);
          press(c);
          paintChips();
          paintBar(had ? null : id);
          paintBlocks(had ? null : id, had ? id : null);
          paintTabs(true);
        }),
      );
      sizeBtns.forEach((b) =>
        b.addEventListener("click", () => {
          d.touch();
          clearHint();
          if (S.size === b.dataset.z) return;
          S = setSize(S, b.dataset.z as Size);
          paintTabs(true);
          const nums = segs.querySelector<HTMLElement>(".nums.st");
          if (!nums) return;
          if (isRM()) nums.style.fontSize = `${STACK_FONT[S.size]}px`;
          else gsap.to(nums, { fontSize: STACK_FONT[S.size], duration: 0.5, ease: M.spring });
        }),
      );
      tabBtns.forEach((b) =>
        b.addEventListener("click", () => {
          d.touch();
          clearHint();
          const before = effMode(S);
          S = setMode(S, b.dataset.m as Mode);
          paintTabs(true);
          if (effMode(S) !== before) {
            paintBar(null);
            const e = segs.querySelector('[data-seg="claude"]');
            if (e && !isRM())
              gsap.fromTo(e, { scale: 0.9 }, { scale: 1, duration: 0.45, ease: M.snap });
          }
          hint(hintAfter(S, "mode"), 700);
        }),
      );
      $$(".tsw", stage).forEach((s) =>
        s.addEventListener("click", () => {
          d.touch();
          s.setAttribute("aria-checked", String(s.getAttribute("aria-checked") !== "true"));
        }),
      );

      requestAnimationFrame(() => {
        paintTabs(false);
        tabs.classList.add("live");
        sizeTabs.classList.add("live");
      });
      if (d.fresh()) hint(hintAfter(S, null), 0);
      // 同一版式里宽度变了：页签的滑块跟着按键重新对位
      return () => paintTabs(false);
    },
  });
}
