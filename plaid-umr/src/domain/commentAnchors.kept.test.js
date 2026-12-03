import { describe, it, expect, afterAll } from 'vitest';
import { buildAnchorIndex } from './commentAnchors.js';
import { __test } from '@ui/lib/i18n.js';

// The anchor of a sentence an edit left as it was is the one worked out for it
// before. The property: over random edits (sentences kept, replaced, added,
// removed, moved) and a change of language, the index reads exactly as one
// built with nothing kept.

const seeded = (seed) => {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), a | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return Math.floor((((x ^ (x >>> 14)) >>> 0) / 4294967296) * n);
  };
};

let made = 0;
const row = (r) => {
  made += 1;
  return {
    tokenId: `s${made}`,
    index: r(3) ? made : undefined,
    number: r(2) ? r(50) : undefined,
    text: ['a short one', 'x'.repeat(80), '  ', 'قرأ الولد.'][r(4)],
  };
};

describe('anchors kept per sentence', () => {
  afterAll(() => __test.switchLanguage('en'));

  it('read exactly as anchors built from nothing, over random edits', async () => {
    let switches = 0;
    for (let seed = 1; seed <= 30; seed += 1) {
      const r = seeded(seed);
      let sentences = Array.from({ length: 3 + r(10) }, () => row(r));
      for (let step = 0; step < 60; step += 1) {
        const next = [...sentences];
        const op = r(6);
        if (op === 0 && next.length) next[r(next.length)] = row(r);
        else if (op === 1) next.splice(r(next.length + 1), 0, row(r));
        else if (op === 2 && next.length) next.splice(r(next.length), 1);
        else if (op === 3 && next.length > 1) next.push(next.shift());
        else if (op === 4) {
          await __test.switchLanguage(r(2) ? 'fr' : 'en', { 'Sentence {n}': 'Phrase {n}' });
        }
        sentences = next;
        // A sentence with no token is no anchor.
        if (step === 30) sentences = [...sentences, { text: 'none' }];
        const doc = { id: 'd', name: 'Doc', sentences };
        switches += op === 4 ? 1 : 0;
        expect(buildAnchorIndex(doc), `seed ${seed} step ${step}`).toEqual(
          buildAnchorIndex(doc, null),
        );
      }
    }
    expect(switches).toBeGreaterThan(20);
  });
});
