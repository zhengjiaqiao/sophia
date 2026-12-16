// skill 区演示的接线：「发现」里点安装 → 按钮变「✓ 已安装」、名字飞进矩阵、顶上多一行、四格一道波加上，提示条带撤销；
// 矩阵格子照应用（#189）：○ 加上、● 移除（提示条带撤销）、失效的点一下重建；原件格点了是删原件——有别的 agent 会失去它
// 先弹确认框，删了提示条带撤销。撤销只有一级，指针在这块演示上时 ⌘Z / Ctrl+Z 与提示条上的「撤销」同一个。
// 状态在 demos/skillsDemo.ts。
import {
  clickCell,
  deleteLosers,
  deleteOriginal,
  expire,
  initialSkills,
  install,
  linkCell,
  undo,
  counts,
  type Cell,
  type SkillsState,
} from "../../demos/skillsDemo.ts";
import {
  cardButtonHTML,
  cellLabelText,
  cellToastHTML,
  deleteConfirmHTML,
  deletedToastHTML,
  installedToastHTML,
  rowHTML,
  skillsStage,
  verbText,
  type SkillsLabels,
} from "../../demos/skillsView.ts";
import { esc } from "../../lib/template.ts";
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
  makeToast,
  holdModal,
  mountDemo,
  pop,
  press,
} from "./fx.ts";

export function mountSkills(stage: HTMLElement) {
  const L = labelsOf<SkillsLabels>(stage);
  let onKey: ((e: KeyboardEvent) => void) | null = null;
  let over = false;
  stage.addEventListener("mouseenter", () => (over = true));
  stage.addEventListener("mouseleave", () => (over = false));
  addEventListener("keydown", (e) => {
    if (over && onKey) onKey(e);
  });

  let S: SkillsState;
  return mountDemo(stage, {
    reset: () => {
      S = initialSkills();
    },
    render: (d) => {
      // 重画（跨过版式断点）时提示条没了：靠它撤的那一次（删原件、安装）随之作废
      if (S.last && S.last.kind !== "cell") S = expire(S, S.last);
      stage.insertAdjacentHTML("afterbegin", skillsStage(S, L));
      const body = $(".mx__body", stage);
      const toast = makeToast(stage, L.undo);
      const tip = makeTip(stage);
      const countEls = $$("[data-c]", stage);
      const total = $("[data-total]", stage);

      function paintCounts(bump: boolean) {
        const c = counts(S);
        countEls.forEach((el, i) => {
          if (el.textContent !== String(c.cols[i])) {
            el.textContent = String(c.cols[i]);
            if (bump) pop(el, 1.5);
          }
        });
        if (total.textContent !== String(c.total)) {
          total.textContent = String(c.total);
          if (bump) pop(total, 1.5);
        }
      }
      const cellOf = (row: string, col: number) =>
        $<HTMLButtonElement>(`.mx__row[data-row="${row}"] .cell[data-i="${col}"]`, body);
      const rowOf = (btn: HTMLElement) => btn.closest<HTMLElement>(".mx__row")!.dataset.row!;

      function paintCell(btn: HTMLElement, s: Cell, how: "" | "fix" | "link") {
        const row = rowOf(btn);
        const col = Number(btn.dataset.i);
        const was = btn.dataset.s;
        btn.dataset.s = s;
        btn.setAttribute("aria-label", cellLabelText(L, row, col, s));
        const fl = $(".fl", btn);
        if (!isRM()) {
          if (s === "linked")
            gsap.fromTo(
              fl,
              { scale: 0.3 },
              { scale: 1, duration: 0.55, ease: M.settle, clearProps: "scale" },
            );
          else if (was === "linked")
            gsap.fromTo(
              fl,
              { opacity: 1, scale: 1 },
              { opacity: 0, scale: 0.4, duration: 0.2, ease: "power2.in", clearProps: "all" },
            );
          if (how === "fix")
            gsap.fromTo(
              btn,
              { rotation: -25 },
              { rotation: 0, duration: 0.5, ease: M.spring, clearProps: "rotation" },
            );
        }
        paintCounts(true);
      }
      const verbOf = (btn: HTMLElement) =>
        verbText(
          L,
          btn.dataset.s as Cell,
          Number(btn.dataset.i),
          deleteLosers(S, rowOf(btn)).length,
        );
      function wireRow(el: HTMLElement) {
        for (const btn of $$<HTMLButtonElement>(".cell", el)) {
          const col = Number(btn.dataset.i);
          bindTip(tip, btn, () => verbOf(btn));
          btn.addEventListener("click", () => {
            const row = rowOf(btn);
            d.touch();
            clearHints();
            const r = clickCell(S, row, col);
            if (r.effect === "none") return;
            if (r.effect === "original") {
              tip.hide();
              askDelete(row);
              return;
            }
            S = r.state;
            const s = S.rows.find((x) => x.name === row)!.cells[col];
            paintCell(btn, s, r.effect === "fixed" ? "fix" : "");
            tip.show(btn, verbOf(btn));
            // 提示条照应用：加上不带撤销键（再点一下就是反操作），移除带（#481）；修好失效链接之后没有可撤的
            const u = S.last;
            toast(
              cellToastHTML(L, col, s === "linked"),
              r.effect === "removed" ? { onUndo: () => S.last === u && doUndo() } : {},
            );
          });
        }
      }
      $$(".mx__row", body).forEach(wireRow);

      // ---- 删原件：有别的 agent 会失去它先确认（舞台正中的确认框，「取消」是默认键）；没有就直接删
      function askDelete(row: string) {
        if (!deleteLosers(S, row).length) return doDelete(row);
        stage.insertAdjacentHTML("beforeend", deleteConfirmHTML(L, S, row));
        const veil = $$(".cveil", stage).pop()!;
        const box = $$(".confirm", stage).pop()!;
        const back = cellOf(row, S.rows.find((r) => r.name === row)!.cells.indexOf("own"));
        let closing = false;
        const release = holdModal(stage, [veil, box], () => close());
        function close(then?: () => void) {
          if (closing) return;
          closing = true;
          release();
          const done = () => {
            veil.remove();
            box.remove();
            if (then) then();
            else back?.focus({ preventScroll: true });
          };
          if (isRM()) return done();
          gsap.to(veil, { opacity: 0, duration: 0.16 });
          gsap.to(box, {
            opacity: 0,
            scale: 0.97,
            duration: 0.16,
            ease: "power2.in",
            onComplete: done,
          });
        }
        veil.addEventListener("click", () => close());
        $("[data-cancel]", box).addEventListener("click", () => close());
        $("[data-delete]", box).addEventListener("click", () => close(() => doDelete(row)));
        if (!isRM()) {
          gsap.fromTo(veil, { opacity: 0 }, { opacity: 1, duration: 0.18 });
          gsap.fromTo(
            box,
            { opacity: 0, scale: 0.97 },
            { opacity: 1, scale: 1, duration: 0.28, ease: M.land },
          );
        }
        $<HTMLButtonElement>("[data-cancel]", box).focus({ preventScroll: true });
      }
      function collapse(el: HTMLElement, then: () => void) {
        if (isRM()) {
          el.remove();
          then();
          return;
        }
        gsap.to(el, {
          height: 0,
          opacity: 0,
          duration: 0.3,
          ease: "power2.in",
          onComplete: () => {
            el.remove();
            then();
          },
        });
      }
      function doDelete(row: string) {
        if (!S.rows.some((r) => r.name === row)) return;
        const el = $(`.mx__row[data-row="${row}"]`, body);
        S = deleteOriginal(S, row);
        const u = S.last!;
        if (el) collapse(el, () => paintCounts(true));
        toast(deletedToastHTML(L, row), {
          keep: 4200,
          onUndo: () => S.last === u && doUndo(),
          onGone: () => (S = expire(S, u)),
        });
      }

      // ---- 撤销（⌘Z 与提示条上的「撤销」同一个）：只撤最近一次
      const uninstallDom = new Map<string, () => void>();
      function doUndo(): boolean {
        const res = undo(S);
        if (!res) return false;
        S = res.state;
        const u = res.undone;
        if (u.kind === "cell") paintCell(cellOf(u.row, u.col), u.prev, "");
        else if (u.kind === "install") uninstallDom.get(u.name)?.();
        else {
          // 插在状态里它后面那一行之前（按名字找，正在收起、还没拿掉的行不算位置）
          const at = S.rows.findIndex((r) => r.name === u.row.name);
          const next = S.rows[at + 1];
          const t = document.createElement("template");
          t.innerHTML = rowHTML(L, u.row);
          const el = t.content.firstElementChild as HTMLElement;
          body.insertBefore(el, next ? $(`.mx__row[data-row="${next.name}"]`, body) : null);
          wireRow(el);
          paintCounts(true);
          if (!isRM()) {
            gsap.fromTo(
              el,
              { height: 0, opacity: 0 },
              {
                height: 34,
                opacity: 1,
                duration: 0.38,
                ease: M.spring,
                clearProps: "height,opacity",
              },
            );
            gsap.fromTo(el, { "--flash": 1 }, { "--flash": 0, duration: 1.1, ease: "power1.out" });
          }
        }
        toast.hide();
        return true;
      }
      onKey = (e) => {
        if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.shiftKey) return;
        // 确认框开着时不撤：框里那句原因是按打开那一刻的样子写的
        if ($$(".confirm", stage).length) return;
        if (doUndo()) e.preventDefault();
      };

      // 安装：按钮变「✓ 已安装」，名字飞进矩阵，矩阵顶上多一行、四格一道波加上；提示条带撤销
      const installBtns = $$<HTMLButtonElement>("[data-install]", stage);
      for (const btn of installBtns) {
        const card = btn.closest<HTMLElement>(".dcard")!;
        const name = L.cards[Number(card.dataset.i)].name;
        // 撤销安装的界面那一半（状态由 undo 改好）：整行收起、卡上的键变回「安装」
        const back = () => {
          const el = $(`.mx__row[data-row="${name}"]`, body);
          if (!el) return;
          const again = document.createElement("template");
          again.innerHTML = cardButtonHTML(L, false, name);
          const swap = again.content.firstElementChild as HTMLButtonElement;
          $(".done", card)?.replaceWith(swap);
          swap.addEventListener("click", () => doInstall(swap));
          if (isRM()) {
            el.remove();
            paintCounts(false);
            return;
          }
          gsap.to(el, {
            height: 0,
            opacity: 0,
            duration: 0.3,
            ease: "power2.in",
            onComplete: () => {
              el.remove();
              paintCounts(true);
            },
          });
        };
        uninstallDom.set(name, back);
        const doInstall = (b: HTMLElement) => {
          d.touch();
          clearHints();
          press(b);
          const t = document.createElement("template");
          t.innerHTML = cardButtonHTML(L, true, name);
          const done = t.content.firstElementChild as HTMLElement;
          b.replaceWith(done);
          pop(done, 0.7);
          S = install(S, name);
          const u = S.last;
          body.insertAdjacentHTML("afterbegin", rowHTML(L, S.rows[0]));
          const el = body.firstElementChild as HTMLElement;
          wireRow(el);
          paintCounts(true);
          const land = () => {
            // 飞行途中已经撤掉了：不再提示
            if (!S.rows.some((r) => r.name === name)) return;
            if (!isRM())
              gsap.fromTo(
                el,
                { "--flash": 1 },
                { "--flash": 0, duration: 1.1, ease: "power1.out" },
              );
            $$(".cell", el).forEach((c, i) =>
              setTimeout(
                () => {
                  if (!el.isConnected || !S.rows.some((r) => r.name === name)) return;
                  S = linkCell(S, name, i);
                  paintCell(c, "linked", "link");
                },
                isRM() ? 0 : 90 * i,
              ),
            );
            // 飞行途中又做了别的（最近一次已经不是这次安装）：照样说装好了，但不再给撤销
            toast(
              installedToastHTML(L, name),
              S.last === u && u
                ? {
                    keep: 4200,
                    onUndo: () => S.last === u && doUndo(),
                    onGone: () => (S = expire(S, u)),
                  }
                : {},
            );
          };
          if (isRM()) {
            land();
            return;
          }
          gsap.fromTo(el, { height: 0 }, { height: 34, duration: 0.38, ease: M.spring });
          fly(stage, done, el, `<span>${esc(name)}</span>`, {
            delay: 0.05,
            dur: 0.6,
            onLand: land,
          });
        };
        btn.addEventListener("click", () => doInstall(btn));
      }
      const clearHints = () =>
        $$(".hint-ring", stage).forEach((x) => x.classList.remove("hint-ring"));
      if (!isRM() && d.fresh()) installBtns[0]?.classList.add("hint-ring");
    },
  });
}
