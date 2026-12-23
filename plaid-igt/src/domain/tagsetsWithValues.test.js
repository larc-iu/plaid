import { describe, it, expect } from 'vitest';
import { tagsetsWithValues } from './tagsetsSave.js';

describe('tagsetsWithValues', () => {
  it('adds a tag a value holds twice once', () => {
    const live = {
      config: {
        igt: { tagsets: { T: { delimiters: '.', mode: 'closed', values: [{ value: 'SG' }] } } },
      },
    };
    const { fresh, next } = tagsetsWithValues(live, 'T', ['FOO', 'SG', 'FOO']);
    expect(fresh).toEqual([{ value: 'FOO' }]);
    expect(next.T.values.map((v) => v.value)).toEqual(['SG', 'FOO']);
  });
});
