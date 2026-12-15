import { expect, test, type Locator, type Page } from '@playwright/test';
import { THEMES, settle } from './helpers';

// Step 7, the Calendars popover, its default-notifications view and the theme picker (BUILD_V1.md 4.8, "Decided at
// step 7"), against the dev server and its in-memory mock (src/lib/mock.ts). The clock is Monday 30 November 2026,
// 08:42, in a zone with DST, as in calendar.spec.ts. The seed has Work (1), Personal (2), Family (3) and Errand (4),
// each with a default notification of 10 minutes.

const ZONE = 'America/New_York';
const NOW = '2026-11-30T08:42:00-05:00';

test.use({ viewport: { width: 1200, height: 660 }, timezoneId: ZONE });

async function open(page: Page, query = 'seed=1') {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/?${query}`);
  await expect(page.getByLabel('Calendar', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).not.toBeEmpty();
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

const calendarsButton = (page: Page) =>
  page.getByRole('button', { name: 'Calendars', exact: true });
const themeButton = (page: Page) => page.getByRole('button', { name: 'Theme', exact: true });
const calendars = (page: Page) => page.getByRole('dialog', { name: 'Calendars', exact: true });
const themes = (page: Page) => page.getByRole('dialog', { name: 'Theme', exact: true });
const anyPopover = (page: Page) => page.locator('[data-layer="floating"] [role="dialog"]');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const cell = (page: Page, day: string) => page.locator(`.cell[data-day="${day}"]`);
const chip = (page: Page, day: string, title: string) =>
  cell(page, day).locator('.chip', { hasText: title });
const card = (page: Page) => page.locator('.summary');
const editor = (page: Page) => page.getByRole('dialog', { name: /^(New|Edit) event$/ });
const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
const pill = (page: Page) => page.getByRole('button', { name: 'Open the calendar' });
const show = (page: Page, name: string) => page.getByRole('checkbox', { name: `Show ${name}` });
const bell = (page: Page, name: string) =>
  calendars(page).getByRole('button', { name: `Default notifications for ${name}` });
const amounts = (scope: Locator) => scope.getByRole('spinbutton', { name: 'Notify how many' });
const newEventButton = (page: Page) => page.getByRole('button', { name: 'New event', exact: true });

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

const stored = (page: Page, id: number) =>
  call<{ amount: number; unit: string }[]>(page, 'getCalendarReminders', id);

async function openCalendars(page: Page) {
  await calendarsButton(page).click();
  await expect(calendars(page)).toBeVisible();
  await settle(page);
}

async function openTheme(page: Page) {
  await themeButton(page).click();
  await expect(themes(page)).toBeVisible();
  await settle(page);
}

async function showMonthEvent(page: Page, day: string, title: string) {
  await expect(chip(page, day, title)).toHaveCount(1);
}

// ------------------------------------------------------------------------------------------------ the Calendars list

test.describe('Calendars popover', () => {
  test('opens from the header button and lists the four calendars with their defaults', async ({
    page,
  }) => {
    await open(page);
    await expect(calendarsButton(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(calendars(page)).toHaveCount(0);
    await openCalendars(page);
    await expect(calendarsButton(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(calendars(page).getByRole('heading', { name: 'My calendars' })).toBeVisible();
    for (const name of ['Work', 'Personal', 'Family', 'Errand']) {
      await expect(show(page, name)).toBeChecked();
      await expect(bell(page, name)).toBeVisible();
    }
    await expect(calendars(page).getByRole('checkbox')).toHaveCount(4);
    await expect(calendars(page).locator('.row .defaults')).toHaveText([
      '10 min',
      '10 min',
      '10 min',
      '10 min',
    ]);
    await expect(calendars(page)).toContainText('Saved on this PC');
    expect((await calendars(page).boundingBox())?.width).toBe(290);
  });

  test('the defaults text is short: minutes, hours, days, weeks, several, and Off', async ({
    page,
  }) => {
    await open(page);
    await call(page, 'setCalendarReminders', 1, [{ amount: 1, unit: 'days' }]);
    await call(page, 'setCalendarReminders', 2, [
      { amount: 2, unit: 'hours' },
      { amount: 1, unit: 'weeks' },
    ]);
    await call(page, 'setCalendarReminders', 3, []);
    await openCalendars(page);
    await expect(calendars(page).locator('.row .defaults')).toHaveText([
      '1 d',
      '2 h, 1 wk',
      'Off',
      '10 min',
    ]);
  });

  test('the same button closes it again', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await calendarsButton(page).click();
    await expect(calendars(page)).toHaveCount(0);
    await expect(calendarsButton(page)).toHaveAttribute('aria-expanded', 'false');
  });

  test('the close button closes it and gives the focus back to the header button', async ({
    page,
  }) => {
    await open(page);
    await openCalendars(page);
    await calendars(page).getByRole('button', { name: 'Close calendars' }).click();
    await expect(calendars(page)).toHaveCount(0);
    await expect(calendarsButton(page)).toBeFocused();
  });

  test('hiding a calendar removes its events from the view and showing brings them back', async ({
    page,
  }) => {
    await open(page);
    // 11-06 Project kickoff (Work), 11-04 Checkup (Personal).
    await showMonthEvent(page, '2026-11-06', 'Project kickoff');
    await showMonthEvent(page, '2026-11-04', 'Checkup');
    await openCalendars(page);

    await show(page, 'Work').uncheck();
    await expect(show(page, 'Work')).not.toBeChecked();
    await expect(chip(page, '2026-11-06', 'Project kickoff')).toHaveCount(0);
    await expect(chip(page, '2026-11-04', 'Checkup')).toHaveCount(1);
    // Hidden at the core too, and the popover stays open for the next click.
    expect((await call<{ name: string; hidden: boolean }[]>(page, 'listCalendars'))[0].hidden).toBe(
      true,
    );
    await expect(calendars(page)).toBeVisible();

    await show(page, 'Work').check();
    await expect(chip(page, '2026-11-06', 'Project kickoff')).toHaveCount(1);
    expect((await call<{ hidden: boolean }[]>(page, 'listCalendars'))[0].hidden).toBe(false);
  });

  test('hiding applies to Week and Day, and to a repeating event on every date', async ({
    page,
  }) => {
    await open(page);
    // The Team stand-up (Work) repeats weekly from Mon Nov 30.
    await page
      .getByRole('group', { name: 'Calendar view' })
      .getByRole('button', { name: 'Week' })
      .click();
    const standUps = page.locator('.card', { hasText: 'Team stand-up' });
    await expect(standUps).toHaveCount(1);
    await openCalendars(page);
    await show(page, 'Work').uncheck();
    await expect(standUps).toHaveCount(0);
    await expect(page.locator('.card', { hasText: 'Month-end review' })).toHaveCount(0);
    await expect(page.locator('.card', { hasText: 'Lunch with Sam' })).toHaveCount(1);
    await show(page, 'Work').check();
    await expect(standUps).toHaveCount(1);
  });

  test('hiding every calendar leaves an empty month, showing one brings only it back', async ({
    page,
  }) => {
    await open(page);
    await openCalendars(page);
    for (const name of ['Work', 'Personal', 'Family', 'Errand']) await show(page, name).uncheck();
    await expect(page.locator('.chip')).toHaveCount(0);
    await expect(calendars(page)).toBeVisible();
    await show(page, 'Family').check();
    await expect(chip(page, '2026-11-01', 'Brunch with neighbours')).toHaveCount(1);
    await expect(chip(page, '2026-11-06', 'Project kickoff')).toHaveCount(0);
  });

  test('a calendar hidden before stays hidden after closing and opening again', async ({
    page,
  }) => {
    await open(page);
    await openCalendars(page);
    await show(page, 'Errand').uncheck();
    await page.keyboard.press('Escape');
    await expect(calendars(page)).toHaveCount(0);
    await openCalendars(page);
    await expect(show(page, 'Errand')).not.toBeChecked();
    await expect(show(page, 'Work')).toBeChecked();
  });

  test('the core refusing the change puts the box back and says why', async ({ page }) => {
    await open(page);
    await page.evaluate(async () => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      api.setCalendarHidden = async () => {
        throw { kind: 'database', message: 'The disk is full.' };
      };
    });
    await openCalendars(page);
    await show(page, 'Work').click();
    await expect(toast(page, 'Could not change the calendar. The disk is full.')).toBeVisible();
    await expect(show(page, 'Work')).toBeChecked();
    await showMonthEvent(page, '2026-11-06', 'Project kickoff');
  });
});

// ------------------------------------------------------------------------------------- default notifications view

test.describe('default notifications', () => {
  test('the bell opens the calendar defaults view and Back returns to the list', async ({
    page,
  }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Family').click();
    const view = calendars(page);
    await expect(view.getByRole('heading', { name: 'Family' })).toBeVisible();
    await expect(view).toContainText('Default notifications');
    await expect(view).toContainText('New events in this calendar start with these pop-ups');
    await expect(amounts(view)).toHaveValue('10');
    await expect(view.getByRole('combobox', { name: 'Notification unit' })).toHaveText('minutes');
    await expect(view.getByRole('button', { name: '+ Add notification' })).toBeVisible();
    await expect(view.getByRole('button', { name: 'Send a test' })).toBeVisible();
    await expect(view.getByRole('heading', { name: 'My calendars' })).toHaveCount(0);
    await expect(view.getByRole('button', { name: 'Back to calendars' })).toBeFocused();

    await view.getByRole('button', { name: 'Back to calendars' }).click();
    await expect(view.getByRole('heading', { name: 'My calendars' })).toBeVisible();
    await expect(calendars(page)).toBeVisible();
  });

  test('"Send a test" is disabled and says why', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    const send = calendars(page).getByRole('button', { name: 'Send a test' });
    await expect(send).toBeDisabled();
    await expect(send).toHaveAttribute('title', 'Available with notifications');
    await send.click({ force: true });
    await expect(toast(page, /.*/)).toHaveCount(0);
  });

  test('editing a default is saved after a pause, and the list shows it', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    await amounts(calendars(page)).fill('25');
    // Debounced: not stored on the first keystroke.
    expect(await stored(page, 1)).toEqual([{ amount: 10, unit: 'minutes' }]);
    await expect.poll(() => stored(page, 1)).toEqual([{ amount: 25, unit: 'minutes' }]);
    await calendars(page).getByRole('button', { name: 'Back to calendars' }).click();
    await expect(calendars(page).locator('.row .defaults').first()).toHaveText('25 min');
    // The other calendars are untouched.
    expect(await stored(page, 2)).toEqual([{ amount: 10, unit: 'minutes' }]);
  });

  test('adding, changing the unit and removing rows are saved', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    const view = calendars(page);
    await view.getByRole('button', { name: '+ Add notification' }).click();
    await expect(amounts(view)).toHaveCount(2);
    await amounts(view).nth(1).fill('2');
    await view.getByRole('combobox', { name: 'Notification unit' }).nth(1).click();
    await page.getByRole('option', { name: 'hours', exact: true }).click();
    await expect
      .poll(() => stored(page, 1))
      .toEqual([
        { amount: 10, unit: 'minutes' },
        { amount: 2, unit: 'hours' },
      ]);
    await view.getByRole('button', { name: 'Remove notification 1' }).click();
    await view.getByRole('button', { name: 'Remove notification 1' }).click();
    await expect(view).toContainText('No notifications.');
    await expect.poll(() => stored(page, 1)).toEqual([]);
    await view.getByRole('button', { name: 'Back to calendars' }).click();
    await expect(calendars(page).locator('.row .defaults').first()).toHaveText('Off');
  });

  test('an empty amount is stored as 0 and one over the limit as 999', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    await amounts(calendars(page)).fill('');
    await expect.poll(() => stored(page, 1)).toEqual([{ amount: 0, unit: 'minutes' }]);
    await amounts(calendars(page)).fill('5000');
    await expect.poll(() => stored(page, 1)).toEqual([{ amount: 999, unit: 'minutes' }]);
  });

  test('at most ten rows', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    const add = calendars(page).getByRole('button', { name: '+ Add notification' });
    for (let i = 1; i < 10; i++) await add.click();
    await expect(amounts(calendars(page))).toHaveCount(10);
    await expect(add).toBeDisabled();
  });

  test('with ten rows the panel stays inside the widget and scrolls', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    const add = calendars(page).getByRole('button', { name: '+ Add notification' });
    for (let i = 1; i < 10; i++) {
      await add.click();
      // Still open after each row.
      await expect(calendars(page)).toBeVisible();
    }
    await expect(amounts(calendars(page))).toHaveCount(10);
    const box = (await calendars(page).boundingBox())!;
    // The widget fills the 1200 x 660 window.
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(660);
    // The panel scrolls inside itself, and the last controls can be reached.
    expect(await calendars(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await add.scrollIntoViewIfNeeded();
    await expect(add).toBeDisabled();
    await expect(calendars(page)).toBeVisible();
  });

  test('leaving the view at once still saves what was typed (Esc, Back, another popover)', async ({
    page,
  }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    await amounts(calendars(page)).fill('11');
    await page.keyboard.press('Escape');
    await expect(calendars(page)).toHaveCount(0);
    await expect.poll(() => stored(page, 1)).toEqual([{ amount: 11, unit: 'minutes' }]);

    await openCalendars(page);
    await bell(page, 'Work').click();
    await amounts(calendars(page)).fill('12');
    await calendars(page).getByRole('button', { name: 'Back to calendars' }).click();
    await expect.poll(() => stored(page, 1)).toEqual([{ amount: 12, unit: 'minutes' }]);

    await bell(page, 'Work').click();
    await amounts(calendars(page)).fill('13');
    await openTheme(page);
    await expect(calendars(page)).toHaveCount(0);
    await expect.poll(() => stored(page, 1)).toEqual([{ amount: 13, unit: 'minutes' }]);
  });

  test('a later New event starts with the new default; an existing event keeps its own', async ({
    page,
  }) => {
    // No seed: the 30th would be too full to show the chip.
    await open(page, '');
    const [id] = await page.evaluate(async () => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      const e = await api.createEvent({
        calendarId: 2,
        title: 'Old event',
        allDay: false,
        start: '2026-11-30T14:00',
        end: '2026-11-30T15:00',
        tzStart: 'UTC',
        reminders: [{ amount: 10, unit: 'minutes' }],
      });
      return [e.id];
    });
    expect(id).toBeGreaterThan(0);

    await openCalendars(page);
    await bell(page, 'Personal').click();
    await amounts(calendars(page)).fill('45');
    await calendars(page).getByRole('button', { name: 'Back to calendars' }).click();
    await expect.poll(() => stored(page, 2)).toEqual([{ amount: 45, unit: 'minutes' }]);
    await page.keyboard.press('Escape');

    await newEventButton(page).click();
    await expect(editor(page)).toBeVisible();
    await expect(editor(page).getByRole('combobox', { name: 'Calendar', exact: true })).toHaveText(
      'Personal',
    );
    await expect(amounts(editor(page))).toHaveValue('45');
    await editor(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(editor(page)).toHaveCount(0);

    // The event made earlier keeps its 10 minutes.
    await chip(page, '2026-11-30', 'Old event').click();
    await page.getByRole('button', { name: 'Edit event', exact: true }).click();
    await expect(editor(page)).toBeVisible();
    await expect(amounts(editor(page))).toHaveValue('10');
    const event = await call<{ reminders: unknown[] }>(page, 'getEvent', id);
    expect(event.reminders).toEqual([{ amount: 10, unit: 'minutes' }]);
  });

  test('opening the view of a calendar always shows that calendar, not the last one', async ({
    page,
  }) => {
    await open(page);
    await call(page, 'setCalendarReminders', 1, [{ amount: 3, unit: 'days' }]);
    await openCalendars(page);
    await bell(page, 'Work').click();
    await expect(amounts(calendars(page))).toHaveValue('3');
    await page.keyboard.press('Escape');
    await openCalendars(page);
    // Back at the list, not the view that was left.
    await expect(calendars(page).getByRole('heading', { name: 'My calendars' })).toBeVisible();
    await bell(page, 'Errand').click();
    await expect(calendars(page).getByRole('heading', { name: 'Errand' })).toBeVisible();
    await expect(amounts(calendars(page))).toHaveValue('10');
  });

  test('the core refusing a save says why', async ({ page }) => {
    await open(page);
    await page.evaluate(async () => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      api.setCalendarReminders = async () => {
        throw { kind: 'database', message: 'The disk is full.' };
      };
    });
    await openCalendars(page);
    await bell(page, 'Work').click();
    await amounts(calendars(page)).fill('20');
    await expect(toast(page, 'Could not save the notifications. The disk is full.')).toBeVisible();
  });
});

// ------------------------------------------------------------------------------------------------- the theme picker

test.describe('theme picker', () => {
  test('opens from the header with four themes, no accent control, and switches and repaints', async ({
    page,
  }) => {
    await open(page);
    await openTheme(page);
    const picker = themes(page);
    expect((await picker.boundingBox())?.width).toBe(300);
    await expect(picker.getByRole('heading', { name: 'Theme' })).toBeVisible();
    // The four cards and the close button: nothing else (no accent swatches, no sliders).
    await expect(picker.getByRole('button')).toHaveText([
      '',
      'Glass',
      'White',
      'Black',
      'Japanese',
    ]);
    await expect(picker.getByRole('slider')).toHaveCount(0);
    await expect(picker.getByRole('radio')).toHaveCount(0);
    await expect(picker.getByText(/accent/i)).toHaveCount(0);
    await expect(picker.getByRole('button', { name: 'Glass' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const root = page.locator('[data-theme-root]');
    for (const theme of THEMES) {
      await picker.getByRole('button', { name: theme.label, exact: true }).click();
      await expect(root).toHaveClass(new RegExp(`th-${theme.id}`));
      await settle(page);
      const paint = await root.evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          fg: s.getPropertyValue('--fg').trim(),
          accent: s.getPropertyValue('--accent').trim(),
        };
      });
      expect(paint.fg.length).toBeGreaterThan(0);
      // The picker repaints too, and marks the chosen theme.
      await expect(picker.getByRole('button', { name: theme.label, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(picker).toBeVisible();
      expect(await picker.evaluate((el) => getComputedStyle(el).color)).toBe(theme.fg);
      expect(await page.locator('h1').evaluate((el) => getComputedStyle(el).color)).toBe(theme.fg);
      expect(await picker.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
        {
          glass: 'rgb(32, 36, 72)',
          white: 'rgb(255, 255, 255)',
          black: 'rgb(26, 26, 30)',
          washi: 'rgb(248, 242, 231)',
        }[theme.id],
      );
    }
  });

  test('the accent stays the theme accent, with no way to change it', async ({ page }) => {
    await open(page);
    for (const theme of THEMES) {
      await openTheme(page);
      await themes(page).getByRole('button', { name: theme.label, exact: true }).click();
      await settle(page);
      const accent = await page
        .locator('[data-theme-root]')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim());
      const rgb = await page.evaluate((value) => {
        const probe = document.createElement('i');
        probe.style.color = value;
        document.body.append(probe);
        const out = getComputedStyle(probe).color;
        probe.remove();
        return out;
      }, accent);
      expect(rgb).toBe(theme.accent);
      await page.keyboard.press('Escape');
    }
  });

  test('Esc closes it and the focus goes back to the header button', async ({ page }) => {
    await open(page);
    await openTheme(page);
    await page.keyboard.press('Escape');
    await expect(themes(page)).toHaveCount(0);
    await expect(themeButton(page)).toBeFocused();
  });

  test('a failure to save the theme says so', async ({ page }) => {
    await open(page);
    await page.evaluate(async () => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      api.setTheme = async () => {
        throw { kind: 'database', message: 'The disk is full.' };
      };
    });
    await openTheme(page);
    await themes(page).getByRole('button', { name: 'White', exact: true }).click();
    await expect(toast(page, 'Could not change the theme. The disk is full.')).toBeVisible();
  });
});

// ------------------------------------------------------------------------------------------------------- closing

test.describe('closing and one at a time', () => {
  for (const [name, openIt, popover] of [
    ['Calendars', openCalendars, calendars],
    ['Theme', openTheme, themes],
  ] as const) {
    test(`${name}: Esc closes it`, async ({ page }) => {
      await open(page);
      await openIt(page);
      await page.keyboard.press('Escape');
      await expect(popover(page)).toHaveCount(0);
      await expect(page.getByRole('button', { name, exact: true })).toBeFocused();
    });

    test(`${name}: a click outside closes it and still does what was clicked`, async ({ page }) => {
      await open(page);
      await openIt(page);
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(popover(page)).toHaveCount(0);
      await expect(heading(page)).toHaveText('December 2026');

      await openIt(page);
      await page.getByRole('textbox', { name: 'Quick add event' }).click();
      await expect(popover(page)).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: 'Quick add event' })).toBeFocused();

      await openIt(page);
      await newEventButton(page).click();
      await expect(popover(page)).toHaveCount(0);
      await expect(editor(page)).toBeVisible();
    });

    test(`${name}: a click on empty widget space closes it`, async ({ page }) => {
      await open(page);
      await openIt(page);
      await page.locator('.greeting').click();
      await expect(popover(page)).toHaveCount(0);
    });

    test(`${name}: a click inside keeps it`, async ({ page }) => {
      await open(page);
      await openIt(page);
      await popover(page).getByRole('heading').first().click();
      await expect(popover(page)).toBeVisible();
    });

    test(`${name}: closes when the view changes`, async ({ page }) => {
      await open(page);
      await openIt(page);
      await page
        .getByRole('group', { name: 'Calendar view' })
        .getByRole('button', { name: 'Week', exact: true })
        .click();
      await expect(popover(page)).toHaveCount(0);
      await expect(page.locator('.week')).toBeVisible();
    });

    test(`${name}: closes when the date changes (Previous, Next, Today, a day)`, async ({
      page,
    }) => {
      await open(page);
      for (const step of ['Previous', 'Next']) {
        await openIt(page);
        await page.getByRole('button', { name: step, exact: true }).click();
        await expect(popover(page)).toHaveCount(0);
      }
      await openIt(page);
      await page.getByRole('button', { name: 'Today', exact: true }).click();
      await expect(popover(page)).toHaveCount(0);
      await expect(heading(page)).toHaveText('November 2026');
      await openIt(page);
      await cell(page, '2026-11-17').locator('.number').click();
      await expect(popover(page)).toHaveCount(0);
    });

    test(`${name}: opening an event card closes it`, async ({ page }) => {
      await open(page);
      await openIt(page);
      await chip(page, '2026-11-17', 'Coffee with a friend').click();
      await expect(card(page)).toBeVisible();
      await expect(anyPopover(page).filter({ has: page.locator('h2') })).toHaveCount(0);
      await expect(popover(page)).toHaveCount(0);
    });

    test(`${name}: opening the editor closes it`, async ({ page }) => {
      await open(page);
      await openIt(page);
      // Through the keyboard, so that no outside click is involved.
      await newEventButton(page).focus();
      await page.keyboard.press('Enter');
      await expect(editor(page)).toBeVisible();
      await expect(popover(page)).toHaveCount(0);
    });

    test(`${name}: an open event card is closed by clicking its button, which opens the popover`, async ({
      page,
    }) => {
      await open(page);
      await chip(page, '2026-11-17', 'Coffee with a friend').click();
      await expect(card(page)).toBeVisible();
      await page.getByRole('button', { name, exact: true }).click();
      await expect(card(page)).toHaveCount(0);
      await expect(popover(page)).toBeVisible();
    });
  }

  test('only one popover at a time, both ways', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await themeButton(page).click();
    await expect(themes(page)).toBeVisible();
    await expect(calendars(page)).toHaveCount(0);
    await expect(anyPopover(page)).toHaveCount(1);
    await expect(calendarsButton(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(themeButton(page)).toHaveAttribute('aria-expanded', 'true');

    await calendarsButton(page).click();
    await expect(calendars(page)).toBeVisible();
    await expect(themes(page)).toHaveCount(0);
    await expect(anyPopover(page)).toHaveCount(1);
  });

  test('switching popovers from the defaults view starts at the list', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    await themeButton(page).click();
    await expect(themes(page)).toBeVisible();
    await calendarsButton(page).click();
    await expect(calendars(page).getByRole('heading', { name: 'My calendars' })).toBeVisible();
  });

  test('Esc in the defaults view closes the popover (not only the view)', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    await page.keyboard.press('Escape');
    await expect(calendars(page)).toHaveCount(0);
    await expect(calendarsButton(page)).toBeFocused();
  });

  test('Esc with a unit menu open closes only the menu', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Work').click();
    await calendars(page).getByRole('combobox', { name: 'Notification unit' }).click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(calendars(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(calendars(page)).toHaveCount(0);
  });

  for (const [name, openIt, popover] of [
    ['Calendars', openCalendars, calendars],
    ['Theme', openTheme, themes],
  ] as const) {
    test(`${name}: the focus moves into the popover when it opens`, async ({ page }) => {
      await open(page);
      await openIt(page);
      await expect
        .poll(() => popover(page).evaluate((el) => el.contains(document.activeElement)))
        .toBe(true);
    });
  }

  test('Tab stays inside the open popover', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press(key);
        expect(await calendars(page).evaluate((el) => el.contains(document.activeElement))).toBe(
          true,
        );
      }
    }
  });
});

// ------------------------------------------------------------------------------------- New event with hidden calendars

test.describe('New event and hidden calendars', () => {
  const calendarField = (page: Page) =>
    editor(page).getByRole('combobox', { name: 'Calendar', exact: true });

  async function hide(page: Page, ...names: string[]) {
    await openCalendars(page);
    for (const name of names) await show(page, name).uncheck();
    await page.keyboard.press('Escape');
    await expect(calendars(page)).toHaveCount(0);
  }

  test('starts in Personal while it is visible', async ({ page }) => {
    await open(page);
    await hide(page, 'Work');
    await newEventButton(page).click();
    await expect(calendarField(page)).toHaveText('Personal');
  });

  test('with Personal hidden it starts in the first visible calendar, with that calendar defaults', async ({
    page,
  }) => {
    await open(page);
    await call(page, 'setCalendarReminders', 1, [{ amount: 3, unit: 'hours' }]);
    await hide(page, 'Personal');
    await newEventButton(page).click();
    await expect(calendarField(page)).toHaveText('Work');
    await expect(amounts(editor(page))).toHaveValue('3');
    await expect(editor(page).getByRole('combobox', { name: 'Notification unit' })).toHaveText(
      'hours',
    );
    // Saving into a visible calendar says nothing about hiding.
    await editor(page).getByRole('textbox', { name: 'Title' }).fill('Visible one');
    await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast(page, 'Added “Visible one”')).toBeVisible();
    await expect(toast(page, /hidden calendar/)).toHaveCount(0);
  });

  test('with Personal and Work hidden it starts in Family', async ({ page }) => {
    await open(page);
    await hide(page, 'Work', 'Personal');
    await newEventButton(page).click();
    await expect(calendarField(page)).toHaveText('Family');
  });

  test('with every calendar hidden it keeps Personal, and the toast says it went to a hidden calendar', async ({
    page,
  }) => {
    await open(page);
    await hide(page, 'Work', 'Personal', 'Family', 'Errand');
    await newEventButton(page).click();
    await expect(calendarField(page)).toHaveText('Personal');
    await editor(page).getByRole('textbox', { name: 'Title' }).fill('Nowhere to be seen');
    await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(toast(page, 'Added “Nowhere to be seen” to a hidden calendar')).toBeVisible();
    // Showing the calendar brings the event into view.
    await openCalendars(page);
    await show(page, 'Personal').check();
    await expect(page.locator('.chip', { hasText: 'Nowhere to be seen' })).toHaveCount(1);
  });

  test('a hidden calendar picked by hand says so after saving', async ({ page }) => {
    await open(page);
    await hide(page, 'Family');
    await newEventButton(page).click();
    await expect(calendarField(page)).toHaveText('Personal');
    await calendarField(page).click();
    await page.getByRole('option', { name: 'Family', exact: true }).click();
    await editor(page).getByRole('textbox', { name: 'Title' }).fill('Picked by hand');
    await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast(page, 'Added “Picked by hand” to a hidden calendar')).toBeVisible();
  });

  test('a new all-day event on a year end (Dec to Jan) into a hidden calendar still says so', async ({
    page,
  }) => {
    await open(page);
    await hide(page, 'Work', 'Personal', 'Family', 'Errand');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await newEventButton(page).click();
    await expect(calendarField(page)).toHaveText('Personal');
    await editor(page).getByRole('textbox', { name: 'Title' }).fill('Year end');
    await editor(page).getByRole('checkbox', { name: 'All day' }).check();
    await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast(page, 'Added “Year end” to a hidden calendar')).toBeVisible();
  });
});

// ------------------------------------------------------------------------------------------------------ the pill

test.describe('collapse and expand', () => {
  /** The core collapses (tray, shortcut), so that no click on the page is involved. */
  async function roundTrip(page: Page) {
    await call(page, 'collapse');
    await expect(pill(page)).toBeVisible();
    await expect(anyPopover(page)).toHaveCount(0);
    await call(page, 'expand');
    await expect(page.getByLabel('Calendar', { exact: true })).toBeVisible();
  }

  test('an open popover survives the round trip through the pill', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await roundTrip(page);
    await expect(calendars(page)).toBeVisible();
    await expect(calendars(page).getByRole('heading', { name: 'My calendars' })).toBeVisible();
    await expect(calendarsButton(page)).toHaveAttribute('aria-expanded', 'true');
  });

  test('the defaults view survives it too, with the typed value', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await bell(page, 'Family').click();
    await amounts(calendars(page)).fill('77');
    await roundTrip(page);
    await expect(calendars(page).getByRole('heading', { name: 'Family' })).toBeVisible();
    await expect.poll(() => stored(page, 3)).toEqual([{ amount: 77, unit: 'minutes' }]);
  });

  test('the theme picker survives it', async ({ page }) => {
    await open(page);
    await openTheme(page);
    await roundTrip(page);
    await expect(themes(page)).toBeVisible();
  });

  test('a popover closed before collapsing stays closed', async ({ page }) => {
    await open(page);
    await openCalendars(page);
    await page.keyboard.press('Escape');
    await roundTrip(page);
    await expect(anyPopover(page)).toHaveCount(0);
  });

  // The Hide button keeps an open popover (data-keeps-popover), as it keeps the card.
  for (const [name, openIt, popover] of [
    ['Calendars popover', openCalendars, calendars],
    ['theme picker', openTheme, themes],
  ] as const) {
    test(`the ${name} survives collapsing with the Hide button`, async ({ page }) => {
      await open(page);
      await openIt(page);
      await page.getByRole('button', { name: 'Hide' }).click();
      await expect(pill(page)).toBeVisible();
      await pill(page).click();
      await expect(popover(page)).toBeVisible({ timeout: 2000 });
    });
  }
});

// ---------------------------------------------------------------------------------------- solid, and screenshots

const OPAQUE = {
  glass: 'rgb(32, 36, 72)',
  white: 'rgb(255, 255, 255)',
  black: 'rgb(26, 26, 30)',
  washi: 'rgb(248, 242, 231)',
} as const;

for (const theme of THEMES) {
  test.describe(`looks ${theme.id}`, () => {
    async function solid(popover: Locator) {
      const s = await popover.evaluate((el) => {
        const c = getComputedStyle(el);
        return {
          background: c.backgroundColor,
          filter: c.backdropFilter,
          webkit: c.getPropertyValue('-webkit-backdrop-filter'),
          radius: c.borderTopLeftRadius,
          opacity: c.opacity,
        };
      });
      // rgb(...) has no alpha part: fully opaque. Anything rgba(...) with a fraction would be see-through.
      expect(s.background).toBe(OPAQUE[theme.id]);
      expect(s.background).not.toMatch(/^rgba/);
      expect(s.filter).toBe('none');
      expect(['', 'none']).toContain(s.webkit);
      expect(s.opacity).toBe('1');
      expect(s.radius).toBe('18px');
    }

    test('Calendars list, defaults view and theme picker are solid; screenshots', async ({
      page,
    }) => {
      await open(page, `seed=1&theme=${theme.id}`);
      await openCalendars(page);
      await solid(calendars(page));
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `test-results/popovers/${theme.id}-calendars.png` });

      await bell(page, 'Work').click();
      await settle(page);
      await solid(calendars(page));
      await expect(calendars(page).getByRole('button', { name: 'Send a test' })).toBeDisabled();
      await page.screenshot({ path: `test-results/popovers/${theme.id}-defaults.png` });

      await openTheme(page);
      await expect(calendars(page)).toHaveCount(0);
      await solid(themes(page));
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `test-results/popovers/${theme.id}-theme.png` });
    });

    test('text in the popover is readable: ink colour, and a disabled button is dimmed', async ({
      page,
    }) => {
      await open(page, `seed=1&theme=${theme.id}`);
      await openCalendars(page);
      expect(await calendars(page).evaluate((el) => getComputedStyle(el).color)).toBe(theme.fg);
      await bell(page, 'Work').click();
      const send = calendars(page).getByRole('button', { name: 'Send a test' });
      expect(await send.evaluate((el) => getComputedStyle(el).cursor)).not.toBe('pointer');
    });
  });
}

// ------------------------------------------------------------------------------- compact rows, chained saves

for (const theme of THEMES) {
  test(`defaults view rows fit inside the panel padding (${theme.id})`, async ({ page }) => {
    await open(page, `seed=1&theme=${theme.id}`);
    await openCalendars(page);
    await bell(page, 'Work').click();
    await calendars(page).getByRole('button', { name: '+ Add notification' }).click();
    await calendars(page).getByRole('button', { name: '+ Add notification' }).click();
    await expect(amounts(calendars(page))).toHaveCount(3);
    const result = await calendars(page).evaluate((dlg) => {
      const d = dlg.getBoundingClientRect();
      const limit = d.right - 14;
      const parts = [
        ...dlg.querySelectorAll(
          '.reminders .row input, .reminders .row [role="combobox"], .reminders .row .before, .reminders .row .remove',
        ),
      ];
      const sizes = (sel: string) =>
        [...dlg.querySelectorAll(sel)].map((e) => Math.round(e.getBoundingClientRect().width));
      return {
        count: parts.length,
        outside: parts
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.right > limit + 0.5 || r.left < d.left + 14 - 0.5).length,
        overflow: dlg.scrollWidth - dlg.clientWidth,
        input: sizes('.reminders .row input'),
        combo: sizes('.reminders .row [role="combobox"]'),
        remove: sizes('.reminders .row .remove'),
      };
    });
    expect(result.count).toBe(12);
    expect(result.outside).toBe(0);
    expect(result.overflow).toBeLessThanOrEqual(0);
    expect(result.input).toEqual([60, 60, 60]);
    expect(result.combo).toEqual([108, 108, 108]);
    expect(result.remove).toEqual([30, 30, 30]);
  });
}

test('the editor keeps its roomy notification rows', async ({ page }) => {
  await open(page);
  await newEventButton(page).click();
  await expect(editor(page)).toBeVisible();
  const box = await amounts(editor(page)).first().boundingBox();
  expect(Math.round(box!.width)).toBe(72);
  const combo = await editor(page)
    .getByRole('combobox', { name: 'Notification unit' })
    .first()
    .boundingBox();
  expect(Math.round(combo!.width)).toBe(120);
});

test.describe('saving defaults in order', () => {
  test('a first reply that arrives late never overwrites the second edit', async ({ page }) => {
    await open(page);
    await page.evaluate(async () => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      const real = api.setCalendarReminders.bind(api);
      const w = window as unknown as { sent: number[] };
      w.sent = [];
      let n = 0;
      api.setCalendarReminders = async (id: number, list: { amount: number }[]) => {
        w.sent.push(list[0]?.amount);
        if (n++ === 0) await new Promise((r) => setTimeout(r, 1200));
        return real(id, list);
      };
    });
    await openCalendars(page);
    await bell(page, 'Work').click();
    await amounts(calendars(page)).fill('20');
    await page.waitForTimeout(600); // the first save is now in flight
    await amounts(calendars(page)).fill('30');
    await expect
      .poll(() => stored(page, 1), { timeout: 8000 })
      .toEqual([{ amount: 30, unit: 'minutes' }]);
    expect(await page.evaluate(() => (window as unknown as { sent: number[] }).sent)).toEqual([
      20, 30,
    ]);
    await expect(amounts(calendars(page))).toHaveValue('30');
    await calendars(page).getByRole('button', { name: 'Back to calendars' }).click();
    await expect(calendars(page).locator('.row .defaults').first()).toHaveText('30 min');
  });

  test('a failed save shows the error, and leaving the view tries again', async ({ page }) => {
    await open(page);
    await page.evaluate(async () => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      const real = api.setCalendarReminders.bind(api);
      let failed = false;
      api.setCalendarReminders = async (id: number, list: unknown) => {
        if (!failed) {
          failed = true;
          throw { kind: 'database', message: 'The disk is full.' };
        }
        return real(id, list);
      };
    });
    await openCalendars(page);
    await bell(page, 'Work').click();
    await amounts(calendars(page)).fill('15');
    await expect(toast(page, 'Could not save the notifications. The disk is full.')).toBeVisible();
    expect(await stored(page, 1)).toEqual([{ amount: 10, unit: 'minutes' }]);
    await calendars(page).getByRole('button', { name: 'Back to calendars' }).click();
    await expect.poll(() => stored(page, 1)).toEqual([{ amount: 15, unit: 'minutes' }]);
    await expect(calendars(page).locator('.row .defaults').first()).toHaveText('15 min');
  });
});
