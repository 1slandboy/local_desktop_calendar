//! Window style bits. A Tauri "undecorated" window still carries caption, system-menu, thick-frame and min/max
//! styles, which Windows paints (caption bar, buttons) once a system backdrop is applied, and a plain Alt tap
//! then freezes the window in the menu-key loop. The toolkit sets these bits again whenever it shows the window,
//! so they are stripped after every show.

use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GWL_STYLE, GetWindowLongPtrW, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SWP_NOZORDER, SetWindowLongPtrW, SetWindowPos, WS_CAPTION, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
    WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
};

const FRAME_BITS: u32 =
    WS_CAPTION.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0 | WS_THICKFRAME.0;

/// Removes the frame bits. Returns true when something changed.
pub fn strip_frame_bits(hwnd: HWND) -> bool {
    // SAFETY: plain style reads and writes on a window owned by this process.
    unsafe {
        let before = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        // A plain popup: no caption, system menu, thick frame or min/max boxes.
        let after = (before & !FRAME_BITS) | WS_POPUP.0;
        if after == before {
            return false;
        }
        SetWindowLongPtrW(hwnd, GWL_STYLE, after as isize);
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        true
    }
}
