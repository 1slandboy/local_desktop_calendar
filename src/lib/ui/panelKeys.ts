/** Keyboard helpers for solid popover panels: focus goes in on opening and Tab never leaves the panel. */

const FOCUSABLE = 'button, input, textarea, [tabindex="0"]';

const focusables = (panel: HTMLElement) =>
  [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (n) => !n.hasAttribute('disabled') && n.tabIndex >= 0,
  );

/**
 * Svelte action: moves the focus to the panel's first control when it is drawn. A floating panel is hidden until it
 * has been placed (and a hidden element refuses the focus), so the move is tried again on the next frame.
 */
export function focusFirst(node: HTMLElement) {
  const move = () => (focusables(node)[0] ?? node).focus({ preventScroll: true });
  move();
  if (!node.contains(document.activeElement)) requestAnimationFrame(move);
}

/** keydown handler for the panel: Tab wraps from the last control to the first and back. */
export function trapTab(e: KeyboardEvent) {
  if (e.key !== 'Tab') return;
  const panel = e.currentTarget as HTMLElement;
  const list = focusables(panel);
  if (!list.length) return;
  const first = list[0];
  const last = list[list.length - 1];
  const active = document.activeElement;
  if (!panel.contains(active)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}
