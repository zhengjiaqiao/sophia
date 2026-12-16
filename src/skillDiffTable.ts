import { appBundleOf, keepBlockedReason } from "./dupNotice.ts";
import { shortDate } from "./dateText.ts";
import { listText, locale, t, tn } from "./i18n.ts";
import type { KeepChoiceKey } from "./KeepChoice.tsx";
import { agentCopyKey, type PlacedAgentCopy } from "./skillsView.ts";
import type { SkillCopyInfo } from "./types.ts";

/// skill 同名几份（issue #111；画板「skill 同名两份」1A，取代 #105 第七稿的差异表）：同名行抽屉里那一段话与几颗
/// `只留X那份`，与 MCP「两处都有」同一个写法（`KeepChoice`）。纯数据，不碰 api、不画东西；画法在 `DomainView`

export interface SkillCopy {
  /// 这一份那一行的行键
  id: string;
  /// 句子里的位置名（存放位置名：`通用仓库`、`Claude Code`；agent 自己目录里的那一份 `Claude Code 自己的文件夹`）
  place: string;
  /// 原件路径（确认框写它；在应用包里时按不了）
  path: string;
  /// agent 自己目录里的那一份（issue #153）：键写 `只留 Claude Code 自己那份`
  agent?: string;
}

export interface SkillDiffRow extends SkillCopy {
  /// 「只留这份」挪走的另一份（行键）；不止两份时没有对家，为 null
  otherId: string | null;
  /// 「只留这份」按不了的原因（另一份在应用包里）；null＝能按
  keepBlocked: string | null;
}

export interface SkillDiffTable {
  rows: SkillDiffRow[];
  /// 出不出键：恰好两份（动作不变：留这份、挪走另一份）
  keep: boolean;
}

/// 同名的几份（与表格同序）→ 表：两份时每一份的对家就是另一份，另一份在应用包里时这一份的键禁用
export function skillDiffTable(copies: ReadonlyArray<SkillCopy>): SkillDiffTable {
  const keep = copies.length === 2;
  const rows = copies.map((copy, i) => {
    const other = keep ? copies[1 - i] : undefined;
    return {
      ...copy,
      otherId: other?.id ?? null,
      keepBlocked: other === undefined ? null : keepBlockedReason(other.path),
    };
  });
  return { rows, keep };
}

/// agent 自己目录里的那一份 → 一份（issue #153）：句子里叫 `Claude Code 自己的文件夹`。接在表格里那几行之后，
/// 两份时同样能「只留这份」
export const agentCopyRow = (copy: PlacedAgentCopy): SkillCopy => ({
  id: agentCopyKey(copy),
  place: t("skills.dup.agentOwn", { agent: copy.agent }),
  path: copy.path,
  agent: copy.agent,
});

/// 推荐还算不算数：推荐的那一份按不了（要挪走的另一份在应用包里）时不推荐——灰着的墨键读着像「推荐但不让按」，
/// 行上的 `推荐保留` 也一起不挂
export function adviceHolds(table: SkillDiffTable | null, keep: string): boolean {
  return table?.rows.find((row) => row.id === keep)?.keepBlocked == null;
}

/// 抽屉里那一段：一段话 + 几颗键（两份时才有键，推荐的那颗在前）。
/// - 几处各有一份：`通用仓库和 Claude Code 各有一份 xlsx`
/// - 哪里不一样：读数齐了才说——内容指纹都相同 `一模一样`；不同时逐份 `通用仓库那份改于 9月20日、14 个文件`
/// - 为什么要处理：同一个生效范围里只能用上一份；有推荐时接 `推荐留通用仓库那份：多数 agent 直接读这里`
/// - 按不了的那颗为什么按不了：`ego lite 那份在 ego lite.app 里面，是应用自己带的，Sophia 不改别的应用`
export function skillDupChoice(
  skill: string,
  table: SkillDiffTable,
  /// 与 `table.rows` 同序的读数；还没取到为 undefined
  infos: ReadonlyArray<SkillCopyInfo | undefined>,
  advice: { keep: string; why: string } | undefined,
  now: Date = new Date(),
): { para: string; keys: KeepChoiceKey[] } {
  const rows = table.rows;
  const places = listText(
    rows.map((row) => row.place),
    "and",
  );
  const known = infos.length === rows.length && infos.every((i) => i != null && i.content !== null);
  const head = !known
    ? t("skills.dup.para.copies", { places, skill })
    : infos.every((i) => i!.content === infos[0]!.content)
      ? t("skills.dup.para.same", { places, skill })
      : t("skills.dup.para.differ", {
          places,
          skill,
          readouts: listText(
            rows.map((row, i) => readoutOf(row.place, infos[i]!, now)),
            "semicolon",
          ),
        });
  const rec = advice !== undefined && adviceHolds(table, advice.keep) ? advice.keep : null;
  const recRow = rows.find((row) => row.id === rec);
  const why = recRow
    ? t("skills.dup.para.keepRec", { place: recRow.place, why: advice!.why })
    : t("skills.dup.para.onlyOne");
  const inApp = table.keep
    ? rows.flatMap((row) => {
        const app = appBundleOf(row.path);
        return app === null ? [] : [t("skills.dup.para.inApp", { place: row.place, app })];
      })
    : [];
  const keys: KeepChoiceKey[] = table.keep
    ? [...rows]
        .sort((a, b) => Number(b.id === rec) - Number(a.id === rec))
        .map((row) => ({
          id: row.id,
          label:
            row.agent !== undefined
              ? t("skills.dup.keepOwn", { agent: row.agent })
              : t("skills.dup.keepPlace", { origin: row.place }),
          recommended: row.id === rec,
          ariaLabel: t("skills.dup.keepLabel", { origin: row.place, skill }),
          disabledReason: row.keepBlocked ?? undefined,
        }))
    : [];
  // 几句接着写：中文句号后不空格，西文句号后空一格（同 MCP 几份不一样那段）
  return { para: [head, why, ...inApp].join(locale().startsWith("zh") ? "" : " "), keys };
}

/// 一份的读数进句子：`通用仓库那份改于 9月20日、14 个文件`（改动时间读不到时只写文件数）
function readoutOf(place: string, info: SkillCopyInfo, now: Date): string {
  const files = tn("skills.readout.files", info.entries);
  return info.modified != null
    ? t("skills.dup.para.readout", { place, date: shortDate(info.modified, now), files })
    : t("skills.dup.para.readoutFiles", { place, files });
}
