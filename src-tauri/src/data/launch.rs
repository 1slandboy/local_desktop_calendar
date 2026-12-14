//! Hands a checked attachment to Windows (BUILD_V1.md 4.7, decided at step 6): `ShellExecuteExW` opens it with its
//! default app, `SHOpenFolderAndSelectItems` selects it in Explorer (never running it). No plugin.
//!
//! It runs only in the shell helper process (BUILD_V1.md 4.15, `helper::serve`), never in the app: the Windows shell
//! code it loads goes away when the helper exits. Not compiled into test builds (`test-hooks`): they record the
//! request and launch nothing. Every check happens before (`open::checked_location`, in the app and again in the
//! helper); this file only launches.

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

use super::open::Kind;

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

/// The real launch. Blocks until Windows has taken the request. `Err` is a Win32 error code.
pub fn launch(kind: Kind, path: &std::path::Path, owner: isize) -> Result<(), u32> {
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
