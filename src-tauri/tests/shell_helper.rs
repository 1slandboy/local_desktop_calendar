//! End to end: the real exe started as a shell helper (BUILD_V1.md 4.15), through the app's own client code and
//! through raw pipes. Test builds only (`cargo test --features test-hooks`): the helper then launches nothing (it
//! records the request in a file named here) and the dialog is replaced by fixed paths. Every test uses its own
//! temporary data folder, passed with `--data-dir`; nothing here opens a dialog or a user program.
//!
//! Built with `cargo test --release --features test-hooks`, the exe is a windows-subsystem program, as shipped, and
//! the same tests prove its piped standard input and output work.
#![cfg(all(target_os = "windows", feature = "test-hooks"))]

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use app_lib::data::attach::{Store, stored_name_for};
use app_lib::data::open::MAX_LAUNCHES;
use app_lib::helper::client::{self, Helper, LaunchSlot, Options};
use app_lib::helper::protocol::{Failure, Outcome, Reply, Request};

const EXE: &str = env!("CARGO_BIN_EXE_desktop-glass-calendar");

/// The launch slots are shared by the whole test process: tests that take them run one at a time.
static SLOTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

// ---------- helpers ----------

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let path = std::env::temp_dir().join(format!(
            "dgc-helper-{tag}-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A data folder with one attachment, a database file and the record file outside it.
struct Setup {
    data: TempDir,
    outside: TempDir,
    event_id: i64,
    stored: String,
}

impl Setup {
    fn new(file_name: &str) -> Self {
        let data = TempDir::new("data");
        let outside = TempDir::new("outside");
        let event_id = 5;
        let stored = stored_name_for(file_name, 80);
        let file = Store::new(data.path())
            .file_path(event_id, &stored)
            .unwrap();
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"content").unwrap();
        // The app's other files: the helper must leave them alone.
        std::fs::write(data.path().join("calendar.db"), b"not touched").unwrap();
        std::fs::create_dir_all(data.path().join("backups")).unwrap();
        Self {
            data,
            outside,
            event_id,
            stored,
        }
    }

    fn file(&self) -> PathBuf {
        Store::new(self.data.path())
            .file_path(self.event_id, &self.stored)
            .unwrap()
    }

    fn record(&self) -> PathBuf {
        self.outside.path().join("record.jsonl")
    }

    fn recorded(&self) -> Vec<serde_json::Value> {
        std::fs::read_to_string(self.record())
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    fn helper(&self) -> Helper {
        Helper::new(
            EXE.into(),
            vec!["--data-dir".into(), self.data.path().into()],
        )
        .with_env("DGC_TEST_HELPER_RECORD", self.record())
    }

    fn open(&self) -> Request {
        Request::Open {
            event_id: self.event_id,
            stored_name: self.stored.clone(),
            owner: 0,
        }
    }

    fn show(&self) -> Request {
        Request::Show {
            event_id: self.event_id,
            stored_name: self.stored.clone(),
            owner: 0,
        }
    }
}

/// Runs one request through the app's client code and waits for the outcome.
fn ask(helper: Helper, request: Request, options: Options) -> Outcome {
    let (tx, rx) = mpsc::channel();
    assert!(client::run(helper, request, options, move |o| {
        let _ = tx.send(o);
    }));
    rx.recv_timeout(Duration::from_secs(30))
        .expect("an outcome")
}

/// Writes raw bytes to a helper and returns its first output line and exit code.
fn raw(data_dir: &Path, record: &Path, input: &[u8]) -> (String, Option<i32>) {
    let mut child = Command::new(EXE)
        .arg("--shell-helper")
        .arg("--data-dir")
        .arg(data_dir)
        .env("DGC_TEST_HELPER_RECORD", record)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let _ = stdin.write_all(input);
    drop(stdin);
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    (line, child.wait().unwrap().code())
}

/// Every file and folder under `root` with its size and write time.
fn tree(root: &Path) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
    let mut out = Vec::new();
    let mut todo = vec![root.to_path_buf()];
    while let Some(dir) = todo.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let entry = entry.unwrap();
            let meta = std::fs::symlink_metadata(entry.path()).unwrap();
            if meta.is_dir() {
                todo.push(entry.path());
            }
            out.push((entry.path(), meta.len(), meta.modified().unwrap()));
        }
    }
    out.sort();
    out
}

/// A hidden window of this process on a thread that answers its messages (a dialog's owner gets sent messages).
struct OwnerWindow {
    hwnd: isize,
    thread: u32,
    join: Option<std::thread::JoinHandle<()>>,
}

impl OwnerWindow {
    fn new() -> Self {
        use windows::Win32::System::Threading::GetCurrentThreadId;
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, GetMessageW, MSG, TranslateMessage,
            WINDOW_EX_STYLE, WS_POPUP,
        };
        use windows::core::w;
        let (tx, rx) = mpsc::channel();
        let join = std::thread::spawn(move || {
            // SAFETY: a plain hidden window, used and destroyed on this thread only.
            unsafe {
                let hwnd = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    w!("STATIC"),
                    w!(""),
                    WS_POPUP,
                    0,
                    0,
                    10,
                    10,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap();
                tx.send((hwnd.0 as isize, GetCurrentThreadId())).unwrap();
                let mut msg = MSG::default();
                while GetMessageW(&raw mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&raw const msg);
                    DispatchMessageW(&raw const msg);
                }
                let _ = DestroyWindow(hwnd);
            }
        });
        let (hwnd, thread) = rx.recv().unwrap();
        Self {
            hwnd,
            thread,
            join: Some(join),
        }
    }

    fn enabled(&self) -> bool {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
        // SAFETY: a query on a window of this process.
        unsafe { IsWindowEnabled(HWND(self.hwnd as *mut core::ffi::c_void)).as_bool() }
    }
}

impl Drop for OwnerWindow {
    fn drop(&mut self) {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
        // SAFETY: ends the message loop of the window's own thread.
        let _ = unsafe { PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn run_value() -> Option<Vec<u8>> {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegGetValueW};
    use windows::core::w;
    let mut size = 0_u32;
    let key = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let name = w!("Desktop Glass Calendar");
    // SAFETY: size query, then a read into a buffer of that size.
    unsafe {
        if RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            name,
            RRF_RT_REG_SZ,
            None,
            None,
            Some(&raw mut size),
        )
        .is_err()
        {
            return None;
        }
        let mut buf = vec![0_u8; size as usize];
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            name,
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&raw mut size),
        )
        .ok()
        .ok()?;
        Some(buf)
    }
}

/// The PE subsystem of the exe under test: 2 = windows (no console), 3 = console.
fn subsystem(exe: &str) -> u16 {
    let bytes = std::fs::read(exe).unwrap();
    let pe = u32::from_le_bytes(bytes[0x3c..0x40].try_into().unwrap()) as usize;
    // Optional header starts 24 bytes after "PE\0\0"; Subsystem is at offset 68 in it (PE32 and PE32+).
    u16::from_le_bytes(bytes[pe + 24 + 68..pe + 24 + 70].try_into().unwrap())
}

// ---------- tests ----------

#[test]
fn the_exe_under_test_is_the_shipped_kind_in_a_release_test_run() {
    let kind = subsystem(EXE);
    eprintln!("helper exe subsystem: {kind} (2 = windows, 3 = console)");
    if cfg!(debug_assertions) {
        assert_eq!(kind, 3);
    } else {
        assert_eq!(kind, 2, "a release build has no console");
    }
}

#[test]
fn open_and_show_go_through_a_real_helper_and_touch_nothing_else() {
    let s = Setup::new("Agenda.pdf");
    let before = tree(s.data.path());
    let autostart_before = run_value();

    let outcome = ask(s.helper(), s.open(), Options::default());
    assert_eq!(outcome, Outcome::Reply(Reply::Done {}));
    let outcome = ask(s.helper(), s.show(), Options::default());
    assert_eq!(outcome, Outcome::Reply(Reply::Done {}));

    let recorded = s.recorded();
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0]["kind"], "open");
    assert_eq!(recorded[1]["kind"], "show");
    assert_eq!(recorded[0]["eventId"], s.event_id);
    assert_eq!(recorded[0]["storedName"], s.stored.as_str());
    // The helper found the file itself, in the data folder it was given.
    let path = PathBuf::from(recorded[0]["path"].as_str().unwrap());
    assert_eq!(
        std::fs::canonicalize(&path).unwrap(),
        std::fs::canonicalize(s.file()).unwrap()
    );

    // Nothing created, written or removed in the data folder: no database, journal, log, window state or folder.
    assert_eq!(tree(s.data.path()), before);
    for name in [
        "calendar.db-wal",
        "calendar.db-shm",
        "app.log",
        "window.json",
        "attachments-staging",
        "attachments-trash",
    ] {
        assert!(!s.data.path().join(name).exists(), "{name}");
    }
    assert_eq!(
        std::fs::read(s.data.path().join("calendar.db")).unwrap(),
        b"not touched"
    );
    // Never registers itself to start at login.
    assert_eq!(run_value(), autostart_before);
}

#[test]
fn the_helper_repeats_the_type_and_location_checks() {
    let s = Setup::new("setup.exe");
    // A program only gets "Show in folder".
    assert_eq!(
        ask(s.helper(), s.open(), Options::default()),
        Outcome::Reply(Reply::failed(Failure::NotOpenable))
    );
    assert_eq!(
        ask(s.helper(), s.show(), Options::default()),
        Outcome::Reply(Reply::Done {})
    );
    assert_eq!(s.recorded().len(), 1);

    // Missing file.
    let gone = Request::Show {
        event_id: s.event_id,
        stored_name: stored_name_for("Gone.pdf", 80),
        owner: 0,
    };
    assert_eq!(
        ask(s.helper(), gone, Options::default()),
        Outcome::Reply(Reply::failed(Failure::Missing))
    );
    // Missing event folder.
    let other = Request::Show {
        event_id: 6,
        stored_name: s.stored.clone(),
        owner: 0,
    };
    assert_eq!(
        ask(s.helper(), other, Options::default()),
        Outcome::Reply(Reply::failed(Failure::Missing))
    );

    // An event folder that is a junction to somewhere else.
    let elsewhere = TempDir::new("elsewhere");
    std::fs::write(elsewhere.path().join(&s.stored), b"x").unwrap();
    let link = s.data.path().join("attachments").join("7");
    let made = Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(elsewhere.path())
        .stdout(Stdio::null())
        .status()
        .unwrap();
    assert!(made.success());
    let through_link = Request::Show {
        event_id: 7,
        stored_name: s.stored.clone(),
        owner: 0,
    };
    assert_eq!(
        ask(s.helper(), through_link, Options::default()),
        Outcome::Reply(Reply::failed(Failure::NotPlain))
    );
    std::fs::remove_dir(&link).unwrap();
    assert_eq!(s.recorded().len(), 1, "nothing else reached Windows");
}

#[test]
fn hostile_requests_are_refused_and_nothing_is_launched() {
    let s = Setup::new("Agenda.pdf");
    let big = format!(
        r#"{{"kind":"show","eventId":5,"storedName":"{}","owner":0}}"#,
        "a".repeat(20_000)
    );
    let hostile: Vec<Vec<u8>> = vec![
        // paths and traversal where a stored name belongs
        br#"{"kind":"open","eventId":5,"storedName":"C:\\Windows\\notepad.exe","owner":0}"#
            .to_vec(),
        br#"{"kind":"show","eventId":5,"storedName":"..\\..\\calendar.db","owner":0}"#.to_vec(),
        format!(
            r#"{{"kind":"show","eventId":5,"storedName":"..\\5\\{}","owner":0}}"#,
            s.stored
        )
        .into_bytes(),
        br#"{"kind":"show","eventId":5,"storedName":"0123456789abcdef-..\\..\\x.pdf","owner":0}"#
            .to_vec(),
        br#"{"kind":"show","eventId":5,"storedName":"0123456789abcdef-a.pdf:stream","owner":0}"#
            .to_vec(),
        // a bad event id
        format!(
            r#"{{"kind":"show","eventId":0,"storedName":"{}","owner":0}}"#,
            s.stored
        )
        .into_bytes(),
        format!(
            r#"{{"kind":"show","eventId":-5,"storedName":"{}","owner":0}}"#,
            s.stored
        )
        .into_bytes(),
        // unknown fields, a path field, wrong kinds, wrong shapes
        format!(
            r#"{{"kind":"show","eventId":5,"storedName":"{}","owner":0,"path":"C:\\x"}}"#,
            s.stored
        )
        .into_bytes(),
        br#"{"kind":"run","path":"C:\\Windows\\notepad.exe"}"#.to_vec(),
        br#"{"kind":"delete","eventId":5}"#.to_vec(),
        format!(r#"["show",5,"{}"]"#, s.stored).into_bytes(),
        b"not json\n".to_vec(),
        b"".to_vec(),
        big.into_bytes(),
    ];
    for input in &hostile {
        let (line, code) = raw(s.data.path(), &s.record(), input);
        assert_eq!(
            line.trim_end(),
            r#"{"reply":"failed","failure":{"why":"badRequest"}}"#,
            "{}",
            String::from_utf8_lossy(&input[..input.len().min(120)])
        );
        assert_eq!(code, Some(0));
    }
    assert!(s.recorded().is_empty(), "nothing was handed to Windows");
    assert!(s.file().exists());
}

#[test]
fn the_checked_file_is_held_until_windows_answers_and_the_wait_is_capped() {
    let _slots = SLOTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let s = Setup::new("Agenda.pdf");
    let slot = LaunchSlot::take().expect("a free slot");
    let (tx, rx) = mpsc::channel();
    let started = Instant::now();
    assert!(client::run(
        s.helper().with_env("DGC_TEST_HELPER_HOLD_MS", "5500"),
        s.open(),
        Options {
            keep_input_open: false,
            slot: Some(slot),
            deadline: None,
        },
        move |o| {
            let _ = tx.send(o);
        },
    ));
    // The app waits at most 4 s, then leaves the launch to finish on its own.
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(4)),
        Err(mpsc::RecvTimeoutError::Timeout)
    );
    // Meanwhile the file cannot be replaced or removed.
    let moved = s.file().with_extension("moved");
    assert!(std::fs::rename(s.file(), &moved).is_err());
    assert!(std::fs::remove_file(s.file()).is_err());
    // The running helper still counts towards the cap.
    let others: Vec<LaunchSlot> = (1..MAX_LAUNCHES)
        .map(|_| LaunchSlot::take().unwrap())
        .collect();
    assert!(LaunchSlot::take().is_none(), "the cap holds");
    drop(others);
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(20)).unwrap(),
        Outcome::Reply(Reply::Done {})
    );
    assert!(started.elapsed() >= Duration::from_millis(5500));
    // Released once the helper has exited.
    let deadline = Instant::now() + Duration::from_secs(10);
    let free = loop {
        if let Some(all) = (0..MAX_LAUNCHES)
            .map(|_| LaunchSlot::take())
            .collect::<Option<Vec<_>>>()
        {
            break all;
        }
        assert!(Instant::now() < deadline, "the slot was not released");
        std::thread::sleep(Duration::from_millis(50));
    };
    drop(free);
    std::fs::rename(s.file(), &moved).unwrap();
}

#[test]
fn a_launch_windows_refuses_comes_back_as_its_code() {
    let s = Setup::new("Agenda.pdf");
    assert_eq!(
        ask(
            s.helper().with_env("DGC_TEST_HELPER_LAUNCH_ERROR", "1155"),
            s.open(),
            Options::default()
        ),
        Outcome::Reply(Reply::failed(Failure::Launch { code: 1155 }))
    );
}

#[test]
fn a_helper_that_crashes_stops_or_answers_nonsense_is_reported() {
    let s = Setup::new("Agenda.pdf");
    let end = |how: &str| {
        ask(
            s.helper().with_env("DGC_TEST_HELPER_END", how),
            s.open(),
            Options::default(),
        )
    };
    assert!(matches!(end("crash"), Outcome::Stopped { exit_code: Some(c) } if c != 0));
    assert_eq!(end("silent"), Outcome::Stopped { exit_code: Some(0) });
    assert_eq!(end("garbled"), Outcome::Garbled);
    let missing = Helper::new(s.outside.path().join("no-such.exe"), vec![]);
    assert_eq!(
        ask(missing, s.open(), Options::default()),
        Outcome::NotStarted { os_error: Some(2) }
    );
}

#[test]
fn the_dialog_helper_returns_paths_for_a_window_of_its_parent_only() {
    let s = Setup::new("Agenda.pdf");
    let owner = OwnerWindow::new();
    let paths = r#"["C:\\Users\\Public\\a.txt","D:\\b c.pdf"]"#;
    let picking = || s.helper().with_env("DGC_TEST_HELPER_PICK", paths);
    let dialog = || Options {
        keep_input_open: true,
        slot: None,
        deadline: None,
    };
    let Outcome::Reply(Reply::Picked { paths: got }) = ask(
        picking(),
        Request::Pick {
            owner: owner.hwnd as i64,
        },
        dialog(),
    ) else {
        panic!("no paths")
    };
    let got: Vec<PathBuf> = got.into_iter().map(|p| p.into_path()).collect();
    assert_eq!(
        got,
        [
            PathBuf::from(r"C:\Users\Public\a.txt"),
            PathBuf::from(r"D:\b c.pdf")
        ]
    );
    // No owner is allowed.
    assert!(matches!(
        ask(picking(), Request::Pick { owner: 0 }, dialog()),
        Outcome::Reply(Reply::Picked { .. })
    ));
    // A window of another process, or no window at all, is refused before any dialog.
    // SAFETY: a plain query.
    let desktop = unsafe { windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow() };
    for bad in [desktop.0 as i64, 0x7fff_fff0, -1, i64::MAX] {
        assert_eq!(
            ask(picking(), Request::Pick { owner: bad }, dialog()),
            Outcome::Reply(Reply::failed(Failure::Owner)),
            "{bad:#x}"
        );
    }
    assert!(owner.enabled());
}

#[test]
fn a_dead_dialog_helper_leaves_an_owner_the_app_can_enable_again() {
    let s = Setup::new("Agenda.pdf");
    let owner = OwnerWindow::new();
    let outcome = ask(
        s.helper()
            .with_env("DGC_TEST_HELPER_PICK", "disable-owner-and-crash"),
        Request::Pick {
            owner: owner.hwnd as i64,
        },
        Options {
            keep_input_open: true,
            slot: None,
            deadline: None,
        },
    );
    assert!(matches!(outcome, Outcome::Stopped { .. }), "{outcome:?}");
    assert!(outcome.owner_may_be_stuck());
    assert!(!owner.enabled(), "the dead dialog left it disabled");
    client::enable_owner(owner.hwnd);
    assert!(owner.enabled());
}

#[test]
fn the_dialog_helper_exits_when_the_app_closes_its_input() {
    let s = Setup::new("Agenda.pdf");
    let owner = OwnerWindow::new();
    let mut child = Command::new(EXE)
        .args(["--shell-helper", "--data-dir"])
        .arg(s.data.path())
        .env("DGC_TEST_HELPER_PICK", "wait")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(stdin, r#"{{"kind":"pick","owner":{}}}"#, owner.hwnd).unwrap();
    stdin.flush().unwrap();
    std::thread::sleep(Duration::from_millis(800));
    assert!(child.try_wait().unwrap().is_none(), "the dialog is open");
    drop(stdin); // what happens when the app quits or is killed
    let deadline = Instant::now() + Duration::from_secs(10);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        assert!(Instant::now() < deadline, "the helper kept running");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(status.code(), Some(3));
    let mut rest = Vec::new();
    child.stdout.take().unwrap().read_to_end(&mut rest).unwrap();
    assert!(rest.is_empty(), "no reply after the app left");
}

/// A running app holds the single-instance mutex and its message window. A helper must neither stop because of
/// them nor forward its arguments to the app (BUILD_V1.md 4.15).
#[test]
fn a_running_instance_neither_blocks_the_helper_nor_receives_its_request() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use windows::Win32::Foundation::{
        CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, HWND, LPARAM, LRESULT, WPARAM,
    };
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, MSG,
        PostThreadMessageW, RegisterClassExW, UnregisterClassW, WINDOW_EX_STYLE, WM_COPYDATA,
        WM_QUIT, WNDCLASSEXW, WS_POPUP,
    };
    use windows::core::PCWSTR;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateMutexW(
            attributes: *const core::ffi::c_void,
            initial_owner: i32,
            name: *const u16,
        ) -> *mut core::ffi::c_void;
    }

    static COPIES: AtomicUsize = AtomicUsize::new(0);
    unsafe extern "system" fn proc_(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        if m == WM_COPYDATA {
            COPIES.fetch_add(1, Ordering::SeqCst);
            return LRESULT(1);
        }
        // SAFETY: the default handling.
        unsafe { DefWindowProcW(h, m, w, l) }
    }

    // The identifier this exe was built with (cargo builds use tauri.conf.json as it is).
    let conf: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string("tauri.conf.json").unwrap()).unwrap();
    let id = conf["identifier"].as_str().unwrap().to_owned();
    let wide = |s: String| -> Vec<u16> { s.encode_utf16().chain([0]).collect() };
    let (mutex_name, class, title) = (
        wide(format!("{id}-sim")),
        wide(format!("{id}-sic")),
        wide(format!("{id}-siw")),
    );

    // SAFETY: a named mutex of this test, closed below.
    let mutex = unsafe { CreateMutexW(std::ptr::null(), 1, mutex_name.as_ptr()) };
    assert!(!mutex.is_null());
    // SAFETY: reads the error of the call above.
    let ours = unsafe { GetLastError() } != ERROR_ALREADY_EXISTS;
    // When an instance of the real app is already running, its own window takes the part; otherwise this test plays
    // the running app with a window that counts forwarded launches.
    let pump = ours.then(|| {
        let (tx, rx) = mpsc::channel();
        let (class, title) = (class.clone(), title.clone());
        let join = std::thread::spawn(move || unsafe {
            // SAFETY: a window class and window of this thread, removed before it ends.
            let wc = WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(proc_),
                lpszClassName: PCWSTR(class.as_ptr()),
                ..Default::default()
            };
            RegisterClassExW(&raw const wc);
            let hwnd = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                PCWSTR(class.as_ptr()),
                PCWSTR(title.as_ptr()),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            tx.send(GetCurrentThreadId()).unwrap();
            let mut msg = MSG::default();
            while GetMessageW(&raw mut msg, None, 0, 0).as_bool() {
                DispatchMessageW(&raw const msg);
            }
            let _ = DestroyWindow(hwnd);
            let _ = UnregisterClassW(PCWSTR(class.as_ptr()), None);
        });
        (rx.recv().unwrap(), join)
    });

    let s = Setup::new("Agenda.pdf");
    let outcome = ask(s.helper(), s.show(), Options::default());
    let (line, code) = raw(
        s.data.path(),
        &s.record(),
        format!(
            r#"{{"kind":"show","eventId":{},"storedName":"{}","owner":0}}"#,
            s.event_id, s.stored
        )
        .as_bytes(),
    );

    if let Some((thread, join)) = pump {
        // SAFETY: ends the message loop above.
        let _ = unsafe { PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
        join.join().unwrap();
    }
    // SAFETY: the handle made above.
    let _ = unsafe { CloseHandle(windows::Win32::Foundation::HANDLE(mutex)) };

    assert_eq!(outcome, Outcome::Reply(Reply::Done {}));
    assert_eq!(line.trim_end(), r#"{"reply":"done"}"#);
    assert_eq!(code, Some(0));
    assert_eq!(s.recorded().len(), 2);
    if ours {
        assert_eq!(COPIES.load(Ordering::SeqCst), 0, "a launch was forwarded");
    } else {
        eprintln!("an instance was already running: only 'not blocked' was checked");
    }
}

#[test]
fn the_helper_writes_nothing_to_its_error_output_and_no_log() {
    let s = Setup::new("Agenda.pdf");
    let mut child = Command::new(EXE)
        .args(["--shell-helper", "--data-dir"])
        .arg(s.data.path())
        .env("DGC_TEST_HELPER_RECORD", s.record())
        .env("DGC_TEST_HELPER_LAUNCH_ERROR", "5")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(
        stdin,
        r#"{{"kind":"open","eventId":{},"storedName":"{}","owner":0}}"#,
        s.event_id, s.stored
    )
    .unwrap();
    drop(stdin);
    let out = child.wait_with_output().unwrap();
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim_end(),
        r#"{"reply":"failed","failure":{"why":"launch","code":5}}"#
    );
    assert!(out.stderr.is_empty());
    assert!(!s.data.path().join("app.log").exists());
}

/// Shell extensions in the dialog may ask about the helper's standard input (GetFileType) while the thread that
/// watches the app is waiting on it. That must not hang the dialog.
#[test]
fn the_dialog_does_not_hang_when_shell_code_asks_about_standard_input() {
    let s = Setup::new("Agenda.pdf");
    let owner = OwnerWindow::new();
    let mut child = Command::new(EXE)
        .args(["--shell-helper", "--data-dir"])
        .arg(s.data.path())
        .env("DGC_TEST_HELPER_PICK", "probe-stdin")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(stdin, r#"{{"kind":"pick","owner":{}}}"#, owner.hwnd).unwrap();
    stdin.flush().unwrap();
    // The app keeps the input open while the dialog is open.
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let _ = BufReader::new(stdout).read_line(&mut line);
        let _ = tx.send(line);
    });
    let answer = rx.recv_timeout(Duration::from_secs(10));
    let _ = child.kill();
    let _ = child.wait();
    drop(stdin);
    assert_eq!(
        answer.expect("the helper hung").trim_end(),
        r#"{"reply":"picked","paths":[]}"#
    );
}

fn alive(pid: u32) -> bool {
    use windows::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: a query handle, closed below.
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return false;
        };
        let mut code = 0_u32;
        let ok = GetExitCodeProcess(h, &raw mut code).is_ok();
        let _ = windows::Win32::Foundation::CloseHandle(h);
        ok && code == 259 // STILL_ACTIVE
    }
}

fn end_process(pid: u32) {
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    // SAFETY: ends the test's own PING.EXE; the handle is closed below.
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) {
            let _ = TerminateProcess(h, 0);
            let _ = windows::Win32::Foundation::CloseHandle(h);
        }
    }
}

fn wait_for_exit(
    child: &mut std::process::Child,
    limit: Duration,
) -> Option<std::process::ExitStatus> {
    let deadline = Instant::now() + limit;
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            return Some(status);
        }
        if Instant::now() > deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The app's job kills its helper when it closes (the app ended), but a program the helper started stays open.
#[test]
fn the_job_ends_the_helper_with_the_app_but_opened_programs_stay_open() {
    let s = Setup::new("Agenda.pdf");
    let mut child = Command::new(EXE)
        .args(["--shell-helper", "--data-dir"])
        .arg(s.data.path())
        .env("DGC_TEST_HELPER_RECORD", s.record())
        .env("DGC_TEST_HELPER_SPAWN", "1")
        .env("DGC_TEST_HELPER_HOLD_MS", "60000")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let job = client::Job::new().unwrap();
    job.assign(&child).unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(
        stdin,
        r#"{{"kind":"open","eventId":{},"storedName":"{}","owner":0}}"#,
        s.event_id, s.stored
    )
    .unwrap();
    drop(stdin);
    let deadline = Instant::now() + Duration::from_secs(15);
    let spawned = loop {
        if let Some(pid) = s.recorded().first().and_then(|r| r["spawned"].as_u64()) {
            break pid as u32;
        }
        assert!(
            Instant::now() < deadline,
            "the helper did not start its program"
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    assert!(alive(spawned));
    drop(job); // what happens to the job handle when the app ends in any way
    let ended = wait_for_exit(&mut child, Duration::from_secs(10));
    let still_open = alive(spawned);
    end_process(spawned);
    assert!(ended.is_some(), "the helper outlived the app's job");
    assert!(still_open, "the opened program was killed with the helper");
}

/// An open or show that never comes back is killed at its deadline, and its launch slot is freed.
#[test]
fn a_hung_open_is_killed_at_its_deadline_and_frees_its_slot() {
    let _slots = SLOTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let s = Setup::new("Agenda.pdf");
    let slot = LaunchSlot::take().expect("a free slot");
    let started = Instant::now();
    let outcome = ask(
        s.helper().with_env("DGC_TEST_HELPER_HOLD_MS", "120000"),
        s.open(),
        Options {
            keep_input_open: false,
            slot: Some(slot),
            deadline: Some(Duration::from_secs(1)),
        },
    );
    assert_eq!(
        outcome,
        Outcome::Stopped {
            exit_code: Some(client::EXIT_DEADLINE as i32)
        }
    );
    assert!(started.elapsed() < Duration::from_secs(20));
    let deadline = Instant::now() + Duration::from_secs(10);
    let all = loop {
        if let Some(all) = (0..MAX_LAUNCHES)
            .map(|_| LaunchSlot::take())
            .collect::<Option<Vec<_>>>()
        {
            break all;
        }
        assert!(Instant::now() < deadline, "the slot was not freed");
        std::thread::sleep(Duration::from_millis(50));
    };
    drop(all);
    // The killed helper let go of the file.
    std::fs::remove_file(s.file()).unwrap();
}

/// Open and show take the widget as the owner of Windows' prompts, under the same check as the dialog.
#[test]
fn open_and_show_take_an_owner_of_the_parent_only() {
    let s = Setup::new("Agenda.pdf");
    let owner = OwnerWindow::new();
    let with = |owner: i64| Request::Open {
        event_id: s.event_id,
        stored_name: s.stored.clone(),
        owner,
    };
    assert_eq!(
        ask(s.helper(), with(owner.hwnd as i64), Options::default()),
        Outcome::Reply(Reply::Done {})
    );
    assert_eq!(s.recorded()[0]["owner"], owner.hwnd as i64);
    // SAFETY: a plain query.
    let desktop = unsafe { windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow() };
    for bad in [desktop.0 as i64, 0x7fff_fff0, -1] {
        assert_eq!(
            ask(s.helper(), with(bad), Options::default()),
            Outcome::Reply(Reply::failed(Failure::Owner)),
            "{bad:#x}"
        );
    }
    assert_eq!(s.recorded().len(), 1, "a refused owner launches nothing");
}

/// The helper runs in the exe's folder, and the shell code of the dialog and of "Show in folder" still loads with
/// DLLs restricted to System32 and the exe's folder (nothing is shown).
#[test]
fn the_hardened_helper_runs_in_its_folder_and_still_loads_the_shell() {
    let s = Setup::new("Agenda.pdf");
    assert_eq!(
        ask(
            s.helper().with_env("DGC_TEST_HELPER_PROBE_SHELL", "1"),
            s.show(),
            Options::default()
        ),
        Outcome::Reply(Reply::Done {})
    );
    let cwd = PathBuf::from(s.recorded()[0]["cwd"].as_str().unwrap());
    assert_eq!(
        std::fs::canonicalize(cwd).unwrap(),
        std::fs::canonicalize(Path::new(EXE).parent().unwrap()).unwrap()
    );
    assert_eq!(
        ask(
            s.helper().with_env("DGC_TEST_HELPER_PICK", "probe-dialog"),
            Request::Pick { owner: 0 },
            Options {
                keep_input_open: true,
                slot: None,
                deadline: None,
            }
        ),
        Outcome::Reply(Reply::Picked { paths: vec![] })
    );
}

/// A Windows prompt of an open helper disabled the widget and the helper died: the app enables it again, the same
/// way `open_attachment` does (here without waiting for the answer, as after the 4 s wait).
#[test]
fn a_dead_open_helper_leaves_an_owner_the_app_enables_again() {
    let s = Setup::new("Agenda.pdf");
    let owner = OwnerWindow::new();
    let (tx, rx) = mpsc::channel();
    drop(rx); // the command stopped waiting
    let (done_tx, done_rx) = mpsc::channel();
    let hwnd = owner.hwnd;
    assert!(client::run(
        s.helper()
            .with_env("DGC_TEST_HELPER_LAUNCH_DISABLE_OWNER", "1"),
        Request::Open {
            event_id: s.event_id,
            stored_name: s.stored.clone(),
            owner: hwnd as i64,
        },
        Options::default(),
        move |outcome| {
            let stuck = outcome.owner_may_be_stuck();
            client::finish_launch(&tx, outcome, "opening a file", hwnd, &|_| {}, &|o| {
                client::enable_owner(o)
            });
            let _ = done_tx.send(stuck);
        },
    ));
    assert!(done_rx.recv_timeout(Duration::from_secs(30)).unwrap());
    assert!(owner.enabled(), "the widget was left disabled");
}
