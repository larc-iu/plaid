import { describe, it, expect, beforeEach } from 'vitest';
import { validateIgtDocument } from './validate.js';
import { getIgtLayerInfo } from './layerInfo.js';
import { buildRawDoc, resetIds } from './test-helpers.js';

const morph = (id, begin, end) => ({ id, text: 'text-1', begin, end, precedence: 1, metadata: {} });

beforeEach(() => resetIds());

describe('validateIgtDocument', () => {
  it('returns no findings for a well-formed document', () => {
    expect(validateIgtDocument(getIgtLayerInfo(buildRawDoc()))).toEqual([]);
  });

  it('does not flag a word with no stored morpheme', () => {
    // A word gets a morpheme from derive whether or not one is stored, so
    // having none stored is the ordinary state of an unanalyzed word, not a
    // repair that failed.
    const raw = buildRawDoc({ morphemes: [morph('m-1', 0, 3)] }); // w-2 has no morpheme
    const findings = validateIgtDocument(getIgtLayerInfo(raw));
    expect(findings.find((f) => f.code === 'morpheme-missing')).toBeUndefined();
  });

  it('warns about inverted alignment timing (un-healable — needs a human)', () => {
    const findings = validateIgtDocument(getIgtLayerInfo(buildRawDoc()), [
      { id: 'a1', begin: 0, end: 3, metadata: { timeBegin: 5, timeEnd: 2 } },
      { id: 'a2', begin: 4, end: 7, metadata: { timeBegin: 1, timeEnd: 3 } }, // fine
    ]);
    const f = findings.find((x) => x.code === 'alignment-time-inverted');
    expect(f).toMatchObject({ severity: 'warning', context: { id: 'a1' } });
    expect(findings.filter((x) => x.code === 'alignment-time-inverted')).toHaveLength(1);
  });

  it('warns about segments that overlap in time without different speakers, and not about cross-talk', () => {
    const findings = validateIgtDocument(getIgtLayerInfo(buildRawDoc()), [
      { id: 'a1', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 4, speaker: 'Ana' } },
      { id: 'a2', begin: 4, end: 7, metadata: { timeBegin: 3, timeEnd: 5, speaker: 'Ben' } }, // cross-talk
      { id: 'a3', begin: 8, end: 11, metadata: { timeBegin: 4.5, timeEnd: 6, speaker: 'Ben' } }, // Ben over Ben
    ]);
    const overlaps = findings.filter((x) => x.code === 'alignment-time-overlap');
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]).toMatchObject({ severity: 'warning', context: { ids: ['a2', 'a3'] } });
  });
});

describe('multi-word expressions', () => {
  const twoSentences = () =>
    buildRawDoc({
      body: 'the cat sat down',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 11 },
        { id: 'w-4', begin: 12, end: 16 },
      ],
      morphemes: [
        morph('m-1', 0, 3),
        morph('m-2', 4, 7),
        morph('m-3', 8, 11),
        morph('m-4', 12, 16),
      ],
      sentences: [
        { id: 's-1', begin: 0, end: 7 },
        { id: 's-2', begin: 8, end: 16 },
      ],
    });
  const vocabs = (links) => ({
    v1: { id: 'v1', name: 'Lexicon', items: [], vocabLinks: links },
  });
  const item = { id: 'i-1', form: 'the cat sat' };

  it('warns about an expression drawn short, and one not drawn at all', async () => {
    const { deriveSentences } = await import('./derive.js');
    const raw = twoSentences();
    const vocabularies = vocabs([
      { id: 'lk-partial', tokens: ['w-1', 'w-2', 'w-3'], vocabItem: item },
      { id: 'lk-split', tokens: ['w-2', 'w-3'], vocabItem: item },
      { id: 'lk-fine', tokens: ['w-3', 'w-4'], vocabItem: item },
    ]);
    const layerInfo = getIgtLayerInfo(raw);
    const { sentences } = deriveSentences(raw, layerInfo, vocabularies);
    const findings = validateIgtDocument(layerInfo, [], { sentences, vocabularies });
    expect(findings.map((f) => [f.code, f.context.linkId])).toEqual([
      ['mwe-partial', 'lk-partial'],
      ['mwe-undrawn', 'lk-split'],
    ]);
    expect(findings.every((f) => f.severity === 'warning')).toBe(true);
  });

  // H6-2: an expression is drawn in the sentence of its first word, and the
  // vocabulary page has no control that removes one link, so the message says
  // that rule and a way out that exists.
  it('says why one is not drawn and how to bring it back', async () => {
    const { deriveSentences } = await import('./derive.js');
    const raw = twoSentences();
    const vocabularies = vocabs([{ id: 'lk-split', tokens: ['w-2', 'w-3'], vocabItem: item }]);
    const layerInfo = getIgtLayerInfo(raw);
    const { sentences } = deriveSentences(raw, layerInfo, vocabularies);
    const [finding] = validateIgtDocument(layerInfo, [], { sentences, vocabularies });
    expect(finding.message).toBe(
      'The multi-word expression "the cat sat" has fewer than two words in the sentence of its first word, so it is not shown. Merge the sentences back to show it.',
    );
  });
});

describe('a morpheme in several pieces', () => {
  const codesOf = (...metadata) =>
    validateIgtDocument(getIgtLayerInfo(buildRawDoc()), [], {
      sentences: [
        {
          id: 's-1',
          tokens: [{ morphemes: metadata.map((md, i) => ({ id: `m-${i}`, metadata: md })) }],
        },
      ],
    }).map((f) => [f.code, f.severity, f.context.id]);

  it('is warned about when its form has more or fewer "_" than its list has gaps', () => {
    expect(
      codesOf(
        { form: 'ge_t', pieceGaps: [1, 1] },
        { form: 'a_b_c', pieceGaps: [1] },
        { form: 'get', pieceGaps: [1] },
      ),
    ).toEqual([
      ['pieces-mismatch', 'warning', 'm-0'],
      ['pieces-mismatch', 'warning', 'm-1'],
      ['pieces-mismatch', 'warning', 'm-2'],
    ]);
  });

  it('is fine with a gap of 0, and so is a "_" with no gap list', () => {
    expect(codesOf({ form: 'ge_t', pieceGaps: [0] }, { form: 'ge_t' }, { form: 'sag' })).toEqual(
      [],
    );
  });
});
