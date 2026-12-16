//! 执行动作：逐项独立，每条动作自己成败，互不影响
use crate::fs::{create_link, entry_kind, real_path, remove_link, same_real, EntryKind};
use crate::models::*;
use std::io;
use std::path::{Path, PathBuf};

/// 只对 Create 建链、对 PlaceCopy 放副本（目标目录不存在就先建出来）；UpdateCopy 用原件更新记录在案的副本；
/// BrokenLink 仅在 clean_broken 时删除，删前重校验仍是软链。Unlink 与 BrokenLink 都不创建任何目录。
/// Unlink 不受 clean_broken 影响（确认在前端做）。
///
/// `copies` 是副本记录所在的数据目录（`copies.json`）：给 agent 加 skill 的三个入口——点格子、
/// 自动同步、市场安装——都传它，放副本、更新副本要记账。只撤链的调用方（移除来源、撤销安装）可以不传；
/// 不传时副本动作一律不做、如实报失败
pub fn execute(
    actions: &[PlannedAction],
    clean_broken: bool,
    style: LinkStyle,
    copies: Option<&crate::store::Store>,
) -> SyncReport {
    execute_with(actions, clean_broken, style, copies, &create_link)
}

/// 同 `execute`，建链这一步可替换（测试模拟文件系统回「不支持」，不用真去挂一块 exFAT）
pub(crate) fn execute_with(
    actions: &[PlannedAction],
    clean_broken: bool,
    style: LinkStyle,
    copies: Option<&crate::store::Store>,
    link: &dyn Fn(&Path, &Path, LinkStyle) -> io::Result<()>,
) -> SyncReport {
    SyncReport {
        entries: actions
            .iter()
            .map(|a| {
                let mut action = a.clone();
                let mut fail_kind = None;
                let mut detail = None;
                let outcome = outcome_for(
                    &mut action,
                    clean_broken,
                    style,
                    copies,
                    link,
                    &mut fail_kind,
                    &mut detail,
                );
                ReportEntry {
                    action,
                    outcome,
                    fail_kind,
                    detail,
                }
            })
            .collect(),
    }
}

/// io 错误属于哪一类失败：权限不够（EACCES、Windows 的拒绝访问）与只读文件系统都算「无法写入」，
/// 磁盘满、要动的东西不在了各一类；前端据此说人话，不去认操作系统的英文错误串。
/// 分不进去的（spec S18）为 None：算 Sophia 自身没料到的情况
pub(crate) fn fail_kind_of(e: &io::Error) -> Option<FailKind> {
    use crate::atomicfile::{write_failure, WriteFailure};
    match write_failure(e) {
        WriteFailure::NoPermission | WriteFailure::ReadOnly => return Some(FailKind::NoWrite),
        WriteFailure::DiskFull => return Some(FailKind::DiskFull),
        WriteFailure::Changed | WriteFailure::Other => {}
    }
    (e.kind() == io::ErrorKind::NotFound).then_some(FailKind::Missing)
}

/// 建链这一步的失败属于哪一类：先认「这里建不了链接」（`fs::link_unsupported`），其余同 `fail_kind_of`
pub(crate) fn link_fail_kind_of(e: &io::Error) -> Option<FailKind> {
    if crate::fs::link_unsupported(e) {
        return Some(FailKind::LinkUnsupported);
    }
    fail_kind_of(e)
}

/// 一次 io 失败：类别、给人看的原因句（分不进类的为空串）、已去隐私的原文（spec S18）。
/// 同时写一条日志；外部原因（四类与跨卷，`external`）只计数，分不进去的按 Sophia 自身的错误记一条
pub(crate) struct IoFail {
    pub kind: Option<FailKind>,
    pub reason: String,
    pub detail: String,
}

impl IoFail {
    /// 原因句；分不出类时（原因为空）换成调用处的失败句，不把系统原文当原因
    pub(crate) fn reason_or(self, main: impl FnOnce() -> String) -> String {
        if self.reason.is_empty() {
            main()
        } else {
            self.reason
        }
    }
}

/// `what` 是动作的英文标签（只进日志与错误记录，不是界面文案）。
/// 内部错误上报的出错位置是调用处（`#[track_caller]` 一路透传到 `capture_internal`，#320）：
/// 在调用处直接调或在闭包里调，不当函数值传
#[track_caller]
pub(crate) fn io_fail(what: &str, path: &Path, e: &io::Error) -> IoFail {
    io_fail_as(what, path, e, fail_kind_of(e))
}

/// 同 `io_fail`，类别由调用处给（建链用 `link_fail_kind_of`）
#[track_caller]
fn io_fail_as(what: &str, path: &Path, e: &io::Error, kind: Option<FailKind>) -> IoFail {
    let detail = crate::redact::redact(&e.to_string());
    log::warn!(
        "{what} {} failed: {detail}",
        crate::redact::redact(&path.display().to_string())
    );
    let reason = match kind {
        Some(FailKind::NoWrite) => crate::t!("common.write.noPermission"),
        Some(FailKind::DiskFull) => crate::t!("common.write.diskFull"),
        Some(FailKind::Missing) => crate::t!("skills.sync.gone"),
        // 建不了链接时通常已自动改放副本；没改成（没给副本记录处）才会走到这里。
        // 分不出类的没有人话原因：留空，由界面只写主句；原文在 `detail` 与日志里
        Some(FailKind::LinkUnsupported) | None => String::new(),
    };
    if external(e, kind) {
        crate::report::count_write_failure(e);
    } else {
        crate::report::capture_internal(&format!("{what}: {detail}"));
    }
    IoFail {
        kind,
        reason,
        detail,
    }
}

/// 是不是外部原因（只计数、不按 Sophia 自身异常上报）：分得进类的，以及跨卷改名——
/// 那是用户的磁盘布局（副本在外置盘、网络盘上），Sophia 的写法本应避开（副本都暂存在旁边），
/// 仍碰上时不是自身的错。跨卷没有对应的失败类别：原句当原因
fn external(e: &io::Error, kind: Option<FailKind>) -> bool {
    kind.is_some() || crate::fs::crosses_volume(e)
}

/// io 错误变失败结果，同时记下失败类别与原文
#[track_caller]
pub(crate) fn io_failed(
    what: &str,
    path: &Path,
    e: &io::Error,
    fail_kind: &mut Option<FailKind>,
    detail: &mut Option<String>,
) -> Outcome {
    let fail = io_fail(what, path, e);
    *fail_kind = fail.kind;
    *detail = Some(fail.detail);
    Outcome::Failed(fail.reason)
}

/// 目标目录不存在就地创建：从零开辟一个 harness 的 skill 目录是正常路径，不是错误。
/// 是否存在要跟随软链判断（is_dir），整目录软链也算已存在。建不出来时返回失败结果
fn ensure_target(
    target: &Path,
    fail_kind: &mut Option<FailKind>,
    detail: &mut Option<String>,
) -> Option<Outcome> {
    if target.is_dir() {
        return None;
    }
    let e = std::fs::create_dir_all(target).err()?;
    let fail = io_fail("mkdir-target", target, &e);
    *fail_kind = fail.kind;
    *detail = Some(fail.detail);
    Some(Outcome::Failed(if fail.reason.is_empty() {
        crate::t!("skills.sync.mkTargetFailedPlain")
    } else {
        crate::t!("skills.sync.mkTargetFailed", error = fail.reason)
    }))
}

/// 放副本（目标目录已在）
fn place_copy(
    action: &PlannedAction,
    store: &crate::store::Store,
    fail_kind: &mut Option<FailKind>,
    detail: &mut Option<String>,
) -> Outcome {
    match crate::copies::place(
        &action.source_path,
        &action.target_path,
        &action.target,
        store,
    ) {
        Ok(()) => Outcome::Created,
        Err(fail) => fail.into_outcome(fail_kind, detail),
    }
}

/// 副本动作没拿到记录所在的数据目录：调用方的错，不做，记一条 Sophia 自身的错误
fn no_copy_book(action: &PlannedAction) -> Outcome {
    crate::report::capture_internal(&format!("{:?} without copy records", action.kind));
    Outcome::Failed(crate::t!("skills.sync.copyNoBook"))
}

/// 执行一条动作。建链建不了（`FailKind::LinkUnsupported`）而给了副本记录处时，自动改放副本，
/// `action` 改成 PlaceCopy 进报告（撤销安装、自动同步的计数据此认出它是副本）
fn outcome_for(
    action: &mut PlannedAction,
    clean_broken: bool,
    style: LinkStyle,
    copies: Option<&crate::store::Store>,
    link: &dyn Fn(&Path, &Path, LinkStyle) -> io::Result<()>,
    fail_kind: &mut Option<FailKind>,
    detail: &mut Option<String>,
) -> Outcome {
    match action.kind {
        ActionKind::Create => {
            if let Some(failed) = ensure_target(&action.target, fail_kind, detail) {
                return failed;
            }
            let was_missing = entry_kind(&action.target_path) == EntryKind::Missing;
            let Err(e) = link(&action.source_path, &action.target_path, style) else {
                return Outcome::Created;
            };
            let kind = link_fail_kind_of(&e);
            match (kind, copies) {
                (Some(FailKind::LinkUnsupported), Some(store)) => {
                    log::info!(
                        "cannot create a link here ({}), placing a copy instead: {}",
                        crate::redact::redact(&e.to_string()),
                        crate::redact::redact(&action.target_path.display().to_string())
                    );
                    action.kind = ActionKind::PlaceCopy;
                    // Windows 建 junction 先建空目录再设重解析点，设不上时空目录留在原处
                    // （junction 2.0.0 不收拾）：原本没东西、现在是空的真实目录，就删掉它再放。
                    // `remove_dir` 不递归，期间有人放了东西就删不掉，`place` 照旧报已有同名
                    if was_missing && entry_kind(&action.target_path) == EntryKind::Dir {
                        let _ = std::fs::remove_dir(&action.target_path);
                    }
                    place_copy(action, store, fail_kind, detail)
                }
                _ => {
                    let fail = io_fail_as("create-link", &action.target_path, &e, kind);
                    *fail_kind = fail.kind;
                    *detail = Some(fail.detail);
                    Outcome::Failed(fail.reason)
                }
            }
        }
        ActionKind::PlaceCopy => {
            let Some(store) = copies else {
                return no_copy_book(action);
            };
            if let Some(failed) = ensure_target(&action.target, fail_kind, detail) {
                return failed;
            }
            place_copy(action, store, fail_kind, detail)
        }
        ActionKind::UpdateCopy => {
            let Some(store) = copies else {
                return no_copy_book(action);
            };
            match crate::copies::update(&action.target_path, store) {
                Ok(crate::copies::Updated::Replaced(_)) => Outcome::Created,
                Ok(_) => Outcome::Skipped,
                Err(fail) => fail.into_outcome(fail_kind, detail),
            }
        }
        ActionKind::Unlink => {
            // Sophia 放的副本：重校验后挪进暂存、删记录（被改过的不动，交还给 agent）
            if let Some(store) = copies {
                let copy = crate::copies::Copies::load(store)
                    .ok()
                    .is_some_and(|c| c.at(&action.target_path).is_some());
                if copy {
                    return match crate::copies::remove(
                        &action.target_path,
                        Some(&action.source_path),
                        store,
                    ) {
                        Ok(crate::copies::Removed::Held(_)) => Outcome::Removed,
                        // 被改过：交还给 agent 了，不是失败
                        Ok(crate::copies::Removed::Released) => Outcome::Skipped,
                        Err(fail) => fail.into_outcome(fail_kind, detail),
                    };
                }
            }
            // 预览到确认之间可能已被换掉：必须仍是软链，且仍指向该本体位置
            if !matches!(entry_kind(&action.target_path), EntryKind::Symlink(_))
                || !same_real(&action.target_path, &action.source_path)
            {
                return Outcome::Failed(crate::t!("skills.sync.notBodyLink"));
            }
            match remove_link(&action.target_path) {
                Ok(()) => Outcome::Removed,
                Err(e) => io_failed("remove-link", &action.target_path, &e, fail_kind, detail),
            }
        }
        ActionKind::BrokenLink if clean_broken => {
            // 预览到确认之间路径可能已被换成真实文件
            if !matches!(entry_kind(&action.target_path), EntryKind::Symlink(_)) {
                return Outcome::Failed(crate::t!("skills.sync.notLink"));
            }
            // 也可能又解析得到了（外接盘重新挂上）：不再是失效链接，不动
            if real_path(&action.target_path).is_some() {
                return Outcome::Skipped;
            }
            match remove_link(&action.target_path) {
                Ok(()) => Outcome::Removed,
                Err(e) => io_failed(
                    "remove-broken-link",
                    &action.target_path,
                    &e,
                    fail_kind,
                    detail,
                ),
            }
        }
        ActionKind::BrokenLink => Outcome::Skipped,
        // 删本体不走逐项执行，它有自己的前置检查，见 `delete_source`
        ActionKind::DeleteSource => Outcome::Skipped,
    }
}

/// 移入系统废纸篓（可从访达恢复），不是彻底删除。
/// 删前用 lstat 重校验仍是真实目录：软链要走 `remove_link`，绝不能顺着它删到本体里
pub fn trash(path: &Path) -> io::Result<()> {
    if entry_kind(path) != EntryKind::Dir {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            // 只进日志与内部错误上报的诊断原文，用英文，不随界面语言变；给人看的一句由调用处按错误类别取
            "refusing to trash: not a real directory",
        ));
    }
    trash_context().delete(path).map_err(io::Error::other)
}

/// 暂存处里的一件移进废纸篓：真实目录，或普通文件（#633：修改生效范围替换掉的同名文件也会暂存）；软链与不存在的仍拒绝。
/// 只给暂存处收尾用（`release_held` / `release_items`：东西是 Sophia 自己挪进暂存格的）；别处一律走 `trash`（AC14：只有真实目录）
pub(crate) fn trash_held(path: &Path) -> io::Result<()> {
    match entry_kind(path) {
        EntryKind::Dir => trash(path),
        EntryKind::File => trash_context().delete(path).map_err(io::Error::other),
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "refusing to trash: not a real directory or file",
        )),
    }
}

/// macOS 上不让访达代删：`trash` 库默认用 osascript 指挥访达，系统会弹「Sophia 想控制访达」的
/// 自动化授权框（2026-10-06 产品负责人：代价太大）。改用系统文件接口 `NSFileManager.trashItemAtURL`，
/// 同样进废纸篓、不要任何额外授权；代价是有的系统版本上废纸篓右键没有「放回原处」，拖出来即可恢复
fn trash_context() -> ::trash::TrashContext {
    #[allow(unused_mut)]
    let mut ctx = ::trash::TrashContext::default();
    #[cfg(target_os = "macos")]
    {
        use ::trash::macos::{DeleteMethod, TrashContextExtMacos};
        ctx.set_delete_method(DeleteMethod::NsFileManager);
    }
    ctx
}

/// 删本体：目录移进废纸篓，再把指向它的链接逐条改指到 `plan.relink_to`。
/// 本体在 git 仓库内时什么都不动，只回一条失败；
/// 没有 `relink_to` 时受影响的链接一起清掉（DESIGN「删除原件」：不留一排断链给用户收尾），
/// 删前逐条重校验仍是软链、仍指进被删的原件；每条结果逐条如实上报，不偷偷跳过
pub fn delete_source(plan: &DeleteSourcePlan) -> SyncReport {
    delete_source_holding(plan, None, None).0
}

/// 删原件的撤销记录（DESIGN「删除原件」撤销怎么做到）：原件暂存在哪、原处在哪、
/// 每条链接原来指向哪里、它的副本怎么处理的。只记真的动成了的。撤销机会过去后由调用方 `release_held` 收尾
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeleteUndo {
    /// 撤销时从这里放回原处：暂存处；挪进通用仓库（`moved`，同一个卷上的改名）时就是挪去的地方
    held: PathBuf,
    body: PathBuf,
    links: Vec<LinkUndo>,
    copies: Vec<CopyStep>,
    adopted: Option<Adopted>,
    /// 「只从某个 agent 删除」把原件挪了地方（`DeleteSourcePlan.move_to`，ADR 0005）
    moved: Option<Moved>,
}

/// 「只从某个 agent 删除」时原件挪去了哪（ADR 0005）。那里原来那条指向原件的链接记在 `DeleteUndo.links` 里（清掉的那种），
/// 撤销时原件放回原处之后重建
#[derive(Debug, Clone, PartialEq, Eq)]
struct Moved {
    to: PathBuf,
    /// 跨卷：是复制过去的，原件暂存在 `held`。撤销时原件放回原处，复制过去的那一份移进废纸篓
    copied: bool,
    /// 各 agent 的 skill 目录：撤销前在这里找挪动之后新指向 `to` 的链接（`DeleteSourcePlan.scan_dirs`）
    scan_dirs: Vec<PathBuf>,
    /// 挪进的存放位置开着「以后新出现的自动添加」时，这一次记进规则 baseline 的几处（撤销时拿掉）
    baselined: Vec<Baselined>,
}

/// 记进一条自动添加规则 baseline 的一处：规则的存放位置、整条的 baseline（None）或某个目标的（Some(id)）、名字
#[derive(Debug, Clone, PartialEq, Eq)]
struct Baselined {
    source: PathBuf,
    target: Option<String>,
    name: String,
}

/// 删完在原处补上的那一条（`DeleteSourcePlan.adopt`，issue #422）：撤销时先拿掉它，原件才放得回去
#[derive(Debug, Clone, PartialEq, Eq)]
struct Adopted {
    path: PathBuf,
    /// 指向（或副本取自）留下的那一份
    to: PathBuf,
    /// 建不了链接，改放了副本
    copy: bool,
}

impl DeleteUndo {
    /// 这次暂存的全部（撤销作废时 `release_items` 收）：暂存处里的原件（挪进通用仓库、没复制的那种不算，原件就在那里）
    /// 与副本旁边暂存的那几份
    pub fn held_items(&self) -> Vec<PathBuf> {
        let mut items = self.held_copies();
        if self.moved.as_ref().is_none_or(|m| m.copied) {
            items.push(self.held.clone());
        }
        items
    }

    /// 撤销要用的、暂存在各副本旁边的那几份（`copies::sweep_held` 的 `keep`：撤销机会没过去之前不收）
    pub fn held_copies(&self) -> Vec<PathBuf> {
        self.copies
            .iter()
            .filter_map(|step| match step {
                CopyStep::Removed(u) | CopyStep::Repointed(u) => Some(u.held.clone()),
                CopyStep::Released(_) | CopyStep::Moved(_) => None,
            })
            .collect()
    }

    /// 原件的原处（撤销放回到这里）
    pub(crate) fn body(&self) -> &Path {
        &self.body
    }

    /// 撤销它时会拿掉或指回的几处（删完在原处补上的那一条、改指过 / 清掉的链接）。
    /// 在它之后撤销的删原件预检时，这几处不算占着原处、不算新用上挪去的那份（#553）
    /// 「只从某个 agent 删除」/ 修改生效范围把原件挪去的地方：撤销时原件从这里挪走，这一处随之空出（#633 的预检用）
    pub(crate) fn moved_to(&self) -> Option<&Path> {
        self.moved.as_ref().map(|m| m.to.as_path())
    }

    pub(crate) fn freed(&self) -> Vec<PathBuf> {
        self.adopted
            .iter()
            .map(|a| a.path.clone())
            .chain(self.links.iter().map(|l| l.path.clone()))
            .collect()
    }
}

/// 撤销删原件放不回原件的原因（`undo_delete_blocker`）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UndoBlock {
    /// 挪去的那份又被 agent 用上了
    InUse,
    /// 原处已有别的
    Occupied,
    /// 要放回的那份不在了
    Gone,
}

/// 撤销删原件之前的预检（#553）：按 `undo_delete_with` 的顺序看原件放不放得回原处，不动任何东西。
/// `freed` 是在它之前撤销会拿掉或指回的几处（不算占着原处、不算新用上挪去的那份）；自己补在原处的那一条同样不算
pub(crate) fn undo_delete_blocker(
    undo: &DeleteUndo,
    copies: Option<&crate::store::Store>,
    freed: &[PathBuf],
) -> Option<UndoBlock> {
    if let Some(moved) = &undo.moved {
        if moved_in_use(undo, moved, copies, freed) {
            return Some(UndoBlock::InUse);
        }
    }
    let body = spot(&undo.body);
    let frees = body.is_some()
        && freed
            .iter()
            .chain(undo.adopted.as_ref().map(|a| &a.path))
            .any(|f| spot(f) == body);
    if entry_kind(&undo.body) != EntryKind::Missing && !frees {
        return Some(UndoBlock::Occupied);
    }
    if entry_kind(&undo.held) != EntryKind::Dir {
        return Some(UndoBlock::Gone);
    }
    None
}

/// 删原件时对它的一份副本做了什么（`copies`）
#[derive(Debug, Clone, PartialEq, Eq)]
enum CopyStep {
    /// 随原件一起挪进了暂存（`copies::restore` 放回）
    Removed(crate::copies::CopyUndo),
    /// 换成了别处同名那一份（`copies::undo_update` 换回）
    Repointed(crate::copies::CopyUndo),
    /// 不在计划的清单里：记录删了，副本留给 agent。撤销时副本没动过就把记录放回
    Released(crate::copies::CopyRecord),
    /// 原件挪进了通用仓库（ADR 0005）：这份副本的记录改为对应挪去的那一份，内容没动。撤销时改回原件的原处
    Moved(PathBuf),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct LinkUndo {
    path: PathBuf,
    /// 删之前它原样写着什么（`readlink` 的原文）：撤销 / 回滚照它建回。按 `dest` 重算相对路径不行——
    /// 链接所在目录的上层是软链接时，字面位置与真实位置深浅不同，算出来多 / 少一级（#550）
    raw: PathBuf,
    /// 删之前它指向的地方（绝对路径，可能在原件内部）
    dest: PathBuf,
    style: LinkStyle,
    /// 改指到了哪里；None 表示是清掉的
    relinked_to: Option<PathBuf>,
    /// 改指后它写着的目标（`entry_kind` 读出的绝对路径）。撤销时原件已挪回原处、改指的那一份不在了
    /// （ADR 0005 挪进通用仓库），解析不到也认得出它没被动过
    wrote: Option<PathBuf>,
}

/// 同 `delete_source`，但给了 `hold_root` 时原件不直接进废纸篓，先挪进 `hold_root` 下
/// （同一磁盘上是一次改名），返回撤销记录。挪不过去（跨磁盘等）就退回直接进废纸篓、不给撤销。
///
/// `copies` 是副本记录所在的数据目录：给了时这份原件记录在案的副本一并处理——在 `plan.copies` 里的
/// 挪到各自旁边暂存（`copies::remove`：同一个卷上一次改名，不跟原件进 `hold_root`），
/// 有 `relink_to` 时改成那一份的副本；不在清单里的删记录、留给 agent。不给时副本一概不动
pub fn delete_source_holding(
    plan: &DeleteSourcePlan,
    hold_root: Option<&Path>,
    copies: Option<&crate::store::Store>,
) -> (SyncReport, Option<DeleteUndo>) {
    delete_source_as(plan, hold_root, copies, false)
}

/// 同 `delete_source_holding`；`confirmed` 是用户已在确认框里看过这份计划要问的事（`needs_confirm`：
/// 点原件格时别的 agent 会失去它、或是「只从某个 agent 删除」；只留这份时原件在 git 仓库里）并确认了。要问而没确认时什么都不动，
/// 只回一条失败——这道闸在这里，不靠调用方改计划（ADR 0005）
pub fn delete_source_as(
    plan: &DeleteSourcePlan,
    hold_root: Option<&Path>,
    copies: Option<&crate::store::Store>,
    confirmed: bool,
) -> (SyncReport, Option<DeleteUndo>) {
    delete_source_holding_by(
        plan,
        hold_root,
        copies,
        confirmed,
        &trash,
        &create_link,
        &rename,
    )
}

/// 同 `delete_source_holding`，移进废纸篓这一步可替换（测试不碰系统废纸篓）
#[cfg(test)]
pub(crate) fn delete_source_holding_with(
    plan: &DeleteSourcePlan,
    hold_root: Option<&Path>,
    copies: Option<&crate::store::Store>,
    trash: &dyn Fn(&Path) -> io::Result<()>,
) -> (SyncReport, Option<DeleteUndo>) {
    delete_source_holding_by(plan, hold_root, copies, false, trash, &create_link, &rename)
}

fn rename(from: &Path, to: &Path) -> io::Result<()> {
    std::fs::rename(from, to)
}

/// 同 `delete_source_as`，在原处补链接（`plan.adopt`）这一步的建链、挪原件（`plan.move_to`）这一步的改名
/// 也可替换（测试模拟文件系统回「不支持」看它改放副本，回「跨卷」看它退回复制）
pub(crate) fn delete_source_holding_by(
    plan: &DeleteSourcePlan,
    hold_root: Option<&Path>,
    copies: Option<&crate::store::Store>,
    confirmed: bool,
    trash: &dyn Fn(&Path) -> io::Result<()>,
    link: &dyn Fn(&Path, &Path, LinkStyle) -> io::Result<()>,
    rename: &dyn Fn(&Path, &Path) -> io::Result<()>,
) -> (SyncReport, Option<DeleteUndo>) {
    let delete = PlannedAction {
        kind: ActionKind::DeleteSource,
        item_name: file_name(&plan.path),
        source_path: plan.path.clone(),
        target_path: plan.path.clone(),
        target: parent_of(&plan.path),
    };
    let one = |outcome: Outcome| {
        let report = SyncReport {
            entries: vec![ReportEntry {
                action: delete.clone(),
                outcome,
                fail_kind: None,
                detail: None,
            }],
        };
        (report, None)
    };
    if plan.needs_confirm() && !confirmed {
        return one(Outcome::Failed(match (plan.ask, &plan.in_git) {
            (None, Some(repo)) => crate::t!("skills.sync.inGit", path = repo.display()),
            _ => crate::t!("skills.sync.notConfirmed"),
        }));
    }
    // 原件在某个应用包（`xxx.app`）里：那是应用自己带的文件，删了会破坏它的签名，放回去 macOS 也不让
    // （2026-09-30 真机：删掉了 ego lite.app 里旧版本的 ego-browser，撤销 Operation not permitted）
    if let Some(app) = app_bundle(&plan.path) {
        return one(Outcome::Failed(crate::t!(
            "skills.sync.inApp",
            app = app
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        )));
    }
    // 撤销要把链接指回原处：删之前记下每条链接此刻指向哪里（绝对路径）
    let dests: Vec<Option<PathBuf>> = plan
        .affected
        .iter()
        .map(|link| match entry_kind(&link.path) {
            EntryKind::Symlink(dest) => Some(dest),
            _ => None,
        })
        .collect();
    // 每条链接原样写着什么（`readlink` 的原文）：撤销时照原文建回，不按改指时的写法（项目里相对的那条改指到用户级时写成绝对，
    // 撤销后应回到相对），也不按 `dests` 重算（上层是软链接时会多 / 少一级，#550）
    let raws: Vec<Option<PathBuf>> = plan
        .affected
        .iter()
        .map(|link| std::fs::read_link(&link.path).ok())
        .collect();
    // 原件进了废纸篓之后就无从判断链接指不指进它：删之前先记下每条链接此刻指向哪里、是否指进原件
    let before: Vec<Option<PathBuf>> = match (&plan.relink_to, real_path(&plan.path)) {
        (None, Some(body)) => plan
            .affected
            .iter()
            .map(|link| pointing_into(&link.path, &body))
            .collect(),
        _ => Vec::new(),
    };
    // 指进原件内部的链接（指着它的某个子目录、某个文件）改指时要指向挪去那一份里的同一处：挪之前记下相对路径
    let subs: Vec<Option<PathBuf>> = match real_path(&plan.path) {
        Some(body) => plan
            .affected
            .iter()
            .map(|link| {
                real_path(&link.path)
                    .and_then(|d| d.strip_prefix(&body).ok().map(Path::to_path_buf))
            })
            .collect(),
        None => vec![None; plan.affected.len()],
    };
    // 原件挪走后就认不出哪些副本是它的：删之前先从记录里挑出来
    let book: Vec<crate::copies::CopyRecord> = match copies {
        Some(store) => store
            .load_copies()
            .unwrap_or_else(|e| {
                log::warn!("copy records unreadable: {e}");
                Vec::new()
            })
            .into_iter()
            .filter(|r| same_real(&r.source, &plan.path))
            .collect(),
        None => Vec::new(),
    };
    let mut links = Vec::new();
    let mut moved = None;
    let held = if let Some(to) = &plan.move_to {
        // 只从被点的 agent 删除、别的 agent 照旧用：原件挪进通用仓库（ADR 0005）。
        // 挪进的存放位置开着「以后新出现的自动添加」：对那条规则它不是新出现的，**挪之前**记进 baseline——
        // 挪动（跨卷时整份复制、进废纸篓）期间文件监视触发的扫描与自动添加不会把它补回被点的这一格、给别的 agent 多加；
        // 挪动没成就拿掉（撤销时也拿掉）
        let baselined = copies.map_or_else(Vec::new, |store| mark_baseline(store, to));
        match move_body(plan, to, hold_root, trash, rename) {
            Ok((held, copied, replaced)) => {
                links.extend(replaced);
                moved = Some(Moved {
                    to: to.clone(),
                    copied,
                    scan_dirs: plan.scan_dirs.clone(),
                    baselined,
                });
                held
            }
            Err(fail) => {
                let (outcome, lost) = *fail;
                if let Some(store) = copies {
                    unmark_baseline(store, &baselined);
                }
                let (mut report, undo) = one(outcome);
                report.entries.extend(lost);
                return (report, undo);
            }
        }
    } else {
        match hold_root.map(|root| hold(&plan.path, root)) {
            Some(Ok(held)) => Some(held),
            // 挪不进暂存处（跨磁盘等）或没给暂存处：直接进废纸篓，不给撤销
            _ => {
                if let Err(e) = trash(&plan.path) {
                    return one(Outcome::Failed(
                        io_fail("trash", &plan.path, &e)
                            .reason_or(|| crate::t!("skills.sync.trashFailed")),
                    ));
                }
                None
            }
        }
    };
    let mut entries = vec![ReportEntry {
        action: delete,
        outcome: Outcome::Removed,
        fail_kind: None,
        detail: None,
    }];
    let link_with = link;
    for (i, link) in plan.affected.iter().enumerate() {
        // 原件挪去的地方原来就是一条指向它的链接：已由原件本身顶替（撤销记录在 `move_body` 里记了）
        if plan.move_to.as_ref() == Some(&link.path) {
            continue;
        }
        let entry = match plan.relink_to.as_deref() {
            Some(to) => {
                let at = match subs.get(i).cloned().flatten() {
                    Some(sub) if !sub.as_os_str().is_empty() => to.join(sub),
                    _ => to.to_path_buf(),
                };
                relink(link, &at, plan.link_dests.get(&link.path), link_with)
            }
            None => clear(&link.path, before.get(i).cloned().flatten()),
        };
        let done = matches!(entry.outcome, Outcome::Created | Outcome::Removed);
        // 改指时旧链接删了、新的没建成、旧的也没放回（报告里已写）：这一处空了，按清掉的记下，撤销照原文建回
        let lost = !done
            && plan.relink_to.is_some()
            && dests[i].is_some()
            && entry_kind(&link.path) == EntryKind::Missing;
        if let (true, Some(dest), Some(raw)) = (done || lost, dests[i].clone(), raws[i].clone()) {
            let wrote = match (&plan.relink_to, entry_kind(&link.path)) {
                (Some(_), EntryKind::Symlink(now)) => Some(now),
                _ => None,
            };
            links.push(LinkUndo {
                path: link.path.clone(),
                style: style_of(&raw),
                raw,
                dest,
                relinked_to: if lost { None } else { plan.relink_to.clone() },
                wrote,
            });
        }
        entries.push(entry);
    }
    // 原件所在目录是某个 agent 自己的目录：原处补一条指向留下那份的链接，走点格子的同一条通道
    // （建不了链接时改放副本），这个 agent 接着能用（issue #422）
    let mut adopted = None;
    if let (Some(adopt), Some(to)) = (&plan.adopt, plan.relink_to.as_deref()) {
        let create = PlannedAction {
            kind: ActionKind::Create,
            item_name: file_name(&adopt.path),
            source_path: to.to_path_buf(),
            target_path: adopt.path.clone(),
            target: parent_of(&adopt.path),
        };
        let mut done = execute_with(&[create], false, adopt.style, copies, link).entries;
        if let Some(entry) = done.pop() {
            if entry.outcome == Outcome::Created {
                adopted = Some(Adopted {
                    path: adopt.path.clone(),
                    to: to.to_path_buf(),
                    copy: entry.action.kind == ActionKind::PlaceCopy,
                });
            }
            entries.push(entry);
        }
    }
    let mut copy_steps = Vec::new();
    if let Some(store) = copies {
        for record in book {
            // 原件挪了地方：副本内容一样，只把记录改为对应挪去的那一份
            if let Some(to) = &plan.move_to {
                match crate::copies::move_source(store, &record.path, to) {
                    Ok(true) => copy_steps.push(CopyStep::Moved(record.path)),
                    Ok(false) => {}
                    Err(e) => log::warn!("copy record not moved: {e}"),
                }
                continue;
            }
            let (entry, step) = settle_copy(plan, record, store);
            entries.extend(entry);
            copy_steps.extend(step);
        }
    }
    let undo = held.map(|held| DeleteUndo {
        held,
        body: plan.path.clone(),
        links,
        copies: copy_steps,
        adopted,
        moved,
    });
    (SyncReport { entries }, undo)
}

/// `move_body` 没成：那一步的失败，与拿掉的链接没能放回时报告里的那一条
type MoveFailed = Box<(Outcome, Option<ReportEntry>)>;

/// 「只从某个 agent 删除」时把原件挪到 `to`（ADR 0005）。`to` 须空着，或是一条指向原件的链接（先拿掉，由原件顶替；
/// 它的撤销记录随结果返回）；上一级目录不在就建出来（通用仓库可能还没有）。同一个卷上一次改名；
/// 改名报跨卷时整份复制过去、核对一样（`copies::copy_whole`），原件再挪进暂存（给撤销）、挪不进就进废纸篓。
/// 任一步没成都把拿掉的链接放回、复制了一半的删掉，原件不动，返回那一步的失败。
/// 成了返回：撤销时从哪放回原处（暂存处或 `to`；跨卷又进了废纸篓时为 None，不给撤销）、是不是复制的、
/// 顶替掉的那条链接。没成时另带一条：拿掉的链接没能放回（原因写在里面，不吞）
fn move_body(
    plan: &DeleteSourcePlan,
    to: &Path,
    hold_root: Option<&Path>,
    trash: &dyn Fn(&Path) -> io::Result<()>,
    rename: &dyn Fn(&Path, &Path) -> io::Result<()>,
) -> Result<(Option<PathBuf>, bool, Option<LinkUndo>), MoveFailed> {
    let failed = |what: &str, path: &Path, e: &io::Error| {
        Outcome::Failed(io_fail(what, path, e).reason_or(|| crate::t!("skills.sync.moveFailed")))
    };
    if entry_kind(&plan.path) != EntryKind::Dir {
        return Err(Box::new((
            Outcome::Failed(crate::t!("skills.sync.gone")),
            None,
        )));
    }
    let replaced = match entry_kind(to) {
        EntryKind::Missing => None,
        // 一条指向原件的链接：删前重校验仍是软链、仍指着原件；删前记下原文（撤销 / 放回照它建）
        EntryKind::Symlink(dest) if same_real(to, &plan.path) => {
            let raw = match std::fs::read_link(to) {
                Ok(raw) => raw,
                Err(e) => return Err(Box::new((failed("read-link", to, &e), None))),
            };
            if let Err(e) = remove_link(to) {
                return Err(Box::new((failed("remove-link", to, &e), None)));
            }
            Some(LinkUndo {
                path: to.to_path_buf(),
                style: style_of(&raw),
                raw,
                dest,
                relinked_to: None,
                wrote: None,
            })
        }
        _ => {
            return Err(Box::new((
                Outcome::Failed(taken_reason(to, TakenWhere::Store)),
                None,
            )))
        }
    };
    let put_back = |why: Outcome| {
        let lost = replaced.as_ref().and_then(|link| {
            if entry_kind(&link.path) != EntryKind::Missing {
                return None;
            }
            let e = restore_raw(&link.raw, &link.dest, &link.path, link.style).err()?;
            Some(restore_failed(&link.path, &link.dest, &e))
        });
        Box::new((why, lost))
    };
    if let Some(parent) = to.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return Err(put_back(failed("create-dir", parent, &e)));
        }
    }
    match rename(&plan.path, to) {
        Ok(()) => Ok((Some(to.to_path_buf()), false, replaced)),
        Err(e) if crate::fs::crosses_volume(&e) => {
            if let Err(e) = crate::copies::copy_whole(&plan.path, to) {
                return Err(put_back(failed("copy-across", to, &e)));
            }
            let held = match hold_root.map(|root| hold(&plan.path, root)) {
                Some(Ok(held)) => Some(held),
                _ => match trash(&plan.path) {
                    Ok(()) => None,
                    Err(e) => {
                        // 原件挪不走：复制过去的那一份不留（刚建的），原样回到挪之前
                        if entry_kind(to) == EntryKind::Dir {
                            let _ = std::fs::remove_dir_all(to);
                        }
                        return Err(put_back(failed("trash", &plan.path, &e)));
                    }
                },
            };
            Ok((held, true, replaced))
        }
        Err(e) => Err(put_back(failed("move", to, &e))),
    }
}

/// 原件已经挪走之后处理它的一份副本：在清单里的移除或改成别处同名那一份的副本，不在的删记录。
/// 返回报告里的一条（删记录不出）与撤销要做的一步（没做成不出）
fn settle_copy(
    plan: &DeleteSourcePlan,
    record: crate::copies::CopyRecord,
    store: &crate::store::Store,
) -> (Option<ReportEntry>, Option<CopyStep>) {
    let path = record.path.clone();
    if !plan.copies.iter().any(|c| same_place(c, &path)) {
        return match crate::copies::forget(store, &path) {
            Ok(()) => (None, Some(CopyStep::Released(record))),
            Err(e) => {
                log::warn!("copy record not removed: {e}");
                (None, None)
            }
        };
    }
    let (kind, source_path) = match &plan.relink_to {
        Some(to) => (ActionKind::Create, to.clone()),
        None => (ActionKind::Unlink, plan.path.clone()),
    };
    let action = PlannedAction {
        kind,
        item_name: file_name(&path),
        source_path,
        target_path: path.clone(),
        target: parent_of(&path),
    };
    let mut fail_kind = None;
    let mut detail = None;
    let (outcome, step) = match &plan.relink_to {
        Some(to) => match crate::copies::repoint(&path, to, store) {
            Ok(crate::copies::Updated::Replaced(undo)) => {
                (Outcome::Created, Some(CopyStep::Repointed(undo)))
            }
            // 被改过：删了记录，留给 agent（同「只删原件」）
            Ok(_) => (Outcome::Skipped, Some(CopyStep::Released(record))),
            Err(fail) => (fail.into_outcome(&mut fail_kind, &mut detail), None),
        },
        None => match crate::copies::remove(&path, None, store) {
            Ok(crate::copies::Removed::Held(undo)) => {
                (Outcome::Removed, Some(CopyStep::Removed(undo)))
            }
            // 被改过：删了记录，留给 agent（同「只删原件」）
            Ok(crate::copies::Removed::Released) => {
                (Outcome::Skipped, Some(CopyStep::Released(record)))
            }
            Err(fail) => (fail.into_outcome(&mut fail_kind, &mut detail), None),
        },
    };
    let entry = ReportEntry {
        action,
        outcome,
        fail_kind,
        detail,
    };
    (Some(entry), step)
}

/// 两个路径是否同一处：写法相同，或解析后相同
fn same_place(a: &Path, b: &Path) -> bool {
    crate::fs::normalize(a) == crate::fs::normalize(b) || same_real(a, b)
}

/// 路径所在的应用包（名字以 `.app` 结尾的那一级目录）；不在应用包里为 None
pub fn app_bundle(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|dir| {
            dir.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
        })
        .map(Path::to_path_buf)
}

/// 暂存格里记原处的文件：`release_held` 要先把原件放回原处再移进废纸篓，访达的「放回原处」才找得到家。
/// 普通文件，与暂存的原件（真实目录）分得开；以点开头
const HOLD_ORIGIN: &str = ".sophia-origin";

/// 访达往目录里写的显示设置文件。从暂存格把原件移进废纸篓时，访达偶尔在暂存格里留下一个
/// （2026-10-05 实测：6 路并行 18 次里 2 次），它不是暂存的原件
const FINDER_METADATA: &str = ".DS_Store";

/// 把原件挪进 `root/<时间戳>/<名字>`，同一格里记下原处（`HOLD_ORIGIN`）。
/// 先重校验仍是真实目录或普通文件（软链不能顺着挪到本体里；文件是修改生效范围替换掉的同名文件，#633）。
/// 装 skill 的撤销与更新（`market::install`）也用它，`release_held` 一并收尾
pub(crate) fn hold(body: &Path, root: &Path) -> io::Result<PathBuf> {
    if !matches!(entry_kind(body), EntryKind::Dir | EntryKind::File) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "refusing to hold: not a real directory or file",
        ));
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let slot = root.join(stamp.to_string());
    std::fs::create_dir_all(&slot)?;
    // 记不下原处（非 UTF-8 路径、写失败）不拦删除：收尾时退回从暂存格直接移进废纸篓
    if let Some(origin) = body.to_str() {
        let _ = std::fs::write(slot.join(HOLD_ORIGIN), origin);
    }
    let held = slot.join(file_name(body));
    if let Err(e) = std::fs::rename(body, &held) {
        drop_slot(&slot);
        return Err(e);
    }
    Ok(held)
}

/// 暂存格里只剩杂物（原处记录、访达留下的 `.DS_Store`）或已空时删掉这一格；
/// 还有东西（没收成的原件）就留着，杂物也留着
pub(crate) fn drop_slot(slot: &Path) {
    let Ok(entries) = std::fs::read_dir(slot) else {
        return;
    };
    let entries: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    if entries.iter().all(|p| is_slot_litter(p)) {
        for litter in &entries {
            let _ = std::fs::remove_file(litter);
        }
        let _ = std::fs::remove_dir(slot);
    }
}

/// 点 ● 移除（#487 拍板 B）删掉的一条链接：删之前它原样写着什么（`readlink` 的原文，相对的就是相对的）、
/// 解析后指向哪、什么写法。撤销按原样建回，不重算写法（项目里的相对链接不会被改成绝对、弄脏 git）
#[derive(Debug, Clone, PartialEq, Eq)]
struct RemovedLink {
    path: PathBuf,
    raw: PathBuf,
    dest: PathBuf,
    style: LinkStyle,
}

/// 点 ● 移除的撤销记录：删掉的链接原样、挪进暂存的副本。用过一次即弃
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct UnlinkUndo {
    links: Vec<RemovedLink>,
    copies: Vec<crate::copies::CopyUndo>,
}

impl UnlinkUndo {
    /// 撤销能建回几条（删掉的链接与副本）
    pub fn len(&self) -> usize {
        self.links.len() + self.copies.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// 撤销要用的、暂存在各副本旁边的那几份（`copies::sweep_held` 的 `keep`：撤销机会没过去之前不收）
    pub fn held_copies(&self) -> Vec<PathBuf> {
        self.copies.iter().map(|u| u.held.clone()).collect()
    }
}

/// 点 ● 移除：逐条删前重校验（仍是指向这份原件的软链、仍是记录在案没改过的副本），删之前记下原样。
/// 任一条没删成就把这次已删的按原样建回去（不留半完成的状态），报告里没删成的那条写原因、其余记为没动，
/// 不给撤销。全删成了给撤销记录（`undo_unlinks` 按原样建回）
pub fn unlink_holding(
    actions: &[PlannedAction],
    copies: Option<&crate::store::Store>,
) -> (SyncReport, Option<UnlinkUndo>) {
    let mut undo = UnlinkUndo::default();
    let mut entries: Vec<ReportEntry> = Vec::new();
    for action in actions {
        let mut fail_kind = None;
        let mut detail = None;
        let outcome = unlink_one(action, copies, &mut undo, &mut fail_kind, &mut detail);
        let failed = matches!(outcome, Outcome::Failed(_));
        entries.push(ReportEntry {
            action: action.clone(),
            outcome,
            fail_kind,
            detail,
        });
        if failed {
            // 回滚：已删的按原样建回，记为没动
            let back = undo_unlinks(&undo, copies);
            for e in entries.iter_mut() {
                if e.outcome == Outcome::Removed {
                    e.outcome = Outcome::Skipped;
                }
            }
            entries.extend(
                back.entries
                    .into_iter()
                    .filter(|e| matches!(e.outcome, Outcome::Failed(_))),
            );
            return (SyncReport { entries }, None);
        }
    }
    (SyncReport { entries }, Some(undo))
}

/// 照计划时的样子拿掉一条软链接（#633 修改生效范围替换掉的占用者：指向别处的、已失效的都算）：
/// 仍是写着同一个目标（`dest`，`EntryKind::Symlink` 里那个，不解析）的软链接才删，记下原文给撤销按原样建回。
/// 不认它指向哪份原件（`unlink_holding` 要它指向原件；被替换的那条可能已经指向刚挪进暂存的文件夹、断了）
pub(crate) fn unlink_as_is(path: &Path, dest: &Path) -> (Outcome, Option<UnlinkUndo>) {
    if entry_kind(path) != EntryKind::Symlink(dest.to_path_buf()) {
        return (Outcome::Failed(crate::t!("skills.scope.stale")), None);
    }
    let raw = match std::fs::read_link(path) {
        Ok(raw) => raw,
        Err(e) => {
            let why = io_fail("read-link", path, &e)
                .reason_or(|| crate::t!("skills.sync.removeLinkFailed"));
            return (Outcome::Failed(why), None);
        }
    };
    let style = if raw.is_absolute() {
        LinkStyle::Absolute
    } else {
        LinkStyle::Relative
    };
    match remove_link(path) {
        Ok(()) => (
            Outcome::Removed,
            Some(UnlinkUndo {
                links: vec![RemovedLink {
                    path: path.to_path_buf(),
                    raw,
                    dest: dest.to_path_buf(),
                    style,
                }],
                copies: Vec::new(),
            }),
        ),
        Err(e) => {
            let why = io_fail("remove-link", path, &e)
                .reason_or(|| crate::t!("skills.sync.removeLinkFailed"));
            (Outcome::Failed(why), None)
        }
    }
}

/// 写不进去时那里是什么（#633：原因句说出占着的是什么，不再泛说「这里已经有同名的文件或文件夹」）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Taken {
    /// 别的 skill（里面有 `SKILL.md`，或指向这样的文件夹的软链接）
    Skill,
    /// 不是 skill 的文件夹
    Folder,
    File,
    /// 指向别处的软链接
    Link,
    /// 失效的软链接
    Broken,
}

pub(crate) fn taken_at(path: &Path) -> Taken {
    match entry_kind(path) {
        EntryKind::Symlink(_) => match real_path(path) {
            None => Taken::Broken,
            Some(r) if r.join("SKILL.md").is_file() => Taken::Skill,
            Some(_) => Taken::Link,
        },
        EntryKind::File => Taken::File,
        EntryKind::Dir if path.join("SKILL.md").is_file() => Taken::Skill,
        EntryKind::Dir | EntryKind::Missing => Taken::Folder,
    }
}

/// 原因句在哪种情形下说
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TakenWhere {
    /// 要放进去的地方（建链、放副本）：在谁那里由提示条主句说
    Here,
    /// 「只从这个 agent 删除」把原件挪进通用仓库时
    Store,
    /// 撤销时把软链接建回原处
    Restore,
}

/// 那里被占着、没动的原因句（#633）
pub(crate) fn taken_reason(path: &Path, at: TakenWhere) -> String {
    use Taken::*;
    use TakenWhere::*;
    match (at, taken_at(path)) {
        (Here, Skill) => crate::t!("skills.sync.taken.skill"),
        (Here, Folder) => crate::t!("skills.sync.taken.folder"),
        (Here, File) => crate::t!("skills.sync.taken.file"),
        (Here, Link) => crate::t!("skills.sync.taken.link"),
        (Here, Broken) => crate::t!("skills.sync.taken.broken"),
        (Store, Skill) => crate::t!("skills.sync.takenStore.skill"),
        (Store, Folder) => crate::t!("skills.sync.takenStore.folder"),
        (Store, File) => crate::t!("skills.sync.takenStore.file"),
        (Store, Link) => crate::t!("skills.sync.takenStore.link"),
        (Store, Broken) => crate::t!("skills.sync.takenStore.broken"),
        (Restore, Skill) => crate::t!("skills.sync.takenRestore.skill"),
        (Restore, Folder) => crate::t!("skills.sync.takenRestore.folder"),
        (Restore, File) => crate::t!("skills.sync.takenRestore.file"),
        (Restore, Link) => crate::t!("skills.sync.takenRestore.link"),
        (Restore, Broken) => crate::t!("skills.sync.takenRestore.broken"),
    }
}

fn unlink_one(
    action: &PlannedAction,
    copies: Option<&crate::store::Store>,
    undo: &mut UnlinkUndo,
    fail_kind: &mut Option<FailKind>,
    detail: &mut Option<String>,
) -> Outcome {
    let path = &action.target_path;
    if let Some(store) = copies {
        let copy = crate::copies::Copies::load(store)
            .ok()
            .is_some_and(|c| c.at(path).is_some());
        if copy {
            return match crate::copies::remove(path, Some(&action.source_path), store) {
                Ok(crate::copies::Removed::Held(u)) => {
                    undo.copies.push(u);
                    Outcome::Removed
                }
                // 被改过：交还给 agent 了，不是失败
                Ok(crate::copies::Removed::Released) => Outcome::Skipped,
                Err(fail) => fail.into_outcome(fail_kind, detail),
            };
        }
    }
    if !matches!(entry_kind(path), EntryKind::Symlink(_)) || !same_real(path, &action.source_path) {
        return Outcome::Failed(crate::t!("skills.sync.notBodyLink"));
    }
    // 链接里原样写着的（相对的就是相对的）
    let raw = match std::fs::read_link(path) {
        Ok(raw) => raw,
        Err(e) => return io_failed("read-link", path, &e, fail_kind, detail),
    };
    let parent = parent_of(path);
    let style = if raw.is_absolute() {
        LinkStyle::Absolute
    } else {
        LinkStyle::Relative
    };
    let dest = if raw.is_absolute() {
        raw.clone()
    } else {
        crate::fs::normalize(&parent.join(&raw))
    };
    match remove_link(path) {
        Ok(()) => {
            undo.links.push(RemovedLink {
                path: path.clone(),
                raw,
                dest,
                style,
            });
            Outcome::Removed
        }
        Err(e) => io_failed("remove-link", path, &e, fail_kind, detail),
    }
}

/// 撤销点 ● 移除：删掉的链接按原样建回（那里仍空着才建）、副本放回。每一条如实上报
pub fn undo_unlinks(undo: &UnlinkUndo, copies: Option<&crate::store::Store>) -> SyncReport {
    let mut entries = Vec::new();
    for link in &undo.links {
        let action = PlannedAction {
            kind: ActionKind::Create,
            item_name: file_name(&link.path),
            source_path: link.dest.clone(),
            target_path: link.path.clone(),
            target: parent_of(&link.path),
        };
        let outcome = if entry_kind(&link.path) != EntryKind::Missing {
            Outcome::Failed(taken_reason(&link.path, TakenWhere::Restore))
        } else {
            match restore_raw(&link.raw, &link.dest, &link.path, link.style) {
                Ok(()) => Outcome::Created,
                Err(e) => Outcome::Failed(
                    io_fail("create-link", &link.path, &e)
                        .reason_or(|| crate::t!("skills.sync.linkRestoreFailed")),
                ),
            }
        };
        entries.push(ReportEntry {
            action,
            outcome,
            fail_kind: None,
            detail: None,
        });
    }
    for u in &undo.copies {
        let action = PlannedAction {
            kind: ActionKind::PlaceCopy,
            item_name: file_name(u.path()),
            source_path: u.before.source.clone(),
            target_path: u.path().to_path_buf(),
            target: parent_of(u.path()),
        };
        let mut fail_kind = None;
        let mut detail = None;
        let outcome = match copies {
            Some(store) => match crate::copies::restore(u, store) {
                Ok(()) => Outcome::Created,
                Err(fail) => fail.into_outcome(&mut fail_kind, &mut detail),
            },
            None => Outcome::Skipped,
        };
        entries.push(ReportEntry {
            action,
            outcome,
            fail_kind,
            detail,
        });
    }
    SyncReport { entries }
}

/// 按删之前的原文建回：Unix 原样写 `readlink` 的内容（`raw`）；Windows 的 junction 只认绝对路径
fn restore_raw(raw: &Path, dest: &Path, path: &Path, style: LinkStyle) -> io::Result<()> {
    #[cfg(unix)]
    {
        let _ = (dest, style);
        std::os::unix::fs::symlink(raw, path)
    }
    #[cfg(windows)]
    {
        let _ = raw;
        create_link(dest, path, style)
    }
}

/// 原文的写法（相对 / 绝对）
fn style_of(raw: &Path) -> LinkStyle {
    if raw.is_relative() {
        LinkStyle::Relative
    } else {
        LinkStyle::Absolute
    }
}

/// 拿掉的链接没能放回：报告里的一条（主句「恢复软链接失败」，原文进详情）
fn restore_failed(path: &Path, dest: &Path, e: &io::Error) -> ReportEntry {
    let fail = io_fail("restore-link", path, e);
    ReportEntry {
        action: PlannedAction {
            kind: ActionKind::Create,
            item_name: file_name(path),
            source_path: dest.to_path_buf(),
            target_path: path.to_path_buf(),
            target: parent_of(path),
        },
        outcome: Outcome::Failed(crate::t!("skills.sync.linkRestoreFailed")),
        fail_kind: fail.kind,
        detail: Some(fail.detail),
    }
}

/// 撤销删原件：原件放回原处，清掉的链接重建，改指过的链接指回去，副本放回 / 换回、记录复原
/// （`copies` 是副本记录所在的数据目录）。每一步先看现场：原处已经被占、链接又被改过，
/// 就不动它、如实上报哪一步没回来。原件没放回时链接与副本一律不动（指回去也是断链）
///
/// 「只从某个 agent 删除」挪进通用仓库的（ADR 0005）：原件挪回原处，改指过的链接指回来，顶替掉的那条链接重建，
/// 副本记录改回对应原处；跨卷复制过去的那一份移进废纸篓
pub fn undo_delete(undo: &DeleteUndo, copies: Option<&crate::store::Store>) -> SyncReport {
    undo_delete_with(undo, copies, &trash)
}

/// 同 `undo_delete`，移进废纸篓这一步可替换（测试不碰系统废纸篓）
pub(crate) fn undo_delete_with(
    undo: &DeleteUndo,
    copies: Option<&crate::store::Store>,
    trash: &dyn Fn(&Path) -> io::Result<()>,
) -> SyncReport {
    let restore = PlannedAction {
        kind: ActionKind::Create,
        item_name: file_name(&undo.body),
        source_path: undo.held.clone(),
        target_path: undo.body.clone(),
        target: parent_of(&undo.body),
    };
    // 挪动之后又有 agent 用上了挪去的那一份（新链接、新副本）：挪回去会让它们用不了，不撤、说原因
    if let Some(moved) = &undo.moved {
        if moved_in_use(undo, moved, copies, &[]) {
            return SyncReport {
                entries: vec![ReportEntry {
                    action: restore,
                    outcome: Outcome::Failed(crate::t!("skills.sync.movedInUse")),
                    fail_kind: None,
                    detail: None,
                }],
            };
        }
    }
    // 删完在原处补上的那一条先拿掉，原件才放得回去；被改过就不动，原件也放不回（原处被占）
    let unadopted = undo
        .adopted
        .as_ref()
        .map(|adopted| unadopt(adopted, copies));
    let body = if entry_kind(&undo.body) != EntryKind::Missing {
        Outcome::Failed(crate::t!("skills.sync.origOccupied"))
    } else if entry_kind(&undo.held) != EntryKind::Dir {
        Outcome::Failed(match &undo.moved {
            Some(moved) if !moved.copied => crate::t!("skills.sync.movedGone"),
            _ => crate::t!("skills.sync.heldGone"),
        })
    } else {
        match std::fs::rename(&undo.held, &undo.body) {
            Ok(()) => Outcome::Created,
            Err(e) => Outcome::Failed(
                io_fail("put-back", &undo.body, &e)
                    .reason_or(|| crate::t!("skills.sync.putBackFailed")),
            ),
        }
    };
    let back = matches!(body, Outcome::Created);
    // 暂存格收干净；挪进通用仓库的（同卷改名）放回时 `held` 是通用仓库里那一处，它的上一级是通用仓库，不收
    let slotted = undo.moved.as_ref().is_none_or(|m| m.copied);
    if back && slotted {
        if let Some(slot) = undo.held.parent() {
            drop_slot(slot);
        }
    }
    // 第一条总是原件那一步（前端按这个顺序读）
    let mut entries = vec![ReportEntry {
        action: restore,
        outcome: body,
        fail_kind: None,
        detail: None,
    }];
    entries.extend(unadopted);
    // 跨卷复制过去的那一份：原件已放回，它移进废纸篓（链接改指回去、顶替掉的那条重建之前，那里要先空出来）
    if let (
        true,
        Some(Moved {
            to, copied: true, ..
        }),
    ) = (back, &undo.moved)
    {
        entries.push(drop_moved_copy(to, trash));
    }
    entries.extend(undo.links.iter().map(|link| {
        let action = PlannedAction {
            kind: ActionKind::Create,
            item_name: file_name(&link.path),
            source_path: link.dest.clone(),
            target_path: link.path.clone(),
            target: parent_of(&link.path),
        };
        let outcome = if !back {
            Outcome::Failed(crate::t!("skills.sync.linkNotRestoredBodyMissing"))
        } else {
            restore_link(link)
        };
        ReportEntry {
            action,
            outcome,
            fail_kind: None,
            detail: None,
        }
    }));
    for step in &undo.copies {
        entries.extend(restore_copy(step, back, copies, &undo.body));
    }
    if let (true, Some(moved), Some(store)) = (back, &undo.moved, copies) {
        unmark_baseline(store, &moved.baselined);
    }
    SyncReport { entries }
}

/// 撤销时拿掉删完补上的那一条：链接仍是软链、仍指着留下的那份才删；副本走移除副本的通道
/// （重校验内容没改过才挪走、删记录；改过的交还给 agent，原处被占，原件不放回）
fn unadopt(adopted: &Adopted, copies: Option<&crate::store::Store>) -> ReportEntry {
    let action = PlannedAction {
        kind: ActionKind::Unlink,
        item_name: file_name(&adopted.path),
        source_path: adopted.to.clone(),
        target_path: adopted.path.clone(),
        target: parent_of(&adopted.path),
    };
    let mut fail_kind = None;
    let mut detail = None;
    let outcome = if adopted.copy {
        match copies {
            None => Outcome::Failed(crate::t!("skills.sync.copyNoBook")),
            Some(store) => match crate::copies::remove(&adopted.path, Some(&adopted.to), store) {
                Ok(crate::copies::Removed::Held(_)) => Outcome::Removed,
                Ok(crate::copies::Removed::Released) => {
                    Outcome::Failed(crate::t!("skills.sync.changedSince"))
                }
                Err(fail) => fail.into_outcome(&mut fail_kind, &mut detail),
            },
        }
    } else if !matches!(entry_kind(&adopted.path), EntryKind::Symlink(_))
        || !same_real(&adopted.path, &adopted.to)
    {
        Outcome::Failed(crate::t!("skills.sync.linkChanged"))
    } else {
        match remove_link(&adopted.path) {
            Ok(()) => Outcome::Removed,
            Err(e) => io_failed(
                "remove-adopted-link",
                &adopted.path,
                &e,
                &mut fail_kind,
                &mut detail,
            ),
        }
    };
    ReportEntry {
        action,
        outcome,
        fail_kind,
        detail,
    }
}

/// 撤销删原件时复原一份副本；删记录那一步不出报告（删的时候也没出）
fn restore_copy(
    step: &CopyStep,
    back: bool,
    copies: Option<&crate::store::Store>,
    body: &Path,
) -> Option<ReportEntry> {
    let (CopyStep::Removed(u) | CopyStep::Repointed(u)) = step else {
        match (step, back, copies) {
            (CopyStep::Released(record), true, Some(store)) => {
                crate::copies::readopt(record, store)
            }
            // 原件挪回了原处：副本记录改回对应原处
            (CopyStep::Moved(path), true, Some(store)) => {
                if let Err(e) = crate::copies::move_source(store, path, body) {
                    log::warn!("copy record not moved back: {e}");
                }
            }
            _ => {}
        }
        return None;
    };
    let action = PlannedAction {
        kind: ActionKind::Create,
        item_name: file_name(u.path()),
        source_path: u.before.source.clone(),
        target_path: u.path().to_path_buf(),
        target: parent_of(u.path()),
    };
    let entry = |outcome| ReportEntry {
        action: action.clone(),
        outcome,
        fail_kind: None,
        detail: None,
    };
    let Some(store) = copies else {
        return Some(entry(Outcome::Failed(crate::t!("skills.sync.copyNoBook"))));
    };
    if !back {
        return Some(entry(Outcome::Failed(crate::t!(
            "skills.sync.linkNotRestoredBodyMissing"
        ))));
    }
    Some(match step {
        CopyStep::Repointed(u) => crate::copies::undo_update(u, store),
        _ => {
            let mut fail_kind = None;
            let mut detail = None;
            let outcome = match crate::copies::restore(u, store) {
                Ok(()) => Outcome::Created,
                Err(fail) => fail.into_outcome(&mut fail_kind, &mut detail),
            };
            ReportEntry {
                fail_kind,
                detail,
                ..entry(outcome)
            }
        }
    })
}

/// 撤销跨卷挪原件时，复制过去的那一份移进废纸篓（原件已放回原处）。先重校验仍是真实文件夹
fn drop_moved_copy(to: &Path, trash: &dyn Fn(&Path) -> io::Result<()>) -> ReportEntry {
    let action = PlannedAction {
        kind: ActionKind::DeleteSource,
        item_name: file_name(to),
        source_path: to.to_path_buf(),
        target_path: to.to_path_buf(),
        target: parent_of(to),
    };
    let mut fail_kind = None;
    let mut detail = None;
    let outcome = if entry_kind(to) != EntryKind::Dir {
        Outcome::Failed(crate::t!("skills.sync.movedGone"))
    } else {
        match trash(to) {
            Ok(()) => Outcome::Removed,
            Err(e) => io_failed("trash-moved-copy", to, &e, &mut fail_kind, &mut detail),
        }
    };
    ReportEntry {
        action,
        outcome,
        fail_kind,
        detail,
    }
}

fn restore_link(link: &LinkUndo) -> Outcome {
    let kind = entry_kind(&link.path);
    match &link.relinked_to {
        // 清掉的：那里仍空着才重建
        None if kind == EntryKind::Missing => {}
        None => return Outcome::Failed(taken_reason(&link.path, TakenWhere::Restore)),
        // 改指过的：仍指着改指的那一份才指回去。那一份已挪回原处（ADR 0005）、解析不到时，
        // 认它此刻写着的目标仍是改指时写下的
        Some(to) => {
            let untouched = match &kind {
                EntryKind::Symlink(now) => {
                    link.wrote.as_ref() == Some(now) || same_real(&link.path, to)
                }
                _ => false,
            };
            if !untouched {
                return Outcome::Failed(crate::t!("skills.sync.linkChanged"));
            }
            if let Err(e) = remove_link(&link.path) {
                return Outcome::Failed(
                    io_fail("remove-link", &link.path, &e)
                        .reason_or(|| crate::t!("skills.sync.linkRestoreFailed")),
                );
            }
        }
    }
    match restore_raw(&link.raw, &link.dest, &link.path, link.style) {
        Ok(()) => Outcome::Created,
        Err(e) => Outcome::Failed(
            io_fail("create-link", &link.path, &e)
                .reason_or(|| crate::t!("skills.sync.linkRestoreFailed")),
        ),
    }
}

/// 撤销机会过去：`hold_root` 下暂存的原件逐个移进废纸篓（访达里照样找得回），空了的暂存格删掉。
/// 返回没收成的（逐个如实上报，不偷偷留下）
pub fn release_held(hold_root: &Path) -> Vec<(PathBuf, String)> {
    release_held_with(hold_root, &trash_held)
}

/// 同 `release_held`，移进废纸篓这一步可替换（测试不碰系统废纸篓）
pub(crate) fn release_held_with(
    hold_root: &Path,
    trash: &dyn Fn(&Path) -> io::Result<()>,
) -> Vec<(PathBuf, String)> {
    let mut failed = Vec::new();
    let Ok(slots) = std::fs::read_dir(hold_root) else {
        return failed;
    };
    for slot in slots.flatten().map(|e| e.path()) {
        if let Ok(items) = std::fs::read_dir(&slot) {
            for item in items.flatten().map(|e| e.path()) {
                if is_slot_litter(&item) {
                    continue;
                }
                if let Err(e) = release_one(&item, slot_origin(&slot, &item).as_deref(), trash) {
                    failed.push(release_failed(item, &e));
                }
            }
        }
        drop_slot(&slot);
    }
    failed
}

/// 一次撤销作废（它那一窗提示条消失，DESIGN「撤销随提示条走」）：只收这一次暂存的那几份——暂存格里的
/// （`hold` 给的路径，格在 `hold_root` 下）与副本旁边暂存的（`.sophia-held-*`），同 `release_held` 先放回原处再移进废纸篓。
/// 别的路径（挪进通用仓库的原件）、已经不在的不碰；别的撤销暂存的不动（它们那一窗可能还在）。返回没收成的
pub fn release_items(hold_root: &Path, items: &[PathBuf]) -> Vec<(PathBuf, String)> {
    release_items_with(hold_root, items, &trash_held)
}

/// 同 `release_items`，移进废纸篓这一步可替换（测试不碰系统废纸篓）
pub(crate) fn release_items_with(
    hold_root: &Path,
    items: &[PathBuf],
    trash: &dyn Fn(&Path) -> io::Result<()>,
) -> Vec<(PathBuf, String)> {
    let mut failed = Vec::new();
    for item in items {
        if !matches!(entry_kind(item), EntryKind::Dir | EntryKind::File) {
            continue;
        }
        let slot = item
            .parent()
            .filter(|slot| slot.parent() == Some(hold_root));
        let result = match (slot, crate::copies::held_parts(item)) {
            (Some(slot), _) => {
                let result = release_one(item, slot_origin(slot, item).as_deref(), trash);
                drop_slot(slot);
                result
            }
            (None, Some((_, orig))) => release_one(item, Some(&orig), trash),
            (None, None) => continue,
        };
        if let Err(e) = result {
            failed.push(release_failed(item.clone(), &e));
        }
    }
    failed
}

/// 暂存格里记下的原处；只认同名的那一件（旧版本留下的暂存格没有记录）
fn slot_origin(slot: &Path, item: &Path) -> Option<PathBuf> {
    std::fs::read_to_string(slot.join(HOLD_ORIGIN))
        .ok()
        .map(PathBuf::from)
        .filter(|o| o.file_name() == item.file_name())
}

fn release_failed(item: PathBuf, e: &io::Error) -> (PathBuf, String) {
    let reason =
        io_fail("release-held", &item, e).reason_or(|| crate::t!("skills.sync.releaseHeldFailed"));
    (item, reason)
}

/// 暂存格里的杂物：原处记录、访达留下的 `.DS_Store`。只认普通文件，暂存的原件是真实目录
fn is_slot_litter(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|n| n == HOLD_ORIGIN || n == FINDER_METADATA)
        && entry_kind(path) == EntryKind::File
}

/// 暂存的一件移进废纸篓。访达的「放回原处」记的是移进废纸篓那一刻的位置，所以先放回原处再移
/// （2026-09-30 真机：从暂存格直接移，「放回原处」报暂存格「doesn't exist anymore」）。
/// 放回原处的前提：记着原处、原处空着、上一级目录还在、不在应用包里、一次改名挪得回去（不跨盘拷贝）。
/// 缺一条就从暂存格直接移进废纸篓：「放回原处」用不了，但什么都不覆盖、不丢。
/// 放回原处之后移不进废纸篓：挪回暂存格，下次再收——删掉的东西不能悄悄回到原处
pub(crate) fn release_one(
    item: &Path,
    orig: Option<&Path>,
    trash: &dyn Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    let returnable = |orig: &Path| {
        orig.is_absolute()
            && matches!(entry_kind(item), EntryKind::Dir | EntryKind::File)
            && entry_kind(orig) == EntryKind::Missing
            // 上一级目录是否还在要跟随软链（`~/.claude/skills` 本身可能是软链）
            && orig.parent().is_some_and(Path::is_dir)
            && app_bundle(orig).is_none()
    };
    let Some(orig) = orig.filter(|o| returnable(o)) else {
        return trash(item);
    };
    if std::fs::rename(item, orig).is_err() {
        return trash(item);
    }
    trash(orig).inspect_err(|_| {
        if matches!(entry_kind(orig), EntryKind::Dir | EntryKind::File)
            && entry_kind(item) == EntryKind::Missing
        {
            let _ = std::fs::rename(orig, item);
        }
    })
}

/// 链接此刻指进 `body`（real_path 之后按路径分量比较，两侧同源）时，返回它写着的目标
fn pointing_into(link: &Path, body: &Path) -> Option<PathBuf> {
    let EntryKind::Symlink(dest) = entry_kind(link) else {
        return None;
    };
    real_path(link)
        .is_some_and(|real| real.starts_with(body))
        .then_some(dest)
}

/// 没有别处可改指：清掉这条链接。`before` 是删原件之前它指进原件时写着的目标；
/// 删前重校验：仍是软链、目标没被改写、且已指不到东西（原件刚进了废纸篓），才删
fn clear(link: &Path, before: Option<PathBuf>) -> ReportEntry {
    let kind = entry_kind(link);
    let dest = match &kind {
        EntryKind::Symlink(dest) => dest.clone(),
        _ => link.to_path_buf(),
    };
    let action = PlannedAction {
        kind: ActionKind::Unlink,
        item_name: file_name(link),
        source_path: before.clone().unwrap_or_else(|| dest.clone()),
        target_path: link.to_path_buf(),
        target: parent_of(link),
    };
    let still = matches!(kind, EntryKind::Symlink(_))
        && before.as_ref() == Some(&dest)
        && real_path(link).is_none();
    let mut fail_kind = None;
    let mut detail = None;
    let outcome = if !still {
        Outcome::Failed(crate::t!("skills.sync.notOrigLink"))
    } else {
        match remove_link(link) {
            Ok(()) => Outcome::Removed,
            Err(e) => io_failed("remove-link", link, &e, &mut fail_kind, &mut detail),
        }
    };
    ReportEntry {
        action,
        outcome,
        fail_kind,
        detail,
    }
}

/// 一条受影响的链接：改指到 `to`（别处的同名本体，或挪去那一份里的同一处）。
/// 写法用体检时记下的 `link.style`，项目内的相对链接改指后仍是相对的，不因改指丢掉可移植性。
/// 改指前核对它仍是体检时那一条（`was`：体检时写着的目标；没记下的只要求仍是软链），变了就不动；
/// 删掉旧的、建新的没建成时把旧的原样放回，不让这一处变成空的
fn relink(
    affected: &AffectedLink,
    to: &Path,
    was: Option<&PathBuf>,
    link_with: &dyn Fn(&Path, &Path, LinkStyle) -> io::Result<()>,
) -> ReportEntry {
    let link = affected.path.as_path();
    let kind = entry_kind(link);
    let create = PlannedAction {
        kind: ActionKind::Create,
        item_name: file_name(link),
        source_path: to.to_path_buf(),
        target_path: link.to_path_buf(),
        target: parent_of(link),
    };
    let failed = |why: String| ReportEntry {
        action: create.clone(),
        outcome: Outcome::Failed(why),
        fail_kind: None,
        detail: None,
    };
    // 体检到执行之间可能已被换掉：必须仍是软链、仍是体检时那一条才动它
    let EntryKind::Symlink(now) = kind else {
        return failed(crate::t!("skills.sync.notLink"));
    };
    if was.is_some_and(|was| *was != now) {
        return failed(crate::t!("skills.sync.linkMoved"));
    }
    let mut fail_kind = None;
    let mut detail = None;
    // 删前记下原文：建新的没成时照它放回（#550）
    let raw = match std::fs::read_link(link) {
        Ok(raw) => raw,
        Err(e) => {
            let outcome = io_failed("read-link", link, &e, &mut fail_kind, &mut detail);
            return ReportEntry {
                action: create,
                outcome,
                fail_kind,
                detail,
            };
        }
    };
    let outcome = match remove_link(link) {
        Err(e) => io_failed("remove-link", link, &e, &mut fail_kind, &mut detail),
        Ok(()) => match link_with(to, link, affected.style) {
            Ok(()) => Outcome::Created,
            Err(e) => {
                let failed = io_failed("create-link", link, &e, &mut fail_kind, &mut detail);
                let back = match entry_kind(link) {
                    EntryKind::Missing => restore_raw(&raw, &now, link, style_of(&raw)).err(),
                    _ => None,
                };
                match back {
                    // 旧的也没放回：说放回失败，不吞（调用方按清掉的记进撤销）
                    Some(e) => {
                        let lost = restore_failed(link, &now, &e);
                        fail_kind = lost.fail_kind;
                        detail = lost.detail;
                        lost.outcome
                    }
                    None => failed,
                }
            }
        },
    };
    ReportEntry {
        action: create,
        outcome,
        fail_kind,
        detail,
    }
}

/// 原件挪进 `to` 所在的存放位置后，那里开着「以后新出现的自动添加」的规则把这个名字记进 baseline
/// （整条的、各目标各自的都记）：它对那条规则不是新出现的（ADR 0005）。只记原来没有的，返回记下的几处供撤销；
/// 读写设置失败只记日志（最坏是规则把它补加到别的 agent，再点一下就能去掉）
fn mark_baseline(store: &crate::store::Store, to: &Path) -> Vec<Baselined> {
    let (Some(dir), Some(name)) = (to.parent(), to.file_name()) else {
        return Vec::new();
    };
    let name = name.to_string_lossy().into_owned();
    let _guard = store.lock_settings();
    let mut settings = match store.load_settings() {
        Ok(s) => s,
        Err(e) => {
            log::warn!("settings unreadable, auto-link baseline not marked: {e}");
            return Vec::new();
        }
    };
    let mut marked = Vec::new();
    for rule in settings
        .auto_links
        .iter_mut()
        .filter(|r| same_place(&r.source, dir))
    {
        if let Some(base) = rule.baseline.as_mut() {
            if base.insert(name.clone()) {
                marked.push(Baselined {
                    source: rule.source.clone(),
                    target: None,
                    name: name.clone(),
                });
            }
        }
        for (target, base) in rule.target_baselines.iter_mut() {
            if base.insert(name.clone()) {
                marked.push(Baselined {
                    source: rule.source.clone(),
                    target: Some(target.clone()),
                    name: name.clone(),
                });
            }
        }
    }
    if !marked.is_empty() {
        if let Err(e) = store.save_settings(&settings) {
            log::warn!("auto-link baseline not saved: {e}");
            return Vec::new();
        }
    }
    marked
}

/// 撤销时拿掉 `mark_baseline` 记下的几处
fn unmark_baseline(store: &crate::store::Store, marked: &[Baselined]) {
    if marked.is_empty() {
        return;
    }
    let _guard = store.lock_settings();
    let Ok(mut settings) = store.load_settings() else {
        log::warn!("settings unreadable, auto-link baseline not restored");
        return;
    };
    for m in marked {
        for rule in settings
            .auto_links
            .iter_mut()
            .filter(|r| r.source == m.source)
        {
            let base = match &m.target {
                None => rule.baseline.as_mut(),
                Some(id) => rule.target_baselines.get_mut(id),
            };
            if let Some(base) = base {
                base.remove(&m.name);
            }
        }
    }
    if let Err(e) = store.save_settings(&settings) {
        log::warn!("auto-link baseline not restored: {e}");
    }
}

/// 撤销挪动之前：各 agent 的目录里有没有挪动之后新指向挪去那一份的链接（这一次改指的不算），
/// 或新放的、对应那一份的副本。有的话撤销会让它们用不了。`freed` 里的几处（预检时：在它之前撤销会拿掉或指回的）不算
fn moved_in_use(
    undo: &DeleteUndo,
    moved: &Moved,
    copies: Option<&crate::store::Store>,
    freed: &[PathBuf],
) -> bool {
    let Some(to) = real_path(&moved.to) else {
        return false;
    };
    let ours: Vec<PathBuf> = undo
        .links
        .iter()
        .map(|l| l.path.as_path())
        .chain(freed.iter().map(PathBuf::as_path))
        .filter_map(spot)
        .collect();
    let linked = moved.scan_dirs.iter().any(|dir| {
        std::fs::read_dir(dir).is_ok_and(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .any(|p| match entry_kind(&p) {
                    EntryKind::Symlink(hop) => {
                        real_path(&p).is_some_and(|d| d.starts_with(&to))
                        && !spot(&p).is_some_and(|s| ours.contains(&s))
                        // 经由撤销会先拿掉的那一条才指到这里的不算（#633：Codex 里一条指向 Claude Code 那一处的软链接，
                        // 那一处此刻是指向挪去那份的软链接；撤销后它跟着那一处放回的东西走）
                        && !spot(&hop).is_some_and(|s| ours.contains(&s))
                    }
                    _ => false,
                })
        })
    });
    let copied = copies.is_some_and(|store| {
        store.load_copies().is_ok_and(|records| {
            records.iter().any(|r| {
                same_real(&r.source, &to)
                    && !undo
                        .copies
                        .iter()
                        .any(|s| matches!(s, CopyStep::Moved(p) if same_place(p, &r.path)))
                    && !spot(&r.path).is_some_and(|s| ours.contains(&s))
            })
        })
    });
    linked || copied
}

/// 链接本身在哪（上一级解析、名字不解析）：同一条链接经由整个目录链接的路径也认得出
fn spot(p: &Path) -> Option<PathBuf> {
    p.parent()
        .and_then(real_path)
        .zip(p.file_name())
        .map(|(dir, name)| dir.join(name))
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

fn parent_of(path: &Path) -> PathBuf {
    path.parent().map(Path::to_path_buf).unwrap_or_default()
}

#[cfg(test)]
mod delete_cell_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs::{entry_kind, EntryKind};
    use crate::test_support::TempTree;
    use std::path::{Path, PathBuf};

    fn outcomes(r: &SyncReport) -> Vec<Outcome> {
        r.entries.iter().map(|e| e.outcome.clone()).collect()
    }

    /// 删本体的测试要现成的本体位置与目标，不借用 skills 的测试脚手架
    fn source_at(path: &Path, skills: &[&str]) -> Source {
        Source {
            id: path.to_string_lossy().into_owned(),
            path: path.to_path_buf(),
            kind: SourceKind::Universal,
            label: "本体".into(),
            skills: skills
                .iter()
                .map(|n| Skill {
                    name: n.to_string(),
                    path: path.join(n),
                    description: None,
                })
                .collect(),
        }
    }

    /// 项目域的目标：本体在同一项目内时 `link_style` 要求写相对路径
    fn project_target_at(id: &str, project: &Path, path: &Path) -> Target {
        Target {
            scope: TargetScope::Project {
                project: project.to_path_buf(),
                harness_id: id.into(),
            },
            ..target_at(id, path)
        }
    }

    fn absolute(path: &Path) -> AffectedLink {
        AffectedLink {
            path: path.to_path_buf(),
            style: LinkStyle::Absolute,
        }
    }

    fn target_at(id: &str, path: &Path) -> Target {
        Target {
            reads: Vec::new(),
            id: id.into(),
            label: id.into(),
            path: path.to_path_buf(),
            scope: TargetScope::Global {
                harness_id: id.into(),
            },
            exists: true,
            linked_whole_to: None,
            readers: Vec::new(),
            user_columns: Vec::new(),
        }
    }

    fn action(kind: ActionKind, source: &Path, link: &Path) -> PlannedAction {
        PlannedAction {
            kind,
            item_name: link.file_name().unwrap().to_string_lossy().into_owned(),
            source_path: source.to_path_buf(),
            target_path: link.to_path_buf(),
            target: link.parent().unwrap().to_path_buf(),
        }
    }

    /// #204：建链的失败里认出「这里建不了链接」（文件系统不支持、Windows 建不了 junction），
    /// 与没有写权限、磁盘满、目标不在分开；分不进这一类的照旧按原分类
    #[test]
    fn 建链失败分类_认出不支持链接_别的照旧() {
        let unsupported = io::Error::from(io::ErrorKind::Unsupported);
        assert_eq!(
            link_fail_kind_of(&unsupported),
            Some(FailKind::LinkUnsupported)
        );
        // 各平台「不支持」的系统错误码
        #[cfg(target_os = "macos")]
        let codes = [45, 102, 78];
        #[cfg(target_os = "linux")]
        let codes = [95, 38, 1];
        #[cfg(windows)]
        let codes = [1, 50, 1314, 4390];
        for code in codes {
            assert_eq!(
                link_fail_kind_of(&io::Error::from_raw_os_error(code)),
                Some(FailKind::LinkUnsupported),
                "{code}"
            );
        }
        for (e, want) in [
            (
                io::Error::from(io::ErrorKind::PermissionDenied),
                Some(FailKind::NoWrite),
            ),
            (
                io::Error::from(io::ErrorKind::StorageFull),
                Some(FailKind::DiskFull),
            ),
            (
                io::Error::from(io::ErrorKind::NotFound),
                Some(FailKind::Missing),
            ),
            (io::Error::from(io::ErrorKind::InvalidInput), None),
        ] {
            assert_eq!(link_fail_kind_of(&e), want, "{e}");
        }
        // 别的写入（建目录、删链）不认这一类：只有建链时「不支持」才是「建不了链接」
        assert_eq!(fail_kind_of(&unsupported), None);
    }

    #[test]
    fn 失败类别_权限与只读文件系统是无法写入_别的失败不带类别() {
        for kind in [
            io::ErrorKind::PermissionDenied,
            io::ErrorKind::ReadOnlyFilesystem,
        ] {
            assert_eq!(
                fail_kind_of(&io::Error::from(kind)),
                Some(FailKind::NoWrite)
            );
        }
        assert_eq!(
            fail_kind_of(&io::Error::from(io::ErrorKind::NotFound)),
            Some(FailKind::Missing)
        );
        assert_eq!(
            fail_kind_of(&io::Error::from(io::ErrorKind::StorageFull)),
            Some(FailKind::DiskFull)
        );
        assert_eq!(
            fail_kind_of(&io::Error::from(io::ErrorKind::InvalidInput)),
            None
        );
    }

    /// 跨卷改名（EXDEV、Windows 的 ERROR_NOT_SAME_DEVICE）是用户的磁盘布局，不是 Sophia 自身的错：
    /// 按外部原因只计数，不按内部异常上报；分不进类的别的错误照旧算内部异常
    #[test]
    fn 跨卷改名算外部原因_不按自身异常上报() {
        #[cfg(unix)]
        let exdev = io::Error::from_raw_os_error(18);
        #[cfg(windows)]
        let exdev = io::Error::from_raw_os_error(17);
        assert!(external(&exdev, fail_kind_of(&exdev)));
        assert!(external(
            &io::Error::from(io::ErrorKind::CrossesDevices),
            None
        ));
        let other = io::Error::from(io::ErrorKind::InvalidInput);
        assert!(!external(&other, fail_kind_of(&other)));
        let full = io::Error::from(io::ErrorKind::StorageFull);
        assert!(external(&full, fail_kind_of(&full)));
    }

    /// spec S18：原因句给人看（当前语言）、原文进 `detail`；分不进类的只给失败句
    #[test]
    fn io失败_分得出类的说人话_原文进详情() {
        let tree = TempTree::new();
        let gone = tree.root().join("gone/x");
        let fail = io_fail(
            "remove-link",
            &gone,
            &io::Error::from(io::ErrorKind::NotFound),
        );
        assert_eq!(fail.kind, Some(FailKind::Missing));
        assert_eq!(fail.reason, crate::t!("skills.sync.gone"));
        assert!(
            fail.detail.contains("not found") || fail.detail.contains("NotFound"),
            "{}",
            fail.detail
        );

        let other = io::Error::new(io::ErrorKind::InvalidInput, "weird /Users/someone/x");
        let fail = io_fail("create-link", &gone, &other);
        assert_eq!(fail.kind, None);
        assert_eq!(
            fail.reason,
            String::new(),
            "分不进类：没有人话原因，原因为空"
        );
        assert!(
            !fail.reason.contains("weird"),
            "原因句不含原文：{}",
            fail.reason
        );
        assert!(
            !fail.detail.contains("/Users/someone"),
            "原文要去隐私：{}",
            fail.detail
        );
    }

    #[cfg(unix)]
    #[test]
    fn 目标目录不可写时_建链失败带无法写入类别_成功与别的失败不带() {
        use std::os::unix::fs::PermissionsExt;
        let tree = TempTree::new();
        let src = tree.dir("src/x");
        let locked = tree.dir("locked");
        let open = tree.dir("open");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        let report = execute(
            &[
                action(ActionKind::Create, &src, &locked.join("x")),
                action(ActionKind::Create, &src, &open.join("x")),
                action(ActionKind::Unlink, &src, &open.join("gone")),
            ],
            false,
            LinkStyle::Absolute,
            None,
        );
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        // root 不受权限位约束：那种环境下这条断言没有意义
        if matches!(report.entries[0].outcome, Outcome::Failed(_)) {
            assert_eq!(report.entries[0].fail_kind, Some(FailKind::NoWrite));
            assert_eq!(
                report.entries[0].outcome,
                Outcome::Failed(crate::t!("common.write.noPermission")),
                "原因句给人看"
            );
            assert!(report.entries[0].detail.is_some(), "原文进详情");
        }
        assert_eq!(report.entries[1].fail_kind, None);
        assert_eq!(report.entries[1].detail, None);
        // 要删的链本来就不在：不是软链，走的是「不是本体链」那句，不带类别
        assert!(matches!(report.entries[2].outcome, Outcome::Failed(_)));
        assert_eq!(report.entries[2].fail_kind, None);
    }

    /// #320：内部错误上报的出错位置是调 `io_fail` / `io_failed` 的那一行，不是 `io_fail_as` 里调
    /// `capture_internal` 的那一行（否则同一类错误的签名全挤在一处，分不出是哪个动作出的错）
    #[test]
    fn 内部错误上报的位置是调用处() {
        let tree = TempTree::new();
        let p = tree.root().join("x");
        let odd = || io::Error::from(io::ErrorKind::InvalidInput);
        let (mut kind, mut detail) = (None, None);
        crate::report::captured::take();
        let at = line!() + 1;
        let _ = io_fail("trash", &p, &odd());
        let _ = io_failed("trash", &p, &odd(), &mut kind, &mut detail);
        // 外部原因只计数，不按内部错误上报
        let _ = io_fail("trash", &p, &io::Error::from(io::ErrorKind::NotFound));
        let here = |line: u32| format!("{}:{line}", file!());
        assert_eq!(
            crate::report::captured::take(),
            vec![
                (crate::report::Kind::Internal, here(at)),
                (crate::report::Kind::Internal, here(at + 1)),
            ]
        );
    }

    /// #273：原因为空时换成调用处的失败句，有原因时原样用
    #[test]
    fn 原因为空时换成主句_有原因时照旧() {
        let tree = TempTree::new();
        let p = tree.root().join("x");
        let unclassified = io_fail("trash", &p, &io::Error::from(io::ErrorKind::InvalidInput));
        assert_eq!(
            unclassified.reason_or(|| crate::t!("skills.sync.trashFailed")),
            crate::t!("skills.sync.trashFailed")
        );
        let missing = io_fail("trash", &p, &io::Error::from(io::ErrorKind::NotFound));
        assert_eq!(
            missing.reason_or(|| crate::t!("skills.sync.trashFailed")),
            crate::t!("skills.sync.gone")
        );
    }

    /// #273：建链失败且分不进类时，原因为空（界面只写主句），系统原文留在 `detail`
    #[test]
    fn 建链失败分不出类_原因为空_原文在详情() {
        let tree = TempTree::new();
        let src = tree.dir("src/x");
        let dst = tree.dir("dst");
        let report = execute_with(
            &[action(ActionKind::Create, &src, &dst.join("x"))],
            false,
            LinkStyle::Absolute,
            None,
            &|_, _, _| {
                Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "weird raw error",
                ))
            },
        );
        let entry = &report.entries[0];
        assert_eq!(entry.fail_kind, None);
        assert_eq!(
            entry.outcome,
            Outcome::Failed(String::new()),
            "分不出类：原因为空，界面只写主句"
        );
        assert!(
            entry
                .detail
                .as_deref()
                .unwrap_or("")
                .contains("weird raw error"),
            "原文在详情里：{:?}",
            entry.detail
        );
    }

    #[test]
    fn unlink_removes_only_a_link_that_still_points_at_the_source() {
        let tree = TempTree::new();
        let src = tree.dir("src/x");
        let other = tree.dir("other/x");
        let t = tree.dir("t");
        tree.link(&t.join("good"), &src);
        tree.link(&t.join("elsewhere"), &other);
        tree.dir("t/real");
        let actions = vec![
            action(ActionKind::Unlink, &src, &t.join("good")),
            action(ActionKind::Unlink, &src, &t.join("elsewhere")),
            action(ActionKind::Unlink, &src, &t.join("real")),
        ];
        let report = execute(&actions, false, LinkStyle::Absolute, None);
        assert_eq!(report.entries[0].outcome, Outcome::Removed);
        assert_eq!(entry_kind(&t.join("good")), EntryKind::Missing);
        assert!(matches!(report.entries[1].outcome, Outcome::Failed(_)));
        assert!(matches!(
            entry_kind(&t.join("elsewhere")),
            EntryKind::Symlink(_)
        ));
        assert!(matches!(report.entries[2].outcome, Outcome::Failed(_)));
        assert_eq!(entry_kind(&t.join("real")), EntryKind::Dir);
    }

    #[test]
    fn execute_creates_absolute_links() {
        let t = TempTree::new();
        let src = t.dir("src");
        let dst = t.dir("dst");
        let a = t.file(&src, "a.md");
        let r = execute(
            &[action(ActionKind::Create, &a, &dst.join("a.md"))],
            false,
            LinkStyle::Absolute,
            None,
        );
        assert_eq!(outcomes(&r), vec![Outcome::Created]);
        assert_eq!(std::fs::read_link(dst.join("a.md")).unwrap(), a);
    }

    #[cfg(unix)]
    #[test]
    fn execute_relative_style_writes_relative_target() {
        let t = TempTree::new();
        let src = t.dir("proj/.agents/skills");
        let dst = t.dir("proj/.claude/skills");
        let x = t.dir("proj/.agents/skills/x");
        let r = execute(
            &[action(ActionKind::Create, &x, &dst.join("x"))],
            false,
            LinkStyle::Relative,
            None,
        );
        assert_eq!(outcomes(&r), vec![Outcome::Created]);
        assert_eq!(
            std::fs::read_link(dst.join("x")).unwrap(),
            PathBuf::from("../../.agents/skills/x")
        );
        assert_eq!(entry_kind(&src.join("x")), EntryKind::Dir);
    }

    /// AC3：目标目录不存在就地创建（含多级父目录）；整目录软链算已存在，不重复创建
    #[test]
    fn create_makes_the_missing_target_dir_including_parents() {
        let t = TempTree::new();
        let src = t.dir("src");
        let a = t.file(&src, "a.md");
        let missing = t.root().join("proj/.agents/skills");
        let r = execute(
            &[action(ActionKind::Create, &a, &missing.join("a.md"))],
            false,
            LinkStyle::Absolute,
            None,
        );
        assert_eq!(outcomes(&r), vec![Outcome::Created]);
        assert_eq!(entry_kind(&missing), EntryKind::Dir);
        assert!(matches!(
            entry_kind(&missing.join("a.md")),
            EntryKind::Symlink(_)
        ));

        let real = t.dir("real");
        let via = t.root().join("via");
        t.link(&via, &real);
        let r2 = execute(
            &[action(ActionKind::Create, &a, &via.join("a.md"))],
            false,
            LinkStyle::Absolute,
            None,
        );
        assert_eq!(outcomes(&r2), vec![Outcome::Created]);
        assert!(matches!(
            entry_kind(&real.join("a.md")),
            EntryKind::Symlink(_)
        ));
        // 软链没有被换成真实目录
        assert!(matches!(entry_kind(&via), EntryKind::Symlink(_)));
    }

    /// AC4：建不出目标目录按失败上报，同批其他动作不受影响。
    /// 这里用"父路径是一个普通文件"构造必然失败：只读父目录在 root（CI 常见）下仍可写入，结果不确定
    #[test]
    fn create_reports_failure_when_the_target_dir_cannot_be_made() {
        let t = TempTree::new();
        let src = t.dir("src");
        let a = t.file(&src, "a.md");
        let blocker = t.file(&t.root(), "blocker");
        let ok = t.root().join("ok/skills");
        let r = execute(
            &[
                action(ActionKind::Create, &a, &blocker.join("skills/a.md")),
                action(ActionKind::Create, &a, &ok.join("a.md")),
            ],
            false,
            LinkStyle::Absolute,
            None,
        );
        match &r.entries[0].outcome {
            // 父路径是普通文件：分不出类，只有主句，不带原文；原文在详情里
            Outcome::Failed(msg) => {
                assert_eq!(msg, &crate::t!("skills.sync.mkTargetFailedPlain"));
                assert!(r.entries[0].detail.is_some(), "原文进详情");
            }
            other => panic!("应当失败，实际 {other:?}"),
        }
        assert_eq!(entry_kind(&blocker), EntryKind::File);
        // 同批的另一条照常成功
        assert_eq!(r.entries[1].outcome, Outcome::Created);
        assert_eq!(entry_kind(&ok), EntryKind::Dir);
    }

    /// AC5：Unlink 与 BrokenLink 一律不创建目录
    #[test]
    fn unlink_and_broken_link_never_create_directories() {
        let t = TempTree::new();
        let gone = t.root().join("gone/skills");
        let src = t.root().join("src/x");
        let r = execute(
            &[
                action(ActionKind::Unlink, &src, &gone.join("x")),
                action(ActionKind::BrokenLink, &src, &gone.join("y")),
            ],
            true,
            LinkStyle::Absolute,
            None,
        );
        assert!(matches!(r.entries[0].outcome, Outcome::Failed(_)));
        assert!(matches!(r.entries[1].outcome, Outcome::Failed(_)));
        assert_eq!(entry_kind(&gone), EntryKind::Missing);
        assert_eq!(entry_kind(&t.root().join("gone")), EntryKind::Missing);
    }

    /// AC14 的护栏：软链、普通文件、不存在的路径一律不进废纸篓，只有真实目录才删
    #[test]
    fn trash_refuses_anything_that_is_not_a_real_directory() {
        let t = TempTree::new();
        let real = t.dir("real");
        let f = t.file(&t.root(), "f");
        let link = t.root().join("link");
        t.link(&link, &real);

        for p in [&link, &f, &t.root().join("gone")] {
            let e = trash(p).expect_err("只有真实目录才允许移入废纸篓");
            assert_eq!(e.kind(), std::io::ErrorKind::InvalidInput);
            assert_eq!(e.to_string(), "refusing to trash: not a real directory");
        }
        assert!(matches!(entry_kind(&link), EntryKind::Symlink(_)));
        assert_eq!(entry_kind(&real), EntryKind::Dir);
        assert_eq!(entry_kind(&f), EntryKind::File);
    }

    /// #336：`hold` / `trash` 拒绝非真实目录时，错误原文是英文诊断，不随界面语言变；
    /// 经 `io_fail` 后进 `detail`（日志与内部错误上报同源）的也是它，给人看的原因为空、
    /// 界面只写调用处的失败句（与改前一致）
    #[test]
    fn refusal_text_is_english_and_ui_sentence_is_the_caller_s() {
        let t = TempTree::new();
        let f = t.file(&t.root(), "f");
        let link = t.root().join("link");
        t.link(&link, &f);
        let hold_root = t.root().join("held");

        // 普通文件能暂存（#633），软链不行
        let held = hold(&link, &hold_root).expect_err("软链不能暂存");
        let trashed = trash(&f).expect_err("文件不能进废纸篓");
        assert_eq!(
            held.to_string(),
            "refusing to hold: not a real directory or file"
        );
        assert_eq!(
            trashed.to_string(),
            "refusing to trash: not a real directory"
        );

        for (what, e) in [("hold-old-version", &held), ("trash", &trashed)] {
            let fail = io_fail(what, &f, e);
            assert!(fail.detail.is_ascii(), "{}", fail.detail);
            assert!(
                fail.detail.contains("not a real directory"),
                "{}",
                fail.detail
            );
            assert_eq!(fail.reason, "");
            assert_eq!(
                fail.reason_or(|| crate::t!("skills.sync.trashFailed")),
                crate::t!("skills.sync.trashFailed")
            );
        }
        assert!(!hold_root.exists(), "拒绝时不建暂存处");
    }

    /// 暂存处收尾（#633）：暂存格里的普通文件也移进废纸篓，软链与不存在的照样拒绝（不真进本机废纸篓，只测拒绝）
    #[test]
    fn trash_held_still_refuses_links_and_missing_paths() {
        let t = TempTree::new();
        let f = t.file(&t.root(), "f");
        let link = t.root().join("link");
        t.link(&link, &f);
        for p in [&link, &t.root().join("gone")] {
            let e = trash_held(p).expect_err("软链、不存在的不进废纸篓");
            assert_eq!(e.kind(), std::io::ErrorKind::InvalidInput);
        }
        assert!(matches!(entry_kind(&link), EntryKind::Symlink(_)));
        assert_eq!(entry_kind(&f), EntryKind::File);
    }

    /// 真进一次废纸篓，确认走的是系统文件接口、不弹「控制访达」的授权框也删得掉。
    /// 会在本机废纸篓里留一个空的测试文件夹，所以默认不跑：`cargo test -p sophia-core trash_moves_a_real_directory -- --ignored`
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn trash_moves_a_real_directory_without_finder() {
        let t = TempTree::new();
        let dir = t.dir(&format!("sophia-trash-test-{}", std::process::id()));
        trash(&dir).expect("NSFileManager 移进废纸篓");
        assert_eq!(entry_kind(&dir), EntryKind::Missing);
    }

    /// 原件在应用包（`xxx.app`）里一律不代删：目录原样在，如实上报原因（2026-09-30 真机 ego lite.app）
    #[test]
    fn delete_refuses_bodies_inside_an_app_bundle() {
        let t = TempTree::new();
        let body = t.dir("Applications/ego lite.app/Contents/Resources/ego-skills/ego-browser");
        t.file(&body, "SKILL.md");
        let plan = DeleteSourcePlan {
            lost: Vec::new(),
            gained: Vec::new(),
            moved: Vec::new(),
            path: body.clone(),
            entries: 1,
            bytes: 0,
            affected: Vec::new(),
            in_git: None,
            relink_to: None,
            adopt: None,
            copies: Vec::new(),
            modified: None,
            move_to: None,
            ask: None,
            link_dests: Default::default(),
            scan_dirs: Vec::new(),
        };
        let hold = t.dir("app/held");
        let (report, undo) = delete_source_holding(&plan, Some(&hold), None);
        assert!(undo.is_none());
        match &report.entries[0].outcome {
            Outcome::Failed(why) => assert!(why.contains("ego lite.app"), "{why}"),
            other => panic!("{other:?}"),
        }
        assert_eq!(entry_kind(&body), EntryKind::Dir);
        assert_eq!(app_bundle(Path::new("/Users/me/.agents/skills/pdf")), None);
    }

    /// AC15：本体在 git 仓库内一律不代删，目录与受影响的链接都不动
    #[test]
    fn delete_source_refuses_a_body_inside_a_git_repo() {
        let t = TempTree::new();
        let repo = t.dir("repo");
        t.dir("repo/.git");
        let body = t.dir("repo/.agents/skills/a");
        let dst = t.dir("dst");
        let link = dst.join("a");
        t.link(&link, &body);
        let plan = DeleteSourcePlan {
            lost: Vec::new(),
            gained: Vec::new(),
            moved: Vec::new(),
            path: body.clone(),
            entries: 0,
            bytes: 0,
            affected: vec![absolute(&link)],
            in_git: Some(repo.clone()),
            relink_to: Some(t.dir("other/a")),
            adopt: None,
            copies: Vec::new(),
            modified: None,
            move_to: None,
            ask: None,
            link_dests: Default::default(),
            scan_dirs: Vec::new(),
        };
        let r = delete_source(&plan);
        assert_eq!(r.entries.len(), 1);
        assert_eq!(r.entries[0].action.kind, ActionKind::DeleteSource);
        match &r.entries[0].outcome {
            Outcome::Failed(msg) => assert!(
                msg.contains("git") && msg.contains(&repo.display().to_string()),
                "失败消息要给出仓库根：{msg}"
            ),
            other => panic!("应当拒绝，实际 {other:?}"),
        }
        // 什么都没动
        assert_eq!(entry_kind(&body), EntryKind::Dir);
        assert!(same_real(&link, &body));
    }

    /// AC16：删完之后，原本指向被删本体的链接全部改指到留下的那个，且都不是断链。
    /// 删原件的这几条走替身废纸篓（`FakeBin`）：真的系统废纸篓经访达移，整套并行跑时偶发失败，
    /// 也不该往用户废纸篓里塞东西；真进废纸篓（AC14）靠真机核对
    #[test]
    fn delete_source_trashes_the_body_and_repoints_links_to_the_remaining_one() {
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/sophia-test-repoint");
        t.file(&body, "SKILL.md");
        let other = t.dir("other");
        let kept = t.dir("other/sophia-test-repoint");
        let claude = t.dir("home/.claude/skills");
        let codex = t.dir("home/.codex/skills");
        t.link(&claude.join("sophia-test-repoint"), &body);
        t.link(&codex.join("sophia-test-repoint"), &body);
        t.link(&claude.join("untouched"), &kept);

        let sources = vec![
            source_at(&store, &["sophia-test-repoint"]),
            source_at(&other, &["sophia-test-repoint"]),
        ];
        let targets = vec![
            target_at("claude-code", &claude),
            target_at("codex", &codex),
        ];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );
        assert_eq!(plan.relink_to.as_deref(), Some(kept.as_path()));
        assert_eq!(
            plan.affected,
            vec![
                absolute(&claude.join("sophia-test-repoint")),
                absolute(&codex.join("sophia-test-repoint")),
            ]
        );

        let bin = FakeBin::new(&t);
        let r = delete_source_holding_with(&plan, None, None, &|p| bin.trash(p)).0;
        assert_eq!(bin.from(), vec![body.clone()], "原件交给了废纸篓");
        assert_eq!(r.entries[0].action.kind, ActionKind::DeleteSource);
        assert_eq!(r.entries[0].outcome, Outcome::Removed);
        assert_eq!(entry_kind(&body), EntryKind::Missing);
        assert_eq!(outcomes(&r)[1..], [Outcome::Created, Outcome::Created]);
        for link in plan.affected.iter().map(|a| a.path.as_path()) {
            assert!(
                matches!(entry_kind(link), EntryKind::Symlink(_)),
                "{link:?} 仍要是软链"
            );
            assert!(same_real(link, &kept), "{link:?} 要改指到留下的本体");
        }
        // 本来就指向别处的链接不受影响；留下的本体原样在
        assert!(same_real(&claude.join("untouched"), &kept));
        assert_eq!(entry_kind(&kept), EntryKind::Dir);
    }

    /// 改指不许把相对链接写成绝对：项目内的链接是随 git 走到别的机器上的，写法必须保住。
    /// 判相对/绝对读 `read_link` 的原始值——`real_path` 会把两种写法解析成同一个绝对路径，
    /// 拿它断言的话这条性质坏掉了测试也不会红。
    #[cfg(unix)]
    #[test]
    fn relinking_keeps_the_project_local_link_relative_and_the_global_one_absolute() {
        let t = TempTree::new();
        let proj = t.dir("proj");
        let store = t.dir("proj/.agents/skills"); // 项目内、要删的本体位置
        let body = t.dir("proj/.agents/skills/sophia-test-relative");
        let vendor = t.dir("proj/vendor/skills"); // 项目内、留下的同名本体
        let kept = t.dir("proj/vendor/skills/sophia-test-relative");
        let claude = t.dir("proj/.claude/skills"); // 项目目标
        let home = t.dir("home/.claude/skills"); // 全局目标
        let in_proj = claude.join("sophia-test-relative");
        let global_link = home.join("sophia-test-relative");
        // 项目内的链接按 link_style 本来就是相对的
        create_link(&body, &in_proj, LinkStyle::Relative).unwrap();
        t.link(&global_link, &body);
        assert!(std::fs::read_link(&in_proj).unwrap().is_relative());

        let sources = vec![
            source_at(&store, &["sophia-test-relative"]),
            source_at(&vendor, &["sophia-test-relative"]),
        ];
        let targets = vec![
            project_target_at("claude-code", &proj, &claude),
            target_at("claude-code-global", &home),
        ];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );
        assert_eq!(plan.relink_to.as_deref(), Some(kept.as_path()));
        let style_of = |p: &Path| {
            plan.affected
                .iter()
                .find(|a| a.path == p)
                .unwrap_or_else(|| panic!("{p:?} 应当在受影响的链接里"))
                .style
        };
        // 留下的本体也在项目内 → 项目目标仍写相对；全局目标一律绝对
        assert_eq!(style_of(&in_proj), LinkStyle::Relative);
        assert_eq!(style_of(&global_link), LinkStyle::Absolute);

        let bin = FakeBin::new(&t);
        let r = delete_source_holding_with(&plan, None, None, &|p| bin.trash(p)).0;
        assert_eq!(bin.from(), vec![body.clone()], "原件交给了废纸篓");
        assert_eq!(
            outcomes(&r),
            vec![Outcome::Removed, Outcome::Created, Outcome::Created]
        );
        assert_eq!(
            std::fs::read_link(&in_proj).unwrap(),
            PathBuf::from("../../vendor/skills/sophia-test-relative"),
            "项目内的链接改指后仍要是相对写法"
        );
        assert_eq!(std::fs::read_link(&global_link).unwrap(), kept);
        assert!(same_real(&in_proj, &kept) && same_real(&global_link, &kept));
    }

    /// 没有别处的同名本体时，指向它的链接一起清掉，不留断链（DESIGN「删除原件」），逐条上报。
    #[test]
    fn delete_source_clears_links_when_no_other_body_remains() {
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/sophia-test-clear");
        t.file(&body, "SKILL.md");
        let claude = t.dir("home/.claude/skills");
        let cursor = t.dir("home/.cursor/skills");
        let link = claude.join("sophia-test-clear");
        // 指进原件内部的链接同样算受影响
        let inner = cursor.join("sophia-test-clear");
        t.link(&link, &body);
        t.link(&inner, &body.join("SKILL.md"));

        let sources = vec![source_at(&store, &["sophia-test-clear"])];
        let targets = vec![
            target_at("claude-code", &claude),
            target_at("cursor", &cursor),
        ];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );
        assert_eq!(plan.relink_to, None);
        assert_eq!(plan.affected, vec![absolute(&link), absolute(&inner)]);

        let bin = FakeBin::new(&t);
        let r = delete_source_holding_with(&plan, None, None, &|p| bin.trash(p)).0;
        assert_eq!(bin.from(), vec![body.clone()], "原件交给了废纸篓");
        assert_eq!(
            outcomes(&r),
            vec![Outcome::Removed, Outcome::Removed, Outcome::Removed]
        );
        assert_eq!(r.entries[1].action.kind, ActionKind::Unlink);
        assert_eq!(r.entries[1].action.target_path, link);
        assert_eq!(r.entries[1].action.source_path, body);
        assert_eq!(r.entries[2].action.target_path, inner);
        assert_eq!(entry_kind(&link), EntryKind::Missing);
        assert_eq!(entry_kind(&inner), EntryKind::Missing);
        assert_eq!(entry_kind(&body), EntryKind::Missing);
        // 目标目录本身不动
        assert_eq!(entry_kind(&claude), EntryKind::Dir);
    }

    /// 给了暂存处：原件挪进暂存处（不进废纸篓），链接照常清掉；撤销放回原件、原样重建链接
    /// （指进原件内部的那条也指回原来的文件）
    #[test]
    fn held_delete_can_be_undone_with_cleared_links_restored() {
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/held");
        t.file(&body, "SKILL.md");
        let hold_root = t.dir("app/held");
        let claude = t.dir("home/.claude/skills");
        let cursor = t.dir("home/.cursor/skills");
        let link = claude.join("held");
        let inner = cursor.join("held");
        t.link(&link, &body);
        t.link(&inner, &body.join("SKILL.md"));
        let sources = vec![source_at(&store, &["held"])];
        let targets = vec![
            target_at("claude-code", &claude),
            target_at("cursor", &cursor),
        ];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );

        let (r, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        assert_eq!(outcomes(&r), vec![Outcome::Removed; 3]);
        assert_eq!(entry_kind(&body), EntryKind::Missing);
        assert_eq!(entry_kind(&link), EntryKind::Missing);
        let undo = undo.expect("同一磁盘上挪得进暂存处，要给撤销");
        assert!(undo.held.starts_with(&hold_root));
        assert_eq!(entry_kind(&undo.held), EntryKind::Dir);

        let back = undo_delete(&undo, None);
        assert_eq!(outcomes(&back), vec![Outcome::Created; 3]);
        assert_eq!(entry_kind(&body), EntryKind::Dir);
        assert!(body.join("SKILL.md").is_file());
        assert!(same_real(&link, &body));
        assert!(same_real(&inner, &body.join("SKILL.md")));
        // 暂存格收干净了
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
    }

    /// issue #153：同名两份里一份在 agent 自己的目录里、不在任何原件位置里。两份都能「只留这份」：
    /// 另一份挪进暂存、指向它的链接改指到留下的这份；撤销放回原处、链接指回去
    #[test]
    fn keeping_either_copy_against_an_agent_own_copy_can_be_undone() {
        let t = TempTree::new();
        let store = t.dir("proj/.agents/skills");
        let body = t.dir("proj/.agents/skills/canvas");
        t.file(&body, "SKILL.md");
        let claude = t.dir("proj/.claude/skills");
        let own = t.dir("proj/.claude/skills/canvas"); // Claude Code 自己的那一份
        t.file(&own, "SKILL.md");
        let codex = t.dir("proj/.codex/skills");
        let hold_root = t.dir("app/held");
        let link = codex.join("canvas");
        t.link(&link, &body);
        let sources = [source_at(&store, &["canvas"])];
        let targets = vec![
            target_at("claude-code", &claude),
            target_at("codex", &codex),
        ];

        // 留 Claude Code 自己的：通用仓库那份挪走，Codex 的链接改指到 Claude Code 那份
        let plan = crate::skills::plan_keep(
            &sources[0].skills[0],
            &own,
            &targets,
            &crate::copies::Copies::default(),
        );
        let (r, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        assert_eq!(outcomes(&r), vec![Outcome::Removed, Outcome::Created]);
        assert_eq!(entry_kind(&body), EntryKind::Missing);
        assert!(same_real(&link, &own), "链接改指到留下的 Claude Code 那份");
        let back = undo_delete(&undo.expect("挪进了暂存，给撤销"), None);
        assert_eq!(outcomes(&back), vec![Outcome::Created; 2]);
        assert_eq!(entry_kind(&body), EntryKind::Dir);
        assert!(same_real(&link, &body), "撤销后链接指回原来那份");

        // 留通用仓库那份：Claude Code 自己的那一份挪走，原处补一条指向留下那份的链接（issue #422）
        let drop = Skill {
            name: "canvas".into(),
            path: own.clone(),
            description: None,
        };
        let plan =
            crate::skills::plan_keep(&drop, &body, &targets, &crate::copies::Copies::default());
        let (r, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        assert_eq!(outcomes(&r), vec![Outcome::Removed, Outcome::Created]);
        assert!(matches!(entry_kind(&own), EntryKind::Symlink(_)));
        assert!(same_real(&own, &body), "Claude Code 改用通用仓库那份");
        assert!(same_real(&link, &body), "指向通用仓库的链接不动");
        let back = undo_delete(&undo.expect("挪进了暂存，给撤销"), None);
        assert_eq!(outcomes(&back), vec![Outcome::Created, Outcome::Removed]);
        assert_eq!(entry_kind(&own), EntryKind::Dir);
        assert!(own.join("SKILL.md").is_file());
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
    }

    /// issue #422：在 Claude Code 自己那份上「删除原件」，`~/.agents` 里还有同名的一份：
    /// 原处补一条指向 `~/.agents` 那份的链接；撤销拿掉这条链接、原件逐字节放回
    #[test]
    fn deleting_an_agent_own_copy_adopts_the_same_name_elsewhere_and_undo_puts_it_back() {
        let t = TempTree::new();
        let agents = t.dir("home/.agents/skills");
        let kept = t.dir("home/.agents/skills/defuddle");
        std::fs::write(kept.join("SKILL.md"), "kept\n").unwrap();
        let claude = t.dir("home/.claude/skills");
        let own = t.dir("home/.claude/skills/defuddle");
        std::fs::write(own.join("SKILL.md"), "mine\n").unwrap();
        t.dir("home/.claude/skills/defuddle/scripts");
        std::fs::write(own.join("scripts/run.sh"), "echo mine\n").unwrap();
        let hold_root = t.dir("app/held");
        let sources = vec![
            source_at(&agents, &["defuddle"]),
            source_at(&claude, &["defuddle"]),
        ];
        let targets = vec![target_at("claude-code", &claude)];
        let plan = crate::skills::plan_delete_source(
            &sources[1].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );

        let (r, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        assert_eq!(outcomes(&r), vec![Outcome::Removed, Outcome::Created]);
        assert!(matches!(entry_kind(&own), EntryKind::Symlink(_)));
        assert!(same_real(&own, &kept), "Claude Code 改用 ~/.agents 那份");
        assert_eq!(
            std::fs::read_to_string(kept.join("SKILL.md")).unwrap(),
            "kept\n"
        );

        let back = undo_delete(&undo.expect("挪进了暂存，给撤销"), None);
        assert_eq!(outcomes(&back), vec![Outcome::Created, Outcome::Removed]);
        assert_eq!(entry_kind(&own), EntryKind::Dir, "补的链接拿掉、原件放回");
        assert_eq!(
            std::fs::read_to_string(own.join("SKILL.md")).unwrap(),
            "mine\n"
        );
        assert_eq!(
            std::fs::read_to_string(own.join("scripts/run.sh")).unwrap(),
            "echo mine\n"
        );
        assert_eq!(entry_kind(&kept), EntryKind::Dir, "留下的那份不动");
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
    }

    /// issue #422：补的链接被用户换掉了，撤销不动它、原件也不放回（原处被占），如实上报
    #[test]
    fn undo_leaves_an_adopted_link_the_user_changed() {
        let t = TempTree::new();
        let agents = t.dir("home/.agents/skills");
        let kept = t.skill("home/.agents/skills/defuddle");
        let claude = t.dir("home/.claude/skills");
        let own = t.skill("home/.claude/skills/defuddle");
        let elsewhere = t.skill("elsewhere/defuddle");
        let hold_root = t.dir("app/held");
        let sources = [
            source_at(&agents, &["defuddle"]),
            source_at(&claude, &["defuddle"]),
        ];
        let targets = vec![target_at("claude-code", &claude)];
        let plan = crate::skills::plan_keep(
            &sources[1].skills[0],
            &kept,
            &targets,
            &crate::copies::Copies::default(),
        );
        let (_, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        let undo = undo.expect("有撤销");
        std::fs::remove_file(&own).unwrap();
        t.link(&own, &elsewhere);

        let back = undo_delete(&undo, None);
        assert!(back
            .entries
            .iter()
            .all(|e| matches!(e.outcome, Outcome::Failed(_))));
        assert!(same_real(&own, &elsewhere), "用户换上的链接不动");
        assert_eq!(entry_kind(&undo.held), EntryKind::Dir, "暂存的原件留着");
    }

    /// 改指过的链接撤销时指回原来那一份；之后又被改过的不动、如实上报
    #[test]
    fn undo_points_relinked_links_back_and_leaves_changed_ones() {
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/twin");
        t.file(&body, "SKILL.md");
        let other = t.dir("other");
        let kept = t.dir("other/twin");
        let hold_root = t.dir("app/held");
        let claude = t.dir("home/.claude/skills");
        let codex = t.dir("home/.codex/skills");
        t.link(&claude.join("twin"), &body);
        t.link(&codex.join("twin"), &body);
        let sources = vec![source_at(&store, &["twin"]), source_at(&other, &["twin"])];
        let targets = vec![
            target_at("claude-code", &claude),
            target_at("codex", &codex),
        ];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );
        let (_, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        let undo = undo.expect("有撤销");
        assert!(
            same_real(&claude.join("twin"), &kept),
            "删的时候改指到留下的那份"
        );
        // 用户之后手动把 Codex 那条换成了真实目录
        std::fs::remove_file(codex.join("twin")).unwrap();
        t.dir("home/.codex/skills/twin");

        let back = undo_delete(&undo, None);
        assert_eq!(
            outcomes(&back)[..2],
            [Outcome::Created, Outcome::Created],
            "原件放回、Claude Code 那条指回去"
        );
        assert!(matches!(outcomes(&back)[2], Outcome::Failed(_)));
        assert!(same_real(&claude.join("twin"), &body));
        assert_eq!(
            entry_kind(&codex.join("twin")),
            EntryKind::Dir,
            "改过的不动"
        );
    }

    /// 原处之后又放了同名的东西：原件不放回、链接一律不动，如实上报
    #[test]
    fn undo_refuses_when_the_original_spot_is_taken() {
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/taken");
        let hold_root = t.dir("app/held");
        let claude = t.dir("home/.claude/skills");
        t.link(&claude.join("taken"), &body);
        let sources = vec![source_at(&store, &["taken"])];
        let targets = vec![target_at("claude-code", &claude)];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );
        let (_, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        let undo = undo.expect("有撤销");
        t.dir("store/taken");

        let back = undo_delete(&undo, None);
        assert!(back
            .entries
            .iter()
            .all(|e| matches!(e.outcome, Outcome::Failed(_))));
        assert_eq!(entry_kind(&claude.join("taken")), EntryKind::Missing);
        assert_eq!(
            entry_kind(&undo.held),
            EntryKind::Dir,
            "暂存的原件留着，没丢"
        );
    }

    /// 撤销机会过去：暂存的原件移进废纸篓，暂存格删掉。走替身废纸篓：真的系统废纸篓经访达移，
    /// 并行跑整套测试时暂存格偶尔删不掉（2026-10-05 `make test` 六次挂三次），也不该往用户废纸篓里塞东西
    #[test]
    fn release_held_moves_held_bodies_to_the_trash() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        let item = t.dir("app/held/123/pdf");
        t.file(&item, "SKILL.md");
        let bin = FakeBin::new(&t);
        assert!(release_held_with(&hold_root, &|p| bin.trash(p)).is_empty());
        assert_eq!(bin.from(), vec![item]);
        assert!(bin.bin.join("1/SKILL.md").is_file(), "内容整份进了废纸篓");
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
        // 暂存目录不存在：什么都不做（读不到目录就返回，碰不到废纸篓）
        assert!(release_held(&t.root().join("nope")).is_empty());
    }

    /// 访达从暂存格移走原件时偶尔在格里留下 `.DS_Store`：它不是原件，不交给废纸篓、不算失败，
    /// 暂存格照样删掉；以前积下的、只剩原处记录和 `.DS_Store` 的格子，下次收尾一并删掉
    #[test]
    fn release_held_drops_slots_finder_left_a_ds_store_in() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        // 旧版本留下的暂存格没有原处记录：从暂存格直接移，访达就在这一格里留下 .DS_Store
        let item = t.dir("app/held/2/pdf");
        t.file(&item, "SKILL.md");
        let leftover = t.dir("app/held/1");
        t.file(&leftover, ".sophia-origin");
        t.file(&leftover, ".DS_Store");
        let bin = FakeBin::new(&t);
        let finder = |p: &Path| {
            bin.trash(p)?;
            std::fs::write(p.parent().unwrap().join(".DS_Store"), "")
        };
        assert!(release_held_with(&hold_root, &finder).is_empty());
        assert_eq!(bin.from(), vec![item], ".DS_Store 不交给废纸篓");
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
    }

    /// 替身废纸篓：记下每次从哪里移、把东西挪进 `bin/<序号>`，不碰系统废纸篓。
    /// `fail` 为真时什么都不动、只报错（模拟访达拒绝）
    struct FakeBin {
        bin: PathBuf,
        from: std::cell::RefCell<Vec<PathBuf>>,
        fail: bool,
    }

    impl FakeBin {
        fn new(t: &TempTree) -> Self {
            FakeBin {
                bin: t.dir("bin"),
                from: Default::default(),
                fail: false,
            }
        }

        fn trash(&self, path: &Path) -> io::Result<()> {
            self.from.borrow_mut().push(path.to_path_buf());
            if self.fail {
                return Err(io::Error::other("访达拒绝"));
            }
            let n = self.from.borrow().len();
            std::fs::rename(path, self.bin.join(n.to_string()))
        }

        fn from(&self) -> Vec<PathBuf> {
            self.from.borrow().clone()
        }
    }

    /// 删原件：原件挪进暂存格，撤销机会过去后先放回原处、再从原处移进废纸篓——
    /// 访达「放回原处」记的是移进那一刻的位置（2026-09-30 真机：从暂存格移，放回时暂存格已经没了）
    #[test]
    fn release_held_trashes_from_the_original_spot() {
        let t = TempTree::new();
        let store = t.dir("home/.agents/skills");
        let body = t.dir("home/.agents/skills/gone");
        t.file(&body, "SKILL.md");
        let hold_root = t.dir("app/held");
        let claude = t.dir("home/.claude/skills");
        t.link(&claude.join("gone"), &body);
        let sources = vec![source_at(&store, &["gone"])];
        let targets = vec![target_at("claude-code", &claude)];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );
        let (_, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        let undo = undo.expect("有撤销");
        assert_eq!(entry_kind(&body), EntryKind::Missing);
        assert_eq!(entry_kind(&undo.held), EntryKind::Dir);

        let bin = FakeBin::new(&t);
        assert!(release_held_with(&hold_root, &|p| bin.trash(p)).is_empty());
        assert_eq!(bin.from(), vec![body.clone()], "从原处移进废纸篓");
        assert_eq!(entry_kind(&body), EntryKind::Missing, "原处没留下东西");
        assert!(bin.bin.join("1/SKILL.md").is_file(), "内容整份进了废纸篓");
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
        assert_eq!(entry_kind(&claude.join("gone")), EntryKind::Missing);
    }

    /// 删一个原件、照原样删出暂存：给 `release_items` 的测试用
    fn held_delete(t: &TempTree, hold_root: &Path, name: &str) -> (PathBuf, DeleteUndo) {
        let store = t.dir("home/.agents/skills");
        let body = t.dir(&format!("home/.agents/skills/{name}"));
        t.file(&body, "SKILL.md");
        let sources = vec![source_at(&store, &[name])];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &[],
            &crate::copies::Copies::default(),
        );
        let (_, undo) = delete_source_holding(&plan, Some(hold_root), None);
        (body, undo.expect("挪进了暂存，给撤销"))
    }

    /// 提示条消失（#509）：只收这一次撤销暂存的那份，先放回原处再移进废纸篓；
    /// 另一次撤销（它那一窗可能还在）暂存的原样留着、照旧撤得回来
    #[test]
    fn release_items_takes_only_this_undo_and_trashes_from_the_original_spot() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        let (gone, first) = held_delete(&t, &hold_root, "gone");
        let (kept, second) = held_delete(&t, &hold_root, "kept");
        let bin = FakeBin::new(&t);
        let items = first.held_items();
        assert_eq!(items, vec![first.held.clone()]);
        assert!(release_items_with(&hold_root, &items, &|p| bin.trash(p)).is_empty());
        assert_eq!(bin.from(), vec![gone.clone()], "从原处移进废纸篓");
        assert!(bin.bin.join("1/SKILL.md").is_file());
        assert_eq!(entry_kind(&gone), EntryKind::Missing, "原处没留下东西");
        assert_eq!(entry_kind(&first.held), EntryKind::Missing);
        assert_eq!(
            std::fs::read_dir(&hold_root).unwrap().count(),
            1,
            "这一次的暂存格删掉，另一次的留着"
        );
        assert_eq!(entry_kind(&second.held), EntryKind::Dir);
        let back = undo_delete(&second, None);
        assert_eq!(outcomes(&back), vec![Outcome::Created]);
        assert!(kept.join("SKILL.md").is_file(), "另一次照旧撤得回来");
        // 收过的再收一次：已经不在，什么都不做
        assert!(release_items_with(&hold_root, &items, &|p| bin.trash(p)).is_empty());
        assert_eq!(bin.from().len(), 1);
    }

    /// 副本旁边暂存的那份（`.sophia-held-<时间戳>-<名字>`）同样先放回原处再移；
    /// 不在暂存处、也不是暂存名的路径（挪进通用仓库的原件）不碰
    #[test]
    fn release_items_takes_copies_held_beside_and_leaves_other_paths() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        let held_copy = t.dir("home/.codex/skills/.sophia-held-17-pdf");
        t.file(&held_copy, "SKILL.md");
        let moved = t.dir("home/.agents/skills/docx");
        let bin = FakeBin::new(&t);
        let items = vec![held_copy.clone(), moved.clone()];
        assert!(release_items_with(&hold_root, &items, &|p| bin.trash(p)).is_empty());
        assert_eq!(bin.from(), vec![t.root().join("home/.codex/skills/pdf")]);
        assert_eq!(entry_kind(&held_copy), EntryKind::Missing);
        assert_eq!(
            entry_kind(&moved),
            EntryKind::Dir,
            "挪去的那份是用户的，不收"
        );
    }

    /// 退出 Sophia（#509）：撤销机会全部结束，暂存处整个收尾——删原件的、更新换下的旧版都移进废纸篓，
    /// 原处空着的先放回原处
    #[test]
    fn release_held_on_exit_takes_every_live_undo() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        let (gone, deleted) = held_delete(&t, &hold_root, "gone");
        let old = t.dir("home/.agents/skills/pdf");
        t.file(&old, "v1");
        let held_old = hold(&old, &hold_root).unwrap();
        t.file(&t.dir("home/.agents/skills/pdf"), "v2");
        let bin = FakeBin::new(&t);
        assert!(release_held_with(&hold_root, &|p| bin.trash(p)).is_empty());
        let from = bin.from();
        assert_eq!(from.len(), 2);
        assert!(from.contains(&gone), "删原件的从原处移 {from:?}");
        assert!(
            from.contains(&held_old),
            "旧版原处被新版占着，从暂存格移 {from:?}"
        );
        assert_eq!(entry_kind(&deleted.held), EntryKind::Missing);
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
    }

    /// 装 skill 撤销与更新走同一个 `hold`：旧版的原处已被新版占着时不覆盖，从暂存格直接移；
    /// 原处空着的（撤销掉的新装）照样先放回原处
    #[test]
    fn release_held_never_overwrites_a_taken_original_spot() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        let old = t.dir("home/.agents/skills/pdf");
        t.file(&old, "v1");
        let held_old = hold(&old, &hold_root).unwrap();
        let fresh = t.dir("home/.agents/skills/pdf");
        t.file(&fresh, "v2");
        let undone = t.dir("home/.agents/skills/docx");
        let held_undone = hold(&undone, &hold_root).unwrap();

        let bin = FakeBin::new(&t);
        assert!(release_held_with(&hold_root, &|p| bin.trash(p)).is_empty());
        let from = bin.from();
        assert_eq!(from.len(), 2);
        assert!(from.contains(&held_old), "原处被占：从暂存格移 {from:?}");
        assert!(from.contains(&undone), "原处空着：从原处移 {from:?}");
        assert!(fresh.join("v2").is_file(), "占着原处的新版原样留着");
        assert_eq!(entry_kind(&fresh.join("v1")), EntryKind::Missing);
        assert_eq!(entry_kind(&held_undone), EntryKind::Missing);
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
    }

    /// 原处的上一级目录没了、原处在应用包里、原处是一条软链（哪怕是断链）、旧版本留下的没有原处记录：
    /// 都不放回原处（不建目录、不往应用包里写、不顺着软链），从暂存格直接移
    #[test]
    fn release_held_trashes_from_the_slot_when_the_original_spot_is_unusable() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        let orphan = t.dir("gone/skills/a");
        let held_orphan = hold(&orphan, &hold_root).unwrap();
        std::fs::remove_dir(t.root().join("gone/skills")).unwrap();
        let in_app = t.dir("Tool.app/Contents/skills/b");
        let held_in_app = hold(&in_app, &hold_root).unwrap();
        let linked = t.dir("home/skills/c");
        let held_linked = hold(&linked, &hold_root).unwrap();
        t.link(&linked, &t.root().join("nowhere"));
        let legacy = t.dir("app/held/1/d");

        let bin = FakeBin::new(&t);
        assert!(release_held_with(&hold_root, &|p| bin.trash(p)).is_empty());
        let mut from = bin.from();
        from.sort();
        let mut want = vec![held_orphan, held_in_app, held_linked, legacy];
        want.sort();
        assert_eq!(from, want);
        assert_eq!(
            entry_kind(&t.root().join("gone/skills")),
            EntryKind::Missing
        );
        assert_eq!(entry_kind(&in_app), EntryKind::Missing);
        assert!(matches!(entry_kind(&linked), EntryKind::Symlink(_)));
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
    }

    /// 放回原处之后移不进废纸篓：挪回暂存格（原处记录也留着），不让删掉的东西悄悄回到原处；
    /// 下次收尾照样从原处移
    #[test]
    fn release_held_moves_back_into_the_slot_when_trashing_fails() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        let body = t.dir("home/.agents/skills/stuck");
        t.file(&body, "SKILL.md");
        let held = hold(&body, &hold_root).unwrap();

        let mut bin = FakeBin::new(&t);
        bin.fail = true;
        let failed = release_held_with(&hold_root, &|p| bin.trash(p));
        assert_eq!(failed.len(), 1);
        assert_eq!(failed[0].0, held);
        assert_eq!(bin.from(), vec![body.clone()]);
        assert_eq!(entry_kind(&body), EntryKind::Missing, "没回到原处");
        assert!(held.join("SKILL.md").is_file(), "还在暂存格里");

        bin.fail = false;
        assert!(release_held_with(&hold_root, &|p| bin.trash(p)).is_empty());
        assert_eq!(bin.from().last(), Some(&body));
        assert_eq!(std::fs::read_dir(&hold_root).unwrap().count(), 0);
    }

    /// 体检之后链接被换掉（改指到别处、换成真实目录）：删前重校验不过，跳过并如实上报，不误删。
    #[test]
    fn delete_source_skips_links_that_changed_since_the_plan() {
        let t = TempTree::new();
        let store = t.dir("store");
        let body = t.dir("store/sophia-test-changed");
        let elsewhere = t.dir("elsewhere/sophia-test-changed");
        let claude = t.dir("home/.claude/skills");
        let codex = t.dir("home/.codex/skills");
        let moved = claude.join("sophia-test-changed");
        let replaced = codex.join("sophia-test-changed");
        t.link(&moved, &body);
        t.link(&replaced, &body);

        let sources = vec![source_at(&store, &["sophia-test-changed"])];
        let targets = vec![
            target_at("claude-code", &claude),
            target_at("codex", &codex),
        ];
        let plan = crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &targets,
            &crate::copies::Copies::default(),
        );
        assert_eq!(plan.affected.len(), 2);
        std::fs::remove_file(&moved).unwrap();
        t.link(&moved, &elsewhere);
        std::fs::remove_file(&replaced).unwrap();
        std::fs::create_dir(&replaced).unwrap();

        let bin = FakeBin::new(&t);
        let r = delete_source_holding_with(&plan, None, None, &|p| bin.trash(p)).0;
        assert_eq!(bin.from(), vec![body.clone()], "原件交给了废纸篓");
        assert_eq!(r.entries[0].outcome, Outcome::Removed);
        for entry in &r.entries[1..] {
            assert_eq!(
                entry.outcome,
                Outcome::Failed("不再是指向该原件的软链接，已跳过".into())
            );
        }
        assert!(same_real(&moved, &elsewhere));
        assert_eq!(entry_kind(&replaced), EntryKind::Dir);
    }

    #[test]
    fn broken_links_kept_unless_clean_requested_and_recheck_before_delete() {
        let t = TempTree::new();
        let src = t.dir("src");
        let dst = t.dir("dst");
        let gone = dst.join("gone.md");
        t.link(&gone, &src.join("gone.md"));
        let broken = || action(ActionKind::BrokenLink, &src.join("gone.md"), &gone);
        let kept = execute(&[broken()], false, LinkStyle::Absolute, None);
        assert_eq!(outcomes(&kept), vec![Outcome::Skipped]);
        assert!(matches!(entry_kind(&gone), EntryKind::Symlink(_)));
        std::fs::remove_file(&gone).unwrap();
        std::fs::write(&gone, "real").unwrap();
        let guarded = execute(&[broken()], true, LinkStyle::Absolute, None);
        assert_eq!(
            outcomes(&guarded),
            vec![Outcome::Failed("不再是软链接，已跳过".into())]
        );
        assert_eq!(std::fs::read_to_string(&gone).unwrap(), "real");
        std::fs::remove_file(&gone).unwrap();
        t.link(&gone, &src.join("gone.md"));
        let cleaned = execute(&[broken()], true, LinkStyle::Absolute, None);
        assert_eq!(outcomes(&cleaned), vec![Outcome::Removed]);
        assert_eq!(entry_kind(&gone), EntryKind::Missing);
    }

    // ===== #550：撤销 / 回滚按 `read_link` 原文建回 =====

    /// `home/.claude` 是指向更深一层目录（`dotfiles/sub/claude`）的软链接：链接所在目录的真实位置比字面位置深一级，
    /// 按真实位置算出的相对链接（`create_link` 的 Relative）字面拼回去会多爬一级。返回字面的 `home/.claude/skills`
    #[cfg(unix)]
    fn deeper_claude(t: &TempTree) -> PathBuf {
        t.dir("dotfiles/sub/claude/skills");
        t.link(
            &t.root().join("home/.claude"),
            &t.root().join("dotfiles/sub/claude"),
        );
        t.root().join("home/.claude/skills")
    }

    #[cfg(unix)]
    fn plan_for(store: &Path, others: &[&Path], name: &str, claude: &Path) -> DeleteSourcePlan {
        let mut sources = vec![source_at(store, &[name])];
        sources.extend(others.iter().map(|o| source_at(o, &[name])));
        crate::skills::plan_delete_source(
            &sources[0].skills[0].clone(),
            &sources,
            &[target_at("claude-code", claude)],
            &crate::copies::Copies::default(),
        )
    }

    /// 清掉的相对链接：撤销后 `read_link` 与删之前一字不差，仍指着原件
    #[cfg(unix)]
    #[test]
    fn undo_rebuilds_a_cleared_link_from_its_raw_text_under_a_deeper_symlinked_dir() {
        let t = TempTree::new();
        let store = t.dir("home/.agents/skills");
        let body = t.dir("home/.agents/skills/foo");
        t.file(&body, "SKILL.md");
        let hold_root = t.dir("app/held");
        let claude = deeper_claude(&t);
        let link = claude.join("foo");
        create_link(&body, &link, LinkStyle::Relative).unwrap();
        let raw = std::fs::read_link(&link).unwrap();
        assert_eq!(raw, Path::new("../../../../home/.agents/skills/foo"));
        let plan = plan_for(&store, &[], "foo", &claude);

        let (r, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        assert_eq!(outcomes(&r), vec![Outcome::Removed; 2]);
        let back = undo_delete(&undo.expect("有撤销"), None);
        assert_eq!(outcomes(&back), vec![Outcome::Created; 2]);
        assert_eq!(std::fs::read_link(&link).unwrap(), raw);
        assert!(same_real(&link, &body));
    }

    /// 改指过的相对链接（改指时按全局写成绝对）：撤销后回到删之前的原文
    #[cfg(unix)]
    #[test]
    fn undo_points_a_relinked_link_back_with_its_raw_text_under_a_deeper_symlinked_dir() {
        let t = TempTree::new();
        let store = t.dir("home/.agents/skills");
        let body = t.dir("home/.agents/skills/foo");
        t.file(&body, "SKILL.md");
        let other = t.dir("other");
        let kept = t.dir("other/foo");
        let hold_root = t.dir("app/held");
        let claude = deeper_claude(&t);
        let link = claude.join("foo");
        create_link(&body, &link, LinkStyle::Relative).unwrap();
        let raw = std::fs::read_link(&link).unwrap();
        let plan = plan_for(&store, &[&other], "foo", &claude);

        let (_, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        assert!(same_real(&link, &kept), "删的时候改指到留下的那份");
        let back = undo_delete(&undo.expect("有撤销"), None);
        assert_eq!(outcomes(&back), vec![Outcome::Created; 2]);
        assert_eq!(std::fs::read_link(&link).unwrap(), raw);
        assert!(same_real(&link, &body));
    }

    /// 改指时建新的没成：旧链接按原文放回
    #[cfg(unix)]
    #[test]
    fn a_failed_relink_puts_the_old_link_back_with_its_raw_text() {
        let t = TempTree::new();
        let store = t.dir("home/.agents/skills");
        let body = t.dir("home/.agents/skills/foo");
        t.file(&body, "SKILL.md");
        let other = t.dir("other");
        t.dir("other/foo");
        let claude = deeper_claude(&t);
        let link = claude.join("foo");
        create_link(&body, &link, LinkStyle::Relative).unwrap();
        let raw = std::fs::read_link(&link).unwrap();
        let plan = plan_for(&store, &[&other], "foo", &claude);
        let bin = FakeBin::new(&t);

        let (r, _) = delete_source_holding_by(
            &plan,
            None,
            None,
            false,
            &|p| bin.trash(p),
            &|_, _, _| Err(io::Error::other("no link")),
            &rename,
        );
        assert!(matches!(outcomes(&r)[1], Outcome::Failed(_)), "{r:?}");
        assert_eq!(std::fs::read_link(&link).unwrap(), raw);
    }

    /// 改指时建新的没成、放回旧的也没成：报告写放回失败，撤销记录照样记下它，撤销按原文建回
    #[cfg(unix)]
    #[test]
    fn a_relinked_link_that_could_not_be_put_back_is_still_restored_on_undo() {
        use std::os::unix::fs::PermissionsExt;
        let t = TempTree::new();
        let store = t.dir("home/.agents/skills");
        let body = t.dir("home/.agents/skills/foo");
        t.file(&body, "SKILL.md");
        let other = t.dir("other");
        t.dir("other/foo");
        let hold_root = t.dir("app/held");
        let claude = deeper_claude(&t);
        let real_claude = t.root().join("dotfiles/sub/claude/skills");
        let link = claude.join("foo");
        create_link(&body, &link, LinkStyle::Relative).unwrap();
        let raw = std::fs::read_link(&link).unwrap();
        let plan = plan_for(&store, &[&other], "foo", &claude);
        let lock = |mode| {
            std::fs::set_permissions(&real_claude, std::fs::Permissions::from_mode(mode)).unwrap()
        };

        let (r, undo) = delete_source_holding_by(
            &plan,
            Some(&hold_root),
            None,
            false,
            &|_| Err(io::Error::other("no trash")),
            &|_, _, _| {
                // 旧链接已删：这一级改成只读，放回也建不成
                lock(0o555);
                Err(io::Error::other("no link"))
            },
            &rename,
        );
        lock(0o755);
        assert_eq!(entry_kind(&link), EntryKind::Missing);
        assert!(
            r.entries.iter().any(|e| e.action.target_path == link
                && matches!(&e.outcome, Outcome::Failed(why) if why == &crate::t!("skills.sync.linkRestoreFailed"))),
            "{r:?}"
        );
        let back = undo_delete(&undo.expect("有撤销"), None);
        assert_eq!(outcomes(&back), vec![Outcome::Created; 2], "{back:?}");
        assert_eq!(std::fs::read_link(&link).unwrap(), raw);
        assert!(same_real(&link, &body));
    }

    /// 「只从某个 agent 删除」：挪去的那一处原来是用户手写的相对链接 `../../.claude/skills/foo`（被原件顶替）。
    /// 返回计划与那条链接的位置
    #[cfg(unix)]
    fn moving_over_a_handwritten_link(t: &TempTree) -> (DeleteSourcePlan, PathBuf) {
        let body = t.dir("home/.claude/skills/foo");
        t.file(&body, "SKILL.md");
        t.dir("home/.agents/skills");
        let to = t.root().join("home/.agents/skills/foo");
        std::os::unix::fs::symlink("../../.claude/skills/foo", &to).unwrap();
        assert!(same_real(&to, &body));
        let plan = DeleteSourcePlan {
            lost: Vec::new(),
            gained: Vec::new(),
            moved: Vec::new(),
            path: body,
            entries: 1,
            bytes: 0,
            affected: vec![absolute(&to)],
            in_git: None,
            relink_to: Some(to.clone()),
            adopt: None,
            copies: Vec::new(),
            modified: None,
            move_to: Some(to.clone()),
            ask: Some(false),
            link_dests: Default::default(),
            scan_dirs: Vec::new(),
        };
        (plan, to)
    }

    /// 被顶替的那条链接：撤销按原文建回（不按 `affected` 的写法重算成绝对）
    #[cfg(unix)]
    #[test]
    fn undoing_a_move_rebuilds_the_replaced_link_from_its_raw_text() {
        let t = TempTree::new();
        let hold_root = t.dir("app/held");
        let (plan, to) = moving_over_a_handwritten_link(&t);
        let (r, undo) = delete_source_holding(&plan, Some(&hold_root), None);
        assert_eq!(outcomes(&r), vec![Outcome::Removed]);
        assert_eq!(entry_kind(&to), EntryKind::Dir);
        let back = undo_delete(&undo.expect("有撤销"), None);
        assert_eq!(outcomes(&back), vec![Outcome::Created; 2], "{back:?}");
        assert_eq!(
            std::fs::read_link(&to).unwrap(),
            Path::new("../../.claude/skills/foo")
        );
        assert!(same_real(&to, &plan.path));
    }

    /// 挪动没成：被顶替的那条按原文放回
    #[cfg(unix)]
    #[test]
    fn a_failed_move_puts_the_replaced_link_back_with_its_raw_text() {
        let t = TempTree::new();
        let (plan, to) = moving_over_a_handwritten_link(&t);
        let (r, undo) = delete_source_holding_by(
            &plan,
            None,
            None,
            false,
            &|_| Err(io::Error::other("no trash")),
            &create_link,
            &|_, _| Err(io::Error::other("no move")),
        );
        assert!(undo.is_none());
        assert_eq!(r.entries.len(), 1, "{r:?}");
        assert!(matches!(outcomes(&r)[0], Outcome::Failed(_)));
        assert_eq!(
            std::fs::read_link(&to).unwrap(),
            Path::new("../../.claude/skills/foo")
        );
        assert_eq!(entry_kind(&plan.path), EntryKind::Dir);
    }

    /// 挪动没成、被顶替的那条也放不回：报告里另写一条放回失败，不吞
    #[cfg(unix)]
    #[test]
    fn a_replaced_link_that_could_not_be_put_back_is_reported() {
        use std::os::unix::fs::PermissionsExt;
        let t = TempTree::new();
        let (plan, to) = moving_over_a_handwritten_link(&t);
        let store = t.root().join("home/.agents/skills");
        let lock =
            |mode| std::fs::set_permissions(&store, std::fs::Permissions::from_mode(mode)).unwrap();
        let (r, _) = delete_source_holding_by(
            &plan,
            None,
            None,
            false,
            &|_| Err(io::Error::other("no trash")),
            &create_link,
            &|_, _| {
                lock(0o555);
                Err(io::Error::other("no move"))
            },
        );
        lock(0o755);
        assert_eq!(entry_kind(&to), EntryKind::Missing);
        assert_eq!(r.entries.len(), 2, "{r:?}");
        assert_eq!(r.entries[1].action.target_path, to);
        assert_eq!(
            r.entries[1].outcome,
            Outcome::Failed(crate::t!("skills.sync.linkRestoreFailed"))
        );
    }
}
