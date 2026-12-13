//! Opening, recovery and backups. Every test works in its own temporary folder (never the app's data folder).

use std::collections::BTreeMap;
use std::process::{Command, Stdio};
use std::time::{Instant, SystemTime};

use super::*;
use crate::data::db;
use crate::data::model::EventInput;
use crate::data::test_util::{Log, TempDir};
use crate::data::time::parse_date;

fn clock(day: &str) -> Clock {
    Clock {
        today: parse_date(day).unwrap(),
        stamp: format!("{}-120000", day.replace('-', "")),
    }
}

fn event(title: &str) -> EventInput {
    EventInput {
        calendar_id: 2,
        title: title.into(),
        color: None,
        location: String::new(),
        description: String::new(),
        all_day: true,
        start: "2026-12-01".into(),
        end: "2026-12-01".into(),
        tz_start: None,
        tz_end: None,
        repeat: None,
        reminders: vec![],
        attachments: Default::default(),
    }
}

fn open_ready(dir: &Path, day: &str, log: &Log) -> (Connection, Option<Recovery>) {
    // Like the opening thread: open, hand out, then the daily backup and pruning.
    match open(dir, &|l| log.line(l), &clock(day)) {
        Opened::Ready { conn, recovery } => {
            after_ready(dir, &|l| log.line(l), &clock(day), recovery.is_some());
            (conn, recovery)
        }
        other => panic!("expected Ready, got {other:?}; log:\n{}", log.text()),
    }
}

fn titles(conn: &Connection) -> Vec<String> {
    conn.prepare("SELECT title FROM events ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// Every file under `dir` with its length and a hash of its bytes.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, (usize, u64)> {
    let mut out = BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).unwrap().filter_map(Result::ok) {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                out.insert(p.strip_prefix(dir).unwrap().to_path_buf(), {
                    use std::hash::{Hash, Hasher};
                    let bytes = fs::read(&p).unwrap();
                    let mut h = std::collections::hash_map::DefaultHasher::new();
                    bytes.hash(&mut h);
                    (bytes.len(), h.finish())
                });
            }
        }
    }
    out
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .map(|r| {
            r.filter_map(Result::ok)
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

fn header_version(db: &Path) -> i32 {
    let b = fs::read(db).unwrap();
    i32::from_be_bytes([b[60], b[61], b[62], b[63]])
}

fn set_version(path: &Path, v: i64) {
    let conn = Connection::open(path).unwrap();
    conn.pragma_update(None, "user_version", v).unwrap();
}

#[test]
fn a_fresh_start_creates_the_database_and_a_daily_backup() {
    let dir = TempDir::new("fresh");
    let log = Log::default();
    let (conn, recovery) = open_ready(dir.path(), "2026-12-01", &log);
    assert!(recovery.is_none());
    let mode: String = conn
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .unwrap();
    let sync: i64 = conn
        .query_row("PRAGMA synchronous", [], |r| r.get(0))
        .unwrap();
    let fk: i64 = conn
        .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
        .unwrap();
    assert_eq!((mode.as_str(), sync, fk), ("wal", 2, 1));
    assert_eq!(user_version(&conn).unwrap(), 1);
    drop(conn);
    assert_eq!(
        names_in(&dir.path().join(BACKUP_DIR)),
        ["daily-2026-12-01.db"]
    );
    let backup = Connection::open_with_flags(
        dir.path().join(BACKUP_DIR).join("daily-2026-12-01.db"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let mode: String = backup
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        (mode.as_str(), user_version(&backup).unwrap()),
        ("delete", 1)
    );
    assert!(
        log.text().contains("created a new database (version 1)"),
        "{}",
        log.text()
    );
    assert!(
        !log.text().contains("pre-migration"),
        "a new database needs no backup"
    );
}

#[test]
fn one_daily_backup_per_day_and_pruning_keeps_seven() {
    let dir = TempDir::new("daily");
    let log = Log::default();
    drop(open_ready(dir.path(), "2026-12-01", &log));
    drop(open_ready(dir.path(), "2026-12-01", &log));
    let backups = dir.path().join(BACKUP_DIR);
    assert_eq!(names_in(&backups).len(), 1);
    // Five pre-migration backups and files that are not ours.
    let source = backups.join("daily-2026-12-01.db");
    for i in 1..=5 {
        fs::copy(
            &source,
            backups.join(format!("pre-migration-2026010{i}-000000-v1.db")),
        )
        .unwrap();
    }
    fs::write(backups.join("my-notes.txt"), b"keep me").unwrap();
    fs::write(
        backups.join("calendar.db.damaged-20260101-000000"),
        b"keep me",
    )
    .unwrap();
    for day in 2..=10 {
        drop(open_ready(dir.path(), &format!("2026-12-{day:02}"), &log));
    }
    let names = names_in(&backups);
    let daily: Vec<_> = names.iter().filter(|n| n.starts_with("daily-")).collect();
    assert_eq!(
        daily,
        [
            "daily-2026-12-04.db",
            "daily-2026-12-05.db",
            "daily-2026-12-06.db",
            "daily-2026-12-07.db",
            "daily-2026-12-08.db",
            "daily-2026-12-09.db",
            "daily-2026-12-10.db"
        ]
    );
    let pre: Vec<_> = names
        .iter()
        .filter(|n| n.starts_with("pre-migration-"))
        .collect();
    assert_eq!(
        pre,
        [
            "pre-migration-20260103-000000-v1.db",
            "pre-migration-20260104-000000-v1.db",
            "pre-migration-20260105-000000-v1.db"
        ]
    );
    assert!(names.contains(&"my-notes.txt".to_owned()));
    assert!(names.contains(&"calendar.db.damaged-20260101-000000".to_owned()));
}

#[test]
fn a_newer_database_is_not_touched_at_all() {
    let dir = TempDir::new("newer");
    let log = Log::default();
    let (mut conn, _) = open_ready(dir.path(), "2026-12-01", &log);
    db::create_event(&mut conn, &event("Dentist")).unwrap();
    drop(conn);
    set_version(&dir.path().join(DB_FILE), 7);
    assert!(
        !sidecar(&dir.path().join(DB_FILE), "-wal").exists(),
        "closed cleanly"
    );
    let before = snapshot(dir.path());

    let log = Log::default();
    let opened = open(dir.path(), &|l| log.line(l), &clock("2026-12-02"));
    assert!(
        matches!(
            opened,
            Opened::Newer {
                found: 7,
                supported: 1
            }
        ),
        "{opened:?}"
    );
    drop(opened);
    assert_eq!(
        snapshot(dir.path()),
        before,
        "no file was written, added or removed"
    );
    let text = log.text();
    assert!(
        text.contains("version 7") && text.contains("version 1"),
        "{text}"
    );
    assert!(!text.contains("Dentist"));
}

#[test]
fn a_newer_version_only_in_the_wal_is_seen_and_nothing_changes() {
    let dir = TempDir::new("newer-wal");
    let log = Log::default();
    let db_path = dir.path().join(DB_FILE);
    drop(open_ready(dir.path(), "2026-12-01", &log));
    {
        // A newer app wrote version 2 and was killed before any checkpoint: the change is only in the WAL.
        let conn = Connection::open(&db_path).unwrap();
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
            .unwrap();
        conn.execute_batch("PRAGMA wal_autocheckpoint = 0; PRAGMA user_version = 2;")
            .unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('view', 'day')",
            [],
        )
        .unwrap();
    }
    let wal = sidecar(&db_path, "-wal");
    assert!(fs::metadata(&wal).unwrap().len() > 0);
    assert_eq!(header_version(&db_path), 1, "the main file still says 1");
    let db_before = fs::read(&db_path).unwrap();
    let wal_before = fs::read(&wal).unwrap();
    let names_before = names_in(dir.path());
    let backups_before = snapshot(&dir.path().join(BACKUP_DIR));

    let log = Log::default();
    let opened = open(dir.path(), &|l| log.line(l), &clock("2026-12-02"));
    assert!(
        matches!(
            opened,
            Opened::Newer {
                found: 2,
                supported: 1
            }
        ),
        "{opened:?}"
    );
    drop(opened);
    assert_eq!(fs::read(&db_path).unwrap(), db_before, "database bytes");
    assert_eq!(fs::read(&wal).unwrap(), wal_before, "WAL bytes");
    assert_eq!(names_in(dir.path()), names_before);
    assert_eq!(
        snapshot(&dir.path().join(BACKUP_DIR)),
        backups_before,
        "no backup"
    );
    assert!(log.text().contains("version 2"), "{}", log.text());
}

#[test]
fn a_damaged_file_is_kept_and_the_newest_good_backup_restored() {
    let dir = TempDir::new("damaged");
    let log = Log::default();
    let (mut conn, _) = open_ready(dir.path(), "2026-12-01", &log);
    db::create_event(&mut conn, &event("Before the backup")).unwrap();
    drop(conn);
    let (mut conn, _) = open_ready(dir.path(), "2026-12-02", &log); // daily-2026-12-02 has the event
    db::create_event(&mut conn, &event("After the backup")).unwrap();
    drop(conn);
    let backups = dir.path().join(BACKUP_DIR);
    // Newer than the good one but unusable: a damaged backup and one from a newer app.
    let future = SystemTime::now() + Duration::from_secs(3600);
    fs::write(
        backups.join("daily-2026-12-03.db"),
        b"not a database at all",
    )
    .unwrap();
    fs::copy(
        backups.join("daily-2026-12-02.db"),
        backups.join("pre-migration-20261203-000000-v1.db"),
    )
    .unwrap();
    set_version(&backups.join("pre-migration-20261203-000000-v1.db"), 9);
    for name in ["daily-2026-12-03.db", "pre-migration-20261203-000000-v1.db"] {
        let f = fs::File::options()
            .write(true)
            .open(backups.join(name))
            .unwrap();
        f.set_modified(future).unwrap();
    }
    // The good backup was written at a known moment (in the past, so it stays older than the unusable ones).
    // Backups are chosen by modification time, so the older daily backup moves back a day as well.
    let written = SystemTime::UNIX_EPOCH + Duration::from_secs(1_764_664_200); // 2025-12-02T08:30:00Z
    for (name, t) in [
        ("daily-2026-12-01.db", written - Duration::from_secs(86_400)),
        ("daily-2026-12-02.db", written),
    ] {
        fs::File::options()
            .write(true)
            .open(backups.join(name))
            .unwrap()
            .set_modified(t)
            .unwrap();
    }

    let garbage = b"this is not what SQLite wrote".repeat(400);
    fs::write(dir.path().join(DB_FILE), &garbage).unwrap();
    let log = Log::default();
    let (conn, recovery) = open_ready(dir.path(), "2026-12-04", &log);
    let recovery = recovery.expect("recovered");
    assert_eq!(
        recovery.kept_as.as_deref(),
        Some("calendar.db.damaged-20261204-120000")
    );
    assert_eq!(
        recovery.restored_from.as_deref(),
        Some("daily-2026-12-02.db")
    );
    assert_eq!(
        recovery.restored_at,
        local_minute(written, &jiff::tz::TimeZone::system()),
        "the restored backup's own time, in the system zone"
    );
    assert!(recovery.restored_at.is_some());
    assert_eq!(titles(&conn), ["Before the backup"]);
    assert_eq!(
        fs::read(dir.path().join(recovery.kept_as.as_deref().unwrap())).unwrap(),
        garbage,
        "kept byte for byte"
    );
    let text = log.text();
    assert!(
        text.contains("damaged; its files were kept as calendar.db.damaged-20261204-120000"),
        "{text}"
    );
    assert!(
        text.contains("skipped backup daily-2026-12-03.db"),
        "{text}"
    );
    assert!(
        text.contains("skipped backup pre-migration-20261203-000000-v1.db"),
        "{text}"
    );
    assert!(
        text.contains("restored backup daily-2026-12-02.db"),
        "{text}"
    );
    assert!(
        !text.contains("Before the backup"),
        "no calendar content in the log"
    );
    // The unusable backups are left alone too.
    assert!(backups.join("daily-2026-12-03.db").exists());
}

#[test]
fn damaged_pages_are_found_by_the_check_and_the_wal_moves_with_the_file() {
    let dir = TempDir::new("pages");
    let log = Log::default();
    let (mut conn, _) = open_ready(dir.path(), "2026-12-01", &log);
    for i in 0..300 {
        let mut e = event(&format!("Event {i}"));
        e.description = "x".repeat(500);
        db::create_event(&mut conn, &e).unwrap();
    }
    drop(conn);
    let db_path = dir.path().join(DB_FILE);
    let mut bytes = fs::read(&db_path).unwrap();
    assert!(bytes.len() > 40_000);
    for b in &mut bytes[4096 * 3..4096 * 6] {
        *b = 0xa5;
    }
    fs::write(&db_path, &bytes).unwrap();
    let wal_bytes = b"left over WAL".to_vec();
    fs::write(sidecar(&db_path, "-wal"), &wal_bytes).unwrap();

    let log = Log::default();
    let (conn, recovery) = open_ready(dir.path(), "2026-12-02", &log);
    let recovery = recovery.expect("recovered");
    assert_eq!(
        recovery.restored_from.as_deref(),
        Some("daily-2026-12-01.db")
    );
    assert!(
        titles(&conn).is_empty(),
        "the backup was taken before the events"
    );
    let kept = dir.path().join(recovery.kept_as.as_deref().unwrap());
    assert_eq!(fs::read(&kept).unwrap(), bytes);
    assert_eq!(fs::read(sidecar(&kept, "-wal")).unwrap(), wal_bytes);
    assert!(quick_check(&conn).unwrap());
}

#[test]
fn without_a_good_backup_the_app_starts_empty_and_keeps_the_file() {
    let dir = TempDir::new("nobackup");
    fs::write(
        dir.path().join(DB_FILE),
        b"SQLite format 3\0 but then nothing useful".repeat(10),
    )
    .unwrap();
    let log = Log::default();
    let (conn, recovery) = open_ready(dir.path(), "2026-12-01", &log);
    let recovery = recovery.expect("recovered");
    assert_eq!(recovery.restored_from, None);
    assert_eq!(recovery.restored_at, None, "nothing was restored");
    assert!(
        dir.path()
            .join(recovery.kept_as.as_deref().unwrap())
            .exists()
    );
    assert_eq!(
        db::list_calendars(&conn).unwrap().len(),
        4,
        "a new, seeded database"
    );
    assert!(
        log.text().contains("started with an empty database"),
        "{}",
        log.text()
    );
    // A second damage on the same second gets its own name.
    drop(conn);
    fs::write(dir.path().join(DB_FILE), b"garbage again").unwrap();
    let (_, recovery) = open_ready(dir.path(), "2026-12-01", &log);
    assert_eq!(
        recovery.unwrap().kept_as.as_deref(),
        Some("calendar.db.damaged-20261201-120000-2")
    );
}

#[test]
fn wal_files_without_a_database_are_set_aside() {
    let dir = TempDir::new("orphan");
    fs::write(dir.path().join("calendar.db-wal"), b"orphan").unwrap();
    let log = Log::default();
    drop(open_ready(dir.path(), "2026-12-01", &log));
    assert_eq!(
        fs::read(dir.path().join("calendar.db.damaged-20261201-120000-wal")).unwrap(),
        b"orphan"
    );
}

#[test]
fn migrations_run_after_a_backup_and_a_failed_one_changes_nothing() {
    let dir = TempDir::new("migrate");
    let log = Log::default();
    let (mut conn, _) = open_ready(dir.path(), "2026-12-01", &log);
    db::create_event(&mut conn, &event("Kept")).unwrap();
    drop(conn);

    let broken = [
        Migration {
            version: 1,
            sql: MIGRATIONS[0].sql,
        },
        Migration {
            version: 2,
            sql: "CREATE TABLE extra (x INTEGER) STRICT; DELETE FROM events; INSERT INTO missing VALUES (1);",
        },
    ];
    let log = Log::default();
    let opened = open_with(dir.path(), &|l| log.line(l), &clock("2026-12-02"), &broken);
    assert!(matches!(opened, Opened::Failed), "{opened:?}");
    drop(opened);
    assert!(
        log.text().contains("migration to version 2 failed"),
        "{}",
        log.text()
    );
    let backups = dir.path().join(BACKUP_DIR);
    let pre = backups.join("pre-migration-20261202-120000-v1.db");
    assert!(good_backup(&pre, 1), "checked backup written first");
    assert!(
        !backups.join("daily-2026-12-02.db").exists(),
        "stopped before the daily backup"
    );
    // The database is as it was.
    let conn = Connection::open(dir.path().join(DB_FILE)).unwrap();
    assert_eq!(user_version(&conn).unwrap(), 1);
    assert_eq!(titles(&conn), ["Kept"]);
    let extra: i64 = conn
        .query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name = 'extra'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(extra, 0);
    drop(conn);

    // A good migration: backed up, applied, logged.
    let good = [
        Migration {
            version: 1,
            sql: MIGRATIONS[0].sql,
        },
        Migration {
            version: 2,
            sql: "ALTER TABLE calendars ADD COLUMN extra INTEGER NOT NULL DEFAULT 0;",
        },
    ];
    let log = Log::default();
    let Opened::Ready { conn, .. } =
        open_with(dir.path(), &|l| log.line(l), &clock("2026-12-03"), &good)
    else {
        panic!("{}", log.text());
    };
    assert_eq!(user_version(&conn).unwrap(), 2);
    assert_eq!(titles(&conn), ["Kept"]);
    assert!(backups.join("pre-migration-20261203-120000-v1.db").exists());
    assert!(
        log.text()
            .contains("migrated the database from version 1 to 2"),
        "{}",
        log.text()
    );
    drop(conn);
    // The version-1 app now refuses the version-2 database.
    let opened = open(dir.path(), &|_| {}, &clock("2026-12-04"));
    assert!(
        matches!(
            opened,
            Opened::Newer {
                found: 2,
                supported: 1
            }
        ),
        "{opened:?}"
    );
}

const CHILD_DIR: &str = "DGC_TEST_CHILD_WRITER_DIR";

/// Not a test on its own: the child process of `killing_a_writer_keeps_the_database_intact`. It writes events until
/// it is killed and records, after each commit, how many it has committed.
#[test]
#[ignore = "run as a child process by killing_a_writer_keeps_the_database_intact"]
fn child_writer() {
    let Some(dir) = std::env::var_os(CHILD_DIR) else {
        return;
    };
    let dir = PathBuf::from(dir);
    let Opened::Ready { mut conn, .. } = open(&dir, &|_| {}, &clock("2026-12-01")) else {
        panic!("child could not open the database");
    };
    let start: i64 = conn
        .query_row("SELECT count(*) FROM events", [], |r| r.get(0))
        .unwrap();
    let progress = dir.join("progress");
    for i in 0..usize::MAX {
        let mut e = event(&format!("Write {i}"));
        e.description = "y".repeat(i % 2000);
        db::create_event(&mut conn, &e).unwrap();
        let tmp = dir.join("progress.tmp");
        fs::write(&tmp, (start + i64::try_from(i).unwrap() + 1).to_string()).unwrap();
        fs::rename(&tmp, &progress).unwrap();
    }
}

#[test]
fn killing_a_writer_keeps_the_database_intact() {
    let dir = TempDir::new("kill");
    let progress = dir.path().join("progress");
    let exe = std::env::current_exe().unwrap();
    for (round, target) in [40_i64, 150, 300].into_iter().enumerate() {
        let mut child = Command::new(&exe)
            .args([
                "data::store::tests::child_writer",
                "--exact",
                "--ignored",
                "--test-threads=1",
            ])
            .env(CHILD_DIR, dir.path())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let started = Instant::now();
        let read = || {
            fs::read_to_string(&progress)
                .ok()
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(0)
        };
        while read() < target {
            if started.elapsed() > Duration::from_secs(120) || child.try_wait().unwrap().is_some() {
                let _ = child.kill();
                panic!(
                    "round {round}: the child stopped or was too slow ({} written)",
                    read()
                );
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        child.kill().unwrap(); // TerminateProcess: no cleanup, no checkpoint, mid-write
        child.wait().unwrap();
        let committed = read();

        let log = Log::default();
        let (conn, recovery) = open_ready(dir.path(), "2026-12-01", &log);
        assert!(
            recovery.is_none(),
            "round {round}: not treated as damaged: {}",
            log.text()
        );
        let check: String = conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .unwrap();
        assert_eq!(check, "ok", "round {round}");
        let n: i64 = conn
            .query_row("SELECT count(*) FROM events", [], |r| r.get(0))
            .unwrap();
        assert!(
            n >= committed,
            "round {round}: {n} rows, {committed} committed"
        );
        assert!(
            n <= committed + 1,
            "round {round}: at most the one in flight"
        );
        let orphans: i64 = conn
            .query_row(
                "SELECT count(*) FROM event_reminders WHERE event_id NOT IN (SELECT id FROM events)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(orphans, 0);
    }
}

#[test]
fn the_restore_time_is_a_local_minute_and_serialises_as_restored_at() {
    let t = SystemTime::UNIX_EPOCH + Duration::from_secs(1_764_664_259); // 2025-12-02T08:30:59Z
    let utc = jiff::tz::TimeZone::UTC;
    assert_eq!(local_minute(t, &utc).as_deref(), Some("2025-12-02T08:30"));
    let vienna = jiff::tz::TimeZone::get("Europe/Vienna").unwrap();
    assert_eq!(
        local_minute(t, &vienna).as_deref(),
        Some("2025-12-02T09:30")
    );
    let auckland = jiff::tz::TimeZone::get("Pacific/Auckland").unwrap();
    assert_eq!(
        local_minute(t, &auckland).as_deref(),
        Some("2025-12-02T21:30")
    );
    let json = serde_json::to_value(Recovery {
        cause: RecoveryCause::Missing,
        kept_as: None,
        restored_from: Some("daily-2025-12-02.db".into()),
        restored_at: local_minute(t, &utc),
    })
    .unwrap();
    assert_eq!(json["restoredAt"], "2025-12-02T08:30");
    let json = serde_json::to_value(Recovery {
        cause: RecoveryCause::Missing,
        kept_as: None,
        restored_from: None,
        restored_at: None,
    })
    .unwrap();
    assert!(json["restoredAt"].is_null());
}

// ---------- missing files, atomic restore, pruning rules, WAL reading ----------

#[test]
fn missing_database_with_backups_is_restored() {
    let dir = TempDir::new("missing");
    let log = Log::default();
    let (mut conn, _) = open_ready(dir.path(), "2026-12-01", &log);
    db::create_event(&mut conn, &event("Saved")).unwrap();
    drop(conn);
    drop(open_ready(dir.path(), "2026-12-02", &log)); // daily-2026-12-02 has the event
    fs::remove_file(dir.path().join(DB_FILE)).unwrap();
    let log = Log::default();
    let (conn, recovery) = open_ready(dir.path(), "2026-12-03", &log);
    assert!(recovery.is_some(), "log: {}", log.text());
    assert_eq!(titles(&conn), ["Saved"]);
}

#[test]
fn empty_database_file_with_backups_is_restored() {
    let dir = TempDir::new("empty");
    let log = Log::default();
    let (mut conn, _) = open_ready(dir.path(), "2026-12-01", &log);
    db::create_event(&mut conn, &event("Saved")).unwrap();
    drop(conn);
    drop(open_ready(dir.path(), "2026-12-02", &log));
    fs::write(dir.path().join(DB_FILE), b"").unwrap();
    let (conn, recovery) = open_ready(dir.path(), "2026-12-03", &log);
    assert!(recovery.is_some());
    assert_eq!(titles(&conn), ["Saved"]);
}

#[test]
fn a_good_backup_that_cannot_be_restored_right_now_is_not_replaced_by_an_empty_database() {
    let dir = TempDir::new("restore-fails");
    let log = Log::default();
    let (mut conn, _) = open_ready(dir.path(), "2026-12-01", &log);
    db::create_event(&mut conn, &event("Saved")).unwrap();
    drop(conn);
    drop(open_ready(dir.path(), "2026-12-02", &log));
    fs::remove_file(dir.path().join(DB_FILE)).unwrap();
    // A folder where the restore wants its temporary file: the restore fails for a reason that is not the backup.
    let blocker = dir.path().join(RESTORE_TMP);
    fs::create_dir(&blocker).unwrap();

    let opened = open(dir.path(), &|l| log.line(l), &clock("2026-12-03"));
    assert!(matches!(opened, Opened::Failed), "got {opened:?}");
    assert!(!dir.path().join(DB_FILE).exists(), "no empty database");

    // The next start, with the problem gone, restores it.
    fs::remove_dir(&blocker).unwrap();
    let (conn, recovery) = open_ready(dir.path(), "2026-12-04", &log);
    assert!(recovery.is_some());
    assert_eq!(titles(&conn), ["Saved"]);
}

#[test]
fn set_aside_moves_the_rollback_journal_too() {
    let dir = TempDir::new("journal");
    let db_path = dir.path().join(DB_FILE);
    fs::write(&db_path, b"garbage").unwrap();
    fs::write(sidecar(&db_path, "-journal"), b"hot journal").unwrap();
    let log = Log::default();
    let (_, recovery) = open_ready(dir.path(), "2026-12-01", &log);
    assert!(
        !sidecar(&db_path, "-journal").exists(),
        "a stale journal next to the new database"
    );
    let _ = recovery;
    assert_eq!(
        fs::read(
            dir.path()
                .join("calendar.db.damaged-20261201-120000-journal")
        )
        .unwrap(),
        b"hot journal"
    );
}

#[test]
fn newer_version_in_the_wal_without_shm_creates_nothing() {
    let dir = TempDir::new("newer-noshm");
    let log = Log::default();
    let db_path = dir.path().join(DB_FILE);
    drop(open_ready(dir.path(), "2026-12-01", &log));
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
            .unwrap();
        conn.execute_batch("PRAGMA wal_autocheckpoint = 0; PRAGMA user_version = 2;")
            .unwrap();
    }
    fs::remove_file(sidecar(&db_path, "-shm")).unwrap();
    let before = snapshot(dir.path());
    let opened = open(dir.path(), &|_| {}, &clock("2026-12-02"));
    assert!(
        matches!(
            opened,
            Opened::Newer {
                found: 2,
                supported: 1
            }
        ),
        "{opened:?}"
    );
    drop(opened);
    assert_eq!(
        snapshot(dir.path()),
        before,
        "nothing created, nothing changed"
    );
}

#[test]
fn ready_comes_before_the_daily_backup_which_uses_a_second_connection() {
    let dir = TempDir::new("after-ready");
    let backups = dir.path().join(BACKUP_DIR);
    let Opened::Ready { mut conn, .. } = open(dir.path(), &|_| {}, &clock("2026-12-01")) else {
        panic!();
    };
    assert!(
        names_in(&backups).is_empty(),
        "open() writes no daily backup"
    );
    db::create_event(&mut conn, &event("In the backup")).unwrap();
    // The commands keep the main connection; the backup reads through its own.
    after_ready(dir.path(), &|_| {}, &clock("2026-12-01"), false);
    assert_eq!(names_in(&backups), ["daily-2026-12-01.db"]);
    let b = Connection::open(backups.join("daily-2026-12-01.db")).unwrap();
    assert_eq!(titles(&b), ["In the backup"]);
    db::create_event(&mut conn, &event("Still writable")).unwrap();
}

#[test]
fn an_interrupted_restore_or_backup_leaves_nothing_behind() {
    let dir = TempDir::new("interrupted");
    let log = Log::default();
    let (mut conn, _) = open_ready(dir.path(), "2026-12-01", &log);
    db::create_event(&mut conn, &event("Saved")).unwrap();
    drop(conn);
    drop(open_ready(dir.path(), "2026-12-02", &log));
    // A kill during a restore: the damaged file was moved away, a half-written copy and its hot journal remain.
    fs::remove_file(dir.path().join(DB_FILE)).unwrap();
    fs::write(dir.path().join("calendar.db.restore.tmp"), b"half").unwrap();
    fs::write(dir.path().join("calendar.db.restore.tmp-journal"), b"hot").unwrap();
    // A kill during a backup.
    let backups = dir.path().join(BACKUP_DIR);
    fs::write(backups.join("daily-2026-12-03.db.tmp"), b"half").unwrap();
    fs::write(backups.join("daily-2026-12-03.db.tmp-journal"), b"hot").unwrap();
    let (conn, recovery) = open_ready(dir.path(), "2026-12-03", &log);
    let recovery = recovery.expect("restored");
    assert_eq!(recovery.cause, RecoveryCause::Missing);
    assert_eq!(recovery.kept_as, None, "nothing was there to keep");
    assert_eq!(titles(&conn), ["Saved"]);
    let names = names_in(dir.path());
    assert!(
        !names.iter().any(|n| n.contains("restore.tmp")),
        "{names:?}"
    );
    assert!(!dir.path().join("calendar.db-journal").exists());
    drop(conn);
    // The next normal start prunes and removes the backup leftovers.
    drop(open_ready(dir.path(), "2026-12-04", &log));
    assert!(!names_in(&backups).iter().any(|n| n.contains(".tmp")));
}

#[test]
fn pruning_keeps_the_new_backup_and_newer_versions() {
    let dir = TempDir::new("prune-rules");
    let log = Log::default();
    drop(open_ready(dir.path(), "2026-12-01", &log));
    let backups = dir.path().join(BACKUP_DIR);
    let source = backups.join("daily-2026-12-01.db");
    for day in 2..=9 {
        fs::copy(&source, backups.join(format!("daily-2026-12-{day:02}.db"))).unwrap();
    }
    // Two from a newer app (version 5): never removed, not counted.
    for day in ["2025-01-01", "2025-01-02"] {
        let p = backups.join(format!("daily-{day}.db"));
        fs::copy(&source, &p).unwrap();
        set_version(&p, 5);
    }
    // The clock was set back: today's backup sorts oldest but must stay.
    drop(open_ready(dir.path(), "2026-01-15", &log));
    let daily: Vec<String> = names_in(&backups)
        .into_iter()
        .filter(|n| n.starts_with("daily-"))
        .collect();
    assert_eq!(
        daily,
        [
            "daily-2025-01-01.db",
            "daily-2025-01-02.db",
            "daily-2026-01-15.db",
            "daily-2026-12-04.db",
            "daily-2026-12-05.db",
            "daily-2026-12-06.db",
            "daily-2026-12-07.db",
            "daily-2026-12-08.db",
            "daily-2026-12-09.db"
        ]
    );
}

#[test]
fn a_migration_that_keeps_failing_does_not_pile_up_or_push_out_older_backups() {
    let dir = TempDir::new("failing-migration");
    let log = Log::default();
    drop(open_ready(dir.path(), "2026-12-01", &log));
    let two = [
        Migration {
            version: 1,
            sql: MIGRATIONS[0].sql,
        },
        Migration {
            version: 2,
            sql: "CREATE TABLE two (x INTEGER) STRICT;",
        },
    ];
    assert!(matches!(
        open_with(dir.path(), &|_| {}, &clock("2026-12-02"), &two),
        Opened::Ready { .. }
    ));
    let three = [
        Migration {
            version: 1,
            sql: MIGRATIONS[0].sql,
        },
        Migration {
            version: 2,
            sql: "CREATE TABLE two (x INTEGER) STRICT;",
        },
        Migration {
            version: 3,
            sql: "INSERT INTO missing VALUES (1);",
        },
    ];
    for day in 3..=9 {
        let opened = open_with(
            dir.path(),
            &|_| {},
            &clock(&format!("2026-12-{day:02}")),
            &three,
        );
        assert!(matches!(opened, Opened::Failed));
    }
    let pre: Vec<String> = names_in(&dir.path().join(BACKUP_DIR))
        .into_iter()
        .filter(|n| n.starts_with("pre-migration-"))
        .collect();
    assert_eq!(
        pre,
        [
            "pre-migration-20261202-120000-v1.db",
            "pre-migration-20261207-120000-v2.db",
            "pre-migration-20261208-120000-v2.db",
            "pre-migration-20261209-120000-v2.db"
        ]
    );
}

#[test]
fn the_wal_reader_agrees_with_sqlite() {
    let dir = TempDir::new("wal-reader");
    let path = dir.path().join("x.db");
    let conn = Connection::open(&path).unwrap();
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
        .unwrap();
    conn.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (x); PRAGMA user_version = 4;
         INSERT INTO t VALUES (1); INSERT INTO t VALUES (2);",
    )
    .unwrap();
    assert_eq!(wal_user_version(&sidecar(&path, "-wal")).unwrap(), Some(4));
    conn.execute_batch("PRAGMA user_version = 9").unwrap();
    assert_eq!(wal_user_version(&sidecar(&path, "-wal")).unwrap(), Some(9));
    // An uncommitted tail is ignored: cut the last frame in half.
    drop(conn);
    let wal = sidecar(&path, "-wal");
    let bytes = fs::read(&wal).unwrap();
    fs::write(&wal, &bytes[..bytes.len() - 100]).unwrap();
    assert_eq!(wal_user_version(&wal).unwrap(), Some(4));
    fs::write(&wal, b"not a wal").unwrap();
    assert_eq!(wal_user_version(&wal).unwrap(), None);
}
