/// 项目列表（spec 2026-09-26-object-first-navigation R4 R10）：skill 与 MCP 两边自动发现的项目取并集，
/// 与当前在哪一页无关；按最近活跃排序（项目筛选片与项目单子用；#665 起不再给「最近创建」）。项目来自自动检测与设置「生效范围」里手动选的，只有勾着的（core 扫描时已滤掉没勾的）。
/// 纯逻辑，不碰 api、不产 JSX。用户级（`global`）不在列表里——它是范围滑槽的一档

import type { ProjectTimes } from "./types.ts";
import type { ScopeProject } from "./scopeView.ts";

const PREFIX = "project:";

/// 路径末段当项目名
export const projectName = (path: string): string =>
  path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/// 并集，先后是 skill 那边的首现顺序、再 MCP 独有的（排序前的次序，也是同一时间下的次序）。
/// 名字取 skill 那边的（agent 目录带显示名），没有再用 MCP 给的
export function unionProjects(
  skill: ReadonlyArray<{ key: string; label: string }>,
  mcp: ReadonlyArray<{ key: string; label: string }>,
): ScopeProject[] {
  const out: ScopeProject[] = [];
  const seen = new Set<string>();
  const add = (key: string, label: string) => {
    if (!key.startsWith(PREFIX) || seen.has(key)) return;
    seen.add(key);
    const path = key.slice(PREFIX.length);
    out.push({ key, label, path });
  };
  for (const d of skill) add(d.key, d.label);
  for (const d of mcp) add(d.key, d.label);
  return out;
}

/// 按最近活跃从新到旧排；取不到时间的排最后，同一时间保持并集里的次序（Array.sort 稳定）
export function sortProjects(
  projects: ReadonlyArray<ScopeProject>,
  times: ReadonlyMap<string, ProjectTimes>,
): ScopeProject[] {
  const at = (p: ScopeProject): number | null => times.get(p.path)?.lastActive ?? null;
  return [...projects].sort((a, b) => {
    const x = at(a);
    const y = at(b);
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return y - x;
  });
}
