import assert from "node:assert/strict";
import test from "node:test";
import {
  originNameParts,
  originNames,
  originText,
  segmentParts,
  shortSegments,
} from "../src/originName.ts";
import { setHome } from "../src/pathText.ts";

const base = "/Users/jia/Library/Application Support/ego lite";

test("存放位置显示名：不重名只写来源名，区分片段为空", () => {
  const names = originNames(
    ["a", "b", "a"],
    [
      { id: "a", label: "通用仓库", path: "/Users/jia/.agents/skills" },
      { id: "b", label: "WeiboAP", path: "/Users/jia/WeiboAP/skills" },
    ],
  );
  assert.deepEqual(names.get("a"), { name: "通用仓库", seg: "" });
  assert.equal(originText(names.get("b")!), "WeiboAP");
});

test("存放位置显示名：同名来源拆成来源名 + 区分片段两段，整段写成「名 · 片段」", () => {
  const names = originNames(
    ["x", "y"],
    [
      { id: "x", label: "ego lite", path: `${base}/0.5.0.32/skills` },
      { id: "y", label: "ego lite", path: `${base}/0.5.1.11/skills` },
    ],
  );
  assert.deepEqual(names.get("x"), { name: "ego lite", seg: "0.5.0.32" });
  assert.deepEqual(names.get("y"), { name: "ego lite", seg: "0.5.1.11" });
  assert.equal(originText(names.get("x")!), "ego lite · 0.5.0.32");
});

test("区分片段：先去掉共有开头（退到分隔符之后），再截到能区分的最短一段、至少 4 个字符", () => {
  const names = originNames(
    ["a", "b"],
    [
      { id: "a", label: "WeiboAP", path: "/w/WeiboAP/agent_1776847465710_d5z6cowep/skills" },
      { id: "b", label: "WeiboAP", path: "/w/WeiboAP/agent_1787890675056_m9ac9h594/skills" },
    ],
  );
  assert.deepEqual(names.get("a"), { name: "WeiboAP", seg: "1776…" });
  assert.equal(originText(names.get("b")!), "WeiboAP · 1787…");
  // 前面几位都一样：截到分得开为止
  assert.deepEqual(shortSegments(["agent_1776847465710_x", "agent_1776999999999_y"]), [
    "17768…",
    "17769…",
  ]);
  // 去掉共有开头后够短的整段写；版本号的 `.` 不算分隔，整段读
  assert.deepEqual(shortSegments(["team_alpha", "team_beta"]), ["alpha", "beta"]);
  assert.deepEqual(shortSegments(["0.5.0.32", "0.5.1.11"]), ["0.5.0.32", "0.5.1.11"]);
  // 共有开头就是某一段的全部：不去掉，免得那段变成空的
  assert.deepEqual(shortSegments(["agent_", "agent_2"]), ["agent_", "agent_2"]);
  // 空串（片段就是名字本身）原样返回、不参与比较
  assert.deepEqual(shortSegments(["", "agent_1776847465710_d5z6cowep"]), ["", "agent_1776…"]);
});

test("存放位置显示名：区分片段就是名字本身时不重复写；只剩一段时截到 10 个字符", () => {
  const names = originNames(
    ["p", "q"],
    [
      { id: "p", label: "WeiboAP", path: "/w/WeiboAP/skills" },
      { id: "q", label: "WeiboAP", path: "/w/WeiboAP/agent_0123456789abcdef/skills" },
    ],
  );
  assert.deepEqual(names.get("p"), { name: "WeiboAP", seg: "" });
  assert.deepEqual(names.get("q"), { name: "WeiboAP", seg: "agent_0123…" });
});

test("存放位置显示名：查不到的来源 id 原样当名字", () => {
  assert.deepEqual(originNames(["ghost"], []).get("ghost"), { name: "ghost", seg: "" });
});

test("segmentParts：一次给出写出来的开头 keep 与截掉的余下 tail；截短写法就是 keep + `…`，写全就是 keep + tail", () => {
  const segs = ["agent_1776847465710_d5z6cowep", "agent_1787890675056_m9ac9h594"];
  assert.deepEqual(segmentParts(segs), [
    { keep: "1776", tail: "847465710_d5z6cowep" },
    { keep: "1787", tail: "890675056_m9ac9h594" },
  ]);
  assert.deepEqual(shortSegments(segs), ["1776…", "1787…"]);
  // 够短整段写的、空串：没有余下
  assert.deepEqual(segmentParts(["0.5.0.32", "0.5.1.11"]), [
    { keep: "0.5.0.32", tail: "" },
    { keep: "0.5.1.11", tail: "" },
  ]);
  assert.deepEqual(segmentParts(["", "agent_1776847465710_d5z6cowep"]), [
    { keep: "", tail: "" },
    { keep: "agent_1776", tail: "847465710_d5z6cowep" },
  ]);
});

test("originNameParts：来源名 + 区分片段两段；originNames 的片段由它拼出（截掉了东西才加 `…`）", () => {
  const sources = [
    { id: "a", label: "WeiboAP", path: "/w/WeiboAP/agent_1776847465710_d5z6cowep/skills" },
    { id: "b", label: "WeiboAP", path: "/w/WeiboAP/agent_1787890675056_m9ac9h594/skills" },
    { id: "c", label: "通用仓库", path: "/w/.agents/skills" },
  ];
  const parts = originNameParts(["a", "b", "c"], sources);
  assert.deepEqual(parts.get("a"), { name: "WeiboAP", keep: "1776", tail: "847465710_d5z6cowep" });
  assert.deepEqual(parts.get("c"), { name: "通用仓库", keep: "", tail: "" });
  const names = originNames(["a", "b", "c"], sources);
  assert.deepEqual(names.get("b"), { name: "WeiboAP", seg: "1787…" });
  assert.deepEqual(names.get("c"), { name: "通用仓库", seg: "" });
});

test("同名的通用仓库与 agent 文件夹：区分处正好是生效范围时片段写范围，整段写、不截短（#503）", () => {
  setHome("/Users/jia");
  try {
    const sources = [
      { id: "u", label: "通用仓库", path: "/Users/jia/.agents/skills" },
      { id: "p", label: "通用仓库", path: "/Users/jia/Project/CardBox/.agents/skills" },
      { id: "w", label: "通用仓库", path: "/Users/jia/Project/weibo_assistant/.agents/skills" },
      { id: "cu", label: "Claude Code", path: "/Users/jia/.claude/skills" },
      { id: "cp", label: "Claude Code", path: "/Users/jia/Project/CardBox/.claude/skills" },
    ];
    const names = originNames(
      sources.map((s) => s.id),
      sources,
    );
    // 用户级那一份写「用户级」，不写用户名；项目名再长也整段写，不截成编号
    assert.equal(originText(names.get("u")!), "通用仓库 · 用户级");
    assert.equal(originText(names.get("p")!), "通用仓库 · CardBox");
    assert.equal(originText(names.get("w")!), "通用仓库 · weibo_assistant");
    assert.equal(originText(names.get("cu")!), "Claude Code · 用户级");
    assert.equal(originText(names.get("cp")!), "Claude Code · CardBox");
    // 片段是生效范围那一级时另标 `scope`（Skills 表格的存放位置列在同一生效范围的行里省掉它）
    assert.deepEqual(originNameParts(["u", "w"], sources).get("w"), {
      name: "通用仓库",
      keep: "weibo_assistant",
      tail: "",
      scope: { project: "/Users/jia/Project/weibo_assistant" },
    });
    assert.deepEqual(originNameParts(["u", "w"], sources).get("u")?.scope, { user: true });
    // 只出现一个通用仓库：不带片段
    assert.deepEqual(originNames(["p"], sources).get("p"), { name: "通用仓库", seg: "" });
    // 两个项目同名：区分处不是生效范围那一级，照旧用路径里能区分的那一级
    const twins = [
      { id: "a", label: "通用仓库", path: "/Users/jia/a/CardBox/.agents/skills" },
      { id: "b", label: "通用仓库", path: "/Users/jia/b/CardBox/.agents/skills" },
    ];
    assert.equal(originText(originNames(["a", "b"], twins).get("a")!), "通用仓库 · a");
    assert.equal(originNameParts(["a", "b"], twins).get("a")?.scope, undefined);
  } finally {
    setHome(null);
  }
});

test("#576 按生效范围各起各的名：同一范围里同名的才带区分片段，别的范围只订一处的写名字", async () => {
  const { scopedOriginParts } = await import("../src/originName.ts");
  // 应用的 agent 文件夹恰好也是 `<文件夹>/.<名>/skills` 的形状：它是手动订的来源（manual），那一级是编号不是生效范围
  const w = (id: string) => ({
    id,
    label: "WeiboAP",
    path: `/Users/me/Library/Application Support/WeiboAP/Data/agents/${id}/.internal-plugins/skills`,
    kind: { type: "manual" as const },
  });
  const sources = [w("agent_1776847465710_d5z6cowep"), w("agent_1787890675056_m9ac9h594")];
  const partsOf = scopedOriginParts(
    [
      { key: "project:/p/CardBox", ids: sources.map((s) => s.id) },
      { key: "project:/p/weibo_assistant", ids: [sources[0].id] },
    ],
    sources,
  );
  // CardBox 订了两处：带片段，去掉共有开头 `agent_17` 退到 `agent_` 之后
  assert.equal(partsOf("project:/p/CardBox", sources[0].id)?.keep, "1776");
  assert.equal(partsOf("project:/p/CardBox", sources[1].id)?.keep, "1787");
  // weibo_assistant 只订了一处：只写名字
  const alone = partsOf("project:/p/weibo_assistant", sources[0].id);
  assert.equal(alone?.name, "WeiboAP");
  assert.equal(alone?.keep, "");
  // 查不到的范围：没有
  assert.equal(partsOf("global", sources[0].id), undefined);
});

test("#576 手动订的来源路径形状像生效范围时也按编号截短（`1776…`），不整段写成 `agent_1776847465710_d5z6cowep`", async () => {
  const { originNameParts } = await import("../src/originName.ts");
  const p = (id: string) =>
    `/Users/me/Library/Application Support/WeiboAP/Data/agents/${id}/.internal-plugins/skills`;
  const ids = ["agent_1776847465710_d5z6cowep", "agent_1787890675056_m9ac9h594"];
  const manual = originNameParts(
    ids,
    ids.map((id) => ({ id, label: "WeiboAP", path: p(id), kind: { type: "manual" as const } })),
  );
  assert.deepEqual(
    ids.map((id) => manual.get(id)),
    [
      { name: "WeiboAP", keep: "1776", tail: "847465710_d5z6cowep" },
      { name: "WeiboAP", keep: "1787", tail: "890675056_m9ac9h594" },
    ],
  );
  // 项目仓库照旧按生效范围区分（整段写项目名）
  const store = originNameParts(
    ["u", "c"],
    [
      { id: "u", label: "通用仓库", path: "/Users/me/.agents/skills", kind: { type: "universal" } },
      {
        id: "c",
        label: "通用仓库",
        path: "/Users/me/Project/CardBox/.agents/skills",
        kind: { type: "projectStore", project: "/Users/me/Project/CardBox" },
      },
    ],
  );
  assert.equal(store.get("c")?.keep, "CardBox");
  assert.ok(store.get("c")?.scope);
});
