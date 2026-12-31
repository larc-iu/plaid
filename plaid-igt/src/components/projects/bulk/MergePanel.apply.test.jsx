import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// What Merge says, and what it does when an entry went meanwhile
// (REV-F-BULK defects 4 and 8). Two entries spelled alike are told apart by
// their numbers, drawn as subscripts (dog₂ → dog₁). The preview and the toast
// count the same thing, links, and the toast says how many of the links it
// moved are in projects this person cannot open. A merge refused because an
// entry is gone reads the entries again.

const feedback = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyWarning: vi.fn(),
  humanizeError: (e) => `said: ${e.message}`,
}));
vi.mock('@/utils/feedback', () => feedback);
const auth = { user: { id: 'u1' } };
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
const { MergePanel } = await import('./MergePanel.jsx');

const ITEMS = [
  { id: 'd1', form: 'dog' },
  { id: 'd2', form: 'dog' },
  { id: 'c1', form: 'cat' },
];

// The links each entry has that this person can see, as the query's rows:
// [document, link, word]. By default one link on dog₂, in one document.
const LINKS = { d2: [['doc1', 'l1', 't1']] };

// `sent` records the kind of every op the batches sent.
const makeClient = ({ merged, refuse = null, links = LINKS } = {}) => {
  const client = {
    items: ITEMS,
    reads: 0,
    sent: [],
    ops: [],
    vocabLayers: {
      get: async (id, withItems) => {
        if (withItems) client.reads += 1;
        return {
          id,
          name: 'Lexicon',
          project: 'p1',
          timeModified: null,
          config: {},
          ...(withItems ? { items: client.items } : {}),
        };
      },
    },
    query: async (q) => {
      const id = q.where.find((c) => c[0] === '=' && c[1] === '?v.id')[2];
      return { results: (links[id] || []).map((row) => [...row, 1]) };
    },
    withOperation: async (_label, fn) => fn(),
    batched: async (fn) => {
      const ops = [];
      await fn({
        vocabItems: {
          bulkUpdate: (u) => ops.push(['bulkUpdate', u]),
          merge: (s, l) => ops.push(['merge', s, l]),
        },
      });
      client.sent.push(...ops.map(([kind]) => kind));
      client.ops.push(...ops);
      if (refuse) throw refuse;
      return ops.map(([kind]) => ({ status: 200, body: kind === 'merge' ? merged : {} }));
    },
  };
  return client;
};

const mount = async (client, vocabs = [{ id: 'v1', name: 'Lexicon', project: 'p1' }]) => {
  const view = await renderComponent(
    <MemoryRouter>
      <MergePanel
        project={{
          id: 'p1',
          name: 'Story',
          maintainers: ['u1'],
          vocabs,
        }}
        client={client}
      />
    </MemoryRouter>,
  );
  for (let i = 0; i < 4; i++) await view.step(async () => {});
  return view;
};
const settle = async (view) => {
  for (let i = 0; i < 6; i++)
    await view.step(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
};
const button = (label) =>
  all(document.body, 'button').find((b) => b.textContent.trim() === label) ?? null;

// Rows are sorted by form: cat, dog, dog. Tick the two dogs, d1 first (the
// survivor), then preview.
const previewDogs = async (view) => {
  const boxes = all(document.body, 'input[type="checkbox"]');
  await view.step(() => boxes[1].click());
  await view.step(() => boxes[2].click());
  await view.step(() => button('Preview').click());
  await settle(view);
};
const apply = async (view) => {
  await view.step(() => button('Apply 1 change').click());
  await settle(view);
  await view.step(() => button('Apply').click());
  await settle(view);
};

describe('Merge', () => {
  // H2-IGT-ANALYZE: the Merge checkbox had no name, so a screen reader read
  // "checkbox" on every row.
  it('names each entry on its Merge checkbox, homonyms by their numbers', async () => {
    const view = await mount(makeClient());
    expect(
      all(document.body, 'input[type="checkbox"]').map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Merge cat', 'Merge dog 1', 'Merge dog 2']);
    await view.unmount();
  });

  // The label is stored for everyone, so its count is not in the writer's locale.
  it("names the merge in History the same in every browser's language", async () => {
    const local = vi
      .spyOn(Number.prototype, 'toLocaleString')
      .mockImplementation(function (locale) {
        return locale ? String(this) : `local ${this}`;
      });
    const client = makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } });
    const labels = [];
    client.withOperation = async (label, fn) => (labels.push(label), fn());
    const view = await mount(client);
    await previewDogs(view);
    await apply(view);
    expect(labels).toEqual(['Merge 1 lexicon entry into “dog 1”']);
    await view.unmount();
    local.mockRestore();
  });

  it('keeps the vocabulary while a merge runs', async () => {
    const client = makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } });
    const view = await mount(client, [
      { id: 'v1', name: 'Lexicon', project: 'p1' },
      { id: 'v2', name: 'Names', project: 'p1' },
    ]);
    const picker = () => document.body.querySelector('[role="combobox"]');
    await previewDogs(view);
    expect(picker().disabled).toBe(false);
    let finish;
    const { batched } = client;
    client.batched = async (fn) => {
      await new Promise((resolve) => (finish = resolve));
      return batched(fn);
    };
    await apply(view);
    expect(picker().disabled).toBe(true);
    await view.step(() => finish());
    await settle(view);
    expect(picker().disabled).toBe(false);
    await view.unmount();
  });

  // The morphemes linked to the entry merged away go by the survivor's type
  // from then on, through their links: nothing is written on them (R2).
  it("writes nothing on the merged entry's morphemes", async () => {
    const client = makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } });
    client.items = [
      { id: 'd1', form: 'dog', metadata: { morphType: 'suffix' } },
      { id: 'd2', form: 'dog', metadata: { morphType: 'stem' } },
      { id: 'c1', form: 'cat' },
    ];
    const view = await mount(client);
    await previewDogs(view);
    await apply(view);
    expect(client.sent).toEqual(['merge']);
    await view.unmount();
  });

  // Ruling Q2 (CR-IGT-5): the panel shows each ticked entry's examples, and
  // the survivor takes the others' in the merge's batch, each once, the ones
  // kept as text last.
  it("lists each entry's examples and carries the merged one's onto the survivor", async () => {
    const client = makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } });
    const ex = (token) => ({ document: 'doc1', token });
    const same = { text: 'the dog', translation: 'le chien' };
    const text = { text: 'a dog', translation: 'un chien' };
    client.items = [
      { id: 'd1', form: 'dog', metadata: { examples: [ex('t1'), same] } },
      { id: 'd2', form: 'dog', metadata: { examples: [text, ex('t1'), same, ex('t2')] } },
      { id: 'c1', form: 'cat' },
    ];
    const view = await mount(client);
    await previewDogs(view);
    const panels = all(document.body, 'span').filter((s) => s.textContent === 'Examples');
    expect(panels).toHaveLength(2);
    await apply(view);
    const [, updates] = client.ops.find(([kind]) => kind === 'bulkUpdate');
    expect(updates).toEqual([
      {
        id: 'd1',
        metadata: [{ op: 'set', path: ['examples'], value: [ex('t1'), same, ex('t2'), text] }],
      },
    ]);
    expect(client.sent).toEqual(['bulkUpdate', 'merge']);
    await view.unmount();
  });

  // Luke 2026-11-01: an untyped survivor takes the type its losers go by,
  // in the merge's batch, so the morphemes it moves keep it.
  it('gives an untyped survivor the type of the entry merged into it, and says so', async () => {
    const client = makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } });
    client.items = [
      { id: 'd1', form: 'dog', metadata: {} },
      { id: 'd2', form: 'dog', metadata: { morphType: 'suffix' } },
      { id: 'c1', form: 'cat' },
    ];
    const view = await mount(client);
    await previewDogs(view);
    expect(document.body.textContent).toContain('takes the type suffix.');
    expect(document.body.textContent).not.toContain('will go by the survivor’s type');
    await apply(view);
    const [, updates] = client.ops.find(([kind]) => kind === 'bulkUpdate');
    expect(updates).toEqual([
      { id: 'd1', metadata: [{ op: 'set', path: ['morphType'], value: 'suffix' }] },
    ]);
    await view.unmount();
  });

  it('writes no type when the survivor goes by another, and says the morphemes go by it', async () => {
    const client = makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } });
    client.items = [
      { id: 'd1', form: 'dog', metadata: { morphType: 'stem' } },
      { id: 'd2', form: 'dog', metadata: { morphType: 'suffix' } },
      { id: 'c1', form: 'cat' },
    ];
    const view = await mount(client);
    await previewDogs(view);
    expect(document.body.textContent).toContain(
      'The merged entries’ morphemes will go by the survivor’s type.',
    );
    await apply(view);
    expect(client.sent).toEqual(['merge']);
    await view.unmount();
  });

  it('names entries spelled alike by their subscript number, and counts links', async () => {
    const client = makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } });
    const view = await mount(client);
    await previewDogs(view);
    const line = all(document.body, 'span').find((s) => s.textContent.includes('will follow.'));
    expect(line).toBeTruthy();
    expect(all(line, 'sub').map((s) => s.textContent)).toEqual(['2', '1']);
    expect(line.textContent).toBe('dog2 → dog1: 1 link in 1 document will follow.');
    await view.unmount();
  });

  // A search names an entry by its id inside its pattern, and the merge leaves
  // people's searches and notes alone.
  it('says that searches naming a merged entry by its id stop finding it', async () => {
    const view = await mount(makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } }));
    await previewDogs(view);
    expect(document.body.textContent).toContain(
      'Saved searches and grammar notes that name a merged entry by its id will no longer find it.',
    );
    await view.unmount();
  });

  it('says how many of the links it moved are in projects this person cannot open', async () => {
    feedback.notifySuccess.mockClear();
    const client = makeClient({ merged: { moved: 3, duplicates: 0, removed: ['d2'] } });
    const view = await mount(client);
    await previewDogs(view);
    await apply(view);
    expect(feedback.notifySuccess).toHaveBeenCalledWith(
      '1 entry merged. 3 links moved to “dog 1”, 2 of them in projects you cannot open.',
      'Merged',
    );
    await view.unmount();
  });

  it('says nothing of other projects when every link moved was seen', async () => {
    feedback.notifySuccess.mockClear();
    const client = makeClient({ merged: { moved: 1, duplicates: 0, removed: ['d2'] } });
    const view = await mount(client);
    await previewDogs(view);
    await apply(view);
    expect(feedback.notifySuccess).toHaveBeenCalledWith(
      '1 entry merged. 1 link moved to “dog 1”.',
      'Merged',
    );
    await view.unmount();
  });

  it('does not count a duplicate dropped out of sight as a link moved out of sight', async () => {
    // In a project this person cannot open, one word carries both dogs, so
    // that dog₂ link is dropped. The one link moved is the one they see.
    feedback.notifySuccess.mockClear();
    const client = makeClient({ merged: { moved: 1, duplicates: 1, removed: ['d2'] } });
    const view = await mount(client);
    await previewDogs(view);
    await apply(view);
    expect(feedback.notifySuccess).toHaveBeenCalledWith(
      '1 entry merged. 1 link moved to “dog 1”. 1 duplicate link removed.',
      'Merged',
    );
    await view.unmount();
  });

  it('counts a duplicate this person can see as not moved', async () => {
    // Seen: dog₂ on t1, where dog₁ already is, so it is dropped. Out of
    // sight: two dog₂ links, both moved.
    feedback.notifySuccess.mockClear();
    const client = makeClient({
      merged: { moved: 2, duplicates: 1, removed: ['d2'] },
      links: { d2: [['doc1', 'l1', 't1']], d1: [['doc1', 'l0', 't1']] },
    });
    const view = await mount(client);
    await previewDogs(view);
    await apply(view);
    expect(feedback.notifySuccess).toHaveBeenCalledWith(
      '1 entry merged. 2 links moved to “dog 1”, 2 of them in projects you cannot open. 1 duplicate link removed.',
      'Merged',
    );
    await view.unmount();
  });

  it('reads the entries again when the survivor went meanwhile', async () => {
    feedback.notifyError.mockClear();
    const gone = Object.assign(new Error('HTTP 403'), {
      status: 403,
      method: 'POST',
      // What the server answers for an entry it cannot find: `unresolved`
      // tells a gone entry from a person who lost access.
      responseData: { error: 'User u1 lacks maintainer access to vocab layer', unresolved: true },
    });
    const client = makeClient({ refuse: gone });
    const view = await mount(client);
    await previewDogs(view);
    client.items = ITEMS.filter((it) => it.id !== 'd1');
    const readsBefore = client.reads;
    await apply(view);
    expect(feedback.notifyError).toHaveBeenCalledWith('said: HTTP 403', 'Failed to apply');
    // Read at Apply, then once more after the refusal.
    expect(client.reads).toBe(readsBefore + 2);
    expect(all(document.body, 'input[type="checkbox"]')).toHaveLength(2);
    expect(button('Apply 1 change')).toBeNull();
    // dog₂ stays ticked, and no survivor is chosen.
    expect(all(document.body, 'input[type="radio"]').some((r) => r.checked)).toBe(false);
    await view.unmount();
  });
});

// A ticked entry shows its whole content. Only the convention's provenance
// keys are bookkeeping: a field of the user's own whose name starts with
// "prov" is content, and shows.
describe('Merge entry detail', () => {
  // The number is in the entry's name above, and is not always FLEx's.
  it('gives the number an entry stores no row of its own', async () => {
    const client = makeClient();
    client.items = [
      { id: 'd1', form: 'dog', metadata: { homograph: 1 } },
      { id: 'd2', form: 'dog', metadata: { homograph: 2 } },
      { id: 'c1', form: 'cat' },
    ];
    const view = await mount(client);
    await previewDogs(view);
    const terms = all(document.body, 'dt').map((d) => d.textContent.toLowerCase());
    expect(terms.filter((x) => x.includes('homograph'))).toEqual([]);
    await view.unmount();
  });

  it('shows a user field named like provenance, and hides the provenance keys', async () => {
    const client = makeClient();
    client.items = [
      { id: 'd1', form: 'dog', metadata: { provenance: 'Smith 1990', provSource: 'service:x' } },
      { id: 'd2', form: 'dog' },
    ];
    const view = await mount(client);
    const boxes = all(document.body, 'input[type="checkbox"]');
    await view.step(() => boxes[0].click());
    await settle(view);
    expect(document.body.textContent).toContain('Smith 1990');
    expect(document.body.textContent).not.toContain('service:x');
    await view.unmount();
  });
});

// H-VOCAB-6: the line of an unticked entry printed the id an Entry field holds.
describe('the line of an unticked entry', () => {
  it('names the entries an inline Entry field refers to', async () => {
    const client = makeClient();
    client.items = [
      { id: 'c1', form: 'cat', metadata: { gloss: 'gato', seeAlso: ['d1'] } },
      { id: 'd1', form: 'dog', metadata: {} },
    ];
    const read = client.vocabLayers.get;
    client.vocabLayers.get = async (...args) => ({
      ...(await read(...args)),
      config: {
        igt: {
          fields: {
            gloss: { inline: true },
            seeAlso: { inline: true, type: 'item', many: true },
          },
        },
      },
    });
    const view = await mount(client);
    expect(document.body.textContent).toContain('gato · dog');
    expect(document.body.textContent).not.toContain('d1');
    await view.unmount();
  });
});
