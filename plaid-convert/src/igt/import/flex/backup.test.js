import { describe, it, expect } from 'vitest';
import { backup, entry, planned, ref, rt, str, uni } from '../../../../test/flexBackup.js';

// What the import stores of a FLEx backup, from the backup's own objects to
// the plan.

const form = (text) => `<Form>${str({ qaa: text })}</Form>`;

describe('the morphemes of a backup', () => {
  it('are stored without affix and clitic markers, a marker giving the type FLEx does not name', () => {
    const { morphemes } = planned(
      backup({ words: [{ form: 'kamosni', bundles: ['ka-', 'mo', '-s', '=ni'].map(form) }] }),
    );
    expect(morphemes).toEqual([
      { form: 'ka', morphType: 'prefix' },
      { form: 'mo' },
      { form: 's', morphType: 'suffix' },
      { form: 'ni', morphType: 'enclitic' },
    ]);
  });
});

describe('a morpheme that names an entry and no sense', () => {
  const gloss = (text) => `<Gloss>${uni({ en: text })}</Gloss>`;
  const bundle = (entryGuid) => `<Morph>${ref(`${entryGuid}-form`)}</Morph>`;

  it('links to the entry: its one sense, or its headword when it has several', () => {
    const { items, linked, morphemes } = planned(
      backup({
        words: [{ form: 'kaimo', bundles: [bundle('kai'), bundle('mo')] }],
        rts: [
          entry('kai', { qaa: 'kai' }, { k1: gloss('eat') }, { type: 'stem' }),
          entry('mo', { qaa: 'mo' }, { m1: gloss('go'), m2: gloss('walk') }, { type: 'stem' }),
        ],
      }),
    );
    const sense = (id) => items.find((i) => i.id === id).metadata.flexSense;
    expect(linked.map(sense)).toEqual(['k1', 'mo']);
    // The entries give their type.
    expect(morphemes).toEqual([{ form: 'kai' }, { form: 'mo' }]);
  });
});

describe('the form of a morpheme', () => {
  it('is its allomorph’s, and the typed one only where the allomorph has none', () => {
    const { morphemes } = planned(
      backup({
        words: [
          { form: 'kai', bundles: [`${form('ai')}<Morph>${ref('kai-form')}</Morph>`] },
          { form: 'mo', bundles: [`${form('mo')}<Morph>${ref('ipa-form')}</Morph>`] },
        ],
        rts: [
          entry('kai', { qaa: 'yai' }, { k1: '' }),
          entry('ipa', { 'qaa-fonipa': 'mɔ' }, { i1: '' }),
        ],
      }),
    );
    expect(morphemes.map((m) => m.form)).toEqual(['yai', 'mo']);
  });
});

describe('an irregularly inflected form', () => {
  const plural = rt(
    'LexEntryInflType',
    'pl',
    `<Name>${uni({ en: 'Plural' })}</Name><GlossAppend>${uni({ en: '.pl' })}</GlossAppend>`,
  );
  const rts = [
    plural,
    rt(
      'LexEntryRef',
      'r1',
      `<ComponentLexemes>${ref('man')}</ComponentLexemes><RefType val="0" /><VariantEntryTypes>${ref('pl')}</VariantEntryTypes>`,
      'men',
    ),
    entry('man', { qaa: 'man' }, { m1: `<Gloss>${uni({ en: 'man', es: 'hombre' })}</Gloss>` }),
    entry('men', { qaa: 'men' }, {}),
  ];

  it('is glossed as its base with what its variant type adds, the entry’s own gloss as it was', () => {
    const { items, values } = planned(
      backup({
        words: [
          {
            form: 'men',
            bundles: [
              `<Morph>${ref('men-form')}</Morph><Sense>${ref('m1')}</Sense><InflType>${ref('pl')}</InflType>`,
            ],
          },
        ],
        rts,
      }),
    );
    expect(values('Morpheme', 'Gloss (en)')).toEqual(['man.pl']);
    expect(values('Morpheme', 'Gloss (es)')).toEqual(['hombre']);
    expect(items[0].metadata.gloss).toBe('man');
  });

  it('is a variant with its type named', () => {
    const { items } = planned(backup({ words: [{ form: 'men' }], rts }), { variants: true });
    expect(items.find((i) => i.form === 'men').metadata.variantType).toBe('Plural');
  });
});
