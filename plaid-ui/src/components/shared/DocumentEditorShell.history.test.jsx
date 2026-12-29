import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { renderComponent } from '../../test/renderComponent.jsx';

// The History entry open, in the address. A job's page links to its entry in
// each document, so `?history=<entry>` has to open the rail and that entry,
// Back has to leave it, and an entry left on its own (a restore, the rail
// closed) must not leave the address naming it, or the next render opens it
// again. An entry opens on the document as of it. Where the app has a view of
// what an entry changed, the line over it switches to that
// (`?historyView=changes`), and a link to what an operation did asks for it.

vi.mock('../../lib/integrityToast.js', () => ({
  reportIntegrityFindings: vi.fn(),
  dismissIntegrityFindings: vi.fn(),
}));
const auth = vi.hoisted(() => ({ getClient: vi.fn(), logout: vi.fn(), user: { id: 'u1' } }));
vi.mock('../../contexts/useAuth.js', () => ({ useAuth: () => auth }));
vi.mock('../../domain/useDocumentModel.js', () => ({ useDocumentModel: () => 0 }));
vi.mock('./DocumentTabStrip.jsx', () => ({
  DocumentTabStrip: (props) => {
    seen.strip = props;
    return props.below;
  },
}));
vi.mock('../../domain/CommentStore', () => ({
  CommentStore: class {
    load() {
      return Promise.resolve();
    }
  },
}));
vi.mock('../../domain/useCommentStore', () => ({ useCommentStore: () => 0 }));
const notify = vi.hoisted(() => ({ notifyError: vi.fn() }));
vi.mock('../../lib/notify.js', () => notify);
vi.mock('../../hooks/useWriteLock.js', () => ({
  useWriteLock: () => ({ held: null, acquire: () => null }),
}));
vi.mock('../../hooks/useResumedRun.js', () => ({ useResumedRun: () => {} }));
vi.mock('../assistant/useAssistantAvailable.js', () => ({ useAssistantAvailable: () => false }));
vi.mock('../assistant/subject.js', () => ({
  useAskAssistant: () => () => {},
  useAssistantSubject: () => {},
}));
vi.mock('../../hooks/useValidateOnOpen.js', () => ({ useValidateOnOpen: () => {} }));

const seen = vi.hoisted(() => ({}));
// The panel as the shell hands it over: what a pick in the rail calls.
vi.mock('./DocumentHistoryPanel.jsx', () => ({
  DocumentHistoryPanel: (props) => {
    seen.panel = props;
    return <div data-testid="drawer" data-open={String(props.history.drawerOpen)} />;
  },
}));
// Time travel as a little state machine: a pick selects at once, and the
// snapshot is the document as of the entry's time.
vi.mock('../../hooks/useHistoryView.js', async () => {
  const { useState } = await import('react');
  return {
    useHistoryView: () => {
      const [selected, setSelected] = useState(null);
      const [open, setOpen] = useState(false);
      seen.leave = () => setSelected(null);
      return {
        drawerOpen: open,
        openHistory: () => setOpen(true),
        closeHistory: () => {
          setOpen(false);
          setSelected(null);
        },
        selectedEntry: selected,
        selectEntry: async (entry) => setSelected(entry),
        snapshot: selected ? { asOf: selected.time, raw: { name: 'Doc then' } } : null,
        asOf: selected?.time ?? null,
        isViewingHistorical: !!selected,
        loadingSnapshot: false,
        auditEntries: [],
        loadingAudit: false,
        historyError: null,
        restoreEntry: null,
        setRestoreEntry: () => {},
        // A restore or an undo: back to the document now.
        handleRestored: async () => {
          seen.restored = (seen.restored || 0) + 1;
          setSelected(null);
        },
      };
    },
  };
});

const { DocumentEditorShell } = await import('./DocumentEditorShell.jsx');

const Where = () => {
  const { search } = useLocation();
  seen.search = search;
  seen.navigate = useNavigate();
  return null;
};

const app = (over = {}) => ({
  loadDocument: async ({ documentId }) => ({
    raw: { id: documentId, name: 'Doc' },
    sentences: [],
    hold: () => () => {},
    reload: () => Promise.resolve(),
  }),
  assistantApp: 'test',
  documentPath: (projectId, documentId) => `/p/${projectId}/d/${documentId}`,
  tabs: {
    list: [
      { value: 'baseline', label: 'Baseline' },
      { value: 'analyze', label: 'Analyze' },
    ],
    editor: 'analyze',
    past: ['baseline', 'analyze'],
    query: { fallback: 'baseline', landing: () => null },
  },
  renderTab: (tab, context) => (
    <div data-testid="body" data-name={context.doc?.raw?.name}>
      {tab}
    </div>
  ),
  historyChanges: (context) => {
    seen.context = context;
    return (
      <div
        data-testid="changes"
        data-entry={context.pastEntry.id}
        data-ref={context.pastEntry.ref ?? ''}
        data-snapshot={context.historySnapshot?.raw?.name ?? ''}
      />
    );
  },
  sentenceRef: (s, i) => `s${i + 1}`,
  ...over,
});

let view;
let auditPage;

const settle = () =>
  view.step(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });

const mount = async (url, config = app()) => {
  view = await renderComponent(
    <MemoryRouter initialEntries={[url]}>
      <Where />
      <Routes>
        <Route path="/p/:projectId/d/:documentId" element={<DocumentEditorShell app={config} />} />
      </Routes>
    </MemoryRouter>,
  );
  await settle();
};

const q = () => new URLSearchParams(seen.search);
const changes = () => view.container.querySelector('[data-testid="changes"]');
const body = () => view.container.querySelector('[data-testid="body"]');
const switchTo = (label) =>
  [...view.container.querySelectorAll('[role="group"] button')].find(
    (b) => b.textContent === label,
  );

beforeEach(() => {
  localStorage.clear();
  notify.notifyError.mockReset();
  auditPage = vi.fn(async (documentId, { entryId }) => ({
    entries:
      entryId === 'g1'
        ? [
            {
              id: 'g1',
              time: '2026-11-01T00:00:00Z',
              endTime: '2026-11-01T00:05:00Z',
              ref: 'job:j1/undo',
              ops: [],
            },
          ]
        : [],
    nextCursor: null,
  }));
  auth.getClient.mockReturnValue({
    projects: { get: vi.fn(async () => ({ id: 'p1', name: 'Project' })) },
    documents: { auditPage },
  });
});

describe('a History entry in the address', () => {
  it('opens the rail and the entry a link names, on the document as of it', async () => {
    await mount('/p/p1/d/d1?tab=analyze&history=g1');
    expect(auditPage).toHaveBeenCalledWith('d1', { entryId: 'g1', opsLimit: 1 });
    expect(view.container.querySelector('[data-testid="drawer"]').dataset.open).toBe('true');
    expect(changes()).toBeNull();
    expect(body().textContent).toBe('analyze');
    expect(body().dataset.name).toBe('Doc then');
    expect(view.container.textContent).toContain('This is the document as of');
    expect(q().get('historyView')).toBeNull();
    await view.unmount();
  });

  it('opens the entry a link names on what it changed, where the link asks for that', async () => {
    await mount('/p/p1/d/d1?tab=analyze&history=g1&historyView=changes');
    expect(auditPage).toHaveBeenCalledWith('d1', { entryId: 'g1', opsLimit: 1 });
    expect(view.container.querySelector('[data-testid="drawer"]').dataset.open).toBe('true');
    expect(changes().dataset.entry).toBe('g1');
    // Its ref, which says whether it is a job's undo (JU).
    expect(changes().dataset.ref).toBe('job:j1/undo');
    // The document after the whole entry, which the view places its rows in.
    expect(changes().dataset.snapshot).toBe('Doc then');
    expect(body()).toBeNull();
    expect(view.container.textContent).toContain('Changes made in this entry');
    // An entry that ran for a while says both its times, as the rail's row
    // says the first (RP-3).
    expect(view.container.textContent).toContain(
      `Changes made in this entry, from ${new Date('2026-11-01T00:00:00Z').toLocaleString()} to ${new Date('2026-11-01T00:05:00Z').toLocaleString()}.`,
    );
    await view.unmount();
  });

  it('switches to what the entry changed and back, in the address', async () => {
    await mount('/p/p1/d/d1?tab=analyze&history=g1');
    await view.step(() => switchTo('Changes').click());
    expect(q().get('historyView')).toBe('changes');
    expect(q().get('history')).toBe('g1');
    expect(changes().dataset.entry).toBe('g1');
    expect(body()).toBeNull();
    await view.step(() => switchTo('Document').click());
    expect(q().get('historyView')).toBeNull();
    expect(changes()).toBeNull();
    expect(body().dataset.name).toBe('Doc then');
    expect(view.container.textContent).toContain('This is the document as of');
    await view.unmount();
  });

  it('names a pick in the rail, and Back leaves it', async () => {
    await mount('/p/p1/d/d1?tab=analyze');
    await view.step(() =>
      seen.panel.history.selectEntry({ id: 'u2', time: '2026-11-02T00:00:00Z' }),
    );
    expect(q().get('history')).toBe('u2');
    expect(q().get('historyView')).toBeNull();
    expect(changes()).toBeNull();
    expect(body().dataset.name).toBe('Doc then');
    // Picked in the rail, so read from nothing: the rail had its time.
    expect(auditPage).not.toHaveBeenCalled();
    await view.step(() => seen.navigate(-1));
    await settle();
    expect(q().get('history')).toBeNull();
    expect(changes()).toBeNull();
    expect(body().textContent).toBe('analyze');
    await view.unmount();
  });

  it('opens a pick on the document as of it even from what the entry before changed', async () => {
    await mount('/p/p1/d/d1?tab=analyze&history=g1&historyView=changes');
    expect(changes().dataset.entry).toBe('g1');
    await view.step(() =>
      seen.panel.history.selectEntry({ id: 'u2', time: '2026-11-02T00:00:00Z' }),
    );
    expect(q().get('history')).toBe('u2');
    expect(q().get('historyView')).toBeNull();
    expect(changes()).toBeNull();
    expect(body().dataset.name).toBe('Doc then');
    await view.unmount();
  });

  it('opens the next pick on the view last chosen, and remembers no link', async () => {
    const pick = (id) =>
      view.step(() => seen.panel.history.selectEntry({ id, time: `2026-11-0${id.slice(1)}` }));
    // A link to what an entry changed is followed and not remembered.
    await mount('/p/p1/d/d1?tab=analyze&history=g1&historyView=changes');
    await pick('u2');
    expect(q().get('historyView')).toBeNull();
    // Chosen, it opens the next pick, here and after a reload.
    await view.step(() => switchTo('Changes').click());
    await pick('u3');
    expect(q().get('history')).toBe('u3');
    expect(q().get('historyView')).toBe('changes');
    expect(changes().dataset.entry).toBe('u3');
    await view.unmount();
    await mount('/p/p1/d/d1?tab=analyze');
    await pick('u4');
    expect(changes().dataset.entry).toBe('u4');
    await view.unmount();
    // An address that names no view is the document, whatever is remembered.
    await mount('/p/p1/d/d1?tab=analyze&history=g1');
    expect(changes()).toBeNull();
    expect(body().dataset.name).toBe('Doc then');
    // And the document chosen is remembered the same way.
    await view.step(() => switchTo('Changes').click());
    await view.step(() => switchTo('Document').click());
    await pick('u5');
    expect(changes()).toBeNull();
    await view.unmount();
  });

  it('pins the line over an entry under the tabs of the editor alone, and in a wide window', async () => {
    const line = 'This is the document as of';
    await mount('/p/p1/d/d1?tab=analyze&history=g1');
    expect(seen.strip.below).not.toBeNull();
    expect(view.container.textContent.split(line)).toHaveLength(2);
    const width = window.innerWidth;
    window.innerWidth = 900;
    await view.step(() => window.dispatchEvent(new Event('resize')));
    expect(seen.strip.below).toBeNull();
    expect(view.container.textContent.split(line)).toHaveLength(2);
    window.innerWidth = width;
    await view.unmount();
    await mount('/p/p1/d/d1?tab=baseline&history=g1');
    expect(seen.strip.below).toBeNull();
    expect(view.container.textContent.split(line)).toHaveLength(2);
    await view.unmount();
  });

  describe('Highlight changes', () => {
    const marks = {
      steps: [
        { id: 's3', at: 2 },
        { id: 's9', at: 8 },
      ],
    };
    const asked = [];
    const gone = [];
    const marking = (result) =>
      app({
        useHistoryChanges: (args) => {
          asked.push(args.wanted);
          return args.pastEntry && args.wanted ? result : null;
        },
        useFocusHere: () => (req) => gone.push(req.focus),
        renderTab: (tab, context) => (
          <div data-testid="body" data-marked={String(!!context.highlight)}>
            {tab}
          </div>
        ),
      });
    const toggle = () => view.container.querySelector('[role="switch"]');
    const step = (label) => view.container.querySelector(`button[aria-label="${label}"]`);
    beforeEach(() => {
      asked.length = 0;
      gone.length = 0;
    });

    it('marks the changes in the editor and steps through them, round the end', async () => {
      await mount('/p/p1/d/d1?tab=analyze&history=g1', marking({ marks, reading: false }));
      expect(body().dataset.marked).toBe('true');
      expect(view.container.textContent).toContain('2 sentences changed');
      await view.step(() => step('Next change').click());
      expect(view.container.textContent).toContain('1 of 2');
      await view.step(() => step('Next change').click());
      await view.step(() => step('Next change').click());
      await view.step(() => step('Previous change').click());
      expect(gone).toEqual(['s3', 's9', 's3', 's9']);
      expect(view.container.textContent).toContain('2 of 2');
      await view.unmount();
    });

    it('is remembered off, and then reads and marks nothing', async () => {
      const config = marking({ marks, reading: false });
      await mount('/p/p1/d/d1?tab=analyze&history=g1', config);
      await view.step(() => toggle().click());
      expect(body().dataset.marked).toBe('false');
      expect(step('Next change')).toBeNull();
      await view.unmount();
      asked.length = 0;
      await mount('/p/p1/d/d1?tab=analyze&history=g1', config);
      expect(toggle().getAttribute('aria-checked')).toBe('false');
      expect(asked).not.toContain(true);
      await view.unmount();
    });

    it('is offered on the editor alone, and not for an entry it cannot mark', async () => {
      await mount('/p/p1/d/d1?tab=baseline&history=g1', marking({ marks, reading: false }));
      expect(toggle()).toBeNull();
      expect(asked).not.toContain(true);
      await view.unmount();
      await mount('/p/p1/d/d1?tab=analyze&history=g1', marking({ marks: null, reading: true }));
      expect(toggle()).not.toBeNull();
      expect(step('Next change')).toBeNull();
      await view.unmount();
      await mount('/p/p1/d/d1?tab=analyze&history=g1', marking({ marks: null, reading: false }));
      expect(toggle()).toBeNull();
      await view.unmount();
    });
  });

  it('shows what an action inside an entry changed, and its address again on reload', async () => {
    await mount('/p/p1/d/d1?tab=analyze');
    await view.step(() =>
      seen.panel.history.selectEntry({ id: 'op-1', time: '2026-11-02T00:00:00Z', action: true }),
    );
    expect(q().get('history')).toBe('op-1');
    expect(changes()).toBeNull();
    await view.step(() => switchTo('Changes').click());
    expect(q().get('historyView')).toBe('changes');
    expect(changes().dataset.entry).toBe('op-1');
    expect(view.container.textContent).toContain('Changes made in this action');
    expect(switchTo('Document')).not.toBeUndefined();
    await view.unmount();
    // The address alone, as a reload or Back gives it: core reads an
    // action's id as an entry of that one action.
    auditPage.mockImplementation(async (documentId, { entryId }) => ({
      entries:
        entryId === 'op-1'
          ? [
              {
                id: 'op-1',
                time: '2026-11-02T00:00:00Z',
                endTime: '2026-11-02T00:00:01Z',
                partOf: 'g1',
                ops: [],
              },
            ]
          : [],
      nextCursor: null,
    }));
    await mount('/p/p1/d/d1?tab=analyze&history=op-1&historyView=changes');
    expect(auditPage).toHaveBeenCalledWith('d1', { entryId: 'op-1', opsLimit: 1 });
    expect(notify.notifyError).not.toHaveBeenCalled();
    expect(q().get('history')).toBe('op-1');
    expect(changes().dataset.entry).toBe('op-1');
    expect(view.container.textContent).toContain('Changes made in this action');
    await view.unmount();
  });

  it('leaves what an entry changed for the document as of it when a tab is picked', async () => {
    await mount('/p/p1/d/d1?tab=analyze&history=g1&historyView=changes');
    expect(changes()).not.toBeNull();
    // The tab showing too: what an entry changed is no tab's.
    expect(seen.strip.tabs.find((t) => t.value === 'analyze').to).toBe(
      '/p/p1/d/d1?tab=analyze&history=g1',
    );
    const baseline = seen.strip.tabs.find((t) => t.value === 'baseline');
    expect(new URLSearchParams(baseline.to.split('?')[1]).get('historyView')).toBeNull();
    await view.step(() => seen.navigate(baseline.to));
    await settle();
    expect(changes()).toBeNull();
    expect(body().textContent).toBe('baseline');
    expect(body().dataset.name).toBe('Doc then');
    expect(q().get('history')).toBe('g1');
    // On the document, a tab is a tab again.
    expect(seen.strip.tabs.find((t) => t.value === 'analyze').to).toBe(
      '/p/p1/d/d1?tab=analyze&history=g1',
    );
    await view.unmount();
  });

  it('takes the entry out of the address when the screen leaves it on its own', async () => {
    await mount('/p/p1/d/d1?tab=analyze&history=g1');
    await view.step(() => seen.leave());
    await settle();
    expect(q().get('history')).toBeNull();
    expect(q().get('tab')).toBe('analyze');
    expect(changes()).toBeNull();
    await view.unmount();
  });

  it('hands the view the way back to the document now, after it wrote', async () => {
    seen.restored = 0;
    await mount('/p/p1/d/d1?tab=analyze&history=g1&historyView=changes');
    expect(changes()).not.toBeNull();
    await view.step(() => seen.context.backToNow());
    await settle();
    expect(seen.restored).toBe(1);
    expect(changes()).toBeNull();
    expect(q().get('history')).toBeNull();
    expect(body().textContent).toBe('analyze');
    await view.unmount();
  });

  it('says so and drops an entry the document does not have', async () => {
    await mount('/p/p1/d/d1?tab=analyze&history=nope');
    expect(notify.notifyError).toHaveBeenCalledWith(
      expect.any(Error),
      'Failed to open that history entry',
    );
    expect(q().get('history')).toBeNull();
    expect(body().textContent).toBe('analyze');
    await view.unmount();
  });

  it('shows the document as of the entry where the app has no view of changes', async () => {
    // Asked for what the entry changed or not.
    for (const url of [
      '/p/p1/d/d1?tab=analyze&history=g1',
      '/p/p1/d/d1?tab=analyze&history=g1&historyView=changes',
    ]) {
      await mount(url, app({ historyChanges: undefined }));
      expect(changes()).toBeNull();
      expect(switchTo('Changes')).toBeUndefined();
      expect(switchTo('Document')).toBeUndefined();
      expect(body().dataset.name).toBe('Doc then');
      expect(view.container.textContent).toContain('This is the document as of');
      await view.unmount();
    }
  });
});
