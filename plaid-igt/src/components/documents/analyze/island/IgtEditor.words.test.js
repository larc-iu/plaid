import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { notifyWarning } from '@/utils/feedback';

// Split and join a word where it is glossed (Luke, 2026-12-29): a space in the
// Respell box, and "Join with next word" in the word's popover.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;

function mount({ readOnly = false, body = 'kai im er da', vocab = true, ...opts } = {}) {
  const found = [...body.matchAll(/\S+/g)].map((m, i) => ({
    id: `w-${i + 1}`,
    begin: m.index,
    end: m.index + m[0].length,
  }));
  const raw = buildRawDoc({ body, words: found });
  raw.textLayers[0].text.digest = 'digest-1';
  const words = raw.textLayers[0].tokenLayers.find((l) => l.tokens?.some((t) => t.id === 'w-1'));
  words.config.plaid = { ...words.config.plaid, splitOnSpace: true };
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: vocab ? [{ id: 'v1' }] : [], config: { plaid: {} } },
    vocabularies: vocab ? { v1: { id: 'v1', name: 'Lexicon', items: [], vocabLinks: [] } } : {},
    client,
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { readOnly, ...opts }));
  return { doc, client };
}

const box = () => host.querySelector('.igt-respell__box');
const col = (id) => host.querySelector(`[data-word-col="${id}"]`);
const chip = (id) => host.querySelector(`[data-pop-opener="vocab:${id}"]`);
const click = (el) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const key = (el, k) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const type = (id, value) => {
  const cell = col(id).querySelector('.igt-field');
  cell.focus();
  key(cell, 'F2');
  box().value = value;
  key(box(), 'Enter');
};
const joinRow = (id) => {
  click(chip(id));
  return [...host.querySelectorAll('.igt-vocab-pop button')].find(
    (b) => b.textContent.trim() === 'Join with next word',
  );
};
// A value typed in the word's POS cell, refused by the server with focus
// elsewhere, and waiting there to be sent again.
const refusedCell = async (id) => {
  const cell = col(id).querySelector('.igt-field[aria-label^="POS"]');
  const key = cell.dataset.cellKey;
  col('w-1').querySelector('.igt-field').focus();
  const ticket = editor._cells.sending(key, { saved: '', typed: 'typed' });
  editor._cells.settle(ticket, { landed: false, status: 500, readBack: true });
  await settle(2);
  expect(editor._cells.unsentOf(key)).toBeTruthy();
  return cell;
};
const forms = (doc) => doc.sentences.flatMap((s) => s.tokens.map((w) => w.content));
const answer = () => {
  let say;
  const asked = new Promise((resolve) => (say = resolve));
  return { ask: vi.fn(() => asked), say };
};

beforeEach(() => {
  resetIds();
  notifyWarning.mockClear();
});
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('a space in the Respell box', () => {
  it('splits the word at once, with focus on the first part', async () => {
    const { doc } = mount({ body: 'kai imerda' });
    type('w-2', 'im erda');
    expect(box()).toBeNull();
    expect(forms(doc)).toEqual(['kai', 'im', 'erda']);
    const first = doc.sentences[0].tokens[1].id;
    expect(first).not.toBe('w-2');
    expect(document.activeElement.closest('[data-word-col]').dataset.wordCol).toBe(first);
    await settle(3);
    expect(host.contains(document.activeElement)).toBe(true);
  });

  it('leaves focus on the word when it is the first part', () => {
    const { doc } = mount({ body: 'kai imda' });
    type('w-2', 'im da');
    expect(doc.sentences[0].tokens[1].id).toBe('w-2');
    expect(document.activeElement.closest('[data-word-col]').dataset.wordCol).toBe('w-2');
  });

  it('keeps the box and what is typed through a question that is cancelled', async () => {
    const { ask, say } = answer();
    const { doc, client } = mount({ confirmWordSplit: ask });
    type('w-2', 'ko ta');
    expect(ask).toHaveBeenCalledWith([{ start: 4, end: 6, value: 'ko ta' }]);
    // The question takes focus, which leaves the box.
    box().blur();
    expect(box().value).toBe('ko ta');
    say(false);
    await settle(2);
    expect(document.activeElement).toBe(box());
    expect(box().value).toBe('ko ta');
    expect(doc.body).toBe('kai im er da');
    expect(client.calls.filter((c) => c.kind.startsWith('texts.'))).toEqual([]);
    key(box(), 'Escape');
    expect(box()).toBeNull();
  });

  it('is refused in the box when it deletes a word with an unsaved cell', async () => {
    const { ask } = answer();
    const { doc } = mount({ confirmWordSplit: ask });
    await refusedCell('w-2');
    chip('w-2').focus();
    key(document.activeElement, 'F2');
    box().value = 'ko ta';
    key(box(), 'Enter');
    expect(ask).not.toHaveBeenCalled();
    expect(host.querySelector('.igt-respell__note').textContent).toBe(
      'A cell of this word is not saved',
    );
    expect(doc.body).toBe('kai im er da');
  });

  it('is sent after a yes', async () => {
    const { ask, say } = answer();
    const { doc } = mount({ confirmWordSplit: ask });
    type('w-2', 'ko ta');
    say(true);
    await settle(2);
    expect(box()).toBeNull();
    expect(doc.body).toBe('kai ko ta er da');
  });
});

describe('Join with next word', () => {
  it('joins at once with nothing to lose, with focus on the word', () => {
    const { doc } = mount({ confirmWordJoin: () => null });
    click(joinRow('w-2'));
    expect(host.querySelector('.igt-vocab-pop')).toBeNull();
    expect(forms(doc)).toEqual(['kai', 'imer', 'da']);
    expect(document.activeElement).toBe(chip('w-2'));
  });

  it('asks about both words first, and a cancel changes nothing', async () => {
    const { ask, say } = answer();
    const { doc } = mount({ confirmWordJoin: ask });
    click(joinRow('w-2'));
    expect(ask.mock.calls[0][0].map((w) => w.id)).toEqual(['w-2', 'w-3']);
    expect(forms(doc)).toEqual(['kai', 'im', 'er', 'da']);
    say(false);
    await settle(2);
    expect(forms(doc)).toEqual(['kai', 'im', 'er', 'da']);
    expect(document.activeElement).toBe(chip('w-2'));
  });

  it('is not offered on the last word, nor in a read-only grid', () => {
    mount();
    expect(joinRow('w-4')).toBeUndefined();
    editor.setReadOnly(true);
    expect(editor._joinRow('w-2')).toBeNull();
  });

  it('is offered in a project with no lexicon', async () => {
    const { doc } = mount({ vocab: false });
    await doc.updateTokenSpan('w-2', 'POS', 'N');
    await settle(2);
    expect(joinRow('w-2')).toBeTruthy();
  });

  it('joins two words whose cells were typed in and left', () => {
    const { doc } = mount();
    for (const id of ['w-2', 'w-3']) {
      const cell = col(id).querySelector('.igt-field[aria-label^="POS"]');
      cell.focus();
      cell.value = `pos-${id}`;
      cell.dispatchEvent(new Event('input', { bubbles: true }));
      cell.blur();
    }
    click(joinRow('w-2'));
    expect(notifyWarning).not.toHaveBeenCalled();
    expect(forms(doc)).toEqual(['kai', 'imer', 'da']);
    expect(doc.sentences[0].tokens[1].annotations.POS.value).toBe('pos-w-2 | pos-w-3');
  });

  it('goes to a cell of either word that is not saved, and joins nothing', async () => {
    const { doc } = mount();
    const cell = await refusedCell('w-3');
    click(joinRow('w-2'));
    expect(forms(doc)).toEqual(['kai', 'im', 'er', 'da']);
    expect(document.activeElement).toBe(cell);
    expect(notifyWarning).toHaveBeenCalledWith(
      'A cell of these words is not saved',
      'Nothing changed',
    );
  });
});
