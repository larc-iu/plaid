import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  readCldfDataset as readCldfDatasetSaid,
  parseCsv,
  cell,
  list,
  customColumnsOf,
  CldfError,
} from './readDataset.js';
import { english } from '../../../../test/english.js';

// What these give is read in English (test/english.js).
const readCldfDataset = (...args) => english(readCldfDatasetSaid(...args));

const TERMS = 'http://cldf.clld.org/v1.0/terms.rdf#';

const descriptor = (tables, extra = {}) => ({
  '@context': ['http://www.w3.org/ns/csvw', { '@language': 'en' }],
  'dc:conformsTo': `${TERMS}TextCorpus`,
  'dc:title': 'Test corpus',
  dialect: { commentPrefix: null },
  tables,
  ...extra,
});

const exampleTable = (columns, url = 'examples.csv') => ({
  url,
  'dc:conformsTo': `${TERMS}ExampleTable`,
  tableSchema: { columns },
});

const col = (name, term, extra = {}) => ({
  name,
  ...(term ? { propertyUrl: `${TERMS}${term}` } : {}),
  datatype: 'string',
  ...extra,
});

const zip = (files, prefix = '') =>
  zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${prefix}${p}`, strToU8(d)])));

describe('parseCsv', () => {
  it('handles quotes, doubled quotes, embedded newlines, CRLF and a BOM', () => {
    const text = '﻿A,B\r\n"say ""hi""","two\nlines"\r\nplain,\r\n';
    expect(parseCsv(text)).toEqual([
      ['A', 'B'],
      ['say "hi"', 'two\nlines'],
      ['plain', ''],
    ]);
  });

  it('accepts a custom delimiter and a missing trailing newline', () => {
    expect(parseCsv('A\tB\nx\ty', '\t')).toEqual([
      ['A', 'B'],
      ['x', 'y'],
    ]);
  });

  it('treats a quote after content as literal, not as an opening quote', () => {
    expect(parseCsv('A\r\n5" pipe\r\n')).toEqual([['A'], ['5" pipe']]);
  });
});

describe('readCldfDataset', () => {
  const files = {
    'cldf-metadata.json': JSON.stringify(
      descriptor([
        exampleTable([
          col('ID', 'id'),
          col('Language_ID', 'languageReference'),
          col('Primary_Text', 'primaryText'),
          col('Analyzed_Word', 'analyzedWord', { separator: '\t', null: [] }),
          col('Gloss', 'gloss', { separator: '\t', null: [] }),
          col('Notes', null),
        ]),
      ]),
    ),
    'examples.csv':
      'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Notes\r\n1,spa,perros corren.,perro=s\tcorren,dog=PL\t,hi\r\n',
  };

  it('resolves tables by dc:conformsTo and columns by propertyUrl', () => {
    const ds = readCldfDataset(zip(files));
    expect(ds.module).toBe('TextCorpus');
    expect(ds.title).toBe('Test corpus');
    const ex = ds.components.ExampleTable;
    expect(ex.rows).toHaveLength(1);
    expect(cell(ex, ex.rows[0], 'primaryText')).toBe('perros corren.');
    expect(list(ex, ex.rows[0], 'analyzedWord')).toEqual(['perro=s', 'corren']);
  });

  it('binds by propertyUrl, not by column name', () => {
    const renamed = {
      'cldf-metadata.json': JSON.stringify(
        descriptor([
          exampleTable([
            col('ID', 'id'),
            col('Text', 'primaryText'),
            // A column NAMED Gloss but bound to nothing means nothing.
            col('Gloss', null),
            col('TheGlosses', 'gloss', { separator: '\t', null: [] }),
          ]),
        ]),
      ),
      'examples.csv': 'ID,Text,Gloss,TheGlosses\r\n1,hola,junk,hello\r\n',
    };
    const ex = readCldfDataset(zip(renamed)).components.ExampleTable;
    expect(cell(ex, ex.rows[0], 'primaryText')).toBe('hola');
    expect(list(ex, ex.rows[0], 'gloss')).toEqual(['hello']);
    expect(customColumnsOf(ex)).toEqual(['Gloss']);
  });

  it('reports a column whose term the import does not read, and a second one of a term it does', () => {
    const bound = {
      'cldf-metadata.json': JSON.stringify(
        descriptor([
          exampleTable([
            col('ID', 'id'),
            col('Primary_Text', 'primaryText'),
            col('Position', 'position'),
            col('Contribution_ID', 'contributionReference'),
            col('Comment', 'comment'),
            col('Comment_2', 'comment'),
            col('Source', 'source', { separator: ';' }),
          ]),
        ]),
      ),
      'examples.csv':
        'ID,Primary_Text,Position,Contribution_ID,Comment,Comment_2,Source\r\n1,hola,1,t1,a,b,Smith2000\r\n',
    };
    const ex = readCldfDataset(zip(bound)).components.ExampleTable;
    expect(customColumnsOf(ex)).toEqual(['Comment_2', 'Source']);
  });

  it('honours a declared null list, and keeps empty list items when null is []', () => {
    const ds = readCldfDataset(zip(files));
    const ex = ds.components.ExampleTable;
    // Gloss declares null: [], so the trailing empty item is a real empty slot.
    expect(list(ex, ex.rows[0], 'gloss')).toEqual(['dog=PL', '']);
  });

  it('treats "" as null on a column that does not opt out', () => {
    const withNulls = {
      'cldf-metadata.json': JSON.stringify(
        descriptor([
          exampleTable([col('ID', 'id'), col('Primary_Text', 'primaryText'), col('C', 'comment')]),
        ]),
      ),
      'examples.csv': 'ID,Primary_Text,C\r\n1,hi,\r\n',
    };
    const ex = readCldfDataset(zip(withNulls)).components.ExampleTable;
    expect(cell(ex, ex.rows[0], 'comment')).toBe('');
  });

  it('finds a descriptor nested under a release directory', () => {
    const ds = readCldfDataset(zip(files, 'mydata-1.0/cldf/'));
    expect(ds.baseDir).toBe('mydata-1.0/cldf/');
    expect(ds.components.ExampleTable.rows).toHaveLength(1);
  });

  it('warns about a table whose file is missing rather than failing', () => {
    const partial = {
      'cldf-metadata.json': JSON.stringify(
        descriptor([
          exampleTable([col('ID', 'id'), col('Primary_Text', 'primaryText')]),
          { url: 'gone.csv', 'dc:conformsTo': `${TERMS}LanguageTable`, tableSchema: {} },
        ]),
      ),
      'examples.csv': 'ID,Primary_Text\r\n1,hi\r\n',
    };
    const ds = readCldfDataset(zip(partial));
    expect(ds.warnings.join(' ')).toMatch(/gone\.csv/);
    expect(ds.components.ExampleTable).toBeTruthy();
  });

  it('reads a metadata-free dataset by the standard filenames and columns', () => {
    const bare = {
      'examples.csv':
        'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss\r\n1,spa,perros,perro=s,dog=PL\r\n',
    };
    const ds = readCldfDataset(zip(bare));
    const ex = ds.components.ExampleTable;
    expect(cell(ex, ex.rows[0], 'primaryText')).toBe('perros');
    expect(list(ex, ex.rows[0], 'analyzedWord')).toEqual(['perro=s']);
    expect(ds.warnings.join(' ')).toMatch(/no cldf-metadata\.json/);
  });

  // Excel's "Unicode text" is UTF-16 with a byte order mark. Read as UTF-8
  // it put a NUL after every letter, which the server refuses mid-import.
  it('reads a table saved as UTF-16 with a byte order mark', () => {
    const csv = files['examples.csv'];
    const utf16 = new Uint8Array(2 + csv.length * 2);
    utf16.set([0xff, 0xfe]);
    for (let i = 0; i < csv.length; i++) {
      utf16[2 + 2 * i] = csv.charCodeAt(i) & 0xff;
      utf16[3 + 2 * i] = csv.charCodeAt(i) >> 8;
    }
    const archive = zipSync({
      'cldf-metadata.json': strToU8(files['cldf-metadata.json']),
      'examples.csv': utf16,
    });
    const ex = readCldfDataset(archive).components.ExampleTable;
    expect(cell(ex, ex.rows[0], 'primaryText')).toBe('perros corren.');
  });

  it('refuses a table holding a NUL, by its file name', () => {
    const bad = { ...files, 'examples.csv': files['examples.csv'].replace('spa', 's\u0000pa') };
    expect(() => readCldfDataset(zip(bad))).toThrow(
      'examples.csv holds a NUL character. Remove it, or save the file as UTF-8 if it is UTF-16, and import it again.',
    );
    const badDescriptor = {
      ...files,
      'cldf-metadata.json': `${files['cldf-metadata.json']}\u0000`,
    };
    expect(() => readCldfDataset(zip(badDescriptor))).toThrow(
      /cldf-metadata\.json holds a NUL character/,
    );
  });

  it('rejects an archive with nothing CLDF in it', () => {
    expect(() => readCldfDataset(zip({ 'readme.txt': 'hello' }))).toThrow(CldfError);
    expect(() => readCldfDataset(new Uint8Array([1, 2, 3]))).toThrow(/Not a zip archive/);
  });
});
