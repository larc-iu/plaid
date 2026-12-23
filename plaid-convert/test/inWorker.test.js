// convertInWorker with a stand-in for the browser's Worker, which copies
// what it is sent as a real one does.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertInWorker } from '../tool/inWorker.js';

afterEach(() => vi.unstubAllGlobals());

describe('a conversion in a worker', () => {
  it('rejects, and ends the worker, where a choice cannot be copied to it', async () => {
    const ended = vi.fn();
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          queueMicrotask(() => this.onmessage({ data: { type: 'ready' } }));
        }
        postMessage(message) {
          structuredClone(message);
        }
        terminate = ended;
      },
    );
    vi.stubGlobal(
      'URL',
      Object.assign(class extends URL {}, {
        createObjectURL: () => 'blob:x',
        revokeObjectURL: () => {},
      }),
    );
    const options = { title: () => 'a function' };
    await expect(convertInWorker([], { from: 'srt', to: 'vtt', options })).rejects.toThrow(
      /could not be cloned/,
    );
    expect(ended).toHaveBeenCalledOnce();
  });
});
