import { expect, test, type Locator, type Page } from '@playwright/test';
import { INK, THEMES, settle } from './helpers';

// Step 5, the event editor (BUILD_V1.md 4.6), against the dev server and its in-memory mock (src/lib/mock.ts).
// Expected values come from docs/design/mockup.dc.html (the editor markup); BUILD_V1.md wins where they differ.
// The clock is Monday 30 November 2026, 08:42, as in calendar.spec.ts. The mock's system zone is UTC and it does no
// zone arithmetic: real conversions are checked in the app by scripts/devtools/editor-check.mjs.

const ZONE = 'America/New_York';
const NOW = '2026-11-30T08:42:00-05:00';

test.use({ viewport: { width: 1200, height: 660 }, timezoneId: ZONE });

async function open(page: Page, query = '') {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/?${query}`);
  await expect(page.getByLabel('Calendar', { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

// ------------------------------------------------------------------------------------------------------- locators

const dialog = (page: Page) => page.getByRole('dialog', { name: /^(New|Edit) event$/ });
const button = (page: Page, name: string) =>
  dialog(page).getByRole('button', { name, exact: true });
const textbox = (page: Page, name: string) =>
  dialog(page).getByRole('textbox', { name, exact: true });
const combo = (page: Page, name: string) =>
  dialog(page).getByRole('combobox', { name, exact: true });
const allDay = (page: Page) => dialog(page).getByRole('checkbox', { name: 'All day' });
const amounts = (page: Page) =>
  dialog(page).getByRole('spinbutton', { name: 'Notify how many', exact: true });
const cell = (page: Page, day: string) => page.locator(`.cell[data-day="${day}"]`);
const chip = (page: Page, day: string, title: string) =>
  cell(page, day).locator('.chip', { hasText: title });
const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text });
const alert = (page: Page) => dialog(page).getByRole('alert');
const bar = (page: Page) => dialog(page).getByRole('group', { name: 'Confirm' });
const pill = (page: Page) => page.getByRole('button', { name: 'Open the calendar' });
const picker = (page: Page) => page.getByRole('dialog', { name: 'Choose a date' });

/** Scrolls a trigger into view first: a scroll event arriving after the click would close the menu again. */
async function press(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(80);
  await target.click();
}

async function choose(page: Page, label: string, option: string | RegExp) {
  await press(page, combo(page, label));
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

/** `day` as the picker names it, e.g. "Thu, Dec 31, 2026"; pages forward from the month shown. */
async function pickDate(page: Page, label: string, day: string) {
  await press(page, button(page, label));
  const target = picker(page).getByRole('button', { name: day, exact: true });
  for (let i = 0; i < 24 && (await target.count()) === 0; i++)
    await picker(page).getByRole('button', { name: 'Next month' }).click();
  await target.click();
  await expect(picker(page)).toHaveCount(0);
}

async function newEvent(page: Page) {
  await page.getByRole('button', { name: 'New event', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await settle(page);
}

/** Through the summary card (step 6): the event, then Edit. */
async function openChip(page: Page, day: string, title: string) {
  await chip(page, day, title).click();
  await page.getByRole('button', { name: 'Edit event', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Edit event' })).toBeVisible();
  await settle(page);
}

async function save(page: Page) {
  await button(page, 'Save').click();
  await expect(dialog(page)).toHaveCount(0);
}

// -------------------------------------------------------------------------------------------- the page's own data

interface Input {
  title: string;
  start: string;
  end?: string;
  calendarId?: number;
  repeat?: { freq: string; interval?: number; count?: number } | null;
  reminders?: { amount: number; unit: string }[];
  location?: string;
}

/** Adds events through the page's own api object; returns their ids. */
async function add(page: Page, events: Input[]): Promise<number[]> {
  return page.evaluate(async (list) => {
    const path = '/src/lib/api.ts';
    const { api } = await import(/* @vite-ignore */ path);
    const ids: number[] = [];
    for (const e of list) {
      const timed = e.start.includes('T');
      const created = await api.createEvent({
        calendarId: 2,
        allDay: !timed,
        tzStart: timed ? 'UTC' : null,
        end: e.start,
        ...e,
      });
      ids.push(created.id);
    }
    return ids;
  }, events);
}

async function call<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ([name, list]) => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      return api[name](...list);
    },
    [method, args] as const,
  ) as Promise<T>;
}

interface Stored {
  id: number;
  title: string;
  calendarId: number;
  color: string | null;
  allDay: boolean;
  start: string;
  end: string;
  location: string;
  description: string;
  tzStart: string | null;
  repeat: {
    freq: string;
    interval: number;
    weekdays: number[];
    until: string | null;
    count: number | null;
  } | null;
  reminders: { amount: number; unit: string }[];
  attachments: { id: number; fileName: string }[];
  deletedOccurrences: number;
}

interface Occurrence {
  eventId: number;
  title: string;
  occurrenceDate: string;
}

const occurrences = async (page: Page, from = '2026-11-01', to = '2027-03-31') =>
  (await call<{ occurrences: Occurrence[] }>(page, 'listOccurrences', from, to)).occurrences;
const datesOf = async (page: Page, title: string, from?: string, to?: string) =>
  (await occurrences(page, from, to)).filter((o) => o.title === title).map((o) => o.occurrenceDate);

/** Every stored event with an occurrence from Nov 2026 to Mar 2027. */
async function stored(page: Page): Promise<Stored[]> {
  const ids = [...new Set((await occurrences(page)).map((o) => o.eventId))];
  const out: Stored[] = [];
  for (const id of ids) out.push(await call<Stored>(page, 'getEvent', id));
  return out.sort((a, b) => a.id - b.id);
}

const styles = (target: Locator, props: string[]) =>
  target.first().evaluate((el, names) => {
    const s = getComputedStyle(el);
    return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n)]));
  }, props);

const size = (target: Locator) =>
  target.first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.height)];
  });

// --------------------------------------------------------------------------------------------- looks, per theme

const SURFACE: Record<string, { scrim: string; panel: string }> = {
  glass: { scrim: 'rgba(8, 10, 30, 0.5)', panel: 'rgb(32, 36, 72)' },
  white: { scrim: 'rgba(20, 22, 40, 0.28)', panel: 'rgb(255, 255, 255)' },
  black: { scrim: 'rgba(0, 0, 0, 0.5)', panel: 'rgb(26, 26, 30)' },
  washi: { scrim: 'rgba(43, 35, 28, 0.26)', panel: 'rgb(248, 242, 231)' },
};
const WHITE = 'rgb(255, 255, 255)';
const DANGER = 'rgb(214, 58, 64)';
const CLEAR = 'rgba(0, 0, 0, 0)';

for (const theme of THEMES) {
  const ink = (a: number) => `rgba(${INK[theme.id]}, ${a})`;

  test.describe(`editor looks ${theme.id}`, () => {
    test('screenshots', async ({ page }) => {
      await open(page, `seed=1&theme=${theme.id}`);
      const shot = async (name: string) => {
        await page.mouse.move(0, 0);
        await settle(page);
        await page.screenshot({ path: `test-results/editor/${theme.id}-${name}.png` });
      };
      await newEvent(page);
      await shot('01-new-top');
      await choose(page, 'Repeat', 'Custom…');
      await press(page, button(page, 'Attach files'));
      await combo(page, 'Repeat ends').scrollIntoViewIfNeeded();
      await shot('02-new-custom-repeat');
      await button(page, 'Save').scrollIntoViewIfNeeded();
      await shot('03-new-bottom');
      await button(page, 'Close').scrollIntoViewIfNeeded();
      await press(page, combo(page, 'Start time'));
      await shot('04-time-list');
      await page.keyboard.press('Escape');
      await press(page, button(page, 'Start date'));
      await shot('05-date-picker');
      await page.keyboard.press('Escape');
      await pickDate(page, 'End date', 'Wed, Dec 30, 2026');
      await pickDate(page, 'Start date', 'Thu, Dec 31, 2026');
      await choose(page, 'Repeat ends', 'On date');
      await pickDate(page, 'Repeat until', 'Thu, Dec 31, 2026');
      await choose(page, 'End time zone', 'Seoul');
      await button(page, 'Start time zone').or(combo(page, 'Start time zone')).focus();
      await choose(page, 'Start time', '11:00 PM');
      await choose(page, 'End time', /^1:00 AM/);
      await pickDate(page, 'Start date', 'Thu, Dec 31, 2026');
      await button(page, 'Cancel').click();
      await shot('06-discard-bar');
      await button(page, 'Discard').click();

      await page.getByRole('button', { name: 'New event', exact: true }).click();
      await allDay(page).check();
      await pickDate(page, 'Start date', 'Thu, Dec 31, 2026');
      await choose(page, 'Repeat', 'Daily');
      await choose(page, 'Repeat ends', 'On date');
      await pickDate(page, 'Start date', 'Fri, Mar 5, 2027');
      await button(page, 'Save').click();
      await expect(alert(page)).toBeVisible();
      await shot('07-error');
    });

    test('scrim, panel and heading match the mockup', async ({ page }) => {
      await open(page, `theme=${theme.id}`);
      await newEvent(page);
      const scrim = page.locator('[data-layer="dialog"] > div').first();
      expect(
        await styles(scrim, ['background-color', 'padding-top', 'padding-left', 'display']),
      ).toEqual({
        'background-color': SURFACE[theme.id].scrim,
        'padding-top': '16px',
        'padding-left': '16px',
        display: 'flex',
      });
      expect(await scrim.boundingBox()).toEqual({ x: 0, y: 0, width: 1200, height: 660 });
      const panel = dialog(page);
      expect(
        await styles(panel, [
          'padding-top',
          'padding-left',
          'border-top-left-radius',
          'row-gap',
          'background-color',
          'border-top-width',
          'border-top-color',
          'overflow-y',
          'backdrop-filter',
        ]),
      ).toEqual({
        'padding-top': '22px',
        'padding-left': '22px',
        'border-top-left-radius': '22px',
        'row-gap': '14px',
        'background-color': SURFACE[theme.id].panel,
        'border-top-width': '1px',
        'border-top-color': ink(0.22),
        'overflow-y': 'auto',
        // Solid and unblurred (BUILD_V1.md 4.6): the blur did nothing in the transparent window.
        'backdrop-filter': 'none',
      });
      const box = (await panel.boundingBox())!;
      expect(Math.round(box.width)).toBe(620);
      expect(box.height).toBeLessThanOrEqual(660 - 32);
      expect(
        await styles(panel.locator('h2'), ['font-size', 'font-weight', 'color', 'margin-top']),
      ).toEqual({
        'font-size': '20px',
        'font-weight': '700',
        color: theme.fg,
        'margin-top': '0px',
      });
      expect(await size(button(page, 'Close'))).toEqual([36, 36]);
    });

    test('fields match the mockup', async ({ page }) => {
      await open(page, `theme=${theme.id}`);
      await newEvent(page);
      // The title field takes the focus, so it shows the focused border.
      await expect(textbox(page, 'Title')).toBeFocused();
      expect(await styles(textbox(page, 'Title'), ['height', 'font-size', 'font-weight'])).toEqual({
        height: '46px',
        'font-size': '17px',
        'font-weight': '600',
      });
      expect(await styles(dialog(page).locator('label').first(), ['font-size', 'color'])).toEqual({
        'font-size': '12px',
        color: ink(0.8),
      });
      const field = {
        height: '40px',
        'border-top-left-radius': '10px',
        'border-top-width': '1px',
        'border-top-color': ink(0.25),
        'background-color': ink(0.1),
        'font-size': '14px',
      };
      const props = Object.keys(field);
      expect(await styles(textbox(page, 'Location'), props)).toEqual(field);
      for (const name of ['Calendar', 'Start time', 'End time zone', 'Repeat']) {
        await expect.soft(combo(page, name)).toBeVisible();
        expect(await styles(combo(page, name), props), name).toEqual(field);
      }
      expect(await styles(button(page, 'Start date'), props)).toEqual(field);
      expect(Math.round((await combo(page, 'Calendar').boundingBox())!.width)).toBe(170);
      expect(Math.round((await combo(page, 'Repeat').boundingBox())!.width)).toBe(170);
      expect(
        await styles(textbox(page, 'Description'), [
          'border-top-left-radius',
          'padding-top',
          'padding-left',
          'resize',
        ]),
      ).toEqual({
        'border-top-left-radius': '10px',
        'padding-top': '10px',
        'padding-left': '12px',
        resize: 'none',
      });
      await expect(textbox(page, 'Description')).toHaveAttribute('rows', '3');

      // Starts and Ends: a 56px label column, 8px gaps, and no date or time cut off.
      const grid = textbox(page, 'Title')
        .page()
        .getByRole('button', { name: 'Start date' })
        .locator('xpath=ancestor::div[contains(@class,"when")]');
      const columns = await styles(grid, ['grid-template-columns', 'column-gap', 'row-gap']);
      expect(columns['grid-template-columns'].split(' ')[0]).toBe('56px');
      expect([columns['column-gap'], columns['row-gap']]).toEqual(['8px', '8px']);
      const cut = await grid.evaluate((el) =>
        [...el.querySelectorAll('.text')]
          .filter((t) => t.scrollWidth > t.clientWidth)
          .map((t) => t.textContent),
      );
      expect(cut).toEqual([]);

      // Swatches: nine 28px circles; the chosen one has a 3px ring in the text colour.
      const swatch = (name: string) => button(page, name);
      for (const name of ['Calendar colour', 'Colour 1', 'Colour 8'])
        expect(await size(swatch(name)), name).toEqual([28, 28]);
      const ring = ['border-top-width', 'border-top-color', 'border-top-left-radius'];
      expect(await styles(swatch('Calendar colour'), ring)).toEqual({
        'border-top-width': '3px',
        'border-top-color': theme.fg,
        'border-top-left-radius': '14px',
      });
      expect(await styles(swatch('Colour 1'), ring)).toEqual({
        'border-top-width': '2px',
        'border-top-color': ink(0.2),
        'border-top-left-radius': '14px',
      });
      expect((await styles(swatch('Calendar colour'), ['box-shadow']))['box-shadow']).toContain(
        '0px 0px 0px 4px inset',
      );
      expect(await size(allDay(page))).toEqual([18, 18]);
    });

    test('repeat, attachment and notification controls match the mockup', async ({ page }) => {
      await open(page, `theme=${theme.id}`);
      await newEvent(page);
      await choose(page, 'Repeat', 'Custom…');
      const day = button(page, 'Monday');
      expect(await size(day)).toEqual([34, 34]);
      const dayProps = [
        'border-top-left-radius',
        'border-top-color',
        'background-color',
        'color',
        'font-size',
        'font-weight',
      ];
      const off = {
        'border-top-left-radius': '17px',
        'border-top-color': ink(0.3),
        'background-color': CLEAR,
        color: theme.fg,
        'font-size': '12px',
        'font-weight': '700',
      };
      expect(await styles(button(page, 'Tuesday'), dayProps)).toEqual(off);
      expect(await styles(day, dayProps)).toEqual({
        ...off,
        'background-color': theme.accent,
        color: WHITE,
      });
      expect((await size(dialog(page).getByRole('spinbutton', { name: 'Repeat every' })))[0]).toBe(
        64,
      );
      expect((await size(combo(page, 'Repeat unit')))[0]).toBe(120);
      expect((await size(combo(page, 'Repeat ends')))[0]).toBe(130);

      await press(page, button(page, 'Attach files'));
      const pillProps = [
        'height',
        'border-top-left-radius',
        'background-color',
        'font-size',
        'font-weight',
      ];
      const small = {
        height: '32px',
        'border-top-left-radius': '16px',
        'background-color': ink(0.1),
        'font-size': '13px',
        'font-weight': '600',
      };
      await page.mouse.move(0, 0);
      await settle(page);
      expect(await styles(button(page, 'Attach files'), pillProps)).toEqual(small);
      expect(await styles(button(page, '+ Add notification'), pillProps)).toEqual(small);
      const file = button(page, 'Remove attachment Agenda.pdf').locator('..');
      expect(
        await styles(file, [
          'height',
          'border-top-left-radius',
          'padding-left',
          'padding-right',
          'background-color',
          'font-size',
        ]),
      ).toEqual({
        height: '32px',
        'border-top-left-radius': '16px',
        'padding-left': '12px',
        'padding-right': '4px',
        'background-color': ink(0.12),
        'font-size': '13px',
      });
      expect(await size(button(page, 'Remove attachment Agenda.pdf'))).toEqual([26, 26]);
      expect((await size(amounts(page)))[0]).toBe(72);
      expect((await size(combo(page, 'Notification unit')))[0]).toBe(120);
      expect(await size(button(page, 'Remove notification 1'))).toEqual([32, 32]);
    });

    test('footer buttons and error box match the mockup', async ({ page }) => {
      await open(page, `theme=${theme.id}`);
      await add(page, [{ title: 'Sample', start: '2026-11-30T09:00', end: '2026-11-30T10:00' }]);
      await openChip(page, '2026-11-30', 'Sample');
      const props = [
        'height',
        'padding-left',
        'border-top-left-radius',
        'background-color',
        'color',
        'font-size',
        'font-weight',
      ];
      const look = (padding: string, bg: string, color: string, font: string, weight: string) => ({
        height: '40px',
        'padding-left': padding,
        'border-top-left-radius': '20px',
        'background-color': bg,
        color,
        'font-size': font,
        'font-weight': weight,
      });
      await page.mouse.move(0, 0);
      await settle(page);
      expect(await size(button(page, 'Duplicate'))).toEqual([expect.any(Number), 40]);
      expect(await styles(button(page, 'Delete'), props)).toEqual(
        look('18px', DANGER, WHITE, '14px', '700'),
      );
      expect(await styles(button(page, 'Cancel'), props)).toEqual(
        look('16px', ink(0.1), theme.fg, '14px', '600'),
      );
      expect(await styles(button(page, 'Save'), props)).toEqual(
        look('22px', theme.accent, WHITE, '14px', '700'),
      );

      await press(page, combo(page, 'End time'));
      await page.keyboard.press('Escape');
      await pickDate(page, 'End date', 'Mon, Nov 30, 2026');
      await allDay(page).check();
      await pickDate(page, 'Start date', 'Wed, Dec 2, 2026');
      await choose(page, 'Repeat', 'Daily');
      await choose(page, 'Repeat ends', 'On date');
      await pickDate(page, 'Start date', 'Fri, Mar 5, 2027');
      await button(page, 'Save').click();
      expect(
        await styles(alert(page), [
          'padding-top',
          'padding-left',
          'border-top-left-radius',
          'border-top-width',
          'font-size',
        ]),
      ).toEqual({
        'padding-top': '10px',
        'padding-left': '12px',
        'border-top-left-radius': '10px',
        'border-top-width': '1px',
        'font-size': '13.5px',
      });
      expect((await styles(alert(page), ['background-color']))['background-color']).not.toBe(CLEAR);
    });
  });
}

// Deviations from the mockup markup are kept as their own tests so that each one is named.
test.describe('editor looks, mockup details', () => {
  test('the panel casts the mockup shadow', async ({ page }) => {
    await open(page);
    await newEvent(page);
    expect((await styles(dialog(page), ['box-shadow']))['box-shadow']).toBe(
      'rgba(5, 8, 30, 0.55) 0px 24px 60px 0px',
    );
  });

  test('Duplicate has the mockup padding and text', async ({ page }) => {
    await open(page);
    await add(page, [{ title: 'Sample', start: '2026-11-30' }]);
    await openChip(page, '2026-11-30', 'Sample');
    expect(
      await styles(button(page, 'Duplicate'), ['padding-left', 'padding-right', 'font-size']),
    ).toEqual({ 'padding-left': '14px', 'padding-right': '14px', 'font-size': '13.5px' });
  });

  test('the heading has the mockup letter spacing', async ({ page }) => {
    await open(page);
    await newEvent(page);
    expect((await styles(dialog(page).locator('h2'), ['letter-spacing']))['letter-spacing']).toBe(
      '-0.3px',
    );
  });
});

// ---------------------------------------------------------------------------------------------- create and edit

test.describe('create', () => {
  test('New event starts with the defaults and saves what was typed', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await expect(textbox(page, 'Title')).toHaveValue('');
    await expect(textbox(page, 'Title')).toHaveAttribute('placeholder', 'Add a title');
    await expect(combo(page, 'Calendar')).toHaveText('Personal');
    await expect(button(page, 'Start date')).toHaveText('Mon, Nov 30, 2026');
    await expect(button(page, 'End date')).toHaveText('Mon, Nov 30, 2026');
    await expect(combo(page, 'Start time')).toHaveText('9:00 AM');
    await expect(combo(page, 'End time')).toHaveText('10:00 AM (1 hr)');
    await expect(combo(page, 'Repeat')).toHaveText('Does not repeat');
    await expect(amounts(page)).toHaveValue('10');
    await expect(button(page, 'Delete')).toHaveCount(0);
    await expect(button(page, 'Duplicate')).toHaveCount(0);

    await textbox(page, 'Title').fill('Sample review');
    await textbox(page, 'Location').fill('Room 2');
    await textbox(page, 'Description').fill('First line\nSecond line');
    await choose(page, 'Calendar', 'Work');
    await button(page, 'Colour 3').click();
    await save(page);

    await expect(toast(page, 'Added “Sample review”')).toBeVisible();
    await expect(chip(page, '2026-11-30', 'Sample review')).toBeVisible();
    expect(await stored(page)).toMatchObject([
      {
        title: 'Sample review',
        calendarId: 1,
        color: '#ffe066',
        allDay: false,
        start: '2026-11-30T09:00',
        end: '2026-11-30T10:00',
        tzStart: 'UTC',
        location: 'Room 2',
        description: 'First line\nSecond line',
        repeat: null,
        reminders: [{ amount: 10, unit: 'minutes' }],
        attachments: [],
      },
    ]);
  });

  test('the day + button uses that day; an empty title saves as (No title)', async ({ page }) => {
    await open(page);
    await cell(page, '2026-12-01').hover();
    await page.getByRole('button', { name: 'New event on Tue, Dec 1' }).click();
    await expect(button(page, 'Start date')).toHaveText('Tue, Dec 1, 2026');
    await textbox(page, 'Title').fill('   ');
    await save(page);
    expect(await stored(page)).toMatchObject([{ title: '(No title)', start: '2026-12-01T09:00' }]);
  });

  test('New event uses the selected day', async ({ page }) => {
    await open(page);
    await page
      .getByRole('group', { name: 'Calendar view' })
      .getByRole('button', { name: 'Day', exact: true })
      .click();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await newEvent(page);
    await expect(button(page, 'Start date')).toHaveText('Tue, Dec 1, 2026');
  });

  test('an all-day, multi-day event over the year end', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await textbox(page, 'Title').fill('Winter break');
    await allDay(page).check();
    for (const name of ['Start time', 'End time', 'Start time zone', 'End time zone'])
      await expect(combo(page, name)).toHaveCount(0);
    await pickDate(page, 'Start date', 'Thu, Dec 31, 2026');
    await expect(button(page, 'End date')).toHaveText('Thu, Dec 31, 2026');
    await pickDate(page, 'End date', 'Sat, Jan 2, 2027');
    await save(page);
    expect(await stored(page)).toMatchObject([
      { allDay: true, start: '2026-12-31', end: '2027-01-02', tzStart: null },
    ]);
  });
});

test.describe('edit', () => {
  test('saves changes to the same event', async ({ page }) => {
    await open(page);
    const [id] = await add(page, [
      { title: 'Sample', start: '2026-11-30T11:00', end: '2026-11-30T11:30' },
    ]);
    await openChip(page, '2026-11-30', 'Sample');
    await expect(textbox(page, 'Title')).toHaveValue('Sample');
    await expect(combo(page, 'Start time')).toHaveText('11:00 AM');
    await textbox(page, 'Title').fill('Sample moved');
    await choose(page, 'Start time', '1:00 PM');
    await save(page);
    await expect(toast(page, 'Saved “Sample moved”')).toBeVisible();
    expect(await stored(page)).toMatchObject([
      { id, title: 'Sample moved', start: '2026-11-30T13:00', end: '2026-11-30T13:30' },
    ]);
  });

  test('a series shows its own start and says that changes apply to all of it', async ({
    page,
  }) => {
    await open(page);
    await add(page, [
      {
        title: 'Standup',
        start: '2026-11-23T09:00',
        end: '2026-11-23T09:15',
        repeat: { freq: 'weekly' },
      },
    ]);
    await openChip(page, '2026-11-30', 'Standup');
    await expect(dialog(page)).toContainText(
      'This event repeats. Changes apply to the whole series.',
    );
    await expect(button(page, 'Start date')).toHaveText('Mon, Nov 23, 2026');
    await expect(combo(page, 'Repeat')).toHaveText('Weekly');
    await expect(button(page, 'Delete this one')).toBeVisible();
    await expect(button(page, 'Delete series')).toBeVisible();
    await expect(button(page, 'Delete')).toHaveCount(0);
  });

  for (const action of ['Save', 'Delete'] as const) {
    test(`${action} on an event that vanished closes the editor and says so`, async ({ page }) => {
      await open(page, 'gone=1');
      await add(page, [{ title: 'Sample', start: '2026-11-30' }]);
      await openChip(page, '2026-11-30', 'Sample');
      await button(page, action).click();
      if (action === 'Delete')
        await bar(page).getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(toast(page, 'That event no longer exists.')).toBeVisible();
    });
  }
});

// --------------------------------------------------------------------------------------------- delete, duplicate

test.describe('delete', () => {
  test('a single event asks first; Cancel keeps it', async ({ page }) => {
    await open(page);
    await add(page, [{ title: 'Sample', start: '2026-11-30' }]);
    await openChip(page, '2026-11-30', 'Sample');
    await button(page, 'Delete').click();
    await expect(bar(page)).toContainText('Delete this event? This cannot be undone.');
    const keep = bar(page).getByRole('button', { name: 'Cancel', exact: true });
    await expect(keep).toBeFocused();
    await keep.click();
    await expect(bar(page)).toHaveCount(0);
    expect(await stored(page)).toHaveLength(1);

    await button(page, 'Delete').click();
    await page.keyboard.press('Escape'); // the bar goes first, the editor stays
    await expect(bar(page)).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();

    await button(page, 'Delete').click();
    await bar(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(toast(page, 'Event deleted')).toBeVisible();
    expect(await stored(page)).toEqual([]);
    await expect(page.locator('.chip')).toHaveCount(0);
  });

  test('Delete this one removes the clicked date at once', async ({ page }) => {
    await open(page);
    await add(page, [
      { title: 'Daily note', start: '2026-12-30', repeat: { freq: 'daily', count: 4 } },
    ]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await openChip(page, '2026-12-31', 'Daily note');
    await button(page, 'Delete this one').click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(toast(page, 'This occurrence deleted')).toBeVisible();
    expect(await datesOf(page, 'Daily note')).toEqual(['2026-12-30', '2027-01-01', '2027-01-02']);
  });

  test('Delete series asks first and removes every date', async ({ page }) => {
    await open(page);
    await add(page, [{ title: 'Daily note', start: '2026-11-30', repeat: { freq: 'daily' } }]);
    await openChip(page, '2026-11-30', 'Daily note');
    await button(page, 'Delete series').click();
    await expect(bar(page)).toContainText('Delete the whole series? This cannot be undone.');
    await bar(page).getByRole('button', { name: 'Delete series', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await occurrences(page)).toEqual([]);
  });
});

test.describe('duplicate', () => {
  test('opens a copy that is saved as a second event with its own files', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await textbox(page, 'Title').fill('Sample');
    await press(page, button(page, 'Attach files'));
    await save(page);
    await openChip(page, '2026-11-30', 'Sample');
    await button(page, 'Duplicate').click();
    await expect(page.getByRole('dialog', { name: 'New event' })).toBeVisible();
    await expect(textbox(page, 'Title')).toHaveValue('Sample (copy)');
    await expect(button(page, 'Delete')).toHaveCount(0);
    await expect(button(page, 'Remove attachment Agenda.pdf')).toBeVisible();
    // Nothing is stored yet, and closing the copy asks first.
    expect(await stored(page)).toHaveLength(1);
    await button(page, 'Cancel').click();
    await expect(bar(page)).toContainText('Discard changes?');
    await bar(page).getByRole('button', { name: 'Keep editing' }).click();
    await save(page);

    const [first, copy] = await stored(page);
    expect([first.title, copy.title]).toEqual(['Sample', 'Sample (copy)']);
    expect(copy.attachments.map((a) => a.fileName)).toEqual(['Agenda.pdf', 'Floor plan.png']);
    const ids = [...first.attachments, ...copy.attachments].map((a) => a.id);
    expect(new Set(ids).size).toBe(4);
  });

  test('a copy of a series has every date again and asks no warning', async ({ page }) => {
    await open(page);
    const [id] = await add(page, [
      { title: 'Daily note', start: '2026-11-30', repeat: { freq: 'daily', count: 3 } },
    ]);
    await call(page, 'deleteOccurrence', id, '2026-12-01');
    await openChip(page, '2026-11-30', 'Daily note');
    await button(page, 'Duplicate').click();
    await save(page);
    expect(await datesOf(page, 'Daily note (copy)')).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
    expect(await datesOf(page, 'Daily note')).toEqual(['2026-11-30', '2026-12-02']);
  });
});

// -------------------------------------------------------------------------------------------- unsaved, keyboard

const CLOSERS: [string, (page: Page) => Promise<void>][] = [
  ['Cancel', (page) => button(page, 'Cancel').click()],
  ['the close button', (page) => button(page, 'Close').click()],
  ['Esc', (page) => page.keyboard.press('Escape')],
];

test.describe('unsaved changes', () => {
  for (const [name, close] of CLOSERS) {
    test(`${name}: at once when unchanged, asks when changed`, async ({ page }) => {
      await open(page);
      await newEvent(page);
      await close(page);
      await expect(dialog(page)).toHaveCount(0);

      await newEvent(page);
      await textbox(page, 'Title').fill('x');
      await close(page);
      await expect(bar(page)).toContainText('Discard changes?');
      await expect(bar(page).getByRole('button', { name: 'Keep editing' })).toBeFocused();
      await bar(page).getByRole('button', { name: 'Keep editing' }).click();
      await expect(textbox(page, 'Title')).toHaveValue('x');
      await close(page);
      await bar(page).getByRole('button', { name: 'Discard' }).click();
      await expect(dialog(page)).toHaveCount(0);
      expect(await occurrences(page)).toEqual([]);
    });
  }

  test('opening stored events of every kind changes nothing', async ({ page }) => {
    await open(page);
    await add(page, [
      { title: 'Timed', start: '2026-11-30T22:00', end: '2026-12-01T06:30' },
      { title: 'Days', start: '2026-12-02', end: '2026-12-04', reminders: [] },
      {
        title: 'Rule',
        start: '2026-11-18',
        repeat: { freq: 'weekly', interval: 2, count: 5 },
        reminders: [{ amount: 2, unit: 'weeks' }],
      },
    ]);
    for (const [day, title] of [
      ['2026-11-30', 'Timed'],
      ['2026-12-02', 'Days'],
      ['2026-11-18', 'Rule'],
    ]) {
      await openChip(page, day, title);
      await page.keyboard.press('Escape');
      await expect(dialog(page), title).toHaveCount(0);
    }
  });

  test('changing something back is not a change', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await choose(page, 'Calendar', 'Work');
    await choose(page, 'Calendar', 'Personal');
    await allDay(page).check();
    await allDay(page).uncheck();
    await button(page, 'Cancel').click();
    await expect(dialog(page)).toHaveCount(0);
  });
});

test.describe('keyboard', () => {
  test('Esc closes an open menu or picker first', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await textbox(page, 'Title').fill('x');
    for (const trigger of [
      combo(page, 'Calendar'),
      combo(page, 'Start time'),
      combo(page, 'Start time zone'),
      combo(page, 'Repeat'),
      button(page, 'Start date'),
    ]) {
      await press(page, trigger);
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(dialog(page)).toBeVisible();
      await expect(bar(page)).toHaveCount(0);
    }
    await page.keyboard.press('Escape');
    await expect(bar(page)).toContainText('Discard changes?');
    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
    await expect(textbox(page, 'Title')).toHaveValue('x');
  });

  // Leaving a long text field scrolls its text back, which must not count as the dialog scrolling.
  for (const field of ['Title', 'Location']) {
    test(`a menu stays open on the first click after a long ${field}`, async ({ page }) => {
      await open(page);
      await newEvent(page);
      await textbox(page, field).fill('long words '.repeat(40));
      const trigger = combo(page, 'Calendar');
      await trigger.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await trigger.click();
      await page.waitForTimeout(200);
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    });
  }

  for (const field of ['Title', 'Description']) {
    test(`Ctrl+Enter saves from ${field}`, async ({ page }) => {
      await open(page);
      await newEvent(page);
      await textbox(page, 'Title').fill('Keyboard');
      await textbox(page, field).press('Control+Enter');
      await expect(dialog(page)).toHaveCount(0);
      expect(await stored(page)).toMatchObject([{ title: 'Keyboard', description: '' }]);
    });
  }

  test('Ctrl+Enter pressed twice saves once', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await textbox(page, 'Title').fill('Once');
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Control+Enter');
    await expect(dialog(page)).toHaveCount(0);
    expect(await stored(page)).toHaveLength(1);
  });

  test('Tab stays inside the dialog', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await button(page, 'Save').focus();
    await page.keyboard.press('Tab');
    await expect(button(page, 'Close')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(button(page, 'Save')).toBeFocused();
  });
});

// ---------------------------------------------------------------------------------------------- dates and times

test.describe('end moves with start', () => {
  test('the start date moves the end date by as much, over month and year ends', async ({
    page,
  }) => {
    await open(page);
    await add(page, [{ title: 'Trip', start: '2026-11-30', end: '2026-12-02' }]);
    await openChip(page, '2026-11-30', 'Trip');
    await pickDate(page, 'Start date', 'Thu, Dec 31, 2026');
    await expect(button(page, 'End date')).toHaveText('Sat, Jan 2, 2027');
    await pickDate(page, 'Start date', 'Sun, Feb 28, 2027');
    await expect(button(page, 'End date')).toHaveText('Tue, Mar 2, 2027');
  });

  test('the number of days is kept over a clock change', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await pickDate(page, 'End date', 'Wed, Dec 2, 2026');
    await pickDate(page, 'Start date', 'Sat, Mar 13, 2027'); // the US clocks change on Mar 14
    await expect(button(page, 'End date')).toHaveText('Mon, Mar 15, 2027');
    await expect(combo(page, 'Start time')).toHaveText('9:00 AM');
    await expect(combo(page, 'End time')).toHaveText('10:00 AM');
  });

  test('the start time keeps the duration on a same-day event', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await choose(page, 'End time', '10:30 AM (1.5 hr)');
    await choose(page, 'Start time', '2:00 PM');
    await expect(combo(page, 'End time')).toHaveText('3:30 PM (1.5 hr)');
    // Past midnight the end goes to the next day.
    await choose(page, 'Start time', '11:00 PM');
    await expect(button(page, 'End date')).toHaveText('Tue, Dec 1, 2026');
    await expect(combo(page, 'End time')).toHaveText('12:30 AM');
  });

  test('a time off the 15-minute grid is shown and kept', async ({ page }) => {
    await open(page);
    await add(page, [{ title: 'Odd', start: '2026-11-30T09:07', end: '2026-11-30T09:52' }]);
    await openChip(page, '2026-11-30', 'Odd');
    await expect(combo(page, 'Start time')).toHaveText('9:07 AM');
    await expect(combo(page, 'End time')).toHaveText('9:52 AM (45 min)');
    await press(page, combo(page, 'Start time'));
    await expect(page.getByRole('option', { name: '9:07 AM', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('"In your time" appears only when a zone differs', async ({ page }) => {
    await open(page);
    await newEvent(page);
    const line = dialog(page).getByText(/^In your time:/);
    await expect(line).toHaveCount(0);
    await choose(page, 'End time zone', 'Seoul');
    await expect(line).toHaveText('In your time: Mon, Nov 30 9:00 AM – 10:00 AM');
    await allDay(page).check();
    await expect(line).toHaveCount(0);
    await allDay(page).uncheck();
    await choose(page, 'End time zone', 'UTC');
    await expect(line).toHaveCount(0);
  });

  test('the zone list: system zone first, then the offered ones', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await press(page, combo(page, 'Start time zone'));
    await expect(page.getByRole('option')).toHaveText([
      'UTC',
      'Seoul',
      'Tokyo',
      'Shanghai',
      'Singapore',
      'Sydney',
      'Fiji',
      'London',
      'Paris',
      'New York',
      'Chicago',
      'Los Angeles',
    ]);
  });
});

// ------------------------------------------------------------------------------------------------ notifications

test.describe('notifications', () => {
  const defaults = async (page: Page) => {
    await call(page, 'setCalendarReminders', 1, [{ amount: 1, unit: 'days' }]);
    await call(page, 'setCalendarReminders', 3, []);
  };

  test('follow the calendar while untouched', async ({ page }) => {
    await open(page);
    await defaults(page);
    await newEvent(page);
    await expect(amounts(page)).toHaveValue('10');
    await choose(page, 'Calendar', 'Work');
    await expect(amounts(page)).toHaveValue('1');
    await expect(combo(page, 'Notification unit')).toHaveText('days');
    await choose(page, 'Calendar', 'Family');
    await expect(amounts(page)).toHaveCount(0);
    await expect(dialog(page)).toContainText('No notifications.');
  });

  for (const [touch, act] of [
    ['typing', async (page: Page) => amounts(page).fill('5')],
    ['removing', async (page: Page) => button(page, 'Remove notification 1').click()],
    ['adding', async (page: Page) => press(page, button(page, '+ Add notification'))],
  ] as const) {
    test(`stay as they are after ${touch}`, async ({ page }) => {
      await open(page);
      await defaults(page);
      await newEvent(page);
      await act(page);
      const before = await amounts(page).evaluateAll((l) =>
        l.map((i) => (i as HTMLInputElement).value),
      );
      await choose(page, 'Calendar', 'Work');
      expect(
        await amounts(page).evaluateAll((l) => l.map((i) => (i as HTMLInputElement).value)),
      ).toEqual(before);
    });
  }

  test('a stored event never takes another calendar defaults', async ({ page }) => {
    await open(page);
    await defaults(page);
    await add(page, [{ title: 'Sample', start: '2026-11-30', reminders: [] }]);
    await openChip(page, '2026-11-30', 'Sample');
    await choose(page, 'Calendar', 'Work');
    await expect(amounts(page)).toHaveCount(0);
  });

  test('at most ten; an empty amount saves as 0', async ({ page }) => {
    await open(page);
    await newEvent(page);
    for (let i = 1; i < 10; i++) await press(page, button(page, '+ Add notification'));
    await expect(amounts(page)).toHaveCount(10);
    await expect(button(page, '+ Add notification')).toBeDisabled();
    await amounts(page).first().fill('');
    await save(page);
    const [event] = await stored(page);
    expect(event.reminders).toHaveLength(10);
    expect(event.reminders[0]).toEqual({ amount: 0, unit: 'minutes' });
  });
});

// ------------------------------------------------------------------------------------------------------- repeat

test.describe('repeat', () => {
  test('custom: every 2 weeks on Monday and Wednesday, 5 times', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await textbox(page, 'Title').fill('Gym');
    await choose(page, 'Repeat', 'Custom…');
    await expect(combo(page, 'Repeat unit')).toHaveText('week(s)');
    // With none chosen the start's weekday shows as chosen.
    await expect(button(page, 'Monday')).toHaveAttribute('aria-pressed', 'true');
    await press(page, button(page, 'Wednesday'));
    await dialog(page).getByRole('spinbutton', { name: 'Repeat every' }).fill('2');
    await choose(page, 'Repeat ends', 'After');
    await dialog(page).getByRole('spinbutton', { name: 'Number of times' }).fill('5');
    await save(page);
    expect(await stored(page)).toMatchObject([
      { repeat: { freq: 'weekly', interval: 2, weekdays: [1, 3], until: null, count: 5 } },
    ]);
    expect(await datesOf(page, 'Gym')).toEqual([
      '2026-11-30',
      '2026-12-02',
      '2026-12-14',
      '2026-12-16',
      '2026-12-28',
    ]);
    await openChip(page, '2026-11-30', 'Gym');
    await expect(combo(page, 'Repeat')).toHaveText('Custom…');
    await expect(button(page, 'Wednesday')).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog(page).getByRole('spinbutton', { name: 'Number of times' })).toHaveValue(
      '5',
    );
  });

  test('out-of-range numbers are pulled into range on leaving the field', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await choose(page, 'Repeat', 'Custom…');
    const every = dialog(page).getByRole('spinbutton', { name: 'Repeat every' });
    await every.fill('500');
    await every.blur();
    await expect(every).toHaveValue('99');
    await every.fill('');
    await every.blur();
    await expect(every).toHaveValue('1');
  });

  test('"On date" starts one month after the start, clamped at a month end', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await pickDate(page, 'Start date', 'Sun, Jan 31, 2027');
    await choose(page, 'Repeat', 'Daily');
    await choose(page, 'Repeat ends', 'On date');
    await expect(button(page, 'Repeat until')).toHaveText('Sun, Feb 28, 2027');
  });

  test('monthly on the 31st skips the months without one', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await textbox(page, 'Title').fill('Rent');
    await pickDate(page, 'Start date', 'Thu, Dec 31, 2026');
    await choose(page, 'Repeat', 'Monthly');
    await save(page);
    expect(await datesOf(page, 'Rent', '2026-12-01', '2027-05-01')).toEqual([
      '2026-12-31',
      '2027-01-31',
      '2027-03-31',
    ]);
  });
});

// ------------------------------------------------------------------------------------------- errors and warnings

test.describe('invalid input', () => {
  const END = 'The end is before the start. Check the dates, times and time zones.';

  test('end before start shows the error box and saves nothing', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await expect(alert(page)).toHaveCount(0);
    await pickDate(page, 'End date', 'Sun, Nov 29, 2026');
    await button(page, 'Save').click();
    await expect(alert(page)).toHaveText(END);
    await expect(alert(page)).toBeInViewport();
    expect(await occurrences(page)).toEqual([]);
    // Correcting it saves.
    await pickDate(page, 'End date', 'Mon, Nov 30, 2026');
    await save(page);
    expect(await stored(page)).toHaveLength(1);
  });

  test('the same start and end time is refused; one all-day date is not', async ({ page }) => {
    await open(page);
    await add(page, [{ title: 'Sample', start: '2026-11-30T09:00', end: '2026-11-30T10:00' }]);
    await openChip(page, '2026-11-30', 'Sample');
    await pickDate(page, 'End date', 'Sun, Nov 29, 2026');
    await button(page, 'Save').click();
    await expect(alert(page)).toHaveText(END);
    await allDay(page).check();
    await button(page, 'Save').click();
    await expect(alert(page)).toHaveText(END);
    await pickDate(page, 'End date', 'Mon, Nov 30, 2026');
    await save(page);
    expect(await stored(page)).toMatchObject([{ allDay: true, start: '2026-11-30' }]);
  });

  test('a repeat that ends before the event starts', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await choose(page, 'Repeat', 'Daily');
    await choose(page, 'Repeat ends', 'On date');
    await pickDate(page, 'Start date', 'Fri, Mar 5, 2027');
    await button(page, 'Save').click();
    await expect(alert(page)).toHaveText('The repeat ends before the event starts.');
  });
});

test.describe('series warning', () => {
  async function series(page: Page, removed: string[]) {
    await open(page);
    const [id] = await add(page, [
      {
        title: 'Daily note',
        start: '2026-11-30T09:00',
        end: '2026-11-30T09:30',
        repeat: { freq: 'daily', count: 5 },
      },
    ]);
    for (const day of removed) await call(page, 'deleteOccurrence', id, day);
    await openChip(page, '2026-11-30', 'Daily note');
    return id;
  }

  test('one deleted date: Cancel keeps the series, Save anyway brings it back', async ({
    page,
  }) => {
    const id = await series(page, ['2026-12-01']);
    await choose(page, 'Start time', '10:00 AM');
    await button(page, 'Save').click();
    await expect(bar(page)).toContainText('1 deleted date will come back.');
    const keep = bar(page).getByRole('button', { name: 'Cancel', exact: true });
    await expect(keep).toBeFocused();
    await keep.click();
    await expect(dialog(page)).toBeVisible();
    expect(await call<Stored>(page, 'getEvent', id)).toMatchObject({
      start: '2026-11-30T09:00',
      deletedOccurrences: 1,
    });
    await button(page, 'Save').click();
    await bar(page).getByRole('button', { name: 'Save anyway' }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await call<Stored>(page, 'getEvent', id)).toMatchObject({
      start: '2026-11-30T10:00',
      deletedOccurrences: 0,
    });
    expect(await datesOf(page, 'Daily note')).toHaveLength(5);
  });

  test('two deleted dates, a changed rule, saved with Ctrl+Enter', async ({ page }) => {
    await series(page, ['2026-12-01', '2026-12-02']);
    await choose(page, 'Repeat', 'Weekly');
    await page.keyboard.press('Control+Enter');
    await expect(bar(page)).toContainText('2 deleted dates will come back.');
    // Changing the form withdraws the warning.
    await textbox(page, 'Location').fill('x');
    await expect(bar(page)).toHaveCount(0);
  });

  test('a change that leaves start and rule alone gives no warning', async ({ page }) => {
    const id = await series(page, ['2026-12-01']);
    await textbox(page, 'Title').fill('Renamed');
    await choose(page, 'End time', '10:00 AM (1 hr)');
    await save(page);
    expect(await call<Stored>(page, 'getEvent', id)).toMatchObject({ deletedOccurrences: 1 });
  });
});

// -------------------------------------------------------------------------------------------------- attachments

test.describe('attachments', () => {
  const remove = (page: Page, name: string) => button(page, `Remove attachment ${name}`);

  test('add, remove before saving, remove a stored one', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await expect(dialog(page).getByRole('button', { name: /^Remove attachment/ })).toHaveCount(0);
    await textbox(page, 'Title').fill('Files');
    await press(page, button(page, 'Attach files'));
    await expect(remove(page, 'Floor plan.png')).toBeVisible();
    await press(page, button(page, 'Attach files'));
    await expect(dialog(page).getByRole('button', { name: /^Remove attachment/ })).toHaveCount(4);
    await remove(page, 'Agenda 2.pdf').click();
    await remove(page, 'Floor plan 2.png').click();
    await save(page);
    expect((await stored(page))[0].attachments.map((a) => a.fileName)).toEqual([
      'Agenda.pdf',
      'Floor plan.png',
    ]);
    await openChip(page, '2026-11-30', 'Files');
    await press(page, remove(page, 'Agenda.pdf'));
    await save(page);
    expect((await stored(page))[0].attachments.map((a) => a.fileName)).toEqual(['Floor plan.png']);
  });

  test('a picked file counts as a change, and Discard stores nothing', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await press(page, button(page, 'Attach files'));
    await button(page, 'Cancel').click();
    await bar(page).getByRole('button', { name: 'Discard' }).click();
    expect(await occurrences(page)).toEqual([]);
  });

  test('skipped files are named with the reason', async ({ page }) => {
    await open(page, 'picker=skipped');
    await newEvent(page);
    await press(page, button(page, 'Attach files'));
    const skipped = dialog(page).getByRole('list', { name: 'Files not attached' });
    await expect(skipped).toHaveText(
      'Holiday video.mp4 was not attached. This file is larger than 100 MB.',
    );
    await expect(remove(page, 'Agenda.pdf')).toBeVisible();
    await expect(remove(page, 'Holiday video.mp4')).toHaveCount(0);
  });

  test('cancelling the picker adds nothing and is not a change', async ({ page }) => {
    await open(page, 'picker=cancel');
    await newEvent(page);
    await press(page, button(page, 'Attach files'));
    await expect(dialog(page).getByRole('button', { name: /^Remove attachment/ })).toHaveCount(0);
    await button(page, 'Cancel').click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test('the button waits while the file dialog is open; a late answer is dropped', async ({
    page,
  }) => {
    await open(page, 'picker=slow');
    await newEvent(page);
    await press(page, button(page, 'Attach files'));
    await expect(button(page, 'Attach files')).toBeDisabled();
    await button(page, 'Cancel').click(); // nothing changed yet
    await expect(dialog(page)).toHaveCount(0);
    await newEvent(page);
    await page.waitForTimeout(1700);
    await expect(dialog(page).getByRole('button', { name: /^Remove attachment/ })).toHaveCount(0);
    await expect(button(page, 'Attach files')).toBeEnabled();
  });

  test('a refused picker shows the error box', async ({ page }) => {
    await open(page, 'picker=busy');
    await newEvent(page);
    await press(page, button(page, 'Attach files'));
    await expect(alert(page)).toHaveText('The file dialog is already open.');
  });

  test('at most twenty per event; the rest are named', async ({ page }) => {
    await open(page);
    await newEvent(page);
    for (let i = 0; i < 10; i++) await press(page, button(page, 'Attach files'));
    await expect(dialog(page).getByRole('button', { name: /^Remove attachment/ })).toHaveCount(20);
    await expect(button(page, 'Attach files')).toBeDisabled();
  });
});

// -------------------------------------------------------------------------------------------------------- pill

test.describe('pill round trip', () => {
  test('a half-filled form and its scroll position come back', async ({ page }) => {
    await open(page);
    await newEvent(page);
    await textbox(page, 'Title').fill('Half');
    await choose(page, 'Repeat', 'Daily');
    await press(page, button(page, 'Attach files'));
    await textbox(page, 'Description').fill('typed so far');
    await dialog(page).evaluate((el) => (el.scrollTop = 180));
    await page.waitForTimeout(100);

    await call(page, 'collapse');
    await expect(pill(page)).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('[role="listbox"], [role="dialog"]')).toHaveCount(0);
    await pill(page).click();

    await expect(dialog(page)).toBeVisible();
    await expect(textbox(page, 'Title')).toHaveValue('Half');
    await expect(textbox(page, 'Description')).toHaveValue('typed so far');
    await expect(combo(page, 'Repeat')).toHaveText('Daily');
    await expect(button(page, 'Remove attachment Agenda.pdf')).toBeVisible();
    await expect.poll(() => dialog(page).evaluate((el) => el.scrollTop)).toBe(180);
    // Still counts as unsaved.
    await button(page, 'Cancel').click();
    await expect(bar(page)).toContainText('Discard changes?');
  });

  test('files chosen while collapsed still arrive', async ({ page }) => {
    await open(page, 'picker=slow');
    await newEvent(page);
    await press(page, button(page, 'Attach files'));
    await call(page, 'collapse');
    await expect(pill(page)).toBeVisible();
    await page.waitForTimeout(1700);
    await pill(page).click();
    await expect(button(page, 'Remove attachment Agenda.pdf')).toBeVisible();
  });
});

// ------------------------------------------------------------------------------------------------ layout, rules

for (const [width, height] of [
  [1200, 660],
  [980, 540],
]) {
  test.describe(`at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test('no menu or picker stretches or scrolls the dialog', async ({ page }) => {
      await open(page);
      await newEvent(page);
      await choose(page, 'Repeat', 'Custom…');
      await choose(page, 'Repeat ends', 'On date');
      const triggers = [
        combo(page, 'Calendar'),
        button(page, 'Start date'),
        combo(page, 'Start time'),
        combo(page, 'Start time zone'),
        button(page, 'End date'),
        combo(page, 'End time'),
        combo(page, 'End time zone'),
        combo(page, 'Repeat'),
        combo(page, 'Repeat unit'),
        combo(page, 'Repeat ends'),
        button(page, 'Repeat until'),
        combo(page, 'Notification unit'),
      ];
      const measure = () =>
        dialog(page).evaluate((d) => {
          const r = d.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height, d.scrollHeight, d.scrollWidth, d.scrollTop];
        });
      for (const [i, trigger] of triggers.entries()) {
        await trigger.scrollIntoViewIfNeeded();
        await page.waitForTimeout(80);
        const before = await measure();
        await trigger.click();
        const floating = page.locator('[data-layer="floating"] > *');
        await expect(floating, `trigger ${i}`).toBeVisible();
        expect(await measure(), `trigger ${i}`).toEqual(before);
        const box = (await floating.boundingBox())!;
        expect(box.x, `trigger ${i}`).toBeGreaterThanOrEqual(0);
        expect(box.y, `trigger ${i}`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `trigger ${i}`).toBeLessThanOrEqual(width);
        expect(box.y + box.height, `trigger ${i}`).toBeLessThanOrEqual(height);
        await page.keyboard.press('Escape');
        await expect(floating).toHaveCount(0);
      }
    });

    test('the dialog fits, never scrolls sideways, and every part can be reached', async ({
      page,
    }) => {
      await open(page);
      await newEvent(page);
      await choose(page, 'Repeat', 'Custom…');
      await press(page, button(page, 'Attach files'));
      await press(page, button(page, '+ Add notification'));
      await textbox(page, 'Title').fill('A very long title '.repeat(20));
      await textbox(page, 'Location').fill('x'.repeat(400));
      const box = (await dialog(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(16);
      expect(box.y).toBeGreaterThanOrEqual(15);
      expect(box.y + box.height).toBeLessThanOrEqual(height - 15);
      expect(await dialog(page).evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
      for (const name of ['Close', 'Save']) {
        await button(page, name).scrollIntoViewIfNeeded();
        await expect(button(page, name)).toBeInViewport({ ratio: 1 });
      }
    });

    test('the confirm bar is in view when it appears', async ({ page }) => {
      await open(page);
      await newEvent(page);
      await textbox(page, 'Title').fill('x');
      await button(page, 'Close').click();
      await expect(bar(page)).toBeInViewport({ ratio: 1 });
    });
  });
}

test('no native select, date, time or file control anywhere', async ({ page }) => {
  await open(page);
  await newEvent(page);
  await choose(page, 'Repeat', 'Custom…');
  await choose(page, 'Repeat ends', 'On date');
  await press(page, button(page, 'Repeat until'));
  const native =
    'select, datalist, input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"], input[type="color"], input[type="file"]';
  await expect(page.locator(native)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await press(page, combo(page, 'Start time'));
  await expect(page.locator(native)).toHaveCount(0);
});
