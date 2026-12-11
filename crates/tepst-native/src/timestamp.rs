// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#116)

//! 保存の時刻（`meta.updatedAt`）を作る。
//!
//! `tepst-model` は時刻を取得できない（02 §8 の 1）ので、保存の時刻は呼び出し側が入れる
//! （`docs/03_rust_engine.md` §5.1）。書式は `meta.createdAt` と同じ RFC 3339 の UTC（秒まで、末尾 `Z`）。

use std::time::{SystemTime, UNIX_EPOCH};

const SECONDS_PER_DAY: u64 = 86_400;

/// 今の時刻を RFC 3339 の UTC（`2026-11-16T12:34:56Z`）で返す。
///
/// 時計が 1970 年より前を指していれば、1970-01-01T00:00:00Z にする。
#[must_use]
pub fn now_rfc3339() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    format_rfc3339(seconds)
}

/// UNIX 時刻（秒）を RFC 3339 の UTC にする。
fn format_rfc3339(unix_seconds: u64) -> String {
    let days = unix_seconds / SECONDS_PER_DAY;
    let seconds_of_day = unix_seconds % SECONDS_PER_DAY;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        seconds_of_day / 3600,
        seconds_of_day / 60 % 60,
        seconds_of_day % 60
    )
}

/// 1970-01-01 からの日数を、グレゴリオ暦の年・月・日にする。
///
/// Howard Hinnant の `civil_from_days`（<https://howardhinnant.github.io/date_algorithms.html>）を、
/// 1970 年以降に限って符号なしで計算したもの。
fn civil_from_days(days: u64) -> (u64, u64, u64) {
    // 0000-03-01 を起点にした日数にする（1970-01-01 は 719468 日目）
    let days = days + 719_468;
    let era = days / 146_097;
    let day_of_era = days % 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_known_times() {
        assert_eq!(format_rfc3339(0), "1970-01-01T00:00:00Z");
        // 2000-02-29（400 で割り切れるうるう年）
        assert_eq!(format_rfc3339(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(format_rfc3339(951_868_799), "2000-02-29T23:59:59Z");
        // 2100-03-01（100 で割り切れる平年の翌日）
        assert_eq!(format_rfc3339(4_107_542_400), "2100-03-01T00:00:00Z");
        assert_eq!(format_rfc3339(1_763_296_496), "2025-11-16T12:34:56Z");
        assert_eq!(format_rfc3339(1_798_761_599), "2026-12-31T23:59:59Z");
    }

    #[test]
    fn now_has_the_rfc3339_shape() {
        let now = now_rfc3339();
        assert_eq!(now.len(), 20, "{now}");
        assert!(now.ends_with('Z'), "{now}");
        assert_eq!(&now[10..11], "T", "{now}");
        assert!(now.as_str() >= "2026-01-01T00:00:00Z", "{now}");
    }
}
