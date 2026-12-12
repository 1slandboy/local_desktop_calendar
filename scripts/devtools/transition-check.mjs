// Real-window checks of the pill <-> widget crossfade (TEST build only; see src-tauri/src/shell/transition.rs).
// A colourful test backdrop sits under the app, so the blur can be told from a flat panel and from an invisible
// window. Pixels are read with GetPixel and never saved; the guarded captures (winctl `capture`) refuse to save
// anything when a window other than the backdrop and the app is inside the rectangle.
//   node scripts/devtools/transition-check.mjs [--stress 50] [--themes glass,white,black,washi] [--skip-paths]
// Runs on the scripts' own build (`pnpm build:testdev`); DGC_TEST_EXE selects another test exe.
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  backdropResponse,
  EXE,
  check,
  failureCount,
  freshDir,
  fullyShown,
  launch,
  onScreen,
  setFailureCount,
  sleep,
  until,
  winctl,
} from './harness.mjs';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const STRESS = Number(opt('stress', 50));
const THEMES = opt('themes', 'glass,white,black,washi').split(',');
const SKIP_PATHS = argv.includes('--skip-paths');
const ONLY = opt('only', '');
const OUT = resolve('devtools-out/captures');
mkdirSync(OUT, { recursive: true });
const log = (m) => console.log(`\n== ${m}`);
const WINCTL = resolve('scripts/devtools/winctl.ps1');

// ---- the backdrop under the app ---------------------------------------------------------------------------------
const form = spawn(
  'powershell',
  [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    resolve('scripts/devtools/backdrop-form.ps1'),
  ],
  { stdio: 'ignore' },
);
const formHwnd = winctl(['-Action', 'wait-window', '-Title', 'SPIKE-BACKDROP']).hwnd;
// The form is NOT topmost: the app puts itself on top of the normal windows whenever it is shown, and a topmost
// form would then hide it.
const raiseForm = () => {
  winctl(['-Action', 'notopmost', '-Hwnd', String(formHwnd)]);
  winctl(['-Action', 'activate', '-Hwnd', String(formHwnd)]);
};

// ---- the trace log ----------------------------------------------------------------------------------------------
function readLog(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const sp = l.indexOf(' ');
      return { t: Number(l.slice(0, sp)), text: l.slice(sp + 1) };
    });
}
const doneCount = (file) => readLog(file).filter((l) => l.text === 'transition: done').length;

/** Runs one swap and waits until the core says the transition is finished. */
async function swap(app, file, cmd) {
  const before = doneCount(file);
  await app.invoke(cmd);
  const ok = await until(() => doneCount(file) > before, 6000, 40);
  await sleep(60);
  return !!ok;
}

/** Splits the log into one segment per transition. */
function segments(lines) {
  const starts = lines
    .map((l, i) => (/^rust: arrange start (Widget -> Pill|Pill -> Widget)/.test(l.text) ? i : -1))
    .filter((i) => i >= 0);
  return starts.map((s, k) => lines.slice(s, starts[k + 1] ?? lines.length));
}

/** Everything that can be said about one transition from the log. Returns { problems, facts }. */
function analyse(seg, { animated = true } = {}) {
  const problems = [];
  const alphas = seg
    .map(
      (l) =>
        /^fade: alpha (\d+) size (\d+)x(\d+)/.exec(l.text) && {
          t: l.t,
          a: +RegExp.$1,
          w: +RegExp.$2,
          h: +RegExp.$3,
        },
    )
    .filter(Boolean);
  const swapAt = seg.find((l) => /^swap: window change at alpha/.test(l.text));
  const swapDone = seg.find((l) => /^swap: window changed/.test(l.text));
  const ready = seg.find((l) => /^page: ready/.test(l.text));
  const done = seg.find((l) => l.text === 'transition: done');
  if (!swapAt || !swapDone || !ready || !done) {
    return { problems: ['incomplete transition in the log'], facts: {} };
  }
  const swapAlpha = +/alpha (\d+)/.exec(swapAt.text)[1];
  const after = /size (\d+)x(\d+)/.exec(swapDone.text);
  const newSize = `${after[1]}x${after[2]}`;
  const outs = alphas.filter((x) => x.t <= swapAt.t);
  const ins = alphas.filter((x) => x.t > swapDone.t);
  const oldSize = outs.length ? `${outs[0].w}x${outs[0].h}` : '?';
  if (swapAlpha !== 0) problems.push(`the window changed at alpha ${swapAlpha}, not 0`);
  if (oldSize === newSize) problems.push('size did not change');
  for (const x of outs)
    if (`${x.w}x${x.h}` !== oldSize)
      problems.push(`size ${x.w}x${x.h} seen while fading out (alpha ${x.a})`);
  for (const x of ins)
    if (`${x.w}x${x.h}` !== newSize)
      problems.push(`size ${x.w}x${x.h} seen while fading in (alpha ${x.a})`);
  const mono = (list, dir) =>
    list.every((x, i) => i === 0 || (dir < 0 ? x.a <= list[i - 1].a : x.a >= list[i - 1].a));
  if (!mono(outs, -1)) problems.push('fade out is not monotonic');
  if (!mono(ins, +1)) problems.push('fade in is not monotonic');
  const dur = (list) => (list.length > 1 ? list.at(-1).t - list[0].t : 0);
  const maxGap = (list) => list.reduce((m, x, i) => (i ? Math.max(m, x.t - list[i - 1].t) : m), 0);
  const facts = {
    outMs: dur(outs),
    inMs: dur(ins),
    outSteps: outs.length,
    inSteps: ins.length,
    maxGapMs: Math.max(maxGap(outs), maxGap(ins)),
    hiddenMs: done.t && ins.length ? ins[0].t - swapAt.t : 0,
    readyAfterSwapMs: ready.t - swapAt.t,
    totalMs: done.t - seg[0].t,
    oldSize,
    newSize,
    swapAt: swapAt.t,
    readyAt: ready.t,
    firstVisibleIn: (ins.find((x) => x.a > 0) ?? ins[0])?.t ?? 0,
    startOut: outs[0]?.t ?? seg[0].t,
    doneAt: done.t,
  };
  if (animated) {
    if (outs[0]?.a !== 255 || outs.at(-1)?.a !== 0)
      problems.push(`fade out runs ${outs[0]?.a} -> ${outs.at(-1)?.a}`);
    if (ins[0]?.a !== 0 || ins.at(-1)?.a !== 255)
      problems.push(`fade in runs ${ins[0]?.a} -> ${ins.at(-1)?.a}`);
    if (facts.outMs < 110 || facts.outMs > 260)
      problems.push(`fade out took ${facts.outMs} ms (want ~140)`);
    if (facts.inMs < 180 || facts.inMs > 340)
      problems.push(`fade in took ${facts.inMs} ms (want ~220)`);
    if (facts.outSteps < 8 || facts.inSteps < 12)
      problems.push(`too few steps (${facts.outSteps}/${facts.inSteps})`);
    if (facts.maxGapMs > 40) problems.push(`a step was ${facts.maxGapMs} ms late`);
  } else {
    const odd = alphas.filter((x) => x.a !== 0 && x.a !== 255);
    if (odd.length)
      problems.push(`intermediate opacity with animations off: ${odd.map((x) => x.a).join(',')}`);
  }
  if (ready.t > facts.firstVisibleIn)
    problems.push('the window became visible before the page reported ready');
  return { problems, facts };
}

// ---- the page: is every frame that can be seen consistent? ------------------------------------------------------
const SAMPLER = () => {
  window.__s = [];
  const f = () => {
    const w = document.querySelector('main.widget');
    const p = document.querySelector('.pill');
    const el = w || p;
    const r = el ? el.getBoundingClientRect() : null;
    window.__s.push([
      Date.now(),
      w ? 'w' : p ? 'p' : '-',
      innerWidth,
      innerHeight,
      r ? Math.round(r.width) : 0,
      r ? Math.round(r.height) : 0,
    ]);
    requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
};
const takeFrames = (app) => app.page.evaluate(() => window.__s.splice(0));
const consistent = ([, view, vw, vh, rw, rh]) =>
  view === 'p'
    ? vw === 360 && vh === 64 && Math.abs(rw - vw) <= 1 && Math.abs(rh - vh) <= 1
    : view === 'w' && vw >= 980 && Math.abs(rw - vw) <= 1 && Math.abs(rh - vh) <= 1;

function wrongFrames(frames, f) {
  const visible = ([t]) =>
    (t >= f.startOut && t <= f.swapAt - 12) || (t >= f.firstVisibleIn && t <= f.doneAt);
  return frames.filter((fr) => visible(fr) && !consistent(fr));
}

// ---- the screen: is the window really invisible while it is resized? --------------------------------------------
function rangeTrace(app, seconds) {
  return new Promise((res) =>
    execFile(
      'powershell',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        WINCTL,
        '-Action',
        'range-trace',
        '-Hwnd',
        String(app.hwnd),
        '-Seconds',
        String(seconds),
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 },
      (err, out) => res(err ? [] : JSON.parse(out.trim().split('\n').pop())),
    ),
  );
}

// ---- launching --------------------------------------------------------------------------------------------------
async function start(theme, env = {}, args = []) {
  const dataDir = freshDir('data');
  const logFile = `${freshDir('trace')}\\trace.log`;
  const app = await launch({
    dataDir,
    args,
    env: { DGC_TEST_THEME: theme, DGC_TEST_LOG: logFile, ...env },
  });
  await app.connect();
  await until(() => app.status().visible);
  await sleep(2200); // first frame, glass wake-up
  app.logFile = logFile;
  app.dataDir = dataDir;
  await app.page.evaluate(SAMPLER);
  return app;
}
// The largest range of any colour channel along a row inside the window. The backdrop is 600 x 400 colour blocks:
// a blurred panel shows the colours of what is under it (a big range), an opaque or flat panel shows none (about 0).
// Another window above the test backdrop (the person at the desk switched windows) would show through the blur
// and make every measurement meaningless: such a step is thrown away and run again.
const flags = { disturbed: false };
const watchBackdrop = (app) => {
  const { intruders } = winctl([
    '-Action',
    'z-check',
    '-Hwnd',
    String(app.hwnd),
    '-FormHwnd',
    String(formHwnd),
  ]);
  if (intruders.length) flags.disturbed = true;
};
const blur = (app) => {
  watchBackdrop(app);
  return winctl(['-Action', 'color-range', '-Hwnd', String(app.hwnd)]).range;
};
const BLUR_OK = (r) => r >= 15;

// ---- 1. per theme: the timeline, the pixels, the page -----------------------------------------------------------
async function timeline(theme) {
  log(`${theme}: two round trips with the screen sampled`);
  raiseForm();
  const app = await start(theme);
  try {
    const info = await app.shell();
    check(`${theme}: glass engaged`, info.glass === 'on', info.glassDetail);
    const settled = blur(app);
    check(`${theme}: blurred before the first swap`, BLUR_OK(settled), `range ${settled}`);
    await takeFrames(app);
    const tracing = rangeTrace(app, 10);
    await sleep(4500);
    for (const cmd of ['collapse', 'expand', 'collapse', 'expand']) {
      check(`${theme}: ${cmd} finished`, await swap(app, app.logFile, cmd));
      await sleep(500);
    }
    const samples = await tracing;
    const frames = await takeFrames(app);
    const segs = segments(readLog(app.logFile));
    check(`${theme}: 4 transitions logged`, segs.length === 4, `${segs.length}`);
    let wrong = 0;
    for (const [i, seg] of segs.entries()) {
      const { problems, facts } = analyse(seg);
      check(
        `${theme}: transition ${i + 1} (${facts.oldSize} -> ${facts.newSize}) follows the plan`,
        problems.length === 0,
        problems.join('; ') ||
          `out ${facts.outMs} ms, hidden ${facts.hiddenMs} ms, in ${facts.inMs} ms, total ${facts.totalMs} ms`,
      );
      const bad = wrongFrames(frames, facts);
      wrong += bad.length;
      check(
        `${theme}: transition ${i + 1}: no wrong-sized frame while visible`,
        bad.length === 0,
        bad.length ? JSON.stringify(bad.slice(0, 3)) : `${frames.length} frames sampled`,
      );
      const hidden = samples.filter(
        ([t]) => t >= facts.swapAt + 15 && t <= facts.firstVisibleIn - 5,
      );
      const minHidden = hidden.length ? Math.min(...hidden.map((s) => s[5])) : NaN;
      const maxHidden = hidden.length ? Math.max(...hidden.map((s) => s[5])) : NaN;
      console.log(
        `      screen while invisible: ${hidden.length} samples, row range ${minHidden}..${maxHidden} (blurred panel ~${settled})`,
      );
      check(
        `${theme}: transition ${i + 1}: nothing blurred on screen while the window is invisible`,
        hidden.length === 0 || minHidden >= 30,
        `min ${minHidden}`,
      );
      // the rectangle on screen only changes while invisible
      const rects = samples.filter(([t]) => t >= facts.startOut && t <= facts.doneAt);
      const jumps = rects.filter(
        (s, k) => k && (s[3] !== rects[k - 1][3] || s[4] !== rects[k - 1][4]),
      );
      const late = jumps.filter((s) => s[0] < facts.swapAt - 5 || s[0] > facts.firstVisibleIn + 20);
      check(
        `${theme}: transition ${i + 1}: the window rectangle changes only while invisible`,
        late.length === 0,
        `${jumps.length} change(s) at ${jumps.map((s) => s[0] - facts.swapAt).join(',')} ms from the swap`,
      );
    }
    const response = await backdropResponse(app);
    check(
      `${theme}: the panel follows the backdrop after the swaps`,
      response >= 6,
      `by ${response}`,
    );
    check(`${theme}: still blurred after the swaps`, BLUR_OK(blur(app)), `range ${blur(app)}`);
    return wrong;
  } finally {
    await app.stop();
  }
}

// ---- 2. the stress run -----------------------------------------------------------------------------------------
async function stress(n) {
  log(`glass: ${n} round trips (${2 * n} switches), blur checked before and after`);
  raiseForm();
  const app = await start('glass');
  try {
    const size0 = app.status().rect.slice(2).join('x');
    const before = blur(app);
    check('blurred before the run', BLUR_OK(before), `range ${before}`);
    await takeFrames(app);
    let problems = 0;
    let wrong = 0;
    let unfinished = 0;
    const worst = { out: 0, inn: 0, hidden: 0, total: 0 };
    for (let i = 0; i < n; i++) {
      for (const cmd of ['collapse', 'expand']) {
        if (!(await swap(app, app.logFile, cmd))) unfinished++;
        await sleep(120);
      }
      if (i % 10 === 9) console.log(`  ${i + 1}/${n} round trips`);
    }
    const frames = await takeFrames(app);
    const segs = segments(readLog(app.logFile));
    const issues = new Map();
    for (const seg of segs) {
      const { problems: p, facts } = analyse(seg);
      problems += p.length ? 1 : 0;
      for (const m of p)
        issues.set(m.replace(/\d+/g, 'N'), (issues.get(m.replace(/\d+/g, 'N')) ?? 0) + 1);
      if (facts.swapAt) wrong += wrongFrames(frames, facts).length;
      worst.out = Math.max(worst.out, facts.outMs ?? 0);
      worst.inn = Math.max(worst.inn, facts.inMs ?? 0);
      worst.hidden = Math.max(worst.hidden, facts.hiddenMs ?? 0);
      worst.total = Math.max(worst.total, facts.totalMs ?? 0);
    }
    check(
      `all ${2 * n} switches finished`,
      unfinished === 0 && segs.length === 2 * n,
      `${segs.length} logged, ${unfinished} unfinished`,
    );
    check(
      'every transition followed the plan (size changes only at alpha 0, monotonic fades, ready before visible)',
      problems === 0,
      [...issues].map(([k, v]) => `${v}x ${k}`).join('; ') ||
        `slowest: out ${worst.out} ms, hidden ${worst.hidden} ms, in ${worst.inn} ms, total ${worst.total} ms`,
    );
    check(
      'no wrong-sized or wrong-view frame was ever visible',
      wrong === 0,
      `${frames.length} page frames sampled, ${wrong} wrong`,
    );
    await sleep(600);
    const info = await app.shell();
    const st = app.status();
    const after = blur(app);
    check('glass still reported on', info.glass === 'on', info.glassDetail);
    check(
      'still blurred after the run (not gray, not opaque, not invisible)',
      BLUR_OK(after),
      `range ${after} (before ${before})`,
    );
    check(
      'window left fully opaque and layered',
      segs.at(-1)?.some((l) => /fade: alpha 255/.test(l.text)) &&
        (parseInt(st.ex, 16) & 0x80000) !== 0,
      `ex ${st.ex}`,
    );
    check(
      'the widget came back at the size it had (saved size not overwritten by a swap in flight)',
      app.status().rect.slice(2).join('x') === size0,
      `${size0} -> ${app.status().rect.slice(2).join('x')}`,
    );
    check(
      'caption/frame bits still stripped',
      (parseInt(st.style, 16) & 0x00c40000) === 0,
      st.style,
    );
    check('UI thread responsive', !st.hung);
  } finally {
    await app.stop();
  }
}

// ---- 3. animations off ------------------------------------------------------------------------------------------
async function reduced() {
  log('animations off: instant swap through an invisible resize');
  raiseForm();
  const app = await start('glass', { DGC_TEST_ANIMATIONS: 'off' });
  try {
    await takeFrames(app);
    for (const cmd of ['collapse', 'expand', 'collapse', 'expand']) {
      check(`animations off: ${cmd} finished`, await swap(app, app.logFile, cmd));
    }
    const frames = await takeFrames(app);
    for (const [i, seg] of segments(readLog(app.logFile)).entries()) {
      const { problems, facts } = analyse(seg, { animated: false });
      check(
        `animations off: transition ${i + 1} has no in-between opacity`,
        problems.length === 0,
        problems.join('; ') || `blank ${facts.hiddenMs} ms, total ${facts.totalMs} ms`,
      );
      check(
        `animations off: transition ${i + 1} blank gap is short`,
        facts.hiddenMs < 400,
        `${facts.hiddenMs} ms`,
      );
      check(
        `animations off: transition ${i + 1}: no wrong frame visible`,
        wrongFrames(frames, facts).length === 0,
      );
    }
    check('animations off: still blurred', BLUR_OK(blur(app)), `range ${blur(app)}`);
  } finally {
    await app.stop();
  }
}

// ---- 4. the other paths, each followed by a blur check ----------------------------------------------------------
async function paths() {
  log('other paths with the glass intact');
  raiseForm();
  let app = await start('glass');
  const glassOk = async (label, wait = 2500) => {
    await sleep(wait);
    const r = blur(app);
    const info = await app.shell();
    check(
      `${label}: glass intact`,
      BLUR_OK(r) && info.glass === 'on',
      `range ${r}, core says ${info.glass}, window ${app.status().rect.join('x')}`,
    );
  };
  try {
    check('first swap before the paths', await swap(app, app.logFile, 'collapse'));
    check('second swap', await swap(app, app.logFile, 'expand'));
    await glassOk('after two swaps', 800);

    await app.invoke('test_set_visibility', { visible: false });
    await sleep(500);
    check('tray hide hides the window', !app.status().visible);
    await app.invoke('test_set_visibility', { visible: true });
    await glassOk('tray hide and show');
    check('after tray show the swap still works', await swap(app, app.logFile, 'collapse'));
    await glassOk('swap after tray show', 800);

    await app.invoke('test_set_visibility', { visible: false });
    await sleep(400);
    await app.invoke('test_set_visibility', { visible: true });
    await sleep(1200);
    check('expand after hide/show as the pill', await swap(app, app.logFile, 'expand'));
    await glassOk('expand after hide/show', 800);

    const doneBeforeClose = doneCount(app.logFile);
    winctl(['-Action', 'close', '-Hwnd', String(app.hwnd)]); // the X button and Alt+F4 both end up as WM_CLOSE
    check(
      'close (X / Alt+F4) collapses with the fade',
      (await until(() => doneCount(app.logFile) > doneBeforeClose, 6000, 50)) &&
        (await app.shell()).state === 'pill',
    );
    await glassOk('after close', 1000);
    check('app still running after close', app.child.exitCode === null);
    check('expand again', await swap(app, app.logFile, 'expand'));

    winctl(['-Action', 'minimize', '-Hwnd', String(app.hwnd)]); // what Win+D and the minimize key send
    await until(async () => (await app.shell()).state === 'pill', 6000, 50);
    await sleep(1400);
    const st = app.status();
    check(
      'minimize / Win+D ends as a visible pill, not iconic',
      st.visible && !st.iconic && (await app.shell()).state === 'pill',
    );
    await glassOk('after minimize', 1200);
    check('expand after minimize', await swap(app, app.logFile, 'expand'));

    // moving and resizing from outside: the same messages a drag sends
    const { work } = app.env();
    winctl([
      '-Action',
      'move',
      '-Hwnd',
      String(app.hwnd),
      '-X',
      String(work[0] + 160),
      '-Y',
      String(work[1] + 120),
    ]);
    await glassOk('after moving', 1200);
    const r = app.status().rect;
    winctl([
      '-Action',
      'place',
      '-Hwnd',
      String(app.hwnd),
      '-FormHwnd',
      String(formHwnd),
      '-X',
      String(r[0]),
      '-Y',
      String(r[1]),
      '-W',
      String(r[2] + 120),
      '-H',
      String(r[3] + 70),
    ]);
    await sleep(900);
    const r2 = app.status().rect;
    check(
      'resized from outside',
      r2[2] > r[2] && r2[3] > r[3],
      `${r[2]}x${r[3]} -> ${r2[2]}x${r2[3]}`,
    );
    await glassOk('after resizing', 1000);
    check('swap after moving and resizing', await swap(app, app.logFile, 'collapse'));
    check('and back', await swap(app, app.logFile, 'expand'));
    await glassOk('after a swap that followed a resize', 800);
    const back = app.status().rect;
    check(
      'the resized widget size came back',
      Math.abs(back[2] - r2[2]) <= 3 && Math.abs(back[3] - r2[3]) <= 3,
      `${back[2]}x${back[3]} vs ${r2[2]}x${r2[3]}`,
    );

    // second launch while hidden
    await app.invoke('test_set_visibility', { visible: false });
    await sleep(500);
    const second = spawn(EXE, ['--data-dir', app.dataDir], {
      stdio: 'ignore',
      env: { ...process.env },
    });
    await Promise.race([new Promise((res) => second.once('exit', res)), sleep(10000)]);
    await sleep(800);
    check('second launch shows the running app', app.status().visible);
    await glassOk('after a second launch');
  } finally {
    await app.stop();
  }

  // login start: shown without focus, glass wakes on first activation, then swaps still work
  app = await (async () => {
    const dataDir = freshDir('data');
    const logFile = `${freshDir('trace')}\\trace.log`;
    const a = await launch({
      dataDir,
      args: ['--autostarted'],
      env: { DGC_TEST_LOGIN_DELAY_MS: '3000', DGC_TEST_LOG: logFile, DGC_TEST_THEME: 'glass' },
    });
    await a.connect();
    raiseForm(); // during the login delay the person is working elsewhere
    a.logFile = logFile;
    a.dataDir = dataDir;
    return a;
  })();
  try {
    check('login start: hidden during the delay', !app.status().visible);
    await until(() => app.status().visible, 12000);
    check(
      'login start: shown after the delay without the focus',
      app.status().visible && !app.status().foreground,
    );
    // Seen and blurred before anyone clicks it. Nothing raises the window here: it has to be on top by itself.
    await sleep(3000);
    const shown = onScreen(app);
    check(
      'login start: on screen, not covered, not always-on-top',
      fullyShown(app) && !shown.topmost,
      JSON.stringify(shown),
    );
    const unfocused = blur(app);
    check(
      'login start: blurred without a click, and still without the focus',
      BLUR_OK(unfocused) && !app.status().foreground,
      `range ${unfocused}`,
    );
    winctl(['-Action', 'activate', '-Hwnd', String(app.hwnd)]);
    await glassOk('login start after first activation', 3000);
    check('login start: a swap works', await swap(app, app.logFile, 'collapse'));
    check('login start: and back', await swap(app, app.logFile, 'expand'));
    await glassOk('login start after swaps', 800);
  } finally {
    await app.stop();
  }
}

// ---- 5. slow-motion frames in every theme (guarded captures; look at them by hand) ----------------------------
async function slowFrames(theme) {
  log(`${theme}: mid-fade captures (fades 120 times slower, guarded)`);
  raiseForm();
  const app = await start(theme, { DGC_TEST_FADE_SLOW: '120' });
  try {
    const grab = (name) => {
      const [x, y, w, h] = app.status().rect;
      const res = winctl([
        '-Action',
        'capture',
        '-X',
        String(x - 30),
        '-Y',
        String(y - 30),
        '-W',
        String(w + 60),
        '-H',
        String(h + 60),
        '-Hwnd',
        String(app.hwnd),
        '-FormHwnd',
        String(formHwnd),
        '-Out',
        resolve(OUT, `${theme}-${name}.png`),
      ]);
      check(
        `${theme}: ${name} capture passed the guard`,
        !res.refused,
        res.refused ? res.intruders.join(', ') : 'saved',
      );
    };
    const before = doneCount(app.logFile);
    await app.invoke('collapse');
    await sleep(7000);
    const midOut = winctl(['-Action', 'status', '-Hwnd', String(app.hwnd)]);
    void midOut;
    grab('fade-out');
    await until(() => readLog(app.logFile).some((l) => /page: ready/.test(l.text)), 20000, 100);
    await sleep(300);
    grab('fade-in');
    await until(() => doneCount(app.logFile) > before, 90000, 200);
    check(
      `${theme}: slow transition finished and window is opaque again`,
      doneCount(app.logFile) > before,
    );
  } finally {
    await app.stop();
  }
}

// ---- run --------------------------------------------------------------------------------------------------------
const steps = [
  ...THEMES.map((t) => ['timeline', () => timeline(t)]),
  ['stress', () => stress(STRESS)],
  ['reduced', () => reduced()],
  ...(SKIP_PATHS ? [] : [['paths', () => paths()]]),
  ...THEMES.map((t) => ['slow', () => slowFrames(t)]),
].filter(([name]) => !ONLY || ONLY.split(',').includes(name));
for (const [name, run] of steps) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const failuresBefore = failureCount();
    flags.disturbed = false;
    try {
      await run();
    } catch (e) {
      check(
        `a step crashed`,
        false,
        String(e.stack ?? e)
          .split('\n')
          .slice(0, 3)
          .join(' | '),
      );
    }
    if (!flags.disturbed) break;
    console.log(
      `!! another window was above the test backdrop during "${name}" (attempt ${attempt}); the results above are discarded${attempt < 3 ? ', running it again' : ' and it still failed'}`,
    );
    if (attempt < 3) setFailureCount(failuresBefore);
    else check(`${name}: the backdrop stayed uncovered`, false, 'another window kept covering it');
  }
}
form.kill();
console.log(
  failureCount() ? `\n${failureCount()} check(s) FAILED` : '\nall transition checks passed',
);
process.exit(failureCount() ? 1 : 0);
