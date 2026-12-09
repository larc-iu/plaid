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
import { createTally, addPrecedent, KINDS } from '@/domain/precedent';
import { COPY_FORMAT_STORAGE_KEY } from '@/domain/igtExport';
import { keys } from '@/lib/keymap.js';
import { __test as i18nTest } from '@ui/lib/i18n.js';
import { IgtEditor } from './IgtEditor.js';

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
// The project's counts as the island reads them, set by a test when they
// arrive (precedentCache.js reads them from the server).
const project = vi.hoisted(() => ({ counts: null }));
vi.mock('@/domain/precedentCache', async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, precedentBase: (...args) => project.counts ?? mod.precedentBase(...args) };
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
// `entry` is what the entry "aa" says of itself, `rawOpts` and `setup` shape
// the document (buildRawDoc's options, then a change to what it built),
// `config` is the project's, and `page` the page shown.
function mount({
  comments = null,
  links = [],
  reread = null,
  readOnly = false,
  entry: entryMeta = {},
  rawOpts = {},
  setup = null,
  config = {},
  page = 0,
} = {}) {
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
  const raw = buildRawDoc({ body, words, sentences, ...rawOpts });
  setup?.(raw);
  const client = makeFakeClient(reread ? { vocabularies: { v1: reread } } : {});
  client.query = async () => ({ results: [] });
  const entry = { id: 'i-aa', form: 'aa', metadata: entryMeta };
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {}, ...config } },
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
  ({ host, editor } = mountIsland(doc, { comments, canComment: !!comments, readOnly, page }));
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
  project.counts = null;
  keys.setOverrides({});
  localStorage.removeItem(COPY_FORMAT_STORAGE_KEY);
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

  // AnalyzeIsland tells a new island the permissions it was built with and
  // that no run holds the document, as it mounts. Each of those drew the whole
  // page again, about a second on a large document.
  it('works out nothing when told, as it mounts, what it was built with', async () => {
    const store = new CommentStore({ client: {}, documentId: 'doc-1', currentUserId: 'me' });
    store._loaded = true;
    mount({ comments: store });
    await settle(6);
    const drawn = countSentences();
    editor.setAutoAnalyzeRunning(false);
    editor.setCommentPermissions({ canComment: true, canDeleteAnyComment: false });
    expect(drawn).toEqual([]);
    editor.setCommentPermissions({ canComment: false, canDeleteAnyComment: false });
    expect(drawn).toHaveLength(6);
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

// A span layer of the document, by id: wsl-0 is the words' POS, msl-0 the
// morphemes' Gloss.
const spanLayer = (raw, id) =>
  raw.textLayers[0].tokenLayers.flatMap((l) => l.spanLayers || []).find((l) => l.id === id);
const ALL = ['s-1', 's-2', 's-3', 's-4', 's-5', 's-6'];
// A value written somewhere in s-2 straight through the document, which is
// how another user's edit arrives too.
const editS2 = (doc, value = 'CC') => doc.updateMorphemeSpan('m-3', 'Gloss', value);

describe('what reaches every sentence from outside it', () => {
  it('a field’s Lexicon field: every sentence, where the entry’s gloss is now offered', async () => {
    const doc = mount({
      links: ['m-1', 'm-8'],
      entry: { gloss: 'DOG' },
      rawOpts: { lexiconFields: { 'Morpheme:Gloss': null } },
    });
    await settle(6);
    expect(cell('ma:m-8:Gloss').placeholder).toBe('');
    const drawn = countSentences();
    doc._applyRawPatch((next) => {
      spanLayer(next, 'msl-0').config.igt.lexiconField = 'gloss';
    });
    expect(drawn).toEqual(ALL);
    expect(cell('ma:m-1:Gloss').placeholder).toBe('DOG');
    expect(cell('ma:m-8:Gloss').placeholder).toBe('DOG');
  });

  it('the project read again: every sentence, where a value its tagset now allows is no longer flagged', async () => {
    const tagset = (values) => ({ mode: 'closed', values: values.map((value) => ({ value })) });
    const doc = mount({
      config: { igt: { tagsets: { pos: tagset(['N']) } } },
      setup: (raw) => {
        const pos = spanLayer(raw, 'wsl-0');
        pos.config.igt.tagset = 'pos';
        pos.spans.push({ id: 'sp-pos', tokens: ['w-9'], value: 'V', metadata: {} });
      },
    });
    await settle(6);
    expect(cell('wa:w-9:POS').classList.contains('igt-field--invalid')).toBe(true);
    const drawn = countSentences();
    doc._takeProject({
      ...doc.project,
      config: { plaid: {}, igt: { tagsets: { pos: tagset(['N', 'V']) } } },
    });
    expect(drawn).toEqual(ALL);
    expect(cell('wa:w-9:POS').classList.contains('igt-field--invalid')).toBe(false);
  });

  it('the project’s counts arriving: a sentence an edit did not change offers what they say', async () => {
    const doc = mount();
    await settle(6);
    const counts = createTally();
    addPrecedent(counts, KINDS.MORPHEME, 'kk', 'Gloss', 'KK');
    project.counts = counts;
    editS2(doc);
    await settle(6);
    expect(cell('ma:m-12:Gloss').placeholder).toBe('KK');
  });

  it('the document’s direction: every sentence', async () => {
    const doc = mount();
    await settle(6);
    const drawn = countSentences();
    doc._applyRawPatch((next) => {
      next.metadata = { ...next.metadata, plaid: { textDirection: 'rtl' } };
    });
    expect(drawn).toEqual(ALL);
    expect([...host.querySelectorAll('.igt-sentence')].map((el) => el.dir)).toEqual(
      ALL.map(() => 'rtl'),
    );
  });

  it('the favourite copy format changed in another tab: every Copy button at the next edit', async () => {
    const doc = mount();
    await settle(6);
    localStorage.setItem(COPY_FORMAT_STORAGE_KEY, 'tsv');
    editS2(doc);
    await settle(6);
    const titles = [...host.querySelectorAll('.igt-copy__btn')].map((b) => b.title);
    expect(titles).toHaveLength(6);
    for (const title of titles) expect(title).toContain('Tab-separated');
  });

  it('a key bound anew: every sentence’s titles at the next edit', async () => {
    const doc = mount();
    await settle(6);
    await commit('ma:m-1:Gloss', 'DOG');
    keys.setOverrides({ 'analyze.accept': ['Alt+y'] });
    editS2(doc);
    await settle(6);
    expect(cell('ma:m-8:Gloss').title).toContain('Alt+Y');
  });
});

describe('what reaches every sentence from outside it, set where nothing draws', () => {
  it('another guess source: every sentence at the next edit', async () => {
    const doc = mount();
    await settle(6);
    editor.guessSourceFactory = () => ({
      id: 'test',
      guessFor: () => ({ value: 'ZZ', source: 'test' }),
    });
    editS2(doc);
    await settle(6);
    expect(cell('ma:m-12:Gloss').placeholder).toBe('ZZ');
  });

  it('the interface’s language: every sentence at the next edit', async () => {
    const doc = mount();
    await settle(6);
    try {
      await i18nTest.switchLanguage('fr', { 'Sentence {n}': 'Phrase {n}' });
      editS2(doc);
      await settle(6);
      expect(host.querySelector('[data-sentence-id="s-6"]').getAttribute('aria-label')).toBe(
        'Phrase 6',
      );
    } finally {
      await i18nTest.switchLanguage('en');
    }
  });
});

describe('what draws every sentence after a data change', () => {
  it('a grid that is read-only', async () => {
    const doc = mount({ readOnly: true });
    await settle(6);
    const drawn = countSentences();
    doc._applyRawPatch((next) => {
      spanLayer(next, 'msl-0').spans.push({ id: 'sp-x', tokens: ['m-3'], value: 'CC' });
    });
    expect(drawn).toEqual(ALL);
  });

  it('an open popover', async () => {
    const doc = mount();
    await settle(6);
    click(chip('m-5'));
    const drawn = countSentences();
    editS2(doc);
    expect(drawn).toEqual(ALL);
  });

  it('words gathered for a multi-word expression', async () => {
    const doc = mount();
    await settle(6);
    editor._toggleMweWord('s-1', 'w-1');
    const drawn = countSentences();
    editS2(doc);
    expect(drawn).toEqual(ALL);
  });

  it('a word being respelled', async () => {
    const doc = mount();
    await settle(6);
    editor._openRespell('w-9');
    const drawn = countSentences();
    editS2(doc);
    expect(drawn).toEqual(ALL);
  });

  it('a conflict held in another sentence', async () => {
    const doc = mount();
    await settle(6);
    editor._cells.conflict('ma:m-12:Gloss', 'MINE', '');
    const drawn = countSentences();
    editS2(doc);
    expect(drawn).toEqual(ALL);
  });
});

describe('a value a closed list refuses as the grid turns read-only', () => {
  it('is not put back into the read-only cell, which shows what is stored through later renders', async () => {
    const tagset = { mode: 'closed', values: [{ value: 'N' }] };
    const store = new CommentStore({ client: {}, documentId: 'doc-1', currentUserId: 'me' });
    store._loaded = true;
    mount({
      comments: store,
      config: { igt: { tagsets: { pos: tagset } } },
      setup: (raw) => {
        spanLayer(raw, 'wsl-0').config.igt.tagset = 'pos';
      },
    });
    await settle(6);
    const el = cell('wa:w-1:POS');
    el.focus();
    el.value = 'zz';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    // Leaving the cell refuses "zz", which puts it back and focus with it, a
    // moment later, by then into a grid that is read-only.
    editor.setReadOnly(true);
    await settle(6);
    expect(cell('wa:w-1:POS').value).toBe('');
    // Nor does it keep the refused text's marks: the stored value is empty.
    expect(cell('wa:w-1:POS').className).not.toMatch(/igt-field--(filled|invalid)/);
    store._byEntity.set('w-9', [{ id: 'c-1', entityId: 'w-9', authorId: 'me', body: 'hm' }]);
    store._emit();
    expect(cell('wa:w-1:POS').value).toBe('');
    editor.setReadOnly(false);
    await settle(6);
    expect(cell('wa:w-1:POS').className).not.toMatch(/igt-field--(filled|invalid)/);
  });
});

describe('a value a closed list refuses, with a render before it is put back', () => {
  it('opens the list on no row, as for any value the list does not hold', async () => {
    const tagset = { mode: 'closed', values: [{ value: 'N' }] };
    mount({
      config: { igt: { tagsets: { pos: tagset } } },
      setup: (raw) => {
        spanLayer(raw, 'wsl-0').config.igt.tagset = 'pos';
      },
    });
    await settle(6);
    const el = cell('wa:w-1:POS');
    el.focus();
    el.value = 'zz';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    // Leaving refuses "zz", and a render comes before it is put back: it
    // draws the cell, which no longer has focus, with what is stored.
    cell('ma:m-1:Gloss').focus();
    editor._render(true);
    await settle(2);
    expect(document.activeElement).toBe(el);
    expect(el.value).toBe('zz');
    expect(editor._alts?.cellKey).toBe('wa:w-1:POS');
    expect(editor._alts.active).toBe(-1);
  });
});

describe('a value the cell engine held until the cell took it up', () => {
  it('is drawn over what is stored at the next edit, as a full render draws it', async () => {
    const doc = mount();
    await settle(6);
    await commit('ma:m-1:Gloss', 'DOG');
    // A clear put back to be sent again: the cell draws it empty, with the
    // guess an empty cell offers.
    editor._cells.release('ma:m-1:Gloss', '', 'DOG');
    await settle(6);
    // Focus takes it up, which the engine draws nothing for: the cell shows
    // it already.
    cell('ma:m-1:Gloss').focus();
    editS2(doc);
    await settle(6);
    const look = (el) => [el.className, el.title, el.placeholder, el.dataset.orig];
    const partial = look(cell('ma:m-1:Gloss'));
    editor._render(true);
    expect(partial).toEqual(look(cell('ma:m-1:Gloss')));
  });
});

describe('a multi-word expression’s popover', () => {
  // While it is open, a click on a word of any sentence starts a selection
  // there (mwe.js _toggleMweWord), so every sentence's words show they take
  // one, and stop when it closes.
  const selectable = () =>
    [...host.querySelectorAll('.igt-token-form')].map((el) =>
      el.classList.contains('igt-token-form--selectable'),
    );

  it('marks the words of every sentence as it opens and as it closes', async () => {
    const doc = mount();
    await settle(6);
    doc.linkMwe(['w-1', 'w-2'], 'i-aa');
    await settle(6);
    const words = selectable().length;
    expect(selectable()).toEqual(Array(words).fill(false));
    click(host.querySelector('button.igt-mwe__label'));
    expect(host.querySelector('.igt-vocab-pop')).not.toBeNull();
    expect(selectable()).toEqual(Array(words).fill(true));
    click(document.body);
    expect(host.querySelector('.igt-vocab-pop')).toBeNull();
    expect(selectable()).toEqual(Array(words).fill(false));
  });
});

describe('numbers and guesses', () => {
  it('a sentence split before the page draws every sentence whose number moved', async () => {
    const size = IgtEditor.PAGE_SIZE;
    IgtEditor.PAGE_SIZE = 3;
    try {
      const doc = mount({ page: 1 });
      await settle(6);
      const numbers = () =>
        [...host.querySelectorAll('.igt-sentence__num > span[aria-hidden]')].map((n) =>
          n.textContent.trim(),
        );
      expect(numbers()).toEqual(['4', '5', '6']);
      const drawn = countSentences();
      // s-1 ("aa bb") becomes "aa" and "bb", so every later sentence moves on.
      doc._applyRawPatch((next) => {
        const layer = next.textLayers[0].tokenLayers.find((l) => l.id === 'sentL');
        layer.tokens[0].end = 2;
        layer.tokens.push({ id: 's-1b', text: 'text-1', begin: 3, end: 5 });
      });
      expect([...drawn].sort()).toEqual(['s-3', 's-4', 's-5']);
      expect(numbers()).toEqual(['4', '5', '6']);
      expect(host.querySelector('.igt-sentence').dataset.sentenceId).toBe('s-3');
    } finally {
      IgtEditor.PAGE_SIZE = size;
    }
  });

  it('a sentence that comes back onto the page where it was last drawn is worked out and sized again', async () => {
    const size = IgtEditor.PAGE_SIZE;
    IgtEditor.PAGE_SIZE = 3;
    // A browser without CSS field-sizing, where the island sizes the boxes.
    vi.stubGlobal('CSS', { supports: () => false });
    try {
      const doc = mount();
      await settle(6);
      const sentL = (next) => next.textLayers[0].tokenLayers.find((l) => l.id === 'sentL');
      // s-2 ("cc dd", 6 to 11) joins s-1, which brings s-4 onto the page as
      // its third sentence.
      const join = () =>
        doc._applyRawPatch((next) => {
          const layer = sentL(next);
          layer.tokens[0].end = layer.tokens[1].end;
          layer.tokens.splice(1, 1);
        });
      join();
      expect(host.querySelector('[data-sentence-id="s-4"]')).not.toBeNull();
      // Split off again under another id: s-4 leaves the page.
      doc._applyRawPatch((next) => {
        const layer = sentL(next);
        layer.tokens[0].end = 6;
        layer.tokens.splice(1, 0, { id: 's-2b', text: 'text-1', begin: 6, end: 12 });
      });
      expect(host.querySelector('[data-sentence-id="s-4"]')).toBeNull();
      const drawn = countSentences();
      // And joined again: s-4 is back, third, as it was drawn before.
      join();
      expect(drawn).toContain('s-4');
      const box = host.querySelector('[data-sentence-id="s-4"] textarea.igt-field--sentence');
      expect(box.style.height).not.toBe('');
    } finally {
      vi.unstubAllGlobals();
      IgtEditor.PAGE_SIZE = size;
    }
  });

  it('a browser with CSS field-sizing sizes the sentence boxes itself', async () => {
    vi.stubGlobal('CSS', {
      supports: (prop, value) => prop === 'field-sizing' && value === 'content',
    });
    try {
      mount();
      await settle(6);
      const boxes = [...host.querySelectorAll('textarea.igt-field--sentence')];
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) expect(box.style.height).toBe('');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Ctrl+Enter on a sentence an edit did not draw again adopts the guess it shows now', async () => {
    const doc = mount();
    await settle(6);
    await commit('ma:m-1:Gloss', 'DOG');
    await commit('ma:m-1:Gloss', 'CAT');
    const drawn = countSentences();
    await commit('ma:m-3:Gloss', 'CC');
    expect(drawn).not.toContain('s-4');
    const c = cell('ma:m-8:Gloss');
    expect(c.placeholder).toBe('CAT');
    c.focus();
    c.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 300));
    await settle(6);
    const m8 = doc.sentences[3].tokens[1].morphemes[0];
    expect(m8.annotations.Gloss?.value).toBe('CAT');
  });
});
