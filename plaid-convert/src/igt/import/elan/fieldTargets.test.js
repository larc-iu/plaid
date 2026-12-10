import { describe, it, expect } from 'vitest';
import { similarField, missingFields } from './fieldTargets.js';
import { existingFields } from '../../domain/fieldInventory.js';
import { missingOrthographies, planNewFields, planOrthographies } from '../projectSetup.js';

const role = (r) => ({ plaid: { role: r } });
const scoped = (s) => ({ igt: { scope: s } });

// A project shaped like one the FLEx importer made: the substrate layers plus
// the fields that import names.
const PROJECT = {
  id: 'p1',
  textLayers: [
    {
      id: 'tl1',
      config: role('baseline'),
      tokenLayers: [
        {
          id: 'sent',
          config: role('sentence'),
          spanLayers: [
            { id: 'f1', name: 'Translation', config: scoped('Sentence') },
            { id: 'f2', name: 'Translation (nl)', config: scoped('Sentence') },
          ],
        },
        {
          id: 'word',
          config: { ...role('word'), igt: { orthographies: [{ name: 'IPA' }] } },
          spanLayers: [
            { id: 'f3', name: 'Gloss', config: scoped('Word') },
            { id: 'f4', name: 'POS', config: scoped('Word') },
          ],
        },
        { id: 'morph', config: role('morpheme'), spanLayers: [] },
        { id: 'align', config: role('time-alignment'), spanLayers: [] },
      ],
    },
  ],
};

describe('similarField', () => {
  const existing = existingFields(PROJECT);

  it('matches through case, spacing and punctuation', () => {
    expect(similarField(existing, 'Sentence', 'translation')).toBe('Translation');
    expect(similarField(existing, 'Sentence', 'Trans-lation')).toBe('Translation');
    expect(similarField(existing, 'Word', 'gloss')).toBe('Gloss');
  });

  it('ignores the writing-system tag, which is the naming convention', () => {
    // "Translation (pmy)" is a sibling of "Translation", not a duplicate name,
    // but it still reads alike and is worth pointing at.
    expect(similarField(existing, 'Sentence', 'Translation (pmy)')).toBe('Translation');
  });

  it('is null for an exact match and for a genuinely new name', () => {
    expect(similarField(existing, 'Sentence', 'Translation')).toBeNull();
    expect(similarField(existing, 'Sentence', 'Speaker')).toBeNull();
    expect(similarField(existing, 'Morpheme', 'Gloss')).toBeNull(); // other scope
  });
});

describe('missingFields', () => {
  it('lists only what the project lacks, with a near-name when there is one', () => {
    expect(
      missingFields(PROJECT, [
        { name: 'Translation', scope: 'Sentence' },
        { name: 'Translation (pmy)', scope: 'Sentence' },
        { name: 'Gloss', scope: 'Morpheme' },
        { name: 'Speaker', scope: 'Sentence' },
      ]),
    ).toEqual([
      { name: 'Translation (pmy)', scope: 'Sentence', lang: null, similarTo: 'Translation' },
      { name: 'Gloss', scope: 'Morpheme', lang: null, similarTo: null },
      { name: 'Speaker', scope: 'Sentence', lang: null, similarTo: null },
    ]);
  });

  it('reports one entry per field however many tiers ask for it', () => {
    const out = missingFields(PROJECT, [
      { name: 'Speaker', scope: 'Sentence' },
      { name: 'Speaker', scope: 'Sentence' },
    ]);
    expect(out).toHaveLength(1);
  });
});

describe('planNewFields', () => {
  const ids = () => {
    let n = 0;
    return () => `new${(n += 1)}`;
  };

  // Nothing declares a field's rules on open any more (2026-10-06): the
  // field an import adds holds them from the start, as one Settings adds does.
  it('gives each new field its rules, in the request that makes it', () => {
    const [made] = planNewFields(PROJECT, [{ name: 'Gloss', scope: 'Morpheme' }], { mint: ids() });
    expect(made.layer.constraints).toEqual({ igt: [{ type: 'single-span' }] });
  });

  it('makes each field under the token layer its scope belongs to', () => {
    const [speaker, gloss] = planNewFields(
      PROJECT,
      [
        { name: 'Speaker', scope: 'Sentence' },
        { name: 'Gloss', scope: 'Morpheme' },
      ],
      { mint: ids() },
    );
    expect([speaker.parentLayerId, speaker.layer.name]).toEqual(['sent', 'Speaker']);
    expect([gloss.parentLayerId, gloss.layer.name]).toEqual(['morph', 'Gloss']);
    expect(speaker.layer.config.igt).toEqual({ scope: 'Sentence' });
    // The name proposes its Lexicon field.
    expect(gloss.layer.config.igt).toEqual({ scope: 'Morpheme', lexiconField: 'gloss' });
  });

  it('gives a sentence field the role its name proposes, or the one it states', () => {
    const [translation, free, note] = planNewFields(
      PROJECT,
      [
        { name: 'Translation (nl)', scope: 'Sentence' },
        { name: 'Libre', scope: 'Sentence', sentenceRole: 'translation' },
        { name: 'Note', scope: 'Sentence', sentenceRole: null },
      ],
      { mint: ids() },
    );
    expect(translation.layer.config.igt.sentenceRole).toBe('translation');
    expect(free.layer.config.igt.sentenceRole).toBe('translation');
    expect(note.layer.config.igt.sentenceRole).toBeUndefined();
  });

  it('refuses rather than guessing when the scope has no layer', () => {
    expect(() =>
      planNewFields({ textLayers: [] }, [{ name: 'Speaker', scope: 'Sentence' }], {
        mint: ids(),
      }),
    ).toThrow(/no sentence layer/i);
  });
});

describe('orthographies', () => {
  it('lists only the names the word layer does not carry', () => {
    expect(missingOrthographies(PROJECT, ['IPA', 'Practical', 'Practical'])).toEqual(['Practical']);
    expect(missingOrthographies(PROJECT, ['IPA'])).toEqual([]);
  });

  it('appends to the word layer rather than replacing its list, compared with what was read', () => {
    expect(planOrthographies(PROJECT, ['IPA', 'Practical'])).toEqual({
      layerId: 'word',
      value: [{ name: 'IPA' }, { name: 'Practical' }],
      expected: [{ name: 'IPA' }],
      missing: ['Practical'],
    });
  });

  it('writes nothing when the project already has them all', () => {
    expect(planOrthographies(PROJECT, ['IPA'])).toBeNull();
  });
});
