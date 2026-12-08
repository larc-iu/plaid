import { describe, it, expect } from 'vitest';
import { buildRawDoc, makeIgtDoc } from '@/domain/test-helpers.js';
import { hitsHeader, hitsRows, toSpreadsheetCsv } from '../search/hitsCsv.js';
import { planSheetDoc, readSheet, repeatedIds, sheetApplyLabel, tokensById } from './sheetPlan.js';

// "the cat sat", POS on the first two words, a machine POS on the third,
// Gloss on the cat's morpheme.
const MACHINE = { prov: 'inferred', provSource: 'service:m' };
const rawDoc = () => {
  const raw = buildRawDoc({
    body: 'the cat sat',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
    ],
    wordFields: ['POS', 'Coding'],
  });
  const [, wordL, morphL] = raw.textLayers[0].tokenLayers;
  wordL.spanLayers[0].spans = [
    { id: 'p-1', tokens: ['w-1'], value: 'DET', metadata: {} },
    { id: 'p-2', tokens: ['w-2'], value: 'N', metadata: {} },
    { id: 'p-3', tokens: ['w-3'], value: 'V', metadata: { ...MACHINE } },
  ];
  morphL.spanLayers[0].spans = [{ id: 'g-2', tokens: ['m-2'], value: 'cat', metadata: {} }];
  return raw;
};
const docOf = (raw = rawDoc()) => makeIgtDoc({ raw });

const WORDS = { kind: 'token', layerId: 'wordL' };
const linkOf = () => 'https://x/';
// The file Search downloads for the three words, as text.
const download = (doc = docOf(), domain = WORDS, ids = ['w-1', 'w-2', 'w-3']) => {
  const level =
    domain.kind === 'token' ? 'word' : domain.kind === 'morpheme' ? 'morpheme' : domain.scope;
  const header = hitsHeader(doc.layerInfo, level, true);
  const rows = hitsRows(doc, domain, new Set(ids), {
    layerInfo: doc.layerInfo,
    translation: true,
    linkOf,
  });
  return { header, rows };
};
const csv = ({ header, rows }) => toSpreadsheetCsv(header, rows);
// The file with `edit(cells, header)` applied to each data row.
const edited = (file, edit) => ({
  header: file.header,
  rows: file.rows.map((r) => {
    const cells = [...r];
    edit(cells, file.header);
    return cells;
  }),
});
const col = (header, name) => header.indexOf(name);

const POS = { layerId: 'wsl-0', scope: 'word', field: 'POS', tagset: null };
const CODING = { layerId: 'wsl-1', scope: 'word', field: 'Coding', tagset: null };
const target = (sheet, header, t) => ({
  ...t,
  column: sheet.columns.find((c) => c.header === header).index,
});

describe('reading a spreadsheet', () => {
  it('finds the id columns by header and offers the others', () => {
    const sheet = readSheet(csv(download()), 'hits.csv');
    expect(sheet.delimiter).toBe(',');
    expect(sheet.rows.map((r) => [r.id, r.docId, r.line])).toEqual([
      ['w-1', 'doc-1', 2],
      ['w-2', 'doc-1', 3],
      ['w-3', 'doc-1', 4],
    ]);
    expect(sheet.columns.map((c) => c.header)).toEqual(['POS', 'Coding']);
    expect(sheet.columns[0].first).toEqual(['DET', 'N', 'V']);
  });

  it('reads a semicolon file and a tab file as Excel saves them', () => {
    const rows = [
      ['Plaid ID', 'Document ID', 'Check', 'Coding'],
      ['w-1', 'doc-1', 'k0', 'TP'],
    ];
    const semi = readSheet(rows.map((r) => r.join(';')).join('\r\n'), 'hits.csv');
    expect(semi.delimiter).toBe(';');
    expect(semi.columns.map((c) => c.header)).toEqual(['Coding']);
    const tab = readSheet(rows.map((r) => r.join('\t')).join('\n'), 'hits.txt');
    expect(tab.delimiter).toBe('\t');
    expect(tab.rows[0].cells[3]).toBe('TP');
  });

  it('refuses a file with no Plaid ID or no Document ID column', () => {
    expect(readSheet('Word,Coding\ncat,TP\n', 'x.csv')).toEqual({ refusal: 'no-id' });
    expect(readSheet('Plaid ID,Coding\nw-1,TP\n', 'x.csv')).toEqual({ refusal: 'no-doc' });
  });

  it('refuses a file over 20,000 rows before anything is read', () => {
    const body = Array.from({ length: 20001 }, (_, i) => `w-${i},doc-1,k0,x`).join('\n');
    expect(readSheet(`Plaid ID,Document ID,Check,Coding\n${body}`, 'x.csv')).toEqual({
      refusal: 'over',
    });
    const fine = Array.from({ length: 20000 }, (_, i) => `w-${i},doc-1,k0,x`).join('\n');
    expect(readSheet(`Plaid ID,Document ID,Check,Coding\n${fine}`, 'x.csv').rows).toHaveLength(
      20000,
    );
  });

  it('lists every id on more than one row', () => {
    expect([
      ...repeatedIds([{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: '' }, { id: '' }]),
    ]).toEqual(['a']);
  });
});

describe('planning a spreadsheet against a document', () => {
  const plan = (file, targets, doc = docOf()) => {
    const sheet = readSheet(csv(file), 'hits.csv');
    const ts = targets.map(([header, t]) => target(sheet, header, t));
    return planSheetDoc(doc, sheet.rows, ts, repeatedIds(sheet.rows));
  };

  it('the file as downloaded changes nothing', () => {
    const out = plan(download(), [
      ['POS', POS],
      ['Coding', CODING],
    ]);
    expect(out.rows).toEqual([]);
    expect(out.skips).toEqual([]);
    expect(out.unchanged).toBe(3);
    expect(out.blanks).toBe(3);
  });

  it('a blank cell changes nothing, even over a value', () => {
    const file = edited(download(), (c, h) => (c[col(h, 'POS')] = '   '));
    const out = plan(file, [['POS', POS]]);
    expect(out.rows).toEqual([]);
    expect(out.blanks).toBe(3);
  });

  it('an equal machine value writes nothing and stays unconfirmed', () => {
    const out = plan(download(), [['POS', POS]]);
    expect(out.rows.find((r) => r.tokenId === 'w-3')).toBeUndefined();
  });

  it('a changed value updates its span, carrying the span metadata for the stamp', () => {
    const file = edited(download(), (c, h) => {
      if (c[col(h, 'Plaid ID')] === 'w-3') c[col(h, 'POS')] = 'VERB';
    });
    const [row, ...rest] = plan(file, [['POS', POS]]).rows;
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      id: 'w-3|wsl-0',
      kind: 'update',
      spanId: 'p-3',
      tokenId: 'w-3',
      old: 'V',
      new: 'VERB',
      metadata: MACHINE,
      word: 'sat',
      line: 4,
      docId: 'doc-1',
      sentenceIndex: 0,
    });
  });

  it('a value for a word with no span yet makes one', () => {
    const file = edited(download(), (c, h) => (c[col(h, 'Coding')] = 'TP'));
    const rows = plan(file, [['Coding', CODING]]).rows;
    expect(rows.map((r) => [r.kind, r.tokenId, r.old, r.new, r.spanId])).toEqual([
      ['create', 'w-1', '', 'TP', null],
      ['create', 'w-2', '', 'TP', null],
      ['create', 'w-3', '', 'TP', null],
    ]);
  });

  it('a value in another Unicode form is no change, and is stored as the cell has it', () => {
    const raw = rawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans[0].value = 'café'.normalize('NFC');
    const doc = docOf(raw);
    const file = edited(download(doc), (c, h) => {
      c[col(h, 'POS')] = c[col(h, 'POS')].normalize('NFD');
    });
    expect(plan(file, [['POS', POS]], doc).rows).toEqual([]);
  });

  it('trims a cell and takes one guard apostrophe off', () => {
    const file = edited(download(), (c, h) => {
      if (c[col(h, 'Plaid ID')] === 'w-1') c[col(h, 'Coding')] = "  '=x  ";
      if (c[col(h, 'Plaid ID')] === 'w-2') c[col(h, 'Coding')] = "''=y";
      if (c[col(h, 'Plaid ID')] === 'w-3') c[col(h, 'Coding')] = "''z";
    });
    // The file as written: toSpreadsheetCsv guards these cells once more.
    const sheet = readSheet(
      [file.header, ...file.rows]
        .map((r) => r.map((x) => JSON.stringify(String(x))).join(','))
        .join('\n'),
      'hits.csv',
    );
    const out = planSheetDoc(docOf(), sheet.rows, [target(sheet, 'Coding', CODING)]);
    expect(out.rows.map((r) => r.new)).toEqual(['=x', "'=y", "''z"]);
  });

  it('skips a cell holding an Excel error', () => {
    const file = edited(download(), (c, h) => (c[col(h, 'Coding')] = '#NAME?'));
    const out = plan(file, [['Coding', CODING]]);
    expect(out.rows).toEqual([]);
    expect(out.skips.map((s) => [s.reason, s.line])).toEqual([
      ['error', 2],
      ['error', 3],
      ['error', 4],
    ]);
  });

  it('skips a row whose id is not in the document, and every row of a repeated id', () => {
    const file = download();
    file.rows[0][col(file.header, 'Plaid ID')] = 'gone';
    file.rows[2][col(file.header, 'Plaid ID')] = 'w-2';
    const out = plan(
      edited(file, (c, h) => (c[col(h, 'Coding')] = 'TP')),
      [['Coding', CODING]],
    );
    expect(out.rows).toEqual([]);
    expect(out.skips.map((s) => [s.reason, s.line])).toEqual([
      ['missing', 2],
      ['twice', 3],
      ['twice', 4],
    ]);
  });

  it('skips a row whose word was respelled or had any field edited since the download', () => {
    const file = edited(download(), (c, h) => (c[col(h, 'Coding')] = 'TP'));
    const raw = rawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans[1].value = 'NOUN';
    raw.textLayers[0].text.body = 'the cat sit';
    const out = plan(file, [['Coding', CODING]], docOf(raw));
    expect(out.rows.map((r) => r.tokenId)).toEqual(['w-1']);
    expect(out.skips.map((s) => [s.reason, s.id])).toEqual([
      ['changed', 'w-2'],
      ['changed', 'w-3'],
    ]);
  });

  it('skips a cell mapped to a field of another level', () => {
    const file = edited(download(), (c, h) => (c[col(h, 'Coding')] = 'dog'));
    const gloss = { layerId: 'msl-0', scope: 'morpheme', field: 'Gloss', tagset: null };
    const out = plan(file, [['Coding', gloss]]);
    expect(out.rows).toEqual([]);
    expect(out.skips.map((s) => [s.reason, s.level])).toEqual([
      ['level', 'word'],
      ['level', 'word'],
      ['level', 'word'],
    ]);
  });

  it('a morpheme file writes to the stored morpheme', () => {
    const doc = docOf();
    const file = download(doc, { kind: 'morpheme', layerId: 'morphL' }, ['m-2']);
    const changed = edited(file, (c, h) => (c[col(h, 'Gloss')] = 'feline'));
    const gloss = { layerId: 'msl-0', scope: 'morpheme', field: 'Gloss', tagset: null };
    const [row] = plan(changed, [['Gloss', gloss]], doc).rows;
    expect(row).toMatchObject({ tokenId: 'm-2', spanId: 'g-2', old: 'cat', new: 'feline' });
    expect(row.morpheme).toBe('cat');
  });

  describe('a tagset', () => {
    const tagset = (mode) => ({
      name: 'Codes',
      mode,
      delimiters: '.',
      values: [{ value: 'TP' }, { value: 'FP' }],
    });
    const codes = (mode) => ({ ...CODING, tagset: tagset(mode) });
    const file = () =>
      edited(download(), (c, h) => {
        const id = c[col(h, 'Plaid ID')];
        c[col(h, 'Coding')] = id === 'w-1' ? 'TP' : id === 'w-2' ? 'XX' : 'maybe';
      });

    it('a closed one refuses what it does not list', () => {
      const out = plan(file(), [['Coding', codes('closed')]]);
      expect(out.rows.map((r) => r.new)).toEqual(['TP']);
      expect(out.skips.map((s) => [s.reason, s.name, s.id])).toEqual([
        ['tagset', 'Codes', 'w-2'],
        ['tagset', 'Codes', 'w-3'],
      ]);
    });

    it('a mixed one lets a lexical value through', () => {
      const out = plan(file(), [['Coding', codes('mixed')]]);
      expect(out.rows.map((r) => r.new)).toEqual(['TP', 'maybe']);
      expect(out.skips.map((s) => s.id)).toEqual(['w-2']);
    });

    it('an open one refuses nothing', () => {
      expect(plan(file(), [['Coding', codes('suggest')]]).rows).toHaveLength(3);
    });
  });
});

// REV-CSVBUILD: the review round.
describe('the review round', () => {
  const planOf = (sheet, targets, doc = docOf()) =>
    planSheetDoc(doc, sheet.rows, targets, repeatedIds(sheet.rows));

  // Excel in a semicolon locale quotes only a cell holding ;, a quote or a
  // line break, so a context's commas stand bare.
  const excelSemicolons = (rows) =>
    rows
      .map((r) =>
        r
          .map((c) => (/[;"\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c))
          .join(';'),
      )
      .join('\r\n');

  it('reads a semicolon file whose text cells hold many bare commas', () => {
    const file = download();
    const left = col(file.header, 'Left context');
    const right = col(file.header, 'Right context');
    for (const r of file.rows) {
      r[left] = 'a, b, c, d, e, f, g, h';
      r[right] = 'i, j, k, l, m, n, o, p';
      r[col(file.header, 'Coding')] = 'TP';
    }
    const sheet = readSheet(excelSemicolons([file.header, ...file.rows]));
    expect(sheet.delimiter).toBe(';');
    const out = planOf(sheet, [target(sheet, 'Coding', CODING)]);
    expect(out.rows.map((r) => [r.tokenId, r.new])).toEqual([
      ['w-1', 'TP'],
      ['w-2', 'TP'],
      ['w-3', 'TP'],
    ]);
  });

  it('reads a sentence file saved with semicolons, its text and translation full of commas', () => {
    const raw = rawDoc();
    raw.textLayers[0].text.body = 'the, cat, sat';
    raw.textLayers[0].tokenLayers[0].tokens[0].end = 13;
    raw.textLayers[0].tokenLayers[0].spanLayers[0].spans = [
      { id: 't-1', tokens: ['s-1'], value: 'le, chat, assis', metadata: {} },
    ];
    const doc = docOf(raw);
    const domain = { kind: 'span', scope: 'sentence', field: 'Translation', layerId: 'ssl-0' };
    const header = hitsHeader(doc.layerInfo, 'sentence', true);
    const rows = hitsRows(doc, domain, new Set(['t-1']), {
      layerInfo: doc.layerInfo,
      translation: true,
      linkOf,
    });
    rows[0][header.indexOf('Translation (field)')] = 'le, chat, assis, là';
    const sheet = readSheet(excelSemicolons([header, ...rows]));
    expect(sheet.delimiter).toBe(';');
    const translation = { layerId: 'ssl-0', scope: 'sentence', field: 'Translation', tagset: null };
    const [row] = planOf(sheet, [target(sheet, 'Translation (field)', translation)], doc).rows;
    expect(row).toMatchObject({ tokenId: 's-1', spanId: 't-1', new: 'le, chat, assis, là' });
  });

  it('refuses a file none of whose separators splits out a Plaid ID header', () => {
    expect(readSheet('Plaid ID|Document ID\nw-1|doc-1\n')).toEqual({ refusal: 'no-id' });
  });

  it('a value confirmed or taken over since the download skips its row', () => {
    const file = edited(download(), (c, h) => {
      if (c[col(h, 'Plaid ID')] === 'w-3') c[col(h, 'POS')] = 'VERB';
    });
    const confirmed = rawDoc();
    confirmed.textLayers[0].tokenLayers[1].spanLayers[0].spans[2].metadata.provConfirmed = true;
    const taken = rawDoc();
    taken.textLayers[0].tokenLayers[1].spanLayers[0].spans[2].metadata = {};
    for (const raw of [confirmed, taken]) {
      const sheet = readSheet(csv(file));
      const out = planOf(sheet, [target(sheet, 'POS', POS)], docOf(raw));
      expect(out.rows).toEqual([]);
      expect(out.skips.map((x) => [x.reason, x.id])).toEqual([['changed', 'w-3']]);
    }
  });

  it('an untouched cell over a value with outer spaces is no change', () => {
    const raw = rawDoc();
    const spans = raw.textLayers[0].tokenLayers[1].spanLayers[0].spans;
    spans[0].value = '\tDET';
    spans[1].value = 'N  ';
    const doc = docOf(raw);
    const sheet = readSheet(csv(download(doc)));
    const out = planOf(sheet, [target(sheet, 'POS', POS)], doc);
    expect(out.rows).toEqual([]);
    expect(out.unchanged).toBe(3);
  });

  it('a row with every mapped cell blank is not listed, whatever its state', () => {
    const file = download();
    file.rows[0][col(file.header, 'Plaid ID')] = 'gone';
    file.rows[1][col(file.header, 'Plaid ID')] = 'w-3';
    file.rows[2][col(file.header, 'Coding')] = 'TP';
    const sheet = readSheet(csv(file));
    const out = planOf(sheet, [target(sheet, 'Coding', CODING)]);
    expect(out.skips.map((x) => [x.reason, x.line])).toEqual([['twice', 4]]);
    expect(out.blanks).toBe(2);
  });

  it('finds every row by its ids wherever the columns stand', () => {
    const file = edited(download(), (c, h) => {
      const id = c[col(h, 'Plaid ID')];
      c[col(h, 'Coding')] = { 'w-1': 'one', 'w-2': 'two', 'w-3': 'three' }[id];
      c[col(h, 'POS')] = { 'w-1': 'D', 'w-2': 'NN', 'w-3': 'VB' }[id];
    });
    // Plaid ID first, the two fields swapped, and a notes column after Check.
    const order = [
      'Plaid ID',
      ...file.header.filter((h) => !['Plaid ID', 'POS', 'Coding'].includes(h)),
      'Coding',
      'POS',
    ];
    const moved = (r) => [...order.map((h) => r[file.header.indexOf(h)]), 'note'];
    const sheet = readSheet(csv({ header: [...order, 'Notes'], rows: file.rows.map(moved) }));
    expect(sheet.columns.map((c) => c.header)).toEqual(['Coding', 'POS', 'Notes']);
    const out = planOf(sheet, [target(sheet, 'Coding', CODING), target(sheet, 'POS', POS)]);
    const by = Object.fromEntries(out.rows.map((r) => [`${r.tokenId} ${r.field}`, r.new]));
    expect(by).toEqual({
      'w-1 Coding': 'one',
      'w-2 Coding': 'two',
      'w-3 Coding': 'three',
      'w-1 POS': 'D',
      'w-2 POS': 'NN',
      'w-3 POS': 'VB',
    });
    expect(out.skips).toEqual([]);
  });
});

describe('the rest', () => {
  it('every stored token is found by its id, a virtual morpheme never', () => {
    const raw = rawDoc();
    raw.textLayers[0].tokenLayers[2].tokens = raw.textLayers[0].tokenLayers[2].tokens.filter(
      (m) => m.id !== 'm-1',
    );
    const byId = tokensById(docOf(raw));
    expect(byId.get('s-1').level).toBe('sentence');
    expect(byId.get('w-1').level).toBe('word');
    expect(byId.get('m-2').level).toBe('morpheme');
    expect([...byId.keys()].some((k) => k.startsWith('virtual:'))).toBe(false);
  });

  it('the History label is stored English', () => {
    expect(sheetApplyLabel(['Coding'], 'hits dog.csv', 380)).toBe(
      'Update Coding from hits dog.csv (380 values)',
    );
    expect(sheetApplyLabel(['Coding', 'POS'], 'a.csv', 1)).toBe(
      'Update Coding, POS from a.csv (1 value)',
    );
  });
});
