// A file whose top tier holds only each sentence's number, the words under
// it (what ELAN makes when it imports a FLEx text): the patterns with no
// tier on Sentences and the tiers their words lie under
// (patternsWithoutSentences), the build once the number tier is the
// sentences, and why a value under a tier left out or unassigned is gray.
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { BECOMES as B, patternsWithoutSentences, tierKeys, withPresets } from './settings.js';
import { buildFromOutcomes } from './writeDocuments.js';
import { eafXml, settingsOf } from '../../../../test/elanOutcomes.js';
import { NUMBERED as T, NUMBERED_SENTENCES, numberedEaf } from '../../../../test/numberedEaf.js';

const TYPES = {
  assoc: 'Symbolic_Association',
  subdiv: 'Symbolic_Subdivision',
  timesub: 'Time_Subdivision',
};
const numbered = (name = 'n.eaf') => readEaf(numberedEaf(), name);
const keyOf = (file, id) => tierKeys(file).get(file.tiers.find((t) => t.id === id));
// The settings of `o` by row name, with the presets.
const settings = (files, o) => withPresets(files, settingsOf(o, files));
const SPINE = {
  [T.words]: B.WORDS,
  [T.morphemes]: B.MORPHEMES,
  [T.glosses]: B.GLOSSES,
  [T.pos]: B.ON_WORD,
  [T.translation]: B.ON_SENTENCE,
};

describe('patternsWithoutSentences', () => {
  it('names the number tier the words lie under, whether it is left out or unassigned', () => {
    const file = numbered();
    const under = [keyOf(file, T.number)];
    for (const number of [{ [T.number]: B.OUT }, {}, { [T.number]: B.ON_SENTENCE }]) {
      const [p, ...more] = patternsWithoutSentences(
        [file],
        settings([file], { ...SPINE, ...number }),
      );
      expect(more).toEqual([]);
      expect(p).toMatchObject({ group: 0, files: ['n.eaf'], under });
      expect(p.keys).toHaveLength(6);
    }
  });

  it('gives no pattern once a tier is on Sentences', () => {
    const file = numbered();
    const s = settings([file], { ...SPINE, [T.number]: B.SENTENCES });
    expect(patternsWithoutSentences([file], s)).toEqual([]);
  });

  it('names no tier where nothing is on Words', () => {
    const file = numbered();
    const [p] = patternsWithoutSentences([file], settings([file], { [T.number]: B.OUT }));
    expect(p.under).toEqual([]);
  });

  it('names no tier for a Words tier that is a top tier, and the parent of one that is not', () => {
    const file = readEaf(
      eafXml(
        [
          { id: 'tok', anns: [['k1', 'a', 0, 100]] },
          { id: 'ref', anns: [['r1', '1', 0, 900]] },
          { id: 'wd', type: 'subdiv', parent: 'ref', anns: [['w1', 'b', 'r1']] },
        ],
        TYPES,
      ),
      'a.eaf',
    );
    expect(patternsWithoutSentences([file], settings([file], { tok: B.WORDS }))[0].under).toEqual(
      [],
    );
    expect(
      patternsWithoutSentences([file], settings([file], { tok: B.WORDS, wd: B.WORDS }))[0].under,
    ).toEqual(['ref']);
  });

  it('names the tier above a Words tier that lies under another Words tier, never a Words tier (LOW-4)', () => {
    const file = readEaf(
      eafXml(
        [
          { id: 'ref', anns: [['r1', '1', 0, 900]] },
          { id: 'W1', type: 'subdiv', parent: 'ref', anns: [['w1', 'b', 'r1']] },
          { id: 'W2', type: 'subdiv', parent: 'W1', anns: [['v1', 'c', 'w1']] },
        ],
        TYPES,
      ),
      'a.eaf',
    );
    const s = settings([file], { ref: B.OUT, W1: B.WORDS, W2: B.WORDS });
    expect(patternsWithoutSentences([file], s)[0].under).toEqual(['ref']);
  });

  it('gives one tier for the tiers of several speakers, which are one tier', () => {
    const file = readEaf(
      eafXml(
        [
          { id: 'tx@Ana', anns: [['a1', '1', 0, 900]] },
          { id: 'wd@Ana', type: 'subdiv', parent: 'tx@Ana', anns: [['w1', 'b', 'a1']] },
          { id: 'tx@Ben', anns: [['b1', '2', 900, 1800]] },
          { id: 'wd@Ben', type: 'subdiv', parent: 'tx@Ben', anns: [['w2', 'c', 'b1']] },
        ],
        TYPES,
      ),
      'a.eaf',
    );
    const [p] = patternsWithoutSentences([file], settings([file], { 'wd@': B.WORDS }));
    expect(p.under).toEqual(['tx@']);
    expect(p.keys).toHaveLength(2);
  });

  it('names each top tier with words under it, and only the patterns with no tier on Sentences', () => {
    const two = readEaf(
      eafXml(
        [
          { id: 'A', anns: [['a1', '1', 0, 900]] },
          { id: 'wa', type: 'subdiv', parent: 'A', anns: [['w1', 'b', 'a1']] },
          { id: 'B', anns: [['b1', '2', 900, 1800]] },
          { id: 'wb', type: 'subdiv', parent: 'B', anns: [['w2', 'c', 'b1']] },
          { id: 'note', anns: [['n1', 'x', 0, 1800]] },
        ],
        TYPES,
      ),
      'two.eaf',
    );
    const file = numbered();
    const s = settings([two, file], {
      wa: B.WORDS,
      wb: B.WORDS,
      note: B.OUT,
      ...SPINE,
      [T.number]: B.SENTENCES,
    });
    const found = patternsWithoutSentences([two, file], s);
    expect(found).toHaveLength(1);
    expect(found[0].files).toEqual(['two.eaf']);
    expect(found[0].under).toEqual(['A', 'B']);
  });

  it('names no tier that a pattern with a tier on Sentences also has (H-SETTINGS-1)', () => {
    // p.eaf: num > txt > w, txt on Sentences. q.eaf: num > w.
    const p = readEaf(
      eafXml(
        [
          { id: 'num', anns: [['n1', '7', 0, 900]] },
          { id: 'txt', type: 'assoc', parent: 'num', anns: [['t1', 'bo ri', 'n1']] },
          { id: 'w', type: 'subdiv', parent: 'txt', anns: [['w1', 'bo', 't1']] },
        ],
        TYPES,
      ),
      'p.eaf',
    );
    const q = readEaf(
      eafXml(
        [
          { id: 'num', anns: [['n1', '1', 0, 900]] },
          { id: 'w', type: 'subdiv', parent: 'num', anns: [['w1', 'sa', 'n1']] },
        ],
        TYPES,
      ),
      'q.eaf',
    );
    const s = settings([p, q], { num: B.OUT, txt: B.SENTENCES, w: B.WORDS });
    const found = patternsWithoutSentences([p, q], s);
    expect(found.map((x) => x.files)).toEqual([['q.eaf']]);
    expect(found[0].under).toEqual([]);
  });
});

describe('the number tier as Sentences', () => {
  it('makes each sentence of its words, keeps its number as a field, and stores every word, each last one too', () => {
    const file = numbered();
    const s = settings([file], { ...SPINE, [T.number]: B.SENTENCES });
    const b = buildFromOutcomes([file], s);
    const doc = b.documents[0];
    const lost = b.outcomes.filter((o) => !o.to && o.why !== 'sameAsWord');
    expect(lost).toEqual([]);
    const cps = [...doc.body];
    expect(doc.sentences.map((x) => cps.slice(x.begin, x.end).join('').trim())).toEqual(
      NUMBERED_SENTENCES.map((x) => x.words.map(([w]) => w).join(' ')),
    );
    expect(doc.sentences.map((x) => x.fields[T.number])).toEqual(['1', '2']);
    const sentences = b.outcomes.filter((o) => o.to === 'sentence');
    expect(sentences.map((o) => [o.value, o.text, o.kept])).toEqual([
      ['1', 'words', T.number],
      ['2', 'words', T.number],
    ]);
    const words = b.outcomes.filter((o) => o.to === 'word');
    expect(words.map((o) => [o.value, o.unit])).toEqual([
      ['tavi', 'p1'],
      ['moku', 'p1'],
      ['ren', 'p1'],
      ['suli', 'p2'],
      ['tavi', 'p2'],
    ]);
  });
});

describe('a value under a tier left out or unassigned', () => {
  it('names that tier, the word under it and the morpheme under the word', () => {
    const file = numbered();
    for (const [number, why] of [
      [{ [T.number]: B.OUT }, 'leftOut'],
      [{}, 'notChosen'],
    ]) {
      const b = buildFromOutcomes([file], settings([file], { ...SPINE, ...number }));
      const of = (id) => b.outcomes.find((o) => o.ann === id);
      for (const id of ['p1w3', 'p1t', 'p1w3m1', 'p1w3p'])
        expect(of(id)).toMatchObject({ to: null, parentOff: { tier: T.number, why } });
    }
  });

  it('names none under a tier assigned elsewhere, or where a blank unit is named', () => {
    const file = numbered();
    const b = buildFromOutcomes([file], settings([file], { ...SPINE, [T.number]: B.ON_DOCUMENT }));
    const w = b.outcomes.find((o) => o.ann === 'p1w1');
    expect(w.why).toBe('noUnit');
    expect(w.parentOff).toBeUndefined();
  });
});
