// What each write that makes rows in bulk sends for them, field by field: a
// row names its layer, a token its text and extent, with its place among its
// token's words only where it has one, and a span its metadata only where it
// has any. And the order Discard deletes in, layer by layer.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { stampInferred } from '@larc-iu/plaid-client';
import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { LEMMA_FROM_FORM } from '../src/domain/newUdWord.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';
import { withOps } from './helpers/stubClient.js';

const INPUT = [
  '# text = the dog',
  '1\tthe\t_\t_\t_\t_\t_\t_\t_\t_',
  '2\tdog\t_\t_\t_\t_\t_\t_\t_\t_',
];

// A document over INPUT, changed by `change(layerInfo)` before it opens, and
// the writes it sends as the server reads them (JSON), with every id that is
// no stored row's given as `new<n>`, in the order they are first named.
const open = (change = () => {}, user = { id: 'lead@x' }) => {
  const raw = rawDocFromConllu(INPUT.join('\n'), 'c', { enhanced: true });
  change(new ConlluDocument({ raw }).layerInfo);
  const calls = [];
  const record = (name) =>
    new Proxy(
      {},
      {
        get: (_, method) => async (first) => {
          calls.push([`${name}.${method}`, first]);
          return Array.isArray(first) ? { ids: first.map((row) => row.id) } : {};
        },
      },
    );
  const client = withOps({
    tokens: record('tokens'),
    spans: record('spans'),
    relations: record('relations'),
    documents: { get: async () => structuredClone(raw) },
  });
  const project = {
    id: 'p',
    config: { plaid: { review: { users: ['ann@x'] } } },
    maintainers: ['lead@x'],
    writers: ['ann@x'],
  };
  const doc = new ConlluDocument({ raw, client, project, user });
  const sent = () => {
    const made = calls.flatMap(([call, rows]) =>
      call.endsWith('bulkCreate') ? rows.map((r) => r.id) : [],
    );
    let text = JSON.stringify(calls);
    made.forEach((id, i) => (text = text.replaceAll(id, `new${i}`)));
    return text;
  };
  return { doc, sent, info: doc.layerInfo };
};

const lemma = (id, layer, token, value) => ({
  id,
  spanLayerId: layer.id,
  tokens: [token],
  value,
  metadata: LEMMA_FROM_FORM,
});

test('Tokenize sends its sentences, tokens and words with no place, then their lemmas', async () => {
  const { doc, sent, info } = open((i) => {
    i.sentenceTokenLayer.tokens = [];
    i.wordTokenLayer.tokens = [];
    i.morphemeTokenLayer.tokens = [];
    for (const layer of i.spanLayers) layer.spans = [];
  });
  const text = info.textLayer.text.id;
  assert.equal(await doc.tokenize(doc.body), true);
  const row = (id, layer, begin, end) => ({ id, tokenLayerId: layer.id, text, begin, end });
  const { sentenceTokenLayer: s, wordTokenLayer: w, morphemeTokenLayer: m, lemmaLayer: l } = info;
  assert.equal(
    sent(),
    JSON.stringify([
      ['tokens.bulkCreate', [row('new0', s, 0, 7)]],
      ['tokens.bulkCreate', [row('new1', w, 0, 3), row('new2', w, 4, 7)]],
      ['tokens.bulkCreate', [row('new3', m, 0, 3), row('new4', m, 4, 7)]],
      ['spans.bulkCreate', [lemma('new5', l, 'new3', 'the'), lemma('new6', l, 'new4', 'dog')]],
    ]),
  );
});

test('a token made from a selection sends its sentence, token, word and lemma', async () => {
  const { doc, sent, info } = open((i) => {
    i.sentenceTokenLayer.tokens = [];
    i.wordTokenLayer.tokens = [];
    i.morphemeTokenLayer.tokens = [];
    for (const layer of i.spanLayers) layer.spans = [];
  });
  const text = info.textLayer.text.id;
  assert.equal(await doc.createWord(4, 7, doc.body), true);
  const row = (id, layer, begin, end) => ({ id, tokenLayerId: layer.id, text, begin, end });
  assert.equal(
    sent(),
    JSON.stringify([
      ['tokens.bulkCreate', [row('new0', info.sentenceTokenLayer, 0, 7)]],
      ['tokens.bulkCreate', [row('new1', info.wordTokenLayer, 4, 7)]],
      ['tokens.bulkCreate', [row('new2', info.morphemeTokenLayer, 4, 7)]],
      ['spans.bulkCreate', [lemma('new3', info.lemmaLayer, 'new2', 'dog')]],
    ]),
  );
});

for (const [who, user] of [
  ['a verifier, whose forms carry no mark', { id: 'lead@x' }],
  ['a contributor, whose forms carry theirs', { id: 'ann@x' }],
]) {
  test(`a token's new words send their places, forms and lemmas, for ${who}`, async () => {
    const { doc, sent, info } = open(undefined, user);
    const text = info.textLayer.text.id;
    const word = info.wordTokenLayer.tokens[1];
    const stamp = doc.writer.createStamp;
    assert.equal(!!stamp, user.id === 'ann@x');
    assert.equal(await doc.setWordMorphemes(word, ['do', 'g']), true);
    const row = (id, precedence) => ({
      id,
      tokenLayerId: info.morphemeTokenLayer.id,
      text,
      begin: 4,
      end: 7,
      precedence,
    });
    const form = (id, token, value) => ({
      id,
      spanLayerId: info.formLayer.id,
      tokens: [token],
      value,
      ...(stamp ? { metadata: stamp } : {}),
    });
    const got = JSON.parse(sent()).filter(([call]) => call.endsWith('bulkCreate'));
    assert.equal(
      JSON.stringify(got),
      JSON.stringify([
        ['tokens.bulkCreate', [row('new0', 0), row('new1', 1)]],
        ['spans.bulkCreate', [form('new2', 'new0', 'do'), form('new3', 'new1', 'g')]],
        [
          'spans.bulkCreate',
          [
            lemma('new4', info.lemmaLayer, 'new0', 'do'),
            lemma('new5', info.lemmaLayer, 'new1', 'g'),
          ],
        ],
      ]),
    );
  });
}

test('the first value on a word with no UD word sends the word with its place, and its lemma', async () => {
  const { doc, sent, info } = open((i) => {
    i.morphemeTokenLayer.tokens = [];
    for (const layer of i.spanLayers) layer.spans = [];
  });
  const text = info.textLayer.text.id;
  assert.equal(await doc.updateAnnotation(doc.sentences[0].tokens[1].token.id, 'upos', 'X'), true);
  assert.equal(
    JSON.stringify(JSON.parse(sent()).slice(0, 2)),
    JSON.stringify([
      [
        'tokens.bulkCreate',
        [
          {
            id: 'new0',
            tokenLayerId: info.morphemeTokenLayer.id,
            text,
            begin: 4,
            end: 7,
            precedence: 0,
          },
        ],
      ],
      ['spans.bulkCreate', [lemma('new1', info.lemmaLayer, 'new0', 'dog')]],
    ]),
  );
});

test('Discard deletes the predictions on a word form first, then lemma, UPOS, XPOS and features', async () => {
  const machine = stampInferred('service:test');
  const { doc, sent, info } = open((i) => {
    const token = i.morphemeTokenLayer.tokens[0].id;
    const names = ['form', 'lemma', 'upos', 'xpos', 'features'];
    for (const name of names) {
      i[`${name}Layer`].spans = [
        { id: `p-${name}`, tokens: [token], value: 'v', metadata: machine },
      ];
    }
  });
  assert.equal(await doc.discardTokens([info.morphemeTokenLayer.tokens[0].id]), true);
  assert.deepEqual(
    JSON.parse(sent()),
    ['form', 'lemma', 'upos', 'xpos', 'features'].map((name) => ['spans.delete', `p-${name}`]),
  );
  for (const layer of doc.layerInfo.spanLayers) assert.deepEqual(layer.spans, []);
});
