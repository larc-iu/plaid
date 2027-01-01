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

  describe('the app’s document fields', () => {
    // The word counts and the fields are both queries: told apart by the clause.
    const withFields = (rows, over = {}) =>
      client({
        query: vi.fn(async ({ where }) => {
          if (where[0][0] !== 'document') return { results: [['d1', 42]] };
          if (rows instanceof Error) throw rows;
          return { results: rows };
        }),
        ...over,
      });
    const fieldQueries = (c) => c.query.mock.calls.filter(([q]) => q.where[0][0] === 'document');
    const heads = (container) => texts(container, 'thead th');
    // The cells after the four every list has.
    const cells = (container) =>
      all(container, 'tbody tr').map((tr) =>
        [...tr.children].slice(4).map((td) => td.textContent.trim()),
      );

    beforeEach(() => localStorage.clear());

    it('asks for nothing and adds no column when none is chosen', async () => {
      const c = withFields([]);
      const { container, unmount } = await mount({ client: c, fields: [] });
      expect(heads(container)).toEqual(['Document', 'Words', 'Updated', 'Your last edit']);
      expect(fieldQueries(c)).toHaveLength(0);
      await unmount();
    });

    it('shows one after the others, empty where a document has no value', async () => {
      const c = withFields([
        ['d1', 'Draft', 1],
        ['d2', null, 1],
      ]);
      const { container, unmount } = await mount({ client: c, fields: ['Status'] });
      expect(heads(container).slice(4)).toEqual(['Status']);
      expect(cells(container)).toEqual([['Draft'], ['']]);
      // The empty cell opens the document as the rest of its row does.
      const link = all(container, 'tbody tr')[1].children[4].querySelector('a');
      expect(link.getAttribute('href')).toBe('/projects/p1/documents/d2');
      expect(link.getAttribute('aria-label')).toBe('Beta');
      await unmount();
    });

    it('shows several in the order given, from one request', async () => {
      const c = withFields([
        ['d1', 'Draft', 3, 'x', 1],
        ['d2', 'Done', null, '', 1],
      ]);
      const { container, unmount } = await mount({
        client: c,
        fields: ['Status', 'Batch', 'dc.type'],
      });
      expect(heads(container).slice(4)).toEqual(['Status', 'Batch', 'dc.type']);
      expect(cells(container)).toEqual([
        ['Draft', '3', 'x'],
        ['Done', '', ''],
      ]);
      expect(fieldQueries(c)).toHaveLength(1);
      expect(fieldQueries(c)[0][0]).toEqual({
        scope: { projectIds: ['p1'] },
        where: [['document', '?d', {}]],
        return: {
          group: ['?d', '?d.metadata.Status', '?d.metadata.Batch', '?d.metadata.dc\\.type'],
          aggregates: [['count']],
        },
      });
      await unmount();
    });

    it('cuts a long value to one line, whole in its tooltip', async () => {
      const long = 'Needs a second look at the tones '.repeat(20).trim();
      const { container, unmount } = await mount({
        client: withFields([['d1', long, 1]]),
        fields: ['Notes'],
      });
      const link = container.querySelector('tbody tr').children[4].querySelector('a');
      expect(link.title).toBe(long);
      expect(link.className).toContain('truncate');
      expect(link.className).toContain('max-w-[16rem]');
      const heading = container.querySelector('thead [title="Notes"]');
      expect(heading.className).toContain('truncate');
      // A right-to-left name is cut at its end too, not at its beginning.
      expect(heading.dir).toBe('auto');
      await unmount();
    });

    // 101 documents are two pages, and the one the sort brings first is on the second.
    it('sorts and searches every document by a column, not the page shown', async () => {
      const documents = Array.from({ length: 101 }, (_, i) => ({
        id: `d${i}`,
        name: `Text ${i}`,
        timeModified: '2026-09-01T00:00:00Z',
      }));
      const { container, step, unmount } = await mount({
        documents,
        client: withFields(documents.map((d, i) => [d.id, i === 100 ? 'Álvar' : 'Draft', 1])),
        fields: ['Status'],
      });
      const names = () => texts(container, 'tbody tr td:first-child');
      expect(names()).toHaveLength(100);
      expect(names()).not.toContain('Text 100');
      await step(() => all(container, 'thead button')[4].click());
      expect(names()[0]).toBe('Text 100');
      const box = container.querySelector('input');
      await step(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, 'álvar');
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(names()).toEqual(['Text 100']);
      await unmount();
    });

    it('warns and shows dashes, not empty cells, when the read fails', async () => {
      const { container, unmount } = await mount({
        client: withFields(new Error('nope')),
        fields: ['Status'],
      });
      expect(toast.warning).toHaveBeenCalledWith('Columns unavailable', {
        description: 'Failed to load the document fields for the document list.',
      });
      expect(cells(container)).toEqual([['—'], ['—']]);
      expect(wordCells(container)).toEqual(['42', '0']);
      await unmount();
    });
  });

  describe('the app’s progress columns', () => {
    const column = (id) => ({ id, label: `Label ${id}`, title: `About ${id}` });
    const progressOf = (values, ids = ['a']) => ({
      columns: ids.map(column),
      read: vi.fn(async () => {
        if (values instanceof Error) throw values;
        return values;
      }),
    });
    const counts = (filled, total) => ({ filled, total });
    const cellsAt = (container, i) => texts(container, `tbody tr td:nth-child(${i + 1})`);

    beforeEach(() => localStorage.clear());

    it('reads nothing and adds no column when there is none to show', async () => {
      const progress = progressOf({}, []);
      const { container, unmount } = await mount({ progress });
      expect(texts(container, 'thead th')).toHaveLength(4);
      expect(progress.read).not.toHaveBeenCalled();
      await unmount();
    });

    it('shows each as filled out of total, a dash where nothing is counted', async () => {
      const progress = progressOf(
        { d1: [counts(1412, 2530), counts(0, 0)], d2: [counts(0, 7), counts(3, 3)] },
        ['a', 'b'],
      );
      const { container, unmount } = await mount({ progress });
      expect(texts(container, 'thead th').slice(4)).toEqual(['Label a', 'Label b']);
      expect(container.querySelectorAll('thead th')[4].querySelector('[title]').title).toBe(
        'Label a: About a',
      );
      expect(cellsAt(container, 4)).toEqual(['1,412 / 2,530', '0 / 7']);
      expect(cellsAt(container, 5)).toEqual(['—', '3 / 3']);
      expect(progress.read).toHaveBeenCalledTimes(1);
      await unmount();
    });

    it('stands before the document fields', async () => {
      const { container, unmount } = await mount({
        progress: progressOf({}),
        fields: ['Status'],
      });
      expect(texts(container, 'thead th').slice(4)).toEqual(['Label a', 'Status']);
      await unmount();
    });

    it('sorts by the share filled, then by the total, nothing to fill in smallest', async () => {
      const values = {
        half: [counts(50, 100)],
        third: [counts(1, 3)],
        smallHalf: [counts(1, 2)],
        empty: [counts(0, 0)],
        none: [counts(0, 900)],
        done: [counts(2, 2)],
      };
      const { container, step, unmount } = await mount({
        documents: Object.keys(values).map((id) => ({ id, name: id, timeModified: null })),
        progress: progressOf(values),
      });
      const order = ['empty', 'none', 'third', 'smallHalf', 'half', 'done'];
      const click = () => step(() => all(container, 'thead button')[4].click());
      const names = () => texts(container, 'tbody tr td:first-child');
      await click();
      const first = names();
      await click();
      expect([first, names()]).toEqual([order, [...order].reverse()]);
      await unmount();
    });

    it('reads again with the documents, and keeps the numbers meanwhile', async () => {
      const progress = progressOf({ d1: [counts(1, 2)] });
      let reload;
      const Host = () => {
        const [documents, setDocuments] = useState(DOCS);
        reload = () => setDocuments([...DOCS]);
        // The app builds the columns anew each render.
        return (
          <MemoryRouter>
            <DocumentTable
              documents={documents}
              client={client()}
              projectId="p1"
              wordLayerId="wl"
              href={(id) => id}
              defaultSort={{ key: 'name', dir: 'asc' }}
              progress={{ columns: [column('a')], read: progress.read }}
            />
          </MemoryRouter>
        );
      };
      const { container, step, unmount } = await renderComponent(<Host />);
      expect(progress.read).toHaveBeenCalledTimes(1);
      let answer;
      progress.read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
      await step(() => reload());
      expect(progress.read).toHaveBeenCalledTimes(2);
      expect(cellsAt(container, 4)).toEqual(['1 / 2', '—']);
      await step(() => answer({ d1: [counts(2, 2)] }));
      expect(cellsAt(container, 4)).toEqual(['2 / 2', '—']);
      await unmount();
    });

    it('keeps the room of the numbers while they load, so nothing moves when they arrive', async () => {
      let answer;
      const progress = progressOf({});
      progress.read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
      const { container, step, unmount } = await mount({ progress });
      const cell = () => container.querySelector('tbody tr td:nth-child(5) a');
      expect(cell().querySelector('[data-loading]')).toBeTruthy();
      expect(cell().className).toContain('min-w-[calc(15ch+2rem)]');
      const before = cell().className;
      await step(() => answer({ d1: [counts(11412, 12530)] }));
      expect(cell().textContent).toBe('11,412 / 12,530');
      expect(cell().className).toBe(before);
      await unmount();
    });

    it('warns and shows dashes when the read fails, the list kept', async () => {
      const { container, unmount } = await mount({ progress: progressOf(new Error('nope')) });
      expect(toast.warning).toHaveBeenCalledWith('Columns unavailable', {
        description: 'Failed to load the progress of the fields for the document list.',
      });
      expect(cellsAt(container, 4)).toEqual(['—', '—']);
      expect(wordCells(container)).toEqual(['42', '0']);
      await unmount();
    });
  });
});
