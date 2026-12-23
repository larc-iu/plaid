import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IgtEditor } from './IgtEditor.js';
import { expectIndexMatchesDom } from './editor/cellParity.js';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { hasUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { releaseCellEngines } from '@ui/domain/cells/heldCells.js';

// Values put back into their cells after they were not saved: what keeps them
// on screen, and what counts them as unsaved.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;

function mount() {
  const raw = buildRawDoc({});
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: [], config: {}, maintainers: ['lead@x.com'], writers: [] },
    client,
    user: null,
  });
  ({ host, editor } = mountIsland(doc));
  return { doc, client };
}

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
const focus = (el) => el.focus();
const type = (el, value) => {
  el.value = value;
  el.setSelectionRange(value.length, value.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

const note = (key) =>
  cell(key)?.closest('.igt-cell__face, .igt-vocab')?.querySelector('.igt-field-conflict') ?? null;

// `raw` with a gloss of `value` on the morpheme `morph`.
const withGloss = (raw, morph, value, id = `span-${morph}`) => {
  raw.textLayers[0].tokenLayers
    .flatMap((tl) => tl.spanLayers || [])
    .find((sl) => sl.id === 'msl-0')
    .spans.push({ id, tokens: [morph], value });
  return raw;
};

const httpError = (status) => Object.assign(new Error(`HTTP ${status} refused`), { status });

// Gloss a (refused once released), then the edits `more` makes while a is on
// its way, then type into another cell and leave focus there. The server
// refuses those too, each in its turn behind a's refusal.
async function refuseFirst(doc, client, more) {
  const before = JSON.parse(JSON.stringify(doc.raw));
  client.documents.get = async () => JSON.parse(JSON.stringify(before));
  const spans = { ...client.spans };
  let hold;
  let first = true;
  let refusing = true;
  for (const method of Object.keys(spans)) {
    client.spans[method] = async (...args) => {
      if (!refusing) return spans[method](...args);
      if (first) {
        first = false;
        await new Promise((r) => (hold = r));
      }
      throw new Error('refused');
    };
  }
  const a = cell('ma:m-1:Gloss');
  focus(a);
  type(a, 'AAA');
  await more();
  const c = [...host.querySelectorAll('[data-cell-key]')].find(
    (el) => !el.dataset.cellKey.startsWith('ma:'),
  );
  focus(c);
  type(c, 'CCC');
  await settle(6);
  hold();
  await settle(30);
  refusing = false;
  Object.assign(client.spans, spans);
  return { a, c };
}

beforeEach(() => resetIds());
afterEach(() => {
  // What the cell engine reads under each cell is what the grid drew there.
  expectIndexMatchesDom(editor);
  const doc = editor?.doc;
  editor?.destroy();
  // What the grid held is the document's, which closes with the test.
  releaseCellEngines(doc);
  host?.remove();
  editor = null;
  host = null;
});

describe('a cell edited twice behind a refused edit', () => {
  it('keeps its last value through a later render', async () => {
    const { doc, client } = mount();
    const b = cell('ma:m-2:Gloss');
    await refuseFirst(doc, client, async () => {
      focus(b);
      type(b, 'x');
      focus(cell('ma:m-1:Gloss'));
      focus(b);
      type(b, 'xy');
    });
    expect(b.value).toBe('xy');
    // Another edit re-renders the grid.
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    expect(b.value).toBe('xy');
    // Escape takes it back to what the server holds.
    focus(b);
    expect(b.dataset.orig).toBe('');
  });
});

describe('the island asks before the tab closes', () => {
  it('while a value put back unsaved sits in a cell without focus', async () => {
    const { doc, client } = mount();
    const b = cell('ma:m-2:Gloss');
    const { c } = await refuseFirst(doc, client, async () => {
      focus(b);
      type(b, 'BBB');
    });
    expect(b.value).toBe('BBB');
    // Focus somewhere with nothing typed: only the values put back are unsaved.
    type(c, c.dataset.orig ?? '');
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it('after the island is gone, while the document is open', async () => {
    const { doc, client } = mount();
    const b = cell('ma:m-2:Gloss');
    const { c } = await refuseFirst(doc, client, async () => {
      focus(b);
      type(b, 'BBB');
    });
    type(c, c.dataset.orig ?? '');
    // Analyze to Comments: the island goes, the document stays open.
    editor.destroy();
    editor = null;
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    releaseCellEngines(doc);
    const after = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });
});

describe('an in-app way out asks', () => {
  it('while a value put back unsaved sits in a cell without focus, until the cell is taken up again', async () => {
    const { doc, client } = mount();
    const b = cell('ma:m-2:Gloss');
    const { c } = await refuseFirst(doc, client, async () => {
      focus(b);
      type(b, 'BBB');
    });
    type(c, c.dataset.orig ?? '');
    expect(b.value).toBe('BBB');
    expect(hasUnsavedDraft()).toMatch(/^Gloss of morpheme "\w+" in sentence 1$/);
    // A later render with the stored value unchanged keeps the question.
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    expect(hasUnsavedDraft()).toMatch(/^Gloss of morpheme "\w+" in sentence 1$/);
    // Taken up again, leaving the cell sends it, so there is nothing to ask.
    focus(b);
    await settle(6);
    expect(hasUnsavedDraft()).toBe(null);
  });

  it('no longer once the document is closed', async () => {
    const { doc, client } = mount();
    const b = cell('ma:m-2:Gloss');
    const { c } = await refuseFirst(doc, client, async () => {
      focus(b);
      type(b, 'BBB');
    });
    type(c, c.dataset.orig ?? '');
    expect(hasUnsavedDraft()).toMatch(/^Gloss of morpheme "\w+" in sentence 1$/);
    // The island alone going (another tab, a history entry on screen) keeps
    // it: it is the document's.
    editor.destroy();
    editor = null;
    expect(hasUnsavedDraft()).toMatch(/^Gloss of morpheme "\w+" in sentence 1$/);
    releaseCellEngines(doc);
    expect(hasUnsavedDraft()).toBe(null);
  });

  it('is there again on an island built again on the same document', async () => {
    const { doc, client } = mount();
    const b = cell('ma:m-2:Gloss');
    const { c } = await refuseFirst(doc, client, async () => {
      focus(b);
      type(b, 'BBB');
    });
    type(c, c.dataset.orig ?? '');
    editor.destroy();
    host.remove();
    ({ host, editor } = mountIsland(doc));
    await settle(30);
    expect(hasUnsavedDraft()).toMatch(/^Gloss of morpheme "\w+" in sentence 1$/);
    expect(cell('ma:m-2:Gloss').value).toBe('BBB');
  });
});

describe('a cell typed in again while its earlier edit waits behind a refusal', () => {
  it('keeps the newer text when the earlier edit comes back unsaved', async () => {
    const { doc, client } = mount();
    const b = cell('ma:m-2:Gloss');
    const before = JSON.parse(JSON.stringify(doc.raw));
    client.documents.get = async () => JSON.parse(JSON.stringify(before));
    const create = client.spans.create;
    let hold;
    let first = true;
    client.spans.create = async (...args) => {
      if (!first) {
        // The server reads back what it stored.
        withGloss(before, 'm-2', args[2]);
        return create(...args);
      }
      first = false;
      await new Promise((r) => (hold = r));
      throw new Error('refused');
    };
    const a = cell('ma:m-1:Gloss');
    focus(a);
    type(a, 'AAA');
    focus(b);
    type(b, 'x');
    focus(a);
    focus(b);
    type(b, 'xyz');
    await settle(6);
    hold();
    await settle(30);
    client.spans.create = create;
    expect(document.activeElement).toBe(b);
    expect(b.value).toBe('xyz');
    // Leaving the cell sends it.
    b.blur();
    await settle(30);
    const gloss = doc.sentences[0].tokens.flatMap((t) => t.morphemes).find((m) => m.id === 'm-2')
      .annotations.Gloss;
    expect(gloss?.value).toBe('xyz');
  });
});

// The second edit of a cell depends on the first (it names the Gloss the first
// was making), so when the first is refused the second is refused too. The
// value put back by the first refusal is not newer typing: the second one's
// refusal puts ITS value back, the last one typed.
describe('a cell edited twice, both edits refused, with focus nowhere', () => {
  it('shows the last value typed', async () => {
    const { doc, client } = mount();
    const before = JSON.parse(JSON.stringify(doc.raw));
    client.documents.get = async () => JSON.parse(JSON.stringify(before));
    const spans = { ...client.spans };
    let hold;
    let first = true;
    for (const method of Object.keys(spans)) {
      client.spans[method] = async () => {
        if (first) {
          first = false;
          await new Promise((r) => (hold = r));
        }
        throw new Error('refused');
      };
    }
    const a = cell('ma:m-1:Gloss');
    const b = cell('ma:m-2:Gloss');
    focus(a);
    type(a, 'AAA');
    focus(b);
    focus(a);
    type(a, 'AAA2');
    focus(b);
    b.blur();
    await settle(6);
    hold();
    await settle(30);
    Object.assign(client.spans, spans);
    expect(cell('ma:m-1:Gloss').value).toBe('AAA2');
  });
});

// One sentence a page, so the two words are on two pages.
describe('a value put back unsaved, on a page the reader leaves', () => {
  let pageSize;
  beforeEach(() => {
    pageSize = IgtEditor.PAGE_SIZE;
    IgtEditor.PAGE_SIZE = 1;
  });
  afterEach(() => {
    IgtEditor.PAGE_SIZE = pageSize;
  });

  function mountPaged() {
    const raw = buildRawDoc({
      sentences: [
        { id: 's-1', begin: 0, end: 3 },
        { id: 's-2', begin: 4, end: 7 },
      ],
    });
    const client = makeFakeClient();
    client.query = async () => ({ results: [] });
    const doc = makeIgtDoc({
      raw,
      project: { id: 'proj-1', vocabs: [], config: {}, maintainers: ['lead@x.com'], writers: [] },
      client,
      user: null,
    });
    ({ host, editor } = mountIsland(doc));
    const before = JSON.parse(JSON.stringify(doc.raw));
    client.documents.get = async () => JSON.parse(JSON.stringify(before));
    const create = client.spans.create;
    let release;
    client.spans.create = async () => {
      client.spans.create = create;
      await new Promise((r) => (release = r));
      throw new Error('refused');
    };
    const refuse = async () => {
      await settle(6);
      release();
    };
    return { doc, refuse };
  }

  it('is still there, and still asked about, when the reader comes back to its page', async () => {
    const { refuse } = mountPaged();
    const a = cell('ma:m-1:Gloss');
    focus(a);
    type(a, 'AAA');
    // Typing somewhere else on the page, so the value goes back unfocused.
    const other = [...host.querySelectorAll('[data-cell-key]')].find((el) => el !== a);
    focus(other);
    type(other, 'x');
    await refuse();
    await settle(30);
    expect(cell('ma:m-1:Gloss').value).toBe('AAA');
    expect(document.activeElement).toBe(other);
    type(other, other.dataset.orig ?? '');
    // The pager's click takes focus off the cell first.
    other.blur();
    editor._setPage(1);
    await settle(6);
    expect(cell('ma:m-1:Gloss')).toBe(null);
    expect(hasUnsavedDraft()).toMatch(/^Gloss of morpheme "\w+" in sentence 1$/);
    editor._setPage(0);
    await settle(6);
    const back = cell('ma:m-1:Gloss');
    expect(back.value).toBe('AAA');
    expect(hasUnsavedDraft()).toMatch(/^Gloss of morpheme "\w+" in sentence 1$/);
    // Taken up again, it is measured against what the server holds.
    focus(back);
    await settle(6);
    expect(back.dataset.orig).toBe('');
    expect(hasUnsavedDraft()).toBe(null);
  });

  // REV-QUEUE2 item 4: an assistant citation or a search hit turning the page
  // removed a focused cell with what was typed into it.
  it('is committed when a citation turns the page while its cell has focus', async () => {
    const { doc } = mountPaged();
    const a = cell('ma:m-1:Gloss');
    focus(a);
    type(a, 'AAA');
    sessionStorage.setItem(
      'igt:focus-sentence',
      JSON.stringify({ docId: doc.id, sentenceId: 's-2' }),
    );
    editor._consumeFocusRequest();
    await settle(6);
    expect(cell('ma:m-1:Gloss')).toBe(null);
    sessionStorage.removeItem('igt:focus-sentence');
    editor._setPage(0);
    await settle(6);
    expect(cell('ma:m-1:Gloss').value).toBe('AAA');
  });

  it('comes back when the refusal answers while the reader is on another page', async () => {
    const { refuse } = mountPaged();
    const a = cell('ma:m-1:Gloss');
    focus(a);
    type(a, 'AAA');
    a.blur();
    editor._setPage(1);
    await settle(6);
    await refuse();
    await settle(30);
    expect(hasUnsavedDraft()).toMatch(/^Gloss of morpheme "\w+" in sentence 1$/);
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    editor._setPage(0);
    await settle(6);
    expect(cell('ma:m-1:Gloss').value).toBe('AAA');
  });

  it('is not asked about once what it was typed into is gone from the document', async () => {
    const { doc, refuse } = mountPaged();
    const a = cell('ma:m-1:Gloss');
    focus(a);
    type(a, 'AAA');
    a.blur();
    editor._setPage(1);
    await settle(6);
    // The server's copy has other morphemes under the first word.
    const gone = JSON.parse(JSON.stringify(doc.raw).replaceAll('"m-1"', '"m-9"'));
    doc.client.documents.get = async () => JSON.parse(JSON.stringify(gone));
    await refuse();
    await settle(30);
    expect(hasUnsavedDraft()).toBe(null);
  });

  // Unified with plaid-ud (the cell engine reads the document, not the
  // cell): a refusal answering while the page is away, over a word someone
  // split meanwhile, is a conflict found at once and kept for its page, not a
  // "Not saved" toast with the value gone.
  it('is a conflict kept for its page when its word was re-cut while away', async () => {
    const { doc, refuse } = mountPaged();
    const a = cell('ma:m-1:Gloss');
    focus(a);
    type(a, 'AAA');
    a.blur();
    editor._setPage(1);
    await settle(6);
    const split = buildRawDoc({
      sentences: [
        { id: 's-1', begin: 0, end: 3 },
        { id: 's-2', begin: 4, end: 7 },
      ],
      words: [
        { id: 'w-1', begin: 0, end: 2 },
        { id: 'w-3', begin: 2, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
      ],
      morphemes: [
        { id: 'm-1', begin: 0, end: 2, precedence: 1, metadata: {} },
        { id: 'm-3', begin: 2, end: 3, precedence: 1, metadata: {} },
        { id: 'm-2', begin: 4, end: 7, precedence: 1, metadata: {} },
      ],
    });
    doc.client.documents.get = async () => JSON.parse(JSON.stringify(split));
    await refuse();
    await settle(30);
    expect(hasUnsavedDraft()).toBe(null);
    expect(editor._cells.conflictOf('ma:m-1:Gloss')).toMatchObject({
      typed: 'AAA',
      recut: { unit: 'word', text: 'th' },
    });
    editor._setPage(0);
    await settle(6);
    const back = cell('ma:m-1:Gloss');
    expect(back.value).toBe('');
    expect(back.closest('.igt-cell__face')?.querySelector('.igt-field-conflict')?.textContent).toBe(
      'Yours: AAA · Esc to keep theirs',
    );
  });

  it('gives way when the stored value moved on while its page was away', async () => {
    const { doc, refuse } = mountPaged();
    const a = cell('ma:m-1:Gloss');
    focus(a);
    type(a, 'AAA');
    const other = [...host.querySelectorAll('[data-cell-key]')].find((el) => el !== a);
    focus(other);
    await refuse();
    await settle(30);
    other.blur();
    editor._setPage(1);
    await settle(6);
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'OTHER', null);
    await settle(6);
    editor._setPage(0);
    await settle(6);
    expect(cell('ma:m-1:Gloss').value).toBe('OTHER');
    expect(hasUnsavedDraft()).toBe(null);
  });
});

// The engine is the document's, so what became of a save is decided with the
// grid gone too: a tab switch while the save is on its way.
describe('a save answered after the grid has gone', () => {
  const holdCreate = (client, answer) => {
    const create = client.spans.create;
    let release;
    const held = new Promise((r) => (release = r));
    client.spans.create = async (...args) => {
      await held;
      if (answer) throw answer;
      return create(...args);
    };
    return () => {
      release();
      return settle(30);
    };
  };
  const glossAndLeave = async (value) => {
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, value);
    c.blur();
    await settle(4);
    editor.destroy();
    host.remove();
  };

  it('shows the refused value as a conflict when the grid is back', async () => {
    const { doc, client } = mount();
    const release = holdCreate(client, httpError(409));
    client.documents.get = async () => withGloss(buildRawDoc({}), 'm-1', 'CAT');
    await glossAndLeave('DOG');
    await release();
    ({ host, editor } = mountIsland(doc));
    expect(cell('ma:m-1:Gloss').value).toBe('CAT');
    expect(note('ma:m-1:Gloss')?.textContent).toBe('Yours: DOG · Enter to keep yours');
  });

  it("that landed is this page's own value to a later refused edit", async () => {
    const { doc, client } = mount();
    const release = holdCreate(client, null);
    await glossAndLeave('DOG');
    await release();
    ({ host, editor } = mountIsland(doc));
    client.documents.get = async () => withGloss(buildRawDoc({}), 'm-1', 'DOG');
    client.spans.update = async () => {
      throw httpError(500);
    };
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'CAT');
    c.blur();
    await settle(30);
    expect(note('ma:m-1:Gloss')).toBeNull();
    expect(cell('ma:m-1:Gloss').value).toBe('CAT');
  });

  it('asks nothing before leaving once the document has closed', async () => {
    const { doc, client } = mount();
    const release = holdCreate(client, httpError(500));
    client.documents.get = async () => buildRawDoc({});
    await glossAndLeave('DOG');
    releaseCellEngines(doc);
    await release();
    expect(hasUnsavedDraft()).toBeNull();
    ({ host, editor } = mountIsland(doc));
  });
});

describe('a value read in under a cell being typed in', () => {
  const typeUnder = async (theirs = 'CAT') => {
    const { doc, client } = mount();
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'DOG');
    client.documents.get = async () => withGloss(buildRawDoc({}), 'm-1', theirs);
    await doc.reload();
    await settle(20);
    expect(c.value).toBe('DOG');
    client.calls.length = 0;
    return { c, client };
  };

  it('is kept when the cell is left, with the typed value under it', async () => {
    const { c, client } = await typeUnder();
    const next = cell('ma:m-2:Gloss');
    focus(next);
    await settle(20);
    expect(client.calls.filter((k) => k.kind.startsWith('spans.'))).toEqual([]);
    expect(c.value).toBe('CAT');
    expect(note('ma:m-1:Gloss')?.textContent).toBe('Yours: DOG · Enter to keep yours');
    expect(document.activeElement).toBe(next);
  });

  it('is what Escape shows', async () => {
    const { c, client } = await typeUnder();
    c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle(10);
    expect(c.value).toBe('CAT');
    expect(client.calls.filter((k) => k.kind.startsWith('spans.'))).toEqual([]);
  });

  it('is what the cell shows when it is left as it was entered', async () => {
    const { c } = await typeUnder();
    type(c, '');
    c.blur();
    await settle(10);
    expect(c.value).toBe('CAT');
    expect(note('ma:m-1:Gloss')).toBeNull();
  });

  it('is left alone when the same was typed', async () => {
    const { c, client } = await typeUnder('DOG');
    c.blur();
    await settle(10);
    expect(client.calls.filter((k) => k.kind.startsWith('spans.'))).toEqual([]);
    expect(note('ma:m-1:Gloss')).toBeNull();
  });
});

describe('Escape after a save of the cell was refused under newer typing', () => {
  it('shows what is stored, not the refused value', async () => {
    const { client } = mount();
    client.documents.get = async () => buildRawDoc({});
    let release;
    client.spans.create = () =>
      new Promise((_, no) => {
        release = () => no(httpError(500));
      });
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'A');
    focus(cell('ma:m-2:Gloss'));
    focus(c);
    type(c, 'AB');
    await settle(6);
    release();
    await settle(30);
    expect(c.value).toBe('AB');
    c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle(6);
    expect(c.value).toBe('');
  });
});

// An unanalyzed word's cells are named by the word until its first write makes
// its morpheme, and by the morpheme after.
describe('a value put back on an unanalyzed word', () => {
  const unanalyzed = () => {
    const raw = buildRawDoc({ morphemes: [] });
    const client = makeFakeClient();
    client.query = async () => ({ results: [] });
    const doc = makeIgtDoc({
      raw,
      project: { id: 'proj-1', vocabs: [], config: {}, maintainers: ['lead@x.com'], writers: [] },
      client,
      user: null,
    });
    ({ host, editor } = mountIsland(doc));
    return { doc, client };
  };
  const glossCell = () =>
    [...host.querySelectorAll('[data-cell-key^="ma:"]')].find((el) =>
      el.dataset.cellKey.endsWith(':Gloss'),
    );

  // Focus rests in another cell, so the value waits in its own.
  const elsewhere = () => host.querySelector('[data-cell-key^="sa:"]');

  it("is kept when another edit makes the word's morpheme", async () => {
    const { doc, client } = unanalyzed();
    client.documents.get = async () => buildRawDoc({ morphemes: [] });
    const real = client.batched;
    client.batched = async () => {
      throw httpError(500);
    };
    const c = glossCell();
    expect(c.dataset.cellKey).toContain('virtual:');
    const word = c.dataset.cellKey.split(':')[2];
    focus(c);
    type(c, 'DOG');
    focus(elsewhere());
    await settle(30);
    expect(glossCell().value).toBe('DOG');
    client.batched = real;
    await doc.updateMorphemeForm(`virtual:${word}`, 'dox');
    await settle(20);
    // The form was respelled, so the gloss is shown as typed for the old one.
    expect(glossCell().dataset.cellKey).not.toContain('virtual:');
    expect(note(glossCell().dataset.cellKey)?.textContent).toContain('DOG');
  });

  it('is kept unsent when the morpheme made reads the same', async () => {
    const { doc, client } = unanalyzed();
    client.documents.get = async () => buildRawDoc({ morphemes: [] });
    const real = client.batched;
    client.batched = async () => {
      throw httpError(500);
    };
    const word = glossCell().dataset.cellKey.split(':')[2];
    focus(glossCell());
    type(glossCell(), 'DOG');
    focus(elsewhere());
    await settle(30);
    client.batched = real;
    await doc.setMorphemeType(`virtual:${word}`, 'root');
    await settle(20);
    expect(glossCell().dataset.cellKey).not.toContain('virtual:');
    expect(glossCell().value).toBe('DOG');
    expect(hasUnsavedDraft()).not.toBeNull();
  });

  it('is the last one typed when two quick edits are refused', async () => {
    const { client } = unanalyzed();
    client.documents.get = async () => buildRawDoc({ morphemes: [] });
    let release;
    client.batched = () =>
      new Promise((_, no) => {
        release = () => no(httpError(500));
      });
    focus(glossCell());
    type(glossCell(), 'A');
    document.activeElement.blur();
    await settle(4);
    focus(glossCell());
    type(glossCell(), 'B');
    document.activeElement.blur();
    document.activeElement?.blur();
    await settle(4);
    release();
    await settle(30);
    expect(glossCell().value).toBe('B');
  });
});
