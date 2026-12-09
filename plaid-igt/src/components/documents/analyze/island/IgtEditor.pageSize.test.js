// @vitest-environment jsdom
// jsdom, because happy-dom picks the wrong option of a select lit draws.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { PAGE_SIZE_STORAGE_KEY, readPageSize, writePageSize } from './editor/pageSize.js';
import { buildRawDoc, makeFakeClient, makeIgtDoc, mountIsland } from '@/domain/test-helpers.js';

// Sentences per page: a person picks 5, 10, 25 or 50 beside the pager, the
// pick is kept in this browser for every document, and the page shown after a
// change is the one holding the sentence the reader was on.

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
  vi.unstubAllGlobals();
  localStorage.removeItem(PAGE_SIZE_STORAGE_KEY);
  vi.restoreAllMocks();
});

// `n` sentences of one word each: "w0 w1 w2 …", sentence i is "w<i>".
function mount(n, opts = {}) {
  const words = [];
  const sentences = [];
  let at = 0;
  const parts = [];
  for (let i = 0; i < n; i++) {
    const w = `w${i}`;
    words.push({ id: `w-${i}`, begin: at, end: at + w.length });
    sentences.push({ id: `s-${i}`, begin: at, end: at + w.length + (i < n - 1 ? 1 : 0) });
    parts.push(w);
    at += w.length + 1;
  }
  const raw = buildRawDoc({ body: parts.join(' '), words, sentences });
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({ raw, client });
  ({ host, editor } = mountIsland(doc, opts));
  return doc;
}

const selects = () => [...host.querySelectorAll('select.igt-pager__size')];
const shown = () => [...host.querySelectorAll('.igt-sentence')].map((el) => el.dataset.sentenceId);
const label = () => host.querySelector('.igt-toolbar .igt-pager__label')?.textContent.trim();
const pick = (select, value) => {
  select.value = String(value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
};

describe('the sentences-per-page select', () => {
  it('offers 5, 10, 25 and 50 per page, 25 by default', () => {
    mount(30);
    const [top] = selects();
    expect([...top.options].map((o) => o.textContent.trim())).toEqual([
      '5 per page',
      '10 per page',
      '25 per page',
      '50 per page',
    ]);
    expect(top.getAttribute('aria-label')).toBe('Sentences per page');
    expect(top.value).toBe('25');
    expect(shown()).toHaveLength(25);
  });

  it('shows in the run row and in the foot pager when there are pages', () => {
    mount(30);
    expect(selects()).toHaveLength(2);
    expect(host.querySelector('.igt-toolbar select.igt-pager__size')).not.toBeNull();
    expect(host.querySelector('.igt-pager-foot select.igt-pager__size')).not.toBeNull();
  });

  it('shows beside the count of a document that fits on one page', () => {
    mount(20);
    expect(host.querySelector('.igt-toolbar .igt-pager')).toBeNull();
    expect(host.querySelector('.igt-toolbar .igt-toolbar__count')).not.toBeNull();
    expect(selects()).toHaveLength(1);
    pick(selects()[0], 5);
    expect(shown()).toEqual(['s-0', 's-1', 's-2', 's-3', 's-4']);
    expect(label()).toBe('1–5 of 20');
  });

  it('does not show for a document of five sentences or fewer', () => {
    mount(5);
    expect(selects()).toHaveLength(0);
  });

  it('shows for a document of six sentences', () => {
    mount(6);
    expect(selects()).toHaveLength(1);
  });
});

describe('changing the size', () => {
  it('keeps the page that holds the first sentence on screen, and tells the URL in place', () => {
    const told = [];
    mount(60, { page: 1, onPageChange: (p, o) => told.push([p, o]) });
    expect(shown()[0]).toBe('s-25');
    // s-30 is the first sentence whose bottom is below the top of the window.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      const id = this.dataset?.sentenceId;
      const i = id ? Number(id.slice(2)) : 0;
      return { top: (i - 30) * 100, bottom: (i - 29) * 100 - 1, left: 0, right: 0 };
    });
    pick(selects()[0], 10);
    expect(editor._page).toBe(3);
    expect(shown()[0]).toBe('s-30');
    expect(label()).toBe('31–40 of 60');
    expect(told).toEqual([[3, { replace: true }]]);
    expect(localStorage.getItem(PAGE_SIZE_STORAGE_KEY)).toBe('10');
  });

  it('keeps the page that holds the sentence of the cell focus came from', () => {
    mount(60);
    const cell = host.querySelector('[data-sentence-id="s-17"] .igt-field');
    const select = selects()[0];
    select.dispatchEvent(new FocusEvent('focus', { relatedTarget: cell }));
    pick(select, 5);
    expect(editor._page).toBe(3);
    expect(shown()).toEqual(['s-15', 's-16', 's-17', 's-18', 's-19']);
    // A second pick with the select still focused keeps the same sentence.
    pick(selects()[0], 50);
    expect(editor._page).toBe(0);
    expect(shown()).toContain('s-17');
  });

  it('with nothing on screen to go by, keeps the first sentence of the page', () => {
    mount(60, { page: 2 });
    pick(selects()[0], 10);
    // s-50, the first sentence of page 3 at 25, is on page 6 at 10.
    expect(editor._page).toBe(5);
    expect(shown()[0]).toBe('s-50');
  });

  it('leaves the URL alone when the page number stays the same', () => {
    const told = [];
    mount(60, { onPageChange: (p) => told.push(p) });
    pick(selects()[0], 10);
    expect(editor._page).toBe(0);
    expect(shown()).toHaveLength(10);
    expect(told).toEqual([]);
  });

  it('turns pages, search hits and the label at the new size', () => {
    mount(60);
    pick(selects()[0], 5);
    host.querySelector('.igt-toolbar .igt-pager__btn[aria-label="Next page"]').click();
    expect(shown()[0]).toBe('s-5');
    expect(label()).toBe('6–10 of 60');
    host.querySelector('.igt-toolbar .igt-pager__btn[aria-label="Last page"]').click();
    expect(editor._page).toBe(11);
    expect(shown()).toEqual(['s-55', 's-56', 's-57', 's-58', 's-59']);
    // The URL names a page past the end: the last is shown.
    editor.setPage(40);
    expect(editor._page).toBe(11);
  });

  it('lands a search hit, a citation or a comment on its page at the new size', () => {
    const doc = mount(60);
    pick(selects()[0], 5);
    editor.focusSentence({ documentId: doc.id, focus: 's-17' });
    expect(editor._page).toBe(3);
    expect(shown()).toContain('s-17');
  });
});

// Chrome changes a closed select on every arrow key, so a change from the foot
// does not scroll to the top, and focus stays on a select kept in sight.
describe('a change from the foot select', () => {
  const foot = () => host.querySelector('.igt-pager-foot select.igt-pager__size');
  const top = () => host.querySelector('.igt-toolbar select.igt-pager__size');
  const scrolls = () => {
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    return spy;
  };
  afterEach(() => {
    delete Element.prototype.scrollIntoView;
  });

  it('scrolls only to keep the foot select in sight, and focus stays on it', () => {
    const scrolled = scrolls();
    mount(60);
    foot().focus();
    pick(foot(), 10);
    expect(shown()).toHaveLength(10);
    expect(document.activeElement).toBe(foot());
    expect(foot().value).toBe('10');
    expect(scrolled.mock.contexts).toEqual([foot()]);
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('puts focus on the top select when the new size leaves one page', () => {
    const scrolled = scrolls();
    mount(30);
    foot().focus();
    pick(foot(), 50);
    expect(foot()).toBeNull();
    expect(document.activeElement).toBe(top());
    expect(top().value).toBe('50');
    expect(scrolled.mock.contexts).toEqual([top()]);
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('keeps the sentence the first pick kept when focus moves to the top select', () => {
    mount(30);
    const cell = host.querySelector('[data-sentence-id="s-17"] .igt-field');
    foot().dispatchEvent(new FocusEvent('focus', { relatedTarget: cell }));
    pick(foot(), 50);
    expect(document.activeElement).toBe(top());
    pick(top(), 5);
    expect(shown()).toEqual(['s-15', 's-16', 's-17', 's-18', 's-19']);
  });
});

describe('the stored size', () => {
  it('is the size the next island opens with', () => {
    writePageSize(10);
    mount(30);
    expect(shown()).toHaveLength(10);
    expect(selects()[0].value).toBe('10');
  });

  it('is ignored when it is not one of the choices', () => {
    localStorage.setItem(PAGE_SIZE_STORAGE_KEY, '7');
    expect(readPageSize()).toBeNull();
    mount(30);
    expect(shown()).toHaveLength(25);
  });

  it('storage that throws leaves the default, and a pick still applies', () => {
    const denied = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied });
    expect(readPageSize()).toBeNull();
    expect(() => writePageSize(5)).not.toThrow();
    mount(30);
    expect(shown()).toHaveLength(25);
    pick(selects()[0], 5);
    expect(shown()).toHaveLength(5);
  });
});
