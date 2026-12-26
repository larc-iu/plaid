import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// What a run sends, as events: a document, a request with none (a
// vocabulary's entries that do not fit beside the first document), a mix, and
// a recording's bytes.
const MB = 1_000_000;
const media = { phase: 'media', total: 2, step: 'Uploading media' };
const EVENTS = [
  { phase: 'ingest', part: 0, parts: 4, doc: null, step: 'Saving…' },
  { phase: 'ingest', part: 2, parts: 4, doc: 'b', step: 'Saving…' },
  { ...media, index: 0, doc: 'b', step: 'Mixing recordings' },
  { ...media, index: 0, doc: 'b', bytes: { loaded: 0, total: 20 * MB } },
  { ...media, index: 0, doc: 'b', bytes: { loaded: 5 * MB, total: 20 * MB } },
  { ...media, index: 1, doc: 'c', bytes: { loaded: 15 * MB, total: 30 * MB } },
  {
    ...media,
    index: 1,
    doc: 'c',
    step: 'Checking recording',
    bytes: { loaded: 30 * MB, total: 30 * MB },
  },
  { phase: 'finish' },
];
const SHOWN = [
  { label: 'Saving…', detail: null, pct: null, busy: true },
  { label: 'b: Saving… (3/4)', detail: null, pct: 50, busy: true },
  { label: 'b: Mixing recordings (1/2)', detail: null, pct: null, busy: true },
  { label: 'b: Uploading media (1/2)', detail: '0 bytes of 20 MB', pct: 0, busy: false },
  { label: 'b: Uploading media (1/2)', detail: '5.0 MB of 20 MB', pct: 12.5, busy: false },
  { label: 'c: Uploading media (2/2)', detail: '15 MB of 30 MB', pct: 75, busy: false },
  { label: 'c: Checking recording (2/2)', detail: null, pct: 100, busy: true },
  { label: 'Finishing import', detail: null, pct: null, busy: true },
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

describe('the bar of a planned import', () => {
  it('fills over the requests, then over the bytes of the recordings, never still at 0', () => {
    const seen = [];
    EVENTS.forEach(plannedImportProgress((p) => seen.push(p)));
    expect(seen).toEqual(SHOWN);
  });

  it('is the same for files imported into a project', async () => {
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
    expect(seen).toEqual(SHOWN);
  });
});
