//! The data commands the page calls (permissions in `build.rs` and `capabilities/default.json`; typed wrappers in
//! `src/lib/api.ts`).
//!
//! Every command is `async`: Tauri runs synchronous commands on the main thread, and database or disk work must never
//! run there (BUILD_V1.md 4.14). The work runs on Tauri's blocking pool through `Data::with`; the async part only
//! awaits it. After a change the command emits `events-changed`, `calendars-changed` or `settings-changed` to the
//! page; emitting only posts a message and never waits for the main thread.

use tauri::{AppHandle, Emitter, Manager};

use super::Data;
use super::attach::{self, Attachments};
use super::db;
use super::error::{DataError, Result};
use super::model::{
    Calendar, DataStatus, Event, EventCheck, EventInput, Note, OccurrenceList, PickedFiles,
    Reminder, Settings, SettingsPatch, UpdatedEvent,
};
use super::open;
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

/// Runs blocking work that needs the database and the attachment folders on Tauri's blocking pool.
async fn run_files<R, F>(app: &AppHandle, f: F) -> Result<R>
where
    R: Send + 'static,
    F: FnOnce(&Data, &Attachments) -> Result<R> + Send + 'static,
{
    let data = app.state::<Data>().inner().clone();
    let att = app.state::<Attachments>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || f(&data, &att))
        .await
        .map_err(|_| DataError::internal("the database task stopped"))?
}

fn log(line: &str) {
    crate::shell::app_log::line(line);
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

/// Saves a new event; `input.attachments` may add chosen files (tokens) and copy existing attachments (Duplicate).
#[tauri::command]
pub async fn create_event(app: AppHandle, input: EventInput) -> Result<Event> {
    let saved = run_files(&app, move |data, att| {
        attach::save(data, att, None, &input, &log)
    })
    .await?;
    emit(&app, EVENTS_CHANGED);
    Ok(saved.event)
}

/// Saves the whole series; `input.attachments` may also remove this event's attachments.
#[tauri::command]
pub async fn update_event(app: AppHandle, id: i64, input: EventInput) -> Result<UpdatedEvent> {
    let updated = run_files(&app, move |data, att| {
        attach::save(data, att, Some(id), &input, &log)
    })
    .await?;
    emit(&app, EVENTS_CHANGED);
    Ok(updated)
}

/// The same validation as saving `input` over event `id` (or a new event), the start and end in the system zone,
/// and how many deleted occurrences the save would bring back. Writes nothing.
#[tauri::command]
pub async fn check_event(app: AppHandle, id: Option<i64>, input: EventInput) -> Result<EventCheck> {
    run_files(&app, move |data, att| {
        attach::check(data, att, id, &input, &time::system_zone())
    })
    .await
}

#[tauri::command]
pub async fn delete_event(app: AppHandle, id: i64) -> Result<()> {
    run_files(&app, move |data, att| attach::delete(data, att, id, &log)).await?;
    emit(&app, EVENTS_CHANGED);
    Ok(())
}

/// "Attach files": the core shows the Windows file dialog, owned by the widget, and remembers the chosen paths. The
/// page gets a token, the name and the size of each file (and the ones that cannot be attached, with the reason).
/// Cancel gives empty lists. Only one dialog at a time.
///
/// The dialog runs in a shell helper process (BUILD_V1.md 4.15), started and read on a thread of its own; the main
/// thread never waits for it and no lock is held while it is open. While it is open the widget is disabled (it is a
/// modal dialog), the tray keeps working: hiding to the tray hides the widget but leaves the dialog on screen, and the
/// files chosen afterwards still arrive; collapsing to the pill can only come from the system (Show desktop), and the
/// dialog stays owned by the same window; Quit closes the helper's input, so the helper and its dialog exit, and
/// nothing has been copied yet. A helper that cannot start, dies or answers nonsense is an error for the page, and
/// the widget is enabled again in case the dead dialog left it disabled.
#[tauri::command]
pub async fn pick_attachments(app: AppHandle) -> Result<PickedFiles> {
    use crate::helper::client::{self, Helper, Options};
    use crate::helper::protocol::{self, Outcome, Reply, Request};
    let att = app.state::<Attachments>().inner().clone();
    let guard = att
        .begin_dialog()
        .ok_or_else(|| DataError::invalid("The file dialog is already open."))?;
    // The handle remembered at start: asking the window for it would wait for the main thread.
    let owner = crate::shell::controller::widget_hwnd(&app);
    let helper = Helper::current().map_err(|_| DataError::internal(DIALOG_NOT_STARTED))?;
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let main = app.clone();
    let started = client::run(
        helper,
        Request::Pick {
            owner: owner as i64,
        },
        Options {
            keep_input_open: true,
            slot: None,
            deadline: None,
        },
        move |outcome| {
            if outcome.owner_may_be_stuck() && owner != 0 {
                // A window call: posted to the main thread, never waited for.
                let _ = main.run_on_main_thread(move || client::enable_owner(owner));
            }
            drop(guard); // the next dialog may open once this one has closed
            if let Some(line) = outcome.log_line("the file dialog") {
                log(&line);
            }
            let picked = match outcome {
                Outcome::Reply(Reply::Picked { paths }) => {
                    Ok(att.register(protocol::picked_paths(paths)))
                }
                Outcome::NotStarted { .. } => Err(DataError::internal(DIALOG_NOT_STARTED)),
                Outcome::Stopped { .. } | Outcome::Garbled => Err(DataError::internal(
                    "The file dialog stopped unexpectedly. No files were added.",
                )),
                Outcome::Reply(_) => {
                    Err(DataError::internal("The file dialog could not be opened."))
                }
            };
            let _ = tx.blocking_send(picked);
        },
    );
    if !started {
        return Err(DataError::internal(DIALOG_NOT_STARTED));
    }
    rx.recv()
        .await
        .unwrap_or_else(|| Err(DataError::internal("The file dialog stopped.")))
}

const DIALOG_NOT_STARTED: &str = "The file dialog could not be started.";

/// Test builds only: the same answer as `pick_attachments` for the given paths, without the dialog.
#[cfg(feature = "test-hooks")]
#[tauri::command]
pub async fn test_pick_attachments(app: AppHandle, paths: Vec<String>) -> Result<PickedFiles> {
    run_files(&app, move |_, att| {
        Ok(att.register(paths.into_iter().map(Into::into).collect()))
    })
    .await
}

/// Opens an attachment with its default app. Only types for which `get_event` reports `canOpen` open; anything else
/// is refused ('invalid'), and so is a file that is not an ordinary file in its event's folder. A missing file is
/// named in the error; an unknown id is 'notFound'. Test builds record the request and launch nothing.
#[tauri::command]
pub async fn open_attachment(app: AppHandle, id: i64) -> Result<()> {
    launch_attachment(&app, id, open::Kind::Open).await
}

/// Selects an attachment in Explorer ("Show in folder"); never runs it. The same checks as `open_attachment`, except
/// the type.
#[tauri::command]
pub async fn show_attachment(app: AppHandle, id: i64) -> Result<()> {
    launch_attachment(&app, id, open::Kind::Show).await
}

async fn launch_attachment(app: &AppHandle, id: i64, kind: open::Kind) -> Result<()> {
    // The app's own checks (the database row, the stored name, the type, the file in its folder); the helper repeats
    // every one of them that does not need the database before it hands the file to Windows.
    let target = run_files(app, move |data, att| {
        open::locate(data, att.store(), id, kind)
    })
    .await?;
    #[cfg(feature = "test-hooks")]
    {
        drop(target);
        open::record(kind, id);
        Ok(())
    }
    #[cfg(not(feature = "test-hooks"))]
    {
        use crate::helper::client::{self, Helper, LaunchSlot, Options};
        use crate::helper::protocol::Request;
        let open::Target {
            file_name,
            event_id,
            stored_name,
            hold,
            ..
        } = target;
        // The helper opens and pins the file itself.
        drop(hold);
        let slot = LaunchSlot::take().ok_or_else(open::busy_error)?;
        let not_started = || DataError::internal("cannot start opening the file");
        let helper = Helper::current().map_err(|_| not_started())?;
        // Windows' prompts (SmartScreen, "how do you want to open") are owned by the widget. The handle remembered at
        // start: asking the window for it would wait for the main thread.
        let widget = crate::shell::controller::widget_hwnd(app);
        let owner = widget as i64;
        let request = match kind {
            open::Kind::Open => Request::Open {
                event_id,
                stored_name,
                owner,
            },
            open::Kind::Show => Request::Show {
                event_id,
                stored_name,
                owner,
            },
        };
        let what = if kind == open::Kind::Open {
            "opening a file"
        } else {
            "showing a file"
        };
        let (tx, rx) = std::sync::mpsc::channel();
        let options = Options {
            keep_input_open: false,
            slot: Some(slot),
            deadline: Some(client::LAUNCH_DEADLINE),
        };
        // The outcome is logged where it arrives, also when it comes after the wait below (the page cannot be told
        // then: it was already answered, and the command contract has no later message).
        // A helper that died (or was killed at its deadline) may leave the widget disabled by a prompt it owned: it
        // is enabled again on the main thread, as for the dialog (posted, never waited for).
        let main = app.clone();
        if !client::run(helper, request, options, move |outcome| {
            client::finish_launch(&tx, outcome, what, widget, &log, &|owner| {
                let _ = main.run_on_main_thread(move || client::enable_owner(owner));
            });
        }) {
            return Err(not_started());
        }
        let answer =
            tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(open::LAUNCH_WAIT))
                .await
                .map_err(|_| DataError::internal("the open task stopped"))?;
        match answer {
            Ok(outcome) => open::helper_result(kind, &outcome, &file_name),
            // Still starting the app: it is left to finish on its own (the helper exits when Windows answers).
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Ok(()),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                Err(DataError::internal("opening the file stopped"))
            }
        }
    }
}

/// Test builds only: the open and show requests that passed every check, oldest first (nothing was launched).
#[cfg(feature = "test-hooks")]
#[tauri::command]
pub async fn test_opened() -> Vec<open::OpenRequest> {
    open::recorded()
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

/// The Tasks note (BUILD_V1.md 4.10), sanitised.
#[tauri::command]
pub async fn get_note(app: AppHandle) -> Result<Note> {
    run(&app, |conn| db::get_note(conn)).await
}

/// Sanitises and stores the note; returns it as stored, so the page can compare. Too long: 'invalid' with a message,
/// and nothing is stored. No event: the page that saved it is the only one showing it.
#[tauri::command]
pub async fn set_note(app: AppHandle, html: String) -> Result<Note> {
    run(&app, move |conn| db::set_note(conn, &html)).await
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
            let files = attach::Store::new(&data_dir);
            let recovered = matches!(
                opened,
                super::store::Opened::Ready {
                    recovery: Some(_),
                    ..
                }
            );
            if ready {
                // Before any command can save: leftovers of an interrupted save go to the trash.
                files.sweep_staging(log);
            }
            if let super::store::Opened::Ready {
                conn,
                recovery: None,
            } = &opened
            {
                // Moves to the trash that a crash or a locked file left unfinished. Not after a recovery: the journal
                // is kept for a later start.
                files.replay_journal(conn, log);
            }
            data.finish(opened);
            emit(&app, EVENTS_CHANGED);
            // The daily backup and pruning run after the commands already work (from a second connection).
            if ready {
                super::store::after_ready(&data_dir, log, &clock, recovered);
                // Like the backups: nothing is cleared on a start that recovered, so a restored backup can still be
                // repaired from the trash.
                if !recovered {
                    files.clean_trash(time::now_second(), log);
                }
            }
        });
    if spawned.is_err() {
        crate::shell::app_log::line("data: cannot start the thread that opens the database");
        fallback.finish(super::store::Opened::Failed);
    }
}
