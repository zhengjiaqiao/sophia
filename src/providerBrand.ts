import { brandMarkId } from "./ui/brandMarks.ts";

/// 模型提供商用哪一枚单色标志（spec 2026-10-08-models-rework R3，#347）：**只在这里定**。
/// 预设按品牌归约（火山的几个套餐、腾讯的几种套餐、千问的国内外各版共用一枚）；手填地址的按主机名认
/// （`api.moonshot.cn` → Kimi）；都认不出交给 `AgentIcon` 画首字母方块。标志的图形在 `ui/brandMarks.ts`

/// 预设 id → 品牌（`BRAND_MARKS` 的键；`openai` 是 Codex 的绳结）。`null`＝认得这家、但两个图标库都没有它的标志，
/// 画首字母——不再按主机名猜（FluxA 的地址是百度千帆的域名，画成百度就错了）。预设名单的每个 id 都要在这里
/// （`tests/provider-brand.test.ts` 核对）
export const PRESET_BRANDS: Readonly<Record<string, string | null>> = {
  kimi: "kimi",
  "kimi-for-coding": "kimi",
  "kimi-global": "kimi",
  "kimi-for-coding-global": "kimi",
  shengsuanyun: null,
  qiniu: "qiniu",
  "fluxa-token-plan": null,
  "volcengine-agent-plan": "volcengine",
  "volcengine-coding-plan": "volcengine",
  "volcengine-doubao": "volcengine",
  siliconflow: "siliconcloud",
  "siliconflow-en": "siliconcloud",
  compshare: null,
  "compshare-coding-plan": null,
  deepseek: "deepseek",
  "zhipu-glm": "zhipu",
  "zhipu-glm-en": "zai",
  "baidu-qianfan": "baiducloud",
  "baidu-qianfan-token-plan": "baiducloud",
  "qwen-ai": "qwen",
  "qwen-ai-token-plan": "qwen",
  "qwen-ai-coding-plan": "qwen",
  qwencloud: "qwen",
  "qwencloud-for-coding": "qwen",
  "qwencloud-token-plan": "qwen",
  "qwen-token-plan": "qwen",
  "tencent-hunyuan": "tencentcloud",
  "tencent-coding-plan": "tencentcloud",
  "tencent-token-plan": "tencentcloud",
  "tencent-token-plan-enterprise-pro": "tencentcloud",
  "tencent-token-plan-enterprise-lite": "tencentcloud",
  "tencent-token-plan-intl": "tencentcloud",
  "tencent-token-plan-enterprise-pro-intl": "tencentcloud",
  "tencent-token-plan-enterprise-lite-intl": "tencentcloud",
  "stepfun-api": "stepfun",
  stepfun: "stepfun",
  "stepfun-api-en": "stepfun",
  "stepfun-en": "stepfun",
  modelscope: "modelscope",
  longcat: "longcat",
  minimax: "minimax",
  "minimax-cn": "minimax",
  "minimax-en": "minimax",
  "astron-coding-plan": "iflytekcloud",
  bailing: null,
  "xiaomi-mimo": "xiaomi",
  "xiaomi-mimo-token-plan-china": "xiaomi",
  packycode: null,
  ppio: "ppio",
  byteplus: null,
  cubence: null,
  atlascloud: "atlascloud",
  "novita-ai": "novita",
  "xai-grok": "xai",
  nvidia: "nvidia",
  "opencode-go": "opencode",
  "opencode-zen": "opencode",
  aihubmix: "aihubmix",
  cherryin: null,
  openrouter: "openrouter",
  "command-code": "commandcode",
  "gemini-native": "gemini",
  "302ai": "ai302",
  bedrock: "bedrock",
  anthropic: "anthropic",
  clinepass: "cline",
  fireworks: "fireworks",
  groq: "groq",
  huaweicloud: "huaweicloud",
  kilo: "kilocode",
  mistral: "mistral",
  "ollama-cloud": "ollama",
  openai: "openai",
  together: "together",
};

/// 手填地址按主机名认：主机名等于它或是它的子域（`api.moonshot.cn` 认 `moonshot.cn`）。只列各家自己的域名，
/// 不列公共云的大域（`aliyuncs.com`、`amazonaws.com` 下面什么都有），那几家写到具体的服务
const HOST_BRANDS: ReadonlyArray<readonly [string | RegExp, string]> = [
  ["moonshot.cn", "kimi"],
  ["moonshot.ai", "kimi"],
  ["kimi.com", "kimi"],
  ["kimi.ai", "kimi"],
  ["qnaigc.com", "qiniu"],
  ["volces.com", "volcengine"],
  ["volcengine.com", "volcengine"],
  ["siliconflow.cn", "siliconcloud"],
  ["siliconflow.com", "siliconcloud"],
  ["deepseek.com", "deepseek"],
  ["bigmodel.cn", "zhipu"],
  ["z.ai", "zai"],
  ["baidubce.com", "baiducloud"],
  ["dashscope.aliyuncs.com", "qwen"],
  ["dashscope-intl.aliyuncs.com", "qwen"],
  ["maas.aliyuncs.com", "qwen"],
  ["qianwenaiapi.com", "qwen"],
  ["cloud.tencent.com", "tencentcloud"],
  ["tencentmaas.com", "tencentcloud"],
  ["tencentcloudmaas.com", "tencentcloud"],
  ["stepfun.com", "stepfun"],
  ["stepfun.ai", "stepfun"],
  ["modelscope.cn", "modelscope"],
  ["longcat.chat", "longcat"],
  ["minimax.cn", "minimax"],
  ["minimaxi.com", "minimax"],
  ["minimax.io", "minimax"],
  ["xf-yun.com", "iflytekcloud"],
  ["xfyun.cn", "iflytekcloud"],
  ["xiaomimimo.com", "xiaomi"],
  ["ppio.com", "ppio"],
  ["ppinfra.com", "ppio"],
  ["atlascloud.ai", "atlascloud"],
  ["novita.ai", "novita"],
  ["x.ai", "xai"],
  ["nvidia.com", "nvidia"],
  ["opencode.ai", "opencode"],
  ["aihubmix.com", "aihubmix"],
  ["openrouter.ai", "openrouter"],
  ["commandcode.ai", "commandcode"],
  ["generativelanguage.googleapis.com", "gemini"],
  ["302.ai", "ai302"],
  [/^bedrock(-runtime)?(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/, "bedrock"],
  ["anthropic.com", "anthropic"],
  ["cline.bot", "cline"],
  ["fireworks.ai", "fireworks"],
  ["groq.com", "groq"],
  ["modelarts-maas.com", "huaweicloud"],
  ["myhuaweicloud.com", "huaweicloud"],
  ["kilo.ai", "kilocode"],
  ["mistral.ai", "mistral"],
  ["ollama.com", "ollama"],
  ["openai.com", "openai"],
  ["together.xyz", "together"],
  ["together.ai", "together"],
];

/// 地址的主机名（小写、去掉末尾的点）；没写协议头的按 https 补；不是地址为 null
export function hostOf(baseUrl: string): string | null {
  const raw = baseUrl.trim();
  if (raw === "") return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const host = new URL(withScheme).hostname.toLowerCase().replace(/\.$/, "");
    return host === "" ? null : host;
  } catch {
    return null;
  }
}

/// 这一家的品牌：预设认得的听预设（含「认得、没有标志」），否则按地址的主机名认；认不出为 null
export function providerBrand(preset: string | null | undefined, baseUrl: string): string | null {
  if (preset && Object.prototype.hasOwnProperty.call(PRESET_BRANDS, preset))
    return PRESET_BRANDS[preset];
  const host = hostOf(baseUrl);
  if (host === null) return null;
  for (const [rule, brand] of HOST_BRANDS) {
    const hit =
      typeof rule === "string" ? host === rule || host.endsWith(`.${rule}`) : rule.test(host);
    if (hit) return brand;
  }
  return null;
}

/// 交给 `AgentIcon` 的 id：认得出品牌是 `provider:<品牌>`，认不出是空串（`AgentIcon` 画首字母方块）
export function providerIconId(preset: string | null | undefined, baseUrl: string): string {
  const brand = providerBrand(preset, baseUrl);
  return brand === null ? "" : brandMarkId(brand);
}
