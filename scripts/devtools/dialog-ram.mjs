// Private working set before, during and after the Windows file dialog (BUILD_V1.md section 6, step 5). Uses the test
// build with a fresh temporary data folder. The dialog is the real one; without --manual it is opened and then closed
// (cancelled) by this script, three times. With --manual a person uses it (browse, pick a file, press Open or Cancel)
// and closes the app's test window when done. No screenshots; only counts are printed, never file names.
//   node scripts/devtools/dialog-ram.mjs [--manual]
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { freshDir, launch, sleep, until, winctl } from './harness.mjs';

const MANUAL = process.argv.includes('--manual');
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
const report = (label, pid) => {
  const s = stats(pid);
  console.log(
    `${label.padEnd(34)} ${String(s.privateMB).padStart(6)} MB  ${s.procs} processes  ${s.handles} handles`,
  );
  return s.privateMB;
};

const app = await launch({ dataDir: freshDir('data') });
const open = () =>
  app.page.evaluate(() => {
    window.__pick = window.__TAURI_INTERNALS__
      .invoke('pick_attachments')
      .then((r) => ({ files: r.files.length, skipped: r.skipped.length }));
  });
const result = () => app.page.evaluate(() => window.__pick);

try {
  await app.connect();
  await until(() => app.status().visible);
  await sleep(20000);
  const before = report('before the dialog', app.pid);
  if (MANUAL) {
    console.log('Opening the dialog: browse, pick a file or cancel. Waiting...');
    await open();
    const r = await result();
    console.log(`dialog closed: ${r.files} chosen, ${r.skipped} skipped`);
    await sleep(10000);
    const soon = report('10 s after it closed', app.pid);
    await sleep(60000);
    const later = report('70 s after it closed', app.pid);
    console.log(
      `added: ${(soon - before).toFixed(1)} MB after 10 s, ${(later - before).toFixed(1)} MB after 70 s`,
    );
  } else {
    for (let i = 1; i <= 3; i++) {
      await open();
      const dialog = winctl(['-Action', 'wait-window', '-Title', 'Attach files']).hwnd;
      if (!dialog) throw new Error('the dialog did not appear');
      await sleep(5000);
      report(`dialog ${i} open`, app.pid);
      winctl(['-Action', 'close', '-Hwnd', String(dialog)]);
      await result();
      await sleep(10000);
      report(`10 s after closing dialog ${i}`, app.pid);
    }
    await sleep(60000);
    const later = report('70 s after the last close', app.pid);
    console.log(`added after three dialogs: ${(later - before).toFixed(1)} MB`);
  }
} finally {
  await app.stop();
}
