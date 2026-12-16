/// 设置「关于」里的 `使用统计和错误报告` 与 `反馈问题`（spec 2026-10-04-reporting-feedback R5、R6、R9、R13；#313 R17，画板 v6）：
/// `使用统计和错误报告` 一行：名字、一句灰字后接浅键 `隐私说明 ↗`，右端一个开关；这份构建不能上报（开发版没设地址、
/// DO_NOT_TRACK）时整行不画。`反馈问题` 单独一行：右端外链默认键 `在 GitHub 提 ↗` 与默认键紧凑 `写反馈`
/// （有接收服务就有，DO_NOT_TRACK 不管它）
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { render } from "./ui-render.ts";

const noop = () => {};
const { ReportRow, FeedbackRow, PRIVACY_URL, ISSUES_URL } =
  await import("../src/pages/ReportRow.tsx");

/// 灰字那一格里的句后浅键（不垫底）
const quietIn = (html: string) =>
  html.match(/<button[^>]*class="ss-btn ss-btn--quiet ss-btn--inline"[^>]*>[^<]*</g) ?? [];
/// 灰字那一格（settings-page__note）与右端控件列
const noteOf = (html: string) =>
  html.match(
    /<div class="settings-page__note">[^]*?<\/div><\/div><div class="settings-page__controls">/,
  )?.[0] ?? "";
const controlsOf = (html: string) => html.slice(html.indexOf("settings-page__controls"));

test("能上报时：名字、灰字、句后浅键只有隐私说明、右端只有开关（开着）", () => {
  const html = render(ReportRow, {
    settings: { autoReport: true, available: true, feedback: true },
    onChange: noop,
    onPrivacy: noop,
  });
  assert.match(html, /使用统计和错误报告/);
  const quiet = quietIn(html);
  assert.equal(quiet.length, 1);
  assert.match(quiet[0], />隐私说明</);
  // 句后浅键：不垫底，与句子之间一个「 · 」（2026-10-06）
  assert.match(
    html,
    /用于改进 Sophia 和排查问题 · (?:<span[^>]*>)?<button[^>]*class="ss-btn ss-btn--quiet ss-btn--inline"[^>]*>隐私说明</,
  );
  assert.equal((noteOf(html).match(/ss-btn--quiet/g) ?? []).length, 1);
  // R17：反馈与 GitHub 不在这一行
  assert.doesNotMatch(html, /在 GitHub 提|反馈问题|写反馈/);
  assert.match(controlsOf(html), /role="switch"[^>]*aria-checked="true"/);
  assert.doesNotMatch(controlsOf(html), /<button[^>]*class="ss-btn/);
});

test("关着时开关画成关", () => {
  const html = render(ReportRow, {
    settings: { autoReport: false, available: true, feedback: true },
    onChange: noop,
    onPrivacy: noop,
  });
  assert.match(html, /role="switch"[^>]*aria-checked="false"/);
});

test("不能上报（没地址、DO_NOT_TRACK）或还没读回来：使用统计那一行不画", () => {
  for (const settings of [
    { autoReport: true, available: false, feedback: true },
    { autoReport: true, available: false, feedback: false },
    null,
  ]) {
    assert.equal(render(ReportRow, { settings, onChange: noop, onPrivacy: noop }), "");
  }
});

test("隐私说明的键调 onPrivacy，链到公开仓库里的 PRIVACY.md", () => {
  assert.equal(PRIVACY_URL, "https://github.com/zhengjiaqiao/sophia/blob/main/PRIVACY.md");
  const src = readFileSync(new URL("../src/pages/ReportRow.tsx", import.meta.url), "utf8");
  assert.match(
    src,
    /<Button variant="quiet" inline onClick=\{onPrivacy\}>\s*\{t\("settings\.about\.privacy"\)\}/,
  );
  const page = readFileSync(new URL("../src/pages/SettingsPage.tsx", import.meta.url), "utf8");
  assert.match(page, /onPrivacy=\{\(\) => void openUrl\(PRIVACY_URL\)/);
});

// ── 反馈问题（#313 R17）──

test("反馈问题单独一行：名字、灰字一句，右端外链默认键 `在 GitHub 提 ↗` 与默认键紧凑 `写反馈`", () => {
  const html = render(FeedbackRow, {
    settings: { autoReport: true, available: true, feedback: true },
    onFeedback: noop,
    onGithub: noop,
  });
  assert.match(html, /<div class="settings-page__label">反馈问题<\/div>/);
  assert.match(html, /<div class="settings-page__note">写几句话、贴张截图就能发出<\/div>/);
  assert.doesNotMatch(html, /  /);
  assert.equal(quietIn(html).length, 0);
  // 右端：外链默认键（末尾 ↗）在左，`写反馈` 在最右（2026-10-09 产品负责人：GitHub 做成键放在写反馈旁边）
  assert.match(
    html,
    /<div class="settings-page__controls">(?:<span[^>]*>)*<button[^>]*class="ss-btn ss-btn--compact"[^>]*>在 GitHub 提<svg class="ss-btn__external"[^]*?<\/button>(?:<\/span>)*<span class="settings-page__check">(?:<span[^>]*>)*<button[^>]*class="ss-btn ss-btn--compact"[^>]*>写反馈<\/button>/,
  );
  assert.doesNotMatch(html, /role="switch"|隐私说明/);
  assert.doesNotMatch(controlsOf(html), /ss-btn--quiet/);
});

test("DO_NOT_TRACK（不能上报）但有接收服务：反馈那一行照画；没有接收服务或还没读回来：不画", () => {
  assert.match(
    render(FeedbackRow, {
      settings: { autoReport: true, available: false, feedback: true },
      onFeedback: noop,
      onGithub: noop,
    }),
    />写反馈<\/button>/,
  );
  for (const settings of [{ autoReport: true, available: true, feedback: false }, null]) {
    assert.equal(render(FeedbackRow, { settings, onFeedback: noop, onGithub: noop }), "");
  }
});

test("发出去之后的提示条挂在 `写反馈` 键那一格里（FloatingToast 锚在它下面）", () => {
  const html = render(FeedbackRow, {
    settings: { autoReport: true, available: true, feedback: true },
    onFeedback: noop,
    onGithub: noop,
    feedbackNote: "<<sent>>",
  });
  assert.match(
    html,
    /<span class="settings-page__check">(?:<span[^>]*>)*<button[^>]*>写反馈<\/button>(?:<\/span>)*&lt;&lt;sent&gt;&gt;<\/span>/,
  );
});

test("键与外链接线：`写反馈` 调 onFeedback（设置页打开应用内反馈小窗），`在 GitHub 提` 调 onGithub（打开新 issue 页）", () => {
  const src = readFileSync(new URL("../src/pages/ReportRow.tsx", import.meta.url), "utf8");
  assert.match(
    src,
    /<Button size="compact" onClick=\{onFeedback\}>\s*\{t\("settings\.about\.feedbackWrite"\)\}/,
  );
  assert.match(
    src,
    /<Button size="compact" external onClick=\{onGithub\}>\s*\{t\("settings\.about\.github"\)\}/,
  );
  assert.equal(ISSUES_URL, "https://github.com/zhengjiaqiao/sophia/issues/new/choose");
  const page = readFileSync(new URL("../src/pages/SettingsPage.tsx", import.meta.url), "utf8");
  const start = page.indexOf("<FeedbackRow");
  const row = page.slice(start, page.indexOf("\n        />", start));
  assert.match(row, /onFeedback=\{\(\) => openFeedback\("settings"\)\}/);
  assert.match(
    row,
    /onGithub=\{\(\) => void openUrl\(ISSUES_URL\)\.catch\(\(e\) => onError\(String\(e\)\)\)\}/,
  );
  assert.match(row, /feedbackNote=\{<FeedbackSentNote source="settings" align="end" \/>\}/);
  // 关于一节的先后：版本 → 使用统计和错误报告 → 反馈问题（画板 v6）
  const about = page.indexOf('t("settings.about.version")');
  assert.ok(about > 0 && about < page.indexOf("<ReportRow"));
  assert.ok(page.indexOf("<ReportRow") < page.indexOf("<FeedbackRow"));
});

// #313 R18：设置页的灰字是短句，不用「 · 」串几段短语（句后外链前的「 · 」在代码里拼，不在目录里）
test("设置页灰字的目录句子里没有「 · 」串联，三语一致", () => {
  for (const lang of ["zh-Hans", "zh-Hant", "en"]) {
    const catalog = JSON.parse(
      readFileSync(new URL(`../locales/${lang}/settings.json`, import.meta.url), "utf8"),
    ) as Record<string, unknown>;
    const notes = Object.entries(catalog).filter(([key]) => /\.(hint|note\w*|\w+Note)$/.test(key));
    assert.ok(notes.length >= 9, `${lang}: ${notes.map(([k]) => k).join(", ")}`);
    for (const [key, value] of notes) assert.doesNotMatch(String(value), /·/, `${lang} ${key}`);
  }
});
