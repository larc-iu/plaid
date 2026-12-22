import { describe, expect, it } from 'vitest';
import { entryIdsIn } from './index.js';

describe('the entries a pattern names', () => {
  it('are found by their ids, each once and in order', () => {
    const pattern = '( w[entry="ka" & entry.id="b"] | m[ENTRY . id != "a" | entry.id="b"] )';
    expect(entryIdsIn(pattern)).toEqual(['b', 'a']);
    expect(entryIdsIn('w[entry="ka"]')).toEqual([]);
  });
  it('are found in a pattern half typed, and not in a comment, a text or another field', () => {
    expect(entryIdsIn('m[entry.id="a" & entry.id="b')).toEqual(['a']);
    expect(entryIdsIn('m[entry.id= # "a"\n"b" & form=')).toEqual(['b']);
    expect(
      entryIdsIn('# entry.id="a"\nm[form="entry.id=" & `entry`.id="c" & entry.id=""]'),
    ).toEqual([]);
  });
});
