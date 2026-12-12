//! The tray icon: left click hides or shows everything, the menu has Open, Launch at login and Quit.

use tauri::AppHandle;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

use super::autostart;
use super::controller;
use super::state::Trigger;

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let installed = autostart::installed_release();
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let login_text = if installed {
        "Launch at login"
    } else {
        "Launch at login (installed app only)"
    };
    let login = CheckMenuItem::with_id(
        app,
        "autostart",
        login_text,
        installed,
        autostart::enabled(),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&open, &login, &PredefinedMenuItem::separator(app)?, &quit],
    )?;

    let login_item = login.clone();
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip(match controller::build_info() {
            Some(build) => format!("Desktop Glass Calendar (test build {build})"),
            None => "Desktop Glass Calendar".to_owned(),
        })
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open" => controller::trigger(app, Trigger::TrayOpen),
            "autostart" => {
                autostart::set_enabled(!autostart::enabled());
                // Show the real state, which may differ when Windows' startup settings override it.
                let _ = login_item.set_checked(autostart::enabled());
            }
            "quit" => controller::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                controller::trigger(tray.app_handle(), Trigger::TrayLeftClick);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}
