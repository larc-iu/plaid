import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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
// with Train now and Go back, its trainings, a training's page with the
// held-out report, and the Documents table with each document's side.

const ON = { trainedModels: { enabled: true } };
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
    previous: false,
    report: true,
  },
  {
    runId: 'r2',
    startedAt: '2026-12-06T03:00:00Z',
    finishedAt: '2026-12-06T03:10:00Z',
    trigger: 'held-out-changed',
    outcome: 'promoted',
    trainSentences: 338,
    heldOutSentences: 18,
    heldOutWords: 90,
    heldOutCorrectWords: 69,
    inUse: false,
    previous: true,
    report: true,
  },
  {
    runId: 'r1',
    startedAt: '2026-11-29T03:00:00Z',
    finishedAt: null,
    trigger: null,
    outcome: 'failed',
    inUse: false,
    previous: false,
    report: false,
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
const status = (units, extra = {}) => ({
  version: 2,
  checkedAt: '2026-12-13T03:30:00Z',
  serviceId: 'trained-models',
  split: { unit: 'document', heldOutDocuments: ['d2'] },
  units,
  ...extra,
});
const project = (st, igt = ON) => ({
  id: 'p1',
  name: 'P',
  config: { igt: { trainedModelsStatus: st, ...igt } },
  textLayers: [
    {
      id: 'tl',
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [
        {
          id: 'm',
          config: { plaid: { role: 'morpheme' } },
          spanLayers: [
            { id: 'g1', name: 'Gloss', config: { igt: { scope: 'Morpheme' } } },
            { id: 'g2', name: 'Stem gloss', config: { igt: { scope: 'Morpheme' } } },
          ],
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

const mount = (p, { path = '/projects/p1?tab=models', canManage = true, client, update } = {}) =>
  renderComponent(
    <ConfirmProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/projects/:projectId"
            element={
              <ProjectModels
                project={p}
                projectId="p1"
                client={client ?? fakeClient()}
                documents={DOCS}
                canManage={canManage}
                onProjectUpdate={update}
              />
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

describe('the task tabs', () => {
  it('has one tab per known task, then Documents, as links', async () => {
    const v = await mount(project(status({ g1: unit(), x: { task: 'asr', state: 'ready' } })));
    expect(
      all(v.container, '[role="tab"]').map((t) => [t.textContent, t.getAttribute('href')]),
    ).toEqual([
      ['Morphological analysis', '/projects/p1?tab=models'],
      ['Documents', '/projects/p1?tab=models&models=documents'],
    ]);
  });

  it('shows one block per gloss field the project still has, in the project order', async () => {
    const v = await mount(
      project(status({ g2: unit({ layerId: 'g2' }), gone: unit({ layerId: 'x' }), g1: unit() })),
    );
    expect(texts(v.container, 'h3')).toEqual(['Gloss', 'Stem gloss']);
  });
});

describe('a unit block', () => {
  it('says the state, the model in use, its score and the next training', async () => {
    const v = await mount(project(status({ g1: unit() })));
    await settle(v);
    const b = block(v.container);
    expect(b.querySelector('h3').textContent).toBe('Gloss');
    expect(b.querySelector('[data-state]').textContent).toBe('Ready');
    expect(b.querySelector('[data-testid="model-in-use"]').textContent).toBe(
      'In use: trained Dec 13, 2026 on 403 sentences. On 21 held-out sentences it analyzes 78 of 96 words correctly (81%).',
    );
    expect(b.querySelector('[data-testid="next-training"]').textContent).toBe(
      '84 more checked sentences until the next training.',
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
    expect(lines(block(w.container))).toEqual(['7 of 10 checked sentences.']);
  });

  it('says nothing of a reason it has no words for, and survives an unknown state', async () => {
    const v = await mount(project(status({ g1: unit({ reason: 'nothing-to-score' }) })));
    expect(lines(block(v.container))).toHaveLength(2);
    const w = await mount(project(status({ g1: unit({ reason: 'someday', state: 'later' }) })));
    expect(block(w.container).querySelector('[data-state]')).toBe(null);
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
    expect(failed.querySelector('[data-state]').textContent).toBe('Last training failed');
    expect(lines(failed)).toContain('This model is still in use.');
    expect(lines(block(v.container, 'g2'))).toContain(
      'The latest training did not beat this model.',
    );
    const w = await mount(project(status({ g1: unit({ reason: 'last-run-failed' }) })));
    expect(lines(block(w.container))).toContain(
      'The latest training failed. This model is still in use.',
    );
    const x = await mount(project(status({ g1: unit({ state: 'training' }) })));
    expect(block(x.container).querySelector('[data-state]').textContent).toBe('Training');
    expect(block(x.container).querySelector('[data-testid="next-training"]')).toBe(null);
  });

  it('gives a maintainer Train now, which says Training started', async () => {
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
      { action: 'train' },
      30000,
      undefined,
      undefined,
      { noOperation: true },
    );
    expect(notifySuccess).toHaveBeenCalledWith('Training started');
  });

  it("shows the service's refusal as it stands", async () => {
    const client = fakeClient({
      answer: () => {
        throw new Error('A training is already running.');
      },
    });
    const v = await mount(project(status({ g1: unit() })), { client });
    await settle(v);
    await v.step(async () => button(block(v.container), 'Train now').click());
    await settle(v);
    expect(notifyInfo).toHaveBeenCalledWith('A training is already running.');
  });

  it('goes back to the previous model after a confirmation', async () => {
    const client = fakeClient({ answer: (d) => ({ unitId: d.unitId, runId: 'r2' }) });
    const update = vi.fn(async () => null);
    const v = await mount(project(status({ g1: unit() })), { client, update });
    await settle(v);
    await v.step(async () => button(block(v.container), 'Go back to previous model').click());
    const dialog = document.body.querySelector('[role="alertdialog"]');
    expect(dialog.textContent).toContain('Go back to the previous model?');
    expect(dialog.textContent).toContain('The model trained Dec 6, 2026 goes back into use.');
    await v.step(async () => button(dialog, 'Go back').click());
    await settle(v);
    expect(client.messages.requestService.mock.calls[0][2]).toEqual({
      action: 'rollback',
      unitId: 'g1',
    });
    expect(notifySuccess).toHaveBeenCalledWith('Previous model in use');
    expect(update).toHaveBeenCalled();
  });

  it('offers Go back only where a history entry is the previous model', async () => {
    const v = await mount(
      project(status({ g1: unit({ history: HISTORY.map((e) => ({ ...e, previous: false })) }) })),
    );
    expect(button(block(v.container), 'Go back to previous model')).toBe(null);
  });

  it('holds both buttons with one line when the server is not running', async () => {
    const v = await mount(project(status({ g1: unit() })), { client: fakeClient({ live: false }) });
    await settle(v);
    const b = block(v.container);
    expect(button(b, 'Train now').disabled).toBe(true);
    expect(button(b, 'Go back to previous model').disabled).toBe(true);
    expect(b.querySelector('[data-testid="server-down"]').textContent).toBe(
      'The model server is not running.',
    );
  });

  it('holds both buttons while training is off, whatever the status says', async () => {
    const v = await mount(project(status({ g1: unit({ state: 'off' }) }), {}));
    await settle(v);
    const b = block(v.container);
    expect(b.querySelector('[data-state]').textContent).toBe('Off');
    expect(button(b, 'Train now').disabled).toBe(true);
    expect(b.querySelector('[data-testid="training-off"]').textContent).toBe(
      'Model training is off.',
    );
    expect(b.querySelector('[data-testid="next-training"]')).toBe(null);
  });

  it('gives a reader no buttons and no switch', async () => {
    const v = await mount(project(status({ g1: unit() })), { canManage: false });
    await settle(v);
    expect(button(v.container, 'Train now')).toBe(null);
    expect(v.container.querySelector('[role="switch"]')).toBe(null);
    expect(v.container.querySelector('[data-testid="training-state"]').textContent).toBe(
      'Models are trained on this project.',
    );
  });
});

describe('the switch', () => {
  it('shows the flip at once and stores it', async () => {
    let answer;
    const client = fakeClient();
    client.projects.setConfig.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const update = vi.fn(async () => {});
    const v = await mount(project(status({ g1: unit() })), { client, update });
    const sw = v.container.querySelector('[role="switch"]');
    expect(v.container.textContent).toContain('Train models on this project');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    await v.step(() => sw.click());
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(client.projects.setConfig).toHaveBeenCalledWith('p1', 'igt', 'trainedModels', {
      enabled: false,
    });
    await v.step(async () => answer());
    expect(update).toHaveBeenCalled();
  });

  it('puts the switch back and says so when the write fails', async () => {
    const client = fakeClient();
    client.projects.setConfig.mockImplementation(async () => Promise.reject(new Error('nope')));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const v = await mount(project(status({ g1: unit() })), { client });
    const sw = v.container.querySelector('[role="switch"]');
    await v.step(() => sw.click());
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(notifyError).toHaveBeenCalled();
  });
});

describe('the trainings table', () => {
  it('lists the trainings newest first, a row with a report linking to its page', async () => {
    const v = await mount(project(status({ g1: unit() })));
    const rows = all(block(v.container), 'tbody tr');
    expect(rows.map((r) => texts(r, 'td'))).toEqual([
      [dateTime('2026-12-13T03:12:09Z'), '403', '21', '81%', 'In use', 'More checked sentences'],
      [dateTime('2026-12-06T03:10:00Z'), '338', '18', '77%', 'Replaced', 'New held-out sentences'],
      [dateTime('2026-11-29T03:00:00Z'), '', '', '', 'Failed', ''],
    ]);
    expect(rows[1].querySelector('a').getAttribute('href')).toBe(
      '/projects/p1?tab=models&training=r2',
    );
    expect(all(rows[1], 'a')).toHaveLength(6);
    expect(rows[2].querySelector('a')).toBe(null);
  });
});

// A report of `n` sentences, each with one word, wrong on odd ones.
const REPORT_SENTENCES = (n) =>
  Array.from({ length: n }, (_, i) => ({
    documentId: 'd2',
    sentenceId: `s${i}`,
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

  it('shows the facts, the comparison and the further scores', async () => {
    const client = fakeClient({ answer: reportAnswer(REPORT_SENTENCES(4)) });
    const v = await mount(project(status({ g1: unit() })), { path: at, client });
    await settle(v);
    expect(v.container.querySelector('h3').textContent).toBe(
      `Training of ${dateTime('2026-12-13T03:12:09Z')}`,
    );
    expect(texts(v.container, '[data-testid="training-facts"] > p')).toEqual([
      'In use · More checked sentences',
      'Trained on 403 sentences, scored on 21 held-out sentences.',
      'It analyzes 78 of 96 words correctly (81%).',
      'On the same sentences, the model then in use analyzes 70 of 96 words correctly (73%).',
    ]);
    expect(all(v.container, '[data-metric] dt').map((dt) => texts(dt, 'span'))).toEqual([
      ['Words segmented right', '85 of 96', 'model then in use: 80 of 96'],
      ['Also glossed right', '78 of 85'],
      ['Gloss morpheme error rate', '0.2'],
      ['Segmentation F1', '0.91'],
    ]);
    expect(v.container.querySelector('a[href="/projects/p1?tab=models"]').textContent).toContain(
      'Morphological analysis',
    );
    expect(
      all(v.container, '[data-testid="mix-ups"] tbody tr').map((r) => [
        ...texts(r, 'td > span'),
        r.lastChild.textContent,
      ]),
    ).toEqual([
      ['gel-iyor', 'come-PROG', 'gel-di', 'come-PST', '3'],
      ['su', 'water', 'No analysis', '', '1'],
    ]);
  });

  it('shows no further scores for a run scored before them', async () => {
    const client = fakeClient({ answer: reportAnswer(REPORT_SENTENCES(2)) });
    const v = await mount(project(status({ g1: unit() })), {
      path: '/projects/p1?tab=models&training=r2',
      client,
    });
    await settle(v);
    expect(v.container.querySelector('[data-testid="scores"]')).toBe(null);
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
    expect(sentence.querySelector('a').textContent).toBe('Pear story');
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
    await v.step(async () => button(v.container, 'Copy').click());
    await settle(v);
    const copyCalls = client.messages.requestService.mock.calls
      .map((c) => c[2])
      .filter((d) => d.limit === 200);
    expect(copyCalls.map((d) => d.offset)).toEqual([0, 200]);
    const lines = writeText.mock.calls[0][0].split('\n');
    expect(lines[0]).toBe(
      'document\tsentence\tform\tchecked morphemes\tchecked glosses\tmodel morphemes\tmodel glosses\twrong',
    );
    expect(lines[1]).toBe('Pear story\t1\tw1\tm1\tg1\t\t\twrong');
    expect(lines[210]).toBe('Pear story\t210\tw419\tm419\tg419\t\t\twrong');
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
    ).toBe('/projects/p1?tab=models&training=r0');

    const w = await mount(p, { path: '/projects/p1?tab=models&training=r0', client });
    await settle(w);
    expect(w.container.querySelector('h3').textContent).toBe(
      `Training of ${dateTime('2026-10-01T03:00:00Z')}`,
    );
    expect(lines(w.container)).toContain('It analyzes 78 of 96 words correctly (81%).');
    expect(w.container.querySelector('a[href="/projects/p1?tab=models"]')).not.toBe(null);
  });

  it('says the server is not running instead of a report', async () => {
    const v = await mount(project(status({ g1: unit() })), {
      path: at,
      client: fakeClient({ live: false }),
    });
    await settle(v);
    expect(v.container.querySelector('[data-testid="server-down"]').textContent).toBe(
      'The model server is not running.',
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
    expect(texts(v.container, 'thead th')).toEqual(['Name', 'Side', 'Set', 'Checked sentences']);
    expect(texts(rowOf(v, 'Frog'), 'td')).toEqual(['Frog story', 'Training', 'Automatic', '40']);
    expect(texts(rowOf(v, 'Pear'), 'td')).toEqual([
      'Pear story',
      'Held outChanges at the next training',
      'By hand',
      '12',
    ]);
    expect(texts(rowOf(v, 'New'), 'td')).toEqual([
      'New story',
      'Decided at the next training',
      'Automatic',
      '0',
    ]);
    expect(rowOf(v, 'Frog').querySelector('a').getAttribute('href')).toBe(
      '/projects/p1/documents/d1',
    );
  });

  it('works from the status without the server, with no counts', async () => {
    const v = await mount(project(status({ g1: unit() })), {
      path: at,
      client: fakeClient({ live: false }),
      canManage: false,
    });
    await settle(v);
    expect(texts(v.container, 'thead th')).toEqual(['Name', 'Side', 'Set']);
    expect(texts(rowOf(v, 'Pear'), 'td')[1]).toBe('Held out');
    expect(texts(rowOf(v, 'Frog'), 'td')[1]).toBe('Decided at the next training');
    expect(v.container.querySelector('[data-testid="server-down"]')).not.toBe(null);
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
    expect(pressed('Pear')).toBe('Training');

    await v.step(async () => byText(control('Frog'), 'button', 'Held out').click());
    // Optimistic: pressed before the write lands.
    expect(pressed('Frog')).toBe('Held out');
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
    await v.step(async () => byText(control('Frog'), 'button', 'Held out').click());
    await settle(v);
    await v.step(async () => byText(control('New'), 'button', 'Training').click());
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
    await v.step(async () => byText(control(), 'button', 'Held out').click());
    await settle(v);
    expect(notifyError).toHaveBeenCalled();
    expect(
      all(control(), 'button').find((b) => b.getAttribute('aria-pressed') === 'true').textContent,
    ).toBe('Automatic');
  });
});
