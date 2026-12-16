/// 合集介绍页的成员行点名字和说明推入 skill 介绍页（#479；DESIGN-components「列表行 › 整行推入档」）：
/// 读屏结构同榜单行（整行键与勾选格做兄弟），点击分流（勾选格不算点行），成员转成介绍页那一行
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { render } from "./ui-render.ts";

const { ListRow } = await import("../src/ui/ListRow.tsx");
const { memberRow } = await import("../src/market/discoverView.ts");

const box = createElement("button", { type: "button", className: "box" }, "勾");
const props = {
  title: "docx",
  sub: "Create Word documents",
  check: box,
  drawerColumn: false,
  openLabel: "docx",
  openDescribedBy: "d1",
  listItem: true,
};

test("成员行：整行键带读屏名，勾选格是它的兄弟；没有拉手、没有 role=button 套键", () => {
  const html = render(ListRow, { ...props, onOpen: () => {} });
  assert.match(
    html,
    /<button type="button" class="ss-listrow__open" data-row-open="" aria-label="docx" aria-describedby="d1"><\/button><span class="ss-listrow__check is-control"><button type="button" class="box">勾<\/button><\/span>/,
  );
  assert.match(html, /role="listitem"/);
  assert.match(html, /data-open-row/);
  assert.doesNotMatch(html, /ss-drawerhandle|role="button"|tabindex/);
});

test("成员行：没给 onOpen（全选行）没有整行键", () => {
  const html = render(ListRow, { title: "全部", pinned: true, drawerColumn: false });
  assert.doesNotMatch(html, /ss-listrow__open|data-open-row/);
});

/// 不渲染 DOM：ListRow 没有 hook，直接调用拿到元素树，找出行本身的 onClick
function mainOf(node: ReactNode): ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.props.className === "ss-listrow__main") return el;
  const kids = el.props.children as ReactNode;
  for (const kid of Array.isArray(kids) ? kids : [kids]) {
    const found = mainOf(kid);
    if (found) return found;
  }
  return null;
}

/// 点在 `inside`（勾选格 / 动作列）里，还是在名字、说明上（null）；返回推入了几次
const click = (inside: string | null, extra: object = {}) => {
  let opened = 0;
  const row = (ListRow as (p: object) => ReactElement)({ ...props, ...extra, onOpen: () => opened++ });
  const onClick = mainOf(row)?.props.onClick as (e: unknown) => void;
  onClick({ target: { closest: (sel: string) => (inside && sel.includes(inside) ? {} : null) } });
  return opened;
};

test("点名字或说明推入；点勾选格、动作列不算点行", () => {
  assert.equal(click(null), 1);
  // 勾选格整列（有勾选控件）只管勾选
  assert.equal(click(".ss-listrow__check.is-control"), 0);
  assert.equal(click(".ss-listrow__actions"), 0);
});

test("已装行：格子里是对勾不是控件，点它照样推入", () => {
  const html = render(ListRow, { ...props, check: undefined, done: "已安装", onOpen: () => {} });
  assert.doesNotMatch(html, /is-control/);
  // 处理函数只排除带 is-control 的格子：已装行的格子里点到的不匹配它，落到点行上
  assert.equal(click(null, { check: undefined, done: "已安装" }), 1);
});

test("成员 → skill 介绍页那一行：带路径与已装位置，不编造安装数（0＝不知道）", () => {
  const row = memberRow(
    "anthropics/skills",
    { name: "docx", path: "skills/docx", description: null, installedIn: ["global"] },
    true,
  );
  assert.deepEqual(row, {
    name: "docx",
    repo: "anthropics/skills",
    path: "skills/docx",
    installs: 0,
    skillId: null,
    installedIn: ["global"],
    official: true,
  });
});
