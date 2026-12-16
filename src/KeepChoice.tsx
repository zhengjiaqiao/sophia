import { useRef } from "react";
import type { ReactNode } from "react";
import { t } from "./i18n.ts";
import type { AnchorRect } from "./layerPlace.ts";
import { BusySlot, Button, Tooltip } from "./ui/index.ts";

/// 抽屉里「几份只留一份」那一段（#591 画板 F5D，MCP 两处都有与 skill 同名几份共用）：一段话说几处各有一份、
/// 哪里不一样、推荐留哪份与为什么，下面并排几颗键——推荐的那颗在前、是墨键，键里带一个小字「推荐」；
/// 其余默认键紧凑，键宽随字。没有键（skill 三份以上）时只有那段话
export interface KeepChoiceKey {
  id: string;
  label: string;
  recommended?: boolean;
  ariaLabel?: string;
  /// 悬停的提示框（`另一份移到废纸篓，先确认`）
  tip?: string;
  /// 按不了的原因：键灰着，悬停与按下说原因
  disabledReason?: string;
  /// 按下之后在等（skill 先体检）：给了就常驻一层 `BusySlot`，键不在忙闲之间重挂（#440）
  busy?: { on: boolean; label: string };
}

export function KeepChoice({
  para,
  keys,
  onPress,
}: {
  para: ReactNode;
  keys: KeepChoiceKey[];
  /// `at`：被按下的这颗键的位置（结果的提示小窗锚在这里）
  onPress: (id: string, at: AnchorRect) => void;
}) {
  return (
    <>
      <div className="mx-detail__desc">{para}</div>
      {keys.length > 0 ? (
        <div className="mx-keepone">
          {keys.map((key) => (
            <ChoiceKey key={key.id} spec={key} onPress={(at) => onPress(key.id, at)} />
          ))}
        </div>
      ) : null}
    </>
  );
}

function ChoiceKey({ spec, onPress }: { spec: KeepChoiceKey; onPress: (at: AnchorRect) => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const label = (
    <>
      {spec.label}
      {spec.recommended ? <span className="mx-keepone__rec">{t("common.recommended")}</span> : null}
    </>
  );
  if (spec.disabledReason !== undefined)
    return (
      <Button
        size="compact"
        variant={spec.recommended ? "primary" : undefined}
        disabled
        disabledReason={spec.disabledReason}
        ariaLabel={spec.ariaLabel}
      >
        {label}
      </Button>
    );
  const button = (
    <Button
      size="compact"
      variant={spec.recommended ? "primary" : undefined}
      ariaLabel={spec.ariaLabel}
      onClick={() => {
        if (spec.busy?.on) return;
        const k = ref.current?.getBoundingClientRect();
        if (k) onPress({ top: k.top, left: k.left, right: k.right, bottom: k.bottom });
      }}
    >
      {label}
    </Button>
  );
  const slot = (
    <span ref={ref}>
      {spec.busy ? (
        <BusySlot busy={spec.busy.on} label={spec.busy.label}>
          {button}
        </BusySlot>
      ) : (
        button
      )}
    </span>
  );
  return spec.tip ? <Tooltip content={spec.tip}>{slot}</Tooltip> : slot;
}
