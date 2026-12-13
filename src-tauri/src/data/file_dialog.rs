//! The Windows file-open dialog for "Attach files" (BUILD_V1.md 4.14): `IFileOpenDialog`, several files at once,
//! owned by the widget window. The page never sees a path; the caller turns the paths into tokens.
//!
//! Threading (BUILD_V1.md 4.13): the dialog runs on its own short-lived thread with its own COM apartment, never on
//! the main thread, and the main thread never waits for it. While it is open Windows disables the owner (the widget),
//! as for any modal dialog; that is a message the dialog thread sends to the main thread, which always answers. No
//! lock is held while the dialog is open (only one dialog at a time is enforced with an atomic flag).

use std::os::windows::ffi::OsStringExt;
use std::path::PathBuf;

use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance,
    CoInitializeEx, CoTaskMemFree, CoUninitialize,
};
use windows::Win32::UI::Shell::{
    FOS_ALLOWMULTISELECT, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR,
    FOS_PATHMUSTEXIST, FileOpenDialog, IFileOpenDialog, SIGDN_FILESYSPATH,
};
use windows::core::{HRESULT, w};

/// Uninitialises COM on the dialog thread when the dialog is done (after every COM object was released).
struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: paired with the successful CoInitializeEx on this thread.
        unsafe { CoUninitialize() };
    }
}

/// Shows the dialog and returns the chosen file paths (empty when cancelled). Blocks until it closes: call it on a
/// thread of its own. `owner` is the widget's window handle as a number (0: no owner).
pub fn choose_files(owner: isize) -> Result<Vec<PathBuf>, String> {
    // SAFETY: COM is initialised for this thread only and uninitialised by `Apartment` when this function returns.
    let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    if init.is_err() {
        return Err(format!("COM could not start ({:#x})", init.0));
    }
    let _apartment = Apartment;
    // Every COM object below is dropped before `_apartment`.
    show(owner)
}

fn show(owner: isize) -> Result<Vec<PathBuf>, String> {
    let text = |e: windows::core::Error| format!("{:#x}", e.code().0);
    // SAFETY: plain COM calls on an object created on this thread; the strings returned by the shell are freed with
    // CoTaskMemFree as documented.
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).map_err(text)?;
        let options = dialog.GetOptions().map_err(text)?;
        dialog
            .SetOptions(
                options
                    | FOS_ALLOWMULTISELECT
                    | FOS_FILEMUSTEXIST
                    | FOS_PATHMUSTEXIST
                    | FOS_FORCEFILESYSTEM
                    | FOS_NOCHANGEDIR,
            )
            .map_err(text)?;
        dialog.SetTitle(w!("Attach files")).map_err(text)?;
        let owner = (owner != 0).then_some(HWND(owner as *mut core::ffi::c_void));
        if let Err(e) = dialog.Show(owner) {
            if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
                return Ok(Vec::new());
            }
            return Err(text(e));
        }
        let items = dialog.GetResults().map_err(text)?;
        let count = items.GetCount().map_err(text)?;
        let mut paths = Vec::with_capacity(count as usize);
        for i in 0..count {
            let Ok(item) = items.GetItemAt(i) else {
                continue;
            };
            let Ok(name) = item.GetDisplayName(SIGDN_FILESYSPATH) else {
                continue;
            };
            // Kept as UTF-16 (a Windows name need not be valid Unicode).
            let path = std::ffi::OsString::from_wide(name.as_wide());
            CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
            paths.push(PathBuf::from(path));
        }
        Ok(paths)
    }
}
