/// 添加 / 编辑模型提供商的弹窗（画板 9UGdeLt4rvg2dm8SpStvHo 第 9 屏；DESIGN「模型提供商页 › 加一家」）。
/// 服务端渲染只看初始态：编辑弹窗只有名称、地址、API Key；添加弹窗第一步是预设名单。弹窗里没有模型列表
/// （2026-10-08 提供商只管连接）。问丢弃等纯逻辑在 providers-view.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { render } from "./ui-render.ts";
import type { ProviderRow } from "../src/types.ts";

const { ProviderDialog } = await import("../src/ProviderDialog.tsx");
const noop = () => {};

const row: ProviderRow = {
  id: "deepseek",
  name: "DeepSeek",
  baseUrl: "https://api.deepseek.com",
  protocol: "chat",
  preset: "deepseek",
  key: "set",
  keyProblem: null,
  total: 6,
  agents: [],
  unreachable: null,
  unreachableDetail: null,
  keyInvalid: false,
};

test("编辑弹窗：确认框的层、宽档 480；标题「编辑 DeepSeek」；只有名称、地址、API Key（留空不改），没有模型列表", () => {
  const html = render(ProviderDialog, { row, rows: [row], onClose: noop, onSaved: noop });
  assert.match(html, /class="ss-confirm-veil ss-confirm-veil--full"/);
  assert.match(
    html,
    /<div class="ss-confirm ss-confirm--wide"[^>]*role="dialog"[^>]*aria-modal="true"/,
  );
  assert.match(html, /class="ss-confirm__title"[^>]*>编辑 DeepSeek</);
  for (const label of ["名称", "地址", "API Key"]) {
    assert.match(html, new RegExp(`<label class="gw-form__label"[^>]*>${label}</label>`));
  }
  assert.match(html, /placeholder="已保存，留空则不改"/);
  assert.doesNotMatch(html, /启用的模型/);
  assert.doesNotMatch(html, /换一家/);
  // 键区：取消（默认键）、保存（墨键），高 32 的那一档
  assert.match(
    html,
    /class="ss-confirm__foot".*<button[^>]*class="ss-btn ss-btn--row"[^>]*>取消<\/button>.*<button[^>]*class="ss-btn ss-btn--primary ss-btn--row"[^>]*>保存<\/button>/,
  );
});

test("添加弹窗第一步：标题「添加模型提供商」，预设名单在弹窗里选；还没有保存键", () => {
  const html = render(ProviderDialog, { row: null, rows: [], onClose: noop, onSaved: noop });
  assert.match(html, /class="ss-confirm__title"[^>]*>添加模型提供商</);
  assert.match(html, /class="gw-preset"/);
  assert.match(html, /provider-dialog__footlead[^]*?<svg[^]*?自定义地址<[^]*?取消/);
  assert.doesNotMatch(html, />保存</);
});

test("弹窗的排版：标签在上（12 ink-mute，下 4 是输入框）；页面 CSS 不写行与悬停带", () => {
  const css = readFileSync(new URL("../src/ProvidersPage.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.provider-dialog__field\s*\{[^}]*flex-direction: column;[^}]*gap: var\(--space-xxs\)/,
  );
  assert.doesNotMatch(css, /provider-dialog[^{]*:hover/);
});

// 走查 2026-10-08（产品负责人截图「这个页面问题太多了」）
test("弹窗不高过窗口：标题与键区钉住，中间一层在弹窗里滚动（带边缘渐隐）", () => {
  const html = render(ProviderDialog, { row, rows: [row], onClose: noop, onSaved: noop });
  assert.match(
    html,
    /class="ss-confirm__title"[^>]*>编辑 DeepSeek<\/div><div class="ss-layer__viewport ss-formdialog__viewport"[^>]*><div class="ss-formdialog__body"[^>]*>/,
  );
  // 键区在滚动层外面（滚动层之后）
  assert.match(html, /ss-formdialog__body.*<\/div><\/div><div class="ss-confirm__foot">/);
  const ui = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  const block = (sel: string) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = ui.match(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `找不到规则 ${sel}`);
    return m[1];
  };
  // 最高＝窗口高减上下各 24（遮罩层的内边距）
  assert.match(block(".ss-confirm--wide"), /max-height:\s*calc\(100vh - 2 \* var\(--space-xl\)\)/);
  assert.match(block(".ss-confirm--wide"), /flex-direction:\s*column/);
  assert.match(block(".ss-formdialog__viewport"), /flex:\s*1 1 auto/);
  assert.match(block(".ss-formdialog__body"), /overflow-y:\s*auto/);
});

test("编辑弹窗：名称下不再复述「会显示在哪」；API Key 框空着时下面没有话", () => {
  const html = render(ProviderDialog, { row, rows: [row], onClose: noop, onSaved: noop });
  assert.doesNotMatch(html, /会显示在模型提供商列表/);
  assert.doesNotMatch(html, /这看起来不是 API Key/);
});

test("弹窗里没有模型列表，也没有「试一下再启用」；添加弹窗 API Key 框下说保存后自动获取", () => {
  const css = readFileSync(new URL("../src/ProvidersPage.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /provider-dialog__(models|list|manual|rule)|providers-layer/);
  const edit = render(ProviderDialog, { row, rows: [row], onClose: noop, onSaved: noop });
  assert.doesNotMatch(edit, /启用|role="checkbox"|填模型 id/);
});

// 走查 2026-10-08 第 13 张：保存失败的灰面板文字列只占约 2/3 宽就折、「请检 / 查」从词中间断开。
// 节档的主句贪心折行（不用根上的 pretty，它会为了各行齐整提前折），中文只在标点处折，没有标点放不下才在任意处折
test("灰面板节档：主句占满再折、只在标点处折（keep-all + 贪心折行）", () => {
  const ui = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  const m = ui.match(/\n\.ss-noticepanel--section \.ss-noticepanel__message\s*\{([^}]*)\}/);
  assert.ok(m, "找不到 .ss-noticepanel--section .ss-noticepanel__message");
  assert.match(m[1], /word-break: keep-all;/);
  assert.match(m[1], /overflow-wrap: anywhere;/);
  assert.match(m[1], /text-wrap: wrap;/);
});

// 走查 2026-10-08 第 01 张：560 高里预设名单的框底与「自定义地址…」被弹窗下沿的渐隐切掉，名单框自己滚、弹窗也滚，
// 两层滚动。预设那一步弹窗中间不滚（`stretch`），名单框随弹窗余下的高收矮、只在名单里滚，`+ 自定义地址` 在键区左端
test("添加弹窗第一步只有一层滚动：弹窗中间不滚、名单框随余下的高收矮，名单在框里滚", () => {
  const html = render(ProviderDialog, { row: null, rows: [], onClose: noop, onSaved: noop });
  assert.match(html, /class="ss-formdialog__body ss-formdialog__body--stretch"/);
  const ui = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  const fill = ui.match(/\n\.ss-formdialog__body--stretch\s*\{([^}]*)\}/);
  assert.ok(fill, "找不到 .ss-formdialog__body--stretch");
  assert.match(fill[1], /display: flex;/);
  assert.match(fill[1], /overflow-y: hidden;/);
  const page = readFileSync(new URL("../src/ProvidersPage.css", import.meta.url), "utf8");
  assert.match(page, /\.provider-dialog--stretch[^{]*\{[^}]*flex: 1 1 auto;[^}]*min-height: 0;/);
  const form = readFileSync(new URL("../src/gatewayForm.css", import.meta.url), "utf8");
  for (const sel of [".gw-preset", ".gw-preset__box", ".gw-preset__scroll"]) {
    const esc = sel.replace(/[.]/g, "\\.");
    const m = form.match(new RegExp(`\\n${esc}\\s*\\{([^}]*)\\}`));
    assert.ok(m, sel);
    assert.match(m[1], /min-height: 0;/, sel);
  }
  // 填表那一步照旧在弹窗里滚
  const edit = render(ProviderDialog, { row, rows: [row], onClose: noop, onSaved: noop });
  assert.doesNotMatch(edit, /ss-formdialog__body--stretch/);
});
