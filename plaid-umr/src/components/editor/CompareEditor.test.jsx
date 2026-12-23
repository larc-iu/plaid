import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// The Compare tab reads the report beside the live documents. A sentence
// edited since the comparison used to show its new graph beside the old
// scores with nothing said, and nothing on the report led to a node.

// Stable across renders, as the real context's are: the tab's effects
// depend on them.
const state = { doc: null, other: null };
const project = { name: 'P' };
const client = { projects: { listDocuments: async () => [] } };
vi.mock('@ui/hooks/useDocumentEditor.js', () => ({
  useDocumentEditor: () => ({
    projectId: 'p1',
    documentId: 'd1',
    doc: state.doc,
    project,
    services: {},
    writeLockHeld: null,
  }),
}));
vi.mock('@ui/hooks/useDocumentTitle.js', () => ({ useDocumentTitle: () => {} }));
vi.mock('../../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ user: null, getClient: () => client }),
}));
vi.mock('../../domain/UmrDocument.js', () => ({
  UmrDocument: {
    load: async () => {
      state.loads = (state.loads || 0) + 1;
      if (state.fails) throw new Error('HTTP 500');
      return state.other;
    },
  },
}));

const { CompareEditor } = await import('./CompareEditor.jsx');

const AT = '2026-09-28T05:22:03Z';

// The report on the sentence's record (R33): its row and, as sentence 1's,
// the summary.
const documentWith = (thisGraph, otherGraph, live, summary = {}) => ({
  name: 'Lunch',
  raw: { metadata: {} },
  layerInfo: {
    nodeTokenLayer: {
      tokens: [
        {
          id: 'rec-1',
          begin: 0,
          metadata: {
            umr: {
              adjudicationSummary: {
                version: 5,
                tool: 'ancast 1.0',
                against: { id: 'd2', name: 'lunch' },
                at: AT,
                scope: 'doc',
                sentenceCount: 1,
                scores: { sentence: 1, modal: null, temporal: null, coref: null, comprehensive: 1 },
                ...summary,
              },
              adjudication: {
                at: AT,
                index: 1,
                concept: 1,
                labeled: 1,
                unlabeled: 1,
                weighted: 1,
                smatch: 1,
                matches: [['s1s', 's1s', 'school', 'college', false]],
                unmatched: [],
                unmatchedOther: [],
                skipped: null,
                thisGraph,
                otherGraph,
              },
            },
          },
        },
      ],
    },
  },
  sentences: [{ index: 1, text: 'The boy goes to school', recordToken: 'rec-1' }],
  penmanOf: () => live,
});

const mount = async (doc, otherGraph) => {
  state.doc = doc;
  state.other = { penmanOf: () => otherGraph };
  const r = await renderComponent(
    <MemoryRouter>
      <CompareEditor />
    </MemoryRouter>,
  );
  // Let the other document's load settle.
  await r.step(async () => {});
  return r;
};

describe('CompareEditor', () => {
  it('marks a sentence whose graph changed since the comparison', async () => {
    const r = await mount(
      documentWith('(s1s / school)', '(s1s / college)', '(s1s / university)'),
      '(s1s / college)',
    );
    expect(r.container.querySelector('[data-changed-since]')?.textContent).toBe(
      'Changed since this comparison.',
    );
    // Stale scores are a plain fact, nothing is lost: never the warm tone.
    const line = r.container.querySelector('[data-changed-since]');
    expect(line.className).toContain('text-muted-foreground');
    expect(line.className).not.toContain('warning');
  });

  it('marks a sentence the other document changed since', async () => {
    const r = await mount(
      documentWith('(s1s / school)', '(s1s / college)', '(s1s / school)'),
      '(s1s / university)',
    );
    expect(r.container.querySelector('[data-changed-since]')).not.toBeNull();
  });

  it('says nothing of a sentence neither side has changed', async () => {
    const r = await mount(
      documentWith('(s1s / school)', '(s1s / college)', '(s1s / school)'),
      '(s1s / college)',
    );
    expect(r.container.querySelector('[data-changed-since]')).toBeNull();
  });

  it('names who asked for the comparison', async () => {
    const r = await mount(
      documentWith('(s1s / school)', '(s1s / college)', '(s1s / school)', {
        requestedBy: { id: 'second@x.com', name: 'second' },
      }),
      '(s1s / college)',
    );
    const header = r.container.querySelector('[data-testid="compare-report"] p').textContent;
    expect(header).toMatch(/^Against lunch, .+, requested by second, ancast 1\.0\.$/);
  });

  it('names no one when the report has no requester', async () => {
    const r = await mount(
      documentWith('(s1s / school)', '(s1s / college)', '(s1s / school)'),
      '(s1s / college)',
    );
    const header = r.container.querySelector('[data-testid="compare-report"] p').textContent;
    expect(header).not.toMatch(/requested by/);
    expect(header).toMatch(/^Against lunch, .+, ancast 1\.0\.$/);
  });

  it('links the sentence number and each marked variable to Annotate on that node', async () => {
    const r = await mount(
      documentWith('(s1s / school)', '(s1s / college)', '(s1s / school)'),
      '(s1s / college)',
    );
    const hrefs = [...r.container.querySelectorAll('[data-compare-sentence] a')].map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toEqual([
      '/projects/p1/documents/d1/annotate?sent=1',
      '/projects/p1/documents/d1/annotate?sent=1&var=s1s',
      '/projects/p1/documents/d2/annotate?sent=1&var=s1s',
    ]);
  });

  // umr-app-r1#6
  it('does not say the other graphs are loading once they could not be read', async () => {
    state.fails = true;
    try {
      const r = await mount(documentWith('(s1s / school)', '(s1s / college)', '(s1s / school)'));
      expect(r.container.textContent).toContain('Failed to read the other document');
      expect(r.container.textContent).not.toContain('Loading');
      expect(r.container.textContent).not.toContain('No graph');
      await r.unmount();
    } finally {
      state.fails = false;
    }
  });

  // umr-app-r4#2: a second run against the same document kept the graphs of
  // the first, and marked sentences as changed that were not.
  it('reads the other document again when a new report comes', async () => {
    const report = (at) =>
      documentWith('(s1s / school)', '(s1s / college)', '(s1s / school)', { at });
    const page = () => (
      <MemoryRouter>
        <CompareEditor />
      </MemoryRouter>
    );
    const r = await mount(report(AT), '(s1s / university)');
    expect(r.container.querySelector('[data-changed-since]')).not.toBeNull();
    const loads = state.loads;
    state.doc = report('2026-09-29T05:22:03Z');
    state.other = { penmanOf: () => '(s1s / college)' };
    await r.rerender(page());
    await r.step(async () => {});
    expect(state.loads).toBe(loads + 1);
    expect(r.container.querySelector('[data-changed-since]')).toBeNull();
    await r.unmount();
  });
});
