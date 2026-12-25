import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// What a run sends, as events: a document, a request with none (a
// vocabulary's entries that do not fit beside the first document), and the
// recordings.
const EVENTS = [
  { phase: 'ingest', part: 0, parts: 4, doc: null, step: 'Saving…' },
  { phase: 'ingest', part: 2, parts: 4, doc: 'b', step: 'Saving…' },
  { phase: 'media', index: 0, total: 2, doc: 'b', step: 'Uploading media' },
  { phase: 'media', index: 1, total: 2, doc: 'c', step: 'Uploading media' },
];

vi.mock('./ingest', () => ({
  ingestLimitsFor: () => ({}),
  splitForIngest: () => [],
  ingestStructure: async (_client, _structure, { onProgress }) => {
    EVENTS.forEach(onProgress);
    return { warnings: [], failures: [] };
  },
}));
vi.mock('./elan/plan', () => ({
  ELAN_OPERATION: {},
  doneForRetry: () => [],
  planElanAddition: () => ({
    project: { id: 'p' },
    documents: [],
    sources: [],
    warnings: [],
    results: { imported: 0, done: 0 },
  }),
}));
vi.mock('@/utils/feedback', () => ({
  notifyError: () => {},
  notifySuccess: () => {},
  humanizeError: (e) => e.message,
}));

const { plannedImportProgress } = await import('./progress.js');
const { useElanAdditionRun } = await import('@/components/projects/elan/useElanAdditionRun.js');

const shown = (options) => {
  const seen = [];
  EVENTS.forEach(plannedImportProgress((p) => seen.push(p), options));
  return seen;
};

describe('the bar of a planned import', () => {
  it('goes to 85 over the requests and to 100 over the recordings', () => {
    expect(shown()).toEqual([
      { label: 'Saving…', pct: 0 },
      { label: 'b: Saving… (3/4)', pct: 42.5 },
      { label: 'b: Uploading media (1/2)', pct: 92.5 },
      { label: 'c: Uploading media (2/2)', pct: 100 },
    ]);
  });

  it('starts at 10 for files imported into a project, and names a request with no document', async () => {
    const seen = [];
    let run = null;
    const client = { projects: { get: async () => ({ id: 'p' }) } };
    const Page = () => {
      run = useElanAdditionRun({ client, projectId: 'p', onProject: () => {}, limits: null });
      if (run.progress && seen.at(-1) !== run.progress) seen.push(run.progress);
      return null;
    };
    // The events come in one go, so each is drawn on its own to be seen.
    const view = await renderComponent(<Page />);
    const events = [...EVENTS];
    for (const event of events) {
      EVENTS.splice(0, EVENTS.length, event);
      await act(async () => {
        await run.start({ build: {}, mapping: {} });
      });
    }
    EVENTS.splice(0, EVENTS.length, ...events);
    await view.unmount();
    expect(seen).toEqual([
      { label: 'Importing documents', pct: 10 },
      { label: 'b: Saving… (3/4)', pct: 47.5 },
      { label: 'b: Uploading media (1/2)', pct: 92.5 },
      { label: 'c: Uploading media (2/2)', pct: 100 },
    ]);
  });
});
