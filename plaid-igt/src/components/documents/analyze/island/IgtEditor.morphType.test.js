// The morpheme type control in the Analyze grid (R48) and the clitic side of
// "=" shown by spacing (R49).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;

// "kari", segmented ka + ri, ri linked to the entry `ri` when `linked`.
function mount({
  lexicon = true,
  linked = false,
  entryType = 'enclitic',
  own = {},
  own2 = {},
} = {}) {
  const raw = buildRawDoc({
    body: 'kari',
    words: [{ id: 'w-1', begin: 0, end: 4 }],
    morphemes: [
      { id: 'm-1', begin: 0, end: 4, precedence: 1, metadata: { form: 'ka', ...own } },
      { id: 'm-2', begin: 0, end: 4, precedence: 2, metadata: { form: 'ri', ...own2 } },
    ],
  });
  const item = { id: 'i-ri', form: 'ri', metadata: entryType ? { morphType: entryType } : {} };
  // The lexicon as the server holds it, which the popover reads again when
  // it opens: what this page has written to it, as a server that took the
  // writes would answer.
  let doc = null;
  const client = makeFakeClient({
    vocabularies: lexicon
      ? {
          get v1() {
            return {
              id: 'v1',
              name: 'Lexicon',
              project: 'proj-1',
              items: doc.vocabularies.v1.items,
            };
          },
        }
      : {},
  });
  client.query = async () => ({ results: [] });
  doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: lexicon ? [{ id: 'v1' }] : [], config: { plaid: {} } },
    vocabularies: lexicon
      ? {
          v1: {
            id: 'v1',
            name: 'Lexicon',
            project: 'proj-1',
            items: [item],
            vocabLinks: linked
              ? [{ id: 'lk-ri', tokens: ['m-2'], vocabItem: { id: 'i-ri', form: 'ri' } }]
              : [],
          },
        }
      : {},
    client,
    user: { id: 'wren@example.com' },
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { canEditEntries: () => true }));
  return { doc, client };
}

const popover = () => host.querySelector('.igt-vocab-pop');
const click = (el) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const openOn = (tokenId) => click(host.querySelector(`button[data-vocab-opener="${tokenId}"]`));
const choose = (value) => {
  const select = popover().querySelector('.igt-vocab-pop__type select');
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
};
const joiner = () => host.querySelector('.igt-morph-joiner');
const HAIR = String.fromCodePoint(0x200a);

beforeEach(() => resetIds());
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('the morpheme type control (R48)', () => {
  it('sets an unlinked morpheme’s own type in one write, shown at once', async () => {
    const { doc, client } = mount();
    openOn('m-1');
    choose('proclitic');
    expect(doc.sentences[0].tokens[0].morphemes[0].morphType).toBe('proclitic');
    await settle(4);
    const writes = client.calls.filter((c) => c.kind === 'tokens.patchMetadata');
    expect(writes).toHaveLength(1);
    expect(writes[0].args).toEqual([
      'm-1',
      [{ op: 'set', path: ['morphType'], value: 'proclitic' }],
    ]);
  });

  it('clears an unlinked morpheme’s type', async () => {
    const { doc, client } = mount({ own: { morphType: 'stem' } });
    openOn('m-1');
    choose('');
    expect(doc.sentences[0].tokens[0].morphemes[0].metadata.morphType).toBeUndefined();
    await settle(4);
    const write = client.calls.find((c) => c.kind === 'tokens.patchMetadata');
    expect(write.args).toEqual(['m-1', [{ op: 'delete', path: ['morphType'] }]]);
  });

  it('shows a linked morpheme’s entry type, and a change edits the entry, saying it applies to every use', async () => {
    const { doc, client } = mount({ linked: true });
    openOn('m-2');
    const row = popover().querySelector('.igt-vocab-pop__type');
    expect(row.querySelector('option[selected]').value).toBe('enclitic');
    expect(popover().querySelector('.igt-vocab-pop__type-note').textContent.trim()).toBe(
      'Applies to every use of this entry.',
    );
    choose('suffix');
    await settle(4);
    expect(client.calls.find((c) => c.kind === 'vocabItems.patchMetadata').args).toEqual([
      'i-ri',
      [{ op: 'set', path: ['morphType'], value: 'suffix' }],
    ]);
    expect(client.calls.some((c) => c.kind === 'tokens.patchMetadata')).toBe(false);
    expect(doc.sentences[0].tokens[0].morphemes[1].morphType).toBe('suffix');
  });

  it('on a morpheme linked to an untyped entry, shows and clears the morpheme’s own type (CL-3)', async () => {
    const { doc, client } = mount({
      linked: true,
      entryType: null,
      own2: { morphType: 'enclitic', morphTypeFromEquals: 'enclitic' },
    });
    openOn('m-2');
    expect(popover().querySelector('.igt-vocab-pop__type option[selected]').value).toBe('enclitic');
    expect(popover().querySelector('.igt-vocab-pop__type-note')).toBeNull();
    choose('');
    expect(doc.sentences[0].tokens[0].morphemes[1].morphType).toBeNull();
    await settle(4);
    expect(client.calls.some((c) => c.kind === 'vocabItems.patchMetadata')).toBe(false);
    expect(client.calls.find((c) => c.kind === 'tokens.patchMetadata').args[0]).toBe('m-2');
  });

  it('on a morpheme linked to an untyped entry, sets the morpheme’s own type, not the entry’s', async () => {
    const { doc, client } = mount({ linked: true, entryType: null });
    openOn('m-2');
    choose('suffix');
    await settle(4);
    expect(client.calls.some((c) => c.kind === 'vocabItems.patchMetadata')).toBe(false);
    expect(client.calls.find((c) => c.kind === 'tokens.patchMetadata').args).toEqual([
      'm-2',
      [{ op: 'set', path: ['morphType'], value: 'suffix' }],
    ]);
    expect(doc.sentences[0].tokens[0].morphemes[1].morphType).toBe('suffix');
  });

  it('says nothing of every use on an unlinked morpheme', () => {
    mount();
    openOn('m-1');
    expect(popover().querySelector('.igt-vocab-pop__type-note')).toBeNull();
  });

  it('opens from a morpheme in a project with no lexicon', async () => {
    const { doc } = mount({ lexicon: false });
    // a bare verb, as the other openers are (REV-CLITIC CL-7)
    const opener = host.querySelector('button[data-vocab-opener="m-2"]');
    expect(opener.textContent.trim()).toBe('set type');
    expect(opener.title).toBe('Set morpheme type');
    openOn('m-2');
    expect(popover().querySelector('.igt-vocab-pop__type select')).not.toBeNull();
    choose('enclitic');
    expect(doc.sentences[0].tokens[0].morphemes[1].morphType).toBe('enclitic');
  });

  // The class is what gives the morpheme form row the height for the opener
  // (igt-editor.css). At the short height the row below covered it.
  it('keeps room for the opener in the morpheme row of a project with no lexicon', () => {
    mount({ lexicon: false });
    expect(document.querySelector('.igt-island--morph-opener')).not.toBeNull();
  });

  it('keeps the short morpheme row where the lexicon chip already has the tall one', () => {
    mount({ linked: true });
    expect(document.querySelector('.igt-island--morph-opener')).toBeNull();
    expect(document.querySelector('.igt-island--vocab')).not.toBeNull();
  });
});

describe('the type control while + Create is open (R56)', () => {
  const createInput = () => popover().querySelector('.igt-vocab-pop__create-input');
  // A single click on the create row opens its form, which a second click
  // within the double-click window would create.
  const openCreate = async () => {
    click(popover().querySelector('.igt-vocab-pop__create'));
    await new Promise((r) => setTimeout(r, 300));
  };
  const enter = (el) =>
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );

  it('on a linked morpheme, sets the new entry’s type and leaves the linked entry alone', async () => {
    const { doc, client } = mount({ linked: true });
    openOn('m-2');
    await openCreate();
    expect(createInput()).not.toBeNull();
    const row = popover().querySelector('.igt-vocab-pop__type');
    expect(row.textContent).toContain('Type (new entry)');
    expect(row.querySelector('option[selected]').value).toBe('enclitic');
    expect(popover().querySelector('.igt-vocab-pop__type-note')).toBeNull();
    choose('suffix');
    await settle(2);
    expect(client.calls.some((c) => c.kind === 'vocabItems.patchMetadata')).toBe(false);
    expect(createInput()).not.toBeNull();
    enter(createInput());
    await settle(6);
    const create = client.calls.find((c) => c.kind === 'vocabItems.create');
    expect(create.args[2]).toMatchObject({ morphType: 'suffix' });
    expect(client.calls.some((c) => c.kind === 'vocabItems.patchMetadata')).toBe(false);
    expect(doc.sentences[0].tokens[0].morphemes[1].morphType).toBe('suffix');
  });

  it('on an unlinked morpheme, sets the new entry’s type, not the morpheme’s', async () => {
    const { client } = mount();
    openOn('m-1');
    await openCreate();
    choose('stem');
    enter(createInput());
    await settle(6);
    expect(client.calls.find((c) => c.kind === 'vocabItems.create').args[2]).toMatchObject({
      morphType: 'stem',
    });
    expect(client.calls.some((c) => c.kind === 'tokens.patchMetadata')).toBe(false);
  });

  it('edits the linked entry’s type again once the create is cancelled', async () => {
    const { client } = mount({ linked: true });
    openOn('m-2');
    await openCreate();
    choose('suffix');
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    createInput().dispatchEvent(esc);
    await settle(2);
    expect(createInput()).toBeNull();
    const row = popover().querySelector('.igt-vocab-pop__type');
    expect(row.textContent).toContain('Type (entry)');
    expect(row.querySelector('option[selected]').value).toBe('enclitic');
    choose('prefix');
    await settle(4);
    expect(client.calls.find((c) => c.kind === 'vocabItems.patchMetadata').args).toEqual([
      'i-ri',
      [{ op: 'set', path: ['morphType'], value: 'prefix' }],
    ]);
  });
});

describe('the new entry’s type starts on the morpheme’s stored type (M2-1)', () => {
  const createInput = () => popover().querySelector('.igt-vocab-pop__create-input');
  const openCreate = async () => {
    click(popover().querySelector('.igt-vocab-pop__create'));
    await new Promise((r) => setTimeout(r, 300));
  };
  const enter = (el) =>
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  const typeInto = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const created = (client) => client.calls.find((c) => c.kind === 'vocabItems.create');
  const fromEquals = { morphType: 'enclitic', morphTypeFromEquals: 'enclitic' };

  it('starts on the type "=" gave the morpheme, and the new entry takes it', async () => {
    const { doc, client } = mount({ own2: fromEquals });
    openOn('m-2');
    await openCreate();
    const row = popover().querySelector('.igt-vocab-pop__type');
    expect(row.textContent).toContain('Type (new entry)');
    expect(row.querySelector('option[selected]').value).toBe('enclitic');
    enter(createInput());
    await settle(6);
    expect(created(client).args[2]).toMatchObject({ morphType: 'enclitic' });
    // The morpheme then goes by its entry's type (R2).
    const m = doc.layerInfo.morphemeTokenLayer.tokens.find((t) => t.id === 'm-2');
    expect(m.metadata.morphType).toBeUndefined();
    expect(doc.sentences[0].tokens[0].morphemes[1].morphType).toBe('enclitic');
  });

  it('starts on a type picked by hand, and can be changed before creating', async () => {
    const { client } = mount({ own: { morphType: 'prefix' } });
    openOn('m-1');
    await openCreate();
    expect(popover().querySelector('.igt-vocab-pop__type option[selected]').value).toBe('prefix');
    choose('stem');
    enter(createInput());
    await settle(6);
    expect(created(client).args[2]).toMatchObject({ morphType: 'stem' });
  });

  it('gives no type when "—" is picked over the stored one', async () => {
    const { client } = mount({ own2: fromEquals });
    openOn('m-2');
    await openCreate();
    choose('');
    enter(createInput());
    await settle(6);
    expect(created(client).args[2]?.morphType).toBeUndefined();
  });

  it('lets a marker typed in the form name the type', async () => {
    const { client } = mount({ own2: fromEquals });
    openOn('m-2');
    await openCreate();
    typeInto(createInput(), '-ri');
    enter(createInput());
    await settle(6);
    expect(created(client).args[1]).toBe('ri');
    expect(created(client).args[2]).toMatchObject({ morphType: 'suffix' });
  });

  it('shows the type a typed marker names, in place of the stored one, until a type is picked', async () => {
    const { client } = mount({ own2: fromEquals });
    openOn('m-2');
    await openCreate();
    const shown = () => popover().querySelector('.igt-vocab-pop__type option[selected]').value;
    expect(shown()).toBe('enclitic');
    typeInto(createInput(), '-ri');
    expect(shown()).toBe('suffix');
    typeInto(createInput(), 'ri');
    expect(shown()).toBe('enclitic');
    // A pick wins over a marker, on screen as in the write.
    choose('stem');
    typeInto(createInput(), '-ri');
    expect(shown()).toBe('stem');
    enter(createInput());
    await settle(6);
    expect(created(client).args[2]).toMatchObject({ morphType: 'stem' });
  });

  it('starts on "—" for a morpheme with no stored type', async () => {
    const { client } = mount();
    openOn('m-1');
    await openCreate();
    expect(popover().querySelector('.igt-vocab-pop__type option[selected]').value).toBe('');
    enter(createInput());
    await settle(6);
    expect(created(client).args[2]?.morphType).toBeUndefined();
  });

  it('starts on the linked entry’s type on a morpheme linked to a typed entry', async () => {
    const { client } = mount({ linked: true, entryType: 'suffix' });
    openOn('m-2');
    await openCreate();
    expect(popover().querySelector('.igt-vocab-pop__type option[selected]').value).toBe('suffix');
    enter(createInput());
    await settle(6);
    expect(created(client).args[2]).toMatchObject({ morphType: 'suffix' });
  });

  it('starts on the morpheme’s own type when the linked entry has none', async () => {
    mount({ linked: true, entryType: null, own2: { morphType: 'stem' } });
    openOn('m-2');
    await openCreate();
    expect(popover().querySelector('.igt-vocab-pop__type option[selected]').value).toBe('stem');
  });

  it('gives the stored type to an entry created as is, by double-click', async () => {
    const { client } = mount({ own2: fromEquals });
    openOn('m-2');
    // The first click makes the row the form's, where the second one lands.
    click(popover().querySelector('.igt-vocab-pop__create'));
    click(createInput());
    await settle(6);
    expect(created(client).args[2]).toMatchObject({ morphType: 'enclitic' });
  });
});

describe('the clitic side of "=" (R49)', () => {
  it('sets "=" against an enclitic with a hair space on the host side', () => {
    mount({ linked: true });
    expect(joiner().textContent).toBe(`${HAIR}=`);
    expect(joiner().classList.contains('igt-morph-joiner--right')).toBe(true);
  });

  it('sets "=" against a proclitic with a hair space on the host side', () => {
    mount({ own: { morphType: 'proclitic' } });
    expect(joiner().textContent).toBe(`=${HAIR}`);
    expect(joiner().classList.contains('igt-morph-joiner--left')).toBe(true);
  });

  it('draws a recorded "=" with no clitic beside it as a plain "=" (round 3)', () => {
    mount({ own: {}, own2: { equalsBefore: true } });
    expect(joiner().textContent).toBe('=');
    expect(joiner().className).toBe('igt-morph-joiner');
  });

  it('leaves "-" as it is', () => {
    mount();
    expect(joiner().textContent).toBe('-');
    expect(joiner().className).toBe('igt-morph-joiner');
  });
});
