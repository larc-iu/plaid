import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, texts, all } from '../../test/renderComponent.jsx';
import { DocumentTable } from './DocumentTable.jsx';

const { toast } = vi.hoisted(() => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock('sonner', () => ({ toast }));

const DOCS = [
  { id: 'd1', name: 'Alpha', timeModified: '2026-09-01T00:00:00Z' },
  { id: 'd2', name: 'Beta', timeModified: '2026-09-02T00:00:00Z' },
];

const client = (over = {}) => ({
  query: async () => ({ results: [['d1', 42]] }),
  projects: { myLastEdits: async () => ({}) },
  ...over,
});

const mount = (props) =>
  renderComponent(
    <MemoryRouter>
      <DocumentTable
        documents={DOCS}
        client={client()}
        projectId="p1"
        wordLayerId="wl"
        href={(id) => `/projects/p1/documents/${id}`}
        defaultSort={{ key: 'name', dir: 'asc' }}
        {...props}
      />
    </MemoryRouter>,
  );

// The Words cell of each row, in row order.
const wordCells = (container) =>
  all(container, 'tbody tr').map((tr) => tr.children[1].textContent.trim());

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('DocumentTable', () => {
  it('counts the layer it was given, and reads zero for a document with none', async () => {
    const { container, unmount } = await mount();
    expect(texts(container, 'tbody tr td:first-child')).toEqual(['Alpha', 'Beta']);
    expect(wordCells(container)).toEqual(['42', '0']);
    await unmount();
  });

  // H16-2: overflow-wrap: break-word leaves a cell's min-content width at the
  // longest unbroken run, so one long name widened the column past the window.
  // REV-HFT-8: anywhere let ordinary names break mid-word at narrow widths.
  // A name breaks between words, and inside a word only past a capped width.
  it('caps a name’s width, so one unbroken name cannot widen the column', async () => {
    const { container, unmount } = await mount();
    const name = container.querySelector('tbody tr td:first-child .font-text');
    expect(name.className).toContain('break-words');
    expect(name.className).toContain('max-w-[min(32rem,60vw)]');
    expect(name.className).not.toContain('[overflow-wrap:anywhere]');
    await unmount();
  });

  it('draws the app’s mark after a name, inside the link', async () => {
    const { container, unmount } = await mount({
      nameMark: (d) => d.id === 'd2' && <span data-mark>marked</span>,
    });
    const [alpha, beta] = all(container, 'tbody tr td:first-child');
    expect(alpha.querySelector('[data-mark]')).toBe(null);
    expect(beta.querySelector('a [data-mark]').textContent).toBe('marked');
    await unmount();
  });

  it('counts a word value spec with core token count, not the query', async () => {
    const spec = { regex: '[^\\p{P}]' };
    const query = vi.fn(async () => ({ results: [['d1', 42]] }));
    const countMatching = vi.fn(async () => ({ results: [['wl', 'd1', 40]] }));
    const { container, unmount } = await mount({
      client: client({ query, tokenLayers: { countMatching } }),
      wordValue: spec,
    });
    expect(wordCells(container)).toEqual(['40', '0']);
    expect(countMatching).toHaveBeenCalledWith(['wl'], spec);
    expect(query).not.toHaveBeenCalled();
    await unmount();
  });

  it('counts a document with no words yet by its tokens', async () => {
    // d1 has words, which are what it counts; d2 has never been opened, so
    // it has none yet and each of its 16 tokens will get one.
    const query = vi.fn(async ({ where }) =>
      where[0][2].layer === 'wl'
        ? { results: [['d1', 3]] }
        : {
            results: [
              ['d1', 2],
              ['d2', 16],
            ],
          },
    );
    const { container, unmount } = await mount({ seedLayerId: 'tl', client: client({ query }) });
    expect(wordCells(container)).toEqual(['3', '16']);
    await unmount();
  });

  // igt-services-jobs-r4#1: the list is read again when an assistant plan was
  // approved beside it, and the columns are part of the list.
  it('reads both columns again with the list, keeping the cells meanwhile', async () => {
    let count = 1;
    let hold = null;
    const query = vi.fn(async () => {
      await hold;
      return { results: [['d1', count]] };
    });
    const myLastEdits = vi.fn(async () => ({}));
    const one = client({ query, projects: { myLastEdits } });
    let setDocs;
    const Host = () => {
      const [docs, set] = useState(DOCS);
      setDocs = set;
      return (
        <MemoryRouter>
          <DocumentTable
            documents={docs}
            client={one}
            projectId="p1"
            wordLayerId="wl"
            href={(id) => `/projects/p1/documents/${id}`}
            defaultSort={{ key: 'name', dir: 'asc' }}
          />
        </MemoryRouter>
      );
    };
    const { container, step, unmount } = await renderComponent(<Host />);
    expect(wordCells(container)).toEqual(['1', '0']);
    let release;
    hold = new Promise((r) => {
      release = r;
    });
    count = 5;
    await step(() => setDocs([...DOCS]));
    expect(wordCells(container)).toEqual(['1', '0']);
    await step(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(wordCells(container)).toEqual(['5', '0']);
    expect(myLastEdits).toHaveBeenCalledTimes(2);
    await unmount();
  });

  it('reads as a dash, not as zero, when there is no layer to count', async () => {
    const query = vi.fn();
    const { container, unmount } = await mount({
      wordLayerId: undefined,
      client: client({ query }),
    });
    expect(query).not.toHaveBeenCalled();
    expect(wordCells(container)).toEqual(['—', '—']);
    await unmount();
  });

  it('warns and drops the column when the count query fails, keeping the list', async () => {
    const { container, unmount } = await mount({
      client: client({
        query: async () => {
          throw new Error('nope');
        },
      }),
    });
    expect(toast.warning).toHaveBeenCalled();
    expect(wordCells(container)).toEqual(['—', '—']);
    expect(all(container, 'tbody tr')).toHaveLength(2);
    await unmount();
  });

  it('hands the counts to the caller’s href, so an empty document can be sent elsewhere', async () => {
    const { container, unmount } = await mount({
      href: (id, { wordCount, hasWordLayer, wordsLoading }) =>
        hasWordLayer && !wordsLoading && (wordCount ?? 0) === 0
          ? `/projects/p1/documents/${id}/edit`
          : `/projects/p1/documents/${id}/annotate`,
    });
    const hrefs = all(container, 'tbody tr td:first-child a').map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/projects/p1/documents/d1/annotate', '/projects/p1/documents/d2/edit']);
    await unmount();
  });

  it('reads a document this reader never touched as a dash', async () => {
    const { container, unmount } = await mount({
      client: client({ projects: { myLastEdits: async () => ({ d1: '2026-09-03T00:00:00Z' }) } }),
    });
    const mine = all(container, 'tbody tr').map((tr) => tr.children[3].textContent.trim());
    expect(mine[1]).toBe('—');
    expect(mine[0]).not.toBe('—');
    await unmount();
  });

  it('warns when the last-edit read fails, and leaves every cell empty', async () => {
    const { container, unmount } = await mount({
      client: client({
        projects: {
          myLastEdits: async () => {
            throw new Error('nope');
          },
        },
      }),
    });
    expect(toast.warning).toHaveBeenCalledWith('Column unavailable', {
      description: 'Failed to load your last edits for the document list.',
    });
    const mine = all(container, 'tbody tr').map((tr) => tr.children[3].textContent.trim());
    expect(mine).toEqual(['—', '—']);
    await unmount();
  });

  it('sorts by name in number order, whatever shape the number takes', async () => {
    localStorage.clear();
    const documents = [
      '(10) Frog story',
      '(2) Pear',
      '(1) Intro',
      '10. Ten',
      '2. Two',
      'Text 10',
      'text 2',
      'Afterword',
    ].map((name, i) => ({ id: `d${i}`, name, timeModified: '2026-09-01T00:00:00Z' }));
    const { container, unmount } = await mount({ documents });
    expect(texts(container, 'tbody tr td:first-child')).toEqual([
      '(1) Intro',
      '(2) Pear',
      '(10) Frog story',
      '2. Two',
      '10. Ten',
      'Afterword',
      'text 2',
      'Text 10',
    ]);
    await unmount();
  });
});
