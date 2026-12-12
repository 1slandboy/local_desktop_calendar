// Fails when the RELEASE build contains test hooks (BUILD_V1.md: test hooks only in test builds).
//
//   node scripts/check-release-hooks.mjs                 check the release exe
//   node scripts/check-release-hooks.mjs --static-only   skip launching the app
//   node scripts/check-release-hooks.mjs --expect-hooks <test-exe>   self-test: the TEST build must be flagged
//
// Static: the exe must not contain any test-hook marker string. Runtime: launched with a WebView2
// remote-debugging port requested through the environment, the app must NOT open that port.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createConnection } from 'node:net';

const args = process.argv.slice(2);
const expectHooks = args.includes('--expect-hooks');
const staticOnly = args.includes('--static-only');
const exeArg =
  args.find((a, i) => i > 0 && args[i - 1] === '--expect-hooks') ??
  args.find((a) => a.endsWith('.exe'));
const exe = exeArg ?? 'src-tauri/target/release/desktop-glass-calendar.exe';

// Strings that exist only when the `test-hooks` feature is compiled in.
const MARKERS = ['DGC_TEST_', 'test_set_visibility', 'allow-test-set-visibility', '--data-dir'];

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

if (!staticOnly) {
  const port = 9990;
  const env = {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  };
  const app = spawn(exe, [], { env, stdio: 'ignore' });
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
    notes.push(
      `runtime: SKIPPED, the app exited early (code ${exited}); only the static scan applies`,
    );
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
