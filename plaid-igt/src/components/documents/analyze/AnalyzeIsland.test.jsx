import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { AuthContext } from '@ui/contexts/useAuth.js';
import { SubjectContext } from '@ui/components/assistant/subject.js';
import { DOCK_MIN_WINDOW } from '@ui/components/assistant/panelWidth.js';
import { buildRawDoc, makeFakeClient, resetIds, makeIgtDoc } from '@/domain/test-helpers.js';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { analyzeFocus, askSentenceFocus } from '../hooks/focusHandoff.js';
import { IgtEditor } from './island/IgtEditor.js';
import { AnalyzeIsland } from './AnalyzeIsland.jsx';
import { readLastSentence, writeLastSentence } from './lastSentence.js';

// The React side of the island's asks. The island is built once, so what it
// is handed has to reach what the page holds NOW: a goToTab made under an
// older query string would write the tab onto that older URL, and everything
// the address picked up since (a focused sentence, a search) would be lost.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('./AutoAnalyzeDialog.jsx', () => ({
  AutoAnalyzeDialog: ({ open }) => <div data-auto-analyze={open ? 'open' : 'closed'} />,
}));

let doc;
let view;

const page = ({ goToTab, ask = vi.fn(), url = '/doc', ...ctx } = {}) => (
  <MemoryRouter initialEntries={[url]}>
    <Routes>
      <Route path="/doc" element={island({ goToTab, ask, ...ctx })} />
    </Routes>
    <Where />
  </MemoryRouter>
);

const seen = { search: null, navigate: null };
const Where = () => {
  seen.search = useLocation().search;
  seen.navigate = useNavigate();
  return null;
};

const island = ({ goToTab, ask, ...ctx }) => (
  <AuthContext.Provider value={{ user: null }}>
    <SubjectContext.Provider value={{ ask }}>
      <DocumentProvider
        value={{
          doc,
          readOnly: false,
          comments: null,
          canWrite: true,
          canManage: false,
          assistantOnline: true,
          goToTab,
          ...ctx,
        }}
      >
        <AnalyzeIsland />
      </DocumentProvider>
    </SubjectContext.Provider>
  </AuthContext.Provider>
);

const click = (el, init = {}) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));

const makeDoc = (raw) => {
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  return makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: [], config: {}, maintainers: ['lead@x.com'], writers: [] },
    client,
    user: null,
  });
};

beforeEach(() => {
  resetIds();
  sessionStorage.clear();
  localStorage.clear();
  window.innerWidth = DOCK_MIN_WINDOW;
  doc = makeDoc(buildRawDoc({}));
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  vi.restoreAllMocks();
});

describe('AnalyzeIsland', () => {
  it("sends the island's tab requests to the goToTab the page holds now", async () => {
    doc = makeDoc(buildRawDoc({ words: [] }));
    const first = vi.fn();
    const second = vi.fn();
    view = await renderComponent(page({ goToTab: first }));
    await view.rerender(page({ goToTab: second }));
    await view.step(() => click(view.container.querySelector('.igt-empty__cta')));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('tokenize');
  });

  // An analysis planned on the text before the save landed on another word.
  it('takes no edit while a Baseline save is on its way', async () => {
    const raw = buildRawDoc({ morphemes: [] });
    raw.textLayers[0].text.digest = 'd0';
    doc = makeDoc(raw);
    let land;
    doc._client.texts.edit = () => new Promise((_, no) => (land = () => no(new Error('refused'))));
    view = await renderComponent(page({ goToTab: vi.fn() }));
    const cell = () => view.container.querySelector('.igt-morph-field');
    expect(cell().disabled).toBe(false);
    let saving;
    await view.step(() => {
      saving = doc.saveBaselineText(`tai ${doc.body}`);
    });
    expect(cell().disabled).toBe(true);
    await view.step(async () => {
      await vi.waitFor(() => expect(land).toBeTypeOf('function'));
      land();
      await saving;
    });
    expect(cell().disabled).toBe(false);
  });

  it('opens the Auto-analyze dialog from the toolbar button', async () => {
    view = await renderComponent(page({ goToTab: vi.fn() }));
    expect(view.container.querySelector('[data-auto-analyze]').dataset.autoAnalyze).toBe('closed');
    const button = [...view.container.querySelectorAll('.igt-toolbar__btn')].find((b) =>
      b.textContent.includes('Auto-analyze'),
    );
    await view.step(() => click(button));
    expect(view.container.querySelector('[data-auto-analyze]').dataset.autoAnalyze).toBe('open');
  });

  it('puts Auto-analyze at the end of the toolbar, with the status pill just before it', async () => {
    view = await renderComponent(page({ goToTab: vi.fn() }));
    const bar = view.container.querySelector('.igt-toolbar');
    const end = bar.querySelector('.igt-toolbar__end');
    expect(end.textContent).toContain('Auto-analyze');
    expect(end.previousElementSibling.classList.contains('igt-status-mount')).toBe(true);
    // One item takes the free space. Two would split it and float the pill
    // in the middle of the row.
    expect([...bar.children].filter((c) => c.classList.contains('ms-auto'))).toHaveLength(1);
  });

  it('asks the assistant panel about the sentence Ask was pressed under', async () => {
    const ask = vi.fn();
    view = await renderComponent(page({ goToTab: vi.fn(), ask }));
    await view.step(() => click(view.container.querySelector('.igt-ask')));
    expect(ask).toHaveBeenCalledWith({ ref: 's1', label: 'Sentence' });
  });

  it('hands a citation into the document to the island while it is up, and not after', async () => {
    const focus = vi.spyOn(IgtEditor.prototype, 'focusSentence');
    view = await renderComponent(page({ goToTab: vi.fn() }));
    const req = { documentId: doc.id, focus: doc.sentences[0].id, begin: null };
    askSentenceFocus(req);
    expect(focus).toHaveBeenCalledWith(req);
    await view.unmount();
    view = null;
    askSentenceFocus(req);
    expect(focus).toHaveBeenCalledTimes(1);
  });
});

describe('the changes of a History entry', () => {
  it('are marked where they stand, and taken off, without building the grid again', async () => {
    doc = makeDoc(buildRawDoc({}));
    const [s] = doc.sentences;
    const highlight = {
      ids: new Set([s.id]),
      keys: new Set(['ma:m-1:Gloss', 'mf:m-2', 'word:w-1']),
    };
    const goToTab = vi.fn();
    view = await renderComponent(page({ goToTab }));
    const marked = () =>
      [...view.container.querySelectorAll('.igt-changed')].map(
        (el) => el.dataset.cellKey ?? el.textContent.trim(),
      );
    const cell = view.container.querySelector('[data-cell-key="ma:m-1:Gloss"]');
    expect(marked()).toEqual([]);
    await view.rerender(page({ goToTab, highlight }));
    expect(marked()).toEqual(['1', 'the', 'ma:m-1:Gloss', 'mf:m-2']);
    expect(view.container.querySelector('.igt-sentence h3').textContent).toContain(
      'Changed in this entry',
    );
    expect(view.container.querySelector('[data-cell-key="ma:m-1:Gloss"]')).toBe(cell);
    await view.rerender(page({ goToTab, highlight: null }));
    expect(marked()).toEqual([]);
  });
});

// A reload went back to page 1 of 27, and a link could not name a page.
describe('the page of sentences', () => {
  // n one-word sentences, "ab ab ab ...".
  const sentences = (n) =>
    buildRawDoc({
      body: Array.from({ length: n }, () => 'ab').join(' '),
      words: Array.from({ length: n }, (_, i) => ({ id: `w-${i}`, begin: 3 * i, end: 3 * i + 2 })),
      sentences: Array.from({ length: n }, (_, i) => ({
        id: `s-${i}`,
        begin: 3 * i,
        end: 3 * i + 2,
      })),
    });
  const PAGE_SIZE = IgtEditor.PAGE_SIZE;
  const label = () => view.container.querySelector('.igt-pager__label')?.textContent;
  const pagerButton = (name) =>
    view.container.querySelector(`.igt-pager button[aria-label="${name}"]`);
  beforeEach(() => {
    IgtEditor.PAGE_SIZE = 2;
  });
  afterEach(() => {
    IgtEditor.PAGE_SIZE = PAGE_SIZE;
  });

  it('is written to the URL as it turns, and Back turns it back', async () => {
    doc = makeDoc(sentences(5));
    view = await renderComponent(page({ goToTab: vi.fn() }));
    expect(label()).toBe('1–2 of 5');
    // Page 1 too: an address copied from it opens page 1 for whoever has it.
    expect(seen.search).toBe('?page=1');
    await view.step(() => click(pagerButton('Next page')));
    expect(label()).toBe('3–4 of 5');
    expect(seen.search).toBe('?page=2');
    await view.step(() => seen.navigate(-1));
    expect(seen.search).toBe('?page=1');
    expect(label()).toBe('1–2 of 5');
  });

  it('puts the page it shows in the URL when the one named is past the end', async () => {
    doc = makeDoc(sentences(5));
    view = await renderComponent(page({ goToTab: vi.fn(), url: '/doc?page=9' }));
    expect(label()).toBe('5–5 of 5');
    expect(seen.search).toBe('?page=3');
  });

  it('opens on the page the URL names', async () => {
    doc = makeDoc(sentences(5));
    view = await renderComponent(page({ goToTab: vi.fn(), url: '/doc?page=3' }));
    expect(label()).toBe('5–5 of 5');
  });

  // Going from one History entry to the next, or back to the document now.
  it('turns to the sentence the reader was at when another version comes, and lands there', async () => {
    doc = makeDoc(sentences(9));
    const land = vi.fn();
    const place = { target: vi.fn(() => null), land };
    view = await renderComponent(page({ goToTab: vi.fn(), url: '/doc?page=2', place }));
    expect(label()).toBe('3–4 of 9');
    expect(land).not.toHaveBeenCalled();
    doc = makeDoc(sentences(9));
    place.target.mockImplementation((items) => items.find((s) => s.id === 's-5'));
    await view.rerender(page({ goToTab: vi.fn(), url: '/doc?page=2', place }));
    expect(label()).toBe('5–6 of 9');
    expect(seen.search).toBe('?page=3');
    expect(land.mock.calls[0][0].dataset.place).toBe('s-5');
    expect(land.mock.calls[0][0].dataset.placeAt).toBe('5');
    expect(readLastSentence('doc-1')).toBeNull();
  });

  // A text reopens at the sentence last worked on (2026-12-26).
  describe('and the sentence last worked on', () => {
    const open = async (url) => {
      doc = makeDoc(sentences(9));
      view = await renderComponent(page({ goToTab: vi.fn(), url }));
      await view.step(() => new Promise((r) => requestAnimationFrame(() => r())));
    };
    const at = (i) => ({ sentenceId: `s-${i}`, index: i });
    const keep = (i) => writeLastSentence('doc-1', at(i));
    const last = () => readLastSentence('doc-1');
    const cellOf = (i) =>
      view.container.querySelector(`[data-sentence-id="s-${i}"] input.igt-morph-field`);
    let scrolled;
    beforeEach(() => {
      scrolled = [];
      // A sentence past the first of the page stands below the window.
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
        const first = !this.previousElementSibling?.classList.contains('igt-sentence');
        const top = first ? 100 : 5000;
        return { top, bottom: top + 50, height: 50, left: 0, right: 0, width: 0 };
      });
      HTMLElement.prototype.scrollIntoView = function scroll() {
        if (this.dataset.sentenceId) scrolled.push(this.dataset.sentenceId);
      };
    });

    it('opens on its page with the sentence in view, and takes no focus', async () => {
      doc = makeDoc(sentences(1));
      expect(doc.id).toBe('doc-1');
      keep(5);
      await open('/doc');
      expect(label()).toBe('5–6 of 9');
      expect(seen.search).toBe('?page=3');
      expect(scrolled).toContain('s-5');
      expect(document.activeElement).toBe(document.body);
      // Back leaves the document, not the turn to the page.
      expect(last()).toEqual(at(5));
    });

    it('leaves a sentence already in view where it is', async () => {
      keep(4);
      await open('/doc');
      expect(label()).toBe('5–6 of 9');
      expect(scrolled).toEqual([]);
    });

    it('keeps the page an address names, and shows the sentence when it is on it', async () => {
      keep(5);
      await open('/doc?page=2');
      expect(label()).toBe('3–4 of 9');
      expect(scrolled).toEqual([]);
      await view.unmount();
      await open('/doc?page=3');
      expect(label()).toBe('5–6 of 9');
      expect(scrolled).toContain('s-5');
    });

    it('stays on page 1 when the address says page 1', async () => {
      keep(5);
      await open('/doc?page=1');
      expect(label()).toBe('1–2 of 9');
      expect(scrolled).toEqual([]);
      await view.unmount();
      keep(1);
      await open('/doc?page=1');
      expect(label()).toBe('1–2 of 9');
      expect(scrolled).toContain('s-1');
      expect(seen.search).toBe('?page=1');
    });

    it('is where a link to a sentence that is gone opens', async () => {
      keep(5);
      analyzeFocus.write({ docId: 'doc-1', sentenceId: 'gone', begin: null });
      await open('/doc?focusSentence=gone');
      expect(label()).toBe('5–6 of 9');
      expect(scrolled).toContain('s-5');
      expect(analyzeFocus.read()).toBeNull();
    });

    it('gives way to a sentence handed over, and to one the address names', async () => {
      keep(5);
      analyzeFocus.write({ docId: 'doc-1', sentenceId: 's-8', begin: null });
      await open('/doc');
      expect(label()).toBe('9–9 of 9');
      await view.unmount();
      // The tab come back to: the handoff was used, the address still says it.
      await open('/doc?focusSentence=s-3');
      expect(label()).toBe('3–4 of 9');
    });

    it('opens on the page of its place when it is gone, and at the start past the end', async () => {
      writeLastSentence('doc-1', { sentenceId: 'gone', index: 6 });
      await open('/doc');
      expect(label()).toBe('7–8 of 9');
      await view.unmount();
      writeLastSentence('doc-1', { sentenceId: 'gone', index: 60 });
      await open('/doc');
      expect(label()).toBe('1–2 of 9');
    });

    it('is the one a cell takes focus in, or the first of a page turned to', async () => {
      await open('/doc');
      expect(last()).toBeNull();
      await view.step(() => cellOf(1).focus());
      expect(last()).toEqual(at(1));
      await view.step(() => click(pagerButton('Next page')));
      expect(last()).toEqual(at(2));
      await view.step(() => cellOf(3).focus());
      expect(last()).toEqual(at(3));
      await view.step(() => seen.navigate(-1));
      expect(label()).toBe('1–2 of 9');
      expect(last()).toEqual(at(0));
    });

    it('drops the sentence a link named from the address once another is worked on', async () => {
      analyzeFocus.write({ docId: 'doc-1', sentenceId: 's-2', begin: null });
      await open('/doc?tab=analyze&focusSentence=s-2&focusWord=6');
      expect(label()).toBe('3–4 of 9');
      await view.step(() => cellOf(2).focus());
      expect(seen.search).toContain('focusSentence=s-2');
      await view.step(() => cellOf(3).focus());
      expect(seen.search).toBe('?tab=analyze&page=2');
    });

    it('follows a link to another sentence without the turn counting as a place', async () => {
      await open('/doc?page=4');
      await view.step(() => cellOf(7).focus());
      await view.step(() => seen.navigate('/doc?focusSentence=s-1'));
      expect(label()).toBe('1–2 of 9');
      expect(seen.search).toBe('?focusSentence=s-1&page=1');
      expect(last()).toEqual(at(7));
    });
  });
});
