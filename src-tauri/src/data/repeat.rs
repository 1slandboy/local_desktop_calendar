//! Repeat rules: our own expansion of the RFC 5545 subset the editor offers (BUILD_V1.md 4.14).
//!
//! The expansion works on plain dates in the event's own start zone and is a pure function, so it can be checked
//! against python-dateutil (see the fixture test below). Rules:
//! - `FREQ` daily, weekly, monthly or yearly, `INTERVAL` 1..=99.
//! - Weekly: a set of weekdays (`BYDAY`), weeks start on Sunday (`WKST=SU`). Without weekdays the start's weekday.
//! - Monthly repeats on the start's day of the month and skips months without that day (no 31 April, no clamping to
//!   the last day); yearly repeats on the start's month and day, so 29 February only happens in leap years.
//! - Ends never, on a date (`UNTIL`, inclusive) or after N times (`COUNT`).
//! - The start is always the first occurrence and counts towards N, even if it does not match the weekdays
//!   (RFC 5545 section 3.8.5.3). Deleted occurrences are not handled here: they still count towards N.
//!
//! Work bound: every date is inside `MIN_DATE..=MAX_DATE` (300 years). Without COUNT the expansion jumps straight to
//! the requested window, so it only walks the window itself. With COUNT (at most 999) it walks from the start, and
//! stops after COUNT occurrences or at `MAX_DATE`, whichever comes first: at most 999 occurrences plus the skipped
//! months or years in between (fewer than 3600 periods). No rule can make it loop longer.

use jiff::civil::Date;

use super::time::{MAX_DATE, add_days, day_number, from_day_number, weekday};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Freq {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

impl Freq {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Weekly => "weekly",
            Self::Monthly => "monthly",
            Self::Yearly => "yearly",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "daily" => Some(Self::Daily),
            "weekly" => Some(Self::Weekly),
            "monthly" => Some(Self::Monthly),
            "yearly" => Some(Self::Yearly),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    Never,
    /// Inclusive, in the event's start zone.
    Until(Date),
    Count(u32),
}

/// A validated rule (see `validate.rs`): interval >= 1, and for weekly a non-empty weekday mask.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rule {
    pub freq: Freq,
    pub interval: u32,
    /// Bit 0 = Sunday ... bit 6 = Saturday. Weekly only (0 for the others).
    pub weekdays: u8,
    pub end: End,
}

impl Rule {
    pub fn count(&self) -> Option<u32> {
        match self.end {
            End::Count(n) => Some(n),
            _ => None,
        }
    }

    pub fn until(&self) -> Option<Date> {
        match self.end {
            End::Until(d) => Some(d),
            _ => None,
        }
    }
}

/// Candidate dates of one period, ascending (at most 7).
fn period_dates(start: Date, rule: &Rule, period: i64, out: &mut Vec<Date>) {
    out.clear();
    let step = period * i64::from(rule.interval);
    match rule.freq {
        Freq::Daily => out.extend(add_days(start, step)),
        Freq::Weekly => {
            let week0 = day_number(start) - i64::from(weekday(start));
            let first = week0 + 7 * step;
            for wd in 0..7 {
                if rule.weekdays & (1 << wd) != 0 {
                    out.extend(from_day_number(first + wd));
                }
            }
        }
        Freq::Monthly => {
            let months = i64::from(start.year()) * 12 + i64::from(start.month()) - 1 + step;
            let (y, m) = (months.div_euclid(12), months.rem_euclid(12) + 1);
            if let (Ok(y), Ok(m)) = (i16::try_from(y), i8::try_from(m)) {
                out.extend(Date::new(y, m, start.day()).ok());
            }
        }
        Freq::Yearly => {
            if let Ok(y) = i16::try_from(i64::from(start.year()) + step) {
                out.extend(Date::new(y, start.month(), start.day()).ok());
            }
        }
    }
}

/// The first day a period can contain, to stop the walk once it is past the end.
fn period_first_day(start: Date, rule: &Rule, period: i64) -> i64 {
    let step = period * i64::from(rule.interval);
    match rule.freq {
        Freq::Daily => day_number(start) + step,
        Freq::Weekly => day_number(start) - i64::from(weekday(start)) + 7 * step,
        Freq::Monthly => {
            let months = i64::from(start.year()) * 12 + i64::from(start.month()) - 1 + step;
            let (y, m) = (months.div_euclid(12), months.rem_euclid(12) + 1);
            match (i16::try_from(y), i8::try_from(m)) {
                (Ok(y), Ok(m)) => Date::new(y, m, 1).map_or(i64::MAX, day_number),
                _ => i64::MAX,
            }
        }
        Freq::Yearly => i16::try_from(i64::from(start.year()) + step)
            .ok()
            .and_then(|y| Date::new(y, 1, 1).ok())
            .map_or(i64::MAX, day_number),
    }
}

/// A period that cannot end after `from`, so a walk that does not need to count can start there.
fn first_useful_period(start: Date, rule: &Rule, from: Date) -> i64 {
    let interval = i64::from(rule.interval);
    let raw = match rule.freq {
        Freq::Daily => (day_number(from) - day_number(start)).div_euclid(interval),
        Freq::Weekly => {
            let week0 = day_number(start) - i64::from(weekday(start));
            (day_number(from) - week0).div_euclid(7 * interval)
        }
        Freq::Monthly => {
            let months = (i64::from(from.year()) - i64::from(start.year())) * 12
                + i64::from(from.month())
                - i64::from(start.month());
            months.div_euclid(interval)
        }
        Freq::Yearly => (i64::from(from.year()) - i64::from(start.year())).div_euclid(interval),
    };
    (raw - 1).max(0)
}

/// Occurrence start dates of a series that fall in `from..=to`, ascending, at most `limit` of them.
/// `rule == None` is a single event (its start is the only occurrence).
pub fn occurrences(
    start: Date,
    rule: Option<&Rule>,
    from: Date,
    to: Date,
    limit: usize,
) -> Vec<Date> {
    let mut out = Vec::new();
    if from > to || limit == 0 {
        return out;
    }
    if (from..=to).contains(&start) {
        out.push(start);
    }
    let Some(rule) = rule else {
        return out;
    };
    if rule.interval == 0 || (rule.freq == Freq::Weekly && rule.weekdays & 0x7f == 0) {
        return out; // never produced by validation; refuse rather than loop
    }
    let count = rule.count();
    if count == Some(1) {
        return out;
    }
    let mut stop = to.min(MAX_DATE);
    if let Some(until) = rule.until() {
        stop = stop.min(until);
    }
    let stop_day = day_number(stop);
    // Occurrences seen so far, counting the start (index 0). Only tracked when the rule has a COUNT.
    let mut seen: u32 = 1;
    let mut period = if count.is_some() {
        0
    } else {
        first_useful_period(start, rule, from)
    };
    let mut dates = Vec::with_capacity(7);
    loop {
        if period_first_day(start, rule, period) > stop_day {
            return out;
        }
        period_dates(start, rule, period, &mut dates);
        for &d in &dates {
            if d <= start {
                continue; // the start is already handled; earlier days of its week are not occurrences
            }
            if d > stop {
                return out;
            }
            if let Some(n) = count {
                if seen >= n {
                    return out;
                }
                seen += 1;
            }
            if d >= from {
                out.push(d);
                if out.len() >= limit {
                    return out;
                }
            }
        }
        period += 1;
    }
}

/// True if `date` is an occurrence start of the series.
pub fn is_occurrence(start: Date, rule: Option<&Rule>, date: Date) -> bool {
    !occurrences(start, rule, date, date, 1).is_empty()
}

/// The last occurrence start, `None` for a series that never ends. For UNTIL this is an upper bound (the UNTIL date
/// itself), which is all a range query needs.
pub fn last_start(start: Date, rule: Option<&Rule>) -> Option<Date> {
    let Some(rule) = rule else {
        return Some(start);
    };
    match rule.end {
        End::Never => None,
        End::Until(until) => Some(until.max(start)),
        End::Count(_) => occurrences(start, Some(rule), start, MAX_DATE, usize::MAX)
            .last()
            .copied()
            .or(Some(start)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::time::{MIN_DATE, fmt_date, parse_date};

    fn rule(freq: Freq, interval: u32, weekdays: &[u8], end: End) -> Rule {
        Rule {
            freq,
            interval,
            weekdays: weekdays.iter().fold(0, |m, d| m | (1 << d)),
            end,
        }
    }

    fn all(start: Date, r: &Rule, to: Date) -> Vec<String> {
        occurrences(start, Some(r), start, to, usize::MAX)
            .into_iter()
            .map(fmt_date)
            .collect()
    }

    fn d(s: &str) -> Date {
        parse_date(s).expect("date")
    }

    #[test]
    fn monthly_on_the_31st_skips_short_months() {
        let r = rule(Freq::Monthly, 1, &[], End::Never);
        assert_eq!(
            all(d("2026-01-31"), &r, d("2026-12-31")),
            [
                "2026-01-31",
                "2026-03-31",
                "2026-05-31",
                "2026-07-31",
                "2026-08-31",
                "2026-10-31",
                "2026-12-31"
            ]
        );
    }

    #[test]
    fn monthly_on_the_29th_and_30th_skip_february_when_needed() {
        let r = rule(Freq::Monthly, 1, &[], End::Never);
        let on29 = all(d("2027-01-29"), &r, d("2028-03-31"));
        assert!(!on29.iter().any(|s| s == "2027-02-29"));
        assert!(on29.contains(&"2028-02-29".to_owned()), "leap year has it");
        assert_eq!(on29.len(), 14, "{on29:?}"); // 15 months minus Feb 2027
        let on30 = all(d("2028-01-30"), &r, d("2028-04-30"));
        assert_eq!(on30, ["2028-01-30", "2028-03-30", "2028-04-30"]);
    }

    #[test]
    fn monthly_count_does_not_count_skipped_months() {
        let r = rule(Freq::Monthly, 1, &[], End::Count(4));
        assert_eq!(
            all(d("2026-01-31"), &r, MAX_DATE),
            ["2026-01-31", "2026-03-31", "2026-05-31", "2026-07-31"]
        );
    }

    #[test]
    fn monthly_every_two_months_and_window_jumps() {
        let r = rule(Freq::Monthly, 2, &[], End::Never);
        let got: Vec<_> = occurrences(
            d("2026-01-31"),
            Some(&r),
            d("2030-01-01"),
            d("2030-12-31"),
            99,
        )
        .into_iter()
        .map(fmt_date)
        .collect();
        // Every two months from January visits Jan, Mar, May, Jul, Sep, Nov; Sep and Nov have no 31st.
        assert_eq!(
            got,
            ["2030-01-31", "2030-03-31", "2030-05-31", "2030-07-31"]
        );
    }

    #[test]
    fn yearly_on_february_29_only_in_leap_years() {
        let r = rule(Freq::Yearly, 1, &[], End::Never);
        assert_eq!(
            all(d("2024-02-29"), &r, d("2040-12-31")),
            [
                "2024-02-29",
                "2028-02-29",
                "2032-02-29",
                "2036-02-29",
                "2040-02-29"
            ]
        );
        // 2100 is not a leap year, 2000 is.
        let century = all(d("2096-02-29"), &r, d("2104-12-31"));
        assert_eq!(century, ["2096-02-29", "2104-02-29"]);
        let r4 = rule(Freq::Yearly, 4, &[], End::Count(3));
        assert_eq!(
            all(d("1996-02-29"), &r4, MAX_DATE),
            ["1996-02-29", "2000-02-29", "2004-02-29"]
        );
    }

    #[test]
    fn daily_with_interval_count_and_until() {
        let r = rule(Freq::Daily, 3, &[], End::Count(4));
        assert_eq!(
            all(d("2026-12-30"), &r, MAX_DATE),
            ["2026-12-30", "2027-01-02", "2027-01-05", "2027-01-08"]
        );
        let r = rule(Freq::Daily, 1, &[], End::Until(d("2027-01-02")));
        assert_eq!(
            all(d("2026-12-30"), &r, MAX_DATE),
            ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"],
            "until is inclusive"
        );
    }

    #[test]
    fn weekly_weekdays_with_sunday_week_start() {
        // Start Wed 2026-12-02; Sun, Wed, Fri every 2 weeks. Weeks start on Sunday, so Sun 2026-11-29 is in the
        // start's week (before the start, not an occurrence) and the next Sunday is 2026-12-13.
        let r = rule(Freq::Weekly, 2, &[0, 3, 5], End::Never);
        assert_eq!(
            all(d("2026-12-02"), &r, d("2026-12-31")),
            [
                "2026-12-02",
                "2026-12-04",
                "2026-12-13",
                "2026-12-16",
                "2026-12-18",
                "2026-12-27",
                "2026-12-30"
            ]
        );
        // With a Monday week start, Sun 12-06 would be in the first week instead: wkst matters.
    }

    #[test]
    fn weekly_start_not_on_a_chosen_weekday_is_still_the_first_occurrence() {
        // Tuesday start, Mon + Wed, three times: the start counts.
        let r = rule(Freq::Weekly, 1, &[1, 3], End::Count(3));
        assert_eq!(
            all(d("2026-12-01"), &r, MAX_DATE),
            ["2026-12-01", "2026-12-02", "2026-12-07"]
        );
    }

    #[test]
    fn count_is_honoured_from_a_later_window() {
        let r = rule(Freq::Weekly, 1, &[2, 4], End::Count(10));
        let full = occurrences(d("2026-01-01"), Some(&r), MIN_DATE, MAX_DATE, usize::MAX);
        assert_eq!(full.len(), 10);
        let late = occurrences(d("2026-01-01"), Some(&r), full[7], MAX_DATE, usize::MAX);
        assert_eq!(late, full[7..]);
        assert_eq!(last_start(d("2026-01-01"), Some(&r)), Some(full[9]));
    }

    #[test]
    fn windows_and_edges() {
        let r = rule(Freq::Daily, 1, &[], End::Never);
        let s = d("2026-12-01");
        assert!(occurrences(s, Some(&r), d("2026-11-01"), d("2026-11-30"), 9).is_empty());
        assert_eq!(
            occurrences(s, Some(&r), d("2026-12-05"), d("2026-12-05"), 9),
            [d("2026-12-05")]
        );
        assert_eq!(
            occurrences(s, Some(&r), d("2026-12-05"), d("2026-12-04"), 9),
            []
        );
        assert_eq!(
            occurrences(s, Some(&r), s, d("2026-12-31"), 5).len(),
            5,
            "limit"
        );
        assert_eq!(
            occurrences(s, None, d("2026-11-01"), d("2026-12-31"), 9),
            [s]
        );
        assert!(occurrences(s, None, d("2026-12-02"), d("2026-12-31"), 9).is_empty());
        assert!(is_occurrence(s, Some(&r), d("2199-12-31")));
        assert!(!is_occurrence(s, Some(&r), d("2026-11-30")));
        assert_eq!(last_start(s, Some(&r)), None);
        assert_eq!(last_start(s, None), Some(s));
    }

    #[test]
    fn hostile_rules_stay_cheap() {
        // A daily rule from 1900 queried in 2199 jumps straight there.
        let r = rule(Freq::Daily, 1, &[], End::Never);
        let t = std::time::Instant::now();
        let got = occurrences(MIN_DATE, Some(&r), d("2199-12-01"), MAX_DATE, usize::MAX);
        assert_eq!(got.len(), 31);
        // The worst COUNT case: monthly on the 31st, 999 times, from 1900 (stops at MAX_DATE).
        let r = rule(Freq::Monthly, 1, &[], End::Count(999));
        let got = occurrences(d("1900-01-31"), Some(&r), MIN_DATE, MAX_DATE, usize::MAX);
        assert_eq!(got.len(), 999);
        let r = rule(Freq::Yearly, 99, &[], End::Count(999));
        assert_eq!(last_start(d("1900-02-28"), Some(&r)), Some(d("2197-02-28")));
        assert!(t.elapsed() < std::time::Duration::from_secs(1));
    }

    /// Checks every case of a fixture in the format of `tests/fixtures/README.md`; returns the number of cases.
    fn check_fixture(text: &str) -> usize {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Fixture {
            format: u32,
            #[allow(dead_code)]
            generator: String,
            cases: Vec<Case>,
        }
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Case {
            name: String,
            start: String,
            freq: Freq,
            interval: u32,
            #[serde(default)]
            weekdays: Vec<String>,
            until: Option<String>,
            count: Option<u32>,
            from: String,
            to: String,
            expected: Vec<String>,
        }
        let fixture: Fixture = serde_json::from_str(text).expect("fixture format");
        assert_eq!(fixture.format, 1);
        assert!(!fixture.cases.is_empty());
        for case in &fixture.cases {
            let start = d(&case.start);
            let mask = case.weekdays.iter().fold(0u8, |m, w| {
                let i = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]
                    .iter()
                    .position(|x| x == w)
                    .unwrap_or_else(|| panic!("{}: weekday {w}", case.name));
                m | (1 << i)
            });
            let end = match (&case.until, case.count) {
                (Some(u), None) => End::Until(d(u)),
                (None, Some(n)) => End::Count(n),
                (None, None) => End::Never,
                _ => panic!("{}: until and count", case.name),
            };
            let weekdays = match (case.freq, mask) {
                (Freq::Weekly, 0) => 1 << weekday(start),
                (Freq::Weekly, m) => m,
                (_, 0) => 0,
                _ => panic!("{}: weekdays are for weekly rules only", case.name),
            };
            assert!(
                weekdays == 0 || weekdays & (1 << weekday(start)) != 0,
                "{}: the start must match the rule",
                case.name
            );
            assert!((1..=99).contains(&case.interval), "{}: interval", case.name);
            let r = Rule {
                freq: case.freq,
                interval: case.interval,
                weekdays,
                end,
            };
            let got: Vec<String> =
                occurrences(start, Some(&r), d(&case.from), d(&case.to), usize::MAX)
                    .into_iter()
                    .map(fmt_date)
                    .collect();
            assert_eq!(got, case.expected, "case {}", case.name);
        }
        fixture.cases.len()
    }

    /// Expected dates generated with python-dateutil (see `tests/fixtures/README.md` for the format). The file is
    /// produced once outside the build; tests and CI never need Python.
    #[test]
    fn matches_python_dateutil_fixture() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/repeat_dateutil.json"
        );
        let text = std::fs::read_to_string(path).expect("fixture file");
        let n = check_fixture(&text);
        println!("checked {n} python-dateutil cases");
    }

    /// The checker itself, on hand-checked cases in the documented format.
    const SAMPLE: &str = r#"{
      "format": 1,
      "generator": "by hand",
      "cases": [
        { "name": "monthly on the 31st", "start": "2026-01-31", "freq": "monthly", "interval": 1,
          "weekdays": [], "until": null, "count": null, "from": "2026-01-01", "to": "2026-08-31",
          "expected": ["2026-01-31", "2026-03-31", "2026-05-31", "2026-07-31", "2026-08-31"] },
        { "name": "every 2 weeks Sun Wed Fri", "start": "2026-12-02", "freq": "weekly", "interval": 2,
          "weekdays": ["SU", "WE", "FR"], "until": "2026-12-27", "count": null,
          "from": "2026-12-01", "to": "2027-01-31",
          "expected": ["2026-12-02", "2026-12-04", "2026-12-13", "2026-12-16", "2026-12-18", "2026-12-27"] },
        { "name": "leap day, 3 times, window after the first", "start": "2024-02-29", "freq": "yearly",
          "interval": 1, "until": null, "count": 3, "from": "2025-01-01", "to": "2040-12-31",
          "expected": ["2028-02-29", "2032-02-29"] }
      ]
    }"#;

    #[test]
    fn the_fixture_checker_reads_the_documented_format() {
        assert_eq!(check_fixture(SAMPLE), 3);
    }

    #[test]
    #[should_panic(expected = "case monthly on the 31st")]
    fn the_fixture_checker_fails_on_a_wrong_date() {
        check_fixture(&SAMPLE.replace(r#""2026-08-31"] }"#, r#""2026-08-30"] }"#));
    }
}
