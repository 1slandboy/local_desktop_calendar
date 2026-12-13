//! Hands a checked attachment to Windows (BUILD_V1.md 4.7, decided at step 6): `ShellExecuteExW` opens it with its
//! default app, `SHOpenFolderAndSelectItems` selects it in Explorer (never running it). No plugin.
//!
//! Not compiled into test builds (`test-hooks`): they record the request and launch nothing (`open::record`).
//! Every check happens before, in `open::locate`; this file only launches.
//!
//! Threading (BUILD_V1.md 4.13): each launch runs on its own short-lived thread with its own single-threaded COM
//! apartment, never on the main thread, and nothing waits for it holding a lock. The command waits for the answer on
//! a blocking-pool thread for at most `open::LAUNCH_WAIT`; a slower launch is left to finish on its own.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    ILFree, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, SHOpenFolderAndSelectItems,
    SHParseDisplayName, ShellExecuteExW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::PCWSTR;

use super::open::{Hold, Kind, MAX_LAUNCHES};

/// Launches running now.
static RUNNING: AtomicUsize = AtomicUsize::new(0);

struct Slot;

impl Drop for Slot {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Why a launch did not start.
pub enum NotStarted {
    /// `MAX_LAUNCHES` are already running.
    Busy,
    /// The thread could not be started.
    Thread,
}

/// Starts the launch on its own thread. The receiver gets `Ok(())` or the Win32 error code. `hold` (the checked
/// handles of the file and its folders) moves into the thread and is released only once Windows has answered, even
/// when the command has stopped waiting, so the file cannot be swapped between the check and the launch.
pub fn spawn(
    kind: Kind,
    path: PathBuf,
    hold: Hold,
    owner: isize,
) -> Result<mpsc::Receiver<Result<(), u32>>, NotStarted> {
    if RUNNING.fetch_add(1, Ordering::AcqRel) >= MAX_LAUNCHES {
        RUNNING.fetch_sub(1, Ordering::AcqRel);
        return Err(NotStarted::Busy);
    }
    let slot = Slot;
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("open-attachment".into())
        .spawn(move || {
            let _slot = slot;
            let answer = launch(kind, &path, owner);
            drop(hold); // only now may the file or its folders change
            let _ = tx.send(answer);
        })
        .map(|_| rx)
        .map_err(|_| NotStarted::Thread)
}

/// Uninitialises COM on the launch thread (after every COM object was released).
struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: paired with the successful CoInitializeEx on this thread.
        unsafe { CoUninitialize() };
    }
}

fn win32_code(e: &windows::core::Error) -> u32 {
    // HRESULT_FROM_WIN32 keeps the Win32 code in the low 16 bits.
    (e.code().0 as u32) & 0xffff
}

/// The real launch. Blocks until Windows has taken the request: call it on a thread of its own.
fn launch(kind: Kind, path: &std::path::Path, owner: isize) -> Result<(), u32> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: COM is initialised for this thread only and uninitialised by `Apartment` when this function returns.
    let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    if init.is_err() {
        return Err((init.0 as u32) & 0xffff);
    }
    let _apartment = Apartment;
    match kind {
        Kind::Open => {
            let mut info = SHELLEXECUTEINFOW {
                cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
                // No error boxes (the page shows the message); wait for the hand-over, as this thread ends next.
                // No SEE_MASK_NOZONECHECKS: Windows' checks of the "from the internet" mark stay on.
                fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
                hwnd: HWND(owner as *mut core::ffi::c_void),
                // The type's default verb.
                lpVerb: PCWSTR::null(),
                lpFile: PCWSTR(wide.as_ptr()),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            // SAFETY: `info` is fully initialised and `wide` (NUL-terminated) outlives the call.
            unsafe { ShellExecuteExW(&raw mut info) }.map_err(|e| win32_code(&e))
        }
        Kind::Show => {
            let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            // SAFETY: `wide` is NUL-terminated and outlives the call; the item list is freed with ILFree below.
            unsafe {
                SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &raw mut pidl, 0, None)
                    .map_err(|e| win32_code(&e))?;
                // No children: `pidl` is the file itself, selected in its folder.
                let shown = SHOpenFolderAndSelectItems(pidl, None, 0).map_err(|e| win32_code(&e));
                ILFree(Some(pidl));
                shown
            }
        }
    }
}
