// RAM and idle CPU of the release build (`pnpm build:measure`: no test hooks, no debug port, the .test.dev
// identifier so the real data folder is never opened) in each state, before and after a run of
// pill <-> widget switches. The release exe cannot be told what to do, so it is driven like a person would:
//   widget -> pill: the window's close request (the X button / Alt+F4),
//   pill -> widget: a second launch (what the Start menu does),
//   widget/pill -> hidden and back: the tray icon's left click.
// It uses the .test.dev data folder (a release build has no --data-dir). No screenshots, no pixel reads.
//   node scripts/devtools/measure-release.mjs [--switches 50]
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sleep, until, winctl } from './harness.mjs';

const args = process.argv.slice(2);
const N = Number(args.includes('--switches') ? args[args.indexOf('--switches') + 1] : 50);
const opt = (name) =>
  args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined;
const EXE = resolve(
  opt('exe') ?? 'src-tauri/target-test-measure/release/desktop-glass-calendar.exe',
);
if (!readFileSync(EXE).includes('app.desktopglasscalendar.test'))
  throw new Error(`refusing to launch ${EXE}: it would use the real data folder`);
const PS = resolve('scripts/devtools/proc-stats.ps1');
const stats = (pid) =>
  JSON.parse(
    execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS, '-RootPid', String(pid)],
      {
        encoding: 'utf8',
        timeout: 60000,
      },
    )
      .trim()
      .split('\n')
      .pop(),
  );
const rows = [];
async function sample(label, pid) {
  await sleep(8000);
  const a = stats(pid);
  await sleep(20000);
  const b = stats(pid);
  const cpu =
    ((b.cpuSeconds - a.cpuSeconds) / 20 / (Number(process.env.NUMBER_OF_PROCESSORS) || 1)) * 100;
  rows.push({
    label,
    mb: b.privateMB,
    cpu,
    procs: b.procs,
    handles: b.handles,
    gdi: b.gdi,
    user: b.user,
  });
  console.log(
    `${label.padEnd(30)} ${String(b.privateMB).padStart(6)} MB   CPU ${cpu.toFixed(2)} %   ${b.procs} processes, ${b.handles} handles, GDI ${b.gdi}, USER ${b.user}`,
  );
}

const app = spawn(EXE, [], { stdio: 'ignore' });
const hwnd = () => winctl(['-Action', 'find-any', '-ProcId', String(app.pid)]).hwnd;
let h = 0;
const rect = () => winctl(['-Action', 'status', '-Hwnd', String(h)]);
const isPill = () => rect().rect[2] < 800;
const second = async () => {
  const p = spawn(EXE, [], { stdio: 'ignore' });
  await Promise.race([new Promise((r) => p.once('exit', r)), sleep(10000)]);
};
const tray = () => winctl(['-Action', 'tray-click', '-ProcId', String(app.pid)]);
try {
  await sleep(4000);
  h = hwnd();
  if (!h) throw new Error('no window');
  // start from the widget, whatever the saved state was
  if (!(await until(() => rect().visible, 8000))) {
    tray();
    await sleep(1500);
  }
  if (isPill()) {
    await second();
    await sleep(1500);
  }
  console.log(`start: ${rect().rect.join('x')} (widget expected)\n--- before the switches`);
  await sample('widget, before', app.pid);
  winctl(['-Action', 'close', '-Hwnd', String(h)]);
  await sleep(1500);
  console.log(`  pill is ${rect().rect.join('x')}`);
  await sample('pill, before', app.pid);
  const clicked = tray();
  await sleep(1500);
  const hiddenNow = !rect().visible;
  console.log(`  tray click ok: ${clicked.ok}, window hidden: ${hiddenNow}`);
  await sample('hidden (tray only), before', app.pid);
  tray();
  await sleep(2500); // shown again as the pill
  console.log(
    `--- ${N} round trips (widget -> pill by close request, pill -> widget by a second launch)`,
  );
  let bad = 0;
  for (let i = 0; i < N; i++) {
    await second();
    await sleep(1100);
    if (isPill()) bad++;
    winctl(['-Action', 'close', '-Hwnd', String(h)]);
    await sleep(1100);
    if (!isPill()) bad++;
    if (i % 10 === 9) console.log(`  ${i + 1}/${N} round trips, ${bad} wrong end states so far`);
  }
  console.log(`  wrong end states: ${bad} of ${2 * N}`);
  // the same order as before: pill, hidden (from the pill), then the widget
  await sample('pill, after', app.pid);
  tray();
  await sleep(1500);
  console.log(`  window hidden: ${!rect().visible}`);
  await sample('hidden (tray only), after', app.pid);
  tray();
  await sleep(2500);
  await second();
  await sleep(1500);
  await sample('widget, after', app.pid);
  const peak = Math.max(...rows.map((r) => r.mb));
  console.log(
    `\npeak ${peak} MB (budget 150 MB): ${peak <= 150 ? 'OK' : 'OVER BUDGET'}; highest idle CPU ${Math.max(...rows.map((r) => r.cpu)).toFixed(2)} %`,
  );
} finally {
  // leave the saved state as the widget, then stop only the process started here
  try {
    if (isPill()) {
      await second();
      await sleep(1000);
    }
  } catch {
    /* window already gone */
  }
  if (app.exitCode === null) app.kill();
}
