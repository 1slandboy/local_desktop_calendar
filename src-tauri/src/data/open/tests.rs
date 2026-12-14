//! Opening and showing attachments: the allow-list, `canOpen`, and every check `locate` makes before anything is
//! handed to Windows. Nothing here launches a file or Explorer; every test works in its own temporary folders.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use super::*;
use crate::data::attach::{self, Attachments};
use crate::data::error::ErrorKind;
use crate::data::migrate::{MIGRATIONS, run};
use crate::data::model::{AttachmentChanges, Event, EventInput};
use crate::data::store::Opened;
use crate::data::test_util::TempDir;

fn ready_data() -> Data {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
    run(&mut conn, MIGRATIONS).unwrap();
    let data = Data::opening();
    data.finish(Opened::Ready {
        conn,
        recovery: None,
    });
    data
}

struct Setup {
    root: TempDir,
    outside: TempDir,
    data: Data,
    att: Attachments,
}

impl Setup {
    fn new() -> Self {
        let root = TempDir::new("open");
        Self {
            att: Attachments::new(root.path()),
            outside: TempDir::new("open-outside"),
            data: ready_data(),
            root,
        }
    }

    /// Saves an event with one file per name and returns it.
    fn event_with(&self, names: &[&str]) -> Event {
        let paths: Vec<PathBuf> = names
            .iter()
            .map(|n| {
                let p = self.outside.path().join(n);
                fs::write(&p, n.as_bytes()).unwrap();
                p
            })
            .collect();
        let picked = self.att.register(paths);
        assert!(picked.skipped.is_empty());
        let input = EventInput {
            calendar_id: 2,
            title: "Review".into(),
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
            attachments: AttachmentChanges {
                add: picked.files.into_iter().map(|f| f.token).collect(),
                ..AttachmentChanges::default()
            },
        };
        attach::save(&self.data, &self.att, None, &input, &|_| {})
            .unwrap()
            .event
    }

    fn stored_name(&self, attachment_id: i64) -> String {
        self.data
            .with(|c| {
                Ok(c.query_row(
                    "SELECT stored_name FROM attachments WHERE id = ?1",
                    [attachment_id],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    }

    fn file(&self, ev: &Event, index: usize) -> PathBuf {
        let name = self.stored_name(ev.attachments[index].id);
        self.att.store().file_path(ev.id, &name).unwrap()
    }

    fn locate(&self, id: i64, kind: Kind) -> Result<Target> {
        locate(&self.data, self.att.store(), id, kind)
    }
}

// ---------- the allow-list ----------

#[test]
fn common_documents_pictures_audio_video_and_zip_open() {
    let groups: &[&[&str]] = &[
        &["pdf", "txt", "md", "csv", "docx", "xlsx", "pptx"],
        &[
            "png", "jpg", "jpeg", "gif", "bmp", "webp", "tif", "tiff", "heic",
        ],
        &["mp3", "wav", "m4a", "flac", "ogg", "aac", "wma"],
        &["mp4", "mov", "mkv", "avi", "wmv", "webm"],
        &["zip"],
    ];
    for ext in groups.iter().flat_map(|g| g.iter()) {
        assert!(openable_type(&format!("report.{ext}")), "{ext}");
        assert!(
            openable_type(&format!("REPORT.{}", ext.to_uppercase())),
            "{ext} in upper case"
        );
    }
    assert!(openable_type("Photo.JpG"));
    assert!(openable_type("archive.v2.final.pdf"));
}

#[test]
fn office_files_that_can_contain_macros_do_not_open() {
    for ext in [
        // macro-enabled Office Open XML
        "docm", "dotm", "xlsm", "xltm", "xlsb", "xlam", "pptm", "potm", "ppam", "ppsm", "sldm",
        // legacy binary formats (can carry macros)
        "doc", "dot", "xls", "xlt", "ppt", "pot", "pps",
        // OpenDocument files carry macros under the same extension
        "odt", "ods", "odp", "ott", "ots", "otp", "odg",
        // RTF can embed objects (a history of exploits)
        "rtf",
    ] {
        assert!(!openable_type(&format!("budget.{ext}")), "{ext}");
        assert!(
            !openable_type(&format!("budget.{}", ext.to_uppercase())),
            "{ext} in upper case"
        );
    }
}

#[test]
fn programs_scripts_and_web_pages_do_not_open() {
    for ext in [
        "exe",
        "com",
        "scr",
        "pif",
        "bat",
        "cmd",
        "ps1",
        "psm1",
        "vbs",
        "vbe",
        "js",
        "jse",
        "wsf",
        "wsh",
        "hta",
        "msi",
        "msix",
        "appx",
        "lnk",
        "url",
        "reg",
        "jar",
        "cpl",
        "dll",
        "html",
        "htm",
        "mht",
        "svg",
        "xml",
        "iso",
        "img",
        "vhd",
        "chm",
        "application",
        "appref-ms",
        "settingcontent-ms",
        "library-ms",
        "search-ms",
        "rar",
        "7z",
    ] {
        assert!(!openable_type(&format!("invoice.{ext}")), "{ext}");
    }
}

#[test]
fn name_tricks_do_not_open() {
    for name in [
        "invoice.pdf.exe",
        "invoice.PDF.EXE",
        "README",
        ".pdf",
        "invoice.pdf.",
        "invoice.pdf ",
        "invoice.pdf. . ",
        "invoice.pdf:evil.exe",
        "invoice.exe:Zone.Identifier.pdf",
        "invoice.pdf::$DATA",
        "invoice.\u{FF50}\u{FF44}\u{FF46}", // full-width "pdf"
        "invoice.p\u{0130}f",
        "invoice.",
        "",
    ] {
        assert!(!openable_type(name), "{name:?}");
    }
    // The last extension decides.
    assert!(openable_type("setup.exe.pdf"));
}

#[test]
fn can_open_needs_a_valid_stored_name_of_an_allowed_type() {
    assert!(can_open("0123456789abcdef-Agenda.pdf"));
    assert!(can_open("0123456789abcdef-Agenda.PDF"));
    assert!(!can_open("0123456789abcdef-Agenda.docm"));
    assert!(!can_open("0123456789abcdef-tool.exe"));
    assert!(!can_open("Agenda.pdf"), "no random prefix");
    assert!(!can_open("0123456789abcdef-..\\Agenda.pdf"));
    assert!(!can_open("0123456789abcdef-a:b.pdf"));
}

#[test]
fn get_event_reports_can_open_from_the_same_rule() {
    let s = Setup::new();
    let ev = s.event_with(&[
        "Agenda.pdf",
        "tool.exe",
        "Budget.xlsm",
        "Old.doc",
        "Photo.PNG",
        "a.pdf.exe",
        "README",
    ]);
    let flags: Vec<bool> = ev.attachments.iter().map(|a| a.can_open).collect();
    assert_eq!(flags, [true, false, false, false, true, false, false]);
    for a in &ev.attachments {
        assert_eq!(a.can_open, can_open(&s.stored_name(a.id)));
    }
    let json = serde_json::to_value(&ev.attachments[0]).unwrap();
    assert_eq!(json["canOpen"], serde_json::json!(true));
    assert_eq!(json["fileName"], serde_json::json!("Agenda.pdf"));
}

// ---------- locating the file ----------

fn same_file(a: &Path, b: &Path) -> bool {
    fs::canonicalize(a).unwrap() == fs::canonicalize(b).unwrap()
}

#[test]
fn an_allowed_file_is_located_in_its_event_folder() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf", "tool.exe"]);
    let target = s.locate(ev.attachments[0].id, Kind::Open).unwrap();
    assert_eq!(target.file_name, "Agenda.pdf");
    assert!(same_file(&target.path, &s.file(&ev, 0)));
    assert!(
        !target.path.to_string_lossy().starts_with(r"\\?\"),
        "an ordinary path for the app"
    );
    // Show works for every type, Open only for allowed ones.
    let shown = s.locate(ev.attachments[1].id, Kind::Show).unwrap();
    assert!(same_file(&shown.path, &s.file(&ev, 1)));
    let err = s.locate(ev.attachments[1].id, Kind::Open).unwrap_err();
    assert_eq!(
        err,
        DataError::invalid(
            "\u{201C}tool.exe\u{201D} cannot be opened from the calendar because files of this type can run \
             programs or macros. Use Show in folder instead."
        )
    );
}

#[test]
fn an_unknown_id_is_not_found() {
    let s = Setup::new();
    for kind in [Kind::Open, Kind::Show] {
        let err = s.locate(4242, kind).unwrap_err();
        assert_eq!(err.kind, ErrorKind::NotFound);
    }
}

#[test]
fn a_missing_file_is_named() {
    let s = Setup::new();
    let ev = s.event_with(&["Sample agenda.pdf", "tool.exe"]);
    fs::remove_file(s.file(&ev, 0)).unwrap();
    fs::remove_file(s.file(&ev, 1)).unwrap();
    let expected = |name: &str| {
        DataError::invalid(format!(
            "The attached file \u{201C}{name}\u{201D} is missing from the app's folder. It may have been moved or \
             deleted."
        ))
    };
    for kind in [Kind::Open, Kind::Show] {
        assert_eq!(
            s.locate(ev.attachments[0].id, kind).unwrap_err(),
            expected("Sample agenda.pdf")
        );
    }
    assert_eq!(
        s.locate(ev.attachments[1].id, Kind::Show).unwrap_err(),
        expected("tool.exe")
    );
    // The event folder gone too.
    fs::remove_dir(s.att.store().event_dir(ev.id).unwrap()).unwrap();
    assert_eq!(
        s.locate(ev.attachments[0].id, Kind::Show).unwrap_err(),
        expected("Sample agenda.pdf")
    );
}

#[test]
fn a_hand_edited_stored_name_is_never_turned_into_a_path() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    // A real file at the place the edited name points to.
    let outside = s.root.path().join("secret.pdf");
    fs::write(&outside, b"x").unwrap();
    for bad in [
        r"..\..\secret.pdf",
        "0123456789abcdef-..\\..\\secret.pdf",
        "secret.pdf",
    ] {
        s.data
            .with(|c| {
                Ok(c.execute(
                    "UPDATE attachments SET stored_name = ?1 WHERE id = ?2",
                    rusqlite::params![bad, ev.attachments[0].id],
                )?)
            })
            .unwrap();
        for kind in [Kind::Open, Kind::Show] {
            let err = s.locate(ev.attachments[0].id, kind).unwrap_err();
            assert!(err.message.contains("is missing"), "{bad}: {err}");
        }
    }
}

#[test]
fn a_folder_in_place_of_the_file_is_refused() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    let file = s.file(&ev, 0);
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    for kind in [Kind::Open, Kind::Show] {
        assert_eq!(
            s.locate(ev.attachments[0].id, kind).unwrap_err(),
            DataError::invalid(
                "The attached file \u{201C}Agenda.pdf\u{201D} is not an ordinary file in the app's folder, so it \
                 was not opened."
            )
        );
    }
}

#[cfg(windows)]
#[test]
fn a_file_another_app_holds_open_is_still_located() {
    use std::os::windows::fs::OpenOptionsExt;
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(s.file(&ev, 0))
        .unwrap();
    assert!(s.locate(ev.attachments[0].id, Kind::Open).is_ok());
    drop(held);
}

/// `mklink /J` (as the attachment tests do): a junction needs no special rights.
#[cfg(windows)]
#[test]
fn the_checked_file_and_folders_cannot_be_swapped_until_the_target_is_dropped() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    let file = s.file(&ev, 0);
    let dir = s.att.store().event_dir(ev.id).unwrap();
    let attachments = s.att.store().attachments_dir();
    let moved = |from: &Path, to: &str| fs::rename(from, s.outside.path().join(to));
    let target = s.locate(ev.attachments[0].id, Kind::Open).unwrap();
    // While held: the file cannot be renamed, replaced or deleted, nor its folders renamed.
    assert!(moved(&file, "swapped.pdf").is_err());
    assert!(fs::remove_file(&file).is_err());
    assert!(moved(&dir, "swapped-dir").is_err());
    assert!(moved(&attachments, "swapped-root").is_err());
    // Others can still read it (the app that opens it).
    assert_eq!(fs::read(&file).unwrap(), b"Agenda.pdf");
    drop(target);
    moved(&file, "swapped.pdf").unwrap();
}

/// Another program (an antivirus, the indexer) holding a folder with `access` and `share`.
#[cfg(windows)]
fn hold_folder(path: &Path, access: u32, share: u32) -> fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    fs::OpenOptions::new()
        .access_mode(access)
        .share_mode(share)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .unwrap()
}

#[cfg(windows)]
const DELETE: u32 = 0x0001_0000;
#[cfg(windows)]
const LIST: u32 = 0x0001;
#[cfg(windows)]
const READ_ATTRIBUTES: u32 = 0x0080;
#[cfg(windows)]
const SHARE_ALL: u32 = 0x7;

#[cfg(windows)]
#[test]
fn folders_another_program_holds_for_delete_still_open() {
    // A pinned open (no delete sharing) is refused while another handle has delete access: it falls back to an
    // unpinned open, which is still checked.
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    for dir in [
        s.att.store().event_dir(ev.id).unwrap(),
        s.att.store().attachments_dir(),
    ] {
        let held = hold_folder(&dir, DELETE | READ_ATTRIBUTES, SHARE_ALL);
        for kind in [Kind::Open, Kind::Show] {
            let target = s.locate(ev.attachments[0].id, kind);
            assert!(target.is_ok(), "{}: {:?}", dir.display(), target);
        }
        drop(held);
    }
}

#[cfg(windows)]
#[test]
fn a_folder_another_program_holds_exclusively_asks_to_try_again() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    let expected = DataError::invalid(
        "The attached file \u{201C}Agenda.pdf\u{201D} cannot be reached right now: another program is using it or \
         its folder. Try again in a moment.",
    );
    for dir in [
        s.att.store().event_dir(ev.id).unwrap(),
        s.att.store().attachments_dir(),
    ] {
        let held = hold_folder(&dir, LIST | READ_ATTRIBUTES, 0);
        for kind in [Kind::Open, Kind::Show] {
            assert_eq!(
                s.locate(ev.attachments[0].id, kind).unwrap_err(),
                expected,
                "{}",
                dir.display()
            );
        }
        drop(held);
        assert!(s.locate(ev.attachments[0].id, Kind::Open).is_ok());
    }
}

#[cfg(windows)]
fn junction(link: &Path, target: &Path) {
    let ok = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    assert!(ok, "mklink /J failed");
}

#[cfg(windows)]
#[test]
fn an_event_folder_that_is_a_junction_is_refused() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    let name = s.stored_name(ev.attachments[0].id);
    let dir = s.att.store().event_dir(ev.id).unwrap();
    // The same file name, outside the app's folder, reached through a junction in place of the event folder.
    let elsewhere = s.outside.path().join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    fs::rename(dir.join(&name), elsewhere.join(&name)).unwrap();
    fs::remove_dir(&dir).unwrap();
    junction(&dir, &elsewhere);
    for kind in [Kind::Open, Kind::Show] {
        let err = s.locate(ev.attachments[0].id, kind).unwrap_err();
        assert!(err.message.contains("not an ordinary file"), "{err}");
    }
}

#[cfg(windows)]
#[test]
fn an_attachments_folder_that_is_a_junction_is_refused() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    let attachments = s.att.store().attachments_dir();
    let elsewhere = s.outside.path().join("attachments");
    fs::rename(&attachments, &elsewhere).unwrap();
    junction(&attachments, &elsewhere);
    for kind in [Kind::Open, Kind::Show] {
        let err = s.locate(ev.attachments[0].id, kind).unwrap_err();
        assert!(err.message.contains("not an ordinary file"), "{err}");
    }
}

#[cfg(windows)]
#[test]
fn a_junction_in_place_of_the_file_is_refused() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    let file = s.file(&ev, 0);
    fs::remove_file(&file).unwrap();
    junction(&file, s.outside.path());
    for kind in [Kind::Open, Kind::Show] {
        let err = s.locate(ev.attachments[0].id, kind).unwrap_err();
        assert!(err.message.contains("not an ordinary file"), "{err}");
    }
}

// ---------- launching ----------

#[test]
fn launch_errors_are_plain_and_name_the_file() {
    let name = "Agenda.pdf";
    assert_eq!(launch_error(Kind::Open, 1223, name), None, "cancelled");
    assert_eq!(launch_error(Kind::Show, 1223, name), None, "cancelled");
    assert_eq!(
        launch_error(Kind::Open, 1155, name).unwrap().message,
        "No app on this PC opens files like \u{201C}Agenda.pdf\u{201D}. Use Show in folder to choose one."
    );
    assert!(
        launch_error(Kind::Open, 2, name)
            .unwrap()
            .message
            .contains("is missing")
    );
    assert_eq!(
        launch_error(Kind::Open, 5, name).unwrap().message,
        "Windows did not allow \u{201C}Agenda.pdf\u{201D} to be opened."
    );
    assert_eq!(
        launch_error(Kind::Open, 31, name).unwrap().message,
        "Windows could not open \u{201C}Agenda.pdf\u{201D}."
    );
    assert_eq!(
        launch_error(Kind::Show, 1155, name).unwrap().message,
        "Windows could not show \u{201C}Agenda.pdf\u{201D} in its folder."
    );
    for code in [2, 5, 31, 1155] {
        assert_eq!(
            launch_error(Kind::Open, code, name).unwrap().kind,
            ErrorKind::Invalid
        );
    }
}

#[test]
fn real_locations_become_ordinary_paths() {
    let p = |s: &str| ordinary_path(OsStr::new(s));
    assert_eq!(
        p(r"\\?\C:\Users\a\b.pdf"),
        PathBuf::from(r"C:\Users\a\b.pdf")
    );
    assert_eq!(
        p(r"\\?\UNC\server\share\b.pdf"),
        PathBuf::from(r"\\server\share\b.pdf")
    );
    assert_eq!(p(r"C:\plain.pdf"), PathBuf::from(r"C:\plain.pdf"));
    // Not a drive path: kept as it is.
    assert_eq!(
        p(r"\\?\Volume{0}\b.pdf"),
        PathBuf::from(r"\\?\Volume{0}\b.pdf")
    );
}

#[test]
fn requests_are_serialised_in_camel_case() {
    assert_eq!(serde_json::to_value(Kind::Open).unwrap(), "open");
    assert_eq!(serde_json::to_value(Kind::Show).unwrap(), "show");
}

#[cfg(feature = "test-hooks")]
#[test]
fn test_builds_record_requests_and_keep_the_last_hundred() {
    for i in 0..105 {
        record(if i % 2 == 0 { Kind::Open } else { Kind::Show }, i);
    }
    let list = recorded();
    assert_eq!(list.len(), 100);
    assert_eq!(
        serde_json::to_value(list.last().unwrap()).unwrap(),
        serde_json::json!({ "kind": "open", "id": 104 })
    );
}

// ---------- the shell helper's answers (BUILD_V1.md 4.15) ----------

#[test]
fn a_located_target_names_the_event_and_stored_name_for_the_helper() {
    let s = Setup::new();
    let ev = s.event_with(&["Agenda.pdf"]);
    let target = s.locate(ev.attachments[0].id, Kind::Open).unwrap();
    assert_eq!(target.event_id, ev.id);
    assert_eq!(target.stored_name, s.stored_name(ev.attachments[0].id));
    assert!(valid_stored_name(&target.stored_name));
}

#[test]
fn every_helper_answer_becomes_a_plain_result_for_the_page() {
    use crate::helper::protocol::{Failure, Outcome, Reply};
    let name = "Agenda.pdf";
    let answer = |kind, outcome: Outcome| helper_result(kind, &outcome, name);
    let failed = |f| Outcome::Reply(Reply::failed(f));
    assert_eq!(answer(Kind::Open, Outcome::Reply(Reply::Done {})), Ok(()));
    assert_eq!(answer(Kind::Show, Outcome::Reply(Reply::Done {})), Ok(()));
    // The same messages as when the app finds the problem itself.
    assert_eq!(
        answer(Kind::Open, failed(Failure::Missing)),
        Err(missing_error(name))
    );
    assert_eq!(
        answer(Kind::Show, failed(Failure::NotPlain)),
        Err(not_plain_error(name))
    );
    assert_eq!(
        answer(Kind::Open, failed(Failure::Busy)),
        Err(busy_file_error(name))
    );
    assert_eq!(
        answer(Kind::Open, failed(Failure::NotOpenable)),
        Err(not_openable_error(name))
    );
    assert_eq!(
        answer(Kind::Open, failed(Failure::Launch { code: 1155 })),
        Err(launch_error(Kind::Open, 1155, name).unwrap())
    );
    // A cancelled prompt needs no message.
    assert_eq!(
        answer(Kind::Open, failed(Failure::Launch { code: 1223 })),
        Ok(())
    );
    // A helper that did not work is never hidden.
    for outcome in [
        failed(Failure::BadRequest),
        failed(Failure::Owner),
        failed(Failure::Dialog { code: -1 }),
        failed(Failure::DataFolder),
        Outcome::Reply(Reply::Picked { paths: vec![] }),
        Outcome::NotStarted { os_error: Some(2) },
        Outcome::Stopped {
            exit_code: Some(-1_073_740_791),
        },
        Outcome::Garbled,
    ] {
        for kind in [Kind::Open, Kind::Show] {
            let err = answer(kind, outcome.clone()).unwrap_err();
            assert_eq!(err.kind, ErrorKind::Internal, "{outcome:?}");
            assert!(err.message.contains("Try again"), "{err}");
        }
    }
}
