import { useEffect, useState } from "react";
import { Confirm } from "./ui/index.ts";
import { KeyHintBlock } from "./market/InstallParts.tsx";
import { ScopeDests, type ScopeRowView } from "./ScopeDialogParts.tsx";
import {
  NO_MARKS,
  asSentence,
  blockedNote,
  scopeConfirmLabel,
  scopeConfirmReason,
  scopeDest,
  type DestProject,
  type ScopeMarks,
} from "./scopeDialogView.ts";
import { t } from "./i18n.ts";
import { askedTargets, scopeKeyHintTip, scopeTrackedNote } from "./mcpKeyHint.ts";
import type { LocationKey, McpKeyHint } from "./types.ts";

/// 确认时确认框里对哪几个目标（位置 id）说过什么：`remind` 出了勾选的，`tracked` 出了已被跟踪那一句的（按目标记：
/// 说过的提示条不再说，没说过的——检查之后又变了，比如勾选护着的那个文件确认前被 git add 了——照样说）；
/// `local`：其中 Claude Code 的 `.mcp.json`（勾了改写本地配置，#492）；`add` 出了「不随仓库提交」并且勾了。
/// 修改生效范围与「保留这份」共用
export interface ScopeGitignore {
  remind: string[];
  tracked: string[];
  local: string[];
  add: boolean;
}

/// 选了一个去处时确认框里这一刻的样子：能不能做、选中那一项名字后两枚记号说什么（「!」：留在原处的那几家与写不过去的原因；
/// git：移出 git 仓库；API Key 提醒由确认框自己排在「!」最前）、去处在句子里的名字
export interface ScopeChoiceView {
  blocked: string | null;
  marks: ScopeMarks;
  toLabel: string;
}

/// MCP「修改生效范围」的确认框（spec 2026-09-30-mcp-config-scope R3 R4；#498 第二版画板起与 Skills 同一个样子，
/// `ScopeDialogParts`）：移过去改写配置文件、可能影响队友，是弹层唯一的用途「确认一个决定」。窗口正中（`Confirm`），
/// 标题 `修改 filesystem 的生效范围`，下面一列去处单选行（#663：打开时选着现在所在的那一项）：
/// - 现在所在的那一项照常可选、名字后 `现在在这里`，选着它时墨键 `移动` 灰着、按下说 `先选一个别的生效范围`；
///   去不了的（已有同名的、那里没有能写 MCP 的位置……）灰着、名字后写短句，悬停说全句
/// - 不问给谁用：这一行在用的每个 agent 写进目标那一级同一个 agent 的配置，没有那一级的（Claude Desktop 没有项目级）留在原处
/// - 选中那一项名字后至多两枚记号键（2026-10-12 起取代后果区）：「!」说 API Key 提醒（排最前）、留在原处的那几家与写不过去的
///   原因；git 说会从 git 仓库里删除。检查回来之前不出；墨键写动作本身 `移到 CardBox`
/// - 密钥提醒（S19、#492、#495）：去处里有「第一次暴露」的（来源不在仓库里、没被忽略，目标是 git 仓库里的项目文件）时，
///   「!」最前一句 `包含 API Key，会随仓库提交。`，去处列表下出默认不勾的 `不随仓库提交`（`KeyHintBlock`，同安装页）——
///   Claude Code 改写本地配置、别的 agent 写完加进 .gitignore；目标文件已被跟踪的不出勾选，那一句也进「!」；
///   来源被忽略的写成后自动加，结果提示条里说
export function McpScopeDialog({
  name,
  places,
  fromKey,
  fromName,
  rowView,
  view,
  keyHints,
  onConfirm,
  onCancel,
}: {
  name: string;
  places: { recent: ReadonlyArray<DestProject>; sorted: ReadonlyArray<DestProject> };
  /// 这一行现在所在的生效范围
  fromKey: LocationKey;
  fromName: string;
  /// 一个别的去处单选行的样子（去不了的灰着）
  rowView: (key: LocationKey) => ScopeRowView;
  view: (target: LocationKey) => ScopeChoiceView;
  /// 密钥提醒（S19）：写进这个去处时各项目文件的提醒（问后端，只读）
  keyHints: (target: LocationKey) => Promise<McpKeyHint[]>;
  /// `gitignore.remind` / `gitignore.tracked`：确认框里对哪几个目标出了「不随仓库提交」、出了已被跟踪那一句；
  /// `gitignore.add`：出了勾选并且勾了
  onConfirm: (target: LocationKey, gitignore: ScopeGitignore) => void;
  onCancel: () => void;
}) {
  // 选着的那一项（打开时是现在所在的）与去处（选回现在所在的就没有去处）
  const [picked, setPicked] = useState<LocationKey>(fromKey);
  const dest = scopeDest(picked, fromKey);
  const now = dest === null ? null : view(dest);
  // 密钥提醒：去处变了再问一次；回来之前记号与勾选都不出（上一次的是别的去处的），墨键等这一次回来再亮——
  // 不然没看到勾选就写进去了。问不出来（不该发生）按没有要提醒的算，写的时候后端照样再判一次
  const [keyCheck, setKeyCheck] = useState<{ key: string; hints: McpKeyHint[] } | null>(null);
  const [addGitignore, setAddGitignore] = useState(false);
  const checkKey = dest ?? "";
  useEffect(() => {
    if (dest === null) return;
    let live = true;
    keyHints(dest).then(
      (hints) => live && setKeyCheck({ key: checkKey, hints }),
      () => live && setKeyCheck({ key: checkKey, hints: [] }),
    );
    return () => {
      live = false;
    };
    // 只随去处变：`keyHints` 每次渲染都是新的函数
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkKey]);
  const hints = dest === null ? null : (keyCheck?.hints ?? null);
  const keyTip = scopeKeyHintTip(hints);
  // 目标文件已被跟踪的：不出勾选，那一句进「!」（点名是哪个文件）
  const keyTracked = scopeTrackedNote(hints);
  const checking = dest !== null && keyCheck?.key !== checkKey;
  const blocked = now?.blocked ?? null;
  // API Key 的两句（第一次暴露、目标文件已被跟踪）是一件事：短词 `含 API Key`，排在「!」最前
  const keyLines = [
    // 勾了「不随仓库提交」就不会随仓库提交了，这一句随之撤下（已被跟踪的那一句勾了也挡不住，照说）
    ...(keyTip !== null && !addGitignore ? [asSentence(t("mcp.commit.keyWarn"))] : []),
    ...(keyTracked !== null ? [asSentence(keyTracked)] : []),
  ];
  const marks: ScopeMarks =
    now === null || checking
      ? NO_MARKS
      : blocked !== null
        ? { warn: [blockedNote(blocked, now.toLabel)], git: [] }
        : {
            warn: [
              ...(keyLines.length > 0 ? [{ short: t("mcp.scope.markKey"), lines: keyLines }] : []),
              ...now.marks.warn,
            ],
            git: now.marks.git,
          };

  return (
    <Confirm
      scrollBody
      initialFocus="checked"
      title={t("mcp.scope.title", { name })}
      confirmLabel={scopeConfirmLabel(now?.toLabel ?? null, false)}
      confirmDisabledReason={scopeConfirmReason(dest, blocked, checking)}
      onConfirm={() => {
        if (dest !== null && blocked === null && !checking)
          onConfirm(dest, {
            ...askedTargets(keyCheck?.hints ?? null),
            add: keyTip !== null && addGitignore,
          });
      }}
      onCancel={onCancel}
    >
      <div className="mcp-scope">
        <ScopeDests
          places={places}
          fromKey={fromKey}
          fromName={fromName}
          picked={picked}
          onPick={(key) => {
            setPicked(key);
            setAddGitignore(false);
          }}
          rowView={rowView}
          marks={marks}
        />
        {blocked === null && !checking && keyTip !== null ? (
          <KeyHintBlock checked={addGitignore} onChange={setAddGitignore} tip={keyTip} />
        ) : null}
      </div>
    </Confirm>
  );
}
