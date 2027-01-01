import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { FieldsSettings } from './FieldsSettings.jsx';
import { FieldsManager } from './FieldsManager.jsx';

// "In document list" beside an annotation field, any field of any scope: kept
// on the field's own layer while it is on, and left out when it is off.

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));

const role = (r) => ({ plaid: { role: r } });
const layer = (id, name, scope, igt = {}) => ({ id, name, config: { igt: { scope, ...igt } } });
const project = () => ({
  id: 'p1',
  config: {},
  vocabs: [],
  textLayers: [
    {
      id: 'text',
      config: role('baseline'),
      tokenLayers: [
        { id: 'sent', config: role('sentence'), spanLayers: [layer('tr', 'Gloss', 'Sentence')] },
        {
          id: 'word',
          config: role('word'),
          spanLayers: [layer('wg', 'Gloss', 'Word', { inList: true })],
        },
        { id: 'morph', config: role('morpheme'), spanLayers: [layer('mg', 'Gloss', 'Morpheme')] },
      ],
    },
  ],
});

const fakeClient = (writes) => {
  const note =
    (name) =>
    (...args) =>
      writes.push([name, ...args]);
  const bundle = {
    tokenLayers: { setConfig: note('tokenLayers.setConfig') },
    spanLayers: {
      setConfig: note('set'),
      deleteConfig: note('delete'),
      delete: note('spanLayers.delete'),
    },
  };
  return {
    projects: { get: async () => project() },
    ...bundle,
    withOperation: async (_label, fn) => fn(),
    batched: async (fn) => {
      fn(bundle);
      return [];
    },
    query: async () => ({ results: [[0]] }),
  };
};

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const tick = (scope) =>
  document.body.querySelector(`[aria-label="Show ${scope} Gloss in document list"]`);

describe('a field shown in the document list', () => {
  it('is ticked per field, and written and removed on its own layer', async () => {
    const writes = [];
    const view = await renderComponent(
      <FieldsSettings project={project()} projectId="p1" client={fakeClient(writes)} />,
    );
    await view.step(settle);
    const scopes = ['Word', 'Morpheme', 'Sentence'];
    expect(scopes.map((s) => tick(s).checked)).toEqual([true, false, false]);

    await view.step(async () => {
      tick('Morpheme').click();
      await settle();
    });
    expect(writes.map((w) => w.slice(0, 5))).toEqual([['set', 'mg', 'igt', 'inList', true]]);

    writes.length = 0;
    await view.step(async () => {
      tick('Word').click();
      await settle();
    });
    expect(writes.map((w) => w.slice(0, 4))).toContainEqual(['delete', 'wg', 'igt', 'inList']);
    await view.unmount();
  });

  it('is no choice of the setup wizard', async () => {
    const view = await renderComponent(
      <FieldsManager
        initialData={{ fields: [{ name: 'Gloss', scope: 'Word', isCustom: true }] }}
        onDataChange={() => {}}
      />,
    );
    await view.step(settle);
    expect(all(document.body, 'tbody tr').length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('In document list');
    await view.unmount();
  });
});
