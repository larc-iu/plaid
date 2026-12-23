import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { AutoAnalyzeDialog } from './AutoAnalyzeDialog.jsx';

// Auto-analyze's analysis steps by what each online service declares it
// writes, needs and accepts, through the real service spots: one Segment and
// gloss line unless a service writes only one of the two, a Tag line for each
// service that fills a field the project has, and no step handed anything:
// each reads what the steps before it wrote to the document.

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
const virtual = (id) => word(id, [{ id: `virtual:${id}`, virtual: true }]);
const unsegmented = [{ tokens: [virtual('w1')] }];
const segmented = [{ tokens: [word('w1', [{ id: 'm0' }])] }];
// A person segmented one of the two words, and glossed nothing.
const halfSegmented = [{ tokens: [word('w1', [{ id: 'm0' }, { id: 'm1' }]), virtual('w2')] }];

// The project's fields: {scope: [[name, id]]}.
const FIELDS = { Word: [['POS', 'l-pos']], Morpheme: [['Type', 'l-type']] };
const projectWith = (fields) => {
  const role = (r) => ({ plaid: { role: r } });
  const spans = (scope) =>
    (fields[scope] || []).map(([name, id]) => ({ id, name, config: { igt: { scope } } }));
  return {
    id: 'p1',
    config: {},
    textLayers: [
      {
        id: 'tl',
        config: role('baseline'),
        tokenLayers: [
          { id: 'sl', config: role('sentence'), spanLayers: spans('Sentence') },
          { id: 'wl', config: role('word'), spanLayers: spans('Word') },
          { id: 'ml', config: role('morpheme'), spanLayers: spans('Morpheme') },
        ],
      },
    ],
  };
};

const mount = async ({ sentences = unsegmented, morphemes = true, fields = FIELDS } = {}) => {
  let cancel = null;
  const doc = {
    id: 'd1',
    project: projectWith(fields),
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
  const acquireWriteLock = vi.fn((_label, opts) => {
    cancel = opts.onCancel;
    return lock;
  });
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
  return { view, doc, line, box, labels, run, steps, sent, stop: () => cancel() };
};

const choose = (storageId, serviceId) =>
  localStorage.setItem(`plaid_igt_${storageId}_service`, `service:${serviceId}`);
const tick = (stored) =>
  localStorage.setItem('plaid_igt_auto_analyze_steps', JSON.stringify(stored));

beforeEach(() => {
  vi.clearAllMocks();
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
  it('has Segment and Gloss, and hands Gloss nothing', async () => {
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
      ['glosser', IDENTIFIERS],
    ]);
    await v.view.unmount();
  });

  it('runs Gloss over the whole document where a person segmented some words', async () => {
    services = [segmenter, glosser];
    choose('segment', 'segmenter');
    choose('analyze', 'glosser');
    requestService.mockImplementation(async (_p, _d, id) =>
      id === 'segmenter' ? { wordsWritten: 1, morphemes: ['m9'] } : { wordsWritten: 2 },
    );
    const v = await mount({ sentences: halfSegmented });
    expect(v.box('Segment').checked).toBe(true);
    expect(v.box('Gloss').checked).toBe(true);
    await v.run();
    // Gloss is sent what it would be sent alone, and reads every morpheme,
    // the person's unglossed ones too, from the document read after Segment.
    expect(v.sent()).toEqual([
      ['segmenter', IDENTIFIERS],
      ['glosser', IDENTIFIERS],
    ]);
    expect(v.doc.reload).toHaveBeenCalledTimes(2);
    await v.view.unmount();
  });

  it('still glosses with both ticked where every word is segmented', async () => {
    services = [segmenter, glosser];
    choose('segment', 'segmenter');
    choose('analyze', 'glosser');
    const v = await mount({ sentences: segmented });
    expect(v.box('Gloss').checked).toBe(true);
    await v.run();
    expect(v.sent()).toEqual([
      ['segmenter', IDENTIFIERS],
      ['glosser', IDENTIFIERS],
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

  it('unticks the Segment it holds with Gloss, and runs neither', async () => {
    services = [fused, segmenter];
    choose('analyze', 'fused');
    choose('segment', 'segmenter');
    const v = await mount();
    await v.view.step(() => v.box('Gloss').click());
    expect(v.box('Gloss').checked).toBe(false);
    expect(v.box('Segment').checked).toBe(false);
    await v.run();
    expect(v.sent()).toEqual([]);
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

  it('names no step to tick when nothing is online to segment', async () => {
    services = [fused, glosser, typeTagger];
    choose('analyze', 'glosser');
    let v = await mount();
    expect(v.box('Segment').disabled).toBe(true);
    expect(v.line('Gloss').textContent).toContain('Works only on segmented words.');
    expect(v.line('Gloss').textContent).not.toContain('Tick');
    await v.view.unmount();

    choose('analyze', 'fused');
    tick({ translate: false, link: false, analyze: false });
    v = await mount();
    expect(v.box('Tag Type').disabled).toBe(true);
    expect(v.line('Tag Type').textContent).toContain('Works only on segmented words.');
    expect(v.line('Tag Type').textContent).not.toContain('Tick');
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

  it('hands a tagger nothing a step before it replied with', async () => {
    services = [segmenter, glosser, typeTagger];
    choose('segment', 'segmenter');
    choose('analyze', 'glosser');
    requestService.mockImplementation(async (_p, _d, id) =>
      id === 'segmenter' ? { morphemes: ['m1'] } : {},
    );
    const v = await mount();
    await v.run();
    expect(v.sent().map(([id]) => id)).toEqual(['segmenter', 'glosser', 'type']);
    expect(v.sent()[2][1]).toEqual(IDENTIFIERS);
    await v.view.unmount();
  });

  it('with morphemes off, counts on no step that segments for a word tagger that needs morphemes', async () => {
    const wordNeeds = service('wn', {
      tasks: ['tag'],
      writes: ['field'],
      needs: ['morphemes'],
      field: { scope: 'Word', name: 'POS' },
    });
    services = [fused, wordNeeds];
    let v = await mount({ morphemes: false });
    expect(v.labels()).toEqual(['Translate', 'Tag POS']);
    expect(v.box('Tag POS').disabled).toBe(true);
    expect(v.box('Tag POS').checked).toBe(false);
    expect(v.line('Tag POS').textContent).toContain('Works only on segmented words.');
    expect(v.line('Tag POS').textContent).not.toContain('Tick');
    await v.view.unmount();

    services = [wordNeeds];
    v = await mount({ morphemes: false });
    expect(v.line('Tag POS').textContent).not.toContain('Tick');
    await v.view.unmount();
  });

  it('draws no Tag line for a morpheme field with morphemes off', async () => {
    services = [posTagger, typeTagger];
    const v = await mount({ morphemes: false });
    expect(v.labels()).toEqual(['Translate', 'Tag POS']);
    await v.view.unmount();
  });
});

describe('a Tag line and the project’s fields', () => {
  const tagger = (id, field) =>
    service(id, { tasks: ['tag'], writes: ['field'], field: { scope: 'Word', ...field } });

  it('matches by layer id alone when the service gives one, and shows the project’s name', async () => {
    services = [tagger('by-id', { name: 'Part of speech', id: 'l-pos' })];
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment and gloss', 'Tag POS']);
    await v.view.unmount();
  });

  it('draws no line for an id the project has no layer of, whatever the name', async () => {
    services = [tagger('gone', { name: 'POS', id: 'l-elsewhere' })];
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment and gloss']);
    await v.view.unmount();
  });

  it('matches by scope and exact name without an id', async () => {
    services = [tagger('by-name', { name: 'POS' }), tagger('other-case', { name: 'pos' })];
    const v = await mount();
    expect(v.labels()).toEqual(['Translate', 'Segment and gloss', 'Tag POS']);
    expect(v.box('Tag POS')).not.toBeNull();
    await v.view.unmount();
  });

  it('adds the level to two Tag lines whose fields share a name, and to what they say', async () => {
    const { notifySuccess } = await import('@/utils/feedback');
    services = [
      tagger('w-pos', { name: 'POS', id: 'l-pos' }),
      service('m-pos', {
        tasks: ['tag'],
        writes: ['field'],
        field: { scope: 'Morpheme', name: 'POS', id: 'l-mpos' },
      }),
    ];
    requestService.mockImplementation(async (_p, _d, id) => ({
      valuesWritten: id === 'w-pos' ? 2 : 3,
    }));
    const v = await mount({
      sentences: segmented,
      fields: { Word: [['POS', 'l-pos']], Morpheme: [['POS', 'l-mpos']] },
    });
    expect(v.labels().filter((l) => l.startsWith('Tag '))).toEqual([
      'Tag POS (words)',
      'Tag POS (morphemes)',
    ]);
    const help = async (label) => {
      await v.view.step(() =>
        v.line(label).querySelector('button[aria-label="About this step"]').click(),
      );
      return document.body.textContent;
    };
    expect(await help('Tag POS (words)')).toContain('Fills empty POS values on words.');
    expect(await help('Tag POS (morphemes)')).toContain('Fills empty POS values on morphemes.');
    await v.view.step(() => v.box('Segment and gloss').click());
    await v.run();
    expect(v.steps()).toEqual(['Tag POS (words)', 'Tag POS (morphemes)']);
    expect(notifySuccess).toHaveBeenCalledWith(
      'Filled 2 empty POS values on words, filled 3 empty POS values on morphemes.',
      'Auto-analyze',
    );
    await v.view.unmount();
  });

  it('draws no line when two fields of the scope share the name and no id is given', async () => {
    services = [tagger('twice', { name: 'POS' })];
    const v = await mount({
      fields: {
        Word: [
          ['POS', 'l-a'],
          ['POS', 'l-b'],
        ],
      },
    });
    expect(v.labels()).toEqual(['Translate', 'Segment and gloss']);
    await v.view.unmount();
  });
});

describe('Auto-analyze as before', () => {
  it('sends a service’s parameters first, in the order it declares them, then the identifiers', async () => {
    services = [
      service('fused-params', {
        writes: ['morphemes', 'glosses'],
        parameters: [
          { key: 'language', label: 'Language', type: 'string', default: 'Lezgian' },
          { key: 'examples', label: 'Examples', type: 'number', default: 8, min: 0 },
          { key: 'overwrite', label: 'Overwrite', type: 'boolean', default: false },
        ],
      }),
    ];
    const v = await mount();
    await v.run();
    const [[id, data]] = v.sent();
    expect(id).toBe('fused-params');
    expect(Object.entries(data)).toEqual([
      ['language', 'Lezgian'],
      ['examples', 8],
      ['overwrite', false],
      ...Object.entries(IDENTIFIERS),
    ]);
    await v.view.unmount();
  });

  // H-SERVICES-6: the message named a switch the dialog does not show.
  it('names the switch that replaces what was left alone as the dialog labels it', async () => {
    const { notifyWarning } = await import('@/utils/feedback');
    requestService.mockResolvedValue({ wordsWritten: 0, skipped: { protected: 3 } });
    const left = 'Left 3 words with a person’s morphemes or morpheme glosses alone';
    const overwrite = { key: 'overwrite', label: 'Any words', type: 'boolean', default: false };
    const writes = ['morphemes', 'glosses'];
    for (const [parameters, said] of [
      [
        [overwrite],
        `${left} (“Replace analyses a person made, verified or copied” replaces them).`,
      ],
      [[], `${left}.`],
    ]) {
      services = [service('s', { writes, parameters })];
      const v = await mount();
      await v.run();
      expect(notifyWarning).toHaveBeenLastCalledWith(said, 'Auto-analyze');
      await v.view.unmount();
    }
  });

  // The counts are said once, at the end, so a step that wrote nothing is not
  // congratulated first. Until a step has written, a stop says whether the
  // document changed.
  it('leaves each step’s success to the closing message, and names the run to a step before any wrote', async () => {
    const { notifySuccess } = await import('@/utils/feedback');
    services = [fused, posTagger];
    requestService.mockResolvedValue({ wordsWritten: 1, valuesWritten: 1 });
    const v = await mount();
    await v.run();
    const options = requestService.mock.calls.map((c) => c[4]);
    expect(options.map((o) => o.successMessage)).toEqual([null, null]);
    expect(options.map((o) => o.runName)).toEqual(['Auto-analyze', undefined]);
    expect(notifySuccess).toHaveBeenCalledTimes(1);
    await v.view.unmount();
  });

  it('says it stopped partway when Stop comes while the last step’s results are read', async () => {
    const { notifyInfo, notifySuccess, notifyWarning } = await import('@/utils/feedback');
    services = [fused];
    requestService.mockResolvedValue({ wordsWritten: 1 });
    const v = await mount();
    v.doc.reload.mockImplementation(async () => {
      await v.stop();
    });
    await v.run();
    expect(notifyInfo).toHaveBeenCalledWith(
      'Stopped partway. Earlier results are in the document.',
      'Auto-analyze',
    );
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(notifyWarning).not.toHaveBeenCalled();
    await v.view.unmount();
  });
});

describe('a tagger trained on the project', () => {
  // The extras plaid-models declares for a trained tagger's channel
  // (channels.channel_spec, plaid-models/tests/test_tag.py), as the client
  // reads them.
  const trained = (layerId, field, extra = {}) =>
    service(`trained-${layerId}`, {
      tasks: ['tag'],
      writes: ['field'],
      field: { ...field, id: layerId },
      parameters: [],
      summary: '**CRF tagger**, trained on this project’s values.',
      version: '1',
      ...extra,
    });

  it('draws a Tag line for its own layer by id, and sends the identifiers alone', async () => {
    services = [
      trained('l-pos2', { scope: 'Word', name: 'POS' }),
      trained('l-type', { scope: 'Morpheme', name: 'Type' }, { needs: ['morphemes'] }),
    ];
    requestService.mockResolvedValue({ valuesWritten: 1, sentencesFailed: [] });
    // Two word fields named POS: only the id says which one.
    const v = await mount({
      sentences: segmented,
      fields: {
        Word: [
          ['POS', 'l-pos'],
          ['POS', 'l-pos2'],
        ],
        Morpheme: [['Type', 'l-type']],
      },
    });
    expect(v.labels().filter((l) => l.startsWith('Tag '))).toEqual(['Tag POS', 'Tag Type']);
    await v.run();
    expect(v.sent().filter(([id]) => id.startsWith('trained-'))).toEqual([
      ['trained-l-pos2', IDENTIFIERS],
      ['trained-l-type', IDENTIFIERS],
    ]);
    await v.view.unmount();
  });
});
