import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoteAutosave } from './autosave';

function setup(initial = 'a') {
  let content = initial;
  const save = vi.fn<(html: string) => Promise<unknown>>().mockResolvedValue({});
  const notify = vi.fn();
  const autosave = new NoteAutosave({ read: () => content, save, notify });
  autosave.markLoaded(initial);
  return {
    autosave,
    save,
    notify,
    type: (html: string) => {
      content = html;
      autosave.edited();
    },
  };
}

/** A save the test finishes by hand. */
function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = () => res({});
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('autosave', () => {
  it('coalesces typing into one save 500 ms after the last edit', async () => {
    const { save, type } = setup();
    type('<p>h</p>');
    await vi.advanceTimersByTimeAsync(400);
    type('<p>he</p>');
    await vi.advanceTimersByTimeAsync(400);
    type('<p>hey</p>');
    await vi.advanceTimersByTimeAsync(499);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('<p>hey</p>');
  });

  it('does not save when the content equals what was loaded or last saved', async () => {
    const { autosave, save, type } = setup('x');
    type('x');
    await vi.advanceTimersByTimeAsync(600);
    expect(await autosave.flush()).toBe(true);
    expect(save).not.toHaveBeenCalled();
    type('y');
    await vi.advanceTimersByTimeAsync(500);
    type('y'); // unchanged since the save
    await vi.advanceTimersByTimeAsync(600);
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(save).toHaveBeenCalledTimes(1); // and nothing more is written
  });

  it('keeps one save in flight and saves the latest content afterwards', async () => {
    const { save, type } = setup();
    const first = deferred();
    save.mockReturnValueOnce(first.promise);
    type('one');
    await vi.advanceTimersByTimeAsync(500);
    expect(save).toHaveBeenCalledTimes(1);
    type('two');
    await vi.advanceTimersByTimeAsync(500); // the timer fires while the first save is still running
    expect(save).toHaveBeenCalledTimes(1);
    type('three');
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls.map((c) => c[0])).toEqual(['one', 'three']);
    await vi.advanceTimersByTimeAsync(600);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('flush() saves at once and resolves only after the save in flight is done', async () => {
    const { autosave, save, type } = setup();
    const slow = deferred();
    save.mockReturnValueOnce(slow.promise);
    type('now');
    let done = false;
    const flushed = autosave.flush().then((ok) => {
      done = ok;
      return ok;
    });
    expect(save).toHaveBeenCalledWith('now');
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    slow.resolve();
    expect(await flushed).toBe(true);
  });

  it('flush() waits for work that finishes after it was called, too', async () => {
    const { autosave, save, type } = setup();
    const first = deferred();
    save.mockReturnValueOnce(first.promise);
    type('a1');
    await vi.advanceTimersByTimeAsync(500);
    type('a2');
    const flushed = autosave.flush();
    first.resolve();
    await flushed;
    expect(save.mock.calls.map((c) => c[0])).toEqual(['a1', 'a2']);
  });

  it('a failed save keeps the note unsaved, shows a toast and is tried again on the next edit', async () => {
    const { autosave, save, notify, type } = setup();
    save.mockRejectedValueOnce({ kind: 'unavailable', message: 'Disk full.' });
    type('lost?');
    await vi.advanceTimersByTimeAsync(500);
    expect(notify).toHaveBeenCalledWith('The note could not be saved. Disk full.');
    expect(autosave.failedHtml).toBe('lost?');
    expect(await autosave.flush()).toBe(true); // nothing was lost: the retry works
    expect(save).toHaveBeenCalledTimes(2);
    expect(autosave.failedHtml).toBeNull();
  });

  it('flush() resolves false (never rejects) when the save fails, and the next edit retries', async () => {
    const { autosave, save, type } = setup();
    save.mockRejectedValue(new Error('boom'));
    type('x');
    expect(await autosave.flush()).toBe(false);
    expect(autosave.failedHtml).toBe('x');
    save.mockResolvedValue({});
    type('xy');
    await vi.advanceTimersByTimeAsync(500);
    expect(save).toHaveBeenLastCalledWith('xy');
    expect(autosave.failedHtml).toBeNull();
  });

  it('never saves before the first load, whatever the editor holds', async () => {
    let content = '';
    const save = vi.fn().mockResolvedValue({});
    const autosave = new NoteAutosave({ read: () => content, save, notify: vi.fn() });
    content = 'typed too early';
    autosave.edited();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await autosave.flush()).toBe(true);
    expect(save).not.toHaveBeenCalled();
    autosave.markLoaded('stored');
    content = 'stored';
    expect(await autosave.flush()).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it('an unknown stored note (markLoaded with no html) is overwritten by the first flush', async () => {
    let content = 'kept from the last editor';
    const save = vi.fn().mockResolvedValue({});
    const autosave = new NoteAutosave({ read: () => content, save, notify: vi.fn() });
    autosave.markLoaded(null);
    expect(await autosave.flush()).toBe(true);
    expect(save).toHaveBeenCalledWith('kept from the last editor');
    content = '';
    expect(await autosave.flush()).toBe(true);
    expect(save).toHaveBeenLastCalledWith('');
  });

  it('only reads while it waits: it never writes to the page by itself', async () => {
    const read = vi.fn(() => 'a');
    const autosave = new NoteAutosave({
      read,
      save: vi.fn().mockResolvedValue({}),
      notify: vi.fn(),
    });
    autosave.markLoaded('a');
    autosave.edited();
    expect(read).not.toHaveBeenCalled(); // not even a read until the pause is over
    await vi.advanceTimersByTimeAsync(500);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
