// A whole conversion is a function of its inputs, its choices, its time and
// its id source: every made-up fixture converted twice to every format, with
// the same `exportedAt` and an id source that repeats (sequentialIds), gives
// the same bytes and the same warnings. A format a fixture cannot go to is
// refused the same way both times.

import { describe, expect, it } from 'vitest';
import { convert, EXPORTS } from './convert.js';
import { sequentialIds } from './ids.js';
import { ALL } from '../test/fixtures.js';

const EXPORTED_AT = '2026-12-08T12:00:00.000Z';

const once = async (files, from, to) => {
  try {
    const out = await convert(files, {
      from,
      to,
      measure: false,
      exportedAt: EXPORTED_AT,
      mint: sequentialIds(Date.parse(EXPORTED_AT)),
    });
    return { files: out.files, warnings: out.warnings };
  } catch (e) {
    return { refused: e.message };
  }
};

describe('the same inputs, time and id source give the same bytes', () => {
  for (const [from, files] of Object.entries(ALL())) {
    it(`${from} to every format`, async () => {
      for (const to of Object.keys(EXPORTS)) {
        const a = await once(files, from, to);
        const b = await once(files, from, to);
        expect(b, `${from} to ${to}`).toEqual(a);
      }
    });
  }
});
