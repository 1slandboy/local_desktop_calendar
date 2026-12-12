// Shared helpers for scripts that drive the TEST build of the app (cargo feature `test-hooks`).
// The test build keeps its data in a private folder (--data-dir) and uses a private WebView2 profile, so it never
// touches a real install and never collides with a running copy. Nothing here deletes files: scratch folders live
// under devtools-out/ (git-ignored; never test-results/, which Playwright wipes) and are removed by hand.
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

// The scripts' own build (`pnpm build:testdev`), never the hand-test one: two copies with the same identifier would
// hand one's launch to the other (single instance). DGC_TEST_EXE selects another test exe.
export const EXE = resolve(
  process.env.DGC_TEST_EXE ?? 'src-tauri/target-test-dev/release/desktop-glass-calendar.exe',
);

/** The newest change among the files the app is built from. */
function newestSource(paths) {
  let newest = 0;
  for (const p of paths) {
    if (!existsSync(p)) continue;
    const info = statSync(p);
    const time = info.isDirectory()
      ? newestSource(readdirSync(p).map((name) => resolve(p, name)))
      : info.mtimeMs;
    newest = Math.max(newest, time);
  }
  return newest;
}

/** Testing an old build by accident would prove nothing, so the default build must be up to date. */
function assertFresh() {
  if (process.env.DGC_TEST_EXE) return;
  const sources = [
    'src',
    'public',
    'index.html',
    'package.json',
    'src-tauri/src',
    'src-tauri/capabilities',
    'src-tauri/Cargo.toml',
    'src-tauri/build.rs',
    'src-tauri/tauri.conf.json',
    'src-tauri/tauri.testhooks.conf.json',
    'src-tauri/tauri.testdev.conf.json',
  ].map((p) => resolve(p));
  if (!existsSync(EXE) || statSync(EXE).mtimeMs < newestSource(sources)) {
    throw new Error(
      "the scripts' test build is missing or older than the source: pnpm build:testdev",
    );
  }
}
export const SCRATCH = resolve('devtools-out/scratch');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WINCTL = resolve('scripts/devtools/winctl.ps1');
export function winctl(args) {
  const out = execFileSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WINCTL, ...args],
    { encoding: 'utf8', timeout: 60000 },
  )
    .trim()
    .split('\n')
    .pop();
  return JSON.parse(out);
}

let counter = 0;
export function freshDir(label) {
  const dir = resolve(SCRATCH, `${label}-${process.pid}-${++counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Starts the test build. `dataDir` keeps window.json between launches of the same scenario. */
export async function launch({ dataDir, args = [], env = {}, port = 9400 + (counter % 90) } = {}) {
  assertFresh();
  const profile = freshDir('profile');
  // Every launch keeps the core's trace, so a failed check can say which triggers arrived.
  const logFile = env.DGC_TEST_LOG ?? resolve(freshDir('trace'), 'trace.log');
  const failuresAtStart = failures;
  const child = spawn(EXE, ['--data-dir', dataDir, ...args], {
    stdio: 'ignore',
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      DGC_TEST_LOG: logFile,
      ...env,
    },
  });
  const exited = new Promise((r) => child.once('exit', r));
  const app = {
    child,
    exited,
    pid: child.pid,
    port,
    hwnd: 0,
    page: null,
    browser: null,
    status: () => winctl(['-Action', 'status', '-Hwnd', String(app.hwnd)]),
    env: () => winctl(['-Action', 'env', '-Hwnd', String(app.hwnd)]),
    async connect() {
      app.hwnd = winctl(['-Action', 'find-any', '-ProcId', String(child.pid)]).hwnd;
      for (let i = 0; i < 60 && !app.page; i++) {
        try {
          app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
          app.page = app.browser.contexts()[0]?.pages()[0] ?? null;
        } catch {
          await sleep(500);
        }
      }
      if (!app.page) throw new Error('could not reach the page through the debug port');
      await app.page.waitForSelector('main, [role="button"]');
      return app;
    },
    invoke: (cmd, a = {}) =>
      app.page.evaluate(([c, x]) => window.__TAURI_INTERNALS__.invoke(c, x), [cmd, a]),
    shell: () => app.invoke('shell_state'),
    async stop() {
      if (failures > failuresAtStart) {
        try {
          const at = new Date().toISOString();
          console.log(
            `  diagnostics ${at}: foreground ${JSON.stringify(winctl(['-Action', 'fg-info']))}, app ${app.hwnd ? JSON.stringify(app.status()) : 'no window'}`,
          );
          const lines = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n') : [];
          console.log(
            lines
              .filter((l) => /arrange|engage/.test(l))
              .slice(-12)
              .map((l) => `    ${l}`)
              .join('\n'),
          );
        } catch (e) {
          console.log(`  diagnostics failed: ${String(e).split('\n')[0]}`);
        }
      }
      try {
        await app.browser?.close();
      } catch {
        /* already gone */
      }
      if (child.exitCode === null) child.kill();
      await Promise.race([exited, sleep(5000)]);
    },
  };
  return app;
}

/** What a person would see of the window: `points` of 25 show it; `topmost` means always-on-top. */
export const onScreen = (app) => winctl(['-Action', 'on-screen', '-Hwnd', String(app.hwnd)]);
/** The window is on screen and nothing covers any of it. */
export const fullyShown = (app) => {
  const s = onScreen(app);
  return s.visible && s.points === 25;
};

/**
 * How much the panel's colours change when what is behind it changes: the window is moved sideways over the block
 * backdrop, the same points are read again, and it is moved back. Blurred glass changes with the backdrop; an opaque
 * or unblurred panel does not, whatever gradient its own tint has.
 */
export async function backdropResponse(app, shift = -300) {
  const h = String(app.hwnd);
  const [x, y] = app.status().rect;
  const read = () => winctl(['-Action', 'row-colours', '-Hwnd', h]).c;
  const before = read();
  winctl(['-Action', 'move', '-Hwnd', h, '-X', String(x + shift), '-Y', String(y)]);
  await sleep(700);
  const after = read();
  winctl(['-Action', 'move', '-Hwnd', h, '-X', String(x), '-Y', String(y)]);
  await sleep(700);
  return Math.max(...before.map((v, i) => Math.abs(v - after[i])));
}

export async function until(fn, ms = 6000, step = 150) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}

export function readSettings(dataDir) {
  const p = resolve(dataDir, 'window.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

let failures = 0;
export function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
export const failureCount = () => failures;
export const setFailureCount = (n) => {
  failures = n;
};
export const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;
