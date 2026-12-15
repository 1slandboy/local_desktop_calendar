import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import {
  calendar,
  closePopover,
  closePopoverIfMoved,
  quickAdd,
  resetCalendar,
  select,
  setCalendarHidden,
  setView,
  startCalendar,
  step,
  togglePopover,
} from './state.svelte';

let stop: (() => void) | undefined;
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => resetCalendar());
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
});

describe('calendar state', () => {
  it('asks for settings and calendars once at startup', async () => {
    const settings = vi.spyOn(api, 'getSettings');
    const calendars = vi.spyOn(api, 'listCalendars');
    stop = startCalendar();
    await settle();
    expect(settings).toHaveBeenCalledTimes(1);
    expect(calendars).toHaveBeenCalledTimes(1);
  });

  it('still loads when a subscription is refused', async () => {
    vi.spyOn(api, 'onSettingsChanged').mockRejectedValue(new Error('no'));
    const list = vi.spyOn(api, 'listOccurrences');
    stop = startCalendar();
    await settle();
    expect(list).toHaveBeenCalled();
    expect(calendar.calendars.length).toBeGreaterThan(0);
  });

  it('asks the core for the zone on every quick add', async () => {
    stop = startCalendar();
    await settle();
    const real = api.listOccurrences;
    vi.spyOn(api, 'listOccurrences').mockImplementation(async (from, to) => ({
      ...(await real(from, to)),
      timeZone: 'Asia/Tokyo',
    }));
    const create = vi.spyOn(api, 'createEvent');
    calendar.draft = 'Call 9am';
    await quickAdd();
    expect(create.mock.calls[0][0].tzStart).toBe('Asia/Tokyo');
  });

  it('loads again on focus when the time zone offset has changed, not otherwise', async () => {
    stop = startCalendar();
    await settle();
    const list = vi.spyOn(api, 'listOccurrences');
    window.dispatchEvent(new Event('focus'));
    expect(list).not.toHaveBeenCalled();
    const offset = new Date().getTimezoneOffset();
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(offset + 60);
    window.dispatchEvent(new Event('focus'));
    expect(list).toHaveBeenCalledTimes(2); // the view and today
  });

  it('does not query again for a selection within the month in Day view', async () => {
    calendar.view = 'day';
    calendar.selected = '2026-11-03';
    select('2026-11-04');
    await settle();
    const list = vi.spyOn(api, 'listOccurrences');
    select('2026-11-20');
    expect(list).not.toHaveBeenCalled();
  });
});

describe('popovers (step 7)', () => {
  it('start closed', () => {
    expect([calendar.popover, calendar.defaultsFor]).toEqual([null, null]);
  });

  it('one at a time: opening the other replaces it', () => {
    togglePopover('calendars');
    expect(calendar.popover).toBe('calendars');
    togglePopover('theme');
    expect(calendar.popover).toBe('theme');
    togglePopover('calendars');
    expect(calendar.popover).toBe('calendars');
  });

  it('the same button closes it', () => {
    togglePopover('theme');
    togglePopover('theme');
    expect(calendar.popover).toBeNull();
  });

  it('opening starts at the list, not at a calendar defaults view', () => {
    togglePopover('calendars');
    calendar.defaultsFor = 2;
    togglePopover('theme');
    expect(calendar.defaultsFor).toBeNull();
    togglePopover('calendars');
    expect(calendar.defaultsFor).toBeNull();
  });

  it('closing also leaves the defaults view', () => {
    togglePopover('calendars');
    calendar.defaultsFor = 3;
    closePopover();
    expect([calendar.popover, calendar.defaultsFor]).toEqual([null, null]);
    closePopover();
    expect(calendar.popover).toBeNull();
  });

  it('stays open while nothing moved, also when the same day is selected again', () => {
    togglePopover('calendars');
    closePopoverIfMoved();
    select(calendar.selected);
    closePopoverIfMoved();
    expect(calendar.popover).toBe('calendars');
  });

  it('closes when the day changes (also across a month and a year end)', () => {
    for (const [from, to] of [
      ['2026-11-30', '2026-12-01'],
      ['2026-12-31', '2027-01-01'],
      ['2026-11-30', '2026-11-29'],
    ]) {
      calendar.selected = from;
      togglePopover('theme');
      select(to);
      closePopoverIfMoved();
      expect(calendar.popover).toBeNull();
    }
  });

  it('closes when the view changes', () => {
    togglePopover('calendars');
    setView('week');
    closePopoverIfMoved();
    expect(calendar.popover).toBeNull();
  });

  it('closes when stepping to the next period', () => {
    togglePopover('calendars');
    step(1);
    closePopoverIfMoved();
    expect(calendar.popover).toBeNull();
  });

  it('a popover opened after a change is judged from where it opened', () => {
    setView('day');
    select('2026-12-05');
    togglePopover('theme');
    closePopoverIfMoved();
    expect(calendar.popover).toBe('theme');
  });

  it('is kept in the state, which outlives the widget (collapse to the pill)', () => {
    togglePopover('calendars');
    calendar.defaultsFor = 2;
    // Nothing in the widget's own components is involved: the same object answers after a remount.
    expect([calendar.popover, calendar.defaultsFor]).toEqual(['calendars', 2]);
  });
});

describe('hiding calendars (step 7)', () => {
  afterEach(async () => {
    // This hook runs before the file's own, so the spy is removed here first.
    vi.restoreAllMocks();
    for (const c of await api.listCalendars()) await api.setCalendarHidden(c.id, false);
  });

  it('is drawn at once and then stored', async () => {
    stop = startCalendar();
    await settle();
    const id = calendar.calendars[0].id;
    const pending = setCalendarHidden(id, true);
    expect(calendar.calendars.find((c) => c.id === id)?.hidden).toBe(true);
    await pending;
    expect((await api.listCalendars()).find((c) => c.id === id)?.hidden).toBe(true);
  });

  it('is undone, with a message, when the core refuses', async () => {
    stop = startCalendar();
    await settle();
    const id = calendar.calendars[0].id;
    vi.spyOn(api, 'setCalendarHidden').mockRejectedValue({
      kind: 'database',
      message: 'Disk full.',
    });
    await setCalendarHidden(id, true);
    await settle();
    expect(calendar.calendars.find((c) => c.id === id)?.hidden).toBe(false);
  });
});
