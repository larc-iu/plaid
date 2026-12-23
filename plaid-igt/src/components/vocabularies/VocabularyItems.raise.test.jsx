import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// Add headword makes a new entry over the open one under an id this page
// minted, and the open one becomes its first sense. The create and the
// repoint are one batch, so a refused repoint leaves no headword without a
// sense.

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
  isPermissionError: () => false,
  humanizeError: (e) => String(e),
}));
vi.mock('@ui/components/shared/ConfirmProvider', () => ({ useConfirm: () => async () => true }));
vi.mock('@ui/domain/useCommentStore', () => ({ useCommentStore: () => 0 }));
vi.mock('@ui/components/assistant/useAssistantAvailable.js', () => ({
  useAssistantAvailable: () => false,
}));
vi.mock('@ui/components/assistant/subject.js', () => ({
  useAskAssistant: () => null,
  useAssistantSubject: () => {},
}));
vi.mock('@ui/components/assistant/useDock.js', () => ({ useWideEnoughToDock: () => false }));

// The entry's links go with it, in every document, so the project precedent
// reads an editor took before (precedentCache.js) are dropped.
const precedent = vi.hoisted(() => ({ dropPrecedent: vi.fn() }));
vi.mock('@/domain/precedentCache', () => precedent);

const auth = vi.hoisted(() => ({ client: null, user: { id: 'u', isAdmin: true } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));

const { VocabularyItems } = await import('./VocabularyItems.jsx');
const { WriteQueue } = await import('@ui/domain/WriteQueue.js');
const { notifyError } = await import('@/utils/feedback');

const FIELDS = [{ name: 'gloss', type: 'text' }];
const ITEMS = [{ id: 'kai', form: 'kai', metadata: { gloss: 'go' } }];

const stub = ({ refuseRepoint = false, items = ITEMS, now = {} } = {}) => {
  // Every write the server holds, and the batches they went in.
  const stored = [];
  const batches = [];
  const ops = [];
  const client = {
    ops,
    withOperation: (label, fn, opts) => {
      ops.push({ label, opts });
      return fn();
    },
    query: async () => ({ results: [] }),
    vocabLayers: {
      get: async () => ({ id: 'v1', name: 'Lexicon', config: {}, items }),
    },
    projects: { list: async () => [] },
    vocabItems: {
      // The entry as the server holds it, `now` what someone else saved.
      get: async (id) => now[id] ?? items.find((i) => i.id === id),
      create: async (layer, form, metadata, message, opts) => {
        stored.push(['create', form, opts?.id, metadata]);
        return { id: opts?.id };
      },
      bulkUpdate: async (updates) => {
        if (refuseRepoint) throw Object.assign(new Error('refused'), { status: 403 });
        stored.push(['bulkUpdate', updates.map((u) => u.id), updates]);
      },
    },
    // One transaction: the queued writes land together or not at all.
    batched: async (fn) => {
      const queued = [];
      const ops = [];
      await fn({
        vocabItems: {
          create: async (...args) => {
            ops.push('create');
            queued.push(() => client.vocabItems.create(...args));
            return { batched: true };
          },
          bulkUpdate: async (u) => {
            ops.push('bulkUpdate');
            queued.push(() => client.vocabItems.bulkUpdate(u));
            return { batched: true };
          },
        },
      });
      batches.push(ops);
      const before = stored.length;
      try {
        for (const run of queued) await run();
      } catch (e) {
        stored.length = before;
        throw e;
      }
    },
  };
  return { client, stored, batches };
};

const open = async (client, fields = FIELDS) => {
  auth.client = client;
  const view = await renderComponent(
    <MemoryRouter initialEntries={['/vocabularies/v1?item=kai']}>
      <VocabularyItems
        vocabularyId="v1"
        vocabulary={{ id: 'v1' }}
        client={client}
        fields={fields}
        writes={new WriteQueue()}
      />
    </MemoryRouter>,
  );
  for (let i = 0; i < 4; i++) await view.step(async () => {});
  return view;
};

const raise = async (view) => {
  const button = all(document.body, 'button').find((n) =>
    n.textContent.trim().endsWith('Add headword'),
  );
  expect(button).toBeTruthy();
  await view.step(() => button.click());
  for (let i = 0; i < 6; i++)
    await view.step(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
};

describe('Add headword', () => {
  it('creates the headword and makes the entry its sense in one batch', async () => {
    const { client, stored, batches } = stub();
    const view = await open(client);
    await raise(view);
    expect(batches).toEqual([['create', 'bulkUpdate']]);
    const created = stored.find((w) => w[0] === 'create');
    expect(created[1]).toBe('kai');
    expect(created[2]).toMatch(/^[0-9a-f-]{36}$/);
    expect(stored.find((w) => w[0] === 'bulkUpdate')[1]).toEqual(['kai']);
    // A3-1: the operation names the id it mints, as "Add entry" does, so a
    // create refused id-taken after a lost answer answers as made.
    const op = client.ops.find((o) => o.label.startsWith('Add a headword'));
    expect([...op.opts.minted]).toEqual([created[2]]);
    await view.unmount();
  });

  it('leaves no headword when the repoint is refused', async () => {
    const { client, stored } = stub({ refuseRepoint: true });
    const view = await open(client);
    await raise(view);
    expect(stored).toEqual([]);
    await view.unmount();
  });

  it('keeps the place of the entry among the ones spelled alike, never reordered (r2#5)', async () => {
    const { client, stored } = stub({
      items: [...ITEMS, { id: 'kai2', form: 'kai', metadata: { gloss: 'food' } }],
    });
    const view = await open(client);
    await raise(view);
    expect(stored.find((w) => w[0] === 'create')[3]).toEqual({ homograph: 1 });
    expect(stored.find((w) => w[0] === 'bulkUpdate')[2][1]).toEqual({
      id: 'kai2',
      metadata: [{ op: 'set', path: ['homograph'], value: 2 }],
    });
    await view.unmount();
  });

  it('leaves stored numbers as they are, gaps included', async () => {
    const { client, stored } = stub({
      items: [
        { id: 'kai', form: 'kai', metadata: { homograph: 3 } },
        { id: 'kai2', form: 'kai', metadata: { homograph: 1 } },
      ],
    });
    const view = await open(client);
    await raise(view);
    expect(stored.find((w) => w[0] === 'create')[3]).toEqual({ homograph: 3 });
    expect(stored.find((w) => w[0] === 'bulkUpdate')[1]).toEqual(['kai']);
    await view.unmount();
  });

  it('is refused when someone else changed a headword field since the page was read (two-tabs-r2#2)', async () => {
    const etymology = [...FIELDS, { name: 'etymology', type: 'text', scope: 'entry' }];
    for (const was of ['x', undefined]) {
      const { client, stored } = stub({
        items: [{ id: 'kai', form: 'kai', metadata: { gloss: 'go', etymology: was } }],
        now: { kai: { id: 'kai', form: 'kai', metadata: { gloss: 'go', etymology: 'y' } } },
      });
      const view = await open(client, etymology);
      notifyError.mockClear();
      await raise(view);
      expect(stored).toEqual([]);
      expect(notifyError).toHaveBeenCalledWith(
        'Changed elsewhere. Now showing the latest version. Redo your edit.',
        'Failed to add the headword',
      );
      await view.unmount();
    }
  });
});
