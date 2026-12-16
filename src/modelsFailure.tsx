import { parseBackendError } from "./backendError.ts";
import { copyDetails } from "./diagnostics.ts";
import { t } from "./i18n.ts";
import type { Failure } from "./modelsView.ts";
import { NoticePanel } from "./ui/index.ts";

export type { Failure };

export function failureOf(error: unknown): Failure {
  const parsed = parseBackendError(String(error));
  return { reason: parsed.message, detail: parsed.detail };
}

/// 行下灰面板：主句 + 原因 + `再试一次`，有原文时左端是「!」
export function FailurePanel({
  message,
  failure,
  retry,
  onClose,
}: {
  message: string;
  failure: Failure;
  retry: () => void;
  onClose: () => void;
}) {
  return (
    <NoticePanel
      message={message}
      reason={failure.reason}
      technical={failure.detail}
      onCopy={(text) => copyDetails(text)}
      action={{ label: t("models.notice.retry"), onClick: retry }}
      onClose={onClose}
    />
  );
}
