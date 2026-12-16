//! 提交状态（#495、#492）：一条 MCP 配置会不会随 git 提交。只在 git 仓库项目里有意义——用户级、不是仓库的项目
//! 永远不出。
//!
//! - 一行（这个项目里的一个服务名）随仓库提交：它所在的项目文件里有一份没被忽略（被跟踪的也算）。Claude Code 的本地
//!   配置（`~/.claude.json` 里这个项目那一段）永远不提交
//! - 改成「不提交」按 agent 选办法：Claude Code 挪到本地配置（本地已有一份就只删 `.mcp.json` 那份）；别的 agent
//!   把各自的项目文件加进 `.gitignore`（锚在项目根的单行，同密钥提醒）。文件已被 git 跟踪的不能改（加进 `.gitignore`
//!   也挡不住，不替用户 `git rm`）
//! - 改回「随仓库提交」：Claude Code 挪回 `.mcp.json`；`.gitignore` 里正好有单独一行精确匹配这个文件的删掉那一行，
//!   被通配、目录、上级或全局规则忽略的不能改
//!
//! `commit_view` 只读（扫描之后命令层填进 `McpOverview::commit`）；`set_commit` 照它的判断做，几步并成一条撤销
//! （`McpUndo::absorb`），中途失败把做过的退回。`move_written_to_local` 给勾了「不随仓库提交」的写入
//! 把刚写进 `.mcp.json` 的那几份挪到本地配置
use super::{
    atomic_write, backup, execute_removal, has_key_values, keyed_names, parse,
    prepare_original_removal, read, record_undo, undo_write, McpLocation, McpOverview,
    McpRemoveItem, McpReport, McpUndo, State, UndoFile,
};
use crate::atomicfile::{self, unsafe_parent, FileState};
use crate::jsonedit::{self, Layout};
use crate::keyhint::{self, GitFacts, IgnoreRule};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const CLAUDE: &str = "claude-code";
/// 提交状态视图并排问 git 的项目一批最多几个（二轮审查）
const PROBE_BATCH: usize = 8;

/// 扫描范围里 git 仓库项目的提交状态。不是仓库的项目、用户级都不在里面
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCommitView {
    /// 是 git 仓库的项目（域 key `project:<路径>`）
    pub repos: Vec<String>,
    /// 这些项目里每个服务名一行
    pub rows: Vec<McpCommitRow>,
}

impl McpCommitView {
    pub fn is_empty(&self) -> bool {
        self.repos.is_empty() && self.rows.is_empty()
    }
}

/// 一个 git 仓库项目里的一个服务：现在随不随仓库提交、两个方向能不能改
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCommitRow {
    pub domain: String,
    pub name: String,
    /// 有一份在会提交的项目文件里
    pub committed: bool,
    /// 会提交的那几份里有像 API Key 的值（`${VAR}` 占位不算）
    pub keyed: bool,
    /// 不提交的那几份（Claude Code 本地配置、被忽略的项目文件）里有像 API Key 的值。界面只给 `keyed` 或它为真的行
    /// 挂钥匙：`keyed`＝API Key 会随仓库提交，否则＝只留在这台电脑上（#577）
    #[serde(default)]
    pub local_keyed: bool,
    /// Claude Code 本地配置与 `.mcp.json` 各有一份（本地那份优先生效）
    pub local_too: bool,
    /// 持有它的每一处（项目文件与 Claude Code 本地配置），按位置的先后
    pub parts: Vec<McpCommitPart>,
    /// 改回「随仓库提交」一处都做不了的原因（只在现在不提交时）；只有几处做不了的不算，那几处见 `McpCommitPart::blocked`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_blocked: Option<McpCommitBlock>,
    /// 改成「不提交」一处都做不了的原因（只在现在随仓库提交时）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub off_blocked: Option<McpCommitBlock>,
    /// 改回「随仓库提交」会让几个**别的**带像 API Key 的值的服务一起随仓库提交（删掉 `.gitignore` 那一行后同一个
    /// 文件里的；不算这一行自己，只在现在不提交时）。浮层「随仓库提交」那一句据此补半句（#495 审查 D4、#599）
    #[serde(default)]
    pub on_keyed_others: usize,
}

/// 持有这个服务的一处
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCommitPart {
    pub location_id: String,
    pub harness_id: String,
    /// 项目里的文件（相对项目根：`.mcp.json`、`.cursor/mcp.json`）；Claude Code 本地配置为空
    pub file: String,
    /// Claude Code 的本地配置
    pub local: bool,
    pub committed: bool,
    /// 切到另一边时这一处做不了（会提交的：文件已被跟踪；不提交的：被规则忽略）。一行涉及几处时照做能做的，
    /// 这几处跳过、提示条说明（产品负责人 2026-10-11）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<McpCommitBlock>,
    /// 现在被忽略时管着它的那条规则原文（`.cursor/`、`/.mcp.json`）：浮层里说现状（「已被 .cursor/ 规则忽略」）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// 改回随仓库提交时要删掉 `.gitignore` 里单独那一行（整个文件里的服务一起提交）：别的 agent 的项目文件被单独
    /// 一行忽略；只在本地配置里的 Claude Code 要挪进的 `.mcp.json` 被单独一行忽略
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unignore: bool,
}

/// 一个方向做不了的原因（句子由界面按它拼，`sentence` 是 core 报错用的那一句）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum McpCommitBlock {
    /// 文件已被 git 跟踪：加进 `.gitignore` 也挡不住
    Tracked { file: String },
    /// 被不是单独一行的规则忽略（通配、没锚定的文件名、目录、上级或全局的规则）：Sophia 不替用户改。
    /// 问不出是哪条时 `rule` 为空
    Rule { file: String, rule: String },
}

impl McpCommitBlock {
    pub(super) fn sentence(&self) -> String {
        match self {
            Self::Tracked { file } => crate::t!("mcp.commit.trackedNamed", file = file),
            Self::Rule { file, rule } if rule.is_empty() => {
                crate::t!("mcp.commit.ruleNamedUnknown", file = file)
            }
            Self::Rule { file, rule } => {
                crate::t!("mcp.commit.ruleNamed", file = file, rule = rule)
            }
        }
    }
}

/// 一个文件的 git 事实与忽略它的规则
#[derive(Debug, Clone, Default)]
struct Facts {
    git: GitFacts,
    rule: Option<IgnoreRule>,
}

impl Facts {
    fn committed(&self) -> bool {
        self.git.in_repo && !self.git.ignored
    }
}

/// 同一次里同一个文件只问一次 git；一个项目里的几个文件先一起问（`load`）
#[derive(Default)]
struct Probe(BTreeMap<PathBuf, Facts>);

impl Probe {
    /// 这个项目的几个项目文件一次问完（#495 审查 D1：每个项目三次 git，不逐文件跑）；不是仓库为 false
    fn load(&mut self, project: &Project) -> bool {
        let files: Vec<&Path> = project
            .places
            .iter()
            .filter(|(_, line)| line.is_some())
            .map(|(l, _)| l.path.as_path())
            .collect();
        let Some(found) = keyhint::probe_project(&project.root, &files) else {
            return false;
        };
        for (file, probe) in files.into_iter().zip(found) {
            self.0.insert(
                file.to_path_buf(),
                Facts {
                    git: probe.git,
                    rule: probe.rule,
                },
            );
        }
        true
    }

    fn facts(&mut self, root: &Path, file: &Path) -> Facts {
        self.0
            .entry(file.to_path_buf())
            .or_insert_with(|| {
                let git = keyhint::probe(file);
                let rule = git
                    .ignored
                    .then(|| keyhint::ignore_rule(root, file))
                    .flatten();
                Facts { git, rule }
            })
            .clone()
    }
}

/// 一个项目里参与提交状态的几处：项目文件，与 Claude Code 的本地配置
struct Project<'a> {
    domain: &'a str,
    root: PathBuf,
    /// (位置, 相对项目根的那一行：`/.mcp.json`、`.cursor/mcp.json`；本地配置为 None)
    places: Vec<(&'a McpLocation, Option<String>)>,
}

impl<'a> Project<'a> {
    fn of(locations: &'a [McpLocation], domain: &'a str) -> Option<Self> {
        let root = Path::new(domain.strip_prefix("project:")?);
        let mut real_root = None;
        let places = locations
            .iter()
            .filter(|l| l.domain == domain)
            .filter_map(|l| {
                if l.selector.is_some() {
                    return (l.harness_id == CLAUDE).then_some((l, None));
                }
                let (root, line) = keyhint::project_line(root, &l.path)?;
                real_root.get_or_insert(root);
                Some((l, Some(line)))
            })
            .collect();
        Some(Self {
            domain,
            root: real_root.unwrap_or_else(|| root.to_path_buf()),
            places,
        })
    }

    /// Claude Code 的 `.mcp.json`
    fn claude_team(&self) -> Option<&'a McpLocation> {
        self.places
            .iter()
            .find(|(l, line)| l.harness_id == CLAUDE && line.is_some())
            .map(|(l, _)| *l)
    }

    fn claude_local(&self) -> Option<&'a McpLocation> {
        self.places
            .iter()
            .find(|(l, line)| l.harness_id == CLAUDE && line.is_none())
            .map(|(l, _)| *l)
    }
}

fn bare(line: &str) -> String {
    line.trim_start_matches('/').to_owned()
}

/// 每个位置里有哪些服务名
type Holdings = BTreeMap<String, BTreeSet<String>>;

fn holdings_of(overview: &McpOverview) -> Holdings {
    let mut out = Holdings::new();
    for entry in &overview.entries {
        out.entry(entry.source_id.clone())
            .or_default()
            .insert(entry.name.clone());
    }
    out
}

/// 扫描范围里 git 仓库项目的提交状态（只读，问 git）。`overview` 是这次的扫描结果：哪一处有哪个服务按它
pub fn commit_view(overview: &McpOverview) -> McpCommitView {
    let domains: BTreeSet<&str> = overview
        .locations
        .iter()
        .map(|l| l.domain.as_str())
        .filter(|d| d.starts_with("project:"))
        .collect();
    let holdings = holdings_of(overview);
    let projects: Vec<Project> = domains
        .into_iter()
        .filter_map(|domain| Project::of(&overview.locations, domain))
        .collect();
    // 每个项目问 git 的那几次互不相干：各项目并排问（每次 git 都要起进程，/usr/bin/git 还要过 xcrun，逐个问太慢）。
    // 一批最多 `PROBE_BATCH` 个，项目多时不一下子起一大堆进程
    let probes: Vec<Option<Probe>> = projects
        .chunks(PROBE_BATCH)
        .flat_map(|batch| {
            std::thread::scope(|scope| {
                let handles: Vec<_> = batch
                    .iter()
                    .map(|project| {
                        scope.spawn(move || {
                            let mut probe = Probe::default();
                            probe.load(project).then_some(probe)
                        })
                    })
                    .collect();
                handles
                    .into_iter()
                    .map(|h| h.join().unwrap_or(None))
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    let mut view = McpCommitView::default();
    for (project, probe) in projects.iter().zip(probes) {
        let Some(mut probe) = probe else {
            continue;
        };
        view.repos.push(project.domain.to_owned());
        let names: BTreeSet<&String> = project
            .places
            .iter()
            .flat_map(|(l, _)| holdings.get(&l.id).into_iter().flatten())
            .collect();
        for name in names {
            if let Some(row) = row_of(project, name, &holdings, &mut probe) {
                view.rows.push(row);
            }
        }
    }
    view
}

/// 这个项目里 `name` 这一行的提交状态；没有一处持有它为 None
fn row_of(
    project: &Project,
    name: &str,
    holdings: &Holdings,
    probe: &mut Probe,
) -> Option<McpCommitRow> {
    let holds = |l: &McpLocation| holdings.get(&l.id).is_some_and(|n| n.contains(name));
    let mut parts = Vec::new();
    let mut keyed = false;
    let mut local_keyed = false;
    for (location, line) in &project.places {
        if !holds(location) {
            continue;
        }
        let has_key = || parse(location).values.get(name).is_some_and(has_key_values);
        let Some(line) = line else {
            local_keyed |= has_key();
            parts.push(McpCommitPart {
                location_id: location.id.clone(),
                harness_id: location.harness_id.clone(),
                file: String::new(),
                local: true,
                committed: false,
                blocked: None,
                rule: None,
                unignore: false,
            });
            continue;
        };
        let facts = probe.facts(&project.root, &location.path);
        let committed = facts.committed();
        let blocked = if committed {
            keyed |= has_key();
            // Claude Code 挪到本地配置，文件被跟踪也挡得住；别的只能加 .gitignore
            (facts.git.tracked && location.harness_id != CLAUDE)
                .then(|| McpCommitBlock::Tracked { file: bare(line) })
        } else {
            local_keyed |= has_key();
            blocked_rule(line, &facts)
        };
        let ignored = !committed && facts.git.ignored;
        parts.push(McpCommitPart {
            location_id: location.id.clone(),
            harness_id: location.harness_id.clone(),
            file: bare(line),
            local: false,
            committed,
            unignore: ignored && blocked.is_none(),
            rule: if ignored {
                facts.rule.as_ref().map(|r| r.pattern.clone())
            } else {
                None
            },
            blocked,
        });
    }
    if parts.is_empty() {
        return None;
    }
    let local_too =
        parts.iter().any(|p| p.local) && parts.iter().any(|p| !p.local && p.harness_id == CLAUDE);
    // 只在本地配置里：改回随仓库提交＝挪回 .mcp.json，它被规则忽略就挪了也不提交
    if !local_too {
        if let Some(part) = parts.iter_mut().find(|p| p.local) {
            if let Some((team, Some(line))) = project
                .claude_team()
                .and_then(|t| project.places.iter().find(|(l, _)| l.id == t.id))
            {
                let facts = probe.facts(&project.root, &team.path);
                if !facts.committed() {
                    part.blocked = blocked_rule(line, &facts);
                    part.unignore = facts.git.ignored && part.blocked.is_none();
                }
            }
        }
    }
    let committed = parts.iter().any(|p| p.committed);
    // 这个方向上要动的几处：随仓库提交的（改成不提交时）、不提交的（改回时；两份都有时本地那份不用动）
    let moving: Vec<&McpCommitPart> = parts
        .iter()
        .filter(|p| p.committed == committed && !(p.local && local_too))
        .collect();
    let all_blocked = !moving.is_empty() && moving.iter().all(|p| p.blocked.is_some());
    let first = if all_blocked {
        moving[0].blocked.clone()
    } else {
        None
    };
    // 改回随仓库提交会带上的、别的有像 API Key 的值的服务：删 .gitignore 那一行时整个文件一起（这一项自己不算）
    let mut on_keyed: BTreeSet<String> = BTreeSet::new();
    if !committed {
        let at = |id: &str| {
            project
                .places
                .iter()
                .find(|(l, _)| l.id == id)
                .map(|(l, _)| *l)
        };
        for part in moving.iter().filter(|p| p.blocked.is_none()) {
            let Some(location) = at(&part.location_id) else {
                continue;
            };
            if part.local {
                if part.unignore {
                    if let Some(team) = project.claude_team() {
                        on_keyed.extend(keyed_names(team));
                    }
                }
            } else if part.unignore {
                on_keyed.extend(keyed_names(location));
            }
        }
    }
    Some(McpCommitRow {
        domain: project.domain.to_owned(),
        name: name.to_owned(),
        committed,
        keyed: committed && keyed,
        local_keyed,
        local_too,
        on_blocked: if committed { None } else { first.clone() },
        off_blocked: if committed { first } else { None },
        on_keyed_others: on_keyed.iter().filter(|n| *n != name).count(),
        parts,
    })
}

/// 没提交的一份要改回提交：被忽略、又不是单独一行精确匹配的，说是哪条规则
fn blocked_rule(line: &str, facts: &Facts) -> Option<McpCommitBlock> {
    if !facts.git.in_repo || !facts.git.ignored {
        return None;
    }
    match &facts.rule {
        Some(rule) if rule.exact => None,
        Some(rule) => Some(McpCommitBlock::Rule {
            file: bare(line),
            rule: rule.pattern.clone(),
        }),
        // 问不出是哪条（git 出错）：不替用户改
        None => Some(McpCommitBlock::Rule {
            file: bare(line),
            rule: String::new(),
        }),
    }
}

/// 把 `domain` 项目里 `name` 这一行改成随仓库提交（`commit`）或不提交，作用于这一行涉及的每个 agent，各用各的办法。
/// 按 `commit_view` 的判断现查一次：一处都做不了的报原因、什么都不动；只有几处做不了的照做能做的，跳过的那几处记进
/// `McpReport::commit_skipped`（提示条说哪一家没改成）；已经是那样的什么都不做。几步（Claude Code 挪一份、项目根
/// `.gitignore` 一次加几行或删行）并成报告里的一条撤销；中途失败把做过的退回再报错。会写 `~/.claude.json` 与项目文件：
/// 调用方先拿 `config_lock`
pub fn set_commit(
    locations: &[McpLocation],
    domain: &str,
    name: &str,
    commit: bool,
    backups: &Path,
) -> Result<McpReport, String> {
    let mut probe = Probe::default();
    let project = Project::of(locations, domain).filter(|p| probe.load(p));
    let Some(project) = project else {
        return Err(crate::t!("mcp.commit.notRepo"));
    };
    let mut holdings = Holdings::new();
    for (location, _) in &project.places {
        holdings.insert(
            location.id.clone(),
            parse(location).values.into_keys().collect(),
        );
    }
    let Some(row) = row_of(&project, name, &holdings, &mut probe) else {
        return Err(crate::t!("mcp.source.alreadyGone"));
    };
    if row.committed == commit {
        return Ok(McpReport::default());
    }
    if let Some(block) = if commit {
        &row.on_blocked
    } else {
        &row.off_blocked
    } {
        return Err(block.sentence());
    }
    let mut report = McpReport::default();
    let done = if commit {
        commit_on(locations, &project, &row, &mut probe, &mut report, backups)
    } else {
        commit_off(locations, &project, &row, &mut report, backups)
    };
    if let Err(error) = done {
        // 退回做过的几步；退不回的那几份照实留着，并照实说（撤销记录随报告丢掉）
        return Err(not_rolled_back(&report.undo, &error).unwrap_or(error));
    }
    // 照做的几处到头来一处都没动成（删了那一行仍被别的规则管着）：照实报原因
    if report.undo.is_empty() {
        if let Some(block) = report.commit_skipped.first() {
            return Err(block.sentence());
        }
    }
    Ok(report)
}

fn location<'a>(locations: &'a [McpLocation], id: &str) -> Option<&'a McpLocation> {
    locations.iter().find(|l| l.id == id)
}

/// 改成不提交：Claude Code 的 `.mcp.json` 那份挪到本地配置（本地已有就只删它），别的项目文件一次加进项目根的
/// `.gitignore`（几个 agent 共用一个，行不重复）。已被跟踪的跳过
fn commit_off(
    locations: &[McpLocation],
    project: &Project,
    row: &McpCommitRow,
    report: &mut McpReport,
    backups: &Path,
) -> Result<(), String> {
    let mut ignore: Vec<&McpLocation> = Vec::new();
    for part in row.parts.iter().filter(|p| p.committed) {
        if let Some(block) = &part.blocked {
            report.commit_skipped.push(block.clone());
            continue;
        }
        let Some(at) = location(locations, &part.location_id) else {
            continue;
        };
        if part.harness_id == CLAUDE {
            if row.local_too {
                remove_one(locations, at, &row.name, report, backups)?;
            } else {
                let local = project
                    .claude_local()
                    .ok_or_else(|| crate::t!("mcp.target.noConfig", agent = "Claude Code"))?;
                move_one(locations, at, local, &row.name, report, backups)?;
            }
        } else {
            ignore.push(at);
        }
    }
    ignore_all(project, &ignore, report, backups)
}

/// 改回随仓库提交：只在本地配置里的 Claude Code 挪回 `.mcp.json`；被单独一行忽略的文件删掉那一行。被规则忽略的跳过；
/// 删了那一行仍被别的规则管着的退回那一步、也算跳过
fn commit_on(
    locations: &[McpLocation],
    project: &Project,
    row: &McpCommitRow,
    probe: &mut Probe,
    report: &mut McpReport,
    backups: &Path,
) -> Result<(), String> {
    let mut unignore: Vec<&McpLocation> = Vec::new();
    for part in &row.parts {
        if part.local && row.local_too {
            continue;
        }
        if let Some(block) = &part.blocked {
            report.commit_skipped.push(block.clone());
            continue;
        }
        let Some(at) = location(locations, &part.location_id) else {
            continue;
        };
        if part.local {
            let team = project
                .claude_team()
                .ok_or_else(|| crate::t!("mcp.target.noConfig", agent = "Claude Code"))?;
            move_one(locations, at, team, &row.name, report, backups)?;
            if !probe.facts(&project.root, &team.path).committed()
                && !unignore.iter().any(|l| l.path == team.path)
            {
                unignore.push(team);
            }
        } else if !unignore.iter().any(|l| l.path == at.path) {
            unignore.push(at);
        }
    }
    for at in unignore {
        if let Err(block) = unignore_one(project, at, report, backups)? {
            report.commit_skipped.push(block);
        }
    }
    Ok(())
}

/// 把 `name` 从 `from` 挪到 `to`（Claude Code 的本地配置 ⇄ `.mcp.json`，同一种写法）：先写进去、再从原处删掉，
/// 两步的撤销都并进 `report`。按原文挪（#495 审查 D2）：用 `jsonedit` 取出这一项的原文，原样插进去——不重新序列化、
/// 不重排键；多行的原文按目标文件那一层的缩进重排行首，目标那一层是紧凑一行的就挤成一行；新建的文件是规整的
/// 多行排版
fn move_one(
    locations: &[McpLocation],
    from: &McpLocation,
    to: &McpLocation,
    name: &str,
    report: &mut McpReport,
    backups: &Path,
) -> Result<(), String> {
    let gone = || crate::t!("mcp.source.alreadyGone");
    let FileState::Present(source) = atomicfile::read_state(&from.path).map_err(|_| gone())? else {
        return Err(gone());
    };
    let raw = jsonedit::get(&source.bytes, &member_path(from, name))
        .ok()
        .flatten()
        .ok_or_else(gone)?
        .to_vec();
    let target = read(&to.path);
    let base = match &target {
        State::Missing => b"{}".to_vec(),
        State::Present(snap) => snap.bytes.clone(),
        _ => return Err(crate::t!("mcp.reason.targetUnreadable")),
    };
    if unsafe_parent(&to.path) {
        return Err(crate::t!("mcp.issue.parentSymlink"));
    }
    if jsonedit::get(&base, &member_path(to, name))
        .ok()
        .flatten()
        .is_some()
    {
        return Err(crate::t!("mcp.write.nothingNew"));
    }
    let bytes = insert_raw(&base, &container_path(to), name, &raw)
        .map_err(|_| crate::t!("mcp.write.afterMismatch"))?;
    let backup_path = match &target {
        State::Present(snap) => Some(backup(&to.path, snap, backups).map_err(|e| {
            super::write_failed(&to.path, &e, || crate::t!("mcp.report.atomicWriteFailed")).0
        })?),
        _ => None,
    };
    atomic_write(&to.path, &bytes, &target).map_err(|e| {
        super::write_failed(&to.path, &e, || crate::t!("mcp.report.atomicWriteFailed")).0
    })?;
    let mut step = McpReport::default();
    record_undo(&mut step, &to.path, &target, backup_path, &bytes);
    #[cfg(test)]
    move_hook(MoveStage::TargetWritten);
    // 删原处之前读回目标、确认那一条还在（#551）：运行中的 Claude Code 会拿旧内容整份写回 ~/.claude.json，
    // 挪进去的那份被冲掉了还照删原处，两边就都没了
    let overwritten = || crate::t!("mcp.commit.targetOverwritten", file = shown(&to.path));
    if !holds(to, name, &raw) {
        // 写进去的那份已不在磁盘上：等于没挪，原处那份留着；这一步不进撤销
        return Err(overwritten());
    }
    if step.undo.blocked {
        // 读回的不是刚写的那份（随即又被改过）：那一条在，但这一步撤不了，原处那份不删（两份都在）
        report.undo.absorb(step.undo);
        return Err(crate::t!(
            "mcp.commit.targetChangedKept",
            file = shown(&to.path)
        ));
    }
    let mut removal = McpReport::default();
    let removed = remove_one(locations, from, name, &mut removal, backups);
    #[cfg(test)]
    move_hook(MoveStage::SourceRemoved);
    if removed.is_ok() && !holds(to, name, &raw) {
        // 原处删了之后目标那份被冲掉：把原处那份放回。目标那一步已被别人的写入盖掉，不进撤销
        return Err(not_rolled_back(&removal.undo, &overwritten()).unwrap_or_else(overwritten));
    }
    report.undo.absorb(step.undo);
    report.undo.absorb(removal.undo);
    report.entries.append(&mut removal.entries);
    removed
}

/// 测试里模拟别的程序在 `move_one` 的两步之间改文件：线程起跑早晚说不准，靠它才能确定地落在核实之前
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MoveStage {
    /// 目标写完、读回核实之前
    TargetWritten,
    /// 原处删完、再次核实之前
    SourceRemoved,
}

#[cfg(test)]
type MoveHook = Box<dyn FnMut(MoveStage)>;

#[cfg(test)]
thread_local! {
    static MOVE_HOOK: std::cell::RefCell<Option<MoveHook>> = const { std::cell::RefCell::new(None) };
}

/// 在 `f` 里每到一个 `MoveStage` 调一次 `hook`（只在本线程，并行的测试互不影响），结束即拿掉
#[cfg(test)]
fn with_move_hook<T>(hook: impl FnMut(MoveStage) + 'static, f: impl FnOnce() -> T) -> T {
    struct Clear;
    impl Drop for Clear {
        fn drop(&mut self) {
            MOVE_HOOK.with(|h| *h.borrow_mut() = None);
        }
    }
    MOVE_HOOK.with(|h| *h.borrow_mut() = Some(Box::new(hook)));
    let _clear = Clear;
    f()
}

#[cfg(test)]
fn move_hook(stage: MoveStage) {
    MOVE_HOOK.with(|h| {
        if let Some(hook) = h.borrow_mut().as_mut() {
            hook(stage)
        }
    });
}

/// `at` 里此刻有 `name`、值就是挪进去的原文 `raw`（按 JSON 值比，不比排版）
fn holds(at: &McpLocation, name: &str, raw: &[u8]) -> bool {
    let Ok(FileState::Present(snap)) = atomicfile::read_state(&at.path) else {
        return false;
    };
    let Ok(Some(now)) = jsonedit::get(&snap.bytes, &member_path(at, name)) else {
        return false;
    };
    let value = |text: &[u8]| serde_json::from_slice::<serde_json::Value>(text).ok();
    value(now).is_some_and(|now| Some(now) == value(raw))
}

/// 中途失败、退回做过的几步（#551）：退成了为 None；没退成的（之后被别人改过、写不回去）照实说哪几个文件改了没退回、
/// 备份在哪，接在 `reason` 后面——不能只进日志、让界面说成没改动
fn not_rolled_back(undo: &McpUndo, reason: &str) -> Option<String> {
    let back = undo_write(undo);
    if back.outcome == "undone" {
        return None;
    }
    log::warn!("commit-rollback: {}", back.message);
    let left: Vec<_> = back
        .files
        .iter()
        .filter(|f| !matches!(f.outcome.as_str(), "restored" | "removed"))
        .collect();
    let files: Vec<String> = left.iter().map(|f| shown(&f.target_path)).collect();
    let files = crate::i18n::list_text(&files, crate::i18n::ListStyle::Enum);
    let backups: Vec<String> = left
        .iter()
        .filter_map(|f| f.backup_path.as_deref().map(shown))
        .collect();
    Some(if backups.is_empty() {
        crate::t!(
            "mcp.commit.notRolledBackNew",
            reason = reason,
            files = files
        )
    } else {
        crate::t!(
            "mcp.commit.notRolledBack",
            reason = reason,
            files = files,
            backups = crate::i18n::list_text(&backups, crate::i18n::ListStyle::Enum)
        )
    })
}

/// 句子里的路径：主目录下的写成 `~/…`（界面上的路径都这么写，同 `patch.rs`）
fn shown(path: &Path) -> String {
    dirs::home_dir()
        .and_then(|home| path.strip_prefix(home).ok().map(Path::to_path_buf))
        .map_or_else(
            || path.display().to_string(),
            |rest| format!("~/{}", rest.display()),
        )
}

/// 这个位置里服务所在的那一层：本地配置是 `projects.<项目>.mcpServers`，别的是根上的 `mcpServers`
fn container_path(at: &McpLocation) -> Vec<&str> {
    match &at.selector {
        Some(project) => vec!["projects", project.as_str(), "mcpServers"],
        None => vec!["mcpServers"],
    }
}

fn member_path<'a>(at: &'a McpLocation, name: &'a str) -> Vec<&'a str> {
    let mut path = container_path(at);
    path.push(name);
    path
}

/// 把一项的原文 `raw` 插进 `path` 那一层：那一层是紧凑一行的照紧凑写（原文挤成一行，只去掉字符串外的空白）；
/// 那一层还没有或是空的，看整个文件——整个文件写在一行里也照紧凑写（二轮审查）。
/// 多行的另起一行，多行原文的续行按插进去那一行的缩进重排
fn insert_raw(
    base: &[u8],
    path: &[&str],
    name: &str,
    raw: &[u8],
) -> Result<Vec<u8>, jsonedit::Error> {
    let container = jsonedit::get(base, path)?;
    let one_line = |text: &[u8]| !text.trim_ascii_end().contains(&b'\n');
    let compact = match container {
        Some(text) if minify(text) != b"{}" => one_line(text),
        _ => one_line(base),
    };
    let flat = minify(raw);
    if compact {
        return jsonedit::insert(base, path, &[(name, &flat)], Layout::Compact);
    }
    let multi = raw.contains(&b'\n');
    let first = if multi { flat.as_slice() } else { raw };
    let out = jsonedit::insert(base, path, &[(name, first)], Layout::Pretty)?;
    if !multi {
        return Ok(out);
    }
    let mut full: Vec<&str> = path.to_vec();
    full.push(name);
    let value = jsonedit::get(&out, &full)?.ok_or(jsonedit::Error::Mismatch)?;
    let start = value.as_ptr() as usize - out.as_ptr() as usize;
    let line = out[..start]
        .iter()
        .rposition(|b| *b == b'\n')
        .map_or(0, |i| i + 1);
    let indent: Vec<u8> = out[line..start]
        .iter()
        .take_while(|b| **b == b' ' || **b == b'\t')
        .copied()
        .collect();
    let text = reindent(raw, &indent, jsonedit::newline(base));
    jsonedit::replace(&out, &full, &text)
}

/// 多行原文换一个缩进：以最后一行（收尾的括号）的行首空白为原来的基准，续行去掉它、再补上 `indent`
fn reindent(raw: &[u8], indent: &[u8], nl: &str) -> Vec<u8> {
    let lines: Vec<&[u8]> = raw
        .split(|b| *b == b'\n')
        .map(|l| l.strip_suffix(b"\r").unwrap_or(l))
        .collect();
    let base: Vec<u8> = lines
        .last()
        .map(|l| {
            l.iter()
                .take_while(|b| **b == b' ' || **b == b'\t')
                .copied()
                .collect()
        })
        .unwrap_or_default();
    let mut out = Vec::with_capacity(raw.len());
    for (i, line) in lines.iter().enumerate() {
        if i > 0 {
            out.extend_from_slice(nl.as_bytes());
            out.extend_from_slice(indent);
            out.extend_from_slice(line.strip_prefix(base.as_slice()).unwrap_or(line));
        } else {
            out.extend_from_slice(line);
        }
    }
    out
}

/// 去掉字符串外的空白（键序、值、转义原样）
fn minify(text: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    let (mut in_string, mut escaped) = (false, false);
    for &b in text {
        if in_string {
            out.push(b);
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
        } else if b == b'"' {
            in_string = true;
            out.push(b);
        } else if !b.is_ascii_whitespace() {
            out.push(b);
        }
    }
    out
}

/// 这次操作新建的 `.mcp.json`（`created`）被挪空了——只剩空的 `mcpServers`——又没被跟踪：一并删掉文件，撤销并进
/// `report`（#495 审查 D3）。原本就有的文件挪空了不删
fn drop_if_emptied(at: &McpLocation, created: bool, report: &mut McpReport) {
    if !created || at.selector.is_some() {
        return;
    }
    let Ok(FileState::Present(snap)) = atomicfile::read_state(&at.path) else {
        return;
    };
    let emptied = jsonedit::parse(&snap.bytes).is_ok_and(|root| {
        root.iter().all(|(key, value)| {
            key == "mcpServers" && value.as_object().is_some_and(|m| m.is_empty())
        })
    });
    if !emptied || keyhint::probe(&at.path).tracked || atomicfile::safe_parent(&at.path).is_err() {
        return;
    }
    // 问 git 的这会儿被改过就不删（二轮审查）
    let snap = FileState::Present(snap);
    if !atomicfile::same(&at.path, &snap) || std::fs::remove_file(&at.path).is_err() {
        return;
    }
    let mut undo = McpUndo::default();
    undo.files.push(UndoFile {
        target: at.path.clone(),
        before: snap,
        backup_path: None,
        written: FileState::Missing,
    });
    report.undo.absorb(undo);
}

/// 这一步之前（同一条撤销里）是不是新建了这个文件
fn created_in(undo: &McpUndo, path: &Path) -> bool {
    undo.files
        .iter()
        .any(|f| f.target == path && f.before == FileState::Missing)
}

/// 从 `at` 里删掉 `name`，撤销并进 `report`
fn remove_one(
    locations: &[McpLocation],
    at: &McpLocation,
    name: &str,
    report: &mut McpReport,
    backups: &Path,
) -> Result<(), String> {
    let plan = prepare_original_removal(
        locations,
        &[McpRemoveItem {
            location_id: at.id.clone(),
            name: name.to_owned(),
        }],
    );
    let mut removed = execute_removal(plan, backups);
    let ok = removed.entries.iter().any(|e| e.outcome == "removed");
    report.undo.absorb(std::mem::take(&mut removed.undo));
    let message = removed
        .entries
        .iter()
        .find(|e| e.outcome != "removed")
        .map(|e| e.message.clone());
    report.entries.append(&mut removed.entries);
    if ok {
        Ok(())
    } else {
        Err(message.unwrap_or_else(|| crate::t!("mcp.delete.noChange")))
    }
}

/// 把这几处的文件一次加进项目根的 `.gitignore`（已有的、重复的不加）；已被跟踪、已被忽略的先剔掉
fn ignore_all(
    project: &Project,
    at: &[&McpLocation],
    report: &mut McpReport,
    backups: &Path,
) -> Result<(), String> {
    let wanted: Vec<&McpLocation> = at
        .iter()
        .copied()
        .filter(|l| {
            let facts = keyhint::probe(&l.path);
            facts.in_repo && !facts.ignored && !facts.tracked
        })
        .collect();
    if wanted.is_empty() {
        return Ok(());
    }
    let files: Vec<&Path> = wanted.iter().map(|l| l.path.as_path()).collect();
    match keyhint::add_all_to_gitignore(&project.root, &files, backups) {
        Ok(Some(edit)) => {
            let mut undo = McpUndo::default();
            undo.record_edit(edit);
            for l in wanted {
                undo.guard_keys(l.clone(), keyed_names(l));
            }
            report.undo.absorb(undo);
            Ok(())
        }
        Ok(None) => Ok(()),
        Err(error) => Err(super::keyhints::gitignore_failed(
            &project.root.join(".gitignore"),
            &error,
        )),
    }
}

/// 从项目根的 `.gitignore` 里删掉单独精确匹配 `at` 的文件的那一行。没有这样的行、删了还被别的规则忽略的（退回原样）
/// 给出那条规则（`Ok(Err(..))`，算跳过）；写不成为 `Err`
fn unignore_one(
    project: &Project,
    at: &McpLocation,
    report: &mut McpReport,
    backups: &Path,
) -> Result<Result<(), McpCommitBlock>, String> {
    let line = keyhint::gitignore_line(&project.root, &at.path).unwrap_or_default();
    let blocked = |rule: Option<IgnoreRule>| McpCommitBlock::Rule {
        file: bare(&line),
        rule: rule.map(|r| r.pattern).unwrap_or_default(),
    };
    if !keyhint::probe(&at.path).ignored {
        return Ok(Ok(()));
    }
    let edit = match keyhint::remove_from_gitignore(&project.root, &at.path, backups) {
        Ok(Some(edit)) => edit,
        Ok(None) => return Ok(Err(blocked(keyhint::ignore_rule(&project.root, &at.path)))),
        Err(error) => {
            return Err(super::keyhints::gitignore_failed(
                &project.root.join(".gitignore"),
                &error,
            ))
        }
    };
    let mut undo = McpUndo::default();
    undo.record_edit(edit);
    if keyhint::probe(&at.path).ignored {
        // 还有别的规则管着它：这一行删了也没用，原样退回；退不回的照实报错（整次退回）
        let block = blocked(keyhint::ignore_rule(&project.root, &at.path));
        if let Some(said) = not_rolled_back(&undo, &block.sentence()) {
            return Err(said);
        }
        return Ok(Err(block));
    }
    report.undo.absorb(undo);
    Ok(Ok(()))
}

/// 勾了「不随仓库提交」、刚写进 Claude Code `.mcp.json` 的那几份（`McpReport::uncommit_local` 记的位置，
/// 名字取报告里写成、改成的条目）挪到同一个项目的本地配置：撤销并进同一条（`report.undo`），撤一次全部退回。
/// 本地已有同名的只删 `.mcp.json` 那份。挪不成的照实留在 `.mcp.json`，报告记 `key_exposed`
pub fn move_written_to_local(locations: &[McpLocation], report: &mut McpReport, backups: &Path) {
    let targets = std::mem::take(&mut report.uncommit_local);
    for target in targets {
        let Some(team) = location(locations, &target) else {
            continue;
        };
        let Some(local) = locations
            .iter()
            .find(|l| l.domain == team.domain && l.harness_id == CLAUDE && l.selector.is_some())
        else {
            continue;
        };
        let names: BTreeSet<String> = report
            .entries
            .iter()
            .filter(|e| e.target_id == target && e.outcome == "created")
            .map(|e| e.name.clone())
            .collect();
        let held: BTreeSet<String> = parse(local).values.into_keys().collect();
        for name in names {
            let mut step = McpReport::default();
            let done = if held.contains(&name) {
                remove_one(locations, team, &name, &mut step, backups)
            } else {
                move_one(locations, team, local, &name, &mut step, backups)
            };
            match done {
                Ok(()) => report.undo.absorb(std::mem::take(&mut step.undo)),
                Err(error) => {
                    // 退不回的照实说（提示条原因的位置）
                    if let Some(said) = not_rolled_back(&step.undo, &error) {
                        report.gitignore_failed = Some(said);
                    }
                    report.key_exposed = true;
                    report.ignorable.push(target.clone());
                }
            }
        }
        // 这次写入新建的 .mcp.json 挪空了：一并删掉（同一条撤销）
        let created = created_in(&report.undo, &team.path);
        drop_if_emptied(team, created, report);
    }
}

/// 写成之后提示条上的「改为不提交」（#492）：刚写进项目文件的这几项改成不提交——Claude Code 的 `.mcp.json` 挪到
/// 本地配置，别的项目文件加进 `.gitignore`（已被跟踪的不加，记 `key_tracked`）。撤销并成报告里的一条（`undo`），
/// 命令层再把它并进那次写入的撤销。`created`：那次写入新建的文件（`McpUndo::created_untouched`）——这样的 `.mcp.json`
/// 挪空了一并删掉
pub fn uncommit_written(
    locations: &[McpLocation],
    items: &[McpRemoveItem],
    created: &[PathBuf],
    backups: &Path,
) -> McpReport {
    let mut report = McpReport::default();
    let mut ignored: BTreeSet<String> = BTreeSet::new();
    for item in items {
        let Some(at) = location(locations, &item.location_id) else {
            continue;
        };
        let Some(project) = Project::of(locations, &at.domain) else {
            continue;
        };
        if at.selector.is_some() || keyhint::project_line(&project.root, &at.path).is_none() {
            continue;
        }
        let mut step = McpReport::default();
        let done = if at.harness_id == CLAUDE {
            let Some(local) = project.claude_local() else {
                continue;
            };
            if parse(local).values.contains_key(&item.name) {
                remove_one(locations, at, &item.name, &mut step, backups)
            } else {
                move_one(locations, at, local, &item.name, &mut step, backups)
            }
        } else {
            if !ignored.insert(at.id.clone()) {
                continue;
            }
            if keyhint::probe(&at.path).tracked {
                report.key_tracked = true;
                report.tracked_targets.push(at.id.clone());
                continue;
            }
            ignore_all(&project, &[at], &mut step, backups)
        };
        match done {
            Ok(()) => {
                report.undo.absorb(std::mem::take(&mut step.undo));
                if at.harness_id == CLAUDE {
                    let fresh = created.contains(&at.path) || created_in(&report.undo, &at.path);
                    drop_if_emptied(at, fresh, &mut report);
                }
            }
            Err(message) => {
                report.gitignore_failed =
                    Some(not_rolled_back(&step.undo, &message).unwrap_or(message));
            }
        }
    }
    report
}

#[cfg(test)]
#[path = "commit_tests.rs"]
mod tests;
