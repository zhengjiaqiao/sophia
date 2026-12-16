/// 发现页的仓库卡、榜单行的读屏结构（#399；DESIGN-components「整张卡可点的入口卡」「榜单行」）：
/// 一颗透明的整卡 / 整行键（读屏名＝名字 + 来历）与 `安装` 键做兄弟元素，不把键套在可聚焦的卡里；
/// 合集读不到成员时别的原因也给 `再试一次`
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { render } from "./ui-render.ts";

const { RepoCard } = await import("../src/market/RepoCard.tsx");
const { RankRow } = await import("../src/market/RankRow.tsx");
const { DownloadFailure } = await import("../src/market/InstallParts.tsx");
const { rowLabel } = await import("../src/market/discoverView.ts");

const installKey = createElement("button", { type: "button", className: "k" }, "安装");

test("仓库卡：整卡键带名字 + 来历的读屏名，`安装` 键不在它里面，卡本身不可聚焦", () => {
  const html = render(RepoCard, {
    name: "anthropics/skills",
    action: installKey,
    desc: "Public repository for Agent Skills",
    avatar: null,
    lead: "官方 · 17 个 skill",
    heat: "31.2 万人安装过",
    label: rowLabel("anthropics/skills", "官方 · 17 个 skill · 31.2 万人安装过"),
    onOpen: () => {},
  });
  assert.match(
    html,
    /<button type="button" class="dsc-card__open" aria-label="anthropics\/skills，官方 · 17 个 skill · 31.2 万人安装过"><\/button>/,
  );
  // 整卡键是空的：`安装` 是它的兄弟，不是它的孩子
  assert.match(
    html,
    /<span class="dsc-card__action"><button type="button" class="k">安装<\/button><\/span>/,
  );
  assert.doesNotMatch(html, /tabindex|role="button"/);
});

test("榜单行：同样一颗整行键，动作列的键是兄弟", () => {
  const html = render(RankRow, {
    rank: 1,
    name: "anthropics/skills",
    figure: { value: "31.2 万", unit: "人安装过" },
    action: installKey,
    label: rowLabel("anthropics/skills", "官方 · 17 个 skill"),
    onOpen: () => {},
  });
  assert.match(
    html,
    /<button type="button" class="dsc-rank__open" aria-label="anthropics\/skills，官方 · 17 个 skill"><\/button>/,
  );
  assert.match(
    html,
    /<span class="dsc-rank__action"><button type="button" class="k">安装<\/button><\/span>/,
  );
  assert.doesNotMatch(html, /tabindex|role="button"/);
});

test("榜单行：标识接在来历文字后面且前面有 ` · `，来历文字先省略；没有标识不画分隔点", () => {
  const html = render(RankRow, {
    name: "Brave Search",
    meta: "Brave",
    badge: createElement("span", { className: "tag" }, "要填 API Key"),
    action: installKey,
    onOpen: () => {},
  });
  assert.match(
    html,
    /<span class="dsc-rank__lead">Brave<\/span><span class="dsc-rank__sep"> · <\/span><span class="dsc-rank__badge"><span class="tag">要填 API Key<\/span><\/span>/,
  );
  const bare = render(RankRow, { name: "x", meta: "Brave", onOpen: () => {} });
  assert.doesNotMatch(bare, /dsc-rank__sep|dsc-rank__badge/);
});

test("仓库卡：没有热度时不画热度和它前面的 ` · `，标识接在发布方后面且前面有 ` · `", () => {
  const html = render(RepoCard, {
    name: "Brave Search",
    action: installKey,
    avatar: null,
    lead: "Brave",
    badge: createElement("span", { className: "tag" }, "要填 API Key"),
    onOpen: () => {},
  });
  assert.doesNotMatch(html, /dsc-card__heat/);
  assert.match(
    html,
    /<span class="dsc-card__lead">Brave<\/span><span class="dsc-card__sep"> · <\/span><span class="dsc-card__badge"><span class="tag">要填 API Key<\/span><\/span>/,
  );
  // 既没热度也没标识：来历里只有发布方，没有分隔点
  const bare = render(RepoCard, {
    name: "x",
    action: installKey,
    avatar: null,
    lead: "Brave",
    onOpen: () => {},
  });
  assert.doesNotMatch(bare, /dsc-card__sep|dsc-card__heat|dsc-card__badge/);
});

test("榜单行：没有读数时不渲染读数格，行带 `--nofigure` 类", () => {
  const html = render(RankRow, {
    name: "brave-search",
    action: installKey,
    onOpen: () => {},
  });
  assert.doesNotMatch(html, /dsc-rank__figure|dsc-rank__value/);
  assert.match(html, /class="dsc-rank dsc-rank--bare dsc-rank--nofigure"/);
});

test("读屏名：没有来历时只读名字", () => {
  assert.equal(rowLabel("pdf", ""), "pdf");
});

test("合集读不到成员（不是网络那三类、也没有原文）：照样灰面板 + `再试一次`", () => {
  const failure = {
    message: "GitHub 上没有找到这个仓库或分支（或它不是公开的）",
    retryWithProxy: false,
    detail: null,
  };
  const html = render(DownloadFailure, {
    failure,
    className: "install-error",
    onRetry: () => {},
    alwaysRetry: true,
  });
  assert.match(html, /再试一次/);
  assert.doesNotMatch(html, /开着代理/);
  // 安装页（不给 alwaysRetry）照旧一行字、不给键（#335）
  const plain = render(DownloadFailure, { failure, className: "install-error", onRetry: () => {} });
  assert.doesNotMatch(plain, /再试一次/);
});

// 完整榜单页头右端的「近一周热门 | 总榜」（#419）
const { BoardSwitch } = await import("../src/market/BoardSwitch.tsx");
const { setLocale } = await import("../src/i18n.ts");

test("榜单切换：两组都有时画分段控件，当前组 aria-current，读屏名是「榜单」", () => {
  setLocale("zh-Hans");
  const board = { weekFull: [1], totalFull: [1] };
  const on = (week: boolean) => render(BoardSwitch, { board, week, onChange: () => {} });
  const current = (html: string) => /aria-current="page"[^>]*>(?:<[^>]*>)*([^<]+)/.exec(html)?.[1];
  assert.match(on(true), /aria-label="榜单"/);
  assert.equal(current(on(true)), "近一周热门");
  assert.equal(current(on(false)), "总榜");
  setLocale("en");
  assert.match(on(true), /aria-label="Leaderboards"/);
  setLocale("zh-Hans");
});

test("榜单切换：缺一组数据（随包快照没有近一周）不画控件", () => {
  const none = (board: { weekFull: number[] | null; totalFull: number[] | null } | null) =>
    render(BoardSwitch, { board, week: false, onChange: () => {} });
  assert.equal(none({ weekFull: null, totalFull: [1] }), "");
  assert.equal(none(null), "");
});
