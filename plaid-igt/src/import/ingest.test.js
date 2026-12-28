import { describe, it, expect } from 'vitest';
import { fakeClient, refusal } from '../../../plaid-client-js/src/testing.js';
import { isRecorded } from '../../../plaid-convert/src/igt/import/rulesAfter.js';
import { DEFAULT_INGEST_BYTES } from './ingestParts.js';
import { DocumentTooLarge, ingestLimitsFor, ingestStructure, splitForIngest } from './ingest.js';
import { runPlannedImport } from './runProjectImport.js';
import { ImportCancelled } from './stamps.js';
import { tm } from '@ui/lib/i18n.js';

const document = (id, size = 10) => ({ id, name: id, textLayers: [], filler: 'x'.repeat(size) });

const structure = (documents, extra = {}) => ({
  project: { id: 'p', name: 'P', config: { igt: { initialized: true } }, textLayers: [] },
  documents,
  media: [],
  warnings: [{ text: 'read warning', document: null }],
  results: { imported: documents.length, recordingsAdded: 0 },
  ...extra,
});

// The writes a fake client was asked for, the operation it opened aside.
const writes = (client) => client.calls.map((c) => c.kind).filter((k) => k !== 'beginOperation');

const OPERATION = { label: 'Import ELAN corpus', kind: 'import', ref: 'format:elan' };

describe('splitForIngest', () => {
  it('sends one document a request, the first with the project, the later ones naming it by id', () => {
    const parts = splitForIngest(structure([document('a'), document('b'), document('c')]));
    expect(parts.map((p) => (p.documents || []).map((d) => d.id))).toEqual([['a'], ['b'], ['c']]);
    expect(parts[0].project.name).toBe('P');
    expect(parts[1].project).toEqual({ id: 'p' });
    // What core does not read stays on the client.
    expect(Object.keys(parts[0]).sort()).toEqual(['documents', 'project']);
  });

  it('sends a whole document in one request, however large, within the route’s cap', () => {
    const parts = splitForIngest(structure([document('a', 5_000_000)]));
    expect(parts).toHaveLength(1);
  });

  it('refuses a document past the cap before anything is sent, naming it', () => {
    const big = structure([document('a', 50), document('b', 5000)]);
    expect(() => splitForIngest(big, { maxBytes: 1000 })).toThrow(DocumentTooLarge);
    try {
      splitForIngest(big, { maxBytes: 1000 });
    } catch (e) {
      expect(e.documents).toEqual(['b']);
      // Said the same in the app and the converter, which imports nothing (H-PAGE-5).
      expect(e.message).toBe('“b” is too long. Split it into smaller documents.');
    }
  });

  it('measures a request in UTF-8 bytes, not characters', () => {
    // Meitei Mayek: three bytes a character in UTF-8. 600 characters fit
    // 1,000 by characters, not by bytes.
    const docs = [{ ...document('a'), filler: '\uABC0'.repeat(600) }];
    expect(() => splitForIngest(structure(docs), { maxBytes: 1000 })).toThrow(DocumentTooLarge);
    expect(splitForIngest(structure(docs), { maxBytes: 3000 })).toHaveLength(1);
  });

  it('deletes each replaced document in the request of its own replacement, so a stop leaves the rest as they were (RP36 H2)', () => {
    const parts = splitForIngest({
      project: { id: 'p' },
      deletedDocuments: ['old-a', 'old-c', 'gone'],
      replaces: { a: ['old-a'], c: ['old-c'] },
      documents: [document('a'), document('b'), document('c')],
    });
    expect(parts.map((p) => p.deletedDocuments ?? [])).toEqual([['gone', 'old-a'], [], ['old-c']]);
    expect(parts.map((p) => p.documents.map((d) => d.id))).toEqual([['a'], ['b'], ['c']]);
    // The plan's own key stays on the client.
    expect(parts.some((p) => 'replaces' in p)).toBe(false);
  });

  it('sends nothing for an addition that writes nothing', () => {
    expect(splitForIngest({ project: { id: 'p' }, documents: [], deletedDocuments: [] })).toEqual(
      [],
    );
    expect(splitForIngest({ project: { id: 'p' }, deletedDocuments: ['d'] })).toHaveLength(1);
  });

  it("reads the route's cap, else the server's, less room", () => {
    expect(ingestLimitsFor({ jsonBodyBytes: 1000, importBodyBytes: 2000 })).toEqual({
      maxBytes: 1800,
    });
    expect(ingestLimitsFor({ jsonBodyBytes: 1000 })).toEqual({ maxBytes: 900 });
    expect(ingestLimitsFor(null)).toEqual({ maxBytes: DEFAULT_INGEST_BYTES });
  });
});

describe('runPlannedImport', () => {
  it('writes a project of one document in one request with no import record, as one operation', async () => {
    const client = fakeClient();
    const out = await runPlannedImport({
      client,
      kind: 'ELAN',
      structure: structure([document('a')]),
      operation: OPERATION,
    });
    expect(writes(client)).toEqual(['imports.ingest']);
    expect(
      client.calls.find((c) => c.kind === 'imports.ingest').args[0].project.config.igt.import,
    ).toBeUndefined();
    expect(client.operations).toEqual([
      { message: 'Import ELAN corpus', kind: 'import', ref: 'format:elan' },
    ]);
    expect(out).toMatchObject({ projectId: 'p', cleared: true });
    expect(out.result).toMatchObject({ imported: 1, warnings: ['read warning'] });
  });

  it('carries the import record in the first of several requests and clears it after the last', async () => {
    let created = null;
    const client = fakeClient({
      answer: ({ kind }) =>
        kind === 'projects.get'
          ? { id: 'p', config: { igt: { import: { kind: 'ELAN' } } } }
          : undefined,
    });
    const out = await runPlannedImport({
      client,
      kind: 'ELAN',
      source: 'x.eaf',
      structure: structure([document('a', 500), document('b', 500)]),
      operation: OPERATION,
      onProjectCreated: (id) => {
        created = id;
      },
    });
    const ingests = client.calls.filter((c) => c.kind === 'imports.ingest');
    expect(ingests).toHaveLength(2);
    expect(ingests[0].args[0].project.config.igt).toMatchObject({
      initialized: true,
      import: { kind: 'ELAN', source: 'x.eaf', vocabsMade: [] },
    });
    expect(created).toBe('p');
    expect(writes(client)).toContain('projects.deleteConfig');
    expect(out.cleared).toBe(true);
  });

  it('tells the project only once it exists: a first request refused leaves nothing to name', async () => {
    let created = null;
    const client = fakeClient({
      answer: ({ kind }) => {
        if (kind === 'imports.ingest') throw Object.assign(new Error('refused'), { status: 422 });
        return undefined;
      },
    });
    await expect(
      runPlannedImport({
        client,
        kind: 'ELAN',
        structure: structure([document('a', 500), document('b', 500)]),
        operation: OPERATION,
        onProjectCreated: (id) => {
          created = id;
        },
      }),
    ).rejects.toThrow('refused');
    expect(created).toBeNull();
  });
});

describe('a project made in one request', () => {
  it('is named to the screen as soon as it lands', async () => {
    let created = null;
    const client = fakeClient();
    await runPlannedImport({
      client,
      kind: 'ELAN',
      structure: structure([document('a')]),
      operation: OPERATION,
      onProjectCreated: (id) => {
        created = id;
      },
    });
    expect(created).toBe('p');
  });

  it('finishes when stopped during the recordings, saying how many were not added', async () => {
    const stop = new AbortController();
    const client = fakeClient({
      answer: ({ kind }) => {
        if (kind === 'imports.ingest') stop.abort();
        return undefined;
      },
    });
    const file = new File([new Uint8Array([1])], 'a.wav');
    const out = await runPlannedImport({
      client,
      kind: 'ELAN',
      structure: structure([document('a')], {
        media: [
          { documentId: 'a', name: 'A', file },
          { documentId: 'a', name: 'A2', file },
        ],
      }),
      operation: OPERATION,
      signal: stop.signal,
    });
    expect(out.result.stopped).toBe(true);
    // A failure, not a notice: the documents lack their recordings.
    expect(out.result.failures).toEqual(['2 recordings not added.']);
    expect(out.result.warnings).not.toContain('2 recordings not added.');
    // The record went with the request, since recordings were to follow,
    // and is cleared once the run is done, a stop included.
    const [sent] = client.calls.filter((c) => c.kind === 'imports.ingest');
    expect(sent.args[0].project.config.igt.import).toMatchObject({ kind: 'ELAN' });
    expect(writes(client)[0]).toBe('imports.ingest');
    expect(writes(client).at(-1)).toBe('projects.deleteConfig');
    expect(out.cleared).toBe(true);
  });

  it('carries the record when rules follow, and clears it after them and the recordings', async () => {
    const client = fakeClient({
      answer: ({ kind }) =>
        kind === 'projects.get' ? { id: 'p', config: {}, textLayers: [], vocabs: [] } : undefined,
    });
    const file = new File([new Uint8Array([1])], 'a.wav');
    const out = await runPlannedImport({
      client,
      kind: 'Plaid IGT archive',
      structure: structure([document('a')], {
        rulesAfter: { igt: { repair: false } },
        media: [{ documentId: 'a', name: 'A', file }],
      }),
      operation: OPERATION,
    });
    const kinds = writes(client);
    const [sent] = client.calls.filter((c) => c.kind === 'imports.ingest');
    expect(sent.args[0].project.config.igt.import).toMatchObject({ kind: 'Plaid IGT archive' });
    expect(kinds.indexOf('documents.uploadMedia')).toBeGreaterThan(0);
    expect(kinds.at(-1)).toBe('projects.deleteConfig');
    expect(out.cleared).toBe(true);
  });

  it('leaves the record when the run ends before the rules (a closed tab), so the project does not open', async () => {
    const client = fakeClient({
      answer: ({ kind }) => {
        if (kind === 'projects.get') throw new Error('the tab closed');
        return undefined;
      },
    });
    // declareIgtRules reads the project first: the read fails and the rules
    // are a warning, and the clear (which reads it too) fails, so the record
    // stays and the run says it was not cleared.
    const out = await runPlannedImport({
      client,
      kind: 'Plaid IGT archive',
      structure: structure([document('a')], { rulesAfter: { igt: { repair: false } } }),
      operation: OPERATION,
    });
    const [sent] = client.calls.filter((c) => c.kind === 'imports.ingest');
    expect(sent.args[0].project.config.igt.import).toBeTruthy();
    expect(writes(client)).not.toContain('projects.deleteConfig');
    expect(out.cleared).toBe(false);
  });
});

describe('ingestStructure', () => {
  const wav = (name) => new File([new Uint8Array([1, 2, 3])], name);

  it('uploads each recording after the documents, a failed one a failure', async () => {
    const warned = [];
    const client = fakeClient({
      answer: ({ kind, args }) => {
        if (kind === 'documents.uploadMedia' && args[0] === 'b') throw new Error('too large');
        return undefined;
      },
    });
    const s = structure([document('a'), document('b')], {
      media: [
        { documentId: 'a', name: 'A', file: wav('a.wav') },
        { documentId: 'b', name: 'B', file: wav('b.wav') },
      ],
    });
    const out = await ingestStructure(client, s, {
      operation: OPERATION,
      onWarning: (text, { document: d, failed }) => warned.push([d, text, failed]),
    });
    expect(writes(client)).toEqual([
      'imports.ingest',
      'imports.ingest',
      'documents.uploadMedia',
      'documents.uploadMedia',
    ]);
    expect(warned).toHaveLength(1);
    expect(warned[0][0]).toBe('B');
    expect(tm(warned[0][1])).toMatch(/media upload failed/);
    expect(warned[0][2]).toBe(true);
    expect(out.failures).toHaveLength(1);
    expect(out.warnings).toEqual([]);
  });

  it('gives a kept document its recording, mixed from several, and counts it', async () => {
    const client = fakeClient();
    const mix = async (tracks) => wav(`mix of ${tracks.length}`);
    const s = {
      project: { id: 'p' },
      documents: [],
      media: [
        {
          documentId: 'old',
          name: 'Old',
          existing: true,
          tracks: [
            { file: wav('l.wav'), offset: 0, speaker: 'L' },
            { file: wav('r.wav'), offset: 0, speaker: 'R' },
          ],
        },
      ],
    };
    const out = await ingestStructure(client, s, { operation: OPERATION, mix });
    expect(writes(client)).toEqual(['documents.uploadMedia', 'documents.patchMetadata']);
    expect(out.recordingsAdded).toBe(1);
  });

  // A client whose upload goes as the test says: `upload({onProgress, signal})`.
  const uploading = (upload) => {
    const client = fakeClient();
    client.documents.uploadMedia = (id, _file, _audit, options) => upload(options, id);
    return client;
  };
  // An upload that sends its first bytes and then waits, as xhrSend does,
  // for its signal.
  const heldUpload = ({ onProgress, signal }) =>
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      onProgress({ loaded: 1, total: 10 });
    });
  const twoRecordings = () =>
    structure([document('a'), document('b')], {
      media: [
        { documentId: 'a', name: 'A', file: wav('a.wav') },
        { documentId: 'b', name: 'B', file: wav('b.wav') },
      ],
    });

  it('tells the bytes of a recording as it goes up, then that it is checked', async () => {
    const seen = [];
    const client = uploading(async ({ onProgress }) => {
      onProgress({ loaded: 4, total: 10 });
      onProgress({ loaded: 10, total: 10 });
    });
    await ingestStructure(
      client,
      structure([document('a')], {
        media: [{ documentId: 'a', name: 'A', file: wav('a.wav') }],
      }),
      { operation: OPERATION, onProgress: (p) => p.phase === 'media' && seen.push(p) },
    );
    const at = { phase: 'media', index: 0, total: 1, doc: 'A' };
    expect(seen).toEqual([
      { ...at, step: 'Uploading media' },
      { ...at, step: 'Uploading media', bytes: { loaded: 4, total: 10 } },
      { ...at, step: 'Checking recording', bytes: { loaded: 10, total: 10 } },
    ]);
  });

  it('cuts the upload off when stopped during it, and counts it with those not sent', async () => {
    const stop = new AbortController();
    const sent = [];
    const client = uploading((options, id) => {
      sent.push(id);
      return heldUpload(options);
    });
    const out = await ingestStructure(client, twoRecordings(), {
      operation: OPERATION,
      signal: stop.signal,
      onProgress: (p) => p.bytes && queueMicrotask(() => stop.abort()),
    });
    expect(sent).toEqual(['a']);
    expect(out.stopped).toBe(true);
    expect(out.documents).toHaveLength(2);
    expect(out.failures).toEqual(['2 recordings not added.']);
  });

  it('lets a recording that is all up land when stopped, and sends no more', async () => {
    const stop = new AbortController();
    const client = uploading(async ({ onProgress, signal }) => {
      onProgress({ loaded: 10, total: 10 });
      stop.abort();
      await new Promise((r) => setTimeout(r));
      if (signal.aborted) throw signal.reason;
    });
    const out = await ingestStructure(client, twoRecordings(), {
      operation: OPERATION,
      signal: stop.signal,
    });
    expect(out.stopped).toBe(true);
    expect(out.failures).toEqual(['1 recording not added.']);
  });

  it('mixes no further once stopped', async () => {
    const stop = new AbortController();
    const client = fakeClient();
    const s = structure([document('a')], {
      media: [
        {
          documentId: 'a',
          name: 'A',
          tracks: [{ file: wav('l.wav') }, { file: wav('r.wav') }],
        },
      ],
    });
    const out = await ingestStructure(client, s, {
      operation: OPERATION,
      signal: stop.signal,
      mix: async (_tracks, { signal }) => {
        stop.abort();
        signal.throwIfAborted();
      },
    });
    expect(out.failures).toEqual(['1 recording not added.']);
    expect(writes(client)).toEqual(['imports.ingest']);
  });

  describe("the project's files", () => {
    const blob = (text) => new TextEncoder().encode(text);
    // A client that stores each file under the name a server would.
    const filesClient = (answer = () => undefined) =>
      fakeClient({
        answer: (request) => {
          const refused = answer(request);
          if (refused !== undefined) return refused;
          const { kind, args } = request;
          if (kind !== 'files.create') return undefined;
          return { id: args[2].id, name: args[2].name.replaceAll('%22', '"') };
        },
      });
    const run = (client, extra, opts = {}) =>
      ingestStructure(client, structure([document('a')], extra), {
        operation: OPERATION,
        ...opts,
      });

    it('go up after the recordings, each under its planned id, in one count with them', async () => {
      const seen = new Set();
      const client = filesClient();
      const out = await run(
        client,
        {
          media: [{ documentId: 'a', name: 'A', file: wav('a.wav') }],
          files: [
            { id: 'f1', name: 'one.txt', type: 'text/plain', bytes: blob('1') },
            { id: 'f2', name: 'one.txt', type: 'text/plain', bytes: blob('2') },
          ],
        },
        { onProgress: (p) => p.phase === 'media' && seen.add(`${p.index}/${p.total} ${p.doc}`) },
      );
      expect(writes(client)).toEqual([
        'imports.ingest',
        'documents.uploadMedia',
        'files.create',
        'files.create',
      ]);
      const made = client.calls.filter((c) => c.kind === 'files.create');
      expect(made.map((c) => [c.args[0], c.args[2].id, c.args[2].name])).toEqual([
        ['p', 'f1', 'one.txt'],
        ['p', 'f2', 'one.txt'],
      ]);
      expect([...seen]).toEqual(['0/3 A', '1/3 one.txt', '2/3 one.txt']);
      expect(out.failures).toEqual([]);
      expect(client.operations).toHaveLength(1);
    });

    it('that fail are named one line each, and the rest go up', async () => {
      const client = filesClient(({ kind, args }) => {
        if (kind === 'files.create' && args[2].id === 'f1') {
          throw refusal(413, { error: 'too large', maxBytes: 1048576 });
        }
        if (kind === 'files.create' && args[2].id === 'f2') {
          throw refusal(400, { error: 'The file is empty.' });
        }
        return undefined;
      });
      const files = ['f1', 'f2', 'f3'].map((id) => ({ id, name: `${id}.txt`, bytes: blob('x') }));
      const out = await run(client, { files });
      expect(out.failures.map((f) => tm(f))).toEqual([
        expect.stringMatching(/^"f1\.txt": file not added\. The file is over the .*limit\.$/),
        '"f2.txt": file not added. The file is empty.',
      ]);
      expect(out.stopped).toBe(false);
      expect(writes(client).filter((k) => k === 'files.create')).toHaveLength(3);
    });

    it('and a recording the project has no room for are not sent, and say how much is used', async () => {
      const client = filesClient(({ kind }) =>
        kind === 'projects.get'
          ? { fileUsage: { usedBytes: 1_200_000_000, maxBytes: 1_200_000_002 } }
          : undefined,
      );
      const out = await run(client, {
        media: [{ documentId: 'a', name: 'A', file: wav('a.wav') }],
        files: [
          { id: 'f1', name: 'big.txt', bytes: blob('xyz') },
          { id: 'f2', name: 'ok.txt', bytes: blob('x') },
        ],
      });
      const reason = "Over the project's file limit (1.2 GB of 1.2 GB used).";
      expect(out.failures.map((f) => tm(f))).toEqual([
        expect.stringContaining(reason),
        `"big.txt": file not added. ${reason}`,
      ]);
      expect(writes(client)).toEqual(['imports.ingest', 'files.create']);
    });

    it('are read one at a time, each only once the one before it is up', async () => {
      const order = [];
      const client = filesClient(({ kind, args }) => {
        if (kind === 'files.create') order.push(`sent ${args[2].id}`);
        return undefined;
      });
      const files = ['f1', 'f2', 'f3'].map((id) => ({
        id,
        name: `${id}.txt`,
        load: async () => {
          order.push(`read ${id}`);
          if (id === 'f2') throw new Error('gone');
          return new Blob([id]);
        },
      }));
      const out = await run(client, { files });
      expect(order).toEqual(['read f1', 'sent f1', 'read f2', 'read f3', 'sent f3']);
      expect(out.failures).toEqual([
        '"f2.txt": the file could not be read from the original project. gone',
      ]);
    });

    it('left out by a stop are counted, with the recordings a line of their own', async () => {
      const stop = new AbortController();
      const client = filesClient(({ kind }) => {
        if (kind === 'files.create') stop.abort();
        return undefined;
      });
      const files = ['f1', 'f2', 'f3'].map((id) => ({ id, name: id, bytes: blob('x') }));
      const out = await run(client, { files }, { signal: stop.signal });
      expect(out.stopped).toBe(true);
      expect(out.failures.map((f) => tm(f)).at(-1)).toMatch(/^[23] files not added\.$/);

      const before = new AbortController();
      const none = filesClient(({ kind }) => {
        if (kind === 'documents.uploadMedia') before.abort();
        return undefined;
      });
      const media = [1, 2].map((n) => ({ documentId: 'a', name: `A${n}`, file: wav('a.wav') }));
      const early = await run(none, { media, files }, { signal: before.signal });
      expect(writes(none)).not.toContain('files.create');
      expect(early.failures.at(-1)).toBe('3 files not added.');
    });

    it('and the recordings are renamed where an upload cannot give the name', async () => {
      const client = filesClient(({ kind }) =>
        kind === 'files.list'
          ? {
              entries: [{ id: 'r', name: 'a.wav', document: { id: 'a', name: 'A' } }],
              nextCursor: null,
            }
          : undefined,
      );
      const out = await run(client, {
        media: [{ documentId: 'a', name: 'A', file: wav('a.wav'), storedName: 'Interview' }],
        files: [{ id: 'f1', name: '100%22.txt', bytes: blob('x') }],
      });
      const renamed = client.calls.filter((c) => c.kind === 'files.rename');
      expect(renamed.map((c) => c.args.slice(0, 2))).toEqual([
        ['r', 'Interview'],
        ['f1', '100%22.txt'],
      ]);
      expect(out.failures).toEqual([]);
    });

    it('keep the import record until they are up', () => {
      expect(isRecorded(structure([document('a')]), [{}])).toBe(false);
      expect(isRecorded(structure([document('a')], { files: [{ id: 'f' }] }), [{}])).toBe(true);
    });
  });

  it('stops before the next request when asked', async () => {
    const client = fakeClient();
    await expect(
      ingestStructure(client, structure([document('a')]), {
        operation: OPERATION,
        signal: AbortSignal.abort(),
      }),
    ).rejects.toBeInstanceOf(ImportCancelled);
    expect(writes(client)).toEqual([]);
  });
});

describe('a plan with a lexicon', () => {
  const item = (i) => ({ id: `e${i}`, form: 'x'.repeat(100) });
  const withLexicon = (n, documents = [document('a')]) =>
    structure(documents, {
      project: {
        id: 'p',
        name: 'P',
        textLayers: [],
        vocabs: [
          {
            id: 'v',
            name: 'Lex',
            items: Array.from({ length: n }, (_, i) => item(i)),
            comments: [{ id: 'c', entityType: 'vocab-item', entityId: 'e0', body: 'hm' }],
          },
          { id: 'q', link: true },
        ],
        guidelines: [{ id: 'g', title: 'T' }],
      },
    });

  it('goes with the first document when they fit together', () => {
    const parts = splitForIngest(withLexicon(10));
    expect(parts).toHaveLength(1);
    expect(parts[0].project.vocabs[0].items).toHaveLength(10);
    expect(parts[0].documents.map((d) => d.id)).toEqual(['a']);
  });

  it('goes alone when it does not fit with the first document, and is cut when it does not fit at all', () => {
    const parts = splitForIngest(withLexicon(100, [document('a', 3000)]), { maxBytes: 4000 });
    // The project part with no entries, then the entries in requests of
    // what fits, then the comments on them, then the document.
    expect(parts[0].project.name).toBe('P');
    expect(parts[0].project.vocabs.map((v) => [v.id, v.items])).toEqual([
      ['v', undefined],
      ['q', undefined],
    ]);
    const entryParts = parts.filter((p) => p.project.vocabs?.[0]?.items);
    expect(entryParts.length).toBeGreaterThan(1);
    expect(entryParts.flatMap((p) => p.project.vocabs[0].items).map((it) => it.id)).toEqual(
      Array.from({ length: 100 }, (_, i) => `e${i}`),
    );
    for (const p of entryParts) {
      expect(p.project).toEqual({ id: 'p', vocabs: [{ id: 'v', items: expect.any(Array) }] });
      expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThanOrEqual(4000);
    }
    expect(parts.at(-2).project.vocabs[0]).toEqual({
      id: 'v',
      comments: [{ id: 'c', entityType: 'vocab-item', entityId: 'e0', body: 'hm' }],
    });
    expect(parts.at(-1)).toEqual({ project: { id: 'p' }, documents: [document('a', 3000)] });
  });

  it('keeps a borrowed vocabulary borrowed in every request its entries are cut into', () => {
    const plan = withLexicon(0, [document('a', 1000)]);
    plan.project.vocabs[1] = {
      id: 'q',
      link: true,
      items: Array.from({ length: 50 }, (_, i) => item(i)),
    };
    const parts = splitForIngest(plan, { maxBytes: 3000 });
    const borrowed = parts.filter((p) => p.project.vocabs?.some((v) => v.id === 'q'));
    expect(borrowed.length).toBeGreaterThan(2);
    for (const p of borrowed) expect(p.project.vocabs.find((v) => v.id === 'q').link).toBe(true);
    expect(borrowed.flatMap((p) => p.project.vocabs[0].items || []).length).toBe(50);
  });

  it('carries the record naming the vocabularies it makes and the entries it adds, and marks each', async () => {
    const client = fakeClient();
    const plan = withLexicon(2, [document('a'), document('b')]);
    // Three entries added to the borrowed one, all in the first request.
    plan.project.vocabs[1] = { id: 'q', link: true, items: [item(7), item(8), item(9)] };
    plan.results.entriesAdded = { q: 3 };
    await runPlannedImport({
      client,
      kind: 'FLEx',
      structure: plan,
      operation: OPERATION,
      limits: { maxBytes: DEFAULT_INGEST_BYTES },
    });
    const [first] = client.calls.filter((c) => c.kind === 'imports.ingest');
    const sent = first.args[0];
    expect(sent.project.config.igt.import).toMatchObject({
      kind: 'FLEx',
      vocabsMade: ['v'],
      entriesAdded: { q: 3 },
    });
    expect(sent.project.vocabs[0].config.igt.import).toEqual({ projectId: 'p' });
    expect(sent.project.vocabs[1]).toEqual({
      id: 'q',
      link: true,
      items: [item(7), item(8), item(9)],
    });
  });
});
