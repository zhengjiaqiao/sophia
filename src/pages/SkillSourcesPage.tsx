import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api.ts";
import { errorSentence } from "../backendError.ts";
import { t } from "../i18n.ts";
import { usePageCommand, useMenuFlag } from "../shell/menuBus.ts";
import {
  AddButton,
  BusySlot,
  Empty,
  FloatingLayer,
  FloatingToast,
  Menu,
  MenuItem,
  PushedPage,
  Toast,
  useBusyShown,
  usePushedPage,
} from "../ui/index.ts";
import type { AnchorRect } from "../layerPlace.ts";
import type { SourcesModel, ToastText } from "./sourcesModel.ts";
import { readingText, sourcesTitle } from "./sourcesView.ts";
import { SourcesSection, useSectionReports } from "./ScopedSources.tsx";
import {
  addFailedToast,
  addedToast,
  addedTrail,
  defaultChoice,
  folderName,
  scopeChoices,
} from "./skillSourcesView.ts";

/// 存放位置页（Skills，DESIGN「位置页 › 存放位置页」，2026-11-16 #638 产品负责人看画板第 10 版定；
/// 取代这一页原来与配置文件页共用的 `SourcesPage` 排法与订阅文件夹页）：
///
/// ```
/// ←  存放位置                                         [+ 文件夹]
/// 用户级                         自动同步到 [Claude Code、Codex ˅]
/// ───────────────────────────────────────────────────────────── 结构线
/// 通用仓库  57 个 skill                                  [开关]
/// WeiboAPNext  1 个 skill  [打开 ↗] [移除]               [开关]   ← 悬停这一行
/// ```
///
/// - 生效范围做节标题，一个文件夹都没订阅的范围不出节；内容区随窗口变宽到 `--panel-w`。节头「自动同步到」与每行（名字 + `N 个 skill` +
///   悬停才出的 `打开 ↗` `移除` ｜ 自动同步开关）是与配置文件页共用的分节（`ScopedSources.tsx`）
/// - `+ 文件夹`：先出菜单选范围（停在进来时表格的范围），再弹系统的文件夹选择器；加上的那一行描框、键下浮起一句带撤销
/// - 每个范围各读各的（`useSources`）：移除确认与结果小窗由那个范围画
export interface SkillSourcesPageProps {
  /// 用户级与各项目的域 key，按侧栏的次序
  keys: readonly string[];
  /// 进来时表格的范围（`全部` 时用户级）：`+ 文件夹` 的菜单停在它
  initial: string;
  placeName: (key: string) => string;
  modelOf: (key: string) => SourcesModel;
  /// 位置页每次重扫都给一个新值：各范围重读
  version: unknown;
  /// 改了开关、加了 / 移除了文件夹之后：位置页重扫
  onChange: () => Promise<void>;
  /// 加上了一个文件夹（不含开关、移除、撤销）
  onAdded?: () => void;
  onClose(): void;
  returnFocus?: () => HTMLElement | null;
  /// 应用菜单「添加 skill 文件夹…」每按一次给一个新值：展开 `+ 文件夹` 的菜单
  openMenu?: number;
}

/// 刚加上的那一行描框多久
const LANDED_MS = 2000;

const rectOf = (el: Element): AnchorRect => {
  const r = el.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
};

export function SkillSourcesPage({
  keys,
  initial,
  placeName,
  modelOf,
  version,
  onChange,
  onAdded,
  onClose,
  returnFocus,
  openMenu,
}: SkillSourcesPageProps) {
  const title = sourcesTitle();
  const page = usePushedPage(onClose);
  usePageCommand("back", page.leave);
  useMenuFlag("back", !page.leaving);

  // 各范围读回来几行（null：还在读）：决定空态、菜单里的 `还没有 skill`；哪几节开着移除确认或「自动同步到」菜单（Esc 先归它们）
  const { counts, confirming, report, loading, total } = useSectionReports(keys);
  const loadingShown = useBusyShown(loading && total === 0);

  // ---- `+ 文件夹`：菜单 → 选择器 → 订阅 → 描框 + 键下一窗（带撤销）----
  const addRef = useRef<HTMLSpanElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [landed, setLanded] = useState<{ key: string; id: string; n: number } | null>(null);
  const [toast, setToast] = useState<{
    n: number;
    text: ToastText;
    trail?: string[];
    undo?: () => void;
  } | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);
  const addKey = () => addRef.current?.querySelector("button") ?? null;
  const openMenuNow = useCallback(() => setMenuOpen(true), []);
  // 应用菜单：页面推入之后再展开（第一拍还在就地画，键不在机面上）
  useEffect(() => {
    if (openMenu === undefined) return;
    const frame = requestAnimationFrame(openMenuNow);
    return () => cancelAnimationFrame(frame);
  }, [openMenu, openMenuNow]);
  // 菜单展开时停在进来时的范围
  const focusAt = defaultChoice(keys, initial);
  useEffect(() => {
    if (!menuOpen) return;
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document
          .querySelectorAll<HTMLElement>(`[data-scope-choice]`)
          [focusAt]?.closest("button")
          ?.focus(),
      ),
    );
    return () => cancelAnimationFrame(frame);
  }, [menuOpen, focusAt]);
  useEffect(() => {
    if (landed === null) return;
    const timer = setTimeout(
      () => setLanded((now) => (now?.n === landed.n ? null : now)),
      LANDED_MS,
    );
    return () => clearTimeout(timer);
  }, [landed]);

  const addTo = async (key: string) => {
    setMenuOpen(false);
    const path = await api.pickDirectory(t("sources.skill.pickDialog"));
    if (!path) return;
    setAdding(true);
    setToast(null);
    try {
      const shown = await api.subscribeSource(key, path);
      onAdded?.();
      await onChange();
      const n = Date.now();
      setLanded({ key, id: shown.id, n });
      const undo = () => {
        setToast(null);
        setLanded(null);
        void api
          .removeSource(key, shown.id)
          .then(onChange)
          .catch((e) =>
            setToast({ n: Date.now(), text: addFailedToast(shown.label, errorSentence(e)) }),
          );
      };
      setToast({ n, text: addedToast(shown.label), trail: addedTrail(shown.skillCount), undo });
    } catch (e) {
      setToast({ n: Date.now(), text: addFailedToast(folderName(path), errorSentence(e)) });
    } finally {
      setAdding(false);
    }
  };

  const choices = scopeChoices(keys, placeName, counts);
  const menuLabel = t("sources.folder.menuTitle");
  const trigger = menuOpen ? addKey() : null;

  return (
    <PushedPage
      {...page}
      title={title}
      actions={
        <span className="scopesrc__add" ref={addRef}>
          <BusySlot busy={adding} label={t("sources.add.adding")}>
            <AddButton
              noun={t("sources.folder.noun")}
              label={t("sources.folder.addLabel")}
              onClick={() => setMenuOpen((v) => !v)}
            />
          </BusySlot>
        </span>
      }
      host={() => document.querySelector(".face")}
      covers={() => document.querySelector(".face__scroll")}
      returnFocus={returnFocus}
      // 菜单、各节的「自动同步到」菜单与移除确认开着时 Esc 先归它们
      escape={!menuOpen && confirming.size === 0}
    >
      <div className="scopesrc">
        {keys.map((key) => (
          <SourcesSection
            key={key}
            domainKey={key}
            place={placeName(key)}
            model={modelOf(key)}
            version={version}
            onChange={onChange}
            onReport={report}
            landedId={landed?.key === key ? landed.id : null}
          />
        ))}
        {total > 0 ? null : loading ? (
          loadingShown ? (
            <Empty busy description={readingText("skill")} />
          ) : null
        ) : (
          <Empty description={t("sources.page.emptyAll")} art="emptyFolder" />
        )}
      </div>
      {trigger ? (
        <FloatingLayer
          trigger={trigger}
          onClose={() => setMenuOpen(false)}
          label={menuLabel}
          align="end"
        >
          <Menu title={menuLabel}>
            {choices.map((c) => (
              <MenuItem
                key={c.key}
                count={c.empty ? t("sources.folder.emptyScope") : undefined}
                onSelect={() => void addTo(c.key)}
              >
                <span data-scope-choice="">{c.label}</span>
              </MenuItem>
            ))}
          </Menu>
        </FloatingLayer>
      ) : null}
      {toast && addRef.current
        ? createPortal(
            <FloatingToast key={toast.n} align="end" anchor={() => rectOf(addRef.current!)}>
              <Toast
                {...toast.text}
                trail={toast.trail}
                action={
                  toast.undo ? { label: t("market.action.undo"), onClick: toast.undo } : undefined
                }
                onDismiss={dismissToast}
                onClose={toast.text.tier === "notice" ? dismissToast : undefined}
              />
            </FloatingToast>,
            document.body,
          )
        : null}
    </PushedPage>
  );
}
