//! 撤销类命令结束时记一行日志（真机验收核对撤销结果用，`scripts/qa/dev-home.sh log`）：
//! 各结果的条数，失败原因只记文案键（`sophia_core::i18n::key_of` 反查），不记句子与路径原文
use sophia_core::i18n::key_of;
use sophia_core::models::{Outcome, SyncReport};
use std::collections::BTreeSet;

/// 记一行，结果原样交回：`Ok(logged("undo_delete_source", result)?)` 这样套在命令的返回上
pub fn logged(command: &str, result: Result<SyncReport, String>) -> Result<SyncReport, String> {
    log::info!("{}", line(command, &result));
    result
}

/// 认不出的原因记成这个
const UNKNOWN: &str = "?";

/// 一句（可能带 `[invalid] ` 之类的前缀、`\n[detail] 原文`）的文案键
fn reason_key(text: &str) -> &'static str {
    let first = text.lines().next().unwrap_or_default();
    let said = match first.strip_prefix('[').and_then(|r| r.split_once("] ")) {
        Some((_, rest)) => rest,
        None => first,
    };
    key_of(said).unwrap_or(UNKNOWN)
}

fn line(command: &str, result: &Result<SyncReport, String>) -> String {
    let report = match result {
        Ok(report) => report,
        Err(e) => return format!("undo {command}: error={}", reason_key(e)),
    };
    let (mut created, mut removed, mut skipped, mut failed) = (0, 0, 0, 0);
    let mut reasons = BTreeSet::new();
    for entry in &report.entries {
        match &entry.outcome {
            Outcome::Created => created += 1,
            Outcome::Removed => removed += 1,
            Outcome::Skipped => skipped += 1,
            Outcome::Failed(why) => {
                failed += 1;
                reasons.insert(reason_key(why));
            }
        }
    }
    let reasons: Vec<&str> = reasons.into_iter().collect();
    format!(
        "undo {command}: created={created} removed={removed} skipped={skipped} failed={failed} reasons=[{}]",
        reasons.join(",")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use sophia_core::models::{ActionKind, PlannedAction, ReportEntry};
    use std::path::PathBuf;

    fn entry(outcome: Outcome) -> ReportEntry {
        ReportEntry {
            action: PlannedAction {
                kind: ActionKind::Create,
                item_name: "x".into(),
                source_path: PathBuf::from("/Users/a/skills/x"),
                target_path: PathBuf::from("/Users/a/.codex/skills/x"),
                target: PathBuf::from("/Users/a/.codex/skills"),
            },
            outcome,
            fail_kind: None,
            detail: None,
        }
    }

    #[test]
    fn 计数与原因键_不带路径() {
        let report = SyncReport {
            entries: vec![
                entry(Outcome::Created),
                entry(Outcome::Failed(sophia_core::t!("skills.sync.origOccupied"))),
                entry(Outcome::Failed(sophia_core::t!(
                    "skills.sync.inGit",
                    path = "/Users/a/skills/x"
                ))),
                entry(Outcome::Failed("raw".into())),
            ],
        };
        let text = line("market_undo", &Ok(report));
        assert_eq!(
            text,
            "undo market_undo: created=1 removed=0 skipped=0 failed=3 \
             reasons=[?,skills.sync.inGit,skills.sync.origOccupied]"
        );
        assert!(!text.contains("/Users"));
    }

    #[test]
    fn 出错记错误句的键_前缀与原文都去掉() {
        let err = format!(
            "[invalid] {}\n[detail] open /Users/a: denied",
            sophia_core::t!("skills.scope.undoExpired")
        );
        assert_eq!(
            line("undo_skill_scope", &Err(err)),
            "undo undo_skill_scope: error=skills.scope.undoExpired"
        );
        assert_eq!(
            line("market_undo", &Err(sophia_core::t!("market.undo.expired"))),
            "undo market_undo: error=market.undo.expired"
        );
    }
}
