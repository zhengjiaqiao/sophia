//! MCP `发现` 的数据（#695）：取每日数据任务发布的两份文件、验签、落盘缓存，在本机排榜单与搜索。
//! 规则都在 core（`sophia_core::market::mcp_board`）；这里只联网、验签、存取。
//!
//! - 榜单快照 `mcp-board.json`：先显示缓存（没有就随包那份），过了 `BOARD_TTL` 由前端在后台要一次刷新；
//!   验签不过、读不懂、连不上都退回缓存，再不行用随包的（同 skill 热门）
//! - 官方索引 `mcp-index.json.zst`（约 6 MB，不随包）：第一次搜索时取，过了 `INDEX_TTL` 搜索时顺带重取；
//!   取不到时搜索只查榜单快照那份，灰面板说明
//! - 两处地址：腾讯云 COS（国内线路）在前，GitHub Release 在后；签名用数据专用的 minisign 公钥 `src-tauri/mcp-data.pub`
use super::*;
use sophia_core::market::mcp_board::{
    self as data,
    search::{self, Candidate},
    snapshot::{self, BoardServer, BoardSnapshot, IndexItem},
};

/// 发布物的两处地址（文件名接在后面）
const BASES: [&str; 2] = [
    "https://sophia-releases-1258113621.cos.ap-shanghai.myqcloud.com/mcp/",
    "https://github.com/zhengjiaqiao/sophia/releases/download/mcp-data/",
];
const BOARD_FILE: &str = "mcp-board.json";
const INDEX_FILE: &str = "mcp-index.json.zst";

/// 每日 MCP 数据专用的公钥：`src-tauri/mcp-data.pub` 就是 `tauri signer generate` 产出的 `.pub` 原文（一行 base64）。
/// 和应用更新那把分开（决策记录 2026-12-15-695）：更新私钥不进每天处理外部数据的任务，数据私钥泄露发一版换公钥就能补救。
/// 还是占位值 `REPLACE-WITH-MCP-DATA-PUBLIC-KEY` 时什么都验不过，发现页只用随包快照
const PUBKEY_FILE: &str = include_str!("../../mcp-data.pub");

/// 榜单快照过多久要后台刷新（每日任务一天一次；隔几个小时看一眼够了）
const BOARD_TTL: u64 = 3 * 3600;
/// 官方索引多久重取一次（只管搜索；6 MB 不值得天天下）
const INDEX_TTL: u64 = 7 * 86_400;
/// 失败之后多久内不再试
const RETRY_SECS: u64 = 10 * 60;
const BOARD_CAP: u64 = 16 * 1024 * 1024;
const INDEX_CAP: u64 = 64 * 1024 * 1024;
const SIG_CAP: u64 = 4096;
/// 搜索结果最多几条
pub(super) const SEARCH_ROWS: usize = 100;

/// 调试版可以指到本机的测试数据与测试公钥（`scripts/qa/mcp-board-qa.sh`）；正式版只认上面两处
fn bases() -> Vec<String> {
    #[cfg(debug_assertions)]
    if let Ok(base) = std::env::var("SOPHIA_MCP_DATA_URL") {
        return vec![base];
    }
    BASES.iter().map(|b| b.to_string()).collect()
}

fn pubkey() -> String {
    #[cfg(debug_assertions)]
    if let Ok(key) = std::env::var("SOPHIA_MCP_DATA_PUBKEY") {
        return key;
    }
    PUBKEY_FILE.trim().to_string()
}

/// minisign 验签：`key` 与 `sig` 都是 Tauri 的写法（整份文本再 base64 一次）
fn verify(bytes: &[u8], sig: &[u8], key: &str) -> Result<(), String> {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let text = |raw: &[u8]| -> Result<String, String> {
        let decoded = b64
            .decode(raw.trim_ascii())
            .map_err(|e| format!("base64: {e}"))?;
        String::from_utf8(decoded).map_err(|e| e.to_string())
    };
    let key = minisign_verify::PublicKey::decode(&text(key.as_bytes())?)
        .map_err(|e| format!("public key: {e}"))?;
    let sig =
        minisign_verify::Signature::decode(&text(sig)?).map_err(|e| format!("signature: {e}"))?;
    key.verify(bytes, &sig, false)
        .map_err(|e| format!("signature check failed: {e}"))
}

/// 落盘的目录（应用数据目录下；单测不落盘）
fn data_dir() -> Option<PathBuf> {
    if cfg!(test) {
        return None;
    }
    crate::runtime_store_dir().ok().map(|d| d.join("mcp-data"))
}

/// 一份数据：内存里的、取到它的时刻（unix 秒）
struct Held<T> {
    at: u64,
    value: Arc<T>,
}

impl<T> Clone for Held<T> {
    fn clone(&self) -> Self {
        Held {
            at: self.at,
            value: self.value.clone(),
        }
    }
}

#[derive(Default)]
struct Attempt {
    at: Option<u64>,
    failure: Option<NetFailure>,
}

/// 一份发布物的状态：内存、上次尝试、同时只取一次
struct Slot<T> {
    held: Mutex<Option<Held<T>>>,
    /// 磁盘那份读过了没有（读过、没有也算）
    disk_read: Mutex<bool>,
    attempt: Mutex<Attempt>,
    serial: tokio::sync::Mutex<()>,
}

impl<T> Default for Slot<T> {
    fn default() -> Self {
        Slot {
            held: Mutex::new(None),
            disk_read: Mutex::new(false),
            attempt: Mutex::new(Attempt::default()),
            serial: tokio::sync::Mutex::new(()),
        }
    }
}

impl<T> Slot<T> {
    fn held(&self) -> Option<Held<T>> {
        guard(&self.held).clone()
    }

    fn due(&self, ttl: u64, t: u64, force: bool) -> bool {
        let attempt = guard(&self.attempt);
        force
            || (!self.held().is_some_and(|h| fresh(h.at, t, ttl))
                && !attempt.at.is_some_and(|at| fresh(at, t, RETRY_SECS)))
    }

    fn fallback(&self) -> Option<Fallback> {
        let attempt = guard(&self.attempt);
        attempt.failure.as_ref().map(|failure| {
            Fallback::from_failure(
                &sophia_core::t!("market.service.mcpDirectory"),
                self.held().map(|h| h.at),
                failure,
            )
        })
    }

    fn record(&self, t: u64, failure: Option<NetFailure>) {
        let mut attempt = guard(&self.attempt);
        attempt.at = Some(t);
        attempt.failure = failure;
    }
}

/// 官方索引：条目与搜索比对串
pub(super) struct Index {
    items: Vec<IndexItem>,
}

#[derive(Default)]
pub(super) struct McpData {
    board: Slot<BoardSnapshot>,
    index: Slot<Index>,
}

/// 落盘的：发布物原文（验过签的）与取到它的时刻
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiskMeta {
    at: u64,
}

fn read_disk(file: &str) -> Option<(u64, Vec<u8>)> {
    let dir = data_dir()?;
    let bytes = std::fs::read(dir.join(file)).ok()?;
    let meta: DiskMeta =
        serde_json::from_slice(&std::fs::read(dir.join(format!("{file}.at"))).ok()?).ok()?;
    Some((meta.at, bytes))
}

fn write_disk(file: &str, at: u64, bytes: &[u8]) {
    let Some(dir) = data_dir() else {
        return;
    };
    let tmp = dir.join(format!("{file}.tmp"));
    let ok = std::fs::create_dir_all(&dir).is_ok()
        && std::fs::write(&tmp, bytes).is_ok()
        && std::fs::rename(&tmp, dir.join(file)).is_ok();
    if ok {
        let meta = serde_json::to_vec(&DiskMeta { at }).unwrap_or_default();
        let _ = write_atomic(&dir.join(format!("{file}.at")), &meta);
    } else {
        log::warn!("mcp-data: could not save {file}");
    }
}

fn parse_index(zst: &[u8]) -> Option<Index> {
    let json = snapshot::unzstd(zst)?;
    let (_, items) = snapshot::parse_index(&json)?;
    Some(Index { items })
}

impl MarketState {
    /// 取一份发布物与它的签名，验过才返回。两处地址依次试，返回最后一处的失败
    async fn fetch_signed(&self, file: &str, cap: u64) -> Result<Vec<u8>, NetFailure> {
        let key = pubkey();
        let mut last = None;
        for base in bases() {
            let url = format!("{base}{file}");
            let got = async {
                let bytes =
                    Self::read_capped(self.get(&url, Some(DOWNLOAD_TIMEOUT), false).await?, cap)
                        .await?;
                let sig_url = format!("{url}.sig");
                let sig =
                    Self::read_capped(self.get(&sig_url, None, false).await?, SIG_CAP).await?;
                verify(&bytes, &sig, &key).map_err(|why| NetFailure {
                    error: NetError::Unreadable,
                    detail: sophia_core::redact::redact(&format!("GET {url}\n{why}")),
                })?;
                Ok::<_, NetFailure>(bytes)
            }
            .await;
            match got {
                Ok(bytes) => return Ok(bytes),
                Err(failure) => last = Some(failure),
            }
        }
        Err(last.unwrap_or_else(|| NetFailure::new(NetError::Client, "", "no data address")))
    }

    /// 此刻的榜单快照：内存 → 磁盘 → 随包。第二项是取到它的时刻（随包为 None）
    fn mcp_board_now(&self) -> (Arc<BoardSnapshot>, Option<u64>) {
        let slot = &self.mcp_data.board;
        {
            let mut read = guard(&slot.disk_read);
            if !*read {
                *read = true;
                if let Some((at, bytes)) = read_disk(BOARD_FILE) {
                    if let Some(snap) = snapshot::parse_board(&bytes) {
                        *guard(&slot.held) = Some(Held {
                            at,
                            value: Arc::new(snap),
                        });
                    }
                }
            }
        }
        match slot.held() {
            Some(h) => (h.value, Some(h.at)),
            None => (bundled_board(), None),
        }
    }

    /// 到时候（或 `force`）就取一次新的榜单快照
    pub(super) async fn refresh_mcp_board(&self, force: bool) {
        let slot = &self.mcp_data.board;
        self.mcp_board_now();
        if !slot.due(BOARD_TTL, now(), force) {
            return;
        }
        let _serial = slot.serial.lock().await;
        if !slot.due(BOARD_TTL, now(), force) {
            return;
        }
        let result = self
            .fetch_signed(BOARD_FILE, BOARD_CAP)
            .await
            .and_then(|bytes| {
                snapshot::parse_board(&bytes)
                    .map(|snap| (snap, bytes.clone()))
                    .ok_or_else(|| {
                        NetFailure::unreadable(
                            BOARD_FILE,
                            "not a board snapshot this app reads",
                            &bytes,
                        )
                    })
            });
        let t = now();
        match result {
            Ok((snap, bytes)) => {
                write_disk(BOARD_FILE, t, &bytes);
                *guard(&slot.held) = Some(Held {
                    at: t,
                    value: Arc::new(snap),
                });
                slot.record(t, None);
            }
            Err(failure) => slot.record(t, Some(failure)),
        }
    }

    /// 搜索要的官方索引：没有、或过了 `INDEX_TTL` 就取（失败了照用手上的）。解析在阻塞线程上做
    async fn mcp_index(&self) -> Option<Arc<Index>> {
        let slot = &self.mcp_data.index;
        let _serial = slot.serial.lock().await;
        let first = !std::mem::replace(&mut *guard(&slot.disk_read), true);
        if first {
            if let Some((at, bytes)) = read_disk(INDEX_FILE) {
                let parsed = tauri::async_runtime::spawn_blocking(move || parse_index(&bytes))
                    .await
                    .ok()
                    .flatten();
                if let Some(index) = parsed {
                    *guard(&slot.held) = Some(Held {
                        at,
                        value: Arc::new(index),
                    });
                }
            }
        }
        if slot.due(INDEX_TTL, now(), false) {
            let result = self.fetch_signed(INDEX_FILE, INDEX_CAP).await;
            let t = now();
            match result {
                Ok(bytes) => {
                    let parsed = tauri::async_runtime::spawn_blocking(move || {
                        parse_index(&bytes).map(|index| (index, bytes))
                    })
                    .await
                    .ok()
                    .flatten();
                    match parsed {
                        Some((index, bytes)) => {
                            write_disk(INDEX_FILE, t, &bytes);
                            *guard(&slot.held) = Some(Held {
                                at: t,
                                value: Arc::new(index),
                            });
                            slot.record(t, None);
                        }
                        None => slot.record(
                            t,
                            Some(NetFailure::new(
                                NetError::Unreadable,
                                INDEX_FILE,
                                "not an index this app reads",
                            )),
                        ),
                    }
                }
                Err(failure) => slot.record(t, Some(failure)),
            }
        }
        slot.held().map(|h| h.value)
    }
}

fn bundled_board() -> Arc<BoardSnapshot> {
    static BUNDLED: OnceLock<Arc<BoardSnapshot>> = OnceLock::new();
    BUNDLED
        .get_or_init(|| Arc::new(data::bundled_board()))
        .clone()
}

/// 仓库 `owner/name` 的 owner：头像用
fn owner_of(repo: Option<&str>) -> Option<String> {
    repo.and_then(|r| r.split('/').next())
        .filter(|o| !o.is_empty())
        .map(str::to_string)
}

/// 介绍页署名用的来源（`McpRow.source`）：GitHub MCP Registry 收录的 / 只在官方 Registry 里的
const SOURCE_GITHUB: &str = "github";
const SOURCE_OFFICIAL: &str = "official";

/// 目录里的一条 → 发现页的一行。翻译不出装法的为 None
fn row_of(
    server: &Value,
    snap: &BoardSnapshot,
    source: &str,
    repo: Option<&str>,
    stars: Option<u64>,
    weekly: Option<u64>,
    installed: &BTreeMap<String, Vec<String>>,
) -> Option<McpRow> {
    let name = server.get("name").and_then(Value::as_str)?;
    let hit = data::translate(server, snap.overrides.get(name))?;
    let mut row = mcp_row(hit.id, hit.entry, hit.repository, installed);
    row.entry.source = source.into();
    row.stars = stars;
    row.weekly = weekly;
    row.owner = owner_of(repo);
    Some(row)
}

fn board_row(
    s: &BoardServer,
    snap: &BoardSnapshot,
    installed: &BTreeMap<String, Vec<String>>,
) -> Option<McpRow> {
    row_of(
        &s.server,
        snap,
        SOURCE_GITHUB,
        s.repo.as_deref(),
        s.stars,
        s.weekly,
        installed,
    )
}

/// 榜单里全名为 `id` 的那一行（#712，「我的」抽屉 `来自 … ›` 推入它的介绍页）：先找此刻的快照，
/// 没有再找随包快照（「我的」认来源只查随包那份，此刻的快照里可能已经下榜）
pub(super) fn board_row_by_id(
    market: &MarketState,
    id: &str,
    installed: &BTreeMap<String, Vec<String>>,
) -> Option<McpRow> {
    let (now, _) = market.mcp_board_now();
    [now, bundled_board()].iter().find_map(|snap| {
        let s = snap.servers.iter().find(|s| data::name_of(s) == id)?;
        board_row(s, snap, installed)
    })
}

/// 首屏货架与完整榜单（同 skill 的 `Board`）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpBoard {
    pub week_shelf: Option<Vec<McpRow>>,
    pub total_shelf: Vec<McpRow>,
    pub week_full: Option<Vec<McpRow>>,
    pub total_full: Vec<McpRow>,
    /// 这份数据是哪一刻生成的（unix 秒）；随包快照为 None
    pub updated_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpBoardList {
    pub board: McpBoard,
    pub fallback: Option<Fallback>,
    pub popular: PopularMeta,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSearchList {
    pub items: Vec<McpRow>,
    /// 官方索引取不到（只查了榜单那份）、或用的是过期的
    pub fallback: Option<Fallback>,
}

pub(super) fn board_list(
    market: &MarketState,
    installed: &BTreeMap<String, Vec<String>>,
) -> McpBoardList {
    let (snap, at) = market.mcp_board_now();
    let (week, total) = data::boards(&snap);
    let (week_shelf, total_shelf) = data::shelves(&snap, week.as_deref(), &total);
    let rows = |list: &[usize]| -> Vec<McpRow> {
        list.iter()
            .filter_map(|&i| board_row(&snap.servers[i], &snap, installed))
            .collect()
    };
    let has_week = week.is_some();
    let slot = &market.mcp_data.board;
    McpBoardList {
        board: McpBoard {
            week_shelf: has_week.then(|| rows(&week_shelf)),
            total_shelf: rows(&total_shelf),
            week_full: week.as_deref().map(rows),
            total_full: rows(&total),
            updated_at: at.map(|_| snap.generated_at),
        },
        fallback: slot.fallback(),
        popular: PopularMeta {
            source: if at.is_some() { "online" } else { "bundled" }.into(),
            updated_at: at.map(|_| snap.generated_at),
            refresh_needed: slot.due(BOARD_TTL, now(), false),
        },
    }
}

/// 两份都查：榜单快照里的（带 star）+ 官方索引（star 取同一仓库在榜单快照里的那份）。同一个全名只留
/// 榜单那条；同一份源码（仓库 + 子目录）只留排在前面的
pub(super) fn search_rows(
    snap: &BoardSnapshot,
    index: Option<&Index>,
    query: &str,
    installed: &BTreeMap<String, Vec<String>>,
) -> Vec<McpRow> {
    enum From<'a> {
        Board(&'a BoardServer),
        Index(&'a IndexItem, Option<&'a BoardServer>),
    }
    let text = |v: &Value, k: &str| {
        v.get(k)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let board_hay: Vec<(String, String, String, String)> = snap
        .servers
        .iter()
        .map(|s| {
            let (name, title, desc) = (
                text(&s.server, "name"),
                text(&s.server, "title"),
                text(&s.server, "description"),
            );
            let hay = search::haystack(&name, &title, &desc, s.repo.as_deref());
            (name, title, desc, hay)
        })
        .collect();
    let names: BTreeSet<&str> = board_hay.iter().map(|h| h.0.as_str()).collect();
    let by_repo: BTreeMap<String, &BoardServer> = snap
        .servers
        .iter()
        .filter_map(|s| s.repo.as_ref().map(|r| (r.to_lowercase(), s)))
        .collect();
    let mut items: Vec<(Candidate, (String, From))> = Vec::new();
    for (s, (name, title, desc, hay)) in snap.servers.iter().zip(&board_hay) {
        items.push((
            Candidate {
                name,
                title,
                description: desc,
                repo: s.repo.as_deref(),
                stars: s.stars,
                hay,
            },
            (filter::source_key(&s.server), From::Board(s)),
        ));
    }
    for item in index.map(|i| i.items.as_slice()).unwrap_or_default() {
        if names.contains(item.name.as_str()) {
            continue;
        }
        let star_from = item.repo.as_ref().and_then(|r| by_repo.get(r).copied());
        items.push((
            Candidate {
                name: &item.name,
                title: &item.title,
                description: &item.description,
                repo: item.repo.as_deref(),
                stars: star_from.and_then(|s| s.stars),
                hay: &item.hay,
            },
            (item.source.clone(), From::Index(item, star_from)),
        ));
    }
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for (_, (source, from)) in search::search(items, query) {
        if out.len() == SEARCH_ROWS {
            break;
        }
        if !seen.insert(source) {
            continue;
        }
        let row = match from {
            From::Board(s) => board_row(s, snap, installed),
            From::Index(item, star_from) => item.server().and_then(|server| {
                row_of(
                    &server,
                    snap,
                    SOURCE_OFFICIAL,
                    item.repo
                        .as_deref()
                        .or(star_from.and_then(|s| s.repo.as_deref())),
                    star_from.and_then(|s| s.stars),
                    None,
                    installed,
                )
            }),
        };
        out.extend(row);
    }
    out
}

use sophia_core::market::mcp_board::filter;

pub(super) async fn search(
    market: &MarketState,
    query: &str,
    installed: BTreeMap<String, Vec<String>>,
) -> (Vec<McpRow>, Option<Fallback>) {
    let index = market.mcp_index().await;
    let (snap, _) = market.mcp_board_now();
    let fallback = market.mcp_data.index.fallback();
    let index_for = index.clone();
    let rows = (snap.clone(), query.to_string());
    // 几万条比对放到阻塞线程（调试版尤其慢）
    let items = tauri::async_runtime::spawn_blocking(move || {
        search_rows(&rows.0, index_for.as_deref(), &rows.1, &installed)
    })
    .await
    .unwrap_or_default();
    (items, fallback)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 数据用专用密钥，不是应用更新那把（决策记录 2026-12-15-695）
    #[test]
    fn pubkey_is_not_the_updater_key() {
        let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let updater = conf["plugins"]["updater"]["pubkey"].as_str().unwrap();
        assert_ne!(updater.trim(), PUBKEY_FILE.trim());
    }

    /// 换上真公钥后它得是一把 minisign 公钥（还是占位值时跳过：那时什么都验不过，只用随包快照）
    #[test]
    fn pubkey_file_holds_a_minisign_key() {
        use base64::Engine;
        let key = PUBKEY_FILE.trim();
        if key == "REPLACE-WITH-MCP-DATA-PUBLIC-KEY" {
            return;
        }
        let text = base64::engine::general_purpose::STANDARD
            .decode(key)
            .unwrap();
        minisign_verify::PublicKey::decode(&String::from_utf8(text).unwrap()).unwrap();
    }

    #[test]
    fn signatures_are_checked() {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD;
        let pair = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
        let key = b64.encode(pair.pk.to_box().unwrap().to_string());
        let body = b"{\"schema\":1}";
        let sig =
            minisign::sign(None, &pair.sk, std::io::Cursor::new(&body[..]), None, None).unwrap();
        let sig = b64.encode(sig.to_string());
        assert_eq!(verify(body, sig.as_bytes(), &key), Ok(()));
        assert!(verify(b"{\"schema\":2}", sig.as_bytes(), &key).is_err());
        assert!(verify(body, sig.as_bytes(), PUBKEY_FILE).is_err());
        assert!(verify(body, b"garbage", &key).is_err());
    }

    /// 验收：搜 notion（真实数据裁出来的夹具），Notion 自家的两条在最前；smithery 远程不出现
    #[test]
    fn notion_search_on_real_data() {
        let snap = data::bundled_board();
        let index_json = include_bytes!("fixtures/mcp-index-notion.json");
        let (_, items) = snapshot::parse_index(index_json).unwrap();
        let index = Index { items };
        let rows = search_rows(&snap, Some(&index), "notion", &BTreeMap::new());
        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(
            &ids[..2],
            ["makenotion/notion-mcp-server", "com.notion/mcp"],
            "{ids:?}"
        );
        assert!(
            ids.iter().all(|id| !id.starts_with("ai.smithery")),
            "{ids:?}"
        );
        assert!(rows[0].stars.is_some());
        assert_eq!(rows[1].stars, None);
        // 服务名含 notion 的（第二档）在前，只有发布方前缀或说明提到 Notion 的（第三档）全在后面
        let slug_has = |id: &str| {
            id.rsplit('/')
                .next()
                .unwrap()
                .to_lowercase()
                .contains("notion")
        };
        let first_other = ids[2..].iter().position(|id| !slug_has(id)).unwrap() + 2;
        assert!(ids[2..first_other].len() >= 10, "{ids:?}");
        assert!(ids[first_other..].iter().all(|id| !slug_has(id)), "{ids:?}");
        assert!(
            ids[first_other..].contains(&"com.marginrule/pricing"),
            "{ids:?}"
        );
        // 没有索引：只查榜单那份
        let only_board = search_rows(&snap, None, "notion", &BTreeMap::new());
        assert_eq!(only_board[0].id, "makenotion/notion-mcp-server");
    }
}
