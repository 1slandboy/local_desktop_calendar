// Functional checks of the real shell in the TEST build: visibility, pill, close/minimize, tray toggle, second
// launch, login start, position memory and clamping, glass fallback. No screenshots are taken here.
//   node scripts/devtools/shell-check.mjs
//   (runs on the scripts' own build, `pnpm build:testdev`; DGC_TEST_EXE selects another test exe)
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  EXE,
  check,
  failureCount,
  freshDir,
  fullyShown,
  launch,
  near,
  onScreen,
  readSettings,
  sleep,
  until,
  winctl,
} from './harness.mjs';

const bounds = (st) => ({ x: st.rect[0], y: st.rect[1], w: st.rect[2], h: st.rect[3] });
const log = (m) => console.log(`\n== ${m}`);

async function scenarioFirstRun() {
  log('first run: visible, top-right, native frame clean, glass on');
  const dataDir = freshDir('data');
  const app = await launch({ dataDir });
  try {
    await app.connect();
    const st = await until(async () => {
      const s = app.status();
      return s.visible ? s : null;
    });
    check('window is visible after launch', !!st);
    const { work, dpi } = app.env();
    const s = dpi / 96;
    const b = bounds(app.status());
    check(
      'size is 1200x660 logical',
      near(b.w, 1200 * s) && near(b.h, 660 * s),
      `${b.w}x${b.h} at ${s}x`,
    );
    check(
      '24 px from the work-area top-right',
      near(b.x + b.w, work[0] + work[2] - 24 * s, 3) && near(b.y, work[1] + 24 * s, 3),
      `${b.x},${b.y}`,
    );
    check('not minimized, UI thread responsive', !app.status().iconic && !app.status().hung);
    const style = parseInt(app.status().style, 16);
    check('caption/frame style bits stripped', (style & 0x00c40000) === 0, app.status().style);
    await sleep(1500);
    const info = await app.shell();
    check('state is widget', info.state === 'widget');
    const label = await app.page.locator('[data-build]').textContent();
    check(
      'window shows its build info',
      /test build · [0-9a-z]+.*built \d{4}-\d\d-\d\d/.test(label ?? ''),
      label ?? 'missing',
    );
    check('glass engaged', info.glass === 'on', info.glassDetail);
    check('corner radius 8 (Windows 11)', info.cornerRadius === 8);
    const win = readSettings(dataDir);
    check('window.json written', win?.last_visible === 'widget', JSON.stringify(win?.last_visible));
    check('foreground (opened in front)', !!(await until(() => app.status().foreground, 5000)));
  } finally {
    await app.stop();
  }
}

async function scenarioStates() {
  log('Hide button, pill, close, minimize, tray toggle');
  const dataDir = freshDir('data');
  const app = await launch({ dataDir });
  try {
    await app.connect();
    await until(() => app.status().visible);
    await sleep(1200);
    const { dpi } = app.env();
    const s = dpi / 96;
    const w0 = bounds(app.status());
    await app.page.getByRole('button', { name: 'Hide' }).click();
    await until(async () => (await app.shell()).state === 'pill');
    await sleep(400);
    let b = bounds(app.status());
    check(
      'Hide collapses to a 360x64 pill',
      near(b.w, 360 * s) && near(b.h, 64 * s),
      `${b.w}x${b.h}`,
    );
    check('pill is visible and on screen', app.status().visible);
    await app.page.getByRole('button', { name: 'Open the calendar' }).click();
    await until(async () => (await app.shell()).state === 'widget');
    await sleep(400);
    b = bounds(app.status());
    check(
      'pill click restores the widget size',
      near(b.w, w0.w) && near(b.h, w0.h),
      `${b.w}x${b.h}`,
    );
    check(
      'widget back at the same place',
      near(b.x, w0.x, 3) && near(b.y, w0.y, 3),
      `${b.x},${b.y} vs ${w0.x},${w0.y}`,
    );

    winctl(['-Action', 'close', '-Hwnd', String(app.hwnd)]);
    await until(async () => (await app.shell()).state === 'pill');
    check(
      'close request (Alt+F4 / X) collapses to the pill',
      (await app.shell()).state === 'pill' && app.status().visible,
    );
    check('the app is still running after close', app.child.exitCode === null);

    await app.invoke('expand');
    await until(async () => (await app.shell()).state === 'widget');
    winctl(['-Action', 'minimize', '-Hwnd', String(app.hwnd)]);
    await until(async () => (await app.shell()).state === 'pill');
    await sleep(300);
    check(
      'minimize / Show desktop collapses to the pill, not iconic',
      (await app.shell()).state === 'pill' && !app.status().iconic && app.status().visible,
    );

    await app.invoke('test_set_visibility', { visible: false });
    await sleep(500);
    check(
      'tray left click hides everything',
      !app.status().visible && (await app.shell()).state === 'hidden',
    );
    await app.invoke('test_set_visibility', { visible: true });
    await sleep(600);
    check(
      'tray left click again brings back what was there (pill)',
      app.status().visible && (await app.shell()).state === 'pill',
    );
    check(
      'hidden then shown: caption bits still stripped',
      (parseInt(app.status().style, 16) & 0x00c40000) === 0,
      app.status().style,
    );
  } finally {
    await app.stop();
  }
}

async function scenarioSecondLaunch() {
  log('second launch shows the running app instead of starting another');
  const dataDir = freshDir('data');
  const app = await launch({ dataDir });
  try {
    await app.connect();
    await until(() => app.status().visible);
    await app.invoke('test_set_visibility', { visible: false });
    await sleep(500);
    check('hidden before the second launch', !app.status().visible);
    const second = spawn(EXE, ['--data-dir', dataDir], {
      stdio: 'ignore',
      env: { ...process.env },
    });
    const code = await Promise.race([
      new Promise((r) => second.once('exit', r)),
      sleep(10000).then(() => 'timeout'),
    ]);
    check('second process exits by itself', code !== 'timeout', `exit ${code}`);
    if (code === 'timeout') second.kill();
    await sleep(800);
    check(
      'first app is now visible as the widget',
      app.status().visible && (await app.shell()).state === 'widget',
    );
  } finally {
    await app.stop();
  }
}

async function scenarioLoginStart() {
  log('login start (--autostarted): delayed, no focus steal');
  const dataDir = freshDir('data');
  const app = await launch({
    dataDir,
    args: ['--autostarted'],
    env: { DGC_TEST_LOGIN_DELAY_MS: '12000' },
  });
  try {
    await app.connect();
    check('not shown during the login delay', !app.status().visible);
    const st = await until(() => {
      const s = app.status();
      return s.visible ? s : null;
    }, 20000);
    check('shown after the delay', !!st);
    check('did not take the keyboard focus', st && !st.foreground);
  } finally {
    await app.stop();
  }
}

async function scenarioPersistence() {
  log('position and size are remembered, off-screen drags are clamped, last state is restored');
  const dataDir = freshDir('data');
  let app = await launch({ dataDir });
  let moved;
  try {
    await app.connect();
    await until(() => app.status().visible);
    await sleep(1200);
    const { work, dpi } = app.env();
    const s = dpi / 96;
    const b = bounds(app.status());
    winctl([
      '-Action',
      'move',
      '-Hwnd',
      String(app.hwnd),
      '-X',
      String(work[0] + 200),
      '-Y',
      String(work[1] + 150),
    ]);
    await sleep(1000);
    moved = bounds(app.status());
    check(
      'moved window is left where it was dropped',
      near(moved.x, work[0] + 200, 2) && near(moved.y, work[1] + 150, 2),
      `${moved.x},${moved.y}`,
    );
    // drag mostly off the right edge: the shell pulls it back inside with a margin
    winctl([
      '-Action',
      'move',
      '-Hwnd',
      String(app.hwnd),
      '-X',
      String(work[0] + work[2] - 100),
      '-Y',
      String(work[1] + work[3] - 60),
    ]);
    await sleep(1300);
    const c = bounds(app.status());
    check(
      'clamped inside the work area (8 px margin)',
      c.x + c.w <= work[0] + work[2] - 8 * s + 2 &&
        c.y + c.h <= work[1] + work[3] - 8 * s + 2 &&
        c.x >= work[0] &&
        c.y >= work[1],
      `${c.x},${c.y} ${c.w}x${c.h}`,
    );
    winctl([
      '-Action',
      'move',
      '-Hwnd',
      String(app.hwnd),
      '-X',
      String(work[0] + 200),
      '-Y',
      String(work[1] + 150),
    ]);
    await sleep(1000);
    moved = bounds(app.status());
    check('window.json has the widget placement', !!readSettings(dataDir)?.widget);
    void b;
  } finally {
    await app.stop();
  }
  app = await launch({ dataDir });
  try {
    await app.connect();
    await until(() => app.status().visible);
    await sleep(800);
    const b = bounds(app.status());
    check(
      'relaunch restores the same position and size',
      near(b.x, moved.x, 3) && near(b.y, moved.y, 3) && near(b.w, moved.w) && near(b.h, moved.h),
      `${b.x},${b.y} ${b.w}x${b.h} vs ${moved.x},${moved.y} ${moved.w}x${moved.h}`,
    );
    await app.page.getByRole('button', { name: 'Hide' }).click();
    await until(async () => (await app.shell()).state === 'pill');
    await sleep(900);
  } finally {
    await app.stop();
  }
  app = await launch({ dataDir });
  try {
    await app.connect();
    await until(() => app.status().visible);
    await sleep(800);
    check(
      'relaunch comes back as the pill when it was left as the pill',
      (await app.shell()).state === 'pill',
    );
  } finally {
    await app.stop();
  }
}

async function scenarioFallback() {
  log('glass fallback: opaque tint when the backdrop is not engaged');
  const dataDir = freshDir('data');
  const app = await launch({ dataDir, env: { DGC_TEST_FORCE_GLASS_OFF: '1' } });
  try {
    await app.connect();
    await until(() => app.status().visible);
    await sleep(1200);
    const info = await app.shell();
    check('core reports glass off', info.glass === 'off', info.glassDetail);
    const bg = await app.page
      .locator('main.widget')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    check('page draws the opaque tint', /0\.96\)$/.test(bg), bg);
  } finally {
    await app.stop();
  }
}

// What the person at the desk sees. A full-screen window stands for "whatever you are working in"; nothing here raises
// the app before looking at it.
async function scenarioSeenOnScreen() {
  log('on screen and not covered: login start, other windows, tray clicks, tray Quit');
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
  const workElsewhere = async () => {
    winctl(['-Action', 'notopmost', '-Hwnd', String(formHwnd)]);
    winctl(['-Action', 'activate', '-Hwnd', String(formHwnd)]);
    await sleep(400);
  };
  const dataDir = freshDir('data');
  let app;
  const trayClick = async () => {
    winctl(['-Action', 'tray-click', '-ProcId', String(app.pid)]);
    await sleep(1800);
  };
  const state = async () => (await app.shell()).state;
  const seen = () => JSON.stringify(onScreen(app));
  try {
    await workElsewhere();
    app = await launch({
      dataDir,
      args: ['--autostarted'],
      env: { DGC_TEST_LOGIN_DELAY_MS: '5000' },
    });
    await app.connect();
    await workElsewhere(); // during the login delay, as a person would
    await until(() => app.status().visible, 12000);
    await sleep(2500); // past the glass wake-up
    check('login start: shown on top of the other window', fullyShown(app), seen());
    check('login start: the other window keeps the focus', !onScreen(app).focused);
    check('login start: not always-on-top', !onScreen(app).topmost);

    // A person clicks in the window they were already working in: it has the focus, so only a real click says
    // whether that brings it above the widget.
    const { work } = app.env();
    const click = winctl([
      '-Action',
      'click',
      '-Hwnd',
      String(formHwnd),
      '-X',
      String(work[0] + 120),
      '-Y',
      String(work[1] + work[3] - 120),
    ]);
    await sleep(600);
    check(
      'a click in the window that already had the focus leaves the widget on top (accepted, BUILD_V1.md 4.12)',
      click.ok && fullyShown(app) && !onScreen(app).topmost,
      `clicked: ${click.ok}, ${seen()}`,
    );
    // Switching away and back (which moves the focus) covers it, as with any window; the rest builds on that.
    winctl(['-Action', 'activate', '-Hwnd', String(app.hwnd)]);
    await workElsewhere();
    check('a window you switch to covers the widget', onScreen(app).points === 0, seen());
    await trayClick();
    check(
      'tray click on a covered widget brings it forward',
      fullyShown(app) && (await state()) === 'widget',
      seen(),
    );
    check('and it is still not always-on-top', !onScreen(app).topmost);
    await trayClick();
    check(
      'tray click on a widget that is on top hides it',
      !app.status().visible && (await state()) === 'hidden',
    );
    await trayClick();
    check(
      'tray click again shows it in front',
      fullyShown(app) && (await state()) === 'widget',
      seen(),
    );

    // only part of it covered
    await workElsewhere();
    const [x, , w] = app.status().rect;
    winctl(['-Action', 'move', '-Hwnd', String(formHwnd), '-X', String(x + w - 300), '-Y', '0']);
    await sleep(600);
    const part = onScreen(app).points;
    check('a window over one side covers part of it', part > 0 && part < 25, seen());
    await trayClick();
    check(
      'tray click on a partly covered widget brings it forward',
      fullyShown(app) && (await state()) === 'widget',
      seen(),
    );
    winctl(['-Action', 'move', '-Hwnd', String(formHwnd), '-X', '0', '-Y', '0']);

    await app.page.getByRole('button', { name: 'Hide' }).click();
    await until(async () => (await state()) === 'pill');
    await sleep(900);
    await workElsewhere();
    check('a window covers the pill', onScreen(app).points === 0, seen());
    await trayClick();
    check(
      'tray click on a covered pill brings the pill forward',
      fullyShown(app) && (await state()) === 'pill',
      seen(),
    );

    // the tray menu's Quit (the command id depends on whether the separator takes one)
    await app.browser.close();
    for (const id of [1002, 1003]) {
      if (app.child.exitCode !== null) break;
      winctl(['-Action', 'tray-menu', '-ProcId', String(app.pid), '-X', String(id)]);
      await Promise.race([app.exited, sleep(3000)]);
    }
    check('tray Quit ends the app', app.child.exitCode !== null);
    const lines = readFileSync(resolve(dataDir, 'app.log'), 'utf8').trim().split('\n');
    check('app.log: the login start is recorded', / start \(at login\)$/.test(lines[0]), lines[0]);
    check(
      'app.log: tray Quit is recorded',
      lines.some((l) => l.endsWith(' tray Quit chosen')) &&
        lines.at(-1).endsWith(' exit: tray Quit'),
      lines.slice(-2).join(' | '),
    );
  } finally {
    await app?.stop();
    form.kill();
  }
}

for (const run of [
  scenarioFirstRun,
  scenarioStates,
  scenarioSecondLaunch,
  scenarioLoginStart,
  scenarioPersistence,
  scenarioFallback,
  scenarioSeenOnScreen,
].filter((s) => !process.env.DGC_CHECK_ONLY || s.name === process.env.DGC_CHECK_ONLY)) {
  try {
    await run();
  } catch (e) {
    check(`${run.name} crashed`, false, String(e).split('\n')[0]);
  }
}
console.log(failureCount() ? `\n${failureCount()} check(s) FAILED` : '\nall shell checks passed');
process.exit(failureCount() ? 1 : 0);
