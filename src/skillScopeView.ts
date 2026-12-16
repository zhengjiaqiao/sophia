/// Skills 修改生效范围（#498）弹窗的纯逻辑：选的去处 → 发给 core 的请求，core 的计划（`ScopeView`）→ 选中那一项名字后
/// 「!」与 git 记号的提示框、墨键、去处行的小字与提示框、同名清单、做完的提示条。名单（谁不能用）一律来自 core
/// （`availability_change`），这里只负责把它说成句子。不碰 api、不产 JSX，tests/skill-scope-view.test.ts 直接测。
///
/// 只有「移过去」、一个去处（2026-10-11 产品负责人）；不问给谁用：core 用现在用着它的 agent，目标里没有它们的 skill 文件夹的
/// 在「!」里说（`…将无法使用它，weibo_assistant 里没有它们的 skill 文件夹。`）

import { relativeTime } from "./dateText.ts";
import { listText, t, tn, type MessageKey } from "./i18n.ts";
import { displayPath } from "./pathText.ts";
import {
  NO_MARKS,
  SCOPE_USER,
  placeInSentence,
  type ScopeMarks,
  type ScopeNote,
} from "./scopeDialogView.ts";
import type {
  ScopeAgentReach,
  ScopeChanged,
  ScopeDestPlan,
  ScopeReplaced,
  ScopeRequest,
  ScopeSameName,
  ScopeView,
} from "./types.ts";

/// 发给 core 的请求：选了去处就是它，还没选（`null`）也照发一份，只为拿各去处名字后的小字（`options`）与整行能不能改。
/// `cleanup`：项目 → 用户级时同名清单里勾上的那几份的路径；`null`＝还没动过勾选，按 core 的默认
export function skillScopeRequest(
  row: { sourceId: string; skill: string; from: string },
  dest: string | null,
  cleanup: ReadonlyArray<string> | null,
): ScopeRequest {
  const base = { sourceId: row.sourceId, skill: row.skill, from: row.from, dest };
  return dest !== null && cleanup !== null ? { ...base, cleanup: [...cleanup] } : base;
}

/// 名字怎么写：范围名（同表格 `生效范围` 列，同名项目带短路径）、agent 名（产品名）、目标 id 是哪个产品（名单的原因用）、
/// 目标 id 的 agent 名（被替换的那一处在谁的文件夹里，#633）
export interface ScopeNames {
  place: (key: string) => string;
  agent: (reach: ScopeAgentReach) => string;
  product: (targetId: string) => string | undefined;
  label: (targetId: string) => string | undefined;
}

/// 名单「A 和 B」/「A、B 等 N 个 agent」：至多写两家，再多写「等 N 个」（同移除软链接的确认，#481）
function named(
  few: MessageKey,
  many: MessageKey,
  labels: ReadonlyArray<string>,
  params: Record<string, string> = {},
): string {
  return labels.length > 2
    ? tn(many, labels.length, { ...params, agents: listText(labels.slice(0, 2)) })
    : tn(few, labels.length, { ...params, agents: listText(labels, "and") });
}

/// 几个项目在句子里：至多两个写名字，多了「A、B 等 N 个项目」
export function placesText(names: ReadonlyArray<string>): string {
  return names.length > 2
    ? tn("skills.scope.placesMany", names.length, { places: listText(names.slice(0, 2)) })
    : listText(names);
}

/// 仓库在句子里的名字：仓库根的文件夹名
const repoName = (root: string) =>
  root
    .split(/[/\\]+/)
    .filter(Boolean)
    .pop() ?? root;

/// 「用户级已有…」/「sophia-site 里已有…」：用户级不加「里」；English 用户级写 `the User scope`
const atPlace = (key: string, names: ScopeNames) =>
  key === SCOPE_USER
    ? placeInSentence(key, names.place(key))
    : t("skills.scope.inPlace", { place: names.place(key) });

/// 会被替换的那几份（内容不同的同名 skill 与不是 skill 的占用者，#633）
const replacedOf = (d: ScopeDestPlan): ScopeReplaced[] =>
  d.conflict.type === "none" ? [] : d.conflict.replaced;
const differs = (d: ScopeDestPlan) => replacedOf(d).length > 0;
const replacedSkills = (d: ScopeDestPlan) => replacedOf(d).filter((r) => r.kind === "skill");
/// 会被替换的同名 skill 里最近一次修改（毫秒）；都读不到时为 null
const replacedModified = (d: ScopeDestPlan): number | null => {
  const times = replacedSkills(d).flatMap((r) => (r.modified === null ? [] : [r.modified]));
  return times.length === 0 ? null : Math.max(...times);
};
const trackedReplaced = (d: ScopeDestPlan) => replacedOf(d).some((r) => r.tracked);

/// 被替换的一处在谁那里：`Claude Code 的用户级文件夹` / `sophia-site 的 Claude Code 文件夹` / `用户级的通用仓库`
function whereOf(r: ScopeReplaced, dest: ScopeDestPlan, names: ScopeNames): string {
  const user = dest.key === SCOPE_USER;
  if (r.column === null)
    return user
      ? t("skills.scope.whereStoreUser")
      : t("skills.scope.whereStoreProject", { place: names.place(dest.key) });
  const agent = names.label(r.column) ?? r.column;
  return user
    ? t("skills.scope.whereUser", { agent })
    : t("skills.scope.whereProject", { agent, place: names.place(dest.key) });
}

/// 不是 skill 的占用者（#633）：一处一条，在谁那里、是什么、会怎样；指向另一处要替换的文件夹或文件的软链接并进那一条
/// （`…原来那个移到废纸篓；Codex 里指向它的软链接也将被换掉。`）。`reveals` 是各条在访达中显示的那一处
export function occupantLines(
  dest: ScopeDestPlan,
  name: string,
  names: ScopeNames,
): { lines: string[]; reveals: string[] } {
  const rs = replacedOf(dest).filter((r) => r.kind !== "skill");
  const body = (r: ScopeReplaced) => r.kind === "folder" || r.kind === "file";
  const into = (r: ScopeReplaced) =>
    r.kind === "link" && rs.some((q) => q.path === r.pointsInto && body(q));
  const lines: string[] = [];
  const reveals: string[] = [];
  for (const r of rs) {
    if (into(r)) continue;
    const where = whereOf(r, dest, names);
    const vias = rs.filter((v) => into(v) && v.pointsInto === r.path);
    const agents = listText(
      vias.map((v) =>
        v.column === null ? whereOf(v, dest, names) : (names.label(v.column) ?? v.column),
      ),
      "and",
    );
    const line =
      r.kind === "folder"
        ? vias.length > 0
          ? t("skills.scope.consFolderVia", { where, name, agents })
          : t("skills.scope.consFolder", { where, name })
        : r.kind === "file"
          ? vias.length > 0
            ? t("skills.scope.consFileVia", { where, name, agents })
            : t("skills.scope.consFile", { where, name })
          : r.kind === "link"
            ? t("skills.scope.consLink", { where, name })
            : t("skills.scope.consBroken", { where, name });
    lines.push(line);
    reveals.push(r.path);
  }
  return { lines, reveals };
}

/// 将无法使用它的那几家为什么（名单里各家原因相同才接）：目标里没有它们的 skill 文件夹 / 它们不读这一级
function lostWhy(
  lost: ReadonlyArray<ScopeAgentReach>,
  dest: ScopeDestPlan,
  names: ScopeNames,
): string | undefined {
  const of = (ids: ReadonlyArray<string>) => new Set(ids.flatMap((id) => names.product(id) ?? []));
  const all = (set: Set<string>) => lost.every((a) => set.has(a.key));
  const one = lost.length === 1;
  if (all(of(dest.noFolder)))
    return t(one ? "skills.scope.whyNoFolderOne" : "skills.scope.whyNoFolder", {
      place: names.place(dest.key),
    });
  if (all(of(dest.noLevel))) {
    if (dest.key === SCOPE_USER)
      return t(one ? "skills.scope.whyNoUserOne" : "skills.scope.whyNoUser");
    return t(one ? "skills.scope.whyNoProjectOne" : "skills.scope.whyNoProject");
  }
  return undefined;
}

/// 「X 里已有一份内容不同的 name（3 天前改过），将被替换。」修改时间读不到时不带括号
function replaceLine(dest: ScopeDestPlan, name: string, names: ScopeNames, now: Date): string {
  const at = atPlace(dest.key, names);
  const modified = replacedModified(dest);
  return modified === null
    ? t("skills.scope.consReplace", { at, name })
    : t("skills.scope.consReplaceAt", { at, name, when: relativeTime(modified, now, true) });
}

/// 选中那一项名字后的两枚图标键（#498 2026-10-12）：
/// - 「!」：目标已有内容不同的同名、将被替换（带它的修改时间）；要写的那几处被不是 skill 的东西占着、将被替换（逐处说，
///   各条能在访达中显示，#633）；将无法使用它的 agent（原因相同才接）
/// - git：原件被 git 跟踪、移出它的仓库；外部来源替换了仓库里被跟踪的同名（只在本机 + 原来那份从仓库删除）；
///   外部来源进 git 项目、只在这台电脑上能用；会放进 git 仓库
/// 「!」一件一条（`ScopeNote`：记号旁的短词 + 提示框里的句子），短词取最要紧的一件（替换在前）；git 一件一句、不带短词
/// （删除在前）。提示框里列全、不取句。「谁将在哪里使用它」不说（去处已经写在列表里）。项目 → 用户级的同名清单另算（`skillSameList`）
export function skillScopeMarks(
  view: ScopeView,
  names: ScopeNames,
  now: Date = new Date(),
): ScopeMarks {
  const dest = view.dest;
  if (dest === null) return NO_MARKS;
  const name = view.skill;
  const repo = dest.repo === null ? null : repoName(dest.repo);
  const external = repo !== null && !dest.commits && dest.exclude.length > 0;

  const warn: ScopeNote[] = [];
  if (differs(dest)) {
    const skillLines = replacedSkills(dest).length > 0 ? [replaceLine(dest, name, names, now)] : [];
    const occupants = occupantLines(dest, name, names);
    warn.push({
      short: t("skills.scope.markReplace"),
      lines: [...skillLines, ...occupants.lines],
      reveals: [...skillLines.map(() => null), ...occupants.reveals],
    });
  }
  const lost = view.agents.filter((a) => a.before.length > 0 && a.after.length === 0);
  if (lost.length > 0) {
    const labels = lost.map(names.agent);
    const why = lostWhy(lost, dest, names);
    warn.push({
      short: tn("skills.scope.markLost", lost.length),
      lines: [
        why === undefined
          ? named("skills.scope.consLost", "skills.scope.consLostMany", labels)
          : named("skills.scope.consLostWhy", "skills.scope.consLostWhyMany", labels, { why }),
      ],
    });
  }

  const git: string[] = [];
  if (view.leavesRepo !== null)
    git.push(t("skills.scope.leavesRepo", { name, repo: repoName(view.leavesRepo) }));
  if (external)
    git.push(
      trackedReplaced(dest)
        ? t("skills.scope.replaceTracked", { repo: repo ?? "" })
        : t("skills.scope.localOnly"),
    );
  if (repo !== null && dest.commits) git.push(t("skills.scope.commits", { repo }));
  return { warn, git };
}

/// 项目 → 用户级时别的项目里的同名那份：一张勾选清单（块名 `这些项目里也有一份，勾上的将删除：`；skill 名在标题里，块名不重复，English 才放得进一行）。
/// 内容相同、不在 git 里的合成一行（`blog、acme-web 里的那份` + `内容相同`，默认勾上）；其余每个项目一行，默认不勾：
/// 内容不同 `sophia-site` + `内容不同 · 3 天前改过`；在 git 仓库里的 `weibo_assistant` 名字后一枚 git 记号键
/// （`git`：提示框 `weibo_assistant 里的那份在 git 仓库里。`，2026-10-12 起取代小字 `在 git 仓库里`；只留图标、不带短词）。
/// 外置盘上的（放不进暂存处）不列，直接留着。没勾的留着，不另写句子
export interface SkillSameRow {
  /// 行的键（合成的那一行是 `same`，其余是那一份的路径）
  id: string;
  label: string;
  /// 名字后的小字；在 git 仓库里的那一行没有（由 git 记号说）
  note?: string;
  /// 名字后 git 记号的提示框（在 git 仓库里的那一行）
  git?: string;
  checked: boolean;
  /// 这一行管的那几份的路径（勾 / 取消一起）
  paths: string[];
}

export interface SkillSameList {
  title: string;
  rows: SkillSameRow[];
}

/// `cleanup`：弹窗里动过勾选之后勾着的那几份（计划回来之前勾选框先照它画，连点几行不丢）；null＝照计划
export function skillSameList(
  view: ScopeView | null,
  names: ScopeNames,
  cleanup: ReadonlyArray<string> | null = null,
  now: Date = new Date(),
): SkillSameList | null {
  const list = (view?.sameNames ?? []).filter((s) => s.fate !== "otherDisk");
  if (view === null || list.length === 0) return null;
  const rows: SkillSameRow[] = [];
  const on = (s: ScopeSameName) => (cleanup === null ? s.checked : cleanup.includes(s.path));
  const same = list.filter((s) => s.fate === "same");
  if (same.length > 0)
    rows.push({
      id: "same",
      label: tn("skills.scope.sameRow", same.length, {
        places: placesText(same.map((s) => names.place(s.key))),
      }),
      note: t("skills.scope.sameContent"),
      checked: same.some(on),
      paths: same.map((s) => s.path),
    });
  for (const s of list) {
    if (s.fate === "same") continue;
    const label = names.place(s.key);
    const row = { id: s.path, label, checked: on(s), paths: [s.path] };
    if (s.fate === "inGit") {
      rows.push({ ...row, git: t("skills.scope.sameInGit", { place: label }) });
      continue;
    }
    const note =
      s.modified === null
        ? t("skills.scope.sameDifferent")
        : t("skills.scope.sameDifferentAt", { when: relativeTime(s.modified, now, true) });
    rows.push({ ...row, note });
  }
  return { title: t("skills.scope.sameTitle"), rows };
}

/// 勾 / 取消清单的一行之后发给 core 的 `cleanup`：此刻勾着的（弹窗里动过就是那一份，没动过照计划），
/// 加上或去掉这一行管的那几份
export function toggleSame(
  view: ScopeView | null,
  cleanup: ReadonlyArray<string> | null,
  paths: ReadonlyArray<string>,
  on: boolean,
): string[] {
  const now = cleanup ?? (view?.sameNames ?? []).filter((s) => s.checked).map((s) => s.path);
  const rest = now.filter((p) => !paths.includes(p));
  return on ? [...rest, ...paths] : rest;
}

/// 别的去处行名字后的小字与灰着的原因：去不了的（外置盘上的）灰着、名字后写原因。能选的不写小字：目标已有内容不同的
/// 同名由选上之后名字后的「!」说（#498 2026-10-12）。现在所在的那一项不问这里（#663：照常可选，`ScopeDests` 写 `现在在这里`）
export function skillScopeRow(
  view: ScopeView | null,
  key: string,
): { disabledReason?: string; note?: string } {
  const option = view?.options.find((o) => o.key === key);
  if (option?.off) return { disabledReason: option.off, note: option.off };
  return {};
}

/// 墨键写不写「替换并」：选上的那一项的计划回来、目标有内容不同的同名时
export const skillScopeReplaces = (view: ScopeView | null, key: string | null): boolean =>
  key !== null && view?.dest?.key === key && differs(view.dest);

/// 选上的那一项悬停（第二层）：原件放到哪、软链接指向哪、改用的是哪一份
export function skillScopeRowTip(
  view: ScopeView | null,
  key: string,
): { head: string; path: string } | null {
  const d = view?.dest ?? null;
  if (d === null || d.key !== key) return null;
  if (d.method === "moveOriginal" && d.landing !== null)
    return { head: t("skills.scope.tipLanding"), path: d.landing };
  if (d.method === "useExisting" && d.conflict.type === "same")
    return { head: t("skills.scope.tipExisting"), path: d.conflict.path };
  if (d.method === "linksOnly" && d.pointsTo !== null)
    return { head: t("skills.scope.tipLink"), path: d.pointsTo };
  return null;
}

/// 做完的提示条（底部居中）：`✓ 移到 notes pdf` + `撤销`；只接做完才确定的事（`原来那份已替换`，几处时 `原来的 2 处已替换`、
/// `blog、acme-web 里的那份已删除`），弹窗里已经说过的（谁不能用、会放进 git 仓库）不再重复。
/// 中途失败：都退回了的 `pdf 移到 notes 失败 · 原因`（原因句本身已说清；没有原因时 `已全部退回`）；
/// 退回不完整的同一句主句、原因后接 `有 N 处未能退回`，没退回的路径进记号「!」的悬浮卡（`details`，这一窗不自己走）
export interface SkillScopeToast {
  kind: "success" | "cannot" | "partial";
  sentence: MessageKey;
  place: string;
  names: string[];
  trail?: string[];
  reason?: string;
  /// 没退回的那几处的路径（一行一个，主目录写 ~）
  details?: string;
}

export function skillScopeToast(
  view: ScopeView,
  changed: ScopeChanged,
  names: ScopeNames,
): SkillScopeToast {
  const dest = view.dest;
  const place = dest === null ? "" : placeInSentence(dest.key, names.place(dest.key));
  const failed = changed.report.entries.flatMap((e) =>
    e.outcome.status === "failed" ? [e.outcome.reason] : [],
  );
  const base = { place, names: [view.skill] };
  if (changed.rolledBack)
    return {
      ...base,
      kind: "cannot",
      sentence: "mcp.scope.toastMoveCannot",
      reason: failed[0] ?? t("skills.scope.rolledBackPlain"),
    };
  if (failed.length > 0) {
    const left = changed.unrestored;
    return {
      ...base,
      kind: "partial",
      sentence: "mcp.scope.toastMoveCannot",
      reason: tn("skills.scope.rollbackIncomplete", Math.max(left.length, 1), {
        reason: failed[0],
      }),
      ...(left.length > 0 ? { details: left.map(displayPath).join("\n") } : {}),
    };
  }
  const trail: string[] = [];
  const cleaned = view.sameNames.filter((s) => s.checked);
  if (cleaned.length > 0)
    trail.push(
      tn("skills.scope.trailCleaned", cleaned.length, {
        places: placesText(cleaned.map((s) => names.place(s.key))),
      }),
    );
  if (dest !== null && differs(dest)) {
    const n = replacedOf(dest).length;
    trail.push(n > 1 ? tn("skills.scope.trailReplacedMany", n) : t("skills.scope.trailReplaced"));
  }
  return {
    ...base,
    kind: "success",
    sentence: "mcp.scope.toastMove",
    ...(trail.length > 0 ? { trail } : {}),
  };
}
