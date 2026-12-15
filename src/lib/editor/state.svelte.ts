// The editor's whole state, kept outside the components: collapsing to the pill unmounts the widget, and
// reopening it must bring a half-filled form back, scroll position included.
import { notify, select } from '../../calendar/state.svelte';
import {
  api,
  toDataError,
  type Calendar,
  type EventCheck,
  type Occurrence,
  type SkippedFile,
} from '../api';
import {
  copyForm,
  defaultCalendar,
  formFromEvent,
  LIMITS,
  newForm,
  snapshot,
  toInput,
  type Form,
} from './form';

/** The inline confirm bar that replaces the buttons. */
export type Bar = 'discard' | 'delete' | 'deleteSeries' | 'deleteOccurrence' | 'series';

interface Origin {
  /** null: not saved yet. */
  eventId: number | null;
  /** The clicked occurrence, for "Delete this one". */
  occurrenceDate: string | null;
  /** The stored event repeats. */
  series: boolean;
  /** A duplicate counts as unsaved from the start. */
  copy: boolean;
  calendars: Calendar[];
  /** The system time zone. */
  zone: string;
  /** Ids of the stored attachments of this event (null for a new one). */
  savedFiles: number[] | null;
}

/** One editor session. A new object for every opening, so a late reply can tell it is not wanted. */
export class Draft {
  form = $state() as Form;
  error = $state('');
  bar = $state<Bar | null>(null);
  /** Deleted dates a save would bring back (the 'series' bar). */
  clears = $state(0);
  /** A save or delete is running. */
  busy = $state(false);
  picking = $state(false);
  skipped = $state.raw<SkippedFile[]>([]);
  yourTime = $state.raw<EventCheck | null>(null);
  /** Not drawn, so not reactive. */
  scroll = 0;
  checks = 0;
  readonly origin: Origin;
  private readonly initial: string;
  private readonly initialStart: string;

  constructor(form: Form, origin: Origin) {
    this.form = form;
    this.origin = origin;
    this.initial = snapshot(form, origin.savedFiles);
    this.initialStart = this.startKey;
  }

  private get startKey(): string {
    const { allDay, start, tzStart } = this.input;
    return JSON.stringify([allDay, start, tzStart]);
  }

  get startMoved(): boolean {
    return this.startKey !== this.initialStart;
  }

  get dirty(): boolean {
    return this.origin.copy || snapshot(this.form, this.origin.savedFiles) !== this.initial;
  }

  get input() {
    return toInput(this.form, this.origin.savedFiles);
  }
}

class EditorState {
  draft = $state.raw<Draft | null>(null);
}

export const editor = new EditorState();

/** Only the latest request to open wins. */
let opening = 0;

/** Asked at every opening: the defaults and Windows' time zone may have changed. */
async function context(day: string) {
  const [calendars, list] = await Promise.all([api.listCalendars(), api.listOccurrences(day, day)]);
  return { calendars, zone: list.timeZone };
}

async function open(make: () => Promise<Draft>) {
  if (editor.draft) return;
  const n = ++opening;
  try {
    const draft = await make();
    if (n === opening && !editor.draft) editor.draft = draft;
  } catch (e) {
    if (n !== opening) return;
    const error = toDataError(e);
    notify(
      error.kind === 'notFound' ? error.message : `Could not open the editor. ${error.message}`,
      'error',
    );
  }
}

export const openNew = (day: string) =>
  open(async () => {
    const { calendars, zone } = await context(day);
    const calendar = defaultCalendar(calendars);
    if (!calendar) throw new Error('There is no calendar.');
    return new Draft(newForm(day, zone, calendar), {
      eventId: null,
      occurrenceDate: null,
      series: false,
      copy: false,
      calendars,
      zone,
      savedFiles: null,
    });
  });

type Clicked = Pick<Occurrence, 'eventId' | 'occurrenceDate'>;

async function storedDraft(occurrence: Clicked): Promise<Draft> {
  const event = await api.getEvent(occurrence.eventId);
  const { calendars, zone } = await context(occurrence.occurrenceDate);
  return new Draft(formFromEvent(event, zone), {
    eventId: event.id,
    occurrenceDate: occurrence.occurrenceDate,
    series: event.repeat !== null,
    copy: false,
    calendars,
    zone,
    savedFiles: event.attachments.map((a) => a.id),
  });
}

export const openEvent = (occurrence: Clicked) => open(() => storedDraft(occurrence));

/** A stored event as a new, unsaved copy. */
function copyDraft(d: Draft): Draft {
  return new Draft(copyForm(d.form), {
    ...d.origin,
    eventId: null,
    occurrenceDate: null,
    series: false,
    copy: true,
    savedFiles: null,
  });
}

const COPY_READY = 'Copy ready: change anything, then Save';

/** The summary card's Duplicate: as the editor's. */
export const openCopy = (occurrence: Clicked) =>
  open(async () => {
    const draft = copyDraft(await storedDraft(occurrence));
    notify(COPY_READY);
    return draft;
  });

export function closeEditor() {
  opening++;
  editor.draft = null;
}

/** Cancel and ×: close at once when nothing changed, else ask. */
export function cancel() {
  const d = editor.draft;
  if (!d || d.busy) return;
  if (d.dirty) d.bar = 'discard';
  else closeEditor();
}

/** Esc (an open menu has taken it already): first the bar, then as Cancel. */
export function escape() {
  const d = editor.draft;
  if (d?.busy) return;
  if (d?.bar) d.bar = null;
  else cancel();
}

export function change(next: (form: Form) => Form) {
  const d = editor.draft;
  if (!d || d.busy) return;
  // In place, so that typing does not rebuild what hangs on other fields (zone and time lists).
  Object.assign(d.form, next(d.form));
  // The warning was about the form as it was.
  if (d.bar === 'series') d.bar = null;
}

/** Runs one save or delete at a time. */
async function once(work: (d: Draft) => Promise<void>) {
  const d = editor.draft;
  if (!d || d.busy) return;
  d.busy = true;
  d.error = '';
  try {
    await work(d);
  } catch (e) {
    const error = toDataError(e);
    // The event is gone: nothing left to edit.
    if (error.kind === 'notFound' && d.origin.eventId !== null) {
      if (editor.draft === d) closeEditor();
      notify(error.message, 'error');
    } else d.error = error.message;
  } finally {
    d.busy = false;
  }
}

/** `confirmed`: "Save anyway" after the warning about deleted dates. */
export const save = (confirmed = false) =>
  once(async (d) => {
    d.bar = null;
    const input = d.input;
    const id = d.origin.eventId;
    // Asked for every save: the warning about deleted dates, and the day the event shows on here.
    const check = await api.checkEvent(id, input);
    if (editor.draft !== d) return;
    if (!confirmed && check.clearsDeleted > 0) {
      d.clears = check.clearsDeleted;
      // Released first: the bar takes the focus as it appears, which an inert form would refuse.
      d.busy = false;
      d.bar = 'series';
      return;
    }
    if (id === null) await api.createEvent(input);
    else await api.updateEvent(id, input);
    if (editor.draft === d) closeEditor();
    // A series that still starts where it did stays on the day being looked at.
    // All-day events have no time in the system zone: their date is the same everywhere.
    if (id === null || !d.origin.series || d.startMoved)
      select((check.yourStart ?? input.start).slice(0, 10));
    const hidden = d.origin.calendars.find((c) => c.id === d.form.calendarId)?.hidden;
    notify(
      `${id === null ? 'Added' : 'Saved'} “${input.title}”${hidden ? ' to a hidden calendar' : ''}`,
      hidden ? 'info' : 'success',
    );
  });

export const removeEvent = () =>
  once(async (d) => {
    if (d.origin.eventId === null) return;
    await api.deleteEvent(d.origin.eventId);
    if (editor.draft === d) closeEditor();
    notify('Event deleted');
  });

export const removeOccurrence = () =>
  once(async (d) => {
    const { eventId, occurrenceDate } = d.origin;
    if (eventId === null || occurrenceDate === null) return;
    await api.deleteOccurrence(eventId, occurrenceDate);
    if (editor.draft === d) closeEditor();
    notify('This occurrence deleted');
  });

/** "Delete this one" is immediate unless it would throw away changes. */
export function askDeleteOccurrence() {
  const d = editor.draft;
  if (!d || d.busy) return;
  if (d.dirty) d.bar = 'deleteOccurrence';
  else void removeOccurrence();
}

export function duplicate() {
  const d = editor.draft;
  if (!d || d.busy) return;
  editor.draft = copyDraft(d);
  notify(COPY_READY);
}

export async function attachFiles() {
  const d = editor.draft;
  if (!d || d.picking || d.busy) return;
  d.picking = true;
  d.skipped = [];
  d.error = '';
  try {
    const picked = await api.pickAttachments();
    // The form that asked is gone.
    if (editor.draft !== d) return;
    const room = Math.max(0, LIMITS.files - d.form.stored.length - d.form.added.length);
    d.form.added = [...d.form.added, ...picked.files.slice(0, room)];
    const left = picked.files
      .slice(room)
      .map((f) => ({ name: f.name, reason: `At most ${LIMITS.files} files per event.` }));
    d.skipped = [...picked.skipped, ...left];
  } catch (e) {
    d.error = toDataError(e).message;
  } finally {
    d.picking = false;
  }
}

/** Asks the core what the times are here. Only the times matter, so nothing else is sent. */
export async function refreshYourTime(d: Draft) {
  const n = ++d.checks;
  const { calendarId, allDay, start, end, tzStart, tzEnd } = d.input;
  const zone = d.origin.zone;
  if (allDay || (tzStart === zone && tzEnd === zone)) {
    d.yourTime = null;
    return;
  }
  try {
    const input = { calendarId, title: '(No title)', allDay, start, end, tzStart, tzEnd };
    const check = await api.checkEvent(d.origin.eventId, input);
    if (n === d.checks) d.yourTime = check;
  } catch {
    // Not valid yet: saving says why.
    if (n === d.checks) d.yourTime = null;
  }
}
