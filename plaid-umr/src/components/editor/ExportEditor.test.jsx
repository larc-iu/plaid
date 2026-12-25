import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';

const state = { doc: null, project: { name: 'P' }, reload: () => {} };
vi.mock('@ui/hooks/useDocumentEditor.js', () => ({
  useDocumentEditor: () => ({
    doc: state.doc,
    liveDoc: state.doc,
    documentId: 'd1',
    project: state.project,
    setChromeBusy: () => {},
    reload: state.reload,
  }),
}));
vi.mock('@ui/hooks/useDocumentTitle.js', () => ({ useDocumentTitle: () => {} }));
vi.mock('../../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ user: { id: 'w@x.org' }, getClient: () => null }),
}));

const { ExportEditor } = await import('./ExportEditor.jsx');

const buttons = (r) =>
  Object.fromEntries(
    [...r.container.querySelectorAll('button')].map((b) => [b.textContent.trim(), b]),
  );

describe('ExportEditor', () => {
  // A concept the API stored with a space used to export cut at the space,
  // with nothing said.
  it('lists what the file cannot hold, and offers nothing to copy or download', async () => {
    state.doc = {
      name: 'Lunch',
      exportProblems: [
        {
          sentence: 3,
          var: 's3b',
          message: 'A concept cannot hold spaces, brackets, colons, quotes or #: big dog',
        },
      ],
      toUmr: () => {
        throw new Error('toUmr must not be called');
      },
    };
    const r = await renderComponent(<ExportEditor />);
    const alert = r.container.querySelector('[role="alert"]');
    expect(alert.textContent).toContain('Failed to export.');
    expect(alert.textContent).toContain('Sentence 3, s3b: A concept cannot hold');
    expect(buttons(r).Copy.disabled).toBe(true);
    expect(buttons(r).Download.disabled).toBe(true);
    expect(r.container.querySelector('textarea')).toBeNull();
  });

  // IGT moved a sentence: its variables still carry the old number until the
  // repair on open renames them, which ran only from Annotate (PB-10).
  it('repairs the document before it writes the file, for a writer', async () => {
    let done;
    const reconcileOnOpen = vi.fn(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    );
    let repaired = false;
    state.project = { name: 'P', writers: ['w@x.org'] };
    state.doc = {
      id: 'd1',
      name: 'Lunch',
      exportProblems: [],
      reconcileOnOpen,
      describeReconcile: () => null,
      toUmr: () => (repaired ? '(s3t / tree)' : '(s2t / tree)'),
    };
    const r = await renderComponent(<ExportEditor />);
    expect(reconcileOnOpen).toHaveBeenCalledTimes(1);
    expect(r.container.querySelector('textarea')).toBeNull();
    repaired = true;
    await act(async () => done({ findings: [] }));
    expect(r.container.querySelector('textarea').value).toBe('(s3t / tree)');
    state.project = { name: 'P' };
  });

  // H19-1: the document-level relations that go with a node left out.
  it('counts and names the relations left out with the nodes', async () => {
    state.doc = {
      name: 'Two',
      exportProblems: [],
      leftOutOfExport: [
        {
          sentence: 1,
          var: 's1b',
          nodes: 2,
          message:
            's1b and 1 node under it are not reached from the root s1s, and the export leaves them out.',
        },
        {
          sentence: 2,
          nodes: 0,
          relation: true,
          message: '(s1b :after s2m) names a node left out.',
        },
        {
          sentence: 2,
          nodes: 0,
          relation: true,
          message: '(s2t :same-entity s1p) names a node left out.',
        },
      ],
      toUmr: () => '(s1s / say-01)',
    };
    const r = await renderComponent(<ExportEditor />);
    const notice = r.container.querySelector('[data-tone="warning"]');
    expect(notice.textContent).toContain(
      '2 nodes and 2 document-level relations left out of the file:',
    );
    expect(notice.textContent).toContain('Sentence 2: (s1b :after s2m) names a node left out.');
  });

  it('names the nodes no root reaches beside the file', async () => {
    state.doc = {
      name: 'Lunch',
      exportProblems: [],
      leftOutOfExport: [
        {
          sentence: 2,
          var: 's2e',
          nodes: 2,
          message:
            's2e and 1 node under it are not reached from the root s2l, and the export leaves them out.',
        },
        {
          sentence: 3,
          var: 's3p',
          nodes: 1,
          message: 's3p is not reached from the root s3l, and the export leaves it out.',
        },
      ],
      toUmr: () => '(s2l / leave-02)',
    };
    const r = await renderComponent(<ExportEditor />);
    const notice = r.container.querySelector('[data-tone="warning"]');
    expect(notice.textContent).toContain('3 nodes left out of the file:');
    expect(notice.textContent).toContain('Sentence 2: s2e and 1 node under it are not reached');
    expect(notice.textContent).toContain('Sentence 3: s3p is not reached');
    expect(r.container.querySelector('textarea').value).toBe('(s2l / leave-02)');
    expect(buttons(r).Copy.disabled).toBe(false);
  });

  it('shows the file when there is nothing to list', async () => {
    state.doc = { name: 'Lunch', exportProblems: [], toUmr: () => '(s1d / dog)' };
    const r = await renderComponent(<ExportEditor />);
    expect(r.container.querySelector('[role="alert"]')).toBeNull();
    expect(r.container.querySelector('textarea').value).toBe('(s1d / dog)');
    expect(buttons(r).Copy.disabled).toBe(false);
  });

  // x-permissions-reader-r4#1: the file was written from the page's copy, and
  // missed what others had saved since the page opened.
  it('reads the document again when it opens, after its repair', async () => {
    let done;
    state.reload = vi.fn();
    state.project = { name: 'P', writers: ['w@x.org'] };
    state.doc = {
      id: 'd2',
      name: 'Lunch',
      exportProblems: [],
      reconcileOnOpen: () => new Promise((resolve) => (done = resolve)),
      describeReconcile: () => null,
      toUmr: () => '(s2t / tree)',
    };
    const r = await renderComponent(<ExportEditor />);
    expect(state.reload).not.toHaveBeenCalled();
    await act(async () => done({ findings: [] }));
    expect(state.reload).toHaveBeenCalledTimes(1);
    await r.unmount();
    // A reader has no repair to wait for.
    state.reload = vi.fn();
    state.project = { name: 'P' };
    const reader = await renderComponent(<ExportEditor />);
    expect(state.reload).toHaveBeenCalledTimes(1);
    await reader.unmount();
    state.reload = () => {};
  });

  it('says so when the document could not be read again, until it is', async () => {
    state.reload = vi.fn(async () => false);
    state.project = { name: 'P' };
    state.doc = { id: 'd3', name: 'Lunch', exportProblems: [], toUmr: () => '(s2t / tree)' };
    const r = await renderComponent(<ExportEditor />);
    const said = 'Recent changes may not be in this file.';
    expect(r.container.textContent).toContain(said);
    expect(r.container.querySelector('textarea').value).toBe('(s2t / tree)');
    state.reload.mockImplementation(async () => true);
    await act(async () => buttons(r).Retry.click());
    expect(r.container.textContent).not.toContain(said);
    await r.unmount();
    state.reload = () => {};
  });
});
