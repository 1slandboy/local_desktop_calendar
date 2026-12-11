import { expect, test } from '@playwright/test';

test('placeholder panel is visible', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Step 0 placeholder window')).toBeVisible();
});
