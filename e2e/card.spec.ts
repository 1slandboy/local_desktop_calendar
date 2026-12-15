import { expect, test, type Locator, type Page } from '@playwright/test';
import { INK, THEMES, settle } from './helpers';

// Step 6, the event summary card (BUILD_V1.md 4.7), against the dev server and its in-memory mock (src/lib/mock.ts).
// Looks come from docs/design/mockup.dc.html (the "event summary" markup); BUILD_V1.md wins where they differ (solid
// panel). The clock is Monday 30 November 2026, 08:42, as in calendar.spec.ts. The mock's system zone is UTC and it
// does no zone arithmetic: real conversions, real files and timing are checked by scripts/devtools/card-check.mjs.

const ZONE = 'America/New_York';
const NOW = '2026-11-30T08:42:00-05:00';
/** Kept around the card inside the widget, and between a card and its event (mockup). */
const MARGIN = 16;
const GAP = 10;

test.use({ viewport: { width: 1200, height: 660 }, timezoneId: ZONE });

async function open(page: Page, query = '') {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/?${query}`);
  await expect(page.getByLabel('Calendar', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).not.toBeEmpty();
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

// ------------------------------------------------------------------------------------------------------- locators

const card = (page: Page) => page.locator('.summary');
const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true });
const bar = (page: Page) => card(page).getByRole('group', { name: 'Confirm' });
const editorDialog = (page: Page) => page.getByRole('dialog', { name: /^(New|Edit) event$/ });
const cell = (page: Page, day: string) => page.locator(`.cell[data-day="${day}"]`);
const chip = (page: Page, day: string, title?: string) =>
  cell(page, day).locator('.chip', title ? { hasText: title } : {});
const column = (page: Page, day: string) => page.locator(`.column[data-day="${day}"]`);
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const views = (page: Page) => page.getByRole('group', { name: 'Calendar view' });
const pill = (page: Page) => page.getByRole('button', { name: 'Open the calendar' });
const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });

async function show(page: Page, view: 'Day' | 'Week' | 'Month') {
  await views(page).getByRole('button', { name: view, exact: true }).click();
  await expect(page.locator(`.${view.toLowerCase()}`)).toBeVisible();
  await settle(page);
}

/** Clicks an event and waits for its card, loaded (the calendar row is always there) and at rest. */
async function openCard(page: Page, event: Locator) {
  await event.click();
  await expect(card(page)).toBeVisible();
  await expect(card(page).getByRole('img', { name: 'Calendar' })).toBeVisible();
  await settle(page);
  await frames(page);
}

/** Two painted frames: a re-placement is scheduled with requestAnimationFrame. */
async function frames(page: Page) {
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
}

async function close(page: Page) {
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
}

// -------------------------------------------------------------------------------------------- the page's own data

interface Input {
  title: string;
  start: string;
  end?: string;
  calendarId?: number;
  location?: string;
  description?: string;
  tzStart?: string;
  tzEnd?: string;
  repeat?: {
    freq: string;
    interval?: number;
    weekdays?: number[];
    until?: string;
    count?: number;
  };
  reminders?: { amount: number; unit: string }[];
  /** Attach what the mock's picker answers. */
  files?: boolean;
}

/** Adds events through the page's own api object; returns their ids. */
async function add(page: Page, events: Input[]): Promise<number[]> {
  return page.evaluate(async (list) => {
    const path = '/src/lib/api.ts';
    const { api } = await import(/* @vite-ignore */ path);
    const ids: number[] = [];
    for (const { files, ...e } of list) {
      const timed = e.start.includes('T');
      const picked = files ? await api.pickAttachments() : null;
      const created = await api.createEvent({
        calendarId: 1,
        allDay: !timed,
        tzStart: timed ? 'UTC' : null,
        end: e.start,
        ...e,
        attachments: picked
          ? { add: picked.files.map((f: { token: string }) => f.token) }
          : undefined,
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
  title: string;
  deletedOccurrences: number;
}

/** Records open/show calls, which the mock answers after `delay` ms, or refuses with `refuse`. */
async function spyFiles(page: Page, { delay = 0, refuse = '' } = {}) {
  await page.evaluate(
    async ([ms, message]) => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      const calls: [string, number][] = [];
      (window as unknown as { fileCalls: typeof calls }).fileCalls = calls;
      for (const name of ['openAttachment', 'showAttachment'] as const) {
        const real = api[name];
        api[name] = async (id: number) => {
          calls.push([name, id]);
          if (ms) await new Promise((r) => setTimeout(r, ms));
          if (message) throw { kind: 'invalid', message };
          return real(id);
        };
      }
    },
    [delay, refuse] as const,
  );
}
const fileCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { fileCalls: [string, number][] }).fileCalls);

// ------------------------------------------------------------------------------------------------------ placement

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

async function boxes(page: Page, event: Locator) {
  const rect = (l: Locator): Promise<Box> =>
    l.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
  return {
    widget: await rect(page.locator('main.widget')),
    anchor: await rect(event),
    box: await rect(card(page)),
    side: (await card(page).getAttribute('data-side')) as string,
  };
}

/** What is wrong with where the open card is, by BUILD_V1.md 4.7; empty when nothing is. */
async function misplaced(page: Page, event: Locator, name: string): Promise<string[]> {
  const { widget, anchor, box, side } = await boxes(page, event);
  const out: string[] = [];
  const say = (text: string) => out.push(`${name} (${side}): ${text}`);
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  const width = Math.min(440, widget.right - widget.left - 2 * MARGIN);
  const height = box.bottom - box.top;

  if (!near(box.right - box.left, width)) say(`width ${box.right - box.left}, not ${width}`);
  if (box.left < widget.left + MARGIN - 1) say('crosses the left margin');
  if (box.top < widget.top + MARGIN - 1) say('crosses the top margin');
  if (box.right > widget.right - MARGIN + 1) say('crosses the right margin');
  if (box.bottom > widget.bottom - MARGIN + 1) say('crosses the bottom margin');

  const fitsRight = anchor.right + GAP + width <= widget.right - MARGIN;
  const fitsLeft = anchor.left - GAP - width >= widget.left + MARGIN;
  const upper = (anchor.top + anchor.bottom) / 2 < (widget.top + widget.bottom) / 2;
  const want = fitsRight ? 'right' : fitsLeft ? 'left' : upper ? 'below' : 'above';
  if (side !== want) say(`side should be ${want}`);

  /** The wanted top, slid to stay between the margins. */
  const slid = (top: number) =>
    Math.max(widget.top + MARGIN, Math.min(widget.bottom - MARGIN - height, top));
  if (side === 'right' || side === 'left') {
    const overlaps = box.left < anchor.right - 0.5 && box.right > anchor.left + 0.5;
    if (overlaps) say('covers the clicked event');
    if (side === 'right' && !near(box.left, anchor.right + GAP)) say('not beside the event');
    if (side === 'left' && !near(box.right, anchor.left - GAP)) say('not beside the event');
    const top = slid(upper ? anchor.top : anchor.bottom - height);
    if (!near(box.top, top)) say(`top ${box.top}, not ${top} (${upper ? 'upper' : 'lower'} half)`);
  } else {
    const top = slid(side === 'below' ? anchor.bottom + GAP : anchor.top - GAP - height);
    if (!near(box.top, top)) say(`top ${box.top}, not ${top}`);
  }
  return out;
}

/** Every day of the November 2026 month grid. */
const GRID = Array.from({ length: 35 }, (_, i) =>
  new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10),
);

const SIZES = [
  { width: 1200, height: 660 },
  { width: 980, height: 540 },
];

for (const size of SIZES) {
  test.describe(`placement at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test('Month: every cell of every column and row', async ({ page }) => {
      test.setTimeout(90_000);
      await open(page);
      await add(
        page,
        GRID.map((day) => ({ title: `Sample ${day}`, start: day })),
      );
      await settle(page);
      const wrong: string[] = [];
      const sides = new Set<string>();
      for (const day of GRID) {
        const event = chip(page, day).first();
        await openCard(page, event);
        wrong.push(...(await misplaced(page, event, day)));
        sides.add((await card(page).getAttribute('data-side')) as string);
        await close(page);
      }
      expect(wrong).toEqual([]);
      expect([...sides]).toEqual(expect.arrayContaining(['right', 'left']));
    });

    test('Week: the first and last visible event of every column', async ({ page }) => {
      test.setTimeout(60_000);
      await open(page);
      const days = GRID.slice(28); // Nov 29 to Dec 5
      await add(
        page,
        days.flatMap((day) =>
          Array.from({ length: 9 }, (_, i) => ({
            title: `Sample ${i}`,
            start: `${day}T0${i}:00`,
            end: `${day}T0${i}:30`,
          })),
        ),
      );
      await show(page, 'Week');
      const wrong: string[] = [];
      for (const day of days) {
        const all = column(page, day).locator('.card');
        const visible = await column(page, day).evaluate((el) => {
          const bottom = el.getBoundingClientRect().bottom;
          return [...el.querySelectorAll('.card')].filter(
            (c) => c.getBoundingClientRect().bottom <= bottom,
          ).length;
        });
        for (const i of [0, visible - 1]) {
          await openCard(page, all.nth(i));
          wrong.push(...(await misplaced(page, all.nth(i), `${day} #${i}`)));
          await close(page);
        }
      }
      expect(wrong).toEqual([]);
    });

    test('Day rows and Coming up', async ({ page }) => {
      await open(page);
      await add(page, [
        ...[8, 9, 10, 11, 12].map((h) => ({
          title: `Sample ${h}`,
          start: `2026-11-30T${String(h).padStart(2, '0')}:00`,
          end: `2026-11-30T${String(h).padStart(2, '0')}:30`,
        })),
        ...[1, 2, 3, 4].map((d) => ({ title: `Sample later ${d}`, start: `2026-12-0${d}` })),
      ]);
      await show(page, 'Day');
      const wrong: string[] = [];
      for (const [list, count] of [
        ['.event', 5],
        ['.soon', 4],
      ] as const) {
        for (let i = 0; i < count; i++) {
          const event = page.locator(list).nth(i);
          await event.scrollIntoViewIfNeeded();
          await openCard(page, event);
          wrong.push(...(await misplaced(page, event, `${list} ${i}`)));
          await close(page);
        }
      }
      expect(wrong).toEqual([]);
    });

    test('a long card slides to use the height, then scrolls', async ({ page }) => {
      await open(page);
      const lines = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1}`).join('\n');
      await add(page, [
        { title: 'Sample middling', start: '2026-11-30', description: lines(8) },
        { title: 'Sample endless', start: '2026-11-02', description: lines(80) },
      ]);
      const widget = (await page.locator('main.widget').boundingBox())!;

      // Lower half, too tall to end at the event's bottom edge from where it is: still whole, inside.
      const low = chip(page, '2026-11-30', 'Sample middling');
      await openCard(page, low);
      expect(await misplaced(page, low, 'middling')).toEqual([]);
      await close(page);

      await openCard(page, chip(page, '2026-11-02', 'Sample endless'));
      const box = (await card(page).boundingBox())!;
      expect(Math.round(box.y - widget.y)).toBe(MARGIN);
      expect(Math.round(box.height)).toBe(size.height - 2 * MARGIN);
      const scroll = await card(page).evaluate((el) => [el.scrollHeight, el.clientHeight]);
      expect(scroll[0]).toBeGreaterThan(scroll[1]);
      // Scrolling the card itself neither closes it nor moves it.
      await card(page).hover();
      await page.mouse.wheel(0, 600);
      await expect.poll(() => card(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      await frames(page);
      expect(await card(page).boundingBox()).toEqual(box);
    });
  });
}

test('a multi-day event: the card sits beside the day that was clicked', async ({ page }) => {
  await open(page);
  await add(page, [{ title: 'Sample trip', start: '2026-11-10', end: '2026-11-12' }]);
  for (const day of ['2026-11-10', '2026-11-12']) {
    const event = chip(page, day, 'Sample trip');
    await openCard(page, event);
    expect(await misplaced(page, event, day)).toEqual([]);
    await expect(card(page).locator('.summary-when')).toHaveText('Nov 10 – Nov 12');
    await close(page);
  }
});

// ------------------------------------------------------------------------------------------------- what it shows

test.describe('contents', () => {
  const when = (page: Page) => card(page).locator('.summary-when');

  test('date lines: DST days, month and year ends, multi-day and all-day', async ({ page }) => {
    await open(page);
    const cases: [Input, string, string][] = [
      // [event, day of the chip clicked, line]
      [
        { title: 'Sample fall', start: '2026-11-01T01:30', end: '2026-11-01T02:30' },
        '2026-11-01',
        'Sunday, November 1 · 1:30 AM – 2:30 AM',
      ],
      [
        { title: 'Sample night', start: '2026-11-30T23:00', end: '2026-12-01T01:00' },
        '2026-11-30',
        'Nov 30, 11:00 PM – Dec 1, 1:00 AM',
      ],
      [
        { title: 'Sample span', start: '2026-11-28', end: '2026-12-02' },
        '2026-11-28',
        'Nov 28 – Dec 2',
      ],
      [{ title: 'Sample day', start: '2026-12-03' }, '2026-12-03', 'Thursday, December 3'],
    ];
    await add(
      page,
      cases.map((c) => c[0]),
    );
    for (const [event, day, line] of cases) {
      await openCard(page, chip(page, day, event.title));
      await expect(card(page)).toHaveAccessibleName(event.title);
      await expect(card(page)).toHaveRole('dialog');
      await expect(when(page)).toHaveText(line);
      await close(page);
    }
  });

  test('spring-forward day and new year', async ({ page }) => {
    await open(page);
    await add(page, [
      { title: 'Sample spring', start: '2027-03-14T02:30', end: '2027-03-14T03:30' },
      { title: 'Sample new year', start: '2026-12-31T22:00', end: '2027-01-01T02:00' },
    ]);
    const next = page.getByRole('button', { name: 'Next' });
    await next.click();
    await openCard(page, chip(page, '2026-12-31', 'Sample new year'));
    await expect(when(page)).toHaveText('Dec 31, 10:00 PM – Jan 1, 2:00 AM');
    await close(page);
    for (let i = 0; i < 3; i++) await next.click();
    await expect(heading(page)).toHaveText('March 2027');
    await openCard(page, chip(page, '2027-03-14', 'Sample spring'));
    await expect(when(page)).toHaveText('Sunday, March 14 · 2:30 AM – 3:30 AM');
  });

  test('a series with exceptions: the clicked date, its repeat line and its end', async ({
    page,
  }) => {
    await open(page);
    const [id] = await add(page, [
      {
        title: 'Sample weekly',
        start: '2026-11-02T09:00',
        end: '2026-11-02T10:00',
        repeat: { freq: 'weekly', until: '2026-12-31' },
      },
      {
        title: 'Sample counted',
        start: '2026-11-03',
        repeat: { freq: 'daily', interval: 2, count: 3 },
      },
    ]);
    await call(page, 'deleteOccurrence', id, '2026-11-09');
    await expect(chip(page, '2026-11-09', 'Sample weekly')).toHaveCount(0);
    await openCard(page, chip(page, '2026-11-16', 'Sample weekly'));
    await expect(when(page)).toHaveText('Monday, November 16 · 9:00 AM – 10:00 AM');
    await expect(card(page).locator('.summary-repeat')).toHaveText('Weekly on Mon, until Dec 31');
    await close(page);
    await openCard(page, chip(page, '2026-11-07', 'Sample counted'));
    await expect(when(page)).toHaveText('Saturday, November 7');
    await expect(card(page).locator('.summary-repeat')).toHaveText('Every 2 days, 3 times');
  });

  test('time-zone line only for another zone', async ({ page }) => {
    await open(page);
    await add(page, [
      {
        title: 'Sample Tokyo',
        start: '2026-11-04T09:00',
        end: '2026-11-04T10:00',
        tzStart: 'Asia/Tokyo',
        tzEnd: 'Asia/Tokyo',
      },
      { title: 'Sample local', start: '2026-11-05T09:00', end: '2026-11-05T10:00' },
    ]);
    await openCard(page, chip(page, '2026-11-04', 'Sample Tokyo'));
    await expect(card(page).locator('.summary-zone')).toHaveText(
      'Entered as 9:00 AM Tokyo – 10:00 AM Tokyo; shown in UTC time',
    );
    await close(page);
    await openCard(page, chip(page, '2026-11-05', 'Sample local'));
    await expect(card(page).locator('.summary-zone')).toHaveCount(0);
  });

  test('all rows, in order; empty rows are hidden', async ({ page }) => {
    await open(page);
    await add(page, [
      {
        title: 'Sample full',
        start: '2026-11-04',
        location: 'Sample room',
        description: 'First line\nSecond line',
        files: true,
        reminders: [
          { amount: 1, unit: 'hours' },
          { amount: 2, unit: 'days' },
        ],
      },
      { title: 'Sample bare', start: '2026-11-05' },
    ]);
    await openCard(page, chip(page, '2026-11-04', 'Sample full'));
    const rows = () =>
      card(page)
        .locator('.details > svg')
        .evaluateAll((all) => all.map((s) => s.getAttribute('aria-label')));
    expect(await rows()).toEqual([
      'Location',
      'Description',
      'Attachments',
      'Notifications',
      'Calendar',
    ]);
    await expect(card(page).locator('.details')).toContainText(
      'Pop-up: 1 hour before, 2 days before',
    );
    await expect(card(page).locator('.details')).toContainText('Work');
    await close(page);
    await openCard(page, chip(page, '2026-11-05', 'Sample bare'));
    expect(await rows()).toEqual(['Calendar']);
    for (const s of ['.summary-zone', '.summary-repeat', '.files', '.description', '.confirm'])
      await expect(card(page).locator(s)).toHaveCount(0);
  });

  test('description, title and location are plain text', async ({ page }) => {
    await open(page);
    const text =
      '<a href="https://example.com">link</a> <img src=x onerror=alert(1)> www.example.com';
    await add(page, [
      { title: '<b>Sample</b>', start: '2026-11-04', location: text, description: text },
    ]);
    await openCard(page, chip(page, '2026-11-04'));
    await expect(card(page).locator('.summary-title')).toHaveText('<b>Sample</b>');
    await expect(card(page).locator('.description')).toHaveText(text);
    await expect(card(page).locator('a, img:not(svg), b, [href]')).toHaveCount(0);
  });

  test('a very long word wraps; nothing scrolls sideways', async ({ page }) => {
    await open(page);
    const long = 'x'.repeat(400);
    await add(page, [
      { title: long, start: '2026-11-04', location: long, description: long, files: true },
    ]);
    await openCard(page, chip(page, '2026-11-04'));
    const [scroll, client] = await card(page).evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(scroll).toBeLessThanOrEqual(client);
  });
});

// -------------------------------------------------------------------------------------------- closing and focus

test.describe('closing', () => {
  test('Esc and Close return focus to the event; opened by keyboard too', async ({ page }) => {
    await open(page, 'seed=1');
    const event = chip(page, '2026-11-17');
    await openCard(page, event);
    await expect(card(page)).toBeFocused();
    await close(page);
    await expect(event).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(card(page)).toBeFocused();
    await button(page, 'Close').click();
    await expect(card(page)).toHaveCount(0);
    await expect(event).toBeFocused();
  });

  test('Tab stays inside the card', async ({ page }) => {
    await open(page, 'seed=1');
    await openCard(page, chip(page, '2026-11-17'));
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < 7; i++) {
        await page.keyboard.press(key);
        expect(await card(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
      }
    }
  });

  /** A spot of the widget that the card does not cover. */
  async function outside(page: Page, target: Locator) {
    await openCard(page, chip(page, '2026-11-17'));
    await target.click();
    await expect(card(page)).toHaveCount(0);
  }

  test('a click outside closes and still does what was clicked', async ({ page }) => {
    await open(page, 'seed=1');
    // The Nov 17 card sits to the right of its chip; these targets are to its left or above it.
    const input = page.getByRole('textbox', { name: 'Quick add event' });
    await outside(page, input);
    await expect(input).toBeFocused();

    await outside(page, page.getByRole('button', { name: 'New event on Sun, Nov 15' }));
    await expect(editorDialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editorDialog(page)).toHaveCount(0);

    await outside(page, page.getByRole('button', { name: 'New event', exact: true }));
    await expect(editorDialog(page)).toBeVisible();
    await page.keyboard.press('Escape');

    await outside(page, views(page).getByRole('button', { name: 'Week', exact: true }));
    await expect(page.locator('.week')).toBeVisible();
    await show(page, 'Month');

    await outside(page, page.getByRole('button', { name: 'Calendars', exact: true }));
    // Step 7: the button opens the Calendars popover (before, it showed a toast).
    await expect(page.getByRole('dialog', { name: 'Calendars', exact: true })).toBeVisible();

    await outside(page, page.getByRole('button', { name: 'Next', exact: true }));
    await expect(heading(page)).toHaveText('December 2026');
    await page.getByRole('button', { name: 'Previous', exact: true }).click();

    await outside(page, page.getByRole('heading', { name: 'Tasks' }));
    await outside(page, cell(page, '2026-11-15').locator('.number'));
    await expect(page.locator('div.day')).toBeVisible();
  });

  test('a click inside keeps the card', async ({ page }) => {
    await open(page, 'seed=1');
    await openCard(page, chip(page, '2026-11-17'));
    await card(page).locator('.summary-title').click();
    // Its padding, clear of the rounded corner.
    await card(page).click({ position: { x: 6, y: 100 } });
    await expect(card(page)).toBeVisible();
  });

  test('clicking another event switches to it; the same one stays', async ({ page }) => {
    await open(page, 'seed=1');
    await openCard(page, chip(page, '2026-11-17'));
    await openCard(page, chip(page, '2026-11-02'));
    await expect(card(page)).toHaveCount(1);
    await expect(card(page)).toHaveAccessibleName('Client meeting');
    await openCard(page, chip(page, '2026-11-02'));
    await expect(card(page)).toHaveAccessibleName('Client meeting');
    await expect(card(page)).toHaveCount(1);
  });

  test('a view or date change that is not a pointer click closes it', async ({ page }) => {
    await open(page, 'seed=1');
    for (const target of [
      page.getByRole('button', { name: 'Next', exact: true }),
      views(page).getByRole('button', { name: 'Week', exact: true }),
    ]) {
      await openCard(page, chip(page, '2026-11-30').first());
      await target.dispatchEvent('click');
      await expect(card(page)).toHaveCount(0);
      if (await page.locator('.month').count()) {
        await page.getByRole('button', { name: 'Previous', exact: true }).click();
        await settle(page);
      }
    }
  });

  test('scrolling a week column moves the card, and closes it once the event is gone', async ({
    page,
  }) => {
    await open(page);
    await add(
      page,
      Array.from({ length: 20 }, (_, i) => ({
        title: `Sample ${i}`,
        start: `2026-11-30T${String(i).padStart(2, '0')}:00`,
        end: `2026-11-30T${String(i).padStart(2, '0')}:30`,
      })),
    );
    await show(page, 'Week');
    const day = column(page, '2026-11-30');
    const event = day.locator('.card').nth(2);
    await openCard(page, event);
    await day.evaluate((el) => (el.scrollTop = 40));
    await frames(page);
    await expect(card(page)).toBeVisible();
    expect(await misplaced(page, event, 'scrolled')).toEqual([]);
    await day.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(card(page)).toHaveCount(0);
  });

  test('scrolling the Day list closes the card once the row is gone', async ({ page }) => {
    await open(page);
    await add(
      page,
      Array.from({ length: 20 }, (_, i) => ({ title: `Sample ${i}`, start: '2026-11-30' })),
    );
    await show(page, 'Day');
    await openCard(page, page.locator('.event').first());
    await page.locator('.day .list').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(card(page)).toHaveCount(0);
  });

  test('a resize keeps the card inside the widget, beside its event', async ({ page }) => {
    await open(page, 'seed=1');
    const event = chip(page, '2026-11-17');
    await openCard(page, event);
    for (const size of [...SIZES].reverse()) {
      await page.setViewportSize(size);
      await expect.poll(() => misplaced(page, event, `${size.width}`)).toEqual([]);
    }
  });

  test('the pill round trip keeps the card, and its delete bar', async ({ page }) => {
    await open(page, 'seed=1');
    const event = chip(page, '2026-11-17');
    await openCard(page, event);
    await button(page, 'Delete event').click();
    await page.getByRole('button', { name: 'Hide' }).click();
    await expect(pill(page)).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await pill(page).click();
    await expect(card(page)).toHaveAccessibleName('Coffee with a friend');
    await expect(bar(page)).toBeVisible();
    await expect.poll(() => misplaced(page, event, 'back')).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
    await close(page);
    await expect(event).toBeFocused();
  });
});

// -------------------------------------------------------------------------------------------------------- actions

test.describe('actions', () => {
  test('Edit opens the editor; closing it returns to the event', async ({ page }) => {
    await open(page, 'seed=1');
    const event = chip(page, '2026-11-17');
    await openCard(page, event);
    await button(page, 'Edit event').click();
    await expect(page.getByRole('dialog', { name: 'Edit event' })).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await expect(editorDialog(page).getByRole('textbox', { name: 'Title' })).toHaveValue(
      'Coffee with a friend',
    );
    await page.keyboard.press('Escape');
    await expect(editorDialog(page)).toHaveCount(0);
    await expect(card(page)).toHaveCount(0);
    await expect(event).toBeFocused();
  });

  test('Duplicate opens a copy; cancelling stores nothing', async ({ page }) => {
    await open(page, 'seed=1');
    const event = chip(page, '2026-11-17');
    await openCard(page, event);
    await button(page, 'Duplicate event').click();
    await expect(editorDialog(page).getByRole('textbox', { name: 'Title' })).toHaveValue(
      'Coffee with a friend (copy)',
    );
    await expect(card(page)).toHaveCount(0);
    await editorDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    const discard = editorDialog(page).getByRole('button', { name: 'Discard' });
    if (await discard.count()) await discard.click();
    await expect(editorDialog(page)).toHaveCount(0);
    await expect(chip(page, '2026-11-17')).toHaveCount(1);
    await expect(event).toBeFocused();
  });

  test('delete a single event: asks, Cancel and Esc keep it, Delete removes it', async ({
    page,
  }) => {
    await open(page, 'seed=1');
    await openCard(page, chip(page, '2026-11-17'));
    for (const how of ['Cancel', 'Escape']) {
      await button(page, 'Delete event').click();
      await expect(bar(page)).toContainText('Delete this event? This cannot be undone.');
      await expect(bar(page).getByRole('button')).toHaveText(['Delete', 'Cancel']);
      await expect(bar(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
      if (how === 'Cancel') await bar(page).getByRole('button', { name: 'Cancel' }).click();
      else await page.keyboard.press('Escape');
      await expect(bar(page)).toHaveCount(0);
      await expect(card(page)).toBeVisible();
      await expect(button(page, 'Delete event')).toBeFocused();
    }
    await button(page, 'Delete event').click();
    await bar(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(chip(page, '2026-11-17')).toHaveCount(0);
    await expect(toast(page, 'Event deleted')).toBeVisible();
  });

  async function series(page: Page) {
    await open(page);
    const [id] = await add(page, [
      { title: 'Sample series', start: '2026-11-02', repeat: { freq: 'weekly' } },
    ]);
    await openCard(page, chip(page, '2026-11-09'));
    await button(page, 'Delete event').click();
    await expect(bar(page)).toContainText('Delete repeating event');
    await expect(bar(page).getByRole('button')).toHaveText(['This event', 'All events', 'Cancel']);
    return id;
  }

  test('repeating: This event removes only the clicked date', async ({ page }) => {
    const id = await series(page);
    await bar(page).getByRole('button', { name: 'This event' }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(chip(page, '2026-11-09')).toHaveCount(0);
    for (const day of ['2026-11-02', '2026-11-16', '2026-11-30'])
      await expect(chip(page, day)).toHaveCount(1);
    expect((await call<Stored>(page, 'getEvent', id)).deletedOccurrences).toBe(1);
    await expect(toast(page, 'This occurrence deleted')).toBeVisible();
  });

  test('repeating: All events removes the series', async ({ page }) => {
    await series(page);
    await bar(page).getByRole('button', { name: 'All events' }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(page.locator('.chip')).toHaveCount(0);
  });

  test('repeating: Cancel keeps everything', async ({ page }) => {
    const id = await series(page);
    await bar(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(card(page)).toBeVisible();
    expect((await call<Stored>(page, 'getEvent', id)).deletedOccurrences).toBe(0);
  });

  test('deleting an event that has vanished closes the card and says so', async ({ page }) => {
    await open(page, 'seed=1&gone=1');
    await openCard(page, chip(page, '2026-11-17'));
    await button(page, 'Delete event').click();
    await bar(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(toast(page, 'That event no longer exists.')).toBeVisible();
  });

  test('an event deleted elsewhere closes its card', async ({ page }) => {
    await open(page);
    const [id] = await add(page, [{ title: 'Sample', start: '2026-11-04' }]);
    await openCard(page, chip(page, '2026-11-04'));
    await call(page, 'deleteEvent', id);
    await expect(card(page)).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------------------------------- attachments

test.describe('attachments', () => {
  async function withFiles(page: Page) {
    await open(page, 'picker=mixed');
    await add(page, [{ title: 'Sample files', start: '2026-11-04', files: true }]);
    await openCard(page, chip(page, '2026-11-04'));
  }

  test('open for allowed types, show in folder for the rest', async ({ page }) => {
    await withFiles(page);
    await spyFiles(page);
    await expect(card(page).locator('.file')).toHaveCount(3);
    await button(page, 'Open Agenda.pdf').click();
    await button(page, 'Open Floor plan.png').click();
    await expect(button(page, 'Open Budget.xlsm')).toHaveCount(0);
    await expect(button(page, 'Show in folder: Budget.xlsm')).toContainText('Show in folder');
    await button(page, 'Show in folder: Budget.xlsm').click();
    const calls = await fileCalls(page);
    expect(calls.map((c) => c[0])).toEqual(['openAttachment', 'openAttachment', 'showAttachment']);
    expect(new Set(calls.map((c) => c[1])).size).toBe(3);
    await expect(page.locator('.toast')).toHaveCount(0);
    await expect(card(page)).toBeVisible();
  });

  test('a failure is shown as an error toast and the card stays', async ({ page }) => {
    await withFiles(page);
    const message = 'The attached file “Agenda.pdf” is missing from the app’s folder.';
    await spyFiles(page, { refuse: message });
    await button(page, 'Open Agenda.pdf').click();
    await expect(toast(page, message)).toBeVisible();
    await expect(card(page)).toBeVisible();
    await expect(button(page, 'Open Agenda.pdf')).toBeEnabled();
  });

  test('a second click waits for the first', async ({ page }) => {
    await withFiles(page);
    await spyFiles(page, { delay: 600 });
    await button(page, 'Open Agenda.pdf').click();
    await expect(button(page, 'Open Agenda.pdf')).toBeDisabled();
    await button(page, 'Open Agenda.pdf').click({ force: true });
    await expect(button(page, 'Open Agenda.pdf')).toBeEnabled();
    expect(await fileCalls(page)).toHaveLength(1);
  });

  test('keyboard focus stays in the card while and after a file opens', async ({ page }) => {
    await withFiles(page);
    await spyFiles(page, { delay: 600 });
    const file = button(page, 'Open Agenda.pdf');
    await file.focus();
    await page.keyboard.press('Enter');
    await expect(file).toBeDisabled();
    await expect(file).toBeEnabled();
    expect(await card(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------- looks, per theme

const PANEL: Record<string, string> = {
  glass: 'rgb(32, 36, 72)',
  white: 'rgb(255, 255, 255)',
  black: 'rgb(26, 26, 30)',
  washi: 'rgb(248, 242, 231)',
};

async function styles(page: Page, selector: string, expected: Record<string, string>) {
  const got = await page
    .locator(selector)
    .first()
    .evaluate((el, names) => {
      const s = getComputedStyle(el);
      return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n)]));
    }, Object.keys(expected));
  expect(got, selector).toEqual(expected);
}

for (const theme of THEMES) {
  const ink = (a: number) => `rgba(${INK[theme.id]}, ${a})`;

  test(`looks ${theme.id}: the card matches the mockup markup`, async ({ page }) => {
    await open(page, `theme=${theme.id}&picker=mixed`);
    await add(page, [
      {
        title: 'Sample planning',
        start: '2026-11-04T09:00',
        end: '2026-11-04T10:00',
        tzStart: 'Asia/Tokyo',
        tzEnd: 'Asia/Tokyo',
        repeat: { freq: 'weekly' },
        location: 'Sample room',
        description: 'Fictional notes\nSecond line',
        reminders: [{ amount: 10, unit: 'minutes' }],
        files: true,
      },
    ]);
    await openCard(page, chip(page, '2026-11-04'));
    await page.mouse.move(0, 0);

    await styles(page, '.summary', {
      width: '440px',
      'box-sizing': 'border-box',
      'border-top-left-radius': '24px',
      'padding-top': '16px',
      'padding-left': '18px',
      'padding-bottom': '20px',
      'background-color': PANEL[theme.id],
      'backdrop-filter': 'none',
      color: theme.fg,
      'border-top-width': '1px',
      'border-top-color': ink(0.22),
      'box-shadow': 'rgba(5, 8, 30, 0.55) 0px 24px 60px 0px',
    });
    await styles(page, '.summary .content', { 'row-gap': '14px', 'flex-direction': 'column' });
    await styles(page, '.summary .tools', {
      'column-gap': '4px',
      'margin-right': '-6px',
      'margin-bottom': '-4px',
    });
    // Chromium reports `flex-end` as `flow-end` in some versions.
    await expect(card(page).locator('.tools')).toHaveCSS('justify-content', /^(flex|flow)-end$/);
    for (const name of ['Edit event', 'Duplicate event', 'Delete event', 'Close']) {
      await styles(page, `.summary button[aria-label="${name}"]`, {
        width: '38px',
        height: '38px',
        'border-top-left-radius': '19px',
        'background-color': 'rgba(0, 0, 0, 0)',
        'border-top-width': '0px',
      });
    }
    await styles(page, '.summary .details', {
      display: 'grid',
      'column-gap': '14px',
      'row-gap': '12px',
    });
    await styles(page, '.summary .square', {
      width: '16px',
      height: '16px',
      'border-top-left-radius': '5px',
      'margin-top': '6px',
      'margin-left': '4px',
    });
    await styles(page, '.summary .summary-title', {
      'font-size': '22px',
      'font-weight': '700',
      'letter-spacing': '-0.4px',
      'line-height': '27.5px',
    });
    await styles(page, '.summary .summary-when', {
      'font-size': '14px',
      'margin-top': '4px',
      color: ink(0.88),
    });
    await styles(page, '.summary .summary-zone', {
      'font-size': '12.5px',
      'margin-top': '2px',
      color: ink(0.75),
    });
    await styles(page, '.summary .summary-repeat', {
      'font-size': '13px',
      'margin-top': '2px',
      color: ink(0.8),
    });
    await styles(page, '.summary .row-icon', {
      width: '18px',
      height: '18px',
      opacity: '0.85',
      'margin-top': '1px',
      'margin-left': '3px',
    });
    await styles(page, '.summary .text', { 'font-size': '14px', 'line-height': '20.3px' });
    await styles(page, '.summary .description', { 'white-space-collapse': 'preserve-breaks' });
    await page.screenshot({ path: `test-results/card/${theme.id}.png` });

    await button(page, 'Delete event').click();
    await page.mouse.move(0, 0);
    await settle(page);
    await styles(page, '.summary .confirm', {
      'padding-top': '10px',
      'padding-left': '12px',
      'border-top-left-radius': '14px',
      'column-gap': '8px',
      'background-color': 'rgba(214, 58, 64, 0.16)',
      'border-top-color': 'rgba(255, 140, 140, 0.4)',
    });
    await styles(page, '.summary .confirm span', { 'font-size': '13.5px', 'font-weight': '600' });
    await styles(page, '.summary .confirm .danger', {
      height: '34px',
      'border-top-left-radius': '17px',
      'font-size': '13px',
      'font-weight': '700',
      'background-color': 'rgb(214, 58, 64)',
      color: 'rgb(255, 255, 255)',
    });
    await styles(page, '.summary .confirm .keep', {
      height: '34px',
      'font-weight': '600',
      'background-color': ink(0.12),
    });
    await page.screenshot({ path: `test-results/card/${theme.id}-delete.png` });
  });
}

// ------------------------------------------------------------------------------------------------ review findings

test("an open card follows a change of Windows' time zone", async ({ page }) => {
  await open(page);
  await add(page, [
    {
      title: 'Sample call',
      start: '2026-12-02T10:00',
      end: '2026-12-02T11:00',
      tzStart: 'Asia/Tokyo',
      tzEnd: 'Asia/Tokyo',
    },
  ]);
  await openCard(page, chip(page, '2026-12-02', 'Sample call'));
  await expect(card(page)).toContainText('Wednesday, December 2');
  // The core now answers in another zone (a day earlier there); the page's offset changes with it.
  await page.evaluate(async () => {
    const path = '/src/lib/api.ts';
    const { api } = await import(/* @vite-ignore */ path);
    const real = api.listOccurrences;
    api.listOccurrences = async (from: string, to: string) => {
      const list = await real(from, to);
      const move = (v: string) => v.replace('2026-12-02', '2026-12-01');
      return {
        ...list,
        timeZone: 'America/Chicago',
        occurrences: list.occurrences.map((o: { start: string; end: string }) => ({
          ...o,
          start: move(o.start),
          end: move(o.end),
        })),
      };
    };
    Date.prototype.getTimezoneOffset = () => 360;
    window.dispatchEvent(new Event('focus'));
  });
  await expect(card(page)).toContainText('Tuesday, December 1');
  await expect(card(page)).toContainText(
    'Entered as Wed, Dec 2, 10:00 AM Tokyo – 11:00 AM Tokyo; shown in Chicago time',
  );
});

test('a delete in flight keeps the focus and the bar', async ({ page }) => {
  await open(page);
  await add(page, [{ title: 'Sample slow', start: '2026-12-02' }]);
  await openCard(page, chip(page, '2026-12-02', 'Sample slow'));
  await page.evaluate(async () => {
    const path = '/src/lib/api.ts';
    const { api } = await import(/* @vite-ignore */ path);
    const real = api.deleteEvent;
    api.deleteEvent = async (id: number) => {
      await new Promise((r) => setTimeout(r, 1500));
      return real(id);
    };
  });
  await button(page, 'Delete event').click();
  const confirm = bar(page).getByRole('button', { name: 'Delete', exact: true });
  await confirm.focus();
  await page.keyboard.press('Enter');
  await expect(confirm).toBeDisabled();
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Escape');
  await bar(page).getByRole('button', { name: 'Cancel' }).click({ force: true });
  await expect(bar(page)).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(toast(page, 'Event deleted')).toBeVisible();
});

test('the delete bar Cancel fades like the mockup', async ({ page }) => {
  await open(page);
  await add(page, [{ title: 'Sample fade', start: '2026-12-02' }]);
  await openCard(page, chip(page, '2026-12-02', 'Sample fade'));
  await button(page, 'Delete event').click();
  await styles(page, '.summary [data-safe]', {
    'transition-property': 'background, transform',
    'transition-duration': '0.2s, 0.15s',
  });
});
