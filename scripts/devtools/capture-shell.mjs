// Guarded close-up captures of the real shell (test build) in all four themes: the top edge and the four corners,
// with edge luminance profiles. The app window is placed over a full-screen test backdrop, and the capture action
// in winctl.ps1 REFUSES to save anything if another window is inside the rectangle (CLAUDE.md capture rule).
//   node scripts/devtools/capture-shell.mjs [glass white black washi]
// Output (git-ignored): devtools-out/captures/<theme>-{window,corners,top}.png
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { freshDir, launch, sleep, until, winctl } from './harness.mjs';

const OUT = resolve('devtools-out/captures');
mkdirSync(OUT, { recursive: true });
const themes = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['glass', 'white', 'black', 'washi'];
const ACTIVE = process.env.DGC_CAPTURE_ACTIVE === '1';
const PILL = process.env.DGC_CAPTURE_PILL === '1';
const EDITOR = process.env.DGC_CAPTURE_EDITOR === '1';
// DGC_CAPTURE_CARD=1 (with the seed): the summary card of a seeded event is open ("-card" suffix).
const CARD = process.env.DGC_CAPTURE_CARD === '1';
const SUFFIX = PILL ? '-pill' : EDITOR ? '-editor' : CARD ? '-card' : '';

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
const raise = () => {
  winctl(['-Action', 'topmost', '-Hwnd', String(formHwnd)]);
  winctl(['-Action', 'activate', '-Hwnd', String(formHwnd)]);
};
raise();

/** A few fictional events around today, so a capture shows the views with content (DGC_CAPTURE_SEED=1). */
async function seed(app) {
  const key = (n) => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).toLocaleDateString('en-CA');
  };
  const timed = (day, from, to, title, calendarId) => ({
    calendarId,
    title,
    allDay: false,
    start: `${key(day)}T${from}`,
    end: `${key(day)}T${to}`,
    tzStart: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const allDay = (from, to, title, calendarId) => ({
    calendarId,
    title,
    allDay: true,
    start: key(from),
    end: key(to),
  });
  for (const input of [
    allDay(0, 0, 'Sample review', 1),
    timed(0, '09:30', '10:00', 'Sample stand-up', 1),
    timed(0, '12:30', '13:30', 'Sample lunch', 2),
    timed(0, '19:00', '21:00', 'Sample dinner', 3),
    allDay(2, 4, 'Sample trip', 4),
    timed(-3, '10:00', '11:00', 'Sample check-up', 2),
  ])
    await app.invoke('create_event', { input });
}

const browser = await chromium.launch();
const scratch = await browser.newPage();
await scratch.setContent('<canvas></canvas>');
let failed = false;

for (const theme of themes) {
  const app = await launch({ dataDir: freshDir('data'), env: { DGC_TEST_THEME: theme } });
  try {
    await app.connect();
    await until(() => app.status().visible);
    if (process.env.DGC_CAPTURE_SEED === '1') await seed(app);
    // DGC_CAPTURE_EDITOR=1: with the event editor open on a new event (files get an "-editor" suffix).
    if (EDITOR) await app.page.getByRole('button', { name: 'New event', exact: true }).click();
    if (CARD) {
      await sleep(800); // the seeded events are drawn
      await app.page.locator('.chip', { hasText: 'Sample review' }).first().click();
    }
    await sleep(Number(process.env.DGC_CAPTURE_WAIT_MS ?? 1800)); // glass wake-up + entry animation
    if (PILL) {
      await app.page.getByRole('button', { name: 'Hide' }).click();
      await sleep(2000);
    }
    const dpr = await app.page.evaluate(() => devicePixelRatio);
    // The window stays exactly where the shell put it (moving or re-showing it from outside would change what is
    // being measured). The capture rectangle follows it.
    const [wx, wy, W, H] = app.status().rect;
    winctl(['-Action', 'topmost', '-Hwnd', String(app.hwnd)]);
    // The widget stays above the backdrop; the backdrop becomes the active window so the widget is inactive.
    if (!ACTIVE) {
      for (let i = 0; i < 6 && app.status().foreground; i++) {
        winctl(['-Action', 'activate', '-Hwnd', String(formHwnd)]);
        await sleep(300);
        winctl(['-Action', 'topmost', '-Hwnd', String(app.hwnd)]);
        await sleep(400);
      }
    }
    if (process.env.DGC_CAPTURE_POKE === '1') {
      winctl(['-Action', 'hideshow', '-Hwnd', String(app.hwnd)]);
      await sleep(1500);
    }
    const info = await app.shell();
    console.log(`  foreground at capture: ${app.status().foreground}`);
    const file = resolve(OUT, `${theme}${SUFFIX}-window.png`);
    const res = winctl([
      '-Action',
      'capture',
      '-X',
      String(wx - 40),
      '-Y',
      String(wy - 40),
      '-W',
      String(W + 80),
      '-H',
      String(H + 80),
      '-Hwnd',
      String(app.hwnd),
      '-FormHwnd',
      String(formHwnd),
      '-Out',
      file,
    ]);
    if (res.refused) {
      console.log(
        `${theme}: capture REFUSED by the guard (${res.intruders.join(', ')}); nothing saved`,
      );
      failed = true;
      continue;
    }
    const out = await scratch.evaluate(
      async ([b64, W, H]) => {
        const img = await new Promise((r) => {
          const i = new Image();
          i.onload = () => r(i);
          i.src = 'data:image/png;base64,' + b64;
        });
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(img, 0, 0);
        const lum = (px, py) => {
          const d = x.getImageData(px, py, 1, 1).data;
          return Math.round(0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2]);
        };
        const prof = { top: [], left: [], bottom: [], right: [] };
        for (let k = -4; k <= 12; k++) {
          prof.top.push(lum(40 + (W >> 1), 40 + k));
          prof.left.push(lum(40 + k, 40 + (H >> 1)));
          prof.bottom.push(lum(40 + (W >> 1), 40 + H - 1 - k));
          prof.right.push(lum(40 + W - 1 - k, 40 + (H >> 1)));
        }
        // Is the backdrop really blurred through the panel? Along a clean row inside the padding the luminance follows
        // the backdrop colours when it is, and is constant when the backdrop is flat.
        let lo = 255;
        let hi = 0;
        for (let px = 60; px < W - 60; px += 6) {
          const v = lum(40 + px, 40 + 12);
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
        prof.interiorRange = hi - lo;
        // corner close-ups: 40x40 px around each corner, 5x, nearest neighbour, in a 2x2 sheet
        const S = 5;
        const R = 40;
        const sheet = document.createElement('canvas');
        sheet.width = R * S * 2 + 8;
        sheet.height = R * S * 2 + 8;
        const sx = sheet.getContext('2d');
        sx.imageSmoothingEnabled = false;
        sx.fillStyle = '#f0f';
        sx.fillRect(0, 0, sheet.width, sheet.height);
        const corners = [
          [40 - 8, 40 - 8],
          [40 + W - R + 8, 40 - 8],
          [40 - 8, 40 + H - R + 8],
          [40 + W - R + 8, 40 + H - R + 8],
        ];
        corners.forEach(([cx, cy], n) =>
          sx.drawImage(
            c,
            cx,
            cy,
            R,
            R,
            (n % 2) * (R * S + 8),
            (n >> 1) * (R * S + 8),
            R * S,
            R * S,
          ),
        );
        // top edge strip: 90x20 px around the top middle, 8x
        const strip = document.createElement('canvas');
        strip.width = 90 * 8;
        strip.height = 20 * 8;
        const tx = strip.getContext('2d');
        tx.imageSmoothingEnabled = false;
        tx.drawImage(c, 40 + (W >> 1) - 45, 40 - 8, 90, 20, 0, 0, strip.width, strip.height);
        return {
          prof,
          corners: sheet.toDataURL('image/png').split(',')[1],
          top: strip.toDataURL('image/png').split(',')[1],
        };
      },
      [readFileSync(file).toString('base64'), W, H],
    );
    writeFileSync(
      resolve(OUT, `${theme}${SUFFIX}-corners.png`),
      Buffer.from(out.corners, 'base64'),
    );
    writeFileSync(resolve(OUT, `${theme}${SUFFIX}-top.png`), Buffer.from(out.top, 'base64'));
    console.log(
      `\n${theme}: glass=${info.glass} radius=${info.cornerRadius} dpr=${dpr}${ACTIVE ? ' (active)' : ' (inactive)'}`,
    );
    console.log('  luminance from 4 px outside the edge to 12 px inside (-4..12):');
    console.log(
      `  interior luminance range along the top padding row: ${out.prof.interiorRange} (0 = flat, no blur)`,
    );
    for (const k of ['top', 'left', 'bottom', 'right'])
      console.log('   ', k.padEnd(6), out.prof[k].map((v) => String(v).padStart(3)).join(' '));
  } catch (e) {
    console.log(`${theme}: ERROR ${String(e.message ?? e).split('\n')[0]}`);
    failed = true;
  } finally {
    await app.stop();
  }
}
await browser.close();
form.kill();
console.log(`\ncaptures in ${OUT}`);
process.exit(failed ? 1 : 0);
