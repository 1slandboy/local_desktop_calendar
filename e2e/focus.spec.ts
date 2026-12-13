import { expect, test, type Locator, type Page } from '@playwright/test';
import { INK, THEMES, openGallery, settle } from './helpers';

// BUILD_V1.md 4.2 / mockup lines 36-37: inputs have `outline:none`; on focus only the field's own
// single border changes to rgba(var(--ink),.6) and its background to rgba(var(--ink),.14).
// The drop-down, date and time triggers are buttons: they brighten the same way and also show the 4.2
// keyboard ring (2px solid rgba(var(--ink),.75), offset 2) on keyboard focus, never from a mouse click.
// Screenshots (browser page only) go to the git-ignored focus-shots/ folder.
const PREFIX = process.env.FOCUS_SHOT_PREFIX ?? 'after';

async function snapshot(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        borderColor: s.borderTopColor,
        borderWidth: s.borderTopWidth,
        background: s.backgroundColor,
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
        outlineOffset: s.outlineOffset,
        boxShadow: s.boxShadow,
        size: [Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100],
      };
    });
}

for (const theme of THEMES) {
  test.describe(`focus ${theme.id}`, () => {
    test.beforeEach(async ({ page }) => openGallery(page, theme));

    test('screenshots', async ({ page }) => {
      const dir = `focus-shots/${PREFIX}-${theme.id}`;
      await page.getByRole('textbox', { name: 'Title', exact: true }).click();
      await settle(page);
      await page.getByTestId('inputs').screenshot({ path: `${dir}-input.png` });
      await page.getByRole('textbox', { name: 'Title', exact: true }).blur();
      await page.getByRole('combobox', { name: 'Calendar', exact: true }).focus();
      await page.keyboard.press('Shift+Tab'); // then Tab, so :focus-visible matches
      await page.keyboard.press('Tab');
      await settle(page);
      await page.getByTestId('dropdowns').screenshot({ path: `${dir}-trigger.png` });
    });

    const fields: { name: string; selector: string; rest: [string, string] }[] = [
      { name: 'Input', selector: 'input[aria-label="Title"]', rest: ['0.25', '0.1'] },
      { name: 'Quick add', selector: 'input[aria-label="Quick add"]', rest: ['0.28', '0.12'] },
      { name: 'Textarea', selector: 'textarea', rest: ['0.25', '0.1'] },
    ];
    for (const f of fields) {
      test(`${f.name}: focus changes only the field's own border and background`, async ({
        page,
      }) => {
        const ink = INK[theme.id];
        const loc = page.locator(`[data-testid="sheet-${theme.id}"] ${f.selector}`);
        const before = await snapshot(page, `[data-testid="sheet-${theme.id}"] ${f.selector}`);
        expect(before.borderColor).toBe(`rgba(${ink}, ${f.rest[0]})`);
        expect(before.background).toBe(`rgba(${ink}, ${f.rest[1]})`);

        // Mouse focus and keyboard focus must look the same: single border, no ring.
        for (const how of ['click', 'keyboard'] as const) {
          if (how === 'click') await loc.click();
          else {
            await page.keyboard.press('Escape');
            await loc.evaluate((el) => (el as HTMLElement).blur());
            await page.keyboard.press('Tab');
            await loc.focus();
          }
          await settle(page);
          const after = await snapshot(page, `[data-testid="sheet-${theme.id}"] ${f.selector}`);
          expect(after.borderColor, `${how} border`).toBe(`rgba(${ink}, 0.6)`);
          expect(after.background, `${how} background`).toBe(`rgba(${ink}, 0.14)`);
          expect(after.borderWidth).toBe('1px');
          expect(after.outlineStyle, `${how} outline`).toBe('none');
          expect(after.boxShadow, `${how} box-shadow`).toBe('none');
          expect(after.size, 'no layout shift').toEqual(before.size);
        }
      });
    }

    test('drop-down and date/time triggers show the keyboard ring and the brighter border', async ({
      page,
    }) => {
      const ink = INK[theme.id];
      const triggers = [
        page.getByRole('combobox', { name: 'Calendar', exact: true }),
        page.getByRole('button', { name: 'Start date' }),
        page.getByRole('combobox', { name: 'Start time' }),
      ];
      for (const t of triggers) {
        await t.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab'); // keyboard focus => :focus-visible
        await settle(page);
        const s = await t.evaluate((el) => {
          const c = getComputedStyle(el);
          return {
            border: c.borderTopColor,
            bg: c.backgroundColor,
            outline: `${c.outlineWidth} ${c.outlineStyle} ${c.outlineColor}`,
            offset: c.outlineOffset,
            shadow: c.boxShadow,
          };
        });
        expect(s).toEqual({
          border: `rgba(${ink}, 0.6)`,
          bg: `rgba(${ink}, 0.14)`,
          outline: `2px solid rgba(${ink}, 0.75)`,
          offset: '2px',
          shadow: 'none',
        });
      }
    });
  });
}

const ring = (t: Locator) => t.evaluate((el) => getComputedStyle(el).outlineStyle);

test.describe('drop-down and date/time triggers with the mouse', () => {
  test.beforeEach(async ({ page }) => openGallery(page, THEMES[0]));

  /** The open-state look stays; no ring while open, after a pick, or after closing by a second click. */
  async function mouseRound(page: Page, trigger: Locator, choice: Locator) {
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await settle(page);
    await expect(trigger).toHaveCSS('border-top-color', `rgba(${INK.glass}, 0.6)`);
    expect(await ring(trigger), 'open').toBe('none');
    await choice.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
    expect(await ring(trigger), 'after a pick').toBe('none');
    await trigger.click();
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(await ring(trigger), 'closed again').toBe('none');
  }

  const calendar = (page: Page) => page.getByRole('combobox', { name: 'Calendar', exact: true });
  const date = (page: Page) => page.getByRole('button', { name: 'Start date' });
  const time = (page: Page) => page.getByRole('combobox', { name: 'Start time' });

  test('drop-down: no ring', async ({ page }) => {
    await mouseRound(page, calendar(page), page.getByRole('option').nth(1));
  });
  test('date: no ring', async ({ page }) => {
    const day = page
      .getByRole('dialog', { name: 'Choose a date' })
      .getByRole('button', { name: /15, \d{4}$/ });
    await mouseRound(page, date(page), day);
  });
  test('time: no ring', async ({ page }) => {
    await mouseRound(page, time(page), page.getByRole('option', { selected: true }));
  });

  test('opened by keyboard, picked with the mouse: no ring', async ({ page }) => {
    const t = calendar(page);
    await t.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('option').nth(1).click();
    await expect(t).toBeFocused();
    expect(await ring(t)).toBe('none');
  });

  test('opened and picked by keyboard: the ring is there, also while the list is open', async ({
    page,
  }) => {
    const t = calendar(page);
    await t.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(t).toHaveAttribute('aria-expanded', 'true');
    expect(await ring(t), 'open').toBe('solid');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(t).toHaveAttribute('aria-expanded', 'false');
    expect(await ring(t), 'after the pick').toBe('solid');
  });
});

// The dialog panel scrolls, so a ring past its edge would be cut off.
for (const [width, height] of [
  [1200, 660],
  [980, 540],
]) {
  test(`no trigger ring is clipped in the event editor at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.getByRole('button', { name: 'New event', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New event' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Add notification' }).click();
    await dialog.getByRole('combobox', { name: 'Repeat', exact: true }).click();
    await page.getByRole('option', { name: 'Custom…', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Repeat ends' }).click();
    await page.getByRole('option', { name: 'On date', exact: true }).click();
    await settle(page);
    const triggers = await dialog.locator('.trigger').count();
    expect(triggers).toBeGreaterThanOrEqual(11);

    // Walk the whole dialog with the keyboard, forwards and back, so it scrolls as a person's would.
    for (const key of ['Tab', 'Shift+Tab']) {
      await dialog.getByRole('textbox', { name: 'Title' }).focus();
      // Marked on the element: two notification rows share one label.
      await dialog
        .locator('.trigger')
        .evaluateAll((els) => els.forEach((el) => el.removeAttribute('data-seen')));
      let seen = 0;
      for (let i = 0; i < 60 && seen < triggers; i++) {
        await page.keyboard.press(key);
        const found = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement;
          if (!el.classList.contains('trigger')) return null;
          const s = getComputedStyle(el);
          const reach = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth);
          const r = el.getBoundingClientRect();
          let past = 0;
          for (let a = el.parentElement; a; a = a.parentElement) {
            const c = getComputedStyle(a);
            if (c.overflowX === 'visible' && c.overflowY === 'visible') continue;
            const b = a.getBoundingClientRect();
            past = Math.max(
              past,
              b.left + a.clientLeft - (r.left - reach),
              r.right + reach - (b.left + a.clientLeft + a.clientWidth),
              b.top + a.clientTop - (r.top - reach),
              r.bottom + reach - (b.top + a.clientTop + a.clientHeight),
            );
          }
          const first = !el.hasAttribute('data-seen');
          el.setAttribute('data-seen', '');
          return { name: el.getAttribute('aria-label')!, style: s.outlineStyle, past, first };
        });
        if (!found) continue;
        if (found.first) seen++;
        expect(found.style, `${key} ${found.name}`).toBe('solid');
        expect(found.past, `${key} ${found.name} clipped by px`).toBeLessThanOrEqual(0.5);
      }
      expect(seen, `${key}: every trigger reached`).toBe(triggers);
    }
  });
}
