import { describe, it, expect } from 'vitest';
import { fakeClient } from '../../../plaid-client-js/src/testing.js';
import {
  DEFAULT_INGEST_BYTES,
  DEFAULT_INGEST_ROWS,
  DocumentTooLarge,
  ingestLimitsFor,
  ingestStructure,
  rowsOf,
  splitForIngest,
} from './ingest.js';
import { runPlannedImport } from './runProjectImport.js';
import { ImportCancelled } from './stamps.js';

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
  it('sends a structure that fits as one request', () => {
    const parts = splitForIngest(structure([document('a'), document('b')]));
    expect(parts).toHaveLength(1);
    expect(parts[0].documents.map((d) => d.id)).toEqual(['a', 'b']);
    // What core does not read stays on the client.
    expect(Object.keys(parts[0]).sort()).toEqual(['documents', 'project']);
  });

  it('cuts between documents past the size, the later ones naming the project by id', () => {
    const parts = splitForIngest(
      structure([document('a', 500), document('b', 500), document('c', 500)]),
      { maxBytes: 1200 },
    );
    expect(parts.map((p) => (p.documents || []).map((d) => d.id))).toEqual([['a', 'b'], ['c']]);
    expect(parts[1].project).toEqual({ id: 'p' });
  });

  it('refuses a document past the size before anything is sent, naming it', () => {
    const big = structure([document('a', 50), document('b', 5000)]);
    expect(() => splitForIngest(big, { maxBytes: 1000 })).toThrow(DocumentTooLarge);
    try {
      splitForIngest(big, { maxBytes: 1000 });
    } catch (e) {
      expect(e.documents).toEqual(['b']);
      expect(e.message).toContain('b');
    }
  });

  // A document with `n` tokens on one layer: rowsOf counts it, its text and those.
  const withTokens = (id, n) => ({
    id,
    name: id,
    textLayers: [
      {
        id: 't',
        text: { id: `x${id}`, body: 'ab' },
        tokenLayers: [
          {
            id: 'k',
            tokens: Array.from({ length: n }, (_, i) => ({ id: `${id}${i}`, begin: 0, end: 1 })),
          },
        ],
      },
    ],
  });

  it('cuts between documents past the row budget, and refuses a document past it alone', () => {
    expect(rowsOf(withTokens('a', 10))).toBe(12);
    const docs = [withTokens('a', 10), withTokens('b', 10), withTokens('c', 10)];
    const parts = splitForIngest(structure(docs), { maxRows: 30 });
    expect(parts.map((p) => (p.documents || []).map((d) => d.id))).toEqual([['a', 'b'], ['c']]);
    expect(() => splitForIngest(structure([withTokens('a', 40)]), { maxRows: 30 })).toThrow(
      DocumentTooLarge,
    );
  });

  it('measures a request in UTF-8 bytes, not characters', () => {
    // Meitei Mayek: three bytes a character in UTF-8.
    const text = '\uABC0'.repeat(400);
    const docs = ['a', 'b'].map((id) => ({ ...document(id), filler: text }));
    // 400 characters, 1,200 bytes each: two do not fit in 2,000 bytes.
    const parts = splitForIngest(structure(docs), { maxBytes: 2000 });
    expect(parts.map((p) => (p.documents || []).map((d) => d.id))).toEqual([['a'], ['b']]);
  });

  it('sends nothing for an addition that writes nothing', () => {
    expect(splitForIngest({ project: { id: 'p' }, documents: [], deletedDocuments: [] })).toEqual(
      [],
    );
    expect(splitForIngest({ project: { id: 'p' }, deletedDocuments: ['d'] })).toHaveLength(1);
  });

  it("reads the server's cap, less room, and its row budget", () => {
    expect(ingestLimitsFor({ jsonBodyBytes: 1000, importRows: 50 })).toEqual({
      maxBytes: 900,
      maxRows: 50,
    });
    expect(ingestLimitsFor(null)).toEqual({
      maxBytes: DEFAULT_INGEST_BYTES,
      maxRows: DEFAULT_INGEST_ROWS,
    });
  });
});

describe('runPlannedImport', () => {
  it('writes a project that fits in one request with no import record, as one operation', async () => {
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
      limits: { maxBytes: 700 },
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
        limits: { maxBytes: 700 },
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
    let stop = false;
    const client = fakeClient({
      answer: ({ kind }) => {
        if (kind === 'imports.ingest') stop = true;
        return undefined;
      },
    });
    const file = new File([new Uint8Array([1])], 'a.wav');
    const out = await runPlannedImport({
      client,
      kind: 'ELAN',
      structure: structure([document('a'), document('b')], {
        media: [
          { documentId: 'a', name: 'A', file },
          { documentId: 'b', name: 'B', file },
        ],
      }),
      operation: OPERATION,
      shouldStop: () => stop,
    });
    expect(out.result.stopped).toBe(true);
    expect(out.result.warnings).toContain('2 recordings not added.');
    expect(writes(client)).toEqual(['imports.ingest']);
  });
});

describe('ingestStructure', () => {
  const wav = (name) => new File([new Uint8Array([1, 2, 3])], name);

  it('uploads each recording after the documents, a failed one a warning', async () => {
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
      onWarning: (text, { document: d }) => warned.push([d, text]),
    });
    expect(writes(client)).toEqual([
      'imports.ingest',
      'documents.uploadMedia',
      'documents.uploadMedia',
    ]);
    expect(warned).toHaveLength(1);
    expect(warned[0][0]).toBe('B');
    expect(warned[0][1]).toMatch(/media upload failed/);
    expect(out.warnings).toHaveLength(1);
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

  it('stops before the next request when asked', async () => {
    const client = fakeClient();
    await expect(
      ingestStructure(client, structure([document('a')]), {
        operation: OPERATION,
        shouldStop: () => true,
      }),
    ).rejects.toBeInstanceOf(ImportCancelled);
    expect(writes(client)).toEqual([]);
  });
});
