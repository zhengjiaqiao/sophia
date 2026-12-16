/// 模型区演示的纯逻辑（#456，#189 对齐应用）：选一家模型提供商 → 密钥（打码，演示替用户填）→ 每个 agent 在自己的
/// 「选模型」里勾模型 → 拨开关 → 照实的结果句。应用里提供商只管连接、不替任何 agent 选模型（spec 2026-10-08-models-rework R1），
/// 所以这里「已选」按 agent 各记一份；一个第三方模型都没选的那一行开关按不动。
/// 不碰 DOM、不读预设（预设与标志在 modelsData.ts，只在构建时用，浏览器里不打包整份预设）。
/// 行的写法照应用 `src/pickView.ts`：第二行按提供商计数（`官方 2 · DeepSeek 1`，官方算一组；一个第三方都没选写「还没选」），
/// 行尾键写 `已选 N 个模型` / `选模型`；开着才出「重启生效」（Codex、Claude 桌面应用要重启才读新配置，WorkBuddy 自己重读）。

export interface ModelAgent {
  id: string;
  /** 开了之后要重启 agent 才生效 */
  restart: boolean;
}

/// 「已选」里的一个第三方模型
export interface PickRef {
  prov: string;
  model: string;
}

export interface ModelsState {
  /** 加上的模型提供商（预设 id） */
  prov: string | null;
  /** 每个 agent 选的第三方模型（按选的先后） */
  picks: Record<string, PickRef[]>;
  on: Record<string, boolean>;
  /** 开关动过没有：动过又全关了才说「已改回官方模型」 */
  ever: boolean;
}

/// 示例：每个 agent 已经选着几个官方模型（Claude 桌面应用的官方模型不进「已选」，写 0；WorkBuddy 自带 4 个）
export const DEMO_OFFICIAL: Record<string, number> = { codex: 2, claude: 0, workbuddy: 4 };

/// 打码的示例密钥（不是任何真实密钥的形状）
export const DEMO_KEY_MASK = "sk-••••••••••••••••3f9a";

export const initialModels = (ids: readonly string[]): ModelsState => ({
  prov: null,
  picks: Object.fromEntries(ids.map((id) => [id, []])),
  on: Object.fromEntries(ids.map((id) => [id, false])),
  ever: false,
});

/// 关 JS、减少动态时直接给的终态：第一家、密钥已填、每个 agent 都选了这家的一个模型、全开
export const finalModels = (
  ids: readonly string[],
  prov = "deepseek",
  model = "deepseek-v4-pro",
): ModelsState => ({
  prov,
  picks: Object.fromEntries(ids.map((id) => [id, [{ prov, model }]])),
  on: Object.fromEntries(ids.map((id) => [id, true])),
  ever: true,
});

export function pickProvider(
  s: ModelsState,
  prov: string,
): { state: ModelsState; changed: boolean; first: boolean } {
  if (s.prov === prov) return { state: s, changed: false, first: false };
  return { state: { ...s, prov }, changed: true, first: s.prov === null };
}

export const isPicked = (s: ModelsState, id: string, ref: PickRef) =>
  (s.picks[id] ?? []).some((p) => p.prov === ref.prov && p.model === ref.model);

/// 在一个 agent 的选模型浮层里勾 / 取消一个模型（勾了排在最后）。
/// 开着时取消了最后一个第三方模型＝关掉这一家（应用：不确认，只剩官方模型也算没有第三方模型）
export function togglePick(
  s: ModelsState,
  id: string,
  ref: PickRef,
): { state: ModelsState; added: boolean } {
  const mine = s.picks[id] ?? [];
  if (isPicked(s, id, ref)) {
    const left = mine.filter((p) => !(p.prov === ref.prov && p.model === ref.model));
    const on = left.length ? s.on : { ...s.on, [id]: false };
    return { state: { ...s, picks: { ...s.picks, [id]: left }, on }, added: false };
  }
  return { state: { ...s, picks: { ...s.picks, [id]: [...mine, ref] } }, added: true };
}

/// 拨开关。这个 agent 一个第三方模型都没选时按不动（应用：「先选一个第三方模型」）
export function toggleSwitch(s: ModelsState, id: string): { state: ModelsState; blocked: boolean } {
  if (!(s.picks[id] ?? []).length) return { state: s, blocked: true };
  return { state: { ...s, on: { ...s.on, [id]: !s.on[id] }, ever: true }, blocked: false };
}

export type Count = { official: true; n: number } | { provider: string; n: number };

export interface RowView {
  /** 第二行的计数；null＝还没选第三方模型 */
  counts: Count[] | null;
  /** 行尾键的已选个数；null＝「选模型」 */
  picked: number | null;
  checked: boolean;
  restartKey: boolean;
}

/// 行的样子。关着照样写计数、同一种灰（应用 #472：选的还记着，开关已经说了开没开）
export function rowView(s: ModelsState, a: ModelAgent): RowView {
  const official = DEMO_OFFICIAL[a.id] ?? 0;
  const checked = !!s.on[a.id];
  const mine = s.picks[a.id] ?? [];
  if (!mine.length) return { counts: null, picked: null, checked, restartKey: false };
  const counts: Count[] = [];
  if (official) counts.push({ official: true, n: official });
  for (const p of mine) {
    const c = counts.find((x) => "provider" in x && x.provider === p.prov);
    if (c) c.n += 1;
    else counts.push({ provider: p.prov, n: 1 });
  }
  return { counts, picked: official + mine.length, checked, restartKey: a.restart && checked };
}

export type ModelsResult =
  | { kind: "none" }
  | { kind: "off" }
  /** live：马上生效的；later：重启后生效的（各按名单顺序） */
  | { kind: "done"; live: string[]; later: string[] };

export function resultOf(s: ModelsState, agents: readonly ModelAgent[]): ModelsResult {
  const on = agents.filter((a) => s.on[a.id]);
  if (!on.length) return s.ever ? { kind: "off" } : { kind: "none" };
  return {
    kind: "done",
    live: on.filter((a) => !a.restart).map((a) => a.id),
    later: on.filter((a) => a.restart).map((a) => a.id),
  };
}
