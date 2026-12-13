//! Attachments (BUILD_V1.md 4.6, 4.14): chosen files, copying them in when an event is saved, the trash.
//!
//! Folders in the app data folder:
//! - `attachments\<event-id>\<stored-name>`: the files of each event.
//! - `attachments-staging\<random>\`: copies made for one save, before the save commits. Leftovers (a crash during
//!   a save) are moved to the trash at the next start, never deleted.
//! - `attachments-trash\<unix-seconds>-<random>\`: files of removed attachments and deleted events. The folder name
//!   records when they were moved there (a rename keeps the file times), and the start-up cleanup deletes entries
//!   older than 30 days.
//!
//! **The cleanup only ever deletes inside the trash folder**, and only what it can prove is its own: the trash folder
//! must be a real folder (not a junction or link), an entry must be a real folder with a name of the form above, and
//! inside it only regular files (no links, no folders) are deleted, one by one; the entry folder is removed only once
//! it is empty. Nothing here deletes recursively. Anything unexpected is left where it is. Every item is opened
//! without following links (`nofollow`), its attributes and its real location are checked on that handle, and it is
//! deleted through the same handle, so a folder swapped for a junction after a check cannot redirect a delete.
//!
//! **The journal** (`attachments-pending.txt`): files that must go to the trash after a commit (removed attachments,
//! deleted events, files a failed rollback could not move back) are recorded there, atomically, *before* the commit,
//! and cleared once moved. At a start that did not recover from a backup, every journalled file that no attachment row
//! references is moved to the trash; a journalled file that a row still references (the transaction rolled back) is
//! left alone. Files that were never journalled (for example orphans after a database restore) are never touched. The
//! journal is untrusted input: each line is an event id and a stored name, both checked; it never holds a path.
//!
//! Paths: the page never names one. A chosen file is known by a token (`Attachments::register`); stored names are
//! cleaned and get a random prefix (`stored_name_for`), and a stored name read from the database is checked
//! (`valid_stored_name`) before any path is built from it, because the database file could have been edited by hand.
//!
//! Threading: everything here is blocking file work for worker threads. The chosen-files list has its own short lock
//! that is never held while copying or waiting; the database lock (`Data::with`) is held only for the commit and the
//! renames that go with it, never for the copying.

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use jiff::tz::TimeZone;
use rusqlite::{Connection, TransactionBehavior};

use super::Data;
use super::db;
use super::error::{DataError, Result};
use super::model::{
    Event, EventCheck, EventInput, PickedFile, PickedFiles, SkippedFile, UpdatedEvent,
};
use super::time;
use super::validate;

pub const ATTACHMENTS_DIR: &str = "attachments";
pub const STAGING_DIR: &str = "attachments-staging";
pub const TRASH_DIR: &str = "attachments-trash";
/// At most 100 MB per file (BUILD_V1.md 4.14).
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;
/// Trash entries are deleted this long after they were moved there.
pub const TRASH_DAYS: i64 = 30;
/// The original name as shown (the database allows 1 to 255 characters).
const MAX_FILE_NAME: usize = 255;
/// Hex digits of the random prefix of a stored name.
const PREFIX_LEN: usize = 16;
/// The cleaned part of a stored name, at most (shorter when the data folder path is long).
const MAX_STORED_REST: usize = 80;
/// Paths are kept under the classic Windows limit (260 UTF-16 units including the terminator).
const MAX_PATH_UNITS: usize = 259;
/// Chosen files remembered at most; the oldest are forgotten first.
const MAX_CHOSEN: usize = 200;
/// Files that must still be moved to the trash (see the module comment).
pub const JOURNAL_FILE: &str = "attachments-pending.txt";
/// A journal larger than this is read only up to here.
const MAX_JOURNAL_BYTES: u64 = 1 << 20;
/// Read-modify-write of the journal, one at a time in this process. Taken after the database lock, never before it.
static JOURNAL_LOCK: Mutex<()> = Mutex::new(());

// ---------- small helpers ----------

/// `n` random lowercase hex digits. `RandomState` is seeded from the OS; a counter and the clock make every call
/// different.
pub fn random_hex(n: usize) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut out = String::with_capacity(n + 16);
    while out.len() < n {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(COUNTER.fetch_add(1, Ordering::Relaxed));
        h.write_u128(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos()),
        );
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out.truncate(n);
    out
}

fn is_reparse(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || meta.file_type().is_symlink()
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// A folder that is really there: not a junction, a symbolic link or any other reparse point.
fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !is_reparse(&m))
}

/// A plain file: not a link, a folder or any other reparse point.
fn is_plain_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && !is_reparse(&m))
}

/// Creates `path` (and missing parents) and checks that it is a real folder.
fn ensure_real_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    if is_real_dir(path) {
        Ok(())
    } else {
        Err(io::Error::other("not a real folder"))
    }
}

/// Renames without ever replacing what is at `to` (std's `rename` replaces an existing file on Windows). Never
/// copies: both paths must be on the same volume.
pub fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Storage::FileSystem::{MOVE_FILE_FLAGS, MoveFileExW};
        use windows::core::PCWSTR;
        let wide = |p: &Path| -> Vec<u16> { p.as_os_str().encode_wide().chain([0]).collect() };
        let (f, t) = (wide(from), wide(to));
        // SAFETY: both buffers are NUL-terminated and live across the call.
        unsafe { MoveFileExW(PCWSTR(f.as_ptr()), PCWSTR(t.as_ptr()), MOVE_FILE_FLAGS(0)) }
            .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))
    }
    #[cfg(not(windows))]
    {
        if fs::symlink_metadata(to).is_ok() {
            return Err(io::Error::from(io::ErrorKind::AlreadyExists));
        }
        fs::rename(from, to)
    }
}

fn units(p: &Path) -> usize {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        p.as_os_str().encode_wide().count()
    }
    #[cfg(not(windows))]
    {
        p.as_os_str().len()
    }
}

/// Keeps at most `max` characters, keeping a short extension (`.pdf`) at the end.
fn truncate_keep_extension(name: &str, max: usize) -> String {
    if name.chars().count() <= max {
        return name.to_owned();
    }
    let ext = name
        .rfind('.')
        .map(|i| &name[i..])
        .filter(|e| (2..=16).contains(&e.chars().count()) && e.chars().count() < max);
    match ext {
        Some(ext) => {
            let keep = max - ext.chars().count();
            let stem: String = name[..name.len() - ext.len()].chars().take(keep).collect();
            format!("{stem}{ext}")
        }
        None => name.chars().take(max).collect(),
    }
}

/// Bidirectional controls, zero-width and other invisible format characters: they can make a name look like another
/// (`invoice\u{202E}fdp.exe` shows as `invoiceexe.pdf`), so they are removed from every name.
fn is_invisible(c: char) -> bool {
    matches!(c,
        '\u{00AD}' | '\u{034F}' | '\u{061C}' | '\u{115F}' | '\u{1160}' | '\u{180E}'
        | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}'
        | '\u{2066}'..='\u{206F}' | '\u{3164}' | '\u{FE00}'..='\u{FE0F}' | '\u{FEFF}'
        | '\u{FFF9}'..='\u{FFFB}' | '\u{E0000}'..='\u{E007F}')
}

/// The name the page shows (the original file name, at most 255 characters).
pub fn display_name(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let name: String = name
        .chars()
        .filter(|&c| !is_invisible(c))
        .map(|c| if c.is_control() { '_' } else { c })
        .collect();
    let name = truncate_keep_extension(name.trim(), MAX_FILE_NAME);
    if name.is_empty() { "file".into() } else { name }
}

/// `CON`, `PRN`, `AUX`, `NUL`, `COM0`-`COM9`, `LPT0`-`LPT9` (also with superscript digits), `CONIN$`, `CONOUT$`,
/// with or without an extension: Windows treats these names as devices.
fn is_reserved_stem(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    let chars: Vec<char> = stem.chars().collect();
    let head: String = chars.iter().take(3).collect();
    chars.len() == 4
        && (head == "COM" || head == "LPT")
        && matches!(chars[3], '0'..='9' | '\u{b9}' | '\u{b2}' | '\u{b3}')
}

/// The cleaned part of a stored name: no path separators or characters Windows refuses, no control or invisible
/// format characters, no reserved device name, no trailing dots or spaces, at most `max` characters (the extension is kept).
pub fn clean_rest(name: &str, max: usize) -> String {
    let mapped: String = name
        .chars()
        .filter(|&c| !is_invisible(c))
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = mapped.trim_start_matches(' ').trim_end_matches(['.', ' ']);
    let mut out = if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "file".to_owned()
    } else {
        trimmed.to_owned()
    };
    if is_reserved_stem(&out) {
        out.insert(0, '_');
    }
    let out = truncate_keep_extension(&out, max.max(1));
    let out = out.trim_end_matches(['.', ' ']).to_owned();
    if out.is_empty() { "f".into() } else { out }
}

/// A new stored name for `file_name`: a random prefix, then the cleaned name (at most `max_rest` characters).
pub fn stored_name_for(file_name: &str, max_rest: usize) -> String {
    format!(
        "{}-{}",
        random_hex(PREFIX_LEN),
        clean_rest(file_name, max_rest)
    )
}

/// Whether a stored name read from the database is one this module could have made. Nothing else is ever turned
/// into a path.
pub fn valid_stored_name(s: &str) -> bool {
    let Some((prefix, rest)) = s.split_at_checked(PREFIX_LEN) else {
        return false;
    };
    let Some(rest) = rest.strip_prefix('-') else {
        return false;
    };
    let count = rest.chars().count();
    prefix
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && (1..=MAX_STORED_REST).contains(&count)
        && clean_rest(rest, count) == rest
}

fn event_dir_name(event_id: i64) -> Option<String> {
    (event_id > 0).then(|| event_id.to_string())
}

/// `<unix-seconds>-<16 hex>`: the time the entry was moved to the trash.
fn trash_entry_time(name: &str) -> Option<i64> {
    let (secs, rand) = name.split_once('-')?;
    let ok = (1..=12).contains(&secs.len())
        && secs.bytes().all(|b| b.is_ascii_digit())
        && rand.len() == PREFIX_LEN
        && rand
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if ok { secs.parse().ok() } else { None }
}

/// Where a file of a save comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceKind {
    /// Chosen in the file dialog (`attachments.add`).
    Picked,
    /// An attachment in the app's folder copied into a duplicate (`attachments.copy`).
    Copied,
}

/// One file a save copies in. `path` is `None` for an attachment whose stored name or event folder failed its check
/// (it is then treated as missing; nothing else is ever turned into a path).
#[derive(Clone, Debug)]
pub struct Source {
    pub path: Option<PathBuf>,
    /// The name the user sees.
    pub file_name: String,
    pub kind: SourceKind,
}

/// File names named in one error at most; the rest are counted.
const MAX_NAMED: usize = 3;

/// `“a”`, `“a” and “b”`, `“a”, “b”, “c” and 2 more`. Invisible format characters and control characters are taken
/// out (a name from the database could have been edited by hand).
pub(super) fn name_list(names: &[&str]) -> String {
    let quoted: Vec<String> = names
        .iter()
        .take(MAX_NAMED)
        .map(|n| {
            let n: String = n
                .chars()
                .filter(|&c| !is_invisible(c))
                .map(|c| if c.is_control() { '_' } else { c })
                .collect();
            format!("\u{201C}{n}\u{201D}")
        })
        .collect();
    let more = names.len().saturating_sub(MAX_NAMED);
    match (quoted.split_last(), more) {
        (None, _) => String::new(),
        (Some((last, [])), 0) => last.clone(),
        (Some((last, rest)), 0) => format!("{} and {last}", rest.join(", ")),
        (Some(_), more) => format!("{} and {more} more", quoted.join(", ")),
    }
}

/// The files of a save that cannot be read, named (BUILD_V1.md 4.14): copies of attachments first, then chosen files.
/// The names go only to the page, never into the log.
fn unreadable_error(copied: &[&str], picked: &[&str]) -> DataError {
    let mut parts = Vec::new();
    match copied.len() {
        0 => {}
        1 => parts.push(format!(
            "The attached file {} is missing from the app's folder or could not be read, so nothing was saved. \
             Remove it from this copy and save again.",
            name_list(copied)
        )),
        _ => parts.push(format!(
            "The attached files {} are missing from the app's folder or could not be read, so nothing was saved. \
             Remove them from this copy and save again.",
            name_list(copied)
        )),
    }
    match picked.len() {
        0 => {}
        1 => parts.push(format!(
            "The file {} could not be read: it may have been moved, deleted or opened by another app, so nothing \
             was saved. Attach it again.",
            name_list(picked)
        )),
        _ => parts.push(format!(
            "The files {} could not be read: they may have been moved, deleted or opened by another app, so \
             nothing was saved. Attach them again.",
            name_list(picked)
        )),
    }
    DataError::invalid(parts.join(" "))
}

fn source_error(source: &Source) -> DataError {
    let name = [source.file_name.as_str()];
    match source.kind {
        SourceKind::Copied => unreadable_error(&name, &[]),
        SourceKind::Picked => unreadable_error(&[], &name),
    }
}

/// Opens a source for reading: a plain file that can be read now.
fn open_source(path: &Path) -> Option<fs::File> {
    let file = fs::File::open(path).ok()?;
    file.metadata().ok().filter(fs::Metadata::is_file)?;
    Some(file)
}

/// Before anything is copied (by `check` and by `save`): every source must open for reading. All that do not are
/// named in one error. Reads no content and writes nothing.
fn check_sources(sources: &[Source]) -> Result<()> {
    let bad: Vec<&Source> = sources
        .iter()
        .filter(|s| s.path.as_deref().and_then(open_source).is_none())
        .collect();
    if bad.is_empty() {
        return Ok(());
    }
    let names = |kind| -> Vec<&str> {
        bad.iter()
            .filter(|s| s.kind == kind)
            .map(|s| s.file_name.as_str())
            .collect()
    };
    Err(unreadable_error(
        &names(SourceKind::Copied),
        &names(SourceKind::Picked),
    ))
}

/// The mark could not be kept on the copy (see `Store::keep_mark`).
fn mark_error(source: &Source) -> DataError {
    DataError::invalid(format!(
        "The file {} came from the internet, and the app's folder cannot keep Windows' \"from the internet\" mark on \
         it, so nothing was saved.",
        name_list(&[source.file_name.as_str()])
    ))
}

/// The stream where Windows keeps the "from the internet" mark of `path`.
pub fn zone_stream(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(":Zone.Identifier");
    PathBuf::from(s)
}

/// A larger mark is not copied (a plain Internet-zone mark is written instead).
pub const MAX_MARK_BYTES: u64 = 16 * 1024;
/// The mark written when the source's mark is there but cannot be read or is too large.
pub const INTERNET_MARK: &[u8] = b"[ZoneTransfer]\r\nZoneId=3\r\n";

/// Whether an error opening the source's mark stream means that it has none: the stream is not there
/// (`ERROR_FILE_NOT_FOUND`, `ERROR_PATH_NOT_FOUND`) or the drive has no streams, such as FAT32
/// (`ERROR_INVALID_PARAMETER`, `ERROR_INVALID_NAME`). Any other error may hide a mark.
fn means_no_mark(e: &io::Error) -> bool {
    matches!(e.raw_os_error(), Some(2 | 3 | 87 | 123))
}

/// The source's mark: `None` when it has none, else the bytes to keep. A mark that may be there but cannot be read
/// (any other error), or is too large, becomes a plain Internet-zone mark.
fn read_mark(src: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let file = match fs::File::open(zone_stream(src)) {
        Ok(f) => f,
        Err(e) if means_no_mark(&e) => return None,
        Err(_) => return Some(INTERNET_MARK.to_vec()),
    };
    let mut bytes = Vec::new();
    match file.take(MAX_MARK_BYTES + 1).read_to_end(&mut bytes) {
        Ok(n) if n as u64 <= MAX_MARK_BYTES => Some(bytes),
        _ => Some(INTERNET_MARK.to_vec()),
    }
}

/// Writes `mark` as the new file `dest`'s mark (the stream must not exist yet) and flushes it.
fn write_mark(dest: &Path, mark: &[u8]) -> io::Result<()> {
    use std::io::Write;
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(zone_stream(dest))?;
    out.write_all(mark)?;
    out.sync_all()
}

fn journal_error() -> DataError {
    DataError::internal(
        "The change could not be recorded in the app's folder (the disk may be full). Nothing was saved.",
    )
}

fn too_large_error() -> DataError {
    DataError::invalid("A file is now larger than 100 MB. Nothing was saved.")
}

fn store_error() -> DataError {
    DataError::internal(
        "The files could not be copied into the app's folder (the disk may be full). Nothing was saved.",
    )
}

/// The journal as read: its entries, the lines that failed their check (kept as they were), and whether it was cut
/// at the size cap.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Journal {
    pub entries: Vec<(i64, String)>,
    pub bad: Vec<Vec<u8>>,
    pub truncated: bool,
}

/// `<event id>\t<stored name>`, both checked.
fn parse_journal_line(line: &str) -> Option<(i64, String)> {
    let (id, name) = line.split_once('\t')?;
    let digits = !id.is_empty() && id.len() <= 18 && id.bytes().all(|b| b.is_ascii_digit());
    let id: i64 = id.parse().ok().filter(|&n| digits && n > 0)?;
    valid_stored_name(name).then(|| (id, name.to_owned()))
}

// ---------- the folders ----------

/// The attachment folders under the app data folder.
#[derive(Clone, Debug)]
pub struct Store {
    root: PathBuf,
    max_file: u64,
    /// Tests only: fail the placing of the n-th file (0-based) as if the rename had failed.
    #[cfg(test)]
    fail_place_at: Option<usize>,
    /// Tests only: a rollback cannot move its files back.
    #[cfg(test)]
    fail_rollback: bool,
    /// Tests only: the "from the internet" mark cannot be written (as on a folder without streams).
    #[cfg(test)]
    fail_mark: bool,
}

/// Copies made for one save. Dropped without being placed, it removes its own copies (by their exact paths, one by
/// one) and its own empty folder.
pub struct Staged {
    dir: PathBuf,
    pub files: Vec<StagedFile>,
}

#[derive(Clone, Debug)]
pub struct StagedFile {
    pub file_name: String,
    pub stored_name: String,
    pub size: u64,
    path: PathBuf,
}

impl Drop for Staged {
    fn drop(&mut self) {
        for f in &self.files {
            if is_plain_file(&f.path) {
                let _ = fs::remove_file(&f.path);
            }
        }
        let _ = fs::remove_dir(&self.dir); // only succeeds when empty
    }
}

/// Files renamed into an event's folder. Dropped without `keep`, they are renamed back (so a failed commit leaves
/// nothing half-attached). A file that cannot be moved back is journalled, so it reaches the trash at the next start
/// (no row references it, because the transaction rolled back).
struct Placed<'a> {
    store: &'a Store,
    event_id: i64,
    log: &'a dyn Fn(&str),
    /// `(staging path, event folder path, stored name)`.
    moves: Vec<(PathBuf, PathBuf, String)>,
    created_dir: Option<PathBuf>,
    kept: bool,
}

impl Placed<'_> {
    fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for Placed<'_> {
    fn drop(&mut self) {
        if self.kept {
            return;
        }
        let mut stuck = Vec::new();
        for (from, to, name) in self.moves.iter().rev() {
            #[cfg(test)]
            if self.store.fail_rollback {
                stuck.push(name.clone());
                continue;
            }
            if rename_no_replace(to, from).is_err() {
                stuck.push(name.clone());
            }
        }
        if !stuck.is_empty() {
            let recorded = self.store.journal_add(self.event_id, &stuck).is_ok();
            (self.log)(&format!(
                "attachments: {} file(s) could not be moved back after a failed save; {}",
                stuck.len(),
                if recorded {
                    "they go to the trash at the next start"
                } else {
                    "they could not be recorded either and stay in the event folder"
                }
            ));
        }
        if let Some(dir) = &self.created_dir {
            let _ = fs::remove_dir(dir); // only when empty
        }
    }
}

impl Store {
    pub fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            max_file: MAX_FILE_BYTES,
            #[cfg(test)]
            fail_place_at: None,
            #[cfg(test)]
            fail_rollback: false,
            #[cfg(test)]
            fail_mark: false,
        }
    }

    pub fn attachments_dir(&self) -> PathBuf {
        self.root.join(ATTACHMENTS_DIR)
    }

    pub fn staging_dir(&self) -> PathBuf {
        self.root.join(STAGING_DIR)
    }

    pub fn trash_dir(&self) -> PathBuf {
        self.root.join(TRASH_DIR)
    }

    /// The folder of one event; `None` for an id that cannot be one.
    pub fn event_dir(&self, event_id: i64) -> Option<PathBuf> {
        event_dir_name(event_id).map(|n| self.attachments_dir().join(n))
    }

    /// The file of an attachment, or `None` when the stored name or the id fails its check.
    pub fn file_path(&self, event_id: i64, stored_name: &str) -> Option<PathBuf> {
        if !valid_stored_name(stored_name) {
            return None;
        }
        self.event_dir(event_id).map(|d| d.join(stored_name))
    }

    /// The longest cleaned name that keeps every path this module builds under the Windows path limit.
    fn max_rest(&self) -> usize {
        // The longest folder a stored name sits in: `attachments-trash\<12 digits>-<16 hex>` (the staging folder and
        // `attachments\<id>` are shorter).
        let longest = units(&self.root) + 1 + TRASH_DIR.len() + 1 + 12 + 1 + PREFIX_LEN;
        MAX_PATH_UNITS
            .saturating_sub(longest + 1 + PREFIX_LEN + 1)
            .clamp(1, MAX_STORED_REST)
    }

    fn check_size(&self, size: u64) -> bool {
        size <= self.max_file
    }

    /// Copies each source into a new staging folder. Runs outside the database lock. A source that cannot be read
    /// (it went away after `check_sources`) fails the whole staging with an error that names it.
    pub fn stage(&self, sources: &[Source]) -> Result<Staged> {
        let staging = self.staging_dir();
        ensure_real_dir(&staging).map_err(|_| store_error())?;
        let dir = staging.join(random_hex(PREFIX_LEN));
        fs::create_dir(&dir).map_err(|_| store_error())?;
        let mut staged = Staged {
            dir,
            files: Vec::with_capacity(sources.len()),
        };
        let max_rest = self.max_rest();
        for source in sources {
            let stored_name = stored_name_for(&source.file_name, max_rest);
            let path = staged.dir.join(&stored_name);
            let size = self.copy_capped(source, &path)?;
            staged.files.push(StagedFile {
                file_name: source.file_name.clone(),
                stored_name,
                size,
                path,
            });
        }
        Ok(staged)
    }

    /// Copies one file, refusing more than the limit. A partial copy is removed again.
    fn copy_capped(&self, source: &Source, dest: &Path) -> Result<u64> {
        use std::io::Read;
        let src = source
            .path
            .as_deref()
            .and_then(open_source)
            .ok_or_else(|| source_error(source))?;
        let meta = src.metadata().map_err(|_| source_error(source))?;
        if !self.check_size(meta.len()) {
            return Err(too_large_error());
        }
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dest)
            .map_err(|_| store_error())?;
        let copied = io::copy(&mut src.take(self.max_file + 1), &mut out);
        let result = match copied {
            Ok(n) if !self.check_size(n) => Err(too_large_error()),
            Ok(n) => self
                .keep_mark(source, dest)
                .and_then(|()| out.sync_all().map(|()| n).map_err(|_| store_error())),
            Err(e) if e.kind() == io::ErrorKind::StorageFull => Err(store_error()),
            Err(_) => Err(source_error(source)),
        };
        drop(out);
        if result.is_err() {
            let _ = fs::remove_file(dest); // our own partial copy (and its mark), created above
        }
        result
    }

    /// Keeps Windows' "from the internet" mark (BUILD_V1.md 4.7, decided at step 6): the source's `Zone.Identifier`
    /// stream is copied onto `dest`, so SmartScreen and Office's Protected View still apply to the stored copy. Only
    /// that stream is copied, at most `MAX_MARK_BYTES` (it is untrusted input). No stream: nothing to do, never an
    /// error. A stream that is there but cannot be read, or is too large, becomes a plain Internet-zone mark rather
    /// than being dropped. A mark that cannot be written (a folder without streams, such as FAT32) fails the copy,
    /// naming the file: the mark is never dropped silently. Renames (staging, event folder, trash) keep the stream.
    fn keep_mark(&self, source: &Source, dest: &Path) -> Result<()> {
        let Some(src) = source.path.as_deref().filter(|_| cfg!(windows)) else {
            return Ok(());
        };
        let Some(mark) = read_mark(src) else {
            return Ok(());
        };
        #[cfg(test)]
        if self.fail_mark {
            return Err(mark_error(source));
        }
        write_mark(dest, &mark).map_err(|_| mark_error(source))
    }

    /// Renames the staged files into the event's folder (never replacing anything).
    fn place<'a>(
        &'a self,
        staged: &Staged,
        event_id: i64,
        log: &'a dyn Fn(&str),
    ) -> Result<Placed<'a>> {
        let dir = self.event_dir(event_id).ok_or_else(store_error)?;
        ensure_real_dir(&self.attachments_dir()).map_err(|_| store_error())?;
        let created_dir = match fs::create_dir(&dir) {
            Ok(()) => Some(dir.clone()),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && is_real_dir(&dir) => None,
            Err(_) => return Err(store_error()),
        };
        let mut placed = Placed {
            store: self,
            event_id,
            log,
            moves: Vec::with_capacity(staged.files.len()),
            created_dir,
            kept: false,
        };
        for f in &staged.files {
            #[cfg(test)]
            if self.fail_place_at == Some(placed.moves.len()) {
                return Err(store_error());
            }
            let to = dir.join(&f.stored_name);
            rename_no_replace(&f.path, &to).map_err(|_| store_error())?;
            placed
                .moves
                .push((f.path.clone(), to, f.stored_name.clone()));
        }
        Ok(placed)
    }

    /// After a commit: moves the files of removed attachments (or of a deleted event) into a new trash entry. A
    /// stored name that fails its check is never turned into a path. Each file is opened without following links,
    /// checked on its handle to really sit in the event folder, and renamed through that handle into the new entry,
    /// never replacing anything. Returns the names that need nothing more: moved, already gone, or not a plain file
    /// of ours (left alone). Names that could not be moved are not returned, so they stay in the journal.
    pub fn to_trash(
        &self,
        event_id: i64,
        stored_names: &[String],
        log: &dyn Fn(&str),
    ) -> Vec<String> {
        let mut done = Vec::new();
        if stored_names.is_empty() {
            return done;
        }
        let Some(dir_path) = self.event_dir(event_id) else {
            return stored_names.to_vec();
        };
        if matches!(fs::symlink_metadata(&dir_path), Err(e) if e.kind() == io::ErrorKind::NotFound)
        {
            return stored_names.to_vec();
        }
        let Ok(dir) = nofollow::Dir::open(&dir_path) else {
            log("attachments: an event folder is not a real folder; its files were left alone");
            return stored_names.to_vec();
        };
        let (entry_path, entry, _trash) = match self.open_new_trash_entry(time::now_second()) {
            Ok(e) => e,
            Err(e) => {
                log(&format!(
                    "attachments: cannot create a trash entry ({}); the files were left in place",
                    e.kind()
                ));
                return done;
            }
        };
        let (mut moved, mut bad, mut failed) = (0, 0, 0);
        for name in stored_names {
            if !valid_stored_name(name) {
                bad += 1;
                done.push(name.clone());
                continue;
            }
            if !is_plain_file(&dir_path.join(name)) {
                done.push(name.clone()); // already gone, or not a file of ours
                continue;
            }
            let os = std::ffi::OsStr::new(name);
            match nofollow::move_into(&dir, os, false, &entry, os) {
                Ok(()) => {
                    moved += 1;
                    done.push(name.clone());
                }
                Err(_) => failed += 1,
            }
        }
        drop(entry);
        if moved == 0 {
            let _ = fs::remove_dir(&entry_path); // our own empty entry
        }
        if bad > 0 {
            log(&format!(
                "attachments: {bad} stored file name(s) in the database failed the check and were not touched"
            ));
        }
        if failed > 0 {
            log(&format!(
                "attachments: {failed} file(s) could not be moved to the trash; they are retried at the next start"
            ));
        }
        done
    }

    /// The trash folder, created if needed, opened without following links.
    fn open_trash(&self) -> io::Result<nofollow::Dir> {
        let trash = self.trash_dir();
        ensure_real_dir(&trash)?;
        nofollow::Dir::open_pinned(&trash)
    }

    /// A new, empty trash entry named after the current time, opened and checked to really sit in the trash.
    /// Also returns the trash folder's handle: hold it as long as the entry is used.
    fn open_new_trash_entry(
        &self,
        now: i64,
    ) -> io::Result<(PathBuf, nofollow::Dir, nofollow::Dir)> {
        let trash = self.open_trash()?;
        let name = format!("{}-{}", now.max(0), random_hex(PREFIX_LEN));
        let path = self.trash_dir().join(&name);
        fs::create_dir(&path)?;
        let entry = nofollow::Dir::open_pinned(&path);
        match entry {
            Ok(e) if e.final_path() == nofollow::child(trash.final_path(), name.as_ref()) => {
                Ok((path, e, trash))
            }
            _ => {
                let _ = fs::remove_dir(&path);
                Err(io::Error::other(
                    "the new trash entry is not where it should be",
                ))
            }
        }
    }

    // ---------- the journal ----------

    pub fn journal_path(&self) -> PathBuf {
        self.root.join(JOURNAL_FILE)
    }

    /// Reads the journal. A missing journal is empty; any other error is returned (and the journal must then be left
    /// alone). Lines that fail their check (positive event id, valid stored name, UTF-8) are counted and kept as they
    /// were, so a rewrite by `journal_add` / `journal_remove` never loses them. A journal longer than the cap is
    /// read up to its last whole line there and marked `truncated`: it is never rewritten.
    pub fn journal_read(&self) -> io::Result<Journal> {
        use std::io::Read;
        let file = match fs::File::open(self.journal_path()) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Journal::default()),
            Err(e) => return Err(e),
        };
        let mut bytes = Vec::new();
        file.take(MAX_JOURNAL_BYTES + 1).read_to_end(&mut bytes)?;
        let truncated = bytes.len() as u64 > MAX_JOURNAL_BYTES;
        if truncated {
            let end = bytes.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
            bytes.truncate(end.min(MAX_JOURNAL_BYTES as usize));
        }
        let mut j = Journal {
            truncated,
            ..Journal::default()
        };
        let mut seen = std::collections::HashSet::new();
        for raw in bytes.split(|&b| b == b'\n') {
            let line = raw.strip_suffix(b"\r").unwrap_or(raw);
            if line.is_empty() {
                continue;
            }
            let entry = std::str::from_utf8(line).ok().and_then(parse_journal_line);
            match entry {
                Some(e) => {
                    if seen.insert(e.clone()) {
                        j.entries.push(e);
                    }
                }
                None => j.bad.push(line.to_vec()),
            }
        }
        Ok(j)
    }

    /// Replaces the journal atomically (a new file, flushed to disk, then renamed over the old one). An empty journal
    /// is removed. Call with `JOURNAL_LOCK` held, and never for a `truncated` journal.
    fn journal_write(&self, j: &Journal) -> io::Result<()> {
        use std::io::Write;
        debug_assert!(!j.truncated);
        let path = self.journal_path();
        if j.entries.is_empty() && j.bad.is_empty() {
            return match fs::remove_file(&path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            };
        }
        let tmp = self.root.join(format!("{JOURNAL_FILE}.tmp"));
        let _ = fs::remove_file(&tmp); // our own leftover (a link is removed, not followed)
        let mut bytes = Vec::new();
        for (id, name) in &j.entries {
            bytes.extend_from_slice(format!("{id}\t{name}\n").as_bytes());
        }
        for line in &j.bad {
            bytes.extend_from_slice(line);
            bytes.push(b'\n');
        }
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &path)
    }

    fn journal_lock() -> std::sync::MutexGuard<'static, ()> {
        JOURNAL_LOCK.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Records files that must go to the trash. Called before the commit that makes them unreferenced; an error
    /// (the journal cannot be read or written, or is over its cap) fails the save or delete. Names that fail their
    /// check are not recorded (they are never turned into paths anyway).
    pub fn journal_add(&self, event_id: i64, names: &[String]) -> io::Result<()> {
        let add: Vec<(i64, String)> = names
            .iter()
            .filter(|n| event_id > 0 && valid_stored_name(n))
            .map(|n| (event_id, n.clone()))
            .collect();
        if add.is_empty() {
            return Ok(());
        }
        let _guard = Self::journal_lock();
        let mut j = self.journal_read()?;
        if j.truncated {
            return Err(io::Error::other(
                "the attachment journal is over its size limit",
            ));
        }
        for e in add {
            if !j.entries.contains(&e) {
                j.entries.push(e);
            }
        }
        self.journal_write(&j)
    }

    /// Clears entries whose files need nothing more. A journal that cannot be read, or is over its cap, is left
    /// alone (the entries are then simply done again at the next start).
    pub fn journal_remove(&self, event_id: i64, names: &[String]) {
        if names.is_empty() {
            return;
        }
        let _guard = Self::journal_lock();
        let Ok(mut j) = self.journal_read() else {
            return;
        };
        if j.truncated {
            return;
        }
        let before = j.entries.len();
        j.entries
            .retain(|(id, n)| !(*id == event_id && names.contains(n)));
        if j.entries.len() != before {
            let _ = self.journal_write(&j);
        }
    }

    /// At a start that did not recover, before the commands run: every journalled file that no attachment row
    /// references goes to the trash; entries whose file a row still references (a rolled-back change) are dropped,
    /// and so are lines that fail their check (counted in the log). A journal that cannot be read is left alone; one
    /// over its cap is worked through but not rewritten.
    pub fn replay_journal(&self, conn: &Connection, log: &dyn Fn(&str)) {
        let _guard = Self::journal_lock();
        let j = match self.journal_read() {
            Ok(j) => j,
            Err(e) => {
                log(&format!(
                    "attachments: the attachment journal cannot be read ({}); it was left alone",
                    e.kind()
                ));
                return;
            }
        };
        if j.entries.is_empty() && j.bad.is_empty() {
            return;
        }
        if !j.bad.is_empty() {
            log(&format!(
                "attachments: ignored {} line(s) of the attachment journal that failed the check",
                j.bad.len()
            ));
        }
        let mut ids: Vec<i64> = Vec::new();
        for (id, _) in &j.entries {
            if !ids.contains(id) {
                ids.push(*id);
            }
        }
        let mut keep = Vec::new();
        let (mut done_total, mut in_use) = (0, 0);
        for id in ids {
            let mut free = Vec::new();
            for (_, name) in j.entries.iter().filter(|e| e.0 == id) {
                let referenced: rusqlite::Result<i64> = conn.query_row(
                    "SELECT count(*) FROM attachments WHERE event_id = ?1 AND stored_name = ?2",
                    rusqlite::params![id, name],
                    |r| r.get(0),
                );
                match referenced {
                    Ok(0) => free.push(name.clone()),
                    Ok(_) => in_use += 1,
                    Err(_) => keep.push((id, name.clone())), // cannot tell: try again next time
                }
            }
            let done = self.to_trash(id, &free, log);
            done_total += done.len();
            keep.extend(
                free.into_iter()
                    .filter(|n| !done.contains(n))
                    .map(|n| (id, n)),
            );
            let events: rusqlite::Result<i64> =
                conn.query_row("SELECT count(*) FROM events WHERE id = ?1", [id], |r| {
                    r.get(0)
                });
            if matches!(events, Ok(0)) {
                self.remove_event_dir_if_empty(id);
            }
        }
        if j.truncated {
            log("attachments: the attachment journal is over its size limit; it was not rewritten");
        } else if self
            .journal_write(&Journal {
                entries: keep.clone(),
                ..Journal::default()
            })
            .is_err()
        {
            log("attachments: the attachment journal could not be updated");
        }
        log(&format!(
            "attachments: finished {done_total} pending move(s) to the trash ({in_use} still in use, {} left)",
            keep.len()
        ));
    }

    /// Removes an event's folder once it is empty (after its event was deleted). Never removes anything else.
    pub fn remove_event_dir_if_empty(&self, event_id: i64) {
        if let Some(dir) = self.event_dir(event_id)
            && is_real_dir(&dir)
        {
            let _ = fs::remove_dir(dir); // fails unless empty
        }
    }

    /// At start, before the commands run: leftovers in the staging folder (a crash during a save) are moved to the
    /// trash, never deleted, each through a no-follow handle checked to really sit in the staging folder. Links and
    /// other unexpected entries are left alone.
    pub fn sweep_staging(&self, log: &dyn Fn(&str)) {
        let staging_path = self.staging_dir();
        if !is_real_dir(&staging_path) {
            return;
        }
        let Ok(staging) = nofollow::Dir::open(&staging_path) else {
            return;
        };
        let Ok(entries) = fs::read_dir(&staging_path) else {
            return;
        };
        let now = time::now_second();
        let (mut moved, mut left) = (0, 0);
        let mut loose: Option<(PathBuf, nofollow::Dir, nofollow::Dir)> = None;
        for e in entries.filter_map(std::result::Result::ok) {
            let name = e.file_name();
            let Ok(meta) = fs::symlink_metadata(staging_path.join(&name)) else {
                continue;
            };
            if is_reparse(&meta) {
                left += 1;
                continue;
            }
            let ok = if meta.is_dir() {
                let entry_name = format!("{}-{}", now.max(0), random_hex(PREFIX_LEN));
                self.open_trash().is_ok_and(|trash| {
                    nofollow::move_into(&staging, &name, true, &trash, entry_name.as_ref()).is_ok()
                })
            } else if meta.is_file() {
                if loose.is_none() {
                    loose = self.open_new_trash_entry(now).ok();
                }
                loose.as_ref().is_some_and(|(_, dir, _)| {
                    nofollow::move_into(&staging, &name, false, dir, &name).is_ok()
                })
            } else {
                false
            };
            if ok { moved += 1 } else { left += 1 }
        }
        if moved > 0 {
            log(&format!(
                "attachments: moved {moved} leftover(s) of an interrupted save to the trash"
            ));
        }
        if left > 0 {
            log(&format!(
                "attachments: left {left} unexpected item(s) in the staging folder alone"
            ));
        }
    }

    /// Deletes trash entries moved there more than 30 days before `now` (Unix seconds). See the module comment for
    /// what it may delete. Returns how many entries were removed.
    pub fn clean_trash(&self, now: i64, log: &dyn Fn(&str)) -> usize {
        let trash = self.trash_dir();
        let Ok(root) = nofollow::Item::open(&trash) else {
            return 0; // no trash yet
        };
        if !matches!((root.is_dir(), root.is_reparse()), (Ok(true), Ok(false))) {
            log("attachments: the trash folder is not a real folder; nothing was deleted");
            return 0;
        }
        let Ok(root_final) = root.final_path() else {
            return 0;
        };
        let Ok(entries) = fs::read_dir(&trash) else {
            return 0;
        };
        let (mut removed, mut left) = (0, 0);
        for e in entries.filter_map(std::result::Result::ok) {
            let name = e.file_name();
            let Some(moved_at) = name.to_str().and_then(trash_entry_time) else {
                left += 1;
                continue;
            };
            if now.saturating_sub(moved_at) <= TRASH_DAYS * 86_400 {
                continue;
            }
            let entry_path = trash.join(&name);
            let expected = nofollow::child(&root_final, &name);
            let entry = nofollow::Item::open(&entry_path).ok().filter(|item| {
                matches!((item.is_dir(), item.is_reparse()), (Ok(true), Ok(false)))
                    && item.final_path().ok().as_ref() == Some(&expected)
            });
            let Some(entry) = entry else {
                left += 1;
                continue;
            };
            if empty_entry(&entry_path, &expected) && entry.delete().is_ok() {
                removed += 1;
            } else {
                left += 1;
            }
            drop(entry); // the delete happens when the handle closes
        }
        if removed > 0 {
            log(&format!(
                "attachments: cleared {removed} trash entr{} older than {TRASH_DAYS} days",
                if removed == 1 { "y" } else { "ies" }
            ));
        }
        if left > 0 {
            log(&format!(
                "attachments: left {left} unexpected item(s) in the trash alone"
            ));
        }
        removed
    }
}

/// Deletes the plain files directly inside one trash entry, each through its own no-follow handle after checking that
/// it really sits in the entry (`entry_final`). True when nothing is left. Folders, links and other reparse points are
/// never followed or deleted.
fn empty_entry(entry: &Path, entry_final: &std::ffi::OsStr) -> bool {
    let Ok(items) = fs::read_dir(entry) else {
        return false;
    };
    let mut all_gone = true;
    for item in items.filter_map(std::result::Result::ok) {
        if nofollow::remove_file_in(entry_final, &entry.join(item.file_name())).is_err() {
            all_gone = false;
        }
    }
    all_gone
}

/// Opening, checking and deleting one item without following links (see the module comment).
#[cfg(windows)]
pub(crate) mod nofollow {
    use std::ffi::{OsStr, OsString};
    use std::fs;
    use std::io;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;

    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        DELETE, FILE_ACCESS_RIGHTS, FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY, FILE_NAME_NORMALIZED,
        FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_RENAME_INFO, FILE_SHARE_DELETE, FILE_SHARE_MODE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE, FileDispositionInfo, FileRenameInfo,
        GetFinalPathNameByHandleW, SYNCHRONIZE, SetFileInformationByHandle,
    };

    /// An open handle to a file or folder itself (a link is opened as the link, never as its target).
    pub struct Item(fs::File);

    impl Item {
        pub fn open(path: &Path) -> io::Result<Self> {
            fs::OpenOptions::new()
                .access_mode(DELETE.0 | FILE_READ_ATTRIBUTES.0)
                .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).0)
                .custom_flags((FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).0)
                .open(path)
                .map(Self)
        }

        fn attributes(&self) -> io::Result<u32> {
            self.0.metadata().map(|m| m.file_attributes())
        }

        pub fn is_reparse(&self) -> io::Result<bool> {
            Ok(self.attributes()? & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0)
        }

        pub fn is_dir(&self) -> io::Result<bool> {
            Ok(self.attributes()? & FILE_ATTRIBUTE_DIRECTORY.0 != 0)
        }

        /// Where the handle really points (`\\?\C:\...`).
        pub fn final_path(&self) -> io::Result<OsString> {
            final_path_of(&self.0)
        }

        /// Marks the item for deletion through this handle; it goes when the handle closes. A folder must be empty.
        pub fn delete(&self) -> io::Result<()> {
            let info = FILE_DISPOSITION_INFO { DeleteFile: true };
            // SAFETY: the handle is open with DELETE access; `info` lives across the call.
            unsafe {
                SetFileInformationByHandle(
                    HANDLE(self.0.as_raw_handle()),
                    FileDispositionInfo,
                    (&raw const info).cast(),
                    size_of::<FILE_DISPOSITION_INFO>() as u32,
                )
            }
            .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))
        }
    }

    fn final_path_of(file: &fs::File) -> io::Result<OsString> {
        let handle = HANDLE(file.as_raw_handle());
        let mut buf = vec![0u16; 512];
        loop {
            // SAFETY: the handle is open for the lifetime of `file`; the buffer is writable.
            let n = unsafe { GetFinalPathNameByHandleW(handle, &mut buf, FILE_NAME_NORMALIZED) }
                as usize;
            if n == 0 {
                return Err(io::Error::last_os_error());
            }
            if n < buf.len() {
                return Ok(OsString::from_wide(&buf[..n]));
            }
            if buf.len() > 1 << 16 {
                return Err(io::Error::other("path too long"));
            }
            buf.resize(n + 1, 0);
        }
    }

    /// A real folder (not a junction or link) opened without following links, with its real location. Files are
    /// moved into it through its handle.
    pub struct Dir {
        /// Held open for as long as the `Dir` lives (see `open_pinned`).
        _handle: fs::File,
        path: std::path::PathBuf,
        final_path: OsString,
    }

    impl Dir {
        /// Others may still rename or delete the folder meanwhile (moves out of it check each item on its own
        /// handle).
        pub fn open(path: &Path) -> io::Result<Self> {
            Self::open_with(path, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        }

        /// For a destination: nobody can rename, delete or swap the folder while this handle is open (no
        /// `FILE_SHARE_DELETE`), and a folder whose children are open cannot be renamed either, so its real location
        /// stays the one checked here.
        pub fn open_pinned(path: &Path) -> io::Result<Self> {
            Self::open_with(path, FILE_SHARE_READ | FILE_SHARE_WRITE)
        }

        /// For checking where a file sits (opening or showing it): read access only, pinned like `open_pinned` while
        /// held. When another program holds the folder in a way that refuses the pin (a sharing violation, for
        /// example a handle with delete access), it is opened unpinned instead, with the same checks. Other errors
        /// (including a sharing violation of the unpinned open) are returned as they are.
        pub fn open_to_check(path: &Path) -> io::Result<Self> {
            const ERROR_SHARING_VIOLATION: i32 = 32;
            let access = FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
            match Self::open_access(path, access, FILE_SHARE_READ | FILE_SHARE_WRITE) {
                Err(e) if e.raw_os_error() == Some(ERROR_SHARING_VIOLATION) => Self::open_access(
                    path,
                    access,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                ),
                other => other,
            }
        }

        fn open_with(path: &Path, share: FILE_SHARE_MODE) -> io::Result<Self> {
            Self::open_access(
                path,
                FILE_LIST_DIRECTORY
                    | FILE_TRAVERSE
                    | FILE_ADD_FILE
                    | FILE_ADD_SUBDIRECTORY
                    | FILE_READ_ATTRIBUTES
                    | SYNCHRONIZE,
                share,
            )
        }

        fn open_access(
            path: &Path,
            access: FILE_ACCESS_RIGHTS,
            share: FILE_SHARE_MODE,
        ) -> io::Result<Self> {
            let handle = fs::OpenOptions::new()
                .access_mode(access.0)
                .share_mode(share.0)
                .custom_flags((FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).0)
                .open(path)?;
            let attributes = handle.metadata()?.file_attributes();
            if attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
                || attributes & FILE_ATTRIBUTE_DIRECTORY.0 == 0
            {
                return Err(io::Error::other("not a real folder"));
            }
            let final_path = final_path_of(&handle)?;
            Ok(Self {
                _handle: handle,
                path: path.to_path_buf(),
                final_path,
            })
        }

        pub fn final_path(&self) -> &OsStr {
            &self.final_path
        }
    }

    /// Moves `name` from the folder `from` into the folder `to` as `new_name`. The item is opened without following
    /// links and must be a folder (`expect_dir`) or a plain file, not a link, really sitting in `from` (checked on
    /// its handle); it is renamed through that handle to `to`'s checked real location (open `to` with
    /// `open_pinned`), never replacing anything. A name relative to `to`'s handle would be stricter still, but
    /// `SetFileInformationByHandle` refuses one (ERROR_INVALID_PARAMETER).
    pub fn move_into(
        from: &Dir,
        name: &OsStr,
        expect_dir: bool,
        to: &Dir,
        new_name: &OsStr,
    ) -> io::Result<()> {
        let one_part = |n: &OsStr| {
            !n.is_empty()
                && !n
                    .encode_wide()
                    .any(|c| c == u16::from(b'\\') || c == u16::from(b'/'))
        };
        if !one_part(name) || !one_part(new_name) {
            return Err(io::Error::other("not a single name"));
        }
        let item = Item::open(&from.path.join(name))?;
        if item.is_reparse()? || item.is_dir()? != expect_dir {
            return Err(io::Error::other("not what was expected"));
        }
        if item.final_path()? != child(&from.final_path, name) {
            return Err(io::Error::other("not where it should be"));
        }
        // The target is the destination folder's real location (checked on its handle when it was opened) plus the new
        // name. The item itself was checked on its own handle above, so nothing outside can be pulled in.
        let wide: Vec<u16> = child(&to.final_path, new_name).encode_wide().collect();
        let header = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
        let size = header + (wide.len() + 1) * 2;
        // u64 words keep the structure aligned.
        let mut buf = vec![0u64; size.div_ceil(8)];
        let info = buf.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        // SAFETY: `buf` is large enough and aligned for the header plus the name and its terminator; every field is
        // written before the call, and both handles stay open across it.
        unsafe {
            (*info).Anonymous.ReplaceIfExists = false;
            (*info).RootDirectory = HANDLE::default();
            (*info).FileNameLength = (wide.len() * 2) as u32;
            let dst = (&raw mut (*info).FileName).cast::<u16>();
            std::ptr::copy_nonoverlapping(wide.as_ptr(), dst, wide.len());
            SetFileInformationByHandle(
                HANDLE(item.0.as_raw_handle()),
                FileRenameInfo,
                info.cast_const().cast(),
                size as u32,
            )
        }
        .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))
    }

    /// The final path of `name` directly inside the folder whose final path is `parent`.
    pub fn child(parent: &OsStr, name: &OsStr) -> OsString {
        let mut wide: Vec<u16> = parent.encode_wide().collect();
        wide.push(u16::from(b'\\'));
        wide.extend(name.encode_wide());
        OsString::from_wide(&wide)
    }

    /// Deletes `path` only if, opened without following links, it is a plain file whose real location is directly in
    /// the folder `parent` (a final path) under its own name. The delete goes through the checked handle.
    pub fn remove_file_in(parent: &OsStr, path: &Path) -> io::Result<()> {
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("no name"))?;
        let item = Item::open(path)?;
        if item.is_reparse()? || item.is_dir()? {
            return Err(io::Error::other("not a plain file"));
        }
        if item.final_path()? != child(parent, name) {
            return Err(io::Error::other("not where it should be"));
        }
        item.delete()
    }

    /// For opening or showing a file: `path` opened without following links must be a plain file whose real location
    /// is directly in the folder `parent` (a final path) under its own name. Returns the open handle and that real
    /// location.
    ///
    /// The handle pins the file while it is held: it reads data and does not share delete, so nobody can rename,
    /// replace or delete the file meanwhile (a share mode only counts for a handle with data access). Others can still
    /// read and write it. When another app holds the file in a way that refuses this (a sharing violation), the file
    /// is opened with read-attributes access only, which no app can refuse; that app's own handle then keeps the file
    /// in place unless it shares delete itself.
    pub fn pinned_file_in(parent: &OsStr, path: &Path) -> io::Result<(fs::File, OsString)> {
        const ERROR_SHARING_VIOLATION: i32 = 32;
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("no name"))?;
        let flags = (FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).0;
        let pinned = fs::OpenOptions::new()
            .access_mode((FILE_READ_DATA | FILE_READ_ATTRIBUTES | SYNCHRONIZE).0)
            .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
            .custom_flags(flags)
            .open(path);
        let file = match pinned {
            Err(e) if e.raw_os_error() == Some(ERROR_SHARING_VIOLATION) => fs::OpenOptions::new()
                .access_mode((FILE_READ_ATTRIBUTES | SYNCHRONIZE).0)
                .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).0)
                .custom_flags(flags)
                .open(path)?,
            other => other?,
        };
        let attributes = file.metadata()?.file_attributes();
        if attributes & (FILE_ATTRIBUTE_REPARSE_POINT.0 | FILE_ATTRIBUTE_DIRECTORY.0) != 0 {
            return Err(io::Error::other("not a plain file"));
        }
        let final_path = final_path_of(&file)?;
        if final_path != child(parent, name) {
            return Err(io::Error::other("not where it should be"));
        }
        Ok((file, final_path))
    }
}

/// Elsewhere (the app ships for Windows only): the same checks by path.
#[cfg(not(windows))]
pub(crate) mod nofollow {
    use std::ffi::{OsStr, OsString};
    use std::fs;
    use std::io;
    use std::path::{Path, PathBuf};

    pub struct Item(PathBuf, fs::Metadata);

    impl Item {
        pub fn open(path: &Path) -> io::Result<Self> {
            Ok(Self(path.to_path_buf(), fs::symlink_metadata(path)?))
        }

        pub fn is_reparse(&self) -> io::Result<bool> {
            Ok(self.1.file_type().is_symlink())
        }

        pub fn is_dir(&self) -> io::Result<bool> {
            Ok(self.1.is_dir())
        }

        pub fn final_path(&self) -> io::Result<OsString> {
            fs::canonicalize(&self.0).map(PathBuf::into_os_string)
        }

        pub fn delete(&self) -> io::Result<()> {
            if self.1.is_dir() {
                fs::remove_dir(&self.0)
            } else {
                fs::remove_file(&self.0)
            }
        }
    }

    pub fn child(parent: &OsStr, name: &OsStr) -> OsString {
        Path::new(parent).join(name).into_os_string()
    }

    pub struct Dir {
        path: PathBuf,
        final_path: OsString,
    }

    impl Dir {
        pub fn open(path: &Path) -> io::Result<Self> {
            let m = fs::symlink_metadata(path)?;
            if !m.is_dir() || m.file_type().is_symlink() {
                return Err(io::Error::other("not a real folder"));
            }
            Ok(Self {
                path: path.to_path_buf(),
                final_path: fs::canonicalize(path)?.into_os_string(),
            })
        }

        pub fn final_path(&self) -> &OsStr {
            &self.final_path
        }

        pub fn open_pinned(path: &Path) -> io::Result<Self> {
            Self::open(path)
        }

        pub fn open_to_check(path: &Path) -> io::Result<Self> {
            Self::open(path)
        }
    }

    pub fn move_into(
        from: &Dir,
        name: &OsStr,
        expect_dir: bool,
        to: &Dir,
        new_name: &OsStr,
    ) -> io::Result<()> {
        let src = from.path.join(name);
        let item = Item::open(&src)?;
        if item.is_reparse()?
            || item.is_dir()? != expect_dir
            || item.final_path()? != child(&from.final_path, name)
        {
            return Err(io::Error::other("not what was expected"));
        }
        super::rename_no_replace(&src, &to.path.join(new_name))
    }

    pub fn remove_file_in(parent: &OsStr, path: &Path) -> io::Result<()> {
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("no name"))?;
        let item = Item::open(path)?;
        if item.is_reparse()? || item.is_dir()? || item.final_path()? != child(parent, name) {
            return Err(io::Error::other("not a plain file of the trash"));
        }
        item.delete()
    }

    pub fn pinned_file_in(parent: &OsStr, path: &Path) -> io::Result<(fs::File, OsString)> {
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("no name"))?;
        let item = Item::open(path)?;
        let final_path = item.final_path()?;
        if item.is_reparse()? || item.is_dir()? || final_path != child(parent, name) {
            return Err(io::Error::other("not a plain file"));
        }
        Ok((fs::File::open(path)?, final_path))
    }
}

// ---------- chosen files ----------

#[derive(Clone, Debug)]
struct Chosen {
    token: String,
    path: PathBuf,
    name: String,
}

struct Inner {
    store: Store,
    chosen: Mutex<Vec<Chosen>>,
    dialog_open: AtomicBool,
}

/// The managed state: the folders, the files chosen in the dialog (token -> path, in memory only) and whether the
/// dialog is open. Cheap to clone.
#[derive(Clone)]
pub struct Attachments {
    inner: Arc<Inner>,
}

/// Held while the file dialog is open; dropping it lets the next one open.
pub struct DialogGuard(Attachments);

impl Drop for DialogGuard {
    fn drop(&mut self) {
        self.0.inner.dialog_open.store(false, Ordering::Release);
    }
}

impl Attachments {
    pub fn new(root: &Path) -> Self {
        Self::with_store(Store::new(root))
    }

    pub fn with_store(store: Store) -> Self {
        Self {
            inner: Arc::new(Inner {
                store,
                chosen: Mutex::new(Vec::new()),
                dialog_open: AtomicBool::new(false),
            }),
        }
    }

    pub fn store(&self) -> &Store {
        &self.inner.store
    }

    fn chosen(&self) -> std::sync::MutexGuard<'_, Vec<Chosen>> {
        self.inner
            .chosen
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// `None` while a dialog is already open (only one at a time).
    pub fn begin_dialog(&self) -> Option<DialogGuard> {
        (!self.inner.dialog_open.swap(true, Ordering::AcqRel)).then(|| DialogGuard(self.clone()))
    }

    /// Checks the chosen paths and remembers the good ones under new tokens. Nothing is copied yet.
    pub fn register(&self, paths: Vec<PathBuf>) -> PickedFiles {
        let mut out = PickedFiles::default();
        let mut new = Vec::new();
        for path in paths {
            let name = display_name(&path);
            if out.files.len() >= db::MAX_ATTACHMENTS {
                out.skipped.push(SkippedFile {
                    name,
                    reason: format!(
                        "At most {} files can be attached at once.",
                        db::MAX_ATTACHMENTS
                    ),
                });
                continue;
            }
            let reason = match fs::metadata(&path) {
                Err(_) => Some("This file cannot be read."),
                Ok(m) if !m.is_file() => {
                    Some("Only files can be attached, not folders or devices.")
                }
                Ok(m) if !self.store().check_size(m.len()) => {
                    Some("This file is larger than 100 MB.")
                }
                Ok(m) => {
                    let token = random_hex(32);
                    out.files.push(PickedFile {
                        token: token.clone(),
                        name: name.clone(),
                        size: m.len(),
                    });
                    new.push(Chosen {
                        token,
                        path,
                        name: name.clone(),
                    });
                    None
                }
            };
            if let Some(reason) = reason {
                out.skipped.push(SkippedFile {
                    name,
                    reason: reason.into(),
                });
            }
        }
        let mut chosen = self.chosen();
        chosen.extend(new);
        let excess = chosen.len().saturating_sub(MAX_CHOSEN);
        chosen.drain(..excess);
        out
    }

    fn resolve(&self, tokens: &[String]) -> Result<Vec<Chosen>> {
        let chosen = self.chosen();
        tokens
            .iter()
            .map(|t| {
                chosen
                    .iter()
                    .find(|c| &c.token == t)
                    .cloned()
                    .ok_or_else(|| {
                        DataError::invalid("A chosen file is no longer available. Attach it again.")
                    })
            })
            .collect()
    }

    fn forget(&self, tokens: &[String]) {
        self.chosen().retain(|c| !tokens.contains(&c.token));
    }
}

// ---------- saving, checking, deleting ----------

/// `check_event`: the same checks as a save, in the same order, without writing or copying anything. Like a save, it
/// opens each file to copy (chosen or duplicated) and names every one that cannot be read.
pub fn check(
    data: &Data,
    att: &Attachments,
    id: Option<i64>,
    input: &EventInput,
    sys: &TimeZone,
) -> Result<EventCheck> {
    let v = validate::event(input)?;
    let changes = db::normalize(&input.attachments);
    let chosen = att.resolve(&changes.add)?;
    let (result, copies) = data.with(|conn| {
        let result = db::check_event(conn, id, &v, &changes, sys)?;
        let copies = if changes.copy.is_empty() {
            Vec::new()
        } else {
            db::precheck(conn, id, &v, &changes)?.copies
        };
        Ok((result, copies))
    })?;
    // As a save does next: every file to copy must be readable (outside the database lock).
    check_sources(&sources(att.store(), &chosen, &copies))?;
    Ok(result)
}

/// The files a save copies in: the chosen files, then the attachments copied into a duplicate.
fn sources(store: &Store, chosen: &[Chosen], copies: &[db::CopySource]) -> Vec<Source> {
    let picked = chosen.iter().map(|c| Source {
        path: Some(c.path.clone()),
        file_name: c.name.clone(),
        kind: SourceKind::Picked,
    });
    let copied = copies.iter().map(|c| Source {
        path: store
            .file_path(c.event_id, &c.stored_name)
            .filter(|_| store.event_dir(c.event_id).is_some_and(|d| is_real_dir(&d))),
        file_name: c.file_name.clone(),
        kind: SourceKind::Copied,
    });
    picked.chain(copied).collect()
}

/// Saves an event with its attachment changes (`create_event` when `id` is `None`, else `update_event`). New files
/// are copied into a staging folder first, outside the database lock; then, in one transaction, the event is written,
/// the copies are renamed into `attachments\<id>\` and their rows written. Any failure: nothing is saved, nothing is
/// half-attached, and the tokens stay valid for a retry. After the commit the files of removed attachments go to
/// the trash.
pub fn save(
    data: &Data,
    att: &Attachments,
    id: Option<i64>,
    input: &EventInput,
    log: &dyn Fn(&str),
) -> Result<UpdatedEvent> {
    let v = validate::event(input)?;
    let changes = db::normalize(&input.attachments);
    let chosen = att.resolve(&changes.add)?;
    let store = att.store();

    // The checks that need the database, and where the copies come from (a short read; no lock while copying).
    let mut sources = Vec::new();
    if !changes.add.is_empty() || !changes.copy.is_empty() {
        let pre = data.with(|conn| db::precheck(conn, id, &v, &changes))?;
        sources = self::sources(store, &chosen, &pre.copies);
        // Every unreadable file named at once, before anything is copied.
        check_sources(&sources)?;
    }
    let staged = if sources.is_empty() {
        None
    } else {
        Some(store.stage(&sources)?)
    };

    let (event_id, cleared, removed) = data.with(|conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Checked again inside the transaction: another save may have changed the event meanwhile.
        let pre = db::precheck(&tx, id, &v, &changes)?;
        let (event_id, cleared) = db::write_event(&tx, id, &v, pre.clears)?;
        db::delete_attachment_rows(&tx, event_id, &pre.removed)?;
        let removed_names: Vec<String> =
            pre.removed.iter().map(|r| r.stored_name.clone()).collect();
        let placed = match &staged {
            Some(staged) => {
                let placed = store.place(staged, event_id, log)?;
                for f in &staged.files {
                    db::insert_attachment(&tx, event_id, &f.file_name, &f.stored_name, f.size)?;
                }
                Some(placed)
            }
            None => None,
        };
        // Recorded just before the commit: a crash after it still gets the files to the trash at the next start. If
        // the commit fails instead, the rows still reference them and the next start leaves them alone.
        store
            .journal_add(event_id, &removed_names)
            .map_err(|_| journal_error())?;
        tx.commit()?;
        if let Some(placed) = placed {
            placed.keep();
        }
        Ok((event_id, cleared, removed_names))
    })?;
    drop(staged); // removes the now empty staging folder

    att.forget(&changes.add);
    let done = store.to_trash(event_id, &removed, log);
    store.journal_remove(event_id, &done);
    let event: Event = data.with(|conn| db::get_event(conn, event_id))?;
    Ok(UpdatedEvent {
        event,
        cleared_occurrences: cleared,
    })
}

/// Deletes an event or series; after the commit its files go to the trash.
pub fn delete(data: &Data, att: &Attachments, id: i64, log: &dyn Fn(&str)) -> Result<()> {
    let store = att.store();
    let names = data.with(|conn| {
        db::delete_event_with(conn, id, |names| {
            store.journal_add(id, names).map_err(|_| journal_error())
        })
    })?;
    let done = store.to_trash(id, &names, log);
    store.journal_remove(id, &done);
    store.remove_event_dir_if_empty(id);
    Ok(())
}

#[cfg(test)]
mod tests;
