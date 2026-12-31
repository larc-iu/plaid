import { describe, it, expect } from 'vitest';
import { parseDelimited } from '../../ui/lib/delimited.js';
import {
  FORM,
  IGNORE,
  EXAMPLE,
  EXAMPLE_TRANSLATION,
  ENRICH_SKIP,
  CONFLICT_NEW,
  CONFLICT_OVERWRITE,
  AMBIGUOUS_NEW,
  detectDelimiter,
  parseTable,
  rankHeader,
  columnsAt,
  guessColumns,
  positionalMapping,
  rowsToEntries,
  planVocabImport as planVocabImportSaid,
  serializeImportReport,
  describeChange,
  targetedAnswer,
  TARGETED_POLICY,
  OVERRIDE_VALUES,
  CONFLICT_SKIP,
  ENRICH_FILL,
  AMBIGUOUS_SKIP,
  makeValueNormalizer,
  makeRefusal,
  normalizeMorphType,
  rejectedFields,
  countRejected,
} from './vocabBulk.js';
import { english } from '../../../test/english.js';

// What these give is read in English (test/english.js).
const planVocabImport = (...args) => english(planVocabImportSaid(...args));

const matchHeader = (...args) => rankHeader(...args)?.target ?? null;

const FIELDS = ['morphType', 'gloss', 'pos', 'definition'];
const humanize = (n) => ({ morphType: 'Morph Type', pos: 'POS' })[n] ?? n;

describe('detectDelimiter', () => {
  it('prefers a tab wherever one appears', () => {
    expect(detectDelimiter('a\tb,c\nd\te,f')).toBe('\t');
  });

  it('falls back to comma, then semicolon when semicolons dominate', () => {
    expect(detectDelimiter('a,b\nc,d')).toBe(',');
    expect(detectDelimiter('form;gloss;pos\nperro;dog, hound;N')).toBe(';');
  });

  it('treats separator-free text as a single tab-separated column', () => {
    expect(detectDelimiter('perro\ngato')).toBe('\t');
  });

  it('looks only outside quoted cells', () => {
    // A tab inside a quoted CSV cell does not make the file tab-separated.
    const csv = 'form,gloss\nka,"I\tme"\nnu,mother\n';
    expect(detectDelimiter(csv)).toBe(',');
    expect(parseTable(csv).rows.map((r) => r.cells)).toEqual([
      ['form', 'gloss'],
      ['ka', 'I\tme'],
      ['nu', 'mother'],
    ]);
    // Nor do commas inside quoted cells outvote the semicolons.
    expect(detectDelimiter('form;gloss\nka;"I, me, myself"\nnu;"mother, mum"\n')).toBe(';');
    // A quote mid-cell or one that never closes is a character like any other.
    expect(detectDelimiter('form\tgloss\nka\t5" nail\n')).toBe('\t');
    expect(detectDelimiter('"form\tgloss\nka\tI\n')).toBe('\t');
    // A quoted cell with a doubled quote and a tab, then a real tab.
    expect(detectDelimiter('"a ""b""\tc",d\n')).toBe(',');
    expect(detectDelimiter('"a ""b"""\td\n')).toBe('\t');
  });

  it("trusts a file's .csv or .tsv name", () => {
    // A .tsv is tab-separated whatever its cells hold.
    expect(detectDelimiter('form\nka, kb\n', 'words.tsv')).toBe('\t');
    expect(detectDelimiter('form\tgloss\n"ka;kb"\tI\n', 'WORDS.TSV')).toBe('\t');
    // A .csv is never tab-separated, even with a stray tab outside quotes, and
    // may still use semicolons.
    expect(detectDelimiter('form,gloss\nka,I\tme\n', 'words.csv')).toBe(',');
    expect(detectDelimiter('form;gloss\nka;dog, hound\n', 'words.csv')).toBe(';');
    expect(detectDelimiter('form\nka\n', 'words.csv')).toBe(',');
    // Another name reads the text, as a paste does.
    expect(detectDelimiter('form\tgloss\nka\tI\n', 'words.txt')).toBe('\t');
    expect(parseTable('form,gloss\nka,I\tme\n', 'words.csv').rows[1].cells).toEqual([
      'ka',
      'I\tme',
    ]);
  });

  // tabular-r5#2: the marks inside the glosses outnumbered the real separator.
  it('takes the separator that is on more of the lines', () => {
    const list = 'form,gloss\nkai,eat; consume; devour\nmoe,sleep; lie down; rest\n';
    expect(detectDelimiter(list, 'words.csv')).toBe(',');
    expect(parseTable(list).rows.map((r) => r.cells)).toEqual([
      ['form', 'gloss'],
      ['kai', 'eat; consume; devour'],
      ['moe', 'sleep; lie down; rest'],
    ]);
    expect(detectDelimiter('\nform;gloss\nkai;manger, consommer, avaler\n')).toBe(';');
    expect(detectDelimiter('"form","gloss"\n"kai","eat"; x; y\n')).toBe(',');
    expect(detectDelimiter('kai,eat; consume\nmoe,sleep\nka,I\n')).toBe(',');
    expect(detectDelimiter('Words\nform;gloss\nkai;eat\n')).toBe(';');
    // A title line, and a header that holds both.
    expect(detectDelimiter('Lexique kukama, 2024\nforme;glose\nkai;manger\n')).toBe(';');
    expect(detectDelimiter('Words; a list\nform,gloss\nkai,eat; dine; sup\nmoe,sleep\n')).toBe(',');
    expect(detectDelimiter('form;notes, sources\nkai;a, b, c, d\nmoe;e\n')).toBe(';');
    // Quoted cells count for nothing, line breaks in them included.
    expect(detectDelimiter('form,gloss\nkai,"eat;\nconsume;\ndevour;"\n')).toBe(',');
    // On as many lines, the one there are more of.
    expect(detectDelimiter('kai;eat, devour, dine\n')).toBe(',');
  });
});

describe('parseDelimited', () => {
  it('splits cells and numbers lines from 1', () => {
    expect(parseDelimited('a\tb\nc\td\n', '\t')).toEqual([
      { cells: ['a', 'b'], line: 1 },
      { cells: ['c', 'd'], line: 2 },
    ]);
  });

  it('handles CRLF and a missing trailing newline', () => {
    expect(parseDelimited('a\tb\r\nc\td', '\t').map((r) => r.cells)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('drops all-blank rows but keeps the line numbers of what follows', () => {
    expect(parseDelimited('a\n\n\nb\n', '\t')).toEqual([
      { cells: ['a'], line: 1 },
      { cells: ['b'], line: 4 },
    ]);
  });

  it('reads RFC4180 quoting, including embedded delimiters and newlines', () => {
    const rows = parseDelimited('form,gloss\nperro,"dog, hound"\ngato,"a ""cat"""\n', ',');
    expect(rows.map((r) => r.cells)).toEqual([
      ['form', 'gloss'],
      ['perro', 'dog, hound'],
      ['gato', 'a "cat"'],
    ]);
  });

  it('does not treat a quote inside a cell as an opening quote', () => {
    expect(parseDelimited('ka"m\tgloss', '\t')[0].cells).toEqual(['ka"m', 'gloss']);
  });

  it('strips a UTF-8 BOM', () => {
    expect(parseDelimited('\uFEFFForm\tGloss', '\t')[0].cells).toEqual(['Form', 'Gloss']);
  });
});

describe('column guessing', () => {
  it('recognizes a header row and maps by name', () => {
    const { rows } = parseTable('Form\tGloss\tPOS\nperro\tdog\tN\n');
    expect(guessColumns(rows, FIELDS, humanize)).toEqual({
      skip: 0,
      hasHeader: true,
      subHeader: false,
      mapping: [FORM, 'gloss', 'pos'],
    });
  });

  it('maps common external spellings onto our fields', () => {
    expect(matchHeader('Headword', FIELDS, humanize)).toBe(FORM);
    expect(matchHeader('Part of Speech', FIELDS, humanize)).toBe('pos');
    expect(matchHeader('Meaning', FIELDS, humanize)).toBe('gloss');
    expect(matchHeader('Morpheme Type', FIELDS, humanize)).toBe('morphType');
    expect(matchHeader('Semantic Domain', FIELDS, humanize)).toBe(null);
  });

  it('ignores the export-only Uses column so our own export round-trips', () => {
    const { rows } = parseTable('Form\tGloss\tUses\nperro\tdog\t3\n');
    expect(guessColumns(rows, FIELDS, humanize).mapping).toEqual([FORM, 'gloss', IGNORE]);
  });

  it('treats a data first row as data and falls back to column order', () => {
    const { rows } = parseTable('perro\tdog\nchat\tcat\n');
    expect(guessColumns(rows, ['gloss', 'pos'], humanize)).toEqual({
      skip: 0,
      hasHeader: false,
      subHeader: false,
      mapping: [FORM, 'gloss'],
    });
  });

  it('finds a header below a title and a second header line, and skips what is above it', () => {
    const { rows } = parseTable(
      'Column1\tColumn2\tColumn3\nWord list, 2026\t\t\nform\tgloss\tpos\nperro\tdog\tN\n',
    );
    expect(guessColumns(rows, FIELDS, humanize)).toEqual({
      skip: 2,
      hasHeader: true,
      subHeader: false,
      mapping: [FORM, 'gloss', 'pos'],
    });
    const [entry] = rowsToEntries(rows, [FORM, 'gloss', 'pos'], { skip: 2, hasHeader: true });
    expect(entry).toMatchObject({ form: 'perro', values: { gloss: 'dog', pos: 'N' } });
  });

  it('reads the columns again from another first row', () => {
    const { rows } = parseTable('notes\t\nForm\tGloss\nperro\tdog\n');
    expect(columnsAt(rows, 1, FIELDS, humanize)).toEqual({
      hasHeader: true,
      subHeader: false,
      mapping: [FORM, 'gloss'],
    });
  });

  it('leaves out a column that is empty in every row', () => {
    const { rows } = parseTable('Form\tGloss\tPOS\nperro\tdog\t\nchat\tcat\t\n');
    expect(guessColumns(rows, FIELDS, humanize).mapping).toEqual([FORM, 'gloss', IGNORE]);
  });

  it('matches a plural, and a name that contains a field or is contained in one, when only one field fits', () => {
    const fields = ['gloss', 'source', 'phoneticTranscription'];
    const label = (f) => (f === 'phoneticTranscription' ? 'Phonetic Transcription' : f);
    expect(matchHeader('sources', fields, label)).toBe('source');
    expect(matchHeader('English gloss', fields, label)).toBe('gloss');
    expect(matchHeader('en_gloss', fields, label)).toBe('gloss');
    expect(matchHeader('Phonetic transcription (IPA)', fields, label)).toBe(
      'phoneticTranscription',
    );
    // A header is never read as a longer field it is only part of: a Morph
    // column holds morphs, not morph types.
    expect(matchHeader('phonetic', fields, label)).toBe(null);
    expect(matchHeader('Morph', ['morphType'], () => 'Morph Type')).toBe(null);
    // Whole words only.
    expect(matchHeader('Glossary', fields, label)).toBe(null);
    // An alias is a whole header, never a part of one.
    expect(matchHeader('Example sentence in English', fields, label)).toBe(null);
    // Short names are never matched by containment.
    expect(matchHeader('position', ['pos'], (f) => f)).toBe(null);
    // Two fields fit, so neither is guessed.
    expect(matchHeader('gloss notes', ['gloss', 'glossNotes2', 'notes'], (f) => f)).toBe(null);
  });

  // H10-SCRIPTS-4: BİLGİ and ΛΟΓΟΣ were left out though the vocabulary has
  // "bilgi" and "Λόγος", and a short field name in a script without capitals
  // was never found inside a longer header.
  it('reads a header in Turkish or Greek capitals as the field it spells', () => {
    const fields = ['bilgi', 'Λόγος', 'ılık', 'Straße', 'σοφός'];
    const same = (f) => f;
    expect(matchHeader('BİLGİ', fields, same)).toBe('bilgi');
    expect(matchHeader('ΛΟΓΟΣ', fields, same)).toBe('Λόγος');
    expect(matchHeader('λόγος', fields, same)).toBe('Λόγος');
    expect(matchHeader('ILIK', fields, same)).toBe('ılık');
    expect(matchHeader('STRASSE', fields, same)).toBe('Straße');
    expect(matchHeader('ΣΟΦΟΣ', fields, same)).toBe('σοφός');
    const { rows } = parseTable('FORM\tGLOSS\tBİLGİ\tΛΟΓΟΣ\nev\thouse\tx\ty\n');
    expect(guessColumns(rows, ['gloss', 'bilgi', 'Λόγος'], humanize).mapping).toEqual([
      FORM,
      'gloss',
      'bilgi',
      'Λόγος',
    ]);
  });

  it('keeps the marks that tell words apart outside Greek', () => {
    expect(matchHeader('कल', ['कुल'], (f) => f)).toBe(null);
    expect(matchHeader('categoria', ['categoría'], (f) => f)).toBe(null);
    expect(matchHeader('categori\u0301a', ['categoría'], (f) => f)).toBe('categoría');
  });

  it('finds a short name in a script without capitals inside a longer header', () => {
    expect(matchHeader('词义（英文）', ['词义'], (f) => f)).toBe('词义');
    expect(matchHeader('अर्थ (हिंदी)', ['अर्थ'], (f) => f)).toBe('अर्थ');
    expect(matchHeader('معنى (عربي)', ['معنى'], (f) => f)).toBe('معنى');
    // One ideograph, two Arabic letters and four Latin ones are still too few.
    expect(matchHeader('义 英文', ['义'], (f) => f)).toBe(null);
    expect(matchHeader('في المعجم', ['في'], (f) => f)).toBe(null);
    expect(matchHeader('noun type', ['type'], (f) => f)).toBe(null);
  });

  it('leaves a repeated field on its first column only', () => {
    const { rows } = parseTable('Form\tGloss\tgloss\nx\ta\tb\n');
    expect(guessColumns(rows, FIELDS, humanize).mapping).toEqual([FORM, 'gloss', IGNORE]);
  });

  it('pads the positional mapping with Ignore past the last field', () => {
    expect(positionalMapping(4, ['gloss'])).toEqual([FORM, 'gloss', IGNORE, IGNORE]);
  });

  it('reads a list of forms and glosses with no header as that, not as morph types (H-VOCAB-3)', () => {
    const { rows } = parseTable('ana\tmother\nbo\thouse\nda\troot\n');
    expect(guessColumns(rows, ['morphType', 'gloss', 'pos'], humanize).mapping).toEqual([
      FORM,
      'gloss',
    ]);
  });
});

describe('rowsToEntries', () => {
  const { rows } = parseTable('Form\tGloss\tPOS\nperro\tdog\tN\n gato \t\tN\n');

  it('applies the mapping, trims, and drops blank values', () => {
    const entries = rowsToEntries(rows, [FORM, 'gloss', 'pos'], { hasHeader: true });
    expect(entries).toEqual([
      { line: 2, form: 'perro', values: { gloss: 'dog', pos: 'N' }, rejected: [] },
      { line: 3, form: 'gato', values: { pos: 'N' }, rejected: [] },
    ]);
  });

  it('reports values the normalizer rejects instead of storing them', () => {
    const normalizeValue = (field, raw) => (field === 'pos' && raw === 'N' ? '' : raw);
    const entries = rowsToEntries(rows, [FORM, 'gloss', 'pos'], {
      hasHeader: true,
      normalizeValue,
    });
    expect(entries[0].values).toEqual({ gloss: 'dog' });
    expect(entries[0].rejected).toEqual([{ field: 'pos', value: 'N' }]);
  });

  it('keeps the first row when it is not a header', () => {
    expect(rowsToEntries(rows, [FORM], { hasHeader: false })).toHaveLength(3);
  });

  it('stores an entry form without its markers, and markers set the type only where none was given (R27, R38)', () => {
    const marked = parseTable(
      'Form\tType\tGloss\n-s\tsuffix\tPL\nka-\t\tSBJ\n-ta\tstem\tX\nperro\t\tdog\n',
    ).rows;
    const entries = rowsToEntries(marked, [FORM, 'morphType', 'gloss'], {
      hasHeader: true,
      normalizeValue: makeValueNormalizer(),
    });
    expect(entries.map((e) => [e.form, e.values.morphType ?? null])).toEqual([
      ['s', 'suffix'],
      ['ka', 'prefix'],
      ['ta', 'stem'],
      ['perro', null],
    ]);
  });
});

// --- merge planning --------------------------------------------------------

const entry = (line, form, values = {}) => ({ line, form, values, rejected: [] });
const plan = (entries, existingItems, opts = {}) =>
  planVocabImport({ entries, existingItems, fieldNames: FIELDS, ...opts });

describe('planVocabImport', () => {
  const existing = [
    { id: 'i1', form: 'perro', metadata: { gloss: 'dog' } },
    { id: 'i2', form: 'gato', metadata: { gloss: 'cat', pos: 'N' } },
  ];

  it('creates entries whose form is not present', () => {
    const p = plan([entry(1, 'lobo', { gloss: 'wolf' })], existing);
    expect(p.counts.new).toBe(1);
    expect(p.creates).toEqual([{ form: 'lobo', metadata: { gloss: 'wolf' } }]);
    expect(p.updates).toEqual([]);
  });

  it('skips a row an existing entry already covers', () => {
    const p = plan([entry(1, 'gato', { gloss: 'cat' })], existing);
    expect(p.counts.identical).toBe(1);
    expect(p.creates).toEqual([]);
    expect(p.decisions[0]).toMatchObject({ action: 'skip', targetId: 'i2' });
  });

  it('treats a bare repeated form as already present, not a new homonym', () => {
    const p = plan([entry(1, 'perro')], existing);
    expect(p.counts.identical).toBe(1);
    expect(p.creates).toEqual([]);
  });

  it('fills in only the blanks of a compatible entry', () => {
    const p = plan([entry(1, 'perro', { gloss: 'dog', pos: 'N', definition: 'a dog' })], existing);
    expect(p.counts.enrich).toBe(1);
    expect(p.updates).toEqual([{ id: 'i1', patch: { pos: 'N', definition: 'a dog' } }]);
  });

  it('leaves the entry alone when enrichment is turned off', () => {
    const p = plan([entry(1, 'perro', { pos: 'N' })], existing, {
      strategies: { enrich: ENRICH_SKIP },
    });
    expect(p.counts.enrich).toBe(1);
    expect(p.updates).toEqual([]);
    expect(p.decisions[0].action).toBe('skip');
  });

  it('merges several rows touching one entry into a single patch', () => {
    const p = plan(
      [entry(1, 'perro', { pos: 'N' }), entry(2, 'perro', { definition: 'a dog' })],
      existing,
    );
    expect(p.updates).toEqual([{ id: 'i1', patch: { pos: 'N', definition: 'a dog' } }]);
  });

  it('never overwrites a value that disagrees', () => {
    const p = plan([entry(1, 'gato', { gloss: 'wildcat' })], existing);
    expect(p.counts.conflict).toBe(1);
    expect(p.updates).toEqual([]);
    expect(p.creates).toEqual([]);
    expect(p.decisions[0].detail).toContain('gloss');
  });

  it('can add a disagreeing row as a separate sense', () => {
    const p = plan([entry(1, 'gato', { gloss: 'wildcat' })], existing, {
      strategies: { conflict: CONFLICT_NEW },
    });
    expect(p.creates).toEqual([{ form: 'gato', metadata: { gloss: 'wildcat' } }]);
  });

  it('can overwrite a disagreeing value when there is exactly one target', () => {
    const p = plan([entry(1, 'gato', { gloss: 'wildcat', definition: 'felis' })], existing, {
      strategies: { conflict: CONFLICT_OVERWRITE },
    });
    expect(p.updates).toEqual([{ id: 'i2', patch: { gloss: 'wildcat', definition: 'felis' } }]);
  });

  it('replaces onto an entry this same import is adding, rather than doing nothing', () => {
    // The only 'yalu' is the one line 1 creates, so there is no id to patch.
    // The answer still has to land somewhere.
    const p = plan(
      [entry(1, 'yalu', { gloss: 'fire' }), entry(2, 'yalu', { gloss: 'firewood' })],
      [],
      { overrides: { 2: CONFLICT_OVERWRITE } },
    );
    expect(p.creates).toEqual([{ form: 'yalu', metadata: { gloss: 'firewood' } }]);
    expect(p.updates).toEqual([]);
    expect(p.decisions[1]).toMatchObject({ action: 'update' });
    expect(p.decisions[1].detail).toContain('replaces gloss');
  });

  it('says why a replace could not apply instead of looking like a no-op', () => {
    const homonyms = [
      { id: 'a', form: 'kap', metadata: { gloss: 'hand' } },
      { id: 'b', form: 'kap', metadata: { gloss: 'head' } },
    ];
    const p = plan([entry(1, 'kap', { gloss: 'foot' })], homonyms, {
      strategies: { conflict: CONFLICT_OVERWRITE },
    });
    expect(p.decisions[0].action).toBe('skip');
    expect(p.decisions[0].detail).toContain('nothing single to replace');
  });

  it('refuses to overwrite when homonyms make the target ambiguous', () => {
    const homonyms = [
      { id: 'a', form: 'kap', metadata: { gloss: 'hand' } },
      { id: 'b', form: 'kap', metadata: { gloss: 'head' } },
    ];
    const p = plan([entry(1, 'kap', { gloss: 'foot' })], homonyms, {
      strategies: { conflict: CONFLICT_OVERWRITE },
    });
    expect(p.updates).toEqual([]);
    expect(p.decisions[0]).toMatchObject({ action: 'skip', kind: 'conflict' });
  });

  it('flags a row that could enrich several homonyms as ambiguous', () => {
    const homonyms = [
      { id: 'a', form: 'kap', metadata: { gloss: 'hand' } },
      { id: 'b', form: 'kap', metadata: { gloss: 'head' } },
    ];
    const p = plan([entry(1, 'kap', { pos: 'N' })], homonyms);
    expect(p.counts.ambiguous).toBe(1);
    expect(p.updates).toEqual([]);
    const added = plan([entry(1, 'kap', { pos: 'N' })], homonyms, {
      strategies: { ambiguous: AMBIGUOUS_NEW },
    });
    expect(added.creates).toEqual([{ form: 'kap', metadata: { pos: 'N' } }]);
  });

  it('picks the compatible homonym and leaves the disagreeing one alone', () => {
    const homonyms = [
      { id: 'a', form: 'kap', metadata: { gloss: 'hand' } },
      { id: 'b', form: 'kap', metadata: { gloss: 'head' } },
    ];
    const p = plan([entry(1, 'kap', { gloss: 'head', pos: 'N' })], homonyms);
    expect(p.updates).toEqual([{ id: 'b', patch: { pos: 'N' } }]);
  });

  it('does not create the same form twice from one file', () => {
    const p = plan([entry(1, 'lobo', { gloss: 'wolf' }), entry(2, 'lobo', { gloss: 'wolf' })], []);
    expect(p.creates).toHaveLength(1);
    expect(p.counts.identical).toBe(1);
  });

  it('folds a later row into the create it enriches rather than writing twice', () => {
    const p = plan([entry(1, 'lobo', { gloss: 'wolf' }), entry(2, 'lobo', { pos: 'N' })], []);
    expect(p.creates).toEqual([{ form: 'lobo', metadata: { gloss: 'wolf', pos: 'N' } }]);
    expect(p.updates).toEqual([]);
    expect(p.decisions[1].action).toBe('update');
  });

  it('keeps a second sense in the same file distinct from the first', () => {
    const p = plan([entry(1, 'kap', { gloss: 'hand' }), entry(2, 'kap', { gloss: 'head' })], [], {
      strategies: { conflict: CONFLICT_NEW },
    });
    expect(p.creates).toEqual([
      { form: 'kap', metadata: { gloss: 'hand' } },
      { form: 'kap', metadata: { gloss: 'head' } },
    ]);
  });

  it('matches forms across NFC/NFD spellings of the same diacritics', () => {
    const decomposed = 'nan\u0303a'; // n + combining tilde
    const composed = 'na\u00f1a'; // precomposed ñ
    const p = plan(
      [entry(1, decomposed, { pos: 'N' })],
      [{ id: 'x', form: composed, metadata: { gloss: 'thing' } }],
    );
    expect(p.counts.enrich).toBe(1);
    expect(p.updates).toEqual([{ id: 'x', patch: { pos: 'N' } }]);
  });

  it('is case-sensitive by default and case-insensitive on request', () => {
    const items = [{ id: 'x', form: 'Perro', metadata: { gloss: 'dog' } }];
    expect(plan([entry(1, 'perro', { gloss: 'dog' })], items).counts.new).toBe(1);
    expect(
      plan([entry(1, 'perro', { gloss: 'dog' })], items, { caseInsensitive: true }).counts
        .identical,
    ).toBe(1);
  });

  it('stores the form as typed rather than imposing NFC', () => {
    const decomposed = 'nan\u0303a';
    const p = plan([entry(1, ` ${decomposed} `)], []);
    expect(p.creates[0].form).toBe(decomposed);
  });

  it('counts and skips rows with no form', () => {
    const p = plan([entry(1, '', { gloss: 'orphan' }), entry(2, 'lobo')], []);
    expect(p.counts.blank).toBe(1);
    expect(p.creates).toEqual([{ form: 'lobo', metadata: {} }]);
  });
});

describe('decision detail for review', () => {
  const existing = [
    { id: 'i1', form: 'perro', metadata: { gloss: 'dog' } },
    { id: 'i2', form: 'gato', metadata: { gloss: 'cat', pos: 'N' } },
  ];

  it('reports an addition with an empty from side', () => {
    const p = plan([entry(1, 'perro', { pos: 'N' })], existing);
    expect(p.decisions[0].changes).toEqual([{ field: 'pos', from: '', to: 'N' }]);
    expect(describeChange(p.decisions[0].changes[0])).toBe('pos: N');
  });

  it('reports a disagreement with both sides, so a reviewer can judge it', () => {
    const p = plan([entry(1, 'gato', { gloss: 'wildcat', definition: 'felis' })], existing);
    expect(p.decisions[0]).toMatchObject({ kind: 'conflict', targetId: 'i2', targetForm: 'gato' });
    expect(p.decisions[0].changes).toEqual([
      { field: 'gloss', from: 'cat', to: 'wildcat' },
      { field: 'definition', from: '', to: 'felis' },
    ]);
    expect(p.decisions[0].changes.map(describeChange)).toEqual([
      'gloss: cat > wildcat',
      'definition: felis',
    ]);
  });

  it('gives a new row its values as additions and no target', () => {
    const p = plan([entry(1, 'lobo', { gloss: 'wolf' })], existing);
    expect(p.decisions[0]).toMatchObject({ kind: 'new', targetId: null, candidates: 0 });
    expect(p.decisions[0].changes).toEqual([{ field: 'gloss', from: '', to: 'wolf' }]);
  });

  it('counts the candidates sharing the form', () => {
    const homonyms = [
      { id: 'a', form: 'kap', metadata: { gloss: 'hand' } },
      { id: 'b', form: 'kap', metadata: { gloss: 'head' } },
    ];
    const p = plan([entry(1, 'kap', { pos: 'N' })], homonyms);
    expect(p.decisions[0]).toMatchObject({ kind: 'ambiguous', candidates: 2 });
  });

  it('names the matched entry even when case-insensitive matching found it', () => {
    const p = plan(
      [entry(1, 'perro', { pos: 'N' })],
      [{ id: 'x', form: 'Perro', metadata: { gloss: 'dog' } }],
      { caseInsensitive: true },
    );
    expect(p.decisions[0].targetForm).toBe('Perro');
  });

  it('reports nothing to change for an identical row', () => {
    const p = plan([entry(1, 'gato', { gloss: 'cat' })], existing);
    expect(p.decisions[0].changes).toEqual([]);
  });
});

describe('matched entries on a decision', () => {
  const sameForm = [
    { id: 'a', form: 'kan', metadata: { gloss: 'house', pos: 'N' } },
    { id: 'b', form: 'kan', metadata: { gloss: 'mouth', pos: 'N' } },
  ];

  it('carries every entry sharing the form, so a reviewer can see them', () => {
    const p = plan([entry(1, 'kan', { definition: 'an opening' })], sameForm);
    expect(p.decisions[0].kind).toBe('ambiguous');
    // Entries spelled alike are numbered, which is what tells them apart here.
    expect(p.decisions[0].matches).toEqual([
      {
        form: 'kan',
        number: '1',
        values: { gloss: 'house', pos: 'N' },
        pending: false,
        target: false,
        canTarget: true,
      },
      {
        form: 'kan',
        number: '2',
        values: { gloss: 'mouth', pos: 'N' },
        pending: false,
        target: false,
        canTarget: true,
      },
    ]);
  });

  it('only offers a target the row does not contradict', () => {
    // An enrich row with one compatible candidate used to report every match
    // as targetable, and then ignore whichever the reviewer picked.
    const two = [
      { id: 'h', form: 'kan', metadata: { gloss: 'to eat' } },
      { id: 'other', form: 'kan', metadata: { gloss: 'a can' } },
    ];
    const p = plan([entry(1, 'kan', { gloss: 'to eat', pos: 'V' })], two);
    expect(p.decisions[0].kind).toBe('enrich');
    expect(p.decisions[0].matches.map((m) => m.canTarget)).toEqual([true, false]);
    // Naming the one it contradicts writes nothing. A pick can go stale (the
    // reviewer chose, then changed the mapping), and quietly redirecting the
    // row to a different entry is worse than writing to none.
    const forced = plan([entry(1, 'kan', { gloss: 'to eat', pos: 'V' })], two, {
      overrides: { 1: targetedAnswer(TARGETED_POLICY.enrich, 1) },
    });
    expect(forced.updates).toEqual([]);
    expect(forced.decisions[0]).toMatchObject({
      action: 'skip',
      detail: 'the entry chosen disagrees with this row',
    });
  });

  it('lets a row name the ENTRY when a dictionary spreads a form over senses', () => {
    // A headword and its senses share a form, so all three answer to the row.
    // The row means the entry, as a bare form does everywhere else, and the
    // senses stay on the comparison with their numbers.
    const dict = [
      { id: 'h', form: 'kwatha', metadata: { pos: 'V' } },
      { id: 's1', form: 'kwatha', metadata: { gloss: 'boil', parent: 'h', senseOrder: 1 } },
      { id: 's2', form: 'kwatha', metadata: { gloss: 'ferment', parent: 'h', senseOrder: 2 } },
    ];
    const p = plan([entry(1, 'kwatha', { definition: 'to apply heat' })], dict);
    expect(p.decisions[0]).toMatchObject({ kind: 'enrich', targetId: 'h', action: 'update' });
    expect(p.updates).toEqual([{ id: 'h', patch: { definition: 'to apply heat' } }]);
    expect(p.decisions[0].matches.map((m) => [m.number, m.target])).toEqual([
      ['1', true],
      ['1.1', false],
      ['1.2', false],
    ]);
    // A reviewer who means one of the senses says which, and gets it.
    const onSense = plan([entry(1, 'kwatha', { definition: 'to apply heat' })], dict, {
      overrides: { 1: targetedAnswer(TARGETED_POLICY.enrich, 2) },
    });
    expect(onSense.decisions[0]).toMatchObject({ kind: 'enrich', targetId: 's2' });
    expect(onSense.updates).toEqual([{ id: 's2', patch: { definition: 'to apply heat' } }]);
    // Two HEADWORDS sharing a form is a real question, and stays one.
    const two = [
      { id: 'a', form: 'kan', metadata: {} },
      { id: 'b', form: 'kan', metadata: {} },
    ];
    expect(plan([entry(1, 'kan', { gloss: 'house' })], two).decisions[0].kind).toBe('ambiguous');
  });

  // REV-W2B-OPENS L3: an entry whose parent is gone, or whose parent chain
  // loops, is a headword, as the sense tree reads it.
  it('reads an entry whose parent is gone or loops as a headword', () => {
    const orphan = [
      { id: 'a', form: 'kan', metadata: {} },
      { id: 'b', form: 'kan', metadata: { parent: 'gone' } },
    ];
    expect(plan([entry(1, 'kan', { gloss: 'house' })], orphan).decisions[0].kind).toBe('ambiguous');
    const loop = [
      { id: 'a', form: 'kan', metadata: {} },
      { id: 'b', form: 'kan', metadata: { parent: 'c' } },
      { id: 'c', form: 'kun', metadata: { parent: 'b' } },
    ];
    expect(plan([entry(1, 'kan', { gloss: 'house' })], loop).decisions[0].kind).toBe('ambiguous');
  });

  // A headword that contradicts the row is a disagreement even when a blank
  // sense under it could take the row: the row names the entry, and an
  // enrichment of the sense would be a write nothing on the comparison lets
  // the reviewer redirect.
  it('treats a row the headword contradicts as a conflict, not a fill of its sense', () => {
    const dict = [
      { id: 'h', form: 'dog', metadata: { gloss: 'canine' } },
      { id: 's1', form: 'dog', metadata: { parent: 'h', senseOrder: 1 } },
    ];
    const p = plan([entry(1, 'dog', { gloss: 'perro' })], dict);
    expect(p.decisions[0]).toMatchObject({ kind: 'conflict', targetId: 'h', action: 'skip' });
    expect(p.updates).toEqual([]);
  });

  it('marks which entry an enrichment would change', () => {
    const p = plan([entry(1, 'kan', { gloss: 'mouth', definition: 'an opening' })], sameForm);
    expect(p.decisions[0].matches.map((m) => m.target)).toEqual([false, true]);
  });

  it('flags a match this same import is creating', () => {
    const p = plan([entry(1, 'yalu', { gloss: 'fire' }), entry(2, 'yalu', { gloss: 'wood' })], []);
    expect(p.decisions[1]).toMatchObject({ kind: 'conflict' });
    expect(p.decisions[1].matches).toEqual([
      {
        form: 'yalu',
        number: '',
        values: { gloss: 'fire' },
        pending: true,
        target: true,
        canTarget: true,
      },
    ]);
  });

  it('freezes match values before later rows fill them in', () => {
    const items = [{ id: 'a', form: 'tuk', metadata: { gloss: 'see' } }];
    const p = plan(
      [entry(1, 'tuk', { pos: 'V' }), entry(2, 'tuk', { definition: 'to see' })],
      items,
    );
    // The first row's snapshot must not show the pos it is itself adding.
    expect(p.decisions[0].matches[0].values).toEqual({ gloss: 'see' });
    expect(p.decisions[1].matches[0].values).toEqual({ gloss: 'see', pos: 'V' });
  });

  it('carries the row own values for display', () => {
    const p = plan([entry(1, 'kan', { definition: 'an opening' })], sameForm);
    expect(p.decisions[0].values).toEqual({ definition: 'an opening' });
  });
});

describe('naming which entry an answer targets', () => {
  const homonyms = [
    { id: 'k1', form: 'kan', metadata: { gloss: 'house', pos: 'N' } },
    { id: 'k2', form: 'kan', metadata: { gloss: 'mouth', pos: 'N' } },
  ];

  it('expands the entry the answer names, out of several sharing the form', () => {
    const row = [entry(1, 'kan', { definition: 'an opening' })];
    expect(plan(row, homonyms).counts.ambiguous).toBe(1);
    expect(plan(row, homonyms, { overrides: { 1: targetedAnswer('fill', 1) } }).updates).toEqual([
      { id: 'k2', patch: { definition: 'an opening' } },
    ]);
    expect(plan(row, homonyms, { overrides: { 1: targetedAnswer('fill', 0) } }).updates).toEqual([
      { id: 'k1', patch: { definition: 'an opening' } },
    ]);
  });

  it('replaces the entry the answer names, out of several sharing the form', () => {
    const p = plan([entry(1, 'kan', { gloss: 'foot' })], homonyms, {
      overrides: { 1: targetedAnswer('overwrite', 1) },
    });
    expect(p.updates).toEqual([{ id: 'k2', patch: { gloss: 'foot' } }]);
    expect(p.decisions[0]).toMatchObject({ kind: 'conflict', action: 'update' });
  });

  it('marks the named entry so the comparison can point at it', () => {
    const p = plan([entry(1, 'kan', { definition: 'an opening' })], homonyms, {
      overrides: { 1: targetedAnswer('fill', 1) },
    });
    expect(p.decisions[0].matches.map((m) => m.target)).toEqual([false, true]);
  });

  it('will not offer an entry the row contradicts as a target', () => {
    const three = [
      { id: 'a', form: 'kan', metadata: { pos: 'N' } },
      { id: 'b', form: 'kan', metadata: { pos: 'N' } },
      { id: 'c', form: 'kan', metadata: { gloss: 'hand', pos: 'N' } },
    ];
    // The row fits the first two, which have no gloss, and contradicts the
    // third, so only the first two can receive it.
    const p = plan([entry(1, 'kan', { gloss: 'foot' })], three);
    expect(p.decisions[0].kind).toBe('ambiguous');
    expect(p.decisions[0].matches.map((m) => m.canTarget)).toEqual([true, true, false]);
    expect(
      plan([entry(1, 'kan', { gloss: 'foot' })], three, {
        overrides: { 1: targetedAnswer('fill', 2) },
      }).updates,
    ).toEqual([]);
  });

  it('ignores a target that is out of range', () => {
    const p = plan([entry(1, 'kan', { definition: 'an opening' })], homonyms, {
      overrides: { 1: targetedAnswer('fill', 9) },
    });
    expect(p.updates).toEqual([]);
    expect(p.decisions[0].action).toBe('skip');
  });

  it('ignores a target naming a policy the classification does not take', () => {
    const p = plan([entry(1, 'kan', { definition: 'an opening' })], homonyms, {
      overrides: { 1: targetedAnswer('overwrite', 1) },
    });
    expect(p.updates).toEqual([]);
  });
});

describe('per-row overrides', () => {
  const existing = [{ id: 'i2', form: 'gato', metadata: { gloss: 'cat', pos: 'N' } }];
  const rows = [entry(1, 'gato', { gloss: 'wildcat' }), entry(2, 'gato', { gloss: 'stray' })];

  it('lets one conflicting row be added while its bucket stays on skip', () => {
    const p = plan(rows, existing, { overrides: { 1: 'new' } });
    expect(p.creates).toEqual([{ form: 'gato', metadata: { gloss: 'wildcat' } }]);
    expect(p.decisions[0].action).toBe('create');
    expect(p.decisions[1].action).toBe('skip');
  });

  it('lets one row be skipped while its bucket adds the rest', () => {
    const p = plan(rows, existing, {
      strategies: { conflict: 'new' },
      overrides: { 2: CONFLICT_SKIP },
    });
    expect(p.creates).toEqual([{ form: 'gato', metadata: { gloss: 'wildcat' } }]);
    expect(p.decisions[1].action).toBe('skip');
  });

  it('overrides one enrichment without touching the others', () => {
    const items = [
      { id: 'a', form: 'perro', metadata: { gloss: 'dog' } },
      { id: 'b', form: 'lobo', metadata: { gloss: 'wolf' } },
    ];
    const p = plan([entry(1, 'perro', { pos: 'N' }), entry(2, 'lobo', { pos: 'N' })], items, {
      overrides: { 1: 'skip' },
    });
    expect(p.updates).toEqual([{ id: 'b', patch: { pos: 'N' } }]);
  });

  it('ignores an override that is meaningless for how the row classified', () => {
    // 'overwrite' is a conflict answer; this row came out as an enrichment.
    const p = plan(
      [entry(1, 'perro', { pos: 'N' })],
      [{ id: 'a', form: 'perro', metadata: { gloss: 'dog' } }],
      { overrides: { 1: 'overwrite' } },
    );
    expect(p.updates).toEqual([{ id: 'a', patch: { pos: 'N' } }]);
  });

  it('exposes the valid answers per classification', () => {
    expect(OVERRIDE_VALUES.enrich).toContain(ENRICH_FILL);
    expect(OVERRIDE_VALUES.ambiguous).toEqual([AMBIGUOUS_SKIP, 'new']);
    expect(OVERRIDE_VALUES.new).toBeUndefined();
  });
});

describe('serializeImportReport', () => {
  it('emits one line per decision with its outcome', () => {
    const p = plan(
      [entry(1, 'lobo', { gloss: 'wolf' }), entry(2, 'perro', { pos: 'N' })],
      [{ id: 'i1', form: 'perro', metadata: { gloss: 'dog' } }],
    );
    expect(serializeImportReport(p.decisions).split('\n')).toEqual([
      'Line\tForm\tOutcome\tWhy\tValues',
      '1\tlobo\tAdded\tnew entry\tgloss: wolf',
      '2\tperro\tExpanded\tadds pos\tpos: N',
      '',
    ]);
  });

  it('keeps a form that begins with a quote as it was', () => {
    const p = plan([entry(1, '"ka', { gloss: 'go' })], []);
    const rows = parseDelimited(serializeImportReport(p.decisions), '\t');
    expect(rows[1].cells[1]).toBe('"ka');
  });
});

describe('makeValueNormalizer', () => {
  const closed = { delimiters: '', mode: 'closed', values: [{ value: 'n' }, { value: 'v' }] };
  const tagsetFor = (field) => (field === 'pos' ? closed : null);

  it('maps a morph type to the inventory spelling and rejects an unknown one', () => {
    const normalize = makeValueNormalizer();
    expect(normalize('morphType', 'Suffix')).toBe('suffix');
    expect(normalizeMorphType('MWE')).toBe('phrase');
    expect(normalize('morphType', 'thing')).toBe('');
  });

  it('rejects a value a closed tagset refuses, and leaves ungoverned fields alone', () => {
    const normalize = makeValueNormalizer(tagsetFor);
    expect(normalize('pos', 'n')).toBe('n');
    expect(normalize('pos', 'noun')).toBe('');
    expect(normalize('gloss', 'anything at all')).toBe('anything at all');
  });

  it('lets a suggesting tagset through: that is what suggesting is for', () => {
    const normalize = makeValueNormalizer(() => ({ ...closed, mode: 'suggest' }));
    expect(normalize('pos', 'noun')).toBe('noun');
  });

  it('reports rejections per entry, and rejectedFields names the fields once each', () => {
    const rows = [
      { line: 1, cells: ['perro', 'dog', 'noun'] },
      { line: 2, cells: ['gato', 'cat', 'n'] },
      { line: 3, cells: ['casa', 'house', 'noun'] },
    ];
    const entries = rowsToEntries(rows, [FORM, 'gloss', 'pos'], {
      normalizeValue: makeValueNormalizer(tagsetFor),
    });
    expect(entries[0]).toMatchObject({
      values: { gloss: 'dog' },
      rejected: [{ field: 'pos', value: 'noun' }],
    });
    expect(entries[1].values).toEqual({ gloss: 'cat', pos: 'n' });
    expect(rejectedFields(entries)).toEqual(['pos']);
  });
});

describe("an entry's values read by its morph type", () => {
  // A mixed gloss tagset: a suffix's sbj:3.pfv is all tags and must be listed,
  // a stem's reads as a word.
  const mixed = { delimiters: '.:', mode: 'mixed', values: [{ value: '3' }] };
  const tagsetFor = (field) => (field === 'gloss' ? mixed : null);
  const refuses = makeRefusal(tagsetFor);

  it("rejects a suffix row's lower-case tags, whichever column gives the morph type", () => {
    const rows = [
      { line: 1, cells: ['sbj:3.pfv', 'ti', 'Suffix'] },
      { line: 2, cells: ['sbj:3.pfv', 'sa', 'stem'] },
      { line: 3, cells: ['sbj:3.pfv', 'ka', ''] },
      { line: 4, cells: ['sbj:3', '∅', ''] },
    ];
    const entries = rowsToEntries(rows, ['gloss', FORM, 'morphType'], {
      normalizeValue: makeValueNormalizer(tagsetFor),
    });
    expect(entries[0]).toMatchObject({
      values: { morphType: 'suffix' },
      rejected: [{ field: 'gloss', value: 'sbj:3.pfv' }],
    });
    expect(entries[1].values).toEqual({ gloss: 'sbj:3.pfv', morphType: 'stem' });
    expect(entries[2].values).toEqual({ gloss: 'sbj:3.pfv' });
    expect(entries[3].rejected).toEqual([{ field: 'gloss', value: 'sbj:3' }]);
  });

  it('judges a row with no morph type by the entry it fills', () => {
    const existing = [
      { id: 's1', form: 'ti', metadata: { morphType: 'suffix' } },
      { id: 's2', form: 'sa', metadata: { morphType: 'stem' } },
    ];
    const p = plan(
      [entry(1, 'ti', { gloss: 'sbj:3.pfv', pos: 'v' }), entry(2, 'sa', { gloss: 'sbj:3.pfv' })],
      existing,
      { refuses },
    );
    expect(p.updates).toEqual([
      { id: 's1', patch: { pos: 'v' } },
      { id: 's2', patch: { gloss: 'sbj:3.pfv' } },
    ]);
    expect(p.decisions[0]).toMatchObject({
      action: 'update',
      detail: 'adds pos',
      rejected: [{ field: 'gloss', value: 'sbj:3.pfv' }],
    });
    expect(p.decisions[0].changes.map((c) => c.field)).toEqual(['pos']);
    expect(countRejected([...[entry(1, 'ti')], ...p.decisions])).toBe(1);
  });

  it("reads a sense with no morph type of its own as its headword's", () => {
    const existing = [
      { id: 'h', form: 'ti', metadata: { morphType: 'suffix', gloss: 'PST' } },
      { id: 'c', form: 'te', metadata: { parent: 'h' } },
    ];
    const p = plan([entry(1, 'te', { gloss: 'sbj:3.pfv' })], existing, { refuses });
    expect(p.updates).toEqual([]);
    expect(p.decisions[0]).toMatchObject({ action: 'skip', detail: 'gloss not accepted' });
  });

  it('judges what an earlier row wrote by the morph type a later row gives the entry', () => {
    const p = plan(
      [entry(1, 'ti', { gloss: 'sbj:3.pfv' }), entry(2, 'ti', { morphType: 'suffix' })],
      [],
      { refuses },
    );
    expect(p.creates).toEqual([{ form: 'ti', metadata: { morphType: 'suffix' } }]);
    expect(p.decisions[0].rejected).toEqual([{ field: 'gloss', value: 'sbj:3.pfv' }]);
  });

  it('refuses nothing an overwrite replaces with an acceptable value', () => {
    const existing = [{ id: 's1', form: 'ti', metadata: { morphType: 'suffix', gloss: 'PL' } }];
    const p = plan([entry(1, 'ti', { gloss: '3' })], existing, {
      refuses,
      strategies: { conflict: CONFLICT_OVERWRITE },
    });
    expect(p.updates).toEqual([{ id: 's1', patch: { gloss: '3' } }]);
    expect(p.decisions[0].rejected).toBeUndefined();
  });
});

describe('column guessing on real-world tables', () => {
  it('reads a word list whose glosses include a field alias as data, not as a header', () => {
    const { rows } = parseTable('perro\tdog\ngato\tcat\ntipo\ttype\ncasa\thouse\n');
    expect(guessColumns(rows, FIELDS, humanize)).toMatchObject({ skip: 0, hasHeader: false });
    expect(guessColumns(rows, FIELDS, humanize).mapping[0]).toBe(FORM);
  });

  it('skips a one-cell title naming a field and finds the header under it', () => {
    const { rows } = parseTable('Kukama glossary\nForm\tGloss\tPOS\nperro\tdog\tN\n');
    expect(guessColumns(rows, FIELDS, humanize)).toEqual({
      skip: 1,
      hasHeader: true,
      subHeader: false,
      mapping: [FORM, 'gloss', 'pos'],
    });
  });

  it('gives a field to a full column over an empty one that claimed it first', () => {
    const { rows } = parseTable('Form\tgloss_en\tgloss_es\nperro\t\tperro\ngato\t\tgato\n');
    expect(guessColumns(rows, FIELDS, humanize).mapping).toEqual([FORM, IGNORE, 'gloss']);
  });

  it('gives a field to the column named for it over one that only mentions it', () => {
    const { rows } = parseTable('Form\tExample gloss\tGloss\nperro\tthe dog\tdog\n');
    expect(guessColumns(rows, FIELDS, humanize).mapping).toEqual([FORM, IGNORE, 'gloss']);
  });
});

describe('a value on every row', () => {
  const { rows } = parseTable('form\tgloss\nperro\tdog\nchat\t\n');

  it('is given to every row, as if the file had the column', () => {
    const entries = rowsToEntries(rows, [FORM, 'gloss'], {
      hasHeader: true,
      constants: { source: 'Word list 2026', status: '  ' },
    });
    expect(entries.map((e) => e.values)).toEqual([
      { gloss: 'dog', source: 'Word list 2026' },
      { source: 'Word list 2026' },
    ]);
  });

  it('yields to a column that supplies the field', () => {
    const [entry] = rowsToEntries(rows, [FORM, 'gloss'], {
      hasHeader: true,
      constants: { gloss: 'cat' },
    });
    expect(entry.values).toEqual({ gloss: 'dog' });
  });

  it('is refused like a cell when the field will not take it', () => {
    const [entry] = rowsToEntries(rows, [FORM, 'gloss'], {
      hasHeader: true,
      constants: { status: 'nonsense' },
      normalizeValue: (field, raw) => (field === 'status' ? '' : raw),
    });
    expect(entry.rejected).toEqual([{ field: 'status', value: 'nonsense' }]);
  });
});

describe('header lines (polish 2026-10-02, H8-BULK)', () => {
  it('leaves out a line of machine keys below the header (H8-BULK-1)', () => {
    const { rows } = parseTable(
      [
        'Wancho dictionary export 2026-10-01,,,,,,,',
        'Lexeme,Phonetic,Notes,Part of Speech,English Gloss,Spanish Gloss,Definition,Semantic domain',
        'lexeme,phonetic,notes,parts_of_speech,en_gloss,es_gloss,definition_english,semantic_domains',
        'kaa,kʰa,,n,house,casa,a dwelling,building',
        'nu,nu,,n,mother,madre,,kin',
      ].join('\n'),
    );
    const guess = guessColumns(rows, FIELDS, humanize);
    expect(guess).toMatchObject({ skip: 1, hasHeader: true, subHeader: true });
    expect(guess.mapping.slice(0, 7)).toEqual([
      FORM,
      IGNORE,
      IGNORE,
      'pos',
      'gloss',
      IGNORE,
      'definition',
    ]);
    const entries = rowsToEntries(rows, guess.mapping, guess);
    expect(entries.map((e) => e.form)).toEqual(['kaa', 'nu']);
  });

  it('leaves out a second header line that names the fields', () => {
    const { rows } = parseTable('Form\tGloss\tPOS\nform\tgloss\tpos\nka\tI\tpron\n');
    expect(columnsAt(rows, 0, FIELDS, humanize)).toMatchObject({
      hasHeader: true,
      subHeader: true,
    });
    // A first data row that only mentions a field is data.
    const { rows: plain } = parseTable('Form\tGloss\nka\tword\nnu\tmother\n');
    expect(columnsAt(plain, 0, FIELDS, humanize).subHeader).toBe(false);
    // Nor are glossing conventions, or identifiers that name no column.
    for (const row of ['walk-PST\twalk.PST\tv', 'go_out\tleave_home\tv']) {
      const { rows: data } = parseTable(`Form\tGloss\tPOS\n${row}\n`);
      expect(columnsAt(data, 0, FIELDS, humanize).subHeader).toBe(false);
    }
    // Keys of which too few name a field are still a key line.
    const { rows: keys } = parseTable(
      'Lexeme\tGloss\tPOS\tPlace\tVariant\nlexeme\tgloss_text\tword_cls\tplace_name\tvariant_form\nka\tI\tpron\tc\td\n',
    );
    expect(columnsAt(keys, 0, FIELDS, humanize).subHeader).toBe(true);
  });

  it('takes the header line that names more columns over a group line above it (H8-BULK-2)', () => {
    const { rows } = parseTable(
      'Lexeme\tSense\tSense\nForm\tGloss\tPOS\nka\tI\tpron\nnu\tmother\tn\n',
    );
    expect(guessColumns(rows, FIELDS, humanize)).toEqual({
      skip: 1,
      hasHeader: true,
      subHeader: false,
      mapping: [FORM, 'gloss', 'pos'],
    });
    const { rows: csv } = parseTable(
      'Entry,,,,Sense,,,\nLexeme,Phonetic,Notes,Part of Speech,English Gloss,Spanish Gloss,Definition,Semantic domain\nkaa,kʰa,,n,house,casa,a dwelling,building\n',
    );
    expect(guessColumns(csv, FIELDS, humanize)).toMatchObject({ skip: 1, hasHeader: true });
  });

  it('reads a wide header that names the form and one field as the header', () => {
    // A CLDF EntryTable: most columns name no field, and the header still
    // names the form and the part of speech.
    const { rows } = parseTable(
      'ID,Language_ID,Headword,Part_Of_Speech,Etymology,Register,Stem,Valency\nLX1,xx,miro,n,,,,\nLX2,xx,talu,v,,,,1\n',
    );
    expect(guessColumns(rows, FIELDS, humanize)).toEqual({
      skip: 0,
      hasHeader: true,
      subHeader: false,
      mapping: [IGNORE, IGNORE, FORM, 'pos', IGNORE, IGNORE, IGNORE, IGNORE],
    });
  });

  it('reads a wide row that names one column as data', () => {
    // One gloss that happens to be "word" is no header.
    const { rows } = parseTable('kat\tword\tn\tkata\tx\nmiro\tstone\tn\tmira\ty\n');
    expect(guessColumns(rows, FIELDS, humanize)).toMatchObject({ skip: 0, hasHeader: false });
  });

  it('reads a row the user picks with the first-row bar, and as told by the checkbox (H8-BULK-3)', () => {
    const { rows } = parseTable(
      'Lamkang word list 2024\nLamkang\tEnglish\tPart of speech\nka\tI\tpron\n',
    );
    // Found by the scan, a header below row 1 must name the form.
    expect(columnsAt(rows, 1, FIELDS, humanize).hasHeader).toBe(false);
    expect(columnsAt(rows, 1, FIELDS, humanize, { picked: true })).toEqual({
      hasHeader: true,
      subHeader: false,
      mapping: [IGNORE, 'gloss', 'pos'],
    });
    // Ticked, the row is the header whatever it says. Unticked, it is data.
    const { rows: odd } = parseTable('Lamkang\tNotes\nka\tI\n');
    expect(columnsAt(odd, 0, FIELDS, humanize, { header: true })).toEqual({
      hasHeader: true,
      subHeader: false,
      mapping: [IGNORE, IGNORE],
    });
    expect(columnsAt(rows, 1, FIELDS, humanize, { header: false })).toMatchObject({
      hasHeader: false,
      subHeader: false,
      mapping: [FORM, 'gloss', 'pos'],
    });
  });

  it('numbers rows as a spreadsheet does, a quoted line break inside one row (H8-BULK-4)', () => {
    const rows = parseDelimited('Title\n\n\nForm\tGloss\n"ka\nkb"\tI\nnu\tmother\n', '\t');
    expect(rows.map((r) => r.line)).toEqual([1, 4, 5, 6]);
  });

  it('finds a lone form header in a one-column list below a title (H8-BULK-6)', () => {
    const { rows } = parseTable('Lamkang words\nForm\nka\nnu\n');
    expect(guessColumns(rows, FIELDS, humanize)).toMatchObject({ skip: 1, hasHeader: true });
    const { rows: plain } = parseTable('Lamkang words\nka\nnu\n');
    expect(guessColumns(plain, FIELDS, humanize)).toMatchObject({ skip: 0, hasHeader: false });
    // A lone cell that names another field is not a header, at any row.
    const { rows: gloss } = parseTable('meaning\nka\n');
    expect(guessColumns(gloss, FIELDS, humanize).hasHeader).toBe(false);
  });

  it('reads a two-column list whose first gloss is a field word as data (H8-BULK-7)', () => {
    for (const word of ['meaning', 'type', 'sense', 'category', 'english', 'uses', 'id']) {
      const { rows } = parseTable(`ka\t${word}\nnu\tmother\n`);
      expect(guessColumns(rows, FIELDS, humanize)).toMatchObject({ skip: 0, hasHeader: false });
    }
    // Two named columns, or the form and one more, are still a header.
    const { rows } = parseTable('Meaning\tPOS\nI\tpron\n');
    expect(guessColumns(rows, FIELDS, humanize).hasHeader).toBe(true);
  });

  it('stores a line break inside a cell as a space (H8-BULK-8)', () => {
    const rows = parseDelimited('"مَكْتَب\nمكتب"\t"office,\r\n desk"\n', '\t');
    const [entry] = rowsToEntries(rows, [FORM, 'gloss']);
    expect(entry.form).toBe('مَكْتَب مكتب');
    expect(entry.values.gloss).toBe('office, desk');
  });

  it('reads Word, Lemma, Headword and Forms as the form column', () => {
    for (const h of ['Word', 'Lemma', 'Headword', 'Forms', 'Words', 'Lemmas'])
      expect(matchHeader(h, FIELDS, humanize)).toBe(FORM);
  });

  it('matches a header whatever its Unicode normalization, combining marks included', () => {
    expect(matchHeader('categori\u0301a', ['categoría'], (f) => f)).toBe('categoría');
    expect(matchHeader('Categoría', ['categori\u0301a'], (f) => f)).toBe('categori\u0301a');
    // A combining mark is part of a word, so a header with one is not cut at it.
    expect(matchHeader('प्रार्थना सूची', ['प्रार्थना'], (f) => f)).toBe('प्रार्थना');
    expect(matchHeader('प र र थन', ['प्रार्थना'], (f) => f)).toBe(null);
    expect(matchHeader('क', ['कि'], (f) => f)).toBe(null);
  });
});

describe('the row under the header (review of H8-BULK)', () => {
  it('keeps a first entry whose form looks like a key or whose gloss names a field', () => {
    for (const row of [
      'iGama\tword\tn',
      'isiMo\tform\tn',
      'kat_a\tkind_of\ttype',
      'ka_ta\tentry\tn',
      'abc_d\tenglish\tn',
      'tu_ku\tsense\tn',
      'kat_a\tid\tn',
      'kat_a\tgo_out\tv',
    ]) {
      const { rows } = parseTable(`Form\tGloss\tPOS\n${row}\nnu\tmother\tn\n`);
      const guess = guessColumns(rows, FIELDS, humanize);
      expect(guess, row).toMatchObject({ skip: 0, hasHeader: true, subHeader: false });
      expect(rowsToEntries(rows, guess.mapping, guess)).toHaveLength(2);
    }
  });

  it('keeps a first entry whose key-like gloss contains a field of the vocabulary', () => {
    const { rows } = parseTable('Form\tGloss\tDialect\nka_a\tdialect_word\tnorth\nnu\tmother\ts\n');
    expect(columnsAt(rows, 0, [...FIELDS, 'dialect'], humanize).subHeader).toBe(false);
  });

  it('leaves out a key line whose form key only contains a form name', () => {
    for (const keys of ['form_text\tgloss_en\tpos_tag', 'lexemeForm\tglossEn\tpartOfSpeech']) {
      const { rows } = parseTable(`Form\tGloss\tPOS\n${keys}\nka\tI\tn\n`);
      expect(columnsAt(rows, 0, FIELDS, humanize).subHeader, keys).toBe(true);
    }
  });

  it('never takes a data row lower down over the header above it', () => {
    const { rows } = parseTable(
      'Headword\tTranslation\tc3\nka\tI\tx\nentry\tsense\tpos\nnu\tmother\tn\n',
    );
    const guess = guessColumns(rows, FIELDS, humanize);
    expect(guess).toMatchObject({ skip: 0, hasHeader: true });
    expect(rowsToEntries(rows, guess.mapping, guess).map((e) => e.form)).toEqual([
      'ka',
      'entry',
      'nu',
    ]);
  });
});

// convert-package-r6#2, lexicon-r6#4
describe('a header with a language in brackets', () => {
  const fields = ['morphType', 'gloss', 'pos', 'note'];
  const targets = (header) =>
    guessColumns(
      [
        { line: 1, cells: header },
        { line: 2, cells: header.map(() => 'x') },
      ],
      fields,
    ).mapping;

  it('is not read as a plural: the first of two languages takes the field', () => {
    expect(targets(['Form', 'Gloss (en)', 'Gloss (es)'])).toEqual([FORM, 'gloss', IGNORE]);
    expect(matchHeader('Glosses', fields)).toBe('gloss');
    for (const h of ['PartOfSpeech', 'partofspeech', 'part_of_speech'])
      expect(matchHeader(h, fields)).toBe('pos');
  });

  it('names a short field too, as the app exports one that has a language', () => {
    expect(targets(['Form', 'POS (eng)', 'Note (eng)', 'Gloss (eng)'])).toEqual([
      FORM,
      'pos',
      'note',
      'gloss',
    ]);
    // The field that says the language itself is the closer one.
    expect(matchHeader('POS (eng)', ['pos', 'pos (eng)'])).toBe('pos (eng)');
  });
});

describe('an example column', () => {
  const read = (cells, mapping = [FORM, 'gloss', EXAMPLE, EXAMPLE_TRANSLATION]) =>
    rowsToEntries([{ line: 1, cells }], mapping)[0];
  const row = (line, form, values, text, translation) => ({
    ...entry(line, form, values),
    ...(text && { example: { text, ...(translation && { translation }) } }),
  });
  const kai = (examples, more = {}) => ({
    id: 'k',
    form: 'kai',
    metadata: { gloss: 'eat', ...more, ...(examples && { examples }) },
  });
  const shown = (d) => [d.kind, d.action, d.detail];

  it('is found by its own name or the plural, never inside a longer header', () => {
    const target = (cell, fields = FIELDS) => matchHeader(cell, fields, humanize);
    expect(target('Example')).toBe(EXAMPLE);
    expect(target('examples')).toBe(EXAMPLE);
    expect(target('Example Translation')).toBe(EXAMPLE_TRANSLATION);
    expect(target('example_translations')).toBe(EXAMPLE_TRANSLATION);
    expect(target('Example sentence in English')).toBeNull();
    expect(target('en_exampleSentence')).toBeNull();
    // A field the vocabulary declares under that name comes first.
    expect(target('Example', ['Example'])).toBe('Example');
  });

  it('gives a row the text and its translation, as an import stores them', () => {
    expect(read(['kai', 'eat', 'kai ni', 'I eat'])).toEqual({
      line: 1,
      form: 'kai',
      values: { gloss: 'eat' },
      rejected: [],
      example: { text: 'kai ni', translation: 'I eat' },
    });
    expect(read(['kai', 'eat', 'kai ni', ' ']).example).toEqual({ text: 'kai ni' });
  });

  it('makes a line break in the cell one space', () => {
    expect(read(['kai', '', ' kai \r\n ni\n\nta ', 'I\neat']).example).toEqual({
      text: 'kai ni ta',
      translation: 'I eat',
    });
  });

  it('adds nothing for an empty example, or a translation alone', () => {
    for (const cells of [
      ['kai', 'eat', '', ''],
      ['kai', 'eat', ' \n ', 'I eat'],
    ]) {
      expect(read(cells)).not.toHaveProperty('example');
    }
    expect(read(['kai', 'eat', 'I eat'], [FORM, 'gloss', EXAMPLE_TRANSLATION])).toEqual(
      entry(1, 'kai', { gloss: 'eat' }),
    );
  });

  it('is stored on a new entry', () => {
    const p = plan([row(1, 'kai', { gloss: 'eat' }, 'kai ni', 'I eat')], []);
    expect(p.creates).toEqual([
      {
        form: 'kai',
        metadata: { gloss: 'eat', examples: [{ text: 'kai ni', translation: 'I eat' }] },
      },
    ]);
  });

  it('makes a row that agrees on every field an addition, at the end of what is there', () => {
    const there = [
      { document: 'd', token: 't' },
      { text: 'kai ta', translation: 'you eat' },
    ];
    const p = plan([row(1, 'kai', { gloss: 'eat' }, 'kai ni', 'I eat')], [kai(there)]);
    expect(p.updates).toEqual([
      { id: 'k', patch: { examples: [...there, { text: 'kai ni', translation: 'I eat' }] } },
    ]);
    expect(p.counts).toMatchObject({ enrich: 1, identical: 0 });
    expect(shown(p.decisions[0])).toEqual(['enrich', 'update', 'adds an example']);
    expect(p.decisions[0].changes).toEqual([
      { field: EXAMPLE, from: '', to: 'kai ni' },
      { field: EXAMPLE_TRANSLATION, from: '', to: 'I eat' },
    ]);
    expect(serializeImportReport(p.decisions)).toContain(
      'adds an example\texample: kai ni · example translation: I eat',
    );
  });

  it('goes with the blanks a row fills', () => {
    const p = plan([row(1, 'kai', { gloss: 'eat', pos: 'v' }, 'kai ni')], [kai()]);
    expect(p.updates).toEqual([{ id: 'k', patch: { pos: 'v', examples: [{ text: 'kai ni' }] } }]);
    expect(p.decisions[0].detail).toBe('adds pos and an example');
  });

  it('is not added again, whatever its normalization, spaces or translation', () => {
    const there = [{ text: ' k\u00e1i ni ', translation: 'I eat' }];
    const again = row(1, 'kai', { gloss: 'eat' }, 'ka\u0301i ni', 'I am eating');
    const p = plan([again], [kai(there)]);
    expect(p.updates).toEqual([]);
    expect(shown(p.decisions[0])).toEqual(['identical', 'skip', 'already present']);
    const filled = plan([{ ...again, values: { gloss: 'eat', pos: 'v' } }], [kai(there)]);
    expect(filled.updates).toEqual([{ id: 'k', patch: { pos: 'v' } }]);
    expect(filled.decisions[0].detail).toBe('adds pos');
  });

  it('adds nothing the second time the same file is imported', () => {
    const rows = [
      row(1, 'kai', { gloss: 'eat' }, 'kai ni'),
      row(2, 'kai', { gloss: 'eat' }, 'kai ta'),
      row(3, 'kai', { gloss: 'eat' }, 'kai ni'),
      row(4, 'loa', {}, 'loa ni'),
    ];
    const first = plan(rows, []);
    expect(first.creates).toEqual([
      {
        form: 'kai',
        metadata: { gloss: 'eat', examples: [{ text: 'kai ni' }, { text: 'kai ta' }] },
      },
      { form: 'loa', metadata: { examples: [{ text: 'loa ni' }] } },
    ]);
    const stored = first.creates.map((c, i) => ({ id: `i${i}`, ...c }));
    const second = plan(rows, stored);
    expect([second.creates, second.updates]).toEqual([[], []]);
    expect(second.counts.identical).toBe(4);
  });

  it('gathers the examples of several rows of one stored entry in one list', () => {
    const rows = [
      row(1, 'kai', { gloss: 'eat' }, 'kai ni'),
      row(2, 'kai', { gloss: 'eat' }, 'kai ta'),
    ];
    expect(plan(rows, [kai([{ text: 'a' }])]).updates).toEqual([
      { id: 'k', patch: { examples: [{ text: 'a' }, { text: 'kai ni' }, { text: 'kai ta' }] } },
    ]);
  });

  it('adds nothing from a row that is skipped', () => {
    const clash = row(1, 'kai', { gloss: 'food' }, 'kai ni');
    const p = plan([clash], [kai()]);
    expect([p.creates, p.updates]).toEqual([[], []]);
    // The disagreement is on the gloss alone.
    expect(shown(p.decisions[0])).toEqual(['conflict', 'skip', 'differs on gloss']);

    const homographs = [
      { id: 'a', form: 'kai', metadata: { gloss: 'eat' } },
      { id: 'b', form: 'kai', metadata: { gloss: 'food' } },
    ];
    const q = plan([row(1, 'kai', {}, 'kai ni')], homographs);
    expect(q.updates).toEqual([]);
    expect(q.decisions[0]).toMatchObject({ kind: 'ambiguous', action: 'skip' });
    const told = plan([row(1, 'kai', {}, 'kai ni')], homographs, {
      overrides: { 1: targetedAnswer('fill', 1) },
    });
    expect(told.updates).toEqual([{ id: 'b', patch: { examples: [{ text: 'kai ni' }] } }]);

    const off = plan([row(1, 'kai', { gloss: 'eat' }, 'kai ni')], [kai()], {
      strategies: { enrich: ENRICH_SKIP },
    });
    expect(off.updates).toEqual([]);
    expect(off.decisions[0].detail).toBe('could add an example');
  });

  it('is added, never replaced, where a disagreement replaces the values', () => {
    const p = plan([row(1, 'kai', { gloss: 'food' }, 'kai ni')], [kai([{ text: 'a' }])], {
      strategies: { conflict: CONFLICT_OVERWRITE },
    });
    expect(p.updates).toEqual([
      { id: 'k', patch: { gloss: 'food', examples: [{ text: 'a' }, { text: 'kai ni' }] } },
    ]);
    expect(p.decisions[0].detail).toBe('replaces gloss and adds an example');
  });

  it('goes with a disagreeing row added as an entry of its own', () => {
    const p = plan([row(1, 'kai', { gloss: 'food' }, 'kai ni')], [kai()], {
      strategies: { conflict: CONFLICT_NEW },
    });
    expect(p.creates).toEqual([
      { form: 'kai', metadata: { gloss: 'food', examples: [{ text: 'kai ni' }] } },
    ]);
    expect(p.updates).toEqual([]);
  });

  it('goes to the entry the row agrees with, over one with blanks and over its headword', () => {
    const items = [
      { id: 'h', form: 'kai', metadata: { gloss: 'eat' } },
      { id: 's', form: 'kai', metadata: { gloss: 'food', parent: 'h', senseOrder: 1 } },
      { id: 'b', form: 'kai', metadata: {} },
    ];
    expect(plan([row(1, 'kai', { gloss: 'food' }, 'kai ni')], items).updates).toEqual([
      { id: 's', patch: { examples: [{ text: 'kai ni' }] } },
    ]);
  });

  it('stays when the only value of its row is refused', () => {
    const p = plan([row(1, 'kai', { gloss: 'eat', pos: 'X' }, 'kai ni')], [kai()], {
      refuses: (field) => field === 'pos',
    });
    expect(p.updates).toEqual([{ id: 'k', patch: { examples: [{ text: 'kai ni' }] } }]);
    expect(p.decisions[0].detail).toBe('adds an example');
  });
});
