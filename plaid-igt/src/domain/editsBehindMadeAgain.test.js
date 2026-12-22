// The edits waiting behind a Media row save that is refused because the
// document changed, read back and made again. They were made before the page
// showed what someone else wrote, so each is refused as a conflict when the
// change touches it and sent otherwise, as after any conflict (RV-TWO M1).
// Against a server that keeps what it stores (test/segmentServer.js).
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from './test-helpers.js';
import { segmentServer } from '../test/segmentServer.js';

const token = (id, begin, end, metadata = {}) => ({ id, text: 'text-1', begin, end, metadata });
const gloss = (id, on) => ({ id, value: 'old', tokens: [on], metadata: {} });

// "one two three", each word a segment, "one" and "three" glossed "old".
function open() {
  const raw = buildRawDoc({
    body: 'one two three',
    words: [token('w-1', 0, 3), token('w-2', 4, 7), token('w-3', 8, 13)],
    morphemes: [token('m-1', 0, 3), token('m-2', 4, 7), token('m-3', 8, 13)],
    alignmentTokens: [
      token('a-1', 0, 3, { timeBegin: 0, timeEnd: 1 }),
      token('a-2', 4, 7, { timeBegin: 1, timeEnd: 2 }),
      token('a-3', 8, 13, { timeBegin: 2, timeEnd: 3 }),
    ],
  });
  raw.textLayers[0].tokenLayers
    .flatMap((l) => l.spanLayers || [])
    .find((l) => l.name === 'Gloss').spans = [gloss('g-1', 'm-1'), gloss('g-3', 'm-3')];
  const server = segmentServer(raw);
  server.client.strictModeDocumentId = raw.id;
  const doc = makeIgtDoc({
    raw: { ...structuredClone(server.stored), version: server.version },
    client: server.client,
    user: { id: 'a' },
  });
  doc._writes._retryDelay = () => 2;
  doc.onError = () => {};
  const row = (text) =>
    doc.cellWrite(() => doc.editAlignment('a-2', { text, timeBegin: 1, timeEnd: 2 }));
  const cell = (morpheme, value) =>
    doc.cellWrite(() =>
      doc.resendsByEntity(() => doc.updateMorphemeSpan(morpheme, 'Gloss', value)),
    );
  const glosses = (from) =>
    Object.fromEntries(
      from.textLayers[0].tokenLayers
        .flatMap((l) => l.spanLayers || [])
        .find((l) => l.name === 'Gloss')
        .spans.map((s) => [s.id, s.value]),
    );
  const idle = async () => {
    while (doc.isSaving) await settle();
  };
  return { server, doc, row, cell, glosses, idle };
}

beforeEach(() => resetIds());

describe('a gloss waiting behind a row save that is made again', () => {
  it('is refused over the gloss someone else changed, and one they did not change lands', async () => {
    const { server, doc, row, cell, glosses, idle } = open();
    server.otherRevalues('g-3', 'BEN');
    const saved = row('dos');
    const onIt = cell('m-3', 'ANA');
    const beside = cell('m-1', 'ANA');
    expect((await saved).landed).toBe(true);
    expect(await onIt).toMatchObject({ landed: false, status: 409 });
    expect((await beside).landed).toBe(true);
    await idle();
    expect(server.body).toBe('one dos three');
    expect(glosses(server.stored)).toEqual({ 'g-1': 'ANA', 'g-3': 'BEN' });
    expect(glosses(doc.raw)).toEqual({ 'g-1': 'ANA', 'g-3': 'BEN' });
  });

  it('is refused behind a row save found stored on the read, too', async () => {
    const { server, row, cell, glosses, idle } = open();
    server.storeThenRefuse(500);
    const saved = row('dos');
    const onIt = cell('m-3', 'ANA');
    const get = server.client.documents.get;
    server.client.documents.get = async () => {
      server.client.documents.get = get;
      server.otherRevalues('g-3', 'BEN');
      return get();
    };
    expect((await saved).landed).toBe(true);
    expect(await onIt).toMatchObject({ landed: false, status: 409 });
    await idle();
    expect(glosses(server.stored)).toEqual({ 'g-1': 'old', 'g-3': 'BEN' });
  });

  it('lands when nobody else wrote, the row save stored with its answer lost', async () => {
    const { server, row, cell, glosses, idle } = open();
    server.storeThenRefuse(500);
    const saved = row('dos');
    const inIt = cell('m-3', 'ANA');
    expect((await saved).landed).toBe(true);
    expect((await inIt).landed).toBe(true);
    await idle();
    expect(server.body).toBe('one dos three');
    expect(glosses(server.stored)).toEqual({ 'g-1': 'old', 'g-3': 'ANA' });
  });
});
