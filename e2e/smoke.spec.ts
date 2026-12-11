import { expect, test } from '@playwright/test';

test('placeholder panel is visible', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Step 0 placeholder window')).toBeVisible();
});

test('placeholder panel fills the window and is centred', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 660 });
  await page.goto('/');
  await expect(page.getByText('Step 0 placeholder window')).toBeVisible();
  const app = await page.locator('#app').boundingBox();
  expect(app?.height).toBe(660);
  const panel = (await page.locator('.panel').boundingBox())!;
  expect(Math.abs(panel.y + panel.height / 2 - 330)).toBeLessThan(2);
  expect(Math.abs(panel.x + panel.width / 2 - 600)).toBeLessThan(2);
});
