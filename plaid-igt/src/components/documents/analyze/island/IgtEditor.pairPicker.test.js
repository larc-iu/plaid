// The pair picker: Alt+Down on a morpheme's gloss and a click on its lexicon
// chip list the same rows, each a sense and a value, and a pick from either
// writes the link and the gloss together, shown before the server answers.
// Typing a gloss changes only the gloss.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { isPendingId } from '@ui/domain/pendingIds.js';

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;

const MACHINE = { prov: 'inferred', provSource: 'service:m' };
// "cat" is a headword with two senses, and "the" an entry of its own.
const ITEMS = [
  { id: 'h', form: 'cat', metadata: { morphType: 'stem' } },
  { id: 'c1', form: 'cat', metadata: { gloss: 'feline', parent: 'h', senseOrder: 1 } },
  { id: 'c2', form: 'cat', metadata: { gloss: 'jazzman', parent: 'h', senseOrder: 2 } },
  { id: 't', form: 'the', metadata: { gloss: 'DEF' } },
];

// "the cat the cat": the first "cat" (m-2) glossed and linked by a model
// that weighed both senses. `hold` keeps every batch until `release()`.
// `text` is another body and its words, `ignorePunctuation` the ignored-token
// rule setup gives a project, `lexicon: false` a project with no lexicon, and
// `inlineFields` the lexicon fields an entry's detail line shows, and
// `linked: false` leaves m-2 with no link. `glossValue` is m-2's model gloss
// (null for none) and `linkItem` the sense its model link names.
function mount({
  hold = false,
  tagset = null,
  analyzed = true,
  fields,
  lexiconFields,
  items = ITEMS,
  text = null,
  ignorePunctuation = false,
  lexicon: hasLexicon = true,
  inlineFields = ['gloss'],
  linked = true,
  glossValue = 'feline',
  linkItem = 'c1',
} = {}) {
  const raw = buildRawDoc({
    ...(text ?? {
      body: 'the cat the cat',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 11 },
        { id: 'w-4', begin: 12, end: 15 },
      ],
    }),
    ...(analyzed ? {} : { morphemes: [] }),
    ...(fields ? { morphFields: fields } : {}),
    lexiconFields,
  });
  if (ignorePunctuation) {
    const wordLayer = raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL');
    wordLayer.config.plaid.ignoredTokens = { type: 'unicodePunctuation', whitelist: [] };
  }
  const gloss = raw.textLayers[0].tokenLayers[2].spanLayers[0];
  if (analyzed && glossValue != null) {
    gloss.spans.push({
      id: 'sp-2',
      tokens: ['m-2'],
      value: glossValue,
      metadata: {
        ...MACHINE,
        provDetail: {
          value: glossValue,
          valueProbs: { feline: 0.6, jazzman: 0.3 },
          valueLinks: [
            { value: 'feline', item: 'c1', prob: 0.6 },
            { value: 'jazzman', item: 'c2', prob: 0.3 },
          ],
        },
      },
    });
  }
  if (tagset) gloss.config.igt.tagset = 'T';
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const lexicon = {
    id: 'v1',
    name: 'Lexicon',
    project: 'proj-1',
    config: {
      igt: { fields: Object.fromEntries(inlineFields.map((n) => [n, { inline: true }])) },
    },
  };
  // The popover reads the lexicon again when it opens.
  client.vocabLayers = { get: async () => ({ ...lexicon, items: structuredClone(items) }) };
  let release = () => {};
  if (hold) {
    const gate = new Promise((r) => (release = r));
    const batch = client.batch.bind(client);
    client.batch = () => {
      const b = batch();
      const submit = b.submit;
      b.submit = async () => {
        await gate;
        return submit();
      };
      return b;
    };
  }
  const doc = makeIgtDoc({
    raw,
    project: {
      id: 'proj-1',
      vocabs: hasLexicon ? [{ id: 'v1' }] : [],
      config: { plaid: {}, igt: tagset ? { tagsets: { T: tagset } } : {} },
    },
    vocabularies: hasLexicon
      ? {
          v1: {
            ...lexicon,
            items: structuredClone(items),
            vocabLinks:
              analyzed && linked
                ? [
                    {
                      id: 'l-2',
                      tokens: ['m-2'],
                      vocabItem: { id: linkItem, layer: 'v1', form: 'cat' },
                      metadata: MACHINE,
                    },
                  ]
                : [],
          },
        }
      : {},
    client,
    user: { id: 'wren@example.com' },
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { canEditEntries: () => true }));
  return { doc, client, release };
}

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
// The cell with the pointer on it, which is when its tooltip says what Alt+Down lists.
const hovered = (key) => {
  const el = cell(key);
  el.dispatchEvent(new MouseEvent('mouseenter'));
  return el;
};
const morph = (doc, w = 1) => doc.sentences[0].tokens[w].morphemes[0];
const kinds = (client) =>
  client.calls
    .map((c) => c.kind)
    .filter((k) => !/Operation|operationGroups|query|tokenLayers\.profiles/.test(k));
const key = (el, k, init = {}) =>
  el.dispatchEvent(
    new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
  );
const click = (el, init = {}) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
const focus = (el) => {
  el.focus();
  el.dispatchEvent(new Event('focus', { bubbles: true }));
};
const type = (el, value) => {
  el.value = value;
  el.setSelectionRange(value.length, value.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

// A list's rows as [value, entry].
const rowsIn = (selector) =>
  [...document.querySelectorAll(selector)].map((r) => [
    r.querySelector('.igt-pair__value')?.textContent.trim(),
    r.querySelector('.igt-pair__entry')?.textContent.replace(/\s+/g, ' ').trim(),
  ]);
const altRows = () => rowsIn('.igt-alts__item');
const chipRows = () => rowsIn('.igt-vocab-pop__item');
const openAlts = (el) => {
  focus(el);
  key(el, 'ArrowDown', { altKey: true });
};
const openChip = (id) => click(host.querySelector(`button[data-vocab-opener="${id}"]`));

beforeEach(() => resetIds());
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe("a row's tags", () => {
  it('call a non-person source machine, with its confidence', async () => {
    mount();
    await settle(4);
    openAlts(cell('ma:m-2:Gloss'));
    const tags = [...document.querySelectorAll('.igt-alts__item .igt-pair__tags')].map(
      (t) => t.textContent,
    );
    expect(tags.some((t) => t.includes('machine 60%'))).toBe(true);
    expect(tags.some((t) => t.includes('machine 30%'))).toBe(true);
    expect(tags.join(' ')).not.toMatch(/model/);
  });
});

describe('the two doors', () => {
  it('list the same rows, the current pair first', async () => {
    mount();
    await settle(4);
    openAlts(cell('ma:m-2:Gloss'));
    const fromCell = altRows();
    expect(fromCell[0]).toEqual(['feline', 'cat1.1']);
    expect(fromCell[1]).toEqual(['jazzman', 'cat1.2']);
    key(cell('ma:m-2:Gloss'), 'Escape');
    openChip('m-2');
    expect(chipRows()).toEqual(fromCell);
  });

  it('group the lexicon’s senses under their headword in Alt+Down too', async () => {
    mount();
    await settle(4);
    openAlts(cell('ma:m-4:Gloss'));
    const items = [...document.querySelectorAll('.igt-alts__item')];
    const head = items.find((r) => r.classList.contains('is-context'));
    expect(head?.querySelector('.igt-pair__entry').textContent.trim()).toBe('cat1');
    const sense = items.find((r) => r.textContent.includes('jazzman'));
    expect(sense.style.getPropertyValue('--igt-depth')).toBe('1');
  });

  // Alt+Down cuts a long value to its column. The whole of it is in the title.
  it('give a row’s value as the title of its value cell', async () => {
    mount();
    await settle(4);
    openAlts(cell('ma:m-4:Gloss'));
    const values = [...document.querySelectorAll('.igt-alts__item .igt-pair__value')];
    expect(values.map((v) => v.getAttribute('title'))).toEqual(
      values.map((v) => v.textContent || null),
    );
    expect(values.some((v) => v.title === 'jazzman')).toBe(true);
  });

  // On a row with no value the detail line stood alone under the empty value
  // column, at the far left, and read as a stray word (CW-BROWSER S5-2).
  it('draw the detail of a row with no value beside its entry', async () => {
    const items = structuredClone(ITEMS);
    items.find((i) => i.id === 'h').metadata = { pos: 'V' };
    mount({ items, inlineFields: ['gloss', 'pos'] });
    await settle(4);
    openAlts(cell('ma:m-4:Gloss'));
    const head = [...document.querySelectorAll('.igt-alts__item')].find((r) =>
      r.classList.contains('is-context'),
    );
    expect(head.querySelector('.igt-vocab-pop__detail')).toBeNull();
    expect(head.querySelector('.igt-pair__line').textContent).toContain('V');
  });

  // A word nobody has analyzed keeps its edge punctuation in its morpheme (an
  // imported "cat."), and "+ Create" there would make a second "cat".
  it('list the entries a morpheme is spelled like without its edge punctuation', async () => {
    const { doc } = mount({
      analyzed: false,
      ignorePunctuation: true,
      text: {
        body: 'the cat.',
        words: [
          { id: 'w-1', begin: 0, end: 3 },
          { id: 'w-2', begin: 4, end: 8 },
        ],
      },
    });
    await settle(4);
    const m = morph(doc).id;
    const senses = [
      ['', 'cat1'],
      ['feline', 'cat1.1'],
      ['jazzman', 'cat1.2'],
    ];
    openAlts(cell(`ma:${m}:Gloss`));
    expect(altRows()).toEqual(senses);
    key(cell(`ma:${m}:Gloss`), 'Escape');
    openChip(m);
    await settle(4);
    expect(chipRows()).toEqual(senses);
  });

  it('open from any field with a Lexicon field, POS included, and from no other', async () => {
    mount({ fields: ['Gloss', 'POS', 'Note'] });
    await settle(4);
    expect(hovered('ma:m-2:Gloss').title).toContain('senses and values');
    expect(hovered('ma:m-2:POS').title).toContain('senses and values');
    expect(hovered('ma:m-2:Note').title).not.toContain('senses');
  });

  it('leave a field named Gloss with no Lexicon field its plain list', async () => {
    mount({ fields: ['Gloss'], lexiconFields: { 'Morpheme:Gloss': null } });
    await settle(4);
    expect(hovered('ma:m-2:Gloss').title).not.toContain('senses');
  });
});

describe('a pick from Alt+Down', () => {
  it('writes the link and the gloss in one batch, shown before the server answers', async () => {
    const { doc, client, release } = mount({ hold: true });
    await settle(4);
    const el = cell('ma:m-2:Gloss');
    openAlts(el);
    key(el, 'ArrowDown');
    key(el, 'Enter');
    await settle(2);
    expect(morph(doc).annotations.Gloss.value).toBe('jazzman');
    expect(morph(doc).vocabItem.id).toBe('c2');
    release();
    await settle(6);
    expect(kinds(client)).toEqual([
      'spans.update',
      'spans.patchMetadata',
      'vocabLinks.delete',
      'vocabLinks.create',
      'batch.submit',
    ]);
    // A verifier's pick over the model's pair is their own: the gloss and
    // the link that replaces the model's carry no provenance (the owner's
    // ruling of 2026-12-07).
    const link = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(link.args[2]).toBeUndefined();
    expect(morph(doc).annotations.Gloss.metadata ?? {}).toEqual({});
    expect(morph(doc).vocabItem.prov).toBe('human');
  });

  it("adopts the producer's link where the morpheme had none", async () => {
    const { doc, client } = mount({ linked: false });
    await settle(4);
    const el = cell('ma:m-2:Gloss');
    openAlts(el);
    await settle(4);
    const jazzman = [...document.querySelectorAll('.igt-alts__item')].find(
      (r) => r.querySelector('.igt-pair__value')?.textContent.trim() === 'jazzman',
    );
    click(jazzman);
    await settle(6);
    expect(morph(doc).annotations.Gloss.value).toBe('jazzman');
    expect(morph(doc).annotations.Gloss.metadata ?? {}).toEqual({});
    const link = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(link.args[2]).toMatchObject({ provSource: 'service:m', provConfirmed: true });
  });

  it('Enter at once takes the highlighted row, link and gloss, on an empty cell', async () => {
    const { doc } = mount();
    await settle(4);
    const el = cell('ma:m-4:Gloss');
    openAlts(el);
    const active = document.querySelector('.igt-alts__item.is-active');
    expect(active.querySelector('.igt-pair__value').textContent).toBe('feline');
    key(el, 'Enter');
    await settle(6);
    expect(morph(doc, 3).annotations.Gloss?.value).toBe('feline');
    expect(morph(doc, 3).vocabItem?.id).toBe('c1');
  });

  it('sent again after its save was refused writes the link too', async () => {
    const { doc, client } = mount();
    await settle(4);
    const stored = structuredClone(doc.raw);
    client.documents.get = async () => structuredClone(stored);
    const batch = client.batch;
    client.batch = () => ({
      ...batch.call(client),
      submit: async () => {
        throw Object.assign(new Error('HTTP 500 refused'), { status: 500 });
      },
    });
    const el = cell('ma:m-4:Gloss');
    openAlts(el);
    key(el, 'Enter');
    await settle(20);
    expect(morph(doc, 3).vocabItem ?? null).toBeNull();
    client.batch = batch;
    cell('ma:m-4:Gloss').focus();
    expect(cell('ma:m-4:Gloss').value).toBe('feline');
    key(cell('ma:m-4:Gloss'), 'Enter');
    await settle(10);
    expect(morph(doc, 3).annotations.Gloss?.value).toBe('feline');
    expect(morph(doc, 3).vocabItem?.id).toBe('c1');
  });

  it('Enter at once takes the highlighted current pair, confirming its link and gloss', async () => {
    const { doc } = mount();
    await settle(4);
    const el = cell('ma:m-2:Gloss');
    openAlts(el);
    key(el, 'Enter');
    await settle(6);
    expect(morph(doc).annotations.Gloss.value).toBe('feline');
    expect(morph(doc).vocabItem).toMatchObject({ id: 'c1' });
    expect(morph(doc).vocabItem.prov).not.toBe('machine');
  });

  it('typing the other sense’s gloss changes the gloss only', async () => {
    const { doc, client } = mount();
    await settle(4);
    const el = cell('ma:m-2:Gloss');
    focus(el);
    type(el, 'jazzman');
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    await settle(6);
    expect(morph(doc).annotations.Gloss.value).toBe('jazzman');
    expect(morph(doc).vocabItem.id).toBe('c1');
    expect(kinds(client).some((k) => k.startsWith('vocabLinks'))).toBe(false);
  });
});

// One Alt+Down pick of the row "jazzman" (the sense c2) on m-2 by a verifier,
// from each state the morpheme can be in before it: what the gloss and the
// link are left as (REV-PROVEDIT Q6). The value is plain wherever the pick
// replaced one and confirmed where it filled an empty gloss or kept the one
// there. The link is plain wherever it replaced one, confirmed where it kept
// the one there, and adopted where it filled an empty slot from the model's
// row, while a lexicon row's link (no model gloss) is a person's. Pinned as
// it is, so a change of rule shows here.
describe('what one pick leaves, by the state before it', () => {
  const CASES = [
    // With no model gloss there is no producer's row: the row is the
    // lexicon's sense, adopted into the empty gloss, and its link is a
    // person's.
    {
      why: 'empty gloss, no link',
      glossValue: null,
      linked: false,
      gloss: { prov: 'inferred', provSource: 'vocab:entry', provConfirmed: true },
      link: undefined,
    },
    {
      why: 'model gloss feline, no link',
      linked: false,
      gloss: {},
      link: { prov: 'inferred', provSource: 'service:m', provConfirmed: true },
    },
    {
      why: 'empty gloss, model link to c1',
      glossValue: null,
      gloss: { prov: 'inferred', provSource: 'vocab:entry', provConfirmed: true },
      link: undefined,
    },
    { why: 'model gloss feline, model link to c1', gloss: {}, link: undefined },
    {
      why: 'model gloss jazzman, model link to c1',
      glossValue: 'jazzman',
      gloss: { prov: 'inferred', provSource: 'service:m', provConfirmed: true },
      link: undefined,
    },
    {
      why: 'model gloss feline, model link to c2 already',
      linkItem: 'c2',
      gloss: {},
      link: 'confirmed',
    },
  ];
  for (const { why, gloss, link, ...opts } of CASES) {
    it(why, async () => {
      const { doc, client } = mount(opts);
      await settle(4);
      const el = cell('ma:m-2:Gloss');
      openAlts(el);
      await settle(4);
      // The row of the value jazzman with the sense c2 (cat₁.₂), not the
      // current pair's row, which may hold jazzman with c1.
      const row = [...document.querySelectorAll('.igt-alts__item')].find(
        (r) =>
          r.querySelector('.igt-pair__value')?.textContent.trim() === 'jazzman' &&
          /1\.2/.test(r.querySelector('.igt-pair__entry')?.textContent ?? ''),
      );
      click(row);
      await settle(6);
      const m = morph(doc);
      expect(m.annotations.Gloss.value).toBe('jazzman');
      expect(m.vocabItem.id).toBe('c2');
      const held = m.annotations.Gloss.metadata ?? {};
      if (Object.keys(gloss).length) expect(held).toMatchObject(gloss);
      else expect(held).toEqual({});
      const made = client.calls.find((c) => c.kind === 'vocabLinks.create');
      if (link === 'confirmed') {
        expect(made).toBeUndefined();
        const patch = client.calls.find((c) => c.kind === 'vocabLinks.patchMetadata');
        expect(patch.args[1]).toEqual([{ op: 'set', path: ['provConfirmed'], value: true }]);
      } else if (link === undefined) {
        expect(made.args[2]).toBeUndefined();
      } else {
        expect(made.args[2]).toMatchObject(link);
      }
    });
  }
});

describe('a pick from the chip', () => {
  it('writes the link and the gloss in one batch, shown before the server answers', async () => {
    const { doc, client, release } = mount({ hold: true });
    await settle(4);
    openChip('m-2');
    const search = host.querySelector('.igt-vocab-pop__search');
    // The current pair is where the keyboard starts.
    expect(host.querySelector('.igt-vocab-pop__item.is-active .igt-pair__value').textContent).toBe(
      'feline',
    );
    key(search, 'ArrowDown');
    key(search, 'Enter');
    await settle(2);
    expect(morph(doc).annotations.Gloss.value).toBe('jazzman');
    expect(morph(doc).vocabItem.id).toBe('c2');
    release();
    await settle(6);
    expect(kinds(client).filter((k) => k === 'batch.submit')).toHaveLength(1);
  });

  it('confirms the current pair on Enter, and unlinks from its unlink', async () => {
    const { doc, client } = mount();
    await settle(4);
    openChip('m-2');
    expect(host.querySelector('.igt-vocab-pop__item.is-linked .igt-vocab-pop__ok')).not.toBeNull();
    key(host.querySelector('.igt-vocab-pop__search'), 'Enter');
    await settle(6);
    expect(kinds(client)).toEqual([
      'spans.patchMetadata',
      'vocabLinks.patchMetadata',
      'batch.submit',
    ]);
    expect(morph(doc).vocabItem.prov).toBe('verified');

    openChip('m-2');
    click(host.querySelector('.igt-vocab-pop__item.is-linked .igt-vocab-pop__x'));
    await settle(6);
    expect(morph(doc).vocabItem ?? null).toBeNull();
    expect(morph(doc).annotations.Gloss.value).toBe('feline');
  });

  it('a row found by searching is the person’s own link, not the model’s', async () => {
    const { doc, client } = mount();
    await settle(4);
    openChip('m-2');
    const search = host.querySelector('.igt-vocab-pop__search');
    search.value = 'jazz';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const rows = [...host.querySelectorAll('.igt-vocab-pop__item')];
    click(rows.find((r) => r.querySelector('.igt-pair__value')?.textContent === 'jazzman'));
    await settle(6);
    expect(morph(doc).vocabItem.id).toBe('c2');
    const link = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(link.args[2]?.provSource).toBeUndefined();
  });

  it('with no gloss field, lists entries and confirms the current link on Enter', async () => {
    const { doc, client } = mount({ fields: ['Note'] });
    await settle(4);
    openChip('m-2');
    expect(chipRows()[0]).toEqual(['', 'cat1.1']);
    key(host.querySelector('.igt-vocab-pop__search'), 'Enter');
    await settle(6);
    expect(kinds(client)).toEqual(['vocabLinks.patchMetadata', 'batch.submit']);
    expect(morph(doc).vocabItem.prov).toBe('verified');
  });

  it('fills another paired field that is empty from the sense, never one a person wrote', async () => {
    const items = structuredClone(ITEMS);
    Object.assign(items.find((i) => i.id === 'c2').metadata, {
      'gloss (es)': 'jazzista',
      'gloss (fr)': 'jazzeux',
    });
    const { doc } = mount({
      fields: ['Gloss', 'Spanish', 'French', 'Gloss (de)'],
      lexiconFields: {
        'Morpheme:Spanish': 'gloss (es)',
        'Morpheme:French': 'gloss (fr)',
        'Morpheme:Gloss (de)': null,
      },
      items,
    });
    await doc.updateMorphemeSpan('m-2', 'French', 'chat');
    await settle(4);
    openChip('m-2');
    const rows = [...host.querySelectorAll('.igt-vocab-pop__item')];
    click(rows.find((r) => r.querySelector('.igt-pair__value')?.textContent === 'jazzman'));
    await settle(6);
    expect(morph(doc).annotations.Spanish.value).toBe('jazzista');
    expect(morph(doc).annotations.French.value).toBe('chat');
    expect(morph(doc).annotations['Gloss (de)'] ?? null).toBeNull();
  });

  it('takes the other unlinked same-form morphemes along to the entry with “all”', async () => {
    const { doc } = mount();
    await settle(4);
    openChip('m-2');
    const search = host.querySelector('.igt-vocab-pop__search');
    key(search, 'ArrowDown');
    key(search, 'Enter', { shiftKey: true });
    await settle(8);
    expect(morph(doc).vocabItem.id).toBe('c2');
    expect(morph(doc, 3).vocabItem?.id).toBe('c2');
    // The others get the link only.
    expect(morph(doc, 3).annotations.Gloss ?? null).toBeNull();
  });

  // H5-2 (Luke 2026-11-09): the entry takes the morpheme's gloss, in the
  // create itself, and the morpheme keeps it. It takes the type the morpheme
  // goes by too, here its linked entry's (Luke 2026-11-10).
  it('+ Create makes the entry with the form, the morpheme’s gloss and its type', async () => {
    const { doc, client } = mount();
    await settle(4);
    openChip('m-2');
    click(host.querySelector('.igt-vocab-pop__create'));
    click(host.querySelector('.igt-vocab-pop__create'));
    await settle(6);
    const made = client.calls.find((c) => c.kind === 'vocabItems.create');
    expect(made.args.slice(0, 3)).toEqual(['v1', 'cat', { gloss: 'feline', morphType: 'stem' }]);
    expect(morph(doc).annotations.Gloss.value).toBe('feline');
  });

  it('+ Create on a morpheme with no gloss gives the entry none', async () => {
    const { client } = mount();
    await settle(4);
    openChip('m-1');
    click(host.querySelector('.igt-vocab-pop__create'));
    click(host.querySelector('.igt-vocab-pop__create'));
    await settle(6);
    const made = client.calls.find((c) => c.kind === 'vocabItems.create');
    expect(made.args[1]).toBe('the');
    expect(made.args[2]?.gloss).toBeUndefined();
  });

  it('on a word nobody has analyzed, gives focus back to the chip of the morpheme it made', async () => {
    const { doc, release } = mount({ hold: true, analyzed: false });
    await settle(4);
    openChip('virtual:w-2');
    const rows = [...host.querySelectorAll('.igt-vocab-pop__item')];
    click(rows.find((r) => r.querySelector('.igt-pair__value')?.textContent === 'jazzman'));
    await settle(2);
    expect(isPendingId(morph(doc).id)).toBe(true);
    expect(morph(doc).annotations.Gloss.value).toBe('jazzman');
    release();
    await settle(8);
    const real = morph(doc).id;
    expect(isPendingId(real)).toBe(false);
    expect(morph(doc).vocabItem.id).toBe('c2');
    expect(document.activeElement?.dataset.vocabOpener).toBe(real);
  });
});

describe('Alt+Down then Enter (R55, REV-FX-R55)', () => {
  // A tagset the senses' glosses pass, so a governed cell's rows keep them.
  const OPEN = { mode: 'suggest', values: [{ value: 'DEF' }, { value: 'PL' }] };
  const active = () => document.querySelector('.igt-alts__item.is-active');
  // Keyboard arrival: the cell is focused by the grid, not clicked. The grid
  // moves by layout, so the morpheme gloss cells are laid out in one row.
  const arrive = async (from, k, init = {}) => {
    const real = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const m = /^ma:m-(\d+):Gloss$/.exec(this.dataset?.cellKey ?? '');
      if (!m) return real.call(this);
      const left = Number(m[1]) * 100;
      return {
        left,
        right: left + 80,
        top: 100,
        bottom: 120,
        width: 80,
        height: 20,
        x: left,
        y: 100,
      };
    });
    focus(cell(from));
    key(cell(from), k, init);
    await settle(2);
    vi.restoreAllMocks();
    return document.activeElement;
  };

  for (const [how, from, k, init, target, expected] of [
    ['Enter', 'ma:m-3:Gloss', 'Enter', {}, 'ma:m-4:Gloss', ['feline', 'c1', 3]],
    ['Tab', 'ma:m-3:Gloss', 'Tab', {}, 'ma:m-4:Gloss', ['feline', 'c1', 3]],
    ['Shift+Enter', 'ma:m-4:Gloss', 'Enter', { shiftKey: true }, 'ma:m-3:Gloss', ['DEF', 't', 2]],
  ]) {
    it(`takes the highlighted row on a governed cell reached by ${how}, where the list is already open`, async () => {
      const { doc } = mount({ tagset: OPEN });
      await settle(4);
      const el = await arrive(from, k, init);
      expect(el?.dataset.cellKey).toBe(target);
      // The list opened on arrival.
      expect(document.querySelector('.igt-alts .igt-pair')).not.toBeNull();
      key(el, 'ArrowDown', { altKey: true });
      key(el, 'Enter');
      await settle(6);
      const [value, item, w] = expected;
      expect(morph(doc, w).annotations.Gloss?.value).toBe(value);
      expect(morph(doc, w).vocabItem?.id).toBe(item);
    });
  }

  it('takes the highlighted row on a governed cell reached by a click', async () => {
    const { doc } = mount({ tagset: OPEN });
    await settle(4);
    const el = cell('ma:m-4:Gloss');
    focus(el);
    key(el, 'ArrowDown', { altKey: true });
    key(el, 'Enter');
    await settle(6);
    expect(morph(doc, 3).annotations.Gloss?.value).toBe('feline');
    expect(morph(doc, 3).vocabItem?.id).toBe('c1');
  });

  for (const tagset of [null, OPEN]) {
    const where = tagset ? 'a governed cell' : 'a cell';
    it(`keeps what is typed after Alt+Down on ${where}, a row's prefix or a row itself`, async () => {
      const { doc, client } = mount({ tagset });
      await settle(4);
      const el = cell('ma:m-4:Gloss');
      focus(el);
      key(el, 'ArrowDown', { altKey: true });
      type(el, 'fel');
      key(el, 'Enter');
      await settle(6);
      expect(morph(doc, 3).annotations.Gloss?.value).toBe('fel');
      expect(morph(doc, 3).vocabItem ?? null).toBeNull();
      // The other sense's gloss typed in full changes the gloss only.
      const linked = cell('ma:m-2:Gloss');
      focus(linked);
      key(linked, 'ArrowDown', { altKey: true });
      type(linked, 'jazzman');
      key(linked, 'Enter');
      await settle(6);
      expect(morph(doc).annotations.Gloss.value).toBe('jazzman');
      expect(morph(doc).vocabItem.id).toBe('c1');
      expect(kinds(client).some((k) => k.startsWith('vocabLinks'))).toBe(false);
    });
  }

  it('gives Enter back to the list once an arrow moves in it after typing', async () => {
    const { doc } = mount();
    await settle(4);
    const el = cell('ma:m-4:Gloss');
    focus(el);
    key(el, 'ArrowDown', { altKey: true });
    type(el, 'jazz');
    key(el, 'ArrowDown');
    key(el, 'ArrowUp');
    expect(active().querySelector('.igt-pair__value').textContent).toBe('jazzman');
    key(el, 'Enter');
    await settle(6);
    expect(morph(doc, 3).annotations.Gloss?.value).toBe('jazzman');
    expect(morph(doc, 3).vocabItem?.id).toBe('c2');
  });

  it('starts on the cell’s own gloss when it has no link, so Enter leaves it as it was', async () => {
    const { doc, client } = mount();
    await settle(4);
    const el = cell('ma:m-4:Gloss');
    focus(el);
    type(el, 'PL');
    key(el, 'Enter');
    await settle(6);
    expect(morph(doc, 3).annotations.Gloss.value).toBe('PL');
    const before = client.calls.length;
    const again = cell('ma:m-4:Gloss');
    focus(again);
    key(again, 'ArrowDown', { altKey: true });
    expect(active().querySelector('.igt-pair__value').textContent).toBe('PL');
    key(again, 'Enter');
    await settle(6);
    expect(morph(doc, 3).annotations.Gloss.value).toBe('PL');
    expect(morph(doc, 3).vocabItem ?? null).toBeNull();
    expect(client.calls.slice(before).filter((c) => /batch|vocabLinks|spans/.test(c.kind))).toEqual(
      [],
    );
  });
});

describe('a governed gloss cell', () => {
  const TAGS = { mode: 'closed', values: [{ value: 'DEF' }, { value: 'PL' }] };

  it('opens the pair rows on focus, and hands Enter back to the cell', async () => {
    const { doc, client } = mount({ tagset: TAGS });
    await settle(4);
    const el = cell('ma:m-1:Gloss');
    focus(el);
    expect(document.querySelector('.igt-alts .igt-pair')).not.toBeNull();
    // The sense "the" has a gloss the tagset allows: a pair.
    expect(altRows()).toContainEqual(['DEF', 'the']);
    type(el, 'PL');
    key(el, 'Enter');
    await settle(6);
    expect(morph(doc, 0).annotations.Gloss.value).toBe('PL');
    expect(kinds(client).some((k) => k.startsWith('vocabLinks'))).toBe(false);
  });

  it('lists the parts once something is typed, under a tagset that splits values', async () => {
    mount({
      tagset: { mode: 'closed', delimiters: '.', values: [{ value: '1SG' }, { value: 'NOM' }] },
    });
    await settle(4);
    const el = cell('ma:m-1:Gloss');
    focus(el);
    expect(document.querySelector('.igt-alts .igt-pair')).not.toBeNull();
    type(el, '1SG.');
    expect(document.querySelector('.igt-alts .igt-pair')).toBeNull();
    expect([...document.querySelectorAll('.igt-alts__value')].map((n) => n.textContent)).toEqual(
      expect.arrayContaining(['1SG', 'NOM']),
    );
  });

  it('completes a typed partial on Enter in a closed tagset, where the senses read alike', async () => {
    const ALIKE = [
      { id: 'h', form: 'cat', metadata: { morphType: 'stem' } },
      { id: 'c1', form: 'cat', metadata: { gloss: 'AOR', parent: 'h', senseOrder: 1 } },
      { id: 'c2', form: 'cat', metadata: { gloss: 'AOR', parent: 'h', senseOrder: 2 } },
      { id: 't', form: 'the', metadata: { gloss: 'DEF' } },
    ];
    const { doc } = mount({
      items: ALIKE,
      tagset: { mode: 'closed', values: [{ value: 'AOR' }, { value: 'PL' }] },
    });
    await settle(4);
    const el = cell('ma:m-4:Gloss');
    focus(el);
    // Nothing typed: no row to start on, since the two senses read alike.
    expect(document.querySelectorAll('.igt-alts__item.is-active')).toHaveLength(0);
    type(el, 'AO');
    key(el, 'Enter');
    await settle(6);
    expect(morph(doc, 3).annotations.Gloss?.value).toBe('AOR');
  });

  it('keeps the link of a sense whose gloss the tagset refuses, the value left out', async () => {
    mount({ tagset: TAGS });
    await settle(4);
    focus(cell('ma:m-2:Gloss'));
    // "feline" and "jazzman" are not tags: the senses stay, valueless.
    expect(altRows()).toContainEqual(['', 'cat1.2']);
    expect(altRows().some(([v]) => v === 'jazzman')).toBe(false);
  });
});

// The review of the first build (REV14-PAIR, rulings 2026-10-21).
describe('what a pick leaves alone', () => {
  const rowWith = (selector, value, entry) =>
    [...document.querySelectorAll(selector)].find(
      (r) =>
        (r.querySelector('.igt-pair__value')?.textContent.trim() ?? '') === value &&
        (r.querySelector('.igt-pair__entry')?.textContent.replace(/\s+/g, '') ?? '') === entry,
    );

  it('a sense with no value of its own moves the link and leaves the gloss unconfirmed (chip)', async () => {
    const items = structuredClone(ITEMS);
    delete items.find((i) => i.id === 'c2').metadata.gloss;
    const { doc } = mount({ items });
    await settle(4);
    openChip('m-2');
    click(rowWith('.igt-vocab-pop__item', '', 'cat1.2'));
    await settle(6);
    expect(morph(doc).vocabItem.id).toBe('c2');
    expect(morph(doc).annotations.Gloss.value).toBe('feline');
    expect(morph(doc).annotations.Gloss.metadata.provConfirmed).toBeUndefined();
  });

  it('a sense whose value the tagset refuses does the same from Alt+Down', async () => {
    const { doc } = mount({
      tagset: { mode: 'closed', values: [{ value: 'DEF' }, { value: 'PL' }] },
    });
    await settle(4);
    focus(cell('ma:m-2:Gloss'));
    click(rowWith('.igt-alts__item', '', 'cat1.2'));
    await settle(6);
    expect(morph(doc).vocabItem.id).toBe('c2');
    expect(morph(doc).annotations.Gloss.value).toBe('feline');
    expect(morph(doc).annotations.Gloss.metadata.provConfirmed).toBeUndefined();
  });

  it('from the chip, a sense over a gloss a person wrote links and keeps the gloss', async () => {
    const { doc } = mount();
    await settle(4);
    await doc.updateMorphemeSpan('m-4', 'Gloss', 'cat.PL');
    await settle(4);
    openChip('m-4');
    // The row shows the gloss it keeps, the sense's own beside it.
    const row = rowWith('.igt-vocab-pop__item', 'cat.PL', 'cat1.1');
    expect(row.querySelector('.igt-pair__sense').textContent).toBe('feline');
    click(row);
    await settle(6);
    expect(morph(doc, 3).vocabItem.id).toBe('c1');
    expect(morph(doc, 3).annotations.Gloss.value).toBe('cat.PL');
    // From Alt+Down the same pick writes both: the person is choosing the gloss.
    openAlts(cell('ma:m-4:Gloss'));
    expect(rowWith('.igt-alts__item', 'jazzman', 'cat1.2')).toBeTruthy();
  });

  it('a row with no entry shows none, keeps the link and does not confirm it', async () => {
    const { doc, client } = mount();
    await settle(4);
    await doc.updateMorphemeSpan('m-4', 'Gloss', 'tom');
    await settle(4);
    openAlts(cell('ma:m-2:Gloss'));
    const tom = rowWith('.igt-alts__item', 'tom', '');
    expect(tom).toBeTruthy();
    click(tom);
    await settle(6);
    expect(morph(doc).annotations.Gloss.value).toBe('tom');
    expect(morph(doc).vocabItem).toMatchObject({ id: 'c1', prov: 'machine' });
    expect(kinds(client).some((k) => k.startsWith('vocabLinks'))).toBe(false);
  });

  it('from the chip, an accepted pair’s gloss moves with a pick of the other sense', async () => {
    const { doc } = mount();
    await settle(4);
    openChip('m-2');
    key(host.querySelector('.igt-vocab-pop__search'), 'Enter');
    await settle(6);
    expect(morph(doc).annotations.Gloss.metadata.provConfirmed).toBe(true);
    openChip('m-2');
    click(rowWith('.igt-vocab-pop__item', 'jazzman', 'cat1.2'));
    await settle(6);
    expect(morph(doc).vocabItem.id).toBe('c2');
    expect(morph(doc).annotations.Gloss.value).toBe('jazzman');
  });

  it('a row with no entry draws no detail line of the entry it carries', async () => {
    const { doc } = mount();
    await settle(4);
    await doc.updateMorphemeSpan('m-4', 'Gloss', 'tom');
    await settle(4);
    openAlts(cell('ma:m-2:Gloss'));
    expect(
      rowWith('.igt-alts__item', 'tom', '').querySelector('.igt-vocab-pop__detail'),
    ).toBeNull();
  });

  it('a typed gloss leaves the model’s link to the other sense, still unconfirmed (as ruled)', async () => {
    const { doc } = mount();
    await settle(4);
    const el = cell('ma:m-2:Gloss');
    focus(el);
    type(el, 'jazzman');
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    await settle(6);
    expect(morph(doc).annotations.Gloss.value).toBe('jazzman');
    expect(morph(doc).vocabItem).toMatchObject({ id: 'c1', prov: 'machine' });
  });
});

describe('the two doors dress a row alike', () => {
  it('Alt+Down marks the current pair to accept, starts on it, and its tooltip gives no count', async () => {
    mount();
    await settle(4);
    expect(hovered('ma:m-2:Gloss').title).toMatch(/to list senses and values$/);
    openAlts(cell('ma:m-2:Gloss'));
    const active = document.querySelector('.igt-alts__item.is-active');
    expect(active.textContent).toContain('feline');
    expect(active.querySelector('.igt-vocab-pop__ok')).not.toBeNull();
  });

  it('Alt+Down starts on the first sense, past a headword shown for its senses', async () => {
    mount();
    await settle(4);
    openAlts(cell('ma:m-4:Gloss'));
    const active = document.querySelector('.igt-alts__item.is-active');
    expect(active.classList.contains('is-context')).toBe(false);
    expect(active.querySelector('.igt-pair__entry').textContent.replace(/\s+/g, '')).toBe('cat1.1');
  });

  it('starts on no row in either door when the first senses read alike', async () => {
    // Two senses told apart by nothing a person sees but their number.
    const ALIKE = [
      { id: 'h', form: 'cat', metadata: { morphType: 'stem' } },
      { id: 'c1', form: 'cat', metadata: { gloss: 'AOR', pos: 'v', parent: 'h', senseOrder: 1 } },
      { id: 'c2', form: 'cat', metadata: { gloss: 'AOR', pos: 'v', parent: 'h', senseOrder: 2 } },
      { id: 't', form: 'the', metadata: { gloss: 'DEF' } },
    ];
    const { client } = mount({ items: ALIKE });
    await settle(4);
    openAlts(cell('ma:m-4:Gloss'));
    expect(document.querySelectorAll('.igt-alts__item.is-active')).toHaveLength(0);
    key(cell('ma:m-4:Gloss'), 'Escape');
    await settle(2);
    openChip('m-4');
    await settle(4);
    expect(document.querySelectorAll('.igt-vocab-pop__item.is-active')).toHaveLength(0);
    // Enter takes nothing; an arrow lands on the first row.
    const before = client.calls.length;
    const search = document.querySelector('.igt-vocab-pop input');
    key(search, 'Enter');
    await settle(4);
    expect(client.calls.slice(before).filter((c) => /batch|vocabLinks|spans/.test(c.kind))).toEqual(
      [],
    );
    key(search, 'ArrowDown');
    await settle(2);
    expect(document.querySelectorAll('.igt-vocab-pop__item.is-active')).toHaveLength(1);
  });

  it('places the chip list at the width its CSS draws, wide enough for “no entry” and “accept”', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(
      `${process.cwd()}/src/components/documents/analyze/island/igt-editor.css`,
      'utf8',
    );
    const rule = (sel) =>
      css.match(new RegExp(`${sel.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
    const width = Number(rule('.igt-vocab-pop--pairs').match(/width:\s*(\d+)px/)?.[1]);
    expect(width).toBeGreaterThanOrEqual(360);
    mount();
    await settle(4);
    openChip('m-2');
    await settle(4);
    expect(editor._popWidth()).toBe(width);
    expect(rule('.igt-pair__entry')).toMatch(/white-space:\s*nowrap/);
    expect(rule('.igt-vocab-pop__ok')).toMatch(/white-space:\s*nowrap/);
  });

  it('places a morpheme’s popover at the plain width in a project with no lexicon', async () => {
    mount({ lexicon: false });
    await settle(4);
    openChip('m-2');
    await settle(4);
    const pop = document.querySelector('[data-igt-pop]');
    expect(pop.classList.contains('igt-vocab-pop--pairs')).toBe(false);
    expect(editor._popWidth()).toBe(240);
  });

  it('labels a pick in History the same from either door', async () => {
    const { client } = mount();
    await settle(4);
    openChip('m-4');
    click(
      [...host.querySelectorAll('.igt-vocab-pop__item')].find(
        (r) => r.querySelector('.igt-pair__value')?.textContent === 'jazzman',
      ),
    );
    await settle(6);
    const op = client.calls.filter((c) => c.kind === 'beginOperation').at(-1);
    expect(op.args[0]).toBe('Gloss of morpheme "cat" in sentence 1: jazzman, linked to "cat 1.2"');
  });

  it('names the entry a pick links in History, from Alt+Down too (M2-4)', async () => {
    const { client } = mount();
    await settle(4);
    const el = cell('ma:m-2:Gloss');
    openAlts(el);
    key(el, 'ArrowDown');
    key(el, 'Enter');
    await settle(6);
    const op = client.calls.filter((c) => c.kind === 'beginOperation').at(-1);
    expect(op.args[0]).toBe('Gloss of morpheme "cat" in sentence 1: jazzman, linked to "cat 1.2"');
  });

  it('names the entry + Create made in History (M2-4)', async () => {
    const { client } = mount();
    await settle(4);
    openChip('m-2');
    click(host.querySelector('.igt-vocab-pop__create'));
    click(host.querySelector('.igt-vocab-pop__create'));
    await settle(6);
    const op = client.calls.filter((c) => c.kind === 'beginOperation').at(-1);
    expect(op.args[0]).toBe('Create and link the entry "cat 2"');
  });

  // A row cuts a long vocabulary name. The whole of it is in the title.
  it('gives a row’s vocabulary name as the title of its name', async () => {
    const { doc } = mount();
    doc.vocabularies.v2 = { id: 'v2', name: 'Loans', items: [], vocabLinks: [] };
    await settle(4);
    openChip('m-2');
    const names = [...host.querySelectorAll('.igt-vocab-pop__item .igt-pair__vocab')];
    expect(names.length).toBeGreaterThan(0);
    expect(names.map((n) => n.title)).toEqual(names.map((n) => n.textContent));
  });

  // A user read "New entry in" beside the lexicon's name, a link, as the way to
  // make the entry, and lost the text (2026-12-26).
  const label = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const twoLexicons = async () => {
    const { doc } = mount();
    doc.vocabularies.v2 = { id: 'v2', name: 'Loans', items: [], vocabLinks: [] };
    await settle(4);
    openChip('m-2');
  };
  const lexTabs = () => [...host.querySelectorAll('button.igt-vocab-pop__vocabtab')];

  it('names the lexicon a new entry goes into on the create row, and the tabs change it', async () => {
    await twoLexicons();
    expect(lexTabs()).toHaveLength(2);
    expect(host.querySelector('[role="tablist"]').getAttribute('aria-label')).toBe(
      'Lexicon for new entry',
    );
    const loans = lexTabs().find((b) => label(b) === 'Loans');
    expect(loans.title).toBe('Create in “Loans”');
    expect(label(host.querySelector('.igt-vocab-pop__create'))).not.toContain('Loans');
    click(loans);
    expect(label(host.querySelector('.igt-vocab-pop__create'))).toMatch(
      /^\+ New entry “.+” in .*Loans/,
    );
    expect(host.querySelector('a.igt-vocab-pop__open').getAttribute('href')).toMatch(
      /^#\/vocabularies\/v2/,
    );
  });

  it('has no tabs for one lexicon, only the link that opens it', async () => {
    mount();
    await settle(4);
    for (const kind of ['morpheme', 'word']) {
      if (kind === 'morpheme') openChip('m-2');
      else editor._openPopover('w-2', 'word', host.querySelector('[data-vocab-opener="m-2"]'));
      expect(host.querySelector('.igt-vocab-pop__vocabtab')).toBeNull();
      expect(label(host.querySelector('.igt-vocab-pop__create'))).toMatch(/^\+ New entry “[^”]+”/);
      const open = host.querySelector('a.igt-vocab-pop__open');
      expect(label(open)).toMatch(/^Open “.+”/);
      expect(open.target).toBe('_blank');
    }
  });

  it('carries the text and the sentence on each link to a lexicon', async () => {
    const { doc } = mount();
    await settle(4);
    openChip('m-2');
    const from = `from=${doc.project.id}.${doc.id}.${doc.sentences[0].id}`;
    const links = [...host.querySelectorAll('.igt-vocab-pop a')].map((a) => a.getAttribute('href'));
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) expect(href).toContain(from);
  });

  it('opens the new entry form of the lexicon, filled in, while the create form is open', async () => {
    const { doc } = mount();
    await settle(4);
    openChip('m-2');
    const open = () => host.querySelector('a.igt-vocab-pop__open');
    const query = () => new URLSearchParams(open().getAttribute('href').split('?')[1]);
    const from = `${doc.project.id}.${doc.id}.${doc.sentences[0].id}`;
    const plain = open().title;
    expect([...query()]).toEqual([['from', from]]);

    editor._openCreateEdit('cat');
    const box = host.querySelector('.igt-vocab-pop__create-input');
    box.value = 'ca & t';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    const type = host.querySelector('.igt-vocab-pop__type select');
    type.value = 'suffix';
    type.dispatchEvent(new Event('change', { bubbles: true }));
    expect([...query()]).toEqual([
      ['item', 'new'],
      ['form', 'ca & t'],
      ['type', 'suffix'],
      ['from', from],
    ]);
    expect(open().title).toMatch(/^Open the new entry form of “.+” in a new tab$/);

    editor._cancelCreateEdit();
    expect([...query()]).toEqual([['from', from]]);
    expect(open().title).toBe(plain);
  });
});
