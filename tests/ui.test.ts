/// 展示组件的渲染断言（UI v4：docs/DESIGN.md「材料与工艺」、组件规格 docs/DESIGN-components.md、
/// 裁决 docs/DESIGN-decisions.md；画板 States / Marks / Feedback）。
/// 渲染方式见 ui-render.ts（node:test + typescript 转 JSX + react-dom/server）。
///
/// 旧断言里钉住 v3 设计的那几条（ghost pill 按钮、反色按钮当开关、带框方标签、
/// 「导入」文案、白底线框提示条与行内待办条、带框确认弹窗）属于被新规范推翻的行为，
/// 按新规范重写，不是放宽。
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { render } from "./ui-render.ts";

const noop = () => {};
const uiCss = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
const tokensCss = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");

/// 取 ui.css 里一条规则的声明块；找不到就让断言失败，别静默放过
function cssRule(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n|,)\\s*${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`));
  assert.ok(match, `找不到规则 ${selector}`);
  return match[1];
}

const { StateDot, DOT_LABEL } = await import("../src/ui/StateDot.tsx");
const { Button, IconButton, AddButton } = await import("../src/ui/Button.tsx");
const { RefreshSpin } = await import("../src/ui/RefreshSpin.tsx");
const { Switch, Checkbox, Indicator } = await import("../src/ui/Switch.tsx");
const { Tabs } = await import("../src/ui/Tabs.tsx");
const { Chip } = await import("../src/ui/Chip.tsx");
const { ModelChip } = await import("../src/ui/ModelChip.tsx");
const { Tag } = await import("../src/ui/Tag.tsx");
const {
  Tooltip,
  TruncTip,
  isClipped,
  TIP_DELAY_MS,
  PINNED_TIP_MS,
  TIP_IDLE,
  nextTip,
  tipClamps,
  wholeLinesHeight,
} = await import("../src/ui/Tooltip.tsx");
const { Spinner, BUSY_DELAY_MS } = await import("../src/ui/Spinner.tsx");
const { BusySlot, BusyToast } = await import("../src/ui/BusySlot.tsx");
const { Toast, ToastCount, TOAST_DWELL_MS, CELL_TOAST_DWELL_MS, TOAST_LEAVE_MS } =
  await import("../src/ui/Toast.tsx");
const { NoticePanel } = await import("../src/ui/NoticePanel.tsx");
const { CornerToast, FloatingToast, ToastStack } = await import("../src/ui/FloatingToast.tsx");
const { Confirm } = await import("../src/ui/Confirm.tsx");
const { PushedPage, holdInert, focusBackTo } = await import("../src/ui/PushedPage.tsx");
const { AgentIcon, agentInitial, hasAgentIcon } = await import("../src/ui/AgentIcon.tsx");
const { Empty } = await import("../src/ui/Empty.tsx");
const { Drawer, DrawerHandle } = await import("../src/ui/Drawer.tsx");
const { SentenceKey } = await import("../src/ui/SentenceKey.tsx");
const { IconTick } = await import("../src/ui/icons.tsx");

test("index 把组件和样式一起交出去，用的人不必自己 import css", async () => {
  const ui = await import("../src/ui/index.ts");
  const exported = [
    "StateDot",
    "Button",
    "IconButton",
    "AddButton",
    "Switch",
    "Checkbox",
    "Chip",
    "ModelChip",
    "Tag",
    "Tooltip",
    "Spinner",
    "Toast",
    "NoticePanel",
    "useNoticeQueue",
    "noticeQueueOrder",
    "NoticeQueueLive",
    "Confirm",
    "PushedPage",
    "Tabs",
    "Indicator",
    "CheckMark",
    "CheckRow",
    "RadioRow",
    "Menu",
    "MenuItem",
    "TextField",
    "ListRow",
    "SectionLabel",
    "ChipRow",
    "Note",
    "Mono",
    "FadeViewport",
    "useEdgeFades",
    "BusySlot",
    "BusyToast",
    "AgentIcon",
    "Empty",
    "Drawer",
    "DrawerHandle",
    "SentenceKey",
    "IconTick",
    "Details",
    "PageFault",
  ];
  for (const name of exported) {
    assert.equal(typeof (ui as Record<string, unknown>)[name], "function", name);
  }
  // 已删：方标签（有框的都能点）与左下贴底待处理窗（定稿增量取消）
  assert.equal((ui as Record<string, unknown>).TagSquare, undefined);
  assert.equal((ui as Record<string, unknown>).PendingWindow, undefined);
  // 已删：整块变暗的 Busy（单一对象的操作不许整片变暗，忙碌只落在按下的那颗键上，见 BusySlot）
  assert.equal((ui as Record<string, unknown>).Busy, undefined);
  // 大写结构词 Cap 与它的出口 Plain 都退役（2026-10-08 #313 R4：界面文字一律原样）
  assert.equal((ui as Record<string, unknown>).Plain, undefined);
  assert.equal((ui as Record<string, unknown>).Cap, undefined);
  // 2026-09-25 设计系统梳理删掉的死件：整窗二级页、没人用的 agent 标记、第二枚 ›、JS 里镜像 CSS 的时长；
  // 四路迁完之后删掉的转接：错误横幅（并进 NoticePanel scope="app"）、勾选框记号（CheckRow 内部用）；
  // 2026-10-04：新手提示条并进灰面板（NoticePanel 没有 ! 的用法）
  for (const gone of [
    "HintStrip",
    "SubPage",
    "AgentMark",
    "IconChevronRight",
    "DRAWER_MS",
    "ErrorBanner",
    "CheckboxGlyph",
    "DupMark",
  ]) {
    assert.equal((ui as Record<string, unknown>)[gone], undefined, gone);
  }
});

// ===== 设计变量 =====

test("tokens：V4 的 14 个色、六档字号、V4 圆角、层次 token、28/24/32 控件高、行高 34、机械缓动", () => {
  for (const [name, value] of [
    ["shell", "#f4f4f2"],
    ["face", "#fcfcfb"],
    ["paper", "#ffffff"],
    ["recess", "#f2f2ef"],
    ["surface", "#efefec"],
    ["hairline", "#e3e3df"],
    ["row-line", "#ededea"],
    ["ctl-border", "#d4d4cf"],
    ["ctl-edge", "#bdbdb7"],
    ["track", "#dcdcd7"],
    ["ink", "#1c1c1a"],
    ["ink-mute", "#4e4e4a"],
    ["ink-faint", "#6c6c67"],
    ["accent", "#e0652a"],
  ]) {
    assert.match(tokensCss, new RegExp(`--${name}:\\s*${value};`), name);
  }
  // 已删的：画布白、禁用灰、大字的正字距与负字距、V4 一度换上的字族、旧圆角与旧阴影
  for (const gone of [
    /--canvas\b/,
    /--disabled\b/,
    /--track-(display|title)\b/,
    /--tracking-/,
    /\bInter\b/,
    /@fontsource\/inter/,
    /--radius-(layer|dialog)\b/,
    /--elev-(layer|tip)\b/,
    // --size-nav 2026-10-09 起回来：front-matter 的 typography 有 nav 一档，tokens.css 逐项照抄（tests/design-tokens.test.ts）
    /--size-(wordmark|micro)\b/,
    /--leading-micro\b/,
    // 2026-09-24 物性：墨键底边色、1px 底边式行程与按下内凹，由抬起投影取代
    /--ink-edge\b/,
    /#000000/,
    /--key-edge/,
    /--recess-pressed\b/,
  ]) {
    assert.doesNotMatch(tokensCss, gone, String(gone));
  }
  // 字号随 DESIGN front-matter 的 typography（2026-10-09 #349 补齐，逐项比对在 tests/design-tokens.test.ts）；
  // 14 只给灰色的说明与按钮（2026-10-08 #313，取代「14 不用」）；行高没有 2.0
  for (const [name, value] of [
    ["title", "22px"],
    ["head", "16px"],
    ["body", "15px"],
    ["caption", "14px"],
    ["label", "13px"],
  ]) {
    assert.match(tokensCss, new RegExp(`--size-${name}:\\s*${value};`), name);
  }
  // 死 token（2026-09-25 设计系统梳理）：没有机面的页边、整窗二级页的头高与 display 档
  for (const gone of [
    /--space-xxl\b/,
    /--titlestrip\b/,
    /--topbar\b/,
    /--size-display\b/,
    /--leading-display\b/,
  ]) {
    assert.doesNotMatch(tokensCss, gone, String(gone));
  }
  // 胶囊（来源筛选片、模型片）的高度补成 token
  assert.match(tokensCss, /--control-h-chip:\s*26px;/);
  // z-index 一条梯子：渐隐 < 推入页 < 小浮层 < 浮起小窗 < 确认框 < 提示框
  const zOf = (name: string) => Number(tokensCss.match(new RegExp(`--z-${name}:\\s*(\\d+);`))?.[1]);
  const ladder = ["fade", "pushed", "layer", "toast", "confirm", "tip"].map(zOf);
  assert.ok(ladder.every(Number.isFinite), "z token 齐全");
  assert.deepEqual(
    [...ladder].sort((a, b) => a - b),
    ladder,
    "z token 从低到高",
  );
  assert.doesNotMatch(tokensCss, /--leading-[a-z]+:\s*2;/);
  // 字族：Barlow + 苹方，等宽只给 id；--font-cond 只留给官网（应用界面 2026-10-08 起不用窄体，#313 R4）
  // 中文字族经 --font-cjk（繁体在 :root:lang(zh-Hant) 上只换它）
  assert.match(tokensCss, /--font-cjk: "PingFang SC", "Microsoft YaHei";/);
  assert.match(tokensCss, /--font-ui: Barlow, var\(--font-cjk\), sans-serif;/);
  assert.match(tokensCss, /--font-cond: "Barlow Condensed", var\(--font-cjk\), sans-serif;/);
  assert.match(
    tokensCss,
    /--font-mono: "IBM Plex Mono", ui-monospace, var\(--font-cjk\), monospace;/,
  );
  // 字体包只收 latin 子集与用到的字重：Barlow 400/500/600、Condensed 600/700、Plex Mono 400/500
  const imports = [
    ...tokensCss.matchAll(/@import "@fontsource\/([a-z-]+)\/latin-(\d+)\.css";/g),
  ].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(imports, [
    "barlow 400",
    "barlow 500",
    "barlow 600",
    "barlow-condensed 600",
    "barlow-condensed 700",
    "ibm-plex-mono 400",
    "ibm-plex-mono 500",
  ]);
  // 字距 token 随 Cap 退役（#313 R4）：界面文字字距一律 0
  assert.doesNotMatch(tokensCss, /--track-(nav|label|head):/);
  // 圆角：刻线 1（2026-09-25 刻条 12×6 改成 8×2 的一道线）/ 记号 4 / 滑块 4 / 槽 5 / 控件 7 / 页签槽 10 /
  // 面 12 / 浮层 12 / 胶囊 999
  for (const [name, value] of [
    ["scribe", "1px"],
    ["mark", "4px"],
    ["knob", "4px"],
    ["track", "5px"],
    ["control", "7px"],
    ["tab-track", "10px"],
    ["face", "12px"],
    ["float", "12px"],
    ["pill", "999px"],
  ]) {
    assert.match(tokensCss, new RegExp(`--radius-${name}:\\s*${value};`), name);
  }
  // 层次：投影只说离机面多高，四档九个值，逐字（凹 / 抬起 / 浮；平无投影）；遮罩 ink 16%
  for (const [name, value] of [
    ["recess-tabs", "inset 0 1px 2px rgba(28,28,26,.06), inset 0 0 0 1px rgba(28,28,26,.04)"],
    ["recess-track", "inset 0 1px 2px rgba(28,28,26,.06), inset 0 0 0 1px rgba(28,28,26,.04)"],
    [
      "raise",
      "0 0 0 1px rgba(28,28,26,.07), 0 1px 2px rgba(28,28,26,.10), 0 2px 6px rgba(28,28,26,.05)",
    ],
    [
      "raise-hover",
      "0 0 0 1px rgba(28,28,26,.09), 0 1px 2px rgba(28,28,26,.12), 0 3px 8px rgba(28,28,26,.07)",
    ],
    ["raise-pressed", "0 0 0 1px rgba(28,28,26,.09), 0 0.5px 1px rgba(28,28,26,.10)"],
    ["raise-ink", "0 1px 2px rgba(28,28,26,.28), 0 2px 6px rgba(28,28,26,.14)"],
    ["raise-ink-pressed", "0 0.5px 1px rgba(28,28,26,.30)"],
    ["elev-float", "0 12px 32px rgba(28,28,26,.12)"],
  ]) {
    const esc = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(tokensCss, new RegExp(`--${name}: ${esc};`), name);
  }
  assert.match(tokensCss, /--veil-opacity:\s*0\.16;/);
  // 指示点的灯罩环：accent 的 14%（DESIGN-components「指示点 Indicator」，2026-09-25 取自拉姆斯版原型）
  assert.match(tokensCss, /--accent-halo: rgba\(224, 101, 42, 0\.14\);/);
  // 禁用边：实线 hairline（D20）
  assert.match(tokensCss, /--border-disabled: 1px solid var\(--hairline\);/);
  assert.match(tokensCss, /--control-h:\s*28px;/);
  assert.match(tokensCss, /--control-h-compact:\s*24px;/);
  assert.match(tokensCss, /--control-h-row:\s*32px;/);
  assert.match(tokensCss, /--row-h:\s*34px;/);
  assert.match(tokensCss, /--motion-fast:\s*120ms;/);
  assert.match(tokensCss, /--ease-mech:\s*cubic-bezier\(0\.2, 0\.8, 0\.2, 1\);/);
  // 重量与惯性：按下 70ms、松开 180ms、页签滑块 260ms、开关滑块 200ms；阻尼比 0.8 的弹簧（front-matter
  // motion.spring-slide 原样）；按压变形下沉 0.5px 并微缩
  assert.match(tokensCss, /--dur-press:\s*70ms;/);
  assert.match(tokensCss, /--dur-release:\s*180ms;/);
  assert.match(tokensCss, /--dur-slide-tab:\s*260ms;/);
  assert.match(tokensCss, /--dur-slide-knob:\s*200ms;/);
  // 抽屉：高度 0 ↔ auto 与拉手翻转都是 260ms；推入页 200ms
  assert.match(tokensCss, /--dur-drawer:\s*260ms;/);
  assert.match(tokensCss, /--dur-push:\s*200ms;/);
  assert.match(
    tokensCss,
    /--spring-slide: linear\(0, 0\.018 2\.5%, 0\.065 5%, 0\.131 7\.5%, 0\.209 10%, 0\.293 12\.5%, 0\.378 15%, 0\.461 17\.5%, 0\.54 20%, 0\.613 22\.5%, 0\.679 25%, 0\.749 28%, 0\.809 31%, 0\.859 34%, 0\.899 37%, 0\.941 41%, 0\.97 45%, 0\.994 50%, 1\.008 55%, 1\.014 61%, 1\.015 68%, 1\.012 76%, 1\.007 86%, 1\);/,
  );
  assert.match(tokensCss, /--press-transform: translateY\(0\.5px\) scale\(0\.985\);/);
  // 弹簧停稳不弹：曲线单调爬到峰值、过冲 ≤ 3%，末端落回 1
  const stops = [...tokensCss.match(/--spring-slide: linear\(([^;]+)\);/)![1].split(",")].map((p) =>
    Number(p.trim().split(" ")[0]),
  );
  assert.equal(stops[0], 0);
  assert.equal(stops.at(-1), 1);
  assert.ok(Math.max(...stops) <= 1.03, "过冲超过 3%");
  // 减少动效：按下、松开、滑块位移全部即时，没有按压变形
  const reducedTokens = tokensCss.slice(
    tokensCss.indexOf("@media (prefers-reduced-motion: reduce)"),
  );
  for (const name of [
    "dur-press",
    "dur-release",
    "dur-slide-tab",
    "dur-slide-knob",
    "dur-drawer",
    "dur-push",
  ]) {
    assert.match(reducedTokens, new RegExp(`--${name}: 0ms;`), name);
  }
  assert.match(reducedTokens, /--press-transform: none;/);
  // 忙碌刻度：亮的那根走一趟 0.8s（2026-09-25 刻度扫过取代辐条的 1 圈 / 1s）
  assert.match(tokensCss, /--motion-spinner:\s*0\.8s;/);
  assert.match(tokensCss, /--motion-dots:\s*500ms;/);
  // 自创转盘已删，它的时长 token 不该回来
  assert.doesNotMatch(tokensCss, /--motion-rotor/);
  // 窗体是机壳；界面文字不可拖选（D23）
  assert.match(tokensCss, /background: var\(--shell\);/);
  assert.match(tokensCss, /user-select: none;/);
  assert.match(uiCss, /\.ss-selectable,\s*input,\s*textarea,[^{]*\{\s*user-select: text;/);
});

// 2026-09-25 外链并入浅键：手形随下划线一起删除，全应用一律箭头（DESIGN「光标与文字选取」）
test("光标：全应用一律箭头，没有手形；也没有下划线（D23）", () => {
  const css = uiCss.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /cursor:\s*pointer/);
  assert.doesNotMatch(css, /text-decoration:\s*underline/);
});

test("动效：颜色与影子走 120ms 机械缓动，按下 70ms，位移与回位走弹簧；不退化成默认 transition；减少动效时关掉", async () => {
  // 每一段 transition 都必须是这几种之一（默认 ease 是 300ms 淡入淡出的那种手感）：
  // 颜色、底色、透明度、影子 120ms --ease-mech；按下 70ms --ease-mech；
  // 会移动的实物（滑块位移、松开回位、拉手翻转）--spring-slide 配 260 / 200 / 180ms；
  // 抽屉高度 260ms --ease-mech
  const allowed =
    /var\(--(motion-fast|dur-press|dur-drawer)\) var\(--ease-mech\)|var\(--(dur-slide-tab|dur-slide-knob|dur-release|dur-drawer)\) var\(--spring-slide\)/;
  for (const m of uiCss.matchAll(/transition:([^;]+);/g)) {
    const decl = m[1].trim();
    if (decl === "none") continue;
    for (const part of decl.split(/,(?![^(]*\))/)) {
      assert.match(part, allowed, `transition 没用规定的缓动：${part}`);
      // 颜色、透明度不用弹簧
      if (/^\s*(color|background-color|opacity|border-color)\b/.test(part)) {
        assert.doesNotMatch(part, /spring-slide/, part);
      }
    }
  }
  // 缓动曲线只在 tokens.css 里定义：组件样式引用 token，不写 cubic-bezier / linear()
  assert.doesNotMatch(uiCss, /cubic-bezier\(|[^-]linear\(/);
  assert.match(uiCss, /@media \(prefers-reduced-motion: reduce\)/);
  // 刻度扫过（2026-09-25 取代辐条）：亮的那根与余晖按格阶跃走一趟 0.8s，5 / 7 根各自 steps(5) / steps(7)；
  // 辐条的整颗旋转已删。唯一会转的是刷新键按下后的转圈 RefreshSpin（2026-09-30 产品负责人），别处不转
  assert.equal(uiCss.match(/animation: ss-spin\b/g)?.length, 1);
  assert.match(
    cssRule(uiCss, ".ss-refreshspin svg"),
    /animation: ss-spin var\(--motion-spinner\) linear infinite/,
  );
  assert.match(
    cssRule(uiCss, ".ss-spinner--14 .ss-spinner__lit"),
    /animation: ss-sweep var\(--motion-spinner\) steps\(5\) infinite/,
  );
  assert.match(
    cssRule(uiCss, ".ss-spinner--24 .ss-spinner__lit"),
    /animation: ss-sweep var\(--motion-spinner\) steps\(7\) infinite/,
  );
  // 余晖晚一格：同一条动画往回拨 (N-1)/N 趟
  assert.match(
    uiCss,
    /\n\.ss-spinner--14 \.ss-spinner__glow \{\s*animation-delay: calc\(var\(--motion-spinner\) \* -4 \/ 5\);/,
  );
  assert.match(
    uiCss,
    /\n\.ss-spinner--24 \.ss-spinner__glow \{\s*animation-delay: calc\(var\(--motion-spinner\) \* -6 \/ 7\);/,
  );
  // 一趟的位移＝根数 × 格距：3.1 × 5、3.7 × 7
  assert.match(cssRule(uiCss, ".ss-spinner--14"), /--sweep:\s*15\.5px/);
  assert.match(cssRule(uiCss, ".ss-spinner--24"), /--sweep:\s*25\.9px/);
  // 减少动效：刻度不走、全部 ink-mute 静止，文字后的三点每 500ms 增减一点
  const reduced = uiCss.slice(uiCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(
    reduced,
    /\.ss-spinner__lit,\s*\.ss-spinner__glow \{\s*display: none;\s*animation: none;/,
  );
  assert.match(reduced, /\.ss-spinner__tick \{\s*fill: var\(--ink-mute\);/);
  assert.match(
    reduced,
    /\.ss-spinner \+ \*::after,\s*:has\(> \.ss-spinner:last-child\)::after \{[^}]*content: "\.\.\.";[^}]*ss-dots calc\(var\(--motion-dots\) \* 4\) step-end infinite/,
  );
  assert.match(uiCss, /@keyframes ss-dots/);
  assert.doesNotMatch(uiCss, /\.ss-rotor/);
});

// ===== 状态点 =====

test("StateDot 10px 家族：八种各自一个记号，默认带读屏名与 title", () => {
  for (const dot of [
    "linked",
    "missing",
    "own",
    "none",
    "broken",
    "readOnly",
    "blocked",
    "wholeLinked",
  ] as const) {
    const html = render(StateDot, { dot });
    assert.match(html, new RegExp(`data-dot="${dot}"`), dot);
    assert.match(html, /width="10" height="10" viewBox="0 0 10 10"/, dot);
    assert.match(html, new RegExp(`aria-label="${DOT_LABEL[dot]}"`), dot);
    // 不写原生 title（悬停弹系统灰框）：格子的说明由表格的提示框承载
    assert.doesNotMatch(html, / title=/, dot);
    assert.match(html, /role="img"/, dot);
  }
});

test("StateDot 异常：失效＝4 段虚线环、放不进去＝斜杠环 ⊘（无法写入与同名占位同一个，D22）、整个文件夹是链接＝环内箭头", () => {
  // 4 段、段间 1.5：r 4.35 的周长 27.3 四等分
  assert.match(render(StateDot, { dot: "broken" }), /stroke-dasharray="5\.33 1\.5"/);
  assert.match(render(StateDot, { dot: "readOnly" }), /d="M2 8 L8 2"/);
  // ⊝ 删了：同名占位画 ⊘，读屏名说「受阻」（D22，与 Matrix 同一处）
  const blocked = render(StateDot, { dot: "blocked" });
  assert.match(blocked, /d="M2 8 L8 2"/);
  assert.doesNotMatch(blocked, /d="M3 5 H7"/);
  assert.match(blocked, /aria-label="受阻"/);
  assert.match(
    render(StateDot, { dot: "wholeLinked" }),
    /d="M2\.9 5 H7\.1 M5\.3 3\.2 L7\.1 5 L5\.3 6\.8"/,
  );
});

// 2026-09-25：环 1.3px ink-mute（纯墨环让一整表的 ○ 和 ● 抢眼），外径仍 10（r 随描边调到 4.35）；
// 实心、原件的 4px 芯仍是 ink。2026-10-08 #313 R27：未加上的 ○ 调淡调细成 1px ctl-edge（r 4.5，外径仍 10）；
// #455 一墨一灰：失效的虚线环是 ink；受阻 ⊘（blocked、readOnly，环与斜线）与 ○ 同是 ctl-edge 灰；格子上不用 bad。
// #488 D-a：原件不再是环 + 芯（⦿ 退役），与已加上同是 12px 纯实心（r 6），圆心不动
test("StateDot：环 1.3 ink、外径 10；○ 1px ctl-edge；失效 ink、受阻 ctl-edge；已加上与原件 12 实心 ink；无格短横 1.5 ctl-edge", () => {
  for (const dot of ["broken", "blocked", "readOnly", "wholeLinked"] as const) {
    assert.match(
      render(StateDot, { dot }),
      /<circle class="ss-dot__ring" cx="5" cy="5" r="4\.35" stroke-width="1\.3"/,
      dot,
    );
  }
  // ○ 与 ● 同一套节点（#427 刚写入的动效）：都有 ○ 的 1px 细环，● 里它透明、被实心盖住
  for (const dot of ["missing", "linked"] as const) {
    assert.match(
      render(StateDot, { dot }),
      /<circle class="ss-dot__ring" cx="5" cy="5" r="4\.5" stroke-width="1"/,
      dot,
    );
  }
  assert.match(cssRule(uiCss, ".ss-dot__ring"), /stroke:\s*var\(--ink\)/);
  assert.match(cssRule(uiCss, ".ss-dot--missing .ss-dot__ring"), /stroke:\s*var\(--ctl-edge\)/);
  assert.match(cssRule(uiCss, ".ss-dot--linked .ss-dot__ring"), /stroke:\s*var\(--ctl-edge\)/);
  assert.match(cssRule(uiCss, ".ss-dot--broken .ss-dot__ring"), /stroke:\s*var\(--ink\)/);
  assert.match(uiCss, /\.ss-dot--blocked,\s*\.ss-dot--readOnly \{\s*color: var\(--ctl-edge\);/);
  assert.doesNotMatch(
    uiCss.slice(uiCss.indexOf("/* ===== 5. 状态点"), uiCss.indexOf(".ss-dot__halo")),
    /var\(--bad\)/,
  );
  assert.match(cssRule(uiCss, ".ss-dot"), /color:\s*var\(--ink\)/);
  // 原件：12 纯实心（currentColor＝ink），没有环
  const own = render(StateDot, { dot: "own" });
  assert.match(own, /<circle cx="5" cy="5" r="6" stroke="none" fill="currentColor"/);
  assert.doesNotMatch(own, /ss-dot__ring|<mask/);
  // 已加上：12 实心（包在缩放的那一组里）
  assert.match(
    render(StateDot, { dot: "linked" }),
    /<g class="ss-dot__fill"><circle cx="5" cy="5" r="6" stroke="none" fill="currentColor"/,
  );
  // 受阻：斜线 1.3（颜色随记号，ctl-edge），不加粗整个记号
  assert.match(render(StateDot, { dot: "blocked" }), /<path d="M2 8 L8 2" stroke-width="1\.3"/);
  // 无格：8×1.5 短横
  assert.match(render(StateDot, { dot: "none" }), /<path d="M1 5H9" stroke-width="1\.5"/);
  assert.match(cssRule(uiCss, ".ss-dot--none"), /color:\s*var\(--ctl-edge\)/);
  // 禁用：环跟着记号一起转色；刚写入不再给环换色（整格反色撤了，#427）
  assert.match(uiCss, /\.ss-dot\.is-muted \.ss-dot__ring \{\s*stroke: currentColor;/);
  assert.doesNotMatch(uiCss, /\[data-flash\] \.ss-dot__ring \{\s*stroke/);
});

// #427：实心常驻、靠 scale 变；○ 时缩成 0，● 时细环透明；涟漪一层平时透明
test("StateDot ○ / ●：同一套三层（涟漪、细环、实心），实心从中心缩放", () => {
  for (const dot of ["missing", "linked"] as const) {
    const html = render(StateDot, { dot });
    assert.match(
      html,
      /<circle class="ss-dot__ripple" cx="5" cy="5" r="5"><\/circle><circle class="ss-dot__ring"[^>]*><\/circle><g class="ss-dot__fill"><circle cx="5" cy="5" r="6"/,
      dot,
    );
  }
  assert.match(
    cssRule(uiCss, ".ss-dot__fill"),
    /transform-box:\s*fill-box;\s*transform-origin:\s*center/,
  );
  assert.match(cssRule(uiCss, ".ss-dot--missing .ss-dot__fill"), /transform:\s*scale\(0\)/);
  assert.match(uiCss, /\.ss-dot--linked \.ss-dot__ring \{\s*opacity: 0;/);
  const ripple = cssRule(uiCss, ".ss-dot__ripple");
  assert.match(ripple, /fill:\s*var\(--ctl-edge\);\s*stroke:\s*none;\s*opacity:\s*0;/);
  // 首次渲染没有「上一个样子」，不带 data-from
  assert.doesNotMatch(render(StateDot, { dot: "missing" }), /data-from/);
});

// #488 D-a：skill 的软链接是同一颗 12 实心圆里用遮罩挖空一枚链环（#576 起是横放的「⊂—⊃」三笔，描回一成点色），
// 透出格子此刻的底；遮罩挂在缩放组里的圆上，刚写入时链环跟着圆一起长出来。MCP 的 ●、原件、○ 不挂遮罩
test("StateDot 软链接：实心圆里挖空链环（全文档一份遮罩，挂在缩放组里的圆上），只在 link 的 ● 上", async () => {
  const { LINK_MASK_ID, LINK_MASK_SVG } = await import("../src/ui/StateDot.tsx");
  // 遮罩全文档一份（#488 审查 G）：点上只引用，不各带一份
  const html = render(StateDot, { dot: "linked", link: true });
  assert.doesNotMatch(html, /<mask/);
  assert.match(
    html,
    new RegExp(
      `<g class="ss-dot__fill"><circle cx="5" cy="5" r="6" stroke="none" fill="currentColor" mask="url\\(#${LINK_MASK_ID}\\)"`,
    ),
  );
  // 那一份：userSpaceOnUse（每颗点自己 10 方视框的坐标），白底全留、链环黑色挖掉
  assert.match(LINK_MASK_SVG, new RegExp(`<mask id="${LINK_MASK_ID}" maskUnits="userSpaceOnUse"`));
  assert.match(LINK_MASK_SVG, /<rect x="-2" y="-2" width="14" height="14" fill="white"/);
  // #576 画板 2B：横放的「⊂—⊃」三笔（两个半圆括号 + 一横），10 方视框里的坐标，线宽 1.1
  assert.match(LINK_MASK_SVG, /<g fill="none" stroke="black" stroke-width="1\.1"/);
  assert.match(LINK_MASK_SVG, /<path d="M4\.3 3\.4H3\.4a1\.6 1\.6 0 0 0 0 3\.2H4\.3"\/>/);
  assert.match(LINK_MASK_SVG, /<path d="M3\.9 5H6\.1"\/>/);
  // 降对比（#576）：挖空处再用点色描回一成，链环不是满亮的白线；描回的那一层也在缩放组里
  assert.match(
    html,
    /<g class="ss-dot__fill"><circle [^>]*><\/circle><g stroke-width="1\.1" opacity="0\.1"><path d="M4\.3 3\.4H3\.4/,
  );
  assert.match(LINK_MASK_SVG, /^<svg class="ss-dot-defs"/);
  assert.doesNotMatch(cssRule(uiCss, ".ss-dot-defs"), /display:\s*none/);
  // 不挖：MCP 的 ●（不给 link）、原件、没从软链接变来的 ○
  assert.doesNotMatch(render(StateDot, { dot: "linked" }), /mask=/);
  assert.doesNotMatch(render(StateDot, { dot: "own", link: true }), /mask=/);
  assert.doesNotMatch(render(StateDot, { dot: "missing", link: true }), /mask=/);
});

// 2026-09-25 设计系统梳理：16px 版、反色、自带按钮三个分支没人用，删了——外层按钮由表格自己渲染（整格命中）
test("StateDot 只有 10px 一档；可点时外层按钮由调用方给，hoverable 的开 / 关两种与原件出悬停光晕", () => {
  const src = readFileSync(new URL("../src/ui/StateDot.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /size\?:|inverse|onClick|Glyph16|ss-dot-btn"/);
  assert.doesNotMatch(uiCss, /is-inverse/);
  const linked = render(StateDot, { dot: "linked", hoverable: true, label: "点一下关闭" });
  assert.doesNotMatch(linked, /<button/);
  assert.match(linked, /^<span class="ss-dot-wrap" role="img" aria-label="点一下关闭"/);
  assert.match(linked, /data-hoverable=""/);
  assert.match(linked, /class="ss-dot__fill"/);
  const missing = render(StateDot, { dot: "missing", hoverable: true });
  // 光晕：直径 22 的圆，先画、压在点下层
  assert.match(missing, /data-hoverable=""[^>]*><circle class="ss-dot__halo" cx="5" cy="5" r="11"/);
  // 原件点了是删原件（DESIGN「删除原件」）：照常出光晕
  assert.match(render(StateDot, { dot: "own", hoverable: true }), /data-hoverable=""/);
  // 异常点了不是开关：不出光晕
  for (const dot of ["broken", "readOnly", "blocked", "wholeLinked"] as const) {
    const html = render(StateDot, { dot, hoverable: true });
    assert.doesNotMatch(html, /data-hoverable|ss-dot__halo/);
  }
  // 不可点的不出光晕
  assert.doesNotMatch(render(StateDot, { dot: "missing" }), /data-hoverable|ss-dot__halo/);
  // 外层按钮（.ss-dot-btn）的命中区与悬停光晕的规则仍在组件库里
  assert.match(cssRule(uiCss, ".ss-dot-btn"), /min-width:\s*var\(--hit-min\)/);
});

// 悬停时改点本身的两代做法都已退役（真机反馈：点一变就被读成已经点了）——
// 先是 ● 褪成空环，后是 40% 浓度（○ 环内填 40%、● 整颗淡到 40%）
test("StateDot 悬停：点本身不变，只在下层出 hairline 光晕（surface 行带上也看得出）", () => {
  // 未加上的环内不再藏一颗预览实心
  assert.doesNotMatch(render(StateDot, { dot: "missing", hoverable: true }), /ss-dot__preview/);
  assert.doesNotMatch(uiCss, /ss-dot__preview|data-preview/);
  // 悬停 / 键盘聚焦时，选到点（.ss-dot，不含外层按钮 .ss-dot-btn）的规则只许动光晕
  const css = uiCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const hoverRules = [...css.matchAll(/([^{}]*:(?:hover|focus-visible)[^{}]*)\{([^}]*)\}/g)]
    .flatMap(([, sel, body]) => sel.split(",").map((part) => [part.trim(), body] as const))
    .filter(([sel]) => /:(?:hover|focus-visible).*\.ss-dot(?!-btn)/.test(sel));
  assert.ok(hoverRules.length >= 2);
  for (const [sel, body] of hoverRules) {
    assert.match(sel, /\.ss-dot__halo$/, sel);
    assert.match(body, /^\s*opacity:\s*1;\s*$/);
  }
  assert.match(uiCss, /\.ss-dot__halo \{\s*fill: var\(--hairline\);\s*opacity: 0;/);
  assert.doesNotMatch(uiCss, /\.ss-dot__fill[^{]*\{\s*opacity:\s*0;/);
  // 页面不覆盖光晕；刚写入时格子不再变墨底（#427），光晕照常、不再压住
  const matrixCss = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  assert.doesNotMatch(matrixCss, /ss-dot__preview|data-preview|ss-dot__halo|ss-flash/);
  assert.doesNotMatch(uiCss, /\[data-flash\][^{]*\.ss-dot__halo/);
});

test("StateDot 禁用：muted 退到 ctl-edge（刚写入的动效走格子上的 data-flash）", () => {
  assert.match(
    render(StateDot, { dot: "own", muted: true }),
    /class="ss-dot ss-dot--own is-muted"/,
  );
  assert.match(cssRule(uiCss, ".ss-dot.is-muted"), /color:\s*var\(--ctl-edge\)/);
});

// #455 一墨一灰：格子（状态点与表格格子）的规则里，颜色变量只许 ink / ctl-edge（及 currentColor）。
// 豁免：键盘焦点环（accent，焦点指示不算记号）、悬停光晕（hairline / track，是点下层的底，不是记号）
test("格子记号只用 ink 与 ctl-edge 两种颜色", () => {
  const matrixCss = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  const colorProps =
    /(?:^|[;\s])(color|stroke|fill|background(?:-color)?|border(?:-color)?|outline(?:-color)?|box-shadow)\s*:\s*([^;}]+)/g;
  let checked = 0;
  for (const css of [uiCss, matrixCss]) {
    for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
      const selectors = m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
      if (!/\.ss-dot(?![-\w]*btn|-wrap)|\.mx-cell/.test(selectors)) continue;
      if (/__halo|focus/.test(selectors)) continue;
      for (const c of m[2].matchAll(colorProps)) {
        const vars = [...c[2].matchAll(/var\((--[\w-]+)\)/g)].map((v) => v[1]);
        checked += 1;
        for (const v of vars) {
          assert.ok(
            v === "--ink" || v === "--ctl-edge",
            `${selectors.replace(/\s+/g, " ")} { ${c[1]}: ${c[2]} } 用了 ${v}`,
          );
        }
      }
    }
  }
  assert.ok(checked >= 8, `只检查到 ${checked} 条颜色声明，选择器没对上？`);
});

// 2026-09-26：同名 ×2 并进 Tag 的 count 一档（原 DupMark）
test("Tag count：名字后 ×2——12 tabular ink-faint，读屏读「同名：有 2 份」", () => {
  const row = render(Tag, { tone: "count", label: "同名：有 2 份", children: "×2" });
  // 读屏名同时是悬停的提示框（不写原生 title：悬停弹系统灰框）
  assert.match(
    row,
    /^<span class="ss-tipwrap" tabindex="0" aria-describedby="[^"]+"><span class="ss-tag ss-tag--count has-tip" role="img" aria-label="同名：有 2 份">×2<\/span><span id="[^"]+" role="tooltip"[^>]*>同名：有 2 份<\/span><\/span>$/,
  );
  // 计数：12 tabular，不换等宽字族
  assert.match(cssRule(uiCss, ".ss-tag"), /font-family:\s*var\(--font-ui\)/);
  assert.match(cssRule(uiCss, ".ss-tag"), /font-size:\s*var\(--size-label\)/);
  const rule = cssRule(uiCss, ".ss-tag--count");
  assert.match(rule, /font-variant-numeric:\s*tabular-nums/);
  assert.match(rule, /color:\s*var\(--ink-faint\)/);
  // 带提示框：包层接住焦点，title 让给提示框
  const tipped = render(Tag, {
    tone: "count",
    label: "同名：有 2 份",
    tip: "这份 8 KB",
    children: "×2",
  });
  assert.match(
    tipped,
    /<span class="ss-tipwrap" tabindex="0"[^>]*><span class="ss-tag ss-tag--count has-tip" role="img" aria-label="同名：有 2 份">×2/,
  );
  assert.doesNotMatch(uiCss, /\.ss-dup/);
});

// ===== 按钮 =====

test("Button 默认键：paper 面 + raise 抬起（不画描边），原样大小写、字距 0、Barlow 14/500；四态", () => {
  const html = render(Button, { children: "配置网关", onClick: noop });
  assert.match(html, /class="ss-btn"/);
  const rule = cssRule(uiCss, ".ss-btn");
  // 边由投影的 1px 环给，不另画 ctl-border 描边
  assert.match(rule, /border:\s*0/);
  // 变量钩子的默认值就是默认键（托盘经钩子换成系统小按键，2026-09-30）
  assert.match(rule, /background:\s*var\(--key-bg, var\(--paper\)\)/);
  assert.match(rule, /box-shadow:\s*var\(--key-shadow, var\(--raise\)\)/);
  assert.match(rule, /border-radius:\s*var\(--key-radius, var\(--radius-control\)\)/);
  assert.match(rule, /font-family:\s*var\(--font-ui\)/);
  // 键 600 → 500（#313 R2：一页里只有节名是粗的）
  assert.match(rule, /font-weight:\s*var\(--key-weight, var\(--weight-button\)\)/);
  assert.match(rule, /letter-spacing:\s*0/);
  assert.doesNotMatch(rule, /text-transform/);
  assert.match(rule, /height:\s*var\(--control-h\)/);
  // 松开：按压变形 180ms 弹簧回位；影子与底色 120ms 机械缓动
  assert.match(rule, /transform var\(--dur-release\) var\(--spring-slide\)/);
  assert.match(rule, /box-shadow var\(--motion-fast\) var\(--ease-mech\)/);
  assert.match(rule, /background-color var\(--motion-fast\) var\(--ease-mech\)/);
  // 悬停：手靠近，影子略重、不位移，底色不变
  const hover = cssRule(uiCss, ".ss-btn:hover:not(:disabled)");
  assert.match(hover, /box-shadow:\s*var\(--key-shadow-hover, var\(--raise-hover\)\)/);
  assert.doesNotMatch(hover, /background|transform/);
  // 按下：贴近机面——键面 surface、影子收紧、下沉 0.5px 并微缩，70ms（不压扁高度）
  const pressed = cssRule(uiCss, ".ss-btn:active:not(:disabled)");
  assert.match(pressed, /background:\s*var\(--key-bg-pressed, var\(--surface\)\)/);
  assert.match(pressed, /box-shadow:\s*var\(--key-shadow-pressed, var\(--raise-pressed\)\)/);
  assert.match(pressed, /transform:\s*var\(--press-transform\)/);
  assert.match(pressed, /transform var\(--dur-press\) var\(--ease-mech\)/);
  assert.doesNotMatch(pressed, /height/);
});

test("Button 三个尺寸：regular 28 / compact 24 / row 32", () => {
  assert.match(
    render(Button, { children: "重启", size: "compact", onClick: noop }),
    /class="ss-btn ss-btn--compact"/,
  );
  assert.match(
    render(Button, { children: "添加 6 个", size: "row", variant: "primary", onClick: noop }),
    /class="ss-btn ss-btn--primary ss-btn--row"/,
  );
  assert.match(cssRule(uiCss, ".ss-btn--compact"), /height:\s*var\(--control-h-compact\)/);
  assert.match(cssRule(uiCss, ".ss-btn--row"), /height:\s*var\(--control-h-row\)/);
});

test("Button 墨键：ink 底 face 字 + raise-ink 抬起；hover 内沿 1px ink-mute、影子不变；按下影子收紧、底色不变", () => {
  const html = render(Button, { children: "保存", variant: "primary", onClick: noop });
  assert.match(html, /class="ss-btn ss-btn--primary"/);
  // 默认值就是墨键；托盘经 --key-primary-* 钩子换成系统默认键
  const rule = cssRule(uiCss, ".ss-btn--primary");
  assert.match(rule, /background:\s*var\(--key-primary-bg, var\(--ink\)\)/);
  assert.match(rule, /color:\s*var\(--key-primary-ink, var\(--face\)\)/);
  assert.match(rule, /box-shadow:\s*var\(--key-primary-shadow, var\(--raise-ink\)\)/);
  const hover = cssRule(uiCss, ".ss-btn--primary:hover:not(:disabled)");
  assert.match(hover, /box-shadow:\s*var\(--key-primary-shadow, var\(--raise-ink\)\)/);
  assert.match(hover, /outline:\s*var\(--key-primary-hover-outline, 1px solid var\(--ink-mute\)\)/);
  assert.match(hover, /outline-offset:\s*-2px/);
  const pressed = cssRule(uiCss, ".ss-btn--primary:active:not(:disabled)");
  assert.match(pressed, /box-shadow:\s*var\(--key-primary-shadow, var\(--raise-ink-pressed\)\)/);
  assert.match(pressed, /background:\s*var\(--key-primary-bg, var\(--ink\)\)/);
});

test("Button 禁用：必须同时给原因，挂在 title 上；平贴、实线 hairline、ink-faint 字、无投影（D20）", () => {
  const html = render(Button, {
    children: "添加 0 个",
    variant: "primary",
    disabled: true,
    disabledReason: "先点亮一个 agent",
  });
  assert.match(html, /disabled=""/);
  assert.match(html, /role="tooltip"[^>]*>先点亮一个 agent</);
  assert.doesNotMatch(html, / title=/);
  const rule = cssRule(uiCss, ".ss-btn:disabled");
  // 线画在键的外沿（与抬起键的投影环同位）：启用 ↔ 禁用时键不变宽
  assert.match(rule, /outline:\s*var\(--border-disabled\)/);
  assert.match(rule, /outline-offset:\s*0/);
  assert.match(rule, /background:\s*transparent/);
  assert.match(rule, /box-shadow:\s*none/);
  assert.match(rule, /color:\s*var\(--ink-faint\)/);
  assert.doesNotMatch(uiCss, /dashed/);
  // 按不下的东西不离开机面：悬停与按下的规则都排除了禁用
  for (const m of uiCss.matchAll(/\n(\.ss-btn[^{\n]*:(?:hover|active)[^{\n]*)\{/g)) {
    assert.match(m[1], /:not\(:disabled\)/, m[1]);
  }
});

// 2026-09-25 键的三档各有一个意思：安静键（应用内次级、无底无边）与下划线外链（手形光标）都已删，
// `quiet` 改义为浅键＝离开 Sophia（必带 ↗）；旧名 `external` 已删。原来这两条钉的是被取代的规范
test("Button 浅键（离开 Sophia）：平贴的 surface 小键面、13 ink-mute、高 24 左右 8、末尾一律 10px ↗；悬停 paper + raise；按下 raise-pressed", () => {
  const html = render(Button, { children: "打开", variant: "quiet", onClick: noop });
  // ↗ 由组件画，调用方只写动词；没有下划线的包层
  assert.match(
    html,
    /class="ss-btn ss-btn--quiet">打开<svg class="ss-btn__external" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1\.4"/,
  );
  assert.doesNotMatch(html, /ss-btn__text/);
  const rule = cssRule(uiCss, ".ss-btn--quiet");
  assert.match(rule, /gap:\s*3px/);
  assert.match(rule, /height:\s*var\(--control-h-compact\)/);
  assert.match(rule, /padding:\s*0 var\(--space-xs\)/);
  // 静止 surface；底的那一层是 surface 时由它经 --key-quiet-bg 换成 paper（#669）
  assert.match(rule, /background:\s*var\(--key-quiet-bg, var\(--surface\)\)/);
  assert.match(rule, /box-shadow:\s*none/);
  assert.match(rule, /color:\s*var\(--ink-mute\)/);
  assert.match(rule, /font-weight:\s*400/);
  // 不另画边、不改圆角（沿用键的 control 7）、不用负外边距
  assert.doesNotMatch(rule, /border|margin|text-decoration|cursor/);
  const hover = cssRule(uiCss, ".ss-btn--quiet:hover:not(:disabled)");
  assert.match(hover, /background:\s*var\(--paper\)/);
  assert.match(hover, /box-shadow:\s*var\(--raise\)/);
  assert.match(hover, /color:\s*var\(--ink\)/);
  // 按下：影子收紧；按压变形由基础规则给
  assert.match(
    cssRule(uiCss, ".ss-btn--quiet:active:not(:disabled)"),
    /box-shadow:\s*var\(--raise-pressed\)/,
  );
  // surface 底上键面换 paper、仍平贴（#669）：画 surface 底的那一层设 --key-quiet-bg（灰面板、表格行带与勾选中的行）；
  // 深色另加 hairline 细边（--key-quiet-edge）。跟在句子后面的（inline）照旧不垫底（.ss-btn--inline 压掉）
  const matrixCss = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  for (const [css, selector] of [
    [uiCss, ".ss-noticepanel"],
    [matrixCss, ".mx-row.is-selected"],
  ] as const) {
    const host = cssRule(css, selector);
    assert.match(host, /background:\s*var\(--surface\)/, selector);
    assert.match(host, /--key-quiet-bg:\s*var\(--paper\)/, selector);
    assert.match(host, /--key-quiet-edge:\s*var\(--hairline\)/, selector);
  }
  assert.match(matrixCss, /\n\.mx-row\.is-hot,\n\.mx-row\.is-selected \{/);
  assert.match(
    uiCss,
    /@media \(prefers-color-scheme: dark\) \{\s*\.ss-btn--quiet:not\(:disabled\):not\(\.ss-btn--inline\):not\(:focus-visible\) \{\s*outline: 1px solid var\(--key-quiet-edge, transparent\);\s*outline-offset: -1px;/,
  );
  // 旧的按容器写的那条已并入
  assert.doesNotMatch(uiCss, /\.ss-noticepanel \.ss-btn--quiet/);
  // 固定 24：不叠尺寸类
  assert.match(
    render(Button, { children: "在访达中显示", variant: "quiet", size: "compact", onClick: noop }),
    /class="ss-btn ss-btn--quiet">/,
  );
  // 不可用的浅键同禁用键：平贴 hairline（由 .ss-btn:disabled 给），↗ 照画
  const off = render(Button, {
    children: "打开",
    variant: "quiet",
    disabled: true,
    disabledReason: "文件夹已经不在了",
  });
  assert.match(off, /class="ss-btn ss-btn--quiet"[^>]*disabled=""/);
  assert.match(off, /role="tooltip"[^>]*>文件夹已经不在了</);
  assert.match(off, /ss-btn__external/);
  assert.doesNotMatch(uiCss, /ss-btn--link|ss-btn--quiet:disabled|ss-btn--external/);
});

// 2026-10-06 浅键分场景：跟在一句话后面的（`inline`）不垫底、不带左右留白；手靠近照旧浮起
test("Button 句后浅键（inline）：静止不垫底、不带左右留白（负外距保命中区）、行高随句子；悬停照旧 paper + raise；只对浅键", () => {
  const html = render(Button, {
    children: "隐私说明",
    variant: "quiet",
    inline: true,
    onClick: noop,
  });
  assert.match(
    html,
    /class="ss-btn ss-btn--quiet ss-btn--inline">隐私说明<svg class="ss-btn__external"/,
  );
  // 默认键不吃这个开关
  assert.match(
    render(Button, { children: "检查更新", inline: true, onClick: noop }),
    /class="ss-btn">检查更新</,
  );
  const rule = cssRule(uiCss, ".ss-btn--inline");
  assert.match(rule, /background:\s*transparent/);
  assert.match(rule, /padding:\s*2px var\(--space-xxs\)/);
  assert.match(rule, /margin:\s*-2px calc\(-1 \* var\(--space-xxs\)\)/);
  assert.match(rule, /line-height:\s*var\(--leading-caption\)/);
  // 字号随所在那一句（来历行 13、说明 14），不取键的 --key-size
  assert.match(rule, /font-size:\s*inherit/);
  // 写在浅键规则之后（同特异性靠先后压过 surface 底）；悬停的 :hover 特异性更高，照旧浮起
  assert.ok(uiCss.indexOf("\n.ss-btn--inline {") > uiCss.indexOf("\n.ss-btn--quiet {"));
  // surface 底换 paper 走的是 --key-quiet-bg（同一条 .ss-btn--quiet 的值），在灰面板、行带里也照样被它压过
});

// 2026-09-25 提示条一律是纸、墨色浮窗只给提示框：墨面上的浅描边键随墨窗一起删掉
test("没有墨面浅描边键：Button / IconButton 不再有 onDark，样式里没有 is-on-dark", () => {
  assert.doesNotMatch(uiCss, /is-on-dark/);
  assert.doesNotMatch(
    readFileSync(new URL("../src/ui/Button.tsx", import.meta.url), "utf8"),
    /onDark/,
  );
});

test("RefreshSpin（全应用唯一的转圈，只给刷新键）：与图标键同大的一格、没有可见文字，读屏靠 role=status 的 label；减少动效时不转", () => {
  const html = render(RefreshSpin, { label: "正在刷新" });
  assert.match(html, /^<span class="ss-refreshspin" role="status" aria-label="正在刷新"><svg /);
  assert.match(html, /width="12" height="12"/);
  assert.doesNotMatch(html, />正在刷新</);
  assert.match(
    render(RefreshSpin, { label: "x", className: "dsc-popular__glyph" }),
    /class="ss-refreshspin dsc-popular__glyph"/,
  );
  const rule = cssRule(uiCss, ".ss-refreshspin");
  assert.match(rule, /width:\s*var\(--control-h\)/);
  assert.match(rule, /height:\s*var\(--control-h\)/);
  assert.match(rule, /color:\s*var\(--ink-mute\)/);
  const reduced = uiCss.slice(uiCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.ss-refreshspin svg \{\s*animation: none;/);
  // 图标键不再自带忙碌（并分支时 busyLabel 那一套撤掉，统一用 RefreshSpin）
  assert.doesNotMatch(
    readFileSync(new URL("../src/ui/Button.tsx", import.meta.url), "utf8"),
    /busyLabel/,
  );
  assert.doesNotMatch(uiCss, /is-spinning/);
});

test("IconButton：28×28，title 必填，是提示框的字且同时作 aria-label；不带计数", () => {
  const html = render(IconButton, { icon: IconTick(), title: "设置", onClick: noop });
  assert.match(html, /class="ss-iconbtn"/);
  assert.match(html, /role="tooltip"[^>]*>设置</);
  assert.doesNotMatch(html, / title=/);
  assert.match(html, /aria-label="设置"/);
  // 顶栏只剩设置；页签上、图标上都不挂计数（常驻的数字会一直催处理不了的事）
  assert.doesNotMatch(html, /ss-iconbtn__count/);
  assert.doesNotMatch(uiCss, /\.ss-iconbtn__count|\.ss-iconbtn\.has-count/);
  // 工具不是键：图形 ink-mute，悬停 surface 底 + 图形 ink，没有行程
  const rule = cssRule(uiCss, ".ss-iconbtn");
  assert.match(rule, /color:\s*var\(--ink-mute\)/);
  assert.match(rule, /border-radius:\s*var\(--radius-control\)/);
  assert.doesNotMatch(rule, /box-shadow/);
  const hover = cssRule(uiCss, ".ss-iconbtn:hover:not(:disabled)");
  assert.match(hover, /background:\s*var\(--surface\)/);
  assert.match(hover, /color:\s*var\(--ink\)/);
  assert.doesNotMatch(uiCss, /\.ss-iconbtn:active/);
});

test("AddButton：开始一个添加流程只有「+ 名词」这一种长相；+ 是词表里的 IconPlus 缩到 12，不另画一枚", () => {
  const html = render(AddButton, { noun: "skill", label: "添加 skill", onClick: noop });
  assert.match(html, /class="ss-btn ss-btn--add"/);
  // 整句只给读屏：键上「+ 名词」已说全，不出提示框，也不写原生 title
  assert.match(html, /aria-label="添加 skill"/);
  assert.doesNotMatch(html, / title=|role="tooltip"/);
  assert.match(
    html,
    /<svg width="12" height="12" viewBox="0 0 16 16"[^>]*><path d="M8 2\.6v10\.8M2\.6 8h10\.8"><\/path><\/svg>skill</,
  );
  // 尺寸只有工具行 28 一档（没人用的 size 删了）
  assert.doesNotMatch(
    readFileSync(new URL("../src/ui/Button.tsx", import.meta.url), "utf8"),
    /size\?: "regular" \| "compact"/,
  );
});

// 2026-09-25：纯图标的工具只走 IconButton，Button 的无字写法删了
test("Button 一定有字：没有纯图标变体", () => {
  assert.doesNotMatch(uiCss, /ss-btn--icon/);
  assert.doesNotMatch(
    readFileSync(new URL("../src/ui/Button.tsx", import.meta.url), "utf8"),
    /ss-btn--icon|children\?: never/,
  );
});

// ===== 开关与复选框 =====

// 2026-09-25 开关改拉姆斯版：槽 34×20 recess、滑块 16、行程 14、刻线 8×2 只在开时露出；开关内的指示点与
// 关态灰刻条都删了（原用例钉的 40×20、track 底、12×6 刻条、内含指示点是被取代的规范）
test("Switch regular 34×20 / compact 28×16：role=switch，读屏名必填；槽 + 一道刻线 + 抬起的滑块，旁边不点指示点", () => {
  const regular = render(Switch, {
    checked: true,
    onChange: noop,
    label: "启用 Codex 的第三方模型",
  });
  assert.match(
    regular,
    /role="switch" aria-checked="true" aria-label="启用 Codex 的第三方模型" class="ss-switch ss-switch--regular is-on"/,
  );
  assert.doesNotMatch(regular, /ss-indicator/);
  assert.match(
    regular,
    /<span class="ss-switch__track" aria-hidden="true"><span class="ss-switch__scribe"><\/span><span class="ss-switch__knob"><\/span><\/span>/,
  );
  const compact = render(Switch, {
    checked: false,
    onChange: noop,
    size: "compact",
    label: "新出现的自动加到",
  });
  assert.match(compact, /aria-checked="false"/);
  assert.match(compact, /class="ss-switch ss-switch--compact"/);
  assert.doesNotMatch(compact, /ss-indicator/);
  const base = cssRule(uiCss, ".ss-switch");
  assert.match(base, /--groove-w:\s*34px/);
  assert.match(base, /--groove-h:\s*20px/);
  assert.match(base, /--knob:\s*16px/);
  assert.match(base, /--scribe-w:\s*8px/);
  assert.match(base, /--scribe-h:\s*2px/);
  assert.match(base, /--scribe-left:\s*7px/);
  assert.match(base, /--travel:\s*14px/);
  const small = cssRule(uiCss, ".ss-switch--compact");
  assert.match(small, /--groove-w:\s*28px/);
  assert.match(small, /--groove-h:\s*16px/);
  assert.match(small, /--knob:\s*12px/);
  assert.match(small, /--scribe-w:\s*8px/); // 与标准开关同一道刻线（6×2 在行里看不见）
  assert.match(small, /--scribe-h:\s*2px/);
  assert.match(small, /--scribe-left:\s*4px/);
  assert.match(small, /--travel:\s*12px/);
  // 槽：关着深一档 track（机面上看得见，#319）、开着 recess 凹面（与页签槽、搜索框同一种）、5 圆角、内凹；
  // 滑块：paper、4 圆角、raise 抬起（不画描边）
  const track = cssRule(uiCss, ".ss-switch__track");
  assert.match(track, /background:\s*var\(--track\)/);
  assert.match(cssRule(uiCss, ".ss-switch.is-on .ss-switch__track"), /var\(--recess\)/);
  // 圆角、滑块面、刻线色：默认值照旧，托盘的系统样式开关经变量钩子换（2026-09-30）
  assert.match(track, /border-radius:\s*var\(--switch-track-radius, var\(--radius-track\)\)/);
  assert.match(track, /box-shadow:\s*var\(--recess-track\)/);
  const knob = cssRule(uiCss, ".ss-switch__knob");
  assert.match(knob, /background:\s*var\(--switch-knob, var\(--paper\)\)/);
  assert.doesNotMatch(knob, /border:/);
  assert.match(knob, /border-radius:\s*var\(--switch-knob-radius, var\(--radius-knob\)\)/);
  assert.match(knob, /box-shadow:\s*var\(--raise\)/);
  assert.match(knob, /width:\s*var\(--knob\)/);
  assert.match(knob, /top:\s*2px/);
  assert.match(knob, /left:\s*2px/);
  // 滑块面上不画纹（产品负责人：竖线去掉）——一块干净的白滑块
  assert.doesNotMatch(uiCss, /ss-switch__grip|--grip-h/);
  // 刻线：一道 accent 橙线，竖直居中（20 高槽 top 9、16 高槽 top 7），1px 圆角；关着时被滑块盖住
  const scribe = cssRule(uiCss, ".ss-switch__scribe");
  assert.match(scribe, /background:\s*var\(--switch-scribe, var\(--accent\)\)/);
  assert.match(scribe, /top:\s*calc\(\(var\(--groove-h\) - var\(--scribe-h\)\) \/ 2\)/);
  assert.match(scribe, /left:\s*var\(--scribe-left\)/);
  assert.match(scribe, /border-radius:\s*var\(--radius-scribe\)/);
  // 灰刻条已删
  assert.doesNotMatch(uiCss, /ss-switch__scribe--(on|off)|--scribe-off/);
  // 旧的胶囊开关尺寸不该回来
  assert.doesNotMatch(uiCss, /ss-switch--(page|inline)/);
});

// 2026-09-25：指示点只剩「开」一态（侧栏 agent 名后），外一圈 2px 灯罩环；关态灰点、不可用空心、紧凑档都删了
test("Indicator：6px accent 圆点 + 2px 灯罩环（--accent-halo）；关着由调用方不渲染；橙只出现在开关与指示点", () => {
  // 只剩「开」一态：没有 on 这个参数，关着就不渲染它
  const src = readFileSync(new URL("../src/ui/Switch.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /on\?: boolean/);
  assert.equal(
    render(Indicator, {}),
    '<span class="ss-indicator is-on" aria-hidden="true"></span>',
  );
  assert.match(
    render(Indicator, { label: "第三方模型开着" }),
    /class="ss-indicator is-on" role="img" aria-label="第三方模型开着"/,
  );
  const rule = cssRule(uiCss, ".ss-indicator");
  assert.match(rule, /width:\s*6px/);
  assert.match(rule, /height:\s*6px/);
  assert.match(rule, /background:\s*var\(--accent\)/);
  assert.match(rule, /box-shadow:\s*0 0 0 2px var\(--accent-halo\)/);
  assert.doesNotMatch(uiCss, /ss-indicator--compact|ss-indicator\.is-disabled/);
  // 橙与灯罩色的规则只在开关、指示点与焦点（#313 R8：焦点环 1px accent）的选择器里
  const css = uiCss.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*var\(--accent(?:-halo)?\)[^{}]*)\}/g)) {
    for (const sel of m[1].split(","))
      assert.match(sel, /\.ss-switch|\.ss-indicator|:focus-visible/, sel);
  }
});

test("Switch 重量：位置 translate 200ms 弹簧停靠；悬停影子略重；按住 / 拖动中贴近槽底；刻条判定后 120ms 换色", () => {
  const knob = cssRule(uiCss, ".ss-switch__knob");
  assert.match(knob, /translate var\(--dur-slide-knob\) var\(--spring-slide\)/);
  assert.match(knob, /transform var\(--dur-release\) var\(--spring-slide\)/);
  assert.match(knob, /box-shadow var\(--motion-fast\) var\(--ease-mech\)/);
  assert.match(cssRule(uiCss, ".ss-switch.is-on .ss-switch__knob"), /translate:\s*var\(--travel\)/);
  // 旧的 120ms 过冲关键帧已由弹簧取代
  assert.doesNotMatch(uiCss, /ss-knob-(on|off)|is-moved/);
  assert.match(
    cssRule(uiCss, ".ss-switch:hover:not(:disabled) .ss-switch__knob"),
    /box-shadow:\s*var\(--raise-hover\)/,
  );
  const pressed = cssRule(uiCss, ".ss-switch:active:not(:disabled) .ss-switch__knob");
  assert.match(pressed, /box-shadow:\s*var\(--raise-pressed\)/);
  assert.match(pressed, /transform:\s*var\(--press-transform\)/);
  assert.match(pressed, /transform var\(--dur-press\) var\(--ease-mech\)/);
  assert.match(
    uiCss,
    /\.ss-switch:active:not\(:disabled\) \.ss-switch__knob,\s*\.ss-switch\.is-dragging \.ss-switch__knob \{/,
  );
  // 拖动中滑块跟手，位移不走弹簧
  // 取最后一条：前一条是与 :active 分组的那条，后一条才是拖动单独的过渡
  const dragging = [
    ...uiCss.matchAll(/\n\.ss-switch\.is-dragging \.ss-switch__knob \{([^}]*)\}/g),
  ].at(-1)?.[1];
  assert.ok(dragging);
  assert.doesNotMatch(dragging, /translate/);
  // 刻线只在开时露出，判定后 120ms 机械缓动换过来（颜色不用弹簧）；拖动中不跟手
  const scribe = cssRule(uiCss, ".ss-switch__scribe");
  assert.match(scribe, /opacity:\s*0/);
  assert.match(scribe, /transition:\s*opacity var\(--motion-fast\) var\(--ease-mech\)/);
  assert.match(uiCss, /\.ss-switch\.is-on \.ss-switch__scribe \{\s*opacity: 1;/);
  // 槽上可拖：触控不让浏览器拿去滚动
  assert.match(cssRule(uiCss, ".ss-switch__track"), /touch-action:\s*none/);
  // 静态渲染：没在拖，不带 is-dragging、没有内联位移
  const html = render(Switch, { checked: true, onChange: noop, label: "x" });
  assert.doesNotMatch(html, /is-dragging|style=/);
});

test("Switch 禁用：带原因；平贴、无投影、不响应悬停按住与拖", () => {
  const html = render(Switch, {
    checked: false,
    onChange: noop,
    label: "x",
    disabledReason: "Codex 还没装",
  });
  assert.match(html, /disabled=""/);
  assert.match(html, /role="tooltip"[^>]*>Codex 还没装</);
  assert.doesNotMatch(html, / title=/);
  // 不可用：槽透明 + hairline 环；滑块 recess、无底边；刻线 hairline；开关旁没有指示点
  assert.doesNotMatch(html, /ss-indicator/);
  assert.match(
    cssRule(uiCss, ".ss-switch:disabled .ss-switch__scribe"),
    /background:\s*var\(--hairline\)/,
  );
  const track = cssRule(uiCss, ".ss-switch:disabled .ss-switch__track");
  assert.match(track, /background:\s*transparent/);
  assert.match(track, /outline:\s*1px solid var\(--hairline\)/);
  const knob = cssRule(uiCss, ".ss-switch:disabled .ss-switch__knob");
  assert.match(knob, /background:\s*var\(--recess\)/);
  assert.match(knob, /border:\s*var\(--border-disabled\)/);
  // 平贴：无投影；不响应悬停、按住（规则都排除了 :disabled）
  assert.match(knob, /box-shadow:\s*none/);
  // 拖不动：槽上不挂指针处理（静态渲染看不到事件，这里看规则：悬停与按住都带 :not(:disabled)）
  for (const m of uiCss.matchAll(/\n(\.ss-switch:(?:hover|active)[^{\n]*)[{,]/g)) {
    assert.match(m[1], /:not\(:disabled\)/, m[1]);
  }
});

// 2026-09-25 勾选框定稿：14 方（真机走查由 16 改小）、未勾平贴 paper 白面 + ink-faint 内环（真机走查后由 surface 改白）、手靠近 raise-hover、勾上墨底白勾
// （10px / 1.8 统一对勾）、半选 8×2 短横，命中区 24。原用例钉的 13 方、paper 底是被取代的规范
test("Checkbox 14px：未勾 / 手靠近 / 勾上 / 半选 / 不可选；与 CheckMark 同一个记号；行悬停钩子 data-checkrow", async () => {
  assert.match(
    render(Checkbox, { checked: false, label: "defuddle" }),
    /role="checkbox" aria-checked="false"/,
  );
  const on = render(Checkbox, { checked: true, label: "defuddle" });
  assert.match(on, /class="ss-checkbox is-on"/);
  // 勾上的记号就是统一对勾
  assert.match(
    on,
    /<svg class="ss-tick" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1\.8" stroke-linecap="round" stroke-linejoin="round"[^>]*><path d="M2 5\.3 4\.1 7\.4 8 2\.8"><\/path><\/svg>/,
  );
  const mixed = render(Checkbox, { checked: "mixed", label: "全选" });
  assert.match(mixed, /aria-checked="mixed"/);
  // 半选：8×2 短横
  assert.match(mixed, /stroke-width="2"[^>]*><path d="M1 5h8"><\/path>/);
  const off = render(Checkbox, { checked: false, label: "docx", disabledReason: "已添加" });
  assert.match(off, /disabled=""/);
  assert.match(off, /role="tooltip"[^>]*>已添加</);
  assert.doesNotMatch(off, / title=/);
  const rule = cssRule(uiCss, ".ss-checkbox");
  assert.match(rule, /width:\s*14px/);
  assert.match(rule, /height:\s*14px/);
  // 勾选框是记号：mark 4 圆角；未勾＝平贴的 paper 白面 + 1px ink-faint 内环；对勾是 face
  assert.match(rule, /border-radius:\s*var\(--radius-mark\)/);
  assert.match(rule, /border:\s*1px solid var\(--ink-faint\)/);
  assert.match(rule, /background:\s*var\(--paper\)/);
  assert.match(rule, /color:\s*var\(--face\)/);
  // 未勾平贴：不投影（影子只在手靠近时出）
  assert.doesNotMatch(rule, /box-shadow:/);
  // 手靠近：paper + raise-hover。悬停它自己，或悬停带 data-checkrow 的行（统一钩子）
  const near = uiCss.match(
    /\.ss-checkbox:hover:not\(:disabled\):not\(\.is-on\):not\(\.is-mixed\),\s*\[data-checkrow\]:hover \.ss-checkbox:not\(:disabled\):not\(\.is-on\):not\(\.is-mixed\) \{([^}]*)\}/,
  );
  assert.ok(near, "缺少勾选框的手靠近规则（含 data-checkrow 行悬停钩子）");
  assert.match(near[1], /background:\s*var\(--paper\)/);
  assert.match(near[1], /box-shadow:\s*var\(--raise-hover\)/);
  // 勾上 / 半选：墨底、无内环、平贴
  const checked = cssRule(uiCss, ".ss-checkbox.is-on");
  assert.match(checked, /background:\s*var\(--ink\)/);
  assert.match(checked, /border-color:\s*transparent/);
  assert.match(checked, /box-shadow:\s*none/);
  // 按下：按压变形
  assert.match(
    cssRule(uiCss, ".ss-checkbox:active:not(:disabled)"),
    /transform:\s*var\(--press-transform\)/,
  );
  // 不可选：平贴、ctl-edge 边、没勾的方框里一道斜线（同矩阵「用不了」的 ⊘；2026-10-08 产品负责人定），禁用记号只用这一种灰
  const disabled = cssRule(uiCss, ".ss-checkbox:disabled");
  assert.match(disabled, /border-color:\s*var\(--ctl-edge\)/);
  assert.match(disabled, /box-shadow:\s*none/);
  const slash = cssRule(uiCss, ".ss-checkbox:disabled:not(.is-on):not(.is-mixed)::after");
  assert.match(slash, /background:\s*var\(--ctl-edge\)/);
  assert.match(slash, /rotate\(45deg\)/);
  assert.match(cssRule(uiCss, ".ss-checkbox.is-on:disabled"), /background:\s*var\(--ctl-edge\)/);
  // 整行是按钮的列表画出来的方框与 Checkbox 同一个记号
  const { CheckMark } = await import("../src/ui/CheckRow.tsx");
  const drawn = render(CheckMark, { on: true });
  const glyph = (html: string) => html.match(/<svg[\s\S]*<\/svg>/)?.[0];
  assert.ok(glyph(on));
  assert.equal(glyph(drawn), glyph(on));
  assert.equal(
    glyph(render(CheckMark, { on: "mixed" })),
    glyph(render(Checkbox, { checked: "mixed", label: "x" })),
  );
  // 命中区用伪元素撑到 24（14 + 5 × 2），不动 border
  assert.match(cssRule(uiCss, ".ss-checkbox::before"), /inset:\s*-5px/);
});

test("✓ 只有一种画法：IconTick 10px / 1.8（旧名 IconCheck 已删），不再按 16px 另画", () => {
  const tick = render(IconTick, {});
  assert.match(tick, /viewBox="0 0 10 10"/);
  assert.match(tick, /stroke-width="1\.8"/);
  assert.match(tick, /d="M2 5\.3 4\.1 7\.4 8 2\.8"/);
});

// ===== 页签滑槽 =====

test("Tabs：surface 槽 + recess-tabs 内凹 + 10 圆角、内边距 3；页签高 28、左右 16、Barlow 15 / 400 ink-faint、标签原样、选中 500 ink", () => {
  const html = render(Tabs, {
    items: [
      { id: "skills", label: "Skills" },
      { id: "mcp", label: "MCP" },
    ],
    value: "skills",
    onChange: noop,
    label: "功能",
  });
  // 导航语义：nav + 当前页 aria-current；首帧（静态渲染）还没量到滑块位置
  assert.match(html, /^<nav class="ss-tabs" aria-label="功能">/);
  assert.match(html, /<span class="ss-tabs__thumb" aria-hidden="true"><\/span>/);
  assert.match(
    html,
    /<button type="button" class="ss-tabs__tab is-on" aria-current="page">Skills<\/button>/,
  );
  assert.match(html, /<button type="button" class="ss-tabs__tab">MCP<\/button>/);
  const track = cssRule(uiCss, ".ss-tabs");
  assert.match(track, /background:\s*var\(--surface\)/);
  assert.match(track, /box-shadow:\s*var\(--recess-tabs\)/);
  assert.match(track, /border-radius:\s*var\(--radius-tab-track\)/);
  assert.match(track, /padding:\s*3px/);
  const tab = cssRule(uiCss, ".ss-tabs__tab");
  assert.match(tab, /height:\s*var\(--control-h\)/);
  assert.match(tab, /padding:\s*0 var\(--space-md\)/);
  assert.match(tab, /font-size:\s*var\(--size-nav\)/);
  assert.match(tab, /font-family:\s*var\(--font-ui\)/);
  // 未选 400 ink-faint、选中 500 ink（#313 R2，取代「Condensed 700、选中同重」）
  assert.match(tab, /font-weight:\s*var\(--weight-nav\)/);
  assert.match(tab, /color:\s*var\(--ink-faint\)/);
  // 标签原样：不大写、字距 0（#313 R4）
  assert.doesNotMatch(tab, /text-transform/);
  assert.match(tab, /letter-spacing:\s*0;/);
  assert.match(cssRule(uiCss, ".ss-tabs__tab:hover:not(.is-on)"), /color:\s*var\(--ink\)/);
  const on = cssRule(uiCss, ".ss-tabs__tab.is-on");
  assert.match(on, /color:\s*var\(--ink\)/);
  assert.match(on, /font-weight:\s*500/);
});

test("Tabs 滑块：paper + raise 抬起、7 圆角；位移与变宽 260ms 弹簧；悬停影子略重；按住贴近槽底；量到之前由选中页签自己画", () => {
  const thumb = cssRule(uiCss, ".ss-tabs__thumb");
  assert.match(thumb, /background:\s*var\(--paper\)/);
  assert.doesNotMatch(thumb, /border:/);
  assert.match(thumb, /border-radius:\s*var\(--radius-control\)/);
  assert.match(thumb, /box-shadow:\s*var\(--raise\)/);
  // 位置用 translate，按压用 transform，互不打架
  assert.match(thumb, /translate:\s*var\(--thumb-x, 0\)/);
  assert.match(thumb, /translate var\(--dur-slide-tab\) var\(--spring-slide\)/);
  assert.match(thumb, /width var\(--dur-slide-tab\) var\(--spring-slide\)/);
  assert.match(thumb, /transform var\(--dur-release\) var\(--spring-slide\)/);
  assert.match(
    cssRule(uiCss, ".ss-tabs:has(.ss-tabs__tab.is-on:hover) .ss-tabs__thumb"),
    /box-shadow:\s*var\(--raise-hover\)/,
  );
  const pressed = cssRule(uiCss, ".ss-tabs:has(.ss-tabs__tab:active) .ss-tabs__thumb");
  assert.match(pressed, /box-shadow:\s*var\(--raise-pressed\)/);
  assert.match(pressed, /transform:\s*var\(--press-transform\)/);
  assert.match(pressed, /transform var\(--dur-press\) var\(--ease-mech\)/);
  // 没量到：不画滑块，选中页签自己带纸面 + 抬起——首帧不闪
  assert.match(cssRule(uiCss, ".ss-tabs:not(.has-thumb) .ss-tabs__thumb"), /display:\s*none/);
  const fallback = cssRule(uiCss, ".ss-tabs:not(.has-thumb) .ss-tabs__tab.is-on");
  assert.match(fallback, /background:\s*var\(--paper\)/);
  assert.match(fallback, /box-shadow:\s*var\(--raise\)/);
  // 页签之间没有竖线、没有下划线
  assert.doesNotMatch(tab(), /border-(left|right|bottom):/);
  // 减少动效：滑块即时到位
  const reduced = uiCss.slice(uiCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.ss-tabs__thumb,/);
  function tab() {
    return cssRule(uiCss, ".ss-tabs__tab");
  }
});

// ===== 片与标签 =====

// 2026-09-25 来源筛选＝一排浅胶囊，选中的是墨色：recess 底、无边、高 26、不带计数与图标。
// 原用例钉的透明底 + ctl-border、28 高、计数是被取代的规范
test("Chip 来源胶囊：recess 底、13 ink-mute、高 26 左右 10、无边无投影；悬停 surface + ink；选中墨色（字重不跳），选中的悬停不变；可带计数（12 tabular，选中 ctl-border），不带图标", () => {
  const html = render(Chip, { children: "WeiboAP", onClick: noop });
  assert.match(html, /class="ss-chip"/);
  assert.match(html, /aria-pressed="false"/);
  // 不给计数就只写名字（`全部`）；没有图标
  assert.equal(
    html,
    // 不可选的原因经 ReasonTip：能选时包层不占盒（与键同一棵树，禁用 / 解禁不重挂）
    '<span class="ss-tipwrap is-idle"><button type="button" class="ss-chip" aria-pressed="false"><span class="ss-chip__label">WeiboAP</span></button></span>',
  );
  // 计数跟在名字后：12 tabular，没选 ink-faint、选中 ctl-border；名字与数间距 6
  assert.match(
    render(Chip, { children: "WeiboAP", count: 27, onClick: noop }),
    /<span class="ss-chip__label">WeiboAP<\/span><span class="ss-chip__count">27<\/span>/,
  );
  const count = cssRule(uiCss, ".ss-chip__count");
  assert.match(count, /font-size:\s*var\(--size-label\)/);
  assert.match(count, /font-variant-numeric:\s*tabular-nums/);
  assert.match(count, /color:\s*var\(--ink-faint\)/);
  assert.match(
    cssRule(uiCss, ".ss-chip.is-selected .ss-chip__count"),
    /color:\s*var\(--ctl-border\)/,
  );
  assert.match(cssRule(uiCss, ".ss-chip"), /gap:\s*6px/);
  assert.match(
    render(Chip, { children: "WeiboAP", selected: true, onClick: noop }),
    /class="ss-chip is-selected" aria-pressed="true"/,
  );
  const rule = cssRule(uiCss, ".ss-chip");
  assert.match(rule, /border-radius:\s*var\(--radius-pill\)/);
  assert.match(rule, /height:\s*var\(--control-h-chip\)/);
  assert.match(rule, /padding:\s*0 10px/);
  assert.match(rule, /border:\s*0/);
  assert.match(rule, /background:\s*var\(--recess\)/);
  assert.match(rule, /color:\s*var\(--ink-mute\)/);
  assert.match(rule, /font-size:\s*var\(--size-caption\)/);
  assert.match(rule, /font-weight:\s*400/);
  // 胶囊是切换状态，不是键：不投影
  assert.doesNotMatch(uiCss.replace(/\/\*[\s\S]*?\*\//g, ""), /\.ss-chip[^{]*\{[^}]*box-shadow/);
  const hover = cssRule(uiCss, ".ss-chip:hover:not(:disabled)");
  assert.match(hover, /background:\s*var\(--surface\)/);
  assert.match(hover, /color:\s*var\(--ink\)/);
  const selected = cssRule(uiCss, ".ss-chip.is-selected");
  assert.match(selected, /background:\s*var\(--ink\)/);
  assert.match(selected, /color:\s*var\(--face\)/);
  assert.doesNotMatch(selected, /font-weight/);
  // 单选里再点选中的那颗不会变：悬停不回应（不加内沿、不换底）
  const selectedHover = cssRule(uiCss, ".ss-chip.is-selected:hover:not(:disabled)");
  assert.match(selectedHover, /background:\s*var\(--ink\)/);
  assert.match(selectedHover, /color:\s*var\(--face\)/);
  assert.doesNotMatch(selectedHover, /outline/);
  assert.doesNotMatch(uiCss, /ss-chip__icon/);
});

test("Chip 不可选：实线 hairline、ink-faint 字，并给出原因", () => {
  const html = render(Chip, {
    children: "Cline",
    disabled: true,
    disabledReason: "这个 agent 还没装",
  });
  assert.match(html, /disabled=""/);
  assert.match(html, /role="tooltip"[^>]*>这个 agent 还没装</);
  assert.doesNotMatch(html, / title=/);
  const rule = cssRule(uiCss, ".ss-chip:disabled");
  assert.match(rule, /outline:\s*var\(--border-disabled\)/);
  assert.match(rule, /background:\s*transparent/);
  assert.match(rule, /color:\s*var\(--ink-faint\)/);
});

// 2026-09-25 模型片：白胶囊高 26（原 24）、左 10 右 8、× 1.4 描边（原 1.2）
test("ModelChip：白胶囊高 26、左 10 右 8，paper + 1px hairline 环；× 9px 1.4 描边、左间距 6；友好名 + 提示框给完整 id", () => {
  const html = render(ModelChip, {
    name: "Opus 4.6",
    id: "anthropic/claude-opus-4-6",
    onRemove: noop,
  });
  // 完整 id 与「移除」都走提示框（等宽 id）；不写原生 title（2026-10-06 真机：悬停弹系统灰框）
  assert.match(html, /^<span class="ss-tipwrap"><span class="ss-modelchip"/);
  assert.match(
    html,
    /role="tooltip"[^>]*><span class="ss-mono[^"]*">anthropic\/claude-opus-4-6<\/span><\/span><\/span>$/,
  );
  assert.match(html, /role="tooltip"[^>]*>移除</);
  assert.doesNotMatch(html, / title=/);
  assert.match(html, />Opus 4\.6</);
  assert.match(html, /aria-label="移除 Opus 4\.6"/);
  // × 是词表里的 IconClose 缩到 9（线宽按比例反算，画出来仍是 1.4），不另画一枚
  assert.match(html, /width="9" height="9" viewBox="0 0 16 16"[^>]*stroke-width="2\.48/);
  assert.match(html, /<path d="M3\.6 3\.6l8\.8 8\.8M12\.4 3\.6l-8\.8 8\.8">/);
  const rule = cssRule(uiCss, ".ss-modelchip");
  assert.match(rule, /height:\s*var\(--control-h-chip\)/);
  assert.match(rule, /gap:\s*6px/);
  // paper 面 + 1px hairline 环：与来源胶囊是两种样子
  assert.match(rule, /background:\s*var\(--paper\)/);
  assert.match(rule, /border:\s*1px solid var\(--hairline\)/);
  assert.match(rule, /padding:\s*0 var\(--space-xs\) 0 10px/);
  assert.doesNotMatch(rule, /box-shadow/);
});

test("Tag：不可点的标识没有框——强 ink 600 / 弱 ink-mute 400", () => {
  assert.match(render(Tag, { children: "同名" }), /class="ss-tag ss-tag--strong"/);
  assert.match(render(Tag, { children: "已添加", tone: "weak" }), /class="ss-tag ss-tag--weak"/);
  assert.doesNotMatch(cssRule(uiCss, ".ss-tag"), /(^|\s)border(-[a-z]+)?:/);
  assert.match(cssRule(uiCss, ".ss-tag--weak"), /color:\s*var\(--ink-mute\)/);
});

test("Tag 可悬停不可点：提示框（aria-describedby），不加点状下划线（D21）", () => {
  const html = render(Tag, { children: "2 份不一样", tip: "url 不同" });
  assert.match(html, /class="ss-tag ss-tag--strong has-tip"/);
  assert.match(html, /tabindex="0" aria-describedby="[^"]+"/);
  assert.match(html, /role="tooltip"[^>]*>url 不同</);
  assert.doesNotMatch(cssRule(uiCss, ".ss-tag.has-tip"), /text-decoration/);
  assert.doesNotMatch(uiCss, /dotted/);
});

// ===== 提示框 =====

test("Tooltip：黑窗白字 12，内边距 6 8，最大宽 240；内容作 aria-describedby", () => {
  const html = render(Tooltip, {
    content: "点一下开启",
    shortcut: "空格",
    context: "table",
    children: createElement("button", { type: "button" }, "格"),
  });
  const id = html.match(/role="tooltip"/) && html.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(id, "触发控件要挂 aria-describedby");
  assert.match(html, new RegExp(`id="${id}" role="tooltip"`));
  assert.match(
    html,
    /点一下开启<span class="ss-tip__keyhint"> · <span class="ss-tip__key">空格<\/span><\/span>/,
  );
  // 快捷键只给键盘：默认不显示；打开那一刻焦点在触发控件里、最近一次操作是按键（inputModality）就挂 is-keyed 才显示
  assert.match(cssRule(uiCss, ".ss-tip__keyhint"), /display:\s*none/);
  assert.match(cssRule(uiCss, ".ss-tip.is-keyed .ss-tip__keyhint"), /display:\s*inline/);
  // 静止时不显示；原生 title 不作唯一说明
  assert.doesNotMatch(html, /is-open/);
  const rule = cssRule(uiCss, ".ss-tip");
  assert.match(rule, /padding:\s*6px var\(--space-xs\)/);
  assert.match(rule, /max-width:\s*240px/);
  assert.match(rule, /background:\s*var\(--ink\)/);
  assert.match(rule, /font-size:\s*var\(--size-label\)/);
  assert.match(cssRule(uiCss, ".ss-tip--top"), /bottom:\s*calc\(100% \+ 6px\)/);
});

test("Tooltip 图层：打开的气泡浮在 body 上（fixed），盖过侧栏、吸顶区与确认弹窗；收着时留在包层里", () => {
  // 服务端渲染（收着）：气泡就在包层里，aria-describedby 指得到它
  const html = render(Tooltip, {
    content: "computer-use 在这里没有能写进或移除的",
    children: createElement("button", { type: "button" }, "框"),
  });
  const id = html.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(id);
  assert.match(html, new RegExp(`<span id="${id}" role="tooltip" class="ss-tip ss-tip--top">`));
  // 打开时：fixed、位置由 placeTip 写进 top / left，侧位类不再起作用；最大宽让窗口四边各 16
  const floating = cssRule(uiCss, ".ss-tip.is-floating");
  assert.match(floating, /position:\s*fixed/);
  assert.match(floating, /inset:\s*auto/);
  assert.match(floating, /transform:\s*none/);
  assert.match(floating, /max-width:\s*min\(240px, calc\(100vw - 32px\)\)/);
  // z：最高一层——层级只从 tokens.css 的梯子取，组件里不写数字
  assert.match(cssRule(uiCss, ".ss-tip"), /z-index:\s*var\(--z-tip\)/);
  assert.match(cssRule(uiCss, ".ss-confirm-layer"), /z-index:\s*var\(--z-confirm\)/);
  assert.match(cssRule(uiCss, ".ss-floattoast"), /z-index:\s*var\(--z-toast\)/);
  assert.match(cssRule(uiCss, ".ss-pushed"), /z-index:\s*var\(--z-pushed\)/);
  const layerCss = readFileSync(new URL("../src/ui/FloatingLayer.css", import.meta.url), "utf8");
  for (const css of [uiCss, layerCss]) assert.doesNotMatch(css, /z-index:\s*\d/);
  // 单行的那几句：不受 240 上限，窗口放不下才折行
  assert.match(
    render(Tooltip, {
      content: "重启 Codex 桌面应用让改动生效，进行中的对话会中断",
      nowrap: true,
      align: "end",
      children: createElement("button", { type: "button" }, "重启生效"),
    }),
    /class="ss-tip ss-tip--top ss-tip--nowrap"/,
  );
  assert.match(
    cssRule(uiCss, ".ss-tip.ss-tip--nowrap.is-floating"),
    /max-width:\s*calc\(100vw - 32px\)/,
  );
});

test("Tooltip 最多 8 行（#689）：纯文字行数截断以 … 收尾，结构化内容按 8 行高整行限高，读屏仍是全文", () => {
  const floating = cssRule(uiCss, ".ss-tip.is-floating");
  // 8 行高（13 号字的行高）取代「窗口高减 32」的兜底；窗口比 8 行还矮时仍夹在窗口四边 16 之内
  assert.match(
    floating,
    /max-height:\s*min\(calc\(8 \* var\(--size-label\) \* var\(--leading-caption\) \+ 12px\), calc\(100vh - 32px\)\)/,
  );
  assert.doesNotMatch(floating, /max-height:\s*calc\(100vh - 32px\)/);
  assert.match(floating, /overflow:\s*hidden/);
  // 上下内边距是同为墨底的透明边：裁在边以内，第 9 行露不出半截
  assert.match(floating, /padding-block:\s*0/);
  assert.match(floating, /border-block:\s*6px solid transparent/);
  // 纯文字：第 8 行末尾 …
  const clamp = cssRule(uiCss, ".ss-tip.ss-tip--clamp.is-floating");
  assert.match(clamp, /display:\s*-webkit-box/);
  assert.match(clamp, /-webkit-box-orient:\s*vertical/);
  assert.match(clamp, /-webkit-line-clamp:\s*8/);
  // 哪些走行数截断：只有纯文字、没有快捷键的
  const long = "Browser automation CLI for AI agents. ".repeat(30).trim();
  assert.equal(tipClamps(long), true);
  assert.equal(tipClamps("agent-browser"), true);
  assert.equal(tipClamps(long, "空格"), false);
  assert.equal(tipClamps(createElement("b", null, "x")), false);
  assert.equal(tipClamps(undefined), false);
  // 结构化内容被裁到时收到最后一整行：行下沿 19.5 的倍数，几条之间有 4 的间隙时裁切线落在行中间也不露半行
  assert.equal(wholeLinesHeight([19.5, 39, 58.5], 0, 156), 58.5);
  assert.equal(wholeLinesHeight([19.5, 43, 66, 89.5, 112.5, 136, 159], 0, 156), 136);
  assert.equal(wholeLinesHeight([110, 130.5, 150, 171], 100, 160), 50);
  assert.equal(wholeLinesHeight([], 0, 156), 0);
  // 收着时（服务端渲染）不挂截断类；长说明整段都在气泡里，读屏照旧读到全文
  const html = render(Tooltip, {
    content: long,
    children: createElement("button", { type: "button" }, "卡"),
  });
  const id = html.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(id);
  assert.match(
    html,
    new RegExp(`<span id="${id}" role="tooltip" class="ss-tip ss-tip--top">${long}</span>`),
  );
  assert.doesNotMatch(html, /ss-tip--clamp/);
  // 短文字（名字、路径）照旧完整
  assert.match(
    render(Tooltip, {
      content: "~/.agents/skills/defuddle",
      children: createElement("button", { type: "button" }, "路径"),
    }),
    /role="tooltip" class="ss-tip ss-tip--top">~\/\.agents\/skills\/defuddle<\/span>/,
  );
});

test("Tooltip 时机：表格内 700ms、表格外 400ms", () => {
  assert.equal(TIP_DELAY_MS.table, 700);
  assert.equal(TIP_DELAY_MS.default, 400);
});

// ===== 点了做不了的控件，按下当即说明原因（DESIGN-components「提示框 Tooltip」） =====

/// 禁用控件自带的原因包层：接住焦点、挂 aria-describedby、气泡里是原因
function assertReasonWrap(html: string, reason: string) {
  const id = html.match(
    /^<span class="ss-tipwrap is-explain" tabindex="0" aria-describedby="([^"]+)">/,
  )?.[1];
  assert.ok(id, `禁用控件要自带可聚焦的原因包层：${html}`);
  assert.match(
    html,
    new RegExp(`id="${id}" role="tooltip" class="ss-tip [^"]*">${reason}</span></span>$`),
  );
}

test("禁用的 Switch / Button / IconButton / AddButton / Checkbox 自带原因提示框包层", () => {
  assertReasonWrap(
    render(Switch, { checked: false, onChange: noop, label: "x", disabledReason: "先勾选模型" }),
    "先勾选模型",
  );
  assertReasonWrap(
    render(Button, { children: "保存", disabled: true, disabledReason: "先填地址" }),
    "先填地址",
  );
  assertReasonWrap(
    render(IconButton, { icon: IconTick(), title: "删掉", disabledReason: "还在用" }),
    "还在用",
  );
  assertReasonWrap(
    render(AddButton, { noun: "项目", label: "添加 项目", disabledReason: "正在读取" }),
    "正在读取",
  );
  assertReasonWrap(
    render(Checkbox, { checked: false, label: "全选", disabledReason: "没有可以勾选的行" }),
    "没有可以勾选的行",
  );
  // 方向可选：来源管理页行尾的 × 放下方
  assert.match(
    render(IconButton, {
      icon: IconTick(),
      title: "删掉",
      disabledReason: "还在用",
      tipPlacement: "bottom",
    }),
    /class="ss-tip ss-tip--bottom/,
  );
  // 来源管理页行尾的 ×：原因一句单行
  assert.match(
    render(IconButton, {
      icon: IconTick(),
      title: "删掉",
      disabledReason: "它的原件就在 CardBox 里，删掉原件才会消失",
      tipPlacement: "bottom",
      tipNowrap: true,
    }),
    /class="ss-tip ss-tip--bottom ss-tip--nowrap"/,
  );
});

test("能点的控件：包层不占盒、不出提示框、不抢焦点（禁用 / 解禁是同一棵树，控件不重挂）", () => {
  const html = render(Switch, { checked: true, onChange: noop, label: "x" });
  assert.match(html, /^<span class="ss-tipwrap is-idle"><button [^>]*role="switch"/);
  assert.doesNotMatch(html, /role="tooltip"|tabindex|aria-describedby/);
  assert.match(cssRule(uiCss, ".ss-tipwrap.is-idle"), /display:\s*contents !important/);
});

test("禁用的控件不吃指针，悬停与按下落在包层上；复选框的命中区挪到包层", () => {
  assert.match(cssRule(uiCss, ".ss-tipwrap.is-explain > :disabled"), /pointer-events:\s*none/);
  // 勾选框视觉 14、命中区 24：禁用时包层撑出 5
  assert.match(
    cssRule(uiCss, ".ss-tipwrap.is-explain:has(> .ss-checkbox)::before"),
    /inset:\s*-5px/,
  );
  // 浅键是一颗有键面的键，不再用负外边距伸命中区：包层上也不用挪
  assert.doesNotMatch(uiCss, /\.ss-tipwrap\.is-explain:has\(> \.ss-btn--quiet\)/);
});

test("按下做不了的控件：当即弹出、不等延时，再按收起；钉出的停约 3 秒", () => {
  const opt = { explain: true, yielded: false };
  const pinned = nextTip(TIP_IDLE, "press", opt);
  assert.deepEqual(pinned, { open: true, pinned: true, pressed: false });
  // 再按一下：收起，移开再进来之前不再出
  const closed = nextTip(pinned, "press", opt);
  assert.equal(closed.open, false);
  assert.equal(nextTip(closed, "delay", opt).open, false);
  // 悬停已出的，按下是钉住，不是收起（用户报的：悬停出了、一点就没了）
  const hovered = nextTip(TIP_IDLE, "delay", opt);
  assert.equal(hovered.open, true);
  assert.deepEqual(nextTip(hovered, "press", opt), { open: true, pinned: true, pressed: false });
  // 停够了收起，同样移开前不再出；移开复位
  const expired = nextTip(pinned, "expire", opt);
  assert.equal(expired.open, false);
  assert.equal(nextTip(expired, "delay", opt).open, false);
  assert.equal(nextTip(nextTip(expired, "leave", opt), "delay", opt).open, true);
  // 与格子同一个停留时长
  assert.equal(PINNED_TIP_MS, 3000);
});

test("按下能点的控件：提示框即收起，移开再进来之前不再出", () => {
  const opt = { explain: false, yielded: false };
  const open = nextTip(TIP_IDLE, "delay", opt);
  const pressed = nextTip(open, "press", opt);
  assert.equal(pressed.open, false);
  assert.equal(nextTip(pressed, "delay", opt).open, false);
  assert.equal(nextTip(pressed, "press", opt).open, false);
  assert.equal(nextTip(nextTip(pressed, "leave", opt), "delay", opt).open, true);
});

test("嵌套：里层是禁用原因时外层让位，同时只出一个", () => {
  // 外层（「重启生效」的说明、「打开：…」）被里层占住：悬停到点、按下都不出，已开的收起
  const opt = { explain: false, yielded: true };
  assert.equal(nextTip(TIP_IDLE, "delay", opt).open, false);
  assert.equal(nextTip(TIP_IDLE, "press", opt).open, false);
  const outerOpen = nextTip(TIP_IDLE, "delay", { explain: false, yielded: false });
  assert.equal(nextTip(outerOpen, "yield", { explain: false, yielded: true }).open, false);
  // 结构：外层包层里是禁用开关自带的原因包层；外层的 aria-describedby 转到 <button> 上
  const html = render(Tooltip, {
    content: "打开后，选好的模型会出现在 Codex 的模型列表里",
    children: createElement(Switch, {
      checked: false,
      onChange: noop,
      label: "x",
      disabledReason: "正在处理上一步",
    }),
  });
  const outerId = html.match(/id="([^"]+)" role="tooltip" class="[^"]*">打开/)?.[1];
  assert.ok(outerId);
  assert.match(html, /^<span class="ss-tipwrap"><span class="ss-tipwrap is-explain" tabindex="0"/);
  assert.match(html, new RegExp(`<button [^>]*aria-describedby="${outerId}"[^>]*disabled=""`));
  assert.equal(html.match(/role="tooltip"/g)?.length, 2);
  // 里层没有原因（控件能点）：外层的描述照样转到 <button> 上，里层不把它清掉
  const enabled = render(Tooltip, {
    content: "重启 Codex 桌面应用让改动生效",
    children: createElement(Button, { size: "compact", onClick: noop }, "重启生效"),
  });
  const enabledId = enabled.match(/id="([^"]+)" role="tooltip"/)?.[1];
  assert.ok(enabledId);
  assert.match(enabled, new RegExp(`<button [^>]*aria-describedby="${enabledId}"`));
});

// 2026-09-25 忙碌指示改「刻度扫过」（取代辐条）：一排竖刻线，亮的那根 ink、前一格余晖 ink-mute、静止 ctl-border
test("Spinner 刻度扫过：14 宽 5 根 1.5 × 7 间距 1.6 / 24 宽 7 根 2 × 10 间距 1.7；圆头；必带读屏文本；不用橙", () => {
  const small = render(Spinner, { label: "正在重启 Codex" });
  assert.match(
    small,
    /^<svg class="ss-spinner ss-spinner--14" width="14" height="7" viewBox="0 0 14 7" role="img" aria-label="正在重启 Codex">/,
  );
  const ticks = small.match(/<rect class="ss-spinner__tick"[^>]*>/g) ?? [];
  assert.equal(ticks.length, 5);
  // 居中：总宽 13.9，两边各让 0.05；格距 3.1；圆头（rx＝宽的一半）
  assert.match(ticks[0], /x="0\.05" y="0" width="1\.5" height="7" rx="0\.75"/);
  assert.match(ticks[4], /x="12\.45"/);
  // 余晖与亮的那根从第 0 格起、盖在静止刻线上（先余晖后亮）
  assert.match(
    small,
    /<rect class="ss-spinner__glow" x="0\.05"[^>]*><\/rect><rect class="ss-spinner__lit" x="0\.05"[^>]*><\/rect><\/svg>$/,
  );
  const large = render(Spinner, { size: 24, label: "正在读 3 个位置" });
  assert.match(large, /class="ss-spinner ss-spinner--24" width="24" height="10"/);
  const bigTicks = large.match(/<rect class="ss-spinner__tick"[^>]*>/g) ?? [];
  assert.equal(bigTicks.length, 7);
  assert.match(bigTicks[0], /x="-0\.1" y="0" width="2" height="10" rx="1"/);
  assert.match(bigTicks[6], /x="22\.1"/);
  // 颜色：静止 ctl-border、亮 ink、余晖 ink-mute；不用橙
  assert.match(cssRule(uiCss, ".ss-spinner__tick"), /fill:\s*var\(--ctl-border\)/);
  assert.match(cssRule(uiCss, ".ss-spinner__lit"), /fill:\s*var\(--ink\)/);
  assert.match(cssRule(uiCss, ".ss-spinner__glow"), /fill:\s*var\(--ink-mute\)/);
  assert.doesNotMatch(uiCss, /\.ss-spinner[^{]*\{[^}]*accent/);
  // 辐条已删：没有 <line>、没有旋转
  assert.doesNotMatch(small + large, /<line/);
});

test("TruncTip：内容只是触发文字的完整值，文字真被截断才出；读屏不重复挂描述", () => {
  // 量法：包层里任一段文字横向溢出（行内元素量不出宽度，不算）
  const el = (clientWidth: number, scrollWidth: number, kids: unknown[] = []) =>
    ({ clientWidth, scrollWidth, querySelectorAll: () => kids }) as unknown as Element;
  assert.equal(isClipped(null), false);
  assert.equal(isClipped(el(0, 0, [el(200, 200)])), false);
  assert.equal(isClipped(el(0, 0, [el(0, 0), el(120, 260)])), true);
  assert.equal(isClipped(el(120, 121)), false);
  // 完整值就是文字本身：不挂 aria-describedby（视觉截断，文字读得全）
  const html = render(TruncTip, {
    content: "https://example.com/openai/v1",
    children: createElement(
      "span",
      { className: "gw-panel__url" },
      "https://example.com/openai/v1",
    ),
  });
  assert.doesNotMatch(html, /aria-describedby/);
  assert.match(html, /role="tooltip"/);
});

// ===== 提示条 =====

/// 底部居中那一叠里的（CornerToast 给出「底部居中」）；不在任何外壳里的按锚点档画
const corner = (props: Record<string, unknown>) =>
  render(CornerToast, { children: createElement(Toast, props as never) });
const anchored = (props: Record<string, unknown>) =>
  render(FloatingToast, { children: createElement(Toast, props as never) });

test("Toast 底部居中（notice 档）：纸窗（paper + hairline 边），40px 记号栏 + 动词 + 图标 + 名字 + 默认键紧凑 + ×；不用墨", () => {
  // 2026-09-25：提示条一律是纸，失败与成功靠句首记号与否定动词分（DESIGN-decisions「黑条提示全部改纸窗」）。
  // 2026-10-04：哪一种长相由出在哪定（锚点轻量一行、底部居中带记号栏），不由 kind 定；调用方不传
  const html = corner({
    kind: "partial",
    sentence: "toast.line.partial.write",
    agents: [{ id: "claude-code", name: "Claude Code" }],
    names: ["excalidraw", "notion"],
    action: { label: "撤销", onClick: noop },
    onClose: noop,
  });
  assert.match(html, /class="ss-toast ss-toast--notice"/);
  assert.match(html, /class="ss-toast__indicator" role="img" aria-label="部分失败"><svg/);
  assert.match(html, /class="ss-toast__verb">加到</);
  assert.match(html, /role="img" aria-label="Claude Code"/);
  assert.match(html, /class="ss-toast__names">excalidraw、notion</);
  assert.match(html, /class="ss-btn ss-btn--compact">撤销</);
  assert.match(html, /aria-label="关闭"/);
  assert.equal(TOAST_DWELL_MS.success, 6000);
  const rule = cssRule(uiCss, ".ss-toast--notice");
  assert.match(rule, /background:\s*var\(--paper\)/);
  assert.match(rule, /border:\s*var\(--border-float\)/);
  assert.match(rule, /max-width:\s*400px/);
  assert.match(rule, /color:\s*var\(--ink\)/);
  assert.doesNotMatch(rule, /var\(--ink\);[^}]*background|background:\s*var\(--ink\)/);
  assert.match(rule, /border-radius:\s*var\(--radius-float\)/);
  assert.match(rule, /box-shadow:\s*var\(--elev-float\)/);
  assert.match(
    cssRule(uiCss, ".ss-toast__indicator"),
    /border-right:\s*1px solid var\(--hairline\)/,
  );
  assert.match(cssRule(uiCss, ".ss-toast__indicator"), /width:\s*40px/);
  // 墨色浮窗只剩提示框：没有哪一种提示条是墨底
  assert.doesNotMatch(uiCss, /\.ss-toast[^{]*\{[^}]*background:\s*var\(--ink\)/);
});

test("Toast 名字超过两个写 +N，不逐个列", () => {
  const html = render(Toast, {
    kind: "success",
    sentence: "toast.line.success.write",
    names: ["a", "b", "c", "d", "e"],
  });
  assert.match(html, />\+5</);
  assert.doesNotMatch(html, /ss-toast__names/);
  // 藏起来的名字经提示框出（不写原生 title）
  assert.match(html, /role="tooltip"[^>]*>a、b、c、d、e</);
  assert.doesNotMatch(html, / title=/);
});

test("Toast 做不成：⊘ + 否定动词 + 一句原因 + 副行，停 8 秒", () => {
  const html = render(Toast, {
    kind: "cannot",
    sentence: "toast.line.cannot.link",
    agents: [{ id: "codex", name: "Codex" }],
    names: ["defuddle"],
    reason: "已有同名",
    stats: "~/.codex/skills/defuddle",
    onClose: noop,
  });
  assert.match(html, /role="img" aria-label="做不成"/);
  assert.match(html, /role="alert"/);
  // 失败是它自己的一句：名字在前，句尾「失败」；动词段各自一个 span
  assert.match(html, /class="ss-toast__verb">加到</);
  assert.match(html, /class="ss-toast__verb">失败</);
  assert.match(html, /class="ss-toast__reason">已有同名</);
  // 副行是路径：等宽、可拖选（D23）
  assert.match(html, /class="ss-toast__stats ss-selectable">~\/\.codex\/skills\/defuddle</);
  assert.equal(TOAST_DWELL_MS.cannot, 8000);
});

test("Toast 部分失败：! + 2 ✓ · 1 ⊘ 读数 + 查看，停 8 秒", () => {
  const html = render(Toast, {
    kind: "partial",
    sentence: "toast.line.partial.write",
    tally: { done: 2, failed: 1 },
    reason: "无法写入 Cline",
    action: { label: "查看", onClick: noop },
  });
  assert.match(html, /role="img" aria-label="部分失败"/);
  assert.match(html, /aria-label="2 个成功，1 个失败"/);
  // `2 ✓` 的 ✓ 也是统一对勾
  assert.match(html, /class="ss-toast__num">2<\/span><svg class="ss-tick"/);
  assert.match(html, />查看</);
  assert.equal(TOAST_DWELL_MS.partial, 8000);
});

// 2026-10-04 产品负责人：提示条里不放可展开的内容——要展开看的东西不该放在会自己走的一窗里
test("Toast 没有展开内容：detail 一档已删（组件、样式都不留）", () => {
  const src = readFileSync(new URL("../src/ui/Toast.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\bdetail\b/);
  assert.doesNotMatch(uiCss, /ss-toast__detail|has-detail/);
});

test("Toast 锚点档（FloatingToast 里）：三种 kind 都是轻量一行纸窗，记号在句首（✓ / ⊘ / !），没有记号栏", () => {
  const ok = anchored({ kind: "success", sentence: "toast.line.success.link", names: ["pdf"] });
  assert.match(ok, /class="ss-toast ss-toast--routine" data-kind="success" role="status"/);
  assert.match(ok, /class="ss-toast__mark" aria-hidden="true"><svg class="ss-tick"/);
  const cannot = anchored({
    kind: "cannot",
    sentence: "toast.line.cannot.link",
    agents: [{ id: "codex", name: "Codex" }],
    names: ["defuddle"],
    reason: "已有同名",
    onClose: noop,
  });
  assert.match(
    cannot,
    /^<span class="ss-floattoast__probe" hidden=""><\/span><div class="ss-floattoast"[^>]*><div class="ss-toast ss-toast--routine" data-kind="cannot" role="alert"><span class="ss-toast__mark" role="img" aria-label="做不成"><svg/,
  );
  assert.doesNotMatch(cannot, /ss-toast__indicator|ss-toast--notice/);
  // 原因照旧接在 ` · ` 后；× 在最后
  assert.match(
    cannot,
    /<span class="ss-toast__sep">·<\/span><span class="ss-toast__reason">已有同名<\/span>/,
  );
  assert.match(
    cannot,
    /class="ss-toast__close"><span class="ss-tipwrap"><button[^>]*aria-label="关闭"/,
  );
  const partial = anchored({
    kind: "partial",
    sentence: "toast.line.partial.write",
    tally: { done: 2, failed: 1 },
    action: { label: "撤销", onClick: noop },
    onClose: noop,
  });
  assert.match(partial, /class="ss-toast__mark" role="img" aria-label="部分失败"/);
  // 键行内：` · 撤销`，× 在键后
  assert.match(
    partial,
    /<span class="ss-toast__sep">·<\/span><span class="ss-busyhost" data-busyslot=""><span class="ss-tipwrap is-idle"><button[^>]*>撤销<\/button><\/span><\/span><span class="ss-toast__close">/,
  );
  // 不在任何外壳里（测试、画廊就地画的）按锚点档
  assert.match(
    render(Toast, { kind: "cannot", sentence: "toast.line.cannot.link" }),
    /ss-toast--routine/,
  );
});

test("Toast 锚点档的失败第二行（路径）：12 等宽 ink-mute，缩进到句首记号之后，与整句的字对齐", () => {
  const html = anchored({
    kind: "cannot",
    sentence: "toast.line.cannot.link",
    names: ["defuddle"],
    reason: "已有同名",
    stats: "~/.codex/skills/defuddle",
    onClose: noop,
  });
  // 有副行就是两行排法：记号自成一格，整句一行、副行在它下面（同一列），键与 × 在右侧
  assert.match(
    html,
    /class="ss-toast ss-toast--routine is-wrapped" data-kind="cannot" role="alert"><span class="ss-toast__mark"[^]*?<\/span><span class="ss-toast__line">[^]*?<\/span><div class="ss-toast__stats ss-selectable">~\/\.codex\/skills\/defuddle<\/div><span class="ss-toast__keys"><span class="ss-toast__close">/,
  );
  const box = cssRule(uiCss, ".ss-toast--routine.is-wrapped");
  assert.match(box, /grid-template-columns: auto minmax\(0, 1fr\) auto;/);
  const mark = cssRule(uiCss, ".ss-toast--routine.is-wrapped > .ss-toast__mark");
  assert.match(mark, /grid-column: 1;/);
  assert.match(mark, /align-self: start;/);
  assert.match(cssRule(uiCss, ".ss-toast--routine .ss-toast__stats"), /grid-column: 2;/);
  const stats = cssRule(uiCss, ".ss-toast__stats");
  assert.match(stats, /font-family: var\(--font-mono\)/);
  assert.match(stats, /font-size: var\(--size-label\)/);
  assert.match(stats, /color: var\(--ink-mute\)/);
  // 一行时原因不在框里自己折（折了量不出放不下），放不下由组件改两行
  assert.match(
    uiCss,
    /\.ss-toast--routine:not\(\.is-wrapped\) \.ss-toast__reason,\s*\.ss-toast--routine:not\(\.is-wrapped\) \.ss-toast__message \{\s*white-space: nowrap;/,
  );
  // 量放不下：三种 kind 都量（不只成功）
  const src = readFileSync(new URL("../src/ui/Toast.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /kind === "success" && wrappedFor/);
});

// Codex 复审（2026-10-04）：底部居中成功直接排主行，读数一整段 nowrap，长项目名（`只在……里能用了`）撑出 ≤400 的纸窗
test("Toast 读数可折：底部居中档的 trail / reading 在正文里折行，不撑出纸窗；锚点两行时读数同样能折", () => {
  for (const sel of [
    ".ss-toast--notice .ss-toast__trail",
    ".ss-toast--notice .ss-toast__reading",
    ".ss-toast--routine.is-wrapped .ss-toast__reading",
  ]) {
    const rule = cssRule(uiCss, sel);
    assert.match(rule, /min-width: 0;/, sel);
    assert.match(rule, /white-space: normal;/, sel);
  }
  // 锚点两行的第二行（trailline）随两行排法的 white-space: normal 折，不再自己 nowrap
  assert.doesNotMatch(cssRule(uiCss, ".ss-toast__trailline"), /nowrap/);
  assert.match(cssRule(uiCss, ".ss-toast--routine.is-wrapped"), /white-space: normal;/);
});

test("Toast 底部居中档（CornerToast / ToastStack 里）：三种 kind 都带 40 记号栏，成功的记号栏里是 ✓", () => {
  const ok = corner({ kind: "success", sentence: "toast.line.success.link", names: ["pdf"] });
  assert.match(ok, /^<div class="ss-toast ss-toast--notice" data-kind="success" role="status">/);
  assert.match(ok, /class="ss-toast__indicator" role="img" aria-label="成功"><svg class="ss-tick"/);
  assert.doesNotMatch(ok, /ss-toast__mark/);
  const stacked = render(ToastStack, {
    className: "app__toast",
    children: createElement(Toast, { kind: "cannot", sentence: "toast.line.cannot.link" }),
  });
  assert.match(stacked, /class="ss-toast ss-toast--notice" data-kind="cannot" role="alert"/);
  // 位置由外壳给，调用方不传：Toast 没有 placement 这个参数
  const src = readFileSync(new URL("../src/ui/Toast.tsx", import.meta.url), "utf8");
  assert.match(src, /useContext\(ToastPlacementContext\)/);
  assert.doesNotMatch(src, /placement\?:/);
});

// 2026-09-25：应用内能点的一律默认键——`撤销` 从安静键改为默认键紧凑 24；句首 ✓ 用统一对勾；
// 「在访达中显示备份」是离开 Sophia，改浅键（自动带 ↗），不再是下划线外链
test("Toast 成功：不给档位也是纸窗（paper + hairline 边 + float 12 圆角 + 浮层投影，高 32），撤销是默认键紧凑；成功不用墨窗", () => {
  const html = render(Toast, {
    kind: "success",
    sentence: "toast.line.success.write",
    agents: [{ id: "codex", name: "Codex" }],
    names: ["excalidraw"],
    action: { label: "撤销", onClick: noop },
  });
  assert.match(html, /class="ss-toast ss-toast--routine"/);
  assert.match(html, /class="ss-toast__verb">加到</);
  assert.match(html, /class="ss-btn ss-btn--compact">撤销</);
  assert.doesNotMatch(html, /ss-toast__indicator/);
  // 句首 ✓ 是勾选框里同一枚对勾
  assert.match(html, /class="ss-toast__mark" aria-hidden="true"><svg class="ss-tick"/);
  // 次要的离开 Sophia 的动作：浅键 + ↗
  const backup = render(Toast, {
    kind: "success",
    sentence: "toast.line.deleteOriginal.success",
    names: ["docx"],
    secondary: { label: "在访达中显示备份", onClick: noop },
  });
  assert.match(
    backup,
    /class="ss-btn ss-btn--quiet">在访达中显示备份<svg class="ss-btn__external"/,
  );
  const rule = cssRule(uiCss, ".ss-toast--routine");
  assert.match(rule, /background:\s*var\(--paper\)/);
  assert.match(rule, /border:\s*var\(--border-float\)/);
  assert.match(rule, /border-radius:\s*var\(--radius-float\)/);
  assert.match(rule, /box-shadow:\s*var\(--elev-float\)/);
  assert.match(rule, /height:\s*var\(--control-h-row\)/);
  // 做不成 / 部分失败在底部居中时才带记号栏（notice 档）；锚在触发处的同成功一样是轻量一行
  assert.match(corner({ kind: "cannot", sentence: "toast.line.cannot.link" }), /ss-toast--notice/);
  assert.match(
    anchored({ kind: "cannot", sentence: "toast.line.cannot.link" }),
    /ss-toast--routine/,
  );
});

test("第三批 8A 例行提示条：最宽 420；放得下（简体短句）照旧一行，结构与改版前逐字相同", () => {
  assert.match(cssRule(uiCss, ".ss-toast--routine"), /max-width: 420px;/);
  const html = render(Toast, {
    kind: "success",
    sentence: "toast.line.success.write",
    agents: [{ id: "codex", name: "Codex" }],
    names: ["brave-search"],
    trail: ["重启 Claude Desktop 后生效"],
    action: { label: "撤销", onClick: noop },
    onDismiss: noop,
  });
  // 一行：✓、整句、` · 读数`、` · `、撤销依次是根下的兄弟，没有折行用的包层
  assert.match(
    html,
    /^<div class="ss-toast ss-toast--routine" data-kind="success" role="status"><span class="ss-toast__mark"[^]*?<\/span><span class="ss-toast__verb">加到<\/span><span class="ss-toast__agents">[^]*?<\/span><span class="ss-toast__names">brave-search<\/span><span class="ss-toast__trail"><span class="ss-toast__sep">·<\/span><span>重启 Claude Desktop 后生效<\/span><\/span><span class="ss-toast__sep">·<\/span><span class="ss-busyhost" data-busyslot=""><span class="ss-tipwrap is-idle"><button type="button" class="ss-btn ss-btn--compact">撤销<\/button><\/span><\/span><\/div>$/,
  );
  assert.doesNotMatch(html, /is-wrapped|ss-toast__line|ss-toast__trailline|ss-toast__keys/);
});

test("第三批 8A 例行提示条放不下 420：整句一行，读数（trail）换到第二行 12 ink-mute、段间 ` · `、不带句首的点；键在右侧、上下居中", async () => {
  const { RoutineLines } = await import("../src/ui/Toast.tsx");
  const html = render(RoutineLines, {
    wrapped: true,
    flat: null,
    line: createElement("span", { className: "ss-toast__verb" }, "Wrote"),
    trail: ["Restart Claude Desktop to apply", "2 files"],
    action: { label: "Undo", onClick: noop },
  });
  assert.match(
    html,
    /^<span class="ss-toast__line"><span class="ss-toast__verb">Wrote<\/span><\/span><span class="ss-toast__trailline"><span>Restart Claude Desktop to apply<\/span><span class="ss-toast__sep">·<\/span><span>2 files<\/span><\/span><span class="ss-toast__keys"><span class="ss-busyhost" data-busyslot=""><span class="ss-tipwrap is-idle"><button type="button" class="ss-btn ss-btn--compact">Undo<\/button><\/span><\/span><\/span>$/,
  );
  // 没有读数、没有键：只剩整句那一行
  assert.equal(
    render(RoutineLines, { wrapped: true, flat: null, line: "x" }),
    '<span class="ss-toast__line">x</span>',
  );
  const box = cssRule(uiCss, ".ss-toast--routine.is-wrapped");
  assert.match(box, /display: inline-grid;/);
  assert.match(box, /grid-template-columns: auto minmax\(0, 1fr\) auto;/);
  assert.match(box, /height: auto;/);
  assert.match(box, /white-space: normal;/);
  const trail = uiCss.match(/\n\n\.ss-toast__trailline \{([^}]*)\}/)?.[1] ?? "";
  assert.match(trail, /font-size: var\(--size-label\);/);
  assert.match(trail, /color: var\(--ink-mute\);/);
  assert.match(cssRule(uiCss, ".ss-toast__trailline ~ .ss-toast__keys"), /grid-row: 1 \/ span 2;/);
  // 折不折由组件按实际宽度量（放得下的不动），量完请浮起外壳按新尺寸再定一次位
  const src = readFileSync(new URL("../src/ui/Toast.tsx", import.meta.url), "utf8");
  assert.match(src, /scrollWidth > el\.clientWidth/);
  assert.match(src, /useContext\(ToastRelayoutContext\)/);
});

test("Toast 文字一律 13：动词 600、名字 400、数字 12 tabular（不换等宽字族）——比表格正文 15 低一档", async () => {
  assert.match(cssRule(uiCss, ".ss-toast"), /font-size:\s*var\(--size-caption\)/);
  assert.match(cssRule(uiCss, ".ss-toast__verb"), /font-weight:\s*600/);
  const num = cssRule(uiCss, ".ss-toast__num");
  assert.match(num, /font-family:\s*var\(--font-ui\)/);
  assert.match(num, /font-variant-numeric:\s*tabular-nums/);
  assert.match(num, /font-size:\s*var\(--size-label\)/);
  const { ToastCount } = await import("../src/ui/Toast.tsx");
  // 数量是一整段：flex 的 gap 拆不开「3 个」
  assert.equal(
    render(ToastCount, { n: 3, line: "toast.count.skills" }),
    '<span class="ss-toast__count"><span class="ss-toast__num">3</span>\u00a0个</span>',
  );
  // 单格失败的原因本身是一整句：写在动词的位置，可折行
  const cell = render(Toast, { kind: "cannot", message: "无法写入 Codex 的 skills 目录" });
  assert.match(cell, /class="ss-toast__message">无法写入 Codex 的 skills 目录</);
  assert.doesNotMatch(cell, /ss-toast__verb/);
});

test("Toast 停留：成功无动作约 3 秒、带撤销 6 秒、做不成 8 秒；两档都悬停停表、移开只再留 1.5 秒，到点末尾 120ms 同一个淡出", () => {
  assert.equal(CELL_TOAST_DWELL_MS, 3000);
  assert.equal(TOAST_LEAVE_MS, 1500);
  assert.ok(CELL_TOAST_DWELL_MS < TOAST_DWELL_MS.success);
  const html = render(Toast, {
    kind: "success",
    sentence: "toast.line.success.link",
    names: ["excalidraw"],
    onDismiss: noop,
  });
  // 刚出现时不在淡出
  assert.match(html, /class="ss-toast ss-toast--routine" data-kind="success" role="status"/);
  const leaving = cssRule(uiCss, ".ss-toast.is-leaving");
  assert.match(leaving, /opacity:\s*0/);
  assert.match(leaving, /transition:\s*opacity var\(--motion-fast\) var\(--ease-mech\)/);
  const reduced = uiCss.slice(uiCss.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.ss-toast\.is-leaving \{\s*transition: none;/);
  // 淡出与悬停停表不再是两个可选开关：两档同一套（旧的 fadeOut / holdOnHover 已撤）
  const src = readFileSync(new URL("../src/ui/Toast.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /fadeOut|holdOnHover/);
});

test("忙碌门槛 0.3 秒：触发键先锁住、外观不变，过了门槛才原位换成转圈 + 一句", () => {
  assert.equal(BUSY_DELAY_MS, 300);
  const button = createElement("button", { type: "button" }, "检查更新");
  // 首帧（门槛之前）：键照旧，只是点不动
  const early = render(BusySlot, { busy: true, label: "正在检查", children: button });
  assert.match(
    early,
    /^<span class="ss-locked" data-busyslot="" aria-busy="true"><button type="button">检查更新<\/button>/,
  );
  assert.doesNotMatch(early, /ss-spinner/);
  assert.match(cssRule(uiCss, ".ss-locked"), /pointer-events:\s*none/);
  assert.match(cssRule(uiCss, ".ss-locked"), /display:\s*contents/);
  // 不忙：原样
  assert.equal(
    render(BusySlot, { busy: false, label: "正在检查", children: button }),
    '<span class="ss-busyhost" data-busyslot=""><button type="button">检查更新</button></span>',
  );
});

// 2026-09-25 设计系统梳理：门槛的几份实现（Matrix 的 busyLockClass、表格格子的浮起忙碌条、灰面板自带的一份）
// 收到 BusySlot 的两种形态上
test("BusySlot 替换形态的焦点（#440）：包层一直在不重挂键；那一句 tabIndex=-1 接住焦点，忙完还给键；接焦点时关掉 live 区不念两遍", () => {
  const src = readFileSync(new URL("../src/ui/BusySlot.tsx", import.meta.url), "utf8");
  // 包层记焦点；换形时那一句接住、忙完还给键、键已不在交最近的祖先
  assert.match(src, /onFocus=\{onFocus\}/);
  assert.match(src, /onBlur=\{onBlur\}/);
  assert.match(src, /status\.current\?\.focus\(/);
  assert.match(src, /querySelectorAll<HTMLElement>\(FOCUSABLE\)/);
  assert.match(src, /list\[heldIndex\.current\] \?\? list\[0\]/);
  assert.match(src, /document\.hasFocus\(\)/);
  assert.match(src, /data-focus-fallback/);
  assert.match(src, /tabIndex=\{-1\}/);
  // 读屏：持焦点时靠焦点念一次，live 区关掉；刻度自己的读屏名也去掉（字就在旁边）
  assert.match(src, /aria-live=\{holding \? "off" : undefined\}/);
  assert.match(src, /<Spinner size=\{14\} label=\{label\} decorative \/>/);
  // 键在忙闲两头同一个位置：空闲也有包层（不占盒子）
  const button = createElement("button", { type: "button" }, "检查更新");
  assert.equal(
    render(BusySlot, { busy: false, label: "正在检查", children: button }),
    '<span class="ss-busyhost" data-busyslot=""><button type="button">检查更新</button></span>',
  );
  assert.match(cssRule(uiCss, ".ss-busyhost"), /display:\s*contents/);
  assert.doesNotMatch(cssRule(uiCss, ".ss-busyhost"), /pointer-events/);
  assert.match(cssRule(uiCss, ".ss-busyslot:focus"), /outline:\s*none/);
});

test("BusySlot 替换形态的焦点（#440 复核）：按序号还给按下的那颗键、切走窗口不算挪走、键已不在由落点接、live 区外层忙碌时 aria-busy", () => {
  const src = readFileSync(new URL("../src/ui/BusySlot.tsx", import.meta.url), "utf8");
  // 多颗键：focusin 记序号，忙完按序号还
  assert.match(src, /heldIndex\.current = at/);
  assert.match(src, /list\[heldIndex\.current\] \?\? list\[0\]/);
  // 切到别的 App（整窗失焦）不算用户挪走焦点
  assert.match(src, /target\.isConnected && document\.hasFocus\(\)/);
  // 落点：调用处指定的（ref 或函数，摘除前问一次、提交后再问一次），再 `data-focus-fallback` 祖先，再最近能聚焦的祖先
  assert.match(src, /fallbackFocus\?: FallbackFocus/);
  assert.match(src, /hasAttribute\("data-focus-fallback"\)/);
  assert.match(src, /\[resolveFallback\(f\), before, \.\.\.chain, near\]/);
  // live 区开关用 state（用户中途挪走后能重新打开），不在 render 里读 ref
  assert.match(src, /const \[holding, setHolding\] = useState\(false\)/);
  assert.doesNotMatch(src, /aria-live=\{held\.current/);
  // 外面套着 live 区：忙碌期间给它 aria-busy，几处同时忙就数着
  assert.match(src, /setAttribute\("aria-busy", "true"\)/);
  assert.match(src, /dataset\.busyCount/);
  // 落脚处不画焦点环
  assert.match(cssRule(uiCss, "[data-focus-fallback]:focus"), /outline:\s*none/);
});

test("落脚处平时不带 tabindex（鼠标点按钮时焦点仍在 body），放焦点那一刻才临时加、失焦摘掉；aria-disabled 的键不让包层再成一个 Tab 站；aria-busy 赶在结果之前摘", () => {
  const src = readFileSync(new URL("../src/ui/BusySlot.tsx", import.meta.url), "utf8");
  assert.match(src, /el\.setAttribute\("tabindex", "-1"\)/);
  assert.match(src, /el\.removeAttribute\("tabindex"\)/);
  for (const file of [
    "../src/App.tsx",
    "../src/ui/Drawer.tsx",
    "../src/PickModels.tsx",
    "../src/ui/PushedPage.tsx",
  ]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    const at = text.indexOf("data-focus-fallback");
    assert.ok(at > 0, file);
    assert.doesNotMatch(text.slice(Math.max(0, at - 120), at + 40), /tabIndex/, file);
  }
  const key = render(Button, { ariaDisabledReason: "正在发送", children: "发送" });
  assert.doesNotMatch(key, /tabindex/);
  assert.match(key, /aria-describedby/);
  const sw = render(Switch, {
    checked: false,
    label: "x",
    ariaDisabledReason: "忙",
    onChange: () => {},
  });
  assert.doesNotMatch(sw, /tabindex/);
  // 禁用的键（disabled）自己聚焦不了，包层照旧 tabindex=0
  assert.match(
    render(Button, { disabled: true, disabledReason: "原因", children: "x" }),
    /tabindex="0"/,
  );
  // aria-busy：`busy` 落下的那次渲染里就摘（先于这次提交的 DOM 写入）
  assert.match(src, /if \(!busy\) release\(\)/);
  assert.match(src, /useInsertionEffect\(\(\) => release, \[\]\)/);
  assert.match(src, /if \(!shown \|\| region\.current\) return/);
});

test("忙碌期间不再给键设 disabled：键走 aria-disabled + 原因进提示框（焦点不丢）；BusySlot 常驻、busy 走 prop", () => {
  const busyKey = render(Button, { ariaDisabledReason: "正在发送", children: "发送" });
  assert.match(busyKey, /<button[^>]*aria-disabled="true"[^>]*>发送<\/button>/);
  assert.doesNotMatch(busyKey, /\sdisabled=/);
  assert.match(busyKey, /role="tooltip"[^>]*>正在发送</);
  const sw = render(Switch, {
    checked: false,
    label: "x",
    ariaDisabledReason: "上一步还没做完",
    onChange: () => {},
  });
  assert.match(sw, /role="switch"[^>]*aria-disabled="true"/);
  assert.doesNotMatch(sw, /\sdisabled=/);
  assert.match(sw, /role="tooltip"[^>]*>上一步还没做完</);
  // 调用处不再写 `busy ? <BusySlot busy>键</BusySlot> : <Button>`（键会在忙闲之间重挂）
  const sites = [
    "../src/ProviderDialog.tsx",
    "../src/market/InstallParts.tsx",
    "../src/pages/SkillSourcesPage.tsx",
    "../src/pages/ScopedSources.tsx",
    "../src/codexControls.tsx",
    "../src/claudeControls.tsx",
    "../src/usage/UsageWindows.tsx",
  ];
  for (const file of sites) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(text, /\?\s*\(\s*<BusySlot busy label=/, file);
    assert.doesNotMatch(text, /^\s*<BusySlot busy label=\{[^}]*\}>\s*\n\s*<Button/m, file);
  }
  const wb = readFileSync(new URL("../src/workbuddyControls.tsx", import.meta.url), "utf8");
  assert.match(wb, /ariaDisabledReason=\{switching !== null/);
  const fb = readFileSync(new URL("../src/ui/FeedbackDialog.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(fb, /disabledReason=\{t\(key\.cancelDisabledReason/);
});

test("BusySlot 变淡（dim）：包层一直在、忙了就锁，过了门槛变淡到 --busy-dim，不换字", () => {
  const dot = createElement("button", { type: "button" }, "●");
  // 空闲：包层在、不带样子（键不因忙闲重挂）
  assert.equal(
    render(BusySlot, { busy: false, label: "正在写入", mode: "dim", children: dot }),
    '<span class="ss-busyslot-dim"><button type="button">●</button></span>',
  );
  // 门槛之前：只锁
  assert.equal(
    render(BusySlot, { busy: true, label: "正在写入", mode: "dim", children: dot }),
    '<span class="ss-busyslot-dim is-locked" aria-busy="true"><button type="button">●</button></span>',
  );
  assert.match(cssRule(uiCss, ".ss-busyslot-dim.is-dim"), /opacity:\s*var\(--busy-dim\)/);
  assert.match(
    uiCss,
    /\.ss-busyslot-dim\.is-locked,\s*\.ss-busyslot-float\.is-locked \{\s*pointer-events: none;/,
  );
});

test("BusySlot 浮起（float）：键照旧锁着，过了门槛一句话浮在键下方——纸窗单行、句首 14 宽刻度", () => {
  const cell = createElement("button", { type: "button" }, "○");
  const early = render(BusySlot, { busy: true, label: "正在拆开", mode: "float", children: cell });
  assert.equal(
    early,
    '<span class="ss-busyslot-float is-locked" aria-busy="true"><button type="button">○</button></span>',
  );
  // 浮窗本体：同成功提示条的纸窗、单行，刻度 + 一句 13 ink-mute
  const toast = render(BusyToast, { label: "正在拆开" });
  assert.match(
    toast,
    /^<div class="ss-toast ss-toast--routine ss-toast--busy" role="status"><svg class="ss-spinner ss-spinner--14"[^]*<span>正在拆开<\/span><\/div>$/,
  );
  // Toast 的忙碌形态画的就是它
  assert.equal(render(Toast, { busy: "正在拆开" }), toast);
  const busy = cssRule(uiCss, ".ss-toast--busy");
  assert.match(busy, /gap:\s*6px/);
  assert.match(busy, /color:\s*var\(--ink-mute\)/);
});

// 2026-09-25 设计系统梳理：notice 档原来丢掉次要键（在访达中显示备份）和撤销的禁用原因
test("Toast notice 与 routine 同样画次要的浅键，撤销不可用时带原因", () => {
  const html = corner({
    kind: "partial",
    sentence: "toast.line.partial.write",
    tally: { done: 2, failed: 1 },
    action: { label: "撤销", onClick: noop, disabledReason: "写入之后文件又被改过，无法安全撤销" },
    secondary: { label: "在访达中显示备份", onClick: noop },
    onClose: noop,
  });
  assert.match(html, /class="ss-toast ss-toast--notice"/);
  assert.match(
    html,
    /class="ss-btn ss-btn--compact"[^>]*disabled="">撤销<\/button><span[^>]*role="tooltip"[^>]*>写入之后文件又被改过，无法安全撤销</,
  );
  assert.match(html, /class="ss-btn ss-btn--quiet">在访达中显示备份<svg class="ss-btn__external"/);
  // 键在 × 前面
  assert.ok(html.indexOf("在访达中显示备份") < html.indexOf('aria-label="关闭"'));
});

test("提示小窗的动作在等（MCP 撤销）：只锁那颗键，门槛前外观不变", () => {
  const onClick = () => undefined;
  const busy = render(Toast, {
    kind: "success",
    sentence: "toast.line.success.write",
    action: { label: "撤销", onClick, busy: "正在撤销" },
  });
  assert.match(
    busy,
    /<span class="ss-locked" data-busyslot="" aria-busy="true">(<span[^>]*>)?<button[^>]*>撤销<\/button>/,
  );
  assert.doesNotMatch(busy, /ss-spinner/);
  // 不在等：原样，不包一层
  const idle = render(Toast, {
    kind: "success",
    sentence: "toast.line.success.write",
    action: { label: "撤销", onClick },
  });
  assert.doesNotMatch(idle, /ss-locked/);
});

// ===== 错误横幅与行内待办条：大面积的提示用 surface 灰面板，不用黑 =====

// 2026-09-25 设计系统梳理：错误横幅并进灰面板（scope="app"）；四路迁完后转接层 ErrorBanner 已删
test("NoticePanel 应用级（原 ErrorBanner）：满内容宽、主句 15 + 第二行 13 ink-mute、内边距 12 16", () => {
  const props = {
    message: "读不到网关列表",
    detail: "配置文件没有读权限",
    action: { label: "再试一次", onClick: noop },
    onClose: noop,
  };
  const html = render(NoticePanel, { scope: "app", ...props });
  assert.match(html, /class="ss-noticepanel ss-noticepanel--app" role="alert"/);
  assert.match(html, /class="ss-noticepanel__mark" role="img" aria-label="故障"/);
  assert.match(html, /class="ss-noticepanel__detail">配置文件没有读权限</);
  assert.match(html, /class="ss-btn ss-btn--compact">再试一次</);
  assert.match(html, /aria-label="关闭"/);
  const app = cssRule(uiCss, ".ss-noticepanel--app");
  assert.match(app, /width:\s*100%/);
  assert.match(app, /padding:\s*var\(--space-sm\) var\(--space-md\)/);
  assert.match(app, /font-size:\s*var\(--size-body\)/);
  assert.match(cssRule(uiCss, ".ss-noticepanel__detail"), /color:\s*var\(--ink-mute\)/);
  assert.doesNotMatch(uiCss, /\.ss-banner/);
  // 页级「路由没在跑」不可关
  assert.doesNotMatch(render(NoticePanel, { scope: "app", message: "路由没在跑" }), /关闭/);
});

test("NoticePanel 节：满这一节的宽，主句占满中间、可折行，键推到右端", () => {
  const html = render(NoticePanel, {
    scope: "section",
    message: "路由没在跑",
    action: { label: "重启路由", onClick: noop },
  });
  assert.match(html, /class="ss-noticepanel ss-noticepanel--section" role="status"/);
  const section = cssRule(uiCss, ".ss-noticepanel--section");
  assert.match(section, /display:\s*flex/);
  assert.match(section, /align-self:\s*stretch/);
  assert.match(
    uiCss,
    /\.ss-noticepanel--section \.ss-noticepanel__message,\s*\.ss-noticepanel--app \.ss-noticepanel__message \{\s*flex: 1 1 auto;\s*min-width: 0;\s*white-space: normal;/,
  );
});

// 2026-09-25：`稍后` 也是默认键紧凑（应用内能点的一律默认键），不再是安静键
test("NoticePanel：surface 灰面板，! + 一句 + 默认键紧凑（纸面）+ 可选第二颗默认键（稍后）", () => {
  const html = render(NoticePanel, {
    message: "改动要重启 Codex 才生效",
    action: { label: "重启", onClick: noop },
    secondary: { label: "稍后", onClick: noop },
  });
  // 不给范围就是挂在一行下面（row）
  assert.match(html, /class="ss-noticepanel ss-noticepanel--row" role="status"/);
  // 第二颗键的旧名 link 已删（四路迁完）
  assert.doesNotMatch(
    readFileSync(new URL("../src/ui/NoticePanel.tsx", import.meta.url), "utf8"),
    /\blink\?:/,
  );
  assert.match(html, /aria-label="要你动手"/);
  assert.match(html, /class="ss-btn ss-btn--compact">重启</);
  assert.match(html, /class="ss-btn ss-btn--compact">稍后</);
  assert.doesNotMatch(html, /ss-btn--quiet/);
  assert.doesNotMatch(html, /is-on-dark/);
  const rule = cssRule(uiCss, ".ss-noticepanel");
  assert.match(rule, /background:\s*var\(--surface\)/);
  assert.match(rule, /color:\s*var\(--ink\)/);
  assert.match(rule, /border-radius:\s*var\(--radius-face\)/);
  assert.match(rule, /padding:\s*var\(--space-xs\) var\(--space-sm\)/);
  assert.doesNotMatch(rule, /(^|\s)border:|box-shadow/);
  // 灰面上的默认键本来就是纸面，不再单独改底；图标按钮的悬停带在灰上退一档到 hairline
  assert.doesNotMatch(uiCss, /\.ss-noticepanel \.ss-btn:not/);
  assert.match(
    cssRule(uiCss, ".ss-noticepanel .ss-iconbtn:hover:not(:disabled)"),
    /background:\s*var\(--hairline\)/,
  );
  assert.doesNotMatch(uiCss, /ss-noticepanel[^{]*\.ss-spinner/);
  // 正在执行：走 BusySlot——门槛之前键照旧、点不动（不闪一下忙碌），过了 0.3 秒才换成忙碌指示 + 一句
  const busy = render(NoticePanel, {
    message: "x",
    busy: "正在接管",
    action: { label: "接管", onClick: noop },
  });
  assert.match(
    busy,
    /<span class="ss-locked" data-busyslot="" aria-busy="true"><span class="ss-noticepanel__actions">[^]*>接管</,
  );
  assert.doesNotMatch(busy, /ss-spinner/);
  // 过了门槛的那一句与键同一个位置、同样的间距
  const after = cssRule(uiCss, ".ss-noticepanel .ss-busyslot");
  assert.match(after, /gap:\s*var\(--space-xs\)/);
  assert.match(after, /margin-left:\s*var\(--space-xs\)/);
});

// 2026-10-04 产品负责人：「NoticePanel 和 HintStrip 是不是可以合并？」——一个灰面板，意思只靠两端分
test("NoticePanel 两端：左 ! 默认有（要你处理），mark={false} 没有（一次性说明，读屏念「提示」）；× 的提示框随之默认", () => {
  const problem = render(NoticePanel, { message: "没重启 Codex", onClose: noop });
  assert.match(problem, /class="ss-noticepanel__mark" role="img" aria-label="要你动手"/);
  // 冲突类（同名原件，#513）给自己的读屏名
  const conflict = render(NoticePanel, {
    message: "2 个 skill 有两份同名的",
    markLabel: "要你注意",
    onClose: noop,
  });
  assert.match(conflict, /class="ss-noticepanel__mark" role="img" aria-label="要你注意"/);
  assert.match(problem, /aria-label="关闭"[^]*role="tooltip"[^>]*>关闭</);
  const hint = render(NoticePanel, {
    scope: "section",
    mark: false,
    message: "读了本机的 skill 目录",
    onClose: noop,
  });
  assert.doesNotMatch(hint, /ss-noticepanel__mark/);
  assert.match(
    hint,
    /^<div class="ss-noticepanel ss-noticepanel--section" role="note" aria-label="提示">/,
  );
  assert.match(hint, /aria-label="知道了，不再提示"[^]*role="tooltip"[^>]*>知道了，不再提示</);
  // 调用方给了就用给的（有更新：这一批不再提示）
  assert.match(
    render(NoticePanel, {
      mark: false,
      message: "x",
      onClose: noop,
      dismissTitle: "这一批不再提示",
    }),
    /role="tooltip"[^>]*>这一批不再提示</,
  );
  // 没有 ×、没有键：只是一句
  assert.doesNotMatch(render(NoticePanel, { mark: false, message: "x" }), /ss-iconbtn|ss-btn/);
});

test("NoticePanel 量：section / row 13 号字、内边距 8 12、最矮 40；× 28 上下各让 2，面板仍是 40", () => {
  const rule = cssRule(uiCss, ".ss-noticepanel");
  assert.match(rule, /min-height:\s*40px/);
  assert.match(rule, /padding:\s*var\(--space-xs\) var\(--space-sm\)/);
  assert.match(rule, /font-size:\s*var\(--size-caption\)/);
  assert.match(cssRule(uiCss, ".ss-noticepanel__close"), /margin:\s*-2px -6px -2px 0/);
  // 句中的 ● ○（一次性说明里）与字同行
  assert.match(cssRule(uiCss, ".ss-noticepanel__message .ss-dot-wrap"), /display:\s*inline-block/);
});

test("NoticePanel 行下失败：原因写全、可折行，给了 onClose 才有右端 ×", () => {
  const reason = "已启用时至少要保留一个模型；如需全部移除请先恢复";
  const html = render(NoticePanel, {
    message: "没重启 Codex",
    reason,
    action: { label: "再试一次", onClick: noop },
    onClose: noop,
  });
  assert.match(
    html,
    new RegExp(`没重启 Codex<span class="ss-noticepanel__reason"> · ${reason}</span>`),
  );
  assert.match(html, /再试一次<\/button>[^]*class="ss-noticepanel__close"[^]*aria-label="关闭"/);
  // 原因折行、不截断：不省略号、不 nowrap
  const reasonRule = cssRule(uiCss, ".ss-noticepanel__reason");
  assert.match(reasonRule, /white-space:\s*normal/);
  assert.doesNotMatch(reasonRule, /ellipsis|overflow:\s*hidden/);
  // 待办条（不可关）没有 ×
  assert.doesNotMatch(render(NoticePanel, { message: "x" }), /关闭/);
});

// spec 2026-10-04-local-diagnostics R13；2026-10-06 产品负责人（画板 5703fb83 方案 D）：不再是一颗 `详情` 键，
// 也不挂在句子上——左端的 `!` 就是入口（图标键），停上去或点一下浮起悬浮卡；键区不多一颗键，句子照旧是字
// 2026-10-09 #418 定稿第 5 条：每页顶部的提示始终一行
test("NoticePanel oneLine：主句一行、放不下末尾截断；原因与补充不跟在句后，进停在句子上出的提示框（可聚焦）", () => {
  const html = render(NoticePanel, {
    scope: "section",
    oneLine: true,
    message: "安装了 10 个 agent，列表里最多显示 4 个",
    reason: "Gemini CLI、OpenCode 没显示",
  });
  assert.match(
    html,
    /<span class="ss-tipwrap ss-tipwrap--grow" tabindex="0"[^>]*><span class="ss-noticepanel__message ss-noticepanel__message--line">安装了 10 个 agent，列表里最多显示 4 个<\/span><span[^>]*role="tooltip"[^>]*>Gemini CLI、OpenCode 没显示<\/span>/,
  );
  assert.doesNotMatch(html, /ss-noticepanel__reason/);
  // 没有补充（也没被截断）时没有提示框：包层不占盒、不可聚焦
  const plain = render(NoticePanel, { scope: "section", oneLine: true, message: "x" });
  assert.match(plain, /ss-tipwrap[^"]*is-idle/);
  assert.doesNotMatch(plain, /tabindex/);
  const line =
    uiCss.match(/\n\.ss-noticepanel \.ss-noticepanel__message--line \{([^}]*)\}/)?.[1] ?? "";
  assert.match(line, /white-space: nowrap;/);
  assert.match(line, /text-overflow: ellipsis;/);
  assert.match(line, /min-width: 0;/);
});

test("灰面板里的默认键是平贴纸面键：1px hairline 细边、不带投影，悬停 raise-hover 抬起，按下 raise-pressed；托盘照旧（#418）", () => {
  const sel =
    'html:not([data-window="tray"])\n  .ss-noticepanel\n  .ss-btn:not(.ss-btn--quiet):not(.ss-btn--primary):not(:disabled):not(:focus-visible)';
  const rule = (suffix: string) => {
    const at = uiCss.indexOf(`${sel}${suffix} {`);
    assert.ok(at >= 0, `缺 ${suffix || "静止"}`);
    return uiCss.slice(at, uiCss.indexOf("}", at));
  };
  assert.match(rule(""), /box-shadow: none;[^]*outline: 1px solid var\(--hairline\);/);
  assert.match(rule(":hover"), /box-shadow: var\(--raise-hover\);/);
  assert.match(rule(":active"), /box-shadow: var\(--raise-pressed\);/);
});

test("NoticePanel technical：左端的 `!` 是图标键（读屏「查看错误详情」），句子照旧是字，键区没有 `详情`；没给 onCopy 时 `!` 只是记号", () => {
  const html = render(NoticePanel, {
    scope: "section",
    message: "无法读取第三方模型的状态",
    reason: "~/.codex/config.toml 不归你的账户所有",
    technical: "open ~/.codex/config.toml\nPermission denied (os error 13)",
    onCopy: noop,
    action: { label: "修复权限", onClick: noop },
  });
  assert.match(
    html,
    /<span class="ss-noticepanel__mark"><button type="button" class="ss-hovercard ss-markbtn ss-markbtn--panel" aria-label="查看错误详情" aria-haspopup="dialog" aria-expanded="false">/,
  );
  assert.match(
    html,
    /<span class="ss-noticepanel__message">无法读取第三方模型的状态<span class="ss-noticepanel__reason"> · ~\/\.codex\/config\.toml 不归你的账户所有<\/span><\/span>/,
  );
  assert.match(
    html,
    /<span class="ss-noticepanel__actions">(?:<span[^>]*>)*<button[^>]*>修复权限</,
  );
  assert.doesNotMatch(html, />详情</);
  assert.doesNotMatch(html, /Permission denied/, "原文只在悬浮卡里");
  // 只有原文、没有别的键：不出键区，`!` 照样是入口
  const only = render(NoticePanel, { message: "x", technical: "raw", onCopy: noop });
  assert.doesNotMatch(only, /ss-noticepanel__actions/);
  assert.match(only, /ss-markbtn/);
  // 没给复制回调：`!` 照旧是静态记号（复制要先去隐私，调用方负责）
  const plain = render(NoticePanel, { message: "x", technical: "raw" });
  assert.doesNotMatch(plain, /ss-markbtn|<button/);
  assert.match(plain, /<span class="ss-noticepanel__mark" role="img"/);
});

// ===== 确认弹窗 =====

test("Confirm：纸浮层 384（paper + hairline 边 + float 12 + 浮层投影），ink 16% 遮罩；取消是默认键、主动作墨键，键高 32", () => {
  const html = render(Confirm, {
    title: "重启 Codex？",
    children: "会结束 Codex 正在运行的进程，进行中的对话会中断",
    confirmLabel: "重启",
    onConfirm: noop,
    onCancel: noop,
  });
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="([^"]+)"/);
  assert.match(html, /class="ss-confirm__title" id="[^"]+">重启 Codex？</);
  // 取消在左、主动作在右，两颗都有底边，主次靠墨与纸分开（D14）
  assert.match(
    html,
    /class="ss-btn ss-btn--row">取消<\/button>.*class="ss-btn ss-btn--primary ss-btn--row">重启</,
  );
  assert.match(html, /class="ss-confirm-veil ss-confirm-veil--full"/);
  const board = cssRule(uiCss, ".ss-confirm");
  assert.match(board, /border:\s*var\(--border-float\)/);
  assert.match(board, /background:\s*var\(--paper\)/);
  assert.match(board, /border-radius:\s*var\(--radius-float\)/);
  assert.match(board, /box-shadow:\s*var\(--elev-float\)/);
  assert.match(board, /width:\s*384px/);
  assert.match(board, /padding:\s*20px 20px var\(--space-md\)/);
  // 标题 head Barlow 16/600、原样字距 0，正文 body 15 ink-mute（不是 14）
  const title = cssRule(uiCss, ".ss-confirm__title");
  assert.match(title, /font-family:\s*var\(--font-ui\)/);
  assert.match(title, /font-size:\s*var\(--size-head\)/);
  assert.match(title, /font-weight:\s*600/);
  assert.match(title, /letter-spacing:\s*0;/);
  const body = cssRule(uiCss, ".ss-confirm__body");
  assert.match(body, /font-size:\s*var\(--size-body\)/);
  assert.match(body, /color:\s*var\(--ink-mute\)/);
  const foot = cssRule(uiCss, ".ss-confirm__foot");
  assert.match(foot, /gap:\s*var\(--space-xs\)/);
  assert.match(foot, /padding-top:\s*var\(--space-lg\)/);
  const veil = cssRule(uiCss, ".ss-confirm-veil");
  // 遮罩 ink 16%
  // 遮罩底色读 --veil：浅色就是 ink（16%），深色里 ink 是浅色，改用最深的凹面色（2026-09-30 深色外观）
  assert.match(veil, /background:\s*var\(--veil\)/);
  assert.match(
    readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8"),
    /--veil: var\(--ink\);/,
  );
  assert.match(veil, /opacity:\s*var\(--veil-opacity\)/);
});

// 2026-09-25 产品负责人：锚在靠下的格子时确认框出窗、键被截掉——确认框一律在窗口正中
test("Confirm 一律在窗口正中，遮罩整面压暗；不再有锚点", () => {
  const html = render(Confirm, {
    title: "把 notion 写进 Codex · User？",
    confirmLabel: "写进去",
    safetyNote: "会把请求头和令牌一并复制过去",
    onCancel: noop,
  });
  assert.match(html, /class="ss-confirm-layer"/);
  assert.doesNotMatch(html, /is-anchored|position:absolute/);
  assert.equal(html.match(/class="ss-confirm-veil ss-confirm-veil--full"/g)?.length, 1);
  assert.match(html, /class="ss-confirm__safety">会把请求头和令牌一并复制过去</);
  const layer = cssRule(uiCss, ".ss-confirm-layer");
  assert.match(layer, /align-items:\s*center/);
  assert.match(layer, /justify-content:\s*center/);
  assert.doesNotMatch(uiCss, /is-anchored/);
  assert.doesNotMatch(
    readFileSync(new URL("../src/ui/Confirm.tsx", import.meta.url), "utf8"),
    /anchor\?:|align\?:/,
  );
});

// #472：照填短表单的弹窗——背景 inert、Tab 只在框里转、收起后焦点回到打开它的那颗键；窄面板形态不压别处
test("Confirm 居中形态是模态的：挂到 body 上、#root inert、Tab 在框里转圈、焦点还给打开它的键", () => {
  const src = readFileSync(new URL("../src/ui/Confirm.tsx", import.meta.url), "utf8");
  assert.match(src, /createPortal\(layer, document\.body\)/);
  assert.match(
    src,
    /useLayoutEffect\(\(\) => \{\s*if \(inline\) return;\s*return inertBehind\(\(id\) => document\.getElementById\(id\)\);/,
  );
  assert.match(src, /cycleFocus\(/);
  assert.match(src, /onKeyDown=\{onKeyDown\}/);
  // 打开前焦点在哪：第一次渲染时记下（同 FormDialog），收起时还回去
  assert.match(
    src,
    /const opener = useRef\(typeof document === "undefined" \? null : document\.activeElement\)/,
  );
  assert.match(src, /before\.isConnected\) before\.focus\(\)/);
  // 窄面板形态照旧就地展开、不挂 body
  const inline = render(Confirm, {
    title: "重启 Codex？",
    confirmLabel: "重启",
    onCancel: noop,
    inline: true,
  });
  assert.match(inline, /^<div class="ss-confirm ss-confirm--inline"/);
});

test("IconButton label：读屏名另写（列表行里带上对象名），提示框仍是 title", () => {
  const html = render(IconButton, {
    icon: IconTick(),
    title: "编辑",
    label: "编辑 Kimi",
    onClick: noop,
  });
  assert.match(html, /aria-label="编辑 Kimi"/);
  assert.match(html, /role="tooltip"[^>]*>编辑</);
});

test("Confirm 路径：等宽 ink 字、不垫色块、路径可拖选；主动作禁用时带原因", () => {
  const html = render(Confirm, {
    title: "删掉 docx 的原件？",
    nameplate: {
      path: "~/Library/Application Support/WeiboAP/skills/docx",
      meta: "3 个文件 · 24 KB · 不在 git 里",
    },
    confirmLabel: "删到废纸篓",
    confirmDisabledReason: "原件在 git 仓库里，请在仓库里删掉并提交",
    onCancel: noop,
  });
  assert.match(
    html,
    /class="ss-confirm__path ss-selectable">~\/Library\/Application Support\/WeiboAP\/skills\/docx</,
  );
  assert.match(html, /class="ss-confirm__meta">3 个文件/);
  assert.match(html, /disabled=""/);
  assert.match(html, /role="tooltip"[^>]*>原件在 git 仓库里，请在仓库里删掉并提交</);
  const plate = cssRule(uiCss, ".ss-confirm__nameplate");
  // V4 不再用墨底铭牌；也不垫底色块：等宽字已经把路径和正文分开（2026-09-25 色块审视）
  assert.doesNotMatch(plate, /background|box-shadow|border-radius/);
  assert.match(plate, /color:\s*var\(--ink\)/);
  assert.match(plate, /font-family:\s*var\(--font-mono\)/);
});

// 2026-09-25 设计系统梳理：窄面板形态收编托盘里就地展开的确认
test("Confirm 窄面板：行下当场展开的一块凹面（recess、face 12、内边距 10 12），无遮罩；标题 13 / 600、后果 12 均衡折行；键紧凑、间 12", () => {
  const html = render(Confirm, {
    inline: true,
    id: "tray-confirm",
    title: "重启 Codex？",
    children: "进行中的对话会中断",
    confirmLabel: "重启",
    onConfirm: noop,
    onCancel: noop,
  });
  assert.match(
    html,
    /^<div class="ss-confirm ss-confirm--inline" id="tray-confirm" role="dialog" aria-labelledby=/,
  );
  assert.doesNotMatch(html, /ss-confirm-layer|ss-confirm-veil|aria-modal/);
  assert.match(
    html,
    /class="ss-btn ss-btn--compact">取消<\/button>.*class="ss-btn ss-btn--primary ss-btn--compact">重启</,
  );
  const panel = cssRule(uiCss, ".ss-confirm--inline");
  // 默认值是凹面；托盘经 --confirm-inline-* 钩子换成系统菜单的样子
  assert.match(panel, /background:\s*var\(--confirm-inline-bg, var\(--recess\)\)/);
  assert.match(panel, /border-radius:\s*var\(--confirm-inline-radius, var\(--radius-face\)\)/);
  assert.match(panel, /padding:\s*var\(--confirm-inline-pad, 10px var\(--space-sm\)\)/);
  assert.match(
    cssRule(uiCss, ".ss-confirm--inline::before"),
    /display:\s*var\(--confirm-inline-rule, none\)/,
  );
  assert.match(panel, /box-shadow:\s*none/);
  assert.match(
    cssRule(uiCss, ".ss-confirm--inline .ss-confirm__title"),
    /font-size:\s*var\(--size-caption\)/,
  );
  assert.match(
    cssRule(uiCss, ".ss-confirm--inline .ss-confirm__body"),
    /text-wrap:\s*var\(--confirm-inline-wrap, balance\)/,
  );
  assert.match(
    cssRule(uiCss, ".ss-confirm--inline .ss-confirm__foot"),
    /gap:\s*var\(--confirm-inline-gap, var\(--space-sm\)\)/,
  );
});

// ===== 推入页（2026-09-25 取代整窗二级页 SubPage）=====

test("PushedPage：只替换机面——壳的页面头（← + 页面名 title 20），盖在机面上、从右推入 / 滑回 --dur-push，下层 inert", () => {
  const html = render(PushedPage, {
    title: "CardBox 的来源",
    leaving: false,
    leave: noop,
    actions: createElement("button", { type: "button" }, "+ 来源"),
    children: "内容",
  });
  // 打开时焦点落在页面名上（读屏先读页面名）：页面名是程序放焦点的落点，region 本身不再可聚焦
  assert.match(
    html,
    /^<div class="ss-pushed" role="region" aria-label="CardBox 的来源" data-focus-fallback="">/,
  );
  assert.match(
    html,
    /<h1 class="page-head__title" data-tauri-drag-region="deep" tabindex="-1">CardBox 的来源<\/h1>/,
  );
  assert.match(html, /class="page-head"/);
  assert.match(
    html,
    /class="ss-pushed__lead"><span[^>]*><button type="button" class="ss-iconbtn" aria-label="返回"/,
  );
  assert.match(html, /class="page-head__title"[^>]*>CardBox 的来源</);
  assert.match(html, /class="page-head__actions"[^>]*><button type="button">\+ 来源</);
  assert.match(html, /class="ss-pushed__body">内容</);
  // 可选贴底一行：主动作右对齐到内容右沿
  assert.match(
    render(PushedPage, {
      title: "添加来源到 CardBox",
      leaving: false,
      leave: noop,
      children: "",
      footer: createElement("button", { type: "button" }, "添加 2 个来源"),
    }),
    /^<div class="ss-pushed" role="region" aria-label="添加来源到 CardBox" data-footer="" data-focus-fallback="">[^]*<div class="ss-pushed__foot"><button type="button">添加 2 个来源<\/button><\/div>/,
  );
  assert.doesNotMatch(html, /data-footer/);
  const foot = cssRule(uiCss, ".ss-pushed__foot");
  assert.match(foot, /height:\s*60px/);
  assert.match(foot, /border-top:\s*var\(--border-structure\)/);
  assert.match(
    render(PushedPage, { title: "x", leaving: true, leave: noop, children: "" }),
    /class="ss-pushed is-leaving"/,
  );
  const page = cssRule(uiCss, ".ss-pushed");
  assert.match(page, /position:\s*absolute/);
  assert.match(page, /background:\s*var\(--face\)/);
  assert.match(page, /animation:\s*ss-push-in var\(--dur-push\) var\(--ease-mech\) both/);
  assert.match(
    cssRule(uiCss, ".ss-pushed.is-leaving"),
    /animation:\s*ss-push-out var\(--dur-push\) var\(--ease-mech\) both/,
  );
  // 整窗二级页的一切都不在了
  assert.doesNotMatch(uiCss, /ss-subpage|--titlestrip|--topbar|--size-display/);
  // 减少动效：直接切换
  const reduced = uiCss.slice(uiCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.ss-pushed,\s*\.ss-pushed\.is-leaving \{\s*animation: none;/);
});

// ===== 大小写：界面文字一律原样 =====

test("全应用没有大写变换、正字距、窄体与小写变换（#313 R4：Cap 退役，字标是 SVG 资产）", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const walk = (dir: URL): URL[] =>
    readdirSync(dir).flatMap((name) => {
      const u = new URL(name, dir.href.endsWith("/") ? dir : new URL(dir.href + "/"));
      return statSync(u).isDirectory() ? walk(new URL(u.href + "/")) : [u];
    });
  for (const u of walk(new URL("../src/", import.meta.url))) {
    if (!/\.(css|tsx?|html)$/.test(u.pathname)) continue;
    const src = readFileSync(u, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
    assert.doesNotMatch(src, /text-?[Tt]ransform\s*[:=]\s*["']?(lower|upper)/, u.pathname);
    assert.doesNotMatch(src, /ss-plain|ss-cap|--track-(nav|label|head)/, u.pathname);
    if (u.pathname.endsWith("/tokens.css")) continue;
    assert.doesNotMatch(src, /var\(--font-cond\)/, u.pathname);
    for (const m of src.matchAll(/(?:letter-spacing|letterSpacing)\s*[:=]\s*["']?([^;"'}\n,]+)/g))
      assert.match(m[1].trim(), /^(0|0px|normal)$/, u.pathname);
  }
});

// ===== agent 图标 =====

test("AgentIcon：四个画得出的用真图标，单色 currentColor", () => {
  for (const id of ["claude-code", "codex", "cursor", "gemini-cli"]) {
    assert.equal(hasAgentIcon(id), true, id);
    const html = render(AgentIcon, { id, name: id });
    assert.match(html, /<svg/, id);
    assert.match(html, /currentColor/, id);
    assert.doesNotMatch(html, /ss-mark__box/, id);
  }
});

test("AgentIcon：Codex 是 OpenAI 绳结（单色填充，画框四周各留 1.5：16 格里约 13，与星形同大）；Claude 星形描边 1.2、小 1px", () => {
  const codex = render(AgentIcon, { id: "codex", name: "Codex" });
  assert.match(codex, /viewBox="-1\.5 -1\.5 27 27" fill="currentColor"/);
  assert.match(codex, /d="M22\.2819 9\.8211/);
  const star = render(AgentIcon, { id: "claude-code", name: "Claude Code" });
  assert.match(star, /width="15" height="15"/);
  assert.match(star, /stroke-width="1\.2"/);
});

test("AgentIcon labelled：旁边没有名字时自己带读屏名，悬停出名字的提示框（不写原生 title、svg 里不放 <title>）", () => {
  const html = render(AgentIcon, { id: "codex", name: "Codex", labelled: true });
  assert.match(html, /role="img" aria-label="Codex"/);
  assert.match(html, /role="tooltip"[^>]*>Codex</);
  assert.doesNotMatch(html, /<title>| title=/);
  const box = render(AgentIcon, { id: "continue", name: "Continue", labelled: true });
  assert.match(box, /class="ss-mark__box" role="img" aria-label="Continue"/);
  assert.match(box, /role="tooltip"[^>]*>Continue</);
  // 旁边有名字时不出提示框
  assert.doesNotMatch(render(AgentIcon, { id: "codex", name: "Codex" }), /role="tooltip"/);
});

test("AgentIcon：没图标的降级成首字母方块（14 方、mark 4 圆角、ctl-border 边、Barlow 11/600，首字母大写）", () => {
  const html = render(AgentIcon, { id: "kode", name: "Kode" });
  assert.equal(hasAgentIcon("kode"), false);
  // 首字母取大写，直接写在方块里（不套窄体）
  assert.match(html, /class="ss-mark__box"[^>]*>K<\/span>/);
  // 一张表里首字母撞了（#468）：调用方给两个字母，方块随字变宽
  const two = render(AgentIcon, { id: "crush", name: "Crush", initial: "Cr" });
  assert.match(two, /class="ss-mark__box ss-mark__box--two"[^>]*>Cr<\/span>/);
  assert.match(cssRule(uiCss, ".ss-mark__box--two"), /width:\s*auto/);
  assert.equal(agentInitial("amp"), "A");
  const box = cssRule(uiCss, ".ss-mark__box");
  assert.match(box, /font-family:\s*var\(--font-ui\)/);
  assert.match(box, /font-size:\s*11px/);
  assert.match(box, /font-weight:\s*600/);
  assert.match(box, /border:\s*1px solid var\(--ctl-border\)/);
  assert.match(box, /border-radius:\s*var\(--radius-mark\)/);
  // 图标 + 名字的组合件 AgentMark 没人用，删了（名字由调用方写；矩阵列头由表格自己排）
  assert.doesNotMatch(uiCss, /\.ss-mark(--|__name|__count|__icon|\.is-dim|\s*\{)/);
});

// ===== 空态与忙碌态 =====

test("Empty 首次扫描（busy）：24 宽忙碌刻度 + 一句忙什么（自创转盘已删）", () => {
  const html = render(Empty, { busy: true, description: "正在读 skill 目录" });
  assert.match(html, /class="ss-empty is-busy"/);
  // 旧的 kind 轴已删（四路迁完）：现状一句与忙不忙各由 description / busy 说
  assert.doesNotMatch(
    readFileSync(new URL("../src/ui/Empty.tsx", import.meta.url), "utf8"),
    /EmptyKind|KIND_DEFAULTS|kind\?:/,
  );
  assert.match(html, /class="ss-spinner ss-spinner--24" width="24"/);
  assert.match(html, /正在读 skill 目录</);
  assert.doesNotMatch(html, /ss-empty__actions/);
});

test("Empty 这个域没有 agent 目录：说「添加」不说「导入」+ 一个按钮", () => {
  const html = render(Empty, {
    description: "CardBox 下还没有 agent 的 skill 目录。添加时会自动创建。",
    primary: { label: "添加 skill", onClick: noop },
  });
  assert.doesNotMatch(html, /data-kind|ss-empty--/);
  assert.match(html, /添加时会自动创建/);
  assert.doesNotMatch(html, /导入/);
  assert.match(html, /class="ss-btn">添加 skill</);
});

// 2026-09-25「空态与忙碌态」：两个动作都用默认键；离开 Sophia 的（带 ↗）用浅键。原用例钉的「另一个降安静键」
// 是被取代的规范
test("Empty 动作：都是默认键；离开 Sophia 的给 leave，画成浅键（自动带 ↗）", () => {
  const html = render(Empty, {
    description: "通用仓库（~/repos/common-skills）里还没有 skill。",
    hint: "把 skill 目录放进去，或者从别的地方添加一个。",
    primary: { label: "添加 skill", onClick: noop },
    secondary: { label: "打开目录", onClick: noop },
  });
  assert.match(html, /class="ss-empty__hint"/);
  assert.equal(html.match(/class="ss-btn"/g)?.length, 2);
  assert.doesNotMatch(html, /ss-btn--quiet/);
  const leave = render(Empty, {
    description: "WeiboAP 里还没有 skill",
    primary: { label: "在访达中显示", onClick: noop, leave: true },
  });
  assert.match(leave, /class="ss-btn ss-btn--quiet">在访达中显示<svg class="ss-btn__external"/);
});

test("Empty 空态图像：图在上、装饰（alt 空 + aria-hidden）；首次扫描有图时忙碌指示跟在句子前", () => {
  const folders = render(Empty, {
    description: "CardBox 下还没有 agent 的 skill 目录",
    art: "noDirs",
    primary: { label: "添加 skill", onClick: noop },
  });
  assert.match(folders, /class="ss-empty has-art"/);
  assert.match(
    folders,
    /<img class="ss-empty__art ss-empty__art--noDirs ss-empty__art--light" src="empty-no-dirs\.png" alt="" aria-hidden="true"\/>/,
  );
  // 顺序：图 → 一句现状 → 动作
  assert.ok(folders.indexOf("ss-empty__art") < folders.indexOf("ss-empty__description"));
  assert.ok(folders.indexOf("ss-empty__description") < folders.indexOf("ss-empty__actions"));

  const scanning = render(Empty, {
    busy: true,
    art: "scanning",
    description: "正在读 3 个位置",
  });
  assert.match(scanning, /src="empty-scanning\.png"/);
  assert.match(
    scanning,
    /class="ss-empty__busy"><svg class="ss-spinner ss-spinner--14" width="14"/,
  );

  // 不给 art 就不放图（筛选无结果）
  assert.doesNotMatch(render(Empty, { description: "没有匹配的 skill" }), /<img/);
  assert.match(
    render(Empty, { description: "还没有 skill", art: "emptyFolder" }),
    /src="empty-folder\.png"/,
  );
  // 小黑猫三张都按显示尺寸原样画（2x 资源），不裁切
  const scanRule = cssRule(uiCss, ".ss-empty__art--scanning");
  assert.match(scanRule, /width:\s*472px/);
  assert.match(scanRule, /height:\s*150px/);
  assert.doesNotMatch(uiCss, /ss-empty__art[^{]*\{[^}]*object-fit/);
  const smallRule = cssRule(uiCss, ".ss-empty__art--emptyFolder");
  assert.match(smallRule, /width:\s*250px/);
  assert.match(smallRule, /height:\s*110px/);
});

// ===== 抽屉（2026-09-25，取代 ▸ / ▾ 字符）=====

test("DrawerHandle：名字前一枚 10px 线形箭头（1.4、ink-mute），无键面、命中 18；平时不画，行悬停 / 键盘焦点 / 拉开时出，`always` 常显；收起朝右 ›、拉开转 90° 朝下 ˅", () => {
  const closed = render(DrawerHandle, {
    open: false,
    onToggle: noop,
    label: "defuddle 的详情",
    controls: "d1",
  });
  assert.match(
    closed,
    /^<button type="button" class="ss-drawerhandle" aria-label="defuddle 的详情" aria-expanded="false" aria-controls="d1"><svg class="ss-chevron ss-drawerhandle__glyph" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1\.4"[^>]*><path d="M1\.5 3\.5 5 7 8\.5 3\.5"><\/path><\/svg><\/button>$/,
  );
  assert.match(
    render(DrawerHandle, { open: true, onToggle: noop, label: "x" }),
    /class="ss-drawerhandle is-open" aria-label="x" aria-expanded="true"/,
  );
  // 没有勾选框的行（网关行）常显；`lead`（名字前 + 另一套方向）已并入统一的形与方向
  assert.match(
    render(DrawerHandle, { open: false, onToggle: noop, label: "x", always: true }),
    /class="ss-drawerhandle is-always"/,
  );
  assert.doesNotMatch(uiCss, /is-lead/);
  const rule = cssRule(uiCss, ".ss-drawerhandle");
  assert.match(rule, /width:\s*18px/);
  assert.match(rule, /height:\s*18px/);
  assert.match(rule, /background:\s*none/);
  assert.match(rule, /color:\s*var\(--ink-mute\)/);
  assert.match(rule, /opacity:\s*0/);
  assert.doesNotMatch(rule, /box-shadow|border:\s*1/);
  // 出现的几种情形：悬停这一行、键盘焦点在这一行（只认键盘模式）、拉手自己有键盘焦点、已拉开
  assert.match(
    uiCss,
    /\[data-drawer-row\]:hover \.ss-drawerhandle,\s*html:not\(\[data-input="pointer"\]\) \[data-drawer-row\]:focus-visible \.ss-drawerhandle,\s*html:not\(\[data-input="pointer"\]\) \[data-drawer-row\]:has\(:focus-visible\) \.ss-drawerhandle,\s*html:not\(\[data-input="pointer"\]\) \.ss-drawerhandle:focus-visible,\s*html\[data-input="keyboard"\] \[data-drawer-row\]:focus-within \.ss-drawerhandle,\s*\.ss-drawerhandle\.is-open,\s*\.ss-drawerhandle\.is-always \{\s*opacity: 1;/,
  );
  // 图形本是 ˅：收起转成 ›，拉开回到 ˅（转 90°），260ms 弹簧
  const glyph = cssRule(uiCss, ".ss-drawerhandle__glyph");
  assert.match(glyph, /transform:\s*rotate\(-90deg\)/);
  assert.match(glyph, /transition:\s*transform var\(--dur-drawer\) var\(--spring-slide\)/);
  assert.match(
    cssRule(uiCss, ".ss-drawerhandle.is-open .ss-drawerhandle__glyph"),
    /transform:\s*none/,
  );
});

test("SentenceKey（#658）：一句灰字 + 6 + 拉手那枚线形 ›，整句一颗键、不画键面；样式与「还有 N 条 ˅」共用一条规则；› 不转动、没有 aria-expanded", () => {
  const html = render(SentenceKey, {
    ariaLabel: "查看全部近一周热门",
    onClick: noop,
    children: "全部",
  });
  assert.match(
    html,
    /^<button type="button" class="ss-sentencekey" aria-label="查看全部近一周热门">全部<svg class="ss-chevron ss-sentencekey__glyph is-forward" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1\.4"[^>]*><path d="M1\.5 3\.5 5 7 8\.5 3\.5"><\/path><\/svg><\/button>$/,
  );
  assert.doesNotMatch(html, /aria-expanded/);
  // 同一条规则：14 ink-mute、间 6、没有键面、箭头光标；悬停 / 键盘焦点转 ink
  const rule = cssRule(uiCss, ".ss-sentencekey");
  assert.match(uiCss, /\.ss-sentencekey,\s*\.ss-noticequeue__key \{/);
  assert.match(rule, /font-size:\s*var\(--size-caption\)/);
  assert.match(rule, /color:\s*var\(--ink-mute\)/);
  assert.match(rule, /gap:\s*6px/);
  assert.match(rule, /background:\s*transparent/);
  assert.match(rule, /border:\s*0/);
  assert.match(rule, /cursor:\s*default/);
  assert.doesNotMatch(rule, /box-shadow/);
  assert.match(
    uiCss,
    /\.ss-sentencekey:is\(:hover, :focus-visible\),\s*\.ss-noticequeue__key:is\([^)]*\) \{\s*color: var\(--ink\);/,
  );
  assert.match(
    uiCss,
    /\.ss-sentencekey:focus-visible,\s*\.ss-noticequeue__key:focus-visible \{\s*outline: 1px solid var\(--accent\);/,
  );
  // 箭头是拉手那枚 ˅ 转 -90° 成 ›，不转动
  const glyph = cssRule(uiCss, ".ss-sentencekey__glyph");
  assert.doesNotMatch(glyph, /transition/);
  assert.match(
    cssRule(uiCss, ".ss-sentencekey__glyph.is-forward"),
    /transform:\s*rotate\(-90deg\)/,
  );
});

test("SentenceKey 原位开合（#663）：`其余 N 个 ˅` 原样朝下、`收起 ˄` 转 180°；带 aria-expanded 与 aria-controls", () => {
  const more = render(SentenceKey, {
    glyph: "down",
    expanded: false,
    controls: "dests",
    onClick: noop,
    children: "其余 4 个",
  });
  assert.match(
    more,
    /^<button type="button" class="ss-sentencekey" aria-expanded="false" aria-controls="dests">其余 4 个<svg class="ss-chevron ss-sentencekey__glyph is-down"/,
  );
  const less = render(SentenceKey, {
    glyph: "up",
    expanded: true,
    controls: "dests",
    onClick: noop,
    children: "收起",
  });
  assert.match(
    less,
    /aria-expanded="true" aria-controls="dests">收起<svg class="ss-chevron ss-sentencekey__glyph is-up"/,
  );
  assert.match(cssRule(uiCss, ".ss-sentencekey__glyph.is-up"), /transform:\s*rotate\(180deg\)/);
  // 拉开着不转 ink（只有悬停 / 焦点转，同合集页原来那颗键）
  assert.doesNotMatch(uiCss, /\.ss-sentencekey:is\([^)]*aria-expanded/);
});

test("Drawer：行下的详情，不垫色块、左沿对齐名字，上 6 下 12、下沿 row-line；高度 0 ↔ 内容高 260ms 机械缓动", () => {
  const open = render(Drawer, { open: true, id: "d1", children: "传输 stdio" });
  assert.equal(
    open,
    '<div class="ss-drawer is-open" id="d1" data-focus-fallback=""><div class="ss-drawer__clip"><div class="ss-drawer__room"><div class="ss-drawer__well">传输 stdio</div></div></div></div>',
  );
  // 收起：外层留着（高 0，拉开时才有动效可播），里面不挂内容，读屏与键盘都进不去
  const closed = render(Drawer, { open: false, className: "mx-drawer", children: "x" });
  assert.equal(
    closed,
    '<div class="ss-drawer mx-drawer" inert="" data-focus-fallback=""><div class="ss-drawer__clip"></div></div>',
  );
  const outer = cssRule(uiCss, ".ss-drawer");
  assert.match(outer, /grid-template-rows:\s*0fr/);
  assert.match(outer, /transition:\s*grid-template-rows var\(--dur-drawer\) var\(--ease-mech\)/);
  assert.match(cssRule(uiCss, ".ss-drawer.is-open"), /grid-template-rows:\s*1fr/);
  assert.match(cssRule(uiCss, ".ss-drawer__clip"), /overflow:\s*hidden/);
  const room = cssRule(uiCss, ".ss-drawer__room");
  assert.match(room, /padding:\s*6px 0 var\(--space-sm\)/);
  assert.match(room, /border-bottom:\s*var\(--border-row\)/);
  const well = cssRule(uiCss, ".ss-drawer__well");
  assert.doesNotMatch(
    well,
    /background|box-shadow|border-radius|padding/,
    "抽屉不垫色块：详情缩进到名字、夹在这一行与下一条行线之间，归属已经清楚",
  );
  // 收起后等滑完再卸内容：JS 不另存 260，读 tokens.css 的 --dur-drawer
  const drawerSrc = readFileSync(new URL("../src/ui/Drawer.tsx", import.meta.url), "utf8");
  assert.match(drawerSrc, /motionMs\("--dur-drawer"\)/);
  assert.doesNotMatch(drawerSrc, /\b260\b/);
  // 减少动效：即时
  const reduced = uiCss.slice(uiCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.ss-drawerhandle,\s*\.ss-drawerhandle__glyph,\s*\.ss-drawer,/);
});

// 2026-09-25：页面不再覆盖 .ss-drawer__well / __room 来对齐左沿、去掉行线
test("Drawer inset / rule / flush：左沿（和右沿）让位写在 well 上，行线与上内边距可以交给行", () => {
  const html = render(Drawer, { open: true, inset: 56, rule: false, flush: true, children: "x" });
  assert.match(html, /class="ss-drawer is-open is-bare is-flush"/);
  assert.match(html, /class="ss-drawer__well" style="margin-inline-start:56px">x</);
  assert.match(
    render(Drawer, { open: true, inset: { start: "calc(34px + 24px)", end: 24 }, children: "x" }),
    /style="margin-inline-start:calc\(34px \+ 24px\);margin-inline-end:24px"/,
  );
  assert.match(cssRule(uiCss, ".ss-drawer.is-bare .ss-drawer__room"), /border-bottom:\s*0/);
  assert.match(cssRule(uiCss, ".ss-drawer.is-flush .ss-drawer__room"), /padding-top:\s*0/);
});

test("刚写入的格子（#427）：格子底不动，只动记号；批量按行错开；减少动效时即时", () => {
  // 整格反色撤了：格子本身不播动画、不变底色；错开的延迟由表格写在格子上（--flash-delay，缺省 0）
  assert.doesNotMatch(uiCss, /\[data-flash\] \{/);
  assert.equal((uiCss.match(/var\(--flash-delay, 0ms\) both;/g) ?? []).length, 4);
  // 涟漪用 forwards：批量里还没轮到的格，延迟期间不先套上 from 帧
  assert.match(
    uiCss,
    /ss-fill-ripple var\(--dur-fill-ripple\)[^;]*var\(--flash-delay, 0ms\) forwards;/,
  );
  assert.doesNotMatch(uiCss, /@keyframes ss-flash/);
  // 减少动效：三层都不播
  const reduced = uiCss.slice(uiCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(
    reduced,
    /\[data-flash\] \.ss-dot__fill,\s*\[data-flash\] \.ss-dot__ring,\s*\[data-flash\] \.ss-dot__ripple \{\s*animation: none !important;/,
  );
});

// ===== 内容区的滚动容器（DESIGN「Layout」）=====
//
// 样式断言：吸顶的选择操作条落点全由 App.css 的滚动容器决定，组件层看不见。
// V4 起滚动容器是机面里的 .face__scroll（D1 删顶栏，内容进一块机面）。
// 在 WebKit 里量过：sticky 的落点按滚动容器的**内容盒**算，它上下内边距是多少，
// 吸顶的条就离边多少，滚过去的内容从缝里漏出来。
// （UI v4 删掉了贴底待处理窗，原来钉 .skills-tab / .pending-bar 贴底的两条断言随之退役）

const appCss = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");

/// 取一条规则的声明块；找不到就让断言失败，别静默放过
function ruleOf(selector: string): string {
  const match = appCss.match(
    new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  );
  assert.ok(match, `App.css 里找不到规则 ${selector}`);
  return match[1];
}

test("内容区：滚动容器上下不留内边距，否则吸顶条的落点被顶开，内容从缝里漏出来", () => {
  const content = ruleOf(".face__scroll");
  assert.match(content, /overflow:\s*auto/);
  const padding = content.match(/\bpadding:\s*([^;]+);/);
  assert.ok(padding, ".face__scroll 要显式写 padding");
  const sides = padding[1].trim().split(/\s+(?![^(]*\))/);
  assert.equal(sides.length, 3, ".face__scroll 的 padding 写成「上 左右 下」三段，好看出上下是 0");
  assert.equal(sides[0], "0", ".face__scroll 的上内边距必须是 0");
  assert.equal(sides[2], "0", ".face__scroll 的下内边距必须是 0");
  // 贴底待处理窗已取消，它的样式不该回来
  assert.doesNotMatch(appCss, /\.pending-bar\b/);
});

// ===== 推入页盖住下面那一页（真窗口走查：添加来源页上叠着位置页吸顶的页面头）=====

test("推入页的层级高过位置页里所有吸顶元素（Matrix.css 的 z-index），确认框与提示框仍在它上面", () => {
  const matrixCss = readFileSync(new URL("../src/Matrix.css", import.meta.url), "utf8");
  const zOf = (name: string) => Number(tokensCss.match(new RegExp(`--z-${name}:\\s*(\\d+);`))?.[1]);
  // 格子提示框（在内容流里、只在表内比高低）之外的吸顶层
  const sticky = [...matrixCss.matchAll(/([^{}]+)\{[^}]*z-index:\s*(\d+)/g)]
    .filter(([, sel]) => !/\.ss-tip/.test(sel))
    .map((m) => Number(m[2]));
  assert.ok(
    zOf("pushed") > Math.max(...sticky),
    `--z-pushed ${zOf("pushed")} 要高过 Matrix 的 ${Math.max(...sticky)}`,
  );
  assert.ok(zOf("confirm") > zOf("pushed"), "确认框要在推入页上面");
  assert.ok(zOf("tip") > zOf("confirm"), "提示框要在确认框上面");
});

test("holdInert：推入页打开时下面那一页加 inert，多页同时持有时最后一个释放才摘掉", () => {
  const attrs = new Map<string, string>();
  const root = {
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    removeAttribute: (n: string) => void attrs.delete(n),
  };
  const a = holdInert(root);
  assert.equal(attrs.get("inert"), "");
  const b = holdInert(root);
  a();
  assert.equal(attrs.has("inert"), true, "还有一页推入页开着");
  a();
  assert.equal(attrs.has("inert"), true, "同一个释放函数调两次只算一次");
  b();
  assert.equal(attrs.has("inert"), false);
});

test("focusBackTo：返回时焦点还给进页前那颗键；鼠标点进来（body）或那颗键已不在页面上时，还给调用方给的入口键（#436）", () => {
  const body = { isConnected: true, name: "body" };
  const key = { isConnected: true, name: "key" };
  const entry = { isConnected: true, name: "entry" };
  const gone = { isConnected: false, name: "gone" };
  // Tab + 回车进来：进页前那颗键拿着焦点，就还给它
  assert.equal(
    focusBackTo(key, body, () => entry),
    key,
  );
  // 鼠标点进来：WebKit 点按钮不给焦点，进页前是 body
  assert.equal(
    focusBackTo(body, body, () => entry),
    entry,
  );
  // 进页前没有焦点元素
  assert.equal(
    focusBackTo(null, body, () => entry),
    entry,
  );
  // 进页前那颗键已经卸掉（从来源管理页的 `+ 来源` 进添加来源页、回来时那一页重挂）
  assert.equal(
    focusBackTo(gone, body, () => entry),
    entry,
  );
  // 没给入口键、或入口键也不在页面上：不动焦点
  assert.equal(focusBackTo(body, body), null);
  assert.equal(
    focusBackTo(body, body, () => null),
    null,
  );
  assert.equal(
    focusBackTo(body, body, () => gone),
    null,
  );
});

test("focusBackTo entryFirst：入口键在页面上就先还给它，不看进页前那颗键（发现页装完整叠收起，#438）", () => {
  const body = { isConnected: true, name: "body" };
  const key = { isConnected: true, name: "key" };
  const entry = { isConnected: true, name: "entry" };
  const gone = { isConnected: false, name: "gone" };
  assert.equal(
    focusBackTo(key, body, () => entry, true),
    entry,
  );
  // 入口键不在了：照旧还给进页前那颗键
  assert.equal(
    focusBackTo(key, body, () => gone, true),
    key,
  );
  assert.equal(
    focusBackTo(body, body, () => null, true),
    null,
  );
});

test("提示框：墨窗 face 字、control 7 圆角 + 浮层投影；平铺在页面流里的灰面板不浮起、无阴影", () => {
  const tip = cssRule(uiCss, ".ss-tip");
  assert.match(tip, /background:\s*var\(--ink\)/);
  assert.match(tip, /color:\s*var\(--face\)/);
  assert.match(tip, /border-radius:\s*var\(--radius-control\)/);
  assert.match(tip, /box-shadow:\s*var\(--elev-float\)/);
  const panel = cssRule(uiCss, ".ss-noticepanel");
  assert.doesNotMatch(panel, /box-shadow/);
});

test("层次只用 token：src 里凡是 box-shadow 都是凹 / 抬起 / 浮 token（或它们的组合）/ none；指示点的灯罩环只在 .ss-indicator 上", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const walk = (dir: URL): URL[] =>
    readdirSync(dir).flatMap((name) => {
      const u = new URL(name, dir.href.endsWith("/") ? dir : new URL(dir.href + "/"));
      return statSync(u).isDirectory() ? walk(new URL(u.href + "/")) : [u];
    });
  const css = walk(new URL("../src/", import.meta.url)).filter((u) => u.pathname.endsWith(".css"));
  const allowed =
    /^var\(--(elev-float|recess-(input|tabs|track)|raise(-hover|-pressed|-ink|-ink-pressed)?)\)$/;
  for (const u of css) {
    const src = readFileSync(u, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
    for (const block of src.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const m of block[2].matchAll(/box-shadow:\s*([^;]+);/g)) {
        const v = m[1].trim();
        if (v === "0 0 0 2px var(--accent-halo)") {
          for (const sel of block[1].split(","))
            assert.match(sel, /\.ss-indicator/, `${u.pathname}: 灯罩环只给指示点（${sel.trim()}）`);
          continue;
        }
        // 组件暴露的变量钩子：默认值仍须是层次 token（var(--key-shadow, var(--raise))，2026-09-30）
        const hook = /^var\(--[a-z-]+, (var\(--[a-z-]+\))\)$/.exec(v);
        assert.ok(
          v === "none" ||
            (hook !== null && allowed.test(hook[1])) ||
            v.split(",").every((part) => allowed.test(part.trim())),
          `${u.pathname}: box-shadow: ${v}`,
        );
      }
    }
  }
});

test("Toast 整句：文字段是动词（600）、图标组与名字是嵌入的节点；渲染出来与拆成几段动词写的一样", () => {
  const agents = [{ id: "codex", name: "Codex" }];
  const strip = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "[图]");
  // 图标在中间：`从 [图标] 移除 名字` 是两段动词夹着图标组
  const unlink = strip(
    render(Toast, {
      kind: "success",
      sentence: "toast.line.success.unlink",
      agents,
      names: ["pdf"],
    }),
  );
  assert.match(
    unlink,
    /<span class="ss-toast__verb">从<\/span><span class="ss-toast__agents">.*<\/span><span class="ss-toast__verb">移除<\/span><span class="ss-toast__names">pdf<\/span>/,
  );
  // 名字在最前的失败句
  assert.match(
    strip(
      render(Toast, { kind: "cannot", sentence: "toast.line.cannot.link", agents, names: ["pdf"] }),
    ),
    /<span class="ss-toast__names">pdf<\/span><span class="ss-toast__verb">加到<\/span><span class="ss-toast__agents">.*<\/span><span class="ss-toast__verb">失败<\/span>/,
  );
  // 批量：占 `{names}` 的位置的是数量读数
  const count = render(Toast, {
    kind: "success",
    sentence: "toast.line.success.link",
    agents,
    reading: createElement(ToastCount, { n: 3, line: "toast.count.skills" }),
  });
  assert.match(count, /<\/span><span class="ss-toast__reading"><span class="ss-toast__count">/);
  // 没有名字也没有读数：占位符什么都不画，句子里的空格不进 DOM
  assert.match(
    strip(render(Toast, { kind: "success", sentence: "toast.line.success.linkBare", agents })),
    /<span class="ss-toast__verb">加到<\/span><span class="ss-toast__agents">.*<\/span><\/div>$/,
  );
});

test("sentencePieces：文字段随译文的语序出现，嵌入的节点各在原位（英文 `Removed 名字 from [图标]`）", async () => {
  const { sentencePieces } = await import("../src/ui/sentence.tsx");
  const { formatRich } = await import("../src/i18n.ts");
  const html = render(
    () =>
      createElement(
        "div",
        null,
        ...sentencePieces(
          formatRich("Couldn't remove {names} from {agents}", {
            names: createElement("b", null, "pdf"),
            agents: createElement("i", null, "[图]"),
          }),
          (text, key) => createElement("span", { key }, text),
        ),
      ),
    {},
  );
  assert.equal(
    html,
    "<div><span>Couldn&#x27;t remove</span><b>pdf</b><span>from</span><i>[图]</i></div>",
  );
});

test("ToastCount：整句按数量取，数字换成 ss-toast__num 节点；单位与语序随目录", () => {
  assert.equal(
    render(ToastCount, { n: 11, line: "market.update.count" }),
    '<span class="ss-toast__count"><span class="ss-toast__num">11</span> 个 skill</span>',
  );
});

test("Toast 失败句：对象 + 动作 + 失败（2026-09-29 产品负责人：不用「没 + 动词」）", () => {
  const text = (props: Record<string, unknown>) =>
    render(Toast, props)
      .replace(/<svg[\s\S]*?<\/svg>/g, "[图]")
      .replace(/<[^>]+>/g, "");
  // 名字在前，句尾「失败」
  assert.match(
    text({
      kind: "cannot",
      sentence: "market.toast.updateCannot",
      names: ["orca-cli"],
      reason: "仓库超过 200 MB，无法下载",
    }),
    /orca-cli更新失败·仓库超过 200 MB，无法下载/,
  );
  // 带方向、图标在中间的整句：失败是它自己的一句（`名字 从 [图标] 移除失败`）
  assert.match(
    text({
      kind: "cannot",
      sentence: "toast.line.cannot.unlink",
      agents: [{ id: "codex", name: "Codex" }],
      names: ["pdf"],
    }),
    /pdf从.*移除失败/,
  );
  // 动词后跟着图标：「失败」单独一截
  assert.match(
    text({
      kind: "cannot",
      sentence: "toast.line.cannot.link",
      agents: [{ id: "codex", name: "Codex" }],
      names: ["pdf"],
    }),
    /pdf加到.*失败/,
  );
  // 没有图标：占位符两侧的字并成一段，不拆出孤零零的「拆开」「失败」
  const noIcon = render(Toast, {
    kind: "cannot",
    sentence: "toast.line.cannot.split",
    names: ["x"],
  });
  assert.match(noIcon, /<span class="ss-toast__verb">拆开失败<\/span>/);
  // 成功与部分失败照旧
  assert.doesNotMatch(
    text({ kind: "success", sentence: "market.toast.updateDone", names: ["pdf"] }),
    /失败/,
  );
  assert.doesNotMatch(
    text({
      kind: "partial",
      sentence: "toast.line.partial.link",
      names: ["a"],
      tally: { done: 1, failed: 1 },
    }),
    /加上失败/,
  );
  // 部分失败而名字写的是没成的：整句自己写好，名字在前、句尾「失败」
  assert.match(
    text({
      kind: "partial",
      sentence: "sources.add.cannot",
      names: ["A"],
      tally: { done: 1, failed: 1 },
    }),
    /A添加失败/,
  );
});

test("Button flat：只对默认键，平贴纸面键（高 22、无投影、hairline 细边、悬停才浮起），不叠加紧凑尺寸", () => {
  const html = render(Button, { flat: true, size: "compact", children: "更新" });
  assert.match(html, /class="ss-btn ss-btn--flat"/);
  assert.doesNotMatch(html, /ss-btn--compact/);
  assert.doesNotMatch(
    render(Button, { flat: true, variant: "quiet", children: "x" }),
    /ss-btn--flat/,
  );
  assert.doesNotMatch(render(Button, { children: "x" }), /ss-btn--flat/);
  const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  assert.match(css, /\.ss-btn--flat \{[^}]*height: 22px[^}]*box-shadow: none/);
  // 悬停与按下不压掉键盘焦点环（outline-color: transparent 只给没有焦点环的键）
  assert.match(
    css,
    /\.ss-btn--flat:hover:not\(:disabled\):not\(:focus-visible\) \{[^}]*raise-hover/,
  );
  assert.match(css, /\.ss-btn--flat:active:not\(:disabled\):not\(:focus-visible\) \{/);
});
