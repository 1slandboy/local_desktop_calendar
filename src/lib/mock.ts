// Dev-only, in-memory stand-in for the Rust core (pnpm dev, Vitest, Playwright against the dev server). api.ts
// only uses it when import.meta.env.DEV is true, so it never ships; scripts/check-bundle.mjs looks for MOCK_MARKER.
//
// Same shapes and the same repeat rules as the core (month ends skipped, weeks from Sunday, the start first,
// deleted occurrences counting towards N), but every time zone is treated as the system zone and there is no
// DST: good enough to draw and test the UI without the core. Only the core's results are authoritative.
import type {
  Accent,
  Api,
  Attachment,
  Calendar,
  CalendarEvent,
  DataError,
  DataStatus,
  EventInput,
  Note,
  Occurrence,
  PickedFile,
  PickedFiles,
  SkippedFile,
  Repeat,
  Settings,
  ShellInfo,
} from './api';

/** Appears in mock data; the bundle check fails if this string is in a production build. */
export const MOCK_MARKER = 'dgc-mock-api';
const MOCK_ACCENTS = ['#0b6fe8', '#7a4dff', '#e0457b', '#17a673'];

// Same shapes and the same repeat rules as the core (month ends skipped, weeks from Sunday, the start first,
// deleted occurrences counting towards N), but every time zone is treated as the system zone and there is no
// DST: good enough to draw and test the UI without the core. Only the core's results are authoritative.

const DAY_MS = 86_400_000;
const dayNum = (date: string) =>
  Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / DAY_MS;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const fromDayNum = (n: number) => {
  const d = new Date(n * DAY_MS);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
/** 'YYYY-MM-DDTHH:MM' to minutes since 1970 (the mock has no zones). */
const toMin = (dt: string) => dayNum(dt) * 1440 + +dt.slice(11, 13) * 60 + +dt.slice(14, 16);
const fromMin = (m: number) =>
  `${fromDayNum(Math.floor(m / 1440))}T${pad(Math.floor((m % 1440) / 60))}:${pad(m % 60)}`;
const validDate = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const weekdayOf = (date: string) => (((dayNum(date) + 4) % 7) + 7) % 7;

/** Occurrence start dates in from..to, as the core's repeat.rs computes them. */
export function mockOccurrenceDates(
  start: string,
  repeat: Required<Repeat> | null,
  from: string,
  to: string,
): string[] {
  const out: string[] = [];
  if (start >= from && start <= to) out.push(start);
  if (!repeat || (repeat.count ?? 0) === 1) return out;
  const stop = repeat.until && repeat.until < to ? repeat.until : to;
  const s0 = dayNum(start);
  const [sy, sm, sd] = [+start.slice(0, 4), +start.slice(5, 7), +start.slice(8, 10)];
  let seen = 1;
  for (let p = 0; p < 200_000; p++) {
    const step = p * repeat.interval;
    let candidates: string[];
    let first: string;
    if (repeat.freq === 'daily') {
      first = fromDayNum(s0 + step);
      candidates = [first];
    } else if (repeat.freq === 'weekly') {
      const week = s0 - weekdayOf(start) + 7 * step;
      first = fromDayNum(week);
      candidates = repeat.weekdays.map((w) => fromDayNum(week + w));
    } else {
      const months = repeat.freq === 'monthly' ? sm - 1 + step : sm - 1 + 12 * step;
      const y = sy + Math.floor(months / 12);
      const m = (months % 12) + 1;
      first = `${pad(y, 4)}-${pad(m)}-01`;
      candidates = validDate(y, m, sd) ? [`${pad(y, 4)}-${pad(m)}-${pad(sd)}`] : [];
    }
    if (first > stop) return out;
    for (const d of candidates) {
      if (d <= start) continue;
      if (d > stop) return out;
      if (repeat.count != null) {
        if (seen >= repeat.count) return out;
        seen++;
      }
      if (d >= from) out.push(d);
    }
  }
  return out;
}

const MOCK_COLORS = [
  '#ff7a7a',
  '#ffb86b',
  '#ffe066',
  '#6fe3a0',
  '#5ce1e6',
  '#6ec1ff',
  '#c79bff',
  '#ff8fc8',
];

/** The kinds the core opens directly (OPENABLE in src-tauri/src/data/open.rs, the same list); everything else is
 * only shown in its folder. */
const OPENABLE =
  /^[^:]+\.(pdf|txt|md|csv|docx|xlsx|pptx|png|jpe?g|gif|bmp|webp|tiff?|heic|mp3|wav|m4a|flac|ogg|aac|wma|mp4|mov|mkv|avi|wmv|webm|zip)$/i;

/** Test states for the browser, chosen in the URL: ?seed=1&data=recovered|newer|failed&truncated=1
 * &picker=skipped|cancel|slow|busy|mixed (what "Attach files" answers; two files by default, "mixed" adds a
 * macro workbook, which cannot be opened)
 * &gone=1 (saving or deleting an event answers notFound, as if it vanished while the editor was open). */
export interface MockOptions {
  seed?: boolean;
  data?: 'recovered' | 'newer' | 'failed';
  truncated?: boolean;
  picker?: 'skipped' | 'cancel' | 'slow' | 'busy' | 'mixed';
  gone?: boolean;
}

export function mockOptionsFromUrl(): MockOptions {
  const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
  const data = q.get('data');
  const picker = q.get('picker');
  return {
    picker:
      picker === 'skipped' ||
      picker === 'cancel' ||
      picker === 'slow' ||
      picker === 'busy' ||
      picker === 'mixed'
        ? picker
        : undefined,
    gone: q.get('gone') === '1',
    seed: q.get('seed') === '1',
    data: data === 'recovered' || data === 'newer' || data === 'failed' ? data : undefined,
    truncated: q.get('truncated') === '1',
  };
}

const MOCK_STATUS: Record<NonNullable<MockOptions['data']>, DataStatus> = {
  recovered: {
    state: 'ready',
    recovery: {
      cause: 'damaged',
      keptAs: 'calendar.db.damaged-20261130-084200',
      restoredFrom: 'daily-2026-11-29.db',
      restoredAt: '2026-11-29T18:30',
    },
  },
  newer: { state: 'newerVersion', found: 9, supported: 1 },
  failed: { state: 'failed' },
};

/** Fictional events around November 2026: [day, title, calendar, start, end, extras]. No start: all-day. */
type Seed = [string, string, number, string?, string?, Partial<EventInput>?];
const SEED: Seed[] = [
  ['11-01', 'Brunch with neighbours', 3],
  ['11-01', 'Plan the week', 1],
  ['11-02', 'Client meeting', 1],
  ['11-03', 'Visit the post office', 4],
  ['11-03', 'Pack boxes', 3],
  ['11-03', 'Finish report', 1],
  ['11-04', 'Buy a gift', 2],
  ['11-04', 'Pick up documents', 4, '11:00', '11:30'],
  ['11-04', 'Checkup', 2, '15:00', '16:00', { location: 'Health centre' }],
  ['11-06', 'Project kickoff', 1, '10:00', '11:00', { location: 'Room 4' }],
  ['11-09', 'New project planning', 1, undefined, undefined, { end: '2026-11-11' }],
  ['11-10', 'Work session', 1, '09:00', '12:00'],
  ['11-12', 'Reunion dinner', 2],
  ['11-17', 'Coffee with a friend', 2, '14:00', '15:00'],
  ['11-20', 'Planning meeting', 1],
  ['11-20', 'Send invoice', 1],
  ['11-20', 'Start journaling', 2],
  ['11-20', 'Water the plants', 2, '18:00', '18:30'],
  ['11-24', 'Quarterly review', 1, '09:00', '15:00', { end: '2026-11-26T15:00' }],
  ['11-28', 'Online course', 2],
  ['11-29', 'Finish video edit', 2],
  ['11-30', 'Month-end review', 1],
  [
    '11-30',
    'Team stand-up',
    1,
    '09:30',
    '09:45',
    { location: 'Video call', repeat: { freq: 'weekly' } },
  ],
  ['11-30', 'Lunch with Sam', 2, '12:30', '13:30', { location: 'Corner cafe' }],
  ['11-30', 'Night train', 4, '22:00', '06:30', { end: '2026-12-01T06:30' }],
  ['12-02', 'Dentist', 2, '10:00', '10:45'],
  ['12-04', 'Family dinner', 3, '19:00', '21:00'],
  ['12-07', 'Holiday market', 3],
  ['12-11', 'Renew parking permit', 4],
];

function seedInput([day, title, calendarId, from, to, extra]: Seed): EventInput {
  const date = `2026-${day}`;
  return {
    calendarId,
    title,
    allDay: !from,
    start: from ? `${date}T${from}` : date,
    end: to ? `${date}T${to}` : date,
    ...extra,
  };
}

function mockData(options: MockOptions = {}) {
  const calendars: Calendar[] = [
    ['Work', '#6ec1ff'],
    ['Personal', '#6fe3a0'],
    ['Family', '#c79bff'],
    ['Errand', '#ffb86b'],
  ].map(([name, color], i) => ({
    id: i + 1,
    name,
    color,
    position: i,
    hidden: false,
    reminders: [{ amount: 10, unit: 'minutes' }],
  }));
  const events = new Map<number, CalendarEvent>();
  const deleted = new Map<number, Set<string>>();
  let settings: Settings = { view: 'month', selectedDate: null, accent: '#0b6fe8' };
  let nextId = 1;
  let nextFile = 1;
  let picks = 0;
  /** Chosen files by token, as the core keeps them. */
  const chosen = new Map<string, PickedFile>();
  const listeners = { events: new Set<() => void>(), calendars: new Set<() => void>() };
  const settingsListeners = new Set<(s: Settings) => void>();
  // The mock stores what it is given (the real core sanitises); tests drive a flush with `flushListeners`.
  let note: Note = { html: '', updatedAt: 0 };
  const flushListeners = new Set<(id: number) => void>();
  const fail = (kind: DataError['kind'], message: string): never => {
    throw { kind, message } satisfies DataError;
  };
  const changed = (which: 'events' | 'calendars') => listeners[which].forEach((h) => h());
  const closedDatabase = () => {
    if (options.data === 'newer' || options.data === 'failed')
      fail('unavailable', 'The calendar could not be opened.');
  };
  const calendar = (id: number) =>
    calendars.find((c) => c.id === id) ?? fail('notFound', 'That calendar does not exist.');
  const event = (id: number) => events.get(id) ?? fail('notFound', 'That event no longer exists.');
  const subscribe =
    <H>(set: Set<H>) =>
    async (handler: H) => {
      set.add(handler);
      return () => void set.delete(handler);
    };

  const attachment = (id: number) =>
    [...events.values()].flatMap((e) => e.attachments).find((a) => a.id === id) ??
    fail('notFound', 'That attached file no longer exists.');

  /** The attachment part of a save, checked like the core's: the new list of the event's files. */
  const attach = (old: Attachment[], input: EventInput): Attachment[] => {
    const { add = [], copy = [], remove = [] } = input.attachments ?? {};
    if (remove.some((id) => !old.some((a) => a.id === id)))
      fail('invalid', 'That attached file does not belong to this event.');
    const stored = [...events.values()].flatMap((e) => e.attachments);
    const added = [
      ...copy.map(
        (id) => stored.find((a) => a.id === id) ?? fail('invalid', 'That file no longer exists.'),
      ),
      ...add.map((token) => {
        const f = chosen.get(token) ?? fail('invalid', 'Choose that file again.');
        return { id: 0, fileName: f.name, size: f.size, canOpen: OPENABLE.test(f.name) };
      }),
    ].map((a) => ({ ...a, id: nextFile++ }));
    const next = [...old.filter((a) => !remove.includes(a.id)), ...added];
    if (next.length > 20) fail('invalid', 'An event can have at most 20 attached files.');
    return next;
  };

  const normalise = (input: EventInput) => {
    const title = input.title.trim();
    if (!title) fail('invalid', 'Add a title.');
    if (title.length > 500) fail('invalid', 'The title is too long (at most 500 characters).');
    if (input.repeat?.until && input.repeat.until < input.start.slice(0, 10))
      fail('invalid', 'The repeat ends before the event starts.');
    if (!calendars.some((c) => c.id === input.calendarId))
      fail('invalid', 'That calendar does not exist.');
    const color = input.color ? input.color.toLowerCase() : null;
    if (color && !MOCK_COLORS.includes(color))
      fail('invalid', 'That colour is not one of the event colours.');
    const bad = input.allDay ? input.end < input.start : toMin(input.end) <= toMin(input.start);
    if (bad) fail('invalid', 'The end is before the start. Check the dates, times and time zones.');
    const r = input.repeat;
    const repeat: Required<Repeat> | null = r
      ? {
          freq: r.freq,
          interval: r.interval ?? 1,
          weekdays:
            r.freq === 'weekly'
              ? r.weekdays?.length
                ? [...new Set(r.weekdays)].sort((a, b) => a - b)
                : [weekdayOf(input.start)]
              : [],
          until: r.until ?? null,
          count: r.count ?? null,
        }
      : null;
    const tzStart = input.allDay ? null : (input.tzStart ?? 'UTC');
    return {
      calendarId: input.calendarId,
      title,
      color,
      location: (input.location ?? '').trim(),
      description: input.description ?? '',
      allDay: input.allDay,
      start: input.start,
      end: input.end,
      tzStart,
      tzEnd: input.allDay ? null : (input.tzEnd ?? tzStart),
      repeat,
      reminders: input.reminders ?? [],
    };
  };
  /** True when saving `next` over `old` would bring deleted occurrences back. */
  const clearsSeries = (old: CalendarEvent, next: ReturnType<typeof normalise>) =>
    old.allDay !== next.allDay ||
    old.start !== next.start ||
    old.tzStart !== next.tzStart ||
    JSON.stringify(old.repeat) !== JSON.stringify(next.repeat);
  const vanished = () => {
    if (options.gone) fail('notFound', 'That event no longer exists.');
  };
  const view = (e: CalendarEvent): CalendarEvent => ({
    ...structuredClone(e),
    deletedOccurrences: deleted.get(e.id)?.size ?? 0,
  });

  const data: Omit<
    Api,
    | 'shellState'
    | 'collapse'
    | 'expand'
    | 'setTheme'
    | 'transitionReady'
    | 'onShellChanged'
    | 'startDragging'
    | 'startResizeDragging'
  > = {
    dataStatus: async () =>
      options.data ? MOCK_STATUS[options.data] : { state: 'ready', recovery: null },
    listOccurrences: async (from, to) => {
      closedDatabase();
      if (to < from) fail('invalid', 'The range ends before it starts.');
      const rangeStart = dayNum(from) * 1440;
      const rangeEnd = (dayNum(to) + 1) * 1440;
      const occurrences: Occurrence[] = [];
      for (const e of events.values()) {
        const cal = calendar(e.calendarId);
        if (cal.hidden) continue;
        const startDay = e.start.slice(0, 10);
        const lengthMin = e.allDay
          ? (dayNum(e.end) - dayNum(e.start)) * 1440
          : toMin(e.end) - toMin(e.start);
        const lookBack = Math.ceil(lengthMin / 1440) + 1;
        const dates = mockOccurrenceDates(
          startDay,
          e.repeat,
          fromDayNum(dayNum(from) - lookBack),
          to,
        );
        for (const date of dates) {
          if (deleted.get(e.id)?.has(date)) continue;
          let start: string, end: string;
          if (e.allDay) {
            start = date;
            end = fromDayNum(dayNum(date) + lengthMin / 1440);
            if (end < from) continue;
          } else {
            const s = dayNum(date) * 1440 + toMin(e.start) - dayNum(startDay) * 1440;
            if (s + lengthMin <= rangeStart || s >= rangeEnd) continue;
            start = fromMin(s);
            end = fromMin(s + lengthMin);
          }
          occurrences.push({
            eventId: e.id,
            occurrenceDate: date,
            calendarId: e.calendarId,
            title: e.title,
            color: e.color ?? cal.color,
            location: e.location,
            allDay: e.allDay,
            start,
            end,
            repeating: e.repeat !== null,
          });
        }
      }
      occurrences.sort(
        (a, b) =>
          a.start.slice(0, 10).localeCompare(b.start.slice(0, 10)) ||
          Number(b.allDay) - Number(a.allDay) ||
          a.start.localeCompare(b.start) ||
          a.eventId - b.eventId,
      );
      return { occurrences, truncated: options.truncated ?? false, timeZone: 'UTC' };
    },
    getEvent: async (id) => view(event(id)),
    createEvent: async (input) => {
      const now = Math.floor(Date.now() / 1000);
      const id = nextId++;
      const fields = normalise(input);
      const e: CalendarEvent = {
        id,
        uid: `${MOCK_MARKER}-${id}`,
        ...fields,
        attachments: attach([], input),
        deletedOccurrences: 0,
        createdAt: now,
        updatedAt: now,
      };
      events.set(id, e);
      changed('events');
      return view(e);
    },
    updateEvent: async (id, input) => {
      vanished();
      const old = event(id);
      const fields = normalise(input);
      const next = {
        ...old,
        ...fields,
        attachments: attach(old.attachments, input),
        updatedAt: Math.floor(Date.now() / 1000),
      };
      const cleared = clearsSeries(old, fields) ? (deleted.get(id)?.size ?? 0) : 0;
      if (cleared) deleted.delete(id);
      events.set(id, next);
      changed('events');
      return { event: view(next), clearedOccurrences: cleared };
    },
    deleteEvent: async (id) => {
      vanished();
      event(id);
      events.delete(id);
      deleted.delete(id);
      changed('events');
    },
    checkEvent: async (id, input) => {
      closedDatabase();
      const fields = normalise(input);
      const old = id === null ? null : event(id);
      return {
        // The mock treats every zone as the system zone.
        yourStart: fields.allDay ? null : fields.start,
        yourEnd: fields.allDay ? null : fields.end,
        clearsDeleted: old && clearsSeries(old, fields) ? (deleted.get(old.id)?.size ?? 0) : 0,
      };
    },
    pickAttachments: async (): Promise<PickedFiles> => {
      if (options.picker === 'busy') fail('invalid', 'The file dialog is already open.');
      if (options.picker === 'slow') await new Promise((r) => setTimeout(r, 1500));
      if (options.picker === 'cancel') return { files: [], skipped: [] };
      const n = ++picks;
      const files = [
        { name: n === 1 ? 'Agenda.pdf' : `Agenda ${n}.pdf`, size: 48_213 },
        { name: n === 1 ? 'Floor plan.png' : `Floor plan ${n}.png`, size: 231_004 },
        ...(options.picker === 'mixed' ? [{ name: 'Budget.xlsm', size: 12_004 }] : []),
      ].map((f, i) => ({ token: `mock-${n}-${i}`, ...f }));
      files.forEach((f) => chosen.set(f.token, f));
      const skipped: SkippedFile[] =
        options.picker === 'skipped'
          ? [{ name: 'Holiday video.mp4', reason: 'This file is larger than 100 MB.' }]
          : [];
      return { files, skipped };
    },
    // Nothing is launched here.
    openAttachment: async (id) => {
      const file = attachment(id);
      if (!file.canOpen)
        fail(
          'invalid',
          `“${file.fileName}” cannot be opened from the calendar. Use Show in folder.`,
        );
    },
    showAttachment: async (id) => {
      attachment(id);
    },
    deleteOccurrence: async (id, occurrenceDate) => {
      vanished();
      const e = event(id);
      if (!e.repeat) fail('invalid', 'That event does not repeat; delete the event instead.');
      const start = e.start.slice(0, 10);
      if (!mockOccurrenceDates(start, e.repeat, occurrenceDate, occurrenceDate).length)
        fail('invalid', 'The series has no occurrence on that date.');
      deleted.set(id, (deleted.get(id) ?? new Set()).add(occurrenceDate));
      changed('events');
    },
    listCalendars: async () => structuredClone(calendars),
    setCalendarHidden: async (id, hidden) => {
      calendar(id).hidden = hidden;
      changed('calendars');
      changed('events');
    },
    getCalendarReminders: async (id) => structuredClone(calendar(id).reminders),
    setCalendarReminders: async (id, reminders) => {
      if (reminders.length > 10) fail('invalid', 'At most 10 notifications per event.');
      calendar(id).reminders = structuredClone(reminders);
      changed('calendars');
      return structuredClone(reminders);
    },
    getSettings: async () => ({ ...settings }),
    setSettings: async (patch) => {
      if (patch.accent && !(MOCK_ACCENTS as readonly string[]).includes(patch.accent.toLowerCase()))
        fail('invalid', 'That accent colour is not offered.');
      settings = {
        view: patch.view ?? settings.view,
        selectedDate: patch.selectedDate === undefined ? settings.selectedDate : patch.selectedDate,
        accent: patch.accent ? (patch.accent.toLowerCase() as Accent) : settings.accent,
      };
      settingsListeners.forEach((h) => h({ ...settings }));
      return { ...settings };
    },
    getNote: async () => (closedDatabase(), { ...note }),
    setNote: async (html) => {
      if (html.length > 200_000) fail('invalid', 'The note is too long.');
      note = { html, updatedAt: Math.floor(Date.now() / 1000) };
      return { ...note };
    },
    onFlushNote: subscribe(flushListeners),
    noteFlushDone: async () => {},
    onEventsChanged: subscribe(listeners.events),
    onCalendarsChanged: subscribe(listeners.calendars),
    onSettingsChanged: subscribe(settingsListeners),
  };
  // The same path as a created event; the map is filled before anything asks for it.
  if (options.seed) for (const s of SEED) void data.createEvent(seedInput(s));
  return data;
}

/** Browser stand-in: same behaviour, no window, data kept in memory. */
export function createMockApi(initial?: Partial<ShellInfo>, options?: MockOptions): Api {
  let info: ShellInfo = {
    state: 'widget',
    glass: 'off',
    glassDetail: 'browser',
    cornerRadius: 8,
    theme: 'glass',
    ...initial,
  };
  const handlers = new Set<(info: ShellInfo) => void>();
  let transitions = 0;
  const set = (patch: Partial<ShellInfo>) => {
    info = { ...info, transition: null, ...patch };
    handlers.forEach((h) => h(info));
  };
  return {
    shellState: async () => info,
    collapse: async () => set({ state: 'pill', transition: ++transitions }),
    expand: async () => set({ state: 'widget', transition: ++transitions }),
    setTheme: async (theme) => set({ theme }),
    transitionReady: async () => {},
    onShellChanged: async (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    startDragging: async () => {},
    startResizeDragging: async () => {},
    ...mockData(options),
  };
}

/** In a browser the initial state can be chosen in the URL: ?theme=white&glass=on&state=pill (dev and tests). */
export function initialFromUrl(): Partial<ShellInfo> {
  const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
  const pick = <T extends string>(name: string, allowed: readonly T[]): T | undefined => {
    const v = q.get(name);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;
  };
  const picked: Partial<ShellInfo> = {
    theme: pick('theme', ['glass', 'white', 'black', 'washi'] as const),
    glass: pick('glass', ['on', 'off'] as const),
    state: pick('state', ['widget', 'pill'] as const),
  };
  return Object.fromEntries(Object.entries(picked).filter(([, v]) => v !== undefined));
}
