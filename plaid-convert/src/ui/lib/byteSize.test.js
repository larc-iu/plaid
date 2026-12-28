import { describe, expect, it } from 'vitest';
import { formatMessage } from '../../messages.js';
import { byteSize } from './byteSize.js';

describe('byteSize', () => {
  it('is in the largest unit that reads as one or more, with a decimal only where it says something', () => {
    const said = [
      [0, '0 MB'],
      [1, '1 byte'],
      [999, '999 bytes'],
      [1500, '2 KB'],
      [999_600, '1 MB'],
      [209_715_200, '209.7 MB'],
      [999_960_000, '1 GB'],
      [1_240_000_000, '1.2 GB'],
      [5_000_000_000, '5 GB'],
      [2_000_000_000_000, '2,000 GB'],
    ];
    expect(said.map(([n]) => formatMessage(byteSize(n)))).toEqual(said.map(([, text]) => text));
  });
});
