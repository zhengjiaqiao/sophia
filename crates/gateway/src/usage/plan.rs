//! 读模型提供商的编程套餐额度（#325，spec #322）与按量付费账户的余额（#351）：提供商名单与密钥经 `model_providers::book`，
//! 按 core `usage::plan::detect_plan_source` 认出的候选地址依次请求，返回交给 core 的 `parse_plan_response` 归类。
//!
//! - 只认各家的官方域名（套餐：Kimi、智谱、Z.ai、MiniMax；余额：DeepSeek、Kimi 开放平台、硅基流动），
//!   请求地址由 core 按认出的厂商给出，不发往用户填的任意主机；
//!   测试里换成本机假服务器走的是只在测试里有的注入点（[`tests`] 里的 `at_origin`）。
//! - HTTP 客户端经 `runtime::follow_system_proxy`（跟随系统代理，同调模型与路由转发，#569），不跟随重定向
//!   （请求带着密钥），整次请求 [`PLAN_TIMEOUT`] 超时。
//! - 密钥只在内存里用；落盘、交给调度的只有「请求地址 + 密钥」的不可逆指纹（[`fingerprint`]）。
//! - 技术原文（「!」里）：请求方法与地址、状态码、返回体开头、走直连还是代理；抹掉密钥、去隐私。
//!
//! 各家接口全部「未实测」（unverified）。
use crate::provider;
use crate::router::ProxyFn;
use crate::translate::anthropic::retry_after_seconds;
use sophia_core::model_providers::ModelProviders;
use sophia_core::report::{self, Kind};
use sophia_core::usage::plan::{
    detect_plan_source, parse_plan_response, Balance, PlanMethod, PlanOutcome, PlanRequest,
    PlanSource, PlanWindow,
};
use sophia_core::usage::UsageProblemKind;
use std::path::Path;
use std::time::Duration;

/// 一次读额度（一个候选地址）最多等多久：连接、等响应、读返回体合计
pub const PLAN_TIMEOUT: Duration = Duration::from_secs(15);

/// 调度要读额度的一家：认得出编程套餐或余额接口、有密钥的提供商（按提供商列表的顺序）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanEntry {
    /// 提供商列表里的 id
    pub id: String,
    /// 提供商列表里的名称
    pub name: String,
    /// 取标志用的预设 id；手填地址的为空串
    pub brand: String,
    /// 「请求地址 + 密钥」的指纹（[`fingerprint`]）：变了就是换了密钥或地址
    pub fingerprint: String,
}

/// 读一家额度的结果
#[derive(Debug, Clone, PartialEq)]
pub enum PlanFetch {
    /// 读到额度窗口
    Windows(Vec<PlanWindow>),
    /// 读到账户余额（#351）
    Balance(Balance),
    /// 没有额度可读（按量付费、团队版的密钥没有套餐额度；硅基流动停用了余额查询）：这一项不出现，
    /// 换密钥或地址之前不再请求
    NoPlanQuota,
    /// 被限流；`until` 是服务端给的截止时刻（没给为 None，调度按 5 分钟起退避）
    RateLimited { until: Option<i64>, detail: String },
    /// 别的没读到：密钥无效、套餐过期、连不上 / 超时、别的
    Failed {
        kind: UsageProblemKind,
        detail: String,
    },
}

/// 「请求地址 + 密钥」的不可逆指纹：sha256 的前 8 字节（16 位十六进制）。只用来判断「换没换密钥或地址」，
/// 不能还原出密钥。地址取认出后的第一个候选（同一家改了地址的写法，比如补没补 `/v1`，指纹不变）
pub fn fingerprint(source: &PlanSource, key: &str) -> String {
    use sha2::{Digest, Sha256};
    let url = source
        .candidates
        .first()
        .map(|c| c.url.as_str())
        .unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(url.as_bytes());
    hasher.update(b"\n");
    hasher.update(key.as_bytes());
    hasher
        .finalize()
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// 名单里认得出编程套餐或余额接口、有密钥的提供商，按名单顺序。`key_of` 读一家的密钥（没有为 `Ok(None)`）。
/// 读不出某一家的密钥（密钥文件坏了）时整份返回 None：调度照旧用上一份名单，不把读数当成删了
pub fn entries<E>(
    list: &ModelProviders,
    key_of: impl Fn(&str) -> Result<Option<String>, E>,
) -> Option<Vec<PlanEntry>> {
    let mut out = Vec::new();
    for p in &list.providers {
        let Some(source) = detect_plan_source(&p.base_url) else {
            continue;
        };
        let Some(key) = key_of(&p.id).ok()? else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        out.push(PlanEntry {
            id: p.id.clone(),
            name: p.name.clone(),
            brand: p.preset.clone().unwrap_or_default(),
            fingerprint: fingerprint(&source, key),
        });
    }
    Some(out)
}

/// 数据目录（settings.json 与 secrets.json 所在）里的名单：读不出返回 None（调度保留上一份）
pub fn entries_in(store_dir: &Path) -> Option<Vec<PlanEntry>> {
    let book = sophia_core::model_providers::book::Book::new(store_dir);
    let list = match book.load() {
        Ok(list) => list,
        Err(e) => {
            log::warn!("plan-quota: read provider list failed: {e}");
            return None;
        }
    };
    let found = entries(&list, |id| book.key(id));
    if found.is_none() {
        log::warn!("plan-quota: read provider keys failed");
    }
    found
}

/// 读名单里 `id` 这一家的额度：地址与密钥此刻现读（调度只记指纹，不拿密钥）。这一家没了、没了密钥、
/// 不再认得出是编程套餐或余额接口（名单刚改过），按「别的」返回，下一轮调度重读名单时就不再有它
pub async fn fetch_by_id(store_dir: &Path, id: &str, now: i64) -> PlanFetch {
    let book = sophia_core::model_providers::book::Book::new(store_dir);
    let found = book
        .load()
        .ok()
        .and_then(|list| list.provider(id).map(|p| p.base_url.clone()))
        .and_then(|base| detect_plan_source(&base))
        .zip(book.key(id).ok().flatten());
    let Some((source, key)) = found else {
        return PlanFetch::Failed {
            kind: UsageProblemKind::Other,
            detail: format!("provider {id} is no longer a coding plan with a key"),
        };
    };
    let _ = rustls::crypto::ring::default_provider().install_default();
    // 客户端跟随系统代理；同一份解析（进程内共用）再拿来给原文写「直连还是代理」
    let resolve = crate::runtime::system_proxy();
    let client = match crate::runtime::follow_system_proxy(
        provider::client_builder_defaults().timeout(PLAN_TIMEOUT),
    )
    .build()
    {
        Ok(client) => client,
        Err(e) => {
            report::capture_internal(&format!("plan-quota client: {e}"));
            return PlanFetch::Failed {
                kind: UsageProblemKind::Other,
                detail: e.to_string(),
            };
        }
    };
    fetch(&client, &resolve, &source, key.trim(), now).await
}

/// 一个候选地址的结果：`unreadable` 是 2xx 却解析不出来时的原因（接口改了：Sophia 的事，上报事件）
struct Attempt {
    fetch: PlanFetch,
    unreadable: Option<String>,
}

/// 结果的优先次序：两个候选（MiniMax）都没拿到窗口时，交说得最具体的那个
fn rank(fetch: &PlanFetch) -> u8 {
    match fetch {
        PlanFetch::Windows(_) | PlanFetch::Balance(_) => 0,
        PlanFetch::NoPlanQuota => 1,
        PlanFetch::Failed {
            kind: UsageProblemKind::PlanExpired,
            ..
        } => 2,
        PlanFetch::Failed {
            kind: UsageProblemKind::InvalidKey,
            ..
        } => 3,
        PlanFetch::RateLimited { .. } => 4,
        PlanFetch::Failed {
            kind: UsageProblemKind::Network,
            ..
        } => 5,
        PlanFetch::Failed { .. } => 6,
    }
}

fn detail_of(fetch: &PlanFetch) -> Option<&str> {
    match fetch {
        PlanFetch::RateLimited { detail, .. } | PlanFetch::Failed { detail, .. } => Some(detail),
        PlanFetch::Windows(_) | PlanFetch::Balance(_) | PlanFetch::NoPlanQuota => None,
    }
}

/// 按候选的顺序依次请求，第一个拿到窗口（或余额）的为准；都没拿到时取说得最具体的那个，技术原文把每个候选的都带上。
/// 外部原因计数，2xx 却解析不出来的收一条内部事件
async fn fetch(
    client: &reqwest::Client,
    resolve: &ProxyFn,
    source: &PlanSource,
    key: &str,
    now: i64,
) -> PlanFetch {
    let mut tried: Vec<Attempt> = Vec::new();
    for request in &source.candidates {
        let attempt = attempt(client, resolve, source, request, key, now).await;
        if matches!(attempt.fetch, PlanFetch::Windows(_) | PlanFetch::Balance(_)) {
            return attempt.fetch;
        }
        tried.push(attempt);
    }
    let details: Vec<&str> = tried.iter().filter_map(|a| detail_of(&a.fetch)).collect();
    let joined = details.join("\n\n");
    let Some(best) = tried.iter().min_by_key(|a| rank(&a.fetch)) else {
        return PlanFetch::Failed {
            kind: UsageProblemKind::Other,
            detail: String::new(),
        };
    };
    match &best.unreadable {
        Some(reason) => report::capture_internal(&provider::detail_text(
            &format!("plan-quota {:?} unreadable: {reason}", source.provider),
            key,
        )),
        None => match &best.fetch {
            PlanFetch::Windows(_) | PlanFetch::Balance(_) | PlanFetch::NoPlanQuota => {}
            PlanFetch::RateLimited { .. } => report::count(Kind::Upstream),
            PlanFetch::Failed { kind, .. } => report::count(match kind {
                UsageProblemKind::InvalidKey => Kind::Auth,
                UsageProblemKind::Network => Kind::Network,
                _ => Kind::Upstream,
            }),
        },
    }
    match &best.fetch {
        PlanFetch::RateLimited { until, .. } => PlanFetch::RateLimited {
            until: *until,
            detail: joined,
        },
        PlanFetch::Failed { kind, .. } => PlanFetch::Failed {
            kind: *kind,
            detail: joined,
        },
        other => other.clone(),
    }
}

/// 这个地址按系统设置走直连还是代理（只写代理的主机与端口，不带账号）
fn route(resolve: &ProxyFn, url: &str) -> String {
    let Ok(parsed) = url::Url::parse(url) else {
        return "direct".to_owned();
    };
    match resolve(&parsed) {
        Some(proxy) => format!(
            "via proxy {}:{}",
            proxy.host_str().unwrap_or("?"),
            proxy.port_or_known_default().unwrap_or(0)
        ),
        None => "direct".to_owned(),
    }
}

fn method_name(method: PlanMethod) -> &'static str {
    match method {
        PlanMethod::Get => "GET",
        PlanMethod::Post => "POST",
    }
}

/// 收到状态码时的原文：`GET <地址> → 401 Unauthorized · direct`，换行接返回体开头（抹密钥、去隐私）
fn status_detail(
    request: &PlanRequest,
    status: reqwest::StatusCode,
    retry_after: Option<&str>,
    body: &[u8],
    key: &str,
    route: &str,
) -> String {
    let mut line = format!(
        "{} {} → {} {} · {route}",
        method_name(request.method),
        request.url,
        status.as_u16(),
        status.canonical_reason().unwrap_or_default()
    );
    if let Some(value) = retry_after {
        line.push_str(&format!(" · Retry-After: {value}"));
    }
    let mut detail = provider::detail_text(&line, key);
    let body = provider::body_detail(body, key);
    if !body.is_empty() {
        detail.push('\n');
        detail.push_str(&body);
    }
    detail
}

/// 发不出去、读不完时的原文：`GET <地址> → <错误链> · direct`
fn send_detail(request: &PlanRequest, error: &reqwest::Error, key: &str, route: &str) -> String {
    provider::detail_text(
        &format!(
            "{} {} → {} · {route}",
            method_name(request.method),
            request.url,
            provider::send_error_text(error)
        ),
        key,
    )
}

fn network(detail: String) -> Attempt {
    Attempt {
        fetch: PlanFetch::Failed {
            kind: UsageProblemKind::Network,
            detail,
        },
        unreadable: None,
    }
}

/// 请求一个候选地址。状态码的分类同 #253 的网络分类（`src-tauri/src/net_kind.rs` 的 `of_status`）：429、
/// 带 `Retry-After` 的 403 是限流，408 / 504 是超时；其余交给 core 按厂商解析
async fn attempt(
    client: &reqwest::Client,
    resolve: &ProxyFn,
    source: &PlanSource,
    request: &PlanRequest,
    key: &str,
    now: i64,
) -> Attempt {
    let route = route(resolve, &request.url);
    let builder = match request.method {
        PlanMethod::Get => client.get(&request.url),
        PlanMethod::Post => client
            .post(&request.url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body("{}"),
    };
    let response = builder
        .header(reqwest::header::AUTHORIZATION, source.authorization(key))
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await;
    let response = match response {
        Ok(response) => response,
        Err(e) => return network(send_detail(request, &e, key, &route)),
    };
    let status = response.status();
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    let retry_after = header("retry-after");
    let retry_after_ms = header("retry-after-ms");
    let code = status.as_u16();
    if code == 429 || (code == 403 && retry_after.is_some()) {
        let until = retry_after_seconds(
            retry_after.as_deref(),
            retry_after_ms.as_deref(),
            std::time::SystemTime::now(),
        )
        .map(|secs| now.saturating_add(i64::try_from(secs).unwrap_or(i64::MAX)));
        let body = provider::body_head(response).await;
        return Attempt {
            fetch: PlanFetch::RateLimited {
                until,
                detail: status_detail(request, status, retry_after.as_deref(), &body, key, &route),
            },
            unreadable: None,
        };
    }
    if code == 408 || code == 504 {
        let body = provider::body_head(response).await;
        return network(status_detail(request, status, None, &body, key, &route));
    }
    let body = match response.bytes().await {
        Ok(body) => body,
        Err(e) => return network(send_detail(request, &e, key, &route)),
    };
    let detail = || status_detail(request, status, None, &body, key, &route);
    let value = serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
    let failed = |kind| PlanFetch::Failed {
        kind,
        detail: detail(),
    };
    match parse_plan_response(source.provider, code, &value, now) {
        PlanOutcome::Windows(windows) => Attempt {
            fetch: PlanFetch::Windows(windows),
            unreadable: None,
        },
        PlanOutcome::Balance(balance) => Attempt {
            fetch: PlanFetch::Balance(balance),
            unreadable: None,
        },
        PlanOutcome::NoPlanQuota => Attempt {
            fetch: PlanFetch::NoPlanQuota,
            unreadable: None,
        },
        PlanOutcome::KeyRejected => Attempt {
            fetch: failed(UsageProblemKind::InvalidKey),
            unreadable: None,
        },
        PlanOutcome::PlanExpired => Attempt {
            fetch: failed(UsageProblemKind::PlanExpired),
            unreadable: None,
        },
        PlanOutcome::ParseFailed { reason } => Attempt {
            fetch: PlanFetch::Failed {
                kind: UsageProblemKind::Other,
                detail: format!("{}\n{}", detail(), provider::detail_text(&reason, key)),
            },
            unreadable: status.is_success().then_some(reason),
        },
    }
}

#[cfg(test)]
mod tests;
