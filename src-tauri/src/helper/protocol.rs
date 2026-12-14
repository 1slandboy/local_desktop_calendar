//! What the app and its shell helper say to each other (BUILD_V1.md 4.15): one request on the helper's standard input,
//! one reply on its standard output, each a single line of JSON. Both sides refuse fields they do not know and lines
//! longer than their limit. A request never holds a path: open and show name the event and the stored file name, and
//! the helper finds the data folder itself.

use std::io::{BufRead, Read};

use serde::{Deserialize, Serialize};

/// The longest request line the helper reads (without its line end).
pub const MAX_REQUEST: usize = 16 * 1024;

/// The longest reply line the app reads (without its line end): room for a few thousand chosen files.
pub const MAX_REPLY: usize = 4 * 1024 * 1024;

/// One job for one helper.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    /// Show the Windows file dialog, owned by the window `owner` (a window handle of the app; 0 for none).
    Pick { owner: i64 },
    /// Open `attachments\<eventId>\<storedName>` with its default app; Windows' prompts are owned by `owner`.
    #[serde(rename_all = "camelCase")]
    Open {
        event_id: i64,
        stored_name: String,
        owner: i64,
    },
    /// Select `attachments\<eventId>\<storedName>` in Explorer; `owner` as for Open.
    #[serde(rename_all = "camelCase")]
    Show {
        event_id: i64,
        stored_name: String,
        owner: i64,
    },
}

/// At most this many chosen paths are taken from a reply (more than enough for the 20 files an event can have; the
/// ones past 20 are still listed as skipped, with the reason).
pub const MAX_PICKED: usize = 200;

/// The chosen paths of a reply, as the app takes them: at most `MAX_PICKED`, none empty.
#[cfg(target_os = "windows")]
pub fn picked_paths(paths: Vec<WirePath>) -> Vec<std::path::PathBuf> {
    paths
        .into_iter()
        .map(WirePath::into_path)
        .filter(|p| !p.as_os_str().is_empty())
        .take(MAX_PICKED)
        .collect()
}

/// A path as it travels in a reply: text when it is valid Unicode, otherwise its UTF-16 units (a Windows name need not
/// be valid Unicode, and it must arrive unchanged).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum WirePath {
    Text(String),
    Wide(Vec<u16>),
}

#[cfg(target_os = "windows")]
impl WirePath {
    pub fn from_path(path: &std::path::Path) -> Self {
        use std::os::windows::ffi::OsStrExt;
        match path.to_str() {
            Some(text) => Self::Text(text.to_owned()),
            None => Self::Wide(path.as_os_str().encode_wide().collect()),
        }
    }

    pub fn into_path(self) -> std::path::PathBuf {
        use std::os::windows::ffi::OsStringExt;
        match self {
            Self::Text(text) => text.into(),
            Self::Wide(units) => std::ffi::OsString::from_wide(&units).into(),
        }
    }
}

/// Why the helper did not do its job. None of these carries a name or a path.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "why", rename_all = "camelCase", deny_unknown_fields)]
pub enum Failure {
    /// The request could not be read, was too long, had unknown fields, a bad event id or a bad stored name.
    BadRequest,
    /// The owner window does not belong to the process that started the helper.
    Owner,
    /// The file dialog failed (an HRESULT).
    Dialog { code: i32 },
    /// The data folder could not be found.
    DataFolder,
    /// The file (or its event folder) is not there.
    Missing,
    /// A link, a folder or anything not where it should be.
    NotPlain,
    /// Another program holds the file or a folder so that it cannot be opened now.
    Busy,
    /// Open was asked for a type that only gets "Show in folder".
    NotOpenable,
    /// Windows refused the launch (a Win32 error code).
    Launch { code: u32 },
}

/// The helper's one answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "reply", rename_all = "camelCase", deny_unknown_fields)]
pub enum Reply {
    /// The chosen files (empty when the dialog was cancelled). They were not read.
    Picked {
        paths: Vec<WirePath>,
    },
    /// Windows took the open or show request. (A struct variant, so that unknown fields are refused here too.)
    Done {},
    Failed {
        failure: Failure,
    },
}

impl Reply {
    pub fn failed(failure: Failure) -> Self {
        Self::Failed { failure }
    }

    /// Whether this is an answer a helper may give to `request`.
    pub fn fits(&self, request: &Request) -> bool {
        matches!(
            (self, request),
            (Self::Failed { .. }, _)
                | (Self::Picked { .. }, Request::Pick { .. })
                | (Self::Done {}, Request::Open { .. } | Request::Show { .. })
        )
    }
}

/// How a helper run ended, as the app sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// A reply that fits the request.
    Reply(Reply),
    /// The helper could not be started (the OS error code, when there is one).
    NotStarted { os_error: Option<i32> },
    /// It ended without a reply (a crash, or killed); its exit code when known.
    Stopped { exit_code: Option<i32> },
    /// It answered something unreadable, too long, or not an answer to this request.
    Garbled,
}

impl Outcome {
    /// Whether a modal dialog may have been left disabling its owner: the helper did not end with an answer.
    pub fn owner_may_be_stuck(&self) -> bool {
        !matches!(self, Self::Reply(_) | Self::NotStarted { .. })
    }

    /// A short code for this outcome (no names, no paths).
    pub fn summary(&self) -> String {
        match self {
            Self::Reply(Reply::Done {}) => "done".into(),
            Self::Reply(Reply::Picked { paths }) => format!("{} paths", paths.len()),
            Self::Reply(Reply::Failed { failure }) => match failure {
                Failure::BadRequest => "bad request".into(),
                Failure::Owner => "owner refused".into(),
                Failure::Dialog { code } => format!("dialog error {code:#x}"),
                Failure::DataFolder => "no data folder".into(),
                Failure::Missing => "file missing".into(),
                Failure::NotPlain => "not an ordinary file".into(),
                Failure::Busy => "file busy".into(),
                Failure::NotOpenable => "type not openable".into(),
                Failure::Launch { code } => format!("Windows error {code}"),
            },
            Self::NotStarted { os_error } => format!("not started (os error {os_error:?})"),
            Self::Stopped { exit_code } => match exit_code {
                Some(code) => format!("stopped without an answer (exit code {code:#x})"),
                None => "stopped without an answer".into(),
            },
            Self::Garbled => "unreadable answer".into(),
        }
    }

    /// The line for app.log when the answer came after the app had stopped waiting (the page was already answered,
    /// so the log is the only place it can go). `None` for a success.
    pub fn late_log_line(&self, what: &str) -> Option<String> {
        (!matches!(self, Self::Reply(Reply::Done {}))).then(|| {
            format!(
                "helper: {what}: answered after the app stopped waiting: {}",
                self.summary()
            )
        })
    }

    /// The line for app.log when this outcome is a problem of the helper itself (never a name or a path); `what`
    /// is what was being done ("the file dialog", "opening a file").
    pub fn log_line(&self, what: &str) -> Option<String> {
        match self {
            Self::Reply(Reply::Failed { failure }) => Some(match failure {
                Failure::BadRequest => format!("helper: {what}: the helper refused the request"),
                Failure::Owner => format!("helper: {what}: the helper refused the owner window"),
                Failure::Dialog { code } => {
                    format!("helper: {what}: the file dialog failed ({code:#x})")
                }
                Failure::DataFolder => {
                    format!("helper: {what}: the helper did not find the data folder")
                }
                Failure::Launch { code } => {
                    format!("helper: {what}: Windows refused it (error {code})")
                }
                // Plain answers about the file: the page says them, the log need not.
                Failure::Missing | Failure::NotPlain | Failure::Busy | Failure::NotOpenable => {
                    return None;
                }
            }),
            Self::Reply(_) => None,
            Self::NotStarted { os_error } => Some(match os_error {
                Some(code) => {
                    format!("helper: {what}: the helper could not start (os error {code})")
                }
                None => format!("helper: {what}: the helper could not start"),
            }),
            Self::Stopped { exit_code } => Some(match exit_code {
                Some(code) => {
                    format!(
                        "helper: {what}: the helper stopped without an answer (exit code {code:#x})"
                    )
                }
                None => format!("helper: {what}: the helper stopped without an answer"),
            }),
            Self::Garbled => Some(format!(
                "helper: {what}: the helper's answer was unreadable"
            )),
        }
    }
}

/// Why a line could not be read.
#[derive(Debug, PartialEq, Eq)]
pub enum LineError {
    /// Nothing before the end of the input.
    Empty,
    /// Longer than the limit.
    TooLong,
    /// Reading failed.
    Io,
}

/// Reads one line of at most `max` bytes (a `\n` end and a `\r` before it are not counted and not returned). The end
/// of the input also ends the line. Never reads more than `max + 2` bytes.
pub fn read_line(input: &mut impl BufRead, max: usize) -> Result<Vec<u8>, LineError> {
    let mut line = Vec::new();
    let limit = max as u64 + 2;
    Read::take(&mut *input, limit)
        .read_until(b'\n', &mut line)
        .map_err(|_| LineError::Io)?;
    let ended = line.last() == Some(&b'\n');
    if ended {
        line.pop();
        if line.last() == Some(&b'\r') {
            line.pop();
        }
    }
    if line.len() > max || (!ended && line.len() as u64 >= limit) {
        return Err(LineError::TooLong);
    }
    if line.is_empty() {
        return Err(LineError::Empty);
    }
    Ok(line)
}

/// `line` as exactly one `T`: it must be a JSON object that reads as a `T` and writes back as the same JSON. That
/// refuses every field serde would otherwise let pass (`deny_unknown_fields` does not cover a variant without fields)
/// and a list where an object belongs.
fn exact<T: Serialize + serde::de::DeserializeOwned>(line: &[u8]) -> Option<T> {
    let value: serde_json::Value = serde_json::from_slice(line).ok()?;
    let parsed: T = serde_json::from_value(value.clone()).ok()?;
    (serde_json::to_value(&parsed).ok()? == value).then_some(parsed)
}

/// A request line, parsed. Anything that is not exactly one known request is `None`.
pub fn parse_request(line: &[u8]) -> Option<Request> {
    exact(line)
}

/// A reply line, parsed and checked against the request.
pub fn parse_reply(line: &[u8], request: &Request) -> Option<Reply> {
    exact::<Reply>(line).filter(|r| r.fits(request))
}

/// One line of JSON with its `\n`.
pub fn to_line<T: Serialize>(value: &T) -> Vec<u8> {
    let mut line = serde_json::to_vec(value).unwrap_or_default();
    line.push(b'\n');
    line
}

#[cfg(test)]
mod tests;
