//! 发现页改版（spec `2026-10-08-ui-polish` R22、R39–R46）的联网部分：仓库摘要（stars、简介、默认分支、
//! skill 目录）的缓存与后台补缺、首屏货架与完整榜单、搜索结果防刷、合集介绍页与单个 skill 介绍页要的数据。
//! 排名、货架、防刷、成员筛选这些纯逻辑在 core `market::discover`，这里只取数据再交过去。
//!
//! 仓库摘要从哪来：缓存（一天）→ 随包快照 → GitHub 接口（`repos/{repo}` 与 `git/trees` 共 2 次，
//! 与查更新共用每小时 60 次的额度：限流中不发，限流了记下恢复时刻）。SKILL.md 的说明走 raw，不占次数。
//! 约定：`skill_dirs` 为空＝不知道仓库里有哪些 skill（树太大被截断，或快照没取到）——上了榜的仓库至少有 1 个
use super::*;
use sophia_core::market::collection::{self, Manifest, Section};
use sophia_core::market::discover::{
    self, install_state, listed_dirs, needs_stars, BoardEntry, BoardRepo, InstallState, RepoInfo,
    Window,
};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::AtomicBool;
use std::task::Poll;

/// 仓库摘要缓存一天（R43：快照里没有的新仓库运行时查一次，缓存一天）
const TTL: u64 = 24 * 3600;
/// 开合集介绍页时最多等作者清单多久：raw 慢或连不上时成员先出来（按缓存里的清单、没有就当没有清单），
/// 不让整页等到 30 秒的请求超时
const MANIFEST_WAIT: Duration = Duration::from_secs(3);
/// 开页时取清单没取到（超时、连不上），这么久之内再开同一个仓库不再等，直接用缓存里的或当没有清单
const MANIFEST_RETRY_SECS: u64 = 10 * 60;
/// 缓存文件里最多记多少个仓库
pub(super) const CACHE_CAP: usize = 200;
/// 榜单刷新成功后一次最多补几个仓库（每个 2 次接口请求）
const BACKFILL_BUDGET: usize = 8;
/// raw 取 SKILL.md 时同时发几个
const RAW_CONCURRENCY: usize = 4;
/// 一次最多补多少个成员的说明
const MAX_DESCRIPTION_PATHS: usize = 120;
/// 榜单刷新成功后一次最多补几个仓库的作者清单（raw，不占接口次数，每个 2 个请求）
const MANIFEST_BUDGET: usize = 8;
const GITHUB_API: &str = "https://api.github.com";
const RAW_HOST: &str = "https://raw.githubusercontent.com";

/// `MarketState` 里这一块的状态
pub(super) struct RepoState {
    /// 后台补缺一次只跑一个
    busy: AtomicBool,
    /// 补缺时取不到（不是限流：仓库没了、改成私有、连不上）的仓库（小写）→ 失败的时刻：一天内不再补，
    /// 免得快照里已删的仓库每次刷新都被当成「缺 skill 数」重试。只在内存里，重开 Sophia 再试一次
    failed: Mutex<HashMap<String, u64>>,
    /// 开页时取作者清单没取到的仓库（小写）→ 时刻：`MANIFEST_RETRY_SECS` 内开页不再等。只在内存里
    manifest_failed: Mutex<HashMap<String, u64>>,
    /// 开页时等清单超时的（仓库, 分支）：命令层随后在后台把它取完、记进缓存（`take_late_manifests`）
    late_manifests: Mutex<Vec<(String, String)>>,
    /// 开页时等清单的上限（单测改短）
    manifest_wait: Duration,
    /// GitHub 接口与 raw 的地址（单测指到本机假服务）
    api: String,
    raw: String,
}

impl Default for RepoState {
    fn default() -> Self {
        RepoState {
            busy: AtomicBool::new(false),
            failed: Mutex::new(HashMap::new()),
            manifest_failed: Mutex::new(HashMap::new()),
            late_manifests: Mutex::new(Vec::new()),
            manifest_wait: MANIFEST_WAIT,
            api: GITHUB_API.into(),
            raw: RAW_HOST.into(),
        }
    }
}

// ── 返回给前端的类型 ──

/// 榜单上的一张卡 / 一行：core 的 `BoardRepo` + 已装状态
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardCard {
    #[serde(flatten)]
    pub repo: BoardRepo,
    /// 已装的成员数（同仓库同路径才算，R42）；不知道仓库里有哪些 skill 时只数上了榜的
    pub installed_count: usize,
    /// 不知道仓库里有哪些 skill 时：装了上榜的某个为 `partial`，否则 `none`
    pub install_state: InstallState,
    /// 作者推荐的那些装了多少（#651；没有清单时同 `install_state`）。卡上的 `✓ 已安装` 看 `install_state`（#725）；
    /// 这个只定 `安装` 推入哪一页：`all` 而仓库里还有没装的，推入合集介绍页
    pub recommended_state: InstallState,
    /// 卡上的 `安装` 要装几个：推荐的里还没装的（没有清单时是全部没装的）；不知道仓库里有哪些 skill 为 None
    pub to_install: Option<usize>,
    /// 仓库里只有 1 个 skill 时它那一行：点卡直接推入它的介绍页（R41）
    pub single: Option<SkillRow>,
}

/// 首屏货架与完整榜单（R22、R44）。没有近一周数据（随包快照、旧缓存）时近一周两项为 None
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    pub week_shelf: Option<Vec<BoardCard>>,
    pub total_shelf: Vec<BoardCard>,
    pub week_full: Option<Vec<BoardCard>>,
    pub total_full: Vec<BoardCard>,
    /// 榜单是哪一刻取的（unix 秒）；随包快照为 None
    pub updated_at: Option<u64>,
}

/// 合集介绍页的一个成员
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoMember {
    /// 文件夹名（仓库根的 skill 是仓库名）
    pub name: String,
    /// 仓库内路径；装的时候放进 `SkillInstallRequest::paths`
    pub path: String,
    /// SKILL.md 的 `description`；还不知道为 None（前端调 `market_skill_descriptions` 补）
    pub description: Option<String>,
    /// 装在了哪些位置（域 key）；空＝没装
    pub installed_in: Vec<String>,
    /// 作者推荐的（默认勾上）；仓库没有推荐清单时一律为 true（#651）
    pub recommended: bool,
}

/// 合集介绍页（R41）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoSkills {
    pub repo: String,
    /// 用的分支；装的时候原样带上
    pub branch: String,
    pub official: bool,
    /// 仓库简介
    pub description: Option<String>,
    /// 成员数（已排除隐藏、deprecated、archive、template）
    pub skill_count: usize,
    /// 成员里装过的人最多的那个数；不在榜单上为 None
    pub heat: Option<u64>,
    pub members: Vec<RepoMember>,
    /// 按文件夹 / 插件分的节，推荐的节在前（#651）；成员都在一节里时为空（平的列表）
    pub sections: Vec<Section>,
}

/// 单个 skill 介绍页通往合集（R46）要的几项；不知道的为 None
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoSummary {
    pub skill_count: Option<usize>,
    pub official: bool,
    pub stars: Option<u64>,
    pub description: Option<String>,
}

// ── 随包快照 ──

struct Snapshot {
    entries: Vec<BoardEntry>,
    /// 小写 `owner/repo` → 摘要；条目上的说明按路径并进 `descriptions`
    repos: BTreeMap<String, RepoInfo>,
    /// 官方仓库（小写）
    official: BTreeSet<String>,
}

fn snapshot() -> &'static Snapshot {
    static SNAPSHOT: OnceLock<Snapshot> = OnceLock::new();
    SNAPSHOT.get_or_init(|| {
        let (entries, repos, official) = sophia_core::market::popular_board();
        let mut repos: BTreeMap<String, RepoInfo> = repos
            .into_iter()
            .map(|(k, v)| (k.to_lowercase(), v))
            .collect();
        for e in &entries {
            if let (Some(path), Some(desc)) = (&e.path, &e.description) {
                if let Some(info) = repos.get_mut(&e.repo.to_lowercase()) {
                    info.descriptions
                        .entry(path.clone())
                        .or_insert_with(|| desc.clone());
                }
            }
        }
        Snapshot {
            entries,
            repos,
            official: official.iter().map(|r| r.to_lowercase()).collect(),
        }
    })
}

/// 知道仓库里有哪些 skill（见模块说明）
fn dirs_known(info: &RepoInfo) -> bool {
    !info.skill_dirs.is_empty()
}

/// 摘要齐了：stars 与 skill 目录都知道
fn complete(info: &RepoInfo) -> bool {
    info.stars.is_some() && dirs_known(info)
}

/// 缓存里这一条还新鲜（一天之内）
fn fresh_entry(map: &BTreeMap<String, Cached<RepoInfo>>, key: &str, t: u64) -> Option<RepoInfo> {
    map.get(key)
        .filter(|c| fresh(c.at, t, TTL))
        .map(|c| c.items.clone())
}

fn non_empty(s: Option<String>) -> Option<String> {
    s.filter(|s| !s.trim().is_empty())
}

// ── 联网与缓存 ──

impl MarketState {
    /// 官方仓库名单（小写）：随包名单 ∪ 在线榜单里 `isOfficial` 的仓库（R39）
    pub(super) fn official_repos(&self) -> BTreeSet<String> {
        let mut set = snapshot().official.clone();
        self.with_cache(|c| {
            for hit in c.popular.iter().flat_map(|p| &p.items) {
                if hit.official {
                    set.insert(hit.listing.repo.to_lowercase());
                }
            }
        });
        set
    }

    /// 不联网能知道的摘要：缓存（不论新旧）优先，其次随包快照
    fn known_repo(&self, repo: &str) -> Option<RepoInfo> {
        let key = repo.to_lowercase();
        self.with_cache(|c| c.repos.get(&key).map(|c| c.items.clone()))
            .or_else(|| snapshot().repos.get(&key).cloned())
    }

    fn fresh_repo(&self, repo: &str, t: u64) -> Option<RepoInfo> {
        let key = repo.to_lowercase();
        self.with_cache(|c| fresh_entry(&c.repos, &key, t))
    }

    /// 仓库摘要：新鲜的缓存 → 齐全的随包快照 → GitHub 接口；接口失败时退回已知的（旧缓存、不全的快照）
    async fn repo_info(&self, repo: &str) -> Result<RepoInfo, NetFailure> {
        if let Some(info) = self.fresh_repo(repo, now()) {
            return Ok(info);
        }
        if let Some(info) = snapshot()
            .repos
            .get(&repo.to_lowercase())
            .filter(|i| complete(i))
        {
            return Ok(info.clone());
        }
        match self.fetch_repo_info(repo).await {
            Ok(info) => Ok(info),
            Err(e) => self.known_repo(repo).ok_or(e),
        }
    }

    /// 向 GitHub 接口要摘要（2 次请求），记进缓存；只有 1 个 skill 的顺手 raw 取它的说明（卡上用，R40）
    async fn fetch_repo_info(&self, repo: &str) -> Result<RepoInfo, NetFailure> {
        let api = &self.repos.api;
        let url = format!("{api}/repos/{repo}");
        let body = self.api_bytes(&url).await?;
        let meta = parse_repo_meta(&body).ok_or_else(|| {
            NetFailure::unreadable(&url, "response is not the expected JSON", &body)
        })?;
        let tree_url = format!("{api}/repos/{repo}/git/trees/{}?recursive=1", meta.branch);
        let body = self.api_bytes(&tree_url).await?;
        let (dirs, truncated) = parse_skill_tree(&body).ok_or_else(|| {
            NetFailure::unreadable(&tree_url, "response is not the expected JSON", &body)
        })?;
        let mut info = RepoInfo {
            stars: meta.stars,
            description: meta.description,
            branch: Some(meta.branch.clone()),
            // 树太大被截断：目录不全，记成不知道
            skill_dirs: if truncated { Vec::new() } else { dirs },
            descriptions: BTreeMap::new(),
        };
        // 已知的说明（旧缓存、快照）留着
        if let Some(old) = self.known_repo(repo) {
            info.descriptions = old.descriptions;
        }
        let listed = listed_dirs(&info.skill_dirs);
        if let [only] = listed.as_slice() {
            if !info.descriptions.contains_key(only) {
                if let Some(d) = self.description_at(repo, &meta.branch, only).await {
                    info.descriptions.insert(only.clone(), d);
                }
            }
        }
        let t = now();
        let key = repo.to_lowercase();
        let item = info.clone();
        self.update_cache(|c| remember_capped(&mut c.repos, key.clone(), t, item, CACHE_CAP));
        guard(&self.branches).insert(key, (t, meta.branch));
        Ok(info)
    }

    fn raw_url(&self, repo: &str, branch: &str, path: &str) -> String {
        let url = link::raw_skill_md_url(repo, branch, path);
        match url.strip_prefix(RAW_HOST) {
            Some(rest) => format!("{}{rest}", self.repos.raw),
            None => url,
        }
    }

    /// raw 取一个 skill 的 SKILL.md，读出 `description`；取不到、没有为 None
    async fn description_at(&self, repo: &str, branch: &str, path: &str) -> Option<String> {
        let text = self
            .raw_text(&self.raw_url(repo, branch, path))
            .await
            .ok()??;
        skill_md_description(&text)
    }

    /// 缓存里的作者清单（不论新旧）与取到的时刻；没取过为 None
    fn cached_manifest(&self, repo: &str) -> Option<(u64, Manifest)> {
        let key = repo.to_lowercase();
        self.with_cache(|c| c.manifests.get(&key).map(|m| (m.at, m.items.clone())))
    }

    /// raw 取 `.claude-plugin/` 下的两个文件、读成清单并记进缓存（#651）。404 当那个文件不在；
    /// 连不上等别的失败为 None，不记（免得一次断网就当这一天没有清单）
    async fn fetch_manifest(&self, repo: &str, branch: &str) -> Option<Manifest> {
        let url = |file: &str| {
            let url = link::raw_plugin_file_url(repo, branch, file);
            match url.strip_prefix(RAW_HOST) {
                Some(rest) => format!("{}{rest}", self.repos.raw),
                None => url,
            }
        };
        // 两个文件同时取
        let (plugin_url, market_url) = (url("plugin.json"), url("marketplace.json"));
        let (plugin, market) = tokio::join!(self.raw_text(&plugin_url), self.raw_text(&market_url));
        let (plugin, market) = (plugin.ok()?, market.ok()?);
        let manifest = collection::manifest(plugin.as_deref(), market.as_deref());
        let (t, key, item) = (now(), repo.to_lowercase(), manifest.clone());
        self.update_cache(|c| remember_capped(&mut c.manifests, key, t, item, CACHE_CAP));
        Some(manifest)
    }

    /// 合集介绍页要的清单：一天内取过的直接用，否则现取，最多等 `manifest_wait`；取不到（超时、连不上）退回旧的、
    /// 都没有当没有清单，并记下，`MANIFEST_RETRY_SECS` 内再开不再等。超时的记进 `late_manifests`，由命令层在后台
    /// 取完、记进缓存（这一页不跟着变，下次开就按它；榜单刷新后的后台补清单也照样会取）
    async fn manifest_for(&self, repo: &str, branch: &str) -> Manifest {
        let cached = self.cached_manifest(repo);
        let t = now();
        if let Some((at, m)) = &cached {
            if fresh(*at, t, TTL) {
                return m.clone();
            }
        }
        let key = repo.to_lowercase();
        let failed = guard(&self.repos.manifest_failed)
            .get(&key)
            .is_some_and(|at| fresh(*at, t, MANIFEST_RETRY_SECS));
        let got = if failed {
            None
        } else {
            match tokio::time::timeout(self.repos.manifest_wait, self.fetch_manifest(repo, branch))
                .await
            {
                Ok(got) => got,
                Err(_) => {
                    guard(&self.repos.late_manifests).push((repo.to_string(), branch.to_string()));
                    None
                }
            }
        };
        match got {
            Some(m) => {
                guard(&self.repos.manifest_failed).remove(&key);
                m
            }
            None => {
                if !failed {
                    guard(&self.repos.manifest_failed).insert(key, t);
                }
                cached.map(|(_, m)| m).unwrap_or_default()
            }
        }
    }

    /// 合集的热度：榜单里这个仓库成员的累计安装取最高（在线榜单优先，不在上面的看随包快照）
    fn repo_heat(&self, repo: &str) -> Option<u64> {
        let same = |r: &str| r.eq_ignore_ascii_case(repo);
        self.with_cache(|c| {
            c.popular
                .iter()
                .flat_map(|p| &p.items)
                .filter(|h| same(&h.listing.repo))
                .map(|h| h.listing.installs)
                .max()
        })
        .or_else(|| {
            snapshot()
                .entries
                .iter()
                .filter(|e| same(&e.repo))
                .map(|e| e.installs)
                .max()
        })
    }

    /// 在线榜单的条目；没有（从没取到过）为 None
    fn online_entries(&self) -> Option<Vec<BoardEntry>> {
        self.with_cache(|c| {
            c.popular
                .as_ref()
                .filter(|p| !p.items.is_empty())
                .map(|p| p.items.iter().map(entry_of).collect())
        })
    }
}

/// SKILL.md 原文 → frontmatter 的 `description`。core 只开放了按文件夹读（`skills::read_description`），
/// 这里把原文放进临时文件夹再读，解析规则与「我的」里的说明同一份
fn skill_md_description(text: &str) -> Option<String> {
    sophia_core::skills::parse_description(text)
}

struct RepoMeta {
    stars: Option<u64>,
    description: Option<String>,
    branch: String,
}

/// `GET /repos/{repo}` → stars、简介、默认分支。没有默认分支（读不懂）为 None
fn parse_repo_meta(body: &[u8]) -> Option<RepoMeta> {
    let root: Value = serde_json::from_slice(body).ok()?;
    Some(RepoMeta {
        stars: root.get("stargazers_count").and_then(Value::as_u64),
        description: text_of(&root, "description").map(str::to_string),
        branch: text_of(&root, "default_branch")?.to_string(),
    })
}

/// `git/trees/{branch}?recursive=1` → 含 `SKILL.md` 的目录（仓库根为空串，排序去重）与是否被截断
fn parse_skill_tree(body: &[u8]) -> Option<(Vec<String>, bool)> {
    let root: Value = serde_json::from_slice(body).ok()?;
    let truncated = root
        .get("truncated")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut dirs: Vec<String> = root
        .get("tree")?
        .as_array()?
        .iter()
        .filter(|e| e.get("type").and_then(Value::as_str) == Some("blob"))
        .filter_map(|e| e.get("path").and_then(Value::as_str))
        .filter_map(|p| {
            if p == "SKILL.md" {
                Some(String::new())
            } else {
                p.strip_suffix("/SKILL.md").map(str::to_string)
            }
        })
        .collect();
    dirs.sort();
    dirs.dedup();
    Some((dirs, truncated))
}

fn entry_of(hit: &SkillHit) -> BoardEntry {
    BoardEntry {
        name: hit.listing.name.clone(),
        repo: hit.listing.repo.clone(),
        skill_id: hit.skill_id.clone(),
        path: hit.listing.path.clone(),
        description: None,
        installs: hit.listing.installs,
        weekly: hit.weekly,
    }
}

// ── 榜单 ──

/// 排好的榜单与算它用的数据
struct Ranked {
    /// 补上了仓库内路径的条目
    entries: Vec<BoardEntry>,
    /// 条目里写的 `owner/repo` → 摘要（不知道的不在里面）
    infos: BTreeMap<String, RepoInfo>,
    week_full: Option<Vec<BoardRepo>>,
    total_full: Vec<BoardRepo>,
    week_shelf: Option<Vec<BoardRepo>>,
    total_shelf: Vec<BoardRepo>,
}

/// 条目 → 近一周 / 总榜的完整榜单与首屏货架。`official` 是小写名单，`info_of` 不联网地给摘要
fn rank_board(
    mut entries: Vec<BoardEntry>,
    official: &BTreeSet<String>,
    info_of: impl Fn(&str) -> Option<RepoInfo>,
) -> Ranked {
    let mut infos: BTreeMap<String, RepoInfo> = BTreeMap::new();
    for e in &entries {
        if !infos.contains_key(&e.repo) {
            if let Some(info) = info_of(&e.repo) {
                infos.insert(e.repo.clone(), info);
            }
        }
    }
    // 在线榜单没有仓库内路径：按目录对上（同快照脚本的规则）
    for e in entries.iter_mut().filter(|e| e.path.is_none()) {
        let Some(info) = infos.get(&e.repo) else {
            continue;
        };
        let dirs = listed_dirs(&info.skill_dirs);
        let mut wanted: Vec<&str> = e.skill_id.iter().map(String::as_str).collect();
        wanted.push(&e.name);
        let path = discover::match_skill_dir(&dirs, &wanted, &e.repo).cloned();
        e.path = path;
    }
    let official: BTreeSet<String> = entries
        .iter()
        .filter(|e| official.contains(&e.repo.to_lowercase()))
        .map(|e| e.repo.clone())
        .collect();
    let has_week = entries.iter().any(|e| e.weekly.is_some());
    let fix = |mut list: Vec<BoardRepo>| {
        for r in &mut list {
            if !infos.get(&r.repo).is_some_and(dirs_known) {
                r.skill_count = None;
            }
        }
        list
    };
    let week_full =
        has_week.then(|| fix(discover::rank(&entries, Window::Week, &official, &infos)));
    let total_full = fix(discover::rank(&entries, Window::Total, &official, &infos));
    let (week_shelf, total_shelf) = discover::shelf(week_full.as_deref(), &total_full);
    Ranked {
        week_shelf: week_full.as_ref().map(|_| week_shelf),
        total_shelf,
        week_full,
        total_full,
        entries,
        infos,
    }
}

fn card(
    r: &BoardRepo,
    ranked: &Ranked,
    installed: &Installed,
    manifest_of: &dyn Fn(&str) -> Option<Manifest>,
) -> BoardCard {
    let mine: Vec<&BoardEntry> = ranked.entries.iter().filter(|e| e.repo == r.repo).collect();
    let dirs = ranked
        .infos
        .get(&r.repo)
        .filter(|i| dirs_known(i))
        .map(|i| listed_dirs(&i.skill_dirs));
    let (installed_count, state) = match &dirs {
        Some(dirs) => {
            let n = dirs
                .iter()
                .filter(|d| !installed.locations(&r.repo, Some(d), &[]).is_empty())
                .count();
            (n, install_state(n, dirs.len()))
        }
        None => {
            let n = mine
                .iter()
                .filter(|e| {
                    let names: Vec<&str> = match &e.path {
                        Some(_) => Vec::new(),
                        None => [Some(e.name.as_str()), e.skill_id.as_deref()]
                            .into_iter()
                            .flatten()
                            .collect(),
                    };
                    !installed
                        .locations(&e.repo, e.path.as_deref(), &names)
                        .is_empty()
                })
                .count();
            let state = if n > 0 {
                InstallState::Partial
            } else {
                InstallState::None
            };
            (n, state)
        }
    };
    // 卡上的 `安装` 装几个、推入哪一页按作者推荐的算（#651、#725）；清单还不知道时按全部
    let (to_install, recommended_state) = match &dirs {
        Some(dirs) => {
            let manifest = manifest_of(&r.repo).unwrap_or_default();
            let (n, s) = collection::recommended_progress(dirs, &manifest, |d| {
                !installed.locations(&r.repo, Some(d), &[]).is_empty()
            });
            (Some(n), s)
        }
        None => (None, state),
    };
    let single = dirs
        .as_ref()
        .and_then(|d| (d.len() == 1).then(|| d[0].clone()))
        .map(|dir| {
            let hit = mine
                .iter()
                .find(|e| e.path.as_deref() == Some(dir.as_str()));
            SkillRow {
                listing: SkillListing {
                    name: hit
                        .map(|e| e.name.clone())
                        .unwrap_or_else(|| last_segment(&dir, repo_name(&r.repo)).to_string()),
                    repo: r.repo.clone(),
                    installs: hit
                        .map(|e| e.installs)
                        .or_else(|| mine.iter().map(|e| e.installs).max())
                        .unwrap_or(0),
                    path: Some(dir.clone()),
                },
                skill_id: hit.and_then(|e| e.skill_id.clone()),
                installed_in: installed.locations(&r.repo, Some(&dir), &[]),
                official: r.official,
            }
        });
    BoardCard {
        repo: r.clone(),
        installed_count,
        install_state: state,
        recommended_state,
        to_install,
        single,
    }
}

fn cards(
    list: &[BoardRepo],
    ranked: &Ranked,
    installed: &Installed,
    manifest_of: &dyn Fn(&str) -> Option<Manifest>,
) -> Vec<BoardCard> {
    list.iter()
        .map(|r| card(r, ranked, installed, manifest_of))
        .collect()
}

/// 发现页的货架与完整榜单：在线榜单（没有就随包快照）+ 已知的仓库摘要。只读，不联网
pub(super) fn board(
    market: &MarketState,
    installed: &Installed,
    official: &BTreeSet<String>,
    updated_at: Option<u64>,
) -> Board {
    let entries = market
        .online_entries()
        .unwrap_or_else(|| snapshot().entries.clone());
    let ranked = rank_board(entries, official, |repo| market.known_repo(repo));
    let manifests: BTreeMap<String, Manifest> = market.with_cache(|c| {
        c.manifests
            .iter()
            .map(|(k, m)| (k.clone(), m.items.clone()))
            .collect()
    });
    let manifest_of = |repo: &str| manifests.get(&repo.to_lowercase()).cloned();
    Board {
        week_shelf: ranked
            .week_shelf
            .as_ref()
            .map(|l| cards(l, &ranked, installed, &manifest_of)),
        total_shelf: cards(&ranked.total_shelf, &ranked, installed, &manifest_of),
        week_full: ranked
            .week_full
            .as_ref()
            .map(|l| cards(l, &ranked, installed, &manifest_of)),
        total_full: cards(&ranked.total_full, &ranked, installed, &manifest_of),
        updated_at,
    }
}

// ── 后台补缺 ──

/// 要补的仓库，按会被看到的先后（首屏两组，再完整榜单）：会显示，且缺 skill 数、
/// 或不知道 stars 又可能超标（`needs_stars`，官方不判）；缓存里还新鲜的不补
fn backfill_candidates(ranked: &Ranked, fresh: impl Fn(&str) -> bool) -> Vec<String> {
    let order = ranked
        .week_shelf
        .iter()
        .flatten()
        .chain(&ranked.total_shelf)
        .chain(ranked.week_full.iter().flatten())
        .chain(&ranked.total_full);
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for r in order {
        if !seen.insert(r.repo.to_lowercase()) {
            continue;
        }
        let mine = ranked.entries.iter().filter(|e| e.repo == r.repo);
        let (week_max, total_max) = mine.fold((0, 0), |(w, t), e| {
            (w.max(e.weekly.unwrap_or(0)), t.max(e.installs))
        });
        let info = ranked.infos.get(&r.repo);
        let missing_count = !info.is_some_and(dirs_known);
        let missing_stars =
            !r.official && info.and_then(|i| i.stars).is_none() && needs_stars(week_max, total_max);
        if (missing_count || missing_stars) && !fresh(&r.repo) {
            out.push(r.repo.clone());
        }
    }
    out
}

/// 依次补，最多 `BACKFILL_BUDGET` 个，串行；限流了就停（不自动重试）。补到了任何一个为 true
async fn backfill(market: &MarketState, repos: &[String]) -> bool {
    let mut changed = false;
    for repo in repos.iter().take(BACKFILL_BUDGET) {
        if market.github_blocked(now()) {
            break;
        }
        let key = repo.to_lowercase();
        match market.fetch_repo_info(repo).await {
            Ok(_) => {
                changed = true;
                guard(&market.repos.failed).remove(&key);
            }
            Err(e) if matches!(e.error, NetError::RateLimited { .. }) => break,
            // 仓库没了、连不上：这一个记下、一天内不再补，别的照补
            Err(_) => {
                guard(&market.repos.failed).insert(key, now());
            }
        }
    }
    changed
}

/// 补缺时一天之内取不到过（`RepoState::failed`）
fn failed_recently(market: &MarketState, repo: &str, t: u64) -> bool {
    guard(&market.repos.failed)
        .get(&repo.to_lowercase())
        .is_some_and(|at| fresh(*at, t, TTL))
}

/// 一次只跑一个补缺：拿不到就不跑，跑完（含中途取消）放开
struct Busy<'a>(&'a AtomicBool);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 在线榜单刷新成功之后：补榜单上会显示的仓库摘要。补到了为 true（前端据此重取榜单）
pub(super) async fn backfill_board(market: &MarketState) -> bool {
    if market.repos.busy.swap(true, Ordering::SeqCst) {
        return false;
    }
    let _busy = Busy(&market.repos.busy);
    let Some(entries) = market.online_entries() else {
        return false;
    };
    let ranked = rank_board(entries, &market.official_repos(), |r| market.known_repo(r));
    let t = now();
    let wanted = backfill_candidates(&ranked, |r| {
        market.fresh_repo(r, t).is_some() || failed_recently(market, r, t)
    });
    let changed = backfill(market, &wanted).await;
    // 作者清单（#651）：卡上的 `✓ 已安装` 按推荐的算，榜单只读缓存，这里先替会显示的合集取好
    let ranked = rank_board(
        market.online_entries().unwrap_or_default(),
        &market.official_repos(),
        |r| market.known_repo(r),
    );
    let t = now();
    let wanted = manifest_candidates(&ranked, |r| manifest_fresh(market, r, t));
    backfill_manifests(market, &wanted).await || changed
}

/// 缓存里有一天内取过的作者清单
fn manifest_fresh(market: &MarketState, repo: &str, t: u64) -> bool {
    market
        .cached_manifest(repo)
        .is_some_and(|(at, _)| fresh(at, t, TTL))
}

/// 开页时等清单超时、要在后台取完的（仓库, 分支），取走即清
pub(super) fn take_late_manifests(market: &MarketState) -> Vec<(String, String)> {
    std::mem::take(&mut *guard(&market.repos.late_manifests))
}

/// 在后台把开页时没等到的清单取完：取到了记进缓存（`fetch_manifest` 记），并去掉「刚没取到」的记号
pub(super) async fn finish_late_manifest(market: &MarketState, repo: &str, branch: &str) {
    if market.fetch_manifest(repo, branch).await.is_some() {
        guard(&market.repos.manifest_failed).remove(&repo.to_lowercase());
    }
}

/// 要补作者清单的合集，按会被看到的先后：知道有两个以上成员、缓存里没有清单或已过一天的（`fresh` 说有一天内取过的）
fn manifest_candidates(ranked: &Ranked, fresh: impl Fn(&str) -> bool) -> Vec<String> {
    let order = ranked
        .week_shelf
        .iter()
        .flatten()
        .chain(&ranked.total_shelf)
        .chain(ranked.week_full.iter().flatten())
        .chain(&ranked.total_full);
    let mut seen = BTreeSet::new();
    order
        .filter(|r| seen.insert(r.repo.to_lowercase()))
        .filter(|r| r.skill_count.is_some_and(|n| n > 1) && !fresh(&r.repo))
        .map(|r| r.repo.clone())
        .take(MANIFEST_BUDGET)
        .collect()
}

/// 并发补清单（每批 `RAW_CONCURRENCY` 个）；取到的清单里有推荐的为 true（卡可能要改成 `✓ 已安装`）
async fn backfill_manifests(market: &MarketState, repos: &[String]) -> bool {
    let mut changed = false;
    for chunk in repos.chunks(RAW_CONCURRENCY) {
        let got = join_all(
            chunk
                .iter()
                .map(|repo| async move {
                    let branch = market
                        .known_repo(repo)
                        .and_then(|i| i.branch)
                        .filter(|b| !b.trim().is_empty())
                        .unwrap_or_else(|| "HEAD".into());
                    market.fetch_manifest(repo, &branch).await
                })
                .collect(),
        )
        .await;
        changed |= got.iter().flatten().any(|m| !m.recommended.is_empty());
    }
    changed
}

// ── 搜索结果防刷 ──

/// 防刷（R43）按仓库判：累计取本次结果里同仓库最高的，近一周取结果自带的与在线榜单里的较大者，
/// stars 只用已知的（缓存、快照），不知道的不判。被拦的仓库整个不列
fn filter_inflated(
    hits: Vec<SkillHit>,
    official: &BTreeSet<String>,
    stars_of: impl Fn(&str) -> Option<u64>,
    weekly_of: impl Fn(&str) -> Option<u64>,
) -> Vec<SkillHit> {
    let mut per_repo: BTreeMap<String, (u64, u64, bool)> = BTreeMap::new();
    for h in &hits {
        let slot = per_repo
            .entry(h.listing.repo.to_lowercase())
            .or_insert((0, 0, false));
        slot.0 = slot.0.max(h.weekly.unwrap_or(0));
        slot.1 = slot.1.max(h.listing.installs);
        slot.2 |= h.official;
    }
    let blocked: BTreeSet<String> = per_repo
        .into_iter()
        .filter(|(repo, (week, total, hit_official))| {
            let week = (*week).max(weekly_of(repo).unwrap_or(0));
            let official = *hit_official || official.contains(repo);
            discover::inflated(week, *total, stars_of(repo), official)
        })
        .map(|(repo, _)| repo)
        .collect();
    hits.into_iter()
        .filter(|h| !blocked.contains(&h.listing.repo.to_lowercase()))
        .collect()
}

pub(super) fn drop_inflated(market: &MarketState, hits: Vec<SkillHit>) -> Vec<SkillHit> {
    let weekly: BTreeMap<String, u64> = market.with_cache(|c| {
        let mut out: BTreeMap<String, u64> = BTreeMap::new();
        for h in c.popular.iter().flat_map(|p| &p.items) {
            if let Some(w) = h.weekly {
                let slot = out.entry(h.listing.repo.to_lowercase()).or_default();
                *slot = (*slot).max(w);
            }
        }
        out
    });
    filter_inflated(
        hits,
        &market.official_repos(),
        |repo| market.known_repo(repo).and_then(|i| i.stars),
        |repo| weekly.get(repo).copied(),
    )
}

// ── 合集介绍页、单个 skill 介绍页 ──

pub(super) async fn repo_skills(
    market: &MarketState,
    installed: &Installed,
    repo: &str,
) -> Result<RepoSkills, String> {
    let known = market.repo_info(repo).await.unwrap_or_default();
    let branch = match known.branch.clone().filter(|b| !b.trim().is_empty()) {
        Some(b) => b,
        None => market
            .default_branch(repo)
            .await
            .map_err(|e| github_failure(&e))?,
    };
    let dirs = if dirs_known(&known) {
        known.skill_dirs.clone()
    } else {
        // 接口限流或树太大：下整包找（codeload，不占次数；包留在内存里给随后的安装用）
        let bytes = market
            .download(repo, &branch)
            .await
            .map_err(|e| github_failure(&e))?;
        let dirs = skill_dirs_of(&bytes)?;
        // 接口取到了摘要、只是树太大：把目录补进缓存那一条。没有那一条不新建，免得没查到的 stars 被当成查过
        let key = repo.to_lowercase();
        if market.with_cache(|c| c.repos.contains_key(&key)) {
            let found = dirs.clone();
            market.update_cache(|c| {
                if let Some(e) = c.repos.get_mut(&key) {
                    e.items.skill_dirs = found;
                }
            });
        }
        dirs
    };
    let bundled = snapshot().repos.get(&repo.to_lowercase());
    let listed = listed_dirs(&dirs);
    let manifest = market.manifest_for(repo, &branch).await;
    let layout = collection::layout(&listed, &manifest, repo_name(repo));
    let members: Vec<RepoMember> = listed
        .into_iter()
        .map(|path| RepoMember {
            recommended: layout.recommended.contains(&path),
            name: last_segment(&path, repo_name(repo)).to_string(),
            description: known
                .descriptions
                .get(&path)
                .or_else(|| bundled.and_then(|b| b.descriptions.get(&path)))
                .cloned(),
            installed_in: installed.locations(repo, Some(&path), &[]),
            path,
        })
        .collect();
    Ok(RepoSkills {
        repo: repo.to_string(),
        branch,
        official: market.official_repos().contains(&repo.to_lowercase()),
        description: non_empty(known.description),
        skill_count: members.len(),
        heat: market.repo_heat(repo),
        members,
        sections: layout.sections,
    })
}

/// 路径能放进 raw 地址：没有 `.` / `..` 段、没有空段（仓库根是整个空串）
fn safe_path(path: &str) -> bool {
    path.is_empty()
        || path
            .split('/')
            .all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

pub(super) async fn skill_descriptions(
    market: &MarketState,
    repo: &str,
    branch: &str,
    paths: &[String],
) -> BTreeMap<String, String> {
    let Ok(branch) = market.branch_or_default(repo, Some(branch)).await else {
        return BTreeMap::new();
    };
    let mut wanted: Vec<String> = Vec::new();
    for p in paths.iter().map(|p| p.trim_matches('/')) {
        if safe_path(p) && !wanted.iter().any(|w| w == p) {
            wanted.push(p.to_string());
        }
    }
    wanted.truncate(MAX_DESCRIPTION_PATHS);
    let mut out = BTreeMap::new();
    for chunk in wanted.chunks(RAW_CONCURRENCY) {
        let got = join_all(
            chunk
                .iter()
                .map(|p| market.description_at(repo, &branch, p))
                .collect(),
        )
        .await;
        for (path, d) in chunk.iter().zip(got) {
            if let Some(d) = d {
                out.insert(path.clone(), d);
            }
        }
    }
    // 记进缓存里这个仓库那一条（有的话），下次打开直接有
    let key = repo.to_lowercase();
    if !out.is_empty() && market.with_cache(|c| c.repos.contains_key(&key)) {
        let found = out.clone();
        market.update_cache(|c| {
            if let Some(e) = c.repos.get_mut(&key) {
                e.items.descriptions.extend(found);
            }
        });
    }
    out
}

pub(super) async fn repo_summary(market: &MarketState, repo: &str) -> RepoSummary {
    let info = market.repo_info(repo).await.ok();
    RepoSummary {
        skill_count: info
            .as_ref()
            .filter(|i| dirs_known(i))
            .map(|i| listed_dirs(&i.skill_dirs).len()),
        official: market.official_repos().contains(&repo.to_lowercase()),
        stars: info.as_ref().and_then(|i| i.stars),
        description: non_empty(info.and_then(|i| i.description)),
    }
}

/// 同时等几个 future，按原顺序交回结果（不为这一处引 `futures`）
async fn join_all<F: Future>(futures: Vec<F>) -> Vec<F::Output> {
    let mut futures: Vec<Pin<Box<F>>> = futures.into_iter().map(Box::pin).collect();
    let mut outs: Vec<Option<F::Output>> = futures.iter().map(|_| None).collect();
    std::future::poll_fn(|cx| {
        let mut pending = false;
        for (future, out) in futures.iter_mut().zip(outs.iter_mut()) {
            if out.is_none() {
                match future.as_mut().poll(cx) {
                    Poll::Ready(v) => *out = Some(v),
                    Poll::Pending => pending = true,
                }
            }
        }
        if pending {
            Poll::Pending
        } else {
            Poll::Ready(())
        }
    })
    .await;
    outs.into_iter().flatten().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// 带 `no_proxy` client、GitHub 接口与 raw 指到 `base` 的状态
    fn state_at(base: &str) -> MarketState {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        MarketState {
            client: OnceLock::from(Ok(client)),
            cache: Mutex::new(Some(DiskCache::default())),
            repos: RepoState {
                api: base.to_string(),
                raw: format!("{base}/raw"),
                ..Default::default()
            },
            ..Default::default()
        }
    }

    /// 本机假服务：每个请求按路径交给 `respond` 出 (状态, 额外头, 体)；返回地址与请求计数
    fn serve(
        respond: impl Fn(&str) -> (u16, &'static str, String) + Send + 'static,
    ) -> (String, Arc<AtomicU64>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let count = Arc::new(AtomicU64::new(0));
        let seen = count.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]);
                let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                seen.fetch_add(1, Ordering::SeqCst);
                let (status, extra, body) = respond(&path);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        (base, count)
    }

    fn run<T>(future: impl Future<Output = T>) -> T {
        tauri::async_runtime::block_on(future)
    }

    /// 假 GitHub：`repos/{repo}` 给 stars 与分支，trees 给两个 skill，raw 给说明
    fn github(path: &str) -> (u16, &'static str, String) {
        if path.contains("/git/trees/") {
            let body = r#"{"sha":"x","truncated":false,"tree":[
                {"path":"skills/a/SKILL.md","type":"blob","sha":"1"},
                {"path":"skills/b/SKILL.md","type":"blob","sha":"2"},
                {"path":"tests/fixtures/dev/SKILL.md","type":"blob","sha":"3"},
                {"path":"skills/a","type":"tree","sha":"4"}]}"#;
            (200, "", body.into())
        } else if path.starts_with("/raw/") {
            (200, "", "---\ndescription: from raw\n---\n".into())
        } else {
            (
                200,
                "",
                r#"{"stargazers_count":42,"description":"repo desc","default_branch":"main"}"#
                    .into(),
            )
        }
    }

    fn entry(repo: &str, name: &str, installs: u64, weekly: Option<u64>) -> BoardEntry {
        BoardEntry {
            name: name.into(),
            repo: repo.into(),
            skill_id: Some(name.into()),
            path: None,
            description: None,
            installs,
            weekly,
        }
    }

    fn hit(repo: &str, name: &str, installs: u64, weekly: Option<u64>) -> SkillHit {
        SkillHit {
            listing: SkillListing {
                name: name.into(),
                repo: repo.into(),
                path: None,
                installs,
            },
            skill_id: Some(name.into()),
            weekly,
            official: false,
        }
    }

    fn info(stars: Option<u64>, dirs: &[&str]) -> RepoInfo {
        RepoInfo {
            stars,
            skill_dirs: dirs.iter().map(|d| d.to_string()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn tree_and_meta_parse() {
        let (dirs, truncated) =
            parse_skill_tree(github("/repos/o/r/git/trees/main").2.as_bytes()).unwrap();
        assert_eq!(dirs, ["skills/a", "skills/b", "tests/fixtures/dev"]);
        assert!(!truncated);
        let (dirs, truncated) =
            parse_skill_tree(br#"{"truncated":true,"tree":[{"path":"SKILL.md","type":"blob"}]}"#)
                .unwrap();
        assert_eq!(dirs, [""]);
        assert!(truncated);
        assert!(parse_skill_tree(b"[]").is_none());
        let meta = parse_repo_meta(github("/repos/o/r").2.as_bytes()).unwrap();
        assert_eq!(meta.stars, Some(42));
        assert_eq!(meta.branch, "main");
        assert!(parse_repo_meta(br#"{"message":"Not Found"}"#).is_none());
    }

    #[test]
    fn description_reads_frontmatter() {
        assert_eq!(
            skill_md_description("---\nname: x\ndescription: \"Does x\"\n---\nbody").as_deref(),
            Some("Does x")
        );
        assert_eq!(skill_md_description("no frontmatter"), None);
    }

    #[test]
    fn repo_cache_expires_after_one_day() {
        let mut map = BTreeMap::new();
        remember_capped(
            &mut map,
            "o/r".into(),
            1000,
            info(Some(1), &["a"]),
            CACHE_CAP,
        );
        assert!(fresh_entry(&map, "o/r", 1000 + TTL - 1).is_some());
        assert!(fresh_entry(&map, "o/r", 1000 + TTL).is_none());
        // 时刻在将来（改过系统时间）按不新鲜
        assert!(fresh_entry(&map, "o/r", 999).is_none());
        for i in 0..(CACHE_CAP as u64 + 5) {
            remember_capped(
                &mut map,
                format!("x/{i}"),
                2000 + i,
                RepoInfo::default(),
                CACHE_CAP,
            );
        }
        assert_eq!(map.len(), CACHE_CAP);
        assert!(!map.contains_key("o/r"), "最旧的先去掉");
    }

    #[test]
    fn fresh_cache_answers_without_requests() {
        let (base, requests) = serve(github);
        let state = state_at(&base);
        state.update_cache(|c| {
            c.repos.insert(
                "own/repo".into(),
                Cached {
                    at: now(),
                    items: info(Some(7), &["x"]),
                },
            );
        });
        let got = run(state.repo_info("Own/Repo")).unwrap();
        assert_eq!(got.stars, Some(7));
        assert_eq!(requests.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn fetch_fills_cache_branch_and_single_description() {
        let (base, requests) = serve(|path| {
            if path.contains("/git/trees/") {
                (
                    200,
                    "",
                    r#"{"truncated":false,"tree":[{"path":"skills/solo/SKILL.md","type":"blob"},{"path":"examples/x/SKILL.md","type":"blob"}]}"#.into(),
                )
            } else {
                github(path)
            }
        });
        let state = state_at(&base);
        let got = run(state.repo_info("new/repo")).unwrap();
        // repos + trees + raw（只有 1 个成员时取它的说明）
        assert_eq!(requests.load(Ordering::SeqCst), 3);
        assert_eq!(got.stars, Some(42));
        assert_eq!(got.descriptions["skills/solo"], "from raw");
        assert!(state.fresh_repo("NEW/repo", now()).is_some());
        assert_eq!(guard(&state.branches)["new/repo"].1, "main");
        // 截断的树：数量记成不知道
        let (base, _) = serve(|path| {
            if path.contains("/git/trees/") {
                (
                    200,
                    "",
                    r#"{"truncated":true,"tree":[{"path":"a/SKILL.md","type":"blob"}]}"#.into(),
                )
            } else {
                github(path)
            }
        });
        let state = state_at(&base);
        let got = run(state.repo_info("big/repo")).unwrap();
        assert!(!dirs_known(&got));
        assert_eq!(run(repo_summary(&state, "big/repo")).skill_count, None);
    }

    #[test]
    fn rate_limited_sends_nothing() {
        let (base, requests) = serve(github);
        let state = state_at(&base);
        *guard(&state.github_blocked_until) = Some(now() + 600);
        let err = run(state.repo_info("not/known")).unwrap_err();
        assert!(matches!(err.error, NetError::RateLimited { .. }));
        assert!(!run(backfill(
            &state,
            &["a/b".to_string(), "c/d".to_string()]
        )));
        assert_eq!(requests.load(Ordering::SeqCst), 0);
        // 不知道的仓库：summary 全空，不报错
        let summary = run(repo_summary(&state, "not/known"));
        assert_eq!(summary.skill_count, None);
        assert_eq!(summary.stars, None);
    }

    #[test]
    fn backfill_stops_at_budget_and_on_rate_limit() {
        let (base, requests) = serve(github);
        let state = state_at(&base);
        let repos: Vec<String> = (0..12).map(|i| format!("o{i}/r")).collect();
        assert!(run(backfill(&state, &repos)));
        // 每个 repos + trees 两次（两个成员，不取 raw）
        assert_eq!(requests.load(Ordering::SeqCst), 2 * BACKFILL_BUDGET as u64);
        assert_eq!(
            state.with_cache(|c| c.repos.len()),
            BACKFILL_BUDGET,
            "只补预算内的"
        );
        assert!(state.fresh_repo("o7/r", now()).is_some());
        assert!(state.fresh_repo("o8/r", now()).is_none());

        // 第一个就被限流：停下，不再发
        let (base, requests) = serve(|_| {
            (
                403,
                "x-ratelimit-remaining: 0\r\nx-ratelimit-reset: 4000000000\r\n",
                "{}".into(),
            )
        });
        let state = state_at(&base);
        assert!(!run(backfill(&state, &repos)));
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        assert!(state.github_blocked(now()));
    }

    #[test]
    fn missing_repo_is_not_retried_within_a_day() {
        let (base, requests) = serve(|_| (404, "", r#"{"message":"Not Found"}"#.into()));
        let state = state_at(&base);
        state.with_cache(|c| {
            c.popular = Some(Cached {
                at: now(),
                items: vec![hit("Gone/Repo", "dev", 50, Some(5))],
            })
        });
        assert!(!run(backfill_board(&state)));
        assert_eq!(requests.load(Ordering::SeqCst), 1, "repos 接口 404 即停");
        assert!(failed_recently(&state, "gone/repo", now()));
        // 第二次刷新：一天内不再补
        assert!(!run(backfill_board(&state)));
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        // 过了一天再试
        guard(&state.repos.failed).insert("gone/repo".into(), now() - TTL);
        assert!(!run(backfill_board(&state)));
        assert_eq!(requests.load(Ordering::SeqCst), 2);
        // 限流不算「取不到」：不记失败，额度恢复后照补
        let (base, _) = serve(|_| {
            (
                403,
                "x-ratelimit-remaining: 0\r\nx-ratelimit-reset: 4000000000\r\n",
                "{}".into(),
            )
        });
        let state = state_at(&base);
        run(backfill(&state, &["o/r".to_string()]));
        assert!(!failed_recently(&state, "o/r", now()));
    }

    #[test]
    fn candidates_only_shown_and_missing() {
        let entries = vec![
            entry("need/count", "a", 50, Some(5)),
            entry("need/stars", "b", 20000, Some(10)),
            entry("small/nostars", "c", 30, Some(3)),
            entry("off/icial", "d", 90000, Some(9000)),
            entry("fresh/one", "e", 10, Some(1)),
        ];
        let infos = BTreeMap::from([
            ("need/stars".to_string(), info(None, &["b"])),
            ("small/nostars".to_string(), info(None, &["c"])),
            ("off/icial".to_string(), info(None, &["d"])),
        ]);
        let official = BTreeSet::from(["off/icial".to_string()]);
        let ranked = rank_board(entries, &official, |r| infos.get(r).cloned());
        let wanted = backfill_candidates(&ranked, |r| r == "fresh/one");
        // need/stars 累计 2 万超过 1 万、不知道 stars；small 不可能超标；官方不判；fresh 的不补
        assert_eq!(wanted, ["need/stars", "need/count"]);
    }

    #[test]
    fn board_ranks_shelves_and_marks_installed() {
        let entries = vec![
            entry("Big/Multi", "one", 900, Some(90)),
            entry("Big/Multi", "two", 800, Some(80)),
            entry("solo/repo", "solo", 700, None),
            entry("cheat/repo", "x", 990_000, Some(500_000)),
        ];
        let infos = BTreeMap::from([
            (
                "big/multi".to_string(),
                RepoInfo {
                    description: Some("multi desc".into()),
                    ..info(
                        Some(100),
                        &["skills/one", "skills/two", "skills/three", "examples/dev"],
                    )
                },
            ),
            ("solo/repo".to_string(), info(Some(5), &["skills/solo"])),
            ("cheat/repo".to_string(), info(Some(3), &["x"])),
        ]);
        let ranked = rank_board(entries, &BTreeSet::from(["big/multi".to_string()]), |r| {
            infos.get(&r.to_lowercase()).cloned()
        });
        let week = ranked.week_full.as_ref().unwrap();
        assert_eq!(
            week.iter().map(|r| r.repo.as_str()).collect::<Vec<_>>(),
            ["Big/Multi"]
        );
        let total: Vec<_> = ranked.total_full.iter().map(|r| r.repo.as_str()).collect();
        assert_eq!(total, ["Big/Multi", "solo/repo"], "刷量的被拦");
        assert_eq!(ranked.total_full[0].skill_count, Some(3));
        assert!(ranked.total_full[0].official);
        // 首屏总榜跳过近一周已有的
        assert_eq!(ranked.total_shelf.len(), 1);
        assert_eq!(ranked.entries[0].path.as_deref(), Some("skills/one"));

        let installed = Installed {
            records: vec![InstallRecord {
                name: "two".into(),
                location: "project:/p".into(),
                repo: "big/multi".into(),
                branch: "main".into(),
                path: "skills/two".into(),
                tree_sha: "t".into(),
                content_sha: None,
                commit_sha: "c".into(),
                installed_at: 1,
            }],
            lock: vec![],
        };
        let multi = card(&ranked.total_full[0], &ranked, &installed, &|_| None);
        assert_eq!(multi.installed_count, 1);
        assert_eq!(multi.install_state, InstallState::Partial);
        // 没有作者清单：卡上的 `安装` 装其余的全部
        assert_eq!(multi.recommended_state, InstallState::Partial);
        assert_eq!(multi.to_install, Some(2));
        assert!(multi.single.is_none());
        // 作者清单只列了装上的那个（#651）：`skills/` 下另两个是默认扫到的，也算推荐的（清单加在默认的
        // `skills/` 之上），`安装` 装那两个（core 有单测）
        let listed = Manifest {
            recommended: vec!["skills/two".into()],
            plugins: vec![],
        };
        let rec = card(&ranked.total_full[0], &ranked, &installed, &|r| {
            r.eq_ignore_ascii_case("big/multi").then(|| listed.clone())
        });
        assert_eq!(rec.install_state, InstallState::Partial);
        assert_eq!(rec.recommended_state, InstallState::Partial);
        assert_eq!(rec.to_install, Some(2));
        let solo = card(&ranked.total_full[1], &ranked, &installed, &|_| None);
        assert_eq!(solo.install_state, InstallState::None);
        let single = solo.single.unwrap();
        assert_eq!(single.listing.path.as_deref(), Some("skills/solo"));
        assert_eq!(single.listing.installs, 700);
        assert_eq!(single.skill_id.as_deref(), Some("solo"));
        let v = serde_json::to_value(&multi).unwrap();
        assert_eq!(v["repo"], "Big/Multi");
        assert_eq!(v["installState"], "partial");
        assert_eq!(v["installedCount"], 1);
        assert_eq!(v["skillCount"], 3);
        assert_eq!(v["recommendedState"], "partial");
        assert_eq!(v["toInstall"], 2);
    }

    #[test]
    fn board_without_weekly_has_no_week_lists() {
        let state = state_at("http://127.0.0.1:9");
        let board = board(&state, &Installed::default(), &state.official_repos(), None);
        assert!(board.week_shelf.is_none() && board.week_full.is_none());
        assert!(!board.total_full.is_empty());
        assert!(board.total_shelf.len() <= discover::SHELF_SIZE);
        let v = serde_json::to_value(&board).unwrap();
        assert!(v["weekShelf"].is_null() && v["totalShelf"].is_array());
        // 旧缓存（没有 weekly）同样只出总榜
        state.update_cache(|c| {
            c.popular = Some(Cached {
                at: 1,
                items: vec![hit("o/r", "a", 10, None)],
            })
        });
        let board = super::board(&state, &Installed::default(), &BTreeSet::new(), Some(1));
        assert!(board.week_full.is_none());
        assert_eq!(board.total_full[0].repo.skill_count, None);
        assert_eq!(board.updated_at, Some(1));
    }

    #[test]
    fn search_drops_inflated_repos() {
        let hits = vec![
            hit("fake/superpowers", "pdf", 400_000, None),
            hit("fake/superpowers", "docx", 10, None),
            hit("anthropics/skills", "pdf", 300_000, None),
            hit("unknown/stars", "pdf", 900_000, None),
            hit("week/heavy", "pdf", 100, None),
        ];
        let stars = BTreeMap::from([
            ("fake/superpowers", 5),
            ("anthropics/skills", 1),
            ("week/heavy", 2),
        ]);
        let official = BTreeSet::from(["anthropics/skills".to_string()]);
        let kept = filter_inflated(
            hits,
            &official,
            |r| stars.get(r).copied(),
            |r| (r == "week/heavy").then_some(5000),
        );
        let repos: Vec<_> = kept.iter().map(|h| h.listing.repo.as_str()).collect();
        // 刷量的整个仓库都不列；官方放行；不知道 stars 不判；近一周用在线榜单里的数
        assert_eq!(repos, ["anthropics/skills", "unknown/stars"]);
    }

    /// skill-lock 里装过 `skills/b` 与 `skills/beta`（都在用户级）
    fn installed_beta() -> Installed {
        let lock = |path: &str| LockEntry {
            name: "b".into(),
            repo: "demo/skills".into(),
            path: path.into(),
            folder_hash: "f".into(),
            git_ref: None,
        };
        Installed {
            records: vec![],
            lock: vec![lock("skills/b"), lock("skills/beta")],
        }
    }

    #[test]
    fn repo_skills_lists_members_and_installed() {
        let (base, _) = serve(github);
        let state = state_at(&base);
        let got = run(repo_skills(&state, &installed_beta(), "demo/skills")).unwrap();
        let paths: Vec<_> = got.members.iter().map(|m| m.path.as_str()).collect();
        assert_eq!(paths, ["skills/a", "skills/b"], "容器之外的（tests/）不列");
        assert_eq!(got.skill_count, 2);
        assert_eq!(got.branch, "main");
        assert_eq!(got.description.as_deref(), Some("repo desc"));
        assert!(got.members[0].installed_in.is_empty());
        assert_eq!(got.members[1].installed_in, ["global"]);
        let v = serde_json::to_value(&got).unwrap();
        assert!(v["members"][1]["installedIn"].is_array() && v.get("skillCount").is_some());

        // 补说明：raw 取，记进缓存
        let descs = run(skill_descriptions(
            &state,
            "demo/skills",
            "main",
            &["skills/a".into(), "../x".into(), "skills/a".into()],
        ));
        assert_eq!(descs.len(), 1);
        assert_eq!(descs["skills/a"], "from raw");
        assert_eq!(
            state.with_cache(|c| c.repos["demo/skills"].items.descriptions["skills/a"].clone()),
            "from raw"
        );
    }

    #[test]
    fn repo_skills_falls_back_to_codeload_when_rate_limited() {
        let (base, requests) = serve(github);
        let state = state_at(&base);
        *guard(&state.github_blocked_until) = Some(now() + 600);
        guard(&state.branches).insert("demo/skills".into(), (now(), "main".into()));
        guard(&state.archives).push(CachedArchive {
            repo: "demo/skills".into(),
            branch: "main".into(),
            at: now(),
            bytes: Arc::new(include_bytes!("fixtures/collection.tar.gz").to_vec()),
        });
        // 作者清单一天内取过（raw 也不发，下面数的是全部请求）
        state.update_cache(|c| {
            remember_capped(
                &mut c.manifests,
                "demo/skills".into(),
                now(),
                Manifest::default(),
                CACHE_CAP,
            )
        });
        let got = run(repo_skills(&state, &installed_beta(), "Demo/Skills")).unwrap();
        let paths: Vec<_> = got.members.iter().map(|m| m.path.as_str()).collect();
        // 排除 deprecated、template；`.claude/skills` 是 `npx skills` 认的位置，算
        assert_eq!(paths, [".claude/skills/dev", "skills/alpha", "skills/beta"]);
        assert_eq!(got.members[2].installed_in, ["global"]);
        assert_eq!(got.repo, "Demo/Skills");
        assert_eq!(requests.load(Ordering::SeqCst), 0, "限流时不发接口请求");
        // 没有缓存那一条：不新建
        assert!(state.with_cache(|c| c.repos.is_empty()));
    }

    /// 假 GitHub：成员分在 `skills/eng`、`skills/misc` 两个文件夹；`plugin` 决定 plugin.json 怎么回
    fn github_sections(
        plugin: (u16, &'static str),
    ) -> impl Fn(&str) -> (u16, &'static str, String) {
        move |path: &str| {
            if path.contains("/git/trees/") {
                let body = r#"{"sha":"x","truncated":false,"tree":[
                    {"path":"skills/eng/a/SKILL.md","type":"blob","sha":"1"},
                    {"path":"skills/eng/b/SKILL.md","type":"blob","sha":"2"},
                    {"path":"skills/misc/c/SKILL.md","type":"blob","sha":"3"}]}"#;
                (200, "", body.into())
            } else if path.ends_with("/.claude-plugin/plugin.json") {
                (plugin.0, "", plugin.1.into())
            } else if path.ends_with("/.claude-plugin/marketplace.json") {
                (404, "", "404: Not Found".into())
            } else if path.starts_with("/raw/") {
                (200, "", "---\ndescription: d\n---\n".into())
            } else {
                (
                    200,
                    "",
                    r#"{"stargazers_count":1,"default_branch":"main"}"#.into(),
                )
            }
        }
    }

    /// #651：plugin.json 列了推荐的——成员带上推荐与否、按文件夹分节，清单记进缓存
    #[test]
    fn repo_skills_follow_the_authors_list() {
        let list = r#"{"skills": ["./skills/eng/a", "./skills/eng/b"]}"#;
        let (base, _) = serve(github_sections((200, list)));
        let state = state_at(&base);
        let got = run(repo_skills(&state, &Installed::default(), "demo/skills")).unwrap();
        let rec: Vec<_> = got.members.iter().map(|m| m.recommended).collect();
        assert_eq!(rec, [true, true, false]);
        let names: Vec<_> = got.sections.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["eng", "misc"]);
        assert!(got.sections[0].recommended && !got.sections[1].recommended);
        let v = serde_json::to_value(&got).unwrap();
        assert_eq!(v["sections"][1]["paths"][0], "skills/misc/c");
        assert_eq!(v["members"][2]["recommended"], false);
        let cached = state.cached_manifest("Demo/Skills").unwrap().1;
        assert_eq!(cached.recommended.len(), 2);

        // 文件不在（404）：当没有清单、全部推荐，也记下（这一天不再取）
        let (base, _) = serve(github_sections((404, "404: Not Found")));
        let state = state_at(&base);
        let got = run(repo_skills(&state, &Installed::default(), "demo/skills")).unwrap();
        assert!(got.members.iter().all(|m| m.recommended));
        assert!(got.sections.iter().all(|s| s.recommended));
        assert_eq!(
            state.cached_manifest("demo/skills").unwrap().1,
            Manifest::default()
        );

        // 读不懂：同没有清单
        let (base, _) = serve(github_sections((200, "{not json")));
        let state = state_at(&base);
        let got = run(repo_skills(&state, &Installed::default(), "demo/skills")).unwrap();
        assert!(got.members.iter().all(|m| m.recommended));

        // 连不上（500）：当没有清单，但不记，下次再取
        let (base, _) = serve(github_sections((500, "oops")));
        let state = state_at(&base);
        let got = run(repo_skills(&state, &Installed::default(), "demo/skills")).unwrap();
        assert!(got.members.iter().all(|m| m.recommended));
        assert!(state.cached_manifest("demo/skills").is_none());
    }

    /// 闸门：关着时 `wait` 一直挡着，`open` 之后一律放行
    #[derive(Clone, Default)]
    struct Gate(Arc<(Mutex<bool>, std::sync::Condvar)>);

    impl Gate {
        fn wait(&self) {
            let (open, turn) = &*self.0;
            let mut open = open.lock().unwrap();
            while !*open {
                open = turn.wait(open).unwrap();
            }
        }

        fn open(&self) {
            let (open, turn) = &*self.0;
            *open.lock().unwrap() = true;
            turn.notify_all();
        }
    }

    /// 假 GitHub（同 `github_sections`），`.claude-plugin/` 下的请求在闸门打开前挂住不回。假服务一次只处理
    /// 一个请求：挂着时排在后面的请求也读不到、不计数，所以「再开不发请求」不靠时间差
    fn gated_raw(gate: Gate) -> impl Fn(&str) -> (u16, &'static str, String) {
        move |path: &str| {
            if path.contains("/.claude-plugin/") {
                gate.wait();
                return (200, "", r#"{"skills": ["./skills/eng/a"]}"#.to_string());
            }
            github_sections((404, ""))(path)
        }
    }

    /// raw 挂住不回：开页最多等 `manifest_wait`，成员照样出来（当没有清单）；记下没取到，随后再开不再等、不再发
    #[test]
    fn repo_skills_does_not_wait_on_a_hanging_raw() {
        let gate = Gate::default();
        let (base, requests) = serve(gated_raw(gate.clone()));
        let mut state = state_at(&base);
        state.repos.manifest_wait = Duration::from_millis(300);
        let started = std::time::Instant::now();
        let got = run(repo_skills(&state, &Installed::default(), "demo/skills")).unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
        assert_eq!(got.members.len(), 3);
        assert!(got.members.iter().all(|m| m.recommended));
        assert!(state.cached_manifest("demo/skills").is_none());
        // 再开：仓库摘要已在缓存，清单刚没取到——一个请求都不发、不等
        let sent = requests.load(Ordering::SeqCst);
        let started = std::time::Instant::now();
        let again = run(repo_skills(&state, &Installed::default(), "Demo/Skills")).unwrap();
        assert!(started.elapsed() < Duration::from_millis(200));
        assert_eq!(again.members.len(), 3);
        assert_eq!(requests.load(Ordering::SeqCst), sent);
        // 超时的那一个交给后台取完（命令层 spawn）：raw 慢慢回来后记进缓存，下次开就按作者清单
        gate.open();
        let late = take_late_manifests(&state);
        assert_eq!(late, [("demo/skills".to_string(), "main".to_string())]);
        assert!(take_late_manifests(&state).is_empty());
        run(finish_late_manifest(&state, &late[0].0, &late[0].1));
        assert_eq!(
            state.cached_manifest("demo/skills").unwrap().1.recommended,
            ["skills/eng/a"]
        );
        let third = run(repo_skills(&state, &Installed::default(), "demo/skills")).unwrap();
        let rec: Vec<_> = third.members.iter().map(|m| m.recommended).collect();
        assert_eq!(rec, [true, false, false]);

        // 缓存里有过期的清单：取不到时用旧的
        let gate = Gate::default();
        let (base, _) = serve(gated_raw(gate.clone()));
        let mut state = state_at(&base);
        state.repos.manifest_wait = Duration::from_millis(300);
        let old = Manifest {
            recommended: vec!["skills/eng/a".into()],
            ..Default::default()
        };
        state.update_cache(|c| {
            remember_capped(
                &mut c.manifests,
                "demo/skills".into(),
                now() - TTL - 1,
                old,
                CACHE_CAP,
            )
        });
        let got = run(repo_skills(&state, &Installed::default(), "demo/skills")).unwrap();
        let rec: Vec<_> = got.members.iter().map(|m| m.recommended).collect();
        assert_eq!(rec, [true, false, false]);
        gate.open();
    }

    /// 榜单刷新后替会显示的合集补清单：取到推荐清单的为 true，卡随即按推荐的算
    #[test]
    fn backfill_fetches_manifests_for_shown_collections() {
        let list = r#"{"skills": ["./skills/eng/a"]}"#;
        let (base, _) = serve(github_sections((200, list)));
        let state = state_at(&base);
        let entries = vec![BoardEntry {
            name: "a".into(),
            repo: "demo/skills".into(),
            skill_id: Some("a".into()),
            path: Some("skills/eng/a".into()),
            description: None,
            installs: 10,
            weekly: None,
        }];
        let info = RepoInfo {
            stars: Some(1),
            branch: Some("main".into()),
            skill_dirs: vec![
                "skills/eng/a".into(),
                "skills/eng/b".into(),
                "skills/misc/c".into(),
            ],
            ..Default::default()
        };
        let ranked = rank_board(entries, &BTreeSet::new(), |_| Some(info.clone()));
        let wanted = manifest_candidates(&ranked, |_| false);
        assert_eq!(wanted, ["demo/skills"]);
        assert!(manifest_candidates(&ranked, |_| true).is_empty());
        // 缓存里的清单过了一天：当缺，照样补
        state.update_cache(|c| {
            remember_capped(
                &mut c.manifests,
                "demo/skills".into(),
                now() - TTL - 1,
                Manifest::default(),
                CACHE_CAP,
            )
        });
        let t = now();
        assert_eq!(
            manifest_candidates(&ranked, |r| manifest_fresh(&state, r, t)),
            ["demo/skills"]
        );
        state.update_cache(|c| {
            remember_capped(
                &mut c.repos,
                "demo/skills".into(),
                now(),
                info.clone(),
                CACHE_CAP,
            )
        });
        assert!(run(backfill_manifests(&state, &wanted)));
        assert_eq!(
            state.cached_manifest("demo/skills").unwrap().1.recommended,
            ["skills/eng/a"]
        );
    }

    #[test]
    fn join_all_keeps_order() {
        let got = run(join_all(vec![
            Box::pin(async {
                tokio::task::yield_now().await;
                1
            }) as Pin<Box<dyn Future<Output = i32> + Send>>,
            Box::pin(async { 2 }),
        ]));
        assert_eq!(got, [1, 2]);
    }
}
