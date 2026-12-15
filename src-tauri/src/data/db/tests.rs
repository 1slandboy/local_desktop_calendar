use super::*;
use crate::data::error::ErrorKind;
use crate::data::migrate::{MIGRATIONS, run};
use crate::data::model::Repeat;

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
    run(&mut conn, MIGRATIONS).unwrap();
    conn
}

fn tz(name: &str) -> TimeZone {
    TimeZone::get(name).unwrap()
}

fn timed(start: &str, end: &str, zone: &str) -> EventInput {
    EventInput {
        calendar_id: 1,
        title: "Item".into(),
        color: None,
        location: String::new(),
        description: String::new(),
        all_day: false,
        start: start.into(),
        end: end.into(),
        tz_start: Some(zone.into()),
        tz_end: Some(zone.into()),
        repeat: None,
        reminders: vec![],
        attachments: Default::default(),
    }
}

fn all_day(start: &str, end: &str) -> EventInput {
    EventInput {
        all_day: true,
        tz_start: None,
        tz_end: None,
        ..timed(start, end, "UTC")
    }
}

fn repeat(freq: Freq, interval: u32, count: Option<u32>) -> Option<Repeat> {
    Some(Repeat {
        freq,
        interval,
        weekdays: vec![],
        until: None,
        count,
    })
}

/// `(start, end)` of every occurrence in the range, in `sys`.
fn spans(conn: &Connection, from: &str, to: &str, sys: &str) -> Vec<(String, String)> {
    list_occurrences(conn, from, to, &tz(sys))
        .unwrap()
        .occurrences
        .into_iter()
        .map(|o| (o.start, o.end))
        .collect()
}

fn starts(conn: &Connection, from: &str, to: &str, sys: &str) -> Vec<String> {
    spans(conn, from, to, sys)
        .into_iter()
        .map(|s| s.0)
        .collect()
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
        .collect()
}

#[test]
fn create_and_get_round_trip() {
    let mut c = conn();
    let mut input = timed("2026-12-01T09:00", "2026-12-01T10:30", "Asia/Seoul");
    input.title = "  Planning  ".into();
    input.color = Some("#C79BFF".into());
    input.location = "Room 4".into();
    input.description = "Line one\nLine two".into();
    input.reminders = vec![Reminder {
        amount: 10,
        unit: ReminderUnit::Minutes,
    }];
    input.repeat = Some(Repeat {
        freq: Freq::Weekly,
        interval: 2,
        weekdays: vec![4, 2, 2],
        until: Some("2027-03-01".into()),
        count: None,
    });
    let e = create_event(&mut c, &input).unwrap();
    assert_eq!(e.title, "Planning");
    assert_eq!(e.color.as_deref(), Some("#c79bff"));
    assert_eq!(
        (e.start.as_str(), e.end.as_str()),
        ("2026-12-01T09:00", "2026-12-01T10:30")
    );
    assert_eq!(e.tz_start.as_deref(), Some("Asia/Seoul"));
    let r = e.repeat.clone().unwrap();
    assert_eq!(
        (r.freq, r.interval, r.weekdays, r.until.as_deref(), r.count),
        (Freq::Weekly, 2, vec![2, 4], Some("2027-03-01"), None)
    );
    assert_eq!(e.reminders.len(), 1);
    assert_eq!(e.deleted_occurrences, 0);
    assert_eq!(e.uid.len(), 36);
    assert_eq!(&e.uid[14..15], "4");
    let again = get_event(&c, e.id).unwrap();
    assert_eq!(again, e);
    let other = create_event(&mut c, &input).unwrap();
    assert_ne!(other.uid, e.uid);

    input.calendar_id = 99;
    let err = create_event(&mut c, &input).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Invalid);
    assert_eq!(get_event(&c, 12345).unwrap_err().kind, ErrorKind::NotFound);
    assert_eq!(
        delete_event(&mut c, 12345).unwrap_err().kind,
        ErrorKind::NotFound
    );
}

#[test]
fn times_are_shown_in_the_system_zone() {
    let mut c = conn();
    // 09:00 in New York in December is 14:00 UTC, 23:00 in Seoul.
    create_event(
        &mut c,
        &timed("2026-12-01T09:00", "2026-12-01T10:00", "America/New_York"),
    )
    .unwrap();
    assert_eq!(
        spans(&c, "2026-12-01", "2026-12-01", "Asia/Seoul"),
        pairs(&[("2026-12-01T23:00", "2026-12-02T00:00")])
    );
    assert_eq!(
        spans(&c, "2026-12-01", "2026-12-01", "UTC"),
        pairs(&[("2026-12-01T14:00", "2026-12-01T15:00")])
    );
    let list = list_occurrences(&c, "2026-12-01", "2026-12-01", &tz("Asia/Seoul")).unwrap();
    assert_eq!(list.time_zone, "Asia/Seoul");
    assert!(!list.truncated);
}

#[test]
fn zones_far_apart_do_not_fall_out_of_the_range() {
    let mut c = conn();
    // 05:00 on 3 Dec at UTC+14 is 04:00 on 2 Dec at UTC-11: stored a day after the queried day.
    create_event(
        &mut c,
        &timed("2026-12-03T05:00", "2026-12-03T06:00", "Pacific/Kiritimati"),
    )
    .unwrap();
    assert_eq!(
        starts(&c, "2026-12-02", "2026-12-02", "Pacific/Pago_Pago"),
        ["2026-12-02T04:00"]
    );
    // And the other way round: 23:30 on 1 Dec at UTC-11 is 00:30 on 3 Dec at UTC+14, two days later.
    let mut c = conn();
    create_event(
        &mut c,
        &timed("2026-12-01T23:30", "2026-12-02T00:00", "Pacific/Pago_Pago"),
    )
    .unwrap();
    assert_eq!(
        starts(&c, "2026-12-03", "2026-12-03", "Pacific/Kiritimati"),
        ["2026-12-03T00:30"]
    );
    assert!(starts(&c, "2026-12-01", "2026-12-02", "Pacific/Kiritimati").is_empty());
}

#[test]
fn different_start_and_end_zones_keep_the_exact_length() {
    let mut c = conn();
    // 09:00 Seoul = 00:00 UTC; 02:00 London (GMT) = 02:00 UTC: two hours.
    let mut input = timed("2026-12-01T09:00", "2026-12-01T02:00", "Asia/Seoul");
    input.tz_end = Some("Europe/London".into());
    input.repeat = repeat(Freq::Weekly, 1, Some(3));
    let e = create_event(&mut c, &input).unwrap();
    assert_eq!(e.tz_end.as_deref(), Some("Europe/London"));
    assert_eq!(
        spans(&c, "2026-12-01", "2026-12-31", "UTC"),
        pairs(&[
            ("2026-12-01T00:00", "2026-12-01T02:00"),
            ("2026-12-08T00:00", "2026-12-08T02:00"),
            ("2026-12-15T00:00", "2026-12-15T02:00"),
        ])
    );
}

#[test]
fn dst_gaps_move_forward_and_overlaps_take_the_earlier_time() {
    let daily = |start: &str, end: &str, zone: &str| {
        let mut input = timed(start, end, zone);
        input.repeat = repeat(Freq::Daily, 1, Some(3));
        input
    };
    // New York, 8 March 2026: 02:00 jumps to 03:00, so 02:30 becomes 03:30 EDT (07:30 UTC).
    let mut c = conn();
    create_event(
        &mut c,
        &daily("2026-03-07T02:30", "2026-03-07T03:30", "America/New_York"),
    )
    .unwrap();
    assert_eq!(
        spans(&c, "2026-03-07", "2026-03-09", "UTC"),
        pairs(&[
            ("2026-03-07T07:30", "2026-03-07T08:30"),
            ("2026-03-08T07:30", "2026-03-08T08:30"),
            ("2026-03-09T06:30", "2026-03-09T07:30"),
        ])
    );
    assert_eq!(
        starts(&c, "2026-03-07", "2026-03-09", "America/New_York"),
        ["2026-03-07T02:30", "2026-03-08T03:30", "2026-03-09T02:30"]
    );
    // New York, 1 November 2026: 01:30 happens twice; the earlier one is EDT (05:30 UTC).
    let mut c = conn();
    create_event(
        &mut c,
        &daily("2026-10-31T01:30", "2026-10-31T02:00", "America/New_York"),
    )
    .unwrap();
    assert_eq!(
        starts(&c, "2026-10-31", "2026-11-02", "UTC"),
        ["2026-10-31T05:30", "2026-11-01T05:30", "2026-11-02T06:30"]
    );
    // London, 29 March 2026: 01:30 does not exist and becomes 02:30 BST (01:30 UTC).
    let mut c = conn();
    create_event(
        &mut c,
        &daily("2026-03-28T01:30", "2026-03-28T02:00", "Europe/London"),
    )
    .unwrap();
    assert_eq!(
        starts(&c, "2026-03-28", "2026-03-30", "UTC"),
        ["2026-03-28T01:30", "2026-03-29T01:30", "2026-03-30T00:30"]
    );
    // Sydney, southern hemisphere: the gap on 4 October 2026 (02:30 becomes 03:30 AEDT, 16:30 UTC the day before)
    // and the overlap on 5 April 2026 (02:30 twice; the earlier one is AEDT, 15:30 UTC the day before).
    let mut c = conn();
    create_event(
        &mut c,
        &daily("2026-10-03T02:30", "2026-10-03T03:00", "Australia/Sydney"),
    )
    .unwrap();
    assert_eq!(
        starts(&c, "2026-10-02", "2026-10-05", "UTC"),
        ["2026-10-02T16:30", "2026-10-03T16:30", "2026-10-04T15:30"]
    );
    let mut c = conn();
    create_event(
        &mut c,
        &daily("2026-04-04T02:30", "2026-04-04T03:00", "Australia/Sydney"),
    )
    .unwrap();
    assert_eq!(
        starts(&c, "2026-04-03", "2026-04-06", "UTC"),
        ["2026-04-03T15:30", "2026-04-04T15:30", "2026-04-05T16:30"]
    );
}

#[test]
fn occurrences_keep_the_first_ones_exact_length_across_dst() {
    // Two hours from 01:00 New York; on 8 March the clocks jump, so the second one ends at 04:00 local.
    let mut c = conn();
    let mut input = timed("2026-03-07T01:00", "2026-03-07T03:00", "America/New_York");
    input.repeat = repeat(Freq::Daily, 1, Some(2));
    create_event(&mut c, &input).unwrap();
    assert_eq!(
        spans(&c, "2026-03-07", "2026-03-08", "America/New_York"),
        pairs(&[
            ("2026-03-07T01:00", "2026-03-07T03:00"),
            ("2026-03-08T01:00", "2026-03-08T04:00"),
        ])
    );
}

#[test]
fn a_start_in_a_dst_gap_is_valid_and_moved() {
    let mut c = conn();
    let e = create_event(
        &mut c,
        &timed("2026-03-08T02:30", "2026-03-08T04:00", "America/New_York"),
    )
    .unwrap();
    assert_eq!(
        e.start, "2026-03-08T02:30",
        "the stored local time stays as typed"
    );
    assert_eq!(
        spans(&c, "2026-03-08", "2026-03-08", "America/New_York"),
        pairs(&[("2026-03-08T03:30", "2026-03-08T04:00")])
    );
}

#[test]
fn all_day_events_are_floating_dates() {
    let mut c = conn();
    let mut input = all_day("2026-12-24", "2026-12-26");
    input.repeat = repeat(Freq::Yearly, 1, None);
    let e = create_event(&mut c, &input).unwrap();
    assert_eq!((e.tz_start, e.tz_end), (None, None));
    for sys in [
        "Pacific/Kiritimati",
        "Pacific/Pago_Pago",
        "Asia/Seoul",
        "UTC",
    ] {
        assert_eq!(
            spans(&c, "2027-12-01", "2027-12-31", sys),
            pairs(&[("2027-12-24", "2027-12-26")]),
            "{sys}"
        );
    }
    let list = list_occurrences(&c, "2027-12-25", "2027-12-25", &tz("UTC")).unwrap();
    assert!(list.occurrences[0].all_day && list.occurrences[0].repeating);
}

#[test]
fn multi_day_occurrences_that_start_before_the_range_are_included() {
    let mut c = conn();
    create_event(&mut c, &all_day("2026-11-28", "2026-12-02")).unwrap();
    create_event(
        &mut c,
        &timed("2026-11-30T20:00", "2026-12-01T10:00", "UTC"),
    )
    .unwrap();
    let mut weekly = timed("2026-11-26T18:00", "2026-11-29T12:00", "UTC");
    weekly.repeat = repeat(Freq::Weekly, 1, None);
    create_event(&mut c, &weekly).unwrap();
    assert_eq!(
        spans(&c, "2026-12-01", "2026-12-01", "UTC"),
        pairs(&[
            ("2026-11-28", "2026-12-02"),
            ("2026-11-30T20:00", "2026-12-01T10:00"),
        ])
    );
    // The weekly one from Thursday to Sunday covers Saturday 5 December.
    assert_eq!(
        starts(&c, "2026-12-05", "2026-12-05", "UTC"),
        ["2026-12-03T18:00"]
    );
}

#[test]
fn range_edges_are_exact() {
    let mut c = conn();
    create_event(
        &mut c,
        &timed("2026-11-30T23:00", "2026-12-01T00:00", "UTC"),
    )
    .unwrap(); // ends at the range start
    create_event(
        &mut c,
        &timed("2026-12-31T23:59", "2027-01-01T00:30", "UTC"),
    )
    .unwrap(); // starts in the last minute
    create_event(
        &mut c,
        &timed("2027-01-01T00:00", "2027-01-01T01:00", "UTC"),
    )
    .unwrap(); // starts at the range end
    create_event(&mut c, &all_day("2026-11-30", "2026-11-30")).unwrap();
    create_event(&mut c, &all_day("2026-12-31", "2026-12-31")).unwrap();
    assert_eq!(
        starts(&c, "2026-12-01", "2026-12-31", "UTC"),
        ["2026-12-31", "2026-12-31T23:59"]
    );
}

#[test]
fn hidden_calendars_are_left_out() {
    let mut c = conn();
    let mut family = all_day("2026-12-05", "2026-12-05");
    family.calendar_id = 3;
    create_event(&mut c, &family).unwrap();
    create_event(&mut c, &all_day("2026-12-05", "2026-12-05")).unwrap();
    set_calendar_hidden(&mut c, 3, true).unwrap();
    let list = list_occurrences(&c, "2026-12-01", "2026-12-31", &tz("UTC")).unwrap();
    assert_eq!(list.occurrences.len(), 1);
    assert_eq!(list.occurrences[0].calendar_id, 1);
    assert_eq!(
        list.occurrences[0].color, "#6ec1ff",
        "the calendar's colour"
    );
    set_calendar_hidden(&mut c, 3, false).unwrap();
    assert_eq!(starts(&c, "2026-12-01", "2026-12-31", "UTC").len(), 2);
    assert_eq!(
        set_calendar_hidden(&mut c, 9, true).unwrap_err().kind,
        ErrorKind::NotFound
    );
}

#[test]
fn deleted_occurrences_are_hidden_counted_and_still_count_towards_n() {
    let mut c = conn();
    let mut input = timed("2026-12-01T09:00", "2026-12-01T10:00", "UTC");
    input.repeat = repeat(Freq::Daily, 1, Some(3));
    let e = create_event(&mut c, &input).unwrap();
    delete_occurrence(&mut c, e.id, "2026-12-02").unwrap();
    delete_occurrence(&mut c, e.id, "2026-12-02").unwrap(); // twice is fine
    assert_eq!(
        starts(&c, "2026-12-01", "2026-12-31", "UTC"),
        ["2026-12-01T09:00", "2026-12-03T09:00"],
        "the deleted one still counts: no fourth day"
    );
    assert_eq!(get_event(&c, e.id).unwrap().deleted_occurrences, 1);
    let err = delete_occurrence(&mut c, e.id, "2026-12-04").unwrap_err();
    assert_eq!(err.kind, ErrorKind::Invalid, "past the count");
    let err = delete_occurrence(&mut c, e.id, "2026-12-02T09:00").unwrap_err();
    assert_eq!(err.kind, ErrorKind::Invalid);
    let single = create_event(
        &mut c,
        &timed("2026-12-01T09:00", "2026-12-01T10:00", "UTC"),
    )
    .unwrap();
    assert_eq!(
        delete_occurrence(&mut c, single.id, "2026-12-01")
            .unwrap_err()
            .kind,
        ErrorKind::Invalid
    );
    assert_eq!(
        delete_occurrence(&mut c, 999, "2026-12-01")
            .unwrap_err()
            .kind,
        ErrorKind::NotFound
    );
}

#[test]
fn the_occurrence_date_is_in_the_events_own_zone() {
    let mut c = conn();
    // 23:30 in New York is the next morning in Seoul.
    let mut input = timed("2026-12-01T23:30", "2026-12-02T00:30", "America/New_York");
    input.repeat = repeat(Freq::Daily, 1, None);
    let e = create_event(&mut c, &input).unwrap();
    let list = list_occurrences(&c, "2026-12-03", "2026-12-03", &tz("Asia/Seoul")).unwrap();
    let o = &list.occurrences[0];
    assert_eq!(
        (o.start.as_str(), o.occurrence_date.as_str()),
        ("2026-12-03T13:30", "2026-12-02")
    );
    delete_occurrence(&mut c, e.id, &o.occurrence_date).unwrap();
    assert!(starts(&c, "2026-12-03", "2026-12-03", "Asia/Seoul").is_empty());
}

#[test]
fn saving_clears_deleted_occurrences_only_when_the_start_or_rule_changes() {
    let mut c = conn();
    let mut input = timed("2026-12-01T09:00", "2026-12-01T10:00", "UTC");
    input.repeat = repeat(Freq::Daily, 1, None);
    let e = create_event(&mut c, &input).unwrap();
    let delete_two = |c: &mut Connection| {
        delete_occurrence(c, e.id, "2026-12-02").unwrap();
        delete_occurrence(c, e.id, "2026-12-03").unwrap();
    };
    delete_two(&mut c);

    // Title, end, location, colour, reminders: kept.
    let mut same_start = input.clone();
    same_start.title = "Renamed".into();
    same_start.end = "2026-12-01T11:00".into();
    same_start.color = Some("#ffe066".into());
    let u = update_event(&mut c, e.id, &same_start).unwrap();
    assert_eq!((u.cleared_occurrences, u.event.deleted_occurrences), (0, 2));
    assert_eq!(u.event.title, "Renamed");
    assert_eq!(u.event.uid, e.uid);
    assert_eq!(u.event.created_at, e.created_at);

    type Change = Box<dyn Fn(&mut EventInput)>;
    let changes: Vec<(&str, Change)> = vec![
        (
            "start time",
            Box::new(|i| i.start = "2026-12-01T08:00".into()),
        ),
        (
            "start zone",
            Box::new(|i| {
                i.tz_start = Some("Europe/Paris".into());
                i.tz_end = Some("Europe/Paris".into());
            }),
        ),
        (
            "all day",
            Box::new(|i| {
                i.all_day = true;
                i.start = "2026-12-01".into();
                i.end = "2026-12-01".into();
            }),
        ),
        (
            "interval",
            Box::new(|i| i.repeat = repeat(Freq::Daily, 1, Some(50))),
        ),
        ("no repeat", Box::new(|i| i.repeat = None)),
    ];
    for (what, change) in changes {
        // Back to the original, with two deleted occurrences.
        update_event(&mut c, e.id, &input).unwrap();
        c.execute("DELETE FROM event_exceptions", []).unwrap();
        delete_two(&mut c);
        let mut changed = input.clone();
        change(&mut changed);
        let u = update_event(&mut c, e.id, &changed).unwrap();
        assert_eq!(u.cleared_occurrences, 2, "{what}");
        assert_eq!(u.event.deleted_occurrences, 0, "{what}");
    }
    assert_eq!(
        update_event(&mut c, 999, &input).unwrap_err().kind,
        ErrorKind::NotFound
    );
    let mut bad = input.clone();
    bad.end = "2026-12-01T08:00".into();
    assert_eq!(
        update_event(&mut c, e.id, &bad).unwrap_err().kind,
        ErrorKind::Invalid
    );
}

#[test]
fn deleting_a_series_removes_its_rows() {
    let mut c = conn();
    let mut input = timed("2026-12-01T09:00", "2026-12-01T10:00", "UTC");
    input.repeat = repeat(Freq::Daily, 1, None);
    input.reminders = vec![Reminder {
        amount: 1,
        unit: ReminderUnit::Days,
    }];
    let e = create_event(&mut c, &input).unwrap();
    delete_occurrence(&mut c, e.id, "2026-12-05").unwrap();
    c.execute(
        "INSERT INTO attachments (event_id, file_name, stored_name, size, created_at) VALUES (?1, 'a.pdf', 'a.pdf', 3, 0)",
        [e.id],
    )
    .unwrap();
    assert_eq!(get_event(&c, e.id).unwrap().attachments.len(), 1);
    delete_event(&mut c, e.id).unwrap();
    for table in [
        "events",
        "event_exceptions",
        "event_reminders",
        "attachments",
    ] {
        let n: i64 = c
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0, "{table}");
    }
    assert!(starts(&c, "2026-12-01", "2026-12-31", "UTC").is_empty());
}

#[test]
fn monthly_and_yearly_through_the_queries() {
    let mut c = conn();
    let mut monthly = all_day("2026-01-31", "2026-01-31");
    monthly.repeat = repeat(Freq::Monthly, 1, None);
    create_event(&mut c, &monthly).unwrap();
    let mut leap = timed("2028-02-29T12:00", "2028-02-29T13:00", "Asia/Tokyo");
    leap.repeat = repeat(Freq::Yearly, 1, None);
    create_event(&mut c, &leap).unwrap();
    assert_eq!(
        starts(&c, "2026-02-01", "2026-04-30", "UTC"),
        ["2026-03-31"]
    );
    assert!(
        starts(&c, "2029-02-01", "2029-03-31", "Asia/Tokyo")
            .iter()
            .all(|s| s.ends_with("-31"))
    );
    assert_eq!(
        starts(&c, "2032-02-01", "2032-03-01", "Asia/Tokyo"),
        ["2032-02-29T12:00"]
    );
}

#[test]
fn queries_refuse_bad_ranges_and_stay_bounded() {
    let mut c = conn();
    for (from, to) in [
        ("2026-12-31", "2026-12-01"),
        ("2026-01-01", "2027-12-31"),
        ("1899-12-31", "1900-01-10"),
        ("2026-12-01", "soon"),
    ] {
        let err = list_occurrences(&c, from, to, &tz("UTC")).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Invalid, "{from} {to}");
    }
    // A daily series from 1900 queried in 2199, and a year-long event every day: both cheap.
    let mut old = all_day("1900-01-01", "1900-01-01");
    old.repeat = repeat(Freq::Daily, 1, None);
    create_event(&mut c, &old).unwrap();
    let mut long = all_day("2199-01-01", "2199-12-31");
    long.repeat = repeat(Freq::Daily, 1, None);
    create_event(&mut c, &long).unwrap();
    let t = std::time::Instant::now();
    let list = list_occurrences(&c, "2199-01-01", "2199-12-31", &tz("UTC")).unwrap();
    assert_eq!(list.occurrences.len(), 365 + 365);
    assert!(t.elapsed() < std::time::Duration::from_secs(2));
    // The per-query cap: the series that crosses it is left out whole.
    let capped = list_occurrences_in(
        &c,
        parse_date("2199-01-01").unwrap(),
        parse_date("2199-12-31").unwrap(),
        &tz("UTC"),
        400,
    )
    .unwrap();
    assert_eq!(capped.occurrences.len(), 365);
    assert!(capped.truncated);
}

#[test]
fn the_cap_drops_whole_events_newest_first() {
    let mut c = conn();
    let daily = |start: &str, n: u32| {
        let mut input = all_day(start, start);
        input.repeat = repeat(Freq::Daily, 1, Some(n));
        input
    };
    let first = create_event(&mut c, &daily("2026-12-01", 5)).unwrap();
    let second = create_event(&mut c, &all_day("2026-12-03", "2026-12-03")).unwrap();
    let crossing = create_event(&mut c, &daily("2026-12-01", 10)).unwrap();
    let newer = create_event(&mut c, &all_day("2026-12-02", "2026-12-02")).unwrap();
    let list = |max: usize| {
        list_occurrences_in(
            &c,
            parse_date("2026-12-01").unwrap(),
            parse_date("2026-12-31").unwrap(),
            &tz("UTC"),
            max,
        )
        .unwrap()
    };
    // 5 + 1 fit; the 10-day series would cross 8, so it and everything newer are left out whole.
    let capped = list(8);
    assert!(capped.truncated);
    let mut ids: Vec<_> = capped.occurrences.iter().map(|o| o.event_id).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids, [first.id, second.id]);
    assert_eq!(capped.occurrences.len(), 6);
    assert!(
        capped
            .occurrences
            .iter()
            .all(|o| o.event_id != crossing.id && o.event_id != newer.id)
    );
    // Exactly at the limit nothing is cut.
    let full = list(17);
    assert!(!full.truncated);
    assert_eq!(full.occurrences.len(), 17);
}

#[test]
fn calendars_and_their_default_reminders() {
    let mut c = conn();
    let list = list_calendars(&c).unwrap();
    let names: Vec<_> = list
        .iter()
        .map(|c| (c.name.as_str(), c.color.as_str()))
        .collect();
    assert_eq!(
        names,
        [
            ("Work", "#6ec1ff"),
            ("Personal", "#6fe3a0"),
            ("Family", "#c79bff"),
            ("Errand", "#ffb86b")
        ]
    );
    let ten = Reminder {
        amount: 10,
        unit: ReminderUnit::Minutes,
    };
    assert!(list.iter().all(|c| c.reminders == [ten] && !c.hidden));
    let day = Reminder {
        amount: 1,
        unit: ReminderUnit::Days,
    };
    assert_eq!(
        set_calendar_reminders(&mut c, 2, &[day, ten]).unwrap(),
        [day, ten]
    );
    assert_eq!(get_calendar_reminders(&c, 2).unwrap(), [day, ten]);
    assert_eq!(set_calendar_reminders(&mut c, 2, &[]).unwrap(), []);
    assert_eq!(get_calendar_reminders(&c, 2).unwrap(), []);
    assert_eq!(
        get_calendar_reminders(&c, 1).unwrap(),
        [ten],
        "others unchanged"
    );
    assert_eq!(
        get_calendar_reminders(&c, 7).unwrap_err().kind,
        ErrorKind::NotFound
    );
    assert_eq!(
        set_calendar_reminders(&mut c, 7, &[ten]).unwrap_err().kind,
        ErrorKind::NotFound
    );
    let too_far = Reminder {
        amount: 1000,
        unit: ReminderUnit::Weeks,
    };
    assert_eq!(
        set_calendar_reminders(&mut c, 1, &[too_far])
            .unwrap_err()
            .kind,
        ErrorKind::Invalid
    );
}

#[test]
fn settings_are_allow_listed() {
    let mut c = conn();
    let s = get_settings(&c).unwrap();
    assert_eq!(
        (s.view, s.selected_date, s.accent.as_str()),
        (View::Month, None, "#0b6fe8")
    );
    let s = set_settings(
        &mut c,
        &SettingsPatch {
            view: Some(View::Day),
            selected_date: Some(Some("2026-12-12".into())),
            accent: None,
        },
    )
    .unwrap();
    assert_eq!(
        (s.view, s.selected_date.as_deref(), s.accent.as_str()),
        (View::Day, Some("2026-12-12"), "#0b6fe8")
    );
    let s = set_settings(
        &mut c,
        &SettingsPatch {
            accent: Some("#E0457B".into()),
            ..SettingsPatch::default()
        },
    )
    .unwrap();
    assert_eq!((s.view, s.accent.as_str()), (View::Day, "#e0457b"));
    let bad = SettingsPatch {
        accent: Some("#ff0000".into()),
        ..SettingsPatch::default()
    };
    assert_eq!(
        set_settings(&mut c, &bad).unwrap_err().kind,
        ErrorKind::Invalid
    );
    // Unknown JSON fields are refused before anything runs.
    assert!(serde_json::from_str::<SettingsPatch>(r#"{"theme":"glass"}"#).is_err());
    // A hand-edited database cannot hand odd values to the page.
    c.execute("UPDATE settings SET value = 'year' WHERE key = 'view'", [])
        .unwrap();
    c.execute("UPDATE settings SET value = '<b>' WHERE key = 'accent'", [])
        .unwrap();
    let s = get_settings(&c).unwrap();
    assert_eq!((s.view, s.accent.as_str()), (View::Month, "#0b6fe8"));
}

#[test]
fn inputs_refuse_unknown_fields() {
    let json = r#"{"calendarId":1,"title":"x","allDay":true,"start":"2026-12-01","end":"2026-12-01","visibility":"busy"}"#;
    assert!(serde_json::from_str::<EventInput>(json).is_err());
    let ok = r#"{"calendarId":1,"title":"x","allDay":true,"start":"2026-12-01","end":"2026-12-01",
                 "repeat":{"freq":"weekly","weekdays":[1,3]},"reminders":[{"amount":10,"unit":"minutes"}]}"#;
    let input: EventInput = serde_json::from_str(ok).unwrap();
    assert_eq!(input.repeat.unwrap().interval, 1);
    let bad_unit = r#"{"calendarId":1,"title":"x","allDay":true,"start":"2026-12-01","end":"2026-12-01",
                       "reminders":[{"amount":10,"unit":"seconds"}]}"#;
    assert!(serde_json::from_str::<EventInput>(bad_unit).is_err());
    let negative = r#"{"calendarId":1,"title":"x","allDay":true,"start":"2026-12-01","end":"2026-12-01",
                       "reminders":[{"amount":-1,"unit":"minutes"}]}"#;
    assert!(serde_json::from_str::<EventInput>(negative).is_err());
}

#[test]
fn text_is_stored_as_given_and_never_interpreted() {
    let mut c = conn();
    let mut input = all_day("2026-12-01", "2026-12-01");
    input.title = "Robert'); DROP TABLE events;--".into();
    input.location = "%_\\".into();
    let e = create_event(&mut c, &input).unwrap();
    assert_eq!(get_event(&c, e.id).unwrap().title, input.title);
    assert_eq!(get_event(&c, e.id).unwrap().location, "%_\\");
    assert_eq!(list_calendars(&c).unwrap().len(), 4);
}

#[test]
fn a_null_selected_date_goes_back_to_today_and_a_missing_one_is_kept() {
    let mut c = conn();
    let patch = |json: &str| serde_json::from_str::<SettingsPatch>(json).unwrap();
    set_settings(&mut c, &patch(r#"{"selectedDate":"2026-12-12"}"#)).unwrap();
    let s = set_settings(&mut c, &patch(r#"{"view":"week"}"#)).unwrap();
    assert_eq!(
        s.selected_date.as_deref(),
        Some("2026-12-12"),
        "absent: unchanged"
    );
    let s = set_settings(&mut c, &patch(r#"{"selectedDate":null}"#)).unwrap();
    assert_eq!(s.selected_date, None, "null: back to today");
    assert_eq!(s.view, View::Week);
}

// ---------- the Tasks note ----------

fn note_rows(c: &Connection) -> i64 {
    c.query_row("SELECT count(*) FROM note", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn the_note_starts_empty_and_is_sanitised_on_write() {
    let mut c = conn();
    assert_eq!(get_note(&c).unwrap(), Note::default());
    let before = now();
    let saved = set_note(
        &mut c,
        "<p onclick=\"x()\">Buy <b>milk</b><script>bad()</script></p>",
    )
    .unwrap();
    assert_eq!(saved.html, "<p>Buy <b>milk</b></p>");
    assert!(saved.updated_at >= before, "{saved:?}");
    assert_eq!(get_note(&c).unwrap(), saved);
    assert_eq!(note_rows(&c), 1);
    assert_eq!(
        serde_json::to_value(&saved).unwrap(),
        serde_json::json!({ "html": "<p>Buy <b>milk</b></p>", "updatedAt": saved.updated_at })
    );
}

#[test]
fn a_note_with_no_visible_text_is_stored_as_empty() {
    let mut c = conn();
    set_note(&mut c, "<p>x</p>").unwrap();
    let saved = set_note(&mut c, "<p><br></p><p>&nbsp; </p><b></b>").unwrap();
    assert_eq!(saved.html, "");
    let stored: String = c
        .query_row("SELECT html FROM note WHERE id = 1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(stored, "");
    assert_eq!(note_rows(&c), 1);
}

#[test]
fn a_dirty_note_placed_in_the_database_is_cleaned_on_read() {
    let c = conn();
    c.execute(
        "UPDATE note SET html = ?1, updated_at = 7 WHERE id = 1",
        ["<img src=x onerror=alert(1)><p style=\"x\">hi<iframe src=y></iframe>"],
    )
    .unwrap();
    assert_eq!(
        get_note(&c).unwrap(),
        Note {
            html: "<p>hi</p>".into(),
            updated_at: 7
        }
    );
}

#[test]
fn saving_the_note_updates_the_time_and_keeps_one_row() {
    let mut c = conn();
    set_note(&mut c, "a").unwrap();
    c.execute("UPDATE note SET updated_at = 5 WHERE id = 1", [])
        .unwrap();
    let saved = set_note(&mut c, "b").unwrap();
    assert!(saved.updated_at > 5);
    assert_eq!(get_note(&c).unwrap().updated_at, saved.updated_at);
    // Even without the row the save puts it back (still one row).
    c.execute("DELETE FROM note", []).unwrap();
    assert_eq!(get_note(&c).unwrap(), Note::default());
    set_note(&mut c, "c").unwrap();
    assert_eq!(note_rows(&c), 1);
    assert_eq!(get_note(&c).unwrap().html, "c");
}

#[test]
fn a_note_over_the_size_cap_is_refused_and_nothing_is_stored() {
    use crate::data::note::{MAX_BYTES, MAX_INPUT_BYTES, TOO_LONG};
    let mut c = conn();
    set_note(&mut c, "kept").unwrap();
    // Exactly at the cap after cleaning: stored.
    let at_cap = "a".repeat(MAX_BYTES);
    assert_eq!(set_note(&mut c, &at_cap).unwrap().html.len(), MAX_BYTES);
    set_note(&mut c, "kept").unwrap();
    // One byte over after cleaning: refused with a message.
    let e = set_note(&mut c, &"a".repeat(MAX_BYTES + 1)).unwrap_err();
    assert_eq!((e.kind, e.message.as_str()), (ErrorKind::Invalid, TOO_LONG));
    // Escaping counts: 40,001 `&` become 200,005 bytes.
    let e = set_note(&mut c, &"&".repeat(MAX_BYTES / 5 + 1)).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Invalid);
    // Long input that cleans to little is fine below the early limit, refused above it.
    let mostly_markup = "<span>".repeat(MAX_INPUT_BYTES / 6 + 1) + "x";
    assert!(mostly_markup.len() > MAX_INPUT_BYTES);
    let e = set_note(&mut c, &mostly_markup).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Invalid);
    let under = "<span>".repeat(MAX_INPUT_BYTES / 6) + "x";
    assert!(under.len() <= MAX_INPUT_BYTES);
    assert_eq!(set_note(&mut c, &under).unwrap().html, "x");
    set_note(&mut c, "kept").unwrap();
    let _ = set_note(&mut c, &"a".repeat(MAX_INPUT_BYTES + 1)).unwrap_err();
    assert_eq!(get_note(&c).unwrap().html, "kept");
}

#[test]
fn a_stored_note_over_the_input_limit_is_not_read() {
    use crate::data::note::MAX_INPUT_BYTES;
    let c = conn();
    // Exactly at the limit (counted in UTF-8 bytes): read and cleaned.
    let mut at_limit = "<b>".to_owned() + &"한".repeat((MAX_INPUT_BYTES - 3) / 3);
    at_limit.push_str(&"a".repeat(MAX_INPUT_BYTES - at_limit.len()));
    assert_eq!(at_limit.len(), MAX_INPUT_BYTES);
    assert!(at_limit.chars().count() < MAX_INPUT_BYTES / 2);
    c.execute(
        "UPDATE note SET html = ?1, updated_at = 3 WHERE id = 1",
        [&at_limit],
    )
    .unwrap();
    let note = get_note(&c).unwrap();
    assert_eq!(note.updated_at, 3);
    assert!(note.html.starts_with("<b>한") && note.html.ends_with("a</b>"));
    // One byte over: an internal error with the fixed message, nothing of the content.
    let over = at_limit + "x";
    c.execute("UPDATE note SET html = ?1 WHERE id = 1", [&over])
        .unwrap();
    let e = get_note(&c).unwrap_err();
    assert_eq!(
        (e.kind, e.message.as_str()),
        (ErrorKind::Internal, NOTE_TOO_LONG_STORED)
    );
    assert!(!e.message.contains('한') && !e.message.contains("<b>"));
}
