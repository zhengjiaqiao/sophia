import type { ReactNode, Ref } from "react";
import { useRef } from "react";
import { IconChevronDown } from "./icons.tsx";
import { Tooltip } from "./Tooltip.tsx";

/// 末位（#671，DESIGN-components「筛选片 › 末位」）：胶囊行最后一颗，同一种胶囊的长相，两种样子——
/// - `MenuChip`：`更多 ˅` 一颗键，点了开单子（`aria-haspopup="menu"` + `aria-expanded`）；单子开着时保持悬停的样子。
/// - `SlotChip`：项目名 + `˅`，两颗并排的兄弟键（不套键），中间不画分隔线。没选中时名字＝切回这个项目、`˅`＝开单子，
///   手停在 `˅` 上它自己出一个小圆底（`paper` + 1px `hairline`）；选中（墨色）时点哪里都开单子，`˅` 不另出圆底。
///   名字照胶囊的 `aria-pressed`（选中时它也开单子，再带 `aria-haspopup` / `aria-expanded`），`˅` 带读屏名。整颗不进 Tab 顺序：单子收起时焦点还给整颗（锚），当即转给 `˅`。
/// 名字截到 `--slot-name-max`（约 180）；`measure` 给量尺用：名字按上限占满、不挂提示，量出末位最宽有多宽

export interface MenuChipProps {
  children: ReactNode;
  expanded: boolean;
  onClick?: () => void;
  /// 单子锚在这颗上
  anchorRef?: Ref<HTMLButtonElement>;
}

export function MenuChip({ children, expanded, onClick, anchorRef }: MenuChipProps) {
  return (
    <button
      type="button"
      ref={anchorRef}
      className="ss-chip ss-menuchip"
      aria-haspopup="menu"
      aria-expanded={expanded}
      onClick={onClick}
    >
      {children}
      <IconChevronDown className="ss-menuchip__chevron" />
    </button>
  );
}

export interface SlotChipProps {
  name: ReactNode;
  selected: boolean;
  /// 单子开着
  open: boolean;
  /// `˅` 的读屏名
  chevronLabel: string;
  /// 悬停名字给的提示（全名与路径）
  tip?: ReactNode;
  /// 没选中时点名字
  onPick?: () => void;
  /// 点 `˅`，或选中时点名字：开 / 收单子
  onToggle?: () => void;
  /// 单子锚在整颗上（点它的两颗键不算点外面）
  anchorRef?: Ref<HTMLSpanElement>;
  /// 量尺用：名字按上限占满
  measure?: boolean;
}

export function SlotChip({
  name,
  selected,
  open,
  chevronLabel,
  tip,
  onPick,
  onToggle,
  anchorRef,
  measure,
}: SlotChipProps) {
  const chevRef = useRef<HTMLButtonElement>(null);
  const classes = ["ss-chip", "ss-slotchip"];
  if (selected) classes.push("is-selected");
  if (open) classes.push("is-open");
  const nameKey = (
    <button
      type="button"
      className="ss-slotchip__name"
      aria-pressed={selected}
      aria-haspopup={selected ? "menu" : undefined}
      aria-expanded={selected ? open : undefined}
      onClick={selected ? onToggle : onPick}
    >
      <span className={measure ? "ss-slotchip__label is-max" : "ss-slotchip__label"}>{name}</span>
    </button>
  );
  return (
    <span
      ref={anchorRef}
      className={classes.join(" ")}
      tabIndex={-1}
      onFocus={(e) => {
        if (e.target === e.currentTarget) chevRef.current?.focus();
      }}
    >
      {measure || tip === undefined ? (
        nameKey
      ) : (
        <Tooltip content={tip} fit="shrink">
          {nameKey}
        </Tooltip>
      )}
      <button
        type="button"
        ref={chevRef}
        className="ss-slotchip__chevron"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={chevronLabel}
        onClick={onToggle}
      >
        <IconChevronDown />
      </button>
    </span>
  );
}
