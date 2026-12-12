//! Whole-window opacity for the pill <-> widget crossfade.
//!
//! A layered window with `LWA_ALPHA` fades the window as one card: the system blur, the tint and the page
//! content together (measured on Windows 11 build 26300: the blur stays engaged at opacity 255 afterwards).
//! The window stays layered once it has been set up.

use windows::Win32::Foundation::{COLORREF, HWND};
use windows::Win32::UI::WindowsAndMessaging::{
    GWL_EXSTYLE, GetWindowLongPtrW, LWA_ALPHA, SPI_GETCLIENTAREAANIMATION,
    SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SetLayeredWindowAttributes, SetWindowLongPtrW,
    SystemParametersInfoW, WS_EX_LAYERED,
};

/// Makes the window layered (once) and sets its opacity, 0 (invisible) to 255 (normal).
pub fn set_alpha(hwnd: HWND, alpha: u8) {
    // SAFETY: plain style and attribute calls on a window owned by this process.
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if ex & WS_EX_LAYERED.0 == 0 {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (ex | WS_EX_LAYERED.0) as isize);
        }
        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha, LWA_ALPHA);
    }
}

/// Whether Windows' "Animation effects" setting is on.
pub fn animations_enabled() -> bool {
    let mut on: i32 = 1;
    // SAFETY: `on` outlives the call and is the BOOL the query writes.
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some(std::ptr::from_mut(&mut on).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    ok.is_err() || on != 0
}
