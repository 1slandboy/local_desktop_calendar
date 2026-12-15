// Where the step 7 controls are, in CSS px of a 1200x660 widget, for memory-step7.ps1 (real mouse clicks). Measured on
// the browser mock in a headless browser (no window), written to devtools-out/memory-geometry-step7.json.
//   node scripts/devtools/memory-geometry-step7.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 1432, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 660 } });
  await page.clock.setFixedTime(new Date());
  await page.goto('http://localhost:1432/?seed=1');
  await page.locator('h1').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const centre = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const button = async (name) =>
    centre(await page.getByRole('button', { name, exact: true }).boundingBox());
  const month = await button('Month');
  const theme = await button('Theme');
  const calendars = await button('Calendars');
  await page.getByRole('button', { name: 'Calendars', exact: true }).click();
  const bell = centre(
    await page
      .getByRole('button', { name: /^Default notifications for/ })
      .first()
      .boundingBox(),
  );
  await page
    .getByRole('button', { name: /^Default notifications for/ })
    .first()
    .click();
  const back = await button('Back to calendars');
  mkdirSync('devtools-out', { recursive: true });
  writeFileSync(
    'devtools-out/memory-geometry-step7.json',
    JSON.stringify({ month, theme, calendars, bell, back }, null, 1),
  );
  console.log('geometry written');
} finally {
  await browser.close();
  await server.close();
}
