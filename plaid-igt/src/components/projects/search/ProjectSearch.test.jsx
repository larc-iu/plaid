import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ProjectSearch } from './ProjectSearch.jsx';
import { runHitsSearch } from './searchRunner.js';
import { notifyError } from '@/utils/feedback';

vi.mock('@/utils/feedback', async () => {
  const { humanizeError } = await import('@ui/lib/errors.js');
  return {
    notifyError: vi.fn(),
    // The server's own words, except where the shared wording replaces them.
    humanizeError: (e, fallback) =>
      e?.status === 422 ? humanizeError(e, fallback) : String(e?.message ?? e),
  };
});
vi.mock('../../../../../plaid-convert/src/igt/domain/layerInfo.js', () => ({
  getIgtLayerInfo: () => ({}),
}));
vi.mock('./searchQueries.js', async (orig) => ({
  ...(await orig()),
  searchDomains: () => [{ id: 'words', kind: 'token', label: 'Words' }],
}));
vi.mock('./searchRunner.js', () => ({ runHitsSearch: vi.fn(), runFreqSearch: vi.fn() }));

const HITS = {
  mode: 'hits',
  totalHits: 1,
  totalDocs: 1,
  remainingDocs: 0,
  groups: [
    {
      docId: 'd1',
      docName: 'Story',
      docHits: 1,
      rows: [{ sentenceId: 's1', sentenceIndex: 0, text: 'el gato', marks: [], notes: [] }],
    },
  ],
};

const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
const search = async (view, q) => {
  const box = view.container.querySelector('input[placeholder="Search this project…"]');
  await view.step(() => {
    setter.call(box, q);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await view.step(async () => {
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  });
};

beforeEach(() => vi.clearAllMocks());

describe('ProjectSearch', () => {
  // HUNT-igt R5: the box said the new query while the old query's hits stayed
  // on screen under it, and only a toast said the search had failed.
  it('a failed search clears the previous hits', async () => {
    runHitsSearch.mockResolvedValue(HITS);
    const view = await renderComponent(
      <MemoryRouter>
        <ProjectSearch project={{ id: 'p1', vocabs: [] }} projectId="p1" client={{}} />
      </MemoryRouter>,
    );
    await search(view, 'gato');
    expect(view.container.textContent).toContain('Story');
    runHitsSearch.mockRejectedValue(Object.assign(new Error('bad'), { status: 400 }));
    await search(view, 'per(');
    expect(runHitsSearch.mock.calls.at(-1)[4]).toBe('per(');
    expect(view.container.textContent).not.toContain('Story');
    await view.unmount();
  });

  // SCL7-7: a search core stopped at its time limit (422 query-timeout) says
  // so, as ud's Search does, never that the network failed.
  it('a search past the time limit says it took too long', async () => {
    runHitsSearch.mockRejectedValue(
      Object.assign(new Error('HTTP 422 Query exceeded the 30s time limit'), {
        status: 422,
        url: 'http://x/api/v1/query',
        responseData: { error: 'Query exceeded the 30s time limit', code: 'query-timeout' },
      }),
    );
    const view = await renderComponent(
      <MemoryRouter>
        <ProjectSearch project={{ id: 'p1', vocabs: [] }} projectId="p1" client={{}} />
      </MemoryRouter>,
    );
    await search(view, 'gato');
    expect(notifyError).toHaveBeenCalledWith(
      'The search took too long. Narrow it and try again.',
      'Failed to search',
    );
    await view.unmount();
  });

  // H5-4: Bulk Edit matches the text as typed, spaces included, and the
  // guide says it matches the way Search does.
  it('searches for the text as typed, its spaces included', async () => {
    runHitsSearch.mockResolvedValue(HITS);
    const view = await renderComponent(
      <MemoryRouter>
        <ProjectSearch project={{ id: 'p1', vocabs: [] }} projectId="p1" client={{}} />
      </MemoryRouter>,
    );
    await search(view, ' the ');
    expect(runHitsSearch.mock.calls.at(-1)[4]).toBe(' the ');
    await view.unmount();
  });

  // REV-HFV-5: a query is searched as typed, so a stray space finds nothing.
  // The line says what was searched, the space visible, in its own direction.
  it('says what found nothing, exactly as searched', async () => {
    runHitsSearch.mockResolvedValue({
      mode: 'hits',
      totalHits: 0,
      totalDocs: 0,
      remainingDocs: 0,
      groups: [],
    });
    const view = await renderComponent(
      <MemoryRouter>
        <ProjectSearch project={{ id: 'p1', vocabs: [] }} projectId="p1" client={{}} />
      </MemoryRouter>,
    );
    await search(view, 'kala ');
    const line = [...view.container.querySelectorAll('p')].find((p) =>
      p.textContent.startsWith('No hits'),
    );
    expect(line.textContent).toBe('No hits for “kala ”.');
    const q = line.querySelector('bdi');
    expect(q.textContent).toBe('kala ');
    expect(q.className).toContain('whitespace-pre-wrap');
    await view.unmount();
  });
});

// REV-G4-R2-1: a value copied from a hit's note line and pasted into the
// Search box is searched as it is, with no invisible isolate character.
describe('a value copied from a hit’s note line', () => {
  it('is the value itself, drawn in a <bdi>, and searches as it is', async () => {
    const value = '\u0630\u0647\u0628 Ahmed';
    runHitsSearch.mockResolvedValue({
      ...HITS,
      groups: [
        {
          ...HITS.groups[0],
          rows: [{ ...HITS.groups[0].rows[0], notes: [['Translation: ', { isolate: [value] }]] }],
        },
      ],
    });
    const view = await renderComponent(
      <MemoryRouter>
        <ProjectSearch project={{ id: 'p1', vocabs: [] }} projectId="p1" client={{}} />
      </MemoryRouter>,
    );
    await search(view, 'Ahmed');
    const line = [...view.container.querySelectorAll('p')].find((p) =>
      p.textContent.startsWith('Translation: '),
    );
    expect(line.textContent).toBe(`Translation: ${value}`);
    const copied = line.querySelector('bdi').textContent;
    expect(copied).toBe(value);
    await search(view, copied);
    expect(runHitsSearch.mock.calls.at(-1)[4]).toBe(value);
    await view.unmount();
  });
});
