import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { AutoAnalyzeDialog } from './AutoAnalyzeDialog.jsx';

// Auto-analyze's analysis steps by what each online service declares it
// writes, needs and accepts, through the real service spots: one Segment and
// gloss line unless a service writes only one of the two, a Tag line for each
// service that fills a named field, and each step handed what the one before
// it replied with.

let services = [];
const requestService = vi.fn();
vi.mock('@ui/hooks/useServiceRequest.js', () => ({
  useServiceRequest: () => ({
    availableServices: services,
    isDiscovering: false,
    discoverServices: () => {},
    isProcessing: false,
    requestService,
    cancelRequest: async () => {},
  }),
}));
vi.mock('@ui/components/services/ServiceRunDialog.jsx', () => ({
  ServiceRunDialog: ({ onRun, children }) => (
    <div>
      <button data-run onClick={onRun}>
        Run
      </button>
      {children}
    </div>
  ),
}));
vi.mock('@/utils/feedback', () => ({
  humanizeError: (e) => String(e),
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
}));

const service = (serviceId, extras) => ({
  serviceId,
  serviceName: serviceId,
  description: serviceId,
  online: true,
  extras: { tasks: ['analyze'], parameters: [], ...extras },
});
const fused = service('fused', { writes: ['morphemes', 'glosses'] });
const segmenter = service('segmenter', { writes: ['morphemes'] });
const glosser = service('glosser', { writes: ['glosses'], needs: ['morphemes'] });
const undeclared = service('undeclared', {});
const posTagger = service('pos', {
  tasks: ['tag'],
  writes: ['field'],
  field: { scope: 'Word', name: 'POS' },
});
const typeTagger = service('type', {
  tasks: ['tag'],
  writes: ['field'],
  needs: ['morphemes'],
  field: { scope: 'Morpheme', name: 'Type' },
});

const IDENTIFIERS = {
  documentId: 'd1',
  projectId: 'p1',
  wordTokenLayerId: 'wl',
  morphemeTokenLayerId: 'ml',
  sentenceTokenLayerId: 'sl',
};

const word = (id, morphemes) => ({ id, morphemes });
const unsegmented = [{ tokens: [word('w1', [{ id: 'virtual:w1', virtual: true }])] }];
const segmented = [{ tokens: [word('w1', [{ id: 'm0' }])] }];

const mount = async ({ sentences = unsegmented, morphemes = true } = {}) => {
  const doc = {
    id: 'd1',
    project: { id: 'p1', config: {} },
    vocabularies: {},
    sentences,
    layerInfo: {
      primaryTokenLayer: { id: 'wl' },
      morphemeTokenLayer: {
        id: 'ml',
        config: morphemes ? {} : { igt: { showInAnalyze: false } },
        spanLayers: [],
      },
      sentenceTokenLayer: { id: 'sl' },
    },
    reload: vi.fn(async () => {}),
  };
  const lock = { release: vi.fn(), step: vi.fn(), report: () => {}, onProgress: () => {} };
  const acquireWriteLock = vi.fn(() => lock);
  const view = await renderComponent(
    <DocumentProvider value={{ doc, client: {}, acquireWriteLock, writeLock: null }}>
      <AutoAnalyzeDialog open onOpenChange={() => {}} doc={doc} />
    </DocumentProvider>,
  );
  const line = (label) => view.container.querySelector(`[role="group"][aria-label="${label}"]`);
  const box = (label) => view.container.querySelector(`input[aria-label="${label}"]`);
  const labels = () =>
    [...view.container.querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label'));
  const run = async () => {
    await view.step(() => view.container.querySelector('[data-run]').click());
    await view.step(async () => {});
  };
  const steps = () => acquireWriteLock.mock.calls[0][1].steps;
  const sent = () => requestService.mock.calls.map((c) => [c[2], c[3]]);
  return { view, line, box, labels, run, steps, sent };
};

const choose = (storageId, serviceId) =>
  localStorage.setItem(`plaid_igt_${storageId}_service`, `service:${serviceId}`);
const tick = (stored) =>
  localStorage.setItem('plaid_igt_auto_analyze_steps', JSON.stringify(stored));

beforeEach(() => {
  localStorage.clear();
  requestService.mockReset();
  requestService.mockResolvedValue({});
  tick({ translate: false, link: false });
});

describe('Auto-analyze with only services that segment and gloss together', () => {
  it('has one Segment and gloss line, and sends what it always sent', async () => {
    services = [fused];
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment and gloss']);
    await v.run();
    expect(v.steps()).toEqual(['Segment and gloss']);
    expect(v.sent()).toEqual([['fused', IDENTIFIERS]]);
    await v.view.unmount();
  });

  it('offers a service that declares nothing at no line', async () => {
    services = [undeclared];
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment and gloss']);
    expect(v.box('Segment and gloss').disabled).toBe(true);
    expect(v.line('Segment and gloss').textContent).toContain('No analysis service is online.');
    await v.view.unmount();
  });
});

describe('Auto-analyze with a service that writes only one of morphemes and glosses', () => {
  it('has Segment and Gloss, and hands the morphemes Segment wrote to Gloss', async () => {
    services = [fused, segmenter, glosser];
    choose('segment', 'segmenter');
    choose('analyze', 'glosser');
    requestService.mockImplementation(async (_p, _d, id) =>
      id === 'segmenter' ? { wordsWritten: 1, morphemes: ['m1', 'm2'] } : { wordsWritten: 1 },
    );
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment', 'Gloss']);
    expect(v.box('Segment').checked).toBe(true);
    expect(v.box('Gloss').checked).toBe(true);
    await v.run();
    expect(v.steps()).toEqual(['Segment', 'Gloss']);
    expect(v.sent()).toEqual([
      ['segmenter', IDENTIFIERS],
      ['glosser', { ...IDENTIFIERS, morphemes: ['m1', 'm2'] }],
    ]);
    await v.view.unmount();
  });

  it('holds Segment with a service at Gloss that writes both, which runs alone', async () => {
    services = [fused, segmenter];
    choose('analyze', 'fused');
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment', 'Gloss']);
    expect(v.line('Segment').textContent).toContain('By the same method as Gloss.');
    expect(v.box('Segment').checked).toBe(true);
    await v.run();
    expect(v.steps()).toEqual(['Segment and gloss']);
    expect(v.sent()).toEqual([['fused', IDENTIFIERS]]);
    await v.view.unmount();
  });

  it('unticks Gloss with the Segment it holds', async () => {
    services = [fused, segmenter];
    choose('analyze', 'fused');
    const v = await mount();
    await v.view.step(() => v.box('Segment').click());
    expect(v.box('Gloss').checked).toBe(false);
    expect(v.box('Segment').checked).toBe(false);
    expect(JSON.parse(localStorage.getItem('plaid_igt_auto_analyze_steps'))).toMatchObject({
      segment: false,
      analyze: false,
    });
    await v.view.unmount();
  });

  it('offers a glosser only after Segment or on a document with morphemes', async () => {
    services = [segmenter, glosser];
    choose('analyze', 'glosser');
    tick({ translate: false, link: false, segment: false });
    let v = await mount();
    expect(v.box('Gloss').disabled).toBe(true);
    expect(v.box('Gloss').checked).toBe(false);
    expect(v.line('Gloss').textContent).toContain('Works only on segmented words. Tick Segment.');
    await v.view.unmount();

    v = await mount({ sentences: segmented });
    expect(v.box('Gloss').checked).toBe(true);
    await v.run();
    // Nothing was handed on: it glosses what the document has.
    expect(v.sent()).toEqual([['glosser', IDENTIFIERS]]);
    await v.view.unmount();
  });

  it('shows Segment with nothing online for it when only a glosser splits the line', async () => {
    services = [fused, glosser];
    choose('analyze', 'fused');
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment', 'Gloss']);
    expect(v.line('Segment').textContent).toContain('By the same method as Gloss.');
    await v.view.unmount();
  });
});

describe('Auto-analyze with a service that fills a named field', () => {
  it('adds Tag <field> after Segment and gloss and runs it last', async () => {
    const { notifySuccess } = await import('@/utils/feedback');
    services = [posTagger, fused];
    requestService.mockImplementation(async (_p, _d, id) =>
      id === 'pos' ? { valuesWritten: 3 } : { wordsWritten: 2 },
    );
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment and gloss', 'Tag POS']);
    await v.run();
    expect(v.steps()).toEqual(['Segment and gloss', 'Tag POS']);
    expect(v.sent()).toEqual([
      ['fused', IDENTIFIERS],
      ['pos', IDENTIFIERS],
    ]);
    expect(notifySuccess).toHaveBeenCalledWith(
      'Proposed analyses for 2 words, filled 3 empty POS values.',
      'Auto-analyze',
    );
    await v.view.unmount();
  });

  it('runs a morpheme tagger only after a step that segments or on morphemes', async () => {
    services = [fused, typeTagger];
    tick({ translate: false, link: false, analyze: false });
    let v = await mount();
    expect(v.box('Tag Type').disabled).toBe(true);
    expect(v.line('Tag Type').textContent).toContain(
      'Works only on segmented words. Tick Segment and gloss.',
    );
    await v.view.unmount();

    v = await mount({ sentences: segmented });
    expect(v.box('Tag Type').checked).toBe(true);
    await v.run();
    expect(v.sent()).toEqual([['type', IDENTIFIERS]]);
    await v.view.unmount();
  });

  it('hands a tagger the morphemes a step before it replied with', async () => {
    services = [segmenter, glosser, typeTagger];
    choose('segment', 'segmenter');
    choose('analyze', 'glosser');
    requestService.mockImplementation(async (_p, _d, id) =>
      id === 'segmenter' ? { morphemes: ['m1'] } : {},
    );
    const v = await mount();
    await v.run();
    expect(v.sent().map(([id]) => id)).toEqual(['segmenter', 'glosser', 'type']);
    expect(v.sent()[2][1]).toEqual({ ...IDENTIFIERS, morphemes: ['m1'] });
    await v.view.unmount();
  });

  it('draws no Tag line for a morpheme field with morphemes off', async () => {
    services = [posTagger, typeTagger];
    const v = await mount({ morphemes: false });
    expect(v.labels()).toEqual(['Translate', 'Tag POS']);
    await v.view.unmount();
  });
});
