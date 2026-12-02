import { describe, it, expect } from 'vitest';
import { shownWordLink } from './wordLink.js';

const KAI = { id: 'i-kai', linkId: 'l-1', prov: 'human' };
const KEI = { id: 'i-kei', linkId: 'l-2', prov: 'human' };
const morph = (id, vocabItem = null, extra = {}) => ({ id, vocabItem, ...extra });
const word = (vocabItem, morphemes) => ({ id: 'w-1', vocabItem, morphemes });

describe('shownWordLink', () => {
  it('hidden: a word with no link shows its only stored morpheme’s link, on that morpheme', () => {
    expect(shownWordLink(word(null, [morph('m-1', KAI)]), false)).toEqual({
      tokenId: 'm-1',
      vocabItem: KAI,
    });
  });

  it('hidden: the word’s own link wins, and the morpheme’s stays hidden', () => {
    expect(shownWordLink(word(KEI, [morph('m-1', KAI)]), false)).toEqual({
      tokenId: 'w-1',
      vocabItem: KEI,
    });
  });

  it('hidden: a word of two or more morphemes shows none of their links', () => {
    expect(shownWordLink(word(null, [morph('m-1', KAI), morph('m-2')]), false)).toEqual({
      tokenId: 'w-1',
      vocabItem: null,
    });
    expect(shownWordLink(word(null, [morph('m-1', KAI), morph('m-2', KEI)]), false)).toEqual({
      tokenId: 'w-1',
      vocabItem: null,
    });
  });

  it('hidden: an unlinked or virtual morpheme gives the word nothing', () => {
    expect(shownWordLink(word(null, [morph('m-1')]), false)).toEqual({
      tokenId: 'w-1',
      vocabItem: null,
    });
    const virtual = morph('virtual:w-1', KAI, { virtual: true });
    expect(shownWordLink(word(null, [virtual]), false).tokenId).toBe('w-1');
    expect(shownWordLink(word(null, []), false).tokenId).toBe('w-1');
    expect(shownWordLink(word(null, undefined), false).tokenId).toBe('w-1');
  });

  it('shown: always the word’s own link', () => {
    expect(shownWordLink(word(null, [morph('m-1', KAI)]), true)).toEqual({
      tokenId: 'w-1',
      vocabItem: null,
    });
    expect(shownWordLink(word(KEI, [morph('m-1', KAI)]), true)).toEqual({
      tokenId: 'w-1',
      vocabItem: KEI,
    });
  });
});
