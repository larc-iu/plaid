import { describe, it, expect } from 'vitest';
import { structuresOf } from './settings.js';

// The files grouped by structure for the drawings: the set of (tier name,
// parent tier name) pairs of a file, nothing else.

const tier = (id, parentRef = null, participant = '') => ({
  id,
  parentRef,
  participant,
  annotations: [],
});
const file = (fileName, tiers) => ({ fileName, tiers });
const names = (list) => list.map((s) => s.files.map((f) => f.fileName));

describe('structuresOf', () => {
  it('groups files by their (tier name, parent name) pairs, the most files first, a tie by first file', () => {
    const tree = [tier('tx'), tier('wd', 'tx'), tier('mb', 'wd')];
    const files = [
      file('a.eaf', [tier('utt'), tier('ft', 'utt')]),
      file('b.eaf', tree),
      file('c.eaf', [tier('mb', 'wd'), tier('tx'), tier('wd', 'tx')]),
      file('d.eaf', [tier('Words')]),
      file('e.eaf', [tier('utt'), tier('ft', 'utt')]),
      file('f.eaf', [tier('Words')]),
      file('g.eaf', tree),
    ];
    expect(names(structuresOf(files))).toEqual([
      ['b.eaf', 'c.eaf', 'g.eaf'],
      ['a.eaf', 'e.eaf'],
      ['d.eaf', 'f.eaf'],
    ]);
  });

  it('takes a tier name with a speaker as its row, so files of other speakers share a structure', () => {
    const files = [
      file('a.eaf', [tier('tx@A'), tier('tx@B'), tier('wd@A', 'tx@A')]),
      file('b.eaf', [tier('tx@C'), tier('wd@C', 'tx@C')]),
      file('c.eaf', [tier('tx@C'), tier('wd@C')]),
    ];
    expect(names(structuresOf(files))).toEqual([['a.eaf', 'b.eaf'], ['c.eaf']]);
  });

  it('tells apart one name under two parents', () => {
    const files = [
      file('a.eaf', [tier('tx'), tier('wd', 'tx'), tier('gl', 'wd')]),
      file('b.eaf', [tier('tx'), tier('wd', 'tx'), tier('gl', 'tx')]),
    ];
    expect(structuresOf(files)).toHaveLength(2);
  });
});
