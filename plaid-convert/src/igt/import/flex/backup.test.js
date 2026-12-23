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

describe('the category of a derivational affix', () => {
  it('says what it makes of what, on the morpheme and in the lexicon', () => {
    const pos = (guid, names) =>
      rt('PartOfSpeech', guid, `<Abbreviation>${uni(names)}</Abbreviation>`);
    const msa = (guid, from, to) =>
      rt(
        'MoDerivAffMsa',
        guid,
        `${from ? `<FromPartOfSpeech>${ref(from)}</FromPartOfSpeech>` : ''}<ToPartOfSpeech>${ref(to)}</ToPartOfSpeech>`,
      );
    const sense = (m) => `<MorphoSyntaxAnalysis>${ref(m)}</MorphoSyntaxAnalysis>`;
    const { items, values } = planned(
      backup({
        words: [
          {
            form: 'kaier',
            bundles: ['er', 'or'].map((e) => `${form(e)}<Sense>${ref(`${e}1`)}</Sense>`),
          },
        ],
        rts: [
          pos('v', { en: 'v', es: 'V' }),
          pos('n', { en: 'n' }),
          msa('m1', 'v', 'n'),
          msa('m2', null, 'n'),
          entry('er', { qaa: 'er' }, { er1: sense('m1') }),
          entry('or', { qaa: 'or' }, { or1: sense('m2') }),
        ],
      }),
    );
    expect(values('Morpheme', 'POS')).toEqual(['v>n', 'n']);
    expect(items.map((i) => i.metadata.pos)).toEqual(['v>n', 'n']);
  });
});

describe('the custom fields of a lexicon', () => {
  const field = (name, type, more = '') =>
    `<CustomField class="LexEntry" name="${name}" type="${type}" ${more}/>`;
  const custom = (name, val) => `<Custom name="${name}" val="${val}" />`;

  it('are left empty where a date or number is not filled, a date written as one with no word for how exact it is', () => {
    const customFields = field('Seen', 'GenDate') + field('Count', 'Integer');
    const stored = (seen, count) =>
      planned(
        backup({
          customFields,
          words: [{ form: 'kai' }],
          rts: [
            entry(
              'kai',
              { qaa: 'kai' },
              { k1: '' },
              { inside: custom('Seen', seen) + custom('Count', count) },
            ),
          ],
        }),
      ).items[0].metadata;
    expect(stored('0', '0')).not.toHaveProperty('Seen');
    expect(stored('0', '0')).not.toHaveProperty('Count');
    expect(stored('-000000000', '0')).not.toHaveProperty('Seen');
    expect(stored('201108281', '1971')).toMatchObject({ Seen: '2011-08-28', Count: '1971' });
    expect(stored('201108283', '3').Seen).toBe('2011-08-28');
    expect(stored('193500002', '3').Seen).toBe('1935');
    expect(stored('199612000', '3').Seen).toBe('1996-12');
    expect(stored('-070000002', '3').Seen).toBe('0700 BC');
  });
});

describe('the languages of lexicon fields', () => {
  const customFields =
    '<CustomField class="LexEntry" name="Plural" type="MultiUnicode" wsSelector="-3" />' +
    '<CustomField class="LexEntry" name="Kin" type="MultiUnicode" wsSelector="-4" />';
  const ir = (inside, senseInside = `<Gloss>${uni({ en: 'house', pt: 'casa' })}</Gloss>`) =>
    backup({
      analysis: 'en pt',
      customFields,
      words: [{ form: 'kai' }],
      rts: [entry('kai', { qaa: 'kai' }, { k1: senseInside }, { inside })],
    });
  const plural = `<Custom name="Plural">${uni({ pt: 'casas', en: 'houses' })}</Custom><Custom name="Kin">${uni({ qaa: 'kaia' })}</Custom>`;

  it('a custom field keeps its text in each, under its own language', () => {
    const { items, fields } = planned(ir(plural));
    expect(items[0].metadata).toMatchObject({
      Plural: 'houses',
      'Plural (pt)': 'casas',
      Kin: 'kaia',
    });
    expect(fields).toMatchObject({
      Plural: { lang: 'en' },
      'Plural (pt)': { lang: 'pt' },
      Kin: { lang: 'qaa' },
    });
  });

  it('a language that was unticked is left out, and one that was never offered is not', () => {
    const comment = `<Comment>${str({ en: 'old', qaa: 'kala' })}</Comment>`;
    const { items } = planned(ir(plural + comment), { analysisWss: ['pt'] });
    expect(items[0].metadata).toMatchObject({
      gloss: 'casa',
      Plural: 'casas',
      Kin: 'kaia',
      'Comment (qaa)': 'kala',
    });
    expect(Object.values(items[0].metadata)).not.toContain('houses');
    expect(Object.values(items[0].metadata)).not.toContain('old');
  });
});

describe('a backup added to a lexicon whose Gloss is in another language', () => {
  it('writes each gloss to the field in its language, and pairs the annotation fields so', () => {
    const sense = `<Gloss>${uni({ pt: 'casa', en: 'house' })}</Gloss><Definition>${str({ pt: 'uma casa' })}</Definition>`;
    const ir = backup({
      analysis: 'pt en',
      words: [{ form: 'kai', bundles: [`<Sense>${ref('k1')}</Sense>`] }],
      rts: [entry('kai', { qaa: 'kai' }, { k1: sense })],
    });
    const gloss = { inline: true, lang: 'en' };
    const existing = { id: 'v', items: [], config: { igt: { fields: { gloss } } } };
    const { plan, items, fields } = planned(ir, { lexicon: { existing } });
    expect(items[0].metadata).toMatchObject({
      gloss: 'house',
      'gloss (pt)': 'casa',
      definition: 'uma casa',
    });
    expect(fields).toMatchObject({
      gloss,
      'gloss (pt)': { lang: 'pt' },
      definition: { lang: 'pt' },
    });
    const pairs = plan.project.textLayers[0].tokenLayers
      .flatMap((l) => l.spanLayers)
      .filter((l) => l.config.igt.lexiconField)
      .map((l) => [l.name, l.config.igt.lexiconField]);
    expect(pairs).toEqual([
      ['Gloss (pt)', 'gloss (pt)'],
      ['Gloss (en)', 'gloss'],
    ]);
  });
});

describe('the translation of a lexicon example', () => {
  const ir = backup({
    analysis: 'pt en',
    words: [{ form: 'kai' }],
    rts: [
      entry(
        'kai',
        { qaa: 'kai' },
        {
          k1: `<Gloss>${uni({ pt: 'casa', en: 'house' })}</Gloss><Examples>${ref('x1')}${ref('x2')}</Examples>`,
        },
      ),
      ...[
        ['1', { en: 'a house', pt: 'uma casa' }],
        ['2', { en: 'two houses' }],
      ].flatMap(([n, translation]) => [
        rt(
          'LexExampleSentence',
          `x${n}`,
          `<Example>${str({ qaa: 'kai' })}</Example><Translations>${ref(`tr${n}`)}</Translations>`,
        ),
        rt('CmTranslation', `tr${n}`, `<Translation>${str(translation)}</Translation>`),
      ]),
    ],
  });
  const translations = (choices) =>
    planned(ir, choices).items[0].metadata.examples.map((x) => x.translation);

  it('is in the first of the languages chosen, never in one that was unticked', () => {
    expect(translations()).toEqual(['uma casa', 'two houses']);
    expect(translations({ analysisWss: ['en'] })).toEqual(['a house', 'two houses']);
    expect(translations({ analysisWss: ['pt'] })).toEqual(['uma casa', undefined]);
  });
});

describe('a category with no name in the language read', () => {
  it('keeps the name it has, on words, morphemes and entries', () => {
    const { items, values } = planned(
      backup({
        analysis: 'es en',
        words: [
          { form: 'kai', category: `<Category>${ref('n')}</Category>` },
          {
            form: 'mo',
            category: `<Category>${ref('v')}</Category>`,
            bundles: [`<Sense>${ref('m1')}</Sense>`],
          },
        ],
        rts: [
          rt('PartOfSpeech', 'n', `<Abbreviation>${uni({ es: 'sust', en: 'n' })}</Abbreviation>`),
          rt('PartOfSpeech', 'v', `<Abbreviation>${uni({ es: 'verbo' })}</Abbreviation>`),
          rt('MoStemMsa', 'msa', `<PartOfSpeech>${ref('v')}</PartOfSpeech>`),
          entry(
            'mo',
            { qaa: 'mo' },
            { m1: `<MorphoSyntaxAnalysis>${ref('msa')}</MorphoSyntaxAnalysis>` },
          ),
        ],
      }),
    );
    expect(values('Word', 'POS')).toEqual(['n', 'verbo']);
    expect(values('Morpheme', 'POS')).toEqual(['verbo']);
    expect(items[0].metadata.pos).toBe('verbo');
  });
});

describe('the headword of an entry', () => {
  it('is its citation form, but not one that is only in another writing system', () => {
    const cited = (texts) => ({ inside: `<CitationForm>${uni(texts)}</CitationForm>` });
    const { items } = planned(
      backup({
        words: [{ form: 'man' }],
        rts: [
          entry('e1', { qaa: 'man' }, {}, cited({ 'qaa-Zxxx-x-audio': '123man.wav' })),
          entry('e2', { qaa: 'kai' }, {}, cited({ qaa: 'kaia' })),
          entry('e3', { ipa: 'mɔ' }, {}, cited({ ipa: 'mɔa' })),
        ],
      }),
    );
    expect(items.map((i) => [i.form, i.metadata.lexemeForm])).toEqual([
      ['man', undefined],
      ['kaia', 'kai'],
      ['mɔa', 'mɔ'],
    ]);
  });
});

describe('the Source and Description of a text', () => {
  it('are kept in each language that says something else, each a document field', () => {
    const { document, plan } = planned(
      backup({
        words: [{ form: 'kai' }],
        text: `<Source>${str({ pt: 'Anderson 1897', en: 'Anderson' })}</Source><Description>${str({ en: 'A tale', pt: 'A tale' })}</Description>`,
      }),
    );
    expect(document.metadata).toEqual({
      Source: 'Anderson',
      'Source (pt)': 'Anderson 1897',
      Description: 'A tale',
    });
    expect(JSON.stringify(plan.project.config)).toContain('"Source (pt)"');
  });
});
