import { expect, type Page } from '@playwright/test';

export const THEMES = [
  { id: 'glass', label: 'Glass', fg: 'rgb(255, 255, 255)', accent: 'rgb(11, 111, 232)' },
  { id: 'white', label: 'White', fg: 'rgb(22, 24, 43)', accent: 'rgb(11, 111, 232)' },
  { id: 'black', label: 'Black', fg: 'rgb(245, 245, 247)', accent: 'rgb(11, 111, 232)' },
  { id: 'washi', label: 'Japanese', fg: 'rgb(43, 35, 28)', accent: 'rgb(178, 58, 43)' },
] as const;

/** The --ink channels of each theme, as they appear in computed rgba() values. */
export const INK: Record<string, string> = {
  glass: '255, 255, 255',
  white: '22, 24, 40',
  black: '255, 255, 255',
  washi: '43, 35, 28',
};

export async function openGallery(page: Page, theme: (typeof THEMES)[number]) {
  await page.goto('/#gallery');
  await page.getByRole('button', { name: theme.label, exact: true }).click();
  await expect(page.getByTestId(`sheet-${theme.id}`)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

/** Wait for running CSS animations and transitions (theme switch, pop-in) to finish. */
export async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  );
}

/** Computed style of the first element matching `selector` inside the sheet. */
export async function css(page: Page, selector: string, props: string[]) {
  return page
    .locator(selector)
    .first()
    .evaluate((el, names) => {
      const s = getComputedStyle(el);
      return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n)]));
    }, props);
}
