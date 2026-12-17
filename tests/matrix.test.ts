import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { render } from "./ui-render.ts";
import { withCopy as withMcpCopy } from "./copy.ts";
import { withCopy as withMarketCopy } from "./copy.ts";
import { withCopy as withSkillsCopy } from "./copy.ts";
import { setLocale } from "../src/i18n.ts";

const { default: Matrix, PANEL_W, RowActionSlot } = await import("../src/Matrix.tsx");

const base = {
  columns: [
    {
      id: "cc",
      agentId: "claude-code",
      name: "Claude Code",
      count: 2,
      tip: "Claude Code · 2 个已加上",
    },
    {
      id: "cx",
      agentId: "codex",
      name: "Codex",
      count: 1,
      tip: "Codex · 1 个已加上",
      missing: true,
    },
  ],
  rows: [
    {
      key: "u|docx",
      name: "docx",
      origin: {
        id: "u",
        label: "通用仓库",
        path: "/h/.agents/skills/docx",
        onReveal: () => undefined,
      },
      cells: {
        cc: { dot: "linked" as const, clickable: true, tip: "从 Claude Code 移除" },
        cx: { dot: "missing" as const, clickable: true, tip: "加到 Codex" },
      },
    },
    {
      key: "w|pdf",
      name: "pdf",
      origin: { id: "w", label: "WeiboAP", path: "/w/skills/pdf", onReveal: () => undefined },
      cells: { cc: { dot: "own" as const, clickable: false, tip: "原件就在这儿" }, cx: null },
    },
  ],
  nameLabel: "名称",
  filterText: "",
  onFilterText: () => undefined,
  selected: new Set<string>(),
  onSelectionChange: () => undefined,
  onCell: () => undefined,
};

test("Matrix：通道条表头，没有来源列（#482 起 MCP 的配置文件也在抽屉里）、没有分组组头；列头名原样、结构线不用墨", () => {
  const html = render(Matrix, base);
  assert.match(html, /class="mx-grid mx-head"/);
  // 表里不画来源：Skills 的存放位置（#313 R26）、MCP 的配置文件（#482）都在行详情抽屉里
  assert.doesNotMatch(html, /mx-head__origin|mx-row__origin|class="mx-origin"|通用仓库|WeiboAP/);
  // 按来源分组已撤销（退役行为）：没有组头、没有组头上的规则开关
  assert.doesNotMatch(html, /mx-group|以后新出现的/);
  // 目录还不存在的列：图标外一圈虚线；计数照写（#612：原来留空，一列写 0、一列不写）
  assert.match(html, /mx-colbtn is-missing"[^]*?<span class="mx-colbtn__count">1<\/span>/);
  // 列头只画标志 + 计数，不写名字（#468）：全名在提示框与读屏名里
  assert.doesNotMatch(html, /mx-colbtn__name/);
  assert.match(html, /aria-label="Claude Code · 2 个已加上，按这一列排序"/);
  // 列宽（#494 列宽 ③）：勾选 34 + 名称（量不到内容时 246，余量先加给它、至多 +80）+ agent 列（44 起均分余量、至多 64）
  assert.match(html, /grid-template-columns:34px 326px 64px 64px/);
  // 面板最窄 776（浮起的提示小窗夹在它里面）；列头与表身按表格宽 488，行线、行带不延伸进右边的空白
  assert.match(html, /class="mx-panel" style="width:776px"/);
  assert.match(html, /class="mx-headwrap" style="width:488px;top:/);
  assert.match(html, /class="mx-body" style="width:488px"/);
  assert.match(html, /class="mx-grid mx-row" style="grid-template-columns:34px 326px 64px 64px"/);
  // V4：没有 2px 墨线，没有列带（D23）
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /2px solid var\(--ink\)|mx-band/);
  assert.doesNotMatch(css, /cursor: pointer|dotted/);
  // 默认名称升序
  assert.ok(html.indexOf(">docx<") < html.indexOf(">pdf<"));
  // 行内忙碌指示 + 句子属于退役行为：批量时格子同时变、不在行里转
  assert.doesNotMatch(html, /mx-busy|正在开启/);
});

/// DESIGN「MCP 格子只有两种：● 有、○ 没有」：● 读「已加上」，不说「软链接」也不说「原件 / 副本」
test("MCP 格的读屏名：●＝已加上，不说软链、原件、副本（这两个域共用一张表，词不能照抄 skill 的）", () => {
  const mcpProps = {
    ...base,
    dotWords: "mcp" as const,
    rows: [
      {
        ...base.rows[0],
        cells: {
          cc: { dot: "linked" as const, clickable: true, tip: "从 Claude Code 删除…" },
          cx: { dot: "missing" as const, clickable: true, tip: "加到 Codex" },
        },
      },
      {
        ...base.rows[1],
        cells: {
          cc: { dot: "linked" as const, clickable: true, tip: "从 Claude Code 删除…" },
          cx: null,
        },
      },
    ],
  };
  const html = render(Matrix, mcpProps);
  assert.doesNotMatch(html, /aria-label="[^"]*(软链|原件|副本)/);
  assert.match(html, /aria-label="docx · Claude Code：已加上。从 Claude Code 删除…"/);
  assert.match(html, /aria-label="pdf · Claude Code：已加上。从 Claude Code 删除…"/);
});

test("skill 格的读屏名不受 MCP 影响：linked 仍是「已加上 · 软链接」，own 仍是「已加上 · 原件」", () => {
  const html = render(Matrix, base);
  assert.match(html, /aria-label="docx · Claude Code：已加上 · 软链接。从 Claude Code 移除"/);
  assert.match(html, /aria-label="pdf · Claude Code：已加上 · 原件。原件就在这儿"/);
});

// #488 审查：引导气泡兼任单格提示条的那一次，status 区要一直在（没有气泡时也挂着、没有字），句子后来才填进去，读屏才读
test("Matrix：引导气泡的 status 区一直挂着；给了 coach 才有句子与「知道了」，例行提示条那一窗不出", () => {
  const idle = render(Matrix, base);
  assert.match(idle, /<div class="ss-coach-live" role="status"><\/div>/);
  const noop = () => {};
  const html = render(Matrix, {
    ...base,
    cellToast: {
      id: 1,
      rowKey: base.rows[0].key,
      columnId: "cx",
      node: "在 Codex 里建了一个软链接",
      coach: { dismiss: noop, placed: noop, missed: noop },
    },
  });
  assert.match(
    html,
    /class="ss-coach-live" role="status"><div class="ss-coach"[^]*在 Codex 里建了一个软链接[^]*>知道了</,
  );
  assert.doesNotMatch(html, /ss-floattoast/);
});

test("Matrix：当前排序依据列常显 ↑（默认名称升序也显示），其余列不画", () => {
  const html = render(Matrix, base);
  assert.equal((html.match(/class="mx-sort is-active"/g) ?? []).length, 1);
  // 图形是词表里的 IconSortArrow（页面不自画 SVG），读屏名挂在外层
  assert.match(html, /名称<span class="mx-sort is-active" role="img" aria-label="升序"><svg /);
});

test("Matrix：列头只排序——没有 ▾ 下拉、没有规则入口", () => {
  const html = render(Matrix, base);
  // 列头下拉（规则开关、目标图标、AgentKey 弹层、按位置筛选）属于已退役的行为
  assert.doesNotMatch(html, /aria-haspopup|以后新出现的|role="switch"|ss-agentkey/);
  assert.match(html, /class="mx-head__name"><button type="button" class="mx-headbtn">名称/);
});

test("Matrix：选择行（D4）——表头下一条，用表格同一套列：已选 N 个 + 取消 + 所有 agent 键 ｜ 每个 agent 列正下方一点", () => {
  const noop = () => undefined;
  const html = render(Matrix, {
    ...base,
    selected: new Set(["u|docx"]),
    allAgents: {
      checked: false,
      label: "加到 Claude Code、Codex",
      keyFace: "全部加上",
      tip: "加到 Claude Code、Codex",
      onToggle: noop,
    },
    columnChecks: {
      cc: {
        checked: true,
        label: "选中的都从 Claude Code 移除",
        tip: "从 Claude Code 移除",
        onToggle: noop,
      },
      cx: {
        checked: false,
        label: "选中的都加到 Codex",
        tip: "加到 Codex",
        disabledReason: "这几个都无法写入",
        onToggle: noop,
      },
    },
  });
  // 选择行在列头里（吸在列头下），同一套列
  const head = html.slice(html.indexOf('class="mx-headwrap"'), html.indexOf('class="mx-body"'));
  assert.match(
    head,
    /class="mx-grid mx-selrow" style="grid-template-columns:34px 326px 64px 64px"/,
  );
  assert.match(head, /class="mx-selcount">已选 1 个</);
  // `取消` 是默认键紧凑（浅键只给离开 Sophia 的动作）
  assert.match(head, /class="ss-btn ss-btn--compact"[^>]*>取消</);
  // 所有 agent：`取消` 旁边一颗紧凑默认键（2026-09-30，原来借住在来源列的一个点）；键上只写 `全部加上`、
  // 不画图标（2026-11-12 #622），读屏名写全名字
  assert.match(
    head,
    /class="mx-selrow__name">[\s\S]*?>取消<\/button>[\s\S]*?data-key="all"[\s\S]*?aria-label="加到 Claude Code、Codex"[^>]*>全部加上<\/button>/,
  );
  assert.doesNotMatch(head, /所有 agent/);
  assert.doesNotMatch(head, /mx-selrow__all/);
  // 每个 agent 列正下方一点：● linked / ○ missing，与格子同一套，悬停出光晕
  assert.match(
    head,
    /aria-label="选中的都从 Claude Code 移除"[^>]*>[\s\S]*?data-dot="linked" data-hoverable=""/,
  );
  // 没有可改的格子：点 ink-faint，读屏带原因；按下当即说明原因（explain 包层），能点的按下即收起
  assert.match(
    head,
    /<span class="ss-tipwrap is-explain"><button type="button" class="ss-dot-btn mx-seldot is-disabled" aria-label="选中的都加到 Codex：这几个都无法写入"/,
  );
  assert.match(
    head,
    /<span class="ss-tipwrap"><button type="button" class="ss-dot-btn mx-seldot" aria-label="选中的都从 Claude Code 移除"/,
  );
  // 选择行里不写 agent 名（点就在自己的列里）；列头不出任何选择控件
  assert.doesNotMatch(html, /mx-agentitem|mx-colcheck|选中的都加到 Claude Code/);
  // 名称列头左边的「全选」框是选行用的，照旧半选；选择行复选列空着（同一件事不放两个框）
  assert.match(html, /aria-checked="mixed" aria-label="全选"/);
  assert.equal((head.match(/aria-label="全选"/g) ?? []).length, 1);
  // 没有顶替工具行的选择条
  assert.doesNotMatch(html, /mx-toolbar/);
});

test("第三批 5A：选择行的左段横跨名称 + 生效范围（#482 起没有来源列），不再空着一格；各 agent 列下的点仍在自己的列里", () => {
  const selRow = (markup: string) =>
    markup.slice(markup.indexOf('class="mx-grid mx-selrow"'), markup.indexOf('class="mx-body"'));
  const one = selRow(render(Matrix, { ...base, selected: new Set(["u|docx"]) }));
  // 复选列那一格照旧空着（全选框就在正上方）；生效范围不再占一个空格
  assert.equal((one.match(/<div><\/div>/g) ?? []).length, 1);
  assert.doesNotMatch(one, /data-place/);
  assert.equal((one.match(/class="mx-selrow__col"/g) ?? []).length, base.columns.length);
  const rows = [
    { ...base.rows[0], key: "global|u|docx", place: "用户级" },
    { ...base.rows[0], key: "project:/p/CardBox|u|docx", place: "CardBox" },
  ];
  const many = selRow(
    render(Matrix, { ...base, rows, placeLabel: "位置", selected: new Set(["global|u|docx"]) }),
  );
  assert.match(many, /^class="mx-grid mx-selrow" style="[^"]*" data-place=""/);
  assert.equal((many.match(/<div><\/div>/g) ?? []).length, 1);
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.match(css, /\.mx-selrow__name \{[^}]*grid-column: span 1;/);
  assert.match(css, /\.mx-selrow\[data-place\] \.mx-selrow__name \{\s*grid-column: span 2;/);
});

/// DESIGN「MCP 格子只有两种」选择行：全有时的点与格子同形，画纯实心 ●（MCP 没有软链接，不挖链环）
test("Matrix：MCP 选择行全有时画 ●（2026-09-30 起，原来画 ⦿）", () => {
  const noop = () => undefined;
  const html = render(Matrix, {
    ...base,
    dotWords: "mcp" as const,
    selected: new Set(["u|docx"]),
    allAgents: {
      checked: true,
      label: "从 Claude Code 删除",
      keyFace: "全部删除",
      tip: "",
      onToggle: noop,
    },
    columnChecks: {
      cc: { checked: true, label: "选中的都从 Claude Code 删除", tip: "", onToggle: noop },
    },
  });
  const head = html.slice(html.indexOf('class="mx-headwrap"'), html.indexOf('class="mx-body"'));
  assert.match(head, /aria-label="选中的都从 Claude Code 删除"[^>]*>[\s\S]*?data-dot="linked"/);
  // 全都有：键翻成 `全部删除`（#622：只写字），读屏名照旧写全名字
  assert.match(head, /aria-label="从 Claude Code 删除"[^>]*>全部删除<\/button>/);
  assert.doesNotMatch(head, /data-dot="own"/);
});

test("clampFocus：筛选让行变少、列数变了之后，焦点格夹回最近的有效格；表为空时不设", async () => {
  const { clampFocus } = await import("../src/Matrix.tsx");
  // 原来停在第 10 行，筛选后只剩 3 行：夹到最后一行，列不变
  assert.deepEqual(clampFocus({ r: 9, c: 1 }, 3, 4), { r: 2, c: 1 });
  // 列从 6 减到 4
  assert.deepEqual(clampFocus({ r: 0, c: 5 }, 3, 4), { r: 0, c: 3 });
  // 还在范围里的不动
  assert.deepEqual(clampFocus({ r: 1, c: 2 }, 3, 4), { r: 1, c: 2 });
  // 表为空：没有格可夹
  assert.equal(clampFocus({ r: 2, c: 1 }, 0, 4), null);
  assert.equal(clampFocus({ r: 2, c: 1 }, 3, 0), null);
});

test("Matrix：表里总有一个 tabIndex=0 的格，Tab 键进得来", () => {
  const html = render(Matrix, base);
  assert.equal((html.match(/data-cell="[^"]*" tabindex="0"/g) ?? []).length, 1);
});

test("Matrix：名称列头带总数，没有来源筛选片", () => {
  const html = render(Matrix, { ...base, nameCount: 12 });
  assert.match(html, /名称<span class="mx-namecount">12<\/span>/);
  // 没有来源筛选片
  assert.doesNotMatch(html, /ss-chip/);
});

test("Matrix：R9 去掉了按来源筛选——不再认 `sources` prop、不再有来源筛选片；`bar` 是一个通用插槽，调用方放什么就画什么", () => {
  const html = render(Matrix, {
    ...base,
    bar: createElement("span", { className: "probe-bar" }, "项目筛选片"),
  });
  assert.match(html, /class="mx-bar"[^>]*><span class="probe-bar">项目筛选片/);
  assert.doesNotMatch(html, /ss-chiprow|ss-chip|mx-sourcechip|按来源筛选/);
  const src = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /SourceChip|pickOrigin|\bsources\?:/);
  // 没给 bar 时这一块没有内容（只留 Matrix.css 的上下距）
  assert.match(render(Matrix, base), /<div class="mx-bar"[^>]*><\/div>/);
});

test("提示条放哪（2026-09-30）：触发它的键还在就锚在键下；键随页面滑走了就去底部居中——加完来源、装完、更新完一致", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  // 加完文件夹（#638）：`+ 文件夹` 一直在存放位置页的页面头上，提示条锚在它下面；表格没有 barToast
  assert.doesNotMatch(read("../src/Matrix.tsx"), /barToast|addKeyAnchor/);
  assert.match(
    read("../src/pages/SkillSourcesPage.tsx"),
    /<FloatingToast[^>]*align="end"[^>]*anchor=\{\(\) => rectOf\(addRef\.current!\)\}/,
  );
  assert.doesNotMatch(read("../src/SkillsTab.tsx"), /AddSourcePage|AddedToast/);
  assert.doesNotMatch(read("../src/McpTab.tsx"), /AddSourcePage|AddedToast/);
  // 行里 `更新` 不成：那一句与 `更新` 键同在一个包层里（FloatingToast 默认锚在包层上），不再锚整行
  assert.match(
    withMarketCopy(read("../src/market/UpdateRow.tsx")),
    /<span className="update-key">[\s\S]*?更新[\s\S]*?<FloatingToast key=\{noticeAt\} align="start">[\s\S]*?<\/span>/,
  );
  // 「有新版本」条里更新不成：锚在被按的那颗键（提示条的公开钩子 data-hint-action），不认内部类。
  // #605：键随个数换字（1 个 `更新`、几个 `全部更新`），没更新成时按的是 `再试一次`
  const strip = withMarketCopy(read("../src/market/UpdateStrip.tsx"));
  assert.match(strip, /const anchorLabel = failing \? t\("再试一次"\) : keys\.update;/);
  assert.match(strip, /querySelector\(\s*`\[data-hint-action="\$\{anchorLabel\}"\]`,?\s*\)/);
  assert.doesNotMatch(strip, /ss-hint/);
});

test("行详情是抽屉：名称格只放「名字 ×2 ›」——拉手在名字与记号之后（不占拉手列），记号是纯文字、点它拉开抽屉，行内动作在抽屉里；行带悬停钩子；抽屉左沿对齐名字、不跨进 agent 列", () => {
  const html = render(Matrix, {
    ...base,
    rows: [
      {
        ...base.rows[0],
        mark: createElement("span", { className: "probe-mark" }, "×2"),
        detail: createElement("span", { className: "probe-detail" }, "描述"),
      },
      base.rows[1],
    ],
  });
  const row = html.slice(html.indexOf('data-row="u|docx"'), html.indexOf('data-row="w|pdf"'));
  // 行元素挂勾选框与拉手的行悬停钩子（组件层 ui.css）
  assert.match(html, /data-row="u\|docx" data-checkrow="" data-drawer-row=""/);
  // 顺序（也是读屏与 Tab 顺序）：名字 → ×2 → 拉手；名称格里没有别的（行内键、悬停出的动作都挪进了抽屉，
  // 名字不被键挤成省略号）
  const at = (needle: string) => row.indexOf(needle);
  assert.ok(at(">docx<") < at("probe-mark"));
  assert.ok(at("probe-mark") < at("ss-drawerhandle"));
  assert.match(row, /<span class="mx-handle"><button type="button" class="ss-drawerhandle"/);
  assert.doesNotMatch(row, /class="mx-row__name"><span class="mx-handle">/);
  const nameCell = row.slice(at('class="mx-row__name"'), at('class="mx-cell"'));
  assert.doesNotMatch(nameCell, /ss-btn|mx-extra/);
  // 记号包在 mx-mark 里（点它与点名字一样拉开抽屉）
  assert.match(nameCell, /class="mx-mark"><span class="probe-mark">×2<\/span><\/span>/);
  const src = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  assert.match(
    src,
    /className="mx-mark"\s*onClick=\{row\.detail !== undefined \? \(\) => toggleDetail\(row\.key\) : undefined\}/,
  );
  // 行视图不再有行内键、悬停动作与第二格抽屉：差异、只留这份都进这一行的抽屉，一次只开一格
  assert.doesNotMatch(
    src,
    /\bkeys\?: ReactNode|\bextra\?: ReactNode|\bpanel\?: ReactNode|PanelDrawer|onClosePanels/,
  );
  assert.match(row, /class="ss-drawerhandle" aria-label="docx 的详情" aria-expanded="false"/);
  // 收着：抽屉外层在（第一次拉开也有动效），内容还没挂
  assert.match(row, /class="ss-drawer"[^>]*inert=""/);
  assert.doesNotMatch(row, /probe-detail/);
  // 旧的 ▸ / ▾ 展开记号与平的展开区都不在位置页上了
  assert.doesNotMatch(html, /mx-disclosure|mx-namebtn|mx-detail__body/);
  // 没有详情的行没有拉手，也不占位（名字左沿紧贴复选框，各行对齐）
  const pdf = html.slice(html.indexOf('data-row="w|pdf"'));
  assert.doesNotMatch(pdf, /ss-drawerhandle|mx-handle/);
  // 抽屉左沿对齐名字（复选列 34 之后）、右沿让出 agent 列；没有拉手列
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /handle-col/);
  assert.match(css, /\.mx-handle \{[^}]*width: 18px;/);
  // 让位交给 Drawer 的 inset（页面不再覆盖抽屉的内部类）
  assert.doesNotMatch(css, /\.ss-drawer/);
  assert.match(
    src,
    /inset=\{\{\s*start: CHECK_W,\s*end: row\.detailWide \? WIDE_DETAIL_END : agentsW,\s*\}\}/,
  );
  assert.doesNotMatch(src, /HANDLE_W/);
  assert.match(html, /class="mx-body"/);
  // 位置页里自己的勾选框悬停覆盖删掉，改用组件层的行悬停钩子
  assert.doesNotMatch(css, /\.mx-row:hover \.ss-checkbox/);
});

test("名称格只放名字与记号：MCP 几份不一样行上不标（#591）、抽屉里也不提示（#598）；skill 的 `只留这份` 在抽屉里", async () => {
  const tab = withMcpCopy(readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8"));
  assert.doesNotMatch(tab, /\{count\} 份不一样|diffTip|differingCopies/);
  assert.doesNotMatch(tab, /toggleDiff|openDiffs|panel:|onClosePanels/);
  // #598：几份不一样抽屉里也不提示（没有那段话与「都改成 X 的」）；MCP 的抽屉与 skill 同宽（#591，不再铺到最后一列）
  assert.doesNotMatch(tab, /McpDifferSection|McpKeepConfirm|keepMcpCopy/);
  assert.doesNotMatch(tab, /detailWide/);
  // 宽抽屉由行视图说（detailWide），右沿只让出尾列：让位走 Drawer 的 inset
  const mx = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  assert.match(mx, /end: row\.detailWide \? WIDE_DETAIL_END : agentsW/);
  // skill：`只留X那份` 在抽屉里那段话下面（SkillDetail 的 copies，同 MCP 两处都有），
  // 名称格里没有；确认框锚在按下的那颗键下
  const dv = withSkillsCopy(
    readFileSync(new URL("../src/DomainView.tsx", import.meta.url), "utf8"),
  );
  assert.doesNotMatch(dv, /\bextra:|extraPinned|DupExtra/);
  assert.match(dv, /copies=\{\s*table === null \? undefined : \(\s*<SkillDupChoice/);
  assert.match(dv, /\{copies \?\? null\}/);
  // 右键菜单里的「只留这份…」快捷路保留
  assert.match(dv, /label: t\("只留这份…"\)/);
});

test("`⌘` 点行加选、名字上按空格加选（键盘焦点在行上）；点行其余地方不勾选", () => {
  const src = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  // ⌘ 点行：捕获阶段拦下（不再执行格子自己的动作），只切这一行的勾选
  assert.match(
    src,
    /onClickCapture=\{\(e\) => \{\s*if \(!\(e\.metaKey \|\| e\.ctrlKey\)\) return;\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*if \(!selectable\) return;\s*shift\.current = false;\s*toggleRow\(row\);/,
  );
  // 名字是这一行的键盘落点：空格加选、回车拉开抽屉
  assert.match(
    src,
    /if \(e\.key === " "\) \{\s*e\.preventDefault\(\);\s*if \(!selectable\) return;/,
  );
  const html = render(Matrix, base);
  assert.match(
    html,
    /class="mx-name" role="button" data-cell="0:-1" tabindex="-1" aria-label="docx：空格勾选"/,
  );
});

test("新手提示条的插槽：来源筛选下、表头上；空态上方不再有（#612）", () => {
  const hint = createElement("span", { className: "probe-hint" }, "第一次用");
  const html = render(Matrix, { ...base, hint });
  assert.ok(html.indexOf("probe-hint") > html.indexOf('class="mx-bar"'));
  assert.ok(html.indexOf("probe-hint") < html.indexOf('class="mx-panel"'));
  const empty = render(Matrix, {
    ...base,
    rows: [],
    empty: createElement("span", { className: "probe-empty" }, "还没有 skill"),
    hint,
  });
  assert.match(empty, /class="mx-empty"><span class="probe-empty">/);
  // 一行都没有时调用方可以连表头也不画（#612）：只剩空态；有行时照画
  assert.match(empty, /class="mx-grid mx-head"/, "没说不要表头时照画（筛出来的空）");
  const bare = render(Matrix, { ...base, rows: [], bareEmpty: true, empty: "x" });
  assert.doesNotMatch(bare, /mx-headwrap|mx-head"|mx-colbtn/);
  assert.match(bare, /class="mx-empty">x</);
  assert.match(render(Matrix, { ...base, bareEmpty: true }), /class="mx-grid mx-head"/);
  // 没给就不占位
  assert.doesNotMatch(render(Matrix, base), /mx-hint/);
  // 提示条开着：来源筛选的下内边距让成 16——认灰面板（进出用法）的公开钩子 data-hint，
  // 提示条不带上外距（flush），页面不碰提示条的内部类，也不再拿负外距去抵
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.mx:has\(> \.mx-hint > \[data-hint="open"\]\) > \.mx-bar \{\s*padding-bottom: var\(--space-md\);/,
  );
  assert.doesNotMatch(css, /\.ss-hint|\.ss-noticepanel|is-hinting|margin-top: calc\(-1/);
  const tabs = readFileSync(new URL("../src/SkillsTab.tsx", import.meta.url), "utf8");
  assert.match(
    tabs,
    // 首次扫描那条与表格上方别的提示排一个队（#418）：展开哪一条归 useNoticeQueue
    /<NoticePanel\s+scope="section"\s+mark=\{false\}\s+\{\.\.\.slot\}[\s\S]*?onClose=\{skillsHint\.dismiss\}\s+flush\s/,
  );
});

test("点了做不了的格子：只当即说明（提示框立即出现、停约 3 秒），不交给调用方改数据", async () => {
  const { cellPress, PINNED_TIP_MS } = await import("../src/Matrix.tsx");
  assert.equal(cellPress({ clickable: false }), "explain");
  assert.equal(cellPress({ clickable: true }), "act");
  assert.equal(PINNED_TIP_MS, 3000);
  // 做不了的格子仍是可聚焦、可按的按钮（空格同样触发），不是被禁用的死控件
  const html = render(Matrix, {
    ...base,
    rows: [
      {
        ...base.rows[0],
        cells: {
          cc: {
            dot: "blocked" as const,
            clickable: false,
            tip: "Claude Code 里已有一个同名的 docx",
          },
          cx: { dot: "missing" as const, clickable: true, tip: "加到 Codex" },
        },
      },
    ],
  });
  assert.match(html, /<button type="button" class="ss-dot-btn mx-cellbtn is-inert"/);
  assert.doesNotMatch(html, /mx-cellbtn is-inert"[^>]*disabled/);
});

test("做不了的格子的说明：为什么 + 去哪做", async () => {
  const { blockedTipOf } = await import("../src/cellTip.ts");
  assert.equal(
    blockedTipOf("duplicate", "Cursor", "docx", ""),
    "Cursor 里已有一个同名的 docx，不是这一份",
  );
  // 同名占位（⊘，D22）：占着这一格的是表格里另一行的来源时说出它，并指到这一行上的「只留这份」
  assert.equal(
    blockedTipOf("foreign", "Claude Code", "defuddle", "", "WeiboAP"),
    "Claude Code 里已有 WeiboAP 那份同名的 defuddle · 拉开这一行只留一份",
  );
  // 整个文件夹是软链接：沿用 cellState 的原因
  assert.equal(blockedTipOf("wholeLinked", "Cursor", "docx", "原句"), "原句");
});

test("批量写入：格子同时变、不依次点亮；只锁按下的那一项，过了 0.3 秒门槛才在它旁出忙碌指示 + 一句", async () => {
  const { BUSY_DELAY_MS } = await import("../src/ui/Spinner.tsx");
  const { batchBusyText } = await import("../src/toastText.ts");
  // 全应用一个门槛（取代原来批量专用的 500ms 与各处的零延迟）
  assert.equal(BUSY_DELAY_MS, 300);
  assert.equal(batchBusyText("link", "Codex"), "正在加到 Codex");
  assert.equal(batchBusyText("unlink", "Codex"), "正在从 Codex 移除");
  assert.equal(batchBusyText("write", "Cursor"), "正在加到 Cursor");
  const noop = () => undefined;
  const check = (label: string) => ({ checked: false, label, tip: label, onToggle: noop });
  const props = {
    ...base,
    selected: new Set(["u|docx"]),
    allAgents: check("选中的都加到所有 agent"),
    columnChecks: { cc: check("选中的都加到 Claude Code"), cx: check("选中的都加到 Codex") },
  };
  assert.doesNotMatch(render(Matrix, props), /mx-keybusy|is-locked/);
  // 刚按下（首帧，还没过门槛）：只有按下的那一项锁住，不出忙碌指示、不变淡；别的项照常能按
  const pressed = render(Matrix, { ...props, keyBusy: { keyId: "cx", label: "正在加到 Codex" } });
  assert.doesNotMatch(pressed, /mx-selbusy/);
  assert.doesNotMatch(pressed, /is-dim/);
  const locked = '<span class="ss-busyslot-dim is-locked" aria-busy="true">';
  assert.equal(pressed.split(locked).length - 1, 1);
  // 锁住的是 Codex 那一列的点
  const lock = pressed.indexOf(locked);
  assert.ok(lock > pressed.indexOf('aria-label="选中的都加到 Claude Code"'));
  assert.ok(pressed.indexOf('aria-label="选中的都加到 Codex"') > lock);
  // 过了门槛之后：被按的点原位换成辐条、`已选 N 个` 后接一句——只在门槛之后（经 useBusyShown 把关）
  const src = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  assert.match(src, /busy=\{busyShown && busyKey === col\.id\}/);
  assert.match(src, /busyShown && keyBusy \? \(\s*<span className="mx-selbusy"/);
});

test("单格的结果：浮在被点那一格正下方（成功与失败同一个位置），不挂进行里，不重复名字，不带撤销，一次只一条", async () => {
  const { Toast } = await import("../src/ui/Toast.tsx");
  const { toastFor } = await import("../src/toastText.ts");
  const text = toastFor("link", {
    done: [{ name: "docx", agent: { id: "codex", name: "Codex" } }],
    omitNames: true,
  });
  const node = createElement(Toast, { ...text });
  // 没有就不占位
  assert.doesNotMatch(render(Matrix, base), /ss-floattoast/);
  const html = render(Matrix, {
    ...base,
    cellToast: { id: 1, rowKey: "u|docx", columnId: "cx", node },
  });
  // 只一条；锚点按格的 data-col 找，所以格上要有它
  assert.equal((html.match(/class="ss-floattoast"/g) ?? []).length, 1);
  assert.match(html, /<div data-col="cx" data-cellkey="[^"]*" class="mx-cell"/);
  // 浮在表的最外层（行、格之后），不在行里：悬停它不会被当成悬停那一格
  const at = html.indexOf('class="ss-floattoast"');
  assert.ok(at > html.indexOf('data-row="w|pdf"'));
  const line = html.slice(at);
  // `✓ 加到 [Codex]`：造句复用 toastFor（省名字），成功是白窗；不重复 skill 名、不带撤销
  assert.match(line, /ss-toast--routine[\s\S]*?加到/);
  assert.doesNotMatch(line, /撤销/);
  assert.doesNotMatch(line, /docx/);
  // 同一格失败时只出失败那一窗（一次只一条，失败优先），原因是整句；锚在格下，同成功是轻量一行（2026-10-04）
  const failed = render(Matrix, {
    ...base,
    cellToast: { id: 1, rowKey: "u|docx", columnId: "cx", node },
    cellNotice: { rowKey: "u|docx", columnId: "cx", text: "无法写入 Codex 的 skills 目录" },
  });
  assert.equal((failed.match(/class="ss-floattoast"/g) ?? []).length, 1);
  assert.match(failed, /ss-toast--routine" data-kind="cannot" role="alert"/);
  assert.match(failed, /class="ss-toast__message">无法写入 Codex 的 skills 目录</);
  // 写 MCP 没写成（spec 2026-10-04-local-diagnostics R12）：整句 `context7 加到 [Codex] 失败 · 原因`，
  // 第二行是写的那个文件；提示条里不放详情
  const mcp = render(Matrix, {
    ...base,
    cellNotice: {
      rowKey: "u|docx",
      columnId: "cx",
      text: "没有写入权限，没动",
      failure: {
        sentence: "toast.line.cannot.write",
        names: ["context7"],
        agents: [{ id: "codex", name: "Codex" }],
        reason: "没有写入权限，没动",
        stats: "~/.codex/config.toml",
      },
    },
  });
  assert.match(mcp, /data-kind="cannot"/);
  assert.match(mcp, /context7[^]*加到[^]*失败[^]*没有写入权限，没动/);
  assert.match(mcp, />~\/\.codex\/config\.toml</);
  assert.doesNotMatch(mcp, />详情</);
  // 旧的行内一行与格下小黑窗的样式已撤
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.doesNotMatch(
    css,
    /mx-celltoast|mx-cellnotice|mx-rowtoast|mx-keytoast|mx-bartoast|mx-globaltoast/,
  );
});

test("批量忙碌锁：只锁按下的那一项、不变淡；过了 0.3 秒门槛（与忙碌指示同一时刻）才变淡——走 BusySlot 的 dim 形态", () => {
  const noop = () => undefined;
  const check = (label: string) => ({ checked: false, label, tip: label, onToggle: noop });
  // 刚开始忙（首帧，计时器还没到点）：按下的「所有 agent」锁住但不淡，其余两项不锁
  const html = render(Matrix, {
    ...base,
    keyBusy: { keyId: "all", label: "正在加到 所有 agent" },
    selected: new Set(["u|docx"]),
    allAgents: check("选中的都加到所有 agent"),
    columnChecks: { cc: check("选中的都加到 Claude Code"), cx: check("选中的都加到 Codex") },
  });
  assert.equal((html.match(/class="ss-busyslot-dim is-locked"/g) ?? []).length, 1);
  assert.equal((html.match(/class="ss-busyslot-dim"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /is-dim|ss-busy"/);
  // 门槛与变淡归组件：页面不再自己组合锁 / 淡的类
  const src = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /busyLockClass|mx-locked|"ss-busy"/);
  assert.match(src, /<BusySlot mode="dim" busy=\{busyKey === col\.id\}/);
});

test("格子提示框走 Tooltip 的受控写法：表自己数何时出（700ms / 按下钉出），快捷键 · 空格 只在键盘焦点唤起时写", () => {
  const src = withSkillsCopy(readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8"));
  // 不再手拼提示框的内部类
  assert.doesNotMatch(src, /ss-tip/);
  assert.match(
    src,
    // 提示框一行动词；只在给了 tipDetail（落到哪一处说不清时）或路径 tipPath（#487）时多一行次字
    /<Tooltip\s+content=\{\s+view\.tipDetail \|\| view\.tipPath \? \([^]*?<span className="mx-tipdetail">\s*\{view\.tipPath \? view\.tipPath\.node : view\.tipDetail\}\s*<\/span>[^]*?\) : \(\s+view\.tip\s+\)\s+\}\s+context="table"\s+open=\{tip === key\}\s+ceiling\s+placement=\{r === 0 \? "bottom" : "top"\}\s+shortcut=\{view\.clickable \? t\("空格"\) : undefined\}/,
  );
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.ss-tip/);
  // 表格格子：受控时悬停不触发组件自己的计时——格子上的提示框只在表说开时出
  const html = render(Matrix, base);
  assert.doesNotMatch(html, /class="ss-tip[^"]*is-open/);
});

test("Skills 与 MCP 同一个面板宽度：最窄 776（34 + 246 + 144 + 4 × 88），随窗口变宽到 --panel-w；页面头、来源筛选与表格同一条右沿", () => {
  assert.equal(PANEL_W, 776);
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  // 页面头（壳渲染）在位置页里限宽到同一条右沿，并与来源片、列头一起吸顶：壳自己定（App.css）
  const shell = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");
  // 页面头内容宽同面板（随窗口到 --panel-w）、左右沿不动；底色向两侧各多铺 8（负外距 + 同宽内边距），盖住滚过去的键投影
  assert.match(
    shell,
    /\.page-head--location \{[^}]*position: sticky;[^}]*max-width: calc\(var\(--panel-w\) \+ 2 \* var\(--space-xs\)\);[^}]*margin: 0 calc\(-1 \* var\(--space-xs\)\);[^}]*padding: 15px var\(--space-xs\) 0;/,
  );
  assert.doesNotMatch(css, /\.page-head/, "Matrix.css 不改壳的页面头");
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /<PageHead\s+location\s/);
  assert.match(css, /\.mx-bar \{[^}]*position: sticky;[^}]*width: var\(--mx-w, 776px\);/);
  const tokens = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");
  assert.match(tokens, /--panel-w: 1200px;/);
});

/// DESIGN「表格 › agent 列头」（#494 列头 B′）：每列标志 + 计数两排，同品牌几列在标志右下角挂一枚 11px、线宽 1.0 的角标，
/// 不写小字；各列等宽（`matrixLayout` 均分），格宽写在每一格上（`--mx-col-w`）
test("#494 列头 B′：同品牌几列标志右下角挂 11px 角标、不写小字；单列品牌不挂；各列等宽", () => {
  const claude = { id: "claude", agentId: "claude-code", name: "Claude" };
  const kimi = { id: "kimi", agentId: "kimi-cli", name: "Kimi" };
  const columns = [
    {
      id: "claude-code",
      agentId: "claude-code",
      badge: "terminal" as const,
      group: claude,
    },
    {
      id: "trae",
      agentId: "trae",
      badge: "globe" as const,
      group: { id: "trae", agentId: "trae", name: "Trae" },
    },
    {
      id: "claude-desktop",
      agentId: "claude-desktop",
      badge: "monitor" as const,
      group: claude,
    },
    {
      id: "kimi-cli",
      agentId: "kimi-cli",
      badge: "terminal" as const,
      group: kimi,
    },
    {
      id: "kimi-desktop",
      agentId: "kimi-desktop",
      badge: "monitor" as const,
      group: kimi,
    },
    { id: "workbuddy", agentId: "workbuddy" },
    { id: "github-copilot", agentId: "github-copilot" },
    { id: "deepseek-harness", agentId: "deepseek-harness" },
  ];
  const html = render(Matrix, {
    ...base,
    placeLabel: "位置",
    columns: columns.map((c) => ({ ...c, name: c.id, count: 0, tip: c.id })),
    rows: [],
  });
  // 5 枚角标，挂在标志框里（绝对定位、不占宽）；单列品牌没有
  assert.equal(html.match(/class="mx-colbtn__badge"/g)?.length, 5);
  assert.match(html, /<svg class="mx-colbtn__badge" width="11" height="11" viewBox="0 0 24 24"/);
  assert.doesNotMatch(html, /mx-colbtn__scope|mx-colbtn__slot/);
  // 面板 776（服务端渲染没量到窗口）、8 列：名称列量不到内容按 246，生效范围按列名（服务端每字估 8：16 + 箭头 15）；
  // 余量先给名称列（+80 到 326），剩下 33 均分给 8 列（每列 +4），零头留右边
  assert.match(
    html,
    /grid-template-columns:34px 326px 31px 48px 48px 48px 48px 48px 48px 48px 48px"/,
  );
  assert.match(html, /data-col="workbuddy" class="mx-head__col" style="--mx-col-w:48px"/);
  assert.match(html, /data-col="claude-code" class="mx-head__col" style="--mx-col-w:48px"/);
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.mx-colbtn__badge \{[^}]*position: absolute;[^}]*left: 16px;[^}]*bottom: -3px;[^}]*color: var\(--ink-mute\);/,
  );
  assert.match(css, /\.mx-colbtn__icon \{[^}]*position: relative;/);
  // 角标垫机面底色（目录还不存在时的虚线框从它底下过）；按带角标的列排序时箭头往上让开，不碰角标
  assert.match(css, /\.mx-colbtn__badge \{[^}]*background: var\(--face\);/);
  assert.match(css, /\.mx-colbtn:has\(\.mx-colbtn__badge\) \.mx-sort \{[^}]*top: -3px;/);
});

/// DESIGN「面板宽度」（#482 按内容定宽、#494 列宽 ③ 收紧版）：名称列、生效范围按内容；余量先给名称列（至多内容宽 + 80），
/// 剩下的均分给 agent 列（44 起、至多 64），再有余（含取整零头）留在右边。放不下时先收生效范围（至少 72），最后截名称
test("#494 列宽 ③：余量先给名称列（至多 +80），再均分给 agent 列（至多 64），再有余留右边；8 列最小窗口名称列不小于 200", async () => {
  const { matrixLayout } = await import("../src/Matrix.tsx");
  const at = (width: number, n: number, nameContent: number, placeContent = 144, selectW = 0) =>
    matrixLayout(n, {
      hasPlace: true,
      width,
      nameContent,
      placeContent,
      selectW,
    });
  // 画板 spacing-3t（Skills 全部，名称内容 238、生效范围 144）：窗口 1100（面板 834）/ 1440（面板 1174）× 2 / 5 / 8 列
  const cases: [number, number, number, number, number][] = [
    // 面板, 列数, 名称列, 格宽, 右边空
    [834, 2, 318, 64, 210],
    [834, 5, 318, 64, 18],
    [834, 8, 304, 44, 0],
    [1174, 2, 318, 64, 550],
    [1174, 5, 318, 64, 358],
    [1174, 8, 318, 64, 166],
  ];
  for (const [panel, n, name, col, right] of cases) {
    const got = at(panel, n, 238);
    assert.equal(got.name, name, `${panel} × ${n} 名称列`);
    assert.deepEqual(got.agents.widths, Array(n).fill(col), `${panel} × ${n} 格宽`);
    assert.equal(panel - got.total, right, `${panel} × ${n} 右边空`);
  }
  // 取整的零头留在右边，各列等宽：面板 900、8 列，名称 318 后剩 52，每列 +6，零头 4
  const odd = at(900, 8, 238);
  assert.deepEqual(odd.agents.widths, Array(8).fill(50));
  assert.equal(900 - odd.total, 4);
  // 最小窗口 8 列：名称列内容多宽都不小于 200，表格不超过面板；选择行左段（English 约 301）也放得下
  for (const content of [150, 230, 400]) {
    const small = at(834, 8, content);
    assert.ok(small.name >= 200, `最小窗口名称列 ${small.name}（内容 ${content}）`);
    assert.ok(small.total <= 834);
    const sel = at(834, 8, content, 144, 301);
    assert.ok(sel.name >= 200 && sel.name + sel.place! >= 301, `选择行 ${sel.name}`);
  }
  // 生效范围按内容（下限是列名宽，由 `placeContentWidth` 给），至多 144：再长的截断、全名在提示框里
  assert.equal(at(1174, 8, 238, 86).place, 86);
  assert.equal(at(1174, 8, 238, 232).place, 144);
  // 放不下时先收生效范围（到 72）、保住名称列 246，最后才截名称列
  const tight = at(776, 9, 300);
  assert.equal(tight.place, 100);
  assert.equal(tight.name, 246);
  assert.equal(at(700, 9, 300).place, 72);
  // 量不到内容（测试里没有 DOM、第一次渲染）：名称列按 246、生效范围按 144
  const unknown = matrixLayout(1, { hasPlace: true, width: 2000 });
  assert.equal(unknown.place, 144);
  assert.equal(unknown.name, 246 + 80);
  assert.equal(matrixLayout(1, { hasPlace: false, width: 1200 }).place, null);
});

test("#503 列宽：Skills 有存放位置列——不吃余量；放不下先收存放位置、再收生效范围到 72、最后截名称（≥ 200）；只差几 px 从名称让出", async () => {
  const { matrixLayout } = await import("../src/Matrix.tsx");
  const at = (width: number, n: number, nameContent = 238, locationContent = 118, selectW = 0) =>
    matrixLayout(n, {
      hasPlace: true,
      width,
      nameContent,
      placeContent: 144,
      selectW,
      hasLocation: true,
      locationContent,
      locationMin: 70,
    });
  const cols = (l: ReturnType<typeof at>) => [l.name, l.place, l.location, l.agents.widths[0]];
  // 有余量（窗口 1440，面板 1174，8 列）：名称 +80，agent 列到 64，存放位置不加，余下 48 留右
  const roomy = at(1174, 8);
  assert.deepEqual(cols(roomy), [318, 144, 118, 64]);
  assert.equal(1174 - roomy.total, 48);
  // 刚好：34 + 238 + 144 + 118 + 8 × 44 = 886
  const exact = at(886, 8);
  assert.deepEqual(cols(exact), [238, 144, 118, 44]);
  assert.equal(exact.total, 886);
  // ① 只收存放位置：差 36（超过让出的阈值 32）
  assert.deepEqual(cols(at(850, 8)), [238, 144, 82, 44]);
  // ② 存放位置收到下限 70 之后收生效范围
  assert.deepEqual(cols(at(800, 8)), [238, 106, 70, 44]);
  // 最小窗口（面板 834）8 列：存放位置 70、生效范围 140，名称保住内容宽
  assert.deepEqual(cols(at(834, 8)), [238, 140, 70, 44]);
  assert.deepEqual(cols(at(834, 8, 360)), [306, 72, 70, 44]);
  // 窗口 1100 下 MCP 宽 776 的情形：同样先收存放位置、生效范围，名称不低于 200
  for (const content of [150, 238, 400]) {
    for (const panel of [776, 834]) {
      const l = at(panel, 8, content);
      assert.ok(l.name >= 200, `面板 ${panel} 名称 ${l.name}（内容 ${content}）`);
      assert.ok(l.total <= panel, `面板 ${panel} 表格 ${l.total}`);
    }
  }
  // ③ 最后截名称
  assert.deepEqual(cols(at(760, 8)), [232, 72, 70, 44]);
  // 名称不低于 200：再窄就超出面板，不再截
  const floor = at(700, 8);
  assert.equal(floor.name, 200);
  assert.ok(floor.total > 700);
  // 例外：存放位置只差 ≤ 32 就写全时从名称让出（`WeiboAP · 1776` 写全），名称仍 ≥ 200
  assert.deepEqual(cols(at(870, 8)), [222, 144, 118, 44]);
  assert.deepEqual(cols(at(862, 8)), [214, 144, 118, 44]);
  assert.deepEqual(cols(at(861, 8)), [213, 144, 118, 44], "差 25 ≤ 32：让出");
  assert.deepEqual(cols(at(853, 8)), [238, 144, 85, 44], "差 33：照收列顺序截");
  assert.deepEqual(cols(at(832, 8, 200)), [200, 144, 102, 44], "名称让了就低于 200：不让");
  // 存放位置上限 144；量不到时按 144
  assert.equal(at(1174, 8, 238, 300).location, 144);
  assert.equal(at(1174, 8, 238, 0).location, 144);
  // 选择行左段横跨名称 + 生效范围 + 存放位置：三列合起来放不下时名称列加宽（只用余量）
  assert.equal(at(1174, 8, 238, 118, 600).name, 338);
  // 没有存放位置（MCP）：照旧，location 为 null
  const mcp = matrixLayout(8, { hasPlace: true, width: 834, nameContent: 238, placeContent: 144 });
  assert.equal(mcp.location, null);
  assert.equal(mcp.name, 304);
});

test("#503 只差几 px 从名称让出：目标是短形宽（每行写全 `来源名 · keep`、不重名的写全），不是整列内容宽", async () => {
  const { matrixLayout } = await import("../src/Matrix.tsx");
  const at = (width: number, nameContent = 238, short = 108) =>
    matrixLayout(8, {
      hasPlace: true,
      width,
      nameContent,
      placeContent: 114,
      hasLocation: true,
      // 全写 `WeiboAP · 1776847465710_d5z6cowep` 封顶 144；短形 `WeiboAP · 1776` 108；最窄 `W… · 1776` 83
      locationContent: 144,
      locationMin: 83,
      locationShort: short,
    });
  const cols = (l: ReturnType<typeof at>) => [l.name, l.place, l.location];
  // 面板 834、8 列：存放位置收到 96，比短形差 12 ≤ 32 → 名称让出 12，存放位置 108（写全 `WeiboAP · 1776`）
  assert.deepEqual(cols(at(834)), [226, 114, 108]);
  // 差 25 ≤ 32：也让
  assert.deepEqual(cols(at(834, 238, 121)), [213, 114, 121]);
  // 差 33：照收列顺序，不让
  assert.deepEqual(cols(at(834, 238, 129)), [238, 114, 96]);
  // 已够短形宽（收到 120 ≥ 108）：不让，名称保住内容宽
  assert.deepEqual(cols(at(858)), [238, 114, 120]);
  // 让了名称就低于 200：不让
  assert.deepEqual(cols(at(796, 200)), [200, 114, 96]);
  // 存放位置已收到下限 83、生效范围收到 72，名称截到 219：离短形差 25，但让了名称就低于 200，不让
  assert.deepEqual(cols(at(760)), [219, 72, 83]);
});

test("#503 存放位置格：区分片段就是这一行的生效范围时只写来源名（生效范围列已写着），别处的同名照旧三段", async () => {
  const { default: DomainView } = await import("../src/DomainView.tsx");
  const { mergeSkillPages } = await import("../src/skillsView.ts");
  const { setHome } = await import("../src/pathText.ts");
  setHome("/h");
  try {
    const CB = "project:/h/CardBox";
    const sources = [
      { id: "u", label: "通用仓库", path: "/h/.agents/skills", kind: { type: "universal" } },
      {
        id: "p",
        label: "通用仓库",
        path: "/h/CardBox/.agents/skills",
        kind: { type: "projectStore", project: "/h/CardBox" },
      },
      {
        id: "w1",
        label: "WeiboAP",
        path: "/h/W/agent_1776847465710_d5z6cowep/skills",
        kind: { type: "manual" },
      },
      {
        id: "w2",
        label: "WeiboAP",
        path: "/h/W/agent_1787120334561_k2m9xq/skills",
        kind: { type: "manual" },
      },
    ].map((s) => ({ ...s, skills: [] }));
    const row = (sourceId: string, skill: string) => ({ sourceId, skill, own: false, cells: [] });
    const pages = [
      {
        key: "global",
        label: "用户级",
        targets: [],
        rows: [row("u", "pdf"), row("w1", "weibo"), row("w2", "weibo")],
        broken: [],
      },
      // CardBox 这一页里还订阅了用户级的通用仓库：那一行的片段不是本行的生效范围，照旧写
      {
        key: CB,
        label: "CardBox",
        targets: [],
        rows: [row("p", "docx"), row("u", "xlsx"), row("w1", "reply")],
        broken: [],
      },
    ];
    const view = mergeSkillPages(pages as never);
    const html = render(DomainView, {
      overview: { domains: pages, sources },
      view,
      rows: view.rows,
      emptyText: "",
      stateOf: () => "missing",
      hiddenRows: new Set<string>(),
      dupReadout: new Map<string, string>(),
      onDupHover: () => undefined,
      onKeepThis: () => undefined,
      orphans: [],
      onClearOrphan: () => undefined,
      filterText: "",
      onFilterText: () => undefined,
      onClearFilter: () => undefined,
      onReveal: () => undefined,
      onCopyPath: () => undefined,
      onManageSources: () => undefined,
      selected: new Set<string>(),
      onSelectionChange: () => undefined,
      onCell: () => undefined,
      onBatch: () => undefined,
      onUndo: () => undefined,
      canUndo: false,
      shortcuts: false,
    } as never);
    const cellOf = (rowKey: string) => {
      const at = html.indexOf(`data-row="${rowKey}"`);
      const cell = html.slice(html.indexOf("mx-row__location", at));
      return cell.slice(0, cell.indexOf("</span></span>"));
    };
    // 用户级那一行的用户级通用仓库、CardBox 那一行的 CardBox 通用仓库：只写 `通用仓库`，提示框里仍是完整路径
    assert.match(cellOf("global|u|pdf"), /class="mx-origin"[^>]*>通用仓库<\/span>/);
    assert.match(cellOf("global|u|pdf"), />~\/\.agents\/skills</);
    assert.match(cellOf(`${CB}|p|docx`), /class="mx-origin"[^>]*>通用仓库<\/span>/);
    // CardBox 那一行的用户级通用仓库：片段不是本行的生效范围，三段照写
    assert.match(
      cellOf(`${CB}|u|xlsx`),
      /<span class="mx-origin__name">通用仓库<\/span><span class="mx-origin__keep"> · 用户级/,
    );
    // 真正同名的不同来源，同在一个生效范围里：照旧三段
    assert.match(
      cellOf("global|w1|weibo"),
      /<span class="mx-origin__name">WeiboAP<\/span><span class="mx-origin__keep"> · 1776/,
    );
    // #576：CardBox 只订了其中一处，这个范围里不同名，只写 `WeiboAP`
    assert.match(cellOf(`${CB}|w1|reply`), /class="mx-origin"[^>]*>WeiboAP<\/span>/);
  } finally {
    setHome(null);
  }
});

test("#503 fitColumns 的另一种用法（存放位置页 / 配置文件页）：内容宽不设上限、名称不加 +80、余量全留右；先收生效范围、再收名称", async () => {
  const { fitColumns } = await import("../src/columnFit.ts");
  const page = (width: number) =>
    fitColumns({
      width,
      columns: [
        { id: "name", want: 420 },
        { id: "scope", want: 180 },
        { id: "count", want: 60 },
        { id: "rule", want: 240 },
      ],
      shrink: [
        { id: "scope", to: 80 },
        { id: "name", to: 60 },
      ],
      grow: [],
    });
  const roomy = page(1174);
  assert.deepEqual(roomy.widths, { name: 420, scope: 180, count: 60, rule: 240 });
  assert.equal(roomy.total, 900, "余量留右");
  assert.deepEqual(page(800).widths, { name: 420, scope: 80, count: 60, rule: 240 });
  assert.deepEqual(page(700).widths, { name: 320, scope: 80, count: 60, rule: 240 });
  // 同宽的一组按列平分余量，取整零头留右
  const grouped = fitColumns({
    width: 103,
    columns: [{ id: "agents", count: 2, want: 10, max: 100 }],
    shrink: [],
    grow: ["agents"],
  });
  assert.equal(grouped.widths.agents, 51);
  assert.equal(grouped.total, 102);
});

test("#494 生效范围列的内容宽：列名（+ 排序箭头 15）与这一页每个位置名（+ 右内边距 8）里最宽的", async () => {
  const { placeContentWidth } = await import("../src/Matrix.tsx");
  const measure = (text: string, kind?: "label" | "caption") =>
    text.length * (kind === "caption" ? 10 : 9);
  // 列名 4 字 36 + 15 = 51；位置名最长 `weibo_assistant` 15 字 150 + 8 = 158
  assert.equal(
    placeContentWidth("生效范围", ["用户级", "weibo_assistant", "用户级"], measure),
    158,
  );
  // 只有用户级：短于列名，取列名宽
  assert.equal(placeContentWidth("生效范围", ["用户级"], measure), 51);
  assert.equal(placeContentWidth("生效范围", [], measure), 51);
  // 格子有行内悬停键（MCP 的 `修改`，拍板 a）：每个位置名后再让出 间距 8 + 键（字 + 左右各 10）
  assert.equal(placeContentWidth("生效范围", ["用户级"], measure, "修改"), 30 + 8 + 8 + 18 + 20);
});

test("#468 首字母方块：没有标志的 agent 首字母撞了写两个字母，有标志的不算", async () => {
  const { agentInitials } = await import("../src/Matrix.tsx");
  const { hasAgentIcon } = await import("../src/ui/AgentIcon.tsx");
  const got = agentInitials(
    [
      { agentId: "continue", name: "Continue" },
      { agentId: "crush", name: "Crush" },
      { agentId: "kode", name: "Kode" },
      { agentId: "cline", name: "Cline" },
    ],
    hasAgentIcon,
  );
  assert.deepEqual(
    [...got],
    [
      ["continue", "Co"],
      ["crush", "Cr"],
    ],
  );
  // MCPJam、Pochi 退回首字母方块；WorkBuddy、Trae 有标志（#468）
  assert.equal(hasAgentIcon("mcpjam"), false);
  assert.equal(hasAgentIcon("pochi"), false);
  assert.equal(hasAgentIcon("workbuddy"), true);
  assert.equal(hasAgentIcon("trae"), true);
  assert.equal(hasAgentIcon("trae-cn"), true);
  // 列 id `<agent>:<哪一处>` 用那个 agent 的标志（`claude-code:local`）；`provider:` 不拆
  assert.equal(hasAgentIcon("claude-code:local"), true);
  assert.equal(hasAgentIcon("owner:anthropics"), false);
});

test("MCP 列头：Claude 一组 Code / Desktop 靠角标区分（终端、显示器，#494；Claude Code 一列，#495），不写小字；没有 `传输` 列（D7：挪进行详情）", () => {
  const html = render(Matrix, {
    ...base,
    dotWords: "mcp" as const,
    columns: [
      {
        id: "l",
        agentId: "claude-code",
        name: "Claude Code",
        badge: "terminal" as const,
        count: 1,
        tip: "x",
      },
      {
        id: "p",
        agentId: "claude-desktop",
        name: "Claude Desktop",
        badge: "monitor" as const,
        count: 0,
        tip: "y",
      },
    ],
    rows: [],
  });
  assert.equal(html.match(/class="mx-colbtn__badge"/g)?.length, 2);
  assert.doesNotMatch(html, /mx-colbtn__scope|>Local<|>Project</);
  assert.doesNotMatch(html, /传输|mx-row__transport/);
});

test("MCP 行详情（#591 / #598 / #712）：是什么；认得从哪来时 `来自 owner ›`（推入介绍页，不再有 `主页 ↗`），不写来历、不带打开 ↗；core 取单份定义（mcp_endpoint，凭据已脱敏）、展开时才读；读回之前不写占位", async () => {
  const { McpAboutLines } = await import("../src/McpDiffPanel.tsx");
  // 静态渲染不跑副作用＝还没读回：什么都不画（不写「读取中」），也没有来历一行
  const pending = render(McpAboutLines, {
    name: "excalidraw",
    locationId: "claude",
    load: async () => null,
  });
  assert.equal(pending, "");
  const panel = readFileSync(new URL("../src/McpDiffPanel.tsx", import.meta.url), "utf8");
  // 不写来历（`来自 Codex`）与处数：`来自` 只说发布方（#712，读屏名 `mcp.detail.fromName`）
  assert.doesNotMatch(panel, /RevealLink|mcp\.detail\.(from"|copies)|mcp\.detail\.homepage|openUrl/);
  // 第二行只在认得从哪来时出（#712）：认不出的不写「未知」
  assert.match(panel, /\{from \? \(\s*<div className="mx-detail__readout mcp-about__meta">/);
  // 认得从哪来：`来自 [头像] microsoft ›` 整句键（静态渲染不跑副作用：介绍页那一条还没取回，只写字）
  const known = render(McpAboutLines, {
    name: "playwright",
    locationId: "claude",
    load: async () => null,
    from: { label: "microsoft", github: true, id: "microsoft/playwright-mcp" },
    loadRow: async () => null,
    onFrom: () => {},
  });
  assert.match(known, /microsoft/);
  assert.doesNotMatch(known, /主页|Homepage/);
  const tab = withMcpCopy(readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8"));
  // 读的是这一行归属的那一处
  assert.match(
    tab,
    /<McpAboutLines\s+name=\{row\.name\}\s+locationId=\{originId\}\s+load=\{api\.mcpEndpoint\}\s+reloadKey=\{overview\}\s+from=\{fromOf\(row\)\}/,
  );
  const api = readFileSync(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /invoke<McpEndpoint \| null>\("mcp_endpoint", \{ name, locationId \}\)/);
  const lib = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
  assert.match(lib, /fn mcp_endpoint\(/);
  assert.match(lib, /\n\s+mcp_endpoint,\n/);
});

test("右键「拷贝路径」走原生剪贴板插件：菜单项在原生菜单关掉之后才执行，不在网页手势里，navigator.clipboard 会被 WKWebView 拒绝", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  for (const file of ["../src/SkillsTab.tsx", "../src/McpTab.tsx"]) {
    const src = read(file);
    assert.match(src, /api\.copyText\(path\)/, file);
    assert.doesNotMatch(src, /navigator\.clipboard/, file);
  }
  assert.match(read("../src/api.ts"), /copyText: \(text: string\) => writeText\(text\)/);
  assert.match(
    read("../src-tauri/src/lib.rs"),
    /\.plugin\(tauri_plugin_clipboard_manager::init\(\)\)/,
  );
  assert.match(
    read("../src-tauri/capabilities/default.json"),
    /"clipboard-manager:allow-write-text"/,
  );
});

test("批量撤销按条件给：加上时选中的里这一列原本已有一部分（再按会连原有的一起移除）才带 `撤销`；其余批量不给", () => {
  const dv = withSkillsCopy(
    readFileSync(new URL("../src/DomainView.tsx", import.meta.url), "utf8"),
  );
  assert.match(
    dv,
    /\{ keyId: target\.id, op: "unlink", cells: linked, reversible: true \}\s*: \{ keyId: target\.id, op: "link", cells: missing, reversible: linked\.length === 0 \}/,
  );
  assert.match(
    dv,
    /\{ keyId: "all", op: "unlink", cells: allRemove, reversible: true \}\s*: \{ keyId: "all", op: "link", cells: allAdd, reversible: allRemove\.length === 0 \}/,
  );
  const tab = withSkillsCopy(
    readFileSync(new URL("../src/SkillsTab.tsx", import.meta.url), "utf8"),
  );
  assert.match(
    tab,
    /action=\{\s*undo && !reversible \? \{ label: t\("撤销"\), onClick: undo \} : undefined\s*\}/,
  );
  const mcp = withMcpCopy(readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8"));
  assert.match(mcp, /write\(cells, target\.id, deletable\.length === 0\)/);
  assert.match(mcp, /write\(allAdd, "all", allRemove\.length === 0\)/);
  // MCP 批量写进项目文件、API Key 第一次暴露时那一条多一颗 `改为不提交`（#492），排在 `撤销` 前（同 `去处理 · 撤销`）；
  // 只剩自动加进 .gitignore 的那条撤销时也给（#495 二轮审查）
  assert.match(
    mcp,
    /go=\{uncommitKey\}\s*action=\{\s*undoable\(\) && !reversible\s*\? \{ label: t\("撤销"\), onClick: undoAll \}\s*: undefined\s*\}/,
  );
});

test("原件格与 MCP 的 ● 可点（DESIGN「删除原件」）：skill 先确认；MCP 只有删到这个位置里最后一份才确认（提示框才带 …）", () => {
  const dv = withSkillsCopy(
    readFileSync(new URL("../src/DomainView.tsx", import.meta.url), "utf8"),
  );
  const skills = withSkillsCopy(
    readFileSync(new URL("../src/SkillsTab.tsx", import.meta.url), "utf8"),
  );
  const mcp = withMcpCopy(readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8"));
  // 原件格先说原件在这一列的 agent 中、再给删除（#274）
  assert.match(dv, /state === "own"\s*\?\s*t\("原件在\{agent\}中 · 删除…", \{ agent \}\)/);
  assert.match(skills, /else if \(state === "own"\) void askDeleteOriginal\(ref\)/);
  assert.match(
    skills,
    /confirmLabel="删除"\s*onConfirm=\{\(\) => void confirmDeleteOriginal\(deletePane\)\}/,
  );
  // MCP：`…` 只在会确认时写；别处还有同名定义就直接删、不给撤销（除非这一行各份不一样）
  assert.match(
    mcp,
    /t\("从\{target\}删除", \{ target: column\.sentence \}\)\}\$\{othersHolding\(page, \[row\.name\], new Set\(placesAt\(row, column\)\.map\(\(l\) => l\.id\)\)\)\.length > 0 \? "" : "…"\}/,
  );
  assert.match(
    mcp,
    /if \(others\.length > 0\) void deleteOriginal\(pane\);\s*else setDeletePane\(pane\);/,
  );
  assert.match(mcp, /undoable: others\.length === 0 \|\| differs/);
  assert.match(
    mcp,
    /confirmLabel="删除"\s*onConfirm=\{\(\) => void deleteOriginal\(deletePane\)\}/,
  );
  // 单格与批量同一个入口：按位置 + 名字删，不看是不是这一行的来源
  assert.match(mcp, /api\.deleteMcpOriginal\(del\.items\)/);
  // 选择行全有（●）：经 askDeleteBatch（有一行会删到最后一份才确认），不再跳过哪一格
  assert.match(mcp, /askDeleteBatch\(table, deletable, target\.id\)/);
  assert.match(mcp, /askDeleteBatch\(table, allRemove, "all"\)/);
  assert.doesNotMatch(mcp, /removeCopies|MCP_OWN_TIP|\.copy\b/);
  // 能写进的不含 ●（点 ● 是删）
  assert.match(mcp, /view\.dot !== "linked" && source !== null/);
});

test("AC13 多位置：给了 placeLabel，名称后多一列「位置」，面板宽仍 776；每行写自己的位置", () => {
  const rows = [
    { ...base.rows[0], key: "global|u|docx", place: "用户级" },
    { ...base.rows[0], key: "project:/p/CardBox|u|docx", place: "CardBox" },
  ];
  const html = render(Matrix, { ...base, rows, placeLabel: "位置" });
  assert.match(
    html,
    /class="mx-head__name">[^]*class="mx-head__place"><button type="button" class="mx-headbtn">位置/,
  );
  const placesOf = (markup: string) =>
    [...markup.matchAll(/class="mx-place"[^>]*>([^<]*)</g)].map((m) => m[1]);
  // 同名的几行按位置名排，排序跟界面语言：简体的排序规则汉字在前，English 拉丁字母在前
  assert.deepEqual(placesOf(html), ["用户级", "CardBox"]);
  try {
    setLocale("en");
    assert.deepEqual(placesOf(render(Matrix, { ...base, rows, placeLabel: "位置" })), [
      "CardBox",
      "用户级",
    ]);
  } finally {
    setLocale("zh-Hans");
  }
});

test("多位置的列宽（#494）：生效范围按这一页的位置名与列名定宽；余量先给名称列、再均分给 agent 列；放不下时名称列保住 246", () => {
  const cols = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ ...base.columns[0], id: `c${i}` }));
  const rows = [
    { ...base.rows[0], key: "global|u|docx", place: "用户级" },
    { ...base.rows[0], key: "project:/p/CardBox|u|docx", place: "CardBox" },
  ];
  const template = (n: number) =>
    render(Matrix, { ...base, rows, columns: cols(n), placeLabel: "位置" }).match(
      /grid-template-columns:([^;"]*)/,
    )?.[1];
  // 服务端量字每字 8：`CardBox` 56 + 8 = 64，比列名（16 + 箭头 15）宽，生效范围取 64（不再定 144）
  assert.equal(template(2), "34px 326px 64px 64px 64px");
  // 8 个：名称 246 + 80 正好用完余量，agent 列 44
  assert.equal(template(8), `34px 326px 64px ${"44px ".repeat(7)}44px`);
  // 10 个：名称列放不下 246，生效范围已比 72 窄不再收，名称列截到 238
  assert.equal(template(10), `34px 238px 64px ${"44px ".repeat(9)}44px`);
});

test("#494 生效范围列按这一页所有生效范围的名字定宽（`placeNames`），不随当前选中的范围变；至多 144", () => {
  const template = (placeNames?: string[]) =>
    render(Matrix, {
      ...base,
      rows: [{ ...base.rows[0], key: "global|u|docx", place: "用户级" }],
      placeLabel: "位置",
      ...(placeNames ? { placeNames } : {}),
    }).match(/grid-template-columns:([^;"]*)/)?.[1];
  // 只量表里的行：`用户级` 24 + 8 = 32，比列名（16 + 15）宽
  assert.match(template()!, /^34px \d+px 32px /);
  // 给了这一页所有生效范围：按最长的 `CardBox` 56 + 8；再长的（每字 8 估：26 字）封顶 144
  assert.match(template(["用户级", "CardBox"])!, /^34px \d+px 64px /);
  assert.match(template(["用户级", "a-very-long-project-folder"])!, /^34px \d+px 144px /);
});

test("AC17 单一位置（没给 placeLabel）：没有位置列", () => {
  const html = render(Matrix, base);
  assert.doesNotMatch(html, /mx-head__place|mx-place/);
  assert.match(html, /grid-template-columns:34px 326px 64px 64px/);
});

test("多位置里「这一行的位置没有这一列」：空着不画短横，悬停 / 读屏给原因", () => {
  const rows = [
    {
      ...base.rows[0],
      cells: {
        cc: {
          dot: "none" as const,
          clickable: false,
          blank: true,
          tip: "CardBox 里没有 Claude Code 的 skill 目录",
        },
        cx: base.rows[0].cells.cx,
      },
    },
  ];
  const html = render(Matrix, { ...base, rows });
  assert.doesNotMatch(html, /ss-dot--none/, "不画「无格」短横");
  assert.match(html, /aria-label="docx · Claude Code：CardBox 里没有 Claude Code 的 skill 目录"/);
});

test("面板随窗口变宽（2026-09-30）：宽度夹在 776 与 1200 之间；表格按内容定宽、不超过面板（#482）", async () => {
  const { panelWidth, PANEL_MAX } = await import("../src/Matrix.tsx");
  assert.equal(PANEL_MAX, 1200);
  assert.equal(panelWidth(0), 776, "还没量到：按最窄");
  assert.equal(panelWidth(700), 776, "比 776 窄：不再收（窗口最窄时本来就放得下）");
  assert.equal(panelWidth(980), 980);
  assert.equal(panelWidth(1600), 1200, "超过上限留白：行太宽时行与列头难对");
});

test("#503 Skills 表加回存放位置列（生效范围后）；MCP 不画（配置文件在右键「在访达中显示配置文件 · 拷贝路径」里）；选择行左段跨名称 + 生效范围 + 存放位置", () => {
  const src = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /originLabel|originTip|ORIGIN_COL|mx-head__origin|mx-row__origin/);
  const dv = readFileSync(new URL("../src/DomainView.tsx", import.meta.url), "utf8");
  assert.match(dv, /locationLabel=\{sourceNoun\("skills"\)\}/);
  // #576 画板 1D：抽屉里不写存放位置，只剩说明与「改于 … · N 个文件」；`打开 ↗` 挪到存放位置格（行的 `reveal`）。
  // #692：认得来源时那一行前面是 `来自 owner/repo`（#703 起 GitHub 上的是 `›`，推入合集页）
  assert.match(
    dv,
    /<div className="mx-detail__readout">\s*\{from \? <FromText from=\{from\} onOpen=\{onFromRepo\} \/> : null\}\s*\{from && readout \? " · " : null\}\s*\{readout \?\? null\}\s*<\/div>/,
  );
  const skillDetail = dv.slice(
    dv.indexOf("function SkillDetail("),
    dv.indexOf("function SkillCopies("),
  );
  assert.doesNotMatch(skillDetail, /mx-kv|RevealLink/);
  assert.match(dv, /reveal: \{ path, onReveal: \(\) => props\.onReveal\(path\) \}/);
  const mcpTab = readFileSync(new URL("../src/McpTab.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(mcpTab, /locationLabel=/);
  // #598：MCP 抽屉不带 `打开 ↗`；路径在右键里，几处各有一份时按位置成子菜单（名字同确认框）
  assert.doesNotMatch(mcpTab, /originPath|onReveal=/);
  assert.match(
    mcpTab,
    /label: t\("mcp\.menu\.revealConfig"\),\s*items: holders\.map\(\(h\) => \(\{ label: h\.name, run: \(\) => void reveal\(h\.path\) \}\)\)/,
  );
  assert.match(
    mcpTab,
    /label: t\("mcp\.menu\.copyPath"\),\s*items: holders\.map\(\(h\) => \(\{ label: h\.name, run: \(\) => copyPath\(h\.path\) \}\)\)/,
  );
  assert.match(mcpTab, /name: mcpOriginName\(mcpPlaceNameOf\(location\.domain\), location\)/);
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /data-no-origin|mx-head__origin|mx-row__origin/);
  assert.match(css, /\.mx-selrow\[data-place\] \.mx-selrow__name \{\s*grid-column: span 2;/);
  assert.match(css, /\.mx-selrow\[data-location\] \.mx-selrow__name \{\s*grid-column: span 2;/);
  assert.match(
    css,
    /\.mx-selrow\[data-place\]\[data-location\] \.mx-selrow__name \{\s*grid-column: span 3;/,
  );
});

test("#503 存放位置列：列头在生效范围后；格子写名字（同名三段），提示框是名字 + 完整路径；按页内名字定宽，不吃余量", () => {
  const rows = [
    {
      ...base.rows[0],
      key: "global|u|docx",
      place: "用户级",
      origin: { id: "u", label: "通用仓库", path: "/h/.agents/skills" },
    },
    {
      ...base.rows[1],
      key: "global|w|pdf",
      place: "用户级",
      origin: {
        id: "w",
        label: "WeiboAP · 1776abc",
        path: "/w/agent_1776abc/skills",
        parts: { name: "WeiboAP", keep: "1776", tail: "abc" },
      },
    },
  ];
  const props = { ...base, rows, placeLabel: "生效范围", locationLabel: "存放位置" };
  const html = render(Matrix, props);
  assert.match(
    html,
    /class="mx-head__place">[^]*?生效范围[^]*?class="mx-head__place mx-head__location"><button type="button" class="mx-headbtn">存放位置/,
  );
  assert.match(html, /class="mx-row__place mx-row__location"/);
  assert.match(
    html,
    /class="mx-origin mx-origin--parts"[^>]*><span class="mx-origin__name">WeiboAP<\/span><span class="mx-origin__keep"> · 1776<\/span><span class="mx-origin__tail">abc<\/span>/,
  );
  assert.match(html, /\/w\/agent_1776abc\/skills/);
  // 服务端量字每字 8：名称 246（量不到）+ 80；生效范围列名 `生效范围` 32 + 15 = 47（比 `用户级` 宽）；存放位置 `WeiboAP · 1776abc` 17 字 136 + 8
  // = 144（上限）；余量先给名称、再给 agent 列（至多 64），存放位置不加
  assert.match(html, /grid-template-columns:34px 326px 47px 144px 64px 64px/);
  // 勾了行：选择行左段跨三列
  const sel = render(Matrix, { ...props, selected: new Set(["global|u|docx"]) });
  assert.match(sel, /class="mx-grid mx-selrow" style="[^"]*" data-place="" data-location=""/);
  // 没给 locationLabel（MCP）：没有这一列
  assert.doesNotMatch(
    render(Matrix, { ...props, locationLabel: undefined }),
    /mx-head__location|mx-row__location/,
  );
});

test("#503 #576 存放位置列的两个宽：内容宽取列名与全写的名字里最宽的；收它的下限是列名与同名的 `WeiboAP · 1…`（应用名不截）里较宽的", async () => {
  const { locationWidths, locationText } = await import("../src/Matrix.tsx");
  const measure = (text: string, kind?: "label" | "caption" | "button") =>
    Array.from(text).length * (kind === "caption" ? 10 : 9);
  const weibo = {
    label: "WeiboAP · 1776847465710_d5z6cowep",
    parts: { name: "WeiboAP", keep: "1776", tail: "847465710_d5z6cowep" },
  };
  assert.equal(locationText(weibo), "WeiboAP · 1776847465710_d5z6cowep");
  // 列名 4 字 36 + 15 = 51；`~/.agents` 9 字 90 + 8；WeiboAP 全写 33 字 330 + 8；`WeiboAP · 1…` 12 字 120 + 8
  // 短形 `WeiboAP · 1776` 14 字 140 + 8
  assert.deepEqual(locationWidths("存放位置", [{ label: "~/.agents" }, weibo], measure), {
    content: 338,
    short: 148,
    min: 128,
  });
  // 格子悬停出 `打开 ↗`（#576）：内容宽与短形宽的每个名字后再让出 8 + 键宽（字 2 × 10 + 左右 8 + 间 3 + ↗ 10 = 49），
  // 下限不变（收到下限时键出来名字让位）
  assert.deepEqual(locationWidths("存放位置", [{ label: "~/.agents" }, weibo], measure, "打开"), {
    content: 395,
    short: 205,
    min: 128,
  });
  // 都不同名：短形就是全写，下限是列名宽
  assert.deepEqual(locationWidths("存放位置", [{ label: "Claude Code" }], measure), {
    content: 118,
    short: 118,
    min: 51,
  });
});

test("#482 名称列头与 agent 列头的计数同一条基线：名称、生效范围列头都是一行小字高的 flex 盒", () => {
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.mx-head__name,\s*\.mx-head__place \{[^}]*display: flex;[^}]*align-items: center;[^}]*height: calc\(var\(--size-label\) \* var\(--leading-label\)\);/,
  );
  assert.match(
    css,
    /\.mx-colbtn__count \{[^}]*height: calc\(var\(--size-label\) \* var\(--leading-label\)\);/,
  );
});

test("#482 名称列按这一页的全部行量宽（筛选时列不跳），只在名字 + 记号拼的串变了时量（父组件每次渲染 rows 都是新数组）", async () => {
  const { nodeText } = await import("../src/Matrix.tsx");
  // 记号的字从子节点里取，提示框之类的属性不算
  assert.equal(
    nodeText(
      createElement("span", { title: "提示" }, "×", 2, createElement("b", null, " 推荐保留")),
    ),
    "×2 推荐保留",
  );
  assert.equal(nodeText(undefined), "");
  const src = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  // 量尺画的是 pageRows（没给时 rows），依赖是拼出来的串与「面板量没量到」，不是 rows 数组本身、也不是每像素的宽
  assert.match(src, /const measured = pageRows \?\? rows;/);
  assert.match(src, /\}, \[nameKey, fontsReady, measuredOnce\]\);/);
  assert.match(src, /const measuredOnce = available > 0;/);
  for (const page of ["DomainView.tsx", "McpTab.tsx"]) {
    const tsx = readFileSync(new URL(`../src/${page}`, import.meta.url), "utf8");
    assert.match(tsx, /pageRows=\{pageRows\}/, page);
  }
  // 列宽一律按标志与小字定，不为凑宽加宽 agent 列（#482）
  assert.doesNotMatch(src, /COL_GROW_MAX/);
});

test("#397 页面头的键带图标：skill 的 `存放位置` 前是带齿轮的文件夹；MCP 的 `配置文件` 前是带齿轮的文件（#503）", async () => {
  const { SourceKeys } = await import("../src/Matrix.tsx");
  const { IconFileCog } = await import("../src/ui/index.ts");
  const skill = render(SourceKeys, { onManage: () => undefined });
  assert.match(
    skill,
    /<button type="button" class="ss-btn"><span class="ss-btn__icon"><svg width="16" height="16" viewBox="0 0 24 24"[^]*?<\/svg><\/span>存放位置<\/button>/,
  );
  const mcp = render(SourceKeys, {
    onManage: () => undefined,
    manageLabel: "配置文件",
    manageIcon: createElement(IconFileCog),
  });
  assert.match(
    mcp,
    /<button type="button" class="ss-btn"><span class="ss-btn__icon"><svg width="16" height="16" viewBox="0 0 24 24"[^]*?<\/svg><\/span>配置文件<\/button>/,
  );
});

test("#624 发现页页面头只剩搜索框：`从链接安装` / `从配置安装` 挪到 `我的` 的页面头", async () => {
  // LocationFrame 的导入不带扩展名，node 直接跑不起来：按源码核对 DiscoverFrame 不再放那颗键
  const src = readFileSync(new URL("../src/LocationFrame.tsx", import.meta.url), "utf8");
  const frame = src.slice(src.indexOf("export function DiscoverFrame"));
  assert.doesNotMatch(frame, /market\.(link|json)\.title|onPaste/);
  const { PasteKey } = await import("../src/market/PasteInstall.tsx");
  // 两颗都是添加键（12px `+` + 全名，画板 #624），读屏名就是键上的字，也是点进去那一页的页名
  const skills = render(PasteKey, { domain: "skills", onClick: () => undefined });
  const mcp = render(PasteKey, { domain: "mcp", onClick: () => undefined });
  assert.match(
    skills,
    /class="ss-btn ss-btn--add" aria-label="从链接安装"><svg width="12" height="12"[^]*?<\/svg>从链接安装<\/button>/,
  );
  assert.match(
    mcp,
    /class="ss-btn ss-btn--add" aria-label="从配置安装"><svg width="12" height="12"[^]*?<\/svg>从配置安装<\/button>/,
  );
});

test("常显的行内键（alwaysAction）：紧跟名字与记号、排在拉手之前；悬停才出的键不常显；键的点击不冒到名字上", () => {
  const key = (label: string) => createElement("button", { type: "button" }, label);
  const row = (over: object) => ({ ...base.rows[0], detail: createElement("i"), ...over });
  const html = render(Matrix, {
    ...base,
    rows: [row({ alwaysAction: key("更新"), hoverAction: key("只留这份") })],
  });
  assert.match(html, /mx-rowaction mx-rowaction--always"[^>]*><button[^>]*>更新</);
  assert.ok(html.indexOf("mx-rowaction--always") < html.indexOf("mx-handle"), "常显键在拉手之前");
  assert.doesNotMatch(html, /只留这份/, "悬停才出的键，没悬停不画");
  assert.doesNotMatch(render(Matrix, { ...base, rows: [row({})] }), /mx-rowaction/);
  // 点键不展开抽屉：槽把点击拦在名字之外
  let stopped = false;
  const slot = RowActionSlot({ always: true, children: key("更新") });
  slot.props.onClick({ stopPropagation: () => (stopped = true) });
  assert.ok(stopped);
});

test("#503 存放位置格的 tail：剩的放不下一个数字加 `…` 时整段不画，放得下照旧（截断由省略号收尾）", async () => {
  const { fitTail } = await import("../src/Matrix.tsx");
  // 每字 8 量：`WeiboAP · 1776` 14 字 112，`0…` 16
  const m = (t: string) => t.length * 8;
  const parts = { name: "WeiboAP", keep: "1776", tail: "847465710_d5z6cowep" };
  assert.equal(fitTail(parts, 8 + 112 + 15, m).tail, "", "剩 15 < 16：不画");
  assert.equal(fitTail(parts, 8 + 112 + 16, m).tail, parts.tail, "剩 16：画，放不下的由省略号收尾");
  assert.equal(fitTail(parts, 144, m).tail, parts.tail);
  const bare = { ...parts, tail: "" };
  assert.equal(fitTail(bare, 20, m), bare);
});

test("#576 存放位置格悬停出 `打开 ↗`：行给了 reveal 才有，悬停这一格（不是整行）才出；三段放不下先截区分片段、应用名不截", () => {
  const src = readFileSync(new URL("../src/Matrix.tsx", import.meta.url), "utf8");
  assert.match(
    src,
    /hover \? hover\.row === row\.key && hover\.col === LOCATION_COL : activeRow === row\.key/,
  );
  assert.match(
    src,
    /<RevealLink path=\{row\.reveal\.path\} onReveal=\{row\.reveal\.onReveal\} \/>/,
  );
  // 静止时格子里没有键（服务端渲染没有悬停）
  const rows = [
    {
      ...base.rows[0],
      origin: { id: "u", label: "通用仓库", path: "/h/.agents/skills" },
      reveal: { path: "/h/.agents/skills/docx", onReveal: () => {} },
    },
  ];
  const html = render(Matrix, { ...base, rows, placeLabel: "生效范围", locationLabel: "存放位置" });
  assert.match(html, /class="mx-row__place mx-row__location"/);
  assert.doesNotMatch(html, /mx-reveal/);
  // 网格分宽：来源名的轨道写全（max-content），区分片段 keep 可截、tail 先截
  const css = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.mx-row__location \.mx-origin\.mx-origin--parts \{\s*display: grid;\s*grid-template-columns: max-content minmax\(0, max-content\) minmax\(0, 1fr\);/,
  );
  assert.match(css, /\.mx-row__location \.mx-origin__keep \{[^}]*text-overflow: ellipsis;/);
});
