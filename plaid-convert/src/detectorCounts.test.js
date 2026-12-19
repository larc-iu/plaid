// The catalog's detectors pinned to counts on the made-up fixtures, which are
// small enough to count by hand: a detector that counts half, or twice, or
// another feature's things, fails here even where the reality check, which
// compares a detector with itself, cannot see it. A change to a fixture or a
// detector rewrites test/detectorCounts.json deliberately, read line by line.

import { describe, expect, it } from 'vitest';
import { fixtureCases } from '../test/losses.js';
import { answered } from '../test/fixtures.js';
import pinned from '../test/detectorCounts.json';
import { importWithoutServer as importWithoutServerWith } from './convert.js';
import { uuidv7 } from './client/ids.js';
import { snapshotOfReads } from './igt/fidelity/snapshotReads.js';
import { projectFeatures } from './igt/fidelity/lossReport.js';

// The package takes the ids and the time from its caller: these give
// fresh ids and one fixed time, as the converter's tool gives fresh ids
// and now.
const given = (options) => ({ mint: uuidv7, exportedAt: '2026-12-10T12:00:00.000Z', ...options });
const importWithoutServer = (inputs, options) => importWithoutServerWith(inputs, given(options));

describe('the catalog counts the fixtures as counted by hand', () => {
  for (const c of fixtureCases()) {
    it(c.caseName, async () => {
      const { reads } = await importWithoutServer(c.files, {
        from: c.from,
        choices: answered(c.from),
      });
      const snap = await snapshotOfReads(reads, { media: false });
      const counts = Object.fromEntries(projectFeatures(snap).map((f) => [f.id, f.count]));
      expect(counts).toEqual(pinned[c.caseName]);
    });
  }

  it('pins some counts a reader can check against the fixtures', () => {
    // fixtures.js: the FLEx backup's one text has two sentences and four
    // words (its periods are punctuation, no word), three of them analyzed
    // into four morphemes, each linked to an entry. Its vocabulary has six
    // headwords, one of them over two senses: eight entries, seven with a
    // gloss (all but the headword over the senses).
    expect(pinned.fwbackup['token.sentence']).toBe(2);
    expect(pinned.fwbackup['token.word']).toBe(4);
    expect(pinned.fwbackup['link.morpheme']).toBe(4);
    expect(pinned.fwbackup['item.sense']).toBe(2);
    expect(pinned.fwbackup['item.morphType']).toBe(8);
    expect(pinned.fwbackup['item.gloss']).toBe(7);
    // The real shapes run "nela.ilo" together across a sentence end.
    expect(pinned['fwbackup-shapes']['token.wordsInOneRun']).toBe(1);
    expect(pinned.fwbackup['token.wordsInOneRun']).toBeUndefined();
  });
});
