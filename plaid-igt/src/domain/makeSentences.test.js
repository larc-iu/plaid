// Sentences for a text that has none: saved in another app without being
// tokenized, or its sentences cleared there. A Baseline save with nothing
// typed makes them, one per line.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildRawDoc, makeIgtDoc, resetIds } from './test-helpers.js';
import { segmentServer } from '../test/segmentServer.js';

beforeEach(() => resetIds());

const setUp = (body, sentences = []) => {
  const server = segmentServer(buildRawDoc({ body, sentences, words: [], morphemes: [] }));
  const doc = makeIgtDoc({ raw: structuredClone(server.stored), client: server.client });
  doc._writes._retryDelay = () => 5;
  return { server, doc };
};
const sentencesOf = (raw) =>
  raw.textLayers[0].tokenLayers.find((l) => l.id === 'sentL').tokens.map((s) => [s.begin, s.end]);

describe('makeSentences', () => {
  it('makes one per line, in code points, and shows them before the answer', async () => {
    // Beyond the basic plane, a combining mark, right to left, a blank line.
    const { server, doc } = setUp('\u{1d465}y a\n\nq\u0301a\n\u0642\u0644\u0645');
    const saving = doc.makeSentences();
    const want = [
      [0, 6],
      [6, 10],
      [10, 13],
    ];
    expect(doc.sentences.map((s) => [s.begin, s.end])).toEqual(want);
    expect(await saving).toBe(true);
    expect(sentencesOf(server.stored)).toEqual(want);
    expect(doc.layerInfo.sentenceTokenLayer.tokens.map((s) => s.id)).toEqual(
      server.stored.textLayers[0].tokenLayers.find((l) => l.id === 'sentL').tokens.map((s) => s.id),
    );
  });

  it('writes nothing where there are sentences, and where there is no text', async () => {
    const has = setUp('one\ntwo', [{ id: 's-1', begin: 0, end: 7 }]);
    expect(await has.doc.makeSentences()).toBe(true);
    expect(sentencesOf(has.server.stored)).toEqual([[0, 7]]);
    expect(has.server.sent).toEqual([]);
    const empty = setUp('');
    expect(await empty.doc.makeSentences()).toBe(true);
    expect(empty.server.sent).toEqual([]);
  });
});
