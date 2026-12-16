/// 演示里照搬的应用界面文字：直接取应用的目录（`src/i18n/catalog.ts` 合好的 locales/<语言>/*.json），不在官网再写一份，
/// 应用改了说法官网跟着变。只在构建时（Astro 前言、页面组件）用；浏览器里要的句子由组件取好放进 data-*。
/// 填参数照应用 `formatMessage` 的中西文空格规则；参数是浏览器里再填的记号（`slot("agent")`）时原样放进去，
/// 空格留给浏览器里的 `fillSpaced` 补。
import { CATALOGS, type Message } from "../../../src/i18n/catalog.ts";
import type { Lang } from "./langs.ts";
import { joinList, spacedAt } from "./template.ts";

type Params = Record<string, string | number>;

function message(lang: Lang, key: string): Message {
  const m = CATALOGS[lang][key] ?? CATALOGS["zh-Hans"][key];
  if (m === undefined) throw new Error(`app catalog has no key ${key}`);
  return m;
}

function pick(m: Message, count: number, lang: Lang): string {
  if (typeof m === "string") return m;
  return (new Intl.PluralRules(lang).select(count) === "one" && m.one) || m.other;
}

const SLOT = /^\[\[\w+\]\]$/;

function format(template: string, key: string, params: Params): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string, at: number) => {
    if (!(name in params)) throw new Error(`app catalog ${key} needs {${name}}`);
    const v = String(params[name]);
    return SLOT.test(v) ? v : spacedAt(template, at, whole, v);
  });
}

/// 应用的一句：`appT("zh-Hans", "skills.verb.addTo", { agent: "Codex" })` → 「加到 Codex」
export function appT(lang: Lang, key: string, params: Params = {}): string {
  return format(pick(message(lang, key), 1, lang), key, params);
}

/// 按数量选写法的一句，`{count}` 自动带入
export function appTn(lang: Lang, key: string, count: number, params: Params = {}): string {
  return format(pick(message(lang, key), count, lang), key, { count, ...params });
}

/// 应用目录里的列表连接符（浏览器里并举名字用）
export const listSeps = (lang: Lang) => ({
  enum: appT(lang, "common.list.enum"),
  and: appT(lang, "common.list.and"),
});

/// 并举几个名字，同应用 `listText(items, "and")`
export const joinNames = (lang: Lang, items: readonly string[]) =>
  joinList(items, lang, listSeps(lang), "and");

/// agent 的显示名，同应用：品牌名是专名、三语原样（应用代码里也是写死的品牌名，不在目录里）；
/// Claude 桌面应用写应用的叫法（`common.term.claudeDesktop`，三语不同）；用量里的 Claude 只写「Claude」
/// （应用 src/usage/usageView.ts 的 USAGE_AGENTS：额度属于 Claude 账号，命令行、桌面应用、claude.ai 共用）。
/// 首屏短片与三个功能区都从这里取，不各写一份（测试核对用量那一项仍与应用一致）
const BRAND_NAMES = {
  codex: "Codex",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  "gemini-cli": "Gemini CLI",
  workbuddy: "WorkBuddy",
  "claude-usage": "Claude",
} as const;
export type AgentId = keyof typeof BRAND_NAMES | "claude";

export const agentName = (lang: Lang, id: AgentId): string =>
  id === "claude" ? appT(lang, "common.term.claudeDesktop") : BRAND_NAMES[id];
