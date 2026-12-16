//! 读额度的外部行为：本机假服务器扮四家套餐接口与三家余额接口（全部未实测 / unverified：返回形态取自竞品与官方命令行源码，
//! 见 core `usage::plan` 的测试夹具出处）。请求地址由 core 按真实主机名认出，测试经 [`at_origin`] 换到本机，
//! 生产代码没有这个入口
use super::*;
use bytes::Bytes;
use http_body_util::Full;
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::json;
use sophia_core::model_providers::Provider;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;

const NOW: i64 = 1_790_000_000;
const KEY: &str = "sk-test-secret-0123456789";

/// 假服务器收到的一次请求：方法、路径、`Authorization`
type Seen = Arc<Mutex<Vec<(String, String, String)>>>;

/// 只在测试里有的地址注入点：把认出的候选地址换到本机假服务器，路径与方法不变
fn at_origin(mut source: PlanSource, origin: &str) -> PlanSource {
    for c in &mut source.candidates {
        let rest = c.url.split_once("://").unwrap().1;
        let path = &rest[rest.find('/').unwrap_or(rest.len())..];
        c.url = format!("{origin}{path}");
    }
    source
}

fn client(timeout: Duration) -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    provider::client_builder_defaults()
        .no_proxy()
        .timeout(timeout)
        .build()
        .unwrap()
}

fn direct() -> ProxyFn {
    Arc::new(|_| None)
}

fn reply(status: u16, headers: &[(&str, &str)], body: &str) -> Response<Full<Bytes>> {
    let mut b = Response::builder().status(StatusCode::from_u16(status).unwrap());
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Full::new(Bytes::from(body.to_string()))).unwrap()
}

/// 起一个本机假服务器：`answer(方法, 路径)` 给回复；记下每次请求
async fn server<F>(answer: F) -> (String, Seen)
where
    F: Fn(&str, &str) -> Response<Full<Bytes>> + Clone + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen: Seen = Arc::default();
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let answer = answer.clone();
            let log = log.clone();
            tokio::spawn(async move {
                let service = service_fn(move |req: Request<Incoming>| {
                    let auth = req
                        .headers()
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_owned();
                    let method = req.method().as_str().to_owned();
                    let path = req.uri().path().to_owned();
                    log.lock()
                        .unwrap()
                        .push((method.clone(), path.clone(), auth));
                    let response = answer(&method, &path);
                    async move { Ok::<_, Infallible>(response) }
                });
                let _ = hyper::server::conn::http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            });
        }
    });
    (format!("http://{addr}"), seen)
}

async fn read(base_url: &str, origin: &str) -> PlanFetch {
    let source = at_origin(detect_plan_source(base_url).unwrap(), origin);
    fetch(
        &client(Duration::from_secs(5)),
        &direct(),
        &source,
        KEY,
        NOW,
    )
    .await
}

fn windows(fetch: PlanFetch) -> Vec<PlanWindow> {
    match fetch {
        PlanFetch::Windows(w) => w,
        other => panic!("expected windows, got {other:?}"),
    }
}

fn failed(fetch: PlanFetch) -> (UsageProblemKind, String) {
    match fetch {
        PlanFetch::Failed { kind, detail } => (kind, detail),
        other => panic!("expected failure, got {other:?}"),
    }
}

const KIMI: &str = "https://api.kimi.com/coding/v1";
const ZHIPU: &str = "https://open.bigmodel.cn/api/anthropic";
const ZAI: &str = "https://api.z.ai/api/coding/paas/v4";
const MINIMAX: &str = "https://api.minimaxi.com/anthropic";

fn kimi_body() -> String {
    json!({
        "usage": {"limit": "5000", "used": "1200", "resetTime": "2026-09-30T05:24:18Z"},
        "limits": [{
            "window": {"duration": 300, "timeUnit": "TIME_UNIT_MINUTE"},
            "detail": {"limit": "100", "remaining": "88", "resetTime": "2026-09-27T05:24:18Z"}
        }]
    })
    .to_string()
}

fn zhipu_body() -> String {
    json!({"success": true, "code": 200, "data": {"limits": [
        {"type": "TOKENS_LIMIT", "unit": 3, "percentage": 12, "nextResetTime": 1_790_010_000_000_i64},
        {"type": "TOKENS_LIMIT", "unit": 6, "percentage": 40, "nextResetTime": 1_790_500_000_000_i64},
        {"type": "TIME_LIMIT", "unit": 5, "percentage": 3}
    ]}})
    .to_string()
}

fn minimax_body() -> String {
    json!({"model_remains": [{
        "model_name": "general",
        "start_time": 1_789_990_000_000_i64, "end_time": 1_790_008_000_000_i64,
        "current_interval_remaining_percent": 88, "current_interval_status": 1,
        "weekly_start_time": 1_789_500_000_000_i64, "weekly_end_time": 1_790_104_800_000_i64,
        "current_weekly_remaining_percent": 60, "current_weekly_status": 1
    }], "base_resp": {"status_code": 0, "status_msg": "success"}})
    .to_string()
}

// ---------------- 正常 ----------------

#[tokio::test]
async fn kimi_reads_windows_with_amounts_unverified() {
    let (origin, seen) = server(|_, _| reply(200, &[], &kimi_body())).await;
    let w = windows(read(KIMI, &origin).await);
    assert_eq!(w.len(), 2);
    assert_eq!(w[0].window.key, "session");
    assert_eq!(w[0].window.used_percent, 12.0);
    assert_eq!(w[1].window.key, "weekly");
    assert_eq!((w[1].used, w[1].limit), (Some(1200.0), Some(5000.0)));
    let seen = seen.lock().unwrap().clone();
    assert_eq!(
        seen,
        vec![(
            "GET".to_string(),
            "/coding/v1/usages".to_string(),
            format!("Bearer {KEY}")
        )]
    );
}

#[tokio::test]
async fn zhipu_and_zai_send_the_raw_key_unverified() {
    for base in [ZHIPU, ZAI] {
        let (origin, seen) = server(|_, _| reply(200, &[], &zhipu_body())).await;
        let w = windows(read(base, &origin).await);
        assert_eq!(w.len(), 2, "{base}：只取 TOKENS_LIMIT");
        assert_eq!(w[0].window.used_percent, 12.0);
        assert_eq!(w[0].window.resets_at, Some(1_790_010_000));
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].1, "/api/monitor/usage/quota/limit");
        assert_eq!(seen[0].2, KEY, "{base}：不加 Bearer");
    }
}

/// MiniMax 官方 FAQ 与竞品的地址、方法不一致：两种都试，以拿到窗口的为准
#[tokio::test]
async fn minimax_tries_both_and_takes_the_one_with_windows_unverified() {
    let (origin, seen) = server(|method, _| match method {
        "GET" => reply(404, &[], "404 page not found"),
        _ => reply(200, &[], &minimax_body()),
    })
    .await;
    let w = windows(read(MINIMAX, &origin).await);
    assert_eq!(w.len(), 2);
    assert_eq!(w[0].window.used_percent, 12.0);
    let methods: Vec<_> = seen.lock().unwrap().iter().map(|s| s.0.clone()).collect();
    assert_eq!(methods, vec!["GET", "POST"]);

    // 第一种就拿到窗口：不再试第二种
    let (origin, seen) = server(|_, _| reply(200, &[], &minimax_body())).await;
    windows(read(MINIMAX, &origin).await);
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn pay_as_you_go_key_has_no_plan_quota_unverified() {
    let (origin, _) = server(|_, _| reply(200, &[], r#"{"usage": {}, "limits": []}"#)).await;
    assert_eq!(read(KIMI, &origin).await, PlanFetch::NoPlanQuota);
    let (origin, seen) = server(|_, _| {
        reply(
            200,
            &[],
            r#"{"model_remains": [], "base_resp": {"status_code": 0}}"#,
        )
    })
    .await;
    assert_eq!(read(MINIMAX, &origin).await, PlanFetch::NoPlanQuota);
    assert_eq!(seen.lock().unwrap().len(), 2, "两种都试过才算没有");
}

// ---------------- 密钥无效、套餐过期 ----------------

#[tokio::test]
async fn http_401_is_invalid_key_and_detail_hides_the_key_unverified() {
    for base in [KIMI, ZHIPU, ZAI] {
        let (origin, _) =
            server(|_, _| reply(401, &[], &format!(r#"{{"error":"bad key {KEY}"}}"#))).await;
        let (kind, detail) = failed(read(base, &origin).await);
        assert_eq!(kind, UsageProblemKind::InvalidKey, "{base}");
        assert!(detail.contains("401"), "{detail}");
        assert!(detail.contains(&origin), "带请求地址：{detail}");
        assert!(detail.contains("direct"), "带直连还是代理：{detail}");
        assert!(!detail.contains(KEY), "不含密钥：{detail}");
    }
}

#[tokio::test]
async fn minimax_rejected_key_in_a_200_reply_unverified() {
    let (origin, _) = server(|_, _| {
        reply(
            200,
            &[],
            r#"{"base_resp": {"status_code": 2049, "status_msg": "invalid api key"}}"#,
        )
    })
    .await;
    let (kind, detail) = failed(read(MINIMAX, &origin).await);
    assert_eq!(kind, UsageProblemKind::InvalidKey);
    // 两个候选的原文都带上
    assert!(
        detail.contains("GET ") && detail.contains("POST "),
        "{detail}"
    );
}

#[tokio::test]
async fn expired_plan_unverified() {
    let (origin, _) = server(|_, _| {
        reply(
            200,
            &[],
            r#"{"success": false, "code": 1308, "msg": "Plan expired"}"#,
        )
    })
    .await;
    let (kind, _) = failed(read(ZHIPU, &origin).await);
    assert_eq!(kind, UsageProblemKind::PlanExpired);
}

// ---------------- 连不上、超时 ----------------

#[tokio::test]
async fn timeout_is_network_unverified() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        // 连上了但一直不回
        let held = listener.accept().await;
        tokio::time::sleep(Duration::from_secs(5)).await;
        drop(held);
    });
    let source = at_origin(detect_plan_source(KIMI).unwrap(), &origin);
    let fetch = fetch(
        &client(Duration::from_millis(300)),
        &direct(),
        &source,
        KEY,
        NOW,
    )
    .await;
    let (kind, detail) = failed(fetch);
    assert_eq!(kind, UsageProblemKind::Network);
    assert!(detail.starts_with("GET "), "{detail}");
    assert!(detail.contains("direct"), "{detail}");
}

#[tokio::test]
async fn unreachable_is_network_and_names_the_proxy_unverified() {
    let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", closed.local_addr().unwrap());
    drop(closed);
    let source = at_origin(detect_plan_source(ZHIPU).unwrap(), &origin);
    let via_proxy: ProxyFn = Arc::new(|_| url::Url::parse("http://user:pw@127.0.0.1:7890").ok());
    let (kind, detail) = failed(
        fetch(
            &client(Duration::from_secs(2)),
            &via_proxy,
            &source,
            KEY,
            NOW,
        )
        .await,
    );
    assert_eq!(kind, UsageProblemKind::Network);
    assert!(detail.contains("via proxy 127.0.0.1:7890"), "{detail}");
    assert!(!detail.contains("pw"), "不带代理的账号：{detail}");
}

// ---------------- 限流 ----------------

#[tokio::test]
async fn rate_limited_with_server_time_unverified() {
    let (origin, _) = server(|_, _| reply(429, &[("retry-after", "120")], "slow down")).await;
    match read(KIMI, &origin).await {
        PlanFetch::RateLimited { until, detail } => {
            assert_eq!(until, Some(NOW + 120));
            assert!(
                detail.contains("429") && detail.contains("Retry-After: 120"),
                "{detail}"
            );
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn rate_limited_without_server_time_unverified() {
    let (origin, _) = server(|_, _| reply(429, &[], "")).await;
    match read(ZAI, &origin).await {
        PlanFetch::RateLimited { until, .. } => assert_eq!(until, None),
        other => panic!("{other:?}"),
    }
}

// ---------------- 返回不是 JSON ----------------

#[tokio::test]
async fn non_json_reply_is_other_with_the_body_in_detail_unverified() {
    let (origin, _) = server(|_, _| reply(200, &[], "<html>maintenance</html>")).await;
    let (kind, detail) = failed(read(KIMI, &origin).await);
    assert_eq!(kind, UsageProblemKind::Other);
    assert!(
        detail.contains("200") && detail.contains("<html>maintenance"),
        "{detail}"
    );
    let (origin, _) = server(|_, _| reply(502, &[], "bad gateway")).await;
    assert_eq!(
        failed(read(ZHIPU, &origin).await).0,
        UsageProblemKind::Other
    );
}

// ---------------- 余额（#351） ----------------

const DEEPSEEK: &str = "https://api.deepseek.com";
const MOONSHOT: &str = "https://api.moonshot.cn/v1";
const SILICONFLOW: &str = "https://api.siliconflow.cn/v1";

fn balance(fetch: PlanFetch) -> Balance {
    match fetch {
        PlanFetch::Balance(b) => b,
        other => panic!("expected balance, got {other:?}"),
    }
}

#[tokio::test]
async fn balance_providers_read_with_bearer_key_unverified() {
    for (base, path, body, total) in [
        (
            DEEPSEEK,
            "/user/balance",
            r#"{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"23.50","granted_balance":"10.00","topped_up_balance":"13.50"}]}"#,
            23.5,
        ),
        (
            MOONSHOT,
            "/v1/users/me/balance",
            r#"{"code":0,"data":{"available_balance":49.58},"status":true}"#,
            49.58,
        ),
        (
            SILICONFLOW,
            "/v1/user/info",
            r#"{"code":20000,"data":{"balance":"0.88","chargeBalance":"88.00","totalBalance":"88.88"}}"#,
            88.88,
        ),
    ] {
        let (origin, seen) = server(move |_, _| reply(200, &[], body)).await;
        assert_eq!(balance(read(base, &origin).await).total, total, "{base}");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1, "{base}");
        assert_eq!(
            (seen[0].0.as_str(), seen[0].1.as_str(), seen[0].2.as_str()),
            ("GET", path, format!("Bearer {KEY}").as_str()),
            "{base}"
        );
    }
}

#[tokio::test]
async fn balance_401_timeout_and_non_json_unverified() {
    for base in [DEEPSEEK, MOONSHOT, SILICONFLOW] {
        let (origin, _) = server(|_, _| reply(401, &[], r#"{"error":"bad key"}"#)).await;
        assert_eq!(
            failed(read(base, &origin).await).0,
            UsageProblemKind::InvalidKey,
            "{base}"
        );
        let (origin, _) = server(|_, _| reply(200, &[], "<html>maintenance</html>")).await;
        assert_eq!(
            failed(read(base, &origin).await).0,
            UsageProblemKind::Other,
            "{base}"
        );
    }
    for base in [DEEPSEEK, MOONSHOT, SILICONFLOW] {
        // 连上了但一直不回
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let held = listener.accept().await;
            tokio::time::sleep(Duration::from_secs(5)).await;
            drop(held);
        });
        let source = at_origin(detect_plan_source(base).unwrap(), &origin);
        let fetch = fetch(
            &client(Duration::from_millis(300)),
            &direct(),
            &source,
            KEY,
            NOW,
        )
        .await;
        assert_eq!(failed(fetch).0, UsageProblemKind::Network, "{base}");
    }
}

/// 硅基流动停用了余额查询（410）：没有余额可读，这一项不出现、调度不再请求
#[tokio::test]
async fn siliconflow_retired_query_is_nothing_to_read_unverified() {
    let (origin, _) = server(|_, _| {
        reply(
            410,
            &[],
            r#"{"code":20092,"message":"This endpoint is deprecated and is no longer available.","data":null}"#,
        )
    })
    .await;
    assert_eq!(read(SILICONFLOW, &origin).await, PlanFetch::NoPlanQuota);
}

// ---------------- 指纹与名单 ----------------

#[test]
fn fingerprint_changes_with_key_or_address_and_hides_the_key() {
    let kimi = detect_plan_source(KIMI).unwrap();
    let fp = fingerprint(&kimi, KEY);
    assert_eq!(fp.len(), 16);
    assert!(fp.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(!fp.contains("secret"));
    assert_eq!(fp, fingerprint(&kimi, KEY), "同样的地址与密钥，指纹不变");
    assert_eq!(
        fp,
        fingerprint(
            &detect_plan_source("https://api.kimi.com/coding/").unwrap(),
            KEY
        ),
        "同一家地址的写法不同（补没补 /v1），指纹不变"
    );
    assert_ne!(fp, fingerprint(&kimi, "sk-other"));
    assert_ne!(
        fp,
        fingerprint(
            &detect_plan_source("https://api.kimi.ai/coding/v1").unwrap(),
            KEY
        )
    );
}

#[test]
fn entries_keep_coding_plans_with_keys_in_list_order() {
    let provider = |id: &str, base: &str, preset: Option<&str>| Provider {
        id: id.into(),
        name: format!("{id} name"),
        base_url: base.into(),
        preset: preset.map(str::to_owned),
        ..Provider::default()
    };
    let list = ModelProviders {
        providers: vec![
            provider("glm", ZHIPU, Some("zhipu-coding")),
            provider("openai", "https://api.openai.com/v1", Some("openai")),
            provider("kimi-nokey", KIMI, None),
            provider("kimi", KIMI, None),
            provider("ds", DEEPSEEK, Some("deepseek")),
        ],
        ..ModelProviders::default()
    };
    let found = entries(&list, |id| {
        Ok::<_, ()>((id != "kimi-nokey").then(|| format!("key-{id}")))
    })
    .unwrap();
    let ids: Vec<_> = found
        .iter()
        .map(|e| (e.id.as_str(), e.name.as_str(), e.brand.as_str()))
        .collect();
    assert_eq!(
        ids,
        vec![
            ("glm", "glm name", "zhipu-coding"),
            ("kimi", "kimi name", ""),
            ("ds", "ds name", "deepseek")
        ]
    );
    // 读不出密钥文件：整份不给，调度保留上一份名单
    assert!(entries(&list, |_| Err::<Option<String>, _>("broken")).is_none());
}
