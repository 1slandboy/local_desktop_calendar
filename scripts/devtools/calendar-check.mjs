// The calendar in the real app (the scripts' test build, `pnpm build:testdev`): quick add through the core, the pill
// round trip, a restart, and the messages for a damaged and a newer database. Everything happens in a fresh temporary
// data folder. No screenshots.
//   node scripts/devtools/calendar-check.mjs
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, failureCount, freshDir, launch, sleep, until } from './harness.mjs';

const dataDir = freshDir('data');

async function start() {
  const app = await launch({ dataDir });
  await app.connect();
  await until(() => app.status().visible);
  await app.page.waitForSelector('h1, [role="alert"]');
  await sleep(2500);
  return app;
}

const text = (app, selector) =>
  app.page
    .locator(selector)
    .first()
    .innerText()
    .catch(() => '');
const pressed = (app) => text(app, '.seg[aria-pressed="true"]');
const button = (app, name) => app.page.getByRole('button', { name, exact: true });

let app = await start();
try {
  await app.page.getByRole('textbox', { name: 'Quick add event' }).fill('Sample dinner 11pm');
  await button(app, 'Add').click();
  await sleep(1000);
  check(
    'quick add: toast',
    (await text(app, '.toast')).includes('Added "Sample dinner"'),
    await text(app, '.toast'),
  );
  check(
    'quick add: chip in Month',
    (await app.page.locator('.chip', { hasText: 'Sample dinner' }).count()) > 0,
  );

  await button(app, 'Week').click();
  await button(app, 'Next').click();
  const weekTitle = await text(app, 'h1');
  await button(app, 'Hide').click();
  await sleep(2000);
  const pill = app.page.getByRole('button', { name: 'Open the calendar' });
  const pillText = await pill.innerText();
  check(
    'pill: shows today’s event',
    pillText.includes('Sample dinner') && pillText.includes('1 event'),
    pillText.replaceAll('\n', ' | '),
  );
  await pill.click();
  await sleep(2000);
  check(
    'pill round trip keeps view and week',
    (await pressed(app)) === 'Week' && (await text(app, 'h1')) === weekTitle,
  );
} finally {
  await app.stop();
}

app = await start();
try {
  check('restart: view is remembered', (await pressed(app)) === 'Week', await pressed(app));
  await button(app, 'Month').click();
  await sleep(800);
  check(
    'restart: starts on today',
    (await text(app, 'h1')) === todayTitle(),
    await text(app, 'h1'),
  );
  check(
    'restart: the event is still there',
    (await app.page.locator('.chip', { hasText: 'Sample dinner' }).count()) > 0,
  );
} finally {
  await app.stop();
}

// Damaged: the daily backup of the first runs exists; overwrite the database with rubbish.
writeFileSync(resolve(dataDir, 'calendar.db'), Buffer.alloc(8192, 0x5a));
app = await start();
try {
  const strip = await text(app, '.notices, [role="status"]');
  check(
    'damaged database: message',
    /the backup from .+ at \d{1,2}:\d{2} [AP]M was restored\. Changes made after that time may be missing/.test(
      strip,
    ),
    strip.replaceAll('\n', ' '),
  );
  // The daily backup is written at the first start of the day, before this script added anything, so the event is
  // not in it: what matters is that the app works again.
  await app.page.getByRole('textbox', { name: 'Quick add event' }).fill('Sample lunch 1pm');
  await button(app, 'Add').click();
  await sleep(1000);
  check(
    'damaged database: the restored calendar takes new events',
    (await app.page.locator('.chip', { hasText: 'Sample lunch' }).count()) > 0,
  );
} finally {
  await app.stop();
}

// Newer: a database from a later version of the app.
execFileSync('python', [
  '-I',
  '-c',
  'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("PRAGMA user_version=99"); c.commit(); c.close()',
  resolve(dataDir, 'calendar.db'),
]);
app = await start();
try {
  const panel = await text(app, '[role="alert"]');
  check('newer database: panel', /newer/i.test(panel), panel.replaceAll('\n', ' '));
  check('newer database: quick add disabled', await button(app, 'Add').isDisabled());
  check('newer database: New event disabled', await button(app, 'New event').isDisabled());
} finally {
  await app.stop();
}

console.log(failureCount() ? `${failureCount()} FAILED` : 'all passed');
process.exitCode = failureCount() ? 1 : 0;

function todayTitle() {
  return new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}
