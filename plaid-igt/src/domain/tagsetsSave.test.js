import { describe, it, expect } from 'vitest';
import {
  TAGSETS_CHANGED,
  lexiconFieldsAfterTagsetsSave,
  queueLexiconFieldsSave,
  queueLexiconTagsetsSave,
  queueStated,
  queueTagsetsSave,
  tagsetsChangedError,
  tagsetsSaveFields,
  tagsetsSaveLabel,
} from './tagsetsSave.js';
import { buildRawDoc } from './test-helpers.js';

// Luke's ruling on REV6-WIRE-1 (2026-10-16): a settings save states the
// tagsets it read, and one that renames or deletes a tagset states every
// field reference it leaves, so a change made elsewhere meanwhile refuses it
// ("Tagsets changed elsewhere. Reload and redo your change.").

const LEIPZIG = { delimiters: '.', mode: 'closed', values: [{ value: 'PL' }] };

const projectWith = () => {
  const p = buildRawDoc();
  const fields = p.textLayers[0].tokenLayers.flatMap((t) => t.spanLayers || []);
  fields[0].config = { igt: { ...fields[0].config?.igt, tagset: 'Leipzig' } };
  p.config = { igt: { tagsets: { Leipzig: LEIPZIG, POS: { ...LEIPZIG, mode: 'suggest' } } } };
  return p;
};

const recorder = () => {
  const calls = [];
  const bundle = (res) =>
    new Proxy(
      {},
      {
        get:
          (_, m) =>
          (...args) =>
            calls.push([res, m, ...args]),
      },
    );
  return {
    calls,
    b: {
      projects: bundle('projects'),
      spanLayers: bundle('spanLayers'),
      vocabLayers: bundle('vocabLayers'),
    },
  };
};

describe('a Tagsets save states what it leaves', () => {
  it('states every other field and the metadata fields when it deletes a tagset, and frees its own (H6-3)', () => {
    const live = projectWith();
    const next = { POS: live.config.igt.tagsets.POS };
    const { fields, after } = tagsetsSaveFields(live, next, null);
    const { calls, b } = recorder();
    queueTagsetsSave(b, 'p', live, next, { expected: live.config.igt.tagsets, fields, after });
    const refs = calls.filter(([res, , , , key]) => res === 'spanLayers' && key === 'tagset');
    expect(refs.length).toBe(fields.length);
    const leipzig = fields.find((f) => f.configBefore?.igt?.tagset === 'Leipzig');
    for (const r of refs) {
      expect(r).toEqual(
        r[2] === leipzig.id
          ? [
              'spanLayers',
              'deleteConfig',
              r[2],
              'igt',
              'tagset',
              undefined,
              { expected: 'Leipzig' },
            ]
          : ['spanLayers', 'deleteConfig', r[2], 'igt', 'tagset', undefined, { expected: null }],
      );
    }
    expect(calls).toContainEqual([
      'projects',
      'deleteConfig',
      'p',
      'igt',
      'documentMetadata',
      undefined,
      { expected: null },
    ]);
  });

  it("frees a deleted tagset's fields, so a new tagset of that name governs none (H6-3)", () => {
    const live = projectWith();
    live.config.igt.documentMetadata = [
      { name: 'Genre', tagset: 'Leipzig', inList: true },
      { name: 'Speaker', tagset: 'POS' },
    ];
    const next = { POS: live.config.igt.tagsets.POS };
    const { fields, after } = tagsetsSaveFields(live, next, null);
    expect(fields.filter((f) => f.config?.igt?.tagset === 'Leipzig')).toEqual([]);
    const { calls, b } = recorder();
    queueTagsetsSave(b, 'p', live, next, { expected: live.config.igt.tagsets, fields, after });
    expect(calls).toContainEqual([
      'projects',
      'setConfig',
      'p',
      'igt',
      'documentMetadata',
      [
        { name: 'Genre', inList: true },
        { name: 'Speaker', tagset: 'POS' },
      ],
      undefined,
      { expected: live.config.igt.documentMetadata },
    ]);
  });

  it('states nothing more when it only changes a tagset', () => {
    const live = projectWith();
    const next = { ...live.config.igt.tagsets, POS: { ...LEIPZIG, mode: 'mixed' } };
    const { fields, after } = tagsetsSaveFields(live, next, null);
    const { calls, b } = recorder();
    queueTagsetsSave(b, 'p', live, next, { expected: live.config.igt.tagsets, fields, after });
    expect(calls.filter(([, , , , key]) => key === 'tagset' || key === 'documentMetadata')).toEqual(
      [],
    );
  });

  it('a stated cell writes its value expecting it, an absent one a delete expecting null', () => {
    const { calls, b } = recorder();
    queueStated(b.projects, 'p', 'tagsets', { A: LEIPZIG });
    queueStated(b.projects, 'p', 'tagsets', undefined);
    expect(calls).toEqual([
      [
        'projects',
        'setConfig',
        'p',
        'igt',
        'tagsets',
        { A: LEIPZIG },
        undefined,
        { expected: { A: LEIPZIG } },
      ],
      ['projects', 'deleteConfig', 'p', 'igt', 'tagsets', undefined, { expected: null }],
    ]);
  });

  it('a cell holding JSON null is stated as null, never deleted (REV7-WIRE-7)', () => {
    const { calls, b } = recorder();
    queueStated(b.spanLayers, 's', 'tagset', null);
    expect(calls).toEqual([
      ['spanLayers', 'setConfig', 's', 'igt', 'tagset', null, undefined, { expected: null }],
    ]);
  });
});

describe('a refused save says the tagsets changed only when they did', () => {
  const conflict = Object.assign(new Error('HTTP 409'), { status: 409 });
  it('reads them again on a 409', async () => {
    const said = await tagsetsChangedError(conflict, { A: 1 }, async () => ({ A: 2 }));
    expect(said.message).toBe(TAGSETS_CHANGED);
    expect(said.tagsetsChanged).toBe(true);
    expect(await tagsetsChangedError(conflict, { A: 1 }, async () => ({ A: 1 }))).toBe(conflict);
  });
  it('leaves any other refusal as it is', async () => {
    const other = Object.assign(new Error('HTTP 422'), { status: 422 });
    expect(await tagsetsChangedError(other, { A: 1 }, async () => ({ A: 2 }))).toBe(other);
  });
});

// REV7-WIRE-1: the lexicon screen's saves state the tagsets they read, as the
// project's screens do, and its rename is one batch with its repoint.
describe("a lexicon's settings saves", () => {
  const LX = { LX: { mode: 'closed', delimiters: '', values: [{ value: 'n' }] } };
  const FIELDS = { morphType: { inline: true } };

  it('a fields save that sets a tagset states the tagsets read', () => {
    const { calls, b } = recorder();
    const fields = { morphType: { inline: true, tagset: 'LX' } };
    queueLexiconFieldsSave(b, 'v', fields, {
      fieldsRead: FIELDS,
      statesTagsets: true,
      tagsetsRead: LX,
    });
    expect(calls).toEqual([
      ['vocabLayers', 'setConfig', 'v', 'igt', 'tagsets', LX, undefined, { expected: LX }],
      ['vocabLayers', 'setConfig', 'v', 'igt', 'fields', fields, undefined, { expected: FIELDS }],
    ]);
  });

  it('a fields save that sets no tagset states nothing more', () => {
    const { calls, b } = recorder();
    queueLexiconFieldsSave(b, 'v', FIELDS, { fieldsRead: FIELDS, tagsetsRead: LX });
    expect(calls.map((c) => c[4])).toEqual(['fields']);
  });

  it('a rename writes the tagsets and the repointed fields together', () => {
    const { calls, b } = recorder();
    const fields = { morphType: { inline: true, tagset: 'LY' } };
    const read = { morphType: { inline: true, tagset: 'LX' } };
    queueLexiconTagsetsSave(b, 'v', { LY: LX.LX }, { tagsetsRead: LX, fields, fieldsRead: read });
    expect(calls).toEqual([
      [
        'vocabLayers',
        'setConfig',
        'v',
        'igt',
        'tagsets',
        { LY: LX.LX },
        undefined,
        { expected: LX },
      ],
      ['vocabLayers', 'setConfig', 'v', 'igt', 'fields', fields, undefined, { expected: read }],
    ]);
  });

  it('a delete that repoints nothing states the fields as read', () => {
    const { calls, b } = recorder();
    queueLexiconTagsetsSave(b, 'v', {}, { tagsetsRead: LX, fields: null, fieldsRead: FIELDS });
    expect(calls[1]).toEqual([
      'vocabLayers',
      'setConfig',
      'v',
      'igt',
      'fields',
      FIELDS,
      undefined,
      { expected: FIELDS },
    ]);
  });

  it('a save that removes no name writes only the tagsets', () => {
    const { calls, b } = recorder();
    const next = { LX: { ...LX.LX, mode: 'suggest' } };
    queueLexiconTagsetsSave(b, 'v', next, { tagsetsRead: LX, fields: null, fieldsRead: FIELDS });
    expect(calls.map((c) => c[4])).toEqual(['tagsets']);
  });
});

describe("a lexicon's Tagsets save carries its fields along", () => {
  const before = { POS: LEIPZIG, Gloss: LEIPZIG };
  const fields = [
    { name: 'pos', tagset: 'POS' },
    { name: 'gloss', tagset: 'Gloss' },
    { name: 'note', tagset: '' },
  ];

  it('a delete frees the fields that named the tagset (H6-3)', () => {
    expect(lexiconFieldsAfterTagsetsSave(fields, before, { Gloss: LEIPZIG }, null)).toEqual([
      { name: 'pos', tagset: null },
      { name: 'gloss', tagset: 'Gloss' },
      { name: 'note', tagset: '' },
    ]);
  });

  it('a rename repoints them', () => {
    expect(
      lexiconFieldsAfterTagsetsSave(
        fields,
        before,
        { Tags: LEIPZIG, Gloss: LEIPZIG },
        {
          from: 'POS',
          to: 'Tags',
        },
      ),
    ).toEqual([
      { name: 'pos', tagset: 'Tags' },
      { name: 'gloss', tagset: 'Gloss' },
      { name: 'note', tagset: '' },
    ]);
  });

  it('a save that touches no field changes none', () => {
    expect(lexiconFieldsAfterTagsetsSave(fields, before, { ...before, X: LEIPZIG }, null)).toBe(
      null,
    );
  });
});

// T3 M5: Activity read "Set editor config igt/tagsets" for each of these.
describe('what a tagsets save is called in Activity', () => {
  const before = { Leipzig: LEIPZIG, POS: { ...LEIPZIG, mode: 'suggest' } };

  it('names the tagset and what is done to it', () => {
    const { POS, ...withoutPos } = before;
    const longer = { ...LEIPZIG, values: [...LEIPZIG.values, { value: 'SG' }] };
    expect(tagsetsSaveLabel(withoutPos, before)).toBe('Create tagset “POS”');
    expect(tagsetsSaveLabel(before, withoutPos)).toBe('Delete tagset “POS”');
    expect(tagsetsSaveLabel(before, { ...before, Leipzig: longer })).toBe(
      'Change tagset “Leipzig”',
    );
    expect(
      tagsetsSaveLabel(before, { ...withoutPos, Tags: POS }, { from: 'POS', to: 'Tags' }),
    ).toBe('Rename tagset “POS” to “Tags”');
  });
});
