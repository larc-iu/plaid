import { describe, it, expect } from 'vitest';
import { zipSync } from 'fflate';
import { readNativeArchive, readNativeFiles, ArchiveError } from './readArchive.js';

const enc = new TextEncoder();
const zipOf = (entries) =>
  zipSync(
    Object.fromEntries(
      Object.entries(entries).map(([p, v]) => [p, typeof v === 'string' ? enc.encode(v) : v]),
    ),
  );

const MANIFEST = {
  format: 'plaid-igt',
  formatVersion: 1,
  vocabularies: [{ id: 'v1', name: 'Lex', file: 'vocabularies/Lex.json' }],
  documents: [{ id: 'd1', name: 'A', file: 'documents/A.json', mediaFile: 'media/A.wav' }],
};

describe('readNativeArchive', () => {
  it('reads manifest, vocabularies, documents, and media bytes', () => {
    const bytes = zipOf({
      'project.json': JSON.stringify(MANIFEST),
      'vocabularies/Lex.json': JSON.stringify({ id: 'v1', items: [] }),
      'documents/A.json': JSON.stringify({ id: 'd1', sentences: [] }),
      'media/A.wav': new Uint8Array([7, 8]),
    });
    const archive = readNativeArchive(bytes);
    expect(archive.manifest.formatVersion).toBe(1);
    expect(archive.vocabularies[0].data).toEqual({ id: 'v1', items: [] });
    expect(archive.documents[0].data).toEqual({ id: 'd1', sentences: [] });
    expect([...archive.documents[0].mediaBytes]).toEqual([7, 8]);
  });

  it('reads the files unzipped and as text, as a project copy hands them over', () => {
    const files = {
      'project.json': JSON.stringify(MANIFEST),
      'vocabularies/Lex.json': JSON.stringify({ id: 'v1', name: 'Kafe\u0301', items: [] }),
      'documents/A.json': JSON.stringify({ id: 'd1', sentences: [] }),
    };
    const archive = readNativeFiles(files);
    expect(archive.vocabularies[0].data.name).toBe('Kaf\u00e9');
    expect(archive.documents[0].data).toEqual({ id: 'd1', sentences: [] });
    expect(archive.documents[0].mediaFile).toBe('media/A.wav');
    expect(archive.documents[0].mediaBytes).toBeNull();
    expect(() => readNativeFiles({})).toThrow(ArchiveError);
  });

  it('tolerates a missing media entry (null bytes)', () => {
    const bytes = zipOf({
      'project.json': JSON.stringify(MANIFEST),
      'vocabularies/Lex.json': '{}',
      'documents/A.json': '{"id":"d1"}',
    });
    expect(readNativeArchive(bytes).documents[0].mediaBytes).toBeNull();
  });

  it('reads the project files it lists, and one that is not in it as absent', () => {
    const bytes = zipOf({
      'project.json': JSON.stringify({
        ...MANIFEST,
        vocabularies: [],
        documents: [],
        files: [
          { id: 'f1', name: 'Cafe\u0301.txt', type: 'text/plain', file: 'files/notes.txt' },
          { id: 'f2', name: 'gone.txt', type: 'text/plain', file: 'files/gone.txt' },
          { id: 'f3', name: 'up.txt', type: 'text/plain', file: '../project.json' },
          { id: 'f4', name: 'proto', type: 'text/plain', file: 'constructor' },
          { id: 'f5', name: 'none' },
        ],
      }),
      'files/notes.txt': 'hello',
      'files/unlisted.txt': 'not listed',
    });
    const { files } = readNativeArchive(bytes);
    expect(files.map((f) => [f.id, f.bytes && new TextDecoder().decode(f.bytes)])).toEqual([
      ['f1', 'hello'],
      ['f2', null],
      ['f3', null],
      ['f4', null],
      ['f5', null],
    ]);
  });

  it('reads an archive with no files key as one that holds none', () => {
    const bytes = zipOf({
      'project.json': JSON.stringify({ ...MANIFEST, vocabularies: [], documents: [] }),
    });
    expect(readNativeArchive(bytes).files).toEqual([]);
  });

  it('refuses an entry that is not UTF-8, naming it', () => {
    // "café" in Windows-1252: 0xE9 is not UTF-8.
    const vocab = new Uint8Array([...enc.encode('{"id":"v1","name":"caf'), 0xe9, 0x22, 0x7d]);
    const bytes = zipOf({
      'project.json': JSON.stringify(MANIFEST),
      'vocabularies/Lex.json': vocab,
      'documents/A.json': '{"id":"d1"}',
    });
    expect(() => readNativeArchive(bytes)).toThrow(ArchiveError);
    expect(() => readNativeArchive(bytes)).toThrow('vocabularies/Lex.json is not UTF-8.');
  });

  it('refuses an entry that holds a NUL as holding one, naming it', () => {
    const bytes = zipOf({
      'project.json': JSON.stringify(MANIFEST),
      'vocabularies/Lex.json': new Uint8Array([...enc.encode('{"id":"v1"'), 0x00, 0x7d]),
      'documents/A.json': '{"id":"d1"}',
    });
    expect(() => readNativeArchive(bytes)).toThrow(ArchiveError);
    expect(() => readNativeArchive(bytes)).toThrow(
      'vocabularies/Lex.json holds a NUL character. Remove it, or save the file as UTF-8 if it is UTF-16, and import it again.',
    );
  });

  it('refuses two vocabularies with one name', () => {
    const manifest = {
      ...MANIFEST,
      vocabularies: [
        { id: 'v1', name: 'Lex', file: 'vocabularies/Lex.json' },
        { id: 'v2', name: 'Lex', file: 'vocabularies/Lex (2).json' },
      ],
    };
    const bytes = zipOf({
      'project.json': JSON.stringify(manifest),
      'vocabularies/Lex.json': '{}',
      'vocabularies/Lex (2).json': '{}',
      'documents/A.json': '{}',
    });
    expect(() => readNativeArchive(bytes)).toThrow(/Two vocabularies are named "Lex"/);
  });

  // The import maps each archive document id to the document it makes, so
  // two documents sharing one, or one without any, would be taken for each
  // other by the references that name them.
  it('refuses a document with no id, and two documents with one id', () => {
    const manifest = {
      ...MANIFEST,
      documents: [
        { id: 'd1', name: 'A', file: 'documents/A.json' },
        { id: 'd2', name: 'B', file: 'documents/B.json' },
      ],
    };
    const archive = (a, b) =>
      zipOf({
        'project.json': JSON.stringify(manifest),
        'vocabularies/Lex.json': '{}',
        'documents/A.json': JSON.stringify(a),
        'documents/B.json': JSON.stringify(b),
      });
    expect(() => readNativeArchive(archive({ id: 'd1' }, { id: 'd1' }))).toThrow(
      'Two documents in the archive have the id "d1".',
    );
    expect(() => readNativeArchive(archive({ id: 'd1' }, { name: 'B' }))).toThrow(
      'The document in documents/B.json has no id.',
    );
    expect(() => readNativeArchive(archive({ id: 'd1' }, { id: '' }))).toThrow(ArchiveError);
    // A reference names an id as a string, so 7 and "7" are one.
    expect(() => readNativeArchive(archive({ id: 7 }, { id: '7' }))).toThrow(
      'Two documents in the archive have the id "7".',
    );
    expect(readNativeArchive(archive({ id: 'd1' }, { id: 'd2' })).documents).toHaveLength(2);
  });

  it('rejects non-zips, foreign zips, and unsupported versions', () => {
    expect(() => readNativeArchive(new Uint8Array([1, 2, 3]))).toThrow(ArchiveError);
    expect(() => readNativeArchive(zipOf({ 'x.txt': 'hi' }))).toThrow(
      /project\.json file is missing/,
    );
    expect(() => readNativeArchive(zipOf({ 'project.json': '{"format":"other"}' }))).toThrow(
      /Unrecognized format/,
    );
    expect(() =>
      readNativeArchive(zipOf({ 'project.json': '{"format":"plaid-igt","formatVersion":2}' })),
    ).toThrow(/Unsupported formatVersion 2/);
    expect(() => readNativeArchive(zipOf({ 'project.json': JSON.stringify(MANIFEST) }))).toThrow(
      /entry missing: vocabularies\/Lex\.json/,
    );
  });
});
