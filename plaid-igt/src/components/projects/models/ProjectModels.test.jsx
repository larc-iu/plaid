import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all, texts } from '@ui/test/renderComponent.jsx';

vi.mock('@ui/lib/notify.js', async (original) => ({
  ...(await original()),
  notifyError: vi.fn(),
}));

const { ProjectModels } = await import('./ProjectModels.jsx');
const { notifyError } = await import('@ui/lib/notify.js');

// The Models tab: one block per gloss field the trainer reports on, in plain
// words, and the project's switch, a maintainer's to flip and the rest's to
// read.

const span = (id, name, scope = 'Morpheme') => ({ id, name, config: { igt: { scope } } });
// The switch set on.
const ON = { trainedModels: { enabled: true } };

const project = (status, igt = {}) => ({
  id: 'p1',
  name: 'P',
  config: { igt: { trainedModelsStatus: status, ...igt } },
  textLayers: [
    {
      id: 'tl',
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [
        {
          id: 'm',
          config: { plaid: { role: 'morpheme' } },
          spanLayers: [span('g1', 'Gloss'), span('g2', 'Stem gloss')],
        },
      ],
    },
  ],
});
const MODEL = {
  serviceId: 'trained-g1',
  plugin: 'cwomp',
  trainedAt: '2026-12-12T03:12:09Z',
  trainSentences: 118,
  heldOutSentences: 14,
  wordAccuracy: 0.8125,
  heldOutWords: 96,
  heldOutCorrectWords: 78,
  split: 'document',
  heldOutDocuments: ['d2', 'gone'],
};
const DOCS = [
  { id: 'd1', name: 'Frog story' },
  { id: 'd2', name: 'Pear story' },
];
const status = (fields) => ({ version: 1, checkedAt: '2026-12-12T03:30:00Z', fields });

const mount = (p, { canManage = false, client = {}, onProjectUpdate } = {}) =>
  renderComponent(
    <MemoryRouter>
      <ProjectModels
        project={p}
        projectId="p1"
        client={client}
        documents={DOCS}
        canManage={canManage}
        onProjectUpdate={onProjectUpdate}
      />
    </MemoryRouter>,
  );

const block = (root, id) => root.querySelector(`[data-field-id="${id}"]`);
const lines = (el) => texts(el, 'p');

describe('the Models tab', () => {
  it('says what the models are', async () => {
    const v = await mount(project(status({})));
    expect(v.container.textContent).toContain(
      "Trained on this project's checked analyses. Used only in this project.",
    );
    expect(v.container.textContent).toContain('No models yet.');
  });

  it('shows a ready model: when, on what, its score, and its held-out documents as links', async () => {
    const v = await mount(project(status({ g1: { state: 'ready', model: MODEL } })));
    const el = block(v.container, 'g1');
    expect(el.querySelector('h3').textContent).toBe('Gloss');
    expect(el.querySelector('[data-state]').textContent).toBe('Ready');
    expect(lines(el)).toEqual([
      expect.stringMatching(/^Trained .*2026 on 118 sentences\.$/),
      'On 14 held-out sentences it analyzes 78 of 96 words correctly (81%).',
    ]);
    expect(el.textContent).toContain('Held out from training:');
    // A document the project no longer has is left out.
    const links = all(el, 'a');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Pear story', '/projects/p1/documents/d2'],
    ]);
    // Nothing of the plumbing.
    expect(el.textContent).not.toMatch(/cwomp|trained-g1|0\.8125|kept-incumbent|2026-12-12T/i);
  });

  it('counts the correct words as the status gives them, with no rounding', async () => {
    const model = { ...MODEL, wordAccuracy: 0.5, heldOutCorrectWords: 77 };
    const v = await mount(project(status({ g1: { state: 'ready', model } })));
    expect(lines(block(v.container, 'g1'))).toContain(
      'On 14 held-out sentences it analyzes 77 of 96 words correctly (80%).',
    );
  });

  it('shows no score line when the counts are missing or do not add up', async () => {
    for (const over of [
      { heldOutCorrectWords: undefined },
      { heldOutCorrectWords: 97 },
      { heldOutCorrectWords: -1 },
      { heldOutCorrectWords: 7.5 },
      { heldOutCorrectWords: '78' },
      { heldOutWords: 0, heldOutCorrectWords: 0 },
      { heldOutSentences: 0 },
    ]) {
      const v = await mount(
        project(status({ g1: { state: 'ready', model: { ...MODEL, ...over } } })),
      );
      const shown = lines(block(v.container, 'g1'));
      expect(
        shown.some((l) => l.includes('correctly')),
        JSON.stringify(over),
      ).toBe(false);
      expect(shown[0]).toBe('Trained Dec 12, 2026 on 118 sentences.');
      await v.unmount();
    }
  });

  it('says when it was trained only when the status says so', async () => {
    for (const trainedAt of [undefined, 'not a date']) {
      const v = await mount(
        project(status({ g1: { state: 'ready', model: { ...MODEL, trainedAt } } })),
      );
      expect(lines(block(v.container, 'g1'))[0]).toBe('Trained on 118 sentences.');
      await v.unmount();
    }
  });

  it('says a sentence split in one line, with no document links', async () => {
    const model = { ...MODEL, split: 'sentence', heldOutDocuments: undefined };
    const v = await mount(project(status({ g1: { state: 'ready', model } })));
    const el = block(v.container, 'g1');
    expect(lines(el)).toContain(
      'Held out from training: single sentences from across the project.',
    );
    expect(all(el, 'a')).toHaveLength(0);
  });

  it('draws a model whose held-out documents are not a list, with no links', async () => {
    for (const heldOutDocuments of ['d2', { d2: true }]) {
      const model = { ...MODEL, heldOutDocuments };
      const v = await mount(project(status({ g1: { state: 'ready', model } })));
      const el = block(v.container, 'g1');
      expect(lines(el)).toContain('Trained Dec 12, 2026 on 118 sentences.');
      expect(all(el, 'a')).toHaveLength(0);
      await v.unmount();
    }
  });

  it('says how many checked sentences there are when there is not enough data', async () => {
    const v = await mount(
      project(
        status({
          g1: { state: 'not-enough-data', reason: 'too-few-sentences', eligibleSentences: 7 },
          g2: { state: 'not-enough-data', eligibleSentences: 1 },
        }),
      ),
    );
    expect(block(v.container, 'g1').querySelector('[data-state]').textContent).toBe(
      'Not enough data',
    );
    expect(lines(block(v.container, 'g1'))).toEqual(['7 checked sentences so far.']);
    expect(lines(block(v.container, 'g2'))).toEqual(['1 checked sentence so far.']);
  });

  it('says how many checked sentences of how many are needed, where the status says', async () => {
    const v = await mount(
      project(
        status({
          g1: { state: 'not-enough-data', eligibleSentences: 7, minimumSentences: 10 },
          g2: { state: 'not-enough-data', eligibleSentences: 0, minimumSentences: 10 },
        }),
      ),
    );
    expect(lines(block(v.container, 'g1'))).toEqual(['7 of 10 checked sentences.']);
    expect(lines(block(v.container, 'g2'))).toEqual(['0 of 10 checked sentences.']);
  });

  it('says no checked sentences at zero', async () => {
    const v = await mount(
      project(status({ g1: { state: 'not-enough-data', eligibleSentences: 0 } })),
    );
    expect(lines(block(v.container, 'g1'))).toEqual(['No checked sentences yet.']);
  });

  it('shows training, with the model in use when there is one', async () => {
    const v = await mount(
      project(status({ g1: { state: 'training' }, g2: { state: 'training', model: MODEL } })),
    );
    expect(block(v.container, 'g1').querySelector('[data-state]').textContent).toBe('Training');
    expect(lines(block(v.container, 'g1'))).toEqual([]);
    expect(lines(block(v.container, 'g2'))).toHaveLength(2);
  });

  it('says a failed training in a neutral line, and the model still in use', async () => {
    const v = await mount(
      project(
        status({
          g1: { state: 'failed', reason: 'CUDA out of memory', model: MODEL },
          g2: { state: 'failed', reason: 'training-failed' },
        }),
      ),
    );
    const el = block(v.container, 'g1');
    expect(el.querySelector('[data-state]').textContent).toBe('Last training failed');
    expect(el.querySelector('[data-state]').className).toContain('text-muted-foreground');
    // A failure's own message is not shown.
    expect(el.textContent).not.toContain('CUDA');
    expect(lines(el)[1]).toContain('78 of 96 words');
    expect(lines(el)).toContain('This model is still in use.');
    // With no model, the state word alone.
    expect(lines(block(v.container, 'g2'))).toEqual([]);
    expect(block(v.container, 'g2').textContent).not.toContain('training-failed');
  });

  it('says quietly that the latest training failed on a field still ready', async () => {
    for (const reason of ['last-run-failed', 'training-failed']) {
      const v = await mount(project(status({ g1: { state: 'ready', reason, model: MODEL } })));
      const el = block(v.container, 'g1');
      expect(el.querySelector('[data-state]').textContent).toBe('Ready');
      const line = [...el.querySelectorAll('p')].find((p) =>
        p.textContent.startsWith('The latest training failed.'),
      );
      expect(line.textContent).toBe('The latest training failed. This model is still in use.');
      expect(line.className).toBe('text-muted-foreground');
      await v.unmount();
    }
  });

  it('shows off', async () => {
    const v = await mount(project(status({ g1: { state: 'off' } })));
    expect(block(v.container, 'g1').querySelector('[data-state]').textContent).toBe('Off');
  });

  it('says once, quietly, that a newer training did not beat the model', async () => {
    const v = await mount(
      project(status({ g1: { state: 'ready', reason: 'kept-incumbent', model: MODEL } })),
    );
    expect(lines(block(v.container, 'g1'))).toContain(
      'The latest training did not beat this model.',
    );
  });

  it('skips a field the project no longer has, and keeps the project order', async () => {
    const v = await mount(
      project(
        status({
          g2: { state: 'ready', model: MODEL },
          gone: { state: 'ready', model: MODEL },
          g1: { state: 'off' },
        }),
      ),
    );
    expect(texts(v.container, 'h3')).toEqual(['Gloss', 'Stem gloss']);
  });

  it('shows a member the state of training, with no switch', async () => {
    let v = await mount(project(status({}), ON));
    expect(v.container.querySelector('[role="switch"]')).toBe(null);
    expect(v.container.querySelector('[data-testid="training-state"]').textContent).toBe(
      'Models are trained on this project.',
    );
    await v.unmount();
    // Training starts off: a project that never set the switch.
    v = await mount(project(status({})));
    expect(v.container.querySelector('[data-testid="training-state"]').textContent).toBe(
      'Model training is off.',
    );
  });

  it('gives a maintainer the switch, which shows the flip at once and stores it', async () => {
    let answer;
    const client = {
      projects: {
        setConfig: vi.fn(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        ),
      },
    };
    const onProjectUpdate = vi.fn(async () => {});
    const v = await mount(project(status({}), ON), { canManage: true, client, onProjectUpdate });
    const sw = v.container.querySelector('[role="switch"]');
    expect(v.container.textContent).toContain('Train models on this project');
    expect(v.container.textContent).toContain('Takes effect at the next training.');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    await v.step(() => sw.click());
    // Shown before the server answers.
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(client.projects.setConfig).toHaveBeenCalledWith('p1', 'igt', 'trainedModels', {
      enabled: false,
    });
    await v.step(async () => answer());
    expect(onProjectUpdate).toHaveBeenCalled();
  });

  it('sends only the last of a quick run of flips', async () => {
    const answers = [];
    const client = {
      projects: {
        setConfig: vi.fn(() => new Promise((resolve) => answers.push(resolve))),
      },
    };
    const v = await mount(project(status({}), ON), { canManage: true, client });
    const sw = () => v.container.querySelector('[role="switch"]');
    await v.step(() => sw().click());
    await v.step(() => sw().click());
    await v.step(() => sw().click());
    expect(sw().getAttribute('aria-checked')).toBe('false');
    await v.step(async () => answers[0]());
    await v.step(async () => answers[1]?.());
    expect(client.projects.setConfig.mock.calls.map((c) => c[3])).toEqual([
      { enabled: false },
      { enabled: false },
    ]);
  });

  it('puts the switch back and says so when the write fails', async () => {
    notifyError.mockClear();
    const client = {
      projects: { setConfig: vi.fn(async () => Promise.reject(new Error('nope'))) },
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const v = await mount(project(status({}), ON), { canManage: true, client });
    const sw = v.container.querySelector('[role="switch"]');
    await v.step(() => sw.click());
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(notifyError).toHaveBeenCalled();
  });
});
