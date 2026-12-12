// What is seen when the tray icon shows or hides the app: every frame around the click must be the backdrop, the
// right view, or a fade between the two. A stale view, the wrong view, an unblurred panel or a flash fails.
// Runs on the scripts' own test build over a test backdrop; frames are captured only when nothing but that backdrop
// and the app is inside the rectangle (CLAUDE.md capture rule) and stay in devtools-out/.
//   node scripts/devtools/tray-frames.mjs [--themes glass] [--rounds 3] [--save]
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import {
  backdropResponse,
  check,
  failureCount,
  freshDir,
  launch,
  sleep,
  until,
  winctl,
} from './harness.mjs';

const argv = process.argv.slice(2);
const opt = (name, fallback) =>
  argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback;
const THEMES = opt('themes', 'glass,white').split(',');
const ROUNDS = Number(opt('rounds', 3));
const SAVE = argv.includes('--save');
const OUT = resolve('devtools-out/captures/tray');
/** A frame further than this from every backdrop/window mix is something else. */
const OFF_LIMIT = 8;
const FAR_LIMIT = 1.5; // percent of pixels more than 30 levels away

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
const raiseForm = () => {
  winctl(['-Action', 'notopmost', '-Hwnd', String(formHwnd)]);
  winctl(['-Action', 'activate', '-Hwnd', String(formHwnd)]);
};

function burst(app, rect, mode, label) {
  const [x, y, w, h] = rect;
  return winctl([
    '-Action',
    'burst',
    '-Hwnd',
    String(app.hwnd),
    '-FormHwnd',
    String(formHwnd),
    '-ProcId',
    String(app.pid),
    '-X',
    String(x),
    '-Y',
    String(y),
    '-W',
    String(w),
    '-H',
    String(h),
    '-Mode',
    mode,
    '-Seconds',
    '1.8',
    ...(SAVE ? ['-Out', resolve(OUT, label)] : []),
  ]);
}

/** Judges one burst. Returns a description of what is wrong, or ''. */
function judge(result, mode) {
  if (result.refused) return `capture refused: ${result.intruders.join(', ')}`;
  const { frames, contrast } = result;
  if (contrast < 10) return `the click did not ${mode} the window (contrast ${contrast})`;
  const wrong = frames
    .map(([t, a, off, far], i) => ({ i, t, a, off, far }))
    .filter((f) => f.off > OFF_LIMIT || f.far > FAR_LIMIT);
  if (wrong.length) {
    const w = wrong[0];
    return `${wrong.length} of ${frames.length} frames show something else (first: #${w.i} at ${w.t} ms, level ${w.a}, off ${w.off}, ${w.far}% of pixels far)`;
  }
  // The level only rises when showing and only falls when hiding: a dip is a flicker.
  const sign = mode === 'show' ? 1 : -1;
  let best = sign * frames[0][1];
  for (const [i, [t, a]] of frames.entries()) {
    if (sign * a < best - 0.08)
      return `flicker: the level went back at frame #${i} (${t} ms) to ${a}`;
    best = Math.max(best, sign * a);
  }
  return '';
}

async function run(theme, view, animations) {
  const label = `${theme} ${view}${animations ? '' : ', animations off'}`;
  raiseForm();
  const app = await launch({
    dataDir: freshDir('data'),
    env: { DGC_TEST_THEME: theme, ...(animations ? {} : { DGC_TEST_ANIMATIONS: 'off' }) },
  });
  try {
    await app.connect();
    await until(() => app.status().visible);
    await sleep(2000);
    if (view === 'pill') {
      await app.page.getByRole('button', { name: 'Hide' }).click();
      await sleep(1500);
    }
    const rect = app.status().rect;
    for (let round = 1; round <= ROUNDS; round++) {
      for (const mode of ['hide', 'show']) {
        const result = burst(
          app,
          rect,
          mode,
          `${theme}-${view}${animations ? '' : '-noanim'}-${round}-${mode}`,
        );
        const problem = judge(result, mode);
        const n = result.frames?.length ?? 0;
        check(
          `${label}: tray ${mode} ${round} shows only the ${view} or a fade`,
          !problem,
          problem || `${n} frames`,
        );
        await sleep(1200);
        if (mode === 'show') {
          // The settled picture is the yardstick above, so it has to be the real glass, not a flat panel.
          const response = await backdropResponse(app);
          check(
            `${label}: blurred after tray show ${round}`,
            response >= 6,
            `follows the backdrop by ${response}`,
          );
        }
      }
    }
  } finally {
    await app.stop();
  }
}

for (const theme of THEMES) {
  for (const view of ['pill', 'widget']) await run(theme, view, true);
}
for (const view of ['pill', 'widget']) await run(THEMES[0], view, false);
form.kill();
console.log(
  failureCount() ? `\n${failureCount()} check(s) FAILED` : '\nall tray frame checks passed',
);
process.exit(failureCount() ? 1 : 0);
