//! Attachments: names, chosen files, saving with files, the trash and its cleanup (including hostile folders). Every
//! test works in its own temporary folders, never in the app's data folder.

use std::collections::BTreeSet;

use rusqlite::Connection;

use super::*;
use crate::data::error::ErrorKind;
use crate::data::migrate::{MIGRATIONS, run};
use crate::data::model::{AttachmentChanges, EventInput};
use crate::data::store::Opened;
use crate::data::test_util::{Log, TempDir};

const DAY: i64 = 86_400;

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
    log: Log,
}

impl Setup {
    fn new() -> Self {
        Self::with(|_| {})
    }

    fn with(change: impl FnOnce(&mut Store)) -> Self {
        let root = TempDir::new("attach");
        let mut store = Store::new(root.path());
        change(&mut store);
        Self {
            outside: TempDir::new("attach-outside"),
            att: Attachments::with_store(store),
            data: ready_data(),
            log: Log::default(),
            root,
        }
    }

    /// A file outside the data folder (where the user picks from).
    fn source(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let p = self.outside.path().join(name);
        fs::write(&p, bytes).unwrap();
        p
    }

    fn pick(&self, paths: &[&Path]) -> Vec<String> {
        let picked = self
            .att
            .register(paths.iter().map(|p| p.to_path_buf()).collect());
        assert!(picked.skipped.is_empty(), "{:?}", picked.skipped);
        picked.files.into_iter().map(|f| f.token).collect()
    }

    fn save(&self, id: Option<i64>, input: &EventInput) -> Result<UpdatedEvent> {
        save(&self.data, &self.att, id, input, &|l| self.log.line(l))
    }

    fn count(&self, sql: &str) -> i64 {
        self.data
            .with(|c| Ok(c.query_row(sql, [], |r| r.get(0))?))
            .unwrap()
    }

    fn stored(&self, event_id: i64) -> Vec<(String, String, i64)> {
        self.data
            .with(|c| {
                Ok(c.prepare(
                    "SELECT file_name, stored_name, size FROM attachments WHERE event_id = ?1 ORDER BY id",
                )?
                .query_map([event_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<_>>()?)
            })
            .unwrap()
    }
}

fn event(title: &str) -> EventInput {
    EventInput {
        calendar_id: 2,
        title: title.into(),
        color: None,
        location: String::new(),
        description: String::new(),
        all_day: false,
        start: "2026-12-01T09:00".into(),
        end: "2026-12-01T10:00".into(),
        tz_start: Some("Asia/Seoul".into()),
        tz_end: Some("Asia/Seoul".into()),
        repeat: None,
        reminders: vec![],
        attachments: AttachmentChanges::default(),
    }
}

fn with_files(mut e: EventInput, add: Vec<String>, copy: Vec<i64>, remove: Vec<i64>) -> EventInput {
    e.attachments = AttachmentChanges { add, copy, remove };
    e
}

/// Every path under `dir` (files and folders), relative to it.
fn tree(dir: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = fs::read_dir(&d) else {
            continue;
        };
        for e in entries.flatten() {
            let p = e.path();
            out.insert(
                p.strip_prefix(dir)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/"),
            );
            if is_real_dir(&p) {
                stack.push(p);
            }
        }
    }
    out
}

fn staging_is_empty(s: &Setup) -> bool {
    tree(&s.att.store().staging_dir()).is_empty()
}

// ---------- names ----------

#[test]
fn stored_names_are_cleaned_and_prefixed() {
    let cases = [
        ("report.pdf", "report.pdf"),
        ("a/b\\c:d*e?f\"g<h>i|j.txt", "a_b_c_d_e_f_g_h_i_j.txt"),
        ("trailing dots... ", "trailing dots"),
        ("  leading", "leading"),
        ("CON", "_CON"),
        ("con.txt", "_con.txt"),
        ("Lpt1.log", "_Lpt1.log"),
        ("COM¹", "_COM¹"),
        ("NUL .txt", "_NUL .txt"),
        ("console.txt", "console.txt"),
        ("..", "file"),
        ("", "file"),
        ("tab\there\n", "tab_here_"),
        ("회의록.docx", "회의록.docx"),
    ];
    for (input, rest) in cases {
        assert_eq!(clean_rest(input, MAX_STORED_REST), rest, "{input:?}");
        let stored = stored_name_for(input, MAX_STORED_REST);
        assert_eq!(&stored[PREFIX_LEN..], format!("-{rest}"), "{input:?}");
        assert!(valid_stored_name(&stored), "{stored:?}");
    }
    let long = format!("{}.pdf", "x".repeat(300));
    let rest = clean_rest(&long, MAX_STORED_REST);
    assert_eq!(rest.chars().count(), MAX_STORED_REST);
    assert!(rest.ends_with(".pdf"));
    // Two names for the same file never collide.
    assert_ne!(stored_name_for("a", 10), stored_name_for("a", 10));
}

#[test]
fn stored_names_from_the_database_are_checked() {
    let good = stored_name_for("notes.txt", MAX_STORED_REST);
    assert!(valid_stored_name(&good));
    for bad in [
        "",
        "..",
        "notes.txt",
        "0123456789abcdef",
        "0123456789abcdef-",
        "0123456789ABCDEF-notes.txt",
        "0123456789abcdef-..\\..\\calendar.db",
        "0123456789abcdef-a/b",
        "0123456789abcdef-a:b",
        "0123456789abcdef-CON",
        "0123456789abcdef-name. ",
        "0123456789abcdef-a\0b",
        &format!("0123456789abcdef-{}", "x".repeat(MAX_STORED_REST + 1)),
    ] {
        assert!(!valid_stored_name(bad), "{bad:?}");
    }
    let s = Store::new(Path::new("C:\\data"));
    assert_eq!(s.file_path(3, "0123456789abcdef-..\\x"), None);
    assert_eq!(s.file_path(0, &good), None);
    assert_eq!(s.file_path(-1, &good), None);
    assert_eq!(
        s.file_path(3, &good),
        Some(PathBuf::from("C:\\data\\attachments\\3").join(&good))
    );
}

#[test]
fn display_names_keep_the_original_up_to_255_characters() {
    assert_eq!(
        display_name(Path::new("C:\\x\\Quarterly report.PDF")),
        "Quarterly report.PDF"
    );
    let long = format!("{}.xlsx", "가".repeat(400));
    let shown = display_name(&PathBuf::from("C:\\x").join(&long));
    assert_eq!(shown.chars().count(), 255);
    assert!(shown.ends_with(".xlsx"));
    assert_eq!(display_name(Path::new("C:\\")), "file");
}

#[test]
fn long_data_folders_get_shorter_stored_names() {
    let deep = PathBuf::from(format!("C:\\{}", "d".repeat(150)));
    let s = Store::new(&deep);
    let rest = s.max_rest();
    assert!(rest < MAX_STORED_REST);
    let longest = deep
        .join(TRASH_DIR)
        .join(format!("{}-{}", "9".repeat(12), "a".repeat(16)))
        .join(format!("{}-{}", "a".repeat(16), "x".repeat(rest)));
    assert!(units(&longest) <= MAX_PATH_UNITS, "{}", units(&longest));
    assert_eq!(
        Store::new(Path::new("C:\\data")).max_rest(),
        MAX_STORED_REST
    );
}

#[test]
fn renaming_never_replaces_a_file() {
    let dir = TempDir::new("rename");
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    fs::write(&a, "a").unwrap();
    fs::write(&b, "b").unwrap();
    assert!(rename_no_replace(&a, &b).is_err());
    assert_eq!(fs::read_to_string(&b).unwrap(), "b");
    let c = dir.path().join("c");
    rename_no_replace(&a, &c).unwrap();
    assert_eq!(fs::read_to_string(&c).unwrap(), "a");
    assert!(!a.exists());
}

// ---------- chosen files ----------

#[test]
fn chosen_files_get_tokens_and_bad_ones_a_reason() {
    let s = Setup::with(|st| st.max_file = 10);
    let ok = s.source("ok.txt", b"0123456789");
    let big = s.source("big.bin", b"0123456789A");
    let folder = s.outside.path().join("folder");
    fs::create_dir(&folder).unwrap();
    let missing = s.outside.path().join("missing.txt");
    let picked = s.att.register(vec![ok, big, folder, missing]);
    assert_eq!(picked.files.len(), 1);
    assert_eq!(
        (picked.files[0].name.as_str(), picked.files[0].size),
        ("ok.txt", 10)
    );
    assert_eq!(picked.files[0].token.len(), 32);
    let reasons: Vec<(&str, &str)> = picked
        .skipped
        .iter()
        .map(|k| (k.name.as_str(), k.reason.as_str()))
        .collect();
    assert_eq!(
        reasons,
        [
            ("big.bin", "This file is larger than 100 MB."),
            (
                "folder",
                "Only files can be attached, not folders or devices."
            ),
            ("missing.txt", "This file cannot be read."),
        ]
    );
    assert_eq!(
        serde_json::to_value(&picked).unwrap()["files"][0]
            .as_object()
            .unwrap()
            .keys()
            .collect::<Vec<_>>(),
        ["name", "size", "token"]
    );
}

#[test]
fn only_one_dialog_at_a_time() {
    let att = Attachments::new(Path::new("C:\\unused"));
    let first = att.begin_dialog().expect("first");
    assert!(att.begin_dialog().is_none());
    drop(first);
    assert!(att.begin_dialog().is_some());
}

#[test]
fn the_chosen_list_is_bounded() {
    let s = Setup::new();
    let f = s.source("a.txt", b"a");
    let first = s.pick(&[&f]);
    for _ in 0..MAX_CHOSEN {
        s.pick(&[&f]);
    }
    assert_eq!(s.att.chosen().len(), MAX_CHOSEN);
    assert!(s.att.resolve(&first).is_err(), "the oldest was forgotten");
}

#[test]
fn input_json_takes_attachment_changes() {
    let base = serde_json::json!({
        "calendarId": 2, "title": "T", "allDay": true, "start": "2026-12-01", "end": "2026-12-01"
    });
    let e: EventInput = serde_json::from_value(base.clone()).unwrap();
    assert!(e.attachments.is_empty());
    let mut with = base.clone();
    with["attachments"] = serde_json::json!({ "add": ["t1"], "copy": [4], "remove": [5] });
    let e: EventInput = serde_json::from_value(with).unwrap();
    assert_eq!(
        e.attachments,
        AttachmentChanges {
            add: vec!["t1".into()],
            copy: vec![4],
            remove: vec![5]
        }
    );
    let mut bad = base.clone();
    bad["attachments"] = serde_json::json!({ "path": "C:\\Windows\\win.ini" });
    assert!(serde_json::from_value::<EventInput>(bad).is_err());
}

// ---------- saving ----------

#[test]
fn creating_with_files_copies_them_into_the_event_folder() {
    let s = Setup::new();
    let a = s.source("Agenda.pdf", b"agenda bytes");
    let b = s.source("notes:1.txt", b"notes");
    let tokens = s.pick(&[&a, &b, &a]);
    let saved = s
        .save(
            None,
            &with_files(event("Planning"), tokens.clone(), vec![], vec![]),
        )
        .unwrap();
    let id = saved.event.id;
    let names: Vec<(&str, i64)> = saved
        .event
        .attachments
        .iter()
        .map(|a| (a.file_name.as_str(), a.size))
        .collect();
    assert_eq!(
        names,
        [("Agenda.pdf", 12), ("notes:1.txt", 5), ("Agenda.pdf", 12)]
    );
    let rows = s.stored(id);
    let dir = s.att.store().event_dir(id).unwrap();
    for (_, stored, _) in &rows {
        assert!(valid_stored_name(stored));
    }
    assert_eq!(fs::read(dir.join(&rows[0].1)).unwrap(), b"agenda bytes");
    assert_eq!(fs::read(dir.join(&rows[1].1)).unwrap(), b"notes");
    assert!(rows[1].1.ends_with("-notes_1.txt"));
    assert_ne!(rows[0].1, rows[2].1);
    assert!(staging_is_empty(&s));
    // The originals are untouched and the tokens are used up.
    assert_eq!(fs::read(&a).unwrap(), b"agenda bytes");
    let again = s
        .save(None, &with_files(event("Again"), tokens, vec![], vec![]))
        .unwrap_err();
    assert_eq!(
        again,
        DataError::invalid("A chosen file is no longer available. Attach it again.")
    );
}

#[test]
fn duplicate_gets_its_own_copies() {
    let s = Setup::new();
    let a = s.source("a.txt", b"original");
    let first = s
        .save(
            None,
            &with_files(event("One"), s.pick(&[&a]), vec![], vec![]),
        )
        .unwrap()
        .event;
    let aid = first.attachments[0].id;
    let copy = s
        .save(
            None,
            &with_files(event("One (copy)"), vec![], vec![aid], vec![]),
        )
        .unwrap()
        .event;
    assert_eq!(copy.attachments.len(), 1);
    assert_eq!(copy.attachments[0].file_name, "a.txt");
    assert_ne!(copy.attachments[0].id, aid);
    let (orig, dup) = (&s.stored(first.id)[0].1, &s.stored(copy.id)[0].1);
    assert_ne!(orig, dup);
    let copy_path = s.att.store().file_path(copy.id, dup).unwrap();
    assert_eq!(fs::read(&copy_path).unwrap(), b"original");
    // Removing the copy's file leaves the original's.
    s.save(
        Some(copy.id),
        &with_files(
            event("One (copy)"),
            vec![],
            vec![],
            vec![copy.attachments[0].id],
        ),
    )
    .unwrap();
    assert!(!copy_path.exists());
    assert!(s.att.store().file_path(first.id, orig).unwrap().exists());
    // A copy of an attachment that no longer exists is refused.
    let err = s
        .save(None, &with_files(event("X"), vec![], vec![9999], vec![]))
        .unwrap_err();
    assert_eq!(err.message, "An attached file to copy no longer exists.");
}

#[test]
fn removing_moves_the_file_to_the_trash_and_checks_ownership() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let b = s.source("b.txt", b"b");
    let one = s
        .save(
            None,
            &with_files(event("One"), s.pick(&[&a, &b]), vec![], vec![]),
        )
        .unwrap()
        .event;
    let other = s
        .save(
            None,
            &with_files(event("Other"), s.pick(&[&a]), vec![], vec![]),
        )
        .unwrap()
        .event;
    let gone = one.attachments[0].id;
    let stored = s.stored(one.id)[0].1.clone();

    // Another event's attachment: refused, nothing changes.
    let before = tree(s.root.path());
    let err = s
        .save(
            Some(one.id),
            &with_files(
                event("Changed"),
                vec![],
                vec![],
                vec![other.attachments[0].id],
            ),
        )
        .unwrap_err();
    assert_eq!(
        err,
        DataError::invalid("That attached file does not belong to this event.")
    );
    assert_eq!(tree(s.root.path()), before);
    assert_eq!(
        s.data.with(|c| db::get_event(c, one.id)).unwrap().title,
        "One"
    );
    // A new event has nothing to remove.
    let err = s
        .save(None, &with_files(event("New"), vec![], vec![], vec![gone]))
        .unwrap_err();
    assert_eq!(err.message, "A new event has no attached files to remove.");

    let updated = s
        .save(
            Some(one.id),
            &with_files(event("One"), vec![], vec![], vec![gone, gone]),
        )
        .unwrap()
        .event;
    assert_eq!(updated.attachments.len(), 1);
    assert!(!s.att.store().file_path(one.id, &stored).unwrap().exists());
    let trash = tree(&s.att.store().trash_dir());
    let moved: Vec<&String> = trash.iter().filter(|p| p.ends_with(&stored)).collect();
    assert_eq!(moved.len(), 1, "{trash:?}");
    let entry = moved[0].split('/').next().unwrap();
    let at = trash_entry_time(entry).expect("entry named after its time");
    assert!((time::now_second() - at).abs() < 60);
}

#[test]
fn at_most_twenty_files_counting_existing_removed_added_and_copied() {
    let s = Setup::new();
    let files: Vec<PathBuf> = (0..22)
        .map(|i| s.source(&format!("f{i}.txt"), b"x"))
        .collect();
    let refs: Vec<&Path> = files.iter().map(PathBuf::as_path).collect();
    let mut too_many = s.pick(&refs[..20]);
    too_many.extend(s.pick(&refs[20..21]));
    let err = s
        .save(None, &with_files(event("Many"), too_many, vec![], vec![]))
        .unwrap_err();
    assert_eq!(
        err,
        DataError::invalid("An event can have at most 20 attached files.")
    );
    assert_eq!(s.count("SELECT count(*) FROM events"), 0);

    let ev = s
        .save(
            None,
            &with_files(event("Many"), s.pick(&refs[..19]), vec![], vec![]),
        )
        .unwrap()
        .event;
    let two = s.pick(&refs[19..21]);
    let err = s
        .save(
            Some(ev.id),
            &with_files(event("Many"), two.clone(), vec![], vec![]),
        )
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Invalid);
    assert!(staging_is_empty(&s));
    // Removing one makes room; the same tokens still work after the refusal.
    let ok = s
        .save(
            Some(ev.id),
            &with_files(event("Many"), two, vec![], vec![ev.attachments[0].id]),
        )
        .unwrap()
        .event;
    assert_eq!(ok.attachments.len(), 20);
    let copy_one = vec![ok.attachments[0].id];
    let err = s
        .save(
            Some(ev.id),
            &with_files(event("Many"), vec![], copy_one, vec![]),
        )
        .unwrap_err();
    assert_eq!(err.message, "An event can have at most 20 attached files.");
}

#[test]
fn a_file_that_went_away_saves_nothing_and_the_token_stays_valid() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let b = s.source("b.txt", b"b");
    let tokens = s.pick(&[&a, &b]);
    fs::remove_file(&b).unwrap();
    let input = with_files(event("Trip"), tokens, vec![], vec![]);
    let err = s.save(None, &input).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Invalid);
    assert!(err.message.contains("could not be read"));
    assert_eq!(s.count("SELECT count(*) FROM events"), 0);
    assert_eq!(s.count("SELECT count(*) FROM attachments"), 0);
    assert!(staging_is_empty(&s));
    assert!(tree(&s.att.store().attachments_dir()).is_empty());
    // Put back, the same save works.
    fs::write(&b, b"b").unwrap();
    let saved = s.save(None, &input).unwrap().event;
    assert_eq!(saved.attachments.len(), 2);
}

#[test]
fn a_file_that_grew_past_the_limit_saves_nothing() {
    let s = Setup::with(|st| st.max_file = 4);
    let a = s.source("a.txt", b"1234");
    let tokens = s.pick(&[&a]);
    fs::write(&a, b"12345").unwrap();
    let err = s
        .save(None, &with_files(event("Big"), tokens, vec![], vec![]))
        .unwrap_err();
    assert_eq!(
        err.message,
        "A file is now larger than 100 MB. Nothing was saved."
    );
    assert_eq!(s.count("SELECT count(*) FROM events"), 0);
    assert!(staging_is_empty(&s));
}

#[test]
fn a_failure_while_placing_leaves_nothing_half_attached() {
    // The second file fails to move into the event folder: the first is moved back, the transaction rolls back.
    let s = Setup::with(|st| st.fail_place_at = Some(1));
    let a = s.source("a.txt", b"a");
    let b = s.source("b.txt", b"b");
    let tokens = s.pick(&[&a, &b]);
    let err = s
        .save(
            None,
            &with_files(event("New"), tokens.clone(), vec![], vec![]),
        )
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Internal);
    assert_eq!(s.count("SELECT count(*) FROM events"), 0);
    assert_eq!(s.count("SELECT count(*) FROM attachments"), 0);
    assert!(
        tree(&s.att.store().attachments_dir()).is_empty(),
        "the new event folder is gone"
    );
    assert!(staging_is_empty(&s));
    assert!(s.att.resolve(&tokens).is_ok(), "tokens stay valid");

    // The same on an update: the event keeps its old title and files.
    let s2 = Setup::new();
    let c = s2.source("c.txt", b"c");
    let ev = s2
        .save(
            None,
            &with_files(event("Old"), s2.pick(&[&c]), vec![], vec![]),
        )
        .unwrap()
        .event;
    let failing = Attachments::with_store(Store {
        fail_place_at: Some(0),
        ..s2.att.store().clone()
    });
    let t = failing.register(vec![c.clone()]).files[0].token.clone();
    let before = tree(s2.root.path());
    let err = save(
        &s2.data,
        &failing,
        Some(ev.id),
        &with_files(
            event("New title"),
            vec![t],
            vec![],
            vec![ev.attachments[0].id],
        ),
        &|_| {},
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Internal);
    let after = s2.data.with(|cn| db::get_event(cn, ev.id)).unwrap();
    assert_eq!((after.title.as_str(), after.attachments.len()), ("Old", 1));
    assert_eq!(tree(s2.root.path()), before);
}

#[test]
fn an_event_folder_that_is_not_a_folder_fails_cleanly() {
    let s = Setup::new();
    fs::create_dir_all(s.att.store().attachments_dir()).unwrap();
    fs::write(s.att.store().attachments_dir().join("1"), b"in the way").unwrap();
    let a = s.source("a.txt", b"a");
    let err = s
        .save(None, &with_files(event("E"), s.pick(&[&a]), vec![], vec![]))
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Internal);
    assert_eq!(s.count("SELECT count(*) FROM events"), 0);
    assert_eq!(
        fs::read(s.att.store().attachments_dir().join("1")).unwrap(),
        b"in the way"
    );
}

#[test]
fn an_orphan_event_folder_is_reused_without_touching_its_files() {
    // After a database restore an id can come back while its old folder is still there.
    let s = Setup::new();
    let orphan = s.att.store().attachments_dir().join("1");
    fs::create_dir_all(&orphan).unwrap();
    fs::write(orphan.join("old-file.txt"), b"old").unwrap();
    let a = s.source("a.txt", b"a");
    let ev = s
        .save(None, &with_files(event("E"), s.pick(&[&a]), vec![], vec![]))
        .unwrap()
        .event;
    assert_eq!(ev.id, 1);
    assert_eq!(fs::read(orphan.join("old-file.txt")).unwrap(), b"old");
    // Deleting the event moves only its own file; the orphan stays, and so does the folder.
    delete(&s.data, &s.att, ev.id, &|_| {}).unwrap();
    assert_eq!(tree(&orphan), BTreeSet::from(["old-file.txt".to_owned()]));
}

#[test]
fn deleting_an_event_moves_its_files_to_the_trash() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let ev = s
        .save(None, &with_files(event("E"), s.pick(&[&a]), vec![], vec![]))
        .unwrap()
        .event;
    let stored = s.stored(ev.id)[0].1.clone();
    delete(&s.data, &s.att, ev.id, &|l| s.log.line(l)).unwrap();
    assert!(
        !s.att.store().event_dir(ev.id).unwrap().exists(),
        "the empty folder is removed"
    );
    assert!(
        tree(&s.att.store().trash_dir())
            .iter()
            .any(|p| p.ends_with(&stored))
    );
    assert_eq!(
        delete(&s.data, &s.att, ev.id, &|_| {}).unwrap_err().kind,
        ErrorKind::NotFound
    );
}

#[test]
fn hand_edited_stored_names_are_never_turned_into_paths() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let ev = s
        .save(None, &with_files(event("E"), s.pick(&[&a]), vec![], vec![]))
        .unwrap()
        .event;
    // A file next to the data folder that a hostile name would reach.
    let victim = s.root.path().join("calendar.db");
    fs::write(&victim, b"keep me").unwrap();
    s.data
        .with(|c| {
            c.execute(
                "UPDATE attachments SET stored_name = ?1",
                ["0123456789abcdef-..\\..\\calendar.db"],
            )?;
            Ok(())
        })
        .unwrap();
    let aid = ev.attachments[0].id;
    let err = s
        .save(None, &with_files(event("Copy"), vec![], vec![aid], vec![]))
        .unwrap_err();
    assert!(err.message.contains("could not be read"));
    delete(&s.data, &s.att, ev.id, &|l| s.log.line(l)).unwrap();
    assert_eq!(fs::read(&victim).unwrap(), b"keep me");
    assert!(
        s.log.text().contains("failed the check"),
        "{}",
        s.log.text()
    );
}

// ---------- check_event ----------

#[test]
fn check_event_matches_save_and_writes_nothing() {
    let s = Setup::new();
    let sys = TimeZone::get("America/New_York").unwrap();
    let check = |id, input: &EventInput| super::check(&s.data, &s.att, id, input, &sys);

    // 09:00 in Seoul on Dec 1 is 19:00 the evening before in New York.
    let c = check(None, &event("T")).unwrap();
    assert_eq!(
        (
            c.your_start.as_deref(),
            c.your_end.as_deref(),
            c.clears_deleted
        ),
        (Some("2026-11-30T19:00"), Some("2026-11-30T20:00"), 0)
    );
    let mut all_day = event("T");
    all_day.all_day = true;
    all_day.start = "2026-12-01".into();
    all_day.end = "2026-12-02".into();
    assert_eq!(check(None, &all_day).unwrap().your_start, None);

    // The same refusals, with the same messages, as a save.
    let mut bad = event("T");
    bad.end = "2026-12-01T08:00".into();
    let mut no_title = event(" ");
    no_title.calendar_id = 99;
    let mut no_calendar = event("T");
    no_calendar.calendar_id = 99;
    let unknown_token = with_files(event("T"), vec!["nope".into()], vec![], vec![]);
    for input in [&bad, &no_title, &no_calendar, &unknown_token] {
        assert_eq!(
            check(None, input).unwrap_err(),
            s.save(None, input).unwrap_err()
        );
    }
    assert_eq!(
        check(Some(77), &event("T")).unwrap_err().kind,
        ErrorKind::NotFound
    );

    // A series with two deleted occurrences.
    let mut series = event("Weekly");
    series.repeat = Some(crate::data::model::Repeat {
        freq: crate::data::repeat::Freq::Weekly,
        interval: 1,
        weekdays: vec![],
        until: None,
        count: None,
    });
    let ev = s.save(None, &series).unwrap().event;
    for d in ["2026-12-08", "2026-12-15"] {
        s.data.with(|c| db::delete_occurrence(c, ev.id, d)).unwrap();
    }
    let before = s.data.with(|c| db::get_event(c, ev.id)).unwrap();
    let mut retitled = series.clone();
    retitled.title = "Renamed".into();
    assert_eq!(check(Some(ev.id), &retitled).unwrap().clears_deleted, 0);
    let mut moved = series.clone();
    moved.start = "2026-12-01T09:30".into();
    assert_eq!(check(Some(ev.id), &moved).unwrap().clears_deleted, 2);
    let mut rerule = series.clone();
    rerule.repeat.as_mut().unwrap().interval = 2;
    assert_eq!(check(Some(ev.id), &rerule).unwrap().clears_deleted, 2);
    let mut zone = series.clone();
    zone.tz_start = Some("Asia/Tokyo".into());
    assert_eq!(check(Some(ev.id), &zone).unwrap().clears_deleted, 2);
    assert_eq!(check(None, &moved).unwrap().clears_deleted, 0);
    assert_eq!(
        s.data.with(|c| db::get_event(c, ev.id)).unwrap(),
        before,
        "nothing written"
    );
    // And a save agrees with the check.
    let saved = s.save(Some(ev.id), &moved).unwrap();
    assert_eq!(saved.cleared_occurrences, 2);

    // Attachment checks come after the event checks, as in a save.
    let a = s.source("a.txt", b"a");
    let tok = s.pick(&[&a]);
    let with_file = with_files(event("T"), tok.clone(), vec![], vec![]);
    assert!(check(None, &with_file).is_ok());
    assert!(
        s.att.resolve(&tok).is_ok(),
        "checking does not use the token up"
    );
    assert!(
        tree(&s.att.store().attachments_dir()).is_empty(),
        "nothing copied"
    );
}

// ---------- start-up: staging leftovers and the trash cleanup ----------

#[test]
fn staging_leftovers_go_to_the_trash() {
    let s = Setup::new();
    let staging = s.att.store().staging_dir();
    fs::create_dir_all(staging.join("0123456789abcdef")).unwrap();
    fs::write(staging.join("0123456789abcdef").join("x-a.txt"), b"a").unwrap();
    fs::write(staging.join("loose.bin"), b"b").unwrap();
    s.att.store().sweep_staging(&|l| s.log.line(l));
    assert!(tree(&staging).is_empty());
    let trash = tree(&s.att.store().trash_dir());
    assert!(trash.iter().any(|p| p.ends_with("/x-a.txt")), "{trash:?}");
    assert!(trash.iter().any(|p| p.ends_with("/loose.bin")), "{trash:?}");
    for top in trash.iter().filter(|p| !p.contains('/')) {
        assert!(trash_entry_time(top).is_some(), "{top}");
    }
    assert!(s.log.text().contains("moved 2 leftover"));
}

/// A trash entry named as if it had been moved there `age_days` ago, holding `files`.
fn trash_entry(trash: &Path, now: i64, age_days: i64, files: &[&str]) -> PathBuf {
    let entry = trash.join(format!("{}-{}", now - age_days * DAY, random_hex(16)));
    fs::create_dir_all(&entry).unwrap();
    for f in files {
        fs::write(entry.join(f), b"x").unwrap();
    }
    entry
}

#[test]
fn trash_cleanup_removes_only_old_entries_of_its_own() {
    let s = Setup::new();
    let trash = s.att.store().trash_dir();
    let now = 1_800_000_000;
    let old = trash_entry(&trash, now, 31, &["a", "b"]);
    let recent = trash_entry(&trash, now, 29, &["c"]);
    let future = trash_entry(&trash, now, -5, &["d"]);
    let with_subfolder = trash_entry(&trash, now, 40, &["e"]);
    fs::create_dir(with_subfolder.join("sub")).unwrap();
    fs::write(with_subfolder.join("sub").join("deep"), b"x").unwrap();
    for odd in [
        "notes",
        "123-xyz",
        "1-0123456789ABCDEF",
        "00000000000001-0123456789abcdef",
    ] {
        fs::create_dir(trash.join(odd)).unwrap();
        fs::write(trash.join(odd).join("f"), b"x").unwrap();
    }
    fs::write(trash.join("1-0123456789abcdee"), b"a file, not an entry").unwrap();
    // Files elsewhere in the data folder.
    let elsewhere = [
        s.root.path().join("calendar.db"),
        s.att
            .store()
            .attachments_dir()
            .join("1")
            .join("0123456789abcdef-a"),
        s.att.store().staging_dir().join("x"),
    ];
    for f in &elsewhere {
        fs::create_dir_all(f.parent().unwrap()).unwrap();
        fs::write(f, b"keep").unwrap();
    }

    let removed = s.att.store().clean_trash(now, &|l| s.log.line(l));
    assert_eq!(removed, 1);
    assert!(!old.exists());
    assert!(recent.join("c").exists() && future.join("d").exists());
    // Not recursive: the entry with a folder inside keeps the folder and the entry; its plain file is deleted.
    assert!(with_subfolder.join("sub").join("deep").exists());
    for odd in [
        "notes",
        "123-xyz",
        "1-0123456789ABCDEF",
        "00000000000001-0123456789abcdef",
    ] {
        assert!(trash.join(odd).join("f").exists(), "{odd}");
    }
    assert!(trash.join("1-0123456789abcdee").exists());
    for f in &elsewhere {
        assert_eq!(fs::read(f).unwrap(), b"keep");
    }
    assert!(s.log.text().contains("cleared 1 trash entry"));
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
    assert!(!is_real_dir(link), "a junction is not a real folder");
}

#[cfg(windows)]
#[test]
fn trash_cleanup_never_follows_junctions_or_links() {
    let s = Setup::new();
    let trash = s.att.store().trash_dir();
    let now = 1_800_000_000;
    fs::create_dir_all(&trash).unwrap();
    let outside = s.outside.path().join("precious");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("thesis.docx"), b"precious").unwrap();

    // 1. An old-looking entry that is a junction to a folder outside.
    let as_entry = trash.join(format!("{}-{}", now - 90 * DAY, random_hex(16)));
    junction(&as_entry, &outside);
    // 2. A junction inside an old entry.
    let old = trash_entry(&trash, now, 60, &["mine"]);
    let inner = old.join("link");
    junction(&inner, &outside);
    // 3. A file symbolic link inside an old entry (needs Developer Mode or admin; skipped when not allowed).
    let old2 = trash_entry(&trash, now, 60, &[]);
    let file_link = old2.join("file-link");
    let made_link =
        std::os::windows::fs::symlink_file(outside.join("thesis.docx"), &file_link).is_ok();

    s.att.store().clean_trash(now, &|l| s.log.line(l));
    assert_eq!(fs::read(outside.join("thesis.docx")).unwrap(), b"precious");
    assert!(
        fs::symlink_metadata(&as_entry).is_ok(),
        "the junction entry is left alone"
    );
    assert!(!old.join("mine").exists(), "its own plain file is deleted");
    assert!(
        fs::symlink_metadata(&inner).is_ok(),
        "the inner junction is left"
    );
    assert!(old.exists(), "an entry that still holds something stays");
    if made_link {
        assert!(
            fs::symlink_metadata(&file_link).is_ok(),
            "the file link is left"
        );
        assert!(old2.exists());
    }
    // Junctions are removed by hand before the temp folders go (never through them).
    fs::remove_dir(&as_entry).unwrap();
    fs::remove_dir(&inner).unwrap();
    if made_link {
        fs::remove_file(&file_link).unwrap();
    }
    assert_eq!(fs::read(outside.join("thesis.docx")).unwrap(), b"precious");
}

#[cfg(windows)]
#[test]
fn a_trash_folder_that_is_a_junction_is_not_cleaned() {
    let s = Setup::new();
    let now = 1_800_000_000;
    let elsewhere = s.outside.path().join("elsewhere");
    let old = trash_entry(&elsewhere, now, 90, &["victim"]);
    junction(&s.att.store().trash_dir(), &elsewhere);
    assert_eq!(s.att.store().clean_trash(now, &|l| s.log.line(l)), 0);
    assert!(old.join("victim").exists());
    assert!(s.log.text().contains("not a real folder"));
    // Removing files to a trash that is a junction is refused too.
    let a = s.source("a.txt", b"a");
    let ev = s
        .save(None, &with_files(event("E"), s.pick(&[&a]), vec![], vec![]))
        .unwrap()
        .event;
    let before = tree(&elsewhere);
    delete(&s.data, &s.att, ev.id, &|l| s.log.line(l)).unwrap();
    assert_eq!(
        tree(&elsewhere),
        before,
        "nothing was moved through the junction"
    );
    fs::remove_dir(s.att.store().trash_dir()).unwrap();
    assert!(old.join("victim").exists());
}

#[cfg(windows)]
#[test]
fn junctions_in_staging_and_event_folders_are_left_alone() {
    let s = Setup::new();
    let outside = s.outside.path().join("o");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("keep"), b"k").unwrap();
    let staging = s.att.store().staging_dir();
    fs::create_dir_all(&staging).unwrap();
    junction(&staging.join("0123456789abcdef"), &outside);
    s.att.store().sweep_staging(&|l| s.log.line(l));
    assert!(fs::symlink_metadata(staging.join("0123456789abcdef")).is_ok());
    assert!(outside.join("keep").exists());
    assert!(s.log.text().contains("left 1 unexpected"));

    // An event folder that is a junction: files are neither placed into it nor moved out of it.
    fs::create_dir_all(s.att.store().attachments_dir()).unwrap();
    junction(&s.att.store().event_dir(1).unwrap(), &outside);
    let a = s.source("a.txt", b"a");
    let err = s
        .save(None, &with_files(event("E"), s.pick(&[&a]), vec![], vec![]))
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Internal);
    assert_eq!(tree(&outside), BTreeSet::from(["keep".to_owned()]));
    fs::remove_dir(staging.join("0123456789abcdef")).unwrap();
    fs::remove_dir(s.att.store().event_dir(1).unwrap()).unwrap();
}

// ---------- audit fixes: journal, handle-based deletes, format characters, pick limit ----------

fn replay(s: &Setup) {
    s.data
        .with(|c| {
            s.att.store().replay_journal(c, &|l| s.log.line(l));
            Ok(())
        })
        .unwrap();
}

fn journal(s: &Setup) -> Vec<(i64, String)> {
    s.att.store().journal_read().unwrap().entries
}

#[test]
fn a_failed_move_to_trash_is_journalled_and_finished_at_start() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let b = s.source("b.txt", b"b");
    let ev = s
        .save(
            None,
            &with_files(event("E"), s.pick(&[&a, &b]), vec![], vec![]),
        )
        .unwrap()
        .event;
    let rows = s.stored(ev.id);
    // The trash cannot be created (a file is in the way), as if the move failed.
    fs::write(s.att.store().trash_dir(), b"in the way").unwrap();
    s.save(
        Some(ev.id),
        &with_files(event("E"), vec![], vec![], vec![ev.attachments[0].id]),
    )
    .unwrap();
    assert_eq!(journal(&s), [(ev.id, rows[0].1.clone())]);
    delete(&s.data, &s.att, ev.id, &|l| s.log.line(l)).unwrap();
    let pending = journal(&s);
    assert_eq!(pending.len(), 2, "{pending:?}");
    let dir = s.att.store().event_dir(ev.id).unwrap();
    assert!(dir.join(&rows[0].1).exists() && dir.join(&rows[1].1).exists());

    // Next start: the trash works again and the journalled files reach it.
    fs::remove_file(s.att.store().trash_dir()).unwrap();
    replay(&s);
    assert!(journal(&s).is_empty());
    assert!(!s.att.store().journal_path().exists());
    assert!(
        !dir.exists(),
        "the empty folder of the deleted event is removed"
    );
    let trash = tree(&s.att.store().trash_dir());
    for (_, stored, _) in &rows {
        assert!(
            trash.iter().any(|p| p.ends_with(stored.as_str())),
            "{trash:?}"
        );
    }
}

#[test]
fn a_crash_after_the_commit_is_finished_at_start() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let b = s.source("b.txt", b"b");
    let ev = s
        .save(
            None,
            &with_files(event("E"), s.pick(&[&a, &b]), vec![], vec![]),
        )
        .unwrap()
        .event;
    let rows = s.stored(ev.id);
    // Journalled and committed, then the process ended before the move.
    s.att
        .store()
        .journal_add(ev.id, std::slice::from_ref(&rows[0].1))
        .unwrap();
    s.data
        .with(|c| {
            c.execute(
                "DELETE FROM attachments WHERE stored_name = ?1",
                [&rows[0].1],
            )?;
            Ok(())
        })
        .unwrap();
    replay(&s);
    let dir = s.att.store().event_dir(ev.id).unwrap();
    assert!(!dir.join(&rows[0].1).exists());
    assert!(dir.join(&rows[1].1).exists(), "a file with a row stays");
    assert!(journal(&s).is_empty());
}

#[test]
fn a_rolled_back_change_in_the_journal_is_harmless() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let ev = s
        .save(None, &with_files(event("E"), s.pick(&[&a]), vec![], vec![]))
        .unwrap()
        .event;
    let stored = s.stored(ev.id)[0].1.clone();
    // Journalled but the transaction rolled back: the row still references the file.
    s.att
        .store()
        .journal_add(ev.id, std::slice::from_ref(&stored))
        .unwrap();
    // An orphan (e.g. after a database restore) that was never journalled.
    let orphan = s.att.store().attachments_dir().join("5");
    fs::create_dir_all(&orphan).unwrap();
    let orphan_file = orphan.join(stored_name_for("old.txt", 20));
    fs::write(&orphan_file, b"old").unwrap();
    replay(&s);
    assert!(s.att.store().file_path(ev.id, &stored).unwrap().exists());
    assert!(orphan_file.exists());
    assert!(journal(&s).is_empty());
}

#[test]
fn a_hostile_journal_is_never_turned_into_paths() {
    let s = Setup::new();
    let victim = s.root.path().join("calendar.db");
    fs::write(&victim, b"keep me").unwrap();
    let elsewhere = s.att.store().attachments_dir().join("1");
    fs::create_dir_all(&elsewhere).unwrap();
    let kept = elsewhere.join("0123456789abcdef-x.txt");
    fs::write(&kept, b"x").unwrap();
    fs::write(
        s.att.store().journal_path(),
        "1\t..\\..\\calendar.db\n-3\t0123456789abcdef-x.txt\n0\t0123456789abcdef-x.txt\nabc\n\
         1\t0123456789abcdef-x.txt\\..\\..\\..\\calendar.db\n99999999999999999999\t0123456789abcdef-x.txt\n",
    )
    .unwrap();
    replay(&s);
    assert_eq!(fs::read(&victim).unwrap(), b"keep me");
    assert!(kept.exists());
    assert!(journal(&s).is_empty());
    assert!(
        s.log.text().contains("6 line(s) of the attachment journal"),
        "{}",
        s.log.text()
    );
}

#[test]
fn a_rollback_that_cannot_move_a_file_back_journals_it() {
    let s = Setup::with(|st| {
        st.fail_place_at = Some(1);
        st.fail_rollback = true;
    });
    let a = s.source("a.txt", b"a");
    let b = s.source("b.txt", b"b");
    let err = s
        .save(
            None,
            &with_files(event("E"), s.pick(&[&a, &b]), vec![], vec![]),
        )
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Internal);
    assert_eq!(s.count("SELECT count(*) FROM attachments"), 0);
    let pending = journal(&s);
    assert_eq!(pending.len(), 1);
    assert!(
        s.log.text().contains("1 file(s) could not be moved back"),
        "{}",
        s.log.text()
    );
    assert!(!s.log.text().contains("a.txt"), "no names in the log");
    let stuck = s
        .att
        .store()
        .file_path(pending[0].0, &pending[0].1)
        .unwrap();
    assert!(stuck.exists());
    replay(&s);
    assert!(!stuck.exists());
    assert!(
        tree(&s.att.store().trash_dir())
            .iter()
            .any(|p| p.ends_with(&pending[0].1))
    );
}

#[test]
fn bidi_and_invisible_characters_are_removed_from_names() {
    let evil = "invoice\u{202E}fdp.exe";
    assert_eq!(clean_rest(evil, MAX_STORED_REST), "invoicefdp.exe");
    assert_eq!(
        display_name(&PathBuf::from("C:\\x").join(evil)),
        "invoicefdp.exe"
    );
    for c in [
        '\u{200B}', '\u{200F}', '\u{2066}', '\u{2069}', '\u{FEFF}', '\u{202A}', '\u{061C}',
    ] {
        let name = format!("a{c}b.txt");
        assert_eq!(clean_rest(&name, MAX_STORED_REST), "ab.txt", "{:?}", c);
        assert_eq!(display_name(&PathBuf::from("C:\\x").join(&name)), "ab.txt");
        assert!(!valid_stored_name(&format!("0123456789abcdef-{name}")));
    }
    assert_eq!(clean_rest("\u{200B}\u{202E}", MAX_STORED_REST), "file");
    assert_eq!(display_name(Path::new("C:\\x\\\u{FEFF}")), "file");
}

#[test]
fn one_pick_returns_at_most_twenty_files() {
    let s = Setup::new();
    let files: Vec<PathBuf> = (0..23)
        .map(|i| s.source(&format!("f{i}.txt"), b"x"))
        .collect();
    let picked = s.att.register(files);
    assert_eq!(picked.files.len(), 20);
    assert_eq!(picked.skipped.len(), 3);
    assert_eq!(picked.skipped[0].name, "f20.txt");
    assert!(
        picked
            .skipped
            .iter()
            .all(|k| k.reason == "At most 20 files can be attached at once.")
    );
}

#[cfg(windows)]
#[test]
fn a_delete_through_a_swapped_folder_is_refused() {
    let s = Setup::new();
    let trash = s.att.store().trash_dir();
    let real = trash.join("e");
    fs::create_dir_all(&real).unwrap();
    fs::write(real.join("mine"), b"m").unwrap();
    let outside = s.outside.path().join("precious");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("thesis.docx"), b"precious").unwrap();
    let swapped = trash.join("j");
    junction(&swapped, &outside);

    let entry = nofollow::Item::open(&real).unwrap();
    let expected = entry.final_path().unwrap();
    // The same name check passes, but the path really leads outside: the handle shows it and nothing is deleted.
    assert!(nofollow::remove_file_in(&expected, &swapped.join("thesis.docx")).is_err());
    assert_eq!(fs::read(outside.join("thesis.docx")).unwrap(), b"precious");
    // A junction opened as an item is seen as one, not followed.
    let j = nofollow::Item::open(&swapped).unwrap();
    assert!(j.is_reparse().unwrap());
    drop(j);
    // A plain file in the expected folder is deleted through its handle.
    nofollow::remove_file_in(&expected, &real.join("mine")).unwrap();
    assert!(!real.join("mine").exists());
    drop(entry);
    fs::remove_dir(&swapped).unwrap();
}

// ---------- audit fixes 2: journal read errors and the cap, handle-based moves, more invisible characters ----------

#[test]
fn an_unreadable_journal_is_never_overwritten() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let ev = s
        .save(None, &with_files(event("E"), s.pick(&[&a]), vec![], vec![]))
        .unwrap()
        .event;
    // Something that cannot be read as a file is where the journal should be.
    let journal = s.att.store().journal_path();
    fs::create_dir(&journal).unwrap();
    fs::write(journal.join("marker"), b"m").unwrap();
    assert!(s.att.store().journal_read().is_err());
    assert!(
        s.att
            .store()
            .journal_add(ev.id, &[s.stored(ev.id)[0].1.clone()])
            .is_err()
    );
    // A save that removes, and a delete, fail cleanly: nothing changes.
    let err = s
        .save(
            Some(ev.id),
            &with_files(event("E"), vec![], vec![], vec![ev.attachments[0].id]),
        )
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Internal);
    assert_eq!(s.stored(ev.id).len(), 1);
    assert!(delete(&s.data, &s.att, ev.id, &|_| {}).is_err());
    assert!(s.data.with(|c| db::get_event(c, ev.id)).is_ok());
    s.att
        .store()
        .journal_remove(ev.id, &["0123456789abcdef-a.txt".into()]);
    replay(&s);
    assert!(journal.join("marker").exists(), "left alone");
    fs::remove_file(journal.join("marker")).unwrap();
    fs::remove_dir(&journal).unwrap();
}

#[test]
fn invalid_utf8_in_the_journal_loses_only_that_line() {
    let s = Setup::new();
    let (n1, n2) = ("0123456789abcdef-a.txt", "0123456789abcdef-b.txt");
    let mut bytes = format!("1\t{n1}\n").into_bytes();
    bytes.extend_from_slice(b"2\t0123456789abcdef-\xff\xfe.txt\n");
    bytes.extend_from_slice(format!("3\t{n2}\n").as_bytes());
    fs::write(s.att.store().journal_path(), &bytes).unwrap();
    let j = s.att.store().journal_read().unwrap();
    assert_eq!(j.entries, [(1, n1.to_owned()), (3, n2.to_owned())]);
    assert_eq!((j.bad.len(), j.truncated), (1, false));
}

#[test]
fn a_journal_over_the_cap_is_never_rewritten() {
    let s = Setup::new();
    let path = s.att.store().journal_path();
    let mut text = String::new();
    while text.len() <= MAX_JOURNAL_BYTES as usize {
        text.push_str(&format!("1\t{}\n", stored_name_for("x.txt", 20)));
    }
    fs::write(&path, &text).unwrap();
    let j = s.att.store().journal_read().unwrap();
    assert!(j.truncated);
    assert!(
        s.att
            .store()
            .journal_add(2, &["0123456789abcdef-a.txt".into()])
            .is_err()
    );
    s.att.store().journal_remove(1, &[j.entries[0].1.clone()]);
    replay(&s);
    assert_eq!(fs::read_to_string(&path).unwrap(), text, "unchanged");
}

#[test]
fn more_invisible_characters_are_removed() {
    for c in [
        '\u{034F}',
        '\u{115F}',
        '\u{1160}',
        '\u{3164}',
        '\u{FE00}',
        '\u{FE0F}',
        '\u{E0000}',
        '\u{E0041}',
        '\u{E007F}',
    ] {
        let name = format!("a{c}b.txt");
        assert_eq!(clean_rest(&name, MAX_STORED_REST), "ab.txt", "{:?}", c);
        assert_eq!(display_name(&PathBuf::from("C:\\x").join(&name)), "ab.txt");
    }
}

#[cfg(windows)]
#[test]
fn a_move_into_the_trash_through_a_swapped_folder_is_refused() {
    let s = Setup::new();
    let base = s.root.path().join("from");
    fs::create_dir(&base).unwrap();
    fs::write(base.join("thesis.docx"), b"mine").unwrap();
    let dest_path = s.root.path().join("to");
    fs::create_dir(&dest_path).unwrap();
    let outside = s.outside.path().join("precious");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("thesis.docx"), b"precious").unwrap();

    let from = nofollow::Dir::open(&base).unwrap();
    let to = nofollow::Dir::open_pinned(&dest_path).unwrap();
    // A pinned destination cannot be renamed (or swapped) while it is held.
    assert!(fs::rename(&dest_path, s.root.path().join("to-moved")).is_err());
    // After the folder was checked, it is swapped for a junction to a folder outside.
    fs::rename(&base, s.root.path().join("from-moved")).unwrap();
    junction(&base, &outside);
    let name = std::ffi::OsStr::new("thesis.docx");
    assert!(nofollow::move_into(&from, name, false, &to, name).is_err());
    assert_eq!(fs::read(outside.join("thesis.docx")).unwrap(), b"precious");
    assert!(!dest_path.join("thesis.docx").exists());
    drop(from);
    fs::remove_dir(&base).unwrap();

    // The real folder works, and an existing file at the destination is never replaced.
    let real = nofollow::Dir::open(&s.root.path().join("from-moved")).unwrap();
    fs::write(dest_path.join("taken"), b"taken").unwrap();
    assert!(nofollow::move_into(&real, name, false, &to, std::ffi::OsStr::new("taken")).is_err());
    assert_eq!(fs::read(dest_path.join("taken")).unwrap(), b"taken");
    nofollow::move_into(&real, name, false, &to, name).unwrap();
    assert_eq!(fs::read(dest_path.join("thesis.docx")).unwrap(), b"mine");
    // A folder moves too (staging leftovers become trash entries).
    let sub = s.root.path().join("from-moved").join("sub");
    fs::create_dir(&sub).unwrap();
    let sub_name = std::ffi::OsStr::new("sub");
    assert!(
        nofollow::move_into(&real, sub_name, false, &to, sub_name).is_err(),
        "kind checked"
    );
    nofollow::move_into(&real, sub_name, true, &to, sub_name).unwrap();
    assert!(is_real_dir(&dest_path.join("sub")));
}

// ---------- files that cannot be read: the error names them ----------

const COPY_ONE: &str = "The attached file “Sample agenda.txt” is missing from the app's folder or could not be read, \
                        so nothing was saved. Remove it from this copy and save again.";
const PICK_ONE: &str = "The file “b.txt” could not be read: it may have been moved, deleted or opened by another app, \
                        so nothing was saved. Attach it again.";

fn check_utc(s: &Setup, id: Option<i64>, input: &EventInput) -> Result<EventCheck> {
    super::check(&s.data, &s.att, id, input, &TimeZone::UTC)
}

/// Saves an event with a file for each name and returns it.
fn event_with(s: &Setup, title: &str, names: &[&str]) -> Event {
    let paths: Vec<PathBuf> = names.iter().map(|n| s.source(n, n.as_bytes())).collect();
    let refs: Vec<&Path> = paths.iter().map(PathBuf::as_path).collect();
    s.save(
        None,
        &with_files(event(title), s.pick(&refs), vec![], vec![]),
    )
    .unwrap()
    .event
}

/// Removes the stored files of `ev`'s attachments at `indexes` from the app's folder.
fn lose_files(s: &Setup, ev: &Event, indexes: &[usize]) {
    let rows = s.stored(ev.id);
    for &i in indexes {
        fs::remove_file(s.att.store().file_path(ev.id, &rows[i].1).unwrap()).unwrap();
    }
}

#[test]
fn a_duplicate_whose_file_is_missing_names_it_and_saves_nothing() {
    let s = Setup::new();
    let ev = event_with(&s, "Weekly sync", &["Sample agenda.txt", "notes.txt"]);
    lose_files(&s, &ev, &[0]);
    let ids: Vec<i64> = ev.attachments.iter().map(|a| a.id).collect();
    let input = with_files(event("Weekly sync (copy)"), vec![], ids.clone(), vec![]);
    let before = tree(s.root.path());

    // The page checks right before saving: the check already names the file.
    assert_eq!(
        check_utc(&s, None, &input).unwrap_err(),
        DataError::invalid(COPY_ONE)
    );
    let err = s.save(None, &input).unwrap_err();
    assert_eq!(err, DataError::invalid(COPY_ONE));
    assert_eq!(s.count("SELECT count(*) FROM events"), 1);
    assert_eq!(s.count("SELECT count(*) FROM attachments"), 2);
    assert_eq!(tree(s.root.path()), before, "nothing copied or left behind");
    assert!(
        !s.log.text().contains("Sample agenda"),
        "no names in the log"
    );

    // Removed from the copy, the same duplicate saves.
    let copy = s
        .save(
            None,
            &with_files(event("Weekly sync (copy)"), vec![], vec![ids[1]], vec![]),
        )
        .unwrap()
        .event;
    assert_eq!(copy.attachments[0].file_name, "notes.txt");
}

#[test]
fn several_missing_files_of_a_duplicate_are_all_named_up_to_a_cap() {
    let s = Setup::new();
    let two = event_with(&s, "Two", &["a.txt", "b.txt"]);
    lose_files(&s, &two, &[0, 1]);
    let ids: Vec<i64> = two.attachments.iter().map(|a| a.id).collect();
    let input = with_files(event("Two (copy)"), vec![], ids, vec![]);
    let two_msg = "The attached files “a.txt” and “b.txt” are missing from the app's folder or could not be \
                   read, so nothing was saved. Remove them from this copy and save again.";
    assert_eq!(check_utc(&s, None, &input).unwrap_err().message, two_msg);
    assert_eq!(s.save(None, &input).unwrap_err().message, two_msg);

    let five = event_with(
        &s,
        "Five",
        &["f1.txt", "f2.txt", "f3.txt", "f4.txt", "f5.txt"],
    );
    lose_files(&s, &five, &[0, 1, 2, 3, 4]);
    let ids: Vec<i64> = five.attachments.iter().map(|a| a.id).collect();
    let err = s
        .save(None, &with_files(event("Five (copy)"), vec![], ids, vec![]))
        .unwrap_err();
    assert_eq!(
        err,
        DataError::invalid(
            "The attached files “f1.txt”, “f2.txt”, “f3.txt” and 2 more are missing from the app's folder or \
             could not be read, so nothing was saved. Remove them from this copy and save again."
        )
    );
    assert_eq!(s.count("SELECT count(*) FROM events"), 2);
}

#[test]
fn a_chosen_file_that_vanished_is_named_by_the_check_and_the_save() {
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let b = s.source("b.txt", b"b");
    let c = s.source("c.txt", b"c");
    let tokens = s.pick(&[&a, &b, &c]);
    fs::remove_file(&b).unwrap();
    let input = with_files(event("Trip"), tokens, vec![], vec![]);
    assert_eq!(
        check_utc(&s, None, &input).unwrap_err(),
        DataError::invalid(PICK_ONE)
    );
    assert_eq!(
        s.save(None, &input).unwrap_err(),
        DataError::invalid(PICK_ONE)
    );
    assert_eq!(s.count("SELECT count(*) FROM events"), 0);
    assert!(staging_is_empty(&s));

    fs::remove_file(&c).unwrap();
    let both = "The files “b.txt” and “c.txt” could not be read: they may have been moved, deleted or opened by \
                another app, so nothing was saved. Attach them again.";
    assert_eq!(check_utc(&s, None, &input).unwrap_err().message, both);
    assert_eq!(s.save(None, &input).unwrap_err().message, both);
    assert!(!s.log.text().contains("b.txt"), "no names in the log");
}

#[test]
fn missing_copies_and_vanished_chosen_files_are_both_named() {
    let s = Setup::new();
    let ev = event_with(&s, "Weekly sync", &["Sample agenda.txt"]);
    lose_files(&s, &ev, &[0]);
    let b = s.source("b.txt", b"b");
    let tokens = s.pick(&[&b]);
    fs::remove_file(&b).unwrap();
    let input = with_files(
        event("Weekly sync (copy)"),
        tokens,
        vec![ev.attachments[0].id],
        vec![],
    );
    let expected = format!("{COPY_ONE} {PICK_ONE}");
    assert_eq!(check_utc(&s, None, &input).unwrap_err().message, expected);
    assert_eq!(s.save(None, &input).unwrap_err().message, expected);
}

#[cfg(windows)]
#[test]
fn a_chosen_file_held_open_by_another_app_is_named() {
    use std::os::windows::fs::OpenOptionsExt;
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let b = s.source("b.txt", b"b");
    let input = with_files(event("Trip"), s.pick(&[&a, &b]), vec![], vec![]);
    // Another app opens the file without sharing it.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&b)
        .unwrap();
    assert_eq!(check_utc(&s, None, &input).unwrap_err().message, PICK_ONE);
    assert_eq!(s.save(None, &input).unwrap_err().message, PICK_ONE);
    assert_eq!(s.count("SELECT count(*) FROM events"), 0);
    drop(held);
    assert_eq!(s.save(None, &input).unwrap().event.attachments.len(), 2);
}

#[test]
fn a_file_that_goes_away_while_staging_is_named() {
    // Between the check and the copy: the staging itself names the file and keeps nothing.
    let s = Setup::new();
    let a = s.source("a.txt", b"a");
    let gone = s.outside.path().join("b.txt");
    let picked = |path: &Path, name: &str| Source {
        path: Some(path.to_path_buf()),
        file_name: name.into(),
        kind: SourceKind::Picked,
    };
    let err = s
        .att
        .store()
        .stage(&[picked(&a, "a.txt"), picked(&gone, "b.txt")])
        .err()
        .unwrap();
    assert_eq!(err, DataError::invalid(PICK_ONE));
    assert!(staging_is_empty(&s));
    let copied = Source {
        path: None,
        file_name: "Sample agenda.txt".into(),
        kind: SourceKind::Copied,
    };
    let err = s.att.store().stage(&[copied]).err().unwrap();
    assert_eq!(err, DataError::invalid(COPY_ONE));
    assert!(staging_is_empty(&s));
}

// ---------- the "from the internet" mark (Zone.Identifier) ----------

#[cfg(windows)]
const MARK: &[u8] = b"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.invalid/report.pdf\r\n";

#[cfg(windows)]
fn mark_of(path: &Path) -> Option<Vec<u8>> {
    fs::read(zone_stream(path)).ok()
}

#[cfg(windows)]
fn stored_path(s: &Setup, event_id: i64, index: usize) -> PathBuf {
    s.att
        .store()
        .file_path(event_id, &s.stored(event_id)[index].1)
        .unwrap()
}

/// Found by name in any trash entry.
#[cfg(windows)]
fn in_trash(s: &Setup, stored_name: &str) -> PathBuf {
    let trash = s.att.store().trash_dir();
    fs::read_dir(&trash)
        .unwrap()
        .flatten()
        .map(|e| e.path().join(stored_name))
        .find(|p| p.is_file())
        .expect("the file is in the trash")
}

#[cfg(windows)]
#[test]
fn attaching_keeps_the_mark_of_the_web() {
    let s = Setup::new();
    let a = s.source("report.pdf", b"pdf bytes");
    fs::write(zone_stream(&a), MARK).unwrap();
    let plain = s.source("plain.txt", b"local");
    let ev = s
        .save(
            None,
            &with_files(event("Marked"), s.pick(&[&a, &plain]), vec![], vec![]),
        )
        .unwrap()
        .event;
    let stored = stored_path(&s, ev.id, 0);
    assert_eq!(fs::read(&stored).unwrap(), b"pdf bytes");
    assert_eq!(
        mark_of(&stored).as_deref(),
        Some(MARK),
        "the copy keeps Zone.Identifier"
    );
    // A file without a mark gets none (and is not refused).
    assert_eq!(mark_of(&stored_path(&s, ev.id, 1)), None);
    assert!(staging_is_empty(&s));

    // Duplicate: the copy of a stored file keeps its mark too.
    let copy = s
        .save(
            None,
            &with_files(
                event("Marked (copy)"),
                vec![],
                vec![ev.attachments[0].id, ev.attachments[1].id],
                vec![],
            ),
        )
        .unwrap()
        .event;
    let copied = stored_path(&s, copy.id, 0);
    assert_ne!(copied, stored);
    assert_eq!(mark_of(&copied).as_deref(), Some(MARK));
    assert_eq!(mark_of(&stored_path(&s, copy.id, 1)), None);

    // Removed: the file in the trash still has it (a rename keeps the stream).
    let name = s.stored(copy.id)[0].1.clone();
    s.save(
        Some(copy.id),
        &with_files(
            event("Marked (copy)"),
            vec![],
            vec![],
            vec![copy.attachments[0].id],
        ),
    )
    .unwrap();
    assert_eq!(mark_of(&in_trash(&s, &name)).as_deref(), Some(MARK));
    // So does a deleted event's file.
    let name = s.stored(ev.id)[0].1.clone();
    delete(&s.data, &s.att, ev.id, &|l| s.log.line(l)).unwrap();
    assert_eq!(mark_of(&in_trash(&s, &name)).as_deref(), Some(MARK));
    assert!(!s.log.text().contains("report.pdf"), "no names in the log");
}

#[cfg(windows)]
#[test]
fn only_the_mark_is_copied_and_a_large_one_becomes_a_plain_internet_mark() {
    let s = Setup::new();
    let other = s.source("other.txt", b"x");
    fs::write(format!("{}:hidden", other.display()), b"not copied").unwrap();
    let big = s.source("big.txt", b"y");
    let huge = vec![b'a'; usize::try_from(MAX_MARK_BYTES).unwrap() + 1];
    fs::write(zone_stream(&big), &huge).unwrap();
    let exact = s.source("exact.txt", b"z");
    let at_cap = vec![b'b'; usize::try_from(MAX_MARK_BYTES).unwrap()];
    fs::write(zone_stream(&exact), &at_cap).unwrap();
    let ev = s
        .save(
            None,
            &with_files(
                event("Streams"),
                s.pick(&[&other, &big, &exact]),
                vec![],
                vec![],
            ),
        )
        .unwrap()
        .event;
    let first = stored_path(&s, ev.id, 0);
    assert!(fs::read(format!("{}:hidden", first.display())).is_err());
    assert_eq!(mark_of(&first), None);
    assert_eq!(
        mark_of(&stored_path(&s, ev.id, 1)).as_deref(),
        Some(INTERNET_MARK)
    );
    assert_eq!(mark_of(&stored_path(&s, ev.id, 2)), Some(at_cap));
}

#[cfg(windows)]
#[test]
fn a_mark_that_cannot_be_kept_saves_nothing_and_names_the_file() {
    let s = Setup::with(|st| st.fail_mark = true);
    let a = s.source("report.pdf", b"pdf bytes");
    fs::write(zone_stream(&a), MARK).unwrap();
    let plain = s.source("plain.txt", b"local");
    let tokens = s.pick(&[&plain, &a]);
    let err = s
        .save(
            None,
            &with_files(event("Marked"), tokens.clone(), vec![], vec![]),
        )
        .unwrap_err();
    assert_eq!(
        err,
        DataError::invalid(
            "The file \u{201C}report.pdf\u{201D} came from the internet, and the app's folder cannot keep Windows' \
             \"from the internet\" mark on it, so nothing was saved."
        )
    );
    assert_eq!(s.count("SELECT count(*) FROM events"), 0);
    assert!(staging_is_empty(&s));
    assert!(!s.log.text().contains("report.pdf"), "no names in the log");
    // Files without a mark are never refused for it.
    let ok = s
        .save(
            None,
            &with_files(event("Plain"), vec![tokens[0].clone()], vec![], vec![]),
        )
        .unwrap();
    assert_eq!(ok.event.attachments.len(), 1);
}

#[test]
fn only_not_found_and_no_streams_mean_no_mark() {
    for code in [2, 3, 87, 123] {
        assert!(means_no_mark(&io::Error::from_raw_os_error(code)), "{code}");
    }
    // Access denied, sharing violation, a drive not ready, a lock, anything else: the plain mark is written.
    for code in [1, 5, 21, 32, 33, 1117] {
        assert!(
            !means_no_mark(&io::Error::from_raw_os_error(code)),
            "{code}"
        );
    }
    assert!(!means_no_mark(&io::Error::other("unknown")));
}

#[cfg(windows)]
#[test]
fn a_mark_that_cannot_be_read_becomes_a_plain_internet_mark() {
    use std::os::windows::fs::OpenOptionsExt;
    let s = Setup::new();
    let a = s.source("report.pdf", b"pdf bytes");
    fs::write(zone_stream(&a), MARK).unwrap();
    // Another app holds the mark stream without sharing it.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(zone_stream(&a))
        .unwrap();
    let ev = s
        .save(
            None,
            &with_files(event("Marked"), s.pick(&[&a]), vec![], vec![]),
        )
        .unwrap()
        .event;
    drop(held);
    assert_eq!(
        mark_of(&stored_path(&s, ev.id, 0)).as_deref(),
        Some(INTERNET_MARK)
    );
}
