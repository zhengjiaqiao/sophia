import type { ReactNode } from "react";
import { t } from "../i18n.ts";
import { Button, Switch } from "../ui/index.ts";
import { SettingRow } from "./SettingRow.tsx";
import type { ReportSettings } from "../types";

/// 隐私说明：官网上线前放在公开仓库（spec 2026-10-04-reporting-feedback R15）
export const PRIVACY_URL = "https://github.com/zhengjiaqiao/sophia/blob/main/PRIVACY.md";
/// 常驻的 GitHub 入口（2026-10-05 产品负责人）：`反馈问题` 那一行灰字后的 `在 GitHub 提 ↗`，反馈小窗发送失败那一句后面也有
export const ISSUES_URL = "https://github.com/zhengjiaqiao/sophia/issues/new/choose";

/// 设置「关于」里 `版本` 之后的 `使用统计和错误报告`（spec 2026-10-04-reporting-feedback R5、R6，画板「关于 · 使用统计」B）：
/// 设置行，左栏名字与一句灰字，灰字后接句后浅键 `隐私说明 ↗`（不垫底，「 · 」隔开）；右端一个开关，默认开、随时可关
/// （关掉删安装 ID）。不弹首次告知、不加说明段落。
/// 只在这份构建、这次运行能上报时画（没有接收服务地址、DO_NOT_TRACK 都不画）；还没读回来时不画。
/// `反馈问题` 不在这一行（#313 R17：原来挤在这一行右端、和开关并排，两件不相干的事一行），见 `FeedbackRow`
export function ReportRow({
  settings,
  onChange,
  onPrivacy,
}: {
  settings: ReportSettings | null;
  onChange: (next: boolean) => void;
  onPrivacy: () => void;
}) {
  if (!settings?.available) return null;
  return (
    <SettingRow
      label={t("settings.about.report")}
      note={
        <>
          {t("settings.about.reportNote")}
          {/* 句后的浅键：不垫底，与句子之间一个「 · 」（2026-10-06）；`·` 跟着键走、不留在行尾 */}
          {" ·\u00a0"}
          <Button variant="quiet" inline onClick={onPrivacy}>
            {t("settings.about.privacy")}
          </Button>
        </>
      }
    >
      <Switch
        checked={settings.autoReport}
        onChange={onChange}
        label={t("settings.about.report")}
      />
    </SettingRow>
  );
}

/// 设置「关于」最后一行 `反馈问题`（#313 R17，画板 v6）：单独一行设置行，右端两颗紧凑键——外链默认键 `在 GitHub 提 ↗`
/// （常驻的 GitHub 入口，2026-10-05 产品负责人；2026-10-09 从句后浅键改成键，挨着 `写反馈`）与默认键 `写反馈`
/// （打开应用内反馈小窗，spec 2026-10-04-reporting-feedback R13），留在 Sophia 里的动作在最右。
/// 有接收服务就有（DO_NOT_TRACK 不管它：反馈是用户自己点的）；没有或还没读回来时整行不画。
/// 发出去之后的提示条（`feedbackNote`，调用方的 `FloatingToast`）放在键那一格里，锚在键下面
export function FeedbackRow({
  settings,
  onFeedback,
  onGithub,
  feedbackNote,
}: {
  settings: ReportSettings | null;
  /// 点 `写反馈`：打开反馈小窗
  onFeedback: () => void;
  /// 点 `在 GitHub 提`：打开仓库的新 issue 页
  onGithub: () => void;
  feedbackNote?: ReactNode;
}) {
  if (!settings?.feedback) return null;
  return (
    <SettingRow label={t("settings.about.feedback")} note={t("settings.about.feedbackNote")}>
      <Button size="compact" external onClick={onGithub}>
        {t("settings.about.github")}
      </Button>
      <span className="settings-page__check">
        <Button size="compact" onClick={onFeedback}>
          {t("settings.about.feedbackWrite")}
        </Button>
        {feedbackNote}
      </span>
    </SettingRow>
  );
}
