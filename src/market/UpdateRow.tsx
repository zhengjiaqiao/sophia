import { openUrl } from "@tauri-apps/plugin-opener";
import { t } from "../i18n.ts";
import { BusySlot, Button, FloatingToast, IconDownload, Toast, useBusyShown } from "../ui/index.ts";
import type { UpdateInfo } from "../types.ts";
import { drawerLine, lastFailedLine } from "./updateView.ts";
import "./Update.css";

export interface UpdateDrawerLineProps {
  info: UpdateInfo;
  /// 最近一次没更新成的原因（#605）：末尾另起一句 `上次没更新成：原因`
  failed?: string;
}

/// 行抽屉的末行（DESIGN「位置页 › 表格」skill 抽屉）：`有新版本 · 看改动 ↗`
/// （句后浅键 `inline`，打开这个文件夹在 GitHub 上的提交记录；#673）。来自哪个仓库写在上一行的 `来自 owner/repo ↗`
/// （#692：来自只说一次）。`更新` 键常驻在行上（`UpdateKey`），同一个动作只放一处
export function UpdateDrawerLine({ info, failed }: UpdateDrawerLineProps) {
  const line = drawerLine(info);
  return (
    <div className="update-line">
      <span className="update-line__text">
        {line.text}
        {/* 外链是这一行的最后一项：与前面同样一个 · 隔开，· 跟着键走、折行时不孤零零留在行尾 */}
        <span className="update-line__leave">
          <span className="update-line__sep">·</span>
          <Button variant="quiet" inline onClick={() => void openUrl(line.url)} title={line.url}>
            {t("market.update.viewChanges")}
          </Button>
        </span>
      </span>
      {failed ? <span className="update-line__failed">{lastFailedLine(failed)}</span> : null}
    </div>
  );
}

/// 行上那颗键此刻的样子（#619，DESIGN「有更新 › 每一行跟着进度当场变」）：
/// - `idle`：能按
/// - `updating`：这一行在更新，过了门槛原位换成刻度 + `正在更新`（`BusySlot` 替换形态，键盘按下的那一句接住焦点）
/// - `queued`：排在这一批里、还没轮到
/// - `blocked`：别处在更新（另一行、`全部更新` 进行中这一批里没成的、不在这一批里的）
/// 后两种键留在原位、锁住，过了门槛变淡；留在 Tab 顺序里（`ariaDisabledReason`），按下 / 停上去说原因，不静默吞掉点击
export type UpdateKeyPhase = "idle" | "updating" | "queued" | "blocked";

export interface UpdateKeyProps {
  info: UpdateInfo;
  onUpdate: () => void;
  phase?: UpdateKeyPhase;
  /// 在这里按下之后要说的一句（`GitHub 暂时限流，稍后再试`），浮在这颗键下
  notice?: string | null;
  noticeAt?: number;
  onNoticeDone?: () => void;
}

/// 有更新的行上常驻的 `更新` 键（DESIGN「发现与安装 › 有更新」）：平贴纸面键（`Button flat`）+ 下载图标 12
/// （同侧栏 Sophia 更新键的 `IconDownload`），经 `Matrix` 的常显槽 `alwaysAction`（排在拉手前），点了直接走更新
export function UpdateKey({
  info,
  onUpdate,
  phase = "idle",
  notice = null,
  noticeAt,
  onNoticeDone,
}: UpdateKeyProps) {
  const reason =
    phase === "idle"
      ? undefined
      : phase === "queued"
        ? t("market.update.queued")
        : t("market.busy.updating");
  // 变淡同 `BusySlot dim`（--busy-dim、同一个门槛），但不锁指针：键自己 aria-disabled，按下 / 停上去要说原因。
  // 正在更新也算在里面：排队中轮到它时，门槛前键仍是淡的，不先亮回来再换成刻度（真机逐帧看到过这一闪）
  const dim = useBusyShown(phase !== "idle");
  return (
    <span className="update-key">
      {/* 两层包都常驻、忙闲只换 prop：键不因换样子重挂，焦点不丢（DESIGN-components「忙碌」焦点一条） */}
      <BusySlot busy={phase === "updating"} label={t("market.busy.updating")}>
        <span className={dim ? "update-key__key is-dim" : "update-key__key"}>
          <Button
            flat
            size="compact"
            icon={<IconDownload size={12} />}
            onClick={onUpdate}
            ariaDisabledReason={reason}
            ariaLabel={t("market.update.ariaUpdate", { name: info.name })}
          >
            {t("market.update.action")}
          </Button>
        </span>
      </BusySlot>
      {notice !== null ? (
        <FloatingToast key={noticeAt} align="start">
          <Toast kind="cannot" message={notice} onDismiss={onNoticeDone} />
        </FloatingToast>
      ) : null}
    </span>
  );
}
