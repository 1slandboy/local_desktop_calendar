// Scripted resize measurement: while the window is resized in a tight loop, how often does the page (or the pixels at the
// window's edges) lag behind the window? One guarded capture is taken first, so the pixel reads below only ever see the
// test backdrop and the app window; no image is saved by the probe itself.
//   node scripts/devtools/resize-probe.mjs [theme=glass] [seconds=6] [width|both]
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { freshDir, launch, sleep, until, winctl } from './harness.mjs';

const theme = process.argv[2] ?? 'glass';
const seconds = Number(process.argv[3] ?? 6);
const mode = process.argv[4] ?? 'both';
mkdirSync(resolve('devtools-out'), { recursive: true });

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
winctl(['-Action', 'topmost', '-Hwnd', String(formHwnd)]);
const app = await launch({ dataDir: freshDir('data'), env: { DGC_TEST_THEME: theme } });
try {
  await app.connect();
  await until(() => app.status().visible);
  await sleep(2500);
  winctl(['-Action', 'topmost', '-Hwnd', String(app.hwnd)]);
  await sleep(400);
  const [x, y, w, h] = app.status().rect;
  const guard = winctl([
    '-Action',
    'capture',
    '-X',
    String(x - 40),
    '-Y',
    String(y - 40),
    '-W',
    String(w + 80),
    '-H',
    String(h + 80),
    '-Hwnd',
    String(app.hwnd),
    '-FormHwnd',
    String(formHwnd),
    '-Out',
    resolve('devtools-out/probe-guard.png'),
  ]);
  if (guard.refused) throw new Error('guard refused: ' + guard.intruders.join(', '));
  const dpr = await app.page.evaluate(() => devicePixelRatio);

  // The page logs its own width on every animation frame (no debug call is needed while the window is being resized).
  await app.page.evaluate(() => {
    window.__log = [];
    const tick = () => {
      window.__log.push([
        performance.timeOrigin + performance.now(),
        Math.round(innerWidth * devicePixelRatio),
        Math.round(innerHeight * devicePixelRatio),
      ]);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  let samples = [];
  const frames = winctl([
    '-Action',
    'resize-probe',
    '-Hwnd',
    String(app.hwnd),
    '-Seconds',
    String(seconds),
    '-Mode',
    mode,
  ]);
  samples = (await app.page.evaluate(() => window.__log)).map(([t, w, h]) => ({ t, w, h }));

  const isGray = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) < 14;
  const grayR = frames.filter((f) => isGray(f.right)).length;
  const grayB = frames.filter((f) => isGray(f.bottom)).length;
  const childLag = frames.filter((f) => f.cw !== f.w || f.ch !== f.h).length;
  const rwLag = frames.filter((f) => Math.abs(f.rw - f.w) > 1 || Math.abs(f.rh - f.h) > 1).length;
  // a see-through gap: the pixel just inside the edge equals the backdrop just outside it (no tint, no page)
  const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 10);
  const gapR = frames.filter((f) => same(f.right, f.outR)).length;
  const gapB = frames.filter((f) => same(f.bottom, f.outB)).length;
  // the page's 1 px border should sit exactly on the window's right edge: brighter than the pixel 3 px inside it
  const lum = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
  const borderOff = frames.filter((f) => lum(f.edge) - lum(f.right) < 12).length;
  const white = frames.filter((f) => f.right.every((v) => v > 235)).length;
  // page vs window: the window size in force at each page sample (latest window log entry before it)
  let j = 0;
  let mism = 0;
  let worst = 0;
  const lagMs = [];
  for (const s of samples) {
    while (j + 1 < frames.length && frames[j + 1].t <= s.t) j++;
    const f = frames[j];
    if (!f || f.t > s.t) continue;
    const dw = Math.abs(f.w - s.w);
    const dh = Math.abs(f.h - s.h);
    if (dw > 1 || dh > 1) {
      mism++;
      worst = Math.max(worst, dw, dh);
    }
    lagMs.push(s.t - f.t);
  }
  const gaps = samples.slice(1).map((x, i) => x.t - samples[i].t);
  const maxGap = Math.max(0, ...gaps);
  if (process.env.PROBE_DUMP)
    for (const f of frames.slice(20, 20 + Number(process.env.PROBE_DUMP)))
      console.log(
        `  win ${f.w}x${f.h} child ${f.cw}x${f.ch} render ${f.rw}x${f.rh} right ${f.right} outR ${f.outR} bottom ${f.bottom} outB ${f.outB}`,
      );
  const pct = (n, d) => ((100 * n) / Math.max(1, d)).toFixed(1) + ' %';
  console.log(
    `theme=${theme} dpr=${dpr} mode=${mode} ${seconds}s: ${frames.length} resize steps, ${samples.length} page samples`,
  );
  console.log(
    `  see-through gap, right edge : ${gapR}/${frames.length} steps (${pct(gapR, frames.length)})`,
  );
  console.log(
    `  see-through gap, bottom edge: ${gapB}/${frames.length} steps (${pct(gapB, frames.length)})`,
  );
  console.log(`  render-widget size != window size (+-1): ${rwLag}/${frames.length} steps`);
  void white;
  console.log(
    `  page border NOT on the window's right edge: ${borderOff}/${frames.length} steps (${pct(borderOff, frames.length)})`,
  );
  console.log(
    `  gray at right edge : ${grayR}/${frames.length} steps (${pct(grayR, frames.length)})`,
  );
  console.log(
    `  gray at bottom edge: ${grayB}/${frames.length} steps (${pct(grayB, frames.length)})`,
  );
  console.log(
    `  WebView child size != window size: ${childLag}/${frames.length} steps (${pct(childLag, frames.length)})`,
  );
  console.log(
    `  page animation frames: ${samples.length} in ${seconds}s (${(samples.length / seconds).toFixed(0)} fps), longest stall ${maxGap.toFixed(0)} ms`,
  );
  console.log(
    `  page size != window size: ${mism}/${samples.length} samples (${pct(mism, samples.length)}), worst gap ${worst} px`,
  );
} finally {
  await app.stop();
  form.kill();
}
