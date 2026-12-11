// Token rule (BUILD_V1.md section 5): themed components must not hard-code white.
// Allowed: theme definitions in src/styles/tokens.css (added in step 1).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const RAW = /#fff(?:fff)?\b|rgba?\(\s*255\s*,\s*255\s*,\s*255/i;
const bad = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(svelte|css)$/.test(f) && !/tokens\.css$|app\.css$/.test(f)) {
      readFileSync(p, 'utf8')
        .split('\n')
        .forEach((l, i) => RAW.test(l) && bad.push(`${p}:${i + 1}: ${l.trim()}`));
    }
  }
};
walk('src');
if (bad.length) {
  console.error('Raw white colours found (use tokens):\n' + bad.join('\n'));
  process.exit(1);
}
console.log('Token rule: ok');
