//! 近一周新增 star（#695 已定第 3 条）：每日任务存一份各仓库的累计 star，今天减 7 天前。
//! GitHub 的 stargazers 列表对公开仓库已不可用、Events API 越热越不准（决策记录里有实测），只能自己攒。
//!
//! 漏跑容错：7 天前那份没有时依次用 8、6、9 天前的（离 7 天最近的那份）；都没有时用 1–5 天前里最早的那份
//! （上线头几天，产品负责人 2026-12-16：先出、天数不足 7 天也照叫近一周），连 1 天前的也没有才没有近一周，
//! 首屏只出 `总榜`。那一天才出现的仓库没有基数，不进近一周（不能拿累计数当一周的数）。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// 一天的存档：`mcp-stars-YYYY-MM-DD.json`
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StarsDay {
    /// `YYYY-MM-DD`（UTC）
    pub date: String,
    /// 仓库（`owner/name` 小写）→ 累计 star
    pub stars: BTreeMap<String, u64>,
}

/// 存档留多少天（够 7 天前、再容几次漏跑）
pub const KEEP_DAYS: i64 = 14;

/// 依次试的「几天前」：先 6–9 天里离 7 天最近的，再 1–5 天里最早的。不用 10 天以前的（那就不止一周了）
const BASE_AGES: [i64; 9] = [7, 8, 6, 9, 5, 4, 3, 2, 1];

/// `YYYY-MM-DD` → 1970-01-01 起的天数（公历，Howard Hinnant 的 days_from_civil）
pub fn day_number(date: &str) -> Option<i64> {
    let mut parts = date.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146097 + doe - 719468)
}

/// 天数 → `YYYY-MM-DD`（civil_from_days）
pub fn date_of(days: i64) -> String {
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// unix 秒 → 那天（UTC）的 `YYYY-MM-DD`
pub fn date_of_unix(secs: u64) -> String {
    date_of((secs / 86_400) as i64)
}

/// 算近一周用哪一天的存档：6–9 天前里离 7 天最近的那份，没有就用 1–5 天前里最早的。都没有为 None
pub fn base_day<'a>(today: &str, archive: &'a [StarsDay]) -> Option<&'a StarsDay> {
    let t = day_number(today)?;
    BASE_AGES.iter().find_map(|age| {
        archive
            .iter()
            .find(|d| day_number(&d.date) == Some(t - age))
    })
}

/// 每个仓库的近一周新增：今天减基数，负数（取消 star 多于新增）记 0；基数里没有的仓库不出现
pub fn weekly(today: &StarsDay, base: &StarsDay) -> BTreeMap<String, u64> {
    today
        .stars
        .iter()
        .filter_map(|(repo, now)| {
            base.stars
                .get(repo)
                .map(|then| (repo.clone(), now.saturating_sub(*then)))
        })
        .collect()
}

/// 存档里过了 `KEEP_DAYS` 的（每日任务删掉它们）
pub fn expired<'a>(today: &str, archive: &'a [StarsDay]) -> Vec<&'a str> {
    let Some(t) = day_number(today) else {
        return Vec::new();
    };
    archive
        .iter()
        .filter(|d| day_number(&d.date).is_none_or(|n| t - n > KEEP_DAYS))
        .map(|d| d.date.as_str())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(date: &str, stars: &[(&str, u64)]) -> StarsDay {
        StarsDay {
            date: date.into(),
            stars: stars.iter().map(|(r, n)| (r.to_string(), *n)).collect(),
        }
    }

    #[test]
    fn dates_round_trip() {
        assert_eq!(day_number("1970-01-01"), Some(0));
        assert_eq!(day_number("2026-12-15"), Some(20802));
        assert_eq!(date_of(20802), "2026-12-15");
        assert_eq!(date_of(day_number("2024-02-29").unwrap()), "2024-02-29");
        assert_eq!(date_of(day_number("2027-01-01").unwrap() - 1), "2026-12-31");
        assert_eq!(date_of_unix(1_765_800_000), "2025-12-15");
        assert_eq!(day_number("2026-13-01"), None);
        assert_eq!(day_number("x"), None);
    }

    #[test]
    fn base_is_seven_days_back_or_the_nearest_within_six_to_nine() {
        let archive = vec![
            day("2026-12-07", &[]),
            day("2026-12-09", &[]),
            day("2026-12-14", &[]),
        ];
        // 7 天前（12-08）漏了：8 天前的 12-07 比 6 天前的 12-09 先
        assert_eq!(
            base_day("2026-12-15", &archive).map(|d| d.date.as_str()),
            Some("2026-12-07")
        );
        let archive = vec![day("2026-12-08", &[]), day("2026-12-07", &[])];
        assert_eq!(
            base_day("2026-12-15", &archive).map(|d| d.date.as_str()),
            Some("2026-12-08")
        );
        // 只有今天的、或只有 10 天以前的：没有近一周
        assert!(base_day("2026-12-15", &[day("2026-12-15", &[])]).is_none());
        assert!(base_day("2026-12-15", &[day("2026-12-05", &[])]).is_none());
    }

    #[test]
    fn early_days_fall_back_to_the_oldest_within_five_days() {
        // 上线第 2 天：只有昨天的
        let archive = vec![day("2026-12-16", &[]), day("2026-12-17", &[])];
        assert_eq!(
            base_day("2026-12-17", &archive).map(|d| d.date.as_str()),
            Some("2026-12-16")
        );
        // 上线第 4 天：1–5 天前里用最早的（3 天前），不用昨天的
        let archive = vec![
            day("2026-12-16", &[]),
            day("2026-12-17", &[]),
            day("2026-12-18", &[]),
        ];
        assert_eq!(
            base_day("2026-12-19", &archive).map(|d| d.date.as_str()),
            Some("2026-12-16")
        );
        // 6–9 天里有一份就用它，不看 1–5 天的
        let archive = vec![day("2026-12-09", &[]), day("2026-12-12", &[])];
        assert_eq!(
            base_day("2026-12-15", &archive).map(|d| d.date.as_str()),
            Some("2026-12-09")
        );
    }

    #[test]
    fn weekly_is_today_minus_base_and_skips_new_repos() {
        let base = day("2026-12-08", &[("a/b", 100), ("c/d", 50)]);
        let today = day(
            "2026-12-15",
            &[("a/b", 130), ("c/d", 40), ("new/one", 5000)],
        );
        let w = weekly(&today, &base);
        assert_eq!(w.get("a/b"), Some(&30));
        assert_eq!(w.get("c/d"), Some(&0));
        assert_eq!(w.get("new/one"), None);
    }

    #[test]
    fn expired_days_are_older_than_the_keep_window() {
        let archive = vec![
            day("2026-11-30", &[]),
            day("2026-12-01", &[]),
            day("bad", &[]),
        ];
        assert_eq!(expired("2026-12-15", &archive), ["2026-11-30", "bad"]);
    }
}
