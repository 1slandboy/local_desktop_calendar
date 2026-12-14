use super::*;

fn open(event_id: i64, stored_name: &str) -> Request {
    Request::Open {
        event_id,
        stored_name: stored_name.into(),
        owner: 0,
    }
}

#[test]
fn requests_are_one_line_of_camel_case_json() {
    assert_eq!(
        to_line(&Request::Pick { owner: 42 }),
        b"{\"kind\":\"pick\",\"owner\":42}\n"
    );
    assert_eq!(
        to_line(&open(7, "0123456789abcdef-a.pdf")),
        b"{\"kind\":\"open\",\"eventId\":7,\"storedName\":\"0123456789abcdef-a.pdf\",\"owner\":0}\n"
    );
    let show = Request::Show {
        event_id: 7,
        stored_name: "0123456789abcdef-a.pdf".into(),
        owner: 9,
    };
    assert_eq!(parse_request(&to_line(&show)[..]).as_ref(), Some(&show));
}

#[test]
fn unknown_fields_wrong_kinds_and_wrong_types_are_refused() {
    for bad in [
        // a path where none belongs
        r#"{"kind":"open","eventId":7,"storedName":"0123456789abcdef-a.pdf","path":"C:\\Windows\\notepad.exe"}"#,
        r#"{"kind":"pick","owner":1,"folder":"C:\\"}"#,
        r#"{"kind":"run","path":"C:\\Windows\\notepad.exe"}"#,
        r#"{"kind":"Open","eventId":7,"storedName":"x"}"#,
        r#"{"eventId":7,"storedName":"x"}"#,
        r#"{"kind":"open","eventId":"7","storedName":"x"}"#,
        r#"{"kind":"open","eventId":7}"#,
        r#"{"kind":"open","event_id":7,"stored_name":"x"}"#,
        r#"{"kind":"pick"}"#,
        r#"{"kind":"pick","owner":1.5}"#,
        r#"["open",7,"x"]"#,
        r#""pick""#,
        "not json",
        "",
    ] {
        assert_eq!(parse_request(bad.as_bytes()), None, "{bad}");
    }
}

#[test]
fn replies_must_fit_the_request_and_have_no_unknown_fields() {
    let pick = Request::Pick { owner: 0 };
    let show = Request::Show {
        event_id: 1,
        stored_name: "0123456789abcdef-a.pdf".into(),
        owner: 9,
    };
    let picked = Reply::Picked {
        paths: vec![WirePath::Text(r"C:\a.txt".into())],
    };
    assert_eq!(
        parse_reply(&to_line(&picked)[..], &pick),
        Some(picked.clone())
    );
    assert_eq!(parse_reply(&to_line(&picked)[..], &show), None);
    assert_eq!(parse_reply(&to_line(&Reply::Done {})[..], &pick), None);
    assert_eq!(
        parse_reply(&to_line(&Reply::Done {})[..], &show),
        Some(Reply::Done {})
    );
    let failed = Reply::failed(Failure::Launch { code: 1155 });
    assert_eq!(
        String::from_utf8(to_line(&failed)).unwrap(),
        "{\"reply\":\"failed\",\"failure\":{\"why\":\"launch\",\"code\":1155}}\n"
    );
    assert_eq!(parse_reply(&to_line(&failed)[..], &pick), Some(failed));
    for bad in [
        r#"{"reply":"done","extra":1}"#,
        r#"{"reply":"failed","failure":{"why":"busy","name":"a.pdf"}}"#,
        r#"{"reply":"failed","failure":{"why":"somethingElse"}}"#,
        r#"{"reply":"picked"}"#,
        "garbage",
    ] {
        assert_eq!(parse_reply(bad.as_bytes(), &show), None, "{bad}");
        assert_eq!(parse_reply(bad.as_bytes(), &pick), None, "{bad}");
    }
}

#[cfg(target_os = "windows")]
#[test]
fn paths_that_are_not_valid_unicode_arrive_unchanged() {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    // A lone surrogate is a valid Windows name but not valid Unicode.
    let units: Vec<u16> = r"C:\x\"
        .encode_utf16()
        .chain([0xD800, u16::from(b'a')])
        .collect();
    let path = std::path::PathBuf::from(OsString::from_wide(&units));
    let wire = WirePath::from_path(&path);
    assert!(matches!(wire, WirePath::Wide(_)));
    let reply = Reply::Picked {
        paths: vec![
            wire,
            WirePath::from_path(std::path::Path::new(r"C:\ok é.txt")),
        ],
    };
    let back = parse_reply(&to_line(&reply)[..], &Request::Pick { owner: 0 }).unwrap();
    let Reply::Picked { paths } = back else {
        panic!("not picked")
    };
    let paths: Vec<_> = paths.into_iter().map(WirePath::into_path).collect();
    assert_eq!(
        paths[0].as_os_str().encode_wide().collect::<Vec<_>>(),
        units
    );
    assert_eq!(paths[1], std::path::Path::new(r"C:\ok é.txt"));
}

#[test]
fn lines_are_bounded() {
    let read = |bytes: &[u8], max| read_line(&mut &bytes[..], max);
    assert_eq!(read(b"abc\n", 3), Ok(b"abc".to_vec()));
    assert_eq!(read(b"abc\r\n", 3), Ok(b"abc".to_vec()));
    assert_eq!(read(b"abc", 3), Ok(b"abc".to_vec()));
    assert_eq!(read(b"abcd\n", 3), Err(LineError::TooLong));
    assert_eq!(read(b"abcd", 3), Err(LineError::TooLong));
    assert_eq!(read(&[b'x'; 10_000], 3), Err(LineError::TooLong));
    assert_eq!(read(b"\n", 3), Err(LineError::Empty));
    assert_eq!(read(b"", 3), Err(LineError::Empty));
    // Only the first line counts; what follows is left unread.
    let mut input: &[u8] = b"one\ntwo\n";
    assert_eq!(read_line(&mut input, 10), Ok(b"one".to_vec()));
    assert_eq!(input, b"two\n");
}

#[test]
fn an_oversized_request_is_refused_without_reading_it_all() {
    let mut big = br#"{"kind":"open","eventId":7,"storedName":""#.to_vec();
    big.extend(std::iter::repeat_n(b'a', MAX_REQUEST));
    big.extend(b"\"}\n");
    let mut input = &big[..];
    assert_eq!(read_line(&mut input, MAX_REQUEST), Err(LineError::TooLong));
    assert!(!input.is_empty(), "the rest was not read");
}

#[test]
fn log_lines_never_carry_names_or_paths() {
    let secret = "0123456789abcdef-Secret plan.pdf";
    let all = [
        Outcome::Reply(Reply::Picked {
            paths: vec![WirePath::Text(format!(r"C:\Users\someone\{secret}"))],
        }),
        Outcome::Reply(Reply::Done {}),
        Outcome::Reply(Reply::failed(Failure::BadRequest)),
        Outcome::Reply(Reply::failed(Failure::Owner)),
        Outcome::Reply(Reply::failed(Failure::Dialog {
            code: -2_147_467_259,
        })),
        Outcome::Reply(Reply::failed(Failure::DataFolder)),
        Outcome::Reply(Reply::failed(Failure::Missing)),
        Outcome::Reply(Reply::failed(Failure::NotPlain)),
        Outcome::Reply(Reply::failed(Failure::Busy)),
        Outcome::Reply(Reply::failed(Failure::NotOpenable)),
        Outcome::Reply(Reply::failed(Failure::Launch { code: 5 })),
        Outcome::NotStarted { os_error: Some(2) },
        Outcome::NotStarted { os_error: None },
        Outcome::Stopped {
            exit_code: Some(-1_073_741_819),
        },
        Outcome::Stopped { exit_code: None },
        Outcome::Garbled,
    ];
    let mut logged = 0;
    for outcome in &all {
        if let Some(line) = outcome.log_line("opening a file") {
            logged += 1;
            assert!(!line.contains("Secret"), "{line}");
            assert!(!line.contains('\\') && !line.contains("someone"), "{line}");
            assert!(!line.contains(r"C:\"), "{line}");
        }
    }
    assert_eq!(logged, 10);
    // Failures without an answer may leave a dialog's owner disabled; a reply or a failed start cannot.
    assert!(Outcome::Garbled.owner_may_be_stuck());
    assert!(Outcome::Stopped { exit_code: None }.owner_may_be_stuck());
    assert!(!Outcome::Reply(Reply::Done {}).owner_may_be_stuck());
    assert!(!Outcome::NotStarted { os_error: None }.owner_may_be_stuck());
}

#[test]
fn open_and_show_need_their_owner() {
    assert_eq!(
        parse_request(br#"{"kind":"show","eventId":7,"storedName":"0123456789abcdef-a.pdf"}"#),
        None
    );
    assert_eq!(
        parse_request(
            br#"{"kind":"show","eventId":7,"storedName":"0123456789abcdef-a.pdf","owner":12}"#
        ),
        Some(Request::Show {
            event_id: 7,
            stored_name: "0123456789abcdef-a.pdf".into(),
            owner: 12
        })
    );
}

#[cfg(target_os = "windows")]
#[test]
fn the_app_takes_at_most_max_picked_paths_and_no_empty_ones() {
    let mut paths: Vec<WirePath> = (0..MAX_PICKED + 50)
        .map(|i| WirePath::Text(format!(r"C:\f{i}.txt")))
        .collect();
    paths.insert(0, WirePath::Text(String::new()));
    paths.insert(1, WirePath::Wide(Vec::new()));
    let taken = picked_paths(paths);
    assert_eq!(taken.len(), MAX_PICKED);
    assert_eq!(taken[0], std::path::PathBuf::from(r"C:\f0.txt"));
    assert_eq!(
        taken.last().unwrap(),
        &std::path::PathBuf::from(format!(r"C:\f{}.txt", MAX_PICKED - 1))
    );
}

#[test]
fn a_late_answer_is_logged_with_codes_only_unless_it_succeeded() {
    assert_eq!(
        Outcome::Reply(Reply::Done {}).late_log_line("opening a file"),
        None
    );
    for (outcome, code) in [
        (
            Outcome::Reply(Reply::failed(Failure::Launch { code: 1155 })),
            "Windows error 1155",
        ),
        (Outcome::Stopped { exit_code: Some(4) }, "exit code 0x4"),
        (
            Outcome::Reply(Reply::failed(Failure::Missing)),
            "file missing",
        ),
        (Outcome::Garbled, "unreadable"),
    ] {
        let line = outcome.late_log_line("opening a file").unwrap();
        assert!(
            line.starts_with("helper: opening a file: answered after the app stopped waiting"),
            "{line}"
        );
        assert!(line.contains(code), "{line}");
    }
}
