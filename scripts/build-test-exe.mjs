// Builds the TEST executable: Cargo feature `test-hooks`, its own identifier and its own target folder, so it can never
// overwrite or be mistaken for the release build.
//   pnpm build:testexe             -> src-tauri/target-test-shell/...   (the one you run by hand)
//   pnpm build:testdev             -> src-tauri/target-test-dev/...    (the scripts' own copy, their default: a different
//                                     identifier, so it can run while your hand-test copy is open, never locks its exe
//                                     and is never handed your window by single instance)
//   pnpm build:measure             -> src-tauri/target-test-measure/...  (the release build WITHOUT test hooks, under the
//                                     .test.dev identifier, so measuring it or running the installer test never opens
//                                     the real data folder; add --bundle for its installer)
// DGC_TEST_TARGET overrides the target folder.
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

const measure = process.argv.includes('--measure');
const dev = !measure && (process.argv.includes('--dev') || process.env.DGC_TEST_DEV === '1');
const configs = measure
  ? ['src-tauri/tauri.testdev.conf.json']
  : ['src-tauri/tauri.testhooks.conf.json', ...(dev ? ['src-tauri/tauri.testdev.conf.json'] : [])];
const features = measure ? '' : '--features test-hooks';
const bundle = measure && process.argv.includes('--bundle') ? '' : '--no-bundle';
execSync(
  `pnpm tauri build ${bundle} ${features} ${configs.map((c) => `--config ${c}`).join(' ')}`,
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_TARGET_DIR: resolve(
        process.env.DGC_TEST_TARGET ??
          (measure
            ? 'src-tauri/target-test-measure'
            : dev
              ? 'src-tauri/target-test-dev'
              : 'src-tauri/target-test-shell'),
      ),
    },
  },
);
