import { describe, it, expect } from 'vitest';
import { withMintedIds } from './bulk.js';

describe('withMintedIds', () => {
  it('keeps an id a spec names and mints one for a spec without', () => {
    const [named, bare] = withMintedIds([{ id: 'a', v: 1 }, { v: 2 }]);
    expect(named).toEqual({ id: 'a', v: 1 });
    expect(bare.v).toBe(2);
    expect(bare.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('mints an id for a spec whose id key holds nothing', () => {
    const out = withMintedIds([
      { id: undefined, v: 1 },
      { id: null, v: 2 },
    ]);
    for (const s of out) expect(s.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
