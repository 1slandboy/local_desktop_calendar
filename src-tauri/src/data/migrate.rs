//! Numbered SQL migrations built into the app, tracked with `PRAGMA user_version`. Each runs in one transaction
//! together with its version bump, so a failed migration leaves the database exactly as it was. Forward only.

use rusqlite::{Connection, TransactionBehavior};

pub struct Migration {
    pub version: i64,
    pub sql: &'static str,
}

/// Every migration, in order. Add new ones at the end; never edit a released one.
pub const MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    sql: include_str!("migrations/0001_initial.sql"),
}];

/// The schema version this build writes.
pub fn latest(migrations: &[Migration]) -> i64 {
    migrations.last().map_or(0, |m| m.version)
}

pub fn user_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("PRAGMA user_version", [], |r| r.get(0))
}

/// Runs the migrations newer than the database. Returns the version reached. On an error the failed migration is
/// rolled back and the earlier ones stay applied (each is complete on its own); the caller stops there.
pub fn run(conn: &mut Connection, migrations: &[Migration]) -> Result<i64, (i64, rusqlite::Error)> {
    let start = user_version(conn).map_err(|e| (0, e))?;
    let mut version = start;
    for m in migrations.iter().filter(|m| m.version > start) {
        let step = (|| {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute_batch(m.sql)?;
            tx.pragma_update(None, "user_version", m.version)?;
            tx.commit()
        })();
        step.map_err(|e| (m.version, e))?;
        version = m.version;
    }
    Ok(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_migration_creates_the_schema_and_seeds() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        assert_eq!(run(&mut conn, MIGRATIONS).unwrap(), 1);
        assert_eq!(user_version(&conn).unwrap(), 1);
        let names: Vec<String> = conn
            .prepare("SELECT name FROM calendars ORDER BY position")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(names, ["Work", "Personal", "Family", "Errand"]);
        let reminders: i64 = conn
            .query_row("SELECT count(*) FROM calendar_reminders", [], |r| r.get(0))
            .unwrap();
        assert_eq!(reminders, 4);
        let notes: i64 = conn
            .query_row("SELECT count(*) FROM note", [], |r| r.get(0))
            .unwrap();
        assert_eq!(notes, 1);
        // Running again does nothing.
        assert_eq!(run(&mut conn, MIGRATIONS).unwrap(), 1);
        assert!(
            conn.query_row("PRAGMA foreign_key_check", [], |_| Ok(()))
                .is_err(),
            "no violations"
        );
    }

    #[test]
    fn constraints_back_up_the_validation() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        run(&mut conn, MIGRATIONS).unwrap();
        let insert = |all_day: i64,
                      start: &str,
                      end: &str,
                      tz: Option<&str>,
                      su: Option<i64>,
                      eu: Option<i64>| {
            conn.execute(
                "INSERT INTO events (uid, calendar_id, title, all_day, start_local, end_local, tz_start, tz_end,
                 start_utc, end_utc, created_at, updated_at)
                 VALUES (lower(hex(randomblob(8))), 1, 't', ?1, ?2, ?3, ?4, ?4, ?5, ?6, 0, 0)",
                rusqlite::params![all_day, start, end, tz, su, eu],
            )
        };
        assert!(insert(1, "2026-12-01", "2026-12-01", None, None, None).is_ok());
        assert!(insert(1, "2026-12-01", "2026-12-01", Some("UTC"), None, None).is_err());
        assert!(
            insert(
                0,
                "2026-12-01T09:00",
                "2026-12-01T10:00",
                Some("UTC"),
                Some(10),
                Some(20)
            )
            .is_ok()
        );
        assert!(
            insert(
                0,
                "2026-12-01T09:00",
                "2026-12-01T10:00",
                Some("UTC"),
                Some(20),
                Some(10)
            )
            .is_err()
        );
        assert!(
            insert(
                0,
                "2026-12-01",
                "2026-12-01",
                Some("UTC"),
                Some(10),
                Some(20)
            )
            .is_err()
        );
        assert!(
            conn.execute("UPDATE events SET calendar_id = 99", [])
                .is_err(),
            "foreign key"
        );
        assert!(
            conn.execute("UPDATE events SET color = '#FFFFFF'", [])
                .is_err()
        );
        assert!(
            conn.execute("UPDATE events SET repeat_freq = 'weekly'", [])
                .is_err(),
            "weekly needs weekdays"
        );
        assert!(
            conn.execute("UPDATE events SET repeat_freq = 'hourly'", [])
                .is_err()
        );
        assert!(
            conn.execute("UPDATE events SET repeat_interval = 2", [])
                .is_err(),
            "no rule"
        );
        assert!(
            conn.execute("INSERT INTO note (id) VALUES (2)", [])
                .is_err(),
            "one note"
        );
        assert!(
            conn.execute("UPDATE events SET title = x'41'", []).is_err(),
            "STRICT refuses a blob title"
        );
    }

    #[test]
    fn a_failed_migration_is_rolled_back_completely() {
        let mut conn = Connection::open_in_memory().unwrap();
        run(&mut conn, MIGRATIONS).unwrap();
        conn.execute("UPDATE settings SET value = 'x'", []).unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('view', 'week')",
            [],
        )
        .unwrap();
        let broken = [
            Migration {
                version: 1,
                sql: MIGRATIONS[0].sql,
            },
            Migration {
                version: 2,
                sql: "CREATE TABLE extra (x INTEGER) STRICT;
                      UPDATE settings SET value = 'day';
                      INSERT INTO no_such_table VALUES (1);",
            },
        ];
        let (failed, _) = run(&mut conn, &broken).expect_err("must fail");
        assert_eq!(failed, 2);
        assert_eq!(user_version(&conn).unwrap(), 1);
        let extra: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name = 'extra'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(extra, 0);
        let view: String = conn
            .query_row("SELECT value FROM settings WHERE key = 'view'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(view, "week");
    }
}
