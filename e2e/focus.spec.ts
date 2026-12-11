import { expect, test, type Page } from '@playwright/test';
import { INK, THEMES, openGallery, settle } from './helpers';

// BUILD_V1.md 4.2 / mockup lines 36-37: inputs have `outline:none`; on focus only the field's own
// single border changes to rgba(var(--ink),.6) and its background to rgba(var(--ink),.14).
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

    test('drop-down and date/time triggers use the same single-border focus', async ({ page }) => {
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
            outline: c.outlineStyle,
            shadow: c.boxShadow,
          };
        });
        expect(s).toEqual({
          border: `rgba(${ink}, 0.6)`,
          bg: `rgba(${ink}, 0.14)`,
          outline: 'none',
          shadow: 'none',
        });
      }
    });
  });
}
