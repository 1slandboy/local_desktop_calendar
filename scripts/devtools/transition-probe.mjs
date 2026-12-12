// Timeline of one pill <-> widget transition: what the Rust core does, what the page shows, and what the window does,
// all on one clock. Run it against the TEST build.
//   node scripts/devtools/transition-probe.mjs open|close [theme=glass]
//   open  = pill -> widget          close = widget -> pill
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { freshDir, launch, sleep, until, winctl } from './harness.mjs';

const dir = process.argv[2] ?? 'open';
const theme = process.argv[3] ?? 'glass';
mkdirSync(resolve('devtools-out'), { recursive: true });
const traceFile = resolve('devtools-out', `trace-${Date.now()}.log`);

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
const app = await launch({
  dataDir: freshDir('data'),
  env: { DGC_TEST_THEME: theme, DGC_TEST_LOG: traceFile },
});
try {
  await app.connect();
  await until(() => app.status().visible);
  await sleep(2500);
  winctl(['-Action', 'topmost', '-Hwnd', String(app.hwnd)]);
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
  if (dir === 'open') {
    await app.invoke('collapse');
    await sleep(1500);
  }
  winctl(['-Action', 'topmost', '-Hwnd', String(app.hwnd)]);
  // the page logs what it shows on every animation frame
  await app.page.evaluate(() => {
    window.__tl = [];
    let last = '';
    const tick = () => {
      const root = document.querySelector('main.widget') ?? document.querySelector('.pill');
      const r = root?.getBoundingClientRect();
      const kind = document.querySelector('main.widget')
        ? 'widget'
        : document.querySelector('.pill')
          ? 'pill'
          : 'none';
      const tasks = document.querySelector('aside.tasks')?.getBoundingClientRect();
      const s = [
        kind,
        innerWidth,
        innerHeight,
        r ? Math.round(r.width) : 0,
        r ? Math.round(r.height) : 0,
        tasks ? Math.round(tasks.right) : 0,
      ].join(',');
      if (s !== last) {
        last = s;
        window.__tl.push({ t: performance.timeOrigin + performance.now(), s });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const watch = spawn(
    'powershell',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      resolve('scripts/devtools/winctl.ps1'),
      '-Action',
      'watch',
      '-Hwnd',
      String(app.hwnd),
      '-Seconds',
      '2.5',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let out = '';
  watch.stdout.on('data', (d) => (out += d));
  await sleep(1200); // let the watcher start (PowerShell start-up)
  const t0 = Date.now();
  await app.invoke(dir === 'open' ? 'expand' : 'collapse');
  await new Promise((r) => watch.once('close', r));
  const win = JSON.parse(out.trim().split('\n').pop());
  const tl = await app.page.evaluate(() => window.__tl);
  const rust = existsSync(traceFile)
    ? readFileSync(traceFile, 'utf8')
        .trim()
        .split('\n')
        .map((l) => {
          const i = l.indexOf(' ');
          return { t: Number(l.slice(0, i)), s: l.slice(i + 1) };
        })
        .filter((e) => e.s.startsWith('rust:') && e.t >= t0 - 5)
    : [];

  const events = [
    { t: t0, s: `TRIGGER ${dir === 'open' ? 'expand' : 'collapse'} called` },
    ...rust,
    ...tl
      .filter((e) => e.t >= t0 - 5)
      .map((e) => {
        const [k, iw, ih, rw, rh, tr] = e.s.split(',');
        return {
          t: e.t,
          s: `page   : shows ${k.padEnd(6)} viewport ${iw}x${ih} css px, root ${rw}x${rh}${tr !== '0' ? `, tasks column right edge at ${tr}` : ''}`,
        };
      }),
    ...win
      .filter((e) => e.t >= t0 - 5)
      .map((e, i) => ({
        t: e.t,
        s: `window : ${e.rect[2]}x${e.rect[3]} px at ${e.rect[0]},${e.rect[1]}${e.vis ? '' : ' HIDDEN'}  edge px top ${e.px[0]} right ${e.px[1]} bottom ${e.px[2]} left ${e.px[3]}`,
        size: e.rect.slice(2).join('x'),
        idx: i,
      })),
  ].sort((a, b) => a.t - b.t);
  // print: all page/rust events; window records only when the size changes (first and last of a run) plus a pixel summary
  let lastSize = '';
  for (const e of events) {
    if (e.size !== undefined) {
      if (e.size === lastSize) continue;
      lastSize = e.size;
    }
    console.log(`${String(Math.round(e.t - t0)).padStart(5)} ms  ${e.s}`);
  }
  winctl(['-Action', 'topmost', '-Hwnd', String(app.hwnd)]);
  const [fx, fy, fw, fh] = app.status().rect;
  const after = winctl([
    '-Action',
    'capture',
    '-X',
    String(fx - 30),
    '-Y',
    String(fy - 30),
    '-W',
    String(fw + 60),
    '-H',
    String(fh + 60),
    '-Hwnd',
    String(app.hwnd),
    '-FormHwnd',
    String(formHwnd),
    '-Out',
    resolve(`devtools-out/after-${dir}.png`),
  ]);
  console.log(
    after.refused
      ? 'final capture refused by the guard'
      : `final state captured: devtools-out/after-${dir}.png`,
  );
  // how long is the window at its NEW size while the page still shows the OLD view or the old viewport?
  console.log(`\n(${win.length} window samples, ${tl.length} page changes)`);
} finally {
  await app.stop();
  form.kill();
}
