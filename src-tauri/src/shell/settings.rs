//! `window.json`: window placement and a few shell settings, stored locally in the app's local data folder.
//! It is read before anything else starts (the window needs it to appear in the right place), so it is a small
//! separate file: a damaged file can never keep the window from showing. Writes are atomic (temp file + rename).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::geometry::SavedPlacement;
use super::state::Visible;

const VERSION: u32 = 1;
pub const FILE_NAME: &str = "window.json";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WindowSettings {
    pub version: u32,
    pub widget: Option<SavedPlacement>,
    pub pill: Option<SavedPlacement>,
    pub last_visible: Visible,
    pub theme: String,
    /// Autostart is switched on once at first run of an installed build; after that the user's choice stands.
    pub autostart_initialized: bool,
}

impl Default for WindowSettings {
    fn default() -> Self {
        Self {
            version: VERSION,
            widget: None,
            pill: None,
            last_visible: Visible::Widget,
            theme: "glass".to_owned(),
            autostart_initialized: false,
        }
    }
}

pub fn path_in(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

/// Loads the settings. A missing file gives defaults; an unreadable or invalid file is moved aside as
/// `window.json.corrupt` and defaults are used, so startup never fails because of it.
pub fn load(path: &Path) -> WindowSettings {
    let Ok(text) = fs::read_to_string(path) else {
        return WindowSettings::default();
    };
    match serde_json::from_str::<WindowSettings>(&text) {
        Ok(settings) => settings,
        Err(_) => {
            let _ = fs::rename(path, path.with_extension("json.corrupt"));
            WindowSettings::default()
        }
    }
}

/// Writes the settings atomically.
pub fn save(path: &Path, settings: &WindowSettings) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(settings)?)?;
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("dgc-settings-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_file_gives_defaults() {
        let dir = temp_dir("missing");
        assert_eq!(load(&path_in(&dir)), WindowSettings::default());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn round_trip() {
        let dir = temp_dir("roundtrip");
        let path = path_in(&dir);
        let settings = WindowSettings {
            widget: Some(SavedPlacement {
                monitor: "DISPLAY1".into(),
                dx: 10.5,
                dy: 20.0,
                w: 1200.0,
                h: 660.0,
            }),
            last_visible: Visible::Pill,
            theme: "washi".into(),
            autostart_initialized: true,
            ..WindowSettings::default()
        };
        save(&path, &settings).unwrap();
        assert_eq!(load(&path), settings);
        assert!(
            !path.with_extension("json.tmp").exists(),
            "the temp file is gone after the rename"
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_corrupt_file_is_moved_aside_and_defaults_are_used() {
        let dir = temp_dir("corrupt");
        let path = path_in(&dir);
        fs::write(&path, "{ this is not json").unwrap();
        assert_eq!(load(&path), WindowSettings::default());
        assert!(path.with_extension("json.corrupt").exists());
        assert!(!path.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn unknown_or_missing_fields_do_not_break_loading() {
        let dir = temp_dir("fields");
        let path = path_in(&dir);
        fs::write(&path, r#"{"theme":"black","somethingNew":1}"#).unwrap();
        let loaded = load(&path);
        assert_eq!(loaded.theme, "black");
        assert_eq!(loaded.last_visible, Visible::Widget);
        let _ = fs::remove_dir_all(dir);
    }
}
