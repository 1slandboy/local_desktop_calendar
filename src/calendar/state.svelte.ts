// The calendar's state, kept outside the components: the widget is unmounted while the pill shows, and reopening it
// must restore the view, the selected day, the scroll positions and the dismissed notices exactly (4.11). Every field
// is its own signal, so typing in quick add redraws the footer only.
import {
  api,
  toDataError,
  type Accent,
  type Calendar,
  type DataStatus,
  type Occurrence,
  type Settings,
  type Theme,
  type View,
} from '../lib/api';
import { parseQuickAdd, quickAddInput, quickAddToast } from '../lib/calendar/quickAdd';
import { queryRange, shiftSelected } from '../lib/calendar/range';
import { greeting, msToNextBoundary } from '../lib/calendar/titles';
import { todayKey } from '../lib/datetime';
import { dismissToast, showToast, toasts, type ToastTone } from '../lib/ui/toast.svelte';

/** The header's two popovers. */
export type Popover = 'theme' | 'calendars';

class CalendarState {
  view = $state<View>('month');
  /** Kept in memory only: the app always starts on today. */
  selected = $state(todayKey());
  today = $state(todayKey());
  hello = $state(greeting(new Date()));
  draft = $state('');
  recoveryDismissed = $state(false);
  status = $state.raw<DataStatus>({ state: 'opening' });
  occurrences = $state.raw<Occurrence[]>([]);
  todayOccurrences = $state.raw<Occurrence[]>([]);
  truncated = $state(false);
  /** Counts changes of Windows' time zone or offset: whatever shows times asks again. */
  zoneChanges = $state(0);
  calendars = $state.raw<Calendar[]>([]);
  accent = $state<Accent | undefined>(undefined);
  /** The theme the core reports (set by the Shell). */
  theme = $state<Theme>('glass');
  /** The open header popover, if any. Kept here so it survives collapsing to the pill. */
  popover = $state<Popover | null>(null);
  /** Inside the Calendars popover: the calendar whose default notifications are shown, or null for the list. */
  defaultsFor = $state<number | null>(null);
  // Not drawn, so not reactive.
  /** True once the user has switched views: only then do views and rows animate in. */
  motion = false;
  adding = false;
  scroll: Record<string, number> = {};
}

export let calendar = new CalendarState();

/** A stale reply (an older request answering late) is ignored. */
const latest = { range: 0, today: 0, status: 0, calendars: 0, settings: 0 };
let requested = '';
let settingsLoaded = false;
let viewChosen = false;

/** One toast at a time, as in the mockup. */
export function notify(message: string, tone: ToastTone = 'success') {
  for (const t of toasts.items) dismissToast(t.id);
  showToast(message, 3200, tone);
}

/** The view and day a popover was opened on: it closes when either changes. */
let popoverPlace = '';

const placeNow = () => `${calendar.view}|${calendar.selected}`;

/** Opens one popover (closing the other) or closes it when it is already open. */
export function togglePopover(which: Popover) {
  if (calendar.popover === which) return closePopover();
  calendar.popover = which;
  calendar.defaultsFor = null;
  popoverPlace = placeNow();
}

export function closePopover() {
  calendar.popover = null;
  calendar.defaultsFor = null;
}

/** Closes the open popover when the view or the selected day is no longer the one it opened on. */
export function closePopoverIfMoved() {
  if (calendar.popover && popoverPlace !== placeNow()) closePopover();
}

/** Shows or hides a calendar's events. The change is drawn at once; the core's answer follows. */
export async function setCalendarHidden(id: number, hidden: boolean) {
  calendar.calendars = calendar.calendars.map((c) => (c.id === id ? { ...c, hidden } : c));
  try {
    await api.setCalendarHidden(id, hidden);
    void loadRange(true);
  } catch (e) {
    void loadCalendars();
    notify(`Could not change the calendar. ${toDataError(e).message}`, 'error');
  }
}

/** True when the database was not opened: nothing can be added. */
export const closed = () =>
  calendar.status.state === 'newerVersion' || calendar.status.state === 'failed';

async function loadRange(force = false) {
  const { from, to } = queryRange(calendar.view, calendar.selected);
  const key = `${from}|${to}`;
  if (!force && key === requested) return;
  requested = key;
  const n = ++latest.range;
  try {
    const list = await api.listOccurrences(from, to);
    if (n !== latest.range) return;
    calendar.occurrences = list.occurrences;
    calendar.truncated = list.truncated;
  } catch (e) {
    if (n !== latest.range) return;
    requested = '';
    // "unavailable" is explained by data_status.
    if (toDataError(e).kind !== 'unavailable') notify('Could not load the events.', 'error');
  }
}

async function loadToday() {
  const n = ++latest.today;
  try {
    const list = await api.listOccurrences(calendar.today, calendar.today);
    if (n === latest.today) calendar.todayOccurrences = list.occurrences;
  } catch {
    // The view's own query reports problems.
  }
}

async function loadStatus() {
  const n = ++latest.status;
  try {
    const status = await api.dataStatus();
    if (n === latest.status) calendar.status = status;
  } catch {
    // Keep what was known.
  }
}

async function loadCalendars() {
  const n = ++latest.calendars;
  try {
    const list = await api.listCalendars();
    if (n === latest.calendars) calendar.calendars = list;
  } catch {
    // Loaded again on the next change.
  }
}

function applySettings(s: Settings) {
  settingsLoaded = true;
  calendar.accent = s.accent;
}

async function loadSettings() {
  const n = ++latest.settings;
  try {
    const s = await api.getSettings();
    if (n !== latest.settings) return;
    applySettings(s);
    if (!viewChosen && s.view !== calendar.view) {
      calendar.view = s.view;
      void loadRange();
    }
  } catch {
    // Asked again when the database reports a change.
  }
}

function reload() {
  void loadStatus();
  void loadRange(true);
  void loadToday();
  if (!settingsLoaded) void loadSettings();
  if (!calendar.calendars.length) void loadCalendars();
}

export function setView(view: View) {
  viewChosen = true;
  if (view === calendar.view) return;
  calendar.motion = true;
  calendar.view = view;
  void loadRange();
  api.setSettings({ view }).catch(() => {});
}

export function select(day: string) {
  calendar.selected = day;
  void loadRange();
}

export function openDay(day: string) {
  calendar.selected = day;
  if (calendar.view === 'day') void loadRange();
  else setView('day');
}

export const step = (direction: -1 | 1) =>
  select(shiftSelected(calendar.view, calendar.selected, direction));

export const goToday = () => select(calendar.today);

export async function quickAdd() {
  if (calendar.adding || closed()) return;
  const text = calendar.draft;
  const parsed = parseQuickAdd(text, calendar.selected, calendar.today);
  if (!parsed) return;
  calendar.adding = true;
  try {
    // Asked now: the default notifications may have just changed.
    const list = await api.listCalendars();
    const personal = list.find((c) => c.name === 'Personal');
    if (!personal) throw new Error('There is no calendar named Personal.');
    // Asked now too: Windows' time zone may have changed since the last load.
    const zone = (await api.listOccurrences(parsed.date, parsed.date)).timeZone;
    await api.createEvent(quickAddInput(parsed, personal.id, personal.reminders, zone));
    if (calendar.draft === text) calendar.draft = '';
    select(parsed.date);
    notify(quickAddToast(parsed, personal.hidden));
  } catch (e) {
    notify(`Could not add the event. ${toDataError(e).message}`, 'error');
  } finally {
    calendar.adding = false;
  }
}

/** Changes when Windows' time zone or the current UTC offset does (also at a clock change). */
const zoneNow = () =>
  `${Intl.DateTimeFormat().resolvedOptions().timeZone}|${new Date().getTimezoneOffset()}`;

/** The date and greeting, with one sleeping timer to the next change; rechecked when the window comes back. */
function startClock(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let zone = zoneNow();
  const check = () => {
    clearTimeout(timer);
    const now = new Date();
    const today = todayKey(now);
    calendar.hello = greeting(now);
    // Times are shown in the system zone, so a new zone needs new data even for the same days.
    const moved = zone !== zoneNow();
    zone = zoneNow();
    if (moved) calendar.zoneChanges++;
    const newDay = today !== calendar.today;
    if (newDay) {
      // A selection that was "today" stays on today.
      if (calendar.selected === calendar.today) calendar.selected = today;
      calendar.today = today;
    }
    if (newDay || moved) {
      void loadRange(moved);
      void loadToday();
    }
    timer = setTimeout(check, msToNextBoundary(now));
  };
  check();
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('focus', check);
    document.removeEventListener('visibilitychange', check);
  };
}

/** Subscribes to the core, then loads. Called once by the Shell, which lives as long as the page. */
export function startCalendar(): () => void {
  let stopped = false;
  let unlisten: (() => void)[] = [];
  // A refused subscription only loses its live updates: the data is loaded all the same.
  void Promise.allSettled([
    api.onEventsChanged(reload),
    api.onCalendarsChanged(() => void loadCalendars()),
    api.onSettingsChanged(applySettings),
  ]).then((results) => {
    const list = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (stopped) return list.forEach((stop) => stop());
    unlisten = list;
    reload();
  });
  const stopClock = startClock();
  return () => {
    stopped = true;
    unlisten.forEach((stop) => stop());
    stopClock();
  };
}

/** For tests: a fresh start. */
export function resetCalendar() {
  calendar = new CalendarState();
  requested = '';
  settingsLoaded = false;
  viewChosen = false;
}
