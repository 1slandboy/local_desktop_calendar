// Fails when the gzipped UI JS in dist/assets exceeds the 150 KB budget (BUILD_V1.md section 7).
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const LIMIT = 150 * 1024;
// Dev-only tooling must never ship: the component gallery, the mockup overlay and the core stand-in (src/lib/mock.ts).
const DEV_ONLY = [
  'Mockup screenshot',
  'Design system ·',
  'sheet-glass',
  'data-testid',
  'createObjectURL',
  'dgc-mock-api',
];
const dir = 'dist/assets';
const total = readdirSync(dir)
  .filter((f) => f.endsWith('.js'))
  .reduce((sum, f) => sum + gzipSync(readFileSync(`${dir}/${f}`)).length, 0);
const leaked = readdirSync(dir)
  .filter((f) => f.endsWith('.js'))
  .flatMap((f) => DEV_ONLY.filter((s) => readFileSync(`${dir}/${f}`, 'utf8').includes(s)));
if (leaked.length) {
  console.error(`Dev-only code found in the production bundle: ${leaked.join(', ')}`);
  process.exit(1);
}
console.log(`UI JS gzipped: ${(total / 1024).toFixed(1)} KB (limit 150 KB)`);
if (total > LIMIT) process.exit(1);
