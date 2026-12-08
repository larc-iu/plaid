// A CoNLL-U import goes as consecutive requests (the text and its tokens, then
// the spans, then the relations), so a document has to fit the server's cap on
// a request's body one part at a time, not as a whole (REV-DEBT-R2 F1: a
// 12,224-word GUM file was refused 413 once the import was one request).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';

// `count` sentences of ten words, each with a lemma, a UPOS, features and a
// head, which is what makes a treebank heavy.
const treebank = (count) => {
  const out = [];
  for (let s = 0; s < count; s += 1) {
    const words = Array.from({ length: 10 }, (_, i) => `w${s}x${i}`);
    out.push(`# text = ${words.join(' ')}`);
    words.forEach((w, i) => {
      const head = i === 0 ? 0 : 1;
      const rel = i === 0 ? 'root' : 'dep';
      out.push(`${i + 1}\t${w}\tl${w}\tNOUN\tNN\tCase=Nom|Number=Sing\t${head}\t${rel}\t_\t_`);
    });
    out.push('');
  }
  return out.join('\n');
};

// A client whose requests are refused 413 over `cap` bytes of JSON, as the
// core refuses a body over its cap. Records each request's size.
const cappedClient = (cap) => {
  const sizes = [];
  const sent = (body) => {
    const bytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
    if (bytes > cap) {
      throw Object.assign(new Error(`HTTP 413 Request body exceeds JSON cap of ${cap} bytes`), {
        status: 413,
        method: 'POST',
      });
    }
    sizes.push(bytes);
  };
  let deleted = false;
  const client = {
    // The import is one operation (conlluImport.js).
    withOperation: (_label, fn) => fn(() => {}),
    sizes,
    deleted: () => deleted,
    documents: {
      create: async () => ({ id: 'doc-1' }),
      get: async () => {
        throw new Error('the layer info is precomputed');
      },
      delete: async () => {
        deleted = true;
      },
    },
    batched: async (fn) => {
      const ops = [];
      const op =
        (name) =>
        (...args) =>
          ops.push([name, args]);
      await fn({
        texts: { create: op('texts.create') },
        tokens: { bulkCreate: op('tokens.bulkCreate') },
        spans: { bulkCreate: op('spans.bulkCreate') },
        relations: { bulkCreate: op('relations.bulkCreate') },
      });
      if (ops.length) sent(ops);
      return ops.map(() => ({ body: {} }));
    },
  };
  return client;
};

test('an import too large for one request goes in parts that each fit', async () => {
  const input = treebank(300);
  const info = getUdLayerInfo(rawDocFromConllu(input, 'm', { enhanced: true }));
  // Measure the parts with no cap, then cap below the whole.
  const free = cappedClient(Infinity);
  await ConlluDocument.importFromConllu(free, 'p1', 'm', input, info);
  const whole = free.sizes.reduce((a, b) => a + b, 0);
  const largest = Math.max(...free.sizes);
  assert.ok(free.sizes.length >= 3, `sent as ${free.sizes.length} requests`);
  assert.ok(largest < whole * 0.6, 'no part carries most of the document');

  const capped = cappedClient(largest);
  const out = await ConlluDocument.importFromConllu(capped, 'p1', 'm', input, info);
  assert.equal(out.documentId, 'doc-1');
  assert.equal(capped.deleted(), false);
});

test('a part over the cap is refused 413 and the document is taken back', async () => {
  const input = treebank(50);
  const info = getUdLayerInfo(rawDocFromConllu(input, 'm', { enhanced: true }));
  const client = cappedClient(1000);
  await assert.rejects(
    ConlluDocument.importFromConllu(client, 'p1', 'm', input, info),
    (err) => err.status === 413,
  );
  assert.equal(client.deleted(), true);
});

// R4-3-9: past the sentences, every bulk create goes in requests of at most
// CHUNK rows, so no request holds the write lock for a whole document's rows.
test('the words, spans and relations of a large import go in chunks', async () => {
  const input = treebank(120);
  const info = getUdLayerInfo(rawDocFromConllu(input, 'm', { enhanced: true }));
  const rows = [];
  const client = cappedClient(Infinity);
  const batched = client.batched;
  client.batched = (fn) =>
    batched(async (b) => {
      const count = (name) => (specs) => rows.push([name, specs.length]);
      await fn({
        ...b,
        tokens: { bulkCreate: (specs) => (count('tokens')(specs), b.tokens.bulkCreate(specs)) },
        spans: { bulkCreate: (specs) => (count('spans')(specs), b.spans.bulkCreate(specs)) },
        relations: {
          bulkCreate: (specs) => (count('relations')(specs), b.relations.bulkCreate(specs)),
        },
      });
    });
  await ConlluDocument.importFromConllu(client, 'p1', 'm', input, info);
  // The 120 sentences, then 1,200 words and 1,200 morphemes in chunks of 500.
  assert.deepEqual(rows.slice(0, 7), [
    ['tokens', 120],
    ['tokens', 500],
    ['tokens', 500],
    ['tokens', 200],
    ['tokens', 500],
    ['tokens', 500],
    ['tokens', 200],
  ]);
  assert.ok(rows.every(([, n]) => n <= 500));
  assert.ok(rows.some(([name]) => name === 'spans'));
  assert.ok(rows.some(([name]) => name === 'relations'));
});

// Rows of a request: what its bulk creates carry, the text aside.
const rowsOf = (ops) =>
  ops.reduce((n, [name, args]) => n + (name === 'texts.create' ? 0 : args[0].length), 0);

// Bulk creates that follow one another share a request while together they
// hold at most CHUNK rows, so a short document is one request, not one per
// layer, and no request holds more rows than one chunk.
test('bulk creates share a request up to CHUNK rows', async () => {
  const requests = [];
  const recording = () => {
    const client = cappedClient(Infinity);
    const batched = client.batched;
    client.batched = (fn) =>
      batched(async (b) => {
        const ops = [];
        const op =
          (name, send) =>
          (...args) => (ops.push([name, args]), send(...args));
        await fn({
          texts: { create: op('texts.create', b.texts.create) },
          tokens: { bulkCreate: op('tokens', b.tokens.bulkCreate) },
          spans: { bulkCreate: op('spans', b.spans.bulkCreate) },
          relations: { bulkCreate: op('relations', b.relations.bulkCreate) },
        });
        requests.push(ops);
      });
    return client;
  };

  // Five sentences of ten words: 405 rows in all, one request.
  const short = treebank(5);
  const info = getUdLayerInfo(rawDocFromConllu(short, 'm', { enhanced: true }));
  await ConlluDocument.importFromConllu(recording(), 'p1', 'm', short, info);
  assert.equal(requests.length, 1);
  assert.equal(rowsOf(requests[0]), 405);
  assert.equal(requests[0][0][0], 'texts.create');

  // 120 sentences: every request at most CHUNK rows, the text in the first.
  requests.length = 0;
  const long = treebank(120);
  await ConlluDocument.importFromConllu(recording(), 'p1', 'm', long, info);
  assert.ok(requests.length > 1);
  assert.ok(requests.every((ops) => rowsOf(ops) <= 500));
  assert.equal(requests.flat().filter(([name]) => name === 'texts.create').length, 1);
  assert.equal(requests[0][0][0], 'texts.create');
});

// The import page's bar moves inside one document: after each request the
// importer says how much of the document is written, by rows, so a long
// document is not a still bar for minutes.
test('a document of several requests reports its progress in rising steps ending at whole', async () => {
  const input = treebank(120);
  const info = getUdLayerInfo(rawDocFromConllu(input, 'm', { enhanced: true }));
  const client = cappedClient(Infinity);
  const seen = [];
  await ConlluDocument.importFromConllu(client, 'p1', 'm', input, info, {
    onProgress: (within) => seen.push([within, client.sizes.length]),
  });
  assert.ok(client.sizes.length > 1, `sent as ${client.sizes.length} requests`);
  // Once per request, after it was sent.
  assert.deepEqual(
    seen.map(([, sent]) => sent),
    client.sizes.map((_, i) => i + 1),
  );
  const fractions = seen.map(([within]) => within);
  assert.ok(
    fractions.every((f, i) => f > 0 && (i === 0 || f > fractions[i - 1])),
    `${fractions}`,
  );
  assert.equal(fractions.at(-1), 1);
});

test('a refused import reports no more progress after the refusal', async () => {
  const input = treebank(50);
  const info = getUdLayerInfo(rawDocFromConllu(input, 'm', { enhanced: true }));
  const client = cappedClient(1000);
  const seen = [];
  await assert.rejects(
    ConlluDocument.importFromConllu(client, 'p1', 'm', input, info, {
      onProgress: (within) => seen.push(within),
    }),
    (err) => err.status === 413,
  );
  assert.equal(client.deleted(), true);
  assert.ok(!seen.includes(1));
});
