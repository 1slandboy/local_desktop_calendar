//! The system backdrop behind the transparent WebView (Windows 11 22H2+): Fluent acrylic through DWM, with the
//! native rounded corner. v1 officially targets Windows 11.

use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{
    DWMWINDOWATTRIBUTE, DwmExtendFrameIntoClientArea, DwmGetWindowAttribute, DwmSetWindowAttribute,
};
use windows::Win32::UI::Controls::MARGINS;

const DWMWA_USE_IMMERSIVE_DARK_MODE: DWMWINDOWATTRIBUTE = DWMWINDOWATTRIBUTE(20);
const DWMWA_WINDOW_CORNER_PREFERENCE: DWMWINDOWATTRIBUTE = DWMWINDOWATTRIBUTE(33);
const DWMWA_BORDER_COLOR: DWMWINDOWATTRIBUTE = DWMWINDOWATTRIBUTE(34);
const DWMWA_CAPTION_COLOR: DWMWINDOWATTRIBUTE = DWMWINDOWATTRIBUTE(35);
const DWMWA_SYSTEMBACKDROP_TYPE: DWMWINDOWATTRIBUTE = DWMWINDOWATTRIBUTE(38);

const DWMSBT_NONE: i32 = 1;
/// The transient-window backdrop is Fluent acrylic.
pub const DWMSBT_TRANSIENTWINDOW: i32 = 3;
/// `DWMWCP_ROUND`: the standard rounded corner (8 px at 100 % scaling).
const DWMWCP_ROUND: i32 = 2;
const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;

fn set_i32(hwnd: HWND, attribute: DWMWINDOWATTRIBUTE, value: i32) -> windows::core::Result<()> {
    // SAFETY: the pointer refers to a live i32 and the size matches.
    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            attribute,
            std::ptr::from_ref(&value).cast(),
            size_of::<i32>() as u32,
        )
    }
}

fn get_i32(hwnd: HWND, attribute: DWMWINDOWATTRIBUTE) -> Option<i32> {
    let mut value = 0_i32;
    // SAFETY: the pointer refers to a live i32 and the size matches.
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            attribute,
            std::ptr::from_mut(&mut value).cast(),
            size_of::<i32>() as u32,
        )
    }
    .ok()
    .map(|()| value)
}

/// The native rounded corner (Windows 11). Applied whether or not the glass is on, so the shape never changes.
pub fn set_round_corner(hwnd: HWND) -> windows::core::Result<()> {
    set_i32(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND)
}

/// Acrylic behind the whole client area; `dark` picks the dark or light recipe.
pub fn apply_acrylic(hwnd: HWND, dark: bool) -> windows::core::Result<()> {
    let margins = MARGINS {
        cxLeftWidth: -1,
        cxRightWidth: -1,
        cyTopHeight: -1,
        cyBottomHeight: -1,
    };
    // SAFETY: `margins` is valid for the call.
    unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins)? };
    set_i32(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, i32::from(dark))?;
    set_i32(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_TRANSIENTWINDOW)
}

/// Switches the dark or light recipe of an applied backdrop.
pub fn set_dark(hwnd: HWND, dark: bool) -> windows::core::Result<()> {
    set_i32(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, i32::from(dark))
}

/// Removes the backdrop (the page then draws the opaque tint).
pub fn clear_backdrop(hwnd: HWND) -> windows::core::Result<()> {
    set_i32(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_NONE)
}

/// The backdrop type Windows reports for the window (3 = acrylic), if readable.
pub fn backdrop_type(hwnd: HWND) -> Option<i32> {
    get_i32(hwnd, DWMWA_SYSTEMBACKDROP_TYPE)
}

/// Turns off the thin line Windows 11 draws around rounded windows, and the caption colour: the panel has no border.
pub fn hide_frame_colours(hwnd: HWND) -> bool {
    [DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR]
        .into_iter()
        .all(|attribute| set_i32(hwnd, attribute, DWMWA_COLOR_NONE as i32).is_ok())
}
