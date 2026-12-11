// Fails when the gzipped UI JS in dist/assets exceeds the 150 KB budget (BUILD_V1.md section 7).
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const LIMIT = 150 * 1024;
const dir = 'dist/assets';
const total = readdirSync(dir)
  .filter((f) => f.endsWith('.js'))
  .reduce((sum, f) => sum + gzipSync(readFileSync(`${dir}/${f}`)).length, 0);
console.log(`UI JS gzipped: ${(total / 1024).toFixed(1)} KB (limit 150 KB)`);
if (total > LIMIT) process.exit(1);
