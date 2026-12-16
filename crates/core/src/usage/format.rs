//! 菜单栏与托盘的文字排版（R9、R10）与设置的默认值解析。由 T4 实现。
//!
//! 全部是纯函数：`now`（当前时刻，Unix 秒）永远由调用方传入，这里不读时钟。绘制层
//! （`src-tauri/src/tray.rs`）只管把这里给的字符串画出来，不重新判断任何业务规则。

use super::connect::{ConnectFailure, ConnectState, MANUAL_INSTALL_URL};
use super::model::{
    AccountKey, AgentDisplay, AgentId, AgentUsage, DisplayMode, FailReason, LastAccount,
    PowerState, ProviderUsage, Reading, Refresh, Severity, Source, StackedSize, UsageSettings,
    UsageState, UsageStatus, UsageSubject, Window,
};
use super::plan::{Balance, PlanWindow};
use super::MAX_MENU_BAR_ITEMS;
use serde::Serialize;

// ---------------- 窗口选择（R11：AgentDisplay 的语义） ----------------

/// 主 / 第二窗口怎么选。没有「自动」（spec #322 2026-10-09）：主窗口 `primary` 为 `None`（没选过），或给了窗口键
/// 但这一项当前的窗口里找不到（设置留存的旧键，窗口集合变了）时，取第一个窗口（页面上的先后）。第二窗口
/// `secondary` 为 `None` 表示「无」，不展示；给了键但找不到时，补主窗口以外的第一个，不让选好的排法凭空变成一个
pub fn resolve_display_windows<'a>(
    display: &AgentDisplay,
    windows: &'a [Window],
) -> (Option<&'a Window>, Option<&'a Window>) {
    let find = |key: &String| windows.iter().find(|w| &w.key == key);
    let primary = display.primary.as_ref().and_then(find).or(windows.first());
    let secondary = display.secondary.as_ref().map(|key| {
        find(key).or_else(|| {
            windows
                .iter()
                .find(|w| primary.is_none_or(|p| p.key != w.key))
        })
    });
    (primary, secondary.flatten())
}

// ---------------- 倒计时 / 剩余时长的共同底层（R9 AC21、R10 重置时间） ----------------

/// 倒计时按什么单位显示：不到 24 小时用时:分，否则用整天数（四舍五入到分钟 / 天）
enum CountdownUnit {
    HourMinute(i64, i64),
    Days(i64),
}

fn countdown_unit(seconds_left: i64) -> CountdownUnit {
    let seconds_left = seconds_left.max(0);
    let total_minutes = ((seconds_left as f64) / 60.0).round() as i64;
    if total_minutes < 24 * 60 {
        CountdownUnit::HourMinute(total_minutes / 60, total_minutes % 60)
    } else {
        let days = ((total_minutes as f64) / 1440.0).round() as i64;
        CountdownUnit::Days(days)
    }
}

/// 菜单栏倒计时文字（AC21）：不到 24 小时「H:MM」，否则「Nd」。
/// 边界：59 分钟 → 「0:59」，61 分钟 → 「1:01」，25 小时 → 「1d」
fn countdown_text(seconds_left: i64) -> String {
    match countdown_unit(seconds_left) {
        CountdownUnit::HourMinute(h, m) => format!("{h}:{m:02}"),
        CountdownUnit::Days(d) => format!("{d}d"),
    }
}

// ---------------- 百分比与重置状态 ----------------

fn window_has_passed_reset(window: &Window, now: i64) -> bool {
    window.resets_at.is_some_and(|r| r <= now)
}

/// 剩余 / 已用百分比文字（不含重置、倒计时那些特殊情况），四舍五入到整数
fn percent_text(used_percent: f64, mode: DisplayMode) -> String {
    let value = match mode {
        DisplayMode::Remaining => 100.0 - used_percent,
        DisplayMode::Used => used_percent,
    };
    format!("{}%", value.clamp(0.0, 100.0).round() as i64)
}

/// 单个窗口在菜单栏上的取值（R9、AC21、R7）：
/// - 重置时刻已经过了、还没取到新数：按「已重置」处理，菜单栏当 0% 已用显示；
/// - 已用 ≥ 100 且重置时刻还没到：换成倒计时（「2:58」「3d」）；
/// - 其余：正常的百分比（剩余或已用，按 `mode`）。
pub fn window_menu_bar_value(window: &Window, mode: DisplayMode, now: i64) -> String {
    if window_has_passed_reset(window, now) {
        return percent_text(0.0, mode);
    }
    if window.used_percent >= 100.0 {
        if let Some(resets_at) = window.resets_at {
            if resets_at > now {
                return countdown_text(resets_at - now);
            }
        }
    }
    percent_text(window.used_percent, mode)
}

// ---------------- 菜单栏一个 agent 的文字（R9） ----------------

/// 窗口简称：两个窗口并排时写在数前面。
/// 5 小时 `5h`、本周 `7d`、模型窗口写模型名（`Fable`）；别的时长按整天 `1d`、整小时 `12h`，否则分钟 `90m`
pub fn window_short_label(window: &Window) -> String {
    match window.key.as_str() {
        "session" => "5h".to_string(),
        "weekly" => "7d".to_string(),
        key => {
            if let Some(model) = key.strip_prefix("model:") {
                // `model:Spark` → Spark；`model:Spark:300` → Spark 5h
                return match model.rsplit_once(':') {
                    Some((name, m)) => match m.parse::<u32>() {
                        Ok(m) => format!("{name} {}", duration_short(m)),
                        Err(_) => model.to_string(),
                    },
                    None => model.to_string(),
                };
            }
            match key
                .strip_prefix("minutes:")
                .and_then(|m| m.parse::<u32>().ok())
            {
                Some(m) => duration_short(m),
                None => window.label(),
            }
        }
    }
}

fn duration_short(m: u32) -> String {
    if m.is_multiple_of(1440) {
        format!("{}d", m / 1440)
    } else if m.is_multiple_of(60) {
        format!("{}h", m / 60)
    } else {
        format!("{m}m")
    }
}

/// 一项在菜单栏上此刻生效的排法（spec #322 2026-10-09）：用 `AgentDisplay` 的 `secondary` + `stacked` 表达，
/// 界面「显示」滑槽的选中值按它，不自己推算
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MenuBarLayout {
    /// 没选第二窗口
    One,
    /// 选了第二窗口、一行并排
    SideBySide,
    /// 选了第二窗口、上下两行
    Stacked,
}

/// 菜单栏上不到两项才放得下并排；两项时「两个并排」不出现
fn side_by_side_allowed(items_on_menu_bar: usize) -> bool {
    items_on_menu_bar < MAX_MENU_BAR_ITEMS
}

/// 此刻生效的排法：菜单栏上有两项时，并排的那一项按叠放画；存的 `stacked` 不改，减回一项时恢复并排。
/// 只看设置与项数、不看此刻拿到几个窗口：读数还没到、暂时读不到时界面上选好的排法不跟着跳
/// （只有一个窗口的项界面不出「显示」，见 spec #322「界面」）
pub fn menu_bar_layout(display: &AgentDisplay, items_on_menu_bar: usize) -> MenuBarLayout {
    match (&display.secondary, display.stacked) {
        (None, _) => MenuBarLayout::One,
        (Some(_), true) => MenuBarLayout::Stacked,
        (Some(_), false) if side_by_side_allowed(items_on_menu_bar) => MenuBarLayout::SideBySide,
        (Some(_), false) => MenuBarLayout::Stacked,
    }
}

/// 一个 agent 在菜单栏上的文字（2026-09-26）：
/// - 没有读数（`reading` 是 `None`，或者一个窗口都没有）：单行「—」；
/// - 只有主窗口（第二窗口「无」，或选的就是主窗口那一个）：一个数，不带简称；
/// - 选了第二窗口：两个都显示、数前带简称——叠放关着是一行「5h 87% | 7d 13%」，开着拆成上下两行
pub fn menu_bar_agent_lines(
    reading: Option<&Reading>,
    display: &AgentDisplay,
    mode: DisplayMode,
    now: i64,
) -> Vec<String> {
    menu_bar_lines(
        reading.map(|r| r.windows.as_slice()),
        display,
        display.stacked,
        mode,
        now,
    )
}

/// 同 [`menu_bar_agent_lines`]，直接给窗口（提供商的读数是套餐窗口，取出其中的 [`Window`]）；
/// 叠不叠放由调用方按此刻生效的排法（[`menu_bar_layout`]）给
fn menu_bar_lines(
    windows: Option<&[Window]>,
    display: &AgentDisplay,
    stacked: bool,
    mode: DisplayMode,
    now: i64,
) -> Vec<String> {
    let Some(windows) = windows else {
        return vec!["—".to_string()];
    };
    let (primary, secondary) = resolve_display_windows(display, windows);
    let Some(primary) = primary else {
        return vec!["—".to_string()];
    };
    let primary_value = window_menu_bar_value(primary, mode, now);
    match secondary.filter(|s| s.key != primary.key) {
        Some(secondary) => {
            let first = format!("{} {primary_value}", window_short_label(primary));
            let second = format!(
                "{} {}",
                window_short_label(secondary),
                window_menu_bar_value(secondary, mode, now)
            );
            if stacked {
                vec![first, second]
            } else {
                vec![format!("{first} | {second}")]
            }
        }
        None => vec![primary_value],
    }
}

// ---------------- 过期文字与过期标记（R7、R9、R10） ----------------

/// 过了多久：不到 1 分钟也算 1 分钟（spec 没有「刚刚」这种特例，就近取整数分钟）；
/// 60 分钟及以上换算成小时（四舍五入）
enum Ago {
    Minutes(i64),
    Hours(i64),
}

fn ago(observed_at: i64, now: i64) -> Ago {
    let elapsed_secs = (now - observed_at).max(0);
    let minutes = (((elapsed_secs as f64) / 60.0).round() as i64).max(1);
    if minutes < 60 {
        Ago::Minutes(minutes)
    } else {
        Ago::Hours((((minutes as f64) / 60.0).round() as i64).max(1))
    }
}

/// 「N 分钟前更新」/「N 小时前更新」
fn elapsed_text(observed_at: i64, now: i64) -> String {
    match ago(observed_at, now) {
        Ago::Minutes(m) => crate::tn!("usage.tray.updatedMinutesAgo", m),
        Ago::Hours(h) => crate::tn!("usage.tray.updatedHoursAgo", h),
    }
}

/// 名字下一行的账号行（#606 画板 2A、3A、7）：「邮箱 · 来自 Claude Code」。
/// 来源按这一块画的读数算，还没有读数按认出账号的地方算。没认出账号（没登录、没装、走 API Key）是 None
fn account_text(usage: &AgentUsage, reading: Option<&Reading>) -> Option<String> {
    let account = usage.account.as_ref()?;
    let source = match reading.map_or(account.origin, |r| r.source) {
        Source::GetUsage => crate::t!("usage.account.fromClaudeCode"),
        Source::Rollout | Source::AppServer => crate::t!("usage.account.fromCodex"),
        // 提供商的读数，不会画在 agent 那一块上
        Source::PlanQuota => return None,
    };
    Some(match &account.email {
        Some(email) => crate::t!(
            "usage.account.withEmail",
            email = email.as_str(),
            source = source
        ),
        None => source,
    })
}

/// 一块的 id：同一个 agent 登着几个账号就有几块，`key` 相同，界面按它分（组织与账号的指纹，不含原文）
fn item_id(subject: &UsageSubject, account: Option<&AccountKey>) -> String {
    match account {
        None => subject.key(),
        Some(a) => format!(
            "{}@{}.{}",
            subject.key(),
            a.org,
            a.user.as_deref().unwrap_or("")
        ),
    }
}

/// 菜单栏「读数过期」标记（R9）：观测时刻比当前刷新间隔的 2 倍还旧就算过期，绘制层据此把
/// 这个 agent 的数字整体调淡
pub fn is_stale(observed_at: i64, now: i64, refresh_interval_secs: i64) -> bool {
    now - observed_at > 2 * refresh_interval_secs
}

/// 判断过期用的「当前刷新间隔」（R9）：固定档按它的分钟数（调度也严格按它，R6）；「自动」会在
/// 2–30 分钟之间变，「关」只在打开时取，两者都按最长的 30 分钟算，免得数字随档位忽明忽暗
pub fn stale_interval_secs(refresh: Refresh, power: PowerState) -> i64 {
    // 与调度实际的间隔一致：低电量 / 发热不短于 30 分钟，固定档用电池翻倍（「自动」「关」本来就按 30 分钟）
    let minutes = match refresh {
        Refresh::Every5 => 5,
        Refresh::Every10 => 10,
        Refresh::Every15 => 15,
        Refresh::Auto | Refresh::Off => 30,
    };
    let minutes = if power.on_battery && !matches!(refresh, Refresh::Auto | Refresh::Off) {
        minutes * 2
    } else {
        minutes
    };
    let minutes = if power.constrained {
        minutes.max(30)
    } else {
        minutes
    };
    minutes * 60
}

/// 托盘块头名字后的「N 分钟前更新」（R10：总写，不只在过期时，产品负责人 2026-09-29）
pub fn updated_text(observed_at: i64, now: i64) -> String {
    elapsed_text(observed_at, now)
}

// ---------------- 托盘（R10） ----------------

/// 重置时间的文字：给的窗口里「还没到」的最近一个重置时刻，写全单位、后面加「后重置」——
/// 「2 小时 58 分后重置」「3 小时后重置」「45 分钟后重置」「3 天后重置」，都是经过多少时间（2026-09-30 真机：
/// 「3:45」读成了钟点；菜单栏仍用紧凑的「H:MM」，见 `countdown_text`）。托盘每个窗口各写各的（传一个窗口，见 [`tray_window_row`]）。
/// 一个「还没到」的重置时刻都没有（数据没给，或已经过了却还没取到新数）时返回 `None`，不显示这一段。
pub fn nearest_reset_text(windows: &[Window], now: i64) -> Option<String> {
    let nearest = windows
        .iter()
        .filter_map(|w| w.resets_at)
        .filter(|&r| r > now)
        .min()?;
    Some(match countdown_unit(nearest - now) {
        CountdownUnit::HourMinute(0, m) => crate::tn!("usage.tray.resetInMinutes", m),
        CountdownUnit::HourMinute(h, 0) => crate::tn!("usage.tray.resetInHours", h),
        CountdownUnit::HourMinute(h, m) => crate::tn!("usage.tray.resetInHoursMinutes", h, m = m),
        CountdownUnit::Days(d) => crate::tn!("usage.tray.resetInDays", d),
    })
}

// ---------------- 额度四档（2026-10-09 状态小脸，取代 spec #322 的三档） ----------------

/// 已用到这个百分比起算「够用」（含）
pub const FINE_FROM_PERCENT: f64 = 50.0;
/// 已用到这个百分比起算「紧张」（含）
pub const TIGHT_FROM_PERCENT: f64 = 70.0;
/// 已用到这个百分比算「用尽」（含）
pub const OUT_AT_PERCENT: f64 = 100.0;

/// 一个窗口的额度档位：用量页、托盘、菜单栏共用这一处阈值，界面按它画状态小脸（前端不另算）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum QuotaLevel {
    /// 额度充裕：已用 < 50%
    Great,
    /// 够用：已用 50% 到不满 70%
    Fine,
    /// 快用完了：已用 70% 到不满 100%；服务端判为 critical 时至少是它
    Tight,
    /// 已用尽：已用 ≥ 100%
    Out,
}

/// 按已用百分比分档；重置时刻已过、还没取到新数时按 0% 算（也不看旧的服务端等级）
pub fn quota_level(window: &Window, now: i64) -> QuotaLevel {
    if window_has_passed_reset(window, now) {
        return QuotaLevel::Great;
    }
    let by_percent = if window.used_percent >= OUT_AT_PERCENT {
        QuotaLevel::Out
    } else if window.used_percent >= TIGHT_FROM_PERCENT {
        QuotaLevel::Tight
    } else if window.used_percent >= FINE_FROM_PERCENT {
        QuotaLevel::Fine
    } else {
        QuotaLevel::Great
    };
    match (by_percent, window.severity) {
        (QuotaLevel::Great | QuotaLevel::Fine, Severity::Critical) => QuotaLevel::Tight,
        (level, _) => level,
    }
}

// ---------------- 状态小脸六档（#628，在四档里再切） ----------------

/// 已用到这个百分比起，小脸从 `Full` 换成 `Plenty`（含）
pub const FACE_PLENTY_FROM_PERCENT: f64 = 20.0;
/// 已用到这个百分比起，小脸从 `Low` 换成 `Last`（含）
pub const FACE_LAST_FROM_PERCENT: f64 = 90.0;

/// 状态小脸画哪一档（DESIGN-components「状态小脸」，#628）：底色、眼睛、嘴一起按它换，前端不另算。
/// 边界都落在 [`QuotaLevel`] 的边界里，一档小脸不会跟读屏词、加粗说两样
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum QuotaFace {
    /// 已用 < 20%（剩 > 80%）：墨镜
    Full,
    /// 已用 20% 到不满 50%：笑眯眼
    Plenty,
    /// 已用 50% 到不满 70%：圆点眼
    Half,
    /// 已用 70% 到不满 90%：竖眼；服务端判为 critical 时至少是它
    Low,
    /// 已用 90% 到不满 100%：竖眼 + 汗
    Last,
    /// 已用尽：叉叉眼
    Out,
}

/// 按已用百分比分六档；重置时刻已过、还没取到新数时按 0% 算，critical 至少 `Low`（同 [`quota_level`]）
pub fn quota_face(window: &Window, now: i64) -> QuotaFace {
    if window_has_passed_reset(window, now) {
        return QuotaFace::Full;
    }
    let used = window.used_percent;
    let by_percent = if used >= OUT_AT_PERCENT {
        QuotaFace::Out
    } else if used >= FACE_LAST_FROM_PERCENT {
        QuotaFace::Last
    } else if used >= TIGHT_FROM_PERCENT {
        QuotaFace::Low
    } else if used >= FINE_FROM_PERCENT {
        QuotaFace::Half
    } else if used >= FACE_PLENTY_FROM_PERCENT {
        QuotaFace::Plenty
    } else {
        QuotaFace::Full
    };
    match (by_percent, window.severity) {
        (QuotaFace::Full | QuotaFace::Plenty | QuotaFace::Half, Severity::Critical) => {
            QuotaFace::Low
        }
        (face, _) => face,
    }
}

/// 托盘一个窗口行的数据（R10：名字、进度条、百分比；进度条和文字用同一种刻度）
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayWindowRow {
    /// 窗口的键（`session`、`weekly`、`model:<名>`、`minutes:<N>`），同设置里记的主 / 第二窗口；推入页按它列选项（#353）
    pub key: String,
    pub label: String,
    /// 百分比文字（按 `DisplayMode`，带「剩 / 用」：「剩 93%」），重置时刻已过、还没取到新数时是「已重置」，
    /// 用尽时两种模式都是「已用尽」
    pub percent_text: String,
    /// 进度条刻度 0–100：剩余模式下也换算成「剩余」的刻度，和 `percent_text` 保持一致
    pub gauge_percent: f64,
    /// 额度档位（见 [`quota_level`]）
    pub level: QuotaLevel,
    /// 状态小脸画哪一档（见 [`quota_face`]）；读屏词仍按 `level`
    pub face: QuotaFace,
    /// `level` 是紧张或用尽时为真：窗口名与百分比加粗（R10：不用红色/橙色）
    pub emphasize: bool,
    /// 这个窗口多久后重置：「4 小时 19 分后重置」「6 天后重置」；已经过了或没给是 None
    pub reset_text: Option<String>,
    /// 具体数目的小字（提供商给了已用与上限时「1,200 / 5,000」，见 [`plan_window_row`]）；agent 没有
    pub amount_text: Option<String>,
}

/// 见 [`TrayWindowRow`]
pub fn tray_window_row(window: &Window, mode: DisplayMode, now: i64) -> TrayWindowRow {
    let reset_passed = window_has_passed_reset(window, now);
    let level = quota_level(window, now);
    let used_percent = if reset_passed {
        0.0
    } else {
        window.used_percent
    };
    // 托盘里写明是剩还是用：只写「93%」分不出是哪种；用尽两种模式都写「已用尽」（2026-10-09）
    let percent_text = if reset_passed {
        crate::t!("usage.tray.resetDone")
    } else if level == QuotaLevel::Out {
        crate::t!("usage.tray.usedUp")
    } else {
        let percent = percent_text(used_percent, mode);
        match mode {
            DisplayMode::Remaining => crate::t!("usage.tray.remaining", percent = percent),
            DisplayMode::Used => crate::t!("usage.tray.used", percent = percent),
        }
    };
    let gauge_percent = match mode {
        DisplayMode::Remaining => 100.0 - used_percent,
        DisplayMode::Used => used_percent,
    };
    TrayWindowRow {
        key: window.key.clone(),
        label: window.label(),
        percent_text,
        gauge_percent: gauge_percent.clamp(0.0, 100.0),
        level,
        face: quota_face(window, now),
        // 已经重置过的窗口按 0% 算，不按旧的紧张程度加粗（见 quota_level）
        emphasize: matches!(level, QuotaLevel::Tight | QuotaLevel::Out),
        reset_text: nearest_reset_text(std::slice::from_ref(window), now),
        amount_text: None,
    }
}

/// 提供商的一个窗口行：同 [`tray_window_row`]，厂商给了已用与上限时带上具体数目的小字
pub fn plan_window_row(window: &PlanWindow, mode: DisplayMode, now: i64) -> TrayWindowRow {
    TrayWindowRow {
        amount_text: amount_text(window),
        ..tray_window_row(&window.window, mode, now)
    }
}

/// 「1,200 / 5,000」：已用 / 上限，都有才写
fn amount_text(window: &PlanWindow) -> Option<String> {
    let (used, limit) = (window.used?, window.limit?);
    Some(crate::t!(
        "usage.tray.amount",
        used = amount_number(used),
        limit = amount_number(limit)
    ))
}

/// 数目按千分位写；有小数时留一位（「1,234.5」）
fn amount_number(n: f64) -> String {
    let tenths = (n.abs() * 10.0).round() as u64;
    let (whole, fraction) = (tenths / 10, tenths % 10);
    let digits = whole.to_string();
    let mut grouped = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(c);
    }
    let sign = if n < 0.0 && tenths > 0 { "-" } else { "" };
    if fraction == 0 {
        format!("{sign}{grouped}")
    } else {
        format!("{sign}{grouped}.{fraction}")
    }
}

// ---------------- 页面顺序与菜单栏的项（R12、spec #322） ----------------

/// 页面上出现的提供商：认得出编程套餐的都出现，按提供商列表的顺序；只有读到过「没有套餐额度」的不出现。
/// 还没读到、第一次就读失败的也出现（写「还没有读数」或原因），不让用户以为没认出来（2026-10-09 产品负责人）
fn shown_providers(state: &UsageState) -> impl Iterator<Item = &ProviderUsage> {
    state.providers.iter().filter(|p| !p.no_plan_quota)
}

/// 页面上的先后：先 agent（按 `AgentId::ALL`），再模型提供商（页面上出现的，按提供商列表）。
/// 菜单栏各段、用量视图的 `items` 都按它排，设置里不存顺序
pub fn page_order(state: &UsageState) -> Vec<UsageSubject> {
    AgentId::ALL
        .into_iter()
        .map(UsageSubject::Agent)
        .chain(shown_providers(state).map(|p| UsageSubject::Provider(p.id.clone())))
        .collect()
}

/// 菜单栏显示哪些项，按页面顺序，最多 [`MAX_MENU_BAR_ITEMS`] 项：设置里选过（`items` 是 `Some`）就用选的
/// （已删掉的、还没读到过额度的提供商不画）；没选过（`None`，包括全新安装）取 `listed`
/// （有用量来源的）。`listed` 由 [`listed_subjects`] 算出，读到过额度的提供商都在里面，页面顺序按它与 agent 表排
pub fn effective_items(settings: &UsageSettings, listed: &[UsageSubject]) -> Vec<UsageSubject> {
    let chosen = settings.items.as_deref().unwrap_or(listed);
    AgentId::ALL
        .into_iter()
        .map(UsageSubject::Agent)
        .chain(
            listed
                .iter()
                .filter(|s| matches!(s, UsageSubject::Provider(_)))
                .cloned(),
        )
        .filter(|s| chosen.contains(s))
        .take(MAX_MENU_BAR_ITEMS)
        .collect()
}

/// 这一项手上的窗口与观测时刻：agent 是读数，提供商是套餐窗口
fn drawable_windows(state: &UsageState, subject: &UsageSubject) -> Option<(Vec<Window>, i64)> {
    match subject {
        UsageSubject::Agent(agent) => state
            .agents
            .iter()
            .find(|a| a.agent == *agent)
            .and_then(|a| a.reading.as_ref())
            .map(|r| (r.windows.clone(), r.observed_at)),
        UsageSubject::Provider(id) => state
            .providers
            .iter()
            .find(|p| &p.id == id)
            .and_then(|p| p.reading.as_ref())
            .map(|r| {
                (
                    r.windows.iter().map(|w| w.window.clone()).collect(),
                    r.observed_at,
                )
            }),
    }
}

/// 提供商这一项读到的余额（#351）；套餐与 agent 是 None
fn subject_balance<'a>(state: &'a UsageState, subject: &UsageSubject) -> Option<&'a Balance> {
    match subject {
        UsageSubject::Agent(_) => None,
        UsageSubject::Provider(id) => state
            .providers
            .iter()
            .find(|p| &p.id == id)
            .and_then(|p| p.reading.as_ref())
            .and_then(|r| r.balance.as_ref()),
    }
}

/// 有用量来源的项（见 [`listed`]；提供商是读到过额度的），按页面顺序：菜单栏的默认名单按它
fn listed_subjects(state: &UsageState) -> Vec<UsageSubject> {
    page_order(state)
        .into_iter()
        .filter(|s| match s {
            UsageSubject::Agent(agent) => {
                state.agents.iter().any(|a| a.agent == *agent && listed(a))
            }
            // 默认名单只收读到过额度的：还没读到的进了菜单栏也只是空段
            UsageSubject::Provider(id) => state
                .providers
                .iter()
                .any(|p| p.id == *id && p.reading.is_some()),
        })
        .collect()
}

/// 存用量设置前按「一项都没选 = 关」理顺菜单栏开关与选中的项（spec #322 2026-10-09）。`previous` 是盘上那份，
/// `next` 是要存的；选了哪些按 `items`，没配过（None）按默认名单（有用量来源的）算。规则只在这一处，命令层只调用：
/// - 关着时打开开关、而一项都没选：选上第一项（页面顺序）；没有可选的就仍关着；
/// - 一项都没选（`items` 是空集合）：关上；
/// - 关着时从一项都没选变成选了项：打开
pub fn settle_menu_bar(state: &UsageState, previous: &UsageSettings, next: &mut UsageSettings) {
    let listed = listed_subjects(state);
    let nothing_chosen = |s: &UsageSettings| s.items.as_deref().unwrap_or(&listed).is_empty();
    if next.menu_bar_enabled && !previous.menu_bar_enabled && nothing_chosen(next) {
        match listed.first() {
            Some(first) => next.items = Some(vec![first.clone()]),
            None => next.menu_bar_enabled = false,
        }
    } else if next.items.as_ref().is_some_and(Vec::is_empty) {
        next.menu_bar_enabled = false;
    } else if !previous.menu_bar_enabled && nothing_chosen(previous) && !nothing_chosen(next) {
        next.menu_bar_enabled = true;
    }
}

// ---------------- 菜单栏整段（R9） ----------------

/// 菜单栏上一项的一段
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuBarSegment {
    /// 这一项的键（`agent:codex`、`provider:<id>`）
    pub key: UsageSubject,
    /// 取标志用的 id：agent 是 agent id，提供商是预设 id（没有预设为空串）
    pub brand: String,
    /// 这一项的名字（同用量页的卡头）：取不到标志时画它的首字母
    pub name: String,
    /// 一行或两行（见 [`menu_bar_agent_lines`]）
    pub lines: Vec<String>,
    /// 读数过期：整段变淡
    pub stale: bool,
    pub stacked_size: StackedSize,
}

/// 菜单栏要画的全部：Sophia 图标后面的各段。没有悬停提示（产品负责人 2026-09-29：点一下就出面板，
/// 悬停再说一遍是重复），菜单栏按钮的提示仍是建托盘时的「Sophia」
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuBarView {
    /// 空：只有 Sophia 图标（菜单栏显示关着）
    pub segments: Vec<MenuBarSegment>,
}

/// 读数过期（整段 / 整项变淡）：观测时刻（`observed_at`，没有读数为 None）比 [`stale_interval_secs`] 的
/// 2 倍还旧（[`is_stale`]）
fn reading_stale(
    observed_at: Option<i64>,
    settings: &UsageSettings,
    power: PowerState,
    now: i64,
) -> bool {
    observed_at.is_some_and(|at| is_stale(at, now, stale_interval_secs(settings.refresh, power)))
}

/// 取标志用的 id：agent 是 agent id，提供商是它的预设 id（没有预设为空串）
fn subject_brand(state: &UsageState, subject: &UsageSubject) -> String {
    match subject {
        UsageSubject::Agent(_) => subject.brand(),
        UsageSubject::Provider(id) => state
            .providers
            .iter()
            .find(|p| &p.id == id)
            .map(|p| p.brand.clone())
            .unwrap_or_default(),
    }
}

/// 这一项的名字：agent 是 `Claude` / `Codex`，提供商是提供商列表里的名称（不在名单上为空串）
fn subject_name(state: &UsageState, subject: &UsageSubject) -> String {
    match subject {
        UsageSubject::Agent(agent) => agent.display_name().to_string(),
        UsageSubject::Provider(id) => state
            .providers
            .iter()
            .find(|p| &p.id == id)
            .map(|p| p.name.clone())
            .unwrap_or_default(),
    }
}

/// 由状态与设置算出菜单栏（R9）。显示哪些项、先后按 [`effective_items`]，默认名单取「有用量来源」的
/// （见 [`listed`]）；一段一行还是两行按此刻生效的排法（[`menu_bar_layout`]）；每段的过期按 [`stale_interval_secs`] 的 2 倍（[`is_stale`]）。
/// 来自桌面应用、超过 24 小时的读数按没有读数写「—」，不算过期
pub fn menu_bar_view(
    state: &UsageState,
    settings: &UsageSettings,
    power: PowerState,
    now: i64,
) -> MenuBarView {
    if !settings.menu_bar_enabled {
        return MenuBarView {
            segments: Vec::new(),
        };
    }
    let mut segments = Vec::new();
    let items = effective_items(settings, &listed_subjects(state));
    let count = items.len();
    for subject in items {
        let display = settings.per_item.get(&subject).cloned().unwrap_or_default();
        let drawn = drawable_windows(state, &subject);
        // 余额（#351）写金额，不按窗口与排法
        let lines = match subject_balance(state, &subject) {
            Some(balance) => vec![balance_view(balance).amount_text],
            None => menu_bar_lines(
                drawn.as_ref().map(|(w, _)| w.as_slice()),
                &display,
                menu_bar_layout(&display, count) == MenuBarLayout::Stacked,
                settings.display_mode,
                now,
            ),
        };
        segments.push(MenuBarSegment {
            brand: subject_brand(state, &subject),
            name: subject_name(state, &subject),
            lines,
            stale: reading_stale(drawn.map(|(_, at)| at), settings, power, now),
            stacked_size: display.stacked_size,
            key: subject,
        });
    }
    MenuBarView { segments }
}

// ---------------- 用量视图（托盘与用量页共用，R7 R10 R11） ----------------

/// 用量的一项是 agent 还是模型提供商
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UsageItemKind {
    Agent,
    Provider,
}

pub use super::model::{UsageProblem, UsageProblemKind};

/// 用量的一项（托盘一块、用量页一栏）：块头名字后的「N 分钟前更新」、各窗口（一窗口一行，各带重置时间）、一句状态。
/// 视图里的 `items` 已按页面顺序（[`page_order`]）排好
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageItemView {
    /// 这一项的键（`agent:codex`、`provider:<id>`）：设置、刷新命令都按它
    pub key: UsageSubject,
    /// 这一块的 id（#606）：同一个 agent 登着几个账号就有几块、`key` 相同，界面按它分（React key）
    pub id: String,
    /// 名字下一行的账号与来源「zheng@example.com · 来自 Claude Code」（#606）；提供商、没认出账号的是 None
    pub account_text: Option<String>,
    pub kind: UsageItemKind,
    /// 页面上归在哪一组（分组标题用的固定值，与 `kind` 一致）：界面按它分「Agent ｜ 模型提供商」两组
    pub group: UsageItemKind,
    /// 这一项的名字：agent 是 `Claude` / `Codex`；提供商是提供商列表里的名称
    pub name: String,
    /// 取标志用的 id：agent 是 agent id，提供商是预设 id（没有预设为空串）
    pub brand: String,
    /// 选进了菜单栏（见 [`effective_items`]；与菜单栏开没开无关）
    pub in_menu_bar: bool,
    /// 这一项在菜单栏上此刻生效的排法（[`menu_bar_layout`]，按存的显示方式与菜单栏上的项数算）
    pub layout: MenuBarLayout,
    /// 块头右端的「3 分钟前更新」：有读数就写（R10）；还没有读数是 None
    pub updated_text: Option<String>,
    pub windows: Vec<TrayWindowRow>,
    /// 取不到新数的原因、被限流还要等多久、没有订阅额度、还没有读数、刚登上时「已登录为 邮箱」；正常时 None
    pub note: Option<String>,
    /// 原因行下一行的说明（#608 画板 A1）：「登录 Claude Code」在时说点了会用哪个账号登录哪里，给键时知道上次登录的账号
    /// 就接一句「上次登录的是 邮箱」（#687）；其余 None
    pub hint: Option<String>,
    /// 托盘里换掉 `hint` 的短说明（#618、#687）：同 `hint` 何时有，只是短的那一句
    pub brief_hint: Option<String>,
    /// 托盘里换掉 `note` 的短句（#618）：给登录键、取首轮用量时，没登录写「Claude Code 没有登录」——用量页那一长句
    /// 后半「登录后可以看到…」在托盘里由句子右端的键说；走 API Key 照用 `note`（「订阅额度」这层不丢）。其余 None
    pub brief: Option<String>,
    /// 原因行右端给不给「再试一次」：只在再试可能有用的原因后面给（见 [`can_retry`]）；有 `connect` 时不给
    pub retry: bool,
    /// 原因句后「安装方法 ↗」打开的官方安装页：只 Claude 没找到 Claude Code 时有（#608：Sophia 不替用户装）
    pub install_url: Option<String>,
    /// 「登录 Claude Code」这一处（只 Claude 有）：没登录、走 API Key 时原因行右端的键，或登录进行到哪、失败的出口；
    /// 其余 None
    pub connect: Option<ConnectAction>,
    /// 读不到额度的类别与原文（提供商用）；agent 是 None
    pub problem: Option<UsageProblem>,
    /// 读数过期（同菜单栏那段变淡的规则）
    pub stale: bool,
    /// 读数、条与小脸调淡（DESIGN「用量 › 窗口与文字」取不到新数）：过期，或原因行说的是画着的这份读数取不到新的。
    /// Claude 待登录不调淡
    pub dim: bool,
    /// 按量付费提供商的余额（#351）：有它时 `windows` 为空；套餐与 agent 是 None
    pub balance: Option<BalanceView>,
    /// 刚在 Sophia 里登上、和上次登录的不是同一个账号（#687）：`note` 是「这次登录的是…，和上次的…不同」，界面加重
    pub switched: bool,
}

/// 余额一行（#351）：「余额 …… ¥23.50」，有明细时下面一行「赠送 ¥10.00 · 充值 ¥13.50」。
/// 不受「剩余 ｜ 已用」影响；用尽时用量页与托盘写「已用尽」，菜单栏照旧写金额（DESIGN「余额」）
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BalanceView {
    /// 「余额」（当前语言）
    pub label: String,
    /// 「¥23.50」：菜单栏那一段写它（用尽也写金额）
    pub amount_text: String,
    /// 用量页与托盘右端的读数：「¥23.50」，用尽时「已用尽」
    pub reading_text: String,
    /// 「赠送 ¥10.00 · 充值 ¥13.50」：来源给了明细才有
    pub detail_text: Option<String>,
    /// 服务端说不可用、或余额不到 0.01 是用尽，其余算充裕（不设紧张线）
    pub level: QuotaLevel,
}

/// 见 [`BalanceView`]
pub fn balance_view(balance: &Balance) -> BalanceView {
    let money = |amount| money_text(&balance.currency, amount);
    let detail: Vec<String> = [
        balance
            .granted
            .map(|v| crate::t!("usage.balance.granted", amount = money(v))),
        balance
            .topped_up
            .map(|v| crate::t!("usage.balance.toppedUp", amount = money(v))),
    ]
    .into_iter()
    .flatten()
    .collect();
    let out = !balance.available || (balance.total * 100.0).round() <= 0.0;
    BalanceView {
        label: crate::t!("usage.balance.label"),
        amount_text: money(balance.total),
        reading_text: if out {
            crate::t!("usage.tray.usedUp")
        } else {
            money(balance.total)
        },
        detail_text: (!detail.is_empty()).then(|| detail.join(" · ")),
        level: if out {
            QuotaLevel::Out
        } else {
            QuotaLevel::Great
        },
    }
}

/// 金额：币种符号 + 千分位 + 两位小数（「¥1,234.50」「$2.00」）；人民币、美元以外的币种写代码（「EUR 2.00」）。
/// 不随界面语言变
fn money_text(currency: &str, amount: f64) -> String {
    let cents = (amount.abs() * 100.0).round() as u64;
    let digits = (cents / 100).to_string();
    let mut grouped = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(c);
    }
    let sign = if amount < 0.0 && cents > 0 { "-" } else { "" };
    let symbol = match currency {
        "CNY" | "RMB" => "¥".to_string(),
        "USD" => "$".to_string(),
        "" => String::new(),
        other => format!("{other} "),
    };
    format!("{sign}{symbol}{grouped}.{:02}", cents % 100)
}

/// 原因行右端「登录 Claude Code」那一处（画板 #206 第 2 版 3–12，#608 改）。句子在 [`UsageItemView::note`]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ConnectAction {
    /// 默认键「登录 Claude Code」
    Offer,
    /// 句子是「在浏览器里登录并点授权」（句首刻度），右端「取消」；`reopen` 时下面一句「没看到授权页 · 再打开 ↗」
    Waiting { reopen: bool },
    /// 登录成功、在取首轮用量（有上限）：句子留着说明，键原位忙碌「正在读取」，不可取消
    Finishing,
    /// 失败：句子是原因，右端总有「再试一次」（从头再走）；`detail` 挂在句首的「!」上（无法访问 Claude 的服务器时
    /// 系统原文后补一句 PAC 的说明），`manual_install` 是句后「安装方法 ↗」打开的地址（版本太旧时给，官方页也讲更新）
    #[serde(rename_all = "camelCase")]
    Failed {
        detail: Option<String>,
        manual_install: Option<String>,
    },
}

/// 给前端的窗口：同 [`Window`]，但名字是按当前语言算好的一句（内存与落盘里只存种类）
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowView {
    pub key: String,
    pub label: String,
    pub used_percent: f64,
    pub resets_at: Option<i64>,
    pub window_minutes: Option<u32>,
    pub severity: Severity,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingView {
    pub agent: AgentId,
    pub source: Source,
    pub observed_at: i64,
    pub windows: Vec<WindowView>,
    pub plan: Option<String>,
}

/// 给前端的状态：形状同 [`UsageStatus`]，失败原因是按当前语言算好的一句
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum UsageStatusView {
    Ok,
    NotInstalled,
    NotSignedIn,
    NoPlanLimits,
    RateLimited { until: i64 },
    Failing { reason: String },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsageView {
    pub agent: AgentId,
    pub status: UsageStatusView,
    pub reading: Option<ReadingView>,
    pub attempted_at: Option<i64>,
}

/// 给前端的 [`UsageState`]：JSON 形状不变，文字按当前语言现算
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStateView {
    pub agents: Vec<AgentUsageView>,
}

impl UsageStateView {
    pub fn from_state(state: &UsageState) -> Self {
        UsageStateView {
            agents: state
                .agents
                .iter()
                .map(|a| AgentUsageView {
                    agent: a.agent,
                    status: match &a.status {
                        UsageStatus::Ok => UsageStatusView::Ok,
                        UsageStatus::NotInstalled { .. } => UsageStatusView::NotInstalled,
                        UsageStatus::NotSignedIn => UsageStatusView::NotSignedIn,
                        UsageStatus::NoPlanLimits => UsageStatusView::NoPlanLimits,
                        UsageStatus::RateLimited { until } => {
                            UsageStatusView::RateLimited { until: *until }
                        }
                        UsageStatus::Failing { reason } => UsageStatusView::Failing {
                            reason: reason.text(a.agent.label()),
                        },
                    },
                    reading: a.reading.as_ref().map(|r| ReadingView {
                        agent: r.agent,
                        source: r.source,
                        observed_at: r.observed_at,
                        windows: r
                            .windows
                            .iter()
                            .map(|w| WindowView {
                                key: w.key.clone(),
                                label: w.label(),
                                used_percent: w.used_percent,
                                resets_at: w.resets_at,
                                window_minutes: w.window_minutes,
                                severity: w.severity,
                                active: w.active,
                            })
                            .collect(),
                        plan: r.plan.clone(),
                    }),
                    attempted_at: a.attempted_at,
                })
                .collect(),
        }
    }
}

/// 托盘、用量页、菜单栏共用的一份视图（spec 第 6 节 `usage_view`）：文字全在这里算好，
/// 前端只管画，不另写一份倒计时与百分比规则
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageView {
    pub state: UsageStateView,
    pub settings: UsageSettings,
    /// 有用量来源的项（见 [`listed`]），按页面顺序：命令行登录了、以前登录过却找不到程序。
    /// 名字是历史遗留（前端 `UsageView.signedIn` 与之对应）。
    /// 菜单栏默认名单、「显示哪些」按它；托盘出不出块看 `items`
    pub signed_in: Vec<UsageSubject>,
    /// 托盘各块、用量页「当前用量」各栏，按页面顺序（[`page_order`]）：`signed_in` 里的，加上没登录、走 API Key、
    /// 没装却装了桌面应用的 Claude（见 [`shown`]）。前端按它决定出不出块
    pub items: Vec<UsageItemView>,
    /// 用量页的预览：打开菜单栏显示后会是的样子（开关关着也照样算）
    pub menu_bar: MenuBarView,
    /// 「显示」滑槽里给不给「两个并排」：菜单栏上不到两项才给
    pub side_by_side_allowed: bool,
}

/// 这个 agent 有没有用量来源（进菜单栏默认名单；托盘出块另见 [`shown`]）：登录了就列；以前登录过、现在找不到程序
/// 也列（说「没找到」，R5）。没登录、走 API Key、从没登录过又没装的不列（#608）
fn listed(usage: &AgentUsage) -> bool {
    !matches!(
        usage.status,
        UsageStatus::NotSignedIn
            | UsageStatus::NotInstalled {
                signed_before: false
            }
            | UsageStatus::Failing {
                reason: FailReason::UsesApi
            }
    )
}

/// 托盘出不出块、用量页出不出栏（#608）：有用量来源的（[`listed`]），加上 Claude 的这几种——装了 Claude Code
/// 而没登录、走 API Key（给「登录 Claude Code」），从没登录过、没装 Claude Code 却装了桌面应用（说没找到与安装方法）。
/// 菜单栏的默认名单只看 [`listed`]（没有数可显示）
fn shown(usage: &AgentUsage) -> bool {
    listed(usage)
        || usage.agent == AgentId::ClaudeCode
            && (connectable(usage)
                || matches!(usage.status, UsageStatus::NotInstalled { .. }) && usage.desktop_app)
}

/// Claude 的命令行装着、点「登录 Claude Code」能看到订阅额度：没登录，或走 API Key / 第三方服务（底下也没有
/// 订阅登录；用订阅账号登录不改变 Claude Code 平时用什么，#608 核实）。没装不给（说没找到与安装方法）；
/// 登录过期不给（#606 画板 5B：原因行说去终端里怎么登录，给「再试一次」）
fn connectable(usage: &AgentUsage) -> bool {
    usage.agent == AgentId::ClaudeCode
        && matches!(
            usage.status,
            UsageStatus::NotSignedIn
                | UsageStatus::Failing {
                    reason: FailReason::UsesApi
                }
        )
}

/// 失败的「!」详情：系统原文；无法访问 Claude 的服务器时后面再补一句 PAC 的说明（没有原文就只有这一句）
fn failure_detail(failure: &ConnectFailure) -> Option<String> {
    if !failure.kind.network() {
        return failure.detail.clone();
    }
    let pac = crate::t!("usage.connect.pacNote");
    Some(match &failure.detail {
        Some(raw) => format!("{raw}\n\n{pac}"),
        None => pac,
    })
}

/// 原因行右端的登录那一处：在等授权、取首轮用量时总给（过程不因别处的状态中断）；
/// 其余只在能登录时给（失败留到下一次点、或登上为止）。刚登上（`SignedIn`）不在这里，见 [`agent_item`]
fn connect_action(usage: &AgentUsage, connect: &ConnectState) -> Option<ConnectAction> {
    if usage.agent != AgentId::ClaudeCode || !(connectable(usage) || connect.in_flight()) {
        return None;
    }
    Some(match connect {
        ConnectState::Idle | ConnectState::SignedIn => ConnectAction::Offer,
        ConnectState::Waiting { reopen } => ConnectAction::Waiting { reopen: *reopen },
        ConnectState::Finishing => ConnectAction::Finishing,
        ConnectState::Failed(failure) => ConnectAction::Failed {
            detail: failure_detail(failure),
            manual_install: failure
                .kind
                .manual_install()
                .then(|| MANUAL_INSTALL_URL.to_owned()),
        },
    })
}

/// 有登录那一处时原因行那一句：等授权时说去哪做什么，失败时说原因；其余（给键、取首轮用量）说登录后能看到什么——
/// 走 API Key / 第三方的先说它用的是什么（#608）
fn connect_note(usage: &AgentUsage, connect: &ConnectState) -> String {
    match connect {
        ConnectState::Waiting { .. } => crate::t!("usage.connect.waiting"),
        ConnectState::Failed(failure) => failure.kind.text(),
        ConnectState::Idle | ConnectState::Finishing | ConnectState::SignedIn => {
            match usage.status {
                UsageStatus::Failing {
                    reason: FailReason::UsesApi,
                } => crate::t!("usage.connect.usesApi"),
                _ => crate::t!("usage.connect.notSignedIn"),
            }
        }
    }
}

/// 托盘里那一句状态（R7「写成人话，不写错误码」）
fn tray_note(usage: &AgentUsage, now: i64) -> Option<String> {
    match &usage.status {
        UsageStatus::RateLimited { until } if *until > now => {
            let minutes = (until - now + 59) / 60;
            Some(crate::tn!("usage.tray.rateLimitedFor", minutes))
        }
        UsageStatus::RateLimited { .. } => Some(crate::t!("usage.tray.rateLimitedLater")),
        UsageStatus::Failing { reason } => Some(reason.text(usage.agent.label())),
        UsageStatus::NoPlanLimits => Some(crate::t!("usage.reason.noPlanLimits")),
        UsageStatus::NotInstalled { .. } => Some(crate::t!(
            "usage.reason.notInstalled",
            agent = usage.agent.label()
        )),
        UsageStatus::Ok if usage.reading.is_none() => Some(crate::t!("usage.tray.noReading")),
        _ => None,
    }
}

/// 原因行后给不给「再试一次」（2026-10-03 产品负责人）：版本可能太旧（多半刚更新完）、没有回应、没能启动、
/// 认不出、没找到——这些再试可能就好了；登录过期（#606 画板 5B：用户在终端里重新登录后点它，当场重新认账号再取）
/// 也给。被限流（要等退避，点了也不会取）、没有订阅额度（命令行没用上订阅额度，画板 5C）、没登录、走 API Key、
/// 还没有读数（没失败过，取数本来就在路上）不给。有「登录」键时不给（见 `agent_item`）
pub fn can_retry(status: &UsageStatus) -> bool {
    match status {
        UsageStatus::NotInstalled { .. } => true,
        UsageStatus::Failing { reason } => matches!(
            reason,
            FailReason::Unsupported
                | FailReason::Outdated
                | FailReason::Timeout
                | FailReason::SpawnFailed
                | FailReason::Malformed
                | FailReason::NotInstalled
                | FailReason::AuthRequired
        ),
        UsageStatus::Ok
        | UsageStatus::NotSignedIn
        | UsageStatus::NoPlanLimits
        | UsageStatus::RateLimited { .. } => false,
    }
}

/// 由状态与设置算出整份视图（没在登录）
pub fn usage_view(
    state: &UsageState,
    settings: &UsageSettings,
    power: PowerState,
    now: i64,
) -> UsageView {
    usage_view_with(state, settings, power, now, &ConnectState::Idle, None)
}

/// 一个 agent 的一项（`in_menu_bar`、`layout` 由调用方填）
fn agent_item(
    usage: &AgentUsage,
    settings: &UsageSettings,
    power: PowerState,
    now: i64,
    connect: &ConnectState,
    prior: Option<&LastAccount>,
) -> UsageItemView {
    let subject = UsageSubject::Agent(usage.agent);
    let reading = usage.reading.as_ref();
    let action = connect_action(usage, connect);
    let note = match &action {
        Some(_) => Some(connect_note(usage, connect)),
        None => tray_note(usage, now),
    };
    let stale = reading_stale(reading.map(|r| r.observed_at), settings, power, now);
    let dim = stale || (note.is_some() && action.is_none());
    // 点之前说清楚会用哪个账号登录哪里（#608 画板 A1）：给键、取首轮用量时在原因行下一行。
    // 给键时知道上次登录的账号，接一句「上次登录的是 邮箱」让用户先对一下浏览器（#687）；取首轮用量时调度
    // 多半已认出新账号，「上次」不再是点之前那个，不写
    let last_email = matches!(action, Some(ConnectAction::Offer))
        .then(|| usage.last_account.as_ref()?.email.as_deref())
        .flatten();
    let (hint, brief_hint) = match (&action, last_email) {
        (Some(ConnectAction::Offer), Some(email)) => (
            Some(crate::t!("usage.connect.whichLast", email = email)),
            Some(crate::t!("tray.connect.whichLast", email = email)),
        ),
        (Some(ConnectAction::Offer | ConnectAction::Finishing), _) => (
            Some(crate::t!("usage.connect.which")),
            Some(crate::t!("tray.connect.which")),
        ),
        _ => (None, None),
    };
    let brief = matches!(
        action,
        Some(ConnectAction::Offer | ConnectAction::Finishing)
    )
    .then_some(&usage.status)
    .filter(|status| {
        !matches!(
            status,
            UsageStatus::Failing {
                reason: FailReason::UsesApi
            }
        )
    })
    .map(|_| FailReason::NotSignedIn.text(usage.agent.label()));
    // 刚登上（#608 画板 B1）：原因行的位置写「已登录为 邮箱」，离开用量页、托盘收起后不再写；
    // 有别的原因（还没有读数、取不到）照写原因。换了账号（#687）比别的原因要紧：先写它，看过之后再写原因
    let signed = signed_in_note(usage, connect, prior);
    let switched = signed.as_ref().is_some_and(|s| s.switched);
    let note = match signed {
        Some(s) if s.switched => Some(s.text),
        signed => note.or(signed.map(|s| s.text)),
    };
    UsageItemView {
        kind: UsageItemKind::Agent,
        group: UsageItemKind::Agent,
        name: usage.agent.display_name().to_string(),
        brand: subject.brand(),
        id: item_id(&subject, usage.account.as_ref().map(|a| &a.key)),
        account_text: account_text(usage, usage.reading.as_ref()),
        key: subject,
        in_menu_bar: false,
        layout: MenuBarLayout::One,
        updated_text: reading.map(|r| updated_text(r.observed_at, now)),
        windows: reading
            .map(|r| {
                r.windows
                    .iter()
                    .map(|w| tray_window_row(w, settings.display_mode, now))
                    .collect()
            })
            .unwrap_or_default(),
        note,
        hint,
        brief_hint,
        brief,
        retry: action.is_none() && !switched && can_retry(&usage.status),
        install_url: (usage.agent == AgentId::ClaudeCode
            && matches!(usage.status, UsageStatus::NotInstalled { .. }))
        .then(|| MANUAL_INSTALL_URL.to_owned()),
        connect: action,
        problem: None,
        stale,
        dim,
        balance: None,
        switched,
    }
}

/// 刚登上时原因行那一句
struct SignedInNote {
    text: String,
    /// 和上次登录的不是同一个账号
    switched: bool,
}

/// 刚在 Sophia 里登上 Claude Code、认出了账号：同一个账号、第一次登录（`prior` 为 None）写「已登录为 邮箱」
/// （命令行没说邮箱就不写）；和点之前的上次账号不是同一个（按指纹比，#687）写「这次登录的是 新邮箱，和上次的
/// 旧邮箱不同」——旧邮箱不知道、或和新邮箱字面相同（同一个邮箱换了组织）时只说「和上次登录的账号不同」
fn signed_in_note(
    usage: &AgentUsage,
    connect: &ConnectState,
    prior: Option<&LastAccount>,
) -> Option<SignedInNote> {
    if usage.agent != AgentId::ClaudeCode || *connect != ConnectState::SignedIn {
        return None;
    }
    let account = usage.account.as_ref()?;
    let email = account.email.as_deref();
    let Some(prior) = prior.filter(|p| !p.same_account(&account.key, email)) else {
        return Some(SignedInNote {
            text: crate::t!("usage.connect.signedAs", email = email?),
            switched: false,
        });
    };
    let previous = prior
        .email
        .as_deref()
        .filter(|old| email.is_none_or(|new| !new.eq_ignore_ascii_case(old)));
    let text = match (email, previous) {
        (Some(email), Some(previous)) => {
            crate::t!("usage.connect.switched", email = email, previous = previous)
        }
        (Some(email), None) => crate::t!("usage.connect.switchedNoPrevious", email = email),
        (None, _) => crate::t!("usage.connect.switchedNoEmail"),
    };
    Some(SignedInNote {
        text,
        switched: true,
    })
}

/// 一个提供商的一项（`in_menu_bar`、`layout` 由调用方填）：窗口行带具体数目；没读到新数时原因写在 `note`，
/// 类别与原文在 `problem`，上一次的读数照常画、按过期规则变淡
fn provider_item(
    usage: &ProviderUsage,
    settings: &UsageSettings,
    power: PowerState,
    now: i64,
) -> UsageItemView {
    let reading = usage.reading.as_ref();
    let stale = reading_stale(reading.map(|r| r.observed_at), settings, power, now);
    UsageItemView {
        key: UsageSubject::Provider(usage.id.clone()),
        id: UsageSubject::Provider(usage.id.clone()).key(),
        account_text: None,
        kind: UsageItemKind::Provider,
        group: UsageItemKind::Provider,
        name: usage.name.clone(),
        brand: usage.brand.clone(),
        in_menu_bar: false,
        layout: MenuBarLayout::One,
        updated_text: reading.map(|r| updated_text(r.observed_at, now)),
        windows: reading
            .map(|r| {
                r.windows
                    .iter()
                    .map(|w| plan_window_row(w, settings.display_mode, now))
                    .collect()
            })
            .unwrap_or_default(),
        note: match (&usage.problem, reading) {
            (Some(p), _) => Some(provider_problem_text(p.kind, usage.rate_limited_until, now)),
            (None, None) => Some(crate::t!("usage.tray.noReading")),
            (None, Some(_)) => None,
        },
        hint: None,
        brief_hint: None,
        brief: None,
        retry: usage
            .problem
            .as_ref()
            .is_some_and(|p| can_retry_provider(p.kind)),
        install_url: None,
        connect: None,
        problem: usage.problem.clone(),
        stale,
        // 没读到新数（出错、还没有读数）都有原因行
        dim: stale || usage.problem.is_some() || reading.is_none(),
        balance: reading.and_then(|r| r.balance.as_ref()).map(balance_view),
        switched: false,
    }
}

/// 提供商没读到新数的那一句（当前语言）。被限流时同 agent 写还要等多久
pub fn provider_problem_text(
    kind: UsageProblemKind,
    rate_limited_until: Option<i64>,
    now: i64,
) -> String {
    match kind {
        UsageProblemKind::InvalidKey => crate::t!("usage.provider.invalidKey"),
        UsageProblemKind::PlanExpired => crate::t!("usage.provider.planExpired"),
        UsageProblemKind::Network => crate::t!("usage.provider.network"),
        UsageProblemKind::Other => crate::t!("usage.provider.other"),
        UsageProblemKind::RateLimited => match rate_limited_until {
            Some(until) if until > now => {
                crate::tn!("usage.tray.rateLimitedFor", (until - now + 59) / 60)
            }
            _ => crate::t!("usage.tray.rateLimitedLater"),
        },
    }
}

/// 提供商原因行后给不给「再试一次」：连不上、别的（接口抽风）再试可能就好了；密钥无效、套餐过期要用户去改或续费，
/// 被限流要等退避，点了也不会取
fn can_retry_provider(kind: UsageProblemKind) -> bool {
    matches!(kind, UsageProblemKind::Network | UsageProblemKind::Other)
}

/// 同 [`usage_view`]，带上「登录 Claude Code」此刻进行到哪，与点下去那一刻的上次账号（`prior`，#687：登上后比对
/// 换没换账号；没点过、第一次登录为 None）
pub fn usage_view_with(
    state: &UsageState,
    settings: &UsageSettings,
    power: PowerState,
    now: i64,
    connect: &ConnectState,
    prior: Option<&LastAccount>,
) -> UsageView {
    let signed_in = listed_subjects(state);
    let in_menu_bar = effective_items(settings, &signed_in);
    let mut items = Vec::new();
    for subject in page_order(state) {
        // agent 登着几个账号就有几块（#606），按状态里的先后（命令行的账号在前）
        let subject_items: Vec<UsageItemView> = match &subject {
            UsageSubject::Agent(agent) => state
                .agents
                .iter()
                .filter(|a| a.agent == *agent && shown(a))
                .map(|usage| agent_item(usage, settings, power, now, connect, prior))
                .collect(),
            UsageSubject::Provider(id) => state
                .providers
                .iter()
                .find(|p| &p.id == id)
                .map(|usage| provider_item(usage, settings, power, now))
                .into_iter()
                .collect(),
        };
        for mut item in subject_items {
            item.in_menu_bar = in_menu_bar.contains(&subject);
            let display = settings.per_item.get(&subject).cloned().unwrap_or_default();
            item.layout = menu_bar_layout(&display, in_menu_bar.len());
            items.push(item);
        }
    }
    UsageView {
        state: UsageStateView::from_state(state),
        settings: settings.clone(),
        signed_in,
        items,
        side_by_side_allowed: side_by_side_allowed(in_menu_bar.len()),
        // 预览：关着也画打开后的样子（菜单栏本身由 menu_bar_view 按真实开关画）
        menu_bar: menu_bar_view(
            state,
            &UsageSettings {
                menu_bar_enabled: true,
                ..settings.clone()
            },
            power,
            now,
        ),
    }
}

#[cfg(test)]
mod tests {
    use crate::usage::model::{AgentUsage, UsageStatus};

    /// R9「超过当前刷新间隔的 2 倍」里的「当前刷新间隔」：固定档严格按档位（两个 agent 一样）
    #[test]
    fn stale_interval_by_refresh() {
        let ac = PowerState::default();
        assert_eq!(stale_interval_secs(Refresh::Every5, ac), 300);
        assert_eq!(stale_interval_secs(Refresh::Every10, ac), 600);
        assert_eq!(stale_interval_secs(Refresh::Auto, ac), 1800);
        assert_eq!(stale_interval_secs(Refresh::Off, ac), 1800);
        // 与调度实际的间隔一致（2026-09-29 代码评审）：固定档用电池翻倍，低电量 / 发热不短于 30 分钟
        let battery = PowerState {
            on_battery: true,
            constrained: false,
        };
        let low = PowerState {
            on_battery: false,
            constrained: true,
        };
        assert_eq!(stale_interval_secs(Refresh::Every5, battery), 600);
        assert_eq!(stale_interval_secs(Refresh::Every5, low), 1800);
        assert_eq!(stale_interval_secs(Refresh::Auto, battery), 1800);
    }

    use super::*;
    use crate::usage::model::{CardAccount, Source, StackedSize, WindowKind};

    fn window(key: &str, label: &str, used_percent: f64, resets_at: Option<i64>) -> Window {
        Window {
            key: key.to_string(),
            kind: WindowKind::from_key(key).unwrap_or_else(|| WindowKind::Legacy {
                label: label.to_string(),
            }),
            used_percent,
            resets_at,
            window_minutes: None,
            severity: Severity::Normal,
            active: false,
        }
    }

    fn reading(windows: Vec<Window>) -> Reading {
        Reading {
            agent: AgentId::ClaudeCode,
            source: Source::GetUsage,
            observed_at: 0,
            windows,
            plan: None,
            account: None,
        }
    }

    // ---------------- 用量视图（托盘与用量页共用，R7 R10） ----------------

    fn signed_in_view(status: UsageStatus, reading: Option<Reading>, now: i64) -> UsageView {
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![
                agent_usage(AgentId::ClaudeCode, status, reading),
                agent_usage(AgentId::Codex, UsageStatus::NotSignedIn, None),
            ],
        };
        usage_view(
            &state,
            &UsageSettings::default(),
            PowerState::default(),
            now,
        )
    }

    /// R10：只列已登录的 agent；块头名字后是最近一次重置；各窗口按剩余模式给文字与刻度
    #[test]
    fn view_tray_lists_signed_in_agents_with_windows() {
        let now = 100_000;
        let mut weekly = window("weekly", "本周", 90.0, Some(now + 3 * 86400));
        weekly.severity = Severity::Warning;
        let r = at(
            AgentId::ClaudeCode,
            now - 60,
            vec![
                window("session", "5 小时", 7.0, Some(now + 2 * 3600 + 58 * 60)),
                weekly,
            ],
        );
        let v = signed_in_view(UsageStatus::Ok, Some(r), now);
        assert_eq!(v.items.len(), 1, "Codex 没登录，不列");
        let t = &v.items[0];
        assert_eq!(t.key, UsageSubject::Agent(AgentId::ClaudeCode));
        assert_eq!(t.updated_text.as_deref(), Some("1 分钟前更新"));
        assert_eq!(t.note, None);
        assert_eq!(
            t.windows
                .iter()
                .map(|w| (
                    w.label.as_str(),
                    w.percent_text.as_str(),
                    w.gauge_percent,
                    w.emphasize,
                    w.reset_text.as_deref()
                ))
                .collect::<Vec<_>>(),
            vec![
                ("5 小时", "剩 93%", 93.0, false, Some("2 小时 58 分后重置")),
                ("本周", "剩 10%", 10.0, true, Some("3 天后重置"))
            ],
            "每个窗口各写自己的重置时间"
        );
        assert_eq!(v.signed_in, vec![UsageSubject::Agent(AgentId::ClaudeCode)]);
    }

    /// R10：块头名字后总写「N 分钟前更新」，不只在过期时（产品负责人 2026-09-29）；没有读数就不写
    #[test]
    fn view_tray_always_says_when_updated() {
        let now = 100_000;
        let w = vec![window("session", "5 小时", 7.0, None)];
        let updated = |ago: i64| {
            signed_in_view(
                UsageStatus::Ok,
                Some(at(AgentId::ClaudeCode, now - ago, w.clone())),
                now,
            )
            .items[0]
                .updated_text
                .clone()
        };
        assert_eq!(updated(2 * 3600).as_deref(), Some("2 小时前更新"));
        assert_eq!(updated(3 * 60).as_deref(), Some("3 分钟前更新"));
        assert_eq!(
            updated(0).as_deref(),
            Some("1 分钟前更新"),
            "不到 1 分钟也写 1 分钟"
        );
        assert_eq!(
            signed_in_view(UsageStatus::Ok, None, now).items[0].updated_text,
            None
        );
    }

    /// R7：失败写成人话；被限流说还要等多久；没有订阅额度；还没有读数
    #[test]
    fn view_tray_note_by_status() {
        let now = 100_000;
        let note = |status: UsageStatus| signed_in_view(status, None, now).items[0].note.clone();
        assert_eq!(
            note(UsageStatus::RateLimited {
                until: now + 5 * 60
            }),
            Some("被限流，约 5 分钟后再试".to_string())
        );
        assert_eq!(
            note(UsageStatus::RateLimited { until: now + 61 }),
            Some("被限流，约 2 分钟后再试".to_string()),
            "不足整分钟往上取"
        );
        assert_eq!(
            note(UsageStatus::RateLimited { until: now - 1 }),
            Some("被限流，稍后再试".to_string())
        );
        assert_eq!(
            note(UsageStatus::Failing {
                reason: FailReason::Timeout
            }),
            Some("Claude Code 没有回应".to_string())
        );
        assert_eq!(
            note(UsageStatus::NoPlanLimits),
            Some("这个账号没有订阅额度".to_string())
        );
        assert_eq!(note(UsageStatus::Ok), Some("还没有读数".to_string()));
    }

    /// 状态与窗口名在内存里只存种类；给前端的视图里是按当前语言算好的句子，JSON 形状不变
    #[test]
    fn view_state_serializes_computed_label_and_failing_reason() {
        let r = reading(vec![
            window("session", "x", 7.0, None),
            window("model:Spark:300", "x", 8.0, None),
            window("没见过的键", "旧句", 9.0, None),
        ]);
        let v = signed_in_view(
            UsageStatus::Failing {
                reason: FailReason::Timeout,
            },
            Some(r),
            1000,
        );
        let json = serde_json::to_value(&v).unwrap();
        let agent = &json["state"]["agents"][0];
        assert_eq!(
            agent["status"],
            serde_json::json!({"kind": "failing", "reason": "Claude Code 没有回应"})
        );
        let labels: Vec<_> = agent["reading"]["windows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["label"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(labels, ["5 小时", "5 小时 · Spark", "旧句"]);
        assert!(agent["reading"]["windows"][0].get("kind").is_none());
    }

    /// 「再试一次」只跟在再试可能有用的原因后面（2026-10-03 产品负责人）：版本可能太旧、没有回应、
    /// 没能启动、认不出、没找到、登录过期（#606 画板 5B）；被限流（等退避）、没有订阅额度、没登录、还没有读数（没失败过）不给
    #[test]
    fn view_tray_retry_by_status() {
        let now = 100_000;
        let retry = |status: UsageStatus| signed_in_view(status, None, now).items[0].retry;
        let failing = |reason: FailReason| retry(UsageStatus::Failing { reason });
        for (reason, want) in [
            (FailReason::Unsupported, true),
            (FailReason::Outdated, true),
            (FailReason::Timeout, true),
            (FailReason::SpawnFailed, true),
            (FailReason::Malformed, true),
            (FailReason::NotInstalled, true),
            (FailReason::RateLimited, false),
            (FailReason::NoPlanLimits, false),
            (FailReason::NotSignedIn, false),
            (FailReason::AuthRequired, true),
            (FailReason::CliNotOnPlan, false),
        ] {
            assert_eq!(failing(reason), want, "{reason:?}");
        }
        // Claude 没找到（以前登录过）：装好后点「再试一次」（#608 不替用户装）
        assert!(retry(UsageStatus::NotInstalled {
            signed_before: true
        }));
        assert!(!retry(UsageStatus::RateLimited { until: now + 60 }));
        assert!(!retry(UsageStatus::RateLimited { until: now - 1 }));
        assert!(!retry(UsageStatus::NoPlanLimits));
        assert!(!retry(UsageStatus::Ok), "还没有读数、也没失败过");
        let ok = signed_in_view(
            UsageStatus::Ok,
            Some(at(
                AgentId::ClaudeCode,
                now,
                vec![window("session", "5 小时", 7.0, None)],
            )),
            now,
        );
        assert!(!ok.items[0].retry);
        // 失败时照常画上一次的读数，原因行后照样给
        let stale = signed_in_view(
            UsageStatus::Failing {
                reason: FailReason::Timeout,
            },
            Some(at(
                AgentId::ClaudeCode,
                now - 3600,
                vec![window("session", "5 小时", 7.0, None)],
            )),
            now,
        );
        assert!(stale.items[0].retry);
        assert_eq!(
            serde_json::to_value(&stale.items[0]).unwrap()["retry"],
            serde_json::json!(true)
        );
    }

    /// R5：以前登录过、现在找不到程序时照样列出这个 agent，写「没找到 Claude Code · 安装方法 ↗」、给「再试一次」；
    /// 从没登录过的不列、也不出块（#608 画板 3）
    #[test]
    fn view_not_installed_but_signed_in_is_listed_with_note() {
        let now = 100_000;
        let v = signed_in_view(
            UsageStatus::NotInstalled {
                signed_before: true,
            },
            None,
            now,
        );
        assert_eq!(v.signed_in, vec![UsageSubject::Agent(AgentId::ClaudeCode)]);
        let item = &v.items[0];
        assert_eq!(item.note.as_deref(), Some("没找到 Claude Code"));
        assert_eq!(item.install_url.as_deref(), Some(MANUAL_INSTALL_URL));
        assert!(item.retry);
        assert!(item.connect.is_none(), "不替用户装：没有登录键");
        let never = signed_in_view(
            UsageStatus::NotInstalled {
                signed_before: false,
            },
            None,
            now,
        );
        assert!(never.signed_in.is_empty());
        assert!(never.items.is_empty());
    }

    /// #608：命令行走 API Key / 第三方（底下也没有订阅登录）不进菜单栏默认名单，但出块、给「登录 Claude Code」
    /// （画板 D1：另外登订阅不改变 Claude Code 平时用什么）；Codex 走 API 照旧不出。认出订阅账号、`get_usage`
    /// 却说没有额度的，列出来写原因（#606 画板 5C），不给「再试一次」、不给登录键
    #[test]
    fn view_cli_on_api_key() {
        let now = 100_000;
        let api = signed_in_view(
            UsageStatus::Failing {
                reason: FailReason::UsesApi,
            },
            None,
            now,
        );
        assert!(api.signed_in.is_empty());
        let item = &api.items[0];
        assert_eq!(
            item.note.as_deref(),
            Some("Claude Code 用的是 API Key 或第三方服务，用订阅账号登录后可以看到订阅额度")
        );
        assert_eq!(
            item.hint.as_deref(),
            Some("会用浏览器里当前登录的 claude.ai 账号，登录这台电脑上的 Claude Code")
        );
        assert_eq!(item.connect, Some(ConnectAction::Offer));
        assert_eq!(
            item.brief, None,
            "走 API 的托盘里照用整句：「订阅额度」这层不丢（#618）"
        );
        assert!(!item.retry);
        assert!(!item.dim);
        let codex = UsageState {
            providers: Vec::new(),
            agents: vec![agent_usage(
                AgentId::Codex,
                UsageStatus::Failing {
                    reason: FailReason::UsesApi,
                },
                None,
            )],
        };
        let v = usage_view(
            &codex,
            &UsageSettings::default(),
            PowerState::default(),
            now,
        );
        assert!(v.items.is_empty());
        let off_plan = signed_in_view(
            UsageStatus::Failing {
                reason: FailReason::CliNotOnPlan,
            },
            None,
            now,
        );
        assert_eq!(
            off_plan.signed_in,
            vec![UsageSubject::Agent(AgentId::ClaudeCode)]
        );
        let item = &off_plan.items[0];
        assert_eq!(item.note.as_deref(), Some("Claude Code 没用上订阅额度"));
        assert!(!item.retry);
        assert!(item.connect.is_none());
    }

    /// #606：账号行「邮箱 · 来自 Claude Code」；块头右端「3 分钟前更新」；id 里只有指纹。
    /// 取不到新数时画的是自己的旧数：调淡
    #[test]
    fn view_one_item_per_account() {
        let now = 100_000;
        let cli_key = AccountKey::new("org-a", Some("alice"));
        let mut cli = agent_usage(
            AgentId::ClaudeCode,
            UsageStatus::Ok,
            Some(at(
                AgentId::ClaudeCode,
                now - 180,
                vec![window("session", "5 小时", 38.0, Some(now + 3600))],
            )),
        );
        cli.account = Some(CardAccount {
            key: cli_key,
            email: Some("alice@example.com".into()),
            origin: Source::GetUsage,
        });
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![cli.clone()],
        };
        let v = usage_view(&state, &menu_bar_on(), PowerState::default(), now);
        let claude = &v.items[0];
        assert_eq!(
            claude.account_text.as_deref(),
            Some("alice@example.com · 来自 Claude Code")
        );
        assert_eq!(claude.updated_text.as_deref(), Some("3 分钟前更新"));
        assert!(!claude.id.contains("alice"), "id 里只有指纹");
        assert_eq!(v.signed_in, vec![UsageSubject::Agent(AgentId::ClaudeCode)]);
        assert_eq!(v.menu_bar.segments.len(), 1);

        let mut failing = cli;
        failing.status = UsageStatus::Failing {
            reason: FailReason::Timeout,
        };
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![failing],
        };
        // 画的是命令行自己的旧数：调淡
        let mut held = state.agents[0].clone();
        held.reading = Some(at(
            AgentId::ClaudeCode,
            now - 1200,
            vec![window("session", "5 小时", 38.0, Some(now + 3600))],
        ));
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![held],
        };
        let v = usage_view(&state, &menu_bar_on(), PowerState::default(), now);
        assert!(v.items[0].dim);
    }

    /// 用量页的预览：菜单栏显示关着时也画「打开后会是什么样」（R11）
    #[test]
    fn view_menu_bar_previews_even_when_menu_bar_is_off() {
        let now = 100_000;
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![agent_usage(
                AgentId::Codex,
                UsageStatus::Ok,
                Some(at(
                    AgentId::Codex,
                    now,
                    vec![window("weekly", "本周", 57.0, None)],
                )),
            )],
        };
        let off = UsageSettings::default();
        let on = UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        };
        let preview = usage_view(&state, &off, PowerState::default(), now).menu_bar;
        assert_eq!(
            preview,
            menu_bar_view(&state, &on, PowerState::default(), now)
        );
        assert_eq!(preview.segments.len(), 1);
    }

    /// 用量页的预览与菜单栏同一份结果
    #[test]
    fn view_menu_bar_is_the_same_as_menu_bar_view() {
        let now = 100_000;
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![agent_usage(
                AgentId::Codex,
                UsageStatus::Ok,
                Some(at(
                    AgentId::Codex,
                    now,
                    vec![window("weekly", "本周", 57.0, None)],
                )),
            )],
        };
        let settings = UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        };
        assert_eq!(
            usage_view(&state, &settings, PowerState::default(), now).menu_bar,
            menu_bar_view(&state, &settings, PowerState::default(), now)
        );
    }

    // ---------------- 菜单栏整段（R9） ----------------

    fn agent_usage(agent: AgentId, status: UsageStatus, reading: Option<Reading>) -> AgentUsage {
        AgentUsage {
            agent,
            status,
            reading,
            attempted_at: None,
            desktop_app: false,
            account: None,
            last_account: None,
        }
    }

    fn at(agent: AgentId, observed_at: i64, windows: Vec<Window>) -> Reading {
        Reading {
            agent,
            observed_at,
            ..reading(windows)
        }
    }

    #[test]
    fn menu_bar_off_is_icon_only() {
        let v = menu_bar_view(
            &UsageState::default(),
            &UsageSettings::default(),
            PowerState::default(),
            0,
        );
        assert!(v.segments.is_empty());
    }

    #[test]
    fn menu_bar_default_agents_are_signed_in_ones() {
        let now = 10_000;
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![
                agent_usage(AgentId::ClaudeCode, UsageStatus::NotSignedIn, None),
                agent_usage(
                    AgentId::Codex,
                    UsageStatus::Ok,
                    Some(at(
                        AgentId::Codex,
                        now - 60,
                        vec![window("weekly", "本周", 57.0, None)],
                    )),
                ),
            ],
        };
        let settings = UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        };
        let v = menu_bar_view(&state, &settings, PowerState::default(), now);
        assert_eq!(
            v.segments,
            vec![MenuBarSegment {
                key: UsageSubject::Agent(AgentId::Codex),
                brand: "codex".into(),
                name: "Codex".into(),
                lines: vec!["43%".into()],
                stale: false,
                stacked_size: StackedSize::Small,
            }]
        );
    }

    /// AC17：2 小时没取到新数就变淡；没有读数显示「—」且不算过期
    #[test]
    fn menu_bar_stale_and_missing() {
        let now = 100_000;
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![
                agent_usage(
                    AgentId::ClaudeCode,
                    UsageStatus::Ok,
                    Some(at(
                        AgentId::ClaudeCode,
                        now - 2 * 3600,
                        vec![window("session", "5 小时", 13.0, None)],
                    )),
                ),
                agent_usage(AgentId::Codex, UsageStatus::Ok, None),
            ],
        };
        let settings = UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        };
        let v = menu_bar_view(&state, &settings, PowerState::default(), now);
        assert_eq!(v.segments.len(), 2);
        assert!(v.segments[0].stale);
        assert_eq!(v.segments[1].lines, vec!["—".to_string()]);
        assert!(!v.segments[1].stale);
    }

    // ---------------- 倒计时边界（AC21） ----------------

    #[test]
    fn ac21_countdown_59_minutes() {
        assert_eq!(countdown_text(59 * 60), "0:59");
    }

    #[test]
    fn ac21_countdown_61_minutes() {
        assert_eq!(countdown_text(61 * 60), "1:01");
    }

    #[test]
    fn ac21_countdown_25_hours() {
        assert_eq!(countdown_text(25 * 3600), "1d");
    }

    #[test]
    fn ac21_exhausted_window_shows_countdown_not_zero_percent() {
        let now = 1_000_000;
        let w = window("weekly", "本周", 100.0, Some(now + 61 * 60));
        assert_eq!(
            window_menu_bar_value(&w, DisplayMode::Remaining, now),
            "1:01"
        );
        assert_eq!(window_menu_bar_value(&w, DisplayMode::Used, now), "1:01");
    }

    #[test]
    fn exhausted_window_without_future_reset_shows_percent() {
        let now = 1_000_000;
        let w = window("weekly", "本周", 100.0, None);
        assert_eq!(window_menu_bar_value(&w, DisplayMode::Remaining, now), "0%");
        assert_eq!(window_menu_bar_value(&w, DisplayMode::Used, now), "100%");
    }

    // ---------------- 已过重置时刻（AC17「已重置」） ----------------

    #[test]
    fn ac17_passed_reset_is_zero_percent_on_menu_bar() {
        let now = 1_000_000;
        let w = window("weekly", "本周", 87.0, Some(now - 1));
        assert_eq!(
            window_menu_bar_value(&w, DisplayMode::Remaining, now),
            "100%"
        );
        assert_eq!(window_menu_bar_value(&w, DisplayMode::Used, now), "0%");
    }

    #[test]
    fn ac17_passed_reset_shows_as_reset_label_on_tray() {
        let now = 1_000_000;
        let w = window("weekly", "本周", 87.0, Some(now - 1));
        let row = tray_window_row(&w, DisplayMode::Remaining, now);
        assert_eq!(row.percent_text, "已重置");
        assert_eq!(row.gauge_percent, 100.0);
        assert_eq!(row.reset_text, None, "已经重置过，不再写多久后重置");
    }

    /// 已经重置过的窗口不再按旧的紧张程度加粗
    #[test]
    fn passed_reset_is_not_emphasized() {
        let now = 1_000_000;
        let mut w = window("weekly", "本周", 95.0, Some(now - 1));
        w.severity = Severity::Warning;
        assert!(!tray_window_row(&w, DisplayMode::Remaining, now).emphasize);
    }

    #[test]
    fn future_reset_is_not_treated_as_passed() {
        let now = 1_000_000;
        let w = window("weekly", "本周", 50.0, Some(now + 1));
        let row = tray_window_row(&w, DisplayMode::Used, now);
        assert_eq!(row.percent_text, "用 50%");
        let row = tray_window_row(&w, DisplayMode::Remaining, now);
        assert_eq!(row.percent_text, "剩 50%", "托盘里写明剩还是用");
    }

    // ---------------- 过期文字 / 过期标记 ----------------

    #[test]
    fn ac17_two_hours_shows_hours_text() {
        let now = 1_000_000;
        assert_eq!(updated_text(now - 2 * 3600, now), "2 小时前更新");
        assert_eq!(updated_text(now - 59 * 60, now), "59 分钟前更新");
    }

    #[test]
    fn ac17_menu_bar_stale_flag_boundary() {
        let refresh = 300; // 5 分钟档
        let now = 1_000_000;
        // 恰好 2 倍：还不算过期（严格大于才算）
        assert!(!is_stale(now - 600, now, refresh));
        assert!(is_stale(now - 601, now, refresh));
    }

    // ---------------- 主 / 第二窗口选择 ----------------

    /// 没有「自动」（spec #322 2026-10-09）：主窗口没选过时取第一个窗口，不看服务端标的「正起作用」、也不挑用得最多的
    #[test]
    fn unset_primary_is_the_first_window() {
        let a = window("session", "5 小时", 5.0, None);
        let mut b = window("weekly", "本周", 87.0, None);
        b.active = true;
        let windows = vec![a, b];
        let display = AgentDisplay::default();
        let (primary, secondary) = resolve_display_windows(&display, &windows);
        assert_eq!(primary.unwrap().key, "session");
        assert_eq!(secondary, None);
    }

    /// 选过的主窗口没了（设置留存的旧键）：同样回落到第一个
    #[test]
    fn unknown_primary_key_falls_back_to_first() {
        let windows = vec![
            window("session", "5 小时", 5.0, None),
            window("weekly", "本周", 87.0, None),
        ];
        let display = AgentDisplay {
            primary: Some("stale-key".to_string()),
            ..Default::default()
        };
        let (primary, _) = resolve_display_windows(&display, &windows);
        assert_eq!(primary.unwrap().key, "session");
    }

    /// 选过的第二窗口没了：补主窗口以外的第一个，不让选好的并排 / 叠放凭空变成一个
    #[test]
    fn unknown_secondary_key_falls_back_to_first_other_window() {
        let windows = vec![
            window("session", "5 小时", 5.0, None),
            window("weekly", "本周", 87.0, None),
            window("opus", "Opus 本周", 40.0, None),
        ];
        let display = AgentDisplay {
            primary: Some("weekly".to_string()),
            secondary: Some("stale-key".to_string()),
            ..Default::default()
        };
        let (primary, secondary) = resolve_display_windows(&display, &windows);
        assert_eq!(primary.unwrap().key, "weekly");
        assert_eq!(secondary.unwrap().key, "session");
    }

    #[test]
    fn secondary_none_means_no_second_window() {
        let a = window("session", "5 小时", 5.0, None);
        let b = window("weekly", "本周", 87.0, None);
        let windows = vec![a, b];
        let display = AgentDisplay::default();
        let (_, secondary) = resolve_display_windows(&display, &windows);
        assert_eq!(secondary, None);
    }

    // ---------------- 菜单栏一 / 两行 ----------------

    #[test]
    fn no_reading_shows_dash() {
        assert_eq!(
            menu_bar_agent_lines(None, &AgentDisplay::default(), DisplayMode::Remaining, 0),
            vec!["—".to_string()]
        );
    }

    fn two_windows() -> Reading {
        reading(vec![
            window("session", "5 小时", 38.0, None),
            window("weekly", "本周", 75.0, None),
        ])
    }

    fn display(secondary: Option<&str>, stacked: bool) -> AgentDisplay {
        AgentDisplay {
            primary: Some("session".to_string()),
            secondary: secondary.map(str::to_string),
            stacked,
            stacked_size: StackedSize::Small,
        }
    }

    /// 2026-09-26：选了第二窗口时两个都显示，数前带窗口简称；
    /// 叠放打开拆成上下两行
    #[test]
    fn secondary_stacked_yields_two_prefixed_lines() {
        let lines = menu_bar_agent_lines(
            Some(&two_windows()),
            &display(Some("weekly"), true),
            DisplayMode::Remaining,
            0,
        );
        assert_eq!(lines, vec!["5h 62%".to_string(), "7d 25%".to_string()]);
    }

    /// 叠放关着、选了第二窗口：一行显示两个「5h 62% | 7d 25%」，不是只显示主窗口
    #[test]
    fn secondary_not_stacked_yields_one_line_with_both() {
        let lines = menu_bar_agent_lines(
            Some(&two_windows()),
            &display(Some("weekly"), false),
            DisplayMode::Remaining,
            0,
        );
        assert_eq!(lines, vec!["5h 62% | 7d 25%".to_string()]);
    }

    /// 只有主窗口（第二窗口「无」、或选的就是主窗口那一个）：一个数、不带简称，叠放开着也一样
    #[test]
    fn primary_only_is_one_bare_number() {
        for secondary in [None, Some("session")] {
            let lines = menu_bar_agent_lines(
                Some(&two_windows()),
                &display(secondary, true),
                DisplayMode::Remaining,
                0,
            );
            assert_eq!(lines, vec!["62%".to_string()], "{secondary:?}");
        }
    }

    /// 窗口简称：5 小时 5h、本周 7d、模型窗口写模型名；别的时长按天 / 小时 / 分钟
    #[test]
    fn window_short_labels() {
        let short = |key: &str| window_short_label(&window(key, "x", 0.0, None));
        assert_eq!(short("session"), "5h");
        assert_eq!(short("weekly"), "7d");
        assert_eq!(short("model:Fable"), "Fable");
        assert_eq!(short("minutes:1440"), "1d");
        assert_eq!(short("minutes:720"), "12h");
        assert_eq!(short("minutes:90"), "90m");
    }

    #[test]
    fn window_short_label_for_model_scoped_duration() {
        assert_eq!(
            window_short_label(&window("model:Spark:300", "x", 0.0, None)),
            "Spark 5h"
        );
    }

    /// 「已登录」一处定义：以前登录过、找不到程序的 agent 也进菜单栏（写「—」），与用量页的选择一致（2026-09-29 代码评审）
    #[test]
    fn menu_bar_includes_signed_in_but_not_installed() {
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![agent_usage(
                AgentId::ClaudeCode,
                UsageStatus::NotInstalled {
                    signed_before: true,
                },
                None,
            )],
        };
        let settings = UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        };
        let v = menu_bar_view(&state, &settings, PowerState::default(), 0);
        assert_eq!(v.segments.len(), 1);
        assert_eq!(v.segments[0].lines, vec!["—".to_string()]);
    }

    /// 叠放、字号跟着每个 agent 走
    #[test]
    fn stacking_is_per_agent() {
        let now = 100_000;
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![
                agent_usage(
                    AgentId::ClaudeCode,
                    UsageStatus::Ok,
                    Some(at(
                        AgentId::ClaudeCode,
                        now,
                        vec![
                            window("session", "5 小时", 38.0, None),
                            window("weekly", "本周", 75.0, None),
                        ],
                    )),
                ),
                agent_usage(
                    AgentId::Codex,
                    UsageStatus::Ok,
                    Some(at(
                        AgentId::Codex,
                        now,
                        vec![window("weekly", "本周", 28.0, None)],
                    )),
                ),
            ],
        };
        let settings = UsageSettings {
            menu_bar_enabled: true,
            per_item: [
                (
                    UsageSubject::Agent(AgentId::ClaudeCode),
                    AgentDisplay {
                        primary: Some("session".into()),
                        secondary: Some("weekly".into()),
                        stacked: true,
                        stacked_size: StackedSize::Large,
                    },
                ),
                (UsageSubject::Agent(AgentId::Codex), AgentDisplay::default()),
            ]
            .into_iter()
            .collect(),
            ..UsageSettings::default()
        };
        let v = menu_bar_view(&state, &settings, PowerState::default(), now);
        assert_eq!(
            v.segments
                .iter()
                .map(|s| (s.key.clone(), s.lines.clone(), s.stacked_size))
                .collect::<Vec<_>>(),
            vec![
                (
                    UsageSubject::Agent(AgentId::ClaudeCode),
                    vec!["5h 62%".into(), "7d 25%".into()],
                    StackedSize::Large
                ),
                (
                    UsageSubject::Agent(AgentId::Codex),
                    vec!["72%".into()],
                    StackedSize::Small
                ),
            ]
        );
    }

    /// Claude 两个窗口、Codex 一个窗口，都有新读数
    fn claude_and_codex(now: i64) -> UsageState {
        UsageState {
            providers: Vec::new(),
            agents: vec![
                agent_usage(
                    AgentId::ClaudeCode,
                    UsageStatus::Ok,
                    Some(at(
                        AgentId::ClaudeCode,
                        now,
                        vec![
                            window("session", "5 小时", 38.0, None),
                            window("weekly", "本周", 75.0, None),
                        ],
                    )),
                ),
                agent_usage(
                    AgentId::Codex,
                    UsageStatus::Ok,
                    Some(at(
                        AgentId::Codex,
                        now,
                        vec![window("weekly", "本周", 28.0, None)],
                    )),
                ),
            ],
        }
    }

    /// 菜单栏上两项时，并排的那一项按叠放画（spec #322 2026-10-09），存的 `stacked` 不改；
    /// 减回一项时恢复并排
    #[test]
    fn side_by_side_is_drawn_stacked_when_two_items_and_restored_with_one() {
        let now = 100_000;
        let state = claude_and_codex(now);
        let claude = UsageSubject::Agent(AgentId::ClaudeCode);
        let mut settings = UsageSettings {
            menu_bar_enabled: true,
            items: Some(vec![claude.clone(), UsageSubject::Agent(AgentId::Codex)]),
            per_item: [(claude.clone(), display(Some("weekly"), false))]
                .into_iter()
                .collect(),
            ..UsageSettings::default()
        };
        let v = menu_bar_view(&state, &settings, PowerState::default(), now);
        assert_eq!(v.segments[0].lines, vec!["5h 62%", "7d 25%"]);
        assert!(!settings.per_item[&claude].stacked, "存的值不变");

        let view = usage_view(&state, &settings, PowerState::default(), now);
        assert!(!view.side_by_side_allowed);
        let layouts: Vec<_> = view.items.iter().map(|i| i.layout).collect();
        assert_eq!(layouts, vec![MenuBarLayout::Stacked, MenuBarLayout::One]);

        settings.items = Some(vec![claude.clone()]);
        let v = menu_bar_view(&state, &settings, PowerState::default(), now);
        assert_eq!(v.segments[0].lines, vec!["5h 62% | 7d 25%"]);
        let view = usage_view(&state, &settings, PowerState::default(), now);
        assert!(view.side_by_side_allowed);
        assert_eq!(view.items[0].layout, MenuBarLayout::SideBySide);
    }

    /// 排法序列化成界面认的三个值
    #[test]
    fn menu_bar_layout_serializes_in_camel_case() {
        let json = serde_json::to_value([
            MenuBarLayout::One,
            MenuBarLayout::SideBySide,
            MenuBarLayout::Stacked,
        ])
        .unwrap();
        assert_eq!(json, serde_json::json!(["one", "sideBySide", "stacked"]));
    }

    fn chosen(items: &[UsageSubject], on: bool) -> UsageSettings {
        UsageSettings {
            menu_bar_enabled: on,
            items: Some(items.to_vec()),
            ..UsageSettings::default()
        }
    }

    /// 一项都没选 = 关（spec #322 2026-10-09）：取消最后一项，把菜单栏显示关上
    #[test]
    fn settle_unchecking_the_last_item_turns_menu_bar_off() {
        let state = claude_and_codex(100_000);
        let previous = chosen(&[agent(AgentId::Codex)], true);
        let mut next = chosen(&[], true);
        settle_menu_bar(&state, &previous, &mut next);
        assert!(!next.menu_bar_enabled);
        assert_eq!(next.items, Some(Vec::new()));
    }

    /// 关着时从一项都没选到选上一项：打开
    #[test]
    fn settle_checking_an_item_while_off_turns_menu_bar_on() {
        let state = claude_and_codex(100_000);
        let previous = chosen(&[], false);
        let mut next = chosen(&[agent(AgentId::Codex)], false);
        settle_menu_bar(&state, &previous, &mut next);
        assert!(next.menu_bar_enabled);
        assert_eq!(next.items, Some(vec![agent(AgentId::Codex)]));
    }

    /// 关着、选着项，改别的（如刷新档）：仍关着，不自作主张打开
    #[test]
    fn settle_other_changes_while_off_keep_it_off() {
        let state = claude_and_codex(100_000);
        let previous = chosen(&[agent(AgentId::Codex)], false);
        let mut next = UsageSettings {
            refresh: Refresh::Every5,
            ..previous.clone()
        };
        settle_menu_bar(&state, &previous, &mut next);
        assert!(!next.menu_bar_enabled);
    }

    /// 打开开关而一项都没选：选上第一项（页面顺序：Claude 在 Codex 前）
    #[test]
    fn settle_turning_on_with_nothing_chosen_picks_the_first_item() {
        let state = claude_and_codex(100_000);
        let previous = chosen(&[], false);
        let mut next = chosen(&[], true);
        settle_menu_bar(&state, &previous, &mut next);
        assert!(next.menu_bar_enabled);
        assert_eq!(next.items, Some(vec![agent(AgentId::ClaudeCode)]));
    }

    /// 打开开关、一项都没选、也没有可选的（都没有用量来源）：仍关着，不出现「开着却什么都不显示」
    #[test]
    fn settle_turning_on_with_nothing_to_choose_stays_off() {
        let state = UsageState {
            agents: vec![agent_usage(AgentId::Codex, UsageStatus::NotSignedIn, None)],
            providers: Vec::new(),
        };
        let previous = UsageSettings::default();
        let mut next = UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        };
        settle_menu_bar(&state, &previous, &mut next);
        assert!(!next.menu_bar_enabled);
        assert_eq!(next.items, None);
    }

    /// 没配过（`items` 是 None）时按默认名单算选了哪些：打开开关照常打开，不改 `items`
    #[test]
    fn settle_turning_on_with_default_items_keeps_them() {
        let state = claude_and_codex(100_000);
        let previous = UsageSettings::default();
        let mut next = UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        };
        settle_menu_bar(&state, &previous, &mut next);
        assert!(next.menu_bar_enabled);
        assert_eq!(next.items, None);
    }

    // ---------------- 最近重置时间 ----------------

    /// 托盘与用量页写全单位（2026-09-30 真机「这个是几点后重置，还是经过多少时间重置？」：「3:45」读成了钟点）；
    /// 与下面的「5 天后重置」同是经过多少时间。菜单栏仍用紧凑的「H:MM」（countdown_text）
    #[test]
    fn nearest_reset_text_hour_minute_form() {
        let now = 1_000_000;
        let at = |secs: i64| {
            nearest_reset_text(&[window("weekly", "本周", 50.0, Some(now + secs))], now)
        };
        assert_eq!(at(61 * 60), Some("1 小时 1 分后重置".to_string()));
        assert_eq!(
            at(3 * 3600 + 45 * 60),
            Some("3 小时 45 分后重置".to_string())
        );
        assert_eq!(
            at(3 * 3600),
            Some("3 小时后重置".to_string()),
            "整点不写 0 分"
        );
        assert_eq!(
            at(45 * 60),
            Some("45 分钟后重置".to_string()),
            "不到 1 小时只写分钟"
        );
        assert_eq!(
            at(23 * 3600 + 59 * 60),
            Some("23 小时 59 分后重置".to_string())
        );
    }

    #[test]
    fn nearest_reset_text_days_form() {
        let now = 1_000_000;
        let windows = vec![window("weekly", "本周", 50.0, Some(now + 3 * 86400))];
        assert_eq!(
            nearest_reset_text(&windows, now),
            Some("3 天后重置".to_string())
        );
    }

    #[test]
    fn nearest_reset_text_picks_the_soonest_future_one() {
        let now = 1_000_000;
        let windows = vec![
            window("weekly", "本周", 50.0, Some(now + 3 * 86400)),
            window("session", "5 小时", 5.0, Some(now + 60)),
        ];
        assert_eq!(
            nearest_reset_text(&windows, now),
            Some("1 分钟后重置".to_string())
        );
    }

    #[test]
    fn nearest_reset_text_none_when_no_future_reset() {
        let now = 1_000_000;
        let windows = vec![window("weekly", "本周", 50.0, Some(now - 1))];
        assert_eq!(nearest_reset_text(&windows, now), None);
    }

    // ---------------- 额度四档与加粗（2026-10-09 状态小脸，替代 spec #322 的三档） ----------------

    fn level_at(used: f64) -> QuotaLevel {
        tray_window_row(&window("weekly", "本周", used, None), DisplayMode::Used, 0).level
    }

    #[test]
    fn quota_level_boundaries() {
        assert_eq!(level_at(0.0), QuotaLevel::Great);
        assert_eq!(level_at(49.9), QuotaLevel::Great);
        assert_eq!(level_at(50.0), QuotaLevel::Fine);
        assert_eq!(level_at(69.9), QuotaLevel::Fine);
        assert_eq!(level_at(70.0), QuotaLevel::Tight);
        assert_eq!(level_at(99.9), QuotaLevel::Tight);
        assert_eq!(level_at(100.0), QuotaLevel::Out);
        assert_eq!(level_at(120.0), QuotaLevel::Out);
    }

    #[test]
    fn quota_level_serializes_as_four_words() {
        let words: Vec<_> = [0.0, 50.0, 70.0, 100.0]
            .into_iter()
            .map(|u| serde_json::to_value(level_at(u)).unwrap())
            .collect();
        assert_eq!(words, vec!["great", "fine", "tight", "out"]);
    }

    fn face_at(used: f64) -> QuotaFace {
        tray_window_row(
            &window("weekly", "本周", used, None),
            DisplayMode::Remaining,
            0,
        )
        .face
    }

    #[test]
    fn quota_face_boundaries_nest_inside_levels() {
        let cases = [
            (0.0, QuotaFace::Full),
            (19.9, QuotaFace::Full),
            (20.0, QuotaFace::Plenty),
            (49.9, QuotaFace::Plenty),
            (50.0, QuotaFace::Half),
            (69.9, QuotaFace::Half),
            (70.0, QuotaFace::Low),
            (89.9, QuotaFace::Low),
            (90.0, QuotaFace::Last),
            (99.9, QuotaFace::Last),
            (100.0, QuotaFace::Out),
            (120.0, QuotaFace::Out),
        ];
        for (used, face) in cases {
            assert_eq!(face_at(used), face, "已用 {used}");
        }
        // 每一档小脸只落在一个档位里：读屏词、加粗与表情说的是一件事
        let level_of = |face| match face {
            QuotaFace::Full | QuotaFace::Plenty => QuotaLevel::Great,
            QuotaFace::Half => QuotaLevel::Fine,
            QuotaFace::Low | QuotaFace::Last => QuotaLevel::Tight,
            QuotaFace::Out => QuotaLevel::Out,
        };
        for tenth in 0..=1200 {
            let used = f64::from(tenth) / 10.0;
            assert_eq!(level_of(face_at(used)), level_at(used), "已用 {used}");
        }
    }

    #[test]
    fn quota_face_serializes_as_six_words() {
        let words: Vec<_> = [0.0, 20.0, 50.0, 70.0, 90.0, 100.0]
            .into_iter()
            .map(|u| serde_json::to_value(face_at(u)).unwrap())
            .collect();
        assert_eq!(words, vec!["full", "plenty", "half", "low", "last", "out"]);
    }

    #[test]
    fn quota_face_critical_is_at_least_low_and_passed_reset_is_full() {
        let mut w = window("weekly", "本周", 10.0, None);
        w.severity = Severity::Critical;
        assert_eq!(
            tray_window_row(&w, DisplayMode::Used, 0).face,
            QuotaFace::Low
        );
        w.used_percent = 95.0;
        assert_eq!(
            tray_window_row(&w, DisplayMode::Used, 0).face,
            QuotaFace::Last
        );
        w.used_percent = 100.0;
        assert_eq!(
            tray_window_row(&w, DisplayMode::Used, 0).face,
            QuotaFace::Out
        );
        let now = 10_000;
        let mut w = window("session", "5 小时", 100.0, Some(now - 1));
        w.severity = Severity::Critical;
        assert_eq!(
            tray_window_row(&w, DisplayMode::Used, now).face,
            QuotaFace::Full
        );
    }

    #[test]
    fn quota_level_after_passed_reset_counts_as_zero() {
        let now = 10_000;
        let w = window("session", "5 小时", 100.0, Some(now - 1));
        let row = tray_window_row(&w, DisplayMode::Remaining, now);
        assert_eq!(row.level, QuotaLevel::Great);
        assert!(!row.emphasize);
        // 还没到重置时刻：照旧用尽
        let w = window("session", "5 小时", 100.0, Some(now + 60));
        assert_eq!(
            tray_window_row(&w, DisplayMode::Remaining, now).level,
            QuotaLevel::Out
        );
    }

    #[test]
    fn critical_severity_is_at_least_tight_and_warning_follows_threshold() {
        let mut w = window("weekly", "本周", 30.0, None);
        w.severity = Severity::Critical;
        assert_eq!(
            tray_window_row(&w, DisplayMode::Used, 0).level,
            QuotaLevel::Tight
        );
        // 够用一档也抬到紧张
        w.used_percent = 60.0;
        assert_eq!(
            tray_window_row(&w, DisplayMode::Used, 0).level,
            QuotaLevel::Tight
        );
        w.used_percent = 100.0;
        assert_eq!(
            tray_window_row(&w, DisplayMode::Used, 0).level,
            QuotaLevel::Out
        );
        // warning 不再单独加粗：按阈值
        let mut w = window("weekly", "本周", 50.0, None);
        w.severity = Severity::Warning;
        let row = tray_window_row(&w, DisplayMode::Used, 0);
        assert_eq!(row.level, QuotaLevel::Fine);
        assert!(!row.emphasize);
    }

    #[test]
    fn emphasize_follows_level_and_gauge_keeps_text_scale() {
        let tight = window("weekly", "本周", 87.0, None);
        let row = tray_window_row(&tight, DisplayMode::Used, 0);
        assert!(row.emphasize);
        assert_eq!(row.gauge_percent, 87.0);
        let row = tray_window_row(&tight, DisplayMode::Remaining, 0);
        assert!(row.emphasize);
        assert!((row.gauge_percent - 13.0).abs() < 1e-9);
        let calm = window("weekly", "本周", 5.0, None);
        assert!(!tray_window_row(&calm, DisplayMode::Used, 0).emphasize);
        // 够用（50%–<70%）不加粗：加粗仍是紧张及以上
        let fine = window("weekly", "本周", 69.9, None);
        assert!(!tray_window_row(&fine, DisplayMode::Used, 0).emphasize);
    }

    #[test]
    fn used_up_reads_used_up_in_both_modes() {
        let w = window("weekly", "本周", 100.0, None);
        for mode in [DisplayMode::Remaining, DisplayMode::Used] {
            let row = tray_window_row(&w, mode, 0);
            assert_eq!(row.percent_text, "已用尽");
            assert!(row.emphasize);
        }
        // 刻度照旧跟文字的模式：剩余是空槽、已用是满条
        assert_eq!(
            tray_window_row(&w, DisplayMode::Remaining, 0).gauge_percent,
            0.0
        );
        assert_eq!(
            tray_window_row(&w, DisplayMode::Used, 0).gauge_percent,
            100.0
        );
        // 服务端判 critical 但没到 100%：是紧张，照旧写百分比
        let mut w = window("weekly", "本周", 95.0, None);
        w.severity = Severity::Critical;
        assert_eq!(
            tray_window_row(&w, DisplayMode::Remaining, 0).percent_text,
            "剩 5%"
        );
    }

    // ---------------- 菜单栏的项（AC22、AC27、spec #322） ----------------

    fn agent(a: AgentId) -> UsageSubject {
        UsageSubject::Agent(a)
    }

    #[test]
    fn effective_items_default_is_listed_in_page_order() {
        let settings = UsageSettings::default();
        assert_eq!(effective_items(&settings, &[]), Vec::<UsageSubject>::new());
        assert_eq!(
            effective_items(&settings, &[agent(AgentId::Codex)]),
            vec![agent(AgentId::Codex)]
        );
        assert_eq!(
            effective_items(
                &settings,
                &[agent(AgentId::Codex), agent(AgentId::ClaudeCode)]
            ),
            vec![agent(AgentId::ClaudeCode), agent(AgentId::Codex)]
        );
        // 默认关着菜单栏显示（AC22 的另一半在 store 测试里覆盖设置整体默认值）
        assert!(!settings.menu_bar_enabled);
    }

    #[test]
    fn effective_items_uses_chosen_set_in_page_order_at_most_two() {
        let settings = UsageSettings {
            items: Some(vec![
                agent(AgentId::Codex),
                UsageSubject::Provider("gone".into()),
                agent(AgentId::ClaudeCode),
            ]),
            ..Default::default()
        };
        // 先后按页面顺序（不按存的顺序）；不在页面上的提供商不画
        assert_eq!(
            effective_items(&settings, &[agent(AgentId::Codex)]),
            vec![agent(AgentId::ClaudeCode), agent(AgentId::Codex)]
        );
        let none = UsageSettings {
            items: Some(vec![]),
            ..Default::default()
        };
        assert!(effective_items(&none, &[agent(AgentId::Codex)]).is_empty());
        assert_eq!(MAX_MENU_BAR_ITEMS, 2);
    }

    #[test]
    fn view_items_follow_page_order_and_menu_bar_order() {
        let now = 10_000;
        let r = |a| Some(at(a, now - 60, vec![window("weekly", "本周", 10.0, None)]));
        // 状态里先 Codex 后 Claude：视图仍按页面顺序
        let state = UsageState {
            providers: Vec::new(),
            agents: vec![
                agent_usage(AgentId::Codex, UsageStatus::Ok, r(AgentId::Codex)),
                agent_usage(AgentId::ClaudeCode, UsageStatus::Ok, r(AgentId::ClaudeCode)),
            ],
        };
        let settings = UsageSettings {
            items: Some(vec![agent(AgentId::Codex), agent(AgentId::ClaudeCode)]),
            ..Default::default()
        };
        let v = usage_view(&state, &settings, PowerState::default(), now);
        let rows: Vec<_> = v
            .items
            .iter()
            .map(|i| {
                (
                    i.key.key(),
                    i.kind,
                    i.name.clone(),
                    i.brand.clone(),
                    i.in_menu_bar,
                )
            })
            .collect();
        assert_eq!(
            rows,
            vec![
                (
                    "agent:claude-code".to_string(),
                    UsageItemKind::Agent,
                    "Claude".to_string(),
                    "claude-code".to_string(),
                    true
                ),
                (
                    "agent:codex".to_string(),
                    UsageItemKind::Agent,
                    "Codex".to_string(),
                    "codex".to_string(),
                    true
                ),
            ]
        );
        let order: Vec<_> = v.menu_bar.segments.iter().map(|s| s.key.key()).collect();
        assert_eq!(order, vec!["agent:claude-code", "agent:codex"]);

        // 只选了 Codex：Claude 在页面上、不进菜单栏
        let only_codex = UsageSettings {
            items: Some(vec![agent(AgentId::Codex)]),
            ..Default::default()
        };
        let v = usage_view(&state, &only_codex, PowerState::default(), now);
        let in_menu_bar: Vec<_> = v.items.iter().map(|i| i.in_menu_bar).collect();
        assert_eq!(in_menu_bar, vec![false, true]);
        assert_eq!(v.menu_bar.segments.len(), 1);
        let json = serde_json::to_value(&v).unwrap();
        assert_eq!(json["items"][1]["key"], "agent:codex");
        assert_eq!(json["items"][1]["kind"], "agent");
        assert_eq!(json["items"][0]["group"], "agent");
        assert_eq!(json["items"][1]["group"], "agent");
        assert_eq!(json["items"][1]["inMenuBar"], true);
        assert_eq!(json["items"][1]["problem"], serde_json::Value::Null);
        assert_eq!(json["items"][1]["windows"][0]["level"], "great");
        assert_eq!(json["menuBar"]["segments"][0]["key"], "agent:codex");
        assert_eq!(json["menuBar"]["segments"][0]["brand"], "codex");
        assert_eq!(json["signedIn"][0], "agent:claude-code");
        assert_eq!(json["settings"]["items"][0], "agent:codex");
    }
    fn menu_bar_on() -> UsageSettings {
        UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        }
    }

    /// 命令行没登录、手上的读数却是命令行的（旧的 get_usage）：不画旧数（没认出账号就不归这一块），
    /// 不进菜单栏默认名单
    #[test]
    fn view_not_signed_in_with_cli_reading_is_not_listed() {
        let now = 100_000;
        let v = signed_in_view(UsageStatus::NotSignedIn, None, now);
        assert!(v.signed_in.is_empty());
        assert_eq!(
            v.items.len(),
            1,
            "装了 Claude Code、没登录：出块给登录键（#608）"
        );
        assert!(v.items[0].windows.is_empty());
    }

    /// 命令行没登录、走 API Key、没装：都不进菜单栏的默认名单（没有数可显示）；以前登录过、现在没装的进（写「—」）
    #[test]
    fn menu_bar_default_skips_claude_without_any_source() {
        let segments = |status: UsageStatus| {
            let state = UsageState {
                providers: Vec::new(),
                agents: vec![agent_usage(AgentId::ClaudeCode, status, None)],
            };
            menu_bar_view(&state, &menu_bar_on(), PowerState::default(), 0).segments
        };
        assert!(segments(UsageStatus::NotSignedIn).is_empty());
        assert!(segments(UsageStatus::Failing {
            reason: FailReason::UsesApi
        })
        .is_empty());
        assert!(segments(UsageStatus::NotInstalled {
            signed_before: false
        })
        .is_empty());
        let before = segments(UsageStatus::NotInstalled {
            signed_before: true,
        });
        assert_eq!(before.len(), 1);
        assert_eq!(before[0].lines, vec!["—".to_string()]);
    }
    // ---------------- 登录 Claude Code（票 #208 的「连接 Claude 用量」，#608 改） ----------------

    use crate::usage::connect::{ConnectFailure, ConnectState, FailureKind};

    const WHICH: &str = "会用浏览器里当前登录的 claude.ai 账号，登录这台电脑上的 Claude Code";
    const NOT_SIGNED_IN: &str = "Claude Code 没有登录，登录后可以看到实时用量和重置时间";

    fn claude_only(status: UsageStatus, reading: Option<Reading>, desktop_app: bool) -> UsageState {
        UsageState {
            providers: Vec::new(),
            agents: vec![
                AgentUsage {
                    desktop_app,
                    ..agent_usage(AgentId::ClaudeCode, status, reading)
                },
                agent_usage(AgentId::Codex, UsageStatus::NotSignedIn, None),
            ],
        }
    }

    fn connect_view(state: &UsageState, connect: &ConnectState, now: i64) -> UsageView {
        prior_view(state, connect, None, now)
    }

    fn prior_view(
        state: &UsageState,
        connect: &ConnectState,
        prior: Option<&LastAccount>,
        now: i64,
    ) -> UsageView {
        usage_view_with(
            state,
            &UsageSettings::default(),
            PowerState::default(),
            now,
            connect,
            prior,
        )
    }

    fn last(org: &str, user: &str, email: Option<&str>) -> LastAccount {
        LastAccount {
            keys: vec![AccountKey::new(org, Some(user))],
            email: email.map(str::to_owned),
        }
    }

    /// #687：给键时知道上次登录的账号，说明后面接一句「上次登录的是 邮箱」，用量页与托盘都有；
    /// 不知道（或只认得指纹、没有邮箱）就照旧；取首轮用量时不接（调度多半已认出新账号）
    #[test]
    fn connect_offer_names_the_last_account() {
        let now = 100_000;
        let mut state = claude_only(UsageStatus::NotSignedIn, None, false);
        state.agents[0].last_account = Some(last("o", "u", Some("old@example.com")));
        let t = &connect_view(&state, &ConnectState::Idle, now).items[0];
        assert_eq!(
            t.hint.as_deref(),
            Some(
                "会用浏览器里当前登录的 claude.ai 账号，登录这台电脑上的 Claude Code。上次登录的是 old@example.com"
            )
        );
        assert_eq!(
            t.brief_hint.as_deref(),
            Some("会用浏览器里当前登录的 claude.ai 账号。上次登录的是 old@example.com")
        );
        // 走 API Key 时同样
        let mut api = state.clone();
        api.agents[0].status = UsageStatus::Failing {
            reason: FailReason::UsesApi,
        };
        assert!(connect_view(&api, &ConnectState::Idle, now).items[0]
            .hint
            .as_deref()
            .is_some_and(|h| h.ends_with("上次登录的是 old@example.com")));
        let finishing = &connect_view(&state, &ConnectState::Finishing, now).items[0];
        assert_eq!(finishing.hint.as_deref(), Some(WHICH));
        assert_eq!(
            finishing.brief_hint.as_deref(),
            Some("会用浏览器里当前登录的 claude.ai 账号")
        );
        for unknown in [None, Some(last("o", "u", None))] {
            let mut s = state.clone();
            s.agents[0].last_account = unknown;
            let t = &connect_view(&s, &ConnectState::Idle, now).items[0];
            assert_eq!(t.hint.as_deref(), Some(WHICH));
            assert_eq!(
                t.brief_hint.as_deref(),
                Some("会用浏览器里当前登录的 claude.ai 账号")
            );
        }
        // 等授权、失败时没有说明
        let waiting = &connect_view(&state, &ConnectState::Waiting { reopen: false }, now).items[0];
        assert_eq!(
            (waiting.hint.as_ref(), waiting.brief_hint.as_ref()),
            (None, None)
        );
    }

    /// 刚登上、认出了新账号的一份状态（有读数）
    fn just_signed(email: Option<&str>, key: AccountKey, now: i64) -> UsageState {
        let mut state = claude_only(
            UsageStatus::Ok,
            Some(at(
                AgentId::ClaudeCode,
                now - 30,
                vec![window("session", "5 小时", 13.0, Some(now + 3600))],
            )),
            false,
        );
        state.agents[0].account = Some(CardAccount {
            key,
            email: email.map(str::to_owned),
            origin: Source::GetUsage,
        });
        state
    }

    /// #687：登上后和点之前的上次账号比（按指纹，不按邮箱字面）——同一个账号、第一次登录照旧「已登录为」；
    /// 换了账号明说，并加重
    #[test]
    fn connect_signed_in_tells_a_switched_account() {
        let now = 100_000;
        let signed = ConnectState::SignedIn;
        let state = just_signed(
            Some("new@example.com"),
            AccountKey::new("o", Some("u-new")),
            now,
        );
        let note = |prior: Option<&LastAccount>| {
            let t = prior_view(&state, &signed, prior, now).items[0].clone();
            (t.note.unwrap_or_default(), t.switched)
        };
        // 第一次登录（从没认出过账号）：不算换账号
        assert_eq!(note(None), ("已登录为 new@example.com".into(), false));
        // 同一个账号：照旧；上次的邮箱字面不同（大小写）也只看指纹
        let same = last("o", "u-new", Some("NEW@example.com"));
        assert_eq!(
            note(Some(&same)),
            ("已登录为 new@example.com".into(), false)
        );
        // 换了账号
        let old = last("o", "u-old", Some("old@example.com"));
        assert_eq!(
            note(Some(&old)),
            (
                "这次登录的是 new@example.com，和上次的 old@example.com 不同".into(),
                true
            )
        );
        // 上次的邮箱不知道，或和新邮箱字面相同（同一个邮箱、另一个组织）：只说和上次的账号不同
        let no_email = last("o", "u-old", None);
        let other_org = LastAccount {
            keys: vec![AccountKey::new("o2", Some("u-new"))],
            email: Some("new@example.com".into()),
        };
        for prior in [&no_email, &other_org] {
            assert_eq!(
                note(Some(prior)),
                (
                    "这次登录的是 new@example.com，和上次登录的账号不同".into(),
                    true
                )
            );
        }
        // 登录前 oauthAccount 是别的账号的旧记录：上次那份按邮箱算、这次按账号 UUID 算，指纹对不上，同一个组织、
        // 邮箱相同（只差大小写）照样是同一个账号，不误报
        let by_email = LastAccount {
            keys: vec![AccountKey::new("o", Some("New@Example.com"))],
            email: Some("New@Example.com".into()),
        };
        assert_eq!(
            note(Some(&by_email)),
            ("已登录为 new@example.com".into(), false)
        );
        // 这次的邮箱不知道：换了账号照样说
        let unnamed = just_signed(None, AccountKey::new("o", Some("u-new")), now);
        let t = &prior_view(&unnamed, &signed, Some(&old), now).items[0];
        assert_eq!(t.note.as_deref(), Some("这次登录的账号和上次登录的不同"));
        assert!(t.switched);
        assert_eq!(
            prior_view(&unnamed, &signed, Some(&same), now).items[0].note,
            None,
            "同一个账号、没有邮箱：同以前，不写"
        );
        // 没在「刚登上」：不比
        let idle = &prior_view(&state, &ConnectState::Idle, Some(&old), now).items[0];
        assert_eq!((idle.note.as_ref(), idle.switched), (None, false));
    }

    /// 换了账号比「还没有读数」之类的原因要紧：先写它、不给「再试一次」；看过（回到 Idle）之后再写原因
    #[test]
    fn connect_switched_comes_before_other_reasons() {
        let now = 100_000;
        let mut pending = just_signed(
            Some("new@example.com"),
            AccountKey::new("o", Some("u-new")),
            now,
        );
        pending.agents[0].reading = None;
        let old = last("o", "u-old", Some("old@example.com"));
        let t = &prior_view(&pending, &ConnectState::SignedIn, Some(&old), now).items[0];
        assert!(t.switched);
        assert!(t
            .note
            .as_deref()
            .is_some_and(|n| n.starts_with("这次登录的是")));
        assert!(!t.retry);
        let same = last("o", "u-new", Some("new@example.com"));
        assert_eq!(
            prior_view(&pending, &ConnectState::SignedIn, Some(&same), now).items[0]
                .note
                .as_deref(),
            Some("还没有读数"),
            "同一个账号：同以前，原因在前"
        );
        assert_eq!(
            connect_view(&pending, &ConnectState::Idle, now).items[0]
                .note
                .as_deref(),
            Some("还没有读数")
        );
    }

    /// 上次账号的邮箱只在内存里：状态发给界面、存盘时都不带它
    #[test]
    fn last_account_is_never_serialized() {
        let mut state = claude_only(UsageStatus::NotSignedIn, None, false);
        state.agents[0].last_account = Some(last("o", "u", Some("old-secret@example.com")));
        let json = serde_json::to_string(&state).unwrap();
        assert!(!json.contains("old-secret"), "{json}");
        assert!(!json.contains("lastAccount"), "{json}");
        let back: UsageState = serde_json::from_str(&json).unwrap();
        assert_eq!(back.agents[0].last_account, None);
    }

    /// #608 画板 1（A1）：装了 Claude Code、没登录——不论装没装桌面应用都出块，一句 + 登录键，下一行说会用哪个账号
    /// 登录哪里；不调淡；菜单栏的默认名单不列（没有数可显示）
    #[test]
    fn connect_not_signed_in_offers_the_key_with_which_account() {
        let now = 100_000;
        for desktop_app in [false, true] {
            let state = claude_only(UsageStatus::NotSignedIn, None, desktop_app);
            let v = connect_view(&state, &ConnectState::Idle, now);
            assert_eq!(v.items.len(), 1);
            let t = &v.items[0];
            assert_eq!(t.key, UsageSubject::Agent(AgentId::ClaudeCode));
            assert_eq!(t.note.as_deref(), Some(NOT_SIGNED_IN));
            assert_eq!(t.hint.as_deref(), Some(WHICH));
            // 托盘里的短句（#618）：后半句由句子右端的键说
            assert_eq!(t.brief.as_deref(), Some("Claude Code 没有登录"));
            assert_eq!(t.connect, Some(ConnectAction::Offer));
            assert!(!t.retry);
            assert!(!t.dim);
            assert_eq!(t.install_url, None);
            assert!(v.signed_in.is_empty(), "没有数：不进菜单栏的默认名单");
            assert!(v.menu_bar.segments.is_empty());
        }
    }

    /// #608 画板 3（C1）：从没登录过、也没装 Claude Code——装了桌面应用才出块，说没找到 + 安装方法 + 再试一次，
    /// 不给登录键；桌面应用也没装就不出块
    #[test]
    fn connect_never_installed_says_how_to_install_only_with_desktop_app() {
        let now = 100_000;
        let never = UsageStatus::NotInstalled {
            signed_before: false,
        };
        let v = connect_view(
            &claude_only(never.clone(), None, true),
            &ConnectState::Idle,
            now,
        );
        let t = &v.items[0];
        assert_eq!(t.note.as_deref(), Some("没找到 Claude Code"));
        assert_eq!(t.install_url.as_deref(), Some(MANUAL_INSTALL_URL));
        assert_eq!(t.connect, None);
        assert_eq!(t.hint, None);
        assert!(t.retry);
        assert!(v.signed_in.is_empty());
        assert!(
            connect_view(&claude_only(never, None, false), &ConnectState::Idle, now)
                .items
                .is_empty()
        );
    }

    /// Claude Code 太旧（#686）：不认账号、不取数，原因写在终端里怎么更新；不说没登录、不给登录键，
    /// 给「再试一次」（更新完点它当场重新挑程序再认）
    #[test]
    fn connect_outdated_says_how_to_update() {
        let state = claude_only(
            UsageStatus::Failing {
                reason: FailReason::Outdated,
            },
            None,
            false,
        );
        let v = connect_view(&state, &ConnectState::Idle, 0);
        let t = &v.items[0];
        assert_eq!(
            t.note.as_deref(),
            Some("Claude Code 版本太旧：在终端里运行 claude update 更新后再试")
        );
        assert_eq!(t.connect, None);
        assert_eq!(t.hint, None);
        assert_eq!(t.brief, None);
        assert!(t.retry);
    }

    /// 需要重新登录（#606 画板 5B）：原因写在终端里怎么重新登录；不给登录键，给「再试一次」
    #[test]
    fn connect_auth_required_says_where_to_sign_in() {
        let state = claude_only(
            UsageStatus::Failing {
                reason: FailReason::AuthRequired,
            },
            None,
            false,
        );
        let t = &connect_view(&state, &ConnectState::Idle, 0).items[0];
        assert_eq!(
            t.note.as_deref(),
            Some("Claude Code 的登录过期了：在终端里运行 claude auth login 重新登录")
        );
        assert_eq!(t.connect, None);
        assert_eq!(t.hint, None);
        assert!(t.retry);
    }

    /// 命令行正常、取不到新数、Codex：没有登录键
    #[test]
    fn connect_not_offered_when_cli_works_or_for_codex() {
        let now = 100_000;
        let ok = claude_only(
            UsageStatus::Ok,
            Some(at(
                AgentId::ClaudeCode,
                now,
                vec![window("session", "5 小时", 7.0, None)],
            )),
            true,
        );
        assert_eq!(
            connect_view(&ok, &ConnectState::Idle, now).items[0].connect,
            None
        );
        let timeout = claude_only(
            UsageStatus::Failing {
                reason: FailReason::Timeout,
            },
            None,
            true,
        );
        let t = &connect_view(&timeout, &ConnectState::Idle, now).items[0];
        assert_eq!(t.connect, None, "没有回应：再试一次，不是登录");
        assert!(t.retry);
        let codex = UsageState {
            providers: Vec::new(),
            agents: vec![agent_usage(
                AgentId::Codex,
                UsageStatus::NotInstalled {
                    signed_before: true,
                },
                None,
            )],
        };
        let t = &connect_view(&codex, &ConnectState::Idle, now).items[0];
        assert_eq!(t.connect, None);
        assert_eq!(t.install_url, None, "安装方法只给 Claude");
        assert!(t.retry, "Codex 没找到照旧给再试一次");
    }

    /// 等授权：这一行换成「在浏览器里登录并点授权」，不带说明行；取首轮用量：句子留着、说明行留着，键原位忙碌
    #[test]
    fn connect_in_flight_states() {
        let now = 100_000;
        let state = claude_only(UsageStatus::NotSignedIn, None, false);
        let waiting = &connect_view(&state, &ConnectState::Waiting { reopen: true }, now).items[0];
        assert_eq!(waiting.note.as_deref(), Some("在浏览器里登录并点授权"));
        assert_eq!(
            waiting.connect,
            Some(ConnectAction::Waiting { reopen: true })
        );
        assert_eq!(waiting.hint, None);
        assert!(!waiting.retry);
        let finishing = &connect_view(&state, &ConnectState::Finishing, now).items[0];
        assert_eq!(finishing.connect, Some(ConnectAction::Finishing));
        assert_eq!(finishing.note.as_deref(), Some(NOT_SIGNED_IN));
        assert_eq!(finishing.hint.as_deref(), Some(WHICH));
        assert!(!finishing.retry);
    }

    /// 失败：原因 + 出口（技术原文、安装方法、再试一次）；不带说明行。无法访问 Claude 的服务器：「!」详情是系统原文
    /// 再补一句 PAC 的说明，不另起一行 VPN 的句子（#208 评论 10-07）
    #[test]
    fn connect_failed_shows_reason_and_ways_out() {
        let now = 100_000;
        let state = claude_only(UsageStatus::NotSignedIn, None, false);
        let pac = "VPN 用自动代理（PAC）时 Sophia 无法读取代理设置，可以换成让所有程序都走代理的模式（常叫增强模式、TUN 或虚拟网卡）";
        let failed = ConnectState::Failed(ConnectFailure {
            kind: FailureKind::LoginNetwork,
            detail: Some("Login failed: connect ECONNREFUSED 127.0.0.1:443".into()),
        });
        let t = &connect_view(&state, &failed, now).items[0];
        assert_eq!(
            t.note.as_deref(),
            Some("登录失败 · 无法访问 Claude 的服务器 · 检查网络或 VPN 后再试")
        );
        assert_eq!(
            t.connect,
            Some(ConnectAction::Failed {
                detail: Some(format!(
                    "Login failed: connect ECONNREFUSED 127.0.0.1:443\n\n{pac}"
                )),
                manual_install: None,
            })
        );
        assert_eq!(t.hint, None);
        // 没有原文的网络失败：详情只有 PAC 那一句
        let bare = ConnectState::Failed(ConnectFailure {
            kind: FailureKind::LoginNetwork,
            detail: None,
        });
        assert_eq!(
            connect_view(&state, &bare, now).items[0].connect,
            Some(ConnectAction::Failed {
                detail: Some(pac.into()),
                manual_install: None,
            })
        );
        let denied = ConnectState::Failed(ConnectFailure {
            kind: FailureKind::LoginDenied,
            detail: None,
        });
        let t = &connect_view(&state, &denied, now).items[0];
        assert_eq!(t.note.as_deref(), Some("登录失败 · 浏览器里取消了授权"));
        assert_eq!(
            t.connect,
            Some(ConnectAction::Failed {
                detail: None,
                manual_install: None,
            })
        );
        // 版本太旧：句后「安装方法 ↗」（官方页也讲更新）
        let outdated = ConnectState::Failed(ConnectFailure {
            kind: FailureKind::LoginOutdated,
            detail: Some("error: unknown command 'auth'".into()),
        });
        assert_eq!(
            connect_view(&state, &outdated, now).items[0].connect,
            Some(ConnectAction::Failed {
                detail: Some("error: unknown command 'auth'".into()),
                manual_install: Some(MANUAL_INSTALL_URL.into()),
            })
        );
    }

    /// 走 API Key 时的失败、等授权与没登录一样：同一颗键、同样的出口
    #[test]
    fn connect_uses_api_follows_the_same_flow() {
        let now = 100_000;
        let state = claude_only(
            UsageStatus::Failing {
                reason: FailReason::UsesApi,
            },
            None,
            false,
        );
        let waiting = &connect_view(&state, &ConnectState::Waiting { reopen: false }, now).items[0];
        assert_eq!(
            waiting.connect,
            Some(ConnectAction::Waiting { reopen: false })
        );
        let finishing = &connect_view(&state, &ConnectState::Finishing, now).items[0];
        assert_eq!(
            finishing.note.as_deref(),
            Some("Claude Code 用的是 API Key 或第三方服务，用订阅账号登录后可以看到订阅额度")
        );
    }

    /// #608 画板 7（B1）：刚登上——读数照画，原因行的位置写「已登录为 邮箱」，不调淡；有别的原因（还没有读数）照写原因；
    /// 命令行没说邮箱就不写；回到 Idle（离开用量页、托盘收起）就不再写
    #[test]
    fn connect_signed_in_says_which_account() {
        let now = 100_000;
        let mut state = claude_only(
            UsageStatus::Ok,
            Some(at(
                AgentId::ClaudeCode,
                now - 30,
                vec![window("session", "5 小时", 13.0, Some(now + 3600))],
            )),
            false,
        );
        state.agents[0].account = Some(CardAccount {
            key: AccountKey::new("org-a", Some("u")),
            email: Some("zheng@example.com".into()),
            origin: Source::GetUsage,
        });
        let t = &connect_view(&state, &ConnectState::SignedIn, now).items[0];
        assert_eq!(t.note.as_deref(), Some("已登录为 zheng@example.com"));
        assert_eq!(t.connect, None);
        assert!(!t.dim);
        assert!(!t.retry);
        assert_eq!(t.windows.len(), 1);
        assert_eq!(
            connect_view(&state, &ConnectState::Idle, now).items[0].note,
            None
        );
        let mut pending = state.clone();
        pending.agents[0].reading = None;
        assert_eq!(
            connect_view(&pending, &ConnectState::SignedIn, now).items[0]
                .note
                .as_deref(),
            Some("还没有读数")
        );
        let mut no_email = state;
        no_email.agents[0].account.as_mut().unwrap().email = None;
        assert_eq!(
            connect_view(&no_email, &ConnectState::SignedIn, now).items[0].note,
            None
        );
    }

    /// 失败之后用户自己在终端里登录好了：命令行正常，失败那一句不再出
    #[test]
    fn connect_failure_is_dropped_once_cli_works() {
        let now = 100_000;
        let ok = claude_only(
            UsageStatus::Ok,
            Some(at(
                AgentId::ClaudeCode,
                now,
                vec![window("session", "5 小时", 7.0, None)],
            )),
            true,
        );
        let failed = ConnectState::Failed(ConnectFailure {
            kind: FailureKind::LoginTimeout,
            detail: None,
        });
        let t = &connect_view(&ok, &failed, now).items[0];
        assert_eq!(t.connect, None);
        assert_eq!(t.note, None);
    }

    /// 前端拿到的形状：`connect` 按 `kind` 分
    #[test]
    fn connect_action_serializes_with_kind() {
        assert_eq!(
            serde_json::to_value(ConnectAction::Waiting { reopen: false }).unwrap(),
            serde_json::json!({"kind": "waiting", "reopen": false})
        );
        assert_eq!(
            serde_json::to_value(ConnectAction::Failed {
                detail: None,
                manual_install: Some("https://code.claude.com/docs/en/setup".into()),
            })
            .unwrap(),
            serde_json::json!({"kind": "failed", "detail": null, "manualInstall": "https://code.claude.com/docs/en/setup"})
        );
        assert_eq!(
            serde_json::to_value(ConnectAction::Finishing).unwrap(),
            serde_json::json!({"kind": "finishing"})
        );
    }
    // ---------------- 模型提供商的编程套餐额度（#325） ----------------

    fn plan_window(
        minutes: u32,
        used_percent: f64,
        used: Option<f64>,
        limit: Option<f64>,
    ) -> PlanWindow {
        let (key, kind) = crate::usage::parse::duration_key_and_kind(minutes);
        PlanWindow {
            window: Window {
                key,
                kind,
                used_percent,
                resets_at: None,
                window_minutes: Some(minutes),
                severity: Severity::Normal,
                active: false,
            },
            used,
            limit,
        }
    }

    fn provider(id: &str, name: &str, brand: &str, observed_at: Option<i64>) -> ProviderUsage {
        ProviderUsage {
            id: id.into(),
            name: name.into(),
            brand: brand.into(),
            reading: observed_at.map(|observed_at| crate::usage::ProviderReading {
                observed_at,
                balance: None,
                windows: vec![
                    plan_window(300, 12.0, Some(1200.0), Some(5000.0)),
                    plan_window(10080, 40.0, None, None),
                ],
            }),
            problem: None,
            rate_limited_until: None,
            attempted_at: observed_at,
            no_plan_quota: false,
        }
    }

    fn with_providers(providers: Vec<ProviderUsage>, now: i64) -> UsageState {
        UsageState {
            agents: vec![agent_usage(
                AgentId::Codex,
                UsageStatus::Ok,
                Some(at(
                    AgentId::Codex,
                    now - 60,
                    vec![window("weekly", "本周", 10.0, None)],
                )),
            )],
            providers,
        }
    }

    /// 提供商排在 agent 之后、按提供商列表的顺序；名字是列表里的名称，标志是预设 id（没有预设为空串），
    /// 分组是提供商；读到过「没有套餐额度」的不出现
    #[test]
    fn provider_items_follow_agents_in_list_order() {
        let now = 100_000;
        let state = with_providers(
            vec![
                provider("kimi-2", "Kimi 公司", "kimi", Some(now - 60)),
                ProviderUsage {
                    no_plan_quota: true,
                    ..provider("payg", "按量", "minimax", None)
                },
                provider("my-glm", "My GLM", "", Some(now - 120)),
            ],
            now,
        );
        let v = usage_view(
            &state,
            &UsageSettings::default(),
            PowerState::default(),
            now,
        );
        let rows: Vec<_> = v
            .items
            .iter()
            .map(|i| {
                (
                    i.key.key(),
                    i.kind,
                    i.group,
                    i.name.clone(),
                    i.brand.clone(),
                )
            })
            .collect();
        assert_eq!(
            rows,
            vec![
                (
                    "agent:codex".to_string(),
                    UsageItemKind::Agent,
                    UsageItemKind::Agent,
                    "Codex".to_string(),
                    "codex".to_string()
                ),
                (
                    "provider:kimi-2".to_string(),
                    UsageItemKind::Provider,
                    UsageItemKind::Provider,
                    "Kimi 公司".to_string(),
                    "kimi".to_string()
                ),
                (
                    "provider:my-glm".to_string(),
                    UsageItemKind::Provider,
                    UsageItemKind::Provider,
                    "My GLM".to_string(),
                    String::new()
                ),
            ]
        );
        assert_eq!(
            page_order(&state),
            vec![
                agent(AgentId::ClaudeCode),
                agent(AgentId::Codex),
                UsageSubject::Provider("kimi-2".into()),
                UsageSubject::Provider("my-glm".into()),
            ]
        );
        // 有读数的提供商算「有用量来源」：没配过菜单栏时进默认名单（agent 在前，最多 2 项）
        assert_eq!(
            v.signed_in,
            vec![
                agent(AgentId::Codex),
                UsageSubject::Provider("kimi-2".into()),
                UsageSubject::Provider("my-glm".into()),
            ]
        );
        let segments: Vec<_> = v.menu_bar.segments.iter().map(|s| s.key.key()).collect();
        assert_eq!(segments, vec!["agent:codex", "provider:kimi-2"]);
        assert_eq!(v.menu_bar.segments[1].brand, "kimi");
        // 取不到标志时画名字的首字母（#326，同用量页的卡头）：段上带这一项的名字
        let names: Vec<_> = v
            .menu_bar
            .segments
            .iter()
            .map(|s| s.name.as_str())
            .collect();
        assert_eq!(names, vec!["Codex", "Kimi 公司"]);
    }

    /// 还没读到、第一次就读失败的提供商也出现（2026-10-09 产品负责人）：没有窗口行，原因写在 `note`，
    /// 能再试的给「再试一次」；它们不进菜单栏的默认名单（进了也只是空段）
    #[test]
    fn unread_and_first_failure_providers_still_listed() {
        let now = 100_000;
        let state = with_providers(
            vec![
                provider("fresh", "新加的", "kimi", None),
                ProviderUsage {
                    problem: Some(UsageProblem {
                        kind: UsageProblemKind::Network,
                        detail: None,
                    }),
                    attempted_at: Some(now - 30),
                    ..provider("down", "连不上", "", None)
                },
            ],
            now,
        );
        let v = usage_view(
            &state,
            &UsageSettings::default(),
            PowerState::default(),
            now,
        );
        let items: Vec<_> = v
            .items
            .iter()
            .filter(|i| i.kind == UsageItemKind::Provider)
            .map(|i| (i.key.key(), i.windows.is_empty(), i.note.clone(), i.retry))
            .collect();
        assert_eq!(
            items,
            vec![
                (
                    "provider:fresh".to_string(),
                    true,
                    Some(crate::t!("usage.tray.noReading")),
                    false
                ),
                (
                    "provider:down".to_string(),
                    true,
                    Some(crate::t!("usage.provider.network")),
                    true
                ),
            ]
        );
        assert!(
            v.signed_in
                .iter()
                .all(|s| !matches!(s, UsageSubject::Provider(_))),
            "没读到过额度的不进默认名单"
        );
    }

    /// 窗口行带具体数目的小字（只有厂商给了已用与上限时）；块头写多久前读到
    #[test]
    fn provider_item_windows_and_amounts() {
        let now = 100_000;
        let state = with_providers(vec![provider("kimi", "Kimi", "kimi", Some(now - 180))], now);
        let v = usage_view(
            &state,
            &UsageSettings::default(),
            PowerState::default(),
            now,
        );
        let kimi = v
            .items
            .iter()
            .find(|i| i.kind == UsageItemKind::Provider)
            .unwrap();
        assert_eq!(kimi.updated_text.as_deref(), Some("3 分钟前更新"));
        assert_eq!(kimi.windows.len(), 2);
        assert_eq!(kimi.windows[0].label, "5 小时");
        // 推入页按这一项的窗口列选项（#353）：窗口行带上它的键，与设置里记的主 / 第二窗口同一种键
        let (session_key, _) = crate::usage::parse::duration_key_and_kind(300);
        assert_eq!(kimi.windows[0].key, session_key);
        assert_eq!(kimi.windows[0].percent_text, "剩 88%");
        assert_eq!(
            kimi.windows[0].amount_text.as_deref(),
            Some("1,200 / 5,000 次")
        );
        assert_eq!(kimi.windows[1].amount_text, None);
        assert_eq!(kimi.note, None);
        assert_eq!(kimi.problem, None);
        assert!(!kimi.retry);
        assert!(kimi.connect.is_none());
        let json = serde_json::to_value(&v).unwrap();
        assert_eq!(json["items"][1]["kind"], "provider");
        assert_eq!(json["items"][1]["group"], "provider");
        assert_eq!(
            json["items"][1]["windows"][0]["amountText"],
            "1,200 / 5,000 次"
        );
    }

    fn balance_provider(id: &str, name: &str, observed_at: i64, balance: Balance) -> ProviderUsage {
        ProviderUsage {
            reading: Some(crate::usage::ProviderReading {
                observed_at,
                windows: Vec::new(),
                balance: Some(balance),
            }),
            ..provider(id, name, "deepseek", Some(observed_at))
        }
    }

    fn cny(total: f64, granted: Option<f64>, topped_up: Option<f64>, available: bool) -> Balance {
        Balance {
            currency: "CNY".into(),
            total,
            granted,
            topped_up,
            available,
        }
    }

    /// 余额（#351）：按量付费的提供商是一项余额（没有窗口行），位置按提供商列表；金额不受「剩余 ｜ 已用」影响，
    /// 有明细才写一行明细；菜单栏那一段写金额
    #[test]
    fn balance_item_shows_amount_and_detail() {
        let now = 100_000;
        let state = with_providers(
            vec![
                provider("kimi", "Kimi", "kimi", Some(now - 60)),
                balance_provider(
                    "ds",
                    "DeepSeek",
                    now - 300,
                    cny(1234.5, Some(10.0), Some(1224.5), true),
                ),
            ],
            now,
        );
        let settings = UsageSettings {
            menu_bar_enabled: true,
            items: Some(vec![UsageSubject::Provider("ds".into())]),
            ..Default::default()
        };
        for mode in [DisplayMode::Remaining, DisplayMode::Used] {
            let v = usage_view(
                &state,
                &UsageSettings {
                    display_mode: mode,
                    ..settings.clone()
                },
                PowerState::default(),
                now,
            );
            let keys: Vec<_> = v.items.iter().map(|i| i.key.key()).collect();
            assert_eq!(keys, vec!["agent:codex", "provider:kimi", "provider:ds"]);
            let ds = &v.items[2];
            assert!(ds.windows.is_empty());
            assert_eq!(ds.updated_text.as_deref(), Some("5 分钟前更新"));
            assert_eq!(
                ds.balance,
                Some(BalanceView {
                    label: "余额".into(),
                    amount_text: "¥1,234.50".into(),
                    reading_text: "¥1,234.50".into(),
                    detail_text: Some("赠送 ¥10.00 · 充值 ¥1,224.50".into()),
                    level: QuotaLevel::Great,
                })
            );
            assert_eq!(v.items[1].balance, None, "套餐项没有余额");
            assert_eq!(v.menu_bar.segments[0].lines, vec!["¥1,234.50"]);
        }
        let json = serde_json::to_value(usage_view(&state, &settings, PowerState::default(), now))
            .unwrap();
        assert_eq!(json["items"][2]["balance"]["amountText"], "¥1,234.50");
        assert_eq!(json["items"][2]["balance"]["level"], "great");
    }

    /// 余额的档位：服务端说不可用或余额为 0 → 用尽；其余算充足，不设紧张线。没有明细不写明细行；
    /// 美元写 $，别的币种写代码
    #[test]
    fn balance_level_and_currencies() {
        let view = |b: Balance| {
            let now = 100_000;
            let state = with_providers(vec![balance_provider("p", "P", now, b)], now);
            usage_view(
                &state,
                &UsageSettings::default(),
                PowerState::default(),
                now,
            )
            .items
            .remove(1)
            .balance
            .unwrap()
        };
        let empty = view(cny(0.0, None, None, true));
        assert_eq!(empty.level, QuotaLevel::Out);
        // 用尽：用量页与托盘写「已用尽」，菜单栏照旧写金额（DESIGN「余额」，2026-10-09）
        assert_eq!(
            (empty.reading_text.as_str(), empty.amount_text.as_str()),
            ("已用尽", "¥0.00")
        );
        assert_eq!(view(cny(5.0, None, None, false)).level, QuotaLevel::Out);
        let low = view(cny(0.01, None, None, true));
        assert_eq!(
            (low.level, low.amount_text.as_str()),
            (QuotaLevel::Great, "¥0.01")
        );
        assert_eq!(low.detail_text, None);
        let usd = view(Balance {
            currency: "USD".into(),
            ..cny(2.0, None, None, true)
        });
        assert_eq!(usd.amount_text, "$2.00");
        let eur = view(Balance {
            currency: "EUR".into(),
            ..cny(2.0, None, None, true)
        });
        assert_eq!(eur.amount_text, "EUR 2.00");
        let owed = view(cny(-3.0, None, None, true));
        assert_eq!(
            (owed.amount_text.as_str(), owed.level),
            ("-¥3.00", QuotaLevel::Out)
        );
        // 用尽同样写金额（菜单栏单色，不另画）
        let now = 100_000;
        let state = with_providers(
            vec![balance_provider("p", "P", now, cny(0.0, None, None, true))],
            now,
        );
        let settings = UsageSettings {
            menu_bar_enabled: true,
            items: Some(vec![UsageSubject::Provider("p".into())]),
            ..Default::default()
        };
        assert_eq!(
            menu_bar_view(&state, &settings, PowerState::default(), now).segments[0].lines,
            vec!["¥0.00"]
        );
    }

    #[test]
    fn amount_numbers_group_thousands() {
        assert_eq!(amount_number(0.0), "0");
        assert_eq!(amount_number(999.0), "999");
        assert_eq!(amount_number(1000.0), "1,000");
        assert_eq!(amount_number(1_234_567.0), "1,234,567");
        assert_eq!(amount_number(1234.5), "1,234.5");
        assert_eq!(amount_number(12.04), "12");
    }

    /// 没读到新数：上一次的读数照画、按过期规则变淡；原因句由后端算好，类别与原文在 `problem`；
    /// 只有连不上、别的才给「再试一次」
    #[test]
    fn provider_problems_keep_last_reading_with_reason() {
        let now = 100_000;
        let cases = [
            (
                UsageProblemKind::InvalidKey,
                None,
                "API Key 无效，到模型提供商里换一个",
                false,
            ),
            (UsageProblemKind::PlanExpired, None, "套餐已过期", false),
            (
                UsageProblemKind::Network,
                None,
                "网络不通，无法读取额度",
                true,
            ),
            (
                UsageProblemKind::Other,
                None,
                "无法识别返回的额度数据",
                true,
            ),
            (
                UsageProblemKind::RateLimited,
                Some(now + 290),
                "被限流，约 5 分钟后再试",
                false,
            ),
            (
                UsageProblemKind::RateLimited,
                None,
                "被限流，稍后再试",
                false,
            ),
        ];
        for (kind, until, note, retry) in cases {
            let mut p = provider("kimi", "Kimi", "kimi", Some(now - 7200));
            p.problem = Some(UsageProblem {
                kind,
                detail: Some("GET https://api.kimi.com/coding/v1/usages → 401 · direct".into()),
            });
            p.rate_limited_until = until;
            let v = usage_view(
                &with_providers(vec![p], now),
                &UsageSettings::default(),
                PowerState::default(),
                now,
            );
            let item = v
                .items
                .iter()
                .find(|i| i.kind == UsageItemKind::Provider)
                .unwrap();
            assert_eq!(item.note.as_deref(), Some(note), "{kind:?}");
            assert_eq!(item.retry, retry, "{kind:?}");
            assert_eq!(item.problem.as_ref().unwrap().kind, kind);
            assert!(item
                .problem
                .as_ref()
                .unwrap()
                .detail
                .as_deref()
                .unwrap()
                .contains("401"));
            assert_eq!(item.windows.len(), 2, "上一次的读数照画");
            assert!(item.stale, "两小时前的读数按自动档算过期");
        }
        let json = serde_json::to_value(UsageProblemKind::InvalidKey).unwrap();
        assert_eq!(json, "invalidKey");
    }

    /// 删掉一个提供商（状态里没有它了）：用量视图、菜单栏里都没有它，哪怕设置里还选着
    #[test]
    fn removed_provider_disappears_from_view_and_menu_bar() {
        let now = 100_000;
        let settings = UsageSettings {
            menu_bar_enabled: true,
            items: Some(vec![
                UsageSubject::Provider("kimi".into()),
                UsageSubject::Provider("glm".into()),
            ]),
            ..Default::default()
        };
        let both = with_providers(
            vec![
                provider("kimi", "Kimi", "kimi", Some(now - 60)),
                provider("glm", "GLM", "zhipu", Some(now - 60)),
            ],
            now,
        );
        let v = usage_view(&both, &settings, PowerState::default(), now);
        assert_eq!(v.menu_bar.segments.len(), 2);
        let one = with_providers(vec![provider("glm", "GLM", "zhipu", Some(now - 60))], now);
        let v = usage_view(&one, &settings, PowerState::default(), now);
        assert!(v
            .items
            .iter()
            .all(|i| i.key != UsageSubject::Provider("kimi".into())));
        assert!(v
            .signed_in
            .iter()
            .all(|s| s != &UsageSubject::Provider("kimi".into())));
        let keys: Vec<_> = v.menu_bar.segments.iter().map(|s| s.key.key()).collect();
        assert_eq!(keys, vec!["provider:glm"]);
        let real = menu_bar_view(&one, &settings, PowerState::default(), now);
        assert_eq!(real.segments.len(), 1);
        // 主窗口没选过：取第一个窗口（5 小时，已用 12%）
        assert_eq!(real.segments[0].lines, vec!["88%".to_string()]);
    }

    /// 删掉的提供商从「选进菜单栏的项」与显示方式里一起拿掉，agent 与别的提供商不动
    #[test]
    fn retain_providers_drops_removed_ones_from_settings() {
        let mut settings = UsageSettings {
            items: Some(vec![
                agent(AgentId::Codex),
                UsageSubject::Provider("kimi".into()),
            ]),
            ..Default::default()
        };
        settings.per_item.insert(
            UsageSubject::Provider("kimi".into()),
            AgentDisplay::default(),
        );
        settings.per_item.insert(
            UsageSubject::Provider("glm".into()),
            AgentDisplay::default(),
        );
        settings
            .per_item
            .insert(agent(AgentId::Codex), AgentDisplay::default());
        assert!(!settings.retain_providers(|_| true));
        assert!(settings.retain_providers(|id| id == "glm"));
        assert_eq!(settings.items, Some(vec![agent(AgentId::Codex)]));
        assert_eq!(
            settings.per_item.keys().cloned().collect::<Vec<_>>(),
            vec![agent(AgentId::Codex), UsageSubject::Provider("glm".into())]
        );
        assert!(!settings.retain_providers(|id| id == "glm"));
    }
}
