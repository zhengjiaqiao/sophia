/// 安装 skill（spec R9，画板 06；DESIGN「发现与安装 › 安装页」）：推入页 + 贴底一行。
///
/// ```
/// ←  安装 pdf
/// 来自 anthropics · 在 GitHub 打开 ↗   （悬停 来自 anthropics：anthropics/skills · skills/pdf，等宽）
/// 读、写、合并、拆分 PDF，填表单、抽表格。
/// 生效范围 ─────────────────────────────────────────
/// [用户级] [CardBox] [weibo_assistant] [更多 ˅]
/// 所有项目都能用                          （项目：只在 CardBox 中能用）
/// ~/.agents/skills/pdf                    （等宽灰字，常显）
/// 给谁用 ───────────────────────────────────────────
/// 这些 agent 直接读取这个文件夹，无需选择
/// c Cline
/// 同时加到
/// ☑ ✳ Claude Code                ☑ ⎔ Codex
/// ═══════════════════════════════════════════════ 贴底
/// 从 GitHub 下载 · 2.1 MB                  [取消] [安装]   （悬停：codeload.github.com · 分支 main）
/// ```
///
/// 从列表的 `安装`、介绍页的 `安装` 进来（推入层栈的最上面一层：`←` 退回下面那一层，装完整叠滑回由调用方收）。
/// 装上了：交 `onDone(outcome, notice)`，推入页滑回；调用方在底部居中挂 `InstalledToast`。
/// 做不成：留在这一页，主动作上方浮一窗说原因。
///
/// 一次装多个（`InstallManyPage`，2026-10-09 #390：合集卡的 `安装`、合集介绍页的 `安装 N 个`）：页面名
/// `安装 anthropics/skills`，来历行写仓库；第一块 `要安装的 N 个` 一行一个名字（多了在块里自己滚），下面照旧
/// `生效范围`、`给谁用`；贴底 `安装 N 个`；装完 `✓ 已安装 N 个`
import { useEffect, useState } from "react";
import { t, tn } from "../i18n.ts";
import { BusySlot, Mono, PushedPage, usePushedPage } from "../ui/index.ts";
import { useMenuFlag, usePageCommand } from "../shell/menuBus.ts";
import type { Location } from "../shell/nav.ts";
import type { InstallOutcome } from "../types.ts";
import { skillDownloadFailure, type SkillDownloadFailure } from "../netFailure.ts";
import type { InstalledNotice } from "./InstalledToast.tsx";
import type { ManyTarget, SkillTarget } from "./discoverNav.ts";
import {
  DownloadFailure,
  DownloadTip,
  SkillAgents,
  InstallBlock,
  InstallFooter,
  InstallScroll,
  OriginLine,
  PickList,
  PickRow,
  PlaceBlock,
  PickRisk,
  type InstallPlaces,
} from "./InstallParts.tsx";
import {
  downloadLine,
  githubTreeUrl,
  installLabel,
  pickAllState,
  pickHeader,
  pickName,
  pickNotice,
  pickOrder,
  placeNotice,
  skillInstallBlock,
  type InstallAgent,
} from "./installView.ts";
import { installManyTitle, skillOrigin } from "./discoverView.ts";
import { marketService, type MarketService } from "./service.ts";
import { useSkillInstall } from "./useInstall.ts";

/// 安装类推入页共有的 props
export interface InstallPageBase {
  /// 当前 `我的` 的位置：默认装到这里，`全部` 时装到用户级
  mine: Location;
  /// 位置胶囊（与位置页筛选行同一份项目）
  places: InstallPlaces;
  /// 已安装的 agent（agent 表的先后）：勾选行从这里取，id 换名字也查它（含设置里关掉的）
  agents: ReadonlyArray<InstallAgent>;
  /// 设置里 `显示的 agent`（harness id）：勾选行只列它们、默认都勾上（关掉的不列，#726）
  shown: ReadonlyArray<string>;
  /// 滑回播完：调用方卸掉这一页
  onClose: () => void;
  service?: MarketService;
  /// 挂到哪、盖住哪（默认机面 `.face` / `.face__scroll`，同来源管理页）
  host?: () => Element | null;
  covers?: () => Element | null;
  /// 此刻 Esc 归不归这一页（叠在介绍页上时下面那一层给 false）
  escape?: boolean;
  /// 返回时焦点还给的入口键、整叠收起时先还给它（`LayerSlot`）
  returnFocus?: () => HTMLElement | null;
  returnFirst?: boolean;
}

export type { ManyTarget, SkillTarget } from "./discoverNav.ts";

export interface InstallPageProps extends InstallPageBase {
  skill: SkillTarget;
  /// 装上了（至少一个）：结果 + 底部居中那一窗（`✓ 已安装 pdf` + `撤销`）
  onDone: (outcome: InstallOutcome, notice: InstalledNotice) => void;
}

/// 交给后端的路径：知道就写路径，不知道写 skill 的 id 或名字（后端按包里的文件夹补上）
export const planPathOf = (skill: SkillTarget) =>
  skill.path !== null ? skill.path : (skill.skillId ?? skill.name);

const FACE = () => document.querySelector(".face");
const FACE_SCROLL = () => document.querySelector(".face__scroll");

/// 推入页的外框：返回（`←`、Esc、菜单「返回」⌘[）与挂载位置
export function useInstallFrame(onClose: () => void) {
  const page = usePushedPage(onClose);
  usePageCommand("back", page.leave);
  useMenuFlag("back", !page.leaving);
  return page;
}

export function InstallPage(props: InstallPageProps) {
  const { skill, onDone } = props;
  const service = props.service ?? marketService;
  const page = useInstallFrame(props.onClose);
  const state = useSkillInstall({
    service,
    repo: skill.repo,
    branch: skill.branch,
    planPaths: [planPathOf(skill)],
    mine: props.mine,
    agents: props.agents,
    shown: props.shown,
  });
  const body = (
    <SkillInstallBody skill={skill} state={state} places={props.places} service={service} />
  );
  const item = state.itemFor(planPathOf(skill));
  const block = skillInstallBlock({
    items: item ? [item] : [],
    selected: 1,
    agents: state.requestedFor(state.namesOf([planPathOf(skill)])).length,
    checking: state.checking,
  });
  const submit = async () => {
    const done = await state.install([planPathOf(skill)], [skill.name]);
    if (!done) return;
    onDone(done.outcome, {
      kind: "skill",
      toast: done.toast,
      undoId: done.outcome.undoId,
      handle: done.handle,
    });
    page.leave();
  };
  return (
    <PushedPage
      {...page}
      title={t("market.install.title", { name: skill.name })}
      host={props.host ?? FACE}
      covers={props.covers ?? FACE_SCROLL}
      escape={props.escape}
      returnFocus={props.returnFocus}
      returnFirst={props.returnFirst}
      footer={
        <InstallFooter
          line={downloadLine(state.preview)}
          tip={<DownloadTip source={state.preview} branch={skill.branch} />}
          label={installLabel(1)}
          block={block}
          busy={state.busy}
          busyLabel={t("market.busy.installing")}
          failure={state.failure}
          onDismissFailure={state.dismissFailure}
          onCancel={page.leave}
          onSubmit={() => void submit()}
        />
      }
    >
      <InstallScroll>{body}</InstallScroll>
    </PushedPage>
  );
}

/// 安装页的正文：来历、一句说明、生效范围 + 落点、给谁用。从链接安装只认出一个 skill 时，那一页的正文也是它
export function SkillInstallBody({
  skill,
  state,
  places,
  service,
}: {
  skill: SkillTarget;
  state: ReturnType<typeof useSkillInstall>;
  places: InstallPlaces;
  service: MarketService;
}) {
  const item = state.itemFor(planPathOf(skill));
  // 搜索结果不知道路径：计划回来之后用后端在包里找到的
  const path = skill.path ?? item?.path ?? null;
  const branch = skill.branch ?? state.preview?.branch ?? null;
  const { from, exact } = skillOrigin(skill.repo, path);
  const origin = [{ text: from, tip: <Mono inherit>{exact}</Mono> }];
  // 从列表直接装时没有说明：自己去取一句（2026-09-27 真人测试 INS-1）
  const [fetched, setFetched] = useState<string | null>(null);
  useEffect(() => {
    if (skill.description || !service.skillDescription) return;
    let alive = true;
    void service
      .skillDescription(
        skill.repo,
        skill.branch ?? null,
        skill.path ?? null,
        skill.skillId ?? skill.name,
      )
      .then((d) => {
        if (alive) setFetched(d);
      });
    return () => {
      alive = false;
    };
  }, [service, skill.description, skill.repo, skill.branch, skill.path, skill.skillId, skill.name]);
  const description = skill.description ?? fetched;
  return (
    <>
      <OriginLine
        parts={origin}
        leave={{
          label: t("market.leave.github"),
          onClick: () => service.openUrl(githubTreeUrl(skill.repo, branch, path)),
        }}
      />
      {description ? <p className="install-lede">{description}</p> : null}
      <PlaceBlock
        places={places}
        value={state.location}
        onChange={state.setLocation}
        name={item?.name ?? skill.name}
        notice={item ? placeNotice(item, state.preview?.plan.storePhrase ?? "", state.rows) : null}
        onReveal={service.reveal}
      />
      {state.planError ? (
        <DownloadFailure
          failure={state.planError}
          className="install-error"
          onRetry={state.retryPlan}
        />
      ) : null}
      <InstallBlock label={t("market.install.blockWho")}>
        <SkillAgents
          rows={state.rows}
          direct={state.directReaders}
          checked={state.checked}
          onToggle={state.toggle}
          viewOf={state.viewFor(state.namesOf([planPathOf(skill)]))}
        />
      </InstallBlock>
    </>
  );
}

// ───────────────────────── 一次装多个 ─────────────────────────

export interface InstallManyPageProps extends InstallPageBase {
  target: ManyTarget;
  /// 装上了（至少一个）：结果 + 底部居中那一窗（`✓ 已安装 N 个` + `撤销`）
  onDone: (outcome: InstallOutcome, notice: InstalledNotice) => void;
}

/// 要装的一个；`recommended` 只有合集卡上按的（成员现取）才有：false＝不在作者的推荐清单里（plugin.json 的 `skills`），默认不勾（#651）
type ManyMember = { name: string; path: string; recommended?: boolean };

type Members =
  | { status: "ready"; branch: string | null; list: ReadonlyArray<ManyMember> }
  | { status: "loading" }
  | { status: "failed"; failure: SkillDownloadFailure };

/// 要装哪几个：合集介绍页给了就用；合集卡上按的没给，取仓库成员里还没装的（装了一部分时装其余的，R40），
/// 带上作者推荐与否（默认只勾推荐的，同合集介绍页，#651）
function useManyMembers(target: ManyTarget, service: MarketService): [Members, () => void] {
  const given = target.members;
  const [fetched, setFetched] = useState<Members>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (given !== null || !service.repoSkills) return;
    let alive = true;
    setFetched({ status: "loading" });
    service.repoSkills(target.repo).then(
      (repo) =>
        alive &&
        setFetched({
          status: "ready",
          branch: repo.branch,
          list: repo.members
            .filter((m) => m.installedIn.length === 0)
            .map((m) => ({ name: m.name, path: m.path, recommended: m.recommended })),
        }),
      (error: unknown) =>
        alive && setFetched({ status: "failed", failure: skillDownloadFailure(error) }),
    );
    return () => {
      alive = false;
    };
  }, [given, service, target.repo, retry]);
  const members: Members =
    given !== null ? { status: "ready", branch: target.branch, list: given } : fetched;
  return [members, () => setRetry((n) => n + 1)];
}

export function InstallManyPage(props: InstallManyPageProps) {
  const { target, onDone } = props;
  const service = props.service ?? marketService;
  const page = useInstallFrame(props.onClose);
  const [members, retryMembers] = useManyMembers(target, service);
  const list = members.status === "ready" ? members.list : [];
  const paths = list.map((m) => m.path);
  /// 块名与贴底键上的个数：成员取到之前先用卡上算的
  const count = members.status === "ready" ? list.length : (target.expected ?? 0);
  const branch = members.status === "ready" ? members.branch : target.branch;
  const state = useSkillInstall({
    service,
    repo: target.repo,
    branch,
    planPaths: paths,
    mine: props.mine,
    agents: props.agents,
    shown: props.shown,
  });
  // 装哪几个（#511：同从链接安装的勾选列表）：默认能装的全勾上（合集卡上按的只勾作者推荐的，#651），
  // 本地已有同名的照样勾着、那一行写风险提醒；用户动过之前跟着计划走（计划回来才知道哪个不能装）
  const [selected, setSelected] = useState<string[] | null>(null);
  const blockedOf = (path: string) => state.itemFor(path)?.blocked ?? null;
  const ordered = pickOrder(list, blockedOf);
  const installable = ordered.filter((m) => blockedOf(m.path) === null).map((m) => m.path);
  const suggested = installable.filter(
    (p) => list.find((m) => m.path === p)?.recommended !== false,
  );
  const picked = (selected ?? suggested).filter((p) => blockedOf(p) === null);
  const setAll = (on: boolean) => setSelected(on ? installable : []);
  usePageCommand("select-all", () => {
    if (installable.length > 0) setAll(true);
  });
  const items = picked
    .map((p) => state.itemFor(p))
    .filter((i): i is NonNullable<typeof i> => i !== undefined);
  const block =
    members.status === "loading"
      ? t("market.busy.reading")
      : skillInstallBlock({
          items,
          selected: picked.length,
          agents: state.requestedFor(state.namesOf(picked)).length,
          checking: state.checking,
        });
  const storePhrase = state.preview?.plan.storePhrase ?? "";
  const requested = state.requestedFor(state.namesOf(picked));
  const submit = async () => {
    const done = await state.install(
      picked,
      picked.map((p) => list.find((m) => m.path === p)?.name ?? p),
    );
    if (!done) return;
    onDone(done.outcome, {
      kind: "skill",
      toast: done.toast,
      undoId: done.outcome.undoId,
      handle: done.handle,
      count: done.outcome.installed.length,
    });
    page.leave();
  };
  const { from, exact } = skillOrigin(target.repo, null);
  return (
    <PushedPage
      {...page}
      title={installManyTitle(target.repo)}
      host={props.host ?? FACE}
      covers={props.covers ?? FACE_SCROLL}
      escape={props.escape}
      returnFocus={props.returnFocus}
      returnFirst={props.returnFirst}
      footer={
        <InstallFooter
          line={downloadLine(state.preview)}
          tip={<DownloadTip source={state.preview} branch={branch} />}
          label={installLabel(members.status === "ready" ? picked.length : count)}
          block={block}
          busy={state.busy}
          busyLabel={t("market.busy.installing")}
          failure={state.failure}
          onDismissFailure={state.dismissFailure}
          onCancel={page.leave}
          onSubmit={() => void submit()}
        />
      }
    >
      <InstallScroll>
        <OriginLine
          parts={[{ text: from, tip: <Mono inherit>{exact}</Mono> }]}
          leave={{
            label: t("market.leave.github"),
            onClick: () => service.openUrl(githubTreeUrl(target.repo, branch, null)),
          }}
        />
        {members.status === "failed" ? (
          <DownloadFailure
            failure={members.failure}
            className="install-error"
            onRetry={retryMembers}
          />
        ) : (
          <InstallBlock
            label={pickName()}
            count={
              members.status === "ready"
                ? pickHeader(list.length, picked.length)
                : // 成员取到之前先写卡上算的个数
                  tn("market.link.pickAllCount", count)
            }
          >
            {members.status === "loading" ? (
              <BusySlot busy label={t("market.busy.reading")}>
                <span />
              </BusySlot>
            ) : (
              <PickList label={t("market.link.pickLabel")}>
                <PickRow
                  pinned
                  label={t("market.link.pickAll")}
                  name={t("market.link.pickAll")}
                  checked={pickAllState(picked.length, installable.length)}
                  onChange={setAll}
                  detail={tn("market.link.pickAllCount", installable.length)}
                  blocked={installable.length === 0 ? t("market.link.pickAllNone") : null}
                />
                {ordered.map((m) => {
                  const item = state.itemFor(m.path);
                  const blocked = item?.blocked ?? null;
                  const notice = pickNotice(
                    item,
                    storePhrase,
                    state.preview?.plan.agentDirs,
                    requested,
                    state.rows,
                  );
                  return (
                    <PickRow
                      key={m.path}
                      label={m.name}
                      name={m.name}
                      checked={picked.includes(m.path)}
                      onChange={(on) =>
                        setSelected((prev) => {
                          const base = prev ?? installable;
                          return on ? [...base, m.path] : base.filter((p) => p !== m.path);
                        })
                      }
                      tip={<Mono inherit>{m.path}</Mono>}
                      blocked={blocked}
                      detail={
                        notice?.tone === "risk" ? <PickRisk>{notice.text}</PickRisk> : notice?.text
                      }
                    />
                  );
                })}
              </PickList>
            )}
          </InstallBlock>
        )}
        <PlaceBlock
          places={props.places}
          value={state.location}
          onChange={state.setLocation}
          name={null}
        />
        {state.planError ? (
          <DownloadFailure
            failure={state.planError}
            className="install-error"
            onRetry={state.retryPlan}
          />
        ) : null}
        <InstallBlock label={t("market.install.blockWho")}>
          <SkillAgents
            rows={state.rows}
            direct={state.directReaders}
            checked={state.checked}
            onToggle={state.toggle}
            viewOf={state.viewFor(state.namesOf(paths))}
          />
        </InstallBlock>
      </InstallScroll>
    </PushedPage>
  );
}
