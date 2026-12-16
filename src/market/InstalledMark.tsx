/// 状态 `✓ 已安装`（DESIGN「发现与安装 › `发现` 的页面头与列表」）：对勾 `ok` 绿 + 14 `ink-faint` 字（只有对勾上绿，R23），
/// 平贴、没有键面、按不下，右沿与 `安装` 键对齐。2026-09-27 产品负责人：「已安装看起来还像是按钮」——它说的是状态，不是能按
import { t } from "../i18n";
import { IconTick } from "../ui";

/// `label`：合集全装了时的 `已全部安装`；不给是 `已安装`
export function InstalledMark({ label }: { label?: string } = {}) {
  return (
    <span className="dsc-installed">
      <IconTick />
      <span>{label ?? t("market.installed.mark")}</span>
    </span>
  );
}
