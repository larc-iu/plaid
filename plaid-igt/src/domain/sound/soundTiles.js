// The recording is worked through in tiles of two seconds, counted from its
// start. What a tile holds depends on the recording and the tile alone, never
// on the stretch on screen, so the pitch line stays as it is while a person
// scrolls, and a tile worked out once is drawn again at every zoom.

import { SOUND_RATE, RESAMPLE_ROOM, resampleTo16k } from './resample.js';
import { pitchRoom, trackPitch } from './pitch.js';
import { COLUMNS_PER_SECOND, SPECTROGRAM_ROOM, spectrogramInk } from './spectrogram.js';

export const TILE_SECONDS = 2;
/** Seconds between two pitch values. */
const PITCH_STEP = 0.01;
const PITCHES_PER_TILE = Math.round(TILE_SECONDS / PITCH_STEP);
// Sound the pitch tracker is given each side of a tile, since a voice is
// followed from moment to moment.
const PITCH_PAD = 0.5;

/** The tiles that `from` to `to` seconds touch, the ones nearest its middle first. */
export function tilesOver(from, to) {
  const tiles = [];
  if (!(to > from)) return tiles;
  for (let i = Math.max(0, Math.floor(from / TILE_SECONDS)); i * TILE_SECONDS < to; i += 1) {
    tiles.push(i);
  }
  const middle = (from + to) / 2 / TILE_SECONDS - 0.5;
  return tiles.sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
}

/** The seconds of sound tile `index` is worked out from. */
export function soundUnder(index, ranges) {
  const room = Math.max(
    SPECTROGRAM_ROOM,
    ...ranges.map(({ floor }) => PITCH_PAD + pitchRoom(floor)),
  );
  return {
    from: Math.max(0, index * TILE_SECONDS - room - RESAMPLE_ROOM),
    to: (index + 1) * TILE_SECONDS + room + RESAMPLE_ROOM,
  };
}

/** The time of a tile's pitch value `i`, in seconds on the recording. */
export const pitchTime = (index, i) => index * TILE_SECONDS + (i + 0.5) * PITCH_STEP;

/**
 * What tile `index` holds: `ink`, the spectrogram's (spectrogramInk), when
 * `spectrogram`, and `pitches`, one Float32Array of Hz for each of `ranges`
 * (`{ floor, ceiling }`), 0 where there is no voice. `sound` is
 * `{ samples, rate, start }` over soundUnder's stretch, `start` being the
 * first sample's number in the recording.
 */
export function analyseTile({ sound, index, level, spectrogram, ranges }) {
  const under = soundUnder(index, ranges);
  const first = Math.floor((under.from + RESAMPLE_ROOM) * SOUND_RATE);
  const last = Math.ceil((under.to - RESAMPLE_ROOM) * SOUND_RATE);
  const samples = resampleTo16k(sound, first, last - first);
  const tileStart = index * TILE_SECONDS * SOUND_RATE - first;
  return {
    ink: spectrogram
      ? spectrogramInk(samples, tileStart, TILE_SECONDS * COLUMNS_PER_SECOND, level)
      : null,
    pitches: ranges.map(({ floor, ceiling }) => {
      const pad = Math.min(Math.round(PITCH_PAD / PITCH_STEP), index * PITCHES_PER_TILE);
      const count = pad + PITCHES_PER_TILE + Math.round(PITCH_PAD / PITCH_STEP);
      const times = Float64Array.from(
        { length: count },
        (_, i) => pitchTime(index, i - pad) - first / SOUND_RATE,
      );
      const hz = trackPitch(samples, SOUND_RATE, times, { floor, ceiling, level });
      return hz.slice(pad, pad + PITCHES_PER_TILE);
    }),
  };
}
