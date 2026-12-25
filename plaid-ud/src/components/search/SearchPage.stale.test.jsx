import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// The page acts on what it shows, never on a box edited since:
// - H3-6-1: a preview stayed live after the box changed, and Apply wrote the
//   OLD rule, then re-previewed the NEW text.
// - H3-6-4: the preview re-run after an apply ticked again the sentences the
//   maintainer had unticked.
// - H3-6-5: Count by counted the pattern now in the box, not the search shown.
// - H3-6-6: the results' page was not in the URL, so Back from a hit landed
//   on page 1.

const query = vi.hoisted(() => ({ fn: null }));
const client = vi.hoisted(() => ({
  projects: {
    get: async (id) => ({ id, name: 'P' }),
    listDocuments: async () => [{ id: 'd1', name: 'Doc' }],
  },
  query: (...args) => query.fn(...args),
  server: { limits: async () => ({}) },
}));
vi.mock('@ui/contexts/useAuth.js', () => ({
  useAuth: () => ({ getClient: () => client, user: { id: 'u1' } }),
}));
vi.mock('../projects/ProjectTabs.jsx', () => ({ ProjectTabs: () => null }));
vi.mock('./QuickSearch.jsx', () => ({ QuickSearch: () => null }));
vi.mock('./GrewHelp.jsx', () => ({ GrewHelp: () => null }));
vi.mock('../../utils/udLayerUtils.js', async (orig) => ({
  ...(await orig()),
  getUdLayerInfo: () => ({
    isConfigured: true,
    sentenceTokenLayer: { id: 's' },
    morphemeTokenLayer: { id: 'm' },
  }),
}));
vi.mock('./grewToHighlight.js', () => ({
  groupResults: (results) => results,
}));
const compiled = vi.hoisted(() => ({ fn: null }));
vi.mock('../../grew/index.js', async (orig) => ({
  ...(await orig()),
  parseAndCompile: (...args) => compiled.fn(...args),
}));
const runner = vi.hoisted(() => ({ plan: null, apply: null }));
vi.mock('../../grew/rewrite/runner.js', () => ({
  planRewrite: (...args) => runner.plan(...args),
  applyRewrite: (...args) => runner.apply(...args),
  applySummary: (out) => (out.failed ? 'Stopped.' : 'Changed.'),
}));
const notes = vi.hoisted(() => []);
vi.mock('../../utils/feedback.jsx', async (orig) => ({
  ...(await orig()),
  notifySuccess: (m) => notes.push(['ok', m]),
  notifyError: (m, t) => notes.push(['error', t]),
}));
// The preview as plain controls: its rows, which are ticked, and Apply.
vi.mock('./RewritePreview.jsx', () => ({
  RewritePreview: ({ rows, selected, onSelect, onApply }) => (
    <div data-preview>
      <span data-rows>{rows.map((r) => r.key).join(',')}</span>
      <span data-ticked>
        {rows
          .filter((r) => selected.has(r.key))
          .map((r) => r.key)
          .join(',')}
      </span>
      <button
        data-untick
        onClick={() => onSelect(new Set([...selected].filter((k) => k !== 'd1:b')))}
      />
      <button data-apply onClick={onApply} />
    </div>
  ),
}));
vi.mock('./CountBy.jsx', () => ({
  CountBy: ({ onCount, rows, busy, total }) => (
    <div data-counts={JSON.stringify(rows)} data-counting={String(busy)} data-total={total}>
      <button data-count onClick={() => onCount({ node: 'X', field: 'upos' })} />
    </div>
  ),
}));

const { authService } = await import('@ui/services/auth.js');
const { SearchPage } = await import('./SearchPage.jsx');

const seen = { search: '', go: null };
const Probe = () => {
  seen.search = useLocation().search;
  seen.go = useNavigate();
  return null;
};

const mount = (entry = '/projects/p1/search') =>
  renderComponent(
    <MemoryRouter initialEntries={[entry]}>
      <Probe />
      <Routes>
        <Route path="/projects/:projectId/search" element={<SearchPage />} />
      </Routes>
    </MemoryRouter>,
  );

const typeInto = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const box = (view) => view.container.querySelector('#grew-query');
const button = (view, label) =>
  [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const type = (view, text) => view.step(() => typeInto(box(view), text));
const press = (view, label) => view.step(() => button(view, label).click());
const click = (view, sel) => view.step(() => view.container.querySelector(sel).click());
const text = (view, sel) => view.container.querySelector(sel)?.textContent;

const PRON = 'pattern { X [upos=DET] } commands { X.upos = PRON }';
const NUM = 'pattern { X [upos=DET] } commands { X.upos = NUM }';
const ROWS = ['a', 'b', 'c'].map((id) => ({ docId: 'd1', id, changes: [] }));

beforeEach(() => {
  notes.length = 0;
  sessionStorage.clear();
  vi.spyOn(authService, 'clientApart').mockImplementation((c) => ({ apartFrom: c }));
  runner.plan = vi.fn(async () => ({ rows: ROWS, docs: {}, documentsVisited: 1 }));
  runner.apply = vi.fn(async () => ({ failed: null }));
});

const previewed = async () => {
  const view = await mount();
  await type(view, PRON);
  await press(view, 'Preview changes');
  expect(text(view, '[data-ticked]')).toBe('d1:a,d1:b,d1:c');
  return view;
};

describe('a rewrite preview', () => {
  it('goes once the box no longer holds its rules, and comes back with them', async () => {
    const view = await previewed();
    await type(view, NUM);
    expect(view.container.querySelector('[data-preview]')).toBe(null);
    await type(view, 'pattern { X [upos=DET] }');
    expect(view.container.querySelector('[data-preview]')).toBe(null);
    expect(view.container.textContent).not.toContain('matching sentence');
    await type(view, PRON);
    expect(view.container.querySelector('[data-preview]')).not.toBe(null);
    await view.unmount();
  });

  it('re-previews the rules it applied, not what the box says after', async () => {
    const view = await previewed();
    let finish;
    runner.apply = vi.fn(() => new Promise((ok) => (finish = ok)));
    await click(view, '[data-apply]');
    await type(view, 'pattern { X [upos=DET] }');
    await view.step(async () => finish({ failed: null }));
    await view.step(async () => {});
    expect(runner.plan).toHaveBeenCalledTimes(2);
    const [first, second] = runner.plan.mock.calls.map((c) => c[1].grs);
    expect(second).toBe(first);
    expect(notes).toEqual([['ok', 'Changed.']]);
    await view.unmount();
  });

  it('keeps the sentences left out unticked when it runs again after an apply', async () => {
    const view = await previewed();
    await click(view, '[data-untick]');
    expect(text(view, '[data-ticked]')).toBe('d1:a,d1:c');
    runner.apply = vi.fn(async () => ({ failed: { docId: 'd1' } }));
    await click(view, '[data-apply]');
    await view.step(async () => {});
    expect(runner.apply.mock.calls[0][1].rows.map((r) => r.id)).toEqual(['a', 'c']);
    expect(text(view, '[data-ticked]')).toBe('d1:a,d1:c');
    // Pressing Preview changes again is a new preview, all ticked.
    await press(view, 'Preview changes');
    expect(text(view, '[data-ticked]')).toBe('d1:a,d1:b,d1:c');
    await view.unmount();
  });
});

describe('a rewrite preview left and come back to', () => {
  const linked = async (text = PRON) => {
    const view = await mount(`/projects/p1/search?q=${encodeURIComponent(text)}`);
    await view.step(async () => {});
    await view.step(async () => {});
    return view;
  };

  // ud-grew-rewrite-r2#1: Back from a sentence of the preview ticked all.
  it('keeps the sentences left out, for the same request only', async () => {
    const first = await previewed();
    await click(first, '[data-untick]');
    await first.unmount();
    const back = await linked();
    expect(text(back, '[data-ticked]')).toBe('d1:a,d1:c');
    await back.unmount();
    const other = await linked(NUM);
    expect(text(other, '[data-ticked]')).toBe('d1:a,d1:b,d1:c');
  });

  // ud-grew-rewrite-r4#2: an import saved meanwhile joined the operation.
  it('is applied on a client of its own', async () => {
    const view = await previewed();
    await click(view, '[data-apply]');
    expect(runner.apply.mock.calls[0][0]).toEqual({ apartFrom: client });
  });

  // ud-grew-rewrite-r2#3
  it('that cannot be read again after an apply says so, not that the apply failed', async () => {
    const view = await previewed();
    runner.plan = vi.fn(async () => {
      throw new Error('offline');
    });
    await click(view, '[data-apply]');
    await view.step(async () => {});
    expect(notes).toEqual([['ok', 'Changed.']]);
    expect(view.container.querySelector('[data-preview]')).toBe(null);
    expect(view.container.textContent).toContain('Failed to search');
  });

  // ud-grew-rewrite-r2#2: the preview at the end took a new search's place.
  it('runs nothing else while it is applied', async () => {
    const view = await previewed();
    let finish;
    runner.apply = vi.fn(() => new Promise((ok) => (finish = ok)));
    await click(view, '[data-apply]');
    await type(view, NUM);
    expect(button(view, 'Preview changes').disabled).toBe(true);
    await view.step(async () => finish({ failed: null }));
    await view.step(async () => {});
    expect(button(view, 'Preview changes').disabled).toBe(false);
  });
});

describe('the search results', () => {
  const HITS = Array.from({ length: 30 }, (_, i) => ({
    docId: 'd1',
    sentenceId: `s${i}`,
    text: `Sentence ${i + 1}.`,
    highlights: [],
  }));

  it('counts the search shown, not the pattern typed since', async () => {
    compiled.fn = vi.fn(() => ({ query: {}, warnings: [], nodes: ['X'], edges: [] }));
    query.fn = async () => ({ results: HITS.slice(0, 1), count: 1 });
    const view = await mount();
    await type(view, 'pattern { X [upos=NOUN] }');
    await press(view, 'Search');
    await type(view, 'pattern { X [upos=VERB] }');
    await click(view, '[data-count]');
    const last = compiled.fn.mock.calls.at(-1);
    expect(last[2].countBy).toEqual({ node: 'X', field: 'upos' });
    expect(last[0]).toBe('pattern { X [upos=NOUN] }');
    await view.unmount();
  });

  // The second was dropped: its pattern stood over the first one's results.
  it('runs a search asked for while another is running once that one ends', async () => {
    compiled.fn = (text) => ({ query: { text }, warnings: [], nodes: ['X'], edges: [] });
    const asked = [];
    query.fn = (q) => new Promise((ok) => asked.push({ text: q.text, ok }));
    const view = await mount();
    await type(view, 'pattern { X [upos=NOUN] }');
    await press(view, 'Search');
    await type(view, 'pattern { X [upos=VERB] }');
    await view.step(() =>
      box(view).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
      ),
    );
    expect(asked.length).toBe(1);
    await view.step(async () => asked[0].ok({ results: [], count: 0 }));
    expect(asked.map((a) => a.text)).toEqual([
      'pattern { X [upos=NOUN] }',
      'pattern { X [upos=VERB] }',
    ]);
    await view.step(async () => asked[1].ok({ results: [], count: 0 }));
    // The first one's address is not a link to run again.
    expect(asked.length).toBe(2);
    expect(box(view).value).toBe('pattern { X [upos=VERB] }');
    await view.unmount();
  });

  it('drops a count that comes back after another search has run', async () => {
    compiled.fn = (text, li, opts) => ({
      query: { counted: Boolean(opts.countBy) },
      warnings: [],
      nodes: ['X'],
      edges: [],
    });
    const waiting = [];
    query.fn = (q) =>
      q.counted
        ? new Promise((ok, fail) => waiting.push({ ok, fail }))
        : Promise.resolve({ results: HITS.slice(0, 1), count: 1 });
    const state = (view) => {
      const { counts, counting } = view.container.querySelector('[data-counts]').dataset;
      return [counts, counting];
    };
    const view = await mount();
    await type(view, 'pattern { X [upos=NOUN] }');
    await press(view, 'Search');
    await click(view, '[data-count]');
    expect(state(view)).toEqual(['null', 'true']);
    await type(view, 'pattern { X [upos=VERB] }');
    await press(view, 'Search');
    expect(state(view)).toEqual(['null', 'false']);
    // The new search's own count is under way when the old one answers.
    await click(view, '[data-count]');
    await view.step(async () => waiting[0].ok({ results: [['old', 9]] }));
    expect(state(view)).toEqual(['null', 'true']);
    await view.step(async () => waiting[1].ok({ results: [['new', 1]] }));
    expect(state(view)[0]).toContain('new');
    expect(state(view)[1]).toBe('false');
    await view.unmount();
  });

  it('keeps its page in the URL, and a new request opens on page 1', async () => {
    compiled.fn = () => ({ query: {}, warnings: [], nodes: [], edges: [] });
    query.fn = async () => ({ results: HITS, count: 30 });
    const q = encodeURIComponent('pattern { X [upos=VERB] }');
    const view = await mount(`/projects/p1/search?q=${q}&page=2`);
    await view.step(async () => {});
    await view.step(async () => {});
    expect(view.container.textContent).toContain('Sentence 26.');
    expect(view.container.textContent).not.toContain('Sentence 1.');
    expect(new URLSearchParams(seen.search).get('page')).toBe('2');
    await type(view, 'pattern { X [upos=NOUN] }');
    await press(view, 'Search');
    expect(new URLSearchParams(seen.search).get('page')).toBe(null);
    expect(view.container.textContent).toContain('Sentence 1.');
    await view.unmount();
  });

  const page = (projectId, text, more = '') =>
    `/projects/${projectId}/search?q=${encodeURIComponent(text)}${more}`;
  const settle = async (view) => {
    for (let i = 0; i < 4; i++) await view.step(async () => new Promise((r) => setTimeout(r, 0)));
  };

  // ud-grew-search-r4#1: a pasted link, or Back, changed the address alone.
  it('follow the address, in another project too', async () => {
    const ran = [];
    compiled.fn = (text, li, { projectId }) => {
      ran.push(`${projectId} ${text}`);
      return { query: {}, warnings: [], nodes: [], edges: [] };
    };
    query.fn = async () => ({ results: HITS, count: 30 });
    const [NOUN, VERB] = ['pattern { X [upos=NOUN] }', 'pattern { X [upos=VERB] }'];
    const view = await mount(page('p1', NOUN));
    await settle(view);
    await view.step(() => seen.go(page('p1', NOUN, '&page=2')));
    await settle(view);
    expect(ran).toEqual([`p1 ${NOUN}`]);
    await type(view, VERB);
    await press(view, 'Search');
    await settle(view);
    expect(ran).toEqual([`p1 ${NOUN}`, `p1 ${VERB}`]);
    await view.step(() => seen.go(-1));
    await settle(view);
    expect(box(view).value).toBe(NOUN);
    expect(ran.slice(2)).toEqual([`p1 ${NOUN}`]);
    await view.step(() => seen.go(page('p2', VERB)));
    await settle(view);
    expect(box(view).value).toBe(VERB);
    expect(ran.slice(3)).toEqual([`p2 ${VERB}`]);
    await view.step(() => seen.go('/projects/p2/search'));
    await settle(view);
    expect(box(view).value).toBe(VERB);
    expect(ran).toHaveLength(4);
  });

  // ud-grew-search-r2#2 and r2#3
  it('drop the old counts while a new count runs, and give no shares of a capped search', async () => {
    compiled.fn = (text, li, opts) => ({
      query: { counted: Boolean(opts.countBy) },
      warnings: [],
      nodes: ['X'],
      edges: [],
    });
    let answer;
    query.fn = (q) =>
      q.counted
        ? new Promise((ok) => (answer = ok))
        : Promise.resolve({ results: HITS, count: 100000, truncated: true });
    const view = await mount();
    await type(view, 'pattern { X [] }');
    await press(view, 'Search');
    const counts = () => view.container.querySelector('[data-counts]').dataset;
    expect(counts().total).toBe('0');
    await click(view, '[data-count]');
    await view.step(async () => answer({ results: [['old', 9]] }));
    expect(counts().counts).toContain('old');
    await click(view, '[data-count]');
    expect(counts().counts).toBe('null');
  });
});
