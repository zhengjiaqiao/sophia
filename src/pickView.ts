/// 模型页一层（#259；2026-10-08 改，spec `2026-10-08-models-rework` R5、R7、R8，画板 My1eocPRf1hwfMaMdGy6Ju 第 46 版；
/// DESIGN「### 模型」）：一个 agent 一行、行尾 `已选 N 个模型 ▾` 打开两栏的选模型浮层。这里是行与浮层的纯逻辑——
/// 按钮上的字、第二行按提供商的计数、浮层左栏的各项与计数、右栏的范围与搜索、置灰组的原因、空态、上限、
/// 勾选与排序的乐观更新、拖动与键盘挪位落在第几个。纯函数，tests/pick-view.test.ts 直接测
import { t, tn } from "./i18n.ts";
import { OFFICIAL_PROVIDER } from "./types.ts";
import type {
  AgentModels,
  GatewayAgent,
  GatewayState,
  ModelRef,
  PickBlocked,
  PickGroup,
  PickedModel,
} from "./types.ts";

/// 「已选」最多几个，官方模型也算（core `picks::PICK_CAP`）
export const PICK_CAP = 20;
/// 剩这么多名额起，标题后的计数写成 `已选 16 / 20`
export const CAP_SHOWN_WITHIN = 5;
/// 「加入」一次最多飞几枚；其余在最后一枚落地时一起淡入
export const FLY_MAX = 5;
/// 连着飞时依次晚多少毫秒起飞
export const FLY_STAGGER_MS = 60;
/// 左栏的 `全部`（提供商 id 由名称生成，只有小写字母、数字、`.` `_` `-`，撞不上）
export const ALL_SCOPE = "*";

/// 模型页列不列这一家：本机支持第三方模型、且这个 agent 装了（不看设置，spec #247「三」）。
/// 还不知道（状态没读回来）为 null
export function agentInstalled(
  gateway: GatewayState | null,
  supported: boolean | null,
  agent: GatewayAgent,
): boolean | null {
  if (supported === false) return false;
  if (supported === null || gateway === null) return null;
  return gateway.agents.some((view) => view.agent === agent && view.installed);
}

/// 两个引用是不是同一个模型
export const sameRef = (a: ModelRef, b: ModelRef): boolean =>
  a.provider === b.provider && a.model === b.model;

export const isOfficial = (ref: ModelRef): boolean => ref.provider === OFFICIAL_PROVIDER;

/// 一项在浮层里的键（模型片、勾选行、飞行）
export const refKey = (ref: ModelRef): string => `${ref.provider}|${ref.model}`;

/// 行尾按钮：一个第三方模型都没选（只有官方模型、WorkBuddy 自带的也算没选）写 `选模型`——这一行要的下一步就是去选，
/// 官方几个第二行 `官方 7` 已经说了（2026-10-08 真机）；选了第三方的写 `已选 N 个模型`（N 含官方模型与 WorkBuddy 自带的）
export function pickButtonLabel(models: AgentModels): string {
  const thirdParty = models.picked.some((item) => !isOfficial(item.ref));
  return thirdParty ? tn("models.pick.button", models.picked.length) : t("models.pick.choose");
}

/// 按提供商的计数 `官方 2 · Kimi 2 · DeepSeek 1`，按「已选」里第一次出现的先后，官方算一组；一个没选为 null
export function pickCounts(picked: ReadonlyArray<PickedModel>): string | null {
  if (picked.length === 0) return null;
  const counts = new Map<string, number>();
  for (const item of picked) {
    const name = isOfficial(item.ref) ? t("models.pick.official") : item.providerName;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, n]) => `${name} ${n}`).join(" · ");
}

/// 模型页一行的第二行（R5）：选了第三方模型才按提供商计数（`官方 7 · wecode 2`，官方也算）；一个第三方都没选——
/// 只有官方模型、WorkBuddy 自带的也算——写 `还没选第三方模型`，同行尾按钮的 `选模型`（2026-10-08 真机：别家写
/// `官方 7`、Claude 的官方模型不进「已选」只能写「还没选」，三行对不上）。开着关着同一句、同一种灰（选的还记着；开没开由开关说，#472）
export function listCounts(models: AgentModels): string {
  const thirdParty = models.picked.some((item) => !isOfficial(item.ref));
  return (thirdParty ? pickCounts(models.picked) : null) ?? t("models.row.none");
}

/// 「加入」飞行中，已选区标题后的数先不加：只扣已经在「已选」里、还没落地的那几枚（中途来了一份还没含它的
/// 旧状态时不多扣，走查 2026-10-07）
export function landedCount(
  picked: ReadonlyArray<PickedModel>,
  flying: ReadonlyArray<ModelRef>,
): number {
  return picked.filter((item) => !flying.some((ref) => sameRef(ref, item.ref))).length;
}

/// 已选区标题后的计数：`已选 5`，剩 5 个名额起 `已选 16 / 20`
export function pickedCountText(n: number): string {
  return n >= PICK_CAP - CAP_SHOWN_WITHIN
    ? t("models.pick.countCap", { n, cap: PICK_CAP })
    : t("models.pick.count", { n });
}

/// 「已选」满了（含官方模型）：没勾的行照常显示，按下即说这一句
export const atCap = (models: AgentModels): boolean => models.picked.length >= PICK_CAP;

export const capText = (): string => t("models.picks.cap", { max: PICK_CAP });

/// 第三方模型选了几个（开关能不能打开看它：只有官方模型时没什么可接的）
export const thirdPartyCount = (models: AgentModels): number =>
  models.picked.filter((item) => !isOfficial(item.ref)).length;

/// 组名：官方组写 `官方`，别的是提供商名
export const groupName = (group: PickGroup): string =>
  group.provider === OFFICIAL_PROVIDER ? t("models.pick.official") : group.name;

/// 「+ 填模型 id」的例子：这一家列表里的第一个模型 id（每家看到自己真实的格式，如 wecode 的 `azure/gpt-4.1`）；列表空着为 null
export function typeExample(group: PickGroup): string | null {
  return group.models[0]?.ref.model ?? null;
}

/// 填 id 的框的占位字：要填完整的 id，带这一家的例子（2026-10-08 真机：只填 `glm-5.3`、少了 `厂商/` 前缀就对不上）
export function typePlaceholder(group: PickGroup): string {
  const example = typeExample(group);
  return example === null
    ? t("models.pick.typePlaceholderFull")
    : t("models.pick.typePlaceholderEg", { example });
}

/// 「+ 填模型 id」试不通时提示条那一句：按后端试调的原因（`probe_target` 的代码）分开说；原文不进提示条。
/// 对不上（`model`）的那句带这一家的例子；别的原因（`invalid`、`forbidden`、`upstream`）用后端那一句 `said`
export function typedFailedText(code: string, example: string | null = null, said = ""): string {
  switch (code) {
    case "model":
      return example === null
        ? t("models.pick.typedNoSuchModel")
        : t("models.pick.typedNoSuchModelEg", { example });
    case "auth":
      return t("models.pick.typedKeyRejected");
    case "network":
      return t("models.pick.typedUnreachable");
    default:
      // 地址用不了、这个账号用不了这个模型、模型提供商出问题、额度用完……后端那一句就是原因
      return said === "" ? t("models.pick.typedFailed") : said;
  }
}

/// 官方组此刻用不了、条件满足后恢复（Codex 没登录 OpenAI、Claude 桌面应用开着第三方）：
/// Codex 已选过的官方模型照记着，但此刻不生效、不进「已选 N」
export const officialOnHold = (blocked: PickBlocked | null): boolean =>
  blocked === "signedOut" || blocked === "officialUnavailable";

/// 浮层列表里这一行的勾：暂时用不了的官方模型画成空的禁用框，不勾（置灰的勾读起来像「勾上了」，
/// 和不含它的「已选 N」打架，DESIGN 2026-10-09、2026-10-12 #536）；存着的选择不动，能用了照旧回到原位
export const rowTicked = (blocked: PickBlocked | null, picked: boolean): boolean =>
  !officialOnHold(blocked) && picked;

/// 组头后面那一句：这一组为什么不能选（`agent` 是这一行的显示名）
export function blockedText(blocked: PickBlocked, agent: string): string {
  switch (blocked) {
    case "signedOut":
      return t("models.pick.signedOut", { agent });
    case "officialUnavailable":
      return t("models.pick.officialUnavailable");
    case "readOnly":
      return t("models.pick.readOnly", { agent });
    case "accountOnly":
      return t("models.pick.accountOnly", { agent });
    case "protocol":
      return t("models.pick.protocol", { agent });
  }
}

// ----- 左栏：全部 / 官方 / 各家 -----

/// 左栏的一项
export interface ScopeItem {
  /// `ALL_SCOPE`、`OFFICIAL_PROVIDER` 或提供商 id
  id: string;
  name: string;
  /// 这一家列出的模型总数（官方＝这个 agent 列出的官方模型数），一律写，0 也写；`全部` 不写数（为 null）。
  /// 选了几个看已选区与 agent 行，不在这里（2026-10-08 产品负责人：0 不写被读成「数字没了」）
  total: number | null;
  /// 拿不到列表（右端 `!`）
  failed: boolean;
}

/// 左栏：`全部`，然后 `官方`（这个 agent 有官方模型时），然后各家（按提供商名单）
export function scopeItems(models: AgentModels): ScopeItem[] {
  return [
    { id: ALL_SCOPE, name: t("models.pick.all"), total: null, failed: false },
    ...models.groups.map((group) => ({
      id: group.provider,
      name: groupName(group),
      total: group.models.length,
      failed: group.unreachable !== null && group.unreachable !== undefined,
    })),
  ];
}

const matches = (term: string) => (m: PickGroup["models"][number]) =>
  m.displayName.toLowerCase().includes(term) || m.ref.model.toLowerCase().includes(term);

/// 右栏列哪几组（`scope` 是左栏选中的）：`全部` 下每家都列（不截前几个），搜索时只留搜到模型的组；
/// 拿不到列表、一个模型都没有的那家没在搜索时也列出组头（说原因）；单独一家＝只有那一组（搜不到也给空组）。
/// 选中的那一家已经不在了（被删了）为空
export function scopeGroups(models: AgentModels, scope: string, query: string): PickGroup[] {
  const term = query.trim().toLowerCase();
  const filter = (group: PickGroup): PickGroup =>
    term === "" ? group : { ...group, models: group.models.filter(matches(term)) };
  if (scope !== ALL_SCOPE) {
    const group = models.groups.find((g) => g.provider === scope);
    return group ? [filter(group)] : [];
  }
  return models.groups
    .map(filter)
    .filter((group) => group.models.length > 0 || (term === "" && failedGroup(group)));
}

/// 这一家拿不到模型列表
export const failedGroup = (group: PickGroup): boolean =>
  group.unreachable !== null && group.unreachable !== undefined;

/// 搜不到：`没有找到「glm-5.3」`；没在搜、或搜到了为 null
export function noMatchText(groups: ReadonlyArray<PickGroup>, query: string): string | null {
  const term = query.trim();
  if (term === "" || groups.some((group) => group.models.length > 0)) return null;
  return t("models.pick.noMatch", { query: term });
}

/// 一家模型提供商都没有：`全部` 下官方组后面那一句（不带键，加一家只用左栏底的 `+ 提供商`）
export const noProviders = (models: AgentModels): boolean => models.providers === 0;

/// 搜索框的占位与读屏名：`全部` 下搜所有家，单独一家只搜这一家
export function searchLabel(scope: ScopeItem | undefined): string {
  return scope === undefined || scope.id === ALL_SCOPE
    ? t("models.pick.searchAll")
    : t("models.pick.searchIn", { name: scope.name });
}

/// 选中单独一家第三方提供商、它能用、拿得到列表：列表下出 `+ 填模型 id`（R8）。密钥无效的照旧出：列表在、
/// 出口是去改密钥，不藏掉（#446）
export function canType(group: PickGroup | undefined): boolean {
  return (
    group !== undefined &&
    group.provider !== OFFICIAL_PROVIDER &&
    group.blocked === null &&
    (!failedGroup(group) || group.keyInvalid)
  );
}

// ----- 勾选 -----

/// 勾选 / 取消之后先画的样子（DESIGN「勾选不闪」）：勾上追加到「已选」末尾、对应格打勾；取消从「已选」里拿掉。
/// 写盘在后台，做不成整份退回后端给的状态
export function pickOptimistic(
  models: AgentModels,
  ref: ModelRef,
  on: boolean,
  shown: { displayName: string; providerName: string },
): AgentModels {
  const has = models.picked.some((item) => sameRef(item.ref, ref));
  const picked = on
    ? has
      ? models.picked
      : [...models.picked, { ref, ...shown, fixed: false }]
    : models.picked.filter((item) => !sameRef(item.ref, ref));
  const groups = models.groups.map((group) => ({
    ...group,
    models: group.models.map((m) => (sameRef(m.ref, ref) ? { ...m, picked: on } : m)),
  }));
  return { ...models, picked, groups };
}

/// 这一下取消的是不是最后一个第三方模型（开着时＝关掉这一家，同今天的规则，不确认）
export function unpicksLast(models: AgentModels, ref: ModelRef): boolean {
  if (isOfficial(ref)) return false;
  const left = models.picked.filter((item) => !isOfficial(item.ref) && !sameRef(item.ref, ref));
  return thirdPartyCount(models) > 0 && left.length === 0;
}

/// 「加入」的起飞点夹在列表的可见区里：滚出可见区的行从可见区的上沿或下沿起飞，不从窗口外面飞进来
export function clampOrigin<T extends { top: number; height: number }>(
  row: T,
  view: { top: number; bottom: number },
): T {
  const top = Math.min(Math.max(row.top, view.top), view.bottom - row.height);
  return { ...row, top };
}

// ----- 排序（R7：已选区的模型片） -----

/// 它自己管、固定在最前的有几个（WorkBuddy 自带的）
export const fixedCount = (picked: ReadonlyArray<PickedModel>): number =>
  picked.filter((item) => item.fixed).length;

/// 排序键 ⇅ 出不出（少于 2 个能挪的就隐去、占位保留）
export const canSort = (picked: ReadonlyArray<PickedModel>): boolean =>
  picked.length - fixedCount(picked) >= 2;

/// 排序态标题下那一句：照各家的事实写
export function sortHint(agent: GatewayAgent): string {
  switch (agent) {
    case "claude":
      return t("models.pick.sortHintClaude");
    case "workbuddy":
      return t("models.pick.sortHintFixed");
    default:
      return t("models.pick.sortHint");
  }
}

/// ⌥← / ⌥→：把第 `index` 项挪 `delta` 格（±1）；到头不动返回 null，否则给新顺序与它的新位置（焦点跟着它走）
export function moveBy<T>(
  list: readonly T[],
  index: number,
  delta: number,
): { list: T[]; index: number } | null {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return null;
  return { list: moveTo(list, index, to), index: to };
}

/// 已选区里键盘挪位：固定在最前的那几颗不动，别的也挪不到它们前面
export function moveChip<T>(
  list: readonly T[],
  index: number,
  delta: number,
  fixed: number,
): { list: T[]; index: number } | null {
  if (index < fixed || index + delta < fixed) return null;
  return moveBy(list, index, delta);
}

/// 从 `from` 挪到 `to`（挪完之后它在的位置）
export function moveTo<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/// 拖动时空位落在第几个（在去掉被拖那一颗之后的列表里数）：指针在 `target` 那颗的左半插到它前面、右半插到后面；
/// 插不到固定在最前的那几颗前面。`target` 不在列表里为 null
export function chipDropIndex(
  keys: readonly string[],
  dragged: string,
  target: string,
  after: boolean,
  fixed: number,
): number | null {
  const rest = keys.filter((key) => key !== dragged);
  const at = rest.indexOf(target);
  if (at < 0) return null;
  return Math.max(fixed, at + (after ? 1 : 0));
}

/// 拖动时被拖那一颗落在哪一颗旁边：按跟手那一颗的中心找中心最近的一颗（同一行优先：竖向距离加倍算），
/// 中心在它左边插到前面、右边插到后面。看的是拖着的那一颗、不是指针——抓在片的右端拖时，指针远在片身右边，
/// 按指针判断会「对准了却没反应」（2026-10-08 真机）。`boxes` 用拖动开始那一刻的位置；空列表为 null
export function nearestChip(
  x: number,
  y: number,
  boxes: ReadonlyArray<{ key: string; left: number; top: number; width: number; height: number }>,
): { key: string; after: boolean } | null {
  let best: { key: string; after: boolean } | null = null;
  let bestDistance = Infinity;
  for (const box of boxes) {
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const distance = Math.hypot(x - cx, (y - cy) * 2);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { key: box.key, after: x > cx };
    }
  }
  return best;
}

/// 读屏报的位置：`第 2 个，共 5 个`（`index` 从 0 起）
export const positionText = (index: number, total: number): string =>
  t("models.pick.position", { n: index + 1, total });

/// 排序之后先画的样子：`order` 里的几项在「已选」里原来占的位置上换成新顺序，别的原地不动（同后端 `reorder`）
export function reorderOptimistic(
  models: AgentModels,
  order: ReadonlyArray<ModelRef>,
): AgentModels {
  const inOrder = (ref: ModelRef) => order.some((r) => sameRef(r, ref));
  const moved = order
    .map((ref) => models.picked.find((item) => sameRef(item.ref, ref)))
    .filter((item): item is PickedModel => item !== undefined);
  let at = 0;
  const picked = models.picked.map((item) => (inOrder(item.ref) ? (moved[at++] ?? item) : item));
  return { ...models, picked };
}

/// 行下的灰面板（勾选 / 调序没写成）该画在哪：这一行的选模型浮层开着时，行下被浮层的遮罩盖住，改由浮层自己画（#526）
export function noticeHome(openRowId: string | null, rowId: string): "picker" | "row" {
  return openRowId === rowId ? "picker" : "row";
}
