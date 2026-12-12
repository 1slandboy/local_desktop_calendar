//! Commands the page can call (see `build.rs` and `capabilities/default.json` for the permissions).

use tauri::AppHandle;

use super::controller::{self, ShellPayload};
use super::state::Trigger;

#[tauri::command]
pub fn shell_state(app: AppHandle) -> ShellPayload {
    controller::payload(&app)
}

/// The Hide (-) button: collapse to the pill.
#[tauri::command]
pub fn collapse(app: AppHandle) {
    controller::trigger(&app, Trigger::HideButton);
}

/// A click on the pill: back to the widget.
#[tauri::command]
pub fn expand(app: AppHandle) {
    controller::trigger(&app, Trigger::PillClick);
}

/// The page has painted the view of a pill <-> widget transition (see `transition.rs`).
#[tauri::command]
pub fn transition_ready(app: AppHandle, id: u64) {
    controller::transition_ready(&app, id);
}

#[tauri::command]
pub fn set_theme(app: AppHandle, theme: String) -> Result<(), String> {
    controller::set_theme(&app, &theme)
}

/// Test builds only: hide or show the whole window, like a tray left click.
#[cfg(feature = "test-hooks")]
#[tauri::command]
pub fn test_set_visibility(app: AppHandle, visible: bool) {
    let hidden = controller::payload(&app).state == super::state::ShellState::Hidden;
    if visible == hidden {
        controller::trigger(&app, Trigger::TrayLeftClick);
    }
}
