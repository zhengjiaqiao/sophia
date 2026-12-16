/// 文案模板的占位约定（官网唯一一种）：`[[name]]`。
/// 服务端取文案时把占位参数传成 `slot("agent")`，取好带记号的整句放进 data-* 或传给演示逻辑，
/// 浏览器里（取不到整本目录）再用 `fillTemplate` 换成真值。
/// 不用目录自己的 `{name}`：它会撞构建检查的「HTML 残留 {占位符}」。无依赖，浏览器脚本可直接 import。

/// 占位记号：`slot("agent")` → `[[agent]]`
export const slot = (name: string): string => `[[${name}]]`;

/// 一次造几个：`slots("name", "agent")` → `{ name: "[[name]]", agent: "[[agent]]" }`
export function slots<K extends string>(...names: K[]): Record<K, string> {
  return Object.fromEntries(names.map((n) => [n, slot(n)])) as Record<K, string>;
}

/// 把模板里的 `[[x]]` 换成 params.x；params 里没有的记号换成空串
export function fillTemplate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\[\[(\w+)\]\]/g, (_, k: string) => String(params[k] ?? ""));
}

/// 拼进 HTML 的文字转义
export const esc = (s: string | number): string =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/// 中西文空格（照应用 src/i18n.ts 的 `spaced`）：嵌进句中的名字那一侧是西文（可打印 ASCII）、另一侧挨着汉字时隔一个空格，
/// 汉字名紧贴；挨着标点、空格、句首句尾不加
const HAN = /[\u3400-\u9fff]/;
const LATIN = /[\x21-\x7e]/;
export function spacedAt(template: string, at: number, whole: string, value: string): string {
  const before = template[at - 1] ?? "";
  const after = template[at + whole.length] ?? "";
  const lead = HAN.test(before) && LATIN.test(value.charAt(0)) ? " " : "";
  const trail = HAN.test(after) && LATIN.test(value.charAt(value.length - 1)) ? " " : "";
  return lead + value + trail;
}

/// 同 `fillTemplate`，名字与汉字相接处按应用的中西文空格规则补空格（浏览器里填应用原句、区块句子都用它）
export function fillSpaced(template: string, params: Record<string, string | number>): string {
  return template.replace(/\[\[(\w+)\]\]/g, (whole, k: string, at: number) =>
    spacedAt(template, at, whole, String(params[k] ?? "")),
  );
}

/// 连接几个名字（照应用 `joinList`）：中文 enum 用顿号「A、B」，and 是「A 和 B」「A、B 和 C」（「和」两边的空格按中西文
/// 规则逐边定）；其他语言一律走 `Intl.ListFormat`。`seps` 是应用目录里的连接符（common.list.enum / common.list.and）
export function joinList(
  items: readonly string[],
  lang: string,
  seps: { enum: string; and: string },
  style: "enum" | "and" = "and",
): string {
  if (!lang.startsWith("zh"))
    return new Intl.ListFormat(lang, { type: "conjunction" }).format(items);
  if (style === "enum" || items.length < 2) return items.join(seps.enum);
  const last = items[items.length - 1];
  const head = items.slice(0, -1).join(seps.enum);
  const lead = LATIN.test(head.charAt(head.length - 1)) ? " " : "";
  const trail = LATIN.test(last.charAt(0)) ? " " : "";
  return head + lead + seps.and.trim() + trail + last;
}
