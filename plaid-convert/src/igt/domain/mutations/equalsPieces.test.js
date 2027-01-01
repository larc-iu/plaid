import { describe, expect, it } from 'vitest';
import cases from '../../../ui/domain/pieces.conformance.json';
import { encliticAfter, equalsOfClitic, rereadEquals } from './equalsRule.js';

describe('the "=" rule by the order pieces are said in', () => {
  it.each(cases.equals)('$about', ({ pieces, changes }) => {
    expect(rereadEquals(pieces)).toEqual(changes);
  });

  it.each(cases.encliticAfter)('the enclitic a proclitic’s link frees: $about', (c) => {
    expect(c.pieces.map((_, k) => encliticAfter(c.pieces, k))).toEqual(c.after);
  });

  it('takes the "=" back from the clitic it typed, and from none inside a gap', () => {
    const word = (gaps) => [
      { metadata: { form: 'ge_t', pieceGaps: gaps } },
      { metadata: { form: 'sag' } },
      { metadata: { form: 'ni', equalsBefore: true } },
    ];
    expect(equalsOfClitic(word([1]), 2)).toEqual([2]);
    expect(equalsOfClitic(word([2]), 2)).toEqual([]);
  });
});
