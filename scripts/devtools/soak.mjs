// Memory soak: cycles the window through hide/show, pill/widget, resize and move for a while and records, every
// minute, private working set, handles and GDI/USER objects (CSV in devtools-out/soak-*.csv).
//   node scripts/devtools/soak.mjs --minutes 20       dense run (default)
//   node scripts/devtools/soak.mjs --hours 8          long run
// Pass rule (after a 10-minute warm-up): memory slope <= 2 MB/hour, handle/GDI/USER counts flat within +-5 of
// the warm-up value (handles +-25: WebView2 children come and go), peak under 150 MB.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { freshDir, launch, sleep, until, winctl } from './harness.mjs';

const args = process.argv.slice(2);
const val = (name) => args[args.indexOf(name) + 1];
const minutes = args.includes('--hours')
  ? Number(val('--hours')) * 60
  : Number(val('--minutes') || 20);
const WARMUP = Math.min(10, Math.floor(minutes / 3));
const PS = resolve('scripts/devtools/proc-stats.ps1');
const stats = (pid) =>
  JSON.parse(
    execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS, '-RootPid', String(pid)],
      { encoding: 'utf8', timeout: 60000 },
    )
      .trim()
      .split('\n')
      .pop(),
  );

mkdirSync(resolve('devtools-out'), { recursive: true });
const csv = resolve('devtools-out', `soak-${Date.now()}.csv`);
writeFileSync(csv, 'minute,privateMB,handles,gdi,user,procs\n');

const app = await launch({ dataDir: freshDir('data'), port: 9560 });
const rows = [];
try {
  await app.connect();
  await until(() => app.status().visible);
  await sleep(2000);
  const { work } = app.env();
  let cycle = 0;
  const end = Date.now() + minutes * 60000;
  let nextSample = Date.now();
  let minute = 0;
  while (Date.now() < end) {
    // one cycle of everything the user can do to the shell
    await app.page.getByRole('button', { name: 'Hide' }).click();
    await sleep(400);
    await app.page.getByRole('button', { name: 'Open the calendar' }).click();
    await sleep(400);
    winctl([
      '-Action',
      'move',
      '-Hwnd',
      String(app.hwnd),
      '-X',
      String(work[0] + 100 + (cycle % 5) * 40),
      '-Y',
      String(work[1] + 60 + (cycle % 4) * 30),
    ]);
    await sleep(700);
    await app.invoke('test_set_visibility', { visible: false });
    await sleep(300);
    await app.invoke('test_set_visibility', { visible: true });
    await sleep(900);
    if (cycle % 4 === 0)
      winctl(['-Action', 'sweep', '-Hwnd', String(app.hwnd), '-Mode', 'resize', '-Seconds', '1.5']);
    cycle++;
    if (Date.now() >= nextSample) {
      const s = stats(app.pid);
      rows.push({ minute, ...s });
      appendFileSync(csv, `${minute},${s.privateMB},${s.handles},${s.gdi},${s.user},${s.procs}\n`);
      console.log(
        `min ${String(minute).padStart(4)}  ${String(s.privateMB).padStart(6)} MB  handles ${s.handles}  gdi ${s.gdi}  user ${s.user}  procs ${s.procs}  (cycle ${cycle})`,
      );
      minute++;
      nextSample += 60000;
    }
    await sleep(1500);
  }
} finally {
  await app.stop();
}

const after = rows.filter((r) => r.minute >= WARMUP);
if (after.length < 3) {
  console.log('run too short to judge');
  process.exit(2);
}
// least-squares slope of memory over time, in MB per hour
const n = after.length;
const mx = after.reduce((a, r) => a + r.minute, 0) / n;
const my = after.reduce((a, r) => a + r.privateMB, 0) / n;
const slope =
  (after.reduce((a, r) => a + (r.minute - mx) * (r.privateMB - my), 0) /
    after.reduce((a, r) => a + (r.minute - mx) ** 2, 0)) *
  60;
const base = after[0];
const drift = (key) => Math.max(...after.map((r) => Math.abs(r[key] - base[key])));
const peak = Math.max(...rows.map((r) => r.privateMB));
const checks = [
  [`memory slope ${slope.toFixed(2)} MB/h (limit 2)`, slope <= 2],
  [`GDI drift ${drift('gdi')} (limit 5)`, drift('gdi') <= 5],
  [`USER drift ${drift('user')} (limit 5)`, drift('user') <= 5],
  [`handle drift ${drift('handles')} (limit 25)`, drift('handles') <= 25],
  [`peak ${peak} MB (limit 150)`, peak < 150],
];
for (const [t, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${t}`);
console.log(`csv: ${csv}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
