//! Opening `calendar.db` at start (BUILD_V1.md 4.14). Runs on its own thread, never on the main thread.
//!
//! 1. **Newer version:** the version is read straight from the files, without SQLite: from the database header, or
//!    from the newest committed copy of page 1 in the WAL (the newer version may still be only there). A database
//!    newer than this app is left exactly as it is: nothing is created, written, backed up, pruned, restored or
//!    renamed. `app.log` gets both version numbers and the data commands answer "unavailable".
//! 2. **Damaged** (`quick_check`, or SQLite refusing the file) **or missing** (no file or an empty one while backups,
//!    or WAL / journal files, are there): the files are renamed together (`-wal`, `-shm`, `-journal`) and kept next
//!    to the new database; the newest good backup that is not newer than the app is restored into a temporary file,
//!    checked and then renamed into place, so an interrupted restore leaves no half-written database. Without a good
//!    backup the app starts empty; if a good backup exists but cannot be restored, the database stays unopened. Nothing is ever deleted, and nothing is pruned after a recovery.
//! 3. **Migrations** (see `migrate.rs`), always after a checked backup (`pre-migration-<stamp>-v<from>.db`). A
//!    brand-new empty database needs no backup.
//! 4. The database is handed out (`Ready`); then `after_ready` writes the **daily backup** from a second, read-only
//!    connection and prunes.
//!
//! **Pruning** keeps the newest 7 daily backups and the newest 3 pre-migration backups per from-version, never the
//! backup just written, never a backup from a newer app version, and removes our own `.tmp` leftovers. Damaged files
//! and anything else in the folders are never touched.
//!
//! Backups are written to a `.tmp` name with SQLite's backup function, switched to a single-file journal, checked
//! (`quick_check` and version) and only then renamed into place; a process that exits mid-backup leaves only a
//! `.tmp` file, removed at the next prune. `app.log` lines hold file names, versions and SQLite error texts only,
//! never calendar content.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use jiff::civil::Date;
use rusqlite::backup::Progress;
use rusqlite::config::DbConfig;
use rusqlite::{Connection, ErrorCode, MAIN_DB, OpenFlags};

use super::migrate::{self, MIGRATIONS, Migration, user_version};
use super::model::{Recovery, RecoveryCause};
use super::time::fmt_date;

pub const DB_FILE: &str = "calendar.db";
pub const BACKUP_DIR: &str = "backups";
pub const KEEP_DAILY: usize = 7;
/// Per from-version, so that a migration that keeps failing never pushes out the backup of an older version.
pub const KEEP_PRE_MIGRATION: usize = 3;
const DAILY_PREFIX: &str = "daily-";
const PRE_MIGRATION_PREFIX: &str = "pre-migration-";
/// Where a backup is restored before it is renamed to `calendar.db`.
const RESTORE_TMP: &str = "calendar.db.restore.tmp";
const SIDECARS: [&str; 3] = ["-wal", "-shm", "-journal"];
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// The local date (for the daily backup) and a time stamp for file names.
#[derive(Clone, Debug)]
pub struct Clock {
    pub today: Date,
    /// `YYYYMMDD-HHMMSS`
    pub stamp: String,
}

impl Clock {
    pub fn now() -> Self {
        let now = jiff::ZonedDateTime::now();
        let dt = now.datetime();
        Self {
            today: dt.date(),
            stamp: format!(
                "{:04}{:02}{:02}-{:02}{:02}{:02}",
                dt.year(),
                dt.month(),
                dt.day(),
                dt.hour(),
                dt.minute(),
                dt.second()
            ),
        }
    }
}

pub enum Opened {
    Ready {
        conn: Connection,
        recovery: Option<Recovery>,
    },
    Newer {
        found: i64,
        supported: i64,
    },
    Failed,
}

impl std::fmt::Debug for Opened {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Ready { recovery, .. } => write!(f, "Ready {{ recovery: {recovery:?} }}"),
            Self::Newer { found, supported } => {
                write!(f, "Newer {{ found: {found}, supported: {supported} }}")
            }
            Self::Failed => write!(f, "Failed"),
        }
    }
}

/// `path` + `suffix` (`calendar.db` + `-wal`).
pub fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

fn is_damage(e: &rusqlite::Error) -> bool {
    matches!(
        e.sqlite_error_code(),
        Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase)
    )
}

// ---------- reading the version without SQLite ----------

fn be32(b: &[u8], at: usize) -> u32 {
    u32::from_be_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// The fixed parts of an SQLite file header (https://sqlite.org/fileformat.html#the_database_header). A file that
/// fails this is damaged; only a plausible header's version number is trusted (a damaged file must not pass for a
/// "newer" database and be left unrecovered).
fn header_is_sane(h: &[u8; 100]) -> bool {
    let page_size = u16::from_be_bytes([h[16], h[17]]);
    &h[..16] == b"SQLite format 3\0"
        && (page_size == 1 || (512..=32_768).contains(&page_size) && page_size.is_power_of_two())
        && matches!(h[18], 1 | 2)
        && matches!(h[19], 1 | 2)
        && h[21..24] == [64, 32, 32]
}

enum Header {
    Missing,
    Empty,
    Bad,
    Version(i64),
    Io(String),
}

fn read_header(path: &Path) -> Header {
    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Header::Missing,
        Err(e) => return Header::Io(e.kind().to_string()),
    };
    let len = file.metadata().map_or(0, |m| m.len());
    if len == 0 {
        return Header::Empty;
    }
    let mut h = [0u8; 100];
    if len < 100 || file.read_exact(&mut h).is_err() || !header_is_sane(&h) {
        return Header::Bad;
    }
    // user_version is a signed 32-bit number at offset 60.
    Header::Version(i64::from(be32(&h, 60).cast_signed()))
}

/// SQLite's WAL checksum (https://sqlite.org/fileformat.html#checksum_algorithm).
fn wal_checksum(big_endian: bool, data: &[u8], (mut s1, mut s2): (u32, u32)) -> (u32, u32) {
    let word = |b: [u8; 4]| {
        if big_endian {
            u32::from_be_bytes(b)
        } else {
            u32::from_le_bytes(b)
        }
    };
    for c in data.as_chunks::<8>().0 {
        s1 = s1
            .wrapping_add(word([c[0], c[1], c[2], c[3]]))
            .wrapping_add(s2);
        s2 = s2
            .wrapping_add(word([c[4], c[5], c[6], c[7]]))
            .wrapping_add(s1);
    }
    (s1, s2)
}

/// The `user_version` in the newest committed copy of page 1 in a WAL file, read like SQLite's recovery does
/// (matching salts, valid running checksums, committed frames only). `None` when the WAL holds no committed page 1
/// or has no valid header. Reads only; never creates or changes a file.
pub(crate) fn wal_user_version(wal: &Path) -> std::io::Result<Option<i64>> {
    let mut file = match fs::File::open(wal) {
        Ok(f) => std::io::BufReader::new(f),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut header = [0u8; 32];
    if file.read_exact(&mut header).is_err() {
        return Ok(None);
    }
    let magic = be32(&header, 0);
    if magic & !1 != 0x377f_0682 {
        return Ok(None);
    }
    let big_endian = magic & 1 == 1;
    let page_size = be32(&header, 8);
    if !(512..=65_536).contains(&page_size) || !page_size.is_power_of_two() {
        return Ok(None);
    }
    let salts = (be32(&header, 16), be32(&header, 20));
    let mut sum = wal_checksum(big_endian, &header[..24], (0, 0));
    if sum != (be32(&header, 24), be32(&header, 28)) {
        return Ok(None);
    }
    let mut frame = [0u8; 24];
    let mut page = vec![0u8; page_size as usize];
    let (mut in_transaction, mut committed) = (None, None);
    while file.read_exact(&mut frame).is_ok() && file.read_exact(&mut page).is_ok() {
        if (be32(&frame, 8), be32(&frame, 12)) != salts {
            break;
        }
        sum = wal_checksum(big_endian, &frame[..8], sum);
        sum = wal_checksum(big_endian, &page, sum);
        if sum != (be32(&frame, 16), be32(&frame, 20)) {
            break;
        }
        if be32(&frame, 0) == 1 {
            in_transaction = Some(i64::from(be32(&page, 60).cast_signed()));
        }
        if be32(&frame, 4) != 0 {
            // A commit frame: what this transaction wrote is now valid.
            if let Some(v) = in_transaction.take() {
                committed = Some(v);
            }
        }
    }
    Ok(committed)
}

#[derive(Debug, PartialEq, Eq)]
enum Probe {
    /// No file, or an empty one.
    Missing,
    Version(i64),
    Damaged,
    Unreadable(String),
}

/// The schema version, read from the files without SQLite (an SQLite connection, even read-only, would create a
/// `-shm` file next to a WAL database).
fn probe(db: &Path) -> Probe {
    let from_header = match read_header(db) {
        Header::Missing | Header::Empty => return Probe::Missing,
        Header::Bad => return Probe::Damaged,
        Header::Io(why) => return Probe::Unreadable(why),
        Header::Version(v) => v,
    };
    match wal_user_version(&sidecar(db, "-wal")) {
        Ok(Some(v)) => Probe::Version(v),
        Ok(None) => Probe::Version(from_header),
        Err(e) => Probe::Unreadable(e.kind().to_string()),
    }
}

pub fn quick_check(conn: &Connection) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare("PRAGMA quick_check")?;
    let rows: Vec<String> = stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows == ["ok"])
}

enum Checked {
    Ok(Connection),
    Newer(i64),
    Damaged,
}

/// Opens read-write and checks the version and the file before changing anything. Until both pass, closing the
/// connection must not checkpoint (that would write a database that might not be ours to write).
fn open_checked(db: &Path, latest: i64) -> rusqlite::Result<Checked> {
    let conn = Connection::open_with_flags(
        db,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    let version = match user_version(&conn) {
        Ok(v) => v,
        Err(e) if is_damage(&e) => return Ok(Checked::Damaged),
        Err(e) => return Err(e),
    };
    if version > latest {
        return Ok(Checked::Newer(version));
    }
    match quick_check(&conn) {
        Ok(true) => {}
        Ok(false) => return Ok(Checked::Damaged),
        Err(e) if is_damage(&e) => return Ok(Checked::Damaged),
        Err(e) => return Err(e),
    }
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, false)?;
    let mode: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(rusqlite::Error::InvalidQuery);
    }
    conn.execute_batch("PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;")?;
    Ok(Checked::Ok(conn))
}

/// Renames the database and its `-wal`, `-shm` and `-journal` files to `calendar.db.damaged-<stamp>` (plus the same
/// suffixes). Returns the new name of the main file. If one of them cannot be moved, everything is put back: a stale
/// WAL or journal must never be left next to a new database.
fn set_aside(db: &Path, clock: &Clock) -> std::io::Result<String> {
    let dir = db.parent().unwrap_or(Path::new("."));
    let mut n = 1;
    let base = loop {
        let name = if n == 1 {
            format!("{DB_FILE}.damaged-{}", clock.stamp)
        } else {
            format!("{DB_FILE}.damaged-{}-{n}", clock.stamp)
        };
        let candidate = dir.join(&name);
        let taken = std::iter::once("")
            .chain(SIDECARS)
            .any(|s| sidecar(&candidate, s).exists());
        if !taken {
            break candidate;
        }
        n += 1;
    };
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    for suffix in std::iter::once("").chain(SIDECARS) {
        let from = sidecar(db, suffix);
        if !from.exists() {
            continue;
        }
        let to = sidecar(&base, suffix);
        if let Err(e) = fs::rename(&from, &to) {
            for (back_from, back_to) in moved.iter().rev() {
                let _ = fs::rename(back_to, back_from);
            }
            return Err(e);
        }
        moved.push((from, to));
    }
    Ok(file_name(&base))
}

fn any_db_file(db: &Path) -> bool {
    std::iter::once("")
        .chain(SIDECARS)
        .any(|s| sidecar(db, s).exists())
}

fn is_backup_name(name: &str) -> bool {
    (name.starts_with(DAILY_PREFIX) || name.starts_with(PRE_MIGRATION_PREFIX))
        && name.ends_with(".db")
}

/// Backups that can be restored, newest first (by modification time, then by name).
fn backups_newest_first(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut list: Vec<(std::time::SystemTime, String, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let modified = e.metadata().ok()?.modified().ok()?;
            is_backup_name(&name).then(|| (modified, name, e.path()))
        })
        .collect();
    list.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    list.into_iter().map(|(_, _, p)| p).collect()
}

/// A backup is good when SQLite opens it read-only, it passes `quick_check` and it is not newer than the app.
/// Backups use a single-file journal, so a read-only connection creates nothing next to them.
fn good_backup(path: &Path, latest: i64) -> bool {
    if !matches!(read_header(path), Header::Version(v) if (1..=latest).contains(&v)) {
        return false;
    }
    let Ok(conn) = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return false;
    };
    matches!(user_version(&conn), Ok(v) if (1..=latest).contains(&v))
        && quick_check(&conn).unwrap_or(false)
}

/// Removes a database file of our own (a `.tmp` copy) with its side files.
fn remove_own_copy(path: &Path) {
    for suffix in std::iter::once("").chain(SIDECARS) {
        let _ = fs::remove_file(sidecar(path, suffix));
    }
}

/// Writes a checked backup of `conn` as `dir/name`. Returns the file name.
pub fn backup_to(
    conn: &Connection,
    dir: &Path,
    name: &str,
    expected_version: i64,
) -> Result<String, String> {
    fs::create_dir_all(dir)
        .map_err(|e| format!("cannot create the backup folder: {}", e.kind()))?;
    let tmp = dir.join(format!("{name}.tmp"));
    remove_own_copy(&tmp); // a leftover of our own from an interrupted backup
    let result = (|| -> Result<(), String> {
        conn.backup(MAIN_DB, &tmp, None::<fn(Progress)>)
            .map_err(|e| e.to_string())?;
        check_copy(&tmp, |v| v == expected_version)
    })();
    if let Err(e) = result {
        remove_own_copy(&tmp);
        return Err(e);
    }
    fs::rename(&tmp, dir.join(name)).map_err(|e| {
        remove_own_copy(&tmp);
        format!("cannot rename the backup: {}", e.kind())
    })?;
    Ok(name.to_owned())
}

/// Switches a fresh copy to a single-file journal and checks it.
fn check_copy(path: &Path, version_ok: impl Fn(i64) -> bool) -> Result<(), String> {
    let copy = Connection::open(path).map_err(|e| e.to_string())?;
    let mode: String = copy
        .query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if !mode.eq_ignore_ascii_case("delete") {
        return Err(format!("journal mode {mode}"));
    }
    if !quick_check(&copy).map_err(|e| e.to_string())? {
        return Err("the copy failed its check".into());
    }
    let v = user_version(&copy).map_err(|e| e.to_string())?;
    if !version_ok(v) {
        return Err(format!("the copy has an unexpected version {v}"));
    }
    Ok(())
}

/// The from-version in `pre-migration-<stamp>-v<N>.db`.
fn pre_migration_version(name: &str) -> Option<i64> {
    name.strip_suffix(".db")?.rsplit_once("-v")?.1.parse().ok()
}

/// See the module comment. `protect` names backups that must stay (the one just written). Only backups whose header
/// shows a version this app knows (`<= latest`) are ever removed.
pub fn prune(dir: &Path, latest: i64, protect: &[&str]) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut daily = Vec::new();
    let mut pre: std::collections::BTreeMap<i64, Vec<String>> = Default::default();
    for e in entries.filter_map(Result::ok) {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.ends_with(".db.tmp") {
            remove_own_copy(&e.path());
            continue;
        }
        if !is_backup_name(&name) || protect.contains(&name.as_str()) {
            continue;
        }
        if !matches!(read_header(&e.path()), Header::Version(v) if v <= latest) {
            continue; // newer than this app, or not readable: never ours to remove
        }
        if name.starts_with(DAILY_PREFIX) {
            daily.push(name);
        } else if let Some(v) = pre_migration_version(&name) {
            pre.entry(v).or_default().push(name);
        }
    }
    let protected_daily = protect
        .iter()
        .filter(|n| n.starts_with(DAILY_PREFIX))
        .count();
    let mut groups = vec![(daily, KEEP_DAILY.saturating_sub(protected_daily))];
    for (v, list) in pre {
        let protected = protect
            .iter()
            .filter(|n| pre_migration_version(n) == Some(v))
            .count();
        groups.push((list, KEEP_PRE_MIGRATION.saturating_sub(protected)));
    }
    for (mut list, keep) in groups {
        // Names sort by date: daily-YYYY-MM-DD.db, pre-migration-YYYYMMDD-HHMMSS-vN.db.
        list.sort_unstable_by(|a, b| b.cmp(a));
        for old in list.iter().skip(keep) {
            let _ = fs::remove_file(dir.join(old));
        }
    }
}

/// Opens the database in `dir` (see the module comment). `log` receives `app.log` lines. Call `after_ready` once
/// the connection has been handed out.
pub fn open(dir: &Path, log: &dyn Fn(&str), clock: &Clock) -> Opened {
    open_with(dir, log, clock, MIGRATIONS)
}

fn newer(log: &dyn Fn(&str), found: i64, latest: i64) -> Opened {
    log(&format!(
        "data: the database is version {found}, newer than this app (version {latest}); it was not opened and nothing was changed"
    ));
    Opened::Newer {
        found,
        supported: latest,
    }
}

pub fn open_with(
    dir: &Path,
    log: &dyn Fn(&str),
    clock: &Clock,
    migrations: &[Migration],
) -> Opened {
    let latest = migrate::latest(migrations);
    let db = dir.join(DB_FILE);
    if let Err(e) = fs::create_dir_all(dir) {
        log(&format!(
            "data: cannot create the data folder ({})",
            e.kind()
        ));
        return Opened::Failed;
    }
    let backups = dir.join(BACKUP_DIR);
    let need_recovery = match probe(&db) {
        Probe::Version(found) if found > latest => return newer(log, found, latest),
        Probe::Unreadable(why) => {
            log(&format!(
                "data: cannot read the database version ({why}); nothing was changed"
            ));
            return Opened::Failed;
        }
        Probe::Missing => {
            // A missing or empty database is only new when nothing else is there: with backups, or with WAL or
            // journal files that belong to a database, it is restored like a damaged one.
            let orphans = SIDECARS.iter().any(|s| sidecar(&db, s).exists());
            (orphans || !backups_newest_first(&backups).is_empty())
                .then_some(RecoveryCause::Missing)
        }
        Probe::Version(_) => None,
        Probe::Damaged => Some(RecoveryCause::Damaged),
    };
    remove_own_copy(&dir.join(RESTORE_TMP)); // an interrupted restore of our own

    let opened = match need_recovery {
        Some(cause) => Err(cause),
        None => match open_checked(&db, latest) {
            Ok(Checked::Ok(conn)) => Ok(conn),
            Ok(Checked::Newer(found)) => return newer(log, found, latest),
            Ok(Checked::Damaged) => Err(RecoveryCause::Damaged),
            Err(e) if is_damage(&e) => Err(RecoveryCause::Damaged),
            Err(e) => {
                log(&format!(
                    "data: cannot open the database ({e}); nothing was changed"
                ));
                return Opened::Failed;
            }
        },
    };
    let (mut conn, recovery) = match opened {
        Ok(conn) => (conn, None),
        Err(cause) => match recover(dir, &db, latest, clock, log, cause) {
            Some((conn, r)) => (conn, Some(r)),
            None => return Opened::Failed,
        },
    };

    let Ok(version) = user_version(&conn) else {
        log("data: cannot read the database version after opening it");
        return Opened::Failed;
    };
    if version < latest {
        let has_tables = conn
            .query_row("SELECT count(*) FROM sqlite_schema", [], |r| {
                r.get::<_, i64>(0)
            })
            .map_or(true, |n| n > 0);
        if version > 0 || has_tables {
            let name = format!("{PRE_MIGRATION_PREFIX}{}-v{version}.db", clock.stamp);
            match backup_to(&conn, &backups, &name, version) {
                Ok(name) => log(&format!(
                    "data: wrote backup {name} before migrating from version {version}"
                )),
                Err(e) => {
                    log(&format!(
                        "data: the backup before the migration failed ({e}); the database was not migrated"
                    ));
                    return Opened::Failed;
                }
            }
            // Here, not after the migration: a migration that keeps failing must not pile up backups.
            if recovery.is_none() {
                prune(&backups, latest, &[name.as_str()]);
            }
        }
        match migrate::run(&mut conn, migrations) {
            Ok(v) if version == 0 && !has_tables => {
                log(&format!("data: created a new database (version {v})"));
            }
            Ok(v) => log(&format!(
                "data: migrated the database from version {version} to {v}"
            )),
            Err((failed, e)) => {
                log(&format!(
                    "data: the migration to version {failed} failed ({e}); that migration was rolled back"
                ));
                return Opened::Failed;
            }
        }
    }
    Opened::Ready { conn, recovery }
}

/// After `Ready` was handed out: the daily backup (once per day) from a second, read-only connection, then pruning
/// unless the start needed a recovery (the backups must stay until someone has looked). Runs on the opening thread;
/// the commands are already working meanwhile.
pub fn after_ready(dir: &Path, log: &dyn Fn(&str), clock: &Clock, recovered: bool) {
    after_ready_with(dir, log, clock, recovered, migrate::latest(MIGRATIONS));
}

pub fn after_ready_with(
    dir: &Path,
    log: &dyn Fn(&str),
    clock: &Clock,
    recovered: bool,
    latest: i64,
) {
    let backups = dir.join(BACKUP_DIR);
    let name = format!("{DAILY_PREFIX}{}.db", fmt_date(clock.today));
    if !backups.join(&name).exists() {
        let written = Connection::open_with_flags(
            dir.join(DB_FILE),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .and_then(|src| {
            src.busy_timeout(BUSY_TIMEOUT)?;
            Ok((user_version(&src)?, src))
        })
        .map_err(|e| e.to_string())
        .and_then(|(version, src)| backup_to(&src, &backups, &name, version));
        if let Err(e) = written {
            log(&format!("data: the daily backup failed ({e})"));
        }
    }
    if !recovered {
        prune(&backups, latest, &[name.as_str()]);
    }
}

/// Restores `backup` into a temporary file, checks it, renames it to `db` and opens it. On any failure nothing is
/// left at `db` and the temporary copy is removed.
fn restore_atomically(backup: &Path, db: &Path, latest: i64) -> Result<Connection, String> {
    let tmp = db.with_file_name(RESTORE_TMP);
    remove_own_copy(&tmp);
    let copied = Connection::open(&tmp)
        .and_then(|mut dst| dst.restore(MAIN_DB, backup, None::<fn(Progress)>))
        .map_err(|e| e.to_string())
        .and_then(|()| check_copy(&tmp, |v| (1..=latest).contains(&v)));
    if let Err(e) = copied {
        remove_own_copy(&tmp);
        return Err(e);
    }
    if let Err(e) = fs::rename(&tmp, db) {
        remove_own_copy(&tmp);
        return Err(format!("cannot rename the restored copy: {}", e.kind()));
    }
    match open_checked(db, latest) {
        Ok(Checked::Ok(conn)) => Ok(conn),
        _ => {
            remove_own_copy(db); // our own copy, renamed a moment ago
            Err("the restored copy did not open".into())
        }
    }
}

/// A file time as `YYYY-MM-DDTHH:MM` in `tz`, or `None` when it is out of range.
fn local_minute(t: std::time::SystemTime, tz: &jiff::tz::TimeZone) -> Option<String> {
    let dt = tz.to_datetime(jiff::Timestamp::try_from(t).ok()?);
    Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}",
        dt.year(),
        dt.month(),
        dt.day(),
        dt.hour(),
        dt.minute()
    ))
}

/// Damaged or missing database: keep what is there under a new name, restore the newest good backup or start empty.
fn recover(
    dir: &Path,
    db: &Path,
    latest: i64,
    clock: &Clock,
    log: &dyn Fn(&str),
    cause: RecoveryCause,
) -> Option<(Connection, Recovery)> {
    let kept_as = if any_db_file(db) {
        match set_aside(db, clock) {
            Ok(name) => Some(name),
            Err(e) => {
                log(&format!(
                    "data: the database files could not be moved aside ({}); nothing was changed",
                    e.kind()
                ));
                return None;
            }
        }
    } else {
        None
    };
    let what = match cause {
        RecoveryCause::Damaged => "damaged",
        RecoveryCause::Missing => "missing or empty",
    };
    match &kept_as {
        Some(name) => log(&format!(
            "data: the database was {what}; its files were kept as {name}"
        )),
        None => log(&format!("data: the database was {what}")),
    }
    let mut restore_failed = false;
    for candidate in backups_newest_first(&dir.join(BACKUP_DIR)) {
        let name = file_name(&candidate);
        if !good_backup(&candidate, latest) {
            log(&format!(
                "data: skipped backup {name} (damaged, empty or newer than this app)"
            ));
            continue;
        }
        // Read before restoring; a time that cannot be read never stops the recovery.
        let restored_at = fs::metadata(&candidate)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| local_minute(t, &jiff::tz::TimeZone::system()));
        match restore_atomically(&candidate, db, latest) {
            Ok(conn) => {
                log(&format!("data: restored backup {name}"));
                return Some((
                    conn,
                    Recovery {
                        cause,
                        kept_as,
                        restored_from: Some(name),
                        restored_at,
                    },
                ));
            }
            Err(e) => {
                log(&format!("data: restoring backup {name} failed ({e})"));
                restore_failed = true;
            }
        }
    }
    if restore_failed {
        // A good backup exists but could not be copied (a full disk, a locked file). Starting empty would let the
        // daily backups of an empty calendar push the good ones out; with no database, the next start tries again.
        log(
            "data: a good backup could not be restored; no database was created, the next start tries again",
        );
        return None;
    }
    match open_checked(db, latest) {
        Ok(Checked::Ok(conn)) => {
            log("data: no good backup was found; started with an empty database");
            Some((
                conn,
                Recovery {
                    cause,
                    kept_as,
                    restored_from: None,
                    restored_at: None,
                },
            ))
        }
        _ => {
            log("data: cannot create a new database after the old files were moved aside");
            None
        }
    }
}

#[cfg(test)]
mod tests;
