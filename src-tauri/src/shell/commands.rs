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

/// Test builds only: WebView2's memory usage target as it reports it now, and the changes the core made.
#[cfg(feature = "test-hooks")]
#[derive(serde::Serialize)]
pub struct MemoryLevelReport {
    /// "low" or "normal", or `None` when it could not be read (then `error` says why).
    pub level: Option<super::memory::Level>,
    pub error: Option<String>,
    pub changes: Vec<super::memory::Change>,
}

/// Test builds only. Async, so it runs off the main thread: the read-back is posted there and waited for here.
#[cfg(feature = "test-hooks")]
#[tauri::command]
pub async fn test_memory_level(app: AppHandle) -> MemoryLevelReport {
    use tauri::Manager;
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    let posted = app.run_on_main_thread(move || {
        let tx2 = tx.clone();
        if !super::memory::read_back(&handle, move |r| {
            let _ = tx2.send(r);
        }) {
            let _ = tx.send(Err("no window".into()));
        }
    });
    let result = match posted {
        Ok(()) => tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(std::time::Duration::from_secs(2))
                .unwrap_or_else(|_| Err("no answer".into()))
        })
        .await
        .unwrap_or_else(|_| Err("no answer".into())),
        Err(_) => Err("main thread unavailable".into()),
    };
    let changes = app.state::<controller::Shell>().memory().changes();
    match result {
        Ok(level) => MemoryLevelReport {
            level: Some(level),
            error: None,
            changes,
        },
        Err(e) => MemoryLevelReport {
            level: None,
            error: Some(e),
            changes,
        },
    }
}
