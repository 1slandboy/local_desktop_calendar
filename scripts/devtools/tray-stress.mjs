// 200 fast tray clicks with random gaps (many in the middle of a fade), in the pill and calendar states, in all four
// themes. Fails if the window stops answering for more than 1 s, if a fade gets stuck, or if the end state does not
// match the number of clicks. On a hang, every thread's stack is saved before the app is stopped.
//   node scripts/devtools/tray-stress.mjs [--themes glass] [--clicks 200] [--seed 1]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { check, EXE, failureCount, freshDir, launch, sleep, until, winctl } from './harness.mjs';

const argv = process.argv.slice(2);
const opt = (name, fallback) =>
  argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback;
const THEMES = opt('themes', 'glass,white,black,washi').split(',');
const CLICKS = Number(opt('clicks', 200));
const SEED = Number(opt('seed', 1));

async function run(theme, view, seed, clicks) {
  const label = `${theme} ${view}`;
  const app = await launch({ dataDir: freshDir('data'), env: { DGC_TEST_THEME: theme } });
  try {
    await app.connect();
    await until(() => app.status().visible);
    await sleep(2000);
    if (view === 'pill') {
      await app.page.getByRole('button', { name: 'Hide' }).click();
      await sleep(1500);
    }
    const state = view === 'pill' ? 'pill' : 'widget';
    const r = winctl([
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
      `${label}: ${clicks} fast tray clicks, always answering within 1 s`,
      !r.hung,
      `${r.sent} sent, slowest reply ${r.worstMs} ms${r.hung ? ', HUNG' : ''}`,
    );
    if (r.hung) {
      const file = resolve('devtools-out', `hang-${theme}-${view}.txt`);
      const stacks = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          resolve('scripts/devtools/thread-stacks.ps1'),
          '-ProcId',
          String(app.pid),
          '-SymbolPath',
          dirname(EXE),
        ],
        { encoding: 'utf8' },
      );
      writeFileSync(file, stacks);
      console.log(`      thread stacks saved to ${file}`);
      return;
    }
    await sleep(2500); // the last fade and whatever was queued
    // every click toggles, starting from visible: an even number of clicks ends visible
    const wantVisible = clicks % 2 === 0;
    const core = (await app.shell()).state;
    const shown = app.status().visible;
    check(
      `${label}: the end state matches the last click`,
      shown === wantVisible && core === (wantVisible ? state : 'hidden'),
      `window ${shown ? 'shown' : 'hidden'}, core says ${core}`,
    );
    if (shown) {
      const { alpha } = winctl(['-Action', 'alpha', '-Hwnd', String(app.hwnd)]);
      check(`${label}: no fade left stuck`, alpha === 255, `opacity ${alpha}`);
    }
    // and it still works afterwards
    winctl(['-Action', 'tray-click', '-ProcId', String(app.pid)]);
    await sleep(1500);
    check(`${label}: one more click still toggles it`, app.status().visible === !shown);
  } finally {
    await app.stop();
  }
}

let n = 0;
for (const theme of THEMES) {
  // The calendar gets one click more, so that both ends are tested: shown (even) and hidden (odd).
  await run(theme, 'pill', SEED + n++, CLICKS);
  await run(theme, 'widget', SEED + n++, CLICKS + 1);
}
console.log(
  failureCount() ? `\n${failureCount()} check(s) FAILED` : '\nall tray stress checks passed',
);
process.exit(failureCount() ? 1 : 0);
