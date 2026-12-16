import { t } from "../i18n.ts";
import { NoticePanel } from "../ui/NoticePanel.tsx";
import type { AppUpdatePhase } from "../appUpdate.ts";

/// 设置›关于里 Sophia 自己的更新待办条（有新版本 / 下载中 / 已安装重启，DESIGN「设置 › 检查更新」）：
/// 左端是 `new` 蓝点，不是 `!`（#407）。读屏主动念的只有那一句（`announce`），下载百分比在 `busy` 里、
/// 不在 live 区，不会逐次念出来
export function UpdatePending({
  update,
  onInstall,
  onRelaunch,
  onLater,
}: {
  update: Extract<AppUpdatePhase, { kind: "available" | "downloading" | "installed" }>;
  onInstall: () => void;
  onRelaunch: () => void;
  onLater: () => void;
}) {
  const later = { label: t("settings.update.later"), onClick: onLater };
  if (update.kind === "installed") {
    const message = t("settings.update.installed", { version: update.version });
    return (
      <NoticePanel
        scope="section"
        mark="new"
        announce={message}
        message={message}
        action={{ label: t("settings.update.restart"), onClick: onRelaunch }}
        secondary={later}
      />
    );
  }
  const { version } = update;
  const busy =
    update.kind === "downloading"
      ? t("settings.update.downloading", { version }) +
        (update.percent === null ? "" : " · " + update.percent + "%")
      : undefined;
  const message = t("settings.update.available", { version });
  return (
    <NoticePanel
      scope="section"
      mark="new"
      announce={
        update.kind === "downloading" ? t("settings.update.downloading", { version }) : message
      }
      message={message}
      busy={busy}
      action={{ label: t("settings.update.install"), onClick: onInstall }}
      secondary={later}
    />
  );
}
