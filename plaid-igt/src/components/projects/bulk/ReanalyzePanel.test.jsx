import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { buildRawDoc, makeIgtDoc } from '@/domain/test-helpers.js';
import { getIgtLayerInfo } from '@/domain/layerInfo.js';
import { collectOccurrenceRows } from './bulkPlan.js';

// Re-analyze lists every occurrence of a word with what it carries now, a
// service's unconfirmed analysis included, and offers only confirmed ones.

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
const state = vi.hoisted(() => ({ rows: [], applied: [] }));
vi.mock('./bulkRunner.js', () => ({
  planReanalyze: async () => ({ rows: state.rows, docs: [], itemFormById: new Map() }),
  applyReanalyze: async (_client, { rows }) => {
    state.applied.push(rows.map((r) => r.id));
    return { changed: rows.length, skipped: 0, failedDoc: null };
  },
}));
const { ReanalyzePanel } = await import('./ReanalyzePanel.jsx');

const MACHINE = { prov: 'inferred', provSource: 'service:x' };

// "kat" once per gloss: [value, metadata], or null for a word with none.
const rowsOf = (glosses) => {
  const raw = buildRawDoc({
    body: glosses.map(() => 'kat').join(' '),
    words: glosses.map((_, i) => ({ id: `w-${i}`, begin: i * 4, end: i * 4 + 3 })),
    morphemes: glosses.map((_, i) => ({
      id: `m-${i}`,
      text: 'text-1',
      begin: i * 4,
      end: i * 4 + 3,
      precedence: 1,
      metadata: {},
    })),
  });
  raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = glosses.flatMap((g, i) =>
    g ? [{ id: `g-${i}`, tokens: [`m-${i}`], value: g[0], metadata: g[1] }] : [],
  );
  return collectOccurrenceRows(makeIgtDoc({ raw }), 'kat');
};

const project = buildRawDoc();
const open = async (glosses) => {
  state.rows = rowsOf(glosses);
  const view = await renderComponent(
    <MemoryRouter>
      <ReanalyzePanel
        project={{ id: 'p1', vocabs: [] }}
        projectId="p1"
        client={{}}
        layerInfo={getIgtLayerInfo(project)}
      />
    </MemoryRouter>,
  );
  const input = view.container.querySelector('#bulk-form');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'kat');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    all(view.container, 'button')
      .find((b) => b.textContent === 'Find occurrences')
      .click();
  });
  return view;
};
const cells = (view) => all(view.container, '.igt-field--filled').map((i) => i.value);

beforeEach(() => {
  state.applied = [];
});

describe('ReanalyzePanel', () => {
  it("shows a service's unconfirmed analysis on its row, and does not offer it", async () => {
    const view = await open([['cat', {}], ['feline', MACHINE], null]);
    // One analysis to pick, and the machine one on the row that carries it.
    expect(all(view.container, 'input[type="radio"]')).toHaveLength(1);
    expect(cells(view)).toContain('feline');
    expect(all(view.container, 'span').filter((s) => s.textContent === 'unconfirmed')).toHaveLength(
      1,
    );
    await view.unmount();
  });

  it('lets no occurrence that has the chosen analysis be ticked', async () => {
    const view = await open([['cat', {}], ['cat', {}], ['dog', {}], null]);
    const ticks = all(view.container, 'input[type="checkbox"]');
    // The document's own tick, then the four occurrences.
    expect(ticks.map((c) => c.disabled)).toEqual([false, true, true, false, false]);
    await act(async () => ticks[0].click());
    await act(async () => ticks[0].click());
    expect(view.container.textContent).toContain('2 of 4 matches selected');
    expect(view.container.textContent).toContain('Apply 2 changes');
    await view.unmount();
  });

  it('says so when every analysis is unconfirmed machine work', async () => {
    const machine = await open([['feline', MACHINE], null]);
    expect(machine.container.textContent).toContain(
      '“kat” occurs 2 times, and only with unconfirmed machine analyses. Accept one in a document first.',
    );
    await machine.unmount();
    const none = await open([null, null]);
    expect(none.container.textContent).toContain('and none is analyzed');
    await none.unmount();
  });
});
