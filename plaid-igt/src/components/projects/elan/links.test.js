import { describe, it, expect } from 'vitest';
import { BECOMES } from '@/import/elan/settings';
import { documentPart, fieldPart, linksOf, litBy, unitPart } from './links.js';

const settings = new Map([['type', { becomes: BECOMES.MORPH_TYPE }]]);
const o = (ann, to, unit, rest = {}) => ({ ann, to, unit, key: 'k', why: null, ...rest });
const links = linksOf(
  [
    o('s1', 'sentence', 's1', { text: 'words', kept: 'tx' }),
    o('w1', 'word', 's1'),
    o('w2', 'word', 's1'),
    o('m1', 'morpheme', 'w1'),
    o('t1', 'morphemeField', 'm1', { key: 'type', field: 'type' }),
    o('g1', 'morphemeField', 'm1', { field: 'Gloss' }),
    o('g2', 'morphemeField', 'm1', { field: 'Gloss' }),
    o('d1', 'document', null, { field: 'Place' }),
    o('x1', null, null, { why: 'noUnit' }),
    o('s2', 'sentence', 's2', { text: 'line' }),
    o('w3', 'word', 's2'),
  ],
  settings,
);
const lit = (at) => {
  const r = litBy(links, at);
  return r && { anns: [...r.anns], parts: [...r.parts] };
};

describe('links between the drawing and In Plaid', () => {
  it('goes from a part to every annotation it was made from', () => {
    expect(lit({ part: fieldPart('m1', 'Gloss') }).anns).toEqual(['g1', 'g2']);
    expect(lit({ part: unitPart('m1') }).anns).toEqual(['m1', 't1']);
    // A sentence made of its words, and one with its own line.
    expect(lit({ part: unitPart('s1') }).anns).toEqual(['s1', 'w1', 'w2']);
    expect(lit({ part: unitPart('s2') }).anns).toEqual(['s2']);
    expect(lit({ part: documentPart('Place') }).anns).toEqual(['d1']);
    expect(lit({ part: fieldPart('m9', 'Gloss') })).toBeNull();
  });

  it('goes from an annotation to what it became, a value not imported to nothing', () => {
    expect(lit({ ann: 'w1' })).toEqual({ anns: ['w1'], parts: [unitPart('w1')] });
    expect(lit({ ann: 's1' }).parts).toEqual([unitPart('s1'), fieldPart('s1', 'tx')]);
    expect(lit({ ann: 'g2' }).parts).toEqual([fieldPart('m1', 'Gloss')]);
    expect(lit({ ann: 'x1' })).toBeNull();
  });
});
