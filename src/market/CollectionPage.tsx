/// 仓库页（spec 2026-10-08-ui-polish R41、R42；DESIGN「发现与安装 › 合集介绍页」）：点卡、完整榜单的行、
/// 介绍页的 `查看合集` 推入。**仓库里一个、几个还是几十个 skill 都是这一张页**，只差内容多少（#651 后续，
/// 2026-12-04 产品负责人选画板的不垫底版，参照 Claude 插件页）。
///
/// ```
/// ←  mattpocock/skills                                                       [安装 2 个]
/// ▲ 38 个 skill · 165.9 万人安装过 · 在 GitHub 打开 ↗
/// ──────────────────────────────────────────────────────── hairline（读宽 640）
/// Skills for Real Engineers.
/// ▣ 包含的 skill  38 个                                    （标题行兼全选，16 / 600，钉在列表顶上）
///
/// ▣ in-progress  7 个                                      （节：15 / 600，三态勾选在成员勾选那一列）
/// ──────────────────────────────────────────────────────── 结构线
/// ☐ chief-of-staff                                      ›
///   Delegate the work to fresh subagents…
/// …（先显示 5 个）
///   其余 2 个 ˅
/// ```
///
/// - 页头墨键 `安装 N 个`（N 是勾上的个数）；一个都没勾时不可按、按下说 `先勾选要安装的`；全装了换成状态 `✓ 已全部安装`。
///   按下推入安装页（一次装多个）
/// - 成员是列表行带行首勾选格：点整行＝勾选，行尾常显的 `›` 推入这个 skill 的介绍页（已装的没有勾选框，点整行推入）；名字 + 第二行 SKILL.md 的说明（截断处悬停补到 8 行，全文在 `›` 进的介绍页）；
///   说明缺的现取，取到前那一行留空、不闪。**默认勾作者推荐的**（仓库 plugin.json 的 `skills`，#651；没有清单时能装的全勾）
/// - 列表的标题行 `包含的 skill` + 全部成员的个数，同时是三态全选（管全部能装的），钉在顶上；只有一个 skill 时没有勾选框，
///   全装了换成绿色对勾。不分节时成员直接接在它下面（下面一条结构线）
/// - 节：成员落在两个以上的文件夹（或仓库自带的多个插件）里才分。节名 15 / 600 + 个数（比标题行低一档），下面一条结构线，
///   第一节与标题行隔 16、节与节隔 36，不垫底色（DESIGN「色块」）；节的三态勾选管整节，勾了顺带显示全部。
///   全装了的节勾选换成绿色对勾、写 `全部已安装`、沉到最后；插件节第二行写插件说明。节多于 6 个时全部先收起，节名后出拉手
/// - 长的节先显示 5 个，下面一句 `其余 N 个 ˅`，点了原地显示全部、焦点落到第一个新显示的行；这一句挪到节的最后一行下面、
///   换成 `收起 ˄`，点了收回开页时的样子，但拉开时勾上的照样看得见（勾上的不藏；全勾上了不出 `收起`），这一句留在原处、焦点留在它上面。
///   后面那些里有默认勾上的不截。开页时定，勾单行不改哪几行看得见
/// - **只有一个 skill**：那一行只是信息（没有勾选框、没有 ›，说明写全），下面直接接它的 SKILL.md 正文（开头与名字相同的一级标题不再写）；
///   页头键写 `安装`（推入单个 skill 的安装页，同卡上的 `安装`），装过的换成 `✓ 已安装`，来历行下一句 `安装在 …`
/// - 已装的成员：勾选格的位置换成绿色对勾（悬停 `已安装`）、名字退一档灰、沉到节内最后
/// - 成员读取失败：灰面板说原因，右端一律 `再试一次`（连不上时 `开着代理再试一次`）；仓库里一个都没有时 `这个仓库里没有 skill`
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../api";
import { t, tn } from "../i18n";
import { skillDownloadFailure, type SkillDownloadFailure } from "../netFailure";
import type { BoardCard, RepoMember, RepoSkills } from "../types";
import {
  BusySlot,
  Button,
  Checkbox,
  DrawerHandle,
  IconButton,
  IconChevronDown,
  FadeViewport,
  ListRow,
  Note,
  PushedPage,
  SentenceKey,
  Tooltip,
  TruncTip,
  useEdgeFades,
} from "../ui";
import { skillTargetOf, type DiscoverLayer } from "./discoverNav";
import {
  collectionAction,
  defaultPicks,
  foldedOut,
  githubUrl,
  groupNote,
  groupStartsOpen,
  hiddenRows,
  installedLine,
  memberGroups,
  memberRow,
  membersState,
  openTruncated,
  peekCount,
  repoMeta,
  repoOwner,
  topOneTip,
  type Fold,
} from "./discoverView";
import { InstalledMark } from "./InstalledMark";
import { DownloadFailure } from "./InstallParts";
import { useReadme } from "./IntroPage";
import { MarkdownBody } from "./markdown";
import { dropTitle, linkBase, stripFrontmatter } from "./markdownText";
import { pickAllState } from "./installView";
import { OwnerAvatar } from "./OwnerAvatar";
import { FACE, FACE_SCROLL, useLayerPage, type LayerSlot } from "./useLayer";
import "./IntroPage.css";
import "./CollectionPage.css";

export interface CollectionPageProps {
  /// `owner/repo`
  repo: string;
  /// 点的那张卡（先画来历行）；从介绍页 `查看合集` 进来时没有
  seed: BoardCard | null;
  /// 变了就重取成员（装上、撤销之后：已装的换成绿色对勾）
  reloadKey?: number;
  onPush: (layer: DiscoverLayer) => void;
  onClose: () => void;
  slot?: LayerSlot;
}

type Load =
  | { status: "loading" }
  | { status: "ready"; repo: RepoSkills }
  | { status: "failed"; failure: SkillDownloadFailure };

/// 成员：推入时取一次，`reloadKey` 变了重取（重取期间照旧画上一次的）
function useRepoSkills(repo: string, reloadKey: number): [Load, () => void] {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    api.marketRepoSkills(repo).then(
      (value) => alive && setLoad({ status: "ready", repo: value }),
      (error: unknown) =>
        alive &&
        setLoad((prev) =>
          // 重取失败：手里有上一次的就留着
          prev.status === "ready"
            ? prev
            : { status: "failed", failure: skillDownloadFailure(error) },
        ),
    );
    return () => {
      alive = false;
    };
  }, [repo, reloadKey, retry]);
  return [
    load,
    () => {
      setLoad({ status: "loading" });
      setRetry((n) => n + 1);
    },
  ];
}

/// 缺的说明现取（raw，不占 GitHub 接口次数）：路径 → 说明；`pending` 在路上时那一行留空占位
function useDescriptions(data: RepoSkills | null) {
  const [found, setFound] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const missing = data ? data.members.filter((m) => m.description === null).map((m) => m.path) : [];
  const key = data ? JSON.stringify([data.repo, data.branch, missing]) : "";
  useEffect(() => {
    if (key === "") return;
    const [repo, branch, paths] = JSON.parse(key) as [string, string, string[]];
    if (paths.length === 0) {
      setPending(false);
      return;
    }
    let alive = true;
    setPending(true);
    api.marketSkillDescriptions(repo, branch, paths).then(
      (map) => {
        if (!alive) return;
        setFound((prev) => ({ ...prev, ...map }));
        setPending(false);
      },
      () => alive && setPending(false),
    );
    return () => {
      alive = false;
    };
  }, [key]);
  return {
    of: (m: RepoMember) => m.description ?? found[m.path] ?? null,
    pending,
  };
}

const open = (url: string) => void openUrl(url).catch(() => {});

export function CollectionPage({
  repo,
  seed,
  reloadKey = 0,
  onPush,
  onClose,
  slot,
}: CollectionPageProps) {
  const page = useLayerPage(slot, onClose);
  const uid = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [load, retry] = useRepoSkills(repo, reloadKey);
  const data = load.status === "ready" ? load.repo : null;
  const desc = useDescriptions(data);

  const members = data?.members ?? [];
  const groups = data ? memberGroups(data.members, data.sections) : [];
  const installable = groups.flatMap((g) => g.installable);
  const installed = members.length - installable.length;
  // 默认勾作者推荐的（没有清单时是能装的全部）：用户动过之前一直跟着它；装完重取后已装的不再算勾着
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const checked = picked ? installable.filter((p) => picked.has(p)) : defaultPicks(members);
  const setMany = (paths: ReadonlyArray<string>, on: boolean) => {
    const next = new Set(checked);
    for (const p of paths) {
      if (on) next.add(p);
      else next.delete(p);
    }
    setPicked(next);
  };
  const toggle = (path: string, on: boolean) => setMany([path], on);
  // 各节拉开没有：用户点过的按用户的，没点过的照 `groupStartsOpen`（节多于 6 个时全部先收起）
  const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({});
  const named = groups.filter((g) => g.name !== null).length;
  const folding = !groupStartsOpen(named);
  const isOpen = (g: (typeof groups)[number]) => g.name === null || (opened[g.name] ?? !folding);
  const flip = (name: string, open: boolean) => setOpened({ ...opened, [name]: !open });
  // 长的节先显示 5 个：开页时按默认勾选定（只截 `peekCount` 截了的节），勾单行不改哪几行看得见；
  // `其余 N 个 ˅` 拉开、`收起 ˄` 收回（收回时按当时的勾选：勾上的不藏），勾整节、标题行全选勾上顺带拉开。没动过的节没有记录
  const picks = new Set(defaultPicks(members));
  const [folds, setFolds] = useState<Readonly<Record<string, Fold>>>({});
  const unfold = (key: string) => setFolds({ ...folds, [key]: { open: true } });
  // 标题行的全选：勾上时截过的长节都拉开（同勾整节），之后去勾也不藏回去；全不选回到开页时的样子
  const setAll = (on: boolean) => {
    setPicked(new Set(on ? installable : []));
    setFolds(on ? openTruncated(groups, picks, folds) : {});
  };
  // 成员行（可点的那一块）：拉开后焦点落到第一个新显示的行
  const rowEls = useRef(new Map<string, HTMLDivElement>());
  const focusRow = useRef<string | null>(null);
  // 收起时这一句在视口里的位置：收起后把滚动补回去，让它留在原处（WKWebView 没有滚动锚定，上面的行没了内容会整个往上缩）
  const keepAt = useRef<{ el: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    const keep = keepAt.current;
    keepAt.current = null;
    const scroller = ref.current;
    if (keep && scroller) scroller.scrollTop += keep.el.getBoundingClientRect().top - keep.top;
    // 点鼠标时 WebKit 不把焦点给按钮：收起后明确把焦点放回这一句
    keep?.el.focus({ preventScroll: true });
    const path = focusRow.current;
    focusRow.current = null;
    if (path) rowEls.current.get(path)?.querySelector<HTMLElement>("input, button")?.focus();
  }, [folds]);
  // 只有一个 skill：那一行只是信息，下面接它的正文
  const solo = members.length === 1 ? members[0] : null;

  // 来历行：官方 · N 个 skill · 装过的人。取到成员之前先用卡上的
  const official = data?.official ?? seed?.official ?? false;
  const skillCount = data?.skillCount ?? seed?.skillCount ?? null;
  const heat = data?.heat ?? null;
  const meta = repoMeta(
    { official, skillCount, heat: heat ?? 0 },
    { state: "none", installed: 0 },
    false,
  );

  let action;
  if (!data) {
    action =
      load.status === "loading" ? (
        <Button variant="primary" disabled disabledReason={t("market.busy.reading")}>
          {t("market.install.label")}
        </Button>
      ) : null;
  } else if (solo) {
    // 只有一个 skill：同卡上的 `安装`，推入单个 skill 的安装页
    action =
      solo.installedIn.length > 0 ? (
        <InstalledMark />
      ) : (
        <Button
          variant="primary"
          onClick={() =>
            onPush({ kind: "skill", target: skillTargetOf(memberRow(repo, solo, official)) })
          }
        >
          {t("market.action.install")}
        </Button>
      );
  } else {
    const act = collectionAction(checked.length, membersState(installed, members.length));
    action =
      act.kind === "done" ? (
        <InstalledMark label={act.label} />
      ) : act.kind === "none" ? (
        <Button
          variant="primary"
          disabled
          disabledReason={act.reason ?? t("market.collection.pickFirst")}
        >
          {act.label}
        </Button>
      ) : (
        <Button
          variant="primary"
          onClick={() =>
            onPush({
              kind: "many",
              target: {
                repo,
                branch: data.branch,
                // 按仓库里的先后
                members: data.members
                  .filter((m) => checked.includes(m.path))
                  .map((m) => ({ name: m.name, path: m.path })),
              },
            })
          }
        >
          {act.label}
        </Button>
      );
  }

  // 一个成员一行；`i` 是它在仓库里的序号（说明的 id 用）
  const memberLine = (m: RepoMember) => {
    const i = members.indexOf(m);
    if (m === solo) {
      // 只有一个：没得挑（不出勾选框）、介绍就在下面（不出 ›），说明写全不截断
      const full = desc.of(m);
      return (
        <ListRow
          key={m.path}
          listItem
          drawerColumn={false}
          className="coll__solo"
          title={m.name}
          sub={full ? <span className="coll__full">{full}</span> : undefined}
          done={m.installedIn.length > 0 ? t("market.installed.mark") : undefined}
        />
      );
    }
    const done = m.installedIn.length > 0;
    const text = desc.of(m);
    const on = checked.includes(m.path);
    const open = () =>
      onPush({
        kind: "intro",
        fromCollection: true,
        item: memberRow(repo, m, official),
      });
    return (
      <ListRow
        key={m.path}
        listItem
        drawerColumn={false}
        actions={
          <IconButton
            icon={<IconChevronDown className="coll__go" />}
            title={t("market.collection.viewIntro")}
            label={t("market.collection.viewIntroOf", { name: m.name })}
            onClick={open}
          />
        }
        title={m.name}
        sub={
          text ? (
            <TruncTip content={text} fit="grow">
              <span className="coll__desc" id={`${uid}-d${i}`}>
                {text}
              </span>
            </TruncTip>
          ) : desc.pending ? (
            // 取到之前留空占住这一行：说明到了不把下面的行往下推
            <span className="coll__desc" aria-hidden="true">
              {" "}
            </span>
          ) : undefined
        }
        // 点整行＝勾选（同行首的勾选框，2026-12-02 产品负责人选的方案 A）；已装的没有勾选框，点整行推入介绍页
        onRowClick={done ? undefined : () => toggle(m.path, !on)}
        rowRef={(el) => {
          if (el) rowEls.current.set(m.path, el);
          else rowEls.current.delete(m.path);
        }}
        openLabel={done ? m.name : undefined}
        openDescribedBy={done && text ? `${uid}-d${i}` : undefined}
        onOpen={done ? open : undefined}
        done={done ? t("market.installed.mark") : undefined}
        check={
          done ? undefined : (
            <Checkbox
              checked={on}
              onChange={(next) => toggle(m.path, next)}
              label={m.name}
              describedBy={text ? `${uid}-d${i}` : undefined}
            />
          )
        }
      />
    );
  };

  const fade = useEdgeFades(ref);
  const listId = `${uid}-list`;
  const heatEl = <span>{meta.heat}</span>;

  return (
    <PushedPage
      {...page}
      title={repo}
      actions={action}
      escape={slot?.escape}
      returnFocus={slot?.returnFocus}
      returnFirst={slot?.returnFirst}
      host={FACE}
      covers={slot?.covers ?? FACE_SCROLL}
    >
      <div className="intro" data-nav-layer={slot?.id}>
        <div className="intro__origin">
          <span className="coll__avatar">
            <OwnerAvatar owner={repoOwner(repo)} />
          </span>
          <span className="intro__facts-line">
            {meta.lead ? (
              <>
                <span>{meta.lead}</span>
                <Dot />
              </>
            ) : null}
            {heat !== null ? (
              <>
                {meta.multi ? (
                  <Tooltip content={topOneTip()} focusable>
                    {heatEl}
                  </Tooltip>
                ) : (
                  heatEl
                )}
                <Dot />
              </>
            ) : null}
            <Button variant="quiet" inline onClick={() => open(githubUrl(repo, null))}>
              {t("market.leave.github")}
            </Button>
          </span>
        </div>
        {/* 只有一个 skill 时同它的介绍页：装过的写装在了哪 */}
        {solo && installedLine(solo.installedIn) ? (
          <p className="intro__placed">{installedLine(solo.installedIn)}</p>
        ) : null}
        <div className="intro__rule" />
        <FadeViewport fade={fade} tone="face" className="coll__fade">
          <div ref={ref} className="coll__scroll">
            <div className="coll__read">
              {data?.description ? <p className="intro__lede">{data.description}</p> : null}
              {load.status === "loading" ? (
                <BusySlot busy label={t("market.busy.reading")}>
                  <span />
                </BusySlot>
              ) : load.status === "failed" ? (
                <DownloadFailure
                  failure={load.failure}
                  className="install-error"
                  onRetry={retry}
                  alwaysRetry
                />
              ) : members.length === 0 ? (
                <Note>{t("market.collection.none")}</Note>
              ) : (
                <>
                  <div role="list" aria-label={repo} id={listId}>
                    {/* 列表的标题行 `包含的 skill N 个`，同时是全选（2026-12-04 产品负责人：一上来先读到「全部可安装的」次序怪）：
                        三态勾选管全部能装的，个数是全部成员；钉在顶上。只有一个 skill 时没得挑、不出勾选框；全装了换成绿色对勾 */}
                    <ListRow
                      listItem
                      pinned
                      drawerColumn={false}
                      className={groups.length > 1 ? "coll__top" : "coll__top is-head"}
                      title={
                        <>
                          <span className="coll__groupname">{t("market.collection.members")}</span>
                          <span className="coll__count">
                            {tn("market.link.pickAllCount", members.length)}
                          </span>
                        </>
                      }
                      done={
                        !solo && installable.length === 0 ? t("market.installed.mark") : undefined
                      }
                      check={
                        solo || installable.length === 0 ? undefined : (
                          <Checkbox
                            checked={pickAllState(checked.length, installable.length)}
                            onChange={setAll}
                            label={t("market.collection.members")}
                          />
                        )
                      }
                    />
                    {groups.map((g, gi) => {
                      const open = isOpen(g);
                      // 只有一节（不分节）：不出节头，成员直接接在标题行下
                      const only = groups.length === 1;
                      const name = g.name ?? "";
                      const key = name;
                      // 节与上一节隔 36，上一节收起时不隔：收起的节连成一张节的目录，不一行一个空当；第一节与标题行隔 16
                      const spaced = gi > 0 && isOpen(groups[gi - 1]);
                      const note = groupNote(g);
                      const label = (
                        <>
                          <span className="coll__groupname">{name}</span>
                          <span className="coll__count">
                            {tn("market.link.pickAllCount", g.members.length)}
                          </span>
                        </>
                      );
                      // 节头：节名 + 个数；节多的仓库后面一个拉手（同设置页「不显示的 N 个 ›」），节名与个数这一块点了也拉开 / 收起
                      const head = only ? null : (
                        <ListRow
                          listItem
                          drawerColumn={false}
                          className={[
                            "coll__group",
                            open ? "is-open" : "",
                            spaced ? "is-spaced" : "",
                          ].join(" ")}
                          title={
                            folding && g.name !== null ? (
                              <span className="coll__grouphead">
                                <span className="coll__grouplabel" onClick={() => flip(key, open)}>
                                  {label}
                                </span>
                                <DrawerHandle
                                  always
                                  open={open}
                                  onToggle={() => flip(key, open)}
                                  label={t("market.collection.groupMembers", { name })}
                                />
                              </span>
                            ) : (
                              label
                            )
                          }
                          sub={
                            note === null ? undefined : (
                              <TruncTip content={note} fit="grow">
                                <span className="coll__desc">{note}</span>
                              </TruncTip>
                            )
                          }
                          done={g.done ? t("market.installed.mark") : undefined}
                          check={
                            g.done ? undefined : (
                              <Checkbox
                                checked={pickAllState(
                                  g.installable.filter((p) => checked.includes(p)).length,
                                  g.installable.length,
                                )}
                                onChange={(on) => {
                                  setMany(g.installable, on);
                                  // 勾整节顺带显示全部：勾上的不藏
                                  unfold(key);
                                }}
                                label={name}
                              />
                            )
                          }
                        />
                      );
                      // 收起的节只剩节头一行；长的节先显示 5 个（开页时截了的节才收得起）
                      const long = peekCount(g.members, picks) !== null;
                      const fold = folds[key];
                      const expanded = fold?.open === true;
                      const hidden = hiddenRows(g.members, picks, fold);
                      // 拉开着：还有没勾上的可藏才出 `收起`（全勾上了没东西可藏）
                      const canFold =
                        long && expanded && foldedOut(g.members, new Set(checked)).length > 0;
                      const rows = !open ? [] : g.members.filter((m) => !hidden.has(m.path));
                      return (
                        <Fragment key={key}>
                          {head}
                          {rows.map(memberLine)}
                          {open && (hidden.size > 0 || canFold) ? (
                            // 句末补充式的「其余 N 个 ˅」/「收起 ˄」（DESIGN-components「拉手」）：一颗键两种状态，
                            // 字在前、箭头在后，对齐成员名字；拉开时挪到这一节最后一行下面
                            <div role="listitem" className="coll__rest">
                              <SentenceKey
                                glyph={hidden.size > 0 ? "down" : "up"}
                                expanded={hidden.size === 0}
                                controls={listId}
                                onClick={(e) => {
                                  if (hidden.size > 0) {
                                    // 拉开：焦点落到第一个新显示的行
                                    focusRow.current =
                                      g.members.find((m) => hidden.has(m.path))?.path ?? null;
                                    unfold(key);
                                  } else {
                                    // 收起：这一句留在原处、焦点留在它上面；拉开时勾上的照样看得见
                                    keepAt.current = {
                                      el: e.currentTarget,
                                      top: e.currentTarget.getBoundingClientRect().top,
                                    };
                                    setFolds({
                                      ...folds,
                                      [key]: {
                                        open: false,
                                        kept: g.members
                                          .filter((m) => checked.includes(m.path))
                                          .map((m) => m.path),
                                      },
                                    });
                                  }
                                }}
                              >
                                {hidden.size > 0
                                  ? tn("common.rest.count", hidden.size)
                                  : t("common.rest.less")}
                              </SentenceKey>
                            </div>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </div>
                  {solo ? <SoloBody repo={repo} member={solo} /> : null}
                </>
              )}
            </div>
          </div>
        </FadeViewport>
      </div>
    </PushedPage>
  );
}

/// 只有一个 skill 时接在那一行下面的正文：它的 SKILL.md（frontmatter 的说明已经写在那一行上，不再当首段；
/// 开头与名字相同的一级标题不再写）。取的时候 `正在读取说明`，取不到同介绍页说一句、给 `在 GitHub 打开 ↗`
function SoloBody({ repo, member }: { repo: string; member: RepoMember }) {
  const { path, name } = member;
  const readme = useReadme(
    () => api.marketSkillReadme(repo, null, path, name),
    `skill:${repo}:${path}:${name}`,
  );
  if (readme.status === "loading")
    return (
      <div className="coll__body">
        <BusySlot busy label={t("market.busy.readingIntro")}>
          <span />
        </BusySlot>
      </div>
    );
  if (readme.status === "ready") {
    const { body } = stripFrontmatter(readme.text);
    return (
      <div className="coll__body">
        <MarkdownBody
          text={dropTitle(body, name)}
          base={linkBase(readme.pageUrl)}
          onOpenLink={open}
        />
      </div>
    );
  }
  const message = readme.status === "failed" ? readme.message : t("market.error.intro");
  const url = githubUrl(repo, path);
  return (
    <div className="coll__body">
      <Note action={{ label: t("market.leave.github"), leave: true, onClick: () => open(url) }}>
        {message}
      </Note>
    </div>
  );
}

function Dot() {
  return (
    <span className="intro__dot" aria-hidden="true">
      ·
    </span>
  );
}
