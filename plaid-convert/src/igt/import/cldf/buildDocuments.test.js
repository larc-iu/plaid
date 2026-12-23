import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { readCldfDataset } from './readDataset.js';
import {
  buildCldfDocuments as buildCldfDocumentsSaid,
  deriveImportOptions,
  customColumnChoices,
  groupingChoices,
  PER_EXAMPLE,
  BY_CONTRIBUTION,
  SINGLE_TEXT,
} from './buildDocuments.js';
import { buildCldfDataset } from '../../export/cldf.js';
import { makeFixtureDoc } from '../../export/testFixtures.js';
import { english } from '../../../../test/english.js';

// What these give is read in English (test/english.js).
const buildCldfDocuments = (...args) => english(buildCldfDocumentsSaid(...args));

const TERMS = 'http://cldf.clld.org/v1.0/terms.rdf#';
const col = (name, term, extra = {}) => ({
  name,
  ...(term ? { propertyUrl: `${TERMS}${term}` } : {}),
  datatype: 'string',
  ...extra,
});
const listCol = (name, term) => col(name, term, { separator: '\t', null: [] });

/** A one-table TextCorpus dataset from a CSV body. */
function dataset(csv, columns, extraTables = [], extraFiles = {}) {
  const files = {
    'cldf-metadata.json': JSON.stringify({
      '@context': ['http://www.w3.org/ns/csvw', { '@language': 'en' }],
      'dc:conformsTo': `${TERMS}TextCorpus`,
      'dc:title': 'Test',
      tables: [
        { url: 'examples.csv', 'dc:conformsTo': `${TERMS}ExampleTable`, tableSchema: { columns } },
        ...extraTables,
      ],
    }),
    'examples.csv': csv,
    ...extraFiles,
  };
  return readCldfDataset(
    zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [p, strToU8(d)]))),
  );
}

const BASIC_COLUMNS = [
  col('ID', 'id'),
  col('Language_ID', 'languageReference'),
  col('Primary_Text', 'primaryText'),
  listCol('Analyzed_Word', 'analyzedWord'),
  listCol('Gloss', 'gloss'),
  col('Translated_Text', 'translatedText'),
];

describe('buildCldfDocuments', () => {
  const csv =
    'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text\r\n' +
    '1,spa,perros corren.,perro=s\tcorren,dog=PL\t,The dogs run.\r\n' +
    '2,spa,gatos duermen.,gato=s\tduermen,cat=PL\tsleep,The cats sleep.\r\n';

  it('makes one document whose sentences tile the body exactly', () => {
    const { documents } = buildCldfDocuments(dataset(csv, BASIC_COLUMNS));
    expect(documents).toHaveLength(1);
    const doc = documents[0];
    expect(doc.body).toBe('perros corren.\ngatos duermen.');
    expect(doc.sentences.map((s) => [s.begin, s.end])).toEqual([
      [0, 15],
      [15, 29],
    ]);
  });

  it('offers a Source or Comment column bound to a term the import does not read, and keeps it on an entry or a sense', () => {
    const table = (url, component, columns) => ({
      url,
      'dc:conformsTo': `${TERMS}${component}`,
      tableSchema: { columns },
    });
    const ds = dataset(
      'ID,Primary_Text,Source\r\n1,hola,Smith2000[12]\r\n',
      [col('ID', 'id'), col('Primary_Text', 'primaryText'), col('Source', 'source')],
      [
        table('entries.csv', 'EntryTable', [
          col('ID', 'id'),
          col('Headword', 'headword'),
          col('Comment', 'comment'),
        ]),
        table('senses.csv', 'SenseTable', [
          col('ID', 'id'),
          col('Entry_ID', 'entryReference'),
          col('Description', 'description'),
        ]),
      ],
      {
        'entries.csv': 'ID,Headword,Comment\r\ne1,dog,seen once\r\n',
        'senses.csv': 'ID,Entry_ID,Description\r\ns1,e1,hound\r\n',
      },
    );
    expect(customColumnChoices(ds).map((c) => c.name)).toEqual(['Source']);
    expect(deriveImportOptions(ds).customColumns.Source.enabled).toBe(false);
    const built = buildCldfDocuments(ds, {
      customColumns: { Source: { scope: 'Sentence', name: 'Source' } },
    });
    expect(built.documents[0].sentences[0].fields).toEqual({ Source: 'Smith2000[12]' });
    expect(built.lexicon[0].metadata).toEqual({ gloss: 'hound', Comment: 'seen once' });
  });

  it('keeps every gloss and per-word value on its own word past an empty item of Analyzed_Word', () => {
    const columns = [...BASIC_COLUMNS, col('POS', null, { separator: '\t', null: [] })];
    const words = (gloss, pos) => {
      const built = buildCldfDocuments(
        dataset(
          `ID,Primary_Text,Analyzed_Word,Gloss,POS\r\n1,a b c,a\t\tb\tc,${gloss},${pos}\r\n`,
          columns,
        ),
        { glossScope: 'Word', customColumns: { POS: { scope: 'Word', name: 'POS' } } },
      );
      expect(built.warnings).toEqual([]);
      return built.documents[0].words.map((w) => [w.fields.Gloss, w.fields.POS]);
    };
    const right = [
      ['A', 'X'],
      ['B', 'Y'],
      ['C', 'Z'],
    ];
    expect(words('A\t(pause)\tB\tC', 'X\t\tY\tZ')).toEqual(right);
    // The lists that leave the empty item out too.
    expect(words('A\tB\tC', 'X\tY\tZ')).toEqual(right);
  });

  it('says so when the glosses do not line up with the analyzed words', () => {
    const { warnings } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss\r\n' +
          '1,the man saw dogs,the\tman\tsaw\tdog-s,DEF\tsee.PST\tdog-PL\r\n' +
          '2,the man,the\tman,DEF\tman\tdog\r\n' +
          '3,the man,the\tman,DEF\tman\r\n' +
          '4,the man,the\tman,\r\n',
        BASIC_COLUMNS,
      ),
    );
    expect(warnings).toEqual([
      '"Gloss" does not line up with the analyzed words on 2 examples. Its values there are read by position and may be shifted or missing.',
    ]);
  });

  it('joins affixes given as items of their own to their word, with their glosses and tags', () => {
    const columns = [...BASIC_COLUMNS, col('POS', null, { separator: '\t', null: [] })];
    const build = (row, options = {}) =>
      buildCldfDocuments(
        dataset(`ID,Primary_Text,Analyzed_Word,Gloss,POS\r\n${row}\r\n`, columns),
        options,
      );
    const built = build(
      '1,The babies cry loudly.,the\tbaby\t-s\tcry\tloud\t-ly,DEF\tchild\t-PL\tcry\tloud\t-ADV,D\tN\t\tV\tA\t-sfx',
    );
    const [doc] = built.documents;
    const at = (w) => doc.body.slice(w.begin, w.end);
    expect(doc.words.map((w) => [at(w), w.fields.POS])).toEqual([
      ['The', 'D'],
      ['babies', 'N'],
      ['cry', 'V'],
      ['loudly', 'A-sfx'],
    ]);
    expect(doc.words.map((w) => w.morphemes.map((m) => [m.form, m.fields.Gloss]))).toEqual([
      [['the', 'DEF']],
      [
        ['baby', 'child'],
        ['s', 'PL'],
      ],
      [['cry', 'cry']],
      [
        ['loud', 'loud'],
        ['ly', 'ADV'],
      ],
    ]);
    expect(built.stats.unalignedWords).toBe(0);
    expect(built.warnings).toEqual([]);

    // A prefix, a clitic, an affix with no gloss, and glosses with no joints.
    const morphs = (d) => d.words.map((w) => w.morphemes.map((m) => [m.form, m.fields.Gloss]));
    const [other] = build('1,gemaakt perros,ge-\tmaakt\tperro\t=s,PTCP\tmake\tdog\t,', {
      glossScope: 'Morpheme',
    }).documents;
    expect(morphs(other)).toEqual([
      [
        ['ge', 'PTCP'],
        ['maakt', 'make'],
      ],
      [
        ['perro', 'dog'],
        ['s', undefined],
      ],
    ]);

    // As many items as words in the text: every item is a word.
    const [even] = build('1,baby -s – cry,baby\t-s\tcry,child\tPL\tcry,').documents;
    expect(even.words.map((w) => even.body.slice(w.begin, w.end))).toEqual(['baby', '-s', 'cry']);
  });

  it('puts the values of a Morpheme column on the morphemes only when there is one for each', () => {
    const build = (plaidId) => {
      const own = plaidId ? [col('Plaid_ID', null)] : [];
      return buildCldfDocuments(
        dataset(
          `ID,Primary_Text,Analyzed_Word,Gloss,Morpheme_POS${plaidId ? ',Plaid_ID' : ''}\r\n` +
            `1,fall dogs cats,fall\tdog-s\tcat-s,fall-down\tdog-PL\tcat-PL,v-intr\tn-count-sfx\tn-sfx${plaidId ? ',p1' : ''}\r\n`,
          [...BASIC_COLUMNS, col('Morpheme_POS', null, { separator: '\t', null: [] }), ...own],
        ),
        {
          glossScope: 'Morpheme',
          customColumns: { Morpheme_POS: { scope: 'Morpheme', name: 'POS' } },
        },
      );
    };
    const pos = (b) => b.documents[0].words.map((w) => w.morphemes.map((m) => m.fields.POS));
    const ours = build(true);
    expect(pos(ours)).toEqual([['v-intr'], [undefined, undefined], ['n', 'sfx']]);
    expect(ours.warnings).toEqual([
      'Values in "Morpheme_POS" that do not come to one per morpheme are not imported (1 word).',
    ]);
    const foreign = build(false);
    expect(pos(foreign)).toEqual([[], [undefined, undefined], ['n', 'sfx']]);
    expect(foreign.warnings).toEqual([
      'Values in "Morpheme_POS" that do not come to one per morpheme are not imported (2 words).',
    ]);
  });

  it("reads a column's declared null as no value, with a CLDF term or without", () => {
    const na = { null: ['NA', ''] };
    const table = (url, component, columns) => ({
      url,
      'dc:conformsTo': `${TERMS}${component}`,
      tableSchema: { columns },
    });
    const built = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss,POS,Mood,Contribution_ID\r\n' +
          '1,a dog,a\tdog,NA\tdog,NA\tN,NA,t1\r\n',
        [
          ...BASIC_COLUMNS.filter((c) => c.name !== 'Gloss'),
          col('Gloss', 'gloss', { separator: '\t', ...na }),
          col('POS', null, { separator: '\t', ...na }),
          col('Mood', null, na),
          col('Contribution_ID', 'contributionReference'),
        ],
        [
          table('contributions.csv', 'ContributionTable', [
            col('ID', 'id'),
            col('Genre', null, na),
          ]),
          table('entries.csv', 'EntryTable', [
            col('ID', 'id'),
            col('Headword', 'headword'),
            col('Etym', null, na),
          ]),
          table('senses.csv', 'SenseTable', [
            col('ID', 'id'),
            col('Entry_ID', 'entryReference'),
            col('Description', 'description'),
            col('Definition', null, na),
            col('Sense_Status', null, na),
          ]),
        ],
        {
          'contributions.csv': 'ID,Genre\r\nt1,NA\r\n',
          'entries.csv': 'ID,Headword,Etym\r\ne1,dog,NA\r\n',
          'senses.csv': 'ID,Entry_ID,Description,Definition,Sense_Status\r\ns1,e1,hound,NA,NA\r\n',
        },
      ),
      {
        glossScope: 'Word',
        customColumns: {
          POS: { scope: 'Word', name: 'POS' },
          Mood: { scope: 'Sentence', name: 'Mood' },
        },
      },
    );
    const [doc] = built.documents;
    expect(doc.words.map((w) => w.fields)).toEqual([{}, { POS: 'N', Gloss: 'dog' }]);
    expect(doc.sentences[0].fields).toEqual({});
    expect(doc.metadata).toEqual({});
    expect(built.lexicon[0].metadata).toEqual({ gloss: 'hound' });
    expect(built.lexicon[0].senses[0].metadata).toEqual({});
  });

  it('builds words with morphemes split on the joints', () => {
    const { documents } = buildCldfDocuments(dataset(csv, BASIC_COLUMNS));
    const [perros, corren] = documents[0].words;
    expect([perros.begin, perros.end]).toEqual([0, 6]);
    expect(perros.morphemes.map((m) => m.form)).toEqual(['perro', 's']);
    expect(perros.morphemes.map((m) => m.fields.Gloss)).toEqual(['dog', 'PL']);
    // "corren" is given as itself with no morpheme gloss: not segmented.
    expect(corren.morphemes).toEqual([]);
  });

  it('leaves the space beside a joint out of the morpheme', () => {
    const { documents } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,miro talu,mi-ro -talu,3SG-run-FUT\r\n',
        BASIC_COLUMNS,
      ),
      { glossScope: 'Morpheme' },
    );
    const [miro] = documents[0].words;
    expect(miro.morphemes.map((m) => m.form)).toEqual(['mi', 'ro', 'talu']);
    expect(miro.morphemes.map((m) => m.fields.Gloss)).toEqual(['3SG', 'run', 'FUT']);
  });

  it('leaves the space beside a joint out of the gloss too', () => {
    const { documents } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,miro talu,mi- ro -talu,3SG- run -FUT\r\n',
        BASIC_COLUMNS,
      ),
      { glossScope: 'Morpheme' },
    );
    const [miro] = documents[0].words;
    expect(miro.morphemes.map((m) => m.form)).toEqual(['mi', 'ro', 'talu']);
    expect(miro.morphemes.map((m) => m.fields.Gloss)).toEqual(['3SG', 'run', 'FUT']);
  });

  it('keeps a one-piece analysis that differs from the word or carries a value', () => {
    const { documents } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,yisä corren,yisi\tcorren,\trun\r\n',
        BASIC_COLUMNS,
      ),
      { glossScope: 'Morpheme' },
    );
    const [yisa, corren] = documents[0].words;
    expect(yisa.morphemes.map((m) => m.form)).toEqual(['yisi']);
    expect(corren.morphemes.map((m) => [m.form, m.fields.Gloss])).toEqual([['corren', 'run']]);
  });

  it('infers a clitic type from "=" and nothing at all from "-"', () => {
    const { documents } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,perros unbreakable,perro=s\tun-break-able,dog=PL\tNEG-break-ABIL\r\n',
        BASIC_COLUMNS,
      ),
    );
    const [clitic, affixed] = documents[0].words;
    expect(clitic.morphemes.map((m) => m.morphType)).toEqual([null, 'enclitic']);
    // "-" says a boundary exists but not what is on either side.
    expect(affixed.morphemes.map((m) => m.morphType)).toEqual([null, null, null]);
  });

  it('types "=" by the grid\'s rule and records each "=" as typing it does (REV-CLITIC CL-8)', () => {
    const { documents } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,abc xabc perros,a=b-c\tx-a=b-c\tperro=s,\r\n',
        BASIC_COLUMNS,
      ),
    );
    const [first, inner, last] = documents[0].words;
    // the first piece before a "=" is the proclitic, an interior "=" types nothing
    expect(first.morphemes.map((m) => m.morphType)).toEqual(['proclitic', null, null]);
    expect(inner.morphemes.map((m) => m.morphType)).toEqual([null, null, null, null]);
    expect(first.morphemes.map((m) => m.equals ?? {})).toEqual([
      { morphTypeFromEquals: 'proclitic' },
      { equalsBefore: true },
      {},
    ]);
    expect(inner.morphemes.map((m) => m.equals ?? {})).toEqual([
      {},
      {},
      { equalsBefore: true },
      {},
    ]);
    expect(last.morphemes.map((m) => m.equals ?? {})).toEqual([
      {},
      { equalsBefore: true, morphTypeFromEquals: 'enclitic' },
    ]);
  });

  it("keeps a word's own gloss when a morpheme gloss cannot be split onto it", () => {
    const columns = [...BASIC_COLUMNS, col('Word_Gloss', null, { separator: '\t', null: [] })];
    const { documents, warnings } = buildCldfDocuments(
      dataset(
        'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text,Word_Gloss\r\n' +
          '1,spa,perros,perro--s,dog-PL,The dogs.,the dogs\r\n',
        columns,
      ),
      {
        glossField: 'Gloss',
        glossScope: 'Morpheme',
        customColumns: { Word_Gloss: { scope: 'Word', name: 'Gloss', enabled: true } },
      },
    );
    expect(documents[0].words[0].fields.Gloss).toBe('the dogs');
    expect(warnings.concat(documents[0].warnings).join(' ')).toMatch(/keeps its own gloss/);
  });

  it('leaves a word made only of punctuation unanalyzed', () => {
    const { documents } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,uno -- dos,uno\t--\tdos,one\t\ttwo\r\n',
        BASIC_COLUMNS,
      ),
    );
    const [uno, dashes, dos] = documents[0].words;
    expect([dashes.begin, dashes.end]).toEqual([4, 6]);
    expect(dashes.morphemes).toEqual([]);
    expect([uno, dos].map((w) => w.morphemes.length)).toEqual([0, 0]);
  });

  it('puts the translation on the sentence', () => {
    const { documents } = buildCldfDocuments(dataset(csv, BASIC_COLUMNS));
    expect(documents[0].sentences[0].fields).toEqual({ Translation: 'The dogs run.' });
  });

  it('keeps a gloss that does not segment like its word, and warns', () => {
    const { documents } = buildCldfDocuments(
      dataset('ID,Primary_Text,Analyzed_Word,Gloss\r\n1,perros,perro=s,dogs\r\n', BASIC_COLUMNS),
      { glossScope: 'Morpheme' },
    );
    const [word] = documents[0].words;
    expect(word.fields.Gloss).toBe('dogs');
    expect(word.morphemes.every((m) => !m.fields.Gloss)).toBe(true);
    expect(documents[0].warnings.join(' ')).toMatch(/does not segment/);
  });

  it('synthesizes a baseline when there is no Primary_Text, and says so', () => {
    const { documents, warnings } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,,perro=s\tcorren,dog=PL\t\r\n',
        BASIC_COLUMNS,
      ),
    );
    expect(documents[0].body).toBe('perros corren');
    expect(warnings.join(' ')).toMatch(/no Primary_Text/);
  });

  it('skips an example with neither text nor words', () => {
    const { documents } = buildCldfDocuments(
      dataset('ID,Primary_Text,Analyzed_Word,Gloss\r\n1,,,\r\n2,hola,hola,hi\r\n', BASIC_COLUMNS),
    );
    expect(documents[0].sentences).toHaveLength(1);
    expect(documents[0].warnings.join(' ')).toMatch(/no text/);
  });
});

describe('buildCldfDocuments — grouping and ordering', () => {
  const contribTable = {
    url: 'contributions.csv',
    'dc:conformsTo': `${TERMS}ContributionTable`,
    tableSchema: {
      columns: [col('ID', 'id'), col('Name', 'name'), col('Description', 'description')],
    },
  };
  const columns = [
    ...BASIC_COLUMNS,
    col('Contribution_ID', 'contributionReference'),
    col('Position', 'position'),
  ];

  it('splits into one document per contribution, named and ordered by the table', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Contribution_ID,Position\r\n' +
        'b2,second,second,two,B,2\r\n' +
        'a1,first,first,one,A,1\r\n' +
        'b1,zeroth,zeroth,zero,B,1\r\n',
      columns,
      [contribTable],
      { 'contributions.csv': 'ID,Name,Description\r\nA,Alpha,A story\r\nB,Beta,\r\n' },
    );
    const { documents } = buildCldfDocuments(ds);
    expect(documents.map((d) => d.name)).toEqual(['Beta', 'Alpha']);
    // Position, not file order, decides the sequence within a text.
    expect(documents[0].body).toBe('zeroth\nsecond');
    expect(documents[1].metadata).toEqual({ Description: 'A story' });
  });

  it('keeps the lines of each contribution together in one text for everything', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Contribution_ID,Position\r\n' +
        'b2,B two,,,B,2\r\na1,A one,,,A,1\r\nb1,B one,,,B,1\r\na2,A two,,,A,2\r\n',
      columns,
      [contribTable],
      { 'contributions.csv': 'ID,Name,Description\r\nA,Alpha,\r\nB,Beta,\r\n' },
    );
    const { documents } = buildCldfDocuments(ds, { groupBy: SINGLE_TEXT });
    expect(documents.map((d) => d.body)).toEqual(['B one\nB two\nA one\nA two']);
  });

  it('names a document after a contribution only when the texts are the contributions', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Contribution_ID,Position,Chapter\r\n' +
        '1,uno,,,B,1,A\r\n' +
        'A,dos,,,B,2,A\r\n',
      [...columns, col('Chapter')],
      [contribTable],
      { 'contributions.csv': 'ID,Name,Description\r\nA,Alpha,A story\r\nB,Beta,\r\n' },
    );
    const names = (groupBy) =>
      buildCldfDocuments(ds, { groupBy }).documents.map((d) => [d.name, d.metadata]);
    expect(names(PER_EXAMPLE)).toEqual([
      ['1', {}],
      ['A', {}],
    ]);
    expect(names('Chapter')).toEqual([['A', {}]]);
    expect(names(BY_CONTRIBUTION)).toEqual([['Beta', {}]]);
  });

  it('makes no field of the column the texts are grouped by, also when it was switched on before', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Genre\r\n1,uno,,,tale\r\n2,dos,,,song\r\n',
      [...BASIC_COLUMNS, col('Genre')],
    );
    const built = buildCldfDocuments(ds, {
      groupBy: 'Genre',
      customColumns: { Genre: { scope: 'Sentence', name: 'Genre', enabled: true } },
    });
    expect(built.documents.map((d) => d.name)).toEqual(['tale', 'song']);
    expect(built.schema.fields).toEqual([]);
  });

  it('leaves out a value of a text that is longer than the server stores, and says so', () => {
    const ds = (n) =>
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss,Contribution_ID,Position\r\n1,uno,,,A,1\r\n',
        columns,
        [
          {
            ...contribTable,
            tableSchema: { columns: [...contribTable.tableSchema.columns, col('Story')] },
          },
        ],
        {
          'contributions.csv': `ID,Name,Description,Story\r\nA,Alpha,${'x'.repeat(n)},${'y'.repeat(n)}\r\n`,
        },
      );
    const long = buildCldfDocuments(ds(10241));
    expect(long.documents[0].metadata).toEqual({});
    expect(long.warnings).toEqual([
      '"Description" of the text "Alpha" is longer than 10,240 characters and is not imported.',
      '"Story" of the text "Alpha" is longer than 10,240 characters and is not imported.',
    ]);
    const fits = buildCldfDocuments(ds(10240));
    expect(Object.keys(fits.documents[0].metadata)).toEqual(['Description', 'Story']);
    expect(fits.warnings).toEqual([]);
  });

  it('leaves such a value out of an entry or a sense too', () => {
    const table = (url, component, cols) => ({
      url,
      'dc:conformsTo': `${TERMS}${component}`,
      tableSchema: { columns: cols },
    });
    const { lexicon, warnings } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text\r\n1,uno\r\n',
        BASIC_COLUMNS,
        [
          table('entries.csv', 'EntryTable', [
            col('ID', 'id'),
            col('Headword', 'headword'),
            col('Notes'),
          ]),
          table('senses.csv', 'SenseTable', [
            col('ID', 'id'),
            col('Entry_ID', 'entryReference'),
            col('Description', 'description'),
            col('Definition'),
          ]),
        ],
        {
          'entries.csv': `ID,Headword,Notes\r\ne1,dog,${'x'.repeat(10241)}\r\n`,
          'senses.csv': `ID,Entry_ID,Description,Definition\r\ns1,e1,hound,${'y'.repeat(10241)}\r\n`,
        },
      ),
    );
    expect(lexicon[0].metadata).toEqual({ gloss: 'hound' });
    expect(lexicon[0].senses[0].metadata).toEqual({});
    expect(warnings).toEqual([
      '"Notes" of the entry "dog" is longer than 10,240 characters and is not imported.',
      '"definition" of the entry "dog" is longer than 10,240 characters and is not imported.',
    ]);
  });

  it('falls back to file order when Position is absent', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss\r\nb,beta,beta,b\r\na,alpha,alpha,a\r\n',
      BASIC_COLUMNS,
    );
    expect(buildCldfDocuments(ds).documents[0].body).toBe('beta\nalpha');
  });
});

describe('buildCldfDocuments — grouping without a ContributionTable', () => {
  // What lapollaqiang does: no ContributionTable, texts distinguished by a
  // plain Text_ID column. One document holding the whole corpus is not usable.
  const csv =
    'ID,Primary_Text,Analyzed_Word,Gloss,Text_ID\r\n' +
    '1,uno,uno,one,alpha\r\n' +
    '2,dos,dos,two,beta\r\n' +
    '3,tres,tres,three,alpha\r\n';
  const columns = [...BASIC_COLUMNS, col('Text_ID', null)];

  it('adopts a text-id column as the grouping key, and names the text after it', () => {
    const ds = dataset(csv, columns);
    expect(deriveImportOptions(ds).groupBy).toBe('Text_ID');
    const { documents } = buildCldfDocuments(ds);
    expect(documents.map((d) => [d.name, d.sentences.length])).toEqual([
      ['alpha', 2],
      ['beta', 1],
    ]);
    expect(documents[0].body).toBe('uno\ntres');
  });

  it('does not offer the grouping column as an annotation field', () => {
    const ds = dataset(csv, columns);
    expect(deriveImportOptions(ds).customColumns.Text_ID).toBeUndefined();
    expect(groupingChoices(ds).map((c) => c.value)).toEqual(['Text_ID', PER_EXAMPLE, SINGLE_TEXT]);
  });

  it('makes one document when grouping is turned off', () => {
    const { documents } = buildCldfDocuments(dataset(csv, columns), { groupBy: SINGLE_TEXT });
    expect(documents).toHaveLength(1);
    expect(documents[0].sentences).toHaveLength(3);
  });

  it('prefers a ContributionTable over any column', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Text_ID,Contribution_ID\r\n1,uno,uno,one,alpha,A\r\n',
      [...columns, col('Contribution_ID', 'contributionReference')],
      [
        {
          url: 'contributions.csv',
          'dc:conformsTo': `${TERMS}ContributionTable`,
          tableSchema: { columns: [col('ID', 'id'), col('Name', 'name')] },
        },
      ],
      { 'contributions.csv': 'ID,Name\r\nA,Alpha\r\n' },
    );
    expect(deriveImportOptions(ds).groupBy).toBe(BY_CONTRIBUTION);
    // The ContributionTable is the default; Text_ID has one distinct value
    // across this fixture's single row, so it could not group anything.
    expect(groupingChoices(ds).map((c) => c.value)).toEqual([
      BY_CONTRIBUTION,
      PER_EXAMPLE,
      SINGLE_TEXT,
    ]);
    expect(buildCldfDocuments(ds).documents[0].name).toBe('Alpha');
  });

  it('keeps every grouping mode a distinct value, and one text really is one', () => {
    // These modes used to share a falsy value: "one text for everything" and
    // "by the dataset's own text ids" were both null, so the review UI drew
    // two options with the same value (Radix rendered both labels into one
    // trigger) and picking the first silently did the second's job.
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Contribution_ID\r\n' +
        '1,uno,uno,one,A\r\n2,dos,dos,two,B\r\n',
      [...BASIC_COLUMNS, col('Contribution_ID', 'contributionReference')],
    );
    const values = groupingChoices(ds).map((c) => c.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values.every((v) => v !== '')).toBe(true);

    expect(buildCldfDocuments(ds, { ...deriveImportOptions(ds) }).documents).toHaveLength(2);
    const one = buildCldfDocuments(ds, { ...deriveImportOptions(ds), groupBy: SINGLE_TEXT });
    expect(one.documents).toHaveLength(1);
    expect(one.documents[0].sentences).toHaveLength(2);
  });
});

describe('buildCldfDocuments — languages and lexicon', () => {
  const langTable = {
    url: 'languages.csv',
    'dc:conformsTo': `${TERMS}LanguageTable`,
    tableSchema: {
      columns: [
        col('ID', 'id'),
        col('Name', 'name'),
        col('Glottocode', 'glottocode'),
        col('ISO639P3code', 'iso639P3code'),
      ],
    },
  };

  it('adopts the dataset language as the project object language', () => {
    const ds = dataset(
      'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text\r\n1,spa,hola,hola,hi,hello\r\n',
      BASIC_COLUMNS,
      [langTable],
      { 'languages.csv': 'ID,Name,Glottocode,ISO639P3code\r\nspa,Spanish,stan1288,spa\r\n' },
    );
    const { languages } = buildCldfDocuments(ds);
    expect(languages.object).toMatchObject({ name: 'Spanish', glottocode: 'stan1288' });
  });

  it("keeps every column of someone else's SenseTable", () => {
    const table = (url, component, cols) => ({
      url,
      'dc:conformsTo': `${TERMS}${component}`,
      tableSchema: { columns: cols },
    });
    const { lexicon, warnings } = buildCldfDocuments(
      dataset(
        'ID,Primary_Text\r\n1,uno\r\n',
        BASIC_COLUMNS,
        [
          table('entries.csv', 'EntryTable', [
            col('ID', 'id'),
            col('Headword', 'headword'),
            col('Comment', 'comment'),
            col('Dialect'),
          ]),
          table('senses.csv', 'SenseTable', [
            col('ID', 'id'),
            col('Entry_ID', 'entryReference'),
            col('Description', 'description'),
            col('Semantic_Domain'),
            col('Gloss_fr'),
            col('gloss'),
            col('Comment', 'comment'),
            col('Sense_Dialect'),
          ]),
        ],
        {
          'entries.csv': 'ID,Headword,Comment,Dialect\r\ne1,dog,old,north\r\n',
          'senses.csv':
            'ID,Entry_ID,Description,Semantic_Domain,Gloss_fr,gloss,Comment,Sense_Dialect\r\n' +
            's1,e1,hound,animals,chien,dg,rare,south\r\n',
        },
      ),
    );
    expect(lexicon[0].metadata).toEqual({ gloss: 'hound', Comment: 'old', Dialect: 'north' });
    expect(lexicon[0].senses[0].metadata).toEqual({
      Semantic_Domain: 'animals',
      Gloss_fr: 'chien',
      'gloss (2)': 'dg',
      'Comment (2)': 'rare',
      Dialect: 'south',
    });
    expect(warnings).toEqual([
      'Two fields both arrive as "gloss". The one in the column "gloss" is imported as "gloss (2)".',
      'Two fields both arrive as "Comment". The one in the column "Comment" is imported as "Comment (2)".',
    ]);
  });

  it('sets no language when the dataset covers several, and warns', () => {
    const ds = dataset(
      'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss\r\n1,spa,hola,hola,hi\r\n2,eng,hi,hi,hi\r\n',
      BASIC_COLUMNS,
      [langTable],
      { 'languages.csv': 'ID,Name,Glottocode,ISO639P3code\r\nspa,Spanish,,\r\neng,English,,\r\n' },
    );
    const { languages, warnings } = buildCldfDocuments(ds);
    expect(languages.object).toBeNull();
    expect(warnings.join(' ')).toMatch(/2 object languages/);
  });

  it('turns entries and senses into lexicon items, the entry keeping its own gloss', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,hola,hola,hi\r\n',
      BASIC_COLUMNS,
      [
        {
          url: 'entries.csv',
          'dc:conformsTo': `${TERMS}EntryTable`,
          tableSchema: {
            columns: [
              col('ID', 'id'),
              col('Headword', 'headword'),
              col('Part_Of_Speech', 'partOfSpeech'),
            ],
          },
        },
        {
          url: 'senses.csv',
          'dc:conformsTo': `${TERMS}SenseTable`,
          tableSchema: {
            columns: [
              col('ID', 'id'),
              col('Entry_ID', 'entryReference'),
              col('Description', 'description'),
            ],
          },
        },
      ],
      {
        'entries.csv': 'ID,Headword,Part_Of_Speech\r\ne1,perro,N\r\n',
        'senses.csv': 'ID,Entry_ID,Description\r\ns1,e1,dog\r\ns2,e1,hound\r\n',
      },
    );
    const { lexicon } = buildCldfDocuments(ds);
    expect(lexicon).toEqual([
      {
        id: 'e1',
        form: 'perro',
        // No `definition` folded in from the further senses: planLexiconItems
        // makes an entry per sense and clears the headword's own meaning, so
        // such a value could never reach a vocabulary.
        metadata: { pos: 'N', gloss: 'dog' },
        // Kept whole as well, for the importer to make senses of.
        senses: [
          { id: 's1', description: 'dog', metadata: {} },
          { id: 's2', description: 'hound', metadata: {} },
        ],
        // No Vocabulary column: the entry goes under the default lexicon.
        vocabulary: null,
      },
    ]);
  });

  it('stores a headword without its affix markers, the markers naming its type (R27)', () => {
    const ds = dataset(
      'ID,Primary_Text\r\n1,x\r\n',
      BASIC_COLUMNS,
      [
        {
          url: 'entries.csv',
          'dc:conformsTo': `${TERMS}EntryTable`,
          tableSchema: {
            columns: [col('ID', 'id'), col('Headword', 'headword'), col('morphType', null)],
          },
        },
      ],
      { 'entries.csv': 'ID,Headword,morphType\r\ne1,-s,suffix\r\ne2,ka-,\r\ne3,perro,stem\r\n' },
    );
    const { lexicon } = buildCldfDocuments(ds);
    expect(lexicon.map((e) => [e.form, e.metadata.morphType])).toEqual([
      ['s', 'suffix'],
      ['ka', 'prefix'],
      ['perro', 'stem'],
    ]);
  });

  it("reads a sense's own part of speech, definition and fields", () => {
    const ds = dataset(
      'ID,Primary_Text\r\n1,x\r\n',
      BASIC_COLUMNS,
      [
        {
          url: 'entries.csv',
          'dc:conformsTo': `${TERMS}EntryTable`,
          tableSchema: {
            columns: [col('ID', 'id'), col('Headword', 'headword')],
          },
        },
        {
          url: 'senses.csv',
          'dc:conformsTo': `${TERMS}SenseTable`,
          tableSchema: {
            columns: [
              col('ID', 'id'),
              col('Entry_ID', 'entryReference'),
              col('Description', 'description'),
              col('Definition'),
              col('Part_Of_Speech', 'partOfSpeech'),
              col('Sense_Status'),
            ],
          },
        },
      ],
      {
        'entries.csv': 'ID,Headword\r\ne1,banco\r\n',
        'senses.csv':
          'ID,Entry_ID,Description,Definition,Part_Of_Speech,Sense_Status\r\n' +
          's1,e1,bench,a long seat,noun,reviewed\r\n' +
          's2,e1,bank,,verb,\r\n',
      },
    );
    const { lexicon } = buildCldfDocuments(ds);
    expect(lexicon[0].senses).toEqual([
      {
        id: 's1',
        description: 'bench',
        metadata: { pos: 'noun', definition: 'a long seat', Status: 'reviewed' },
      },
      { id: 's2', description: 'bank', metadata: { pos: 'verb' } },
    ]);
  });

  // The export writes a definition-only sense's definition as its Description
  // (the column is required) and again as its Definition; the pair reads as
  // a definition, not a gloss.
  it('reads a sense whose description is its definition as having no gloss', () => {
    const ds = dataset(
      'ID,Primary_Text\r\n1,x\r\n',
      BASIC_COLUMNS,
      [
        {
          url: 'entries.csv',
          'dc:conformsTo': `${TERMS}EntryTable`,
          tableSchema: { columns: [col('ID', 'id'), col('Headword', 'headword')] },
        },
        {
          url: 'senses.csv',
          'dc:conformsTo': `${TERMS}SenseTable`,
          tableSchema: {
            columns: [
              col('ID', 'id'),
              col('Entry_ID', 'entryReference'),
              col('Description', 'description'),
              col('Definition'),
            ],
          },
        },
      ],
      {
        'entries.csv': 'ID,Headword\r\ne1,banco\r\n',
        'senses.csv':
          'ID,Entry_ID,Description,Definition\r\n' +
          's1,e1,only a definition,only a definition\r\n' +
          's2,e1,bank,a place for money\r\n',
      },
    );
    const { lexicon } = buildCldfDocuments(ds);
    expect(lexicon[0].senses).toEqual([
      { id: 's1', description: '', metadata: { definition: 'only a definition' } },
      { id: 's2', description: 'bank', metadata: { definition: 'a place for money' } },
    ]);
  });
});

describe('deriveImportOptions', () => {
  it('reads morpheme scope off the data when forms and glosses segment alike', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,perros,perro=s,dog=PL\r\n',
      BASIC_COLUMNS,
    );
    expect(deriveImportOptions(ds).glossScope).toBe('Morpheme');
  });

  it('stays at word scope for an unsegmented dataset', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,dogs run,dogs\trun,dog\trun\r\n',
      BASIC_COLUMNS,
    );
    expect(deriveImportOptions(ds).glossScope).toBe('Word');
  });

  it('believes LGR_Conformance when the dataset states it', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,LGR_Conformance\r\n1,ab,ab,x,MORPHEME_ALIGNED\r\n',
      [...BASIC_COLUMNS, col('LGR_Conformance', 'lgrConformance')],
    );
    expect(deriveImportOptions(ds).glossScope).toBe('Morpheme');
  });

  it('reads a dataset that states only WORD_ALIGNED from its data', () => {
    // WORD_ALIGNED says some word's morphemes and gloss pieces do not line
    // up, not that the glosses are word glosses.
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,LGR_Conformance\r\n1,perros,perro=s,dog=PL,WORD_ALIGNED\r\n',
      [...BASIC_COLUMNS, col('LGR_Conformance', 'lgrConformance')],
    );
    expect(deriveImportOptions(ds).glossScope).toBe('Morpheme');
  });

  it('believes MORPHEME_ALIGNED from a dataset whose data would not say so', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,LGR_Conformance\r\n1,perro,perro,dog,MORPHEME_ALIGNED\r\n',
      [...BASIC_COLUMNS, col('LGR_Conformance', 'lgrConformance')],
    );
    expect(deriveImportOptions(ds).glossScope).toBe('Morpheme');
  });

  it('reads the data when no row states a conformance', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,LGR_Conformance\r\n1,perros,perro=s,dog=PL,\r\n',
      [...BASIC_COLUMNS, col('LGR_Conformance', 'lgrConformance')],
    );
    expect(deriveImportOptions(ds).glossScope).toBe('Morpheme');
  });

  it('recognizes our own exporter’s prefixes and leaves foreign columns off', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Word_POS,Sentence_Note,Orthography_IPA,Whatever,Plaid_ID\r\n' +
        '1,ab,ab,x,N,note,ipa,junk,xyz\r\n',
      [
        ...BASIC_COLUMNS,
        listCol('Word_POS', null),
        col('Sentence_Note', null),
        listCol('Orthography_IPA', null),
        col('Whatever', null),
        col('Plaid_ID', null),
      ],
    );
    const { customColumns } = deriveImportOptions(ds);
    expect(customColumns.Word_POS).toEqual({ scope: 'Word', name: 'POS' });
    expect(customColumns.Sentence_Note).toEqual({ scope: 'Sentence', name: 'Note' });
    expect(customColumns.Orthography_IPA).toEqual({ scope: 'Orthography', name: 'IPA' });
    expect(customColumns.Whatever).toMatchObject({ enabled: false });
    // Bookkeeping columns are never offered.
    expect(customColumns.Plaid_ID).toBeUndefined();
    expect(customColumnChoices(ds).find((c) => c.name === 'Word_POS').canBePerWord).toBe(true);
    expect(customColumnChoices(ds).find((c) => c.name === 'Whatever').canBePerWord).toBe(false);
  });

  it('does not read our prefixes into a dataset that is not ours', () => {
    // Same column names, but no Plaid_ID, so this is somebody else's dataset
    // and "Sentence_Number" is their name for something, not our convention.
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Sentence_Number,Word_POS\r\n1,ab,ab,x,7,N\r\n',
      [...BASIC_COLUMNS, col('Sentence_Number', null), listCol('Word_POS', null)],
    );
    const { customColumns } = deriveImportOptions(ds);
    // Kept whole, at sentence scope, and off until the user says otherwise.
    expect(customColumns.Sentence_Number).toEqual({
      scope: 'Sentence',
      name: 'Sentence_Number',
      enabled: false,
    });
    expect(customColumns.Word_POS).toMatchObject({ name: 'Word_POS', enabled: false });
    expect(customColumnChoices(ds).every((c) => c.suggested === null)).toBe(true);
  });

  it("offers a foreign dataset's Speaker column, and leaves our own export's off", () => {
    const foreign = dataset('ID,Primary_Text,Analyzed_Word,Gloss,Speaker\r\n1,ab,ab,x,Ana\r\n', [
      ...BASIC_COLUMNS,
      col('Speaker', null),
    ]);
    expect(deriveImportOptions(foreign).customColumns.Speaker).toEqual({
      scope: 'Sentence',
      name: 'Speaker',
      enabled: false,
    });
    const own = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Speaker,Plaid_ID\r\n1,ab,ab,x,Ana,p\r\n',
      [...BASIC_COLUMNS, col('Speaker', null), col('Plaid_ID', null)],
    );
    expect(deriveImportOptions(own).customColumns.Speaker).toBeUndefined();
  });
});

describe('deriveImportOptions — a per-word tier is not thrown away', () => {
  const tsv = (name, sep) => col(name, null, { separator: sep });

  it('imports a tab column that counts out against the analysis, at word scope', () => {
    // tsezacp ships Part_of_Speech this way: one tag per analyzed word, no
    // CLDF term to bind it. Off by default lost all 53024 of them.
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Part_of_Speech\r\n' +
        '1,perros corren,perro=s\tcorren,dog=PL\trun,n\tv\r\n' +
        '2,gatos duermen,gato=s\tduermen,cat=PL\tsleep,n\tv\r\n',
      [...BASIC_COLUMNS, tsv('Part_of_Speech', '\t')],
    );
    expect(deriveImportOptions(ds).customColumns.Part_of_Speech).toEqual({
      scope: 'Word',
      name: 'Part_of_Speech',
      enabled: true,
    });
    const { documents } = buildCldfDocuments(ds);
    expect(documents[0].words.map((w) => w.fields.Part_of_Speech)).toEqual(['n', 'v', 'n', 'v']);
  });

  it('splits a word tier on the separator its column declares', () => {
    // A dataset whose lists are all split on "|", not a tab: the tier counts
    // out per word on that separator and each word takes its own tag.
    const bar = (name, term) => col(name, term, { separator: '|' });
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,POS\r\n' +
        '1,perros corren,perro=s|corren,dog=PL|run,n|v\r\n' +
        '2,gatos duermen,gato=s|duermen,cat=PL|sleep,n|\r\n',
      [
        col('ID', 'id'),
        col('Primary_Text', 'primaryText'),
        bar('Analyzed_Word', 'analyzedWord'),
        bar('Gloss', 'gloss'),
        bar('POS', null),
      ],
    );
    expect(deriveImportOptions(ds).customColumns.POS).toEqual({
      scope: 'Word',
      name: 'POS',
      enabled: true,
    });
    const { documents, warnings } = buildCldfDocuments(ds, deriveImportOptions(ds));
    expect(documents[0].words.map((w) => w.fields.POS)).toEqual(['n', 'v', 'n', undefined]);
    expect(warnings).toEqual([]);
  });

  it('says so when a tier does not line up, since it is then read by position', () => {
    // Row 2 has three tags for two words. An empty tag is NOT a mismatch: it
    // is a word the source left untagged and it still aligns, which is all
    // 118 of tsezacp's apparent gaps.
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,POS\r\n' +
        '1,perros corren,perro=s\tcorren,dog=PL\trun,n\t\r\n' +
        '2,gatos duermen,gato=s\tduermen,cat=PL\tsleep,n\tv\tx\r\n' +
        '3,hola amigo,hola\tamigo,hi\tfriend,intj\tn\r\n',
      [...BASIC_COLUMNS, col('POS', null, { separator: '\t' })],
    );
    const { warnings } = buildCldfDocuments(ds, deriveImportOptions(ds));
    expect(warnings.join(' ')).toMatch(/"POS" does not line up .* on 1 example/);
  });

  it('stays quiet when every row lines up', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,POS\r\n' +
        '1,perros corren,perro=s\tcorren,dog=PL\trun,n\tv\r\n' +
        '2,gatos duermen,gato=s\tduermen,cat=PL\tsleep,n\t\r\n',
      [...BASIC_COLUMNS, col('POS', null, { separator: '\t' })],
    );
    expect(buildCldfDocuments(ds, deriveImportOptions(ds)).warnings).toEqual([]);
  });

  it('needs a multi-word sentence as evidence, since one word matches anything', () => {
    const ds = dataset('ID,Primary_Text,Analyzed_Word,Gloss,Word_POS\r\n1,ab,ab,x,N\r\n', [
      ...BASIC_COLUMNS,
      col('Word_POS', null, { separator: '\t' }),
    ]);
    expect(deriveImportOptions(ds).customColumns.Word_POS).toMatchObject({
      scope: 'Sentence',
      enabled: false,
    });
  });

  it('leaves a list column that does not count out per word alone', () => {
    // A Source listing two references is a list, not a tier. The rule has to
    // be self-limiting or it starts inventing word annotations.
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Refs\r\n' +
        '1,perros corren,perro=s\tcorren,dog=PL\trun,"a;b;c"\r\n',
      [...BASIC_COLUMNS, tsv('Refs', ';')],
    );
    expect(deriveImportOptions(ds).customColumns.Refs).toMatchObject({
      scope: 'Sentence',
      enabled: false,
    });
  });
});

describe('round trip through the exporter', () => {
  // The strongest check available: export a real IgtDocument, read the bytes
  // back through the importer, and compare what came out with what went in.
  const exported = () =>
    buildCldfDataset({
      project: { name: 'Fieldwork' },
      languages: {
        object: { name: 'Spanish', glottocode: 'stan1288', iso639P3: 'spa' },
        meta: { name: 'English', glottocode: 'stan1293', iso639P3: 'eng' },
      },
      documents: [{ igtDoc: makeFixtureDoc() }],
      vocabularies: [
        {
          id: 'v1',
          name: 'Lexicon',
          config: { igt: { fields: { gloss: { role: 'gloss' }, pos: { role: 'pos' } } } },
          items: [{ id: 'i1', form: 'perro', metadata: { gloss: 'dog', pos: 'N' } }],
        },
      ],
      options: {
        glossField: 'Gloss',
        glossScope: 'morpheme',
        translationField: 'Translation',
        commentField: 'Note',
        extras: { sentence: [], word: ['POS'], morpheme: [], orthographies: ['Translit'] },
        speakers: false,
        dictionary: true,
      },
    });

  const reimport = () => {
    const { files } = exported();
    const zipped = zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.data)])));
    return buildCldfDocuments(readCldfDataset(zipped));
  };

  it('recovers the baseline, the words and their offsets', () => {
    const { documents } = reimport();
    expect(documents).toHaveLength(1);
    expect(documents[0].name).toBe('Test & Doc');
    expect(documents[0].body).toBe('perros corren.');
    expect(documents[0].words.map((w) => [w.begin, w.end])).toEqual([
      [0, 6],
      [7, 13],
    ]);
  });

  it('recovers the morpheme segmentation, glosses and clitic type', () => {
    const { documents } = reimport();
    const [perros] = documents[0].words;
    expect(perros.morphemes.map((m) => m.form)).toEqual(['perro', 's']);
    expect(perros.morphemes.map((m) => m.fields.Gloss)).toEqual(['dog', 'PL']);
    expect(perros.morphemes.map((m) => m.morphType)).toEqual([null, 'enclitic']);
  });

  it('recovers document metadata under its own name', () => {
    // Description/Contributor/Citation are CLDF terms the importer reads back,
    // so the export has to write them to those columns. Reserving the names
    // and renaming out of the way instead turned a tsezacp "Description" into
    // "Description (2)" on every round trip.
    const doc = makeFixtureDoc();
    doc.document.metadata = {
      Description: 'The rainbow',
      Source: 'Abdulaev2010',
      Genre: 'narrative',
    };
    const { files } = buildCldfDataset({
      project: { name: 'P' },
      languages: { object: null, meta: null },
      documents: [{ igtDoc: doc }],
      vocabularies: [],
      options: {
        glossField: 'Gloss',
        glossScope: 'morpheme',
        translationField: 'Translation',
        commentField: 'Note',
        extras: { sentence: [], word: [], morpheme: [], orthographies: [] },
        speakers: false,
        dictionary: false,
      },
    });
    const contributions = files.find((f) => f.path.endsWith('contributions.csv')).data;
    expect(contributions).not.toContain('Description (2)');
    const zipped = zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.data)])));
    expect(buildCldfDocuments(readCldfDataset(zipped)).documents[0].metadata).toEqual(
      doc.document.metadata,
    );
  });

  it('carries homograph order through a round trip', () => {
    const vocab = {
      id: 'v1',
      name: 'Lexicon',
      config: { igt: { fields: { gloss: { inline: true, role: 'gloss' } } } },
      items: [
        { id: 'late', form: 'banco', metadata: { gloss: 'bench', homograph: 2 } },
        { id: 'early', form: 'banco', metadata: { gloss: 'bank', homograph: 1 } },
      ],
    };
    const { files } = buildCldfDataset({
      project: { name: 'P' },
      languages: { object: null, meta: null },
      documents: [{ igtDoc: makeFixtureDoc() }],
      vocabularies: [vocab],
      options: {
        glossField: 'Gloss',
        glossScope: 'morpheme',
        translationField: 'Translation',
        commentField: 'Note',
        extras: { sentence: [], word: [], morpheme: [], orthographies: [] },
        speakers: false,
        dictionary: true,
      },
    });
    const zipped = zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.data)])));
    const { lexicon } = buildCldfDocuments(readCldfDataset(zipped));
    expect(lexicon.map((e) => [e.form, e.metadata.homograph])).toEqual([
      ['banco', 2],
      ['banco', 1],
    ]);
    // The column is bookkeeping, not an annotation field of its own.
    expect(lexicon[0].metadata.Homograph).toBeUndefined();
  });

  it("keeps a lone sense's own facts on the entry, and homograph off the schema", async () => {
    const { planLexiconItems } = await import('./plan.js');
    const { sequentialIds } = await import('../../../ids.js');
    const vocab = {
      id: 'v1',
      name: 'Lexicon',
      config: { igt: { fields: { gloss: { inline: true, role: 'gloss' }, pos: { role: 'pos' } } } },
      items: [
        { id: 'one', form: 'banco', metadata: { gloss: 'bench', pos: 'noun', homograph: 1 } },
        // A second banco, so the first has a homograph number to write.
        { id: 'two', form: 'banco', metadata: { gloss: 'bank', homograph: 2 } },
      ],
    };
    const { files } = buildCldfDataset({
      project: { name: 'P' },
      languages: { object: null, meta: null },
      documents: [{ igtDoc: makeFixtureDoc() }],
      vocabularies: [vocab],
      options: {
        glossField: 'Gloss',
        glossScope: 'morpheme',
        translationField: 'Translation',
        commentField: 'Note',
        extras: { sentence: [], word: [], morpheme: [], orthographies: [] },
        speakers: false,
        dictionary: true,
      },
    });
    const zipped = zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.data)])));
    const { lexicon } = buildCldfDocuments(readCldfDataset(zipped));
    const { items, fieldKeys } = planLexiconItems(lexicon, { mint: sequentialIds(1) });
    const created = items;
    const writtenFields = Object.fromEntries([...fieldKeys].map((k) => [k, {}]));
    // One sense IS the entry's meaning, so its part of speech rides along.
    expect(created[0].metadata).toMatchObject({ gloss: 'bench', pos: 'noun', homograph: 1 });
    // homograph is structure, never a field the schema declares.
    expect(Object.keys(writtenFields ?? {})).not.toContain('homograph');
  });

  it('recovers the sentence translation, the word field and the orthography', () => {
    const { documents } = reimport();
    expect(documents[0].sentences[0].fields.Translation).toBe('The dogs run.');
    expect(documents[0].words[0].fields.POS).toBe('NOUN');
    expect(documents[0].words[0].fields['orthog:Translit']).toBe('perros-translit');
  });

  it('recovers the language identity, the lexicon and the document metadata', () => {
    const { languages, lexicon, documents } = reimport();
    expect(languages.object).toMatchObject({ name: 'Spanish', glottocode: 'stan1288' });
    expect(languages.meta).toMatchObject({ name: 'English' });
    expect(lexicon[0]).toMatchObject({ form: 'perro', metadata: { gloss: 'dog', pos: 'N' } });
    expect(documents[0].metadata).toMatchObject({ Source: 'Field notes', Genre: 'narrative' });
  });

  it('derives a schema matching the fields the export actually carried', () => {
    const { schema } = reimport();
    expect(schema.fields).toEqual(
      expect.arrayContaining([
        // Translated_Text says what its field holds, and the fields CLDF's
        // own columns fill are marked as such.
        { name: 'Translation', scope: 'Sentence', sentenceRole: 'translation', bound: true },
        { name: 'Gloss', scope: 'Morpheme', bound: true },
        { name: 'POS', scope: 'Word' },
      ]),
    );
    expect(schema.orthographies).toEqual(['Translit']);
    expect(schema.documentMetadata.map((m) => m.name).sort()).toEqual(['Genre', 'Source']);
  });
});

describe('buildCldfDocuments — per-example media', () => {
  // What APiCS does: an Audio column bound to mediaReference holding a media
  // id, and the file itself beside the dataset. Its examples are standalone
  // illustrations rather than running text, so one document each is faithful.
  const mediaTable = {
    url: 'media.csv',
    'dc:conformsTo': `${TERMS}MediaTable`,
    tableSchema: {
      columns: [
        col('ID', 'id'),
        col('Media_Type', 'mediaType'),
        col('Download_URL', 'downloadUrl'),
      ],
    },
  };
  const ds = () =>
    dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Audio\r\n' +
        'ex1,hola,hola,hi,m1\r\nex2,adios,adios,bye,\r\n',
      [...BASIC_COLUMNS, col('Audio', 'mediaReference')],
      [mediaTable],
      {
        'media.csv': 'ID,Media_Type,Download_URL\r\nm1,audio/mpeg,Examples/a.mp3\r\n',
        'Examples/a.mp3': 'ID3fake',
      },
    );

  it('gives each example its own document when the examples carry media', () => {
    const built = buildCldfDocuments(ds());
    expect(deriveImportOptions(ds()).groupBy).toBe(PER_EXAMPLE);
    expect(built.documents.map((d) => d.name)).toEqual(['ex1', 'ex2']);
    expect(built.documents.map((d) => d.sentences.length)).toEqual([1, 1]);
  });

  it('attaches the file the example itself points at', () => {
    const [withMedia, without] = buildCldfDocuments(ds()).documents;
    expect(withMedia.mediaName).toBe('a.mp3');
    expect(new TextDecoder().decode(withMedia.mediaBytes)).toBe('ID3fake');
    expect(without.mediaBytes).toBeNull();
  });

  it('takes the recording of an example that lists several media, and says when one is not listed', () => {
    const build = (audio) =>
      buildCldfDocuments(
        dataset(
          `ID,Primary_Text,Analyzed_Word,Gloss,Audio\r\nex1,hola,hola,hi,${audio}\r\n`,
          [...BASIC_COLUMNS, col('Audio', 'mediaReference', { separator: ' ; ' })],
          [mediaTable],
          {
            'media.csv':
              'ID,Media_Type,Download_URL\r\nm1,application/pdf,a.pdf\r\nm2,audio/mpeg,a.mp3\r\n',
            'a.pdf': '%PDF',
            'a.mp3': 'ID3fake',
          },
        ),
      );
    const missing = '1 example names media the dataset does not list.';
    for (const [audio, name, warnings] of [
      ['m1 ; m2', 'a.mp3', []],
      ['m1', 'a.pdf', []],
      ['m9 ; m2', 'a.mp3', [missing]],
      ['m9', null, [missing]],
    ]) {
      const built = build(audio);
      expect([built.documents[0].mediaName, built.warnings]).toEqual([name, warnings]);
    }
  });

  it('finds a file whose relative URL is percent-encoded, and warns of a malformed one (H8-4)', () => {
    const encoded = (url, file) =>
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss,Audio\r\nex1,hola,hola,hi,m1\r\n',
        [...BASIC_COLUMNS, col('Audio', 'mediaReference')],
        [mediaTable],
        {
          'media.csv': `ID,Media_Type,Download_URL\r\nm1,audio/mpeg,${url}\r\n`,
          [file]: 'ID3fake',
        },
      );
    const [doc] = buildCldfDocuments(
      encoded('Examples/Story%20one.mp3', 'Examples/Story one.mp3'),
    ).documents;
    expect(doc.mediaName).toBe('Story one.mp3');
    expect(new TextDecoder().decode(doc.mediaBytes)).toBe('ID3fake');
    expect(doc.warnings.join(' ')).not.toMatch(/not in the archive/);
    // A bad escape is a file that is not there, not a crash.
    const [bad] = buildCldfDocuments(encoded('Examples/100%.mp3', 'Examples/other.mp3')).documents;
    expect(bad.mediaBytes).toBeNull();
    expect(bad.warnings.join(' ')).toMatch(/"Examples\/100%.mp3" is not in the archive/);
  });

  it('finds a file whose relative URL starts with ./ (H2-13-4)', () => {
    for (const url of ['./Examples/a.mp3', 'Examples/./a.mp3', 'x/../Examples/a.mp3']) {
      const [doc] = buildCldfDocuments(
        dataset(
          'ID,Primary_Text,Analyzed_Word,Gloss,Audio\r\nex1,hola,hola,hi,m1\r\n',
          [...BASIC_COLUMNS, col('Audio', 'mediaReference')],
          [mediaTable],
          {
            'media.csv': `ID,Media_Type,Download_URL\r\nm1,audio/mpeg,${url}\r\n`,
            'Examples/a.mp3': 'ID3fake',
          },
        ),
      ).documents;
      expect(doc.mediaName).toBe('a.mp3');
      expect(doc.warnings.join(' ')).not.toMatch(/not in the archive/);
    }
  });

  it('finds no file where a .. climbs past the archive root (REV-G3-5)', () => {
    for (const url of ['../Examples/a.mp3', 'Examples/../../Examples/a.mp3']) {
      const [doc] = buildCldfDocuments(
        dataset(
          'ID,Primary_Text,Analyzed_Word,Gloss,Audio\r\nex1,hola,hola,hi,m1\r\n',
          [...BASIC_COLUMNS, col('Audio', 'mediaReference')],
          [mediaTable],
          {
            'media.csv': `ID,Media_Type,Download_URL\r\nm1,audio/mpeg,${url}\r\n`,
            'Examples/a.mp3': 'ID3fake',
          },
        ),
      ).documents;
      expect(doc.mediaBytes).toBeNull();
      expect(doc.warnings.join(' ')).toContain(`"${url}" is not in the archive`);
    }
  });

  it("takes a contribution's audio row over a PDF or transcript listed before it (H2-13-3)", () => {
    const ds = (rows) =>
      dataset(
        'ID,Primary_Text,Analyzed_Word,Gloss,Contribution_ID\r\n1,uno,uno,one,c1\r\n',
        [...BASIC_COLUMNS, col('Contribution_ID', 'contributionReference')],
        [
          {
            url: 'contributions.csv',
            'dc:conformsTo': `${TERMS}ContributionTable`,
            tableSchema: { columns: [col('ID', 'id'), col('Name', 'name')] },
          },
          {
            ...mediaTable,
            tableSchema: {
              columns: [
                ...mediaTable.tableSchema.columns,
                col('Contribution_ID', 'contributionReference'),
              ],
            },
          },
        ],
        {
          'contributions.csv': 'ID,Name\r\nc1,Session one\r\n',
          'media.csv': `ID,Media_Type,Download_URL,Contribution_ID\r\n${rows}`,
          'docs/notes.pdf': '%PDF',
          'media/s1.eaf': '<ANNOTATION_DOCUMENT/>',
          'media/s1.wav': 'RIFFfake',
        },
      );
    const pick = (rows) => buildCldfDocuments(ds(rows)).documents[0].mediaName;
    expect(pick('m1,application/pdf,docs/notes.pdf,c1\r\nm2,audio/wav,media/s1.wav,c1\r\n')).toBe(
      's1.wav',
    );
    expect(pick('m1,text/x-eaf+xml,media/s1.eaf,c1\r\nm2,audio/wav,media/s1.wav,c1\r\n')).toBe(
      's1.wav',
    );
    // With no row typed audio or video, the first row as before.
    expect(pick('m1,,docs/notes.pdf,c1\r\nm2,,media/s1.wav,c1\r\n')).toBe('notes.pdf');
  });

  it('says nothing about media once each example is its own document', () => {
    expect(buildCldfDocuments(ds()).warnings.join(' ')).not.toMatch(/media file/);
  });

  it('warns that another grouping cannot keep the media', () => {
    const { warnings } = buildCldfDocuments(ds(), { groupBy: null });
    expect(warnings.join(' ')).toMatch(/1 example has their own media file/);
    expect(warnings.join(' ')).toMatch(/one document per example/);
  });

  describe('lines that all name one recording', () => {
    const contributions = {
      url: 'contributions.csv',
      'dc:conformsTo': `${TERMS}ContributionTable`,
      tableSchema: { columns: [col('ID', 'id'), col('Name', 'name')] },
    };
    const text = (rows) =>
      dataset(
        `ID,Primary_Text,Analyzed_Word,Gloss,Audio,Contribution_ID\r\n${rows}`,
        [
          ...BASIC_COLUMNS,
          col('Audio', 'mediaReference'),
          col('Contribution_ID', 'contributionReference'),
        ],
        [mediaTable, contributions],
        {
          'contributions.csv': 'ID,Name\r\nc1,Story\r\nc2,Song\r\n',
          'media.csv':
            'ID,Media_Type,Download_URL\r\nm1,audio/mpeg,a.mp3\r\nm2,audio/mpeg,b.mp3\r\n',
          'a.mp3': 'ID3a',
          'b.mp3': 'ID3b',
        },
      );

    it('are one text with that recording', () => {
      const built = buildCldfDocuments(
        text('1,uno,,,m1,c1\r\n2,dos,,,m1,c1\r\n3,tres,,,m2,c2\r\n4,seis,,,m2,c2\r\n'),
      );
      expect(built.documents.map((d) => [d.name, d.sentences.length, d.mediaName])).toEqual([
        ['Story', 2, 'a.mp3'],
        ['Song', 2, 'b.mp3'],
      ]);
      expect(built.warnings).toEqual([]);
    });

    it('are one text also beside a text of one line with a recording', () => {
      const built = buildCldfDocuments(
        text('1,uno,,,m1,c1\r\n2,dos,,,m1,c1\r\n3,tres,,,m2,c2\r\n'),
      );
      expect(built.documents.map((d) => [d.name, d.mediaName])).toEqual([
        ['Story', 'a.mp3'],
        ['Song', 'b.mp3'],
      ]);
    });

    it('are a document each where the lines of a text name different ones, or one line names none', () => {
      for (const rows of [
        '1,uno,,,m1,c1\r\n2,dos,,,m1,c1\r\n3,tres,,,m1,c2\r\n4,seis,,,m2,c2\r\n',
        '1,uno,,,m1,c1\r\n2,dos,,,,c1\r\n',
      ]) {
        expect(deriveImportOptions(text(rows)).groupBy).toBe(PER_EXAMPLE);
      }
    });

    it('count as kept in the warning about the others', () => {
      const built = buildCldfDocuments(
        text('1,uno,,,m1,c1\r\n2,dos,,,m1,c1\r\n3,tres,,,m1,c2\r\n4,seis,,,m2,c2\r\n'),
        { groupBy: BY_CONTRIBUTION },
      );
      expect(built.documents.map((d) => d.mediaName)).toEqual(['a.mp3', null]);
      expect(built.warnings.join(' ')).toMatch(/2 examples have their own media file/);
    });
  });

  it("says so when another grouping leaves out the texts' recordings", () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,Contribution_ID\r\n1,uno,,,c1\r\n2,dos,,,c2\r\n',
      [...BASIC_COLUMNS, col('Contribution_ID', 'contributionReference')],
      [
        {
          ...mediaTable,
          tableSchema: {
            columns: [
              ...mediaTable.tableSchema.columns,
              col('Contribution_ID', 'contributionReference'),
            ],
          },
        },
      ],
      {
        'media.csv':
          'ID,Media_Type,Download_URL,Contribution_ID\r\nm1,audio/mpeg,a.mp3,c1\r\nm2,audio/mpeg,b.mp3,c2\r\n',
        'a.mp3': 'ID3a',
        'b.mp3': 'ID3b',
      },
    );
    const own = buildCldfDocuments(ds);
    expect([own.documents.map((d) => d.mediaName), own.warnings]).toEqual([['a.mp3', 'b.mp3'], []]);
    for (const groupBy of [SINGLE_TEXT, PER_EXAMPLE]) {
      expect(buildCldfDocuments(ds, { groupBy }).warnings).toEqual([
        'The media files of 2 texts are not imported. Only the grouping “By the dataset’s own text ids” keeps a text’s media file.',
      ]);
    }
  });

  it('says nothing when no example carries media', () => {
    const plain = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss\r\n1,hola,hola,hi\r\n',
      BASIC_COLUMNS,
    );
    expect(buildCldfDocuments(plain).warnings.join(' ')).not.toMatch(/media/);
  });
});

describe('groupingChoices', () => {
  it('drops a column with a near-unique value per row', () => {
    // What APiCS offers as markup_text and sort: grouping by them would just
    // be per-example grouping wearing a confusing name.
    const rows = Array.from(
      { length: 12 },
      (_, i) => `${i},t${i},t${i},g${i},${i % 3},uniq${i}\r\n`,
    ).join('');
    const ds = dataset(`ID,Primary_Text,Analyzed_Word,Gloss,chapter,note\r\n${rows}`, [
      ...BASIC_COLUMNS,
      col('chapter', null),
      col('note', null),
    ]);
    expect(groupingChoices(ds).map((c) => c.value)).toEqual(['chapter', PER_EXAMPLE, SINGLE_TEXT]);
  });

  it('always offers the text-id column the import groups by by default', () => {
    // One line in one text, and twelve lines in twelve texts: the column has
    // one value, or a value a row, and is still the default grouping, so the
    // choice offered has to hold it or an import with the defaults is refused.
    const one = dataset('ID,Primary_Text,Analyzed_Word,Gloss,Text_ID\r\n1,uno,uno,one,story\r\n', [
      ...BASIC_COLUMNS,
      col('Text_ID', null),
    ]);
    expect(deriveImportOptions(one).groupBy).toBe('Text_ID');
    expect(groupingChoices(one).map((c) => c.value)).toEqual(['Text_ID', PER_EXAMPLE, SINGLE_TEXT]);
    const rows = Array.from({ length: 12 }, (_, i) => `${i},t${i},t${i},g${i},text${i}\r\n`).join(
      '',
    );
    const each = dataset(`ID,Primary_Text,Analyzed_Word,Gloss,Text_ID\r\n${rows}`, [
      ...BASIC_COLUMNS,
      col('Text_ID', null),
    ]);
    expect(deriveImportOptions(each).groupBy).toBe('Text_ID');
    expect(groupingChoices(each).map((c) => c.value)).toContain('Text_ID');
  });

  it('keeps every repeating column on offer, since no rule sorts them', () => {
    const ds = dataset(
      'ID,Primary_Text,Analyzed_Word,Gloss,chapter,source\r\n' +
        '1,uno,uno,one,a,s1\r\n2,dos,dos,two,a,s2\r\n3,tres,tres,three,b,s1\r\n',
      [...BASIC_COLUMNS, col('chapter', null), col('source', null)],
    );
    expect(groupingChoices(ds).map((c) => c.value)).toEqual([
      'chapter',
      'source',
      PER_EXAMPLE,
      SINGLE_TEXT,
    ]);
  });
});

describe('buildCldfDocuments name collisions and placeholder languages', () => {
  const COLUMNS = [
    col('ID', 'id'),
    col('Language_ID', 'languageReference'),
    col('Primary_Text', 'primaryText'),
    listCol('Analyzed_Word', 'analyzedWord'),
    listCol('Gloss', 'gloss'),
    col('Translated_Text', 'translatedText'),
    col('Sentence_Translation'),
  ];
  // A project with BOTH `Translation` and `Translation (en)` exports the second
  // as Translated_Text and the first as Sentence_Translation. Both then ask to
  // come back as `Translation`.
  const csv =
    'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text,Sentence_Translation\r\n' +
    '1,spa,perros corren.,perro=s\tcorren,dog=PL\t,The dogs run.,A free rendering.\r\n' +
    '2,spa,gatos duermen.,gato=s\tduermen,cat=PL\tsleep,The cats sleep.,\r\n' +
    // The row that showed the bug: the bound field is blank here, so a
    // per-row decision found `Translation` free and let the custom column
    // take it.
    '3,spa,aves vuelan.,ave=s\tvuelan,bird=PL\tfly,,Only the free one.\r\n';

  // A custom column arrives switched off, so the collision only happens once a
  // curator turns it on, which is exactly what they do to keep the field.
  const withColumnOn = (d) => ({
    customColumns: {
      ...deriveImportOptions(d).customColumns,
      Sentence_Translation: { scope: 'Sentence', name: 'Translation', enabled: true },
    },
  });

  it('keeps both fields instead of writing one over the other', () => {
    const d = dataset(csv, COLUMNS);
    const { documents, warnings } = buildCldfDocuments(d, withColumnOn(d));
    const [first, second] = documents[0].sentences;
    // The bound term keeps the plain name.
    expect(first.fields.Translation).toBe('The dogs run.');
    // The custom column keeps the name the file gave it, rather than vanishing.
    expect(first.fields.Sentence_Translation).toBe('A free rendering.');
    // A sentence with only the bound value is untouched.
    expect(second.fields.Translation).toBe('The cats sleep.');
    expect(second.fields.Sentence_Translation).toBeUndefined();
    expect(warnings.join(' ')).toMatch(/both arrive as "Translation"/);
  });

  it('gives the custom column one field name on every row, blank bound field or not', () => {
    const d = dataset(csv, COLUMNS);
    const { documents, schema } = buildCldfDocuments(d, withColumnOn(d));
    const third = documents[0].sentences[2];
    expect(third.fields.Sentence_Translation).toBe('Only the free one.');
    expect(third.fields.Translation).toBeUndefined();
    // And so the setup builds one span layer for it, not two.
    const sentenceFields = schema.fields.filter((f) => f.scope === 'Sentence').map((f) => f.name);
    expect(sentenceFields.filter((n) => n === 'Sentence_Translation')).toHaveLength(1);
    expect(sentenceFields).toContain('Translation');
  });

  // One line, "a dog", with every column that may take a name of another.
  const build = (header, cells, options) => {
    const [names, extra] = [header.split(','), []];
    for (const n of names) extra.push(col(n, null, { separator: '\t', null: [] }));
    return buildCldfDocuments(
      dataset(
        `ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text,Comment,${header}\r\n` +
          `1,a dog,a\tdog,INDF\thound,The dog.,seen,${cells}\r\n`,
        [
          ...BASIC_COLUMNS.filter((c) => c.name !== 'Gloss'),
          col('Gloss', 'gloss', { separator: '\t', null: [] }),
          col('Comment', 'comment'),
          ...extra,
        ],
      ),
      options,
    );
  };

  it('numbers a column whose own name is the one taken', () => {
    const b = build('Translation,Note', 'der Hund,mine', {
      customColumns: {
        Translation: { scope: 'Sentence', name: 'Translation' },
        Note: { scope: 'Sentence', name: 'Note' },
      },
    });
    expect(b.documents[0].sentences[0].fields).toEqual({
      Translation: 'The dog.',
      Note: 'seen',
      'Translation (2)': 'der Hund',
      'Note (2)': 'mine',
    });
    expect(b.warnings).toEqual([
      'Two fields both arrive as "Translation". The one in the column "Translation" is imported as "Translation (2)".',
      'Two fields both arrive as "Note". The one in the column "Note" is imported as "Note (2)".',
    ]);
  });

  it('keeps the glosses beside a per-word column of their name, at each scope', () => {
    const at = (glossScope, scope) =>
      build('Extra', 'x\ty', { glossScope, customColumns: { Extra: { scope, name: 'Gloss' } } });
    const words = at('Word', 'Word').documents[0].words;
    expect(words.map((w) => w.fields)).toEqual([
      { Gloss: 'INDF', Extra: 'x' },
      { Gloss: 'hound', Extra: 'y' },
    ]);
    const morphemes = at('Morpheme', 'Morpheme').documents[0].words.flatMap((w) => w.morphemes);
    expect(morphemes.map((m) => m.fields)).toEqual([
      { Gloss: 'INDF', Extra: 'x' },
      { Gloss: 'hound', Extra: 'y' },
    ]);
    const both = at('Morpheme', 'Word');
    expect(both.documents[0].words[1].fields).toEqual({ Gloss: 'y' });
    expect(both.documents[0].words[1].morphemes[0].fields).toEqual({ Gloss: 'hound' });
    expect(both.warnings).toEqual([]);
  });

  it('keeps the values of two columns given one name', () => {
    for (const scope of ['Word', 'Orthography']) {
      const b = build('A,B', 'a1\ta2,b1\tb2', {
        glossScope: 'Morpheme',
        customColumns: { A: { scope, name: 'A' }, B: { scope, name: 'A' } },
      });
      expect(b.documents[0].words.map((w) => Object.values(w.fields))).toEqual([
        ['a1', 'b1'],
        ['a2', 'b2'],
      ]);
      if (scope === 'Orthography') expect(b.schema.orthographies).toEqual(['A', 'B']);
    }
  });

  it('does not adopt the placeholder name our own exporter had to write', () => {
    const languages = [
      {
        url: 'languages.csv',
        'dc:conformsTo': `${TERMS}LanguageTable`,
        tableSchema: { columns: [col('ID', 'id'), col('Name', 'name')] },
      },
    ];
    const files = { 'languages.csv': 'ID,Name\r\nspa,Unidentified object language\r\n' };
    const { languages: picked } = buildCldfDocuments(dataset(csv, COLUMNS, languages, files));
    expect(picked.object.name).toBe('');
  });
});

// tsezacp's shape: every line once with an English translation and once more,
// pointing back at it, with a Russian one.
describe('a dataset translated into several meta languages', () => {
  const columns = [
    col('ID', 'id'),
    col('Language_ID', 'languageReference'),
    col('Primary_Text', 'primaryText'),
    col('Analyzed_Word', 'analyzedWord', { separator: '\t' }),
    col('Gloss', 'gloss', { separator: '\t' }),
    col('Translated_Text', 'translatedText'),
    col('Meta_Language_ID', 'metaLanguageReference'),
    col('Example_ID', 'exampleReference'),
  ];
  const build = (russian, languageRows) => {
    const csv =
      'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text,Meta_Language_ID,Example_ID\r\n' +
      '1,ddo,a b,a\tb,x\ty,The a b.,eng,\r\n' +
      `1r,ddo,a b,,,По-русски.,${russian},1\r\n`;
    const languages = [
      {
        url: 'languages.csv',
        'dc:conformsTo': `${TERMS}LanguageTable`,
        tableSchema: {
          columns: [col('ID', 'id'), col('Name', 'name'), col('ISO639P3code', 'iso639P3code')],
        },
      },
    ];
    const files = { 'languages.csv': `ID,Name,ISO639P3code\r\n${languageRows}` };
    const ds = dataset(csv, columns, languages, files);
    return buildCldfDocuments(ds, deriveImportOptions(ds));
  };

  it('names each translation by its code and records the language', () => {
    const b = build('rus', 'ddo,Tsez,ddo\r\neng,English,eng\r\nrus,Russian,rus\r\n');
    expect(b.documents[0].sentences[0].fields).toMatchObject({
      'Translation (eng)': 'The a b.',
      'Translation (rus)': 'По-русски.',
    });
    expect(b.schema.fields.filter((f) => f.scope === 'Sentence')).toEqual([
      { name: 'Translation (eng)', scope: 'Sentence', lang: 'eng', sentenceRole: 'translation' },
      { name: 'Translation (rus)', scope: 'Sentence', lang: 'rus', sentenceRole: 'translation' },
    ]);
    expect(b.languages.meta.iso639P3).toBe('eng');
  });

  it('keeps the first translation of a line where another wants the same field, and says so', () => {
    const run = (rows) => {
      const ds = dataset(
        'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text,Meta_Language_ID,Example_ID\r\n' +
          rows,
        columns,
      );
      const b = buildCldfDocuments(ds);
      return [b.documents[0].sentences.map((s) => s.fields.Translation), b.warnings];
    };
    expect(
      run(
        '1,ddo,a b,a\tb,x\ty,The a b.,eng,\r\n' +
          '1l,ddo,a b,,,A b (literal).,eng,1\r\n' +
          '1s,ddo,a b,,,The a b.,eng,1\r\n',
      ),
    ).toEqual([
      ['The a b.'],
      [
        '1 alternative translation is not imported: the line already has a translation in the same field.',
      ],
    ]);
    // One in a stated language and one in none share the plain name.
    expect(run('1,ddo,a b,a\tb,x\ty,The a b.,,\r\n1r,ddo,a b,,,По-русски.,rus,1\r\n')[0]).toEqual([
      'The a b.',
    ]);
    // A line with no translation of its own takes the alternative.
    expect(run('1,ddo,a b,a\tb,x\ty,,,\r\n1r,ddo,a b,,,По-русски.,rus,1\r\n')).toEqual([
      ['По-русски.'],
      [],
    ]);
  });

  it('makes a line of a row whose reference leads to no line', () => {
    const ds = dataset(
      'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text,Meta_Language_ID,Example_ID\r\n' +
        '1,ddo,a b,a\tb,x\ty,The a b.,eng,\r\n' +
        '2,ddo,c d,,,The c d.,eng,99\r\n' +
        '3,ddo,e f,,,The e f.,eng,3\r\n' +
        '4,ddo,g h,,,The g h.,eng,2\r\n',
      columns,
    );
    const [doc] = buildCldfDocuments(ds).documents;
    expect(doc.body).toBe('a b\nc d\ne f\ng h');
  });

  it('keeps the name of a language with no code, and records none', () => {
    const b = build('russ1263', 'ddo,Tsez,ddo\r\neng,English,eng\r\nruss1263,Russian,\r\n');
    expect(b.schema.fields.filter((f) => f.scope === 'Sentence')).toEqual([
      { name: 'Translation (eng)', scope: 'Sentence', lang: 'eng', sentenceRole: 'translation' },
      { name: 'Translation (Russian)', scope: 'Sentence', sentenceRole: 'translation' },
    ]);
  });
});
