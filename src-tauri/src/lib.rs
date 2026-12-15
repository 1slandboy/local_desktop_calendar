//! Desktop Glass Calendar core.

pub mod data;
pub mod helper;
pub mod shell;

#[cfg(target_os = "windows")]
mod window;

/// Release builds never expose the WebView2 remote-debugging port, even when the environment asks for it.
/// Only a `test-hooks` build leaves the variable alone (the test scripts set it).
#[cfg(not(feature = "test-hooks"))]
fn scrub_debug_port_env() {
    const VAR: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    if std::env::var(VAR).is_ok_and(|v| v.contains("remote-debugging")) {
        // SAFETY: called first thing in run(), before any other thread is started.
        unsafe { std::env::remove_var(VAR) };
    }
}

#[cfg(feature = "test-hooks")]
fn scrub_debug_port_env() {}

/// Test builds only: release panics abort without a console, so append the message to a file.
#[cfg(feature = "test-hooks")]
fn install_test_panic_log() {
    if let Ok(path) = std::env::var("DGC_TEST_PANIC_LOG") {
        std::panic::set_hook(Box::new(move |info| {
            let _ = std::fs::write(
                &path,
                format!("{info}\n{}", std::backtrace::Backtrace::force_capture()),
            );
        }));
    }
}

pub fn run() {
    // The shell helper (BUILD_V1.md 4.15) branches off before anything else: no Tauri, WebView2, single instance,
    // autostart, app.log or database.
    #[cfg(target_os = "windows")]
    if let Some(code) = helper::run_if_requested() {
        std::process::exit(code);
    }
    scrub_debug_port_env();
    #[cfg(feature = "test-hooks")]
    install_test_panic_log();
    run_app();
}

/// The app's built-in configuration (the one place it is generated, so the assets are in the exe once).
fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

/// The app's identifier (`app.desktopglasscalendar`, or a test build's own): its data folder's name. Set by build.rs
/// from the same config as `context()`, so the shell helper need not build the context to know it.
pub(crate) const IDENTIFIER: &str = env!("DGC_IDENTIFIER");

#[cfg(target_os = "windows")]
fn run_app() {
    use shell::controller;
    use shell::state::Trigger;
    use tauri::{Manager, RunEvent, WindowEvent};

    let builder = tauri::Builder::default()
        // A second launch shows the running widget instead of starting another one.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            controller::on_second_launch(app);
        }));

    #[cfg(not(feature = "test-hooks"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        shell::commands::shell_state,
        shell::commands::collapse,
        shell::commands::expand,
        shell::commands::set_theme,
        shell::commands::transition_ready,
        data::commands::data_status,
        data::commands::list_occurrences,
        data::commands::get_event,
        data::commands::create_event,
        data::commands::update_event,
        data::commands::check_event,
        data::commands::pick_attachments,
        data::commands::open_attachment,
        data::commands::show_attachment,
        data::commands::delete_event,
        data::commands::delete_occurrence,
        data::commands::list_calendars,
        data::commands::set_calendar_hidden,
        data::commands::get_calendar_reminders,
        data::commands::set_calendar_reminders,
        data::commands::get_settings,
        data::commands::set_settings,
    ]);
    #[cfg(feature = "test-hooks")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        shell::commands::shell_state,
        shell::commands::collapse,
        shell::commands::expand,
        shell::commands::set_theme,
        shell::commands::transition_ready,
        shell::commands::test_set_visibility,
        shell::commands::test_memory_level,
        data::commands::test_pick_attachments,
        data::commands::test_opened,
        data::commands::data_status,
        data::commands::list_occurrences,
        data::commands::get_event,
        data::commands::create_event,
        data::commands::update_event,
        data::commands::check_event,
        data::commands::pick_attachments,
        data::commands::open_attachment,
        data::commands::show_attachment,
        data::commands::delete_event,
        data::commands::delete_occurrence,
        data::commands::list_calendars,
        data::commands::set_calendar_hidden,
        data::commands::get_calendar_reminders,
        data::commands::set_calendar_reminders,
        data::commands::get_settings,
        data::commands::set_settings,
    ]);

    builder
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = shell::data_dir(&handle)?;
            shell::app_log::init(&data_dir);
            shell::app_log::line(if std::env::args().any(|a| a == "--autostarted") {
                "start (at login)"
            } else {
                "start"
            });
            let mut settings = shell::settings::load(&shell::settings::path_in(&data_dir));
            #[cfg(feature = "test-hooks")]
            if let Ok(theme) = std::env::var("DGC_TEST_THEME") {
                settings.theme = theme;
            }
            let changed = shell::autostart::first_run_default(&mut settings);
            app.manage(controller::Shell::new(data_dir.clone(), settings.clone()));
            // The database opens on its own thread; the window does not wait for it (BUILD_V1.md 4.14).
            let data = data::Data::opening();
            app.manage(data.clone());
            app.manage(data::attach::Attachments::new(&data_dir));
            data::commands::open_in_background(&handle, data_dir.clone(), data);
            if changed {
                let _ = shell::settings::save(&shell::settings::path_in(&data_dir), &settings);
            }
            controller::prepare_window(&handle)?;
            shell::tray::build(&handle)?;

            if std::env::args().any(|a| a == "--autostarted") {
                // Login start: show the widget a little later, without taking the keyboard focus.
                #[allow(unused_mut)]
                let mut delay_ms: u64 = 6000;
                #[cfg(feature = "test-hooks")]
                if let Some(ms) = std::env::var("DGC_TEST_LOGIN_DELAY_MS")
                    .ok()
                    .and_then(|v| v.parse().ok())
                {
                    delay_ms = ms;
                }
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                    let h = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        controller::trigger(&h, Trigger::Startup { activate: false });
                    });
                });
            } else {
                controller::trigger(&handle, Trigger::Startup { activate: true });
            }
            // WebView2's memory target for the state the start ends in (BUILD_V1.md 4.16), once the page has loaded.
            controller::settle_memory_later(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                // The app runs until Quit: closing only collapses to the pill.
                api.prevent_close();
                controller::on_close_requested(window.app_handle());
            }
            WindowEvent::Moved(_)
            | WindowEvent::Resized(_)
            | WindowEvent::ScaleFactorChanged { .. } => {
                controller::on_geometry_changed(window.app_handle());
            }
            _ => {}
        })
        .build(context())
        .expect("error while building Desktop Glass Calendar")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                shell::app_log::line(if app.state::<controller::Shell>().is_quitting() {
                    "exit: tray Quit"
                } else {
                    "exit: the app closed"
                });
            }
            if let RunEvent::ExitRequested { api, code, .. } = event
                && code.is_none()
                && !app.state::<controller::Shell>().is_quitting()
            {
                // The last window going away must not end the app: it runs until Quit.
                api.prevent_exit();
            }
        });
}

#[cfg(not(target_os = "windows"))]
fn run_app() {
    tauri::Builder::default()
        .run(context())
        .expect("error while running Desktop Glass Calendar");
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_identifier_constant_is_the_configs() {
        assert_eq!(super::IDENTIFIER, super::context().config().identifier);
    }
}
