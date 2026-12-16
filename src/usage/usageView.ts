/// 用量的前端取用（spec 2026-09-26-menubar-usage R10 R11；项扩成 agent 或模型提供商见 spec #322）。纯函数，tests 直接测。
/// 文字（倒计时、剩 / 用、过期、状态句）全在 core 的 `usage::format::usage_view` 里算好，这里只按项的键取出来，
/// 不另写一份规则。项的键：`agent:claude-code`、`agent:codex`、`provider:<提供商 id>`
import { tn } from "../i18n.ts";
import type {
  AgentDisplay,
  MenuBarLayout,
  UsageAgentId,
  UsageItemKey,
  UsageItemView,
  UsageSettings,
  UsageView,
} from "../types.ts";

/// agent 的项的键（同 core `UsageSubject::Agent` 的序列化）
export const agentItemKey = (agent: string): UsageItemKey => `agent:${agent}`;

/// 由项的键认出 agent；不是 agent 的项是 null
export function agentOfItemKey(key: UsageItemKey): UsageAgentId | null {
  const id = key.startsWith("agent:") ? key.slice("agent:".length) : null;
  return USAGE_AGENTS.find((a) => a.id === id)?.id ?? null;
}

/// 原因行右端那一处（2026-10-03 产品负责人）：`retry`＝「再试一次」，`retrying`＝刻度 +「正在读取」，
/// null＝什么都不给。能不能再试由后端按原因算好（`usage.retry`）；取到了（原因行没了）就正常画，不留「正在读取」
export function usageNoteAction(
  usage: UsageItemView,
  retrying: boolean,
): "retry" | "retrying" | null {
  if (usage.note === null) return null;
  if (retrying) return "retrying";
  return usage.retry ? "retry" : null;
}

// ===== 用量页（R11 R12） =====

/// 菜单栏最多显示几项，agent 与提供商合计（与 core 的 `MAX_MENU_BAR_ITEMS` 同一个数）
export const MAX_MENU_BAR_ITEMS = 2;

/// 有用量的 agent，顺序同 core 的 `AgentId::ALL`（页面顺序先按它排 agent）；名字是专名，原样
const USAGE_AGENTS: ReadonlyArray<{ id: UsageAgentId; name: string }> = [
  // `Claude`（产品负责人 2026-09-29）：额度属于 Claude 账号，命令行、桌面应用、claude.ai 共用；与托盘块名一致
  { id: "claude-code", name: "Claude" },
  { id: "codex", name: "Codex" },
];

export const usageAgentName = (id: string): string =>
  USAGE_AGENTS.find((a) => a.id === id)?.name ?? id;

/// 页面顺序（同 core 的 `page_order`）：先 agent（按 agent 表），再提供商（按后端排好的 `items` 里的先后）
function pageOrder(view: UsageView): UsageItemKey[] {
  return [
    ...USAGE_AGENTS.map((a) => agentItemKey(a.id)),
    ...view.items.filter((i) => i.kind === "provider").map((i) => i.key),
  ];
}

/// 这一项的名字：后端给的，后端没列（没登录了）就按 agent 表，再不行用键
export function usageItemName(view: UsageView, key: UsageItemKey): string {
  const item = view.items.find((i) => i.key === key);
  if (item) return item.name;
  const agent = agentOfItemKey(key);
  return agent ? usageAgentName(agent) : key;
}

/// 这一项取标志用的 id
export function usageItemBrand(view: UsageView, key: UsageItemKey): string {
  return view.items.find((i) => i.key === key)?.brand ?? agentOfItemKey(key) ?? key;
}

/// 菜单栏显示哪些项：选过就用选的，没选过取有用量来源的；按页面顺序，最多 2 项（R12、spec #322）；
/// 同 core 的 `effective_items`
export function menuBarAgents(view: UsageView): UsageItemKey[] {
  const chosen = view.settings.items ?? view.signedIn;
  return pageOrder(view)
    .filter((key) => chosen.includes(key))
    .slice(0, MAX_MENU_BAR_ITEMS);
}

export interface AgentChoice {
  /// 项的键
  id: UsageItemKey;
  /// 取标志用的 id
  brand: string;
  name: string;
  selected: boolean;
  /// 选满了：片照常画、不禁用，按下不选上、当即说这一句（DESIGN「Patterns › 名额满了」）；能选是 null
  refuseReason: string | null;
}

/// 「显示哪些」的片：有用量来源的，加上选过的（没登录了也留着，好取消），按页面顺序
export function agentChoices(view: UsageView, max: number = MAX_MENU_BAR_ITEMS): AgentChoice[] {
  const chosen = menuBarAgents(view);
  const full = chosen.length >= max;
  return pageOrder(view)
    .filter((key) => view.signedIn.includes(key) || chosen.includes(key))
    .map((key) => {
      const selected = chosen.includes(key);
      return {
        id: key,
        brand: usageItemBrand(view, key),
        name: usageItemName(view, key),
        selected,
        refuseReason: full && !selected ? tn("usage.agents.maxShown", max) : null,
      };
    });
}

/// 点一项的片：没选过时从默认名单（有用量来源的）起算。存的是集合（菜单栏上的先后由页面顺序算），
/// 为了存下来稳定，agent 按 agent 表排在前、提供商照点的先后在后
export function toggleMenuBarAgent(
  settings: UsageSettings,
  signedIn: ReadonlyArray<UsageItemKey>,
  key: UsageItemKey,
): UsageSettings {
  const current = settings.items ?? [...signedIn];
  const next = current.includes(key) ? current.filter((k) => k !== key) : [...current, key];
  const ordered = [
    ...USAGE_AGENTS.map((a) => agentItemKey(a.id)).filter((k) => next.includes(k)),
    ...next.filter((k) => agentOfItemKey(k) === null),
  ];
  return { ...settings, items: ordered.slice(0, MAX_MENU_BAR_ITEMS) };
}

export interface WindowOption {
  /// 窗口的 key
  id: string;
  label: string;
}

/// 这一项此刻拿到的窗口：读数卡那一份（`items`，提供商也有）；后端没列这一项时退回 agent 的读数
function itemWindows(view: UsageView, key: UsageItemKey): WindowOption[] {
  const item = view.items.find((i) => i.key === key);
  if (item) return item.windows.map((w) => ({ id: w.key, label: w.label }));
  return (
    view.state.agents
      .find((a) => agentItemKey(a.agent) === key)
      ?.reading?.windows.map((w) => ({ id: w.key, label: w.label })) ?? []
  );
}

/// 列选项：此刻的窗口。一个窗口都没有（还没读到）时，配过的那个照样列上（用 key 当名字），免得选中项凭空消失；
/// 有窗口而配过的那个不在了，core 已回落到第一个（`resolve_display_windows`），过期的键不再列
function windowOptions(view: UsageView, key: UsageItemKey, keep: string | null): WindowOption[] {
  const windows = itemWindows(view, key);
  return windows.length === 0 && keep !== null ? [{ id: keep, label: keep }] : windows;
}

const displayOf = (settings: UsageSettings, key: UsageItemKey): AgentDisplay =>
  settings.perItem[key] ?? {
    primary: null,
    secondary: null,
    stacked: false,
    stackedSize: "small",
  };

/// 主窗口：各窗口。没有「自动」（#350）
export const primaryOptions = (view: UsageView, key: UsageItemKey): WindowOption[] =>
  windowOptions(view, key, displayOf(view.settings, key).primary);

/// 主窗口此刻选中的是哪个（同 core `resolve_display_windows`）：选过且还在就是它；没选过、或选的那个不在了，
/// 取第一个窗口；一个窗口都没有时是配过的那个（没配过是 null）
export function shownPrimary(view: UsageView, key: UsageItemKey): string | null {
  const chosen = displayOf(view.settings, key).primary;
  const windows = itemWindows(view, key);
  if (windows.length === 0) return chosen;
  return windows.some((w) => w.id === chosen) ? chosen : windows[0].id;
}

/// 第二窗口：除主窗口外的各窗口（两边不会是同一个）
export function secondaryOptions(view: UsageView, key: UsageItemKey): WindowOption[] {
  const primary = shownPrimary(view, key);
  return windowOptions(view, key, displayOf(view.settings, key).secondary).filter(
    (o) => o.id !== primary,
  );
}

/// 第二窗口此刻是哪个：「一个」时 null；设置里那个此刻拿不到了，补主窗口以外的第一个（同 core）
export function shownSecondary(view: UsageView, key: UsageItemKey): string | null {
  if (displayOf(view.settings, key).secondary === null) return null;
  const options = secondaryOptions(view, key);
  const chosen = displayOf(view.settings, key).secondary;
  return options.find((o) => o.id === chosen)?.id ?? options[0]?.id ?? null;
}

/// 这一项此刻拿到几个窗口；只有一个时不给排法、不出窗口行
export const windowCount = (view: UsageView, key: UsageItemKey): number =>
  itemWindows(view, key).length;

/// 此刻的排法：后端算好的（菜单栏上两项时并排按叠放算，core `menu_bar_layout`）；后端没列这一项时按设置推
export function displayLayout(view: UsageView, key: UsageItemKey): MenuBarLayout {
  const item = view.items.find((i) => i.key === key);
  if (item) return item.layout;
  const d = displayOf(view.settings, key);
  if (d.secondary === null) return "one";
  return d.stacked ? "stacked" : "sideBySide";
}

/// 选排法（「显示」那一排）：一个＝没有第二窗口；并排 / 叠放＝有第二窗口（没有就补主窗口以外的第一个），
/// 叠放与否记在 `stacked`。菜单栏上两项时并排按叠放画，存的仍是并排（减回一项恢复）
export function setLayout(
  view: UsageView,
  key: UsageItemKey,
  layout: MenuBarLayout,
): UsageSettings {
  if (layout === "one") return setAgentDisplay(view.settings, key, { secondary: null });
  const secondary = shownSecondary(view, key) ?? secondaryOptions(view, key)[0]?.id ?? null;
  return setAgentDisplay(view.settings, key, { secondary, stacked: layout === "stacked" });
}

/// 选主窗口（「窗口」「左边」「上一行」）：选成和第二窗口同一个时，第二窗口换成另一个
/// （两边不会同一个，也不因此变成「一个」）；「一个」时第二窗口照旧没有
export function choosePrimary(view: UsageView, key: UsageItemKey, primary: string): UsageSettings {
  const d = displayOf(view.settings, key);
  const secondary =
    d.secondary !== null && d.secondary === primary
      ? (windowOptions(view, key, null).find((o) => o.id !== primary)?.id ?? null)
      : d.secondary;
  return setAgentDisplay(view.settings, key, { primary, secondary });
}

export const agentDisplay = displayOf;

/// 改一项的显示方式；没配过的从默认值起，别的项不动
export function setAgentDisplay(
  settings: UsageSettings,
  key: UsageItemKey,
  patch: Partial<AgentDisplay>,
): UsageSettings {
  return {
    ...settings,
    perItem: { ...settings.perItem, [key]: { ...displayOf(settings, key), ...patch } },
  };
}
