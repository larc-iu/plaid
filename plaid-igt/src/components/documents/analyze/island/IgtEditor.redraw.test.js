import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { CommentStore } from '@ui/domain/CommentStore';

// How much a render works out, counted rather than timed: a change shown in
// one sentence works out that sentence and not the page (redraw.js), and a
// render compiles no message it compiled before (plaid-ui i18n.js). Each test
// fails when a render starts doing the whole page's work again, on any
// machine.

const compiled = vi.hoisted(() => ({ n: 0 }));
vi.mock('intl-messageformat', async (importOriginal) => {
  const mod = await importOriginal();
  class Counted extends mod.IntlMessageFormat {
    constructor(...args) {
      super(...args);
      compiled.n += 1;
    }
  }
  return { ...mod, IntlMessageFormat: Counted };
});
vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;

// Six sentences of two words, one morpheme each. "aa" is in s-1 and in s-4,
// and every other form is in one sentence only.
const SENTENCES = ['aa bb', 'cc dd', 'ee ff', 'gg aa', 'hh ii', 'jj kk'];

// `links` are the lexicon links the document starts with, `reread` the
// vocabulary the server answers when the island reads it again (the lexicon
// popover does on opening).
function mount({ comments = null, links = [], reread = null, readOnly = false } = {}) {
  const body = SENTENCES.join(' ');
  const words = [];
  const sentences = [];
  let at = 0;
  SENTENCES.forEach((s, i) => {
    sentences.push({ id: `s-${i + 1}`, begin: at, end: at + s.length });
    for (const w of s.split(' ')) {
      words.push({ id: `w-${words.length + 1}`, begin: at, end: at + w.length });
      at += w.length + 1;
    }
  });
  const raw = buildRawDoc({ body, words, sentences });
  const client = makeFakeClient(reread ? { vocabularies: { v1: reread } } : {});
  client.query = async () => ({ results: [] });
  const entry = { id: 'i-aa', form: 'aa', metadata: {} };
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
    vocabularies: {
      v1: {
        id: 'v1',
        name: 'Lexicon',
        items: [entry],
        vocabLinks: links.map((tokenId, i) => ({
          id: `l-${i + 1}`,
          tokens: [tokenId],
          vocabItem: { id: 'i-aa' },
          metadata: {},
        })),
      },
    },
    client,
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { comments, canComment: !!comments, readOnly }));
  return doc;
}

// The sentences each render from here on works out, by id.
const countSentences = () => {
  const ids = [];
  const real = editor._sentence;
  editor._sentence = function (sentence, ...rest) {
    ids.push(sentence.id);
    return real.call(this, sentence, ...rest);
  };
  return ids;
};

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
const commit = async (key, value) => {
  const el = cell(key);
  el.focus();
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.blur();
  await settle(6);
};
const click = (el) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

beforeEach(() => resetIds());
afterEach(() => {
  editor?.destroy?.();
  host?.remove();
  host = null;
  editor = null;
});

describe('what a render works out', () => {
  it('works out only the sentence a committed gloss is in', async () => {
    mount();
    await settle(6);
    const drawn = countSentences();
    await commit('ma:m-3:Gloss', 'CC');
    // Once when the edit shows and once when the server's answer is taken
    // in, s-2 alone both times.
    expect(new Set(drawn)).toEqual(new Set(['s-2']));
    expect(cell('ma:m-3:Gloss').value).toBe('CC');
  });

  it('works out every sentence holding the form whose gloss changed, which then shows it as a guess', async () => {
    mount();
    await settle(6);
    const drawn = countSentences();
    await commit('ma:m-1:Gloss', 'DOG');
    expect([...new Set(drawn)].sort()).toEqual(['s-1', 's-4']);
    // "aa" in s-4 has no gloss of its own, and is offered the one just given.
    expect(cell('ma:m-8:Gloss').placeholder).toBe('DOG');
  });

  it('works out only the sentence a lexicon popover opens and closes in', async () => {
    mount();
    await settle(6);
    const drawn = countSentences();
    click(host.querySelector('button[data-vocab-opener="m-5"]'));
    expect(host.querySelector('.igt-vocab-pop')).not.toBeNull();
    expect(drawn).toEqual(['s-3']);
    drawn.length = 0;
    click(document.body);
    expect(host.querySelector('.igt-vocab-pop')).toBeNull();
    expect(drawn).toEqual(['s-3']);
  });

  it('works out only the sentence whose comment count changed', async () => {
    const store = new CommentStore({ client: {}, documentId: 'doc-1', currentUserId: 'me' });
    store._loaded = true;
    mount({ comments: store });
    await settle(6);
    const drawn = countSentences();
    store._byEntity.set('w-9', [{ id: 'c-1', entityId: 'w-9', authorId: 'me', body: 'hm' }]);
    store._emit();
    expect(drawn).toEqual(['s-5']);
    expect(host.querySelector('[data-pop-opener="comment:w-9"]').textContent.trim()).toBe('1');
  });

  it('works out every sentence when a field’s configuration changes', async () => {
    const doc = mount();
    await settle(6);
    const drawn = countSentences();
    doc._applyRawPatch((next) => {
      const words = next.textLayers[0].tokenLayers.find((l) => l.id === 'wordL');
      words.config.igt.orthographies = [{ name: 'IPA' }, { name: 'Latin' }];
    });
    expect(drawn).toEqual(['s-1', 's-2', 's-3', 's-4', 's-5', 's-6']);
    expect(host.querySelectorAll('[data-cell-key^="or:"][data-cell-key$=":Latin"]').length).toBe(
      12,
    );
  });

  it('compiles no message a second time when it draws everything again', async () => {
    mount();
    await settle(6);
    editor._render(true);
    const before = compiled.n;
    editor._render(true);
    expect(compiled.n).toBe(before);
    expect(before).toBeGreaterThan(0);
  });
});

// A sentence's lexicon chip, by the morpheme it is on.
const chip = (id) => host.querySelector(`button[data-vocab-opener="${id}"]`);
// Open a popover on `id`'s chip, which reads the lexicon again, and close it.
const openAndClose = async (id) => {
  click(chip(id));
  await settle(10);
  click(document.body);
  await settle(6);
};

describe('a lexicon read again', () => {
  it('numbers every chip of an entry once a homonym is read in, after a later edit too', async () => {
    mount({
      links: ['m-1', 'm-8'],
      reread: {
        id: 'v1',
        name: 'Lexicon',
        items: [
          { id: 'i-aa', form: 'aa', metadata: {} },
          { id: 'i-aa2', form: 'aa', metadata: {} },
        ],
      },
    });
    await settle(6);
    expect(chip('m-8').querySelector('.igt-vocab__num')).toBeNull();
    await openAndClose('m-5');
    expect(chip('m-8').querySelector('.igt-vocab__num')).not.toBeNull();
    await commit('ma:m-3:Gloss', 'CC');
    expect(chip('m-1').querySelector('.igt-vocab__num')).not.toBeNull();
    expect(chip('m-8').querySelector('.igt-vocab__num')).not.toBeNull();
  });

  it('shows an entry edited elsewhere on every chip linked to it', async () => {
    mount({
      links: ['m-1', 'm-8'],
      reread: { id: 'v1', name: 'Lexicon', items: [{ id: 'i-aa', form: 'ab', metadata: {} }] },
    });
    await settle(6);
    await openAndClose('m-5');
    expect(chip('m-8').textContent.trim()).toBe('ab');
    await commit('ma:m-3:Gloss', 'CC');
    expect(chip('m-1').textContent.trim()).toBe('ab');
    expect(chip('m-8').textContent.trim()).toBe('ab');
  });
});
