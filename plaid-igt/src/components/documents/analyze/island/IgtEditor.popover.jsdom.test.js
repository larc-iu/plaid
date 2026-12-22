// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { keys } from '@/lib/keymap.js';
import { buildRawDoc, makeFakeClient, makeIgtDoc, mountIsland } from '@/domain/test-helpers.js';

// jsdom, not the happy-dom the rest of the suite runs in. Its HTML parser
// follows the spec, as a browser's does, and happy-dom's does not: a stray
// quote after an unquoted attribute binding once landed inside the style
// value here, where only a spec parser rejects the declaration.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

const VOCAB = {
  id: 'v1',
  name: 'Lexicon',
  config: { igt: { fields: { gloss: { inline: true } } } },
  items: [
    { id: 'h', form: 'kat', metadata: { gloss: 'cat' } },
    { id: 's', form: 'kat', metadata: { gloss: 'lion', parent: 'h', senseOrder: 1 } },
  ],
};

let host;
afterEach(() => {
  host?.remove();
  host = null;
});

describe('the popover entry list', () => {
  it('indents a sense under the headword it is listed with', () => {
    const client = makeFakeClient();
    client.query = async () => ({ results: [] });
    const doc = makeIgtDoc({
      raw: buildRawDoc({ body: 'the kat' }),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {}, igt: {} } },
      vocabularies: { v1: structuredClone(VOCAB) },
      client,
    });
    ({ host } = mountIsland(doc));
    const opener = [...host.querySelectorAll('.igt-vocab__opener')].at(-1);
    opener.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const rows = [...host.querySelectorAll('.igt-vocab-pop__item')];
    const head = rows.find((r) => r.textContent.includes('cat'));
    const sense = rows.find((r) => r.textContent.includes('lion'));
    expect(head).toBeTruthy();
    expect(sense).toBeTruthy();
    // Grouping the list by headword only reads as grouping if a sense indents.
    expect(head.style.getPropertyValue('--igt-depth')).toBe('');
    expect(sense.style.getPropertyValue('--igt-depth')).toBe('1');
  });
});

// A scroll with the popover open places it again. By a guessed height a list
// taller than the guess ended past the bottom of the window (CW-BROWSER S5-1).
describe('a scroll with the popover open', () => {
  it('places it again by the height it has', async () => {
    const client = makeFakeClient();
    client.query = async () => ({ results: [] });
    const doc = makeIgtDoc({
      raw: buildRawDoc({ body: 'the kat' }),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {}, igt: {} } },
      vocabularies: { v1: structuredClone(VOCAB) },
      client,
    });
    let editor;
    ({ host, editor } = mountIsland(doc));
    const key = [...host.querySelectorAll('.igt-vocab__opener')].at(-1).dataset.popOpener;
    host.querySelector(`[data-pop-opener="${key}"]`).click();
    const pop = host.querySelector('[data-igt-pop]');
    Object.defineProperty(pop, 'offsetHeight', { configurable: true, value: 400 });
    // The grid has scrolled: the opener now stands 420px down a 768px window,
    // with no room for 400px under it or over it.
    const opener = host.querySelector(`[data-pop-opener="${key}"]`);
    opener.getBoundingClientRect = () => ({ left: 100, top: 400, bottom: 420, width: 40 });
    editor._repositionPopover();
    await new Promise((r) => requestAnimationFrame(r));
    expect(window.innerHeight).toBe(768);
    expect(host.querySelector('[data-igt-pop]').style.top).toBe('360px');
  });
});

// "Link every…" on the first click: before the token has a link, the
// highlighted row offers to take the other unlinked tokens reading the same.
describe('taking every same-form token along with the first link', () => {
  const open = (body) => {
    const client = makeFakeClient();
    client.query = async () => ({ results: [] });
    const doc = makeIgtDoc({
      raw: buildRawDoc({
        body,
        words: body.split(' ').map((w, i) => ({ id: `w-${i + 1}`, begin: i * 4, end: i * 4 + 3 })),
      }),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {}, igt: {} } },
      vocabularies: { v1: structuredClone(VOCAB) },
      client,
    });
    ({ host } = mountIsland(doc));
    // The first WORD-level opener, on the first "kat".
    host
      .querySelector('.igt-vocab__opener')
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return { doc, client };
  };
  const linkedForms = (doc) => doc.sentences[0].tokens.map((t) => t.vocabItem?.id ?? null);

  it('offers the chip on the highlighted row, counting this token too', () => {
    open('kat kat kat');
    const chips = [...host.querySelectorAll('.igt-vocab-pop__item .igt-vocab-pop__take-all')];
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent.trim()).toBe('all ×3');
  });

  it('offers nothing when no other token reads the same', () => {
    open('the kat');
    expect(host.querySelector('.igt-vocab-pop__take-all')).toBeNull();
  });

  it('links them all from the chip, and only this one from the row', async () => {
    const { doc } = open('kat kat kat');
    host
      .querySelector('.igt-vocab-pop__item .igt-vocab-pop__take-all')
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(linkedForms(doc).filter(Boolean)).toHaveLength(3));
    expect(new Set(linkedForms(doc)).size).toBe(1);
  });

  it('links them all on Shift+click of the row, and one on a plain click', async () => {
    const click = (init) =>
      host
        .querySelector('.igt-vocab-pop__item')
        .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    const { doc } = open('kat kat kat');
    click({ shiftKey: true });
    await vi.waitFor(() => expect(linkedForms(doc).filter(Boolean)).toHaveLength(3));

    host.remove();
    const second = open('kat kat kat');
    click({});
    await vi.waitFor(() => expect(linkedForms(second.doc).filter(Boolean)).toHaveLength(1));
  });

  const searchKey = (init) =>
    host
      .querySelector('.igt-vocab-pop__search')
      .dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

  it('links them all on Shift+Enter, and one on Enter', async () => {
    const { doc } = open('kat kat kat');
    searchKey({ key: 'Enter', shiftKey: true });
    await vi.waitFor(() => expect(linkedForms(doc).filter(Boolean)).toHaveLength(3));

    host.remove();
    const second = open('kat kat kat');
    searchKey({ key: 'Enter' });
    await vi.waitFor(() => expect(linkedForms(second.doc).filter(Boolean)).toHaveLength(1));
  });

  // "Create as typed AND link them all" is one chord, and it used to be read
  // here by testing for Ctrl/Cmd and Shift by hand, so it went on meaning
  // that after a person moved it.
  afterEach(() => keys.setOverrides({}));

  it('follows the table when the create-and-link-all chord is rebound', async () => {
    const { doc } = open('kat kat kat');
    searchKey({ key: 'Enter', ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(linkedForms(doc).filter(Boolean)).toHaveLength(3));

    host.remove();
    keys.setOverrides({ 'popover.createAndLinkAll': ['Alt+g'] });
    const moved = open('kat kat kat');
    searchKey({ key: 'g', altKey: true });
    await vi.waitFor(() => expect(linkedForms(moved.doc).filter(Boolean)).toHaveLength(3));

    // And the chord it left behind is a plain Enter again: one link.
    host.remove();
    const old = open('kat kat kat');
    searchKey({ key: 'Enter', ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(linkedForms(old.doc).filter(Boolean)).toHaveLength(1));
  });
});

// A click on another lexicon's tab is a step on the way to typing: the search
// box has the keys (the arrows, Enter, typing), so focus goes back there
// rather than staying on the tab, where every key did nothing.
describe('switching lexicons in the popover', () => {
  it('hands focus back to the search box, with the other lexicon shown', () => {
    const client = makeFakeClient();
    client.query = async () => ({ results: [] });
    const other = { id: 'v2', name: 'Other', config: {}, items: [{ id: 'o', form: 'kat' }] };
    const doc = makeIgtDoc({
      raw: buildRawDoc({ body: 'the kat' }),
      project: {
        id: 'proj-1',
        vocabs: [{ id: 'v1' }, { id: 'v2' }],
        config: { plaid: {}, igt: {} },
      },
      vocabularies: { v1: structuredClone(VOCAB), v2: other },
      client,
    });
    ({ host } = mountIsland(doc));
    [...host.querySelectorAll('.igt-vocab__opener')]
      .at(-1)
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const search = () => host.querySelector('.igt-vocab-pop__search');
    const tab = (name) =>
      [...host.querySelectorAll('.igt-vocab-pop__vocabtab')].find((t) =>
        t.textContent.includes(name),
      );
    const inactive = [...host.querySelectorAll('button.igt-vocab-pop__vocabtab')][0];
    expect(inactive).toBeTruthy();
    const name = inactive.querySelector('.igt-vocab-pop__vtab-name').textContent;
    // A click focuses the button it lands on before the handler runs.
    inactive.focus();
    inactive.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(tab(name).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(search());
  });
});

// H-VOCAB-2: "kat " in the search left the entry "kat" out, listed a longer
// one, and Enter linked it.
describe('spaces around what is searched for in the popover', () => {
  it('are ignored, on a word as on a morpheme', () => {
    const client = makeFakeClient();
    client.query = async () => ({ results: [] });
    const doc = makeIgtDoc({
      raw: buildRawDoc({ body: 'the kat' }),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {}, igt: {} } },
      vocabularies: {
        v1: {
          id: 'v1',
          name: 'Lexicon',
          config: {},
          items: [
            { id: 'long', form: 'kat montés', metadata: {} },
            { id: 'short', form: 'kat', metadata: {} },
          ],
          vocabLinks: [],
        },
      },
      client,
    });
    ({ host } = mountIsland(doc));
    host
      .querySelector('.igt-vocab__opener')
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const listed = (typed) => {
      const search = host.querySelector('.igt-vocab-pop__search');
      search.value = typed;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      expect(host.querySelector('.igt-vocab-pop__search').value).toBe(typed);
      return [...host.querySelectorAll('.igt-vocab-pop__item')].map((r) => r.textContent.trim());
    };
    const plain = listed('kat');
    expect(plain.length).toBeGreaterThan(1);
    expect(plain[0]).not.toContain('montés');
    expect(listed('kat ')).toEqual(plain);
    expect(listed(' kat')).toEqual(plain);
  });
});
