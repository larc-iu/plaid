import { describe, it, expect, vi } from 'vitest';

// Copy project's read: the export's files handed to the archive reader
// without the recordings, and each recording read from the original when the
// import asks for it, tried again after a blip as the export does.

const exported = { files: [], warnings: [] };
const exportCalls = [];
vi.mock('../../export/runExport.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runExport: vi.fn(async (args) => {
    exportCalls.push(args);
    return exported;
  }),
}));

const { readProjectArchive } = await import('./copyProject.js');

const MANIFEST = {
  format: 'plaid-igt',
  formatVersion: 1,
  vocabularies: [],
  schema: {
    fields: {
      sentence: [{ name: 'Translation', trainModel: true }],
      word: [{ name: 'Gloss', trainModel: true }],
      morpheme: [],
    },
    trainSpeechModel: true,
  },
  files: [
    { id: 'f1', name: 'notes.txt', type: 'text/plain', file: 'files/notes.txt' },
    { id: 'f2', name: 'guide.pdf', type: 'application/pdf', file: 'files/guide.pdf' },
  ],
  documents: [
    {
      id: 'd1',
      name: 'A',
      file: 'documents/A.json',
      mediaFile: 'media/A',
      mediaName: 'Interview.wav',
      trainModelSide: 'held-out',
    },
    { id: 'd2', name: 'B', file: 'documents/B.json', mediaFile: null },
  ],
};

const withFiles = () => {
  exported.files = [
    { path: 'project.json', data: JSON.stringify(MANIFEST) },
    { path: 'documents/A.json', data: JSON.stringify({ id: 'orig-a' }) },
    { path: 'documents/B.json', data: JSON.stringify({ id: 'orig-b' }) },
    // What the export was given for the recording: no bytes.
    { path: 'media/A', data: new Uint8Array(0), opts: { level: 0 } },
    { path: 'files/notes.txt', data: new Uint8Array(0), opts: { level: 0 } },
    { path: 'files/guide.pdf', data: new Uint8Array(0), opts: { level: 0 } },
  ];
  exported.warnings = ['a warning'];
};

const unreachable = () => Object.assign(new Error('Failed to fetch'), { status: 0 });

describe('readProjectArchive', () => {
  it('reads the archive with no recording in it, and asks the export for none', async () => {
    withFiles();
    const client = { documents: { getMedia: vi.fn() } };
    const { archive, warnings } = await readProjectArchive({ client, project: { vocabs: [] } });
    expect(warnings).toEqual(['a warning']);
    expect(archive.documents.map((d) => d.data.id)).toEqual(['orig-a', 'orig-b']);
    expect(archive.documents.map((d) => d.mediaBytes)).toEqual([null, null]);
    expect(typeof archive.documents[0].loadMedia).toBe('function');
    expect(archive.documents[1].loadMedia).toBeUndefined();
    const args = exportCalls.at(-1);
    expect(args.zip).toBe(false);
    expect(args.scope).toEqual({ type: 'project' });
    expect(args.preset.format).toBe('plaid-igt-json');
    expect([...(await args.fetchMedia(client, 'orig-a')).bytes]).toEqual([]);
    expect(client.documents.getMedia).not.toHaveBeenCalled();
  });

  it('hands over the file each imported document came from, from its mark as read', async () => {
    withFiles();
    const { runExport } = await import('../../export/runExport.js');
    runExport.mockImplementationOnce(async (args) => {
      args.onDocument({ id: 'orig-a', metadata: { importSource: 'orig-a:a.eaf' } });
      // A copy's mark names another document, and is not its own.
      args.onDocument({ id: 'orig-b', metadata: { importSource: 'other:b.eaf' } });
      return exported;
    });
    const client = { documents: { getMedia: vi.fn() } };
    const { archive } = await readProjectArchive({ client, project: { vocabs: [] } });
    expect(archive.documents.map((d) => d.importSource ?? null)).toEqual(['a.eaf', null]);
  });

  it('switches no field on for model training, and keeps the sides set by hand', async () => {
    withFiles();
    const client = { documents: { getMedia: vi.fn() } };
    const { archive } = await readProjectArchive({ client, project: { vocabs: [] } });
    const { fields } = archive.manifest.schema;
    expect([...fields.sentence, ...fields.word].map((f) => f.trainModel)).toEqual([
      undefined,
      undefined,
    ]);
    expect(archive.manifest.schema).not.toHaveProperty('trainSpeechModel');
    expect(archive.documents[0].trainModelSide).toBe('held-out');
  });

  it("reads a recording from the original's document, named as the export names it", async () => {
    withFiles();
    const getMedia = vi
      .fn()
      .mockRejectedValueOnce(unreachable())
      .mockResolvedValueOnce(new Blob([new Uint8Array([1, 2])], { type: 'audio/wav' }));
    const client = { documents: { getMedia } };
    const { archive } = await readProjectArchive({
      client,
      project: { vocabs: [] },
      retryDelaysMs: [0, 0, 0],
    });
    const file = await archive.documents[0].loadMedia(() => {});
    expect(getMedia).toHaveBeenCalledTimes(2);
    expect(getMedia.mock.calls[0][0]).toBe('orig-a');
    expect(file.name).toBe('Interview.wav');
    expect(file.size).toBe(2);
  });

  it('reads no project file while the archive is made, and each by its id when asked', async () => {
    withFiles();
    const download = vi
      .fn()
      .mockRejectedValueOnce(unreachable())
      .mockImplementation(async (id) => new Blob([id]));
    const client = { documents: { getMedia: vi.fn() }, files: { download } };
    const { archive } = await readProjectArchive({
      client,
      project: { vocabs: [] },
      retryDelaysMs: [0, 0, 0],
    });
    expect([...(await exportCalls.at(-1).fetchFile(client, 'f1'))]).toEqual([]);
    expect(download).not.toHaveBeenCalled();
    expect(archive.files.map((f) => [f.name, f.bytes])).toEqual([
      ['notes.txt', null],
      ['guide.pdf', null],
    ]);
    expect(await (await archive.files[0].load(() => {})).text()).toBe('f1');
    expect(download.mock.calls.map(([id]) => id)).toEqual(['f1', 'f1']);
    expect(await (await archive.files[1].load(() => {})).text()).toBe('f2');
  });

  it('gives up on a recording after the tries the export makes', async () => {
    withFiles();
    const getMedia = vi.fn(async () => {
      throw unreachable();
    });
    const { archive } = await readProjectArchive({
      client: { documents: { getMedia } },
      project: { vocabs: [] },
      retryDelaysMs: [0, 0, 0],
    });
    await expect(archive.documents[0].loadMedia(() => {})).rejects.toThrow('Failed to fetch');
    expect(getMedia).toHaveBeenCalledTimes(4);
  });

  it('stops between tries when the import is stopped', async () => {
    withFiles();
    const getMedia = vi.fn(async () => {
      throw unreachable();
    });
    const { archive } = await readProjectArchive({
      client: { documents: { getMedia } },
      project: { vocabs: [] },
      retryDelaysMs: [0, 0, 0],
    });
    const stopped = new Error('stopped');
    await expect(
      archive.documents[0].loadMedia(() => {
        throw stopped;
      }),
    ).rejects.toBe(stopped);
    expect(getMedia).toHaveBeenCalledTimes(1);
  });

  it('refuses two vocabularies of one name in its own words, before reading', async () => {
    const before = exportCalls.length;
    await expect(
      readProjectArchive({
        client: {},
        project: { vocabs: [{ name: 'Lex' }, { name: 'Other' }, { name: 'Lex' }] },
      }),
    ).rejects.toThrow('Two vocabularies are named "Lex". Rename one to copy the project.');
    expect(exportCalls.length).toBe(before);
  });
});
