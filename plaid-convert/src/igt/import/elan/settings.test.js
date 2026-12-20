import { describe, it, expect } from 'vitest';
import {
  BECOMES as B,
  defaultField,
  structuresOf,
  tierKeys,
  tierSummary,
  withPresets,
} from './settings.js';

// The key of a tier (the owner, 2026-12-20: what the same tier means), and
// the files grouped by structure for the drawings: the set of the keys of
// a file, nothing else.

const tier = (id, parentRef = null, participant = '', typeRef = 'assoc') => ({
  id,
  parentRef,
  participant,
  typeRef,
  annotations: [],
});
const TYPES = {
  assoc: { constraint: 'Symbolic_Association' },
  sub: { constraint: 'Symbolic_Subdivision' },
  inc: { constraint: 'Included_In' },
};
const file = (fileName, tiers) => ({ fileName, tiers, linguisticTypes: TYPES });
const keysOf = (f) => Object.fromEntries([...tierKeys(f)].map(([t, k]) => [t.id, k]));

describe('tierKeys', () => {
  it('writes the row names from the root and the link type, a top tier its row name', () => {
    const f = file('a.eaf', [tier('tx@A'), tier('wd@A', 'tx@A', 'A', 'sub'), tier('ft', 'wd@A')]);
    expect(keysOf(f)).toEqual({
      'tx@A': 'tx@',
      'wd@A': 'tx@ > wd@ (Symbolic_Subdivision)',
      ft: 'tx@ > wd@ > ft (Symbolic_Association)',
    });
  });

  it('gives each speaker’s tiers under each speaker’s parent one key, the ancestors being row names', () => {
    const f = file('a.eaf', [
      tier('tx@A'),
      tier('tx@B'),
      tier('base@A', 'tx@A'),
      tier('base@B', 'tx@B'),
    ]);
    expect(keysOf(f)['base@A']).toBe(keysOf(f)['base@B']);
  });

  it('tells apart one name under two parents and one name of two link types', () => {
    const a = file('a.eaf', [tier('tx'), tier('wd', 'tx', '', 'sub'), tier('ft', 'tx')]);
    const b = file('b.eaf', [tier('tx'), tier('wd', 'tx', '', 'sub'), tier('ft', 'wd')]);
    const c = file('c.eaf', [tier('tx'), tier('ft', 'tx', '', 'inc')]);
    expect(new Set([keysOf(a).ft, keysOf(b).ft, keysOf(c).ft]).size).toBe(3);
    expect(tierSummary([a, b, c]).filter((n) => n.name === 'ft')).toHaveLength(3);
  });

  it('takes a tier whose PARENT_REF names no tier as a top tier, and stops at a loop', () => {
    const f = file('a.eaf', [tier('ft', 'gone'), tier('x', 'y'), tier('y', 'x')]);
    expect(keysOf(f)).toEqual({
      ft: 'ft',
      x: 'y > x (Symbolic_Association)',
      y: 'x > y (Symbolic_Association)',
    });
  });

  it('keys settings, presets and the default field by the tier, the field named after its row', () => {
    const tx = { ...tier('tx@A', null, '', 'top'), annotations: [{ id: 'a', value: 'x' }] };
    const ft = { ...tier('ft@A', 'tx@A'), annotations: [{ id: 'f', ref: 'a', value: 'y' }] };
    const f = file('a.eaf', [tx, ft]);
    const s = withPresets([f], new Map([['tx@', { becomes: B.SENTENCES }]]));
    expect(s.get('tx@ > ft@ (Symbolic_Association)')).toEqual({
      becomes: B.ON_SENTENCE,
      field: 'ft',
    });
    expect(defaultField([f], 'tx@ > ft@ (Symbolic_Association)')).toBe('ft');
  });
});
const names = (list) => list.map((s) => s.files.map((f) => f.fileName));

describe('structuresOf', () => {
  it('groups files by the keys of their tiers, the most files first, a tie by first file', () => {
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

  it('tells apart one name under two parents, and one name of two link types', () => {
    const files = [
      file('a.eaf', [tier('tx'), tier('wd', 'tx'), tier('gl', 'wd')]),
      file('b.eaf', [tier('tx'), tier('wd', 'tx'), tier('gl', 'tx')]),
    ];
    expect(structuresOf(files)).toHaveLength(2);
    const typed = [
      file('a.eaf', [tier('tx'), tier('ft', 'tx')]),
      file('b.eaf', [tier('tx'), tier('ft', 'tx', '', 'inc')]),
    ];
    expect(structuresOf(typed)).toHaveLength(2);
  });
});
