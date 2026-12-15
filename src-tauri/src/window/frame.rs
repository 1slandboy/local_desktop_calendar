//! Borderless frame: the client area covers the whole window and Windows paints no caption or border, plus the
//! window events the shell needs (minimize, settings and display changes).
//!
//! A Tauri "undecorated" window keeps caption and frame styles that DWM paints once a system backdrop is on.
//! Handling the non-client messages ourselves removes that; the style bits are stripped separately (see style.rs).

use std::sync::OnceLock;

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    WM_ACTIVATE, WM_DISPLAYCHANGE, WM_ENDSESSION, WM_NCACTIVATE, WM_NCCALCSIZE, WM_NCPAINT,
    WM_QUERYENDSESSION, WM_SETTINGCHANGE, WM_SIZE, WM_SYSCOMMAND,
};

const SUBCLASS_ID: usize = 0x4447_4331;
const SC_MINIMIZE: usize = 0xF020;
const SIZE_MINIMIZED: usize = 1;
const WM_DWMCOMPOSITIONCHANGED: u32 = 0x031E;

/// Window events the shell reacts to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hook {
    /// Minimize, including Show desktop.
    Minimize,
    /// A system setting changed (transparency effects, theme colours).
    SettingsChanged,
    /// Monitors or resolution changed.
    DisplayChanged,
    /// DWM composition changed.
    CompositionChanged,
    /// The window became the active window.
    Activated,
    /// Windows is shutting down or signing the user out.
    SessionEnding,
    /// Windows asks whether the session may end (`WM_QUERYENDSESSION`). The handler runs synchronously, before the
    /// answer, which stays the default one (yes).
    QueryEndSession,
}

type Handler = Box<dyn Fn(Hook) + Send + Sync>;
static HANDLER: OnceLock<Handler> = OnceLock::new();

fn notify(hook: Hook) {
    if let Some(handler) = HANDLER.get() {
        handler(hook);
    }
}

unsafe extern "system" fn subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    match msg {
        // Returning 0 with wParam TRUE makes the client rectangle the whole window rectangle.
        WM_NCCALCSIZE if wparam.0 != 0 => LRESULT(0),
        WM_NCPAINT => LRESULT(0),
        // Always "active" for the frame; lParam -1 tells Windows not to repaint it on focus changes.
        // SAFETY: forwarding to the next handler with the window's own handle.
        WM_NCACTIVATE => unsafe { DefSubclassProc(hwnd, msg, WPARAM(1), LPARAM(-1)) },
        WM_SYSCOMMAND if wparam.0 & 0xFFF0 == SC_MINIMIZE => {
            notify(Hook::Minimize);
            LRESULT(0)
        }
        WM_SIZE if wparam.0 == SIZE_MINIMIZED => {
            notify(Hook::Minimize);
            // SAFETY: forwarding unchanged to the next handler.
            unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
        }
        WM_ACTIVATE if wparam.0 & 0xFFFF != 0 => {
            notify(Hook::Activated);
            // SAFETY: forwarding unchanged to the next handler.
            unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
        }
        WM_QUERYENDSESSION => {
            notify(Hook::QueryEndSession);
            // SAFETY: forwarding unchanged to the next handler, so the answer stays the default TRUE.
            unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
        }
        WM_ENDSESSION if wparam.0 != 0 => {
            notify(Hook::SessionEnding);
            // SAFETY: forwarding unchanged to the next handler.
            unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
        }
        WM_SETTINGCHANGE => {
            notify(Hook::SettingsChanged);
            // SAFETY: forwarding unchanged to the next handler.
            unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
        }
        WM_DISPLAYCHANGE => {
            notify(Hook::DisplayChanged);
            // SAFETY: forwarding unchanged to the next handler.
            unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
        }
        WM_DWMCOMPOSITIONCHANGED => {
            notify(Hook::CompositionChanged);
            // SAFETY: forwarding unchanged to the next handler.
            unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
        }
        // SAFETY: forwarding unchanged to the next handler.
        _ => unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) },
    }
}

/// Installs the frame handling and the event handler (once). Returns whether the subclass was installed.
pub fn install(hwnd: HWND, handler: impl Fn(Hook) + Send + Sync + 'static) -> bool {
    let _ = HANDLER.set(Box::new(handler));
    // SAFETY: the callback has the SUBCLASSPROC signature and lives for the whole process.
    unsafe { SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, 0).as_bool() }
}
