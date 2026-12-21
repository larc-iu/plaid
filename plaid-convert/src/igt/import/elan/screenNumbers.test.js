// The property the import screen rests on: every number it shows is a sum
// over the build's outcomes, the same outcomes Import writes. Each row's
// line (countsOf byName), the changes on import (importChanges) and the
// documents' own counts (sumsOf), over random settings of made-up files.

import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { BECOMES as B, NAMED, tierSummary, withPresets } from './settings.js';
import { buildFromOutcomes } from './writeDocuments.js';
import { ROW_REASONS, countsOf, rowLine } from './counts.js';
import { CHANGE, importChanges } from './changes.js';
import { eafXml, sumsOf } from '../../../../test/elanOutcomes.js';

const SUB = 'Symbolic_Subdivision';
const ASSOC = 'Symbolic_Association';
const INCL = 'Included_In';
// Two speakers' sentences, words under them and morphemes under the
// words, glosses, a translation, a timed tier of notes inside the
// sentences and one over two of them, a title over the whole file, a
// word whose one morpheme is the word again, and blanks here and there.
const story = eafXml(
  [
    {
      id: 'tx@A',
      participant: 'A',
      anns: [
        ['a1', 'los perros', 0, 1000],
        ['a2', '', 1000, 2000],
        ['a3', 'come', 2000, 3000],
      ],
    },
    { id: 'tx@B', participant: 'B', anns: [['b1', 'si', 500, 1500]] },
    {
      id: 'wd@A',
      type: 'sub',
      parent: 'tx@A',
      anns: [
        ['w1', 'los', 'a1'],
        ['w2', 'perros', 'a1', 'w1'],
        ['w3', 'come', 'a3'],
      ],
    },
    { id: 'wd@B', type: 'sub', parent: 'tx@B', anns: [['wb1', 'si', 'b1']] },
    {
      id: 'mb@A',
      type: 'sub',
      parent: 'wd@A',
      anns: [
        ['m1', 'lo', 'w1'],
        ['m2', '-s', 'w1', 'm1'],
        ['m3', 'perro', 'w2'],
        ['m4', '-s', 'w2', 'm3'],
        ['m5', 'come', 'w3'],
      ],
    },
    {
      id: 'ge@A',
      type: 'assoc',
      parent: 'mb@A',
      anns: [
        ['g1', 'the', 'm1'],
        ['g2', 'PL', 'm2'],
        ['g3', 'dog', 'm3'],
        ['g4', '', 'm4'],
        ['g5', '', 'm5'],
      ],
    },
    {
      id: 'ft@A',
      type: 'assoc',
      parent: 'tx@A',
      anns: [
        ['f1', 'the dogs', 'a1'],
        ['f3', 'eats', 'a3'],
      ],
    },
    {
      id: 'nt',
      type: 'incl',
      anns: [
        ['n1', 'laugh', 100, 400],
        ['n2', 'over', 800, 2500],
      ],
    },
    { id: 'title', anns: [['t1', 'The dogs', 0, 3000]] },
    { id: 'empty', anns: [] },
  ],
  { sub: SUB, assoc: ASSOC, incl: INCL },
);
const plain = eafXml([
  { id: 'tx@A', participant: 'A', anns: [['p1', 'uno dos', 0, 900]] },
  { id: 'ft@A', type: 'assoc', parent: 'tx@A', anns: [['pf1', 'one two', 'p1']] },
  { id: 'title', anns: [['pt1', 'Count', 0, 900]] },
]);
const FILES = [readEaf(story, 'story.eaf'), readEaf(plain, 'plain.eaf')];
const ALL = Object.values(B);

// A random choice of settings, most often the sentences on tx, the words
// on wd and the morphemes on mb, so that each reason comes up.
const LIKELY = { 'tx@': B.SENTENCES, 'wd@': B.WORDS, 'mb@': B.MORPHEMES };
const random = (rand, summary) => {
  const chosen = new Map();
  for (const { key, name } of summary) {
    if (rand(4) === 0) continue;
    const becomes = LIKELY[name] && rand(3) ? LIKELY[name] : ALL[rand(ALL.length)];
    chosen.set(key, NAMED.has(becomes) ? { becomes, field: rand(2) ? name : 'F' } : { becomes });
  }
  return chosen;
};

const LOST_KIND = {
  leftOut: CHANGE.LEFT_OUT,
  noUnit: CHANGE.NO_UNIT,
  over: CHANGE.OVER,
  otherSpeaker: CHANGE.OTHER_SPEAKER,
  tooLong: CHANGE.TOO_LONG,
  notAType: CHANGE.NOT_A_TYPE,
};

describe('every number on the import screen', () => {
  it('is a sum over the outcomes Import writes, whatever the settings', () => {
    let seed = 11;
    const rand = (n) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      // The high bits: the low bits of this generator repeat every few
      // turns, so that some choices never came together.
      return Math.floor((seed / 2 ** 31) * n);
    };
    const summary = tierSummary(FILES);
    for (let round = 0; round < 300; round += 1) {
      const settings = withPresets(FILES, random(rand, summary));
      const build = buildFromOutcomes(FILES, settings);
      const { outcomes } = build;
      const counts = countsOf(outcomes);
      // One outcome for each annotation of the files.
      const annotations = FILES.flatMap((f) => f.tiers.flatMap((t) => t.annotations)).length;
      expect(outcomes).toHaveLength(annotations);
      // Each row: its values, those imported and those not, by reason.
      for (const n of summary) {
        const c = counts.byKey.get(n.key) ?? { annotations: 0, imported: 0, why: {}, to: {} };
        const mine = outcomes.filter((o) => o.key === n.key);
        expect(c.annotations).toBe(n.annotations);
        expect(c.annotations).toBe(mine.length);
        expect(c.imported).toBe(mine.filter((o) => o.to).length);
        expect(c.imported + Object.values(c.why).reduce((a, b) => a + b, 0)).toBe(c.annotations);
        for (const [why, k] of Object.entries(c.why))
          expect(k).toBe(mine.filter((o) => o.why === why).length);
        // What the row shows adds up: its values are those imported plus
        // each reason it names, so no reason goes unsaid (RP37 M1, which
        // the sums over every reason above could not see).
        const line = rowLine(c, settings.get(n.key));
        expect(line.values).toBe(mine.filter((o) => o.why !== 'empty').length);
        if (line.imported != null) {
          expect(line.imported + line.notImported.reduce((a, x) => a + x.n, 0)).toBe(line.values);
          for (const o of mine)
            if (!o.to && o.why !== 'empty') expect(ROW_REASONS).toContain(o.why);
        } else if (!settings.get(n.key)) expect(line.values).toBe(n.filled);
        // The values it says are joined: those sharing a field of a unit.
        expect(c.joined ?? 0).toBe(mine.filter((o) => o.unit && o.joined > 1).length);
      }
      // The changes on import: each kind's count the outcomes of its reason.
      const changes = importChanges(build);
      const nOf = (kind) => changes.find((c) => c.kind === kind)?.n ?? 0;
      for (const [why, kind] of Object.entries(LOST_KIND))
        expect(nOf(kind)).toBe(
          outcomes.filter((o) => o.why === why || (why === 'tooLong' && o.lineTooLong)).length,
        );
      expect(nOf(CHANGE.TEXT_FROM_WORDS)).toBe(outcomes.filter((o) => o.to && o.kept).length);
      expect(nOf(CHANGE.DOCUMENT_JOINED)).toBe(outcomes.filter((o) => o.to === 'document').length);
      // The Import card's counts and each document's units and fields.
      expect(build.documents).toHaveLength(FILES.length);
      expect(build.stats.sentences).toBe(outcomes.filter((o) => o.to === 'sentence').length);
      expect(build.stats.words).toBe(outcomes.filter((o) => o.to === 'word').length);
      expect(sumsOf(FILES, build, settings)).toEqual([]);
    }
  });
});
