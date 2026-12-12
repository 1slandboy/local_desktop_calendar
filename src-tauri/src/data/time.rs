//! Small date and time helpers: strict text formats, day numbers and the supported date range.
//!
//! Text formats (the same in the database and over IPC):
//! - date: `YYYY-MM-DD`
//! - local date-time (no zone, minute precision): `YYYY-MM-DDTHH:MM`

use jiff::Timestamp;
use jiff::civil::{Date, DateTime, Time};
use jiff::tz::TimeZone;

/// The first and last dates the app accepts anywhere (events, repeat ends, queries). Bounding the dates bounds the
/// work any repeat rule can cause (see `repeat.rs`).
pub const MIN_DATE: Date = jiff::civil::date(1900, 1, 1);
pub const MAX_DATE: Date = jiff::civil::date(2199, 12, 31);

/// Days since 1970-01-01 (negative before). Howard Hinnant's `days_from_civil`.
pub fn day_number(d: Date) -> i64 {
    let (y, m, day) = (
        i64::from(d.year()),
        i64::from(d.month()),
        i64::from(d.day()),
    );
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The date for a day number (`None` outside jiff's range).
pub fn from_day_number(n: i64) -> Option<Date> {
    let z = n + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    Date::new(
        i16::try_from(year).ok()?,
        i8::try_from(month).ok()?,
        i8::try_from(day).ok()?,
    )
    .ok()
}

pub fn add_days(d: Date, days: i64) -> Option<Date> {
    from_day_number(day_number(d).checked_add(days)?)
}

/// 0 = Sunday ... 6 = Saturday (weeks start on Sunday, BUILD_V1.md 4.14).
pub fn weekday(d: Date) -> u8 {
    // to_sunday_zero_offset is 0..=6.
    d.weekday().to_sunday_zero_offset().unsigned_abs()
}

pub fn in_range(d: Date) -> bool {
    (MIN_DATE..=MAX_DATE).contains(&d)
}

fn digits(b: &[u8]) -> Option<i32> {
    if b.is_empty() || !b.iter().all(u8::is_ascii_digit) {
        return None;
    }
    Some(b.iter().fold(0, |n, c| n * 10 + i32::from(c - b'0')))
}

/// `YYYY-MM-DD`, nothing else (no signs, no spaces, no other separators).
pub fn parse_date(s: &str) -> Option<Date> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y = i16::try_from(digits(&b[0..4])?).ok()?;
    let m = i8::try_from(digits(&b[5..7])?).ok()?;
    let d = i8::try_from(digits(&b[8..10])?).ok()?;
    Date::new(y, m, d).ok()
}

/// `YYYY-MM-DDTHH:MM`, nothing else.
pub fn parse_local(s: &str) -> Option<DateTime> {
    let b = s.as_bytes();
    if b.len() != 16 || b[10] != b'T' || b[13] != b':' {
        return None;
    }
    let date = parse_date(s.get(0..10)?)?;
    let h = i8::try_from(digits(&b[11..13])?).ok()?;
    let m = i8::try_from(digits(&b[14..16])?).ok()?;
    Some(date.to_datetime(Time::new(h, m, 0, 0).ok()?))
}

pub fn fmt_date(d: Date) -> String {
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

pub fn fmt_local(dt: DateTime) -> String {
    format!(
        "{}T{:02}:{:02}",
        fmt_date(dt.date()),
        dt.hour(),
        dt.minute()
    )
}

/// The instant of a local time in a zone. A time that does not exist (clocks jump forward) moves forward by the
/// gap; a time that happens twice takes the earlier one (RFC 5545, jiff's "compatible" rule).
pub fn to_instant(dt: DateTime, tz: &TimeZone) -> Option<i64> {
    tz.to_ambiguous_timestamp(dt)
        .compatible()
        .ok()
        .map(Timestamp::as_second)
}

/// The local date-time of an instant in a zone.
pub fn to_local(second: i64, tz: &TimeZone) -> Option<DateTime> {
    Some(
        Timestamp::from_second(second)
            .ok()?
            .to_zoned_datetime(tz.clone())
            .datetime(),
    )
}

/// Looks up an IANA zone by name in the bundled database. Returns the zone and its canonical name.
pub fn zone(name: &str) -> Option<(TimeZone, String)> {
    if name.is_empty() || name.len() > 64 {
        return None;
    }
    let tz = TimeZone::get(name).ok()?;
    let canonical = tz.iana_name().unwrap_or(name).to_owned();
    Some((tz, canonical))
}

/// The PC's zone, falling back to UTC when Windows' zone cannot be mapped.
pub fn system_zone() -> TimeZone {
    TimeZone::system()
}

pub fn zone_name(tz: &TimeZone) -> String {
    tz.iana_name().unwrap_or("UTC").to_owned()
}

/// Unix seconds now.
pub fn now_second() -> i64 {
    Timestamp::now().as_second()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn day_numbers_round_trip() {
        assert_eq!(day_number(jiff::civil::date(1970, 1, 1)), 0);
        assert_eq!(day_number(jiff::civil::date(2000, 3, 1)), 11_017);
        let mut n = day_number(MIN_DATE);
        while n <= day_number(MAX_DATE) {
            let d = from_day_number(n).expect("in range");
            assert_eq!(day_number(d), n);
            n += 1;
        }
        assert_eq!(weekday(jiff::civil::date(2026, 11, 29)), 0, "a Sunday");
        assert_eq!(weekday(jiff::civil::date(2026, 12, 5)), 6, "a Saturday");
    }

    #[test]
    fn formats_are_strict() {
        assert_eq!(
            parse_date("2026-02-28"),
            Some(jiff::civil::date(2026, 2, 28))
        );
        for bad in [
            "2026-02-29",
            "2026-2-28",
            "2026/02/28",
            "+026-02-28",
            "2026-02-28 ",
            "",
            "2026-13-01",
            "２０２６-02-28",
        ] {
            assert_eq!(parse_date(bad), None, "{bad}");
        }
        let dt = parse_local("2026-11-30T09:05").expect("valid");
        assert_eq!(fmt_local(dt), "2026-11-30T09:05");
        for bad in [
            "2026-11-30 09:05",
            "2026-11-30T9:05",
            "2026-11-30T24:00",
            "2026-11-30T09:60",
            "2026-11-30T09:05:00",
            "2026-11-30",
        ] {
            assert_eq!(parse_local(bad), None, "{bad}");
        }
    }

    #[test]
    fn zones_come_from_the_bundled_database() {
        let (_, name) = zone("america/new_york").expect("case-insensitive lookup");
        assert_eq!(name, "America/New_York");
        assert!(zone("UTC").is_some());
        assert!(zone("Mars/Olympus_Mons").is_none());
        assert!(zone("").is_none());
        assert!(zone(&"A".repeat(65)).is_none());
    }
}
