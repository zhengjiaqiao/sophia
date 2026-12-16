/// 修改生效范围确认框两页共用的纯逻辑（MCP 的 `McpScopeDialog`、Skills 的 `SkillScopeDialog`，长相在 `ScopeDialogParts`；
/// #498 第二版画板，2026-10-11 产品负责人）：一层去处列表排哪几项、墨键上写什么、句子里的用户级怎么写。
/// 不碰 api、不产 JSX，tests/scope-dialog-view.test.ts 直接测。

import { parseBackendError } from "./backendError.ts";
import { t, tn } from "./i18n.ts";

/// 用户级的生效范围 key
export const SCOPE_USER = "global";

/// 去处列表里至多露几个最近活跃的项目（现在所在的另算），其余收在 `其余 N 个 ˅`。2026-10-12 #498 产品负责人由 5 改 3：
/// 项目 → 用户级带同名清单时整窗在最小窗口 1100 × 560 下不滚动（DESIGN-components「确认框 › 高度」先删减）
export const DIALOG_PROJECTS = 3;

/// 一个项目（同筛选行的 `ScopeProject`，这里只用 key 与名字）
export interface DestProject {
  key: string;
  label: string;
}

/// 去处列表收着的那几个项目的开合：拉开，或收着（`kept`：收起时选着的那一项，收起后照样显示——选中的不藏；
/// 记在收起那一刻，之后改选别的它也不藏回去，行不会从指针下消失）。打开时收着、没有要留的
export interface ScopeFold {
  open: boolean;
  kept: string | null;
}

export const SCOPE_FOLDED: ScopeFold = { open: false, kept: null };

/// 去处列表（#663 起）：`所有项目（用户级）` 在最前，再是这一行现在所在的项目、最近活跃的 3 个；其余项目（按用户选的排序）
/// 收着，列表下一句 `其余 N 个 ˅`，拉开后接在后面、同一种单选行（原地显示，不浮起项目列表），那一句挪到最后换成 `收起 ˄`。
/// 同合集页的长节（`discoverView` 的 `foldedOut`）：收着时藏不到 2 个就一个都不藏、不出那一句（不写「其余 1 个」）；
/// 收着时选中的那一项不藏（`fold.kept`）；拉开着、收起后藏不到 2 个（只剩选着的那一个能藏之外不到 2 个）时不出 `收起`。
/// - `hidden`：此刻藏着的（按列表顺序；拉开后焦点落到其中第一个）
/// - `key`：列表下那一句——`more` `其余 N 个 ˅`、`less` `收起 ˄`、`null` 不出
export function scopeDestList(
  places: { recent: ReadonlyArray<DestProject>; sorted: ReadonlyArray<DestProject> },
  from: string,
  fromName: string,
  picked: string,
  fold: ScopeFold,
): { list: DestProject[]; hidden: DestProject[]; key: "more" | "less" | null } {
  const user = { key: SCOPE_USER, label: t("mcp.scope.allProjects") };
  // 现在所在的项目不在名单里（没勾着显示）也照样列出，用它在表里的名字
  const here =
    from === SCOPE_USER
      ? []
      : [places.sorted.find((p) => p.key === from) ?? { key: from, label: fromName }];
  const recent = places.recent.filter((p) => p.key !== from).slice(0, DIALOG_PROJECTS);
  const shown = [...here, ...recent];
  const rest = places.sorted.filter((p) => !shown.some((s) => s.key === p.key));
  // 收着时藏哪些：选中的不藏，藏不到 2 个一个都不藏
  const foldOut = (kept: string | null) => {
    const out = rest.filter((p) => p.key !== kept);
    return out.length >= 2 ? out : [];
  };
  const hidden = fold.open ? [] : foldOut(fold.kept);
  const key = !fold.open
    ? hidden.length > 0
      ? "more"
      : null
    : foldOut(picked).length > 0
      ? "less"
      : null;
  const pick = (p: DestProject) => ({ key: p.key, label: p.label });
  return {
    list: [user, ...shown, ...rest.filter((p) => !hidden.includes(p))].map(pick),
    hidden: hidden.map(pick),
    key,
  };
}

/// 选着的那一项是去处吗：选回现在所在的那一项就是没改（#663：现在所在的那一项是选中的，打开时就选着它）
export const scopeDest = (picked: string, from: string): string | null =>
  picked === from ? null : picked;

/// 墨键按不了时按下说什么（能按为 undefined）：还选着现在所在的那一项 `先选一个别的生效范围`；
/// 这个去处去不了说原因（`blocked`）；去处的影响还没查完 `正在查看影响`
export function scopeConfirmReason(
  dest: string | null,
  blocked: string | null,
  checking: boolean,
): string | undefined {
  if (dest === null) return t("mcp.scope.pickOther");
  return blocked ?? (checking ? t("mcp.write.checking") : undefined);
}

/// 选中那一项名字后的两枚图标键各说什么（#498 2026-10-12 产品负责人：后果区去掉，改成悬停 / 按下出的提示框）：
/// `warn` 异常记号「!」——MCP 的 API Key 提醒（排最前）、替换、有 agent 会失去它、写不过去 / 留在原处的那几家、拦下的原因；
/// `git` git 记号——放进 / 移出 git 仓库、只在这台电脑上能用（外部来源进 git 项目）。「!」一件事一条 `ScopeNote`，按要紧排好，
/// 提示框里列全各件的句子（一句一行、都带句号），记号旁的短词取最要紧的一件（`markLabels`）；git 记号不带短词（2026-10-12
/// 产品负责人：git 记号不用说明），只有提示框里的句子，一件一句。哪一样没有就不出那一枚。
/// `fault`：计划问不出来、又说不清原因（`[internal]` + 原文）——「!」换成详情（原文 + `复制详情`）、旁边 `再试一次`
export interface ScopeMarks {
  warn: ScopeNote[];
  git: string[];
  fault?: ScopeFault;
}

/// 「!」的一件要注意的事：记号旁的短词（13 号，`short`；放不下时先换 `compact`）与提示框里的句子
export interface ScopeNote {
  short: string;
  compact?: string;
  lines: string[];
  /// 各条能在访达中显示的那一处（与 `lines` 一一对应，null＝没有）：修改生效范围被替换的同名文件夹、文件、软链接（#633）
  reveals?: ReadonlyArray<string | null>;
}

/// 计划问不出来的内部错误：短词（`读取 sophia-site 时出错`，放不下换 `读取时出错`）与技术原文（已去隐私）
export interface ScopeFault {
  short: string;
  compact: string;
  detail: string;
}

export const NO_MARKS: ScopeMarks = { warn: [], git: [] };

/// 一枚记号的提示框：各件的句子按序列全
export const markLines = (notes: ReadonlyArray<ScopeNote>): string[] =>
  notes.flatMap((n) => n.lines);

/// 与 `markLines` 一一对应的「在访达中显示」那一处（null＝那一条没有）
export const markReveals = (notes: ReadonlyArray<ScopeNote>): (string | null)[] =>
  notes.flatMap((n) => n.lines.map((_, i) => n.reveals?.[i] ?? null));

/// 一枚记号旁短词的候选，从长到短（放不下时依次换，都放不下只留图标，`ScopeMarkKeys` 量）：
/// 一件就是它的短词（再是 `compact`）；几件取最要紧的一件 +「等 N 项」（English `+ N more`）
export function markLabels(notes: ReadonlyArray<ScopeNote>): string[] {
  const first = notes[0];
  if (first === undefined) return [];
  if (notes.length === 1) return first.compact ? [first.short, first.compact] : [first.short];
  const more = (short: string) => tn("mcp.scope.markMore", notes.length, { short });
  return first.compact ? [more(first.short), more(first.compact)] : [more(first.short)];
}

/// 拦下的原因（core 的一句，或 `[invalid]` 的计划失败）：原因句本身作短词，放不下换 `无法移到 X`；提示框里补上句号
export const blockedNote = (reason: string, place: string): ScopeNote => ({
  short: reason,
  compact: t("mcp.scope.markCantMoveTo", { place }),
  lines: [asSentence(reason)],
});

/// 写不过去 / 留在原处的那几家：`Codex 无法移动`、`Claude Desktop 等 3 个无法移动`
export function cantMoveShort(agents: ReadonlyArray<string>): string {
  const [agent = ""] = agents;
  return agents.length > 1
    ? tn("mcp.scope.markCantMoveMany", agents.length, { agent })
    : t("mcp.scope.markCantMove", { agent });
}

/// 计划问不出来（Skills，#498 2026-10-12 照「出错要给出口」）：错误串按两层拆（`parseBackendError`）——
/// 给人看的一句（`[invalid]`，如生效范围已经不在、确认之后情况有变）直接作「!」的短词与提示框；
/// 带技术原文的内部错误（`[internal]` + `[detail]`）短词 `读取 X 时出错`，原文进详情，旁边 `再试一次`。
/// `blocked`：墨键灰着时按下说的那一句
export function planFailure(error: string, place: string): { blocked: string; marks: ScopeMarks } {
  const { message, detail } = parseBackendError(error);
  if (detail === undefined)
    return { blocked: message, marks: { warn: [blockedNote(message, place)], git: [] } };
  const short = t("skills.scope.markReadFailed", { place });
  const compact = t("skills.scope.markReadFailedShort");
  return { blocked: short, marks: { warn: [], git: [], fault: { short, compact, detail } } };
}

/// 墨键上的字：还选着现在所在的那一项 `移动`（灰着，按下说先选一个别的生效范围）；选了写动作本身 `移到 X`，目标有内容不同的同名 `替换并移到 X`
export function scopeConfirmLabel(place: string | null, replace: boolean): string {
  if (place === null) return t("mcp.scope.moveKey");
  return t(replace ? "skills.scope.replaceMoveTo" : "mcp.scope.moveTo", { place });
}

/// 句子里的用户级：English 不拿 `User` 当主语、也不写 `in User`，写 `the User scope`；简繁就是 `用户级`
export const placeInSentence = (key: string, name: string): string =>
  key === SCOPE_USER ? t("mcp.scope.atUser") : name;

/// 句末标点：。！？（写成码位，界面文案不进代码）与 .!?
const SENTENCE_END = new RegExp("[\\u3002\\uff01\\uff1f.!?]$");

/// 提示框一句一行、统一带句号：拦下的原因（core 的一句）本来不带，进提示框时补上（简繁「。」，English「.」）；
/// 已经以句末标点结尾的原样
export function asSentence(text: string): string {
  if (SENTENCE_END.test(text)) return text;
  return t("mcp.scope.asSentence", { sentence: text });
}

/// 「!」旁短词放不下时依次怎么收（`ScopeMarkKeys` 从第一步量起，溢出就退一步）：换更短的写法 → 只留图标。
/// `warn`：短词的候选（`markLabels`）；null＝只留图标
export const markSteps = (warn: ReadonlyArray<string>): Array<string | null> => [...warn, null];
