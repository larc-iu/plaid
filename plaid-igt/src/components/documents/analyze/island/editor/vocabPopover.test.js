import { describe, it, expect, beforeEach } from 'vitest';
import { vocabPopover } from './vocabPopover.js';
import { buildRawDoc, makeFakeClient, makeIgtDoc, resetIds } from '@/domain/test-helpers.js';

beforeEach(() => resetIds());

// What the popover works out from a vocabulary is kept while the vocabulary's
// entry list and settings are the same objects. An edit that does not touch
// the lexicon keeps both.
describe('the lexicon popover view', () => {
  it('is kept across an edit that leaves the lexicon alone', async () => {
    const doc = makeIgtDoc({
      raw: buildRawDoc({}),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: {} },
      vocabularies: {
        v1: {
          id: 'v1',
          items: [{ id: 'i-cat', form: 'cat' }],
          config: { fields: [{ name: 'Gloss', inline: true }] },
          vocabLinks: [],
        },
      },
      client: makeFakeClient(),
    });
    const popover = { doc, ...vocabPopover };
    const before = popover._vocabMemoFor('v1');
    const config = doc.vocabularies.v1.config;
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'X', null);
    expect(doc.vocabularies.v1.config).toBe(config);
    expect(popover._vocabMemoFor('v1')).toBe(before);
  });
});
