import { describe, expect, it } from 'vitest';
import { composeData } from './compose.js';

// Cases from plaid-core's `plaid.util.canonical` tests and its docstrings.
describe('composeData', () => {
  it('composes keys and values at every depth, a text too whatever its marks', () => {
    expect(composeData({ 'cafe\u0301': ['e\u0301'], body: 'e\u0301 x' })).toEqual({
      'caf\u00e9': ['\u00e9'],
      body: '\u00e9 x',
    });
  });

  it('leaves out of a letter a mark that does not compose with it', () => {
    // e with a dot below and an acute: the dot composes (U+1EB9), the acute
    // stays a mark of its own, as no letter holds both.
    expect(composeData('e\u0323\u0301')).toBe('\u1eb9\u0301');
  });

  it('drops a key that composes to one the map already has', () => {
    expect(composeData({ 'caf\u00e9': 1, 'cafe\u0301': 2 })).toEqual({ 'caf\u00e9': 1 });
  });
});
