import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, makeFakeClient, resetIds, makeIgtDoc } from './test-helpers.js';
import { deriveSentences } from './derive.js';
import { getIgtLayerInfo } from './layerInfo.js';

// REV-IGTDERIVE: a vocabulary renamed elsewhere and read again
// (`refreshVocabulary`, the lexicon popover opening) with every entry as it
// was. The linked morpheme's summary carries the vocabulary's name
// (derive.js `linkSummary`), which the pair picker shows in a project with
// two vocabularies.

beforeEach(() => resetIds());

describe('a vocabulary renamed elsewhere, its entries unchanged', () => {
  it('names the linked morpheme with the new name once read again', async () => {
    const client = makeFakeClient();
    const doc = makeIgtDoc({
      raw: buildRawDoc({}),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: {} },
      vocabularies: {
        v1: {
          id: 'v1',
          name: 'Lex',
          timeModified: 1,
          items: [{ id: 'i-cat', form: 'cat' }],
          vocabLinks: [{ id: 'l-1', tokens: ['m-1'], vocabItem: { id: 'i-cat', form: 'cat' } }],
        },
      },
      client,
    });
    expect(doc.sentences[0].tokens[0].morphemes[0].vocabItem?.vocabName).toBe('Lex');
    client.vocabLayers.get = async () => ({
      id: 'v1',
      name: 'Renamed',
      timeModified: 2,
      items: [{ id: 'i-cat', form: 'cat' }],
    });
    expect(await doc.refreshVocabulary('v1')).toBe(true);
    expect(doc.vocabularies.v1.name).toBe('Renamed');
    const fresh = deriveSentences(doc.raw, getIgtLayerInfo(doc.raw), doc.vocabularies);
    expect(fresh.sentences[0].tokens[0].morphemes[0].vocabItem?.vocabName).toBe('Renamed');
    expect(doc.sentences[0].tokens[0].morphemes[0].vocabItem?.vocabName).toBe('Renamed');
  });
});
