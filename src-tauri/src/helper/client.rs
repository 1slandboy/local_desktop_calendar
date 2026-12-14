//! The app's side of the shell helper (BUILD_V1.md 4.15): start the same exe with `--shell-helper`, write the one
//! request, read the one reply.
//!
//! Threading (BUILD_V1.md 4.13): `run` returns at once; starting the helper, writing, reading and waiting for it to
//! exit happen on a short-lived thread of their own, never on the main thread, and no lock is held meanwhile. The
//! caller gets the outcome through a callback as soon as the helper has answered (or has ended without an answer).
//!
//! Nothing is hidden: a helper that cannot start, dies or answers nonsense is an `Outcome` the caller turns into an
//! error for the page; there is no fallback inside the app.
//!
//! Every helper runs in a job object of its own that kills it when the job handle closes: when the app ends in any
//! way (Quit, a crash, Task Manager) its helpers end too. Programs a helper starts leave the job at once
//! (`SILENT_BREAKAWAY_OK`), so opened files stay open. A helper with a deadline (open and show) is killed when it
//! passes, so a launch that never returns cannot hold a launch slot or a thread forever.

use std::ffi::OsString;
use std::io::{BufReader, Write};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::time::Duration;

use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
};
use windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, GetWindowThreadProcessId, IsWindow,
};

use super::FLAG;
use super::protocol::{self, LineError, Outcome, Request};
use crate::data::open::MAX_LAUNCHES;

/// The exit code of a helper killed at its deadline.
pub const EXIT_DEADLINE: u32 = 4;

/// No console window for the helper (it has none in a release build anyway; a debug build is a console program).
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// How to start a helper: an exe and the arguments after `--shell-helper`.
#[derive(Clone, Debug)]
pub struct Helper {
    exe: PathBuf,
    args: Vec<OsString>,
    env: Vec<(OsString, OsString)>,
}

impl Helper {
    pub fn new(exe: PathBuf, args: Vec<OsString>) -> Self {
        Self {
            exe,
            args,
            env: Vec::new(),
        }
    }

    /// One more environment variable for the helper (it inherits the app's environment otherwise).
    #[must_use]
    pub fn with_env(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((key.into(), value.into()));
        self
    }

    /// This exe. Test builds pass on their `--data-dir`, so the helper uses the same folder as the app.
    pub fn current() -> std::io::Result<Self> {
        let exe = std::env::current_exe()?;
        #[allow(unused_mut)]
        let mut args = Vec::new();
        #[cfg(feature = "test-hooks")]
        {
            let own: Vec<OsString> = std::env::args_os().collect();
            if let Some(i) = own.iter().position(|a| a == "--data-dir")
                && let Some(dir) = own.get(i + 1)
            {
                args.push("--data-dir".into());
                args.push(dir.clone());
            }
        }
        Ok(Self::new(exe, args))
    }
}

/// Open and show helpers running now.
static LAUNCHES: AtomicUsize = AtomicUsize::new(0);

/// One of the `MAX_LAUNCHES` open or show helpers allowed at a time. Given to `run`, it is released when that helper
/// has exited (also when the app stopped waiting for it).
pub struct LaunchSlot(());

impl LaunchSlot {
    /// `None` when `MAX_LAUNCHES` helpers are still running.
    pub fn take() -> Option<Self> {
        if LAUNCHES.fetch_add(1, Ordering::AcqRel) >= MAX_LAUNCHES {
            LAUNCHES.fetch_sub(1, Ordering::AcqRel);
            return None;
        }
        Some(Self(()))
    }
}

impl Drop for LaunchSlot {
    fn drop(&mut self) {
        LAUNCHES.fetch_sub(1, Ordering::AcqRel);
    }
}

/// A job object that kills its processes when it is dropped (or when the app ends), and lets the programs they start
/// leave it.
pub struct Job(HANDLE);

// SAFETY: a job handle may be used and closed from any thread.
unsafe impl Send for Job {}
// SAFETY: as above; the calls made through `&Job` are thread-safe Win32 calls.
unsafe impl Sync for Job {}

impl Job {
    pub fn new() -> std::io::Result<Self> {
        // SAFETY: a new unnamed job; its handle is owned by the returned value (closed in Drop).
        unsafe {
            let job = Self(CreateJobObjectW(None, None)?);
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )?;
            Ok(job)
        }
    }

    pub fn assign(&self, child: &std::process::Child) -> std::io::Result<()> {
        // SAFETY: both handles are open for the duration of the call.
        unsafe { AssignProcessToJobObject(self.0, HANDLE(child.as_raw_handle()))? };
        Ok(())
    }

    /// Ends every process in the job (not the programs that left it).
    pub fn terminate(&self, code: u32) {
        // SAFETY: the job handle is open.
        let _ = unsafe { TerminateJobObject(self.0, code) };
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: the handle is owned here; closing the last handle kills what is still in the job.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// How long an open or show helper may take in all before it is killed.
pub const LAUNCH_DEADLINE: Duration = Duration::from_secs(5 * 60);

/// How one helper run behaves.
#[derive(Default)]
pub struct Options {
    /// Keep the helper's input open until it has answered: the dialog helper exits when it closes, so a dialog never
    /// outlives the app. Open and show close it at once (a launch is finished even if the app quits).
    pub keep_input_open: bool,
    /// Held until the helper has exited.
    pub slot: Option<LaunchSlot>,
    /// Killed when it is still running after this long (open and show: `LAUNCH_DEADLINE`; the dialog has none).
    pub deadline: Option<Duration>,
}

/// Hands `outcome` to a command that may have stopped waiting for it, and logs it (codes only, never a name or a
/// path): a problem of the helper or of Windows always, and any answer but success when nobody was waiting any
/// more, since the page was already answered and the log is the only place left for it.
pub fn deliver(tx: &mpsc::Sender<Outcome>, outcome: Outcome, what: &str, log: &dyn Fn(&str)) {
    let line = outcome.log_line(what);
    match tx.send(outcome) {
        Ok(()) => {
            if let Some(line) = line {
                log(&line);
            }
        }
        Err(mpsc::SendError(outcome)) => {
            if let Some(line) = outcome.late_log_line(what) {
                log(&line);
            }
        }
    }
}

/// Starts a helper for `request` and returns at once. `done` is called on the helper's thread with the outcome as
/// soon as the helper has answered, ended without an answer, or could not be started. Returns false when that thread
/// could not be started (then `done` is never called).
pub fn run(
    helper: Helper,
    request: Request,
    options: Options,
    done: impl FnOnce(Outcome) + Send + 'static,
) -> bool {
    std::thread::Builder::new()
        .name("shell-helper".into())
        .spawn(move || serve_one(&helper, &request, options, done))
        .is_ok()
}

fn serve_one(helper: &Helper, request: &Request, options: Options, done: impl FnOnce(Outcome)) {
    let Options {
        keep_input_open,
        slot,
        deadline,
    } = options;
    let mut command = Command::new(&helper.exe);
    // A known folder as the current one (never wherever the app was started from).
    if let Some(dir) = helper.exe.parent() {
        command.current_dir(dir);
    }
    let spawned = command
        .arg(FLAG)
        .args(&helper.args)
        .envs(helper.env.iter().map(|(k, v)| (k, v)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(e) => {
            done(Outcome::NotStarted {
                os_error: e.raw_os_error(),
            });
            return;
        }
    };
    // In its job before it is told anything: until the request arrives it only waits for its input.
    let job = match Job::new().and_then(|job| job.assign(&child).map(|()| Arc::new(job))) {
        Ok(job) => job,
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            done(Outcome::NotStarted {
                os_error: e.raw_os_error(),
            });
            return;
        }
    };
    let watchdog = match deadline.map(|limit| start_watchdog(&job, limit)) {
        Some(None) => {
            drop(job); // kills it
            let _ = child.wait();
            done(Outcome::NotStarted { os_error: None });
            return;
        }
        Some(Some(stop)) => Some(stop),
        None => None,
    };
    // The dialog, and the programs Windows starts for the helper, may come to the front (the app has the foreground
    // when the user clicked; the helper would not).
    // SAFETY: a plain call with the helper's process id.
    let _ = unsafe { AllowSetForegroundWindow(child.id()) };
    let mut input = child.stdin.take();
    if let Some(stdin) = input.as_mut() {
        // A helper that died at once is found below, when its reply is missing.
        let _ = stdin
            .write_all(&protocol::to_line(request))
            .and_then(|()| stdin.flush());
    }
    if !keep_input_open {
        drop(input.take());
    }
    let read = child.stdout.take().map(|out| {
        // Only the first line is read, never "until the end": the end may come late or never.
        protocol::read_line(&mut BufReader::new(out), protocol::MAX_REPLY)
    });
    let outcome = match read {
        Some(Ok(line)) => {
            protocol::parse_reply(&line, request).map_or(Outcome::Garbled, Outcome::Reply)
        }
        Some(Err(LineError::TooLong)) => Outcome::Garbled,
        Some(Err(LineError::Empty | LineError::Io)) | None => {
            let exit_code = child.wait().ok().and_then(|s| s.code());
            Outcome::Stopped { exit_code }
        }
    };
    if outcome == Outcome::Garbled {
        // It does not do what it should: it is not left running.
        let _ = child.kill();
    }
    done(outcome);
    drop(input);
    let _ = child.wait();
    drop(watchdog);
    drop(job);
    drop(slot);
}

/// The end of an open or show helper run, wherever it arrives (also after the command stopped waiting): when the
/// helper ended without an answer, a Windows prompt it owned may have left `owner` disabled, so `repair` gets the
/// owner (the app posts `enable_owner` to its main thread); then the outcome is delivered and logged (`deliver`).
pub fn finish_launch(
    tx: &mpsc::Sender<Outcome>,
    outcome: Outcome,
    what: &str,
    owner: isize,
    log: &dyn Fn(&str),
    repair: &dyn Fn(isize),
) {
    if outcome.owner_may_be_stuck() && owner != 0 {
        repair(owner);
    }
    deliver(tx, outcome, what, log);
}

/// Kills the job's processes when `limit` passes before the returned sender is dropped. `None` when the watchdog
/// thread could not be started.
fn start_watchdog(job: &Arc<Job>, limit: Duration) -> Option<mpsc::Sender<()>> {
    let (stop, stopped) = mpsc::channel::<()>();
    let job = Arc::clone(job);
    std::thread::Builder::new()
        .name("shell-helper-deadline".into())
        .spawn(move || {
            if stopped.recv_timeout(limit) == Err(mpsc::RecvTimeoutError::Timeout) {
                job.terminate(EXIT_DEADLINE);
            }
        })
        .ok()
        .map(|_| stop)
}

/// Enables `owner` again after a dialog helper ended without an answer (a modal dialog disables its owner, and a
/// helper that died could not enable it). Only a window of this process. Call it on the main thread: it sends a
/// message to the window.
pub fn enable_owner(owner: isize) {
    if owner == 0 {
        return;
    }
    let hwnd = HWND(owner as *mut core::ffi::c_void);
    // SAFETY: plain window calls on a handle that is checked to be a window of this process first.
    unsafe {
        let mut pid = 0_u32;
        if IsWindow(Some(hwnd)).as_bool()
            && GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) != 0
            && pid == std::process::id()
        {
            let _ = EnableWindow(hwnd, true);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::helper::protocol::{Failure, Reply};
    use std::cell::RefCell;

    /// An open or show helper that died may have left the widget disabled by a Windows prompt it owned: the owner is
    /// repaired, also when the answer comes after the app stopped waiting.
    #[test]
    fn a_launch_that_ended_without_an_answer_gets_its_owner_enabled_again() {
        let cases = [
            (Outcome::Stopped { exit_code: Some(4) }, 77, Some(77)),
            (Outcome::Garbled, 77, Some(77)),
            (Outcome::Stopped { exit_code: None }, 0, None),
            (Outcome::Reply(Reply::Done {}), 77, None),
            (
                Outcome::Reply(Reply::failed(Failure::Launch { code: 5 })),
                77,
                None,
            ),
            (Outcome::NotStarted { os_error: Some(2) }, 77, None),
        ];
        for late in [false, true] {
            for (outcome, owner, expected) in cases.clone() {
                let (tx, rx) = mpsc::channel();
                if late {
                    drop(rx);
                } else {
                    std::mem::forget(rx);
                }
                let repaired = RefCell::new(None);
                let lines = RefCell::new(Vec::new());
                finish_launch(
                    &tx,
                    outcome.clone(),
                    "opening a file",
                    owner,
                    &|l| lines.borrow_mut().push(l.to_owned()),
                    &|o| *repaired.borrow_mut() = Some(o),
                );
                assert_eq!(*repaired.borrow(), expected, "{outcome:?} late={late}");
                if late && outcome != Outcome::Reply(Reply::Done {}) {
                    assert_eq!(lines.borrow().len(), 1, "{outcome:?}");
                }
            }
        }
    }
}
