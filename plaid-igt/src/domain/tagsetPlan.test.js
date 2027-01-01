import { describe, it, expect } from 'vitest';
import { isTagsetPlan, writeTagsetPlan } from './tagsetPlan.js';
import { buildRawDoc } from './test-helpers.js';

const LEIPZIG = {
  delimiters: '.',
  mode: 'mixed',
  values: [{ value: 'PL', description: 'plural' }],
};

// A project as `projects.get` gives it: the raw doc's layers, the gloss field
// (msl-0) on Leipzig and holding IGT's rules, and a metadata field on it too.
const projectWith = (tagsets = { Leipzig: LEIPZIG }) => {
  const p = buildRawDoc();
  const gloss = p.textLayers[0].tokenLayers[2].spanLayers[0];
  gloss.config = { igt: { scope: 'Morpheme', tagset: 'Leipzig' } };
  gloss.constraints = { igt: [{ type: 'single-span' }] };
  for (const tk of p.textLayers[0].tokenLayers) {
    for (const sl of tk.spanLayers) sl.constraints ??= { igt: [{ type: 'single-span' }] };
  }
  p.config = {
    igt: { tagsets, documentMetadata: [{ name: 'Kind', tagset: 'Leipzig', inList: true }] },
  };
  return p;
};

const fakeClient = (project, vocab = null, refuse = null) => {
  const calls = [];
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
    batches: 0,
    projects: { get: async () => project },
    // Every document's Kind, as the metadata frequency query answers it.
    query: async () => ({ results: project.kinds ?? [] }),
    vocabLayers: { get: async () => vocab },
    async batched(fn) {
      this.batches += 1;
      fn({
        projects: rec('projects'),
        spanLayers: rec('spanLayers'),
        vocabLayers: rec('vocabLayers'),
      });
      if (refuse) throw refuse;
    },
  };
};

const setTagset = (after, extra = {}) => ({
  kind: 'set_tagset',
  owner: 'project',
  was: 'Leipzig',
  name: 'Leipzig',
  before: LEIPZIG,
  after,
  ...extra,
});

describe('a plan of tagset changes, written with the approver’s session', () => {
  it('is a plan of settings kinds only', () => {
    expect(isTagsetPlan({ ops: [setTagset(LEIPZIG)] })).toBe(true);
    expect(isTagsetPlan({ ops: [setTagset(LEIPZIG), { kind: 'set_span' }] })).toBe(false);
    expect(isTagsetPlan({ ops: [] })).toBe(false);
  });

  it('closes a list with the field’s value set in the same batch', async () => {
    const closed = { ...LEIPZIG, mode: 'closed' };
    const c = fakeClient(projectWith());
    expect(await writeTagsetPlan(c, 'proj-1', { ops: [setTagset(closed)] })).toBe(true);
    expect(c.batches).toBe(1);
    const config = c.calls.find(
      ([r, m, , , key]) => r === 'projects' && m === 'setConfig' && key === 'tagsets',
    );
    expect(config[5]).toEqual({ Leipzig: closed });
    expect(config[7]).toEqual({ expected: { Leipzig: LEIPZIG } });
    const declared = c.calls.find(
      ([r, m, id]) => r === 'spanLayers' && m === 'setConstraints' && id === 'msl-0',
    );
    expect(declared[4]).toEqual([
      { type: 'single-span' },
      { type: 'value-set', values: ['PL'], delimiters: '.', parts: 'all' },
    ]);
    // No other field's rules change.
    expect(c.calls.filter(([, m]) => m === 'setConstraints')).toHaveLength(1);
  });

  // REV-G2-5: core holds no rule on document metadata, so the plan asks, as
  // the tagset settings do (H2-12-3).
  it('refuses, writing nothing, a close over a document value not in the list', async () => {
    const p = projectWith();
    p.kinds = [['dog', 1]];
    const c = fakeClient(p);
    await expect(
      writeTagsetPlan(c, 'proj-1', { ops: [setTagset({ ...LEIPZIG, mode: 'closed' })] }),
    ).rejects.toThrow(
      'These values are in use and not in the list: Kind: 1 document, dog (1). Nothing was written.',
    );
    expect(c.batches).toBe(0);
  });

  it('refuses, writing nothing, pointing a document field at a closed list it breaks', async () => {
    const p = projectWith({
      Leipzig: LEIPZIG,
      Kinds: { delimiters: '', mode: 'closed', values: [] },
    });
    p.kinds = [['dog', 1]];
    const c = fakeClient(p);
    const assign = {
      kind: 'assign_tagset',
      owner: 'project',
      fieldKind: 'metadata',
      key: 'Kind',
      before: 'Leipzig',
      after: 'Kinds',
    };
    await expect(writeTagsetPlan(c, 'proj-1', { ops: [assign] })).rejects.toThrow(
      /Kind: 1 document, dog \(1\)/,
    );
    expect(c.batches).toBe(0);
  });

  it('writes nothing when the settings already read as planned, so a second approval is safe', async () => {
    const closed = { ...LEIPZIG, mode: 'closed' };
    const c = fakeClient(projectWith({ Leipzig: closed }));
    expect(await writeTagsetPlan(c, 'proj-1', { ops: [setTagset(closed)] })).toBe(false);
    expect(c.batches).toBe(0);
  });

  it('refuses, writing nothing, when a tagset changed since the plan', async () => {
    const c = fakeClient(projectWith({ Leipzig: { ...LEIPZIG, mode: 'suggest' } }));
    await expect(
      writeTagsetPlan(c, 'proj-1', { ops: [setTagset({ ...LEIPZIG, mode: 'closed' })] }),
    ).rejects.toThrow(/changed since it was made/);
    expect(c.batches).toBe(0);
  });

  it('carries a rename to every field that used the old name', async () => {
    const c = fakeClient(projectWith());
    await writeTagsetPlan(c, 'proj-1', { ops: [setTagset(LEIPZIG, { name: 'Glosses' })] });
    const tagsets = c.calls.find(([, m, , , key]) => m === 'setConfig' && key === 'tagsets');
    expect(Object.keys(tagsets[5])).toEqual(['Glosses']);
    expect(c.calls).toContainEqual([
      'spanLayers',
      'setConfig',
      'msl-0',
      'igt',
      'tagset',
      'Glosses',
      undefined,
      { expected: 'Leipzig' },
    ]);
    const meta = c.calls.find(([, m, , , key]) => m === 'setConfig' && key === 'documentMetadata');
    // The rest of the field's record stays.
    expect(meta[5]).toEqual([{ name: 'Kind', tagset: 'Glosses', inList: true }]);
  });

  // REV6-WIRE-4: the tagset a plan points a field at was renamed or deleted
  // after the plan was made.
  it('refuses, writing nothing, a plan assigning a tagset that is gone', async () => {
    const assign = {
      kind: 'assign_tagset',
      owner: 'project',
      fieldKind: 'span',
      key: 'msl-0',
      before: 'Leipzig',
      after: 'Leipzig',
    };
    for (const tagsets of [{ L2: LEIPZIG }, {}]) {
      const p = projectWith(tagsets);
      p.textLayers[0].tokenLayers[2].spanLayers[0].config.igt.tagset = undefined;
      const c = fakeClient(p);
      await expect(
        writeTagsetPlan(c, 'proj-1', { ops: [{ ...assign, before: null }] }),
      ).rejects.toThrow(/changed since it was made/);
      expect(c.batches).toBe(0);
    }
  });

  // REV6-WIRE-1, by Luke's ruling: the write states the tagsets it read, and
  // a plan that renames or deletes one states every field reference it
  // leaves, so either changed since refuses the batch.
  it('states the tagsets it read, and on a rename every field reference it leaves', async () => {
    const assign = {
      kind: 'assign_tagset',
      owner: 'project',
      fieldKind: 'span',
      key: 'msl-0',
      before: 'Leipzig',
      after: null,
    };
    const c = fakeClient(projectWith());
    await writeTagsetPlan(c, 'proj-1', { ops: [assign] });
    expect(c.calls).toContainEqual([
      'projects',
      'setConfig',
      'proj-1',
      'igt',
      'tagsets',
      { Leipzig: LEIPZIG },
      undefined,
      { expected: { Leipzig: LEIPZIG } },
    ]);
    const r = fakeClient(projectWith());
    await writeTagsetPlan(r, 'proj-1', { ops: [setTagset(LEIPZIG, { name: 'Glosses' })] });
    // msl-0 is repointed, every other field stated as read (no tagset).
    const stated = r.calls.filter(([res, , , , key]) => res === 'spanLayers' && key === 'tagset');
    expect(stated.filter(([, m]) => m === 'setConfig').map(([, , id]) => id)).toEqual(['msl-0']);
    const others = stated.filter(([, m]) => m === 'deleteConfig');
    expect(others.length).toBeGreaterThan(0);
    for (const call of others) expect(call[6]).toEqual({ expected: null });
  });

  it('says the tagsets changed elsewhere when its batch is refused for them', async () => {
    const p = projectWith();
    const conflict = Object.assign(new Error('HTTP 409'), { status: 409 });
    const c = fakeClient(p, null, conflict);
    const assign = {
      kind: 'assign_tagset',
      owner: 'project',
      fieldKind: 'span',
      key: 'msl-0',
      before: 'Leipzig',
      after: null,
    };
    let reads = 0;
    c.projects.get = async () => {
      reads += 1;
      return reads === 1 ? p : { ...p, config: { igt: { ...p.config.igt, tagsets: {} } } };
    };
    await expect(writeTagsetPlan(c, 'proj-1', { ops: [assign] })).rejects.toThrow(
      'Tagsets changed elsewhere. Reload and redo your change.',
    );
  });

  it('assigns and clears a field’s tagset', async () => {
    const c = fakeClient(projectWith());
    await writeTagsetPlan(c, 'proj-1', {
      ops: [
        {
          kind: 'assign_tagset',
          owner: 'project',
          fieldKind: 'span',
          key: 'wsl-0',
          before: null,
          after: 'Leipzig',
        },
        {
          kind: 'assign_tagset',
          owner: 'project',
          fieldKind: 'span',
          key: 'msl-0',
          before: 'Leipzig',
          after: null,
        },
      ],
    });
    expect(c.calls).toContainEqual([
      'spanLayers',
      'setConfig',
      'wsl-0',
      'igt',
      'tagset',
      'Leipzig',
      undefined,
      { expected: null },
    ]);
    expect(c.calls).toContainEqual([
      'spanLayers',
      'deleteConfig',
      'msl-0',
      'igt',
      'tagset',
      undefined,
      { expected: 'Leipzig' },
    ]);
  });

  it('keeps the keys a stored value carries, which the record recased', async () => {
    const stored = { ...LEIPZIG, values: [{ value: 'PL', description: 'plural', flex_id: 'x1' }] };
    const c = fakeClient(projectWith({ Leipzig: stored }));
    const after = { ...LEIPZIG, values: [{ value: 'PL', description: 'many', flexId: 'x1' }] };
    await writeTagsetPlan(c, 'proj-1', { ops: [setTagset(after, { before: stored })] });
    const tagsets = c.calls.find(([, m, , , key]) => m === 'setConfig' && key === 'tagsets');
    expect(tagsets[5].Leipzig.values).toEqual([
      { value: 'PL', description: 'many', flex_id: 'x1' },
    ]);
  });

  it('says which stored values a closed list breaks when core refuses it', async () => {
    const refusal = Object.assign(new Error('422'), {
      status: 422,
      responseData: {
        violations: [{ constraint: 'value-set', layerName: 'Gloss', value: 'dog' }],
        'violation-count': 1,
      },
    });
    const c = fakeClient(projectWith(), null, refusal);
    await expect(
      writeTagsetPlan(c, 'proj-1', { ops: [setTagset({ ...LEIPZIG, mode: 'closed' })] }),
    ).rejects.toThrow('1 value in Gloss is not in the tagset: dog. Nothing was written.');
  });

  it('writes a lexicon’s own tagsets and an undeclared core field with its default spec', async () => {
    const vocab = { id: 'v1', config: { igt: { fields: { pos: { inline: true } } } } };
    const c = fakeClient(projectWith(), vocab);
    await writeTagsetPlan(c, 'proj-1', {
      ops: [
        {
          kind: 'set_tagset',
          owner: 'v1',
          was: 'Cat',
          name: 'Cat',
          before: null,
          after: { delimiters: '', mode: 'closed', values: [{ value: 'n' }] },
        },
        {
          kind: 'assign_tagset',
          owner: 'v1',
          fieldKind: 'entry_field',
          key: 'gloss',
          before: null,
          after: 'Cat',
        },
      ],
    });
    expect(c.calls).toContainEqual([
      'vocabLayers',
      'setConfig',
      'v1',
      'igt',
      'tagsets',
      { Cat: { delimiters: '', mode: 'closed', values: [{ value: 'n' }] } },
      undefined,
      { expected: null },
    ]);
    const fields = c.calls.find(([, m, , , key]) => m === 'setConfig' && key === 'fields');
    expect(fields[5]).toEqual({ pos: { inline: true }, gloss: { inline: true, tagset: 'Cat' } });
    expect(c.calls.some(([r]) => r === 'projects')).toBe(false);
  });

  it('writes a list with duplicates and a null description so that it reads back as planned', async () => {
    const stored = {
      ...LEIPZIG,
      values: [
        { value: 'PL', description: null, flex_id: 'a' },
        { value: 'PL ', flex_id: 'dup' },
      ],
    };
    // As the plan holds it: normalized, the first of a duplicate, keys recased.
    const before = { ...LEIPZIG, values: [{ value: 'PL', description: null, flexId: 'a' }] };
    const after = { ...before, values: [...before.values, { value: 'NOM' }] };
    const project = projectWith({ Leipzig: stored });
    const c = fakeClient(project);
    const plan = { ops: [setTagset(after, { before })] };
    expect(await writeTagsetPlan(c, 'proj-1', plan)).toBe(true);
    const written = c.calls.find(([, m, , , key]) => m === 'setConfig' && key === 'tagsets')[5];
    expect(written.Leipzig.values).toEqual([{ value: 'PL', flex_id: 'a' }, { value: 'NOM' }]);
    // Approved again over what was written: nothing more to write.
    project.config.igt.tagsets = written;
    expect(await writeTagsetPlan(fakeClient(project), 'proj-1', plan)).toBe(false);
  });
});

describe('a lexicon’s published Status value', () => {
  const STATUS = {
    delimiters: '',
    mode: 'closed',
    values: [{ value: 'machine' }, { value: 'draft' }, { value: 'published' }],
  };
  const vocab = {
    id: 'v1',
    config: {
      igt: {
        tagsets: { Status: STATUS },
        fields: { status: { inline: false, tagset: 'Status', role: 'status' } },
      },
    },
  };
  const op = (after, extra = {}) => ({
    kind: 'set_tagset',
    owner: 'v1',
    was: 'Status',
    name: 'Status',
    before: STATUS,
    after,
    ...extra,
  });

  it('is never renamed or removed by a plan, which writes nothing', async () => {
    for (const values of [
      [{ value: 'machine' }, { value: 'draft' }],
      [{ value: 'machine' }, { value: 'draft' }, { value: 'publicado' }],
    ]) {
      const c = fakeClient(projectWith(), vocab);
      await expect(
        writeTagsetPlan(c, 'proj-1', { ops: [op({ ...STATUS, values })] }),
      ).rejects.toThrow(/“published” is a reserved Status value.*Nothing was written/);
      expect(c.batches).toBe(0);
    }
    // The machine value, which a job writes, is reserved the same way.
    for (const values of [
      [{ value: 'draft' }, { value: 'published' }],
      [{ value: 'machina' }, { value: 'draft' }, { value: 'published' }],
    ]) {
      const c = fakeClient(projectWith(), vocab);
      await expect(
        writeTagsetPlan(c, 'proj-1', { ops: [op({ ...STATUS, values })] }),
      ).rejects.toThrow(/“machine” is a reserved Status value.*Nothing was written/);
      expect(c.batches).toBe(0);
    }
    // Under a renamed tagset too.
    const c = fakeClient(projectWith(), vocab);
    await expect(
      writeTagsetPlan(c, 'proj-1', {
        ops: [op({ ...STATUS, values: [{ value: 'draft' }] }, { name: 'Workflow' })],
      }),
    ).rejects.toThrow(/reserved Status value/);
  });

  it('leaves every other change alone, a tagset deleted whole included', async () => {
    const added = { ...STATUS, values: [...STATUS.values, { value: 'reviewed' }] };
    let c = fakeClient(projectWith(), vocab);
    expect(await writeTagsetPlan(c, 'proj-1', { ops: [op(added)] })).toBe(true);
    c = fakeClient(projectWith(), vocab);
    expect(await writeTagsetPlan(c, 'proj-1', { ops: [op(null)] })).toBe(true);
  });

  it('never has the Status field pointed at a tagset without it (HUNT-recent 4)', async () => {
    const other = { delimiters: '', mode: 'closed', values: [{ value: 'draft' }] };
    const withOther = {
      ...vocab,
      config: { igt: { ...vocab.config.igt, tagsets: { Status: STATUS, Other: other } } },
    };
    const assign = (after) => ({
      kind: 'assign_tagset',
      owner: 'v1',
      fieldKind: 'entry_field',
      key: 'status',
      before: 'Status',
      after,
    });
    let c = fakeClient(projectWith(), withOther);
    await expect(writeTagsetPlan(c, 'proj-1', { ops: [assign('Other')] })).rejects.toThrow(
      /reserved Status value.*Nothing was written/,
    );
    expect(c.batches).toBe(0);
    c = fakeClient(projectWith(), withOther);
    expect(await writeTagsetPlan(c, 'proj-1', { ops: [assign(null)] })).toBe(true);
  });

  // A tagset the same plan makes is another tagset too (REV-R4-IGT D3).
  it('never has the Status field pointed at a tagset the plan makes without it', async () => {
    const unheld = {
      ...vocab,
      config: {
        igt: {
          tagsets: { Status: STATUS },
          fields: { status: { inline: false, tagset: null, role: 'status' } },
        },
      },
    };
    const made = (values) => ({
      kind: 'set_tagset',
      owner: 'v1',
      was: null,
      name: 'New',
      before: null,
      after: { mode: 'closed', values },
    });
    const assign = (before) => ({
      kind: 'assign_tagset',
      owner: 'v1',
      fieldKind: 'entry_field',
      key: 'status',
      before,
      after: 'New',
    });
    let c = fakeClient(projectWith(), unheld);
    await expect(
      writeTagsetPlan(c, 'proj-1', { ops: [made([{ value: 'draft' }]), assign(null)] }),
    ).rejects.toThrow(/reserved Status value.*Nothing was written/);
    expect(c.batches).toBe(0);
    c = fakeClient(projectWith(), vocab);
    await expect(
      writeTagsetPlan(c, 'proj-1', { ops: [made([{ value: 'draft' }]), assign('Status')] }),
    ).rejects.toThrow(/reserved Status value/);
    expect(c.batches).toBe(0);
    c = fakeClient(projectWith(), unheld);
    expect(
      await writeTagsetPlan(c, 'proj-1', {
        ops: [
          made([{ value: 'machine' }, { value: 'draft' }, { value: 'published' }]),
          assign(null),
        ],
      }),
    ).toBe(true);
  });
});

describe('the approver’s write of a plan of tagset changes in the audit log', () => {
  const closed = { ...LEIPZIG, mode: 'closed' };
  const operation = {
    message: 'Assistant: Tagset Leipzig closed',
    kind: 'assistant-plan',
    ref: 'conv:c1/plan:p1/service:igt:assist:m',
  };

  it('is the plan’s own operation, with its label, kind and ref', async () => {
    const c = fakeClient(projectWith());
    const seen = [];
    c.withOperation = async (message, fn, opts) => {
      seen.push({ message, ...opts, batchesBefore: c.batches });
      return fn(() => {});
    };
    expect(await writeTagsetPlan(c, 'proj-1', { ops: [setTagset(closed)] }, operation)).toBe(true);
    expect(seen).toEqual([
      {
        message: operation.message,
        kind: 'assistant-plan',
        ref: operation.ref,
        batchesBefore: 0,
      },
    ]);
    expect(c.batches).toBe(1);
  });

  it('carries the operation on every write of its batch', async () => {
    const { default: PlaidClient } = await import('@larc-iu/plaid-client');
    const project = projectWith();
    const writes = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
      const json = (body) => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => body,
        text: async () => JSON.stringify(body),
      });
      if ((opts.method || 'GET') === 'GET') return json(project);
      // The document metadata a closed list is asked about: none here.
      if (String(url).endsWith('/query')) return json({ results: [] });
      // Each op of the batch carries the operation it joins on its own path.
      const ops = JSON.parse(opts.body);
      for (const op of ops) {
        writes.push(Object.fromEntries(new URLSearchParams(String(op.path).split('?')[1] ?? '')));
      }
      return json(ops.map(() => ({ status: 200, body: {} })));
    };
    try {
      const own = new PlaidClient('http://plaid.test', 'token');
      await writeTagsetPlan(own, 'proj-1', { ops: [setTagset(closed)] }, operation);
      expect(writes.length).toBeGreaterThan(0);
      for (const w of writes) {
        expect(w).toMatchObject({ 'group-kind': 'assistant-plan', 'group-ref': operation.ref });
        expect(w['group-message']).toBe(operation.message);
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
