import { describe, expect, it } from 'vitest';
import { fillHandles, handleParts, handleReader, handlesIn } from './noteHandles.js';

const search = (handle, pattern) => ({ id: handle, handle, pattern });
const searches = [
  search('q1', 'a'),
  search('q2', 'broken'),
  search('q3', 'c'),
  search('q12', 'slow'),
];
const counts = {
  a: { state: 'ok', total: 2440 },
  broken: { state: 'error', error: new Error('no') },
  c: { state: 'ok', total: 0 },
  slow: { state: 'loading' },
};
const read = handleReader(searches, (pattern) => counts[pattern]);

describe('a count named in an argument', () => {
  it('fills in any search of the note, a count of 0 too', () => {
    expect(fillHandles('{q1} of {q3}', read)).toBe('2,440 of 0');
  });

  it('leaves as typed a handle that is gone, failing or not counted yet', () => {
    expect(fillHandles('{q2} {q4} {q12} {q1', read)).toBe('{q2} {q4} {q12} {q1');
  });

  it('lists the handles with no count, once each', () => {
    const texts = ['{q1} {q2} {q9}', '{q9} {q12}'];
    expect(handlesIn(texts, read, ['gone', 'error'])).toEqual(['q2', 'q9']);
    expect(handlesIn(texts, read, ['loading'])).toEqual(['q12']);
  });

  it('reads a handle in capitals or with spaces', () => {
    expect(fillHandles('{Q1} of { q3 }', read)).toBe('2,440 of 0');
    expect(handlesIn(['{ Q9 }'], read, ['gone'])).toEqual(['q9']);
    expect(handleParts('{ Q1 }')).toEqual([{ text: '{ Q1 }', handle: 'q1' }]);
  });

  it('tells what a link stands for from a count, and waits for one still read', () => {
    const at = { state: 'ok' };
    const links = [{ handle: 'r1' }, { handle: 'r2' }];
    const both = handleReader(searches, (p) => counts[p], links, new Map([['r1', at]]));
    expect(both('r1')).toEqual({ state: 'link', link: at });
    expect(both('r2').state).toBe('loading');
    expect(both('r3').state).toBe('gone');
    expect(fillHandles('{q1} {r1}', both)).toBe('2,440 {r1}');
  });

  it('tells a handle from the text around it', () => {
    expect(handleParts('no {x}')).toBeNull();
    expect(handleParts('a {q1}.')).toEqual([
      { text: 'a ' },
      { text: '{q1}', handle: 'q1' },
      { text: '.' },
    ]);
  });
});
