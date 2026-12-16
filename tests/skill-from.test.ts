/// Skills「我的」的 `来源` 筛选（#692）：单子的顺序与个数、搜索框门槛、换范围后回到 `全部`、没有认得的来源不画、
/// 抽屉 `来自 … ↗` 的外链、来源名前的作者头像（#708）
import assert from "node:assert/strict";
import test from "node:test";
import { render } from "./ui-render.ts";

const view = await import("../src/skillFromView.ts");
const { FromPicker } = await import("../src/FilterRow.tsx");

const gh = (label: string) => ({ label, github: true });
const many = (label: string, n: number) => Array.from({ length: n }, () => gh(label));

test("单子：按个数降序、同数按名字（不分大小写），`未知` 永远在最后", () => {
  const options = view.fromOptions([
    ...many("mattpocock/skills", 3),
    null,
    gh("Leonxlnx/taste-skill"),
    gh("kepano/obsidian-skills"),
    ...many("anthropics/skills", 2),
    null,
    gh("vercel-labs/skills"),
  ]);
  assert.deepEqual(
    options?.map((o) => [o.key === view.UNKNOWN_FROM ? "未知" : o.label, o.count]),
    [
      ["mattpocock/skills", 3],
      ["anthropics/skills", 2],
      // 码位排序会把大写的 L 排到 k 前面；画板是 kepano 在前
      ["kepano/obsidian-skills", 1],
      ["Leonxlnx/taste-skill", 1],
      ["vercel-labs/skills", 1],
      ["未知", 2],
    ],
  );
});

test("个数：同一个仓库大小写写法不同算一个，写法取先见到的；没有认不出的就没有 `未知`", () => {
  const options = view.fromOptions([gh("Anthropics/skills"), gh("anthropics/skills")]);
  assert.deepEqual(options, [
    { key: "anthropics/skills", label: "Anthropics/skills", count: 2, owner: "Anthropics" },
  ]);
});

test("一个认得的来源都没有：下拉照样常驻（#704），单子里只有 `未知`，没有行时什么都没有", () => {
  assert.deepEqual(view.fromOptions([null, undefined, null]), [
    { key: view.UNKNOWN_FROM, label: "", count: 3, owner: null },
  ]);
  assert.deepEqual(view.fromOptions([]), []);
});

test("换了生效范围、存放位置后，选的来源不在了回到 `全部`", () => {
  const options = view.fromOptions([gh("a/b"), null]);
  assert.equal(view.resolveFrom("a/b", options), "a/b");
  assert.equal(view.resolveFrom(view.UNKNOWN_FROM, options), view.UNKNOWN_FROM);
  assert.equal(view.resolveFrom("c/d", options), null);
  assert.equal(view.resolveFrom("a/b", []), null);
  assert.equal(view.resolveFrom(null, options), null);
});

test("一行留不留按来源值认：认不出的归 `未知`", () => {
  assert.equal(view.fromKey(gh("Anthropics/skills")), "anthropics/skills");
  assert.equal(view.fromKey(null), view.UNKNOWN_FROM);
  assert.equal(view.fromKey(undefined), view.UNKNOWN_FROM);
});

test("来源（含 `未知`）超过 8 个才有搜索框", () => {
  const n = (count: number) =>
    view.fromOptions(Array.from({ length: count }, (_, i) => gh(`o/r${i}`)));
  assert.equal(view.fromSearchable(n(8)), false);
  assert.equal(view.fromSearchable(n(9)), true);
  // 8 个仓库 + `未知` 是 9 个
  assert.equal(
    view.fromSearchable(view.fromOptions([...n(8).map((o) => gh(o.label)), null])),
    true,
  );
});

test("单子里的搜索：只匹配看得见的字（owner/repo 任意部分），不分大小写", () => {
  assert.equal(view.matchFrom("mattpocock/skills", "POCOCK"), true);
  assert.equal(view.matchFrom("mattpocock/skills", "kills"), true);
  assert.equal(view.matchFrom("mattpocock/skills", "anthropic"), false);
  assert.equal(view.matchFrom("anything", "  "), true);
});

test("抽屉 `来自 … ›`：GitHub 上的推入那个仓库的合集页，别处的只写字", () => {
  assert.equal(view.fromRepo(gh("anthropics/skills")), "anthropics/skills");
  assert.equal(view.fromRepo({ label: "gitlab.com/g/r", github: false }), null);
  assert.equal(view.fromRepo({ label: "a/b/c", github: true }), null);
});

test("触发处：没选写 `来源：全部`，选了写来源名，选 `未知` 写 `未知`", () => {
  const options = view.fromOptions([gh("mattpocock/skills"), null]);
  const at = (value: string | null) => render(FromPicker, { options, value, onChange: () => {} });
  assert.match(at(null), /来源：.*全部/);
  assert.match(at("mattpocock/skills"), /来源：.*mattpocock\/skills/);
  assert.match(at(view.UNKNOWN_FROM), /来源：.*未知/);
});

test("头像（#708）：GitHub 上的取 owner（个人、组织一样），别处的与 `未知` 没有", () => {
  assert.equal(view.fromOwner(gh("mattpocock/skills")), "mattpocock");
  assert.equal(view.fromOwner(gh("microsoft/agent-skills")), "microsoft");
  assert.equal(view.fromOwner({ label: "gitlab.com/acme/tools", github: false }), null);
  assert.equal(view.fromOwner({ label: "/skills", github: true }), null);
  const options = view.fromOptions([
    gh("anthropics/skills"),
    { label: "gitlab.com/acme/tools", github: false },
    null,
  ]);
  assert.deepEqual(
    options.map((o) => o.owner),
    ["anthropics", null, null],
  );
});

test("触发处只写字（#708）：选了 GitHub 来源也不放头像，值的 8ch 与项目片预留照 #704", () => {
  const options = view.fromOptions([gh("mattpocock/skills")]);
  const html = render(FromPicker, { options, value: "mattpocock/skills", onChange: () => {} });
  assert.doesNotMatch(html, /<img/);
});
