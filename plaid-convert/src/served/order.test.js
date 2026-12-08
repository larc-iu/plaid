import { describe, expect, it } from 'vitest';
import { configAsServed, decoded, metadataAsServed } from './order.js';

// The orders were read off a running core (CONV1 report): its answers to a
// project config and a document's metadata holding these keys.
const KEYS = [
  'zeta',
  'alpha',
  'Mike',
  'beta',
  '10',
  '2',
  'épée',
  'Ångström',
  'gamma',
  'delta',
  'eps',
  'yankee',
  'x-ray',
  'b',
];
const CORE_ORDER = [
  '2',
  '10',
  'gamma',
  'Mike',
  'delta',
  'yankee',
  'eps',
  'zeta',
  'Ångström',
  'b',
  'x-ray',
  'alpha',
  'beta',
  'épée',
];
const map = (keys) => Object.fromEntries(keys.map((k, i) => [k, i]));

describe('the key orders core serves', () => {
  it('serves a config map of more than eight keys in Clojure hash order', () => {
    expect(Object.keys(configAsServed(map(KEYS)))).toEqual(CORE_ORDER);
  });

  it('serves eight keys or fewer sorted, at every level of a config', () => {
    const served = configAsServed({ zz: { b: 1, a: 2 }, aa: 1, mm: 2 });
    expect(Object.keys(served)).toEqual(['aa', 'mm', 'zz']);
    expect(Object.keys(served.zz)).toEqual(['a', 'b']);
  });

  it('serves metadata keys in key order up to eight, hash order past that', () => {
    expect(Object.keys(metadataAsServed({ zz: 1, aa: 2, mm: 3 }))).toEqual(['aa', 'mm', 'zz']);
    expect(Object.keys(metadataAsServed(map(KEYS)))).toEqual(CORE_ORDER);
  });

  it('keeps a nested metadata map in the order the request decoder gave it', () => {
    const stored = decoded({ nested: { zz: 1, aa: 2, mm: 3 } }).nested;
    expect(Object.keys(metadataAsServed({ nested: stored }).nested)).toEqual(['mm', 'aa', 'zz']);
  });

  it('leaves arrays in their order', () => {
    expect(configAsServed({ k: [3, 1, 2] }).k).toEqual([3, 1, 2]);
  });
});
