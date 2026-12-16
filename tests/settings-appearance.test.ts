/// 设置「界面」一节（spec 2026-09-30-language-and-theme R1 R2，设计稿 https://claude.ai/artifact/7ZoeBtNk7RbTLKoWnPEDY8 第 3 组，
/// 第三批画板 1A）：最前面一节，两行——「界面语言」在上（跟随系统 ｜ 简体中文 ｜ 繁體中文 ｜ English，说明句说系统控件跟随
/// macOS 的语言），「外观」在下（跟随系统 ｜ 浅色 ｜ 深色，2026-10-09 #397 起只用图标：显示器 / 太阳 / 月亮，名字进读屏名与提示框；下面一句灰字说跟随系统的意思）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { render } from "./ui-render.ts";
import { withCopy } from "./copy.ts";
import { setLocale } from "../src/i18n.ts";

const { AppearanceRow, APPEARANCE_ITEMS } = await import("../src/pages/AppearanceRow.tsx");
const { LanguageRow, LANGUAGE_ITEMS } = await import("../src/pages/LanguageRow.tsx");

test("1A 界面语言四项：跟随系统 ｜ 简体中文 ｜ 繁體中文 ｜ English，值是 system / zh-Hans / zh-Hant / en", () => {
  assert.deepEqual(
    LANGUAGE_ITEMS.map((i) => [i.id, i.label]),
    [
      ["system", "跟随系统"],
      ["zh-Hans", "简体中文"],
      ["zh-Hant", "繁體中文"],
      ["en", "English"],
    ],
  );
});

test("1A 语言名写成各自的自称，换了界面语言也不变；只有「跟随系统」随当前语言", () => {
  for (const [lang, system] of [
    ["en", "System"],
    ["zh-Hant", "跟隨系統"],
  ] as const) {
    setLocale(lang);
    try {
      assert.deepEqual(
        LANGUAGE_ITEMS.map((i) => i.label),
        [system, "简体中文", "繁體中文", "English"],
      );
    } finally {
      setLocale("zh-Hans");
    }
  }
});

test("1A 界面语言一行：设置行，标签与说明句在左、紧凑页签在右（原样显示，不转大写）；选中的那项亮着；读屏名写明", () => {
  const html = render(LanguageRow, { value: "zh-Hant", onChange: () => undefined });
  assert.match(html, /settings-page__label">界面语言</);
  // 名字与说明句在左栏，页签在右端一列（2026-10-04 画板 B）
  assert.ok(html.indexOf("settings-page__text") < html.indexOf("settings-page__controls"));
  assert.ok(html.indexOf("settings-page__controls") < html.indexOf("ss-tabs--compact"));
  assert.match(html, /aria-label="界面语言"/);
  assert.match(html, /ss-tabs--compact/);
  assert.doesNotMatch(html, /ss-cap/);
  assert.match(html, /aria-current="page"[^>]*>繁體中文</);
  // 没有说明句（2026-10-09 产品负责人）
  assert.doesNotMatch(html, /settings-page__note/);
  setLocale("en");
  try {
    const en = render(LanguageRow, { value: "en", onChange: () => undefined });
    assert.match(en, /settings-page__label">Language</);
    assert.doesNotMatch(en, /settings-page__note/);
  } finally {
    setLocale("zh-Hans");
  }
});

test("外观三项：跟随系统 ｜ 浅色 ｜ 深色，值是 system / light / dark", () => {
  assert.deepEqual(
    APPEARANCE_ITEMS.map((i) => [i.id, i.label]),
    [
      ["system", "跟随系统"],
      ["light", "浅色"],
      ["dark", "深色"],
    ],
  );
});

test("外观一行：标签「外观」+ 只有图标的紧凑页签（显示器 / 太阳 / 月亮，#397）+ 灰字；每项有读屏名与提示框，选中的那项亮着", () => {
  const html = render(AppearanceRow, { value: "dark", onChange: () => undefined });
  assert.match(html, /settings-page__label">外观</);
  assert.match(html, /aria-label="外观"/);
  assert.match(html, /ss-tabs--compact/);
  assert.match(html, /选「跟随系统」时，随 macOS 切换深浅色/);
  const tabs = [...html.matchAll(/<button[^>]*class="ss-tabs__tab[^"]*"[^>]*>([^]*?)<\/button>/g)];
  assert.equal(tabs.length, 3);
  // 每项只画图形（16px、24 画布折合 1.4 描边），名字不出现在键面上，作读屏名
  for (const [, inner] of tabs) {
    assert.match(inner, /^<svg width="16" height="16" viewBox="0 0 24 24"[^>]*stroke-width="2\.1"/);
    assert.doesNotMatch(inner.replace(/<[^>]+>/g, ""), /\S/);
  }
  assert.deepEqual(
    tabs.map(([b]) => b.match(/aria-label="([^"]+)"/)?.[1]),
    ["跟随系统", "浅色", "深色"],
  );
  assert.match(html, /aria-current="page"[^>]*aria-label="深色"/);
  // 名字也走提示框（组件库 Tooltip，不用原生 title）：每颗包在提示框里、提示框写同一个名字
  assert.equal(html.match(/class="ss-tipwrap/g)?.length, 3);
  for (const name of ["跟随系统", "浅色", "深色"])
    assert.match(html, new RegExp(`class="ss-tip[^"]*"[^>]*>${name}<`));
  assert.doesNotMatch(html, /\stitle="/);
});

test("设置页：「通用」是第一节（在「Skills 和 MCP」之前），语言在上、外观在下；外观读自 core、改了当场写，写不成读回原样", () => {
  const src = withCopy(
    readFileSync(new URL("../src/pages/SettingsPage.tsx", import.meta.url), "utf8"),
  );
  // 节名是节标题 section 17 / 600（#313 R1、R12，取代区块小标），节名下不画线
  assert.match(src, /<h2 className="settings-page__secname">通用<\/h2>/);
  assert.doesNotMatch(src, /<SectionLabel/);
  const css = readFileSync(new URL("../src/pages/SettingsPage.css", import.meta.url), "utf8");
  const secname = css.match(/\.settings-page__secname \{([^}]*)\}/)?.[1] ?? "";
  assert.match(secname, /font-size: var\(--size-section\)/);
  assert.match(secname, /font-weight: var\(--weight-section\)/);
  assert.match(secname, /color: var\(--ink\)/);
  // 设置行的灰字是说明：14 ink-faint（#313 R1）
  assert.match(css, /\.settings-page__note \{[^}]*color: var\(--ink-faint\)/);
  // 节序（画板 1A、B；2026-10-06 并节）：通用 → 界面语言 → 外观 → Skills 和 MCP
  const at = (re: RegExp) => src.search(re);
  assert.ok(at(/通用<\/h2>/) < at(/<LanguageRow /));
  assert.ok(at(/<LanguageRow /) < at(/<AppearanceRow /));
  assert.ok(
    at(/<AppearanceRow /) < at(/<h2 className="settings-page__secname">Skills 和 MCP<\/h2>/),
  );
  assert.match(src, /<AppearanceRow value=\{appearance\} onChange=\{/);
  assert.match(src, /api\.appearance\(\)/);
  assert.match(src, /api\.setAppearance\(next\)/);
  // 写不成：说「设置保存失败」（带「再试一次」，spec #239），重读 core 的真值（不是回到闭包里的旧值——快速连点时会盖掉后一次的选择）
  assert.match(
    src,
    /catch \(e\) \{\s*saveFailed\(e, \(\) => void changeAppearance\(next\)\);\s*void api\.appearance\(\)\.then\(setAppearanceState/,
  );
});

test("1A 设置页：界面语言读自 core（设置里存的那一项）、选了先画出来再写，写不成说原因、重读 core 的真值", () => {
  const src = readFileSync(new URL("../src/pages/SettingsPage.tsx", import.meta.url), "utf8");
  assert.match(src, /<LanguageRow value=\{language\} onChange=\{/);
  assert.match(src, /api\.uiLanguage\(\)\.then\(\s*\(v\) => setLanguageState\(v\.setting\)/);
  assert.match(src, /setLanguageState\(next\);\s*try \{\s*await api\.setUiLanguage\(next\)/);
  assert.match(
    src,
    /catch \(e\) \{\s*saveFailed\(e, \(\) => void changeLanguage\(next\)\);\s*void api\.uiLanguage\(\)\.then\(\s*\(v\) => setLanguageState\(v\.setting\)/,
  );
});

test("1A 正式入口做好了，开发用的切换入口（SYMSYNC_UI_LANG、sophiaSetLanguage）删掉", () => {
  const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  const rs = readFileSync(new URL("../src-tauri/src/language.rs", import.meta.url), "utf8");
  assert.doesNotMatch(main, /sophiaSetLanguage/);
  assert.doesNotMatch(rs, /SYMSYNC_UI_LANG|DEV_OVERRIDE|parse_override/);
});
