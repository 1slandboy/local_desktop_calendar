// Builds the TEST executable: Cargo feature `test-hooks`, its own identifier and its own target folder, so it can never
// overwrite or be mistaken for the release build.
//   pnpm build:testexe             -> src-tauri/target-test-shell/...   (the one you run by hand)
//   pnpm build:testdev             -> src-tauri/target-test-dev/...    (the scripts' own copy, their default: a different
//                                     identifier, so it can run while your hand-test copy is open, never locks its exe
//                                     and is never handed your window by single instance)
// DGC_TEST_TARGET overrides the target folder.
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

const dev = process.argv.includes('--dev') || process.env.DGC_TEST_DEV === '1';
const configs = [
  'src-tauri/tauri.testhooks.conf.json',
  ...(dev ? ['src-tauri/tauri.testdev.conf.json'] : []),
];
execSync(
  `pnpm tauri build --no-bundle --features test-hooks ${configs.map((c) => `--config ${c}`).join(' ')}`,
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_TARGET_DIR: resolve(
        process.env.DGC_TEST_TARGET ??
          (dev ? 'src-tauri/target-test-dev' : 'src-tauri/target-test-shell'),
      ),
    },
  },
);
