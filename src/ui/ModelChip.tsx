import type { CSSProperties, ReactNode } from "react";
import { t } from "../i18n.ts";
import { IconClose } from "./icons.tsx";
import { Mono } from "./Mono.tsx";
import { Tooltip } from "./Tooltip.tsx";

/// 模型片此刻的样子：平贴（默认）/ 它自己管、固定在最前的（`fixed`：`recess` 灰底、`ink-mute` 字）/
/// 排序态抬起（`lifted`：`raise-hover`、上移 2）/ 拖着跟手的那一颗（`held`：浮层投影、放大 1.04）
export type ModelChipTone = "rest" | "fixed" | "lifted" | "held";

export interface ModelChipProps {
  /// 友好名（`Opus 4.6`），原样
  name: string;
  /// 完整 id（`anthropic/claude-opus-4-6`）：片上看不到，悬停整片出提示框（等宽）
  id: string;
  /// 给了才有 ×
  onRemove?: () => void;
  /// 两家网关的同名模型都选上时片名后的 ` · 网关短名`（DESIGN「在用」）：短名 `ink-mute`，只在撞名时给
  suffix?: string | null;
  /// 名字前的单色小标志（选模型浮层已选区：提供商的标志，调用方给好）
  mark?: ReactNode;
  /// 名字用等宽 13（选模型浮层已选区，2026-10-08）；不给是 `caption` Barlow
  mono?: boolean;
  /// 排序态名字前的一段（拉手或锁 + 编号），由调用方给好；给了就收起 ×
  lead?: ReactNode;
  tone?: ModelChipTone;
  /// 排序态依次浮起时这一颗晚多少毫秒（30 一颗错开）
  liftDelay?: number;
  /// × 进不进 Tab 顺序：放在自己管键盘的一行里（选模型浮层的已选区，一个 Tab 站）时给 false
  removeFocusable?: boolean;
  /// 不出完整 id 的提示框（排序态、拖着的时候：2026-10-08 真机两个提示框同时出）
  quiet?: boolean;
}

/// 模型片（DESIGN front-matter `model-chip`，2026-09-25；2026-10-08 用在选模型浮层顶上的已选区）：白胶囊，高 26、左 10 右 8，
/// `paper` 面 + 1px `hairline` 环，13 `ink`；末尾 9px 的 ×（词表里的 `IconClose` 缩到 9，线宽仍 1.4，`ink-mute`，悬停转 `ink`，
/// 左间距 6）。与来源胶囊（灰胶囊、选中墨色）是两种东西、两种样子：不用墨、平贴不抬起，放在机面和凹面上同一个样子。
/// 例外（DESIGN「Shapes / Elevation」）：选模型浮层的排序态里能拖的片抬起（`lifted`），拖着的那一颗用浮层投影（`held`）。
/// × 的视觉 9，命中区 25。完整 id 与 × 的「移除」都走提示框（不写原生 title：悬停会弹系统灰框，2026-10-06）；
/// 指针在 × 上时只出「移除」
export function ModelChip({
  name,
  id,
  onRemove,
  suffix,
  mark,
  mono = false,
  lead,
  tone = "rest",
  liftDelay,
  removeFocusable = true,
  quiet = false,
}: ModelChipProps) {
  const full = suffix ? `${name} · ${suffix}` : name;
  const classes = ["ss-modelchip"];
  if (tone !== "rest") classes.push(`ss-modelchip--${tone}`);
  if (mono) classes.push("ss-modelchip--mono");
  const style: CSSProperties | undefined =
    tone === "lifted" && liftDelay ? { animationDelay: `${liftDelay}ms` } : undefined;
  return (
    // 完整 id 和名字只差大小写（`GPT-6-Luna` / `gpt-6-luna`）时不出提示：片上已经写着，再说一遍是噪音
    <Tooltip
      content={
        quiet || id.toLowerCase() === name.toLowerCase() ? undefined : <Mono inherit>{id}</Mono>
      }
    >
      <span className={classes.join(" ")} style={style}>
        {lead ? <span className="ss-modelchip__lead">{lead}</span> : null}
        {mark ? <span className="ss-modelchip__mark">{mark}</span> : null}
        <span className="ss-modelchip__name">
          {name}
          {suffix ? <span className="ss-modelchip__suffix">{` · ${suffix}`}</span> : null}
        </span>
        {onRemove && !lead ? (
          <Tooltip content={t("common.modelChip.remove")}>
            <button
              type="button"
              className="ss-modelchip__remove"
              aria-label={t("common.modelChip.removeNamed", { name: full })}
              tabIndex={removeFocusable ? undefined : -1}
              onClick={onRemove}
            >
              <IconClose size={9} />
            </button>
          </Tooltip>
        ) : null}
      </span>
    </Tooltip>
  );
}
