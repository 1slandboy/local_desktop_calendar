// Fails when the RELEASE build contains test hooks (BUILD_V1.md: test hooks only in test builds).
//
//   node scripts/check-release-hooks.mjs                 scan the release exe, launch the measure build
//   node scripts/check-release-hooks.mjs --runtime-exe <exe>   launch this one instead (must be a .test build)
//   node scripts/check-release-hooks.mjs --static-only   skip launching the app
//   node scripts/check-release-hooks.mjs --expect-hooks <test-exe>   self-test: the TEST build must be flagged
//
// The shell helper (`--shell-helper`, BUILD_V1.md 4.15) is checked at runtime too: asked to answer nonsense through
// the test environment, a release helper must ignore it. The request is refused before the helper looks at any
// folder, so it touches nothing and shows nothing.
// Static: the exe must not contain any test-hook marker string. Runtime: launched with a WebView2
// remote-debugging port requested through the environment, the app must NOT open that port. The real release exe is
// never launched (it would open the real data folder): the runtime part uses `pnpm build:measure`, the same code
// under the .test.dev identifier.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createConnection } from 'node:net';

const args = process.argv.slice(2);
const expectHooks = args.includes('--expect-hooks');
const staticOnly = args.includes('--static-only');
const runtimeArg = args.includes('--runtime-exe')
  ? args[args.indexOf('--runtime-exe') + 1]
  : undefined;
const exeArg =
  args.find((a, i) => i > 0 && args[i - 1] === '--expect-hooks') ??
  args.find((a) => a.endsWith('.exe') && a !== runtimeArg);
const exe = exeArg ?? 'src-tauri/target/release/desktop-glass-calendar.exe';

// Strings that exist only when the `test-hooks` feature is compiled in.
// `test_pick_attachments` attaches files by path without the dialog: it must never reach a release build.
const MARKERS = [
  'DGC_TEST_',
  'test_set_visibility',
  'allow-test-set-visibility',
  // `test_memory_level` reads back WebView2's memory usage target and the changes the core made.
  'test_memory_level',
  'allow-test-memory-level',
  'test_pick_attachments',
  'allow-test-pick-attachments',
  // `test_opened` lists open/show requests that test builds record instead of launching anything.
  'test_opened',
  'allow-test-opened',
  // `test_query_end_session` runs the shutdown-query note flush without shutting Windows down.
  'test_query_end_session',
  'allow-test-query-end-session',
  '--data-dir',
  // The shell helper's fakes (BUILD_V1.md 4.15): fixed paths instead of the dialog, a recorder instead of a launch.
  'DGC_TEST_HELPER_PICK',
  'DGC_TEST_HELPER_RECORD',
  'disable-owner-and-crash',
];

const runtimeExe =
  runtimeArg ??
  (expectHooks ? exe : 'src-tauri/target-test-measure/release/desktop-glass-calendar.exe');

const problems = [];
const notes = [];

if (!existsSync(exe)) {
  console.error(`Executable not found: ${exe}`);
  process.exit(2);
}

// ---- static scan (ASCII and UTF-16LE)
const bytes = readFileSync(exe);
const found = MARKERS.filter(
  (m) => bytes.includes(Buffer.from(m, 'latin1')) || bytes.includes(Buffer.from(m, 'utf16le')),
);
notes.push(
  `static: ${found.length ? `markers present: ${found.join(', ')}` : 'no test-hook markers in the executable'}`,
);
if (!expectHooks && found.length)
  problems.push(`release exe contains test-hook markers: ${found.join(', ')}`);
if (expectHooks && !found.length)
  problems.push('self-test failed: the test build was NOT flagged (static scan is blind)');

// ---- the pipeline must never build the release with the feature
if (!expectHooks) {
  // The release capability must never grant a test-only command (the static scan covers the compiled ACL).
  const caps = readFileSync('src-tauri/capabilities/default.json', 'utf8');
  for (const p of [
    'allow-test-set-visibility',
    'allow-test-memory-level',
    'allow-test-pick-attachments',
    'allow-test-opened',
    'allow-test-query-end-session',
  ])
    if (caps.includes(p)) problems.push(`capabilities/default.json grants ${p}`);
  const wf = '.github/workflows';
  if (existsSync(wf)) {
    for (const f of readdirSync(wf)) {
      for (const line of readFileSync(`${wf}/${f}`, 'utf8').split('\n'))
        if (
          /test-hooks/.test(line) &&
          /\b(tauri build|cargo build|cargo run|build:testexe)\b/.test(line)
        )
          problems.push(`${wf}/${f} builds with test-hooks: ${line.trim()}`);
    }
  }
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  for (const name of ['build', 'tauri']) {
    if (/test-hooks/.test(pkg.scripts?.[name] ?? ''))
      problems.push(`package.json script "${name}" uses test-hooks`);
  }
}

// ---- runtime: the debug port must stay closed in a release build
async function portOpen(port) {
  return new Promise((resolve) => {
    const s = createConnection({ port, host: '127.0.0.1' }, () => {
      s.destroy();
      resolve(true);
    });
    s.on('error', () => resolve(false));
    s.setTimeout(1500, () => {
      s.destroy();
      resolve(false);
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- runtime: the shell helper must ignore the test environment in a release build
function helperIgnoresTestEnv(exePath) {
  const r = spawnSync(exePath, ['--shell-helper'], {
    input: '{"kind":"show","eventId":1,"storedName":"not-a-stored-name","owner":0}\n',
    env: { ...process.env, DGC_TEST_HELPER_END: 'garbled' },
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  const line = (r.stdout ?? '').split('\n')[0].trim();
  return line === '{"reply":"failed","failure":{"why":"badRequest"}}'
    ? 'ignored'
    : line.startsWith('{"reply":"done"')
      ? 'obeyed'
      : `unexpected (${r.error ? r.error.code : `exit ${r.status}`})`;
}

if (!staticOnly) {
  if (!existsSync(runtimeExe)) {
    console.error(`Executable for the runtime check not found: ${runtimeExe} (pnpm build:measure)`);
    process.exit(2);
  }
  if (!readFileSync(runtimeExe).includes('app.desktopglasscalendar.test')) {
    console.error(`Refusing to launch ${runtimeExe}: it would use the real data folder`);
    process.exit(2);
  }
  const port = 9990;
  const env = {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  };
  const app = spawn(runtimeExe, [], { env, stdio: 'ignore' });
  let exited = null;
  app.on('exit', (code) => (exited = code));
  let open = false;
  for (let i = 0; i < 16 && exited === null; i++) {
    await sleep(500);
    if (await portOpen(port)) {
      open = true;
      break;
    }
  }
  await sleep(expectHooks ? 0 : 3000); // give a release build time to (wrongly) open it
  if (!open && exited === null) open = await portOpen(port);
  if (exited !== null) {
    // Not a pass: usually a test-dev copy is still running and single instance handed it the launch.
    problems.push(`runtime: the app exited early (code ${exited}), so the check did not run`);
  } else {
    notes.push(
      `runtime: debug port ${open ? 'OPEN' : 'closed'} although the environment asked for it`,
    );
    if (!expectHooks && open)
      problems.push('release exe opened the WebView2 remote-debugging port');
    if (expectHooks && !open)
      problems.push('self-test failed: the test build did not open the debug port');
  }
  app.kill();

  const helper = helperIgnoresTestEnv(runtimeExe);
  notes.push(`runtime: the shell helper ${helper} the test environment`);
  if (!expectHooks && helper !== 'ignored')
    problems.push(`release shell helper did not ignore the test environment: ${helper}`);
  if (expectHooks && helper !== 'obeyed')
    problems.push(`self-test failed: the test build's shell helper ${helper} the test environment`);
}

for (const n of notes) console.log(n);
if (problems.length) {
  for (const p of problems) console.error(`FAIL: ${p}`);
  process.exit(1);
}
console.log(
  expectHooks
    ? 'self-test ok: the check detects a test build'
    : 'ok: the release build contains no test hooks',
);
