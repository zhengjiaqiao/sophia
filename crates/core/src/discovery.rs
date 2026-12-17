//! 内置 harness 表、已安装判定、项目候选、本体位置与目标发现
use crate::fs::{entry_kind, normalize, real_path, EntryKind};
use crate::models::{Harness, Skill, Source, SourceKind, Target, TargetScope};
use crate::skills::read_description;
use crate::store::Settings;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Component, Path, PathBuf};

const HARNESSES_JSON: &str = include_str!("../data/harnesses.json");

#[derive(Debug, Deserialize)]
struct HarnessSpec {
    id: String,
    display_name: String,
    /// 品牌 id（GLOSSARY「品牌」：同一个名字下的一组产品，按产品名认）。不写就自成一个品牌，id 与名字同产品；
    /// 同一品牌的产品在表里挨着写
    #[serde(default)]
    brand: Option<String>,
    /// 品牌名：读表时由 `brands` 填上，没登记的品牌用产品名
    #[serde(skip)]
    brand_name: String,
    #[serde(default)]
    project_dir: Option<String>,
    /// 这个 agent 自己的文件夹（补链接落在这里）。先新后旧：第一个能解析的是这个 agent 的列；后面的是它还认、
    /// 但不再往里写的旧位置，只用来认出探测目录里的 skills 空壳（见 `looks_installed`）
    #[serde(default)]
    global_dir: Vec<String>,
    /// 用户级读 skill 的全部文件夹，按它自己的先后（#487，2026-10 官方文档 / 源码核实）。[`OWN_DIR`] 是自己的那个
    /// （`global_dir` 解析出的）。不写＝只读自己的。一项写成数组是同一个文件夹的几种写法，同 `global_dir` 取第一个
    /// 能解析的（Amp 的 `$XDG_CONFIG_HOME/amp/skills` 没设时退到 `~/.config/amp/skills`）；数组之间是同时读的几个文件夹
    #[serde(default)]
    reads: Vec<ReadSpec>,
    /// 项目里读的全部文件夹（相对项目根），[`OWN_PROJECT_DIR`] 是自己的。不写＝自己的，`universal` 的再加 `.agents/skills`
    #[serde(default)]
    project_reads: Vec<String>,
    /// 先新后旧：任一个看起来装过就算已安装
    #[serde(default)]
    detect_dir: Vec<String>,
    /// 这个产品的应用包（macOS）：装了任一个也算已安装。只写了它、没写 detect_dir 的（Kimi 桌面版）只认应用包
    #[serde(default)]
    detect_app: Vec<AppSpec>,
    /// 能查应用包的系统（macOS）上只认应用包，detect_dir 不算：卸载后留下的数据目录会让它看着还装着
    /// （WorkBuddy，#247「已安装判定」）。查不了应用包的系统照旧认 detect_dir
    #[serde(default)]
    apps_only: bool,
    #[serde(default)]
    universal: bool,
    /// 只有 MCP 的 agent（Claude Desktop）：没有 skill 目录，SKILLS 页不出现它；
    /// 装了它算它的品牌已安装（设置里勾品牌），由 `mcp_columns` 带进 MCP 页
    #[serde(default)]
    mcp_only: bool,
    /// 只在这些系统上登记（`std::env::consts::OS`：`macos` / `windows` / `linux`）；空＝全部
    #[serde(default)]
    platforms: Vec<String>,
}

/// `reads` 的一项：一个文件夹，或同一个文件夹的几种写法（取第一个能解析的）
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ReadSpec {
    One(String),
    Spellings(Vec<String>),
}

/// `reads` 里代表「它自己的文件夹」（解析后的 `global_dir`）
const OWN_DIR: &str = "@global_dir";
/// `project_reads` 里代表「它自己的项目文件夹」（`project_dir`）
const OWN_PROJECT_DIR: &str = "@project_dir";
/// 项目里的通用仓库
const PROJECT_STORE: &str = ".agents/skills";

/// 应用包：放应用的文件夹里叫 `name` 的包，`Info.plist` 的 `CFBundleIdentifier` 是 `bundle_id`
/// （同名的别家应用不算）
#[derive(Debug, Deserialize)]
struct AppSpec {
    name: String,
    bundle_id: String,
}

/// 有几个产品的品牌：品牌 id 与名字（`Claude`、`Kimi`）
#[derive(Debug, Deserialize)]
struct BrandSpec {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
struct HarnessFile {
    #[serde(default)]
    brands: Vec<BrandSpec>,
    harnesses: Vec<HarnessSpec>,
}

/// 模板解析所需的环境：主目录、环境变量、放应用的文件夹（测试时可伪造）
pub struct Env {
    pub home: PathBuf,
    pub vars: HashMap<String, String>,
    /// 按 `detect_app` 找应用包的文件夹：macOS 是 `/Applications` 与 `~/Applications`，别的系统为空
    pub apps: Vec<PathBuf>,
}

impl Env {
    pub fn from_system() -> Self {
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let apps = if cfg!(target_os = "macos") {
            vec![PathBuf::from("/Applications"), home.join("Applications")]
        } else {
            Vec::new()
        };
        Env {
            home,
            vars: std::env::vars().collect(),
            apps,
        }
    }
}

/// 候选依次尝试："~/x" 用主目录，"$VAR/x" 用环境变量（未设置或空白则跳过），其余原样
pub fn resolve_template(candidates: &[String], env: &Env) -> Option<PathBuf> {
    candidates.iter().find_map(|t| resolve_one(t, env))
}

/// 解析后的路径存在就换成 `real_path`。环境变量可能指到一层软链
/// （Orca 的 `$CODEX_HOME/skills -> ~/.codex/skills`），不归一的话同一个目录
/// 会既当本体位置又当"整目录软链"的目标。不存在的候选保持原样
fn canonical_if_exists(path: PathBuf) -> PathBuf {
    real_path(&path).unwrap_or(path)
}

fn resolve_one(template: &str, env: &Env) -> Option<PathBuf> {
    substitute_one(template, env).map(canonical_if_exists)
}

fn substitute_one(template: &str, env: &Env) -> Option<PathBuf> {
    if template == "~" {
        return Some(env.home.clone());
    }
    if let Some(rest) = template.strip_prefix("~/") {
        return Some(env.home.join(rest));
    }
    if let Some(rest) = template.strip_prefix('$') {
        let (var, tail) = match rest.split_once('/') {
            Some((v, r)) => (v, Some(r)),
            None => (rest, None),
        };
        let value = env
            .vars
            .get(var)
            .map(|v| v.trim())
            .filter(|v| !v.is_empty())?;
        let base = PathBuf::from(value);
        return Some(match tail {
            Some(r) => base.join(r),
            None => base,
        });
    }
    Some(PathBuf::from(template))
}

/// 本机系统上登记的全部条目（含只有 MCP 的）
fn specs() -> Vec<HarnessSpec> {
    let mut specs = parse_specs(HARNESSES_JSON);
    specs.retain(|s| {
        s.platforms.is_empty() || s.platforms.iter().any(|p| p == std::env::consts::OS)
    });
    specs
}

/// 有 skill 目录的条目：SKILLS 页与设置的名单只看它们
fn skill_specs() -> Vec<HarnessSpec> {
    specs().into_iter().filter(|s| !s.mcp_only).collect()
}

fn parse_specs(json: &str) -> Vec<HarnessSpec> {
    let file = serde_json::from_str::<HarnessFile>(json).expect("harnesses.json 内置数据必须合法");
    let mut specs = file.harnesses;
    for spec in &mut specs {
        let brand = spec.brand.get_or_insert_with(|| spec.id.clone());
        spec.brand_name = file
            .brands
            .iter()
            .find(|b| &b.id == brand)
            .map_or_else(|| spec.display_name.clone(), |b| b.name.clone());
    }
    specs
}

fn resolve(spec: &HarnessSpec, env: &Env) -> Harness {
    let global_dir = resolve_template(&spec.global_dir, env);
    let project_reads = project_reads(spec);
    Harness {
        id: spec.id.clone(),
        display_name: spec.display_name.clone(),
        brand: spec.brand.clone().unwrap_or_else(|| spec.id.clone()),
        brand_name: spec.brand_name.clone(),
        project_dir: spec.project_dir.clone(),
        reads: global_reads(spec, global_dir.as_ref(), env),
        universal: project_reads.iter().any(|d| d == PROJECT_STORE),
        project_reads,
        global_dir,
    }
}

/// 用户级读的全部文件夹，按表里的先后、去重；用到没设的环境变量的那一项跳过
fn global_reads(spec: &HarnessSpec, own: Option<&PathBuf>, env: &Env) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut add = |dir: Option<PathBuf>| {
        if let Some(dir) = dir {
            if !out.iter().any(|d| normalize(d) == normalize(&dir)) {
                out.push(dir);
            }
        }
    };
    if spec.reads.is_empty() {
        add(own.cloned());
    }
    for item in &spec.reads {
        match item {
            ReadSpec::One(t) if t == OWN_DIR => add(own.cloned()),
            ReadSpec::One(t) => add(resolve_one(t, env)),
            ReadSpec::Spellings(candidates) => add(resolve_template(candidates, env)),
        }
    }
    out
}

/// 项目里读的全部文件夹（相对项目根），按表里的先后、去重
fn project_reads(spec: &HarnessSpec) -> Vec<String> {
    let Some(own) = spec.project_dir.as_deref() else {
        return Vec::new();
    };
    let listed: Vec<&str> = if spec.project_reads.is_empty() {
        let mut v = vec![own];
        if spec.universal && own != PROJECT_STORE {
            v.push(PROJECT_STORE);
        }
        v
    } else {
        spec.project_reads
            .iter()
            .map(|d| {
                if d == OWN_PROJECT_DIR {
                    own
                } else {
                    d.as_str()
                }
            })
            .collect()
    };
    let mut out: Vec<String> = Vec::new();
    for d in listed {
        if !out.iter().any(|x| x == d) {
            out.push(d.to_string());
        }
    }
    out
}

/// 每个候选各自解析，跳过未设置的环境变量
fn resolve_all(candidates: &[String], env: &Env) -> Vec<PathBuf> {
    candidates
        .iter()
        .filter_map(|t| resolve_one(t, env))
        .collect()
}

fn dir_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

/// 位置里的 skill：直接子项中非隐藏、**带 `SKILL.md`** 的真实目录，按名排序。
/// 不带 `SKILL.md` 的目录不是 skill（agent 不会加载它）——同步工具、备份留下的文件夹（如
/// `~/.claude/skills/synced`）不该出现在表里；与订阅来源「只认带 `SKILL.md` 的子目录」同一条规则。
/// 软链一律不算——它是指向别处本体的链接，不是这个位置自己的 skill
fn skills_in(dir: &Path) -> Vec<Skill> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names = BTreeSet::new();
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let path = e.path();
        if !name.starts_with('.')
            && entry_kind(&path) == EntryKind::Dir
            && path.join("SKILL.md").is_file()
        {
            names.insert(name);
        }
    }
    names
        .into_iter()
        .map(|name| Skill {
            description: read_description(&dir.join(&name)),
            path: dir.join(&name),
            name,
        })
        .collect()
}

/// 所有本体位置：通用仓库、harness 全局目录、项目通用仓库、手动添加。
/// 一个 skill 都没有的位置不产出；按 `real_path` 去重，先到先得
pub fn sources(
    env: &Env,
    harnesses: &[Harness],
    projects: &[PathBuf],
    manual: &[PathBuf],
) -> Vec<Source> {
    let mut out: Vec<Source> = Vec::new();
    let mut keys: Vec<PathBuf> = Vec::new();
    let mut push = |path: PathBuf, kind: SourceKind, label: String| {
        let skills = skills_in(&path);
        if skills.is_empty() {
            return;
        }
        let key = real_path(&path).unwrap_or_else(|| normalize(&path));
        if keys.contains(&key) {
            return;
        }
        keys.push(key);
        out.push(Source {
            id: normalize(&path).to_string_lossy().into_owned(),
            path,
            kind,
            label,
            skills,
        });
    };

    push(
        env.home.join(".agents").join("skills"),
        SourceKind::Universal,
        crate::t!("sources.name.universal"),
    );
    for h in harnesses {
        if let Some(dir) = h.global_dir.clone() {
            push(
                dir,
                SourceKind::HarnessGlobal {
                    harness_id: h.id.clone(),
                },
                h.display_name.clone(),
            );
        }
    }
    // 它们还读的别家文件夹（#487：Cursor 读 `~/.claude/skills`）：那一家没显示时也要成行，原件就在 agent 读的地方。
    // 归到表里以它为自己文件夹的那一家（Claude Code）——比 `global_dir` 的每一种写法：设了 `$CODEX_HOME` 时
    // Cursor 读的 `~/.codex/skills` 仍归 Codex；谁的都不是的（Amp 的 `~/.config/amp/skills`）归读它的这一家
    let table = all_harnesses(env);
    let spellings: Vec<(String, Vec<PathBuf>)> = skill_specs()
        .into_iter()
        .map(|s| (s.id.clone(), resolve_all(&s.global_dir, env)))
        .collect();
    let owner_of = |dir: &Path| -> Option<&Harness> {
        let id = spellings
            .iter()
            .find(|(_, all)| all.iter().any(|g| normalize(g) == normalize(dir)))?
            .0
            .clone();
        table.iter().find(|x| x.id == id)
    };
    for h in harnesses {
        for dir in h.reads.iter().filter(|d| h.global_dir.as_ref() != Some(*d)) {
            let owner = owner_of(dir).unwrap_or(h);
            push(
                dir.clone(),
                SourceKind::HarnessGlobal {
                    harness_id: owner.id.clone(),
                },
                owner.display_name.clone(),
            );
        }
    }
    for p in projects {
        push(
            p.join(".agents").join("skills"),
            SourceKind::ProjectStore { project: p.clone() },
            // 项目里的 `.agents` 与用户级的同名（#503：按「这是谁的文件夹」，共用的都叫通用仓库）；生效范围另有地方说
            crate::t!("sources.name.universal"),
        );
    }
    for p in manual {
        push(p.clone(), SourceKind::Manual, dir_name(p));
    }

    out
}

/// 目标目录里指向"任何已知本体位置之外"的软链，按真实父目录合成为外部本体位置。
/// 父目录路径里带版本号的那一级换成安装方给的稳定写法（`Versions/Current`，`version_dirs::stable`，#583），
/// 来源与 skill 的路径都按它写：升级后还是同一个来源，Sophia 照它建的链接也不会随旧版删掉而断。
/// 目录还不存在的目标没什么可读，跳过；整目录链接的目标读进去就是本体位置，也跳过。
/// 同一父目录下同名不同真实路径的取首个
pub fn external_sources(_env: &Env, targets: &[Target], known: &[Source]) -> Vec<Source> {
    let inside: Vec<PathBuf> = known.iter().filter_map(|s| real_path(&s.path)).collect();
    let mut groups: BTreeMap<PathBuf, BTreeMap<String, PathBuf>> = BTreeMap::new();
    for t in targets
        .iter()
        .filter(|t| t.exists && t.linked_whole_to.is_none())
    {
        let Ok(entries) = std::fs::read_dir(&t.path) else {
            continue;
        };
        let mut names: Vec<String> = entries
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| !n.starts_with('.'))
            .collect();
        names.sort();
        for name in names {
            let path = t.path.join(&name);
            if !matches!(entry_kind(&path), EntryKind::Symlink(_)) {
                continue;
            }
            // 坏链解析不出真实路径；指向文件的、指向不带 `SKILL.md` 的目录的都不是 skill
            // （与 `skills_in` 同一条规则：位置里的 skill 只认带 `SKILL.md` 的目录）
            let Some(real) = real_path(&path).filter(|r| r.join("SKILL.md").is_file()) else {
                continue;
            };
            if inside.iter().any(|k| real.starts_with(k)) {
                continue;
            }
            let (Some(parent), Some(leaf)) = (real.parent(), real.file_name()) else {
                continue;
            };
            let parent = crate::version_dirs::stable(parent);
            let skill = parent.join(leaf);
            groups
                .entry(parent)
                .or_default()
                .entry(name)
                .or_insert(skill);
        }
    }
    groups
        .into_iter()
        .map(|(path, skills)| Source {
            id: normalize(&path).to_string_lossy().into_owned(),
            label: external_label(&path),
            kind: SourceKind::External,
            skills: skills
                .into_iter()
                .map(|(name, path)| Skill {
                    description: read_description(&path),
                    name,
                    path,
                })
                .collect(),
            path,
        })
        .collect()
}

/// 订阅记录里、常规发现没找到的文件夹（用户在来源管理页选的，或外部位置的软链都撤了之后
/// 记录里还留着的）：按手动位置读进来，名字与外部位置同一套取法（`folder_label`）。
/// 这些文件夹是任意位置，里面未必都是 skill（外部位置的父目录可能就是 `~/Project`），
/// 所以只认带 `SKILL.md` 的子目录。路径里带版本号的按 `subscriptions::record_now` 读它此刻该是的那一处
/// （稳定写法，或不在了的那一版的接班，#583）。不在了、一个 skill 都没有、或与已知位置同一处（按
/// `real_path`）的不产出。要在 `targets` 之前调用，整目录链接与外部位置才认得出它们
pub fn subscribed_sources<'a>(
    dirs: impl IntoIterator<Item = &'a PathBuf>,
    known: &[Source],
) -> Vec<Source> {
    let mut keys: Vec<PathBuf> = known
        .iter()
        .map(|s| real_path(&s.path).unwrap_or_else(|| normalize(&s.path)))
        .collect();
    let mut out = Vec::new();
    for dir in dirs {
        let Some(dir) = &crate::subscriptions::record_now(dir) else {
            continue;
        };
        let Some(key) = real_path(dir) else {
            continue;
        };
        if keys.contains(&key) || known.iter().any(|s| normalize(&s.path) == normalize(dir)) {
            continue;
        }
        let skills: Vec<Skill> = skills_in(dir);
        if skills.is_empty() {
            continue;
        }
        keys.push(key);
        out.push(Source {
            id: normalize(dir).to_string_lossy().into_owned(),
            path: normalize(dir),
            kind: SourceKind::Manual,
            label: folder_label(dir),
            skills,
        });
    }
    out
}

/// 任意文件夹的来源名：与外部位置同一套（应用名、跳过 `skills` 这类泛称）
pub(crate) fn folder_label(path: &Path) -> String {
    external_label(path)
}

/// 外部本体位置的标签是**用户认得的名字**，不是路径（DESIGN.md「来源的名字」）：
/// 路径里任一祖先是应用包（`.app`）→ 取那一级去掉后缀的应用名，其余取最后一级目录名。
/// 逐路径分量判断：字符串 `contains(".app")` 会被 `my.application` 骗到。
/// 路径本身留在 `id` 和 `path` 字段里，界面放 `title`
fn external_label(path: &Path) -> String {
    let names: Vec<String> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    // 应用包：取最外层那个 .app（嵌套时它才是用户装的那个应用）
    if let Some(app) = names
        .iter()
        .find_map(|n| n.strip_suffix(".app").filter(|a| !a.is_empty()))
    {
        return app.to_owned();
    }
    // macOS 应用数据目录：`~/Library/Application Support/<应用>/…` 里的东西归那个应用
    if let Some(i) = names.iter().position(|n| n == "Application Support") {
        if let Some(app) = names.get(i + 1) {
            return app.clone();
        }
    }
    // 按「这是谁的文件夹」（#503）：共用的 `.agents/skills` 叫通用仓库；某家 agent 的项目文件夹
    // （`CardBox/.claude/skills`）写那一家的名字，与用户级 `~/.claude/skills` 一样叫 Claude Code
    if let [.., dir, last] = names.as_slice() {
        let tail = format!("{dir}/{last}");
        if tail == PROJECT_STORE {
            return crate::t!("sources.name.universal");
        }
        if let Some(spec) = skill_specs()
            .into_iter()
            .find(|s| s.project_dir.as_deref() == Some(tail.as_str()))
        {
            return spec.display_name;
        }
    }
    // 其余：从末尾往上找第一个不是「skills」这类泛称的分量。`~/.local/share/ego/skills`
    // 该叫 ego 不该叫 skills——末尾一级几乎总是泛称，光取它三个来源会撞成一个名字
    names
        .iter()
        .rev()
        .find(|n| !is_generic_dir_name(n))
        .cloned()
        .unwrap_or_else(|| dir_name(path))
}

/// 目录名里没有信息量的那几个：标签跳过它们往上取
fn is_generic_dir_name(name: &str) -> bool {
    matches!(
        name.trim_start_matches('.').to_ascii_lowercase().as_str(),
        "skills" | "skill" | "plugins" | "internal-plugins" | "resources" | "share" | "data"
    )
}

/// 同一品牌里读同一处（`same`）的产品合成一列，列 id 取表里第一个这样的产品；没有就是它自己。
/// 「同一处」＝写进去的是同一个文件夹，且读的文件夹集合也相同（#487：集合不同，同一格在两家眼里有无不一样，
/// 合成一列就说不清）
fn column_owner(table: &[Harness], h: &Harness, same: &dyn Fn(&Harness) -> bool) -> String {
    table
        .iter()
        .find(|x| x.brand == h.brand && same(x))
        .map_or_else(|| h.id.clone(), |x| x.id.clone())
}

/// 用户级与 `h` 同一处：自己的文件夹相同、读的文件夹集合相同
fn same_user_place(x: &Harness, h: &Harness) -> bool {
    x.global_dir.is_some() && x.global_dir == h.global_dir && same_set(&x.reads, &h.reads)
}

/// 项目里与 `h` 同一处：项目文件夹是 `dir`、读的文件夹集合相同
fn same_project_place(x: &Harness, h: &Harness, dir: &str) -> bool {
    x.project_dir.as_deref() == Some(dir) && same_set(&x.project_reads, &h.project_reads)
}

fn same_set<T: Ord>(a: &[T], b: &[T]) -> bool {
    a.iter().collect::<BTreeSet<_>>() == b.iter().collect::<BTreeSet<_>>()
}

/// 项目里的 skill 文件夹由同一品牌几个产品共用、而它们在用户级各读各的文件夹（Trae 与 Trae CN 都读
/// `.trae/skills`，用户级是 `~/.trae` 与 `~/.trae-cn`，#494）。项目里只有这一列（列 id 是 [`column_owner`] 的结果，
/// 即 `trae`）；`全部` 下它画进这几个产品用户级的那几列（[`Target::user_columns`]），写进去用第一个装了的产品
fn shared_apart(table: &[Harness], h: &Harness, dir: &str) -> bool {
    let readers: Vec<&Harness> = table
        .iter()
        .filter(|x| x.brand == h.brand && same_project_place(x, h, dir))
        .collect();
    readers.len() > 1
        && readers
            .iter()
            .any(|x| x.global_dir != readers[0].global_dir)
}

/// 项目里的列 id：同 [`column_owner`]（几个产品共用一处的是同一个 id）
fn project_column(table: &[Harness], h: &Harness, dir: &str) -> String {
    column_owner(table, h, &|x| same_project_place(x, h, dir))
}

/// 这个产品的 skill 在用户级、项目里各落进哪一列（列 id，同 [`targets`]：同一品牌共用一处的是同一个 id）；
/// 没有这一级（没有项目级、只有 MCP）为 None。安装页的勾选行按它把同一处的产品合成一行
pub fn skill_columns(env: &Env, h: &Harness) -> (Option<String>, Option<String>) {
    columns_of(&all_harnesses(env), h)
}

/// 同 [`skill_columns`]，归属按给定的整张表算
fn columns_of(table: &[Harness], h: &Harness) -> (Option<String>, Option<String>) {
    let user = h
        .global_dir
        .as_ref()
        .map(|_| column_owner(table, h, &|x| same_user_place(x, h)));
    let project = h
        .project_dir
        .as_ref()
        .map(|dir| project_column(table, h, dir));
    (user, project)
}

/// 所有可写目标：每个启用 harness 一列——全局目录、每个项目的项目目录。
/// 同一品牌的几个产品写同一个目录、读的文件夹集合也相同就合成一列（#251；#487 起比集合，现在只剩项目里 Trae 与
/// Trae CN 共用的 `.trae/skills`）：id 取表里这个品牌在这个目录的第一个产品，不随装了哪几个变；不同品牌共用同一个目录时
/// 各自成列，不合并。每列带上它读的全部文件夹（`Target.reads`，合成的一列取并集）。
/// 列名：一个品牌在这一级（用户级 / 项目里）按整张表只有一列时写品牌名，有几列时写各自的产品名（只装了其中一个也是，
/// #489；几列按同一套合列判断数——Kimi Code 与 Kimi 桌面版读的文件夹不同，用户级是两列，只装了桌面版也写产品名）。
/// 目录不存在的目标照常产出，只标 `exists == false`：它不成列，但引入弹层可选，建链时就地创建。
/// 目标目录整个是指向某本体位置的软链时填 `linked_whole_to`，这只对已存在的目录求值
pub fn targets(
    env: &Env,
    harnesses: &[Harness],
    projects: &[PathBuf],
    sources: &[Source],
) -> Vec<Target> {
    // 列 id 的归属按整张表算：只装了 Trae CN 时项目里那一列也叫 trae
    let table = all_harnesses(env);
    let owner = |h: &Harness, same: &dyn Fn(&Harness) -> bool| column_owner(&table, h, same);
    // 每个目标记下它的品牌，最后按「这一处里这个品牌有几列」定列名
    let mut out: Vec<Target> = Vec::new();
    let mut brands: Vec<(String, String)> = Vec::new();
    let mut push = |id: String,
                    label: String,
                    brand: &Harness,
                    path: PathBuf,
                    scope: TargetScope,
                    reads: Vec<PathBuf>,
                    user_column: Option<String>| {
        if let Some(merged) = out.iter_mut().find(|t| t.id == id) {
            // 同一品牌的另一个产品也读这一处（列 id 相同）：记下它，它读的文件夹并进来
            merged.readers.push(brand.id.clone());
            for dir in reads {
                if !merged.reads.contains(&dir) {
                    merged.reads.push(dir);
                }
            }
            if let Some(column) = user_column {
                if !merged.user_columns.contains(&column) {
                    merged.user_columns.push(column);
                }
            }
            return;
        }
        // 判断"目标目录是否存在"要跟随软链：整目录软链也算已存在
        let exists = path.is_dir();
        out.push(Target {
            reads,
            id,
            label,
            path,
            scope,
            exists,
            linked_whole_to: None,
            readers: vec![brand.id.clone()],
            user_columns: user_column.into_iter().collect(),
        });
        brands.push((brand.brand.clone(), brand.brand_name.clone()));
    };

    for h in harnesses {
        if let Some(dir) = h.global_dir.clone() {
            let id = owner(h, &|x| same_user_place(x, h));
            push(
                id.clone(),
                h.display_name.clone(),
                h,
                dir,
                TargetScope::Global { harness_id: id },
                h.reads.clone(),
                None,
            );
        }
    }
    for p in projects {
        let key = normalize(p).to_string_lossy().into_owned();
        for h in harnesses {
            let Some(relative) = h.project_dir.as_ref() else {
                continue;
            };
            let column = project_column(&table, h, relative);
            // 几个产品共用而用户级分开的那一列（#494）：写进去用第一个装了的产品（文件夹是同一个），列头的标志与品牌
            // 跟着它，列 id 不随装了哪几个变；`全部` 下画进它们用户级的列，记下这些列
            let apart = shared_apart(&table, h, relative);
            let id = if apart { h.id.clone() } else { column.clone() };
            let user_column =
                (apart && h.global_dir.is_some()).then(|| owner(h, &|x| same_user_place(x, h)));
            push(
                format!("project:{key}::{column}"),
                h.display_name.clone(),
                h,
                p.join(relative),
                TargetScope::Project {
                    project: p.clone(),
                    harness_id: id,
                },
                h.project_reads.iter().map(|d| p.join(d)).collect(),
                user_column,
            );
        }
    }
    // 这个品牌在这一级占几列按整张表数，不按装了哪几个：只装了 Trae CN 时用户级只有它一列，但那是 CN 自己的
    // 文件夹，不能叫品牌名 Trae（那是国际版的名字）
    let named: Vec<Option<String>> = out
        .iter()
        .zip(&brands)
        .map(|(t, (id, name))| {
            let global = matches!(t.scope, TargetScope::Global { .. });
            let columns: BTreeSet<String> = table
                .iter()
                .filter(|x| &x.brand == id)
                .filter_map(|x| {
                    let (user, project) = columns_of(&table, x);
                    if global {
                        user
                    } else {
                        project
                    }
                })
                .collect();
            (columns.len() == 1).then(|| name.clone())
        })
        .collect();
    for (t, name) in out.iter_mut().zip(named) {
        if let Some(name) = name {
            t.label = name;
        }
        // 只有一个产品读的不算合成一列
        if t.readers.len() < 2 {
            t.readers.clear();
        }
    }

    // 目录不存在的目标不做任何 IO
    for t in out.iter_mut().filter(|t| t.exists) {
        if !matches!(entry_kind(&t.path), EntryKind::Symlink(_)) {
            continue;
        }
        let Some(real) = real_path(&t.path) else {
            continue;
        };
        t.linked_whole_to = sources
            .iter()
            .find(|s| real_path(&s.path).is_some_and(|r| r == real))
            .map(|s| s.id.clone());
    }
    out
}

/// 全部 harness（有 skill 目录的；只有 MCP 的不在里面），路径已按当前环境解析
pub fn all_harnesses(env: &Env) -> Vec<Harness> {
    skill_specs().iter().map(|s| resolve(s, env)).collect()
}

/// 一个品牌与它的产品（GLOSSARY「品牌」「产品」）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Brand {
    pub id: String,
    pub name: String,
    /// 这个品牌的全部产品（含只有 MCP 的），表的先后
    pub products: Vec<Harness>,
}

/// 本机系统上登记的全部品牌，按它第一个产品在表里的先后
pub fn all_brands(env: &Env) -> Vec<Brand> {
    group_brands(specs().iter().map(|s| resolve(s, env)))
}

fn group_brands(products: impl IntoIterator<Item = Harness>) -> Vec<Brand> {
    let mut out: Vec<Brand> = Vec::new();
    for h in products {
        match out.iter_mut().find(|b| b.id == h.brand) {
            Some(brand) => brand.products.push(h),
            None => out.push(Brand {
                id: h.brand.clone(),
                name: h.brand_name.clone(),
                products: vec![h],
            }),
        }
    }
    out
}

/// 已安装的产品，含只有 MCP 的（Claude Desktop），表的先后
pub fn installed_products(env: &Env) -> Vec<Harness> {
    installed_in(specs(), env)
}

/// 已安装的品牌（装了它任一个产品），品牌的先后。设置的名单与名额按它算
pub fn installed_brands(env: &Env) -> Vec<String> {
    group_brands(installed_products(env))
        .into_iter()
        .map(|b| b.id)
        .collect()
}

/// 任一探测目录（detect_dir，缺省 global_dir）存在，且不是只装着通往 skills 的空壳；
/// 或者装了它的应用包（detect_app）。只有 MCP 的 agent 不在里面（见 `installed_products`、`mcp_columns`）
pub fn installed(env: &Env) -> Vec<Harness> {
    installed_in(skill_specs(), env)
}

fn installed_in(specs: Vec<HarnessSpec>, env: &Env) -> Vec<Harness> {
    specs
        .iter()
        .filter_map(|s| {
            let h = resolve(s, env);
            let mut probes = if s.apps_only && !env.apps.is_empty() {
                Vec::new()
            } else {
                resolve_all(&s.detect_dir, env)
            };
            // 只认应用包的（Kimi 桌面版）：skill 目录是共用的通用仓库，存在不说明装了它
            if probes.is_empty() && s.detect_app.is_empty() {
                probes.extend(h.global_dir.clone());
            }
            let skill_dirs = resolve_all(&s.global_dir, env);
            (probes.iter().any(|p| looks_installed(p, &skill_dirs))
                || s.detect_app.iter().any(|app| app_installed(app, env)))
            .then_some(h)
        })
        .collect()
}

/// MCP 页的列（spec 2026-09-27-mcp-batch1 R7、#251）：两页共用一份名单（按品牌），这里取名单里的品牌下
/// 装了的、支持 MCP 的产品，含只有 MCP 的（Claude Desktop 跟着 Claude 品牌走，不另占名额）。
/// 表里同一品牌的产品挨着，所以同品牌的列也挨着，前端按品牌合组。没有项目级的产品（Claude Desktop）
/// 只看某个项目时整列都空，由前端按位置不出
pub fn mcp_columns(env: &Env, settings: &Settings) -> Vec<Harness> {
    enabled(installed_products(env), settings)
        .into_iter()
        .filter(|h| crate::mcp::supports(&h.id))
        .collect()
}

/// 去掉品牌被用户关掉的产品，顺序不变
pub fn enabled(installed: Vec<Harness>, settings: &Settings) -> Vec<Harness> {
    installed
        .into_iter()
        .filter(|h| !settings.disabled_harnesses.contains(&h.brand))
        .collect()
}

/// 品牌被用户关掉的产品 id（装没装都算，表的先后）。安装页不列它们、写入也不写（#726，同表格的列）
pub fn hidden_products(env: &Env, settings: &Settings) -> Vec<String> {
    all_brands(env)
        .into_iter()
        .filter(|b| settings.disabled_harnesses.contains(&b.id))
        .flat_map(|b| b.products)
        .map(|h| h.id)
        .collect()
}

/// 列表里最多显示几个品牌（DESIGN「设置页 › 最多 5 个」，#251 起按品牌数）：矩阵、工具行、添加页底部都按
/// 5 个品牌排版（列头只画标志，#468），再多就挤出窗口。唯一定义处，前端经 `list_harnesses` 拿到，不另写一个 5
pub const MAX_SHOWN: usize = 5;

/// 上一版的上限（#468 之前是 4）：升级时补位只认它，见 [`reconcile_shown`]
const PREVIOUS_MAX_SHOWN: usize = 4;

/// 合品牌以前各自成一个品牌的产品（#468：Trae CN 并进 Trae）：旧名单里记的是它自己的 id
const MERGED_INTO: &[(&str, &str)] = &[("trae-cn", "trae")];

/// 读设置时把合品牌以前的老数据迁到合并后的写法（#468，读一次做一次，结果不变）。返回是否改动：
/// - 显示名单：合进去的产品原来是自己一个品牌、名单各记一条。两家只要有一家原来是显示的，合并后就显示；
///   两家都不显示（装了的都在不显示名单里）才不显示。上次已安装的名单（`known_installed`）换成合并后的品牌 id。
///   旧文件没有已安装名单时说不清谁原来显示着，只有两家都在不显示名单里才不显示
/// - 自动同步规则里项目 Trae 两列的 id 由 [`migrate_trae_columns`] 另做（只做一次）
pub fn migrate_merged_brands(settings: &mut Settings) -> bool {
    let mut changed = false;
    for &(old, brand) in MERGED_INTO {
        let known = |s: &Settings, id: &str| s.known_installed.iter().any(|x| x == id);
        let hidden = |s: &Settings, id: &str| s.disabled_harnesses.iter().any(|x| x == id);
        if !known(settings, old) && !hidden(settings, old) {
            continue;
        }
        let was_hidden = if settings.known_installed.is_empty() {
            hidden(settings, old) && hidden(settings, brand)
        } else {
            let shown = |id: &str| known(settings, id) && !hidden(settings, id);
            !(shown(old) || shown(brand))
        };
        if let Some(at) = settings
            .known_installed
            .iter()
            .position(|x| x == old || x == brand)
        {
            settings.known_installed.retain(|x| x != old && x != brand);
            settings.known_installed.insert(at, brand.to_string());
        }
        settings
            .disabled_harnesses
            .retain(|x| x != old && x != brand);
        if was_hidden {
            settings.disabled_harnesses.push(brand.to_string());
        }
        changed = true;
    }
    changed
}

/// 项目里的 Trae 与 Trae CN 读同一个 `.trae/skills`，现在只有一列 `project:<路径>::trae`（#494）。自动同步规则里
/// 记过的 `project:<路径>::trae:shared`（#468 之后）和 `project:<路径>::trae-cn`（#468 之前）都换成它：目标去重（留第一次出现
/// 的位置），排除名单与各目标的 baseline 把落到同一个 id 的几项并成一项。用户级的 `trae` / `trae-cn` 与别的 agent 不动。
/// 只做一次（`Settings.trae_columns_merged`）。返回是否改动过（要不要存盘）
pub fn migrate_trae_columns(settings: &mut Settings) -> bool {
    if settings.trae_columns_merged {
        return false;
    }
    settings.trae_columns_merged = true;
    fn merged(id: &str) -> String {
        match id.rsplit_once("::") {
            Some((place, "trae:shared" | "trae-cn")) if place.starts_with("project:") => {
                format!("{place}::trae")
            }
            _ => id.to_string(),
        }
    }
    for rule in &mut settings.auto_links {
        let mut targets: Vec<String> = Vec::new();
        for id in std::mem::take(&mut rule.targets) {
            let id = merged(&id);
            if !targets.contains(&id) {
                targets.push(id);
            }
        }
        rule.targets = targets;
        for map in [&mut rule.target_excluded, &mut rule.target_baselines] {
            for (key, names) in std::mem::take(map) {
                map.entry(merged(&key)).or_default().extend(names);
            }
        }
    }
    true
}

/// #487：Kimi Code（`~/.kimi-code/skills`）与 Kimi 桌面版（`~/.agents/skills`）读的文件夹不同，用户级不再合成一列，
/// 原来那一列的 id 是 `kimi-cli`、说的是两个产品。自动加到规则里记的 `kimi-cli`（目标、各目标的排除名单与 baseline）：
/// 只装了桌面版的迁成 `kimi-desktop`；两个都装了的拆成 `kimi-cli` + `kimi-desktop` 两个目标（排除名单与 baseline
/// 各一份）；只装了 Kimi Code 的不动。项目里的列（`project:…::kimi-cli`）桌面版没有项目级，不动。只做一次
/// （`Settings.kimi_columns_split`），之后的规则按新列 id 记。返回是否改动过
pub fn migrate_kimi_columns(settings: &mut Settings, installed: &[String]) -> bool {
    if settings.kimi_columns_split {
        return false;
    }
    settings.kimi_columns_split = true;
    let has = |id: &str| installed.iter().any(|x| x == id);
    if !has("kimi-desktop") {
        return true;
    }
    // 桌面版那一列接过原来那一列的规则；Kimi Code 也装着时它自己那一列照旧留着
    let keep_code = has("kimi-cli");
    for rule in &mut settings.auto_links {
        let mut targets: Vec<String> = Vec::new();
        for id in std::mem::take(&mut rule.targets) {
            let ids: Vec<String> = if id != "kimi-cli" {
                vec![id]
            } else if keep_code {
                vec!["kimi-cli".into(), "kimi-desktop".into()]
            } else {
                vec!["kimi-desktop".into()]
            };
            for id in ids {
                if !targets.contains(&id) {
                    targets.push(id);
                }
            }
        }
        rule.targets = targets;
        for map in [&mut rule.target_excluded, &mut rule.target_baselines] {
            let names = if keep_code {
                map.get("kimi-cli").cloned()
            } else {
                map.remove("kimi-cli")
            };
            if let Some(names) = names {
                map.entry("kimi-desktop".to_string())
                    .or_default()
                    .extend(names);
            }
        }
    }
    true
}

/// 显示中的品牌数：已安装且不在不显示名单里
fn shown_count(installed: &[String], settings: &Settings) -> usize {
    installed
        .iter()
        .filter(|id| !settings.disabled_harnesses.contains(id))
        .count()
}

/// 按上限整理显示名单，返回是否改动。名单与 `installed` 都是品牌 id（#251，见 `installed_brands`），按品牌的先后；
/// 旧版按产品 id 记的名单不迁移：认不出的 id 当没装，清出去。
/// - 新装的（不在 `known_installed` 里、也不在不显示名单里）：显示不满 `MAX_SHOWN` 个时照常出现，
///   已满就记进不显示名单——不挤掉用户已经在看的
/// - 新用户与升级上来的老数据 `known_installed` 为空，已安装的全算新装，于是按表先后留前 5 个
/// - 兜底：仍超出（比如文件被手改过）就按表先后留前 5 个
/// - 不显示名单只记已安装的：未安装的先清出去（勾选与否只对已安装的有意义），装回时按新装算
///
/// 最后把 `known_installed` 换成这次的已安装集合：卸载了的从中移除，重装时再按新装算。
///
/// 上限放大之后的第一次（`shown_limit` 比 [`MAX_SHOWN`] 小，#468 由 4 放到 5）补一次位：升级前显示的正好是
/// 旧上限 [`PREVIOUS_MAX_SHOWN`] 个——说明是被旧上限挡住的——且这次新装的没占掉多出来的名额，就按表的先后把
/// 已安装、在不显示名单里的第一个品牌补上，只补 1 个。升级前显示不到旧上限的，至少有一个是用户自己关掉的，不补。
/// 只补这一次，之后完全照用户勾的
pub fn reconcile_shown(installed: &[String], settings: &mut Settings) -> bool {
    let before = (
        settings.disabled_harnesses.clone(),
        settings.known_installed.clone(),
        settings.shown_limit,
    );
    settings
        .disabled_harnesses
        .retain(|id| installed.contains(id));
    let mut shown = installed
        .iter()
        .filter(|id| {
            settings.known_installed.contains(id) && !settings.disabled_harnesses.contains(id)
        })
        .count();
    let shown_before = shown;
    for id in installed {
        if settings.known_installed.contains(id) || settings.disabled_harnesses.contains(id) {
            continue;
        }
        if shown < MAX_SHOWN {
            shown += 1;
        } else {
            settings.disabled_harnesses.push(id.clone());
        }
    }
    let mut kept = 0;
    for id in installed {
        if settings.disabled_harnesses.contains(id) {
            continue;
        }
        kept += 1;
        if kept > MAX_SHOWN {
            settings.disabled_harnesses.push(id.clone());
        }
    }
    settings.known_installed = installed.to_vec();
    if settings.shown_limit < MAX_SHOWN {
        if shown_before == PREVIOUS_MAX_SHOWN && shown_count(installed, settings) < MAX_SHOWN {
            if let Some(id) = installed
                .iter()
                .find(|id| settings.disabled_harnesses.contains(id))
                .cloned()
            {
                settings.disabled_harnesses.retain(|x| *x != id);
            }
        }
        settings.shown_limit = MAX_SHOWN;
    }
    before
        != (
            settings.disabled_harnesses.clone(),
            settings.known_installed.clone(),
            settings.shown_limit,
        )
}

/// 已显示满 `MAX_SHOWN` 个时再勾一个已安装的
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShownLimitReached;

impl std::fmt::Display for ShownLimitReached {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{}",
            crate::t!("sources.error.shownLimit", max = MAX_SHOWN)
        )
    }
}

impl std::error::Error for ShownLimitReached {}

/// 设置页勾选 / 取消勾选一个品牌（`id` 是品牌 id）。勾上已安装的而显示已满时拒绝，名单不动。
/// 设置页只给已安装的勾选框；未安装的不在名单里（见 `reconcile_shown`）
pub fn set_shown(
    installed: &[String],
    settings: &mut Settings,
    id: &str,
    shown: bool,
) -> Result<(), ShownLimitReached> {
    let hidden = settings.disabled_harnesses.iter().any(|x| x == id);
    if shown
        && hidden
        && installed.iter().any(|x| x == id)
        && shown_count(installed, settings) >= MAX_SHOWN
    {
        return Err(ShownLimitReached);
    }
    settings.disabled_harnesses.retain(|x| x != id);
    if !shown {
        settings.disabled_harnesses.push(id.to_string());
    }
    Ok(())
}

fn app_installed(app: &AppSpec, env: &Env) -> bool {
    env.apps.iter().any(|dir| {
        let plist = dir.join(&app.name).join("Contents/Info.plist");
        plist::Value::from_file(plist).is_ok_and(|value| {
            value
                .as_dictionary()
                .and_then(|d| d.get("CFBundleIdentifier"))
                .and_then(plist::Value::as_string)
                == Some(app.bundle_id.as_str())
        })
    })
}

/// 探测目录里至少要有一个条目不在通往 `global_dir` 任一候选（含旧位置）的路径上、也不是别的工具
/// 代写的扩展点。`npx skills add --agent '*'` 会给未安装的工具也建出 `~/.xxx/skills`（agent 改过
/// 目录后它可能还在建旧的）；Orca 这类状态栏工具会给一长串 agent 都写上 hooks / plugins
/// （连同 `.bak` 备份）——这些都不说明 agent 本身装过。没有 global_dir 时存在即可
fn looks_installed(probe: &Path, skill_dirs: &[PathBuf]) -> bool {
    if skill_dirs.is_empty() {
        return probe.exists();
    }
    let Ok(entries) = std::fs::read_dir(probe) else {
        return false;
    };
    entries.flatten().any(|e| {
        let path = e.path();
        !skill_dirs.iter().any(|d| d.starts_with(path.as_path())) && !written_by_others(&path, 0)
    })
}

/// 别的工具往 agent 目录里代写的东西：hooks、plugins、备份，只含 hooks / plugin 键的 JSON / TOML 配置，
/// 撤掉改动后只剩空内容的配置，以及只装着这些的子目录（Gemini 的 `config/hooks.json`）
fn written_by_others(path: &Path, depth: usize) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if matches!(name, "hooks" | "hooks.json" | "plugins") || name.ends_with(".bak") {
        return true;
    }
    match entry_kind(path) {
        EntryKind::Dir if depth < 2 => std::fs::read_dir(path).is_ok_and(|entries| {
            let mut entries = entries.flatten().peekable();
            entries.peek().is_some() && entries.all(|e| written_by_others(&e.path(), depth + 1))
        }),
        EntryKind::File => emptied_beside_backup(path, name) || hooks_only(path, name),
        _ => false,
    }
}

/// 按 `name` 的后缀认格式（`.bak` 传原文件名），JSON / TOML 之外的都不算
fn hooks_only(path: &Path, name: &str) -> bool {
    if name.ends_with(".json") {
        hooks_only_json(path)
    } else if name.ends_with(".toml") {
        hooks_only_toml(path)
    } else {
        false
    }
}

/// 顶层只有 hooks / plugin 一类的键（`{}` 不算：空配置可能是 agent 自己建的）
fn hooks_only_json(path: &Path) -> bool {
    let Some(serde_json::Value::Object(map)) =
        small_text(path).and_then(|text| serde_json::from_str(&text).ok())
    else {
        return false;
    };
    only_hook_keys(map.keys().map(String::as_str))
}

/// TOML 版的 `hooks_only_json`：Orca 给 Kimi Code 写的是 `[[hooks]]`
fn hooks_only_toml(path: &Path) -> bool {
    let Some(document) =
        small_text(path).and_then(|text| text.parse::<toml_edit::DocumentMut>().ok())
    else {
        return false;
    };
    only_hook_keys(document.iter().map(|(key, _)| key))
}

fn only_hook_keys<'a>(keys: impl Iterator<Item = &'a str>) -> bool {
    const KEYS: [&str; 4] = ["hooks", "plugin", "plugins", "$schema"];
    let mut keys = keys.peekable();
    keys.peek().is_some() && keys.all(|k| KEYS.contains(&k))
}

/// 自己只剩空白或 `{}`、旁边的 `<名>.bak` 也只有 hooks 一类的键：别的工具撤掉自己写的 hooks 时
/// 留了备份，把原本没有的配置改回了空（Orca 撤 Kimi Code 的 hooks 后的 `config.toml`）。
/// 没有备份、或备份里有别的设置的空配置，仍算 agent 自己的
fn emptied_beside_backup(path: &Path, name: &str) -> bool {
    hooks_only(&path.with_file_name(format!("{name}.bak")), name)
        && small_text(path).is_some_and(|text| {
            let text = text.trim();
            text.is_empty()
                || serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(text)
                    .is_ok_and(|map| map.is_empty())
        })
}

/// 256 KiB 以内的文本文件原文；更大的不像配置，不读
fn small_text(path: &Path) -> Option<String> {
    let small = std::fs::metadata(path).is_ok_and(|m| m.len() <= 256 * 1024);
    small.then(|| std::fs::read_to_string(path).ok()).flatten()
}

/// 项目目录里是否有任一 harness 的项目级 skill 目录。
/// 只认以 `.` 开头的 project_dir：裸 `skills`（OpenClaw）太常见，不足以判定是项目
pub fn has_project_skill_dir(project: &Path, harnesses: &[Harness]) -> bool {
    project.join(".agents").join("skills").is_dir()
        || harnesses
            .iter()
            .filter_map(|h| h.project_dir.as_deref())
            .filter(|d| d.starts_with('.'))
            .any(|d| project.join(d).is_dir())
}

/// 项目里是否有任一 agent 的项目级 MCP 配置文件（位置取 MCP agent 表，`mcp::project_config_files`）。
/// 判断文件是否存在，跟随软链
pub fn has_project_mcp_config(project: &Path) -> bool {
    crate::mcp::project_config_files().any(|rel| project.join(rel).is_file())
}

/// 自动检测时排除的临时目录。主目录本身就在其中时（隔离测试主目录、测试的临时树）不算：
/// 那里的「电脑」整个都在临时目录里
const TEMP_ROOTS: [&str; 4] = [
    "/tmp",
    "/private/tmp",
    "/var/folders",
    "/private/var/folders",
];

/// 是不是临时目录里的文件夹（主目录也在那个临时目录里时不算）
fn in_temp_dir(home: &Path, path: &Path) -> bool {
    TEMP_ROOTS
        .iter()
        .map(Path::new)
        .any(|root| path.starts_with(root) && !home.starts_with(root))
}

/// 主目录之下、路径里有以 `.` 开头的一段：`~/.claude`、`<项目>/.claude/worktrees/…` 是工具的文件夹，不是项目
fn under_dot_dir(home: &Path, path: &Path) -> bool {
    path.strip_prefix(home).is_ok_and(|rest| {
        rest.components().any(|c| {
            matches!(c, Component::Normal(name) if name.to_str().is_some_and(|n| n.starts_with('.')))
        })
    })
}

/// Claude Code、Codex 记录过的一个项目算哪一档
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Detected {
    /// 自动勾上：有 skill 文件夹、项目级 MCP 配置，或是 git 仓库根目录
    Auto,
    /// 没勾的待选：列在「不显示的 N 个」里，不进筛选行
    Pending,
    /// 不列：worktree、工具的隐藏文件夹、临时目录等
    Excluded,
}

/// 按 #632 的条件给一个记录过的项目分档。`home` 与 `real` 都是真实路径；`p` 是记录的写法
fn classify(home: &Path, p: &Path, real: &Path, harnesses: &[Harness]) -> Detected {
    if real == home || real.parent().is_none() {
        return Detected::Excluded;
    }
    // 记录的写法和解析后的真实路径都要过这几关：`~/.tool` 可能是指向别处的软链
    if [p, real]
        .iter()
        .any(|x| under_dot_dir(home, x) || in_temp_dir(home, x))
    {
        return Detected::Excluded;
    }
    let git = entry_kind(&real.join(".git"));
    if git == EntryKind::File {
        // `.git` 是文件：git worktree（子模块也是）
        return Detected::Excluded;
    }
    if git == EntryKind::Dir || has_project_skill_dir(p, harnesses) || has_project_mcp_config(p) {
        Detected::Auto
    } else {
        Detected::Pending
    }
}

/// 自动检测的结果：两组都按 `real_path` 去重（留先读到的写法，Claude Code 在前）后按路径排序
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DetectedProjects {
    /// 默认勾上的
    pub auto: Vec<PathBuf>,
    /// 没勾的待选
    pub pending: Vec<PathBuf>,
}

/// 自动检测：Claude Code 与 Codex 记录的项目合并（spec 2026-10-05-skill-mcp-batch2「项目来源」），
/// 是绝对路径、仍存在的，按 [`classify`] 分成自动勾上的与没勾的待选（#632，取代原来的「含 skill 目录」去噪）。
/// 手动选的项目（`projects.json`）不在这里并入，见 `projects`
pub fn detect_projects(env: &Env, harnesses: &[Harness]) -> DetectedProjects {
    let home = real_path(&env.home).unwrap_or_else(|| env.home.clone());
    let mut seen = BTreeSet::new();
    let mut found = DetectedProjects::default();
    let recorded = claude_recorded_projects(&env.home)
        .into_iter()
        .chain(codex_recorded_projects(env))
        // 判断目标目录是否存在，要跟随软链
        .filter(|p| p.is_absolute() && p.is_dir());
    for p in recorded {
        // 记录的写法先按记录里的主目录写法比一次（主目录本身可能是软链）
        if under_dot_dir(&env.home, &p) {
            continue;
        }
        let Some(real) = real_path(&p) else {
            continue;
        };
        if seen.contains(&real) {
            continue;
        }
        match classify(&home, &p, &real, harnesses) {
            Detected::Auto => found.auto.push(p),
            Detected::Pending => found.pending.push(p),
            Detected::Excluded => continue,
        }
        seen.insert(real);
    }
    found.auto.sort();
    found.pending.sort();
    found
}

/// 自动勾上的项目（[`detect_projects`] 的 `auto`）
pub fn project_candidates(env: &Env, harnesses: &[Harness]) -> Vec<PathBuf> {
    detect_projects(env, harnesses).auto
}

/// 默认勾上的项目：自动勾上的（`project_candidates`）加手动选的（`projects.json`）。手动选的**不受自动检测的条件管**
/// ——空文件夹也是一格，好从零开始装——但仍要是绝对路径、此刻存在、不是主目录或根目录；不存在了就不列。
/// 按 `real_path` 去重：自动检测到的写法在前，手动的按加入先后；结果按路径排序。
/// 设置「生效范围」列的是这一份加上没勾的待选（`pending_projects`）；扫描与筛选行只用这一份里勾着的（`shown_projects`）
pub fn projects(env: &Env, harnesses: &[Harness], manual: &[PathBuf]) -> Vec<PathBuf> {
    projects_from(env, project_candidates(env, harnesses), manual)
}

/// 没勾的待选（[`detect_projects`] 的 `pending`），去掉手动选过的（按 `real_path` 认）：它们勾上过，默认勾着
pub fn pending_projects(env: &Env, harnesses: &[Harness], manual: &[PathBuf]) -> Vec<PathBuf> {
    let manual: Vec<PathBuf> = manual.iter().filter_map(|m| real_path(m)).collect();
    detect_projects(env, harnesses)
        .pending
        .into_iter()
        .filter(|p| real_path(p).is_none_or(|real| !manual.contains(&real)))
        .collect()
}

fn projects_from(env: &Env, auto: Vec<PathBuf>, manual: &[PathBuf]) -> Vec<PathBuf> {
    let home = real_path(&env.home).unwrap_or_else(|| env.home.clone());
    let mut seen: BTreeSet<PathBuf> = auto.iter().filter_map(|p| real_path(p)).collect();
    let mut found = auto;
    for p in manual {
        // 判断目标目录是否存在，要跟随软链
        if !(p.is_absolute() && p.is_dir()) {
            continue;
        }
        let Some(real) = real_path(p) else {
            continue;
        };
        if real == home || real.parent().is_none() || !seen.insert(real) {
            continue;
        }
        found.push(normalize(p));
    }
    found.sort();
    found
}

/// 去掉设置「生效范围」里取消勾的项目（`Settings.hidden_projects`），按 `real_path` 认同一处；
/// 记录里的文件夹已经不在的，什么都不去掉。一个都不勾时为空：筛选行只剩用户级
pub fn shown_projects(projects: Vec<PathBuf>, hidden: &[PathBuf]) -> Vec<PathBuf> {
    let is_hidden = hidden_test(hidden);
    projects.into_iter().filter(|p| !is_hidden(p)).collect()
}

/// 判断一个项目是否取消勾了：记录先解析一次真实路径，之后逐个比
fn hidden_test(hidden: &[PathBuf]) -> impl Fn(&Path) -> bool {
    let hidden: Vec<PathBuf> = hidden.iter().filter_map(|h| real_path(h)).collect();
    move |p| real_path(p).is_some_and(|real| hidden.contains(&real))
}

/// 设置「生效范围」里的一格项目（用户级那一格不在这里，它一直勾着）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectScope {
    /// 项目文件夹（与扫描结果里 `project:<路径>` 的路径同一个写法）；停上去的提示框给它
    pub path: PathBuf,
    /// 格子上的名字：文件夹名
    pub name: String,
    /// 勾着没有：勾着的才出现在筛选行与「切换项目…」浮层里
    pub shown: bool,
}

/// 「生效范围」一节的全部项目格：默认勾上的（`projects`）与没勾的待选（`pending_projects`）合在一起按路径排序。
/// 待选的一直没勾；默认勾上的进了 `hidden` 才没勾
pub fn project_scopes(
    projects: Vec<PathBuf>,
    pending: Vec<PathBuf>,
    hidden: &[PathBuf],
) -> Vec<ProjectScope> {
    let is_hidden = hidden_test(hidden);
    let mut cells: Vec<ProjectScope> = projects
        .into_iter()
        .map(|path| ProjectScope {
            name: dir_name(&path),
            shown: !is_hidden(&path),
            path,
        })
        .chain(pending.into_iter().map(|path| ProjectScope {
            name: dir_name(&path),
            shown: false,
            path,
        }))
        .collect();
    cells.sort_by(|a, b| a.path.cmp(&b.path));
    cells
}

/// 两个写法是否同一处：规范化后相同，或都存在且解析到同一个真实路径
fn same_place(a: &Path, b: &Path) -> bool {
    normalize(a) == normalize(b) || crate::fs::same_real(a, b)
}

/// 设置「生效范围」里勾上 / 取消勾一个项目：取消勾记进 `hidden_projects`，同一处不重复记。记的是**真实路径**
/// （文件夹此刻不在时退回规范化后的写法）：经软链写法取消勾的，软链以后删了、改了，记录照样认得这个文件夹。
/// 勾上把指向同一处的记录都清掉。返回是否改动过
pub fn set_project_shown(settings: &mut Settings, path: &Path, shown: bool) -> bool {
    let hidden = &mut settings.hidden_projects;
    if shown {
        let before = hidden.len();
        hidden.retain(|h| !same_place(h, path));
        hidden.len() != before
    } else if hidden.iter().any(|h| same_place(h, path)) {
        false
    } else {
        hidden.push(real_path(path).unwrap_or_else(|| normalize(path)));
        true
    }
}

/// 「生效范围」里点一格之后要写回哪些：`manual` 是这一下记成手动选的那个写法（要写 `projects.json`、记加入时间），
/// `settings` 是 `hidden_projects` 有没有变
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Toggled {
    pub manual: Option<PathBuf>,
    pub settings: bool,
}

/// 设置「生效范围」里勾上 / 取消勾一格（#632）。没勾的待选（`pending_projects`）勾上时记成手动选的
/// （同 `+ 项目`：记进 `manual`，清掉取消勾的记录）——之后它就默认勾着，不再看自动检测的条件；其余照 [`set_project_shown`]
pub fn toggle_project(
    env: &Env,
    harnesses: &[Harness],
    manual: &mut Vec<PathBuf>,
    settings: &mut Settings,
    path: &Path,
    shown: bool,
) -> Toggled {
    let pending = shown
        && pending_projects(env, harnesses, manual)
            .iter()
            .any(|p| same_place(p, path));
    let before = settings.hidden_projects.clone();
    let added = if pending {
        add_manual_project(env, manual, settings, path).ok()
    } else {
        None
    };
    if added.is_none() {
        set_project_shown(settings, path, shown);
    }
    Toggled {
        manual: added,
        settings: settings.hidden_projects != before,
    }
}

/// #632 放宽自动检测后的一次性基线：升级后第一次扫描时，新条件下自动勾上、旧条件（含 skill 目录）下不出现的项目
/// 先记进 `hidden_projects`（折进「不显示的 N 个」），免得一升级筛选行冒出一排；从那以后新出现的才自动勾上。
/// 手动选过的不动。新装的（`Settings::default()`）标记本来就是做过。返回是否改动过（标记也算）
pub fn baseline_widened_detection(
    env: &Env,
    harnesses: &[Harness],
    manual: &[PathBuf],
    settings: &mut Settings,
) -> bool {
    if settings.project_detection_widened {
        return false;
    }
    settings.project_detection_widened = true;
    let manual: Vec<PathBuf> = manual.iter().filter_map(|m| real_path(m)).collect();
    for p in project_candidates(env, harnesses) {
        let picked = real_path(&p).is_some_and(|real| manual.contains(&real));
        if !picked && !has_project_skill_dir(&p, harnesses) {
            set_project_shown(settings, &p, false);
        }
    }
    true
}

/// 手动选的文件夹当不了项目的原因（给用户看的一句）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManualProjectError {
    /// 不是一个此刻存在的文件夹（或不是绝对路径）
    NotFolder,
    /// 主目录或根目录：里面是整台电脑的配置，不是一个项目
    Home,
}

impl std::fmt::Display for ManualProjectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&match self {
            ManualProjectError::NotFolder => crate::t!("settings.scope.notFolder"),
            ManualProjectError::Home => crate::t!("settings.scope.isHome"),
        })
    }
}

impl std::error::Error for ManualProjectError {}

/// 手动加一个项目（`+ 项目` / 应用菜单「添加项目…」）：选的文件夹就是一格，默认勾上——记进 `manual`
/// （`projects.json`；同一处已记过就不重复记），并清掉它在「生效范围」里取消勾的记录（自动检测到、
/// 先前取消勾过的也算重新选上）。返回记下的写法（规范化后）
pub fn add_manual_project(
    env: &Env,
    manual: &mut Vec<PathBuf>,
    settings: &mut Settings,
    path: &Path,
) -> Result<PathBuf, ManualProjectError> {
    if !(path.is_absolute() && path.is_dir()) {
        return Err(ManualProjectError::NotFolder);
    }
    let real = real_path(path).ok_or(ManualProjectError::NotFolder)?;
    let home = real_path(&env.home).unwrap_or_else(|| env.home.clone());
    if real == home || real.parent().is_none() {
        return Err(ManualProjectError::Home);
    }
    let path = normalize(path);
    if !manual.iter().any(|m| same_place(m, &path)) {
        manual.push(path.clone());
    }
    set_project_shown(settings, &path, true);
    Ok(path)
}

/// 项目列表（[`projects`]）里指向 `added` 这一处的那个写法：同一个文件夹先前已按另一种写法（软链）被检测到时，
/// 列表与域 key 用的是那个写法（#665「更多」浮层加好后据它切过去）；列表里没有就是 `added` 本身
pub fn listed_as(projects: &[PathBuf], added: &Path) -> PathBuf {
    projects
        .iter()
        .find(|p| same_place(p, added))
        .cloned()
        .unwrap_or_else(|| added.to_path_buf())
}

/// ~/.claude.json 的 projects 键。格式非公开约定，任何解析失败都视为空
pub(crate) fn claude_recorded_projects(home: &Path) -> Vec<PathBuf> {
    let Ok(text) = std::fs::read_to_string(home.join(".claude.json")) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    value
        .get("projects")
        .and_then(|p| p.as_object())
        .map(|o| o.keys().map(PathBuf::from).collect())
        .unwrap_or_default()
}

/// Codex 设置文件（`$CODEX_HOME/config.toml`，未设置时 `~/.codex/config.toml`）里
/// `[projects."路径"]` 里 `trust_level = "trusted"` 的那些键：在 Codex 里信任过的项目。
/// `untrusted` 是用户明确拒绝过的，没有 `trust_level` 的也不算。
/// 只读值不写；文件不存在或解析失败都视为空
fn codex_recorded_projects(env: &Env) -> Vec<PathBuf> {
    let candidates = [
        "$CODEX_HOME/config.toml".to_string(),
        "~/.codex/config.toml".to_string(),
    ];
    let Some(file) = resolve_template(&candidates, env) else {
        return Vec::new();
    };
    let Ok(text) = std::fs::read_to_string(file) else {
        return Vec::new();
    };
    let Ok(document) = text.parse::<toml_edit::DocumentMut>() else {
        return Vec::new();
    };
    document
        .get("projects")
        .and_then(|p| p.as_table_like())
        .map(|t| {
            t.iter()
                .filter(|(_, entry)| {
                    entry
                        .as_table_like()
                        .and_then(|e| e.get("trust_level"))
                        .and_then(|level| level.as_str())
                        == Some("trusted")
                })
                .map(|(key, _)| PathBuf::from(key))
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTree;
    use std::collections::HashMap;

    fn env(home: &Path, vars: &[(&str, &str)]) -> Env {
        Env {
            apps: Vec::new(),
            home: home.to_path_buf(),
            vars: vars
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<HashMap<_, _>>(),
        }
    }
    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }
    /// 目录已存在的那批目标（表格的列）
    fn existing(ts: Vec<Target>) -> Vec<Target> {
        ts.into_iter().filter(|t| t.exists).collect()
    }

    #[test]
    fn resolve_template_handles_tilde_vars_and_fallback_order() {
        let e = env(
            Path::new("/home/u"),
            &[("CODEX_HOME", "/opt/codex"), ("EMPTY", "  ")],
        );
        assert_eq!(
            resolve_template(&s(&["~/.claude/skills"]), &e),
            Some(PathBuf::from("/home/u/.claude/skills"))
        );
        assert_eq!(
            resolve_template(&s(&["$CODEX_HOME/skills", "~/.codex/skills"]), &e),
            Some(PathBuf::from("/opt/codex/skills"))
        );
        assert_eq!(
            resolve_template(&s(&["$MISSING/x", "$EMPTY/x", "~/.config/x"]), &e),
            Some(PathBuf::from("/home/u/.config/x"))
        );
        assert_eq!(
            resolve_template(&s(&["$CODEX_HOME"]), &e),
            Some(PathBuf::from("/opt/codex"))
        );
        assert_eq!(resolve_template(&s(&["$MISSING"]), &e), None);
    }

    #[test]
    fn table_loads_and_claude_config_dir_overrides() {
        let e = env(Path::new("/home/u"), &[]);
        let all = all_harnesses(&e);
        // 表的条数
        assert!(all.len() >= 40);
        let claude = all.iter().find(|h| h.id == "claude-code").unwrap();
        assert_eq!(
            claude.global_dir,
            Some(PathBuf::from("/home/u/.claude/skills"))
        );
        assert_eq!(claude.project_dir.as_deref(), Some(".claude/skills"));
        assert!(!claude.universal);
        assert!(all.iter().find(|h| h.id == "codex").unwrap().universal);
        let e2 = env(
            Path::new("/home/u"),
            &[("CLAUDE_CONFIG_DIR", "/cfg/claude")],
        );
        let claude2 = all_harnesses(&e2)
            .into_iter()
            .find(|h| h.id == "claude-code")
            .unwrap();
        assert_eq!(
            claude2.global_dir,
            Some(PathBuf::from("/cfg/claude/skills"))
        );
    }

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn shown(installed: &[String], settings: &Settings) -> Vec<String> {
        installed
            .iter()
            .filter(|id| !settings.disabled_harnesses.contains(id))
            .cloned()
            .collect()
    }

    #[test]
    fn new_user_shows_first_five_installed_in_table_order() {
        let installed = ids(&[
            "claude-code",
            "codex",
            "cursor",
            "cline",
            "gemini-cli",
            "amp",
            "goose",
        ]);
        let mut settings = Settings::default();
        assert!(reconcile_shown(&installed, &mut settings));
        assert_eq!(
            shown(&installed, &settings),
            ids(&["claude-code", "codex", "cursor", "cline", "gemini-cli"])
        );
        assert_eq!(settings.disabled_harnesses, ids(&["amp", "goose"]));
        assert_eq!(settings.known_installed, installed);
        // 再整理一次不动
        assert!(!reconcile_shown(&installed, &mut settings));
    }

    #[test]
    fn old_data_over_five_keeps_first_five_and_hides_the_rest() {
        // 升级上来：没有 known_installed，已显示 7 个，其中 codex 早被用户关掉
        let installed = ids(&[
            "claude-code",
            "codex",
            "cursor",
            "cline",
            "gemini-cli",
            "github-copilot",
            "amp",
            "goose",
        ]);
        let mut settings = Settings {
            disabled_harnesses: ids(&["codex"]),
            ..Default::default()
        };
        assert!(reconcile_shown(&installed, &mut settings));
        assert_eq!(
            shown(&installed, &settings),
            ids(&[
                "claude-code",
                "cursor",
                "cline",
                "gemini-cli",
                "github-copilot"
            ])
        );
        assert_eq!(settings.disabled_harnesses, ids(&["codex", "amp", "goose"]));
    }

    #[test]
    fn old_data_within_five_is_left_alone() {
        let installed = ids(&["claude-code", "codex", "cursor", "cline", "amp"]);
        let mut settings = Settings {
            disabled_harnesses: ids(&["cline"]),
            shown_limit: MAX_SHOWN,
            ..Default::default()
        };
        reconcile_shown(&installed, &mut settings);
        assert_eq!(
            shown(&installed, &settings),
            ids(&["claude-code", "codex", "cursor", "amp"])
        );
        assert_eq!(settings.disabled_harnesses, ids(&["cline"]));
    }

    #[test]
    fn newly_installed_appears_only_while_under_five() {
        let mut settings = Settings::default();
        let four = ids(&["claude-code", "codex", "cline", "goose"]);
        reconcile_shown(&four, &mut settings);
        // 不满 5 个：新装的 cursor 自动出现
        let five = ids(&["claude-code", "codex", "cursor", "cline", "goose"]);
        assert!(reconcile_shown(&five, &mut settings));
        assert_eq!(shown(&five, &settings), five);
        // 已满：新装的 amp 排在表的前面也不挤掉已显示的，记进不显示名单
        let six = ids(&["claude-code", "codex", "cursor", "amp", "cline", "goose"]);
        assert!(reconcile_shown(&six, &mut settings));
        assert_eq!(shown(&six, &settings), five);
        assert_eq!(settings.disabled_harnesses, ids(&["amp"]));
    }

    #[test]
    fn uninstalled_then_reinstalled_counts_as_new() {
        let mut settings = Settings::default();
        let five = ids(&["claude-code", "codex", "cursor", "cline", "goose"]);
        reconcile_shown(&five, &mut settings);
        // 卸掉 cursor：不再算已知
        let four = ids(&["claude-code", "codex", "cline", "goose"]);
        reconcile_shown(&four, &mut settings);
        assert_eq!(settings.known_installed, four);
        // 这期间用户勾上了 gemini-cli，满 5 个
        let with_gemini = ids(&["claude-code", "codex", "cline", "gemini-cli", "goose"]);
        reconcile_shown(&with_gemini, &mut settings);
        // cursor 重装：已满，不自动出现
        let all = ids(&[
            "claude-code",
            "codex",
            "cursor",
            "cline",
            "gemini-cli",
            "goose",
        ]);
        reconcile_shown(&all, &mut settings);
        assert_eq!(shown(&all, &settings), with_gemini);
    }

    /// 2026-10-07：不显示名单只对已安装的有意义。早先误判成已安装、因超上限被记进名单的
    /// （Orca 写的 hooks，#173 已修），判回未安装后要清出名单，不留「装上后也不显示」
    #[test]
    fn uninstalled_ids_are_cleared_from_the_hidden_list() {
        let installed = ids(&["claude-code", "codex", "cursor", "cline", "goose", "amp"]);
        let mut settings = Settings::default();
        reconcile_shown(&installed, &mut settings);
        assert_eq!(settings.disabled_harnesses, ids(&["amp"]));
        // 误判纠正：amp 其实没装
        let real = ids(&["claude-code", "codex", "cursor", "cline", "goose"]);
        assert!(reconcile_shown(&real, &mut settings));
        assert!(settings.disabled_harnesses.is_empty());
        assert!(!reconcile_shown(&real, &mut settings));
    }

    /// #468 上限由 4 放到 5：升级前显示的正好是 4 个（被旧上限挡住），升级后第一次整理时按表的先后把不显示名单里
    /// 第一个已安装的补上，只补 1 个；记下上限，之后用户再取消勾，照用户的
    #[test]
    fn raising_the_cap_fills_four_up_to_five_once() {
        let installed = ids(&["claude-code", "codex", "cursor", "cline", "amp", "goose"]);
        let mut settings = Settings {
            disabled_harnesses: ids(&["goose", "cursor"]),
            known_installed: installed.clone(),
            ..Default::default()
        };
        assert_eq!(settings.shown_limit, 0);
        assert!(reconcile_shown(&installed, &mut settings));
        assert_eq!(
            shown(&installed, &settings),
            ids(&["claude-code", "codex", "cursor", "cline", "amp"])
        );
        assert_eq!(settings.disabled_harnesses, ids(&["goose"]));
        assert_eq!(settings.shown_limit, MAX_SHOWN);
        // 之后用户取消勾 amp：不再补
        set_shown(&installed, &mut settings, "amp", false).unwrap();
        assert!(!reconcile_shown(&installed, &mut settings));
        assert_eq!(settings.disabled_harnesses, ids(&["goose", "amp"]));
        // 这次又新装了一个、占了多出来的名额：不再补
        let more = ids(&[
            "claude-code",
            "codex",
            "cursor",
            "cline",
            "amp",
            "goose",
            "kiro-cli",
        ]);
        let mut taken = Settings {
            disabled_harnesses: ids(&["goose", "cursor", "amp"]),
            known_installed: installed.clone(),
            ..Default::default()
        };
        reconcile_shown(&more, &mut taken);
        assert_eq!(taken.disabled_harnesses, ids(&["goose", "cursor", "amp"]));
    }

    /// 升级前显示不到 4 个：至少有一个是用户自己关掉的，不补，只记下上限
    #[test]
    fn raising_the_cap_leaves_three_alone() {
        let installed = ids(&["claude-code", "codex", "cursor", "cline", "amp"]);
        let mut settings = Settings {
            disabled_harnesses: ids(&["cursor", "amp"]),
            known_installed: installed.clone(),
            ..Default::default()
        };
        assert!(reconcile_shown(&installed, &mut settings));
        assert_eq!(settings.disabled_harnesses, ids(&["cursor", "amp"]));
        assert_eq!(settings.shown_limit, MAX_SHOWN);
    }

    /// #468 Trae CN 并进 Trae 品牌：两家原来各记一条。有一家原来显示着，合并后就显示；两家都不显示才不显示；
    /// 只有一家装过时照那一家
    #[test]
    fn merged_brand_is_shown_if_either_product_was() {
        let case = |known: &[&str], disabled: &[&str]| {
            let mut settings = Settings {
                known_installed: ids(known),
                disabled_harnesses: ids(disabled),
                ..Default::default()
            };
            assert!(migrate_merged_brands(&mut settings));
            assert!(!migrate_merged_brands(&mut settings), "再迁一次不动");
            (settings.known_installed, settings.disabled_harnesses)
        };
        // 国际版不显示、CN 显示：显示
        assert_eq!(
            case(&["codex", "trae", "trae-cn"], &["trae"]),
            (ids(&["codex", "trae"]), vec![])
        );
        // CN 不显示、国际版显示：显示
        assert_eq!(
            case(&["trae", "trae-cn", "goose"], &["trae-cn", "goose"]),
            (ids(&["trae", "goose"]), ids(&["goose"]))
        );
        // 两家都不显示：不显示
        assert_eq!(
            case(&["trae", "trae-cn"], &["trae", "trae-cn"]),
            (ids(&["trae"]), ids(&["trae"]))
        );
        // 只装过 CN、它不显示：不显示（国际版不在任何名单里）
        assert_eq!(
            case(&["trae-cn"], &["trae-cn"]),
            (ids(&["trae"]), ids(&["trae"]))
        );
        // 只装过 CN、它显示着：显示
        assert_eq!(
            case(&["codex", "trae-cn"], &[]),
            (ids(&["codex", "trae"]), vec![])
        );
        // 旧文件没有已安装名单：两家都在不显示名单里才不显示
        assert_eq!(case(&[], &["trae-cn"]), (vec![], vec![]));
        assert_eq!(case(&[], &["trae", "trae-cn"]), (vec![], ids(&["trae"])));
        // 没有 CN 的老数据不动
        let mut untouched = Settings {
            known_installed: ids(&["trae"]),
            disabled_harnesses: ids(&["trae"]),
            ..Default::default()
        };
        assert!(!migrate_merged_brands(&mut untouched));
        assert_eq!(untouched.disabled_harnesses, ids(&["trae"]));
    }

    /// #487：自动加到规则里的 `kimi-cli`（原来两个产品合成的那一列）：只装了桌面版迁成 `kimi-desktop`，两个都装了
    /// 拆成两个目标，只装了 Kimi Code 不动；连同排除名单与 baseline；项目里的 `…::kimi-cli` 不动；只做一次
    #[test]
    fn auto_link_rules_follow_kimi_desktop_when_only_it_is_installed() {
        use crate::models::AutoLink;
        let names = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<BTreeSet<_>>();
        let p = "project:/u/app";
        let fresh = || Settings {
            auto_links: vec![AutoLink {
                source: PathBuf::from("/u/.claude/skills"),
                targets: vec!["kimi-cli".into(), format!("{p}::kimi-cli"), "codex".into()],
                target_excluded: [("kimi-cli".to_string(), names(&["a"]))]
                    .into_iter()
                    .collect(),
                baseline: Some(names(&["x"])),
                target_baselines: [("kimi-cli".to_string(), names(&["y"]))]
                    .into_iter()
                    .collect(),
                last_auto: Default::default(),
                off: BTreeSet::new(),
            }],
            ..Default::default()
        };
        let only_desktop = s(&["claude-code", "kimi-desktop"]);
        let mut settings = fresh();
        assert!(migrate_kimi_columns(&mut settings, &only_desktop));
        let rule = &settings.auto_links[0];
        assert_eq!(
            rule.targets,
            vec![
                "kimi-desktop".to_string(),
                format!("{p}::kimi-cli"),
                "codex".to_string()
            ]
        );
        assert_eq!(
            rule.target_excluded,
            [("kimi-desktop".to_string(), names(&["a"]))]
                .into_iter()
                .collect()
        );
        assert_eq!(
            rule.target_baselines,
            [("kimi-desktop".to_string(), names(&["y"]))]
                .into_iter()
                .collect()
        );
        // 只做一次：之后 Kimi Code 那一列的规则不会再被搬走
        settings.auto_links[0].targets.push("kimi-cli".into());
        assert!(!migrate_kimi_columns(&mut settings, &only_desktop));
        assert!(settings.auto_links[0]
            .targets
            .contains(&"kimi-cli".to_string()));
        // 两个都装了：拆成两个目标，排除名单与 baseline 各一份
        let mut both = fresh();
        assert!(migrate_kimi_columns(
            &mut both,
            &s(&["kimi-cli", "kimi-desktop"])
        ));
        let rule = &both.auto_links[0];
        assert_eq!(
            rule.targets,
            vec![
                "kimi-cli".to_string(),
                "kimi-desktop".to_string(),
                format!("{p}::kimi-cli"),
                "codex".to_string()
            ]
        );
        assert_eq!(
            rule.target_excluded,
            [
                ("kimi-cli".to_string(), names(&["a"])),
                ("kimi-desktop".to_string(), names(&["a"]))
            ]
            .into_iter()
            .collect()
        );
        assert_eq!(
            rule.target_baselines.get("kimi-desktop"),
            Some(&names(&["y"]))
        );
        assert!(both.kimi_columns_split);
        // 只装了 Kimi Code：`kimi-cli` 就是它那一列，不动（照样记下做过了）
        let mut code = fresh();
        assert!(migrate_kimi_columns(&mut code, &s(&["kimi-cli"])));
        assert_eq!(code.auto_links, fresh().auto_links);
        assert!(code.kimi_columns_split);
    }

    /// #494 项目里 Trae、Trae CN 只有一列 `::trae`：自动同步规则里记的 `::trae:shared`（#468 之后）与 `::trae-cn`
    /// （#468 之前）、排除名单与各目标的 baseline 迁到它，不留孤儿；用户级的两列与别的 agent 不动；只做一次
    #[test]
    fn auto_link_targets_of_the_trae_project_columns_move_to_the_single_one() {
        use crate::models::AutoLink;
        let names = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<BTreeSet<_>>();
        let p = "project:/u/app";
        let mut settings = Settings {
            auto_links: vec![AutoLink {
                source: PathBuf::from("/u/.agents/skills"),
                targets: vec![
                    "trae".into(),
                    "trae-cn".into(),
                    format!("{p}::trae:shared"),
                    format!("{p}::trae-cn"),
                    format!("{p}::codex"),
                ],
                target_excluded: [
                    (format!("{p}::trae:shared"), names(&["a"])),
                    (format!("{p}::trae-cn"), names(&["b"])),
                ]
                .into_iter()
                .collect(),
                baseline: Some(names(&["x"])),
                target_baselines: [(format!("{p}::trae-cn"), names(&["y"]))]
                    .into_iter()
                    .collect(),
                last_auto: Default::default(),
                off: BTreeSet::new(),
            }],
            ..Default::default()
        };
        // 合品牌那一步不再碰规则里的目标 id
        let before = settings.auto_links.clone();
        migrate_merged_brands(&mut settings);
        assert_eq!(settings.auto_links, before);
        assert!(migrate_trae_columns(&mut settings));
        assert!(settings.trae_columns_merged);
        let rule = &settings.auto_links[0];
        let one = format!("{p}::trae");
        assert_eq!(
            rule.targets,
            vec![
                "trae".to_string(),
                "trae-cn".to_string(),
                one.clone(),
                format!("{p}::codex")
            ]
        );
        assert_eq!(
            rule.target_excluded,
            [(one.clone(), names(&["a", "b"]))].into_iter().collect()
        );
        assert_eq!(
            rule.target_baselines,
            [(one, names(&["y"]))].into_iter().collect()
        );
        let after = settings.clone();
        assert!(!migrate_trae_columns(&mut settings), "再迁一次不动");
        assert_eq!(settings.auto_links, after.auto_links);
    }

    #[test]
    fn unchecked_installed_agent_stays_hidden() {
        let installed = ids(&["claude-code", "codex", "cursor"]);
        let mut settings = Settings::default();
        reconcile_shown(&installed, &mut settings);
        set_shown(&installed, &mut settings, "codex", false).unwrap();
        assert!(!reconcile_shown(&installed, &mut settings));
        assert_eq!(settings.disabled_harnesses, ids(&["codex"]));
    }

    #[test]
    fn hand_edited_known_list_over_five_is_trimmed_in_table_order() {
        let installed = ids(&["claude-code", "codex", "cursor", "cline", "goose", "amp"]);
        let mut settings = Settings {
            known_installed: installed.clone(),
            ..Default::default()
        };
        assert!(reconcile_shown(&installed, &mut settings));
        assert_eq!(shown(&installed, &settings).len(), MAX_SHOWN);
        assert_eq!(settings.disabled_harnesses, ids(&["amp"]));
    }

    #[test]
    fn set_shown_refuses_a_sixth_and_allows_after_unchecking_one() {
        let installed = ids(&["claude-code", "codex", "cursor", "cline", "goose", "amp"]);
        let mut settings = Settings::default();
        reconcile_shown(&installed, &mut settings);
        let before = settings.clone();
        let refused = set_shown(&installed, &mut settings, "amp", true);
        assert_eq!(refused, Err(ShownLimitReached));
        assert_eq!(
            refused.unwrap_err().to_string(),
            "最多显示 5 个，先取消一个"
        );
        assert_eq!(settings, before);
        // 勾一个已显示的：不算加一个
        set_shown(&installed, &mut settings, "codex", true).unwrap();
        assert_eq!(settings, before);
        // 取消一个再勾
        set_shown(&installed, &mut settings, "codex", false).unwrap();
        set_shown(&installed, &mut settings, "amp", true).unwrap();
        assert_eq!(
            shown(&installed, &settings),
            ids(&["claude-code", "cursor", "cline", "goose", "amp"])
        );
    }

    /// 取消勾选后卸载、再装回：名单里已经没有它，按新装算——显示不满上限就出现
    #[test]
    fn hidden_then_uninstalled_then_reinstalled_appears_while_under_five() {
        let installed = ids(&["claude-code", "codex", "cursor"]);
        let mut settings = Settings::default();
        reconcile_shown(&installed, &mut settings);
        set_shown(&installed, &mut settings, "cursor", false).unwrap();
        let without = ids(&["claude-code", "codex"]);
        reconcile_shown(&without, &mut settings);
        assert!(settings.disabled_harnesses.is_empty());
        reconcile_shown(&installed, &mut settings);
        assert_eq!(shown(&installed, &settings), installed);
    }

    #[test]
    fn enabled_filters_disabled_ids_keeping_order() {
        let e = env(Path::new("/home/u"), &[]);
        let all = all_harnesses(&e);
        let pick = |id: &str| all.iter().find(|h| h.id == id).unwrap().clone();
        let installed = vec![pick("claude-code"), pick("codex"), pick("cursor")];
        let settings = Settings {
            disabled_harnesses: vec!["codex".into()],
            ..Default::default()
        };
        let ids: Vec<String> = enabled(installed.clone(), &settings)
            .into_iter()
            .map(|h| h.id)
            .collect();
        assert_eq!(ids, vec!["claude-code".to_string(), "cursor".to_string()]);
        // 名单记的是品牌（#251）：不显示 Claude＝Claude Code 也不显示
        let settings = Settings {
            disabled_harnesses: vec!["claude".into()],
            ..Default::default()
        };
        assert_eq!(
            id_list(enabled(installed, &settings)),
            s(&["codex", "cursor"])
        );
    }

    /// #251：名单与名额按品牌算——Claude Code、Claude Desktop、Kimi Code、Kimi 桌面版都装了也只占两个名额；
    /// 新装的品牌在已满 5 个时不挤掉已勾的
    #[cfg(target_os = "macos")]
    #[test]
    fn shown_list_counts_brands_not_products() {
        let t = TempTree::new();
        let home = t.root();
        install(
            &t,
            &[
                ".claude",
                DESKTOP_DIR,
                ".codex",
                ".kimi-code",
                ".cursor",
                ".gemini",
            ],
        );
        let e = Env {
            apps: vec![t.dir("Applications")],
            ..env(&home, &[])
        };
        put_app(&t, "Kimi.app", "com.moonshot.kimichat");
        let brands = installed_brands(&e);
        assert_eq!(
            brands,
            s(&["claude", "codex", "cursor", "gemini-cli", "kimi"])
        );
        let mut settings = Settings::default();
        reconcile_shown(&brands, &mut settings);
        assert!(settings.disabled_harnesses.is_empty());
        // 5 个品牌、7 个产品，SKILLS 页的列来自其中有 skill 目录的 6 个
        assert_eq!(
            id_list(enabled(installed(&e), &settings)),
            s(&[
                "claude-code",
                "codex",
                "cursor",
                "gemini-cli",
                "kimi-cli",
                "kimi-desktop"
            ])
        );
        // 新装 WorkBuddy：已满 5 个，不自动出现
        put_app(&t, "WorkBuddy.app", "com.workbuddy.workbuddy");
        let brands = installed_brands(&e);
        reconcile_shown(&brands, &mut settings);
        assert_eq!(settings.disabled_harnesses, s(&["workbuddy"]));
        assert_eq!(
            set_shown(&brands, &mut settings, "workbuddy", true),
            Err(ShownLimitReached)
        );
        set_shown(&brands, &mut settings, "kimi", false).unwrap();
        set_shown(&brands, &mut settings, "workbuddy", true).unwrap();
        assert_eq!(
            id_list(enabled(installed(&e), &settings)),
            s(&["claude-code", "codex", "cursor", "gemini-cli", "workbuddy"])
        );
    }

    #[test]
    fn installed_filters_by_detect_dir() {
        let t = TempTree::new();
        let home = t.root();
        let claude = t.dir(".claude");
        t.file(&claude, "settings.json");
        let codex = t.dir(".codex/skills");
        t.file(codex.parent().unwrap(), "config.toml");
        let e = env(&home, &[]);
        let ids: Vec<String> = installed(&e).into_iter().map(|h| h.id).collect();
        assert!(ids.contains(&"claude-code".to_string()));
        assert!(ids.contains(&"codex".to_string()));
        assert!(!ids.contains(&"cursor".to_string()));
    }

    #[test]
    fn installed_ignores_config_dirs_that_only_hold_the_skills_path() {
        let t = TempTree::new();
        let home = t.root();
        t.dir(".kiro/skills"); // 只有 skills，npx 留下的空壳 → 未安装
        t.dir(".pi/agent/skills"); // 只有通往 skills 的路径 → 未安装
        t.dir(".cursor/skills");
        t.file(&home.join(".cursor"), "argv.json"); // agent 自己的文件 → 已安装
        t.dir(".codex/skills");
        t.file(&home.join(".codex"), "config.toml");
        t.dir(".claude"); // 空目录（用户刚装、还没 skills）→ 未安装
        let e = env(&home, &[]);
        let ids: Vec<String> = installed(&e).into_iter().map(|h| h.id).collect();
        assert!(ids.contains(&"cursor".to_string()));
        assert!(ids.contains(&"codex".to_string()));
        assert!(!ids.contains(&"kiro-cli".to_string()));
        assert!(!ids.contains(&"pi".to_string()));
        assert!(!ids.contains(&"claude-code".to_string()));
    }

    /// Orca 一类工具给没装的 agent 也写 hooks / plugins（2026-10-06 真机：9 个里 7 个是这样来的）
    #[test]
    fn installed_ignores_hooks_and_plugins_written_by_other_tools() {
        let t = TempTree::new();
        let home = t.root();
        let write = |rel: &str, text: &str| {
            let p = home.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        };
        let hooks = r#"{"hooks":{"stop":[]}}"#;
        write(".cursor/hooks.json", hooks);
        write(".cursor/hooks.json.bak", hooks);
        t.dir(".cursor/skills");
        write(".factory/settings.json", hooks);
        write(".factory/settings.json.bak", hooks);
        write(".gemini/config/hooks.json", hooks);
        write(".gemini/settings.json", hooks);
        write(".copilot/hooks/orca.json", hooks);
        write(".config/amp/plugins/status.ts", "x");
        write(".config/opencode/plugins/status.js", "x");
        write(
            ".config/opencode/tui.json",
            r#"{"plugin":["file:///x/tui.js"]}"#,
        );
        // 真装过的：agent 自己的配置里除了 hooks 还有别的、或有自己的文件
        write(".commandcode/settings.json", r#"{"hooks":{},"model":"m"}"#);
        write(".kiro/settings/cli.json", "{}");
        let e = env(&home, &[]);
        let ids: Vec<String> = installed(&e).into_iter().map(|h| h.id).collect();
        assert_eq!(ids, s(&["command-code", "kiro-cli"]));
    }

    /// Orca 给 Kimi Code 写的是 TOML 的 `[[hooks]]`；撤掉时留下 `.bak`、把原文件改回空
    /// （2026-10-07 真机：`~/.kimi-code` 只有 0 字节的 `config.toml` 与 `config.toml.bak`）
    #[test]
    fn installed_ignores_toml_hooks_and_files_emptied_beside_a_backup() {
        let t = TempTree::new();
        let home = t.root();
        let write = |rel: &str, text: &str| {
            let p = home.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        };
        let hooks = "[[hooks]]\nevent = \"Stop\"\ncommand = \"orca-hook\"\n";
        write(".kimi-code/config.toml", "");
        write(".kimi-code/config.toml.bak", hooks);
        write(".kimi/config.toml", hooks);
        write(".factory/settings.json", "{}\n");
        write(".factory/settings.json.bak", r#"{"hooks":{"stop":[]}}"#);
        let e = env(&home, &[]);
        assert_eq!(installed_ids(&e), Vec::<String>::new());

        // 真装过的：TOML 里除了 hooks 还有自己的设置；空配置旁边没有备份；备份里有 agent 自己的设置。
        // 老 Kimi CLI 的 `~/.kimi` 不再认（#487），只看 `~/.kimi-code`
        write(
            ".kimi-code/config.toml",
            &format!("default_model = \"k2\"\n{hooks}"),
        );
        write(".kimi/config.toml", "default_model = \"k2\"\n");
        write(".kiro/settings/cli.json", "{}");
        write(".qwen/settings.json", "");
        write(".continue/config.json", "{}");
        write(".continue/config.json.bak", r#"{"models":[]}"#);
        assert_eq!(
            installed_ids(&e),
            s(&["kimi-cli", "continue", "kiro-cli", "qwen-code"])
        );
    }

    fn installed_ids(e: &Env) -> Vec<String> {
        installed(e).into_iter().map(|h| h.id).collect()
    }

    /// 改过目录的 agent（2026-10-06 核对）：列落在新目录上，项目级跟着走
    #[test]
    fn moved_agents_resolve_to_their_current_dirs() {
        let home = Path::new("/home/u");
        let all = all_harnesses(&env(home, &[]));
        let get = |id: &str| all.iter().find(|h| h.id == id).unwrap().clone();
        // Antigravity 官方文档：全局 ~/.gemini/config/skills，项目 .agents/skills
        let ag = get("antigravity");
        assert_eq!(ag.global_dir, Some(home.join(".gemini/config/skills")));
        assert_eq!(ag.project_dir.as_deref(), Some(".agents/skills"));
        assert!(ag.universal);
        // Zencoder 文档：读 ~/.agents/skills，直接读通用仓库
        let zen = get("zencoder");
        assert_eq!(zen.global_dir, Some(home.join(".agents/skills")));
        assert_eq!(zen.project_dir.as_deref(), Some(".agents/skills"));
        assert!(zen.universal);
        // Kimi Code（#487，kimi.com 官方文档）：自己的是 $KIMI_CODE_HOME/skills（默认 ~/.kimi-code/skills），也读通用仓库
        let kimi = get("kimi-cli");
        assert_eq!(kimi.global_dir, Some(home.join(".kimi-code/skills")));
        assert_eq!(kimi.project_dir.as_deref(), Some(".kimi-code/skills"));
        assert!(kimi.universal);
        // Mux 改名 Xum：项目元数据以 .xum 为准，.mux 只是读的兜底
        assert_eq!(get("mux").project_dir.as_deref(), Some(".xum/skills"));
        let rooted = all_harnesses(&env(home, &[("XUM_ROOT", "/x"), ("MUX_ROOT", "/m")]));
        let mux = rooted.iter().find(|h| h.id == "mux").unwrap();
        assert_eq!(mux.global_dir, Some(PathBuf::from("/x/skills")));
    }

    /// Xum 启动时把 ~/.mux 搬到 ~/.xum、原处留软链（新装也建）；没升级的老 Mux 只有 ~/.mux。
    /// 全局列写 ~/.mux/skills，两种人都落在各自真正在用的目录，不会凭空建出 ~/.xum
    /// 让老 Mux 升级后把它当成主目录
    #[test]
    fn mux_dir_follows_the_xum_alias_and_old_installs_alike() {
        let t = TempTree::new();
        let home = t.root();
        let xum = t.dir(".xum/skills");
        t.file(&home.join(".xum"), "config.json");
        t.link(&home.join(".mux"), &home.join(".xum"));
        let e = env(&home, &[]);
        let mux = installed(&e).into_iter().find(|h| h.id == "mux");
        assert_eq!(mux.and_then(|h| h.global_dir), Some(xum));

        let t = TempTree::new();
        let home = t.root();
        t.dir(".mux");
        t.file(&home.join(".mux"), "config.json");
        let e = env(&home, &[]);
        let mux = installed(&e).into_iter().find(|h| h.id == "mux");
        assert_eq!(
            mux.and_then(|h| h.global_dir),
            Some(home.join(".mux/skills"))
        );
    }

    /// 探测目录任一个像装过就算：Kimi Code CLI 是 ~/.kimi-code（或 KIMI_CODE_HOME）；老 Python 版的 ~/.kimi
    /// 不再支持（#487 拍板：它读的 skill 文件夹不同，一列说不清两种）
    #[test]
    fn any_detect_candidate_counts_as_installed() {
        for (dir, expected) in [(".kimi-code", true), (".kimi", false)] {
            let t = TempTree::new();
            let home = t.root();
            t.file(&t.dir(dir), "config.toml");
            assert_eq!(
                installed_ids(&env(&home, &[])).contains(&"kimi-cli".to_string()),
                expected,
                "{dir}"
            );
        }
        // KIMI_CODE_HOME 指到别处也认
        let t = TempTree::new();
        let home = t.root();
        let custom = t.dir("elsewhere/kimi");
        t.file(&custom, "config.toml");
        let e = env(&home, &[("KIMI_CODE_HOME", custom.to_str().unwrap())]);
        assert!(installed_ids(&e).contains(&"kimi-cli".to_string()));
        // 都没有：未安装
        let t = TempTree::new();
        assert!(!installed_ids(&env(&t.root(), &[])).contains(&"kimi-cli".to_string()));
    }

    /// 只装 Kimi 桌面版的人没有 ~/.kimi-code：放应用的文件夹里有 Kimi.app（com.moonshot.kimichat）就是装了
    /// Kimi 桌面版（#251 起它自己一行，与 Kimi Code 同属 Kimi 品牌，品牌算已安装）；同名但 bundle id 不对的不算。
    /// 通用仓库 ~/.agents/skills 在不说明装了它
    #[test]
    fn kimi_desktop_app_counts_as_installed() {
        let t = TempTree::new();
        let home = t.root();
        t.skill(".agents/skills/pdf");
        let e = Env {
            apps: vec![t.dir("Applications")],
            ..env(&home, &[])
        };
        put_app(&t, "Kimi.app", "com.example.kimi");
        assert!(installed_brands(&e).is_empty());
        put_app(&t, "Kimi.app", "com.moonshot.kimichat");
        assert_eq!(installed_ids(&e), s(&["kimi-desktop"]));
        assert_eq!(installed_brands(&e), s(&["kimi"]));
    }

    /// 放应用的文件夹里装一个应用包（`Info.plist` 只写 bundle id）
    fn put_app(t: &TempTree, name: &str, bundle_id: &str) {
        let contents = t.dir(&format!("Applications/{name}/Contents"));
        std::fs::write(
            contents.join("Info.plist"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>{bundle_id}</string></dict></plist>"#
            ),
        )
        .unwrap();
    }

    /// #251 / #247：WorkBuddy 在能查应用包的系统（macOS）上只认应用包 com.workbuddy.workbuddy——卸载后留下的
    /// ~/.workbuddy 不算（不然模型页会继续往它的 models.json 写）；skill 写 ~/.workbuddy/skills，
    /// 项目里写 .workbuddy/skills（真机核对：不读 .codebuddy/skills、.agents/skills）
    #[test]
    fn workbuddy_is_found_by_its_app_or_data_dir() {
        let t = TempTree::new();
        let home = t.root();
        let e = Env {
            apps: vec![t.dir("Applications")],
            ..env(&home, &[])
        };
        t.dir(".workbuddy/skills/pdf");
        t.file(&t.dir(".workbuddy"), "settings.json");
        assert!(
            !installed_ids(&e).contains(&"workbuddy".to_string()),
            "macOS 上只有数据目录（卸载后的残留）不算"
        );
        put_app(&t, "WorkBuddy.app", "com.workbuddy.workbuddy");
        let wb = installed(&e)
            .into_iter()
            .find(|h| h.id == "workbuddy")
            .unwrap();
        assert_eq!(wb.display_name, "WorkBuddy");
        assert_eq!(wb.global_dir, Some(home.join(".workbuddy/skills")));
        assert_eq!(wb.project_dir.as_deref(), Some(".workbuddy/skills"));

        // 没有应用包（Windows、或应用不在 /Applications）：数据目录里有它自己写的文件也算
        let t = TempTree::new();
        t.file(&t.dir(".workbuddy"), "settings.json");
        assert!(installed_ids(&env(&t.root(), &[])).contains(&"workbuddy".to_string()));
    }

    /// #251：DeepSeek Harness 读 ~/.agents/skills 与 ~/.dsh/skills——列落在 ~/.agents/skills（同 Kimi，
    /// 通用仓库里的 skill 它天然能用）；认应用包 com.deepseek.dsh 或数据目录 ~/.dsh。
    /// 只有 ~/.dsh/skills 空壳不算装过
    #[test]
    fn deepseek_harness_reads_the_agents_store() {
        let t = TempTree::new();
        let home = t.root();
        let e = Env {
            apps: vec![t.dir("Applications")],
            ..env(&home, &[])
        };
        t.dir(".dsh/skills/pdf");
        assert!(!installed_ids(&e).contains(&"deepseek-harness".to_string()));
        put_app(&t, "DeepSeek Harness.app", "com.deepseek.dsh");
        let dsh = installed(&e)
            .into_iter()
            .find(|h| h.id == "deepseek-harness")
            .unwrap();
        assert_eq!(dsh.display_name, "DeepSeek Harness");
        assert_eq!(dsh.global_dir, Some(home.join(".agents/skills")));
        assert_eq!(dsh.project_dir.as_deref(), Some(".agents/skills"));

        let t = TempTree::new();
        t.file(&t.dir(".dsh/profiles/desktop"), "cordis.patch.yml");
        assert!(installed_ids(&env(&t.root(), &[])).contains(&"deepseek-harness".to_string()));
    }

    /// #251：品牌按产品名认——Claude Code 与 Claude Desktop 同属 Claude，Kimi Code 与 Kimi 桌面版同属 Kimi；
    /// 没写品牌的产品自成一个品牌，名字就是产品名。同一品牌的产品在表里挨着（列、设置都按品牌先后排）
    #[test]
    fn products_carry_their_brand() {
        let e = env(Path::new("/home/u"), &[]);
        let brands = all_brands(&e);
        let brand = |id: &str| brands.iter().find(|b| b.id == id).unwrap();
        let products =
            |id: &str| -> Vec<String> { brand(id).products.iter().map(|h| h.id.clone()).collect() };
        assert_eq!(brand("claude").name, "Claude");
        // Claude Desktop 只在 macOS、Windows 上登记
        let claude = if cfg!(any(target_os = "macos", target_os = "windows")) {
            s(&["claude-code", "claude-desktop"])
        } else {
            s(&["claude-code"])
        };
        assert_eq!(products("claude"), claude);
        assert_eq!(brand("kimi").name, "Kimi");
        assert_eq!(products("kimi"), s(&["kimi-cli", "kimi-desktop"]));
        assert_eq!(brand("codex").name, "Codex");
        assert_eq!(products("codex"), s(&["codex"]));
        assert_eq!(brand("workbuddy").name, "WorkBuddy");
        // 品牌的先后＝它第一个产品在表里的先后
        assert_eq!(brands[0].id, "claude");
        assert_eq!(brands[1].id, "codex");
        let kimi = &brand("kimi").products;
        assert_eq!(kimi[0].display_name, "Kimi Code");
        assert_eq!(kimi[1].display_name, "Kimi Desktop");
        assert!(kimi
            .iter()
            .all(|h| h.brand == "kimi" && h.brand_name == "Kimi"));
        // 每个产品只属于一个品牌，所有产品都在某个品牌里
        let total: usize = brands.iter().map(|b| b.products.len()).sum();
        assert_eq!(total, specs().len());
    }

    /// npx skills 还在往旧目录建空壳（~/.gemini/antigravity/skills、~/.zencoder/skills）：
    /// 旧目录留在 global_dir 的候选里，这样的空壳仍不算装过
    #[test]
    fn shells_at_old_skill_dirs_do_not_count_as_installed() {
        let t = TempTree::new();
        let home = t.root();
        t.dir(".gemini/antigravity/skills/pdf");
        t.dir(".zencoder/skills/pdf");
        let e = env(&home, &[]);
        let ids = installed_ids(&e);
        assert!(!ids.contains(&"antigravity".to_string()));
        assert!(!ids.contains(&"zencoder".to_string()));

        t.file(&t.dir(".gemini/antigravity/brain"), "task.md");
        t.file(&home.join(".zencoder"), "settings.json");
        let ids = installed_ids(&e);
        assert!(ids.contains(&"antigravity".to_string()));
        assert!(ids.contains(&"zencoder".to_string()));
    }

    #[test]
    fn project_candidates_from_claude_json_then_filter() {
        let t = TempTree::new();
        let home = t.root();
        let good = t.dir("Project/good");
        t.dir("Project/good/.claude/skills");
        let uni = t.dir("Project/uni");
        t.dir("Project/uni/.agents/skills");
        let bare = t.dir("Project/bare");
        let manual = t.dir("Elsewhere/m");
        t.dir("Elsewhere/m/.codex/skills");
        t.dir(".claude/skills");
        let json = format!(
            "{{\"projects\":{{\"{}\":{{}},\"{}\":{{}},\"{}\":{{}},\"{}\":{{}},\"{}\":{{}}}}}}",
            good.display(),
            uni.display(),
            bare.display(),
            home.display(),
            home.join("nope").display()
        );
        std::fs::write(home.join(".claude.json"), json).unwrap();
        let e = env(&home, &[]);
        let harnesses = all_harnesses(&e);
        let got = project_candidates(&e, &harnesses);
        // 自动检测只读 agent 的记录：手动选的目录（projects.json 里的）由 `projects` 并入，不在这里
        assert!(!got.contains(&manual));
        let mut want = vec![good, uni];
        want.sort();
        assert_eq!(got, want);
    }

    #[test]
    fn bare_skills_dir_and_hidden_home_dirs_are_not_projects() {
        let t = TempTree::new();
        let home = t.root();
        t.dir(".claude/skills"); // ~/.claude 有 skills/，不是项目
        let plain = t.dir("Project/plain");
        t.dir("Project/plain/skills"); // 只有裸 skills/ → 不是项目
        let real = t.dir("Project/real");
        t.dir("Project/real/.agents/skills");
        let json = format!(
            "{{\"projects\":{{\"{}\":{{}},\"{}\":{{}},\"{}\":{{}}}}}}",
            home.join(".claude").display(),
            plain.display(),
            real.display()
        );
        std::fs::write(home.join(".claude.json"), json).unwrap();
        let e = env(&home, &[]);
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), vec![real]);
    }

    #[test]
    fn sources_cover_every_kind_and_skip_empty_locations() {
        let t = TempTree::new();
        let home = t.root();
        t.skill(".agents/skills/uni-skill");
        t.skill(".claude/skills/claude-skill");
        t.dir(".codex/skills"); // 没有 skill → 不产出
        let project = t.dir("Project/app");
        t.skill("Project/app/.agents/skills/proj-skill");
        let manual = t.dir("Manual/box");
        t.skill("Manual/box/manual-skill");
        t.skill("Manual/box/.hidden"); // 隐藏目录不是 skill
        t.file(&manual, "README.md"); // 文件不是 skill

        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let pick = |id: &str| all.iter().find(|h| h.id == id).unwrap().clone();
        let hs = vec![pick("claude-code"), pick("codex")];
        let got = sources(
            &e,
            &hs,
            std::slice::from_ref(&project),
            std::slice::from_ref(&manual),
        );

        let names = |s: &Source| s.skills.iter().map(|k| k.name.clone()).collect::<Vec<_>>();
        // 每个 skill 的 path 就是 位置/名字
        for s in &got {
            for k in &s.skills {
                assert_eq!(k.path, s.path.join(&k.name));
            }
        }
        let got: Vec<(String, PathBuf, SourceKind, String, Vec<String>)> = got
            .iter()
            .map(|s| {
                (
                    s.id.clone(),
                    s.path.clone(),
                    s.kind.clone(),
                    s.label.clone(),
                    names(s),
                )
            })
            .collect();
        assert_eq!(
            got,
            vec![
                (
                    home.join(".agents/skills").display().to_string(),
                    home.join(".agents/skills"),
                    SourceKind::Universal,
                    crate::t!("sources.name.universal"),
                    vec!["uni-skill".to_string()],
                ),
                (
                    home.join(".claude/skills").display().to_string(),
                    home.join(".claude/skills"),
                    SourceKind::HarnessGlobal {
                        harness_id: "claude-code".into()
                    },
                    "Claude Code".to_string(),
                    vec!["claude-skill".to_string()],
                ),
                (
                    project.join(".agents/skills").display().to_string(),
                    project.join(".agents/skills"),
                    SourceKind::ProjectStore {
                        project: project.clone(),
                    },
                    crate::t!("sources.name.universal"),
                    vec!["proj-skill".to_string()],
                ),
                (
                    manual.display().to_string(),
                    manual.clone(),
                    SourceKind::Manual,
                    "box".to_string(),
                    vec!["manual-skill".to_string()],
                ),
            ]
        );
    }

    #[test]
    fn store_sources_never_count_links_as_their_own_skills() {
        let t = TempTree::new();
        let home = t.root();
        let agent_dir = t.dir(".claude/skills");
        let agent_skill = t.skill(".claude/skills/agent-skill");
        let outside = t.skill("Applications/ego-skills/ego-browser");
        let project = t.dir("Project/app");
        let store = t.dir("Project/app/.agents/skills");
        t.skill("Project/app/.agents/skills/own");
        t.link(&store.join("from-agent"), &agent_skill); // 指向别的本体位置
        t.link(&store.join("external"), &outside); // 指向外部目录

        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let hs = vec![all.iter().find(|h| h.id == "claude-code").unwrap().clone()];
        let got = sources(&e, &hs, std::slice::from_ref(&project), &[]);

        let names = |p: &Path| {
            got.iter()
                .find(|s| s.path == p)
                .unwrap_or_else(|| panic!("没发现本体位置 {}", p.display()))
                .skills
                .iter()
                .map(|k| k.name.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(names(&agent_dir), vec!["agent-skill".to_string()]);
        // 两条软链都不算，只剩真实目录 own
        assert_eq!(names(&store), vec!["own".to_string()]);
    }

    #[test]
    fn sources_count_only_real_directories_as_skills() {
        let t = TempTree::new();
        let home = t.root();
        let outside = t.skill("Applications/ego-skills/ego-browser");
        let store = t.dir(".agents/skills");
        t.skill(".agents/skills/real-skill");
        t.link(&store.join("ego-browser"), &outside); // 软链不是自己的 skill
        t.link(&store.join("rotten"), &home.join("gone"));
        // harness 全局目录满是软链（消费目录），一个真实目录都没有 → 不是本体位置
        t.dir(".claude/skills");
        t.link(&home.join(".claude/skills/ego-browser"), &outside);
        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let hs = vec![all.iter().find(|h| h.id == "claude-code").unwrap().clone()];
        let got = sources(&e, &hs, &[], &[]);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, SourceKind::Universal);
        assert_eq!(
            got[0].skills,
            vec![Skill {
                name: "real-skill".into(),
                path: store.join("real-skill"),
                description: None,
            }]
        );
    }

    /// 外部来源的标签是用户认得的名字：应用包取应用名，其余取最后一级目录名
    #[test]
    fn external_label_prefers_the_app_bundle_name() {
        let cases = [
            (
                "/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/0.5.0.32/Resources/ego-skills",
                "ego lite",
            ),
            ("/Applications/Foo.app/Contents/Resources/skills", "Foo"),
            ("/Users/me/.local/share/ego/ego-skills", "ego-skills"),
            // 末尾是「skills」这类泛称时往上取：三个外部目录都叫 skills 就分不清了
            ("/Users/me/.local/share/ego/skills", "ego"),
            (
                "/Users/me/Library/Application Support/WeiboAP/Data/agents/agent_1/.internal-plugins/skills",
                "WeiboAP",
            ),
            // `.application` 不是应用包，不能被字符串匹配骗到；末尾泛称往上取到 my.application
            ("/x/my.application/skills", "my.application"),
            // #503：项目里的 agent 文件夹写 agent 名，共用的 `.agents` 写通用仓库
            ("/Users/me/Project/CardBox/.claude/skills", "Claude Code"),
            ("/Users/me/Project/CardBox/.cursor/skills", "Cursor"),
            ("/Users/me/Code/loose/.agents/skills", "通用仓库"),
        ];
        for (path, want) in cases {
            assert_eq!(external_label(Path::new(path)), want, "{path}");
        }
    }

    #[test]
    fn location_counts_only_directories_with_skill_md_as_skills() {
        let t = TempTree::new();
        let home = t.root();
        let claude = t.dir(".claude/skills");
        let mine = t.skill(".claude/skills/mine");
        // 同步工具留下的文件夹：有内容，但没有 SKILL.md → 不是 skill
        let synced = t.dir(".claude/skills/synced");
        t.file(&synced, "state.json");
        t.skill(".claude/skills/synced/nested");
        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let hs = vec![all.iter().find(|h| h.id == "claude-code").unwrap().clone()];
        let got = sources(&e, &hs, &[], &[]);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, claude);
        assert_eq!(
            got[0].skills,
            vec![Skill {
                name: "mine".into(),
                path: mine,
                description: None,
            }]
        );
    }

    #[test]
    fn external_sources_group_outside_links_by_their_real_parent() {
        let t = TempTree::new();
        let home = t.dir("h");
        // 不在应用包里 → label 用最后一级目录名；两条链接同父目录 → 合并成一处
        let ego = t.dir("opt/ego-skills");
        let browser = t.skill("opt/ego-skills/ego-browser");
        let writer = t.skill("opt/ego-skills/ego-writer");
        // home 下也一样取目录名，不用 ~ 缩写
        let pack = t.dir("h/Applications/pack");
        let far = t.skill("h/Applications/pack/far-skill");
        let store = t.dir("h/.agents/skills");
        let own = t.skill("h/.agents/skills/own");

        let claude = t.dir("h/.claude/skills");
        t.link(&claude.join("ego-browser"), &browser);
        t.link(&claude.join("ego-writer"), &writer);
        t.link(&claude.join("far-skill"), &far);
        t.link(&claude.join("own"), &own); // 指向已知本体位置 → 不合成
        t.link(&claude.join("rotten"), &home.join("gone")); // 坏链 → 不合成
        t.file(&claude, "notes.md"); // 真实文件 → 不合成
                                     // 指向不带 SKILL.md 的目录（同步工具的文件夹之类）→ 不是 skill，不合成
        let not_skill = t.dir("opt/sync-bucket");
        t.link(&claude.join("synced"), &not_skill);

        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let hs = vec![all.iter().find(|h| h.id == "claude-code").unwrap().clone()];
        let known = sources(&e, &hs, &[], &[]);
        assert_eq!(known.len(), 1);
        assert_eq!(known[0].path, store);
        let tgts = targets(&e, &hs, &[], &known);
        let got = external_sources(&e, &tgts, &known);

        assert_eq!(
            got,
            vec![
                Source {
                    id: pack.display().to_string(),
                    path: pack.clone(),
                    kind: SourceKind::External,
                    label: "pack".to_string(),
                    skills: vec![Skill {
                        name: "far-skill".into(),
                        path: far,
                        description: None,
                    }],
                },
                Source {
                    id: ego.display().to_string(),
                    path: ego.clone(),
                    kind: SourceKind::External,
                    label: "ego-skills".to_string(),
                    skills: vec![
                        Skill {
                            name: "ego-browser".into(),
                            path: browser,
                            description: None,
                        },
                        Skill {
                            name: "ego-writer".into(),
                            path: writer,
                            description: None,
                        },
                    ],
                },
            ]
        );
    }

    #[test]
    fn external_sources_skip_whole_linked_targets() {
        let t = TempTree::new();
        let home = t.dir("h");
        let ego = t.dir("opt/ego-skills");
        t.skill("opt/ego-skills/ego-browser");
        let outside = t.skill("opt/other/far-skill");
        t.link(&ego.join("far-skill"), &outside); // ego 里还链着更外面的目录
                                                  // 项目的 .claude/skills 整个是指向 ego 的软链：读进去就是本体位置
        let proj = t.dir("h/proj");
        t.dir("h/proj/.claude");
        t.link(&proj.join(".claude/skills"), &ego);

        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let hs = vec![all.iter().find(|h| h.id == "claude-code").unwrap().clone()];
        let known = sources(
            &e,
            &hs,
            std::slice::from_ref(&proj),
            std::slice::from_ref(&ego),
        );
        let tgts = existing(targets(&e, &hs, std::slice::from_ref(&proj), &known));
        assert_eq!(tgts.len(), 1);
        assert!(tgts[0].linked_whole_to.is_some());
        // 整目录链接的目标不扫，far-skill 不会被合成
        assert!(external_sources(&e, &tgts, &known).is_empty());
        assert_eq!(known[0].path, ego);
    }

    #[test]
    fn sources_dedupe_by_real_path_keeping_the_first() {
        let t = TempTree::new();
        let home = t.root();
        t.skill(".agents/skills/uni-skill");
        let alias = t.root().join("alias");
        t.link(&alias, &home.join(".agents/skills"));
        let e = env(&home, &[]);
        let got = sources(&e, &[], &[], &[alias]);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, SourceKind::Universal);
    }

    #[test]
    fn targets_give_every_enabled_harness_its_own_column() {
        let t = TempTree::new();
        let home = t.root();
        t.dir(".agents/skills/uni-skill"); // Cline 读它，但它不是 Cline 自己的文件夹，不成 Cline 那一列
        t.dir(".claude/skills");
        t.dir(".cursor"); // 只有配置目录，没有 skills → 不成列
        let project = t.dir("Project/app");
        t.dir("Project/app/.claude/skills");
        t.dir("Project/app/.agents/skills");
        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let pick = |id: &str| all.iter().find(|h| h.id == id).unwrap().clone();
        // #487：Cline 自己的是 ~/.cline/skills（也读 ~/.agents/skills）；项目里 Codex 自己的是 .agents/skills，
        // Cursor、Cline 各有自己的（.cursor/skills、.cline/skills），也读 .agents/skills
        let hs = vec![
            pick("claude-code"),
            pick("codex"),
            pick("cursor"),
            pick("cline"),
        ];
        let all_targets = targets(&e, &hs, std::slice::from_ref(&project), &[]);
        // Cursor 的全局目录不存在：仍在返回集合里，只是 exists == false，不成列
        assert!(all_targets
            .iter()
            .any(|x| x.id == "cursor" && !x.exists && x.path == home.join(".cursor/skills")));
        let key = project.display();
        let got: Vec<(String, String, PathBuf, TargetScope)> = existing(all_targets)
            .into_iter()
            .map(|x| (x.id, x.label, x.path, x.scope))
            .collect();
        let proj = |harness_id: &str| TargetScope::Project {
            project: project.clone(),
            harness_id: harness_id.into(),
        };
        assert_eq!(
            got,
            vec![
                (
                    "claude-code".to_string(),
                    "Claude".to_string(),
                    home.join(".claude/skills"),
                    TargetScope::Global {
                        harness_id: "claude-code".into()
                    },
                ),
                (
                    format!("project:{key}::claude-code"),
                    "Claude".to_string(),
                    project.join(".claude/skills"),
                    proj("claude-code"),
                ),
                (
                    format!("project:{key}::codex"),
                    "Codex".to_string(),
                    project.join(".agents/skills"),
                    proj("codex"),
                ),
            ]
        );
        // 不存在的照样在集合里：落在各自的文件夹上
        let all_targets = targets(&e, &hs, std::slice::from_ref(&project), &[]);
        let at = |id: &str| all_targets.iter().find(|x| x.id == id).unwrap().clone();
        assert_eq!(at("cline").path, home.join(".cline/skills"));
        assert!(!at("cline").exists);
        assert_eq!(
            at(&format!("project:{key}::cursor")).path,
            project.join(".cursor/skills")
        );
        assert_eq!(
            at(&format!("project:{key}::cline")).path,
            project.join(".cline/skills")
        );
        // 每列带上它读的全部文件夹（#487）
        assert_eq!(
            at("cline").reads,
            vec![home.join(".cline/skills"), home.join(".agents/skills")]
        );
        assert_eq!(
            at(&format!("project:{key}::cursor")).reads,
            [
                ".agents/skills",
                ".cursor/skills",
                ".claude/skills",
                ".codex/skills"
            ]
            .iter()
            .map(|d| project.join(d))
            .collect::<Vec<_>>()
        );
        assert_eq!(at("claude-code").reads, vec![home.join(".claude/skills")]);
    }

    /// AC1 / AC6：目录不存在的目标照常产出，只标 `exists == false`；目录建出来后下一轮正常成列
    #[test]
    fn targets_keep_dirs_that_do_not_exist_yet_and_pick_them_up_once_created() {
        let t = TempTree::new();
        let home = t.root();
        let project = t.dir("Project/app");
        t.dir("Project/app/.claude/skills"); // 只有 Claude Code 的项目目录
        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let pick = |id: &str| all.iter().find(|h| h.id == id).unwrap().clone();
        let hs = vec![pick("claude-code"), pick("codex")];
        let key = project.display();
        let find = |ts: &[Target], id: &str| {
            ts.iter()
                .find(|x| x.id == id)
                .unwrap_or_else(|| panic!("没有目标 {id}"))
                .clone()
        };

        let got = targets(&e, &hs, std::slice::from_ref(&project), &[]);
        assert!(find(&got, &format!("project:{key}::claude-code")).exists);
        let codex = find(&got, &format!("project:{key}::codex"));
        assert!(!codex.exists, "项目里没有 .agents/skills");
        assert_eq!(codex.path, project.join(".agents/skills"));
        assert_eq!(codex.linked_whole_to, None);
        // 全局目录不存在同理
        assert!(!find(&got, "claude-code").exists);
        assert!(!find(&got, "codex").exists);
        // 判存不许把目录建出来
        assert_eq!(
            entry_kind(&project.join(".agents/skills")),
            EntryKind::Missing
        );

        // 目录建出来 → 下一轮成为正常的列
        t.dir("Project/app/.agents/skills");
        let got = targets(&e, &hs, std::slice::from_ref(&project), &[]);
        assert!(find(&got, &format!("project:{key}::codex")).exists);
        assert!(existing(got)
            .iter()
            .any(|x| x.path == project.join(".agents/skills")));
    }

    #[test]
    fn target_that_is_a_whole_dir_symlink_points_back_at_the_source() {
        let t = TempTree::new();
        let home = t.root();
        let store = t.dir("Store/skills");
        t.skill("Store/skills/a-skill");
        let project = t.dir("Project/app");
        t.dir("Project/app/.claude"); // .claude/skills 整个是软链
        t.link(&project.join(".claude/skills"), &store);
        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let hs = vec![
            all.iter().find(|h| h.id == "claude-code").unwrap().clone(),
            all.iter().find(|h| h.id == "codex").unwrap().clone(),
        ];
        let srcs = sources(&e, &hs, &[], std::slice::from_ref(&store));
        let got = existing(targets(&e, &hs, std::slice::from_ref(&project), &srcs));
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].linked_whole_to.as_deref(), Some(srcs[0].id.as_str()));
        // 普通目录目标不带整目录链接标记
        t.dir("Project/app/.agents/skills");
        let got = existing(targets(&e, &hs, &[project], &srcs));
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].linked_whole_to.as_deref(), Some(srcs[0].id.as_str()));
        assert!(got[1].id.ends_with("::codex"));
        assert_eq!(got[1].linked_whole_to, None);
    }

    #[test]
    fn two_harnesses_sharing_one_dir_get_one_column_each() {
        let t = TempTree::new();
        let home = t.root();
        let store = t.dir("Store/skills");
        t.skill("Store/skills/a-skill");
        // 项目的 .agents/skills 整个是指向 store 的软链，codex 与 amp 都以它为自己的文件夹
        let project = t.dir("Project/app");
        t.dir("Project/app/.agents");
        t.link(&project.join(".agents/skills"), &store);

        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let pick = |id: &str| all.iter().find(|h| h.id == id).unwrap().clone();
        let hs = vec![pick("codex"), pick("amp")];
        let srcs = sources(&e, &hs, &[], std::slice::from_ref(&store));
        assert_eq!(srcs.len(), 1);

        let got: Vec<Target> = existing(targets(&e, &hs, std::slice::from_ref(&project), &srcs))
            .into_iter()
            .filter(|x| matches!(x.scope, TargetScope::Project { .. }))
            .collect();
        let key = project.display();
        assert_eq!(got.len(), 2);
        // 同一个目录两列，id 与列名各自属于自己的 harness，标签不合并
        assert_eq!(got[0].id, format!("project:{key}::codex"));
        assert_eq!(got[0].label, "Codex");
        assert_eq!(got[1].id, format!("project:{key}::amp"));
        assert_eq!(got[1].label, "Amp");
        // 两列都指向同一个目录，各自都算整目录链接
        for x in &got {
            assert_eq!(x.path, project.join(".agents/skills"));
            assert_eq!(x.linked_whole_to.as_deref(), Some(srcs[0].id.as_str()));
        }
    }

    /// #487：Kimi Code 自己的是 `~/.kimi-code/skills`、也读通用仓库；Kimi 桌面版照旧只写 `~/.agents/skills`（没核实到，
    /// 保持原表）。读的文件夹集合不同，同一品牌在用户级就是两列、列名用产品名、都不记读者（#251 的「读同一处合成一列」
    /// 现在只剩项目里的 Trae）。品牌在一级里按整张表只有一列时列名是品牌名（Claude Code → Claude、项目里的 Kimi Code → Kimi，
    /// #489）；只装了桌面版时那一列的 id 是它自己的、列名照样是产品名
    #[test]
    fn kimi_code_and_kimi_desktop_read_their_own_dirs() {
        let t = TempTree::new();
        let home = t.root();
        t.dir(".agents/skills");
        t.dir(".kimi-code/skills");
        t.dir(".cline/skills");
        t.dir(".claude/skills");
        let project = t.dir("Project/app");
        t.dir("Project/app/.kimi-code/skills");
        t.dir("Project/app/.cline/skills");
        t.dir("Project/app/.claude/skills");
        let e = env(&home, &[]);
        let all = all_harnesses(&e);
        let pick = |id: &str| all.iter().find(|h| h.id == id).unwrap().clone();
        let columns = |hs: Vec<Harness>| -> Vec<(String, String, Vec<String>)> {
            existing(targets(&e, &hs, std::slice::from_ref(&project), &[]))
                .into_iter()
                .map(|x| (x.id, x.label, x.readers))
                .collect()
        };
        let key = project.display();
        let col = |id: String, label: &str| (id, label.to_string(), Vec::<String>::new());
        assert_eq!(
            columns(vec![
                pick("claude-code"),
                pick("cline"),
                pick("kimi-cli"),
                pick("kimi-desktop")
            ]),
            vec![
                col("claude-code".into(), "Claude"),
                col("cline".into(), "Cline"),
                col("kimi-cli".into(), "Kimi Code"),
                col("kimi-desktop".into(), "Kimi Desktop"),
                col(format!("project:{key}::claude-code"), "Claude"),
                col(format!("project:{key}::cline"), "Cline"),
                col(format!("project:{key}::kimi-cli"), "Kimi"),
            ]
        );
        // 只装了桌面版：用户级只剩它一列，但按整张表 Kimi 在用户级有两列（#489），照样写产品名
        assert_eq!(
            columns(vec![pick("kimi-desktop")]),
            vec![col("kimi-desktop".into(), "Kimi Desktop")]
        );
    }

    /// #468：Trae 与 Trae CN 是同一品牌的两个产品，只占一个名额；用户级各读各的文件夹、各一列（列名是产品名，
    /// 只有一个产品读的不记读者），项目里都读 `.trae/skills`，合成一列、用品牌名
    #[test]
    fn trae_and_trae_cn_are_one_brand() {
        let t = TempTree::new();
        let home = t.root();
        install(&t, &[".trae", ".trae-cn"]);
        t.dir(".trae/skills");
        t.dir(".trae-cn/skills");
        let project = t.dir("Project/app");
        t.dir("Project/app/.trae/skills");
        let e = env(&home, &[]);
        assert_eq!(installed_brands(&e), s(&["trae"]));
        let all = all_harnesses(&e);
        let pick = |id: &str| all.iter().find(|h| h.id == id).unwrap().clone();
        let got = existing(targets(
            &e,
            &[pick("trae"), pick("trae-cn")],
            std::slice::from_ref(&project),
            &[],
        ));
        let key = project.display();
        assert_eq!(
            got.iter()
                .map(|x| (x.id.clone(), x.label.clone(), x.readers.clone()))
                .collect::<Vec<_>>(),
            vec![
                ("trae".into(), "Trae".into(), vec![]),
                ("trae-cn".into(), "Trae CN".into(), vec![]),
                (
                    format!("project:{key}::trae"),
                    "Trae".into(),
                    s(&["trae", "trae-cn"])
                ),
            ]
        );
        let user_columns = |ts: &[Target]| {
            ts.iter()
                .map(|x| x.user_columns.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            user_columns(&got),
            vec![vec![], vec![], s(&["trae", "trae-cn"])]
        );
        // 两个产品的项目格指同一个文件夹：只有一个项目目标
        let project_targets: Vec<&Target> = got
            .iter()
            .filter(|x| matches!(x.scope, TargetScope::Project { .. }))
            .collect();
        assert_eq!(project_targets.len(), 1);
        assert_eq!(project_targets[0].path, project.join(".trae/skills"));
        // 项目里那一列的 id 是品牌的 `trae`；写进去用第一个装了的产品
        let only_cn = existing(targets(
            &e,
            &[pick("trae-cn")],
            std::slice::from_ref(&project),
            &[],
        ));
        // 用户级只有 CN 一列也写产品名 Trae CN（Trae 是国际版的名字）；项目里共用的那一列照旧写品牌名
        assert_eq!(
            only_cn
                .iter()
                .map(|x| (x.id.clone(), x.label.clone(), x.scope.clone()))
                .collect::<Vec<_>>(),
            vec![
                (
                    "trae-cn".to_string(),
                    "Trae CN".to_string(),
                    TargetScope::Global {
                        harness_id: "trae-cn".into()
                    }
                ),
                (
                    format!("project:{key}::trae"),
                    "Trae".to_string(),
                    TargetScope::Project {
                        project: project.clone(),
                        harness_id: "trae-cn".into(),
                    }
                ),
            ]
        );
        assert_eq!(
            user_columns(&only_cn),
            vec![Vec::<String>::new(), s(&["trae-cn"])]
        );
        let only_intl = existing(targets(
            &e,
            &[pick("trae")],
            std::slice::from_ref(&project),
            &[],
        ));
        assert_eq!(
            user_columns(&only_intl),
            vec![Vec::<String>::new(), s(&["trae"])]
        );
        assert_eq!(
            only_intl
                .iter()
                .map(|x| x.label.as_str())
                .collect::<Vec<_>>(),
            vec!["Trae", "Trae"]
        );
        // 安装页的勾选行同一个列 id；Kimi Code 用户级、项目里都是它自己的 kimi-cli
        let of = |id: &str| skill_columns(&e, &pick(id));
        assert_eq!(of("trae"), (Some("trae".into()), Some("trae".into())));
        assert_eq!(of("trae-cn"), (Some("trae-cn".into()), Some("trae".into())));
        assert_eq!(
            of("kimi-cli"),
            (Some("kimi-cli".into()), Some("kimi-cli".into()))
        );
    }

    /// 安装页勾选行按列归并（评审 #13）：Kimi 两个产品在用户级各一列（#487），桌面版没有项目级
    #[test]
    fn skill_columns_follow_the_merged_column_ids() {
        let t = TempTree::new();
        let e = env(&t.root(), &[]);
        let all = all_harnesses(&e);
        let of = |id: &str| skill_columns(&e, all.iter().find(|h| h.id == id).unwrap());
        let some = |id: &str| Some(id.to_string());
        assert_eq!(of("kimi-cli"), (some("kimi-cli"), some("kimi-cli")));
        assert_eq!(of("kimi-desktop"), (some("kimi-desktop"), None));
        assert_eq!(
            of("claude-code"),
            (some("claude-code"), some("claude-code"))
        );
    }

    #[test]
    fn resolved_harness_dirs_take_the_real_path_when_they_exist() {
        let t = TempTree::new();
        let home = t.root();
        let real = t.dir(".codex/skills");
        t.file(&home.join(".codex"), "config.toml");
        // Orca 那样的运行时家目录：$CODEX_HOME/skills 是指向 ~/.codex/skills 的软链
        let runtime = t.dir("Library/Application Support/orca/codex-runtime-home/home");
        t.link(&runtime.join("skills"), &real);
        let e = env(&home, &[("CODEX_HOME", runtime.to_str().unwrap())]);
        let codex = |hs: Vec<Harness>| hs.into_iter().find(|h| h.id == "codex").unwrap();
        assert_eq!(codex(all_harnesses(&e)).global_dir, Some(real.clone()));
        assert_eq!(codex(installed(&e)).global_dir, Some(real.clone()));
        // 不存在的候选保留原样，不做解析
        let gone = home.join("nope");
        let e2 = env(&home, &[("CODEX_HOME", gone.to_str().unwrap())]);
        assert_eq!(
            codex(all_harnesses(&e2)).global_dir,
            Some(gone.join("skills"))
        );
    }

    #[test]
    fn env_override_pointing_at_a_symlink_yields_one_plain_target() {
        let t = TempTree::new();
        let home = t.root();
        let real = t.dir(".codex/skills");
        t.dir(".codex/skills/a-skill");
        let runtime = t.dir("orca-home");
        t.link(&runtime.join("skills"), &real);
        let e = env(&home, &[("CODEX_HOME", runtime.to_str().unwrap())]);
        let hs = vec![all_harnesses(&e)
            .into_iter()
            .find(|h| h.id == "codex")
            .unwrap()];
        let srcs = sources(&e, &hs, &[], &[]);
        let got = existing(targets(&e, &hs, &[], &srcs));
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, real);
        assert_eq!(got[0].linked_whole_to, None);
    }

    #[test]
    fn broken_claude_json_gives_no_projects() {
        let t = TempTree::new();
        let home = t.root();
        std::fs::write(home.join(".claude.json"), "{not json").unwrap();
        t.dir("m/.claude/skills");
        let e = env(&home, &[]);
        assert!(project_candidates(&e, &all_harnesses(&e)).is_empty());
    }

    // ===== 项目来源：Codex 的信任项目（spec 2026-10-05-skill-mcp-batch2「项目来源」，ADR 0001）=====

    /// 写 `<dir>/config.toml`，`[projects.*]` 的键用字面量字符串（单引号，不转义）
    fn codex_config(dir: &Path, projects: &[&Path]) {
        std::fs::create_dir_all(dir).unwrap();
        let mut text = String::from("model = \"gpt-5\"\n");
        for p in projects {
            text.push_str(&format!(
                "\n[projects.'{}']\ntrust_level = \"trusted\"\n",
                p.display()
            ));
        }
        std::fs::write(dir.join("config.toml"), text).unwrap();
    }

    #[test]
    fn codex_trusted_projects_alone_are_projects() {
        let t = TempTree::new();
        let home = t.root();
        let a = t.dir("Code/a");
        t.dir("Code/a/.agents/skills");
        let b = t.dir("Code/b b"); // 路径带空格
        t.dir("Code/b b/.claude/skills");
        codex_config(&home.join(".codex"), &[&a, &b]);
        // 没有 ~/.claude.json
        let e = env(&home, &[]);
        let mut want = vec![a, b];
        want.sort();
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), want);
    }

    #[test]
    fn codex_home_overrides_where_the_config_is_read() {
        let t = TempTree::new();
        let home = t.root();
        let a = t.dir("Code/a");
        t.dir("Code/a/.agents/skills");
        let other = t.dir("Code/other");
        t.dir("Code/other/.agents/skills");
        codex_config(&home.join("runtime"), &[&a]);
        codex_config(&home.join(".codex"), &[&other]); // 设了 CODEX_HOME 就不读这份
        let runtime = home.join("runtime");
        let e = env(&home, &[("CODEX_HOME", runtime.to_str().unwrap())]);
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), vec![a]);
    }

    #[test]
    fn same_dir_recorded_by_both_appears_once() {
        let t = TempTree::new();
        let home = t.root();
        let a = t.dir("Code/a");
        t.dir("Code/a/.agents/skills");
        let b = t.dir("Code/b");
        t.dir("Code/b/.claude/skills");
        // b 经软链记进 Codex：解析后同一处，仍只出一次，留 Claude Code 记的那个写法
        t.dir("Links");
        let link = home.join("Links/b");
        t.link(&link, &b);
        let json = format!(
            "{{\"projects\":{{\"{}\":{{}},\"{}\":{{}}}}}}",
            a.display(),
            b.display()
        );
        std::fs::write(home.join(".claude.json"), json).unwrap();
        // 同一个 a 再带一个尾斜杠
        let a_slash = PathBuf::from(format!("{}/", a.display()));
        codex_config(&home.join(".codex"), &[&a, &a_slash, &link]);
        let e = env(&home, &[]);
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), vec![a, b]);
    }

    #[test]
    fn codex_records_go_through_the_same_noise_filter() {
        let t = TempTree::new();
        let home = t.root();
        let good = t.dir("Code/good");
        t.dir("Code/good/.agents/skills");
        let bare = t.dir("Code/bare"); // 没有 skill 目录
        let gone = home.join("Code/gone"); // 不存在
        t.dir(".codex/skills"); // 主目录下的隐藏目录
        let hidden = home.join(".codex");
        let root = PathBuf::from("/");
        let relative = PathBuf::from("Code/good"); // 相对路径不算
                                                   // 主目录下的隐藏软链指向别处的真目录：照样是工具配置，不是项目
        let tool_data = t.dir("Volumes/ToolData");
        t.dir("Volumes/ToolData/.agents/skills");
        let hidden_link = home.join(".tool");
        t.link(&hidden_link, &tool_data);
        std::fs::create_dir_all(home.join(".agents/skills")).unwrap(); // 让主目录本身也像项目
        codex_config(
            &home.join(".codex"),
            &[
                &good,
                &bare,
                &gone,
                &hidden,
                &home,
                &root,
                &relative,
                &hidden_link,
            ],
        );
        let e = env(&home, &[]);
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), vec![good]);
    }

    #[test]
    fn codex_keys_in_every_toml_spelling_are_read() {
        let t = TempTree::new();
        let home = t.root();
        // Windows 的文件名不能含双引号，那里只验反斜杠的转义
        let basic = t.dir(if cfg!(windows) {
            "Code/basic"
        } else {
            "Code/q\"uote"
        });
        std::fs::create_dir_all(basic.join(".agents/skills")).unwrap();
        let inline = t.dir("Code/inline");
        t.dir("Code/inline/.agents/skills");
        // 基本字符串里的引号、反斜杠要转义；`[projects]` 下也可以逐行写内联表
        let text = format!(
            "[projects]\n\"{}\" = {{ trust_level = \"trusted\" }}\n'{}' = {{ trust_level = \"trusted\" }}\n",
            basic
                .display()
                .to_string()
                .replace('\\', "\\\\")
                .replace('"', "\\\""),
            inline.display()
        );
        t.dir(".codex");
        std::fs::write(home.join(".codex/config.toml"), text).unwrap();
        let e = env(&home, &[]);
        let mut want = vec![basic, inline];
        want.sort();
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), want);
    }

    #[test]
    fn only_codex_projects_marked_trusted_count() {
        let t = TempTree::new();
        let home = t.root();
        let mut dirs = Vec::new();
        for name in ["trusted", "untrusted", "missing"] {
            let d = t.dir(&format!("Code/{name}"));
            t.dir(&format!("Code/{name}/.agents/skills"));
            dirs.push(d);
        }
        // untrusted 是用户明确拒绝过的；没有 trust_level 的也不算信任过
        let text = format!(
            "[projects.'{}']\ntrust_level = \"trusted\"\n\n[projects.'{}']\ntrust_level = \"untrusted\"\n\n[projects.'{}']\nnote = \"x\"\n",
            dirs[0].display(),
            dirs[1].display(),
            dirs[2].display()
        );
        t.dir(".codex");
        std::fs::write(home.join(".codex/config.toml"), text).unwrap();
        let e = env(&home, &[]);
        assert_eq!(
            project_candidates(&e, &all_harnesses(&e)),
            vec![dirs[0].clone()]
        );
    }

    #[test]
    fn missing_or_broken_codex_config_leaves_claude_records_alone() {
        let t = TempTree::new();
        let home = t.root();
        let a = t.dir("Code/a");
        t.dir("Code/a/.claude/skills");
        std::fs::write(
            home.join(".claude.json"),
            format!("{{\"projects\":{{\"{}\":{{}}}}}}", a.display()),
        )
        .unwrap();
        let e = env(&home, &[]);
        // config.toml 不存在
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), vec![a.clone()]);
        // config.toml 损坏
        t.dir(".codex");
        std::fs::write(
            home.join(".codex/config.toml"),
            "[projects.\"/x\"\nbroken = ",
        )
        .unwrap();
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), vec![a.clone()]);
        // projects 不是表
        std::fs::write(home.join(".codex/config.toml"), "projects = 3\n").unwrap();
        assert_eq!(project_candidates(&e, &all_harnesses(&e)), vec![a]);
    }

    // ===== 项目来源：手动选的项目与设置「生效范围」（spec 2026-10-05-skill-mcp-batch2「项目来源」，ADR 0001）=====

    /// 在 `~/.claude.json` 里记几个项目
    fn claude_json(home: &Path, projects: &[&Path]) {
        let keys: Vec<String> = projects
            .iter()
            .map(|p| format!("\"{}\":{{}}", p.display()))
            .collect();
        std::fs::write(
            home.join(".claude.json"),
            format!("{{\"projects\":{{{}}}}}", keys.join(",")),
        )
        .unwrap();
    }

    #[test]
    fn manual_projects_join_even_without_a_skill_dir() {
        let t = TempTree::new();
        let home = t.dir("home");
        let auto = t.dir("home/Code/auto");
        t.dir("home/Code/auto/.claude/skills");
        claude_json(&home, &[&auto]);
        // 手动选的空文件夹：没有任何 agent 的 skill 目录，照样是一格
        let empty = t.dir("home/Code/empty");
        // 主目录下的隐藏目录、主目录外的文件夹：手动选的不过这几道去噪
        let hidden = t.dir("home/.work");
        let outside = t.dir("elsewhere/x");
        let e = env(&home, &[]);
        let got = projects(
            &e,
            &all_harnesses(&e),
            &[empty.clone(), hidden.clone(), outside.clone()],
        );
        let mut want = vec![auto, empty, hidden, outside];
        want.sort();
        assert_eq!(got, want);
    }

    #[test]
    fn manual_projects_must_still_exist_and_not_be_home() {
        let t = TempTree::new();
        let home = t.dir("home");
        let kept = t.dir("home/Code/kept");
        let gone = home.join("Code/gone");
        let file = t.file(&home, "notes.txt");
        let e = env(&home, &[]);
        let manual = vec![
            kept.clone(),
            gone,
            file,
            home.clone(),
            PathBuf::from(format!("{}/", home.display())),
            PathBuf::from("/"),
            PathBuf::from("Code/kept"), // 相对路径不算
        ];
        assert_eq!(
            projects(&e, &all_harnesses(&e), &manual),
            vec![kept.clone()]
        );
        // 文件夹删掉了：不再列，也不报错
        std::fs::remove_dir(&kept).unwrap();
        assert!(projects(&e, &all_harnesses(&e), &manual).is_empty());
    }

    #[test]
    fn same_folder_detected_and_added_by_hand_is_one_cell() {
        let t = TempTree::new();
        let home = t.dir("home");
        let a = t.dir("home/Code/a");
        t.dir("home/Code/a/.agents/skills");
        claude_json(&home, &[&a]);
        // 手动又经软链、带尾斜杠各加了一次：解析后同一处，只出一格，留自动检测到的写法
        t.dir("home/Links");
        let link = home.join("Links/a");
        t.link(&link, &a);
        let slash = PathBuf::from(format!("{}/", a.display()));
        let e = env(&home, &[]);
        assert_eq!(
            projects(&e, &all_harnesses(&e), &[link.clone(), slash, a.clone()]),
            vec![a.clone()]
        );
        // 两个手动写法指向同一处：留先加的那个写法
        let b = t.dir("elsewhere/b");
        let b_link = home.join("Links/b");
        t.link(&b_link, &b);
        assert_eq!(
            projects(&e, &all_harnesses(&e), &[b_link.clone(), b.clone()]),
            vec![a, b_link]
        );
    }

    #[test]
    fn unchecked_projects_leave_the_list_by_real_path() {
        let t = TempTree::new();
        let home = t.dir("home");
        let a = t.dir("home/Code/a");
        let b = t.dir("home/Code/b");
        let c = t.dir("home/Code/c");
        t.dir("home/Links");
        let b_link = home.join("Links/b");
        t.link(&b_link, &b);
        let all = vec![a.clone(), b.clone(), c.clone()];
        // 取消勾记的是另一个写法（软链）：照样认得是同一处
        let hidden = vec![b_link, home.join("Code/gone")];
        assert_eq!(
            shown_projects(all.clone(), &hidden),
            vec![a.clone(), c.clone()]
        );
        // 一个都不勾：只剩用户级（项目列表为空）
        assert!(shown_projects(all.clone(), &[a, b, c]).is_empty());
        assert_eq!(shown_projects(all.clone(), &[]), all);
    }

    #[test]
    fn scope_cells_carry_name_path_and_whether_checked() {
        let t = TempTree::new();
        let a = t.dir("Code/a");
        let b = t.dir("Code/b");
        assert_eq!(
            project_scopes(
                vec![a.clone(), b.clone()],
                Vec::new(),
                std::slice::from_ref(&b)
            ),
            vec![
                ProjectScope {
                    path: a,
                    name: "a".into(),
                    shown: true
                },
                ProjectScope {
                    path: b,
                    name: "b".into(),
                    shown: false
                },
            ]
        );
    }

    #[test]
    fn checking_and_unchecking_a_project_is_recorded_once() {
        let t = TempTree::new();
        let a = t.dir("Code/a");
        t.dir("Links");
        let link = t.root().join("Links/a");
        t.link(&link, &a);
        let mut settings = Settings::default();
        // 经软链写法取消勾：记的是真实路径，软链以后删了、改了，取消勾照样认得这个文件夹
        assert!(set_project_shown(&mut settings, &link, false));
        assert_eq!(settings.hidden_projects, vec![a.clone()], "记真实路径");
        // 同一处换个写法再取消一次：不重复记
        let slash = PathBuf::from(format!("{}/", a.display()));
        assert!(!set_project_shown(&mut settings, &slash, false));
        assert_eq!(settings.hidden_projects.len(), 1);
        std::fs::remove_file(&link).unwrap();
        assert!(shown_projects(vec![a.clone()], &settings.hidden_projects).is_empty());
        // 勾回来：经哪种写法都认得
        assert!(set_project_shown(&mut settings, &slash, true));
        assert!(settings.hidden_projects.is_empty());
        assert!(!set_project_shown(&mut settings, &a, true));
    }

    #[test]
    fn checking_back_clears_stale_spellings_of_a_gone_folder_too() {
        // 文件夹没了，取消勾的记录还在：同一个写法勾回来照样清掉（比 normalize）
        let mut settings = Settings {
            hidden_projects: vec![PathBuf::from("/nowhere/x")],
            ..Settings::default()
        };
        assert!(set_project_shown(
            &mut settings,
            Path::new("/nowhere/./x/"),
            true
        ));
        assert!(settings.hidden_projects.is_empty());
    }

    // ===== 项目自动检测放宽（#632）：git 仓库、项目级 MCP 配置也算，排除 worktree；不够格的列成没勾的待选 =====

    #[test]
    fn widened_detection_sorts_recorded_projects_into_auto_pending_and_excluded() {
        let t = TempTree::new();
        let home = t.dir("home");
        let git = t.dir("home/Code/git");
        t.dir("home/Code/git/.git");
        // worktree：`.git` 是文件；里面有 skill 文件夹也不列
        let worktree = t.dir("home/Code/wt");
        t.file(&worktree, ".git");
        t.dir("home/Code/wt/.claude/skills");
        // 只有项目级 MCP 配置：Claude Code 的 `.mcp.json`、Cursor 的 `.cursor/mcp.json`
        let mcp = t.dir("home/Code/mcp");
        t.file(&mcp, ".mcp.json");
        let cursor = t.dir("home/Code/cursor");
        t.dir("home/Code/cursor/.cursor");
        t.file(&cursor.join(".cursor"), "mcp.json");
        // 原来的条件照旧
        let skill = t.dir("home/Code/skill");
        t.dir("home/Code/skill/.agents/skills");
        // 主目录之下路径里带 `.` 开头一段的：就算 `.git` 是文件夹也不列
        let nested = t.dir("home/Code/git/.claude/worktrees/x");
        t.dir("home/Code/git/.claude/worktrees/x/.git");
        // 都不满足：没勾的待选
        let downloads = t.dir("home/Downloads");
        // 只有 `.mcp.json` 文件夹（不是文件）不算配置
        let odd = t.dir("home/Code/odd");
        t.dir("home/Code/odd/.mcp.json");
        claude_json(
            &home,
            &[
                &git, &worktree, &mcp, &cursor, &skill, &nested, &downloads, &odd, &home,
            ],
        );
        let e = env(&home, &[]);
        let got = detect_projects(&e, &all_harnesses(&e));
        assert_eq!(got.auto, vec![cursor, git, mcp, skill]);
        assert_eq!(got.pending, vec![odd, downloads]);
    }

    #[test]
    fn temp_dirs_are_excluded_unless_home_is_inside_them() {
        let home = Path::new("/Users/me");
        assert!(in_temp_dir(home, Path::new("/private/tmp/scratch")));
        assert!(in_temp_dir(home, Path::new("/tmp/scratch")));
        assert!(in_temp_dir(home, Path::new("/private/var/folders/ab/T/x")));
        assert!(in_temp_dir(home, Path::new("/var/folders/ab/T/x")));
        assert!(!in_temp_dir(home, Path::new("/Users/me/Code/a")));
        // 按路径分量比：`/tmpfoo` 不是 `/tmp` 里的
        assert!(!in_temp_dir(home, Path::new("/tmpfoo/a")));
        // 主目录本身在临时目录里（隔离测试主目录）：那里的项目照常算
        let qa = Path::new("/private/tmp/sophia-dev-home");
        assert!(!in_temp_dir(
            qa,
            Path::new("/private/tmp/sophia-dev-home/Code/a")
        ));
    }

    #[test]
    fn pending_projects_are_listed_unchecked_and_check_themselves_once_they_qualify() {
        let t = TempTree::new();
        let home = t.dir("home");
        let plain = t.dir("home/Code/plain");
        claude_json(&home, &[&plain]);
        let e = env(&home, &[]);
        let h = all_harnesses(&e);
        assert!(projects(&e, &h, &[]).is_empty(), "不进筛选行");
        let pending = pending_projects(&e, &h, &[]);
        assert_eq!(pending, vec![plain.clone()]);
        assert_eq!(
            project_scopes(projects(&e, &h, &[]), pending, &[]),
            vec![ProjectScope {
                path: plain.clone(),
                name: "plain".into(),
                shown: false
            }]
        );
        // 之后 `git init` 了：没取消勾过，按当下条件自动勾上
        t.dir("home/Code/plain/.git");
        assert_eq!(projects(&e, &h, &[]), vec![plain.clone()]);
        assert!(pending_projects(&e, &h, &[]).is_empty());
        assert_eq!(shown_projects(projects(&e, &h, &[]), &[]), vec![plain]);
    }

    #[test]
    fn unchecked_by_the_user_stays_unchecked_when_it_qualifies_later() {
        let t = TempTree::new();
        let home = t.dir("home");
        let a = t.dir("home/Code/a");
        t.dir("home/Code/a/.git");
        claude_json(&home, &[&a]);
        let e = env(&home, &[]);
        let h = all_harnesses(&e);
        let mut settings = Settings::default();
        let mut manual = Vec::new();
        toggle_project(&e, &h, &mut manual, &mut settings, &a, false);
        assert_eq!(settings.hidden_projects, vec![a.clone()]);
        // 又有了 skill 文件夹、MCP 配置：照样不勾回
        t.dir("home/Code/a/.claude/skills");
        t.file(&a, ".mcp.json");
        assert!(shown_projects(projects(&e, &h, &manual), &settings.hidden_projects).is_empty());
        let cells = project_scopes(
            projects(&e, &h, &manual),
            pending_projects(&e, &h, &manual),
            &settings.hidden_projects,
        );
        assert_eq!(cells.len(), 1);
        assert!(!cells[0].shown);
    }

    #[test]
    fn checking_a_pending_project_records_it_as_picked_by_hand() {
        let t = TempTree::new();
        let home = t.dir("home");
        let plain = t.dir("home/Downloads");
        let auto = t.dir("home/Code/auto");
        t.dir("home/Code/auto/.git");
        claude_json(&home, &[&plain, &auto]);
        let e = env(&home, &[]);
        let h = all_harnesses(&e);
        let mut settings = Settings::default();
        let mut manual = Vec::new();
        // 待选的勾上：记成手动选的，之后默认勾着
        let got = toggle_project(&e, &h, &mut manual, &mut settings, &plain, true);
        assert_eq!(
            got,
            Toggled {
                manual: Some(plain.clone()),
                settings: false
            }
        );
        assert_eq!(manual, vec![plain.clone()]);
        assert_eq!(projects(&e, &h, &manual), vec![auto.clone(), plain.clone()]);
        assert!(pending_projects(&e, &h, &manual).is_empty());
        // 再取消勾：照常记进取消勾的名单，格子还在
        let got = toggle_project(&e, &h, &mut manual, &mut settings, &plain, false);
        assert_eq!(
            got,
            Toggled {
                manual: None,
                settings: true
            }
        );
        assert_eq!(
            shown_projects(projects(&e, &h, &manual), &settings.hidden_projects),
            vec![auto.clone()]
        );
        // 自动勾上的那格取消勾、勾回：不记成手动选的
        toggle_project(&e, &h, &mut manual, &mut settings, &auto, false);
        let got = toggle_project(&e, &h, &mut manual, &mut settings, &auto, true);
        assert_eq!(
            got,
            Toggled {
                manual: None,
                settings: true
            }
        );
        assert_eq!(manual, vec![plain]);
    }

    #[test]
    fn upgrade_baseline_folds_newly_qualifying_projects_once() {
        let t = TempTree::new();
        let home = t.dir("home");
        // 旧条件下就出现的（有 skill 文件夹）：照旧勾着
        let old = t.dir("home/Code/old");
        t.dir("home/Code/old/.agents/skills");
        // 新条件下才符合的：git 仓库、只有 MCP 配置
        let git = t.dir("home/Code/git");
        t.dir("home/Code/git/.git");
        let mcp = t.dir("home/Code/mcp");
        t.file(&mcp, ".mcp.json");
        // 手动选过的：本来就勾着，不动
        let picked = t.dir("home/Code/picked");
        t.dir("home/Code/picked/.git");
        claude_json(&home, &[&old, &git, &mcp, &picked]);
        let e = env(&home, &[]);
        let h = all_harnesses(&e);
        let manual = vec![picked.clone()];
        // 旧版写的 settings.json：没有标记，读成没做过
        let mut settings: Settings = serde_json::from_str("{\"hiddenProjects\":[]}").unwrap();
        assert!(!settings.project_detection_widened);
        assert!(baseline_widened_detection(&e, &h, &manual, &mut settings));
        assert!(settings.project_detection_widened);
        let mut want = vec![git.clone(), mcp.clone()];
        want.sort();
        assert_eq!(settings.hidden_projects, want);
        assert_eq!(
            shown_projects(projects(&e, &h, &manual), &settings.hidden_projects),
            vec![old, picked]
        );
        // 只做一次：之后新出现的 git 仓库自动勾上
        let fresh = t.dir("home/Code/fresh");
        t.dir("home/Code/fresh/.git");
        claude_json(&home, &[&git, &mcp, &fresh]);
        assert!(!baseline_widened_detection(&e, &h, &manual, &mut settings));
        assert_eq!(settings.hidden_projects, want);
        assert!(
            shown_projects(projects(&e, &h, &manual), &settings.hidden_projects).contains(&fresh)
        );
        // 新装的（没有 settings.json）不打基线
        let mut new_user = Settings::default();
        assert!(!baseline_widened_detection(&e, &h, &manual, &mut new_user));
        assert!(new_user.hidden_projects.is_empty());
    }

    #[test]
    fn store_baseline_runs_once_and_persists_the_mark() {
        let t = TempTree::new();
        let home = t.dir("home");
        let git = t.dir("home/Code/git");
        t.dir("home/Code/git/.git");
        claude_json(&home, &[&git]);
        let data = t.dir("data");
        std::fs::write(data.join("settings.json"), "{\"version\":1}").unwrap();
        let store = crate::store::Store::new(data);
        let e = env(&home, &[]);
        let h = all_harnesses(&e);
        let after = store.baseline_widened_detection(&e, &h, &[]).unwrap();
        assert_eq!(after.hidden_projects, vec![git.clone()]);
        let loaded = store.load_settings().unwrap();
        assert!(loaded.project_detection_widened);
        assert_eq!(loaded.hidden_projects, vec![git.clone()]);
        // 用户勾回来以后再扫描：不再打基线
        store
            .save_settings(&crate::store::Settings {
                hidden_projects: Vec::new(),
                ..loaded
            })
            .unwrap();
        let again = store.baseline_widened_detection(&e, &h, &[]).unwrap();
        assert!(again.hidden_projects.is_empty());
    }

    #[test]
    fn adding_a_project_checks_it_and_remembers_it_once() {
        let t = TempTree::new();
        let home = t.dir("home");
        let a = t.dir("home/Code/a");
        let e = env(&home, &[]);
        let mut list = Vec::new();
        let mut settings = Settings {
            hidden_projects: vec![a.clone()],
            ..Settings::default()
        };
        let added = add_manual_project(&e, &mut list, &mut settings, &a.join(".")).unwrap();
        assert_eq!(added, a);
        assert_eq!(list, vec![a.clone()]);
        assert!(settings.hidden_projects.is_empty(), "选进来的默认勾上");
        // 再加一次（换写法）：不重复记
        t.dir("home/Links");
        let link = home.join("Links/a");
        t.link(&link, &a);
        add_manual_project(&e, &mut list, &mut settings, &link).unwrap();
        assert_eq!(list, vec![a]);
    }

    #[test]
    fn an_added_empty_folder_gets_a_page_keyed_by_the_returned_path() {
        // #665：「更多」浮层加好项目后按 `project:` + `add_project` 返回的路径切过去，
        // 没有任何 agent 目录的空文件夹也要有这一页，key 逐字相同
        let t = TempTree::new();
        let home = t.dir("home");
        let empty = t.dir("home/Code/empty");
        let e = env(&home, &[]);
        let mut list = Vec::new();
        let mut settings = Settings::default();
        let added = add_manual_project(&e, &mut list, &mut settings, &empty).unwrap();
        let harnesses = all_harnesses(&e);
        let found = projects(&e, &harnesses, &list);
        let keys: Vec<String> = crate::skills::group_domains(&targets(&e, &harnesses, &found, &[]))
            .into_iter()
            .map(|d| d.0)
            .collect();
        let want = format!("project:{}", added.to_string_lossy());
        assert!(keys.contains(&want), "{want} not in {keys:?}");
    }

    #[test]
    fn an_added_folder_already_detected_by_another_spelling_is_listed_by_that_spelling() {
        // 软链写法的项目已由 ~/.claude.json 检测到；从选文件夹面板拿到的是物理路径
        let t = TempTree::new();
        let home = t.dir("home");
        let real = t.dir("home/Code/real");
        t.dir("home/Code/real/.claude/skills");
        t.dir("home/Links");
        let link = home.join("Links/real");
        t.link(&link, &real);
        claude_json(&home, &[&link]);
        let e = env(&home, &[]);
        let mut list = Vec::new();
        let mut settings = Settings::default();
        let added = add_manual_project(&e, &mut list, &mut settings, &real).unwrap();
        let found = projects(&e, &all_harnesses(&e), &list);
        assert_eq!(
            found,
            vec![link.clone()],
            "same folder listed once, by the detected spelling"
        );
        assert_eq!(listed_as(&found, &added), link);
        let other = t.dir("home/Code/other");
        assert_eq!(listed_as(&found, &other), other, "not listed: itself");
    }

    #[test]
    fn adding_home_root_or_a_missing_folder_is_refused() {
        let t = TempTree::new();
        let home = t.dir("home");
        let file = t.file(&home, "notes.txt");
        let e = env(&home, &[]);
        let mut list = Vec::new();
        let mut settings = Settings::default();
        for (path, want) in [
            (home.clone(), ManualProjectError::Home),
            (PathBuf::from("/"), ManualProjectError::Home),
            (home.join("gone"), ManualProjectError::NotFolder),
            (file, ManualProjectError::NotFolder),
            (PathBuf::from("Code/a"), ManualProjectError::NotFolder),
        ] {
            assert_eq!(
                add_manual_project(&e, &mut list, &mut settings, &path),
                Err(want),
                "{}",
                path.display()
            );
        }
        assert!(list.is_empty());
        // 原因是给用户看的一句
        assert!(!ManualProjectError::Home.to_string().is_empty());
        assert!(!ManualProjectError::NotFolder.to_string().is_empty());
    }

    // ===== MCP 页的列（spec 2026-09-27-mcp-batch1 R5 R7，skill-mcp-market R17）=====

    /// 在测试 HOME 里把这几家「装上」（探测目录里放一个普通文件，不是只有 skills 的空壳）
    fn install(t: &TempTree, dirs: &[&str]) {
        for dir in dirs {
            t.dir(dir);
            std::fs::write(t.root().join(dir).join("config"), "x").unwrap();
        }
    }

    fn id_list(harnesses: Vec<Harness>) -> Vec<String> {
        harnesses.into_iter().map(|h| h.id).collect()
    }

    /// 只有 macOS 上的测试用它（Linux CI 上不用会报 dead_code）
    #[cfg(target_os = "macos")]
    const DESKTOP_DIR: &str = "Library/Application Support/Claude";

    /// Claude Desktop 只有 MCP：SKILLS 的 agent 表与已安装（有 skill 目录的）里没有它；它算 Claude 品牌已安装
    #[cfg(target_os = "macos")]
    #[test]
    fn claude_desktop_is_mcp_only() {
        let t = TempTree::new();
        install(&t, &[".codex", DESKTOP_DIR]);
        let e = env(&t.root(), &[]);
        assert!(!all_harnesses(&e).iter().any(|h| h.id == "claude-desktop"));
        assert!(!installed(&e).iter().any(|h| h.id == "claude-desktop"));
        assert_eq!(installed_brands(&e), s(&["claude", "codex"]));
        let desktop = mcp_columns(&e, &Settings::default())
            .into_iter()
            .find(|h| h.id == "claude-desktop")
            .unwrap();
        assert_eq!(desktop.display_name, "Claude Desktop");
        assert_eq!(desktop.brand_name, "Claude");
        assert_eq!(desktop.global_dir, None);
        assert_eq!(desktop.project_dir, None);
    }

    /// AC10 AC11 + #251：一份名单两页共用——MCP 页的列＝名单里的品牌下、装了的、支持 MCP 的产品（OpenCode 不出），
    /// 同一品牌的挨着；Claude Desktop 跟着 Claude 品牌走，不另占名额，也不再要求 Claude Code 在列
    #[cfg(target_os = "macos")]
    #[test]
    fn mcp_columns_are_the_shown_brands_products_with_mcp() {
        let t = TempTree::new();
        install(
            &t,
            &[
                ".claude",
                ".codex",
                ".cursor",
                ".gemini",
                ".config/opencode",
                ".copilot",
                DESKTOP_DIR,
            ],
        );
        let e = env(&t.root(), &[]);
        let brands = installed_brands(&e);
        assert_eq!(
            brands,
            s(&[
                "claude",
                "codex",
                "cursor",
                "opencode",
                "gemini-cli",
                "github-copilot"
            ])
        );
        // 新用户：名单按品牌先后取前 5 个；OpenCode 还写不了 MCP，不成列
        let mut settings = Settings::default();
        reconcile_shown(&brands, &mut settings);
        assert_eq!(settings.disabled_harnesses, s(&["github-copilot"]));
        assert_eq!(
            id_list(mcp_columns(&e, &settings)),
            s(&[
                "claude-code",
                "claude-desktop",
                "codex",
                "cursor",
                "gemini-cli"
            ])
        );
        // 名单换成 Claude、Codex、Cursor、Gemini CLI、GitHub Copilot：MCP 页六格
        set_shown(&brands, &mut settings, "opencode", false).unwrap();
        set_shown(&brands, &mut settings, "github-copilot", true).unwrap();
        assert_eq!(
            id_list(mcp_columns(&e, &settings)),
            s(&[
                "claude-code",
                "claude-desktop",
                "codex",
                "cursor",
                "gemini-cli",
                "github-copilot"
            ])
        );
        // 取消 Claude：两格一起不出
        set_shown(&brands, &mut settings, "claude", false).unwrap();
        assert_eq!(
            id_list(mcp_columns(&e, &settings)),
            s(&["codex", "cursor", "gemini-cli", "github-copilot"])
        );
    }

    /// 没装 Claude Desktop：MCP 页就是名单里支持 MCP 的，与 SKILLS 页同一批
    #[test]
    fn without_claude_desktop_mcp_columns_follow_the_list() {
        let t = TempTree::new();
        install(&t, &[".claude", ".codex", ".cline"]);
        let e = env(&t.root(), &[]);
        assert_eq!(
            id_list(mcp_columns(&e, &Settings::default())),
            s(&["claude-code", "codex"])
        );
    }

    /// `GEMINI_CLI_HOME` / `COPILOT_HOME` 挪了位置，照样算已安装
    #[test]
    fn env_overridden_gemini_and_copilot_count_as_installed() {
        let t = TempTree::new();
        let home = t.dir("home");
        let gemini = t.dir("g/.gemini");
        std::fs::write(gemini.join("settings.json"), "{}").unwrap();
        let copilot = t.dir("c");
        std::fs::write(copilot.join("mcp-config.json"), "{}").unwrap();
        let e = env(
            &home,
            &[
                ("GEMINI_CLI_HOME", t.root().join("g").to_str().unwrap()),
                ("COPILOT_HOME", copilot.to_str().unwrap()),
            ],
        );
        assert_eq!(
            id_list(mcp_columns(&e, &Settings::default())),
            s(&["gemini-cli", "github-copilot"])
        );
    }
}
