import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, byText, texts } from '../../test/renderComponent.jsx';
import { ActivityPanel } from './ActivityPanel.jsx';

// One panel serves every project: the reader picks another and this component
// stays mounted, so two tallies are out at once with nothing ordering them.
// A test that reads only the end state of one load cannot see this.

// A client whose tally answers only when the test says so, per project.
const deferredClient = () => {
  const pending = new Map();
  return {
    settle: (projectId, rows) => pending.get(projectId)(rows),
    client: {
      audit: {
        tally: vi.fn(({ projectId }) => new Promise((resolve) => pending.set(projectId, resolve))),
      },
      users: { avatarUrl: () => null },
    },
  };
};

const row = (name, changes) => ({
  user: { id: name, displayName: name },
  changes,
  documents: 1,
  lastTs: '2026-09-01T00:00:00Z',
  byDay: [],
});

const panel = (client, projectId, extra = {}) => (
  <MemoryRouter>
    <ActivityPanel
      client={client}
      projectId={projectId}
      roster={[]}
      projectHref={() => '/p'}
      documentHref={() => '/d'}
      {...extra}
    />
  </MemoryRouter>
);

const shown = (container) => texts(container, 'td').join(' ');

describe('the activity panel when the project changes under it', () => {
  it('keeps the project it was last asked for, however late the other answers', async () => {
    const d = deferredClient();
    const view = await renderComponent(panel(d.client, 'A'));
    await view.rerender(panel(d.client, 'B'));
    // B answers, then the project nobody is looking at answers late.
    await view.step(async () => d.settle('B', [row('bea', 2)]));
    await view.step(async () => d.settle('A', [row('ada', 9)]));

    expect(shown(view.container)).toContain('bea');
    expect(shown(view.container)).not.toContain('ada');
    await view.unmount();
  });

  it('shows the newest project even when the abandoned one answers first', async () => {
    const d = deferredClient();
    const view = await renderComponent(panel(d.client, 'A'));
    await view.rerender(panel(d.client, 'B'));
    await view.step(async () => d.settle('A', [row('ada', 9)]));
    expect(shown(view.container)).not.toContain('ada');

    await view.step(async () => d.settle('B', [row('bea', 2)]));
    expect(shown(view.container)).toContain('bea');
    await view.unmount();
  });

  it('shows what the one project it was asked for said', async () => {
    const d = deferredClient();
    const view = await renderComponent(panel(d.client, 'A'));
    await view.step(async () => d.settle('A', [row('ada', 9)]));
    expect(shown(view.container)).toContain('ada');
    await view.unmount();
  });
});

describe('the people table', () => {
  it('shows the changes jobs and services made for each person beside the total', async () => {
    const d = deferredClient();
    const view = await renderComponent(panel(d.client, 'A'));
    await view.step(async () =>
      d.settle('A', [
        { ...row('ada', 9), delegatedChanges: 4 },
        { ...row('bea', 2), delegatedChanges: 0 },
      ]),
    );
    const heads = texts(view.container, 'th');
    expect(heads).toContain('Changes');
    expect(heads).toContain('By services and jobs');
    const cells = (name) =>
      [...view.container.querySelectorAll('tbody tr')]
        .find((tr) => tr.textContent.includes(name))
        .querySelectorAll('td');
    const col = heads.indexOf('By services and jobs');
    expect(cells('ada')[col].textContent).toBe('4');
    // None is a blank cell.
    expect(cells('bea')[col].textContent).toBe('');
    await view.unmount();
  });
});

describe('the last seen column', () => {
  it('is there only when the panel is given the times, in both tables', async () => {
    localStorage.clear();
    const d = deferredClient();
    const view = await renderComponent(panel(d.client, 'A'));
    await view.step(async () => d.settle('A', [row('ada', 9)]));
    expect(texts(view.container, 'th')).not.toContain('Last seen');
    // The time of the last change keeps its own name.
    expect(texts(view.container, 'th')).toContain('Last change');
    await view.unmount();

    const seen = new Map([
      ['ada', new Date(Date.now() - 3 * 3600000).toISOString()],
      ['cy', null],
    ]);
    const d2 = deferredClient();
    const view2 = await renderComponent(
      panel(d2.client, 'B', { roster: [{ id: 'cy', displayName: 'cy' }], lastSeen: seen }),
    );
    await view2.step(async () => d2.settle('B', [row('ada', 9)]));
    const tables = [...view2.container.querySelectorAll('table')];
    expect(tables).toHaveLength(2);
    const cell = (table, name) => {
      const heads = [...table.querySelectorAll('th')].map((th) => th.textContent);
      const tr = [...table.querySelectorAll('tbody tr')].find((r) => r.textContent.includes(name));
      return tr.querySelectorAll('td')[heads.indexOf('Last seen')];
    };
    // Someone who worked in the window.
    expect(cell(tables[0], 'ada').textContent).toBe('3 hours ago');
    expect(cell(tables[0], 'ada').querySelector('span').title).not.toBe('');
    // Someone who did not, and never made a request: a blank cell.
    expect(cell(tables[1], 'cy').textContent).toBe('');
    await view2.unmount();
  });
});

describe('the activity panel when a read fails', () => {
  // ui-shared-r5#1: everyone was listed under "No changes in this window", and
  // the last window's numbers stood under the new one.
  it('shows no one as quiet, and none of the last window', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const tally = vi.fn(async () => [row('ada', 9)]);
    const client = { audit: { tally }, users: { avatarUrl: () => null } };
    const roster = [
      { id: 'ada', displayName: 'ada' },
      { id: 'bea', displayName: 'bea' },
    ];
    const view = await renderComponent(panel(client, 'A', { roster }));
    expect(shown(view.container)).toContain('ada');
    expect(shown(view.container)).toContain('bea');
    tally.mockRejectedValue(new TypeError('Failed to fetch'));
    await view.step(() => byText(view.container, 'button', 'Last 7 days').click());
    expect(shown(view.container)).not.toContain('ada');
    expect(shown(view.container)).not.toContain('bea');
    expect(view.container.textContent).toContain('Not loaded.');
    await view.unmount();
    vi.restoreAllMocks();
  });
});
