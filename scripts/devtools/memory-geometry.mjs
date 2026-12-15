// Where the controls memory-phase1.ps1 clicks are, in CSS px of a 1200x660 widget. Measured on the browser mock in a
// headless browser (no window, no accessibility), written to devtools-out/memory-geometry.json.
//   node scripts/devtools/memory-geometry.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 1431, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 660 } });
  const now = new Date();
  await page.clock.setFixedTime(now);
  // Seeded mock events sit around November 2026: chips are needed only to read their offset inside a cell.
  await page.goto('http://localhost:1431/?seed=1');
  await page.locator('h1').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const centre = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const button = async (name) =>
    centre(await page.getByRole('button', { name, exact: true }).boundingBox());
  const month = await button('Month');
  const newEvent = await button('New event');
  const cells = {};
  for (const cell of await page.locator('.cell').all()) {
    cells[await cell.getAttribute('data-day')] = await cell.boundingBox();
  }
  // Chip offset: from the first cell that has one (go back a month if this one has none).
  let chip = page.locator('.cell .chip').first();
  for (let i = 0; i < 3 && !(await chip.count()); i++) {
    await page.getByRole('button', { name: 'Previous', exact: true }).click();
    chip = page.locator('.cell .chip').first();
  }
  const chipBox = await chip.boundingBox();
  const cellBox = await chip.locator('xpath=..').boundingBox();
  mkdirSync('devtools-out', { recursive: true });
  writeFileSync(
    'devtools-out/memory-geometry.json',
    JSON.stringify(
      { month, newEvent, cells, chipY: chipBox.y - cellBox.y + chipBox.height / 2 },
      null,
      1,
    ),
  );
  console.log(`geometry written: ${Object.keys(cells).length} cells`);
} finally {
  await browser.close();
  await server.close();
}
