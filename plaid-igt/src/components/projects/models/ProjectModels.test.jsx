import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { renderComponent, all, texts, byText } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider';

vi.mock('@ui/lib/notify.js', async (original) => ({
  ...(await original()),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifySuccess: vi.fn(),
}));

const { ProjectModels } = await import('./ProjectModels.jsx');
const { notifyError, notifyInfo, notifySuccess } = await import('@ui/lib/notify.js');
const { dateTime } = await import('@ui/lib/formatTime.js');

// The Models tab, version 2: a tab per task and Documents, a block per unit
// with Train now, its trainings with Use this model, a training's page with
// its scores, recipe and held-out report, and the Documents table with each
// document's side.

const ON = { trainedModels: { fields: { g1: true, g2: true, tr: true } } };
const MODEL = {
  runId: 'r3',
  serviceId: 'trained-g1',
  plugin: 'cwomp',
  trainedAt: '2026-12-13T03:12:09Z',
  trainSentences: 403,
  heldOutSentences: 21,
  wordAccuracy: 0.8125,
  heldOutWords: 96,
  heldOutCorrectWords: 78,
  split: 'document',
};
const HISTORY = [
  {
    runId: 'r3',
    startedAt: '2026-12-13T03:00:00Z',
    finishedAt: '2026-12-13T03:12:09Z',
    trigger: 'grew',
    outcome: 'promoted',
    outcomeReason: 'better',
    trainSentences: 403,
    heldOutSentences: 21,
    heldOutWords: 96,
    heldOutCorrectWords: 78,
    segmentationCorrectWords: 85,
    glossCorrectAmongSegmentedWords: 78,
    glossMer: 0.2,
    segmentationF1: 0.913,
    incumbent: {
      runId: 'r2',
      heldOutWords: 96,
      heldOutCorrectWords: 70,
      segmentationCorrectWords: 80,
    },
    inUse: true,
    canUse: false,
    report: true,
    recipe: true,
  },
  {
    runId: 'r2',
    startedAt: '2026-12-06T03:00:00Z',
    finishedAt: '2026-12-06T03:10:00Z',
    trigger: 'held-out-changed',
    outcome: 'promoted',
    outcomeReason: 'better',
    asked: true,
    askedByName: 'Ana Ruiz',
    trainSentences: 338,
    heldOutSentences: 18,
    heldOutWords: 90,
    heldOutCorrectWords: 69,
    inUse: false,
    canUse: true,
    report: true,
    recipe: false,
  },
  {
    runId: 'r1',
    startedAt: '2026-11-29T03:00:00Z',
    finishedAt: null,
    trigger: null,
    outcome: 'failed',
    inUse: false,
    canUse: false,
    report: false,
    recipe: false,
  },
];
const unit = (extra = {}) => ({
  task: 'gloss',
  layerId: 'g1',
  state: 'ready',
  eligibleSentences: 319,
  minimumSentences: 10,
  nextTrainingSentences: 403,
  model: MODEL,
  history: HISTORY,
  ...extra,
});
// A translation unit, the eighth revision's shape: a list of scores in
// place of the gloss counts.
const TR_SCORES = [
  { key: 'chrf', value: 41.37 },
  { key: 'bleu', value: 17.02 },
];
const TR_HISTORY = [
  {
    runId: 't2',
    plugin: 'nllb',
    startedAt: '2026-12-13T04:00:00Z',
    finishedAt: '2026-12-13T04:40:00Z',
    trigger: 'grew',
    outcome: 'promoted',
    outcomeReason: 'better',
    eligibleSentences: 64,
    split: 'document',
    trainSentences: 58,
    heldOutSentences: 6,
    scores: [...TR_SCORES, { key: 'ter', value: 55.5 }],
    incumbent: { runId: 't1', scores: [{ key: 'chrf', value: 30.04 }] },
    inUse: true,
    canUse: false,
    report: true,
    recipe: true,
  },
  {
    runId: 't1',
    plugin: 'nllb',
    startedAt: '2026-12-06T04:00:00Z',
    finishedAt: '2026-12-06T04:30:00Z',
    trigger: 'no-model',
    outcome: 'promoted',
    outcomeReason: 'first-model',
    eligibleSentences: 40,
    split: 'document',
    trainSentences: 36,
    heldOutSentences: 4,
    scores: [{ key: 'chrf', value: 30.04 }],
    inUse: false,
    canUse: true,
    report: true,
    recipe: false,
  },
];
const trUnit = (extra = {}) => ({
  task: 'translation',
  layerId: 'tr',
  state: 'ready',
  mainScore: 'chrf',
  language: 'en',
  eligibleSentences: 64,
  minimumSentences: 10,
  nextTrainingSentences: 77,
  about: { name: 'NLLB', description: 'Translates between 200 languages.' },
  model: {
    runId: 't2',
    serviceId: 'trained-tr',
    plugin: 'nllb',
    trainedAt: '2026-12-13T04:40:00Z',
    trainSentences: 58,
    heldOutSentences: 6,
    split: 'document',
    scores: TR_SCORES,
    language: 'en',
  },
  history: TR_HISTORY,
  ...extra,
});
const status = (units, extra = {}) => ({
  version: 2,
  checkedAt: '2026-12-13T03:30:00Z',
  serviceId: 'trained-models',
  split: { unit: 'document', heldOutDocuments: ['d2'] },
  units,
  ...extra,
});
const project = (st, igt = ON, { language = 'en' } = {}) => ({
  id: 'p1',
  name: 'P',
  config: { igt: { trainedModelsStatus: st, ...igt } },
  textLayers: [
    {
      id: 'tl',
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [
        {
          id: 's',
          config: { plaid: { role: 'sentence' } },
          spanLayers: [
            {
              id: 'tr',
              name: 'Free translation',
              config: {
                igt: {
                  scope: 'Sentence',
                  sentenceRole: 'translation',
                  ...(language ? { language } : {}),
                },
              },
            },
          ],
        },
        {
          id: 'm',
          config: { plaid: { role: 'morpheme' } },
          spanLayers: [
            { id: 'g1', name: 'Gloss', config: { igt: { scope: 'Morpheme' } } },
            { id: 'g2', name: 'Stem gloss', config: { igt: { scope: 'Morpheme' } } },
          ],
        },
        {
          id: 'al',
          name: 'Alignment',
          config: { plaid: { role: 'time-alignment' } },
          spanLayers: [],
        },
      ],
    },
  ],
});
const DOCS = [
  { id: 'd1', name: 'Frog story' },
  { id: 'd2', name: 'Pear story' },
  { id: 'd3', name: 'New story' },
];

// A client whose control service answers `answer(data)`, or is not running.
const fakeClient = ({ live = true, answer = () => ({}) } = {}) => ({
  messages: {
    discoverServices: vi.fn(async () => (live ? [{ serviceId: 'trained-models' }] : [])),
    requestService: vi.fn(async (_p, _s, data) => answer(data)),
  },
  projects: { setConfig: vi.fn(async () => {}) },
});

const mount = (
  p,
  {
    path = '/projects/p1?tab=models&models=gloss',
    canManage = true,
    isAdmin = false,
    client,
    update,
    extra,
  } = {},
) =>
  renderComponent(
    <ConfirmProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/projects/:projectId"
            element={
              <>
                <ProjectModels
                  project={p}
                  projectId="p1"
                  client={client ?? fakeClient()}
                  documents={DOCS}
                  canManage={canManage}
                  isAdmin={isAdmin}
                  onProjectUpdate={update}
                />
                {extra}
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </ConfirmProvider>,
  );
// Lets discovery and a request answer.
const settle = (v) => v.step(async () => new Promise((r) => setTimeout(r, 0)));
const block = (root, id = 'g1') => root.querySelector(`[data-unit-id="${id}"]`);
const lines = (el) => texts(el, 'p');
const button = (root, name) => all(root, 'button').find((b) => b.textContent === name) ?? null;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe('without a model server', () => {
  const VIEWS = [
    '/projects/p1?tab=models',
    '/projects/p1?tab=models&models=gloss',
    '/projects/p1?tab=models&training=r2',
    '/projects/p1?tab=models&training=gone',
  ];

  it('shows only that the server is not running, on every view and the training pages', async () => {
    for (const path of VIEWS) {
      const client = fakeClient({ live: false });
      const v = await mount(project(status({ g1: unit(), g2: unit({ layerId: 'g2' }) })), {
        path,
        client,
      });
      await settle(v);
      const empty = v.container.querySelector('[data-testid="empty-state"]');
      expect(texts(empty, 'p')).toEqual([
        'The model server is not running.',
        'Ask an administrator to start it.',
      ]);
      expect(texts(v.container, 'h2')).toEqual(['Models']);
      expect(all(v.container, '[role="tab"]')).toEqual([]);
      expect(all(v.container, 'button, [role="switch"], table, a')).toEqual([]);
      expect(v.container.querySelector('[data-unit-id]')).toBe(null);
      expect(client.messages.requestService).not.toHaveBeenCalled();
    }
  });

  it('shows the same where no field is switched on', async () => {
    const v = await mount(project(status({ g1: unit({ model: null, history: [] }) }), {}), {
      client: fakeClient({ live: false }),
    });
    await settle(v);
    expect(v.container.querySelector('[data-testid="empty-state"]')).not.toBe(null);
    expect(v.container.querySelector('[role="switch"]')).toBe(null);
  });

  it('says the read failed, not that the server is down, when discovery fails, and Retry reads again', async () => {
    const client = fakeClient();
    client.messages.discoverServices.mockRejectedValueOnce(new Error('HTTP 502'));
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    expect(v.container.querySelector('[data-testid="empty-state"]')).toBe(null);
    expect(v.container.querySelector('[role="alert"]').textContent).toContain(
      'Failed to load the models',
    );
    await v.step(async () => button(v.container, 'Retry').click());
    await settle(v);
    expect(client.messages.discoverServices).toHaveBeenCalledTimes(2);
    expect(v.container.querySelector('[role="alert"]')).toBe(null);
    expect(block(v.container)).not.toBe(null);
  });

  it('keeps what it knew when a later discovery fails', async () => {
    const client = fakeClient({ live: false });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    client.messages.discoverServices.mockRejectedValueOnce(new Error('HTTP 502'));
    await v.step(async () => document.dispatchEvent(new Event('visibilitychange')));
    await settle(v);
    expect(client.messages.discoverServices).toHaveBeenCalledTimes(2);
    expect(v.container.querySelector('[data-testid="empty-state"]')).not.toBe(null);
    expect(v.container.querySelector('[role="alert"]')).toBe(null);
  });

  it('shows Loading until discovery answers, and neither state before', async () => {
    let answer;
    const client = fakeClient();
    client.messages.discoverServices = vi.fn(() => new Promise((r) => (answer = r)));
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    expect(lines(v.container)).toEqual(['Loading…']);
    expect(v.container.querySelector('[data-testid="empty-state"]')).toBe(null);
    expect(v.container.querySelector('[data-unit-id]')).toBe(null);
    await v.step(async () => answer([{ serviceId: 'trained-models' }]));
    await settle(v);
    expect(block(v.container)).not.toBe(null);
  });

  it('shows the content once a server starts, asked again now and then and when the page is in view', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const client = fakeClient({ live: false });
      const v = await mount(project(status({ g1: unit() })), { client });
      await settle(v);
      expect(v.container.querySelector('[data-testid="empty-state"]')).not.toBe(null);
      expect(client.messages.discoverServices).toHaveBeenCalledTimes(1);
      await v.step(async () => vi.advanceTimersByTime(15000));
      await settle(v);
      expect(client.messages.discoverServices).toHaveBeenCalledTimes(2);
      client.messages.discoverServices.mockResolvedValue([{ serviceId: 'trained-models' }]);
      await v.step(async () => document.dispatchEvent(new Event('visibilitychange')));
      await settle(v);
      expect(client.messages.discoverServices).toHaveBeenCalledTimes(3);
      expect(v.container.querySelector('[data-testid="empty-state"]')).toBe(null);
      expect(button(block(v.container), 'Train now').disabled).toBe(false);
      // Running, it is not asked on a timer.
      await v.step(async () => vi.advanceTimersByTime(60000));
      expect(client.messages.discoverServices).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says what each role does about it', async () => {
    const hint = async (opts) => {
      const v = await mount(project(status({ g1: unit() })), {
        client: fakeClient({ live: false }),
        ...opts,
      });
      await settle(v);
      return texts(v.container.querySelector('[data-testid="empty-state"]'), 'p')[1];
    };
    expect(await hint({ canManage: true, isAdmin: true })).toBe('Start it as the manual says.');
    expect(await hint({ canManage: true })).toBe('Ask an administrator to start it.');
    expect(await hint({ canManage: false })).toBe(
      'Ask an administrator or a maintainer of this project.',
    );
  });

  it('shows the not-running state when a request finds the server gone, with no toast', async () => {
    const client = fakeClient({
      answer: (data) => {
        if (data.action === 'trainings') return { trainings: [] };
        throw Object.assign(new Error('gone'), { notLive: true });
      },
    });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    await v.step(async () => button(block(v.container), 'Train now').click());
    await settle(v);
    expect(notifyInfo).not.toHaveBeenCalled();
    expect(v.container.querySelector('[data-testid="empty-state"]')).not.toBe(null);
    expect(v.container.querySelector('[data-unit-id]')).toBe(null);
  });
});

describe('an open page', () => {
  // The project page as it holds the project: each read gives `next()`.
  const Holder = ({ first, next, client, onRead }) => {
    const [p, setP] = useState(first);
    return (
      <ProjectModels
        project={p}
        projectId="p1"
        client={client}
        documents={DOCS}
        canManage
        onProjectUpdate={async () => {
          onRead?.();
          const fresh = next();
          setP(fresh);
          return fresh;
        }}
      />
    );
  };
  const hold = (props, path = '/projects/p1?tab=models&models=gloss') =>
    renderComponent(
      <ConfirmProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/projects/:projectId" element={<Holder {...props} />} />
          </Routes>
        </MemoryRouter>
      </ConfirmProvider>,
    );
  const switchOf = (root, id) => root.querySelector(`[data-field="${id}"] [role="switch"]`);
  const onOff = (on) => project(status({ g1: unit() }), { trainedModels: { fields: { g1: on } } });

  it('redraws a switch another maintainer turned off, within 30 seconds, with nothing training', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const v = await hold({
        first: onOff(true),
        next: () => onOff(false),
        client: fakeClient({ answer: () => ({ trainings: [] }) }),
      });
      await settle(v);
      expect(switchOf(v.container, 'g1').getAttribute('aria-checked')).toBe('true');
      await v.step(async () => vi.advanceTimersByTime(30000));
      await settle(v);
      expect(switchOf(v.container, 'g1').getAttribute('aria-checked')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays on the view it opened on when a later status puts another task first', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const v = await hold(
        {
          first: project(status({ g1: unit() })),
          next: () => project(status({ g1: unit(), tr: trUnit() })),
          client: fakeClient({ answer: () => ({ trainings: [] }) }),
        },
        '/projects/p1?tab=models',
      );
      await settle(v);
      expect(v.container.querySelector('[data-view]').getAttribute('data-view')).toBe('gloss');
      await v.step(async () => vi.advanceTimersByTime(30000));
      await settle(v);
      expect(texts(v.container, '[role="tab"]')).toContain('Translation');
      expect(v.container.querySelector('[data-view]').getAttribute('data-view')).toBe('gloss');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the project again when the page comes back into view', async () => {
    const onRead = vi.fn();
    const v = await hold({
      first: onOff(true),
      next: () => onOff(false),
      client: fakeClient({ answer: () => ({ trainings: [] }) }),
      onRead,
    });
    await settle(v);
    expect(onRead).not.toHaveBeenCalled();
    await v.step(async () => document.dispatchEvent(new Event('visibilitychange')));
    await settle(v);
    expect(onRead).toHaveBeenCalledTimes(1);
    expect(switchOf(v.container, 'g1').getAttribute('aria-checked')).toBe('false');
  });

  it('redraws from the project as it reads now when the server comes back', async () => {
    const client = fakeClient({ live: false, answer: () => ({ trainings: [] }) });
    const v = await hold({ first: onOff(false), next: () => onOff(true), client });
    await settle(v);
    expect(v.container.querySelector('[data-testid="empty-state"]')).not.toBe(null);
    client.messages.discoverServices.mockResolvedValue([{ serviceId: 'trained-models' }]);
    await v.step(async () => document.dispatchEvent(new Event('visibilitychange')));
    await settle(v);
    await settle(v);
    expect(switchOf(v.container, 'g1').getAttribute('aria-checked')).toBe('true');
  });

  it("opens a notice's training that the project as read does not know, after reading it again", async () => {
    const entry = { ...HISTORY[0], runId: 'r9', finishedAt: '2026-12-14T03:12:09Z' };
    const fresh = project(status({ g1: unit({ history: [entry, ...HISTORY] }) }));
    const v = await hold(
      {
        first: project(status({ g1: unit() })),
        next: () => fresh,
        client: fakeClient({ answer: () => ({ trainings: [] }) }),
      },
      '/projects/p1?tab=models&training=r9',
    );
    await settle(v);
    await settle(v);
    expect(texts(v.container, 'h3')).toEqual([`Training of ${dateTime('2026-12-14T03:12:09Z')}`]);
    expect(v.container.querySelector('[data-testid="training-facts"]')).not.toBe(null);
  });
});

describe('the task tabs', () => {
  it('has Documents, then one tab per known task, as links', async () => {
    const v = await mount(project(status({ g1: unit(), x: { task: 'asr', state: 'ready' } })));
    expect(
      all(v.container, '[role="tab"]').map((t) => [t.textContent, t.getAttribute('href')]),
    ).toEqual([
      ['Documents', '/projects/p1?tab=models&models=documents'],
      ['Word analysis', '/projects/p1?tab=models&models=gloss'],
    ]);
  });

  it('opens on the first task, and on it for a view it does not know', async () => {
    const v = await mount(project(status({ g1: unit() })), { path: '/projects/p1?tab=models' });
    expect(v.container.querySelector('[data-view]').getAttribute('data-view')).toBe('gloss');
    const w = await mount(project(status({ g1: unit() })), {
      path: '/projects/p1?tab=models&models=general',
    });
    expect(w.container.querySelector('[data-view]').getAttribute('data-view')).toBe('gloss');
  });

  it('shows one block per gloss field the project still has, in the project order', async () => {
    const v = await mount(
      project(status({ g2: unit({ layerId: 'g2' }), gone: unit({ layerId: 'x' }), g1: unit() })),
    );
    expect(texts(v.container, 'h3')).toEqual(['Gloss', 'Stem gloss']);
  });
});

describe('before any training', () => {
  // A project no training pass has reached: no status, its gloss fields
  // known by their Lexicon field, and the control service known by its
  // answering host.
  const fresh = (igt = {}) => {
    const p = project(undefined, igt);
    p.config = { igt };
    for (const sl of p.textLayers[0].tokenLayers[1].spanLayers)
      sl.config.igt.lexiconField = 'gloss';
    return p;
  };
  const control = (live = true) => ({
    ...fakeClient(),
    messages: {
      discoverServices: vi.fn(async () =>
        live ? [{ serviceId: 'trained-models', online: true, extras: { host: 1 } }] : [],
      ),
      requestService: vi.fn(async () => ({ started: true })),
    },
  });

  it("shows each gloss field's card, off or on, and Train now asks the service that answers host", async () => {
    const client = control();
    const v = await mount(fresh({ trainedModels: { fields: { g1: true } } }), { client });
    await settle(v);
    expect(all(v.container, '[role="tab"]').map((t) => t.textContent)).toEqual([
      'Documents',
      'Word analysis',
    ]);
    expect(lines(block(v.container, 'g1'))).toEqual(['No model has been trained for this field.']);
    // Off, with no model: being off says all there is.
    expect(lines(block(v.container, 'g2'))).toEqual(['Training is off for this field.']);
    await v.step(async () => button(block(v.container, 'g1'), 'Train now').click());
    await settle(v);
    expect(client.messages.requestService).toHaveBeenCalledWith(
      'p1',
      'trained-models',
      { action: 'train', unitId: 'g1' },
      30000,
      undefined,
      undefined,
      { noOperation: true },
    );
  });

  it('shows a reader the cards with no switch and no Train now', async () => {
    const v = await mount(fresh({ trainedModels: { fields: { g1: true } } }), {
      client: control(),
      canManage: false,
    });
    await settle(v);
    expect(texts(v.container, 'h3')).toEqual(['Gloss', 'Stem gloss']);
    expect(v.container.querySelector('[role="switch"]')).toBe(null);
    expect(button(v.container, 'Train now')).toBe(null);
  });

  it('says the model server is not running where none runs', async () => {
    const v = await mount(fresh(), { client: control(false) });
    await settle(v);
    expect(v.container.querySelector('[data-testid="empty-state"]')).not.toBe(null);
    expect(v.container.querySelector('[data-unit-id]')).toBe(null);
  });
});

describe('a unit block', () => {
  it('gives the score of a model put back in use as from its own training, with no count', async () => {
    // r2 was put back in use. r3, trained since on other test sentences, did
    // not compare itself with it.
    const restored = unit({
      model: {
        ...MODEL,
        runId: 'r2',
        heldOutSentences: 1,
        heldOutWords: 3,
        heldOutCorrectWords: 2,
      },
    });
    const v = await mount(project(status({ g1: restored })));
    await settle(v);
    const b = block(v.container);
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toBe(
      'Current model: trained Dec 13, 2026 on 403 sentences. On its 1 test sentence when it was trained, it analyzed 2 of 3 words correctly (67%). Higher is better.',
    );
    expect(b.querySelector('[data-testid="next-training"]')).toBe(null);
    // Compared since by a training it beat: today's test sentences.
    const kept = {
      ...HISTORY[0],
      runId: 'r4',
      outcome: 'kept-incumbent',
      inUse: false,
      incumbent: { ...HISTORY[0].incumbent, runId: 'r2' },
    };
    const w = await mount(project(status({ g1: { ...restored, history: [kept, ...HISTORY] } })));
    await settle(w);
    expect(block(w.container).querySelector('[data-testid="model-in-use"]').textContent).toContain(
      'On the current 1 test sentence it analyzes 2 of 3 words correctly',
    );
  });

  it('says the model in use, its score and the next training', async () => {
    const v = await mount(project(status({ g1: unit() })));
    await settle(v);
    const b = block(v.container);
    expect(b.querySelector('h3').textContent).toBe('Gloss');
    // A model ready says so in its Current model line, with no badge.
    expect(b.querySelector('[data-unit-state]')).toBe(null);
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toBe(
      'Current model: trained Dec 13, 2026 on 403 sentences. On the current 21 test sentences it analyzes 78 of 96 words correctly (81%). Higher is better.',
    );
    expect(b.querySelector('[data-testid="next-training"]').textContent).toBe(
      '84 more checked sentences until the next training.',
    );
  });

  it('says a score is over earlier test sentences when the test set changed since', async () => {
    const v = await mount(
      project(status({ g1: unit({ model: { ...MODEL, testSetChanged: true } }) })),
    );
    await settle(v);
    expect(block(v.container).querySelector('[data-testid="model-in-use"]').textContent).toBe(
      'Current model: trained Dec 13, 2026 on 403 sentences. On 21 earlier test sentences it analyzes 78 of 96 words correctly (81%). Higher is better.',
    );
  });

  it('words the next training for zero, and for too few sentences', async () => {
    const v = await mount(project(status({ g1: unit({ eligibleSentences: 450 }) })));
    expect(block(v.container).querySelector('[data-testid="next-training"]').textContent).toBe(
      'Enough checked sentences for the next training.',
    );
    const w = await mount(
      project(
        status({
          g1: unit({
            state: 'not-enough-data',
            reason: 'too-few-sentences',
            eligibleSentences: 7,
            model: null,
            history: [],
          }),
        }),
      ),
    );
    expect(lines(block(w.container))).toEqual([
      '3 more checked sentences before the first training.',
    ]);
    expect(block(w.container).querySelector('[data-unit-state]')).toBe(null);
  });

  it('offers Train now below the minimum, with the count beside it, since the pass counts again', async () => {
    const below = unit({
      state: 'not-enough-data',
      reason: 'too-few-sentences',
      eligibleSentences: 7,
      model: null,
      history: [],
    });
    const v = await mount(project(status({ g1: below })));
    await settle(v);
    expect(button(block(v.container), 'Train now').disabled).toBe(false);
    expect(block(v.container).querySelector('[data-testid="next-training"]').textContent).toBe(
      '3 more checked sentences before the first training.',
    );
  });

  it('says nothing of a reason it has no words for, and survives an unknown state', async () => {
    const v = await mount(project(status({ g1: unit({ reason: 'someday' }) })));
    expect(lines(block(v.container))).toHaveLength(2);
    const w = await mount(project(status({ g1: unit({ reason: 'someday', state: 'later' }) })));
    expect(block(w.container).querySelector('[data-unit-state]')).toBe(null);
  });

  it('says why the latest training put no model in use, and when the field trains again', async () => {
    const say = async (extra) => {
      const v = await mount(project(status({ g1: unit(extra) })));
      await settle(v);
      return block(v.container).querySelector('[data-testid="state-reason"]')?.textContent ?? null;
    };
    expect(await say({ reason: 'incumbent-could-not-be-scored' })).toBe(
      'The latest training could not be compared with this model, which stays in use. The field trains again at the next training, and if this model still cannot be scored, the new one is put in use.',
    );
    expect(await say({ reason: 'last-run-interrupted' })).toBe(
      'The latest training was stopped before it finished. The field trains again at the next training.',
    );
    // The status gives no count where the next training trains the field anyway (REV-LEFT M1).
    const v = await mount(
      project(
        status({ g1: unit({ reason: 'last-run-interrupted', nextTrainingSentences: null }) }),
      ),
    );
    await settle(v);
    expect(block(v.container).querySelector('[data-testid="next-training"]')).toBe(null);
    expect(
      await say({
        state: 'not-enough-data',
        reason: 'nothing-to-score',
        model: null,
        history: [],
        nextTrainingSentences: null,
      }),
    ).toBe('Too few checked sentences to both train and test a model.');
    // A failed training waits for its data to change where no count is given.
    expect(await say({ reason: 'last-run-failed', nextTrainingSentences: null })).toBe(
      'The field trains again once its checked sentences change.',
    );
    expect(await say({ reason: 'last-run-failed' })).toBe(null);
    // A training asked for that never began did not fail on its data.
    expect(
      await say({
        reason: 'last-run-failed',
        nextTrainingSentences: null,
        history: [{ ...HISTORY[2], failure: 'not-started' }, ...HISTORY.slice(0, 2)],
      }),
    ).toBe(null);
  });

  it('says training, failure and a kept model in neutral lines', async () => {
    const v = await mount(
      project(
        status({
          g1: unit({ state: 'failed', reason: 'training-failed' }),
          g2: unit({ layerId: 'g2', state: 'ready', reason: 'kept-incumbent' }),
        }),
      ),
    );
    const failed = block(v.container, 'g1');
    expect(failed.querySelector('[data-unit-state]').textContent).toBe('Last training failed');
    expect(lines(failed)).toContain('This model is still in use.');
    expect(lines(block(v.container, 'g2'))).toContain(
      'The latest training did not beat this model.',
    );
    const w = await mount(project(status({ g1: unit({ reason: 'last-run-failed' }) })));
    expect(lines(block(w.container))).toContain(
      'The latest training failed. This model is still in use.',
    );
    const client = fakeClient({
      answer: () => ({ trainings: [{ unitId: 'g1', runId: 'r9', state: 'training' }] }),
    });
    const x = await mount(project(status({ g1: unit({ state: 'training' }) })), { client });
    await settle(x);
    expect(block(x.container).querySelector('[data-unit-state]').textContent).toBe('Training now');
    expect(block(x.container).querySelector('[data-testid="next-training"]')).toBe(null);
    // The status says training, the server that nothing trains: a stopped pass, shown as nothing.
    const y = await mount(project(status({ g1: unit({ state: 'training' }) })));
    await settle(y);
    expect(block(y.container).querySelector('[data-unit-state]')).toBe(null);
  });

  it('gives a maintainer Train now on each field, which asks for that field alone and says Training initiated', async () => {
    const client = fakeClient({ answer: () => ({ started: true }) });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    const train = button(block(v.container), 'Train now');
    expect(train.disabled).toBe(false);
    await v.step(async () => train.click());
    await settle(v);
    expect(client.messages.requestService).toHaveBeenCalledWith(
      'p1',
      'trained-models',
      { action: 'train', unitId: 'g1' },
      30000,
      undefined,
      undefined,
      { noOperation: true },
    );
    expect(notifySuccess).toHaveBeenCalledWith('Training initiated');
  });

  it("shows the service's refusal as it stands", async () => {
    const client = fakeClient({
      answer: () => {
        throw new Error('This field has a training waiting or under way. Try again when it ends.');
      },
    });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    await v.step(async () => button(block(v.container), 'Train now').click());
    await settle(v);
    expect(notifyInfo).toHaveBeenCalledWith(
      'This field has a training waiting or under way. Try again when it ends.',
    );
  });

  it("words a refusal it knows by its code in the reader's language, whatever the server's sentence", async () => {
    const client = fakeClient({
      answer: () => {
        throw Object.assign(new Error('Seul un mainteneur, en anglais du serveur.'), {
          code: 'not-a-maintainer',
        });
      },
    });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    await v.step(async () => button(block(v.container), 'Train now').click());
    await settle(v);
    expect(notifyInfo).toHaveBeenCalledWith('Only a maintainer of this project may do this.');
  });

  it('shows the refusal of the training a field switched on asks for', async () => {
    const client = fakeClient({
      answer: (d) => {
        if (d.action !== 'train') return { trainings: [] };
        throw Object.assign(new Error('This project has nothing to train.'), {
          code: 'nothing-to-train',
        });
      },
    });
    const v = await mount(
      project(status({ g1: unit() }), { trainedModels: { fields: { g1: false } } }),
      { client, update: vi.fn(async () => null) },
    );
    await settle(v);
    const flip = v.container.querySelector('[data-field="g1"] [role="switch"]');
    await v.step(async () => flip.click());
    await settle(v);
    expect(client.messages.requestService.mock.calls.some((c) => c[2].action === 'train')).toBe(
      true,
    );
    expect(notifyInfo).toHaveBeenCalledWith('This project has nothing to train.');
  });

  it("puts a kept model in use from its training's page after a confirmation", async () => {
    const client = fakeClient({ answer: (d) => ({ unitId: d.unitId, runId: d.runId }) });
    const update = vi.fn(async () => null);
    const v = await mount(project(status({ g1: unit() })), {
      client,
      update,
      path: '/projects/p1?tab=models&training=r2',
    });
    await settle(v);
    await v.step(async () => button(v.container, 'Make this the current model').click());
    const dialog = document.body.querySelector('[role="alertdialog"]');
    expect(dialog.textContent).toContain('Make this the current model?');
    expect(dialog.textContent).toContain(
      `The model trained on ${dateTime('2026-12-06T03:10:00Z')} becomes the current model, offered in place of the one in use.`,
    );
    await v.step(async () => button(dialog, 'Make current').click());
    await settle(v);
    expect(client.messages.requestService.mock.calls.find((c) => c[2].action === 'use')[2]).toEqual(
      { action: 'use', unitId: 'g1', runId: 'r2' },
    );
    expect(notifySuccess).toHaveBeenCalledWith('Current model changed');
    expect(update).toHaveBeenCalled();
  });

  it("shows a refusal of Make this the current model as the service's sentence", async () => {
    const client = fakeClient({
      answer: (d) => {
        if (d.action === 'use')
          throw new Error(
            'This field has a training waiting or under way. Try again when it ends.',
          );
        return {};
      },
    });
    const v = await mount(project(status({ g1: unit() })), {
      client,
      path: '/projects/p1?tab=models&training=r2',
    });
    await settle(v);
    await v.step(async () => button(v.container, 'Make this the current model').click());
    const dialog = document.body.querySelector('[role="alertdialog"]');
    await v.step(async () => button(dialog, 'Make current').click());
    await settle(v);
    expect(notifyInfo).toHaveBeenCalledWith(
      'This field has a training waiting or under way. Try again when it ends.',
    );
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('offers Make this the current model only on a kept model, to maintainers, and says why it is held', async () => {
    const at2 = '/projects/p1?tab=models&training=r2';
    const p = project(status({ g1: unit() }));
    const v = await mount(p, { path: at2 });
    await settle(v);
    expect(button(v.container, 'Make this the current model').disabled).toBe(false);
    // The trainings table has no action column.
    const w = await mount(p);
    await settle(w);
    expect(button(w.container, 'Make this the current model')).toBe(null);
    const x = await mount(p, { path: at2, canManage: false });
    await settle(x);
    expect(button(x.container, 'Make this the current model')).toBe(null);
    const y = await mount(p, { path: '/projects/p1?tab=models&training=r3' });
    await settle(y);
    expect(button(y.container, 'Make this the current model')).toBe(null);
    const off = await mount(project(status({ g1: unit() }), {}), { path: at2 });
    await settle(off);
    expect(button(off.container, 'Make this the current model').disabled).toBe(true);
    expect(off.container.querySelector('#make-current-why').textContent).toBe(
      'Training is off for this field.',
    );
  });

  it('tells a member that project maintainers manage training', async () => {
    const v = await mount(project(status({ g1: unit() })), { canManage: false });
    expect(v.container.querySelector('[data-testid="maintainers-note"]').textContent).toBe(
      'Project maintainers manage training.',
    );
    expect(v.container.querySelector('[data-testid="switch-note"]')).toBe(null);
  });

  it('shows a field that is off with its switch, one line and its past trainings only', async () => {
    const v = await mount(project(status({ g1: unit({ state: 'off' }) }), {}));
    await settle(v);
    const b = block(v.container);
    expect(b.querySelector('[data-unit-state]')).toBe(null);
    expect(b.querySelector('[role="switch"]').getAttribute('aria-checked')).toBe('false');
    expect(lines(b)).toEqual([
      'Training is off for this field.',
      'Its model is not offered in Auto-analyze while training is off.',
    ]);
    expect(button(b, 'Train now')).toBe(null);
    expect(b.querySelector('table')).not.toBe(null);
    const w = await mount(project(status({ g1: unit({ state: 'off', history: [] }) }), {}));
    expect(block(w.container).querySelector('table')).toBe(null);
    // Trainings that all failed left no model to offer: nothing says it has one.
    const failed = HISTORY.filter((e) => e.outcome === 'failed');
    const x = await mount(
      project(status({ g1: unit({ state: 'off', model: null, history: failed }) }), {}),
    );
    expect(lines(block(x.container))).toEqual(['Training is off for this field.']);
    expect(block(x.container).querySelector('table')).not.toBe(null);
  });

  it('gives a reader no buttons and no switch', async () => {
    const v = await mount(project(status({ g1: unit() })), { canManage: false });
    await settle(v);
    expect(v.container.querySelector('[role="switch"]')).toBe(null);
    expect(v.container.querySelector('[data-testid="switch-note"]')).toBe(null);
  });
});

describe('a training waiting or under way', () => {
  const TRAINING = {
    unitId: 'g1',
    runId: 'r9',
    state: 'training',
    askedAt: '2026-12-14T07:00:00Z',
    startedAt: '2026-12-14T07:01:00Z',
    trigger: 'asked',
    asked: true,
    trainSentences: 380,
    heldOutSentences: 20,
  };
  const WAITING = {
    unitId: 'g2',
    runId: 'r10',
    state: 'waiting',
    askedAt: '2026-12-14T07:02:00Z',
    trigger: 'asked',
    asked: true,
  };

  it('says on the card since when it trains or waits, with its row first in the table, and holds Train now', async () => {
    const client = fakeClient({
      answer: (d) => (d.action === 'trainings' ? { trainings: [TRAINING, WAITING] } : {}),
    });
    const v = await mount(
      project(status({ g1: unit({ state: 'ready' }), g2: unit({ layerId: 'g2', history: [] }) })),
      { client },
    );
    await settle(v);
    const g1 = block(v.container, 'g1');
    expect(g1.querySelector('[data-unit-state]').textContent).toBe('Training now');
    const line = g1.querySelector('[data-testid="unit-live"]');
    expect(line.textContent.startsWith(`Training since ${dateTime(TRAINING.startedAt)} (`)).toBe(
      true,
    );
    expect(line.querySelector('a').getAttribute('href')).toContain('training=r9');
    expect(button(g1, 'Train now').disabled).toBe(true);
    const first = g1.querySelector('tbody tr');
    expect(first.textContent).toContain('Training now');
    expect(first.textContent).toContain('380');
    expect(texts(first, 'td').at(-1)).toBe('Train now');
    expect(all(g1, 'tbody tr')).toHaveLength(HISTORY.length + 1);
    const g2 = block(v.container, 'g2');
    expect(g2.querySelector('[data-testid="unit-live"]').textContent).toBe(
      `Waiting to train since ${dateTime(WAITING.askedAt)}.`,
    );
    expect(g2.querySelector('[data-unit-state]')).toBe(null);
    expect(g2.querySelector('tbody tr').textContent).toContain('Waiting');
    expect(g2.querySelector('[data-testid="other-project"]')).toBe(null);
  });

  it("says the server trains another project's model, naming nothing of it", async () => {
    const client = fakeClient({
      answer: (d) =>
        d.action === 'trainings'
          ? {
              trainings: [{ ...WAITING, unitId: 'g1' }],
              otherProject: { since: '2026-12-14T05:00:00Z' },
            }
          : {},
    });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    expect(texts(block(v.container), '[data-testid="other-project"]')).toEqual([
      `The model server is training another project's model, since ${dateTime('2026-12-14T05:00:00Z')}.`,
    ]);
  });

  const twoUnits = () =>
    project(status({ g1: unit({ state: 'ready' }), g2: unit({ layerId: 'g2', history: [] }) }));
  const liveOf = (v, id) =>
    block(v.container, id).querySelector('[data-testid="unit-live"]').textContent;

  it("counts this project's own training under way as one ahead", async () => {
    const client = fakeClient({
      answer: (d) =>
        d.action === 'trainings' ? { trainings: [TRAINING, { ...WAITING, ahead: 1 }] } : {},
    });
    const v = await mount(twoUnits(), { client });
    await settle(v);
    const g1Name = block(v.container, 'g1').querySelector('h3').textContent;
    expect(g1Name).toBeTruthy();
    expect(liveOf(v, 'g2')).toBe(
      `Waiting to train since ${dateTime(WAITING.askedAt)}. 1 training ahead.`,
    );
  });

  it('counts the trainings ahead, and then says nothing more of another project', async () => {
    for (const [ahead, said] of [
      [1, '1 training ahead.'],
      [3, '3 trainings ahead.'],
    ]) {
      const client = fakeClient({
        answer: (d) =>
          d.action === 'trainings'
            ? {
                trainings: [{ ...WAITING, ahead }],
                otherProject: { since: '2026-12-14T05:00:00Z' },
              }
            : {},
      });
      const v = await mount(twoUnits(), { client });
      await settle(v);
      expect(liveOf(v, 'g2')).toBe(`Waiting to train since ${dateTime(WAITING.askedAt)}. ${said}`);
      expect(block(v.container, 'g2').querySelector('[data-testid="other-project"]')).toBe(null);
      await v.unmount();
    }
  });

  it('says nothing ahead when none is', async () => {
    const client = fakeClient({
      answer: (d) => (d.action === 'trainings' ? { trainings: [{ ...WAITING, ahead: 0 }] } : {}),
    });
    const v = await mount(twoUnits(), { client });
    await settle(v);
    expect(liveOf(v, 'g2')).toBe(`Waiting to train since ${dateTime(WAITING.askedAt)}.`);
  });

  it('asks again every 10 seconds while something waits or runs, reads the project when it ends, then every 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let answer = { trainings: [TRAINING] };
      const client = fakeClient({ answer: (d) => (d.action === 'trainings' ? answer : {}) });
      const update = vi.fn(async () => null);
      const v = await mount(project(status({ g1: unit() })), { client, update });
      await settle(v);
      const asks = () =>
        client.messages.requestService.mock.calls.filter((c) => c[2].action === 'trainings').length;
      expect(asks()).toBe(1);
      await v.step(async () => vi.advanceTimersByTime(10000));
      await settle(v);
      expect(asks()).toBe(2);
      // It ends: the project is read for its result, and a few reads later nothing polls.
      answer = { trainings: [] };
      await v.step(async () => vi.advanceTimersByTime(10000));
      await settle(v);
      expect(asks()).toBe(3);
      const reads = update.mock.calls.length;
      expect(reads).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < 4; i += 1) {
        await v.step(async () => vi.advanceTimersByTime(10000));
        await settle(v);
      }
      const after = asks();
      await v.step(async () => vi.advanceTimersByTime(60000));
      await settle(v);
      expect(asks()).toBe(after + 2);
      expect(block(v.container).querySelector('[data-testid="unit-live"]')).toBe(null);
      // Nothing waits or runs: the service and the project twice a minute.
      const idle = fakeClient({ answer: () => ({ trainings: [] }) });
      const idleUpdate = vi.fn(async () => null);
      const w = await mount(project(status({ g1: unit() })), { client: idle, update: idleUpdate });
      await settle(w);
      await w.step(async () => vi.advanceTimersByTime(60000));
      expect(idle.messages.requestService).toHaveBeenCalledTimes(3);
      expect(idleUpdate).toHaveBeenCalledTimes(2);
      // Hidden, nothing.
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      await w.step(async () => vi.advanceTimersByTime(60000));
      expect(idle.messages.requestService).toHaveBeenCalledTimes(3);
      delete document.hidden;
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a Train now waits behind the training under way', async () => {
    const client = fakeClient({
      answer: (d) => (d.action === 'train' ? { started: false, waiting: true } : { trainings: [] }),
    });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    await v.step(async () => button(block(v.container), 'Train now').click());
    await settle(v);
    expect(notifyInfo).toHaveBeenCalledWith('Training will start after the training under way.');
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  it('says a field already training is training, promising no other training', async () => {
    const client = fakeClient({
      answer: (d) =>
        d.action === 'train'
          ? { started: false, waiting: false, training: true }
          : { trainings: [] },
    });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    await v.step(async () => button(block(v.container), 'Train now').click());
    await settle(v);
    expect(notifyInfo).toHaveBeenCalledWith('This field is training.');
    expect(notifyInfo).not.toHaveBeenCalledWith(
      'Training will start after the training under way.',
    );
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  it('asks for the training of a field as it is switched on', async () => {
    const client = fakeClient({ answer: () => ({}) });
    const v = await mount(
      project(status({ g1: unit({ state: 'off', model: null, history: [] }) }), {}),
      {
        client,
        update: vi.fn(async () => null),
      },
    );
    await settle(v);
    const sw = v.container.querySelector('[role="switch"]');
    await v.step(() => sw.click());
    await settle(v);
    await settle(v);
    const trains = () =>
      client.messages.requestService.mock.calls.filter((c) => c[2].action === 'train');
    expect(trains().map((c) => c[2])).toEqual([{ action: 'train', unitId: 'g1' }]);
    // Switched on, and no pass has reached it yet: the card says it has no model.
    const w = await mount(
      project(status({ g1: unit({ state: 'off', model: null, history: [] }) })),
    );
    await settle(w);
    expect(texts(block(w.container), '[data-testid="not-trained-yet"]')).toEqual([
      'No model has been trained for this field.',
    ]);
  });

  it("shows a training's page while it runs, with what is known and no scores", async () => {
    const client = fakeClient({
      answer: (d) => (d.action === 'trainings' ? { trainings: [TRAINING] } : { rows: [] }),
    });
    const v = await mount(project(status({ g1: unit() })), {
      client,
      path: '/projects/p1?tab=models&training=r9',
    });
    await settle(v);
    const facts = v.container.querySelector('[data-testid="training-live"]');
    expect(texts(facts, 'p')).toEqual([
      expect.stringMatching(/^Training since /),
      `Initiated on: ${dateTime(TRAINING.askedAt)}`,
      'Initiated by: Train now',
      'It trains on 380 sentences and is tested on 20 test sentences.',
      'No scores yet.',
    ]);
    expect(client.messages.requestService.mock.calls.some((c) => c[2].action === 'report')).toBe(
      false,
    );
  });
});

describe('the model block', () => {
  const about = {
    name: 'CWoMP',
    description: 'Learns a lexicon of morphemes.',
    citation: 'Alper et al. 2026. CWoMP. EMNLP 2026.',
    url: 'https://arxiv.org/abs/2603.18184',
  };

  it('says once what the service says of the model, with a link to the paper', async () => {
    const v = await mount(
      project(status({ g1: { ...unit(), about }, g2: { ...unit({ layerId: 'g2' }), about } })),
    );
    const blocks = all(v.container, '[data-testid="model-about"]');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].textContent).toBe(
      'ModelCWoMPLearns a lexicon of morphemes.Alper et al. 2026. CWoMP. EMNLP 2026. Paper',
    );
    const link = blocks[0].querySelector('a');
    expect([link.getAttribute('href'), link.getAttribute('rel')]).toEqual([
      about.url,
      'noreferrer',
    ]);
  });

  it('shows none when the service says nothing, and makes no link of an address that is not the web', async () => {
    const none = await mount(project(status({ g1: unit() })));
    expect(none.container.querySelector('[data-testid="model-about"]')).toBe(null);
    const v = await mount(
      project(status({ g1: { ...unit(), about: { ...about, url: 'javascript:alert(1)' } } })),
    );
    expect(v.container.querySelector('[data-testid="model-about"] a')).toBe(null);
  });
});

describe("a field's switch", () => {
  const at = '/projects/p1?tab=models&models=gloss';
  const atTr = '/projects/p1?tab=models&models=translation';
  const both = (igt = ON, opts) =>
    project(status({ g1: unit(), g2: unit({ layerId: 'g2' }), tr: trUnit() }), igt, opts);
  const switchOf = (root, id) => root.querySelector(`[data-field="${id}"] [role="switch"]`);

  it("sits on each field's card in its task's section, with one note under them", async () => {
    const v = await mount(both({ trainedModels: { fields: { g2: true, tr: true } } }), {
      path: at,
    });
    expect(
      all(v.container, '[data-field]').map((r) => [
        r.getAttribute('data-field'),
        switchOf(v.container, r.getAttribute('data-field')).getAttribute('aria-checked'),
      ]),
    ).toEqual([
      ['g1', 'false'],
      ['g2', 'true'],
    ]);
    expect(switchOf(v.container, 'g1').getAttribute('aria-label')).toBe('Train a model for Gloss');
    expect(texts(v.container, '[data-testid="switch-note"]')).toEqual([
      'Switching a field on starts its training, after any training under way.',
    ]);
    const w = await mount(both({ trainedModels: { fields: { g2: true, tr: true } } }), {
      path: atTr,
    });
    expect(switchOf(w.container, 'tr').getAttribute('aria-checked')).toBe('true');
  });

  it('shows a gloss field the status does not name yet, switched off', async () => {
    const p = both({ trainedModels: { fields: { g1: true } } });
    p.textLayers[0].tokenLayers[1].spanLayers.push({
      id: 'g3',
      name: 'New gloss',
      config: { igt: { scope: 'Morpheme', lexiconField: 'gloss' } },
    });
    const v = await mount(p, { path: at });
    expect(texts(v.container, 'h3')).toEqual(['Gloss', 'Stem gloss', 'New gloss']);
    const b = block(v.container, 'g3');
    expect(switchOf(v.container, 'g3').getAttribute('aria-checked')).toBe('false');
    expect(lines(b)).toEqual(['Training is off for this field.']);
  });

  it('says on Word analysis which morpheme fields get a model, and names none that does not', async () => {
    const p = both();
    p.textLayers[0].tokenLayers[1].spanLayers.push({
      id: 'g4',
      name: 'Gloss FR',
      config: { igt: { scope: 'Morpheme', lexiconField: null } },
    });
    const v = await mount(p, { path: at });
    expect(texts(v.container, 'h3')).toEqual(['Gloss', 'Stem gloss']);
    expect(texts(v.container, '[data-testid="task-intro"]')).toEqual([
      'A model segments each word into morphemes and glosses them. One model is trained for each morpheme field whose Lexicon field holds glosses.',
    ]);
    expect(v.container.textContent).not.toContain('Gloss FR');
  });

  it('shows a flip at once and writes the whole key, the fields that are off left out', async () => {
    let answer;
    const client = fakeClient();
    client.projects.setConfig.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const update = vi.fn(async () => null);
    const v = await mount(both({ trainedModels: { fields: { g1: true, tr: true } } }), {
      client,
      update,
      path: at,
    });
    await v.step(() => switchOf(v.container, 'g1').click());
    expect(switchOf(v.container, 'g1').getAttribute('aria-checked')).toBe('false');
    await settle(v);
    expect(client.projects.setConfig).toHaveBeenCalledWith(
      'p1',
      'igt',
      'trainedModels',
      { fields: { tr: true } },
      undefined,
      // The value read, so a write over another maintainer's is refused.
      { expected: { fields: { g1: true, tr: true } } },
    );
    // A second flip waits for the first write, then builds on it.
    await v.step(() => switchOf(v.container, 'g2').click());
    expect(client.projects.setConfig).toHaveBeenCalledTimes(1);
    await v.step(async () => answer());
    await settle(v);
    expect(client.projects.setConfig).toHaveBeenLastCalledWith(
      'p1',
      'igt',
      'trainedModels',
      { fields: { g2: true, tr: true } },
      undefined,
      { expected: { fields: { tr: true } } },
    );
    await v.step(async () => answer());
    await settle(v);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('sends only the last of a quick run of flips on one field', async () => {
    let answer;
    const client = fakeClient();
    client.projects.setConfig.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const v = await mount(both({}), { client, update: vi.fn(async () => null), path: at });
    await v.step(() => switchOf(v.container, 'g2').click());
    await settle(v);
    await v.step(() => switchOf(v.container, 'g1').click());
    await v.step(() => switchOf(v.container, 'g1').click());
    await v.step(() => switchOf(v.container, 'g1').click());
    await v.step(async () => answer());
    await settle(v);
    expect(client.projects.setConfig.mock.calls.map((c) => c[3])).toEqual([
      { fields: { g2: true } },
      { fields: { g1: true, g2: true } },
    ]);
  });

  it('reads the old project-wide switch as every field off', async () => {
    const v = await mount(both({ trainedModels: { enabled: true } }), { path: at });
    expect(
      all(v.container, '[role="switch"]').map((sw) => sw.getAttribute('aria-checked')),
    ).toEqual(['false', 'false']);
  });

  it('expects nothing stored on a project with no switch yet', async () => {
    const client = fakeClient();
    const v = await mount(both({}), { client, update: vi.fn(async () => null), path: at });
    await v.step(() => switchOf(v.container, 'g1').click());
    await settle(v);
    expect(client.projects.setConfig.mock.calls[0][5]).toEqual({ expected: null });
  });

  it('reads the project again when a write is refused, and builds the next on what it read', async () => {
    const client = fakeClient();
    client.projects.setConfig.mockImplementationOnce(async () =>
      Promise.reject(Object.assign(new Error('Changed elsewhere'), { status: 409 })),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Another maintainer switched g2 on since the page read the project.
    const newer = both({ trainedModels: { fields: { g2: true } } });
    const update = vi.fn(async () => newer);
    const v = await mount(both({}), { client, update, path: at });
    await v.step(() => switchOf(v.container, 'g1').click());
    await settle(v);
    expect(notifyError).toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    await v.step(() => switchOf(v.container, 'g1').click());
    await settle(v);
    expect(client.projects.setConfig.mock.calls[1].slice(3)).toEqual([
      { fields: { g1: true, g2: true } },
      undefined,
      { expected: { fields: { g2: true } } },
    ]);
  });

  it('puts the switch back and says so when the write fails', async () => {
    const client = fakeClient();
    client.projects.setConfig.mockImplementation(async () => Promise.reject(new Error('nope')));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const v = await mount(both(), { client, path: at });
    await v.step(() => switchOf(v.container, 'g1').click());
    await settle(v);
    expect(switchOf(v.container, 'g1').getAttribute('aria-checked')).toBe('true');
    expect(notifyError).toHaveBeenCalled();
  });

  it('holds a translation field off until its language is set, with a link to set it', async () => {
    const v = await mount(both({}, { language: null }), { path: atTr });
    const sw = switchOf(v.container, 'tr');
    expect(sw.disabled).toBe(true);
    const link = v.container.querySelector('[data-field="tr"] [data-testid="set-language"]');
    expect([link.tagName, link.textContent, link.getAttribute('href')]).toEqual([
      'A',
      "Set this field's language to train a model",
      '/projects/p1/annotation?language=Free%20translation',
    ]);
    // One already on can still be switched off.
    const w = await mount(both(undefined, { language: null }), { path: atTr });
    expect(switchOf(w.container, 'tr').disabled).toBe(false);
  });

  it('tells other members which fields are off, and a missing language as a fact', async () => {
    const v = await mount(both({ trainedModels: { fields: { g1: true } } }, { language: null }), {
      path: at,
      canManage: false,
    });
    expect(v.container.querySelector('[role="switch"]')).toBe(null);
    expect(block(v.container, 'g1').querySelector('[data-testid="training-off"]')).toBe(null);
    expect(block(v.container, 'g2').querySelector('[data-testid="training-off"]')).not.toBe(null);
    const w = await mount(both({ trainedModels: { fields: { g1: true } } }, { language: null }), {
      path: atTr,
      canManage: false,
    });
    expect(
      w.container.querySelector('[data-field="tr"] [data-testid="set-language"]').textContent,
    ).toBe("This field's language is not set.");
  });
});

describe('the trainings table', () => {
  it('gives the seconds of two trainings that share a minute, and only theirs', async () => {
    const again = { ...HISTORY[0], runId: 'r4', finishedAt: '2026-12-13T03:12:41Z' };
    const v = await mount(project(status({ g1: unit({ history: [again, ...HISTORY] }) })), {
      canManage: false,
    });
    const dates = all(block(v.container), 'tbody tr').map((r) => r.querySelector('td').textContent);
    const seconds = (iso) =>
      new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'medium' });
    expect(dates).toEqual([
      seconds('2026-12-13T03:12:41Z'),
      seconds('2026-12-13T03:12:09Z'),
      dateTime('2026-12-06T03:10:00Z'),
      dateTime('2026-11-29T03:00:00Z'),
    ]);
  });

  it('gives each row one Tab stop, its date, though every cell links to its page', async () => {
    const v = await mount(project(status({ g1: unit() })), { canManage: false });
    for (const r of all(block(v.container), 'tbody tr')) {
      const links = [...r.querySelectorAll('a')];
      expect(links.length).toBeGreaterThan(1);
      expect(links.filter((a) => a.tabIndex >= 0)).toEqual([r.querySelector('td a')]);
    }
  });

  it('says in a few words why each failed training failed', async () => {
    const failed = (runId, failure, extra = {}) => ({ ...HISTORY[2], runId, failure, ...extra });
    const history = [
      failed('f1', 'out-of-memory'),
      failed('f2', 'interrupted'),
      failed('f3', 'error', { failureDetail: 'KeyError: gloss' }),
      failed('f4', 'predicts-nothing'),
      failed('f5', 'something-newer'),
    ].map((e, i) => ({ ...e, finishedAt: `2026-11-2${5 - i}T03:00:00Z` }));
    const v = await mount(project(status({ g1: unit({ history }) })), { canManage: false });
    const rows = all(block(v.container), 'tbody tr');
    expect(rows.map((r) => texts(r, 'td')[4])).toEqual([
      'Failed · Out of GPU memory',
      'Failed · Interrupted',
      'Failed · Error',
      'Failed · No output',
      'Failed',
    ]);
    // An error's own line on hover.
    expect(rows[2].querySelector('td:nth-child(5) [title]').getAttribute('title')).toBe(
      'KeyError: gloss',
    );
  });

  it('lists the trainings newest first, each row linking to its page', async () => {
    const v = await mount(project(status({ g1: unit() })), { canManage: false });
    const rows = all(block(v.container), 'tbody tr');
    expect(rows.map((r) => texts(r, 'td'))).toEqual([
      [
        dateTime('2026-12-13T03:12:09Z'),
        '403',
        '21',
        '81%',
        'Success · Current model',
        'More training data',
      ],
      // Initiated by the person who asked, by name.
      [dateTime('2026-12-06T03:10:00Z'), '338', '18', '77%', 'Success', 'Ana Ruiz'],
      [dateTime('2026-11-29T03:00:00Z'), '', '', 'No score', 'Failed', ''],
    ]);
    expect(rows[1].querySelector('a').getAttribute('href')).toBe(
      '/projects/p1?tab=models&models=gloss&training=r2',
    );
    expect(all(rows[1], 'a')).toHaveLength(6);
    // The date of a row that opens is drawn as a link, like a document name.
    expect(rows[1].querySelector('a span').className).toContain('underline');
    // A failed training opens its page too, which says why it failed.
    expect(rows[2].querySelector('a').getAttribute('href')).toBe(
      '/projects/p1?tab=models&models=gloss&training=r1',
    );
  });
});

// A report of `n` sentences, each with one word, wrong on odd ones.
const REPORT_SENTENCES = (n) =>
  Array.from({ length: n }, (_, i) => ({
    documentId: 'd2',
    sentenceId: `s${i}`,
    position: i + 4,
    wrongWords: i % 2,
    words: [
      {
        form: `w${i}`,
        expected: { morphemes: `m${i}`, glosses: `g${i}` },
        predicted: i % 2 ? null : { morphemes: `m${i}`, glosses: `g${i}` },
        correct: !(i % 2),
      },
    ],
  }));
const reportAnswer =
  (sentences) =>
  ({ offset = 0, limit = 50, wrongOnly = true }) => {
    const chosen = wrongOnly ? sentences.filter((s) => s.wrongWords) : sentences;
    const page = chosen.slice(offset, offset + limit);
    const end = offset + page.length;
    return {
      unitId: 'g1',
      runId: 'r3',
      heldOutSentences: sentences.length,
      wrongSentences: sentences.filter((s) => s.wrongWords).length,
      heldOutWords: 96,
      heldOutCorrectWords: 78,
      mixUps: [
        {
          expected: { morphemes: 'gel-iyor', glosses: 'come-PROG' },
          predicted: { morphemes: 'gel-di', glosses: 'come-PST' },
          count: 3,
        },
        { expected: { morphemes: 'su', glosses: 'water' }, predicted: null, count: 1 },
      ],
      total: chosen.length,
      offset,
      nextOffset: end < chosen.length ? end : null,
      sentences: page,
    };
  };

describe("a training's page", () => {
  const at = '/projects/p1?tab=models&training=r3';

  it('defines each score as it is computed, against the correct analyses', async () => {
    const v = await mount(project(status({ g1: unit() })), { path: at });
    await settle(v);
    const definition = (key) =>
      v.container.querySelector(`[data-metric="${key}"] td:last-child`).textContent;
    expect(definition('heldOutCorrectWords')).toBe(
      'Words whose morphemes and glosses both match the correct ones. Higher is better.',
    );
    // PolyGloss's numbers: a sentence with no gloss counts in full, a blank word shifts the rest.
    expect(definition('glossMer')).toBe(
      'For each test sentence, the gloss edits needed to reach the correct glosses, per correct gloss and at most 1, averaged over the sentences. A sentence the model gives no gloss for counts as many gloss errors as it has correct glosses, so the rate can pass 1. Lower is better.',
    );
    expect(definition('segmentationF1')).toContain(
      'a word the model leaves blank is skipped, so each word after it is compared with the correct word one place earlier.',
    );
  });

  it('names the model a kept training lost to as the current model while it is in use, as the notice does', async () => {
    const kept = {
      ...HISTORY[0],
      runId: 'r4',
      finishedAt: '2026-12-14T03:12:09Z',
      outcome: 'kept-incumbent',
      inUse: false,
      incumbent: { ...HISTORY[0].incumbent, runId: 'r3' },
    };
    const head = (p) =>
      texts(p.container.querySelector('[data-testid="scores"]'), 'thead th').slice(1, 3);
    const v = await mount(project(status({ g1: unit({ history: [kept, ...HISTORY] }) })), {
      path: '/projects/p1?tab=models&training=r4',
    });
    await settle(v);
    expect(head(v)).toEqual(['New model', 'Current model']);
    // Another model in use since: the one it lost to was the one in use then.
    const w = await mount(
      project(
        status({
          g1: unit({ model: { ...MODEL, runId: 'r5' }, history: [kept, ...HISTORY] }),
        }),
      ),
      { path: '/projects/p1?tab=models&training=r4' },
    );
    await settle(w);
    expect(head(w)).toEqual(['New model', 'Model then in use']);
  });

  it('shows the facts and the scores as a table with the comparison', async () => {
    const client = fakeClient({ answer: reportAnswer(REPORT_SENTENCES(4)) });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    expect(v.container.querySelector('h3').textContent).toBe(
      `Training of ${dateTime('2026-12-13T03:12:09Z')}`,
    );
    expect(texts(v.container, '[data-testid="training-facts"] > p')).toEqual([
      'Success · Current model · More training data',
      'Trained on 403 sentences, scored on 21 test sentences.',
    ]);
    expect(v.container.querySelector('[data-testid="same-test"]').textContent).toBe(
      'Both models were scored on the same test sentences.',
    );
    const scores = v.container.querySelector('[data-testid="scores"]');
    expect(texts(scores, 'thead th')).toEqual([
      'Metric',
      'New model',
      'Previous model',
      'Definition',
    ]);
    expect(all(scores, 'tbody tr').map((r) => texts(r, 'td').slice(0, 3))).toEqual([
      ['Whole words right', '78 of 96 (81%)', '70 of 96 (73%)'],
      ['Words segmented right', '85 of 96 (89%)', '80 of 96 (83%)'],
      ['Also glossed right', '78 of 85 (92%)', ''],
      ['Gloss morpheme error rate', '0.2', ''],
      ['Segmentation F1', '0.91', ''],
    ]);
    expect(
      all(scores, 'tbody tr td:nth-child(2)').every((td) => td.className.includes('text-right')),
    ).toBe(true);
    expect(
      v.container.querySelector('a[href="/projects/p1?tab=models&models=gloss"]').textContent,
    ).toContain('Word analysis');
    // The correct segmentation and gloss, the model's, each in its own
    // column, and the count.
    expect(texts(v.container, '[data-testid="mix-ups"] th')).toEqual([
      'Correct segmentation',
      'Correct gloss',
      "Model's segmentation",
      "Model's gloss",
      'Count',
    ]);
    expect(all(v.container, '[data-testid="mix-ups"] tbody tr').map((r) => texts(r, 'td'))).toEqual(
      [
        ['gel-iyor', 'come-PROG', 'gel-di', 'come-PST', '3'],
        ['su', 'water', 'No analysis', '', '1'],
      ],
    );
  });

  it('says why a field was split by sentence', async () => {
    const rows = (tooFew) => [
      { group: 'split', key: 'unit', value: 'sentence' },
      ...(tooFew ? [{ group: 'split', key: 'tooFewHeldOut', value: true }] : []),
    ];
    for (const [tooFew, line] of [
      [
        true,
        'Too few checked sentences in the test documents: test sentences come from across the project.',
      ],
      [
        false,
        'Too few documents to set whole ones aside: test sentences come from across the project.',
      ],
    ]) {
      const client = fakeClient({
        answer: (d) =>
          d.action === 'recipe'
            ? { unitId: 'g1', runId: 'r3', rows: rows(tooFew) }
            : reportAnswer(REPORT_SENTENCES(2))(d),
      });
      const v = await mount(project(status({ g1: unit() })), {
        path: '/projects/p1?tab=models&training=r3',
        client,
      });
      await settle(v);
      await v.step(async () => byText(v.container, 'button', 'Training details').click());
      await settle(v);
      expect(texts(v.container, '[data-testid="training-data"] p')).toContain(line);
    }
  });

  it('shows only the scores a run carries, with no comparison column without one', async () => {
    const client = fakeClient({ answer: reportAnswer(REPORT_SENTENCES(2)) });
    const v = await mount(project(status({ g1: unit() })), {
      path: '/projects/p1?tab=models&training=r2',
      client,
    });
    await settle(v);
    const scores = v.container.querySelector('[data-testid="scores"]');
    expect(texts(scores, 'thead th')).toEqual(['Metric', 'New model', 'Definition']);
    expect(all(scores, 'tbody tr').map((r) => texts(r, 'td').slice(0, 2))).toEqual([
      ['Whole words right', '69 of 90 (77%)'],
    ]);
  });

  it('shows the training details behind a disclosure: the method, its own settings, the data in words, the versions', async () => {
    const recipe = {
      unitId: 'g1',
      runId: 'r3',
      rows: [
        { group: 'run', key: 'trigger', value: 'grew' },
        { group: 'plugin', key: 'id', value: 'cwomp' },
        { group: 'plugin', key: 'version', value: '3' },
        { group: 'code', key: 'plaidModelsChanged', value: false },
        { group: 'code', key: 'plaidModels', value: null },
        { group: 'settings', key: 'history_length', value: 10 },
        { group: 'settings', key: 'nllb.epochs', value: 4 },
        { group: 'settings', key: 'cwomp.learning_rate', value: 2e-5 },
        { group: 'split', key: 'unit', value: 'document' },
        { group: 'split', key: 'heldOutShare', value: 0.1 },
        { group: 'split', key: 'eligibleSentences', value: 424 },
        { group: 'split', key: 'trainSentences', value: 403 },
        { group: 'split', key: 'heldOutSentences', value: 21 },
        { group: 'split', key: 'heldOutIds', value: 2 },
        { group: 'split.overrides', key: 'd2', value: 'held-out' },
        { group: 'split.overrides', key: 'x-9f2c', value: 'train' },
      ],
    };
    const client = fakeClient({
      answer: (d) => (d.action === 'recipe' ? recipe : reportAnswer(REPORT_SENTENCES(2))(d)),
    });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    const disclosure = byText(v.container, 'button', 'Training details');
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(client.messages.requestService.mock.calls.some((c) => c[2].action === 'recipe')).toBe(
      false,
    );
    await v.step(async () => disclosure.click());
    await settle(v);
    expect(client.messages.requestService.mock.lastCall[2]).toEqual({
      action: 'recipe',
      runId: 'r3',
    });
    expect(v.container.querySelector('[data-testid="training-method"]').textContent).toBe(
      'Method: cwomp',
    );
    const rowsOf = (id) =>
      all(v.container.querySelector(`[data-testid="${id}"]`), 'tr').map((r) => texts(r, 'td'));
    expect(rowsOf('method-settings')).toEqual([['Learning rate', '0.00002']]);
    expect(texts(v.container, '[data-testid="training-data"] p')).toEqual([
      'Initiated by: More training data',
      '403 sentences to train on and 21 test sentences, of 424 checked sentences.',
      '2 test documents. About 10% of the documents are set aside for testing.',
      'Always test: Pear story.',
      'Always train: x-9f2c.',
    ]);
    expect(rowsOf('versions')).toEqual([
      ['Method version', '3'],
      ['Plaid models changed', 'No'],
      ['Plaid models', 'Not known'],
    ]);
    expect(v.container.textContent).not.toContain('History length');
    expect(v.container.textContent).not.toContain('nllb');
    expect(byText(v.container, 'button', 'Copy the full record')).not.toBe(null);
  });

  it('says a failed training failed with no scores, and why, or that no cause was recorded', async () => {
    const v = await mount(project(status({ g1: unit() })), {
      path: '/projects/p1?tab=models&training=r1',
    });
    await settle(v);
    expect(texts(v.container, '[data-testid="training-facts"] > p').slice(1)).toEqual([
      'This training failed and produced no scores.',
      'No cause was recorded.',
    ]);
    expect(v.container.querySelector('[data-testid="scores"]')).toBe(null);
    const failed = {
      ...HISTORY[2],
      failure: 'predicts-nothing',
      trainSentences: 102,
      heldOutSentences: 29,
    };
    const w = await mount(project(status({ g1: unit({ history: [failed] }) })), {
      path: '/projects/p1?tab=models&training=r1',
    });
    await settle(w);
    expect(texts(w.container, '[data-testid="training-facts"] > p').slice(1)).toEqual([
      'This training failed and produced no scores.',
      'Its model proposed no analysis, so it will not be used.',
      'It had 102 sentences to train on and 29 test sentences.',
    ]);
  });

  it('says Success only for a model that beat the one in use or had none, and why another went in or not', async () => {
    const page = async (entry) => {
      const v = await mount(
        project(status({ g1: unit({ history: [{ ...HISTORY[1], ...entry }] }) })),
        {
          path: '/projects/p1?tab=models&training=r2',
        },
      );
      await settle(v);
      const facts = texts(v.container, '[data-testid="training-facts"] > p');
      const why = v.container.querySelector('[data-testid="training-outcome"]');
      return [facts[0], why?.textContent ?? null];
    };
    expect(await page({ outcomeReason: 'first-model' })).toEqual([
      'Success · Test set changed',
      null,
    ]);
    expect(await page({ outcomeReason: 'incumbent-trained-on-held-out' })).toEqual([
      'Put in use · Test set changed',
      'Put in use without a comparison: the model before it was trained on some of the test sentences.',
    ]);
    expect(await page({ outcomeReason: 'incumbent-cannot-load' })).toEqual([
      'Put in use · Test set changed',
      'Put in use without a comparison: the model before it could no longer be loaded.',
    ]);
    expect(await page({ outcome: 'kept-incumbent', outcomeReason: 'not-better' })).toEqual([
      'No improvement · Test set changed',
      'It did not score better than the model then in use, so it will not be used.',
    ]);
    expect(
      await page({ outcome: 'kept-incumbent', outcomeReason: 'incumbent-could-not-be-scored' }),
    ).toEqual([
      'Not used · Test set changed',
      'The model then in use could not be scored to compare with it.',
    ]);
    // Asked for by a person, the page names them.
    const v = await mount(project(status({ g1: unit() })), {
      path: '/projects/p1?tab=models&training=r2',
    });
    await settle(v);
    expect(v.container.querySelector('[data-testid="started-by"]').textContent).toBe(
      'Initiated by: Ana Ruiz',
    );
    // A reason the app does not know: what happened, and no code.
    expect(await page({ outcomeReason: 'someday' })).toEqual([
      'Put in use · Test set changed',
      null,
    ]);
  });

  it('says a training that got no score, or that the model server could not start', async () => {
    const say = async (failure) => {
      const v = await mount(
        project(status({ g1: unit({ history: [{ ...HISTORY[2], failure }] }) })),
        { path: '/projects/p1?tab=models&training=r1' },
      );
      await settle(v);
      return texts(v.container, '[data-testid="training-facts"] > p');
    };
    expect(await say('not-scored')).toEqual([
      'Failed · No score',
      'This training failed and produced no scores.',
      'Its model got no score on the test sentences, so it will not be used.',
    ]);
    expect(
      (await say('not-started')).slice(0, 1).concat((await say('not-started')).slice(-1)),
    ).toEqual(['Failed · Did not start', 'The model server could not start it.']);
  });

  it('says the GPU ran out of memory, or an error with its own line', async () => {
    const oom = { ...HISTORY[2], failure: 'out-of-memory' };
    const v = await mount(project(status({ g1: unit({ history: [oom] }) })), {
      path: '/projects/p1?tab=models&training=r1',
    });
    await settle(v);
    expect(texts(v.container, '[data-testid="training-facts"] > p')).toEqual([
      'Failed · Out of GPU memory',
      'This training failed and produced no scores.',
      'Training ran out of GPU memory.',
    ]);
    const error = {
      ...HISTORY[2],
      failure: 'error',
      failureDetail: 'ValueError: the lexicon has no entry for <unk>',
    };
    const w = await mount(project(status({ g1: unit({ history: [error] }) })), {
      path: '/projects/p1?tab=models&training=r1',
    });
    await settle(w);
    expect(texts(w.container, '[data-testid="training-facts"] > p')).toEqual([
      'Failed · Error',
      'This training failed and produced no scores.',
      'It stopped on an error.',
      'ValueError: the lexicon has no entry for <unk>',
    ]);
  });

  it("opens another training's page in the same tab with nothing of the first's", async () => {
    // A button that goes where a browser's Back or Forward would, in place.
    const Go = ({ to }) => {
      const navigate = useNavigate();
      return (
        <button type="button" data-testid="go" onClick={() => navigate(to)}>
          go
        </button>
      );
    };
    const client = fakeClient({
      answer: (d) =>
        d.action === 'recipe'
          ? { unitId: 'g1', runId: 'r3', rows: [{ group: 'run', key: 'status', value: 'trained' }] }
          : reportAnswer(REPORT_SENTENCES(2))(d),
    });
    const v = await mount(project(status({ g1: unit() })), {
      path: at,
      client,
      extra: <Go to="/projects/p1?tab=models&training=r1" />,
    });
    await settle(v);
    await v.step(async () => byText(v.container, 'button', 'Training details').click());
    await settle(v);
    expect(v.container.querySelector('[data-testid="recipe"]')).not.toBe(null);
    await v.step(async () => v.container.querySelector('[data-testid="go"]').click());
    await settle(v);
    const recipes = all(v.container, 'button').filter((b) => b.textContent === 'Training details');
    expect(recipes).toHaveLength(1);
    expect(recipes[0].getAttribute('aria-expanded')).toBe('false');
    expect(v.container.querySelector('[data-testid="recipe"]')).toBe(null);
    expect(v.container.querySelector('[data-testid="report-sentences"]')).toBe(null);
  });

  it('says no details were recorded without asking for them', async () => {
    const client = fakeClient({ answer: reportAnswer(REPORT_SENTENCES(2)) });
    const v = await mount(project(status({ g1: unit() })), {
      path: '/projects/p1?tab=models&training=r2',
      client,
    });
    await settle(v);
    await v.step(async () => byText(v.container, 'button', 'Training details').click());
    await settle(v);
    expect(v.container.textContent).toContain('No details were recorded for this training.');
    expect(client.messages.requestService.mock.calls.some((c) => c[2].action === 'recipe')).toBe(
      false,
    );
  });

  it('marks a wrong word red, its No analysis too, and labels the rows once, as Analyze does', async () => {
    const words = Array.from({ length: 30 }, (_, i) => ({
      form: `word${i}`,
      expected: { morphemes: `root${i}-suffix`, glosses: `gloss${i}-PL` },
      predicted: i === 0 ? null : { morphemes: `root${i}-suffix`, glosses: `gloss${i}-PL` },
      correct: i !== 0,
    }));
    const sentences = [{ documentId: 'd2', sentenceId: 's0', wrongWords: 1, words }];
    const client = fakeClient({ answer: reportAnswer(sentences) });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    const sentence = v.container.querySelector('[data-sentence="1"]');
    // One wrapping row, its labels its first column, and its start padding
    // the indent of every line after the first.
    const row = sentence.querySelector('[data-line]');
    expect(all(sentence, '[data-line]')).toHaveLength(1);
    expect(row.className).toContain('ps-3.5');
    expect(row.firstElementChild.className).toContain('-ms-3.5');
    expect(row.firstElementChild.textContent).toBe('CorrectModel');
    expect(row.children).toHaveLength(31);
    const none = byText(sentence.querySelector('[data-wrong]'), 'span', 'No analysis');
    expect(none.className).toContain('text-destructive');
  });

  it('marks only the model tier that differs, with a dotted underline and words for a screen reader', async () => {
    const words = [
      {
        form: 'sa',
        expected: { morphemes: 'sa', glosses: '3SG' },
        predicted: { morphemes: 'sa', glosses: 'then' },
        correct: false,
      },
    ];
    const client = fakeClient({
      answer: reportAnswer([{ documentId: 'd2', sentenceId: 's0', wrongWords: 1, words }]),
    });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    const word = v.container.querySelector('[data-wrong]');
    const marked = all(word, '[data-differs]');
    expect(marked.map((m) => m.textContent)).toEqual(['then (Differs from the correct analysis)']);
    expect(marked[0].className).toContain('decoration-dotted');
  });

  it('drops the filter and says so when every analysis matches', async () => {
    const words = [
      {
        form: 'su',
        expected: { morphemes: 'su', glosses: 'water' },
        predicted: { morphemes: 'su', glosses: 'water' },
        correct: true,
      },
    ];
    const answer = reportAnswer([{ documentId: 'd2', sentenceId: 's0', wrongWords: 0, words }]);
    const client = fakeClient({ answer });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    expect(byText(v.container, 'button', 'With a difference')).toBe(null);
    expect(v.container.querySelector('[data-testid="all-match"]').textContent).toBe(
      "In every test sentence, the model's analysis matches the correct one.",
    );
    expect(all(v.container, '[data-sentence]')).toHaveLength(1);
  });

  it('says a refusal during Copy in a plain toast', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const answer = reportAnswer(REPORT_SENTENCES(4));
    const client = fakeClient({
      answer: (d) => {
        if (d.limit === 200) throw new Error('This training has no report.');
        return answer(d);
      },
    });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    await v.step(async () => button(v.container, 'Copy sentences').click());
    await settle(v);
    expect(notifyInfo).toHaveBeenCalledWith('This training has no report.');
    expect(notifyError).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('pages the wrong sentences fifty at a time, and shows all with the toggle', async () => {
    const client = fakeClient({ answer: reportAnswer(REPORT_SENTENCES(130)) });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    const shown = () => all(v.container, '[data-sentence]').length;
    expect(shown()).toBe(50);
    expect(client.messages.requestService.mock.calls[0][2]).toEqual({
      action: 'report',
      runId: 'r3',
      offset: 0,
      limit: 50,
      wrongOnly: true,
    });
    await v.step(async () => button(v.container, 'Show more').click());
    await settle(v);
    expect(shown()).toBe(65);
    expect(button(v.container, 'Show more')).toBe(null);
    const sentence = v.container.querySelector('[data-sentence="1"]');
    expect(sentence.querySelector('a').getAttribute('href')).toBe(
      '/projects/p1/documents/d2?tab=analyze&focusSentence=s1',
    );
    expect(sentence.querySelector('a').textContent).toBe('Pear story, sentence 5');
    expect(sentence.querySelectorAll('[data-wrong]')).toHaveLength(1);

    await v.step(async () => byText(v.container, 'button', 'All').click());
    await settle(v);
    expect(client.messages.requestService.mock.lastCall[2]).toMatchObject({
      offset: 0,
      wrongOnly: false,
    });
    expect(shown()).toBe(50);
  });

  it('copies every page as tab-separated text', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const client = fakeClient({ answer: reportAnswer(REPORT_SENTENCES(420)) });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    await v.step(async () => button(v.container, 'Copy sentences').click());
    await settle(v);
    const copyCalls = client.messages.requestService.mock.calls
      .map((c) => c[2])
      .filter((d) => d.limit === 200);
    expect(copyCalls.map((d) => d.offset)).toEqual([0, 200]);
    const lines = writeText.mock.calls[0][0].split('\n');
    expect(lines[0]).toBe(
      'document\tsentence\tform\tcorrect morphemes\tcorrect glosses\tmodel morphemes\tmodel glosses\twrong',
    );
    // Each sentence by its number in its document.
    expect(lines[1]).toBe('Pear story\t5\tw1\tm1\tg1\t\t\twrong');
    expect(lines[210]).toBe('Pear story\t423\tw419\tm419\tg419\t\t\twrong');
    expect(lines).toHaveLength(1 + 210 + 1);
    expect(notifySuccess).toHaveBeenCalledWith('Copied 210 words.');
  });

  it('keeps the toggle on screen while the other list loads', async () => {
    let hold = null;
    const answer = reportAnswer(REPORT_SENTENCES(6));
    const client = fakeClient({
      answer: (data) =>
        data.wrongOnly === false
          ? new Promise((r) => (hold = () => r(answer(data))))
          : answer(data),
    });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    const all_ = byText(v.container, 'button', 'All');
    await v.step(async () => all_.click());
    await settle(v);
    // The answer is out: the toggle and the list shown so far stay.
    expect(byText(v.container, 'button', 'All')).toBe(all_);
    expect(all(v.container, '[data-sentence]')).toHaveLength(3);
    await v.step(async () => hold());
    await settle(v);
    expect(all(v.container, '[data-sentence]')).toHaveLength(6);
  });

  it("opens the model in use from its line, with the report's score when the trainings no longer list it", async () => {
    const old = { ...MODEL, runId: 'r0', trainedAt: '2026-10-01T03:00:00Z' };
    const client = fakeClient({ answer: reportAnswer(REPORT_SENTENCES(4)) });
    const p = project(status({ g1: unit({ model: old }) }));
    const v = await mount(p, { client });
    await settle(v);
    expect(
      block(v.container).querySelector('[data-testid="model-in-use"] a').getAttribute('href'),
    ).toBe('/projects/p1?tab=models&models=gloss&training=r0');

    const w = await mount(p, { path: '/projects/p1?tab=models&training=r0', client });
    await settle(w);
    expect(w.container.querySelector('h3').textContent).toBe(
      `Training of ${dateTime('2026-10-01T03:00:00Z')}`,
    );
    expect(
      texts(w.container.querySelector('[data-testid="scores"] tbody tr'), 'td').slice(0, 2),
    ).toEqual(['Whole words right', '78 of 96 (81%)']);
    expect(w.container.querySelector('a[href="/projects/p1?tab=models&models=gloss"]')).not.toBe(
      null,
    );
  });

  it("shows the service's refusal of a report", async () => {
    const client = fakeClient({
      answer: () => {
        throw new Error('This training has no report.');
      },
    });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    expect(v.container.querySelector('[data-testid="report-refused"]').textContent).toBe(
      'This training has no report.',
    );
  });
});

describe('the Documents tab', () => {
  const at = '/projects/p1?tab=models&models=documents';
  const channel = () => ({
    unit: 'document',
    heldOutDocuments: ['d2'],
    updatedAt: '2026-12-13T03:30:00Z',
    documents: [
      {
        documentId: 'd1',
        side: 'train',
        override: null,
        eligibleSentences: [{ unitId: 'g1', count: 40 }],
      },
      {
        documentId: 'd2',
        side: 'held-out',
        override: null,
        eligibleSentences: [{ unitId: 'g1', count: 12 }],
      },
    ],
  });
  const rowOf = (v, name) => all(v.container, 'tbody tr').find((r) => r.textContent.includes(name));

  it('lists every document with its side, its setting and its count', async () => {
    const client = fakeClient({ answer: channel });
    const v = await mount(
      project(status({ g1: unit() }), { ...ON, trainedModelsSplit: { d2: 'held-out' } }),
      { path: at, client, canManage: false },
    );
    await settle(v);
    expect(texts(v.container, 'thead th')).toEqual([
      'Name',
      'Used for',
      'Assignment',
      'Checked sentences',
    ]);
    expect(texts(rowOf(v, 'Frog'), 'td')).toEqual(['Frog story', 'Training', 'Automatic', '40']);
    expect(texts(rowOf(v, 'Pear'), 'td')).toEqual([
      'Pear story',
      'TestingChanges at the next training',
      'Always test',
      '12',
    ]);
    // A document the last pass did not count has no count, not a 0.
    expect(texts(rowOf(v, 'New'), 'td')).toEqual([
      'New story',
      'Decided at the next training',
      'Automatic',
      '',
    ]);
    expect(rowOf(v, 'Frog').querySelector('a').getAttribute('href')).toBe(
      '/projects/p1/documents/d1',
    );
  });

  it('names a field split by sentence while the others use the test documents', async () => {
    const client = fakeClient({ answer: channel });
    const units = {
      g1: unit({ heldOutBy: 'document' }),
      g2: unit({ layerId: 'g2', heldOutBy: 'sentence', eligibleSentences: 30 }),
      // No checked sentence: nothing to say of it.
      tr: trUnit({ heldOutBy: 'sentence', eligibleSentences: 0 }),
      // The time-alignment layer counts segments.
      al: spUnit({ heldOutBy: 'sentence', eligibleSentences: 50 }),
    };
    const v = await mount(project(status(units)), { path: at, client });
    await settle(v);
    expect(v.container.querySelector('[data-testid="documents-by-sentence"]').textContent).toBe(
      'Stem gloss: too few checked sentences in the test documents, split by sentence.',
    );
    expect(v.container.querySelector('[data-testid="documents-by-segment"]').textContent).toBe(
      'Transcription: too few checked segments in the test documents, split by segment.',
    );
    expect(v.container.querySelector('[data-testid="documents-intro"]').textContent).toBe(
      'The other fields use the same test documents, whose sentences are kept out of training.',
    );
    // Every field split by sentence: no test documents to speak of.
    const w = await mount(
      project(status({ g1: unit({ heldOutBy: 'sentence' }), g2: unit({ layerId: 'g2' }) })),
      { path: at, client },
    );
    await settle(w);
    expect(w.container.querySelector('[data-testid="documents-intro"]')).toBe(null);
    expect(w.container.querySelector('[data-testid="documents-by-sentence"]').textContent).toBe(
      'Gloss: too few checked sentences in the test documents, split by sentence.',
    );
    // A project split by sentence as a whole says nothing per field.
    const x = await mount(
      project(
        status(
          { g1: unit({ heldOutBy: 'sentence' }) },
          { split: { unit: 'sentence', heldOutDocuments: [] } },
        ),
      ),
      { path: at, client },
    );
    await settle(x);
    expect(x.container.querySelector('[data-testid="documents-by-sentence"]')).toBe(null);
  });

  it('finds a document by part of its name', async () => {
    const client = fakeClient({ answer: channel });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    const search = v.container.querySelector('input[placeholder="Search documents…"]');
    await v.step(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'pEAR');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const rows = all(v.container, 'tbody tr');
    expect(rows.map((r) => texts(r, 'td')[0])).toEqual(['Pear story']);
    // Still set from the row it is found in.
    expect(rows[0].querySelector('[role="radiogroup"], [role="group"]')).not.toBe(null);
  });

  it('gives no counts before any pass placed the documents, rather than zeros', async () => {
    const v = await mount(project(status({ g1: unit() })), {
      path: at,
      client: fakeClient({
        answer: () => ({ unit: null, heldOutDocuments: [], updatedAt: null, documents: [] }),
      }),
    });
    await settle(v);
    expect(texts(v.container, 'thead th')).toEqual(['Name', 'Used for', 'Assignment']);
    expect(texts(rowOf(v, 'Frog'), 'td')).not.toContain('0');
  });

  it('works from the status when the service refuses the documents, with no counts', async () => {
    const v = await mount(project(status({ g1: unit() })), {
      path: at,
      client: fakeClient({
        answer: () => {
          throw new Error('Not now.');
        },
      }),
      canManage: false,
    });
    await settle(v);
    expect(texts(v.container, 'thead th')).toEqual(['Name', 'Used for', 'Assignment']);
    expect(texts(rowOf(v, 'Pear'), 'td')[1]).toBe('Testing');
    expect(texts(rowOf(v, 'Frog'), 'td')[1]).toBe('Decided at the next training');
  });

  it('writes the whole split key from the three-position control', async () => {
    const client = fakeClient({ answer: channel });
    let config = { ...ON, trainedModelsSplit: { d2: 'train' } };
    const update = vi.fn(async () => project(status({ g1: unit() }), config));
    // Each write waits until the test lets it land.
    const landed = [];
    client.projects.setConfig.mockImplementation(
      (_p, _ns, _k, value) =>
        new Promise((resolve) =>
          landed.push(() => {
            config = { ...config, trainedModelsSplit: value };
            resolve();
          }),
        ),
    );
    const v = await mount(project(status({ g1: unit() }), config), { path: at, client, update });
    await settle(v);
    const control = (name) => rowOf(v, name).querySelector('[role="group"]');
    const pressed = (name) =>
      all(control(name), 'button').find((b) => b.getAttribute('aria-pressed') === 'true')
        .textContent;
    expect(pressed('Pear')).toBe('Always train');

    await v.step(async () => byText(control('Frog'), 'button', 'Always test').click());
    // Optimistic: pressed before the write lands.
    expect(pressed('Frog')).toBe('Always test');
    await settle(v);
    expect(client.projects.setConfig).toHaveBeenCalledTimes(1);
    expect(client.projects.setConfig).toHaveBeenLastCalledWith('p1', 'igt', 'trainedModelsSplit', {
      d1: 'held-out',
      d2: 'train',
    });

    // A second change waits for the first write, then builds on it.
    await v.step(async () => byText(control('Pear'), 'button', 'Automatic').click());
    expect(pressed('Pear')).toBe('Automatic');
    expect(client.projects.setConfig).toHaveBeenCalledTimes(1);
    await v.step(async () => landed[0]());
    await settle(v);
    expect(client.projects.setConfig).toHaveBeenCalledTimes(2);
    await v.step(async () => landed[1]());
    await settle(v);
    expect(client.projects.setConfig).toHaveBeenLastCalledWith('p1', 'igt', 'trainedModelsSplit', {
      d1: 'held-out',
    });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('builds the next write on the last one even when the read after it fails', async () => {
    const client = fakeClient({ answer: channel });
    // The project is never read back.
    const update = vi.fn(async () => null);
    const v = await mount(project(status({ g1: unit() })), { path: at, client, update });
    await settle(v);
    const control = (name) => rowOf(v, name).querySelector('[role="group"]');
    await v.step(async () => byText(control('Frog'), 'button', 'Always test').click());
    await settle(v);
    await v.step(async () => byText(control('New'), 'button', 'Always train').click());
    await settle(v);
    expect(client.projects.setConfig).toHaveBeenLastCalledWith('p1', 'igt', 'trainedModelsSplit', {
      d1: 'held-out',
      d3: 'train',
    });
  });

  it('puts the control back and says so when a write fails', async () => {
    const client = fakeClient({ answer: channel });
    client.projects.setConfig.mockRejectedValue(new Error('nope'));
    const v = await mount(project(status({ g1: unit() })), { path: at, client, update: vi.fn() });
    await settle(v);
    const control = () => rowOf(v, 'Frog').querySelector('[role="group"]');
    await v.step(async () => byText(control(), 'button', 'Always test').click());
    await settle(v);
    expect(notifyError).toHaveBeenCalled();
    expect(
      all(control(), 'button').find((b) => b.getAttribute('aria-pressed') === 'true').textContent,
    ).toBe('Automatic');
  });
});

describe('the translation section', () => {
  const at = '/projects/p1?tab=models&models=translation';

  it('comes before Word analysis, with its intro, its model and one card', async () => {
    const v = await mount(project(status({ g1: unit(), tr: trUnit() })), { path: at });
    await settle(v);
    expect(all(v.container, '[role="tab"]').map((t) => t.textContent)).toEqual([
      'Documents',
      'Translation',
      'Word analysis',
    ]);
    expect(v.container.querySelector('[data-testid="task-intro"]').textContent).toBe(
      'A model translates each sentence from its words and glosses. One model is trained for the translation field.',
    );
    expect(v.container.querySelector('[data-testid="model-about"] h3').textContent).toBe('NLLB');
    const b = block(v.container, 'tr');
    expect(b.firstChild.textContent).toContain('Translation field');
    expect(b.querySelector('h3').textContent).toBe('Free translation');
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toBe(
      'Current model: trained Dec 13, 2026 on 58 sentences. On the current 6 test sentences: chrF 41.4 and BLEU 17.0. Scores run from 0 to 100. Higher is better.',
    );
    expect(b.querySelector('[data-testid="next-training"]').textContent).toBe(
      '13 more sentences with a checked translation until the next training.',
    );
  });

  it('lists the trainings with the main score under its name and their reasons', async () => {
    const v = await mount(project(status({ tr: trUnit() })), { path: at, canManage: false });
    const b = block(v.container, 'tr');
    expect(texts(b, 'thead th')).toEqual([
      'Date',
      'Sentences',
      'Test',
      'chrF at training',
      'Result',
      'Initiated by',
    ]);
    expect(all(b, 'tbody tr').map((r) => texts(r, 'td'))).toEqual([
      [
        dateTime('2026-12-13T04:40:00Z'),
        '58',
        '6',
        '41.4',
        'Success · Current model',
        'More training data',
      ],
      [dateTime('2026-12-06T04:30:00Z'), '36', '4', '30.0', 'Success', 'First training'],
    ]);
  });

  it('says a new language as the reason, with no model compared', async () => {
    const changed = {
      ...TR_HISTORY[0],
      runId: 't3',
      startedAt: '2026-12-14T04:00:00Z',
      finishedAt: '2026-12-14T04:40:00Z',
      trigger: 'language-changed',
      outcomeReason: 'language-changed',
      incumbent: undefined,
    };
    const history = [changed, { ...TR_HISTORY[0], inUse: false }, TR_HISTORY[1]];
    const v = await mount(project(status({ tr: trUnit({ history }) })), {
      path: '/projects/p1?tab=models&training=t3',
      client: fakeClient({ answer: trReportAnswer(TR_SENTENCES(1)) }),
    });
    await settle(v);
    // Put in use with no comparison: never Success.
    expect(texts(v.container, '[data-testid="training-facts"] > p')[0]).toBe(
      'Put in use · Current model · Language changed',
    );
    expect(v.container.querySelector('[data-testid="training-outcome"]').textContent).toBe(
      'Put in use without a comparison: the model before it translates into another language.',
    );
    const scores = v.container.querySelector('[data-testid="scores"]');
    expect(all(scores, 'tbody tr').map((r) => texts(r, 'td'))[0]).toEqual([
      'chrF',
      '41.4',
      'Character overlap with the correct translations, from 0 to 100. Higher is better.',
    ]);
  });

  it('says when the model in use translates into a language the field no longer has', async () => {
    const v = await mount(project(status({ tr: trUnit() }), ON, { language: 'fr' }), { path: at });
    const b = block(v.container, 'tr');
    expect(b.querySelector('[data-testid="other-language"]').textContent).toBe(
      "This model translates into English, which is no longer the field's language. It is not used until a model is trained for the field's language.",
    );
    const w = await mount(project(status({ tr: trUnit() }), ON, { language: null }), { path: at });
    expect(block(w.container, 'tr').querySelector('[data-testid="other-language"]')).not.toBe(null);
    const x = await mount(project(status({ tr: trUnit() })), { path: at });
    expect(block(x.container, 'tr').querySelector('[data-testid="other-language"]')).toBe(null);
  });

  it("counts no sentences for a field whose language changed: a model for the field's language is trained at the next training", async () => {
    const v = await mount(project(status({ tr: trUnit() }), ON, { language: 'fr' }), { path: at });
    expect(
      block(v.container, 'tr').querySelector('[data-testid="next-training"]').textContent,
    ).toBe("A model for the field's language is trained at the next training.");
    // A training for the new language failed: no promise.
    const failed = trUnit({ reason: 'training-failed' });
    const w = await mount(project(status({ tr: failed }), ON, { language: 'fr' }), { path: at });
    expect(block(w.container, 'tr').querySelector('[data-testid="next-training"]')).toBe(null);
  });

  it('holds Train now on a field with no language, saying why', async () => {
    const v = await mount(project(status({ tr: trUnit() }), ON, { language: null }), { path: at });
    const train = button(block(v.container, 'tr'), 'Train now');
    expect(train.disabled).toBe(true);
    expect(
      v.container.querySelector(`#${CSS.escape(train.getAttribute('aria-describedby'))}`)
        .textContent,
    ).toContain("This field's language is not set.");
  });

  it('reads the model’s language from its model block, not from the unit', async () => {
    // A pass for French failed: the unit names the field's French, and the
    // model in use is still the English one, which is not served.
    const failed = trUnit({ language: 'fr', reason: 'training-failed' });
    const v = await mount(project(status({ tr: failed }), ON, { language: 'fr' }), { path: at });
    expect(
      block(v.container, 'tr').querySelector('[data-testid="other-language"]').textContent,
    ).toMatch(/^This model translates into English,/);
    // Right after a pass for French that went in: nothing to say.
    const fresh = trUnit({ language: 'fr', model: { ...trUnit().model, language: 'fr' } });
    const w = await mount(project(status({ tr: fresh }), ON, { language: 'fr' }), { path: at });
    expect(block(w.container, 'tr').querySelector('[data-testid="other-language"]')).toBe(null);
    // A model block that names no language says nothing.
    const bare = trUnit({ model: { ...trUnit().model, language: undefined } });
    const x = await mount(project(status({ tr: bare }), ON, { language: 'fr' }), { path: at });
    expect(block(x.container, 'tr').querySelector('[data-testid="other-language"]')).toBe(null);
  });

  it('reads two tags of one language as one, as the model server says (REV-FIX-SERVE L6)', async () => {
    // The field was `en` when the model was trained, and is `eng` now: one language.
    const respelled = trUnit({
      language: 'eng',
      model: { ...trUnit().model, language: 'en', sameLanguage: true },
    });
    const v = await mount(project(status({ tr: respelled }), ON, { language: 'eng' }), {
      path: at,
    });
    expect(block(v.container, 'tr').querySelector('[data-testid="other-language"]')).toBe(null);
    // The server says another language, though the tags look alike to nobody.
    const other = trUnit({
      language: 'eng',
      model: { ...trUnit().model, language: 'en', sameLanguage: false },
    });
    const w = await mount(project(status({ tr: other }), ON, { language: 'eng' }), { path: at });
    expect(block(w.container, 'tr').querySelector('[data-testid="other-language"]')).not.toBe(null);
    // The field changed since the server read it: only the same tag is the same language.
    const x = await mount(project(status({ tr: respelled }), ON, { language: 'fr' }), { path: at });
    expect(block(x.container, 'tr').querySelector('[data-testid="other-language"]')).not.toBe(null);
  });

  it('says the language is missing on a field switched on before the status knows it', async () => {
    const v = await mount(project(status({ tr: trUnit() }), ON, { language: null }), { path: at });
    const b = block(v.container, 'tr');
    expect(b.querySelector('[data-testid="unit-reason"]').textContent).toBe(
      "This field's language is not set. Set language",
    );
    expect(b.querySelector('[data-testid="next-training"]')).toBe(null);
  });

  it('says plainly when the language is missing, with a link', async () => {
    const v = await mount(
      project(
        status({
          tr: trUnit({ state: 'not-enough-data', reason: 'no-language', model: null, history: [] }),
        }),
      ),
      { path: at },
    );
    const line = block(v.container, 'tr').querySelector('[data-testid="unit-reason"]');
    expect(line.textContent).toBe("This field's language is not set. Set language");
    expect(line.querySelector('a').getAttribute('href')).toBe(
      '/projects/p1/annotation?language=Free%20translation',
    );
    expect(block(v.container, 'tr').querySelector('[data-testid="next-training"]')).toBe(null);
  });

  it('says calmly that the model learns a language its base has not seen, while it is the field’s', async () => {
    const tlh = { name: 'NLLB', newLanguage: 'tlh' };
    const v = await mount(
      project(
        status({
          tr: trUnit({
            state: 'not-enough-data',
            reason: 'too-few-sentences',
            language: 'tlh',
            about: tlh,
            model: null,
            history: [],
          }),
        }),
        ON,
        { language: 'tlh' },
      ),
      { path: at },
    );
    const b = block(v.container, 'tr');
    const line = b.querySelector('[data-testid="new-language"]');
    expect(line.textContent).toBe(
      "The translation model learns Klingon (tlh) from this project's translations alone.",
    );
    expect(line.className).toContain('text-muted-foreground');
    expect(b.querySelector('[data-testid="unit-reason"]')).toBe(null);
    // A code no list names shows as it is.
    const lez = { name: 'NLLB', newLanguage: 'lezg1247' };
    const w = await mount(
      project(status({ tr: trUnit({ language: 'lezg1247', about: lez }) }), ON, {
        language: 'lezg1247',
      }),
      { path: at },
    );
    expect(block(w.container, 'tr').querySelector('[data-testid="new-language"]').textContent).toBe(
      "The translation model learns lezg1247 from this project's translations alone.",
    );
    // The field's language changed since the last pass, or the base knows it: nothing.
    const x = await mount(project(status({ tr: trUnit({ about: tlh }) })), { path: at });
    expect(block(x.container, 'tr').querySelector('[data-testid="new-language"]')).toBe(null);
    const y = await mount(project(status({ tr: trUnit() })), { path: at });
    expect(block(y.container, 'tr').querySelector('[data-testid="new-language"]')).toBe(null);
  });

  it('offers no Train now on a translation field that is off', async () => {
    const v = await mount(
      project(status({ g1: unit(), tr: trUnit({ state: 'off' }) }), {
        trainedModels: { fields: { g1: true } },
      }),
      { path: at },
    );
    await settle(v);
    expect(button(block(v.container, 'tr'), 'Train now')).toBe(null);
    expect(block(v.container, 'tr').querySelector('[data-testid="training-off"]').textContent).toBe(
      'Training is off for this field.',
    );
  });

  it('shows no translation section where the project has no such field', async () => {
    const p = project(status({ g1: unit(), tr: trUnit() }));
    p.textLayers[0].tokenLayers.shift();
    const v = await mount(p, { path: at });
    expect(all(v.container, '[role="tab"]').map((t) => t.textContent)).toEqual([
      'Documents',
      'Word analysis',
    ]);
  });
});

// A translation report of `n` sentences, the second of each pair with no
// glosses and no prediction.
const TR_SENTENCES = (n) =>
  Array.from({ length: n }, (_, i) => ({
    documentId: 'd2',
    sentenceId: `ts${i}`,
    position: i + 1,
    source: `ev ${i}`,
    glosses: i % 2 ? null : `house ${i}`,
    reference: `it comes home ${i}`,
    prediction: i % 2 ? '' : `he comes home ${i}`,
    chrf: i % 2 ? 0 : 63.25,
  }));
const trReportAnswer =
  (sentences) =>
  ({ offset = 0, limit = 50 }) => {
    const page = sentences.slice(offset, offset + limit);
    const end = offset + page.length;
    return {
      unitId: 'tr',
      runId: 't2',
      task: 'translation',
      heldOutSentences: sentences.length,
      scores: TR_SCORES,
      total: sentences.length,
      offset,
      nextOffset: end < sentences.length ? end : null,
      sentences: page,
    };
  };

describe("a translation training's page", () => {
  const at = '/projects/p1?tab=models&training=t2';

  it('shows the facts, every score with the model then in use, and an unknown score by its key', async () => {
    const client = fakeClient({ answer: trReportAnswer(TR_SENTENCES(2)) });
    const v = await mount(project(status({ tr: trUnit() })), { path: at, client });
    await settle(v);
    expect(texts(v.container, '[data-testid="training-facts"] > p')).toEqual([
      'Success · Current model · More training data',
      'Trained on 58 sentences, scored on 6 test sentences.',
    ]);
    const scores = v.container.querySelector('[data-testid="scores"]');
    expect(all(scores, 'tbody tr').map((r) => texts(r, 'td'))).toEqual([
      [
        'chrF',
        '41.4',
        '30.0',
        'Character overlap with the correct translations, from 0 to 100. Higher is better.',
      ],
      [
        'BLEU',
        '17.0',
        '',
        'Word overlap with the correct translations, from 0 to 100. Higher is better.',
      ],
      ['ter', '55.5', '', ''],
    ]);
    expect(
      v.container.querySelector('a[href="/projects/p1?tab=models&models=translation"]').textContent,
    ).toContain('Translation');
  });

  it('lists every held-out sentence with no filter and no mix-ups, and never in red', async () => {
    const client = fakeClient({ answer: trReportAnswer(TR_SENTENCES(70)) });
    const v = await mount(project(status({ tr: trUnit() })), { path: at, client });
    await settle(v);
    expect(client.messages.requestService.mock.calls[0][2]).toEqual({
      action: 'report',
      runId: 't2',
      offset: 0,
      limit: 50,
      wrongOnly: false,
    });
    expect(byText(v.container, 'button', 'All')).toBe(null);
    expect(v.container.querySelector('[data-testid="mix-ups"]')).toBe(null);
    expect(all(v.container, '[data-sentence]')).toHaveLength(50);
    const first = v.container.querySelector('[data-sentence="1"]');
    expect(first.querySelector('a').textContent).toBe('Pear story, sentence 1');
    expect(first.querySelector('a').getAttribute('href')).toBe(
      '/projects/p1/documents/d2?tab=analyze&focusSentence=ts0',
    );
    expect(first.querySelector('[data-testid="sentence-chrf"]').textContent).toBe('chrF 63.3');
    expect(all(first, '[data-part]').map((p) => texts(p, 'dt'))).toEqual([
      [],
      ['Correct'],
      ['Model'],
    ]);
    // Each word over its gloss, after the label column.
    const columns = all(first, '[data-testid="glossed-words"] > div');
    expect(columns.map((c) => texts(c, 'span'))).toEqual([
      ['Sentence'],
      ['ev', 'house'],
      ['0', '0'],
    ]);
    const second = v.container.querySelector('[data-sentence="2"]');
    expect(all(second, '[data-part]').map((p) => texts(p, 'dt, dd'))).toEqual([
      ['Sentence', 'ev 1'],
      ['Correct', 'it comes home 1'],
      ['Model', 'No translation'],
    ]);
    expect(v.container.querySelector('[data-testid="report-sentences"] .text-destructive')).toBe(
      null,
    );
    await v.step(async () => button(v.container, 'Show more').click());
    await settle(v);
    expect(all(v.container, '[data-sentence]')).toHaveLength(70);
  });

  it('aligns the glosses under the words only where they pair up, a ? gloss empty', async () => {
    const sentences = [
      { source: 'kedi geliyor', glosses: 'cat come-PROG' },
      { source: 'kedi ? geliyor', glosses: 'cat ? come-PROG' },
      { source: 'kedi geliyor', glosses: 'cat come PROG' },
      { source: 'kedi geliyor', glosses: null },
    ].map((x, i) => ({ ...TR_SENTENCES(1)[0], sentenceId: `s${i}`, ...x }));
    const client = fakeClient({ answer: trReportAnswer(sentences) });
    const v = await mount(project(status({ tr: trUnit() })), { path: at, client });
    await settle(v);
    const cols = (n) =>
      all(
        v.container.querySelector(`[data-sentence="${n}"]`),
        '[data-testid="glossed-words"] > div',
      )
        .slice(1)
        .map((c) => texts(c, 'span'));
    expect(cols(1)).toEqual([
      ['kedi', 'cat'],
      ['geliyor', 'come-PROG'],
    ]);
    expect(cols(2)).toEqual([
      ['kedi', 'cat'],
      ['?', ''],
      ['geliyor', 'come-PROG'],
    ]);
    for (const n of [3, 4]) {
      const s = v.container.querySelector(`[data-sentence="${n}"]`);
      expect(cols(n)).toEqual([]);
      expect(texts(s.querySelector('[data-part="source"]'), 'dd')).toEqual(['kedi geliyor']);
      expect(s.textContent).not.toContain('cat');
    }
  });

  it('copies every sentence as tab-separated text', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const client = fakeClient({ answer: trReportAnswer(TR_SENTENCES(250)) });
    const v = await mount(project(status({ tr: trUnit() })), { path: at, client });
    await settle(v);
    await v.step(async () => button(v.container, 'Copy sentences').click());
    await settle(v);
    const lines = writeText.mock.calls[0][0].split('\n');
    expect(lines[0]).toBe(
      'document\tsentence\tsource\tglosses\tcorrect translation\tmodel translation\tchrF',
    );
    expect(lines[1]).toBe('Pear story\t1\tev 0\thouse 0\tit comes home 0\the comes home 0\t63.3');
    expect(lines[2]).toBe('Pear story\t2\tev 1\t\tit comes home 1\t\t0.0');
    expect(lines).toHaveLength(1 + 250 + 1);
    expect(notifySuccess).toHaveBeenCalledWith('Copied 250 sentences.');
  });

  it('reads a run the status no longer lists by its report', async () => {
    const client = fakeClient({ answer: trReportAnswer(TR_SENTENCES(3)) });
    const v = await mount(project(status({ tr: trUnit() })), {
      path: '/projects/p1?tab=models&training=gone',
      client,
    });
    await settle(v);
    expect(byText(v.container, 'button', 'All')).toBe(null);
    expect(all(v.container, '[data-sentence]')).toHaveLength(3);
    expect(
      all(v.container, '[data-testid="scores"] tbody tr').map((r) => texts(r, 'td')[0]),
    ).toEqual(['chrF', 'BLEU']);
  });
});

// A speech-to-text unit, the eleventh revision's shape: the time-alignment
// layer's, counting segments, scored by CER and WER as fractions, lower
// better.
const SP_SCORES = [
  { key: 'cer', value: 0.183 },
  { key: 'wer', value: 0.472 },
];
const SP_HISTORY = [
  {
    runId: 's2',
    plugin: 'mms',
    startedAt: '2026-12-13T05:00:00Z',
    finishedAt: '2026-12-13T05:40:00Z',
    trigger: 'grew',
    outcome: 'promoted',
    outcomeReason: 'better',
    eligibleSentences: 412,
    split: 'document',
    trainSentences: 371,
    heldOutSentences: 41,
    scores: SP_SCORES,
    incumbent: { runId: 's1', scores: [{ key: 'cer', value: 0.251 }] },
    inUse: true,
    canUse: false,
    report: true,
    recipe: true,
  },
];
const spUnit = (extra = {}) => ({
  task: 'speech-to-text',
  layerId: 'al',
  state: 'ready',
  mainScore: 'cer',
  mainScoreBetter: 'lower',
  eligibleSentences: 412,
  minimumSentences: 100,
  nextTrainingSentences: 495,
  about: { name: 'MMS', description: 'Transcribes speech.', licence: 'CC-BY-NC 4.0' },
  model: {
    runId: 's2',
    serviceId: 'trained-al',
    plugin: 'mms',
    trainedAt: '2026-12-13T05:40:00Z',
    trainSentences: 371,
    heldOutSentences: 41,
    split: 'document',
    scores: SP_SCORES,
  },
  history: SP_HISTORY,
  ...extra,
});
const SP_ON = { trainedModels: { fields: { al: true, g1: true } } };

describe('the speech-to-text section', () => {
  const at = '/projects/p1?tab=models&models=speech-to-text';

  it('comes first among the models, for the time-alignment layer only', async () => {
    const v = await mount(
      project(
        status({ g1: unit(), tr: trUnit(), al: spUnit(), s: spUnit({ layerId: 's' }) }),
        SP_ON,
      ),
      { path: at },
    );
    expect(texts(v.container, '[role="tab"]')).toEqual([
      'Documents',
      'Speech-to-text',
      'Translation',
      'Word analysis',
    ]);
    expect(all(v.container, '[data-unit-id]').map((b) => b.getAttribute('data-unit-id'))).toEqual([
      'al',
    ]);
  });

  it('has no unit without a time-alignment layer', async () => {
    const p = project(status({ g1: unit(), al: spUnit() }), SP_ON);
    p.textLayers[0].tokenLayers = p.textLayers[0].tokenLayers.filter((l) => l.id !== 'al');
    const v = await mount(p, { path: at });
    expect(texts(v.container, '[role="tab"]')).toEqual(['Documents', 'Word analysis']);
  });

  it('shows the model, the card in segments and its scores as percentages, lower better', async () => {
    const v = await mount(project(status({ al: spUnit() }), SP_ON), { path: at });
    await settle(v);
    expect(v.container.querySelector('[data-testid="task-intro"]').textContent).toBe(
      "A model transcribes each segment of a recording. One model is trained for the project's segments.",
    );
    expect(v.container.querySelector('[data-testid="model-licence"]').textContent).toBe(
      'Licence: CC-BY-NC 4.0',
    );
    const b = block(v.container, 'al');
    expect(b.querySelector('h3').textContent).toBe('Transcription');
    expect(b.querySelector('.text-xs').textContent).toBe('Segments');
    expect(b.querySelector('[role="switch"]').getAttribute('aria-label')).toBe(
      'Train a model for Transcription',
    );
    expect(b.querySelector('[data-unit-state]')).toBe(null);
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toMatch(
      / on 371 segments\. On the current 41 test segments: character error rate \(CER\) 18\.3% and word error rate \(WER\) 47\.2%\. Lower is better\.$/,
    );
    expect(b.querySelector('[data-testid="model-in-use"] a').textContent).toMatch(
      /^Current model: trained .* on 371 segments\.$/,
    );
    expect(b.querySelector('[data-testid="next-training"]').textContent).toBe(
      '83 more checked segments until the next training.',
    );
    expect(v.container.querySelector('[data-testid="switch-note"]').textContent).toBe(
      'Switching it on starts its training, after any training under way.',
    );
    const table = b.querySelector('table');
    expect(texts(table, 'thead th').slice(1, 4)).toEqual(['Segments', 'Test', 'CER at training']);
    expect(texts(table, 'tbody tr td').slice(1, 6)).toEqual([
      '371',
      '41',
      '18.3%',
      'Success · Current model',
      'More training data',
    ]);
  });

  it('counts segments under the minimum, and says so when it is off', async () => {
    const v = await mount(
      project(status({ al: spUnit({ eligibleSentences: 40, model: null, history: [] }) }), SP_ON),
      { path: at },
    );
    await settle(v);
    expect(
      block(v.container, 'al').querySelector('[data-testid="next-training"]').textContent,
    ).toBe('60 more checked segments before the first training.');
    const w = await mount(project(status({ al: spUnit() }), ON), { path: at });
    await settle(w);
    expect(block(w.container, 'al').querySelector('[data-testid="training-off"]').textContent).toBe(
      'Training is off.',
    );
  });

  it('writes the switch under the layer id', async () => {
    const client = fakeClient();
    const v = await mount(project(status({ al: spUnit() }), ON), { path: at, client });
    await settle(v);
    await v.step(async () => block(v.container, 'al').querySelector('[role="switch"]').click());
    await settle(v);
    const written = client.projects.setConfig.mock.calls.at(-1);
    expect(JSON.stringify(written)).toContain('"al":true');
  });
});

const SP_SEGMENTS = [
  {
    documentId: 'd2',
    segmentId: 'seg1',
    start: 12.48,
    end: 75.02,
    reference: 'ev geliyor',
    prediction: 'ev geliyo',
    cer: 0.1,
  },
  {
    documentId: 'd1',
    segmentId: 'seg2',
    start: 1,
    end: 2,
    reference: 'su',
    prediction: '',
    cer: 1,
  },
  {
    documentId: 'd1',
    segmentId: 'seg3',
    start: 3,
    end: 4,
    reference: 'kedi su',
    prediction: 'kedi  zu',
    cer: 0.286,
  },
];
const spReportAnswer = () => ({
  unitId: 'al',
  runId: 's2',
  task: 'speech-to-text',
  heldOutSegments: 3,
  scores: SP_SCORES,
  total: 3,
  offset: 0,
  nextOffset: null,
  segments: SP_SEGMENTS,
});

describe("a speech-to-text training's page", () => {
  const at = '/projects/p1?tab=models&training=s2';

  it('shows the facts in segments and the scores as percentages, with the model then in use', async () => {
    const client = fakeClient({ answer: spReportAnswer });
    const v = await mount(project(status({ al: spUnit() }), SP_ON), { path: at, client });
    await settle(v);
    expect(texts(v.container, '[data-testid="training-facts"] > p')).toEqual([
      'Success · Current model · More training data',
      'Trained on 371 segments, scored on 41 test segments.',
    ]);
    const scores = v.container.querySelector('[data-testid="scores"]');
    expect(all(scores, 'tbody tr').map((r) => texts(r, 'td').slice(0, 3))).toEqual([
      ['CER', '18.3%', '25.1%'],
      ['WER', '47.2%', ''],
    ]);
    expect(texts(scores, 'tbody tr td')[3]).toContain('Lower is better.');
  });

  it('lists each segment with its document and times, the two texts, the differences and its CER', async () => {
    const client = fakeClient({ answer: spReportAnswer });
    const v = await mount(project(status({ al: spUnit() }), SP_ON), { path: at, client });
    await settle(v);
    const first = v.container.querySelector('[data-segment="1"]');
    const link = first.querySelector('a');
    expect(link.textContent).toBe('Pear story, 0:12.5–1:15.0');
    expect(link.getAttribute('href')).toBe('/projects/p1/documents/d2?tab=media');
    expect(first.querySelector('[data-testid="segment-cer"]').textContent).toBe('CER 10.0%');
    expect(all(first, '[data-part]').map((p) => texts(p, 'dt'))).toEqual([['Correct'], ['Model']]);
    expect(v.container.querySelector('[data-testid="diff-legend"]').textContent).toBe(
      'Red: left out by the model. Green: added by the model.',
    );
    expect(texts(first, '[data-part="reference"] dd')).toEqual(['ev geliyor (left out)']);
    const left = first.querySelector('[data-part="reference"] mark');
    expect([left.getAttribute('data-changed'), left.title, left.className]).toEqual([
      'left-out',
      'left out',
      expect.stringContaining('text-destructive'),
    ]);
    expect(texts(first, '[data-part="prediction"] mark')).toEqual([]);
    // A replaced character is red on Correct and green on Model, and an
    // added space is marked like any character.
    const third = v.container.querySelector('[data-segment="3"]');
    const marks = (part) =>
      all(third, `[data-part="${part}"] mark`).map((m) => [
        m.firstChild.textContent,
        m.getAttribute('data-changed'),
      ]);
    expect(marks('reference')).toEqual([['s', 'left-out']]);
    expect(marks('prediction')).toEqual([
      [' ', 'added'],
      ['z', 'added'],
    ]);
    expect(third.querySelector('[data-part="prediction"] mark').className).toContain(
      'text-success-foreground',
    );
    const second = v.container.querySelector('[data-segment="2"]');
    expect(texts(second, '[data-part="prediction"] dd')).toEqual(['No transcription']);
    expect(byText(v.container, 'button', 'All')).toBe(null);
  });
});

// A speech-to-text training scored with case ignored too.
const SP_CASE = [
  { key: 'cer', value: 0.121 },
  { key: 'wer', value: 0.305 },
];
const spCaseUnit = () =>
  spUnit({
    model: { ...spUnit().model, scoresIgnoringCase: SP_CASE },
    history: [
      {
        ...SP_HISTORY[0],
        scoresIgnoringCase: SP_CASE,
        incumbent: {
          runId: 's1',
          scores: [{ key: 'cer', value: 0.251 }],
          scoresIgnoringCase: [{ key: 'cer', value: 0.2 }],
        },
      },
    ],
  });
const SP_CASE_SEGMENTS = [
  {
    documentId: 'd1',
    segmentId: 'seg4',
    start: 5,
    end: 6,
    reference: 'Kafo nu',
    prediction: 'kafo nu',
    cer: 0.143,
    cerIgnoringCase: 0,
  },
  {
    documentId: 'd1',
    segmentId: 'seg5',
    start: 7,
    end: 8,
    reference: 'Su',
    prediction: 'zu',
    cer: 0.5,
    cerIgnoringCase: 0.5,
  },
];
// One segment a page, so that the second comes by Show more.
const spCaseAnswer = ({ offset = 0 } = {}) => ({
  ...spReportAnswer(),
  scoresIgnoringCase: SP_CASE,
  total: SP_CASE_SEGMENTS.length,
  offset,
  nextOffset: offset + 1 < SP_CASE_SEGMENTS.length ? offset + 1 : null,
  segments: SP_CASE_SEGMENTS.slice(offset, offset + 1),
});

describe('Ignore case on speech-to-text scores', () => {
  const at = '/projects/p1?tab=models&training=s2';
  const rows = (v) =>
    all(v.container.querySelector('[data-testid="scores"]'), 'tbody tr').map((r) =>
      texts(r, 'td').slice(0, 3),
    );
  const marks = (v, n) =>
    all(v.container.querySelector(`[data-segment="${n}"]`), 'mark').map(
      (m) => m.firstChild.textContent,
    );
  const segmentCer = (v, n) =>
    v.container.querySelector(`[data-segment="${n}"] [data-testid="segment-cer"]`).textContent;
  const box = (v) => v.container.querySelector('[data-testid="ignore-case"]');
  const tick = async (v) => {
    await v.step(async () => box(v).click());
    await settle(v);
  };
  const more = async (v) => {
    await v.step(async () => button(v.container, 'Show more').click());
    await settle(v);
  };

  it('has no checkbox for a training scored before those scores were recorded', async () => {
    localStorage.setItem('plaid_igt_models_ignore_case', 'true');
    const client = fakeClient({ answer: spReportAnswer });
    const v = await mount(project(status({ al: spUnit() }), SP_ON), { path: at, client });
    await settle(v);
    expect(box(v)).toBe(null);
    expect(rows(v)[0]).toEqual(['CER', '18.3%', '25.1%']);
    expect(segmentCer(v, 1)).toBe('CER 10.0%');
  });

  it('is off by default, and ticked shows the scores, marks and copy with case ignored, remembered', async () => {
    const client = fakeClient({ answer: spCaseAnswer });
    const v = await mount(project(status({ al: spCaseUnit() }), SP_ON), { path: at, client });
    await settle(v);
    expect(box(v).closest('label').textContent).toBe('Ignore case');
    expect(box(v).checked).toBe(false);
    expect(rows(v)).toEqual([
      ['CER', '18.3%', '25.1%'],
      ['WER', '47.2%', ''],
    ]);
    expect(segmentCer(v, 1)).toBe('CER 14.3%');
    expect(marks(v, 1)).toEqual(['K', 'k']);

    await tick(v);
    expect(box(v).checked).toBe(true);
    expect(rows(v)).toEqual([
      ['CER', '12.1%', '20.0%'],
      ['WER', '30.5%', ''],
    ]);
    expect(segmentCer(v, 1)).toBe('CER 0.0%');
    expect(marks(v, 1)).toEqual([]);
    expect(texts(v.container.querySelector('[data-segment="1"]'), 'dd')).toEqual([
      'Kafo nu',
      'kafo nu',
    ]);
    expect(localStorage.getItem('plaid_igt_models_ignore_case')).toBe('true');

    // The next page comes with case ignored too, and a difference beyond case
    // is still marked.
    await more(v);
    expect(segmentCer(v, 2)).toBe('CER 50.0%');
    expect(marks(v, 2)).toEqual(['S', 'z']);

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await v.step(async () => button(v.container, 'Copy segments').click());
    await settle(v);
    const cers = (text) =>
      text
        .trim()
        .split('\n')
        .slice(1)
        .map((l) => l.split('\t').at(-1));
    expect(cers(writeText.mock.calls[0][0])).toEqual(['0.0', '50.0']);
    await tick(v);
    await v.step(async () => button(v.container, 'Copy segments').click());
    await settle(v);
    expect(cers(writeText.mock.calls[1][0])).toEqual(['14.3', '50.0']);
  });

  it('leaves the Models tab card and trainings table on the strict scores while ticked', async () => {
    localStorage.setItem('plaid_igt_models_ignore_case', 'true');
    const v = await mount(project(status({ al: spCaseUnit() }), SP_ON), {
      path: '/projects/p1?tab=models&models=speech-to-text',
    });
    await settle(v);
    const b = block(v.container, 'al');
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toMatch(
      /character error rate \(CER\) 18\.3% and word error rate \(WER\) 47\.2%/,
    );
    expect(texts(b.querySelector('table'), 'tbody tr td')[3]).toBe('18.3%');
    expect(box(v)).toBe(null);
  });

  it('shows no comparison value where the model then in use has no scores with case ignored', async () => {
    localStorage.setItem('plaid_igt_models_ignore_case', 'true');
    const unit = spCaseUnit();
    unit.history[0].incumbent = { runId: 's1', scores: SP_SCORES };
    const client = fakeClient({ answer: spCaseAnswer });
    const v = await mount(project(status({ al: unit }), SP_ON), { path: at, client });
    await settle(v);
    expect(rows(v)).toEqual([
      ['CER', '12.1%', ''],
      ['WER', '30.5%', ''],
    ]);
  });

  it('has the checkbox on the page of a run the status no longer lists, by its report', async () => {
    const client = fakeClient({ answer: spCaseAnswer });
    const v = await mount(project(status({ al: spCaseUnit() }), SP_ON), {
      path: '/projects/p1?tab=models&training=gone',
      client,
    });
    await settle(v);
    expect(box(v).checked).toBe(false);
    expect(rows(v)[0].slice(0, 2)).toEqual(['CER', '18.3%']);
    await tick(v);
    expect(rows(v)[0].slice(0, 2)).toEqual(['CER', '12.1%']);
    expect(segmentCer(v, 1)).toBe('CER 0.0%');
  });

  it("has no checkbox and changes nothing on a translation training's page", async () => {
    localStorage.setItem('plaid_igt_models_ignore_case', 'true');
    const client = fakeClient({
      answer: (d) => ({ ...trReportAnswer(TR_SENTENCES(2))(d), scoresIgnoringCase: SP_CASE }),
    });
    const unit = trUnit({
      history: [
        { ...TR_HISTORY[0], scoresIgnoringCase: [{ key: 'chrf', value: 99 }] },
        ...TR_HISTORY.slice(1),
      ],
    });
    const v = await mount(project(status({ tr: unit })), {
      path: '/projects/p1?tab=models&training=t2',
      client,
    });
    await settle(v);
    expect(box(v)).toBe(null);
    expect(rows(v)[0]).toEqual(['chrF', '41.4', '30.0']);
  });
});

describe("a gloss model's baseline", () => {
  const BASELINE = {
    baselineCorrectWords: 52,
    baselineUnansweredWords: 30,
    correctOnBaselineUnansweredWords: 18,
  };

  it('shows the baseline and the model on the words it cannot answer on the card', async () => {
    const v = await mount(project(status({ g1: unit({ model: { ...MODEL, ...BASELINE } }) })));
    await settle(v);
    const b = block(v.container);
    expect(b.querySelector('[data-testid="baseline"]').textContent).toBe(
      'Most frequent analysis: 52 of 96 words correct (54%). On the 30 words with no most frequent analysis, this model has 18 correct (60%).',
    );
    // No paragraph explains the rule on the card: the guide does.
    expect(b.querySelector('[data-testid="baseline-definition"]')).toBe(null);
    // Its score line is as before, and nothing warns of a model under the baseline.
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toBe(
      'Current model: trained Dec 13, 2026 on 403 sentences. On the current 21 test sentences it analyzes 78 of 96 words correctly (81%). Higher is better.',
    );
  });

  it('leaves out the words the baseline cannot answer when there are none', async () => {
    const model = {
      ...MODEL,
      ...BASELINE,
      baselineUnansweredWords: 0,
      correctOnBaselineUnansweredWords: 0,
    };
    const v = await mount(project(status({ g1: unit({ model }) })));
    await settle(v);
    expect(block(v.container).querySelector('[data-testid="baseline"]').textContent).toBe(
      'Most frequent analysis: 52 of 96 words correct (54%).',
    );
  });

  it('shows no baseline for a model trained before baselines were recorded', async () => {
    const v = await mount(project(status({ g1: unit() })));
    await settle(v);
    const b = block(v.container);
    expect(b.querySelector('[data-testid="baseline"]')).toBe(null);
    expect(b.querySelector('[data-testid="baseline-definition"]')).toBe(null);
  });

  it("shows both figures as rows of a training's scores, the model then in use's beside them", async () => {
    const history = [
      {
        ...HISTORY[0],
        ...BASELINE,
        incumbent: { ...HISTORY[0].incumbent, baselineCorrectWords: 50 },
      },
      ...HISTORY.slice(1),
    ];
    const v = await mount(project(status({ g1: unit({ history }) })), {
      path: '/projects/p1?tab=models&training=r3',
    });
    await settle(v);
    const row = (key) =>
      [...v.container.querySelectorAll(`[data-metric="${key}"] td`)].map((td) => td.textContent);
    expect(row('baselineCorrectWords')).toEqual([
      'Most frequent analysis: whole words right',
      '52 of 96 (54%)',
      '50 of 96 (52%)',
      'Words right when each word gets the analysis its form has most often in the training sentences, none when two tie or the form is new. Higher is better.',
    ]);
    expect(row('correctOnBaselineUnansweredWords')).toEqual([
      'Model right where there is no most frequent analysis',
      '18 of 30 (60%)',
      '',
      'Of the words whose form is new or whose analyses tie in the training sentences, those the model analyzes right. Higher is better.',
    ]);
    // The whole-word count stays first, the baseline after it.
    const keys = [...v.container.querySelectorAll('[data-metric]')].map((r) => r.dataset.metric);
    expect(keys.slice(0, 3)).toEqual([
      'heldOutCorrectWords',
      'baselineCorrectWords',
      'correctOnBaselineUnansweredWords',
    ]);
  });

  it('shows no baseline rows for a training scored before baselines were recorded', async () => {
    const v = await mount(project(status({ g1: unit() })), {
      path: '/projects/p1?tab=models&training=r3',
    });
    await settle(v);
    expect(v.container.querySelector('[data-metric="baselineCorrectWords"]')).toBe(null);
    expect(v.container.querySelector('[data-metric="correctOnBaselineUnansweredWords"]')).toBe(
      null,
    );
  });
});

describe('the Tagging section', () => {
  const at = '/projects/p1?tab=models&models=tag';
  const TAG_ON = { trainedModels: { fields: { pos: true } } };
  const TAG_HISTORY = [
    {
      runId: 'k1',
      plugin: 'crf',
      startedAt: '2026-12-13T05:00:00Z',
      finishedAt: '2026-12-13T05:00:09Z',
      trigger: 'no-model',
      outcome: 'promoted',
      outcomeReason: 'first-model',
      trainSentences: 120,
      heldOutSentences: 12,
      heldOutWords: 80,
      heldOutCorrectWords: 72,
      baselineCorrectWords: 60,
      baselineWords: 75,
      baselineUnansweredWords: 10,
      correctOnBaselineUnansweredWords: 7,
      inUse: true,
      canUse: false,
      report: true,
      recipe: true,
    },
  ];
  const tagUnit = (extra = {}) => ({
    task: 'tag',
    layerId: 'pos',
    level: 'word',
    state: 'ready',
    eligibleSentences: 132,
    minimumSentences: 10,
    nextTrainingSentences: 150,
    about: { name: 'CRF tagger' },
    model: {
      runId: 'k1',
      serviceId: 'trained-pos',
      plugin: 'crf',
      trainedAt: '2026-12-13T05:00:09Z',
      trainSentences: 120,
      heldOutSentences: 12,
      wordAccuracy: 0.9,
      heldOutWords: 80,
      heldOutCorrectWords: 72,
      baselineCorrectWords: 60,
      baselineWords: 75,
      baselineUnansweredWords: 10,
      correctOnBaselineUnansweredWords: 7,
    },
    history: TAG_HISTORY,
    ...extra,
  });
  // The project with a word field POS and a morpheme field also named POS.
  const tagProject = (st, igt = TAG_ON) => {
    const p = project(st, igt);
    p.textLayers[0].tokenLayers.splice(1, 0, {
      id: 'w',
      config: { plaid: { role: 'word' } },
      spanLayers: [{ id: 'pos', name: 'POS', config: { igt: { scope: 'Word' } } }],
    });
    p.textLayers[0].tokenLayers
      .find((l) => l.id === 'm')
      .spanLayers.push({ id: 'mpos', name: 'POS', config: { igt: { scope: 'Morpheme' } } });
    return p;
  };
  const tagReport = (data) =>
    data.action === 'report'
      ? {
          task: 'tag',
          runId: 'k1',
          heldOutWords: 80,
          heldOutCorrectWords: 72,
          heldOutSentences: 12,
          wrongSentences: 1,
          total: 1,
          mixUps: [{ expected: '', predicted: 'N', count: 1 }],
          sentences: [
            {
              documentId: 'd2',
              sentenceId: 's1',
              position: 4,
              words: [
                { form: 'the', expected: 'DET', predicted: 'DET', correct: true },
                { form: 'oh', expected: '', predicted: 'N', correct: false },
                { form: 'ah', expected: '', predicted: '', correct: true, counted: false },
              ],
            },
          ],
          nextOffset: null,
        }
      : {};

  it('is the last task tab, one card per field the status names, all off at first', async () => {
    const v = await mount(
      tagProject(
        status({
          g1: unit(),
          pos: tagUnit(),
          mpos: tagUnit({ layerId: 'mpos', level: 'morpheme', model: null, history: [] }),
        }),
        {},
      ),
      { path: at },
    );
    expect(texts(v.container, '[role="tab"]')).toEqual(['Documents', 'Word analysis', 'Tagging']);
    expect(v.container.querySelector('[data-testid="task-intro"]').textContent).toBe(
      'A model gives each word or morpheme a value in one field. One model is trained for each word field and each morpheme field other than the gloss fields.',
    );
    const cards = all(v.container, '[data-unit-id]');
    expect(cards.map((b) => b.getAttribute('data-unit-id'))).toEqual(['pos', 'mpos']);
    // Two fields of one name read apart by their level.
    expect(
      cards.map((b) => [
        texts(b, '[data-testid="unit-label"]')[0],
        b.querySelector('h3').textContent,
      ]),
    ).toEqual([
      ['Word field', 'POS'],
      ['Morpheme field', 'POS'],
    ]);
    expect(
      cards.map((b) => b.querySelector('[role="switch"]').getAttribute('aria-checked')),
    ).toEqual(['false', 'false']);
  });

  it('names the level of a field in the Documents tab, so two fields of one name read apart', async () => {
    const client = fakeClient({
      answer: () => ({
        unit: 'document',
        heldOutDocuments: ['d2'],
        updatedAt: '2026-12-13T03:30:00Z',
        documents: [],
      }),
    });
    const v = await mount(
      tagProject(
        status({
          pos: tagUnit({ heldOutBy: 'sentence' }),
          mpos: tagUnit({ layerId: 'mpos', level: 'morpheme', heldOutBy: 'sentence' }),
        }),
      ),
      { path: '/projects/p1?tab=models&models=documents', client },
    );
    await settle(v);
    expect(texts(v.container, 'thead th').slice(3)).toEqual([
      'Checked sentences (POS, word field)',
      'Checked sentences (POS, morpheme field)',
    ]);
    expect(v.container.querySelector('[data-testid="documents-by-sentence"]').textContent).toBe(
      'POS (word field) and POS (morpheme field): too few checked sentences in the test documents, split by sentence.',
    );
  });

  it("shows the model's three figures, words for a word field", async () => {
    const v = await mount(tagProject(status({ pos: tagUnit() })), { path: at });
    await settle(v);
    const b = block(v.container, 'pos');
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toMatch(
      / on 120 sentences\. On the current 12 test sentences it tags 72 of 80 words correctly \(90%\)\. Higher is better\.$/,
    );
    expect(b.querySelector('[data-testid="baseline"]').textContent).toBe(
      'Most frequent value: 60 of 75 words correct (80%). On the 10 words with no most frequent value, this model has 7 correct (70%).',
    );
    expect(button(b, 'Train now')).not.toBe(null);
    expect(v.container.querySelector('[data-testid="model-about"]').textContent).toContain(
      'CRF tagger',
    );
  });

  it('shows no figure where nothing was counted', async () => {
    const none = {
      heldOutWords: 0,
      heldOutCorrectWords: 0,
      wordAccuracy: null,
      baselineCorrectWords: 0,
      baselineWords: 0,
      baselineUnansweredWords: 0,
      correctOnBaselineUnansweredWords: 0,
    };
    const v = await mount(
      tagProject(status({ pos: tagUnit({ model: { ...tagUnit().model, ...none } }) })),
      { path: at },
    );
    await settle(v);
    const b = block(v.container, 'pos');
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toMatch(
      / on 120 sentences\.$/,
    );
    expect(b.querySelector('[data-testid="baseline"]')).toBe(null);
  });

  it('counts morphemes for a morpheme field', async () => {
    const v = await mount(
      tagProject(status({ mpos: tagUnit({ layerId: 'mpos', level: 'morpheme' }) }), {
        trainedModels: { fields: { mpos: true } },
      }),
      { path: at },
    );
    await settle(v);
    const b = block(v.container, 'mpos');
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toContain(
      'it tags 72 of 80 morphemes correctly (90%).',
    );
    expect(b.querySelector('[data-testid="baseline"]').textContent).toBe(
      'Most frequent value: 60 of 75 morphemes correct (80%). On the 10 morphemes with no most frequent value, this model has 7 correct (70%).',
    );
  });

  it("shows a training's scores and its report of values, with no value said as such", async () => {
    const client = fakeClient({ answer: tagReport });
    const v = await mount(tagProject(status({ pos: tagUnit() })), {
      path: '/projects/p1?tab=models&training=k1',
      client,
    });
    await settle(v);
    const scores = v.container.querySelector('[data-testid="scores"]');
    expect(all(scores, 'tbody tr').map((r) => texts(r, 'td').slice(0, 2))).toEqual([
      ['Words right', '72 of 80 (90%)'],
      ['Most frequent value: words right', '60 of 75 (80%)'],
      ['Model right where there is no most frequent value', '7 of 10 (70%)'],
    ]);
    const mix = v.container.querySelector('[data-testid="mix-ups"]');
    expect(texts(mix, 'thead th')).toEqual(['Correct value', "Model's value", 'Count']);
    expect(texts(mix, 'tbody td')).toEqual(['No value', 'N', '1']);
    const first = v.container.querySelector('[data-sentence="1"]');
    expect(first.querySelector('a').textContent).toBe('Pear story, sentence 4');
    const wrong = first.querySelector('[data-wrong]');
    expect(wrong.textContent).toBe('oh wrongNo valueN');
    expect(wrong.querySelector('[data-differs]').textContent).toBe('N');
    // A blank left blank stays in its sentence, never marked wrong.
    expect(all(first, '[data-wrong]')).toHaveLength(1);
  });

  it('copies the report as values', async () => {
    const client = fakeClient({ answer: tagReport });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const v = await mount(tagProject(status({ pos: tagUnit() })), {
      path: '/projects/p1?tab=models&training=k1',
      client,
    });
    await settle(v);
    await v.step(async () => button(v.container, 'Copy sentences').click());
    await settle(v);
    expect(writeText.mock.calls[0][0]).toBe(
      'document\tsentence\tform\tcorrect value\tmodel value\twrong\n' +
        'Pear story\t4\tthe\tDET\tDET\t\nPear story\t4\toh\t\tN\twrong\nPear story\t4\tah\t\t\t\n',
    );
    expect(notifySuccess).toHaveBeenCalledWith('Copied 3 words.');
  });
});
