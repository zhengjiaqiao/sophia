import { t } from "../i18n.ts";
import { IconMonitor, IconMoon, IconSun, Tabs } from "../ui/index.ts";
import type { ReactNode } from "react";
import { SettingRow } from "./SettingRow.tsx";
import type { Appearance } from "../types";

/// 设置「通用」一节的「外观」一行（spec 2026-09-30-language-and-theme R1 R2，设计稿 7ZoeBtNk7RbTLKoWnPEDY8 第 3 组）：
/// 设置行（`SettingRow`）：标签与一句灰字在左，紧凑页签在右（与用量页的分段选择同一种）。
/// 页签只用图标：显示器 / 太阳 / 月亮（2026-10-09 #397，画板 MHWZN6u3UGe73AkV7DFQf6 第 1 组 A——macOS 和多数应用
/// 都这样表示深浅色，比三段文字窄一半以上），名字作读屏名与悬停提示框。选了当场生效，不设保存键
/// label 用取值函数（getter）：文案用到时才取，不在模块加载时定死
export const APPEARANCE_ITEMS: ReadonlyArray<{ id: Appearance; label: string; icon: ReactNode }> = [
  {
    id: "system",
    get label() {
      return t("settings.appearance.system");
    },
    icon: <IconMonitor />,
  },
  {
    id: "light",
    get label() {
      return t("settings.appearance.light");
    },
    icon: <IconSun />,
  },
  {
    id: "dark",
    get label() {
      return t("settings.appearance.dark");
    },
    icon: <IconMoon />,
  },
];

export function AppearanceRow({
  value,
  onChange,
}: {
  value: Appearance;
  onChange: (next: Appearance) => void;
}) {
  return (
    <SettingRow label={t("settings.appearance.label")} note={t("settings.appearance.hint")}>
      <Tabs
        compact
        iconOnly
        label={t("settings.appearance.label")}
        items={APPEARANCE_ITEMS}
        value={value}
        onChange={onChange}
      />
    </SettingRow>
  );
}
