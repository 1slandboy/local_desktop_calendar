//! Whether other windows are on top of ours: what decides if a tray click brings the widget forward or hides it.
//!
//! Only windows that the widget can be brought in front of count. Always-on-top windows (the taskbar, its overflow
//! flyout, game and GPU overlays) stay above whatever it does, so counting them would mean a click never hides it.

use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GW_HWNDPREV, GWL_EXSTYLE, GetWindow, GetWindowLongPtrW, GetWindowRect,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
};

/// Overlaps thinner than this (physical px) are two windows touching, not one covering the other.
const MIN_OVERLAP: i32 = 16;

fn overlaps(a: &RECT, b: &RECT) -> bool {
    let width = a.right.min(b.right) - a.left.max(b.left);
    let height = a.bottom.min(b.bottom) - a.top.max(b.top);
    width >= MIN_OVERLAP && height >= MIN_OVERLAP
}

/// The part of a window that is really drawn: without the invisible resize borders of normal windows.
fn bounds(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    // SAFETY: the attribute writes one RECT into `rect`.
    let drawn = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            std::ptr::from_mut(&mut rect).cast(),
            size_of::<RECT>() as u32,
        )
    };
    if drawn.is_ok() {
        return Some(rect);
    }
    // SAFETY: plain query writing into `rect`.
    unsafe { GetWindowRect(hwnd, &mut rect) }
        .is_ok()
        .then_some(rect)
}

fn cloaked(hwnd: HWND) -> bool {
    let mut value = 0_u32;
    // SAFETY: the attribute writes one DWORD into `value`.
    let read = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            std::ptr::from_mut(&mut value).cast(),
            size_of::<u32>() as u32,
        )
    };
    read.is_ok() && value != 0
}

fn covers(other: HWND, ours: &RECT) -> bool {
    // SAFETY: plain queries about a window handle.
    unsafe {
        if !IsWindowVisible(other).as_bool() || IsIconic(other).as_bool() {
            return false;
        }
        let ex = GetWindowLongPtrW(other, GWL_EXSTYLE) as u32;
        if ex & (WS_EX_TOPMOST.0 | WS_EX_TRANSPARENT.0) != 0 {
            return false;
        }
        let mut pid = 0_u32;
        GetWindowThreadProcessId(other, Some(&mut pid));
        if pid == std::process::id() {
            return false;
        }
    }
    !cloaked(other) && bounds(other).is_some_and(|theirs| overlaps(ours, &theirs))
}

/// True when a window the widget could be raised above overlaps it from above.
pub fn is_covered(hwnd: HWND) -> bool {
    let Some(ours) = bounds(hwnd) else {
        return false;
    };
    // SAFETY: walking the z-order upwards from our own window.
    let mut above = unsafe { GetWindow(hwnd, GW_HWNDPREV) };
    while let Ok(other) = above {
        if covers(other, &ours) {
            return true;
        }
        // SAFETY: as above.
        above = unsafe { GetWindow(other, GW_HWNDPREV) };
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn an_overlap_counts_only_when_it_is_more_than_an_edge() {
        let ours = rect(100, 100, 500, 400);
        assert!(overlaps(&ours, &rect(0, 0, 2000, 2000)), "maximized");
        assert!(overlaps(&ours, &rect(450, 350, 900, 900)), "a corner");
        assert!(!overlaps(&ours, &rect(500, 100, 900, 400)), "side by side");
        assert!(
            !overlaps(&ours, &rect(495, 100, 900, 400)),
            "touching by 5 px"
        );
        assert!(!overlaps(&ours, &rect(600, 600, 900, 900)), "apart");
    }
}
