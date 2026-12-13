// The event summary card in the real app (the scripts' test build, `pnpm build:testdev`), driven through the UI:
// which attached files open and which are only shown in their folder, the core's refusal, a missing file, the "from
// the internet" mark, deleting from the card, the time-zone line, and how long a click takes to show the card.
// Everything happens in a fresh temporary data folder with fictional files made here. Nothing is ever launched: the
// test build records open and show requests (`test_opened`), and the script stops before the first click if that
// command is not there. Files are attached with `test_pick_attachments`, so no file dialog is involved.
// No screenshots; nothing is deleted by the script (the scratch folders stay under devtools-out/).
//   node scripts/devtools/card-check.mjs [--rounds 10]
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, failureCount, freshDir, launch, sleep, until } from './harness.mjs';

const args = process.argv.slice(2);
const ROUNDS = Number(args.includes('--rounds') ? args[args.indexOf('--rounds') + 1] : 10);

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const monthKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const day = (n) => `${monthKey}-${pad(n)}`;
// Fixed days of this month, one event each, so that every chip is drawn.
const [FILES_DAY, SERIES_FIRST, ZONE_DAY] = [day(10), day(17), day(14)];
const SERIES_NEXT = day(18);

const dataDir = freshDir('data');
const fileDir = freshDir('card-files');
const MARK = '[ZoneTransfer]\r\nZoneId=3\r\n';
const MARKED = 'Sample notes.txt';
const FILE_NAMES = [MARKED, 'Sample leaflet.pdf', 'Sample budget.xlsm', 'Sample tool.exe'];
const CAN_OPEN = [true, true, false, false];
const PATHS = FILE_NAMES.map((name) => {
  const path = join(fileDir, name);
  writeFileSync(path, `Fictional content of ${name} for the card check.\n`);
  return path;
});
writeFileSync(`${PATHS[0]}:Zone.Identifier`, MARK);

/** The stored copy of `name` of event `id`: "<16 hex>-<name>" under attachments/<id>/. */
function stored(id, name) {
  const dir = join(dataDir, 'attachments', String(id));
  const found = existsSync(dir) ? readdirSync(dir).find((f) => f.endsWith(`-${name}`)) : null;
  return found ? join(dir, found) : null;
}
const stream = (path) => {
  try {
    return readFileSync(`${path}:Zone.Identifier`, 'utf8');
  } catch {
    return '';
  }
};

const app = await launch({ dataDir });
let page;

const card = () => page.locator('.summary');
const button = (name) => card().getByRole('button', { name, exact: true });
const bar = () => card().getByRole('group', { name: 'Confirm' });
const chip = (date, title) =>
  page.locator(`.cell[data-day="${date}"] .chip`).filter({ hasText: title }).first();
const text = (locator) =>
  locator
    .first()
    .innerText({ timeout: 4000 })
    .catch(() => '');
const gone = () => until(async () => (await card().count()) === 0);
const opened = () => app.invoke('test_opened');

async function openCard(date, title) {
  await chip(date, title).click();
  await card().getByRole('img', { name: 'Calendar' }).waitFor();
  await sleep(500);
}
async function closeCard() {
  await page.keyboard.press('Escape');
  await gone();
}
/** An invoke that reports the core's refusal instead of throwing. */
const attempt = (cmd, a) =>
  page.evaluate(
    ([c, x]) =>
      window.__TAURI_INTERNALS__.invoke(c, x).then(
        () => ({ ok: true }),
        (e) => ({ ok: false, kind: e?.kind, message: e?.message ?? String(e) }),
      ),
    [cmd, a],
  );
async function occurrences(from = day(1), to = day(28)) {
  return app.invoke('list_occurrences', { from, to });
}
async function events() {
  const list = await occurrences();
  const out = [];
  for (const id of [...new Set(list.occurrences.map((o) => o.eventId))])
    out.push(await app.invoke('get_event', { id }));
  return out;
}
async function byTitle(title) {
  return (await events()).find((e) => e.title === title);
}
async function create(input, paths = []) {
  const picked = paths.length ? await app.invoke('test_pick_attachments', { paths }) : null;
  return app.invoke('create_event', {
    input: {
      calendarId: 1,
      allDay: true,
      end: input.start,
      ...input,
      ...(picked ? { attachments: { add: picked.files.map((f) => f.token) } } : {}),
    },
  });
}

/** Click on the event to the first painted frame with `selector` there. */
const timed = (chipSelector, selector) =>
  page.evaluate(
    async ([what, shown]) => {
      const target = document.querySelector(what);
      if (!target) throw new Error(`nothing matches ${what}`);
      let observer;
      const there = new Promise((done, fail) => {
        observer = new MutationObserver(() => document.querySelector(shown) && done());
        observer.observe(document.body, { subtree: true, childList: true, attributes: true });
        setTimeout(() => fail(new Error(`${shown} did not appear`)), 5000);
      });
      const start = performance.now();
      target.click();
      await there;
      observer.disconnect();
      return new Promise((r) =>
        requestAnimationFrame(() => setTimeout(() => r(performance.now() - start), 0)),
      );
    },
    [chipSelector, selector],
  );

async function timing(label) {
  const selector = `.cell[data-day="${FILES_DAY}"] .chip`;
  // The card itself (placed), and the card with its details from the core.
  for (const [what, shown] of [
    ['card', '.summary[data-side]'],
    ['card with details', '.summary[data-side] .files'],
  ]) {
    const list = [];
    for (let i = 0; i < ROUNDS; i++) {
      await sleep(500);
      list.push(await timed(selector, shown));
      await sleep(300);
      await closeCard();
    }
    const s = [...list].sort((a, b) => a - b);
    const median = Math.round(s[Math.floor(s.length / 2)]);
    const worst = Math.round(s.at(-1));
    check(
      `timing (${label}): ${what} within 100 ms`,
      worst <= 100,
      `median ${median} / worst ${worst} ms over ${ROUNDS}`,
    );
  }
}

try {
  await app.connect();
  page = app.page;
  await until(() => app.status().visible);
  await page.waitForSelector('.cell');
  await sleep(2000);
  page.setDefaultTimeout(8000);

  // ---- nothing may be launched: the recording hook must be there before anything is clicked
  const hook = await attempt('test_opened', {});
  check('the test build records open requests instead of launching', hook.ok, hook.message ?? '');
  if (!hook.ok) throw new Error('no test_opened; not clicking any attachment');

  // ---- an event with four files
  const files = await create({ title: 'Sample files', start: FILES_DAY }, PATHS);
  check('four files attached', files.attachments.length === 4);
  const byName = new Map(files.attachments.map((a) => [a.fileName, a]));
  check(
    'canOpen: .txt and .pdf only',
    FILE_NAMES.every((n, i) => byName.get(n)?.canOpen === CAN_OPEN[i]),
    files.attachments.map((a) => `${a.fileName}=${a.canOpen}`).join(', '),
  );
  const copy = stored(files.id, MARKED);
  check('the source file carries the mark', stream(PATHS[0]) === MARK);
  check(
    'the stored copy keeps the Zone.Identifier stream',
    !!copy && stream(copy) === MARK,
    copy ? JSON.stringify(stream(copy)) : 'no stored copy',
  );
  check(
    'a source without the mark gets none',
    stream(stored(files.id, 'Sample leaflet.pdf')) === '',
  );

  await openCard(FILES_DAY, 'Sample files');
  for (const [i, name] of FILE_NAMES.entries()) {
    const label = `${CAN_OPEN[i] ? 'Open' : 'Show in folder:'} ${name}`;
    check(`card row: "${label}"`, (await button(label).count()) === 1);
    const before = (await opened()).length;
    await button(label).click();
    await until(async () => (await opened()).length > before, 4000);
    const added = (await opened()).slice(before);
    check(
      `click records ${CAN_OPEN[i] ? 'open' : 'show'} for ${name}, once`,
      added.length === 1 &&
        added[0].kind === (CAN_OPEN[i] ? 'open' : 'show') &&
        added[0].id === byName.get(name).id,
      JSON.stringify(added),
    );
  }
  check(
    'no error toast after the four clicks',
    (await page.locator('.toast .mark.error').count()) === 0,
  );

  // ---- the core refuses what may not be opened
  for (const name of ['Sample budget.xlsm', 'Sample tool.exe']) {
    const before = (await opened()).length;
    const result = await attempt('open_attachment', { id: byName.get(name).id });
    check(
      `open_attachment refuses ${name}`,
      !result.ok && result.kind === 'invalid' && result.message.includes(name),
      result.message ?? 'it was accepted',
    );
    check(`refused ${name}: nothing recorded`, (await opened()).length === before);
  }

  // ---- a stored file that has gone missing (renamed inside the temporary data folder, then back)
  const leaflet = stored(files.id, 'Sample leaflet.pdf');
  renameSync(leaflet, `${leaflet}.moved`);
  const beforeMissing = (await opened()).length;
  await button('Open Sample leaflet.pdf').click();
  const toast = page.locator('.toast').filter({ hasText: 'Sample leaflet.pdf' });
  await until(async () => (await toast.count()) > 0, 4000);
  check(
    'missing file: the message names it',
    (await text(toast)).includes('Sample leaflet.pdf') && (await text(toast)).includes('missing'),
    await text(toast),
  );
  check('missing file: nothing recorded', (await opened()).length === beforeMissing);
  check('missing file: the card stays', (await card().count()) === 1);
  renameSync(`${leaflet}.moved`, leaflet);
  await closeCard();

  // ---- the time-zone line, for an event in another zone
  const system = (await occurrences()).timeZone;
  const [zone, label] =
    system === 'Asia/Tokyo' ? ['Europe/London', 'London'] : ['Asia/Tokyo', 'Tokyo'];
  const zoned = await create({
    title: 'Sample abroad',
    allDay: false,
    start: `${ZONE_DAY}T09:00`,
    end: `${ZONE_DAY}T10:00`,
    tzStart: zone,
    tzEnd: zone,
  });
  const shownDay = (await occurrences()).occurrences
    .find((o) => o.eventId === zoned.id)
    .start.slice(0, 10);
  await openCard(shownDay, 'Sample abroad');
  const line = await text(card().locator('.summary-zone'));
  check(
    `time-zone line (PC zone ${system})`,
    line.startsWith(`Entered as 9:00 AM ${label} – 10:00 AM ${label}; shown in `) &&
      line.endsWith(' time'),
    line,
  );
  await closeCard();

  // ---- delete from the card: this one, then all events
  const series = await create(
    { title: 'Sample series', start: SERIES_FIRST, repeat: { freq: 'daily', count: 3 } },
    PATHS.slice(0, 1),
  );
  await openCard(SERIES_NEXT, 'Sample series');
  await button('Delete event').click();
  check('repeating: asks', (await text(bar())).includes('Delete repeating event'));
  await bar().getByRole('button', { name: 'This event', exact: true }).click();
  check('this event: the card closes', await gone());
  await sleep(800);
  check(
    'this event: only that date is gone, the file stays',
    (await byTitle('Sample series'))?.deletedOccurrences === 1 &&
      (await chip(SERIES_NEXT, 'Sample series').count()) === 0 &&
      (await chip(SERIES_FIRST, 'Sample series').count()) === 1 &&
      !!stored(series.id, MARKED),
  );
  await openCard(SERIES_FIRST, 'Sample series');
  await button('Delete event').click();
  await bar().getByRole('button', { name: 'All events', exact: true }).click();
  check('all events: the card closes', await gone());
  await sleep(800);
  check('all events: the series is gone', !(await byTitle('Sample series')));
  // Trash entries are folders named by time, not by event.
  const trashRoot = join(dataDir, 'attachments-trash');
  const trashed = existsSync(trashRoot)
    ? readdirSync(trashRoot).flatMap((entry) => readdirSync(join(trashRoot, entry)))
    : [];
  check(
    'all events: its file is in the trash, not deleted',
    !stored(series.id, MARKED) && trashed.some((f) => f.endsWith(`-${MARKED}`)),
    trashed.join(', '),
  );

  // ---- click to card
  await timing('few events');
  await page.evaluate(
    async ([year, month]) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const two = (n) => String(n).padStart(2, '0');
      for (let i = 0; i < 2400; i++) {
        const d = new Date(year, month, (i % 730) - 365 + 1);
        const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
        await invoke('create_event', {
          input:
            i >= 2000
              ? {
                  calendarId: 1,
                  title: `Sample daily ${i}`,
                  allDay: true,
                  start: `${year - 1}-01-01`,
                  end: `${year - 1}-01-01`,
                  repeat: { freq: 'daily' },
                }
              : {
                  calendarId: 1 + (i % 4),
                  title: `Sample event ${i}`,
                  allDay: false,
                  start: `${date}T09:00`,
                  end: `${date}T10:00`,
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
