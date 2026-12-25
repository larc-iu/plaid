// Waveform envelopes kept in the browser's IndexedDB, so a recording opened
// again draws its waveform at once instead of waiting for the whole file to be
// read and reduced a second time. Keyed by the recording's versioned URL (the
// document's `mediaUrl`, whose `?v=` changes whenever the file is replaced),
// with the lanes of a recording with a speaker per channel under a key of
// their own, as in useWaveform's cache in memory.
//
// At most KEEP_BYTES of peaks are kept, the recordings drawn longest ago going
// first, and a recording whose peaks alone are more is not kept. An hour of
// one channel is about 14 MB. Where nothing can be kept (keptStore.js), the
// waveform is read from the recording as if nothing had been. Signing out
// forgets them all, as it does the precedent counts.

import { keptStore } from '@/lib/keptStore.js';

// 2: an envelope from a decode keeps its sound's length (`sound`), and is
// drawn at the sound's own times. Those kept before are dropped.
const DB_VERSION = 2;
export const KEEP_BYTES = 100 * 1024 * 1024;

// `used`: key -> {at, bytes}, when each was last drawn, and its size.
const run = keptStore({
  name: 'plaid-igt-waveforms',
  version: DB_VERSION,
  stores: ['envelopes', 'used'],
});

// Set on sign-out: nothing more is kept until the page loads again.
let closed = false;

const bytesOf = (drawn) =>
  drawn.envelope.peaks.byteLength +
  (drawn.envelopes ?? []).reduce((sum, e) => sum + e.peaks.byteLength, 0);

/**
 * The keys to forget so the rest add up to no more than `limit` bytes, given
 * every kept one's `{key, at, bytes}`: the most recently drawn are kept.
 */
export function keysToForget(entries, limit = KEEP_BYTES) {
  const newestFirst = [...entries].sort((a, b) => b.at - a.at);
  const forget = [];
  let sum = 0;
  for (const entry of newestFirst) {
    sum += entry.bytes;
    if (sum > limit) forget.push(entry.key);
  }
  return forget;
}

const isEnvelope = (e) => e && e.peaks instanceof Float32Array && Number.isFinite(e.level);

/**
 * The envelope kept for `key` (`{envelope, envelopes, channelCount}`, as
 * useWaveform draws it), or null. Counts as drawn now.
 */
export async function readKeptEnvelope(key) {
  const kept = await run('readwrite', (envelopes, used) => {
    const got = envelopes.get(key);
    const use = used.get(key);
    use.onsuccess = () => {
      if (use.result) used.put({ ...use.result, at: Date.now() }, key);
    };
    return () => got.result ?? null;
  });
  if (!kept || !isEnvelope(kept.envelope)) return null;
  if (kept.envelopes && !kept.envelopes.every(isEnvelope)) return null;
  return {
    envelope: kept.envelope,
    envelopes: kept.envelopes ?? null,
    channelCount: kept.channelCount ?? null,
    sound: kept.sound ?? null,
  };
}

/** Keep `drawn` under `key`, letting go of the oldest past KEEP_BYTES. */
export function keepEnvelope(key, drawn) {
  if (closed || !drawn || !isEnvelope(drawn.envelope)) return Promise.resolve(null);
  const bytes = bytesOf(drawn);
  if (bytes > KEEP_BYTES) return Promise.resolve(null);
  const record = {
    envelope: drawn.envelope,
    envelopes: drawn.envelopes ?? null,
    channelCount: drawn.channelCount ?? null,
    sound: drawn.sound ?? null,
  };
  return run('readwrite', (envelopes, used) => {
    envelopes.put(record, key);
    used.put({ key, at: Date.now(), bytes }, key);
    const all = used.getAll();
    all.onsuccess = () => {
      for (const old of keysToForget(all.result ?? [])) {
        envelopes.delete(old);
        used.delete(old);
      }
    };
    return null;
  });
}

/** Forget every envelope and keep nothing more (signing out). */
export function forgetEnvelopes() {
  closed = true;
  return run('readwrite', (envelopes, used) => {
    envelopes.clear();
    used.clear();
    return null;
  });
}
