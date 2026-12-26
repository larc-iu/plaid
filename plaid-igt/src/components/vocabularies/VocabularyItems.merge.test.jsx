import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { settle } from '@/domain/test-helpers.js';

// Merging entries from the Entries screen: a maintainer ticks two or more,
// presses Merge, picks the one to keep, and what is sent is what Bulk Edit's
// Merge panel sends for the same entries (one implementation,
// projects/bulk/useMergeEntries.js).

const feedback = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
  isPermissionError: () => false,
  humanizeError: (e) => `said: ${e.message}`,
}));
vi.mock('@/utils/feedback', () => feedback);
const confirm = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@ui/components/shared/ConfirmProvider', () => ({ useConfirm: () => confirm }));
vi.mock('@ui/domain/useCommentStore', () => ({ useCommentStore: () => 0 }));
vi.mock('@ui/components/assistant/useAssistantAvailable.js', () => ({
  useAssistantAvailable: () => false,
}));
vi.mock('@ui/components/assistant/subject.js', () => ({
  useAskAssistant: () => null,
  useAssistantSubject: () => {},
}));
vi.mock('@ui/components/assistant/useDock.js', () => ({ useWideEnoughToDock: () => false }));
const auth = vi.hoisted(() => ({ client: null, user: { id: 'u1', isAdmin: false } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));

const { VocabularyItems } = await import('./VocabularyItems.jsx');
const { MergePanel } = await import('../projects/bulk/MergePanel.jsx');
const { WriteQueue } = await import('@ui/domain/WriteQueue.js');
const { normalizeVocabFields } = await import('@/domain/vocabFields');
const { readVocabFields } = await import('@/domain/igtConfig');

const CONFIG = {
  igt: { fields: { gloss: { inline: true }, seeAlso: { type: 'item', many: true } } },
};
const FIELDS = normalizeVocabFields(readVocabFields(CONFIG));
const ex = (token) => ({ document: 'doc1', token });
// Two entries spelled alike, a sense under the second, an entry whose See
// also names it, and one that has nothing to do with them.
const ITEMS = [
  { id: 'd1', form: 'dog', metadata: { gloss: 'chien', examples: [ex('t1')] } },
  { id: 'd2', form: 'dog', metadata: { gloss: 'cane', morphType: 'stem', examples: [ex('t2')] } },
  { id: 's1', form: 'dog', metadata: { parent: 'd2', senseOrder: 1 } },
  { id: 'c1', form: 'cat', metadata: { seeAlso: ['d2'] } },
  { id: 'b1', form: 'bird', metadata: {} },
];
// The links of each entry: [document, link, word], in two documents.
const LINKS = {
  d2: [
    ['doc1', 'l1', 't1'],
    ['doc2', 'l2', 't9'],
  ],
};

const makeClient = () => {
  const client = {
    items: structuredClone(ITEMS),
    operations: [],
    ops: [],
    log: [],
    refuse: null,
    failCount: false,
    linked: true,
    projects: { list: async () => (client.linked ? [{ id: 'p1', vocabs: [{ id: 'v1' }] }] : []) },
    vocabLayers: {
      get: async (id, withItems) => ({
        id,
        name: 'Lexicon',
        project: 'p1',
        timeModified: null,
        config: CONFIG,
        ...(withItems ? { items: structuredClone(client.items) } : {}),
      }),
    },
    vocabItems: {
      get: async (id) => structuredClone(client.items.find((i) => i.id === id)),
      bulkUpdate: async () => {
        await new Promise((r) => (client.landSave = r));
        client.log.push('save');
      },
    },
    tokenLayers: { get: async () => ({}) },
    query: async (q) => {
      const of = q.where.find((c) => c[0] === '=' && c[1] === '?v.id');
      if (!of) return { results: [] };
      // The open entry's concordance asks the same way, and is not the merge's.
      if (['d1', 'd2'].includes(of[2])) client.log.push(`count ${of[2]}`);
      if (client.failCount) throw new Error('count failed');
      return { results: (LINKS[of[2]] || []).map((row) => [...row, 1]) };
    },
    withOperation: async (label, fn, opts) => {
      client.operations.push([label, opts?.kind, opts?.ref]);
      return fn(() => {});
    },
    batched: async (fn) => {
      const ops = [];
      await fn({
        vocabItems: {
          bulkUpdate: (u) => ops.push(['bulkUpdate', u]),
          merge: (s, l) => ops.push(['merge', s, l]),
        },
      });
      client.log.push('merge');
      client.ops.push(...ops);
      if (client.refuse) throw client.refuse;
      const [, , losers] = ops.at(-1);
      const removed = client.items.filter((it) => losers.includes(it.id)).map((it) => it.id);
      client.items = client.items.filter((it) => !losers.includes(it.id));
      return ops.map(([kind]) => ({
        status: 200,
        body: kind === 'merge' ? { moved: 2, duplicates: 0, removed } : {},
      }));
    },
  };
  return client;
};

const where = { current: null };
const Location = () => {
  const loc = useLocation();
  where.current = `${loc.pathname}${loc.search}`;
  return null;
};
const mount = async (client, { at = '/v', canManage = true } = {}) => {
  auth.client = client;
  const view = await renderComponent(
    <MemoryRouter initialEntries={[at]}>
      <Location />
      <VocabularyItems
        vocabularyId="v1"
        vocabulary={{ id: 'v1', name: 'Lexicon', project: 'p1', config: CONFIG }}
        client={client}
        fields={FIELDS}
        writes={new WriteQueue()}
        canManage={canManage}
        canEditEntries
      />
    </MemoryRouter>,
  );
  await wait(view);
  return view;
};
const wait = async (view) => {
  for (let i = 0; i < 8; i++)
    await view.step(async () => {
      await new Promise((r) => setTimeout(r, 1));
      await settle();
    });
};
const button = (label) =>
  all(document.body, 'button').find((b) => b.textContent.trim() === label) ?? null;
const box = (label) => document.body.querySelector(`input[aria-label="${label}"]`);
const dialog = () => document.body.querySelector('[role="dialog"]');
const inDialog = (label) => all(dialog(), 'button').find((b) => b.textContent.trim() === label);
const press = async (view, el) => {
  await view.step(() => el.click());
  await wait(view);
};
const tick = async (view, ...names) => {
  for (const name of names) await press(view, box(`Select ${name}`));
};
const openMerge = async (view, ...names) => {
  await tick(view, ...names);
  await press(view, button('Merge'));
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  confirm.mockImplementation(async () => true);
});

describe('merging the entries ticked in the Entries list', () => {
  it('sends what Bulk Edit sends for the same merge', async () => {
    const bulk = makeClient();
    auth.client = bulk;
    const panel = await renderComponent(
      <MemoryRouter>
        <MergePanel
          project={{
            id: 'p1',
            name: 'Story',
            maintainers: ['u1'],
            vocabs: [{ id: 'v1', name: 'Lexicon', project: 'p1' }],
          }}
          client={bulk}
        />
      </MemoryRouter>,
    );
    await wait(panel);
    for (const name of ['dog 1', 'dog 2']) await press(panel, box(`Merge ${name}`));
    await press(panel, button('Preview'));
    await press(panel, button('Apply 1 change'));
    await press(panel, button('Apply'));
    const bulkSaid = [...feedback.notifySuccess.mock.calls];
    expect(bulkSaid).toHaveLength(1);
    feedback.notifySuccess.mockClear();
    await panel.unmount();

    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'dog 1', 'dog 2');
    await press(view, inDialog('Merge'));

    expect(client.ops).toEqual(bulk.ops);
    expect(client.operations).toEqual(bulk.operations);
    expect(feedback.notifySuccess.mock.calls).toEqual(bulkSaid);
    // And that is: the survivor's examples and type, the sense and the
    // reference that named dog₂, then the merge, in one batch.
    expect(client.operations).toEqual([
      ['Merge 1 lexicon entry into “dog 1”', 'bulk-edit', 'action:merge'],
    ]);
    expect(client.ops.map(([kind]) => kind)).toEqual(['bulkUpdate', 'merge']);
    expect(client.ops[0][1].map((u) => u.id).sort()).toEqual(['c1', 'd1', 's1']);
    expect(client.ops[1]).toEqual(['merge', 'd1', ['d2']]);
    await view.unmount();
  });

  it('says what will happen, then lists the survivor, open, with nothing ticked', async () => {
    const view = await mount(makeClient());
    await tick(view, 'dog 1');
    expect(document.body.textContent).toContain('1 entry ticked');
    expect(button('Merge')).toBeNull();
    await openMerge(view, 'dog 2');
    expect(dialog().textContent).toContain('Merge 2 entries');
    expect(dialog().textContent).toContain('dog2 → dog1: 2 links in 2 documents will follow.');
    expect(dialog().textContent).toContain('takes the type stem.');
    // Each entry in full, so what is lost is plain.
    expect(dialog().textContent).toContain('chien');
    expect(dialog().textContent).toContain('cane');
    await press(view, inDialog('Merge'));
    expect(dialog()).toBeNull();
    expect(where.current).toBe('/v?item=d1');
    expect(all(document.body, 'li a').map((a) => a.getAttribute('href'))).not.toContain(
      '/v?item=d2',
    );
    expect(document.body.textContent).not.toContain('ticked');
    await view.unmount();
  });

  it('keeps the entry chosen, and counts again for it', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'dog 1', 'dog 2');
    await press(view, box('Keep dog 2'));
    expect(dialog().textContent).toContain('dog1 → dog2: 0 links in 0 documents will follow.');
    await press(view, inDialog('Merge'));
    expect(client.ops.at(-1)).toEqual(['merge', 'd2', ['d1']]);
    await view.unmount();
  });

  it('merges more than two, ticked across searches', async () => {
    const client = makeClient();
    const view = await mount(client);
    await tick(view, 'bird');
    const search = document.body.querySelector('input[placeholder="Search entries…"]');
    await view.step(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'cat');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(view);
    expect(box('Select bird')).toBeNull();
    await tick(view, 'cat');
    await view.step(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
        search,
        'chien',
      );
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(view);
    await openMerge(view, 'dog 1');
    await press(view, inDialog('Merge'));
    expect(client.ops.at(-1)).toEqual(['merge', 'b1', ['c1', 'd1']]);
    await view.unmount();
  });

  it('clears a search that would hide the survivor, and keeps one that lists it', async () => {
    const type = async (view, text) => {
      const search = document.body.querySelector('input[placeholder="Search entries…"]');
      await view.step(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, text);
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await wait(view);
      return search;
    };
    for (const [first, last, left] of [
      ['bird', 'cat', ''],
      ['dog', 'dog', 'dog'],
    ]) {
      const view = await mount(makeClient());
      await type(view, first);
      await tick(view, first === 'dog' ? 'dog 1' : first);
      const search = await type(view, last);
      await openMerge(view, last === 'dog' ? 'dog 2' : last);
      await press(view, inDialog('Merge'));
      expect(search.value).toBe(left);
      expect(document.body.querySelector('li a[data-selected="true"]')).not.toBeNull();
      await view.unmount();
    }
  });

  it('shows the entries as someone else left them since the list was read', async () => {
    const client = makeClient();
    const view = await mount(client, { at: '/v?item=d2' });
    await tick(view, 'dog 1', 'dog 2');
    client.items.find((it) => it.id === 'd2').metadata.gloss = 'hound';
    await press(view, button('Merge'));
    expect(dialog().textContent).toContain('hound');
    expect(dialog().textContent).not.toContain('cane');
    expect(inDialog('Merge').disabled).toBe(false);
    await press(view, inDialog('Cancel'));
    // The open entry follows, and does not read as typed in.
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(button('Save').disabled).toBe(true);
    await view.unmount();
  });

  it('merges nothing when the other entry went before the dialog opened', async () => {
    const client = makeClient();
    const view = await mount(client);
    await tick(view, 'dog 1', 'dog 2');
    client.items = client.items.filter((it) => it.id !== 'd2');
    await press(view, button('Merge'));
    expect(dialog().textContent).toContain('Merge 1 entry');
    expect(inDialog('Merge').disabled).toBe(true);
    expect(client.ops).toEqual([]);
    await view.unmount();
  });

  it('goes to the survivor when the open entry is merged away', async () => {
    const view = await mount(makeClient(), { at: '/v?item=d2' });
    await openMerge(view, 'dog 1', 'dog 2');
    await press(view, inDialog('Merge'));
    expect(where.current).toBe('/v?item=d1');
    expect(document.body.textContent).not.toContain('This entry was deleted.');
    expect(document.body.querySelector('input[id$="-form"]').value).toBe('dog');
    await view.unmount();
  });

  it('asks before it takes typing in the open entry, and stops on Cancel', async () => {
    confirm.mockImplementation(async () => false);
    const view = await mount(makeClient(), { at: '/v?item=b1' });
    const form = document.body.querySelector('input[id$="-form"]');
    await view.step(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(form, 'birds');
      form.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await openMerge(view, 'dog 1', 'dog 2');
    expect(confirm.mock.calls[0][0].title).toBe('Discard unsaved changes?');
    expect(dialog()).toBeNull();
    expect(form.value).toBe('birds');
    await view.unmount();
  });

  it('waits for a save still on its way before it counts', async () => {
    const client = makeClient();
    const view = await mount(client, { at: '/v?item=b1' });
    const form = document.body.querySelector('input[id$="-form"]');
    await view.step(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(form, 'birds');
      form.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(view, button('Save'));
    await openMerge(view, 'dog 1', 'dog 2');
    expect(client.log).toEqual([]);
    expect(inDialog('Merge').disabled).toBe(true);
    client.landSave();
    await wait(view);
    expect(client.log).toEqual(['save', 'count d2', 'count d1']);
    expect(inDialog('Merge').disabled).toBe(false);
    await view.unmount();
  });

  it('gives a writer no tick boxes', async () => {
    const view = await mount(makeClient(), { canManage: false });
    expect(all(document.body, 'li')).not.toHaveLength(0);
    expect(all(document.body, 'input[type="checkbox"]')).toHaveLength(0);
    await view.unmount();
  });

  it('counts no links where no project links the vocabulary', async () => {
    const client = makeClient();
    client.linked = false;
    const view = await mount(client);
    await openMerge(view, 'dog 1', 'dog 2');
    expect(client.log).toEqual([]);
    expect(dialog().textContent).toContain('0 links in 0 documents will follow.');
    await press(view, inDialog('Merge'));
    expect(client.ops.at(-1)).toEqual(['merge', 'd1', ['d2']]);
    await view.unmount();
  });
});

describe('a merge that does not land', () => {
  it('changes nothing on a server error, says so, and can be pressed again', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'dog 1', 'dog 2');
    client.refuse = Object.assign(new Error('HTTP 500'), { status: 500, method: 'POST' });
    await press(view, inDialog('Merge'));
    expect(feedback.notifyError).toHaveBeenCalledWith('said: HTTP 500', 'Failed to apply');
    expect(feedback.notifySuccess).not.toHaveBeenCalled();
    expect(box('Select dog 2').checked).toBe(true);
    client.refuse = null;
    await press(view, inDialog('Merge'));
    expect(dialog()).toBeNull();
    expect(box('Select dog 2')).toBeNull();
    await view.unmount();
  });

  it('closes and shows the entries as they are when someone deleted the survivor', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'dog 1', 'dog 2');
    client.items = client.items.filter((it) => it.id !== 'd1');
    client.refuse = Object.assign(new Error('HTTP 403'), {
      status: 403,
      method: 'POST',
      responseData: { unresolved: true },
    });
    await press(view, inDialog('Merge'));
    expect(feedback.notifyError).toHaveBeenCalledWith('said: HTTP 403', 'Failed to apply');
    expect(dialog()).toBeNull();
    // One dog left, so it has no number, and it is still ticked.
    expect(document.body.textContent).toContain('1 entry ticked');
    await view.unmount();
  });

  it('asks for the survivor again when it went and two others are ticked', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'dog 1', 'bird', 'cat');
    client.items = client.items.filter((it) => it.id !== 'd1');
    client.refuse = Object.assign(new Error('HTTP 403'), {
      status: 403,
      method: 'POST',
      responseData: { unresolved: true },
    });
    await press(view, inDialog('Merge'));
    expect(all(dialog(), 'input[type="radio"]').map((x) => x.checked)).toEqual([false, false]);
    expect(inDialog('Merge').disabled).toBe(true);
    await view.unmount();
  });

  // The server may have merged them: the list says which.
  it('reads the entries again when no answer came', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'dog 1', 'dog 2');
    client.items = client.items.filter((it) => it.id !== 'd2');
    client.refuse = Object.assign(new Error('HTTP 504'), { status: 504, method: 'POST' });
    await press(view, inDialog('Merge'));
    expect(feedback.notifyError).toHaveBeenCalled();
    expect(dialog()).toBeNull();
    await view.unmount();
  });

  it('offers Preview when the links could not be counted, and no Merge before it', async () => {
    const client = makeClient();
    client.failCount = true;
    const view = await mount(client);
    await openMerge(view, 'dog 1', 'dog 2');
    expect(feedback.notifyError).toHaveBeenCalledTimes(1);
    expect(inDialog('Merge').disabled).toBe(true);
    client.failCount = false;
    await press(view, inDialog('Preview'));
    expect(inDialog('Merge').disabled).toBe(false);
    await view.unmount();
  });
});
