// The export is a function of what a project reads as and the time it is
// stamped with: every format written twice from the same reads is the same
// bytes, and while it writes nothing reads the clock, draws a random number,
// fetches or makes an id. Run over every made-up fixture of the converter,
// planned (ELAN, TextGrid, subtitles) or imported into the stand-in, and
// every export format with its default preset.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXPORTS, exportReads, importWithoutServer } from './convert.js';
import { ALL } from '../test/fixtures.js';

const EXPORTED_AT = '2026-12-08T12:00:00.000Z';

// The globals a pure export never touches, each counted while one runs.
let touched = [];
const watched = [];
const watch = (obj, key, name) => {
  const orig = obj[key];
  obj[key] = function watchedGlobal(...args) {
    touched.push(name);
    return orig.apply(this, args);
  };
  watched.push(() => {
    obj[key] = orig;
  });
};
let RealDate;
beforeEach(() => {
  touched = [];
  watch(Math, 'random', 'Math.random');
  watch(globalThis, 'fetch', 'fetch');
  watch(globalThis.crypto, 'randomUUID', 'crypto.randomUUID');
  watch(globalThis.crypto, 'getRandomValues', 'crypto.getRandomValues');
  RealDate = Date;
});
afterEach(() => {
  globalThis.Date = RealDate;
  while (watched.length) watched.pop()();
});

const bytesOf = (out) => out.files.map((f) => [f.name, [...f.bytes].join(',')]);

describe('every format writes the same bytes twice, touching no clock, chance or network', () => {
  for (const [from, files] of Object.entries(ALL())) {
    if (from === 'lexicon') continue;
    it(`from ${from}`, async () => {
      // The import may mint ids and read the clock: only the export is watched.
      const { reads } = await importWithoutServer(files, {
        from,
        choices: { name: { value: 'Same twice' } },
      });
      touched = [];
      globalThis.Date = class WatchedDate extends RealDate {
        constructor(...args) {
          if (args.length === 0) touched.push('new Date()');
          super(...args);
        }
        static now() {
          touched.push('Date.now');
          return RealDate.now();
        }
      };
      for (const to of Object.keys(EXPORTS)) {
        let first;
        try {
          first = await exportReads(reads, to, { exportedAt: EXPORTED_AT });
        } catch (e) {
          // A format that cannot take what was read refuses the same way twice.
          await expect(exportReads(reads, to, { exportedAt: EXPORTED_AT })).rejects.toThrow(
            e.message,
          );
          continue;
        }
        const second = await exportReads(reads, to, { exportedAt: EXPORTED_AT });
        expect(bytesOf(second), to).toEqual(bytesOf(first));
        expect(second.warnings, to).toEqual(first.warnings);
      }
      expect(touched).toEqual([]);
    });
  }

  it('an export needs its time from the caller', async () => {
    const { reads } = await importWithoutServer(ALL().srt, { from: 'srt' });
    await expect(exportReads(reads, 'srt', {})).rejects.toThrow(/exportedAt/);
  });
});
