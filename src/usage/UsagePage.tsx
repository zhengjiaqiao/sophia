import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "../api.ts";
import { t, useOnLocaleChange } from "../i18n.ts";
import type {
  UsageDisplayMode,
  UsageItemKey,
  UsageItemView,
  UsageSettings,
  UsageView,
} from "../types.ts";
import { AgentIcon, Empty, PageHead, PageTitle, Switch, Tabs } from "../ui/index.ts";
import { MenuBarPreview } from "./MenuBarPreview.tsx";
import { MenuBarPage } from "./MenuBarPage.tsx";

export { MenuBarPreview };
import {
  UsageWindows,
  useClaudeConnect,
  useUsageRetry,
  type ConnectHandlers,
} from "./UsageWindows.tsx";
import "./UsagePage.css";

/// 用量页（侧栏「用量」⌘4；DESIGN「用量 › 用量页」，spec #322「界面 › 用量页」，画板 3ppRC731PkZLPejQYpnaRu 第 14 版，#352）：
/// 页面头「用量」+ 右端「剩余 ｜ 已用」；下面三节「菜单栏 ｜ Agent ｜ 模型提供商」（节名 17 / 600，页面头到第一节 24、节间 48）。
/// - 「菜单栏」：一张与读数卡同大的线框卡（两列网格的左格）——卡头「菜单栏显示用量 …… [开关]」，卡身菜单栏小样 + `›`；
///   点卡（开关以外）推入「菜单栏显示用量」一页。关着时小样整体调淡（画的仍是配好的那一截）
/// - 「Agent」「模型提供商」：一项一张读数卡，两列；卡头标志 + 名字 ……… 更新时间；一个窗口一行 + 用量条
/// 改了就存（`usage_set_settings`），调度与菜单栏立即生效

/// 面板开着时倒计时与「N 分钟前更新」按分钟走：到点重读一次
const TICK_MS = 60_000;

/// 推入页挂在机面上、盖住机面的滚动区（同模型页的提供商页）
const FACE = () => document.querySelector(".face");
const FACE_SCROLL = () => document.querySelector(".face__scroll");

export function UsagePage({ onError }: { onError: (message: string) => void }) {
  const [view, setView] = useState<UsageView | null>(null);
  const [menuBarOpen, setMenuBarOpen] = useState(false);
  const alive = useRef(true);

  const read = useCallback(
    async (opened: boolean) => {
      try {
        const next = await api.usageView(opened);
        if (alive.current) setView(next);
      } catch (error) {
        if (alive.current) onError(String(error));
      }
    },
    [onError],
  );

  // 换了界面语言：视图里的文字是后端按语言算好的，重读（不补取）
  useOnLocaleChange(() => void read(false));

  // 读数卡原因行的「再试一次」：跑完先重读（不补取）把新数画上，再收回「正在读取」
  const reread = useCallback(() => read(false), [read]);
  const { retry, retrying } = useUsageRetry(reread);
  // Claude 卡的「登录 Claude Code」（#608）
  const connect = useClaudeConnect(reread, onError);

  useEffect(() => {
    alive.current = true;
    // 打开这一页：顺带补取一次（R6），新数经 usage-changed 到
    void read(true);
    const pending = listen("usage-changed", () => void read(false));
    const timer = window.setInterval(() => void read(false), TICK_MS);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      void pending.then((un) => un());
      // 离开用量页：刚登上时那一行「已登录为 邮箱」看过了，收起（#608 画板 B1）
      void api.usageConnectSeen().catch(() => undefined);
    };
  }, [read]);

  /// 改了就存：先画上去，存完重读一次（后端会按规则理顺开关与选中的项，小样、托盘的文字按新设置重算）
  const save = async (next: UsageSettings) => {
    setView((v) => (v ? { ...v, settings: next } : v));
    try {
      await api.usageSetSettings(next);
    } catch (error) {
      onError(String(error));
    }
    await read(false);
  };

  return (
    <div className="usage-page">
      <PageHead
        lead={<PageTitle>{t("usage.page.title")}</PageTitle>}
        actions={
          view ? (
            <UsageModeTabs settings={view.settings} onChange={(next) => void save(next)} />
          ) : null
        }
      >
        {view ? (
          <UsageBody
            view={view}
            onChange={(next) => void save(next)}
            onRetry={(key) => void retry(key)}
            retrying={retrying}
            connect={connect}
            onOpenMenuBar={() => setMenuBarOpen(true)}
          />
        ) : null}
      </PageHead>
      {menuBarOpen && view ? (
        <MenuBarPage
          view={view}
          onChange={(next) => void save(next)}
          host={FACE}
          covers={FACE_SCROLL}
          // 焦点还给入口那张卡（鼠标点进来时进页前的焦点是 body）
          returnFocus={() => document.querySelector<HTMLElement>(".usage-mbcard__open")}
          onClose={() => setMenuBarOpen(false)}
        />
      ) : null}
    </div>
  );
}

/// 页面头右端「剩余 ｜ 已用」（原菜单栏设置里的「数字」挪来）：读数卡、菜单栏小样、菜单栏一起跟着变
export function UsageModeTabs({
  settings,
  onChange,
}: {
  settings: UsageSettings;
  onChange: (next: UsageSettings) => void;
}) {
  const items: ReadonlyArray<{ id: UsageDisplayMode; label: string }> = [
    { id: "remaining", label: t("usage.mode.remaining") },
    { id: "used", label: t("usage.mode.used") },
  ];
  return (
    <Tabs
      compact
      label={t("usage.mode.label")}
      items={items}
      value={settings.displayMode}
      onChange={(displayMode) => onChange({ ...settings, displayMode })}
    />
  );
}

/// 空态插图的上沿按机面上沿量（`Empty above`）：「Agent」节名下紧跟，图离节名 24
/// （节名下外距 12 + 空态上内边距 230 − 218 = 12）
const EMPTY_ABOVE = 218;

/// 页的内容（取数与保存之外的全部，测试直接渲染它）：三节「菜单栏 ｜ Agent ｜ 模型提供商」。
/// 「模型提供商」一节只在有提供商的读数时出；一项都没有时「Agent」节下是空态（插图 + 一句），
/// 只有模型提供商的读数时「Agent」节下写一句
export function UsageBody({
  view,
  onChange,
  onRetry,
  retrying = () => false,
  connect,
  onOpenMenuBar,
}: {
  view: UsageView;
  onChange: (next: UsageSettings) => void;
  /// 读数卡原因行右端的「再试一次」；不给就只写原因
  onRetry?: (key: UsageItemKey) => void;
  /// 这一项的「再试一次」正在跑
  retrying?: (key: UsageItemKey) => boolean;
  /// Claude 卡的「登录 Claude Code」；不给就只写句子
  connect?: ConnectHandlers;
  /// 点菜单栏卡：推入「菜单栏显示用量」
  onOpenMenuBar?: () => void;
}) {
  const agents = view.items.filter((i) => i.group === "agent");
  const providers = view.items.filter((i) => i.group === "provider");
  const card = (item: UsageItemView) => (
    <ReadingCard
      key={item.id}
      item={item}
      retrying={retrying(item.key)}
      onRetry={onRetry ? () => onRetry(item.key) : undefined}
      connect={connect}
    />
  );
  return (
    <div className="usage-page__body">
      <section className="usage-page__sec" aria-label={t("usage.section.menubar")}>
        <h2 className="usage-page__secname">{t("usage.section.menubar")}</h2>
        <div className="usage-page__cards">
          <MenuBarCard view={view} onChange={onChange} onOpen={onOpenMenuBar} />
        </div>
      </section>
      <section className="usage-page__sec" aria-label={t("usage.section.agent")}>
        <h2 className="usage-page__secname">{t("usage.section.agent")}</h2>
        {view.items.length === 0 ? (
          // 一家都没登录、也没有模型提供商的读数（#472 Q4）：空态组件——插图 + 一句，不给键（#608：Claude 没装时
          // 不替用户装；装了没登录的 Claude 有自己的卡和登录键，走不到这里）
          <Empty art="noProviders" above={EMPTY_ABOVE} description={t("usage.signedIn.none")} />
        ) : agents.length === 0 ? (
          <p className="usage-page__hint">{t("usage.signedIn.none")}</p>
        ) : (
          <div className="usage-page__cards">{agents.map(card)}</div>
        )}
      </section>
      {providers.length > 0 ? (
        <section className="usage-page__sec" aria-label={t("usage.section.provider")}>
          <h2 className="usage-page__secname">{t("usage.section.provider")}</h2>
          <div className="usage-page__cards">{providers.map(card)}</div>
        </section>
      ) : null}
    </div>
  );
}

/// 「菜单栏」节里那张卡：卡头「菜单栏显示用量 …… [开关]」，卡身菜单栏小样 + `›`。
/// 整张卡可点（开关以外）推入设置页：指针点在卡上哪里都推入（点在开关上只拨开关）；键盘与读屏走卡身那颗按钮
/// （「菜单栏显示用量设置」，回车时它的 click 冒泡到卡上）。开关不套进按钮里，读屏里是两样东西；
/// DOM 先后与看到的一致：先卡头的开关，再卡身的按钮
function MenuBarCard({
  view,
  onChange,
  onOpen,
}: {
  view: UsageView;
  onChange: (next: UsageSettings) => void;
  onOpen?: () => void;
}) {
  const s = view.settings;
  return (
    <div
      className="usage-mbcard"
      onClick={(event) => {
        if ((event.target as Element).closest(".usage-mbcard__switch")) return;
        onOpen?.();
      }}
    >
      <div className="usage-mbcard__head">
        <span className="usage-mbcard__name">{t("usage.menubar.title")}</span>
        <span className="usage-mbcard__switch">
          <Switch
            checked={s.menuBarEnabled}
            label={t("usage.menubar.title")}
            onChange={(on) => onChange({ ...s, menuBarEnabled: on })}
          />
        </span>
      </div>
      <button type="button" className="usage-mbcard__open" aria-label={t("usage.menubar.open")}>
        <span className={`usage-mbcard__preview${s.menuBarEnabled ? "" : " is-off"}`}>
          <MenuBarPreview menuBar={view.menuBar} />
        </span>
        <span className="usage-mbcard__chevron" aria-hidden="true">
          ›
        </span>
      </button>
    </div>
  );
}

/// 一项一张读数卡：卡头 16 的标志 + 名字（15 / 500）……… 更新时间；下面各窗口与一句状态。
/// 读不到新数时（过期、提供商出错、原因行在、又不是 Claude 待登录）读数调淡，原因照常墨色
function ReadingCard({
  item,
  retrying,
  onRetry,
  connect,
}: {
  item: UsageItemView;
  retrying: boolean;
  onRetry?: () => void;
  connect?: ConnectHandlers;
}) {
  return (
    <article
      className={`usage-card${item.dim ? " is-dim" : ""}`}
      aria-label={t("usage.now.colLabel", { name: item.name })}
    >
      <div className="usage-card__head">
        <span className="usage-card__name">
          <AgentIcon id={item.brand} name={item.name} size={16} />
          {item.name}
        </span>
        {item.updatedText ? <span className="usage-card__updated">{item.updatedText}</span> : null}
      </div>
      {/* 账号与来源（#606 画板 2A）：名字下一行，弱字，不是控件 */}
      {item.accountText ? <p className="usage-card__account">{item.accountText}</p> : null}
      <UsageWindows usage={item} retrying={retrying} onRetry={onRetry} connect={connect} />
    </article>
  );
}
