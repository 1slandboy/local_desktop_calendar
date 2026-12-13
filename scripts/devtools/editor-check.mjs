// The event editor in the real app (the scripts' test build, `pnpm build:testdev`), driven through the UI: files,
// duplicate, the series warning, delete to the trash, "In your time", the core's validation, discard, and how long
// opening and closing the editor takes. Everything happens in a fresh temporary data folder with fictional files made
// here. The Windows file dialog is never opened: the page's `pick_attachments` call is redirected to the test build's
// `test_pick_attachments` before "Attach files" is clicked, and the script stops if that redirect does not hold.
// No screenshots; nothing is deleted by the script (the scratch folders stay under devtools-out/).
//   node scripts/devtools/editor-check.mjs [--rounds 10]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check, failureCount, freshDir, launch, sleep, until } from './harness.mjs';

const args = process.argv.slice(2);
const ROUNDS = Number(args.includes('--rounds') ? args[args.indexOf('--rounds') + 1] : 10);

const pad = (n) => String(n).padStart(2, '0');
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const now = new Date();
const monthKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
// Fixed days of this month, so that the next day is always on screen too.
const DAY = `${monthKey}-10`;
const NEXT = `${monthKey}-11`;

const dataDir = freshDir('data');
const fileDir = freshDir('editor-files');
const FILES = {
  'Sample agenda.txt': 'Fictional agenda for the editor check.\n',
  'Sample plan.txt': 'Fictional floor plan for the editor check.\n',
};
const PATHS = Object.entries(FILES).map(([name, text]) => {
  const path = join(fileDir, name);
  writeFileSync(path, text);
  return path;
});

/** Every file under <data>/<folder>/<sub>/ as { sub, name, text }. */
function filesIn(folder) {
  const root = resolve(dataDir, folder);
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((sub) =>
    readdirSync(join(root, sub)).map((name) => ({
      sub,
      name,
      text: readFileSync(join(root, sub, name), 'utf8'),
    })),
  );
}
const live = (id) => filesIn('attachments').filter((f) => f.sub === String(id));
const trashed = () => filesIn('attachments-trash');
/** "Sample agenda.txt" from the stored "<16 hex>-Sample agenda.txt". */
const original = (stored) => stored.replace(/^[0-9a-f]{16}-/, '');
const intact = (list) => list.every((f) => FILES[original(f.name)] === f.text);
const names = (list) => list.map((f) => original(f.name)).sort();

const app = await launch({ dataDir });
let page;

const dialog = () => page.getByRole('dialog', { name: /^(New|Edit) event$/ });
const button = (name) => dialog().getByRole('button', { name, exact: true });
const combo = (name) => dialog().getByRole('combobox', { name, exact: true });
const textbox = (name) => dialog().getByRole('textbox', { name, exact: true });
const bar = () => dialog().getByRole('group', { name: 'Confirm' });
const cell = (day) => page.locator(`.cell[data-day="${day}"]`);
const chip = (day, title) =>
  cell(day).locator('.chip').filter({ hasText: title }).filter({ hasNotText: '(copy)' }).first();
const text = (locator) =>
  locator
    .first()
    .innerText({ timeout: 4000 })
    .catch(() => '');
const open = () => dialog().count();
const closed = () => until(async () => (await open()) === 0);

async function press(locator) {
  await locator.scrollIntoViewIfNeeded();
  await sleep(150);
  await locator.click();
}
async function choose(label, option) {
  await press(combo(label));
  await page.getByRole('option', { name: option, exact: true }).click();
}
async function pickDate(label, date) {
  await press(button(label));
  const picker = page.getByRole('dialog', { name: 'Choose a date' });
  const name = `${WEEKDAY[date.getDay()]}, ${MONTH[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
  const target = picker.getByRole('button', { name, exact: true });
  for (let i = 0; i < 24 && (await target.count()) === 0; i++)
    await picker.getByRole('button', { name: 'Next month' }).click();
  await target.click();
}
/** The + button of the fixed day. */
async function newEvent(title) {
  const day = new Date(now.getFullYear(), now.getMonth(), 10);
  await cell(DAY).hover();
  await page
    .getByRole('button', {
      name: `New event on ${WEEKDAY[day.getDay()]}, ${MONTH[day.getMonth()]} 10`,
      exact: true,
    })
    .click();
  await dialog().waitFor();
  await sleep(400);
  if (title) await textbox('Title').fill(title);
}
/** An event's summary card, and in it the Edit button. */
const editButton = () => page.getByRole('button', { name: 'Edit event', exact: true });
async function editFrom(event) {
  await event.click();
  await editButton().click();
  await dialog().waitFor();
}
async function openChip(day, title) {
  await editFrom(chip(day, title));
  await sleep(400);
}
async function save() {
  await press(button('Save'));
  const ok = await closed();
  await sleep(600);
  return ok;
}
async function attach() {
  await press(button('Attach files'));
  await until(async () => (await button(`Remove attachment ${Object.keys(FILES)[1]}`).count()) > 0);
}
async function events() {
  const list = await app.invoke('list_occurrences', { from: DAY, to: NEXT });
  const out = [];
  for (const id of [...new Set(list.occurrences.map((o) => o.eventId))])
    out.push(await app.invoke('get_event', { id }));
  return out;
}
const byTitle = async (title) => (await events()).find((e) => e.title === title);

/** The wall time `hour`:00 of `date` in `zone`, as an instant (Intl knows the DST rules). */
function instant(date, hour, zone) {
  const wall = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), hour);
  const offset = (t) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
        .formatToParts(new Date(t))
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t;
  };
  return new Date(wall - offset(wall - offset(wall)));
}
function yourTime(date, zone, system) {
  const part = (hour) => {
    const t = instant(date, hour, zone);
    const fmt = (o) => new Intl.DateTimeFormat('en-US', { timeZone: system, ...o }).format(t);
    return {
      day: fmt({ weekday: 'short', month: 'short', day: 'numeric' }),
      time: fmt({ hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' '),
    };
  };
  const [a, b] = [part(9), part(10)];
  return `In your time: ${a.day} ${a.time} – ${a.day === b.day ? '' : `${b.day} `}${b.time}`;
}

/** Click to the first painted frame with the dialog (the editor, or `what`) there (or gone). */
const timed = (selector, wantOpen, dialogSelector = '[role="dialog"][aria-modal="true"]') =>
  page.evaluate(
    async ([what, want, shown]) => {
      const target = what.startsWith('.')
        ? document.querySelector(what)
        : [...document.querySelectorAll('button')].find(
            (b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === what,
          );
      if (!target) throw new Error(`no button ${what}`);
      const there = () => !!document.querySelector(shown) === want;
      let observer;
      const changed = new Promise((done, fail) => {
        observer = new MutationObserver(() => there() && done());
        observer.observe(document.body, { subtree: true, childList: true });
        setTimeout(() => fail(new Error('the editor did not open or close')), 5000);
      });
      const start = performance.now();
      target.click();
      await changed;
      observer.disconnect();
      return new Promise((r) =>
        requestAnimationFrame(() => setTimeout(() => r(performance.now() - start), 0)),
      );
    },
    [selector, wantOpen, dialogSelector],
  );

async function timing(label) {
  for (const [what, selector] of [
    ['New event', 'New event'],
    ['stored event', `.cell[data-day="${DAY}"] .chip`],
  ]) {
    const opening = [];
    const closing = [];
    const card = [];
    for (let i = 0; i < ROUNDS; i++) {
      await sleep(500);
      // A stored event is reached through its summary card (step 6): that is timed on its own.
      const stored = what === 'stored event';
      if (stored) {
        card.push(await timed(selector, true, '.summary'));
        await sleep(500);
      }
      opening.push(await timed(stored ? 'Edit event' : selector, true));
      await sleep(500);
      closing.push(await timed('Close', false));
    }
    for (const [kind, list] of [
      ['open', opening],
      ['close', closing],
      ...(card.length ? [['card for', card]] : []),
    ]) {
      const s = [...list].sort((a, b) => a - b);
      const median = Math.round(s[Math.floor(s.length / 2)]);
      const worst = Math.round(s.at(-1));
      check(
        `timing (${label}): ${kind} ${what} within 100 ms`,
        worst <= 100,
        `median ${median} / worst ${worst} ms over ${ROUNDS}`,
      );
    }
  }
}

try {
  await app.connect();
  page = app.page;
  await until(() => app.status().visible);
  await page.waitForSelector('.cell');
  await sleep(2000);
  page.setDefaultTimeout(8000);

  // ---- never the real file dialog
  // `__TAURI_INTERNALS__.invoke` cannot be replaced, so the redirect is one level down: the IPC is a `fetch` to the
  // command's URL. A harmless command proves that commands really go through the wrapped `fetch` before anything is
  // clicked, and the wrapper never lets a redirected call reject (Tauri would then resend the original by another way).
  const redirected = await page.evaluate(async (paths) => {
    const real = window.fetch.bind(window);
    const seen = [];
    window.fetch = async (url, options) => {
      const command = decodeURIComponent(String(url).split('/').pop());
      seen.push(command);
      if (command !== 'pick_attachments') return real(url, options);
      try {
        return await real(String(url).replace(/pick_attachments$/, 'test_pick_attachments'), {
          ...options,
          body: JSON.stringify({ paths }),
        });
      } catch (e) {
        return new Response(JSON.stringify({ kind: 'internal', message: String(e) }), {
          headers: { 'Content-Type': 'application/json', 'Tauri-Response': 'error' },
        });
      }
    };
    await window.__TAURI_INTERNALS__.invoke('data_status');
    return seen.includes('data_status');
  }, PATHS);
  check('"Attach files" is redirected to the test hook (no file dialog)', redirected);
  if (!redirected) throw new Error('cannot redirect pick_attachments; not clicking Attach files');

  // ---- create with two files
  await newEvent('Sample single');
  await attach();
  check('create: saved and closed', await save());
  let single = await byTitle('Sample single');
  check('create: the event is stored with two attachments', single?.attachments.length === 2);
  const firstFiles = live(single.id);
  check(
    'create: both files are copied under attachments/<id>/',
    firstFiles.length === 2 && intact(firstFiles),
    firstFiles.map((f) => f.name).join(', '),
  );
  check(
    'create: the sources are untouched',
    PATHS.every((p) => existsSync(p)),
  );

  // ---- edit and remove one file
  await openChip(DAY, 'Sample single');
  await textbox('Location').fill('Sample room');
  await press(button('Remove attachment Sample plan.txt'));
  check('edit: saved', await save());
  single = await byTitle('Sample single');
  check(
    'edit: the change is stored',
    single.location === 'Sample room' && single.attachments.length === 1,
  );
  check('remove: one file stays', names(live(single.id)).join() === 'Sample agenda.txt');
  check(
    'remove: the removed file is in attachments-trash/',
    names(trashed()).join() === 'Sample plan.txt' && intact(trashed()),
    names(trashed()).join(', '),
  );

  // ---- duplicate
  await openChip(DAY, 'Sample single');
  await press(button('Duplicate'));
  await sleep(400);
  check('duplicate: title', (await textbox('Title').inputValue()) === 'Sample single (copy)');
  check('duplicate: saved', await save());
  const copy = await byTitle('Sample single (copy)');
  const copyFiles = copy ? live(copy.id) : [];
  check(
    'duplicate: the copy has its own copy of the file',
    !!copy &&
      copy.id !== single.id &&
      copyFiles.length === 1 &&
      intact(copyFiles) &&
      copyFiles[0].name !== live(single.id)[0]?.name &&
      live(single.id).length === 1,
    `${copyFiles.map((f) => f.name)} / ${live(single.id).map((f) => f.name)}`,
  );

  // ---- a repeating event: delete this one, then change the start
  await newEvent('Sample series');
  await choose('Repeat', 'Daily');
  await attach();
  check('series: saved', await save());
  let series = await byTitle('Sample series');
  await openChip(DAY, 'Sample series');
  await press(button('Delete this one'));
  check('delete this one: closes without asking', await closed());
  await sleep(800);
  series = await byTitle('Sample series');
  check(
    'delete this one: one deleted date, the date is gone',
    series.deletedOccurrences === 1 && (await chip(DAY, 'Sample series').count()) === 0,
  );
  check('delete this one: the files stay', live(series.id).length === 2);

  await openChip(NEXT, 'Sample series');
  await choose('Start time', '11:00 AM');
  await press(button('Save'));
  await bar().waitFor();
  check(
    'series warning: count 1',
    (await text(bar())).includes('1 deleted date will come back.'),
    (await text(bar())).replaceAll('\n', ' | '),
  );
  await press(bar().getByRole('button', { name: 'Cancel', exact: true }));
  check(
    'series warning: Cancel saves nothing',
    (await byTitle('Sample series')).deletedOccurrences === 1 && (await open()) === 1,
  );
  await press(button('Save'));
  await press(bar().getByRole('button', { name: 'Save anyway' }));
  check('series warning: Save anyway closes', await closed());
  await sleep(800);
  series = await byTitle('Sample series');
  check(
    'series warning: the date is back with the new start',
    series.deletedOccurrences === 0 && series.start.endsWith('T11:00'),
    series.start,
  );

  // ---- delete the series and a single event: the files go to the trash
  const seriesFiles = live(series.id).map((f) => f.name);
  await openChip(NEXT, 'Sample series');
  await press(button('Delete series'));
  check('delete series: asks first', (await text(bar())).includes('Delete the whole series?'));
  await press(bar().getByRole('button', { name: 'Delete series', exact: true }));
  await closed();
  await sleep(800);
  check('delete series: the event is gone', !(await byTitle('Sample series')));
  check(
    'delete series: its files are in the trash, not deleted',
    live(series.id).length === 0 &&
      seriesFiles.every((n) => trashed().some((f) => f.name === n && intact([f]))),
    seriesFiles.join(', '),
  );

  const singleFiles = live(single.id).map((f) => f.name);
  await openChip(DAY, 'Sample single');
  await press(button('Delete'));
  check('delete: asks first', (await text(bar())).includes('Delete this event?'));
  await press(bar().getByRole('button', { name: 'Delete', exact: true }));
  await closed();
  await sleep(800);
  check('delete: the event is gone', !(await byTitle('Sample single')));
  check(
    'delete: its file is in the trash, not deleted',
    live(single.id).length === 0 &&
      singleFiles.length === 1 &&
      singleFiles.every((n) => trashed().some((f) => f.name === n && intact([f]))),
    singleFiles.join(', '),
  );
  check('delete: the copy keeps its file', copy && live(copy.id).length === 1);

  // ---- "In your time", worked out by the core
  const system = (await app.invoke('list_occurrences', { from: DAY, to: DAY })).timeZone;
  const july = new Date(now.getFullYear() + 1, 6, 15);
  const january = new Date(now.getFullYear() + 1, 0, 15);
  const cases = [
    ['Tokyo', 'Asia/Tokyo', january],
    ['London', 'Europe/London', january],
    ['London', 'Europe/London', july],
    ['New York', 'America/New_York', july],
    ['Sydney', 'Australia/Sydney', january],
  ].filter(([, zone]) => zone !== system);
  const line = () => dialog().getByText(/^In your time:/);
  for (const [label, zone, date] of cases) {
    await newEvent();
    await pickDate('Start date', date);
    await choose('Start time zone', label);
    await choose('End time zone', label);
    const expected = yourTime(date, zone, system);
    await until(async () => (await text(line())) === expected, 4000);
    check(
      `in your time: ${label} on ${date.toDateString()} (PC zone ${system})`,
      (await text(line())) === expected,
      `${await text(line())} | expected ${expected}`,
    );
    await press(button('Cancel'));
    await press(bar().getByRole('button', { name: 'Discard' }));
    await closed();
  }

  // ---- the core refuses an end before the start, compared as instants
  const before = (await events()).length;
  const message = 'The end is before the start. Check the dates, times and time zones.';
  await newEvent('Sample invalid');
  await pickDate('End date', new Date(now.getFullYear(), now.getMonth(), 9));
  await press(button('Save'));
  const alert = () => dialog().getByRole('alert');
  await alert().waitFor();
  check(
    'end before start: the core’s message',
    (await text(alert())) === message,
    await text(alert()),
  );
  await pickDate('End date', new Date(now.getFullYear(), now.getMonth(), 10));
  // 9:00 to 10:00 on the clock, but 10:00 in Seoul is long before 9:00 in New York.
  await choose('Start time zone', 'New York');
  await choose('End time zone', 'Seoul');
  await press(button('Save'));
  await sleep(1000);
  check(
    'end before start across zones: refused',
    (await open()) === 1 && (await text(alert())) === message,
    await text(alert()),
  );
  check('end before start: nothing saved', (await events()).length === before);
  await press(button('Cancel'));
  await press(bar().getByRole('button', { name: 'Discard' }));
  await closed();

  // ---- dirty and discard
  await newEvent();
  await press(button('Cancel'));
  check('unchanged: Cancel closes at once', await closed());
  await openChip(DAY, '(copy)').catch(async () => {
    await editFrom(cell(DAY).locator('.chip').first());
  });
  await page.keyboard.press('Escape');
  check('unchanged stored event: Esc closes at once', await closed());
  await newEvent('Sample discarded');
  await page.keyboard.press('Escape');
  check('changed: Esc asks', (await text(bar())).includes('Discard changes?'));
  await press(bar().getByRole('button', { name: 'Keep editing' }));
  check('keep editing: the text is still there', (await textbox('Title').inputValue()) !== '');
  await press(button('Close'));
  await press(bar().getByRole('button', { name: 'Discard' }));
  check(
    'discard: closes and saves nothing',
    (await closed()) && !(await byTitle('Sample discarded')),
  );

  // ---- every stored file is still somewhere
  const everywhere = [...filesIn('attachments'), ...trashed()];
  const expected = [...seriesFiles, ...singleFiles, ...firstFiles.map((f) => f.name)];
  check(
    'no attachment was lost',
    intact(everywhere) && expected.every((n) => everywhere.some((f) => f.name === n)),
    `${everywhere.length} files in attachments and trash`,
  );

  // ---- opening and closing time
  await timing('1 event');
  await page.evaluate(
    async ([year, month]) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const two = (n) => String(n).padStart(2, '0');
      for (let i = 0; i < 2400; i++) {
        const d = new Date(year, month, (i % 730) - 365 + 1);
        const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
        const series = i >= 2000;
        await invoke('create_event', {
          input: series
            ? {
                calendarId: 1,
                title: `Sample series ${i}`,
                allDay: true,
                start: `${year - 1}-01-01`,
                end: `${year - 1}-01-01`,
                repeat: { freq: 'daily' },
              }
            : {
                calendarId: 1 + (i % 4),
                title: `Sample event ${i}`,
                allDay: false,
                start: `${day}T09:00`,
                end: `${day}T10:00`,
                tzStart: 'UTC',
              },
        });
      }
    },
    [now.getFullYear(), now.getMonth()],
  );
  await sleep(4000);
  await timing('2,000 events + 400 daily series');
} catch (e) {
  check('the script ran to the end', false, String(e).split('\n').slice(0, 3).join(' '));
} finally {
  await app.stop();
}

console.log(`data folder: ${dataDir}`);
console.log(failureCount() ? `${failureCount()} FAILED` : 'all passed');
process.exitCode = failureCount() ? 1 : 0;
