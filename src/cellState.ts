/// 格状态 → 圆点 + 点击行为 + 文案。矩阵与导入页共用这一份映射。
///
/// 存在的理由：后端 `CellState` 有八种，`propose_links` 对四种异常态都返回空动作数组，
/// 凭动作数组为空就统一说一句话，对它们全是错的。所以先判状态，再决定画什么、说什么。
///
/// UI v4 起异常态**在格里画得出来**（DESIGN「视觉优先」）：同一个 10px 环骨架，
/// 失效＝虚线环、无法写入与同名占位＝斜杠环 ⊘（D22）、整个文件夹是链接＝环内向右箭头。
import { t } from "./i18n.ts";
import type { Cell, Overview, ScannedCellState, Target } from "./types";

/// core 把 Sophia 放的副本单报成 `copied`；对用户副本就是已链（spec #194 修订 2026-10-06：
/// 界面上不出现「副本」，悬停、读屏、动词都与已链一致）。扫描结果一进前端就换成 `linked`，
/// 界面代码因此只见 `CellState`。点它取消照常走 `propose_unlinks`，core 自己认得出是副本
export function showCopiesAsLinked(overview: Overview): Overview {
  const copied = (state: ScannedCellState) => state === "copied";
  if (!overview.domains.some((d) => d.rows.some((r) => r.cells.some((c) => copied(c.state)))))
    return overview;
  return {
    ...overview,
    domains: overview.domains.map((d) => ({
      ...d,
      rows: d.rows.map((r) => ({
        ...r,
        cells: r.cells.map((c) => (copied(c.state) ? { ...c, state: "linked" as const } : c)),
      })),
    })),
  };
}

/// skill 格上需要用户拿主意的问题类别。
/// 「整目录链到别处」与「目录只读」必须分开：前者的动作是拆开，后者是再试一次
export type SkillIssueKind =
  "duplicateSource" | "brokenLink" | "readOnlyTarget" | "wholeLinkedTarget";

/// 格里的记号。前三种是常驻状态；`none` 是「这一行在这一列没有格」；
/// 后四种是异常，画在同一个环骨架上（`foreign` 与 `duplicate` 都画成 `blocked`：
/// 对用户都是「同名的挡在那儿」，差别在点击时说的那句话与算不算要拿主意的问题）
export type Dot =
  "own" | "linked" | "missing" | "none" | "broken" | "readOnly" | "blocked" | "wholeLinked";

export interface CellView {
  dot: Dot;
  /// 点下去会真的建链或删链（原件格：先确认、再删原件）；false 表示点击只说明情况
  clickable: boolean;
  /// 给提示条用的**完整句子**，不是错误码。**只在 `clickable === false` 时有值**：
  /// 为什么不能点。成功句不在这里——按 §4.1，一次批量操作只汇总成一句，
  /// 「每个格自己的成功文案」从构造上就是错的，由调用方在操作结果处聚合（§8.1）
  reason?: string;
  /// 非空表示这是要用户拿主意的问题（就地常显）
  issue?: SkillIssueKind;
}

/// 逐状态的映射表。`agentLabel` 是列头给用户看的 agent 名，
/// `skill` 是行名——两者都由调用方传进来，这里不做任何查表
export function viewOf(cell: Cell, target: Target, agentLabel: string, skill: string): CellView {
  switch (cell.state) {
    case "own":
      // 原件就摆在这个目录里：点了是删原件（先确认，DESIGN「删除原件」），可点就不给 reason
      return { dot: "own", clickable: true };
    // 可点的几种不给 reason：关掉/开启之后要说的那句由调用方汇总，见 CellView.reason
    case "linked":
      return { dot: "linked", clickable: true };
    case "linkedVia":
      // 经它读的另一个文件夹里的链接读到（#487）：对用户是「有」，画 ●；点了移除那个文件夹里的那一条
      // （会让别的 agent 一起失去它时先确认，见 SkillsTab）
      return { dot: "linked", clickable: true };
    case "missing":
      // 目录还不存在也照样可点：建链接时顺手把目录建出来
      return { dot: "missing", clickable: true };
    case "broken":
      return {
        dot: "broken",
        clickable: false,
        reason: t("skills.cell.brokenLink", { agent: agentLabel }),
        issue: "brokenLink",
      };
    case "foreign":
      return {
        dot: "blocked",
        clickable: false,
        // pointsTo 为空是不该发生的分支：判 foreign 的那一刻 core 手里正好是 real_path
        // 的结果，一定填得上。真为空就退回含糊的说法，总比说半句话强
        reason: cell.pointsTo
          ? t("skills.cell.foreignPointsTo", { agent: agentLabel, skill, path: cell.pointsTo })
          : t("skills.cell.foreignElsewhere", { agent: agentLabel, skill }),
        issue: "duplicateSource",
      };
    case "duplicate":
      // 那里是用户自己放的真实文件或目录，不算要拿主意的问题，只在点击时说一次
      return {
        dot: "blocked",
        clickable: false,
        reason: t("skills.cell.duplicate", { agent: agentLabel, skill }),
      };
    case "wholeLinked":
      // 「拆开」是 split_whole_link 唯一的入口，这句话必须把这条出路说出来
      return {
        dot: "wholeLinked",
        clickable: false,
        // linkedWholeTo 为空只是防御：扫描判定 wholeLinked 的依据就是它非空
        reason: target.linkedWholeTo
          ? t("skills.cell.wholeLinkedTo", { agent: agentLabel, path: target.linkedWholeTo })
          : t("skills.cell.wholeLinkedElsewhere", { agent: agentLabel }),
        // 与 readOnlyTarget 分开：这一条的动作是拆开，不是再试一次
        issue: "wholeLinkedTarget",
      };
    case "readOnly":
      // 扫描不产出这个状态，只有真的写失败之后上层才会构造出来
      return {
        dot: "readOnly",
        clickable: false,
        reason: t("skills.cell.readOnly", { agent: agentLabel, skill }),
        issue: "readOnlyTarget",
      };
  }
}
