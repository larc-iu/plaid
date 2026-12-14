import { describe, it, expect, beforeEach, vi } from 'vitest';

// Waveform envelopes kept in the browser. What matters: what comes back is
// what went in, to the bit; the most recently drawn are what is kept; and
// signing out forgets them all and keeps nothing more.

// Just enough of IndexedDB: one database of named stores, requests that answer
// on a later tick, a transaction that completes after its requests.
function fakeIndexedDb() {
  const stores = new Map();
  const later = (fn) => setTimeout(fn, 0);
  const db = {
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore: (name) => stores.set(name, new Map()),
    deleteObjectStore: (name) => stores.delete(name),
    transaction: () => {
      const tx = {};
      let open = 0;
      const request = (compute) => {
        const req = {};
        open += 1;
        later(() => {
          req.result = compute();
          req.onsuccess?.();
          open -= 1;
          if (open === 0) later(() => open === 0 && tx.oncomplete?.());
        });
        return req;
      };
      tx.objectStore = (name) => {
        const data = stores.get(name);
        return {
          get: (key) => request(() => structuredClone(data.get(key))),
          getAll: () => request(() => [...data.values()].map((v) => structuredClone(v))),
          put: (value, key) => request(() => data.set(key, structuredClone(value)) && key),
          delete: (key) => request(() => data.delete(key)),
          clear: () => request(() => data.clear()),
        };
      };
      return tx;
    },
  };
  return {
    stores,
    open: () => {
      const req = { result: db };
      later(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

let idb;
let store;
beforeEach(async () => {
  idb = fakeIndexedDb();
  globalThis.indexedDB = idb;
  vi.resetModules();
  store = await import('./envelopeStore.js');
});

const envelopeOf = (n, seed = 1) => ({
  peaks: Float32Array.from({ length: n }, (_, i) => ((i * seed) % 97) / 97 + 1e-7 * seed),
  level: 0.5 + seed / 1000,
});

describe('envelopeStore', () => {
  it('hands back what was kept, to the bit, lanes, channel count and sound with it', async () => {
    const drawn = {
      envelope: envelopeOf(5000, 3),
      envelopes: [envelopeOf(5000, 5), envelopeOf(5000, 7)],
      channelCount: 2,
      sound: 4.98,
    };
    await store.keepEnvelope('/media?v=1#channels', drawn);
    const back = await store.readKeptEnvelope('/media?v=1#channels');
    expect(Array.from(back.envelope.peaks)).toEqual(Array.from(drawn.envelope.peaks));
    expect(back.envelope.level).toBe(drawn.envelope.level);
    expect(back.envelopes.map((e) => Array.from(e.peaks))).toEqual(
      drawn.envelopes.map((e) => Array.from(e.peaks)),
    );
    expect(back.channelCount).toBe(2);
    expect(back.sound).toBe(4.98);
    expect(await store.readKeptEnvelope('/media?v=2')).toBeNull();
  });

  it('keeps no flat line of a recording that could not be decoded', async () => {
    await store.keepEnvelope('k', { envelope: 'failed', envelopes: null, channelCount: null });
    expect(await store.readKeptEnvelope('k')).toBeNull();
  });

  it('lets go of the recordings drawn longest ago past the limit', () => {
    const mb = 1024 * 1024;
    const entries = [
      { key: 'a', at: 1, bytes: 40 * mb },
      { key: 'b', at: 4, bytes: 40 * mb },
      { key: 'c', at: 3, bytes: 40 * mb },
      { key: 'd', at: 2, bytes: 10 * mb },
    ];
    // b and c are the most recent, 80 MB; d would make 90, a 130.
    expect(store.keysToForget(entries, 100 * mb).sort()).toEqual(['a']);
    expect(store.keysToForget(entries, 85 * mb).sort()).toEqual(['a', 'd']);
    expect(store.keysToForget([], 1)).toEqual([]);
  });

  it('keeps no more than the limit in the browser, the newest first', async () => {
    // Four make the limit exactly: a quarter of it each, four bytes a peak.
    const big = store.KEEP_BYTES / 16;
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 1));
    for (const key of ['a', 'b', 'c', 'd'])
      await store.keepEnvelope(key, { envelope: envelopeOf(big) });
    // a is drawn again, so b is now the one drawn longest ago.
    expect(await store.readKeptEnvelope('a')).not.toBeNull();
    await store.keepEnvelope('e', { envelope: envelopeOf(big) });
    expect([...idb.stores.get('envelopes').keys()].sort()).toEqual(['a', 'c', 'd', 'e']);
    expect([...idb.stores.get('used').keys()].sort()).toEqual(['a', 'c', 'd', 'e']);
  });

  it('does not keep a recording bigger than the limit on its own', async () => {
    const huge = store.KEEP_BYTES / 4 + 1;
    await store.keepEnvelope('k', { envelope: { peaks: new Float32Array(huge), level: 1 } });
    expect(idb.stores.get('envelopes')?.size ?? 0).toBe(0);
  });

  it('signing out forgets every envelope and keeps nothing written after', async () => {
    await store.keepEnvelope('k', { envelope: envelopeOf(10) });
    await store.forgetEnvelopes();
    expect(idb.stores.get('envelopes').size).toBe(0);
    await store.keepEnvelope('k', { envelope: envelopeOf(10) });
    expect(idb.stores.get('envelopes').size).toBe(0);
    expect(await store.readKeptEnvelope('k')).toBeNull();
  });

  it('keeps and reads nothing, quietly, where the browser has no IndexedDB', async () => {
    globalThis.indexedDB = undefined;
    vi.resetModules();
    const none = await import('./envelopeStore.js');
    expect(await none.keepEnvelope('k', { envelope: envelopeOf(10) })).toBeNull();
    expect(await none.readKeptEnvelope('k')).toBeNull();
  });
});
