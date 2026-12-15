// The Tasks note's flush-before-exit path in the real app (the scripts' test build, `pnpm build:testdev`), BUILD_V1.md
// 4.10. The test command `test_query_end_session` runs the exact path of WM_QUERYENDSESSION (emit `flush-note`, wait on
// the main thread while pumping messages, log the outcome) without shutting Windows down.
//
//   1. Type a note in the real page and, before the 500 ms autosave pause is over, ask for the end of the session:
//      the answer must be "acked", quickly, and the note must be stored (read back through the page, and again after
//      the app is stopped and started on the same data folder).
//   2. A page that does not answer (its `note_flush_done` calls are swallowed): "timed out" after about 2 s, and the
//      app keeps working.
//   3. A page that is frozen (its main thread is busy): "timed out" too, and the app recovers afterwards.
//   4. A shortened deadline (`timeoutMs`) is honoured.
//
// Only the test build with a temporary data folder under devtools-out/ (git-ignored) is used, never the release exe and
// never real data. The app is stopped through its own process handle (the harness), no other process is touched. Input
// reaches the page through the debug port (no real mouse or keyboard on the desktop) and nothing is captured.
//   node scripts/devtools/note-flush-check.mjs
import { check, failureCount, freshDir, launch, sleep, until } from './harness.mjs';

const log = (m) => console.log(`\n== ${m}`);
const EDITOR = '[data-note="editor"]';
const READY = `${EDITOR}[contenteditable="true"]`;
const textOf = (html) => html.replace(/<[^>]*>/g, '');

/** Starts the app on `dataDir` and waits until the note editor has loaded. */
async function start(dataDir) {
  const app = await launch({ dataDir });
  await app.connect();
  await app.page.waitForSelector(READY, { timeout: 15000 });
  return app;
}

/** Types into the real editor; resolves with the time the last key went in. */
async function typeNote(app, text) {
  await app.page.locator(EDITOR).focus();
  await app.page.keyboard.type(text);
  return Date.now();
}

/** Asks for the end of the session; returns the core's answer and how long it took as the page saw it. */
const queryEnd = (app, timeoutMs) =>
  app.page.evaluate(async (ms) => {
    const t0 = performance.now();
    const answer = await window.__TAURI_INTERNALS__.invoke(
      'test_query_end_session',
      ms === undefined ? {} : { timeoutMs: ms },
    );
    return { answer, ms: Math.round(performance.now() - t0) };
  }, timeoutMs);

const storedNote = async (app) => (await app.invoke('get_note')).html;

// ------------------------------------------------------------------------------------------------------------ 1

async function scenarioAcked() {
  log(
    '1. typing, then the end of the session before the autosave pause: acked, and the note is stored',
  );
  const dataDir = freshDir('note-data');
  let app = await start(dataDir);
  try {
    check('the note starts empty', (await storedNote(app)) === '');
    // The pause is 500 ms; retry a few times if this machine was too slow to stay inside it.
    let sample = null;
    for (let attempt = 1; attempt <= 3 && !sample; attempt++) {
      const text = `Flush check ${attempt}: buy stamps, call the dentist`;
      await app.page.locator(EDITOR).focus();
      await app.page.keyboard.press('Control+A');
      await app.page.keyboard.press('Delete');
      await sleep(900); // lets the delete's own save finish, so the next stored value can only come from the flush
      const typedAt = await typeNote(app, text);
      const before = await storedNote(app); // what the database holds right now
      const early = Date.now() - typedAt;
      if (early >= 400) {
        console.log(
          `  attempt ${attempt}: ${early} ms after the last key, too close to the pause; again`,
        );
        continue;
      }
      const started = Date.now();
      const { answer, ms } = await queryEnd(app);
      sample = { text, before, early, answer, ms, total: Date.now() - started };
    }
    if (!sample) {
      check('stayed inside the 500 ms pause (machine too slow?)', false);
      return;
    }
    check(
      'before the flush the database did not hold the text yet',
      !sample.before.includes('Flush check'),
      JSON.stringify(sample.before),
    );
    check('the answer is "acked"', sample.answer === 'acked', sample.answer);
    check('acked quickly (well under the 2 s deadline)', sample.ms < 1000, `${sample.ms} ms`);
    const after = await storedNote(app);
    check(
      'the note is stored right after the answer',
      textOf(after) === sample.text,
      JSON.stringify(after),
    );
    check(
      'the editor still shows the text',
      (await app.page.locator(EDITOR).innerText()).trim() === sample.text,
    );

    const again = await queryEnd(app);
    check(
      'asking again with nothing to save also acks at once',
      again.answer === 'acked' && again.ms < 1000,
      `${again.answer} ${again.ms} ms`,
    );

    // Stop the app the hard way (no exit hook runs), start it on the same folder, read the note back.
    await app.stop();
    app = await start(dataDir);
    const reloaded = await storedNote(app);
    check(
      'after a restart the stored note is the typed text',
      textOf(reloaded) === sample.text,
      JSON.stringify(reloaded),
    );
    const shown = (await app.page.locator(EDITOR).innerText()).trim();
    check('after a restart the editor shows it', shown === sample.text, shown);
  } finally {
    await app.stop();
  }
}

// ------------------------------------------------------------------------------------------------------------ 2

async function scenarioNoAnswer() {
  log('2. a page that does not answer: "timed out" after about 2 s, and the app carries on');
  const dataDir = freshDir('note-data');
  const app = await start(dataDir);
  try {
    // `window.__TAURI_INTERNALS__.invoke` is read-only, so the page's reply is swallowed on the wire instead: its
    // `note_flush_done` request (http://ipc.localhost/note_flush_done) is answered by the debug port and never reaches
    // the core. The page still saves the note and still sends the reply, which is exactly "a page that did not confirm".
    await app.page.route(/\/note_flush_done/, (route) =>
      route.fulfill({
        status: 200,
        headers: { 'Tauri-Response': 'ok', 'content-type': 'application/json' },
        body: 'null',
      }),
    );
    await typeNote(app, 'Never confirmed');
    const { answer, ms } = await queryEnd(app);
    check('the answer is "timed out"', answer === 'timed out', answer);
    check('after about 2 s (1.8 to 3.5 s)', ms >= 1800 && ms <= 3500, `${ms} ms`);
    const status = app.status();
    check('the window is not hung afterwards', !status.hung, JSON.stringify(status));
    check('the page still answers commands', (await app.shell()).state === 'widget');

    const short = await queryEnd(app, 300);
    check(
      'a shorter deadline is honoured ("timed out" after about 300 ms)',
      short.answer === 'timed out' && short.ms >= 250 && short.ms < 1500,
      `${short.answer} ${short.ms} ms`,
    );
    // The page did save (only the confirmation was swallowed), so nothing is lost here.
    await until(async () => (await storedNote(app)).includes('Never confirmed'), 3000);
    check(
      'the page had saved the note anyway',
      (await storedNote(app)).includes('Never confirmed'),
    );
  } finally {
    await app.stop();
  }
}

// ------------------------------------------------------------------------------------------------------------ 3

async function scenarioFrozen() {
  log('3. a frozen page (main thread busy for 3.5 s): "timed out", then the app recovers');
  const dataDir = freshDir('note-data');
  const app = await start(dataDir);
  try {
    // The request is sent and the page then spins in the same task, so it cannot handle `flush-note` (or reply) until
    // the loop is over. The answer reaches the page only after the freeze, so only its value is checked here; the
    // timing is covered by scenario 2.
    const started = Date.now();
    const answer = await app.page.evaluate(() => {
      const pending = window.__TAURI_INTERNALS__.invoke('test_query_end_session', {});
      const end = performance.now() + 3500;
      while (performance.now() < end);
      return pending;
    });
    check('the answer is "timed out"', answer === 'timed out', answer);
    console.log(
      `  (the page saw the answer after ${Date.now() - started} ms; it was frozen for 3.5 s)`,
    );
    await sleep(300);
    check('the page works again', (await app.shell()).state === 'widget');
    const next = await queryEnd(app);
    check(
      'and the next request acks normally',
      next.answer === 'acked',
      `${next.answer} ${next.ms} ms`,
    );
  } finally {
    await app.stop();
  }
}

await scenarioAcked();
await scenarioNoAnswer();
await scenarioFrozen();

console.log(failureCount() === 0 ? '\nALL PASSED' : `\n${failureCount()} FAILED`);
process.exit(failureCount() === 0 ? 0 : 1);
