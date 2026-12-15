// Letters that hang below the line (g, y, p, j, Q) must never be cut off. Text that sits in a box with `overflow:
// hidden` (the month title, the greeting, chips, rows) is clipped when the font's line is taller than the box: the
// Japanese serif font is taller than Inter, so a title in a fixed 32 px line lost the foot of its "g" (step 7).
// The check measures the text's own box (a Range over the text) against the box that clips it.
import { expect, test, type Page } from '@playwright/test';
import { THEMES } from './helpers';

/** Elements whose text is taller than the box that clips it (multi-line clamps are skipped: the hidden lines count). */
const clipped = () => {
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
    const s = getComputedStyle(el);
    if (s.overflowY === 'visible' && s.overflowX === 'visible') continue;
    if (s.visibility === 'hidden' || s.display === 'none') continue;
    if (s.getPropertyValue('-webkit-line-clamp') !== 'none') continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      const over = Math.max(box.top - text.top, text.bottom - box.bottom);
      if (over > 0.5)
        out.push(
          `${el.tagName}.${el.className} "${node.textContent.trim().slice(0, 24)}": box ${box.height.toFixed(1)} px, text ${text.height.toFixed(1)} px`,
        );
    }
  }
  return out;
};

const MONTHS = [
  ['January', '2027-01-14T08:42:00'], // J, y
  ['July', '2027-07-14T08:42:00'], // J, y
  ['August', '2027-08-18T08:42:00'], // g
] as const;
const SIZES = [
  [1200, 660],
  [980, 540],
] as const;

async function open(page: Page, theme: string, now: string, w: number, h: number) {
  await page.setViewportSize({ width: w, height: h });
  await page.clock.setFixedTime(new Date(now));
  await page.goto(`/?seed=1&theme=${theme}`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
}

test('the check itself finds text that is taller than its box', async ({ page }) => {
  await open(page, 'washi', MONTHS[2][1], 1200, 660);
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.textContent = 'Agjpy';
    el.style.cssText =
      'position:fixed;left:0;top:0;font-size:26px;line-height:10px;overflow:hidden';
    document.body.append(el);
  });
  expect(await page.evaluate(clipped)).toHaveLength(1);
});

for (const theme of THEMES)
  for (const [w, h] of SIZES)
    for (const [month, now] of MONTHS)
      test(`nothing is clipped: ${theme.id}, ${w}x${h}, ${month}`, async ({ page }) => {
        await open(page, theme.id, now, w, h);
        // The header, to look at (git-ignored folder).
        if (month === 'August' && w === 1200)
          await page.screenshot({
            path: `test-results/descenders/${theme.id}-august.png`,
            clip: { x: 0, y: 14, width: 540, height: 90 },
          });
        for (const view of ['Month', 'Week', 'Day']) {
          await page.getByRole('button', { name: view, exact: true }).click();
          await page.waitForTimeout(300);
          expect(await page.evaluate(clipped), `${view} view`).toEqual([]);
        }
      });

// The shortened title ("Aug 2027", with a smaller font when even that does not fit) is drawn in a narrow window
// (the real minimum is 980 px, where the Day title already shortens to "Wed, Aug 18"); it must not be clipped either.
for (const theme of THEMES)
  test(`the shortened month title is not clipped: ${theme.id}`, async ({ page }) => {
    await open(page, theme.id, MONTHS[2][1], 880, 540);
    await page.getByRole('button', { name: 'Month', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Aug 2027');
    expect(await page.evaluate(clipped)).toEqual([]);
  });
