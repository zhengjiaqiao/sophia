use super::*;
use crate::mcp::{auto_selections, scan, McpSelection};
use crate::store::Store;
use crate::test_support::TempTree;
use serde_json::json;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

fn loc(id: &str, label: &str, harness: &str, domain: &str, path: &Path) -> McpLocation {
    McpLocation {
        id: id.into(),
        label: label.into(),
        harness_id: harness.into(),
        domain: domain.into(),
        path: path.to_path_buf(),
        selector: None,
        matrix_hidden: false,
        mirrors: Vec::new(),
    }
}

/// 用户级 Claude Code（~/.claude.json）、Codex、Cursor（文件都还没有也算能选），一个项目 proj：
/// Claude Code 本地配置（~/.claude.json 里 projects.<proj>）与 `.mcp.json`、Codex（`.codex/config.toml`）、
/// Cursor（`.cursor/mcp.json`，文件不在：不能选）
struct Fixture {
    _tree: TempTree,
    home: PathBuf,
    proj: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let tree = TempTree::new();
        let home = tree.dir("home");
        tree.dir("home/.codex");
        let proj = tree.dir("proj");
        tree.dir("proj/.codex");
        let f = Fixture {
            _tree: tree,
            home,
            proj,
        };
        f.claude(json!({}), json!({}));
        f
    }
    fn key(&self) -> String {
        format!("project:{}", self.proj.display())
    }
    fn claude_json(&self) -> PathBuf {
        self.home.join(".claude.json")
    }
    fn mcp_json(&self) -> PathBuf {
        self.proj.join(".mcp.json")
    }
    fn codex_toml(&self) -> PathBuf {
        self.proj.join(".codex/config.toml")
    }
    fn local_id(&self) -> String {
        format!("{}::claude-code:local", self.key())
    }
    fn codex_id(&self) -> String {
        format!("{}::codex", self.key())
    }
    fn mcp_json_id(&self) -> String {
        format!("{}::claude-code", self.key())
    }
    /// 写 ~/.claude.json：用户级与这个项目本地配置里的服务
    fn claude(&self, user: serde_json::Value, local: serde_json::Value) {
        let body = json!({
            "mcpServers": user,
            "projects": {self.proj.display().to_string(): {"mcpServers": local}}
        });
        fs::write(
            self.claude_json(),
            serde_json::to_vec_pretty(&body).unwrap(),
        )
        .unwrap();
    }
    fn codex(&self, names: &[&str]) {
        let body: String = names
            .iter()
            .map(|n| format!("[mcp_servers.{n}]\ncommand = \"{n}\"\n"))
            .collect();
        fs::write(self.codex_toml(), body).unwrap();
    }
    fn locations(&self) -> Vec<McpLocation> {
        let p = self.key();
        let mut local = loc(
            &self.local_id(),
            "Claude Code · Local MCPs",
            "claude-code",
            &p,
            &self.claude_json(),
        );
        local.selector = Some(self.proj.display().to_string());
        vec![
            loc(
                "claude-code",
                "Claude Code · User MCPs",
                "claude-code",
                "global",
                &self.claude_json(),
            ),
            loc(
                "codex",
                "Codex",
                "codex",
                "global",
                &self.home.join(".codex/config.toml"),
            ),
            loc(
                "cursor",
                "Cursor",
                "cursor",
                "global",
                &self.home.join(".cursor/mcp.json"),
            ),
            local,
            loc(
                &self.mcp_json_id(),
                "Claude Code · Project MCPs",
                "claude-code",
                &p,
                &self.mcp_json(),
            ),
            loc(&self.codex_id(), "Codex", "codex", &p, &self.codex_toml()),
            loc(
                &format!("{p}::cursor"),
                "Cursor",
                "cursor",
                &p,
                &self.proj.join(".cursor/mcp.json"),
            ),
        ]
    }
    fn overview(&self) -> McpOverview {
        scan(&self.locations())
    }
    fn find(&self, id: &str) -> McpLocation {
        self.locations().into_iter().find(|l| l.id == id).unwrap()
    }
    fn reference(&self, id: &str) -> McpLocationRef {
        location_ref(&self.find(id))
    }
}

fn ids(targets: &[McpLocationRef]) -> Vec<String> {
    targets.iter().map(|t| t.id.clone()).collect()
}

fn names(list: &[&str]) -> BTreeSet<String> {
    list.iter().map(|n| n.to_string()).collect()
}

/// 升级前的一条规则（旧文件：没有 `on`，有目标就是开着）
fn legacy_rule(
    f: &Fixture,
    source: &str,
    targets: &[&str],
    excluded: &[&str],
) -> McpAutoImportRule {
    let source = f.reference(source);
    let target_refs: Vec<McpLocationRef> = targets.iter().map(|t| f.reference(t)).collect();
    let mut value = json!({
        "source": source,
        "targetDomain": f.key(),
        "targets": target_refs,
        "baseline": names(&["old"]),
    });
    if let Some(first) = targets.first() {
        value["targetExcluded"] = json!({ *first: excluded });
    }
    serde_json::from_value(value).unwrap()
}

#[test]
fn claude_code_in_a_project_writes_its_local_config() {
    let f = Fixture::new();
    let locations = f.locations();
    assert_eq!(
        target_of(&locations, &f.key(), "claude-code").unwrap().id,
        f.local_id()
    );
    assert_eq!(
        target_of(&locations, "global", "claude-code").unwrap().id,
        "claude-code"
    );
}

#[test]
fn project_offers_only_agents_whose_file_is_there() {
    let f = Fixture::new();
    let locations = f.locations();
    // Codex 的项目配置还没有、Cursor 也没有：只有写本地配置的 Claude Code（~/.claude.json 在）
    let here: Vec<&str> = scope_agents(&locations, &f.key())
        .iter()
        .map(|t| t.harness_id.as_str())
        .collect();
    assert_eq!(here, ["claude-code"]);
    f.codex(&[]);
    let here: Vec<&str> = scope_agents(&locations, &f.key())
        .iter()
        .map(|t| t.harness_id.as_str())
        .collect();
    assert_eq!(here, ["claude-code", "codex"]);
    // 用户级不看文件在不在（写在主目录里，不进仓库）
    let global: Vec<&str> = scope_agents(&locations, "global")
        .iter()
        .map(|t| t.harness_id.as_str())
        .collect();
    assert_eq!(global, ["claude-code", "codex", "cursor"]);
}

#[test]
fn new_scope_defaults_to_every_agent_but_nothing_is_on() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let overview = f.overview();
    let mut picks = SyncAgents::new();
    let mut rules: Vec<McpAutoImportRule> = Vec::new();
    assert!(fix_default_picks(&mut picks, &rules, &overview));
    assert_eq!(picks[&f.key()], ["claude-code", "codex"]);
    // 用户级还没有哪处写了服务：先不定，菜单照默认（能选的全部）
    assert!(!picks.contains_key("global"));
    let all: Vec<String> = agents(&picks, &f.locations(), "global")
        .into_iter()
        .filter(|a| a.on)
        .map(|a| a.id)
        .collect();
    assert_eq!(all, ["claude-code", "codex", "cursor"]);
    // 再扫一次不改；新出现的服务没有规则，不写
    assert!(!fix_default_picks(&mut picks, &rules, &overview));
    assert!(!follow(&mut rules, &picks, &overview));
    f.codex(&["lint", "web"]);
    assert!(auto_selections(&f.overview(), &rules).is_empty());
}

#[test]
fn bare_project_waits_for_its_first_service_before_fixing_defaults() {
    let f = Fixture::new();
    let mut picks = SyncAgents::new();
    // 项目里还没有哪处写了服务：只有本地配置能选，不急着定（定了就只剩 Claude Code）
    fix_default_picks(&mut picks, &[], &f.overview());
    assert!(!picks.contains_key(&f.key()));
    // 之后有了 Codex 的项目配置、写了服务：按那时能选的全部定
    f.codex(&["lint"]);
    assert!(fix_default_picks(&mut picks, &[], &f.overview()));
    assert_eq!(picks[&f.key()], ["claude-code", "codex"]);
}

#[test]
fn upgrade_keeps_rule_on_picks_from_targets_and_keeps_excluded() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    f.claude(json!({}), json!({"old": {"command": "old"}}));
    let mut rules = vec![legacy_rule(&f, &f.local_id(), &[&f.codex_id()], &["gone"])];
    assert!(rules[0].on, "旧文件里有目标的规则读进来是开着的");
    let overview = f.overview();
    let mut picks = SyncAgents::new();
    fix_default_picks(&mut picks, &rules, &overview);
    assert_eq!(
        picks[&f.key()],
        ["codex"],
        "勾选取规则里记的目标，不扩成全部"
    );
    follow(&mut rules, &picks, &overview);
    assert_eq!(ids(&rules[0].targets), [f.codex_id()]);
    assert_eq!(rules[0].target_excluded[&f.codex_id()], names(&["gone"]));
    // 新出现的写进 Codex；排除过的不写回
    f.claude(
        json!({}),
        json!({"old": {"command": "old"}, "new": {"command": "new"}, "gone": {"command": "gone"}}),
    );
    assert_eq!(
        auto_selections(&f.overview(), &rules),
        [McpSelection {
            source_id: f.local_id(),
            name: "new".into(),
            target_id: f.codex_id(),
        }]
    );
}

#[test]
fn legacy_rule_without_targets_reads_as_off() {
    let f = Fixture::new();
    let rule = legacy_rule(&f, &f.codex_id(), &[], &[]);
    assert!(!rule.on);
    let page = crate::mcp::sources::list(
        &f.key(),
        &f.overview(),
        &BTreeMap::new(),
        &[rule],
        &SyncAgents::new(),
    );
    assert!(page.subscribed.iter().all(|s| !s.auto_sync));
}

#[test]
fn legacy_mcp_json_target_moves_to_local_config() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    fs::write(f.mcp_json(), r#"{"mcpServers": {}}"#).unwrap();
    let mut rules = vec![legacy_rule(
        &f,
        &f.codex_id(),
        &[&f.mcp_json_id()],
        &["skip"],
    )];
    let overview = f.overview();
    let mut picks = SyncAgents::new();
    fix_default_picks(&mut picks, &rules, &overview);
    assert_eq!(picks[&f.key()], ["claude-code"]);
    assert!(follow(&mut rules, &picks, &overview));
    assert_eq!(ids(&rules[0].targets), [f.local_id()]);
    // 换过去的那一处只管从此刻起新出现的；原来那一处的排除名单留着
    assert_eq!(rules[0].target_baselines[&f.local_id()], names(&["lint"]));
    assert!(rules[0].target_excluded.contains_key(&f.mcp_json_id()));
    f.codex(&["lint", "web"]);
    let picked = auto_selections(&f.overview(), &rules);
    assert_eq!(ids_of(&picked), [(f.local_id(), "web".to_string())]);
    // 已经在 .mcp.json 里的不再写一份进本地配置（同一列）
    f.codex(&["lint", "web", "docs"]);
    fs::write(
        f.mcp_json(),
        r#"{"mcpServers": {"docs": {"command": "docs"}}}"#,
    )
    .unwrap();
    let picked = auto_selections(&f.overview(), &rules);
    assert_eq!(ids_of(&picked), [(f.local_id(), "web".to_string())]);
}

fn ids_of(selections: &[McpSelection]) -> Vec<(String, String)> {
    selections
        .iter()
        .map(|s| (s.target_id.clone(), s.name.clone()))
        .collect()
}

#[test]
fn move_waits_while_source_is_unreadable() {
    let f = Fixture::new();
    fs::write(f.codex_toml(), "not [valid").unwrap();
    let mut rules = vec![legacy_rule(&f, &f.codex_id(), &[&f.mcp_json_id()], &[])];
    let overview = f.overview();
    let picks: SyncAgents = [(f.key(), vec!["claude-code".to_string()])].into();
    follow(&mut rules, &picks, &overview);
    assert_eq!(
        ids(&rules[0].targets),
        [f.mcp_json_id()],
        "新的一处拍不了 baseline：先留着旧的"
    );
}

#[test]
fn switch_on_targets_picked_agents_but_not_the_source_itself() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let overview = f.overview();
    let mut picks = SyncAgents::new();
    let mut rules = Vec::new();
    fix_default_picks(&mut picks, &rules, &overview);
    set_source(
        &mut rules,
        &mut picks,
        &overview,
        &f.key(),
        &f.codex_id(),
        true,
    )
    .unwrap();
    assert!(rules[0].on);
    assert_eq!(
        ids(&rules[0].targets),
        [f.local_id()],
        "写本地配置，不写 .mcp.json；跳过 Codex 自己"
    );
    assert_eq!(rules[0].baseline, Some(names(&["lint"])));
    f.codex(&["lint", "web"]);
    assert_eq!(
        ids_of(&auto_selections(&f.overview(), &rules)),
        [(f.local_id(), "web".to_string())]
    );
    // 关掉：规则删掉
    set_source(
        &mut rules,
        &mut picks,
        &overview,
        &f.key(),
        &f.codex_id(),
        false,
    )
    .unwrap();
    assert!(rules.is_empty());
}

#[test]
fn only_own_agent_picked_keeps_switch_on_with_no_targets() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let overview = f.overview();
    let mut picks: SyncAgents = [(f.key(), vec!["codex".to_string()])].into();
    let mut rules = Vec::new();
    set_source(
        &mut rules,
        &mut picks,
        &overview,
        &f.key(),
        &f.codex_id(),
        true,
    )
    .unwrap();
    assert!(rules[0].on);
    assert!(rules[0].targets.is_empty());
    // 勾上 Claude Code：从此刻起新出现的写进本地配置
    f.codex(&["lint", "web"]);
    let overview = f.overview();
    set_agent(
        &mut picks,
        &mut rules,
        &overview,
        &f.key(),
        "claude-code",
        true,
    )
    .unwrap();
    assert_eq!(ids(&rules[0].targets), [f.local_id()]);
    assert_eq!(
        rules[0].target_baselines[&f.local_id()],
        names(&["lint", "web"])
    );
    assert!(auto_selections(&overview, &rules).is_empty());
}

#[test]
fn unchecking_every_agent_then_rechecking_keeps_switch_and_excluded() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let overview = f.overview();
    let mut picks = SyncAgents::new();
    fix_default_picks(&mut picks, &[], &overview);
    let mut rules = Vec::new();
    set_source(
        &mut rules,
        &mut picks,
        &overview,
        &f.key(),
        &f.codex_id(),
        true,
    )
    .unwrap();
    rules[0]
        .target_excluded
        .insert(f.local_id(), names(&["removed"]));
    for agent in ["claude-code", "codex"] {
        set_agent(&mut picks, &mut rules, &overview, &f.key(), agent, false).unwrap();
    }
    assert!(picks[&f.key()].is_empty());
    assert!(rules[0].on && rules[0].targets.is_empty());
    // 一家都没勾的范围扫描时不改回默认
    assert!(!fix_default_picks(&mut picks, &rules, &overview));
    set_agent(
        &mut picks,
        &mut rules,
        &overview,
        &f.key(),
        "claude-code",
        true,
    )
    .unwrap();
    assert!(rules[0].on);
    assert_eq!(ids(&rules[0].targets), [f.local_id()]);
    assert_eq!(rules[0].target_excluded[&f.local_id()], names(&["removed"]));
}

#[test]
fn picking_an_agent_skips_rows_whose_source_is_unreadable() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let mut picks: SyncAgents = [(f.key(), vec!["codex".to_string()])].into();
    let mut rules = Vec::new();
    let overview = f.overview();
    set_source(
        &mut rules,
        &mut picks,
        &overview,
        &f.key(),
        &f.codex_id(),
        true,
    )
    .unwrap();
    fs::write(f.codex_toml(), "not [valid").unwrap();
    let overview = f.overview();
    set_agent(
        &mut picks,
        &mut rules,
        &overview,
        &f.key(),
        "claude-code",
        true,
    )
    .unwrap();
    assert_eq!(picks[&f.key()], ["claude-code", "codex"]);
    assert!(
        rules[0].targets.is_empty(),
        "这次拍不了 baseline，修好后的扫描补上"
    );
    f.codex(&["lint"]);
    assert!(follow(&mut rules, &picks, &f.overview()));
    assert_eq!(ids(&rules[0].targets), [f.local_id()]);
}

#[test]
fn hidden_project_at_upgrade_is_left_alone_until_it_shows_up() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let mut rules = vec![legacy_rule(&f, &f.local_id(), &[&f.codex_id()], &["gone"])];
    let before = rules.clone();
    // 这次扫描没有这个项目（设置里取消勾了）
    let shown: Vec<McpLocation> = f
        .locations()
        .into_iter()
        .filter(|l| l.domain == "global")
        .collect();
    let overview = scan(&shown);
    let mut picks = SyncAgents::new();
    fix_default_picks(&mut picks, &rules, &overview);
    assert!(!picks.contains_key(&f.key()));
    assert!(!follow(&mut rules, &picks, &overview));
    assert_eq!(rules, before);
    // 再出现：勾选照样取旧规则
    let overview = f.overview();
    fix_default_picks(&mut picks, &rules, &overview);
    assert_eq!(picks[&f.key()], ["codex"]);
}

#[test]
fn target_of_an_agent_not_shown_now_stays() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let mut rules = vec![legacy_rule(&f, &f.local_id(), &[&f.codex_id()], &[])];
    // 这次 Codex 没显示：没有它的位置
    let shown: Vec<McpLocation> = f
        .locations()
        .into_iter()
        .filter(|l| l.harness_id != "codex")
        .collect();
    let overview = scan(&shown);
    let mut picks = SyncAgents::new();
    fix_default_picks(&mut picks, &rules, &overview);
    assert_eq!(
        picks[&f.key()],
        ["codex"],
        "按目标里记的 agent 认，不看这次发现了什么"
    );
    assert!(!follow(&mut rules, &picks, &overview));
    assert_eq!(ids(&rules[0].targets), [f.codex_id()]);
}

#[test]
fn unpicked_agent_is_dropped_but_picked_agent_with_file_gone_waits() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let mut rules = vec![legacy_rule(&f, &f.local_id(), &[&f.codex_id()], &["x"])];
    let mut picks: SyncAgents = [(f.key(), vec!["codex".to_string()])].into();
    // Codex 的项目配置被删了：目标拿掉（回来时重新拍 baseline），排除名单留着
    fs::remove_file(f.codex_toml()).unwrap();
    assert!(follow(&mut rules, &picks, &f.overview()));
    assert!(rules[0].targets.is_empty());
    assert!(rules[0].target_excluded.contains_key(&f.codex_id()));
    f.codex(&["lint"]);
    assert!(follow(&mut rules, &picks, &f.overview()));
    assert_eq!(ids(&rules[0].targets), [f.codex_id()]);
    // 取消勾 Codex：只是以后不再往它写
    picks.insert(f.key(), Vec::new());
    assert!(follow(&mut rules, &picks, &f.overview()));
    assert!(rules[0].targets.is_empty() && rules[0].on);
}

#[test]
fn menu_lists_scope_agents_with_local_note() {
    let f = Fixture::new();
    f.codex(&[]);
    let picks: SyncAgents = [(f.key(), vec!["codex".to_string()])].into();
    let menu = agents(&picks, &f.locations(), &f.key());
    assert_eq!(
        serde_json::to_value(&menu).unwrap(),
        json!([
            {"id": "claude-code", "label": "Claude Code", "on": false, "local": true},
            {"id": "codex", "label": "Codex", "on": true}
        ])
    );
}

#[test]
fn store_loader_fixes_picks_and_follows_before_auto_writes() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let store = Store::new(f.home.join("data"));
    let rule = legacy_rule(&f, &f.codex_id(), &[&f.mcp_json_id()], &[]);
    let mut raw = json!({"mcpAutoImports": [rule]});
    // 旧文件：没有 `on`、没有 `mcpSyncAgents`
    raw["mcpAutoImports"][0]
        .as_object_mut()
        .unwrap()
        .remove("on");
    fs::create_dir_all(f.home.join("data")).unwrap();
    fs::write(
        f.home.join("data/settings.json"),
        serde_json::to_vec(&raw).unwrap(),
    )
    .unwrap();
    let settings = store
        .load_settings_migrating_mcp_auto_imports(&f.overview())
        .unwrap();
    assert_eq!(settings.mcp_sync_agents[&f.key()], ["claude-code"]);
    assert!(settings.mcp_auto_imports[0].on);
    assert_eq!(ids(&settings.mcp_auto_imports[0].targets), [f.local_id()]);
    // 写回盘上
    let again = store.load_settings().unwrap();
    assert_eq!(again.mcp_sync_agents, settings.mcp_sync_agents);
}

/// 另一个项目 B 的 Codex 配置（订阅进 proj 用的来源）
fn other_project(f: &Fixture, names: &[&str]) -> McpLocation {
    let dir = f._tree.dir("other/.codex");
    let path = dir.join("config.toml");
    let body: String = names
        .iter()
        .map(|n| format!("[mcp_servers.{n}]\ncommand = \"{n}\"\n"))
        .collect();
    fs::write(&path, body).unwrap();
    let key = format!("project:{}", dir.parent().unwrap().display());
    loc(&format!("{key}::codex"), "Codex", "codex", &key, &path)
}

#[test]
fn source_from_another_project_does_not_skip_its_own_agent() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let b = other_project(&f, &["b-old"]);
    let mut locations = f.locations();
    locations.push(b.clone());
    // 旧版：项目 B 的 Codex 配置订阅进 proj，新出现的写进 proj 的 Codex（跨域）
    let mut rules = vec![McpAutoImportRule {
        source: location_ref(&b),
        target_domain: f.key(),
        targets: vec![f.reference(&f.codex_id())],
        target_excluded: BTreeMap::new(),
        allow_cross_domain: true,
        baseline: Some(names(&["b-old"])),
        target_baselines: BTreeMap::new(),
        last_auto: None,
        on: true,
    }];
    let overview = scan(&locations);
    let mut picks = SyncAgents::new();
    fix_default_picks(&mut picks, &rules, &overview);
    assert_eq!(picks[&f.key()], ["codex"]);
    follow(&mut rules, &picks, &overview);
    assert_eq!(
        ids(&rules[0].targets),
        [f.codex_id()],
        "proj 的 Codex 不读 B 的配置，不算来源自家"
    );
    // 打开同样不跳过
    let mut fresh = Vec::new();
    set_source(&mut fresh, &mut picks, &overview, &f.key(), &b.id, true).unwrap();
    assert_eq!(ids(&fresh[0].targets), [f.codex_id()]);
}

#[test]
fn user_level_source_still_skips_its_own_agent_in_a_project() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    fs::write(
        f.home.join(".codex/config.toml"),
        "[mcp_servers.u]\ncommand = \"u\"\n",
    )
    .unwrap();
    let overview = f.overview();
    let mut picks: SyncAgents = [(f.key(), vec!["claude-code".into(), "codex".into()])].into();
    let mut rules = Vec::new();
    // 用户级的 Codex 订阅进项目：项目里的 Codex 本来就读用户级配置，只写 Claude Code 本地配置
    set_source(&mut rules, &mut picks, &overview, &f.key(), "codex", true).unwrap();
    assert_eq!(ids(&rules[0].targets), [f.local_id()]);
}

#[test]
fn move_and_add_wait_while_source_file_is_missing() {
    let f = Fixture::new();
    // Codex 的项目配置此刻不在（切了分支）：不按空集拍 baseline，旧目标先留着、新目标先不加
    let mut rules = vec![legacy_rule(&f, &f.codex_id(), &[&f.mcp_json_id()], &[])];
    let mut picks: SyncAgents = [(f.key(), vec!["claude-code".to_string()])].into();
    let overview = f.overview();
    assert!(!follow(&mut rules, &picks, &overview));
    assert_eq!(ids(&rules[0].targets), [f.mcp_json_id()]);
    rules[0].targets.clear();
    set_agent(
        &mut picks,
        &mut rules,
        &overview,
        &f.key(),
        "claude-code",
        true,
    )
    .unwrap();
    assert!(rules[0].targets.is_empty());
    assert!(rules[0].target_baselines.is_empty());
    // 打开开关同理：拒绝，不建规则
    let mut fresh = Vec::new();
    assert!(set_source(
        &mut fresh,
        &mut picks,
        &overview,
        &f.key(),
        &f.codex_id(),
        true
    )
    .is_err());
    assert!(fresh.is_empty());
    // 回来之后按那一刻拍 baseline：已有的不算新出现的
    f.codex(&["lint", "docs"]);
    assert!(follow(&mut rules, &picks, &f.overview()));
    assert_eq!(
        rules[0].target_baselines[&f.local_id()],
        names(&["docs", "lint"])
    );
}

#[test]
fn switch_on_fixes_the_scope_picks_first() {
    let f = Fixture::new();
    f.codex(&["lint"]);
    let overview = f.overview();
    let mut picks = SyncAgents::new();
    let mut rules = Vec::new();
    set_source(
        &mut rules,
        &mut picks,
        &overview,
        &f.key(),
        &f.codex_id(),
        true,
    )
    .unwrap();
    // 勾选按默认定下（全部），不是之后从规则推出来的「全部减自家」
    assert_eq!(picks[&f.key()], ["claude-code", "codex"]);
    assert!(!fix_default_picks(&mut picks, &rules, &overview));
}
