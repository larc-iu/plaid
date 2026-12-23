// deriveImportConfig: the fields, writing systems and document metadata a
// FLEx read implies, as the review screen shows them and the planner makes
// them (plan.js).
import { describe, it, expect } from 'vitest';
import { deriveImportConfig } from './config.js';

const BASE_WS = 'lez';
const TRANS_WS = 'lez-translit';

const ir = {
  writingSystems: { vernacular: [BASE_WS, TRANS_WS], analysis: ['en', 'ru'] },
  wsUsage: {
    wordForms: [BASE_WS, TRANS_WS],
    wordGloss: ['en'],
    morphGloss: ['en', 'ru'],
    freeTranslation: ['en'],
    literalTranslation: [],
    note: ['en'],
  },
  // A category is named in each analysis writing system. This file names
  // its categories in English, whatever its glosses are in.
  posWss: ['en'],
  posWs: 'en',
};

const build = {
  baselineWs: BASE_WS,
  orthographyWss: [TRANS_WS],
  documents: [
    {
      guid: 'g-doc1',
      name: '01 Мах',
      names: { [BASE_WS]: '01 Мах', en: 'The Tale' },
      abbreviations: { [BASE_WS]: 'МХ', en: 'Tale' },
      source: { en: 'Rosa' },
      description: null,
      genres: ['Folktale'],
      // The text's notebook record, as FLEx's Info tab shows it. Sources and
      // anthropology categories are empty here, and stay out of the project.
      notebook: {
        researchers: ['Ana Ruiz'],
        sources: [],
        participants: [
          { role: null, people: ['Bo Vega'] },
          { role: 'Narrator', people: ['Cy Nam'] },
        ],
        locations: ['Qusar'],
        anthroCodes: [],
      },
      body: 'За мах мах.\n',
      sentences: [
        {
          begin: 0,
          end: 12,
          freeTranslation: { en: 'I, a tale.' },
          literalTranslation: null,
          notes: [{ en: 'a note' }],
        },
      ],
      words: [
        {
          begin: 0,
          end: 2,
          forms: { [BASE_WS]: 'за', [TRANS_WS]: 'za' },
          gloss: { en: 'I-ERG' },
          pos: { en: 'pro' },
          approved: true,
          morphemes: [
            {
              forms: { [BASE_WS]: 'за' },
              gloss: { en: '1sg' },
              pos: { en: 'pers' },
              morphType: 'stem',
              senseGuid: 's1',
              entryGuid: 'e1',
            },
          ],
        },
        // bare word: no analysis, so no morpheme row at all
        {
          begin: 3,
          end: 6,
          forms: { [BASE_WS]: 'мах' },
          gloss: null,
          pos: null,
          approved: false,
          morphemes: null,
        },
        // parser-guessed analysis the FLEx user never approved
        {
          begin: 7,
          end: 10,
          forms: { [BASE_WS]: 'мах' },
          gloss: { en: 'tale?' },
          pos: { en: 'n' },
          approved: false,
          machineAgents: ['M3Parser'],
          morphemes: [
            {
              forms: { [BASE_WS]: 'мах' },
              gloss: { en: 'tale?', ru: 'сказка?' },
              pos: null,
              morphType: 'root',
              senseGuid: 's2',
              entryGuid: 'e2',
            },
          ],
        },
      ],
      warnings: [],
    },
  ],
};

describe('deriveImportConfig', () => {
  // The first real user glosses in Papuan Malay and names her categories in
  // English only. FLEx matches an imported `pos` against its categories in the
  // language the file claims, so a POS field tagged with the gloss language
  // would have made FLEx create a second set of categories.
  it('gives the POS fields the language their values were read in', () => {
    const withEn = deriveImportConfig(ir, build);
    expect(withEn.fields.find((f) => f.kind === 'wordPos').ws).toBe('en');
    expect(withEn.fields.find((f) => f.kind === 'morphPos').ws).toBe('en');
    // The categories' own language, not the glosses': a file glossed in ru
    // alone still gets an English POS field when that is what its categories
    // are named in.
    const ruOnly = deriveImportConfig(
      { ...ir, writingSystems: { ...ir.writingSystems, analysis: ['ru'] } },
      build,
    );
    expect(ruOnly.fields.find((f) => f.kind === 'wordPos').ws).toBe('en');
  });

  // One FLEx category wears a name in every analysis writing system, so the
  // import reads one of them and the review screen says which.
  it('reads the parts of speech in the language it is asked for', () => {
    const bilingual = {
      ...ir,
      posWss: ['en', 'ru'],
      posWs: 'en',
    };
    const ruBuild = {
      ...build,
      documents: build.documents.map((d) => ({
        ...d,
        words: d.words.map((w) => (w.pos ? { ...w, pos: { ...w.pos, ru: 'мест' } } : w)),
      })),
    };
    const config = deriveImportConfig(bilingual, ruBuild, { posWs: 'ru' });
    expect(config.posWs).toBe('ru');
    expect(config.fields.find((f) => f.kind === 'wordPos').ws).toBe('ru');
    // A language the file does not name its categories in is ignored.
    expect(deriveImportConfig(bilingual, ruBuild, { posWs: 'de' }).posWs).toBe('en');
  });

  // No analysis language is the default one. With en and ru both in use,
  // every field says which it is in, including the fields that happen to
  // occur in en only.
  it('creates fields per analysis ws that occurs, each tagged', () => {
    const config = deriveImportConfig(ir, build);
    const names = config.fields.map((f) => `${f.scope}:${f.name}`);
    expect(names).toEqual([
      'Word:Gloss (en)',
      'Word:POS',
      'Morpheme:Gloss (en)',
      'Morpheme:Gloss (ru)',
      'Morpheme:POS',
      'Sentence:Translation (en)',
      'Sentence:Note (en)',
    ]);
    expect(config.fields.find((f) => f.name === 'Gloss (ru)')).toMatchObject({
      kind: 'morphGloss',
      scope: 'Morpheme',
      ws: 'ru',
    });
    // Each field pairs with the lexicon key the import writes its language's
    // gloss under (the first analysis language keeps the bare key), POS with pos.
    expect(config.fields.map((f) => `${f.scope}:${f.name}=${f.lexiconField}`)).toEqual([
      'Word:Gloss (en)=gloss',
      'Word:POS=pos',
      'Morpheme:Gloss (en)=gloss',
      'Morpheme:Gloss (ru)=gloss (ru)',
      'Morpheme:POS=pos',
      'Sentence:Translation (en)=null',
      'Sentence:Note (en)=null',
    ]);
    // Each sentence field's role is the FLEx item it holds.
    expect(
      config.fields.filter((f) => f.scope === 'Sentence').map((f) => [f.name, f.sentenceRole]),
    ).toEqual([
      ['Translation (en)', 'translation'],
      ['Note (en)', 'note'],
    ]);
    expect(
      config.fields.filter((f) => f.scope !== 'Sentence').some((f) => 'sentenceRole' in f),
    ).toBe(false);
    expect(config.orthographies).toEqual([{ ws: TRANS_WS, name: TRANS_WS }]);
    expect(config.baselineWs).toBe(BASE_WS);
    // The Info tab, in its own order: the text's own four fields whether or
    // not this import fills them, then only the notebook fields with data.
    expect(config.documentMetadata.map((m) => m.name)).toEqual([
      'Title (en)',
      // Tagged in every writing system: nothing else records which it is in.
      'Abbreviation (lez)',
      'Abbreviation (en)',
      'Source',
      'Description',
      'Genre',
      'Researchers',
      'Participants',
      'Locations',
    ]);
  });

  // One language needs no tag, so a selection down to en names them bare.
  it('keeps an abbreviation two writing systems share once', () => {
    const doc = { ...build.documents[0], abbreviations: { [BASE_WS]: 'MX', en: 'MX', ru: 'MX2' } };
    const config = deriveImportConfig(ir, { ...build, documents: [doc] });
    expect(config.documentMetadata.map((m) => m.name)).toEqual(
      expect.arrayContaining(['Abbreviation (lez)', 'Abbreviation (ru)']),
    );
    expect(config.documentMetadata.map((m) => m.name)).not.toContain('Abbreviation (en)');
  });

  it('restricts fields to the selected analysis writing systems', () => {
    const config = deriveImportConfig(ir, build, { analysisWss: ['en'] });
    const names = config.fields.map((f) => `${f.scope}:${f.name}`);
    expect(names).toEqual([
      'Word:Gloss',
      'Word:POS', // POS fields are not ws-bound
      'Morpheme:Gloss',
      'Morpheme:POS',
      'Sentence:Translation',
      'Sentence:Note',
    ]);
  });

  it('makes no field for a language only a text left out is in', () => {
    const [doc] = build.documents;
    const words = doc.words.slice(0, 1);
    const config = deriveImportConfig(ir, { ...build, documents: [{ ...doc, words }] });
    expect(config.fields.map((f) => f.name)).toEqual([
      'Gloss',
      'POS',
      'Gloss',
      'POS',
      'Translation',
      'Note',
    ]);
  });
});
