// Real-window check of WebView2's memory usage target (BUILD_V1.md 4.16) in the TEST build: LOW in the pill and
// hidden, NORMAL in the widget. The level is read back from WebView2 itself (`test_memory_level`). Collapse and expand
// go through invoke, hide and show through the tray-click message (winctl); no mouse, no screenshots.
//   node scripts/devtools/memory-level-check.mjs
//   (runs on the scripts' own build, `pnpm build:testdev`; DGC_TEST_EXE selects another test exe)
import {
  check,
  failureCount,
  freshDir,
  launch,
  readSettings,
  sleep,
  until,
  winctl,
} from './harness.mjs';

const log = (m) => console.log(`\n== ${m}`);
/** The core waits this long after a start before it sets the level for that start (controller.rs). */
const START_SETTLE_MS = 3000;

const report = (app) => app.invoke('test_memory_level');
/** Waits until WebView2 reports `level` (a settled state can take a fade or two); returns the last report. */
async function levelBecomes(app, level, ms = 4000) {
  let last;
  await until(
    async () => {
      last = await report(app);
      return last.level === level;
    },
    ms,
    100,
  );
  return last;
}
const describe = (r) =>
  `level ${r.level ?? `unreadable (${r.error})`}, ${r.changes.length} change(s)` +
  (r.changes.length
    ? `: ${r.changes.map((c) => `${c.state}:${c.level}${c.ok ? '' : '!'}`).join(' ')}`
    : '');

async function stateBecomes(app, state, ms = 4000) {
  return until(async () => (await app.shell()).state === state, ms, 100);
}
const trayClick = (app) => winctl(['-Action', 'tray-click', '-ProcId', String(app.pid)]);

async function expectLevel(app, name, level, ms = 4000) {
  const r = await levelBecomes(app, level, ms);
  check(name, r.level === level, describe(r));
  return r;
}

async function scenarioRunning() {
  log('first start, collapse/expand, hide/show, rapid tray clicks, pill -> hidden -> show');
  const dataDir = freshDir('data');
  const app = await launch({ dataDir });
  try {
    await app.connect();
    await until(() => app.status().visible);
    check('first start: the widget', await stateBecomes(app, 'widget'));
    let r = await report(app);
    check('first start: NORMAL at once', r.level === 'normal', describe(r));
    await sleep(START_SETTLE_MS + 800);
    r = await report(app);
    check(
      'first start: still NORMAL once settled, and no call was made',
      r.level === 'normal' && r.changes.length === 0,
      describe(r),
    );

    await app.invoke('collapse');
    check('collapse: the pill', await stateBecomes(app, 'pill'));
    await expectLevel(app, 'pill: LOW', 'low');

    await app.invoke('expand');
    check('expand: the widget', await stateBecomes(app, 'widget'));
    r = await report(app);
    check(
      'expand: NORMAL as soon as the core reports the widget',
      r.level === 'normal',
      describe(r),
    );

    await sleep(1200); // past the fade in and the glass wake-up, so the tray click hides it
    trayClick(app);
    check('tray click: hidden', await stateBecomes(app, 'hidden'));
    await expectLevel(app, 'hidden: LOW', 'low');
    check('hidden: the window is not shown', !app.status().visible);

    trayClick(app);
    check('tray click again: the widget', await stateBecomes(app, 'widget'));
    r = await report(app);
    check('show: NORMAL as soon as the core reports the widget', r.level === 'normal', describe(r));
    await sleep(1500);

    // Quick bursts of tray clicks (random gaps, many inside a fade). Which state a burst ends in is the tray's
    // business (tray-stress.mjs; a click on a window seen as covered brings it forward instead of hiding it); here
    // the level must match whatever state it ends in, and the window must agree with the core.
    for (const [clicks, seed] of [
      [6, 11],
      [7, 12],
      [9, 13],
    ]) {
      const from = (await app.shell()).state;
      const stress = winctl([
        '-Action',
        'tray-stress',
        '-Hwnd',
        String(app.hwnd),
        '-ProcId',
        String(app.pid),
        '-W',
        String(clicks),
        '-X',
        String(seed),
      ]);
      check(
        `${clicks} quick tray clicks: the app kept answering`,
        !stress.hung,
        JSON.stringify(stress),
      );
      await sleep(2500); // the last fade and whatever was queued
      const end = (await app.shell()).state;
      check(
        `${clicks} quick tray clicks from the ${from}: the window agrees with the core (${end})`,
        app.status().visible === (end !== 'hidden'),
      );
      const want = end === 'widget' ? 'normal' : 'low';
      await expectLevel(
        app,
        `${clicks} quick tray clicks, ended ${end}: ${want.toUpperCase()}`,
        want,
      );
      // Then one plain click to the other side, and its level.
      trayClick(app);
      const next = end === 'hidden' ? 'widget' : 'hidden';
      check(`one more click after the burst: ${next}`, await stateBecomes(app, next));
      await expectLevel(
        app,
        `one more click after the burst: ${next === 'widget' ? 'NORMAL' : 'LOW'}`,
        next === 'widget' ? 'normal' : 'low',
      );
      if (next === 'hidden') {
        trayClick(app);
        await stateBecomes(app, 'widget');
        await expectLevel(app, 'shown again: NORMAL', 'normal');
      }
      await sleep(1500);
    }

    await app.invoke('collapse');
    await stateBecomes(app, 'pill');
    await expectLevel(app, 'pill (before hiding): LOW', 'low');
    await sleep(1200);
    trayClick(app);
    check('pill -> hidden', await stateBecomes(app, 'hidden'));
    await expectLevel(app, 'pill -> hidden: LOW', 'low');
    trayClick(app);
    check('hidden -> pill (the previous state)', await stateBecomes(app, 'pill'));
    await sleep(1500);
    r = await report(app);
    check("hidden -> pill: back to the pill's level, LOW", r.level === 'low', describe(r));
    const last = r.changes.at(-1);
    check(
      'pill -> hidden -> pill made no call (stays LOW throughout)',
      last?.state === 'pill' && last?.level === 'low',
      describe(r),
    );
    await app.invoke('expand');
    await stateBecomes(app, 'widget');
    await expectLevel(app, 'and expanding again: NORMAL', 'normal');

    r = await report(app);
    check(
      'every call succeeded',
      r.changes.every((c) => c.ok),
      describe(r),
    );
    const flips = r.changes.every((c, i) => i === 0 || c.level !== r.changes[i - 1].level);
    check('no call repeated the level already set', flips, describe(r));
    check(
      'LOW only ever for the pill or hidden, NORMAL only for the widget',
      r.changes.every((c) => (c.level === 'low') === (c.state !== 'widget')),
      describe(r),
    );
    // Leave it in the pill, so the next scenario starts there.
    await sleep(1000);
    await app.invoke('collapse');
    await stateBecomes(app, 'pill');
    await levelBecomes(app, 'low');
  } finally {
    await app.stop();
  }
  return dataDir;
}

async function scenarioStartInPill(dataDir) {
  log('a start into the pill (last visible state)');
  check('window.json says the pill', readSettings(dataDir)?.last_visible === 'pill');
  const app = await launch({ dataDir });
  try {
    await app.connect();
    check('start: the pill', await stateBecomes(app, 'pill'));
    await expectLevel(app, 'start into the pill: LOW once settled', 'low');
    await app.invoke('expand');
    await stateBecomes(app, 'widget');
    await expectLevel(app, 'expand after a start in the pill: NORMAL', 'normal');
  } finally {
    await app.stop();
  }
}

async function scenarioLoginStart() {
  log('login start (--autostarted): LOW while waiting hidden, NORMAL before the widget appears');
  const dataDir = freshDir('data');
  const app = await launch({
    dataDir,
    args: ['--autostarted'],
    env: { DGC_TEST_LOGIN_DELAY_MS: String(START_SETTLE_MS + 4000) },
  });
  try {
    await app.connect();
    check('during the login delay: hidden', (await app.shell()).state === 'hidden');
    await expectLevel(
      app,
      'during the login delay: LOW once settled',
      'low',
      START_SETTLE_MS + 2000,
    );
    check('shown after the delay', !!(await until(() => app.status().visible, 12000)));
    await expectLevel(app, 'login start into the widget: NORMAL', 'normal');
  } finally {
    await app.stop();
  }
}

const dataDir = await scenarioRunning();
await scenarioStartInPill(dataDir);
await scenarioLoginStart();
console.log(
  failureCount() ? `\n${failureCount()} check(s) FAILED` : '\nall memory level checks passed',
);
process.exit(failureCount() ? 1 : 0);
