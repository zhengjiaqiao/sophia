import assert from "node:assert/strict";
import test from "node:test";
import { render } from "./ui-render.ts";

const { FilterRow } = await import("../src/FilterRow.tsx");

const base = {
  location: "all" as const,
  onLocation: () => {},
  listOpen: false,
  listFocus: 0,
  onListOpen: () => {},
  source: "来源：全部",
};

test("一个项目都没有：照画 全部 · 用户级（2026-09-30：不画太空），右端来源照留，没有末位", () => {
  const html = render(FilterRow, { ...base, recent: [] });
  assert.match(html, /按生效范围筛选/);
  assert.match(html, />全部</);
  assert.match(html, />用户级</);
  assert.match(html, /来源：全部/);
  assert.doesNotMatch(html.slice(0, html.indexOf("filter-row__ruler")), /ss-slotchip|ss-menuchip/);
});

test("有项目：照常画 全部 · 用户级 · 项目", () => {
  const p = { key: "project:/p/CardBox", label: "CardBox", path: "/p/CardBox" };
  const html = render(FilterRow, { ...base, recent: [p] });
  assert.match(html, /按生效范围筛选/);
  assert.match(html, />全部</);
  assert.match(html, />用户级</);
});

test("安装页（没有 全部）没有项目时仍画 用户级", () => {
  const html = render(FilterRow, { ...base, recent: [], all: false, location: "user" });
  assert.match(html, />用户级</);
});

const projects = Array.from({ length: 9 }, (_, i) => ({
  key: `project:/p/p${i + 1}`,
  label: `p${i + 1}`,
  path: `/p/p${i + 1}`,
}));
/// 静态渲染没有量过：按 6 颗画，第 7 个起收在末位
const chipsOf = (html: string) =>
  html.slice(0, html.indexOf("filter-row__ruler")).match(/aria-pressed="(true|false)"/g)?.length;

test("#671 从没选过：末位写 更多 ˅，一颗键、aria-haspopup=menu", () => {
  const html = render(FilterRow, { ...base, recent: projects });
  const row = html.slice(0, html.indexOf("filter-row__ruler"));
  assert.match(row, /class="ss-chip ss-menuchip" aria-haspopup="menu" aria-expanded="false">更多/);
  assert.equal(chipsOf(html), 8, "全部 · 用户级 · 6 个项目");
});

test("#671 选了收起来的项目：末位写它、选中；前面 6 颗不动；名字与 ˅ 是并排的两颗键", () => {
  const html = render(FilterRow, { ...base, recent: projects, location: "project:/p/p8" });
  const row = html.slice(0, html.indexOf("filter-row__ruler"));
  assert.match(row, />p1</);
  assert.match(row, />p6</);
  assert.match(row, /ss-chip ss-slotchip is-selected/);
  assert.match(
    row,
    /class="ss-slotchip__name" aria-pressed="true"[^>]*><span class="ss-slotchip__label">p8</,
  );
  assert.match(
    row,
    /class="ss-slotchip__chevron" aria-haspopup="menu" aria-expanded="false" aria-label="换一个项目"/,
  );
  assert.doesNotMatch(row, /<button[^>]*>(?:(?!<\/button>).)*<button/, "不套键");
});

test("#671 选的是前面的胶囊：末位灰着、仍写记住的名字，不变回 更多", () => {
  const html = render(FilterRow, {
    ...base,
    recent: projects,
    location: "project:/p/p2",
    slot: "project:/p/p9",
  });
  const row = html.slice(0, html.indexOf("filter-row__ruler"));
  assert.match(row, /class="ss-chip ss-slotchip"/);
  assert.match(row, /aria-pressed="false"[^>]*><span class="ss-slotchip__label">p9</);
  assert.doesNotMatch(row, /ss-menuchip/);
});
