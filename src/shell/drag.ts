import { api } from '../lib/api';

/** Drag any non-interactive part of a header row to move the window. */
export function dragWindow(e: PointerEvent) {
  if ((e.target as HTMLElement).closest('button, input, a, [contenteditable]')) return;
  api.startDragging();
}
