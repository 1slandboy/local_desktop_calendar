// The Tasks note sanitiser (BUILD_V1.md 4.10). A port of the core's tokenizer + stack builder: the core is the
// authority, this copy lets the page clean what it loads and saves. Both run src-tauri/tests/note-corpus.json.
// Nothing of the input is passed through: the output is rebuilt from tokens, so it is idempotent.

const MAX_DEPTH = 20;
const ALLOWED = new Set(['p', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'ul', 'ol', 'li']);
/** Dropped together with everything up to the matching close tag (or the end). */
const RAW = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'template',
  'noscript',
  'textarea',
  'title',
  'select',
  'option',
  'head',
  'frameset',
  'noframes',
  'noembed',
  'xmp',
  'plaintext',
]);
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const isControl = (c: number) => (c < 0x20 && c !== 9 && c !== 10) || (c >= 0x7f && c <= 0x9f);
/** Unicode White_Space (the same set as Rust's `char::is_whitespace`). */
function isSpace(c: number): boolean {
  return (
    (c >= 9 && c <= 13) ||
    c === 32 ||
    c === 0x85 ||
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}
/** True when `t` holds anything but white space (NBSP counts as white space, like in the sanitiser). */
export const hasVisibleText = (t: string): boolean => {
  for (const ch of t) if (!isSpace(ch.codePointAt(0)!)) return true;
  return false;
};
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/** Whitespace that ends a tag name (control characters are already gone). */
const isTagSpace = (c: number) => c === 32 || c === 9 || c === 10;

/** Step 1, by code point: CRLF -> LF, controls removed, a lone surrogate -> U+FFFD. */
function normalise(input: string): string {
  let out = '';
  for (const ch of input) {
    const c = ch.codePointAt(0)!;
    if (c >= 0xd800 && c <= 0xdfff) out += '�';
    else if (!isControl(c)) out += ch; // a lone \r is a control character: removed, so \r\n becomes \n
  }
  return out;
}

/** Index of the `>` that ends the tag whose name starts at `from`; quoted text may hold `>`. -1: cut off. */
function tagEnd(s: string, from: number): number {
  let i = from;
  while (i < s.length && !isTagSpace(s.charCodeAt(i)) && s[i] !== '/' && s[i] !== '>') i++;
  let quote = '';
  for (; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return -1;
}

function tagName(s: string, from: number): string {
  let i = from;
  while (i < s.length && !isTagSpace(s.charCodeAt(i)) && s[i] !== '/' && s[i] !== '>') i++;
  // ASCII only: toLowerCase() would turn the Kelvin sign (U+212A) into "k" and let `<stri\u212Ae>` become `<strike>`.
  return s.slice(from, i).replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/** Where `</name` (ASCII case-insensitive, then a name boundary) first occurs at or after `from`. -1: nowhere. */
function findClose(s: string, name: string, from: number): number {
  for (let i = s.indexOf('</', from); i !== -1; i = s.indexOf('</', i + 1)) {
    let k = 0;
    while (k < name.length && (s.charCodeAt(i + 2 + k) | 0x20) === name.charCodeAt(k)) k++;
    if (k < name.length) continue;
    const next = s[i + 2 + k];
    if (next === undefined || next === '/' || next === '>' || isTagSpace(next.charCodeAt(0)))
      return i;
  }
  return -1;
}

/** `&...;` at `i` -> [decoded text, length], or null (the `&` stays a literal). */
function entity(s: string, i: number): [string, number] | null {
  let j = i + 1;
  if (s[j] === '#') {
    j++;
    const hex = s[j] === 'x' || s[j] === 'X';
    if (hex) j++;
    const start = j;
    let value = 0;
    for (; j < s.length; j++) {
      const d = parseInt(s[j], hex ? 16 : 10);
      if (Number.isNaN(d) || !/[0-9a-fA-F]/.test(s[j])) break;
      value = Math.min(value * (hex ? 16 : 10) + d, 0x110000);
    }
    if (j === start || s[j] !== ';') return null;
    if (value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return null;
    if (isControl(value)) return null;
    return [String.fromCodePoint(value), j + 1 - i];
  }
  const start = j;
  while (j < s.length && j - start < 8 && /[A-Za-z]/.test(s[j])) j++;
  if (s[j] !== ';') return null;
  const text = NAMED[s.slice(start, j)];
  return text === undefined ? null : [text, j + 1 - i];
}

const escapeText = (t: string) =>
  t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function sanitizeNoteHtml(input: string): string {
  const s = normalise(input);
  const n = s.length;
  const stack: string[] = [];
  let out = '';
  let hasText = false;

  const top = () => stack[stack.length - 1];
  const inList = () => top() === 'ul' || top() === 'ol';
  const push = (name: string) => {
    stack.push(name);
    out += `<${name}>`;
  };
  /** Closes down to (and including) the nearest open `name`; false when none is open. */
  const popTo = (name: string): boolean => {
    const at = stack.lastIndexOf(name);
    if (at < 0) return false;
    while (stack.length > at) out += `</${stack.pop()}>`;
    return true;
  };
  /** Directly inside ul/ol only an li may stand: make one. False when the depth cap forbids it. */
  const ensureItem = (): boolean => {
    if (!inList()) return true;
    if (stack.length >= MAX_DEPTH) return false;
    push('li');
    return true;
  };

  const text = (t: string) => {
    if (!t) return;
    if (inList()) {
      if (!hasVisibleText(t)) return; // layout between list items
      if (!ensureItem()) return;
    }
    out += escapeText(t);
    if (!hasText && hasVisibleText(t)) hasText = true;
  };

  const open = (raw: string) => {
    const name = raw === 'div' ? 'p' : raw;
    if (name === 'br') {
      if (ensureItem()) out += '<br>';
      return;
    }
    if (!ALLOWED.has(name)) return;
    if (name === 'p' || name === 'ul' || name === 'ol' || name === 'li') popTo('p');
    if (name === 'li') {
      // An open li closes when the next one starts (unless a list of its own sits between).
      for (let k = stack.length - 1; k >= 0 && stack[k] !== 'ul' && stack[k] !== 'ol'; k--) {
        if (stack[k] === 'li') {
          popTo('li');
          break;
        }
      }
      if (!inList()) {
        // An implicit ul and the li are opened together or not at all (the tag is then ignored, its text stays).
        if (stack.length + 2 > MAX_DEPTH) return;
        push('ul');
      }
    } else if ((name === 'ul' || name === 'ol') && inList()) {
      // A list directly inside a list needs an implicit li: both fit, or neither is opened.
      if (stack.length + 2 > MAX_DEPTH) return;
      push('li');
    } else if (!ensureItem()) return;
    if (stack.length >= MAX_DEPTH) return;
    push(name);
  };

  const close = (raw: string) => {
    const name = raw === 'div' ? 'p' : raw;
    if (ALLOWED.has(name)) popTo(name);
  };

  // The loop collects plain text (entities decoded) in `buf` and hands it over whole at the next tag.
  let buf = '';
  let i = 0;
  const flush = () => {
    text(buf);
    buf = '';
  };
  while (i < n) {
    const ch = s[i];
    if (ch === '&') {
      const e = entity(s, i);
      buf += e ? e[0] : '&';
      i += e ? e[1] : 1;
    } else if (ch === '<') {
      const next = s.charCodeAt(i + 1);
      if (isLetter(next)) {
        flush();
        const end = tagEnd(s, i + 1);
        if (end < 0) break; // a tag cut off by the end is dropped
        const name = tagName(s, i + 1);
        i = end + 1;
        if (RAW.has(name)) {
          const at = findClose(s, name, i);
          const closeEnd = at < 0 ? -1 : tagEnd(s, at + 2);
          i = closeEnd < 0 ? n : closeEnd + 1;
        } else open(name);
      } else if (s[i + 1] === '/' && isLetter(s.charCodeAt(i + 2))) {
        flush();
        const end = tagEnd(s, i + 2);
        if (end < 0) break;
        close(tagName(s, i + 2));
        i = end + 1;
      } else if (s[i + 1] === '!' || s[i + 1] === '?') {
        flush();
        const comment = s.startsWith('<!--', i);
        const end = comment ? s.indexOf('-->', i + 4) : s.indexOf('>', i + 2);
        i = end < 0 ? n : end + (comment ? 3 : 1);
      } else {
        buf += '<'; // a literal <
        i++;
      }
    } else {
      buf += ch;
      i++;
    }
  }
  flush();
  while (stack.length) out += `</${stack.pop()}>`;
  return hasText ? out : '';
}
