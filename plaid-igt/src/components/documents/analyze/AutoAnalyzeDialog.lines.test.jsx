import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { DocumentProvider } from '../contexts/DocumentContext.jsx';
import { AutoAnalyzeDialog } from './AutoAnalyzeDialog.jsx';

// The dialog's lines: one per step in the order they run, the scope in the
// header, the count on Run, options collapsed, and a replace switch that is on
// said on its step's line while Options is closed.

vi.mock('@ui/hooks/useServiceRequest.js', () => ({
  useServiceRequest: () => ({
    availableServices: [],
    isDiscovering: false,
    discoverServices: () => {},
    requestService: vi.fn(),
    cancelRequest: async () => {},
  }),
}));

const OVERWRITE = { key: 'overwrite', label: 'Overwrite', type: 'boolean', default: false };
const VARIETY = { key: 'variety', label: 'Variety', type: 'string', default: '' };
let values = {};
let errors = {};
// A method's declared options by task, to stand for a change of method.
let schemas = {};
// Reset, per task, and whether each form differs from its defaults.
let resets = {};
let dirty = {};
const spotFor = (task, { overwrite = false } = {}) => {
  if (task === 'link-vocab') {
    return {
      options: [{ value: 'builtin:p', label: 'Built-in' }],
      selection: 'builtin:p',
      choose: () => {},
      service: null,
      builtin: { name: 'p', label: 'Built-in', description: 'Built-in rule.' },
      isBuiltin: true,
      params: { schema: [], values: {}, errors: {}, isDirty: false, coerced: () => ({}) },
    };
  }
  const name = task === 'translate' ? 'Translator' : 'Glosser';
  return {
    options: [
      { value: `service:${name}`, label: name },
      { value: 'service:other', label: 'Other' },
    ],
    selection: `service:${name}`,
    choose: () => {},
    service: { serviceId: name, serviceName: name, description: `${name} does it` },
    builtin: null,
    isBuiltin: false,
    params: {
      schema: schemas[task] ?? [OVERWRITE, VARIETY],
      values: { overwrite: values[task] ?? overwrite, variety: '' },
      errors: errors[task] ?? {},
      isDirty: !!dirty[task],
      reset: () => {
        resets[task] = (resets[task] ?? 0) + 1;
      },
      setParam: (k, v) => {
        if (k === 'overwrite') values[task] = v;
      },
      disarm: () => {},
      coerced: () => ({}),
    },
    fields: null,
  };
};
vi.mock('@ui/hooks/useServiceSpot.js', () => ({
  useDisarmOnShow: () => {},
  useServiceSpot: ({ task }) => spotFor(task),
}));
vi.mock('@/utils/feedback', () => ({
  humanizeError: (e) => String(e),
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
}));

const doc = {
  id: 'd1',
  project: { id: 'p1', config: {} },
  vocabularies: { v1: { id: 'v1' } },
  sentences: [{}, {}, {}, {}, {}, {}],
  layerInfo: {
    primaryTokenLayer: { id: 'wl' },
    morphemeTokenLayer: { id: 'ml', config: {}, spanLayers: [] },
    sentenceTokenLayer: { id: 'sl' },
  },
  reload: vi.fn(async () => {}),
};

const mount = () =>
  renderComponent(
    <DocumentProvider value={{ doc, client: {}, acquireWriteLock: () => null, writeLock: null }}>
      <AutoAnalyzeDialog open onOpenChange={() => {}} doc={doc} />
    </DocumentProvider>,
  );

const dialog = () => document.querySelector('[role="dialog"]');
const button = (name) =>
  [...dialog().querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const box = (label) => dialog().querySelector(`input[aria-label="${label}"]`);
const line = (label) => dialog().querySelector(`[role="group"][aria-label="${label}"]`);
const optionsOf = (label) =>
  [...line(label).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Options');

beforeEach(() => {
  values = {};
  errors = {};
  schemas = {};
  resets = {};
  dirty = {};
  localStorage.clear();
});

describe('the Auto-analyze lines', () => {
  it('lists the steps in run order, says the scope, and counts the steps on Run', async () => {
    const view = await mount();
    const names = [...dialog().querySelectorAll('label[for^="auto-analyze-step-"] span')].map(
      (e) => e.textContent,
    );
    expect(names).toEqual([
      'Translations',
      'Previous analyses',
      'Morphemes and glosses',
      'Lexicon links',
    ]);
    expect(dialog().textContent).toContain('6 sentences');
    expect(button('Run 4 steps')).toBeTruthy();
    await view.step(() => box('Translations').click());
    await view.step(() => box('Lexicon links').click());
    await view.step(() => box('Morphemes and glosses').click());
    expect(button('Run 1 step')).toBeTruthy();
    await view.step(() => box('Previous analyses').click());
    expect(button('Run').disabled).toBe(true);
    await view.unmount();
  });

  it("opens one step's options at a time, under that step, and none on opening", async () => {
    const view = await mount();
    expect(dialog().textContent).not.toContain('Replace translations');
    // Lexicon links runs the built-in, which has no options.
    expect(optionsOf('Lexicon links')).toBeFalsy();
    await view.step(() => optionsOf('Translations').click());
    expect(line('Translations').textContent).toContain(
      'Replace translations a person wrote or verified',
    );
    expect(optionsOf('Translations').getAttribute('aria-expanded')).toBe('true');
    expect(dialog().textContent).not.toContain('Replace analyses');
    // The method's own options, but not its Overwrite twice.
    expect(line('Translations').querySelectorAll('#auto-analyze-translate-variety')).toHaveLength(
      1,
    );
    expect(dialog().textContent).not.toContain('Overwrite');
    // Opening another closes the first.
    await view.step(() => optionsOf('Morphemes and glosses').click());
    expect(line('Morphemes and glosses').textContent).toContain(
      'Replace analyses a person made, verified or copied',
    );
    expect(dialog().textContent).not.toContain('Replace translations');
    expect(optionsOf('Translations').getAttribute('aria-expanded')).toBe('false');
    await view.step(() => optionsOf('Morphemes and glosses').click());
    expect(dialog().textContent).not.toContain('Replace analyses');
    await view.unmount();
  });

  it('keeps a step open through a change of method, and drops it when the new one has none', async () => {
    const view = await mount();
    await view.step(() => optionsOf('Translations').click());
    schemas = { translate: [VARIETY] };
    // Any render reads the spot again, as choosing a method does.
    await view.step(() => box('Lexicon links').click());
    expect(line('Translations').querySelector('#auto-analyze-translate-variety')).toBeTruthy();
    expect(dialog().textContent).not.toContain('Replace translations');
    schemas = { translate: [] };
    await view.step(() => box('Lexicon links').click());
    expect(optionsOf('Translations')).toBeFalsy();
    expect(line('Translations').querySelector('#auto-analyze-translate-variety')).toBe(null);
    await view.unmount();
  });

  it('shows no Options for a step that is off', async () => {
    const view = await mount();
    await view.step(() => box('Translations').click());
    expect(optionsOf('Translations')).toBeFalsy();
    await view.unmount();
  });

  it("says a replace switch that is on under its step while the step's options are closed", async () => {
    values = { translate: true };
    const view = await mount();
    expect(line('Translations').textContent).toContain(
      'Replaces translations a person wrote or verified.',
    );
    expect(dialog().textContent).not.toContain('Replaces analyses');
    await view.step(() => optionsOf('Translations').click());
    expect(dialog().textContent).not.toContain('Replaces translations');
    // Another step's options open, this one's are closed again and say it.
    await view.step(() => optionsOf('Morphemes and glosses').click());
    expect(line('Translations').textContent).toContain('Replaces translations');
    await view.unmount();
  });

  it("says an option that keeps Run disabled on its line while the step's options are closed", async () => {
    errors = { translate: { variety: 'Choose a variety.' } };
    values = { translate: true };
    const view = await mount();
    expect(line('Translations').textContent).toContain('Choose a variety.');
    // The error, not the replace switch, is what the line says.
    expect(line('Translations').textContent).not.toContain('Replaces translations');
    expect(button('Run 4 steps').disabled).toBe(true);
    await view.step(() => optionsOf('Translations').click());
    expect(line('Translations').querySelector('p.text-destructive.font-medium')).toBe(null);
    await view.unmount();
  });

  it("resets only the open step's options", async () => {
    dirty = { translate: true, analyze: true };
    const view = await mount();
    await view.step(() => optionsOf('Morphemes and glosses').click());
    const reset = [...line('Morphemes and glosses').querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Reset options',
    );
    // One Reset on screen, the open step's.
    expect(
      [...dialog().querySelectorAll('button')].filter(
        (b) => b.textContent.trim() === 'Reset options',
      ),
    ).toHaveLength(1);
    await view.step(() => reset.click());
    expect(resets).toEqual({ analyze: 1 });
    await view.unmount();
  });
});
