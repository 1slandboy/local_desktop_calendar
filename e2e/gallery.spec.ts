import { expect, test } from '@playwright/test';
import { INK, THEMES, css, openGallery, settle } from './helpers';

// Browser-page screenshots only; they land in the git-ignored test-results/ folder.
const shot = (name: string) => ({ path: `test-results/gallery/${name}.png` });

test.describe('gallery loads without network fonts', () => {
  test('no request leaves localhost and the bundled fonts load', async ({ page }) => {
    const external: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (!['localhost', '127.0.0.1'].includes(u.hostname) && u.protocol.startsWith('http')) {
        external.push(r.url());
      }
    });
    await openGallery(page, THEMES[0]);
    expect(await page.evaluate(() => document.fonts.check('600 16px Inter'))).toBe(true);
    await openGallery(page, THEMES[3]);
    expect(await page.evaluate(() => document.fonts.check('600 16px "Noto Serif JP"'))).toBe(true);
    expect(external).toEqual([]);
  });
});

for (const theme of THEMES) {
  test.describe(`theme ${theme.id}`, () => {
    test.beforeEach(async ({ page }) => openGallery(page, theme));

    test('screenshots: gallery and every open state', async ({ page }) => {
      const sheet = page.getByTestId(`sheet-${theme.id}`);
      await page.screenshot(shot(`${theme.id}-01-gallery`));

      await page.getByRole('combobox', { name: 'Calendar', exact: true }).click();
      await expect(page.getByRole('listbox')).toBeVisible();
      await page.screenshot(shot(`${theme.id}-02-dropdown`));
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Start date' }).click();
      await expect(page.getByRole('dialog', { name: 'Choose a date' })).toBeVisible();
      await page.screenshot(shot(`${theme.id}-03-datepicker`));
      await page.keyboard.press('Escape');

      await page.getByRole('combobox', { name: 'End time' }).click();
      await expect(page.getByRole('option', { name: '10:00 AM (1 hr)' })).toBeVisible();
      await page.screenshot(shot(`${theme.id}-04-timelist`));
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Popover', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'My calendars' })).toBeVisible();
      await page.screenshot(shot(`${theme.id}-05-popover`));
      await page.keyboard.press('Escape');

      await page.getByTestId('toast-button').click();
      await expect(page.getByRole('status')).toHaveCount(1);
      await settle(page);
      await page.screenshot(shot(`${theme.id}-06-toast`));

      await page.getByRole('button', { name: 'Dialog', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'New event' })).toBeVisible();
      await settle(page);
      await page.screenshot(shot(`${theme.id}-07-dialog`));
      await page.getByRole('combobox', { name: 'Calendar in dialog' }).click();
      await page.screenshot(shot(`${theme.id}-08-dialog-dropdown`));
      await expect(sheet).toBeVisible();
    });

    test('menus float above a dialog and never resize it; Esc closes the menu first', async ({
      page,
    }) => {
      await page.getByRole('button', { name: 'Dialog', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'New event' });
      await expect(dialog).toBeVisible();
      await settle(page);
      const before = await dialog.boundingBox();
      const scrollBefore = await dialog.evaluate((d) => [d.scrollHeight, d.clientHeight]);

      await page.getByRole('combobox', { name: 'Calendar in dialog' }).click();
      const menu = page.getByRole('listbox');
      await expect(menu).toBeVisible();
      expect(await dialog.boundingBox()).toEqual(before);
      expect(await dialog.evaluate((d) => [d.scrollHeight, d.clientHeight])).toEqual(scrollBefore);
      // The menu is drawn in the floating layer, not inside the dialog.
      expect(await menu.evaluate((m) => !!m.closest('[role="dialog"][aria-modal]'))).toBe(false);

      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });

    test('menus close on outside click and when something scrolls', async ({ page }) => {
      const trigger = page.getByRole('combobox', { name: 'Calendar', exact: true });
      await trigger.click();
      await expect(page.getByRole('listbox')).toBeVisible();
      await page.mouse.click(5, 5);
      await expect(page.getByRole('listbox')).toBeHidden();

      await trigger.click();
      await expect(page.getByRole('listbox')).toBeVisible();
      await page.evaluate(() =>
        document.querySelector('[data-testid="scroller"]')?.dispatchEvent(new Event('scroll')),
      );
      await expect(page.getByRole('listbox')).toBeHidden();
    });

    test('computed styles match BUILD_V1.md section 4', async ({ page }) => {
      const sheet = `[data-testid="sheet-${theme.id}"]`;

      // Tokens and fonts
      const title = await css(page, `${sheet} .title`, [
        'color',
        'font-size',
        'font-weight',
        'font-family',
      ]);
      expect(title.color).toBe(theme.fg);
      expect(title['font-size']).toBe('26px');
      expect(title['font-weight']).toBe('700');
      expect(title['font-family']).toContain(theme.id === 'washi' ? 'Noto Serif JP' : 'Inter');
      if (theme.id === 'washi') expect(title['font-family']).toContain('Yu Mincho');
      else expect(title['font-family']).toContain('Malgun Gothic');

      // Icon button 36x36, radius 18
      const ib = await css(page, `${sheet} button[aria-label="Previous"]`, [
        'width',
        'height',
        'border-top-left-radius',
      ]);
      expect(ib).toEqual({ width: '36px', height: '36px', 'border-top-left-radius': '18px' });

      // Primary and danger buttons: white text on accent / red
      const primary = await css(page, `${sheet} .btn.primary.md`, [
        'background-color',
        'color',
        'height',
        'border-top-left-radius',
        'font-weight',
        'padding-left',
      ]);
      expect(primary['background-color']).toBe(theme.accent);
      expect(primary.color).toBe('rgb(255, 255, 255)');
      expect(primary.height).toBe('40px');
      expect(primary['font-weight']).toBe('700'); // mockup: editor Save is 700, padding 0 22
      expect(primary['padding-left']).toBe('22px');
      expect(primary['font-weight']).toBe('700'); // mockup: editor Save is 700, padding 0 22
      expect(primary['padding-left']).toBe('22px');
      expect(primary['border-top-left-radius']).toBe('20px');
      const danger = await css(page, `${sheet} .btn.danger`, ['background-color', 'color']);
      expect(danger).toEqual({
        'background-color': 'rgb(214, 58, 64)',
        color: 'rgb(255, 255, 255)',
      });

      // Inputs: 40 (quick add 46), radius 10 (23), 1px border
      const input = await css(page, `${sheet} input[aria-label="Title"]`, [
        'height',
        'border-top-left-radius',
        'border-top-width',
      ]);
      expect(input).toEqual({
        height: '40px',
        'border-top-left-radius': '10px',
        'border-top-width': '1px',
      });
      const quick = await css(page, `${sheet} input[aria-label="Quick add"]`, [
        'height',
        'border-top-left-radius',
      ]);
      expect(quick).toEqual({ height: '46px', 'border-top-left-radius': '23px' });
      const ta = await css(page, `${sheet} textarea`, ['resize']);
      expect(ta.resize).toBe('none');

      // Checkbox 18x18 radius 5, accent when checked
      const ck = await css(page, `${sheet} input[aria-label="Checked"]`, [
        'width',
        'height',
        'border-top-left-radius',
        'background-color',
      ]);
      expect(ck).toEqual({
        width: '18px',
        height: '18px',
        'border-top-left-radius': '5px',
        'background-color': theme.accent,
      });

      // Segmented control: track padding 4 radius 22, buttons 72x36
      const track = await css(page, `${sheet} .segmented`, [
        'padding-top',
        'border-top-left-radius',
      ]);
      expect(track).toEqual({ 'padding-top': '4px', 'border-top-left-radius': '22px' });
      const seg = await css(page, `${sheet} .seg`, ['width', 'height']);
      expect(seg).toEqual({ width: '72px', height: '36px' });
      const thumb = await css(page, `${sheet} .thumb`, [
        'transition-duration',
        'transition-property',
      ]);
      expect(thumb['transition-property']).toBe('transform');
      expect(thumb['transition-duration']).toBe('0.55s');

      // Mockup: unselected segment text is 88 % ink at 13.5 px.
      const off = await css(page, `${sheet} .seg[aria-pressed="false"]`, ['font-size', 'color']);
      expect(off['font-size']).toBe('13.5px');
      expect(off.color).toBe(`rgba(${INK[theme.id]}, 0.88)`);

      // Mockup: editor Cancel is a lighter secondary (bg .1, padding 0 16); footer Add is .16.
      const cancel = await css(page, `${sheet} .btn.secondary.md`, [
        'background-color',
        'padding-left',
      ]);
      expect(cancel).toEqual({
        'background-color': `rgba(${INK[theme.id]}, 0.1)`,
        'padding-left': '16px',
      });
      const add = await css(page, `${sheet} .btn.secondary.lg`, ['background-color']);
      expect(add['background-color']).toBe(`rgba(${INK[theme.id]}, 0.16)`);
      // A leading icon (New event) reduces the left padding: padding 0 18px 0 14px.
      const newEvent = await css(page, `${sheet} .btn.primary.lg`, [
        'padding-left',
        'padding-right',
      ]);
      expect(newEvent).toEqual({ 'padding-left': '14px', 'padding-right': '18px' });

      // Mockup: textarea line-height 1.45.
      const lh = await css(page, `${sheet} textarea`, ['line-height']);
      expect(lh['line-height']).toBe('20.3px');

      // Drop-down trigger looks like an input
      const trig = await css(page, `${sheet} [role="combobox"]`, [
        'height',
        'border-top-left-radius',
      ]);
      expect(trig).toEqual({ height: '40px', 'border-top-left-radius': '10px' });

      // Scrollbars: 10 px, no arrow buttons
      const bar = await page.locator(`${sheet} [data-testid="scroller"]`).evaluate((el) => ({
        width: getComputedStyle(el, '::-webkit-scrollbar').width,
        button: getComputedStyle(el, '::-webkit-scrollbar-button').display,
      }));
      expect(bar).toEqual({ width: '10px', button: 'none' });

      // Floating menu: radius 12, padding 6, option rows 34 px, max height 260
      await page.getByRole('combobox', { name: 'Calendar', exact: true }).click();
      const menu = await css(page, '[role="listbox"]', [
        'border-top-left-radius',
        'padding-top',
        'max-height',
        'z-index',
      ]);
      expect(menu['border-top-left-radius']).toBe('12px');
      // Mockup: menus use ink .22 in every theme (the .28 washi border is only on the widget).
      expect((await css(page, '[role="listbox"]', ['border-top-color']))['border-top-color']).toBe(
        `rgba(${INK[theme.id]}, 0.22)`,
      );
      expect(menu['padding-top']).toBe('6px');
      expect(menu['max-height']).toBe('260px');
      const row = await css(page, '[role="option"]', ['min-height', 'border-top-left-radius']);
      expect(row).toEqual({ 'min-height': '34px', 'border-top-left-radius': '8px' });
      await page.keyboard.press('Escape');

      // Date picker: 280 px panel, 34 px round day buttons
      await page.getByRole('button', { name: 'Start date' }).click();
      const dp = page.getByRole('dialog', { name: 'Choose a date' });
      expect((await dp.boundingBox())?.width).toBe(280);
      const day = await css(page, '[aria-label="Mon, Nov 30, 2026"]', [
        'width',
        'height',
        'border-top-left-radius',
        'background-color',
        'color',
      ]);
      expect(day).toEqual({
        width: '34px',
        height: '34px',
        'border-top-left-radius': '17px',
        'background-color': theme.accent,
        color: 'rgb(255, 255, 255)',
      });
      const outside = await css(page, '.day.outside', ['opacity']);
      expect(outside.opacity).toBe('0.4');
      await page.keyboard.press('Escape');
    });

    test('the 96-row time list is capped at 260 px, scrolls, and stays inside the window', async ({
      page,
    }) => {
      await page.getByRole('combobox', { name: 'End time' }).click();
      const menu = page.getByRole('listbox');
      await expect(menu).toBeVisible();
      const box = (await menu.boundingBox())!;
      expect(box.height).toBeLessThanOrEqual(260);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(900);
      const scrolls = await menu.evaluate((m) => m.scrollHeight > m.clientHeight);
      expect(scrolls).toBe(true);
      // The selected time (10:00 AM, 1 hr) is scrolled into view when the list opens.
      await expect(page.getByRole('option', { name: '10:00 AM (1 hr)' })).toBeInViewport();
    });

    test('trigger icons match the mockup: clock for time, calendar for date, chevron for lists', async ({
      page,
    }) => {
      const icon = (loc: ReturnType<typeof page.locator>) =>
        loc.locator('svg').last().getAttribute('data-icon');
      expect(await icon(page.getByRole('combobox', { name: 'Start time' }))).toBe('clock');
      expect(await icon(page.getByRole('button', { name: 'Start date' }))).toBe('calendar');
      expect(await icon(page.getByRole('combobox', { name: 'Calendar', exact: true }))).toBe(
        'chevron-down',
      );
      // Mockup: trigger icons are 15 px at 0.75 opacity.
      const t = page.getByRole('combobox', { name: 'Start time' }).locator('svg').last();
      expect(
        await t.evaluate((el) => [
          el.getAttribute('width'),
          getComputedStyle(el.parentElement!).opacity,
        ]),
      ).toEqual(['15', '0.75']);
    });

    test('keyboard: arrows move through the time list and Enter picks', async ({ page }) => {
      const trigger = page.getByRole('combobox', { name: 'Start time' });
      await trigger.focus();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByRole('listbox')).toBeVisible();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(trigger).toContainText('9:15 AM');
      await expect(page.getByRole('listbox')).toBeHidden();
    });
  });
}

test('compare mode shows all four themes side by side', async ({ page }) => {
  await page.goto('/#gallery');
  await page.getByTestId('compare').check();
  for (const t of THEMES) await expect(page.getByTestId(`sheet-${t.id}`)).toBeVisible();
  await page.screenshot(shot('compare-all'));
});
