/// Skills 的位置集合（用户级、某项目，或 `全部` 下的几个位置）→ 共享表格 `Matrix` 的视图
/// （DESIGN「位置页：skills ｜ mcp」；spec 2026-09-26-object-first-navigation R6 R7）。
///
/// 只做折算：把合并后的行 × agent 列（`skillsView.mergeSkillPages`）折成「行 + 来源 + 格 + 选择行的点」，
/// 每一格落在这一行自己位置的目标上。不止一个位置时名称后多一列 `位置`。点了什么
/// 原样交回 SkillsTab（写操作、乐观更新、提示条都在那里）。格的语义取自 `cellState.viewOf`，
/// 不在这里另写一份。
///
/// 位置页上没有来源行，来源的路径、规则、移除都在来源管理页（页面头 `管理来源`，SkillsTab 挂）。
/// R9 去掉了按来源筛选：筛选框（⌘F）同时匹配名字与来源名，见 `rowFilter.matchesFilter`。
/// 失效画在那一格上，点那一格就是重新链接；原件已不在的孤链照样成一行，点那一格就是清除。
/// 孤链的批量入口是表格上方那一句（`OrphanNotice`，SkillsTab 放进 `hint` 插槽），不在这张表里。
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import Matrix, {
  cellKey,
  SourceKeys,
  type MatrixCellView,
  type MatrixRowView,
  type CellCoach,
  type CellNotice,
  type ColumnCheck,
  type LocationName,
} from "./Matrix.tsx";
import type { ContextMenuItem } from "./contextMenu.ts";
import { originNames, originText, scopedOriginParts } from "./originName.ts";
import { matchesFilter } from "./rowFilter.ts";
import { viewOf } from "./cellState.ts";
import { blockedTipOf } from "./cellTip.ts";
import { orphanOrigin, orphanSelectReason, orphanTip } from "./orphanRows.ts";
import { sourceNoun } from "./terms.ts";
import { listText, t, tn, tRich } from "./i18n.ts";
import { displayPath } from "./pathText.ts";
import {
  agentCopiesOf,
  columnOfTarget,
  columnPress,
  orphanLinkIn,
  placedColumn,
  placeNames,
  columnReads,
  GLOBAL_KEY,
  keepSideKey,
  refAt,
  refRowKey,
  skillColumnGroups,
  columnUnreadable,
  skillCount,
  skillRowKey,
  type KeepSide,
  type PlacedOrphan,
  type SkillProduct,
  type SkillRow,
  type SkillsView,
} from "./skillsView.ts";
import {
  BusySlot,
  Button,
  Empty,
  Mono,
  Note,
  SentenceKey,
  Tag,
  Tooltip,
  type EmptyArt,
} from "./ui/index.ts";
import type { AnchorRect } from "./layerPlace.ts";
import type {
  Cell,
  CellRef,
  CellState,
  Overview,
  SkillCopyInfo,
  SkillFrom,
  Target,
} from "./types.ts";
import { fromOwner, fromRepo } from "./skillFromView.ts";
import { OwnerAvatar } from "./market/OwnerAvatar.tsx";
import { keepBlockedReason } from "./dupNotice.ts";
import type { CellFlash } from "./cellFlash.ts";
import { adviceHolds, agentCopyRow, skillDiffTable, skillDupChoice } from "./skillDiffTable.ts";
import { KeepChoice } from "./KeepChoice.tsx";

/// 项目里的文件夹写成相对项目的路径（`.trae/skills`）；不在项目下照旧写全路径
const relativeTo = (root: string, path: string): string => {
  const base = root.replace(/[\\/]+$/, "");
  for (const sep of ["/", "\\"])
    if (path.startsWith(base + sep)) return path.slice(base.length + 1);
  return displayPath(path);
};

/// 一格的键（乐观更新、闪烁、就地提示都按它认格）：这一行（带位置）+ agent 列
export const skillCellKey = (ref: CellRef) => cellKey(refRowKey(ref), columnOfTarget(ref.targetId));

/// 批量操作：已选的 × 一个 agent（或全部）。`撤销` 键按条件给（DESIGN「提示条的位置」，2026-09-25
/// 评审第二轮）：再按一次同一个点就恰好撤回时不给；`⌘Z` 始终可用
export interface BatchPress {
  keyId: string;
  op: "link" | "unlink";
  cells: CellRef[];
  /// 做完之后再按一次同一个点，恰好把这一次撤回：移除（打勾＝选中的全有，全移除再按就全加回）、
  /// 或加上时选中的原本一个都没有。这时提示条不给 `撤销`（同单格：再点一下就恢复了）；
  /// 选中的里原本就有一部分时，再按会连原有的一起移除、回不到原来有有无无的样子，只有 `撤销` 是准确的退路
  reversible: boolean;
}

export interface DomainViewProps {
  overview: Overview;
  /// 范围里各位置并成的一张表（列、全部行、位置名）
  view: SkillsView;
  /// 经过筛选、要显示的行
  rows: SkillRow[];
  /// 一个 skill 都没有时空态的一句（`emptyPlaceText`，有没有 agent 目录都是它，#612）：`本机还没有 skill`、
  /// `CardBox 还没有 skill`……
  emptyText: string;
  /// 空态的 `前往发现`：切到「发现」页签；不给就不出这颗键
  onDiscover?: () => void;
  /// 格此刻该画成什么（乐观更新之后的状态）
  stateOf: (ref: CellRef, actual: CellState) => CellState;
  /// 只留这份确认之后、删除完成之前先藏起来的那一份
  hiddenRows: Set<string>;
  /// 同名行悬停读数（`3 个文件`）；没取到时为 undefined
  dupReadout: Map<string, string>;
  /// 同名几份推荐留哪份（行键 → 推荐那一行的行键 + 理由）：推荐的那一行名字后挂 `推荐保留`（提示框写理由），
  /// 悬停它就出 `只留这份`（2026-09-30 产品负责人：「有个推荐的标签，降低用户决策成本」）
  dupAdvice?: Map<string, { keep: string; reason: string; why: string }>;
  /// 同名几份各自的读数（文件数、改于、内容指纹）：抽屉那段话据它说一模一样还是哪里不一样
  dupInfo?: Map<string, SkillCopyInfo>;
  onDupHover: (row: SkillRow) => void;
  /// 抽屉里的 `来自 owner/repo ›`（#703）：推入这个仓库的合集页。不给时来源只写字
  onFromRepo?: (repo: string) => void;
  /// 点「只留这份」（抽屉里的键，或右键菜单）：留 `kept`、挪走 `other`。一方可以是 agent 自己目录里
  /// 不在任何存放位置里的那一份（抽屉差异表里的那一行，issue #153）
  /// `at`：按下那一刻触发控件的位置——结果的提示小窗锚在这里，抽屉收起、行重排之后也还在原处
  onKeepThis: (kept: KeepSide, other: KeepSide, at: AnchorRect) => void;
  /// 正在为哪一行体检（点了「只留这份」、确认框还没出来）：那一行的键原位忙碌、不随悬停收起
  keepBusy?: string | null;
  /// 孤链行（原件已不在的失效链接，见 orphanRows.ts）。本页全部，筛选在这里做
  orphans: PlacedOrphan[];
  /// 点孤链格：清除这条链接
  onClearOrphan: (orphan: PlacedOrphan, targetId: string) => void;

  filterText: string;
  onFilterText: (text: string) => void;
  onClearFilter: () => void;
  /// 行悬停「打开 ↗」、空态 `在访达中显示 ↗`：在访达中显示
  onReveal: (path: string) => void;
  /// 右键「拷贝路径」
  onCopyPath: (path: string) => void;
  /// 页面头的 `存放位置`：进存放位置管理页（添加在那一页的 `+ 存放位置`；2026-09-30 产品负责人：
  /// 「添加原件位置会变成一个不常用的……放在管理原件位置的下一级页面就行」）
  onManageSources: (at: HTMLElement | null) => void;
  /// 页面头 `存放位置` 右边的键（`+ 从链接安装`，#624）
  headExtra?: ReactNode;
  /// bar 插槽（R4 的项目筛选片，见 Matrix）：原样传给 Matrix 的 `bar`
  bar?: ReactNode;
  /// 产品 id → 界面上的名字（合成列的列头点名读它的产品）；没给就用 id
  productName?: (id: string) => string;
  /// 已安装产品的品牌（同一品牌占几列时列头合组，`skillColumnGroups`）；没给就各列各自成列
  products?: ReadonlyArray<SkillProduct>;
  /// 新手提示条的插槽：bar 插槽下、表头上（放 `<NoticePanel mark={false} open flush>`，见 Matrix）
  hint?: ReactNode;

  selected: Set<string>;
  onSelectionChange: (next: Set<string>) => void;
  onCell: (ref: CellRef) => void;
  onBatch: (press: BatchPress) => void;
  onUndo: () => void;
  /// 此刻有没有可撤销的操作（菜单「撤销」亮不亮）
  canUndo: boolean;
  shortcuts: boolean;

  flash?: CellFlash;
  /// 批量写入进行中：按下的那一项（过了 0.3 秒门槛旁边出忙碌指示 + 一句）
  keyBusy?: { keyId: string; label: string } | null;
  /// 点格之后真要等的（拆开）：过了 0.3 秒门槛被点那一格下方出忙碌指示 + 一句
  cellBusy?: { rowKey: string; columnId: string; label: string } | null;
  cellNotice?: CellNotice | null;
  onDismissCellNotice?: () => void;
  rowToast?: { rowKey: string; at?: AnchorRect; node: ReactNode } | null;
  keyToast?: { keyId: string; node: ReactNode } | null;
  /// 单格成功：浮在被点那一格正下方
  cellToast?: {
    id: number;
    rowKey: string;
    columnId: string;
    node: ReactNode;
    coach?: CellCoach;
  } | null;
  /// 拉开这一行的抽屉并滚到它（装完提示的「去处理」，issue #111）：`nonce` 变了才再拉一次
  reveal?: { key: string; nonce: number } | null;
  onRevealed?: () => void;
  /// 常显在这一行、紧跟名字与记号的键（有更新：`更新`）；同名行悬停才出的 `只留这份` 仍排在它后面
  rowAction?: (row: SkillRow, path: string) => ReactNode;
  /// 右键菜单里再加的项（有更新：`更新`），排在「展开详情」之后、其余项之前
  rowMenu?: (row: SkillRow, path: string) => ContextMenuItem[];
  /// 抽屉的末行（有更新：`有新版本 · 看改动 ↗`；来自哪个仓库写在上一行，#692）
  rowDrawerEnd?: (row: SkillRow, path: string) => ReactNode;
  /// 修改生效范围（#498，同 MCP）：生效范围格悬停出的 `修改`、右键 `修改生效范围…`；`trigger` 是那一格。
  /// 同名几份的行不出（先用「只留这份」处理）；不给就都不出
  onEditScope?: (row: SkillRow, trigger: HTMLElement) => void;
  /// 这一行哪儿都去不了时的原因（扫描时标在行上的 `scopeOff`：外置盘上的原件、还没有别的生效范围，#498 第 9 节第 4 条）：
  /// `修改` 禁用、悬停与按下即说，右键那一项灰着
  scopeOff?: (row: SkillRow) => string | undefined;
}

/// 提示框里的动词：格子只写「动词 · 快捷键」，动词带方向（`加到 Claude Code` / `从 Claude Code 移除`）——
/// 「开启 Claude Code」会读成操作应用本身（DESIGN 冲突表）。原件格先说原件在这里、再给删除
/// （`原件在 Claude Code 中 · 删除…`，#274：只写「删除原件…」时和旁边 ● 的「从 Claude Code 移除」分不开）；
/// `…` 表示还要确认一步
const verbOf = (state: CellState, agent: string): string | undefined =>
  state === "own"
    ? t("skills.verb.removeOriginal", { agent })
    : state === "linked" || state === "linkedVia"
      ? t("skills.verb.removeFrom", { agent })
      : state === "missing"
        ? t("skills.verb.addTo", { agent })
        : state === "broken"
          ? t("skills.verb.broken")
          : state === "readOnly"
            ? t("skills.verb.readOnly", { agent })
            : state === "wholeLinked"
              ? t("skills.verb.wholeLinked", { agent })
              : undefined;

/// 按 agent 那一项的提示框：动词 + 数量 + 受影响的名字（前 5 个 +「等 N 个」）；原件、无法写入的注明不受影响
export function affectedTip(
  head: string,
  names: string[],
  notes: { names: string[]; why: string }[] = [],
  /// 「所有 agent」那一项：同一个名字可能改好几处，写总处数
  places?: number,
): ReactNode {
  // 名字列出前 5 个；只有被截掉时才补数量（数量与名字并排是重复）
  const list = (xs: string[]) => {
    const shown = listText(xs.slice(0, 5));
    return xs.length > 5 ? tn("skills.affected.more", xs.length, { names: shown }) : shown;
  };
  return (
    <>
      <div>
        {places !== undefined
          ? t("skills.affected.linePlaces", { head, list: list(names), places })
          : t("skills.affected.line", { head, list: list(names) })}
      </div>
      {/* 不会被改的：一类一行，写清楚为什么跳过（原因说清是哪个 agent） */}
      {notes
        .filter((n) => n.names.length > 0)
        .map((n) => (
          <div key={n.why}>{t("skills.affected.skip", { list: list(n.names), why: n.why })}</div>
        ))}
    </>
  );
}

export default function DomainView(props: DomainViewProps) {
  const { overview, view, rows: visible, stateOf } = props;
  // 位置列一直在（R7，2026-09-30）；`multi` 只管「不止一个位置」时才有的说法与 ⊘ 空格
  const multi = view.places.size > 1;

  const sourceOf = (id: string) => overview.sources.find((s) => s.id === id);
  const labelOf = (id: string) => sourceOf(id)?.label ?? id;
  /// 原件完整路径：skill 自带；查不到时回退到「来源目录 + 名字」
  const pathOf = (row: SkillRow) => {
    const source = sourceOf(row.sourceId);
    return (
      source?.skills.find((k) => k.name === row.skill)?.path ??
      `${source?.path ?? row.sourceId}/${row.skill}`
    );
  };

  // 同名：同一个位置里同一个 skill 名出现在不止一个来源下＝有几份原件（两个位置各装一份不算同名）
  const dupKey = (row: SkillRow) => `${row.domainKey}|${row.skill}`;
  const copies = new Map<string, SkillRow[]>();
  for (const row of view.rows) {
    if (props.hiddenRows.has(skillRowKey(row))) continue;
    const list = copies.get(dupKey(row));
    if (list) list.push(row);
    else copies.set(dupKey(row), [row]);
  }

  /// 这一行在这一列的格此刻的状态；这一行的位置里没有这个 agent、或没有这一格时为 null
  const stateAt = (row: SkillRow, column: SkillsView["columns"][number]): CellState | null => {
    const ref = refAt(row, column);
    if (ref === null) return null;
    const cell = row.cells.find((c) => c.targetId === ref.targetId)!;
    return stateOf(ref, cell.state);
  };

  // ---- 列：通道条表头，第三层是这个 agent 下已加上的格数（软链接与原件都算），与 `名称 N` 同一范围
  // （随当前筛选，DESIGN「计数口径」） ----
  // 目录还不存在（虚线图标）：这一列什么都读不到（自己的文件夹都没有、也没从别处读到，#522）
  const groups = skillColumnGroups(view.columns, props.products ?? []);
  const columns = view.columns.map((target) => {
    const n = visible.filter((row) => {
      if (props.hiddenRows.has(skillRowKey(row))) return false;
      const s = stateAt(row, target);
      return s === "linked" || s === "own" || s === "linkedVia";
    }).length;
    return {
      id: target.id,
      agentId: target.agentId,
      name: target.label,
      ...groups.get(target.id),
      count: n,
      tip: tn("skills.column.added", n, { agent: target.label }),
      reads: columnReads(
        target,
        props.productName ?? ((id) => id),
        (key) => view.places.get(key) ?? key,
      ),
      missing: columnUnreadable(target, view.rows),
    };
  });

  // ---- 来源名：同名来源用路径里能区分它们的那一级（与确认框同一个起名函数） ----
  const namedIds = [...new Set(view.rows.map((row) => row.sourceId))];
  const names = originNames(namedIds, overview.sources);
  const nameOf = (id: string) => names.get(id) ?? { name: labelOf(id), seg: "" };
  const originOf = (id: string) => originText(nameOf(id));
  // 存放位置列（#503）：同名的写三段（#484，`来源名 · keep tail`，格子里放不下先截 tail），不同名的就是来源名。
  // 同名按这一行所在的生效范围成组（#576，同存放位置页的 `sourceNames`）：同一生效范围里同一应用有两处以上才补
  // 区分片段，别的范围里只订了一处的就写 `WeiboAP`。区分片段就是这一行自己的生效范围（`通用仓库 · CardBox` 在
  // CardBox 那一行）时只写来源名：生效范围列已写着，不重复（画板 v2）；完整路径照旧在提示框里。列宽按这一页全部行
  // （所有生效范围的行）的名字量，切范围不跳
  const partsIn = scopedOriginParts(
    overview.domains.map((d) => ({ key: d.key, ids: d.rows.map((r) => r.sourceId) })),
    overview.sources,
  );
  const locationIn = (id: string, domainKey: string): LocationName => {
    const p = partsIn(domainKey, id);
    if (!p || p.keep === "") return { label: p?.name ?? labelOf(id) };
    const own =
      p.scope !== undefined &&
      ("user" in p.scope ? domainKey === GLOBAL_KEY : domainKey === `project:${p.scope.project}`);
    return own
      ? { label: p.name }
      : {
          label: `${p.name} · ${p.keep}${p.tail}`,
          parts: { name: p.name, keep: p.keep, tail: p.tail },
        };
  };
  const locationOf = (row: SkillRow) => locationIn(row.sourceId, row.domainKey);
  const locationNames = [
    ...view.rows.map(locationOf),
    ...overview.domains.flatMap((d) => d.rows.map((row) => locationIn(row.sourceId, d.key))),
  ];

  /// 同名占位（⊘）的那一格被表格里哪一行的来源占着：同名的另一份在这一列是加上的那一份
  const occupantAt = (row: SkillRow, column: SkillsView["columns"][number]): string | undefined => {
    const holder = (copies.get(dupKey(row)) ?? []).find(
      (r) =>
        r.sourceId !== row.sourceId &&
        ["linked", "linkedVia", "own"].includes(stateAt(r, column) ?? ""),
    );
    return holder ? originOf(holder.sourceId) : undefined;
  };

  /// 一个文件夹在提示框里叫什么（#487：`直接读 Claude Code 中的原件`、`经 Claude Code 中的链接读到`）：通用仓库（`~/.agents`、
  /// 项目里的 `.agents`）说 `通用仓库（.agents）`，别的存放位置说它的名字，只是某个 agent 的文件夹（里面只有链接，不成
  /// 存放位置）说那个 agent，都认不出就写路径
  const folderName = (dir: string): string => {
    const source = overview.sources.find((s) => s.path === dir);
    const store =
      source?.kind.type === "universal" ||
      source?.kind.type === "projectStore" ||
      (!source && /[\\/]\.agents[\\/]skills$/.test(dir));
    if (store) return t("skills.place.store");
    if (source) return source.label;
    const target = overview.domains.flatMap((d) => d.targets).find((x) => x.path === dir);
    if (target) return (props.productName ?? ((id) => id))(target.scope.harnessId);
    return displayPath(dir);
  };
  /// 提示框第二行的路径：原件在哪（原件格），或 `软链接，指向` + 原件（软链接格）
  const pathLine = (path: string, linksTo: boolean) =>
    linksTo
      ? {
          node: tRich("skills.cellTip.linksTo", {
            path: (
              <Mono path inherit>
                {path}
              </Mono>
            ),
          }),
          text: t("skills.cellTip.linksTo", { path: displayPath(path) }),
        }
      : {
          node: (
            <Mono path inherit>
              {path}
            </Mono>
          ),
          text: displayPath(path),
        };
  /// 原件格与软链接格的提示框（#487，画板「格子悬停」）：第一行动词——原件就在这一列自己的文件夹里（`原件在 Claude Code 中 · 删除…`），
  /// 或它直接读别处的原件（`直接读 Claude Code 中的原件 · 删除…`）；原件在通用仓库（`~/.agents/skills`，也是 Kimi 桌面版
  /// 这类列自己的文件夹）一律 `直接读通用仓库（.agents）中的原件`；它读的另一个文件夹是它自己的（Amp 的 `~/.config/amp/skills`）
  /// 照旧 `原件在 Amp 中`。这一列的链接是重复的时说它也从哪读到；经别的文件夹里的链接读到的说经谁。移除会让别的 agent
  /// 一起失去它（core `Cell.unlinkLoses`）时动词带 `…`：还要确认一步；原件格同理，删了有别的 agent 会失去它
  /// （core `Cell.deleteAsks`，#481）才带 `…`。第二行路径。
  /// 格子此刻画的不是扫描到的状态（乐观更新中）时只给动词
  const ownOrLinkTip = (
    cell: Cell,
    state: CellState,
    target: Target,
    row: SkillRow,
    agent: string,
  ): { tip: string; tipPath?: { node: ReactNode; text: string } } | null => {
    const scanned = cell.state === state;
    const via = scanned && cell.via ? folderName(cell.via) : null;
    const confirm = scanned && (cell.unlinkLoses?.length ?? 0) > 0;
    if (state === "own") {
      const kind = sourceOf(row.sourceId)?.kind;
      const store = kind?.type === "universal" || kind?.type === "projectStore";
      const mine = kind?.type === "harnessGlobal" && kind.harnessId === target.scope.harnessId;
      // 删了没有别的 agent 会失去它（core `Cell.deleteAsks`，#481）：直接删、不再确认，动词不带 `…`
      const now = scanned && cell.deleteAsks !== true;
      return {
        tip: store
          ? t(now ? "skills.verb.readsOriginalNow" : "skills.verb.readsOriginal", {
              owner: t("skills.place.store"),
            })
          : via && !mine
            ? t(now ? "skills.verb.readsOriginalNow" : "skills.verb.readsOriginal", { owner: via })
            : t(now ? "skills.verb.removeOriginalNow" : "skills.verb.removeOriginal", { agent }),
        tipPath: scanned ? pathLine(pathOf(row), false) : undefined,
      };
    }
    const linksTo = scanned && cell.pointsTo ? pathLine(cell.pointsTo, true) : undefined;
    if (state === "linked")
      return {
        tip: via
          ? t(confirm ? "skills.verb.removeRedundantConfirm" : "skills.verb.removeRedundant", {
              agent,
              owner: via,
            })
          : t(confirm ? "skills.verb.removeFromConfirm" : "skills.verb.removeFrom", { agent }),
        tipPath: linksTo,
      };
    if (state === "linkedVia")
      return {
        tip: t(confirm ? "skills.cellTip.linkedViaConfirm" : "skills.cellTip.linkedVia", {
          owner: via ?? agent,
        }),
        tipPath: linksTo,
      };
    return null;
  };

  /// 多位置时这一行的位置里没有这一列的 agent：画 ⊘、悬停与按下说原因（与写不进去的格子同一个样子，2026-09-27）；
  /// 位置里有这个 agent、只是这一行没有格的，照旧短横
  const placeGap = (
    domainKey: string,
    column: SkillsView["columns"][number],
  ): MatrixCellView | null =>
    multi && !column.targets.has(domainKey)
      ? {
          dot: "blocked",
          clickable: false,
          tip: t(
            domainKey === GLOBAL_KEY ? "skills.placeGap.tipUser" : "skills.placeGap.tipProject",
            {
              agent: column.label,
            },
          ),
        }
      : null;

  /// 被点的那一格在哪一列（#494）：写的一方按目标所在的列记提示条、失败原因、忙碌（`skillCellKey`），`全部` 下画进
  /// 几列的那一格要落回被点的那一列；没点过的（撤销重放）照 `placedColumn` 落
  const clicked = useRef(new Map<string, string>());
  const domainOfRow = (rowKey: string) =>
    view.rows.find((r) => skillRowKey(r) === rowKey)?.domainKey ??
    props.orphans.find((o) => o.key === rowKey)?.domainKey;
  const placed = <T extends { rowKey: string; columnId: string }>(
    cell: T | null | undefined,
  ): T | null | undefined => {
    if (!cell) return cell;
    const columnId = placedColumn(
      view,
      domainOfRow(cell.rowKey),
      cell.columnId,
      clicked.current.get(cellKey(cell.rowKey, cell.columnId)),
    );
    return columnId === cell.columnId ? cell : { ...cell, columnId };
  };

  /// 刚写入的那几格（`flash`，按目标所在的那一列记）：`全部` 下同一处画进几列的（#494），另几格一起闪
  const withTwins = (flash: CellFlash | undefined): CellFlash | undefined => {
    if (!flash) return flash;
    const pairs = view.columns.flatMap((column) =>
      [...(column.spread ?? [])].flatMap((domainKey) => {
        const home = columnOfTarget(column.targets.get(domainKey)!.id);
        return home === column.id ? [] : [{ domainKey, home, twin: column.id }];
      }),
    );
    if (pairs.length === 0) return flash;
    const to = { ...flash.to };
    for (const row of view.rows)
      for (const pair of pairs) {
        if (row.domainKey !== pair.domainKey) continue;
        const dot = flash.to[cellKey(skillRowKey(row), pair.home)];
        if (dot !== undefined) to[cellKey(skillRowKey(row), pair.twin)] = dot;
      }
    return { ...flash, to };
  };

  // ---- 行：这一页的全部行都成行（名称列按全部行量宽，#482 筛选时列不跳），表里只画筛得出的 ----
  const toMatrixRow = (row: SkillRow): MatrixRowView => {
    const key = skillRowKey(row);
    const cells: Record<string, MatrixCellView | null> = {};
    for (const column of view.columns) {
      const ref = refAt(row, column);
      if (ref === null) {
        cells[column.id] = placeGap(row.domainKey, column);
        continue;
      }
      const target = column.targets.get(row.domainKey)!;
      const cell = row.cells.find((c) => c.targetId === ref.targetId)!;
      const state = stateOf(ref, cell.state);
      // `全部` 下画进几列的那一格（#494：项目里 Trae 与 Trae CN 读同一个 `.trae/skills`）：几格指同一处、一起变，
      // 动词点名读它的几家（`从 Trae、Trae CN 移除`），第二行说为什么一起变；只装了一家时就是这一列的产品
      const spread = column.spread?.has(row.domainKey) === true;
      const sharedBy =
        spread && (target.readers?.length ?? 0) >= 2
          ? listText(target.readers!.map(props.productName ?? ((id) => id)))
          : null;
      const agent = sharedBy ?? (spread ? column.label : target.label);
      const shown = viewOf({ ...cell, state }, target, agent, row.skill);
      const verb = verbOf(state, agent);
      const known = ownOrLinkTip(cell, state, target, row, agent);
      const sharedNote =
        sharedBy !== null && target.scope.type === "project"
          ? t("skills.cellTip.sharedFolder", {
              products: sharedBy,
              path: relativeTo(target.scope.project, target.path),
            })
          : undefined;
      cells[column.id] = {
        dot: shown.dot,
        clickable: verb !== undefined,
        tip:
          known?.tip ??
          verb ??
          blockedTipOf(state, agent, row.skill, shown.reason ?? "", occupantAt(row, column)),
        tipPath: known?.tipPath,
        tipDetail: known?.tipPath ? undefined : sharedNote,
      };
    }
    const dup = copies.get(dupKey(row)) ?? [];
    const other = dup.length === 2 ? dup.find((r) => r.sourceId !== row.sourceId) : undefined;
    const readout = props.dupReadout.get(key) || undefined;
    // 抽屉里那段话与几颗 `只留X那份`（画板「skill 同名两份」1A）：同名的几份与表格同序；
    // agent 自己目录里不在任何存放位置里的同名那一份（某一格「那里已有同名的」，issue #153）也接在后面
    const sides: KeepSide[] = [
      ...dup.map((r) => ({ row: r })),
      ...agentCopiesOf(view, row, props.hiddenRows).map((c) => ({ copy: c })),
    ];
    const table =
      sides.length > 1
        ? skillDiffTable(
            sides.map((side) =>
              "row" in side
                ? {
                    id: skillRowKey(side.row),
                    place: originOf(side.row.sourceId),
                    path: pathOf(side.row),
                  }
                : agentCopyRow(side.copy),
            ),
          )
        : null;
    // 推荐的那一份按不了（要挪走的在应用包里）时不推荐：行上不挂 `推荐保留`，抽屉里没有墨键
    const rawAdvice = dup.length > 1 ? props.dupAdvice?.get(key) : undefined;
    const advice = rawAdvice && adviceHolds(table, rawAdvice.keep) ? rawAdvice : undefined;
    const otherReadout = other ? props.dupReadout.get(skillRowKey(other)) || undefined : undefined;
    const path = pathOf(row);
    // 要删的那一份在应用包里：`只留这份` 按不了，提前说（不等删了再失败）
    const keepBlocked = other === undefined ? null : keepBlockedReason(pathOf(other));
    const description = sourceOf(row.sourceId)?.skills.find(
      (k) => k.name === row.skill,
    )?.description;
    // 修改生效范围（#498）：同名几份的行不出——同一个生效范围里只能用上一份，先「只留这份」
    const editScope =
      props.onEditScope !== undefined && dup.length <= 1
        ? (trigger: HTMLElement) => props.onEditScope?.(row, trigger)
        : undefined;
    return {
      key,
      name: row.skill,
      place: view.places.get(row.domainKey),
      // 生效范围格：悬停这一行时值后面跟 `修改`（同 MCP），按下出确认框（只有移过去，提示框「移到别的生效范围」）
      placeAction: editScope
        ? {
            label: t("mcp.scope.editKey"),
            tip: t("mcp.scope.editTip"),
            onOpen: editScope,
            blocked: () => props.scopeOff?.(row),
          }
        : undefined,
      origin: {
        id: row.sourceId,
        ...locationOf(row),
        path: sourceOf(row.sourceId)?.path ?? row.sourceId,
      },
      // 存放位置格悬停出的 `打开 ↗`（#576）：在访达中显示这一份 skill 的文件夹
      reveal: { path, onReveal: () => props.onReveal(path) },
      cells,
      // 判断用的读数不越过面板右沿：进 ×2 的提示框，两份同时列出（DESIGN「表格 = 面板」）。
      // ×2 是名字后的纯文字记号，排在拉手之前；点它拉开抽屉，`只留这份` 在抽屉里
      // 记号的先后：名字、×2、推荐保留（有更新的键在记号之后，见 alwaysAction）
      mark: joinMarks(
        dup.length > 1 ? (
          <span onMouseEnter={() => props.onDupHover(row)} onFocus={() => props.onDupHover(row)}>
            <Tag
              tone="count"
              label={tn("skills.dup.label", dup.length)}
              tip={
                other === undefined ? undefined : (
                  <>
                    <div>{t("skills.dup.thisReadout", { readout: readout ?? "…" })}</div>
                    <div>
                      {t("skills.dup.otherReadout", {
                        origin: originOf(other.sourceId),
                        readout: otherReadout ?? "…",
                      })}
                    </div>
                  </>
                )
              }
            >
              ×{dup.length}
            </Tag>
          </span>
        ) : undefined,
        advice?.keep === key ? (
          <Tag tone="weak" tip={advice.reason}>
            {t("skills.dup.recommended")}
          </Tag>
        ) : undefined,
      ),
      dupGroup: dup.length > 1 ? dupKey(row) : undefined,
      alwaysAction: props.rowAction?.(row, path),
      // 推荐保留的那一行：悬停就出 `只留这份`，不用先拉开抽屉（点下去照旧先确认、写出两份路径）
      hoverAction:
        advice?.keep === key && other !== undefined ? (
          <KeepKey
            onKeep={(at) => props.onKeepThis({ row }, { row: other }, at)}
            label={t("skills.dup.keepLabel", {
              origin: originOf(row.sourceId),
              skill: row.skill,
            })}
            busy={props.keepBusy === key}
            disabledReason={keepBlocked ?? undefined}
          />
        ) : undefined,
      // 点名字 / ×2 / 拉手拉开抽屉：描述 ｜ 改于 … · N 个文件（#576：存放位置名在表格的列，完整路径在存放位置格与
      // `打开 ↗` 的提示框、右键可拷贝，抽屉里不再写；读不到描述不写那一行）；同名行的第二行换成一段话（几处各有一份、
      // 哪里不一样、推荐留哪份与为什么）+ 并排的 `只留X那份`（名称格里不放键，名字不被挤成省略号）。
      // 各份的路径不进这段话：表格里每一份各是一行，路径在那一行的存放位置格里，确认框也写出两份路径
      detail: (
        <SkillDetail
          description={description}
          from={overview.installedFrom?.[path]}
          onFromRepo={props.onFromRepo}
          readout={table === null ? readout : undefined}
          onShow={() => props.onDupHover(row)}
          copies={
            table === null ? undefined : (
              <SkillDupChoice
                choice={skillDupChoice(
                  row.skill,
                  table,
                  table.rows.map((r) => props.dupInfo?.get(r.id)),
                  advice,
                )}
                keepBusy={props.keepBusy ?? null}
                onKeep={(id, at) => {
                  const kept = sides.find((side) => keepSideKey(side) === id);
                  const otherId = table.rows.find((r) => r.id === id)?.otherId;
                  const theOther = sides.find((side) => keepSideKey(side) === otherId);
                  if (kept && theOther) props.onKeepThis(kept, theOther, at);
                }}
              />
            )
          }
          end={props.rowDrawerEnd?.(row, path)}
        />
      ),
      // 右键菜单：在访达中显示原件（＝`打开 ↗`）、拷贝路径（＝展开区里可选中的路径）、
      // 只留这份…（只在同名行，走同一个锚定确认）
      menu: (el) => [
        ...(props.rowMenu?.(row, path) ?? []),
        // 修改生效范围…（＝生效范围格的 `修改`，键盘也够得着）
        ...(editScope
          ? [
              {
                label: t("mcp.scope.menuEdit"),
                // 已知哪儿都去不了：灰着（原因在生效范围格那颗禁用的 `修改` 上）
                disabled: props.scopeOff?.(row) !== undefined,
                run: () => editScope(el.querySelector<HTMLElement>(".mx-row__place") ?? el),
              },
            ]
          : []),
        { label: t("skills.menu.reveal"), run: () => props.onReveal(path) },
        { label: t("skills.menu.copyPath"), run: () => props.onCopyPath(path) },
        "separator",
        ...(other !== undefined && props.keepBusy !== key && keepBlocked === null
          ? [
              {
                label: t("skills.menu.keepThis"),
                run: () => {
                  const r = el.getBoundingClientRect();
                  const n = el.querySelector(".mx-row__name")?.getBoundingClientRect() ?? r;
                  props.onKeepThis(
                    { row },
                    { row: other },
                    {
                      top: r.top,
                      left: n.left,
                      right: n.right,
                      bottom: r.bottom,
                    },
                  );
                },
              },
            ]
          : []),
      ],
    };
  };
  const shownKeys = new Set(visible.map(skillRowKey));
  const pageRows = view.rows
    .filter((row) => !props.hiddenRows.has(skillRowKey(row)))
    .map(toMatrixRow);
  const matrixRows = pageRows.filter((row) => shownKeys.has(row.key));

  // ---- 孤链行：名字 + 存放位置「不在了」，有孤链的格虚线环、点一下清除；勾不动 ----
  // 没有真实来源可比对（伪来源 ORPHAN_ORIGIN 不是搜得到的来源名），筛选只按名字命中
  for (const orphan of props.orphans) {
    const cells: Record<string, MatrixCellView | null> = {};
    for (const column of view.columns) {
      const link = orphanLinkIn(orphan.links, orphan.domainKey, column);
      cells[column.id] = link
        ? { dot: "broken", clickable: true, tip: orphanTip() }
        : placeGap(orphan.domainKey, column);
    }
    const orphanRow: MatrixRowView = {
      key: orphan.key,
      name: orphan.skill,
      place: view.places.get(orphan.domainKey),
      // 存放位置列写 `不在了`，提示框里是软链接原来指向的路径（#503）
      origin: { id: orphan.key, label: orphanOrigin(), path: orphan.pointedTo },
      cells,
      selectDisabledReason: orphanSelectReason(),
      // 抽屉里 `存放位置` + 软链接原来指向的路径（`不在了` 已在列里）
      detail: (
        <div className="mx-kv">
          <span className="mx-kv__key">{t("skills.detail.origin")}</span>
          <span className="mx-kv__value mx-kv__value--path">
            <Mono path>{orphan.pointedTo}</Mono>
          </span>
        </div>
      ),
    };
    pageRows.push(orphanRow);
    if (matchesFilter(props.filterText, orphan.skill, null)) matrixRows.push(orphanRow);
  }

  // ---- 选择行（D4）：已选的 × 每个 agent 一点 ----
  const chosen = visible.filter(
    (row) => props.selected.has(skillRowKey(row)) && !props.hiddenRows.has(skillRowKey(row)),
  );
  // 每个 agent 列正下方一点：● ＝选中的在这里（按能改的格算）全都有，否则 ○；
  // 点 ○ 补齐缺的，点 ● 全部移除。原件、受阻（无法写入、同名占位）的格不计入（DESIGN「选择行」）
  const columnChecks: Record<string, ColumnCheck> = {};
  const enabledPresses: {
    add: CellRef[];
    remove: CellRef[];
    checked: boolean;
    agent: { id: string; name: string };
  }[] = [];
  for (const target of view.columns) {
    // 各行按自己位置的格算（`全部` 下选中的行可以分属几个位置）
    const { linked, missing, own, via, blocked, targets } = columnPress(chosen, target, stateOf);
    const checked = missing.length === 0 && linked.length > 0;
    const notes = [
      { names: own, why: t("skills.batch.own", { agent: target.label }) },
      { names: via, why: t("skills.batch.via", { agent: target.label }) },
      { names: blocked, why: t("skills.batch.blocked", { agent: target.label }) },
    ];
    const disabledReason =
      targets.length > 0 && targets.every((t) => t.linkedWholeTo !== null)
        ? t("skills.batch.wholeLinked", { agent: target.label })
        : linked.length + missing.length > 0
          ? undefined
          : own.length > 0 && via.length === 0 && blocked.length === 0
            ? t("skills.batch.allOriginals")
            : t("skills.batch.noneAddable", { agent: target.label });
    if (disabledReason === undefined)
      enabledPresses.push({
        add: missing,
        remove: linked,
        checked,
        agent: { id: target.agentId, name: target.label },
      });
    columnChecks[target.id] = {
      checked,
      label: checked
        ? t("skills.batch.removeChosen", { agent: target.label })
        : t("skills.batch.addChosen", { agent: target.label }),
      tip: checked
        ? affectedTip(
            t("skills.verb.removeFrom", { agent: target.label }),
            linked.map((c) => c.skill),
            notes,
          )
        : affectedTip(
            t("skills.verb.addTo", { agent: target.label }),
            missing.map((c) => c.skill),
            notes,
          ),
      disabledReason,
      onToggle: () =>
        props.onBatch(
          checked
            ? { keyId: target.id, op: "unlink", cells: linked, reversible: true }
            : { keyId: target.id, op: "link", cells: missing, reversible: linked.length === 0 },
        ),
    };
  }
  // 「所有 agent」：每个能改的 agent 都全有才打勾；点空框全部加上，点打勾全部移除
  const allChecked = enabledPresses.length > 0 && enabledPresses.every((p) => p.checked);
  const allAdd = enabledPresses.flatMap((p) => p.add);
  const allRemove = enabledPresses.flatMap((p) => p.remove);
  const uniqNames = (cells: CellRef[]) => [...new Set(cells.map((c) => c.skill))];
  // 读屏名与提示框只写这一下真会改到的 agent（都写不进去的那家不写，它的原因在那一列的点上）；没有能改的时写全部列。
  // 键上只写 `全部加上` / `全部移除`（#622），看不出是哪几家，靠它们补上
  const keyAgents = (
    enabledPresses.length > 0
      ? enabledPresses.map((p) => p.agent)
      : view.columns.map((c) => ({ id: c.agentId, name: c.label }))
  ).filter((a, i, all) => all.findIndex((b) => b.id === a.id) === i);
  const agentNames = listText(keyAgents.map((a) => a.name));
  const allAgents: ColumnCheck = {
    checked: allChecked,
    label: allChecked
      ? t("skills.verb.removeFrom", { agent: agentNames })
      : t("skills.verb.addTo", { agent: agentNames }),
    keyFace: allChecked ? t("skills.batch.faceAllRemove") : t("skills.batch.faceAllAdd"),
    tip: allChecked
      ? affectedTip(
          t("skills.verb.removeFrom", { agent: agentNames }),
          uniqNames(allRemove),
          [],
          allRemove.length,
        )
      : affectedTip(
          t("skills.verb.addTo", { agent: agentNames }),
          uniqNames(allAdd),
          [],
          allAdd.length,
        ),
    disabledReason: enabledPresses.length === 0 ? t("skills.batch.noneToChange") : undefined,
    onToggle: () =>
      props.onBatch(
        allChecked
          ? { keyId: "all", op: "unlink", cells: allRemove, reversible: true }
          : { keyId: "all", op: "link", cells: allAdd, reversible: allRemove.length === 0 },
      ),
  };

  // ---- 空态（DESIGN「位置页 › 空态」）：说现状，一个 skill 都没有时带 `前往发现`（常驻，#612） ----
  const noAgentDirs =
    view.columns.length === 0 ||
    view.columns.every((c) => [...c.targets.values()].every((t) => !t.exists));
  const query = props.filterText.trim();
  // 这个范围里真的一个 skill 都没有（按筛选前的行算，要消失的行不算）：只有这时才说「还没有」、不画表头、带 `前往发现`。
  // 来源、`只看这些` 把行筛空时（例如选了来源 A 再点更新提示条的 `只看这些`）skill 是有的，照旧画表头
  const noSkills = view.rows.every((row) => props.hiddenRows.has(skillRowKey(row)));
  // 一句说位置（`本机还没有 skill`），有没有 agent 目录都一样，只差插图；不画表头（#612），所以查了哪些文件夹
  // 放悬停：有 agent 目录时列出查找过的，一个都没有时列出装第一个时会自动创建的（#274）
  const targets = view.columns.flatMap((c) => [...c.targets.values()]);
  const emptyTip = noAgentDirs
    ? { title: t("skills.empty.autoCreateTip"), folders: foldersOf(targets) }
    : { title: t("hints.firstScan.searched"), folders: foldersOf(targets.filter((x) => x.exists)) };
  const empty =
    query !== "" ? (
      <TableEmpty
        text={t("skills.empty.filtered", { query })}
        action={{ label: t("skills.empty.clearFilter"), onClick: props.onClearFilter }}
      />
    ) : !noSkills ? (
      <TableEmpty text={t("skills.empty.none")} art="emptyFolder" />
    ) : (
      <TableEmpty
        text={props.emptyText}
        tip={
          emptyTip.folders.length > 0 ? (
            <FolderTip title={emptyTip.title} folders={emptyTip.folders} />
          ) : undefined
        }
        action={
          props.onDiscover
            ? { label: t("skills.empty.goDiscover"), onClick: props.onDiscover }
            : undefined
        }
        art={noAgentDirs ? "noDirs" : "emptyFolder"}
        bare
      />
    );

  return (
    <Matrix
      columns={columns}
      rows={matrixRows}
      pageRows={pageRows}
      placeLabel={view.places.size > 0 ? t("skills.table.place") : undefined}
      // 生效范围列按所有生效范围里最长的名字定宽（#494），切范围时不跳
      placeNames={[...placeNames(props.overview.domains).values()]}
      // 存放位置列在生效范围后（#503），按这一页所有生效范围里的存放位置名定宽
      locationLabel={sourceNoun("skills")}
      locationNames={locationNames}
      bar={props.bar}
      hint={props.hint}
      bareEmpty={query === "" && noSkills}
      nameLabel={t("skills.table.name")}
      nameTip={multi ? t("skills.table.nameTipMulti") : t("skills.table.nameTipSingle")}
      // 只数真实的 skill 行，孤链行不算（#421）；与新手提示条同一个函数，随当前筛选
      nameCount={skillCount(visible, props.hiddenRows)}
      dotWords="skill"
      filterText={props.filterText}
      onFilterText={props.onFilterText}
      reveal={props.reveal}
      onRevealed={props.onRevealed}
      headActions={
        <>
          <SourceKeys onManage={props.onManageSources} />
          {props.headExtra}
        </>
      }
      selected={props.selected}
      onSelectionChange={props.onSelectionChange}
      allAgents={allAgents}
      columnChecks={columnChecks}
      onCell={(rowKey, columnId) => {
        // 列 id 是 agent；落到这一行自己位置里那个 agent 的目标上
        const row = view.rows.find((r) => skillRowKey(r) === rowKey);
        const column = view.columns.find((c) => c.id === columnId);
        if (row && column) {
          const ref = refAt(row, column);
          if (ref) {
            clicked.current.set(skillCellKey(ref), columnId);
            props.onCell(ref);
          }
          return;
        }
        const orphan = props.orphans.find((o) => o.key === rowKey);
        const link = orphan && column && orphanLinkIn(orphan.links, orphan.domainKey, column);
        if (orphan && link) {
          clicked.current.set(cellKey(rowKey, columnOfTarget(link.targetId)), columnId);
          props.onClearOrphan(orphan, link.targetId);
        }
      }}
      onUndo={props.onUndo}
      canUndo={props.canUndo}
      shortcuts={props.shortcuts}
      empty={empty}
      flash={withTwins(props.flash)}
      cellNotice={placed(props.cellNotice)}
      onDismissCellNotice={props.onDismissCellNotice}
      rowToast={props.rowToast}
      keyToast={props.keyToast}
      cellToast={placed(props.cellToast)}
      keyBusy={props.keyBusy}
      cellBusy={placed(props.cellBusy)}
    />
  );
}

/// 表格里的空态：
/// - 筛选无结果不放图：表头下一句灰字（`Note`），句后 `清除筛选`（默认键紧凑，次要入口——筛选框内的 ✕ 是主入口）
/// - 其余是图 + 一句现状（`Empty`）。图按 DESIGN「图像」：没有 agent 目录 noDirs、其余 emptyFolder。
///   一个都没有时不画表头（`bare`，#612），图的上距同没有表格的空态；表头照画时图的上沿落在表头下——
///   上面已占页面头 + 表头 145，有来源筛选（emptyFolder 时一定有）再加一行到 171（`Empty above`）
/// `存放位置` 在页面头，不在这里重复
/// 表头下的空态上面已被占掉的高度：页面头 + 表头 145；有来源筛选时再加一行到 171
const ABOVE_TABLE = 145;
const ABOVE_TABLE_WITH_SOURCES = 171;

export function TableEmpty({
  text,
  hint,
  tip,
  action,
  art,
  bare = false,
}: {
  text: string;
  hint?: string;
  /// 停在那句话上的提示框（第二层：完整路径）
  tip?: ReactNode;
  action?: { label: string; onClick: () => void; leave?: boolean };
  art?: EmptyArt;
  /// 表头不画（Matrix `bareEmpty`，#612）：图的上距同没有表格的空态（LocationFrame），从页面头下量
  bare?: boolean;
}) {
  if (!art) {
    return (
      <div className="mx-note">
        <Note action={action}>{text}</Note>
      </div>
    );
  }
  return (
    <Empty
      description={
        tip ? (
          <Tooltip content={tip} fit="inline" focusable>
            <span>{text}</span>
          </Tooltip>
        ) : (
          text
        )
      }
      hint={hint}
      secondary={action}
      art={art}
      above={bare ? undefined : art === "noDirs" ? ABOVE_TABLE : ABOVE_TABLE_WITH_SOURCES}
    />
  );
}

/// 一组目标文件夹的完整路径（主目录写 `~`，去重、保序）：提示框里列出查找过的 / 会自动创建的文件夹
export const foldersOf = (targets: ReadonlyArray<{ path: string }>): string[] => [
  ...new Set(targets.map((x) => displayPath(x.path))),
];

/// 列文件夹的提示框（第二层，DESIGN「文案表达 › 说给谁」）：一行小标 + 完整路径（等宽，` · ` 隔开、可选中），
/// 新手提示条（`已查找的文件夹`）与没有 agent 文件夹的空态（`加上第一个 skill 时会自动创建`）共用
export function FolderTip({ title, folders }: { title: string; folders: readonly string[] }) {
  return (
    <>
      {title}
      <br />
      <Mono inherit>{folders.join(" · ")}</Mono>
    </>
  );
}

/// 同名行抽屉里的「只留这份」（两份的读数由抽屉拉开时去取，见 SkillDetail）
function KeepKey({
  onKeep,
  label,
  busy,
  disabledReason,
}: {
  onKeep: (at: AnchorRect) => void;
  label: string;
  /// 点过、正在体检：键锁住，过了 0.3 秒门槛原位换成忙碌指示 + 一句
  busy: boolean;
  /// 按不了的原因（另一份在应用包里）：键灰着，悬停与按下说原因
  disabledReason?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  if (disabledReason !== undefined)
    return (
      <Button size="compact" disabled disabledReason={disabledReason} ariaLabel={label}>
        {t("skills.dup.keepThis")}
      </Button>
    );
  return (
    <Tooltip content={t("skills.keep.tip")}>
      <span ref={ref}>
        <BusySlot busy={busy} label={t("skills.keep.busy")}>
          <Button
            size="compact"
            onClick={() => {
              if (busy) return;
              // 结果的提示小窗锚在被按下的这颗键上（确认框在窗口正中）
              const k = ref.current?.getBoundingClientRect();
              if (k) onKeep({ top: k.top, left: k.left, right: k.right, bottom: k.bottom });
            }}
            ariaLabel={label}
          >
            {t("skills.keep.label")}
          </Button>
        </BusySlot>
      </span>
    </Tooltip>
  );
}

/// 抽屉里的行详情（#313 R26，画板 v6「SKILLS 我的」；#576 画板 1D）：描述（不截断；读不到不写）｜ 来自 owner/repo › · 改于 … · N 个文件
/// （#692：认得来源的才有 `来自 …`；#703 起 GitHub 上的是整句键、推入合集页；同名行没有读数那一行，`来自 …` 单独一行）。
/// 存放位置名在表格的列里，完整路径在存放位置格与 `打开 ↗` 的提示框里、右键可拷贝，抽屉里不再写（#576：原来路径在
/// 单词中间折行、`打开 ↗` 单独一行，四块对不齐）。同名行的第二行换成一段话 + 几颗 `只留X那份`（`SkillDupChoice`）。
/// 拉开那一刻去取读数（同名时几份一起取，给 ×2 的提示框与那段话用）
function SkillDetail({
  description,
  from,
  onFromRepo,
  readout,
  onShow,
  copies,
  end,
}: {
  description?: string;
  /// 从哪里装的（#692 来源）；认不出没有
  from?: SkillFrom;
  /// 推入来源仓库的合集页（#703）
  onFromRepo?: (repo: string) => void;
  readout?: string;
  onShow: () => void;
  /// 同名行的那段话与键（`SkillDupChoice`）
  copies?: ReactNode;
  /// 末行（有更新）
  end?: ReactNode;
}) {
  useEffect(() => {
    onShow();
    // 只在展开时取一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      {description ? <div className="mx-detail__desc">{description}</div> : null}
      {from || readout ? (
        <div className="mx-detail__readout">
          {from ? <FromText from={from} onOpen={onFromRepo} /> : null}
          {from && readout ? " · " : null}
          {readout ?? null}
        </div>
      ) : null}
      {copies ?? null}
      {end ?? null}
    </>
  );
}

/// 抽屉里的 `来自 owner/repo ›`（#692；#703 起不出应用）：GitHub 上的是整句键（`SentenceKey`，同发现页节头 `全部 ›`），
/// 推入这个仓库的合集页（那一页顶上有 `在 GitHub 打开 ↗`），返回回到这一行；不在 GitHub 上的只写 `来自 …`，不能点。
/// GitHub 上的来源名前放作者头像（#708，同发现页的 `OwnerAvatar`），头像与名字不拆行
function FromText({ from, onOpen }: { from: SkillFrom; onOpen?: (repo: string) => void }) {
  const owner = fromOwner(from);
  const text =
    owner === null
      ? t("skills.detail.from", { repo: from.label })
      : tRich("skills.detail.from", {
          repo: (
            <span className="mx-detail__from">
              <span className="mx-detail__from-avatar">
                <OwnerAvatar owner={owner} />
              </span>
              {from.label}
            </span>
          ),
        });
  const repo = fromRepo(from);
  if (repo === null || onOpen === undefined) return <span>{text}</span>;
  return (
    <SentenceKey
      inline
      ariaLabel={t("skills.detail.fromName", { repo })}
      onClick={() => onOpen(repo)}
    >
      {/* 整句包一层：整句键是 flex 容器，头像插进句子后 `来自 ` 会自成一项、句尾空格被吃掉（CODING_STANDARDS） */}
      <span>{text}</span>
    </SentenceKey>
  );
}

/// 同名行抽屉里那一段（画板「skill 同名两份」1A，同 MCP「两处都有」）：一段话 + 并排的 `只留X那份`，推荐的那颗在前、
/// 是墨键。按下照旧：先体检（键原位忙碌）、再确认、结果带撤销；另一份在应用包里的那颗禁用并说原因
function SkillDupChoice({
  choice,
  keepBusy,
  onKeep,
}: {
  choice: ReturnType<typeof skillDupChoice>;
  /// 正在为哪一份体检（行键）
  keepBusy: string | null;
  onKeep: (rowId: string, at: AnchorRect) => void;
}) {
  return (
    <KeepChoice
      para={choice.para}
      keys={choice.keys.map((key) => ({
        ...key,
        tip: t("skills.keep.tip"),
        busy: { on: keepBusy === key.id, label: t("skills.keep.busy") },
      }))}
      onPress={onKeep}
    />
  );
}

/// 名字后的几个记号并排（`×2` `推荐保留`）；一个都没有时是 undefined（不占位）
function joinMarks(...marks: ReactNode[]): ReactNode {
  const present = marks.filter((m) => m !== undefined && m !== null && m !== false);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  return (
    <>
      {present.map((m, i) => (
        <span key={i}>{m}</span>
      ))}
    </>
  );
}
