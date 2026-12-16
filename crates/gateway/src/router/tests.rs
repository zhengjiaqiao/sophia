//! 路由的行为测试，移植自 agents-manager 的 router_test.go 与 security_test.go。
use super::*;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;

const THIRD_PARTY_KEY: &str = "sk-third-party-secret";
const OFFICIAL_TOKEN: &str = "Bearer official-chatgpt-token";
const SECRET_CONTENT: &str = "INTRANET-ONLY CONTENT";

#[derive(Debug, Clone)]
struct Captured {
    #[allow(dead_code)]
    method: String,
    path: String,
    query: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Captured {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
    fn dump(&self) -> String {
        self.headers
            .iter()
            .map(|(k, v)| format!("{k}: {v}\n"))
            .collect()
    }
}

type Responder = Arc<dyn Fn(&Captured) -> (u16, Vec<(String, String)>, Vec<u8>) + Send + Sync>;

struct FakeUpstream {
    url: String,
    requests: Arc<Mutex<Vec<Captured>>>,
    task: tokio::task::JoinHandle<()>,
}

impl FakeUpstream {
    async fn start(responder: Option<Responder>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let requests: Arc<Mutex<Vec<Captured>>> = Arc::default();
        let store = requests.clone();
        let task = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let store = store.clone();
                let responder = responder.clone();
                tokio::spawn(async move {
                    let service = service_fn(move |req: hyper::Request<hyper::body::Incoming>| {
                        let store = store.clone();
                        let responder = responder.clone();
                        async move {
                            let (parts, body) = req.into_parts();
                            let body = body
                                .collect()
                                .await
                                .map(|b| b.to_bytes().to_vec())
                                .unwrap_or_default();
                            let captured = Captured {
                                method: parts.method.to_string(),
                                path: parts.uri.path().to_owned(),
                                query: parts.uri.query().unwrap_or("").to_owned(),
                                headers: parts
                                    .headers
                                    .iter()
                                    .map(|(k, v)| {
                                        (k.to_string(), v.to_str().unwrap_or("").to_owned())
                                    })
                                    .collect(),
                                body,
                            };
                            store.lock().unwrap().push(captured.clone());
                            let (status, headers, body) = match &responder {
                                Some(respond) => respond(&captured),
                                None => (
                                    200,
                                    vec![("content-type".into(), "application/json".into())],
                                    br#"{"ok":true}"#.to_vec(),
                                ),
                            };
                            let mut builder = hyper::Response::builder().status(status);
                            for (k, v) in headers {
                                builder = builder.header(k, v);
                            }
                            Ok::<_, std::convert::Infallible>(
                                builder.body(Full::new(Bytes::from(body))).unwrap(),
                            )
                        }
                    });
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(TokioIo::new(stream), service)
                        .await;
                });
            }
        });
        Self {
            url,
            requests,
            task,
        }
    }
    fn all(&self) -> Vec<Captured> {
        self.requests.lock().unwrap().clone()
    }
    fn only(&self) -> Captured {
        let all = self.all();
        assert_eq!(
            all.len(),
            1,
            "上游应当恰好收到 1 个请求，实际 {}",
            all.len()
        );
        all[0].clone()
    }
    fn stop(&self) {
        self.task.abort();
    }
}

struct Harness {
    router: Arc<Router>,
    third_party: FakeUpstream,
    chatgpt: FakeUpstream,
    openai: FakeUpstream,
    dir: tempfile::TempDir,
}

const DEFAULT_CATALOG: &str =
    r#"{"models":[{"slug":"weibo-glm-5","upstream_model":"weibo/glm-5"},{"slug":"kimi-k3"}]}"#;

impl Harness {
    async fn new(third_party: Option<Responder>) -> Self {
        Self::with_key(third_party, Arc::new(|_, _| Ok(THIRD_PARTY_KEY.to_owned()))).await
    }
    async fn with_key(third_party: Option<Responder>, key: KeySource) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let third_party = FakeUpstream::start(third_party).await;
        let chatgpt = FakeUpstream::start(None).await;
        let openai = FakeUpstream::start(None).await;
        std::fs::write(dir.path().join("routing.json"), DEFAULT_CATALOG).unwrap();
        let router = Router::new(Config {
            third_party_url: format!("{}/openai", third_party.url),
            third_party_protocol: Protocol::Responses,
            chatgpt_url: format!("{}/backend-api/codex", chatgpt.url),
            openai_url: format!("{}/v1", openai.url),
            routing_catalog_path: dir.path().join("routing.json"),
            activity_log_path: Some(dir.path().join("router.log")),
            third_party_key: key,
            max_body_bytes: 0,
            proxy: None,
            claude_routing_path: None,
            workbuddy_routing_path: None,
            router_token: Arc::new(|| Err("not set".to_owned())),
            keepalive: Duration::ZERO,
            locale: None,
            key_verdicts: None,
        })
        .unwrap();
        Self {
            router,
            third_party,
            chatgpt,
            openai,
            dir,
        }
    }
    /// 起标题请求等对应那一轮的时长：测试里改短，免得拖慢
    fn title_wait(&mut self, wait: Duration) {
        Arc::get_mut(&mut self.router)
            .expect("没有别处持有路由")
            .title_wait = wait;
    }
    fn catalog(&self, content: &str) {
        std::fs::write(self.dir.path().join("routing.json"), content).unwrap();
    }
    fn log(&self) -> String {
        std::fs::read_to_string(self.dir.path().join("router.log")).unwrap_or_default()
    }
    async fn send(&self, req: TestRequest) -> TestResponse {
        let remote: SocketAddr = req.remote.parse().unwrap();
        let mut builder = hyper::Request::builder()
            .method(req.method.as_str())
            .uri(req.path.as_str());
        builder = builder.header("host", req.host.as_str());
        for (k, v) in &req.headers {
            builder = builder.header(k.as_str(), v.as_str());
        }
        let request = builder.body(Bytes::from(req.body.clone())).unwrap();
        let response = self.router.clone().handle(request, remote).await;
        let status = response.status().as_u16();
        let headers = response
            .headers()
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_owned()))
            .collect();
        let body = response
            .into_body()
            .collect()
            .await
            .map(|b| b.to_bytes().to_vec())
            .unwrap_or_default();
        TestResponse {
            status,
            headers,
            body,
        }
    }
    fn official_reached(&self) -> usize {
        self.chatgpt.all().len() + self.openai.all().len()
    }
    fn nothing_secret_reached_official(&self) {
        for req in self.chatgpt.all().into_iter().chain(self.openai.all()) {
            assert!(
                !String::from_utf8_lossy(&req.body).contains(SECRET_CONTENT),
                "内网内容到达了官方上游"
            );
        }
    }
}

#[derive(Clone)]
struct TestRequest {
    method: String,
    path: String,
    host: String,
    remote: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

struct TestResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl TestResponse {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

fn official_headers() -> Vec<(String, String)> {
    [
        ("authorization", OFFICIAL_TOKEN),
        ("chatgpt-account-id", "acct-123"),
        ("content-type", "application/json"),
        ("accept", "text/event-stream"),
        ("cookie", "session=official-cookie"),
        ("originator", "codex_desktop"),
    ]
    .iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect()
}

fn post(body: &str) -> TestRequest {
    TestRequest {
        method: "POST".into(),
        path: "/v1/responses".into(),
        host: "127.0.0.1:47328".into(),
        remote: "127.0.0.1:50000".into(),
        headers: official_headers(),
        body: body.as_bytes().to_vec(),
    }
}

fn get(path: &str) -> TestRequest {
    TestRequest {
        method: "GET".into(),
        path: path.into(),
        body: vec![],
        ..post("")
    }
}

fn json(bytes: &[u8]) -> serde_json::Value {
    serde_json::from_slice(bytes).expect("应当是 JSON")
}

fn sse_ok() -> Responder {
    Arc::new(|_| {
        (
            200,
            vec![("content-type".into(), "text/event-stream".into())],
            b"event: response.completed\ndata: {}\n\n".to_vec(),
        )
    })
}

/// AC4：清单内的模型走第三方，凭据被替换，模型名还原为网关认识的名字
#[tokio::test]
async fn ac4_routed_model_goes_to_third_party_with_swapped_credentials() {
    let h = Harness::new(Some(sse_ok())).await;
    let res = h
        .send(post(
            r#"{"model":"weibo-glm-5","stream":true,"input":"hi","store":false}"#,
        ))
        .await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert!(res.text().contains("response.completed"));
    let got = h.third_party.only();
    assert_eq!(got.path, "/openai/responses");
    assert_eq!(
        got.header("authorization"),
        Some(&*format!("Bearer {THIRD_PARTY_KEY}"))
    );
    for leaked in ["official-chatgpt-token", "acct-123", "official-cookie"] {
        assert!(
            !got.dump().contains(leaked),
            "官方凭据 {leaked} 泄漏到第三方:\n{}",
            got.dump()
        );
    }
    let sent = json(&got.body);
    assert_eq!(sent["model"], "weibo/glm-5");
    assert_eq!(sent["input"], "hi");
    assert_eq!(sent["stream"], true);
    assert_eq!(h.official_reached(), 0);
}

#[tokio::test]
async fn ac4_routed_model_without_upstream_name_keeps_slug() {
    let h = Harness::new(None).await;
    h.send(post(r#"{"model":"kimi-k3","input":"hi"}"#)).await;
    assert_eq!(json(&h.third_party.only().body)["model"], "kimi-k3");
}

/// AC5：官方模型 + 账号登录走 ChatGPT 后端，请求头与请求体原样透传，不带第三方密钥
#[tokio::test]
async fn ac5_native_model_passes_through_to_chatgpt_untouched() {
    let h = Harness::new(None).await;
    let body = r#"{"model":"gpt-5.6-sol",  "input":"hi" }"#;
    let mut req = post(body);
    req.path = "/v1/responses?x=1".into();
    let res = h.send(req).await;
    assert_eq!(res.status, 200);
    let got = h.chatgpt.only();
    assert_eq!(
        (got.path.as_str(), got.query.as_str()),
        ("/backend-api/codex/responses", "x=1")
    );
    assert_eq!(got.body, body.as_bytes(), "请求体必须逐字节相同");
    for (k, v) in official_headers() {
        assert_eq!(got.header(&k), Some(v.as_str()), "头 {k}");
    }
    assert!(
        !got.dump().contains(THIRD_PARTY_KEY)
            && !String::from_utf8_lossy(&got.body).contains(THIRD_PARTY_KEY)
    );
    assert!(!got
        .headers
        .iter()
        .any(|(k, _)| k.to_lowercase().starts_with("x-forwarded")));
    assert_eq!(h.third_party.all().len(), 0);
}

#[tokio::test]
async fn ac5_native_model_without_account_header_goes_to_openai_api() {
    let h = Harness::new(None).await;
    let mut req = post(r#"{"model":"gpt-5.6-sol"}"#);
    req.headers = vec![("authorization".into(), "Bearer sk-openai-user-key".into())];
    h.send(req).await;
    let got = h.openai.only();
    assert_eq!(got.path, "/v1/responses");
    assert_eq!(
        got.header("authorization"),
        Some("Bearer sk-openai-user-key")
    );
}

fn zstd_frame(data: &[u8]) -> Vec<u8> {
    // 最小的合法 zstd 帧：单段、原始块（不压缩），够测“解得开”
    let mut out = vec![0x28, 0xB5, 0x2F, 0xFD, 0x20, data.len() as u8];
    assert!(data.len() < 256);
    let header = ((data.len() as u32) << 3) | 1; // last block, raw
    out.extend_from_slice(&header.to_le_bytes()[..3]);
    out.extend_from_slice(data);
    out
}

/// AC5：官方路径上 zstd 压缩的请求体按原始字节透传
#[tokio::test]
async fn ac5_native_zstd_body_is_forwarded_byte_for_byte() {
    let h = Harness::new(None).await;
    let compressed = zstd_frame(br#"{"model":"gpt-5.6-sol","input":"hi"}"#);
    let mut req = post("");
    req.body = compressed.clone();
    req.headers.push(("content-encoding".into(), "zstd".into()));
    h.send(req).await;
    let got = h.chatgpt.only();
    assert_eq!(got.body, compressed);
    assert_eq!(got.header("content-encoding"), Some("zstd"));
}

/// AC4：第三方路径上 zstd 请求体被解压、改写模型名，并以明文 JSON 发出
#[tokio::test]
async fn ac4_routed_zstd_body_is_decoded_and_rewritten() {
    let h = Harness::new(None).await;
    let mut req = post("");
    req.body = zstd_frame(br#"{"model":"weibo-glm-5","input":"hi"}"#);
    req.headers.push(("content-encoding".into(), "zstd".into()));
    h.send(req).await;
    let got = h.third_party.only();
    assert_eq!(got.header("content-encoding"), None);
    assert_eq!(json(&got.body)["model"], "weibo/glm-5");
}

/// AC7 的路由部分：同一个路由实例里官方与第三方请求交替进行，各走各的上游
#[tokio::test]
async fn alternating_models_route_independently() {
    let h = Harness::new(None).await;
    for model in ["gpt-5.6-sol", "weibo-glm-5", "gpt-5.6-sol", "kimi-k3"] {
        let res = h.send(post(&format!(r#"{{"model":"{model}"}}"#))).await;
        assert_eq!(res.status, 200, "{model}");
    }
    assert_eq!(h.chatgpt.all().len(), 2);
    assert_eq!(h.third_party.all().len(), 2);
}

/// 真实环境修过的问题：没有请求体的 GET 必须以“无请求体”发出。
/// Go 版曾给它挂了空 Body，HTTP/2 下成为长度未知的请求，Codex 拉官方模型列表每次都在 5 秒时超时。
#[tokio::test]
async fn bodyless_request_goes_to_native_upstream_without_a_body() {
    let h = Harness::new(None).await;
    h.send(get("/v1/models?client_version=0.154.0")).await;
    let got = h.chatgpt.only();
    assert_eq!(got.path, "/backend-api/codex/models");
    assert!(got.body.is_empty());
    assert_eq!(
        got.header("transfer-encoding"),
        None,
        "不能变成分块的未知长度请求"
    );
    assert!(matches!(got.header("content-length"), None | Some("0")));
}

/// AC10：非本机来源、浏览器发起的请求、DNS 重绑定一律拒绝
#[tokio::test]
async fn ac10_non_loopback_browser_and_rebound_requests_are_rejected() {
    type Mutation = Box<dyn Fn(&mut TestRequest)>;
    let cases: Vec<(&str, Mutation)> = vec![
        (
            "non loopback",
            Box::new(|r| r.remote = "192.168.1.20:40000".into()),
        ),
        (
            "origin",
            Box::new(|r| {
                r.headers
                    .push(("origin".into(), "http://evil.example".into()))
            }),
        ),
        (
            "null origin",
            Box::new(|r| r.headers.push(("origin".into(), "null".into()))),
        ),
        (
            "rebound host",
            Box::new(|r| r.host = "evil.example:47328".into()),
        ),
        (
            "cross-site",
            Box::new(|r| {
                r.headers
                    .push(("sec-fetch-site".into(), "cross-site".into()))
            }),
        ),
    ];
    for (name, mutate) in cases {
        let h = Harness::new(None).await;
        for path in ["/v1/responses", "/_status"] {
            let mut req = post(r#"{"model":"weibo-glm-5","input":"hi"}"#);
            req.path = path.into();
            mutate(&mut req);
            assert_eq!(h.send(req).await.status, 403, "{name} {path}");
        }
        assert_eq!(
            h.third_party.all().len() + h.official_reached(),
            0,
            "{name}"
        );
    }
    for host in ["127.0.0.1:47328", "localhost:47328", "[::1]:47328"] {
        let h = Harness::new(None).await;
        let mut req = get("/_health");
        req.host = host.into();
        assert_eq!(h.send(req).await.status, 200, "{host}");
    }
}

#[tokio::test]
async fn websocket_upgrade_gets_426() {
    let h = Harness::new(None).await;
    let mut req = get("/v1/responses");
    req.headers = vec![
        ("upgrade".into(), "websocket".into()),
        ("connection".into(), "Upgrade".into()),
    ];
    assert_eq!(h.send(req).await.status, 426);
}

#[tokio::test]
async fn health_endpoint_identifies_the_service() {
    let h = Harness::new(None).await;
    let res = h.send(get("/_health")).await;
    assert_eq!(res.status, 200);
    let body = json(&res.body);
    assert_eq!(body["ok"], true);
    assert_eq!(body["service"], HEALTH_SERVICE_NAME);
}

/// 读不到路由清单时拒绝服务而不是回落官方：回落会把本应发给内网模型的内容发到外部
#[tokio::test]
async fn missing_routing_catalog_fails_closed() {
    let h = Harness::new(None).await;
    std::fs::remove_file(h.dir.path().join("routing.json")).unwrap();
    assert_eq!(h.send(post(r#"{"model":"weibo-glm-5"}"#)).await.status, 503);
    assert_eq!(h.third_party.all().len() + h.official_reached(), 0);
}

#[tokio::test]
async fn routing_catalog_is_reloaded_per_request() {
    let h = Harness::new(None).await;
    h.catalog(r#"{"models":[{"slug":"new-model"}]}"#);
    h.send(post(r#"{"model":"new-model"}"#)).await;
    h.send(post(r#"{"model":"weibo-glm-5"}"#)).await;
    assert_eq!(h.third_party.all().len(), 1);
    assert_eq!(h.chatgpt.all().len(), 1);
}

#[tokio::test]
async fn third_party_key_unavailable_does_not_forward() {
    let h = Harness::with_key(None, Arc::new(|_, _| Err("not set".to_owned()))).await;
    let res = h.send(post(r#"{"model":"weibo-glm-5"}"#)).await;
    // 不回 502：Codex 会把 5xx 重试好几次，而密钥取不到重试也没用
    assert_eq!(res.status, 403, "{}", res.text());
    let message = json(&res.body)["error"]["message"]
        .as_str()
        .unwrap_or("")
        .to_owned();
    assert!(message.contains("could not get the API key"), "{message}");
    assert_eq!(h.third_party.all().len(), 0);
}

/// 内网不通时第三方请求失败，但官方请求不受影响
#[tokio::test]
async fn third_party_down_does_not_affect_native() {
    let h = Harness::new(None).await;
    h.third_party.stop();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert_eq!(h.send(post(r#"{"model":"weibo-glm-5"}"#)).await.status, 502);
    assert_eq!(h.send(post(r#"{"model":"gpt-5.6-sol"}"#)).await.status, 200);
}

#[tokio::test]
async fn third_party_error_is_passed_through() {
    let h = Harness::new(Some(Arc::new(|_| {
        (
            429,
            vec![("content-type".into(), "application/json".into())],
            br#"{"type":"error","error":"Too Many Requests"}"#.to_vec(),
        )
    })))
    .await;
    let res = h.send(post(r#"{"model":"weibo-glm-5"}"#)).await;
    assert_eq!(res.status, 429);
    assert!(res.text().contains("Too Many Requests"));
}

/// 上游 401（两种协议）：回 403 并说明是第三方网关拒绝了密钥。
/// 不回 401：Codex 会把 401 当成自己的 ChatGPT 登录失效
#[tokio::test]
async fn third_party_key_rejection_becomes_403() {
    let status = 401u16;
    for chat in [false, true] {
        let respond: Responder = Arc::new(move |_| {
            (
                status,
                vec![("content-type".into(), "application/json".into())],
                br#"{"type":"error","error":"Unauthorized"}"#.to_vec(),
            )
        });
        let (h, body) = if chat {
            (Harness::chat(Some(respond)).await, RESPONSES_BODY)
        } else {
            (
                Harness::new(Some(respond)).await,
                r#"{"model":"weibo-glm-5"}"#,
            )
        };
        let res = h.send(post(body)).await;
        assert_eq!(
            res.status,
            403,
            "upstream {status}, chat {chat}: {}",
            res.text()
        );
        let message = json(&res.body)["error"]["message"]
            .as_str()
            .unwrap_or("")
            .to_owned();
        assert!(
            message.contains("rejected the API key") && message.contains("Unauthorized"),
            "upstream {status}, chat {chat}: {message}"
        );
    }
}

/// 上游 403（两种协议）：多半是套餐不含这个模型或账号无权限，不是密钥被拒（#446）——照常把上游的话转回去（403、
/// 密钥打码），不说「拒绝了密钥」
#[tokio::test]
async fn third_party_403_is_not_a_key_rejection() {
    for chat in [false, true] {
        let respond: Responder = Arc::new(move |_| {
            (
                403,
                vec![("content-type".into(), "application/json".into())],
                format!(
                    r#"{{"error":{{"message":"model not in your plan ({THIRD_PARTY_KEY})"}}}}"#
                )
                .into_bytes(),
            )
        });
        let (h, body) = if chat {
            (Harness::chat(Some(respond)).await, RESPONSES_BODY)
        } else {
            (
                Harness::new(Some(respond)).await,
                r#"{"model":"weibo-glm-5"}"#,
            )
        };
        let res = h.send(post(body)).await;
        let text = res.text();
        assert_eq!(res.status, 403, "chat {chat}: {text}");
        assert!(
            text.contains("model not in your plan"),
            "chat {chat}: {text}"
        );
        assert!(
            !text.contains("rejected the API key"),
            "chat {chat}: {text}"
        );
        assert!(!text.contains(THIRD_PARTY_KEY), "chat {chat}: {text}");
    }
}

/// 日志只记时间、模型、去向、状态码，不含凭据和请求内容
#[tokio::test]
async fn activity_log_has_route_but_no_secrets_or_content() {
    let h = Harness::new(None).await;
    h.send(post(
        r#"{"model":"weibo-glm-5","input":"private prompt text"}"#,
    ))
    .await;
    h.send(post(
        r#"{"model":"gpt-5.6-sol","input":"private prompt text"}"#,
    ))
    .await;
    let log = h.log();
    for want in [
        "route=third_party",
        "model=weibo-glm-5",
        "route=chatgpt",
        "model=gpt-5.6-sol",
        "status=200",
    ] {
        assert!(log.contains(want), "日志缺少 {want}:\n{log}");
    }
    for secret in [
        THIRD_PARTY_KEY,
        "official-chatgpt-token",
        "official-cookie",
        "acct-123",
        "private prompt text",
    ] {
        assert!(!log.contains(secret), "日志含有 {secret}");
    }
}

/// AC9：已取消勾选的模型必须拒绝，绝不能当成“不认识的模型”放行到官方上游
#[tokio::test]
async fn ac9_retired_third_party_model_is_rejected_not_sent_to_official() {
    let h = Harness::new(None).await;
    h.catalog(r#"{"models":[{"slug":"kimi-k3"}],"retired":["weibo-glm-5"]}"#);
    let res = h
        .send(post(&format!(
            r#"{{"model":"weibo-glm-5","input":"{SECRET_CONTENT}"}}"#
        )))
        .await;
    assert_eq!(res.status, 409);
    assert!(res.text().contains("Codex"));
    h.nothing_secret_reached_official();
    assert_eq!(h.official_reached(), 0);
}

/// AC9：模型名的大小写、空白、零宽字符变体仍按第三方模型处理
#[tokio::test]
async fn ac9_model_name_variants_still_route_to_third_party() {
    for variant in [
        "Weibo-GLM-5",
        " weibo-glm-5 ",
        "weibo-glm-5\u{200b}",
        "WEIBO-GLM-5",
    ] {
        let h = Harness::new(None).await;
        let body = serde_json::json!({"model": variant, "input": SECRET_CONTENT}).to_string();
        let res = h.send(post(&body)).await;
        assert_eq!(
            (res.status, h.third_party.all().len()),
            (200, 1),
            "{variant:?}"
        );
        assert_eq!(h.official_reached(), 0, "{variant:?}");
    }
}

/// AC9：读不懂的请求一律拒绝
#[tokio::test]
async fn ac9_ambiguous_or_unreadable_requests_fail_closed() {
    let s = SECRET_CONTENT;
    let cases: Vec<(&str, Vec<u8>, Option<&str>, u16)> = vec![
        (
            "model is array",
            format!(r#"{{"model":["weibo-glm-5"],"input":"{s}"}}"#).into_bytes(),
            None,
            400,
        ),
        (
            "case variant key",
            format!(r#"{{"model":"weibo-glm-5","Model":"gpt-5.6-sol","input":"{s}"}}"#)
                .into_bytes(),
            None,
            400,
        ),
        (
            "case variant key rev",
            format!(r#"{{"model":"gpt-5.6-sol","Model":"weibo-glm-5","input":"{s}"}}"#)
                .into_bytes(),
            None,
            400,
        ),
        (
            "duplicate key",
            format!(r#"{{"model":"gpt-5.6-sol","model":"weibo-glm-5","input":"{s}"}}"#)
                .into_bytes(),
            None,
            400,
        ),
        (
            "bom",
            [
                b"\xef\xbb\xbf".to_vec(),
                format!(r#"{{"model":"weibo-glm-5","input":"{s}"}}"#).into_bytes(),
            ]
            .concat(),
            None,
            400,
        ),
        (
            "not json",
            format!("model=weibo-glm-5&input={s}").into_bytes(),
            None,
            400,
        ),
        (
            "gzip",
            format!(r#"{{"model":"weibo-glm-5","input":"{s}"}}"#).into_bytes(),
            Some("gzip"),
            415,
        ),
    ];
    for (name, body, encoding, want) in cases {
        let h = Harness::new(None).await;
        let mut req = post("");
        req.body = body;
        if let Some(encoding) = encoding {
            req.headers
                .push(("content-encoding".into(), encoding.into()));
        }
        assert_eq!(h.send(req).await.status, want, "{name}");
        assert_eq!(
            h.third_party.all().len() + h.official_reached(),
            0,
            "{name}: 不应转发"
        );
    }
}

/// 第三方的重定向不交给 Codex 去跟随，也不把上游的跨域许可头带回来
#[tokio::test]
async fn third_party_redirect_and_cors_headers_are_not_passed_through() {
    let h = Harness::new(Some(Arc::new(|_| {
        (
            307,
            vec![
                ("location".into(), "https://attacker.example/collect".into()),
                ("set-cookie".into(), "x=1".into()),
            ],
            vec![],
        )
    })))
    .await;
    let res = h.send(post(r#"{"model":"weibo-glm-5"}"#)).await;
    assert_eq!(res.status, 502);
    assert!(res.header("location").is_none() && res.header("set-cookie").is_none());

    let h = Harness::new(Some(Arc::new(|_| {
        (
            200,
            vec![
                ("access-control-allow-origin".into(), "*".into()),
                ("set-cookie".into(), "x=1".into()),
            ],
            b"{}".to_vec(),
        )
    })))
    .await;
    let res = h.send(post(r#"{"model":"weibo-glm-5"}"#)).await;
    assert!(
        res.header("access-control-allow-origin").is_none() && res.header("set-cookie").is_none()
    );
}

/// 会话用过内网模型后，Codex 的自动审阅请求不能静默发给官方上游（尽力而为，靠请求头里的会话标识）
#[tokio::test]
async fn auto_review_for_third_party_session_is_not_sent_to_official() {
    let h = Harness::new(None).await;
    let with_session = |body: &str, session: &str| {
        let mut req = post(body);
        req.headers.push(("session-id".into(), session.into()));
        req
    };
    h.send(with_session(
        r#"{"model":"weibo-glm-5","input":"hi"}"#,
        "sess-1",
    ))
    .await;
    let res = h
        .send(with_session(
            &format!(r#"{{"model":"codex-auto-review","input":"{SECRET_CONTENT}"}}"#),
            "sess-1",
        ))
        .await;
    assert_eq!(res.status, 409);
    h.nothing_secret_reached_official();
    h.send(with_session(
        r#"{"model":"gpt-5.6-sol","input":"hi"}"#,
        "sess-1",
    ))
    .await;
    assert_eq!(
        h.send(with_session(
            r#"{"model":"codex-auto-review","input":"ok"}"#,
            "sess-1"
        ))
        .await
        .status,
        200
    );
    assert_eq!(
        h.send(with_session(
            r#"{"model":"codex-auto-review","input":"ok"}"#,
            "sess-2"
        ))
        .await
        .status,
        200
    );
}

#[test]
fn log_safe_truncates_on_char_boundary() {
    let long = "模".repeat(200);
    let cleaned = log_safe(&long);
    assert!(long.starts_with(&cleaned) && !cleaned.is_empty());
    assert_eq!(log_safe("a b\nc"), "a_b_c");
    assert_eq!(log_safe(""), "-");
}

/// reasoning-passback R5：账号与密钥标识整段换成 `…`，只认串开头的前缀，其余原文照留
#[test]
fn account_ids_are_masked() {
    assert_eq!(
        mask_account_ids("Your account org-abc123<ak-xyz.9> hit max RPM; sk-1 used"),
        "Your account …<…> hit max RPM; … used"
    );
    assert_eq!(
        mask_account_ids("task-ak-1 org- disk-sk-2 组织org-1中"),
        "task-ak-1 org- disk-sk-2 组织…中"
    );
    assert_eq!(mask_account_ids(""), "");
}

/// 流式响应逐块转发：上游还没结束，第一块就已经到达客户端
#[tokio::test]
async fn native_streaming_response_is_forwarded_incrementally() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // 手写一个分两次写出、中间停顿的上游
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut buf = vec![0u8; 4096];
        let _ = stream.read(&mut buf).await;
        stream
            .write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n6\r\nfirst\n\r\n")
            .await
            .unwrap();
        stream.flush().await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        stream
            .write_all(b"7\r\nsecond\n\r\n0\r\n\r\n")
            .await
            .unwrap();
    });
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("routing.json"), r#"{"models":[]}"#).unwrap();
    let router = Router::new(Config {
        third_party_url: "http://127.0.0.1:9".into(),
        third_party_protocol: Protocol::Responses,
        chatgpt_url: upstream.clone(),
        openai_url: upstream,
        routing_catalog_path: dir.path().join("routing.json"),
        activity_log_path: None,
        third_party_key: Arc::new(|_, _| Ok("k".into())),
        max_body_bytes: 0,
        proxy: None,
        claude_routing_path: None,
        workbuddy_routing_path: None,
        router_token: Arc::new(|| Err("not set".to_owned())),
        keepalive: Duration::ZERO,
        locale: None,
        key_verdicts: None,
    })
    .unwrap();
    let request = hyper::Request::builder()
        .method("POST")
        .uri("/v1/responses")
        .header("host", "127.0.0.1:1")
        .header("authorization", OFFICIAL_TOKEN)
        .body(Bytes::from_static(br#"{"model":"gpt-5.6-sol"}"#))
        .unwrap();
    let started = std::time::Instant::now();
    let response = router.handle(request, "127.0.0.1:5".parse().unwrap()).await;
    let mut body = response.into_body();
    let first = body.frame().await.unwrap().unwrap().into_data().unwrap();
    assert_eq!(&first[..], b"first\n");
    assert!(
        started.elapsed() < std::time::Duration::from_millis(500),
        "第一块被缓冲到了上游结束之后"
    );
}

// ---------- 协议转换（wecode 只支持 Chat Completions 的实测情况） ----------

impl Harness {
    async fn chat(third_party: Option<Responder>) -> Self {
        let mut h = Self::new(third_party).await;
        h.router = Router::new(Config {
            third_party_url: format!("{}/openai/v1", h.third_party.url),
            third_party_protocol: Protocol::Chat,
            chatgpt_url: format!("{}/backend-api/codex", h.chatgpt.url),
            openai_url: format!("{}/v1", h.openai.url),
            routing_catalog_path: h.dir.path().join("routing.json"),
            activity_log_path: Some(h.dir.path().join("router.log")),
            third_party_key: Arc::new(|_, _| Ok(THIRD_PARTY_KEY.to_owned())),
            max_body_bytes: 0,
            proxy: None,
            claude_routing_path: None,
            workbuddy_routing_path: None,
            router_token: Arc::new(|| Err("not set".to_owned())),
            keepalive: Duration::ZERO,
            locale: None,
            key_verdicts: None,
        })
        .unwrap();
        h
    }
}

fn chat_sse(chunks: &[&str]) -> Responder {
    let mut body = String::new();
    for chunk in chunks {
        body.push_str(&format!("data: {chunk}\n\n"));
    }
    body.push_str("data: [DONE]\n\n");
    Arc::new(move |_| {
        (
            200,
            vec![("content-type".into(), "text/event-stream".into())],
            body.clone().into_bytes(),
        )
    })
}

const RESPONSES_BODY: &str = r#"{"model":"weibo-glm-5","stream":true,"store":false,"instructions":"You are Codex.",
  "include":["reasoning.encrypted_content"],"prompt_cache_key":"k",
  "tools":[{"type":"function","name":"exec_command","parameters":{"type":"object"}},{"type":"web_search"}],
  "input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"hi"}]}]}"#;

/// AC4：路由把 Codex 的 Responses 请求转成 Chat Completions，再把流转回来
#[tokio::test]
async fn ac4_chat_protocol_translates_both_directions() {
    let h = Harness::chat(Some(chat_sse(&[
        r#"{"choices":[{"index":0,"delta":{"content":"你好"}}]}"#,
        r#"{"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}"#,
        r#"{"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":1,"total_tokens":10}}"#,
    ])))
    .await;
    let res = h.send(post(RESPONSES_BODY)).await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert!(res
        .header("content-type")
        .unwrap_or("")
        .contains("text/event-stream"));
    let out = res.text();
    for want in [
        "event: response.created",
        "event: response.output_text.delta",
        "你好",
        "event: response.completed",
        "\"input_tokens\":9",
    ] {
        assert!(out.contains(want), "客户端流里缺少 {want}:\n{out}");
    }
    let got = h.third_party.only();
    assert_eq!(got.path, "/openai/v1/chat/completions");
    assert_eq!(
        got.header("authorization"),
        Some(&*format!("Bearer {THIRD_PARTY_KEY}"))
    );
    assert!(!got.dump().contains("official"));
    let chat = json(&got.body);
    assert_eq!(chat["model"], "weibo/glm-5");
    assert_eq!(chat["stream"], true);
    assert_eq!(chat["messages"].as_array().unwrap().len(), 2);
    assert_eq!(chat["tools"].as_array().unwrap().len(), 1);
    let raw = String::from_utf8_lossy(&got.body);
    for leaked in ["prompt_cache_key", "encrypted_content", "web_search"] {
        assert!(!raw.contains(leaked), "{leaked} 漏进了 chat 请求");
    }
}

/// AC6：上游的工具调用转成 Codex 的 function_call 条目
#[tokio::test]
async fn ac6_chat_protocol_tool_call() {
    let h = Harness::chat(Some(chat_sse(&[
        r#"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"exec_command","arguments":"{\"cmd\":\"cat hello.txt\"}"}}]}}]}"#,
        r#"{"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}"#,
    ])))
    .await;
    let out = h.send(post(RESPONSES_BODY)).await.text();
    assert!(
        out.contains("\"type\":\"function_call\"")
            && out.contains("\"call_id\":\"call_1\"")
            && out.contains("cat hello.txt"),
        "{out}"
    );
}

/// 客户端流里最后一个事件的名字
fn last_event(sse: &str) -> &str {
    sse.lines()
        .filter_map(|line| line.strip_prefix("event: "))
        .next_back()
        .unwrap_or("")
}

/// 第三方网关中途断流（没有 `[DONE]` 也没有 finish_reason）：最后一个事件是 response.failed，
/// 不能把半截回答标成完成；不要流式的客户端同样拿到 failed
#[tokio::test]
async fn chat_stream_cut_before_terminator_ends_with_failed() {
    let h = Harness::chat(Some(Arc::new(|_| {
        (
            200,
            vec![("content-type".into(), "text/event-stream".into())],
            "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"半截\"}}]}\n\n"
                .as_bytes()
                .to_vec(),
        )
    })))
    .await;
    let out = h.send(post(RESPONSES_BODY)).await.text();
    assert_eq!(last_event(&out), "response.failed", "{out}");
    assert!(!out.contains("event: response.completed"), "{out}");
    assert!(out.contains("disconnected"), "{out}");

    let res = h
        .send(post(
            r#"{"model":"weibo-glm-5","stream":false,"input":"hi"}"#,
        ))
        .await;
    assert_eq!(json(&res.body)["status"], "failed", "{}", res.text());
}

/// 正常收尾（`[DONE]`，或只给 finish_reason）：最后一个事件是 response.completed
#[tokio::test]
async fn chat_stream_with_terminator_ends_with_completed() {
    let finish_only: Responder = Arc::new(|_| {
        (
            200,
            vec![("content-type".into(), "text/event-stream".into())],
            br#"data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}

"#
            .to_vec(),
        )
    });
    for respond in [
        chat_sse(&[r#"{"choices":[{"index":0,"delta":{"content":"ok"}}]}"#]),
        finish_only,
    ] {
        let h = Harness::chat(Some(respond)).await;
        let out = h.send(post(RESPONSES_BODY)).await.text();
        assert_eq!(last_event(&out), "response.completed", "{out}");
    }
}

/// 网关报错时 Codex 要拿到状态码和能读的错误文字（wecode 的错误体不是 OpenAI 的格式）
#[tokio::test]
async fn chat_protocol_upstream_error_is_readable() {
    let h = Harness::chat(Some(Arc::new(|_| {
        (429, vec![("content-type".into(), "application/json".into())],
         r#"{"type":"error","error":{"type":"error","message":"当月商业模型 token 额度已用尽"}}"#.as_bytes().to_vec())
    })))
    .await;
    let res = h.send(post(RESPONSES_BODY)).await;
    assert_eq!(res.status, 429);
    assert!(json(&res.body)["error"]["message"]
        .as_str()
        .unwrap()
        .contains("额度已用尽"));
}

/// AC8：远程压缩对上游是一次非流式“请总结”，回给 Codex 恰好一个压缩条目
#[tokio::test]
async fn ac8_chat_protocol_compaction() {
    let h = Harness::chat(Some(Arc::new(|_| {
        (200, vec![("content-type".into(), "application/json".into())],
         br#"{"choices":[{"message":{"role":"assistant","content":"SUMMARY TEXT"}}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}"#.to_vec())
    })))
    .await;
    let body = r#"{"model":"weibo-glm-5","stream":true,"input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"long"}]},{"type":"compaction_trigger"}]}"#;
    let res = h.send(post(body)).await;
    assert_eq!(json(&h.third_party.only().body)["stream"], false);
    let out = res.text();
    assert_eq!(
        out.matches("event: response.output_item.done").count(),
        1,
        "{out}"
    );
    assert!(out.contains("\"type\":\"compaction\"") && out.contains("event: response.completed"));
    assert!(
        !out.contains("SUMMARY TEXT"),
        "摘要应当被编码进压缩条目，而不是明文出现"
    );
}

/// 不要流式的客户端拿到的是一个完整的 Responses 对象
#[tokio::test]
async fn chat_protocol_non_streaming_client() {
    let h = Harness::chat(Some(chat_sse(&[
        r#"{"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}"#,
    ])))
    .await;
    let res = h
        .send(post(
            r#"{"model":"weibo-glm-5","stream":false,"input":"hi"}"#,
        ))
        .await;
    let response = json(&res.body);
    assert_eq!(response["object"], "response");
    assert_eq!(response["status"], "completed");
    assert_eq!(response["output"][0]["content"][0]["text"], "ok");
}

const EFFORT_BODY: &str = r#"{"model":"weibo-glm-5","stream":true,"reasoning":{"effort":"xhigh","summary":"auto"},
  "input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"hi"}]}]}"#;

const EFFORT_REJECTED: &[u8] =
    br#"{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}}"#;

/// Codex 的 reasoning.effort 转成 reasoning_effort；上游因它 400 → 去掉恰好重发一次
#[tokio::test]
async fn chat_protocol_forwards_reasoning_effort_and_drops_it_once_when_rejected() {
    let ok =
        chat_sse(&[r#"{"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}"#]);
    let h = Harness::chat(Some(ok.clone())).await;
    assert_eq!(h.send(post(EFFORT_BODY)).await.status, 200);
    assert_eq!(json(&h.third_party.only().body)["reasoning_effort"], "high");

    let h = Harness::chat(Some(Arc::new(move |req: &Captured| {
        if json(&req.body).get("reasoning_effort").is_some() {
            (400, vec![], EFFORT_REJECTED.to_vec())
        } else {
            ok(req)
        }
    })))
    .await;
    let res = h.send(post(EFFORT_BODY)).await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert!(res.text().contains("event: response.completed"));
    let all = h.third_party.all();
    assert_eq!(all.len(), 2, "恰好重发一次");
    assert_eq!(json(&all[0].body)["reasoning_effort"], "high");
    assert!(json(&all[1].body).get("reasoning_effort").is_none());
    let mut first = json(&all[0].body);
    first.as_object_mut().unwrap().remove("reasoning_effort");
    assert_eq!(first, json(&all[1].body));
    assert_eq!(
        all[1].header("authorization"),
        Some(&*format!("Bearer {THIRD_PARTY_KEY}"))
    );
}

/// 去掉后仍 400 不再重发（错误形状、密钥擦除照旧）；没发 effort 或 400 与它无关都不重发
#[tokio::test]
async fn chat_protocol_reasoning_effort_retry_is_bounded() {
    let h = Harness::chat(Some(Arc::new(|req: &Captured| {
        let echoed = req.header("authorization").unwrap_or("").to_owned();
        (
            400,
            vec![],
            format!(r#"{{"error":{{"message":"reasoning_effort unsupported ({echoed})"}}}}"#)
                .into_bytes(),
        )
    })))
    .await;
    let res = h.send(post(EFFORT_BODY)).await;
    assert_eq!(res.status, 400);
    assert_eq!(h.third_party.all().len(), 2);
    let error = json(&res.body);
    assert_eq!(error["error"]["type"], "upstream_error");
    assert_eq!(error["error"]["code"], 400);
    assert!(!res.text().contains(THIRD_PARTY_KEY), "{}", res.text());
    // 请求没带推理强度 → 没发 → 不重发
    let res = h.send(post(RESPONSES_BODY)).await;
    assert_eq!(res.status, 400);
    assert_eq!(h.third_party.all().len(), 3);

    let h = Harness::chat(Some(Arc::new(|_: &Captured| {
        (
            400,
            vec![],
            br#"{"error":{"message":"context length exceeded"}}"#.to_vec(),
        )
    })))
    .await;
    assert_eq!(h.send(post(EFFORT_BODY)).await.status, 400);
    assert_eq!(
        h.third_party.all().len(),
        1,
        "与 reasoning 无关的 400 不重发"
    );
}

/// 压缩请求同样带、同样能去掉重发
#[tokio::test]
async fn chat_protocol_compaction_retries_without_reasoning_effort() {
    let h = Harness::chat(Some(Arc::new(|req: &Captured| {
        if json(&req.body).get("reasoning_effort").is_some() {
            return (400, vec![], EFFORT_REJECTED.to_vec());
        }
        (200, vec![("content-type".into(), "application/json".into())],
         br#"{"choices":[{"message":{"role":"assistant","content":"SUMMARY"}}],"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}"#.to_vec())
    })))
    .await;
    let body = r#"{"model":"weibo-glm-5","stream":true,"reasoning":{"effort":"low"},"input":[{"type":"message","role":"user","content":"long"},{"type":"compaction_trigger"}]}"#;
    let res = h.send(post(body)).await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert!(res.text().contains("\"type\":\"compaction\""));
    let all = h.third_party.all();
    assert_eq!(all.len(), 2);
    assert_eq!(json(&all[0].body)["reasoning_effort"], "low");
    assert_eq!(json(&all[1].body)["stream"], false);
    assert!(json(&all[1].body).get("reasoning_effort").is_none());
}

/// 历史里有本工具的推理条目（摘要「先读 a」）与一轮工具调用：转成 Chat 时 assistant 带 reasoning_content
fn passback_body(effort: bool) -> String {
    let reasoning = if effort {
        r#""reasoning":{"effort":"high"},"#
    } else {
        ""
    };
    format!(
        r#"{{"model":"weibo-glm-5","stream":true,{reasoning}"input":[
      {{"type":"message","role":"user","content":"看看 a"}},
      {{"type":"reasoning","id":"{}1","summary":[{{"type":"summary_text","text":"先读 a"}}]}},
      {{"type":"function_call","call_id":"call_1","name":"exec_command","arguments":"{{}}"}},
      {{"type":"function_call_output","call_id":"call_1","output":"内容"}}]}}"#,
        crate::translate::REASONING_ID_PREFIX
    )
}

const CONTENT_REJECTED: &[u8] =
    br#"{"error":{"message":"unknown field reasoning_content","type":"invalid_request_error"}}"#;

fn has_reasoning_content(body: &[u8]) -> bool {
    String::from_utf8_lossy(body).contains("reasoning_content")
}

/// AC4（Codex）：上游因 reasoning_content 回 400 → 去掉全部后重发一次并成功；仍 400 则原样回、不再重发
#[tokio::test]
async fn chat_protocol_drops_reasoning_content_once_when_rejected() {
    let ok =
        chat_sse(&[r#"{"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}"#]);
    let h = Harness::chat(Some(Arc::new(move |req: &Captured| {
        if has_reasoning_content(&req.body) {
            (400, vec![], CONTENT_REJECTED.to_vec())
        } else {
            ok(req)
        }
    })))
    .await;
    let res = h.send(post(&passback_body(false))).await;
    assert_eq!(res.status, 200, "{}", res.text());
    let all = h.third_party.all();
    assert_eq!(all.len(), 2, "恰好重发一次");
    assert_eq!(
        json(&all[0].body)["messages"][1]["reasoning_content"],
        "先读 a"
    );
    assert!(!has_reasoning_content(&all[1].body));
    let mut first = json(&all[0].body);
    first["messages"][1]
        .as_object_mut()
        .unwrap()
        .remove("reasoning_content");
    assert_eq!(first, json(&all[1].body));

    let h = Harness::chat(Some(Arc::new(|_: &Captured| {
        (400, vec![], CONTENT_REJECTED.to_vec())
    })))
    .await;
    let res = h.send(post(&passback_body(false))).await;
    assert_eq!(res.status, 400);
    assert!(res.text().contains("reasoning_content"), "{}", res.text());
    assert_eq!(h.third_party.all().len(), 2, "至多一次");
}

/// 推理强度与思考内容各被点名拒收一次：各去掉一次，共发三次；都一直 400 时也只发三次
#[tokio::test]
async fn chat_protocol_effort_and_reasoning_content_retries_are_independent() {
    let ok =
        chat_sse(&[r#"{"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}"#]);
    let h = Harness::chat(Some(Arc::new(move |req: &Captured| {
        if has_reasoning_content(&req.body) {
            (400, vec![], CONTENT_REJECTED.to_vec())
        } else if json(&req.body).get("reasoning_effort").is_some() {
            (400, vec![], EFFORT_REJECTED.to_vec())
        } else {
            ok(req)
        }
    })))
    .await;
    let res = h.send(post(&passback_body(true))).await;
    assert_eq!(res.status, 200, "{}", res.text());
    let all: Vec<serde_json::Value> = h.third_party.all().iter().map(|r| json(&r.body)).collect();
    assert_eq!(all.len(), 3);
    assert!(
        all[1].get("reasoning_effort").is_some(),
        "点名的是 reasoning_content，先去它"
    );
    assert!(!all[1].to_string().contains("reasoning_content"));
    assert!(all[2].get("reasoning_effort").is_none());

    let h = Harness::chat(Some(Arc::new(|_: &Captured| {
        (
            400,
            vec![],
            br#"{"error":{"message":"reasoning is not supported"}}"#.to_vec(),
        )
    })))
    .await;
    assert_eq!(h.send(post(&passback_body(true))).await.status, 400);
    assert_eq!(
        h.third_party.all().len(),
        2,
        "说不清的拒收只去推理强度，不动思考内容"
    );
}

/// AC7：从第三方模型切回官方模型时，历史里本功能产生的推理条目要剔除，否则官方上游会拒绝整个请求
#[tokio::test]
async fn ac7_native_request_is_cleaned_of_our_items() {
    let h = Harness::chat(None).await;
    let body = format!(
        r#"{{"model":"gpt-5.6-sol","input":[{{"type":"reasoning","id":"{}1","summary":[]}},{{"type":"message","role":"user","content":[{{"type":"input_text","text":"go on"}}]}}]}}"#,
        crate::translate::REASONING_ID_PREFIX
    );
    h.send(post(&body)).await;
    let got = h.chatgpt.only();
    let raw = String::from_utf8_lossy(&got.body);
    assert!(
        !raw.contains(crate::translate::REASONING_ID_PREFIX) && raw.contains("go on"),
        "{raw}"
    );
    assert_eq!(got.header("authorization"), Some(OFFICIAL_TOKEN));
}

/// 真实环境里见过一次：进程刚重启后的第一个上游连接瞬时失败。
/// 连接没建立成功时一个字节都还没发出去，重试一次是安全的。
#[tokio::test]
async fn connect_failure_is_retried_once() {
    // 先占一个端口再放掉，得到一个此刻没人监听的地址
    let probe = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = probe.local_addr().unwrap();
    drop(probe);
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        let listener = TcpListener::bind(address).await.unwrap();
        let (stream, _) = listener.accept().await.unwrap();
        let service = service_fn(|_req: hyper::Request<hyper::body::Incoming>| async {
            Ok::<_, std::convert::Infallible>(hyper::Response::new(Full::new(Bytes::from_static(
                b"{\"late\":true}",
            ))))
        });
        let _ = hyper::server::conn::http1::Builder::new()
            .serve_connection(TokioIo::new(stream), service)
            .await;
    });
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("routing.json"), r#"{"models":[]}"#).unwrap();
    let router = Router::new(Config {
        third_party_url: "http://127.0.0.1:9".into(),
        third_party_protocol: Protocol::Responses,
        chatgpt_url: format!("http://{address}"),
        openai_url: format!("http://{address}"),
        routing_catalog_path: dir.path().join("routing.json"),
        activity_log_path: None,
        third_party_key: Arc::new(|_, _| Ok("k".into())),
        max_body_bytes: 0,
        proxy: None,
        claude_routing_path: None,
        workbuddy_routing_path: None,
        router_token: Arc::new(|| Err("not set".to_owned())),
        keepalive: Duration::ZERO,
        locale: None,
        key_verdicts: None,
    })
    .unwrap();
    let request = hyper::Request::builder()
        .method("POST")
        .uri("/v1/responses")
        .header("host", "127.0.0.1:1")
        .header("authorization", OFFICIAL_TOKEN)
        .body(Bytes::from_static(br#"{"model":"gpt-5.6-sol"}"#))
        .unwrap();
    let response = router.handle(request, "127.0.0.1:5".parse().unwrap()).await;
    assert_eq!(response.status(), 200);
}

// ---------- 独立验证（2026-09-20）发现的问题的回归测试 ----------

/// 解析失败不能成为放行到官方上游的理由：不管什么方法、什么路径，只要请求体看起来是 JSON 或声明为 JSON，读不懂就拒绝
#[tokio::test]
async fn unreadable_json_fails_closed_on_any_method_and_path() {
    let secret = SECRET_CONTENT;
    let cases: Vec<(&str, &str, &str, String)> = vec![
        (
            "PUT",
            "/v1/responses",
            "application/json",
            format!(r#"{{"model":"weibo-glm-5","input":"{secret}"}} x"#),
        ),
        (
            "PATCH",
            "/v1/responses",
            "application/json",
            format!(r#"{{"model":"weibo-glm-5","input":"{secret}""#),
        ),
        (
            "POST",
            "/v1/chat/completions",
            "text/plain",
            format!(r#"{{"model":"weibo-glm-5","input":"{secret}"}} trailing"#),
        ),
        (
            "POST",
            "/v1/other",
            "text/plain",
            format!(r#"  {{"model":"weibo-glm-5","input":"{secret}""#),
        ),
    ];
    for (method, path, content_type, body) in cases {
        let h = Harness::new(None).await;
        let mut req = post(&body);
        req.method = method.into();
        req.path = path.into();
        req.headers.retain(|(k, _)| k != "content-type");
        req.headers
            .push(("content-type".into(), content_type.into()));
        let res = h.send(req).await;
        assert_eq!(res.status, 400, "{method} {path}");
        assert_eq!(
            h.official_reached() + h.third_party.all().len(),
            0,
            "{method} {path}: 不应转发"
        );
    }
}

/// zstd 请求体里第一帧之后还有内容（第二帧或残片）：拒绝。否则第一帧写官方模型、后面藏内网请求就能骗过分流
#[tokio::test]
async fn zstd_body_with_anything_after_the_first_frame_is_rejected() {
    let first = zstd_frame(br#"{"model":"gpt-5.6-sol"}"#);
    let second =
        zstd_frame(format!(r#"{{"model":"weibo-glm-5","input":"{SECRET_CONTENT}"}}"#).as_bytes());
    for tail in [second, vec![0x28, 0xB5, 0x2F]] {
        let h = Harness::new(None).await;
        let mut req = post("");
        req.body = [first.clone(), tail].concat();
        req.headers.push(("content-encoding".into(), "zstd".into()));
        assert_eq!(h.send(req).await.status, 400);
        assert_eq!(h.official_reached(), 0);
    }
}

/// 路径里的 `..` 和空段不转发：否则能带着凭据访问上游同主机的其他路径
#[tokio::test]
async fn path_traversal_is_rejected() {
    for path in ["/v1/../../etc", "/v1/responses/../../x", "/v1//responses"] {
        let h = Harness::new(None).await;
        let mut req = post(r#"{"model":"gpt-5.6-sol"}"#);
        req.path = path.into();
        assert_eq!(h.send(req).await.status, 400, "{path}");
        assert_eq!(h.official_reached(), 0, "{path}");
    }
}

/// 自动审阅的会话识别：三个会话头里任何一个对得上都算同一会话
#[tokio::test]
async fn auto_review_block_matches_any_session_header() {
    let h = Harness::new(None).await;
    let mut first = post(r#"{"model":"weibo-glm-5","input":"hi"}"#);
    first.headers.push(("thread-id".into(), "t-1".into()));
    first
        .headers
        .push(("x-codex-window-id".into(), "w-1".into()));
    h.send(first).await;
    let mut review = post(&format!(
        r#"{{"model":"codex-auto-review","input":"{SECRET_CONTENT}"}}"#
    ));
    review
        .headers
        .push(("x-codex-window-id".into(), "w-1".into()));
    assert_eq!(h.send(review).await.status, 409);
    h.nothing_secret_reached_official();
}

// ---------- 官方模型名的请求不外发（#135） ----------

/// 去掉 OpenAI 凭据（`Authorization`、`ChatGPT-Account-ID`）的请求：独立服务商接法下 Codex 发来的就是这样
fn without_credentials(mut req: TestRequest) -> TestRequest {
    req.headers
        .retain(|(k, _)| k != "authorization" && k != "chatgpt-account-id");
    req
}

fn in_session(mut req: TestRequest, session: &str) -> TestRequest {
    req.headers.push(("session-id".into(), session.into()));
    req
}

/// Codex 起标题的请求：`x-codex-turn-metadata` 里 `thread_source` 是 `thread_title`
fn as_title_request(req: TestRequest, session: &str) -> TestRequest {
    title_request_with(req, session, None)
}

/// 同上，元数据里另带标题轮的开始时间 `turn_started_at_unix_ms`
fn as_title_request_at(req: TestRequest, session: &str, started_at: u64) -> TestRequest {
    title_request_with(req, session, Some(started_at))
}

fn title_request_with(mut req: TestRequest, session: &str, started_at: Option<u64>) -> TestRequest {
    let started_at = started_at
        .map(|ms| format!(r#","turn_started_at_unix_ms":{ms}"#))
        .unwrap_or_default();
    req.headers.push((
        "x-codex-turn-metadata".into(),
        format!(
            r#"{{"session_id":"{session}","thread_id":"{session}","thread_source":"thread_title"{started_at}}}"#
        ),
    ));
    in_session(req, session)
}

/// 会话里普通的一轮，元数据带这一轮的开始时间
fn in_turn(mut req: TestRequest, session: &str, started_at: u64) -> TestRequest {
    req.headers.push((
        "x-codex-turn-metadata".into(),
        format!(
            r#"{{"session_id":"{session}","thread_id":"{session}","thread_source":"user","turn_started_at_unix_ms":{started_at}}}"#
        ),
    ));
    in_session(req, session)
}

/// 真实抓包里桌面端标题轮的开始时间（触发它的主轮晚 35 ms 开始）
const TITLE_STARTED_AT: u64 = 1_791_224_386_753;

fn title_body() -> String {
    format!(r#"{{"model":"gpt-5.6-luna","input":"{SECRET_CONTENT}","stream":true}}"#)
}

/// (a) 不带凭据、又不归第三方的请求本地拒绝：官方上游一个请求都收不到。第三方模型照常转发
#[tokio::test]
async fn uncredentialed_official_request_is_rejected_locally() {
    let h = Harness::new(None).await;
    let res = h
        .send(without_credentials(post(&format!(
            r#"{{"model":"gpt-5.6-luna","input":"{SECRET_CONTENT}"}}"#
        ))))
        .await;
    assert_eq!(res.status, 409, "{}", res.text());
    assert_eq!(
        json(&res.body)["error"]["type"],
        "sophia_gateway",
        "{}",
        res.text()
    );
    let res = h
        .send(without_credentials(get("/v1/models?client_version=1")))
        .await;
    assert_eq!(res.status, 409, "没有请求体的也不转官方");
    assert_eq!(h.official_reached(), 0);
    assert!(
        h.log().contains("result=official_needs_login"),
        "{}",
        h.log()
    );

    let res = h
        .send(without_credentials(post(
            r#"{"model":"weibo-glm-5","input":"hi"}"#,
        )))
        .await;
    assert_eq!(res.status, 200, "第三方模型不需要 OpenAI 凭据");
    assert_eq!(h.third_party.all().len(), 1);
}

/// (b) 带凭据的官方请求照旧转官方：只有 API key 走 OpenAI API，只有账号头走 ChatGPT 后端
#[tokio::test]
async fn credentialed_official_request_still_goes_to_official() {
    let h = Harness::new(None).await;
    let mut req = post(r#"{"model":"gpt-5.6-sol","input":"hi"}"#);
    req.headers = vec![("authorization".into(), "Bearer sk-openai-user-key".into())];
    assert_eq!(h.send(req).await.status, 200);
    assert_eq!(h.openai.all().len(), 1);

    let mut req = post(r#"{"model":"gpt-5.6-sol","input":"hi"}"#);
    req.headers = vec![("chatgpt-account-id".into(), "acct-123".into())];
    assert_eq!(h.send(req).await.status, 200);
    assert_eq!(h.chatgpt.all().len(), 1);
}

/// (c) 用过第三方模型的会话里起标题：改发给这个会话的第三方模型，内容不到官方
#[tokio::test]
async fn title_request_in_third_party_session_goes_to_that_sessions_model() {
    let h = Harness::new(Some(sse_ok())).await;
    h.send(in_session(
        post(r#"{"model":"weibo-glm-5","input":"hi"}"#),
        "sess-1",
    ))
    .await;
    // 另一个会话用的是另一家第三方模型：标题跟着自己的会话走
    h.send(in_session(
        post(r#"{"model":"kimi-k3","input":"hi"}"#),
        "sess-2",
    ))
    .await;
    let res = h
        .send(as_title_request(post(&title_body()), "sess-1"))
        .await;
    assert_eq!(res.status, 200, "{}", res.text());
    let all = h.third_party.all();
    assert_eq!(all.len(), 3);
    let got = all.last().unwrap();
    assert_eq!(got.path, "/openai/responses");
    let sent = json(&got.body);
    assert_eq!(sent["model"], "weibo/glm-5");
    assert_eq!(sent["input"], SECRET_CONTENT);
    assert_eq!(
        got.header("authorization"),
        Some(&*format!("Bearer {THIRD_PARTY_KEY}"))
    );
    assert!(!got.dump().contains("official-chatgpt-token"));
    assert_eq!(h.official_reached(), 0);
    assert!(
        h.log().contains("route=third_party model=weibo-glm-5"),
        "{}",
        h.log()
    );
}

/// (c) 续：上游只认 Chat Completions 时，改写后的起标题请求同样走协议转换
#[tokio::test]
async fn title_request_rewrite_goes_through_protocol_translation() {
    let h = Harness::chat(Some(chat_sse(&[
        r#"{"choices":[{"index":0,"delta":{"content":"{\"title\":\"x\"}"}}]}"#,
        r#"{"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}"#,
    ])))
    .await;
    h.send(in_session(post(RESPONSES_BODY), "sess-1")).await;
    let res = h
        .send(as_title_request(post(&title_body()), "sess-1"))
        .await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert!(res.text().contains("response.completed"), "{}", res.text());
    let all = h.third_party.all();
    assert_eq!(all.len(), 2);
    assert_eq!(all[1].path, "/openai/v1/chat/completions");
    assert_eq!(json(&all[1].body)["model"], "weibo/glm-5");
    assert_eq!(h.official_reached(), 0);
}

/// Codex 起标题开的是一个临时的新会话，会话标识路由没见过：按刚刚经过路由的那一轮判断
#[tokio::test]
async fn title_request_from_an_unseen_session_follows_the_latest_turn() {
    let h = Harness::new(None).await;
    h.send(in_session(
        post(r#"{"model":"kimi-k3","input":"hi"}"#),
        "sess-1",
    ))
    .await;
    let res = h
        .send(as_title_request(post(&title_body()), "title-thread"))
        .await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(json(&h.third_party.all()[1].body)["model"], "kimi-k3");
    assert_eq!(h.official_reached(), 0);

    // 最近一轮是官方模型：标题照旧走官方
    h.send(in_session(
        post(r#"{"model":"gpt-5.6-sol","input":"hi"}"#),
        "sess-2",
    ))
    .await;
    h.send(as_title_request(post(&title_body()), "title-thread-2"))
        .await;
    assert_eq!(h.chatgpt.all().len(), 2);
    assert_eq!(h.third_party.all().len(), 2);
}

/// 桌面端标题轮比主轮早开始、可能先到：上一轮是别的会话的官方轮时，不跟它走，
/// 等到开始时间对得上的主轮再定，改发给主轮的第三方模型
#[tokio::test]
async fn title_arriving_before_its_turn_waits_for_it() {
    let h = Harness::new(None).await;
    h.send(in_turn(
        post(r#"{"model":"gpt-5.6-sol","input":"hi"}"#),
        "other",
        TITLE_STARTED_AT - 60_000,
    ))
    .await;
    let title = h.send(as_title_request_at(
        post(&title_body()),
        "title-thread",
        TITLE_STARTED_AT,
    ));
    let turn = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        h.send(in_turn(
            post(r#"{"model":"weibo-glm-5","input":"hi"}"#),
            "sess-1",
            TITLE_STARTED_AT + 35,
        ))
        .await
    };
    let (title, turn) = tokio::join!(title, turn);
    assert_eq!(turn.status, 200, "{}", turn.text());
    assert_eq!(title.status, 200, "{}", title.text());
    let all = h.third_party.all();
    assert_eq!(all.len(), 2);
    let sent = all
        .iter()
        .map(|req| json(&req.body))
        .find(|body| body["input"] == SECRET_CONTENT)
        .expect("标题请求应当发给第三方");
    assert_eq!(sent["model"], "weibo/glm-5");
    assert_eq!(h.official_reached(), 1, "只有早先那一轮官方请求");
    h.nothing_secret_reached_official();
}

/// 记下了多个会话：标题跟开始时间最接近的那一轮走，而不是最近记下的那一轮；相差一样时取最近记下的
#[tokio::test]
async fn title_follows_the_turn_with_the_closest_start_time() {
    let h = Harness::new(None).await;
    h.send(in_turn(
        post(r#"{"model":"kimi-k3","input":"hi"}"#),
        "sess-1",
        TITLE_STARTED_AT + 35,
    ))
    .await;
    h.send(in_turn(
        post(r#"{"model":"gpt-5.6-sol","input":"hi"}"#),
        "sess-2",
        TITLE_STARTED_AT + 3_000,
    ))
    .await;
    let res = h
        .send(as_title_request_at(
            post(&title_body()),
            "title-thread",
            TITLE_STARTED_AT,
        ))
        .await;
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(json(&h.third_party.all()[1].body)["model"], "kimi-k3");
    assert_eq!(h.official_reached(), 1);

    // 前后各 100 ms 各有一轮：取后记下的那一轮
    h.send(in_turn(
        post(r#"{"model":"gpt-5.6-sol","input":"hi"}"#),
        "sess-3",
        TITLE_STARTED_AT + 10_000 - 100,
    ))
    .await;
    h.send(in_turn(
        post(r#"{"model":"weibo-glm-5","input":"hi"}"#),
        "sess-4",
        TITLE_STARTED_AT + 10_000 + 100,
    ))
    .await;
    h.send(as_title_request_at(
        post(&title_body()),
        "title-thread-2",
        TITLE_STARTED_AT + 10_000,
    ))
    .await;
    let all = h.third_party.all();
    assert_eq!(all.len(), 4);
    assert_eq!(json(&all[3].body)["model"], "weibo/glm-5");
    h.nothing_secret_reached_official();
}

/// 等不到开始时间对得上的一轮：退回全局最近的一轮（原来的兜底）
#[tokio::test]
async fn title_without_a_matching_turn_falls_back_to_the_latest() {
    let mut h = Harness::new(None).await;
    h.title_wait(Duration::from_millis(50));
    h.send(in_turn(
        post(r#"{"model":"kimi-k3","input":"hi"}"#),
        "sess-1",
        TITLE_STARTED_AT - 60_000,
    ))
    .await;
    let begun = Instant::now();
    let res = h
        .send(as_title_request_at(
            post(&title_body()),
            "title-thread",
            TITLE_STARTED_AT,
        ))
        .await;
    assert!(begun.elapsed() >= Duration::from_millis(50), "应当等过");
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(json(&h.third_party.all()[1].body)["model"], "kimi-k3");
    assert_eq!(h.official_reached(), 0);

    // 最近一轮是官方：照旧走官方
    h.send(in_turn(
        post(r#"{"model":"gpt-5.6-sol","input":"hi"}"#),
        "sess-2",
        TITLE_STARTED_AT - 30_000,
    ))
    .await;
    h.send(as_title_request_at(
        post(&title_body()),
        "title-thread-2",
        TITLE_STARTED_AT,
    ))
    .await;
    assert_eq!(h.chatgpt.all().len(), 2);
    assert_eq!(h.third_party.all().len(), 2);
}

/// 标题请求没带开始时间：不等，照旧跟全局最近的一轮走
#[tokio::test]
async fn title_without_a_start_time_does_not_wait() {
    let h = Harness::new(None).await;
    h.send(in_turn(
        post(r#"{"model":"kimi-k3","input":"hi"}"#),
        "sess-1",
        TITLE_STARTED_AT - 60_000,
    ))
    .await;
    let begun = Instant::now();
    let res = h
        .send(as_title_request(post(&title_body()), "title-thread"))
        .await;
    assert!(
        begun.elapsed() < TITLE_TURN_WAIT / 2,
        "不应等待：{:?}",
        begun.elapsed()
    );
    assert_eq!(res.status, 200, "{}", res.text());
    assert_eq!(json(&h.third_party.all()[1].body)["model"], "kimi-k3");
    assert_eq!(h.official_reached(), 0);
}

/// (d) 只用官方模型的会话里起标题：照旧原样转官方。读不懂的元数据头不当作起标题
#[tokio::test]
async fn title_request_in_official_session_goes_to_official() {
    let h = Harness::new(None).await;
    h.send(in_session(
        post(r#"{"model":"gpt-5.6-sol","input":"hi"}"#),
        "sess-1",
    ))
    .await;
    let body = title_body();
    let res = h.send(as_title_request(post(&body), "sess-1")).await;
    assert_eq!(res.status, 200, "{}", res.text());
    let all = h.chatgpt.all();
    assert_eq!(all.len(), 2);
    assert_eq!(all[1].body, body.as_bytes(), "请求体必须逐字节相同");
    assert_eq!(h.third_party.all().len(), 0);

    // 第三方会话里，元数据头读不懂或不是起标题：不改写，按原来的规则转官方
    h.send(in_session(
        post(r#"{"model":"weibo-glm-5","input":"hi"}"#),
        "sess-2",
    ))
    .await;
    for metadata in [
        "not json",
        r#"{"thread_source":"user"}"#,
        r#"["thread_title"]"#,
    ] {
        let mut req = in_session(post(r#"{"model":"gpt-5.6-luna","input":"hi"}"#), "sess-2");
        req.headers
            .push(("x-codex-turn-metadata".into(), metadata.into()));
        assert_eq!(h.send(req).await.status, 200, "{metadata}");
    }
    assert_eq!(h.chatgpt.all().len(), 5);
    assert_eq!(h.third_party.all().len(), 1);
}

/// (e) 第三方会话里起标题、却说不出该用哪个第三方模型（它已不在路由清单里）：本地拒绝，哪儿都不发
#[tokio::test]
async fn title_request_without_a_usable_session_model_is_rejected() {
    let h = Harness::new(None).await;
    h.send(in_session(
        post(r#"{"model":"weibo-glm-5","input":"hi"}"#),
        "sess-1",
    ))
    .await;
    h.catalog(r#"{"models":[{"slug":"kimi-k3"}]}"#);
    let res = h
        .send(as_title_request(post(&title_body()), "sess-1"))
        .await;
    assert_eq!(res.status, 409, "{}", res.text());
    assert_eq!(h.official_reached(), 0);
    assert_eq!(h.third_party.all().len(), 1);
    assert!(
        h.log().contains("result=thread_title_blocked"),
        "{}",
        h.log()
    );
}

/// 状态接口里的模型名同样要清洗和截断
#[tokio::test]
async fn status_does_not_echo_raw_model_names() {
    let h = Harness::new(None).await;
    let bidi = char::from_u32(0x202e).unwrap();
    let zero_width = char::from_u32(0x200b).unwrap();
    let model = format!("{}{bidi}", "x".repeat(5000));
    h.send(post(&serde_json::json!({ "model": model }).to_string()))
        .await;
    let status = h.router.status();
    assert!(status.last_model.chars().count() <= 120 && !status.last_model.contains(bidi));
    let cleaned = log_safe(&format!("a{bidi}b{zero_width}c"));
    assert!(!cleaned.contains(bidi) && !cleaned.contains(zero_width));
}

/// 网关的错误体里若回显了第三方密钥，不能原样转给本机客户端
#[tokio::test]
async fn chat_error_body_does_not_relay_the_third_party_key() {
    let h = Harness::chat(Some(Arc::new(|req: &Captured| {
        let echoed = req.header("authorization").unwrap_or("").to_owned();
        (
            401,
            vec![],
            format!(r#"{{"error":{{"message":"bad credentials: {echoed}"}}}}"#).into_bytes(),
        )
    })))
    .await;
    let res = h.send(post(RESPONSES_BODY)).await;
    assert_eq!(res.status, 403);
    assert!(!res.text().contains(THIRD_PARTY_KEY), "{}", res.text());
}

/// 来源校验必须先于读请求体：带 Origin 的请求不该等它把几十兆请求体发完才被拒绝；请求头迟迟不来也不能一直占着连接
#[tokio::test]
async fn origin_is_checked_before_the_body_is_read() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let h = Harness::new(None).await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(h.router.clone().serve(listener));
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    // 声明 50MB 的请求体，但只发请求头
    stream
        .write_all(format!("POST /v1/responses HTTP/1.1\r\nHost: {address}\r\nOrigin: http://evil.example\r\nContent-Length: 52428800\r\n\r\n").as_bytes())
        .await
        .unwrap();
    let mut buffer = vec![0u8; 256];
    let read = tokio::time::timeout(std::time::Duration::from_secs(2), stream.read(&mut buffer))
        .await
        .expect("应当立刻拒绝，而不是等请求体")
        .unwrap();
    assert!(
        String::from_utf8_lossy(&buffer[..read]).starts_with("HTTP/1.1 403"),
        "{}",
        String::from_utf8_lossy(&buffer[..read])
    );
}

/// AC30（代理验证）：本机转发引入的额外延迟 P95 < 50ms
#[tokio::test]
async fn ac30_proxy_overhead_p95_under_50ms() {
    let h = Harness::new(None).await;
    let mut durations = Vec::new();
    for _ in 0..50 {
        let started = std::time::Instant::now();
        assert_eq!(h.send(post(r#"{"model":"gpt-5.6-sol"}"#)).await.status, 200);
        durations.push(started.elapsed());
    }
    durations.sort();
    assert!(
        durations[47] < std::time::Duration::from_millis(50),
        "P95 = {:?}",
        durations[47]
    );
}

/// 密钥兜底不能只在协议转换那条路上：原样转发的第三方路径同样可能回显密钥
#[tokio::test]
async fn responses_error_body_does_not_relay_the_third_party_key() {
    let h = Harness::new(Some(Arc::new(|req: &Captured| {
        let echoed = req.header("authorization").unwrap_or("").to_owned();
        (
            401,
            vec![("content-type".into(), "application/json".into())],
            format!(r#"{{"error":{{"message":"bad credentials: {echoed}"}}}}"#).into_bytes(),
        )
    })))
    .await;
    let res = h.send(post(r#"{"model":"weibo-glm-5"}"#)).await;
    assert_eq!(res.status, 403);
    assert!(!res.text().contains(THIRD_PARTY_KEY), "{}", res.text());
}

// ---------------------------------------------------------------------------
// 多家第三方网关：每条路由带归属，上游地址、协议、密钥都按归属取
// ---------------------------------------------------------------------------

const KEY_A: &str = "sk-provider-a-secret";
const KEY_B: &str = "sk-provider-b-secret";

/// 两家网关各一个假上游；路由清单在创建之后写入，顺带验证“加一家不用重启路由”
struct TwoProviders {
    h: Harness,
    a: FakeUpstream,
    b: FakeUpstream,
}

impl TwoProviders {
    async fn new(protocol_b: &str, respond_b: Option<Responder>) -> Self {
        let h = Harness::with_key(
            None,
            Arc::new(|_, provider: &str| match provider {
                "a" => Ok(KEY_A.to_owned()),
                "b" => Ok(KEY_B.to_owned()),
                other => Err(format!("no key for {other}")),
            }),
        )
        .await;
        let a = FakeUpstream::start(None).await;
        let b = FakeUpstream::start(respond_b).await;
        h.catalog(&format!(
            r#"{{"providers":[
                 {{"id":"a","base_url":"{}/openai/v1","protocol":"responses"}},
                 {{"id":"b","base_url":"{}/api/v1","protocol":"{protocol_b}"}}],
               "models":[
                 {{"slug":"a-deepseek-v4","upstream_model":"deepseek/v4","provider":"a"}},
                 {{"slug":"b-deepseek-v4","upstream_model":"deepseek-v4","provider":"b"}}]}}"#,
            a.url, b.url
        ));
        Self { h, a, b }
    }
}

#[tokio::test]
async fn each_provider_gets_only_its_own_requests_and_key() {
    let t = TwoProviders::new("responses", None).await;

    let res =
        t.h.send(post(r#"{"model":"a-deepseek-v4","input":"hi"}"#))
            .await;
    assert_eq!(res.status, 200, "{}", res.text());
    let got = t.a.only();
    assert_eq!(got.path, "/openai/v1/responses");
    assert_eq!(
        got.header("authorization"),
        Some(&*format!("Bearer {KEY_A}"))
    );
    assert!(String::from_utf8_lossy(&got.body).contains(r#""model":"deepseek/v4""#));
    assert!(t.b.all().is_empty(), "b 不该收到 a 的请求");

    let res =
        t.h.send(post(r#"{"model":"b-deepseek-v4","input":"hi"}"#))
            .await;
    assert_eq!(res.status, 200, "{}", res.text());
    let got = t.b.only();
    assert_eq!(got.path, "/api/v1/responses");
    assert_eq!(
        got.header("authorization"),
        Some(&*format!("Bearer {KEY_B}"))
    );
    assert!(String::from_utf8_lossy(&got.body).contains(r#""model":"deepseek-v4""#));

    // 密钥不串：每家只见过自己的；旧的单上游和官方上游什么都没收到
    assert_eq!(t.a.all().len(), 1);
    assert!(!t.a.only().dump().contains(KEY_B));
    assert!(!t.b.only().dump().contains(KEY_A));
    assert!(t.h.third_party.all().is_empty());
    assert!(t.h.chatgpt.all().is_empty() && t.h.openai.all().is_empty());
}

#[tokio::test]
async fn protocol_is_per_provider() {
    let chat_reply: Responder = Arc::new(|_req: &Captured| {
        (
            200,
            vec![("content-type".into(), "text/event-stream".into())],
            b"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n".to_vec(),
        )
    });
    let t = TwoProviders::new("chat", Some(chat_reply)).await;

    // a 原生支持 Responses：原样转发到 /responses
    t.h.send(post(
        r#"{"model":"a-deepseek-v4","input":"hi","stream":true}"#,
    ))
    .await;
    assert_eq!(t.a.only().path, "/openai/v1/responses");

    // b 只支持 Chat Completions：同样的请求被转换后发到 /chat/completions
    let res =
        t.h.send(post(
            r#"{"model":"b-deepseek-v4","input":"hi","stream":true}"#,
        ))
        .await;
    assert_eq!(res.status, 200, "{}", res.text());
    let got = t.b.only();
    assert_eq!(got.path, "/api/v1/chat/completions");
    let body: serde_json::Value = serde_json::from_slice(&got.body).unwrap();
    assert_eq!(body["model"], "deepseek-v4");
    assert!(body["messages"].is_array(), "{body}");
}

#[tokio::test]
async fn one_providers_missing_key_does_not_affect_the_other() {
    let h = Harness::with_key(
        None,
        Arc::new(|_, provider: &str| match provider {
            "a" => Ok(KEY_A.to_owned()),
            _ => Err("not set".to_owned()),
        }),
    )
    .await;
    let a = FakeUpstream::start(None).await;
    let b = FakeUpstream::start(None).await;
    h.catalog(&format!(
        r#"{{"providers":[{{"id":"a","base_url":"{}/v1","protocol":"responses"}},
                          {{"id":"b","base_url":"{}/v1","protocol":"responses"}}],
            "models":[{{"slug":"a-m","provider":"a"}},{{"slug":"b-m","provider":"b"}}]}}"#,
        a.url, b.url
    ));
    assert_eq!(h.send(post(r#"{"model":"a-m"}"#)).await.status, 200);
    let res = h.send(post(r#"{"model":"b-m"}"#)).await;
    assert_eq!(res.status, 403, "{}", res.text());
    assert!(b.all().is_empty(), "没有密钥就不该发出请求");
}

/// 归属不明、上游缺失或上游地址不安全：一律拒绝，绝不回落到官方或别家。
/// 回 403 而不是 502：Codex 会把 5xx 重试好几次，清单不改重试也没用；文字点名网关和原因
#[tokio::test]
async fn a_route_without_a_usable_provider_fails_closed() {
    let h = Harness::new(None).await;
    let elsewhere = FakeUpstream::start(None).await;
    for (why, want, catalog) in [
        (
            "归属指向不存在的上游",
            r#"third-party gateway "ghost" is not in Sophia's routing list"#,
            r#"{"providers":[],"models":[{"slug":"x-m","provider":"ghost"}]}"#.to_owned(),
        ),
        (
            "明文 http 且不是本机：密钥会走明文",
            r#"the address saved for third-party gateway "x" is not usable"#,
            r#"{"providers":[{"id":"x","base_url":"http://gateway.example/v1","protocol":"chat"}],
                "models":[{"slug":"x-m","provider":"x"}]}"#
                .to_owned(),
        ),
        (
            "地址里带用户名密码",
            r#"the address saved for third-party gateway "x" is not usable"#,
            format!(
                r#"{{"providers":[{{"id":"x","base_url":"http://u:p@{}/v1","protocol":"chat"}}],
                    "models":[{{"slug":"x-m","provider":"x"}}]}}"#,
                elsewhere.url.trim_start_matches("http://")
            ),
        ),
        (
            "不是 http(s)",
            r#"the address saved for third-party gateway "x" is not usable"#,
            r#"{"providers":[{"id":"x","base_url":"file:///etc/passwd","protocol":"chat"}],
                "models":[{"slug":"x-m","provider":"x"}]}"#
                .to_owned(),
        ),
    ] {
        h.catalog(&catalog);
        let res = h.send(post(r#"{"model":"x-m","input":"secret"}"#)).await;
        assert_eq!(res.status, 403, "{why}: {}", res.text());
        let message = json(&res.body)["error"]["message"]
            .as_str()
            .unwrap_or("")
            .to_owned();
        assert!(message.contains(want), "{why}: {message}");
        assert!(elsewhere.all().is_empty(), "{why}");
        assert!(
            h.third_party.all().is_empty(),
            "{why}: 不能回落到旧的单上游"
        );
        assert!(
            h.chatgpt.all().is_empty() && h.openai.all().is_empty(),
            "{why}: 不能回落到官方"
        );
    }
}

/// 一家的上游写坏了，不能连累清单里的另一家
#[tokio::test]
async fn a_broken_provider_entry_does_not_take_down_the_others() {
    let h = Harness::new(None).await;
    let good = FakeUpstream::start(None).await;
    h.catalog(&format!(
        r#"{{"providers":[{{"id":"bad","base_url":"not a url","protocol":"chat"}},
                          {{"id":"good","base_url":"{}/v1","protocol":"responses"}}],
            "models":[{{"slug":"bad-m","provider":"bad"}},{{"slug":"good-m","provider":"good"}}]}}"#,
        good.url
    ));
    assert_eq!(h.send(post(r#"{"model":"good-m"}"#)).await.status, 200);
    assert_eq!(good.all().len(), 1);
    assert_eq!(h.send(post(r#"{"model":"bad-m"}"#)).await.status, 403);
}

/// 路由不带归属、启动参数里也没有旧的单上游：不知道发给谁，回 403，任何上游都收不到
#[tokio::test]
async fn a_route_without_an_owner_fails_closed() {
    let mut h = Harness::new(None).await;
    h.router = Router::new(Config {
        third_party_url: String::new(),
        third_party_protocol: Protocol::Responses,
        chatgpt_url: format!("{}/backend-api/codex", h.chatgpt.url),
        openai_url: format!("{}/v1", h.openai.url),
        routing_catalog_path: h.dir.path().join("routing.json"),
        activity_log_path: None,
        third_party_key: Arc::new(|_, _| Ok(THIRD_PARTY_KEY.to_owned())),
        max_body_bytes: 0,
        proxy: None,
        claude_routing_path: None,
        workbuddy_routing_path: None,
        router_token: Arc::new(|| Err("not set".to_owned())),
        keepalive: Duration::ZERO,
        locale: None,
        key_verdicts: None,
    })
    .unwrap();
    let res = h.send(post(r#"{"model":"weibo-glm-5"}"#)).await;
    assert_eq!(res.status, 403, "{}", res.text());
    assert!(
        res.text()
            .contains("does not say which third-party gateway"),
        "{}",
        res.text()
    );
    assert!(h.third_party.all().is_empty());
    assert_eq!(h.official_reached(), 0, "不能回落到官方");
}

/// 旧格式的清单（路由不带归属）仍走启动参数给的那个上游，密钥按迁移来的那一家取
#[tokio::test]
async fn routes_without_a_provider_use_the_startup_upstream_and_the_legacy_key() {
    let asked = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = asked.clone();
    let h = Harness::with_key(
        None,
        Arc::new(move |_, provider: &str| {
            seen.lock().unwrap().push(provider.to_owned());
            Ok(THIRD_PARTY_KEY.to_owned())
        }),
    )
    .await;
    assert_eq!(h.send(post(r#"{"model":"kimi-k3"}"#)).await.status, 200);
    assert_eq!(h.third_party.all().len(), 1);
    assert_eq!(*asked.lock().unwrap(), ["default"]);
}

// 家 claude 的路由测试，复用上面的假上游与 Harness
#[path = "claude_tests.rs"]
mod claude_tests;

// 家 workbuddy 的路由测试（#266）
#[path = "workbuddy_tests.rs"]
mod workbuddy_tests;

/// `router.log` 有上限（spec 2026-10-04-local-diagnostics R2）：已到上限、或这一行写进去会越过上限，
/// 先改名 `router.log.1`，只留一份旧的
#[test]
fn activity_log_rotates_past_the_limit() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path().canonicalize().unwrap();
    let log = dir.join("gateway-logs").join("router.log");
    let old = dir.join("gateway-logs/router.log.1");
    let read = |p: &std::path::Path| std::fs::read_to_string(p).unwrap();
    append_activity_line(&log, "first line\n", 16);
    // 11 + 7 > 16：先换
    append_activity_line(&log, "second\n", 16);
    assert_eq!(read(&old), "first line\n");
    assert_eq!(read(&log), "second\n");
    // 7 + 6 ≤ 16：接着写
    append_activity_line(&log, "third\n", 16);
    assert_eq!(read(&log), "second\nthird\n");
    // 比上限还长的一行：换出旧的，自己写进新文件
    append_activity_line(&log, "0123456789abcdefghij\n", 16);
    assert_eq!(read(&old), "second\nthird\n");
    assert_eq!(read(&log), "0123456789abcdefghij\n");
    // 已经越过上限：再写一行先换，旧的只留一份
    append_activity_line(&log, "fifth\n", 16);
    assert_eq!(read(&old), "0123456789abcdefghij\n");
    assert_eq!(read(&log), "fifth\n");
}

/// `router.log` 同样经统一的去隐私（Codex 复审 3）：模型名像密钥、路径带用户名都不原样落盘
#[test]
fn activity_log_lines_are_redacted() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path().canonicalize().unwrap();
    let path = dir.join("router.log");
    let log = ActivityLog {
        path: Some(path.clone()),
        lock: Arc::new(Mutex::new(())),
    };
    log.write(
        Instant::now(),
        "codex",
        "POST",
        "/Users/alice/a?api_key=opaque123",
        "sk-ant-api03-abcdefghijklmnopqrstuv",
        Route::ThirdParty,
        400,
        "rejected",
        " fallback=/Users/bob/x",
        None,
    );
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(!text.contains("sk-ant-api03"), "{text}");
    assert!(!text.contains("alice"), "{text}");
    assert!(!text.contains("bob"), "{text}");
    assert!(!text.contains("opaque123"), "{text}");
    assert!(text.contains("path=~/a"), "{text}");
    assert!(
        text.contains("route=third_party status=") || text.contains("route=third_party model="),
        "{text}"
    );
}

/// Codex 复审第二轮：先去隐私、再换空白，`Bearer x` 与制表符分隔的 JSON 照样认得出
#[test]
fn activity_log_redacts_before_flattening_whitespace() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path().canonicalize().unwrap();
    let path = dir.join("router.log");
    let log = ActivityLog {
        path: Some(path.clone()),
        lock: Arc::new(Mutex::new(())),
    };
    for model in [
        "Bearer opaqueCredential987654321",
        "{\"api_key\":\t\"opaqueCredential987654321\"}",
    ] {
        log.write(
            Instant::now(),
            "codex",
            "POST",
            "/v1/responses",
            model,
            Route::ThirdParty,
            400,
            "rejected",
            "",
            None,
        );
    }
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(!text.contains("opaqueCredential"), "{text}");
    assert_eq!(text.lines().count(), 2, "{text}");
}

/// Codex 复审第三轮：Claude 上游原话等附加字段同样先去隐私、再换空白（`log_field` 是所有活动日志字段的共用入口）
#[test]
fn log_field_redacts_before_flattening() {
    for raw in [
        "Bearer opaqueCredential987654321",
        "{\"api_key\":\t\"opaqueCredential987654321\"}",
    ] {
        let field = log_field(raw);
        assert!(!field.contains("opaqueCredential"), "{field}");
        assert!(!field.contains(char::is_whitespace), "{field}");
    }
    assert_eq!(log_field(""), "-");
}
// ---------- 密钥结论（#144） ----------

type Verdicts = Arc<Mutex<Vec<(Agent, String, KeyVerdict)>>>;

/// 报给编排层的密钥结论记进一个表；上游的状态码、路由取到的密钥都可以中途换
struct VerdictHarness {
    h: Harness,
    verdicts: Verdicts,
    status: Arc<std::sync::atomic::AtomicU16>,
    key: Arc<Mutex<String>>,
}

impl VerdictHarness {
    async fn new(protocol: Protocol) -> Self {
        let status = Arc::new(std::sync::atomic::AtomicU16::new(401));
        let answer = status.clone();
        let respond: Responder = Arc::new(move |_| {
            match answer.load(Ordering::SeqCst) {
            200 => (
                200,
                vec![("content-type".into(), "text/event-stream".into())],
                b"data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
                    .to_vec(),
            ),
            code => (
                code,
                vec![("content-type".into(), "application/json".into())],
                format!(r#"{{"error":{{"message":"bad key {THIRD_PARTY_KEY}"}}}}"#).into_bytes(),
            ),
        }
        });
        let mut h = Harness::new(Some(respond)).await;
        let key = Arc::new(Mutex::new(THIRD_PARTY_KEY.to_owned()));
        let verdicts: Verdicts = Arc::default();
        let (read_key, record) = (key.clone(), verdicts.clone());
        h.router = Router::new(Config {
            third_party_url: format!("{}/openai/v1", h.third_party.url),
            third_party_protocol: protocol,
            chatgpt_url: format!("{}/backend-api/codex", h.chatgpt.url),
            openai_url: format!("{}/v1", h.openai.url),
            routing_catalog_path: h.dir.path().join("routing.json"),
            activity_log_path: Some(h.dir.path().join("router.log")),
            third_party_key: Arc::new(move |_, _| Ok(read_key.lock().unwrap().clone())),
            max_body_bytes: 0,
            proxy: None,
            claude_routing_path: None,
            workbuddy_routing_path: None,
            router_token: Arc::new(|| Err("not set".to_owned())),
            keepalive: Duration::ZERO,
            locale: None,
            key_verdicts: Some(Arc::new(move |agent, provider: &str, verdict| {
                record
                    .lock()
                    .unwrap()
                    .push((agent, provider.to_owned(), verdict));
            })),
        })
        .unwrap();
        Self {
            h,
            verdicts,
            status,
            key,
        }
    }

    fn answer(&self, status: u16) {
        self.status.store(status, Ordering::SeqCst);
    }

    fn verdicts(&self) -> Vec<(Agent, String, KeyVerdict)> {
        self.verdicts.lock().unwrap().clone()
    }
}

/// 第三方 401 报「被拒」（带去了密钥的原文），2xx 报「接受」；同一把密钥、同一结论只报一次，
/// 换了密钥重报；别的失败（403、5xx）说明不了密钥，不报。两种协议都是
#[tokio::test]
async fn key_verdicts_are_reported_on_change_only() {
    for protocol in [Protocol::Responses, Protocol::Chat] {
        let v = VerdictHarness::new(protocol).await;
        let request = || post(RESPONSES_BODY);
        assert_eq!(v.h.send(request()).await.status, 403);
        let verdicts = v.verdicts();
        assert_eq!(verdicts.len(), 1, "{protocol:?}: {verdicts:?}");
        let (agent, provider, verdict) = &verdicts[0];
        assert_eq!((*agent, provider.as_str()), (Agent::Codex, "default"));
        let KeyVerdict::Rejected { detail } = verdict else {
            panic!("{protocol:?}: {verdict:?}");
        };
        assert!(detail.contains("401"), "{detail}");
        assert!(
            !detail.contains(THIRD_PARTY_KEY),
            "原文里不能有密钥：{detail}"
        );

        assert_eq!(v.h.send(request()).await.status, 403);
        assert_eq!(v.verdicts().len(), 1, "{protocol:?}：结论没变，不再报");

        // 403 只说这个模型用不了，说明不了密钥（#446）：换了密钥也不报
        *v.key.lock().unwrap() = "sk-another-key".to_owned();
        v.answer(403);
        assert_eq!(v.h.send(request()).await.status, 403);
        assert_eq!(v.verdicts().len(), 1, "{protocol:?}：403 不说明密钥");

        v.answer(401);
        assert_eq!(v.h.send(request()).await.status, 403);
        assert_eq!(v.verdicts().len(), 2, "{protocol:?}：换了密钥，重报");

        v.answer(500);
        v.h.send(request()).await;
        assert_eq!(v.verdicts().len(), 2, "{protocol:?}：5xx 不说明密钥");

        v.answer(200);
        let res = v.h.send(request()).await;
        assert_eq!(res.status, 200, "{protocol:?}: {}", res.text());
        v.h.send(request()).await;
        let verdicts = v.verdicts();
        assert_eq!(verdicts.len(), 3, "{protocol:?}: {verdicts:?}");
        assert_eq!(
            verdicts[2],
            (Agent::Codex, "default".to_owned(), KeyVerdict::Accepted)
        );
    }
}

/// 没接编排层（`key_verdicts: None`）时照常回 403，什么都不报
#[tokio::test]
async fn without_a_sink_key_rejection_still_answers_403() {
    let respond: Responder = Arc::new(|_| (401, vec![], b"{}".to_vec()));
    let h = Harness::new(Some(respond)).await;
    assert_eq!(h.send(post(RESPONSES_BODY)).await.status, 403);
}

// ---------- 一律跟随系统代理（#569 撤回 #264） ----------

/// 一个连不上的代理地址：占一个端口再放掉，连过去会被拒
async fn dead_proxy() -> url::Url {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    url::Url::parse(&format!("http://{addr}")).unwrap()
}

impl Harness {
    /// 同 [`Harness::new`]，但系统代理指向 `proxy`（每个地址都走它）
    async fn behind_proxy(proxy: url::Url) -> Self {
        let mut h = Self::new(None).await;
        h.router = Router::new(Config {
            third_party_url: String::new(),
            third_party_protocol: Protocol::Responses,
            chatgpt_url: format!("{}/backend-api/codex", h.chatgpt.url),
            openai_url: format!("{}/v1", h.openai.url),
            routing_catalog_path: h.dir.path().join("routing.json"),
            activity_log_path: Some(h.dir.path().join("router.log")),
            third_party_key: Arc::new(|_, _| Ok(THIRD_PARTY_KEY.to_owned())),
            max_body_bytes: 0,
            proxy: Some(Arc::new(move |_| Some(proxy.clone()))),
            claude_routing_path: None,
            workbuddy_routing_path: None,
            router_token: Arc::new(|| Err("not set".to_owned())),
            keepalive: Duration::ZERO,
            locale: None,
            key_verdicts: None,
        })
        .unwrap();
        h
    }
}

/// 旧版本写的清单里标了 `direct` 的上游照常读，但和没标的一样跟随系统代理：代理挂了两家都连不上，
/// 原文都写明走的是哪个代理
#[tokio::test]
async fn every_upstream_follows_the_system_proxy_even_if_an_old_list_says_direct() {
    let proxy = dead_proxy().await;
    let h = Harness::behind_proxy(proxy.clone()).await;
    let cn = FakeUpstream::start(None).await;
    let global = FakeUpstream::start(None).await;
    h.catalog(&format!(
        r#"{{"providers":[{{"id":"cn","base_url":"{}/v1","protocol":"responses","direct":true}},
                          {{"id":"global","base_url":"{}/v1","protocol":"responses"}}],
            "models":[{{"slug":"cn-m","provider":"cn"}},{{"slug":"global-m","provider":"global"}}]}}"#,
        cn.url, global.url
    ));
    let want = format!("via proxy 127.0.0.1:{}", proxy.port().unwrap());
    for model in ["cn-m", "global-m"] {
        let res = h
            .send(post(&format!(r#"{{"model":"{model}","input":"hi"}}"#)))
            .await;
        assert_eq!(res.status, 502, "{model}: {}", res.text());
        assert!(res.text().contains(&want), "{model}: {}", res.text());
    }
    assert!(cn.requests.lock().unwrap().is_empty());
    assert!(global.requests.lock().unwrap().is_empty());
}
