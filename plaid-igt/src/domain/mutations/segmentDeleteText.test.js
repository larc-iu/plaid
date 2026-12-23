// What a segment deleted with its text leaves in the baseline: one separator
// between the text either side, a line break when there was one, and nothing of
// the segment's own.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '../test-helpers.js';
import { segmentServer } from '../../test/segmentServer.js';

const layer = (raw, id) => raw.textLayers[0].tokenLayers.find((l) => l.id === id);

// `parts`, the sentences, each cut off the body where it ends, and the segment
// deleted at [begin, end).
const remove = async (parts, [begin, end]) => {
  const body = parts.join('');
  const words = [...body.matchAll(/\p{L}+/gu)].map((m, i) => ({
    id: `w-${i + 1}`,
    begin: m.index,
    end: m.index + m[0].length,
  }));
  const raw = buildRawDoc({
    body,
    words,
    alignmentTokens: [
      { id: 'a-1', text: 'text-1', begin, end, metadata: { timeBegin: 1, timeEnd: 2 } },
    ],
  });
  let at = 0;
  layer(raw, 'sentL').tokens = parts.map((part, i) => {
    const s = { id: `s-${i + 1}`, text: 'text-1', begin: at, end: at + part.length, metadata: {} };
    at = s.end;
    return s;
  });
  const server = segmentServer(raw);
  const doc = makeIgtDoc({ raw: structuredClone(server.stored), client: server.client });
  expect(await doc.deleteAlignment('a-1', { deleteText: true })).toBe(true);
  while (doc.isSaving) await settle();
  expect(doc.body).toBe(server.body);
  expect(server.segments()).toEqual([]);
  const read = (id) =>
    layer(server.stored, id).tokens.map((t) => server.body.slice(t.begin, t.end));
  return { body: server.body, sentences: read('sentL'), words: read('wordL') };
};

beforeEach(() => resetIds());

describe('a segment deleted with its text', () => {
  it('at the end of a line leaves the line break', async () => {
    expect(await remove(['foo ', 'bar\n', 'baz qux'], [4, 7])).toEqual({
      body: 'foo\nbaz qux',
      sentences: ['foo\n', 'baz qux'],
      words: ['foo', 'baz', 'qux'],
    });
  });

  it('inside one sentence over two lines leaves the line break too', async () => {
    expect((await remove(['foo bar\nbaz qux'], [4, 7])).body).toBe('foo\nbaz qux');
  });

  it('at the start of a line leaves the line break before it', async () => {
    expect(await remove(['foo\n', 'bar ', 'baz'], [4, 7])).toMatchObject({
      body: 'foo\nbaz',
      sentences: ['foo\n', 'baz'],
    });
  });

  it('on a line leaves one space', async () => {
    expect((await remove(['foo  bar  baz'], [5, 8])).body).toBe('foo baz');
  });

  it('written against the text around it takes all of its text and adds no space', async () => {
    expect((await remove(['foo.bar.baz'], [4, 8])).body).toBe('foo.baz');
    expect((await remove(['foo.', 'bar.\n', 'baz'], [4, 8])).body).toBe('foo.\nbaz');
  });

  it('that ends in the line break itself leaves the line break', async () => {
    expect((await remove(['foo bar\n', 'baz'], [4, 8])).body).toBe('foo\nbaz');
    expect((await remove(['foo.', 'bar\n', 'baz'], [4, 8])).body).toBe('foo.\nbaz');
  });

  it('at either end of the text leaves no separator', async () => {
    expect((await remove(['foo\n', 'bar'], [0, 3])).body).toBe('bar');
    expect((await remove(['foo\n', 'bar\n'], [4, 7])).body).toBe('foo');
  });
});
