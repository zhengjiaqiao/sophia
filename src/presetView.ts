import { t } from "./i18n.ts";
import type { ProviderPreset } from "./types.ts";

/// 服务商预设的纯逻辑（spec S1，sophia-dev#95）：筛选、分组、显示用的主机名。界面组件只画，不自己算

/// 地址去掉协议头与末尾斜杠，列表里跟在名字后（`api.deepseek.com`、`open.bigmodel.cn/api/v1`）
export function presetHost(preset: ProviderPreset): string {
  const base = preset.openai?.apiBase ?? preset.anthropic?.apiBase ?? "";
  return base.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/$/, "");
}

/// 能不能在 Sophia 里用：有 OpenAI 兼容地址的才能；只有 Anthropic 地址的标「暂不支持」
export function presetSupported(preset: ProviderPreset): boolean {
  return preset.openai !== null;
}

/// 一家对这次搜索有多相关（小的靠前），不相关为 null：名字开头 > 名字里某个词开头 > 名字里 > id > 域名 > 备注。
/// 只看域名、不看地址的路径——路径里的 `openai`、`v1` 几乎每家都有，搜 `open` 会把一串不相干的排到 OpenAI 前面
/// （2026-10-08 真机）
function presetRank(p: ProviderPreset, q: string): number | null {
  const name = p.name.toLowerCase();
  if (name.startsWith(q)) return 0;
  if (name.split(/[\s\-_./()]+/).some((word) => word.startsWith(q))) return 1;
  if (name.includes(q)) return 2;
  if (p.id.toLowerCase().includes(q)) return 3;
  if (presetHost(p).split("/")[0].toLowerCase().includes(q)) return 4;
  if ((p.note ?? "").toLowerCase().includes(q)) return 5;
  return null;
}

/// 按名字、id、域名、备注搜索（不分大小写，去首尾空白），按相关程度排、同档保持名单原来的先后；空串＝全部
export function filterPresets(list: ProviderPreset[], query: string): ProviderPreset[] {
  const q = query.trim().toLowerCase();
  if (q === "") return list;
  return list
    .map((p, at) => ({ p, at, rank: presetRank(p, q) }))
    .filter((x): x is { p: ProviderPreset; at: number; rank: number } => x.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map((x) => x.p);
}

/// 搜索框按回车选中的那一家：筛出来能用的恰好一家才选它；好几家时不选——名单里没有高亮，回车选走排第一的
/// 那家不是用户以为的那家（2026-10-08 真机：搜 `open` 回车选到 OpenCode Go）
export function enterPick(list: ProviderPreset[]): ProviderPreset | null {
  const usable = list.filter(presetSupported);
  return usable.length === 1 ? usable[0] : null;
}

/// 选好之后 `提供商` 那一行写的名字：预设写预设名；自定义写 `自定义地址`——不带名单里那个入口的省略号
/// （选好了还带「…」像没加载完，走查 2026-10-08）
export function pickedName(preset: Pick<ProviderPreset, "name"> | "custom"): string {
  return preset === "custom" ? t("models.preset.customPicked") : preset.name;
}

/// `去 DeepSeek 取密钥` 的链接：预设里有取密钥页就用它，没有用官网；都没有就不出
export function keysLink(preset: ProviderPreset): string | null {
  return preset.keysUrl ?? (preset.website || null);
}
