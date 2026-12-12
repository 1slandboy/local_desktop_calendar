//! A very small log of the app's own life, `app.log` in the data folder: when it started and how it ended. It holds
//! times, reasons and source locations only, never data from the calendar. A start with no exit line after it means
//! the process was killed (Task Manager, power loss), which no program can record.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use windows::Win32::System::SystemInformation::GetLocalTime;

/// The log starts again when it grows past this.
const MAX_BYTES: u64 = 64 * 1024;

static PATH: OnceLock<PathBuf> = OnceLock::new();

fn now() -> String {
    // SAFETY: returns a plain value.
    let t = unsafe { GetLocalTime() };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond
    )
}

fn append(path: &Path, message: &str) {
    let too_big = std::fs::metadata(path).is_ok_and(|m| m.len() > MAX_BYTES);
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(!too_big)
        .truncate(too_big)
        .open(path);
    if let Ok(mut file) = file {
        let _ = writeln!(file, "{} {message}", now());
    }
}

/// Chooses the file and records panics (a release build aborts on a panic, with nothing else to show for it).
pub fn init(data_dir: &Path) {
    if PATH.set(data_dir.join("app.log")).is_err() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let at = info
            .location()
            .map_or_else(String::new, |l| format!(" at {}:{}", l.file(), l.line()));
        line(&format!("exit: the app stopped on an internal error{at}"));
        previous(info);
    }));
}

pub fn line(message: &str) {
    if let Some(path) = PATH.get() {
        append(path, message);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_appended_and_a_large_log_starts_again() {
        let dir = std::env::temp_dir().join(format!("dgc-log-test-{}", std::process::id()));
        let path = dir.join("app.log");
        append(&path, "start");
        append(&path, "exit: tray Quit");
        let text = std::fs::read_to_string(&path).expect("written");
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[1].ends_with(" exit: tray Quit"), "{text}");
        std::fs::write(&path, vec![b'x'; MAX_BYTES as usize + 1]).expect("grown");
        append(&path, "start");
        assert_eq!(
            std::fs::read_to_string(&path)
                .expect("read")
                .lines()
                .count(),
            1
        );
        std::fs::remove_file(&path).expect("removed");
        std::fs::remove_dir(&dir).expect("removed");
    }
}
