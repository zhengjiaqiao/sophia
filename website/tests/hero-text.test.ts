/// 首屏短片字幕的强调记号：目录里用 `*…*` 标橙色关键词（DESIGN「官网的橙」：字幕里的关键词），页面上换成 <em>
import assert from "node:assert/strict";
import test from "node:test";
import { emphasis, emphasisHtml, plainText } from "../src/demos/heroText.ts";

test("一句里的 *…* 拆成普通段与强调段，顺序不变", () => {
  assert.deepEqual(emphasis("也能用上*第三方模型*。"), [
    { text: "也能用上", em: false },
    { text: "第三方模型", em: true },
    { text: "。", em: false },
  ]);
});

test("没有记号就是一整段普通文字；开头就是强调也行", () => {
  assert.deepEqual(emphasis("已经预设好。"), [{ text: "已经预设好。", em: false }]);
  assert.deepEqual(emphasis("*70 多家*模型提供商，"), [
    { text: "70 多家", em: true },
    { text: "模型提供商，", em: false },
  ]);
});

test("纯文字：去掉记号（构建检查比对静态 HTML、读屏标签用）", () => {
  assert.equal(plainText("又是一条*好汉*。"), "又是一条好汉。");
});

test("HTML：强调段包 <em>，其余原样转义", () => {
  assert.equal(emphasisHtml("a <b> *&c*"), "a &lt;b&gt; <em>&amp;c</em>");
});

test("记号没配对：抛错（目录写错了，构建时就报）", () => {
  assert.throws(() => emphasis("一条*好汉。"), /\*/);
});
