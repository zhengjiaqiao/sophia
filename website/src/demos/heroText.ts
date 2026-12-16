/// 字幕的强调记号：目录里用 `*…*` 标橙色关键词（DESIGN「官网的橙」：标题与字幕里的关键词），页面上换成 <em>。
/// 无依赖，Astro 与浏览器脚本共用。

export interface Part {
  text: string;
  em: boolean;
}

/// `也能用上*第三方模型*。` → 普通 / 强调 / 普通。记号没配对就抛错（目录写错了，构建时就报）
export function emphasis(s: string): Part[] {
  const pieces = s.split("*");
  if (pieces.length % 2 === 0) throw new Error(`unpaired * in: ${s}`);
  return pieces.map((text, i) => ({ text, em: i % 2 === 1 })).filter((p) => p.text !== "");
}

/// 去掉记号的纯文字（读屏标签、构建检查比对静态 HTML 用）
export const plainText = (s: string): string => s.replace(/\*/g, "");

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/// 强调段包 <em>，其余转义
export function emphasisHtml(s: string): string {
  return emphasis(s)
    .map((p) => (p.em ? `<em>${escape(p.text)}</em>` : escape(p.text)))
    .join("");
}
