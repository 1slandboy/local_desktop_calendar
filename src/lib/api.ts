// Typed access to the Rust core. The UI never touches the database or the window directly: it calls these
// commands and listens for core events. In a plain browser (pnpm dev, Vitest, Playwright against the dev server)
// there is no core, so the in-memory stand-in from ./mock.ts is used; it exists only in dev builds.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createMockApi, initialFromUrl, mockOptionsFromUrl } from './mock';

/** The eight resize directions of a frameless window. */
export type ResizeDirection =
  'North' | 'South' | 'East' | 'West' | 'NorthEast' | 'NorthWest' | 'SouthEast' | 'SouthWest';
type TauriResizeDirection = Parameters<
  ReturnType<typeof getCurrentWindow>['startResizeDragging']
>[0];

export type ShellState = 'widget' | 'pill' | 'hidden';
export type Theme = 'glass' | 'white' | 'black' | 'washi';

export interface ShellInfo {
  state: ShellState;
  /** "on": native glass engaged. "off": draw the opaque tint. */
  glass: 'on' | 'off';
  glassDetail: string;
  /** CSS radius of the window corners in logical px (8 on Windows 11, 0 elsewhere). */
  cornerRadius: number;
  theme: Theme;
  /** Test builds only: which build this is. */
  build?: string | null;
  /** Set while the window is invisible for a pill <-> widget swap: draw the view, then call transitionReady(id). */
  transition?: number | null;
}

// ---------- data (mirrors src-tauri/src/data/model.rs) ----------
// Dates are 'YYYY-MM-DD'; local date-times are 'YYYY-MM-DDTHH:MM' (no seconds, no zone).

export type View = 'day' | 'week' | 'month';
export type Freq = 'daily' | 'weekly' | 'monthly' | 'yearly';
export type ReminderUnit = 'minutes' | 'hours' | 'days' | 'weeks';

/** A pop-up notification `amount` `unit` before the start (amount 0..999, at most 10 per event). */
export interface Reminder {
  amount: number;
  unit: ReminderUnit;
}

export interface Repeat {
  freq: Freq;
  /** 1..99 (default 1). */
  interval?: number;
  /** Weekly only: 0 = Sunday ... 6 = Saturday. Empty: the start's weekday (returned filled in). */
  weekdays?: number[];
  /** Inclusive end date, in the event's start zone. Not together with `count`. */
  until?: string | null;
  /** 1..999 occurrences, counting the start and deleted ones. Not together with `until`. */
  count?: number | null;
}

/** What the editor saves. */
export interface EventInput {
  calendarId: number;
  /** Required after trimming; at most 500 characters. */
  title: string;
  /** One of the eight event colours, or null for the calendar's colour. */
  color?: string | null;
  location?: string;
  description?: string;
  allDay: boolean;
  /** All-day: 'YYYY-MM-DD' (inclusive end). Timed: 'YYYY-MM-DDTHH:MM' local to tzStart / tzEnd. */
  start: string;
  end: string;
  /** IANA zones; required for timed events (tzEnd defaults to tzStart), ignored for all-day ones. */
  tzStart?: string | null;
  tzEnd?: string | null;
  repeat?: Repeat | null;
  reminders?: Reminder[];
  /** Files to attach, copy or remove with this save (at most 20 per event). Missing: no change. */
  attachments?: AttachmentChanges;
}

export interface AttachmentChanges {
  /** Tokens from pickAttachments. The page never names a path. */
  add?: string[];
  /** Ids of existing attachments to copy into this event (Duplicate). */
  copy?: number[];
  /** Ids of this event's attachments to remove (updateEvent only). */
  remove?: number[];
}

/** A file chosen in the core's dialog. */
export interface PickedFile {
  token: string;
  name: string;
  size: number;
}

export interface SkippedFile {
  name: string;
  reason: string;
}

export interface PickedFiles {
  files: PickedFile[];
  skipped: SkippedFile[];
}

/** What saving an input would do; nothing is written. */
export interface EventCheck {
  /** Timed events: 'YYYY-MM-DDTHH:MM' in the system zone. Null for all-day ones. */
  yourStart: string | null;
  yourEnd: string | null;
  /** Deleted occurrences the save would bring back (0 for a new event). */
  clearsDeleted: number;
}

export interface Attachment {
  id: number;
  fileName: string;
  size: number;
  /** false: the core will not open this type; offer "Show in folder" instead. */
  canOpen: boolean;
}

/** A stored event or series ("Event" would clash with the DOM type). */
export interface CalendarEvent {
  id: number;
  uid: string;
  calendarId: number;
  title: string;
  color: string | null;
  location: string;
  description: string;
  allDay: boolean;
  /** As stored, local to the event's own zones. */
  start: string;
  end: string;
  tzStart: string | null;
  tzEnd: string | null;
  repeat: Required<Repeat> | null;
  reminders: Reminder[];
  attachments: Attachment[];
  /** Occurrences removed with "Delete this one". A save that changes the start or the rule brings them back. */
  deletedOccurrences: number;
  /** Unix seconds. */
  createdAt: number;
  updatedAt: number;
}

export interface UpdatedEvent {
  event: CalendarEvent;
  /** How many deleted occurrences the save brought back (the start or the repeat rule changed). */
  clearedOccurrences: number;
}

/** One occurrence in a queried range, in the PC's time zone. */
export interface Occurrence {
  eventId: number;
  /** Start date in the event's own start zone: pass it to deleteOccurrence. */
  occurrenceDate: string;
  calendarId: number;
  title: string;
  /** The event's colour or its calendar's. */
  color: string;
  location: string;
  allDay: boolean;
  /** All-day: dates with an inclusive end. Timed: 'YYYY-MM-DDTHH:MM' in the system zone. */
  start: string;
  end: string;
  repeating: boolean;
}

export interface OccurrenceList {
  occurrences: Occurrence[];
  /** Cut at the per-query limit (only with a hostile amount of data). */
  truncated: boolean;
  /** The system zone the times are in. */
  timeZone: string;
}

export interface Calendar {
  id: number;
  name: string;
  color: string;
  position: number;
  hidden: boolean;
  /** Default notifications for new events in this calendar. */
  reminders: Reminder[];
}

export const ACCENTS = ['#0b6fe8', '#7a4dff', '#e0457b', '#17a673'] as const;
export type Accent = (typeof ACCENTS)[number];

export interface Settings {
  view: View;
  /** null: today. */
  selectedDate: string | null;
  accent: Accent;
}

/** Missing fields keep their value. `selectedDate: null` goes back to today. */
export interface SettingsPatch {
  view?: View;
  selectedDate?: string | null;
  accent?: Accent;
}

/** The Tasks note (BUILD_V1.md 4.10). `html` is already sanitised; '' when there is no visible text. */
export interface Note {
  html: string;
  /** Unix seconds of the last save; 0 when never saved. */
  updatedAt: number;
}

export interface Recovery {
  /** 'damaged': the file failed its check. 'missing': calendar.db was missing or empty while backups existed. */
  cause: 'damaged' | 'missing';
  /** The new name of the old files, kept next to the new database; null when there was nothing to keep. */
  keptAs: string | null;
  /** The restored backup, or null when the app started with an empty database. */
  restoredFrom: string | null;
  /** When the restored backup was made ('YYYY-MM-DDTHH:MM', local), if the core knows. */
  restoredAt: string | null;
}

export type DataStatus =
  | { state: 'opening' }
  | { state: 'ready'; recovery: Recovery | null }
  | { state: 'newerVersion'; found: number; supported: number }
  | { state: 'failed' };

/** What every data command rejects with. */
export interface DataError {
  kind: 'invalid' | 'notFound' | 'unavailable' | 'internal';
  message: string;
}

/** What a data command rejected with, as a DataError. Tauri rejects with a plain string when it cannot read the
 * arguments (wrong types, unknown fields): that is the caller's input, so it becomes kind 'invalid'. */
export function toDataError(e: unknown): DataError {
  if (isDataError(e)) return e;
  if (typeof e === 'string') return { kind: 'invalid', message: e };
  return { kind: 'internal', message: e instanceof Error ? e.message : String(e) };
}

/** invoke() for the data commands: every rejection is a DataError. */
function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(command, args).catch((e: unknown) => {
    throw toDataError(e);
  });
}

export function isDataError(e: unknown): e is DataError {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as DataError).kind === 'string' &&
    typeof (e as DataError).message === 'string'
  );
}

export interface Api {
  shellState(): Promise<ShellInfo>;
  /** The Hide (-) button: collapse to the pill. */
  collapse(): Promise<void>;
  /** A click on the pill: back to the widget. */
  expand(): Promise<void>;
  setTheme(theme: Theme): Promise<void>;
  /** The view of transition `id` is painted at the new size; the core can fade the window back in. */
  transitionReady(id: number): Promise<void>;
  onShellChanged(handler: (info: ShellInfo) => void): Promise<() => void>;
  startDragging(): Promise<void>;
  startResizeDragging(direction: ResizeDirection): Promise<void>;

  /** Whether the data commands can work. Never waits. */
  dataStatus(): Promise<DataStatus>;
  /** Occurrences of visible calendars overlapping the days from..to (inclusive, at most 400 days). */
  listOccurrences(from: string, to: string): Promise<OccurrenceList>;
  getEvent(id: number): Promise<CalendarEvent>;
  createEvent(input: EventInput): Promise<CalendarEvent>;
  updateEvent(id: number, input: EventInput): Promise<UpdatedEvent>;
  deleteEvent(id: number): Promise<void>;
  /** "Delete this one". */
  deleteOccurrence(id: number, occurrenceDate: string): Promise<void>;
  /** The core's file dialog. Cancel gives empty lists; a second call while it is open rejects 'invalid'. */
  pickAttachments(): Promise<PickedFiles>;
  /** Asks Windows to open a stored attachment; the message of a rejection is ready to show. */
  openAttachment(id: number): Promise<void>;
  /** Shows the attachment's file in its folder. */
  showAttachment(id: number): Promise<void>;
  /** The same validation as saving; `id` null for a new event. */
  checkEvent(id: number | null, input: EventInput): Promise<EventCheck>;
  listCalendars(): Promise<Calendar[]>;
  setCalendarHidden(id: number, hidden: boolean): Promise<void>;
  getCalendarReminders(id: number): Promise<Reminder[]>;
  setCalendarReminders(id: number, reminders: Reminder[]): Promise<Reminder[]>;
  getSettings(): Promise<Settings>;
  setSettings(patch: SettingsPatch): Promise<Settings>;
  getNote(): Promise<Note>;
  /** Sanitises, stores and returns the note as stored. Rejects 'invalid' above 200,000 bytes. */
  setNote(html: string): Promise<Note>;
  /** Windows is shutting down, signing out, or Quit was chosen: save the note now, then call `noteFlushDone(id, saved)`.
   * The core waits at most 2 s. */
  onFlushNote(handler: (id: number) => void): Promise<() => void>;
  /** `saved` is false when the note could not be saved (the core logs it). */
  noteFlushDone(id: number, saved: boolean): Promise<void>;
  /** Events or occurrences changed (also after a calendar is shown or hidden): load the range again. */
  onEventsChanged(handler: () => void): Promise<() => void>;
  onCalendarsChanged(handler: () => void): Promise<() => void>;
  onSettingsChanged(handler: (settings: Settings) => void): Promise<() => void>;
}

const tauriApi: Api = {
  shellState: () => invoke<ShellInfo>('shell_state'),
  collapse: () => invoke('collapse'),
  expand: () => invoke('expand'),
  setTheme: (theme) => invoke('set_theme', { theme }),
  transitionReady: (id) => invoke('transition_ready', { id }),
  onShellChanged: (handler) => listen<ShellInfo>('shell-changed', (e) => handler(e.payload)),
  startDragging: () => getCurrentWindow().startDragging(),
  startResizeDragging: (direction) =>
    getCurrentWindow().startResizeDragging(direction as TauriResizeDirection),

  dataStatus: () => call<DataStatus>('data_status'),
  listOccurrences: (from, to) => call<OccurrenceList>('list_occurrences', { from, to }),
  getEvent: (id) => call<CalendarEvent>('get_event', { id }),
  createEvent: (input) => call<CalendarEvent>('create_event', { input }),
  updateEvent: (id, input) => call<UpdatedEvent>('update_event', { id, input }),
  deleteEvent: (id) => call<void>('delete_event', { id }),
  deleteOccurrence: (id, occurrenceDate) => call<void>('delete_occurrence', { id, occurrenceDate }),
  pickAttachments: () => call<PickedFiles>('pick_attachments'),
  checkEvent: (id, input) => call<EventCheck>('check_event', { id, input }),
  openAttachment: (id) => call<void>('open_attachment', { id }),
  showAttachment: (id) => call<void>('show_attachment', { id }),
  listCalendars: () => call<Calendar[]>('list_calendars'),
  setCalendarHidden: (id, hidden) => call<void>('set_calendar_hidden', { id, hidden }),
  getCalendarReminders: (id) => call<Reminder[]>('get_calendar_reminders', { id }),
  setCalendarReminders: (id, reminders) =>
    call<Reminder[]>('set_calendar_reminders', { id, reminders }),
  getSettings: () => call<Settings>('get_settings'),
  setSettings: (patch) => call<Settings>('set_settings', { patch }),
  getNote: () => call<Note>('get_note'),
  setNote: (html) => call<Note>('set_note', { html }),
  onFlushNote: (handler) => listen<number>('flush-note', (e) => handler(e.payload)),
  noteFlushDone: (id, saved) => call<void>('note_flush_done', { id, saved }),
  onEventsChanged: (handler) => listen('events-changed', () => handler()),
  onCalendarsChanged: (handler) => listen('calendars-changed', () => handler()),
  onSettingsChanged: (handler) => listen<Settings>('settings-changed', (e) => handler(e.payload)),
};

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** In a production build `import.meta.env.DEV` is false, so the mock below is never referenced and its module is
 * left out of the bundle (scripts/check-bundle.mjs fails if it ever ships). */
export const api: Api =
  inTauri || !import.meta.env.DEV
    ? tauriApi
    : createMockApi(initialFromUrl(), mockOptionsFromUrl());
