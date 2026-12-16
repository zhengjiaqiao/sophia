/// 来源的显示名（DESIGN「来源名全应用一个写法」）：来源名；同名来源再带上区分片段。
///
/// 全应用只有这一个起名函数：主视图的「来源」列与筛选片、「只留这份」确认框、
/// 来源管理页的行名与移除确认、`+ 来源` 浮层的候选都用它，写法一致。
/// 名字拆成两段给出：放不下时截来源名那段，区分片段完整保留（`ego… · 0.5.0.32`）。
import { distinguishingSegments } from "./pages/importDefaults.ts";
import { t } from "./i18n.ts";
import { displayPath } from "./pathText.ts";
import type { SourceKind } from "./types.ts";

export interface OriginName {
  /// 来源名（`ego lite`）
  name: string;
  /// 区分片段（`0.5.0.32`、`1776…`）；来源名不重名时为空串
  seg: string;
}

/// 片段整段不超过这么长就整段写
const CAP = 10;
/// 要截短时至少留这么多个字符，读起来像编号（`1776…`）
const MIN = 4;
/// 词与词之间的分隔：去掉共有开头时退到它后面，片段从一个词的开头读起。
/// 不含 `.`：版本号 `0.5.0.32` 要整段读
const SEP = /[_\-\s]/;

/// 一段区分片段截成的两段：`keep` 是写出来的开头，`tail` 是截短时截掉的余下（没截短为空串）。
/// 截短的写法 `keep…`，写全就是 `keep + tail`（去掉共有开头之后的整段）
export interface SegmentParts {
  keep: string;
  tail: string;
}

/// 同名一组的区分段 → 每段的 `keep` / `tail`（与输入同序，空串给两段空串、不参与比较）。
/// - 先去掉几段共有的开头，退到最后一个分隔符之后：`agent_1776…` 与 `agent_1787…` 共有
///   `agent_17`，去掉 `agent_`；
/// - 剩下的不超过 10 个字符整段写（`tail` 为空），否则 `keep` 截到能与同组其余区分的最短长度（至少 4 个字符）；
/// - 组里只有一段（其余的片段就是名字本身）时没有可比的，`keep` 截到 10 个字符
export function segmentParts(segs: string[]): SegmentParts[] {
  const chars = segs.map((s) => Array.from(s));
  const live = chars.filter((c) => c.length > 0);
  let head = 0;
  if (live.length >= 2) {
    const shortest = Math.min(...live.map((c) => c.length));
    let common = 0;
    while (common < shortest && live.every((c) => c[common] === live[0][common])) common += 1;
    for (let k = Math.min(common, shortest - 1); k > 0; k -= 1) {
      if (SEP.test(live[0][k - 1])) {
        head = k;
        break;
      }
    }
  }
  return chars.map((mine) => {
    if (mine.length === 0) return { keep: "", tail: "" };
    const rest = mine.slice(head);
    if (rest.length <= CAP) return { keep: rest.join(""), tail: "" };
    let need = 0;
    for (const other of live) {
      if (other === mine) continue;
      const theirs = other.slice(head);
      let k = 0;
      while (k < rest.length && rest[k] === theirs[k]) k += 1;
      need = Math.max(need, k + 1);
    }
    const keep = live.length >= 2 ? Math.max(MIN, need) : CAP;
    return { keep: rest.slice(0, keep).join(""), tail: rest.slice(keep).join("") };
  });
}

/// 截短的写法：`keep`，截掉了东西就加 `…`
const shortText = (p: SegmentParts) => (p.tail ? `${p.keep}…` : p.keep);

/// 同名一组的区分段 → 显示用片段（与输入同序，空串原样返回）：`segmentParts` 的截短写法（`1776…`）
export function shortSegments(segs: string[]): string[] {
  return segmentParts(segs).map(shortText);
}

/// 同名一组里一个来源的三段（`originNameParts`）。片段是生效范围那一级时带 `scope`：用户级，或项目文件夹的完整路径
export interface OriginNameParts extends SegmentParts {
  name: string;
  scope?: { user: true } | { project: string };
}

/// 通用仓库与 agent 的文件夹（`<根>/.<名>/skills`：`~/.agents/skills`、`CardBox/.claude/skills`）所在的那一级，
/// 也就是它的生效范围：主目录是 `~`，项目是项目文件夹名。别的形状（应用里的文件夹等）为 null
function scopeRoot(shown: string): string | null {
  const parts = shown.split(/[/\\]+/).filter(Boolean);
  const n = parts.length;
  if (n < 3 || parts[n - 1] !== "skills" || !parts[n - 2].startsWith(".")) return null;
  return parts[n - 3];
}

/// 这种来源同名时能不能按生效范围区分：通用仓库、agent 自己的文件夹、项目仓库（不知道类型时照路径的形状认）
const byScope = (kind: SourceKind | undefined) =>
  kind === undefined ||
  kind.type === "universal" ||
  kind.type === "harnessGlobal" ||
  kind.type === "projectStore";

/// 给 `ids` 里每个来源算名字的三段：来源名与区分片段的 `keep` / `tail`（`segmentParts`）。同名的一组用路径里能
/// 区分它们的那一级；区分片段就是名字本身（WeiboAP/skills 对 WeiboAP/agent_…/skills）时不重复写。
/// 按「这是谁的文件夹」起名之后（#503），用户级与项目里的通用仓库、`~/.claude/skills` 与 `CardBox/.claude/skills`
/// 同名：能区分它们的正好是生效范围那一级时，片段写生效范围（`通用仓库 · 用户级`、`通用仓库 · CardBox`），整段写、
/// 不当编号截短；这种片段另标 `scope`（它所在的生效范围：用户级，或项目文件夹的完整路径），Skills 表格的存放位置列
/// 在同一行已写着这个生效范围时省掉它（#503）。只有通用仓库、agent 自己的文件夹、项目仓库（`kind`）才按生效范围
/// 区分：别的来源路径恰好也是 `<某文件夹>/.<名>/skills`（WeiboAP 的 `agent_1776…/.internal-plugins/skills`）时，
/// 那一级是编号，照编号截短（`1776…`）——#576 之前被当成生效范围整段写，存放位置列只剩 `· agent_1776847…`。
/// 给的来源不带 `kind`（存放位置页里记录在、这次没发现的来源，#575）时照路径的形状认。查不到来源的 id 原样当名字
export function originNameParts(
  ids: Iterable<string>,
  sources: { id: string; label: string; path: string; kind?: SourceKind }[],
): Map<string, OriginNameParts> {
  const sourceOf = (id: string) => sources.find((s) => s.id === id);
  // 项目文件夹：`<项目>/.<名>/skills` 去掉末两级（原样路径，与生效范围的键同源）
  const scopeDir = (id: string) =>
    (sourceOf(id)?.path ?? id).replace(/[/\\]+$/, "").replace(/[/\\][^/\\]+[/\\][^/\\]+$/, "");
  const byLabel = new Map<string, string[]>();
  for (const id of new Set(ids)) {
    const label = sourceOf(id)?.label ?? id;
    byLabel.set(label, [...(byLabel.get(label) ?? []), id]);
  }
  const out = new Map<string, OriginNameParts>();
  for (const [label, group] of byLabel) {
    // 主目录写成 `~`：用户级那一份的区分处是 `~`，不是用户名
    const shown = group.map((id) => displayPath(sourceOf(id)?.path ?? id));
    const segs = distinguishingSegments(shown);
    const scopes = segs.map((s, i) =>
      s !== label && s === scopeRoot(shown[i]) && byScope(sourceOf(group[i])?.kind) ? s : null,
    );
    const parts = segmentParts(segs.map((s, i) => (s === label || scopes[i] !== null ? "" : s)));
    group.forEach((id, i) => {
      const scope = scopes[i];
      out.set(
        id,
        scope === null
          ? { name: label, ...parts[i] }
          : {
              name: label,
              keep: scope === "~" ? t("skills.scope.user") : scope,
              tail: "",
              scope: scope === "~" ? { user: true } : { project: scopeDir(id) },
            },
      );
    });
  }
  return out;
}

/// 按生效范围各起各的名（#576，DESIGN「来源名全应用一个写法」：有生效范围列的地方按范围区分）：每个生效范围里订的
/// 来源单独成组交给 `originNameParts`，同一范围里同名的才带区分片段。返回按（生效范围，来源）查三段的函数；
/// 每个范围只算一次，查不到的范围当没有同名
export function scopedOriginParts(
  scopes: ReadonlyArray<{ key: string; ids: ReadonlyArray<string> }>,
  sources: { id: string; label: string; path: string; kind?: SourceKind }[],
): (scopeKey: string, id: string) => OriginNameParts | undefined {
  const byScope = new Map<string, Map<string, OriginNameParts>>();
  return (scopeKey, id) => {
    let parts = byScope.get(scopeKey);
    if (parts === undefined) {
      parts = originNameParts(scopes.find((s) => s.key === scopeKey)?.ids ?? [], sources);
      byScope.set(scopeKey, parts);
    }
    return parts.get(id);
  };
}

/// 给 `ids` 里每个来源算显示名（区分片段用截短的写法 `1776…`，见 `originNameParts`）
export function originNames(
  ids: Iterable<string>,
  sources: { id: string; label: string; path: string; kind?: SourceKind }[],
): Map<string, OriginName> {
  const out = new Map<string, OriginName>();
  for (const [id, p] of originNameParts(ids, sources)) {
    out.set(id, { name: p.name, seg: shortText(p) });
  }
  return out;
}

/// 一整段的写法：`ego lite · 0.5.0.32`；不重名时就是来源名
export function originText(n: OriginName): string {
  return n.seg ? `${n.name} · ${n.seg}` : n.name;
}
