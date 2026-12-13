//! Every input is checked here, in Rust, before it reaches the database (the SQL CHECK constraints are a second
//! line). Limits follow the editor in the mockup: interval 1-99, count 1-999, reminder amounts 0-999.

use jiff::civil::Date;

use super::error::{DataError, Result};
use super::model::{EventInput, Reminder, Repeat, SettingsPatch};
use super::repeat::{End, Freq, Rule, last_start};
use super::time::{
    self, MAX_DATE, MIN_DATE, add_days, day_number, fmt_date, fmt_local, parse_date, parse_local,
};

pub const MAX_TITLE: usize = 500;
pub const MAX_LOCATION: usize = 500;
pub const MAX_DESCRIPTION: usize = 20_000;
pub const MAX_REMINDERS: usize = 10;
pub const MAX_REMINDER_AMOUNT: u32 = 999;
pub const MAX_INTERVAL: u32 = 99;
pub const MAX_COUNT: u32 = 999;
/// The longest single event or occurrence (all-day: last day minus first day; timed: end minus start).
pub const MAX_EVENT_DAYS: i64 = 366;
/// The longest range one `list_occurrences` call may ask for (month view ± 1 needs about 100 days).
pub const MAX_RANGE_DAYS: i64 = 400;

/// The event colour swatches (BUILD_V1.md 4.1); the calendar colours are among them.
pub const EVENT_COLORS: [&str; 8] = [
    "#ff7a7a", "#ffb86b", "#ffe066", "#6fe3a0", "#5ce1e6", "#6ec1ff", "#c79bff", "#ff8fc8",
];
pub const ACCENTS: [&str; 4] = ["#0b6fe8", "#7a4dff", "#e0457b", "#17a673"];

/// An event ready to be written: normalised text, canonical zone names and the derived columns.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ValidEvent {
    pub calendar_id: i64,
    pub title: String,
    pub color: Option<String>,
    pub location: String,
    pub description: String,
    pub all_day: bool,
    pub start_local: String,
    pub end_local: String,
    pub tz_start: Option<String>,
    pub tz_end: Option<String>,
    pub start_utc: Option<i64>,
    pub end_utc: Option<i64>,
    pub rule: Option<Rule>,
    /// Last day any occurrence can touch (in the start zone), `None` when the series never ends.
    pub last_date: Option<String>,
    pub reminders: Vec<Reminder>,
}

impl ValidEvent {
    /// The start as the "clear deleted occurrences" rule compares it (date, time, zone, all day).
    pub fn start_key(&self) -> (bool, &str, Option<&str>) {
        (self.all_day, &self.start_local, self.tz_start.as_deref())
    }
}

fn text(value: &str, max: usize, what: &str) -> Result<String> {
    let value = value.trim();
    if value.chars().count() > max {
        return Err(DataError::invalid(format!(
            "The {what} is too long (at most {max} characters)."
        )));
    }
    if value.contains('\0') {
        return Err(DataError::invalid(format!(
            "The {what} contains a NUL character."
        )));
    }
    Ok(value.to_owned())
}

pub fn date_in_range(s: &str, what: &str) -> Result<Date> {
    let d = parse_date(s)
        .ok_or_else(|| DataError::invalid(format!("The {what} is not a valid date.")))?;
    if !time::in_range(d) {
        return Err(DataError::invalid(format!(
            "The {what} must be between {} and {}.",
            fmt_date(MIN_DATE),
            fmt_date(MAX_DATE)
        )));
    }
    Ok(d)
}

pub fn reminders(list: &[Reminder]) -> Result<Vec<Reminder>> {
    if list.len() > MAX_REMINDERS {
        return Err(DataError::invalid(format!(
            "At most {MAX_REMINDERS} notifications per event."
        )));
    }
    let mut out: Vec<Reminder> = Vec::with_capacity(list.len());
    for r in list {
        if r.amount > MAX_REMINDER_AMOUNT {
            return Err(DataError::invalid(format!(
                "A notification can be at most {MAX_REMINDER_AMOUNT} {} before.",
                r.unit.as_str()
            )));
        }
        if !out.contains(r) {
            out.push(*r);
        }
    }
    Ok(out)
}

pub fn color(value: Option<&str>) -> Result<Option<String>> {
    let Some(value) = value else {
        return Ok(None);
    };
    let lower = value.to_ascii_lowercase();
    if EVENT_COLORS.contains(&lower.as_str()) {
        Ok(Some(lower))
    } else {
        Err(DataError::invalid(
            "That colour is not one of the event colours.",
        ))
    }
}

pub fn rule(repeat: Option<&Repeat>, start: Date) -> Result<Option<Rule>> {
    let Some(r) = repeat else {
        return Ok(None);
    };
    if !(1..=MAX_INTERVAL).contains(&r.interval) {
        return Err(DataError::invalid(format!(
            "Repeat every 1 to {MAX_INTERVAL}."
        )));
    }
    let end = match (&r.until, r.count) {
        (Some(_), Some(_)) => {
            return Err(DataError::invalid(
                "A repeat ends on a date or after a number of times, not both.",
            ));
        }
        (Some(u), None) => {
            let until = date_in_range(u, "repeat end date")?;
            if until < start {
                return Err(DataError::invalid(
                    "The repeat ends before the event starts.",
                ));
            }
            End::Until(until)
        }
        (None, Some(n)) => {
            if !(1..=MAX_COUNT).contains(&n) {
                return Err(DataError::invalid(format!(
                    "A repeat happens 1 to {MAX_COUNT} times."
                )));
            }
            End::Count(n)
        }
        (None, None) => End::Never,
    };
    let mut mask = 0u8;
    for &wd in &r.weekdays {
        if wd > 6 {
            return Err(DataError::invalid(
                "Weekdays are 0 (Sunday) to 6 (Saturday).",
            ));
        }
        mask |= 1 << wd;
    }
    let weekdays = match r.freq {
        Freq::Weekly if mask == 0 => 1 << time::weekday(start),
        Freq::Weekly => mask,
        _ if mask != 0 => {
            return Err(DataError::invalid("Weekdays are only for weekly repeats."));
        }
        _ => 0,
    };
    Ok(Some(Rule {
        freq: r.freq,
        interval: r.interval,
        weekdays,
        end,
    }))
}

/// The JSON form of a stored rule (weekdays filled in).
pub fn repeat_of(rule: &Rule) -> Repeat {
    Repeat {
        freq: rule.freq,
        interval: rule.interval,
        weekdays: (0..7).filter(|wd| rule.weekdays & (1 << wd) != 0).collect(),
        until: rule.until().map(fmt_date),
        count: rule.count(),
    }
}

/// `last_date`: the last occurrence's start plus the event's length in days (rounded up, plus one for DST).
fn last_date(start: Date, rule: Option<&Rule>, length_days: i64) -> Option<String> {
    let last = last_start(start, rule)?;
    Some(fmt_date(add_days(last, length_days)?.min(MAX_DATE)))
}

pub fn event(input: &EventInput) -> Result<ValidEvent> {
    let title = text(&input.title, MAX_TITLE, "title")?;
    if title.is_empty() {
        return Err(DataError::invalid("Add a title."));
    }
    let location = text(&input.location, MAX_LOCATION, "location")?;
    if input.description.chars().count() > MAX_DESCRIPTION || input.description.contains('\0') {
        return Err(DataError::invalid(format!(
            "The description is too long (at most {MAX_DESCRIPTION} characters)."
        )));
    }
    let color = color(input.color.as_deref())?;
    let reminders = reminders(&input.reminders)?;

    if input.all_day {
        let start = date_in_range(&input.start, "start date")?;
        let end = date_in_range(&input.end, "end date")?;
        if end < start {
            return Err(DataError::invalid(
                "The end is before the start. Check the dates, times and time zones.",
            ));
        }
        let span = day_number(end) - day_number(start);
        if span >= MAX_EVENT_DAYS {
            return Err(DataError::invalid(format!(
                "An event can last at most {MAX_EVENT_DAYS} days."
            )));
        }
        let rule = rule(input.repeat.as_ref(), start)?;
        return Ok(ValidEvent {
            calendar_id: input.calendar_id,
            title,
            color,
            location,
            description: input.description.clone(),
            all_day: true,
            start_local: fmt_date(start),
            end_local: fmt_date(end),
            tz_start: None,
            tz_end: None,
            start_utc: None,
            end_utc: None,
            last_date: last_date(start, rule.as_ref(), span),
            rule,
            reminders,
        });
    }

    let start = parse_local(&input.start)
        .ok_or_else(|| DataError::invalid("The start is not a valid date and time."))?;
    let end = parse_local(&input.end)
        .ok_or_else(|| DataError::invalid("The end is not a valid date and time."))?;
    for (d, what) in [(start.date(), "start date"), (end.date(), "end date")] {
        if !time::in_range(d) {
            return Err(DataError::invalid(format!(
                "The {what} must be between {} and {}.",
                fmt_date(MIN_DATE),
                fmt_date(MAX_DATE)
            )));
        }
    }
    let tz_start_name = input
        .tz_start
        .as_deref()
        .ok_or_else(|| DataError::invalid("Pick a time zone for the start."))?;
    let (tz_s, tz_start) =
        time::zone(tz_start_name).ok_or_else(|| DataError::invalid("Unknown start time zone."))?;
    let (tz_e, tz_end) = match input.tz_end.as_deref() {
        None => (tz_s.clone(), tz_start.clone()),
        Some(name) => {
            time::zone(name).ok_or_else(|| DataError::invalid("Unknown end time zone."))?
        }
    };
    let start_utc = time::to_instant(start, &tz_s)
        .ok_or_else(|| DataError::invalid("The start cannot be placed in its time zone."))?;
    let end_utc = time::to_instant(end, &tz_e)
        .ok_or_else(|| DataError::invalid("The end cannot be placed in its time zone."))?;
    // Compared as instants, so that zones are taken into account (BUILD_V1.md 4.6).
    if end_utc <= start_utc {
        return Err(DataError::invalid(
            "The end is before the start. Check the dates, times and time zones.",
        ));
    }
    let length = end_utc - start_utc;
    if length > MAX_EVENT_DAYS * 86_400 {
        return Err(DataError::invalid(format!(
            "An event can last at most {MAX_EVENT_DAYS} days."
        )));
    }
    let rule = rule(input.repeat.as_ref(), start.date())?;
    let length_days = length.div_euclid(86_400) + 2;
    Ok(ValidEvent {
        calendar_id: input.calendar_id,
        title,
        color,
        location,
        description: input.description.clone(),
        all_day: false,
        start_local: fmt_local(start),
        end_local: fmt_local(end),
        tz_start: Some(tz_start),
        tz_end: Some(tz_end),
        start_utc: Some(start_utc),
        end_utc: Some(end_utc),
        last_date: last_date(start.date(), rule.as_ref(), length_days),
        rule,
        reminders,
    })
}

/// A query range: both dates inclusive, at most `MAX_RANGE_DAYS` days.
pub fn range(from: &str, to: &str) -> Result<(Date, Date)> {
    let from = date_in_range(from, "range start")?;
    let to = date_in_range(to, "range end")?;
    if to < from {
        return Err(DataError::invalid("The range ends before it starts."));
    }
    if day_number(to) - day_number(from) >= MAX_RANGE_DAYS {
        return Err(DataError::invalid(format!(
            "A range can cover at most {MAX_RANGE_DAYS} days."
        )));
    }
    Ok((from, to))
}

/// Settings allow-list: returns the `(key, value)` pairs to write; a `None` value removes the key (back to the
/// default).
pub fn settings(patch: &SettingsPatch) -> Result<Vec<(&'static str, Option<String>)>> {
    let mut out = Vec::new();
    if let Some(view) = patch.view {
        out.push(("view", Some(view.as_str().to_owned())));
    }
    match &patch.selected_date {
        None => {}
        Some(None) => out.push(("selectedDate", None)),
        Some(Some(d)) => out.push((
            "selectedDate",
            Some(fmt_date(date_in_range(d, "selected date")?)),
        )),
    }
    if let Some(accent) = &patch.accent {
        let lower = accent.to_ascii_lowercase();
        if !ACCENTS.contains(&lower.as_str()) {
            return Err(DataError::invalid("That accent colour is not offered."));
        }
        out.push(("accent", Some(lower)));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::error::ErrorKind;
    use crate::data::model::ReminderUnit;

    pub fn timed(start: &str, end: &str, tz: &str) -> EventInput {
        EventInput {
            calendar_id: 1,
            title: "Standup".into(),
            color: None,
            location: String::new(),
            description: String::new(),
            all_day: false,
            start: start.into(),
            end: end.into(),
            tz_start: Some(tz.into()),
            tz_end: Some(tz.into()),
            repeat: None,
            reminders: vec![],
            attachments: Default::default(),
        }
    }

    fn invalid(input: &EventInput) -> String {
        let e = event(input).expect_err("should be refused");
        assert_eq!(e.kind, ErrorKind::Invalid);
        e.message
    }

    #[test]
    fn end_before_start_is_compared_in_utc_across_zones() {
        // 09:00 in Seoul is 00:00 UTC; 20:00 the previous evening in New York is 01:00 UTC: later, so valid.
        let mut e = timed("2026-12-01T09:00", "2026-11-30T20:00", "Asia/Seoul");
        e.tz_end = Some("America/New_York".into());
        let v = event(&e).expect("valid across zones");
        assert_eq!(v.end_utc.unwrap() - v.start_utc.unwrap(), 3600);
        // 18:00 in New York is 23:00 UTC: before the start.
        e.end = "2026-11-30T18:00".into();
        assert!(invalid(&e).starts_with("The end is before the start"));
        // Equal is refused too.
        let same = timed("2026-12-01T09:00", "2026-12-01T09:00", "UTC");
        assert!(invalid(&same).starts_with("The end is before the start"));
    }

    #[test]
    fn zones_are_checked_and_canonical() {
        let mut e = timed("2026-12-01T09:00", "2026-12-01T10:00", "europe/paris");
        e.tz_end = None;
        let v = event(&e).expect("valid");
        assert_eq!(v.tz_start.as_deref(), Some("Europe/Paris"));
        assert_eq!(v.tz_end.as_deref(), Some("Europe/Paris"));
        e.tz_start = Some("Europe/Atlantis".into());
        assert_eq!(invalid(&e), "Unknown start time zone.");
        e.tz_start = None;
        assert_eq!(invalid(&e), "Pick a time zone for the start.");
    }

    #[test]
    fn text_lengths_and_title() {
        let mut e = timed("2026-12-01T09:00", "2026-12-01T10:00", "UTC");
        e.title = "  ".into();
        assert_eq!(invalid(&e), "Add a title.");
        e.title = "x".repeat(MAX_TITLE + 1);
        assert!(invalid(&e).contains("too long"));
        e.title = "한".repeat(MAX_TITLE);
        assert!(event(&e).is_ok(), "characters, not bytes");
        e.location = "x".repeat(MAX_LOCATION + 1);
        assert!(invalid(&e).contains("location"));
        e.location.clear();
        e.description = "x".repeat(MAX_DESCRIPTION + 1);
        assert!(invalid(&e).contains("description"));
        e.description = "a\0b".into();
        assert!(event(&e).is_err());
    }

    #[test]
    fn colours_dates_and_lengths() {
        let mut e = timed("2026-12-01T09:00", "2026-12-01T10:00", "UTC");
        e.color = Some("#FF7A7A".into());
        assert_eq!(event(&e).unwrap().color.as_deref(), Some("#ff7a7a"));
        e.color = Some("#123456".into());
        assert!(invalid(&e).contains("colour"));
        e.color = Some("red; drop table".into());
        assert!(invalid(&e).contains("colour"));
        e.color = None;
        e.start = "1899-12-31T09:00".into();
        assert!(invalid(&e).contains("between"));
        e.start = "2026-12-01 09:00".into();
        assert!(invalid(&e).contains("valid"));
        let long = timed("2026-01-01T00:00", "2027-01-03T00:00", "UTC");
        assert!(invalid(&long).contains("at most"));
        let mut all_day = timed("2026-12-01", "2026-12-03", "UTC");
        all_day.all_day = true;
        let v = event(&all_day).expect("valid all-day");
        assert_eq!(
            (v.tz_start, v.start_utc, v.last_date.as_deref()),
            (None, None, Some("2026-12-03"))
        );
        all_day.end = "2026-11-30".into();
        assert!(invalid(&all_day).starts_with("The end is before the start"));
        all_day.end = "2026-12-01T10:00".into();
        assert!(invalid(&all_day).contains("valid date"));
    }

    #[test]
    fn repeat_rules_are_bounded() {
        let mut e = timed("2026-12-02T09:00", "2026-12-02T10:00", "UTC");
        let rep = |freq, interval, weekdays: Vec<u8>, until: Option<&str>, count| Repeat {
            freq,
            interval,
            weekdays,
            until: until.map(Into::into),
            count,
        };
        e.repeat = Some(rep(Freq::Weekly, 1, vec![], None, None));
        let v = event(&e).unwrap();
        assert_eq!(v.rule.unwrap().weekdays, 1 << 3, "a Wednesday start");
        assert_eq!(v.last_date, None);
        e.repeat = Some(rep(Freq::Weekly, 0, vec![], None, None));
        assert!(invalid(&e).contains("Repeat every"));
        e.repeat = Some(rep(Freq::Weekly, 100, vec![], None, None));
        assert!(invalid(&e).contains("Repeat every"));
        e.repeat = Some(rep(Freq::Weekly, 1, vec![7], None, None));
        assert!(invalid(&e).contains("Weekdays"));
        e.repeat = Some(rep(Freq::Monthly, 1, vec![1], None, None));
        assert!(invalid(&e).contains("only for weekly"));
        e.repeat = Some(rep(Freq::Daily, 1, vec![], Some("2026-12-31"), Some(3)));
        assert!(invalid(&e).contains("not both"));
        e.repeat = Some(rep(Freq::Daily, 1, vec![], None, Some(0)));
        assert!(invalid(&e).contains("times"));
        e.repeat = Some(rep(Freq::Daily, 1, vec![], None, Some(1000)));
        assert!(invalid(&e).contains("times"));
        e.repeat = Some(rep(Freq::Daily, 1, vec![], Some("2026-12-01"), None));
        assert!(invalid(&e).contains("before the event starts"));
        e.repeat = Some(rep(Freq::Daily, 1, vec![], Some("2026-12-10"), None));
        assert_eq!(event(&e).unwrap().last_date.as_deref(), Some("2026-12-12"));
        e.repeat = Some(rep(Freq::Daily, 2, vec![], None, Some(3)));
        assert_eq!(event(&e).unwrap().last_date.as_deref(), Some("2026-12-08"));
    }

    #[test]
    fn reminders_are_bounded_and_deduplicated() {
        let r = |amount| Reminder {
            amount,
            unit: ReminderUnit::Minutes,
        };
        assert_eq!(reminders(&[r(10), r(10), r(0)]).unwrap(), [r(10), r(0)]);
        assert!(reminders(&[r(1000)]).is_err());
        assert!(reminders(&[r(1); MAX_REMINDERS + 1]).is_err());
    }

    #[test]
    fn ranges_and_settings() {
        assert!(range("2026-12-01", "2026-12-31").is_ok());
        assert!(range("2026-12-31", "2026-12-01").is_err());
        assert!(range("2026-01-01", "2027-02-04").is_ok());
        assert!(range("2026-01-01", "2027-02-05").is_err(), "400 days");
        assert!(range("1899-12-01", "1900-01-31").is_err());
        let ok = SettingsPatch {
            view: Some(crate::data::model::View::Week),
            selected_date: Some(Some("2026-12-12".into())),
            accent: Some("#7A4DFF".into()),
        };
        assert_eq!(
            settings(&ok).unwrap(),
            [
                ("view", Some("week".into())),
                ("selectedDate", Some("2026-12-12".into())),
                ("accent", Some("#7a4dff".into()))
            ]
        );
        let bad = SettingsPatch {
            accent: Some("#000000".into()),
            ..SettingsPatch::default()
        };
        assert!(settings(&bad).is_err());
        let bad = SettingsPatch {
            selected_date: Some(Some("tomorrow".into())),
            ..SettingsPatch::default()
        };
        assert!(settings(&bad).is_err());
    }
}
