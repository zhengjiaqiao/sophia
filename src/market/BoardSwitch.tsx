import { t } from "../i18n.ts";
import { Tabs } from "../ui/index.ts";
import { shelfTitle } from "./discoverView.ts";

/// 页头右端的「近一周热门 | 总榜」：两组都有完整数据才画（随包快照只有总榜时不画只剩一段的页签）
export function BoardSwitch({
  board,
  week,
  onChange,
}: {
  board: { weekFull?: unknown[] | null; totalFull?: unknown[] | null } | null;
  week: boolean;
  onChange: (week: boolean) => void;
}) {
  if (!board?.weekFull || !board.totalFull) return null;
  return (
    <span className="dsc-board__switch">
      <Tabs
        compact
        label={t("market.board.switch")}
        items={[
          { id: "week", label: shelfTitle(true) },
          { id: "total", label: shelfTitle(false) },
        ]}
        value={week ? "week" : "total"}
        onChange={(id) => onChange(id === "week")}
      />
    </span>
  );
}
