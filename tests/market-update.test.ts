/// 有更新（spec 2026-09-27-skill-mcp-market R14 R15 R16，AC14 AC15；DESIGN「发现与安装 › 有更新」「设置 › skill 更新」）：
/// src/market/updateView.ts 的纯逻辑、useSkillUpdates.ts 的 store（换假的 core）、提示条 / 行记号 / 抽屉末行 /
/// 确认框 / 纸窗的静态渲染，以及灰面板（一次性说明用法）的两颗键
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { t as say } from "../src/i18n.ts";
import { render } from "./ui-render.ts";
import { withCopy } from "./copy.ts";
import type {
  InstallOutcome,
  SyncReport,
  UpdateCheck,
  UpdateInfo,
  UpdateProgress,
  UpdateTarget,
} from "../src/types.ts";

const view = await import("../src/market/updateView.ts");
const { createUpdateStore, rowTrigger } = await import("../src/market/useSkillUpdates.ts");
const { NoticePanel, announcedText } = await import("../src/ui/NoticePanel.tsx");
const { UpdatePending } = await import("../src/pages/UpdatePending.tsx");
const { UpdateStrip } = await import("../src/market/UpdateStrip.tsx");
const { UpdateKey, UpdateDrawerLine } = await import("../src/market/UpdateRow.tsx");
const { UpdateConfirm, UpdateResultToast } = await import("../src/market/UpdateFlow.tsx");

const HOME = "/Users/you";
function info(name: string, over: Partial<UpdateInfo> = {}): UpdateInfo {
  return {
    name,
    location: "global",
    dir: `${HOME}/.agents/skills/${name}`,
    repo: "anthropics/skills",
    branch: "main",
    path: `skills/${name}`,
    origin: "sophia",
    localTreeSha: "l-" + name,
    recordedTreeSha: "l-" + name,
    remoteTreeSha: "r-" + name,
    locallyModified: false,
    changedFiles: [],
    ...over,
  };
}
const pdf = info("pdf", {
  locallyModified: true,
  localTreeSha: "x-pdf",
  changedFiles: ["SKILL.md", "scripts/fill.py"],
});
const creator = info("skill-creator");
const docx = info("docx", { location: "project:/Users/you/code/CardBox", remoteTreeSha: "r-docx" });

function outcome(
  installed: string[],
  failed: Record<string, string> = {},
  undoId: string | null = "u1",
): InstallOutcome {
  return {
    installed,
    failed,
    links: { entries: [] } as unknown as InstallOutcome["links"],
    unlinked: [],
    records: [],
    undoId,
  };
}

// ---- updateView：提示条、行、抽屉 ----

test("提示条：一句 `N 个 skill 有新版本`；只在 core 说这一批没关掉、且当前位置里真有新版本时出", () => {
  assert.equal(view.stripSentence(2), "2 个 skill 有新版本");
  const all = [pdf, creator, docx];
  assert.equal(view.scopeUpdates(all, null).length, 3);
  assert.deepEqual(
    view.scopeUpdates(all, "global").map((u) => u.name),
    ["pdf", "skill-creator"],
  );
  assert.deepEqual(view.scopeUpdates(all, "project:/Users/you/code/other"), []);
  assert.equal(view.stripOpen(true, view.scopeUpdates(all, "global")), true);
  assert.equal(view.stripOpen(false, all), false, "按过 × 的这一批不再提");
  assert.equal(view.stripOpen(true, []), false, "当前位置里没有新版本");
});

test("`只看这些` ↔ `显示全部`；都更新完了回到全部", () => {
  assert.equal(view.onlyTheseLabel(false), "只看这些");
  assert.equal(view.onlyTheseLabel(true), "显示全部");
  assert.equal(view.onlyTheseActive(true, [pdf]), true);
  assert.equal(view.onlyTheseActive(true, []), false);
  assert.equal(view.onlyTheseActive(false, [pdf]), false);
});

test("行上 `有更新`：按原件路径认（同位置同名的两份只挂装自仓库的那一份），没给路径按位置 + 名字", () => {
  const all = [pdf, creator, docx];
  assert.equal(view.updateForRow(all, { location: "global", name: "pdf", path: pdf.dir }), pdf);
  assert.equal(
    view.updateForRow(all, { location: "global", name: "pdf", path: `${HOME}/code/mine/pdf` }),
    undefined,
    "同名的另一份（×2）不挂",
  );
  assert.equal(
    view.updateForRow(all, { location: "global", name: "docx" }),
    undefined,
    "别的位置的不挂",
  );
  assert.equal(
    view.updateForRow(all, { location: "project:/Users/you/code/CardBox", name: "docx" }),
    docx,
  );
});

test("抽屉末行：`有新版本`（来自哪个仓库在上一行，#692），`看改动` 是这个文件夹在 GitHub 上的提交记录", () => {
  const line = view.drawerLine(pdf);
  assert.equal(line.text, "有新版本");
  assert.equal(line.url, "https://github.com/anthropics/skills/commits/main/skills/pdf");
  // 分支里的 `/` 保留、各段编码；仓库根上的 skill 没有路径段
  assert.equal(
    view.commitsUrl("o/r", "release/1.x", "skills/my skill"),
    "https://github.com/o/r/commits/release/1.x/skills/my%20skill",
  );
  assert.equal(view.commitsUrl("o/r", "main", ""), "https://github.com/o/r/commits/main");
});

test("× 记下的这一批：全部位置的新版本 tree SHA，去重排序（整批替换，只给当前位置的会把别处关掉的放出来）", () => {
  assert.deepEqual(view.dismissBatch([docx, pdf, creator, pdf]), [
    "r-docx",
    "r-pdf",
    "r-skill-creator",
  ]);
  assert.deepEqual(view.dismissBatch([]), []);
});

// ---- updateView：确认与纸窗 ----

test("确认只在有本地改动时：都没改过直接更新", () => {
  assert.equal(view.needsConfirm([creator, docx]), false);
  assert.equal(view.needsConfirm([pdf, creator]), true);
});

test("确认框：`更新 2 个 skill？` + 哪个改过、哪个没改 + 只列改过的那一个的文件 + 墨键 `全部更新`", () => {
  const m = view.confirmModel([pdf, creator]);
  assert.equal(m.title, "更新 2 个 skill？");
  assert.equal(m.body, "pdf 里有 2 个文件你改过，更新会覆盖这些改动；skill-creator 没改过。");
  assert.deepEqual(m.files, ["SKILL.md", "scripts/fill.py"]);
  assert.equal(m.confirmLabel, "全部更新");
});

test("确认框：单个是 `更新 pdf？` + 墨键 `更新`", () => {
  const m = view.confirmModel([pdf]);
  assert.equal(m.title, "更新 pdf？");
  assert.equal(m.body, "pdf 里有 2 个文件你改过，更新会覆盖这些改动。");
  assert.equal(m.confirmLabel, "更新");
});

test("确认框：数不出改了哪些文件时（只改了权限位、或取不到装时那一版的清单）只说本地改过，不猜是权限", () => {
  const unknown = info("pdf", { locallyModified: true, changedFiles: [] });
  const m = view.confirmModel([unknown]);
  assert.equal(m.body, "pdf 本地改过，更新会覆盖这些改动。");
  assert.deepEqual(m.files, []);
  // 与数得出文件的一起：并进同一句
  const xlsx = info("xlsx", { locallyModified: true, changedFiles: ["a.py"] });
  const two = view.confirmModel([xlsx, unknown, creator]);
  assert.equal(
    two.body,
    "xlsx 里有 1 个文件、pdf 你改过，更新会覆盖这些改动；skill-creator 没改过。",
  );
});

test("确认框：改过的不止一个 skill 时文件清单带上 skill 名", () => {
  const xlsx = info("xlsx", { locallyModified: true, changedFiles: ["a.py"] });
  const m = view.confirmModel([pdf, xlsx]);
  assert.equal(m.body, "pdf 里有 2 个文件、xlsx 里有 1 个文件你改过，更新会覆盖这些改动。");
  assert.deepEqual(m.files, ["pdf/SKILL.md", "pdf/scripts/fill.py", "xlsx/a.py"]);
});

test("纸窗：`✓ 已更新 2 个 skill` + 撤销；单个写名字；做不成与部分成带原因", () => {
  assert.deepEqual(view.updatedToast(outcome(["pdf", "skill-creator"])), {
    kind: "success",
    sentence: "market.toast.updateDone",
    count: 2,
    undoable: true,
  });
  assert.deepEqual(view.updatedToast(outcome(["pdf"])), {
    kind: "success",
    sentence: "market.toast.updateDone",
    names: ["pdf"],
    undoable: true,
  });
  assert.equal(view.updatedToast(outcome(["pdf"], {}, null)).undoable, false);
  assert.deepEqual(view.updatedToast(outcome([], { pdf: "GitHub 暂时限流，稍后再试" }, null)), {
    kind: "cannot",
    sentence: "market.toast.updateCannot",
    names: ["pdf"],
    reason: "GitHub 暂时限流，稍后再试",
    undoable: false,
  });
  const partial = view.updatedToast(outcome(["pdf"], { docx: "下载失败" }));
  assert.equal(partial.kind, "partial");
  assert.equal(say(partial.sentence), "已更新");
  assert.equal(say("market.toast.updateDone", { names: "pdf" }), "已更新 pdf");
  assert.equal(say("market.toast.updateCannot", { names: "pdf" }), "pdf 更新失败");
  assert.deepEqual(partial.tally, { done: 1, failed: 1 });
  assert.equal(partial.reason, "docx：下载失败");
  assert.equal(partial.undoable, true);
});

test("更新成了的从列表里拿掉（按位置 + 名字），撤销放回", () => {
  const same = info("pdf", { location: "project:/p" });
  const { rest, removed } = view.afterUpdate([pdf, creator, same], [{ location: "global", name: "pdf" }]);
  assert.deepEqual(
    rest.map((u) => `${u.location}:${u.name}`),
    ["global:skill-creator", "project:/p:pdf"],
    "别的位置的同名 skill 不动；没更新成的留着",
  );
  assert.deepEqual(removed, [pdf]);
  assert.deepEqual(
    view.restoreUpdates(rest, removed).map((u) => u.name),
    ["skill-creator", "pdf", "pdf"],
  );
  assert.equal(view.restoreUpdates([pdf], [pdf]).length, 1, "已经在的不重复放");
});

test("按下之后查的结果是降级来的：限流说固定句，连接不上说无法连接", () => {
  assert.equal(view.fallbackNotice(null), null);
  assert.equal(
    view.fallbackNotice({ service: "GitHub", cachedAt: 1, rateLimited: true }),
    "GitHub 暂时限流，稍后再试",
  );
  assert.equal(
    view.fallbackNotice({ service: "GitHub", cachedAt: null, rateLimited: false }),
    "无法连接 GitHub，请检查网络",
  );
});

test("设置行 `自动检查 skill 更新` 的灰字：何时查。上次的时刻（两句短句，不用「 · 」串，#388 R18）；没有更新接「，没有更新」，有更新不写数量；没拿到结果只写时刻；从没查过", () => {
  const now = new Date(2026, 8, 27, 18, 0);
  const at = (d: Date) => Math.floor(d.getTime() / 1000);
  const when = "打开 Skills 页时检查，每 6 小时最多一次";
  // 有更新：数量写在右端的 `看 2 个更新` 上，灰字不写
  assert.equal(
    view.autoCheckNote(at(new Date(2026, 8, 27, 14, 32)), 2, now),
    `${when}。上次：今天 14:32`,
  );
  assert.equal(
    view.autoCheckNote(at(new Date(2026, 8, 26, 9, 5)), 0, now),
    `${when}。上次：昨天 09:05，没有更新`,
  );
  assert.equal(
    view.autoCheckNote(at(new Date(2026, 8, 20, 8, 0)), null, now),
    `${when}。上次：9月20日 08:00`,
  );
  assert.equal(view.clockText(at(new Date(2025, 11, 31, 23, 59)), now), "2025年12月31日 23:59");
  assert.equal(view.autoCheckNote(null, null, now), `${when}。还没有检查过`);
});

// ---- store：换假的 core ----

function fakeBackend() {
  const calls: string[] = [];
  let check: UpdateCheck = {
    updates: [pdf, creator, docx],
    checkedAt: 100,
    stripVisible: true,
    fallback: null,
  };
  let checkError: string | null = null;
  let updateResult: InstallOutcome | string = outcome(["skill-creator"]);
  let undoError: string | null = null;
  let undoReport: SyncReport = { entries: [] };
  let progressSeen: () => unknown = () => null;
  let seenProgress: unknown = null;
  /// 逐个报的进度（#619）：每报一次记下 store 此刻的样子（`watchProgress` 读的）
  let script: UpdateProgress[] | null = null;
  const seenEach: unknown[] = [];
  const backend = {
    async check(force: boolean) {
      calls.push(`check:${force}`);
      if (checkError) throw checkError;
      return check;
    },
    async update(
      targets: UpdateTarget[],
      overwrite: boolean,
      progress: (p: UpdateProgress) => void,
    ) {
      calls.push(`update:${targets.map((t) => t.name).join(",")}:${overwrite}`);
      progress({ done: 0, total: targets.length });
      seenProgress = progressSeen();
      for (const p of script ?? []) {
        progress(p);
        seenEach.push(progressSeen());
      }
      if (typeof updateResult === "string") throw updateResult;
      return updateResult;
    },
    async undo(id: string) {
      calls.push(`undo:${id}`);
      if (undoError) throw undoError;
      return undoReport;
    },
    async release(id: string) {
      calls.push(`release:${id}`);
    },
    async dismiss(shas: string[]) {
      calls.push(`dismiss:${shas.join(",")}`);
    },
  };
  return {
    backend,
    calls,
    setCheck: (c: UpdateCheck) => (check = c),
    failCheck: (e: string | null) => (checkError = e),
    setUpdate: (r: InstallOutcome | string) => (updateResult = r),
    failUndo: (e: string | null) => (undoError = e),
    setUndoReport: (r: SyncReport) => (undoReport = r),
    /// 更新在等时，store 里此刻的进度
    watchProgress: (read: () => unknown) => (progressSeen = read),
    seenProgress: () => seenProgress,
    setScript: (s: UpdateProgress[] | null) => (script = s),
    seenEach: () => seenEach,
  };
}

test("store：打开 SKILLS 页查一次（force=false）；同一时刻只查一次；结果全应用一份", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  assert.equal(store.get().loaded, false);
  await Promise.all([store.check(false, "auto"), store.check(false, "auto")]);
  assert.deepEqual(f.calls, ["check:false"]);
  const s = store.get();
  assert.equal(s.loaded, true);
  assert.equal(s.updates.length, 3);
  assert.equal(s.checkedAt, 100);
  assert.equal(s.stripVisible, true);
  assert.equal(s.checking, null);
});

test("store：自动检查失败或被限流一句不说；`立即检查` 被限流在按下处说、不重试", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  f.failCheck("GitHub 暂时限流，稍后再试");
  await store.check(false, "auto");
  assert.equal(store.get().notice, null);
  await store.check(true, "settings");
  assert.equal(store.get().notice?.trigger, "settings");
  assert.equal(store.get().notice?.text, "GitHub 暂时限流，稍后再试");
  assert.deepEqual(f.calls, ["check:false", "check:true"], "不自动重试");
  // 降级结果（带 fallback）：列表照样换成缓存，按下处说一句
  f.failCheck(null);
  f.setCheck({
    updates: [pdf],
    checkedAt: 50,
    stripVisible: true,
    fallback: { service: "GitHub", cachedAt: 50, rateLimited: true },
  });
  await store.check(true, "settings");
  assert.equal(store.get().updates.length, 1);
  assert.equal(store.get().notice?.text, "GitHub 暂时限流，稍后再试");
});

test("store：× 记下全部新版本的 tree SHA，提示条收起", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  await store.dismiss();
  assert.equal(store.get().stripVisible, false);
  assert.equal(f.calls.at(-1), "dismiss:r-docx,r-pdf,r-skill-creator");
  // 行上的 `有更新` 仍在：列表不动
  assert.equal(store.get().updates.length, 3);
});

test("store（AC15）：都没改过直接更新、不确认；纸窗带撤销；撤销放回、文件变了通知页面", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  let rescans = 0;
  store.onFilesChanged(() => rescans++);
  await store.check(false, "auto");
  await store.request([creator], rowTrigger(creator));
  assert.equal(store.get().confirm, null);
  assert.equal(f.calls.at(-1), "update:skill-creator:false");
  assert.deepEqual(
    store.get().updates.map((u) => u.name),
    ["pdf", "docx"],
  );
  assert.equal(store.get().result?.undoId, "u1");
  assert.equal(store.get().result?.toast.sentence, "market.toast.updateDone");
  assert.equal(rescans, 1);
  await store.undo();
  assert.equal(f.calls.at(-1), "undo:u1");
  assert.equal(store.get().result, null);
  assert.deepEqual(
    store
      .get()
      .updates.map((u) => u.name)
      .sort(),
    ["docx", "pdf", "skill-creator"],
  );
  assert.equal(rescans, 2);
});

test("store（#509）：纸窗消失撤销就作废——换下的旧版交给后端收尾，之后 ⌘Z 撤不了", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  await store.request([creator], rowTrigger(creator));
  assert.equal(store.get().result?.lease?.live, true, "纸窗在，撤销在");
  store.clearResult();
  assert.equal(store.get().result, null);
  assert.equal(f.calls.at(-1), "release:u1");
  await store.undo();
  assert.ok(!f.calls.includes("undo:u1"), "纸窗消失之后 ⌘Z 不再撤");
});

test("store（#509）：悬停停表期间纸窗一直在，撤得了；撤过的不收尾、不再撤", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  await store.request([creator], rowTrigger(creator));
  const lease = store.get().result?.lease;
  lease?.show();
  await store.undo();
  assert.equal(f.calls.at(-1), "undo:u1");
  const before = f.calls.length;
  await store.undo();
  store.clearTransient();
  assert.equal(f.calls.length, before, "撤过的不再撤、不收尾");
});

test("store（#509）：下一次更新顶掉上一窗、页面卸下、纸窗卸下（切走）都让撤销作废", async () => {
  const queued: Array<() => void> = [];
  const f = fakeBackend();
  const store = createUpdateStore(f.backend, (fn) => queued.push(fn));
  await store.check(false, "auto");
  await store.request([creator], rowTrigger(creator));
  f.setUpdate(outcome(["docx"], {}, "u2"));
  await store.request([docx], rowTrigger(docx));
  assert.ok(f.calls.includes("release:u1"), "被下一窗顶掉");
  assert.equal(store.get().result?.undoId, "u2");
  store.clearTransient();
  assert.equal(f.calls.at(-1), "release:u2", "页面卸下");

  const canvas = info("canvas");
  f.setUpdate(outcome(["canvas"], {}, "u3"));
  await store.request([canvas], rowTrigger(canvas));
  const lease = store.get().result?.lease;
  lease?.show();
  lease?.hide();
  queued.splice(0).forEach((fn) => fn());
  assert.equal(f.calls.at(-1), "release:u3", "纸窗卸下（切到别的页）");
  assert.equal(store.get().result, null, "回来时不再出一颗撤不了的键");
});

test("store（AC15）：有本地改过的先确认；取消什么都不动；确认后才传 overwriteModified", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  await store.request([pdf, creator], "strip");
  assert.deepEqual(store.get().confirm?.targets, [pdf, creator]);
  assert.equal(store.get().confirm?.trigger, "strip");
  store.cancel();
  assert.equal(store.get().confirm, null);
  assert.ok(!f.calls.some((c) => c.startsWith("update:")), "取消则文件不变");
  f.setUpdate(outcome(["pdf", "skill-creator"]));
  await store.request([pdf, creator], "strip");
  await store.confirm();
  assert.equal(f.calls.at(-1), "update:pdf,skill-creator:true");
  assert.equal(store.get().result?.toast.count, 2);
  assert.equal(store.get().stripVisible, true, "当前还剩 docx");
});

test("store：更新被限流在按下的那一处说（提示条 / 抽屉那一行），不重试；更新完最后一个提示条收起", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  f.setUpdate("GitHub 暂时限流，稍后再试");
  await store.request([creator], "strip");
  assert.equal(store.get().notice?.trigger, "strip");
  assert.equal(store.get().busy, null);
  assert.equal(f.calls.filter((c) => c.startsWith("update:")).length, 1);
  f.setUpdate(outcome(["pdf", "skill-creator", "docx"]));
  await store.request([pdf, creator, docx], "strip");
  await store.confirm();
  assert.equal(store.get().updates.length, 0);
  assert.equal(store.get().stripVisible, false);
});

test("store：撤销没成出一窗 `撤销失败`；页面卸下收起确认框与纸窗", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  await store.request([creator], "strip");
  f.failUndo("撤销已过期");
  await store.undo();
  assert.equal(store.get().result?.toast.sentence, "market.toast.undoCannot");
  assert.equal(say("market.toast.undoCannot"), "撤销失败");
  assert.equal(store.get().result?.undoId, null);
  store.clearTransient();
  assert.equal(store.get().result, null);
});

test("store（#561）：撤销返回的报告里有失败条目：出一窗 `撤销失败 · 原因`，不当撤成了；文件变了照样重扫", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  let rescans = 0;
  store.onFilesChanged(() => rescans++);
  await store.check(false, "auto");
  await store.request([creator], "strip");
  const occupied = say("market.undo.origOccupied");
  const at = `${HOME}/.agents/skills/skill-creator`;
  f.setUndoReport({
    entries: [
      {
        action: { kind: "create", itemName: "skill-creator", sourcePath: "/held/x", targetPath: at, target: "" },
        outcome: { status: "failed", reason: occupied },
      },
    ],
  });
  await store.undo();
  const result = store.get().result;
  assert.equal(result?.toast.kind, "cannot");
  assert.equal(result?.toast.sentence, "market.toast.undoCannot");
  assert.equal(result?.toast.reason, occupied);
  assert.equal(result?.undoId, null);
  assert.equal(store.get().undoing, false);
  assert.equal(rescans, 2, "文件可能动过：页面重扫");
});

test("store（#320）：查更新、更新、撤销出错，提示条只取给人看的那一句，系统原文不上去", async () => {
  const raw = "[internal] Sophia 的数据读取失败\n[detail] Permission denied (os error 13)";
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  await store.request([creator], "strip");
  f.failUndo(raw);
  await store.undo();
  assert.equal(store.get().result?.toast.reason, "Sophia 的数据读取失败");
  f.failCheck(raw);
  await store.check(true, "settings");
  assert.equal(store.get().notice?.text, "Sophia 的数据读取失败");
  f.failCheck(null);
  f.setUpdate(raw);
  await store.request([docx], "strip");
  assert.equal(store.get().notice?.text, "Sophia 的数据读取失败");
});

test("store（#605）：`全部更新` 在等时有进度；没更新成的换成「没更新」那一条、纸窗只报数；`再试一次` 只重试能重试的；× 收起、这一批不再提", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  f.watchProgress(() => store.get().progress);
  f.setUpdate({
    ...outcome(["skill-creator"]),
    updated: [{ location: "global", name: "skill-creator" }],
    failures: [
      { location: "project:/Users/you/code/CardBox", name: "docx", reason: "无法连接 GitHub，请检查网络", retryable: true },
    ],
  });
  await store.request([creator, docx], "strip");
  assert.deepEqual(f.seenProgress(), { done: 0, total: 2 }, "在等时进度进 store");
  const s = store.get();
  assert.equal(s.progress, null, "做完收起");
  assert.deepEqual(
    s.failureStrip?.map((x) => x.name),
    ["docx"],
  );
  assert.equal(s.failed["project:/Users/you/code/CardBox\u0000docx"]?.reason, "无法连接 GitHub，请检查网络");
  assert.equal(s.result?.toast.kind, "partial");
  assert.equal(s.result?.toast.reason, undefined, "原因在提示条上说，纸窗只报数");
  assert.deepEqual(
    s.updates.map((u) => u.name),
    ["pdf", "docx"],
  );
  // 再试一次：只重试能重试的（docx）；成了「没更新」那一条收起，抽屉里的原因也清掉
  f.setUpdate({
    ...outcome(["docx"]),
    updated: [{ location: "project:/Users/you/code/CardBox", name: "docx" }],
    failures: [],
  });
  await store.retryFailed();
  assert.match(f.calls.at(-1) ?? "", /^update:docx:/);
  assert.equal(store.get().failureStrip, null);
  assert.deepEqual(store.get().failed, {});
  // 再来一次没成、按 ×：收起，这一批也不再提
  f.setUpdate({
    ...outcome([]),
    failed: { pdf: "压缩包里有指向文件夹外的软链接，为安全起见不安装" },
    updated: [],
    failures: [
      { location: "global", name: "pdf", reason: "压缩包里有指向文件夹外的软链接，为安全起见不安装", retryable: false },
    ],
  });
  await store.request([pdf], "strip");
  await store.confirm();
  assert.equal(store.get().failureStrip?.length, 1);
  await store.retryFailed();
  assert.equal(f.calls.filter((c) => c.startsWith("update:pdf")).length, 1, "不能重试的不重试");
  await store.dismissFailures();
  assert.equal(store.get().failureStrip, null);
  assert.equal(store.get().stripVisible, false);
  assert.equal(f.calls.at(-1), "dismiss:r-pdf");
});

test("store（#619）：`全部更新` 每处理完一个，那一行当场变——成了的拿掉、没成的当场记原因、开始下载的那组正在更新、其余排队；整批结束收起，撤销放回整批", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  const tdd = info("tdd", { remoteTreeSha: "r-tdd" });
  f.setCheck({ updates: [creator, docx, tdd], checkedAt: 1, stripVisible: true, fallback: null });
  await store.check(false, "auto");
  const g = (name: string) => ({ location: "global", name });
  const d = { location: "project:/Users/you/code/CardBox", name: "docx" };
  const k = (u: { location: string; name: string }) => view.updateKey(u);
  const reason = "无法连接 GitHub，请检查网络";
  f.watchProgress(() => {
    const s = store.get();
    return {
      names: s.updates.map((u) => u.name),
      rows: { ...s.rows },
      failed: Object.keys(s.failed),
      batch: s.batch?.map((u) => u.name),
      progress: s.progress,
    };
  });
  f.setScript([
    { done: 0, total: 3, started: [g("skill-creator"), g("tdd")], updated: null, failed: null },
    { done: 1, total: 3, started: [], updated: g("skill-creator"), failed: null },
    {
      done: 2,
      total: 3,
      started: [],
      updated: null,
      failed: { ...g("tdd"), reason, retryable: true },
    },
    { done: 2, total: 3, started: [d], updated: null, failed: null },
    { done: 3, total: 3, started: [], updated: d, failed: null },
  ]);
  f.setUpdate({
    ...outcome(["skill-creator", "docx"]),
    updated: [g("skill-creator"), d],
    failures: [{ ...g("tdd"), reason, retryable: true }],
  });
  await store.request([creator, docx, tdd], "strip");
  const [started, first, second, third] = f.seenEach() as {
    names: string[];
    rows: Record<string, string>;
    failed: string[];
    batch: string[];
    progress: unknown;
  }[];
  assert.deepEqual(
    started.rows,
    { [k(g("skill-creator"))]: "updating", [k(d)]: "queued", [k(g("tdd"))]: "updating" },
    "一个仓库开始下载：这一组一起正在更新，别的排队",
  );
  assert.deepEqual(
    started.batch,
    ["skill-creator", "docx", "tdd"],
    "这一批开始时的那几条，整批进行中不变",
  );
  assert.deepEqual(first.names, ["docx", "tdd"], "成了的当场拿掉（键随之消失、设置里的 N 跟着减）");
  assert.equal(first.rows[k(g("skill-creator"))], undefined);
  assert.deepEqual(first.progress, { done: 1, total: 3 });
  assert.deepEqual(second.failed, [k(g("tdd"))], "没成的当场记原因（抽屉末尾 `上次没更新成`）");
  assert.equal(second.rows[k(g("tdd"))], undefined, "没成的不再排队，键回来（整批结束才能按）");
  assert.deepEqual(second.names, ["docx", "tdd"]);
  assert.equal(third.rows[k(d)], "updating");
  assert.deepEqual(third.batch, ["skill-creator", "docx", "tdd"]);
  const s = store.get();
  assert.equal(s.busy, null);
  assert.equal(s.batch, null, "整批结束：按剩下的重新筛");
  assert.deepEqual(s.rows, {});
  assert.deepEqual(
    s.updates.map((u) => u.name),
    ["tdd"],
  );
  assert.deepEqual(
    s.failureStrip?.map((x) => x.name),
    ["tdd"],
  );
  // 撤销仍是整批一次：逐个拿掉的一起放回
  await store.undo();
  assert.deepEqual(
    store
      .get()
      .updates.map((u) => u.name)
      .sort(),
    ["docx", "skill-creator", "tdd"],
  );
});

test("store（#619）：单行 `更新` 也按进度走（排队 → 正在更新 → 拿掉）；整批出错时逐个拿掉的放回、页面重扫", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  f.setCheck({ updates: [creator, docx], checkedAt: 1, stripVisible: true, fallback: null });
  await store.check(false, "auto");
  let rescans = 0;
  store.onFilesChanged(() => rescans++);
  const g = { location: "global", name: "skill-creator" };
  f.watchProgress(() => ({ rows: { ...store.get().rows }, n: store.get().updates.length }));
  f.setScript([
    { done: 0, total: 1, started: [g], updated: null, failed: null },
    { done: 1, total: 1, started: [], updated: g, failed: null },
  ]);
  f.setUpdate("Sophia 的数据读取失败");
  await store.request([creator], rowTrigger(creator));
  assert.deepEqual(f.seenProgress(), { rows: { [view.updateKey(g)]: "queued" }, n: 2 });
  assert.deepEqual(f.seenEach(), [
    { rows: { [view.updateKey(g)]: "updating" }, n: 2 },
    { rows: {}, n: 1 },
  ]);
  const s = store.get();
  assert.deepEqual(s.updates.map((u) => u.name).sort(), ["docx", "skill-creator"], "出错：放回");
  assert.equal(s.batch, null);
  assert.deepEqual(s.rows, {});
  assert.equal(rescans, 1, "文件可能动过：重扫");
  assert.equal(s.notice?.text, "Sophia 的数据读取失败");
});

test("store（#605）：两个位置里同名的，成了的只拿掉那一个位置的", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  const here = info("pdf");
  const there = info("pdf", { location: "project:/p" });
  f.setCheck({ updates: [here, there], checkedAt: 1, stripVisible: true, fallback: null });
  await store.check(false, "auto");
  f.setUpdate({
    ...outcome(["pdf"], { pdf: "本地的 skill 文件夹不在了" }),
    updated: [{ location: "project:/p", name: "pdf" }],
    failures: [{ location: "global", name: "pdf", reason: "本地的 skill 文件夹不在了", retryable: false }],
  });
  await store.request([here, there], "strip");
  assert.deepEqual(
    store.get().updates.map((u) => u.location),
    ["global"],
  );
  assert.deepEqual(
    store.get().failureStrip?.map((x) => x.location),
    ["global"],
  );
});

test("提示条（#605）：写名字；1 个时键是单数；在等时 `正在更新 3 / 18`；没更新的按原因归并", () => {
  const text = (names: string[]) =>
    view
      .stripPieces(names)
      .map((p) => (typeof p === "string" ? p : `[${p.name}]`))
      .join("");
  assert.equal(text(["web-access"]), "[web-access] 有新版本");
  assert.equal(text(["grilling", "tdd"]), "[grilling] 和 [tdd] 有新版本");
  assert.equal(text(["ask-matt", "tdd", "wizard"]), "[ask-matt] 等 3 个 skill 有新版本");
  assert.equal(text(["数据", "tdd", "wizard"]), "[数据]等 3 个 skill 有新版本", "汉字名紧贴");
  assert.equal(view.stripTip(["web-access"]), undefined);
  assert.equal(view.stripTip(["ask-matt", "tdd", "wizard"]), "ask-matt、tdd、wizard");
  assert.deepEqual(view.stripKeys(1, false), { only: "只看这个", update: "更新" });
  assert.deepEqual(view.stripKeys(2, false), { only: "只看这些", update: "全部更新" });
  assert.equal(view.stripKeys(1, true).only, "显示全部");
  assert.equal(view.progressLabel(null), "正在更新");
  assert.equal(view.progressLabel({ done: 3, total: 18 }), "正在更新 3 / 18");
  const fail = (name: string, reason: string) => ({ location: "global", name, reason, retryable: false });
  const failures = [
    fail("grilling", "无法连接 GitHub，请检查网络"),
    fail("web-access", "压缩包里有指向文件夹外的软链接，为安全起见不安装"),
    fail("tdd", "无法连接 GitHub，请检查网络"),
  ];
  assert.equal(
    view.failureSentence(failures),
    "3 个 skill 没更新：grilling、tdd 无法连接 GitHub，请检查网络；web-access 压缩包里有指向文件夹外的软链接，为安全起见不安装",
  );
  assert.deepEqual(view.failureTip(failures), [
    "grilling、tdd：无法连接 GitHub，请检查网络",
    "web-access：压缩包里有指向文件夹外的软链接，为安全起见不安装",
  ]);
  assert.equal(view.lastFailedLine("无法连接 GitHub"), "上次没更新成：无法连接 GitHub");
  const strip = render(UpdateStrip, {
    open: true,
    names: ["web-access"],
    onlyThese: false,
    onToggleOnly: () => {},
    onUpdateAll: () => {},
    onDismiss: () => {},
    failures: [{ ...failures[0], retryable: true }],
    onRetry: () => {},
  });
  assert.match(strip, /1 个 skill 没更新：grilling 无法连接 GitHub/);
  assert.match(strip, />再试一次<\/button>/);
  assert.doesNotMatch(strip, /mark--new/, "没更新的那一条是红三角，不是蓝点");
  const noRetry = render(UpdateStrip, {
    open: true,
    names: ["web-access"],
    onlyThese: false,
    onToggleOnly: () => {},
    onUpdateAll: () => {},
    onDismiss: () => {},
    failures: [failures[1]],
    onRetry: () => {},
  });
  assert.doesNotMatch(noRetry, /再试一次/, "再试也一样的不给重试");
});

// ---- 渲染 ----

test("灰面板的一次性说明用法：句子与 × 之间两颗紧凑默认键；在等的那颗只锁它自己；键带公开钩子 data-hint-action", () => {
  const html = render(NoticePanel, {
    scope: "section",
    mark: false,
    open: true,
    onClose: () => {},
    message: "2 个 skill 有新版本",
    action: { label: "只看这些", onClick: () => {} },
    secondary: { label: "全部更新", onClick: () => {}, busy: "正在更新" },
  });
  assert.match(
    html,
    /ss-noticepanel__message">2 个 skill 有新版本<\/span><span class="ss-busyhost" data-busyslot=""><span class="ss-noticepanel__actions"><span class="ss-noticepanel__key" data-hint-action="只看这些">/,
  );
  assert.match(html, /ss-btn ss-btn--compact"[^>]*>只看这些<\/button>/);
  // 在等的那颗：门槛前锁住、外观不变（另一颗照常）
  assert.match(
    html,
    /data-hint-action="全部更新"><span class="ss-locked" data-busyslot="" aria-busy="true">(<span[^>]*>)?<button[^>]*>全部更新<\/button>/,
  );
  assert.doesNotMatch(html, /data-hint-action="只看这些"><span class="ss-locked"/);
  assert.doesNotMatch(html, /ss-btn--primary/, "不是墨键");
  // 没有 ! 的 × 默认是新手提示的「知道了，不再提示」
  assert.match(html, /role="tooltip"[^>]*>知道了，不再提示</);
  const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  assert.match(css, /\.ss-noticepanel__actions \{[^}]*gap: var\(--space-xs\)/);
});

test("提示条：`pdf 和 skill-creator 有新版本` · `只看这些` · `全部更新` · ×（这一批不再提示）；只看这些后换 `显示全部`", () => {
  const props = {
    open: true,
    names: ["pdf", "skill-creator"],
    onlyThese: false,
    onToggleOnly: () => {},
    onUpdateAll: () => {},
    onDismiss: () => {},
  };
  const html = render(UpdateStrip, props);
  assert.match(
    html,
    /<span class="update-strip__name">pdf<\/span> 和 <span class="update-strip__name">skill-creator<\/span> 有新版本/,
  );
  assert.match(html, />只看这些<\/button>/);
  assert.match(html, />全部更新<\/button>/);
  assert.match(html, /role="tooltip"[^>]*>这一批不再提示</);
  assert.doesNotMatch(
    html,
    /<div class="update-strip/,
    "不另包一层（宿主的 :has(> [data-hint]) 要认得到）",
  );
  assert.match(render(UpdateStrip, { ...props, onlyThese: true }), />显示全部<\/button>/);
  assert.equal(render(UpdateStrip, { ...props, open: false }), "");
});

test("行上的 `更新` 键：平贴纸面键 + 下载图标，读屏名 `更新 pdf`；正在更新、排队中、别处在更新各说各的原因（#619）", () => {
  const ok = render(UpdateKey, { info: pdf, onUpdate: () => {} });
  assert.match(ok, /class="ss-btn ss-btn--flat"[^>]*aria-label="更新 pdf"/);
  assert.match(ok, /ss-btn__icon/);
  assert.match(ok, />更新<\/button>/);
  assert.doesNotMatch(ok, /aria-disabled|disabled=/);
  assert.doesNotMatch(ok, /update-mark|有更新|<svg[^>]*><circle/, "键里键旁没有蓝点、没有灰字");
  // 别处在更新（`全部更新` 进行中、另一行在更新）：键留在 Tab 顺序里（不是 disabled），按下说原因
  const blocked = render(UpdateKey, { info: pdf, onUpdate: () => {}, phase: "blocked" });
  assert.match(blocked, /<button[^>]*aria-disabled="true"[^>]*>/);
  assert.doesNotMatch(blocked, /\sdisabled=/);
  assert.match(blocked, /role="tooltip"[^>]*>正在更新</);
  // 排在这一批里、还没轮到：同样留在 Tab 顺序里，按下说排队
  const queued = render(UpdateKey, { info: pdf, onUpdate: () => {}, phase: "queued" });
  assert.match(queued, /<button[^>]*aria-disabled="true"[^>]*>/);
  assert.match(queued, /role="tooltip"[^>]*>排队中，前面的更新完就轮到它</);
  // 变淡不锁指针（按下 / 停上去要出提示框）：不用 BusySlot dim 的包层
  assert.doesNotMatch(queued + blocked, /ss-busyslot-dim/);
  const css = readFileSync(new URL("../src/market/Update.css", import.meta.url), "utf8");
  assert.match(css, /\.update-key__key\.is-dim\s*\{\s*opacity: var\(--busy-dim\);\s*\}/);
  assert.doesNotMatch(css, /pointer-events/);
  // 这一行在等：BusySlot 替换形态（过了门槛原位换成刻度 + `正在更新`，与 `全部更新` 里的一行同一个样子）；
  // 门槛前键还在、锁着，按下说 `正在更新`
  const busy = render(UpdateKey, { info: pdf, onUpdate: () => {}, phase: "updating" });
  assert.match(busy, /class="ss-locked" data-busyslot=""/);
  assert.doesNotMatch(busy, /ss-busyslot-key/);
  assert.match(
    busy,
    /<button[^>]*aria-disabled="true"[^>]*aria-label="更新 pdf"|aria-label="更新 pdf"[^>]*aria-disabled="true"/,
  );
  assert.match(busy, /role="tooltip"[^>]*>正在更新</);
  // 更新不成的一句锚在键下
  const said = render(UpdateKey, {
    info: pdf,
    onUpdate: () => {},
    notice: "GitHub 暂时限流，稍后再试",
    noticeAt: 1,
  });
  assert.match(said, /ss-floattoast/);
  assert.doesNotMatch(css, /update-mark/);
});

test("抽屉末行：有新版本 · `看改动 ↗`（句后浅键 inline，#673；来自哪个仓库在上一行，#692 来自只说一次）；更新键不在这里（同一个动作只放一处）", () => {
  const html = render(UpdateDrawerLine, { info: pdf });
  assert.match(html, /<span class="update-line__text">有新版本<span class="update-line__leave">/);
  assert.doesNotMatch(html, /来自/);
  assert.doesNotMatch(html, />更新<\/button>|aria-label="更新 pdf"/);
  // 外链跟在句子里、不垫底；与前面同样一个 · 隔开，· 与键包在一起（折行时一起走）
  assert.match(
    html,
    /有新版本<span class="update-line__leave"><span class="update-line__sep">·<\/span>[^]*?class="ss-btn ss-btn--quiet ss-btn--inline"[^>]*>看改动[^]*?role="tooltip"[^>]*>https:\/\/github.com\/anthropics\/skills\/commits\/main\/skills\/pdf</,
  );
});

test("行右键菜单里的 `更新`：排在其余项之前、后跟分隔线；别处在更新时不放", () => {
  let ran = 0;
  const items = view.updateMenuItems(() => ran++, false);
  assert.equal(items.length, 2);
  const first = items[0];
  assert.ok(first !== "separator");
  assert.equal(first.label, "更新");
  first.run();
  assert.equal(ran, 1);
  assert.equal(items[1], "separator");
  assert.deepEqual(
    view.updateMenuItems(() => ran++, true),
    [],
  );
});

test("门槛之前、排队中键还是那一颗：同一个 <button>、不加 disabled（焦点不丢），只换成 aria-disabled", () => {
  const idle = render(UpdateKey, { info: pdf, onUpdate: () => {} });
  const busy = render(UpdateKey, { info: pdf, onUpdate: () => {}, phase: "queued" });
  const button = (html: string) => html.match(/<button[^>]*>/g) ?? [];
  assert.equal(button(idle).length, 1);
  assert.equal(button(busy).length, 1, "不换成别的元素");
  const attrs = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];
  assert.equal(attrs(button(busy)[0], "aria-label"), attrs(button(idle)[0], "aria-label"));
  assert.doesNotMatch(button(busy)[0], /\sdisabled(=|\s|>)/);
  assert.match(button(busy)[0], /aria-disabled="true"/);
  assert.doesNotMatch(button(idle)[0], /aria-disabled/);
});

test("确认框：正中、标题一问、正文说哪个改过、改过的文件清单等宽、墨键 `全部更新`", () => {
  const html = render(UpdateConfirm, {
    targets: [pdf, creator],
    onConfirm: () => {},
    onCancel: () => {},
  });
  assert.match(html, /ss-confirm-veil--full/);
  assert.match(html, /更新 2 个 skill？/);
  assert.match(html, /pdf 里有 2 个文件你改过，更新会覆盖这些改动；skill-creator 没改过。/);
  assert.match(
    html,
    /<ul class="update-confirm__files"[^>]*><li><span class="ss-mono ss-selectable ss-mono--inherit">SKILL.md<\/span>/,
  );
  assert.match(html, />取消<\/button>.*ss-btn--primary[^>]*>全部更新<\/button>/s);
  const css = readFileSync(new URL("../src/market/Update.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.update-confirm__files \{[^}]*background: var\(--recess\)[^}]*font-family: var\(--font-mono\)/,
  );
});

test("纸窗：`✓ 已更新 2 个 skill` + 撤销", () => {
  const html = render(UpdateResultToast, {
    toast: view.updatedToast(outcome(["pdf", "skill-creator"])),
    onUndo: () => {},
    onDismiss: () => {},
  });
  assert.match(html, /ss-toast--routine/);
  assert.match(html, /已更新<\/span>.*2<\/span> 个 skill/s);
  assert.match(html, />撤销<\/button>/);
});

test("设置 `自动检查 skill 更新`：一行设置行（2026-10-06 并成一行）——灰字何时查与上次；右端 `查看 N 个更新`（查到了才出）、`立即检查`、开关（不进设置就查）", () => {
  const src = withCopy(
    readFileSync(new URL("../src/pages/SettingsPage.tsx", import.meta.url), "utf8"),
  );
  // 并进 `Skills 和 MCP` 一节，不再单成一节；`上次检查` 那一行删掉
  assert.match(src, /<h2 className="settings-page__secname">Skills 和 MCP<\/h2>/);
  assert.doesNotMatch(src, /skill 更新<\/h2>|label="上次检查"|去看看/);
  const row = src.slice(
    src.indexOf('<SettingRow label="自动检查 skill 更新" note={autoCheckLine}>'),
  );
  assert.match(row, /^<SettingRow label="自动检查 skill 更新" note=\{autoCheckLine\}>/);
  const end = row.indexOf("</SettingRow>");
  const show = row.indexOf("查看 {count} 个更新");
  const check = row.indexOf("立即检查");
  const sw = row.indexOf("<Switch");
  // 右端一列依次：查看 N 个更新（数量写在键上）→ 立即检查 → 开关
  assert.ok(show > 0 && show < check && check < sw && sw < end);
  assert.match(row, /tn\("查看 \{count\} 个更新", updateCount\)/);
  assert.match(row, /updateCount !== null && updateCount > 0 && onShowUpdates/);
  assert.match(row, /<BusySlot busy=\{checkingSkills\} label="正在检查">/);
  assert.match(row, /autoCheck === null \? null : \(\s*<Switch[\s\S]*?label="自动检查 skill 更新"/);
  assert.match(src, /autoCheckNote\(/);
  assert.match(src, /useSkillUpdates\(\)/, "设置页不给 active：进设置不查");
  // 在 `关于` 之前
  assert.ok(src.indexOf("Skills 和 MCP</h2>") < src.indexOf("关于</h2>"));
  assert.ok(src.indexOf("<ScopeSection") < src.indexOf('label="自动检查 skill 更新"'));
});

test("store：设置里 `立即检查` 是主动要看——关掉过的这一批重新提示并清掉记录；自动检查照 core 的", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  f.setCheck({ updates: [pdf], checkedAt: 200, stripVisible: false, fallback: null });
  await store.check(false, "auto");
  assert.equal(store.get().stripVisible, false, "自动检查：× 掉过的不再提");
  await store.check(true, "settings");
  assert.equal(store.get().stripVisible, true, "立即检查：重新提示");
  assert.ok(f.calls.includes("dismiss:"), "关掉的记录清掉");
  f.setCheck({ updates: [], checkedAt: 300, stripVisible: false, fallback: null });
  await store.check(true, "settings");
  assert.equal(store.get().stripVisible, false, "没有更新就不提示");
});

test("store：设置的 `去看看` 请 SKILLS 页打开 只看这些，接一次就清掉", async () => {
  const f = fakeBackend();
  const store = createUpdateStore(f.backend);
  await store.check(false, "auto");
  assert.equal(store.takeOnlyThese(), false);
  store.askOnlyThese();
  assert.equal(store.get().wantOnlyThese, true);
  assert.equal(store.get().stripVisible, true);
  assert.equal(store.takeOnlyThese(), true);
  assert.equal(store.takeOnlyThese(), false);
});
test("有新版本的灰面板左端是 new 蓝点，不是 !（#407）；出错照旧 !", () => {
  const news = render(NoticePanel, {
    scope: "section",
    mark: "new",
    message: "有新版本：Sophia 0.2.0",
  });
  assert.match(
    news,
    /<span class="ss-noticepanel__mark ss-noticepanel__mark--new" aria-hidden="true">/,
  );
  assert.doesNotMatch(news, /<svg|aria-label="有更新"/, "蓝点不是图标、不带名字");
  assert.match(news, /role="note"/, "不是要处理的事");
  assert.doesNotMatch(news, /role="status"/, "没给 announce 就不主动念");
  const bad = render(NoticePanel, { scope: "section", message: "出错了" });
  assert.match(bad, /aria-label="要你动手"/);
  assert.doesNotMatch(bad, /mark--new/);
  const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  // 蓝点在与 `!` 同宽的 16 里居中，点本身 8
  assert.match(css, /\.ss-noticepanel__mark--new \{[^}]*width: 16px;[^}]*height: 16px;/);
  assert.match(
    css,
    /\.ss-noticepanel__mark--new::before \{[^}]*width: 8px;[^}]*background: var\(--new\)/,
  );
  const strip = render(UpdateStrip, {
    open: true,
    names: ["pdf", "skill-creator"],
    onlyThese: false,
    onToggleOnly: () => {},
    onUpdateAll: () => {},
    onDismiss: () => {},
  });
  assert.match(strip, /ss-noticepanel__mark--new/);
});

test("设置›关于的更新待办条：有新版本 / 下载中 / 已安装都是蓝点；读屏只念那一句，进度不进 live 区（#407）", () => {
  const props = { onInstall: () => {}, onRelaunch: () => {}, onLater: () => {} };
  const live = (html: string) => [...html.matchAll(/role="status">([^<]*)</g)].map((m) => m[1]);
  const avail = render(UpdatePending, {
    ...props,
    update: { kind: "available", version: "0.10.0" },
  });
  const down = render(UpdatePending, {
    ...props,
    update: { kind: "downloading", version: "0.10.0", percent: 43 },
  });
  const down2 = render(UpdatePending, {
    ...props,
    update: { kind: "downloading", version: "0.10.0", percent: 44 },
  });
  const done = render(UpdatePending, {
    ...props,
    update: { kind: "installed", version: "0.10.0" },
  });
  for (const html of [avail, down, done]) {
    assert.match(html, /ss-noticepanel__mark--new/);
    assert.doesNotMatch(html, /<svg[^>]*viewBox="0 0 16 16"/, "没有 !");
  }
  // 服务端渲染时 live 区还没填字（挂上之后才填，同提示队）；区在、且只此一处
  assert.equal((avail.match(/role="status"/g) ?? []).length, 1);
  assert.equal((done.match(/role="status"/g) ?? []).length, 1);
  // 进度 `正在下载 … · 43%` 过了 0.3 秒门槛才露出，那一句（BusySlot）有 announce 时不做 live 区
  const busySlot = readFileSync(new URL("../src/ui/BusySlot.tsx", import.meta.url), "utf8");
  assert.match(busySlot, /role=\{silent \? undefined : "status"\}/);
  const panel = readFileSync(new URL("../src/ui/NoticePanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /silent=\{announce !== undefined\}/);
  // 进页面时 live 区是空的；状态变了（有新版本 → 下载中 → 已安装）才有字，百分比变了不重念
  assert.deepEqual(live(avail), [""]);
  assert.deepEqual(live(down), [""]);
  const downText = say("settings.update.downloading", { version: "0.10.0" });
  assert.equal(announcedText("有新版本", downText), downText);
  assert.equal(announcedText(downText, downText), "");
  // 下载中的 announce 是只含版本的那句（不带百分比），所以点「下载并安装」后念一次、之后不随进度重念
  const pending = readFileSync(new URL("../src/pages/UpdatePending.tsx", import.meta.url), "utf8");
  assert.match(
    pending,
    /announce=\{\s*update\.kind === "downloading" \? t\("settings\.update\.downloading", \{ version \}\)/,
  );
  assert.ok(!downText.includes("%"));
  assert.match(done, /0\.10\.0 已安装|已安装/);
});
