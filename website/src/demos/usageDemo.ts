/// 用量区演示的纯逻辑（#456）：「菜单栏显示用量」的设置 ↔ 菜单栏读数 + 托盘面板。不碰 DOM、不取文案。
/// 规则照应用（core usage/format.rs、UsagePage）：显示哪些最多 2 项；Claude 怎么显示——一个 / 两个并排 / 两行叠放，
/// 菜单栏上有两项时没有并排（选着并排的按叠放画，页签停在叠放，但记着原来的选择）；两行叠放才有字号（小 / 中 / 大）。
/// 菜单栏的窗口简称照 `window_short_label`：5 小时 `5h`、本周 `7d`。
/// 提示只指向一定做得成、菜单栏马上跟着变的动作：先「两行叠放」，叠起来以后是字号「大」。

import { faceOf } from "./marks.ts";

export type ItemId = "claude" | "codex";
export type Mode = "one" | "side" | "stack";
export type Size = "small" | "medium" | "large";
export type Level = "great" | "fine" | "tight" | "out";
/// 窗口：session＝5 小时，weekly＝本周（文案键 usage.window.<id>）
export type WinId = "session" | "weekly";

export interface UsageWin {
  win: WinId;
  /** 剩余百分比 */
  rem: number;
  /** 多久后重置（示例） */
  reset: { days: number } | { hours: number; minutes: number };
}
export interface UsageItem {
  id: ItemId;
  /** 几分钟前更新（示例） */
  updated: number;
  wins: UsageWin[];
}

/// 示例数据：Claude 两个窗口（5 小时快用完了、本周够用），Codex 只有本周（充裕）
export const USAGE_ITEMS: UsageItem[] = [
  {
    id: "claude",
    updated: 1,
    wins: [
      { win: "session", rem: 18, reset: { hours: 1, minutes: 40 } },
      { win: "weekly", rem: 46, reset: { days: 3 } },
    ],
  },
  { id: "codex", updated: 2, wins: [{ win: "weekly", rem: 85, reset: { days: 6 } }] },
];

const SHORT: Record<WinId, string> = { session: "5h", weekly: "7d" };

/// 叠放字号（px）：小 9 / 中 10 / 大 11（UsagePage.css .usage-preview__nums.is-stacked 三档，同菜单栏）
export const STACK_FONT: Record<Size, number> = { small: 9, medium: 10, large: 11 };

export interface UsageState {
  sel: ItemId[];
  mode: Mode;
  size: Size;
}

export const initialUsage = (): UsageState => ({
  sel: ["claude", "codex"],
  mode: "one",
  size: "small",
});

const ORDER: ItemId[] = USAGE_ITEMS.map((it) => it.id);

/// 点一下选择片：选着就拿掉，没选就加上（只有两项，加上永远做得成），按页面先后排
export function toggleItem(s: UsageState, id: ItemId): UsageState {
  const sel = s.sel.includes(id)
    ? s.sel.filter((x) => x !== id)
    : ORDER.filter((x) => x === id || s.sel.includes(x));
  return { ...s, sel };
}

export const setMode = (s: UsageState, mode: Mode): UsageState => ({ ...s, mode });
export const setSize = (s: UsageState, size: Size): UsageState => ({ ...s, size });

/// 实际画成什么：菜单栏上有两项时没有并排，按叠放画
export const effMode = (s: UsageState): Mode =>
  s.mode === "side" && s.sel.length > 1 ? "stack" : s.mode;

/// Claude 那一节：side＝并排页签在不在；active＝亮哪个；size＝字号行展开没有；claude＝这一节可点（Claude 选着）
export function tabsView(s: UsageState): {
  side: boolean;
  active: Mode;
  size: boolean;
  claude: boolean;
} {
  const claude = s.sel.includes("claude");
  const active = effMode(s);
  return { side: s.sel.length <= 1, active, size: claude && active === "stack", claude };
}

/// 菜单栏 Sophia 图标后的每一段：标志 + 数（叠放时两行）
export function menubar(s: UsageState): { id: ItemId; lines: string[]; stacked: boolean }[] {
  return USAGE_ITEMS.filter((it) => s.sel.includes(it.id)).map((it) => {
    const pct = (w: UsageWin) => `${w.rem}%`;
    if (it.id !== "claude" || it.wins.length < 2)
      return { id: it.id, lines: [pct(it.wins[0])], stacked: false };
    const [a, b] = it.wins;
    const m = effMode(s);
    if (m === "one") return { id: it.id, lines: [pct(a)], stacked: false };
    const la = `${SHORT[a.win]} ${pct(a)}`;
    const lb = `${SHORT[b.win]} ${pct(b)}`;
    return m === "side"
      ? { id: it.id, lines: [`${la} | ${lb}`], stacked: false }
      : { id: it.id, lines: [la, lb], stacked: true };
  });
}

/// 额度档位（core usage/format.rs 的 quota_level，按已用：<50 充裕、50–<70 够用、70–<100 快用完了、100 用尽），这里按剩余换算。
/// 管小脸的读屏词与加粗；小脸画哪一档另看 marks.ts 的 faceOf（六档）
export const levelOf = (rem: number): Level =>
  rem > 50 ? "great" : rem > 30 ? "fine" : rem > 0 ? "tight" : "out";

/// 托盘面板：一项一块（照页面先后），每个窗口一行；小脸画哪一档（face）同 format.rs 的 quota_face；
/// 快用完了、用尽的加粗（同 format.rs 的 emphasize）
export function tray(s: UsageState) {
  return USAGE_ITEMS.filter((it) => s.sel.includes(it.id)).map((it) => ({
    id: it.id,
    updated: it.updated,
    wins: it.wins.map((w) => {
      const level = levelOf(w.rem);
      return { ...w, level, face: faceOf(w.rem), bold: level === "tight" || level === "out" };
    }),
  }));
}

/// 下一个提示指向哪里：开场指「两行叠放」；叠起来、字号还是小时指「大」；别的时候不提示
export function hintAfter(
  s: UsageState,
  last: "mode" | "size" | "item" | null,
): "stack" | "large" | null {
  if (last === null) return effMode(s) === "stack" ? null : "stack";
  if (last === "mode" && tabsView(s).size && s.size === "small") return "large";
  return null;
}
