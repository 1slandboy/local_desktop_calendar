import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calendar, resetCalendar, select } from '../../calendar/state.svelte';
import { api, type PickedFiles } from '../api';
import { toasts } from '../ui/toast.svelte';
import {
  attachFiles,
  cancel,
  askDeleteOccurrence,
  change,
  closeEditor,
  duplicate,
  editor,
  escape,
  openEvent,
  openNew,
  removeOccurrence,
  save,
} from './state.svelte';

const toast = () => toasts.items.at(-1)?.message;
const title = (value: string) => change((f) => ({ ...f, title: value }));

async function series() {
  const e = await api.createEvent({
    calendarId: 1,
    title: 'Stand-up',
    allDay: false,
    start: '2026-11-30T09:00',
    end: '2026-11-30T09:15',
    tzStart: 'UTC',
    repeat: { freq: 'daily' },
  });
  return { eventId: e.id, occurrenceDate: '2026-12-02' };
}

beforeEach(() => {
  resetCalendar();
  closeEditor();
});
afterEach(() => vi.restoreAllMocks());

describe('closing', () => {
  it('closes at once when nothing changed', async () => {
    await openNew('2026-11-30');
    cancel();
    expect(editor.draft).toBeNull();
  });

  it('asks when something changed; Esc goes back to editing', async () => {
    await openNew('2026-11-30');
    title('Lunch');
    cancel();
    expect(editor.draft?.bar).toBe('discard');
    escape();
    expect(editor.draft?.bar).toBeNull();
    expect(editor.draft?.form.title).toBe('Lunch');
  });
});

describe('saving', () => {
  it('adds once, selects the day and says so', async () => {
    const create = vi.spyOn(api, 'createEvent');
    await openNew('2026-11-17');
    await Promise.all([save(), save()]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(editor.draft).toBeNull();
    expect(calendar.selected).toBe('2026-11-17');
    expect(toast()).toBe('Added “(No title)”');
  });

  it('selects the day the event shows on in the system zone', async () => {
    vi.spyOn(api, 'checkEvent').mockResolvedValue({
      yourStart: '2026-11-16T20:00',
      yourEnd: '2026-11-16T21:00',
      clearsDeleted: 0,
    });
    await openNew('2026-11-17');
    change((f) => ({ ...f, zoneStart: 'Asia/Tokyo', zoneEnd: 'Asia/Tokyo' }));
    await save();
    expect(calendar.selected).toBe('2026-11-16');
  });

  it('keeps the form and shows the message when the input is refused', async () => {
    await openNew('2026-11-30');
    change((f) => ({ ...f, endDate: '2026-11-29' }));
    await save();
    expect(editor.draft?.error).toMatch(/end is before the start/);
  });

  it('warns before bringing deleted dates back', async () => {
    const occurrence = await series();
    await openEvent(occurrence);
    await removeOccurrence();
    expect(toast()).toBe('This occurrence deleted');
    await openEvent(occurrence);
    change((f) => ({ ...f, startTime: 600, endTime: 660 }));
    const update = vi.spyOn(api, 'updateEvent');
    await save();
    expect([editor.draft?.bar, editor.draft?.clears]).toEqual(['series', 1]);
    expect(update).not.toHaveBeenCalled();
    await save(true);
    expect(toast()).toBe('Saved “Stand-up”');
  });

  it('closes with a message when the event is gone', async () => {
    await openEvent(await series());
    vi.spyOn(api, 'updateEvent').mockRejectedValue({ kind: 'notFound', message: 'Gone.' });
    await save();
    expect(editor.draft).toBeNull();
    expect(toast()).toBe('Gone.');
  });
});

describe('after saving a series', () => {
  it('stays on the selected day when the start did not change', async () => {
    const occurrence = await series();
    select('2026-12-02');
    await openEvent(occurrence);
    title('Renamed');
    await save();
    expect(calendar.selected).toBe('2026-12-02');
  });

  it('goes to the new start when the start changed', async () => {
    const occurrence = await series();
    select('2026-12-02');
    await openEvent(occurrence);
    change((f) => ({ ...f, startDate: '2026-12-05', endDate: '2026-12-05' }));
    await save();
    expect(calendar.selected).toBe('2026-12-05');
  });
});

describe('while saving', () => {
  it('takes no changes, attachments or other actions', async () => {
    await openEvent(await series());
    let done!: () => void;
    vi.spyOn(api, 'updateEvent').mockReturnValue(new Promise((r) => (done = () => r(null!))));
    const pick = vi.spyOn(api, 'pickAttachments');
    const draft = editor.draft!;
    const saving = save();
    title('Late typing');
    await attachFiles();
    duplicate();
    escape();
    cancel();
    askDeleteOccurrence();
    expect(editor.draft).toBe(draft);
    expect([draft.form.title, draft.bar, draft.busy]).toEqual(['Stand-up', null, true]);
    expect(pick).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(api.updateEvent).toHaveBeenCalled());
    done();
    await saving;
    expect(editor.draft).toBeNull();
  });
});

describe('Delete this one', () => {
  it('is immediate without changes', async () => {
    const remove = vi.spyOn(api, 'deleteOccurrence');
    await openEvent(await series());
    askDeleteOccurrence();
    await vi.waitFor(() => expect(editor.draft).toBeNull());
    expect(remove).toHaveBeenCalledOnce();
  });

  it('asks first when changes would be lost', async () => {
    const remove = vi.spyOn(api, 'deleteOccurrence');
    await openEvent(await series());
    title('Changed');
    askDeleteOccurrence();
    expect(editor.draft?.bar).toBe('deleteOccurrence');
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('typing', () => {
  it('changes the form in place', async () => {
    await openNew('2026-11-30');
    const form = editor.draft!.form;
    title('A');
    expect(editor.draft!.form).toBe(form);
    expect(editor.draft!.form.title).toBe('A');
  });
});

describe('duplicate', () => {
  it('is a new, unsaved event', async () => {
    await openEvent(await series());
    duplicate();
    expect(editor.draft?.form.title).toBe('Stand-up (copy)');
    expect(editor.draft?.origin.eventId).toBeNull();
    expect(editor.draft?.dirty).toBe(true);
  });
});

describe('attaching', () => {
  const picked: PickedFiles = { files: [{ token: 't', name: 'a', size: 1 }], skipped: [] };

  it('gives the files to the form that asked, which may have been edited meanwhile', async () => {
    let answer!: (p: PickedFiles) => void;
    vi.spyOn(api, 'pickAttachments').mockReturnValue(new Promise((r) => (answer = r)));
    await openNew('2026-11-30');
    const waiting = attachFiles();
    expect(editor.draft?.picking).toBe(true);
    title('Typing');
    answer(picked);
    await waiting;
    expect(editor.draft?.form.added).toEqual(picked.files);
    expect(editor.draft?.form.title).toBe('Typing');
  });

  it('drops the files when that form is gone', async () => {
    let answer!: (p: PickedFiles) => void;
    vi.spyOn(api, 'pickAttachments').mockReturnValue(new Promise((r) => (answer = r)));
    await openNew('2026-11-30');
    const waiting = attachFiles();
    closeEditor();
    await openNew('2026-12-01');
    answer(picked);
    await waiting;
    expect(editor.draft?.form.added).toEqual([]);
  });

  it('stops at 20 files and says which were left out', async () => {
    const files = Array.from({ length: 22 }, (_, i) => ({ token: `${i}`, name: `f${i}`, size: 1 }));
    vi.spyOn(api, 'pickAttachments').mockResolvedValue({ files, skipped: [] });
    await openNew('2026-11-30');
    await attachFiles();
    expect(editor.draft?.form.added).toHaveLength(20);
    expect(editor.draft?.skipped.map((s) => s.name)).toEqual(['f20', 'f21']);
  });
});
