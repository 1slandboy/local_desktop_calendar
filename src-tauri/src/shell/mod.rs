//! The widget shell: window state machine, placement, settings, tray, autostart and single instance.

pub mod geometry;
pub mod memory;
pub mod note_flush;
pub mod settings;
pub mod state;
pub mod transition;

#[cfg(target_os = "windows")]
pub mod app_log;
#[cfg(target_os = "windows")]
pub mod autostart;
#[cfg(target_os = "windows")]
pub mod commands;
#[cfg(target_os = "windows")]
pub mod controller;
#[cfg(target_os = "windows")]
pub mod tray;

/// Where `window.json` lives: the app's local data folder (never synced). Test builds accept `--data-dir <path>`.
#[cfg(target_os = "windows")]
pub fn data_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, Box<dyn std::error::Error>> {
    use tauri::Manager;
    #[cfg(feature = "test-hooks")]
    {
        let args: Vec<String> = std::env::args().collect();
        if let Some(i) = args.iter().position(|a| a == "--data-dir")
            && let Some(path) = args.get(i + 1)
        {
            return Ok(std::path::PathBuf::from(path));
        }
    }
    Ok(app.path().app_local_data_dir()?)
}
