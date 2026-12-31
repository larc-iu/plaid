import { writeFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { normalizeVocabFields } from './vocabFields.js';
import {
  dropsReservedStatus,
  reservedStatusMessage,
  statusTagsetName,
  buildSenseTree,
  buildItemNumbers,
  arrangeAsTree,
  groupRankedByHeadword,
  descendantsOf,
  nextSenseOrder,
  withParentSet,
  splitEntryLevel,
  planSenseDrop,
  homographGroup,
  planHomographOrder,
  referencesTo,
  validateVocabRefs,
  planDeleteRefs,
  mergeMorphType,
  planMergeRefs,
  morphTypeOf,
  fieldsForItem,
  withExampleAdded,
  withExampleRemoved,
  allExamples,
  exampleRefs,
  refIds,
  withRefIds,
  statusFieldSeed,
  statusFieldKey,
  statusTagset,
  STATUS_FIELD,
  STATUS_TAGSET,
  STATUS_VALUES,
  MACHINE_STATUS,
  RESERVED_STATUS_VALUES,
} from './vocabDictionary.js';

const item = (id, form, metadata) => ({ id, form, ...(metadata ? { metadata } : {}) });
const fields = normalizeVocabFields({
  gloss: { inline: true },
  variantOf: { inline: false, type: 'item' },
  seeAlso: { inline: false, type: 'item', many: true },
  etymology: { inline: false, scope: 'entry' },
});

// kat: an entry with two senses, the second with a subsense. run: a variant.
const items = () => [
  item('kat', 'kat', { gloss: 'cat' }),
  item('kat2', 'kat', { gloss: 'lion', parent: 'kat', senseOrder: 2 }),
  item('kat3', 'kat', { gloss: 'scratch', parent: 'kat', senseOrder: 1 }),
  item('kat2a', 'kat', { gloss: 'lioness', parent: 'kat2' }),
  item('run', 'run', { gloss: 'run', variantOf: 'kat', seeAlso: ['kat', 'kat2'] }),
];

describe('numbering is by creation order, never by id', () => {
  // The app shipped an id sort here once, on the belief that UUIDv7 ids order
  // by creation time. They only do so across MILLISECONDS, and a bulk import
  // writes thousands of items inside one, where the rest of the id is random.
  // vocabHomonyms.test.js held the only guard for this and went with the
  // subscript numbering, so both tie-breaks are pinned here instead. Ids are
  // chosen to sort the OPPOSITE way to their position.
  const numbersOf = (items) => Object.fromEntries(buildItemNumbers(items));

  it('numbers entries spelled alike by position, against the id order', () => {
    expect(
      numbersOf([
        { id: 'zzz', form: 'a' },
        { id: 'mmm', form: 'a' },
        { id: 'aaa', form: 'a' },
      ]),
    ).toEqual({ zzz: '1', mmm: '2', aaa: '3' });
  });

  it('orders unnumbered siblings by position, against the id order', () => {
    expect(
      numbersOf([
        { id: 'head', form: 'a' },
        { id: 'zzz', form: 'a', metadata: { parent: 'head' } },
        { id: 'aaa', form: 'a', metadata: { parent: 'head' } },
      ]),
    ).toEqual({ head: '1', zzz: '1.1', aaa: '1.2' });
  });
});

describe('statusFieldKey', () => {
  it('finds the field whose role is status, from a config map or a field list', () => {
    expect(statusFieldKey({ gloss: {}, Stage: { role: 'status' } })).toBe('Stage');
    expect(statusFieldKey([{ name: 'gloss' }, { name: 'Stage', role: 'status' }])).toBe('Stage');
    expect(statusFieldKey({ gloss: {} })).toBeNull();
    expect(statusFieldKey(null)).toBeNull();
  });

  it('never takes a field for the status by its name', () => {
    expect(statusFieldKey({ status: {}, Status: { inline: true } })).toBeNull();
    expect(statusFieldKey([{ name: 'status', role: null }])).toBeNull();
  });
});

describe('the Status values', () => {
  it('are machine, draft, reviewed, published, in that order, machine labelled', () => {
    expect(STATUS_VALUES).toEqual(['machine', 'draft', 'reviewed', 'published']);
    expect(MACHINE_STATUS).toBe('machine');
    expect(statusTagset()).toEqual({
      delimiters: '',
      mode: 'closed',
      ordered: true,
      values: [
        { value: 'machine', description: 'Machine draft' },
        { value: 'draft' },
        { value: 'reviewed' },
        { value: 'published' },
      ],
    });
  });

  it('reserve published and machine, each refused in its own words', () => {
    expect(RESERVED_STATUS_VALUES).toEqual(['published', 'machine']);
    expect(reservedStatusMessage('machine')).toBe(
      '“machine” is a reserved Status value and cannot be renamed or removed',
    );
    expect(reservedStatusMessage('published')).toBe(
      '“published” is a reserved Status value and cannot be renamed or removed',
    );
  });
});

describe('the reserved Status values', () => {
  const STATUS = { values: [{ value: 'machine' }, { value: 'draft' }, { value: 'published' }] };
  const fields = { state: { tagset: 'Status', role: 'status' }, gloss: { tagset: 'Leipzig' } };
  const without = (gone) => ({ values: STATUS.values.filter((v) => v.value !== gone) });

  it('are held by the tagset of the field with the Status role', () => {
    expect(statusTagsetName(fields)).toBe('Status');
    expect(statusTagsetName(normalizeVocabFields(fields))).toBe('Status');
    expect(statusTagsetName({ state: { role: 'status' } })).toBeNull();
    expect(statusTagsetName({ status: { tagset: 'Status' } })).toBeNull();
  });

  it('may not be renamed or removed, and anything else may change', () => {
    const drops = (after, fieldsAfter = fields) =>
      dropsReservedStatus({
        fieldsBefore: fields,
        fieldsAfter,
        tagsetsBefore: { Status: STATUS },
        tagsetsAfter: after,
      });
    expect(drops({ Status: without('published') })).toBe('published');
    expect(drops({ Status: without('machine') })).toBe('machine');
    expect(
      drops({
        Status: { values: [{ value: 'machine' }, { value: 'draft' }, { value: 'publicado' }] },
      }),
    ).toBe('published');
    expect(
      drops({
        Status: { values: [{ value: 'machina' }, { value: 'draft' }, { value: 'published' }] },
      }),
    ).toBe('machine');
    // Renamed with its field repointed: the new name must still list both.
    const repointed = { ...fields, state: { ...fields.state, tagset: 'Workflow' } };
    expect(drops({ Workflow: without('machine') }, repointed)).toBe('machine');
    expect(drops({ Workflow: STATUS }, repointed)).toBeNull();
    expect(drops({ Status: { values: [...STATUS.values, { value: 'reviewed' }] } })).toBeNull();
    // Deleted whole: the field is held to no list, and both still read.
    expect(drops({})).toBeNull();
  });

  it('may not be pointed at another tagset without them (HUNT-recent 4)', () => {
    const closed = { mode: 'closed', values: [{ value: 'draft' }] };
    const pointed = (from, to, tagsets) =>
      dropsReservedStatus({
        fieldsBefore: { ...fields, state: { ...fields.state, tagset: from } },
        fieldsAfter: { ...fields, state: { ...fields.state, tagset: to } },
        tagsetsBefore: tagsets,
        tagsetsAfter: tagsets,
      });
    expect(pointed('Status', 'Other', { Status: STATUS, Other: closed })).toBe('published');
    expect(pointed('Status', 'Other', { Status: STATUS, Other: without('machine') })).toBe(
      'machine',
    );
    // From no list, which is how the two-step door would go.
    expect(pointed(undefined, 'Other', { Status: STATUS, Other: closed })).toBe('published');
    expect(pointed('Status', 'Other', { Status: STATUS, Other: STATUS })).toBeNull();
    expect(pointed('Status', undefined, { Status: STATUS, Other: closed })).toBeNull();
    // A tagset the change makes is another tagset too (REV-R4-IGT D3).
    const made = (from, to, before, after) =>
      dropsReservedStatus({
        fieldsBefore: { ...fields, state: { ...fields.state, tagset: from } },
        fieldsAfter: { ...fields, state: { ...fields.state, tagset: to } },
        tagsetsBefore: before,
        tagsetsAfter: after,
      });
    expect(made(undefined, 'New', { Status: STATUS }, { Status: STATUS, New: closed })).toBe(
      'published',
    );
    expect(made('Status', 'New', { Status: STATUS }, { Status: STATUS, New: closed })).toBe(
      'published',
    );
    expect(made(undefined, 'New', { Status: STATUS }, { Status: STATUS, New: STATUS })).toBeNull();
  });

  it('leave a list that never listed machine as it is, until it is pointed elsewhere', () => {
    // A Status list from before machine existed: editing it is no removal.
    const old = { values: [{ value: 'draft' }, { value: 'published' }] };
    expect(
      dropsReservedStatus({
        fieldsBefore: fields,
        tagsetsBefore: { Status: old },
        tagsetsAfter: { Status: { values: [...old.values, { value: 'reviewed' }] } },
      }),
    ).toBeNull();
  });
});

describe('statusFieldSeed', () => {
  it('adds the four values to a Status tagset already there, machine first, keeping its own', () => {
    const tagsets = { Status: { mode: 'closed', delimiters: '', values: [{ value: 'checked' }] } };
    const seed = statusFieldSeed({ fieldsConfig: {}, tagsets });
    expect(seed.tagsets.Status.values).toEqual([
      { value: 'machine', description: 'Machine draft' },
      { value: 'checked' },
      { value: 'draft' },
      { value: 'reviewed' },
      { value: 'published' },
    ]);
    expect(seed.tagsets.Status.mode).toBe('closed');
  });

  it('adds the Status field and its list to what a new vocabulary was given', () => {
    const seed = statusFieldSeed({ fieldsConfig: { gloss: { inline: true } }, tagsets: {} });
    expect(seed.fieldsConfig).toEqual({
      gloss: { inline: true },
      [STATUS_FIELD]: { inline: false, tagset: STATUS_TAGSET, role: 'status' },
    });
    expect(seed.tagsets).toEqual({ [STATUS_TAGSET]: statusTagset() });
  });

  it('adds machine first to the tagset a FLEx Status field is held to, keeping its values', () => {
    const fieldsConfig = { Status: { inline: false, tagset: 'Status', role: 'status' } };
    const flex = {
      delimiters: '',
      mode: 'closed',
      values: [{ value: 'Confirmed', description: 'FLEx' }, { value: 'Pending' }],
    };
    const seed = statusFieldSeed({ fieldsConfig, tagsets: { Status: flex, POS: { values: [] } } });
    expect(seed.fieldsConfig).toBe(fieldsConfig);
    expect(seed.tagsets).toEqual({
      Status: {
        ...flex,
        values: [{ value: 'machine', description: 'Machine draft' }, ...flex.values],
      },
      POS: { values: [] },
    });
  });

  it('returns both parts whole even when neither needs adding', () => {
    // The half that needs no change comes back as it was, never as null: a
    // caller writes both, and writing null over `fields` would empty it.
    const fieldsConfig = { Stage: { inline: true, tagset: 'Mine', role: 'status' } };
    const tagsets = { Mine: { mode: 'open', values: [{ value: 'machine' }] } };
    const seed = statusFieldSeed({ fieldsConfig, tagsets });
    expect(seed.fieldsConfig).toBe(fieldsConfig);
    expect(seed.tagsets).toBe(tagsets);
  });

  it('leaves a field that holds the role and no tagset as it is, whatever its name', () => {
    const fieldsConfig = { Stage: { inline: true, role: 'status' }, status: {} };
    const seed = statusFieldSeed({ fieldsConfig, tagsets: {} });
    expect(seed.fieldsConfig).toBe(fieldsConfig);
    expect(seed.tagsets).toEqual({});
  });

  it('leaves a Status field held to a tagset that is not there as it is', () => {
    const fieldsConfig = { Stage: { role: 'status', tagset: 'Gone' } };
    const tagsets = { Other: { values: [] } };
    const seed = statusFieldSeed({ fieldsConfig, tagsets });
    expect(seed.fieldsConfig).toBe(fieldsConfig);
    expect(seed.tagsets).toBe(tagsets);
  });

  // A field of the vocabulary's own keyed status, made before the role
  // existed, becomes the Status field: nothing it stores is written over
  // (REV-J-C-2).
  it('gives a field keyed status the role, keeping all it stores, and its list the values it lacks', () => {
    const fieldsConfig = {
      gloss: { inline: true },
      status: { inline: true, lang: 'en', scope: 'entry', tagset: 'Status' },
    };
    const own = {
      delimiters: '',
      mode: 'suggest',
      ordered: false,
      values: [{ value: 'checked by Ana' }, { value: 'reviewed' }],
    };
    const seed = statusFieldSeed({ fieldsConfig, tagsets: { Status: own } });
    expect(seed.fieldsConfig).toEqual({
      gloss: { inline: true },
      status: { inline: true, lang: 'en', scope: 'entry', tagset: 'Status', role: 'status' },
    });
    expect(seed.tagsets).toEqual({
      Status: {
        ...own,
        values: [
          { value: 'machine', description: 'Machine draft' },
          { value: 'checked by Ana' },
          { value: 'reviewed' },
          { value: 'draft' },
          { value: 'published' },
        ],
      },
    });
  });

  it('gives a field keyed status in any case the role and the Status tagset when it has no list', () => {
    const fieldsConfig = { Status: { inline: true, lang: 'en', scope: 'entry' } };
    const seed = statusFieldSeed({ fieldsConfig, tagsets: { POS: { values: [] } } });
    expect(seed.fieldsConfig).toEqual({
      Status: { inline: true, lang: 'en', scope: 'entry', tagset: 'Status', role: 'status' },
    });
    expect(seed.tagsets).toEqual({ POS: { values: [] }, Status: statusTagset() });
  });

  it('gives a field keyed status held to a tagset that is not there the role and nothing else', () => {
    const fieldsConfig = { status: { inline: false, tagset: 'Gone' } };
    const tagsets = { Other: { values: [] } };
    const seed = statusFieldSeed({ fieldsConfig, tagsets });
    expect(seed.fieldsConfig).toEqual({
      status: { inline: false, tagset: 'Gone', role: 'status' },
    });
    expect(seed.tagsets).toBe(tagsets);
  });

  it('takes a missing config as an empty one', () => {
    const seed = statusFieldSeed({});
    expect(Object.keys(seed.fieldsConfig)).toEqual([STATUS_FIELD]);
    expect(Object.keys(seed.tagsets)).toEqual([STATUS_TAGSET]);
  });
});

// The vocabularies the Status field backfill is tried on (outside the
// repository, docs/backfills/backfill_status_field.py and its test), each
// with the config statusFieldSeed makes of it, which is what the backfill
// must write. With STATUS_SEED_FIXTURE set to a path, this writes them there
// for the backfill's test to read.
describe("the Status field backfill's cases", () => {
  const gloss = { inline: true, role: 'gloss' };
  const cases = [
    {
      name: 'no Status field',
      fields: { gloss, pos: { inline: false, role: 'pos' } },
      tagsets: {},
    },
    {
      name: 'a FLEx Status without machine',
      fields: { gloss, Status: { inline: false, tagset: 'Status', role: 'status' } },
      tagsets: {
        Status: {
          delimiters: '',
          mode: 'closed',
          values: [{ value: 'Confirmed' }, { value: 'Pending' }],
        },
      },
    },
    {
      name: 'already right',
      fields: { gloss, status: { inline: false, tagset: 'Status', role: 'status' } },
      tagsets: { Status: statusTagset() },
    },
    {
      name: 'a status field of its own with a list',
      fields: { gloss, status: { inline: true, lang: 'en', scope: 'entry', tagset: 'Status' } },
      tagsets: {
        Status: { delimiters: '', mode: 'suggest', values: [{ value: 'checked by Ana' }] },
      },
    },
    {
      name: 'a status field of its own with no list',
      fields: { gloss, Status: { inline: true, lang: 'en', scope: 'entry' } },
      tagsets: {},
    },
  ].map((c) => {
    const seed = statusFieldSeed({ fieldsConfig: c.fields, tagsets: c.tagsets });
    return { ...c, after: { fields: seed.fieldsConfig, tagsets: seed.tagsets } };
  });

  it('change all but the third', () => {
    expect(cases.map((c) => c.after.fields === c.fields && c.after.tagsets === c.tagsets)).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
    // A field of its own keyed status keeps what it stores and gains the role.
    expect(cases[3].after.fields.status).toEqual({ ...cases[3].fields.status, role: 'status' });
    expect(cases[4].after.fields.Status).toEqual({
      ...cases[4].fields.Status,
      tagset: 'Status',
      role: 'status',
    });
    expect(Object.keys(cases[4].after.fields)).toEqual(['gloss', 'Status']);
    expect(cases[0].after.tagsets).toEqual({ Status: statusTagset() });
    expect(cases[1].after.tagsets.Status.values[0]).toEqual({
      value: 'machine',
      description: 'Machine draft',
    });
    if (process.env.STATUS_SEED_FIXTURE) {
      writeFileSync(process.env.STATUS_SEED_FIXTURE, JSON.stringify(cases, null, 2));
    }
  });
});

describe('splitEntryLevel', () => {
  const fields = [{ name: 'gloss' }, { name: 'etymology', scope: 'entry' }, { name: 'status' }];
  it("sends the entry's own facts up and leaves the meaning behind", () => {
    const { entry, sense } = splitEntryLevel(
      {
        gloss: 'cat',
        pos: 'N',
        homograph: 2,
        morphType: 'stem',
        lexemeForm: 'kat-',
        flexEntry: 'E1',
        flexSense: 'S1',
        etymology: 'Proto-X',
        status: 'draft',
        examples: [{ text: 'a' }],
        parent: 'p',
        senseOrder: 3,
      },
      fields,
    );
    expect(entry).toEqual({
      homograph: 2,
      morphType: 'stem',
      lexemeForm: 'kat-',
      flexEntry: 'E1',
      etymology: 'Proto-X',
    });
    // The morph type and the lexeme form stay on the sense as well: the
    // interlinear line reads the morph type off the item a token links to.
    expect(sense).toEqual({
      gloss: 'cat',
      pos: 'N',
      morphType: 'stem',
      lexemeForm: 'kat-',
      flexSense: 'S1',
      status: 'draft',
      examples: [{ text: 'a' }],
    });
  });

  it('keeps everything when the vocabulary has no headword-only field', () => {
    const { entry, sense } = splitEntryLevel({ gloss: 'cat', etymology: 'x' }, [{ name: 'gloss' }]);
    expect(entry).toEqual({});
    expect(sense).toEqual({ gloss: 'cat', etymology: 'x' });
  });
});

describe('buildSenseTree', () => {
  it('leaves an entry unnumbered and numbers its senses from 1, subsenses under them', () => {
    const t = buildSenseTree(items());
    expect(t.roots.map((r) => r.id)).toEqual(['kat', 'run']);
    expect(t.childrenOf.get('kat').map((c) => c.id)).toEqual(['kat3', 'kat2']);
    expect(t.numberOf.get('kat')).toBe('');
    expect(t.numberOf.get('kat3')).toBe('1');
    expect(t.numberOf.get('kat2')).toBe('2');
    expect(t.numberOf.get('kat2a')).toBe('2.1');
    expect(t.depthOf.get('kat2a')).toBe(2);
    expect(t.rootOf.get('kat2a')).toBe('kat');
    expect(descendantsOf(t, 'kat').map((c) => c.id)).toEqual(['kat3', 'kat2', 'kat2a']);
  });

  it('resolves a sense listed before its headword to that headword', () => {
    // A raised headword is created after the sense it is raised over, so the
    // sense comes first in creation order.
    const list = [
      item('s', 'lone', { gloss: 'one', parent: 'h', senseOrder: 1 }),
      item('ss', 'lone', { gloss: 'deeper', parent: 's', senseOrder: 1 }),
      item('h', 'lone', {}),
    ];
    const t = buildSenseTree(list);
    expect(t.roots.map((r) => r.id)).toEqual(['h']);
    expect(t.rootOf.get('s')).toBe('h');
    expect(t.rootOf.get('ss')).toBe('h');
    expect(t.depthOf.get('ss')).toBe(2);
    const n = buildItemNumbers(list);
    expect([n.get('h'), n.get('s'), n.get('ss')]).toEqual(['1', '1.1', '1.1.1']);
  });

  it('treats a missing or looping parent as none', () => {
    const t = buildSenseTree([
      item('a', 'a', { parent: 'zzz' }),
      item('b', 'b', { parent: 'c' }),
      item('c', 'c', { parent: 'b' }),
      item('d', 'd', { parent: 'd' }),
    ]);
    expect(t.roots.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(t.numberOf.get('c')).toBe('');
  });

  it('orders unnumbered siblings after numbered ones, by creation', () => {
    const t = buildSenseTree([
      item('p', 'p'),
      item('x', 'x', { parent: 'p' }),
      item('y', 'y', { parent: 'p', senseOrder: 5 }),
      item('z', 'z', { parent: 'p' }),
    ]);
    expect(t.childrenOf.get('p').map((c) => c.id)).toEqual(['y', 'x', 'z']);
    expect(nextSenseOrder(t, 'p')).toBe(6);
    expect(nextSenseOrder(t, 'x')).toBe(1);
  });
});

describe('placing and moving senses', () => {
  it('appends a new sense last and detaches back to an entry', () => {
    const list = items();
    const t = buildSenseTree(list);
    expect(withParentSet(t, list[4], 'kat')).toMatchObject({ parent: 'kat', senseOrder: 3 });
    const freed = withParentSet(t, list[1], null);
    expect(freed).not.toHaveProperty('parent');
    expect(freed).not.toHaveProperty('senseOrder');
    expect(freed.gloss).toBe('lion');
  });

  it('orders homographs by their stored number, and renumbers them on demand', () => {
    const list = [
      item('x1', 'x', { gloss: 'late', homograph: 2 }),
      item('x2', 'x', { gloss: 'early', homograph: 1 }),
      item('x3', 'x', { gloss: 'unnumbered' }),
      item('x1s', 'x', { gloss: 'a sense', parent: 'x1' }),
      item('y', 'y', {}),
    ];
    expect(homographGroup(list, 'x1s').map((r) => r.id)).toEqual(['x2', 'x1', 'x3']);
    expect(homographGroup(list, 'y')).toEqual([]);
    const n = buildItemNumbers(list);
    expect([n.get('x2'), n.get('x1'), n.get('x3'), n.get('x1s'), n.get('y')]).toEqual([
      '1',
      '2',
      '3',
      '2.1',
      '',
    ]);
    // Move the unnumbered one first: everyone whose number changes is written.
    expect(planHomographOrder(homographGroup(list, 'x1'), ['x3', 'x2', 'x1'])).toEqual([
      { id: 'x3', metadata: { gloss: 'unnumbered', homograph: 1 } },
      { id: 'x2', metadata: { gloss: 'early', homograph: 2 } },
      { id: 'x1', metadata: { gloss: 'late', homograph: 3 } },
    ]);
    expect(planHomographOrder(homographGroup(list, 'x1'), ['x2', 'x1', 'x3'])).toEqual([
      { id: 'x3', metadata: { gloss: 'unnumbered', homograph: 3 } },
    ]);
  });

  it('gives every item one dotted number, entries told apart by a first segment', () => {
    const list = [...items(), item('kat9', 'kat', { gloss: 'other kat' })];
    const n = buildItemNumbers(list);
    expect(n.get('kat')).toBe('1');
    expect(n.get('kat9')).toBe('2');
    expect(n.get('kat3')).toBe('1.1');
    expect(n.get('kat2')).toBe('1.2');
    expect(n.get('kat2a')).toBe('1.2.1');
    expect(n.get('run')).toBe('');
    // A lone headword with senses is 1, so its senses read as senses; a lone
    // headword without any has no number.
    const m = buildItemNumbers(items());
    expect(m.get('kat')).toBe('1');
    expect(m.get('kat2a')).toBe('1.2.1');
    expect(m.get('run')).toBe('');
  });

  it('lands a dragged sense before, after, into, or out', () => {
    const t = buildSenseTree(items());
    const by = (patches) => Object.fromEntries(patches.map((p) => [p.id, p.metadata]));
    // kat3 (2), kat2 (3, with kat2a under it)
    expect(by(planSenseDrop(t, 'kat3', { kind: 'after', id: 'kat2' }))).toEqual({
      kat2: { gloss: 'lion', parent: 'kat', senseOrder: 1 },
      kat3: { gloss: 'scratch', parent: 'kat', senseOrder: 2 },
    });
    // Into kat2: last under it, and its unnumbered sense gets a number too.
    expect(by(planSenseDrop(t, 'kat3', { kind: 'into', id: 'kat2' }))).toEqual({
      kat2a: { gloss: 'lioness', parent: 'kat2', senseOrder: 1 },
      kat3: { gloss: 'scratch', parent: 'kat2', senseOrder: 2 },
    });
    expect(by(planSenseDrop(t, 'kat2a', { kind: 'before', id: 'kat3' }))).toEqual({
      kat2a: { gloss: 'lioness', parent: 'kat', senseOrder: 1 },
      kat3: { gloss: 'scratch', parent: 'kat', senseOrder: 2 },
      kat2: { gloss: 'lion', parent: 'kat', senseOrder: 3 },
    });
    expect(planSenseDrop(t, 'kat2', { kind: 'root' })).toEqual([
      { id: 'kat2', metadata: { gloss: 'lion' } },
    ]);
    // Before an entry means first under it; a whole entry can move under another.
    expect(by(planSenseDrop(t, 'run', { kind: 'before', id: 'kat' }))).toMatchObject({
      run: { parent: 'kat', senseOrder: 1 },
      kat3: { senseOrder: 2 },
      kat2: { senseOrder: 3 },
    });
    // Nothing: onto itself, into its own subtree, already an entry, unknown.
    expect(planSenseDrop(t, 'kat2', { kind: 'into', id: 'kat2a' })).toEqual([]);
    expect(planSenseDrop(t, 'kat2', { kind: 'after', id: 'kat2' })).toEqual([]);
    expect(planSenseDrop(t, 'kat', { kind: 'root' })).toEqual([]);
    expect(planSenseDrop(t, 'kat', { kind: 'into', id: 'zzz' })).toEqual([]);
  });

  it('keeps the type a sense took from its headword when it becomes an entry of its own', () => {
    const t = buildSenseTree([
      { id: 's', form: 's', metadata: { morphType: 'suffix' } },
      { id: 'gen', form: 's', metadata: { gloss: 'GEN', parent: 's', senseOrder: 1 } },
      { id: 'pl', form: 's', metadata: { morphType: 'enclitic', parent: 's', senseOrder: 2 } },
    ]);
    const own = { gloss: 'GEN', morphType: 'suffix' };
    expect(planSenseDrop(t, 'gen', { kind: 'root' })).toEqual([{ id: 'gen', metadata: own }]);
    expect(withParentSet(t, t.byId.get('gen'), null)).toEqual(own);
    expect(planSenseDrop(t, 'pl', { kind: 'root' })).toEqual([
      { id: 'pl', metadata: { morphType: 'enclitic' } },
    ]);
  });

  it('lays out a filtered list as a tree without hiding or adding hits', () => {
    const list = items();
    const t = buildSenseTree(list);
    const all = arrangeAsTree(list, t).map((r) => [r.item.id, r.depth]);
    expect(all).toEqual([
      ['kat', 0],
      ['kat3', 1],
      ['kat2', 1],
      ['kat2a', 2],
      ['run', 0],
    ]);
    // A search that matched only the subsense and the variant: the subsense
    // sits under its entry and its sense, both shown as context.
    const some = arrangeAsTree([list[3], list[4]], t).map((r) => [r.item.id, r.depth, !!r.context]);
    expect(some).toEqual([
      ['kat', 0, true],
      ['kat2', 1, true],
      ['kat2a', 2, false],
      ['run', 0, false],
    ]);
  });
});

describe('references', () => {
  it('reads and writes single and many reference fields', () => {
    const [, variantOf, seeAlso] = [fields[0], fields[2], fields[3]];
    const run = items()[4];
    expect(refIds(run, variantOf)).toEqual(['kat']);
    expect(refIds(run, seeAlso)).toEqual(['kat', 'kat2']);
    expect(withRefIds(run.metadata, seeAlso, ['kat2', 'kat2'])).toMatchObject({
      seeAlso: ['kat2'],
    });
    expect(withRefIds(run.metadata, variantOf, [])).not.toHaveProperty('variantOf');
  });

  it('lists what refers to an entry, senses included', () => {
    const refs = referencesTo(items(), fields, 'kat').map((r) => [
      r.item.id,
      r.field?.name ?? null,
    ]);
    expect(refs).toEqual([
      ['kat2', null],
      ['kat3', null],
      ['run', 'variantOf'],
      ['run', 'seeAlso'],
    ]);
  });

  it('shows entry-scope fields on an entry only', () => {
    const list = items();
    const names = (it) => fieldsForItem(fields, it).map((f) => f.name);
    // A sense that already carries a headword-only value shows it: nothing an
    // entry holds is ever out of reach.
    expect(names(item('x', 'x', { parent: 'kat', etymology: 'old' }))).toContain('etymology');
    expect(names(item('y', 'y', { parent: 'kat', etymology: '' }))).not.toContain('etymology');
    expect(names(list[0])).toContain('etymology');
    expect(names(list[1])).not.toContain('etymology');
  });
});

describe('validateVocabRefs', () => {
  it('finds nothing wrong with a sound vocabulary', () => {
    expect(validateVocabRefs(items(), fields)).toEqual({ patches: [], findings: [] });
  });

  it('clears dangling parents and references, cuts cycles, drops junk', () => {
    const list = [
      item('a', 'a', { parent: 'gone', senseOrder: 1, gloss: 'x' }),
      item('b', 'b', { parent: 'c' }),
      item('c', 'c', { parent: 'b' }),
      item('d', 'd', { variantOf: 'gone', seeAlso: ['a', 'gone', 'd'] }),
      item('e', 'e', { seeAlso: 'a' }),
      item('f', 'f', { senseOrder: 3 }),
    ];
    const { patches, findings } = validateVocabRefs(list, fields);
    const byId = Object.fromEntries(patches.map((p) => [p.id, p.metadata]));
    expect(byId.a).toEqual({ gloss: 'x' });
    expect(byId.b).toEqual({});
    expect(byId.c).toEqual({});
    expect(byId.d).toEqual({ seeAlso: ['a'] });
    // A bare id where the field takes many: the reference is kept, rewritten
    // in the field's shape, and nobody is told about it.
    expect(byId.e).toEqual({ seeAlso: ['a'] });
    expect(byId.f).toEqual({});
    expect(findings.map((f) => f.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('reshapes a reference a field type change left in the other shape', () => {
    const one = fields.map((f) => (f.name === 'seeAlso' ? { ...f, many: false } : f));
    const many = fields.map((f) => (f.name === 'variantOf' ? { ...f, many: true } : f));
    const list = [
      item('a', 'a', {}),
      item('b', 'b', {}),
      // Entries narrowed to Entry: the first survives, the rest go.
      item('narrow', 'narrow', { seeAlso: ['a', 'b'] }),
      // Entry widened to Entries: the id is wrapped, nothing is lost.
      item('widen', 'widen', { variantOf: 'a' }),
    ];
    const narrowed = validateVocabRefs(list, one);
    expect(Object.fromEntries(narrowed.patches.map((p) => [p.id, p.metadata])).narrow).toEqual({
      seeAlso: 'a',
    });
    expect(narrowed.findings).toEqual([]);
    const widened = validateVocabRefs(list, many);
    expect(Object.fromEntries(widened.patches.map((p) => [p.id, p.metadata])).widen).toEqual({
      variantOf: ['a'],
    });
    expect(widened.findings).toEqual([]);
  });
});

describe('delete and merge', () => {
  it('frees the senses of a deleted entry and drops references to it', () => {
    const patches = planDeleteRefs(items(), fields, ['kat']);
    expect(patches).toEqual([
      { id: 'kat2', metadata: { gloss: 'lion' } },
      { id: 'kat3', metadata: { gloss: 'scratch' } },
      { id: 'run', metadata: { gloss: 'run', seeAlso: ['kat2'] } },
    ]);
  });

  // Q1: a delete must not strip a morph type. A sense with none of its own
  // goes by its headword's, so freed by the headword's delete it takes that
  // type, or it and the morphemes linked to it would go by none.
  it("gives a freed sense its deleted headword's type when it has none of its own", () => {
    const list = [
      item('top', 'ler', { morphType: 'suffix' }),
      item('h', 'ler', { parent: 'top', senseOrder: 1 }),
      item('s1', 'ler', { parent: 'h', senseOrder: 1, gloss: 'PL' }),
      item('s2', 'ler', { parent: 'h', senseOrder: 2, morphType: 'enclitic' }),
      item('s3', 'ler', { parent: 's1', senseOrder: 1 }),
    ];
    const byId = Object.fromEntries(
      planDeleteRefs(list, fields, ['h']).map((p) => [p.id, p.metadata]),
    );
    expect(byId.s1).toEqual({ gloss: 'PL', morphType: 'suffix' });
    expect(byId.s2).toEqual({ morphType: 'enclitic' });
    expect(byId.s3).toBeUndefined();
  });

  it('repoints references and senses at the survivor of a merge', () => {
    const list = [...items(), item('kat4', 'kat', { gloss: 'tomcat' })];
    const patches = planMergeRefs(list, fields, 'kat4', ['kat']);
    const byId = Object.fromEntries(patches.map((p) => [p.id, p.metadata]));
    // In the loser's own sense order: kat3 is its sense 1, kat2 its sense 2.
    expect(byId.kat3).toMatchObject({ parent: 'kat4', senseOrder: 1 });
    expect(byId.kat2).toMatchObject({ parent: 'kat4', senseOrder: 2 });
    expect(byId.run).toEqual({ gloss: 'run', variantOf: 'kat4', seeAlso: ['kat4', 'kat2'] });
    expect(byId.kat2a).toBeUndefined();
  });

  it('lifts a survivor out from under a losing parent', () => {
    const patches = planMergeRefs(items(), fields, 'kat2a', ['kat2']);
    const byId = Object.fromEntries(patches.map((p) => [p.id, p.metadata]));
    expect(byId.kat2a).toMatchObject({ parent: 'kat', senseOrder: 3 });
    expect(byId.run.seeAlso).toEqual(['kat', 'kat2a']);
  });

  // Only the API or another app can write a parent that points at its own
  // entry; the walk up past losing ancestors used to follow it forever.
  it('terminates when a losing ancestor points at itself', () => {
    const list = [item('a', 'a', { parent: 'a' }), item('b', 'b', { parent: 'a' })];
    const patches = planMergeRefs(list, fields, 'b', ['a']);
    expect(Object.fromEntries(patches.map((p) => [p.id, p.metadata])).b).toEqual({});
  });

  // A headword merged into a sense two levels down: the sense between them
  // becomes the survivor's, so the survivor must not keep it as a parent, or
  // the two would point at each other and the next load would flatten both.
  it('lifts a survivor above the topmost losing ancestor, never under its own new sense', () => {
    const list = [
      item('L', 'a', { gloss: 'head' }),
      item('A', 'a', { parent: 'L', senseOrder: 1 }),
      item('S', 'a', { parent: 'A', senseOrder: 1 }),
    ];
    const patches = planMergeRefs(list, fields, 'S', ['L']);
    const byId = Object.fromEntries(patches.map((p) => [p.id, p.metadata]));
    expect(byId.S).toEqual({});
    expect(byId.A).toEqual({ parent: 'S', senseOrder: 1 });
    const after = list.filter((x) => x.id !== 'L').map((x) => ({ ...x, metadata: byId[x.id] }));
    expect(validateVocabRefs(after, fields).patches).toEqual([]);
  });

  it("appends a loser's senses in their own order, not in creation order", () => {
    const list = [
      item('s', 's', { gloss: 'survivor' }),
      item('l', 'l', { gloss: 'loser' }),
      item('c3', 'l', { parent: 'l', senseOrder: 3 }),
      item('c1', 'l', { parent: 'l', senseOrder: 1 }),
      item('c2', 'l', { parent: 'l', senseOrder: 2 }),
    ];
    const byId = Object.fromEntries(
      planMergeRefs(list, fields, 's', ['l']).map((p) => [p.id, p.metadata]),
    );
    expect([byId.c1.senseOrder, byId.c2.senseOrder, byId.c3.senseOrder]).toEqual([1, 2, 3]);
  });

  // Luke 2026-11-01 (REV-FX-AGENT-IGT-3): an untyped survivor takes the type
  // its typed losers go by, so the morphemes the merge moves keep it. Losers
  // that differ, or a typed survivor and a loser that differ, write nothing
  // new, and the merge says the losers' morphemes go by the survivor's type.
  it('gives an untyped survivor the type its losers go by', () => {
    const list = [
      item('s', 'di'),
      item('l', 'di', { morphType: 'suffix' }),
      item('ls', 'di', { parent: 'l', senseOrder: 1 }),
    ];
    const byId = Object.fromEntries(
      planMergeRefs(list, fields, 's', ['l', 'ls']).map((p) => [p.id, p.metadata]),
    );
    expect(byId.s).toEqual({ morphType: 'suffix' });
    expect(mergeMorphType(list, 's', ['l', 'ls'])).toEqual({ take: 'suffix', differs: false });
  });

  it('writes no type when the types differ, and says so', () => {
    const twoTypes = [
      item('s', 'di'),
      item('a', 'di', { morphType: 'suffix' }),
      item('b', 'di', { morphType: 'prefix' }),
    ];
    expect(planMergeRefs(twoTypes, fields, 's', ['a', 'b'])).toEqual([]);
    expect(mergeMorphType(twoTypes, 's', ['a', 'b'])).toEqual({ take: null, differs: true });
    const typedSurvivor = [item('s', 'di', { morphType: 'stem' }), twoTypes[1]];
    expect(planMergeRefs(typedSurvivor, fields, 's', ['a'])).toEqual([]);
    expect(mergeMorphType(typedSurvivor, 's', ['a'])).toEqual({ take: null, differs: true });
    expect(
      mergeMorphType([item('s', 'di', { morphType: 'suffix' }), twoTypes[1]], 's', ['a']),
    ).toEqual({ take: null, differs: false });
  });

  // Parent call 2026-11-01: a merged multi-word expression's type is never
  // taken. Its links are on words, and the survivor's own morpheme links must
  // not start going by "phrase".
  it('never gives the survivor a phrase type, and says nothing of one', () => {
    for (const t of ['phrase', 'discontiguous phrase']) {
      const list = [item('s', 'gam'), item('p', 'ali gam', { morphType: t })];
      expect(planMergeRefs(list, fields, 's', ['p'])).toEqual([]);
      expect(mergeMorphType(list, 's', ['p'])).toEqual({ take: null, differs: false });
    }
    const mixed = [
      item('s', 'di'),
      item('p', 'ali di', { morphType: 'phrase' }),
      item('l', 'di', { morphType: 'suffix' }),
    ];
    expect(mergeMorphType(mixed, 's', ['p', 'l'])).toEqual({ take: 'suffix', differs: false });
  });

  // A sense survivor lifted out from under a typed losing headword goes by
  // what it ends under, not by the headword the merge deletes.
  it('reads the survivor as it stands after the lift', () => {
    const list = [
      item('l', 'di', { morphType: 'suffix' }),
      item('s', 'di', { parent: 'l', senseOrder: 1 }),
    ];
    const byId = Object.fromEntries(
      planMergeRefs(list, fields, 's', ['l']).map((p) => [p.id, p.metadata]),
    );
    expect(byId.s).toEqual({ morphType: 'suffix' });
  });

  // Ruling Q2: the losers' promoted examples are added to the survivor's,
  // each once.
  it("adds the losers' promoted examples to the survivor's, each once", () => {
    const ex = (token) => ({ document: 'd', token });
    const list = [
      item('s', 's', { examples: [{ text: 'old' }, ex('t1')] }),
      item('l1', 'l', { examples: [ex('t2'), ex('t1')] }),
      item('l2', 'l', { examples: [ex('t3'), ex('t2')] }),
    ];
    const byId = Object.fromEntries(
      planMergeRefs(list, fields, 's', ['l1', 'l2']).map((p) => [p.id, p.metadata]),
    );
    expect(byId.s.examples).toEqual([{ text: 'old' }, ex('t1'), ex('t2'), ex('t3')]);
    expect(planMergeRefs([item('s', 's'), item('l', 'l')], fields, 's', ['l'])).toEqual([]);
  });

  it("ends the survivor's examples with the losers' text ones, less a text it has", () => {
    const ex = (token) => ({ document: 'd', token });
    const list = [
      item('s', 's', {
        gloss: 'g',
        examples: [{ text: 'k\u00e1i ni', translation: 'mine' }, ex('t1')],
      }),
      item('l1', 'l', {
        examples: [
          { text: 'kai ta', translation: 'you eat' },
          ex('t2'),
          { text: ' ka\u0301i ni ', translation: 'theirs' },
          { text: 'kai lo' },
        ],
      }),
      item('l2', 'l', { examples: [{ text: 'kai ta' }, { text: 'kai mi' }] }),
    ];
    const merged = (items, losers) => planMergeRefs(items, fields, 's', losers);
    expect(merged(list, ['l1', 'l2'])).toEqual([
      {
        id: 's',
        metadata: {
          gloss: 'g',
          examples: [
            { text: 'k\u00e1i ni', translation: 'mine' },
            ex('t1'),
            ex('t2'),
            { text: 'kai ta', translation: 'you eat' },
            { text: 'kai lo' },
            { text: 'kai mi' },
          ],
        },
      },
    ]);
    // A survivor with none of its own takes them, and one that has them all is left as it is.
    expect(merged([item('s', 's'), list[2]], ['l2'])).toEqual([
      { id: 's', metadata: { examples: [{ text: 'kai ta' }, { text: 'kai mi' }] } },
    ]);
    expect(merged([list[1], item('s', 's', list[1].metadata)], ['l1'])).toEqual([]);
  });
});

describe('morphTypeOf', () => {
  it("reads the item's own type, else the nearest ancestor's", () => {
    const list = [
      item('h', 'ler', { morphType: 'suffix' }),
      item('s', 'ler', { parent: 'h' }),
      item('ss', 'ler', { parent: 's', morphType: 'enclitic' }),
      item('sss', 'ler', { parent: 'ss' }),
      item('lone', 'x'),
    ];
    const tree = buildSenseTree(list);
    expect(morphTypeOf(tree, 'h')).toBe('suffix');
    expect(morphTypeOf(tree, 's')).toBe('suffix');
    expect(morphTypeOf(tree, 'ss')).toBe('enclitic');
    expect(morphTypeOf(tree, 'sss')).toBe('enclitic');
    expect(morphTypeOf(tree, 'lone')).toBeNull();
    expect(morphTypeOf(tree, 'missing')).toBeNull();
  });
});

describe('examples', () => {
  it('adds a reference once and removes by position, keeping imported text', () => {
    const meta = { examples: [{ text: 'imported', translation: 'x' }] };
    const added = withExampleAdded(meta, { document: 'd', token: 't' });
    expect(allExamples({ metadata: added })).toHaveLength(2);
    expect(exampleRefs({ metadata: added })).toEqual([{ document: 'd', token: 't' }]);
    expect(withExampleAdded(added, { document: 'd', token: 't' })).toBe(added);
    expect(withExampleRemoved(added, 0)).toEqual({ examples: [{ document: 'd', token: 't' }] });
    expect(withExampleRemoved(withExampleRemoved(added, 0), 0)).toEqual({});
  });
});

describe('groupRankedByHeadword', () => {
  it('shows each headword once, at its best member, with its ranked senses under it', () => {
    const list = [...items(), item('kat9', 'kat', { gloss: 'other kat' })];
    // Ranked as the popover would: the sense first (precedent), then others.
    const ranked = [
      { ...list[1], _tier: 0 }, // kat2 (sense of kat)
      { ...list[5], _tier: 1 }, // kat9
      { ...list[0], _tier: 2 }, // kat
      { ...list[3], _tier: 3 }, // kat2a (sense of kat2)
      { ...list[4], _tier: 3 }, // run
    ];
    const rows = groupRankedByHeadword(ranked, list).map((r) => [r.item.id, r.depth, !!r.context]);
    expect(rows).toEqual([
      ['kat', 0, false],
      ['kat2', 1, false],
      ['kat2a', 2, false],
      ['kat9', 0, false],
      ['run', 0, false],
    ]);
    // The rank annotations ride along on the ranked rows.
    expect(groupRankedByHeadword(ranked, list)[1].item._tier).toBe(0);
  });

  it('shows an unranked headword as context above a ranked sense', () => {
    const list = items();
    const ranked = [{ ...list[3], _tier: 0 }]; // only kat2a matched
    expect(
      groupRankedByHeadword(ranked, list).map((r) => [r.item.id, r.depth, !!r.context]),
    ).toEqual([
      ['kat', 0, true],
      ['kat2', 1, true],
      ['kat2a', 2, false],
    ]);
  });
});
