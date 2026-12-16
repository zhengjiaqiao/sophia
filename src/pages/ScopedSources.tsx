import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api.ts";
import { errorSentence } from "../backendError.ts";
import { logError } from "../diagnostics.ts";
import { t } from "../i18n.ts";
import { useSources, type SourcesState } from "../SourceRow.tsx";
import {
  AgentIcon,
  BusySlot,
  Button,
  FloatingLayer,
  IconChevronDown,
  Menu,
  MenuItem,
  Switch,
  Tag,
  Tooltip,
  TruncTip,
} from "../ui/index.ts";
import type { AnchorRect } from "../layerPlace.ts";
import { iconGroupBadges } from "../brandsView.ts";
import type { SyncAgent } from "../types.ts";
import type { SourceRow, SourcesModel } from "./sourcesModel.ts";
import {
  countText,
  pickAgent,
  pickFailedToast,
  syncAgentsText,
  syncBoxTip,
  syncHead,
  syncIconId,
  syncItemSub,
  syncLabel,
  syncMenuTitle,
  syncNoChoice,
  syncNone,
  syncSwitchReason,
  syncSwitchTip,
  syncTargetsLabel,
  syncTip,
} from "./skillSourcesView.ts";
import "./ScopedSources.css";

/// 存放位置页（Skills，#638 / #640）与配置文件页（MCP，#646）共用的分节（DESIGN「位置页 › 存放位置页」「配置文件页」）：
///
/// ```
/// 用户级                         自动同步到 [✳ ⎔ ˅]
/// ───────────────────────────────────────────────────────────── 结构线
/// 通用仓库  57 个 skill                                  [开关]
/// WeiboAPNext  1 个 skill  [打开 ↗] [移除]               [开关]   ← 悬停这一行
/// ```
///
/// - 生效范围做节标题，一行都没有的范围不出节
/// - 节头右侧「自动同步到」目标框：框里只画勾着的那几家的图标，点开多选这个范围同步到哪些 agent，改的是整个范围；
///   一家都没勾时写淡字 `不同步`，这一节的开关全部停用（各行的开 / 关记着，勾回来就恢复）
/// - 每行：名字 + 数 + 悬停（或键盘焦点进到这一行）才出的 `打开 ↗` 与 `移除`（自己的没有 `移除`）｜ 自动同步开关
///   （提示框点名文件与去向）。MCP 跳过来源自己那家：这一节只勾了它自己时那一行开关停用
/// - 两页只差数据源（`SourcesModel`：读、开关、勾选、移除、说法按 `noun` 取）

const rectOf = (el: Element): AnchorRect => {
  const r = el.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
};

/// 各节报给页面的：读回来几行（null：还在读）、哪几节开着移除确认或「自动同步到」菜单（Esc 先归它们）
export function useSectionReports(keys: readonly string[]) {
  const [counts, setCounts] = useState<ReadonlyMap<string, number | null>>(new Map());
  const [confirming, setConfirming] = useState<ReadonlySet<string>>(new Set());
  const report = useCallback((key: string, count: number | null, open: boolean) => {
    setCounts((prev) => (prev.get(key) === count ? prev : new Map(prev).set(key, count)));
    setConfirming((prev) => {
      if (prev.has(key) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const loading = keys.some((k) => (counts.get(k) ?? null) === null);
  const total = keys.reduce((n, k) => n + (counts.get(k) ?? 0), 0);
  return { counts, confirming, report, loading, total };
}

/// 一个生效范围的一节：自己读数据（`useSources`），一行都没有时不出节。移除确认与结果小窗由它画到 body 上
export function SourcesSection({
  domainKey,
  place,
  model,
  version,
  onChange,
  onReport,
  landedId = null,
}: {
  domainKey: string;
  place: string;
  model: SourcesModel;
  version: unknown;
  onChange: () => Promise<void>;
  onReport: (key: string, count: number | null, confirming: boolean) => void;
  /// 刚加上的那一行（存放位置页 `+ 文件夹`）：描框
  landedId?: string | null;
}) {
  const sources = useSources({
    model,
    domain: { key: domainKey, label: place },
    version,
    onChange,
    onRemoved: () => undefined,
  });
  const { claimHost } = sources;
  useEffect(() => claimHost(), [claimHost]);
  const rows = sources.data?.rows ?? [];
  const count = sources.data === null ? null : rows.length;
  const boxRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const layerOpen = sources.confirming || menuOpen;
  useLayoutEffect(() => {
    onReport(domainKey, count, layerOpen);
  }, [onReport, domainKey, count, layerOpen]);

  // 点过开关、菜单里的一项，还没重读回来时按点下去的样子画；重读回来以数据为准
  const [optimistic, setOptimistic] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [picked, setPicked] = useState<SyncAgent[] | null>(null);
  useEffect(() => {
    setOptimistic(new Map());
    setPicked(null);
  }, [sources.data]);
  const loaded = sources.data?.agents;
  const agents = picked ?? loaded ?? [];
  const noun = model.noun;
  const pick = (agent: SyncAgent, on: boolean, at: Element) => {
    setPicked((now) => pickAgent(now ?? loaded ?? [], agent.id, on));
    model
      .setSyncAgent(agent.id, on)
      .then(onChange)
      .catch((e) => {
        setPicked(null);
        sources.say(pickFailedToast(agent.label, on, errorSentence(e)), rectOf(at), "end");
      });
  };
  const toggle = (row: SourceRow, on: boolean, at: Element) => {
    setOptimistic((m) => new Map(m).set(row.id, on));
    model
      .setAutoSync(row, on)
      .then(onChange)
      .catch((e) => {
        setOptimistic((m) => {
          const next = new Map(m);
          next.delete(row.id);
          return next;
        });
        sources.say(
          {
            tier: "notice",
            kind: "cannot",
            sentence: on ? "skills.folderSync.turnOnCannot" : "skills.folderSync.turnOffCannot",
            names: [row.name],
            reason: errorSentence(e),
          },
          rectOf(at),
          "end",
        );
      });
  };

  /// `打开 ↗`：在访达中显示；没打开在那颗键下说一声。提示条只写失败句，系统给的原文进日志（#320）
  const reveal = (path: string, key: Element) => {
    api.revealInDir(path).catch((e) => {
      void logError(`reveal-in-dir failed: ${String(e)}`);
      sources.say(
        { tier: "notice", kind: "cannot", sentence: "sources.page.openCannot" },
        rectOf(key),
        "start",
      );
    });
  };

  const layers =
    sources.pageHost && typeof document !== "undefined"
      ? createPortal(sources.pageHost, document.body)
      : sources.pageHost;
  if (rows.length === 0) return <>{layers}</>;
  // 一家都没得选（项目里还没有哪家 agent 的 skill 文件夹 / MCP 配置文件）：框停用、说原因，不开一个空菜单
  const noChoice = syncNoChoice(noun, agents);
  // 框里只画勾着的那几家的图标（图标与角标同 Skills 列头），名字在提示框与读屏名里
  const iconOf = (a: SyncAgent) => syncIconId(a.id, model.syncIcons);
  const on = agents.filter((a) => a.on);
  const badges = iconGroupBadges(on.map(iconOf));
  const menuTitle = syncMenuTitle(noun);
  const box = (
    <button
      type="button"
      ref={boxRef}
      className={`scopesrc__box${menuOpen ? " is-open" : ""}`}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      aria-label={syncTargetsLabel(place, agents)}
      disabled={noChoice !== undefined}
      onClick={() => setMenuOpen((v) => !v)}
    >
      {syncAgentsText(agents) === null ? (
        <span className="scopesrc__shown scopesrc__none">{syncNone()}</span>
      ) : (
        <span className="scopesrc__icons">
          {on.map((a) => (
            <AgentIcon
              key={a.id}
              id={iconOf(a)}
              name={a.label}
              size={13}
              badge={badges.get(iconOf(a))}
              labelled
            />
          ))}
        </span>
      )}
      <IconChevronDown className="scopesrc__chevron" />
    </button>
  );
  return (
    <section className="scopesrc__sec" role="table" aria-label={place}>
      <div className="scopesrc__head" role="row">
        <h2 className="scopesrc__place" role="columnheader">
          <TruncTip content={place} fit="shrink">
            <span className="scopesrc__placename">{place}</span>
          </TruncTip>
        </h2>
        <span className="scopesrc__to" role="columnheader">
          <Tooltip content={syncTip(noun)} focusable align="end">
            <span className="scopesrc__tolabel">{syncHead()}</span>
          </Tooltip>
          {noChoice ? (
            <Tooltip content={noChoice} explain focusable align="end">
              {box}
            </Tooltip>
          ) : (
            <Tooltip content={menuOpen ? undefined : syncBoxTip(agents)} align="end">
              {box}
            </Tooltip>
          )}
        </span>
      </div>
      {rows.map((row) => (
        <SourceLine
          key={row.id}
          state={sources}
          row={row}
          place={place}
          on={optimistic.get(row.id) ?? row.autoSync}
          agents={agents}
          landed={landedId === row.id}
          onToggle={toggle}
          onReveal={reveal}
        />
      ))}
      {menuOpen && boxRef.current ? (
        <FloatingLayer
          trigger={boxRef.current}
          onClose={() => setMenuOpen(false)}
          label={menuTitle}
          align="end"
        >
          <Menu title={menuTitle} maxWidth={280}>
            {agents.map((a) => (
              <MenuItem
                key={a.id}
                kind="check"
                checked={a.on}
                icon={<AgentIcon id={iconOf(a)} name={a.label} />}
                sub={syncItemSub(a)}
                onSelect={(el) => pick(a, !a.on, el)}
              >
                {a.label}
              </MenuItem>
            ))}
          </Menu>
        </FloatingLayer>
      ) : null}
      {layers}
    </section>
  );
}

/// 一行：名字 + 数 + 悬停才出的 `打开 ↗` `移除` ｜ 开关（导出给测试直接画一行）
export function SourceLine({
  state,
  row,
  place,
  on,
  agents,
  landed,
  onToggle,
  onReveal,
}: {
  state: SourcesState;
  row: SourceRow;
  place: string;
  on: boolean;
  /// 这一节同步到哪几家：开关的提示框点名去向；一家都没勾（MCP：只勾了来源自己那家）时开关停用
  agents: readonly SyncAgent[];
  landed: boolean;
  onToggle: (row: SourceRow, on: boolean, at: Element) => void;
  onReveal: (path: string, at: Element) => void;
}) {
  const lineRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLSpanElement>(null);
  const removeRef = useRef<HTMLSpanElement>(null);
  const busy = state.removeBusy?.id === row.id ? state.removeBusy.kind : null;
  const noun = state.model.noun;
  const classes = ["scopesrc__row"];
  if (landed) classes.push("is-landed");
  if (busy !== null) classes.push("is-busy");
  const label = syncLabel(place, row.name);
  const reason = row.switchReason ?? syncSwitchReason(noun, agents, row.agent);
  return (
    <div className={classes.join(" ")} ref={lineRef} role="row" data-source={row.id}>
      <span className="scopesrc__name" role="cell">
        <TruncTip content={row.name} fit="shrink">
          <span className="scopesrc__label">{row.name}</span>
        </TruncTip>
        {row.absent ? (
          <Tag tone="weak" tip={row.absent.tip}>
            {row.absent.text}
          </Tag>
        ) : (
          <span className="scopesrc__count">{countText(noun, row.items.length)}</span>
        )}
        <span className="scopesrc__acts">
          <span ref={openRef}>
            <Tooltip content={row.path} wide>
              <Button
                size="compact"
                external
                ariaLabel={t("skills.matrix.revealLabel", { path: row.path })}
                onClick={() => {
                  const key = openRef.current?.querySelector("button");
                  if (key) onReveal(row.path, key);
                }}
              >
                {t("skills.matrix.reveal")}
              </Button>
            </Tooltip>
          </span>
          {row.own ? null : (
            <span ref={removeRef}>
              <BusySlot
                busy={busy !== null}
                label={busy === "removing" ? t("sources.row.removing") : t("sources.row.planning")}
              >
                <Button
                  size="compact"
                  ariaLabel={t("sources.removeTitle", { place, name: row.name })}
                  onClick={() => {
                    const key = removeRef.current?.querySelector("button");
                    if (key && lineRef.current)
                      void state.askRemove(row, key, lineRef.current, "start");
                  }}
                >
                  {t("sources.folder.remove")}
                </Button>
              </BusySlot>
            </span>
          )}
        </span>
      </span>
      <span className="scopesrc__sync" role="cell">
        {reason ? (
          <Switch
            size="compact"
            checked={on}
            onChange={() => undefined}
            label={label}
            disabledReason={reason}
          />
        ) : (
          <Switch
            size="compact"
            checked={on}
            onChange={(next) => {
              const sw = lineRef.current?.querySelector('[role="switch"]');
              if (sw) onToggle(row, next, sw);
            }}
            label={label}
            title={syncSwitchTip(noun, place, row.name, agents, on, row.agent)}
          />
        )}
      </span>
    </div>
  );
}
