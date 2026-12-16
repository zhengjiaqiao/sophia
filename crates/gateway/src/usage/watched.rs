//! 用量盯着的文件与「用没用过」（#607）：登录、凭据一变，调度就重新认账号、重新取数；
//! 上次起进程取数之后 Claude Code 没被用过（会话记录没更新），后台就不再起 `claude`（magpie 的 `claudeUsedSince`）。
//!
//! 这里只算路径、指纹，看会话记录的修改时刻；怎么盯（notify + 去抖）在桌面层（`src-tauri/src/usage`），
//! 收到变化后发 [`super::scheduler::Command::Changed`]。钥匙串里的凭据盯不了，靠 `.claude.json` 的变化与定时兜底。
use super::Account;
use sophia_core::usage::AgentId;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// 盯着的是哪一类文件
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Watched {
    /// Claude Code 的登录：`.claude.json`（只看 `oauthAccount`）与凭据文件 `.credentials.json`
    ClaudeLogin,
    /// Codex 的 `auth.json`
    CodexLogin,
}

impl Watched {
    pub fn agent(self) -> AgentId {
        match self {
            Watched::ClaudeLogin => AgentId::ClaudeCode,
            Watched::CodexLogin => AgentId::Codex,
        }
    }
}

impl Account {
    /// Claude Code 的配置目录：设了 `CLAUDE_CONFIG_DIR` 时是它，否则 `~/.claude`（凭据文件、会话记录在它下面）
    pub fn claude_dir(&self) -> PathBuf {
        self.claude_config_dir
            .clone()
            .unwrap_or_else(|| self.home.join(".claude"))
    }

    /// 要盯的文件：父目录不存在的也列出（调用方盯不上就算了，定时兜底）
    pub fn watched_files(&self) -> Vec<(PathBuf, Watched)> {
        let claude_json = self
            .claude_config_dir
            .as_deref()
            .unwrap_or(&self.home)
            .join(".claude.json");
        vec![
            (claude_json, Watched::ClaudeLogin),
            (
                self.claude_dir().join(".credentials.json"),
                Watched::ClaudeLogin,
            ),
            (self.codex_home.join("auth.json"), Watched::CodexLogin),
        ]
    }
}

/// 一份被盯的文件里用量读到的那部分的指纹，只在同一个进程里比较。`.claude.json` 只取 `oauthAccount`
/// （Claude Code 每分钟改好几次统计，`claude auth status` 自己也会写它，见 #606）；认不出（不是 JSON）
/// 返回 None，调用方按「变了」处理。别的文件整份算
pub fn fingerprint(path: &Path, bytes: &[u8]) -> Option<u64> {
    if path.file_name().is_none_or(|name| name != ".claude.json") {
        return Some(hash(bytes));
    }
    let root: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    let oauth = root.get("oauthAccount").cloned().unwrap_or_default();
    Some(hash(oauth.to_string().as_bytes()))
}

fn hash(bytes: &[u8]) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/// `at`（Unix 秒）之后 Claude Code 用过没有：`<配置目录>/projects/<项目>/*.jsonl` 里有一份在它之后写过
/// （同 magpie 的 `claudeUsedSince`）。Sophia 自己起的 `claude -p` 带 `--no-session-persistence`，不写会话记录。
/// 只看修改时刻、不读内容，碰到一份就停
pub fn claude_used_since(claude_dir: &Path, at: i64) -> bool {
    let Ok(projects) = std::fs::read_dir(claude_dir.join("projects")) else {
        return false;
    };
    projects.flatten().any(|project| {
        let Ok(sessions) = std::fs::read_dir(project.path()) else {
            return false;
        };
        sessions.flatten().any(|session| {
            session.path().extension().is_some_and(|e| e == "jsonl")
                && session
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .is_some_and(|d| d.as_secs() as i64 > at)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    fn claude_json(json: &str) -> Option<u64> {
        fingerprint(Path::new("/h/.claude.json"), json.as_bytes())
    }

    /// `.claude.json` 只看 `oauthAccount`：统计、`claude auth status` 写的字段不算变化；换账号、退出登录算
    #[test]
    fn claude_json_counts_only_oauth_account() {
        let a = claude_json(r#"{"numStartups":1,"oauthAccount":{"accountUuid":"a"}}"#);
        assert!(a.is_some());
        assert_eq!(
            a,
            claude_json(
                r#"{"numStartups":2,"firstStartTime":"x","oauthAccount":{"accountUuid":"a"}}"#
            )
        );
        assert_ne!(a, claude_json(r#"{"oauthAccount":{"accountUuid":"b"}}"#));
        assert_ne!(a, claude_json(r#"{"numStartups":2}"#));
        assert_eq!(claude_json(r#"{"oauthAccount":"#), None);
    }

    /// 别的文件整份算
    #[test]
    fn other_files_count_whole() {
        let p = Path::new("/h/.codex/auth.json");
        assert_eq!(fingerprint(p, b"x"), fingerprint(p, b"x"));
        assert_ne!(fingerprint(p, b"x"), fingerprint(p, b"y"));
    }

    /// 测试主目录：Claude 的配置目录是 `<home>/.claude`，`.claude.json` 也在它下面（同 Claude Code 设了
    /// `CLAUDE_CONFIG_DIR` 的做法）
    #[test]
    fn watched_files_follow_account() {
        let home = Path::new("/h");
        let files = Account::in_home(home).watched_files();
        let path = |w: Watched| -> Vec<PathBuf> {
            files
                .iter()
                .filter(|(_, k)| *k == w)
                .map(|(p, _)| p.clone())
                .collect()
        };
        assert_eq!(
            path(Watched::ClaudeLogin),
            vec![
                home.join(".claude/.claude.json"),
                home.join(".claude/.credentials.json")
            ]
        );
        assert_eq!(
            path(Watched::CodexLogin),
            vec![home.join(".codex/auth.json")]
        );
    }

    fn touch(path: &Path, at: SystemTime) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "{}\n").unwrap();
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(at)
            .unwrap();
    }

    /// 会话记录在那之后写过才算用过；别的文件、没有 projects 目录都不算
    #[test]
    fn used_since_looks_at_session_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let t = |secs: u64| UNIX_EPOCH + Duration::from_secs(secs);
        assert!(!claude_used_since(dir, 0), "没有 projects 目录");

        touch(&dir.join("projects/-p/a.jsonl"), t(1_000));
        touch(&dir.join("projects/-p/notes.txt"), t(5_000));
        touch(&dir.join("projects/stray.jsonl"), t(5_000));
        assert!(claude_used_since(dir, 999));
        assert!(!claude_used_since(dir, 1_000), "恰好那一秒写的不算之后");

        touch(&dir.join("projects/-q/b.jsonl"), t(2_000));
        assert!(claude_used_since(dir, 1_500));
    }
}
