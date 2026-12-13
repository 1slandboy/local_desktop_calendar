// The summary card's state (BUILD_V1.md 4.7), kept outside the component: an open card survives the pill, which
// unmounts the widget. The card finds its event's button again by `data-anchor`.
import { calendar, notify } from '../../calendar/state.svelte';
import { api, toDataError, type CalendarEvent, type Occurrence } from '../api';
import { addDaysKey } from '../calendar/dates';
import type { Piece } from '../calendar/split';
import { openCopy, openEvent } from '../editor/state.svelte';

/** Which list the clicked event was in. */
export type AnchorKind = 'chip' | 'week' | 'row' | 'soon';

export const anchorKey = (kind: AnchorKind, occ: Occurrence) =>
  `${kind}|${occ.eventId}|${occ.occurrenceDate}`;

/** The view and selected day: the card closes when either changes. */
export const place = () => `${calendar.view}|${calendar.selected}`;

/** One opening of the card. A new object every time, so a late reply can tell it is not wanted. */
export class Card {
  occ = $state.raw() as Occurrence;
  /** Null until get_event answers. */
  event = $state.raw<CalendarEvent | null>(null);
  /** The system time zone. */
  zone = $state('');
  confirm = $state(false);
  busy = $state(false);
  /** Not drawn, so not reactive. */
  requests = 0;
  readonly key: string;
  readonly day: string;
  readonly at = place();

  constructor(kind: AnchorKind, piece: Piece) {
    this.occ = piece.occ;
    this.key = anchorKey(kind, piece.occ);
    this.day = piece.day;
  }
}

class SummaryState {
  card = $state.raw<Card | null>(null);
  /** Attachment ids whose open or show call has not answered yet. */
  launching = $state.raw<number[]>([]);
}

export const summary = new SummaryState();

/** The button the card belongs to, if it is drawn: the clicked day's piece first. */
export function anchorElement(card: Card): HTMLElement | null {
  const of = `[data-anchor="${card.key}"]`;
  return (
    document.querySelector<HTMLElement>(`${of}[data-anchor-day="${card.day}"]`) ??
    document.querySelector<HTMLElement>(of)
  );
}

export function openCard(kind: AnchorKind, piece: Piece) {
  summary.card = new Card(kind, piece);
}

export function closeCard(returnFocus = false) {
  const card = summary.card;
  if (!card) return;
  if (returnFocus) anchorElement(card)?.focus({ preventScroll: true });
  summary.card = null;
}

/** Asks for the details, and again after a change elsewhere. Closes the card when the event is gone. */
export async function loadCard(card: Card) {
  if (card.busy) return;
  const n = ++card.requests;
  const stale = () => n !== card.requests || summary.card !== card;
  try {
    const event = await api.getEvent(card.occ.eventId);
    // The occurrence as it is now: found by its own date for a series, by its event otherwise.
    const day = event.repeat ? card.occ.occurrenceDate : event.start.slice(0, 10);
    const list = await api.listOccurrences(addDaysKey(day, -2), addDaysKey(day, 2));
    if (stale()) return;
    const occ = list.occurrences.find(
      (o) =>
        o.eventId === event.id && (!event.repeat || o.occurrenceDate === card.occ.occurrenceDate),
    );
    if (!occ) return closeCard();
    card.occ = occ;
    card.event = event;
    card.zone = list.timeZone;
  } catch (e) {
    if (stale()) return;
    const error = toDataError(e);
    if (error.kind === 'notFound') {
      // Gone before it was ever shown in full: say why. Later: just close.
      if (!card.event) notify(error.message, 'error');
      closeCard();
    } else notify(`Could not load the event. ${error.message}`, 'error');
  }
}

export function editCard() {
  const card = summary.card;
  if (!card || card.busy) return;
  // The focus goes back to the event first, so that closing the editor returns it there.
  closeCard(true);
  void openEvent(card.occ);
}

export function duplicateCard() {
  const card = summary.card;
  if (!card || card.busy) return;
  closeCard(true);
  void openCopy(card.occ);
}

/** "All events" deletes the series; `one` deletes only the clicked date. */
export async function deleteFromCard(one = false) {
  const card = summary.card;
  if (!card || card.busy) return;
  card.busy = true;
  try {
    if (one) await api.deleteOccurrence(card.occ.eventId, card.occ.occurrenceDate);
    else await api.deleteEvent(card.occ.eventId);
    if (summary.card === card) closeCard();
    notify(one ? 'This occurrence deleted' : 'Event deleted');
  } catch (e) {
    const error = toDataError(e);
    if (error.kind === 'notFound' && summary.card === card) closeCard();
    notify(error.message, 'error');
  } finally {
    card.busy = false;
  }
}

/** Opens the file, or shows it in its folder. A second click waits for the first. */
export async function launch(id: number, canOpen: boolean) {
  if (summary.launching.includes(id)) return;
  summary.launching = [...summary.launching, id];
  try {
    await (canOpen ? api.openAttachment(id) : api.showAttachment(id));
  } catch (e) {
    notify(toDataError(e).message, 'error');
  } finally {
    summary.launching = summary.launching.filter((other) => other !== id);
  }
}
