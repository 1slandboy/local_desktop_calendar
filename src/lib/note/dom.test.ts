import { afterEach, describe, expect, it } from 'vitest';
import { isNoteEmpty, loadNote, serializeNote } from './dom';

afterEach(() => {
  delete (globalThis as Record<string, unknown>).__pwned;
});

describe('loadNote', () => {
  it('builds the nodes of a clean note', () => {
    const el = document.createElement('div');
    loadNote(el, '<p><b>Title</b></p><ul><li>one</li><li>two<br>three</li></ul>');
    expect(el.innerHTML).toBe('<p><b>Title</b></p><ul><li>one</li><li>two<br>three</li></ul>');
    expect(el.querySelectorAll('li')).toHaveLength(2);
  });

  it('loads dirty html clean: no script runs, no attribute, no foreign element survives', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    loadNote(
      el,
      '<p onclick="globalThis.__pwned=1" style="x">a</p><img src=x onerror="globalThis.__pwned=2">' +
        '<script>globalThis.__pwned=3</script><a href="javascript:1">link</a><svg onload="1"></svg>',
    );
    expect(el.innerHTML).toBe('<p>a</p>link');
    expect((globalThis as Record<string, unknown>).__pwned).toBeUndefined();
    expect(el.querySelector('[onclick],script,img,a,svg,[style]')).toBeNull();
    el.remove();
  });

  it('keeps text that looks like markup as text', () => {
    const el = document.createElement('div');
    loadNote(el, '&lt;script&gt;x&lt;/script&gt; &amp; more');
    expect(el.textContent).toBe('<script>x</script> & more');
    expect(el.children).toHaveLength(0);
  });

  it('an empty note leaves the editor truly empty', () => {
    const el = document.createElement('div');
    el.innerHTML = '<p>old</p>';
    loadNote(el, '<p><br></p>');
    expect(el.childNodes).toHaveLength(0);
    expect(el.matches(':empty')).toBe(true);
  });
});

describe('serializeNote', () => {
  it('returns the cleaned html of the editor', () => {
    const el = document.createElement('div');
    el.innerHTML = '<div>a</div><span style="color:red">b</span><p><br></p>';
    expect(serializeNote(el)).toBe('<p>a</p>b<p><br></p>');
  });
  it('unwraps a paragraph that holds only a list (Chromium: <p><ul>), without touching the editor', () => {
    const el = document.createElement('div');
    // The HTML parser cannot make <p><ul>, the editing commands (DOM operations) can.
    const wrap = (...parts: (string | HTMLElement)[]) => {
      const p = document.createElement('p');
      p.append(...parts);
      return p;
    };
    const list = (text: string) => {
      const ul = document.createElement('ul');
      ul.innerHTML = `<li>${text}</li>`;
      return ul;
    };
    el.append('one', wrap(list('second')), wrap('three', list('x')));
    const live = el.innerHTML;
    expect(serializeNote(el)).toBe('one<ul><li>second</li></ul><p>three</p><ul><li>x</li></ul>');
    expect(el.innerHTML).toBe(live);
  });
  it('is empty for an editor with only blank lines', () => {
    const el = document.createElement('div');
    el.innerHTML = '<p><br></p>';
    expect(serializeNote(el)).toBe('');
  });
  it('isNoteEmpty: no visible text, whatever blank markup is left (br, li, nbsp, spaces)', () => {
    const el = document.createElement('div');
    for (const html of ['', '<br>', '<p><br></p>', '<ul><li><br></li></ul>', '<p>\u00a0 </p>']) {
      el.innerHTML = html;
      expect(isNoteEmpty(el), html).toBe(true);
    }
    for (const html of ['a', '<ul><li>x</li></ul>', '<p><br></p>\u00a0.']) {
      el.innerHTML = html;
      expect(isNoteEmpty(el), html).toBe(false);
    }
  });
});
