//! Opening an attachment with its default app, and showing it in Explorer (BUILD_V1.md 4.7, decided at step 6).
//!
//! The page sends only the attachment's id. The core reads the event and the stored name from the database, checks
//! the stored name (`attach::valid_stored_name`), and requires an ordinary file whose real location is directly in
//! `attachments\<event-id>\`: the attachments folder and the event folder must be real folders (not junctions or
//! links), the event folder must really sit in the attachments folder, and the file, opened without following links,
//! must be a plain file (no reparse point) that really sits in the event folder. All of it is checked on opened
//! handles (`attach::nofollow`). Those handles are held (`Hold`, part of the `Target`) until Windows has answered
//! the launch: the folders cannot be renamed and the file cannot be renamed, replaced or deleted in between, so the
//! path handed to Windows is still the file that was checked.
//!
//! Only common document, picture, audio, video and zip types open directly (`can_open`, the one rule: `get_event`
//! reports it to the page as `canOpen`, and `open_attachment` enforces it). Programs, scripts, web pages, pictures
//! that can hold scripts (SVG), office files that can contain macros (including the old binary `.doc`, `.xls`, `.ppt`
//! formats and OpenDocument) and RTF only get "Show in folder", which selects the file in Explorer and never runs it.
//!
//! Names of files go only to the page (in errors), never into app.log.

use std::ffi::OsStr;
use std::io;
use std::path::PathBuf;

use rusqlite::OptionalExtension;
use serde::Serialize;

use super::Data;
use super::attach::{Store, name_list, nofollow, valid_stored_name};
use super::error::{DataError, Result};
use crate::helper::protocol::{Failure, Outcome, Reply};

/// What the page asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// Open with the default app (`open_attachment`).
    Open,
    /// Select it in Explorer (`show_attachment`).
    Show,
}

/// The types that open directly (lowercase extension of the stored name).
#[rustfmt::skip]
const OPENABLE: &[&str] = &[
    // documents: macro-free formats only. Not .doc/.xls/.ppt, the macro-enabled Office types, OpenDocument
    // (.odt/.ods/.odp carry macros under the same extension) or .rtf (embedded objects, a history of exploits).
    "pdf", "txt", "md", "csv", "docx", "xlsx", "pptx",
    // pictures (no SVG: it can hold scripts)
    "png", "jpg", "jpeg", "gif", "bmp", "webp", "tif", "tiff", "heic",
    // audio
    "mp3", "wav", "m4a", "flac", "ogg", "aac", "wma",
    // video
    "mp4", "mov", "mkv", "avi", "wmv", "webm",
    // archives
    "zip",
];

/// Whether a file name's type opens directly. The extension is the part after the last dot, compared in ASCII lower
/// case. Refused: no extension, a name ending in a dot or a space (Windows would drop them, so the type seen here
/// would not be the type Windows uses), and any `:` (an alternate data stream).
pub fn openable_type(name: &str) -> bool {
    if name.contains(':') || name.ends_with(['.', ' ']) {
        return false;
    }
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty() && ext.is_ascii() && OPENABLE.contains(&ext.to_ascii_lowercase().as_str())
}

/// The one rule for "opens directly": a valid stored name of an allowed type. `get_event` reports it as `canOpen`;
/// `open_attachment` enforces it.
pub fn can_open(stored_name: &str) -> bool {
    valid_stored_name(stored_name) && openable_type(stored_name)
}

/// The handles of a checked file and its folders. While it is held, neither folder can be renamed and the file cannot
/// be renamed, replaced or deleted (see `nofollow::pinned_file_in`); others can still read and write the file.
pub struct Hold {
    _root: nofollow::Dir,
    _dir: nofollow::Dir,
    _file: std::fs::File,
}

impl std::fmt::Debug for Hold {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Hold")
    }
}

/// A checked file, ready to hand to Windows. Keep it (its `hold`) until Windows has answered.
#[derive(Debug)]
pub struct Target {
    /// The file's real location, as an ordinary path (no `\\?\` prefix).
    pub path: PathBuf,
    /// The name the user sees, for messages.
    pub file_name: String,
    /// What the shell helper is told (it finds the file again from these, never from a path).
    pub event_id: i64,
    pub stored_name: String,
    pub hold: Hold,
}

const NOT_FOUND: &str = "That attached file no longer exists.";

fn missing_error(file_name: &str) -> DataError {
    DataError::invalid(format!(
        "The attached file {} is missing from the app's folder. It may have been moved or deleted.",
        name_list(&[file_name])
    ))
}

fn not_plain_error(file_name: &str) -> DataError {
    DataError::invalid(format!(
        "The attached file {} is not an ordinary file in the app's folder, so it was not opened.",
        name_list(&[file_name])
    ))
}

/// Another program (an antivirus, the indexer) holds the file or a folder so that it cannot be opened now:
/// `ERROR_ACCESS_DENIED`, `ERROR_SHARING_VIOLATION`, `ERROR_LOCK_VIOLATION`.
fn is_busy(e: &io::Error) -> bool {
    matches!(e.raw_os_error(), Some(5 | 32 | 33))
}

fn busy_file_error(file_name: &str) -> DataError {
    DataError::invalid(format!(
        "The attached file {} cannot be reached right now: another program is using it or its folder. Try again in \
         a moment.",
        name_list(&[file_name])
    ))
}

fn not_openable_error(file_name: &str) -> DataError {
    DataError::invalid(format!(
        "{} cannot be opened from the calendar because files of this type can run programs or macros. Use Show in \
         folder instead.",
        name_list(&[file_name])
    ))
}

/// Finds and checks the file of attachment `id` for `kind`. Blocking: call it on a worker thread. The database lock
/// is held only for the one read, never while the files are checked.
pub fn locate(data: &Data, store: &Store, id: i64, kind: Kind) -> Result<Target> {
    let row: Option<(i64, String, String)> = data.with(|conn| {
        Ok(conn
            .query_row(
                "SELECT event_id, file_name, stored_name FROM attachments WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?)
    })?;
    let (event_id, file_name, stored_name) = row.ok_or_else(|| DataError::not_found(NOT_FOUND))?;
    // A hand-edited stored name is never turned into a path: to the user the file is simply not there.
    if !valid_stored_name(&stored_name) {
        return Err(missing_error(&file_name));
    }
    if kind == Kind::Open && !can_open(&stored_name) {
        return Err(not_openable_error(&file_name));
    }
    match checked_location(store, event_id, &stored_name) {
        Ok((path, hold)) => Ok(Target {
            path,
            file_name,
            event_id,
            stored_name,
            hold,
        }),
        Err(e) => Err(match problem(&e) {
            Problem::Missing => missing_error(&file_name),
            Problem::Busy => busy_file_error(&file_name),
            Problem::NotPlain => not_plain_error(&file_name),
        }),
    }
}

/// Why `checked_location` refused a file, the one rule for the app and the shell helper.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Problem {
    Missing,
    Busy,
    /// A link, a folder or anything in the wrong place.
    NotPlain,
}

pub(crate) fn problem(e: &io::Error) -> Problem {
    if e.kind() == io::ErrorKind::NotFound {
        Problem::Missing
    } else if is_busy(e) {
        Problem::Busy
    } else {
        Problem::NotPlain
    }
}

/// The real location of `attachments\<event_id>\<stored_name>`, checked on handles (see the module comment), and
/// those handles: the folders with `Dir::open_to_check`, the file with `pinned_file_in` (both pinned unless another
/// program's handle refuses it).
pub(crate) fn checked_location(
    store: &Store,
    event_id: i64,
    stored_name: &str,
) -> io::Result<(PathBuf, Hold)> {
    let event_dir = store
        .event_dir(event_id)
        .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    let root = nofollow::Dir::open_to_check(&store.attachments_dir())?;
    let dir = nofollow::Dir::open_to_check(&event_dir)?;
    if dir.final_path() != nofollow::child(root.final_path(), event_id.to_string().as_ref()) {
        return Err(io::Error::other(
            "the event folder is not where it should be",
        ));
    }
    let (file, real) = nofollow::pinned_file_in(dir.final_path(), &event_dir.join(stored_name))?;
    Ok((
        ordinary_path(&real),
        Hold {
            _root: root,
            _dir: dir,
            _file: file,
        },
    ))
}

/// `\\?\C:\x` as `C:\x` and `\\?\UNC\server\share\x` as `\\server\share\x`, for apps that do not take the long form.
fn ordinary_path(real: &OsStr) -> PathBuf {
    let s = real.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        // Only when the conversion is lossless (a Windows name need not be valid Unicode).
        if real.to_str().is_some() {
            return PathBuf::from(format!(r"\\{rest}"));
        }
    } else if let Some(rest) = s.strip_prefix(r"\\?\")
        && real.to_str().is_some()
        && rest.as_bytes().get(1) == Some(&b':')
    {
        return PathBuf::from(rest);
    }
    PathBuf::from(real)
}

/// Why Windows could not open or show a file, in plain language; `None` when nothing needs saying (the user
/// cancelled a prompt). `code` is a Win32 error code.
pub fn launch_error(kind: Kind, code: u32, file_name: &str) -> Option<DataError> {
    const ERROR_FILE_NOT_FOUND: u32 = 2;
    const ERROR_PATH_NOT_FOUND: u32 = 3;
    const ERROR_ACCESS_DENIED: u32 = 5;
    const ERROR_NO_ASSOCIATION: u32 = 1155;
    const ERROR_CANCELLED: u32 = 1223;
    let name = name_list(&[file_name]);
    let message = match (kind, code) {
        (_, ERROR_CANCELLED) => return None,
        (_, ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) => return Some(missing_error(file_name)),
        (Kind::Open, ERROR_NO_ASSOCIATION) => {
            format!("No app on this PC opens files like {name}. Use Show in folder to choose one.")
        }
        (Kind::Open, ERROR_ACCESS_DENIED) => format!("Windows did not allow {name} to be opened."),
        (Kind::Open, _) => format!("Windows could not open {name}."),
        (Kind::Show, _) => format!("Windows could not show {name} in its folder."),
    };
    Some(DataError::invalid(message))
}

/// A launch that is already running for a while is not waited for any longer: the app is probably still starting.
pub const LAUNCH_WAIT: std::time::Duration = std::time::Duration::from_secs(4);

/// At most this many launches at a time; more get a "try again" message.
pub const MAX_LAUNCHES: usize = 4;

pub fn busy_error() -> DataError {
    DataError::invalid("Windows is still opening the previous files. Try again in a moment.")
}

/// The page's answer when the shell helper (BUILD_V1.md 4.15) ran an open or show request for `file_name`. A
/// problem of the helper itself (it did not start, stopped or answered nonsense) is an error too: nothing is hidden
/// and nothing falls back to opening the file inside the app.
pub fn helper_result(kind: Kind, outcome: &Outcome, file_name: &str) -> Result<()> {
    let could_not = || {
        DataError::internal(if kind == Kind::Open {
            "The file could not be opened: the part of the app that opens files did not work. Try again."
        } else {
            "The file could not be shown: the part of the app that opens folders did not work. Try again."
        })
    };
    match outcome {
        Outcome::Reply(Reply::Done {}) => Ok(()),
        Outcome::Reply(Reply::Failed { failure }) => match *failure {
            Failure::Missing => Err(missing_error(file_name)),
            Failure::NotPlain => Err(not_plain_error(file_name)),
            Failure::Busy => Err(busy_file_error(file_name)),
            Failure::NotOpenable => Err(not_openable_error(file_name)),
            Failure::Launch { code } => launch_error(kind, code, file_name).map_or(Ok(()), Err),
            Failure::BadRequest | Failure::Owner | Failure::Dialog { .. } | Failure::DataFolder => {
                Err(could_not())
            }
        },
        Outcome::Reply(Reply::Picked { .. })
        | Outcome::NotStarted { .. }
        | Outcome::Stopped { .. }
        | Outcome::Garbled => Err(could_not()),
    }
}

/// Test builds only: what was asked for, instead of launching anything.
#[cfg(feature = "test-hooks")]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    pub kind: Kind,
    pub id: i64,
}

#[cfg(feature = "test-hooks")]
static REQUESTS: std::sync::Mutex<Vec<OpenRequest>> = std::sync::Mutex::new(Vec::new());

/// Test builds only: records a request that passed every check (the last 100 are kept).
#[cfg(feature = "test-hooks")]
pub fn record(kind: Kind, id: i64) {
    let mut list = REQUESTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    list.push(OpenRequest { kind, id });
    let excess = list.len().saturating_sub(100);
    list.drain(..excess);
}

/// Test builds only: the recorded requests, oldest first.
#[cfg(feature = "test-hooks")]
pub fn recorded() -> Vec<OpenRequest> {
    REQUESTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

#[cfg(test)]
mod tests;
