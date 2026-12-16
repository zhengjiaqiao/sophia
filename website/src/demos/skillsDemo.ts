/// skill 与 MCP 区演示的纯逻辑（#456，#189 对齐应用）：上面是「发现」里的三个热门 skill，下面是「我的」矩阵。
/// 装一个＝矩阵顶上多一行、四个 agent 一起加上；格子照应用：○ 加上、● 移除、失效链接点一下重建、
/// 原件点了是删原件（有别的 agent 会失去它时先确认，见 DESIGN「删除原件」）。
/// 撤销照应用只有一级（DESIGN「格子与批量的撤销、一次只一条」）：只撤最近一次；修好失效链接之后没有可撤的；
/// 删原件与安装的撤销随提示条走，提示条没了就作废（`expire`）。不碰 DOM。

/// own＝原件、linked＝已加上、missing＝未加上、broken＝链接失效
export type Cell = "own" | "linked" | "missing" | "broken";

export interface MxRow {
  name: string;
  mcp?: boolean;
  cells: Cell[];
}

/// 最近一次可撤的操作
export type Undo =
  | { kind: "cell"; row: string; col: number; prev: Cell }
  | { kind: "delete"; row: MxRow; index: number }
  | { kind: "install"; name: string };

export interface SkillsState {
  rows: MxRow[];
  last: Undo | null;
}

/// 列：Claude Code、Codex、Cursor、Gemini CLI（名字与标志由组件按 id 取）
export const SKILL_AGENTS = ["claude-code", "codex", "cursor", "gemini-cli"] as const;

/// 「发现」里的三个热门（名字是 skills-popular.json 里的真名，来历与装过的人由构建时从快照读）
export const POPULAR_NAMES = ["find-skills", "grill-me", "frontend-design"] as const;

const MX0: MxRow[] = [
  { name: "brainstorming", cells: ["own", "linked", "missing", "linked"] },
  { name: "code-review", cells: ["linked", "linked", "missing", "missing"] },
  { name: "tdd", cells: ["linked", "broken", "linked", "missing"] },
  { name: "playwright", mcp: true, cells: ["linked", "missing", "linked", "missing"] },
];
/// 这台电脑上已装、不在表里显示的那些：列头计数从这里起
const BASE = [14, 11, 6, 9];
const BASE_N = 16;

export const initialSkills = (): SkillsState => ({
  rows: MX0.map((r) => ({ ...r, cells: [...r.cells] })),
  last: null,
});

export const cellAt = (s: SkillsState, row: string, col: number): Cell | undefined =>
  s.rows.find((r) => r.name === row)?.cells[col];

function setCell(s: SkillsState, row: string, col: number, to: Cell): SkillsState {
  return {
    ...s,
    rows: s.rows.map((r) =>
      r.name === row ? { ...r, cells: r.cells.map((c, i) => (i === col ? to : c)) } : r,
    ),
  };
}

/// none：这一行已经不在了（正在收起），点了什么也不做
export type Effect = "linked" | "removed" | "fixed" | "original" | "none";

/// 点一格。原件：状态不变，交给调用方走删原件（`deleteAsks` 判断要不要先确认）。
/// 加上、移除记成最近一次可撤的；修好失效链接之后没有可撤的（应用如此）
export function clickCell(
  s: SkillsState,
  row: string,
  col: number,
): { state: SkillsState; effect: Effect } {
  const prev = cellAt(s, row, col);
  if (prev === undefined) return { state: s, effect: "none" };
  if (prev === "own") return { state: s, effect: "original" };
  const to: Cell = prev === "linked" ? "missing" : "linked";
  const effect: Effect = prev === "broken" ? "fixed" : to === "linked" ? "linked" : "removed";
  const next = setCell(s, row, col, to);
  return {
    state: { ...next, last: effect === "fixed" ? null : { kind: "cell", row, col, prev } },
    effect,
  };
}

/// 删原件会让哪几列失去它：这一行里链着它的那几列（按列的先后）。空的＝没有别的 agent 会失去它，不弹框直接删
export const deleteLosers = (s: SkillsState, row: string): number[] => {
  const r = s.rows.find((x) => x.name === row);
  return r ? r.cells.flatMap((c, i) => (c === "linked" ? [i] : [])) : [];
};

/// 删原件：这一行整行拿掉（演示里原件只此一份，链着它的一并清掉），记成最近一次可撤的
export function deleteOriginal(s: SkillsState, row: string): SkillsState {
  const index = s.rows.findIndex((r) => r.name === row);
  if (index < 0) return s;
  return {
    rows: s.rows.filter((r) => r.name !== row),
    last: { kind: "delete", row: s.rows[index], index },
  };
}

/// ⌘Z（与提示条上的「撤销」同一个）：撤最近一次，撤过就没有了；没有可撤的返回 null
export function undo(s: SkillsState): { state: SkillsState; undone: Undo } | null {
  const u = s.last;
  if (!u) return null;
  if (u.kind === "cell")
    return { state: { ...setCell(s, u.row, u.col, u.prev), last: null }, undone: u };
  if (u.kind === "delete") {
    const rows = [...s.rows];
    rows.splice(Math.min(u.index, rows.length), 0, u.row);
    return { state: { rows, last: null }, undone: u };
  }
  return { state: uninstall(s, u.name), undone: u };
}

/// 提示条没了：靠它撤的那一次（删原件、安装）作废，⌘Z 也不再指着它
export const expire = (s: SkillsState, u: Undo): SkillsState =>
  s.last === u ? { ...s, last: null } : s;

/// 装一个：顶上多一行，格子先是未加上（由调用方一格一格 linkCell，好让四格一道波加上）；记成最近一次可撤的
export function install(s: SkillsState, name: string): SkillsState {
  if (s.rows.some((r) => r.name === name)) return s;
  return {
    rows: [{ name, cells: SKILL_AGENTS.map((): Cell => "missing") }, ...s.rows],
    last: { kind: "install", name },
  };
}

export const linkCell = (s: SkillsState, row: string, col: number): SkillsState =>
  setCell(s, row, col, "linked");

/// 撤销安装：整行拿掉；撤销记录指着这一行的一并丢掉
export function uninstall(s: SkillsState, name: string): SkillsState {
  const last =
    s.last &&
    ((s.last.kind === "cell" && s.last.row === name) ||
      (s.last.kind === "install" && s.last.name === name))
      ? null
      : s.last;
  return { rows: s.rows.filter((r) => r.name !== name), last };
}

/// 列头计数（已加上与原件都算这个 agent 有）与「名称」后的总数
export function counts(s: SkillsState): { total: number; cols: number[] } {
  return {
    total: BASE_N + s.rows.length,
    cols: BASE.map(
      (b, i) => b + s.rows.filter((r) => r.cells[i] === "linked" || r.cells[i] === "own").length,
    ),
  };
}
