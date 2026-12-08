import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { renderComponent, byText } from '@ui/test/renderComponent.jsx';

// Copy project on the General settings: a maintainer's card, a dialog whose
// name is the first free one among the projects listed, read before the
// dialog opens, and a Copy refused for a blank name only. Then how a copy
// ends in the dialog, with the read and the run stood in for: the run is
// useProjectImportRun's (its own tests), the read copyProject.js's. The copy
// itself runs in e2e/project-copy.spec.js and the fidelity round trip
// (e2e/fidelity/roundTrip.mjs, format `copy`).

let user = { id: 'me@x.org', isAdmin: false };
vi.mock('@/contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ user, client: session }),
}));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
// The server's limits are read once the screen is up, and none is fine here.
vi.mock('@/hooks/useServerLimits', () => ({ useServerLimits: () => null }));
const notified = vi.hoisted(() => ({ success: [] }));
vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn((m) => notified.success.push(m)),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
}));

let listed;
let session;

// The read: `read(args)` is what each test sets.
let read;
vi.mock('../../../import/native/copyProject', () => ({
  readProjectArchive: (args) => read(args),
}));

// The run, as useProjectImportRun's state moves: `ending(opts)` answers what
// `start` answers, and null for a run that stopped or failed.
let ending;
let started;
vi.mock('@/hooks/useProjectImportRun', async () => {
  const { useRef, useState } = await import('react');
  return {
    useProjectImportRun: () => {
      const [stage, setStage] = useState('pick');
      const [results, setResults] = useState(null);
      const [finishPending, setFinishPending] = useState(false);
      const [runError, setRunError] = useState(null);
      const [unfinished, setUnfinished] = useState(null);
      const projectIdRef = useRef(null);
      return {
        stage,
        setStage,
        progress: null,
        runError,
        stopped: false,
        results,
        projectIdRef,
        unfinished,
        clearUnfinished: () => setUnfinished(null),
        finishPending,
        retryFinish: async () => true,
        stop: () => {},
        start: async (opts) => {
          started.push(opts);
          setStage('running');
          projectIdRef.current = 'copy1';
          const res = await ending(opts);
          if (!res) {
            setRunError('broke');
            setUnfinished({ id: 'copy1', name: 'x' });
            setStage('review');
            return null;
          }
          setResults(res);
          setFinishPending(!!res.finishPending);
          setStage('done');
          return res;
        },
      };
    },
  };
});

const ARCHIVE = { manifest: {}, documents: [], vocabularies: [] };

beforeEach(() => {
  notified.success.length = 0;
  started = [];
  read = async () => ({ archive: ARCHIVE, warnings: [] });
  ending = async () => ({ imported: 0, warnings: [] });
});

const { CopyProjectCard } = await import('./CopyProjectCard.jsx');

const PROJECT = { id: 'p1', name: 'Story', maintainers: ['me@x.org'], config: {} };

const button = (root, label) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label) ?? null;

// Typed as a person types it: React's value tracker ignores a plain `.value =`.
const type = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

const Where = () => <p id="where">{useLocation().pathname}</p>;

// The card on its settings page, or (`left`) the page the person went to.
const page = (project, left = false) => (
  <MemoryRouter initialEntries={['/projects/p1/general']}>
    <Where />
    <Routes>
      <Route
        path="/projects/p1/general"
        element={left ? null : <CopyProjectCard project={project} />}
      />
      <Route path="*" element={null} />
    </Routes>
  </MemoryRouter>
);
const mount = (project = PROJECT) => renderComponent(page(project));
const where = () => document.getElementById('where').textContent;

// The card mounted and its dialog open, the names read.
const mountOpen = async (names = ['Story']) => {
  const answer = setup(names);
  const view = await mount();
  await view.step(async () => {
    byText(view.container, 'button', 'Copy project').click();
    answer();
    await listed;
  });
  return view;
};
// A press, and the run it starts let go as far as it goes.
const press = async (view, label) => {
  await view.step(async () => button(document.body, label).click());
  await view.step(() => new Promise((resolve) => setTimeout(resolve, 0)));
};
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const setup = (names) => {
  let answer;
  listed = new Promise((resolve) => {
    answer = () => resolve(names.map((name, i) => ({ id: `x${i}`, name })));
  });
  session = { projects: { list: vi.fn(() => listed), get: vi.fn(async () => PROJECT) } };
  return answer;
};

describe('CopyProjectCard', () => {
  it('is drawn for a maintainer only', async () => {
    setup([]);
    user = { id: 'other@x.org', isAdmin: false };
    const view = await mount();
    expect(view.container.textContent).not.toContain('Copy project');
    await view.unmount();
    user = { id: 'me@x.org', isAdmin: false };
    const again = await mount();
    expect(byText(again.container, 'button', 'Copy project')).not.toBeNull();
  });

  it('opens with the first free name, read before the dialog opens', async () => {
    const answer = setup(['Story', 'Story (2)', 'Other']);
    const view = await mount();
    const open = byText(view.container, 'button', 'Copy project');
    await view.step(() => open.click());
    // The names are being read: the button waits and no dialog is open.
    expect(open.disabled).toBe(true);
    expect(document.getElementById('copy-project-name')).toBeNull();
    await view.step(async () => {
      answer();
      await listed;
    });
    const input = document.getElementById('copy-project-name');
    expect(input.value).toBe('Story (3)');
    expect(button(document.body, 'Copy').disabled).toBe(false);
  });

  it('refuses a blank name and takes one another project has, as New project does', async () => {
    const answer = setup(['Story', 'Other']);
    const view = await mount();
    await view.step(async () => {
      byText(view.container, 'button', 'Copy project').click();
      answer();
      await listed;
    });
    const input = document.getElementById('copy-project-name');
    await view.step(() => type(input, '   '));
    expect(button(document.body, 'Copy').disabled).toBe(true);
    await view.step(() => type(input, 'other '));
    expect(button(document.body, 'Copy').disabled).toBe(false);
  });

  it('opens blank when the projects cannot be listed', async () => {
    session = { projects: { list: vi.fn(() => Promise.reject(new Error('down'))) } };
    const view = await mount();
    await view.step(async () => {
      byText(view.container, 'button', 'Copy project').click();
      await Promise.resolve();
    });
    expect(document.getElementById('copy-project-name').value).toBe('');
    expect(button(document.body, 'Copy').disabled).toBe(true);
  });

  it('goes to the copy, and says so, when it ends whole with nothing to say', async () => {
    const view = await mountOpen();
    await press(view, 'Copy');
    expect(started[0].planned).toBeTypeOf('function');
    expect(started[0].operation.ref).toBe('format:native');
    expect(where()).toBe('/projects/copy1');
    expect(notified.success).toEqual(['Copied to “Story (2)”']);
  });

  it('stays to show the warnings, with the copy a link away', async () => {
    ending = async () => ({ imported: 1, warnings: ['"A": a thing'] });
    const view = await mountOpen();
    await press(view, 'Copy');
    expect(where()).toBe('/projects/p1/general');
    expect(notified.success).toEqual([]);
    expect(document.body.textContent).toContain('Copied with 1 warning');
    expect(document.body.textContent).toContain('"A": a thing');
    const link = [...document.body.querySelectorAll('a')].find(
      (a) => a.textContent === 'Open project',
    );
    expect(link.getAttribute('href')).toBe('/projects/copy1');
  });

  it('offers Try again, and neither says Copied nor moves, when the copy cannot be marked done', async () => {
    ending = async () => ({ imported: 1, warnings: [], finishPending: true });
    const view = await mountOpen();
    await press(view, 'Copy');
    expect(where()).toBe('/projects/p1/general');
    expect(notified.success).toEqual([]);
    expect(document.body.textContent).toContain('The copy finished but could not be marked done.');
    expect(button(document.body, 'Try again')).not.toBeNull();
    expect(
      [...document.body.querySelectorAll('a')].some((a) => a.textContent === 'Open project'),
    ).toBe(false);
  });

  it('says a failed read, makes nothing, and keeps the form', async () => {
    read = async () => {
      throw new Error('"A" could not be read: down');
    };
    const view = await mountOpen();
    await press(view, 'Copy');
    expect(started).toHaveLength(0);
    expect(document.body.textContent).toContain('Failed to copy');
    expect(document.body.textContent).toContain('"A" could not be read: down');
    expect(button(document.body, 'Copy').disabled).toBe(false);
  });

  it('cannot be closed while it reads, and Stop then makes nothing', async () => {
    const { ExportCancelled } = await import('../../../export/runExport');
    const gate = deferred();
    read = async ({ shouldStop }) => {
      await gate.promise;
      if (shouldStop()) throw new ExportCancelled();
      return { archive: ARCHIVE, warnings: [] };
    };
    const view = await mountOpen();
    await press(view, 'Copy');
    expect(button(document.body, 'Cancel')).toBeNull();
    expect(button(document.body, 'Close')).toBeNull();
    await view.step(() =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(document.getElementById('copy-project-name')).not.toBeNull();
    await press(view, 'Stop');
    await view.step(async () => {
      gate.resolve();
      await gate.promise;
    });
    expect(started).toHaveLength(0);
    expect(document.body.textContent).not.toContain('Failed to copy');
    expect(button(document.body, 'Copy').disabled).toBe(false);
  });

  it('names a copy that stopped part way as a copy to delete', async () => {
    ending = async () => null;
    const view = await mountOpen();
    await press(view, 'Copy');
    expect(document.body.textContent).toContain('Failed to copy');
    expect(document.body.textContent).toContain(
      'This copy did not finish. Delete it and copy again.',
    );
  });

  it('ends without a word once the person has left the page', async () => {
    const gate = deferred();
    ending = async () => {
      await gate.promise;
      return { imported: 1, warnings: [] };
    };
    const view = await mountOpen();
    await press(view, 'Copy');
    // Back: the settings page is gone, the run goes on.
    await view.rerender(page(PROJECT, true));
    await view.step(async () => {
      gate.resolve();
      await gate.promise;
    });
    expect(where()).toBe('/projects/p1/general');
    expect(notified.success).toEqual([]);
  });
});
