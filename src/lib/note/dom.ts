// Moving the note between its HTML string and the editor element. Loading never puts a string into innerHTML.
import { hasVisibleText, sanitizeNoteHtml } from './sanitize';

const TAGS = new Set(['p', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'ul', 'ol', 'li', 'br']);

function copy(from: Node, to: Node): void {
  for (const child of Array.from(from.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      to.appendChild(document.createTextNode(child.textContent ?? ''));
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const tag = (child as Element).localName;
      if (!TAGS.has(tag))
        copy(child, to); // not allowed: keep the text, drop the element
      else {
        const el = document.createElement(tag); // no attributes are ever copied
        if (tag !== 'br') copy(child, el);
        to.appendChild(el);
      }
    }
  }
}

/** Replaces the editor's content with the (sanitised) note. An empty note leaves the editor truly empty. */
export function loadNote(el: HTMLElement, html: string): void {
  const clean = sanitizeNoteHtml(html);
  const doc = new DOMParser().parseFromString(clean, 'text/html'); // inert: no scripts run, nothing is loaded
  const fragment = document.createDocumentFragment();
  copy(doc.body, fragment);
  el.replaceChildren(fragment);
}

/**
 * Chromium makes a list from a `<p>` line by putting the list inside the `<p>` (`<p><ul>..</ul></p>`). The sanitiser
 * closes the `<p>` at the list and would keep an empty `<p></p>` in front of it, so such a paragraph is unwrapped
 * here, on a copy: the live editor (and its undo history) is never touched.
 */
function unwrapListParagraphs(el: HTMLElement): string {
  if (!el.querySelector('p > ul, p > ol')) return el.innerHTML;
  const copy = el.cloneNode(true) as HTMLElement;
  for (const p of Array.from(copy.querySelectorAll('p'))) {
    const onlyLists = Array.from(p.childNodes).every(
      (n) =>
        (n.nodeType === Node.TEXT_NODE && !hasVisibleText(n.textContent ?? '')) ||
        (n.nodeType === Node.ELEMENT_NODE && /^(ul|ol)$/.test((n as Element).localName)),
    );
    if (onlyLists && p.querySelector(':scope > ul, :scope > ol'))
      p.replaceWith(...Array.from(p.childNodes));
  }
  return copy.innerHTML;
}

/** The editor's content as the cleaned HTML that is saved. */
export function serializeNote(el: HTMLElement): string {
  return sanitizeNoteHtml(unwrapListParagraphs(el));
}

/** No visible text (NBSP and blank lines do not count), whatever empty markup the browser left: the placeholder shows. */
export function isNoteEmpty(el: HTMLElement): boolean {
  return !hasVisibleText(el.textContent ?? '');
}
