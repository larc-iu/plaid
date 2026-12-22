import { describe, it, expect } from 'vitest';
import { parseDelimited } from '@ui/lib/delimited.js';
import { buildRawDoc, makeIgtDoc } from '@/domain/test-helpers.js';
import {
  countCsv,
  fieldHeader,
  guardCell,
  hitEntities,
  hitsHeader,
  hitsRows,
  rowCheck,
  toSpreadsheetCsv,
  unguardCell,
} from './hitsCsv.js';

const BOM = String.fromCharCode(0xfeff);

// "the cat sat": three words, a POS on the first two, a Gloss on the cat's
// morpheme, a translation on the sentence.
const doc = () => {
  const raw = buildRawDoc({
    body: 'the cat sat',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
    ],
    wordFields: ['POS', 'Word'],
  });
  const [sentL, wordL, morphL] = raw.textLayers[0].tokenLayers;
  wordL.spanLayers[0].spans = [
    { id: 'p-1', tokens: ['w-1'], value: 'DET' },
    { id: 'p-2', tokens: ['w-2'], value: 'N' },
  ];
  morphL.spanLayers[0].spans = [{ id: 'g-2', tokens: ['m-2'], value: '=cat' }];
  sentL.spanLayers[0].spans = [{ id: 't-1', tokens: ['s-1'], value: 'le chat' }];
  return makeIgtDoc({ raw });
};

const linkOf = (docId, sentenceId) => `https://x/#/${docId}/${sentenceId}`;

describe('the CSV a download writes', () => {
  it('starts with a byte order mark and ends lines with CRLF', () => {
    const text = toSpreadsheetCsv(['A', 'B'], [['1', '2']]);
    expect(text.startsWith(BOM)).toBe(true);
    expect(text.slice(1)).toBe('A,B\r\n1,2\r\n');
  });

  it('quotes a cell with a quote, a comma or a line break, doubling its quotes', () => {
    const text = toSpreadsheetCsv(['A'], [['say "hi", then'], ['two\nlines'], ['plain']]);
    expect(text.slice(1)).toBe('A\r\n"say ""hi"", then"\r\n"two\nlines"\r\nplain\r\n');
    expect(parseDelimited(text, ',').map((r) => r.cells[0])).toEqual([
      'A',
      'say "hi", then',
      'two\nlines',
      'plain',
    ]);
  });

  it('guards a cell Excel reads as a formula, after any run of apostrophes', () => {
    expect(guardCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(guardCell('+1')).toBe("'+1");
    expect(guardCell('-PL')).toBe("'-PL");
    expect(guardCell('@x')).toBe("'@x");
    expect(guardCell("'=x")).toBe("''=x");
    expect(guardCell("''x")).toBe("''x");
    expect(guardCell('dog-PL')).toBe('dog-PL');
    expect(guardCell(3)).toBe('3');
    expect(guardCell(null)).toBe('');
  });

  it('takes exactly one guard apostrophe off again, so every value comes back', () => {
    for (const v of ['=x', "'=x", "''x", "'", '-', 'a=b', "''=x", '@', 'dog']) {
      expect(unguardCell(guardCell(v))).toBe(v);
    }
    expect(unguardCell("''x")).toBe("''x");
  });

  it('writes a table of one key as Value and Count, and of several by their names', () => {
    const rows = [
      { values: ['-PL'], count: 4 },
      { values: ['dog'], count: 2 },
    ];
    expect(countCsv([{ label: 'a.gloss' }], rows).slice(1)).toBe(
      "Value,Count\r\n'-PL,4\r\ndog,2\r\n",
    );
    expect(
      countCsv([{ label: 'a.form' }, { label: 'doc' }], [{ values: ['a', 'D'], count: 1 }]).slice(
        1,
      ),
    ).toBe('a.form,doc,Count\r\na,D,1\r\n');
  });
});

describe('the review round', () => {
  it('guards a leading tab or carriage return, and takes the guard off exactly', () => {
    expect(guardCell('\tN')).toBe("'\tN");
    expect(guardCell('\rN')).toBe("'\rN");
    expect(guardCell("'\tN")).toBe("''\tN");
    for (const v of ['\tN', '\rN', "'\tN", 'a\tb']) expect(unguardCell(guardCell(v))).toBe(v);
  });

  it('quotes a cell holding a semicolon or a tab', () => {
    const text = toSpreadsheetCsv(['A', 'B'], [['a;b', 'c\td']]);
    expect(text.slice(1)).toBe('A,B\r\n"a;b","c\td"\r\n');
  });

  it('the check changes when a value is confirmed or taken over, and not with field order', () => {
    const layers = [
      { id: 'b', name: 'POS' },
      { id: 'a', name: 'Gloss' },
    ];
    const machine = { value: 'N', metadata: { prov: 'inferred', provSource: 'm' } };
    const base = rowCheck('cat', { POS: machine, Gloss: { value: 'cat' } }, layers);
    const confirmed = { ...machine, metadata: { ...machine.metadata, provConfirmed: true } };
    expect(rowCheck('cat', { POS: confirmed, Gloss: { value: 'cat' } }, layers)).not.toBe(base);
    expect(rowCheck('cat', { POS: { value: 'N' }, Gloss: { value: 'cat' } }, layers)).not.toBe(
      base,
    );
    expect(rowCheck('cat', { Gloss: { value: 'cat' }, POS: machine }, [...layers].reverse())).toBe(
      base,
    );
  });
});

describe('the columns of a hits file', () => {
  const layerInfo = () => doc().layerInfo;

  it('word rows: context, the word, the translation, the word fields, then the ids', () => {
    expect(hitsHeader(layerInfo(), 'word', true)).toEqual([
      'Document',
      'Sentence',
      'Left context',
      'Word',
      'Right context',
      'Translation',
      'POS',
      'Word (field)',
      'Link',
      'Plaid ID',
      'Document ID',
      'Check',
    ]);
  });

  it('morpheme rows add the morpheme, and a project with no translation has no column', () => {
    expect(hitsHeader(layerInfo(), 'morpheme', false)).toEqual([
      'Document',
      'Sentence',
      'Left context',
      'Word',
      'Morpheme',
      'Right context',
      'Gloss',
      'Link',
      'Plaid ID',
      'Document ID',
      'Check',
    ]);
  });

  it('sentence rows: the text, then the sentence fields', () => {
    expect(hitsHeader(layerInfo(), 'sentence', true)).toEqual([
      'Document',
      'Sentence',
      'Text',
      'Translation (field)',
      'Link',
      'Plaid ID',
      'Document ID',
      'Check',
    ]);
  });

  it('a field named as a fixed column is told apart', () => {
    expect(fieldHeader('Check')).toBe('Check (field)');
    expect(fieldHeader('Gloss')).toBe('Gloss');
  });
});

describe('the rows of a hits file', () => {
  it('one row per hit word, with its context bounded by the sentence', () => {
    const d = doc();
    const domain = { kind: 'token', layerId: 'wordL' };
    const rows = hitsRows(d, domain, new Set(['w-2']), {
      layerInfo: d.layerInfo,
      translation: true,
      linkOf,
    });
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.slice(0, 8)).toEqual(['Test Doc', 1, 'the', 'cat', 'sat', 'le chat', 'N', '']);
    expect(row.slice(8, 11)).toEqual(['https://x/#/doc-1/s-1', 'w-2', 'doc-1']);
    expect(row[11]).toMatch(/^k[0-9a-f]{8}$/);
  });

  it('a field hit is the token its span is on, and a morpheme keeps its own id', () => {
    const d = doc();
    const field = { kind: 'span', scope: 'morpheme', field: 'Gloss', layerId: 'msl-0' };
    const [h] = hitEntities(d, field, new Set(['g-2']));
    expect(h.level).toBe('morpheme');
    expect(h.entity.id).toBe('m-2');
    expect(h.word.id).toBe('w-2');
    const sentence = { kind: 'span', scope: 'sentence', field: 'Translation', layerId: 'ssl-0' };
    expect(hitEntities(d, sentence, new Set(['t-1'])).map((x) => x.entity.id)).toEqual(['s-1']);
  });

  it('a unit is found by its own id, at each level', () => {
    const ids = new Set(['s-1', 'w-2', 'm-2', 'g-2']);
    const at = (scope) => hitEntities(doc(), { kind: 'units', scope }, ids).map((h) => h.entity.id);
    expect(at('sentence')).toEqual(['s-1']);
    expect(at('word')).toEqual(['w-2']);
    expect(at('morpheme')).toEqual(['m-2']);
  });

  it('a morpheme field value that starts with = is guarded in the file', () => {
    const d = doc();
    const domain = { kind: 'morpheme', layerId: 'morphL' };
    const rows = hitsRows(d, domain, new Set(['m-2']), {
      layerInfo: d.layerInfo,
      translation: false,
      linkOf,
    });
    expect(toSpreadsheetCsv(['x'], [rows[0]])).toContain(",'=cat,");
  });
});

describe('the check of a row', () => {
  const layers = [
    { id: 'b', name: 'POS' },
    { id: 'a', name: 'Gloss' },
  ];

  it('is the same for the same form and values, whatever their order', () => {
    const one = rowCheck('cat', { POS: { value: 'N' }, Gloss: { value: 'cat' } }, layers);
    const two = rowCheck(
      'cat',
      { Gloss: { value: 'cat' }, POS: { value: 'N' } },
      [...layers].reverse(),
    );
    expect(one).toBe(two);
    expect(one).toMatch(/^k[0-9a-f]{8}$/);
  });

  it('changes when the form or any field value changes', () => {
    const base = rowCheck('cat', { POS: { value: 'N' } }, layers);
    expect(rowCheck('cats', { POS: { value: 'N' } }, layers)).not.toBe(base);
    expect(rowCheck('cat', { POS: { value: 'V' } }, layers)).not.toBe(base);
    expect(rowCheck('cat', { POS: { value: 'N' }, Gloss: { value: 'x' } }, layers)).not.toBe(base);
  });

  it('leaves empty fields out, so a field with no value changes nothing', () => {
    const base = rowCheck('cat', { POS: { value: 'N' } }, layers);
    expect(rowCheck('cat', { POS: { value: 'N' }, Gloss: null }, layers)).toBe(base);
    expect(rowCheck('cat', { POS: { value: 'N' } }, [...layers, { id: 'c', name: 'New' }])).toBe(
      base,
    );
  });

  it('reads every string in NFC', () => {
    const composed = 'café'.normalize('NFC');
    const decomposed = composed.normalize('NFD');
    expect(decomposed).not.toBe(composed);
    expect(rowCheck(decomposed, { POS: { value: decomposed } }, layers)).toBe(
      rowCheck(composed, { POS: { value: composed } }, layers),
    );
  });

  it('survives the file: the check read back is the one written', () => {
    const d = doc();
    const domain = { kind: 'token', layerId: 'wordL' };
    const header = hitsHeader(d.layerInfo, 'word', true);
    const rows = hitsRows(d, domain, new Set(['w-1', 'w-2', 'w-3']), {
      layerInfo: d.layerInfo,
      translation: true,
      linkOf,
    });
    const back = parseDelimited(toSpreadsheetCsv(header, rows), ',');
    const at = back[0].cells.indexOf('Check');
    expect(back.slice(1).map((r) => r.cells[at])).toEqual(rows.map((r) => r[11]));
  });
});
