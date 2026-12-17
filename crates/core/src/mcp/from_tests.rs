//! 扫描结果里每一条带上它从哪来（#712）：对上随包榜单快照的才有，按定义认、不按名字认，
//! 同名的几份各认各的
use super::*;
use crate::test_support::TempTree;

fn location(id: &str, label: &str, harness_id: &str, path: PathBuf) -> McpLocation {
    McpLocation {
        id: id.into(),
        label: label.into(),
        harness_id: harness_id.into(),
        domain: "global".into(),
        path,
        selector: None,
        matrix_hidden: false,
        mirrors: Vec::new(),
    }
}

fn from_at<'a>(overview: &'a McpOverview, source: &str, name: &str) -> Option<&'a McpFrom> {
    overview
        .entries
        .iter()
        .find(|e| e.source_id == source && e.name == name)
        .expect("entry")
        .from
        .as_ref()
}

#[test]
fn entries_carry_where_they_come_from() {
    let t = TempTree::new();
    let root = t.root();
    let claude = root.join(".claude.json");
    let codex = root.join("config.toml");
    fs::write(
        &claude,
        r#"{"mcpServers": {
            "playwright": {"command": "npx", "args": ["@playwright/mcp@latest"]},
            "docs": {"type": "http", "url": "https://mcp.supabase.com/mcp"},
            "mine": {"command": "node", "args": ["/srv/server.js"]}
        }}"#,
    )
    .unwrap();
    // 同名、定义不同：各认各的（名字叫 playwright 也不算）
    fs::write(
        &codex,
        "[mcp_servers.playwright]\ncommand = \"node\"\nargs = [\"/srv/playwright.js\"]\n",
    )
    .unwrap();
    let locations = vec![
        location("claude", "Claude Code · User MCPs", "claude-code", claude),
        location("codex", "Codex", "codex", codex),
    ];
    let overview = scan(&locations);

    let playwright = from_at(&overview, "claude", "playwright").unwrap();
    assert_eq!(
        (
            playwright.label.as_str(),
            playwright.github,
            playwright.id.as_str()
        ),
        ("microsoft", true, "microsoft/playwright-mcp")
    );
    assert_eq!(
        from_at(&overview, "claude", "docs").unwrap().label,
        "supabase"
    );
    assert_eq!(from_at(&overview, "claude", "mine"), None);
    assert_eq!(from_at(&overview, "codex", "playwright"), None);
}
