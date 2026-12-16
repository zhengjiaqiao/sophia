/// 位置页（SKILLS / MCP）的页面头左端与筛选行（spec 2026-09-27-skill-mcp-market R1 R2；DESIGN「位置页 › 页面头」
/// 「筛选行」「末位」）：
/// - 页面头左端的滑槽 `我的 ｜ 发现`（`FaceTabs`），两页各记各的，状态归壳（shell/nav.ts）；
/// - `我的` 下页面头下 10 的一行（`FilterRow`）：左 `生效范围` 胶囊（`全部` `用户级` + 最近活跃的项目 + 末位），
///   右端 `存放位置：全部 ▾` 下拉（`SourcePicker`，状态归各页，`useSourceFilter`）；Skills 页在它左边还有
///   `来源：全部 ▾`（`FromPicker`，`useFromFilter`，#692；常驻，#704）。这一行不折行。
/// 带业务状态（项目列表、各位置的个数），所以是页面层组件，不进 `src/ui`（DESIGN「不进组件库、在页面层合并的」）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  Chip,
  ChipRow,
  FloatingLayer,
  IconChevronDown,
  Menu,
  MenuChip,
  MenuItem,
  MenuSeparator,
  Mono,
  SlotChip,
  Tabs,
  TextField,
  TipLines,
  Tooltip,
  TruncTip,
} from "./ui/index.ts";
import { isProjectKey, type Face, type Location, type ProjectKey } from "./shell/nav.ts";
import {
  MAX_CHIPS,
  chipProjects,
  chipRoom,
  dupNotes,
  fitChips,
  listProjects,
  listSearchable,
  measuredProjects,
  trackSlot,
  resolveSource,
  slotView,
  sourceOptions,
  type ScopeProject,
  type SourceOption,
} from "./scopeView.ts";
import {
  UNKNOWN_FROM,
  fromKey,
  fromOptions,
  fromSearchable,
  matchFrom,
  resolveFrom,
  type FromOption,
} from "./skillFromView.ts";
import type { SkillFrom } from "./types.ts";
import { OwnerAvatar } from "./market/OwnerAvatar.tsx";
import { t, tn } from "./i18n.ts";
import "./FilterRow.css";

const faces = (): ReadonlyArray<{ id: Face; label: string }> => [
  { id: "mine", label: t("skills.filter.faceMine") },
  { id: "discover", label: t("skills.filter.faceDiscover") },
];

/// 页面头左端的滑槽：同一类东西的两面——我已有的、外面有的（R1）
export function FaceTabs({ value, onChange }: { value: Face; onChange: (face: Face) => void }) {
  return (
    <Tabs items={faces()} value={value} onChange={onChange} label={t("skills.filter.faceLabel")} />
  );
}

export interface FilterRowProps {
  /// 按最近活跃排好的项目（前面的胶囊取前几个，其余收进末位；⌘P 列全部）
  recent: ReadonlyArray<ScopeProject>;
  location: Location;
  onLocation: (location: Location) => void;
  /// 末位记住的项目（#671，状态归壳、跟落点一起存）；不给（安装页）由筛选行自己记，关了就忘
  slot?: ProjectKey | null;
  /// 选中的项目收在末位时报上来记住
  onSlot?: (slot: ProjectKey | null) => void;
  /// ⌘P「切换项目…」的单子开没开（状态归壳：⌘P 在 `发现` 时先回到 `我的`，筛选行那一刻才出现）；不给就没有（安装页）
  listOpen?: boolean;
  /// ⌘P 第几次：单子已开着时再按，焦点回到搜索框
  listFocus?: number;
  onListOpen?: (open: boolean) => void;
  /// 右端：这一页的 `存放位置` 下拉（`useSourceFilter().picker`）
  source?: ReactNode;
  /// 右端 `存放位置` 左边的 `来源` 下拉（Skills 页，`useFromFilter().picker`）：算放几个项目片时按值留 8ch 的宽算
  /// （`全部` 更宽时按 `全部`），不随它的值变；长名字先用胶囊右边空着的地方，不够就截断、至少留 8ch，悬停出全名（#704）
  from?: ReactNode;
  /// 有没有 `全部`（默认有）。安装页的 `位置` 去掉它：装只能装到一个位置（spec R9）
  all?: boolean;
  /// 行首标签（默认 `生效范围`）；null＝不画（安装页：上面已有同名的节名）
  rowLabel?: string | null;
  /// 悬停项目片的提示框写什么（默认项目的完整路径；安装页写这个位置的完整落点）
  tipOf?: (project: ScopeProject) => string;
  /// 单子每一项行尾的个数（这一页在这个位置有几行，在当前存放位置筛选下数）；不给就不写（安装页）
  countOf?: (location: Location) => number;
  /// 末位单子末尾的 `添加项目…`；不给就没有这一项（安装页）
  onAddProject?: () => void;
}

/// 表格上方那一行：`生效范围` + `全部` `用户级` + 项目 + 末位 ……… `存放位置：全部 ▾`。
/// 位置单选，任何时候都有一颗亮着。前面的项目片至多 6 个、**永远不动**（#671）：放几颗只看这一行的宽，
/// 末位一律按最大宽预留（在隐藏的量尺里量真实的胶囊），`来源` 按值留 8ch 的那一颗算（#704）。末位见 `Slot`。
/// 一个项目都没有时照画 `全部` `用户级`（2026-09-30 产品负责人真机：不画「太空了」；取代 09-29 的「不画」）
export function FilterRow({
  recent,
  location,
  onLocation,
  slot,
  onSlot,
  listOpen = false,
  listFocus = 0,
  onListOpen,
  source,
  from,
  all = true,
  rowLabel = t("skills.filter.place"),
  tipOf = (p) => p.path,
  countOf,
  onAddProject,
}: FilterRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const fromRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const fromRulerRef = useRef<HTMLDivElement>(null);
  const hasFrom = from != null;
  const hasSource = source != null;
  /// 放得下几个项目片；null＝还没量（先按 6 个画，不据它记末位）
  const [limit, setLimit] = useState<number | null>(null);
  const ruled = measuredProjects(recent);
  const ruledKey = ruled.map((p) => `${p.key}\t${p.label}`).join("\n");
  const recentKey = recent.map((p) => p.key).join("\n");

  // 量：胶囊能用的宽（`chipRoom`：行宽减去右端下拉；`来源` 按量尺里那一颗的宽——值留最小宽度 8ch，
  // `全部` 更宽时按 `全部`——不按此刻的值）、
  // 量尺里每一颗胶囊的宽。窗口变宽窄、`存放位置` 换了字、字体晚到（量尺变大小）都重量；
  // 不量胶囊那一格：`来源` 吃的是它右边空着的地方，按它量，选了长名字前面就会少放几颗（#704）
  useLayoutEffect(() => {
    const row = rowRef.current;
    const ruler = rulerRef.current;
    if (!row || !ruler) return;
    const measure = () => {
      const items = [...ruler.querySelectorAll<HTMLElement>('[role="listitem"]')].map((el) =>
        el.getBoundingClientRect(),
      );
      // 量尺：（全部、）用户级、前 6 个项目、`更多 ˅`、名字截到上限的末位。`fixed` 量到用户级那一颗为止
      const lead = all ? 1 : 0;
      if (items.length !== ruled.length + lead + 3) return;
      const left = ruler.getBoundingClientRect().left;
      const widths = new Map(ruled.map((p, i) => [p.key, items[i + lead + 1].width]));
      // 右端：有 `来源` 时量它右边那一截（`存放位置` 与间隔），再加量尺里的 `来源`（值留 8ch）；没有时量右端最左那一颗到行尾
      const rowRight = row.getBoundingClientRect().right;
      const fromBox = fromRef.current?.getBoundingClientRect();
      const first = rightRef.current?.firstElementChild?.getBoundingClientRect();
      const rest = fromBox ? rowRight - fromBox.right : first ? rowRight - first.left : 0;
      // 向上取整：差零点几像素值就会多截一个字。量按钮本身（外面还包着一层提示包层）
      const fromBox0 = fromRulerRef.current?.querySelector("button")?.getBoundingClientRect();
      const fromBase = fromBox0 ? Math.ceil(fromBox0.width) : null;
      setLimit(
        fitChips(recent, {
          width: chipRoom({
            row: row.clientWidth,
            gap: parseFloat(getComputedStyle(row).columnGap) || 0,
            rest,
            fromBase,
          }),
          fixed: items[lead].right - left,
          gap: items[1].left - items[0].right,
          slot: Math.max(items[items.length - 2].width, items[items.length - 1].width),
          widthOf: (key) => widths.get(key) ?? 0,
        }),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(ruler);
    // 右端各颗下拉（`存放位置` 换了字变宽窄）；`来源` 变宽窄算出来不变，量了也无妨
    for (const el of rightRef.current?.children ?? []) observer.observe(el);
    return () => observer.disconnect();
    // 候选变了才换量法；recent 每次渲染是新数组，按内容比
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruledKey, recentKey, all, rowLabel, hasFrom, hasSource]);

  const { chips, rest } = chipProjects(recent, limit ?? MAX_CHIPS);
  // 末位记住的：壳给了就用壳的，不然自己记（安装页）
  const [ownSlot, setOwnSlot] = useState<ProjectKey | null>(null);
  const remembered = slot !== undefined ? slot : ownSlot;
  const view = slotView(rest, location, remembered);
  // 选中项换了的那一刻，选上的收在末位就记住它（trackSlot）；窗口变宽窄、列表变了不改记着的。
  // 量好之前不认（先按 6 个画，会把露在前面的当成收起来的）
  const seen = useRef<string | null>(null);
  const restKey = rest.map((p) => p.key).join("\n");
  useEffect(() => {
    if (limit === null) return;
    const next = trackSlot({ slot: remembered, seen: seen.current }, recent, rest, location);
    seen.current = next.seen;
    if (next.slot === remembered || next.slot === null || !isProjectKey(next.slot)) return;
    if (onSlot) onSlot(next.slot);
    else setOwnSlot(next.slot);
    // rest、recent 每次渲染是新数组，按内容比
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limit, restKey, recentKey, location, remembered]);

  const notes = useMemo(() => dupNotes(recent), [recent]);
  // 末位的单子：开没开（只此一处开它）；与 ⌘P 的单子同一时刻只开一个
  const [restOpen, setRestOpen] = useState(false);
  const slotRef = useRef<HTMLElement>(null);
  const toggleRest = () => {
    if (!restOpen) onListOpen?.(false);
    setRestOpen(!restOpen);
  };
  useEffect(() => {
    if (listOpen) setRestOpen(false);
  }, [listOpen]);
  useEffect(() => {
    if (view.kind === "none") setRestOpen(false);
  }, [view.kind]);

  /// ⌘P 的单子锚在亮着的那一颗上（末位选中时是它的名字）。挂载后才量得到：⌘P 从 `发现` 过来时
  /// 筛选行与单子同一帧出现，第一次渲染时键还不在
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!listOpen) return;
    setAnchor(
      chipsRef.current?.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
        chipsRef.current,
    );
  }, [listOpen, location, limit]);

  const pathTip = (path: string) => (
    <Mono path inherit>
      {path}
    </Mono>
  );
  const pick = (picked: Location) => {
    onLocation(picked);
    setRestOpen(false);
    onListOpen?.(false);
  };
  return (
    <div className="filter-row" ref={rowRef}>
      <div className="filter-row__chips" ref={chipsRef}>
        <ChipRow
          label={rowLabel ?? undefined}
          listLabel={all ? t("skills.filter.byPlace") : t("skills.filter.place")}
          wrap={false}
        >
          {all ? (
            <Chip selected={location === "all"} onClick={() => onLocation("all")}>
              {t("skills.filter.all")}
            </Chip>
          ) : null}
          <Chip selected={location === "user"} onClick={() => onLocation("user")}>
            {t("skills.scope.user")}
          </Chip>
          {chips.map((p) => (
            // fit：万一这一行还是放不下，胶囊自己截断，不撑出列表项、压到后一颗上（#671 量宽问题）
            <Tooltip key={p.key} content={pathTip(tipOf(p))} fit="shrink">
              <Chip
                selected={location === p.key}
                onClick={() => isProjectKey(p.key) && onLocation(p.key)}
              >
                {p.label}
              </Chip>
            </Tooltip>
          ))}
          {view.kind === "none" ? null : (
            <Slot
              view={view}
              open={restOpen}
              slotRef={slotRef}
              tip={(p) => <TipLines main={p.label} detail={pathTip(tipOf(p))} />}
              onPick={pick}
              onToggle={toggleRest}
            />
          )}
        </ChipRow>
      </div>
      {hasFrom || hasSource ? (
        <div className="filter-row__source" ref={rightRef}>
          {hasFrom ? (
            <div className="filter-row__from" ref={fromRef}>
              {from}
            </div>
          ) : null}
          {source}
        </div>
      ) : null}
      {/* 量尺：同一种胶囊排成一行，不占位、看不见、读屏与键盘都到不了 */}
      <div className="filter-row__ruler" ref={rulerRef} aria-hidden="true" inert>
        <ChipRow label={rowLabel ?? undefined} wrap={false}>
          {all ? <Chip>{t("skills.filter.all")}</Chip> : null}
          <Chip>{t("skills.scope.user")}</Chip>
          {ruled.map((p) => (
            <Chip key={p.key}>{p.label}</Chip>
          ))}
          <MenuChip expanded={false}>{t("skills.filter.more")}</MenuChip>
          <SlotChip
            name=""
            selected={false}
            open={false}
            chevronLabel={t("skills.filter.otherProject")}
            measure
          />
        </ChipRow>
        {hasFrom ? (
          <div className="filter-row__from-ruler" ref={fromRulerRef}>
            <FilterTrigger
              keyText={t("skills.filter.fromKey")}
              value={t("skills.filter.all")}
              open={false}
              onToggle={() => undefined}
            />
          </div>
        ) : null}
      </div>
      {restOpen && slotRef.current && view.kind !== "none" ? (
        <ProjectList
          anchor={slotRef.current}
          focusRequest={0}
          label={t("skills.filter.restProjects")}
          projects={rest}
          notes={notes}
          searchable={listSearchable(rest.length)}
          placeholder={tn("skills.filter.searchProjectCount", rest.length)}
          location={location}
          countOf={countOf}
          onPick={pick}
          onAdd={
            onAddProject
              ? () => {
                  setRestOpen(false);
                  onAddProject();
                }
              : undefined
          }
          onClose={() => setRestOpen(false)}
        />
      ) : null}
      {listOpen && anchor ? (
        <ProjectList
          anchor={anchor}
          focusRequest={listFocus}
          label={t("skills.filter.switchProject")}
          projects={recent}
          notes={notes}
          searchable
          placeholder={tn("skills.filter.switchProjectCount", recent.length)}
          location={location}
          countOf={countOf}
          onPick={pick}
          onClose={() => onListOpen?.(false)}
        />
      ) : null}
    </div>
  );
}

/// 末位（#671，DESIGN「位置页 › 末位」）：`更多 ˅`（MenuChip）或项目名 + ˅（SlotChip，两个点击区），长相与键盘在 ui 里
function Slot({
  view,
  open,
  slotRef,
  tip,
  onPick,
  onToggle,
}: {
  view: Exclude<ReturnType<typeof slotView>, { kind: "none" }>;
  open: boolean;
  slotRef: { current: HTMLElement | null };
  tip: (project: ScopeProject) => ReactNode;
  onPick: (key: ProjectKey) => void;
  onToggle: () => void;
}) {
  const anchorRef = (el: HTMLElement | null) => {
    slotRef.current = el;
  };
  if (view.kind === "more") {
    return (
      <MenuChip expanded={open} onClick={onToggle} anchorRef={anchorRef}>
        {t("skills.filter.more")}
      </MenuChip>
    );
  }
  const { project, selected } = view;
  return (
    <SlotChip
      name={project.label}
      selected={selected}
      open={open}
      chevronLabel={t("skills.filter.otherProject")}
      tip={tip(project)}
      onPick={() => isProjectKey(project.key) && onPick(project.key)}
      onToggle={onToggle}
      anchorRef={anchorRef}
    />
  );
}

/// 单子里能点的一项（项目与末尾的 `添加项目…`）
const ITEM = '[role^="menuitem"]:not(:disabled)';

/// 项目单子（照右端 `存放位置` 下拉的一张单子）：两处用——末位的（只列没露出来的项目，末尾分隔 + `添加项目…`）
/// 与 ⌘P「切换项目…」的（列全部项目，顶上常有搜索框）。行尾个数，当前项行尾 ✓；一行一个名字，
/// 重名的名字后跟灰字上一级文件夹，完整路径只在悬停提示框里（往下出，不盖搜索框）。
/// 焦点：有搜索框落在搜索框（↓ 进入单子、回车选第一项），没有就落在当前项；单子里方向键移动（Menu 自带）；
/// Esc 与点外面收起（FloatingLayer）
export function ProjectList({
  anchor,
  focusRequest,
  label,
  projects,
  notes,
  searchable,
  placeholder,
  location,
  countOf,
  onPick,
  onAdd,
  onClose,
}: {
  anchor: HTMLElement;
  /// ⌘P 在单子已经开着时再按：焦点回到搜索框（没有搜索框时回到当前项）
  focusRequest: number;
  /// 浮层与单子的读屏名
  label: string;
  projects: ReadonlyArray<ScopeProject>;
  /// 重名的灰字（按全部项目算）
  notes: ReadonlyMap<string, string>;
  searchable: boolean;
  placeholder: string;
  location: Location;
  countOf?: (location: Location) => number;
  onPick: (location: Location) => void;
  /// 末尾的 `添加项目…`；不给就没有
  onAdd?: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const shown = listProjects(projects, searchable ? query : "", notes);
  // 浮层第一帧是隐藏的（等量好位置），聚焦落不到隐藏的元素上：隔一帧再聚焦（同 Menu）
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      (
        searchRef.current ??
        listRef.current?.querySelector<HTMLElement>(
          '[role="menuitemradio"][aria-checked="true"]:not(:disabled)',
        ) ??
        listRef.current?.querySelector<HTMLElement>(ITEM)
      )?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);
  /// 回车选第一个匹配的项目
  const first = shown.find((p) => isProjectKey(p.key))?.key ?? null;
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      listRef.current?.querySelector<HTMLElement>(ITEM)?.focus();
    } else if (e.key === "Enter" && first !== null && isProjectKey(first)) {
      e.preventDefault();
      onPick(first);
    }
  };
  return (
    <FloatingLayer trigger={anchor} onClose={onClose} label={label} className="scope-list">
      {searchable ? (
        <div className="scope-list__search">
          <TextField
            search
            value={query}
            onChange={setQuery}
            label={t("skills.filter.searchProject")}
            placeholder={placeholder}
            inputRef={searchRef}
            onKeyDown={onKeyDown}
          />
        </div>
      ) : null}
      <div ref={listRef}>
        <Menu label={label}>
          {shown.map((p) =>
            isProjectKey(p.key) ? (
              <Tooltip
                key={p.key}
                content={
                  <Mono path inherit>
                    {p.path}
                  </Mono>
                }
                placement="bottom"
                fit="grow"
              >
                <MenuItem
                  kind="radio"
                  checked={location === p.key}
                  count={countOf?.(p.key)}
                  note={notes.get(p.key)}
                  onSelect={() => isProjectKey(p.key) && onPick(p.key)}
                >
                  {p.label}
                </MenuItem>
              </Tooltip>
            ) : null,
          )}
          {onAdd ? (
            <>
              {shown.length > 0 ? <MenuSeparator /> : null}
              <MenuItem onSelect={onAdd}>{t("shell.menu.addProject")}</MenuItem>
            </>
          ) : null}
        </Menu>
      </div>
    </FloatingLayer>
  );
}

/// 筛选行右端下拉的触发处（`存放位置：全部 ˅` 与 `来源：全部 ˅` 共用）：键名（`ink-mute`）+ 当前值（`ink`）+ `˅`，
/// 平贴、手靠近出 `surface` 底。值被截断时悬停出完整的值（`TruncTip`，#704）
function FilterTrigger({
  keyText,
  value,
  open,
  onToggle,
}: {
  keyText: string;
  value: string;
  open: boolean;
  onToggle: (at: HTMLElement) => void;
}) {
  return (
    <TruncTip content={value} fit="shrink">
      <button
        type="button"
        className={`filter-source${open ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => onToggle(e.currentTarget)}
      >
        <span className="filter-source__key">{keyText}</span>
        <span className="filter-source__value">{value}</span>
        <IconChevronDown className="filter-source__chevron" />
      </button>
    </TruncTip>
  );
}

/// 筛选行右端的 `存放位置` 下拉（代码里沿用旧名 source）：`存放位置：` + 当前值 + `˅`；
/// 点开是单选菜单（`全部` + 分隔 + 这个位置里有的存放位置，右侧带条数），右沿对齐触发处
export function SourcePicker({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<SourceOption>;
  /// null＝全部
  value: string | null;
  onChange: (label: string | null) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const pick = (label: string | null) => {
    onChange(label);
    close();
  };
  return (
    <>
      <FilterTrigger
        keyText={t("skills.filter.sourceKey")}
        value={value ?? t("skills.filter.all")}
        open={anchor !== null}
        onToggle={(at) => setAnchor((prev) => (prev ? null : at))}
      />
      {anchor ? (
        <FloatingLayer
          trigger={anchor}
          onClose={close}
          label={t("skills.filter.bySource")}
          align="end"
        >
          <Menu autoFocus>
            <MenuItem kind="radio" checked={value === null} onSelect={() => pick(null)}>
              {t("skills.filter.all")}
            </MenuItem>
            {options.length > 0 ? <MenuSeparator /> : null}
            {options.map((o) => (
              <MenuItem
                key={o.label}
                kind="radio"
                checked={value === o.label}
                count={o.count}
                onSelect={() => pick(o.label)}
              >
                {o.label}
              </MenuItem>
            ))}
          </Menu>
        </FloatingLayer>
      ) : null}
    </>
  );
}

/// 一页的来源筛选（R2）：`labels` 是当前位置里每一行的来源名（与「来源」列同一个写法），还没读回来时给 null。
/// 选过的来源不在当前位置里了（换了位置、来源被移除）回到 `全部`，记着的也一并忘掉——之后它再出现也不自己回来
export function useSourceFilter(labels: ReadonlyArray<string> | null) {
  const [picked, setPicked] = useState<string | null>(null);
  const loaded = labels !== null;
  const labelsKey = labels?.join("\n") ?? "";
  const options = useMemo(
    () => sourceOptions(labels ?? []),
    // 每次渲染是新数组，按内容比
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [labelsKey],
  );
  const value = resolveSource(picked, options);
  useEffect(() => {
    if (loaded && picked !== null && value === null) setPicked(null);
  }, [loaded, picked, value]);
  return {
    /// 此刻生效的来源；null＝全部
    value,
    /// 这一行留不留（来源名）
    keeps: (label: string) => value === null || label === value,
    /// 回到 `全部`（装完提示的「去处理」：要看的那一行不能被来源筛掉）
    clear: () => setPicked(null),
    picker: <SourcePicker options={options} value={value} onChange={setPicked} />,
  };
}

/// Skills 筛选行的 `来源` 下拉（#692，DESIGN「位置页 › 筛选行」）：在 `存放位置` 左边，同一个触发处。
/// 单子：`全部`（不写数）｜分隔｜各来源（按个数降序、同数按名字，行尾个数）｜最后 `未知` + 灰字 `无法识别来源`。
/// GitHub 上的来源名前放作者头像（#708）；触发处只写字，同 `存放位置`（值的 8ch 与项目片预留不变）。
/// 来源（含 `未知`）超过 8 个时顶上出搜索框，照末位的单子：钉在顶上、打开即落在搜索框，↓ 进单子、回车选第一项
export function FromPicker({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<FromOption>;
  /// null＝全部
  value: string | null;
  onChange: (key: string | null) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const current = options.find((o) => o.key === value);
  const shown =
    current === undefined
      ? t("skills.filter.all")
      : current.key === UNKNOWN_FROM
        ? t("skills.filter.fromUnknown")
        : current.label;
  return (
    <>
      <FilterTrigger
        keyText={t("skills.filter.fromKey")}
        value={shown}
        open={anchor !== null}
        onToggle={(at) => setAnchor((prev) => (prev ? null : at))}
      />
      {anchor ? (
        <FromList
          anchor={anchor}
          options={options}
          value={value}
          onPick={(key) => {
            onChange(key);
            close();
          }}
          onClose={close}
        />
      ) : null}
    </>
  );
}

/// 菜单在浮层里默认最宽 320（`Menu`）；有头像一列时加上头像 16 与其后的 8，名字能放的宽与没有头像时一样（#708）
const MENU_MAX_WIDTH = 320;
const AVATAR_COLUMN = 16 + 8;

function FromList({
  anchor,
  options,
  value,
  onPick,
  onClose,
}: {
  anchor: HTMLElement;
  options: ReadonlyArray<FromOption>;
  value: string | null;
  onPick: (key: string | null) => void;
  onClose: () => void;
}) {
  const searchable = fromSearchable(options);
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const unknownName = t("skills.filter.fromUnknown");
  const unknownNote = t("skills.filter.fromUnknownNote");
  /// 行上看得见的字：搜索只匹配它
  const visible = (o: FromOption) =>
    o.key === UNKNOWN_FROM ? `${unknownName} ${unknownNote}` : o.label;
  const searching = searchable && query.trim() !== "";
  const shown = searching ? options.filter((o) => matchFrom(visible(o), query)) : options;
  // 头像一列（#708，16 同发现页的卡）：有 GitHub 来源才有这一列；`全部`、`未知`、别处的来源在这一列留同宽的空位，
  // 名字同一条左沿。按全部来源定、不按搜索剩下的，搜索时左沿不跳
  const avatars = options.some((o) => o.owner !== null);
  const lead = (owner: string | null) =>
    !avatars ? undefined : owner !== null ? (
      <OwnerAvatar owner={owner} />
    ) : (
      <span className="filter-from__blank" aria-hidden="true" />
    );
  // 有搜索框时打开即落在搜索框（浮层第一帧隐藏，隔一帧再聚焦，同 ProjectList）；没有时由 Menu 落在当前项
  useEffect(() => {
    if (!searchable) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [searchable]);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      listRef.current?.querySelector<HTMLElement>(ITEM)?.focus();
    } else if (e.key === "Enter" && searching && shown.length > 0) {
      e.preventDefault();
      onPick(shown[0].key);
    }
  };
  const label = t("skills.filter.byFrom");
  return (
    <FloatingLayer
      trigger={anchor}
      onClose={onClose}
      label={label}
      align="end"
      className={searchable ? "scope-list" : undefined}
    >
      {searchable ? (
        <div className="scope-list__search">
          <TextField
            search
            value={query}
            onChange={setQuery}
            label={t("skills.filter.searchFrom")}
            placeholder={tn("skills.filter.searchFromCount", options.length)}
            inputRef={searchRef}
            onKeyDown={onKeyDown}
          />
        </div>
      ) : null}
      <div ref={listRef}>
        <Menu
          label={label}
          autoFocus={!searchable}
          maxWidth={avatars ? MENU_MAX_WIDTH + AVATAR_COLUMN : undefined}
        >
          {/* 搜索时只列匹配的来源：`全部` 不是一个来源，回车要选到第一个匹配的 */}
          {searching ? null : (
            <>
              <MenuItem
                kind="radio"
                checked={value === null}
                icon={lead(null)}
                onSelect={() => onPick(null)}
              >
                {t("skills.filter.all")}
              </MenuItem>
              {options.length > 0 ? <MenuSeparator /> : null}
            </>
          )}
          {shown.map((o) =>
            o.key === UNKNOWN_FROM ? (
              <MenuItem
                key={o.key}
                kind="radio"
                checked={value === o.key}
                count={o.count}
                note={unknownNote}
                icon={lead(null)}
                onSelect={() => onPick(o.key)}
              >
                {unknownName}
              </MenuItem>
            ) : (
              <MenuItem
                key={o.key}
                kind="radio"
                checked={value === o.key}
                count={o.count}
                icon={lead(o.owner)}
                onSelect={() => onPick(o.key)}
              >
                {o.label}
              </MenuItem>
            ),
          )}
        </Menu>
      </div>
    </FloatingLayer>
  );
}

/// Skills 页的来源筛选（#692）：`froms` 是当前生效范围、存放位置筛选下每一行的来源（认不出的给 null），
/// 还没读回来时给 null。不管筛选框。选过的来源不在了（换了生效范围、存放位置）回到 `全部`、记着的也忘掉（同 `useSourceFilter`）；
/// 常驻（#704，同 `存放位置`）：一个认得的来源都没有时单子里只有 `全部`（+ `未知`）
export function useFromFilter(froms: ReadonlyArray<SkillFrom | null | undefined> | null) {
  const [picked, setPicked] = useState<string | null>(null);
  const loaded = froms !== null;
  const fromsKey = froms?.map((f) => (f ? `${f.label}\t${f.github}` : "")).join("\n") ?? "";
  const options = useMemo(
    () => fromOptions(froms ?? []),
    // 每次渲染是新数组，按内容比
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fromsKey],
  );
  const value = resolveFrom(picked, options);
  useEffect(() => {
    if (loaded && picked !== null && value === null) setPicked(null);
  }, [loaded, picked, value]);
  return {
    /// 此刻生效的来源（`fromKey`）；null＝全部
    value,
    /// 这一行留不留
    keeps: (from: SkillFrom | null | undefined) => value === null || fromKey(from) === value,
    /// 回到 `全部`（去处理：要看的那一行不能被来源筛掉）
    clear: () => setPicked(null),
    picker: <FromPicker options={options} value={value} onChange={setPicked} />,
  };
}
