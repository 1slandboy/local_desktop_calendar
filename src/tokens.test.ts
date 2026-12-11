import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// BUILD_V1.md section 4.1 is the source of truth for the theme tokens; tokens.css must match it.
// Whitespace, quote style and a leading zero on decimals (.5 vs 0.5) do not matter.
const norm = (v: string) =>
  v
    .replace(/\s+/g, '')
    .replace(/['"]/g, '')
    .replace(/(?<![0-9])\.(\d)/g, '0.$1')
    .toLowerCase();

function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  // split on ';' that is not inside parentheses
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ';' && depth === 0) {
      push(cur);
      cur = '';
    } else cur += ch;
  }
  push(cur);
  function push(d: string) {
    const i = d.indexOf(':');
    if (i > 0 && d.trim().startsWith('--')) out[d.slice(0, i).trim()] = norm(d.slice(i + 1));
  }
  return out;
}

function themes(css: string): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  for (const m of css.matchAll(/\.th-(glass|white|black|washi)\s*\{([^}]*)\}/g)) {
    result[m[1]] = { ...(result[m[1]] ?? {}), ...declarations(m[2]) };
  }
  return result;
}

const guide = readFileSync('BUILD_V1.md', 'utf8');
const block = guide.match(/```css\n([\s\S]*?)```/)![1];
const spec = themes(block);
const impl = themes(readFileSync('src/styles/tokens.css', 'utf8'));

describe('theme tokens match BUILD_V1.md 4.1', () => {
  for (const theme of ['glass', 'white', 'black', 'washi']) {
    it(theme, () => {
      expect(Object.keys(spec[theme]).length).toBeGreaterThanOrEqual(13); // includes --bar and --font
      for (const [name, value] of Object.entries(spec[theme])) {
        expect(impl[theme][name], `${theme} ${name}`).toBe(value);
      }
    });
  }

  it('defines --bar for every theme', () => {
    for (const theme of ['glass', 'white', 'black', 'washi'])
      expect(spec[theme]['--bar']).toBeTruthy();
  });
});
