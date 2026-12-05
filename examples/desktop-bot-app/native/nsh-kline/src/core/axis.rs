//! Trading-day horizontal date axis tick selection.
//!
//! Bars are placed by trading-session index (no gaps for weekends or market holidays). Ticks are prioritized by
//! calendar boundary (`Year` > `Month` > week start > individual trading day) and filtered so consecutive labels
//! never overlap.

use std::ops::Range;

/// Calendar boundary granularity of a date tick; the view uses this to format the label.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateTickKind {
    /// First trading session of a new calendar year.
    Year,
    /// First trading session of a new calendar month.
    Month,
    /// A week boundary or individual trading session within a month.
    Day,
}

/// One selected tick on the trading-day axis before x projection and text formatting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DateTick {
    /// Index of the bar in the full series.
    pub index: usize,
    /// Granularity hint for label formatting.
    pub kind: DateTickKind,
}

/// Parsed Gregorian calendar date (`YYYY-MM-DD`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CalendarDate {
    year: i32,
    month: u8,
    day: u8,
    /// Monday-based week index (`(days_since_epoch + 3).div_euclid(7)`).
    week: i64,
}

/// Selects non-overlapping date ticks from `dates` within `visible` given bar `spacing` (points per bar) and
/// `label_width` (minimum center-to-center distance reserved per tick label, in points).
///
/// Dates are expected in `YYYY-MM-DD` format; unparseable entries are skipped.
/// Boundary detection compares each visible bar `i` against `i - 1` when `i > 0` so boundaries at `visible.start`
/// are recognized accurately.
pub fn date_ticks<S: AsRef<str>>(
    dates: &[S],
    visible: Range<usize>,
    spacing: f32,
    label_width: f32,
) -> Vec<DateTick> {
    if dates.is_empty() || !spacing.is_finite() || spacing <= 0.0 || !label_width.is_finite() {
        return Vec::new();
    }
    let start = visible.start.min(dates.len());
    let end = visible.end.min(dates.len());
    if start >= end {
        return Vec::new();
    }

    let min_bars = (label_width.max(1.0) / spacing).ceil().max(1.0) as usize;

    let mut years = Vec::new();
    let mut months = Vec::new();
    let mut weeks = Vec::new();
    let mut days = Vec::new();

    let mut prev = if start > 0 {
        parse_ymd(dates[start - 1].as_ref())
    } else {
        None
    };

    for (i, raw) in dates.iter().enumerate().take(end).skip(start) {
        let Some(curr) = parse_ymd(raw.as_ref()) else {
            continue;
        };
        if let Some(p) = prev {
            if curr.year != p.year {
                years.push(i);
            } else if curr.month != p.month {
                months.push(i);
            } else if curr.week != p.week {
                weeks.push(i);
            } else {
                days.push(i);
            }
        } else {
            days.push(i);
        }
        prev = Some(curr);
    }

    let mut placed: Vec<DateTick> = Vec::new();
    place_tier(&mut placed, &years, DateTickKind::Year, min_bars);
    place_tier(&mut placed, &months, DateTickKind::Month, min_bars);
    place_tier(&mut placed, &weeks, DateTickKind::Day, min_bars);
    place_tier(&mut placed, &days, DateTickKind::Day, min_bars);

    placed.sort_by_key(|t| t.index);
    placed
}

/// Inserts candidate indices from one priority tier whenever each candidate stays at least `min_bars` away from
/// every already-placed tick.
fn place_tier(
    placed: &mut Vec<DateTick>,
    candidates: &[usize],
    kind: DateTickKind,
    min_bars: usize,
) {
    if candidates.is_empty() {
        return;
    }
    // Keep `placed` sorted for O(log n) neighbor checks.
    placed.sort_by_key(|t| t.index);
    for &idx in candidates {
        let pos = placed.partition_point(|t| t.index < idx);
        let clear_left = pos == 0 || idx - placed[pos - 1].index >= min_bars;
        let clear_right = pos == placed.len() || placed[pos].index - idx >= min_bars;
        if clear_left && clear_right {
            placed.insert(pos, DateTick { index: idx, kind });
        }
    }
}

/// Parses an ASCII `YYYY-MM-DD` date string without external crates.
fn parse_ymd(s: &str) -> Option<CalendarDate> {
    let b = s.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let year = parse_digits(&b[0..4])? as i32;
    let month = parse_digits(&b[5..7])? as u8;
    let day = parse_digits(&b[8..10])? as u8;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month as i32, day as i32);
    // 1970-01-01 (days = 0) was Thursday (weekday 3 with Monday = 0).
    let week = (days + 3).div_euclid(7);
    Some(CalendarDate {
        year,
        month,
        day,
        week,
    })
}

fn parse_digits(bytes: &[u8]) -> Option<u32> {
    let mut val = 0u32;
    for &c in bytes {
        if !c.is_ascii_digit() {
            return None;
        }
        val = val * 10 + (c - b'0') as u32;
    }
    Some(val)
}

/// Howard Hinnant's Gregorian civil-date-to-days-since-1970-01-01 algorithm.
fn days_from_civil(y: i32, m: i32, d: i32) -> i64 {
    let y = (y as i64) - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400; // [0, 399]
    let m = m as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + (d as i64) - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Generates weekday-only (`Mon..Fri`) `YYYY-MM-DD` strings starting from `(year, month, day)`.
    fn trading_days(start_y: i32, start_m: u8, start_d: u8, count: usize) -> Vec<String> {
        let mut days = days_from_civil(start_y, start_m as i32, start_d as i32);
        let mut out = Vec::with_capacity(count);
        while out.len() < count {
            let weekday = (days + 3).rem_euclid(7); // 0=Mon .. 6=Sun
            if weekday < 5 {
                let (y, m, d) = civil_from_days(days);
                out.push(format!("{y:04}-{m:02}-{d:02}"));
            }
            days += 1;
        }
        out
    }

    fn civil_from_days(z: i64) -> (i32, u8, u8) {
        let z = z + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = mp + if mp < 10 { 3 } else { -9 };
        let y = y + if m <= 2 { 1 } else { 0 };
        (y as i32, m as u8, d as u8)
    }

    #[test]
    fn year_beats_month_and_labels_never_overlap() {
        // ~150 trading days crossing Dec 2025 -> Jan 2026 -> Jul 2026.
        let dates = trading_days(2025, 11, 3, 150);
        let spacing = 3.0;
        let label_width = 72.0; // min_bars = 24 (~1.1 months)
        let ticks = date_ticks(&dates, 0..dates.len(), spacing, label_width);

        assert!(!ticks.is_empty());
        // The first trading day of 2026 must be chosen as a Year tick.
        let jan_2026 = dates.iter().position(|d| d.starts_with("2026-")).unwrap();
        assert!(ticks.contains(&DateTick {
            index: jan_2026,
            kind: DateTickKind::Year
        }));

        // No consecutive ticks may overlap.
        for pair in ticks.windows(2) {
            let dist_px = (pair[1].index - pair[0].index) as f32 * spacing;
            assert!(
                dist_px >= label_width,
                "overlap between {:?} and {:?}: {dist_px} < {label_width}",
                pair[0],
                pair[1]
            );
        }
    }

    #[test]
    fn zoomed_in_picks_week_and_day_boundaries_without_overlap() {
        let dates = trading_days(2026, 3, 2, 20); // 4 trading weeks in March 2026
        let spacing = 18.0;
        let label_width = 60.0; // min_bars = 4 (~1 week)
        let ticks = date_ticks(&dates, 0..dates.len(), spacing, label_width);
        assert!(ticks.len() >= 3);
        assert!(ticks.iter().all(|t| t.kind == DateTickKind::Day));
        for pair in ticks.windows(2) {
            assert!((pair[1].index - pair[0].index) as f32 * spacing >= label_width);
        }
    }

    #[test]
    fn detects_month_boundary_at_visible_start_using_previous_bar() {
        let dates = ["2026-01-30", "2026-02-02", "2026-02-03", "2026-02-04"];
        let ticks = date_ticks(&dates, 1..4, 30.0, 60.0);
        assert_eq!(
            ticks[0],
            DateTick {
                index: 1,
                kind: DateTickKind::Month
            }
        );
    }

    #[test]
    fn skips_invalid_dates_gracefully() {
        let dates = ["", "bad", "2026-01-05", "2026-02-02"];
        let ticks = date_ticks(&dates, 0..4, 40.0, 40.0);
        assert_eq!(
            ticks,
            vec![
                DateTick {
                    index: 2,
                    kind: DateTickKind::Day
                },
                DateTick {
                    index: 3,
                    kind: DateTickKind::Month
                },
            ]
        );
    }
}
