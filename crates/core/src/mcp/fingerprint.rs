//! 被盯的配置文件（MCP 自动引入规则涉及的那几份）里 Sophia 读到的那部分的指纹（#574 后续）：
//! 文件监视收到事件时比它，没变就不刷新。
//!
//! `~/.claude.json` 由 Claude Code 每分钟写好几次，多半只改 `pluginUsage` 这类统计；只取 Sophia 读的：
//! 根的 `mcpServers`（`parse_json`）、`projects` 的键（项目候选，`discovery::claude_recorded_projects`）
//! 与各项目的 `mcpServers`。根、`projects`、某个项目不是对象这类读出来会报错的写法也在指纹里。
//! 别的文件（`config.toml`、项目里的 `.mcp.json` 等）整份算。
use super::NoDuplicates;
use serde_json::{Map, Value};
use std::hash::{Hash, Hasher};
use std::path::Path;

/// 这份文件里 Sophia 读到的那部分的指纹；认不出（不是合法 JSON、有重复键）返回 None，调用方按「变了」处理。
/// 指纹只在同一个进程里比较
pub fn watched_fingerprint(path: &Path, bytes: &[u8]) -> Option<u64> {
    if path.file_name().is_none_or(|name| name != ".claude.json") {
        return Some(hash(bytes));
    }
    serde_json::from_slice::<NoDuplicates>(bytes).ok()?;
    let root: Value = serde_json::from_slice(bytes).ok()?;
    let Value::Object(root) = root else {
        return None;
    };
    let mut read = Map::new();
    if let Some(servers) = root.get("mcpServers") {
        read.insert("mcpServers".into(), servers.clone());
    }
    if let Some(projects) = root.get("projects") {
        let projects = match projects {
            Value::Object(projects) => Value::Object(
                projects
                    .iter()
                    .map(|(key, project)| (key.clone(), servers_of(project)))
                    .collect(),
            ),
            // 不是对象：读的时候报错，原样记下
            other => other.clone(),
        };
        read.insert("projects".into(), projects);
    }
    Some(hash(Value::Object(read).to_string().as_bytes()))
}

/// 一个项目里读的那部分：是对象时只留 `mcpServers`（有才留，没有与 `null` 读出来不一样），不是对象时原样
fn servers_of(project: &Value) -> Value {
    match project {
        Value::Object(project) => Value::Object(
            project
                .get("mcpServers")
                .map(|servers| ("mcpServers".to_string(), servers.clone()))
                .into_iter()
                .collect(),
        ),
        other => other.clone(),
    }
}

fn hash(bytes: &[u8]) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn claude(json: &str) -> Option<u64> {
        watched_fingerprint(Path::new("/h/.claude.json"), json.as_bytes())
    }

    /// Claude Code 平常的写入只改统计：指纹不变
    #[test]
    fn claude_json_stats_do_not_count() {
        let before = claude(
            r#"{"pluginUsage":{"a":1},"numStartups":3,"mcpServers":{"docs":{"command":"docs"}},
                "projects":{"/p":{"lastCost":1.5,"mcpServers":{}}}}"#,
        );
        let after = claude(
            r#"{"pluginUsage":{"a":2,"b":1},"numStartups":4,"mcpServers":{"docs":{"command":"docs"}},
                "projects":{"/p":{"lastCost":2.0,"lastSessionId":"x","mcpServers":{}}}}"#,
        );
        assert!(before.is_some());
        assert_eq!(before, after);
    }

    /// Sophia 读的几处任一处变了：指纹变
    #[test]
    fn claude_json_read_parts_count() {
        let base =
            r#"{"mcpServers":{"docs":{"command":"docs"}},"projects":{"/p":{"mcpServers":{}}}}"#;
        let changed = [
            // 用户级的服务
            r#"{"mcpServers":{"docs":{"command":"other"}},"projects":{"/p":{"mcpServers":{}}}}"#,
            // 新的项目键（项目候选）
            r#"{"mcpServers":{"docs":{"command":"docs"}},"projects":{"/p":{"mcpServers":{}},"/q":{}}}"#,
            // 项目里的本地服务
            r#"{"mcpServers":{"docs":{"command":"docs"}},"projects":{"/p":{"mcpServers":{"x":{"url":"https://x"}}}}}"#,
            // 项目没了 mcpServers 与 mcpServers 是 null 读出来不一样
            r#"{"mcpServers":{"docs":{"command":"docs"}},"projects":{"/p":{}}}"#,
            r#"{"mcpServers":{"docs":{"command":"docs"}},"projects":{"/p":{"mcpServers":null}}}"#,
            // 项目不是对象（读时报错）
            r#"{"mcpServers":{"docs":{"command":"docs"}},"projects":{"/p":null}}"#,
            r#"{"mcpServers":{"docs":{"command":"docs"}}}"#,
        ];
        let mut seen = vec![claude(base).unwrap()];
        for json in changed {
            let fingerprint = claude(json).expect(json);
            assert!(!seen.contains(&fingerprint), "{json}");
            seen.push(fingerprint);
        }
    }

    /// 认不出的（写了一半、重复键、根不是对象）不给指纹，调用方当它变了
    #[test]
    fn claude_json_unreadable_has_no_fingerprint() {
        assert_eq!(claude(r#"{"mcpServers":{"#), None);
        assert_eq!(claude(r#"{"pluginUsage":{"a":1,"a":2}}"#), None);
        assert_eq!(claude("[]"), None);
    }

    /// 别的文件整份算：改哪儿都变
    #[test]
    fn other_files_count_whole() {
        let path = Path::new("/h/.codex/config.toml");
        let a = watched_fingerprint(path, b"model = \"a\"\n");
        assert_eq!(a, watched_fingerprint(path, b"model = \"a\"\n"));
        assert_ne!(a, watched_fingerprint(path, b"model = \"b\"\n"));
        assert!(a.is_some());
    }
}
