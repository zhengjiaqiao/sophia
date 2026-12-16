/// 模型区演示的示例提供商（只在构建时用）：名字取自应用预设 provider-presets.json，标志取自应用的 brandMarks.ts
/// （哪一家用哪一枚由 providerBrand.ts 定），模型取自这家预设的推荐模型。测试逐项核对，预设改了会提醒
import presets from "../../../crates/core/data/provider-presets.json" with { type: "json" };
import { PRESET_BRANDS } from "../../../src/providerBrand.ts";
import { agentName, joinNames } from "../lib/appCopy.ts";
import type { Lang } from "../lib/langs.ts";
import { SITE } from "../site.config.ts";

/// 模型区的三行（SITE.agents）：名字取 agentName，Claude 写应用的叫法「Claude 桌面应用」（模型页里就是这么写的）
export const modelAgents = (lang: Lang) =>
  SITE.agents.map((a) => ({
    id: a.id,
    restart: a.restart,
    name: agentName(lang, a.id),
  }));

/// 模型区一句话里的「支持 …」：三家并举（「Codex、Claude 桌面应用和 WorkBuddy」）
export const modelAgentList = (lang: Lang) =>
  joinNames(
    lang,
    modelAgents(lang).map((a) => a.name),
  );

/// 演示里的四家与选模型浮层里提示去勾的那个模型（浮层列出这家预设的推荐模型）
const PICKS = [
  { id: "deepseek", model: "deepseek-v4-pro" },
  { id: "kimi", model: "kimi-k3" },
  { id: "zhipu-glm", model: "glm-5.3" },
  { id: "minimax", model: "MiniMax-M3" },
] as const;

export interface DemoProvider {
  id: string;
  name: string;
  /** brandMarks.ts 的键 */
  brand: string;
  /** 提示去勾的那个 */
  model: string;
  /** 选模型浮层里这家列出的模型：预设的推荐模型 */
  models: string[];
}

export const DEMO_PROVIDERS: DemoProvider[] = PICKS.map(({ id, model }) => {
  const preset = presets.providers.find((p) => p.id === id);
  const brand = PRESET_BRANDS[id];
  if (!preset || !brand) throw new Error(`provider preset ${id} missing or has no brand mark`);
  return { id, name: preset.name, brand, model, models: [...(preset.recommendedModels ?? [])] };
});

/// 选模型浮层顶上已选区里的官方模型（演示的示例）：Codex 选着的两个官方模型；
/// WorkBuddy 自带的四个固定在最前（取自应用 `model_providers/picks.rs` 的 `official_preview`，测试核对）；
/// Claude 桌面应用的官方模型接第三方时用不了、不进已选，列表里也不勾（左栏只写个数）
export const DEMO_OFFICIAL_MODELS: Record<
  string,
  { names: string[]; fixed: boolean; listed: number }
> = {
  codex: { names: ["gpt-6-luna", "gpt-5.6-terra"], fixed: false, listed: 2 },
  claude: { names: [], fixed: false, listed: 3 },
  workbuddy: { names: ["Hunyuan", "GLM", "Kimi", "DeepSeek"], fixed: true, listed: 4 },
};
