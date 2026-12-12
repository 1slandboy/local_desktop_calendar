// RAM and idle CPU of the app in each state (BUILD_V1.md section 9). Uses the TEST build so the states can be
// driven; the debug connection is closed before measuring, so the numbers are those of a normal run.
//   node scripts/devtools/measure.mjs [--hidden-minutes 10] [--release]
// --release additionally measures the real release exe in its default (widget) state.
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';
import { resolve } from 'node:path';
import { EXE, freshDir, launch, sleep, until } from './harness.mjs';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const hiddenMinutes = Number(args[args.indexOf('--hidden-minutes') + 1] || 10);
const PS = resolve('scripts/devtools/proc-stats.ps1');
export const stats = (pid) =>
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

async function sample(label, pid, waitMs) {
  await sleep(waitMs);
  const a = stats(pid);
  await sleep(20000);
  const b = stats(pid);
  const cpuPct =
    ((b.cpuSeconds - a.cpuSeconds) / 20 / (Number(process.env.NUMBER_OF_PROCESSORS) || 1)) * 100;
  console.log(
    `${label.padEnd(34)} ${String(b.privateMB).padStart(6)} MB private   CPU ${cpuPct.toFixed(2)} %   ${b.procs} processes, ${b.handles} handles`,
  );
  return b;
}

const results = [];
const app = await launch({ dataDir: freshDir('data'), port: 9555 });
try {
  await app.connect();
  await until(() => app.status().visible);
  await app.browser.close(); // measure without the debug connection
  const pid = app.pid;
  results.push(await sample('widget visible, 30 s', pid, 28000));
  results.push(await sample('widget visible, 2 min', pid, 70000));
  // switch states through a short debug connection
  const drive = async (fn) => {
    app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${app.port}`);
    app.page = app.browser.contexts()[0].pages()[0];
    await fn();
    await app.browser.close();
  };
  await drive(() => app.invoke('collapse'));
  results.push(await sample('pill visible, 30 s', pid, 28000));
  await drive(() => app.invoke('test_set_visibility', { visible: false }));
  results.push(await sample('hidden (tray only), 30 s', pid, 28000));
  if (hiddenMinutes > 1)
    results.push(
      await sample(`hidden (tray only), ${hiddenMinutes} min`, pid, hiddenMinutes * 60000 - 60000),
    );
} finally {
  await app.stop();
}
const peak = Math.max(...results.map((r) => r.privateMB));
console.log(`\npeak ${peak} MB (budget 150 MB): ${peak <= 150 ? 'OK' : 'OVER BUDGET'}`);

if (args.includes('--release')) {
  // Never the real release exe: it would open the real data folder.
  const rel = resolve('src-tauri/target-test-measure/release/desktop-glass-calendar.exe');
  const child = spawn(rel, [], { stdio: 'ignore' });
  try {
    await sleep(3000);
    await sample('RELEASE exe widget, 30 s', child.pid, 25000);
    await sample('RELEASE exe widget, 2 min', child.pid, 70000);
  } finally {
    child.kill();
  }
}
void EXE;
process.exit(peak <= 150 ? 0 : 1);
