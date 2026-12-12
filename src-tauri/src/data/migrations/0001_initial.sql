-- Migration 0001: the first schema (BUILD_V1.md 4.14). Runs inside one transaction; `user_version` is set by the
-- runner. Every table is STRICT, so a value of the wrong type is refused by SQLite itself, not only by the core.
--
-- Dates are 'YYYY-MM-DD', local date-times 'YYYY-MM-DDTHH:MM' (no seconds), instants are Unix seconds (UTC).

CREATE TABLE calendars (
  id       INTEGER PRIMARY KEY,
  name     TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  color    TEXT    NOT NULL CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  position INTEGER NOT NULL,
  hidden   INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))
) STRICT;

INSERT INTO calendars (id, name, color, position) VALUES
  (1, 'Work',     '#6ec1ff', 0),
  (2, 'Personal', '#6fe3a0', 1),
  (3, 'Family',   '#c79bff', 2),
  (4, 'Errand',   '#ffb86b', 3);

-- Default pop-up notifications per calendar; they are copied into new events only.
CREATE TABLE calendar_reminders (
  id          INTEGER PRIMARY KEY,
  calendar_id INTEGER NOT NULL REFERENCES calendars (id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  amount      INTEGER NOT NULL CHECK (amount BETWEEN 0 AND 999),
  unit        TEXT    NOT NULL CHECK (unit IN ('minutes', 'hours', 'days', 'weeks'))
) STRICT;
CREATE INDEX calendar_reminders_by_calendar ON calendar_reminders (calendar_id, position);

INSERT INTO calendar_reminders (calendar_id, position, amount, unit) VALUES
  (1, 0, 10, 'minutes'),
  (2, 0, 10, 'minutes'),
  (3, 0, 10, 'minutes'),
  (4, 0, 10, 'minutes');

-- One row per event or series. The local start/end with their zones are the truth; start_utc/end_utc are derived
-- copies (NULL for all-day events, which are floating dates). last_date is the last day (in the start zone) that any
-- occurrence can touch, NULL when the series never ends. Range queries search events_by_start and filter on
-- last_date (an index on last_date or calendar_id would not be used).
CREATE TABLE events (
  id              INTEGER PRIMARY KEY,
  uid             TEXT    NOT NULL UNIQUE CHECK (length(uid) BETWEEN 1 AND 100),
  calendar_id     INTEGER NOT NULL REFERENCES calendars (id),
  title           TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  color           TEXT    CHECK (color IS NULL
                                 OR color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  location        TEXT    NOT NULL DEFAULT '' CHECK (length(location) <= 500),
  description     TEXT    NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  all_day         INTEGER NOT NULL CHECK (all_day IN (0, 1)),
  start_local     TEXT    NOT NULL,
  end_local       TEXT    NOT NULL,
  tz_start        TEXT,
  tz_end          TEXT,
  start_utc       INTEGER,
  end_utc         INTEGER,
  repeat_freq     TEXT    CHECK (repeat_freq IS NULL OR repeat_freq IN ('daily', 'weekly', 'monthly', 'yearly')),
  repeat_interval INTEGER NOT NULL DEFAULT 1 CHECK (repeat_interval BETWEEN 1 AND 99),
  -- Bit 0 = Sunday ... bit 6 = Saturday; weekly series only (never 0 there), 0 otherwise.
  repeat_weekdays INTEGER NOT NULL DEFAULT 0 CHECK (repeat_weekdays BETWEEN 0 AND 127),
  repeat_until    TEXT,
  repeat_count    INTEGER CHECK (repeat_count IS NULL OR repeat_count BETWEEN 1 AND 999),
  last_date       TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK (all_day = 1 AND length(start_local) = 10 AND length(end_local) = 10
           AND tz_start IS NULL AND tz_end IS NULL AND start_utc IS NULL AND end_utc IS NULL
      OR all_day = 0 AND length(start_local) = 16 AND length(end_local) = 16
           AND tz_start IS NOT NULL AND tz_end IS NOT NULL AND start_utc IS NOT NULL AND end_utc IS NOT NULL
           AND end_utc > start_utc),
  CHECK (repeat_until IS NULL OR repeat_count IS NULL),
  CHECK (repeat_freq IS NOT NULL
      OR repeat_interval = 1 AND repeat_weekdays = 0 AND repeat_until IS NULL AND repeat_count IS NULL),
  CHECK ((repeat_freq = 'weekly') = (repeat_weekdays <> 0))
) STRICT;
CREATE INDEX events_by_start ON events (start_local);

-- Deleted occurrences of a series ("Delete this one"): the occurrence's start date in the event's start zone.
CREATE TABLE event_exceptions (
  event_id        INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  occurrence_date TEXT    NOT NULL CHECK (length(occurrence_date) = 10),
  PRIMARY KEY (event_id, occurrence_date)
) STRICT, WITHOUT ROWID;

CREATE TABLE event_reminders (
  id       INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  amount   INTEGER NOT NULL CHECK (amount BETWEEN 0 AND 999),
  unit     TEXT    NOT NULL CHECK (unit IN ('minutes', 'hours', 'days', 'weeks'))
) STRICT;
CREATE INDEX event_reminders_by_event ON event_reminders (event_id, position);

-- Files copied into attachments\<event-id>\ (the copying itself comes in a later step).
CREATE TABLE attachments (
  id          INTEGER PRIMARY KEY,
  event_id    INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  file_name   TEXT    NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  stored_name TEXT    NOT NULL CHECK (length(stored_name) BETWEEN 1 AND 255),
  size        INTEGER NOT NULL CHECK (size >= 0),
  created_at  INTEGER NOT NULL,
  UNIQUE (event_id, stored_name)
) STRICT;

-- UI settings kept in the database (view, selected date, accent). Keys are allow-listed by the core.
CREATE TABLE settings (
  key   TEXT NOT NULL PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 64),
  value TEXT NOT NULL CHECK (length(value) <= 1000)
) STRICT, WITHOUT ROWID;

-- The Tasks note: exactly one row.
CREATE TABLE note (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  html       TEXT    NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO note (id) VALUES (1);
