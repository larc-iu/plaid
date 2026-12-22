import { describe, it, expect } from 'vitest';
import { compileSearch, targetChoices } from './index.js';

// What Bulk Edit can change of a pattern, and the one query that finds it.

const names = (src) => targetChoices(src).targets.map((x) => [x.name, x.unit]);
const offers = (src) => targetChoices(src).offers.map((o) => o.pattern);

describe('targetChoices', () => {
  it.each([
    ['a single item, by itself', 'm[gloss="A"]', [[null, 'm']]],
    ['a single item with a body', 'w[pos="n"]{ m[] .. m[] }', [[null, 'w']]],
    ['one name', 'w[pos="v"]{ m[gloss=/PERF/]@a }', [['a', 'm']]],
    [
      'every name',
      'w{ m[]@a m[]@b }@c',
      [
        ['c', 'w'],
        ['a', 'm'],
        ['b', 'm'],
      ],
    ],
    ['a name in every alternative', '( w[pos="v"]@a | w[pos="n"]@a )', [['a', 'w']]],
    ['alternatives of one unit', '( m[gloss] | m[!gloss] )', [[null, 'm']]],
    ['alternatives of two units', '( m[] | w[] )', []],
    ['one name on two units', '( w[]@a | m[]@a )', []],
    ['a repeated item', 'm[]{2}', []],
    ['a name on a repeated item', 'w{ m[]+@a }', []],
    ['several items', 'm[] m[]', []],
  ])('%s', (_, src, expected) => {
    expect(names(src)).toEqual(expected);
  });

  it('offers to name each item that can be, after its body and repetition', () => {
    expect(offers('w[pos="v"]{ m[] } w[]')).toEqual([
      'w[pos="v"]{ m[] }@a w[]',
      'w[pos="v"]{ m[]@a } w[]',
      'w[pos="v"]{ m[] } w[]@a',
    ]);
  });

  it('offers no absent, optional or repeated item, and no name in use', () => {
    expect(offers('w{ m[]+@a m[] m[]? }')).toEqual([
      'w{ m[]+@a m[] m[]? }@b',
      'w{ m[]+@a m[]@b m[]? }',
    ]);
    expect(offers('m[]{2}')).toEqual([]);
  });

  it('offers the items in the braces of a single item, which is a target itself', () => {
    const src = 'w{ m[gloss="go"] .. m[gloss="NEG"] }';
    expect(names(src)).toEqual([[null, 'w']]);
    expect(offers(src)).toEqual([
      'w{ m[gloss="go"]@a .. m[gloss="NEG"] }',
      'w{ m[gloss="go"] .. m[gloss="NEG"]@a }',
    ]);
    expect(offers('w[]')).toEqual([]);
    expect(offers('w{ m[]@a }')).toEqual([]);
  });

  it('counts a place by code points', () => {
    expect(offers('m[gloss="𐐷"] m[]')[0]).toBe('m[gloss="𐐷"]@a m[]');
  });

  it('throws the error of a pattern that cannot be read', () => {
    expect(() => targetChoices('m[')).toThrow(
      expect.objectContaining({ name: 'SearchPatternError' }),
    );
  });
});

const TARGET = {
  projectId: 'P',
  layers: { s: 'S', w: 'W', m: 'M' },
  fields: { s: [], w: [{ id: 'WP', name: 'pos' }], m: [{ id: 'MG', name: 'gloss' }] },
  wordValue: null,
  lexicon: false,
  documentFields: ['Genre'],
};
const planOf = (src, name = null) => compileSearch(src, TARGET, { limits: {}, change: { name } });

describe('compileSearch for a change', () => {
  it('asks once for the documents and the matches of the named item', () => {
    const q = planOf('w[pos="v"]{ m[gloss="A"]@a m[]@b }', 'b').targets();
    expect(q.find).toHaveLength(2);
    expect(q.find[0]).toBe('?D');
    expect(q.where).toContainEqual(['token', q.find[1], expect.objectContaining({ layer: 'M' })]);
    expect(q.limit).toBe(100000);
  });

  it('names the fields the pattern reads, and whether it reads the document', () => {
    const { reads } = planOf('w[pos="v"]{ m[!gloss]@a }', 'a');
    expect([...reads.layers].sort()).toEqual(['MG', 'WP']);
    expect(reads.document).toBe(false);
    expect(planOf('w[] where doc.Genre="story"').reads).toEqual({
      layers: new Set(),
      document: true,
    });
  });

  it('finds the document of a match kept to some documents, whichever way it matched', () => {
    const { where } = planOf(
      '( m[gloss="A"]@a m[] | m[] m[gloss="B"]@a ) where doc="Kula"',
      'a',
    ).targets();
    expect(where).toContainEqual(['document', '?D', { name: 'Kula' }]);
    expect(where).toContainEqual(['=', '?r1.doc', '?D']);
  });

  it('is on no plan that is not for a change', () => {
    expect(compileSearch('w[]', TARGET, { limits: {} }).targets).toBeUndefined();
  });
});
