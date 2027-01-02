// The spectrogram and the pitch of one recording, worked out tile by tile in
// a worker as a view asks for them.
//
// One tile is under way at a time. A view that moves on asks again, and what
// it no longer asks for is dropped before it is started, so nothing piles up
// behind a person scrolling. What has been worked out is kept, so going back
// to a stretch draws it at once: the spectrogram until the recording is left,
// being large, and the pitch for the page.

import { soundUnder } from './soundTiles.js';

// Tiles kept: four minutes of spectrogram, about 80 MB, and half an hour of
// pitch. The ones drawn longest ago go first.
const IMAGES_KEPT = 120;
const PITCHES_KEPT = 1000;

const keeping = (least, letGo = () => {}) => {
  const kept = new Map();
  let limit = least;
  return {
    // Room for `count` at once, however many that is: a view of several
    // channels on a wide screen.
    makeRoom(count) {
      limit = Math.max(least, count);
    },
    get(key) {
      const value = kept.get(key);
      if (value === undefined) return null;
      kept.delete(key);
      kept.set(key, value);
      return value;
    },
    has: (key) => kept.has(key),
    dropFrom(start) {
      for (const [key, value] of kept) {
        if (!key.startsWith(start)) continue;
        letGo(value);
        kept.delete(key);
      }
    },
    set(key, value) {
      kept.set(key, value);
      while (kept.size > limit) {
        const oldest = kept.keys().next().value;
        letGo(kept.get(oldest));
        kept.delete(oldest);
      }
    },
  };
};
const images = keeping(IMAGES_KEPT, (image) => image.close?.());
const pitches = keeping(PITCHES_KEPT);

const startSoundWorker = () =>
  new Worker(new URL('./soundWorker.js', import.meta.url), { type: 'module' });

/**
 * The analysis of the recording `key` names (its versioned URL).
 *
 * - `setSource(source)`: how its sound is read (openSoundSource), null while
 *   that is not known. What was asked for meanwhile starts then.
 * - `want(tiles)`: the tiles to work out, the first first, in place of every
 *   one asked for before: `{ index, channel, level, spectrogram, ranges }`.
 *   `channel` is null for all of them averaged, `level` what loudness is
 *   judged against, `ranges` the pitch ranges to track (`{floor, ceiling}`).
 * - `image(channel, index)`: a tile's spectrogram, black on nothing, 2 s by 0
 *   to 5 kHz, or null. `pitch(channel, index, range)`: its pitch (Hz every
 *   PITCH_STEP, 0 where there is no voice), or null.
 * - `subscribe(listener)` and `version()`: told each time a tile lands.
 * - `stop()`: ends the worker and lets the recording's spectrogram go.
 *
 * `onFail(error)` hears of a tile that could not be worked out. It is not
 * tried again until it is asked for again.
 */
export function createSoundAnalysis(
  key,
  { startWorker = startSoundWorker, onFail = () => {} } = {},
) {
  const listeners = new Set();
  let version = 0;
  let source = null;
  let queue = [];
  let busy = false;
  let stopped = false;
  let worker = null;
  let answer = null;
  let asked = 0;

  const imageKey = (channel, index) => `${key}|${channel}|${index}`;
  const pitchKey = (channel, index, { floor, ceiling }) =>
    `${key}|${channel}|${index}|${floor}-${ceiling}`;

  // What of a tile is not worked out yet, or null when all of it is.
  const missing = (tile) => {
    const spectrogram = tile.spectrogram && !images.has(imageKey(tile.channel, tile.index));
    const ranges = tile.ranges.filter((r) => !pitches.has(pitchKey(tile.channel, tile.index, r)));
    return spectrogram || ranges.length > 0 ? { ...tile, spectrogram, ranges } : null;
  };

  const inWorker = (message, transfer) =>
    new Promise((resolve, reject) => {
      if (!worker) {
        worker = startWorker();
        worker.onmessage = ({ data }) => answer?.(data);
        worker.onerror = (event) => {
          worker.terminate();
          worker = null;
          answer?.({ id: asked, error: event.message || 'The sound worker failed.' });
        };
      }
      asked += 1;
      answer = (data) => {
        if (data.id !== asked) return;
        answer = null;
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      worker.postMessage({ ...message, id: asked }, transfer);
    });

  const work = async (tile) => {
    const under = soundUnder(tile.index, tile.ranges);
    const sound = await source.cut(under.from, under.to, tile.channel);
    // The view moved on while the sound was read.
    if (stopped || !queue.includes(tile)) return;
    const { index, level, spectrogram, ranges } = tile;
    const made = await inWorker({ sound, index, level, spectrogram, ranges }, [
      sound.samples.buffer,
    ]);
    if (made.image) images.set(imageKey(tile.channel, index), made.image);
    ranges.forEach((range, i) =>
      pitches.set(pitchKey(tile.channel, index, range), made.pitches[i]),
    );
    version += 1;
    if (!stopped) for (const listener of listeners) listener();
  };

  const pump = async () => {
    if (busy || !source) return;
    busy = true;
    while (!stopped && source && queue.length > 0) {
      const tile = queue[0];
      try {
        await work(tile);
      } catch (error) {
        if (!stopped) onFail(error);
      }
      // A newer ask made its own queue, which may hold what has just landed.
      queue = queue.filter((t) => t !== tile && missing(t));
    }
    busy = false;
  };

  return {
    setSource(next) {
      source = next;
      pump();
    },
    want(tiles) {
      images.makeRoom(tiles.length);
      queue = tiles.map(missing).filter(Boolean);
      pump();
    },
    image: (channel, index) => images.get(imageKey(channel, index)),
    pitch: (channel, index, range) => pitches.get(pitchKey(channel, index, range)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    stop() {
      stopped = true;
      queue = [];
      worker?.terminate();
      worker = null;
      listeners.clear();
      images.dropFrom(`${key}|`);
    },
  };
}
