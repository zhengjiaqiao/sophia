//! 来源订阅：每个位置（全局或某个项目，即域）订阅了哪些来源。
//!
//! 来源是订阅的单位：订阅了的来源，它的**全部** skill 都进这个位置的列表，没链的格是 Missing。
//! 什么算已订阅（`subscribed`）：
//! - 这个位置自己的来源（原件就在这里，`is_own`）：永远算，不进记录，也不能移除；
//! - 订阅记录（`Settings.subscriptions`）里的：来源管理页添加过的，一条都没链也算；
//! - 此刻在这个位置有软链（含整目录链接）或 Sophia 放的副本（`copies`）的：老数据就是这样认订阅的，不用迁移。
//!
//! 老数据在**第一次扫描**时由 `adopt` 写进记录，此后由记录决定成不成行——所以点掉最后一条
//! 软链，这些行也不会从列表里消失。之后别的工具或自动规则在这里新建的软链同样当场记下：
//! 不记的话，点掉它最后一条链时整组行会跟着消失，与「订阅」对不上。
//!
//! 记录每次扫描先由 `tidy` 收拾（#583）：路径里带版本号的换成稳定写法、跟到新版，确实不在了的取消订阅；
//! 所在的磁盘没接上的留着，来源管理页行上说一声（`SubscribedSource.absent_volume`）。
//!
//! 订阅只动记录与软链，不碰原件；执行撤链走 `sync::execute` 的安全路径（删前重校验仍是软链）。
use crate::copies::Copies;
use crate::discovery::folder_label;
use crate::fs::{entry_kind, normalize, real_path, same_real, EntryKind, Presence};
use crate::models::*;
use crate::skills::{
    dir_name, group_domains, links_to, other_reads, project_key, propose_unlinks, read_dirs,
    reads_via_link, remove_auto_link_targets, same_entry, set_auto_link_off, upsert_auto_link,
    whole_link_item, UnlinkScope, GLOBAL_KEY,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};

/// 每个位置订阅了哪些来源：域 key（`global` / `project:<路径>`）→ 来源路径（`normalize` 后）。
/// 某个域的 key 在表里（哪怕集合为空）就说明它已经做过第一次扫描的老数据认领
pub type Subscriptions = BTreeMap<String, BTreeSet<PathBuf>>;

/// 每个生效范围的自动同步往哪几家推（#640）：域 key → 目标 id（`Target.id`，按列的先后）。
/// 没有键＝还没定过（扫描时由 `fix_default_picks` 定成默认）；空＝一家都不推，这个范围的开关全部停用
pub type SyncAgents = BTreeMap<String, Vec<String>>;

/// 来源管理页一行的共同部分
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSummary {
    /// 与 `Source.id` 相同；记录里有、这次没发现的来源用记录的路径
    pub id: String,
    /// 完整路径，给提示框
    pub path: PathBuf,
    /// 来源名。同名来源的区分片段由前端算（`src/originName.ts`，与主视图同一个起名函数），
    /// core 不再给：两处各算一份就会像从前那样写法不一致
    pub label: String,
    /// 来源类别：前端起名时据此判断同名来源能不能按生效范围区分（`originNameParts`）。
    /// 不给时前端只能照路径的形状猜，WeiboAP 的 `agent_…/.internal-plugins/skills` 会被当成项目（#575）。
    /// 记录里有、这次没发现的来源没有
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<SourceKind>,
    /// 主目录写成 `~` 的路径
    pub short_path: String,
    /// 按名排序
    pub skills: Vec<String>,
    pub skill_count: usize,
}

/// 这个位置已订阅的一个来源
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscribedSource {
    #[serde(flatten)]
    pub source: SourceSummary,
    /// 原件就在这个位置里：永远算已订阅，不能移除
    pub own: bool,
    /// 能不能开「以后新出现的自动添加」：外部位置由软链合成，不会有新出现的，规则展开时也跳过它
    pub can_auto_link: bool,
    /// 自动同步在这个位置开着（#638：没被用户在这里关掉就算开着，见 `follow_auto_sync`）
    pub auto_link: bool,
    /// 规则在这个位置的目标 id（`Target.id`）
    pub auto_targets: Vec<String>,
    /// 规则在这个位置最近一次真正加上了链的执行；从没加上过为 `None`（序列化成 `null`）
    pub last_auto: Option<AutoRun>,
    /// 所在的磁盘没接上（`/Volumes/<盘>` 不在）时的盘名：文件夹暂时读不到，行上说一声，不当它不在了（#583）
    pub absent_volume: Option<String>,
}

/// 一个位置的 key 与显示名（MCP 配置文件页的候选「在哪些位置用着」）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainName {
    pub key: String,
    pub label: String,
}

/// 存放位置页一个位置的数据（#638 起没有候选了）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceList {
    /// 这个位置已订阅的来源：自己的在前，其余按名
    pub subscribed: Vec<SubscribedSource>,
    /// 节头「自动同步到」的菜单（#640）：这个范围能选的 agent，按列的先后，各自勾没勾
    pub agents: Vec<SyncAgent>,
}

/// 「自动同步到」菜单里的一家
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncAgent {
    /// 目标 id（`Target.id`）
    pub id: String,
    /// agent 名（`Target.label`）
    pub label: String,
    /// 这个范围以后新出现的 skill 往不往它推
    pub on: bool,
    /// 配置文件页（#646）：勾它时写进 Claude Code 在这个项目里的本地配置（不进 git），菜单里那一项带副行说清。Skills 恒为 false
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub local: bool,
}

/// 移除来源时会撤掉的一条软链
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalLink {
    /// 哪个 skill；None 表示这个 agent 的整个 skill 目录就是指向该来源的一条软链
    pub skill: Option<String>,
    pub target_id: String,
    /// agent 名（`Target.label`）
    pub agent: String,
}

/// 移除来源前给确认框的清单
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRemoval {
    pub source_id: String,
    /// 按目标先后、再按 skill 名；为空表示一条都没链
    pub links: Vec<RemovalLink>,
}

/// 两个路径是否同一处：写法相同，或解析后相同
fn same_place(a: &Path, b: &Path) -> bool {
    normalize(a) == normalize(b) || same_real(a, b)
}

fn domain_targets(targets: &[Target], key: &str) -> Vec<Target> {
    targets
        .iter()
        .filter(|t| crate::skills::domain_key(&t.scope) == key)
        .cloned()
        .collect()
}

/// 来源的原件就在这个位置里：全局＝通用仓库与各 agent 全局目录；项目＝它自己的仓库。
/// 目标目录就是来源本身（如某 agent 的项目目录即是仓库）也算。手动与外部位置从来不是
pub fn is_own(source: &Source, key: &str, d_targets: &[Target]) -> bool {
    let home = match &source.kind {
        SourceKind::Universal | SourceKind::HarnessGlobal { .. } => key == GLOBAL_KEY,
        SourceKind::ProjectStore { project, .. } => project_key(project) == key,
        SourceKind::Manual | SourceKind::External => false,
    };
    // 整目录链接的目标解析后也落在来源上，但它是链接，不是原件
    home || d_targets
        .iter()
        .any(|t| t.linked_whole_to.is_none() && same_real(&t.path, &source.path))
}

/// 记录里写的就是 `normalize` 后的来源路径，先按写法比；对不上再按解析后比（扫描里每个
/// 位置 × 来源都要问一次，canonicalize 是 IO，能省则省）
pub(crate) fn recorded(subs: &Subscriptions, key: &str, source: &Source) -> bool {
    subs.get(key).is_some_and(|set| {
        set.contains(&normalize(&source.path)) || set.iter().any(|p| same_real(p, &source.path))
    })
}

/// 此刻在这个位置的目标里有指向它的软链（逐个 skill，或整目录），或它记录在案的副本。
/// 这一列经它读的别的文件夹里的链接读到它（格子会是「经别处的链接读到」）也算（#487：只显示 Cursor 时，
/// Claude Code 文件夹里指向它的链接让 Cursor 有了它）；那里的同名的是别的东西时不算（三轮审查 B2）
fn linked_here(source: &Source, d_targets: &[Target], copies: &Copies) -> bool {
    d_targets.iter().any(|t| {
        if t.linked_whole_to.as_deref() == Some(source.id.as_str())
            || source.skills.iter().any(|k| links_to(t, k, copies))
        {
            return true;
        }
        let others = other_reads(t);
        source
            .skills
            .iter()
            .any(|k| reads_via_link(source, k, t, &others, copies))
    })
}

/// 来源在这个位置算不算已订阅：自己的 ∪ 记录里的 ∪ 此刻有链（或副本）的（见模块说明）
pub fn subscribed(
    source: &Source,
    key: &str,
    d_targets: &[Target],
    subs: &Subscriptions,
    copies: &Copies,
) -> bool {
    is_own(source, key, d_targets)
        || recorded(subs, key, source)
        || linked_here(source, d_targets, copies)
}

/// 把此刻有链的来源写进各位置的订阅记录；返回是否改动过。
///
/// 某个位置第一次扫描（记录里还没有它的 key）时认领老数据：有软链的来源；全局另认领
/// `legacy_manual`（旧版手动添加的位置，旧版把它们的 skill 全部列在全局）。此后由记录决定，
/// 点掉最后一条软链行也还在。之后新出现的软链照样记下（见模块说明）。自己的来源不进记录
pub fn adopt(
    subs: &mut Subscriptions,
    sources: &[Source],
    targets: &[Target],
    legacy_manual: &[PathBuf],
    copies: &Copies,
) -> bool {
    let mut changed = false;
    for (key, _, d_targets) in group_domains(targets) {
        let first = !subs.contains_key(&key);
        let mut found: Vec<PathBuf> = Vec::new();
        for s in sources {
            if is_own(s, &key, &d_targets) || recorded(subs, &key, s) {
                continue;
            }
            let legacy = first
                && key == GLOBAL_KEY
                && s.kind == SourceKind::Manual
                && legacy_manual.iter().any(|p| same_place(p, &s.path));
            if legacy || linked_here(s, &d_targets, copies) {
                found.push(normalize(&s.path));
            }
        }
        changed |= first || !found.is_empty();
        subs.entry(key).or_default().extend(found);
    }
    changed
}

/// 订阅记录里的一条此刻该是哪一处，只看路径本身（#583）：文件夹在 → 带版本号的那一级换成稳定写法
/// （`Versions/Current`）；确实不在了 → 带版本号的换成接班的那一版，没有接班为 None（该取消订阅）；
/// 所在的磁盘没接上、或读不到（权限）→ 原样，不知道在不在就不动
pub fn record_now(path: &Path) -> Option<PathBuf> {
    match crate::fs::presence(path) {
        Presence::Here => Some(crate::version_dirs::stable(path)),
        Presence::Gone => crate::version_dirs::successor(path),
        Presence::VolumeAbsent(_) | Presence::Unknown => Some(normalize(path)),
    }
}

/// 收拾订阅记录（#583）。每次扫描在认领（`adopt`）之前做，可重复，旧数据也由它收拾：
/// - 按 `record_now` 换成此刻该是的那一处，不在了又没有接班的取消订阅；
/// - 文件夹还在、这个位置已经没有链接指向它，而有链接的另一个来源与它只差一级版本号（链接都挪到新版了，
///   旧版还留在磁盘上）：并进那一个；
/// - 自动加到规则跟着改来源（新版已有规则的并进去）；文件夹不在了、取消订阅的，它的规则一起删掉。
///   并进新版只发生在某个位置，别的位置还记着旧版时规则不动。
///
/// 返回是否改动过
pub fn tidy(
    subs: &mut Subscriptions,
    rules: &mut Vec<AutoLink>,
    sources: &[Source],
    targets: &[Target],
    copies: &Copies,
) -> bool {
    let mut changed = false;
    // 路径本身定的去处，每条路径只问一次
    let mut fate: BTreeMap<PathBuf, Option<PathBuf>> = BTreeMap::new();
    // 规则要跟着改的：旧路径 → 新路径（None：取消订阅）
    let mut moved: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    let domains: BTreeMap<String, Vec<Target>> = group_domains(targets)
        .into_iter()
        .map(|(key, _, d)| (key, d))
        .collect();
    for (key, set) in subs.iter_mut() {
        for old in set.clone() {
            let now = fate
                .entry(old.clone())
                .or_insert_with(|| record_now(&old).map(|p| normalize(&p)))
                .clone();
            let now = match (now, domains.get(key)) {
                (Some(now), Some(d)) if now == old => moved_on(&old, sources, d, copies),
                (now, _) => now,
            };
            if now.as_ref() == Some(&old) {
                continue;
            }
            set.remove(&old);
            set.extend(now.clone());
            moved.push((old, now));
            changed = true;
        }
    }
    let still: BTreeSet<&PathBuf> = subs.values().flatten().collect();
    for (old, now) in moved {
        if still.contains(&old) {
            continue;
        }
        let Some(i) = rules.iter().position(|r| r.source == old) else {
            continue;
        };
        match now {
            Some(now) => {
                let rule = rules.remove(i);
                match rules.iter_mut().find(|r| r.source == now) {
                    Some(kept) => merge_rule(kept, rule),
                    None => rules.push(AutoLink {
                        source: now,
                        ..rule
                    }),
                }
            }
            None => {
                rules.remove(i);
            }
        }
    }
    changed
}

/// 记录里的这个来源在这个位置已经没有链接、而有链接的另一个来源与它只差一级版本号（按解析后的路径比）：
/// 链接都挪到新版了，记录换成那一个；否则原样
fn moved_on(
    old: &Path,
    sources: &[Source],
    d_targets: &[Target],
    copies: &Copies,
) -> Option<PathBuf> {
    let keep = Some(old.to_path_buf());
    let Some(mine) = sources.iter().find(|s| same_place(&s.path, old)) else {
        return keep;
    };
    if linked_here(mine, d_targets, copies) {
        return keep;
    }
    let Some(real) = real_path(old) else {
        return keep;
    };
    sources
        .iter()
        .filter(|s| !same_place(&s.path, old))
        .find(|s| {
            real_path(&s.path).is_some_and(|r| crate::version_dirs::same_lineage(&real, &r))
                && linked_here(s, d_targets, copies)
        })
        .map(|s| normalize(&s.path))
        .or(keep)
}

/// 同一来源有了两条规则（旧版那条改名后撞上新版已有的）：目标并起来，别的以留下的那条为准
fn merge_rule(kept: &mut AutoLink, from: AutoLink) {
    for t in from.targets {
        if !kept.targets.contains(&t) {
            kept.targets.push(t);
        }
    }
    for (t, names) in from.target_excluded {
        kept.target_excluded.entry(t).or_insert(names);
    }
    for (t, names) in from.target_baselines {
        kept.target_baselines.entry(t).or_insert(names);
    }
    for (key, run) in from.last_auto {
        kept.last_auto.entry(key).or_insert(run);
    }
    kept.off.extend(from.off);
}

/// 记录里的全部路径：常规发现找不到的（用户在来源管理页选的文件夹）要靠它读进来
pub fn recorded_dirs(subs: &Subscriptions) -> BTreeSet<PathBuf> {
    subs.values().flatten().cloned().collect()
}

/// 在这个位置订阅用户选的文件夹（存放位置页的 `+ 文件夹`，#638）。与已发现的来源同一处时记那个来源的路径。
/// 加不进来的说原因（给人看的一句）：位置不在了、文件夹不在了、选的是一个 skill 本身、里面一个 skill 都没有
/// （只认带 `SKILL.md` 的子目录）、已经在这个位置里（自己的、订阅过的、有链的）。
/// 加上了返回它的样子（名字、skill 数与订阅后列表里那一行一致），给提示条与高亮那一行。
/// 自动同步不在这里打开：此刻它还不在 `sources` 里，拍不了 baseline（拍成空的，下一次扫描就会把现有的全部补链）；
/// 默认开由之后的扫描补上（`follow_auto_sync`），那时它已经读进来了
pub fn subscribe(
    subs: &mut Subscriptions,
    key: &str,
    path: &Path,
    sources: &[Source],
    targets: &[Target],
    copies: &Copies,
    home: &Path,
) -> Result<SourceSummary, String> {
    let d_targets = domain_targets(targets, key);
    if d_targets.is_empty() {
        return Err(crate::t!("sources.error.placeGone"));
    }
    let already = || {
        crate::t!(
            "sources.add.already",
            place = domain_label(key, &domain_names(targets))
        )
    };
    let (record, shown) = match sources.iter().find(|s| same_place(&s.path, path)) {
        Some(s) if subscribed(s, key, &d_targets, subs, copies) => return Err(already()),
        Some(s) => (normalize(&s.path), summary(s, home)),
        None => {
            // 判断"目录是否存在"要跟随软链：选的文件夹本身可以是软链
            if !path.is_dir() {
                return Err(crate::t!("sources.error.folderGone"));
            }
            if path.join("SKILL.md").is_file() {
                return Err(crate::t!("sources.error.isSkill"));
            }
            let dir = path.to_path_buf();
            match crate::discovery::subscribed_sources(std::iter::once(&dir), sources).first() {
                Some(s) => (normalize(path), summary(s, home)),
                None => return Err(crate::t!("sources.add.folderWithoutSkills")),
            }
        }
    };
    if shown.skill_count == 0 {
        return Err(crate::t!("sources.add.folderWithoutSkills"));
    }
    if subs
        .get(key)
        .is_some_and(|set| set.iter().any(|p| same_place(p, &record)))
    {
        return Err(already());
    }
    subs.entry(key.to_string()).or_default().insert(record);
    Ok(shown)
}

/// 这个范围能选的 agent（「自动同步到」菜单里列的，#640）：用户级是 Skills 页显示着的全部（目录还没有的，第一次补链时
/// 建出来）；项目里只算已经有自己 skill 文件夹的那几家，不替它新建（#638）
pub fn scope_agents(d_targets: &[Target]) -> Vec<&Target> {
    d_targets
        .iter()
        .filter(|t| match t.scope {
            TargetScope::Global { .. } => true,
            TargetScope::Project { .. } => t.exists,
        })
        .collect()
}

/// 自动同步此刻往这个范围的哪几家推（#640）：勾选的与能选的取交集，按列的先后；还没定过时是默认（能选的全部）。
/// 项目里勾着、文件夹此刻不在的那家不算，文件夹回来时又算上
pub fn sync_targets(picks: &SyncAgents, key: &str, d_targets: &[Target]) -> Vec<String> {
    let options = scope_agents(d_targets);
    match picks.get(key) {
        Some(ids) => options
            .into_iter()
            .filter(|t| ids.contains(&t.id))
            .map(|t| t.id.clone())
            .collect(),
        None => options.into_iter().map(|t| t.id.clone()).collect(),
    }
}

/// 目标 id 属于哪个范围（域 key）：项目里的是 `project:<路径>::<agent>`，其余是用户级。
/// 只看 id 本身，不看它这次在不在发现结果里（隐藏的项目、没接上的盘上的项目、没显示的 agent 也认得出）
pub(crate) fn id_domain(id: &str) -> &str {
    match (id.starts_with("project:"), id.rfind("::")) {
        (true, Some(at)) => &id[..at],
        _ => GLOBAL_KEY,
    }
}

/// 一个范围第一次有勾选时取什么（#640）：规则里已经有属于这个范围的目标（升级上来的旧规则——#640 之后每个出现过的范围
/// 都已记下勾选，没有勾选又有目标的只有它们），就是用户原来选过的那几家，按列的先后、没显示的那几家排在后面；
/// 一个都没有就是默认：能选的全部（`scope_agents`）。按 id 认范围，不管升级那一刻这个项目、这家 agent 显不显示
fn initial_picks(key: &str, d_targets: &[Target], rules: &[AutoLink]) -> Vec<String> {
    let mut chosen: Vec<String> = Vec::new();
    for t in rules.iter().flat_map(|r| &r.targets) {
        if id_domain(t) == key && !chosen.contains(t) {
            chosen.push(t.clone());
        }
    }
    if chosen.is_empty() {
        return scope_agents(d_targets)
            .into_iter()
            .map(|t| t.id.clone())
            .collect();
    }
    let order = |id: &String| {
        d_targets
            .iter()
            .position(|t| &t.id == id)
            .unwrap_or(usize::MAX)
    };
    chosen.sort_by_key(order);
    chosen
}

/// 还没定过的范围定下勾选并记下（#640，每次扫描）：见 `initial_picks`——升级上来的取旧规则里选过的，其余按默认。
/// 记下之后再新装的 agent 不自动加进来，菜单里出现、不勾。项目里一家 skill 文件夹都还没有（又没有旧规则）时不定：
/// 第一个出现的文件夹就是它的默认。只定这次看得到的范围；隐藏着的项目再出现时照样先看旧规则。返回是否改动过
pub fn fix_default_picks(picks: &mut SyncAgents, rules: &[AutoLink], targets: &[Target]) -> bool {
    let mut changed = false;
    for (key, _, d_targets) in group_domains(targets) {
        if picks.contains_key(&key) {
            continue;
        }
        let ids = initial_picks(&key, &d_targets, rules);
        if !ids.is_empty() {
            picks.insert(key, ids);
            changed = true;
        }
    }
    changed
}

/// 自动同步默认开（#638）：每次扫描在认领之后做。已订阅、没被用户在这个位置关掉的文件夹，规则的目标补成
/// 这个范围勾选的 agent（`sync_targets`，#640）：新加进去的目标只管从此刻起新出现的（`upsert_auto_link`
/// 按此刻磁盘上的内容拍 baseline），所以升级、勾上一家、项目里新有了 skill 文件夹都不补链现有的。
/// 规则里属于这个范围、却不在勾选里的目标拿掉（只是以后不再往它推）：取消勾一家由 `set_sync_agent` 当场拿掉，
/// 这里兜住别的来路（升级时没显示、后来又显示的 agent 等），保证菜单里勾着的就是实际同步的。
///
/// - 还空着的文件夹（扫描不产出空文件夹）也先开上：用户级各 agent 的文件夹与它们读的文件夹、项目的
///   `.agents/skills`、订阅记录里的路径——也就是扫描会把它当来源的那些。等它有了第一个 skill 才建规则，
///   拍的 baseline 正好把这第一个包进去，它就永远不会被同步。
/// - 项目里此刻不在的目标从规则里拿掉（文件夹被删、切到没有它的分支）：回来时由上一条重新加进来、按那一刻的
///   内容拍 baseline，不把它不在期间、以及跟着它一起被删掉的那些补建回去。
///
/// 这次没扫到、磁盘上也不在的文件夹（磁盘没接上等）不动；外部位置看不到以后新出现的，不开。返回是否改动过
pub fn follow_auto_sync(
    rules: &mut Vec<AutoLink>,
    subs: &Subscriptions,
    picks: &SyncAgents,
    sources: &[Source],
    targets: &[Target],
    copies: &Copies,
) -> bool {
    let mut changed = false;
    for (key, _, d_targets) in group_domains(targets) {
        let absent: Vec<String> = d_targets
            .iter()
            .filter(|t| matches!(t.scope, TargetScope::Project { .. }) && !t.exists)
            .map(|t| t.id.clone())
            .collect();
        if !absent.is_empty() {
            let holding: Vec<PathBuf> = rules
                .iter()
                .filter(|r| r.targets.iter().any(|t| absent.contains(t)))
                .map(|r| r.source.clone())
                .collect();
            for source in holding {
                remove_auto_link_targets(rules, &source, &absent);
                changed = true;
            }
        }
        // 规则里属于这个范围的目标不超出勾选（#640）：没勾的那家只是以后不再往它推，已建的链接、排除名单不动。
        // 勾着、此刻没显示的那家留着：重新显示时菜单里勾着，也接着同步
        if let Some(picked) = picks.get(&key) {
            let stray: Vec<(PathBuf, Vec<String>)> = rules
                .iter()
                .filter_map(|r| {
                    let ids: Vec<String> = r
                        .targets
                        .iter()
                        .filter(|t| id_domain(t) == key && !picked.contains(t))
                        .cloned()
                        .collect();
                    (!ids.is_empty()).then(|| (r.source.clone(), ids))
                })
                .collect();
            for (source, ids) in stray {
                remove_auto_link_targets(rules, &source, &ids);
                changed = true;
            }
        }
        let want = sync_targets(picks, &key, &d_targets);
        if want.is_empty() {
            continue;
        }
        let mut paths: Vec<PathBuf> = sources
            .iter()
            .filter(|s| {
                s.kind != SourceKind::External && subscribed(s, &key, &d_targets, subs, copies)
            })
            .map(|s| normalize(&s.path))
            .collect();
        for dir in empty_candidates(&key, &d_targets, subs) {
            let empty = !matches!(entry_kind(&dir), EntryKind::Symlink(_))
                && dir.is_dir()
                && !d_targets
                    .iter()
                    .any(|t| t.linked_whole_to.is_some() && same_place(&t.path, &dir))
                && !sources.iter().any(|s| same_place(&s.path, &dir));
            if empty && !paths.iter().any(|p| same_place(p, &dir)) {
                paths.push(dir);
            }
        }
        for path in paths {
            let rule = rules.iter().find(|r| r.source == path);
            if rule.is_some_and(|r| r.off.contains(&key)) {
                continue;
            }
            let missing: Vec<String> = want
                .iter()
                .filter(|t| !rule.is_some_and(|r| r.targets.contains(t)))
                .cloned()
                .collect();
            if missing.is_empty() {
                continue;
            }
            upsert_auto_link(rules, sources, &path, &missing);
            changed = true;
        }
    }
    changed
}

/// 节头「自动同步到」菜单里勾上 / 取消一家（#640），改的是整个范围。勾上：这个范围开着的文件夹都补上它，
/// 只管从此刻起新出现的（同 `follow_auto_sync`，按此刻的内容拍 baseline）；取消：只是以后不再往它推——从规则里拿掉，
/// 已建的链接、各文件夹的开 / 关、手动撤过的排除名单都不动。还没定过的范围先按默认定下再改
#[allow(clippy::too_many_arguments)]
pub fn set_sync_agent(
    picks: &mut SyncAgents,
    rules: &mut Vec<AutoLink>,
    subs: &Subscriptions,
    key: &str,
    target_id: &str,
    on: bool,
    sources: &[Source],
    targets: &[Target],
    copies: &Copies,
) -> Result<(), String> {
    let d_targets = domain_targets(targets, key);
    if d_targets.is_empty() {
        return Err(crate::t!("sources.error.placeGone"));
    }
    let options = scope_agents(&d_targets);
    if on && !options.iter().any(|t| t.id == target_id) {
        return Err(crate::t!("sources.error.agentGone"));
    }
    let now = picks
        .entry(key.to_string())
        .or_insert_with(|| initial_picks(key, &d_targets, rules));
    if on {
        if !now.iter().any(|id| id == target_id) {
            now.push(target_id.to_string());
        }
        // 按列的先后，节头框里的名字与菜单同一个次序
        let order: Vec<&str> = d_targets.iter().map(|t| t.id.as_str()).collect();
        now.sort_by_key(|id| order.iter().position(|o| o == id).unwrap_or(usize::MAX));
        follow_auto_sync(rules, subs, picks, sources, &d_targets, copies);
        return Ok(());
    }
    now.retain(|id| id != target_id);
    let holding: Vec<PathBuf> = rules
        .iter()
        .filter(|r| r.targets.iter().any(|t| t == target_id))
        .map(|r| r.source.clone())
        .collect();
    for source in holding {
        remove_auto_link_targets(rules, &source, &[target_id.to_string()]);
    }
    Ok(())
}

/// 扫描会当来源的那些文件夹（不论此刻空不空）：用户级是各 agent 的文件夹与它们读的文件夹（通用仓库在其中），
/// 项目里是它的 `.agents/skills`；再加上这个位置订阅记录里的路径
fn empty_candidates(key: &str, d_targets: &[Target], subs: &Subscriptions) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for t in d_targets {
        match &t.scope {
            TargetScope::Global { .. } => {
                out.push(normalize(&t.path));
                out.extend(t.reads.iter().map(|d| normalize(d)));
            }
            TargetScope::Project { project, .. } => {
                out.push(normalize(&project.join(".agents").join("skills")));
            }
        }
    }
    out.extend(subs.get(key).into_iter().flatten().cloned());
    out.sort();
    out.dedup();
    out
}

/// 升级迁移（#638，只做一次，见 `Settings.auto_sync_defaulted`）：旧版关掉「自动添加」时，规则里那个位置的目标
/// 全撤掉、手动撤过的排除名单留着。所以这个位置一个目标都没有、却记着排除名单的规则，是用户开过又关掉的：
/// 记成「关」，`follow_auto_sync` 不替它打开（记住用户的选择）。只在升级那一次认：之后项目里的文件夹被删时
/// 规则也会只剩排除名单，那不是用户关的。位置按目标 id 认（`id_domain`），不看这次发现了哪些：升级那一刻隐藏着的项目、
/// 没显示的 agent 也算（#640 评审）。返回是否改动过
pub fn adopt_legacy_off(rules: &mut [AutoLink]) -> bool {
    let mut changed = false;
    for rule in rules.iter_mut() {
        let keys: BTreeSet<String> = rule
            .target_excluded
            .keys()
            .map(|t| id_domain(t).to_string())
            .filter(|key| !rule.targets.iter().any(|t| id_domain(t) == key))
            .collect();
        for key in keys {
            if rule.off.insert(key) {
                changed = true;
            }
        }
    }
    changed
}

/// 存放位置页一行的 `自动同步` 开关（#638）。打开：去掉「关」的记录，目标补成这个范围勾选的 agent（`sync_targets`，#640），
/// 只管从此刻起新出现的；关掉：撤掉规则里这个位置的全部目标（`targets` 要含装着没显示的那几家，同移除来源），
/// 记一条「关」，之后的默认值与升级不再替它打开。已建的链接都不动
pub fn set_auto_sync(
    rules: &mut Vec<AutoLink>,
    picks: &SyncAgents,
    key: &str,
    source_id: &str,
    on: bool,
    sources: &[Source],
    targets: &[Target],
) -> Result<(), String> {
    let d_targets = domain_targets(targets, key);
    if d_targets.is_empty() {
        return Err(crate::t!("sources.error.placeGone"));
    }
    let source = sources.iter().find(|s| s.id == source_id);
    if on {
        // 这次没读到的（磁盘没接上）拍不了 baseline：开关在那一行本来就禁用
        let Some(source) = source else {
            return Err(crate::t!("sources.error.folderGone"));
        };
        if source.kind == SourceKind::External {
            return Err(crate::t!("sources.skill.switchNoAuto"));
        }
        set_auto_link_off(rules, &source.path, key, false);
        let want = sync_targets(picks, key, &d_targets);
        if !want.is_empty() {
            upsert_auto_link(rules, sources, &source.path, &want);
        }
        return Ok(());
    }
    let path = source.map_or_else(|| PathBuf::from(source_id), |s| s.path.clone());
    set_auto_link_off(rules, &path, key, true);
    let ids: Vec<String> = d_targets.iter().map(|t| t.id.clone()).collect();
    remove_auto_link_targets(rules, &path, &ids);
    Ok(())
}

/// 位置显示名：当前有目标的位置取扫描时的名字，已经不在的按 key 推
fn domain_names(targets: &[Target]) -> BTreeMap<String, String> {
    group_domains(targets)
        .into_iter()
        .map(|(key, label, _)| (key, label))
        .collect()
}

fn domain_label(key: &str, names: &BTreeMap<String, String>) -> String {
    if let Some(label) = names.get(key) {
        return label.clone();
    }
    match key.strip_prefix("project:") {
        Some(path) => dir_name(Path::new(path)),
        None => crate::t!("skills.scope.user"),
    }
}

/// 主目录写成 `~`；按路径分量比较，不用字符串前缀
fn short_path(path: &Path, home: &Path) -> String {
    match path.strip_prefix(home) {
        Ok(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Ok(rest) => Path::new("~").join(rest).display().to_string(),
        Err(_) => path.display().to_string(),
    }
}

fn summary(source: &Source, home: &Path) -> SourceSummary {
    SourceSummary {
        id: source.id.clone(),
        path: source.path.clone(),
        label: source.label.clone(),
        kind: Some(source.kind.clone()),
        short_path: short_path(&source.path, home),
        skills: source.skills.iter().map(|k| k.name.clone()).collect(),
        skill_count: source.skills.len(),
    }
}

/// 记录里有、这次没发现的来源（文件夹不在了，或里面一个 skill 都没有）：照样列出来，好让用户移除
fn missing_summary(path: &Path, home: &Path) -> SourceSummary {
    SourceSummary {
        id: path.to_string_lossy().into_owned(),
        path: path.to_path_buf(),
        label: folder_label(path),
        kind: None,
        short_path: short_path(path, home),
        skills: Vec::new(),
        skill_count: 0,
    }
}

/// 同名的几条路径分不清时，挑出每条路径里能区分它的那一级（与前端 `distinguishingSegments` 同一算法）：
/// 从结尾往前找第一个「别的路径在同一位置（从结尾数）上都不是它」的分量；找不到退回整条路径。
/// 只有一条时返回空串。现在只给 MCP 来源页区分同名项目的 `place` 用；skill 来源的区分片段在前端算
pub(crate) fn distinguishing_segments(paths: &[&Path]) -> Vec<String> {
    if paths.len() < 2 {
        return vec![String::new(); paths.len()];
    }
    let parts: Vec<Vec<String>> = paths
        .iter()
        .map(|p| {
            p.components()
                .filter_map(|c| match c {
                    Component::Normal(n) => Some(n.to_string_lossy().into_owned()),
                    _ => None,
                })
                .collect()
        })
        .collect();
    let at = |ps: &[String], k: usize| ps.len().checked_sub(k + 1).map(|i| ps[i].clone());
    parts
        .iter()
        .enumerate()
        .map(|(i, mine)| {
            (0..mine.len())
                .map(|k| (k, at(mine, k)))
                .find(|(k, c)| {
                    parts
                        .iter()
                        .enumerate()
                        .all(|(j, other)| j == i || at(other, *k) != *c)
                })
                .and_then(|(_, c)| c)
                .unwrap_or_else(|| paths[i].display().to_string())
        })
        .collect()
}

/// 存放位置页：这个位置已订阅的来源。只读。
/// `rules` 是全部 skill 自动添加规则；`picks` 是各范围同步到哪几家（#640）；`home` 是主目录，短路径里写成 `~`
#[allow(clippy::too_many_arguments)]
pub fn list(
    key: &str,
    sources: &[Source],
    targets: &[Target],
    subs: &Subscriptions,
    rules: &[AutoLink],
    picks: &SyncAgents,
    home: &Path,
    copies: &Copies,
) -> SourceList {
    let d_targets = domain_targets(targets, key);
    let target_ids: Vec<&str> = d_targets.iter().map(|t| t.id.as_str()).collect();

    let mut subscribed_list: Vec<SubscribedSource> = sources
        .iter()
        .filter(|s| subscribed(s, key, &d_targets, subs, copies))
        .map(|s| {
            let path = normalize(&s.path);
            let rule = rules.iter().find(|r| r.source == path);
            let auto_targets: Vec<String> = rule
                .map(|r| {
                    r.targets
                        .iter()
                        .filter(|t| target_ids.contains(&t.as_str()))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            let can_auto_link = s.kind != SourceKind::External;
            SubscribedSource {
                source: summary(s, home),
                own: is_own(s, key, &d_targets),
                can_auto_link,
                // 自动同步默认开（#638）：没被用户在这里关掉就算开着。目标由扫描补上（`follow_auto_sync`），
                // 这一页读到时多半已经补好；项目里一家 skill 文件夹都还没有时目标为空，照样算开着
                auto_link: can_auto_link && !rule.is_some_and(|r| r.off.contains(key)),
                auto_targets,
                last_auto: rule.and_then(|r| r.last_auto.get(key).copied()),
                absent_volume: None,
            }
        })
        .collect();
    // 记录里有、这次没发现的
    for path in subs.get(key).into_iter().flatten() {
        if !sources.iter().any(|s| same_place(&s.path, path)) {
            let rule = rules.iter().find(|r| &r.source == path);
            subscribed_list.push(SubscribedSource {
                source: missing_summary(path, home),
                own: false,
                can_auto_link: true,
                auto_link: !rule.is_some_and(|r| r.off.contains(key)),
                auto_targets: Vec::new(),
                last_auto: None,
                absent_volume: match crate::fs::presence(path) {
                    Presence::VolumeAbsent(volume) => Some(volume),
                    _ => None,
                },
            });
        }
    }

    subscribed_list.sort_by(|a, b| {
        (!a.own, &a.source.label, &a.source.path).cmp(&(!b.own, &b.source.label, &b.source.path))
    });
    let on = sync_targets(picks, key, &d_targets);
    let agents = scope_agents(&d_targets)
        .into_iter()
        .map(|t| SyncAgent {
            id: t.id.clone(),
            label: t.label.clone(),
            on: on.contains(&t.id),
            local: false,
        })
        .collect();
    SourceList {
        subscribed: subscribed_list,
        agents,
    }
}

/// 找到要移除的来源（这次没发现的为 None），连同本位置的目标；自己的来源拒绝
fn removable<'a>(
    key: &str,
    source_id: &str,
    sources: &'a [Source],
    targets: &[Target],
) -> Result<(Option<&'a Source>, Vec<Target>), String> {
    let d_targets = domain_targets(targets, key);
    if d_targets.is_empty() {
        return Err(crate::t!("sources.error.placeGone"));
    }
    let source = sources
        .iter()
        .find(|s| s.id == source_id || same_place(&s.path, Path::new(source_id)));
    if let Some(s) = source {
        if is_own(s, key, &d_targets) {
            let label = domain_label(key, &domain_names(targets));
            return Err(crate::t!("sources.error.ownSource", label = label));
        }
    }
    Ok((source, d_targets))
}

/// 这个来源在本位置的全部软链与副本 → 撤链动作。逐个 skill 的交给 `propose_unlinks`
/// （只挑 Linked 与 Copied 格）；整目录链到它的目标撤那一条目录级软链
fn removal_actions(
    source: &Source,
    d_targets: &[Target],
    copies: &Copies,
) -> Vec<(RemovalLink, PlannedAction)> {
    let mut out = Vec::new();
    for t in d_targets {
        if t.linked_whole_to.as_deref() == Some(source.id.as_str()) {
            if matches!(entry_kind(&t.path), EntryKind::Symlink(_)) {
                out.push((
                    RemovalLink {
                        skill: None,
                        target_id: t.id.clone(),
                        agent: t.label.clone(),
                    },
                    PlannedAction {
                        kind: ActionKind::Unlink,
                        item_name: whole_link_item(),
                        source_path: source.path.clone(),
                        target_path: t.path.clone(),
                        target: t.path.parent().map(Path::to_path_buf).unwrap_or_default(),
                    },
                ));
            }
            continue;
        }
        let cells: Vec<CellRef> = source
            .skills
            .iter()
            .map(|k| CellRef {
                source_id: source.id.clone(),
                skill: k.name.clone(),
                target_id: t.id.clone(),
            })
            .collect();
        let actions = propose_unlinks(
            std::slice::from_ref(source),
            std::slice::from_ref(t),
            &cells,
            copies,
            UnlinkScope::Own,
        );
        for a in actions {
            out.push((
                RemovalLink {
                    skill: Some(a.item_name.clone()),
                    target_id: t.id.clone(),
                    agent: t.label.clone(),
                },
                a,
            ));
        }
    }
    // 各列读的、不是哪一列自己的文件夹（旧版放在 `~/.agents/skills` 里的那些）里指向它的链接：读它的列都会失去，
    // 清单上各列一条，执行时只撤一次。不撤的话下一次扫描又会因它认领回来
    for (dir, _) in read_dirs(d_targets) {
        if d_targets.iter().any(|t| same_place(&t.path, &dir)) {
            continue;
        }
        for k in &source.skills {
            let p = dir.join(&k.name);
            if !(matches!(entry_kind(&p), EntryKind::Symlink(_)) && same_real(&p, &k.path)) {
                continue;
            }
            for t in d_targets
                .iter()
                .filter(|t| t.reads.iter().any(|d| same_place(d, &dir)))
            {
                out.push((
                    RemovalLink {
                        skill: Some(k.name.clone()),
                        target_id: t.id.clone(),
                        agent: t.label.clone(),
                    },
                    PlannedAction {
                        kind: ActionKind::Unlink,
                        item_name: k.name.clone(),
                        source_path: k.path.clone(),
                        target_path: p.clone(),
                        target: dir.clone(),
                    },
                ));
            }
        }
    }
    out
}

/// 移除之前的只读清单：会撤掉哪些软链与副本（skill × agent，两者不分）。自己的来源返回拒绝的原因
pub fn plan_remove(
    key: &str,
    source_id: &str,
    sources: &[Source],
    targets: &[Target],
    copies: &Copies,
) -> Result<SourceRemoval, String> {
    let (source, d_targets) = removable(key, source_id, sources, targets)?;
    Ok(SourceRemoval {
        source_id: source_id.to_string(),
        // 同一个 skill 在同一家出现几条（它自己文件夹里一条、读的别的文件夹里一条）：清单上合成一行
        links: source
            .map(|s| removal_actions(s, &d_targets, copies))
            .unwrap_or_default()
            .into_iter()
            .map(|(link, _)| link)
            .fold(Vec::new(), |mut out: Vec<RemovalLink>, link| {
                if !out
                    .iter()
                    .any(|l| l.skill == link.skill && l.target_id == link.target_id)
                {
                    out.push(link);
                }
                out
            }),
    })
}

/// 从这个位置移除一个来源：先撤掉它在本位置的全部软链与副本（`sync::execute`，删前重校验仍是
/// 指向该来源的软链、仍是记录在案没改过的副本），再从订阅记录里删掉，并撤掉自动添加规则里本位置的目标。
/// 原件一概不动。有软链没撤掉时记录照样删，下次扫描它会因那条链重新算订阅——如实反映。
/// `copies` 是副本记录所在的数据目录；不给时副本当作不存在（不列、不动）
pub fn remove(
    key: &str,
    source_id: &str,
    sources: &[Source],
    targets: &[Target],
    subs: &mut Subscriptions,
    rules: &mut Vec<AutoLink>,
    copies: Option<&crate::store::Store>,
) -> Result<SyncReport, String> {
    let (source, d_targets) = removable(key, source_id, sources, targets)?;
    let book = match copies {
        // 读不出副本记录：给人看的一句（来自更新版本等）原样说；系统原文只进日志，界面只说读取失败（#320）
        Some(store) => Copies::load(store).map_err(|e| match crate::i18n::Said::of(&e) {
            Some(said) => said.to_owned(),
            None => {
                log::warn!(
                    "load copies failed: {}",
                    crate::redact::redact(&e.to_string())
                );
                crate::t!("common.data.readFailed")
            }
        })?,
        None => Copies::default(),
    };
    // 共用文件夹（几列是同一个目录）里的同一条软链 / 同一份副本，清单上每家各列一条（几家都会失去它），
    // 执行只撤一次：撤了第一条，后面的必然重校验不过、报失败
    let mut actions: Vec<PlannedAction> = Vec::new();
    for (_, a) in source
        .map(|s| removal_actions(s, &d_targets, &book))
        .unwrap_or_default()
    {
        // 按「同一项」比（同一个文件夹下的同一个名字）：指向同一份原件的几条链接解析后是同一处，不能当成一条
        if !actions
            .iter()
            .any(|b| same_entry(&b.target_path, &a.target_path))
        {
            actions.push(a);
        }
    }
    // 撤链不看写法
    let report = crate::sync::execute(&actions, false, LinkStyle::Absolute, copies);
    let path = source.map_or_else(|| PathBuf::from(source_id), |s| s.path.clone());
    if let Some(set) = subs.get_mut(key) {
        set.retain(|p| !same_place(p, &path));
    }
    let ids: Vec<String> = d_targets.iter().map(|t| t.id.clone()).collect();
    // 「关」的记录一起去掉：再加回来又是默认开（#638）
    set_auto_link_off(rules, &path, key, false);
    remove_auto_link_targets(rules, &path, &ids);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::copies::Copies;
    use crate::skills::{scan, upsert_auto_link};
    use crate::store::Store;
    use crate::test_support::TempTree;

    /// 从磁盘读一个来源：直接子目录都算 skill
    fn src(path: &Path, kind: SourceKind, label: &str) -> Source {
        let mut names: Vec<String> = std::fs::read_dir(path)
            .unwrap()
            .flatten()
            .filter(|e| entry_kind(&e.path()) == EntryKind::Dir)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        let path = normalize(path);
        Source {
            id: path.to_string_lossy().into_owned(),
            label: label.into(),
            kind,
            skills: names
                .into_iter()
                .map(|name| Skill {
                    path: path.join(&name),
                    name,
                    description: None,
                })
                .collect(),
            path,
        }
    }

    fn store_of(project: &Path) -> SourceKind {
        SourceKind::ProjectStore {
            project: normalize(project),
        }
    }

    fn global(harness: &str, path: &Path) -> Target {
        Target {
            reads: Vec::new(),
            id: harness.into(),
            label: harness.into(),
            path: normalize(path),
            scope: TargetScope::Global {
                harness_id: harness.into(),
            },
            exists: path.is_dir(),
            linked_whole_to: None,
            readers: Vec::new(),
            user_columns: Vec::new(),
        }
    }

    fn project(root: &Path, harness: &str, path: &Path) -> Target {
        let root = normalize(root);
        Target {
            reads: Vec::new(),
            id: format!("project:{}::{harness}", root.display()),
            label: harness.into(),
            path: normalize(path),
            scope: TargetScope::Project {
                project: root,
                harness_id: harness.into(),
            },
            exists: path.is_dir(),
            linked_whole_to: None,
            readers: Vec::new(),
            user_columns: Vec::new(),
        }
    }

    fn pkey(root: &Path) -> String {
        project_key(root)
    }

    /// 某个位置的行：(来源 id, skill, 第一列的格状态)
    fn rows_of(ov: &Overview, key: &str) -> Vec<(String, String, CellState)> {
        ov.domains
            .iter()
            .find(|d| d.key == key)
            .unwrap()
            .rows
            .iter()
            .map(|r| (r.source_id.clone(), r.skill.clone(), r.cells[0].state))
            .collect()
    }

    /// 一个通用仓库（a、b）+ 一个项目（claude、codex 两列）
    struct Fixture {
        tree: TempTree,
        universal: PathBuf,
        proj: PathBuf,
        claude: PathBuf,
        codex: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let tree = TempTree::new();
            let universal = tree.dir("home/.agents/skills");
            tree.dir("home/.agents/skills/a");
            tree.dir("home/.agents/skills/b");
            let proj = tree.dir("proj");
            let claude = tree.dir("proj/.claude/skills");
            let codex = tree.dir("proj/.codex/skills");
            Fixture {
                tree,
                universal,
                proj,
                claude,
                codex,
            }
        }
        fn universal(&self) -> Source {
            src(&self.universal, SourceKind::Universal, "通用仓库")
        }
        fn targets(&self) -> Vec<Target> {
            vec![
                global("claude-code", &self.tree.dir("home/.claude/skills")),
                project(&self.proj, "claude-code", &self.claude),
                project(&self.proj, "codex", &self.codex),
            ]
        }
        fn key(&self) -> String {
            pkey(&self.proj)
        }
    }

    /// 旧 settings.json（没有 subscriptions 字段）照常读；第一次扫描认领老数据并写回：
    /// 项目里有软链的来源、全局里旧版手动添加的位置；自己的来源不进记录。再扫一次不再写盘
    #[test]
    fn old_data_is_adopted_on_first_scan_and_written_to_the_record() {
        let f = Fixture::new();
        let manual = f.tree.dir("my-skills");
        f.tree.dir("my-skills/m");
        let lonely = f.tree.dir("lonely");
        f.tree.dir("lonely/z");
        f.tree.link(&f.claude.join("a"), &f.universal.join("a"));
        let sources = vec![
            f.universal(),
            src(&manual, SourceKind::Manual, "my-skills"),
            src(&lonely, SourceKind::External, "lonely"),
        ];
        let targets = f.targets();

        let dir = f.tree.dir("data/Sophia");
        let old = serde_json::json!({"disabledHarnesses": [], "manualSources": [manual]});
        std::fs::write(dir.join("settings.json"), old.to_string()).unwrap();
        let store = Store::new(dir.clone());
        assert!(store.load_settings().unwrap().subscriptions.is_empty());

        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        let expect: Subscriptions = [
            ("global".to_string(), BTreeSet::from([normalize(&manual)])),
            (f.key(), BTreeSet::from([normalize(&f.universal)])),
        ]
        .into_iter()
        .collect();
        assert_eq!(settings.subscriptions, expect);
        // 写回了
        assert_eq!(store.load_settings().unwrap().subscriptions, expect);

        // 此后由记录决定：再认领一次没有改动，也不再认领旧版手动位置
        let mut subs = expect.clone();
        assert!(!adopt(
            &mut subs,
            &sources,
            &targets,
            &[normalize(&manual)],
            &Copies::default()
        ));
        assert_eq!(subs, expect);
    }

    /// 已订阅来源里没链的 skill 进列表，格是 Missing；自己的来源不用记录也在
    #[test]
    fn unlinked_skills_of_a_subscribed_source_are_missing_rows() {
        let f = Fixture::new();
        let own = f.tree.dir("proj/.agents/skills");
        f.tree.dir("proj/.agents/skills/p");
        let sources = vec![f.universal(), src(&own, store_of(&f.proj), "proj")];
        let targets = f.targets();
        let subs: Subscriptions = [(f.key(), BTreeSet::from([normalize(&f.universal)]))].into();

        let ov = scan(&sources, &targets, &subs, &Copies::default());
        let u = sources[0].id.clone();
        assert_eq!(
            rows_of(&ov, &f.key()),
            vec![
                (u.clone(), "a".into(), CellState::Missing),
                (u, "b".into(), CellState::Missing),
                (sources[1].id.clone(), "p".into(), CellState::Missing),
            ]
        );
    }

    /// 刚订阅的文件夹（常规发现找不到、一条都没链）也在：进发现、成行、列在已订阅里
    #[test]
    fn a_fresh_subscription_with_no_links_is_listed() {
        let f = Fixture::new();
        let picked = f.tree.dir("Downloads/team-skills");
        let x = f.tree.dir("Downloads/team-skills/x");
        f.tree.file(&x, "SKILL.md");
        // 没有 SKILL.md 的子目录不是 skill
        f.tree.dir("Downloads/team-skills/node_modules");
        let targets = f.targets();
        let mut subs = Subscriptions::new();
        let base = vec![f.universal()];

        let home = f.tree.root().join("home");
        let none = Copies::default();
        let shown = subscribe(&mut subs, &f.key(), &picked, &base, &targets, &none, &home).unwrap();
        assert_eq!(subs[&f.key()], BTreeSet::from([normalize(&picked)]));
        // 给提示条与高亮的那一行：名字、数与订阅后列表里一致
        assert_eq!(shown.label, "team-skills");
        assert_eq!(shown.skill_count, 1);

        let mut sources = base.clone();
        sources.extend(crate::discovery::subscribed_sources(
            &recorded_dirs(&subs),
            &base,
        ));
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[1].label, "team-skills");
        assert_eq!(sources[1].id, shown.id);
        let ov = scan(&sources, &targets, &subs, &Copies::default());
        assert_eq!(
            rows_of(&ov, &f.key()),
            vec![(sources[1].id.clone(), "x".into(), CellState::Missing)]
        );
        let page = list(
            &f.key(),
            &sources,
            &targets,
            &subs,
            &[],
            &SyncAgents::new(),
            &home,
            &Copies::default(),
        );
        assert_eq!(page.subscribed.len(), 1);
        assert_eq!(page.subscribed[0].source.skills, vec!["x".to_string()]);
        assert_eq!(page.subscribed[0].source.skill_count, 1);
        assert!(!page.subscribed[0].own);

        // 文件夹后来空了：记录还在，照样列出来（0 个 skill），好让用户移除
        std::fs::remove_dir_all(&x).unwrap();
        let again = crate::discovery::subscribed_sources(&recorded_dirs(&subs), &base);
        assert!(again.is_empty());
        let page = list(
            &f.key(),
            &base,
            &targets,
            &subs,
            &[],
            &SyncAgents::new(),
            &home,
            &Copies::default(),
        );
        assert_eq!(page.subscribed.len(), 1);
        assert_eq!(page.subscribed[0].source.skill_count, 0);
        assert_eq!(page.subscribed[0].source.path, normalize(&picked));
    }

    /// `+ 文件夹` 加不进来的都说原因、不写记录：选中一个 skill 本身、空文件夹、不在的文件夹、
    /// 已经在这个位置里的（自己的、订阅过的、有链的）；位置不在了也拒绝
    #[test]
    fn subscribe_says_why_a_folder_cannot_be_added() {
        let f = Fixture::new();
        let home = f.tree.root().join("home");
        let none = Copies::default();
        let picked = f.tree.dir("Downloads/team-skills");
        let x = f.tree.dir("Downloads/team-skills/x");
        f.tree.file(&x, "SKILL.md");
        let empty = f.tree.dir("Downloads/empty");
        f.tree.dir("Downloads/empty/node_modules");
        let own = f.tree.dir("proj/.agents/skills");
        f.tree.dir("proj/.agents/skills/p");
        let base = vec![f.universal(), src(&own, store_of(&f.proj), "proj")];
        let targets = f.targets();
        let key = f.key();
        let mut subs = Subscriptions::new();
        let add = |subs: &mut Subscriptions, path: &Path, key: &str| {
            subscribe(subs, key, path, &base, &targets, &none, &home)
        };

        assert_eq!(
            add(&mut subs, &x, &key).unwrap_err(),
            crate::t!("sources.error.isSkill")
        );
        assert_eq!(
            add(&mut subs, &empty, &key).unwrap_err(),
            crate::t!("sources.add.folderWithoutSkills")
        );
        assert_eq!(
            add(&mut subs, &f.tree.root().join("nope"), &key).unwrap_err(),
            crate::t!("sources.error.folderGone")
        );
        assert_eq!(
            add(&mut subs, &f.universal, "project:/gone").unwrap_err(),
            crate::t!("sources.error.placeGone")
        );
        let already = crate::t!("sources.add.already", place = "proj");
        // 这个项目自己的通用仓库
        assert_eq!(add(&mut subs, &own, &key).unwrap_err(), already);
        assert!(subs.is_empty());

        add(&mut subs, &picked, &key).unwrap();
        assert_eq!(add(&mut subs, &picked, &key).unwrap_err(), already);
        // 已发现的来源：记它的路径；有链的（老数据）也算已经在
        add(&mut subs, &f.universal, &key).unwrap();
        assert_eq!(add(&mut subs, &f.universal, &key).unwrap_err(), already);
        assert_eq!(
            subs[&key],
            BTreeSet::from([normalize(&picked), normalize(&f.universal)])
        );
    }

    /// 点掉最后一条软链后，行仍在（记录在认领时已写下）；没有记录的话才会消失
    #[test]
    fn rows_survive_unlinking_the_last_link() {
        let f = Fixture::new();
        f.tree.link(&f.claude.join("a"), &f.universal.join("a"));
        let sources = vec![f.universal()];
        let targets = f.targets();
        let mut subs = Subscriptions::new();
        adopt(&mut subs, &sources, &targets, &[], &Copies::default());

        std::fs::remove_file(f.claude.join("a")).unwrap();
        let names = |subs: &Subscriptions| -> Vec<String> {
            rows_of(
                &scan(&sources, &targets, subs, &Copies::default()),
                &f.key(),
            )
            .into_iter()
            .map(|r| r.1)
            .collect()
        };
        assert_eq!(names(&subs), vec!["a", "b"]);
        assert!(names(&Subscriptions::new()).is_empty());
    }

    /// 清单：逐个 skill × agent 列出指向这个来源的软链；指向别处的、真实目录不算；
    /// 整目录链到它的 agent 列成一条（skill 为 None）
    #[test]
    fn plan_remove_lists_exactly_the_links_into_the_source() {
        let f = Fixture::new();
        let other = f.tree.dir("other");
        let elsewhere = f.tree.dir("other/b");
        f.tree.link(&f.claude.join("a"), &f.universal.join("a"));
        f.tree.link(&f.claude.join("b"), &elsewhere); // 指向别处
        f.tree.link(&f.codex.join("a"), &f.universal.join("a"));
        f.tree.link(&f.codex.join("b"), &f.universal.join("b"));
        // 第三个 agent 的整个目录链到通用仓库
        let cursor = f.proj.join(".cursor/skills");
        f.tree.dir("proj/.cursor");
        f.tree.link(&cursor, &f.universal);
        let u = f.universal();
        let mut targets = f.targets();
        let mut whole = project(&f.proj, "cursor", &cursor);
        whole.linked_whole_to = Some(u.id.clone());
        targets.push(whole.clone());
        let idle = f.tree.dir("idle");
        f.tree.dir("idle/z");
        let sources = vec![
            u.clone(),
            src(&other, SourceKind::Manual, "other"),
            src(&idle, SourceKind::Manual, "idle"),
        ];

        let plan = plan_remove(&f.key(), &u.id, &sources, &targets, &Copies::default()).unwrap();
        let link = |skill: Option<&str>, t: &Target| RemovalLink {
            skill: skill.map(String::from),
            target_id: t.id.clone(),
            agent: t.label.clone(),
        };
        assert_eq!(
            plan.links,
            vec![
                link(Some("a"), &targets[1]),
                link(Some("a"), &targets[2]),
                link(Some("b"), &targets[2]),
                link(None, &whole),
            ]
        );
        // 只读：什么都没动
        assert!(matches!(
            entry_kind(&f.codex.join("b")),
            EntryKind::Symlink(_)
        ));
        assert!(matches!(entry_kind(&cursor), EntryKind::Symlink(_)));

        // 指向别处的那条链属于 other
        let plan = plan_remove(
            &f.key(),
            &sources[1].id,
            &sources,
            &targets,
            &Copies::default(),
        )
        .unwrap();
        assert_eq!(plan.links, vec![link(Some("b"), &targets[1])]);
        // 一条都没链的来源：清单为空
        let plan = plan_remove(
            &f.key(),
            &sources[2].id,
            &sources,
            &targets,
            &Copies::default(),
        )
        .unwrap();
        assert!(plan.links.is_empty());
    }

    /// 移除：撤掉本位置指向它的软链（原件与别处的链不动）、删记录、撤规则里本位置的目标；
    /// 自己的来源拒绝并说原因
    #[test]
    fn remove_unlinks_forgets_and_refuses_own_sources() {
        let f = Fixture::new();
        let global_claude = f.tree.dir("home/.claude/skills");
        f.tree.link(&f.claude.join("a"), &f.universal.join("a"));
        f.tree.link(&f.codex.join("b"), &f.universal.join("b"));
        f.tree
            .link(&global_claude.join("a"), &f.universal.join("a"));
        let own = f.tree.dir("proj/.agents/skills");
        f.tree.dir("proj/.agents/skills/p");
        let sources = vec![f.universal(), src(&own, store_of(&f.proj), "proj")];
        let targets = f.targets();
        let mut subs = Subscriptions::new();
        adopt(&mut subs, &sources, &targets, &[], &Copies::default());
        let mut rules = Vec::new();
        upsert_auto_link(
            &mut rules,
            &sources,
            &f.universal,
            &[targets[0].id.clone(), targets[2].id.clone()],
        );

        let report = remove(
            &f.key(),
            &sources[0].id,
            &sources,
            &targets,
            &mut subs,
            &mut rules,
            None,
        )
        .unwrap();
        assert_eq!(report.entries.len(), 2);
        assert!(report.entries.iter().all(|e| e.outcome == Outcome::Removed));
        assert_eq!(entry_kind(&f.claude.join("a")), EntryKind::Missing);
        assert_eq!(entry_kind(&f.codex.join("b")), EntryKind::Missing);
        // 原件与全局的链不动
        assert_eq!(entry_kind(&f.universal.join("a")), EntryKind::Dir);
        assert!(matches!(
            entry_kind(&global_claude.join("a")),
            EntryKind::Symlink(_)
        ));
        assert!(subs[&f.key()].is_empty());
        assert_eq!(rules[0].targets, vec![targets[0].id.clone()]);
        // 行也没了
        let ov = scan(&sources, &targets, &subs, &Copies::default());
        assert!(rows_of(&ov, &f.key()).iter().all(|r| r.0 != sources[0].id));

        // 项目自己的来源：拒绝，什么都不动
        let err = remove(
            &f.key(),
            &sources[1].id,
            &sources,
            &targets,
            &mut subs,
            &mut rules,
            None,
        )
        .unwrap_err();
        assert_eq!(err, "它的原件就在 proj 里，删除原件后才会消失");
        assert!(plan_remove(
            &f.key(),
            &sources[1].id,
            &sources,
            &targets,
            &Copies::default()
        )
        .is_err());
        // 全局里的通用仓库同理
        assert!(plan_remove(
            "global",
            &sources[0].id,
            &sources,
            &targets,
            &Copies::default()
        )
        .is_err());
    }

    /// 自己的在前；短路径把主目录写成 ~；规则只报本位置的目标；外部位置不能开自动同步
    #[test]
    fn listed_rows_report_this_place_only() {
        let f = Fixture::new();
        let home = f.tree.root().join("home");
        let own = f.tree.dir("proj/.agents/skills");
        f.tree.dir("proj/.agents/skills/p");
        let other = f.tree.dir("other");
        let other_claude = f.tree.dir("other/.claude/skills");
        let shared = f.tree.dir("home/team/alpha/skills");
        f.tree.dir("home/team/alpha/skills/s");
        let twin = f.tree.dir("home/team/beta/skills");
        f.tree.dir("home/team/beta/skills/t");
        let ext = f.tree.dir("opt/ego/skills");
        f.tree.dir("opt/ego/skills/e");

        let sources = vec![
            f.universal(),
            src(&own, store_of(&f.proj), "proj"),
            src(&shared, SourceKind::Manual, "team"),
            src(&twin, SourceKind::Manual, "team"),
            src(&ext, SourceKind::External, "ego"),
        ];
        let mut targets = f.targets();
        targets.push(project(&other, "claude-code", &other_claude));
        let subs: Subscriptions = [
            (f.key(), BTreeSet::from([normalize(&ext)])),
            (pkey(&other), BTreeSet::from([normalize(&shared)])),
            ("global".to_string(), BTreeSet::from([normalize(&shared)])),
        ]
        .into();
        let mut rules = Vec::new();
        upsert_auto_link(
            &mut rules,
            &sources,
            &ext,
            &[targets[0].id.clone(), targets[1].id.clone()],
        );
        // 最近一次执行按位置记：这一页只报这个位置的那一次
        let here = AutoRun { at: 20, added: 3 };
        rules[0].last_auto = BTreeMap::from([
            (f.key(), here),
            ("global".to_string(), AutoRun { at: 30, added: 1 }),
        ]);

        let page = list(
            &f.key(),
            &sources,
            &targets,
            &subs,
            &rules,
            &SyncAgents::new(),
            &home,
            &Copies::default(),
        );
        let ids = |v: Vec<&SourceSummary>| v.into_iter().map(|s| s.id.clone()).collect::<Vec<_>>();
        // 自己的在前
        assert_eq!(
            ids(page.subscribed.iter().map(|s| &s.source).collect()),
            vec![sources[1].id.clone(), sources[4].id.clone()]
        );
        assert!(page.subscribed[0].own);
        let ego = &page.subscribed[1];
        assert!(!ego.own);
        // 外部位置不能开自动同步（看不到以后新出现的）；规则只报本位置的目标
        assert!(!ego.can_auto_link);
        assert!(!ego.auto_link);
        assert_eq!(ego.auto_targets, vec![targets[1].id.clone()]);
        assert_eq!(ego.last_auto, Some(here));
        // 没有规则的来源没有记录
        assert_eq!(page.subscribed[0].last_auto, None);

        // 项目自己的通用仓库：没被关掉就算开着
        assert!(page.subscribed[0].auto_link);
        assert_eq!(
            page.subscribed[0].source.short_path,
            normalize(&own).display().to_string()
        );
        assert_eq!(ego.source.short_path, normalize(&ext).display().to_string());
    }

    #[test]
    fn source_list_serializes_flat_and_camel_case() {
        let entry = SubscribedSource {
            source: SourceSummary {
                id: "/a".into(),
                path: PathBuf::from("/a"),
                label: "a".into(),
                kind: Some(SourceKind::Manual),
                short_path: "/a".into(),
                skills: vec!["x".into()],
                skill_count: 1,
            },
            own: false,
            can_auto_link: true,
            auto_link: false,
            auto_targets: Vec::new(),
            last_auto: None,
            absent_volume: None,
        };
        assert_eq!(
            serde_json::to_value(&entry).unwrap(),
            serde_json::json!({
                "id": "/a", "path": "/a", "label": "a", "kind": {"type": "manual"}, "shortPath": "/a",
                "skills": ["x"], "skillCount": 1, "own": false, "canAutoLink": true,
                "autoLink": false, "autoTargets": [], "lastAuto": null, "absentVolume": null
            })
        );
        let ran = SubscribedSource {
            last_auto: Some(AutoRun { at: 5, added: 3 }),
            ..entry
        };
        assert_eq!(
            serde_json::to_value(&ran).unwrap()["lastAuto"],
            serde_json::json!({"at": 5, "added": 3})
        );
        assert_eq!(
            serde_json::to_value(RemovalLink {
                skill: None,
                target_id: "codex".into(),
                agent: "Codex".into()
            })
            .unwrap(),
            serde_json::json!({"skill": null, "targetId": "codex", "agent": "Codex"})
        );
    }

    // ---- #583：文件夹不在了、路径里带版本号的来源 ----

    const EGO_VERSIONS: &str =
        "Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions";

    /// 建（或改指）一条软链，`to` 可以是相对路径（`Current -> 0.6.1.13` 那样）
    fn relink(at: &Path, to: &Path) {
        let _ = std::fs::remove_file(at);
        std::os::unix::fs::symlink(to, at).unwrap();
    }

    /// 照 src-tauri `discover` 的顺序发现：基础来源 → 订阅记录里的文件夹 → 目标里指向别处的软链合成的外部来源；
    /// 再认领订阅（`Store::load_settings_adopting_subscriptions`），出这个位置的来源管理页
    fn scan_page(
        store: &Store,
        base: &[Source],
        targets: &[Target],
        home: &Path,
        key: &str,
    ) -> (crate::store::Settings, SourceList) {
        let recorded = recorded_dirs(&store.load_settings().unwrap().subscriptions);
        let mut sources = base.to_vec();
        sources.extend(crate::discovery::subscribed_sources(&recorded, base));
        let env = crate::discovery::Env {
            home: home.to_path_buf(),
            vars: Default::default(),
            apps: Vec::new(),
        };
        let external = crate::discovery::external_sources(&env, targets, &sources);
        sources.extend(external);
        let settings = store
            .load_settings_adopting_subscriptions(&sources, targets)
            .unwrap();
        let page = list(
            key,
            &sources,
            targets,
            &settings.subscriptions,
            &settings.auto_links,
            &settings.sync_agents,
            home,
            &Copies::default(),
        );
        (settings, page)
    }

    /// 这个位置订阅的、不是自己的来源：(路径, skill 数)
    fn subscribed_rows(page: &SourceList) -> Vec<(PathBuf, usize)> {
        page.subscribed
            .iter()
            .filter(|s| !s.own)
            .map(|s| (s.source.path.clone(), s.source.skill_count))
            .collect()
    }

    fn store_with(f: &Fixture, subs: Subscriptions) -> Store {
        let store = Store::new(f.tree.dir("data/Sophia"));
        let mut settings = store.load_settings().unwrap();
        settings.subscriptions = subs;
        store.save_settings(&settings).unwrap();
        store
    }

    /// ego lite 的实际目录结构：`Versions/<版本>/Resources/ego-skills/ego-browser` 加 `Current` 软链；
    /// agent 的链接经 ego 自己的 `~/.local/share/ego` 指到当前版本。旧数据里每升级一次记了一条
    /// （前两条的文件夹已经删了）。扫描后只剩一行、记 `Versions/Current`，再升级一次也不变
    #[test]
    fn a_versioned_app_folder_is_one_source_across_upgrades() {
        let f = Fixture::new();
        let home = f.tree.root().join("home");
        let versions = f.tree.dir(EGO_VERSIONS);
        for v in ["0.6.1.11", "0.6.1.13"] {
            f.tree.skill(&format!(
                "{EGO_VERSIONS}/{v}/Resources/ego-skills/ego-browser"
            ));
        }
        relink(&versions.join("Current"), Path::new("0.6.1.13"));
        let share = f.tree.dir("home/.local/share/ego");
        relink(
            &share.join("active_version_dir"),
            &versions.join("0.6.1.13"),
        );
        f.tree.link(
            &share.join("ego-skills"),
            &share.join("active_version_dir/Resources/ego-skills/ego-browser"),
        );
        let claude = f.tree.dir("home/.claude/skills");
        f.tree
            .link(&claude.join("ego-browser"), &share.join("ego-skills"));

        let at = |v: &str| normalize(&versions.join(v).join("Resources/ego-skills"));
        let old = ["0.5.1.11", "0.6.0.16", "0.6.1.11", "0.6.1.13"].map(at);
        let store = store_with(&f, [(GLOBAL_KEY.to_string(), BTreeSet::from(old))].into());
        let base = vec![f.universal()];
        let targets = f.targets();

        let current = at("Current");
        let (settings, page) = scan_page(&store, &base, &targets, &home, GLOBAL_KEY);
        assert_eq!(subscribed_rows(&page), vec![(current.clone(), 1)]);
        assert_eq!(
            page.subscribed
                .iter()
                .find(|s| !s.own)
                .unwrap()
                .source
                .label,
            "ego lite"
        );
        assert_eq!(
            settings.subscriptions[GLOBAL_KEY],
            BTreeSet::from([current.clone()])
        );

        // 升级：新版出来、两条软链改指过去，旧的两版删掉
        f.tree.skill(&format!(
            "{EGO_VERSIONS}/0.6.1.14/Resources/ego-skills/ego-browser"
        ));
        relink(&versions.join("Current"), Path::new("0.6.1.14"));
        relink(
            &share.join("active_version_dir"),
            &versions.join("0.6.1.14"),
        );
        std::fs::remove_dir_all(versions.join("0.6.1.11")).unwrap();
        std::fs::remove_dir_all(versions.join("0.6.1.13")).unwrap();
        let (settings, page) = scan_page(&store, &base, &targets, &home, GLOBAL_KEY);
        assert_eq!(subscribed_rows(&page), vec![(current.clone(), 1)]);
        assert_eq!(
            settings.subscriptions[GLOBAL_KEY],
            BTreeSet::from([current])
        );
    }

    /// 没有稳定写法的（VS Code 扩展 `pub.ext-1.2.3`）：链接挪到新版、旧版还在磁盘上时，订阅与自动加到规则
    /// 并到新版；旧版后来删了也不再冒出来。规则在新版照常算「已开」
    #[test]
    fn links_moving_to_a_new_version_carry_the_subscription_and_rule() {
        let f = Fixture::new();
        let home = f.tree.root().join("home");
        let ext = f.tree.dir("home/.vscode/extensions");
        let v = |n: &str| ext.join(format!("pub.ext-{n}/skills"));
        let old_foo = f
            .tree
            .skill("home/.vscode/extensions/pub.ext-1.2.3/skills/foo");
        let claude = f.tree.dir("home/.claude/skills");
        f.tree.link(&claude.join("foo"), &old_foo);
        let store = store_with(&f, Subscriptions::new());
        let base = vec![f.universal()];
        let targets = f.targets();

        let (_, page) = scan_page(&store, &base, &targets, &home, GLOBAL_KEY);
        assert_eq!(subscribed_rows(&page), vec![(v("1.2.3"), 1)]);
        let mut settings = store.load_settings().unwrap();
        upsert_auto_link(
            &mut settings.auto_links,
            &base,
            &v("1.2.3"),
            &["claude-code".into()],
        );
        store.save_settings(&settings).unwrap();

        // 升级：扩展装了新版，链接改指过去，旧版还在
        let new_foo = f
            .tree
            .skill("home/.vscode/extensions/pub.ext-1.2.4/skills/foo");
        relink(&claude.join("foo"), &new_foo);
        let (settings, page) = scan_page(&store, &base, &targets, &home, GLOBAL_KEY);
        assert_eq!(subscribed_rows(&page), vec![(v("1.2.4"), 1)]);
        // 规则跟到新版（这一次新版还是经链接认出的外部位置，下一次按订阅记录整读，见下）
        assert_eq!(
            page.subscribed
                .iter()
                .find(|s| !s.own)
                .unwrap()
                .auto_targets,
            vec!["claude-code".to_string()]
        );
        assert!(settings.auto_links.iter().any(|r| r.source == v("1.2.4")));
        assert!(!settings.auto_links.iter().any(|r| r.source == v("1.2.3")));
        assert_eq!(
            settings.subscriptions[GLOBAL_KEY],
            BTreeSet::from([v("1.2.4")])
        );

        // 旧版删掉：照旧一行；按订阅记录读进来之后能开自动同步，开着
        std::fs::remove_dir_all(ext.join("pub.ext-1.2.3")).unwrap();
        let (_, page) = scan_page(&store, &base, &targets, &home, GLOBAL_KEY);
        assert_eq!(subscribed_rows(&page), vec![(v("1.2.4"), 1)]);
        assert!(page.subscribed.iter().find(|s| !s.own).unwrap().auto_link);
    }

    /// 记录里的旧版已经删了、这里又没有链接（Sophia 自己建的链接随旧版断了）：订阅跟到同一级里最新的那一版
    #[test]
    fn a_deleted_version_is_followed_to_the_newest_one_left() {
        let f = Fixture::new();
        let home = f.tree.root().join("home");
        let nvm = f.tree.dir("home/.nvm/versions/node");
        let at = |n: &str| nvm.join(format!("{n}/lib/node_modules/tool/skills"));
        f.tree
            .skill("home/.nvm/versions/node/v20.11.0/lib/node_modules/tool/skills/foo");
        f.tree
            .skill("home/.nvm/versions/node/v22.3.0/lib/node_modules/tool/skills/foo");
        let store = store_with(&f, [(f.key(), BTreeSet::from([at("v18.19.0")]))].into());
        let base = vec![f.universal()];
        let targets = f.targets();
        let (settings, page) = scan_page(&store, &base, &targets, &home, &f.key());
        assert_eq!(subscribed_rows(&page), vec![(at("v22.3.0"), 1)]);
        assert_eq!(
            settings.subscriptions[&f.key()],
            BTreeSet::from([at("v22.3.0")])
        );
    }

    /// 订阅的文件夹删了：取消订阅，连同它在这个位置的自动加到规则，列表里不再有它。
    /// 所在的磁盘没接上的留着、行上带盘名；读不到（权限）的不动
    #[test]
    fn a_deleted_folder_is_unsubscribed_but_an_absent_disk_is_kept() {
        let f = Fixture::new();
        let home = f.tree.root().join("home");
        let team = f.tree.dir("home/Downloads/team-skills");
        f.tree.skill("home/Downloads/team-skills/x");
        let locked = f.tree.dir("home/locked");
        let hidden = f.tree.dir("home/locked/skills");
        let disk = PathBuf::from("/Volumes/sophia-test-absent-583/team-skills");
        let store = store_with(
            &f,
            [(
                GLOBAL_KEY.to_string(),
                BTreeSet::from([normalize(&team), normalize(&hidden), disk.clone()]),
            )]
            .into(),
        );
        let base = vec![f.universal()];
        let targets = f.targets();
        let (_, page) = scan_page(&store, &base, &targets, &home, GLOBAL_KEY);
        let mut settings = store.load_settings().unwrap();
        let sources: Vec<Source> = [
            base.clone(),
            crate::discovery::subscribed_sources(&recorded_dirs(&settings.subscriptions), &base),
        ]
        .concat();
        upsert_auto_link(
            &mut settings.auto_links,
            &sources,
            &team,
            &["claude-code".into()],
        );
        store.save_settings(&settings).unwrap();
        assert_eq!(subscribed_rows(&page).len(), 3);

        std::fs::remove_dir_all(&team).unwrap();
        // 上一级没有权限：读不到，不知道在不在
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let (settings, page) = scan_page(&store, &base, &targets, &home, GLOBAL_KEY);
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();

        assert_eq!(
            settings.subscriptions[GLOBAL_KEY],
            BTreeSet::from([normalize(&hidden), disk.clone()])
        );
        // 它的规则一起删了（剩下的是自动同步默认开给通用仓库建的那一条）
        assert!(!settings
            .auto_links
            .iter()
            .any(|r| r.source == normalize(&team)));
        let rows: Vec<(PathBuf, Option<String>)> = page
            .subscribed
            .iter()
            .filter(|s| !s.own)
            .map(|s| (s.source.path.clone(), s.absent_volume.clone()))
            .collect();
        assert_eq!(
            rows,
            vec![
                (normalize(&hidden), None),
                (disk, Some("sophia-test-absent-583".to_string())),
            ]
        );
    }

    // ---- #638：自动同步默认开、按位置记「关」 ----

    /// 用户级：通用仓库（a、b）、一个订阅的文件夹（m1、m2），装了 Claude Code、Codex、Cursor（Cursor 还读
    /// `~/.claude/skills` 与 `~/.codex/skills`）
    struct Home {
        tree: TempTree,
        universal: PathBuf,
        team: PathBuf,
        claude: PathBuf,
        codex: PathBuf,
        cursor: PathBuf,
    }

    impl Home {
        fn new() -> Self {
            let tree = TempTree::new();
            let universal = tree.dir("home/.agents/skills");
            tree.skill("home/.agents/skills/a");
            tree.skill("home/.agents/skills/b");
            let team = tree.dir("home/team-skills");
            tree.skill("home/team-skills/m1");
            tree.skill("home/team-skills/m2");
            let claude = tree.dir("home/.claude/skills");
            let codex = tree.dir("home/.codex/skills");
            let cursor = tree.dir("home/.cursor/skills");
            Home {
                tree,
                universal,
                team,
                claude,
                codex,
                cursor,
            }
        }
        fn targets(&self) -> Vec<Target> {
            let mut cursor = global("cursor", &self.cursor);
            cursor.reads = vec![
                normalize(&self.cursor),
                normalize(&self.claude),
                normalize(&self.codex),
            ];
            vec![
                global("claude-code", &self.claude),
                global("codex", &self.codex),
                cursor,
            ]
        }
        fn sources(&self) -> Vec<Source> {
            vec![
                src(&self.universal, SourceKind::Universal, "通用仓库"),
                src(&self.team, SourceKind::Manual, "team-skills"),
            ]
        }
        fn store(&self, settings: serde_json::Value) -> Store {
            let dir = self.tree.dir("data/Sophia");
            std::fs::write(dir.join("settings.json"), settings.to_string()).unwrap();
            Store::new(dir)
        }
    }

    /// 这次扫描自动同步会建的链：(skill, 目标目录)
    fn auto_actions(
        settings: &crate::store::Settings,
        sources: &[Source],
        targets: &[Target],
    ) -> Vec<(String, PathBuf)> {
        let cells = crate::skills::auto_link_cells(sources, targets, &settings.auto_links);
        crate::skills::propose_links(sources, targets, &cells)
            .into_iter()
            .map(|a| (a.item_name, a.target))
            .collect()
    }

    /// 升级（#640，正式版的数据：没有 `autoSyncDefaulted` 与 `syncAgents`）：用户级同步到哪几家取旧规则里选过的
    /// Claude Code、Codex，不扩成这里的全部 agent；从没设过的文件夹按默认打开、目标也只是这两家。一条现有的都不补链
    /// （新加进去的目标各拍各的 baseline）；之后新出现的才加，Cursor 不在勾选里、不链
    #[test]
    fn upgrading_keeps_the_agents_the_user_chose_and_links_nothing_already_there() {
        let h = Home::new();
        let sources = h.sources();
        let targets = h.targets();
        let store = h.store(serde_json::json!({
            "subscriptions": {"global": [normalize(&h.team)]},
            "autoLinks": [{"source": normalize(&h.universal), "targets": ["claude-code", "codex"], "baseline": ["a", "b"]}]
        }));
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        let rule = |p: &Path| {
            settings
                .auto_links
                .iter()
                .find(|r| r.source == normalize(p))
                .unwrap()
                .clone()
        };
        let chosen = vec!["claude-code".to_string(), "codex".into()];
        assert_eq!(settings.sync_agents[GLOBAL_KEY], chosen);
        assert_eq!(rule(&h.universal).targets, chosen);
        assert!(rule(&h.universal).target_baselines.is_empty());
        assert_eq!(rule(&h.team).targets, chosen);
        assert_eq!(
            rule(&h.team).baseline,
            Some(BTreeSet::from(["m1".to_string(), "m2".into()]))
        );
        assert!(auto_actions(&settings, &sources, &targets).is_empty());
        // 写回了，再读一次不再改
        assert_eq!(store.load_settings().unwrap(), settings);
        assert_eq!(
            store
                .load_settings_adopting_subscriptions(&sources, &targets)
                .unwrap(),
            settings
        );

        h.tree.skill("home/.agents/skills/c");
        h.tree.skill("home/team-skills/n");
        let sources = h.sources();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        let mut got = auto_actions(&settings, &sources, &targets);
        got.sort();
        assert_eq!(
            got,
            vec![
                ("c".to_string(), normalize(&h.claude)),
                ("c".to_string(), normalize(&h.codex)),
                ("n".to_string(), normalize(&h.claude)),
                ("n".to_string(), normalize(&h.codex)),
            ]
        );
    }

    /// Home 再加一家用户级的 WorkBuddy（自己的文件夹，不读别家的）：勾上它才看得出链接去了哪
    fn with_workbuddy(h: &Home) -> Vec<Target> {
        let mut targets = h.targets();
        targets.push(global("workbuddy", &h.tree.dir("home/.workbuddy/skills")));
        targets
    }

    fn rule_of(settings: &crate::store::Settings, p: &Path) -> AutoLink {
        settings
            .auto_links
            .iter()
            .find(|r| r.source == normalize(p))
            .unwrap()
            .clone()
    }

    fn page_of(settings: &crate::store::Settings, h: &Home, targets: &[Target]) -> SourceList {
        list(
            GLOBAL_KEY,
            &h.sources(),
            targets,
            &settings.subscriptions,
            &settings.auto_links,
            &settings.sync_agents,
            &h.tree.root().join("home"),
            &Copies::default(),
        )
    }

    /// 新装（没有 settings.json）：用户级勾 Skills 页显示着的全部并记下；之后新装的 agent 不自动加进来，
    /// 菜单里出现、不勾，规则里也没有它
    #[test]
    fn a_new_install_picks_every_shown_agent_and_a_later_one_stays_unchecked() {
        let h = Home::new();
        let store = Store::new(h.tree.dir("data/Sophia"));
        let sources = h.sources();
        let targets = h.targets();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        let all = vec!["claude-code".to_string(), "codex".into(), "cursor".into()];
        assert_eq!(settings.sync_agents[GLOBAL_KEY], all);
        assert_eq!(rule_of(&settings, &h.universal).targets, all);

        let later = with_workbuddy(&h);
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &later)
            .unwrap();
        assert_eq!(settings.sync_agents[GLOBAL_KEY], all);
        assert_eq!(rule_of(&settings, &h.universal).targets, all);
        let menu: Vec<(String, bool)> = page_of(&settings, &h, &later)
            .agents
            .into_iter()
            .map(|a| (a.id, a.on))
            .collect();
        assert_eq!(
            menu,
            vec![
                ("claude-code".to_string(), true),
                ("codex".into(), true),
                ("cursor".into(), true),
                ("workbuddy".into(), false),
            ]
        );
    }

    /// 勾上一家只管此刻之后新出现的；取消一家只是以后不再往它推，已建的链接不动，下一次扫描也不把它加回来
    #[test]
    fn checking_an_agent_reaches_only_new_skills_and_unchecking_leaves_links_alone() {
        let h = Home::new();
        let targets = with_workbuddy(&h);
        let store = h.store(serde_json::json!({
            "subscriptions": {"global": [normalize(&h.team)]},
            "autoLinks": [{"source": normalize(&h.universal), "targets": ["claude-code", "codex"], "baseline": ["a", "b"]}]
        }));
        let sources = h.sources();
        let mut settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        set_sync_agent(
            &mut settings.sync_agents,
            &mut settings.auto_links,
            &settings.subscriptions.clone(),
            GLOBAL_KEY,
            "workbuddy",
            true,
            &sources,
            &targets,
            &Copies::default(),
        )
        .unwrap();
        store.save_settings(&settings).unwrap();
        assert_eq!(
            settings.sync_agents[GLOBAL_KEY],
            vec![
                "claude-code".to_string(),
                "codex".into(),
                "workbuddy".into()
            ]
        );
        assert_eq!(
            rule_of(&settings, &h.universal).target_baselines["workbuddy"],
            BTreeSet::from(["a".to_string(), "b".into()])
        );
        assert!(auto_actions(&settings, &sources, &targets).is_empty());

        h.tree.skill("home/.agents/skills/c");
        let sources = h.sources();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        let mut got = auto_actions(&settings, &sources, &targets);
        got.sort();
        let wb = normalize(&h.tree.root().join("home/.workbuddy/skills"));
        assert_eq!(
            got,
            vec![
                ("c".to_string(), normalize(&h.claude)),
                ("c".to_string(), normalize(&h.codex)),
                ("c".to_string(), wb.clone()),
            ]
        );

        // 已经链到 Codex 的那一条：取消勾 Codex 之后照样在
        h.tree.link(&h.codex.join("c"), &h.universal.join("c"));
        let mut settings = settings;
        set_sync_agent(
            &mut settings.sync_agents,
            &mut settings.auto_links,
            &settings.subscriptions.clone(),
            GLOBAL_KEY,
            "codex",
            false,
            &sources,
            &targets,
            &Copies::default(),
        )
        .unwrap();
        store.save_settings(&settings).unwrap();
        assert!(matches!(
            entry_kind(&h.codex.join("c")),
            EntryKind::Symlink(_)
        ));
        h.tree.skill("home/.agents/skills/d");
        let sources = h.sources();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        assert!(settings
            .auto_links
            .iter()
            .all(|r| !r.targets.contains(&"codex".to_string())));
        let got: Vec<(String, PathBuf)> = auto_actions(&settings, &sources, &targets)
            .into_iter()
            .filter(|(name, _)| name == "d")
            .collect();
        assert_eq!(
            got,
            vec![
                ("d".to_string(), normalize(&h.claude)),
                ("d".to_string(), wb)
            ]
        );
    }

    /// 一家都不勾：这个范围不往任何一家推，各文件夹的开 / 关照样记着；勾回一家时关着的那个仍关着
    #[test]
    fn unchecking_every_agent_keeps_each_folders_switch() {
        let h = Home::new();
        let targets = h.targets();
        let store = h.store(serde_json::json!({
            "subscriptions": {"global": [normalize(&h.team)]}
        }));
        let sources = h.sources();
        let mut settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        let team_id = normalize(&h.team).to_string_lossy().into_owned();
        set_auto_sync(
            &mut settings.auto_links,
            &settings.sync_agents,
            GLOBAL_KEY,
            &team_id,
            false,
            &sources,
            &targets,
        )
        .unwrap();
        let subs = settings.subscriptions.clone();
        for id in ["claude-code", "codex", "cursor"] {
            set_sync_agent(
                &mut settings.sync_agents,
                &mut settings.auto_links,
                &subs,
                GLOBAL_KEY,
                id,
                false,
                &sources,
                &targets,
                &Copies::default(),
            )
            .unwrap();
        }
        store.save_settings(&settings).unwrap();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        assert_eq!(settings.sync_agents[GLOBAL_KEY], Vec::<String>::new());
        assert!(settings.auto_links.iter().all(|r| r.targets.is_empty()));
        let page = page_of(&settings, &h, &targets);
        assert!(page.agents.iter().all(|a| !a.on));
        let switch = |page: &SourceList, p: &Path| {
            page.subscribed
                .iter()
                .find(|s| s.source.path == normalize(p))
                .unwrap()
                .auto_link
        };
        assert!(switch(&page, &h.universal));
        assert!(!switch(&page, &h.team));

        let mut settings = settings;
        set_sync_agent(
            &mut settings.sync_agents,
            &mut settings.auto_links,
            &subs,
            GLOBAL_KEY,
            "codex",
            true,
            &sources,
            &targets,
            &Copies::default(),
        )
        .unwrap();
        assert_eq!(
            rule_of(&settings, &h.universal).targets,
            vec!["codex".to_string()]
        );
        assert!(rule_of(&settings, &h.team).targets.is_empty());
        assert!(rule_of(&settings, &h.team).off.contains(GLOBAL_KEY));
    }

    /// #639 的开发版已经把目标扩成了全部（`autoSyncDefaulted` 记成做过）：勾选照样取规则里此刻的目标，不看
    /// `autoSyncDefaulted`（在菜单里取消勾就收回来）；一个 agent 都还没发现的那次扫描什么都不定
    #[test]
    fn picks_come_from_the_rules_even_after_the_639_build() {
        let h = Home::new();
        let targets = h.targets();
        let store = h.store(serde_json::json!({
            "autoSyncDefaulted": true,
            "autoLinks": [{"source": normalize(&h.universal), "targets": ["claude-code", "codex"], "baseline": ["a", "b"]}]
        }));
        let settings = store
            .load_settings_adopting_subscriptions(&h.sources(), &[])
            .unwrap();
        assert!(settings.sync_agents.is_empty());
        let settings = store
            .load_settings_adopting_subscriptions(&h.sources(), &targets)
            .unwrap();
        assert_eq!(
            settings.sync_agents[GLOBAL_KEY],
            vec!["claude-code".to_string(), "codex".into()]
        );
    }

    /// 正式版的设置（没有 `autoSyncDefaulted`、`syncAgents`）写进 Fixture 的数据目录
    fn release_store(f: &Fixture, settings: serde_json::Value) -> Store {
        let dir = f.tree.dir("data/Sophia");
        std::fs::write(dir.join("settings.json"), settings.to_string()).unwrap();
        Store::new(dir)
    }

    /// 评审 M1：升级那一刻项目被隐藏着（不在这次的发现结果里），之后再显示，勾选仍是旧规则里这个项目选过的
    /// （只 Claude Code），不按默认勾上目录在的全部（Codex 也在）
    #[test]
    fn a_project_hidden_at_upgrade_keeps_its_old_agents_when_shown_again() {
        let f = Fixture::new();
        let all = f.targets();
        let (pclaude, pcodex) = (all[1].id.clone(), all[2].id.clone());
        let store = release_store(
            &f,
            serde_json::json!({
                "subscriptions": {f.key(): [normalize(&f.universal)]},
                "autoLinks": [{"source": normalize(&f.universal), "targets": ["claude-code", pclaude], "baseline": ["a", "b"]}]
            }),
        );
        let sources = vec![f.universal()];
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &all[..1])
            .unwrap();
        assert!(!settings.sync_agents.contains_key(&f.key()));
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &all)
            .unwrap();
        assert_eq!(settings.sync_agents[&f.key()], vec![pclaude.clone()]);
        let rule = &settings.auto_links[0];
        assert!(rule.targets.contains(&pclaude));
        assert!(!rule.targets.contains(&pcodex));
    }

    /// 评审 M1 同类：0.1.1 里在项目关掉的文件夹（这个项目一个目标都没有、只剩排除名单），升级时项目被隐藏，
    /// 之后再显示也仍是关的
    #[test]
    fn a_project_folder_turned_off_while_hidden_stays_off() {
        let f = Fixture::new();
        let all = f.targets();
        let store = release_store(
            &f,
            serde_json::json!({
                "subscriptions": {f.key(): [normalize(&f.universal)]},
                "autoLinks": [{
                    "source": normalize(&f.universal),
                    "targets": ["claude-code"],
                    "targetExcluded": {all[1].id.clone(): ["a"]},
                    "baseline": ["a", "b"]
                }]
            }),
        );
        let sources = vec![f.universal()];
        store
            .load_settings_adopting_subscriptions(&sources, &all[..1])
            .unwrap();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &all)
            .unwrap();
        let rule = &settings.auto_links[0];
        assert!(rule.off.contains(&f.key()));
        assert!(!rule.off.contains(GLOBAL_KEY));
        assert!(rule.targets.iter().all(|t| id_domain(t) == GLOBAL_KEY));
    }

    /// 评审 M2：旧规则 [Claude Code, Codex, Trae]，升级时 Trae 没显示。勾选照样记下 Trae；之后重新显示，
    /// 菜单里它是勾着的、实际也同步到它；在菜单里取消，规则里也就没有它
    #[test]
    fn an_agent_hidden_at_upgrade_is_picked_and_synced_alike_when_shown_again() {
        let h = Home::new();
        let shown = h.targets();
        let mut later = shown.clone();
        later.push(global("trae", &h.tree.dir("home/.trae/skills")));
        let store = h.store(serde_json::json!({
            "autoLinks": [{"source": normalize(&h.universal), "targets": ["claude-code", "codex", "trae"], "baseline": ["a", "b"]}]
        }));
        let sources = h.sources();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &shown)
            .unwrap();
        let picked = vec!["claude-code".to_string(), "codex".into(), "trae".into()];
        assert_eq!(settings.sync_agents[GLOBAL_KEY], picked);
        assert!(rule_of(&settings, &h.universal)
            .targets
            .contains(&"trae".to_string()));

        let mut settings = store
            .load_settings_adopting_subscriptions(&sources, &later)
            .unwrap();
        let trae = page_of(&settings, &h, &later)
            .agents
            .into_iter()
            .find(|a| a.id == "trae")
            .unwrap();
        assert!(trae.on);
        assert!(
            sync_targets(&settings.sync_agents, GLOBAL_KEY, &later).contains(&"trae".to_string())
        );
        assert!(rule_of(&settings, &h.universal)
            .targets
            .contains(&"trae".to_string()));
        set_sync_agent(
            &mut settings.sync_agents,
            &mut settings.auto_links,
            &settings.subscriptions.clone(),
            GLOBAL_KEY,
            "trae",
            false,
            &sources,
            &later,
            &Copies::default(),
        )
        .unwrap();
        assert!(settings
            .auto_links
            .iter()
            .all(|r| !r.targets.contains(&"trae".to_string())));
    }

    /// 规则里属于这个范围、却不在勾选里的目标，扫描时拿掉：菜单里没勾的就不同步
    #[test]
    fn rule_targets_never_exceed_the_scope_picks() {
        let h = Home::new();
        let targets = h.targets();
        let store = h.store(serde_json::json!({
            "autoSyncDefaulted": true,
            "syncAgents": {"global": ["claude-code"]},
            "autoLinks": [{"source": normalize(&h.universal), "targets": ["claude-code", "codex"], "baseline": ["a", "b"]}]
        }));
        let settings = store
            .load_settings_adopting_subscriptions(&h.sources(), &targets)
            .unwrap();
        assert_eq!(
            rule_of(&settings, &h.universal).targets,
            vec!["claude-code".to_string()]
        );
    }

    /// 项目里只列、只勾已经有 skill 文件夹的那几家；没有文件夹的那家勾不上，也不替它建文件夹
    #[test]
    fn a_project_offers_only_agents_whose_folder_exists() {
        let f = Fixture::new();
        let cursor_dir = f.proj.join(".cursor/skills");
        let mut targets = f.targets();
        targets.push(project(&f.proj, "cursor", &cursor_dir));
        let key = f.key();
        let here: Vec<String> = vec![targets[1].id.clone(), targets[2].id.clone()];
        let mut picks = SyncAgents::new();
        assert!(fix_default_picks(&mut picks, &[], &targets));
        assert_eq!(picks[&key], here);
        let page = list(
            &key,
            &[f.universal()],
            &targets,
            &Subscriptions::new(),
            &[],
            &picks,
            &f.tree.root(),
            &Copies::default(),
        );
        assert_eq!(
            page.agents.iter().map(|a| &a.id).collect::<Vec<_>>(),
            here.iter().collect::<Vec<_>>()
        );
        assert!(set_sync_agent(
            &mut picks,
            &mut Vec::new(),
            &Subscriptions::new(),
            &key,
            &targets[3].id,
            true,
            &[f.universal()],
            &targets,
            &Copies::default(),
        )
        .is_err());
        assert_eq!(picks[&key], here);
        assert!(!cursor_dir.exists());
    }

    /// 刚加的文件夹：订阅时不开规则，下一次扫描时开——此刻还不在 `sources` 里也按磁盘上的内容拍 baseline，
    /// 现有的都不补链（磁盘上不在的由扫描前的收拾取消订阅，见 `tidy`）
    #[test]
    fn a_folder_just_added_is_turned_on_only_once_it_is_read() {
        let h = Home::new();
        let targets = h.targets();
        let base = vec![src(&h.universal, SourceKind::Universal, "通用仓库")];
        let store = h.store(serde_json::json!({}));
        let home = h.tree.root().join("home");
        let mut settings = store
            .load_settings_adopting_subscriptions(&base, &targets)
            .unwrap();
        subscribe(
            &mut settings.subscriptions,
            GLOBAL_KEY,
            &h.team,
            &base,
            &targets,
            &Copies::default(),
            &home,
        )
        .unwrap();
        assert!(!settings
            .auto_links
            .iter()
            .any(|r| r.source == normalize(&h.team)));
        store.save_settings(&settings).unwrap();

        // 扫描还没读到它：按磁盘上的内容开，现有的 m1、m2 记进 baseline
        let settings = store
            .load_settings_adopting_subscriptions(&base, &targets)
            .unwrap();
        let team = settings
            .auto_links
            .iter()
            .find(|r| r.source == normalize(&h.team))
            .unwrap();
        assert_eq!(
            team.baseline,
            Some(BTreeSet::from(["m1".to_string(), "m2".into()]))
        );
        // 这一页照样写开着（默认开，还没被关掉）
        let page = list(
            GLOBAL_KEY,
            &base,
            &targets,
            &settings.subscriptions,
            &settings.auto_links,
            &settings.sync_agents,
            &home,
            &Copies::default(),
        );
        assert!(page.subscribed.iter().find(|s| !s.own).unwrap().auto_link);

        let sources = h.sources();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        let team = settings
            .auto_links
            .iter()
            .find(|r| r.source == normalize(&h.team))
            .unwrap();
        assert_eq!(
            team.baseline,
            Some(BTreeSet::from(["m1".to_string(), "m2".into()]))
        );
        assert!(auto_actions(&settings, &sources, &targets).is_empty());
    }

    /// 关掉记一条「关」：之后的扫描不再替它打开；关着时新出现的不补，重新打开只管从那一刻起新出现的；
    /// 移除这个文件夹时记录一起去掉，再加回来又是默认开
    #[test]
    fn turning_auto_sync_off_is_remembered_until_the_folder_is_removed() {
        let h = Home::new();
        let targets = h.targets();
        let sources = h.sources();
        let store = h.store(serde_json::json!({"subscriptions": {"global": [normalize(&h.team)]}}));
        let home = h.tree.root().join("home");
        let team_id = normalize(&h.team).to_string_lossy().into_owned();
        let mut settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        set_auto_sync(
            &mut settings.auto_links,
            &settings.sync_agents,
            GLOBAL_KEY,
            &team_id,
            false,
            &sources,
            &targets,
        )
        .unwrap();
        store.save_settings(&settings).unwrap();

        h.tree.skill("home/team-skills/n");
        let sources = h.sources();
        let settings = store
            .load_settings_adopting_subscriptions(&sources, &targets)
            .unwrap();
        let team = settings
            .auto_links
            .iter()
            .find(|r| r.source == normalize(&h.team))
            .unwrap();
        assert!(team.targets.is_empty());
        assert_eq!(team.off, BTreeSet::from([GLOBAL_KEY.to_string()]));
        assert!(auto_actions(&settings, &sources, &targets).is_empty());
        let page = list(
            GLOBAL_KEY,
            &sources,
            &targets,
            &settings.subscriptions,
            &settings.auto_links,
            &settings.sync_agents,
            &home,
            &Copies::default(),
        );
        assert!(!page.subscribed.iter().find(|s| !s.own).unwrap().auto_link);

        // 打开：关着时出现的 n 不补
        let mut settings = settings;
        set_auto_sync(
            &mut settings.auto_links,
            &settings.sync_agents,
            GLOBAL_KEY,
            &team_id,
            true,
            &sources,
            &targets,
        )
        .unwrap();
        assert!(auto_actions(&settings, &sources, &targets).is_empty());
        assert!(settings.auto_links.iter().all(|r| r.off.is_empty()));

        // 关掉再移除：记录一起去掉；再加回来是开的
        set_auto_sync(
            &mut settings.auto_links,
            &settings.sync_agents,
            GLOBAL_KEY,
            &team_id,
            false,
            &sources,
            &targets,
        )
        .unwrap();
        remove(
            GLOBAL_KEY,
            &team_id,
            &sources,
            &targets,
            &mut settings.subscriptions,
            &mut settings.auto_links,
            None,
        )
        .unwrap();
        assert!(!settings
            .auto_links
            .iter()
            .any(|r| r.source == normalize(&h.team)));
        subscribe(
            &mut settings.subscriptions,
            GLOBAL_KEY,
            &h.team,
            &sources,
            &targets,
            &Copies::default(),
            &home,
        )
        .unwrap();
        assert!(follow_auto_sync(
            &mut settings.auto_links,
            &settings.subscriptions,
            &settings.sync_agents,
            &sources,
            &targets,
            &Copies::default()
        ));
        assert!(auto_actions(&settings, &sources, &targets).is_empty());
    }

    /// 项目里只算已经有自己 skill 文件夹的 agent，不替它新建；外部位置不开
    #[test]
    fn projects_count_only_agents_with_a_skill_folder_and_external_stays_off() {
        let f = Fixture::new();
        let empty_proj = f.tree.dir("proj2");
        let ext = f.tree.dir("opt/ego/skills");
        f.tree.skill("opt/ego/skills/e");
        let mut targets = f.targets();
        targets.push(project(
            &empty_proj,
            "claude-code",
            &empty_proj.join(".claude/skills"),
        ));
        assert!(!targets[3].exists);
        assert_eq!(
            sync_targets(
                &SyncAgents::new(),
                &pkey(&empty_proj),
                &domain_targets(&targets, &pkey(&empty_proj))
            ),
            Vec::<String>::new()
        );
        let sources = vec![f.universal(), src(&ext, SourceKind::External, "ego")];
        let subs: Subscriptions = [(
            f.key(),
            BTreeSet::from([normalize(&f.universal), normalize(&ext)]),
        )]
        .into();
        let mut rules = Vec::new();
        assert!(follow_auto_sync(
            &mut rules,
            &subs,
            &SyncAgents::new(),
            &sources,
            &targets,
            &Copies::default()
        ));
        // 外部位置不开；另几条是还空着的 agent 文件夹，baseline 为空（以后出现的第一个也算新的）
        assert!(rules.iter().all(|r| r.source != normalize(&ext)));
        let empty: Vec<&AutoLink> = rules
            .iter()
            .filter(|r| r.source != normalize(&f.universal))
            .collect();
        assert!(!empty.is_empty());
        for r in &empty {
            assert!(targets
                .iter()
                .any(|t| normalize(&t.path) == r.source && t.exists));
            assert_eq!(r.baseline, Some(BTreeSet::new()));
        }
        let rule = rules
            .iter()
            .find(|r| r.source == normalize(&f.universal))
            .unwrap();
        // 通用仓库在用户级也是自己的：用户级的 Claude Code 也算；没有 skill 文件夹的 proj2 不算
        assert_eq!(
            rule.targets,
            vec![
                targets[0].id.clone(),
                targets[1].id.clone(),
                targets[2].id.clone()
            ]
        );
        // 已经补齐的不再改
        assert!(!follow_auto_sync(
            &mut rules,
            &subs,
            &SyncAgents::new(),
            &sources,
            &targets,
            &Copies::default()
        ));
    }

    /// 自动同步在 git 项目里放下的链接记进 `info/exclude`，只加一次；不是 git 仓库的不写
    #[test]
    fn auto_links_in_a_git_project_go_into_info_exclude() {
        let f = Fixture::new();
        f.tree.dir("proj/.git");
        let link = f.claude.join("a");
        let other = f.tree.dir("plain/.claude/skills");
        let placed = vec![
            (normalize(&f.proj), link.clone()),
            (f.tree.root().join("plain"), other.join("a")),
        ];
        let (added, failed) = crate::skill_scope::exclude_placed(&placed);
        assert!(failed.is_empty());
        let file = normalize(&f.proj.join(".git/info/exclude"));
        assert_eq!(
            added,
            BTreeMap::from([(file, BTreeSet::from([".claude/skills/a".to_string()]))])
        );
        // 第二次什么都不加，也就没有要记的
        let (added, failed) = crate::skill_scope::exclude_placed(&placed);
        assert!(added.is_empty() && failed.is_empty());
        let text = std::fs::read_to_string(f.proj.join(".git/info/exclude")).unwrap();
        assert_eq!(text, ".claude/skills/a\n");
        assert!(!f.tree.root().join("plain/.git").exists());
    }

    /// 整条路（同 `lib.rs` 的 `auto_link`）：认领 → 补目标 → 展开 → 建链 → git 项目里放下的记进 `info/exclude`。
    /// 默认开之后现有的一条都不链；新出现的才链，Claude Code 自己的目录里新写的 skill 也链到别家；
    /// 再扫一次没有新动作、规则不变——建进 agent 目录里的软链接不算那个目录新出现的 skill，不会连锁
    #[test]
    fn auto_sync_links_only_new_skills_and_keeps_project_links_out_of_git() {
        let tree = TempTree::new();
        let universal = tree.dir("home/.agents/skills");
        tree.skill("home/.agents/skills/a");
        let claude = tree.dir("home/.claude/skills");
        tree.skill("home/.claude/skills/x");
        let codex = tree.dir("home/.codex/skills");
        let proj = tree.dir("proj");
        tree.dir("proj/.git");
        let pclaude = tree.dir("proj/.claude/skills");
        let pstore = tree.dir("proj/.agents/skills");
        tree.skill("proj/.agents/skills/p1");
        let targets = vec![
            global("claude-code", &claude),
            global("codex", &codex),
            project(&proj, "claude-code", &pclaude),
        ];
        let sources = || {
            vec![
                src(&universal, SourceKind::Universal, "通用仓库"),
                src(
                    &claude,
                    SourceKind::HarnessGlobal {
                        harness_id: "claude-code".into(),
                    },
                    "Claude Code",
                ),
                src(&pstore, store_of(&proj), "通用仓库"),
            ]
        };
        let store = Store::new(tree.dir("data/Sophia"));
        let run = |sources: &[Source]| {
            let settings = store
                .load_settings_adopting_subscriptions(sources, &targets)
                .unwrap();
            let cells = crate::skills::auto_link_cells(sources, &targets, &settings.auto_links);
            let actions = crate::skills::propose_links(sources, &targets, &cells);
            let report = crate::sync::execute(&actions, false, LinkStyle::Absolute, None);
            let placed = crate::skills::project_placed(&report, &targets);
            assert!(crate::skill_scope::exclude_placed(&placed).1.is_empty());
            let mut made: Vec<PathBuf> = report
                .entries
                .iter()
                .filter(|e| e.outcome == Outcome::Created)
                .map(|e| e.action.target_path.clone())
                .collect();
            made.sort();
            (settings, made)
        };

        let (first, made) = run(&sources());
        assert!(made.is_empty(), "默认开不链现有的：{made:?}");

        tree.skill("home/.agents/skills/a2");
        tree.skill("home/.claude/skills/x2");
        tree.skill("proj/.agents/skills/p2");
        let (_, made) = run(&sources());
        let mut want = vec![
            normalize(&claude.join("a2")),
            normalize(&codex.join("a2")),
            normalize(&codex.join("x2")),
            normalize(&pclaude.join("p2")),
        ];
        want.sort();
        assert_eq!(made, want);
        let exclude = std::fs::read_to_string(proj.join(".git/info/exclude")).unwrap();
        assert_eq!(exclude, ".claude/skills/p2\n");

        // 再扫一次：Claude Code 目录里多了 a2 的软链接，不算它新出现的 skill
        let (again, made) = run(&sources());
        assert!(made.is_empty(), "不该连锁：{made:?}");
        let targets_of = |s: &crate::store::Settings| {
            s.auto_links
                .iter()
                .map(|r| (r.source.clone(), r.targets.clone()))
                .collect::<Vec<_>>()
        };
        assert_eq!(targets_of(&again), targets_of(&first));
    }

    /// 项目里没有的不新建（#638 规则 3）：开着自动同步时用户删掉 `.claude/`（或切到没有它的分支），
    /// 再冒出的新 skill 不把 `.claude/skills` 建回来、也不写 `info/exclude`；文件夹回来的那一刻按当时的内容
    /// 重拍 baseline——跟着文件夹一起被删掉的 p2、它不在期间出现的 p3 都不补，之后新出现的 p4 才链
    #[test]
    fn a_deleted_project_agent_folder_is_not_created_again() {
        let tree = TempTree::new();
        let proj = tree.dir("proj");
        tree.dir("proj/.git/info");
        let pclaude = tree.dir("proj/.claude/skills");
        let pstore = tree.dir("proj/.agents/skills");
        tree.skill("proj/.agents/skills/p1");
        let targets = || vec![project(&proj, "claude-code", &pclaude)];
        let sources = || vec![src(&pstore, store_of(&proj), "通用仓库")];
        let store = Store::new(tree.dir("data/Sophia"));
        let run = || {
            let (sources, targets) = (sources(), targets());
            let settings = store
                .load_settings_adopting_subscriptions(&sources, &targets)
                .unwrap();
            let cells = crate::skills::auto_link_cells(&sources, &targets, &settings.auto_links);
            let actions = crate::skills::propose_links(&sources, &targets, &cells);
            let report = crate::sync::execute(&actions, false, LinkStyle::Absolute, None);
            let placed = crate::skills::project_placed(&report, &targets);
            assert!(crate::skill_scope::exclude_placed(&placed).1.is_empty());
            report
                .entries
                .iter()
                .filter(|e| e.outcome == Outcome::Created)
                .map(|e| e.action.target_path.clone())
                .collect::<Vec<_>>()
        };
        assert!(run().is_empty());
        let rules = store.load_settings().unwrap().auto_links;
        let rule = |rules: &[AutoLink]| {
            rules
                .iter()
                .find(|r| r.source == normalize(&pstore))
                .cloned()
        };
        assert_eq!(rule(&rules).unwrap().targets, vec![targets()[0].id.clone()]);
        tree.skill("proj/.agents/skills/p2");
        assert_eq!(run(), vec![normalize(&pclaude.join("p2"))]);

        std::fs::remove_dir_all(proj.join(".claude")).unwrap();
        tree.skill("proj/.agents/skills/p3");
        assert!(!targets()[0].exists);
        assert!(run().is_empty());
        assert!(!proj.join(".claude").exists(), ".claude/ 不该被建回来");
        let exclude = std::fs::read_to_string(proj.join(".git/info/exclude")).unwrap();
        assert_eq!(exclude, ".claude/skills/p2\n", "不在期间不写新的行");

        tree.dir("proj/.claude/skills");
        // 回来的那一刻重拍：p2（跟着文件夹一起删掉的）、p3（不在期间出现的）都不补
        assert!(run().is_empty());
        tree.skill("proj/.agents/skills/p4");
        assert_eq!(run(), vec![normalize(&pclaude.join("p4"))]);
    }

    /// 撤掉自动同步放进项目的链接（撤销、移除文件夹）：`info/exclude` 里只去掉自动同步记下的行——用户自己先写了的
    /// 同样一行（a）不算 Sophia 加的、不碰；撤掉之后那里又有了东西的（c）不动；撤销把链接建回来时加回去
    #[test]
    fn removing_a_project_link_takes_only_its_own_exclude_line_away() {
        let f = Fixture::new();
        f.tree.dir("proj/.git/info");
        let file = normalize(&f.proj.join(".git/info/exclude"));
        std::fs::write(&file, "# mine\n.claude/skills/a\n").unwrap();
        let targets = f.targets();
        let names = ["a", "b", "c"];
        for n in names {
            f.tree.dir(&format!("home/.agents/skills/{n}"));
            f.tree.link(&f.claude.join(n), &f.universal.join(n));
        }
        let placed: Vec<(PathBuf, PathBuf)> = names
            .iter()
            .map(|n| (normalize(&f.proj), normalize(&f.claude.join(n))))
            .collect();
        let (ours, failed) = crate::skill_scope::exclude_placed(&placed);
        assert!(failed.is_empty());
        assert_eq!(
            ours[&file],
            BTreeSet::from([
                ".claude/skills/b".to_string(),
                ".claude/skills/c".to_string()
            ])
        );

        let unlink = |n: &str| PlannedAction {
            kind: ActionKind::Unlink,
            item_name: n.into(),
            source_path: normalize(&f.universal.join(n)),
            target_path: normalize(&f.claude.join(n)),
            target: normalize(&f.claude),
        };
        let actions: Vec<PlannedAction> = names.iter().map(|n| unlink(n)).collect();
        let report = crate::sync::execute(&actions, false, LinkStyle::Absolute, None);
        assert!(report.entries.iter().all(|e| e.outcome == Outcome::Removed));
        f.tree.dir("proj/.claude/skills/c");
        let removed = crate::skills::project_removed(&report, &targets);
        assert_eq!(removed.len(), 3);
        let (mut done, failed) = crate::skill_scope::unexclude_removed(&removed, &ours);
        assert!(failed.is_empty());
        assert_eq!(
            done,
            vec![(file.clone(), vec![".claude/skills/b".to_string()])]
        );
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "# mine\n.claude/skills/a\n.claude/skills/c\n"
        );

        // 撤销：b 建回来，它那一行加回；没被去掉过的不替它加
        f.tree.link(&f.claude.join("b"), &f.universal.join("b"));
        let back = vec![
            (normalize(&f.proj), normalize(&f.claude.join("b"))),
            (normalize(&f.proj), normalize(&f.claude.join("d"))),
        ];
        let (added, failed) = crate::skill_scope::restore_placed(&back, &mut done);
        assert!(failed.is_empty() && done.is_empty());
        assert_eq!(
            added[&file],
            BTreeSet::from([".claude/skills/b".to_string()])
        );
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "# mine\n.claude/skills/a\n.claude/skills/c\n.claude/skills/b\n"
        );
    }

    /// 复核复现（#638）：项目里 `.claude/skills` 不是来源，里面已有 x、y；`.codex/skills` 也在。之后用 `+ 文件夹`
    /// 把它加进来：x、y 是加进来之前就有的，不链到 Codex；之后新出现的 z 才链
    #[test]
    fn adding_a_project_agent_folder_does_not_link_what_it_already_has() {
        let tree = TempTree::new();
        let proj = tree.dir("proj");
        let pclaude = tree.dir("proj/.claude/skills");
        tree.skill("proj/.claude/skills/x");
        tree.skill("proj/.claude/skills/y");
        let pcodex = tree.dir("proj/.codex/skills");
        let targets = vec![
            project(&proj, "claude-code", &pclaude),
            project(&proj, "codex", &pcodex),
        ];
        let store = Store::new(tree.dir("data/Sophia"));
        let run = |sources: &[Source]| {
            let settings = store
                .load_settings_adopting_subscriptions(sources, &targets)
                .unwrap();
            let cells = crate::skills::auto_link_cells(sources, &targets, &settings.auto_links);
            crate::skills::propose_links(sources, &targets, &cells)
                .into_iter()
                .map(|a| a.target_path)
                .collect::<Vec<_>>()
        };
        // 加进来之前：它不是来源，扫描里没有它
        assert!(run(&[]).is_empty());
        let mut settings = store.load_settings().unwrap();
        settings
            .subscriptions
            .entry(pkey(&proj))
            .or_default()
            .insert(normalize(&pclaude));
        store.save_settings(&settings).unwrap();
        let manual = || vec![src(&pclaude, SourceKind::Manual, ".claude")];
        assert!(run(&manual()).is_empty(), "x、y 不该链到 Codex");
        tree.skill("proj/.claude/skills/z");
        assert_eq!(run(&manual()), vec![normalize(&pcodex.join("z"))]);
    }

    /// agent 自己的文件夹还空着（新装的 agent）：先开上、baseline 为空，出现的第一个 skill 也会被同步
    #[test]
    fn the_first_skill_in_an_empty_agent_folder_is_synced_too() {
        let tree = TempTree::new();
        let claude = tree.dir("home/.claude/skills");
        let codex = tree.dir("home/.codex/skills");
        let targets = vec![global("claude-code", &claude), global("codex", &codex)];
        let mut rules = Vec::new();
        assert!(follow_auto_sync(
            &mut rules,
            &Subscriptions::new(),
            &SyncAgents::new(),
            &[],
            &targets,
            &Copies::default()
        ));
        let rule = rules
            .iter()
            .find(|r| r.source == normalize(&claude))
            .unwrap();
        assert_eq!(rule.baseline, Some(BTreeSet::new()));

        tree.skill("home/.claude/skills/x");
        let sources = vec![src(
            &claude,
            SourceKind::HarnessGlobal {
                harness_id: "claude-code".into(),
            },
            "Claude Code",
        )];
        assert!(!follow_auto_sync(
            &mut rules,
            &Subscriptions::new(),
            &SyncAgents::new(),
            &sources,
            &targets,
            &Copies::default()
        ));
        let cells = crate::skills::auto_link_cells(&sources, &targets, &rules);
        let actions = crate::skills::propose_links(&sources, &targets, &cells);
        let made: Vec<PathBuf> = actions.iter().map(|a| a.target_path.clone()).collect();
        assert_eq!(made, vec![normalize(&codex.join("x"))]);
    }

    /// 旧版本关掉自动添加后规则只剩排除名单：升级那一次记成「关」，不替它打开；之后项目里的文件夹被删、
    /// 规则同样只剩排除名单时不再这样认（不是用户关的）；移除这个文件夹后再加回来，又是开的
    #[test]
    fn an_old_rule_left_with_only_exclusions_stays_off() {
        let f = Fixture::new();
        let targets = f.targets();
        let sources = vec![f.universal()];
        let key = f.key();
        let mut rules = vec![AutoLink {
            source: normalize(&f.universal),
            targets: Vec::new(),
            target_excluded: BTreeMap::from([(
                targets[1].id.clone(),
                BTreeSet::from(["a".into()]),
            )]),
            baseline: Some(BTreeSet::from(["a".into()])),
            target_baselines: BTreeMap::new(),
            last_auto: BTreeMap::new(),
            off: BTreeSet::new(),
        }];
        let mut subs: Subscriptions =
            [(key.clone(), BTreeSet::from([normalize(&f.universal)]))].into();
        assert!(adopt_legacy_off(&mut rules));
        follow_auto_sync(
            &mut rules,
            &subs,
            &SyncAgents::new(),
            &sources,
            &targets,
            &Copies::default(),
        );
        let rule = |rules: &[AutoLink]| {
            rules
                .iter()
                .find(|r| r.source == normalize(&f.universal))
                .cloned()
                .unwrap()
        };
        assert!(rule(&rules).off.contains(&key));
        assert!(!rule(&rules)
            .targets
            .iter()
            .any(|t| t.starts_with("project:")));
        // 用户级那边没关过：照常开
        assert!(rule(&rules).targets.contains(&targets[0].id));

        remove(
            &key,
            &normalize(&f.universal).to_string_lossy(),
            &sources,
            &targets,
            &mut subs,
            &mut rules,
            None,
        )
        .unwrap();
        assert!(!rule(&rules).off.contains(&key));
        subs.entry(key.clone())
            .or_default()
            .insert(normalize(&f.universal));
        follow_auto_sync(
            &mut rules,
            &subs,
            &SyncAgents::new(),
            &sources,
            &targets,
            &Copies::default(),
        );
        assert!(rule(&rules).targets.contains(&targets[1].id));

        // 项目里的 agent 文件夹都被删了：规则只剩排除名单，但升级迁移只做一次，不会因此变成「关」
        std::fs::remove_dir_all(f.proj.join(".claude")).unwrap();
        std::fs::remove_dir_all(f.proj.join(".codex")).unwrap();
        let gone = f.targets();
        follow_auto_sync(
            &mut rules,
            &subs,
            &SyncAgents::new(),
            &sources,
            &gone,
            &Copies::default(),
        );
        assert!(!rule(&rules)
            .targets
            .iter()
            .any(|t| t.starts_with("project:")));
        assert!(!rule(&rules).off.contains(&key));
        f.tree.dir("proj/.claude/skills");
        follow_auto_sync(
            &mut rules,
            &subs,
            &SyncAgents::new(),
            &sources,
            &f.targets(),
            &Copies::default(),
        );
        assert!(rule(&rules).targets.contains(&targets[1].id));
    }
}
