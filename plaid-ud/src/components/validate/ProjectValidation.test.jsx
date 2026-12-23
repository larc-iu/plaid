import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { readFeatureInventory } from '../../utils/udVocab.js';

// Add on the Validation tab writes the list with the off-list values after
// it, expecting the list as read, with the layer's rules in the same batch,
// and once more against what another save left when that one is refused. The
// feature inventory is written on its own.

// The project as the page holds it. fetchProject reads it again, the way
// useManagedProject's does: the new object re-renders the page.
const managed = vi.hoisted(() => ({ current: null, fetches: [] }));
vi.mock('@ui/hooks/useManagedProject.js', async () => {
  const { useState } = await import('react');
  return {
    useManagedProject: () => {
      const [project, setProject] = useState(managed.current.project);
      const fetchProject = async (options) => {
        managed.fetches.push(options);
        const fresh = { ...project };
        setProject(fresh);
        return fresh;
      };
      return { ...managed.current, project, fetchProject };
    },
  };
});
const client = vi.hoisted(() => ({ current: null }));
vi.mock('../../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ getClient: () => client.current }),
}));
vi.mock('../../utils/feedback.jsx', () => ({ notifySuccess: vi.fn(), notifyError: vi.fn() }));
vi.mock('../projects/ProjectTabs.jsx', () => ({ ProjectTabs: () => null }));

const info = vi.hoisted(() => ({ current: null }));
vi.mock('../../utils/udLayerUtils.js', async (orig) => ({
  ...(await orig()),
  getUdLayerInfo: () => info.current,
}));

const { ProjectValidation } = await import('./ProjectValidation.jsx');

const layer = (id, ud) => ({ id, config: { ud } });
const INVENTORY = [{ key: 'Number', values: ['Sing'] }];
const infoWith = (upos) => ({
  isConfigured: true,
  sentenceLayer: { id: 'sent' },
  uposLayer: layer('upos', { vocab: upos }),
  featuresLayer: layer('feats', { inventory: INVENTORY }),
  vocab: {
    upos,
    xpos: [],
    deprel: [],
    featureInventory: readFeatureInventory({ ud: { inventory: INVENTORY } }),
  },
  modes: {},
});

const COUNTS = { upos: [['X', 2]], feats: [['Number=Plur', 3]] };

let view;
let batches;
let reload;
const realLocation = window.location;

beforeEach(() => {
  info.current = infoWith(['NOUN', 'VERB']);
  batches = [];
  managed.fetches = [];
  managed.current = {
    project: { id: 'p1', name: 'P', config: {} },
    projectId: 'p1',
    loading: false,
    canConfigure: true,
  };
  reload = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...realLocation, reload },
  });
  client.current = {
    query: vi.fn(async (q) => {
      const text = JSON.stringify(q);
      return { results: text.includes('"feats"') ? COUNTS.feats : COUNTS.upos };
    }),
    projects: { get: vi.fn(async () => ({ id: 'p1', name: 'P', config: {} })) },
    spanLayers: { setConfig: vi.fn(async () => {}) },
    batched: async (fn) => {
      const ops = [];
      const rec = (bundle) => ({
        setConfig: (id, ns, key, value, audit, options) =>
          ops.push({ cell: `${bundle}:${id}/${ns}.${key}`, value, audit, options }),
        deleteConfig: (id, ns, key, audit, options) =>
          ops.push({ cell: `${bundle}:${id}/${ns}.${key}`, value: undefined, audit, options }),
        setConstraints: (id) => ops.push({ cell: `${bundle}:${id}/constraints` }),
        repairConstraints: (id) => ops.push({ cell: `${bundle}:${id}/repair` }),
      });
      await fn({
        spanLayers: rec('span'),
        relationLayers: rec('rel'),
        projects: rec('proj'),
        tokenLayers: rec('tok'),
      });
      batches.push(ops);
      if (batches.length === 1) {
        // Another maintainer's save lands first.
        info.current = infoWith(['NOUN', 'VERB', 'ADJ']);
        throw Object.assign(new Error('changed'), { status: 409 });
      }
      // The redo landed: the project now lists what it wrote.
      info.current = infoWith(ops[0].value);
      return [];
    },
  };
});

afterEach(async () => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  if (view) await view.unmount();
  view = null;
});

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const addButtons = () =>
  [...view.container.querySelectorAll('button')].filter((b) =>
    b.textContent.trim().startsWith('Add '),
  );

describe('UD Validation, Add', () => {
  it('writes the list with the values added, expecting it, and redoes it once after a 409', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ProjectValidation />
      </MemoryRouter>,
    );
    await view.step(settle);
    const [uposAdd] = addButtons();
    await view.step(async () => {
      uposAdd.click();
      await settle();
    });
    const cells = (ops) => ops.filter((o) => !o.cell.endsWith('/constraints'));
    expect(batches.map(cells)).toEqual([
      [
        {
          cell: 'span:upos/ud.vocab',
          value: ['NOUN', 'VERB', 'X'],
          audit: undefined,
          options: { expected: ['NOUN', 'VERB'] },
        },
        // The mode the list's rule is made of, read absent (H3-7-6).
        {
          cell: 'span:upos/ud.vocabMode',
          value: undefined,
          audit: undefined,
          options: { expected: null },
        },
      ],
      [
        {
          cell: 'span:upos/ud.vocab',
          value: ['NOUN', 'VERB', 'ADJ', 'X'],
          audit: undefined,
          options: { expected: ['NOUN', 'VERB', 'ADJ'] },
        },
        // The mode the list's rule is made of, read absent (H3-7-6).
        {
          cell: 'span:upos/ud.vocabMode',
          value: undefined,
          audit: undefined,
          options: { expected: null },
        },
      ],
    ]);
    expect(client.current.projects.get).toHaveBeenCalledWith('p1');
  });

  it('writes the feature inventory on its own, expecting what is stored', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ProjectValidation />
      </MemoryRouter>,
    );
    await view.step(settle);
    const featsAdd = addButtons().at(-1);
    await view.step(async () => {
      featsAdd.click();
      await settle();
    });
    expect(batches).toEqual([]);
    expect(client.current.spanLayers.setConfig.mock.calls).toEqual([
      [
        'feats',
        'ud',
        'inventory',
        [{ key: 'Number', values: ['Sing', 'Plur'] }],
        undefined,
        { expected: INVENTORY },
      ],
    ]);
  });

  // The redo writes to the layer the project read again names, as the vocab
  // lists do, so a features layer replaced since the scan gets the values.
  it('redoes the feature inventory on the features layer it read again', async () => {
    client.current.spanLayers.setConfig = vi.fn(async () => {
      if (client.current.spanLayers.setConfig.mock.calls.length === 1) {
        info.current = { ...infoWith(['NOUN', 'VERB']), featuresLayer: layer('feats2', {}) };
        throw Object.assign(new Error('changed'), { status: 409 });
      }
    });
    view = await renderComponent(
      <MemoryRouter>
        <ProjectValidation />
      </MemoryRouter>,
    );
    await view.step(settle);
    const featsAdd = addButtons().at(-1);
    await view.step(async () => {
      featsAdd.click();
      await settle();
    });
    expect(client.current.spanLayers.setConfig.mock.calls.map((c) => c[0])).toEqual([
      'feats',
      'feats2',
    ]);
  });

  // The page stays: the project is read again quietly and the check runs
  // again on what it says, so the list no longer shows what was added and
  // nothing else on the page is thrown away.
  it('reads the project again and checks again, with no page reload', async () => {
    view = await renderComponent(
      <MemoryRouter>
        <ProjectValidation />
      </MemoryRouter>,
    );
    await view.step(settle);
    const queriesBefore = client.current.query.mock.calls.length;
    const [uposAdd] = addButtons();
    await view.step(async () => {
      uposAdd.click();
      await settle();
    });
    expect(reload).not.toHaveBeenCalled();
    expect(managed.fetches).toEqual([{ quiet: true }]);
    // The upos list now holds X: the check finds nothing off-list there.
    expect(client.current.query.mock.calls.length).toBeGreaterThan(queriesBefore);
    expect(addButtons()).toHaveLength(1);
    expect(view.container.textContent).toContain('Everything stored is on the list.');
  });
});

// H17-2: the dependency relation list governs the enhanced graph too, so a
// label stored there off the list is named with the tree's, and where it is
// is looked up in both layers.
describe('UD Validation, enhanced relations', () => {
  it('names an off-list label stored only in the enhanced graph, and finds it there', async () => {
    info.current = {
      ...infoWith(['NOUN']),
      sentenceTokenLayer: { id: 'sent' },
      relationLayer: { id: 'rel', config: { ud: {} } },
      enhancedRelationLayer: { id: 'erel', config: { ud: {} } },
      vocab: { ...infoWith(['NOUN']).vocab, deprel: ['nsubj'] },
    };
    const byLayer = { rel: [['nsubj', 2]], erel: [['bogus', 1]], upos: [], feats: [] };
    client.current.query = vi.fn(async (q) => {
      const layerId = JSON.stringify(q)
        .match(/"layer":"(\w+)"/g)
        .at(-1)
        .slice(9, -1);
      if (JSON.stringify(q).includes('"group":["?d","?S"]'))
        return { results: layerId === 'erel' ? [['d1', 's1']] : [] };
      return { results: byLayer[layerId] || [] };
    });
    client.current.projects.listDocuments = vi.fn(async () => [{ id: 'd1', name: 'Doc one' }]);
    view = await renderComponent(
      <MemoryRouter>
        <ProjectValidation />
      </MemoryRouter>,
    );
    await view.step(settle);
    const text = view.container.textContent;
    expect(text).toContain('bogus');
    expect(text).not.toContain('nsubj');
    const row = [...view.container.querySelectorAll('button')].find((b) =>
      b.textContent.includes('bogus'),
    );
    await view.step(async () => {
      row.click();
      await settle();
    });
    expect(view.container.textContent).toContain('Doc one');
  });
});

describe('UD Validation, where a value is', () => {
  const COUNTED = '"group":["?d","?S"]';
  const openRow = async (value) => {
    await view.step(async () => {
      [...view.container.querySelectorAll('button')]
        .find((b) => b.querySelector('code')?.textContent === value)
        .click();
      await settle();
    });
  };
  const mount = async (where) => {
    info.current = { ...infoWith(['NOUN']), sentenceTokenLayer: { id: 'sent' } };
    client.current.query = vi.fn(async (q) => {
      const text = JSON.stringify(q);
      if (text.includes(COUNTED)) return where();
      return { results: text.includes('"feats"') ? [] : [['X', 3]] };
    });
    client.current.projects.listDocuments = vi.fn(async () => [{ id: 'd1', name: 'Doc one' }]);
    view = await renderComponent(
      <MemoryRouter>
        <ProjectValidation />
      </MemoryRouter>,
    );
    await view.step(settle);
  };

  // core-layers-constraints-r1#2: "3 times" listed two links.
  it('says how many times a sentence holds it', async () => {
    await mount(async () => ({
      results: [
        ['d1', 's1', 2],
        ['d1', 's2', 1],
      ],
    }));
    await openRow('X');
    expect([...view.container.querySelectorAll('a')].map((a) => a.textContent)).toEqual([
      'occurrence 1 (2 times)',
      'occurrence 2',
    ]);
  });

  // core-layers-constraints-r1#3
  it('searches again when a row whose search failed is opened again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const where = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ results: [['d1', 's1', 1]] });
    await mount(where);
    await openRow('X');
    expect(view.container.textContent).toContain('Failed to search for this value.');
    await openRow('X');
    expect(where).toHaveBeenCalledTimes(1);
    await openRow('X');
    expect(view.container.textContent).not.toContain('Failed to search for this value.');
    expect(view.container.textContent).toContain('Doc one');
  });
});
