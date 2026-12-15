//! Types that cross the IPC boundary (camelCase JSON). Inputs refuse unknown fields; everything is validated in
//! `validate.rs` before it reaches the database. `src/lib/api.ts` mirrors these types.

use serde::{Deserialize, Serialize};

use super::repeat::Freq;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReminderUnit {
    Minutes,
    Hours,
    Days,
    Weeks,
}

impl ReminderUnit {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Minutes => "minutes",
            Self::Hours => "hours",
            Self::Days => "days",
            Self::Weeks => "weeks",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "minutes" => Some(Self::Minutes),
            "hours" => Some(Self::Hours),
            "days" => Some(Self::Days),
            "weeks" => Some(Self::Weeks),
            _ => None,
        }
    }
}

/// A pop-up notification: `amount` `unit` before the start.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reminder {
    pub amount: u32,
    pub unit: ReminderUnit,
}

/// A repeat rule as the editor sends it and as `get_event` returns it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Repeat {
    pub freq: Freq,
    #[serde(default = "one")]
    pub interval: u32,
    /// Weekly only: 0 = Sunday ... 6 = Saturday. Empty means the start's weekday (returned filled in).
    #[serde(default)]
    pub weekdays: Vec<u8>,
    /// Inclusive end date `YYYY-MM-DD` (in the event's start zone). Not together with `count`.
    #[serde(default)]
    pub until: Option<String>,
    /// Number of occurrences, counting the start and deleted ones. Not together with `until`.
    #[serde(default)]
    pub count: Option<u32>,
}

fn one() -> u32 {
    1
}

/// What the editor saves (create and update).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventInput {
    pub calendar_id: i64,
    pub title: String,
    /// One of the eight event colours, or `None` for the calendar's colour.
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub description: String,
    pub all_day: bool,
    /// All-day: `YYYY-MM-DD` (inclusive end). Timed: `YYYY-MM-DDTHH:MM`, local to `tz_start` / `tz_end`.
    pub start: String,
    pub end: String,
    /// IANA zones, required for timed events (`tz_end` defaults to `tz_start`), ignored for all-day events.
    #[serde(default)]
    pub tz_start: Option<String>,
    #[serde(default)]
    pub tz_end: Option<String>,
    #[serde(default)]
    pub repeat: Option<Repeat>,
    #[serde(default)]
    pub reminders: Vec<Reminder>,
    /// Files to attach, copy or remove with this save (BUILD_V1.md 4.14). Missing: no change.
    #[serde(default)]
    pub attachments: AttachmentChanges,
}

/// The attachment part of a save. The page never names a path: new files come as tokens from `pick_attachments`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentChanges {
    /// Tokens from `pick_attachments` (or `test_pick_attachments`).
    #[serde(default)]
    pub add: Vec<String>,
    /// Ids of existing attachments (of any event) to copy into this one (Duplicate).
    #[serde(default)]
    pub copy: Vec<i64>,
    /// Ids of this event's attachments to remove (`update_event` only).
    #[serde(default)]
    pub remove: Vec<i64>,
}

impl AttachmentChanges {
    pub fn is_empty(&self) -> bool {
        self.add.is_empty() && self.copy.is_empty() && self.remove.is_empty()
    }
}

/// A file chosen in the dialog: the page keeps the token and shows the name and size.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    pub token: String,
    pub name: String,
    pub size: u64,
}

/// A chosen file that cannot be attached, with a plain-language reason.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedFile {
    pub name: String,
    pub reason: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFiles {
    pub files: Vec<PickedFile>,
    pub skipped: Vec<SkippedFile>,
}

/// What `check_event` reports before a save.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventCheck {
    /// Timed events: the start and end in the system zone (`YYYY-MM-DDTHH:MM`). `None` for all-day events.
    pub your_start: Option<String>,
    pub your_end: Option<String>,
    /// Deleted occurrences that saving this input over the event would bring back (0 for a new event).
    pub clears_deleted: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: i64,
    pub file_name: String,
    pub size: i64,
    /// Whether `open_attachment` opens it (a common document, picture, audio, video or zip type); otherwise the page
    /// offers only "Show in folder". Decided by the core (`open::can_open`), the same rule the command enforces.
    pub can_open: bool,
}

/// A stored event or series, as the editor and the summary card need it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: i64,
    pub uid: String,
    pub calendar_id: i64,
    pub title: String,
    pub color: Option<String>,
    pub location: String,
    pub description: String,
    pub all_day: bool,
    /// As stored: local to the event's own zones (dates only for all-day events).
    pub start: String,
    pub end: String,
    pub tz_start: Option<String>,
    pub tz_end: Option<String>,
    pub repeat: Option<Repeat>,
    pub reminders: Vec<Reminder>,
    pub attachments: Vec<Attachment>,
    /// How many occurrences of the series were deleted ("Delete this one").
    pub deleted_occurrences: u32,
    /// Unix seconds.
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatedEvent {
    pub event: Event,
    /// Deleted occurrences that the save brought back, because the start or the repeat rule changed.
    pub cleared_occurrences: u32,
}

/// One occurrence in a queried range, in the PC's time zone.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Occurrence {
    pub event_id: i64,
    /// The occurrence's start date in the event's own start zone: pass it to `delete_occurrence`.
    pub occurrence_date: String,
    pub calendar_id: i64,
    pub title: String,
    /// The event's colour, or its calendar's.
    pub color: String,
    pub location: String,
    pub all_day: bool,
    /// All-day: `YYYY-MM-DD` with an inclusive end. Timed: `YYYY-MM-DDTHH:MM` in the system zone.
    pub start: String,
    pub end: String,
    pub repeating: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceList {
    pub occurrences: Vec<Occurrence>,
    /// True when the list was cut at the per-query limit (only a hostile amount of data gets there).
    pub truncated: bool,
    /// The system zone the times are in.
    pub time_zone: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub position: i64,
    pub hidden: bool,
    /// Default notifications for new events in this calendar.
    pub reminders: Vec<Reminder>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum View {
    Day,
    Week,
    Month,
}

impl View {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "day" => Some(Self::Day),
            "week" => Some(Self::Week),
            "month" => Some(Self::Month),
            _ => None,
        }
    }
}

/// UI settings kept in SQLite (the window placement and theme stay in `window.json`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub view: View,
    /// `YYYY-MM-DD`, or `None` for today.
    pub selected_date: Option<String>,
    pub accent: String,
}

/// The Tasks note (BUILD_V1.md 4.10). `html` is always sanitised; `''` when it has no visible text.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub html: String,
    /// Unix seconds of the last save; 0 when never saved.
    pub updated_at: i64,
}

/// Fields to change; missing fields keep their value.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsPatch {
    #[serde(default)]
    pub view: Option<View>,
    /// Missing: unchanged. `null`: back to today. A date: that date.
    #[serde(default, deserialize_with = "present")]
    pub selected_date: Option<Option<String>>,
    #[serde(default)]
    pub accent: Option<String>,
}

/// Tells a field that is present (even as `null`) from a missing one (`#[serde(default)]` gives `None`).
fn present<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// Whether the data commands can work (step 4 shows a message for the last three).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum DataStatus {
    Opening,
    /// `recovery` is set when the database was damaged or missing at start and was replaced.
    #[serde(rename_all = "camelCase")]
    Ready {
        recovery: Option<Recovery>,
    },
    #[serde(rename_all = "camelCase")]
    NewerVersion {
        found: i64,
        supported: i64,
    },
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RecoveryCause {
    /// The file failed its check or SQLite refused it.
    Damaged,
    /// `calendar.db` was missing or empty while backups (or its WAL / journal files) were there.
    Missing,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    pub cause: RecoveryCause,
    /// The new name of the damaged file (or of WAL / journal files left without their database), kept next to the
    /// new database. `None` when there was nothing to keep.
    pub kept_as: Option<String>,
    /// The backup that was restored, or `None` when no good backup existed and the app started empty.
    pub restored_from: Option<String>,
    /// When the restored backup was written (its modification time), `YYYY-MM-DDTHH:MM` in the system time zone.
    /// `None` when nothing was restored or the time could not be read.
    pub restored_at: Option<String>,
}
