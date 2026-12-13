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
      schema: [OVERWRITE, VARIETY],
      values: { overwrite: values[task] ?? overwrite, variety: '' },
      errors: errors[task] ?? {},
      isDirty: false,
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

beforeEach(() => {
  values = {};
  errors = {};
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

  it('keeps the options closed, and opens them to the replace switches', async () => {
    const view = await mount();
    expect(dialog().textContent).not.toContain('Replace translations');
    await view.step(() => button('Options').click());
    expect(dialog().textContent).toContain('Replace analyses a person made, verified or copied');
    expect(dialog().textContent).toContain('Replace translations a person wrote or verified');
    // The method's own options, but not its Overwrite twice.
    expect(dialog().querySelectorAll('#auto-analyze-translate-variety')).toHaveLength(1);
    expect(dialog().textContent).not.toContain('Overwrite');
    await view.unmount();
  });

  it('says a replace switch that is on while Options is closed', async () => {
    values = { translate: true };
    const view = await mount();
    expect(dialog().textContent).toContain('Replaces translations a person wrote or verified.');
    expect(dialog().textContent).not.toContain('Replaces analyses');
    await view.step(() => button('Options').click());
    expect(dialog().textContent).not.toContain('Replaces translations');
    await view.unmount();
  });

  it('says an option that keeps Run disabled on its line while Options is closed', async () => {
    errors = { translate: { variety: 'Choose a variety.' } };
    values = { translate: true };
    const view = await mount();
    const line = dialog().querySelector('[role="group"][aria-label="Translations"]');
    expect(line.textContent).toContain('Choose a variety.');
    // The error, not the replace switch, is what the line says.
    expect(line.textContent).not.toContain('Replaces translations');
    expect(button('Run 4 steps').disabled).toBe(true);
    await view.step(() => button('Options').click());
    expect(line.textContent).not.toContain('Choose a variety.');
    await view.unmount();
  });
});
