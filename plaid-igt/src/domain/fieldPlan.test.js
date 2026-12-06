import { describe, it, expect } from 'vitest';
import { isFieldPlan, writeFieldPlan } from './fieldPlan.js';
import { buildRawDoc } from './test-helpers.js';

// A project as `projects.get` gives it: the raw doc's layers (Word POS,
// Morpheme Gloss, Sentence Translation), each holding IGT's rules, and a
// lexicon with a gloss field the new Gloss field pairs with.
const project = () => {
  const p = buildRawDoc();
  for (const tk of p.textLayers[0].tokenLayers) {
    for (const sl of tk.spanLayers) sl.constraints ??= { igt: [{ type: 'single-span' }] };
  }
  p.config = { igt: { tagsets: {} } };
  p.vocabs = [{ id: 'v-1', name: 'Lex', config: { igt: { fields: { gloss: { inline: true } } } } }];
  return p;
};

const LEXICON = {
  id: 'v-1',
  name: 'Lex',
  config: { igt: { fields: { gloss: { inline: true } } } },
};

const fakeClient = (p, vocab = LEXICON, refuse = null) => {
  const calls = [];
  const ops = [];
  const rec = (res) =>
    new Proxy(
      {},
      {
        get:
          (_, method) =>
          (...args) =>
            calls.push([res, method, ...args]),
      },
    );
  return {
    calls,
    ops,
    batches: 0,
    projects: { get: async () => structuredClone(p) },
    vocabLayers: { get: async () => structuredClone(vocab) },
    query: async () => ({ results: [] }),
    async withOperation(message, fn, options) {
      ops.push({ message, ...options });
      return fn();
    },
    async batched(fn) {
      this.batches += 1;
      fn({
        projects: rec('projects'),
        spanLayers: rec('spanLayers'),
        tokenLayers: rec('tokenLayers'),
        vocabLayers: rec('vocabLayers'),
      });
      if (refuse) throw refuse;
    },
  };
};

const field = (scope, name, owner = 'project') => ({ kind: 'create_field', owner, scope, name });

const creates = (c) => c.calls.filter(([r, m]) => r === 'spanLayers' && m === 'create');

// The project with morphemes turned off: no Morpheme field, and the switch
// stored off on the morpheme layer.
const morphemesOff = () => {
  const p = buildRawDoc({ morphFields: [] });
  const morphemes = p.textLayers[0].tokenLayers.find((tk) => tk.id === 'morphL');
  morphemes.config = {
    ...morphemes.config,
    igt: { ...morphemes.config?.igt, showInAnalyze: false },
  };
  p.config = { igt: { tagsets: {} } };
  p.vocabs = [];
  return p;
};

describe('a plan of new fields, written with the approver’s session', () => {
  it('is a plan of new fields only', () => {
    expect(isFieldPlan({ ops: [field('Word', 'Note')] })).toBe(true);
    expect(isFieldPlan({ ops: [field('Word', 'Note'), { kind: 'set_tagset' }] })).toBe(false);
    expect(isFieldPlan({ ops: [] })).toBe(false);
  });

  it('makes a word field as the Fields settings do, in one batch under the plan’s operation', async () => {
    const c = fakeClient(project());
    const operation = {
      message: 'Assistant: 1 new field',
      kind: 'assistant-plan',
      ref: 'conv:c/plan:p',
    };
    expect(await writeFieldPlan(c, 'proj-1', { ops: [field('Word', 'Gloss')] }, operation)).toBe(
      true,
    );
    expect(c.batches).toBe(1);
    expect(c.ops).toEqual([operation]);
    const create = c.calls.find(([r, m]) => r === 'spanLayers' && m === 'create');
    expect(create.slice(2, 4)).toEqual(['wordL', 'Gloss']);
    const id = create[5].id;
    const set = (key) =>
      c.calls.find(
        ([r, m, lid, , k]) => r === 'spanLayers' && m === 'setConfig' && lid === id && k === key,
      );
    expect(set('scope')[5]).toBe('Word');
    // The Lexicon field its name proposes, as the settings screen gives it.
    expect(set('lexiconField')[5]).toBe('gloss');
    // Its rules are declared in the same batch.
    expect(
      c.calls.some(([r, m, lid]) => r === 'spanLayers' && m === 'setConstraints' && lid === id),
    ).toBe(true);
    // No stored field is touched.
    expect(c.calls.filter(([r, m]) => r === 'spanLayers' && m === 'delete')).toEqual([]);
  });

  it('gives a sentence field the role its name proposes', async () => {
    const c = fakeClient(project());
    await writeFieldPlan(c, 'proj-1', { ops: [field('Sentence', 'Literal Translation')] });
    const create = c.calls.find(([r, m]) => r === 'spanLayers' && m === 'create');
    expect(create[2]).toBe('sentL');
    const role = c.calls.find(
      ([r, m, lid, , k]) =>
        r === 'spanLayers' && m === 'setConfig' && lid === create[5].id && k === 'sentenceRole',
    );
    expect(role[5]).toBe('literalTranslation');
  });

  it('writes nothing when every field exists, so a resend is safe', async () => {
    const c = fakeClient(project());
    expect(await writeFieldPlan(c, 'proj-1', { ops: [field('Word', 'POS')] })).toBe(false);
    expect(c.batches).toBe(0);
  });

  it('refuses, writing nothing, a name a field of the scope has in another case', async () => {
    const c = fakeClient(project());
    await expect(writeFieldPlan(c, 'proj-1', { ops: [field('Word', 'pos')] })).rejects.toThrow(
      'A Word field with this name already exists. Nothing was written.',
    );
    expect(c.batches).toBe(0);
  });

  it('adds a lexicon’s entry field over the fields it read', async () => {
    const c = fakeClient(project());
    expect(await writeFieldPlan(c, 'proj-1', { ops: [field(null, 'Etymology', 'v-1')] })).toBe(
      true,
    );
    const [write] = c.calls.filter(([r, m]) => r === 'vocabLayers' && m === 'setConfig');
    expect(write.slice(2, 5)).toEqual(['v-1', 'igt', 'fields']);
    expect(Object.keys(write[5])).toEqual(['morphType', 'gloss', 'Etymology']);
    expect(write[5].Etymology).toEqual({ inline: false });
    expect(write[7]).toEqual({ expected: { gloss: { inline: true } } });
  });

  it('refuses, writing nothing, a reserved entry field name', async () => {
    const c = fakeClient(project());
    await expect(
      writeFieldPlan(c, 'proj-1', { ops: [field(null, 'Examples', 'v-1')] }),
    ).rejects.toThrow('Field name "Examples" is reserved and cannot be used. Nothing was written.');
    expect(c.batches).toBe(0);
  });

  it('makes a Morpheme field while morphemes are on', async () => {
    const c = fakeClient(project());
    expect(await writeFieldPlan(c, 'proj-1', { ops: [field('Morpheme', 'Note')] })).toBe(true);
    expect(creates(c).map((call) => call.slice(2, 4))).toEqual([['morphL', 'Note']]);
  });

  it('refuses, writing nothing, a Morpheme field once morphemes are off', async () => {
    // A plan staged while they were on and approved after they were turned
    // off: the field would turn them back on (REV-FIELDS-3).
    const c = fakeClient(morphemesOff());
    await expect(writeFieldPlan(c, 'proj-1', { ops: [field('Morpheme', 'Note')] })).rejects.toThrow(
      'Morphemes are turned off in this project, so a Morpheme field is not created. Nothing was written.',
    );
    expect(c.batches).toBe(0);
    // A Word field is made there as anywhere.
    expect(await writeFieldPlan(c, 'proj-1', { ops: [field('Word', 'Note')] })).toBe(true);
  });

  it('writes each name as the plan holds it, trimmed once by the service', async () => {
    const c = fakeClient(project());
    await writeFieldPlan(c, 'proj-1', { ops: [field('Word', ' Note')] });
    expect(creates(c)[0][3]).toBe(' Note');
  });

  it('writes several fields, of the project and of a lexicon, in one batch', async () => {
    const c = fakeClient(project());
    const ops = [
      field('Word', 'Note'),
      field('Sentence', 'Remark'),
      field(null, 'Etymology', 'v-1'),
    ];
    expect(await writeFieldPlan(c, 'proj-1', { ops })).toBe(true);
    expect(c.batches).toBe(1);
    expect(creates(c).map((call) => call.slice(2, 4))).toEqual([
      ['wordL', 'Note'],
      ['sentL', 'Remark'],
    ]);
    const writes = c.calls.filter(([r, m]) => r === 'vocabLayers' && m === 'setConfig');
    expect(writes.map((w) => Object.keys(w[5]))).toEqual([['morphType', 'gloss', 'Etymology']]);
  });

  it('says the fields changed when core refuses the batch with a 409', async () => {
    const changed = Object.assign(new Error('HTTP 409 expected value does not match'), {
      status: 409,
    });
    const c = fakeClient(project(), LEXICON, changed);
    await expect(
      writeFieldPlan(c, 'proj-1', { ops: [field(null, 'Etymology', 'v-1')] }),
    ).rejects.toThrow(
      'The fields this plan adds to were changed since it was made, so nothing was written. Ask the assistant to plan it again.',
    );
  });

  it('says a name core refuses in core’s own words, without the request’s address', async () => {
    const blank = Object.assign(
      new Error('HTTP 400 Name cannot be blank at http://127.0.0.1:9/api/v1/batch'),
      { status: 400 },
    );
    const c = fakeClient(project(), LEXICON, blank);
    const error = await writeFieldPlan(c, 'proj-1', { ops: [field('Word', 'x')] }).catch((e) => e);
    expect(error.message).toBe('Name cannot be blank. Nothing was written.');
    expect(error.cause).toBe(blank);
  });

  it('says plainly that only a maintainer may, when core refuses the batch', async () => {
    const refused = Object.assign(new Error('HTTP 403'), { status: 403 });
    const c = fakeClient(project(), LEXICON, refused);
    await expect(writeFieldPlan(c, 'proj-1', { ops: [field('Word', 'Note')] })).rejects.toThrow(
      'Only a maintainer may create these fields. Nothing was written.',
    );
  });
});
