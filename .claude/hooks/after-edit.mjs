// PostToolUse hook: format the edited file. Reads the hook JSON from stdin.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let file = '';
try {
  file = JSON.parse(raw).tool_input?.file_path ?? '';
} catch {
  process.exit(0);
}
if (!file || !existsSync(file) || /[\\/](docs[\\/]design|node_modules|target)[\\/]/.test(file)) {
  process.exit(0);
}
const run = (cmd, args) => {
  try {
    execFileSync(cmd, args, { stdio: 'ignore', shell: process.platform === 'win32' });
  } catch {
    /* formatting is best effort and never blocks an edit */
  }
};
if (file.endsWith('.rs')) run('rustfmt', ['--edition', '2024', file]);
else if (/\.(ts|js|mjs|json|css|html|svelte|md|ya?ml)$/.test(file)) {
  run('pnpm', ['exec', 'prettier', '--write', `"${file}"`]);
}
