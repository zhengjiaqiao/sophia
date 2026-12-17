//! Tauri 命令层：每个命令一行调 core，错误统一转 String
mod app_update;
mod appearance;
mod autostart;
mod cmd_error;
mod diagnostics;
mod file_commands;
mod fileowner;
mod gateway;
mod language;
mod market;
mod menu;
mod net_kind;
mod providers;
mod quit;
// 自动上报（spec 2026-10-04-reporting-feedback）
mod report;
// 应用内反馈（同一份 spec R12–R14）：与自动上报同一个接收服务
mod feedback;
mod tray;
mod undo_log;
mod usage;
mod watch;

pub use diagnostics::install_panic_hook;
pub use gateway::cli as gateway_cli;

use serde::Serialize;
use sophia_core::copies;
use sophia_core::discovery::{self, Env};
use sophia_core::fs::normalize;
use sophia_core::mcp::sources as mcp_sources;
use sophia_core::models::*;
use sophia_core::skill_scope;
use sophia_core::skills;
use sophia_core::store::Store;
use sophia_core::subscriptions;
use sophia_core::sync;
use std::collections::BTreeSet;
#[cfg(debug_assertions)]
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::Emitter;

struct AppState {
    store: Store,
    /// 当前的文件系统监视，随每次扫描的目录集合重建
    watcher: Mutex<Option<watch::Watcher>>,
    /// 最近一轮 `scan_all` 算出的 skill 那一半监视目录；`scan_mcp` 重建监视时沿用它，不为此再扫一遍 skill
    skill_watch: Mutex<Option<BTreeSet<PathBuf>>>,
    mcp_plan: Mutex<Option<(String, sophia_core::mcp::PreparedPlan)>>,
    next_mcp_plan: AtomicU64,
    /// MCP 写入的撤销记录，按随机 id 存在内存里：前端只拿 id，碰不到路径和快照。
    /// 下一次写到同一文件时旧记录失效（那次写会留新备份、换新指纹），用过一次即删，退出即丢
    mcp_undo: Mutex<Vec<(String, sophia_core::mcp::McpUndo)>>,
    next_mcp_undo: AtomicU64,
    /// 待确认的删本体计划：「全部删除」那份与点原件格时「只从这个 agent 删除」那份（#481）。计划必须留在服务端：
    /// 要不要确认（`DeleteSourcePlan.ask`）、`in_git`（只留这份不代删仓库里的）是安全闸门，让它在前端转一圈就等于可以被改掉
    delete_plan: Mutex<Option<(String, DeleteSourcePlan, Option<DeleteSourcePlan>)>>,
    next_delete_plan: AtomicU64,
    /// 最近一次删原件的撤销记录（DESIGN「删除原件」撤销怎么做到）：前端只拿 id。
    /// 只留一条；它那一窗提示条消失（`release_undo`）、下一次删原件、退出时作废，暂存的原件当场移进废纸篓
    delete_undo: Mutex<Option<(String, sync::DeleteUndo)>>,
    /// 最近一次单点点 ● 的撤销记录（#487）：前端只拿 id，只留一条
    unlink_undo: Mutex<Option<(String, sync::UnlinkUndo)>>,
    /// 这次运行里撤链时从 `info/exclude` 去掉的、自动同步加的行（#638）：撤销把链接建回来时照它加回
    recent_unexcludes: Mutex<skill_scope::RemovedExcludes>,
    /// 修改生效范围（#498）待执行的计划：同删原件，计划留在服务端（闸门要的事实不在前端转一圈）。
    /// 弹窗每改一次选择算一份，按 `plan_id` 存最近 `SCOPE_PLANS` 份（旧的淘汰）：换去又换回、回答先后颠倒时手上的计划号仍取得到
    scope_plan: Mutex<Vec<(String, skill_scope::ScopePlan)>>,
    /// 最近一次修改生效范围的撤销记录：前端只拿 id，只留一条（同删原件）；它那一窗提示条消失（`release_undo`）、
    /// 下一次修改生效范围、退出时作废，暂存的当场移进废纸篓
    scope_undo: Mutex<Option<(String, skill_scope::ScopeUndo)>>,
    /// 同一进程里写 ~/.codex/config.toml 的路径（MCP 同步、模型页）共用这把锁，避免互相撞出“配置已变化”。
    /// 跨进程仍靠 atomicfile 的写前写后校验兜底。
    config_lock: std::sync::Arc<tokio::sync::Mutex<()>>,
    /// 模型网关；仅 macOS 上有
    gateway: Option<std::sync::Arc<sophia_gateway::app::App>>,
    /// 上次是不是意外退出的（spec 2026-10-04-local-diagnostics R8），setup 时判定
    last_exit_unexpected: std::sync::atomic::AtomicBool,
    /// 这次启动时设置文件坏了、已另存并重置（spec S7）：界面提示一次
    settings_repaired: std::sync::atomic::AtomicBool,
}

/// 一个产品（GLOSSARY「产品」）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HarnessStatus {
    id: String,
    display_name: String,
    /// 品牌 id 与品牌名（#251）：设置按品牌勾，MCP 页按品牌合组
    brand: String,
    brand_name: String,
    /// 它的品牌勾着没有
    enabled: bool,
    /// 这台机器上装没装
    installed: bool,
    /// 有没有 skill 目录（只有 MCP 的 Claude Desktop 没有）
    skills: bool,
    /// MCP 页能不能写它（core `mcp::supports`）
    mcp: bool,
    /// MCP 写进以后要在它里面点「信任」才会连上（core `mcp::trust_app`，#256）
    mcp_trust: bool,
    /// 它的 skill 在用户级 / 项目里落进哪一列（core `discovery::skill_columns`）；没有这一级为空
    skill_user: Option<String>,
    skill_project: Option<String>,
}

/// 一个品牌（GLOSSARY「品牌」）：设置里一个勾
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BrandStatus {
    id: String,
    name: String,
    enabled: bool,
    /// 装了它任一个产品。设置页默认只列已安装的，其余收在「未安装的 N 个」后面——
    /// 未安装的也要带出来（只列名字），不能只返回已安装的那些
    installed: bool,
    /// 已安装的产品 id（表的先后）：勾选行下的小字列它们的名字（前端按界面语言写）；只装了一个时不写
    installed_products: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HarnessList {
    /// 列表里最多显示几个品牌（core 的 `discovery::MAX_SHOWN`，前端不另写）
    max_shown: usize,
    /// 全部产品，含只有 MCP 的，按品牌的先后（同一品牌的挨着）
    harnesses: Vec<HarnessStatus>,
    /// 全部品牌，按品牌的先后
    brands: Vec<BrandStatus>,
}

/// 命令的错误原样转成给前端的一句，同时记一条去隐私的日志（spec S18：核心功能出问题维护者看得见）。
/// 调用处的 `文件:行` 一起记：在调用处的闭包里调（`.map_err(|e| err(e))`），不当函数值传（见 `cmd_error`）。
/// 给界面的命令都已改走 `cmd_error`（#320），只剩调试版的隔离测试主目录（`SOPHIA_TEST_HOME`）在用
#[track_caller]
#[cfg_attr(not(debug_assertions), allow(dead_code))]
fn err<E: std::fmt::Display>(e: E) -> String {
    let text = e.to_string();
    cmd_error::log(&text);
    text
}

/// 仅供 Debug 原生 MCP UI 验收使用的临时根目录；生产环境始终使用系统环境。
fn runtime_env() -> Result<Env, String> {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("SOPHIA_TEST_HOME") {
        let root = PathBuf::from(root);
        if !root.is_absolute() || !root.is_dir() {
            return Err("SOPHIA_TEST_HOME 必须是已存在的绝对目录".into()); // i18n-exempt: 仅 debug 构建、开发者自设的环境变量，不是给用户看的界面文案
        }
        let root = normalize(&std::fs::canonicalize(root).map_err(|e| err(e))?);
        // 应用包也只在隔离目录里找，不读本机的 /Applications
        return Ok(Env {
            apps: vec![root.join("Applications")],
            home: root,
            vars: HashMap::new(),
        });
    }
    // 登录 shell 问到的 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`（spec S16）：本进程没有的才补，有的以本进程为准
    let mut env = Env::from_system();
    if let Some(login) = sophia_gateway::login_env::current() {
        for (key, value) in [
            ("CLAUDE_CONFIG_DIR", login.claude_config_dir),
            ("CODEX_HOME", login.codex_home),
        ] {
            if let Some(value) = value {
                env.vars.entry(key.to_owned()).or_insert(value);
            }
        }
    }
    Ok(env)
}

/// debug 版设了测试主目录：验证用的实例，不该在这台电脑上留下任何系统级副作用（登录项等）
pub(crate) fn test_home_active() -> bool {
    #[cfg(debug_assertions)]
    {
        std::env::var_os("SOPHIA_TEST_HOME").is_some()
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

pub(crate) fn runtime_store_dir() -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("SOPHIA_TEST_HOME") {
        let root = PathBuf::from(root);
        if !root.is_absolute() || !root.is_dir() {
            return Err("SOPHIA_TEST_HOME 必须是已存在的绝对目录".into()); // i18n-exempt: 仅 debug 构建、开发者自设的环境变量，不是给用户看的界面文案
        }
        let root = std::fs::canonicalize(root).map_err(|e| err(e))?;
        return Ok(root.join("AppData").join("Sophia"));
    }
    Ok(Store::default_dir())
}

/// 已安装的 harness（有 skill 目录的，按 agent 表先后）与设置；读设置时顺手按显示上限整理不显示名单——
/// 名单按品牌（#251；新用户取前 5 个、新装的只在不满时出现，见 `discovery::reconcile_shown`）
fn installed_and_settings(
    state: &AppState,
    env: &Env,
) -> Result<(Vec<Harness>, sophia_core::store::Settings), String> {
    let installed = discovery::installed(env);
    let ids: Vec<String> = installed.iter().map(|h| h.id.clone()).collect();
    state
        .store
        .migrate_kimi_columns(&ids)
        .map_err(|e| cmd_error::data_unread(e))?;
    state
        .store
        .migrate_trae_columns()
        .map_err(|e| cmd_error::data_unread(e))?;
    let mut settings = state
        .store
        .load_settings_reconciling_shown(&discovery::installed_brands(env))
        .map_err(|e| cmd_error::data_unread(e))?;
    // 项目自动检测放宽（#632）后的一次性基线：做过就不再读项目记录
    if !settings.project_detection_widened {
        let manual = state
            .store
            .load_projects()
            .map_err(|e| cmd_error::data_unread(e))?;
        let harnesses = discovery::enabled(installed.clone(), &settings);
        settings = state
            .store
            .baseline_widened_detection(env, &harnesses, &manual)
            .map_err(|e| cmd_error::data_unread(e))?;
    }
    Ok((installed, settings))
}

/// 扫描用的项目：自动检测的加手动选的（`projects.json`），去掉设置「生效范围」里取消勾的。
/// SKILLS、MCP 两页与安装页都只看这一份，筛选行、「切换项目…」浮层（⌘P）由扫描结果得出，所以三处一致
fn shown_projects(
    state: &AppState,
    env: &Env,
    harnesses: &[Harness],
    settings: &sophia_core::store::Settings,
) -> Result<Vec<PathBuf>, String> {
    let manual = state
        .store
        .load_projects()
        .map_err(|e| cmd_error::data_unread(e))?;
    Ok(discovery::shown_projects(
        discovery::projects(env, harnesses, &manual),
        &settings.hidden_projects,
    ))
}

fn discover_mcp(state: &AppState) -> Result<sophia_core::mcp::McpDiscovery, String> {
    let env = runtime_env()?;
    let (candidates, settings) = installed_and_settings(state, &env)?;
    let shown = discovery::enabled(candidates, &settings);
    let projects = shown_projects(state, &env, &shown, &settings)?;
    // 两页共用一份名单（按品牌）：MCP 页取名单里的品牌下装了的、支持 MCP 的产品（含 Claude Desktop）
    let harnesses = discovery::mcp_columns(&env, &settings);
    Ok(sophia_core::mcp::discover_locations(
        &env, &harnesses, &projects,
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct McpPreview {
    plan_id: String,
    actions: Vec<sophia_core::mcp::McpAction>,
    issues: Vec<sophia_core::mcp::McpIssue>,
}

/// 一次发现：本体位置与目标目录，按当前设置解析。返回的目标含目录尚不存在的那批
/// （`Target.exists == false`），它们照常成列，补齐时目录就地创建。
/// 订阅记录里常规发现找不到的文件夹（来源管理页选的）在目标之前读进来；
/// 目标目录里指向已知位置之外的软链再合成出外部本体位置。
/// Sophia 放的副本（`copies.json` 里记录在案的）不是 agent 自己的原件，在目标之前拿掉
fn discover(state: &AppState) -> Result<(Vec<Source>, Vec<Target>), String> {
    discover_with_hidden(state).map(|(sources, targets, _)| (sources, targets))
}

/// 一次发现的结果：本体位置、显示的目标、已安装没显示的目标
type Discovered = (Vec<Source>, Vec<Target>, Vec<Target>);

/// 同 [`discover`]，另给已安装、没显示的 agent 的目标（#487 拍板：没显示不等于没在用）：它们不成列，
/// 只参与「这次改动会让谁失去它」（移除链接的确认、删原件的确认）
fn discover_with_hidden(state: &AppState) -> Result<Discovered, String> {
    let env = runtime_env()?;
    let (installed, settings) = installed_and_settings(state, &env)?;
    let hidden_harnesses: Vec<Harness> = installed
        .iter()
        .filter(|h| settings.disabled_harnesses.contains(&h.brand))
        .cloned()
        .collect();
    let harnesses = discovery::enabled(installed, &settings);
    let projects = shown_projects(state, &env, &harnesses, &settings)?;
    let mut sources = discovery::sources(&env, &harnesses, &projects, &settings.manual_sources);
    let subscribed = discovery::subscribed_sources(
        &subscriptions::recorded_dirs(&settings.subscriptions),
        &sources,
    );
    sources.extend(subscribed);
    copies::drop_copies(&mut sources, &load_copies(state)?);
    let targets = discovery::targets(&env, &harnesses, &projects, &sources);
    let external = discovery::external_sources(&env, &targets, &sources);
    sources.extend(external);
    // 没显示的那一家在名单里写产品名（Claude Code）：没有列头，不用品牌名
    let hidden = discovery::targets(&env, &hidden_harnesses, &projects, &sources)
        .into_iter()
        .map(|mut t| {
            let id = match &t.scope {
                TargetScope::Global { harness_id } | TargetScope::Project { harness_id, .. } => {
                    harness_id.clone()
                }
            };
            if let Some(h) = hidden_harnesses.iter().find(|h| h.id == id) {
                t.label = h.display_name.clone();
            }
            t
        })
        .collect();
    Ok((sources, targets, hidden))
}

/// Sophia 放的副本的记录（`copies.json`）
fn load_copies(state: &AppState) -> Result<copies::Copies, String> {
    copies::Copies::load(&state.store).map_err(|e| cmd_error::data_unread(e))
}

/// 完整扫描：发现 → 把此刻有软链的来源记进订阅（第一次扫描时认领老数据）→ 按域扫描 →
/// 标出修改生效范围整行改不了的行（#498，只比设备号，不跑 git、不算内容指纹）
fn overview(state: &AppState) -> Result<Overview, String> {
    // 只读的一段：同一批文件夹的 realpath 记住，不在每一格反复解析
    sophia_core::fs::remember_real_paths(|| {
        let (sources, targets, hidden) = discover_with_hidden(state)?;
        let settings = subscribed_settings(state, &sources, &targets)?;
        let copies = load_copies(state)?;
        let mut overview = skills::scan_with(
            &sources,
            &targets,
            &hidden,
            &settings.subscriptions,
            &copies,
        );
        let env = runtime_env()?;
        skill_scope::mark_rows(&mut overview, &hidden, &env.home, &held_dir()?);
        // 各原件从哪里装的（#692 来源）：读不到记录当没有，不拦扫描
        let records = state.store.load_installs().unwrap_or_default();
        let lock = sophia_core::market::lock::read_sources(&market::lock_path_of(&env));
        sophia_core::market::provenance::mark(&mut overview, &records, &lock, &env.home);
        Ok(overview)
    })
}

/// 扫描前对一遍副本的账（`copies::reconcile`）：副本不在了、被用户改过的不再管理，没改过而原件变了的
/// 用原件更新。静默进行（spec #194 修订：界面上不出现副本），旧副本进暂存；做不成只记日志，不拦扫描
fn reconcile_copies(state: &AppState) {
    match copies::reconcile(&state.store) {
        Ok(done) => {
            for entry in &done.report.entries {
                if let Outcome::Failed(reason) = &entry.outcome {
                    log::warn!("副本没能更新：{reason}");
                }
            }
        }
        Err(e) => log::warn!("读不了副本记录：{e}"),
    }
}

/// 读设置并认领订阅；凡是要读或改订阅记录的地方都先过这一步，第一次扫描的认领才不会被跳过
fn subscribed_settings(
    state: &AppState,
    sources: &[Source],
    targets: &[Target],
) -> Result<sophia_core::store::Settings, String> {
    state
        .store
        .load_settings_adopting_subscriptions(sources, targets)
        .map_err(|e| cmd_error::data_unread(e))
}

/// 所有仍生效的自动引入规则只保存位置身份；扫描时才把它们展开为当前缺失项。
/// `auto_selections` 只返回规则授权的跨域项，故自动执行不会借用手动预览的确认。
fn auto_import_mcp(
    state: &AppState,
    overview: &sophia_core::mcp::McpOverview,
    rules: &[sophia_core::mcp::McpAutoImportRule],
) -> Result<Option<sophia_core::mcp::McpReport>, String> {
    if rules.is_empty() {
        return Ok(None);
    }
    let selections = sophia_core::mcp::auto_selections(overview, rules);
    if selections.is_empty() {
        return Ok(None);
    }
    let discovery = discover_mcp(state)?;
    let plan = sophia_core::mcp::prepare(&discovery.locations, &selections);
    if plan.actions.is_empty() {
        return Ok(None);
    }
    // 自动选择已由规则逐条授予跨域权限；这里不接受未经过该筛选的手动选择。
    // Tauri 2 的同步命令内联跑在 IPC 线程上，这里 blocking_lock 不会 panic，
    // 但会占住那个线程：模型页正在写设置时，这条命令要等它放锁，界面在此期间不响应。
    // 所以模型页那边只把写文件包在锁里，不把联网和状态查询放进临界区。
    let _config_guard = state.config_lock.blocking_lock();
    let actions = plan.actions.clone();
    // 密钥提醒（S19）：规则上没有「不随仓库提交」的勾选，来源被忽略的照搬，第一次暴露的照常写、提示条里说
    let mut report =
        sophia_core::mcp::execute_minding_keys(plan, true, false, &state.store.backups_dir());
    register_mcp_undo(state, &mut report)?;
    // 来源管理页目标框的提示框写「最近一次自动操作」：真写进去了才记
    state
        .store
        .record_mcp_auto_import_runs(&actions, &report, now_ms())
        .map_err(|e| cmd_error::settings_unsaved(e))?;
    Ok(Some(report))
}

/// 最多保留的撤销记录数；前端提示条同一时刻只有几条，多出的最旧记录直接丢
const MCP_UNDO_LIMIT: usize = 16;

/// 把这次写入的撤销记录登记进内存，id 写回报告。同一文件的旧记录一并作废。
/// 追加 `.gitignore` 的那几行（密钥提醒）另记一条，id 写进 `gitignore_undo_id`
fn register_mcp_undo(
    state: &AppState,
    report: &mut sophia_core::mcp::McpReport,
) -> Result<(), String> {
    if let Some(undo) = report.take_undo() {
        report.undo_id = Some(register_undo(state, undo)?);
    }
    if let Some(undo) = report.take_gitignore_undo() {
        report.gitignore_undo_id = Some(register_undo(state, undo)?);
    }
    Ok(())
}

fn register_undo(state: &AppState, undo: sophia_core::mcp::McpUndo) -> Result<String, String> {
    let id = mcp_undo_id(state.next_mcp_undo.fetch_add(1, Ordering::Relaxed));
    register_undo_as(state, id.clone(), undo)?;
    Ok(id)
}

/// 用给定的 id 登记（并进旧记录之后沿用旧 id，前端手里的撤销号不变）。同一文件的旧记录一并作废
fn register_undo_as(
    state: &AppState,
    id: String,
    undo: sophia_core::mcp::McpUndo,
) -> Result<(), String> {
    let mut records = state
        .mcp_undo
        .lock()
        .map_err(|_| cmd_error::said(sophia_core::t!("shell.error.mcpUndoCorrupt")))?;
    let targets: BTreeSet<PathBuf> = undo.target_paths().map(normalize).collect();
    records.retain(|(_, old)| {
        !old.target_paths()
            .any(|path| targets.contains(&normalize(path)))
    });
    if records.len() >= MCP_UNDO_LIMIT {
        records.remove(0);
    }
    records.push((id, undo));
    Ok(())
}

/// 取出这几条撤销记录并成一条（先后照给的顺序，写前状态留最早的）；一条都不在为 None。
/// 接不上的（同一个文件中间被改过，`McpUndo::absorb_next`）不并、放回去照旧单独可撤
fn take_undos(
    state: &AppState,
    ids: &[String],
) -> Result<Option<(String, sophia_core::mcp::McpUndo)>, String> {
    let mut records = state
        .mcp_undo
        .lock()
        .map_err(|_| cmd_error::said(sophia_core::t!("shell.error.mcpUndoCorrupt")))?;
    let mut merged: Option<(String, sophia_core::mcp::McpUndo)> = None;
    for id in ids {
        let Some(index) = records.iter().position(|(old, _)| old == id) else {
            continue;
        };
        let (old, undo) = records.remove(index);
        match merged.as_mut() {
            Some((_, into)) => {
                if let Err(undo) = into.absorb_next(undo) {
                    records.push((old, undo));
                }
            }
            None => merged = Some((old, undo)),
        }
    }
    Ok(merged)
}

/// 进程内随机种子 + 序号，不可预测也不重复；安全性不靠它（记录只能由 core 的写入产生）
fn mcp_undo_id(sequence: u64) -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u64(sequence);
    format!("{:016x}-{sequence}", hasher.finish())
}

/// 自动引入规则引用的配置文件（`watch::resync` 盯它们的父目录，按 Sophia 读到的那部分决定要不要重扫）
fn mcp_auto_watch_files(state: &AppState) -> Result<BTreeSet<PathBuf>, String> {
    let settings = state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?;
    Ok(settings
        .mcp_auto_imports
        .iter()
        .flat_map(|rule| std::iter::once(&rule.source).chain(rule.targets.iter()))
        .map(|location| location.path.clone())
        .collect())
}

/// skill 那一半监视目录：本体位置与已存在的目标目录。
/// 还没建出来的目录没有东西可监视，watch 只会失败刷日志
fn skill_watch_paths(skills_overview: &Overview) -> BTreeSet<PathBuf> {
    skills_overview
        .sources
        .iter()
        .map(|s| s.path.clone())
        .chain(
            skills_overview
                .domains
                .iter()
                .flat_map(|d| &d.targets)
                .filter(|t| t.exists)
                .map(|t| t.path.clone()),
        )
        .collect()
}

fn resync_watchers(app: &tauri::AppHandle, state: &AppState, skill_paths: BTreeSet<PathBuf>) {
    // skill 目录与 MCP 配置文件共用同一个去抖器，切换 MCP/Skills 页不会丢掉另一方监视。
    let mcp_files = mcp_auto_watch_files(state).unwrap_or_default();
    if let Ok(mut slot) = state.watcher.lock() {
        watch::resync(&mut slot, app, skill_paths, mcp_files);
    }
}

#[tauri::command]
fn scan_mcp(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<sophia_core::mcp::McpOverview, String> {
    let discovery = discover_mcp(&state)?;
    let mut overview = sophia_core::mcp::scan(&discovery.locations);
    overview.issues.extend(discovery.issues);
    let rules = state
        .store
        .load_settings_migrating_mcp_auto_imports(&overview)
        .map_err(|e| cmd_error::data_unread(e))?
        .mcp_auto_imports;
    if let Some(report) = auto_import_mcp(&state, &overview, &rules)? {
        let _ = app.emit("mcp-auto-imported", &report);
        let discovery = discover_mcp(&state)?;
        overview = sophia_core::mcp::scan(&discovery.locations);
        overview.issues.extend(discovery.issues);
    }
    // 老数据认领进订阅记录，再把各位置订阅着的来源填进结果：主视图把它们的全部服务列成行
    let settings = state
        .store
        .load_settings_adopting_mcp_subscriptions(&overview)
        .map_err(|e| cmd_error::data_unread(e))?;
    mcp_sources::attach(&mut overview, &settings.mcp_subscriptions);
    // 仓库项目里每一行随不随仓库提交（#495）：名称后的状态图标键与浮层按它画
    overview.commit = sophia_core::mcp::commit_view(&overview);
    // `scan_mcp` 也可能是用户最后一次扫描，故重建为包含两类位置的并集。skill 那一半沿用最近一轮
    // `scan_all` 的（每次刷新都先扫 skill，不为重建监视再完整扫一遍）；还没扫过 skill 时才在这里扫
    let skill_paths = state
        .skill_watch
        .lock()
        .ok()
        .and_then(|paths| paths.clone());
    if let Some(paths) =
        skill_paths.or_else(|| self::overview(&state).ok().map(|o| skill_watch_paths(&o)))
    {
        resync_watchers(&app, &state, paths);
    }
    Ok(overview)
}

/// MCP「N 份不一样」就地展开：同名服务在几个位置上哪些字段不一样。只读；凭据在 core 里就脱敏了
#[tauri::command]
fn mcp_field_diff(
    name: String,
    location_ids: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<sophia_core::mcp::McpDiff, String> {
    let discovery = discover_mcp(&state)?;
    Ok(sophia_core::mcp::diff_fields(
        &discovery.locations,
        &name,
        &location_ids,
    ))
}

/// MCP 行详情的 `命令` / `地址`：服务在它原件那一处的定义怎么连。只读；凭据在 core 里就脱敏了
#[tauri::command]
fn mcp_endpoint(
    name: String,
    location_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Option<sophia_core::mcp::McpEndpoint>, String> {
    let discovery = discover_mcp(&state)?;
    Ok(sophia_core::mcp::endpoint(
        &discovery.locations,
        &name,
        &location_id,
    ))
}

#[tauri::command]
fn propose_mcp_sync(
    selections: Vec<sophia_core::mcp::McpSelection>,
    state: tauri::State<'_, AppState>,
) -> Result<McpPreview, String> {
    let discovery = discover_mcp(&state)?;
    let plan = sophia_core::mcp::prepare(&discovery.locations, &selections);
    let id = state
        .next_mcp_plan
        .fetch_add(1, Ordering::Relaxed)
        .to_string();
    let preview = McpPreview {
        plan_id: id.clone(),
        actions: plan.actions.clone(),
        issues: plan.issues.clone(),
    };
    *state
        .mcp_plan
        .lock()
        .map_err(|_| sophia_core::t!("shell.error.mcpPlanCacheCorrupt"))? = Some((id, plan));
    Ok(preview)
}

/// 密钥提醒（S19）的问法：移动 / 复制的确认框按选中的去处问一次，出不出「不随仓库提交」。只读
#[tauri::command]
fn check_mcp_key_hints(
    selections: Vec<sophia_core::mcp::McpSelection>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<sophia_core::mcp::McpKeyHint>, String> {
    let discovery = discover_mcp(&state)?;
    let plan = sophia_core::mcp::prepare(&discovery.locations, &selections);
    Ok(sophia_core::mcp::key_hints(&plan))
}

/// 写进项目文件的一律按密钥提醒处理（`execute_minding_keys`）。`add_to_gitignore`：只有移动 / 复制的确认框给
/// （勾没勾「不随仓库提交」：别的 agent 加进 .gitignore，Claude Code 挪到本地配置）；不给（格子里的写入）按没勾——照常写，报告里给可以补加的目标（`ignorable`），
/// 提示条上的「改为不提交」交给 `uncommit_mcp`
#[tauri::command]
fn apply_mcp(
    plan_id: String,
    allow_cross_domain: bool,
    add_to_gitignore: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> Result<sophia_core::mcp::McpReport, String> {
    let plan = {
        let mut cache = state
            .mcp_plan
            .lock()
            .map_err(|_| sophia_core::t!("shell.error.mcpPlanCacheCorrupt"))?;
        let Some((cached_id, _)) = cache.as_ref() else {
            return Err(sophia_core::t!("shell.error.mcpPlanMissing"));
        };
        if cached_id != &plan_id {
            return Err(sophia_core::t!("shell.error.mcpPlanMissing"));
        }
        cache.take().expect("checked above").1
    };
    // Tauri 2 的同步命令内联跑在 IPC 线程上，这里 blocking_lock 不会 panic，
    // 但会占住那个线程：模型页正在写设置时，这条命令要等它放锁，界面在此期间不响应。
    // 所以模型页那边只把写文件包在锁里，不把联网和状态查询放进临界区。
    // 位置先查好：写完之后再查失败会把这次写入的撤销丢掉
    let discovery = discover_mcp(&state)?;
    let _config_guard = state.config_lock.blocking_lock();
    let backups = state.store.backups_dir();
    let mut report = sophia_core::mcp::execute_minding_keys(
        plan,
        allow_cross_domain,
        add_to_gitignore.unwrap_or(false),
        &backups,
    );
    // 勾了「不随仓库提交」的 Claude Code：刚写进 .mcp.json 的挪到本地配置，撤销并进同一条（#492）
    sophia_core::mcp::move_written_to_local(&discovery.locations, &mut report, &backups);
    register_mcp_undo(&state, &mut report)?;
    // 手动写进来的：之前手动移除时记下的排除撤掉，自动规则照常接管
    update_mcp_rules(&state, |rules| {
        sophia_core::mcp::include_written(rules, &report)
    })?;
    Ok(report)
}

/// 点格子写入的提示条上的「改为不提交」（#492）：刚写进项目文件的这几项改成不提交——Claude Code 的 `.mcp.json`
/// 挪到本地配置，别的 agent 的项目文件加进 `.gitignore`。`undo_ids`：那次写入的撤销号（与写成时自动加进
/// `.gitignore` 的那一条）——这一步改的是同一批文件，单独登记会让那次写入的撤销作废，所以并进去、沿用第一个号：
/// 前端撤一次，文件回到写入之前
#[tauri::command]
fn uncommit_mcp(
    items: Vec<sophia_core::mcp::McpRemoveItem>,
    undo_ids: Option<Vec<String>>,
    state: tauri::State<'_, AppState>,
) -> Result<sophia_core::mcp::McpReport, String> {
    let discovery = discover_mcp(&state)?;
    // 与写入共用一把锁（同步命令，见 apply_mcp）
    let _config_guard = state.config_lock.blocking_lock();
    let prior = take_undos(&state, &undo_ids.unwrap_or_default())?;
    let created = prior
        .as_ref()
        .map(|(_, undo)| undo.created_untouched())
        .unwrap_or_default();
    let mut report = sophia_core::mcp::uncommit_written(
        &discovery.locations,
        &items,
        &created,
        &state.store.backups_dir(),
    );
    match (prior, report.take_undo()) {
        (Some((id, mut prior)), Some(undo)) => match prior.absorb_next(undo) {
            Ok(()) => {
                register_undo_as(&state, id.clone(), prior)?;
                report.undo_id = Some(id);
            }
            // 写入之后同一个文件被改过（用户自己加了服务）：并起来撤会把那次改动一起抹掉。这一步单独登记，
            // 写入那条因同文件作废（`register_undo` 清掉碰同一批文件的旧记录），同点格子以前的行为
            Err(undo) => {
                register_undo_as(&state, id, prior)?;
                report.undo_id = Some(register_undo(&state, undo)?);
            }
        },
        (Some((id, prior)), None) => {
            register_undo_as(&state, id.clone(), prior)?;
            report.undo_id = Some(id);
        }
        (None, Some(undo)) => report.undo_id = Some(register_undo(&state, undo)?),
        (None, None) => {}
    }
    Ok(report)
}

/// MCP 页名称后的提交状态浮层（#495）：把 `domain` 项目里的 `name` 改成随仓库提交（`commit`）或不提交。
/// Claude Code 在本地配置与 `.mcp.json` 之间挪，别的 agent 改 `.gitignore` 那一行；一条撤销（⌘Z）
#[tauri::command]
fn set_mcp_commit(
    domain: String,
    name: String,
    commit: bool,
    state: tauri::State<'_, AppState>,
) -> Result<sophia_core::mcp::McpReport, String> {
    let discovery = discover_mcp(&state)?;
    // 会写 ~/.claude.json 与项目文件：与写入共用一把锁（同步命令，见 apply_mcp）
    let _config_guard = state.config_lock.blocking_lock();
    let mut report = sophia_core::mcp::set_commit(
        &discovery.locations,
        &domain,
        &name,
        commit,
        &state.store.backups_dir(),
    )
    .map_err(|e| cmd_error::said(e))?;
    register_mcp_undo(&state, &mut report)?;
    Ok(report)
}

/// 改 MCP 自动规则（settings.json 的 `mcpAutoImports`），有改动才写回
fn update_mcp_rules(
    state: &AppState,
    edit: impl FnOnce(&mut Vec<sophia_core::mcp::McpAutoImportRule>) -> bool,
) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let mut settings = state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?;
    if edit(&mut settings.mcp_auto_imports) {
        state
            .store
            .save_settings(&settings)
            .map_err(|e| cmd_error::settings_unsaved(e))?;
    }
    Ok(())
}

/// 从 agent 的配置里删掉 MCP 定义（点 ●、或选择行全有时按下，确认之后；可批量）：每项是
/// (位置, 服务名)，只删那个位置里的那一项，别的位置里的同名定义不动。拒绝的项以 `skipped` + 原因
/// 进报告；一批一个撤销记录，与写入共用 `mcp_undo_write`
#[tauri::command]
fn delete_mcp_original(
    items: Vec<sophia_core::mcp::McpRemoveItem>,
    state: tauri::State<'_, AppState>,
) -> Result<sophia_core::mcp::McpReport, String> {
    let discovery = discover_mcp(&state)?;
    // 会写 ~/.codex/config.toml：与模型页、MCP 写入共用一把锁（同步命令，见 apply_mcp）
    let _config_guard = state.config_lock.blocking_lock();
    let plan = sophia_core::mcp::prepare_original_removal(&discovery.locations, &items);
    let mut report = sophia_core::mcp::execute_removal(plan, &state.store.backups_dir());
    register_mcp_undo(&state, &mut report)?;
    // 手动拿掉的：自动规则不再往这个位置写回它（不记的话下一轮扫描就写回去了）
    update_mcp_rules(&state, |rules| {
        sophia_core::mcp::exclude_removed(rules, &report)
    })?;
    Ok(report)
}

/// 打开要在里面点「信任」的 agent（#256：MCP 写进 WorkBuddy 之后提示条上的「打开 WorkBuddy ↗」）。
/// 只认 core `mcp::trust_app` 里的那几家，不接受前端给的任意应用标识
#[tauri::command]
fn mcp_open_trust_app(harness_id: String) -> Result<(), String> {
    let bundle_id = sophia_core::mcp::trust_app(&harness_id)
        .ok_or_else(|| err(format!("[internal] no trust app for {harness_id}")))?;
    sophia_gateway::claude_desktop::open_bundle(bundle_id).map_err(|e| err(e))
}

/// 撤销一次 MCP 写入。记录用过即删；写后文件被改过时 core 整体拒绝，返回里带备份路径
#[tauri::command]
fn mcp_undo_write(
    undo_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<sophia_core::mcp::McpUndoReport, String> {
    let undo = {
        let mut records = state
            .mcp_undo
            .lock()
            .map_err(|_| cmd_error::said(sophia_core::t!("shell.error.mcpUndoCorrupt")))?;
        let index = records
            .iter()
            .position(|(id, _)| id == &undo_id)
            .ok_or_else(|| cmd_error::said(sophia_core::t!("shell.error.undoRecordMissing")))?;
        records.remove(index).1
    };
    let _config_guard = state.config_lock.blocking_lock();
    Ok(sophia_core::mcp::undo_write(&undo))
}

/// 自动同步规则展开成建链动作并执行；无规则或没有缺口时返回 None
fn auto_link(state: &AppState, scanned: &Overview) -> Result<Option<SyncReport>, String> {
    let rules = state
        .store
        .load_settings_migrating_auto_links(&scanned.sources)
        .map_err(|e| cmd_error::data_unread(e))?
        .auto_links;
    if rules.is_empty() {
        return Ok(None);
    }
    // 规则可以指向目录尚不存在的用户级目标，首次补齐时一并把目录建出来；项目里没有的不建（`auto_link_cells`）
    let targets: Vec<Target> = scanned
        .domains
        .iter()
        .flat_map(|d| d.targets.iter().cloned())
        .collect();
    let cells = skills::auto_link_cells(&scanned.sources, &targets, &rules);
    let actions = skills::propose_links(&scanned.sources, &targets, &cells);
    if actions.is_empty() {
        return Ok(None);
    }
    let report = execute_grouped(state, scanned, &actions, false);
    // git 项目里放下的链接与副本记进 `info/exclude`，不随仓库提交（#638）；写不成只记日志，链接已经建好
    let (added, failed) = skill_scope::exclude_placed(&skills::project_placed(&report, &targets));
    log_exclude_failures("auto-link exclude failed", failed);
    // 记下加的是哪几行：撤链时只去掉这些，用户自己写的同样一行不碰
    if let Err(e) = state.store.note_auto_excludes(&added) {
        log::warn!(
            "note auto excludes failed: {}",
            sophia_core::redact::redact(&e.to_string())
        );
    }
    // 来源管理页目标框的提示框写「最近一次自动操作」：真建上了才记，按规则、按位置
    state
        .store
        .record_auto_link_runs(&scanned.sources, &targets, &report, now_ms())
        .map_err(|e| cmd_error::settings_unsaved(e))?;
    Ok(Some(report))
}

/// 指向已删掉的那一版的坏链改指到接班的那一版（#583，`version_dirs::follow_moved_links`）。
/// 静默进行（修好的是本来就断了的链接），做不成只记日志；动过返回 true，好再扫一次
fn follow_moved_links(state: &AppState, scanned: &Overview) -> bool {
    let targets: Vec<Target> = scanned
        .domains
        .iter()
        .flat_map(|d| d.targets.iter().cloned())
        .collect();
    let report = sophia_core::version_dirs::follow_moved_links(&targets, Some(&state.store));
    for entry in &report.entries {
        if let Outcome::Failed(reason) = &entry.outcome {
            log::warn!("坏链没能改指到新版：{reason}");
        }
    }
    !report.entries.is_empty()
}

/// 扫描 → 坏链跟到新版 → 跑一轮自动同步（只做一轮，不循环）→ 建过链就再扫一次 → 按最终目录集合重建监视
#[tauri::command]
fn scan_all(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<Overview, String> {
    reconcile_copies(&state);
    let mut overview = overview(&state)?;
    if follow_moved_links(&state, &overview) {
        overview = self::overview(&state)?;
    }
    if let Some(report) = auto_link(&state, &overview)? {
        let _ = app.emit("auto-linked", &report);
        overview = self::overview(&state)?;
    }
    // Skills 页收到文件变更时同样会走这里。没有自动规则便不读取任何 MCP 配置；
    // 有规则时只执行一轮，结果不会改变 Skills 主扫描结果。
    let mcp_rules = state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?
        .mcp_auto_imports;
    if !mcp_rules.is_empty() {
        let discovery = discover_mcp(&state)?;
        let mut mcp_overview = sophia_core::mcp::scan(&discovery.locations);
        mcp_overview.issues.extend(discovery.issues);
        let mcp_rules = state
            .store
            .load_settings_migrating_mcp_auto_imports(&mcp_overview)
            .map_err(|e| cmd_error::data_unread(e))?
            .mcp_auto_imports;
        if let Some(report) = auto_import_mcp(&state, &mcp_overview, &mcp_rules)? {
            let _ = app.emit("mcp-auto-imported", &report);
        }
    }
    sweep_held_copies(&state, &overview);
    // 本体位置、目标目录与自动引入配置父目录都要盯。
    let skill_paths = skill_watch_paths(&overview);
    if let Ok(mut slot) = state.skill_watch.lock() {
        *slot = Some(skill_paths.clone());
    }
    resync_watchers(&app, &state, skill_paths);
    Ok(overview)
}

/// 扫描收尾：各列目录里暂存在副本旁边、过了 `copies::HELD_GRACE` 没人要的那几份移进废纸篓
/// （`copies::sweep_held`）。删原件的撤销还记着的不动；撤销记录读不出来就这次不收。没收成的只记日志
fn sweep_held_copies(state: &AppState, scanned: &Overview) {
    let Ok(slot) = state.delete_undo.lock() else {
        return;
    };
    let mut keep = slot
        .as_ref()
        .map(|(_, undo)| undo.held_copies())
        .unwrap_or_default();
    drop(slot);
    // 修改生效范围的撤销还记着的也不动（#498）。正在做一次修改（撤销槽被执行那一边拿着，挪大文件夹会很久）：
    // 这次不收，不在文件命令线程上等它（等着就堵住后面的命令，file_commands），也不碰它正在暂存的那几份
    let Ok(slot) = state.scope_undo.try_lock() else {
        return;
    };
    keep.extend(
        slot.as_ref()
            .map(|(_, undo)| undo.held_copies())
            .unwrap_or_default(),
    );
    drop(slot);
    // 点 ● 移除（#487）的撤销还记着的副本也不动
    let Ok(slot) = state.unlink_undo.lock() else {
        return;
    };
    keep.extend(
        slot.as_ref()
            .map(|(_, undo)| undo.held_copies())
            .unwrap_or_default(),
    );
    drop(slot);
    let dirs: Vec<PathBuf> = scanned
        .domains
        .iter()
        .flat_map(|d| d.targets.iter().map(|t| t.path.clone()))
        .collect();
    for (path, error) in copies::sweep_held(&dirs, &keep, copies::HELD_GRACE) {
        log::warn!(
            "暂存的副本 {} 没能移进废纸篓：{error}",
            sophia_core::redact::redact(&path.display().to_string())
        );
    }
}

/// 选中格里的 Missing 格 → 建链动作
#[tauri::command]
fn propose_links(
    cells: Vec<CellRef>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PlannedAction>, String> {
    let (sources, targets) = discover(&state)?;
    Ok(skills::propose_links(&sources, &targets, &cells))
}

/// 选中格里的 Linked 格 → 删链动作
#[tauri::command]
fn propose_unlinks(
    cells: Vec<CellRef>,
    all_reads: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PlannedAction>, String> {
    let (sources, targets) = discover(&state)?;
    let copies = load_copies(&state)?;
    // 默认（批量、自动加到的撤销……）只删各列自己文件夹里的（#487 三轮审查 B1）；`all_reads` 只给单点点 ●
    // 的预览用（先知道删到哪几个文件夹、给那几家的规则记排除），真删走 `remove_links`
    let scope = if all_reads == Some(true) {
        skills::UnlinkScope::AllReads
    } else {
        skills::UnlinkScope::Own
    };
    Ok(skills::propose_unlinks(
        &sources, &targets, &cells, &copies, scope,
    ))
}

/// 单点点 ● 的结果：执行报告，全删成时给撤销 id（`undo_remove_links`）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemovedLinks {
    report: SyncReport,
    undo_id: Option<String>,
}

/// 单点点 ●（#487 拍板 B）：删掉这一列读的所有文件夹里指向这份原件的链接（界面已按 `Cell.unlinkLoses` 确认过）。
/// 删前记下每条原样；任一条没删成就把已删的建回去、不给撤销
#[tauri::command]
fn remove_links(
    cells: Vec<CellRef>,
    state: tauri::State<'_, AppState>,
) -> Result<RemovedLinks, String> {
    let (sources, targets) = discover(&state)?;
    let copies = load_copies(&state)?;
    let actions = skills::propose_unlinks(
        &sources,
        &targets,
        &cells,
        &copies,
        skills::UnlinkScope::AllReads,
    );
    let (report, undo) = sync::unlink_holding(&actions, Some(&state.store));
    unexclude_removed(&state, &report, &targets);
    let undo_id = match undo.filter(|u| !u.is_empty()) {
        Some(undo) => {
            let id = state
                .next_delete_plan
                .fetch_add(1, Ordering::Relaxed)
                .to_string();
            *state
                .unlink_undo
                .lock()
                .map_err(|_| sophia_core::t!("shell.error.deletePlanCacheCorrupt"))? =
                Some((id.clone(), undo));
            Some(id)
        }
        None => None,
    };
    Ok(RemovedLinks { report, undo_id })
}

/// 撤销最近一次单点点 ●：删掉的链接按原样建回、副本放回。只认最近那一次的 id，用过即弃
#[tauri::command]
fn undo_remove_links(
    undo_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<SyncReport, String> {
    undo_log::logged("undo_remove_links", undo_remove_links_now(&undo_id, &state))
}

fn undo_remove_links_now(undo_id: &str, state: &AppState) -> Result<SyncReport, String> {
    let undo = {
        let mut slot = state
            .unlink_undo
            .lock()
            .map_err(|_| sophia_core::t!("shell.error.deletePlanCacheCorrupt"))?;
        match slot.as_ref() {
            Some((id, _)) if id == undo_id => slot.take().expect("刚判过是 Some").1,
            _ => return Err(sophia_core::t!("shell.error.deletePlanMissing")),
        }
    };
    let report = sync::undo_unlinks(&undo, Some(&state.store));
    let targets: Vec<Target> = overview(state)?
        .domains
        .into_iter()
        .flat_map(|d| d.targets)
        .collect();
    restore_excludes(state, &report, &targets);
    Ok(report)
}

/// 按动作所在的目标目录回查，算出这条链接该用什么写法
fn style_for(overview: &Overview, action: &PlannedAction) -> LinkStyle {
    let same = |a: &Path, b: Option<&Path>| b.is_some_and(|b| normalize(a) == normalize(b));
    // 目录待创建的目标同样要按它所属的项目决定写法
    match overview
        .domains
        .iter()
        .flat_map(|d| &d.targets)
        .find(|t| same(&t.path, action.target_path.parent()))
    {
        Some(t) => skills::link_style(&action.source_path, t),
        None => LinkStyle::Absolute,
    }
}

/// 每条动作各自算写法，按写法分组交给 `sync::execute`，报告仍按传入顺序返回。
/// 建不了链接改放的副本记进数据目录下的副本记录
fn execute_grouped(
    state: &AppState,
    overview: &Overview,
    actions: &[PlannedAction],
    clean_broken: bool,
) -> SyncReport {
    let styles: Vec<LinkStyle> = actions.iter().map(|a| style_for(overview, a)).collect();
    let mut slots: Vec<Option<ReportEntry>> = vec![None; actions.len()];
    for style in [LinkStyle::Absolute, LinkStyle::Relative] {
        let picked: Vec<usize> = (0..actions.len()).filter(|i| styles[*i] == style).collect();
        if picked.is_empty() {
            continue;
        }
        let subset: Vec<PlannedAction> = picked.iter().map(|i| actions[*i].clone()).collect();
        let report = sync::execute(&subset, clean_broken, style, Some(&state.store));
        for (i, entry) in picked.into_iter().zip(report.entries) {
            slots[i] = Some(entry);
        }
    }
    SyncReport {
        entries: slots.into_iter().flatten().collect(),
    }
}

#[tauri::command]
fn apply_all(
    actions: Vec<PlannedAction>,
    clean_broken: bool,
    state: tauri::State<'_, AppState>,
) -> Result<SyncReport, String> {
    let overview = overview(&state)?;
    let report = execute_grouped(&state, &overview, &actions, clean_broken);
    let targets: Vec<Target> = overview
        .domains
        .iter()
        .flat_map(|d| d.targets.iter().cloned())
        .collect();
    unexclude_removed(&state, &report, &targets);
    restore_excludes(&state, &report, &targets);
    Ok(report)
}

/// 从项目里撤掉的链接，`info/exclude` 里自动同步替它加的那一行一起去掉（#638：撤销自动同步、点 ● 撤掉、批量撤）；
/// 去掉的行留在这次运行里，撤销把链接建回来时加回。写不成只记日志，链接已经撤了
fn unexclude_removed(state: &AppState, report: &SyncReport, targets: &[Target]) {
    match state
        .store
        .unexclude_removed(&skills::project_removed(report, targets))
    {
        Ok((done, failed)) => {
            log_exclude_failures("unexclude failed", failed);
            remember_unexcludes(state, done);
        }
        Err(e) => log::warn!(
            "unexclude failed: {}",
            sophia_core::redact::redact(&e.to_string())
        ),
    }
}

fn remember_unexcludes(state: &AppState, done: skill_scope::RemovedExcludes) {
    if done.is_empty() {
        return;
    }
    if let Ok(mut recent) = state.recent_unexcludes.lock() {
        recent.extend(done);
    }
}

/// 链接建回来了（撤销撤链、⌘Z 重建）：这次运行里替它去掉过的 `info/exclude` 行加回去，记回自动同步的记录（#638）
fn restore_excludes(state: &AppState, report: &SyncReport, targets: &[Target]) {
    let placed = skills::project_placed(report, targets);
    if placed.is_empty() {
        return;
    }
    let Ok(mut recent) = state.recent_unexcludes.lock() else {
        return;
    };
    let (added, failed) = skill_scope::restore_placed(&placed, &mut recent);
    drop(recent);
    log_exclude_failures("restore exclude failed", failed);
    if let Err(e) = state.store.note_auto_excludes(&added) {
        log::warn!(
            "note auto excludes failed: {}",
            sophia_core::redact::redact(&e.to_string())
        );
    }
}

fn log_exclude_failures(label: &str, failed: Vec<(PathBuf, std::io::Error)>) {
    for (file, e) in failed {
        log::warn!(
            "{label}: {} {}",
            file.display(),
            sophia_core::redact::redact(&e.to_string())
        );
    }
}

#[tauri::command]
fn split_whole_link(
    target_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<SyncReport, String> {
    let overview = overview(&state)?;
    let target = overview
        .domains
        .iter()
        .flat_map(|d| &d.targets)
        .find(|t| t.id == target_id)
        .ok_or_else(|| sophia_core::t!("shell.error.targetGone"))?;
    let source_id = target
        .linked_whole_to
        .as_deref()
        .ok_or_else(|| sophia_core::t!("shell.error.notWholeDirLink"))?;
    let source = overview
        .sources
        .iter()
        .find(|s| s.id == source_id)
        .ok_or_else(|| sophia_core::t!("shell.error.wholeDirOriginGone"))?;
    Ok(skills::split_whole_link(target, source, Some(&state.store)))
}

/// 删本体的计划：`plan` 给确认弹窗渲染，`plan_id` 给 `delete_source` 取回服务端那份；
/// 点原件格时 `cell` 是确认框要说的事（谁会失去它、能不能只从这个 agent 删除，#481），没有就不弹框
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlannedDeletion {
    plan_id: String,
    plan: DeleteSourcePlan,
    #[serde(skip_serializing_if = "Option::is_none")]
    cell: Option<CellDeleteReasons>,
}

/// 把计划存进服务端（只留一份，新的顶掉旧的），返回给前端的那一份
fn keep_plan(
    state: &AppState,
    plan: DeleteSourcePlan,
    only: Option<DeleteSourcePlan>,
    cell: Option<CellDeleteReasons>,
) -> Result<PlannedDeletion, String> {
    let plan_id = state
        .next_delete_plan
        .fetch_add(1, Ordering::Relaxed)
        .to_string();
    *state
        .delete_plan
        .lock()
        .map_err(|_| sophia_core::t!("shell.error.deletePlanCacheCorrupt"))? =
        Some((plan_id.clone(), plan.clone(), only));
    Ok(PlannedDeletion {
        plan_id,
        plan,
        cell,
    })
}

/// 同名几份里一份的读数（`×2` 的提示框、推荐保留哪份）：只读，不留删除计划——
/// 读数不借 `plan_delete_source`，免得悬停把正等确认的那份删除计划顶掉
#[tauri::command]
fn skill_copy_info(
    source_id: String,
    skill: String,
    state: tauri::State<'_, AppState>,
) -> Result<skills::SkillCopyInfo, String> {
    let (sources, _) = discover(&state)?;
    let found = sources
        .iter()
        .find(|s| s.id == source_id)
        .and_then(|s| s.skills.iter().find(|k| k.name == skill))
        .ok_or_else(|| sophia_core::t!("shell.error.originGone"))?;
    Ok(skills::skill_copy_info(&found.path))
}

/// 删本体前的只读体检，什么都不动。计划留在服务端，前端拿到的那份只用来摆给用户看；
/// 确认之后凭 `plan_id` 调 `delete_source`。`target_id` 是点原件格时被点的那一列（#481）：给了就按
/// `skills::plan_delete_cell` 体检（谁会失去它、能不能只从这一列删除）
#[tauri::command]
fn plan_delete_source(
    source_id: String,
    skill: String,
    target_id: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<PlannedDeletion, String> {
    let (sources, mut targets, hidden) = discover_with_hidden(&state)?;
    // 没显示的 agent 的文件夹也改指 / 清链接，「谁会失去它」也算它们
    targets.extend(hidden);
    let skill = sources
        .iter()
        .find(|s| s.id == source_id)
        .ok_or_else(|| sophia_core::t!("shell.error.originLocationGone"))?
        .skills
        .iter()
        .find(|s| s.name == skill)
        .ok_or_else(|| sophia_core::t!("shell.error.originGone"))?;
    let copies = load_copies(&state)?;
    let Some(target_id) = target_id else {
        let plan = skills::plan_delete_source(skill, &sources, &targets, &copies);
        return keep_plan(&state, plan, None, None);
    };
    let clicked = targets
        .iter()
        .find(|t| t.id == target_id)
        .ok_or_else(|| sophia_core::t!("shell.error.targetGone"))?;
    let home = runtime_env()?.home;
    let cell = skills::plan_delete_cell(skill, clicked, &sources, &targets, &home, &copies)?;
    keep_plan(&state, cell.all, cell.only, Some(cell.reasons))
}

/// 「只留这份」的一方（issue #153）：某个原件位置里的那一份（`source_id`），或 agent 自己目录里
/// 不在任何原件位置里的那一份（`target_id`：那个目标目录下的同名文件夹）
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct CopyRef {
    source_id: Option<String>,
    target_id: Option<String>,
}

/// 这一方此刻在哪：原件位置里查不到、agent 目录下那一份不是真实文件夹时报「已不存在」
fn copy_path(
    copy: &CopyRef,
    skill: &str,
    sources: &[Source],
    targets: &[Target],
) -> Result<PathBuf, String> {
    if let Some(id) = &copy.source_id {
        return sources
            .iter()
            .find(|s| &s.id == id)
            .ok_or_else(|| sophia_core::t!("shell.error.originLocationGone"))?
            .skill_path(skill)
            .map(Path::to_path_buf)
            .ok_or_else(|| sophia_core::t!("shell.error.originGone"));
    }
    let target = targets
        .iter()
        .find(|t| Some(&t.id) == copy.target_id.as_ref())
        .ok_or_else(|| sophia_core::t!("shell.error.targetGone"))?;
    let path = target.path.join(skill);
    // 只认带 `SKILL.md` 的真实文件夹：链接要走 `remove_link`，不能当成一份挪走；不带 `SKILL.md` 的不是 skill
    if sophia_core::fs::entry_kind(&path) != sophia_core::fs::EntryKind::Dir
        || !path.join("SKILL.md").is_file()
    {
        return Err(sophia_core::t!("shell.error.originGone"));
    }
    Ok(path)
}

/// 同名两份里有一份在 agent 自己目录里时的「只留这份」体检（issue #153）：挪走 `drop`、留下 `keep`，
/// 指向 `drop` 的链接改指到 `keep`。计划同 `plan_delete_source` 留在服务端，确认后凭 `plan_id` 调 `delete_source`
#[tauri::command]
fn plan_keep_copy(
    skill: String,
    keep: CopyRef,
    drop: CopyRef,
    state: tauri::State<'_, AppState>,
) -> Result<PlannedDeletion, String> {
    let (sources, targets, hidden) = discover_with_hidden(&state)?;
    let keep = copy_path(&keep, &skill, &sources, &targets)?;
    let path = copy_path(&drop, &skill, &sources, &targets)?;
    let drop = Skill {
        name: skill,
        path,
        description: None,
    };
    let all: Vec<Target> = targets.iter().chain(&hidden).cloned().collect();
    let plan = skills::plan_keep(&drop, &keep, &all, &load_copies(&state)?);
    keep_plan(&state, plan, None, None)
}

/// 执行服务端存着的那份删除计划。单独成命令，是为了把用户确认卡在两次调用之间；
/// 计划用后即弃，同一个 `plan_id` 不能重放
///
/// `confirmed`：用户在确认框里看过后果、点了删除（点原件格有别的 agent 会失去它时，#481）。要确认的计划没确认时
/// core 拒绝（`sync::delete_source_as`）；只留这份不传它，仓库里的照旧不代删。
/// `only`：点原件格时用户选了「只从这个 agent 删除」：执行体检时存下的那一份（做不到时没有，报计划已失效）
#[tauri::command]
fn delete_source(
    plan_id: String,
    confirmed: Option<bool>,
    only: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> Result<DeleteResult, String> {
    let plan = {
        let mut cache = state
            .delete_plan
            .lock()
            .map_err(|_| sophia_core::t!("shell.error.deletePlanCacheCorrupt"))?;
        match cache.as_ref() {
            Some((cached_id, _, _)) if cached_id == &plan_id => {
                let (_, all, only_plan) = cache.take().expect("刚判过是 Some");
                if only == Some(true) {
                    only_plan.ok_or_else(|| sophia_core::t!("shell.error.deletePlanMissing"))?
                } else {
                    all
                }
            }
            _ => return Err(sophia_core::t!("shell.error.deletePlanMissing")),
        }
    };
    let confirmed = confirmed == Some(true);
    if plan.needs_confirm() && !confirmed {
        // 要确认而没确认：core 拒绝、什么都不动，上一次删除的撤销机会留着
        let (report, _) = sync::delete_source_as(&plan, None, None, false);
        return Ok(DeleteResult {
            report,
            undo_id: None,
        });
    }
    let hold_root = held_dir()?;
    let mut undo_slot = state
        .delete_undo
        .lock()
        .map_err(|_| sophia_core::t!("shell.error.undoCorrupt"))?;
    // 新的一次删除：上一次的撤销机会过去（它那一窗已被这一次顶掉），它暂存的移进废纸篓。
    // 别的撤销（市场更新、修改生效范围）暂存的不动：它们那一窗可能还在
    if let Some((_, prior)) = undo_slot.take() {
        log_unreleased(sync::release_items(&hold_root, &prior.held_items()));
    }
    let (report, undo) =
        sync::delete_source_as(&plan, Some(&hold_root), Some(&state.store), confirmed);
    let undo_id = undo.map(|undo| {
        let id = state
            .next_delete_plan
            .fetch_add(1, Ordering::Relaxed)
            .to_string();
        *undo_slot = Some((id.clone(), undo));
        id
    });
    Ok(DeleteResult { report, undo_id })
}

/// 删原件的结果：逐项报告 + 撤销 id（原件挪进了暂存处才有；跨磁盘退回直接进废纸篓时没有）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeleteResult {
    report: SyncReport,
    undo_id: Option<String>,
}

/// 删原件时暂存原件的地方：应用数据目录下，与主目录多半同一磁盘，挪进去是一次改名
fn held_dir() -> Result<PathBuf, String> {
    Ok(runtime_store_dir()?.join("held"))
}

/// 带「撤销」的那一窗提示条消失了（到点淡出、被关掉、被下一窗顶掉，DESIGN「撤销随提示条走」）：
/// 这次撤销作废，它暂存的那几份当场移进废纸篓（先放回原处再移）。认删原件、修改生效范围（#498）与市场装 / 更新的撤销号；
/// 认不出的（撤过了、已被下一次顶掉）什么都不做。没收成的只记日志，退出与下次启动时再收
#[tauri::command]
fn release_undo(
    undo_id: String,
    state: tauri::State<'_, AppState>,
    market: tauri::State<'_, market::MarketState>,
) -> Result<(), String> {
    let hold_root = held_dir()?;
    let held = {
        let mut slot = state
            .delete_undo
            .lock()
            .map_err(|_| sophia_core::t!("shell.error.undoCorrupt"))?;
        match slot.as_ref() {
            Some((id, _)) if id == &undo_id => slot.take().map(|(_, undo)| undo.held_items()),
            _ => None,
        }
    };
    // 修改生效范围的撤销槽被占着（正在做一次修改或撤销，挪大文件夹会很久）：不在文件命令线程上等。那一边要么正撤着这一次
    // （记录已取走），要么是新的一次修改（上一次的暂存它已收掉），这里都不用再收
    let held = held.or_else(|| {
        let mut slot = state.scope_undo.try_lock().ok()?;
        match slot.as_ref() {
            Some((id, _)) if id == &undo_id => slot.take().map(|(_, undo)| undo.held_items()),
            _ => None,
        }
    });
    let held = held.or_else(|| market.take_undo(&undo_id).map(|undo| undo.held_items()));
    if let Some(held) = held {
        log_unreleased(sync::release_items(&hold_root, &held));
    }
    Ok(())
}

/// 退出 Sophia（`RunEvent::Exit`，含关机、升级重启）：撤销机会都随之结束，记着的撤销作废、暂存处整个收尾，
/// 不拖到下次启动（启动时那一遍留作兜底：这次没收成的、意外退出没走到这里的）
pub(crate) fn release_undos_on_exit(app: &tauri::AppHandle) {
    use tauri::Manager;
    let undo = app
        .state::<AppState>()
        .delete_undo
        .lock()
        .ok()
        .and_then(|mut slot| slot.take());
    // 修改生效范围正做到一半（撤销槽被执行那一边拿着）：不等它，暂存处整个留给下次启动那一遍，不收它正在挪的那几份
    let scope = app
        .state::<AppState>()
        .scope_undo
        .try_lock()
        .ok()
        .map(|mut slot| slot.take());
    app.state::<market::MarketState>().drop_undos();
    match held_dir() {
        Ok(dir) => {
            // 删原件、修改生效范围放在副本旁边暂存的那几份不在暂存处里，按记录先收
            if let Some((_, undo)) = undo {
                log_unreleased(sync::release_items(&dir, &undo.held_items()));
            }
            match scope {
                Some(scope) => {
                    if let Some((_, undo)) = scope {
                        log_unreleased(sync::release_items(&dir, &undo.held_items()));
                    }
                    log_unreleased(sync::release_held(&dir));
                }
                None => log::warn!("修改生效范围还在进行，暂存处留到下次启动再收"),
            }
        }
        Err(e) => log::warn!("找不到暂存原件的目录：{e}"),
    }
}

/// 没能移进废纸篓的暂存只记日志（路径去隐私）：下次收尾再收
fn log_unreleased(failed: Vec<(PathBuf, String)>) {
    for (path, error) in failed {
        log::warn!(
            "暂存的 {} 没能移进废纸篓：{error}",
            sophia_core::redact::redact(&path.display().to_string())
        );
    }
}

/// 撤销最近一次删原件：原件放回原处、链接复原。记录用过即删；撤不回的步骤逐条如实上报
#[tauri::command]
fn undo_delete_source(
    undo_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<SyncReport, String> {
    undo_log::logged(
        "undo_delete_source",
        undo_delete_source_now(&undo_id, &state),
    )
}

fn undo_delete_source_now(undo_id: &str, state: &AppState) -> Result<SyncReport, String> {
    let undo = {
        let mut slot = state
            .delete_undo
            .lock()
            .map_err(|_| sophia_core::t!("shell.error.undoCorrupt"))?;
        match slot.as_ref() {
            Some((id, _)) if id == undo_id => slot.take().expect("刚判过是 Some").1,
            _ => return Err(sophia_core::t!("shell.error.undoExpired")),
        }
    };
    Ok(sync::undo_delete(&undo, Some(&state.store)))
}

/// 修改生效范围的计划（#498）：`view` 给弹窗渲染，`plan_id` 给 `change_skill_scope` 取回服务端那份
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlannedScope {
    plan_id: String,
    view: skill_scope::ScopeView,
}

/// 服务端留几份修改生效范围的计划（`AppState.scope_plan`）
const SCOPE_PLANS: usize = 8;

/// 修改生效范围的只读计划（#498，core `skill_scope::plan`）：弹窗每改一次目标、同名清单的勾选都再调一次，什么都不动。
/// 计划按 `plan_id` 留在服务端（最近 `SCOPE_PLANS` 份），确认后凭 `plan_id` 调 `change_skill_scope`。
/// 要发现与扫描、选着的去处还要比内容指纹，放到阻塞线程池里跑，不占主线程（弹窗里选去处不卡窗口）
#[tauri::command]
async fn plan_skill_scope(
    app: tauri::AppHandle,
    request: skill_scope::ScopeRequest,
) -> Result<PlannedScope, String> {
    scope_blocking(app, move |state| plan_skill_scope_now(&request, state)).await
}

/// 修改生效范围的几条命令（计划、执行、撤销）都要读写文件夹，挪大文件夹、比内容指纹会很久：放到阻塞线程池里跑，
/// 不占主线程，也不占异步运行时的工作线程。线程本身没跑完（不该发生）时说这次已失效、请重来
async fn scope_blocking<T: Send + 'static>(
    app: tauri::AppHandle,
    task: impl FnOnce(&AppState) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || task(&app.state::<AppState>()))
        .await
        .map_err(|e| {
            cmd_error::raw_failed(&e.to_string(), &sophia_core::t!("skills.scope.planMissing"))
        })?
}

fn plan_skill_scope_now(
    request: &skill_scope::ScopeRequest,
    state: &AppState,
) -> Result<PlannedScope, String> {
    let (sources, targets, hidden) = discover_with_hidden(state)?;
    let settings = subscribed_settings(state, &sources, &targets)?;
    let copies = load_copies(state)?;
    let home = runtime_env()?.home;
    let hold = held_dir()?;
    let mut plan = skill_scope::plan(
        request,
        &skill_scope::ScopeInputs {
            sources: &sources,
            targets: &targets,
            hidden: &hidden,
            subs: &settings.subscriptions,
            copies: &copies,
            home: &home,
            git: &sophia_core::keyhint::probe,
            hold: &hold,
        },
    )
    .map_err(|e| cmd_error::said(e))?;
    // 放不进暂存处的（外置盘上的原件跨卷挪过去等）计划时就说：目标列表里标 `off`，选着的那个墨键灰着
    skill_scope::block_unholdable(&mut plan, &hold);
    let plan_id = state
        .next_delete_plan
        .fetch_add(1, Ordering::Relaxed)
        .to_string();
    let view = plan.view.clone();
    let mut plans = state
        .scope_plan
        .lock()
        .map_err(|_| cmd_error::said(sophia_core::t!("skills.scope.planMissing")))?;
    plans.push((plan_id.clone(), plan));
    if plans.len() > SCOPE_PLANS {
        let over = plans.len() - SCOPE_PLANS;
        plans.drain(..over);
    }
    Ok(PlannedScope { plan_id, view })
}

/// 修改生效范围的结果：逐项报告；做成了带撤销 id（接进 ⌘Z 同一个撤销）；中途失败时已做的全部退回（`rolled_back`）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScopeChanged {
    report: SyncReport,
    undo_id: Option<String>,
    rolled_back: bool,
    /// 退回时没退成的那几处的路径（界面数数、进「!」）；都退成了为空
    unrestored: Vec<PathBuf>,
}

/// 执行服务端存着的那份修改生效范围计划（用后即弃：取出这一份、其余几份一并作废，同一个 `plan_id` 不能重放）。
/// core 先过闸门：计划之后情况有变、还没选目标、目标里谁都用不了、要暂存的放不进暂存处都拒绝，给一句原因（`[invalid]`），
/// 什么都不动。挪大文件夹会很久，在阻塞线程池里跑（`scope_blocking`）。锁的先后：计划表（取完即放）→ 本页的撤销槽
/// （拿着直到做完，同一时刻只有一次修改在做；扫描收尾、`release_undo` 见它被占着就不碰）
#[tauri::command]
async fn change_skill_scope(
    app: tauri::AppHandle,
    plan_id: String,
) -> Result<ScopeChanged, String> {
    scope_blocking(app, move |state| change_skill_scope_now(&plan_id, state)).await
}

fn change_skill_scope_now(plan_id: &str, state: &AppState) -> Result<ScopeChanged, String> {
    let plan = {
        let mut plans = state
            .scope_plan
            .lock()
            .map_err(|_| cmd_error::said(sophia_core::t!("skills.scope.planMissing")))?;
        let Some(at) = plans.iter().position(|(id, _)| id == plan_id) else {
            return Err(cmd_error::said(sophia_core::t!("skills.scope.planMissing")));
        };
        let (_, plan) = plans.swap_remove(at);
        plans.clear();
        plan
    };
    let hold_root = held_dir()?;
    // 先过闸门：拒绝时什么都不动，上一次修改生效范围的撤销机会留着
    skill_scope::precheck(&plan, &hold_root, &sophia_core::keyhint::probe)
        .map_err(|e| cmd_error::said(e))?;
    let mut undo_slot = state
        .scope_undo
        .lock()
        .map_err(|_| cmd_error::said(sophia_core::t!("shell.error.undoCorrupt")))?;
    // 新的一次修改：上一次的撤销机会过去（它那一窗已被这一次顶掉），只收它暂存的那几份（同删原件，#509）；
    // 别的撤销（删原件、市场更新）暂存的不动：它们那一窗可能还在
    if let Some((_, prior)) = undo_slot.take() {
        log_unreleased(sync::release_items(&hold_root, &prior.held_items()));
    }
    let outcome = skill_scope::execute(
        &plan,
        &state.store,
        &hold_root,
        &sophia_core::keyhint::probe,
    )
    .map_err(|e| cmd_error::said(e))?;
    let undo_id = outcome.undo.map(|undo| {
        let id = state
            .next_delete_plan
            .fetch_add(1, Ordering::Relaxed)
            .to_string();
        *undo_slot = Some((id.clone(), undo));
        id
    });
    Ok(ScopeChanged {
        report: outcome.report,
        undo_id,
        rolled_back: outcome.rolled_back,
        unrestored: outcome.unrestored,
    })
}

/// 撤销最近一次修改生效范围：逆序放回（原件挪回、软链接指回、被替换的、同名清单里删掉的那份放回、
/// 规则排除与安装记录改回）。记录用过即删；被改动过的不硬撤，逐条如实上报。挪回大文件夹同样在阻塞线程池里跑
#[tauri::command]
async fn undo_skill_scope(
    app: tauri::AppHandle,
    undo_id: String,
) -> Result<skill_scope::ScopeUndone, String> {
    let undone = scope_blocking(app, move |state| undo_skill_scope_now(&undo_id, state)).await;
    // 日志只记报告（同别的撤销命令）；被替换的那份暂存在哪原样交给界面
    let _ = undo_log::logged(
        "undo_skill_scope",
        undone
            .as_ref()
            .map(|u| u.report.clone())
            .map_err(String::clone),
    );
    undone
}

fn undo_skill_scope_now(
    undo_id: &str,
    state: &AppState,
) -> Result<skill_scope::ScopeUndone, String> {
    // 撤销槽拿着直到放回做完：扫描收尾见它被占着就不收暂存处，不会把正要放回的那几份移进废纸篓
    let mut slot = state
        .scope_undo
        .lock()
        .map_err(|_| cmd_error::said(sophia_core::t!("shell.error.undoCorrupt")))?;
    let undo = match slot.as_ref() {
        Some((id, _)) if id.as_str() == undo_id => slot.take().expect("刚判过是 Some").1,
        _ => return Err(cmd_error::said(sophia_core::t!("skills.scope.undoExpired"))),
    };
    // 整次没撤（原件或被替换的那份放不回原处）时撤销照样用掉：暂存的那几份留在暂存处，退出时移到废纸篓
    let undone = skill_scope::undo(&undo, &state.store);
    drop(slot);
    Ok(undone)
}

/// 来源管理页：这个位置（`DomainPage.key`）已订阅的来源，以及 `+ 来源` 的两组候选。只读
#[tauri::command]
fn list_sources(
    domain: String,
    state: tauri::State<'_, AppState>,
) -> Result<subscriptions::SourceList, String> {
    // 只读：同 `overview`，realpath 记住
    sophia_core::fs::remember_real_paths(|| {
        let (sources, targets) = discover(&state)?;
        let settings = subscribed_settings(&state, &sources, &targets)?;
        let home = runtime_env()?.home;
        Ok(subscriptions::list(
            &domain,
            &sources,
            &targets,
            &settings.subscriptions,
            &settings.auto_links,
            &settings.sync_agents,
            &home,
            &load_copies(&state)?,
        ))
    })
}

/// 存放位置页 `+ 文件夹`（#638）：在这个位置订阅用户选的文件夹。只记订阅，不建链；自动同步由之后的扫描默认打开。
/// 返回加上的那一行（名字、skill 数），给提示条与高亮；加不进来的原因是给人看的一句
#[tauri::command]
fn subscribe_source(
    domain: String,
    path: PathBuf,
    state: tauri::State<'_, AppState>,
) -> Result<subscriptions::SourceSummary, String> {
    let _settings_guard = state.store.lock_settings();
    let (sources, targets) = discover(&state)?;
    let mut settings = subscribed_settings(&state, &sources, &targets)?;
    let shown = subscriptions::subscribe(
        &mut settings.subscriptions,
        &domain,
        &path,
        &sources,
        &targets,
        &load_copies(&state)?,
        &runtime_env()?.home,
    )
    .map_err(|e| cmd_error::said(e))?;
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))?;
    Ok(shown)
}

/// 存放位置页一行的 `自动同步` 开关（#638）：打开只管从此刻起新出现的；关掉记一条「关」，之后不再默认打开。
/// 关掉时装着没显示的那几家的目标也撤（同移除来源，#487）
#[tauri::command]
fn set_source_auto_sync(
    domain: String,
    source_id: String,
    on: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let (sources, targets, hidden) = discover_with_hidden(&state)?;
    let mut settings = subscribed_settings(&state, &sources, &targets)?;
    let scope: Vec<Target> = if on {
        targets
    } else {
        targets.into_iter().chain(hidden).collect()
    };
    subscriptions::set_auto_sync(
        &mut settings.auto_links,
        &settings.sync_agents,
        &domain,
        &source_id,
        on,
        &sources,
        &scope,
    )
    .map_err(|e| cmd_error::said(e))?;
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

/// 存放位置页节头「自动同步到」菜单里勾上 / 取消一家（#640）：改的是这个生效范围。勾上只管从此刻起新出现的；
/// 取消只是以后不再往它推，已建的链接、各文件夹的开 / 关都不动
#[tauri::command]
fn set_scope_sync_agent(
    domain: String,
    target_id: String,
    on: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let (sources, targets) = discover(&state)?;
    let mut settings = subscribed_settings(&state, &sources, &targets)?;
    let subs = settings.subscriptions.clone();
    subscriptions::set_sync_agent(
        &mut settings.sync_agents,
        &mut settings.auto_links,
        &subs,
        &domain,
        &target_id,
        on,
        &sources,
        &targets,
        &load_copies(&state)?,
    )
    .map_err(|e| cmd_error::said(e))?;
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

/// 移除来源前的只读清单：会撤掉的软链与副本（skill × agent，两者不分），给确认框列出。
/// 原件在这个位置里的来源返回拒绝的原因
#[tauri::command]
fn plan_remove_source(
    domain: String,
    source_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<subscriptions::SourceRemoval, String> {
    // 没显示的那一家文件夹里的链接也撤（#487 拍板），清单上写它的产品名
    let (sources, targets, hidden) = discover_with_hidden(&state)?;
    let all: Vec<Target> = targets.into_iter().chain(hidden).collect();
    subscriptions::plan_remove(&domain, &source_id, &sources, &all, &load_copies(&state)?)
}

/// 从这个位置移除来源：撤掉它在这里的软链与副本（删前重校验），再删订阅记录与规则里本位置的目标。
/// 执行时按当下的文件系统重新算清单，不沿用确认框那一份
#[tauri::command]
fn remove_source(
    domain: String,
    source_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<SyncReport, String> {
    let _settings_guard = state.store.lock_settings();
    let (sources, targets, hidden) = discover_with_hidden(&state)?;
    let mut settings = subscribed_settings(&state, &sources, &targets)?;
    // 没显示的那一家文件夹里的链接也撤、它的自动加到目标也撤（#487 拍板）
    let all: Vec<Target> = targets.into_iter().chain(hidden).collect();
    let report = subscriptions::remove(
        &domain,
        &source_id,
        &sources,
        &all,
        &mut settings.subscriptions,
        &mut settings.auto_links,
        Some(&state.store),
    )
    .map_err(|e| cmd_error::said(e))?;
    // 这里手上就是要写回的那份设置：在它上面去掉 `info/exclude` 的行、划掉记录（#638），别另读一份再被它盖掉
    let (done, failed) = skill_scope::unexclude_removed(
        &skills::project_removed(&report, &all),
        &settings.auto_excludes,
    );
    skill_scope::forget_excludes(&mut settings.auto_excludes, &done);
    log_exclude_failures("unexclude failed", failed);
    remember_unexcludes(&state, done);
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))?;
    Ok(report)
}

/// MCP 扫描一次，并读设置、认领订阅：来源管理页的命令都从这一步开始
fn mcp_scanned(
    state: &AppState,
) -> Result<
    (
        sophia_core::mcp::McpDiscovery,
        sophia_core::mcp::McpOverview,
        sophia_core::store::Settings,
    ),
    String,
> {
    let discovery = discover_mcp(state)?;
    let mut overview = sophia_core::mcp::scan(&discovery.locations);
    overview.issues.extend(discovery.issues.iter().cloned());
    let settings = state
        .store
        .load_settings_adopting_mcp_subscriptions(&overview)
        .map_err(|e| cmd_error::data_unread(e))?;
    Ok((discovery, overview, settings))
}

/// MCP 来源管理页：这个位置（域 key）已订阅的来源，以及 `+ 来源` 的两组候选。只读
#[tauri::command]
fn list_mcp_sources(
    domain: String,
    state: tauri::State<'_, AppState>,
) -> Result<mcp_sources::McpSourceList, String> {
    let (_, overview, settings) = mcp_scanned(&state)?;
    Ok(mcp_sources::list(
        &domain,
        &overview,
        &settings.mcp_subscriptions,
        &settings.mcp_auto_imports,
        &settings.mcp_sync_agents,
    ))
}

/// 在这个位置订阅一处 MCP 配置（位置 id）。只记订阅，不写配置
#[tauri::command]
fn subscribe_mcp_source(
    domain: String,
    source_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let (_, overview, mut settings) = mcp_scanned(&state)?;
    mcp_sources::subscribe(
        &mut settings.mcp_subscriptions,
        &domain,
        &source_id,
        &overview,
    )
    .map_err(|e| cmd_error::said(e))?;
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

/// 移除 MCP 来源前的只读清单：本位置哪几处有一份与它一致的（服务名 × 位置），给确认框列出。
/// 这个位置自己的配置返回拒绝的原因
#[tauri::command]
fn plan_remove_mcp_source(
    domain: String,
    source_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<mcp_sources::McpSourceRemoval, String> {
    let discovery = discover_mcp(&state)?;
    mcp_sources::plan_remove(&domain, &source_id, &discovery.locations)
}

/// 从这个位置移除 MCP 来源：只拿掉确认过的那几项，执行前逐项重校验仍与来源一致，
/// 改过的跳过；再删订阅记录与往这里写的规则。来源本身不动
#[tauri::command]
fn remove_mcp_source(
    domain: String,
    source_id: String,
    items: Vec<mcp_sources::McpRemovalItem>,
    state: tauri::State<'_, AppState>,
) -> Result<sophia_core::mcp::McpReport, String> {
    // 会写 ~/.codex/config.toml：与模型页、MCP 写入共用一把锁（同步命令，见 auto_import_mcp）。
    // 也改设置：配置写锁在前、设置锁在后，读设置到写回全程拿着
    let _config_guard = state.config_lock.blocking_lock();
    let _settings_guard = state.store.lock_settings();
    let (discovery, _, mut settings) = mcp_scanned(&state)?;
    let report = {
        mcp_sources::remove(
            &domain,
            &source_id,
            &items,
            &discovery.locations,
            &mut settings.mcp_subscriptions,
            &mut settings.mcp_auto_imports,
            &state.store.backups_dir(),
        )
        .map_err(|e| cmd_error::said(e))?
    };
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))?;
    Ok(report)
}

#[tauri::command]
fn list_manual_sources(state: tauri::State<'_, AppState>) -> Result<Vec<PathBuf>, String> {
    Ok(state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?
        .manual_sources)
}

#[tauri::command]
fn add_manual_source(path: PathBuf, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let path = normalize(&path);
    let mut settings = state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?;
    if !settings.manual_sources.contains(&path) {
        settings.manual_sources.push(path);
    }
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

#[tauri::command]
fn remove_manual_source(path: PathBuf, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let path = normalize(&path);
    let mut settings = state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?;
    settings.manual_sources.retain(|p| normalize(p) != path);
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

#[tauri::command]
fn list_auto_links(state: tauri::State<'_, AppState>) -> Result<Vec<AutoLink>, String> {
    Ok(state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?
        .auto_links)
}

/// 配置文件页一行的自动同步开关（#646，默认关）：打开只管从此刻起新出现的，往这个范围勾着的 agent 写（跳过来源自己那家）；
/// 关掉删掉规则。规则里只记位置身份，不保存任何 MCP 定义或凭据
#[tauri::command]
fn set_mcp_source_sync(
    domain: String,
    source_id: String,
    on: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let (_, overview, mut settings) = mcp_scanned(&state)?;
    sophia_core::mcp::sync::set_source(
        &mut settings.mcp_auto_imports,
        &mut settings.mcp_sync_agents,
        &overview,
        &domain,
        &source_id,
        on,
    )
    .map_err(|e| cmd_error::said(e))?;
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

/// 配置文件页节头「自动同步到」菜单里勾上 / 取消一家（#646）：改的是这个生效范围。勾上只管从此刻起新出现的；
/// 取消只是以后不再往它写，已经写进去的、各配置文件的开 / 关都不动
#[tauri::command]
fn set_mcp_scope_sync_agent(
    domain: String,
    agent_id: String,
    on: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let (_, overview, mut settings) = mcp_scanned(&state)?;
    sophia_core::mcp::sync::set_agent(
        &mut settings.mcp_sync_agents,
        &mut settings.mcp_auto_imports,
        &overview,
        &domain,
        &agent_id,
        on,
    )
    .map_err(|e| cmd_error::said(e))?;
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

/// 新建或合并一条规则；解除排除由 `include_auto_link` 单独做
#[tauri::command]
fn set_auto_link(
    source: PathBuf,
    targets: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    // baseline 在 core 里按此刻本体位置的全部 skill 拍，规则只管以后新出现的
    let (sources, _) = discover(&state)?;
    update_auto_links(&state, |rules| {
        skills::upsert_auto_link(rules, &sources, &source, &targets)
    })
}

#[tauri::command]
fn remove_auto_link(source: PathBuf, state: tauri::State<'_, AppState>) -> Result<(), String> {
    update_auto_links(&state, |rules| skills::remove_auto_link(rules, &source))
}

/// 只撤该本体位置的部分目标；目标去空则整条规则删除
#[tauri::command]
fn remove_auto_link_targets(
    source: PathBuf,
    targets: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    update_auto_links(&state, |rules| {
        skills::remove_auto_link_targets(rules, &source, &targets)
    })
}

/// 只在这个目标上排除：别的位置照常自动链接
#[tauri::command]
fn exclude_auto_link(
    source: PathBuf,
    target: String,
    skill: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    update_auto_links(&state, |rules| {
        skills::exclude(rules, &source, &target, &skill)
    })
}

#[tauri::command]
fn include_auto_link(
    source: PathBuf,
    target: String,
    skill: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    update_auto_links(&state, |rules| {
        skills::include(rules, &source, &target, &skill)
    })
}

fn update_auto_links(
    state: &AppState,
    edit: impl FnOnce(&mut Vec<AutoLink>),
) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let mut settings = state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?;
    edit(&mut settings.auto_links);
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

/// 全部品牌与产品及其勾选、安装状态，外加显示上限。返回全部而不只是已安装的：
/// 设置页要列出「未安装的 N 个」（只是信息，未安装的不在不显示名单里）
#[tauri::command]
fn list_harnesses(state: tauri::State<'_, AppState>) -> Result<HarnessList, String> {
    let env = runtime_env()?;
    let (_, settings) = installed_and_settings(&state, &env)?;
    let installed: std::collections::HashSet<String> = discovery::installed_products(&env)
        .into_iter()
        .map(|h| h.id)
        .collect();
    let skill_ids: std::collections::HashSet<String> = discovery::all_harnesses(&env)
        .into_iter()
        .map(|h| h.id)
        .collect();
    let mut harnesses = Vec::new();
    let mut brands = Vec::new();
    for brand in discovery::all_brands(&env) {
        let enabled = !settings.disabled_harnesses.contains(&brand.id);
        let installed_products: Vec<String> = brand
            .products
            .iter()
            .filter(|h| installed.contains(&h.id))
            .map(|h| h.id.clone())
            .collect();
        for h in brand.products {
            let (skill_user, skill_project) = discovery::skill_columns(&env, &h);
            harnesses.push(HarnessStatus {
                enabled,
                installed: installed.contains(&h.id),
                skills: skill_ids.contains(&h.id),
                mcp: sophia_core::mcp::supports(&h.id),
                mcp_trust: sophia_core::mcp::trust_app(&h.id).is_some(),
                skill_user,
                skill_project,
                id: h.id,
                display_name: h.display_name,
                brand: h.brand,
                brand_name: h.brand_name,
            });
        }
        brands.push(BrandStatus {
            id: brand.id,
            name: brand.name,
            enabled,
            installed: !installed_products.is_empty(),
            installed_products,
        });
    }
    Ok(HarnessList {
        max_shown: discovery::MAX_SHOWN,
        harnesses,
        brands,
    })
}

/// 勾选 / 取消勾选一个品牌（`id` 是品牌 id，#251）；显示已满时勾第 5 个会被拒，错误信息就是给用户看的那句
#[tauri::command]
fn set_harness_enabled(
    id: String,
    enabled: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _settings_guard = state.store.lock_settings();
    let env = runtime_env()?;
    // 同 `installed_and_settings`，只是这里是保存：读写设置失败说「设置保存失败」，显示已满的那句原样说
    let ids = discovery::installed_brands(&env);
    let mut settings = state
        .store
        .load_settings_reconciling_shown(&ids)
        .map_err(|e| cmd_error::settings_unsaved(e))?;
    discovery::set_shown(&ids, &mut settings, &id, enabled).map_err(|e| cmd_error::said(e))?;
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

/// 设置「生效范围」的项目格：自动检测的与手动选的（存在的才列），带勾没勾；不够自动勾上的待选没勾（#632）
#[tauri::command]
fn list_projects(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<discovery::ProjectScope>, String> {
    let env = runtime_env()?;
    let (installed, settings) = installed_and_settings(&state, &env)?;
    let harnesses = discovery::enabled(installed, &settings);
    let manual = state
        .store
        .load_projects()
        .map_err(|e| cmd_error::data_unread(e))?;
    Ok(discovery::project_scopes(
        discovery::projects(&env, &harnesses, &manual),
        discovery::pending_projects(&env, &harnesses, &manual),
        &settings.hidden_projects,
    ))
}

/// `+ 项目` / 应用菜单「添加项目…」：选的文件夹记进 projects.json、默认勾上，返回它在项目列表里的写法
/// （「更多」浮层加好后据它切到这个项目，#665；同一处先前按软链写法检测到的，返回那个写法）；
/// 当不了项目的（主目录、不是文件夹）拒绝，错误信息就是给用户看的那句
#[tauri::command]
fn add_project(path: PathBuf, state: tauri::State<'_, AppState>) -> Result<String, String> {
    let env = runtime_env()?;
    let _settings_guard = state.store.lock_settings();
    let mut manual = state
        .store
        .load_projects()
        .map_err(|e| cmd_error::data_unread(e))?;
    let mut settings = state
        .store
        .load_settings()
        .map_err(|e| cmd_error::data_unread(e))?;
    let path = discovery::add_manual_project(&env, &mut manual, &mut settings, &path)
        .map_err(|e| cmd_error::said(e))?;
    state
        .store
        .save_projects(&manual)
        .map_err(|e| cmd_error::data_unsaved(e))?;
    state
        .store
        .save_settings(&settings)
        .map_err(|e| cmd_error::settings_unsaved(e))?;
    let (installed, settings) = installed_and_settings(&state, &env)?;
    let harnesses = discovery::enabled(installed, &settings);
    let listed = discovery::listed_as(&discovery::projects(&env, &harnesses, &manual), &path);
    Ok(listed.to_string_lossy().into_owned())
}

/// 「生效范围」里勾上 / 取消勾一个项目。取消勾只是不显示，已建好的链接原样留着；
/// 没勾的待选勾上时记成手动选的（`discovery::toggle_project`，#632）
#[tauri::command]
fn set_project_shown(
    path: PathBuf,
    shown: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let env = runtime_env()?;
    let (installed, _) = installed_and_settings(&state, &env)?;
    let _settings_guard = state.store.lock_settings();
    let mut settings = state
        .store
        .load_settings()
        .map_err(|e| cmd_error::settings_unsaved(e))?;
    let harnesses = discovery::enabled(installed, &settings);
    let mut manual = state
        .store
        .load_projects()
        .map_err(|e| cmd_error::data_unread(e))?;
    let toggled =
        discovery::toggle_project(&env, &harnesses, &mut manual, &mut settings, &path, shown);
    // 写的先后同 `add_project`：先手动项目，再设置
    if toggled.manual.is_some() {
        state
            .store
            .save_projects(&manual)
            .map_err(|e| cmd_error::data_unsaved(e))?;
    }
    if toggled.settings {
        state
            .store
            .save_settings(&settings)
            .map_err(|e| cmd_error::settings_unsaved(e))?;
    }
    Ok(())
}

/// 此刻的毫秒时间戳；时钟早于 1970 时记 0
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 看过的新手提示 id（前端 `src/hints.ts` 登记）
#[tauri::command]
fn list_seen_hints(state: tauri::State<'_, AppState>) -> Result<Vec<String>, String> {
    state
        .store
        .seen_hints()
        .map_err(|e| cmd_error::data_unread(e))
}

/// 记下一条看过的新手提示（关掉或学会）；去重、空串忽略
#[tauri::command]
fn mark_hint_seen(id: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state
        .store
        .mark_hint_seen(&id)
        .map_err(|e| cmd_error::settings_unsaved(e))
}

/// 上次是不是意外退出的（崩溃、被强制结束、断电；spec 2026-10-04-local-diagnostics R8）。
/// 怎么提示由上报反馈那份 spec 决定，本身不带界面
#[tauri::command]
fn last_exit_unexpected(state: tauri::State<'_, AppState>) -> bool {
    state.last_exit_unexpected.load(Ordering::SeqCst)
}

/// 这次启动时设置文件（settings.json / projects.json）坏了、已另存并按默认值重置（spec S7）。
/// 界面据此提示一次：第三方模型随设置一起关了，Codex 已在启动时改回官方
#[tauri::command]
fn settings_repaired(state: tauri::State<'_, AppState>) -> bool {
    state.settings_repaired.load(Ordering::SeqCst)
}

/// 启动最早期修坏文件（spec S7）：读不出的 settings.json / projects.json 另存为 `.broken-<时间>`，
/// 之后一切按默认值走。只有界面进程做；返回有没有修过
fn repair_store_files(store: &Store) -> bool {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    match store.repair_if_corrupt(now) {
        Ok(moved) if moved.is_empty() => false,
        Ok(moved) => {
            for path in &moved {
                log::warn!("设置文件损坏，已另存为 {} 并重置", path.display());
            }
            true
        }
        Err(e) => {
            log::warn!("检查设置文件是否损坏时出错：{e}");
            false
        }
    }
}

/// 项目筛选片与「更多」浮层排序用的最近活跃时间，按传入顺序返回。只读元数据，不写盘
#[tauri::command]
fn project_times(paths: Vec<PathBuf>) -> Result<Vec<sophia_core::activity::ProjectTimes>, String> {
    let env = runtime_env()?;
    let claude_projects = env
        .vars
        .get("CLAUDE_CONFIG_DIR")
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| env.home.join(".claude"))
        .join("projects");
    let agent_dirs = sophia_core::activity::agent_dir_names(&discovery::all_harnesses(&env));
    Ok(paths
        .iter()
        .map(|p| sophia_core::activity::project_times(p, &claude_projects, &agent_dirs))
        .collect())
}

/// 在专用线程上执行的命令（`file_commands`）：名单与分发函数出自同一份列表，不会对不上。
/// `market:` 之后是 `market.rs` 里的
macro_rules! file_commands {
    ($($cmd:ident),* $(,)? ; market: $($market:ident),* $(,)?) => {
        {
            let names: &'static [&'static str] = &[$(stringify!($cmd),)* $(stringify!($market),)*];
            let handler: file_commands::Handler<tauri::Wry> =
                Box::new(tauri::generate_handler![$($cmd,)* $(market::$market,)*]);
            (names, handler)
        }
    };
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 应用标识（开发版带 `.dev`）最先定：日志目录、运行标记都按它分，日志插件注册时就要用
    let context = tauri::generate_context!();
    diagnostics::set_identity(&context.config().identifier);
    // 设置文件坏了先修（spec S7）：在任何人读设置之前；之后读到的都是默认值
    let store = Store::new(runtime_store_dir().unwrap_or_else(|e| panic!("{e}")));
    let repaired = repair_store_files(&store);
    // 界面语言最先定：下面 `menu::build` 建应用菜单时就要按它取名字（spec 2026-09-30-language-and-theme R13）
    language::init(&store);
    // 同一时间只运行一个 Sophia（spec 2026-10-03-gateway-in-app R3）：必须第一个注册，第二个进程在它的 setup 里就退出。
    // 再次打开时把已有的主窗口带到前面（窗口藏在菜单栏里时插件不管）
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 第二个实例被拦下时它自己什么都不说就退了（exit 0）；在活着的这个实例里记一条，
            // 排查「新开的 Sophia 怎么没出来」时有据可查（2026-10-05 retro）
            log::info!("又开了一个 Sophia，已被拦下；把现有窗口带到前面");
            #[cfg(target_os = "macos")]
            tray::show_main(app);
            #[cfg(not(target_os = "macos"))]
            if let Some(window) = tauri::Manager::get_webview_window(app, tray::MAIN) {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    // 本机日志（spec 2026-10-04-local-diagnostics R1–R3）：紧跟单实例之后注册，第二个进程不必开日志文件
    let builder = builder.plugin(diagnostics::log_plugin());
    // 托盘面板要做成不激活应用的 NSPanel（tray.rs），面板登记表由这个插件管
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_nspanel::init());
    // 原生应用菜单（D15）：只在 macOS 上装，别的系统上菜单栏会画进窗口里
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build).on_menu_event(menu::on_event);
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // 应用内更新：查清单、下载、验签、装都在插件里，`app_update.rs` 的命令按线路逐个调它（GitHub → 国内线路）并给出错分类，前端只负责问与决定。
        // 重启交给 process 插件——装完不重启，用户还在跑旧的那一份。
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // 右键「拷贝路径」：选中项在原生菜单关掉之后才执行，已不在网页的用户手势里，
        // WKWebView 的 navigator.clipboard 会拒绝（NotAllowedError）；走原生剪贴板
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(AppState {
            config_lock: Default::default(),
            gateway: {
                let gateway = gateway::build(runtime_store_dir().unwrap_or_else(|e| panic!("{e}")));
                // 崩溃时先把 Codex 设置改回原样再退出（spec 2026-10-05-exit-fallback R1）：
                // 和关机走同一条 exit_sync，只改 Codex、有时限、不起子进程
                if let Some(app) = gateway.clone() {
                    diagnostics::on_panic_exit(move || app.exit_sync());
                }
                // 设置刚被重置（spec S7）：第三方模型的「开着」随之丢了，Codex 设置却还指着本机网关——
                // 立刻按值改回，不等退出。和关机走同一条 exit_sync
                if repaired {
                    if let Some(app) = gateway.as_ref() {
                        app.exit_sync();
                    }
                }
                gateway
            },
            store,
            watcher: Mutex::new(None),
            skill_watch: Mutex::new(None),
            mcp_plan: Mutex::new(None),
            next_mcp_plan: AtomicU64::new(1),
            mcp_undo: Mutex::new(Vec::new()),
            next_mcp_undo: AtomicU64::new(1),
            delete_plan: Mutex::new(None),
            next_delete_plan: AtomicU64::new(1),
            delete_undo: Mutex::new(None),
            unlink_undo: Mutex::new(None),
            recent_unexcludes: Mutex::new(Vec::new()),
            scope_plan: Mutex::new(Vec::new()),
            scope_undo: Mutex::new(None),
            last_exit_unexpected: Default::default(),
            settings_repaired: std::sync::atomic::AtomicBool::new(repaired),
        })
        // 发现与安装的运行时状态（缓存、撤销记录），字段由 market.rs 自己管
        .manage(market::MarketState::default())
        .manage(app_update::UpdateState::default())
        .invoke_handler({
            // 读写 skill / MCP 文件夹的同步命令在专用线程上按到达顺序执行，不占主线程（#574，见 file_commands）
            let (names, files) = file_commands![
                scan_all,
                scan_mcp,
                mcp_field_diff,
                mcp_endpoint,
                propose_mcp_sync,
                apply_mcp,
                check_mcp_key_hints,
                uncommit_mcp,
                set_mcp_commit,
                delete_mcp_original,
                mcp_undo_write,
                propose_links,
                propose_unlinks,
                remove_links,
                undo_remove_links,
                apply_all,
                split_whole_link,
                plan_delete_source,
                plan_keep_copy,
                skill_copy_info,
                delete_source,
                undo_delete_source,
                release_undo,
                list_sources,
                subscribe_source,
                set_source_auto_sync,
                set_scope_sync_agent,
                plan_remove_source,
                remove_source,
                list_mcp_sources,
                subscribe_mcp_source,
                plan_remove_mcp_source,
                remove_mcp_source,
                list_projects,
                add_project,
                set_project_shown,
                list_manual_sources,
                add_manual_source,
                remove_manual_source,
                project_times,
                list_auto_links,
                set_auto_link,
                remove_auto_link,
                remove_auto_link_targets,
                exclude_auto_link,
                include_auto_link,
                set_mcp_source_sync,
                set_mcp_scope_sync_agent,
                list_harnesses,
                set_harness_enabled,
                ;
                market:
                market_plan_mcp_install,
                market_undo,
            ];
            let main: file_commands::Handler<tauri::Wry> = Box::new(tauri::generate_handler![
                mcp_open_trust_app,
                plan_skill_scope,
                change_skill_scope,
                undo_skill_scope,
                list_seen_hints,
                mark_hint_seen,
                gateway::gateway_state,
                gateway::gateway_fix_file_owner,
                gateway::gateway_open_file,
                gateway::gateway_presets,
                gateway::gateway_pick,
                gateway::gateway_pick_typed,
                gateway::gateway_reorder_picks,
                gateway::gateway_restore_order,
                gateway::gateway_enable,
                gateway::gateway_restore,
                gateway::gateway_takeover,
                gateway::gateway_restart,
                gateway::gateway_restart_codex,
                gateway::gateway_launch_codex,
                gateway::gateway_restart_claude,
                gateway::gateway_launch_claude,
                providers::providers_list,
                providers::providers_add,
                providers::providers_edit,
                providers::providers_refetch,
                providers::providers_remove,
                tray::tray_open_main,
                tray::tray_set_height,
                tray::tray_hide,
                quit::quit_preview,
                quit::app_quit,
                quit::app_exit_now,
                autostart::autostart_get,
                autostart::autostart_set,
                menu::set_menu_state,
                // ── 发现与安装（spec 2026-09-27-skill-mcp-market）：T0 预留，实现在 market.rs ──
                market::market_popular,
                market::market_search_skills,
                market::market_mcp_board,
                market::market_mcp_row,
                market::market_search_mcp,
                market::market_skill_readme,
                market::market_mcp_readme,
                market::market_resolve_link,
                market::market_plan_skill_install,
                market::market_install_skill,
                market::market_repo_skills,
                market::market_skill_descriptions,
                market::market_repo_info,
                app_update::app_update_check,
                app_update::app_update_install,
                market::market_install_mcp,
                market::market_parse_mcp_json,
                market::market_check_updates,
                market::market_update_skills,
                market::market_dismiss_updates,
                market::skill_update_settings,
                market::set_auto_check_skill_updates,
                // ── 菜单栏用量（spec 2026-09-26-menubar-usage）──
                usage::usage_view,
                usage::usage_settings,
                usage::usage_set_settings,
                appearance::appearance,
                appearance::set_appearance,
                language::ui_language,
                language::set_ui_language,
                usage::usage_refresh,
                usage::usage_connect,
                usage::usage_connect_cancel,
                usage::usage_connect_seen,
                usage::usage_connect_reopen,
                last_exit_unexpected,
                settings_repaired,
                diagnostics::redact_text,
                diagnostics::debug_fault,
                diagnostics::debug_toast_hold,
                report::report_settings,
                report::set_auto_report,
                report::report_count_frontend,
                feedback::feedback_upload_shot,
                feedback::feedback_send
            ]);
            file_commands::split(names, files, main)
        })
        .setup(|_app| {
            // 后台问一次登录 shell 要 PATH 与两个目录变量（spec S16）：不等它，问到之前按现状找程序。
            // 放在 setup 里而不是更早：日志插件此时已装好，问到没问到有一条日志可查
            sophia_gateway::login_env::start();
            // 本机诊断最先接上：日志目录、启动日志、上次是否意外退出（运行标记在数据目录下）
            {
                use tauri::Manager;
                let data_dir = runtime_store_dir().ok();
                let unexpected = diagnostics::on_setup(_app, data_dir.as_deref());
                _app.state::<AppState>()
                    .last_exit_unexpected
                    .store(unexpected, Ordering::SeqCst);
            }
            // 上次运行里还暂存着的（退出时没收成、意外退出没走到收尾）：撤销机会已随上次运行过去，移进废纸篓
            match held_dir() {
                Ok(dir) => log_unreleased(sync::release_held(&dir)),
                Err(e) => log::warn!("找不到暂存原件的目录：{e}"),
            }
            // 外观：按存下的设到窗口上（各平台都有；托盘面板在下面建好之后再设一次）
            appearance::apply_saved(_app.handle());
            // 菜单栏入口只在 macOS 上有：模型注入本身只支持 macOS
            #[cfg(target_os = "macos")]
            {
                // 面板、图标建不成只记日志，不拦启动（spec prelaunch-five R1–R4）
                tray::setup(_app);
                menu::after_setup(_app.handle());
                appearance::apply_saved(_app.handle());
            }
            // 用量调度：托盘建好之后再起，第一次交出状态时菜单栏按钮已经在了
            if let Err(e) = usage::setup(_app) {
                log::warn!("用量调度没起来，菜单栏不显示用量：{e}");
            }
            // 开机启动默认开（spec 2026-10-05-keep-running R1）：第一次打开注册一次，之后以系统为准
            if let Ok(dir) = runtime_store_dir() {
                autostart::default_on_first_launch(_app.handle().clone(), dir);
            }
            // 自动上报：没有接收服务地址（开发版、自己编译的版本）或设了 DO_NOT_TRACK 时什么都不做；
            // 有就 30 秒后起后台循环
            report::setup(_app);
            // 模型网关接上（spec 2026-10-03-gateway-in-app R12–R14）：先卸掉旧版留下的 launchd 服务（它占着端口），
            // 再按「开着」起路由、写设置。会写 Codex 设置，取配置写锁；普通线程上可以 blocking_lock。
            // 做完通知界面重读状态（端口说明、开关）
            {
                use tauri::Manager;
                let state = _app.state::<AppState>();
                if let Some(gateway) = state.gateway.clone() {
                    let lock = state.config_lock.clone();
                    let handle = _app.handle().clone();
                    std::thread::spawn(move || {
                        {
                            let _guard = lock.blocking_lock();
                            if let Err(e) = gateway.migrate_legacy_service() {
                                log::warn!("卸旧版路由服务失败：{e}");
                            }
                            for error in gateway.attach().errors {
                                log::warn!("接上模型网关失败：{}", error.message);
                            }
                        }
                        let _ = handle.emit("gateway-changed", ());
                    });
                }
            }
            Ok(())
        })
        .on_window_event(|_window, _event| {
            // 关主窗口＝藏到菜单栏，不退出；别的系统上没有菜单栏入口，关窗照旧退出
            #[cfg(target_os = "macos")]
            tray::intercept_close(_window, _event);
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|_app, _event| {
            // 主窗口创建时不可见（tauri.conf.json）：登录项拉起就只留菜单栏，否则这时开窗口
            // （spec 2026-10-05-keep-running R2）
            if let tauri::RunEvent::Ready = _event {
                autostart::show_main_unless_login_item(_app);
            }
            // 窗口藏起来之后点 Dock 图标：把它带回来
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                tray::show_main(_app);
            }
            // 升级重启不改回；关机、注销、Dock 退出同步改回 Codex 设置
            quit::on_run_event(_app, &_event);
        });
}
