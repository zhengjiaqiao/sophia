//! MCP `发现` 的每日数据任务（#695，`.github/workflows/mcp-board.yml`）的离线一半：读 `scripts/mcp-board-fetch.mjs`
//! 取回的原文，按 core 的规则（`sophia_core::market::mcp_board`）过滤、排好、裁剪，写出要签名发布的文件。
//! 不联网。
//!
//! ```text
//! mcp-board board  --github github.json --stars-dir DIR --today YYYY-MM-DD --out DIR [--now UNIX]
//!     → DIR/mcp-board.json、DIR/mcp-stars-<today>.json（当天的累计 star 存档）
//! mcp-board index  --official official.json [--previous mcp-index.json.zst] --out DIR [--now UNIX]
//!     → DIR/mcp-index.json（未压缩；工作流再 `zstd -19` 成 .zst）。official.json 是增量时必须给上一份
//! mcp-board since  mcp-index.json.zst        → 打印上一份的 syncedAt（下一次增量的起点）
//! mcp-board expired --stars-dir DIR --today YYYY-MM-DD → 打印过期的存档文件名（每行一个）
//! mcp-board inspect mcp-board.json [--top N] → 每行一条：名次、全名、star、按 Sophia 的规则装出来的定义
//! ```

use serde_json::Value;
use sophia_core::market::mcp_board::{self, snapshot, translate, weekly};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

type Res<T> = Result<T, String>;

fn arg(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn need(args: &[String], flag: &str) -> Res<String> {
    arg(args, flag).ok_or_else(|| format!("missing {flag}"))
}

fn read(path: &Path) -> Res<Vec<u8>> {
    std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))
}

fn write(path: &Path, bytes: &[u8]) -> Res<()> {
    std::fs::write(path, bytes).map_err(|e| format!("write {}: {e}", path.display()))
}

fn json(bytes: &[u8], what: &str) -> Res<Value> {
    serde_json::from_slice(bytes).map_err(|e| format!("parse {what}: {e}"))
}

fn now(args: &[String]) -> u64 {
    arg(args, "--now")
        .and_then(|s| s.parse().ok())
        .unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0)
        })
}

fn servers(file: &Value) -> Vec<Value> {
    file.get("servers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

/// 存档目录里的 `mcp-stars-YYYY-MM-DD.json`
fn archive(dir: &Path) -> Res<Vec<weekly::StarsDay>> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(out);
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("mcp-stars-") && name.ends_with(".json") {
            let day: weekly::StarsDay = serde_json::from_slice(&read(&entry.path())?)
                .map_err(|e| format!("parse {name}: {e}"))?;
            out.push(day);
        }
    }
    Ok(out)
}

fn board(args: &[String]) -> Res<()> {
    let github = json(&read(Path::new(&need(args, "--github")?))?, "github")?;
    let today = need(args, "--today")?;
    weekly::day_number(&today).ok_or("--today must be YYYY-MM-DD")?;
    let out = PathBuf::from(need(args, "--out")?);
    let days = archive(Path::new(&need(args, "--stars-dir")?))?;
    let rules = mcp_board::rules();
    let (snap, day, report) =
        snapshot::build_board(&servers(&github), &rules, &today, &days, now(args));
    if snap.servers.is_empty() {
        return Err("board came out empty".into());
    }
    write(
        &out.join("mcp-board.json"),
        &serde_json::to_vec(&snap).map_err(|e| e.to_string())?,
    )?;
    write(
        &out.join(format!("mcp-stars-{today}.json")),
        &serde_json::to_vec(&day).map_err(|e| e.to_string())?,
    )?;
    eprintln!(
        "board: fetched {} kept {} duplicates {} dropped {:?} weekFrom {:?}",
        report.fetched, report.kept, report.duplicates, report.dropped, snap.week_from
    );
    Ok(())
}

fn unzstd(bytes: &[u8]) -> Res<Vec<u8>> {
    snapshot::unzstd(bytes).ok_or_else(|| "not a readable zstd file".to_string())
}

fn index(args: &[String]) -> Res<()> {
    let fetched = json(&read(Path::new(&need(args, "--official")?))?, "official")?;
    let out = PathBuf::from(need(args, "--out")?);
    let incremental = fetched.get("since").is_some_and(|s| !s.is_null());
    let previous = match arg(args, "--previous") {
        Some(path) => {
            let file: snapshot::IndexFile =
                serde_json::from_slice(&unzstd(&read(Path::new(&path))?)?)
                    .map_err(|e| format!("parse previous index: {e}"))?;
            file.servers
        }
        None if incremental => return Err("incremental fetch needs --previous".into()),
        None => Vec::new(),
    };
    let rules = mcp_board::rules();
    let (servers, report) = snapshot::build_index(previous, &servers(&fetched), &rules);
    if servers.is_empty() {
        return Err("index came out empty".into());
    }
    let synced_at = fetched
        .get("fetchedAt")
        .and_then(Value::as_str)
        .ok_or("official.json has no fetchedAt")?
        .to_string();
    let file = snapshot::IndexFile {
        schema: snapshot::SCHEMA,
        synced_at,
        generated_at: now(args),
        sources: snapshot::SOURCES.into(),
        servers,
    };
    let body = serde_json::to_vec(&file).map_err(|e| e.to_string())?;
    // 压缩交给工作流里的 `zstd -19`（这里只有解压器）
    write(&out.join("mcp-index.json"), &body)?;
    eprintln!(
        "index: fetched {} (incremental {incremental}) kept {} dropped {:?}; {} bytes",
        report.fetched,
        report.kept,
        report.dropped,
        body.len()
    );
    Ok(())
}

fn since(args: &[String]) -> Res<()> {
    let path = args.first().ok_or("missing index path")?;
    let file: snapshot::IndexFile = serde_json::from_slice(&unzstd(&read(Path::new(path))?)?)
        .map_err(|e| format!("parse index: {e}"))?;
    println!("{}", file.synced_at);
    Ok(())
}

fn expired(args: &[String]) -> Res<()> {
    let days = archive(Path::new(&need(args, "--stars-dir")?))?;
    for date in weekly::expired(&need(args, "--today")?, &days) {
        println!("mcp-stars-{date}.json");
    }
    Ok(())
}

fn inspect(args: &[String]) -> Res<()> {
    let path = args.first().ok_or("missing board path")?;
    let snap = snapshot::parse_board(&read(Path::new(path))?).ok_or("unreadable board")?;
    let top: usize = arg(args, "--top")
        .and_then(|s| s.parse().ok())
        .unwrap_or(60);
    let (_, total) = mcp_board::boards(&snap);
    for (rank, &i) in total.iter().take(top).enumerate() {
        let s = &snap.servers[i];
        let name = mcp_board::name_of(s);
        let hit = translate(&s.server, snap.overrides.get(name));
        let line: BTreeMap<&str, Value> = [
            ("rank", Value::from(rank + 1)),
            ("name", Value::from(name)),
            ("repo", Value::from(s.repo.clone())),
            ("stars", Value::from(s.stars)),
            ("override", Value::from(snap.overrides.contains_key(name))),
            (
                "entry",
                hit.map(|h| serde_json::to_value(h.entry).unwrap_or_default())
                    .unwrap_or_default(),
            ),
            ("server", s.server.clone()),
        ]
        .into();
        println!(
            "{}",
            serde_json::to_string(&line).map_err(|e| e.to_string())?
        );
    }
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rest = args.get(1..).unwrap_or_default();
    let result = match args.first().map(String::as_str) {
        Some("board") => board(rest),
        Some("index") => index(rest),
        Some("since") => since(rest),
        Some("expired") => expired(rest),
        Some("inspect") => inspect(rest),
        _ => Err("usage: mcp-board board|index|since|expired|inspect …".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("mcp-board: {e}");
            ExitCode::FAILURE
        }
    }
}
