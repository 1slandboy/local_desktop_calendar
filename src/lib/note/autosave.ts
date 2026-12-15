// Autosave for the Tasks note (BUILD_V1.md 4.10): 500 ms after typing stops, one save in flight, the latest content
// wins, an unchanged note is never written, and nothing is saved before the stored note has been loaded.
import { showToast } from '../ui/toast.svelte';
import { toDataError } from '../api';

export interface AutosaveOptions {
  /** The editor's current content, already sanitised. */
  read: () => string;
  /** Stores the content; rejects when it could not be saved. */
  save: (html: string) => Promise<unknown>;
  /** Shows the failure to the user. */
  notify?: (message: string) => void;
  delay?: number;
}

/** A baseline no real note equals (the sanitiser never outputs NUL): the stored note could not be read. */
const UNKNOWN = '\u0000';

export class NoteAutosave {
  #failed: string | null = null; // the content of the last save that failed and was not replaced since
  #saved: string | null = null; // what the store holds as far as the page knows; null until the first load
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<boolean> | null = null;
  #opts: Required<AutosaveOptions>;

  constructor(opts: AutosaveOptions) {
    this.#opts = {
      notify: (m) => void showToast(m, 4500, 'error'),
      delay: 500,
      ...opts,
    };
  }

  /** The content that could not be saved (kept so a closing editor can hand it to the next one); null if none. */
  get failedHtml(): string | null {
    return this.#failed;
  }

  /** The stored note is now in the editor: `html` is what the editor serialises to right after loading. */
  markLoaded(html: string | null = null): void {
    this.#saved = html ?? UNKNOWN;
    this.#failed = null;
  }

  /** The user changed the note: (re)start the 500 ms wait. Ignored before the first load. This only reads. */
  edited(): void {
    if (this.#saved === null) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.flush(), this.#opts.delay);
  }

  /** Saves what is pending and waits for the save in flight. Never rejects; false when a save failed. */
  flush(): Promise<boolean> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#running ??= this.#drain().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #drain(): Promise<boolean> {
    for (;;) {
      if (this.#saved === null) return true; // never write before the first load: it could erase the stored note
      let html: string;
      try {
        html = this.#opts.read();
      } catch {
        return false;
      }
      if (html === this.#saved) {
        this.#failed = null;
        return true;
      }
      try {
        await this.#opts.save(html);
      } catch (e) {
        this.#failed = html;
        this.#opts.notify(`The note could not be saved. ${toDataError(e).message}`);
        return false; // the next edit tries again
      }
      this.#failed = null;
      this.#saved = html; // compared with the next read: whatever changed meanwhile is saved by the next turn
    }
  }

  /** Stops the timer; call flush() first if pending work should still be written. */
  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
