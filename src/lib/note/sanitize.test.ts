import { describe, expect, it } from 'vitest';
import corpus from '../../../src-tauri/tests/note-corpus.json';
import { sanitizeNoteHtml } from './sanitize';

const cases = corpus.cases as { name: string; in: string; out: string }[];
const ALLOWED = new Set([
  'p',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'strike',
  'ul',
  'ol',
  'li',
  'br',
]);

describe('shared corpus', () => {
  it('has cases', () => expect(cases.length).toBeGreaterThan(50));
  it.each(cases)('$name', (c) => {
    expect(sanitizeNoteHtml(c.in)).toBe(c.out);
    expect(sanitizeNoteHtml(c.out)).toBe(c.out); // idempotent
  });
});

/** Every tag in the output is allowed, lowercase and has no attributes. */
function onlyAllowedTags(html: string) {
  for (const m of html.matchAll(/<(\/?)([^>]*)>/g)) {
    expect(ALLOWED.has(m[2]), `tag <${m[2]}> in ${JSON.stringify(html)}`).toBe(true);
  }
  for (const ch of html) {
    const c = ch.codePointAt(0)!;
    expect(c < 0x20 ? c === 9 || c === 10 : c < 0x7f || c > 0x9f, `control ${c}`).toBe(true);
  }
}

describe('structure rules', () => {
  it.each([
    ['<ul><li>a<li>b</ul>', '<ul><li>a</li><li>b</li></ul>'],
    ['<li>x', '<ul><li>x</li></ul>'],
    ['<ul>text</ul>', '<ul><li>text</li></ul>'],
    ['<ul>\n<li>a</li>\n</ul>', '<ul><li>a</li></ul>'],
    ['<p>a<ul><li>b</li></ul>', '<p>a</p><ul><li>b</li></ul>'],
    ['<p>a<b>b<p>c', '<p>a<b>b</b></p><p>c</p>'],
    ['a<br>', 'a<br>'],
  ])('%j -> %j', (input, output) => {
    expect(sanitizeNoteHtml(input)).toBe(output);
  });

  it('does not open anything deeper than 20', () => {
    const deep = sanitizeNoteHtml('<b>'.repeat(30) + 'x');
    expect(deep).toBe('<b>'.repeat(20) + 'x' + '</b>'.repeat(20));
    expect(sanitizeNoteHtml(deep)).toBe(deep);
  });

  const B = (n: number) => '<b>'.repeat(n);
  const EB = (n: number) => '</b>'.repeat(n);

  it('opens an implicit ul and its li together, or neither (the li tag is ignored, its text stays)', () => {
    expect(sanitizeNoteHtml(`${B(18)}<li>x`)).toBe(`${B(18)}<ul><li>x</li></ul>${EB(18)}`);
    expect(sanitizeNoteHtml(`${B(19)}<li>x`)).toBe(`${B(19)}x${EB(19)}`);
    expect(sanitizeNoteHtml(`${B(20)}<li>x`)).toBe(`${B(20)}x${EB(20)}`);
  });

  it('a list directly inside a list opens its implicit li and itself together, or neither', () => {
    // 16 b + ul = 17 deep: li, ul and the text's li fit (20).
    expect(sanitizeNoteHtml(`${B(16)}<ul><ul>x`)).toBe(
      `${B(16)}<ul><li><ul><li>x</li></ul></li></ul>${EB(16)}`,
    );
    // 18 b + ul = 19 deep: they do not fit; neither opens, and the text still gets its li (+1).
    expect(sanitizeNoteHtml(`${B(18)}<ul><ul>x`)).toBe(`${B(18)}<ul><li>x</li></ul>${EB(18)}`);
  });

  it('lowercases tag names as ASCII only (the Kelvin sign is not a k)', () => {
    expect(sanitizeNoteHtml('<striKe>x</striKe>')).toBe('x');
    expect(sanitizeNoteHtml('<STRIKE>x</STRIKE>')).toBe('<strike>x</strike>');
  });

  it('keeps a script with a stray close inside a dropped svg from running anything', () => {
    expect(sanitizeNoteHtml('<svg><title></title><script>a</script></svg><b>k</b>')).toBe(
      '<b>k</b>',
    );
  });

  it('replaces lone surrogates', () => {
    expect(sanitizeNoteHtml('a\ud800b')).toBe('a�b');
  });
});

describe('byte soup', () => {
  // A fixed-seed generator: the same inputs on every run.
  let seed = 0x2f6e2b1;
  const rand = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  const pieces = [
    '<',
    '>',
    '</',
    '/>',
    '<!--',
    '-->',
    '<?',
    '<!',
    '&',
    ';',
    '&#',
    '&#x',
    '&amp;',
    '&lt;',
    '&nbsp;',
    '"',
    "'",
    '=',
    ' ',
    '\n',
    '\r\n',
    '\u0000',
    '\t',
    'a',
    'b',
    'é',
    '😀',
    '\ud800',
    '<p>',
    '</p>',
    '<b>',
    '</b>',
    '<i>',
    '<u>',
    '<s>',
    '<ul>',
    '</ul>',
    '<ol>',
    '<li>',
    '</li>',
    '<br>',
    '<div>',
    '<script>',
    '</script>',
    '<SCRIPT',
    '<svg>',
    '</svg>',
    '<a href="x>y">',
    '<img src=x onerror=1>',
    '<strike>',
    '<em>',
    '</strong>',
    '<style>',
    '</STYLE >',
    '&#65;',
    '&#0;',
    '&#xD800;',
    '&bogus;',
  ];

  it('never throws, keeps only allowed tags and is idempotent', () => {
    for (let k = 0; k < 4000; k++) {
      let input = '';
      for (let j = rand(40); j >= 0; j--) input += pieces[rand(pieces.length)];
      const once = sanitizeNoteHtml(input);
      onlyAllowedTags(once);
      expect(sanitizeNoteHtml(once), JSON.stringify(input)).toBe(once);
    }
  });
});
