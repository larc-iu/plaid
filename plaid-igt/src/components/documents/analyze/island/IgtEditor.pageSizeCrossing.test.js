import { describe, it, expect, afterEach, vi } from 'vitest';
import { CommentStore } from '@ui/domain/CommentStore';
import { PAGE_SIZE_STORAGE_KEY, writePageSize } from './editor/pageSize.js';
import { buildRawDoc, makeFakeClient, makeIgtDoc, mountIsland } from '@/domain/test-helpers.js';

// Each place that turns a sentence into a page, run at a stored size of 5
// with the default of 25 left alone, so a place that read the default would
// see one page and fail. happy-dom, as the other page-edge tests: jsdom gives
// a cell no client rects, and the keys skip a cell that has none.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
  localStorage.removeItem(PAGE_SIZE_STORAGE_KEY);
  vi.restoreAllMocks();
});

// `n` sentences of one word each, sentence i is "w<i>". `machine`: the words
// whose POS a service proposed (unverified).
function mount(n, { machine = [], ...opts } = {}) {
  const words = [];
  const sentences = [];
  const parts = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    const w = `w${i}`;
    words.push({ id: `w-${i}`, begin: at, end: at + w.length });
    sentences.push({ id: `s-${i}`, begin: at, end: at + w.length + (i < n - 1 ? 1 : 0) });
    parts.push(w);
    at += w.length + 1;
  }
  const raw = buildRawDoc({ body: parts.join(' '), words, sentences });
  const pos = raw.textLayers[0].tokenLayers
    .flatMap((tl) => tl.spanLayers || [])
    .find((sl) => sl.id === 'wsl-0');
  for (const w of machine) {
    pos.spans.push({
      id: `pos-${w}`,
      tokens: [w],
      value: 'N',
      metadata: { prov: 'inferred', provSource: 'service:test' },
    });
  }
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  ({ host, editor } = mountIsland(makeIgtDoc({ raw, client }), opts));
}

const key = (el, init) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
const pos = (word) => host.querySelector(`input[aria-label="POS for ${word}"]`);

describe('crossing pages at a stored size', () => {
  it('Enter in the last cell of a row on a page goes on to the next page', () => {
    writePageSize(5);
    mount(12);
    pos('w4').focus();
    key(pos('w4'), { key: 'Enter' });
    expect(editor._page).toBe(1);
    expect(document.activeElement).toBe(pos('w5'));
  });

  it('the review keys go on to the next unverified word on the next page', () => {
    writePageSize(5);
    mount(12, { machine: ['w-7'] });
    pos('w0').focus();
    key(pos('w0'), { key: 'ArrowDown', ctrlKey: true, shiftKey: true });
    expect(editor._page).toBe(1);
    expect(document.activeElement).toBe(pos('w7'));
  });

  it('a comment that comes in redraws its sentence on the page shown', () => {
    writePageSize(5);
    const store = new CommentStore({ client: {}, documentId: 'doc-1', currentUserId: 'me' });
    store._loaded = true;
    mount(12, { page: 1, comments: store, canComment: true });
    const redraw = vi.spyOn(editor, '_render');
    store._insert({
      id: 'c-1',
      entityType: 'token',
      entityId: 'w-7',
      authorId: 'me',
      body: 'a note',
      createdAt: '2026-09-01T00:00:00.000Z',
    });
    store._emit();
    expect(redraw).toHaveBeenCalledWith(true, ['s-7']);
  });
});
