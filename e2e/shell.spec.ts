import { expect, test } from '@playwright/test';
import { THEMES } from './helpers';

// The shell in a browser (the page talks to an in-memory stand-in for the Rust core). The native window,
// tray, autostart and so on are covered by Rust tests and the scripts in scripts/devtools/.

test('widget: columns, Hide collapses to the pill, a click on the pill opens the widget again', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByLabel('Tasks', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Calendar', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Hide' }).click();
  const pill = page.getByRole('button', { name: 'Open the calendar' });
  await expect(pill).toBeVisible();
  await expect(page.getByLabel('Tasks', { exact: true })).toBeHidden();
  await pill.click();
  await expect(page.getByLabel('Tasks', { exact: true })).toBeVisible();
});

test('the page has no native select, date or time inputs', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Tasks', { exact: true })).toBeVisible();
  expect(await page.locator('select, input[type="date"], input[type="time"]').count()).toBe(0);
});

test('eight invisible resize handles: 10 px edges and 22 px corners', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Tasks', { exact: true })).toBeVisible();
  const sizes = await page.locator('[data-resize]').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const bg = getComputedStyle(el).backgroundColor;
      return {
        dir: el.getAttribute('data-resize'),
        w: Math.round(r.width),
        h: Math.round(r.height),
        bg,
      };
    }),
  );
  expect(sizes).toHaveLength(8);
  for (const s of sizes) {
    expect(s.bg, `${s.dir} must be invisible`).toBe('rgba(0, 0, 0, 0)');
    if (/^(North|South)$/.test(s.dir!)) expect(s.h).toBe(10);
    else if (/^(East|West)$/.test(s.dir!)) expect(s.w).toBe(10);
    else expect([s.w, s.h]).toEqual([22, 22]);
  }
});

for (const theme of THEMES) {
  test.describe(`theme ${theme.id}`, () => {
    test('no border and no inner highlight on the panel, native 8 px radius', async ({ page }) => {
      await page.goto(`/?theme=${theme.id}&glass=on`);
      await expect(page.getByLabel('Tasks', { exact: true })).toBeVisible();
      const s = await page.locator('main.widget').evaluate((el) => {
        const c = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          widths: [c.borderTopWidth, c.borderRightWidth, c.borderBottomWidth, c.borderLeftWidth],
          outline: c.outlineStyle,
          shadow: c.boxShadow,
          radius: c.borderTopLeftRadius,
          rect: [r.x, r.y, r.width, r.height],
          viewport: [innerWidth, innerHeight],
        };
      });
      expect(s.widths).toEqual(['0px', '0px', '0px', '0px']);
      expect(s.outline).toBe('none');
      expect(s.shadow).toBe('none');
      expect(s.radius).toBe('8px');
      // The panel fills the window edge to edge: nothing is inset.
      expect(s.rect).toEqual([0, 0, s.viewport[0], s.viewport[1]]);
    });

    test('glass on keeps the translucent tint, glass off draws the opaque tint', async ({
      page,
    }) => {
      const alpha = async (glass: string) => {
        await page.goto(`/?theme=${theme.id}&glass=${glass}`);
        await expect(page.getByLabel('Tasks', { exact: true })).toBeVisible();
        return page
          .locator('main.widget')
          .evaluate(
            (el) =>
              getComputedStyle(el).backgroundColor + '|' + getComputedStyle(el).backgroundImage,
          );
      };
      const on = await alpha('on');
      const off = await alpha('off');
      expect(off).not.toBe(on);
      const opaque: Record<string, RegExp> = {
        glass: /rgba\(30, 34, 66, 0\.96\)/,
        white: /rgba\(255, 255, 255, 0\.96\)/,
        black: /rgba\(14, 14, 17, 0\.97\)/,
        washi: /rgba\(242, 234, 219, 0\.98\)/,
      };
      expect(off).toMatch(opaque[theme.id]);
    });

    test('the pill has no border either, and the same radius', async ({ page }) => {
      await page.goto(`/?theme=${theme.id}&state=pill`);
      const pill = page.getByRole('button', { name: 'Open the calendar' });
      await expect(pill).toBeVisible();
      const s = await pill.evaluate((el) => {
        const c = getComputedStyle(el);
        return {
          widths: [c.borderTopWidth, c.borderRightWidth, c.borderBottomWidth, c.borderLeftWidth],
          shadow: c.boxShadow,
          radius: c.borderTopLeftRadius,
        };
      });
      expect(s.widths).toEqual(['0px', '0px', '0px', '0px']);
      expect(s.shadow).toBe('none');
      expect(s.radius).toBe('8px');
    });
  });
}
