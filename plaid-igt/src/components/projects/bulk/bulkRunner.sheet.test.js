import { describe, it, expect } from 'vitest';
import { writerPolicy } from '@larc-iu/plaid-client';
import { buildRawDoc, makeFakeClient } from '@/domain/test-helpers.js';
import { IgtDocument } from '@/domain/IgtDocument.js';
import { refusal } from '../../../../../plaid-client-js/src/testing.js';
import { hitsHeader, hitsRows, toSpreadsheetCsv } from '../search/hitsCsv.js';
import { readSheet } from './sheetPlan.js';
import { applySheet, planSheet } from './bulkRunner.js';

// Update from a spreadsheet, against a client: each document the file names
// is read once, the changes go out one batch per document at the version the
// preview read, stamped through the writer as a typed edit is, and the whole
// apply is one bulk-edit operation.

const MACHINE = { prov: 'inferred', provSource: 'service:m', provProb: 0.4 };
const PROJECT = { id: 'proj-1', vocabs: [], config: { plaid: {} } };
// Document ids as core mints them.
const A = '0193a000-0000-7000-8000-00000000000a';
const B = '0193a000-0000-7000-8000-00000000000b';

// Document `id` reading "the cat", a machine POS on "the", nothing on "cat".
const rawDoc = (id = 'doc-1', { version = 3, pos = 'DET' } = {}) => {
  const raw = buildRawDoc({ body: 'the cat', wordFields: ['POS', 'Coding'] });
  raw.id = id;
  raw.name = `Doc ${id}`;
  raw.version = version;
  raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
    { id: `p-${id}`, tokens: ['w-1'], value: pos, metadata: { ...MACHINE } },
  ];
  // Ids are the document's own, as they are on a server.
  for (const layer of raw.textLayers[0].tokenLayers)
    for (const tok of layer.tokens) tok.id = `${id}:${tok.id}`;
  raw.textLayers[0].tokenLayers[1].spanLayers[0].spans[0].tokens = [`${id}:w-1`];
  return raw;
};

const layerInfoOf = (raw) => {
  const [, wordL] = raw.textLayers[0].tokenLayers;
  return {
    spanLayers: {
      word: wordL.spanLayers.map((l) => ({ id: l.id, name: l.name, config: l.config })),
      morpheme: [],
      sentence: [],
    },
  };
};

// The downloaded file for both words of each document, with `edit(cells,
// header)` run on each row, read back.
const sheetFor = (raws, edit = () => {}) => {
  const docs = raws.map((raw) => new IgtDocument({ raw, project: PROJECT, vocabularies: {} }));
  const header = hitsHeader(docs[0].layerInfo, 'word', false);
  const rows = docs.flatMap((d) =>
    hitsRows(d, { kind: 'token' }, new Set(d.sentences[0].tokens.map((t) => t.id)), {
      layerInfo: d.layerInfo,
      translation: false,
      linkOf: () => '',
    }),
  );
  for (const r of rows) edit(r, header);
  return readSheet(toSpreadsheetCsv(header, rows), 'hits.csv');
};
const at = (header, name) => header.indexOf(name);
const setCell = (name, value, onlyWord) => (cells, header) => {
  if (onlyWord && cells[at(header, 'Word')] !== onlyWord) return;
  cells[at(header, name)] = value;
};

const targetsOf = (sheet, raw) => {
  const word = layerInfoOf(raw).spanLayers.word;
  return sheet.columns
    .map((c) => {
      const l = word.find((x) => x.name === c.header);
      return l && { column: c.index, layerId: l.id, scope: 'word', field: l.name, tagset: null };
    })
    .filter(Boolean);
};

// A reading client: documents by id, 404 for one it does not hold.
const readingClient = (raws) => ({
  documents: {
    get: async (id) => {
      const raw = raws.find((r) => r.id === id);
      if (!raw) throw refusal(404, { error: 'Document not found' });
      return structuredClone(raw);
    },
  },
});

describe('planSheet', () => {
  it('reads each document once and skips the rows of one it cannot read', async () => {
    const a = rawDoc(A);
    const b = rawDoc(B);
    const sheet = sheetFor([a, b], setCell('Coding', 'TP'));
    const reads = [];
    const client = readingClient([a]);
    const get = client.documents.get;
    client.documents.get = (id, ...rest) => (reads.push(id), get(id, ...rest));
    const plan = await planSheet(client, PROJECT, sheet, targetsOf(sheet, a));
    expect(reads).toEqual([A, B]);
    expect(plan.rows.map((r) => [r.docId, r.tokenId, r.kind])).toEqual([
      [A, `${A}:w-1`, 'create'],
      [A, `${A}:w-2`, 'create'],
    ]);
    expect(plan.skips.map((s) => [s.reason, s.docId, s.line])).toEqual([
      ['document', B, 4],
      ['document', B, 5],
    ]);
    expect(plan.versions).toEqual({ [A]: 3 });
  });

  it('reads a field under the name it has now, renamed since the page opened', async () => {
    const a = rawDoc(A);
    const sheet = sheetFor([a], setCell('POS', 'ART', 'the'));
    const targets = targetsOf(sheet, a).filter((x) => x.field === 'POS');
    const now = structuredClone(a);
    now.textLayers[0].tokenLayers[1].spanLayers[0].name = 'POS (UD)';
    const plan = await planSheet(readingClient([now]), PROJECT, sheet, targets);
    expect(plan.rows.map((r) => [r.kind, r.spanId, r.old, r.new])).toEqual([
      ['update', `p-${A}`, 'DET', 'ART'],
    ]);
  });

  // A linked suffix stores no type of its own, and one with none has its gloss
  // read as a stem's, which such a tagset leaves free.
  it("holds an affix's gloss to a mixed tagset when its entry says it is one", async () => {
    const entry = { id: 'k2', form: 'ed', metadata: { morphType: 'suffix' } };
    const raw = buildRawDoc({
      body: 'walked',
      words: [{ id: 'w-1', begin: 0, end: 6 }],
      morphemes: ['walk', 'ed'].map((form, i) => ({
        id: `m-${i}`,
        text: 'text-1',
        begin: 0,
        end: 6,
        precedence: i + 1,
        metadata: { form },
      })),
    });
    raw.id = A;
    raw.textLayers[0].tokenLayers[2].vocabs = [
      { id: 'v-mixed', vocabLinks: [{ id: 'l1', tokens: ['m-1'], vocabItem: entry }] },
    ];
    raw.project = PROJECT.id;
    const project = { ...PROJECT, vocabs: [{ id: 'v-mixed' }] };
    const doc = new IgtDocument({ raw: structuredClone(raw), project, vocabularies: {} });
    const header = hitsHeader(doc.layerInfo, 'morpheme', false);
    const cells = hitsRows(doc, { kind: 'morpheme' }, new Set(['m-1']), {
      layerInfo: doc.layerInfo,
      translation: false,
      linkOf: () => '',
    });
    const [layer] = doc.layerInfo.spanLayers.morpheme;
    const planned = async (gloss) => {
      const mine = cells.map((r) => [...r]);
      mine[0][header.indexOf(layer.name)] = gloss;
      const sheet = readSheet(toSpreadsheetCsv(header, mine), 'hits.csv');
      const target = {
        column: sheet.columns.find((c) => c.header === layer.name).index,
        layerId: layer.id,
        scope: 'morpheme',
        field: layer.name,
        tagset: {
          name: 'Leipzig',
          mode: 'mixed',
          values: [{ value: '3' }, { value: 'PST' }],
          delimiters: ':.',
        },
      };
      const client = {
        ...readingClient([raw]),
        vocabLayers: { get: async (id) => ({ id, name: 'Lexicon', items: [entry] }) },
      };
      return planSheet(client, project, sheet, [target]);
    };
    const refused = await planned('sbj:3.pfv');
    expect(refused.rows).toEqual([]);
    expect(refused.skips.map((s) => s.reason)).toEqual(['tagset']);
    expect((await planned('PST')).rows.map((r) => r.new)).toEqual(['PST']);
  });

  it('a row with no Plaid ID is not found, and one naming no document id names no document', async () => {
    const a = rawDoc(A);
    const sheet = sheetFor([a], (cells, header) => {
      cells[at(header, 'Coding')] = 'TP';
      if (cells[at(header, 'Word')] === 'the') cells[at(header, 'Plaid ID')] = '';
      if (cells[at(header, 'Word')] === 'cat') cells[at(header, 'Document ID')] = 'see note';
    });
    const plan = await planSheet(readingClient([a]), PROJECT, sheet, targetsOf(sheet, a));
    expect(plan.skips.map((s) => [s.reason, s.line])).toEqual([
      ['missing', 2],
      ['document', 3],
    ]);
  });

  // REV-CSVBUILD 1: one stray row failed the whole Preview.
  it('a good file with one note row previews the rest', async () => {
    const a = rawDoc(A);
    const good = sheetFor([a], setCell('Coding', 'TP'));
    const note = { ...good.rows[0], line: 4, id: 'note', docId: 'see note' };
    const sheet = { ...good, rows: [...good.rows, note] };
    const reads = [];
    const client = readingClient([a]);
    const get = client.documents.get;
    client.documents.get = (id, ...rest) => (reads.push(id), get(id, ...rest));
    const plan = await planSheet(client, PROJECT, sheet, targetsOf(sheet, a));
    expect(reads).toEqual([A]);
    expect(plan.rows.map((r) => r.tokenId)).toEqual([`${A}:w-1`, `${A}:w-2`]);
    expect(plan.skips.map((s) => [s.reason, s.line])).toEqual([['document', 4]]);
  });

  it('a file from another project writes nothing and lists every row', async () => {
    const other = { ...rawDoc(B), project: 'proj-2' };
    const sheet = sheetFor([other], setCell('Coding', 'TP'));
    const plan = await planSheet(readingClient([other]), PROJECT, sheet, targetsOf(sheet, other));
    expect(plan.rows).toEqual([]);
    expect(plan.docs).toEqual([]);
    expect(plan.skips.map((s) => [s.reason, s.line])).toEqual([
      ['document', 2],
      ['document', 3],
    ]);
  });

  it('a document the server refuses to read as asked (400) skips its rows', async () => {
    const a = rawDoc(A);
    const sheet = sheetFor([a], setCell('Coding', 'TP'));
    const client = {
      documents: {
        get: async () => {
          throw refusal(400, { error: "No such layer in this document's project" });
        },
      },
    };
    const plan = await planSheet(client, PROJECT, sheet, targetsOf(sheet, a));
    expect(plan.rows).toEqual([]);
    expect(plan.skips.map((s) => s.reason)).toEqual(['document', 'document']);
  });

  it('a row with every mapped cell blank is never listed, whatever its state', async () => {
    const a = rawDoc(A);
    // "the" keeps its POS, the only value, and "cat" has nothing at all.
    const sheet = sheetFor([a], (cells, header) => {
      cells[at(header, 'Document ID')] = 'see note';
      if (cells[at(header, 'Word')] === 'cat') cells[at(header, 'Plaid ID')] = 'gone';
    });
    const plan = await planSheet(readingClient([a]), PROJECT, sheet, targetsOf(sheet, a));
    expect(plan.skips.map((s) => s.line)).toEqual([2]);
    expect(plan.blanks).toBe(2);
  });
});

const strictMode = () => ({ documentVersions: {}, enterStrictMode() {}, exitStrictMode() {} });
const sent = (client, kind) => client.calls.filter((c) => c.kind === kind).map((c) => c.args[0]);

// Plan `edit` over document a, then apply every change as `writer`.
const planAndApply = async (edit, writer) => {
  const a = rawDoc(A);
  const sheet = sheetFor([a], edit);
  const plan = await planSheet(readingClient([a]), PROJECT, sheet, targetsOf(sheet, a));
  const client = Object.assign(makeFakeClient(), strictMode());
  const ops = [];
  const withOperation = client.withOperation.bind(client);
  client.withOperation = (label, fn, o) => (ops.push([label, o]), withOperation(label, fn, o));
  const out = await applySheet(client, plan, { writer, label: 'Update POS from hits.csv' });
  return { client, ops, out, plan };
};

describe('applySheet', () => {
  it('is one bulk-edit operation, action:spreadsheet', async () => {
    const { ops, out } = await planAndApply(setCell('Coding', 'TP'), writerPolicy(null));
    expect(ops).toEqual([
      ['Update POS from hits.csv', { kind: 'bulk-edit', ref: 'action:spreadsheet' }],
    ]);
    expect(out).toMatchObject({ changed: 2, created: 2, docsChanged: 1, skipped: 0 });
  });

  it("a verifier's change of a machine value makes it plain", async () => {
    const { client } = await planAndApply(setCell('POS', 'ART', 'the'), writerPolicy(null));
    expect(sent(client, 'spans.bulkUpdate')).toEqual([
      [
        {
          id: `p-${A}`,
          value: 'ART',
          metadata: [
            { op: 'delete', path: ['prov'] },
            { op: 'delete', path: ['provSource'] },
            { op: 'delete', path: ['provProb'] },
          ],
        },
      ],
    ]);
  });

  it("a contributor's change marks it contributed", async () => {
    const { client } = await planAndApply(setCell('POS', 'ART', 'the'), writerPolicy('ann@x.com'));
    const [[entry]] = sent(client, 'spans.bulkUpdate');
    expect(entry.metadata).toEqual([
      { op: 'set', path: ['prov'], value: 'contributed' },
      { op: 'set', path: ['provSource'], value: 'user:ann@x.com' },
      { op: 'delete', path: ['provConfirmed'] },
      { op: 'delete', path: ['provProb'] },
    ]);
  });

  it('a new value is one create per field, with the create stamp', async () => {
    const verifier = await planAndApply(setCell('Coding', 'TP'), writerPolicy(null));
    const [created] = sent(verifier.client, 'spans.bulkCreate');
    expect(created.map(({ id, ...rest }) => (expect(id).toBeTruthy(), rest))).toEqual([
      { spanLayerId: 'wsl-1', tokens: [`${A}:w-1`], value: 'TP' },
      { spanLayerId: 'wsl-1', tokens: [`${A}:w-2`], value: 'TP' },
    ]);
    const contributor = await planAndApply(setCell('Coding', 'TP'), writerPolicy('ann@x.com'));
    const [made] = sent(contributor.client, 'spans.bulkCreate');
    expect(made[0].metadata).toEqual({ prov: 'contributed', provSource: 'user:ann@x.com' });
  });

  it('a file left as downloaded writes nothing, and the machine value stays unconfirmed', async () => {
    const { client, out, plan } = await planAndApply(() => {}, writerPolicy(null));
    expect(plan.rows).toEqual([]);
    expect(plan.unchanged).toBe(1);
    expect(client.calls.filter((c) => c.kind.startsWith('spans.'))).toEqual([]);
    expect(out.changed).toBe(0);
  });
});

// A server holding each document's version, in front of the real strict
// mode's contract: a batch goes out at the version the client was told, and
// is refused (409) unless that is the version stored.
function serverAndClient(raws) {
  const server = { raws, batches: [] };
  const client = {
    documentVersions: {},
    strictModeDocumentId: null,
    enterStrictMode(docId) {
      this.strictModeDocumentId = docId;
    },
    exitStrictMode() {
      this.strictModeDocumentId = null;
    },
    withOperation: async (_label, fn) => fn(),
    documents: {
      get: async (id) => {
        const raw = server.raws.find((r) => r.id === id);
        if (!raw) throw refusal(404, { error: 'Document not found' });
        return structuredClone(raw);
      },
    },
    async batched(fn) {
      const ops = [];
      const op = (kind) => (arg0) => ops.push({ kind, arg0 });
      await fn({
        spans: { bulkUpdate: op('spans.bulkUpdate'), bulkCreate: op('spans.bulkCreate') },
      });
      const doc = client.strictModeDocumentId;
      const version = client.documentVersions[doc];
      server.batches.push({ doc, version, ops });
      const raw = server.raws.find((r) => r.id === doc);
      if (version !== raw.version)
        throw Object.assign(new Error('HTTP 409'), { status: 409, method: 'POST' });
      raw.version += 1;
      return ops.map(() => ({ status: 200 }));
    },
  };
  return { server, client };
}

describe('a document changed between Preview and Apply', () => {
  it('is read again, and only the rows that still check as downloaded are written', async () => {
    const a = rawDoc(A);
    const sheet = sheetFor([a], setCell('Coding', 'TP'));
    const { server, client } = serverAndClient([a]);
    const plan = await planSheet(client, PROJECT, sheet, targetsOf(sheet, a));
    expect(plan.rows).toHaveLength(2);
    // Someone corrects the POS on "the" after the preview.
    const now = rawDoc(A, { version: 4, pos: 'ART' });
    server.raws = [now];
    const out = await applySheet(client, plan, { writer: writerPolicy(null), label: 'x' });
    expect(out).toMatchObject({ changed: 1, skipped: 1 });
    expect(server.batches.map((b) => b.version)).toEqual([3, 4]);
    const last = server.batches.at(-1).ops;
    expect(last.map((o) => [o.kind, o.arg0.map((s) => s.tokens[0])])).toEqual([
      ['spans.bulkCreate', [`${A}:w-2`]],
    ]);
  });
});
