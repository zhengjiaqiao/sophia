//! 提交状态（#495、#492）：在临时目录里搭真实项目（`git init`、提交、`.gitignore`），看判断与改动、撤销
use super::*;
use crate::discovery::Env;
use crate::mcp::{
    auto_selections, discover_locations, execute_minding_keys, prepare, scan, McpAutoImportRule,
    McpLocationRef, McpSelection,
};
use crate::models::Harness;
use crate::test_support::{backups, TempTree};
use serde_json::json;
use std::fs;
use std::process::Command;

const TOKEN: &str = "ghp_S3cretValue0123456789";

fn harness(id: &str, name: &str) -> Harness {
    Harness {
        reads: Vec::new(),
        project_reads: Vec::new(),
        id: id.into(),
        display_name: name.into(),
        brand: id.into(),
        brand_name: name.into(),
        project_dir: None,
        global_dir: None,
        universal: false,
    }
}

/// 在 `dir` 里跑 git（不读本机的全局与系统配置）；没有 git 时为 None
fn git(dir: &Path, args: &[&str]) -> Option<()> {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@example.test")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@example.test")
        .output()
        .ok()?;
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    Some(())
}

/// 一台假电脑：主目录、一个 git 项目 `repo`、一个不是仓库的项目 `plain`（路径带空格）
struct World {
    t: TempTree,
    home: PathBuf,
    repo: PathBuf,
    plain: PathBuf,
}

impl World {
    fn new() -> Option<Self> {
        let t = TempTree::new();
        let home = t.dir("home");
        let repo = t.dir("my repo");
        let plain = t.dir("plain proj");
        git(&repo, &["init", "-q"])?;
        Some(Self {
            t,
            home,
            repo,
            plain,
        })
    }

    fn locations(&self) -> Vec<McpLocation> {
        let env = Env {
            apps: Vec::new(),
            home: self.home.clone(),
            vars: Default::default(),
        };
        let harnesses = [
            harness("claude-code", "Claude Code"),
            harness("cursor", "Cursor"),
        ];
        discover_locations(&env, &harnesses, &[self.repo.clone(), self.plain.clone()]).locations
    }

    fn domain(project: &Path) -> String {
        format!("project:{}", project.display())
    }

    fn id(project: &Path, tail: &str) -> String {
        format!("project:{}::{tail}", project.display())
    }

    fn view(&self) -> McpCommitView {
        commit_view(&scan(&self.locations()))
    }

    fn row(&self, name: &str) -> Option<McpCommitRow> {
        let domain = Self::domain(&self.repo);
        self.view()
            .rows
            .into_iter()
            .find(|r| r.domain == domain && r.name == name)
    }

    /// `~/.claude.json` 里这个项目那一段（本地配置）的服务
    fn local(&self, project: &Path, servers: serde_json::Value) {
        let text = json!({ "projects": { project.to_string_lossy(): { "mcpServers": servers } } });
        write(&self.home.join(".claude.json"), &text.to_string());
    }

    fn local_names(&self) -> Vec<String> {
        let text = fs::read_to_string(self.home.join(".claude.json")).unwrap_or_default();
        let value: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        value["projects"][self.repo.to_string_lossy().as_ref()]["mcpServers"]
            .as_object()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default()
    }

    fn team_names(&self) -> Vec<String> {
        names_in(&self.repo.join(".mcp.json"))
    }

    fn gitignore(&self) -> Option<String> {
        fs::read_to_string(self.repo.join(".gitignore")).ok()
    }
}

fn names_in(path: &Path) -> Vec<String> {
    let text = fs::read_to_string(path).unwrap_or_default();
    let value: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
    value["mcpServers"]
        .as_object()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default()
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn servers(value: serde_json::Value) -> String {
    serde_json::to_string_pretty(&json!({ "mcpServers": value })).unwrap()
}

fn keyed() -> serde_json::Value {
    json!({"command": "srv", "env": {"GITHUB_TOKEN": TOKEN}})
}

fn plain_def() -> serde_json::Value {
    json!({"command": "docs-srv", "args": ["--port", "3000"]})
}

fn undo(report: &mut McpReport) {
    let undo = report.take_undo().expect("改动进撤销");
    assert_eq!(undo_write(&undo).outcome, "undone");
}

macro_rules! world {
    () => {
        match World::new() {
            Some(w) => w,
            None => {
                eprintln!("没有 git，跳过");
                return;
            }
        }
    };
}

// ===== 判断 =====

#[cfg(unix)]
#[test]
fn only_git_projects_have_commit_rows() {
    let w = world!();
    if keyhint::in_repo(&w.plain) {
        eprintln!("临时目录在 git 仓库里，跳过");
        return;
    }
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"docs": plain_def()})),
    );
    write(
        &w.plain.join(".mcp.json"),
        &servers(json!({"docs": plain_def()})),
    );
    write(
        &w.home.join(".cursor/mcp.json"),
        &servers(json!({"docs": plain_def()})),
    );
    let view = w.view();
    // 用户级、不是仓库的项目都不出
    assert_eq!(view.repos, [World::domain(&w.repo)]);
    assert!(
        view.rows.iter().all(|r| r.domain == World::domain(&w.repo)),
        "{view:?}"
    );
    assert_eq!(view.rows.len(), 1);
}

#[cfg(unix)]
#[test]
fn claude_code_team_is_committed_local_is_not() {
    let w = world!();
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"team-docs": plain_def(), "github": keyed()})),
    );
    w.local(&w.repo, json!({"local-notes": plain_def()}));
    let team = w.row("team-docs").unwrap();
    assert!(team.committed);
    assert!(!team.keyed);
    assert!(!team.local_too);
    assert_eq!(team.parts.len(), 1);
    assert_eq!(team.parts[0].file, ".mcp.json");
    assert_eq!(
        team.off_blocked, None,
        "Claude Code 挪到本地配置，不受跟踪限制"
    );

    let local = w.row("local-notes").unwrap();
    assert!(!local.committed);
    assert!(local.parts[0].local);
    assert_eq!(local.on_blocked, None);

    // 像 API Key 的值、随仓库提交：浮层顶上那一句
    assert!(w.row("github").unwrap().keyed);
}

#[cfg(unix)]
#[test]
fn env_placeholders_are_not_api_keys() {
    let w = world!();
    write(
        &w.repo.join(".mcp.json"),
        &servers(
            json!({"brave": {"command": "srv", "env": {"BRAVE_API_KEY": "${BRAVE_API_KEY}"}}}),
        ),
    );
    let row = w.row("brave").unwrap();
    assert!(row.committed);
    assert!(!row.keyed, "${{VAR}} 占位不算");
}

#[cfg(unix)]
#[test]
fn keyed_only_counts_committed_copies() {
    let w = world!();
    // 只在本地配置里：不会进仓库，不提醒
    w.local(&w.repo, json!({"github": keyed()}));
    let row = w.row("github").unwrap();
    assert!(!row.committed);
    assert!(!row.keyed);
    assert!(
        row.local_keyed,
        "API Key 只留在这台电脑上：界面挂「只在本机」的钥匙"
    );
}

#[cfg(unix)]
#[test]
fn local_keyed_counts_local_and_ignored_copies_only() {
    let w = world!();
    // 随仓库提交的 .mcp.json 那份没有 API Key、本地那份有：整行随仓库提交，API Key 只在本机（#577）
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"notion": plain_def()})),
    );
    w.local(&w.repo, json!({"notion": keyed()}));
    let row = w.row("notion").unwrap();
    assert!(row.committed);
    assert!(!row.keyed);
    assert!(row.local_keyed);

    // 被 .gitignore 忽略的项目文件里的也算；随仓库提交的那份不算进 local_keyed
    write(&w.repo.join(".gitignore"), ".cursor/mcp.json\n");
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"sentry": keyed()})),
    );
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"notion": plain_def(), "github": keyed()})),
    );
    let sentry = w.row("sentry").unwrap();
    assert!(!sentry.committed);
    assert!(sentry.local_keyed);
    let github = w.row("github").unwrap();
    assert!(github.keyed);
    assert!(!github.local_keyed);
    assert!(!w.row("context7").is_some_and(|r| r.local_keyed));
}

// ===== Claude Code：本地配置 ⇄ .mcp.json =====

#[cfg(unix)]
#[test]
fn claude_code_moves_between_local_and_team_and_undoes() {
    let w = world!();
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"team-docs": plain_def()})),
    );
    w.local(&w.repo, json!({}));
    let before_team = fs::read(w.repo.join(".mcp.json")).unwrap();
    let before_local = fs::read(w.home.join(".claude.json")).unwrap();
    let locations = w.locations();
    let domain = World::domain(&w.repo);

    // 不提交：挪到本地配置
    let mut report = set_commit(&locations, &domain, "team-docs", false, backups()).unwrap();
    assert!(w.team_names().is_empty());
    assert_eq!(w.local_names(), ["team-docs"]);
    assert!(!w.row("team-docs").unwrap().committed);
    undo(&mut report);
    assert_eq!(fs::read(w.repo.join(".mcp.json")).unwrap(), before_team);
    assert_eq!(fs::read(w.home.join(".claude.json")).unwrap(), before_local);

    // 再挪过去、再挪回来：随仓库提交＝挪回 .mcp.json
    set_commit(&locations, &domain, "team-docs", false, backups()).unwrap();
    let mut back = set_commit(&locations, &domain, "team-docs", true, backups()).unwrap();
    assert_eq!(w.team_names(), ["team-docs"]);
    assert!(w.local_names().is_empty());
    assert!(w.row("team-docs").unwrap().committed);
    undo(&mut back);
    assert_eq!(w.local_names(), ["team-docs"]);
    assert!(w.team_names().is_empty());

    // 已经是那样的：什么都不做
    let same = set_commit(&locations, &domain, "team-docs", false, backups()).unwrap();
    assert!(same.entries.is_empty());
}

#[cfg(unix)]
#[test]
fn both_copies_count_as_committed_and_dropping_keeps_local() {
    let w = world!();
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"cardbox-db": plain_def()})),
    );
    w.local(&w.repo, json!({"cardbox-db": plain_def()}));
    let row = w.row("cardbox-db").unwrap();
    assert!(row.committed, "本地与 .mcp.json 各一份＝随仓库提交");
    assert!(row.local_too);
    assert_eq!(row.parts.len(), 2);

    let locations = w.locations();
    let mut report = set_commit(
        &locations,
        &World::domain(&w.repo),
        "cardbox-db",
        false,
        backups(),
    )
    .unwrap();
    assert!(w.team_names().is_empty(), "删掉 .mcp.json 那份");
    assert_eq!(w.local_names(), ["cardbox-db"], "留本地那份");
    undo(&mut report);
    assert_eq!(w.team_names(), ["cardbox-db"]);
}

// ===== 别的 agent：.gitignore =====

#[cfg(unix)]
#[test]
fn other_agents_toggle_a_single_gitignore_line() {
    let w = world!();
    write(&w.repo.join(".gitignore"), "node_modules/\n");
    let cursor = w.repo.join(".cursor/mcp.json");
    write(
        &cursor,
        &servers(json!({"cursor-rules": plain_def(), "other": plain_def()})),
    );
    let locations = w.locations();
    let domain = World::domain(&w.repo);
    assert!(w.row("cursor-rules").unwrap().committed);

    let mut off = set_commit(&locations, &domain, "cursor-rules", false, backups()).unwrap();
    assert_eq!(w.gitignore().unwrap(), "node_modules/\n.cursor/mcp.json\n");
    // 整个文件一起：同一个文件里的别的服务也不提交了
    assert!(!w.row("other").unwrap().committed);
    let row = w.row("cursor-rules").unwrap();
    assert!(!row.committed);
    assert_eq!(row.on_blocked, None, "单独一行精确匹配：能删掉");
    undo(&mut off);
    assert_eq!(w.gitignore().unwrap(), "node_modules/\n");

    // 改回：删掉那一行（开头带 `/` 的也认）
    write(
        &w.repo.join(".gitignore"),
        "/.cursor/mcp.json\nnode_modules/\n",
    );
    let mut on = set_commit(&locations, &domain, "cursor-rules", true, backups()).unwrap();
    assert_eq!(w.gitignore().unwrap(), "node_modules/\n");
    assert!(w.row("cursor-rules").unwrap().committed);
    undo(&mut on);
    assert_eq!(w.gitignore().unwrap(), "/.cursor/mcp.json\nnode_modules/\n");
}

#[cfg(unix)]
#[test]
fn tracked_files_cannot_stop_committing() {
    let w = world!();
    let cursor = w.repo.join(".cursor/mcp.json");
    write(&cursor, &servers(json!({"cursor-rules": plain_def()})));
    git(&w.repo, &["add", ".cursor/mcp.json"]).unwrap();
    git(&w.repo, &["commit", "-q", "-m", "init"]).unwrap();
    let row = w.row("cursor-rules").unwrap();
    assert!(row.committed);
    assert_eq!(
        row.off_blocked,
        Some(McpCommitBlock::Tracked {
            file: ".cursor/mcp.json".into()
        })
    );
    let locations = w.locations();
    let refused = set_commit(
        &locations,
        &World::domain(&w.repo),
        "cursor-rules",
        false,
        backups(),
    );
    assert!(refused.is_err());
    assert!(w.gitignore().is_none(), "不替用户加、也不 git rm");
}

#[cfg(unix)]
#[test]
fn wildcard_rules_are_not_edited() {
    let w = world!();
    write(&w.repo.join(".gitignore"), ".cursor/\n");
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"cursor-rules": plain_def()})),
    );
    let row = w.row("cursor-rules").unwrap();
    assert!(!row.committed);
    assert_eq!(
        row.on_blocked,
        Some(McpCommitBlock::Rule {
            file: ".cursor/mcp.json".into(),
            rule: ".cursor/".into()
        })
    );
    let locations = w.locations();
    assert!(set_commit(
        &locations,
        &World::domain(&w.repo),
        "cursor-rules",
        true,
        backups()
    )
    .is_err());
    assert_eq!(w.gitignore().unwrap(), ".cursor/\n");
}

#[cfg(unix)]
#[test]
fn exact_line_still_covered_by_another_rule_is_put_back() {
    let w = world!();
    // 最后生效的是精确的那一行，删了之后 `*.json` 仍管着它：退回原样、报那条规则
    write(&w.repo.join(".gitignore"), "*.json\n.cursor/mcp.json\n");
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"cursor-rules": plain_def()})),
    );
    assert_eq!(w.row("cursor-rules").unwrap().on_blocked, None);
    let locations = w.locations();
    let refused = set_commit(
        &locations,
        &World::domain(&w.repo),
        "cursor-rules",
        true,
        backups(),
    )
    .unwrap_err();
    assert!(refused.contains("*.json"), "{refused}");
    assert_eq!(w.gitignore().unwrap(), "*.json\n.cursor/mcp.json\n");
}

#[cfg(unix)]
#[test]
fn claude_code_local_into_an_ignored_mcp_json_also_drops_the_line() {
    let w = world!();
    // 以前 Sophia 加过的 `/.mcp.json`：挪回去还得删那一行，不然挪了也不提交
    write(&w.repo.join(".gitignore"), "/.mcp.json\n");
    w.local(&w.repo, json!({"local-notes": plain_def()}));
    let locations = w.locations();
    let mut on = set_commit(
        &locations,
        &World::domain(&w.repo),
        "local-notes",
        true,
        backups(),
    )
    .unwrap();
    assert_eq!(w.team_names(), ["local-notes"]);
    assert_eq!(w.gitignore().unwrap(), "");
    assert!(w.row("local-notes").unwrap().committed);
    undo(&mut on);
    assert_eq!(w.gitignore().unwrap(), "/.mcp.json\n");
    assert_eq!(w.local_names(), ["local-notes"]);

    // .mcp.json 被通配规则忽略：挪了也不提交，不能改
    write(&w.repo.join(".gitignore"), "*.json\n");
    let row = w.row("local-notes").unwrap();
    assert!(
        matches!(row.on_blocked, Some(McpCommitBlock::Rule { .. })),
        "{row:?}"
    );
}

// ===== 一行同时在几个 agent 里（产品负责人 2026-10-11：按行算，一次切换动这一行涉及的每个 agent） =====

#[cfg(unix)]
#[test]
fn one_row_in_claude_code_and_cursor_toggles_both_in_one_undo() {
    let w = world!();
    write(&w.repo.join(".gitignore"), "node_modules/\n");
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"team-docs": plain_def()})),
    );
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"team-docs": plain_def()})),
    );
    w.local(&w.repo, json!({}));
    let locations = w.locations();
    let domain = World::domain(&w.repo);
    let row = w.row("team-docs").unwrap();
    assert!(row.committed);
    assert_eq!(row.parts.len(), 2);

    // 不提交：Claude Code 挪到本地配置，Cursor 的文件加进同一个 .gitignore
    let mut off = set_commit(&locations, &domain, "team-docs", false, backups()).unwrap();
    assert!(off.commit_skipped.is_empty());
    assert!(w.team_names().is_empty());
    assert_eq!(w.local_names(), ["team-docs"]);
    assert_eq!(w.gitignore().unwrap(), "node_modules/\n.cursor/mcp.json\n");
    assert!(!w.row("team-docs").unwrap().committed);
    undo(&mut off);
    assert_eq!(w.team_names(), ["team-docs"]);
    assert!(w.local_names().is_empty());
    assert_eq!(w.gitignore().unwrap(), "node_modules/\n");

    // 再改成不提交、再改回：两家各自恢复，一次撤销回到不提交
    set_commit(&locations, &domain, "team-docs", false, backups()).unwrap();
    let mut on = set_commit(&locations, &domain, "team-docs", true, backups()).unwrap();
    assert_eq!(w.team_names(), ["team-docs"]);
    assert!(w.local_names().is_empty());
    assert_eq!(w.gitignore().unwrap(), "node_modules/\n");
    assert!(w.row("team-docs").unwrap().committed);
    undo(&mut on);
    assert_eq!(w.local_names(), ["team-docs"]);
    assert_eq!(w.gitignore().unwrap(), "node_modules/\n.cursor/mcp.json\n");
}

#[cfg(unix)]
#[test]
fn agents_that_cannot_follow_are_skipped_not_blocking() {
    let w = world!();
    // Cursor 的文件已被跟踪：改成不提交时只挪 Claude Code，Cursor 跳过并说明
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"docs": plain_def()})),
    );
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"docs": plain_def()})),
    );
    git(&w.repo, &["add", ".cursor/mcp.json"]).unwrap();
    git(&w.repo, &["commit", "-q", "-m", "init"]).unwrap();
    w.local(&w.repo, json!({}));
    let locations = w.locations();
    let domain = World::domain(&w.repo);
    let row = w.row("docs").unwrap();
    assert_eq!(row.off_blocked, None, "还有能做的，不禁用整体");
    let report = set_commit(&locations, &domain, "docs", false, backups()).unwrap();
    assert_eq!(
        report.commit_skipped,
        [McpCommitBlock::Tracked {
            file: ".cursor/mcp.json".into()
        }]
    );
    assert_eq!(w.local_names(), ["docs"]);
    assert!(w.gitignore().is_none());

    // Cursor 被通配规则忽略：改回随仓库提交时只挪 Claude Code，Cursor 跳过
    let w = world!();
    write(&w.repo.join(".gitignore"), ".cursor/\n");
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"docs": plain_def()})),
    );
    w.local(&w.repo, json!({"docs": plain_def()}));
    let locations = w.locations();
    let row = w.row("docs").unwrap();
    assert!(!row.committed);
    assert_eq!(row.on_blocked, None);
    let report = set_commit(&locations, &World::domain(&w.repo), "docs", true, backups()).unwrap();
    assert!(matches!(
        report.commit_skipped.as_slice(),
        [McpCommitBlock::Rule { rule, .. }] if rule == ".cursor/"
    ));
    assert_eq!(w.team_names(), ["docs"]);
    assert_eq!(w.gitignore().unwrap(), ".cursor/\n");
}

// ===== #492：写成之后改为不提交、勾了不随仓库提交 =====

#[cfg(unix)]
#[test]
fn uncommit_written_moves_claude_code_and_ignores_others_in_one_undo() {
    let w = world!();
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"github": keyed()})),
    );
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"github": keyed()})),
    );
    let locations = w.locations();
    let items = [
        McpRemoveItem {
            location_id: World::id(&w.repo, "claude-code"),
            name: "github".into(),
        },
        McpRemoveItem {
            location_id: World::id(&w.repo, "cursor"),
            name: "github".into(),
        },
    ];
    let mut report = uncommit_written(&locations, &items, &[], backups());
    assert_eq!(report.gitignore_failed, None);
    assert!(w.team_names().is_empty());
    assert_eq!(w.local_names(), ["github"]);
    assert_eq!(w.gitignore().unwrap(), ".cursor/mcp.json\n");
    assert!(!w.row("github").unwrap().committed);
    undo(&mut report);
    assert_eq!(w.team_names(), ["github"]);
    assert!(w.gitignore().is_none(), "新建的 .gitignore 删掉");
}

#[cfg(unix)]
#[test]
fn unticked_commit_box_moves_claude_code_written_copies_to_local() {
    let w = world!();
    write(
        &w.home.join(".cursor/mcp.json"),
        &servers(json!({"github": keyed()})),
    );
    let locations = w.locations();
    let team = World::id(&w.repo, "claude-code");
    let sel = [McpSelection {
        source_id: "cursor".into(),
        name: "github".into(),
        target_id: team.clone(),
    }];
    // 勾了「不随仓库提交」：Claude Code 不加 /.mcp.json，记下来交给命令层挪到本地配置
    let mut report = execute_minding_keys(prepare(&locations, &sel), true, true, backups());
    assert_eq!(report.uncommit_local, [team]);
    assert!(w.gitignore().is_none());
    move_written_to_local(&locations, &mut report, backups());
    assert!(w.team_names().is_empty());
    assert_eq!(w.local_names(), ["github"]);
    // 一次撤销：本地那份拿掉，.mcp.json 回到写前（新建的删掉）
    undo(&mut report);
    assert!(w.local_names().is_empty());
    assert!(!w.repo.join(".mcp.json").exists());
}

#[cfg(unix)]
#[test]
fn write_then_uncommit_then_one_undo_restores_every_file_byte_for_byte() {
    let w = world!();
    // 审查 B1：格子写入 → 「改为不提交」 → 撤销。命令层把后一步并进那次写入的撤销（`McpUndo::absorb`），撤一次全部回去
    write(
        &w.home.join(".cursor/mcp.json"),
        &servers(json!({"github": keyed()})),
    );
    write(&w.home.join(".claude.json"), "{\n  \"numStartups\": 3\n}\n");
    let before_local = fs::read(w.home.join(".claude.json")).unwrap();
    let locations = w.locations();
    let team = World::id(&w.repo, "claude-code");
    let cursor = World::id(&w.repo, "cursor");
    let sel = |target: &str| McpSelection {
        source_id: "cursor".into(),
        name: "github".into(),
        target_id: target.into(),
    };
    let mut written = execute_minding_keys(
        prepare(&locations, &[sel(&team), sel(&cursor)]),
        true,
        false,
        backups(),
    );
    assert_eq!(written.ignorable.len(), 2, "{:?}", written.entries);
    let mut undo = written.take_undo().expect("写入的撤销");
    let created = undo.created_untouched();
    let items: Vec<McpRemoveItem> = [&team, &cursor]
        .iter()
        .map(|id| McpRemoveItem {
            location_id: (*id).clone(),
            name: "github".into(),
        })
        .collect();
    let mut uncommitted = uncommit_written(&locations, &items, &created, backups());
    assert_eq!(uncommitted.gitignore_failed, None);
    assert_eq!(w.local_names(), ["github"]);
    // 审查 D3：这次写入新建的 .mcp.json 挪空了，一并删掉
    assert!(!w.repo.join(".mcp.json").exists());
    assert_eq!(w.gitignore().unwrap(), ".cursor/mcp.json\n");
    undo.absorb_next(uncommitted.take_undo().expect("改为不提交的撤销"))
        .expect("中间没人动过，接得上");
    assert_eq!(undo_write(&undo).outcome, "undone");
    assert!(!w.repo.join(".mcp.json").exists());
    assert!(!w.repo.join(".cursor/mcp.json").exists());
    assert!(w.gitignore().is_none());
    assert_eq!(fs::read(w.home.join(".claude.json")).unwrap(), before_local);
}

#[cfg(unix)]
#[test]
fn a_hand_edit_between_write_and_uncommit_is_never_undone_away() {
    let w = world!();
    // 二轮审查：写入 → 用户手改同一个 .mcp.json（加了自己的服务）→ 「改为不提交」→ 撤销。中间的改动不能被撤掉
    write(
        &w.home.join(".cursor/mcp.json"),
        &servers(json!({"github": keyed()})),
    );
    write(&w.home.join(".claude.json"), "{\n  \"numStartups\": 3\n}\n");
    let locations = w.locations();
    let team = World::id(&w.repo, "claude-code");
    let sel = [McpSelection {
        source_id: "cursor".into(),
        name: "github".into(),
        target_id: team.clone(),
    }];
    let mut written = execute_minding_keys(prepare(&locations, &sel), true, false, backups());
    let mut undo = written.take_undo().expect("写入的撤销");
    // 用户自己加了一个服务
    let mine = "{\n  \"mcpServers\": {\n    \"github\": {\"command\": \"npx\", \"env\": {\"GITHUB_TOKEN\": \"ghp_1234567890abcdefghijklmnopqrstuvwxyz\"}},\n    \"mine\": {\"command\": \"me\"}\n  }\n}\n";
    write(&w.repo.join(".mcp.json"), mine);
    // 新建之后被改过：不再当这次新建的空壳（挪空了也不删）
    assert!(undo.created_untouched().is_empty());
    let items = [McpRemoveItem {
        location_id: team.clone(),
        name: "github".into(),
    }];
    let mut uncommitted = uncommit_written(&locations, &items, &[], backups());
    assert_eq!(w.team_names(), ["mine"]);
    assert_eq!(w.local_names(), ["github"]);
    let after_hand_edit = undo.clone();
    // 接不上：退回给调用方单独登记，写入那条不动
    let step = uncommitted.take_undo().expect("改为不提交的撤销");
    let step = undo.absorb_next(step).expect_err("中间被改过，不并");
    assert_eq!(undo, after_hand_edit);
    // 同一次操作内部的并（`absorb`）遇到同样的情况：这条撤销作废，不给抹掉别人改动的撤销
    let mut merged = undo.clone();
    merged.absorb(step.clone());
    assert!(merged.blocked);
    // 单独撤这一步：.mcp.json 回到手改后的样子，用户的服务还在
    assert_eq!(undo_write(&step).outcome, "undone");
    assert_eq!(fs::read_to_string(w.repo.join(".mcp.json")).unwrap(), mine);
    assert!(w.local_names().is_empty());
    // 写入那条（命令层已作废）就算拿来撤，也因文件写后被改过整体拒绝，不删用户的文件
    assert_eq!(undo_write(&undo).outcome, "changed");
    assert_eq!(fs::read_to_string(w.repo.join(".mcp.json")).unwrap(), mine);
}

#[cfg(unix)]
#[test]
fn an_existing_mcp_json_emptied_by_a_move_is_kept() {
    let w = world!();
    // 原本就有的 .mcp.json 挪空了不删（审查 D3）
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"only": plain_def()})),
    );
    w.local(&w.repo, json!({}));
    let locations = w.locations();
    set_commit(
        &locations,
        &World::domain(&w.repo),
        "only",
        false,
        backups(),
    )
    .unwrap();
    assert!(w.repo.join(".mcp.json").exists());
    assert!(w.team_names().is_empty());
}

#[cfg(unix)]
#[test]
fn moves_carry_the_original_text_and_follow_the_target_layout() {
    let w = world!();
    // 审查 D2：按原文挪——键序、值原样，不重新序列化；多行的按目标那一层的缩进重排，紧凑一行的挤成一行
    let team = "{\n    \"mcpServers\": {\n        \"zed\": {\n            \"command\": \"z\",\n            \"env\": {\"ZETA\": \"1\", \"ALPHA\": \"2\"},\n            \"args\": [\"--b\",   \"--a\"]\n        }\n    }\n}\n";
    write(&w.repo.join(".mcp.json"), team);
    let local = format!(
        "{{\n  \"numStartups\": 3,\n  \"projects\": {{\n    \"{}\": {{\n      \"mcpServers\": {{\n        \"kept\": {{\"command\": \"k\"}}\n      }}\n    }}\n  }}\n}}\n",
        w.repo.display()
    );
    write(&w.home.join(".claude.json"), &local);
    let locations = w.locations();
    let domain = World::domain(&w.repo);
    set_commit(&locations, &domain, "zed", false, backups()).unwrap();
    let text = fs::read_to_string(w.home.join(".claude.json")).unwrap();
    // 行首按目标那一层重排（zed 那一行在 8 格），原文里续行比它多出的那段缩进照留
    let expected = "        \"zed\": {\n            \"command\": \"z\",\n            \"env\": {\"ZETA\": \"1\", \"ALPHA\": \"2\"},\n            \"args\": [\"--b\",   \"--a\"]\n        }";
    assert!(text.contains(expected), "{text}");
    assert!(
        text.starts_with("{\n  \"numStartups\": 3,"),
        "别处原样：{text}"
    );
    // 挪回去：目标 .mcp.json 是新建的（原来那份挪空了还在、是空的 mcpServers），照它的排版
    set_commit(&locations, &domain, "zed", true, backups()).unwrap();
    let back = fs::read_to_string(w.repo.join(".mcp.json")).unwrap();
    assert!(
        back.contains("\"env\": {\"ZETA\": \"1\", \"ALPHA\": \"2\"}"),
        "{back}"
    );

    // 紧凑一行的目标：挤成一行，键序不变
    let w = world!();
    write(
        &w.repo.join(".mcp.json"),
        "{\n  \"mcpServers\": {\n    \"zed\": {\n      \"command\": \"z\",\n      \"env\": {\"ZETA\": \"1\", \"ALPHA\": \"2\"}\n    }\n  }\n}\n",
    );
    let compact = format!(
        "{{\"projects\":{{\"{}\":{{\"mcpServers\":{{\"kept\":{{\"command\":\"k\"}}}}}}}}}}",
        w.repo.display()
    );
    write(&w.home.join(".claude.json"), &compact);
    let locations = w.locations();
    set_commit(&locations, &World::domain(&w.repo), "zed", false, backups()).unwrap();
    let text = fs::read_to_string(w.home.join(".claude.json")).unwrap();
    assert!(!text.contains('\n'), "{text}");
    assert!(
        text.contains("\"zed\":{\"command\":\"z\",\"env\":{\"ZETA\":\"1\",\"ALPHA\":\"2\"}}"),
        "{text}"
    );

    // 二轮审查：整个文件写在一行、要插的那一层是空的（`mcpServers: {}`）或还没有，同样照紧凑写
    for empty_layer in [true, false] {
        let w = world!();
        write(
            &w.repo.join(".mcp.json"),
            "{\n  \"mcpServers\": {\n    \"zed\": {\n      \"command\": \"z\"\n    }\n  }\n}\n",
        );
        let local = if empty_layer {
            format!(
                "{{\"projects\":{{\"{}\":{{\"mcpServers\":{{}}}}}}}}",
                w.repo.display()
            )
        } else {
            "{\"numStartups\":3}".to_owned()
        };
        write(&w.home.join(".claude.json"), &local);
        let locations = w.locations();
        set_commit(&locations, &World::domain(&w.repo), "zed", false, backups()).unwrap();
        let text = fs::read_to_string(w.home.join(".claude.json")).unwrap();
        assert!(!text.contains('\n'), "{text}");
        assert!(text.contains("\"zed\":{\"command\":\"z\"}"), "{text}");
    }
}

#[cfg(unix)]
#[test]
fn an_unanchored_file_name_line_is_a_rule_not_a_single_line() {
    let w = world!();
    // 审查 B2：没锚定的 `.mcp.json` 连子目录里的同名文件一起管，删了它子目录的也不再被忽略——当通配规则，不删
    write(&w.repo.join(".gitignore"), ".mcp.json\n");
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"docs": plain_def()})),
    );
    let row = w.row("docs").unwrap();
    assert!(!row.committed);
    assert_eq!(
        row.on_blocked,
        Some(McpCommitBlock::Rule {
            file: ".mcp.json".into(),
            rule: ".mcp.json".into()
        })
    );
    let locations = w.locations();
    assert!(set_commit(&locations, &World::domain(&w.repo), "docs", true, backups()).is_err());
    assert_eq!(w.gitignore().unwrap(), ".mcp.json\n");
    // 锚在项目根的 `/.mcp.json`：能删
    write(&w.repo.join(".gitignore"), "/.mcp.json\n");
    assert_eq!(w.row("docs").unwrap().on_blocked, None);
}

#[cfg(unix)]
#[test]
fn turning_commit_back_on_counts_other_keyed_servers_in_the_whole_file() {
    let w = world!();
    // 审查 D4：删掉 .gitignore 那一行时整个文件一起提交——同文件里带 API Key 的服务都算上
    write(&w.repo.join(".gitignore"), ".cursor/mcp.json\n");
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"docs": plain_def(), "github": keyed(), "slack": keyed()})),
    );
    let row = w.row("docs").unwrap();
    assert!(!row.committed);
    assert!(row.parts[0].unignore);
    assert_eq!(row.parts[0].rule.as_deref(), Some(".cursor/mcp.json"));
    assert_eq!(row.on_keyed_others, 2);
    // 只算别的服务：这一行自己带 API Key 时不算它（#599）
    assert_eq!(w.row("github").unwrap().on_keyed_others, 1);
    // 被通配规则管着的改不回，不算
    write(&w.repo.join(".gitignore"), ".cursor/\n");
    let row = w.row("docs").unwrap();
    assert!(!row.parts[0].unignore);
    assert_eq!(row.on_keyed_others, 0);
    // Claude Code 只在本地配置里、带密钥：挪回 .mcp.json 只动它自己，没有别的
    w.local(&w.repo, json!({"notes": keyed()}));
    assert_eq!(w.row("notes").unwrap().on_keyed_others, 0);
}

// ===== 合成一列之后的老数据：自动同步规则 =====

fn rule(source: &McpLocation, target: &McpLocation) -> McpAutoImportRule {
    let r = |l: &McpLocation| McpLocationRef {
        id: l.id.clone(),
        harness_id: l.harness_id.clone(),
        domain: l.domain.clone(),
        path: l.path.clone(),
        selector: l.selector.clone(),
    };
    McpAutoImportRule {
        source: r(source),
        target_domain: target.domain.clone(),
        targets: vec![r(target)],
        target_excluded: Default::default(),
        allow_cross_domain: true,
        baseline: Some(Default::default()),
        target_baselines: Default::default(),
        last_auto: None,
        on: true,
    }
}

#[cfg(unix)]
#[test]
fn old_rules_keep_their_targets_and_skip_what_the_merged_column_already_has() {
    let w = world!();
    write(
        &w.home.join(".cursor/mcp.json"),
        &servers(json!({"docs": plain_def(), "fresh": plain_def()})),
    );
    // 本地配置里已有 docs：合成一列后这一格是 ●，.mcp.json 那条老规则不再往 .mcp.json 写第二份
    w.local(&w.repo, json!({"docs": plain_def()}));
    let locations = w.locations();
    let at = |id: &str| locations.iter().find(|l| l.id == id).unwrap().clone();
    let source = at("cursor");
    let team = at(&World::id(&w.repo, "claude-code"));
    let local = at(&World::id(&w.repo, "claude-code:local"));
    let overview = scan(&locations);

    let to_team = auto_selections(&overview, &[rule(&source, &team)]);
    let names: Vec<_> = to_team.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["fresh"], "{to_team:?}");
    assert!(to_team.iter().all(|s| s.target_id == team.id));

    // 以前选本地配置的规则：位置 id 没变，照旧写进本地配置（不提交），不改成 .mcp.json
    let to_local = auto_selections(&overview, &[rule(&source, &local)]);
    let names: Vec<_> = to_local.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["fresh"]);
    assert!(to_local.iter().all(|s| s.target_id == local.id));
    let _ = &w.t;
}

// ===== 性能（#495 审查 D1）：10 个 git 项目，扫描后算一次提交状态要多久。手动跑：
// cargo test -p sophia-core --lib commit_view_timing -- --ignored --nocapture =====

#[cfg(unix)]
#[test]
#[ignore]
fn commit_view_timing_for_ten_projects() {
    let t = TempTree::new();
    let home = t.dir("home");
    let mut projects = Vec::new();
    let mut local = serde_json::Map::new();
    for i in 0..10 {
        let p = t.dir(&format!("proj {i}"));
        if git(&p, &["init", "-q"]).is_none() {
            eprintln!("没有 git，跳过");
            return;
        }
        write(&p.join(".gitignore"), "node_modules/\n");
        write(
            &p.join(".mcp.json"),
            &servers(json!({"a": plain_def(), "b": keyed(), "c": plain_def()})),
        );
        write(
            &p.join(".cursor/mcp.json"),
            &servers(json!({"a": plain_def(), "d": keyed()})),
        );
        git(&p, &["add", ".mcp.json"]).unwrap();
        local.insert(
            p.to_string_lossy().into_owned(),
            json!({"mcpServers": {"e": plain_def()}}),
        );
        projects.push(p);
    }
    write(
        &home.join(".claude.json"),
        &json!({ "projects": local }).to_string(),
    );
    let env = Env {
        apps: Vec::new(),
        home: home.clone(),
        vars: Default::default(),
    };
    let harnesses = [
        harness("claude-code", "Claude Code"),
        harness("cursor", "Cursor"),
    ];
    let locations = discover_locations(&env, &harnesses, &projects).locations;
    let overview = scan(&locations);
    let runs = 3;
    let started = std::time::Instant::now();
    let mut rows = 0;
    for _ in 0..runs {
        rows = commit_view(&overview).rows.len();
    }
    let each = started.elapsed() / runs;
    eprintln!("commit_view：10 个 git 项目、{rows} 行，每次 {each:?}");
    assert_eq!(rows, 50);
}

// ===== #551：改成「不提交」时的挪动核实、回滚如实、本地配置的项目键 =====

/// 模拟运行中的 Claude Code：手里是旧的 ~/.claude.json，一看到文件被别人改了就用旧内容整份写回（读-改-写丢更新）。
/// 挪进本地配置的那份被冲掉时，`.mcp.json` 那份不能照删、删了的要放回（#551 ①，审查者的复现）。写回在挪动的两个
/// 核实之前各同步做一遍：另起线程去冲，线程没赶在最后一次核实之前动手时谁也防不住，测试就会偶发失败
#[cfg(unix)]
#[test]
fn stale_writer_does_not_lose_moved_server() {
    for at in [MoveStage::TargetWritten, MoveStage::SourceRemoved] {
        let w = world!();
        write(
            &w.repo.join(".mcp.json"),
            &servers(json!({"team-docs": plain_def()})),
        );
        w.local(&w.repo, json!({}));
        let claude = w.home.join(".claude.json");
        let stale = fs::read(&claude).unwrap();
        let locations = w.locations();
        let domain = World::domain(&w.repo);
        let stages = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let seen = stages.clone();
        let result = with_move_hook(
            move |stage| {
                seen.borrow_mut().push(stage);
                if stage == at && fs::read(&claude).unwrap() != stale {
                    let tmp = claude.with_file_name(".claude.json.stale");
                    fs::write(&tmp, &stale).unwrap();
                    fs::rename(&tmp, &claude).unwrap();
                }
            },
            || set_commit(&locations, &domain, "team-docs", false, backups()),
        );
        assert_eq!(stages.borrow().last(), Some(&at), "没走到 {at:?}");
        // 本地配置被冲回旧样子：服务只能留在 .mcp.json，并且照实报没改成
        assert_eq!(w.team_names(), ["team-docs"], "{at:?} 服务丢了：{result:?}");
        assert!(w.local_names().is_empty(), "{at:?}");
        assert!(result.is_err(), "{at:?} 没改成却报成功");
    }
}

/// 中途失败、退回时文件已被别人改过（退不回）：照实说哪个文件改了没退回，不说成未改动（#551 ②）。
/// `.gitignore` 是个文件夹，Cursor 那份加不进去；挪进本地配置之后别的程序又往 ~/.claude.json 写了自己的东西
#[cfg(unix)]
#[test]
fn rollback_that_fails_is_reported() {
    let w = world!();
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"team-docs": plain_def()})),
    );
    write(
        &w.repo.join(".cursor/mcp.json"),
        &servers(json!({"team-docs": plain_def()})),
    );
    w.local(&w.repo, json!({}));
    fs::create_dir(w.repo.join(".gitignore")).unwrap();
    let row = w.row("team-docs").expect("有这一行");
    assert!(row.committed && row.off_blocked.is_none(), "{row:?}");
    let claude = w.home.join(".claude.json");
    let team = w.repo.join(".mcp.json");
    // .mcp.json 那份删掉之后（挪完了），别的程序往 ~/.claude.json 加一个键（挪进去的那份还在）
    let wrote = std::rc::Rc::new(std::cell::Cell::new(false));
    let (c2, t2, w2) = (claude.clone(), team.clone(), wrote.clone());
    let result = with_move_hook(
        move |stage| {
            if stage != MoveStage::SourceRemoved || names_in(&t2).contains(&"team-docs".to_string())
            {
                return;
            }
            let mut value: serde_json::Value =
                serde_json::from_slice(&fs::read(&c2).unwrap()).unwrap();
            value["numStartups"] = json!(1);
            let tmp = c2.with_file_name(".claude.json.other");
            fs::write(&tmp, value.to_string()).unwrap();
            fs::rename(&tmp, &c2).unwrap();
            w2.set(true);
        },
        || {
            set_commit(
                &w.locations(),
                &World::domain(&w.repo),
                "team-docs",
                false,
                backups(),
            )
        },
    );
    assert!(wrote.get(), "没等到挪动");
    let error = result.expect_err(".gitignore 写不进去");
    // 退不回：说出 ~/.claude.json 改了没退回，不只进日志
    assert!(error.contains(".claude.json"), "{error}");
    assert_eq!(w.local_names(), ["team-docs"], "服务还在本地配置里");
}

/// 经软链接路径加的项目：本地配置的项目键用 Claude Code 认的物理路径；~/.claude.json 里已有同一处的键就用那个键
/// （#551 ③）
#[cfg(unix)]
#[test]
fn local_config_keys_by_real_path() {
    let w = world!();
    let link = w.t.root().join("repo link");
    w.t.link(&link, &w.repo);
    write(
        &w.repo.join(".mcp.json"),
        &servers(json!({"team-docs": plain_def()})),
    );
    let env = Env {
        apps: Vec::new(),
        home: w.home.clone(),
        vars: Default::default(),
    };
    let harnesses = [harness("claude-code", "Claude Code")];
    let selector = || {
        discover_locations(&env, &harnesses, std::slice::from_ref(&link))
            .locations
            .into_iter()
            .find_map(|l| l.selector)
            .expect("本地配置")
    };
    let real = w.repo.to_string_lossy().into_owned();
    // 没有记录：用物理路径
    assert_eq!(selector(), real);
    // 只记着软链接那个写法（旧数据）：沿用它
    w.local(&link, json!({}));
    assert_eq!(selector(), link.to_string_lossy());
    // 两个都有：用物理路径那个（Claude Code 读的是它）
    let text = json!({"projects": {link.to_string_lossy(): {}, &real: {"mcpServers": {}}}});
    write(&w.home.join(".claude.json"), &text.to_string());
    assert_eq!(selector(), real);
    // 改成不提交：挪到物理路径那一段，Claude Code 读得到
    write(&w.home.join(".claude.json"), "{}");
    let locations = discover_locations(&env, &harnesses, std::slice::from_ref(&link)).locations;
    set_commit(
        &locations,
        &World::domain(&link),
        "team-docs",
        false,
        backups(),
    )
    .unwrap();
    assert_eq!(w.local_names(), ["team-docs"]);
    assert!(names_in(&w.repo.join(".mcp.json")).is_empty());
}
