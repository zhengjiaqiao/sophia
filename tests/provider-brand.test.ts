import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PRESET_BRANDS, hostOf, providerBrand, providerIconId } from "../src/providerBrand.ts";
import { BRAND_MARKS, brandMarkId } from "../src/ui/brandMarks.ts";

/// 模型提供商的单色标志（#347）：预设 id → 品牌、手填地址按主机名认、认不出降级首字母

const presets: Array<{ id: string; openai?: { apiBase: string } | null }> = JSON.parse(
  readFileSync("crates/core/data/provider-presets.json", "utf8"),
).providers;

test("预设名单的每一家都写进了映射，名单之外没有多余的 id", () => {
  const ids = presets.map((p) => p.id).sort();
  assert.deepEqual(Object.keys(PRESET_BRANDS).sort(), ids);
});

test("映射里的每个品牌都画得出（OpenAI 借 Codex 的绳结）", () => {
  for (const [preset, brand] of Object.entries(PRESET_BRANDS)) {
    if (brand === null || brand === "openai") continue;
    assert.ok(brand in BRAND_MARKS, `${preset} → ${brand} 没有标志`);
  }
});

test("同一品牌的几个套餐共用一枚：火山、腾讯、千问、Kimi", () => {
  for (const id of ["volcengine-agent-plan", "volcengine-coding-plan", "volcengine-doubao"])
    assert.equal(providerBrand(id, ""), "volcengine", id);
  for (const id of [
    "tencent-coding-plan",
    "tencent-token-plan-enterprise-pro",
    "tencent-token-plan-intl",
  ])
    assert.equal(providerBrand(id, ""), "tencentcloud", id);
  for (const id of ["qwen-ai", "qwencloud-for-coding", "qwen-token-plan"])
    assert.equal(providerBrand(id, ""), "qwen", id);
  for (const id of ["kimi", "kimi-for-coding", "kimi-global"])
    assert.equal(providerBrand(id, ""), "kimi");
  assert.equal(providerBrand("openai", ""), "openai");
});

test("预设认得但没有标志的，画首字母，不按地址去猜别家", () => {
  // FluxA 的地址在百度千帆的域名下，画成百度就错了
  assert.equal(providerBrand("fluxa-token-plan", "https://api.baiduqianfan.ai/v1"), null);
  assert.equal(providerIconId("fluxa-token-plan", "https://api.baiduqianfan.ai/v1"), "");
  assert.equal(providerBrand("byteplus", "https://ark.ap-southeast.bytepluses.com/api/v3"), null);
});

test("手填地址按主机名认：本域与子域都算", () => {
  assert.equal(providerBrand(null, "https://api.moonshot.cn/v1"), "kimi");
  assert.equal(providerBrand(null, "https://api.deepseek.com"), "deepseek");
  assert.equal(providerBrand(null, "https://open.bigmodel.cn/api/paas/v4"), "zhipu");
  assert.equal(providerBrand(null, "https://api.z.ai/api/paas/v4"), "zai");
  assert.equal(providerBrand(null, "https://ark.cn-beijing.volces.com/api/v3"), "volcengine");
  assert.equal(providerBrand(null, "https://dashscope.aliyuncs.com/compatible-mode/v1"), "qwen");
  assert.equal(providerBrand(null, "https://api.lkeap.cloud.tencent.com/v1"), "tencentcloud");
  assert.equal(providerBrand(null, "https://bedrock-runtime.us-west-2.amazonaws.com"), "bedrock");
  assert.equal(providerBrand(null, "https://api.openai.com/v1"), "openai");
  // 不认识的预设 id（以后版本加的、旧数据）也走主机名
  assert.equal(providerBrand("some-future-preset", "https://api.minimaxi.com/v1"), "minimax");
});

test("每家预设自己的地址按主机名也认回同一个品牌（有标志的那些）", () => {
  for (const p of presets) {
    const brand = PRESET_BRANDS[p.id];
    if (brand === null || !p.openai) continue;
    assert.equal(providerBrand(null, p.openai.apiBase), brand, `${p.id} ${p.openai.apiBase}`);
  }
});

test("只按整段域名认：后缀碰巧相同、公共云大域、相似拼写都不算", () => {
  assert.equal(providerBrand(null, "https://notmoonshot.cn/v1"), null);
  assert.equal(providerBrand(null, "https://moonshot.cn.evil.example/v1"), null);
  assert.equal(providerBrand(null, "https://my-bucket.oss-cn-beijing.aliyuncs.com"), null);
  assert.equal(providerBrand(null, "https://s3.us-east-1.amazonaws.com"), null);
  assert.equal(providerBrand(null, "https://kimi.example/v1"), null);
});

test("认不出、不是地址、空的：交给 AgentIcon 画首字母（空 id）", () => {
  assert.equal(providerIconId(null, "http://127.0.0.1:11434/v1"), "");
  assert.equal(providerIconId(null, ""), "");
  assert.equal(providerIconId(undefined, "不是地址 ::"), "");
  assert.equal(providerIconId("kimi", ""), brandMarkId("kimi"));
});

test("主机名：不分大小写、去掉末尾的点、没写协议头按 https 补", () => {
  assert.equal(hostOf("HTTPS://API.Moonshot.CN./v1"), "api.moonshot.cn");
  assert.equal(hostOf("api.deepseek.com/v1"), "api.deepseek.com");
  assert.equal(providerBrand(null, "api.deepseek.com/v1"), "deepseek");
  assert.equal(hostOf("   "), null);
});

test("提供商标志的 id 与 agent id、用量页传的预设 id 分开：带前缀", () => {
  assert.equal(providerIconId("kimi", ""), "provider:kimi");
  assert.notEqual(providerIconId("openai", ""), "codex");
});
