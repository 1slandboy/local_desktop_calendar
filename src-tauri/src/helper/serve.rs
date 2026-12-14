//! The helper's side (BUILD_V1.md 4.15): read one request from standard input, do it, write one reply to standard
//! output, exit. It never writes a log and never opens anything of the app but the one attachment it was asked for.
//!
//! - **First thing:** DLLs load only from System32 and the exe's folder (never the current folder or `PATH`).
//! - **Owner:** a window given as owner (pick, open, show) must belong to the process that started this helper
//!   (checked by process id and start time, so a reused id does not count).
//! - **Pick:** while the dialog is open a thread watches the app's end of standard input by polling it, never with a
//!   pending read: shell code in the dialog may query the standard input handle, and such a query waits for a
//!   pending synchronous read (it hung the dialog). Standard input is also replaced by `NUL` for everything else in
//!   the process. When the app closes its end or quits, the helper terminates at once and the dialog goes with it.
//!   The chosen paths are returned, never read.
//! - **Open and Show:** the request names the event and the stored file name, never a path. The data folder is found
//!   here the same way the app finds it; every check of `open::locate` that does not need the database is repeated
//!   (a valid stored name, the type allow-list for Open, real folders, the file's final location), and the checked
//!   handles are held until Windows has answered. Programs started by Windows are not tied to this process.
//!
//! Test builds (`test-hooks`) never launch anything here: the request is recorded in a file the test names, and the
//! dialog is replaced by fixed paths when a test asks for that.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::os::windows::io::AsRawHandle;
use std::os::windows::io::{FromRawHandle, IntoRawHandle};
use std::path::{Path, PathBuf};

use windows::Win32::Foundation::{
    CloseHandle, DUPLICATE_SAME_ACCESS, DuplicateHandle, FILETIME, HANDLE, HANDLE_FLAG_INHERIT,
    HANDLE_FLAGS, HWND, SetHandleInformation,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Console::{GetStdHandle, STD_INPUT_HANDLE, SetStdHandle};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::LibraryLoader::{
    LOAD_LIBRARY_SEARCH_APPLICATION_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32, SetDefaultDllDirectories,
    SetDllDirectoryW,
};
use windows::Win32::System::Pipes::PeekNamedPipe;
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    TerminateProcess,
};
use windows::Win32::UI::Shell::{FOLDERID_LocalAppData, KNOWN_FOLDER_FLAG, SHGetKnownFolderPath};
use windows::Win32::UI::WindowsAndMessaging::{GetWindowThreadProcessId, IsWindow};

use super::protocol::{self, Failure, Reply, Request, WirePath};
use crate::data::attach::{Store, valid_stored_name};
use crate::data::open::{self, Kind, Problem};

/// The reply was written.
const EXIT_OK: i32 = 0;
/// The reply could not be written.
const EXIT_NO_REPLY: i32 = 1;
/// The app closed this helper's input (it quit, or no longer wants the answer).
pub const EXIT_PARENT_GONE: i32 = 3;

pub fn main(args: &[OsString]) -> i32 {
    harden_dll_search();
    keep_std_handles_private();
    let request = {
        let mut input = std::io::stdin().lock();
        protocol::read_line(&mut input, protocol::MAX_REQUEST)
            .ok()
            .and_then(|line| protocol::parse_request(&line))
    };
    let reply = match request {
        None => Reply::failed(Failure::BadRequest),
        Some(Request::Pick { owner }) => pick(owner),
        Some(Request::Open {
            event_id,
            stored_name,
            owner,
        }) => open_or_show(args, Kind::Open, event_id, &stored_name, owner),
        Some(Request::Show {
            event_id,
            stored_name,
            owner,
        }) => open_or_show(args, Kind::Show, event_id, &stored_name, owner),
    };
    #[cfg(feature = "test-hooks")]
    fake::before_reply();
    let mut out = std::io::stdout().lock();
    match out
        .write_all(&protocol::to_line(&reply))
        .and_then(|()| out.flush())
    {
        Ok(()) => EXIT_OK,
        Err(_) => EXIT_NO_REPLY,
    }
}

/// DLLs load only from System32 and this exe's folder: not from the current folder, `PATH` or the folder of a file
/// being opened. Shell extensions are loaded by their full paths and still work.
fn harden_dll_search() {
    // SAFETY: process-wide settings, made before any other thread exists; a failure leaves the defaults.
    unsafe {
        let _ = SetDefaultDllDirectories(
            LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_APPLICATION_DIR,
        );
        let _ = SetDllDirectoryW(windows::core::w!(""));
    }
}

/// The pipes this helper was given are its own: a program Windows starts from here must not inherit them (it would
/// keep the app's end of the pipe from seeing this helper exit).
fn keep_std_handles_private() {
    let handles = [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ];
    for raw in handles {
        if !raw.is_null() {
            // SAFETY: a handle of this process; only its inherit flag changes. A failure leaves it as it was.
            let _ = unsafe {
                SetHandleInformation(HANDLE(raw), HANDLE_FLAG_INHERIT.0, HANDLE_FLAGS(0))
            };
        }
    }
}

// ---------- pick ----------

fn pick(owner: i64) -> Reply {
    if !owner_allowed(owner) {
        return Reply::failed(Failure::Owner);
    }
    exit_when_the_app_leaves();
    #[cfg(feature = "test-hooks")]
    if let Some(reply) = fake::pick(owner) {
        return reply;
    }
    match crate::data::file_dialog::choose_files(owner as isize) {
        Ok(paths) => Reply::Picked {
            paths: paths.iter().map(|p| WirePath::from_path(p)).collect(),
        },
        Err(code) => Reply::failed(Failure::Dialog { code }),
    }
}

/// The app keeps this helper's input open while the dialog is open. When it closes it (or quits, or is killed, which
/// closes it too), the helper terminates, dialog and all. Anything the app writes meanwhile is ignored.
///
/// The app's end is watched on a private copy of the handle by polling (`PeekNamedPipe`, four times a second, only
/// while the dialog is open), never by a read that stays pending; standard input itself becomes `NUL`.
fn exit_when_the_app_leaves() {
    let Some(pipe) = take_standard_input() else {
        return;
    };
    let _ = std::thread::Builder::new()
        .name("watch-app".into())
        .spawn(move || {
            let mut pipe = pipe;
            let mut buf = [0_u8; 256];
            loop {
                let mut waiting = 0_u32;
                let handle = HANDLE(pipe.as_raw_handle());
                // SAFETY: a pipe handle this thread owns; only counts are asked for.
                let peeked =
                    unsafe { PeekNamedPipe(handle, None, 0, None, Some(&raw mut waiting), None) };
                if peeked.is_err() {
                    // The app's end is closed.
                    terminate(EXIT_PARENT_GONE);
                }
                if waiting > 0 {
                    // Only what is there already: this read never waits.
                    let want = (waiting as usize).min(buf.len());
                    let _ = pipe.read(&mut buf[..want]);
                } else {
                    std::thread::sleep(std::time::Duration::from_millis(250));
                }
            }
        });
}

/// A private copy of standard input for the watcher, with standard input itself replaced by `NUL`.
fn take_standard_input() -> Option<std::fs::File> {
    // SAFETY: handles of this process; the copy is owned by the returned value, and the `NUL` handle is kept open for
    // the rest of the process as standard input.
    unsafe {
        let current = GetStdHandle(STD_INPUT_HANDLE).ok()?;
        if current.is_invalid() || current.0.is_null() {
            return None;
        }
        let me = GetCurrentProcess();
        let mut copy = HANDLE::default();
        DuplicateHandle(
            me,
            current,
            me,
            &raw mut copy,
            0,
            false,
            DUPLICATE_SAME_ACCESS,
        )
        .ok()?;
        let copy = std::fs::File::from_raw_handle(copy.0);
        if let Ok(nul) = std::fs::File::open("NUL") {
            let _ = SetStdHandle(STD_INPUT_HANDLE, HANDLE(nul.into_raw_handle()));
        }
        Some(copy)
    }
}

/// Ends this process at once, without running DLL detach code (a dialog's shell code may be in any state).
fn terminate(code: i32) -> ! {
    // SAFETY: ends this process.
    unsafe {
        let _ = TerminateProcess(GetCurrentProcess(), code as u32);
    }
    std::process::abort()
}

/// No owner, or a window of the process that started this helper.
fn owner_allowed(owner: i64) -> bool {
    owner == 0 || owner_is_parents(owner)
}

/// Whether `owner` is a window of the process that started this helper.
fn owner_is_parents(owner: i64) -> bool {
    let Ok(raw) = isize::try_from(owner) else {
        return false;
    };
    let hwnd = HWND(raw as *mut core::ffi::c_void);
    // SAFETY: plain queries; an invalid handle is answered with false or 0.
    let pid = unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return false;
        }
        let mut pid = 0_u32;
        GetWindowThreadProcessId(hwnd, Some(&raw mut pid));
        pid
    };
    pid != 0 && parent_process() == Some(pid)
}

/// The id of the process that started this one, if it is still that process: a process id can be reused once its
/// process has ended, and a process started after this one cannot be its parent.
fn parent_process() -> Option<u32> {
    let me = std::process::id();
    // SAFETY: a snapshot handle closed by `Owned`; the entry has its size set as documented.
    let parent = unsafe {
        let snapshot = Owned(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?);
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        Process32FirstW(snapshot.0, &raw mut entry).ok()?;
        loop {
            if entry.th32ProcessID == me {
                break entry.th32ParentProcessID;
            }
            Process32NextW(snapshot.0, &raw mut entry).ok()?;
        }
    };
    (started(parent)? <= started(me)?).then_some(parent)
}

/// When process `pid` started (100 ns units).
fn started(pid: u32) -> Option<u64> {
    // SAFETY: the handle is closed by `Owned`; the times are plain out values.
    unsafe {
        let process = Owned(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        let (mut created, mut exited, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        GetProcessTimes(
            process.0,
            &raw mut created,
            &raw mut exited,
            &raw mut kernel,
            &raw mut user,
        )
        .ok()?;
        Some((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }
}

struct Owned(HANDLE);

impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: a handle this process opened and nobody else closes.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

// ---------- open and show ----------

fn open_or_show(
    args: &[OsString],
    kind: Kind,
    event_id: i64,
    stored_name: &str,
    owner: i64,
) -> Reply {
    // The app never asks for these, so they are not "missing files" but a request that is wrong.
    if event_id <= 0 || !valid_stored_name(stored_name) {
        return Reply::failed(Failure::BadRequest);
    }
    if !owner_allowed(owner) {
        return Reply::failed(Failure::Owner);
    }
    if kind == Kind::Open && !open::can_open(stored_name) {
        return Reply::failed(Failure::NotOpenable);
    }
    let Some(root) = data_dir(args) else {
        return Reply::failed(Failure::DataFolder);
    };
    let files = Store::new(&root);
    match open::checked_location(&files, event_id, stored_name) {
        Ok((path, hold)) => {
            let answer = launch(kind, &path, event_id, stored_name, owner);
            drop(hold); // only now may the file or its folders change
            match answer {
                Ok(()) => Reply::Done {},
                Err(code) => Reply::failed(Failure::Launch { code }),
            }
        }
        Err(e) => Reply::failed(match open::problem(&e) {
            Problem::Missing => Failure::Missing,
            Problem::Busy => Failure::Busy,
            Problem::NotPlain => Failure::NotPlain,
        }),
    }
}

/// Windows' prompts (SmartScreen, "how do you want to open") are owned by the widget, as before the helper.
#[cfg(not(feature = "test-hooks"))]
fn launch(
    kind: Kind,
    path: &Path,
    _event_id: i64,
    _stored_name: &str,
    owner: i64,
) -> Result<(), u32> {
    crate::data::launch::launch(kind, path, owner as isize)
}

#[cfg(feature = "test-hooks")]
fn launch(
    kind: Kind,
    path: &Path,
    event_id: i64,
    stored_name: &str,
    owner: i64,
) -> Result<(), u32> {
    fake::launch(kind, path, event_id, stored_name, owner)
}

/// The app's data folder, found the way the app finds it: the user's local app data folder plus the app's
/// identifier (Tauri's `app_local_data_dir`). Test builds take `--data-dir <path>` after the flag, as the app does.
fn data_dir(args: &[OsString]) -> Option<PathBuf> {
    #[cfg(feature = "test-hooks")]
    if let Some(dir) = args
        .iter()
        .position(|a| a == "--data-dir")
        .and_then(|i| args.get(i + 1))
    {
        return Some(PathBuf::from(dir));
    }
    let _ = args;
    Some(local_app_data()?.join(crate::IDENTIFIER))
}

/// `%LOCALAPPDATA%` as Windows knows it (the same call Tauri's path resolver makes).
pub(crate) fn local_app_data() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    // SAFETY: the returned string is freed with CoTaskMemFree as documented, also on failure.
    unsafe {
        let found = SHGetKnownFolderPath(&FOLDERID_LocalAppData, KNOWN_FOLDER_FLAG(0), None);
        let path = found
            .as_ref()
            .ok()
            .map(|p| OsString::from_wide(p.as_wide()));
        if let Ok(p) = found {
            CoTaskMemFree(Some(p.0 as *const core::ffi::c_void));
        }
        path.filter(|p| !p.is_empty()).map(PathBuf::from)
    }
}

/// Test builds only: what the end-to-end tests ask for through the environment. Never in a release build
/// (scripts/check-release-hooks.mjs looks for `DGC_TEST_`).
#[cfg(feature = "test-hooks")]
mod fake {
    use std::io::Write;
    use std::path::Path;

    use crate::data::open::Kind;
    use crate::helper::protocol::{Reply, WirePath};

    fn var(name: &str) -> Option<String> {
        std::env::var(name).ok().filter(|v| !v.is_empty())
    }

    /// `DGC_TEST_HELPER_RECORD`: a file that gets one line per request instead of a launch.
    /// `DGC_TEST_HELPER_HOLD_MS`: how long "Windows" takes (the checked handles stay held meanwhile).
    /// `DGC_TEST_HELPER_LAUNCH_ERROR`: the Win32 error "Windows" answers.
    /// `DGC_TEST_HELPER_SPAWN`: start a harmless long-running program (PING.EXE) as an opened program would be, and
    /// record its id as `spawned`.
    /// `DGC_TEST_HELPER_PROBE_SHELL`: load the shell code "Show in folder" uses (parse the file's item, no window).
    pub fn launch(
        kind: Kind,
        path: &Path,
        event_id: i64,
        stored_name: &str,
        owner: i64,
    ) -> Result<(), u32> {
        let spawned = var("DGC_TEST_HELPER_SPAWN").and_then(|_| {
            use std::os::windows::process::CommandExt;
            std::process::Command::new(r"C:\Windows\System32\PING.EXE")
                .args(["-n", "60", "127.0.0.1"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(0x0800_0000)
                .spawn()
                .ok()
                .map(|c| c.id())
        });
        // `DGC_TEST_HELPER_LAUNCH_DISABLE_OWNER`: a Windows prompt owned by the widget disables it, then the helper dies.
        if var("DGC_TEST_HELPER_LAUNCH_DISABLE_OWNER").is_some() {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
            // SAFETY: the owner was checked to be the parent's window.
            let _ = unsafe { EnableWindow(HWND(owner as isize as *mut core::ffi::c_void), false) };
            std::process::abort();
        }
        if var("DGC_TEST_HELPER_PROBE_SHELL").is_some() {
            probe_shell(path)?;
        }
        if let Some(record) = var("DGC_TEST_HELPER_RECORD") {
            let line = serde_json::json!({
                "kind": kind,
                "eventId": event_id,
                "storedName": stored_name,
                "owner": owner,
                "path": path.to_string_lossy(),
                "cwd": std::env::current_dir().ok().map(|d| d.to_string_lossy().into_owned()),
                "spawned": spawned,
            });
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(record)
            {
                let _ = writeln!(f, "{line}");
            }
        }
        if let Some(ms) = var("DGC_TEST_HELPER_HOLD_MS").and_then(|v| v.parse().ok()) {
            std::thread::sleep(std::time::Duration::from_millis(ms));
        }
        match var("DGC_TEST_HELPER_LAUNCH_ERROR").and_then(|v| v.parse().ok()) {
            Some(code) => Err(code),
            None => Ok(()),
        }
    }

    /// The shell item of `path`, as `SHOpenFolderAndSelectItems` needs it, without opening a window.
    fn probe_shell(path: &Path) -> Result<(), u32> {
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
        };
        use windows::Win32::UI::Shell::Common::ITEMIDLIST;
        use windows::Win32::UI::Shell::{ILFree, SHParseDisplayName};
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: COM for this thread only; the item list is freed.
        unsafe {
            if CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_err() {
                return Err(1);
            }
            let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            let parsed = SHParseDisplayName(
                windows::core::PCWSTR(wide.as_ptr()),
                None,
                &raw mut pidl,
                0,
                None,
            );
            if parsed.is_ok() {
                ILFree(Some(pidl));
            }
            CoUninitialize();
            parsed.map_err(|e| (e.code().0 as u32) & 0xffff)
        }
    }

    /// The file dialog object, created and set up as `file_dialog` does, but never shown.
    fn probe_dialog() -> bool {
        use windows::Win32::System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            CoCreateInstance, CoInitializeEx, CoUninitialize,
        };
        use windows::Win32::UI::Shell::{FOS_ALLOWMULTISELECT, FileOpenDialog, IFileOpenDialog};
        // SAFETY: COM for this thread only; the dialog object is released before COM is.
        unsafe {
            if CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_err() {
                return false;
            }
            let ok = {
                let dialog: windows::core::Result<IFileOpenDialog> =
                    CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER);
                dialog.is_ok_and(|d| {
                    d.GetOptions()
                        .and_then(|o| d.SetOptions(o | FOS_ALLOWMULTISELECT))
                        .is_ok()
                })
            };
            CoUninitialize();
            ok
        }
    }

    /// `DGC_TEST_HELPER_PICK`: a JSON list of paths returned as if chosen; `wait` keeps the "dialog" open until the
    /// app leaves; `disable-owner-and-crash` disables the owner as a dialog does, then dies. Unset: the real dialog
    /// (used by scripts/devtools/dialog-ram.mjs).
    pub fn pick(owner: i64) -> Option<Reply> {
        let value = var("DGC_TEST_HELPER_PICK")?;
        match value.as_str() {
            // Shell code may ask about this process's standard input while the dialog is open (GetFileType): that
            // must never wait for the thread that watches the app.
            "probe-stdin" => {
                use windows::Win32::Storage::FileSystem::GetFileType;
                use windows::Win32::System::Console::{GetStdHandle, STD_INPUT_HANDLE};
                std::thread::sleep(std::time::Duration::from_millis(300));
                // SAFETY: plain queries on this process's own handle.
                unsafe {
                    if let Ok(h) = GetStdHandle(STD_INPUT_HANDLE) {
                        use windows::Win32::Storage::FileSystem::{
                            FILE_STANDARD_INFO, FileStandardInfo, GetFileInformationByHandleEx,
                        };
                        let _ = GetFileType(h);
                        // Queries like this one wait for a synchronous read pending on the same handle.
                        let mut info = FILE_STANDARD_INFO::default();
                        let _ = GetFileInformationByHandleEx(
                            h,
                            FileStandardInfo,
                            (&raw mut info).cast(),
                            size_of::<FILE_STANDARD_INFO>() as u32,
                        );
                    }
                }
                Some(Reply::Picked { paths: Vec::new() })
            }
            // The dialog object loads under the hardened DLL search (never shown).
            "probe-dialog" => Some(if probe_dialog() {
                Reply::Picked { paths: Vec::new() }
            } else {
                Reply::failed(crate::helper::protocol::Failure::Dialog { code: -1 })
            }),
            "wait" => loop {
                std::thread::park();
            },
            "disable-owner-and-crash" => {
                use windows::Win32::Foundation::HWND;
                use windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
                // SAFETY: the owner was checked to be the parent's window.
                let _ =
                    unsafe { EnableWindow(HWND(owner as isize as *mut core::ffi::c_void), false) };
                std::process::abort();
            }
            list => {
                let paths: Vec<String> = serde_json::from_str(list).ok()?;
                Some(Reply::Picked {
                    paths: paths.into_iter().map(WirePath::Text).collect(),
                })
            }
        }
    }

    /// `DGC_TEST_HELPER_END`: `crash` dies before replying, `silent` exits without a reply, `garbled` answers
    /// nonsense.
    pub fn before_reply() {
        match var("DGC_TEST_HELPER_END").as_deref() {
            Some("crash") => std::process::abort(),
            Some("silent") => std::process::exit(0),
            Some("garbled") => {
                let mut out = std::io::stdout().lock();
                let _ = out.write_all(b"{\"reply\":\"done\",\"path\":\"C:\\\\x\"}\n");
                let _ = out.flush();
                std::process::exit(0);
            }
            _ => {}
        }
    }
}
