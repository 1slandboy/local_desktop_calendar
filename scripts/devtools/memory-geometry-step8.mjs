// Where the step 8 controls are, in CSS px of a 1200x660 widget, for memory-step8.ps1 (real mouse clicks). Measured on
// the browser mock in a headless browser (no window), written to devtools-out/memory-geometry-step8.json.
// Adapted from memory-geometry-step7.mjs. The editor is [data-note="editor"], the Hide button has the accessible name
// "Hide", and the neutral blur point is the centre of the month view's weekday row (plain text, aria-hidden, no handler,
// not part of a drag header), so a click there only moves the focus away from the editor.
//   node scripts/devtools/memory-geometry-step8.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 1433, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 660 } });
  await page.clock.setFixedTime(new Date());
  await page.goto('http://localhost:1433/?seed=1');
  await page.locator('h1').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const centre = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const button = async (name) =>
    centre(await page.getByRole('button', { name, exact: true }).boundingBox());
  const month = await button('Month');
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  const hide = await button('Hide');
  const editorBox = await page.locator('[data-note="editor"]').boundingBox();
  // A point inside the editor, a little below its top, in the left third (where text starts).
  const editor = {
    x: editorBox.x + editorBox.width / 2,
    y: editorBox.y + Math.min(40, editorBox.height / 3),
  };
  const weekdays = await page.locator('.weekdays').boundingBox();
  const blur = centre(weekdays);
  // The pill is 360 x 64 CSS px (PILL_SIZE); a click anywhere in it that is not a drag opens the widget.
  const pill = { x: 180, y: 32 };
  const check = { editorBox, weekdays };
  mkdirSync('devtools-out', { recursive: true });
  writeFileSync(
    'devtools-out/memory-geometry-step8.json',
    JSON.stringify({ month, hide, editor, blur, pill, check }, null, 1),
  );
  console.log('geometry written');
} finally {
  await browser.close();
  await server.close();
}
