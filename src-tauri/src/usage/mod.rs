//! 用量的桌面接线（T8，spec 第 6 节）：启动调度循环、命令、`usage-changed` 事件、菜单栏绘制。
//!
//! 调度本身在 `sophia_gateway::usage::scheduler`；这里给它一个 [`Host`]：墙上时钟、屏幕与电源状态、
//! 交出新状态（存一份快照给 `usage_view`、发事件、重画菜单栏）、存上一次的读数。
//! 只在 macOS 上跑调度与菜单栏（菜单栏入口本来就只有 macOS 有）；别的系统上命令照常可调，只是没有数。
#[cfg(target_os = "macos")]
mod menubar;
#[cfg(target_os = "macos")]
mod system;

use crate::AppState;
use notify::RecommendedWatcher;
use notify_debouncer_mini::Debouncer;
use sophia_core::store::Store;
use sophia_core::usage::connect::ConnectState;
use sophia_core::usage::{AgentId, UsageSettings, UsageState, UsageSubject, MAX_MENU_BAR_ITEMS};
use sophia_gateway::usage::connect::{ConnectStart, Connector, RealConnect};
use sophia_gateway::usage::scheduler::{Command, Handle};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

/// 给命令用的共享状态：调度循环的遥控、最近一次交出的状态、当前设置
pub struct UsageShared {
    handle: Handle,
    state: Mutex<UsageState>,
    settings: Mutex<UsageSettings>,
    /// 调度最近一次读到的电源状态：过期变淡的阈值要与调度实际的间隔一致
    power: Mutex<sophia_core::usage::PowerState>,
    /// 「登录 Claude Code」（#608）：托盘与用量页共用一份；只在 macOS 上有
    connector: Option<Arc<Connector<RealConnect>>>,
    /// 盯着登录与凭据文件的监视（#607）；丢弃即停止。只在 macOS 上有
    _watcher: Mutex<Option<Debouncer<RecommendedWatcher>>>,
}

impl UsageShared {
    fn connect_state(&self) -> ConnectState {
        self.connector
            .as_ref()
            .map(|c| c.state())
            .unwrap_or_default()
    }

    /// 点「登录 Claude Code」那一刻上次登录的账号（#687）：刚登上时比对换没换账号
    fn connect_prior(&self) -> Option<sophia_core::usage::LastAccount> {
        self.connector.as_ref().and_then(|c| c.prior())
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 启动时调用（托盘建好之后，菜单栏第一次重画才有按钮可画）
pub fn setup(app: &tauri::App) -> Result<(), String> {
    let dir = crate::runtime_store_dir()?;
    let store = Store::new(dir.clone());
    // 设置文件坏了不挡启动：用默认值（菜单栏显示关），用量页保存时会报出来
    let settings = store.load_settings().map(|s| s.usage).unwrap_or_default();
    let restored = store.load_usage_readings().unwrap_or_default();
    let memo = store.load_usage_memo().unwrap_or_default();
    let providers = store.load_usage_providers().unwrap_or_default();
    let (handle, rx) = Handle::channel();
    #[cfg(target_os = "macos")]
    let connector = Some(Arc::new(Connector::new(real_connect(
        app.handle().clone(),
        handle.clone(),
    )?)));
    #[cfg(not(target_os = "macos"))]
    let connector = None;
    #[cfg(target_os = "macos")]
    let watcher = watch_files(&usage_account()?, handle.clone());
    #[cfg(not(target_os = "macos"))]
    let watcher = None;
    app.manage(UsageShared {
        handle,
        state: Mutex::new(UsageState::default()),
        settings: Mutex::new(settings.clone()),
        power: Mutex::new(Default::default()),
        connector,
        _watcher: Mutex::new(watcher),
    });

    #[cfg(target_os = "macos")]
    {
        use sophia_gateway::usage::scheduler::{run, RealFetcher};
        use std::sync::Arc;
        let host = Arc::new(TauriHost {
            app: app.handle().clone(),
            store,
        });
        let fetcher = Arc::new(RealFetcher {
            base_dir: dir,
            account: usage_account()?,
        });
        tauri::async_runtime::spawn(run(rx, fetcher, host, settings, restored, memo, providers));
        tauri::async_runtime::spawn(redraw_every_minute(app.handle().clone()));
    }
    #[cfg(not(target_os = "macos"))]
    drop((rx, store, restored, memo, providers));
    Ok(())
}

/// 真实的「登录 Claude Code」：进程走到新的一步就发 `usage-changed`（托盘与用量页重读视图）；
/// 登上后让调度只取 Claude 一次（不等最短间隔），取完才算登录结束。上次登录的账号取调度最近交出的那份（#687）
#[cfg(target_os = "macos")]
fn real_connect(app: AppHandle, handle: Handle) -> Result<RealConnect, String> {
    let last_app = app.clone();
    Ok(RealConnect {
        account: usage_account()?,
        last_account: Box::new(move || {
            lock(&last_app.state::<UsageShared>().state)
                .agents
                .iter()
                .find(|a| a.agent == AgentId::ClaudeCode)
                .and_then(|a| a.last_account.clone())
        }),
        on_change: Box::new(move |_state| {
            use tauri::Emitter;
            let state = lock(&app.state::<UsageShared>().state).clone();
            let _ = app.emit("usage-changed", state);
        }),
        on_connected: Box::new(move || {
            let done = handle.retry(UsageSubject::Agent(AgentId::ClaudeCode));
            Box::pin(async move {
                let _ = done.await;
            })
        }),
    })
}

/// 盯住登录与凭据（#607）：去抖后哪一类变了就告诉调度一次（重新认账号、重新取数）。
/// `.claude.json` 只看 `oauthAccount`（Claude Code 平时写的统计不算）；钥匙串里的凭据盯不了，靠定时兜底
#[cfg(target_os = "macos")]
fn watch_files(
    account: &sophia_gateway::usage::Account,
    handle: Handle,
) -> Option<Debouncer<RecommendedWatcher>> {
    use sophia_gateway::usage::watched;
    use std::collections::{BTreeSet, HashMap};
    let kinds: HashMap<std::path::PathBuf, watched::Watched> =
        account.watched_files().into_iter().collect();
    let files: BTreeSet<_> = kinds.keys().cloned().collect();
    crate::watch::watch_files(files, watched::fingerprint, move |changed| {
        let mut sent = BTreeSet::new();
        for kind in changed.iter().filter_map(|path| kinds.get(path)) {
            if sent.insert(*kind) {
                log::info!("用量：盯着的 {kind:?} 文件变了");
                handle.send(Command::Changed(*kind));
            }
        }
    })
}

/// 用量看哪个账号：调试版指定了测试主目录（`SOPHIA_TEST_HOME`）时看它，否则看真实环境
#[cfg(target_os = "macos")]
fn usage_account() -> Result<sophia_gateway::usage::Account, String> {
    #[cfg(debug_assertions)]
    if std::env::var_os("SOPHIA_TEST_HOME").is_some() {
        let home = crate::runtime_env()?.home;
        return Ok(sophia_gateway::usage::Account::in_home(&home));
    }
    Ok(sophia_gateway::usage::Account::real())
}

/// 倒计时（「2:58」）与过期变淡随时间变化，读数不变也要按分钟重画
#[cfg(target_os = "macos")]
async fn redraw_every_minute(app: AppHandle) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        if lock(&app.state::<UsageShared>().settings).menu_bar_enabled {
            redraw(&app);
        }
    }
}

#[cfg(target_os = "macos")]
struct TauriHost {
    app: AppHandle,
    store: Store,
}

#[cfg(target_os = "macos")]
impl sophia_gateway::usage::scheduler::Host for TauriHost {
    fn now(&self) -> i64 {
        unix_now()
    }

    fn display_asleep(&self) -> bool {
        system::display_asleep()
    }

    fn system(&self) -> sophia_gateway::usage::scheduler::SystemState {
        let s = system::read();
        *lock(&self.app.state::<UsageShared>().power) = sophia_core::usage::PowerState {
            on_battery: s.on_battery,
            constrained: s.constrained,
        };
        s
    }

    fn publish(&self, state: &UsageState) {
        use tauri::Emitter;
        *lock(&self.app.state::<UsageShared>().state) = state.clone();
        let _ = self.app.emit("usage-changed", state);
        redraw(&self.app);
    }

    fn save_readings(&self, readings: &[sophia_core::usage::Reading]) {
        // 存不下只影响重启后的首屏（R13），不打断调度
        if let Err(e) = self.store.save_usage_readings(readings) {
            log::warn!("存用量读数失败：{e}");
        }
    }

    fn save_memo(&self, memo: &sophia_core::usage::ScheduleMemo) {
        // 存不下只是重启后少了上次尝试与限流的记忆，不打断调度
        if let Err(e) = self.store.save_usage_memo(memo) {
            log::warn!("存用量调度记录失败：{e}");
        }
    }

    fn save_providers(&self, records: &[sophia_core::usage::ProviderRecord]) {
        // 存不下只是重启后少了提供商的上次读数与记忆，不打断调度
        if let Err(e) = self.store.save_usage_providers(records) {
            log::warn!("存提供商额度记录失败：{e}");
        }
    }
}

/// 模型提供商名单变了（提供商页的加、改、删成功之后调，#325）：删掉的提供商从用量设置的 `items` / `perItem`
/// 里拿掉（在设置锁里读改写，没变不写），再让调度重读名单——新来的按「刷新」档读一次额度，删掉的连同读数、
/// 记忆一起清掉。出错只记日志：名单本身已经改好了，用量跟不上不该让那一步报错
pub(crate) fn providers_changed(app: &AppHandle) {
    let Some(shared) = app.try_state::<UsageShared>() else {
        return;
    };
    let state = app.state::<AppState>();
    let pruned = {
        let _settings_guard = state.store.lock_settings();
        match state.store.load_settings() {
            Ok(mut all) => {
                let ids: Vec<String> = all
                    .model_providers
                    .providers
                    .iter()
                    .map(|p| p.id.clone())
                    .collect();
                if all.usage.retain_providers(|id| ids.iter().any(|k| k == id)) {
                    match state.store.save_settings(&all) {
                        Ok(()) => Some(all.usage),
                        Err(e) => {
                            log::warn!("从用量设置里拿掉删掉的提供商失败：{e}");
                            None
                        }
                    }
                } else {
                    None
                }
            }
            Err(e) => {
                log::warn!("读设置失败，用量设置里的提供商没有跟上：{e}");
                None
            }
        }
    };
    // 调度只看刷新档与菜单栏开关，`items` 变了不用告诉它（发 `Settings` 会按「改了设置」把 agent 也取一遍）
    if let Some(usage) = pruned {
        *lock(&shared.settings) = usage;
    }
    shared.handle.send(Command::Providers);
    redraw(app);
}

/// 按当前状态与设置重画菜单栏（设置里关着时恢复成只有图标）。换了界面语言也调它（读数里有字）
pub(crate) fn redraw(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let shared = app.state::<UsageShared>();
        let state = lock(&shared.state).clone();
        let settings = lock(&shared.settings).clone();
        let power = *lock(&shared.power);
        let view = sophia_core::usage::format::menu_bar_view(&state, &settings, power, unix_now());
        let Some(tray) = app.tray_by_id("main") else {
            return;
        };
        if view.segments.is_empty() {
            // 关着：交回 tray-icon 自己设原图标，与改版前完全一样（AC22）
            if let Ok(icon) =
                tauri::image::Image::from_bytes(include_bytes!("../../icons/tray.png"))
            {
                let _ = tray.set_icon(Some(icon));
                let _ = tray.set_icon_as_template(true);
            }
            return;
        }
        let _ = tray.with_inner_tray_icon(move |inner| {
            let (Some(item), Some(icon)) = (inner.ns_status_item(), menubar::app_icon()) else {
                return;
            };
            menubar::apply(&item, &menubar::draw(&icon, &view.segments));
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// 托盘、用量页要画的一份视图（状态、设置、托盘各块、菜单栏预览，文字都在 core 里算好）。
/// `opened`：刚打开托盘或用量页，顺带触发补取（R6），补取的结果经 `usage-changed` 送达；
/// 收到事件或按分钟重画时传 false，只读不取。菜单栏用量只在 macOS 上有，别的系统返回 None
#[tauri::command]
pub fn usage_view(
    shared: tauri::State<'_, UsageShared>,
    opened: bool,
) -> Option<sophia_core::usage::format::UsageView> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    if opened {
        shared.handle.send(Command::Opened);
    }
    let state = lock(&shared.state).clone();
    let settings = lock(&shared.settings).clone();
    let power = *lock(&shared.power);
    Some(sophia_core::usage::format::usage_view_with(
        &state,
        &settings,
        power,
        unix_now(),
        &shared.connect_state(),
        shared.connect_prior().as_ref(),
    ))
}

#[tauri::command]
pub fn usage_settings(state: tauri::State<'_, AppState>) -> Result<UsageSettings, String> {
    Ok(state
        .store
        .load_settings()
        .map_err(|e| crate::cmd_error::data_unread(e))?
        .usage)
}

/// 存用量设置，调度与菜单栏立即生效。菜单栏开关与选中的项先按 core 的规则理顺（见 `settle_menu_bar`），
/// 界面存完重读视图拿到理顺后的值
#[tauri::command]
pub fn usage_set_settings(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    shared: tauri::State<'_, UsageShared>,
    mut settings: UsageSettings,
) -> Result<(), String> {
    if settings
        .items
        .as_ref()
        .is_some_and(|items| items.len() > MAX_MENU_BAR_ITEMS)
    {
        return Err(sophia_core::tn!(
            "usage.agents.maxShown",
            MAX_MENU_BAR_ITEMS
        ));
    }
    let _settings_guard = state.store.lock_settings();
    let mut all = state
        .store
        .load_settings()
        .map_err(|e| crate::cmd_error::data_unread(e))?;
    // 旧版的 `agents` / `perAgent` 以盘上原文为准，原样写回（换回旧版本时照旧读得懂）
    settings.keep_legacy_keys(&all.usage);
    // 一项都没选 = 关；关着时选上一项就打开；打开开关而一项都没选就选上第一项
    let usage_state = lock(&shared.state).clone();
    sophia_core::usage::format::settle_menu_bar(&usage_state, &all.usage, &mut settings);
    all.usage = settings.clone();
    state
        .store
        .save_settings(&all)
        .map_err(|e| crate::cmd_error::settings_unsaved(e))?;
    *lock(&shared.settings) = settings.clone();
    shared.handle.send(Command::Settings(settings));
    redraw(&app);
    Ok(())
}

/// 手动刷新。给了 `key`（项的键，`agent:codex`、`provider:<id>`）是原因行旁的「再试一次」（2026-10-03）：
/// 只取这一项，起进程的取法不等最短间隔、限流退避照守，这一轮跑完才返回（界面据此收回「正在读取…」，
/// 新数照常经 `usage-changed` 到）。`key` 为空刷全部，仍受各取法的最短间隔与限流约束，发出即返回（R6、R7）
#[tauri::command]
pub async fn usage_refresh(
    shared: tauri::State<'_, UsageShared>,
    key: Option<UsageSubject>,
) -> Result<(), String> {
    match key {
        // 调度循环没在跑（非 macOS）时回话端随命令丢了，立即返回
        Some(subject) => {
            let _ = shared.handle.retry(subject).await;
        }
        None => shared.handle.send(Command::Refresh(None)),
    }
    Ok(())
}

/// 点「登录 Claude Code」（#608，前身是票 #208 的「连接 Claude 用量」）：运行 `claude auth login`。
/// 已有一个登录在跑返回 `busy`；找不到 Claude Code（刚被卸掉之类）返回 `notFound`，并让调度当场再认一次
/// Claude（界面随之换成「没找到 Claude Code · 安装方法 ↗」）。过程的每一步经 `usage-changed` 送达
#[tauri::command]
pub async fn usage_connect(shared: tauri::State<'_, UsageShared>) -> Result<ConnectStart, String> {
    let Some(connector) = shared.connector.clone() else {
        // 用量只在 macOS 上有（`usage_view` 返回 None，界面不出这颗键），走不到这里
        return Err("usage is only available on macOS".into());
    };
    let start = connector.start();
    match start {
        ConnectStart::Started => log::info!("开始登录 Claude Code"),
        ConnectStart::NotFound => {
            let _ = shared
                .handle
                .retry(UsageSubject::Agent(AgentId::ClaudeCode))
                .await;
        }
        ConnectStart::Busy => {}
    }
    Ok(start)
}

/// 看过「已登录为 邮箱」了：离开用量页、托盘收起时调（#608 画板 B1），之后那一行收起
#[tauri::command]
pub fn usage_connect_seen(shared: tauri::State<'_, UsageShared>) {
    if let Some(connector) = &shared.connector {
        connector.seen();
    }
}

/// Sophia 退出（`RunEvent::Exit`）：给正在跑的登录发取消——结束登录进程整组（SIGTERM，2 秒后
/// SIGKILL）——再等它收尾，最多 [`EXIT_WAIT`]。没在登录时立刻返回
pub fn on_exit(app: &AppHandle) {
    let Some(shared) = app.try_state::<UsageShared>() else {
        return;
    };
    let Some(connector) = &shared.connector else {
        return;
    };
    if !connector.running() {
        return;
    }
    connector.shutdown();
    let deadline = std::time::Instant::now() + EXIT_WAIT;
    while connector.running() && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    if connector.running() {
        log::warn!(
            "退出时登录 Claude Code 没能在 {} 秒内收尾",
            EXIT_WAIT.as_secs()
        );
    }
}

/// 退出时等登录收尾的上限：比结束整组的 SIGTERM 宽限（2 秒）多 1 秒
const EXIT_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// 等授权时点「取消」：结束登录，回到点之前的样子
#[tauri::command]
pub fn usage_connect_cancel(shared: tauri::State<'_, UsageShared>) {
    if let Some(connector) = &shared.connector {
        connector.cancel();
    }
}

/// 「没看到授权页 · 再打开 ↗」
#[tauri::command]
pub fn usage_connect_reopen(shared: tauri::State<'_, UsageShared>) -> Result<(), String> {
    match &shared.connector {
        Some(connector) => connector.reopen().map_err(|e| {
            crate::cmd_error::failed(&e, &sophia_core::t!("usage.connect.reopenFailed"))
        }),
        None => Ok(()),
    }
}
