//! The glass effect with a health check and an automatic fallback to the opaque theme tint.
//!
//! The effect is native acrylic through DWM. It is only reliably engaged by a hide-then-show right after the
//! window is first shown (undocumented behaviour, see BUILD_V1.md). Whether the blur really engaged cannot be
//! proven from inside the app for every wallpaper, so the check covers everything that can be verified: the
//! Windows build, the transparency setting, DWM composition, every call succeeding and the backdrop type reading
//! back as acrylic. If any of it fails the page switches to the opaque tint. A silent flat fallback colour also
//! looks like a tinted solid panel, because the page tint is drawn on top.

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::Graphics::Dwm::DwmIsCompositionEnabled;
use windows::Win32::UI::WindowsAndMessaging::{
    SW_HIDE, SW_SHOWNA, SendMessageW, ShowWindow, WM_NCACTIVATE,
};

use super::{backdrop, osinfo, transparency};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OffReason {
    /// Windows 10 or older: square corners and the opaque tint (not officially supported).
    OldWindows,
    TransparencyOff,
    CompositionOff,
    DwmCallFailed,
    ReadbackMismatch,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GlassMode {
    On,
    Off(OffReason),
}

impl GlassMode {
    pub const fn is_on(self) -> bool {
        matches!(self, Self::On)
    }
    /// Short text for logs and the page.
    pub const fn describe(self) -> &'static str {
        match self {
            Self::On => "on",
            Self::Off(OffReason::OldWindows) => "off: Windows 10 or older",
            Self::Off(OffReason::TransparencyOff) => "off: transparency effects are turned off",
            Self::Off(OffReason::CompositionOff) => "off: DWM composition is off",
            Self::Off(OffReason::DwmCallFailed) => "off: a DWM call failed",
            Self::Off(OffReason::ReadbackMismatch) => {
                "off: the backdrop did not read back as acrylic"
            }
        }
    }
}

/// CSS radius of the window corners in logical pixels: Windows 11's rounded corner is 8 px at 100 % scaling
/// (the same logical size at any DPI); older Windows has square corners.
pub fn corner_radius_css() -> u32 {
    if osinfo::build_number() >= osinfo::WINDOWS_11_MIN_BUILD {
        8
    } else {
        0
    }
}

/// Applies the shape and the glass. Returns the mode the page should show.
pub fn apply(hwnd: HWND, dark: bool) -> GlassMode {
    let build = osinfo::build_number();
    if build >= osinfo::WINDOWS_11_MIN_BUILD {
        let _ = backdrop::set_round_corner(hwnd);
    }
    let _ = backdrop::hide_frame_colours(hwnd);
    if build < osinfo::SYSTEM_BACKDROP_MIN_BUILD {
        return GlassMode::Off(OffReason::OldWindows);
    }
    if !transparency::enabled() {
        let _ = backdrop::clear_backdrop(hwnd);
        return GlassMode::Off(OffReason::TransparencyOff);
    }
    // SAFETY: plain query with no arguments.
    if !unsafe { DwmIsCompositionEnabled() }.is_ok_and(|enabled| enabled.as_bool()) {
        return GlassMode::Off(OffReason::CompositionOff);
    }
    if backdrop::apply_acrylic(hwnd, dark).is_err() {
        return GlassMode::Off(OffReason::DwmCallFailed);
    }
    verify(hwnd)
}

/// Reads the backdrop type back: it must still be acrylic.
pub fn verify(hwnd: HWND) -> GlassMode {
    if backdrop::backdrop_type(hwnd) == Some(backdrop::DWMSBT_TRANSIENTWINDOW) {
        GlassMode::On
    } else {
        GlassMode::Off(OffReason::ReadbackMismatch)
    }
}

/// The wake-up that makes DWM engage the backdrop: hide the window and show it again without activating it.
/// Undocumented; a size change, topmost toggle, show-window flag or frame change do not work.
pub fn wake_up(hwnd: HWND) {
    // SAFETY: plain window-management calls on a window owned by this process.
    unsafe {
        let _ = ShowWindow(hwnd, SW_HIDE);
        let _ = ShowWindow(hwnd, SW_SHOWNA);
    }
}

/// Tells DWM to treat this window as active, without giving it the keyboard focus. A window shown in the background
/// (a login start, or a start while Windows keeps the focus elsewhere) gets no such message, and the wake-up alone
/// then leaves a flat panel: measured on Windows 11 build 26300, this message followed by `wake_up` engages the
/// blur while another window keeps the focus. It only reaches this process's own window.
pub fn look_active(hwnd: HWND) {
    // SAFETY: a plain message to a window owned by this process.
    unsafe { SendMessageW(hwnd, WM_NCACTIVATE, Some(WPARAM(1)), Some(LPARAM(0))) };
}
