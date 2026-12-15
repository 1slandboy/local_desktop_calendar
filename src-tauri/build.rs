/// The page may only call these commands (permissions are listed in capabilities/default.json).
const COMMANDS: &[&str] = &[
    "shell_state",
    "collapse",
    "expand",
    "set_theme",
    "transition_ready",
    "data_status",
    "list_occurrences",
    "get_event",
    "create_event",
    "update_event",
    "check_event",
    "pick_attachments",
    "open_attachment",
    "show_attachment",
    "delete_event",
    "delete_occurrence",
    "list_calendars",
    "set_calendar_hidden",
    "get_calendar_reminders",
    "set_calendar_reminders",
    "get_settings",
    "set_settings",
    "get_note",
    "set_note",
    "note_flush_done",
];
/// Test builds add the visibility command, the memory-target read-back, the attach-without-dialog command, the recorded open requests and the shutdown-query flush (permission in the test build's own capability).
const TEST_COMMANDS: &[&str] = &[
    "shell_state",
    "collapse",
    "expand",
    "set_theme",
    "transition_ready",
    "test_set_visibility",
    "test_memory_level",
    "test_pick_attachments",
    "test_opened",
    "test_query_end_session",
    "data_status",
    "list_occurrences",
    "get_event",
    "create_event",
    "update_event",
    "check_event",
    "pick_attachments",
    "open_attachment",
    "show_attachment",
    "delete_event",
    "delete_occurrence",
    "list_calendars",
    "set_calendar_hidden",
    "get_calendar_reminders",
    "set_calendar_reminders",
    "get_settings",
    "set_settings",
    "get_note",
    "set_note",
    "note_flush_done",
];

/// "2026-12-12 02:41 UTC" from the clock (no date crate needed).
fn utc_stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let (days, rem) = (secs / 86_400, secs % 86_400);
    // civil-from-days (Howard Hinnant)
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year}-{month:02}-{day:02} {:02}:{:02} UTC",
        rem / 3600,
        rem % 3600 / 60
    )
}

/// Test builds show which build they are: commit, "+changes" when the tree is dirty, and the build time.
fn build_info() -> String {
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
    };
    let commit = git(&["rev-parse", "--short", "HEAD"]).unwrap_or_else(|| "nogit".into());
    let dirty = git(&["status", "--porcelain"]).is_some_and(|s| !s.is_empty());
    format!(
        "{commit}{} · built {}",
        if dirty { "+changes" } else { "" },
        utc_stamp()
    )
}

/// The identifier of the Tauri config this build uses: `tauri.conf.json`, then `tauri.windows.conf.json`, then the
/// `--config` files the Tauri CLI passes in `TAURI_CONFIG` (merged the same way tauri-build merges them). The shell
/// helper finds the data folder from it without building the whole Tauri context.
fn identifier() -> String {
    let read = |text: &str| -> Option<String> {
        serde_json::from_str::<serde_json::Value>(text)
            .ok()?
            .get("identifier")?
            .as_str()
            .map(str::to_owned)
    };
    let mut id = read(&std::fs::read_to_string("tauri.conf.json").expect("tauri.conf.json"))
        .expect("tauri.conf.json has an identifier");
    if let Some(platform) = std::fs::read_to_string("tauri.windows.conf.json")
        .ok()
        .and_then(|t| read(&t))
    {
        id = platform;
    }
    if let Some(merged) = std::env::var("TAURI_CONFIG").ok().and_then(|t| read(&t)) {
        id = merged;
    }
    id
}

fn main() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=tauri.windows.conf.json");
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    println!("cargo:rustc-env=DGC_IDENTIFIER={}", identifier());
    let test_build = std::env::var_os("CARGO_FEATURE_TEST_HOOKS").is_some();
    if test_build {
        println!("cargo:rustc-env=DGC_BUILD_INFO={}", build_info());
        println!("cargo:rerun-if-changed=../dist");
        println!("cargo:rerun-if-changed=src");
    }
    if !test_build {
        // tauri-build keeps old generated permission files, and a release build would read this one.
        for name in [
            "test_set_visibility",
            "test_memory_level",
            "test_pick_attachments",
            "test_opened",
            "test_window_alpha",
            "test_cloak",
            "test_query_end_session",
        ] {
            let _ = std::fs::remove_file(format!("permissions/autogenerated/{name}.toml"));
        }
    }
    let commands = if test_build { TEST_COMMANDS } else { COMMANDS };
    let manifest = tauri_build::AppManifest::new().commands(commands);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build");
}
