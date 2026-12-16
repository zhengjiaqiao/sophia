//! 文件系统监视：每次扫描后按新的目录集合重建监视，变化时向前端 emit `fs-changed`。
//! 用量盯登录与记录文件（#607）也用这里的 [`watch_files`]
use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use sophia_core::fs::{normalize, real_path};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// 去抖窗口：本工具自己的写操作也会触发事件，多扫一次可接受
const DEBOUNCE: Duration = Duration::from_millis(500);

/// 去抖器 + 它当前监视的目录与配置文件；丢弃即停止监视
pub struct Watcher {
    dirs: BTreeSet<PathBuf>,
    files: BTreeSet<PathBuf>,
    _debouncer: Debouncer<RecommendedWatcher>,
}

/// 按新的集合重建监视；集合未变则不动。监视失败只记日志，不报错到界面。
/// `dirs`（skill 目录）里有增删就让界面重扫；`files`（MCP 自动引入规则涉及的配置文件）原子写会替换文件本身，
/// 故盯它的父目录，只在 Sophia 读到的那部分变了时才重扫（`Filter`）
pub fn resync(
    slot: &mut Option<Watcher>,
    app: &AppHandle,
    dirs: BTreeSet<PathBuf>,
    files: BTreeSet<PathBuf>,
) {
    if slot
        .as_ref()
        .is_some_and(|w| w.dirs == dirs && w.files == files)
    {
        return;
    }
    // 先丢弃旧的，避免同一目录被两个去抖器同时监视
    *slot = None;
    let app = app.clone();
    let mut filter = Filter::new(&dirs, &files);
    let mut debouncer = match new_debouncer(DEBOUNCE, move |result: DebounceEventResult| {
        let wanted = match result {
            Ok(events) => filter.wants(events.iter().map(|e| e.path.as_path()), |path| {
                std::fs::read(path).ok()
            }),
            // 监视本身出错：分不清变了什么，照旧重扫
            Err(_) => true,
        };
        if wanted {
            let _ = app.emit("fs-changed", ());
        }
    }) {
        Ok(d) => d,
        Err(e) => {
            log::warn!("创建文件系统监视失败：{e}");
            return;
        }
    };
    let parents = files
        .iter()
        .filter_map(|f| f.parent().map(Path::to_path_buf));
    for path in dirs.iter().cloned().chain(parents).collect::<BTreeSet<_>>() {
        // skill 是这些目录的直接子项，非递归即可覆盖建链、删链、删本体目录
        if let Err(e) = debouncer
            .watcher()
            .watch(&path, RecursiveMode::NonRecursive)
        {
            log::warn!("监视 {} 失败：{e}", path.display());
        }
    }
    *slot = Some(Watcher {
        dirs,
        files,
        _debouncer: debouncer,
    });
}

/// 只盯几份文件（用量的登录与记录文件，#607）：盯它们存在的父目录（原子写会替换文件本身），
/// 一批事件里 `fingerprint` 变了的文件交给 `on_change`；起监视时先记下各文件此刻的指纹，起之前的不算变化。
/// 监视本身出错分不清变了什么，当作全都变了。父目录一个都盯不上时返回 None（只记日志）
pub fn watch_files(
    files: BTreeSet<PathBuf>,
    fingerprint: Fingerprint,
    mut on_change: impl FnMut(Vec<PathBuf>) + Send + 'static,
) -> Option<Debouncer<RecommendedWatcher>> {
    let read = |path: &Path| std::fs::read(path).ok();
    let mut filter = Filter::with(&BTreeSet::new(), &files, fingerprint);
    filter.prime(read);
    let all: Vec<PathBuf> = files.iter().cloned().collect();
    let mut debouncer = match new_debouncer(DEBOUNCE, move |result: DebounceEventResult| {
        let changed = match result {
            Ok(events) => {
                filter
                    .sift(events.iter().map(|e| e.path.as_path()), read)
                    .files
            }
            Err(_) => all.clone(),
        };
        if !changed.is_empty() {
            on_change(changed);
        }
    }) {
        Ok(d) => d,
        Err(e) => {
            log::warn!("创建文件系统监视失败：{e}");
            return None;
        }
    };
    let parents: BTreeSet<PathBuf> = files
        .iter()
        .filter_map(|f| f.parent().map(Path::to_path_buf))
        .collect();
    let mut watching = false;
    // 还没建出来的目录（没装 Codex、没装桌面应用）盯不了，定时兜底
    for dir in parents.iter().filter(|d| d.is_dir()) {
        match debouncer.watcher().watch(dir, RecursiveMode::NonRecursive) {
            Ok(()) => watching = true,
            Err(e) => log::warn!("监视 {} 失败：{e}", dir.display()),
        }
    }
    watching.then_some(debouncer)
}

/// 被盯文件里读到的那部分的指纹；认不出返回 None（按「变了」处理）
pub type Fingerprint = fn(&Path, &[u8]) -> Option<u64>;

/// 一批事件里变了什么
struct Sifted {
    /// 指纹变了（或认不出）的被盯文件，原路径
    files: Vec<PathBuf>,
    /// 有被盯文件之外、又不在只为它们才盯的目录里的变化（skill 目录里的增删）
    other: bool,
}

/// 一批事件要不要让界面重扫。被盯的配置文件变了先比 Sophia 读到的那部分的指纹
/// （`mcp::watched_fingerprint`；Claude Code 每分钟改好几次 `~/.claude.json`，多半只改统计）；
/// 只为配置文件才盯的目录里别的文件（`.claude.json.lock`、`.tmp.*`）不管；其余一律重扫
struct Filter {
    /// 被盯的配置文件：按「父目录的真实路径 + 文件名」认事件 → 原路径
    files: HashMap<PathBuf, PathBuf>,
    /// 只为配置文件才盯的目录（真实路径），不含 skill 目录
    config_dirs: BTreeSet<PathBuf>,
    /// 每份配置文件上次见到的：外层 None＝读不到，内层 None＝认不出（按「变了」处理）。
    /// 重建监视后第一次见到的一律算变了：不漏掉扫描与重建之间的改动（[`Filter::prime`] 过的除外）
    seen: HashMap<PathBuf, Option<Option<u64>>>,
    fingerprint: Fingerprint,
}

impl Filter {
    fn new(dirs: &BTreeSet<PathBuf>, files: &BTreeSet<PathBuf>) -> Self {
        Self::with(dirs, files, sophia_core::mcp::watched_fingerprint)
    }

    fn with(dirs: &BTreeSet<PathBuf>, files: &BTreeSet<PathBuf>, fingerprint: Fingerprint) -> Self {
        let skill_dirs: BTreeSet<PathBuf> = dirs.iter().map(|d| real_dir(d)).collect();
        Filter {
            files: files.iter().map(|f| (event_key(f), f.clone())).collect(),
            config_dirs: files
                .iter()
                .filter_map(|f| f.parent().map(real_dir))
                .filter(|d| !skill_dirs.contains(d))
                .collect(),
            seen: HashMap::new(),
            fingerprint,
        }
    }

    /// 记下各被盯文件此刻的指纹：之后的事件只有真变了才算
    fn prime(&mut self, read: impl Fn(&Path) -> Option<Vec<u8>>) {
        let files: Vec<PathBuf> = self.files.values().cloned().collect();
        for file in files {
            let now = read(&file).map(|bytes| (self.fingerprint)(&file, &bytes));
            self.seen.insert(file, now);
        }
    }

    fn wants<'a>(
        &mut self,
        paths: impl IntoIterator<Item = &'a Path>,
        read: impl Fn(&Path) -> Option<Vec<u8>>,
    ) -> bool {
        let sifted = self.sift(paths, read);
        sifted.other || !sifted.files.is_empty()
    }

    fn sift<'a>(
        &mut self,
        paths: impl IntoIterator<Item = &'a Path>,
        read: impl Fn(&Path) -> Option<Vec<u8>>,
    ) -> Sifted {
        let mut sifted = Sifted {
            files: Vec::new(),
            other: false,
        };
        let mut checked = BTreeSet::new();
        for path in paths {
            let key = event_key(path);
            if let Some(file) = self.files.get(&key) {
                // 同一份一批里只比一次；每份都要比，好把这次见到的记下
                if checked.insert(key) {
                    let now = read(file).map(|bytes| (self.fingerprint)(file, &bytes));
                    let last = self.seen.insert(file.clone(), now);
                    if now == Some(None) || last != Some(now) {
                        sifted.files.push(file.clone());
                    }
                }
            } else if !key
                .parent()
                .is_some_and(|dir| self.config_dirs.contains(dir))
            {
                sifted.other = true;
            }
        }
        sifted
    }
}

/// 目录的真实路径（FSEvents 报的是真实路径，如 `/private/tmp`）；解析不了用标准化的原路径
fn real_dir(dir: &Path) -> PathBuf {
    real_path(dir).unwrap_or_else(|| normalize(dir))
}

/// 认事件用的键：父目录的真实路径 + 文件名。文件本身可能是刚被换掉的，不解析它
fn event_key(path: &Path) -> PathBuf {
    match (path.parent(), path.file_name()) {
        (Some(dir), Some(name)) => real_dir(dir).join(name),
        _ => normalize(path),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Lab {
        _tmp: tempfile::TempDir,
        home: PathBuf,
        skills: PathBuf,
        claude: PathBuf,
    }

    fn lab() -> Lab {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().canonicalize().unwrap();
        let skills = home.join(".claude/skills");
        std::fs::create_dir_all(&skills).unwrap();
        let claude = home.join(".claude.json");
        Lab {
            _tmp: tmp,
            home,
            skills,
            claude,
        }
    }

    fn filter(lab: &Lab) -> Filter {
        Filter::new(
            &BTreeSet::from([lab.skills.clone()]),
            &BTreeSet::from([lab.claude.clone()]),
        )
    }

    fn wants(filter: &mut Filter, paths: &[&Path], claude_json: &str) -> bool {
        filter.wants(paths.iter().copied(), |_| {
            Some(claude_json.as_bytes().to_vec())
        })
    }

    /// Claude Code 只改统计：重建后第一次照常重扫，之后不再重扫；改了服务、加了项目才重扫
    #[test]
    fn claude_json_refreshes_only_when_read_parts_change() {
        let lab = lab();
        let mut f = filter(&lab);
        let c = lab.claude.as_path();
        let lock = lab.home.join(".claude.json.lock");
        let tmp = lab.home.join(".claude.json.tmp.123.abc");
        let all = [c, lock.as_path(), tmp.as_path()];
        assert!(wants(
            &mut f,
            &all,
            r#"{"pluginUsage":1,"projects":{"/p":{}}}"#
        ));
        assert!(!wants(
            &mut f,
            &all,
            r#"{"pluginUsage":2,"projects":{"/p":{}}}"#
        ));
        assert!(!wants(&mut f, &[lock.as_path()], "ignored"));
        assert!(wants(
            &mut f,
            &all,
            r#"{"pluginUsage":2,"projects":{"/p":{},"/q":{}}}"#
        ));
        assert!(wants(
            &mut f,
            &all,
            r#"{"mcpServers":{"x":{"command":"x"}},"projects":{"/p":{},"/q":{}}}"#
        ));
    }

    /// 认不出（写了一半）每次都重扫；home 里与配置文件无关的文件不管
    #[test]
    fn unreadable_always_refreshes() {
        let lab = lab();
        let mut f = filter(&lab);
        let c = lab.claude.as_path();
        assert!(wants(&mut f, &[c], r#"{"projects":"#));
        assert!(wants(&mut f, &[c], r#"{"projects":"#));
        assert!(!wants(
            &mut f,
            &[lab.home.join(".zsh_history").as_path()],
            ""
        ));
    }

    /// 只盯几份文件（用量，#607）：先记下此刻的指纹，之后只交出指纹变了的那几份；目录里别的文件不管
    #[test]
    fn primed_files_report_only_real_changes() {
        let lab = lab();
        let auth = lab.home.join(".codex/auth.json");
        let files = BTreeSet::from([lab.claude.clone(), auth.clone()]);
        let mut f = Filter::with(
            &BTreeSet::new(),
            &files,
            |_, bytes| Some(bytes.len() as u64),
        );
        f.prime(|_| Some(b"same".to_vec()));
        let read = |p: &Path| {
            Some(if p == auth {
                b"longer".to_vec()
            } else {
                b"same".to_vec()
            })
        };
        let other = lab.home.join(".zsh_history");
        let sifted = f.sift(
            [lab.claude.as_path(), auth.as_path(), other.as_path()],
            read,
        );
        assert_eq!(sifted.files, vec![auth.clone()]);
        assert!(!sifted.other);
        assert!(
            f.sift([auth.as_path()], read).files.is_empty(),
            "同样的内容不再报"
        );
    }

    /// skill 目录里的增删照旧重扫，配置文件没变也一样
    #[test]
    fn skill_dir_changes_always_refresh() {
        let lab = lab();
        let mut f = filter(&lab);
        let json = r#"{"projects":{}}"#;
        assert!(wants(&mut f, &[lab.claude.as_path()], json));
        assert!(wants(&mut f, &[lab.skills.join("pdf").as_path()], json));
        assert!(wants(
            &mut f,
            &[lab.skills.join("pdf").as_path(), lab.claude.as_path()],
            json
        ));
    }
}
