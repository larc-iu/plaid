import { describe, it, expect } from 'vitest';
import { discoverExportLayers, intersectSelection } from './exportLayers.js';

// Mirrors the substrate conventions: roles under config.plaid.role, scope
// under config.igt.scope, orthographies under config.igt.orthographies.
const role = (r) => ({ plaid: { role: r } });
const scoped = (name, scope, lang, more = {}) => ({
  name,
  config: { igt: { scope, ...(lang ? { lang } : {}), ...more } },
});

const PROJECT = {
  textLayers: [
    {
      config: role('baseline'),
      tokenLayers: [
        {
          config: {
            ...role('word'),
            igt: { orthographies: [{ name: 'IPA' }, { name: 'Translit' }] },
          },
          spanLayers: [
            scoped('POS', 'Word', null, { lexiconField: 'pos' }),
            scoped('Legacy', 'Word'),
            scoped('Stray', 'Morpheme'),
          ],
        },
        {
          config: role('sentence'),
          spanLayers: [
            scoped('Translation', 'Sentence', 'pmy', { sentenceRole: 'translation' }),
            scoped('Note', 'Sentence', null, { sentenceRole: 'bogus' }),
          ],
        },
        {
          config: role('morpheme'),
          spanLayers: [scoped('Gloss', 'Morpheme'), scoped('NoScope', null)],
        },
      ],
    },
  ],
};

describe('discoverExportLayers', () => {
  it('buckets span layers by scope under the right substrate layers', () => {
    expect(discoverExportLayers(PROJECT)).toEqual({
      orthographies: ['IPA', 'Translit'],
      wordFields: ['POS', 'Legacy'],
      morphFields: ['Gloss'],
      sentFields: ['Translation', 'Note'],
      hasMorphemes: true,
      morphemesShown: true,
      documentMetadata: [],
      // Only the field that records one, keyed by scope and name.
      fieldLangs: { 'Sentence:Translation': 'pmy' },
      // The same for the stored roles: a sentence field's own, a word or
      // morpheme field's Lexicon field's. Not the names.
      fieldRoles: { 'Word:POS': 'pos', 'Sentence:Translation': 'translation' },
    });
  });

  it('gives a second language of a core field its role, unless a vocabulary says otherwise', () => {
    const project = (vocabs) => ({
      vocabs,
      textLayers: [
        {
          config: role('baseline'),
          tokenLayers: [
            {
              config: role('morpheme'),
              spanLayers: [
                scoped('Gloss (en)', 'Morpheme', 'en', { lexiconField: 'gloss' }),
                scoped('Gloss (es)', 'Morpheme', 'es', { lexiconField: 'gloss (es)' }),
                scoped('Broad', 'Morpheme', null, { lexiconField: 'gloss (Broad)' }),
                scoped('Gloss (fr)', 'Morpheme', 'fr'),
              ],
            },
          ],
        },
      ],
    });
    expect(discoverExportLayers(project([])).fieldRoles).toEqual({
      'Morpheme:Gloss (en)': 'gloss',
      'Morpheme:Gloss (es)': 'gloss',
    });
    const declared = [{ config: { igt: { fields: { 'gloss (es)': {} } } } }];
    expect(discoverExportLayers(project(declared)).fieldRoles).toEqual({
      'Morpheme:Gloss (en)': 'gloss',
    });
  });

  it('returns empty buckets for a project with no IGT layers', () => {
    expect(discoverExportLayers({})).toEqual({
      orthographies: [],
      wordFields: [],
      morphFields: [],
      sentFields: [],
      hasMorphemes: false,
      morphemesShown: false,
      documentMetadata: [],
      fieldLangs: {},
      fieldRoles: {},
    });
  });
});

describe('intersectSelection', () => {
  it('drops stale names, keeps inventory order, preserves other keys', () => {
    const layers = discoverExportLayers(PROJECT);
    const out = intersectSelection(
      {
        orthographies: ['Translit', 'Gone'],
        wordFields: ['Legacy', 'POS'],
        morphFields: ['Gone'],
        sentFields: ['Translation'],
        segmentMorphemes: false,
      },
      layers,
    );
    expect(out).toEqual({
      orthographies: ['Translit'],
      wordFields: ['POS', 'Legacy'],
      morphFields: [],
      sentFields: ['Translation'],
      segmentMorphemes: false,
    });
  });

  it('tolerates a missing selection', () => {
    const layers = discoverExportLayers({});
    expect(intersectSelection(null, layers)).toEqual({
      orthographies: [],
      wordFields: [],
      morphFields: [],
      sentFields: [],
    });
  });
});
