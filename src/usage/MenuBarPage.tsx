import { useRef, type ReactNode } from "react";
import { t, tn } from "../i18n.ts";
import { usePageCommand, useMenuFlag } from "../shell/menuBus.ts";
import type {
  MenuBarLayout,
  StackedSize,
  UsageItemKey,
  UsageRefresh,
  UsageSettings,
  UsageView,
} from "../types.ts";
import {
  AgentIcon,
  Chip,
  FadeViewport,
  PushedPage,
  Tabs,
  useEdgeFades,
  usePushedPage,
  type TabItem,
} from "../ui/index.ts";
import { MenuBarPreview } from "./MenuBarPreview.tsx";
import {
  MAX_MENU_BAR_ITEMS,
  agentChoices,
  agentDisplay,
  choosePrimary,
  displayLayout,
  menuBarAgents,
  primaryOptions,
  secondaryOptions,
  setAgentDisplay,
  setLayout,
  shownPrimary,
  shownSecondary,
  toggleMenuBarAgent,
  usageItemBrand,
  usageItemName,
  windowCount,
} from "./usageView.ts";
import "./UsagePage.css";

/// 推入页「菜单栏显示用量」（从用量页的菜单栏卡推入；DESIGN「用量 › 推入页」，画板 3ppRC731PkZLPejQYpnaRu
/// 第 14 版的布局 v2，#353）：
/// - 页面头 `←` + 页面名；下一行左边菜单栏小样（关着时调淡）、右端「刷新」滑槽。这一行在滚动区外，跟页面头一起不动，
///   改什么小样当场跟着变；滚动区里 Tab 走到的控件不会被它挡住
/// - 「显示哪些」：一排胶囊（页面顺序），选中墨色；下面「最多 2 项」。满了其余照常，按下当即说原因。
///   取消最后一项＝关、关着时选上一项就开（core `settle_menu_bar`）
/// - 每家一节（只列选中的，单列、节间 48）：节名标志 + 名字，右端「显示」`一个 ｜ 两个并排 ｜ 两行叠放`（菜单栏上两项时没有并排）；
///   下面设置行：一个 → 窗口；并排 → 左边、右边；叠放 → 上一行、下一行、字号。只有一个窗口的节名右端灰字写窗口名
/// 改了就生效，没有保存键。返回：`←`、Esc、菜单「返回」（⌘[），焦点回到用量页的菜单栏卡

export function MenuBarPage({
  view,
  onChange,
  host,
  covers,
  returnFocus,
  onClose,
}: {
  view: UsageView;
  onChange: (next: UsageSettings) => void;
  host?: () => Element | null;
  covers?: () => Element | null;
  returnFocus?: () => HTMLElement | null;
  onClose: () => void;
}) {
  const pushed = usePushedPage(onClose);
  usePageCommand("back", pushed.leave);
  useMenuFlag("back", !pushed.leaving);
  return (
    <PushedPage
      {...pushed}
      title={t("usage.menubar.title")}
      host={host}
      covers={covers}
      returnFocus={returnFocus}
    >
      <MenuBarSettings view={view} onChange={onChange} />
    </PushedPage>
  );
}

const refreshItems = (): ReadonlyArray<TabItem<UsageRefresh>> => [
  { id: "auto", label: t("usage.refresh.auto"), tip: t("usage.refresh.autoHint") },
  { id: "off", label: t("usage.refresh.off"), tip: t("usage.refresh.onOpenHint") },
  { id: "5", label: tn("usage.refresh.minutes", 5) },
  { id: "10", label: tn("usage.refresh.minutes", 10) },
  { id: "15", label: tn("usage.refresh.minutes", 15) },
];

const sizeItems = (): ReadonlyArray<TabItem<StackedSize>> => [
  { id: "small", label: t("usage.size.small") },
  { id: "medium", label: t("usage.size.medium") },
  { id: "large", label: t("usage.size.large") },
];

/// 推入页的内容（测试直接渲染它）：吸顶的那一行 + 滚动区（显示哪些、每家一节）
export function MenuBarSettings({
  view,
  onChange,
}: {
  view: UsageView;
  onChange: (next: UsageSettings) => void;
}) {
  const s = view.settings;
  const scroll = useRef<HTMLDivElement>(null);
  const fade = useEdgeFades(scroll);
  const choices = agentChoices(view);
  return (
    <>
      <div className="usage-mbpage__bar">
        <span className={`usage-mbpage__preview${s.menuBarEnabled ? "" : " is-off"}`}>
          <MenuBarPreview menuBar={view.menuBar} />
        </span>
        <span className="usage-mbpage__refresh">
          <span className="usage-mbpage__rlabel" aria-hidden="true">
            {t("usage.refresh.label")}
          </span>
          <Tabs
            compact
            label={t("usage.refresh.label")}
            items={refreshItems()}
            value={s.refresh}
            onChange={(refresh) => onChange({ ...s, refresh })}
          />
        </span>
      </div>
      <FadeViewport fade={fade} tone="face" className="usage-mbpage__fade">
        <div ref={scroll} className="usage-mbpage__scroll">
          <section className="usage-mbpage__sec" aria-label={t("usage.agents.title")}>
            <h2 className="usage-page__secname">{t("usage.agents.title")}</h2>
            {choices.length === 0 ? (
              <p className="usage-page__hint">{t("usage.signedIn.none")}</p>
            ) : (
              <>
                <div
                  className="usage-mbpage__chips"
                  role="group"
                  aria-label={t("usage.agents.title")}
                >
                  {choices.map((c) => (
                    <Chip
                      key={c.id}
                      selected={c.selected}
                      refuseReason={c.refuseReason ?? undefined}
                      onClick={() => onChange(toggleMenuBarAgent(s, view.signedIn, c.id))}
                    >
                      <span className="usage-page__agent">
                        <AgentIcon id={c.brand} name={c.name} size={14} />
                        {c.name}
                      </span>
                    </Chip>
                  ))}
                </div>
                <p className="usage-page__hint usage-mbpage__max">
                  {tn("usage.agents.max", MAX_MENU_BAR_ITEMS)}
                </p>
              </>
            )}
          </section>
          <div className="usage-mbpage__items">
            {menuBarAgents(view).map((key) => (
              <ItemSection key={key} view={view} itemKey={key} onChange={onChange} />
            ))}
          </div>
        </div>
      </FadeViewport>
    </>
  );
}

/// 一行设置：名字在左、控件在右（行上下 18，只在行与行之间画线）
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="usage-mbpage__row">
      <span className="usage-mbpage__rowname">{label}</span>
      {children}
    </div>
  );
}

/// 每家一节：节名 ……「显示」；下面按排法出窗口行
function ItemSection({
  view,
  itemKey: key,
  onChange,
}: {
  view: UsageView;
  itemKey: UsageItemKey;
  onChange: (next: UsageSettings) => void;
}) {
  const name = usageItemName(view, key);
  const count = windowCount(view, key);
  const layout = displayLayout(view, key);
  const primary = shownPrimary(view, key);
  const secondary = shownSecondary(view, key);
  const d = agentDisplay(view.settings, key);
  const rowLabel = (row: string) => t("usage.display.rowLabel", { name, row });
  const layoutItems: TabItem<MenuBarLayout>[] = [
    { id: "one", label: t("usage.display.one") },
    // 菜单栏上已有两项时没有「两个并排」：放不下（选过并排的那一家按叠放画，记着原来的选择）
    ...(view.sideBySideAllowed
      ? [{ id: "sideBySide" as const, label: t("usage.display.sideBySide") }]
      : []),
    { id: "stacked", label: t("usage.display.stacked") },
  ];
  const primaryRow = (row: string) =>
    primary !== null ? (
      <Row label={row}>
        <Tabs
          compact
          label={rowLabel(row)}
          items={primaryOptions(view, key)}
          value={primary}
          onChange={(v) => onChange(choosePrimary(view, key, v))}
        />
      </Row>
    ) : null;
  const secondaryRow = (row: string) =>
    secondary !== null ? (
      <Row label={row}>
        <Tabs
          compact
          label={rowLabel(row)}
          items={secondaryOptions(view, key)}
          value={secondary}
          onChange={(v) => onChange(setAgentDisplay(view.settings, key, { secondary: v }))}
        />
      </Row>
    ) : null;
  const onlyWindow = count === 1 ? primaryOptions(view, key)[0] : undefined;
  // 余额类（#351）：没有窗口可排，节名右端灰字写「余额」
  const balance = view.items.find((i) => i.key === key)?.balance ?? null;
  return (
    <section className="usage-mbpage__item" aria-label={name}>
      <div className="usage-mbpage__ihead">
        <h3 className="usage-mbpage__iname">
          <AgentIcon id={usageItemBrand(view, key)} name={name} size={16} />
          {name}
        </h3>
        {count > 1 ? (
          <Tabs
            compact
            label={t("usage.display.layoutLabel", { name })}
            items={layoutItems}
            value={layout}
            onChange={(next) => onChange(setLayout(view, key, next))}
          />
        ) : onlyWindow ? (
          // 只有一个窗口（Codex 的「本周」）：没得排、没得选，节名右端灰字写它
          <span className="usage-mbpage__ival">{onlyWindow.label}</span>
        ) : balance ? (
          <span className="usage-mbpage__ival">{balance.label}</span>
        ) : null}
      </div>
      {count > 1 ? (
        <div>
          {layout === "one" ? primaryRow(t("usage.display.window")) : null}
          {layout === "sideBySide" ? (
            <>
              {primaryRow(t("usage.display.left"))}
              {secondaryRow(t("usage.display.right"))}
            </>
          ) : null}
          {layout === "stacked" ? (
            <>
              {primaryRow(t("usage.display.top"))}
              {secondaryRow(t("usage.display.bottom"))}
              <Row label={t("usage.display.size")}>
                <Tabs
                  compact
                  label={t("usage.display.sizeLabel", { name })}
                  items={sizeItems()}
                  value={d.stackedSize}
                  onChange={(stackedSize) =>
                    onChange(setAgentDisplay(view.settings, key, { stackedSize }))
                  }
                />
              </Row>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
