// One editing session of the Tasks note: loads the stored note into the editor, autosaves it, and is flushed at the
// moments BUILD_V1.md 4.10 names (blur, pagehide, Hide, a flush request from the core).
import { api, type Note } from '../api';
import { showToast } from '../ui/toast.svelte';
import { NoteAutosave } from './autosave';
import { loadNote, serializeNote } from './dom';
import { sanitizeNoteHtml } from './sanitize';

/** Retries after a failed first load, in ms (the database may still be opening); events-changed also retries. */
const RETRY_DELAYS = [1000, 2000, 4000];
/** How long a new session waits for the previous session's last save before it reads the note. */
const SETTLE_CAP = 2000;
/** A click on the read-only editor asks for another load at most this often. */
const CLICK_RETRY_GAP = 2000;
const LOAD_FAILED = 'The note could not be loaded. It will try again when you click it.';

let active: NoteSession | null = null;
/** The save started when the last session ended: the next session must not read the note before it is written.
 * Resolves true when nothing is left unsaved. Never rejects. */
let settling: Promise<boolean> = Promise.resolve(true);
/** The text of an editor that went away (Alt+F4, a collapse by another route) with a save that failed. The next
 * session puts it back into the editor and tries to save it again instead of showing the older stored note. */
let unsaved: string | null = null;

/** @internal for tests: forget the previous session. */
export function resetNoteSessionForTests(): void {
  active = null;
  settling = Promise.resolve(true);
  unsaved = null;
}

export function startNoteSession(el: HTMLElement, onReady?: (ready: boolean) => void): NoteSession {
  const session = new NoteSession(el, onReady);
  active = session;
  return session;
}

/** Resolves true when the previous session's last save has ended (well or badly), false after `ms`. */
async function previousSaveSettled(ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      settling.then(() => true),
      new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class NoteSession {
  readonly autosave: NoteAutosave;
  #el: HTMLElement;
  #onReady: (ready: boolean) => void;
  #loading = false;
  #loaded = false;
  #dead = false;
  #retries = 0;
  #lastTry = 0;
  #toasted = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #unlisten: (() => void) | undefined;

  constructor(el: HTMLElement, onReady: (ready: boolean) => void = () => {}) {
    this.#el = el;
    this.#onReady = onReady;
    this.autosave = new NoteAutosave({
      read: () => serializeNote(el),
      save: (html) => api.setNote(html),
    });
    void this.#start();
  }

  async #start(): Promise<void> {
    // The core emits events-changed when the database becomes ready: try again then.
    api
      .onEventsChanged(() => void this.#load())
      .then((stop) => {
        if (this.#dead || this.#loaded) stop();
        else this.#unlisten = stop;
      })
      .catch(() => {});
    await this.#load();
  }

  async #load(): Promise<void> {
    if (this.#loaded || this.#loading || this.#dead) return;
    this.#loading = true;
    this.#lastTry = Date.now();
    clearTimeout(this.#timer);
    try {
      // Never read the note while the previous session's last save may still be on its way: that would be stale.
      if (!(await previousSaveSettled(SETTLE_CAP)))
        throw new Error('the previous save is still running');
      let stored: Note | null = null;
      try {
        stored = await api.getNote();
      } catch (e) {
        if (unsaved === null) throw e; // with text to put back, the editor can open without the stored note
      }
      if (this.#dead) return;
      const kept = unsaved;
      unsaved = null;
      if (kept !== null) {
        // The editor that went away could not save: its text wins over the older stored note, and is saved again.
        loadNote(this.#el, kept);
        this.autosave.markLoaded(stored ? sanitizeNoteHtml(stored.html) : null);
        this.autosave.edited();
      } else {
        loadNote(this.#el, stored!.html);
        this.autosave.markLoaded(serializeNote(this.#el));
      }
      this.#loaded = true;
      this.#unlisten?.();
      this.#unlisten = undefined;
      this.#onReady(true);
    } catch {
      // Still read-only. Try again in a moment, a few times; after that events-changed or a click can help.
      if (!this.#dead) {
        if (this.#retries < RETRY_DELAYS.length) {
          this.#timer = setTimeout(() => void this.#load(), RETRY_DELAYS[this.#retries++]);
        } else if (!this.#toasted) {
          this.#toasted = true;
          showToast(LOAD_FAILED, 6000, 'error');
        }
      }
    } finally {
      this.#loading = false;
    }
  }

  /** The editor was clicked or focused while it is still read-only: load again (at most once every 2 s). */
  retryLoad(): void {
    if (this.#loaded || this.#loading || this.#dead) return;
    if (Date.now() - this.#lastTry < CLICK_RETRY_GAP) return;
    void this.#load();
  }

  /** The user changed the content. */
  edited(): void {
    this.autosave.edited();
  }

  /** Saves what is pending. False when it could not be saved (or an older text still waits for a save). */
  async flush(): Promise<boolean> {
    const ok = await this.autosave.flush();
    return ok && (this.#loaded || unsaved === null);
  }

  /** Leaving the page or the widget: write what is pending, then let go of everything. */
  destroy(): void {
    if (this.#dead) return;
    // flush() reads the editor before it first waits, so the content is taken while the element still exists.
    const last = this.autosave.flush().then((ok) => {
      if (!ok && this.autosave.failedHtml !== null) unsaved = this.autosave.failedHtml;
      return ok;
    });
    settling = Promise.all([settling, last]).then(() => unsaved === null);
    this.#dead = true;
    clearTimeout(this.#timer);
    this.#unlisten?.();
    this.autosave.dispose();
    if (active === this) active = null;
  }
}

/** Saves the note if anything is pending (resolves true when there was nothing to do). Never rejects. */
export function flushNote(): Promise<boolean> {
  return active ? active.flush() : settling;
}

/** `flushNote()`, but gives up waiting after `ms` (the save carries on): used by Hide so it never feels stuck.
 * Resolves false when the save failed or was still running; `onSlow` is called when the wait ran out. */
export function flushNoteWithin(ms: number, onSlow?: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      onSlow?.();
      resolve(false);
    }, ms);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    };
    flushNote().then(done, () => done(false));
  });
}

/** Answers the core's `flush-note` requests: save, then always `noteFlushDone(id, saved)`. Returns the unsubscribe. */
export async function listenForNoteFlush(): Promise<() => void> {
  return api.onFlushNote((id) => {
    void flushNote()
      .catch(() => false)
      .then((saved) => api.noteFlushDone(id, saved).catch(() => {}));
  });
}
