import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ProjectSearch } from './ProjectSearch.jsx';
import { runHitsDownload, runHitsSearch, runFreqSearch } from './searchRunner.js';
import { saveBlob } from '@ui/lib/download.js';

// Download CSV sits on the count line of the Hits and the Frequencies views,
// for a maintainer, once there are hits. Lexicon hits have none.

const domains = vi.hoisted(() => ({
  list: [{ id: 'words', kind: 'token', label: 'Words' }],
}));
vi.mock('@/utils/feedback', () => ({ notifyError: vi.fn(), humanizeError: (e) => String(e) }));
vi.mock('../../../../../plaid-convert/src/igt/domain/layerInfo.js', () => ({
  getIgtLayerInfo: () => ({}),
}));
vi.mock('./searchQueries.js', async (orig) => ({
  ...(await orig()),
  searchDomains: () => domains.list,
}));
vi.mock('./searchRunner.js', () => ({
  runHitsSearch: vi.fn(),
  runFreqSearch: vi.fn(),
  runHitsDownload: vi.fn(),
  TooManyHitsError: class extends Error {},
}));
vi.mock('@ui/lib/download.js', async (orig) => ({ ...(await orig()), saveBlob: vi.fn() }));

const hits = (n) => ({
  mode: 'hits',
  totalHits: n,
  totalDocs: n ? 1 : 0,
  remainingDocs: 0,
  groups: n ? [{ docId: 'd1', docName: 'Story', docHits: n, rows: [] }] : [],
});

const mount = (canManage, at = '/?q=gato') =>
  renderComponent(
    <MemoryRouter initialEntries={[at]}>
      <ProjectSearch
        project={{ id: 'p1', vocabs: [] }}
        projectId="p1"
        client={{}}
        canManage={canManage}
      />
    </MemoryRouter>,
  );
const settle = (view) => view.step(() => new Promise((r) => setTimeout(r, 0)));
const button = (view) =>
  [...view.container.querySelectorAll('button')].find((b) =>
    /Download CSV|Reading/.test(b.textContent),
  );

beforeEach(() => {
  vi.clearAllMocks();
  domains.list = [{ id: 'words', kind: 'token', label: 'Words' }];
});

describe('Download CSV on Search', () => {
  it('shows for a maintainer once there are hits', async () => {
    runHitsSearch.mockResolvedValue(hits(3));
    const view = await mount(true);
    await settle(view);
    expect(button(view)?.disabled).toBe(false);
    await view.unmount();
  });

  it('is not there for anyone else, nor with no hits', async () => {
    runHitsSearch.mockResolvedValue(hits(3));
    const reader = await mount(false);
    await settle(reader);
    expect(reader.container.textContent).toContain('Story');
    expect(button(reader)).toBeUndefined();
    await reader.unmount();
    runHitsSearch.mockResolvedValue(hits(0));
    const none = await mount(true);
    await settle(none);
    expect(button(none)).toBeUndefined();
    await none.unmount();
  });

  it('is not there for lexicon hits', async () => {
    domains.list = [{ id: 'lexicon', kind: 'lexicon', label: 'Lexicon (linked entries)' }];
    runHitsSearch.mockResolvedValue(hits(3));
    const view = await mount(true);
    await settle(view);
    expect(view.container.textContent).toContain('Story');
    expect(button(view)).toBeUndefined();
    await view.unmount();
  });

  it('is disabled over 20,000 hits, saying why', async () => {
    runHitsSearch.mockResolvedValue(hits(20001));
    const view = await mount(true);
    await settle(view);
    expect(button(view).disabled).toBe(true);
    expect(button(view).parentElement.title).toBe('Over 20,000 hits. Narrow the search.');
    await view.unmount();
  });

  it('says how far it has read, then saves the file', async () => {
    runHitsSearch.mockResolvedValue(hits(3));
    let finish;
    runHitsDownload.mockImplementation(
      (_c, _p, _l, domain, query, how, { onProgress }) =>
        new Promise((resolve) => {
          onProgress(1, 2);
          finish = () => resolve({ header: ['Plaid ID'], rows: [['w-1']] });
        }),
    );
    const view = await mount(true);
    await settle(view);
    await view.step(() => button(view).click());
    expect(button(view).textContent).toBe('Reading 1 of 2…');
    expect(button(view).disabled).toBe(true);
    await view.step(async () => {
      finish();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(runHitsDownload.mock.calls[0].slice(3, 6)).toEqual([
      domains.list[0],
      'gato',
      'contains',
    ]);
    expect(saveBlob).toHaveBeenCalledTimes(1);
    expect(saveBlob.mock.calls[0][1]).toBe('hits Words contains gato.csv');
    expect(button(view).textContent).toBe('Download CSV');
    await view.unmount();
  });

  it('downloads the frequency table, every value counted', async () => {
    runFreqSearch.mockResolvedValue({
      mode: 'freq',
      totalValues: 2,
      totalHits: 5,
      rows: [['gato', 3]],
      allRows: [
        ['gato', 3],
        ['gata', 2],
      ],
    });
    const view = await mount(true, '/?q=gat&mode=freq');
    await settle(view);
    await view.step(() => button(view).click());
    const [blob, name] = saveBlob.mock.calls[0];
    expect(name).toBe('frequencies Words contains gat.csv');
    expect((await blob.text()).slice(1)).toBe('Value,Count\r\ngato,3\r\ngata,2\r\n');
    await view.unmount();
  });

  it('has no frequency download for anyone else', async () => {
    runFreqSearch.mockResolvedValue({
      mode: 'freq',
      totalValues: 1,
      totalHits: 3,
      rows: [['gato', 3]],
    });
    const view = await mount(false, '/?q=gat&mode=freq');
    await settle(view);
    expect(view.container.textContent).toContain('gato');
    expect(button(view)).toBeUndefined();
    await view.unmount();
  });
});
