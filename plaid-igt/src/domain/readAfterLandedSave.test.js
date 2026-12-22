// The read of the document after a write that has landed fails once. The
// write is stored, so it is not said to have failed: the document is read
// again once the queue has drained (RV-TWO L1).
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, makeFakeClient, resetIds, makeIgtDoc } from './test-helpers.js';
import { digestOf, segmentServer } from '../test/segmentServer.js';

const token = (id, begin, end) => ({ id, text: 'text-1', begin, end, metadata: {} });
const glossLayer = (raw) =>
  raw.textLayers[0].tokenLayers.flatMap((l) => l.spanLayers || []).find((l) => l.name === 'Gloss');
const failure = { status: 500, method: 'GET' };

beforeEach(() => resetIds());

describe('a Baseline save while someone else wrote, the read after it failing once', () => {
  function open() {
    const raw = buildRawDoc({
      body: 'one two',
      words: [token('w-1', 0, 3), token('w-2', 4, 7)],
      morphemes: [token('m-1', 0, 3), token('m-2', 4, 7)],
    });
    glossLayer(raw).spans = [{ id: 'g-1', value: 'old', tokens: ['m-1'], metadata: {} }];
    const server = segmentServer(raw);
    server.client.strictModeDocumentId = raw.id;
    const doc = makeIgtDoc({
      raw: { ...structuredClone(server.stored), version: server.version },
      client: server.client,
      user: { id: 'a' },
    });
    doc._writes._retryDelay = () => 2;
    const errors = [];
    doc.onError = (message, err, label) => errors.push(label ?? message);
    server.otherRevalues('g-1', 'BEN');
    const get = server.client.documents.get;
    server.client.documents.get = async () => {
      server.client.documents.get = get;
      throw Object.assign(new Error('HTTP 500'), failure);
    };
    return { server, doc, errors };
  }
  const save = (doc) =>
    doc.editBaselineText({
      base: 'one two',
      digest: digestOf('one two'),
      gaps: [{ start: 7, end: 7, value: ' fin' }],
    });

  it('has landed, and shows what they wrote', async () => {
    const { server, doc, errors } = open();
    expect(await save(doc)).toBe(true);
    expect(errors).toEqual([]);
    expect(server.body).toBe('one two fin');
    expect(doc.body).toBe('one two fin');
    expect(glossLayer(doc.raw).spans[0].value).toBe('BEN');
  });

  it('leaves an edit made behind it refused over what they wrote', async () => {
    const { server, doc } = open();
    const saved = save(doc);
    const behind = doc.cellWrite(() =>
      doc.resendsByEntity(() => doc.updateMorphemeSpan('m-1', 'Gloss', 'ANA')),
    );
    expect(await saved).toBe(true);
    expect(await behind).toMatchObject({ landed: false, status: 409 });
    await doc.whenSaved();
    expect(glossLayer(server.stored).spans[0].value).toBe('BEN');
    expect(glossLayer(doc.raw).spans[0].value).toBe('BEN');
  });
});

// A client whose recording writes bring the version of someone else's write
// with their own, and whose first `fails` reads of the document fail.
function recording(raw, stored, fails) {
  const client = makeFakeClient({ reloadDoc: { ...stored, version: 3 } });
  client.strictModeDocumentId = raw.id;
  client.documentVersions = { [raw.id]: 1 };
  for (const kind of ['uploadMedia', 'deleteMedia']) {
    const write = client.documents[kind];
    client.documents[kind] = async (...args) => {
      const answer = await write(...args);
      client.documentVersions = { [raw.id]: 3 };
      return answer;
    };
  }
  const get = client.documents.get;
  let reads = 0;
  client.documents.get = async (...args) => {
    reads += 1;
    if (reads <= fails) throw Object.assign(new Error('HTTP 500'), failure);
    return get(...args);
  };
  const doc = makeIgtDoc({ raw: { ...raw, version: 1 }, client });
  doc._writes._retryDelay = () => 2;
  const errors = [];
  doc.onError = (message, err, label) => errors.push(label ?? message);
  return { doc, errors };
}
const URL = '/api/v1/documents/doc-1/media?v=1-4';

describe('a recording, the reads after it failing', () => {
  it('deleted: not said to have failed', async () => {
    const raw = { ...buildRawDoc(), mediaUrl: URL };
    const { doc, errors } = recording(raw, buildRawDoc(), 1);
    expect(await doc.deleteMedia()).toBe(true);
    expect(errors).toEqual([]);
    expect(doc.document.mediaUrl ?? null).toBeNull();
  });

  it('uploaded: not said to have failed, and shown once a read lands', async () => {
    const { doc, errors } = recording(buildRawDoc(), { ...buildRawDoc(), mediaUrl: URL }, 2);
    expect(await doc.uploadMedia(new Blob(['x']))).toBe(true);
    expect(errors).toEqual([]);
    expect(doc.document.mediaUrl).toBe(URL);
  });
});
