//! The data operations behind the commands. Every statement is parameterised; every change is one transaction.
//! These functions run on a blocking worker thread (see `commands.rs`), never on the main thread.

use std::collections::HashSet;

use jiff::civil::Date;
use jiff::tz::TimeZone;
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};

use super::error::{DataError, Result};
use super::model::{
    Attachment, Calendar, Event, EventInput, Occurrence, OccurrenceList, Reminder, ReminderUnit,
    Settings, SettingsPatch, UpdatedEvent, View,
};
use super::repeat::{self, End, Freq, Rule};
use super::time::{
    self, add_days, day_number, fmt_date, fmt_local, parse_date, parse_local, to_instant, to_local,
};
use super::validate::{self, ValidEvent};

/// The most occurrences one `list_occurrences` call returns (a 400-day range of ordinary data has far fewer).
pub const MAX_OCCURRENCES: usize = 20_000;
pub const DEFAULT_ACCENT: &str = "#0b6fe8";

fn now() -> i64 {
    time::now_second()
}

/// A random, stable event id for a later export (`xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx`). `RandomState` is seeded
/// from the OS, so no extra dependency is needed; the UNIQUE constraint backs it up.
fn new_uid() -> String {
    use std::hash::{BuildHasher, Hasher};
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let word = |salt: u64| {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u128(nanos);
        h.write_u64(n);
        h.write_u64(salt);
        h.write_u32(std::process::id());
        h.finish()
    };
    let (a, b) = (word(1), word(2));
    format!(
        "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
        a >> 32,
        (a >> 16) & 0xffff,
        a & 0x0fff,
        0x8000 | (b >> 48) & 0x3fff,
        b & 0xffff_ffff_ffff
    )
}

// ---------- rows ----------

/// The columns the expansion needs, read from one `events` row.
struct Stored {
    id: i64,
    calendar_id: i64,
    title: String,
    color: String,
    location: String,
    all_day: bool,
    start_local: String,
    end_local: String,
    tz_start: Option<String>,
    tz_end: Option<String>,
    rule: Option<Rule>,
}

fn rule_from(
    freq: Option<String>,
    interval: i64,
    weekdays: i64,
    until: Option<String>,
    count: Option<i64>,
) -> Option<Rule> {
    let freq = Freq::parse(freq.as_deref()?)?;
    let end = match (until.as_deref().and_then(parse_date), count) {
        (Some(u), _) => End::Until(u),
        (None, Some(n)) => End::Count(u32::try_from(n).ok()?),
        (None, None) => End::Never,
    };
    Some(Rule {
        freq,
        interval: u32::try_from(interval).ok()?.max(1),
        weekdays: u8::try_from(weekdays).ok()? & 0x7f,
        end,
    })
}

const STORED_COLUMNS: &str =
    "e.id, e.calendar_id, e.title, coalesce(e.color, c.color), e.location, e.all_day,
     e.start_local, e.end_local, e.tz_start, e.tz_end,
     e.repeat_freq, e.repeat_interval, e.repeat_weekdays, e.repeat_until, e.repeat_count";

fn stored(r: &Row<'_>) -> rusqlite::Result<Stored> {
    Ok(Stored {
        id: r.get(0)?,
        calendar_id: r.get(1)?,
        title: r.get(2)?,
        color: r.get(3)?,
        location: r.get(4)?,
        all_day: r.get(5)?,
        start_local: r.get(6)?,
        end_local: r.get(7)?,
        tz_start: r.get(8)?,
        tz_end: r.get(9)?,
        rule: rule_from(r.get(10)?, r.get(11)?, r.get(12)?, r.get(13)?, r.get(14)?),
    })
}

// ---------- expansion ----------

/// Occurrences of one stored event that overlap the system-zone days `from..=to`.
fn expand(
    ev: &Stored,
    deleted: &HashSet<String>,
    sys: &TimeZone,
    from: Date,
    to: Date,
    limit: usize,
) -> Vec<Occurrence> {
    let make = |date: Date, start: String, end: String| Occurrence {
        event_id: ev.id,
        occurrence_date: fmt_date(date),
        calendar_id: ev.calendar_id,
        title: ev.title.clone(),
        color: ev.color.clone(),
        location: ev.location.clone(),
        all_day: ev.all_day,
        start,
        end,
        repeating: ev.rule.is_some(),
    };
    let mut out = Vec::new();
    if ev.all_day {
        // Floating dates: the same days in every zone.
        let (Some(start), Some(end)) = (parse_date(&ev.start_local), parse_date(&ev.end_local))
        else {
            return out;
        };
        let span = (day_number(end) - day_number(start)).max(0);
        let Some(lo) = add_days(from, -span) else {
            return out;
        };
        for d in repeat::occurrences(start, ev.rule.as_ref(), lo, to, usize::MAX) {
            if deleted.contains(&fmt_date(d)) {
                continue;
            }
            let Some(last) = add_days(d, span) else {
                continue;
            };
            out.push(make(d, fmt_date(d), fmt_date(last)));
            if out.len() >= limit {
                break;
            }
        }
        return out;
    }

    let (Some(start), Some(end)) = (parse_local(&ev.start_local), parse_local(&ev.end_local))
    else {
        return out;
    };
    let zone = |name: &Option<String>| name.as_deref().and_then(time::zone).map(|(tz, _)| tz);
    let (Some(tz_s), Some(tz_e)) = (zone(&ev.tz_start), zone(&ev.tz_end)) else {
        return out;
    };
    let (Some(s0), Some(e0)) = (to_instant(start, &tz_s), to_instant(end, &tz_e)) else {
        return out;
    };
    // Every occurrence keeps the first one's exact length (at least a minute if the zone rules changed since).
    let length = (e0 - s0).max(60);
    let range_start = from.to_datetime(jiff::civil::Time::midnight());
    let Some(next_day) = add_days(to, 1) else {
        return out;
    };
    let range_end = next_day.to_datetime(jiff::civil::Time::midnight());
    let (Some(from_utc), Some(to_utc)) = (to_instant(range_start, sys), to_instant(range_end, sys))
    else {
        return out;
    };
    // The start-zone dates whose occurrences can overlap the range, one day of slack on each side.
    let (Some(lo), Some(hi)) = (to_local(from_utc - length, &tz_s), to_local(to_utc, &tz_s)) else {
        return out;
    };
    let (Some(lo), Some(hi)) = (add_days(lo.date(), -1), add_days(hi.date(), 1)) else {
        return out;
    };
    for d in repeat::occurrences(start.date(), ev.rule.as_ref(), lo, hi, usize::MAX) {
        if deleted.contains(&fmt_date(d)) {
            continue;
        }
        let Some(s) = to_instant(d.to_datetime(start.time()), &tz_s) else {
            continue;
        };
        let e = s + length;
        if e <= from_utc || s >= to_utc {
            continue;
        }
        let (Some(ls), Some(le)) = (to_local(s, sys), to_local(e, sys)) else {
            continue;
        };
        out.push(make(d, fmt_local(ls), fmt_local(le)));
        if out.len() >= limit {
            break;
        }
    }
    out
}

/// Occurrences of the visible calendars that overlap the system-zone days `from..=to` (inclusive), sorted by start.
pub fn list_occurrences(
    conn: &Connection,
    from: &str,
    to: &str,
    sys: &TimeZone,
) -> Result<OccurrenceList> {
    let (from, to) = validate::range(from, to)?;
    list_occurrences_in(conn, from, to, sys, MAX_OCCURRENCES)
}

fn list_occurrences_in(
    conn: &Connection,
    from: Date,
    to: Date,
    sys: &TimeZone,
    max: usize,
) -> Result<OccurrenceList> {
    // Start-zone dates can differ from system-zone dates by up to two days (UTC-12 against UTC+14): a three-day
    // margin on the stored dates is always enough; `expand` then decides exactly.
    let margin = |d: Date, n: i64| add_days(d, n).map(fmt_date).unwrap_or_else(|| fmt_date(d));
    let before = margin(to, 4); // start_local < before  <=>  start date <= to + 3
    let after = margin(from, -3);
    let mut stmt = conn.prepare(&format!(
        "SELECT {STORED_COLUMNS} FROM events e JOIN calendars c ON c.id = e.calendar_id
         WHERE c.hidden = 0 AND e.start_local < ?1 AND (e.last_date IS NULL OR e.last_date >= ?2)
         ORDER BY e.id"
    ))?;
    let events: Vec<Stored> = stmt
        .query_map(params![before, after], stored)?
        .collect::<rusqlite::Result<_>>()?;
    let mut exceptions =
        conn.prepare("SELECT occurrence_date FROM event_exceptions WHERE event_id = ?1")?;
    let mut occurrences = Vec::new();
    let mut truncated = false;
    for ev in &events {
        let deleted: HashSet<String> = if ev.rule.is_some() {
            exceptions
                .query_map([ev.id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?
        } else {
            HashSet::new()
        };
        // Events come oldest first; the one that would cross the cap is left out whole, and so is everything newer.
        let room = max - occurrences.len();
        let found = expand(ev, &deleted, sys, from, to, room + 1);
        if found.len() > room {
            truncated = true;
            break;
        }
        occurrences.extend(found);
    }
    occurrences.sort_by(|a, b| {
        a.start
            .get(0..10)
            .cmp(&b.start.get(0..10))
            .then_with(|| b.all_day.cmp(&a.all_day))
            .then_with(|| a.start.cmp(&b.start))
            .then_with(|| a.event_id.cmp(&b.event_id))
    });
    Ok(OccurrenceList {
        occurrences,
        truncated,
        time_zone: time::zone_name(sys),
    })
}

// ---------- events ----------

fn reminders_of(conn: &Connection, table: &str, owner: &str, id: i64) -> Result<Vec<Reminder>> {
    // `table` and `owner` are fixed names from this file, never input.
    let mut stmt = conn.prepare(&format!(
        "SELECT amount, unit FROM {table} WHERE {owner} = ?1 ORDER BY position, id"
    ))?;
    let rows = stmt.query_map([id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (amount, unit) = row?;
        if let (Ok(amount), Some(unit)) = (u32::try_from(amount), ReminderUnit::parse(&unit)) {
            out.push(Reminder { amount, unit });
        }
    }
    Ok(out)
}

fn write_reminders(
    conn: &Connection,
    table: &str,
    owner: &str,
    id: i64,
    list: &[Reminder],
) -> Result<()> {
    conn.execute(&format!("DELETE FROM {table} WHERE {owner} = ?1"), [id])?;
    let mut stmt = conn.prepare(&format!(
        "INSERT INTO {table} ({owner}, position, amount, unit) VALUES (?1, ?2, ?3, ?4)"
    ))?;
    for (i, r) in list.iter().enumerate() {
        stmt.execute(params![
            id,
            i64::try_from(i).unwrap_or(0),
            r.amount,
            r.unit.as_str()
        ])?;
    }
    Ok(())
}

fn ensure_calendar(conn: &Connection, id: i64) -> Result<()> {
    let found: Option<i64> = conn
        .query_row("SELECT id FROM calendars WHERE id = ?1", [id], |r| r.get(0))
        .optional()?;
    found
        .map(|_| ())
        .ok_or_else(|| DataError::invalid("That calendar does not exist."))
}

pub fn get_event(conn: &Connection, id: i64) -> Result<Event> {
    let row = conn
        .query_row(
            "SELECT id, uid, calendar_id, title, color, location, description, all_day, start_local, end_local,
                    tz_start, tz_end, repeat_freq, repeat_interval, repeat_weekdays, repeat_until, repeat_count,
                    created_at, updated_at,
                    (SELECT count(*) FROM event_exceptions x WHERE x.event_id = events.id)
             FROM events WHERE id = ?1",
            [id],
            |r| {
                Ok(Event {
                    id: r.get(0)?,
                    uid: r.get(1)?,
                    calendar_id: r.get(2)?,
                    title: r.get(3)?,
                    color: r.get(4)?,
                    location: r.get(5)?,
                    description: r.get(6)?,
                    all_day: r.get(7)?,
                    start: r.get(8)?,
                    end: r.get(9)?,
                    tz_start: r.get(10)?,
                    tz_end: r.get(11)?,
                    repeat: rule_from(r.get(12)?, r.get(13)?, r.get(14)?, r.get(15)?, r.get(16)?)
                        .as_ref()
                        .map(validate::repeat_of),
                    reminders: Vec::new(),
                    attachments: Vec::new(),
                    created_at: r.get(17)?,
                    updated_at: r.get(18)?,
                    deleted_occurrences: u32::try_from(r.get::<_, i64>(19)?).unwrap_or(u32::MAX),
                })
            },
        )
        .optional()?;
    let mut event = row.ok_or_else(|| DataError::not_found("That event no longer exists."))?;
    event.reminders = reminders_of(conn, "event_reminders", "event_id", id)?;
    let mut stmt = conn
        .prepare("SELECT id, file_name, size FROM attachments WHERE event_id = ?1 ORDER BY id")?;
    event.attachments = stmt
        .query_map([id], |r| {
            Ok(Attachment {
                id: r.get(0)?,
                file_name: r.get(1)?,
                size: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(event)
}

fn rule_columns(
    rule: Option<&Rule>,
) -> (Option<&'static str>, i64, i64, Option<String>, Option<i64>) {
    match rule {
        None => (None, 1, 0, None, None),
        Some(r) => (
            Some(r.freq.as_str()),
            i64::from(r.interval),
            i64::from(r.weekdays),
            r.until().map(fmt_date),
            r.count().map(i64::from),
        ),
    }
}

pub fn create_event(conn: &mut Connection, input: &EventInput) -> Result<Event> {
    let v = validate::event(input)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    ensure_calendar(&tx, v.calendar_id)?;
    let (freq, interval, weekdays, until, count) = rule_columns(v.rule.as_ref());
    let stamp = now();
    tx.execute(
        "INSERT INTO events (uid, calendar_id, title, color, location, description, all_day, start_local, end_local,
                             tz_start, tz_end, start_utc, end_utc, repeat_freq, repeat_interval, repeat_weekdays,
                             repeat_until, repeat_count, last_date, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?20)",
        params![
            new_uid(),
            v.calendar_id,
            v.title,
            v.color,
            v.location,
            v.description,
            v.all_day,
            v.start_local,
            v.end_local,
            v.tz_start,
            v.tz_end,
            v.start_utc,
            v.end_utc,
            freq,
            interval,
            weekdays,
            until,
            count,
            v.last_date,
            stamp,
        ],
    )?;
    let id = tx.last_insert_rowid();
    write_reminders(&tx, "event_reminders", "event_id", id, &v.reminders)?;
    tx.commit()?;
    get_event(conn, id)
}

/// Saves the whole series. Changing the start (date, time, zone or all day) or the repeat rule clears the series'
/// deleted occurrences; the result says how many were cleared.
pub fn update_event(conn: &mut Connection, id: i64, input: &EventInput) -> Result<UpdatedEvent> {
    let v: ValidEvent = validate::event(input)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let old = tx
        .query_row(
            "SELECT all_day, start_local, tz_start, repeat_freq, repeat_interval, repeat_weekdays, repeat_until,
                    repeat_count
             FROM events WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, bool>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    rule_from(r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?),
                ))
            },
        )
        .optional()?
        .ok_or_else(|| DataError::not_found("That event no longer exists."))?;
    ensure_calendar(&tx, v.calendar_id)?;
    let start_changed = (old.0, old.1.as_str(), old.2.as_deref()) != v.start_key();
    let rule_changed = old.3 != v.rule;
    let (freq, interval, weekdays, until, count) = rule_columns(v.rule.as_ref());
    tx.execute(
        "UPDATE events SET calendar_id = ?2, title = ?3, color = ?4, location = ?5, description = ?6, all_day = ?7,
                start_local = ?8, end_local = ?9, tz_start = ?10, tz_end = ?11, start_utc = ?12, end_utc = ?13,
                repeat_freq = ?14, repeat_interval = ?15, repeat_weekdays = ?16, repeat_until = ?17,
                repeat_count = ?18, last_date = ?19, updated_at = ?20
         WHERE id = ?1",
        params![
            id,
            v.calendar_id,
            v.title,
            v.color,
            v.location,
            v.description,
            v.all_day,
            v.start_local,
            v.end_local,
            v.tz_start,
            v.tz_end,
            v.start_utc,
            v.end_utc,
            freq,
            interval,
            weekdays,
            until,
            count,
            v.last_date,
            now(),
        ],
    )?;
    write_reminders(&tx, "event_reminders", "event_id", id, &v.reminders)?;
    let cleared = if start_changed || rule_changed {
        tx.execute("DELETE FROM event_exceptions WHERE event_id = ?1", [id])?
    } else {
        0
    };
    tx.commit()?;
    Ok(UpdatedEvent {
        event: get_event(conn, id)?,
        cleared_occurrences: u32::try_from(cleared).unwrap_or(u32::MAX),
    })
}

/// Deletes an event or a whole series (its reminders, deleted occurrences and attachment rows go with it).
pub fn delete_event(conn: &mut Connection, id: i64) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let n = tx.execute("DELETE FROM events WHERE id = ?1", [id])?;
    tx.commit()?;
    if n == 0 {
        return Err(DataError::not_found("That event no longer exists."));
    }
    Ok(())
}

/// "Delete this one": records the occurrence starting on `date` (in the event's start zone) as deleted.
pub fn delete_occurrence(conn: &mut Connection, id: i64, date: &str) -> Result<()> {
    let date = validate::date_in_range(date, "occurrence date")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (start_local, rule) = tx
        .query_row(
            "SELECT start_local, repeat_freq, repeat_interval, repeat_weekdays, repeat_until, repeat_count
             FROM events WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    rule_from(r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?),
                ))
            },
        )
        .optional()?
        .ok_or_else(|| DataError::not_found("That event no longer exists."))?;
    let Some(rule) = rule else {
        return Err(DataError::invalid(
            "That event does not repeat; delete the event instead.",
        ));
    };
    let start = start_local
        .get(0..10)
        .and_then(parse_date)
        .ok_or_else(|| DataError::internal("stored start is not a date"))?;
    if !repeat::is_occurrence(start, Some(&rule), date) {
        return Err(DataError::invalid(
            "The series has no occurrence on that date.",
        ));
    }
    tx.execute(
        "INSERT OR IGNORE INTO event_exceptions (event_id, occurrence_date) VALUES (?1, ?2)",
        params![id, fmt_date(date)],
    )?;
    tx.execute(
        "UPDATE events SET updated_at = ?2 WHERE id = ?1",
        params![id, now()],
    )?;
    tx.commit()?;
    Ok(())
}

// ---------- calendars ----------

pub fn list_calendars(conn: &Connection) -> Result<Vec<Calendar>> {
    let mut stmt = conn
        .prepare("SELECT id, name, color, position, hidden FROM calendars ORDER BY position, id")?;
    let mut list: Vec<Calendar> = stmt
        .query_map([], |r| {
            Ok(Calendar {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                position: r.get(3)?,
                hidden: r.get(4)?,
                reminders: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    for c in &mut list {
        c.reminders = reminders_of(conn, "calendar_reminders", "calendar_id", c.id)?;
    }
    Ok(list)
}

pub fn set_calendar_hidden(conn: &mut Connection, id: i64, hidden: bool) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let n = tx.execute(
        "UPDATE calendars SET hidden = ?2 WHERE id = ?1",
        params![id, hidden],
    )?;
    tx.commit()?;
    if n == 0 {
        return Err(DataError::not_found("That calendar does not exist."));
    }
    Ok(())
}

pub fn get_calendar_reminders(conn: &Connection, id: i64) -> Result<Vec<Reminder>> {
    ensure_calendar(conn, id).map_err(|_| DataError::not_found("That calendar does not exist."))?;
    reminders_of(conn, "calendar_reminders", "calendar_id", id)
}

pub fn set_calendar_reminders(
    conn: &mut Connection,
    id: i64,
    list: &[Reminder],
) -> Result<Vec<Reminder>> {
    let list = validate::reminders(list)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    ensure_calendar(&tx, id).map_err(|_| DataError::not_found("That calendar does not exist."))?;
    write_reminders(&tx, "calendar_reminders", "calendar_id", id, &list)?;
    tx.commit()?;
    Ok(list)
}

// ---------- settings ----------

pub fn get_settings(conn: &Connection) -> Result<Settings> {
    let mut stmt = conn.prepare(
        "SELECT key, value FROM settings WHERE key IN ('view', 'selectedDate', 'accent')",
    )?;
    let mut settings = Settings {
        view: View::Month,
        selected_date: None,
        accent: DEFAULT_ACCENT.to_owned(),
    };
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (key, value) = row?;
        // Values are checked again on the way out, so a hand-edited database cannot send odd values to the page.
        match key.as_str() {
            "view" => {
                if let Some(v) = View::parse(&value) {
                    settings.view = v;
                }
            }
            "selectedDate" => {
                settings.selected_date = parse_date(&value)
                    .filter(|d| time::in_range(*d))
                    .map(fmt_date);
            }
            "accent" if validate::ACCENTS.contains(&value.as_str()) => settings.accent = value,
            _ => {}
        }
    }
    Ok(settings)
}

pub fn set_settings(conn: &mut Connection, patch: &SettingsPatch) -> Result<Settings> {
    let pairs = validate::settings(patch)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for (key, value) in &pairs {
        match value {
            Some(value) => tx.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?,
            None => tx.execute("DELETE FROM settings WHERE key = ?1", [key])?,
        };
    }
    tx.commit()?;
    get_settings(conn)
}

#[cfg(test)]
mod tests;
