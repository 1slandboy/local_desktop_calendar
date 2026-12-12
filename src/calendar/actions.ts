/** Small DOM actions for the calendar views. */
import { tick } from 'svelte';
import { calendar } from './state.svelte';

/** Keeps a scroll position under `key` and puts it back when the element is drawn again. */
export function keepScroll(node: HTMLElement, key: string) {
  const restore = () => (node.scrollTop = calendar.scroll[key] ?? 0);
  const save = () => (calendar.scroll[key] = node.scrollTop);
  restore();
  node.addEventListener('scroll', save, { passive: true });
  return {
    update(next: string) {
      if (next === key) return;
      key = next;
      void tick().then(restore);
    },
    destroy: () => node.removeEventListener('scroll', save),
  };
}

/** Calls `measure` with the element whenever its size changes. */
export function onResize(node: HTMLElement, measure: (node: HTMLElement) => void) {
  if (typeof ResizeObserver === 'undefined') return {};
  const observer = new ResizeObserver(() => measure(node));
  observer.observe(node);
  return { destroy: () => observer.disconnect() };
}

/** Writes the longest title that is not cut off; if even the shortest is, makes the text smaller. */
export function fitTitle(node: HTMLElement, titles: string[]) {
  const fits = () => node.scrollWidth <= node.clientWidth;
  const apply = () => {
    node.style.fontSize = '';
    for (const title of titles) {
      node.textContent = title;
      if (fits()) return;
    }
    for (const size of [22, 20]) {
      node.style.fontSize = `${size}px`;
      if (fits()) return;
    }
  };
  apply();
  const resize = onResize(node, apply);
  void document.fonts?.ready.then(apply);
  return {
    update(next: string[]) {
      titles = next;
      apply();
    },
    destroy: () => resize.destroy?.(),
  };
}
