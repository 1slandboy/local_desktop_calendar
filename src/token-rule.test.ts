import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('themed components contain no raw white colours', () => {
  expect(() => execFileSync('node', ['scripts/check-tokens.mjs'], { stdio: 'pipe' })).not.toThrow();
});
