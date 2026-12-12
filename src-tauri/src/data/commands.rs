//! The data commands the page calls (permissions in `build.rs` and `capabilities/default.json`; typed wrappers in
//! `src/lib/api.ts`).
//!
//! Every command is `async`: Tauri runs synchronous commands on the main thread, and database or disk work must never
//! run there (BUILD_V1.md 4.14). The work runs on Tauri's blocking pool through `Data::with`; the async part only
//! awaits it. After a change the command emits `events-changed`, `calendars-changed` or `settings-changed` to the
//! page; emitting only posts a message and never waits for the main thread.

use tauri::{AppHandle, Emitter, Manager};

use super::Data;
use super::db;
use super::error::{DataError, Result};
use super::model::{
    Calendar, DataStatus, Event, EventInput, OccurrenceList, Reminder, Settings, SettingsPatch,
    UpdatedEvent,
};
use super::time;

pub const EVENTS_CHANGED: &str = "events-changed";
pub const CALENDARS_CHANGED: &str = "calendars-changed";
pub const SETTINGS_CHANGED: &str = "settings-changed";

async fn run<R, F>(app: &AppHandle, f: F) -> Result<R>
where
    R: Send + 'static,
    F: FnOnce(&mut rusqlite::Connection) -> Result<R> + Send + 'static,
{
    let data = app.state::<Data>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || data.with(f))
        .await
        .map_err(|_| DataError::internal("the database task stopped"))?
}

fn emit(app: &AppHandle, event: &str) {
    let _ = app.emit(event, ());
}

/// Whether the database is usable (and whether it was recovered at start). Never waits.
#[tauri::command]
pub async fn data_status(app: AppHandle) -> DataStatus {
    app.state::<Data>().status()
}

/// Occurrences of the visible calendars overlapping the days `from..=to` (`YYYY-MM-DD`, at most 400 days), in the
/// system time zone.
#[tauri::command]
pub async fn list_occurrences(app: AppHandle, from: String, to: String) -> Result<OccurrenceList> {
    run(&app, move |conn| {
        db::list_occurrences(conn, &from, &to, &time::system_zone())
    })
    .await
}

#[tauri::command]
pub async fn get_event(app: AppHandle, id: i64) -> Result<Event> {
    run(&app, move |conn| db::get_event(conn, id)).await
}

#[tauri::command]
pub async fn create_event(app: AppHandle, input: EventInput) -> Result<Event> {
    let event = run(&app, move |conn| db::create_event(conn, &input)).await?;
    emit(&app, EVENTS_CHANGED);
    Ok(event)
}

#[tauri::command]
pub async fn update_event(app: AppHandle, id: i64, input: EventInput) -> Result<UpdatedEvent> {
    let updated = run(&app, move |conn| db::update_event(conn, id, &input)).await?;
    emit(&app, EVENTS_CHANGED);
    Ok(updated)
}

#[tauri::command]
pub async fn delete_event(app: AppHandle, id: i64) -> Result<()> {
    run(&app, move |conn| db::delete_event(conn, id)).await?;
    emit(&app, EVENTS_CHANGED);
    Ok(())
}

/// "Delete this one": `occurrence_date` is the `occurrenceDate` of an occurrence from `list_occurrences`.
#[tauri::command]
pub async fn delete_occurrence(app: AppHandle, id: i64, occurrence_date: String) -> Result<()> {
    run(&app, move |conn| {
        db::delete_occurrence(conn, id, &occurrence_date)
    })
    .await?;
    emit(&app, EVENTS_CHANGED);
    Ok(())
}

#[tauri::command]
pub async fn list_calendars(app: AppHandle) -> Result<Vec<Calendar>> {
    run(&app, |conn| db::list_calendars(conn)).await
}

#[tauri::command]
pub async fn set_calendar_hidden(app: AppHandle, id: i64, hidden: bool) -> Result<()> {
    run(&app, move |conn| db::set_calendar_hidden(conn, id, hidden)).await?;
    emit(&app, CALENDARS_CHANGED);
    emit(&app, EVENTS_CHANGED);
    Ok(())
}

#[tauri::command]
pub async fn get_calendar_reminders(app: AppHandle, id: i64) -> Result<Vec<Reminder>> {
    run(&app, move |conn| db::get_calendar_reminders(conn, id)).await
}

#[tauri::command]
pub async fn set_calendar_reminders(
    app: AppHandle,
    id: i64,
    reminders: Vec<Reminder>,
) -> Result<Vec<Reminder>> {
    let saved = run(&app, move |conn| {
        db::set_calendar_reminders(conn, id, &reminders)
    })
    .await?;
    emit(&app, CALENDARS_CHANGED);
    Ok(saved)
}

#[tauri::command]
pub async fn get_settings(app: AppHandle) -> Result<Settings> {
    run(&app, |conn| db::get_settings(conn)).await
}

#[tauri::command]
pub async fn set_settings(app: AppHandle, patch: SettingsPatch) -> Result<Settings> {
    let settings = run(&app, move |conn| db::set_settings(conn, &patch)).await?;
    let _ = app.emit(SETTINGS_CHANGED, settings.clone());
    Ok(settings)
}

/// Starts opening the database on its own thread; the window does not wait for it. Emits `events-changed` once it
/// is ready, so a page that asked too early loads again, then writes the daily backup on the same thread.
pub fn open_in_background(app: &AppHandle, data_dir: std::path::PathBuf, data: Data) {
    let app = app.clone();
    let fallback = data.clone();
    let spawned = std::thread::Builder::new()
        .name("data-open".into())
        .spawn(move || {
            let log = &crate::shell::app_log::line;
            let clock = super::store::Clock::now();
            let opened = super::store::open(&data_dir, log, &clock);
            let ready = matches!(opened, super::store::Opened::Ready { .. });
            let recovered = matches!(
                opened,
                super::store::Opened::Ready {
                    recovery: Some(_),
                    ..
                }
            );
            data.finish(opened);
            emit(&app, EVENTS_CHANGED);
            // The daily backup and pruning run after the commands already work (from a second connection).
            if ready {
                super::store::after_ready(&data_dir, log, &clock, recovered);
            }
        });
    if spawned.is_err() {
        crate::shell::app_log::line("data: cannot start the thread that opens the database");
        fallback.finish(super::store::Opened::Failed);
    }
}
