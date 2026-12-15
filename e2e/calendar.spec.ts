import { expect, test, type Locator, type Page } from '@playwright/test';
import { INK, THEMES, settle } from './helpers';

// Step 4, the calendar UI, against the dev server and its in-memory mock (src/lib/mock.ts). Expected values come
// from docs/design/mockup.dc.html; BUILD_V1.md wins where they differ. The clock is Monday 30 November 2026, 08:42,
// in a zone with DST so that the page's date maths is exercised across clock changes.
// How many chips a month cell shows, where "+N more" sits and the greeting at 980 px are not asserted on purpose.

const ZONE = 'America/New_York';
const NOW = '2026-11-30T08:42:00-05:00';

// The default widget size (BUILD_V1.md 4.3).
test.use({ viewport: { width: 1200, height: 660 }, timezoneId: ZONE });

async function open(page: Page, query = 'seed=1', now: string | null = NOW) {
  if (now) await page.clock.setFixedTime(now);
  await page.goto(`/?${query}`);
  await expect(page.getByLabel('Calendar', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).not.toBeEmpty();
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

const title = (page: Page) => page.getByRole('heading', { level: 1 });
const views = (page: Page) => page.getByRole('group', { name: 'Calendar view' });
const quickInput = (page: Page) => page.getByRole('textbox', { name: 'Quick add event' });
const cell = (page: Page, day: string) => page.locator(`.cell[data-day="${day}"]`);
const column = (page: Page, day: string) => page.locator(`.column[data-day="${day}"]`);
const toast = (page: Page) => page.locator('.toast');
const pill = (page: Page) => page.getByRole('button', { name: 'Open the calendar' });
const hide = (page: Page) => page.getByRole('button', { name: 'Hide' }).click();

async function show(page: Page, view: 'Day' | 'Week' | 'Month') {
  await views(page).getByRole('button', { name: view, exact: true }).click();
  await expect(page.locator(`.${view.toLowerCase()}`)).toBeVisible();
  await settle(page);
}

/** Computed values of the first match, keyed like CSSStyleDeclaration. */
async function styles(page: Page, selector: string, props: string[]) {
  return page
    .locator(selector)
    .first()
    .evaluate((el, names) => {
      const s = getComputedStyle(el);
      return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n)]));
    }, props);
}

async function size(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.width), Math.round(r.height)];
    });
}

/** Runs `fn` with the page's own api object (the same module instance the app uses). */
type NewEvent = { title: string; start: string; end: string; repeat?: { freq: string } };
async function addEvents(page: Page, events: NewEvent[], removed: string[] = []) {
  await page.evaluate(
    async ([list, gone]) => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      for (const e of list) {
        const timed = e.start.includes('T');
        const created = await api.createEvent({
          calendarId: 1,
          allDay: !timed,
          tzStart: timed ? 'UTC' : null,
          ...e,
        });
        for (const day of gone) await api.deleteOccurrence(created.id, day);
      }
    },
    [events, removed] as const,
  );
}

// ---------------------------------------------------------------------------------------------- looks, per theme

const THUMB: Record<string, [string, string]> = {
  glass: ['rgb(255, 255, 255)', 'rgb(21, 24, 58)'],
  white: ['rgb(255, 255, 255)', 'rgb(22, 24, 43)'],
  black: ['rgb(245, 245, 247)', 'rgb(17, 17, 20)'],
  washi: ['rgb(178, 58, 43)', 'rgb(255, 255, 255)'],
};
const EVENT_INK = 'rgb(21, 24, 58)';
const WHITE = 'rgb(255, 255, 255)';
const CLEAR = 'rgba(0, 0, 0, 0)';

for (const theme of THEMES) {
  const ink = (a: number) => `rgba(${INK[theme.id]}, ${a})`;
  const query = `seed=1&theme=${theme.id}`;

  test.describe(`looks ${theme.id}`, () => {
    test('screenshots of Month, Week and Day', async ({ page }) => {
      await open(page, query);
      for (const view of ['Month', 'Week', 'Day'] as const) {
        await show(page, view);
        await page.mouse.move(0, 0);
        await settle(page);
        await page.screenshot({
          path: `test-results/calendar/${theme.id}-${view.toLowerCase()}.png`,
        });
      }
    });

    test('widget has no border; header matches the mockup', async ({ page }) => {
      await open(page, query);
      expect(await styles(page, 'main.widget', ['border-top-width', 'padding-top'])).toEqual({
        'border-top-width': '0px',
        'padding-top': '22px',
      });
      expect(await styles(page, '.head', ['column-gap', 'display'])).toEqual({
        'column-gap': '12px',
        display: 'flex',
      });
      expect(await styles(page, '.greeting', ['font-size', 'color'])).toEqual({
        'font-size': '13px',
        color: ink(0.8),
      });
      await expect(page.locator('.greeting')).toHaveText('Good morning · Today is Mon, Nov 30');
      expect(
        await styles(page, 'h1', ['font-size', 'font-weight', 'letter-spacing', 'color']),
      ).toEqual({
        'font-size': '26px',
        'font-weight': '700',
        'letter-spacing': '-0.6px',
        color: theme.fg,
      });
      const family = (await styles(page, 'h1', ['font-family']))['font-family'];
      expect(family).toMatch(theme.id === 'washi' ? /^"?Noto Serif JP/ : /^"?Inter/);

      for (const name of ['Previous', 'Next', 'Theme', 'Calendars']) {
        const s = `.head button[aria-label="${name}"]`;
        expect(await size(page, s), name).toEqual([36, 36]);
        expect(await styles(page, s, ['border-top-left-radius', 'background-color'])).toEqual({
          'border-top-left-radius': '18px',
          'background-color': ink(0.12),
        });
      }
      expect(
        await styles(page, '.today', [
          'height',
          'padding-left',
          'border-top-left-radius',
          'font-size',
          'font-weight',
          'background-color',
        ]),
      ).toEqual({
        height: '36px',
        'padding-left': '14px',
        'border-top-left-radius': '18px',
        'font-size': '13px',
        'font-weight': '600',
        'background-color': ink(0.12),
      });
    });

    test('segmented control matches the mockup', async ({ page }) => {
      await open(page, query);
      expect(
        await styles(page, '.segmented', [
          'padding-top',
          'padding-left',
          'border-top-left-radius',
          'background-color',
        ]),
      ).toEqual({
        'padding-top': '4px',
        'padding-left': '4px',
        'border-top-left-radius': '22px',
        'background-color': ink(0.12),
      });
      for (let i = 0; i < 3; i++) expect(await size(page, `.seg >> nth=${i}`)).toEqual([72, 36]);
      expect(await size(page, '.thumb')).toEqual([72, 36]);
      const thumb = await styles(page, '.thumb', [
        'background-color',
        'border-top-left-radius',
        'transition-property',
        'transition-duration',
        'transition-timing-function',
        'transform',
      ]);
      expect(thumb).toEqual({
        'background-color': THUMB[theme.id][0],
        'border-top-left-radius': '18px',
        'transition-property': 'transform',
        'transition-duration': '0.55s',
        'transition-timing-function': 'cubic-bezier(0.34, 1.45, 0.5, 1)',
        transform: 'matrix(1, 0, 0, 1, 144, 0)',
      });
      expect(await styles(page, '.seg[aria-pressed="true"]', ['color', 'font-size'])).toEqual({
        color: THUMB[theme.id][1],
        'font-size': '13.5px',
      });
      expect(await styles(page, '.seg[aria-pressed="false"]', ['color', 'font-weight'])).toEqual({
        color: ink(0.88),
        'font-weight': '600',
      });
    });

    test('month cells, chips and today circle match the mockup', async ({ page }) => {
      // Tall rows: the mockup's cell values apply from 95 px up.
      await page.setViewportSize({ width: 1200, height: 900 });
      await open(page, query);
      const weekdays = await styles(page, '.weekdays', [
        'font-size',
        'font-weight',
        'letter-spacing',
        'text-transform',
        'color',
        'column-gap',
        'padding-left',
      ]);
      expect(weekdays).toEqual({
        'font-size': '11px',
        'font-weight': '600',
        'letter-spacing': '0.7px',
        'text-transform': 'uppercase',
        color: ink(0.78),
        'column-gap': '6px',
        'padding-left': '9px',
      });
      expect((await styles(page, '.grid', ['row-gap', 'column-gap']))['row-gap']).toBe('6px');

      const cellProps = [
        'border-top-left-radius',
        'padding-top',
        'padding-left',
        'row-gap',
        'background-color',
        'border-top-color',
        'border-top-width',
        'opacity',
      ];
      const plain = {
        'border-top-left-radius': '14px',
        'padding-top': '6px',
        'padding-left': '6px',
        'row-gap': '2px',
        'background-color': ink(0.07),
        'border-top-color': CLEAR,
        'border-top-width': '1px',
        opacity: '1',
      };
      expect(await styles(page, '.cell[data-day="2026-11-02"]', cellProps)).toEqual(plain);
      expect(await styles(page, '.cell[data-day="2026-11-30"]', cellProps)).toEqual({
        ...plain,
        'background-color': ink(0.17),
        'border-top-color': ink(0.55),
      });
      expect(await styles(page, '.cell[data-day="2026-12-01"]', cellProps)).toEqual({
        ...plain,
        opacity: '0.45',
      });

      const today = '.cell[data-day="2026-11-30"] .number';
      expect(await size(page, today)).toEqual([24, 24]);
      expect(
        await styles(page, today, [
          'background-color',
          'color',
          'border-top-left-radius',
          'font-size',
          'font-weight',
        ]),
      ).toEqual({
        'background-color': theme.accent,
        color: WHITE,
        'border-top-left-radius': '12px',
        'font-size': '12.5px',
        'font-weight': '700',
      });

      const chipProps = [
        'height',
        'border-top-left-radius',
        'font-size',
        'font-weight',
        'color',
        'background-color',
      ];
      // All-day: a solid bar in the calendar colour (Work #6ec1ff) with dark text, no dot.
      expect(await styles(page, '.cell[data-day="2026-11-02"] .chip', chipProps)).toEqual({
        height: '19px',
        'border-top-left-radius': '6px',
        'font-size': '11.5px',
        'font-weight': '600',
        color: EVENT_INK,
        'background-color': 'rgb(110, 193, 255)',
      });
      await expect(cell(page, '2026-11-02').locator('.chip .dot')).toHaveCount(0);
      // Timed: a dot in the calendar colour (Personal #6fe3a0) and the title.
      expect(await styles(page, '.cell[data-day="2026-11-17"] .chip', chipProps)).toEqual({
        height: '19px',
        'border-top-left-radius': '6px',
        'font-size': '11.5px',
        'font-weight': '400',
        color: theme.fg,
        'background-color': CLEAR,
      });
      const dot = '.cell[data-day="2026-11-17"] .chip .dot';
      expect(await size(page, dot)).toEqual([6, 6]);
      expect((await styles(page, dot, ['background-color']))['background-color']).toBe(
        'rgb(111, 227, 160)',
      );
      const add = '.cell[data-day="2026-11-17"] .add';
      expect(await size(page, add)).toEqual([24, 24]);
      expect((await styles(page, add, ['opacity'])).opacity).toBe('0');
      await cell(page, '2026-11-17').hover();
      await settle(page);
      expect((await styles(page, add, ['opacity'])).opacity).toBe('1');
    });

    test('low month rows: whole chips and the count beside the day number', async ({ page }) => {
      await open(page, query);
      const day = cell(page, '2026-11-30');
      // Default size: tighter cell, three whole chips.
      await expect(day.locator('.chip')).toHaveCount(3);
      expect(await size(page, '.cell[data-day="2026-11-30"] .number')).toEqual([20, 20]);
      const rest = day.getByRole('button', { name: /more events?$/ });
      const number = (await day.locator('.number').boundingBox())!;
      const count = (await rest.boundingBox())!;
      expect(count.y).toBeLessThan(number.y + number.height);
      // Minimum size: one whole chip.
      await page.setViewportSize({ width: 980, height: 540 });
      await expect(day.locator('.chip')).toHaveCount(1);
      await expect(rest).toBeVisible();
      const bottom = (await day.boundingBox())!;
      const chip = (await day.locator('.chip').boundingBox())!;
      expect(chip.y + chip.height).toBeLessThanOrEqual(bottom.y + bottom.height);
    });

    test('week columns match the mockup', async ({ page }) => {
      await open(page, query);
      await show(page, 'Week');
      expect((await styles(page, '.week', ['column-gap']))['column-gap']).toBe('8px');
      await expect(page.locator('.column')).toHaveCount(7);
      const props = [
        'border-top-left-radius',
        'padding-top',
        'row-gap',
        'overflow-y',
        'background-color',
        'border-top-color',
      ];
      const plain = {
        'border-top-left-radius': '18px',
        'padding-top': '8px',
        'row-gap': '6px',
        'overflow-y': 'auto',
        'background-color': ink(0.06),
        'border-top-color': CLEAR,
      };
      expect(await styles(page, '.column[data-day="2026-12-01"]', props)).toEqual(plain);
      expect(await styles(page, '.column[data-day="2026-11-30"]', props)).toEqual({
        ...plain,
        'background-color': ink(0.16),
        'border-top-color': ink(0.35),
      });
      const number = '.column[data-day="2026-11-30"] .number';
      expect(await size(page, number)).toEqual([34, 34]);
      expect(await styles(page, number, ['background-color', 'color', 'font-size'])).toEqual({
        'background-color': theme.accent,
        color: WHITE,
        'font-size': '17px',
      });
      expect(
        await styles(page, '.column .weekday', ['font-size', 'text-transform', 'color']),
      ).toEqual({ 'font-size': '11px', 'text-transform': 'uppercase', color: ink(0.78) });

      const card = [
        'border-top-left-radius',
        'padding-top',
        'padding-left',
        'background-color',
        'color',
      ];
      const timed = '.column[data-day="2026-11-30"] .card:not(.bar)';
      expect(await styles(page, timed, card)).toEqual({
        'border-top-left-radius': '12px',
        'padding-top': '8px',
        'padding-left': '10px',
        'background-color': ink(0.12),
        color: theme.fg,
      });
      const bar = '.column[data-day="2026-11-30"] .card.bar';
      expect(await styles(page, bar, card)).toMatchObject({
        'background-color': 'rgb(110, 193, 255)',
        color: EVENT_INK,
      });
      expect((await styles(page, `${timed} .time`, ['font-size']))['font-size']).toBe('11.5px');
      expect(
        await styles(page, `${timed} .name`, ['font-size', 'font-weight', '-webkit-line-clamp']),
      ).toEqual({ 'font-size': '13px', 'font-weight': '600', '-webkit-line-clamp': '2' });
    });

    test('day rows and mini month match the mockup', async ({ page }) => {
      await open(page, query);
      await show(page, 'Day');
      expect((await size(page, '.side'))[0]).toBe(262);
      expect(
        await styles(page, '.side .weekday', ['font-size', 'font-weight', 'letter-spacing']),
      ).toEqual({ 'font-size': '44px', 'font-weight': '700', 'letter-spacing': '-1.6px' });
      expect(await styles(page, '.side .date', ['font-size', 'font-weight', 'color'])).toEqual({
        'font-size': '20px',
        'font-weight': '500',
        color: ink(0.82),
      });
      expect(await styles(page, '.day .divider', ['width', 'background-color'])).toEqual({
        width: '1px',
        'background-color': ink(0.18),
      });

      const mc = (day: string) => `.mc[aria-label^="${day},"]`;
      const today = mc('Mon, Nov 30');
      expect(await size(page, today)).toEqual([34, 34]);
      expect(
        await styles(page, today, ['background-color', 'color', 'border-top-left-radius']),
      ).toEqual({
        'background-color': theme.accent,
        color: WHITE,
        'border-top-left-radius': '17px',
      });
      expect(await size(page, `${today} .has`)).toEqual([4, 4]);
      expect((await styles(page, `${today} .has`, ['background-color']))['background-color']).toBe(
        WHITE,
      );
      expect((await styles(page, `${mc('Tue, Nov 17')} .has`, ['bottom'])).bottom).toBe('3px');
      // No events: no dot. Outside the month: muted.
      await expect(page.locator(`${mc('Thu, Nov 5')} .has`)).toHaveCount(0);
      expect((await styles(page, mc('Tue, Dec 1'), ['color'])).color).toBe(ink(0.5));

      expect(await styles(page, 'h2', ['font-size', 'text-transform', 'color'])).toEqual({
        'font-size': '12px',
        'text-transform': 'uppercase',
        color: ink(0.75),
      });
      expect(
        await styles(page, '.event', [
          'border-top-left-radius',
          'padding-top',
          'padding-left',
          'column-gap',
          'background-color',
        ]),
      ).toEqual({
        'border-top-left-radius': '18px',
        'padding-top': '13px',
        'padding-left': '16px',
        'column-gap': '14px',
        'background-color': ink(0.13),
      });
      expect(await size(page, '.event .dot')).toEqual([10, 10]);
      expect((await size(page, '.event .time'))[0]).toBe(118);
      expect((await styles(page, '.event .name', ['font-size']))['font-size']).toBe('15px');
      expect(
        await styles(page, '.soon', [
          'border-top-left-radius',
          'padding-top',
          'padding-left',
          'background-color',
        ]),
      ).toEqual({
        'border-top-left-radius': '16px',
        'padding-top': '11px',
        'padding-left': '14px',
        'background-color': ink(0.07),
      });
    });

    test('footer matches the mockup', async ({ page }) => {
      await open(page, query);
      expect((await styles(page, '.footer', ['column-gap']))['column-gap']).toBe('10px');
      const input = '.footer input';
      expect((await size(page, input))[1]).toBe(46);
      expect(
        await styles(page, input, [
          'border-top-left-radius',
          'border-top-color',
          'background-color',
          'padding-left',
          'font-size',
          'color',
        ]),
      ).toEqual({
        'border-top-left-radius': '23px',
        'border-top-color': ink(0.28),
        'background-color': ink(0.12),
        'padding-left': '18px',
        'font-size': '14px',
        color: theme.fg,
      });
      await expect(quickInput(page)).toHaveAttribute(
        'placeholder',
        'Quick add…  e.g. Dinner Friday 7pm',
      );
      const props = [
        'height',
        'border-top-left-radius',
        'padding-left',
        'padding-right',
        'font-size',
        'font-weight',
        'background-color',
        'color',
      ];
      const base = {
        height: '46px',
        'border-top-left-radius': '23px',
        'font-size': '14px',
        'font-weight': '600',
      };
      expect(await styles(page, '.footer button >> nth=0', props)).toEqual({
        ...base,
        'padding-left': '20px',
        'padding-right': '20px',
        'background-color': ink(0.16),
        color: theme.fg,
      });
      expect(await styles(page, '.footer button >> nth=1', props)).toEqual({
        ...base,
        'padding-left': '14px',
        'padding-right': '18px',
        'background-color': theme.accent,
        color: WHITE,
      });
    });

    // Small window: near the minimum size (BUILD_V1.md 4.4). The Japanese font is wider than Inter.
    test('at 980x540 nothing overflows the widget and the title is whole', async ({ page }) => {
      await page.setViewportSize({ width: 980, height: 540 });
      await open(page, `${query}&data=recovered&truncated=1`);
      // Long titles: Wednesday in September, and a week across two months.
      for (const day of [NOW, '2026-09-30T08:42:00-04:00']) {
        await page.clock.setFixedTime(day);
        await page.goto(`/?${query}&data=recovered&truncated=1`);
        await page.evaluate(() => document.fonts.ready);
        for (const view of ['Month', 'Week', 'Day'] as const) {
          await show(page, view);
          const text = await title(page).innerText();
          expect(
            await title(page).evaluate((el) => el.scrollWidth - el.clientWidth),
            `${view}: title "${text}" is cut off`,
          ).toBeLessThanOrEqual(0);
          expect(await overflowing(page), `${view} ${day}`).toEqual([]);
        }
      }
    });
  });
}

/** Elements drawn outside the widget's padding box, ignoring what a scrolling or clipping parent hides. */
async function overflowing(page: Page) {
  return page.locator('main.widget').evaluate((widget) => {
    const box = widget.getBoundingClientRect();
    const out: string[] = [];
    for (const el of widget.querySelectorAll<HTMLElement>('*')) {
      // The invisible resize handles sit on the edges on purpose; toasts are outside main.
      if (el.closest('[data-resize]') || el.closest('svg')) continue;
      let r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      for (let p = el.parentElement; p && p !== widget; p = p.parentElement) {
        if (getComputedStyle(p).overflow === 'visible') continue;
        const c = p.getBoundingClientRect();
        r = new DOMRect(
          Math.max(r.left, c.left),
          Math.max(r.top, c.top),
          Math.min(r.right, c.right) - Math.max(r.left, c.left),
          Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top),
        );
      }
      if (r.width <= 0 || r.height <= 0) continue;
      if (
        r.left < box.left - 0.5 ||
        r.top < box.top - 0.5 ||
        r.right > box.right + 0.5 ||
        r.bottom > box.bottom + 0.5
      )
        out.push(`${el.tagName}.${el.className}`);
    }
    if (widget.scrollWidth > widget.clientWidth) out.push('widget scrolls sideways');
    if (widget.scrollHeight > widget.clientHeight) out.push('widget scrolls down');
    return out;
  });
}

// ---------------------------------------------------------------------------------------------- behaviour

test.describe('start and navigation', () => {
  test('starts in Month view on today', async ({ page }) => {
    await open(page);
    await expect(title(page)).toHaveText('November 2026');
    await expect(views(page).getByRole('button', { name: 'Month' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(cell(page, '2026-11-30')).toHaveClass(/selected/);
    await expect(cell(page, '2026-11-30').locator('.number')).toHaveClass(/today/);
    await expect(page.locator('.number.today')).toHaveCount(1);
  });

  test('view switching keeps the selected day; keyboard arrows switch too', async ({ page }) => {
    await open(page);
    await show(page, 'Week');
    await expect(title(page)).toHaveText('Nov 29 – Dec 5');
    await show(page, 'Day');
    await expect(title(page)).toHaveText('Monday, November 30');
    await show(page, 'Month');
    await expect(title(page)).toHaveText('November 2026');
    await views(page).getByRole('button', { name: 'Month' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('div.day')).toBeVisible();
    await expect(views(page).getByRole('button', { name: 'Day' })).toBeFocused();
  });

  test('the view animates in with viewIn and no blur, and not on first load', async ({ page }) => {
    await open(page);
    await expect(page.locator('.view-in')).toHaveCount(0);
    await views(page).getByRole('button', { name: 'Week' }).click();
    const info = await page.locator('.week').evaluate((el) => {
      const a = el.getAnimations()[0] as CSSAnimation;
      return {
        name: a.animationName,
        duration: a.effect!.getTiming().duration,
        props: (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k)),
      };
    });
    expect(info.name).toBe('viewIn');
    expect(info.duration).toBe(450);
    expect(info.props).not.toContain('filter');
    expect(info.props).not.toContain('backdropFilter');
  });

  test('a card that animated in still lifts on hover', async ({ page }) => {
    await open(page);
    await show(page, 'Week');
    const card = column(page, '2026-12-02').locator('.card');
    await card.hover();
    await settle(page);
    expect(await card.evaluate((el) => getComputedStyle(el).transform)).toBe(
      'matrix(1, 0, 0, 1, 0, -2)',
    );
  });

  test('only the first 20 rows of a list stagger in', async ({ page }) => {
    await open(page, '');
    const events = Array.from({ length: 24 }, (_, i) => ({
      title: `n${i}`,
      start: '2026-11-30',
      end: '2026-11-30',
    }));
    await addEvents(page, events);
    await show(page, 'Week');
    await expect(column(page, '2026-11-30').locator('.card')).toHaveCount(24);
    await expect(column(page, '2026-11-30').locator('.row-in')).toHaveCount(20);
    await show(page, 'Day');
    await expect(page.locator('.event.row-in')).toHaveCount(20);
  });

  test('reduced motion: no view animation', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await show(page, 'Week');
    expect((await styles(page, '.week', ['animation-name']))['animation-name']).toBe('none');
  });

  test('prev, next and today in each view, across the year end', async ({ page }) => {
    await open(page);
    const next = page.getByRole('button', { name: 'Next', exact: true });
    const prev = page.getByRole('button', { name: 'Previous', exact: true });
    const today = page.getByRole('button', { name: 'Today', exact: true });

    await next.click();
    await expect(title(page)).toHaveText('December 2026');
    await next.click();
    await expect(title(page)).toHaveText('January 2027');
    await prev.click();
    await expect(title(page)).toHaveText('December 2026');
    await today.click();
    await expect(title(page)).toHaveText('November 2026');
    await expect(cell(page, '2026-11-30')).toHaveClass(/selected/);

    await show(page, 'Week');
    for (let i = 0; i < 4; i++) await next.click();
    await expect(title(page)).toHaveText('Dec 27 – Jan 2');
    await expect(column(page, '2027-01-02')).toBeVisible();
    await today.click();
    await expect(title(page)).toHaveText('Nov 29 – Dec 5');

    await show(page, 'Day');
    await next.click();
    await expect(title(page)).toHaveText('Tuesday, December 1');
    await prev.click();
    await prev.click();
    await expect(title(page)).toHaveText('Sunday, November 29');
    await today.click();
    await expect(title(page)).toHaveText('Monday, November 30');
  });

  test('a month step from the 31st does not skip February', async ({ page }) => {
    await open(page, 'seed=1', '2027-01-31T08:42:00-05:00');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(title(page)).toHaveText('February 2027');
  });

  test('days step one at a time over both DST changes', async ({ page }) => {
    for (const [now, titles] of [
      ['2027-03-13T23:30:00-05:00', ['Saturday, March 13', 'Sunday, March 14', 'Monday, March 15']],
      [
        '2026-10-31T23:30:00-04:00',
        ['Saturday, October 31', 'Sunday, November 1', 'Monday, November 2'],
      ],
    ] as const) {
      await open(page, 'seed=1', now);
      await show(page, 'Day');
      await expect(title(page)).toHaveText(titles[0]);
      for (const t of titles.slice(1)) {
        await page.getByRole('button', { name: 'Next', exact: true }).click();
        await expect(title(page)).toHaveText(t);
      }
    }
  });

  test('at midnight on New Year the selection follows today', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-31T23:59:00-05:00') });
    await open(page, 'seed=1', null);
    await show(page, 'Day');
    await expect(title(page)).toHaveText('Thursday, December 31');
    await page.clock.fastForward('02:00');
    await expect(title(page)).toHaveText('Friday, January 1');
    await expect(page.locator('.greeting')).toContainText('Today is Fri, Jan 1');
  });

  test('a month day number opens that day', async ({ page }) => {
    await open(page);
    await cell(page, '2026-11-17').locator('.number').click();
    await expect(title(page)).toHaveText('Tuesday, November 17');
    await expect(page.locator('div.day')).toBeVisible();
    await expect(page.locator('.event')).toContainText(['Coffee with a friend']);
  });

  test('a week header opens that day', async ({ page }) => {
    await open(page);
    await show(page, 'Week');
    await page.getByRole('button', { name: 'Open Fri, Dec 4' }).click();
    await expect(title(page)).toHaveText('Friday, December 4');
    await expect(page.locator('.event')).toContainText(['Family dinner']);
  });

  test('the mini month selects a day and stays in Day view', async ({ page }) => {
    await open(page);
    await show(page, 'Day');
    await page.getByRole('button', { name: /^Tue, Dec 1,/ }).click();
    await expect(title(page)).toHaveText('Tuesday, December 1');
    await expect(page.locator('h2').first()).toHaveText('Tue, Dec 1 · 1 event');
  });
});

test.describe('events in the views', () => {
  test('multi-day and all-day labels in Week and Day', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Previous', exact: true }).waitFor();
    await show(page, 'Week');
    await page.getByRole('button', { name: 'Previous', exact: true }).click();
    const review = (day: string) => column(page, day).locator('.card', { hasText: 'Quarterly' });
    await expect(review('2026-11-24').locator('.time')).toHaveText('9:00 AM →');
    await expect(review('2026-11-25').locator('.time')).toHaveText('All day');
    await expect(review('2026-11-26').locator('.time')).toHaveText('→ 3:00 PM');
    await expect(review('2026-11-27')).toHaveCount(0);

    await page.getByRole('button', { name: 'Previous', exact: true }).click();
    await page.getByRole('button', { name: 'Previous', exact: true }).click();
    for (const [day, n] of [
      ['2026-11-09', 1],
      ['2026-11-10', 2],
      ['2026-11-11', 3],
    ] as const)
      await expect(
        column(page, day).locator('.card', { hasText: 'New project' }).locator('.time'),
      ).toHaveText(`Day ${n} of 3`);
  });

  test('a timed event over midnight shows on both days', async ({ page }) => {
    await open(page);
    await show(page, 'Day');
    const train = page.locator('.event', { hasText: 'Night train' });
    await expect(train.locator('.time')).toHaveText('10:00 PM →');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(train.locator('.time')).toHaveText('→ 6:30 AM');
  });

  test('a repeating event shows the icon; a deleted occurrence stays gone', async ({ page }) => {
    await open(page, '');
    await addEvents(
      page,
      [
        {
          title: 'Gym',
          start: '2026-11-30T07:00',
          end: '2026-11-30T08:00',
          repeat: { freq: 'weekly' },
        },
      ],
      ['2026-12-07'],
    );
    await show(page, 'Day');
    await expect(page.locator('.event').getByRole('img', { name: 'Repeats' })).toBeVisible();
    await expect(page.locator('.soon .when').first()).toHaveText('Mon, Dec 14');
    await show(page, 'Week');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(column(page, '2026-12-07')).toBeVisible();
    await expect(page.locator('.card')).toHaveCount(0);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(column(page, '2026-12-14').locator('.card')).toContainText('Gym');
  });

  test('empty states: day, coming up, week, month and pill', async ({ page }) => {
    await open(page, '');
    await expect(page.locator('.chip, .more')).toHaveCount(0);
    await show(page, 'Week');
    await expect(page.locator('.column')).toHaveCount(7);
    await expect(page.locator('.card')).toHaveCount(0);
    await show(page, 'Day');
    await expect(page.locator('h2').first()).toHaveText('Today · 0 events');
    await expect(page.getByText('Nothing scheduled. Add something below.')).toBeVisible();
    await expect(page.getByText('Nothing else on the calendar yet.')).toBeVisible();
    expect(await styles(page, '.empty', ['border-top-style', 'border-top-left-radius'])).toEqual({
      'border-top-style': 'dashed',
      'border-top-left-radius': '18px',
    });
    await hide(page);
    await expect(pill(page)).toContainText('Nothing scheduled today');
    await expect(pill(page)).toContainText('Today · 0 events');
  });
});

test.describe('later steps', () => {
  // Step 7 replaced "Coming in a later step" for these two buttons: each now opens its popover (popovers.spec.ts
  // tests them in depth). The old toast must not come back.
  test('Theme and Calendars open their popovers', async ({ page }) => {
    await open(page);
    for (const name of ['Theme', 'Calendars']) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible();
      await expect(toast(page)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name, exact: true })).toHaveCount(0);
    }
  });
});

test.describe('opening the editor', () => {
  async function opens(page: Page, heading: string, click: () => Promise<void>) {
    await click();
    const dialog = page.getByRole('dialog', { name: heading });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
  }

  /** A click on an event opens its summary card (step 6); Edit opens the editor. */
  async function edit(page: Page, event: Locator) {
    await event.click();
    await page.getByRole('button', { name: 'Edit event', exact: true }).click();
  }

  test('New event, day + buttons and event clicks', async ({ page }) => {
    await open(page);
    await opens(page, 'New event', () =>
      page.getByRole('button', { name: 'New event', exact: true }).click(),
    );
    await cell(page, '2026-11-17').hover();
    await opens(page, 'New event', () =>
      page.getByRole('button', { name: 'New event on Tue, Nov 17' }).click(),
    );
    await opens(page, 'Edit event', () => edit(page, cell(page, '2026-11-17').locator('.chip')));
    await expect(title(page)).toHaveText('November 2026');

    await show(page, 'Week');
    await column(page, '2026-12-02').hover();
    await opens(page, 'New event', () =>
      page.getByRole('button', { name: 'New event on Wed, Dec 2' }).click(),
    );
    await opens(page, 'Edit event', () => edit(page, column(page, '2026-12-02').locator('.card')));

    await show(page, 'Day');
    await opens(page, 'Edit event', () => edit(page, page.locator('.event').first()));
    await opens(page, 'Edit event', () => edit(page, page.locator('.soon').first()));
    await expect(title(page)).toHaveText('Monday, November 30');
  });
});

test.describe('quick add', () => {
  test('parses, confirms, shows the event on its day and clears the input', async ({ page }) => {
    await open(page);
    await quickInput(page).fill('Dinner Friday 7pm');
    await quickInput(page).press('Enter');
    await expect(toast(page)).toHaveText('Added "Dinner" · Fri, Dec 4 at 7:00 PM');
    await expect(quickInput(page)).toHaveValue('');
    // The selection moves to the new event's day, so Month shows December.
    await expect(title(page)).toHaveText('December 2026');
    await expect(cell(page, '2026-12-04')).toHaveClass(/selected/);
    await show(page, 'Day');
    const row = page.locator('.event', { hasText: 'Dinner' }).filter({ hasText: '7:00 PM' });
    await expect(row.filter({ hasText: 'Personal' }).locator('.time')).toHaveText(
      '7:00 PM – 8:00 PM',
    );
  });

  test('the Add button; no date word means the selected day; no time means all-day', async ({
    page,
  }) => {
    await open(page, '');
    await show(page, 'Day');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await quickInput(page).fill('Water plants');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(toast(page)).toHaveText('Added "Water plants" · Tue, Dec 1');
    await expect(page.locator('.event .time')).toHaveText(['All day']);
  });

  test('a blank line does nothing', async ({ page }) => {
    await open(page, '');
    await quickInput(page).fill('   ');
    await quickInput(page).press('Enter');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await show(page, 'Day');
    await expect(toast(page)).toHaveCount(0);
    await expect(page.locator('.event')).toHaveCount(0);
  });

  test('pressing Enter twice adds one event', async ({ page }) => {
    await open(page, '');
    await quickInput(page).fill('Once today');
    await quickInput(page).press('Enter');
    await quickInput(page).press('Enter');
    await expect(toast(page)).toBeVisible();
    await show(page, 'Day');
    await expect(page.locator('.event')).toHaveCount(1);
  });

  test('over the clock changes: a time that is skipped or repeated', async ({ page }) => {
    for (const [now, text, label] of [
      ['2027-03-14T00:10:00-05:00', 'Call 2:30am', '3:30 AM – 4:30 AM'],
      ['2026-11-01T00:10:00-04:00', 'Call 1:30am', '1:30 AM – 2:30 AM'],
    ]) {
      await open(page, '', now);
      await show(page, 'Day');
      await quickInput(page).fill(text);
      await quickInput(page).press('Enter');
      await expect(page.locator('.event .time')).toHaveText([label]);
    }
  });

  test('a failure keeps the typed text and says why', async ({ page }) => {
    await open(page, '');
    await page.evaluate(async () => {
      const path = '/src/lib/api.ts';
      const { api } = await import(/* @vite-ignore */ path);
      api.createEvent = async () => {
        throw { kind: 'database', message: 'The disk is full.' };
      };
    });
    await quickInput(page).fill('Dinner Friday 7pm');
    await quickInput(page).press('Enter');
    await expect(toast(page)).toHaveText('Could not add the event. The disk is full.');
    await expect(quickInput(page)).toHaveValue('Dinner Friday 7pm');
    await expect(title(page)).toHaveText('November 2026');
  });
});

test.describe('pill round trip', () => {
  test('keeps view, selection, scroll and typed text', async ({ page }) => {
    await open(page);
    await addEvents(
      page,
      Array.from({ length: 20 }, (_, i) => ({
        title: `Filler ${i}`,
        start: '2026-12-01',
        end: '2026-12-01',
      })),
    );
    await show(page, 'Day');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.locator('h2').first()).toHaveText('Tue, Dec 1 · 21 events');
    await quickInput(page).fill('half typed');
    const list = page.locator('.list');
    await list.evaluate((el) => (el.scrollTop = 250));
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(250);

    await hide(page);
    // The pill shows today, not the selected day.
    await expect(pill(page)).toContainText('Today · 4 events');
    await expect(pill(page)).toContainText('NOV');
    await pill(page).click();

    await expect(title(page)).toHaveText('Tuesday, December 1');
    await expect(quickInput(page)).toHaveValue('half typed');
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(250);
    await expect(page.locator('.view-in')).toHaveCount(0);
  });

  test('keeps the scroll of a week column', async ({ page }) => {
    await open(page);
    await addEvents(
      page,
      Array.from({ length: 20 }, (_, i) => ({
        title: `Filler ${i}`,
        start: '2026-12-01',
        end: '2026-12-01',
      })),
    );
    await show(page, 'Week');
    const busy = column(page, '2026-12-01');
    await expect(busy.locator('.card')).toHaveCount(21);
    await busy.evaluate((el) => (el.scrollTop = 300));
    await expect.poll(() => busy.evaluate((el) => el.scrollTop)).toBe(300);
    await hide(page);
    await pill(page).click();
    await expect.poll(() => busy.evaluate((el) => el.scrollTop)).toBe(300);
  });
});

test.describe('data notices', () => {
  const message =
    'The calendar file was damaged, so the backup from Sun, Nov 29, 2026 at 6:30 PM was restored. ' +
    'Changes made after that time may be missing. ' +
    "The old file was kept as calendar.db.damaged-20261130-084200 in the app's data folder.";

  test('the recovery strip can be dismissed and stays dismissed', async ({ page }) => {
    await open(page, 'seed=1&data=recovered');
    const strip = page.getByRole('status').filter({ hasText: 'The calendar file was' });
    await expect(strip).toContainText(message);
    await strip.getByRole('button', { name: 'Dismiss' }).click();
    await expect(strip).toHaveCount(0);
    await show(page, 'Week');
    await hide(page);
    await pill(page).click();
    await expect(page.locator('.week')).toBeVisible();
    await expect(strip).toHaveCount(0);
  });

  test('the recovery strip wraps and is never cut at the minimum size', async ({ page }) => {
    await page.setViewportSize({ width: 980, height: 540 });
    await open(page, 'seed=1&data=recovered');
    const text = page.locator('.strip span');
    await expect(text).toHaveText(message);
    const fit = await text.evaluate((el) => {
      const strip = el.parentElement!;
      const inside = el.getBoundingClientRect().bottom <= strip.getBoundingClientRect().bottom;
      return [el.scrollWidth <= el.clientWidth, strip.scrollHeight <= strip.clientHeight, inside];
    });
    expect(fit).toEqual([true, true, true]);
  });

  for (const [data, words] of [
    ['newer', 'saved by a newer version'],
    ['failed', 'could not be read'],
  ]) {
    test(`${data}: a panel replaces the views and quick add is disabled`, async ({ page }) => {
      await open(page, `seed=1&data=${data}`);
      await expect(page.getByRole('alert')).toContainText('The calendar was not opened');
      await expect(page.getByRole('alert')).toContainText(words);
      await expect(quickInput(page)).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
      await expect(page.locator('.cell')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'New event', exact: true })).toBeDisabled();
      await views(page).getByRole('button', { name: 'Week' }).click();
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(toast(page)).toHaveCount(0);
      await hide(page);
      await expect(pill(page)).toContainText('Calendar not opened');
    });
  }

  test('the truncated notice shows in every view', async ({ page }) => {
    await open(page, 'seed=1&truncated=1');
    const strip = page.getByRole('status').filter({ hasText: 'Too many events to show' });
    for (const view of ['Month', 'Week', 'Day'] as const) {
      await show(page, view);
      await expect(strip).toHaveText(
        'Too many events to show. Some are hidden, the most recently added first.',
      );
    }
  });

  test('no notices on a healthy start', async ({ page }) => {
    await open(page);
    await expect(page.locator('.strip')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

test.describe('focus rings in scrolling lists', () => {
  /** Focuses with the keyboard, then measures how far the ring reaches past the scrolling box. */
  async function clipped(page: Page, item: string, box: string) {
    const target = item.includes('nth=') ? page.locator(item) : page.locator(item).first();
    await target.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab'); // keyboard focus => :focus-visible
    await expect(target).toBeFocused();
    await settle(page);
    return target.evaluate((el, selector) => {
      const s = getComputedStyle(el);
      const reach = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth);
      const r = el.getBoundingClientRect();
      const b = el.closest(selector)!.getBoundingClientRect();
      const past = Math.max(
        b.left - (r.left - reach),
        r.right + reach - b.right,
        b.top - (r.top - reach),
        r.bottom + reach - b.bottom,
      );
      return { style: s.outlineStyle, past: Math.max(0, Math.round(past)) };
    }, box);
  }
  const whole = { style: 'solid', past: 0 };

  test('Day view event and Coming up rows', async ({ page }) => {
    await open(page);
    await show(page, 'Day');
    expect(await clipped(page, '.event', '.list')).toEqual(whole);
    expect(await clipped(page, '.soon', '.list')).toEqual(whole);
    await page.screenshot({ path: 'test-results/calendar/focus-day-row.png' });
  });

  test('Week cards, also at the bottom of a scrolled column', async ({ page }) => {
    await page.setViewportSize({ width: 980, height: 540 });
    await open(page);
    await show(page, 'Week');
    const day = '.column[data-day="2026-11-30"]';
    expect(await clipped(page, `${day} .card`, '.column')).toEqual(whole);
    expect(await clipped(page, `${day} .card >> nth=-1`, '.column')).toEqual(whole);
  });
});

test('no native select, date or time inputs in any view', async ({ page }) => {
  await open(page);
  for (const view of ['Month', 'Week', 'Day'] as const) {
    await show(page, view);
    await expect(
      page.locator('select, input[type="date"], input[type="time"], input[type="datetime-local"]'),
    ).toHaveCount(0);
  }
});
