/// 提交状态（#495）：二选一浮层（随仓库提交 / 不提交），从含像 API Key 的值的行名称后那把钥匙打开
/// （#577：钥匙说 API Key 去哪，不说整行的状态；#591 起行详情里没有「提交」一行）。
/// 纯逻辑：判断在 core（`mcp::commit`，扫描结果的 `overview.commit`），这里只把它说成浮层里的几句。
/// 一行可能同时写在几个 agent 的项目文件里：状态按行算，一次切换动这一行涉及的每个 agent（各用各的办法），
/// 只有几处做不了的不禁用整项，做完在提示条里说哪一家没改成（产品负责人 2026-10-11）。
/// 副行只写没选的那一项 Sophia 会怎么做，几处合成一句、文件只点一次名；选中的那项不写（#599，产品负责人 2026-11-02：
/// 「之前写的太啰嗦了」）
import { listText, t, tn } from "./i18n.ts";
import type { McpCommitBlock, McpCommitPart, McpCommitRow, McpCommitView } from "./types.ts";

/// 浮层里的一项
export interface CommitOption {
  /// 随仓库提交（true）/ 不提交（false）
  commit: boolean;
  /// 灰字动作：Sophia 会怎么做（几处用分号连）；选中的那项为空
  sub: string;
  /// 做不了的原因（一处都做不了时）；给了就禁用，原因取代后果
  disabled?: string;
}

/// API Key 去哪（#577）：随仓库提交的那几份里有＝`commit`；只在不提交的那几份（本地配置、被忽略的文件）里有＝`local`；
/// 不含＝null，名称后不挂钥匙。各一份、只有本地那份含 API Key 的行整行随仓库提交，钥匙却是 `local`
export type KeyAt = "commit" | "local" | null;
export const keyAt = (row: McpCommitRow): KeyAt =>
  row.keyed ? "commit" : row.localKeyed ? "local" : null;

export interface CommitMenu {
  /// 现在随不随仓库提交（✓）
  committed: boolean;
  /// 钥匙画哪一枚；null 不挂钥匙，浮层两项前也不画图标
  key: KeyAt;
  /// 钥匙的读屏名与提示框：`包含 API Key，会随仓库提交 · 更改`；不挂钥匙时 null
  keyLabel: string | null;
  /// 浮层顶上正文色那一句（句首红色警示图标）：API Key 会随仓库提交
  warn: string | null;
  /// 浮层顶上的灰字，按先后：API Key 不随仓库提交（同一个位置、不带警示，#599）；这台电脑上另有一份本地配置
  notes: string[];
  options: [CommitOption, CommitOption];
}

/// 这一行（位置 + 名字）的提交状态；不是 git 仓库项目、用户级的行没有
export const commitRowOf = (
  view: McpCommitView | undefined,
  domain: string,
  name: string,
): McpCommitRow | undefined => view?.rows.find((r) => r.domain === domain && r.name === name);

/// 这个位置是不是 git 仓库项目（不是的项目照旧挂「两处都有」）
export const isRepo = (view: McpCommitView | undefined, domain: string): boolean =>
  view?.repos.includes(domain) ?? false;

/// 做不了的那一句：一行只涉及一个文件时不点名（`这个文件已在仓库里…`），几个时写出是哪个
export function commitBlockText(block: McpCommitBlock, named: boolean): string {
  if (block.kind === "tracked")
    return named ? t("mcp.commit.trackedNamed", { file: block.file }) : t("mcp.commit.tracked");
  // 问不出是哪条规则（git 出错）：不写空括号，换不带规则的那一句
  if (block.rule === "")
    return named
      ? t("mcp.commit.ruleNamedUnknown", { file: block.file })
      : t("mcp.commit.ruleUnknown");
  return named
    ? t("mcp.commit.ruleNamed", { file: block.file, rule: block.rule })
    : t("mcp.commit.rule", { rule: block.rule });
}

const isClaude = (p: McpCommitPart) => p.harnessId === "claude-code";
const once = (files: string[]) => listText([...new Set(files)], "and");

/// 改成不提交时 Sophia 会怎么做：Claude Code 挪到本地配置（两份都有时删除 .mcp.json 那份）；别的把整个文件加进
/// .gitignore（git 只能按文件忽略，文件里其他服务一起）
function offAction(parts: McpCommitPart[], localToo: boolean): string {
  const phrases: string[] = [];
  if (parts.some((p) => isClaude(p) && !p.local))
    phrases.push(localToo ? t("mcp.commit.dropTeam") : t("mcp.commit.toLocal"));
  const files = parts.filter((p) => !isClaude(p)).map((p) => p.file);
  if (files.length > 0) phrases.push(t("mcp.commit.ignore", { files: once(files) }));
  return listText(phrases, "semicolon");
}

/// 改回随仓库提交时 Sophia 会怎么做：Claude Code 挪回 .mcp.json；被单独一行忽略的文件整个移出 .gitignore（Claude Code
/// 要挪进的 .mcp.json 被忽略着也算）。同一个文件里别的服务带 API Key 时补半句（#495 审查 D4）
function onAction(parts: McpCommitPart[], keyedOthers: number): string {
  const phrases: string[] = [];
  if (parts.some((p) => p.local)) phrases.push(t("mcp.commit.toTeam"));
  const files = parts.filter((p) => p.unignore).map((p) => (p.local ? ".mcp.json" : p.file));
  if (files.length > 0)
    phrases.push(
      keyedOthers > 0
        ? tn("mcp.commit.unignoreKeyed", keyedOthers, { files: once(files) })
        : t("mcp.commit.unignore", { files: once(files) }),
    );
  return listText(phrases, "semicolon");
}

export function commitMenu(row: McpCommitRow): CommitMenu {
  const committed = row.committed;
  // 换过去要动哪几处（两份都有时本地那份不用动）；做不了的那几处不说，切换后提示条说
  const moving = row.parts.filter((p) => p.committed === committed && !(p.local && row.localToo));
  const doable = moving.filter((p) => p.blocked === undefined);
  const named = row.parts.filter((p) => !p.local).length > 1 || moving.length > 1;
  const blocked = committed ? row.offBlocked : row.onBlocked;
  const disabled = blocked ? commitBlockText(blocked, named) : undefined;
  const sub = committed ? offAction(doable, row.localToo) : onAction(doable, row.onKeyedOthers);
  const key = keyAt(row);
  return {
    committed,
    key,
    keyLabel:
      key === "commit"
        ? t("mcp.commit.keyCommitted")
        : key === "local"
          ? t("mcp.commit.keyLocal")
          : null,
    // 顶上那句跟钥匙走，说 API Key 去哪：会随仓库提交的带警示；不随仓库提交的灰字（各一份、只有本地那份含 API Key
    // 时整行随仓库提交，这一句仍是不随仓库提交）
    warn: key === "commit" ? t("mcp.commit.keyWarn") : null,
    notes: [
      ...(key === "local" ? [t("mcp.commit.keyLocalNote")] : []),
      ...(committed && row.localToo ? [t("mcp.commit.bothNote")] : []),
    ],
    options: [
      { commit: true, sub: committed ? "" : sub, disabled: committed ? undefined : disabled },
      { commit: false, sub: committed ? sub : "", disabled: committed ? disabled : undefined },
    ],
  };
}

/// 切换之后那一窗的原因位置：跳过的几处说是哪一家没改成（一行涉及几个 agent 时）
export const commitSkippedText = (skipped: ReadonlyArray<McpCommitBlock> | undefined) =>
  (skipped ?? []).length > 0
    ? listText(
        (skipped ?? []).map((b) => commitBlockText(b, true)),
        "semicolon",
      )
    : undefined;
