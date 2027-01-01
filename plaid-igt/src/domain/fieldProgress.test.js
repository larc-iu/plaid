import { describe, expect, it, vi } from 'vitest';
import { wordValueSpec } from './igtConfig.js';
import { fieldProgress, listedFields } from './fieldProgress.js';

const field = (id, name, scope, igt = {}) => ({ id, name, config: { igt: { scope, ...igt } } });
const on = { inList: true };
const project = (ignoredTokens) => ({
  id: 'p',
  textLayers: [
    {
      id: 'text',
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [
        {
          id: 'S',
          config: { plaid: { role: 'sentence' } },
          spanLayers: [field('tr', 'Gloss', 'Sentence', on), field('note', 'Note', 'Sentence')],
        },
        {
          id: 'W',
          config: { plaid: { role: 'word', ...(ignoredTokens ? { ignoredTokens } : {}) } },
          spanLayers: [field('wg', 'Gloss', 'Word', on), field('pos', 'POS', 'Word')],
        },
        {
          id: 'M',
          config: { plaid: { role: 'morpheme' } },
          spanLayers: [field('mg', 'Gloss', 'Morpheme', on)],
        },
      ],
    },
  ],
});
const punctuation = { type: 'unicodePunctuation', whitelist: [], blacklist: [] };

// A server that answers the counts given, and keeps what it was asked.
const clientOf = (tokens, filled) => ({
  tokenLayers: {
    countMatching: vi.fn(async ([layer], _value, { distinctExtents } = {}) => ({
      results: tokens[distinctExtents ? `${layer} words` : layer].map(([d, n]) => [layer, d, n]),
    })),
  },
  spanLayers: {
    countFilled: vi.fn(async (ids) => ({ results: filled.filter(([id]) => ids.includes(id)) })),
  },
});

describe('the fields shown in the document list', () => {
  it('are the ticked ones, word, morpheme and sentence, whatever their names', () => {
    expect(listedFields(project())).toEqual([
      { id: 'wg', name: 'Gloss', scope: 'Word' },
      { id: 'mg', name: 'Gloss', scope: 'Morpheme' },
      { id: 'tr', name: 'Gloss', scope: 'Sentence' },
    ]);
    expect(listedFields(null)).toEqual([]);
  });
});

describe('fieldProgress', () => {
  const tokens = {
    S: [['d1', 4]],
    W: [
      ['d1', 10],
      ['d2', 3],
    ],
    M: [['d1', 9]],
    'M words': [['d1', 6]],
  };

  it('counts each field by its own units, an undivided word as one morpheme', async () => {
    const client = clientOf(tokens, [
      ['wg', 'd1', null, null, 2],
      ['mg', 'd1', null, null, 5],
      ['tr', 'd1', null, null, 1],
    ]);
    const p = project(punctuation);
    expect(await fieldProgress(client, p, listedFields(p))).toEqual({
      d1: [
        { filled: 2, total: 10 },
        { filled: 5, total: 13 },
        { filled: 1, total: 4 },
      ],
      d2: [
        { filled: 0, total: 3 },
        { filled: 0, total: 3 },
        { filled: 0, total: 0 },
      ],
    });
  });

  it('counts a value a person made, contributed or confirmed, and no machine’s', async () => {
    const client = clientOf(tokens, [
      ['wg', 'd1', null, null, 1],
      ['wg', 'd1', 'contributed', null, 2],
      ['wg', 'd1', 'inferred', true, 4],
      ['wg', 'd1', 'inferred', null, 8],
      ['wg', 'd1', 'inferred', false, 16],
      ['wg', 'd1', 'direct', null, 32],
    ]);
    const p = project();
    const out = await fieldProgress(client, p, [{ id: 'wg', name: 'Gloss', scope: 'Word' }]);
    expect(out.d1).toEqual([{ filled: 7, total: 10 }]);
  });

  it('leaves the ignored tokens out of words and morphemes, not of sentences', async () => {
    const client = clientOf(tokens, []);
    const p = project(punctuation);
    await fieldProgress(client, p, listedFields(p));
    const rule = wordValueSpec(punctuation);
    const asked = client.tokenLayers.countMatching.mock.calls.map(([[id], value]) => [id, value]);
    expect(asked).toEqual([
      ['S', { regex: '' }],
      ['W', rule],
      ['M', rule],
      ['M', rule],
    ]);
    expect(client.spanLayers.countFilled.mock.calls).toEqual([
      [['wg', 'mg'], { metadataKeys: ['prov', 'provConfirmed'], value: rule }],
      [['tr'], { metadataKeys: ['prov', 'provConfirmed'] }],
    ]);
  });

  it('asks only for the scopes of its fields', async () => {
    const client = clientOf(tokens, []);
    await fieldProgress(client, project(), [{ id: 'tr', name: 'Gloss', scope: 'Sentence' }]);
    expect(client.tokenLayers.countMatching).toHaveBeenCalledTimes(1);
    expect(client.spanLayers.countFilled).toHaveBeenCalledTimes(1);
  });
});
