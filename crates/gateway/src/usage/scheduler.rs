//! 用量调度循环（T7，spec R5 R6 R7 R13）：每个 agent 一条取法链、每个认得出编程套餐的模型提供商一条
//! 额度接口（#325），按 core 的
//! `usage::schedule::decide` 决定这次跑谁、下次什么时候醒；跑完把结果记进 [`Tracker`]，
//! 通过 [`Host`] 交出新的 `UsageState`，并把上一次的读数存盘。
//!
//! 分两层：
//! - [`Tracker`] 是同步的状态机（读数、状态、各取法上次尝试时刻、限流截止与连续次数），
//!   不做 IO，单测直接喂结果；
//! - [`run`] 是异步循环：收命令、按 `wake_at` 睡、屏幕睡着时停。取数和时钟 / 系统状态
//!   都经 [`Fetcher`] / [`Host`] 注入，测试用假的，桌面层（src-tauri）给真的。
//!
//! 睡眠检测：循环每次最多睡 [`CHECK_EVERY`]，醒来比较单调时钟与墙上时钟走过的时间——整机睡眠时
//! 单调时钟停走（macOS 上 tokio 的计时器也跟着停），墙上时钟多走一大截就是刚睡醒（[`woke_from_sleep`]）。
//! 屏幕睡着时不取数，醒来补一次（R6）。只有菜单栏显示开着、刷新不是「关」时才这样轮询；
//! 否则循环只等命令，闲着时不醒（R13）。

use super::identity::{self, Cli, Identity, OauthAccount};
use super::last_account::last_account;
use super::plan::{PlanEntry, PlanFetch};
use super::watched::{self, Watched};
use super::{claude, codex, Account, FetchError};
use futures_util::future::BoxFuture;
use sophia_core::usage::schedule::{
    decide, rate_limited_until, AgentSchedule, ScheduleInput, SourceSchedule, Trigger,
};
use sophia_core::usage::{
    AccountKey, AgentId, AgentUsage, CardAccount, FailReason, ParseFailure, ProviderReading,
    ProviderRecord, ProviderUsage, Reading, Refresh, ScheduleMemo, Source, SourceMemo,
    UsageProblem, UsageProblemKind, UsageSettings, UsageState, UsageStatus, UsageSubject,
};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};

/// 后台轮询的最长睡眠：到点、屏幕醒来、整机睡醒最迟这么久能发现
pub const CHECK_EVERY: Duration = Duration::from_secs(60);

/// 墙上时钟比单调时钟多走了这么多，就认为中间整机睡过一觉
const SLEEP_GAP: Duration = Duration::from_secs(30);

/// 一轮里最多连着决策几次：链上后一条取法要等前一条跑完才知道要不要跑（Codex 会话记录 → app-server）
const MAX_PASSES: usize = 3;

/// 这一段时间里单调时钟走了 `mono`、墙上时钟走了 `wall`：墙上时钟多出 [`SLEEP_GAP`] 以上，
/// 就是中间整机睡过一觉
pub fn woke_from_sleep(mono: Duration, wall: Duration) -> bool {
    wall.saturating_sub(mono) > SLEEP_GAP
}

/// 命令行回过「没有订阅额度」之后，隔这么久重新判断一次（#606「没有终点状态」）；
/// 换了账号、手动刷新、点「再试一次」当场就重新判断
pub const RECHECK_AFTER: i64 = 6 * 3600;

/// 后台每隔这么久重新认一次 Claude 命令行的账号（起一次 `claude auth status`），只在这段时间里用过 Claude Code
/// 时（#607）；打开托盘或用量页、手动刷新、改设置、登录文件变了时当场认，取数前后各认一次（见 [`Loop::step`]）
pub const IDENTIFY_EVERY: i64 = 10 * 60;

/// 菜单栏关着时，托盘或用量页这么久之内打开过就当作可能还开着：盯着的文件变了照样跟上（#607）
const OPENED_LINGER: i64 = 30 * 60;

/// 每个 agent 最多记这么多份读数（各账号一份），多了丢最旧的
const MAX_READINGS: usize = 8;

/// 每个 agent 的取法链（spec 第 2 节，#608 改）：Claude 只问命令行的 `get_usage`（不读桌面应用的记录）；
/// Codex 先读本机会话记录，不够新再起 `app-server`
pub fn chain(agent: AgentId) -> &'static [Source] {
    match agent {
        AgentId::ClaudeCode => &[Source::GetUsage],
        AgentId::Codex => &[Source::Rollout, Source::AppServer],
    }
}

/// 一次取数的结果：`Ok(None)` 是「会话记录里没有额度记录」，不算失败，交给链上下一条
pub type Outcome = Result<Option<Reading>, FetchError>;

/// 命令行对某个账号回过「没有订阅额度」、在什么时刻：只对这个账号成立，过了 [`RECHECK_AFTER`] 重新判断
#[derive(Debug, Clone)]
struct NoPlanMark {
    key: AccountKey,
    at: i64,
}

impl NoPlanMark {
    fn holds(&self, key: &AccountKey, now: i64) -> bool {
        self.key == *key && now - self.at < RECHECK_AFTER
    }
}

#[derive(Debug, Clone)]
struct SourceTrack {
    source: Source,
    last_attempt: Option<i64>,
    rate_limited_until: Option<i64>,
}

#[derive(Debug, Clone)]
struct AgentTrack {
    /// 命令行此刻用的是什么、哪个账号；还没认过（或第一次就没认成）是 None
    cli: Option<Cli>,
    /// 上一次认账号的时刻（不论认没认成）
    identified_at: Option<i64>,
    /// 各账号的读数，一个账号一份，都带账号指纹
    readings: Vec<Reading>,
    /// 命令行这条来源最近一次取数的状态
    status: UsageStatus,
    attempted_at: Option<i64>,
    sources: Vec<SourceTrack>,
    /// 连续被限流（没给时间）的次数，取到一次新数清零（R7）
    rate_limit_streak: u32,
    /// 命令行对这个账号回过「没有订阅额度」：换了账号、手动刷新、过了 [`RECHECK_AFTER`] 都重新判断（#606）
    no_plan: Option<NoPlanMark>,
    /// 命令行对这个账号回过「需要重新登录」：Sophia 不替用户登录，也不隔几个小时自己再试（后台再起 `claude -p`
    /// 会去碰凭据）；等账号变了、登录或凭据文件变了（#607）、点「再试一次」、重启时再试
    auth_expired: Option<AccountKey>,
    /// 回过「程序不认这个请求」（旧版 Claude Code 没有 `get_usage`）：后台不再起进程，状态一直写原因；
    /// 重启、账号变化、手动刷新后重新尝试。不存盘
    unsupported: bool,
    /// 这个 agent 的桌面应用装着（只 Claude 看，决定没装命令行时出不出块，见 `AgentUsage::desktop_app`）
    desktop_app: bool,
    /// 上次起进程取数之后没被用过（#607）：后台不再起进程。每轮后台决策前由 [`Loop::step`] 现看
    idle: bool,
    /// 最近一次认出的订阅账号（#687）：登出、改走 API 后照留，是「上次登录的账号」。只在内存里
    last_signed: Option<Identity>,
    /// 账号文件里留下的登录记录（Claude 的 `oauthAccount`，#687）：内存里没有上次的账号时用它。只在内存里
    last_sign_in: Option<OauthAccount>,
}

impl AgentTrack {
    /// 命令行认出的订阅账号
    fn identity(&self) -> Option<&Identity> {
        match &self.cli {
            Some(Cli::Signed(id)) => Some(id),
            _ => None,
        }
    }

    /// 当前账号回过「没有订阅额度」、还没到重新判断的时候
    fn no_plan_holds(&self, id: &Identity, now: i64) -> bool {
        self.no_plan.as_ref().is_some_and(|m| m.holds(&id.key, now))
    }

    /// 命令行这一侧此刻挡着：版本太旧，或对当前账号回过没有额度（还没到重新判断的时候）/ 登录过期
    fn cli_blocked(&self, now: i64) -> bool {
        let Some(id) = self.identity() else {
            return true;
        };
        self.unsupported
            || self.no_plan_holds(id, now)
            || self.auth_expired.as_ref() == Some(&id.key)
    }

    /// 当前账号的那份读数
    fn cli_reading(&self) -> Option<&Reading> {
        let id = self.identity()?;
        self.readings
            .iter()
            .find(|r| r.account.as_ref() == Some(&id.key))
    }

    /// 放进一份读数：同一个账号只留一份，只在不比手上旧时换（会话记录可能比 app-server 读到的还旧；换上时保留
    /// 上一次 app-server 读到的模型限定窗口）。返回换没换
    fn put(&mut self, mut reading: Reading) -> bool {
        let slot = self
            .readings
            .iter()
            .position(|r| r.account == reading.account);
        if let Some(i) = slot {
            let old = &self.readings[i];
            if reading.observed_at < old.observed_at {
                return false;
            }
            if reading.source == Source::Rollout {
                let kept: Vec<_> = old
                    .windows
                    .iter()
                    .filter(|w| {
                        w.key.starts_with("model:")
                            && !reading.windows.iter().any(|n| n.key == w.key)
                    })
                    .cloned()
                    .collect();
                reading.windows.extend(kept);
            }
            if self.readings[i] == reading {
                return false;
            }
            self.readings[i] = reading;
        } else {
            self.readings.push(reading);
            if self.readings.len() > MAX_READINGS {
                if let Some(oldest) = self
                    .readings
                    .iter()
                    .enumerate()
                    .min_by_key(|(_, r)| r.observed_at)
                    .map(|(i, _)| i)
                {
                    self.readings.remove(oldest);
                }
            }
        }
        true
    }

    /// 命令行这一侧给界面的状态：没装、没登录、走 API 优先于上一次取数的状态
    fn cli_status(&self, agent: AgentId, now: i64) -> UsageStatus {
        let failing = |reason| UsageStatus::Failing { reason };
        match &self.cli {
            None => self.status.clone(),
            Some(Cli::NotInstalled { signed_before }) => UsageStatus::NotInstalled {
                signed_before: *signed_before,
            },
            Some(Cli::NotSignedIn) => UsageStatus::NotSignedIn,
            Some(Cli::Api) => failing(FailReason::UsesApi),
            Some(Cli::Outdated) => failing(FailReason::Outdated),
            Some(Cli::Signed(id)) => {
                match (self.no_plan_holds(id, now), agent) {
                    // Claude：认出的是订阅账号，`get_usage` 却说没有额度——命令行没用上订阅（ClaudeBar 的说法）
                    (true, AgentId::ClaudeCode) => failing(FailReason::CliNotOnPlan),
                    (true, AgentId::Codex) => UsageStatus::NoPlanLimits,
                    (false, _) => self.status.clone(),
                }
            }
        }
    }
}

/// 一个模型提供商的调度状态（#325）。名单、名称、预设与指纹每轮从 [`Fetcher::providers`] 重读；
/// 指纹变了（换了密钥或地址）整个作废重来
#[derive(Debug, Clone)]
struct ProviderTrack {
    entry: PlanEntry,
    reading: Option<ProviderReading>,
    problem: Option<UsageProblem>,
    last_attempt: Option<i64>,
    rate_limited_until: Option<i64>,
    /// 连续被限流（没给时间）的次数，取到一次新数清零
    rate_limit_streak: u32,
    /// 用这个指纹读到过「没有套餐额度」：不再请求，直到指纹变了
    no_plan_quota: bool,
}

impl ProviderTrack {
    /// 新的一家；存盘的记录指纹对得上才接着用
    fn new(entry: PlanEntry, restored: Option<ProviderRecord>) -> Self {
        let r = restored.filter(|r| r.fingerprint == entry.fingerprint);
        Self {
            entry,
            reading: r.as_ref().and_then(|r| r.reading.clone()),
            problem: None,
            last_attempt: r.as_ref().and_then(|r| r.last_attempt),
            rate_limited_until: r.as_ref().and_then(|r| r.rate_limited_until),
            rate_limit_streak: r.as_ref().map_or(0, |r| r.rate_limit_streak),
            no_plan_quota: r.as_ref().is_some_and(|r| r.no_plan_quota),
        }
    }

    fn record(&self) -> ProviderRecord {
        ProviderRecord {
            provider: self.entry.id.clone(),
            fingerprint: self.entry.fingerprint.clone(),
            reading: self.reading.clone(),
            last_attempt: self.last_attempt,
            rate_limited_until: self.rate_limited_until,
            rate_limit_streak: self.rate_limit_streak,
            no_plan_quota: self.no_plan_quota,
        }
    }
}

/// 调度的内存状态。只在调度循环里改，交出去的是 [`Tracker::state`] 的快照
#[derive(Debug, Clone)]
pub struct Tracker {
    agents: BTreeMap<AgentId, AgentTrack>,
    /// 认得出编程套餐的提供商，按提供商列表的顺序
    providers: Vec<ProviderTrack>,
    /// 上次存盘的提供商记录：第一次读到名单时按 id 与指纹接上，之后就不再用
    restored_providers: Option<Vec<ProviderRecord>>,
}

impl Tracker {
    /// `restored` 是上次存盘的读数（R13）：各账号的都留着，没有账号指纹的（#606 之前存的）作废；旧版存的 Claude
    /// 桌面应用读数读盘时就丢了（#608，见 `Store::load_usage_readings`）。
    /// `memo` 是上次存盘的调度记忆：各取法的上次尝试、限流截止与连续被限流次数，重启后接着算最短间隔与退避
    pub fn new(restored: Vec<Reading>, memo: ScheduleMemo) -> Self {
        let mut agents = BTreeMap::new();
        for agent in AgentId::ALL {
            let mut readings: Vec<Reading> = restored
                .iter()
                .filter(|r| r.agent == agent && r.account.is_some())
                .cloned()
                .collect();
            readings.sort_by_key(|r| std::cmp::Reverse(r.observed_at));
            readings.truncate(MAX_READINGS);
            agents.insert(
                agent,
                AgentTrack {
                    cli: None,
                    identified_at: None,
                    readings,
                    status: UsageStatus::Ok,
                    attempted_at: None,
                    sources: chain(agent)
                        .iter()
                        .map(|&source| {
                            let m = memo
                                .sources
                                .iter()
                                .find(|m| m.agent == agent && m.source == source);
                            SourceTrack {
                                source,
                                last_attempt: m.and_then(|m| m.last_attempt),
                                rate_limited_until: m.and_then(|m| m.rate_limited_until),
                            }
                        })
                        .collect(),
                    rate_limit_streak: memo.rate_limit_streaks.get(&agent).copied().unwrap_or(0),
                    no_plan: None,
                    auth_expired: None,
                    unsupported: false,
                    desktop_app: false,
                    idle: false,
                    last_signed: None,
                    last_sign_in: None,
                },
            );
        }
        Self {
            agents,
            providers: Vec::new(),
            restored_providers: None,
        }
    }

    /// 带上上次存盘的提供商记录（`usage-providers.json`）：第一次 [`Tracker::sync_providers`] 时接上
    pub fn with_providers(mut self, records: Vec<ProviderRecord>) -> Self {
        self.restored_providers = Some(records);
        self
    }

    /// 按此刻的名单重建提供商（#325）：新来的加上，没了的连同读数与记忆一起丢掉，指纹变了的作废重来，
    /// 名称与预设跟着名单改。`entries` 为 None（名单读不出）时什么都不动。返回要不要重新存盘
    pub fn sync_providers(&mut self, entries: Option<Vec<PlanEntry>>) -> bool {
        let Some(entries) = entries else {
            return false;
        };
        let mut restored = self.restored_providers.take().unwrap_or_default();
        let mut old = std::mem::take(&mut self.providers);
        let mut changed = false;
        for entry in entries {
            let track = match old.iter().position(|t| t.entry.id == entry.id) {
                Some(i) => {
                    let mut t = old.remove(i);
                    if t.entry.fingerprint != entry.fingerprint {
                        t = ProviderTrack::new(entry.clone(), None);
                        changed = true;
                    }
                    t.entry = entry;
                    t
                }
                None => {
                    let r = restored
                        .iter()
                        .position(|r| r.provider == entry.id)
                        .map(|i| restored.remove(i));
                    // 存盘的那份换过密钥或地址：作废，文件要重写
                    changed |= r
                        .as_ref()
                        .is_some_and(|r| r.fingerprint != entry.fingerprint);
                    ProviderTrack::new(entry, r)
                }
            };
            self.providers.push(track);
        }
        // 没了的提供商（含存盘里有、名单里已经没有的）：读数与记忆一起清掉
        changed || !old.is_empty() || !restored.is_empty()
    }

    /// 要存盘的提供商记录（`usage-providers.json`）
    pub fn records(&self) -> Vec<ProviderRecord> {
        self.providers.iter().map(ProviderTrack::record).collect()
    }

    /// 喂给 `decide` 的提供商状态：一家一条额度接口；读到过「没有套餐额度」的不跑
    pub fn schedule_providers(&self) -> Vec<AgentSchedule<UsageSubject>> {
        self.providers
            .iter()
            .map(|t| AgentSchedule {
                agent: UsageSubject::Provider(t.entry.id.clone()),
                available: !t.no_plan_quota,
                sources: vec![SourceSchedule {
                    source: Source::PlanQuota,
                    last_attempt: t.last_attempt,
                    rate_limited_until: t.rate_limited_until,
                }],
                next_reset: t.reading.as_ref().and_then(|r| {
                    r.windows
                        .iter()
                        .filter_map(|w| w.window.resets_at)
                        .filter(|&at| at > r.observed_at)
                        .min()
                }),
                last_success_observed_at: t.reading.as_ref().map(|r| r.observed_at),
                idle: false,
                near_out: false,
            })
            .collect()
    }

    /// agent 与提供商合在一起，按项的键决策一次
    pub fn schedule_items(&self, now: i64) -> Vec<AgentSchedule<UsageSubject>> {
        self.schedule_agents(now)
            .into_iter()
            .map(|a| AgentSchedule {
                agent: UsageSubject::Agent(a.agent),
                available: a.available,
                sources: a.sources,
                next_reset: a.next_reset,
                last_success_observed_at: a.last_success_observed_at,
                idle: a.idle,
                near_out: a.near_out,
            })
            .chain(self.schedule_providers())
            .collect()
    }

    /// 记下一次读提供商额度的结果：读到了（窗口或余额）换上新数、清掉限流；没有额度可读就丢掉读数、不再请求；
    /// 其余照旧留着上一次的读数、记下原因。名单里已经没有这一家时什么都不做
    pub fn record_provider(&mut self, id: &str, at: i64, outcome: PlanFetch) {
        let Some(t) = self.providers.iter_mut().find(|t| t.entry.id == id) else {
            return;
        };
        t.last_attempt = Some(at);
        match outcome {
            PlanFetch::Windows(windows) => {
                t.reading = Some(ProviderReading {
                    observed_at: at,
                    windows,
                    balance: None,
                });
                t.problem = None;
                t.rate_limited_until = None;
                t.rate_limit_streak = 0;
                t.no_plan_quota = false;
            }
            PlanFetch::Balance(balance) => {
                t.reading = Some(ProviderReading {
                    observed_at: at,
                    windows: Vec::new(),
                    balance: Some(balance),
                });
                t.problem = None;
                t.rate_limited_until = None;
                t.rate_limit_streak = 0;
                t.no_plan_quota = false;
            }
            PlanFetch::NoPlanQuota => {
                t.reading = None;
                t.problem = None;
                t.no_plan_quota = true;
            }
            PlanFetch::RateLimited { until, detail } => {
                t.rate_limit_streak = t.rate_limit_streak.saturating_add(1);
                t.rate_limited_until = Some(rate_limited_until(at, until, t.rate_limit_streak));
                t.problem = Some(UsageProblem {
                    kind: UsageProblemKind::RateLimited,
                    detail: Some(detail).filter(|d| !d.is_empty()),
                });
            }
            PlanFetch::Failed { kind, detail } => {
                t.problem = Some(UsageProblem {
                    kind,
                    detail: Some(detail).filter(|d| !d.is_empty()),
                });
            }
        }
    }

    /// 要存盘的调度记忆
    pub fn memo(&self) -> ScheduleMemo {
        ScheduleMemo {
            sources: self
                .agents
                .iter()
                .flat_map(|(&agent, t)| {
                    t.sources.iter().map(move |s| SourceMemo {
                        agent,
                        source: s.source,
                        last_attempt: s.last_attempt,
                        rate_limited_until: s.rate_limited_until,
                    })
                })
                .collect(),
            rate_limit_streaks: self
                .agents
                .iter()
                .filter(|(_, t)| t.rate_limit_streak > 0)
                .map(|(&agent, t)| (agent, t.rate_limit_streak))
                .collect(),
        }
    }

    fn track(&mut self, agent: AgentId) -> &mut AgentTrack {
        self.agents
            .get_mut(&agent)
            .expect("AgentId::ALL 里的每个 agent 都建过")
    }

    /// 命令行此刻认出的账号（只有订阅账号才有）
    pub fn identity(&self, agent: AgentId) -> Option<&Identity> {
        self.agents.get(&agent)?.identity()
    }

    /// 上一次认账号的时刻
    pub fn identified_at(&self, agent: AgentId) -> Option<i64> {
        self.agents.get(&agent)?.identified_at
    }

    /// 上一次认出的结果；还没认过为 None
    pub fn cli(&self, agent: AgentId) -> Option<&Cli> {
        self.agents.get(&agent)?.cli.as_ref()
    }

    /// 记下这一次认账号的结果（#606）。登录状态或账号一变，上一个账号的「没有订阅额度」「版本可能太旧」
    /// 「需要重新登录」作废，命令行的状态从头算（R5）。没认成（超时、起不来）时手上的账号照旧，
    /// 第一次就没认成才说原因
    pub fn set_cli(&mut self, agent: AgentId, cli: Result<Cli, FetchError>, at: i64) {
        let t = self.track(agent);
        t.identified_at = Some(at);
        let cli = match cli {
            Ok(cli) => cli,
            Err(e) => {
                if t.cli.is_none() {
                    t.status = UsageStatus::Failing {
                        reason: e.fail_reason(),
                    };
                }
                return;
            }
        };
        let key = |c: &Cli| match c {
            Cli::Signed(id) => Some(id.key.clone()),
            _ => None,
        };
        let switched = match &t.cli {
            None => true,
            Some(old) => {
                std::mem::discriminant(old) != std::mem::discriminant(&cli) || key(old) != key(&cli)
            }
        };
        if switched {
            // 登录了、换了账号（不是刚启动第一次认）：新账号当场取，不等上一个账号的最短间隔（#607）
            if t.cli.is_some() && key(&cli).is_some() {
                for s in t.sources.iter_mut().filter(|s| s.source.hits_server()) {
                    s.last_attempt = None;
                }
            }
            t.unsupported = false;
            t.no_plan = None;
            t.auth_expired = None;
            t.status = UsageStatus::Ok;
        }
        if let Cli::Signed(id) = &cli {
            t.last_signed = Some(id.clone());
        }
        t.cli = Some(cli);
    }

    /// 记下账号文件里留下的登录记录（#687，见 [`Fetcher::last_sign_in`]）
    pub fn set_last_sign_in(&mut self, agent: AgentId, record: Option<OauthAccount>) {
        self.track(agent).last_sign_in = record;
    }

    /// 登录或凭据文件变了（#607）：当前账号的「需要重新登录」「没有订阅额度」作废，再试一次
    /// （同一个账号在终端里重新登录过）。「版本可能太旧」不因此重试
    pub fn credentials_changed(&mut self, agent: AgentId) {
        let t = self.track(agent);
        t.no_plan = None;
        t.auth_expired = None;
    }

    /// 打服务端的取法上次尝试的时刻（Claude 的 `get_usage`、Codex 的 `app-server`）
    pub fn server_attempted_at(&self, agent: AgentId) -> Option<i64> {
        self.agents
            .get(&agent)?
            .sources
            .iter()
            .filter(|s| s.source.hits_server())
            .filter_map(|s| s.last_attempt)
            .max()
    }

    /// 记下上次起进程取数之后这个 agent 用没用过（#607）
    pub fn set_idle(&mut self, agent: AgentId, idle: bool) {
        self.track(agent).idle = idle;
    }

    /// 记下桌面应用装没装（每轮与账号一起看，不起进程）
    pub fn set_desktop_app(&mut self, agent: AgentId, installed: bool) {
        self.track(agent).desktop_app = installed;
    }

    /// 手动刷新、点「再试一次」：「版本可能太旧」「没有订阅额度」「需要重新登录」的判断作废，再试一次
    /// （用户多半刚更新了 Claude Code、刚登录过）。`only` 为 None 时是全部 agent
    pub fn retry_blocked(&mut self, only: Option<AgentId>) {
        for (&agent, t) in self.agents.iter_mut() {
            if only.is_none_or(|a| a == agent) {
                t.unsupported = false;
                t.no_plan = None;
                t.auth_expired = None;
            }
        }
    }

    /// 喂给 `decide` 的各 agent 状态：要认出订阅账号、又没被挡着才跑。
    /// 重置时刻与「最近一次成功」看当前账号的那份
    pub fn schedule_agents(&self, now: i64) -> Vec<AgentSchedule> {
        self.agents
            .iter()
            .map(|(&agent, t)| {
                let sources: Vec<_> = if t.cli_blocked(now) {
                    Vec::new()
                } else {
                    t.sources
                        .iter()
                        .map(|s| SourceSchedule {
                            source: s.source,
                            last_attempt: s.last_attempt,
                            rate_limited_until: s.rate_limited_until,
                        })
                        .collect()
                };
                let cli = t.cli_reading();
                AgentSchedule {
                    agent,
                    available: !sources.is_empty(),
                    sources,
                    // 只算这次读数之后的重置：已经被它覆盖过的过去时刻不挡住后面真正要追的
                    next_reset: cli.and_then(|r| {
                        r.windows
                            .iter()
                            .filter_map(|w| w.resets_at)
                            .filter(|&at| at > r.observed_at)
                            .min()
                    }),
                    last_success_observed_at: cli.map(|r| r.observed_at),
                    idle: t.idle,
                    // 快用完时问得勤些（#607）：只 Claude（Codex 的 app-server 本来就 5 分钟）
                    near_out: agent == AgentId::ClaudeCode && cli.is_some_and(|r| r.near_out(now)),
                }
            })
            .collect()
    }

    /// 记下一次取数的结果；要存的读数变了返回 true（调用方据此存盘）。
    /// 读数记在当前认出的账号名下（没认出订阅账号就丢掉）
    pub fn record(&mut self, agent: AgentId, source: Source, at: i64, outcome: Outcome) -> bool {
        let t = self.track(agent);
        t.attempted_at = Some(at);
        if let Some(s) = t.sources.iter_mut().find(|s| s.source == source) {
            s.last_attempt = Some(at);
        }
        let key = t.identity().map(|id| id.key.clone());
        match outcome {
            Ok(Some(mut reading)) => {
                let Some(id) = t.identity().cloned() else {
                    return false;
                };
                // 会话记录里早于这份登录的额度记录可能是换账号之前的，不算这个账号的
                if source == Source::Rollout && id.since.is_some_and(|s| reading.observed_at < s) {
                    return false;
                }
                reading.account = Some(id.key.clone());
                // 服务端这一侧取到新数：限流解除、连续次数清零。读本机文件的（会话记录）不打服务端，不算
                if !source.reads_local_file() {
                    t.rate_limit_streak = 0;
                    for s in t
                        .sources
                        .iter_mut()
                        .filter(|s| !s.source.reads_local_file())
                    {
                        s.rate_limited_until = None;
                    }
                }
                t.no_plan = None;
                t.auth_expired = None;
                // 会话记录可能比手上的读数还旧：旧的不换，状态也不因此变成正常
                let older = t
                    .cli_reading()
                    .is_some_and(|held| reading.observed_at < held.observed_at);
                if !older {
                    t.status = UsageStatus::Ok;
                }
                t.put(reading)
            }
            Ok(None) => false,
            // 认出过订阅账号才会去取，所以是以前登录过的
            Err(FetchError::NotInstalled) => {
                t.cli = Some(Cli::NotInstalled {
                    signed_before: true,
                });
                false
            }
            Err(FetchError::NotSignedIn) => {
                t.cli = Some(Cli::NotSignedIn);
                false
            }
            // 确定没有订阅额度：只对这个账号成立，清掉这个账号的读数（#606）
            Err(FetchError::Failed(ParseFailure::NoPlanLimits)) => {
                let Some(key) = key else {
                    return false;
                };
                let before = t.readings.len();
                t.readings.retain(|r| r.account.as_ref() != Some(&key));
                t.no_plan = Some(NoPlanMark { key, at });
                t.readings.len() != before
            }
            // 登录过期：留着旧读数，说去哪里重新登录；等账号变了、点「再试一次」、重启再试
            Err(FetchError::Failed(ParseFailure::AuthRequired)) => {
                if let Some(key) = key {
                    t.auth_expired = Some(key);
                }
                t.status = UsageStatus::Failing {
                    reason: FailReason::AuthRequired,
                };
                false
            }
            Err(FetchError::Failed(ParseFailure::RateLimited { until })) => {
                t.rate_limit_streak = t.rate_limit_streak.saturating_add(1);
                let until = rate_limited_until(at, until, t.rate_limit_streak);
                if let Some(s) = t.sources.iter_mut().find(|s| s.source == source) {
                    s.rate_limited_until = Some(until);
                }
                t.status = UsageStatus::RateLimited { until };
                false
            }
            // 暂时的失败（超时、起不来、回复认不出）：同一个账号的旧读数照留、标出时间
            Err(e) => {
                t.unsupported = matches!(e, FetchError::Failed(ParseFailure::Unsupported));
                t.status = UsageStatus::Failing {
                    reason: e.fail_reason(),
                };
                false
            }
        }
    }

    /// 给界面的快照（#606 按账号显示）：命令行认出的订阅账号一块，读数是这个账号的那份；
    /// 没认出时一块只写原因（没装、没登录、走 API）
    pub fn state(&self, now: i64) -> UsageState {
        let mut agents = Vec::new();
        for (&agent, t) in &self.agents {
            let account = t.identity().map(|id| CardAccount {
                key: id.key.clone(),
                email: id.email.clone(),
                origin: match agent {
                    AgentId::ClaudeCode => Source::GetUsage,
                    AgentId::Codex => Source::AppServer,
                },
            });
            agents.push(AgentUsage {
                agent,
                status: t.cli_status(agent, now),
                reading: t.cli_reading().cloned(),
                attempted_at: t.attempted_at,
                desktop_app: t.desktop_app,
                account,
                last_account: last_account(t.last_signed.as_ref(), t.last_sign_in.as_ref()),
            });
        }
        UsageState {
            agents,
            providers: self
                .providers
                .iter()
                .map(|t| ProviderUsage {
                    id: t.entry.id.clone(),
                    name: t.entry.name.clone(),
                    brand: t.entry.brand.clone(),
                    reading: t.reading.clone(),
                    problem: t.problem.clone(),
                    rate_limited_until: t.rate_limited_until.filter(|_| {
                        t.problem
                            .as_ref()
                            .is_some_and(|p| p.kind == UsageProblemKind::RateLimited)
                    }),
                    attempted_at: t.last_attempt,
                    no_plan_quota: t.no_plan_quota,
                })
                .collect(),
        }
    }

    /// 要存盘的读数（R13）：各账号的都存（只带账号指纹）
    pub fn readings(&self) -> Vec<Reading> {
        self.agents
            .values()
            .flat_map(|t| t.readings.iter().cloned())
            .collect()
    }
}

/// 取数的一侧：认账号、跑一条取法。真实实现见 [`RealFetcher`]
pub trait Fetcher: Send + Sync {
    /// 认这个 agent 的命令行此刻用的是什么、哪个账号（#606）：Claude 起一次 `claude auth status`，Codex 读 `auth.json`
    fn identify(&self, agent: AgentId) -> BoxFuture<'_, Result<Cli, FetchError>>;
    /// 账号文件里留下的上次登录（#687：Claude 读 `.claude.json` 的 `oauthAccount`，登出后通常还在）。
    /// 每次认账号后读一次，只读文件。默认没有
    fn last_sign_in(&self, _agent: AgentId) -> Option<OauthAccount> {
        None
    }
    /// 这个 agent 的桌面应用装没装（只看文件，不起进程）；默认没装
    fn desktop_app(&self, _agent: AgentId) -> bool {
        false
    }
    fn fetch(&self, agent: AgentId, source: Source, now: i64) -> BoxFuture<'_, Outcome>;
    /// `at`（Unix 秒）之后这个 agent 用过没有（#607）：没用过，后台就不起进程。默认算用过
    fn used_since(&self, _agent: AgentId, _at: i64) -> BoxFuture<'_, bool> {
        Box::pin(async { true })
    }
    /// 认得出编程套餐、有密钥的提供商，按提供商列表的顺序（#325）；名单读不出为 None（调度保留上一份）。
    /// 每轮调度前读一次，只读文件、不联网。默认没有
    fn providers(&self) -> Option<Vec<PlanEntry>> {
        Some(Vec::new())
    }
    /// 读一家提供商的额度（地址与密钥由实现此刻现读）
    fn fetch_provider(&self, _id: &str, _now: i64) -> BoxFuture<'_, PlanFetch> {
        Box::pin(async {
            PlanFetch::Failed {
                kind: UsageProblemKind::Other,
                detail: String::new(),
            }
        })
    }
}

/// 调度要看的系统状态（R6），由桌面层读
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SystemState {
    pub on_battery: bool,
    /// 低电量模式或发热
    pub constrained: bool,
}

/// 调度循环的宿主：时钟、系统状态、交出结果。桌面层实现它，测试用假的
pub trait Host: Send + Sync {
    /// 墙上时钟，Unix 秒
    fn now(&self) -> i64;
    /// 屏幕是否睡着（轮询时每分钟查一次，要便宜）
    fn display_asleep(&self) -> bool;
    /// 电池、低电量、发热（只在要做调度决定时查）
    fn system(&self) -> SystemState;
    /// 新的状态（和上一次交出的不同时才调）
    fn publish(&self, state: &UsageState);
    /// 读数变了，存盘（R13）
    fn save_readings(&self, readings: &[Reading]);
    /// 每次取数之后存调度记忆（上次尝试、限流），重启后接着用
    fn save_memo(&self, memo: &ScheduleMemo);
    /// 提供商的读数与记忆（`usage-providers.json`）：读过一家、名单变了之后存
    fn save_providers(&self, records: &[ProviderRecord]);
}

/// 发给调度循环的命令
#[derive(Debug)]
pub enum Command {
    /// 刚打开托盘或用量页
    Opened,
    /// 手动刷新；`Some` 只刷这一项
    Refresh(Option<UsageSubject>),
    /// 原因行旁点了「再试一次」：只取这一项，起进程的取法不等最短间隔（限流退避照守）。
    /// 这一轮跑完（或没得跑）就经第二项回话，界面据此收回「正在读取…」
    Retry(UsageSubject, oneshot::Sender<()>),
    /// 用量设置改了
    Settings(UsageSettings),
    /// 模型提供商名单变了（增、删、改地址或密钥）：重读名单，新来的按「刷新」档读一次，删掉的连同读数一起清掉
    Providers,
    /// 盯着的文件变了（#607，桌面层去抖后发）：登录或凭据变了就重新认账号、重新取数
    Changed(Watched),
    Shutdown,
}

/// 调度循环的遥控：桌面层持有，命令发出即返回
#[derive(Debug, Clone)]
pub struct Handle {
    tx: mpsc::UnboundedSender<Command>,
}

impl Handle {
    pub fn channel() -> (Self, mpsc::UnboundedReceiver<Command>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Self { tx }, rx)
    }

    /// 循环已经退出时发不出去，忽略即可
    pub fn send(&self, command: Command) {
        let _ = self.tx.send(command);
    }

    /// 「再试一次」：返回的接收端在这一轮跑完时收到回话；循环已经退出时立即报错（发送端随命令丢了）
    pub fn retry(&self, subject: UsageSubject) -> oneshot::Receiver<()> {
        let (done, rx) = oneshot::channel();
        self.send(Command::Retry(subject, done));
        rx
    }
}

fn is_explicit(trigger: Trigger) -> bool {
    matches!(
        trigger,
        Trigger::Opened | Trigger::Manual | Trigger::Retry | Trigger::SettingsChanged
    )
}

/// 这一轮跑哪些项
#[derive(Debug, Clone, PartialEq)]
enum Scope {
    All,
    One(UsageSubject),
    /// 只跑提供商（名单刚变）
    Providers,
}

impl Scope {
    fn includes(&self, subject: &UsageSubject) -> bool {
        match self {
            Scope::All => true,
            Scope::One(one) => one == subject,
            Scope::Providers => matches!(subject, UsageSubject::Provider(_)),
        }
    }
}

/// 后台要不要自己醒：菜单栏数字开着、刷新不是「关」（R6「什么都不显示时不跑」）
fn runs_in_background(settings: &UsageSettings) -> bool {
    settings.menu_bar_enabled && settings.refresh != Refresh::Off
}

struct Loop<'a> {
    tracker: Tracker,
    settings: UsageSettings,
    last_opened: Option<i64>,
    published: Option<UsageState>,
    fetcher: &'a dyn Fetcher,
    host: &'a dyn Host,
    /// 已经在日志里说过「没用过、后台不问」的 agent（#607）：一段没用过的时间里只说一次
    idle_noted: BTreeSet<AgentId>,
    /// 登录或凭据文件变了、还没重新认过账号的 agent（#607）：下一轮看得见用量时当场认（变的时候没人看、屏幕睡着也不漏）
    login_changed: BTreeSet<AgentId>,
}

impl Loop<'_> {
    fn publish(&mut self) {
        let state = self.tracker.state(self.host.now());
        if self.published.as_ref() != Some(&state) {
            self.host.publish(&state);
            self.published = Some(state);
        }
    }

    /// 认一次账号，记下结果。`step` 是哪一步认的（定时 / 取数前 / 取数后），结果变了时写进日志（#686）
    async fn identify(&mut self, agent: AgentId, step: &str) {
        let cli = self.fetcher.identify(agent).await;
        let at = self.host.now();
        self.login_changed.remove(&agent);
        let before = self.tracker.cli(agent).cloned();
        self.tracker.set_cli(agent, cli, at);
        let after = self.tracker.cli(agent);
        if before.as_ref() != after {
            let other = matches!(
                (&before, after),
                (Some(Cli::Signed(a)), Some(Cli::Signed(b))) if a.key != b.key
            );
            log::info!(
                "usage: {agent:?} identity changed {step}: {} -> {}{}",
                cli_kind(before.as_ref()),
                cli_kind(after),
                if other { " (another account)" } else { "" }
            );
        }
        let record = self.fetcher.last_sign_in(agent);
        self.tracker.set_last_sign_in(agent, record);
    }

    /// 重认账号、重看桌面应用装没装、重读提供商名单（名单变了就存盘）。Codex 只读文件，每轮都认；Claude 要起进程，
    /// 没人看得见用量时（菜单栏关着、没打开托盘或用量页）不认；`immediate`（打开托盘或用量页、手动刷新、改设置）、
    /// 登录文件变过时当场认；否则要这段时间里用过 Claude Code（#607），睡醒时就认，平时隔 [`IDENTIFY_EVERY`] 认一次
    async fn refresh_subjects(&mut self, immediate: bool, woke: bool, visible: bool) {
        for agent in AgentId::ALL {
            let now = self.host.now();
            let due = agent == AgentId::Codex
                || visible
                    && (immediate
                        || self.login_changed.contains(&agent)
                        || match self.tracker.identified_at(agent) {
                            None => true,
                            Some(at) if !woke && now - at < IDENTIFY_EVERY => false,
                            Some(at) => {
                                let used = self.fetcher.used_since(agent, at).await;
                                if !used {
                                    self.note_idle(agent);
                                }
                                used
                            }
                        });
            if due {
                self.identify(agent, "scheduled").await;
            }
            let desktop_app = self.fetcher.desktop_app(agent);
            self.tracker.set_desktop_app(agent, desktop_app);
        }
        if self.tracker.sync_providers(self.fetcher.providers()) {
            self.host.save_providers(&self.tracker.records());
        }
    }

    /// 在日志里说一次：这个 agent 没被用过，后台不起进程（#607 验收「日志里能看出来」）
    fn note_idle(&mut self, agent: AgentId) {
        if self.idle_noted.insert(agent) {
            log::info!("usage: {agent:?} not used since the last check, background spawn skipped");
        }
    }

    /// 后台决策前现看各 agent 上次起进程取数之后用没用过（#607）。有人看着、文件变了时不看（不挡）
    async fn refresh_idle(&mut self, trigger: Trigger) {
        let background = !is_explicit(trigger) && trigger != Trigger::FilesChanged;
        for agent in AgentId::ALL {
            let idle = match self.tracker.server_attempted_at(agent) {
                Some(at) if background => !self.fetcher.used_since(agent, at).await,
                _ => false,
            };
            self.tracker.set_idle(agent, idle);
            if !idle {
                self.idle_noted.remove(&agent);
            }
        }
    }

    /// 喂给 `decide` 的输入
    fn schedule_input(
        &self,
        now: i64,
        trigger: Trigger,
        visible: bool,
        system: SystemState,
    ) -> ScheduleInput<UsageSubject> {
        ScheduleInput {
            now,
            last_opened: self.last_opened,
            refresh: self.settings.refresh,
            on_battery: system.on_battery,
            constrained: system.constrained,
            visible,
            trigger,
            agents: self.tracker.schedule_items(now),
        }
    }

    /// 这一轮有没有人看得见用量：菜单栏数字开着、显式触发；文件变了时托盘或用量页不久前打开过也算
    fn visible(&self, trigger: Trigger) -> bool {
        let recently_opened = || {
            self.last_opened
                .is_some_and(|at| self.host.now() - at < OPENED_LINGER)
        };
        self.settings.menu_bar_enabled
            || is_explicit(trigger)
            || trigger == Trigger::FilesChanged && recently_opened()
    }

    /// 没用过而没起的进程在日志里说一次：同样的输入当作用过再决策一次，多出来的打服务端的取法就是因此没起的
    fn note_skipped_idle(
        &mut self,
        mut input: ScheduleInput<UsageSubject>,
        run: &[(UsageSubject, Source)],
    ) {
        if !input.agents.iter().any(|a| a.idle) {
            return;
        }
        for a in &mut input.agents {
            a.idle = false;
        }
        for (subject, source) in decide(&input).run {
            if let Some(agent) = subject.agent() {
                if source.hits_server() && !run.iter().any(|(s, _)| *s == subject) {
                    self.note_idle(agent);
                }
            }
        }
    }

    /// 一轮：刷新可用性与提供商名单 → 决策 → 跑 → 记结果，链上还有要跑的就再决策一次。返回下次该醒的时刻。
    /// 一轮里每条取法最多跑一次：「再试一次」不等最短间隔，不挡就会在同一轮里连着再起
    async fn step(&mut self, trigger: Trigger, scope: &Scope) -> Option<i64> {
        let step_start = self.host.now();
        let visible = self.visible(trigger);
        self.refresh_subjects(is_explicit(trigger), trigger == Trigger::Woke, visible)
            .await;
        self.publish();
        if visible {
            self.refresh_idle(trigger).await;
        }
        let system = self.host.system();
        let mut wake_at = None;
        let mut ran: Vec<(UsageSubject, Source)> = Vec::new();
        for _ in 0..MAX_PASSES {
            let now = self.host.now();
            let input = self.schedule_input(now, trigger, visible, system);
            let plan = decide(&input);
            self.note_skipped_idle(input, &plan.run);
            wake_at = plan.wake_at;
            let run: Vec<_> = plan
                .run
                .into_iter()
                .filter(|(subject, _)| scope.includes(subject))
                .filter(|pair| !ran.contains(pair))
                .collect();
            if run.is_empty() {
                break;
            }
            for (subject, source) in run {
                ran.push((subject.clone(), source));
                match subject {
                    UsageSubject::Agent(agent) => {
                        // 取数前后各认一次账号（#606，magpie 的 ClaudeCodeMovedOff）：认完已经不是
                        // 订阅账号了就不取；取到一半换了账号，这次的结果丢掉
                        if self
                            .tracker
                            .identified_at(agent)
                            .is_none_or(|at| at < step_start)
                        {
                            self.identify(agent, "before fetch").await;
                        }
                        let before = self.tracker.identity(agent).map(|id| id.key.clone());
                        if before.is_none() {
                            self.publish();
                            continue;
                        }
                        let outcome = self.fetcher.fetch(agent, source, now).await;
                        self.identify(agent, "after fetch").await;
                        if self.tracker.identity(agent).map(|id| &id.key) != before.as_ref() {
                            log::info!("usage: account changed during fetch, result dropped");
                            self.publish();
                            continue;
                        }
                        let at = self.host.now();
                        if self.tracker.record(agent, source, at, outcome) {
                            self.host.save_readings(&self.tracker.readings());
                        }
                        self.host.save_memo(&self.tracker.memo());
                    }
                    UsageSubject::Provider(id) => {
                        let outcome = self.fetcher.fetch_provider(&id, now).await;
                        let at = self.host.now();
                        self.tracker.record_provider(&id, at, outcome);
                        self.host.save_providers(&self.tracker.records());
                    }
                }
                self.publish();
            }
        }
        wake_at
    }
}

/// 调度循环。`restored` 是上次存盘的读数，`memo` 是上次存盘的调度记忆，`providers` 是上次存盘的提供商记录；
/// 启动时先交出读数，再按设置与记忆取一次
pub async fn run(
    mut rx: mpsc::UnboundedReceiver<Command>,
    fetcher: Arc<dyn Fetcher>,
    host: Arc<dyn Host>,
    settings: UsageSettings,
    restored: Vec<Reading>,
    memo: ScheduleMemo,
    providers: Vec<ProviderRecord>,
) {
    let mut lp = Loop {
        tracker: Tracker::new(restored, memo).with_providers(providers),
        settings,
        last_opened: None,
        published: None,
        fetcher: fetcher.as_ref(),
        host: host.as_ref(),
        idle_noted: BTreeSet::new(),
        login_changed: BTreeSet::new(),
    };
    // 第一次交出之前先认账号、读提供商名单：没登录的 agent、别的账号的读数、删掉的提供商不先冒出来再消失
    let visible = lp.settings.menu_bar_enabled;
    lp.refresh_subjects(true, false, visible).await;
    lp.publish();

    let mut pending: Option<(Trigger, Scope)> = Some((Trigger::Tick, Scope::All));
    // 「再试一次」等着的回话：这一轮跑完就回
    let mut reply: Option<oneshot::Sender<()>> = None;
    let mut wake_at: Option<i64> = None;
    let mut display_was_asleep = false;

    loop {
        if let Some((trigger, scope)) = pending.take() {
            // 屏幕睡着时后台一概不取，醒来那一轮当作「唤醒」补一次（R6）
            if !is_explicit(trigger) && host.display_asleep() {
                display_was_asleep = true;
            } else {
                display_was_asleep = false;
                wake_at = lp.step(trigger, &scope).await;
            }
        }
        if let Some(done) = reply.take() {
            // 界面已经不等了（面板关了）也无妨
            let _ = done.send(());
        }

        let background = runs_in_background(&lp.settings);
        let mono_start = tokio::time::Instant::now();
        let wall_start = host.now();
        let command = if background {
            tokio::select! {
                c = rx.recv() => Some(c),
                _ = tokio::time::sleep(CHECK_EVERY) => None,
            }
        } else {
            Some(rx.recv().await)
        };

        match command {
            Some(None) | Some(Some(Command::Shutdown)) => break,
            Some(Some(Command::Opened)) => {
                lp.last_opened = Some(host.now());
                // 托盘先拿到手上的读数（AC23），取数在后面
                lp.publish();
                pending = Some((Trigger::Opened, Scope::All));
            }
            Some(Some(Command::Refresh(None))) => {
                lp.tracker.retry_blocked(None);
                pending = Some((Trigger::Manual, Scope::All));
            }
            Some(Some(Command::Refresh(Some(subject)))) => {
                if let Some(agent) = subject.agent() {
                    lp.tracker.retry_blocked(Some(agent));
                }
                pending = Some((Trigger::Manual, Scope::One(subject)));
            }
            Some(Some(Command::Retry(subject, done))) => {
                if let Some(agent) = subject.agent() {
                    lp.tracker.retry_blocked(Some(agent));
                }
                pending = Some((Trigger::Retry, Scope::One(subject)));
                reply = Some(done);
            }
            Some(Some(Command::Settings(settings))) => {
                lp.settings = settings;
                pending = Some((Trigger::SettingsChanged, Scope::All));
            }
            // 名单变了：按后台的规矩只跑提供商（菜单栏关着、「关」档时只重读名单、交出新状态，不联网）
            Some(Some(Command::Providers)) => {
                pending = Some((Trigger::Tick, Scope::Providers));
            }
            // 文件变了（#607）：登录或凭据变了先作废这个账号的「需要重新登录」「没有订阅额度」，再重新认账号、取数
            Some(Some(Command::Changed(watched))) => {
                let agent = watched.agent();
                lp.tracker.credentials_changed(agent);
                lp.login_changed.insert(agent);
                pending = Some((
                    Trigger::FilesChanged,
                    Scope::One(UsageSubject::Agent(agent)),
                ));
            }
            None => {
                let now = host.now();
                let wall = Duration::from_secs((now - wall_start).max(0) as u64);
                let slept = woke_from_sleep(mono_start.elapsed(), wall);
                if display_was_asleep || slept {
                    pending = Some((Trigger::Woke, Scope::All));
                } else if wake_at.is_some_and(|w| now >= w) {
                    pending = Some((Trigger::Tick, Scope::All));
                }
            }
        }
    }
}

/// 认账号结果的种类，只进日志（#686）：不带账号内容（邮箱、UUID、指纹）
fn cli_kind(cli: Option<&Cli>) -> &'static str {
    match cli {
        None => "unknown",
        Some(Cli::NotInstalled { .. }) => "not installed",
        Some(Cli::NotSignedIn) => "not signed in",
        Some(Cli::Api) => "api",
        Some(Cli::Outdated) => "outdated",
        Some(Cli::Signed(_)) => "signed",
    }
}

/// 真实的取数：本机会话记录、`claude -p` 的 `get_usage`、`codex app-server`
pub struct RealFetcher {
    /// Sophia 应用支持目录，探测目录在它下面
    pub base_dir: PathBuf,
    /// 看哪个账号：平时 [`Account::real`]，调试版的测试主目录用 [`Account::in_home`]
    pub account: Account,
}

impl Fetcher for RealFetcher {
    fn identify(&self, agent: AgentId) -> BoxFuture<'_, Result<Cli, FetchError>> {
        Box::pin(async move {
            match agent {
                AgentId::ClaudeCode => {
                    identity::identify_claude(&self.base_dir, &self.account).await
                }
                AgentId::Codex => {
                    let account = self.account.clone();
                    tokio::task::spawn_blocking(move || identity::identify_codex(&account))
                        .await
                        .map_err(|e| FetchError::Spawn(e.to_string()))
                }
            }
        })
    }

    fn last_sign_in(&self, agent: AgentId) -> Option<OauthAccount> {
        (agent == AgentId::ClaudeCode).then(|| {
            identity::oauth_account(
                &self.account.home,
                self.account.claude_config_dir.as_deref(),
            )
        })?
    }

    /// Claude 桌面应用装没装：读 `Info.plist`（按修改时间缓存），不起进程
    fn desktop_app(&self, agent: AgentId) -> bool {
        agent == AgentId::ClaudeCode && crate::claude_desktop::info().is_some()
    }

    fn fetch(&self, agent: AgentId, source: Source, now: i64) -> BoxFuture<'_, Outcome> {
        Box::pin(async move {
            match (agent, source) {
                (AgentId::Codex, Source::Rollout) => {
                    let codex_home = self.account.codex_home.clone();
                    tokio::task::spawn_blocking(move || codex::read_rollout(&codex_home))
                        .await
                        .map_err(|e| {
                            let why = format!("读会话记录失败: {e}"); // i18n-exempt: 诊断信息，界面只显示 reason()
                            FetchError::Spawn(why)
                        })
                }
                (AgentId::ClaudeCode, Source::GetUsage) => {
                    claude::fetch_get_usage(&self.base_dir, &self.account, now)
                        .await
                        .map(Some)
                }
                (AgentId::Codex, Source::AppServer) => {
                    codex::fetch_app_server(&self.base_dir, &self.account, now)
                        .await
                        .map(Some)
                }
                _ => Err(FetchError::Failed(ParseFailure::Malformed(
                    "这个 agent 没有这条取法".to_string(), // i18n-exempt: 诊断信息，界面只显示 reason()
                ))),
            }
        })
    }

    /// Claude 看会话记录有没有更新（#607）；Codex 的 app-server 不按使用情况挡，算用过
    fn used_since(&self, agent: AgentId, at: i64) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            if agent != AgentId::ClaudeCode {
                return true;
            }
            let dir = self.account.claude_dir();
            // 读不了（任务没跑完）按用过算：宁可多问一次，不漏掉
            tokio::task::spawn_blocking(move || watched::claude_used_since(&dir, at))
                .await
                .unwrap_or(true)
        })
    }

    /// 名单在数据目录的 settings.json（`modelProviders`），密钥在 secrets.json
    fn providers(&self) -> Option<Vec<PlanEntry>> {
        super::plan::entries_in(&self.base_dir)
    }

    fn fetch_provider(&self, id: &str, now: i64) -> BoxFuture<'_, PlanFetch> {
        let id = id.to_owned();
        Box::pin(async move { super::plan::fetch_by_id(&self.base_dir, &id, now).await })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sophia_core::usage::{FailReason, Severity, Window, WindowKind};
    use std::sync::Mutex;

    const T0: i64 = 1_790_000_000;

    /// 命令行这一侧取到的读数：还没带账号，由 `record` 记到当前认出的账号名下
    fn reading(agent: AgentId, source: Source, observed_at: i64, used: f64) -> Reading {
        Reading {
            agent,
            source,
            observed_at,
            windows: vec![Window {
                key: "session".into(),
                kind: WindowKind::Session,
                used_percent: used,
                resets_at: Some(observed_at + 3 * 3600),
                window_minutes: Some(300),
                severity: Severity::Normal,
                active: true,
            }],
            plan: Some("max".into()),
            account: None,
        }
    }

    /// 已经记在某个账号名下的读数（模拟存盘读回来的）
    fn held(
        agent: AgentId,
        source: Source,
        observed_at: i64,
        used: f64,
        key: AccountKey,
    ) -> Reading {
        Reading {
            account: Some(key),
            ..reading(agent, source, observed_at, used)
        }
    }

    fn key(org: &str, user: &str) -> AccountKey {
        AccountKey::new(org, Some(user))
    }

    fn signed(org: &str, user: &str) -> Cli {
        Cli::Signed(Identity {
            key: key(org, user),
            email: Some(format!("{user}@example.com")),
            since: None,
        })
    }

    fn alice() -> Cli {
        signed("org-a", "alice")
    }

    fn bob() -> Cli {
        signed("org-b", "bob")
    }

    fn carol() -> Cli {
        signed("codex-org", "carol")
    }

    /// 两个 agent 都认出了订阅账号：Claude 是 alice，Codex 是 carol
    fn signed_tracker(restored: Vec<Reading>, memo: ScheduleMemo) -> Tracker {
        let mut t = Tracker::new(restored, memo);
        t.set_cli(AgentId::ClaudeCode, Ok(alice()), T0);
        t.set_cli(AgentId::Codex, Ok(carol()), T0);
        t
    }

    fn cards(t: &Tracker, agent: AgentId) -> Vec<AgentUsage> {
        t.state(T0)
            .agents
            .into_iter()
            .filter(|a| a.agent == agent)
            .collect()
    }

    fn agent_state(t: &Tracker, agent: AgentId) -> AgentUsage {
        cards(t, agent).remove(0)
    }

    fn schedule_of(t: &Tracker, agent: AgentId, now: i64) -> AgentSchedule {
        t.schedule_agents(now)
            .into_iter()
            .find(|a| a.agent == agent)
            .unwrap()
    }

    fn source_track(t: &Tracker, agent: AgentId, source: Source) -> SourceSchedule {
        schedule_of(t, agent, T0)
            .sources
            .into_iter()
            .find(|s| s.source == source)
            .unwrap()
    }

    fn get_usage_track(t: &Tracker) -> SourceSchedule {
        source_track(t, AgentId::ClaudeCode, Source::GetUsage)
    }

    fn sources_at(t: &Tracker, agent: AgentId, now: i64) -> Vec<Source> {
        schedule_of(t, agent, now)
            .sources
            .iter()
            .map(|s| s.source)
            .collect()
    }

    fn rate_limited() -> Outcome {
        Err(FetchError::Failed(ParseFailure::RateLimited {
            until: None,
        }))
    }

    fn failing(reason: FailReason) -> UsageStatus {
        UsageStatus::Failing { reason }
    }

    // ---------------- Tracker ----------------

    #[test]
    fn success_sets_reading_and_ok() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 13.0);
        assert!(t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0,
            Ok(Some(r.clone()))
        ));
        let a = agent_state(&t, AgentId::ClaudeCode);
        assert_eq!(a.status, UsageStatus::Ok);
        let kept = a.reading.unwrap();
        assert_eq!(
            kept.account,
            Some(key("org-a", "alice")),
            "记在认出的账号名下"
        );
        assert_eq!(kept.windows, r.windows);
        let account = a.account.unwrap();
        assert_eq!(account.key, key("org-a", "alice"));
        assert_eq!(account.email.as_deref(), Some("alice@example.com"));
        assert_eq!(account.origin, Source::GetUsage);
        assert_eq!(a.attempted_at, Some(T0));
        assert_eq!(get_usage_track(&t).last_attempt, Some(T0));
    }

    fn oauth_record(email: &str) -> OauthAccount {
        OauthAccount {
            account_uuid: Some("uuid-old".into()),
            email: Some(email.into()),
            org_uuid: Some("org-old".into()),
        }
    }

    fn last_email(t: &Tracker) -> Option<String> {
        agent_state(t, AgentId::ClaudeCode)
            .last_account
            .and_then(|l| l.email)
    }

    /// #687 上次账号的来源：内存里最近一次认出的（登出、改走 API 后照留）→ 账号文件里的 `oauthAccount`（重启后）→ 没有
    #[test]
    fn last_account_prefers_memory_then_sign_in_record() {
        let mut t = Tracker::new(vec![], ScheduleMemo::default());
        assert_eq!(last_email(&t), None, "都没有");
        t.set_last_sign_in(AgentId::ClaudeCode, Some(oauth_record("old@example.com")));
        t.set_cli(AgentId::ClaudeCode, Ok(Cli::NotSignedIn), T0);
        assert_eq!(last_email(&t).as_deref(), Some("old@example.com"));
        t.set_cli(AgentId::ClaudeCode, Ok(alice()), T0 + 60);
        t.set_cli(AgentId::ClaudeCode, Ok(Cli::NotSignedIn), T0 + 120);
        assert_eq!(last_email(&t).as_deref(), Some("alice@example.com"));
        t.set_cli(AgentId::ClaudeCode, Ok(Cli::Api), T0 + 180);
        assert_eq!(last_email(&t).as_deref(), Some("alice@example.com"));
        // 认账号没认成（超时）：上次的照旧
        t.set_cli(AgentId::ClaudeCode, Err(FetchError::Timeout), T0 + 240);
        assert_eq!(last_email(&t).as_deref(), Some("alice@example.com"));
        t.set_cli(AgentId::ClaudeCode, Ok(bob()), T0 + 300);
        assert_eq!(last_email(&t).as_deref(), Some("bob@example.com"));
        let last = agent_state(&t, AgentId::ClaudeCode).last_account.unwrap();
        assert!(last.same_account(&key("org-b", "bob"), None));
        assert!(!last.same_account(&key("org-a", "alice"), None));
    }

    /// #687：上次账号的邮箱不进任何存盘的东西（读数、调度记忆），也不进发给界面的状态
    #[test]
    fn last_account_email_is_never_stored() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        t.set_last_sign_in(AgentId::ClaudeCode, Some(oauth_record("alice@example.com")));
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 13.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, Ok(Some(r)));
        t.set_cli(AgentId::ClaudeCode, Ok(Cli::NotSignedIn), T0 + 60);
        assert_eq!(last_email(&t).as_deref(), Some("alice@example.com"));
        let stored = [
            serde_json::to_string(&t.readings()).unwrap(),
            serde_json::to_string(&t.memo()).unwrap(),
            serde_json::to_string(&t.state(T0 + 60)).unwrap(),
        ];
        assert!(!stored[0].is_empty() && stored[0] != "[]", "有读数可看");
        // 发给界面的状态里有 Codex 当前账号的邮箱（#606 本来就有，只显示、不存盘），只看 alice 的
        for json in &stored {
            assert!(!json.contains("alice"), "{json}");
        }
        for json in &stored[..2] {
            assert!(!json.contains("example.com"), "{json}");
        }
    }

    /// 还没认出订阅账号时取回的命令行读数不知道是谁的：不记
    #[test]
    fn cli_reading_without_identity_is_dropped() {
        let mut t = Tracker::new(vec![], ScheduleMemo::default());
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 13.0);
        assert!(!t.record(AgentId::ClaudeCode, Source::GetUsage, T0, Ok(Some(r))));
        assert!(t.readings().is_empty());
        t.set_cli(AgentId::ClaudeCode, Ok(Cli::Api), T0);
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 13.0);
        assert!(!t.record(AgentId::ClaudeCode, Source::GetUsage, T0, Ok(Some(r))));
        assert!(t.readings().is_empty());
    }

    /// R7、AC3：失败时照常保留上一次读数，状态写原因
    #[test]
    fn failure_keeps_last_reading_with_reason() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 13.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, Ok(Some(r)));
        assert!(!t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 + 900,
            Err(FetchError::Timeout)
        ));
        let a = agent_state(&t, AgentId::ClaudeCode);
        assert_eq!(a.status, failing(FailReason::Timeout));
        assert_eq!(
            FailReason::Timeout.text("Claude Code"),
            "Claude Code 没有回应"
        );
        assert_eq!(a.reading.unwrap().observed_at, T0);
    }

    /// AC18b：没给时间的限流 5 → 10 → 20 分钟，取到一次新数清零
    #[test]
    fn ac18b_rate_limit_streak_doubles_and_resets_on_success() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let mut at = T0;
        for minutes in [5, 10, 20] {
            t.record(AgentId::ClaudeCode, Source::GetUsage, at, rate_limited());
            let until = at + minutes * 60;
            assert_eq!(get_usage_track(&t).rate_limited_until, Some(until));
            assert_eq!(
                agent_state(&t, AgentId::ClaudeCode).status,
                UsageStatus::RateLimited { until }
            );
            at = until;
        }
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, at, 20.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, at, Ok(Some(r)));
        assert_eq!(get_usage_track(&t).rate_limited_until, None);
        t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            at + 900,
            rate_limited(),
        );
        assert_eq!(
            get_usage_track(&t).rate_limited_until,
            Some(at + 900 + 5 * 60),
            "取到过新数，下一次退避回到 5 分钟"
        );
    }

    #[test]
    fn rate_limit_with_told_until_uses_it() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0,
            Err(FetchError::Failed(ParseFailure::RateLimited {
                until: Some(T0 + 1800),
            })),
        );
        assert_eq!(get_usage_track(&t).rate_limited_until, Some(T0 + 1800));
    }

    /// #606：「没有订阅额度」只对这个账号，也不是终点：清掉这个账号的读数；
    /// 过 6 小时、换了账号、点「再试一次」都重新判断
    #[test]
    fn no_plan_limits_is_per_account_and_rechecked() {
        let no_plan = || Err(FetchError::Failed(ParseFailure::NoPlanLimits));
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, T0 - 60, 13.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0 - 60, Ok(Some(r)));
        assert!(t.record(AgentId::ClaudeCode, Source::GetUsage, T0, no_plan()));
        assert!(t.readings().is_empty(), "这个账号的读数作废");
        assert!(sources_at(&t, AgentId::ClaudeCode, T0 + 60).is_empty());
        assert!(!schedule_of(&t, AgentId::ClaudeCode, T0 + 60).available);
        assert_eq!(
            agent_state(&t, AgentId::ClaudeCode).status,
            failing(FailReason::CliNotOnPlan)
        );
        assert_eq!(
            sources_at(&t, AgentId::ClaudeCode, T0 + RECHECK_AFTER),
            vec![Source::GetUsage],
            "过 6 小时重新判断"
        );

        t.set_cli(AgentId::ClaudeCode, Ok(alice()), T0 + 120);
        assert!(
            sources_at(&t, AgentId::ClaudeCode, T0 + 120).is_empty(),
            "账号没变，判断照旧"
        );
        t.set_cli(AgentId::ClaudeCode, Ok(bob()), T0 + 180);
        assert_eq!(
            sources_at(&t, AgentId::ClaudeCode, T0 + 180),
            vec![Source::GetUsage],
            "换了账号当场再试"
        );
        assert_eq!(agent_state(&t, AgentId::ClaudeCode).status, UsageStatus::Ok);

        t.record(AgentId::ClaudeCode, Source::GetUsage, T0 + 240, no_plan());
        t.retry_blocked(Some(AgentId::Codex));
        assert!(sources_at(&t, AgentId::ClaudeCode, T0 + 300).is_empty());
        t.retry_blocked(Some(AgentId::ClaudeCode));
        assert_eq!(sources_at(&t, AgentId::ClaudeCode, T0 + 300).len(), 1);

        // Codex：状态说「没有订阅额度」
        t.record(AgentId::Codex, Source::AppServer, T0, no_plan());
        assert_eq!(
            agent_state(&t, AgentId::Codex).status,
            UsageStatus::NoPlanLimits
        );
        assert_eq!(
            sources_at(&t, AgentId::Codex, T0 + 60),
            Vec::<Source>::new()
        );
    }

    /// 登录过期：留着旧读数、说怎么重新登录（不给「登录 Claude Code」），命令行先不再起，过 6 小时、换账号、「再试一次」再试
    #[test]
    fn auth_required_keeps_reading_and_waits() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, T0 - 60, 13.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0 - 60, Ok(Some(r)));
        assert!(!t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0,
            Err(FetchError::Failed(ParseFailure::AuthRequired))
        ));
        let a = agent_state(&t, AgentId::ClaudeCode);
        assert_eq!(a.status, failing(FailReason::AuthRequired));
        assert_eq!(a.reading.unwrap().observed_at, T0 - 60);
        assert!(sources_at(&t, AgentId::ClaudeCode, T0 + 60).is_empty());
        // 不隔几个小时自己再试：后台再起 `claude -p` 会去碰凭据
        assert!(sources_at(&t, AgentId::ClaudeCode, T0 + 10 * RECHECK_AFTER).is_empty());
        t.retry_blocked(None);
        assert_eq!(sources_at(&t, AgentId::ClaudeCode, T0 + 60).len(), 1);
    }

    /// 旧版 Claude Code 不认 get_usage：命令行不再调度，状态一直写「版本可能太旧」，上次读数照留；
    /// 手动刷新（这个 agent 或全部）、命令行状态变化、重启后重新尝试
    #[test]
    fn unsupported_is_sticky_until_manual_refresh() {
        let cli_runs =
            |t: &Tracker| sources_at(t, AgentId::ClaudeCode, T0).contains(&Source::GetUsage);
        let unsupported = || Err(FetchError::Failed(ParseFailure::Unsupported));
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let r = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 13.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, Ok(Some(r)));
        t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 + 900,
            unsupported(),
        );
        assert!(!cli_runs(&t));
        let a = agent_state(&t, AgentId::ClaudeCode);
        assert_eq!(a.status, failing(FailReason::Unsupported));
        assert_eq!(a.reading.unwrap().observed_at, T0);
        t.set_cli(AgentId::ClaudeCode, Ok(alice()), T0 + 901);
        assert!(!cli_runs(&t), "账号没变，判断照旧");
        t.retry_blocked(Some(AgentId::Codex));
        assert!(!cli_runs(&t), "只刷 Codex 不碰 Claude");
        t.retry_blocked(Some(AgentId::ClaudeCode));
        assert!(cli_runs(&t), "手动刷新 Claude 后重新尝试");

        t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 + 1800,
            unsupported(),
        );
        t.retry_blocked(None);
        assert!(cli_runs(&t), "手动刷新全部也算");

        t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 + 2700,
            unsupported(),
        );
        t.set_cli(
            AgentId::ClaudeCode,
            Ok(Cli::NotInstalled {
                signed_before: true,
            }),
            T0 + 2701,
        );
        t.set_cli(AgentId::ClaudeCode, Ok(alice()), T0 + 2702);
        assert!(cli_runs(&t), "重装后重新尝试");

        t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 + 3600,
            unsupported(),
        );
        let mut restarted = Tracker::new(t.readings(), t.memo());
        restarted.set_cli(AgentId::ClaudeCode, Ok(alice()), T0 + 3601);
        assert!(cli_runs(&restarted), "不存盘：重启后重新尝试");
    }

    /// 会话记录读到比手上更旧的数：不替换，也不把状态改成正常
    #[test]
    fn older_rollout_reading_does_not_replace_newer() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let fresh = reading(AgentId::Codex, Source::AppServer, T0, 40.0);
        t.record(AgentId::Codex, Source::AppServer, T0, Ok(Some(fresh)));
        t.record(
            AgentId::Codex,
            Source::AppServer,
            T0 + 600,
            Err(FetchError::Timeout),
        );
        let old = reading(AgentId::Codex, Source::Rollout, T0 - 3600, 30.0);
        assert!(!t.record(AgentId::Codex, Source::Rollout, T0 + 601, Ok(Some(old))));
        let a = agent_state(&t, AgentId::Codex);
        assert_eq!(a.reading.unwrap().source, Source::AppServer);
        assert!(matches!(a.status, UsageStatus::Failing { .. }));
    }

    /// 会话记录里早于这份登录的额度记录可能是换账号之前的：不算这个账号的（#606）
    #[test]
    fn rollout_before_sign_in_is_not_this_account() {
        let mut t = Tracker::new(vec![], ScheduleMemo::default());
        let Cli::Signed(mut id) = carol() else {
            unreachable!()
        };
        id.since = Some(T0);
        t.set_cli(AgentId::Codex, Ok(Cli::Signed(id)), T0);
        let before = reading(AgentId::Codex, Source::Rollout, T0 - 10, 30.0);
        assert!(!t.record(AgentId::Codex, Source::Rollout, T0, Ok(Some(before))));
        let after = reading(AgentId::Codex, Source::Rollout, T0 + 10, 30.0);
        assert!(t.record(AgentId::Codex, Source::Rollout, T0 + 10, Ok(Some(after))));
    }

    #[test]
    fn rollout_without_record_is_not_a_failure() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        assert!(!t.record(AgentId::Codex, Source::Rollout, T0, Ok(None)));
        assert_eq!(agent_state(&t, AgentId::Codex).status, UsageStatus::Ok);
    }

    /// 本机会话记录不打服务端，它的成功不解除 app-server 的限流
    #[test]
    fn rollout_success_does_not_clear_server_rate_limit() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        t.record(AgentId::Codex, Source::AppServer, T0, rate_limited());
        let r = reading(AgentId::Codex, Source::Rollout, T0 + 10, 30.0);
        t.record(AgentId::Codex, Source::Rollout, T0 + 10, Ok(Some(r)));
        assert_eq!(
            source_track(&t, AgentId::Codex, Source::AppServer).rate_limited_until,
            Some(T0 + 300)
        );
    }

    #[test]
    fn not_signed_in_error_updates_status() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        t.record(
            AgentId::Codex,
            Source::AppServer,
            T0,
            Err(FetchError::NotSignedIn),
        );
        assert_eq!(
            agent_state(&t, AgentId::Codex).status,
            UsageStatus::NotSignedIn
        );
    }

    /// R13：重启后先有上一次的读数（各账号的都留着，只显示当前账号的）；#606 之前存的不带账号，作废
    #[test]
    fn restored_readings_show_immediately() {
        let a = key("org-a", "alice");
        let old = held(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 - 60,
            10.0,
            a.clone(),
        );
        let newer = held(AgentId::ClaudeCode, Source::GetUsage, T0, 11.0, a);
        let legacy = reading(AgentId::Codex, Source::AppServer, T0, 50.0);
        let t = signed_tracker(vec![old, newer.clone(), legacy], ScheduleMemo::default());
        assert_eq!(agent_state(&t, AgentId::ClaudeCode).reading, Some(newer));
        assert_eq!(agent_state(&t, AgentId::Codex).reading, None);
    }

    /// 重启后记得上次尝试、限流截止与连续次数（2026-09-29 独立验证：否则每次重启都立刻起一次 claude，
    /// 也绕过限流退避——9-27 被限流正是反复重启造成的）
    #[test]
    fn schedule_memo_survives_restart() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, rate_limited());
        t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 + 300,
            rate_limited(),
        );
        let mut restored = signed_tracker(vec![], t.memo());
        assert_eq!(get_usage_track(&restored).last_attempt, Some(T0 + 300));
        assert_eq!(
            get_usage_track(&restored).rate_limited_until,
            Some(T0 + 300 + 10 * 60)
        );
        // 连续次数也接上：第三次被限流退避 20 分钟
        restored.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 + 1000,
            rate_limited(),
        );
        assert_eq!(
            get_usage_track(&restored).rate_limited_until,
            Some(T0 + 1000 + 20 * 60)
        );
    }

    /// 已经被本次读数覆盖过的过去重置时刻不算「下一次重置」，免得挡住后面真正要追的（2026-09-29 代码评审）
    #[test]
    fn next_reset_ignores_resets_before_observation() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let mut r = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 10.0);
        r.windows[0].resets_at = Some(T0 - 100);
        let mut later = r.windows[0].clone();
        later.key = "weekly".into();
        later.resets_at = Some(T0 + 3600);
        r.windows.push(later);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, Ok(Some(r)));
        assert_eq!(
            schedule_of(&t, AgentId::ClaudeCode, T0).next_reset,
            Some(T0 + 3600)
        );
    }

    /// 会话记录只带主额度：换上它时保留上一次 app-server 读到的模型限定窗口（如 Spark）
    #[test]
    fn rollout_keeps_model_scoped_windows_from_app_server() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let mut full = reading(AgentId::Codex, Source::AppServer, T0, 40.0);
        let mut spark = full.windows[0].clone();
        spark.key = "model:Spark".into();
        spark.kind = WindowKind::Model {
            name: "Spark".into(),
        };
        full.windows.push(spark);
        t.record(AgentId::Codex, Source::AppServer, T0, Ok(Some(full)));
        let rollout = reading(AgentId::Codex, Source::Rollout, T0 + 60, 50.0);
        t.record(AgentId::Codex, Source::Rollout, T0 + 60, Ok(Some(rollout)));
        let now = agent_state(&t, AgentId::Codex).reading.unwrap();
        assert_eq!(
            now.windows
                .iter()
                .map(|w| (w.key.as_str(), w.used_percent))
                .collect::<Vec<_>>(),
            vec![("session", 50.0), ("model:Spark", 40.0)]
        );
    }

    /// Claude 的取法链（#608）：只有命令行认出订阅账号时才起 get_usage；没装、没登录、走 API 都不跑。Codex 同理
    #[test]
    fn claude_runs_only_with_subscription_account() {
        let mut t = Tracker::new(vec![], ScheduleMemo::default());
        assert!(
            !schedule_of(&t, AgentId::ClaudeCode, T0).available,
            "还没认出账号：不跑"
        );
        t.set_cli(AgentId::ClaudeCode, Ok(alice()), T0);
        assert_eq!(
            sources_at(&t, AgentId::ClaudeCode, T0),
            vec![Source::GetUsage]
        );
        for cli in [
            Cli::NotSignedIn,
            Cli::NotInstalled {
                signed_before: true,
            },
            Cli::Api,
        ] {
            t.set_cli(AgentId::ClaudeCode, Ok(cli.clone()), T0);
            let claude = schedule_of(&t, AgentId::ClaudeCode, T0);
            assert!(!claude.available, "{cli:?}");
            assert!(claude.sources.is_empty(), "{cli:?}");
        }
        t.set_cli(AgentId::Codex, Ok(Cli::NotSignedIn), T0);
        let codex = schedule_of(&t, AgentId::Codex, T0);
        assert!(!codex.available);
        assert!(codex.sources.is_empty());
    }

    /// 产品负责人那次（#606）：`.claude.json` 里留着很久以前的旧账号，命令行其实走 API Key。只出一块写原因
    /// （界面据此给「登录 Claude Code」，#608），旧账号的读数不出现，也不说「没有订阅额度」
    #[test]
    fn owner_case_api_key_cli_never_shows_old_account_reading() {
        let old = held(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 - 30 * 86_400,
            13.0,
            key("org-old", "old"),
        );
        let mut t = Tracker::new(vec![old], ScheduleMemo::default());
        t.set_cli(AgentId::ClaudeCode, Ok(Cli::Api), T0);
        let claude = cards(&t, AgentId::ClaudeCode);
        assert_eq!(claude.len(), 1, "{claude:?}");
        assert_eq!(claude[0].status, failing(FailReason::UsesApi));
        assert_eq!(claude[0].reading, None);
        assert_eq!(claude[0].account, None);
    }

    /// 换账号：旧账号的读数不显示；换回来，旧读数回来
    #[test]
    fn switching_accounts_hides_old_reading_and_switching_back_restores_it() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let ra = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 13.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, Ok(Some(ra)));

        t.set_cli(AgentId::ClaudeCode, Ok(bob()), T0 + 60);
        let claude = cards(&t, AgentId::ClaudeCode);
        assert_eq!(claude.len(), 1);
        assert_eq!(
            claude[0].reading, None,
            "还没取到 bob 的数，不拿 alice 的顶"
        );
        assert_eq!(claude[0].account.as_ref().unwrap().key, key("org-b", "bob"));
        assert_eq!(
            schedule_of(&t, AgentId::ClaudeCode, T0 + 60).last_success_observed_at,
            None,
            "bob 还没有成功的读数：调度不当成新鲜"
        );
        let rb = reading(AgentId::ClaudeCode, Source::GetUsage, T0 + 60, 77.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0 + 60, Ok(Some(rb)));
        assert_eq!(
            agent_state(&t, AgentId::ClaudeCode)
                .reading
                .unwrap()
                .windows[0]
                .used_percent,
            77.0
        );

        t.set_cli(AgentId::ClaudeCode, Ok(alice()), T0 + 120);
        let back = agent_state(&t, AgentId::ClaudeCode).reading.unwrap();
        assert_eq!(back.windows[0].used_percent, 13.0);
        assert_eq!(back.account, Some(key("org-a", "alice")));
        assert_eq!(t.readings().len(), 2, "两个账号的都存着");
    }

    // ---------------- 换账号、凭据变了、快用完（#607） ----------------

    /// 登录了、换了账号：新账号当场取，不等上一个账号的最短间隔；刚启动第一次认出账号时照记忆里的算
    #[test]
    fn switching_account_clears_server_attempts() {
        let memo = ScheduleMemo {
            sources: vec![SourceMemo {
                agent: AgentId::ClaudeCode,
                source: Source::GetUsage,
                last_attempt: Some(T0 - 60),
                rate_limited_until: Some(T0 + 600),
            }],
            ..ScheduleMemo::default()
        };
        let mut t = signed_tracker(vec![], memo);
        assert_eq!(
            get_usage_track(&t).last_attempt,
            Some(T0 - 60),
            "启动照记忆"
        );
        t.set_cli(AgentId::ClaudeCode, Ok(alice()), T0 + 1);
        assert_eq!(
            get_usage_track(&t).last_attempt,
            Some(T0 - 60),
            "同一个账号"
        );
        t.set_cli(AgentId::ClaudeCode, Ok(bob()), T0 + 2);
        assert_eq!(get_usage_track(&t).last_attempt, None);
        assert_eq!(
            get_usage_track(&t).rate_limited_until,
            Some(T0 + 600),
            "限流退避照守"
        );

        t.record(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 + 3,
            rate_limited(),
        );
        t.set_cli(AgentId::ClaudeCode, Ok(Cli::NotSignedIn), T0 + 4);
        assert_eq!(
            t.server_attempted_at(AgentId::ClaudeCode),
            Some(T0 + 3),
            "退出登录不清"
        );
        t.set_cli(AgentId::ClaudeCode, Ok(bob()), T0 + 5);
        assert_eq!(get_usage_track(&t).last_attempt, None, "重新登录当场取");
    }

    /// 凭据变了：这个账号的「需要重新登录」「没有订阅额度」作废，命令行这一侧又能跑；「版本可能太旧」照挡
    #[test]
    fn credentials_change_unblocks_auth_and_no_plan() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let auth = Err(FetchError::Failed(ParseFailure::AuthRequired));
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, auth);
        assert!(sources_at(&t, AgentId::ClaudeCode, T0).is_empty());
        t.credentials_changed(AgentId::ClaudeCode);
        assert!(sources_at(&t, AgentId::ClaudeCode, T0).contains(&Source::GetUsage));

        let no_plan = Err(FetchError::Failed(ParseFailure::NoPlanLimits));
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, no_plan);
        assert!(!sources_at(&t, AgentId::ClaudeCode, T0).contains(&Source::GetUsage));
        t.credentials_changed(AgentId::ClaudeCode);
        assert!(sources_at(&t, AgentId::ClaudeCode, T0).contains(&Source::GetUsage));

        let unsupported = Err(FetchError::Failed(ParseFailure::Unsupported));
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, unsupported);
        t.credentials_changed(AgentId::ClaudeCode);
        assert!(!sources_at(&t, AgentId::ClaudeCode, T0).contains(&Source::GetUsage));
    }

    /// 快用完按命令行当前账号的读数算，只 Claude；没用过照 `set_idle` 交给决策
    #[test]
    fn schedule_carries_near_out_and_idle() {
        let mut t = signed_tracker(vec![], ScheduleMemo::default());
        let near = reading(AgentId::ClaudeCode, Source::GetUsage, T0, 95.0);
        t.record(AgentId::ClaudeCode, Source::GetUsage, T0, Ok(Some(near)));
        let codex = reading(AgentId::Codex, Source::AppServer, T0, 95.0);
        t.record(AgentId::Codex, Source::AppServer, T0, Ok(Some(codex)));
        assert!(schedule_of(&t, AgentId::ClaudeCode, T0).near_out);
        assert!(
            !schedule_of(&t, AgentId::ClaudeCode, T0 + 4 * 3600).near_out,
            "过了重置"
        );
        assert!(!schedule_of(&t, AgentId::Codex, T0).near_out);

        assert!(!schedule_of(&t, AgentId::ClaudeCode, T0).idle);
        assert_eq!(t.server_attempted_at(AgentId::ClaudeCode), Some(T0));
        t.set_idle(AgentId::ClaudeCode, true);
        assert!(schedule_of(&t, AgentId::ClaudeCode, T0).idle);
    }

    #[test]
    fn sleep_gap_boundary() {
        let s = Duration::from_secs;
        assert!(!woke_from_sleep(s(60), s(60)));
        assert!(!woke_from_sleep(s(60), s(90)), "恰好多 30 秒：不算");
        assert!(woke_from_sleep(s(60), s(91)));
        assert!(!woke_from_sleep(s(60), s(30)), "墙上时钟往回拨：不算");
    }

    // ---------------- 调度循环（tokio 暂停时间 + 假时钟 + 假取数） ----------------

    struct FakeHost {
        start: tokio::time::Instant,
        /// 模拟整机睡眠：墙上时钟额外多走的秒数
        jump: Mutex<i64>,
        display_asleep: Mutex<bool>,
        published: Mutex<Vec<UsageState>>,
        saved: Mutex<usize>,
        memo_saved: Mutex<usize>,
        /// 每次存下的提供商记录
        providers_saved: Mutex<Vec<Vec<ProviderRecord>>>,
    }

    impl FakeHost {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                start: tokio::time::Instant::now(),
                jump: Mutex::new(0),
                display_asleep: Mutex::new(false),
                published: Mutex::new(Vec::new()),
                saved: Mutex::new(0),
                memo_saved: Mutex::new(0),
                providers_saved: Mutex::new(Vec::new()),
            })
        }
    }

    impl Host for FakeHost {
        fn now(&self) -> i64 {
            T0 + self.start.elapsed().as_secs() as i64 + *self.jump.lock().unwrap()
        }
        fn display_asleep(&self) -> bool {
            *self.display_asleep.lock().unwrap()
        }
        fn system(&self) -> SystemState {
            SystemState::default()
        }
        fn publish(&self, state: &UsageState) {
            self.published.lock().unwrap().push(state.clone());
        }
        fn save_readings(&self, _: &[Reading]) {
            *self.saved.lock().unwrap() += 1;
        }
        fn save_memo(&self, _: &ScheduleMemo) {
            *self.memo_saved.lock().unwrap() += 1;
        }
        fn save_providers(&self, records: &[ProviderRecord]) {
            self.providers_saved.lock().unwrap().push(records.to_vec());
        }
    }

    /// 假取数：记下每次调用；Claude 回成功，Codex 会话记录回 `rollout_age` 秒前的数（None 表示没有记录），
    /// app-server 回成功。`claude_outcome` 可换成失败
    struct FakeFetcher {
        host: Arc<FakeHost>,
        calls: Mutex<Vec<(AgentId, Source, i64)>>,
        rollout_age: Mutex<Option<i64>>,
        claude_rate_limited: Mutex<bool>,
        claude_unsupported: Mutex<bool>,
        /// Claude 命令行此刻认出的是什么（默认 alice 的订阅账号）
        claude_cli: Mutex<Cli>,
        /// 起 get_usage 时把命令行换成这个（模拟取到一半换了账号）
        switch_during_get_usage: Mutex<Option<Cli>>,
        /// 认过几次 Claude 的账号
        claude_identified: Mutex<usize>,
        /// Claude 桌面应用装着
        desktop_app: Mutex<bool>,
        /// 认得出编程套餐的提供商名单；None＝读不出
        providers: Mutex<Option<Vec<PlanEntry>>>,
        /// 读提供商额度时回什么
        provider_outcome: Mutex<PlanFetch>,
        /// 读过哪家提供商、在什么时刻
        provider_calls: Mutex<Vec<(String, i64)>>,
        /// Claude Code 最近一次被用（会话记录更新）的时刻；None＝一直在用（每次都算用过）
        claude_used_at: Mutex<Option<i64>>,
        /// get_usage 回的 5 小时窗口用了多少
        claude_used_percent: Mutex<f64>,
    }

    impl FakeFetcher {
        fn new(host: Arc<FakeHost>) -> Arc<Self> {
            Arc::new(Self {
                host,
                calls: Mutex::new(Vec::new()),
                rollout_age: Mutex::new(Some(5)),
                claude_rate_limited: Mutex::new(false),
                claude_unsupported: Mutex::new(false),
                claude_cli: Mutex::new(alice()),
                switch_during_get_usage: Mutex::new(None),
                claude_identified: Mutex::new(0),
                desktop_app: Mutex::new(false),
                providers: Mutex::new(Some(Vec::new())),
                provider_outcome: Mutex::new(PlanFetch::Windows(vec![plan_window(12.0)])),
                provider_calls: Mutex::new(Vec::new()),
                claude_used_at: Mutex::new(None),
                claude_used_percent: Mutex::new(20.0),
            })
        }
        fn identified(&self) -> usize {
            *self.claude_identified.lock().unwrap()
        }
        fn provider_calls(&self) -> Vec<(String, i64)> {
            self.provider_calls.lock().unwrap().clone()
        }
        fn calls(&self) -> Vec<(AgentId, Source, i64)> {
            self.calls.lock().unwrap().clone()
        }
        fn count(&self, source: Source) -> usize {
            self.calls().iter().filter(|c| c.1 == source).count()
        }
    }

    impl Fetcher for FakeFetcher {
        fn identify(&self, agent: AgentId) -> BoxFuture<'_, Result<Cli, FetchError>> {
            let cli = match agent {
                AgentId::ClaudeCode => {
                    *self.claude_identified.lock().unwrap() += 1;
                    self.claude_cli.lock().unwrap().clone()
                }
                AgentId::Codex => carol(),
            };
            Box::pin(async move { Ok(cli) })
        }
        fn desktop_app(&self, agent: AgentId) -> bool {
            agent == AgentId::ClaudeCode && *self.desktop_app.lock().unwrap()
        }
        fn fetch(&self, agent: AgentId, source: Source, now: i64) -> BoxFuture<'_, Outcome> {
            self.calls.lock().unwrap().push((agent, source, now));
            let now = self.host.now();
            if source == Source::GetUsage {
                if let Some(cli) = self.switch_during_get_usage.lock().unwrap().take() {
                    *self.claude_cli.lock().unwrap() = cli;
                }
            }
            let outcome = match source {
                Source::Rollout => Ok(self
                    .rollout_age
                    .lock()
                    .unwrap()
                    .map(|age| reading(agent, source, now - age, 30.0))),
                Source::GetUsage if *self.claude_rate_limited.lock().unwrap() => rate_limited(),
                Source::GetUsage if *self.claude_unsupported.lock().unwrap() => {
                    Err(FetchError::Failed(ParseFailure::Unsupported))
                }
                Source::GetUsage => Ok(Some(reading(
                    agent,
                    source,
                    now,
                    *self.claude_used_percent.lock().unwrap(),
                ))),
                _ => Ok(Some(reading(agent, source, now, 20.0))),
            };
            Box::pin(async move { outcome })
        }
        fn used_since(&self, agent: AgentId, at: i64) -> BoxFuture<'_, bool> {
            let used = agent != AgentId::ClaudeCode
                || self
                    .claude_used_at
                    .lock()
                    .unwrap()
                    .is_none_or(|used| used > at);
            Box::pin(async move { used })
        }
        fn providers(&self) -> Option<Vec<PlanEntry>> {
            self.providers.lock().unwrap().clone()
        }
        fn fetch_provider(&self, id: &str, now: i64) -> BoxFuture<'_, PlanFetch> {
            self.provider_calls
                .lock()
                .unwrap()
                .push((id.to_owned(), now));
            let outcome = self.provider_outcome.lock().unwrap().clone();
            Box::pin(async move { outcome })
        }
    }

    fn menu_bar_on() -> UsageSettings {
        UsageSettings {
            menu_bar_enabled: true,
            ..UsageSettings::default()
        }
    }

    struct Running {
        handle: Handle,
        task: tokio::task::JoinHandle<()>,
        host: Arc<FakeHost>,
        fetcher: Arc<FakeFetcher>,
    }

    fn start(settings: UsageSettings, setup: impl FnOnce(&FakeFetcher, &FakeHost)) -> Running {
        let host = FakeHost::new();
        let fetcher = FakeFetcher::new(host.clone());
        setup(&fetcher, &host);
        let (handle, rx) = Handle::channel();
        let task = tokio::spawn(run(
            rx,
            fetcher.clone(),
            host.clone(),
            settings,
            Vec::new(),
            ScheduleMemo::default(),
            Vec::new(),
        ));
        Running {
            handle,
            task,
            host,
            fetcher,
        }
    }

    async fn advance(secs: u64) {
        tokio::time::sleep(Duration::from_secs(secs)).await;
    }

    impl Running {
        async fn stop(self) -> (Arc<FakeHost>, Arc<FakeFetcher>) {
            self.handle.send(Command::Shutdown);
            self.task.await.unwrap();
            (self.host, self.fetcher)
        }
    }

    // ---------------- 按使用情况去问、文件变了（#607） ----------------

    fn cli_emails(host: &FakeHost) -> Vec<Option<String>> {
        last_state(host)
            .agents
            .iter()
            .filter(|a| a.agent == AgentId::ClaudeCode)
            .filter_map(|a| a.account.as_ref())
            .filter(|a| a.origin == Source::GetUsage)
            .map(|a| a.email.clone())
            .collect()
    }

    /// 没在用 Claude Code：启动时取一次，之后后台不再起 claude（取数、认账号都不起）；一用就接着问
    #[tokio::test(start_paused = true)]
    async fn idle_claude_is_not_spawned_in_background() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_used_at.lock().unwrap() = Some(T0 - 3600);
        });
        advance(3 * 3600).await;
        assert_eq!(claude_times(&r.fetcher), vec![0]);
        let identified = r.fetcher.identified();
        assert!(identified <= 2, "启动认一次、取完再认一次：{identified}");

        // 用了一下：下一次到点就问（后台 15 分钟早过了）
        *r.fetcher.claude_used_at.lock().unwrap() = Some(r.host.now());
        advance(31 * 60).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(claude_times(&fetcher).len(), 2);
        assert!(fetcher.identified() > identified);
    }

    /// 没在用也不挡有人看着：打开托盘照常取
    #[tokio::test(start_paused = true)]
    async fn idle_claude_is_still_fetched_when_opened() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_used_at.lock().unwrap() = Some(T0 - 3600);
        });
        advance(3600).await;
        r.handle.send(Command::Opened);
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(claude_times(&fetcher), vec![0, 3600]);
    }

    /// 换了账号（`.claude.json` 变了）：几秒内认出新账号、当场取，不等最短间隔与下一轮
    #[tokio::test(start_paused = true)]
    async fn login_change_switches_card_at_once() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(60).await;
        assert_eq!(cli_emails(&r.host), vec![Some("alice@example.com".into())]);
        *r.fetcher.claude_cli.lock().unwrap() = bob();
        r.handle.send(Command::Changed(Watched::ClaudeLogin));
        advance(1).await;
        assert_eq!(cli_emails(&r.host), vec![Some("bob@example.com".into())]);
        let (host, fetcher) = r.stop().await;
        assert_eq!(claude_times(&fetcher), vec![0, 60]);
        let claude = last_state(&host)
            .agents
            .into_iter()
            .find(|a| a.agent == AgentId::ClaudeCode)
            .unwrap();
        assert_eq!(claude.reading.unwrap().account, Some(key("org-b", "bob")));
    }

    /// 登录文件变了、账号没变（令牌续期之类）：按有人看着的 5 分钟间隔，不当场再起
    #[tokio::test(start_paused = true)]
    async fn login_change_without_switch_keeps_spacing() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(1).await;
        r.handle.send(Command::Changed(Watched::ClaudeLogin));
        advance(60).await;
        assert_eq!(claude_times(&r.fetcher), vec![0], "1 秒前刚取过：按 5 分钟");
        advance(5 * 60).await;
        r.handle.send(Command::Changed(Watched::ClaudeLogin));
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(claude_times(&fetcher), vec![0, 361]);
    }

    /// 菜单栏关着、托盘与用量页半小时内没开过：文件变了也不起 claude（打开时再认）；开过就跟上
    #[tokio::test(start_paused = true)]
    async fn changes_nobody_sees_are_left_for_later() {
        let r = start(UsageSettings::default(), |_, _| {});
        advance(1).await;
        r.handle.send(Command::Changed(Watched::ClaudeLogin));
        advance(1).await;
        assert_eq!(r.fetcher.identified(), 0);
        assert!(r.fetcher.calls().iter().all(|c| c.0 != AgentId::ClaudeCode));

        r.handle.send(Command::Opened);
        advance(10 * 60).await;
        let identified = r.fetcher.identified();
        *r.fetcher.claude_cli.lock().unwrap() = bob();
        r.handle.send(Command::Changed(Watched::ClaudeLogin));
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        assert!(fetcher.identified() > identified);
        assert_eq!(claude_times(&fetcher).len(), 2);
    }

    /// 屏幕睡着时换了账号：醒来那一轮当场认出新账号；没换、也没用过 Claude Code 的睡醒不认
    #[tokio::test(start_paused = true)]
    async fn login_change_while_asleep_is_identified_on_wake() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_used_at.lock().unwrap() = Some(T0 - 3600);
        });
        advance(1).await;
        let identified = r.fetcher.identified();
        *r.host.display_asleep.lock().unwrap() = true;
        advance(120).await;
        *r.host.display_asleep.lock().unwrap() = false;
        advance(61).await;
        assert_eq!(r.fetcher.identified(), identified, "没用过：睡醒不认");

        *r.host.display_asleep.lock().unwrap() = true;
        *r.fetcher.claude_cli.lock().unwrap() = bob();
        r.handle.send(Command::Changed(Watched::ClaudeLogin));
        advance(120).await;
        assert_eq!(r.fetcher.identified(), identified, "睡着时不起");
        *r.host.display_asleep.lock().unwrap() = false;
        advance(61).await;
        let (host, fetcher) = r.stop().await;
        assert!(fetcher.identified() > identified);
        assert_eq!(cli_emails(&host), vec![Some("bob@example.com".into())]);
    }

    /// 没用过而没起：日志里说一次（`idle_noted`，验收「日志里能看出来」）；一用就不再记着
    #[tokio::test(start_paused = true)]
    async fn idle_skip_is_noted() {
        let host = FakeHost::new();
        let fetcher = FakeFetcher::new(host.clone());
        *fetcher.claude_used_at.lock().unwrap() = Some(T0 - 3600);
        let mut lp = Loop {
            tracker: Tracker::new(vec![], ScheduleMemo::default()),
            settings: UsageSettings {
                refresh: Refresh::Every5,
                ..menu_bar_on()
            },
            last_opened: None,
            published: None,
            fetcher: fetcher.as_ref(),
            host: host.as_ref(),
            idle_noted: BTreeSet::new(),
            login_changed: BTreeSet::new(),
        };
        lp.refresh_subjects(true, false, true).await;
        lp.step(Trigger::Tick, &Scope::All).await;
        assert!(lp.idle_noted.is_empty(), "第一次没取过，不算没用过");
        advance(301).await;
        lp.step(Trigger::Tick, &Scope::All).await;
        assert_eq!(lp.idle_noted, BTreeSet::from([AgentId::ClaudeCode]));
        assert_eq!(claude_times(&fetcher), vec![0]);

        *fetcher.claude_used_at.lock().unwrap() = Some(host.now());
        advance(301).await;
        lp.step(Trigger::Tick, &Scope::All).await;
        assert!(lp.idle_noted.is_empty());
        assert_eq!(claude_times(&fetcher), vec![0, 602]);
    }

    /// 快用完：后台 5 分钟问一次（没快用完时「自动」档后台 15 分钟）
    #[tokio::test(start_paused = true)]
    async fn near_out_is_asked_every_5_minutes() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_used_percent.lock().unwrap() = 95.0;
        });
        advance(16 * 60).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(claude_times(&fetcher), vec![0, 300, 600, 900]);
    }

    /// 启动：菜单栏开着就取一次；Codex 会话记录够新（5 秒前）就不起 app-server（AC5）
    #[tokio::test(start_paused = true)]
    async fn startup_fetches_and_fresh_rollout_skips_app_server() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(1).await;
        let (host, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 1);
        assert_eq!(fetcher.count(Source::Rollout), 1);
        assert_eq!(fetcher.count(Source::AppServer), 0);
        let last = host.published.lock().unwrap().last().cloned().unwrap();
        assert!(last.agents.iter().all(|a| a.reading.is_some()));
        assert!(*host.saved.lock().unwrap() >= 2);
    }

    /// 重启：上次 1 分钟前刚起过 claude，启动时不再起（按记忆里的上次尝试算最短间隔）
    #[tokio::test(start_paused = true)]
    async fn restart_with_memo_does_not_spawn_claude_immediately() {
        let host = FakeHost::new();
        let fetcher = FakeFetcher::new(host.clone());
        let memo = ScheduleMemo {
            sources: vec![SourceMemo {
                agent: AgentId::ClaudeCode,
                source: Source::GetUsage,
                last_attempt: Some(T0 - 60),
                rate_limited_until: None,
            }],
            ..ScheduleMemo::default()
        };
        let (handle, rx) = Handle::channel();
        let task = tokio::spawn(run(
            rx,
            fetcher.clone(),
            host.clone(),
            menu_bar_on(),
            Vec::new(),
            memo,
            Vec::new(),
        ));
        advance(1).await;
        handle.send(Command::Shutdown);
        task.await.unwrap();
        assert_eq!(fetcher.count(Source::GetUsage), 0);
        assert_eq!(fetcher.count(Source::Rollout), 1, "本机会话记录照读");
        assert!(*host.memo_saved.lock().unwrap() >= 1, "取过数就存记忆");
    }

    /// 第一次交出的状态就已经按登录与安装判断过：没登录的 agent 不会先冒出来再消失（2026-09-29 代码评审）
    #[tokio::test(start_paused = true)]
    async fn first_publish_already_knows_availability() {
        let r = start(menu_bar_on(), |f, h| {
            *f.claude_cli.lock().unwrap() = Cli::NotSignedIn;
            *f.desktop_app.lock().unwrap() = true;
            *h.display_asleep.lock().unwrap() = true;
        });
        advance(1).await;
        let (host, _) = r.stop().await;
        let first = host.published.lock().unwrap().first().cloned().unwrap();
        let claude = first
            .agents
            .iter()
            .find(|a| a.agent == AgentId::ClaudeCode)
            .unwrap();
        assert_eq!(claude.status, UsageStatus::NotSignedIn);
        // 装了 Claude 桌面应用：第一次交出就带着（从没登录过、没装命令行时 Claude 块照样出，说没找到，#608）
        assert!(claude.desktop_app);
        let codex = first
            .agents
            .iter()
            .find(|a| a.agent == AgentId::Codex)
            .unwrap();
        assert!(!codex.desktop_app);
    }

    /// AC6：会话记录太旧（或没有）就在同一轮里退到 app-server
    #[tokio::test(start_paused = true)]
    async fn stale_rollout_falls_back_to_app_server_in_same_round() {
        let r = start(menu_bar_on(), |f, _| *f.rollout_age.lock().unwrap() = None);
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        let codex: Vec<_> = fetcher
            .calls()
            .into_iter()
            .filter(|c| c.0 == AgentId::Codex)
            .map(|c| c.1)
            .collect();
        assert_eq!(codex, vec![Source::Rollout, Source::AppServer]);
    }

    /// R6：菜单栏关着，后台不取；打开托盘才取
    #[tokio::test(start_paused = true)]
    async fn menu_bar_off_only_fetches_when_opened() {
        let r = start(UsageSettings::default(), |_, _| {});
        advance(3 * 3600).await;
        assert!(r.fetcher.calls().is_empty(), "关着时启动和后台都不取");
        r.handle.send(Command::Opened);
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 1);
        assert_eq!(fetcher.count(Source::Rollout), 1);
    }

    fn claude_times(fetcher: &FakeFetcher) -> Vec<i64> {
        fetcher
            .calls()
            .into_iter()
            .filter(|c| c.1 == Source::GetUsage)
            .map(|c| c.2 - T0)
            .collect()
    }

    /// AC13：选了固定 5 分钟档，get_usage 严格每 5 分钟一次
    #[tokio::test(start_paused = true)]
    async fn fixed_5_min_setting_runs_get_usage_every_5_minutes() {
        let settings = UsageSettings {
            refresh: Refresh::Every5,
            ..menu_bar_on()
        };
        let r = start(settings, |_, _| {});
        advance(3600 - 30).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(
            claude_times(&fetcher),
            (0..12).map(|i| i * 300).collect::<Vec<_>>()
        );
    }

    /// AC13b：「自动」档没人打开过（30 分钟一级），一小时里 get_usage 后台起 2 次
    #[tokio::test(start_paused = true)]
    async fn auto_setting_idle_runs_get_usage_every_30_min() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(3600 - 30).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(claude_times(&fetcher), vec![0, 1800]);
    }

    /// 屏幕睡着时一概不取；醒来补一次
    #[tokio::test(start_paused = true)]
    async fn display_asleep_pauses_then_wake_refreshes() {
        let r = start(menu_bar_on(), |_, h| {
            *h.display_asleep.lock().unwrap() = true
        });
        advance(2 * 3600).await;
        assert!(r.fetcher.calls().is_empty(), "{:?}", r.fetcher.calls());
        *r.host.display_asleep.lock().unwrap() = false;
        advance(61).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 1);
        assert_eq!(fetcher.count(Source::Rollout), 1);
    }

    /// 整机睡眠醒来补一次，不等下一个到点：睡了 10 分钟，离「自动」档 30 分钟的醒点还早，
    /// 只有睡醒检测会让本机文件（会话记录）再读一次（get_usage 仍受后台 15 分钟间隔约束）
    #[tokio::test(start_paused = true)]
    async fn machine_sleep_is_detected_and_refreshes() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(1).await;
        let before = r.fetcher.calls().len();
        *r.host.jump.lock().unwrap() = 10 * 60;
        advance(61).await;
        let (_, fetcher) = r.stop().await;
        let after: Vec<_> = fetcher.calls()[before..].iter().map(|c| c.1).collect();
        assert_eq!(after, vec![Source::Rollout]);
    }

    /// AC18：限流期间打开托盘、手动刷新都不起 claude
    #[tokio::test(start_paused = true)]
    async fn rate_limited_blocks_even_explicit_refresh() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_rate_limited.lock().unwrap() = true
        });
        // 启动时第一次被限流，退避 5 分钟；6 分钟时退避已过，手动刷新会跑第二次
        advance(6 * 60).await;
        r.handle.send(Command::Refresh(Some(UsageSubject::Agent(
            AgentId::ClaudeCode,
        ))));
        advance(1).await;
        assert_eq!(r.fetcher.count(Source::GetUsage), 2);
        // 第二次限流退避 10 分钟：3 分钟后再手动刷新，不跑
        advance(3 * 60).await;
        r.handle.send(Command::Refresh(Some(UsageSubject::Agent(
            AgentId::ClaudeCode,
        ))));
        r.handle.send(Command::Opened);
        advance(1).await;
        let (host, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 2);
        let last = host.published.lock().unwrap().last().cloned().unwrap();
        let claude = last
            .agents
            .iter()
            .find(|a| a.agent == AgentId::ClaudeCode)
            .unwrap();
        assert!(matches!(claude.status, UsageStatus::RateLimited { .. }));
    }

    /// 旧版 Claude Code（get_usage 回 Unsupported）：之后两小时后台不再起 claude，打开托盘也不起；
    /// 托盘一直写「版本可能太旧」；手动刷新起一次
    #[tokio::test(start_paused = true)]
    async fn unsupported_stops_background_probes_until_manual_refresh() {
        let settings = UsageSettings {
            refresh: Refresh::Every5,
            ..menu_bar_on()
        };
        let r = start(settings, |f, _| {
            *f.claude_unsupported.lock().unwrap() = true
        });
        advance(2 * 3600).await;
        r.handle.send(Command::Opened);
        r.handle
            .send(Command::Refresh(Some(UsageSubject::Agent(AgentId::Codex))));
        advance(1).await;
        assert_eq!(claude_times(&r.fetcher), vec![0]);
        let last = r.host.published.lock().unwrap().last().cloned().unwrap();
        let claude = last
            .agents
            .iter()
            .find(|a| a.agent == AgentId::ClaudeCode)
            .unwrap();
        assert_eq!(
            claude.status,
            UsageStatus::Failing {
                reason: FailReason::Unsupported
            }
        );

        r.handle.send(Command::Refresh(Some(UsageSubject::Agent(
            AgentId::ClaudeCode,
        ))));
        advance(1).await;
        assert_eq!(r.fetcher.count(Source::GetUsage), 2, "手动刷新起一次");
        // 还是旧版：又停下来
        advance(3600).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 2);
    }

    /// 「再试一次」：1 分钟前刚起过 claude，打开托盘照旧不起（5 分钟），点「再试一次」当场起一次——
    /// 只起一次（同一轮里不连跑），只碰这一个 agent；跑完才回话
    #[tokio::test(start_paused = true)]
    async fn retry_within_spacing_probes_immediately_once() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(60).await;
        r.handle.send(Command::Opened);
        advance(1).await;
        assert_eq!(r.fetcher.count(Source::GetUsage), 1, "打开托盘仍按 5 分钟");
        let before = r.fetcher.calls().len();
        r.handle
            .retry(UsageSubject::Agent(AgentId::ClaudeCode))
            .await
            .unwrap();
        assert_eq!(r.fetcher.count(Source::GetUsage), 2, "回话时已经取过");
        let after = r.fetcher.calls()[before..].to_vec();
        assert_eq!(after.len(), 1, "{after:?}");
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 2);
    }

    /// 「再试一次」在限流退避期间也不起 claude；没得跑也照样回话（界面上的「正在读取…」要收回）
    #[tokio::test(start_paused = true)]
    async fn retry_during_rate_limit_backoff_does_not_probe() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_rate_limited.lock().unwrap() = true
        });
        advance(60).await;
        r.handle
            .retry(UsageSubject::Agent(AgentId::ClaudeCode))
            .await
            .unwrap();
        let (_, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 1);
    }

    /// 按提供商的「再试一次」、刷新只碰这一家，不取任何 agent；名单里没有的提供商当场回话、什么都不取
    #[tokio::test(start_paused = true)]
    async fn provider_retry_and_refresh_touch_only_that_provider() {
        let r = start(menu_bar_on(), |f, _| {
            *f.providers.lock().unwrap() = Some(vec![entry("kimi-2", "fp1")]);
        });
        advance(60).await;
        let before = r.fetcher.calls().len();
        assert_eq!(r.fetcher.provider_calls().len(), 1, "启动时读一次");
        r.handle
            .retry(UsageSubject::Provider("kimi-2".into()))
            .await
            .unwrap();
        assert_eq!(r.fetcher.provider_calls().len(), 2, "再试一次不等 2 分钟");
        advance(150).await;
        r.handle.send(Command::Refresh(Some(UsageSubject::Provider(
            "kimi-2".into(),
        ))));
        advance(1).await;
        assert_eq!(r.fetcher.provider_calls().len(), 3);
        r.handle
            .retry(UsageSubject::Provider("gone".into()))
            .await
            .unwrap();
        let (_, fetcher) = r.stop().await;
        assert_eq!(fetcher.calls().len(), before, "没有取 agent");
        assert_eq!(fetcher.provider_calls().len(), 3);
    }

    /// 旧版 Claude Code 停下后台之后，「再试一次」不等间隔、当场再试（用户多半刚更新完）
    #[tokio::test(start_paused = true)]
    async fn retry_clears_unsupported_and_probes_within_spacing() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_unsupported.lock().unwrap() = true
        });
        advance(60).await;
        *r.fetcher.claude_unsupported.lock().unwrap() = false;
        r.handle
            .retry(UsageSubject::Agent(AgentId::ClaudeCode))
            .await
            .unwrap();
        let (host, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 2);
        let last = host.published.lock().unwrap().last().cloned().unwrap();
        let claude = last
            .agents
            .iter()
            .find(|a| a.agent == AgentId::ClaudeCode)
            .unwrap();
        assert_eq!(claude.status, UsageStatus::Ok);
    }

    /// 只刷一个 agent 时不碰另一个
    #[tokio::test(start_paused = true)]
    async fn manual_refresh_for_one_agent_only() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(10 * 60).await;
        let before = r.fetcher.calls().len();
        r.handle
            .send(Command::Refresh(Some(UsageSubject::Agent(AgentId::Codex))));
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        let after = &fetcher.calls()[before..];
        assert!(!after.is_empty());
        assert!(after.iter().all(|c| c.0 == AgentId::Codex), "{after:?}");
    }

    // ---------------- Claude 命令行不可用时（#606、#608）：取数链的外部结果 ----------------

    fn claude_view(host: &FakeHost) -> sophia_core::usage::format::UsageView {
        let state = host.published.lock().unwrap().last().cloned().unwrap();
        sophia_core::usage::format::usage_view(
            &state,
            &UsageSettings::default(),
            sophia_core::usage::PowerState::default(),
            host.now(),
        )
    }

    /// 产品负责人那次（#606）：存着旧账号的读数，命令行走 API Key——交出的每一次状态里都没有旧读数，
    /// Claude 一块写原因；命令行从不起 get_usage
    #[tokio::test(start_paused = true)]
    async fn owner_case_never_shows_old_account_reading() {
        let host = FakeHost::new();
        let fetcher = FakeFetcher::new(host.clone());
        *fetcher.claude_cli.lock().unwrap() = Cli::Api;
        let old = held(
            AgentId::ClaudeCode,
            Source::GetUsage,
            T0 - 86_400,
            13.0,
            key("org-old", "old"),
        );
        let (handle, rx) = Handle::channel();
        let task = tokio::spawn(run(
            rx,
            fetcher.clone(),
            host.clone(),
            menu_bar_on(),
            vec![old],
            ScheduleMemo::default(),
            Vec::new(),
        ));
        advance(1).await;
        handle.send(Command::Shutdown);
        task.await.unwrap();
        assert_eq!(fetcher.count(Source::GetUsage), 0);
        for state in host.published.lock().unwrap().iter() {
            assert!(
                state
                    .agents
                    .iter()
                    .filter_map(|a| a.reading.as_ref())
                    .all(|r| r.observed_at != T0 - 86_400),
                "{state:?}"
            );
        }
        let last = last_state(&host);
        let claude: Vec<_> = last
            .agents
            .iter()
            .filter(|a| a.agent == AgentId::ClaudeCode)
            .collect();
        assert_eq!(claude.len(), 1);
        assert_eq!(claude[0].reading, None);
        assert_eq!(claude[0].status, failing(FailReason::UsesApi));
    }

    /// #686：要用的 Claude Code 太旧——认账号时就停下，命令行不起 get_usage；Claude 一块写「要更新」，不说没登录
    #[tokio::test(start_paused = true)]
    async fn outdated_claude_never_fetches_and_says_update() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_cli.lock().unwrap() = Cli::Outdated;
        });
        advance(1).await;
        let (host, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 0);
        let last = last_state(&host);
        let claude: Vec<_> = last
            .agents
            .iter()
            .filter(|a| a.agent == AgentId::ClaudeCode)
            .collect();
        assert_eq!(claude.len(), 1);
        assert_eq!(claude[0].reading, None);
        assert_eq!(claude[0].status, failing(FailReason::Outdated));
    }

    /// 取数前后各认一次账号；取到一半换了账号，这次的结果丢掉，新账号的块不拿旧账号的数
    #[tokio::test(start_paused = true)]
    async fn account_change_during_fetch_drops_result() {
        let r = start(menu_bar_on(), |f, _| {
            *f.switch_during_get_usage.lock().unwrap() = Some(bob());
        });
        advance(1).await;
        let (host, fetcher) = r.stop().await;
        assert_eq!(fetcher.count(Source::GetUsage), 1);
        let last = last_state(&host);
        let claude = last
            .agents
            .iter()
            .find(|a| a.agent == AgentId::ClaudeCode)
            .unwrap();
        assert_eq!(claude.account.as_ref().unwrap().key, key("org-b", "bob"));
        assert_eq!(claude.reading, None);
    }

    /// 菜单栏关着：不起 `claude auth status`，打开托盘才认
    #[tokio::test(start_paused = true)]
    async fn menu_bar_off_does_not_identify_claude_until_opened() {
        let r = start(UsageSettings::default(), |_, _| {});
        advance(3 * 3600).await;
        assert_eq!(*r.fetcher.claude_identified.lock().unwrap(), 0);
        r.handle.send(Command::Opened);
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        assert!(*fetcher.claude_identified.lock().unwrap() >= 1);
    }

    /// 认账号的次数：启动认一次；每次起 get_usage 前后各认一次（同一轮开头刚认过就不重认）；两轮之间不起
    #[tokio::test(start_paused = true)]
    async fn identify_cadence() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(1).await;
        assert_eq!(r.fetcher.count(Source::GetUsage), 1);
        let identified = |r: &Running| *r.fetcher.claude_identified.lock().unwrap();
        assert_eq!(identified(&r), 2, "启动认一次，取完认一次");
        advance(25 * 60).await;
        assert_eq!(identified(&r), 2, "两轮之间不起 claude");
        advance(6 * 60).await;
        assert_eq!(r.fetcher.count(Source::GetUsage), 2);
        assert_eq!(identified(&r), 4, "这一轮开头认一次，取完认一次");
        r.stop().await;
    }

    /// 命令行没登录（#608）：不起 claude、不读别处；Claude 块照出，不进菜单栏默认名单，原因行写没登录、
    /// 给「登录 Claude Code」
    #[tokio::test(start_paused = true)]
    async fn cli_signed_out_offers_sign_in() {
        let r = start(menu_bar_on(), |f, _| {
            *f.claude_cli.lock().unwrap() = Cli::NotSignedIn
        });
        advance(3600 - 30).await;
        let (host, fetcher) = r.stop().await;
        let claude_calls = fetcher
            .calls()
            .iter()
            .filter(|c| c.0 == AgentId::ClaudeCode)
            .count();
        assert_eq!(claude_calls, 0);
        let view = claude_view(&host);
        assert_eq!(view.signed_in, vec![UsageSubject::Agent(AgentId::Codex)]);
        let claude = view
            .items
            .iter()
            .find(|t| t.key == UsageSubject::Agent(AgentId::ClaudeCode))
            .unwrap();
        assert_eq!(
            claude.connect,
            Some(sophia_core::usage::format::ConnectAction::Offer)
        );
        assert!(claude.windows.is_empty());
    }
    // ---------------- 模型提供商的编程套餐额度（#325，四家接口未实测 / unverified） ----------------

    fn plan_window(used: f64) -> sophia_core::usage::plan::PlanWindow {
        sophia_core::usage::plan::PlanWindow {
            window: Window {
                key: "session".into(),
                kind: WindowKind::Session,
                used_percent: used,
                resets_at: None,
                window_minutes: Some(300),
                severity: Severity::Normal,
                active: false,
            },
            used: Some(used),
            limit: Some(100.0),
        }
    }

    fn entry(id: &str, fingerprint: &str) -> PlanEntry {
        PlanEntry {
            id: id.into(),
            name: format!("{id} name"),
            brand: "kimi".into(),
            fingerprint: fingerprint.into(),
        }
    }

    fn last_state(host: &FakeHost) -> UsageState {
        host.published.lock().unwrap().last().cloned().unwrap()
    }

    fn view_of(host: &FakeHost) -> sophia_core::usage::format::UsageView {
        sophia_core::usage::format::usage_view(
            &last_state(host),
            &menu_bar_on(),
            sophia_core::usage::PowerState::default(),
            host.now(),
        )
    }

    /// 认得出的提供商当作一项：启动时读一次，读到的窗口进状态、用量视图与菜单栏（排在 agent 之后），并存盘
    #[tokio::test(start_paused = true)]
    async fn provider_is_fetched_and_shown_unverified() {
        let r = start(menu_bar_on(), |f, _| {
            *f.providers.lock().unwrap() = Some(vec![entry("kimi", "fp1")]);
        });
        advance(1).await;
        let (host, fetcher) = r.stop().await;
        assert_eq!(fetcher.provider_calls(), vec![("kimi".to_string(), T0)]);
        let state = last_state(&host);
        assert_eq!(state.providers.len(), 1);
        assert_eq!(state.providers[0].name, "kimi name");
        assert!(state.providers[0].reading.is_some());
        let view = view_of(&host);
        let keys: Vec<_> = view.items.iter().map(|i| i.key.key()).collect();
        assert_eq!(
            keys,
            vec!["agent:claude-code", "agent:codex", "provider:kimi"]
        );
        let saved = host
            .providers_saved
            .lock()
            .unwrap()
            .last()
            .cloned()
            .unwrap();
        assert_eq!(saved[0].fingerprint, "fp1");
        assert!(saved[0].reading.is_some());
    }

    /// 「自动」档没人打开过：提供商跟着后台 30 分钟一醒（2 分钟只是最短间隔）
    #[tokio::test(start_paused = true)]
    async fn provider_follows_refresh_cadence_unverified() {
        let r = start(menu_bar_on(), |f, _| {
            *f.providers.lock().unwrap() = Some(vec![entry("kimi", "fp1")]);
        });
        advance(3600 - 30).await;
        let (_, fetcher) = r.stop().await;
        let times: Vec<_> = fetcher.provider_calls().iter().map(|c| c.1 - T0).collect();
        assert_eq!(times, vec![0, 1800]);
    }

    /// 新加一家：名单变了的通知只让提供商读一次，不顺带起 agent 的进程
    #[tokio::test(start_paused = true)]
    async fn provider_added_is_fetched_after_notice_unverified() {
        let r = start(menu_bar_on(), |_, _| {});
        advance(60).await;
        let agent_calls = r.fetcher.calls().len();
        *r.fetcher.providers.lock().unwrap() = Some(vec![entry("glm", "fp1")]);
        r.handle.send(Command::Providers);
        advance(1).await;
        let (host, fetcher) = r.stop().await;
        assert_eq!(fetcher.provider_calls().len(), 1);
        assert_eq!(fetcher.calls().len(), agent_calls);
        assert!(view_of(&host)
            .items
            .iter()
            .any(|i| i.key == UsageSubject::Provider("glm".into())));
    }

    /// 菜单栏关着：名单变了只重读名单、交出新状态，不联网（打开托盘或用量页时才读）
    #[tokio::test(start_paused = true)]
    async fn provider_notice_with_menu_bar_off_does_not_fetch_unverified() {
        let r = start(UsageSettings::default(), |_, _| {});
        advance(60).await;
        *r.fetcher.providers.lock().unwrap() = Some(vec![entry("glm", "fp1")]);
        r.handle.send(Command::Providers);
        advance(1).await;
        assert!(r.fetcher.provider_calls().is_empty());
        assert_eq!(last_state(&r.host).providers.len(), 1);
        r.handle.send(Command::Opened);
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(fetcher.provider_calls().len(), 1);
    }

    /// 删掉一家：状态、用量视图、菜单栏、存盘的记录里都没有它了
    #[tokio::test(start_paused = true)]
    async fn removed_provider_is_cleared_everywhere_unverified() {
        let r = start(menu_bar_on(), |f, _| {
            *f.providers.lock().unwrap() = Some(vec![entry("kimi", "fp1"), entry("glm", "fp2")]);
        });
        advance(1).await;
        assert_eq!(last_state(&r.host).providers.len(), 2);
        *r.fetcher.providers.lock().unwrap() = Some(vec![entry("glm", "fp2")]);
        r.handle.send(Command::Providers);
        advance(1).await;
        let (host, _) = r.stop().await;
        let state = last_state(&host);
        assert_eq!(
            state
                .providers
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            vec!["glm"]
        );
        let view = view_of(&host);
        let gone = UsageSubject::Provider("kimi".into());
        assert!(view.items.iter().all(|i| i.key != gone));
        assert!(view.menu_bar.segments.iter().all(|s| s.key != gone));
        let saved = host
            .providers_saved
            .lock()
            .unwrap()
            .last()
            .cloned()
            .unwrap();
        assert_eq!(
            saved
                .iter()
                .map(|r| r.provider.as_str())
                .collect::<Vec<_>>(),
            vec!["glm"]
        );
    }

    /// 名单读不出（设置或密钥文件坏了）：照旧用上一份，读数不当成删了
    #[tokio::test(start_paused = true)]
    async fn unreadable_provider_list_keeps_the_last_one_unverified() {
        let r = start(menu_bar_on(), |f, _| {
            *f.providers.lock().unwrap() = Some(vec![entry("kimi", "fp1")]);
        });
        advance(1).await;
        *r.fetcher.providers.lock().unwrap() = None;
        r.handle.send(Command::Providers);
        advance(1).await;
        let (host, _) = r.stop().await;
        assert_eq!(last_state(&host).providers.len(), 1);
        assert!(last_state(&host).providers[0].reading.is_some());
    }

    /// 按量付费的密钥：读到「没有套餐额度」后不出这一项、不再请求（后台、打开、手动刷新、再试一次都不）；
    /// 换了密钥（指纹变了）才再试
    #[tokio::test(start_paused = true)]
    async fn pay_as_you_go_key_is_not_requested_again_unverified() {
        let settings = UsageSettings {
            refresh: Refresh::Every5,
            ..menu_bar_on()
        };
        let r = start(settings, |f, _| {
            *f.providers.lock().unwrap() = Some(vec![entry("payg", "fp1")]);
            *f.provider_outcome.lock().unwrap() = PlanFetch::NoPlanQuota;
        });
        advance(3600).await;
        r.handle.send(Command::Opened);
        r.handle.send(Command::Refresh(Some(UsageSubject::Provider(
            "payg".into(),
        ))));
        advance(1).await;
        r.handle
            .retry(UsageSubject::Provider("payg".into()))
            .await
            .unwrap();
        assert_eq!(r.fetcher.provider_calls().len(), 1);
        assert!(view_of(&r.host)
            .items
            .iter()
            .all(|i| i.kind != sophia_core::usage::format::UsageItemKind::Provider));
        let saved = r
            .host
            .providers_saved
            .lock()
            .unwrap()
            .last()
            .cloned()
            .unwrap();
        assert!(saved[0].no_plan_quota);

        *r.fetcher.providers.lock().unwrap() = Some(vec![entry("payg", "fp2")]);
        r.handle.send(Command::Providers);
        advance(1).await;
        let (_, fetcher) = r.stop().await;
        assert_eq!(fetcher.provider_calls().len(), 2, "换了密钥再试一次");
    }

    /// 重启：存下的「没有套餐额度」指纹对得上就不请求；对不上（重启前换了密钥）就请求
    #[tokio::test(start_paused = true)]
    async fn restart_remembers_no_plan_quota_by_fingerprint_unverified() {
        for (stored, want) in [("fp1", 0), ("old", 1)] {
            let host = FakeHost::new();
            let fetcher = FakeFetcher::new(host.clone());
            *fetcher.providers.lock().unwrap() = Some(vec![entry("payg", "fp1")]);
            let records = vec![ProviderRecord {
                provider: "payg".into(),
                fingerprint: stored.into(),
                reading: None,
                last_attempt: Some(T0 - 3600),
                rate_limited_until: None,
                rate_limit_streak: 0,
                no_plan_quota: true,
            }];
            let (handle, rx) = Handle::channel();
            let task = tokio::spawn(run(
                rx,
                fetcher.clone(),
                host.clone(),
                menu_bar_on(),
                Vec::new(),
                ScheduleMemo::default(),
                records,
            ));
            advance(1).await;
            handle.send(Command::Shutdown);
            task.await.unwrap();
            assert_eq!(fetcher.provider_calls().len(), want, "存的指纹 {stored}");
        }
    }

    /// 没读到新数：照旧留着上一次的读数，记下原因与原文；读到了清掉原因
    #[test]
    fn provider_failure_keeps_last_reading_unverified() {
        let mut t = Tracker::new(vec![], ScheduleMemo::default());
        t.sync_providers(Some(vec![entry("kimi", "fp1")]));
        t.record_provider("kimi", T0, PlanFetch::Windows(vec![plan_window(30.0)]));
        t.record_provider(
            "kimi",
            T0 + 600,
            PlanFetch::Failed {
                kind: UsageProblemKind::InvalidKey,
                detail: "GET https://api.kimi.com/coding/v1/usages → 401 · direct".into(),
            },
        );
        let p = t.state(T0).providers.remove(0);
        assert_eq!(p.reading.as_ref().unwrap().observed_at, T0);
        assert_eq!(
            p.problem.as_ref().unwrap().kind,
            UsageProblemKind::InvalidKey
        );
        assert_eq!(p.attempted_at, Some(T0 + 600));
        t.record_provider(
            "kimi",
            T0 + 900,
            PlanFetch::Windows(vec![plan_window(40.0)]),
        );
        let p = t.state(T0).providers.remove(0);
        assert_eq!(p.problem, None);
        assert_eq!(p.reading.unwrap().observed_at, T0 + 900);
    }

    /// 余额（#351）：读到了换上新数（没有窗口、带余额），清掉上一次的原因；没读到照旧留着上一次的余额
    #[test]
    fn provider_balance_is_recorded_as_the_reading_unverified() {
        let mut t = Tracker::new(vec![], ScheduleMemo::default());
        t.sync_providers(Some(vec![entry("ds", "fp1")]));
        t.record_provider(
            "ds",
            T0,
            PlanFetch::Failed {
                kind: UsageProblemKind::Network,
                detail: String::new(),
            },
        );
        let balance = sophia_core::usage::plan::Balance {
            currency: "CNY".into(),
            total: 23.5,
            granted: Some(10.0),
            topped_up: Some(13.5),
            available: true,
        };
        t.record_provider("ds", T0 + 60, PlanFetch::Balance(balance.clone()));
        let p = t.state(T0).providers.remove(0);
        assert_eq!(p.problem, None);
        let reading = p.reading.unwrap();
        assert_eq!(reading.observed_at, T0 + 60);
        assert!(reading.windows.is_empty());
        assert_eq!(reading.balance, Some(balance.clone()));
        t.record_provider(
            "ds",
            T0 + 600,
            PlanFetch::Failed {
                kind: UsageProblemKind::InvalidKey,
                detail: String::new(),
            },
        );
        let p = t.state(T0).providers.remove(0);
        assert_eq!(p.reading.unwrap().balance, Some(balance));
    }

    /// 限流：服务端给了时间就等到那时，没给按 5 分钟起翻倍退避；退避期间不调度；读到新数清零
    #[test]
    fn provider_rate_limit_backs_off_unverified() {
        let mut t = Tracker::new(vec![], ScheduleMemo::default());
        t.sync_providers(Some(vec![entry("kimi", "fp1")]));
        let limited = |until| PlanFetch::RateLimited {
            until,
            detail: "GET … → 429".into(),
        };
        t.record_provider("kimi", T0, limited(None));
        let until = |t: &Tracker| t.schedule_providers()[0].sources[0].rate_limited_until;
        assert_eq!(until(&t), Some(T0 + 300));
        assert_eq!(t.state(T0).providers[0].rate_limited_until, Some(T0 + 300));
        t.record_provider("kimi", T0 + 300, limited(None));
        assert_eq!(until(&t), Some(T0 + 300 + 600));
        t.record_provider("kimi", T0 + 900, limited(Some(T0 + 4000)));
        assert_eq!(until(&t), Some(T0 + 4000), "服务端给的时间照用");
        t.record_provider(
            "kimi",
            T0 + 4000,
            PlanFetch::Windows(vec![plan_window(1.0)]),
        );
        assert_eq!(until(&t), None);
        t.record_provider("kimi", T0 + 5000, limited(None));
        assert_eq!(
            until(&t),
            Some(T0 + 5000 + 300),
            "读到过新数，退避回到 5 分钟"
        );
    }

    /// 换了密钥或地址（指纹变了）：这一家的读数与记忆整个作废；改名只换名字
    #[test]
    fn provider_fingerprint_change_resets_the_track_unverified() {
        let mut t = Tracker::new(vec![], ScheduleMemo::default());
        t.sync_providers(Some(vec![entry("kimi", "fp1")]));
        t.record_provider("kimi", T0, PlanFetch::Windows(vec![plan_window(30.0)]));
        let mut renamed = entry("kimi", "fp1");
        renamed.name = "Kimi 公司".into();
        assert!(!t.sync_providers(Some(vec![renamed])));
        let p = t.state(T0).providers.remove(0);
        assert_eq!(p.name, "Kimi 公司");
        assert!(p.reading.is_some());
        assert!(t.sync_providers(Some(vec![entry("kimi", "fp2")])));
        let p = t.state(T0).providers.remove(0);
        assert!(p.reading.is_none());
        assert_eq!(t.schedule_providers()[0].sources[0].last_attempt, None);
    }
}
