import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { settle } from '@/domain/test-helpers.js';

// Merging entries from an open entry: a maintainer presses Merge, adds the other
// entries in the dialog, picks the one to keep, and what is sent is what Bulk
// Edit's Merge panel sends for the same entries (one implementation,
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
const mount = async (client, { at = '/v?item=d1', canManage = true } = {}) => {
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
const type = async (view, input, text) => {
  await view.step(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await wait(view);
};
const key = async (view, el, name) => {
  await view.step(() =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })),
  );
  await wait(view);
};
const search = () => dialog().querySelector('[role="combobox"]');
const options = () => all(dialog(), '[role="option"]').map((o) => o.textContent);
const listSearch = () => document.body.querySelector('input[placeholder="Search entries…"]');
const row = (id) => all(document.body, 'li a').find((a) => a.getAttribute('href').endsWith(id));
// Types part of an entry's form or gloss and adds the first entry found.
const add = async (view, text) => {
  await type(view, search(), text);
  await key(view, search(), 'Enter');
};
// Merge pressed on the open entry, and an entry added for each text.
const openMerge = async (view, ...texts) => {
  await press(view, button('Merge'));
  for (const text of texts) await add(view, text);
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  confirm.mockImplementation(async () => true);
});

describe('merging other entries with the open one', () => {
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
    await openMerge(view, 'cane');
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

  it('says what will happen, then has the kept entry open and focused in the list', async () => {
    const view = await mount(makeClient());
    await openMerge(view);
    expect(dialog().textContent).toContain('Merge entries');
    expect(inDialog('Merge').disabled).toBe(true);
    expect(dialog().textContent).toContain('Add an entry to merge.');
    await add(view, 'cane');
    expect(dialog().textContent).not.toContain('Add an entry to merge.');
    expect(dialog().textContent).toContain('dog2 → dog1: 2 links in 2 documents will follow.');
    expect(dialog().textContent).toContain('takes the type stem.');
    // Each entry in full, so what is lost is plain.
    expect(dialog().textContent).toContain('chien');
    expect(dialog().textContent).toContain('cane');
    await press(view, inDialog('Merge'));
    expect(dialog()).toBeNull();
    expect(where.current).toBe('/v?item=d1');
    expect(row('item=d2')).toBeUndefined();
    expect(document.activeElement).toBe(row('item=d1'));
    await view.unmount();
  });

  it('starts in the search box, on the entries spelled alike, its own senses last', async () => {
    const view = await mount(makeClient(), { at: '/v?item=d2' });
    await openMerge(view);
    expect(document.activeElement).toBe(search());
    expect(options()).toEqual(['dog1chien0 uses', 'dog2.10 uses']);
    await view.unmount();
  });

  it('finds any other entry by its form or gloss, and says when there is none', async () => {
    const view = await mount(makeClient());
    await openMerge(view);
    await type(view, search(), 'bir');
    expect(options()).toEqual(['bird0 uses']);
    await type(view, search(), 'cane');
    expect(options()).toEqual(['dog2cane0 uses']);
    await type(view, search(), 'zzz');
    expect(options()).toEqual([]);
    expect(dialog().textContent).toContain('No matches');
    // The open entry is in the merge already.
    await type(view, search(), 'chien');
    expect(options()).toEqual([]);
    await view.unmount();
  });

  it('adds an entry with the arrow keys and Enter, or with a press', async () => {
    const view = await mount(makeClient());
    await openMerge(view);
    await key(view, search(), 'ArrowDown');
    await key(view, search(), 'Enter');
    expect(box('Keep dog 2.1')).not.toBeNull();
    // It is offered no more, and the box is ready for the next.
    expect(options()).toEqual(['dog2cane0 uses']);
    expect(document.activeElement).toBe(search());
    await view.step(() =>
      dialog()
        .querySelector('[role="option"]')
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
    );
    await wait(view);
    expect(box('Keep dog 2')).not.toBeNull();
    expect(options()).toEqual([]);
    expect(document.activeElement).toBe(search());
    await view.unmount();
  });

  it('adds one entry for a held Enter and for a double click', async () => {
    const view = await mount(makeClient());
    await openMerge(view);
    const send = (el, event) => view.step(() => el.dispatchEvent(event));
    const init = { bubbles: true, cancelable: true };
    // The Enter that pressed Merge, still held down.
    await send(search(), new KeyboardEvent('keydown', { ...init, key: 'Enter', repeat: true }));
    expect(all(dialog(), 'input[type="radio"]')).toHaveLength(1);
    // The next entry moves up under the second press.
    for (const detail of [1, 2])
      await send(
        dialog().querySelector('[role="option"]'),
        new MouseEvent('mousedown', { ...init, detail }),
      );
    await wait(view);
    expect(all(dialog(), 'input[type="radio"]')).toHaveLength(2);
    await view.unmount();
  });

  it('says so when no other entry is spelled alike', async () => {
    const view = await mount(makeClient(), { at: '/v?item=b1' });
    await openMerge(view);
    expect(options()).toEqual([]);
    expect(dialog().textContent).toContain('No other entry is spelled alike.');
    await view.unmount();
  });

  it('takes an added entry out again, and never the open one', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'cane', 'cat');
    const remove = (name) => dialog().querySelector(`button[aria-label="Remove ${name}"]`);
    expect(remove('dog 1')).toBeNull();
    await press(view, box('Keep dog 2'));
    await press(view, remove('dog 2'));
    expect(document.activeElement).toBe(search());
    expect(box('Keep dog 2')).toBeNull();
    // It was the one to keep: the open entry is again.
    expect(box('Keep dog 1').checked).toBe(true);
    expect(dialog().textContent).toContain('cat → dog1: 0 links in 0 documents will follow.');
    await press(view, inDialog('Merge'));
    expect(client.ops.at(-1)).toEqual(['merge', 'd1', ['c1']]);
    await view.unmount();
  });

  it('counts again for an entry taken out and added again', async () => {
    const view = await mount(makeClient());
    await openMerge(view, 'cane');
    await press(view, dialog().querySelector('button[aria-label="Remove dog 2"]'));
    expect(inDialog('Merge').disabled).toBe(true);
    await add(view, 'cane');
    expect(dialog().textContent).toContain('dog2 → dog1: 2 links in 2 documents will follow.');
    expect(inDialog('Merge').disabled).toBe(false);
    await view.unmount();
  });

  it('merges nothing on Escape, and focus is on Merge again', async () => {
    const client = makeClient();
    const view = await mount(client);
    await view.step(() => button('Merge').focus());
    await openMerge(view, 'cane');
    await key(view, search(), 'Escape');
    expect(dialog()).toBeNull();
    expect(client.ops).toEqual([]);
    expect(document.activeElement).toBe(button('Merge'));
    await view.unmount();
  });

  it('keeps the entry chosen, counts again for it, and opens it', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'cane');
    await press(view, box('Keep dog 2'));
    expect(dialog().textContent).toContain('dog1 → dog2: 0 links in 0 documents will follow.');
    await press(view, inDialog('Merge'));
    expect(client.ops.at(-1)).toEqual(['merge', 'd2', ['d1']]);
    // It is not the first row of the list, so focus was put there for it.
    expect(where.current).toBe('/v?item=d2');
    expect(row('item=')).not.toBe(row('item=d2'));
    expect(document.activeElement).toBe(row('item=d2'));
    await view.unmount();
  });

  it('turns the list to the kept entry when that is on another page', async () => {
    const client = makeClient();
    for (let i = 0; i < 250; i += 1)
      client.items.push({ id: `x${i}`, form: `x${i}`, metadata: {} });
    client.items.push({ id: 'zz', form: 'zebra', metadata: {} });
    const view = await mount(client);
    expect(row('item=zz')).toBeUndefined();
    await openMerge(view, 'zebra');
    await press(view, box('Keep zebra'));
    await press(view, inDialog('Merge'));
    expect(document.activeElement).toBe(row('item=zz'));
    await view.unmount();
  });

  it('merges more than two', async () => {
    const client = makeClient();
    const view = await mount(client, { at: '/v?item=b1' });
    await openMerge(view, 'cat', 'chien');
    await press(view, inDialog('Merge'));
    expect(client.ops.at(-1)).toEqual(['merge', 'b1', ['c1', 'd1']]);
    await view.unmount();
  });

  it('clears a list search that would hide the survivor, and keeps one that lists it', async () => {
    for (const [text, left] of [
      ['cat', ''],
      ['dog', 'dog'],
    ]) {
      const view = await mount(makeClient());
      await type(view, listSearch(), text);
      await openMerge(view, 'bird');
      await press(view, inDialog('Merge'));
      expect(listSearch().value).toBe(left);
      expect(document.body.querySelector('li a[data-selected="true"]')).not.toBeNull();
      await view.unmount();
    }
  });

  it('shows the entries as someone else left them since the list was read', async () => {
    const client = makeClient();
    const view = await mount(client, { at: '/v?item=d2' });
    client.items.find((it) => it.id === 'd2').metadata.gloss = 'hound';
    await openMerge(view, 'chien');
    expect(dialog().textContent).toContain('hound');
    expect(dialog().textContent).not.toContain('cane');
    expect(inDialog('Merge').disabled).toBe(false);
    await press(view, inDialog('Cancel'));
    // The open entry follows, and does not read as typed in.
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(button('Save').disabled).toBe(true);
    await view.unmount();
  });

  it('merges nothing when the other entry went before it was added', async () => {
    const client = makeClient();
    const view = await mount(client);
    client.items = client.items.filter((it) => it.id !== 'd2');
    await openMerge(view, 'cane');
    expect(all(dialog(), 'input[type="radio"]')).toHaveLength(1);
    expect(inDialog('Merge').disabled).toBe(true);
    expect(dialog().textContent).toContain('“dog 2” was deleted.Add an entry to merge.');
    expect(client.ops).toEqual([]);
    await view.unmount();
  });

  it('goes to the survivor when the open entry is merged away', async () => {
    const view = await mount(makeClient(), { at: '/v?item=d2' });
    await openMerge(view, 'chien');
    await press(view, box('Keep dog 1'));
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
    await press(view, button('Merge'));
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
    await openMerge(view, 'cane');
    expect(client.log).toEqual([]);
    expect(inDialog('Merge').disabled).toBe(true);
    client.landSave();
    await wait(view);
    expect(client.log).toEqual(['save', 'count d2']);
    expect(inDialog('Merge').disabled).toBe(false);
    await view.unmount();
  });

  it('has no Merge for a writer', async () => {
    const view = await mount(makeClient(), { canManage: false });
    expect(button('Set parent')).not.toBeNull();
    expect(button('Merge')).toBeNull();
    await view.unmount();
  });

  it('counts no links where no project links the vocabulary', async () => {
    const client = makeClient();
    client.linked = false;
    const view = await mount(client);
    await openMerge(view, 'cane');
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
    await openMerge(view, 'cane');
    client.refuse = Object.assign(new Error('HTTP 500'), { status: 500, method: 'POST' });
    await press(view, inDialog('Merge'));
    expect(feedback.notifyError).toHaveBeenCalledWith('said: HTTP 500', 'Failed to apply');
    expect(feedback.notifySuccess).not.toHaveBeenCalled();
    expect(box('Keep dog 2')).not.toBeNull();
    client.refuse = null;
    await press(view, inDialog('Merge'));
    expect(dialog()).toBeNull();
    expect(row('item=d2')).toBeUndefined();
    await view.unmount();
  });

  it('closes and shows the entries as they are when someone deleted the open entry', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'cane');
    client.items = client.items.filter((it) => it.id !== 'd1');
    client.refuse = Object.assign(new Error('HTTP 403'), {
      status: 403,
      method: 'POST',
      responseData: { unresolved: true },
    });
    await press(view, inDialog('Merge'));
    expect(feedback.notifyError).toHaveBeenCalledWith('said: HTTP 403', 'Failed to apply');
    expect(dialog()).toBeNull();
    expect(document.body.textContent).toContain('This entry was deleted.');
    expect(row('item=d2')).not.toBeUndefined();
    // Its Merge went with it, so focus is in the list.
    expect(document.activeElement.closest('li a')).not.toBeNull();
    await view.unmount();
  });

  it('asks for the survivor again when it went and two others are left', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'bird', 'cat');
    client.items = client.items.filter((it) => it.id !== 'd1');
    client.refuse = Object.assign(new Error('HTTP 403'), {
      status: 403,
      method: 'POST',
      responseData: { unresolved: true },
    });
    await press(view, inDialog('Merge'));
    expect(all(dialog(), 'input[type="radio"]').map((x) => x.checked)).toEqual([false, false]);
    expect(inDialog('Merge').disabled).toBe(true);
    expect(dialog().textContent).toContain('“dog 1” was deleted.Choose the entry to keep.');
    await view.unmount();
  });

  // The server may have merged them: the list says which.
  it('reads the entries again when no answer came', async () => {
    const client = makeClient();
    const view = await mount(client);
    await openMerge(view, 'cane');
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
    await openMerge(view, 'cane');
    expect(feedback.notifyError).toHaveBeenCalledTimes(1);
    expect(inDialog('Merge').disabled).toBe(true);
    expect(dialog().textContent).toContain('The links were not counted.');
    client.failCount = false;
    await press(view, inDialog('Preview'));
    expect(dialog().textContent).not.toContain('The links were not counted.');
    expect(inDialog('Merge').disabled).toBe(false);
    await view.unmount();
  });
});
