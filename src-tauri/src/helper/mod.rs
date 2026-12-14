//! The shell helper process (BUILD_V1.md 4.15). The Windows file dialog, opening an attachment and "Show in folder"
//! load Windows shell code that stays in the process, so they run in a short-lived helper: the same exe started with
//! `--shell-helper`. It does one job and exits, and the memory goes with it.
//!
//! The helper branches off in `run()` before anything else of the app: no Tauri, no WebView2, no single instance, no
//! autostart, no app.log, no database. It talks only through its standard input and output (private pipes; no
//! sockets, ports or named pipes): one request, one reply (`protocol`).
//!
//! - `serve`: the helper's side.
//! - `client`: the app's side (starting a helper, the answer, the launch cap).

pub mod protocol;

#[cfg(target_os = "windows")]
pub mod client;
#[cfg(target_os = "windows")]
mod serve;

/// The first argument that makes the exe a shell helper.
pub const FLAG: &str = "--shell-helper";

/// Whether this process was started as a shell helper: `FLAG` is its first argument.
pub fn requested(args: &[std::ffi::OsString]) -> bool {
    args.get(1).is_some_and(|a| a == FLAG)
}

/// Runs the helper when this process is one and returns its exit code; `None` for the app. Call it first thing.
#[cfg(target_os = "windows")]
pub fn run_if_requested() -> Option<i32> {
    let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    requested(&args).then(|| serve::main(&args))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_first_argument_makes_a_helper() {
        let args = |list: &[&str]| -> Vec<std::ffi::OsString> {
            list.iter().map(std::ffi::OsString::from).collect()
        };
        assert!(requested(&args(&["app.exe", "--shell-helper"])));
        assert!(requested(&args(&["app.exe", "--shell-helper", "x"])));
        assert!(!requested(&args(&["app.exe"])));
        assert!(!requested(&args(&[
            "app.exe",
            "--autostarted",
            "--shell-helper"
        ])));
        assert!(!requested(&args(&["app.exe", "--shell-helper=1"])));
        assert!(!requested(&args(&["app.exe", "--Shell-Helper"])));
    }

    /// The helper's own code never reaches the parts of the app it must not touch (BUILD_V1.md 4.15). Together with
    /// `run()` calling it before anything else, and the end-to-end tests in `tests/shell_helper.rs`.
    #[cfg(target_os = "windows")]
    #[test]
    fn the_helper_never_reaches_the_database_autostart_the_log_or_tauri() {
        let source = include_str!("serve.rs").replace("\r\n", "\n");
        let code: String = source
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for forbidden in [
            "rusqlite",
            "Connection",
            "store::",
            "db::",
            "Data::",
            "commands::",
            "autostart",
            "app_log",
            "settings",
            "tauri::Builder",
            "single_instance",
            "AppHandle",
            "Attachments",
            "TcpStream",
            "UdpSocket",
            "TcpListener",
            "CreateNamedPipe",
            // The helper does not build the Tauri context (it only needs the identifier, a constant).
            "generate_context",
            "context()",
            "identifier()",
        ] {
            assert!(!code.contains(forbidden), "serve.rs uses {forbidden}");
        }
        let lib = include_str!("../lib.rs").replace("\r\n", "\n");
        let run = &lib[lib.find("pub fn run()").expect("run()")..];
        let body = &run[..run.find("\n}\n").expect("end of run()")];
        let branch = body
            .find("helper::run_if_requested()")
            .expect("run() starts the helper");
        // Nothing of the app comes before the branch.
        for later in ["run_app", "scrub_debug_port_env", "install_test_panic_log"] {
            assert!(
                body.find(later).is_none_or(|at| at > branch),
                "{later} runs before the helper branch"
            );
        }
    }

    /// The helper finds the data folder the way Tauri's `app_local_data_dir` does: the user's local app data folder
    /// plus the identifier.
    #[cfg(target_os = "windows")]
    #[test]
    fn the_helper_finds_the_same_data_folder_as_the_app() {
        let local = serve::local_app_data().expect("local app data");
        if let Some(env) = std::env::var_os("LOCALAPPDATA") {
            assert_eq!(
                local.to_string_lossy().to_lowercase(),
                std::path::PathBuf::from(env)
                    .to_string_lossy()
                    .to_lowercase()
            );
        }
        // This build's identifier (the test builds' own come from their --config).
        assert!(crate::IDENTIFIER.starts_with("app.desktopglasscalendar"));
    }
}
