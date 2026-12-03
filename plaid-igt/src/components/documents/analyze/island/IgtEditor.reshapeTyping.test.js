import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { expectIndexMatchesDom } from './editor/cellParity.js';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { notifyError } from '@/utils/feedback';

// A cell being typed in when a refetch brings in another writer's split or
// merge of sentences that moves its word into another sentence. Sentences
// are drawn keyed by id, so the drawing takes the cell's input away with its
// old sentence. What was typed goes on in the cell as drawn now, focused,
// with its caret where it was, and leaving it writes to the row it was typed
// for (e2e/reshape-while-typing.spec.js is the same in a browser).

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

const BODY = 'the cat. a dog.';
const WORDS = [
  { id: 'w-1', begin: 0, end: 3 },
  { id: 'w-2', begin: 4, end: 8 },
  { id: 'w-3', begin: 9, end: 10 },
  { id: 'w-4', begin: 11, end: 15 },
];
const shape = (sentences) => buildRawDoc({ body: BODY, sentences, words: WORDS });
const TWO = [
  { id: 's-1', begin: 0, end: 8 },
  { id: 's-2', begin: 9, end: 15 },
];

let host;
let editor;

// `serve(sentences)`: what the server answers every read with from here on.
function mount() {
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw: shape(TWO),
    project: { id: 'proj-1', vocabs: [], config: {}, maintainers: ['lead@x.com'], writers: [] },
    client,
    user: null,
  });
  ({ host, editor } = mountIsland(doc));
  const serve = (sentences) => {
    client.documents.get = async () => shape(sentences);
  };
  return { doc, client, serve };
}

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
const type = (el, value, caret = value.length) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.setSelectionRange(caret, caret);
};
const writes = (client) =>
  client.calls.filter((c) => /^(spans|tokens)\.(create|update|patchMetadata)/.test(c.kind));

beforeEach(() => {
  resetIds();
  vi.mocked(notifyError).mockClear();
});
afterEach(() => {
  expectIndexMatchesDom(editor);
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('a cell being typed in when its word moves to another sentence', () => {
  for (const [what, sentences] of [
    [
      'a split of its sentence before its word',
      [
        { id: 's-1', begin: 0, end: 8 },
        { id: 's-2', begin: 9, end: 11 },
        { id: 's-3', begin: 11, end: 15 },
      ],
    ],
    ['a merge of its sentence into the one before', [{ id: 's-1', begin: 0, end: 15 }]],
  ]) {
    for (const key of ['wa:w-4:POS', 'ma:m-4:Gloss']) {
      it(`keeps ${key}'s text, focus and caret through ${what}`, async () => {
        const { doc, client, serve } = mount();
        const c = cell(key);
        c.focus();
        type(c, 'abcd', 2);
        serve(sentences);
        await doc.reload();
        await settle(10);

        const now = cell(key);
        // The drawing made the cell anew, in the sentence its word is in now.
        expect(now).not.toBe(c);
        expect(document.activeElement).toBe(now);
        expect(now.value).toBe('abcd');
        expect([now.selectionStart, now.selectionEnd]).toEqual([2, 2]);
        expect(writes(client)).toHaveLength(0);
        expect(notifyError).not.toHaveBeenCalled();

        type(now, 'abZcd');
        now.blur();
        await settle(10);
        const row = key.split(':')[1];
        expect(writes(client).map((w) => [w.kind, w.args[1], w.args[2]])).toEqual([
          ['spans.create', [row], 'abZcd'],
        ]);
      });
    }
  }

  it('keeps focus and the caret in a cell nobody typed in', async () => {
    const { doc, client, serve } = mount();
    const c = cell('wa:w-4:POS');
    c.focus();
    serve([{ id: 's-1', begin: 0, end: 15 }]);
    await doc.reload();
    await settle(10);
    expect(document.activeElement).toBe(cell('wa:w-4:POS'));
    cell('wa:w-4:POS').blur();
    await settle(10);
    expect(writes(client)).toHaveLength(0);
  });
});
