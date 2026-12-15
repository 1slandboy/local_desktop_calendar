import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Tauri side of the note commands (src/lib/api.ts talks to the real core only inside Tauri, so the Tauri
// functions are replaced by recorders and the page is made to look like a Tauri window before api.ts loads).
const tauri = vi.hoisted(() => {
  (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  return { invoke: vi.fn(), listen: vi.fn() };
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: tauri.listen }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({}) }));

import { api, isDataError } from './api';

beforeEach(() => {
  tauri.invoke.mockReset();
  tauri.listen.mockReset();
});

describe('note commands through Tauri', () => {
  it('getNote calls get_note and setNote calls set_note with the html', async () => {
    tauri.invoke.mockResolvedValueOnce({ html: '<p>a</p>', updatedAt: 5 });
    expect(await api.getNote()).toEqual({ html: '<p>a</p>', updatedAt: 5 });
    expect(tauri.invoke).toHaveBeenLastCalledWith('get_note', undefined);

    tauri.invoke.mockResolvedValueOnce({ html: '<p>b</p>', updatedAt: 6 });
    expect(await api.setNote('<p>b</p>')).toEqual({ html: '<p>b</p>', updatedAt: 6 });
    expect(tauri.invoke).toHaveBeenLastCalledWith('set_note', { html: '<p>b</p>' });
  });

  it('noteFlushDone calls note_flush_done with the request id and whether the note was saved', async () => {
    tauri.invoke.mockResolvedValueOnce(undefined);
    await api.noteFlushDone(7, true);
    expect(tauri.invoke).toHaveBeenLastCalledWith('note_flush_done', { id: 7, saved: true });
    tauri.invoke.mockResolvedValueOnce(undefined);
    await api.noteFlushDone(8, false);
    expect(tauri.invoke).toHaveBeenLastCalledWith('note_flush_done', { id: 8, saved: false });
  });

  it('onFlushNote listens to flush-note and hands the request id (the payload) to the handler', async () => {
    const stop = vi.fn();
    tauri.listen.mockResolvedValueOnce(stop);
    const seen: number[] = [];
    expect(await api.onFlushNote((id) => seen.push(id))).toBe(stop);
    expect(tauri.listen).toHaveBeenCalledTimes(1);
    const [event, callback] = tauri.listen.mock.calls[0];
    expect(event).toBe('flush-note');
    callback({ payload: 41 });
    callback({ payload: 42 });
    expect(seen).toEqual([41, 42]);
  });

  it('a refused save rejects with the core’s typed error', async () => {
    tauri.invoke.mockRejectedValueOnce({ kind: 'invalid', message: 'The note is too long.' });
    const error = await api.setNote('x').catch((e: unknown) => e);
    expect(isDataError(error) && error).toEqual({
      kind: 'invalid',
      message: 'The note is too long.',
    });
  });

  it('a plain-string rejection (bad arguments) becomes an invalid error', async () => {
    tauri.invoke.mockRejectedValueOnce('invalid args `html` for command `set_note`');
    const error = await api.setNote('x').catch((e: unknown) => e);
    expect(isDataError(error) && error.kind).toBe('invalid');
  });
});
