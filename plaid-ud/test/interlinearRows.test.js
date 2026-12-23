// The read-only gloss line: another app's morphemes and their field values,
// laid under the UD words whose token they analyse, by the rule plaid-umr
// lays its lines under its words by. A multi-word token's words get nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';
import {
  glossBlockHeight,
  interlinearChars,
  interlinearMemo,
  keptInterlinear,
} from '../src/domain/interlinearRows.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';

const hasInterlinear = (byRow) => [...byRow.values()].some(Boolean);

// "dogs del bark": `del` is a multi-word token of two words (de + el).
const INPUT = [
  '# text = dogs del bark',
  '1\tdogs\tdog\tNOUN\t_\t_\t4\tnsubj\t_\t_',
  '2-3\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
  '2\tde\tde\tADP\t_\t_\t4\tcase\t_\t_',
  '3\tel\tel\tDET\t_\t_\t4\tdet\t_\t_',
  '4\tbark\tbark\tVERB\t_\t_\t0\troot\t_\t_',
].join('\n');

// IGT's analysis of the same tokens: a morpheme layer (role morpheme) beside
// UD's words, two morpheme glosses in two languages and a word gloss.
const withIgt = ({ glossed = true, input = INPUT } = {}) => {
  const raw = rawDocFromConllu(input, 'igt');
  const layers = raw.textLayers[0].tokenLayers;
  const words = [...layers.find((l) => l.config.plaid.role === 'word').tokens].sort(
    (a, b) => a.begin - b.begin,
  );
  const [dogs, del, bark] = words;
  const m = (id, word, precedence, form, morphType) => ({
    id,
    begin: word.begin,
    end: word.end,
    precedence,
    metadata: { form, morphType },
  });
  const morphemes = [
    m('m-dog', dogs, 1, 'dog', 'stem'),
    m('m-s', dogs, 2, 's', null),
    m('m-del', del, 1, 'del', 'stem'),
  ];
  layers.push({
    id: 'igt-morphemes',
    config: { plaid: { role: 'morpheme' } },
    tokens: morphemes,
    // The suffix is linked to an entry, which says what it is: its token
    // stores no morph type of its own.
    vocabs: [{ id: 'voc', vocabLinks: [{ tokens: ['m-s'], vocabItem: { id: 'e-s' } }] }],
    spanLayers: [
      {
        id: 'gloss-en',
        name: 'Gloss (en)',
        config: { igt: { scope: 'Morpheme', lang: 'eng' } },
        spans: glossed
          ? [
              { id: 's1', tokens: ['m-dog'], value: 'dog' },
              { id: 's2', tokens: ['m-s'], value: 'PL' },
              { id: 's3', tokens: ['m-del'], value: 'of.the' },
            ]
          : [],
      },
      {
        id: 'gloss-fr',
        name: 'Gloss (fr)',
        config: { igt: { scope: 'Morpheme', lang: 'fra' } },
        spans: glossed ? [{ id: 's4', tokens: ['m-dog'], value: 'chien' }] : [],
      },
    ],
  });
  const wordLayer = layers.find((l) => l.config.plaid.role === 'word');
  wordLayer.spanLayers = [
    {
      id: 'word-gloss',
      name: 'Word gloss',
      config: { igt: { scope: 'Word' } },
      spans: glossed ? [{ id: 's5', tokens: [bark.id], value: 'bark' }] : [],
    },
    // A layer a script hung on the words, declaring no scope: not a field.
    {
      id: 'script-notes',
      name: 'Notes',
      config: { script: { notes: true } },
      spans: [{ id: 's7', tokens: [dogs.id], value: 'checked' }],
    },
  ];
  return raw;
};

const glossOf = (doc) => doc.interlinear.get(doc.sentences[0].id);

test('the layer info finds the morphemes by role and every field that is not UD’s', () => {
  const info = getUdLayerInfo(withIgt());
  assert.equal(info.igtMorphemeLayer.id, 'igt-morphemes');
  assert.deepEqual(
    info.glossLayers.map((g) => [g.layer.id, g.scope]),
    [
      ['word-gloss', 'word'],
      ['gloss-en', 'morpheme'],
      ['gloss-fr', 'morpheme'],
    ],
  );
  assert.ok(info.isConfigured, 'the IGT layers change nothing about the UD set-up');
});

test('each line lies under the word of its token, and a multi-word token’s words get nothing', () => {
  const doc = new ConlluDocument({ raw: withIgt() });
  const gloss = glossOf(doc);
  assert.deepEqual(
    doc.sentences[0].tokens.map((e) => e.tokenForm),
    ['dogs', 'de', 'el', 'bark'],
  );
  // dogs is the first IGT word, de and el share a token so get nothing, bark
  // is the second.
  assert.deepEqual(gloss.columns, [0, -1, -1, 1]);
  assert.deepEqual(
    gloss.lines.map((l) => [l.kind, l.layer?.id ?? null, l.perWord]),
    [
      ['word', 'word-gloss', [['_'], ['bark']]],
      ['forms', null, [['dog', 's'], ['bark']]],
      ['morpheme', 'gloss-en', [['dog', 'PL'], ['_']]],
      ['morpheme', 'gloss-fr', [['chien', '_'], ['_']]],
    ],
  );
  assert.deepEqual(gloss.joiners, [['', '-'], []]);
  assert.ok(hasInterlinear(doc.interlinear));
});

test('a document with no IGT layers has no line', () => {
  const doc = new ConlluDocument({ raw: rawDocFromConllu(INPUT, 'plain') });
  assert.equal(doc.interlinear.size, 0);
  assert.equal(hasInterlinear(doc.interlinear), false);
});

test('a sentence whose fields and forms say nothing has no line', () => {
  const raw = withIgt({ glossed: false });
  raw.textLayers[0].tokenLayers.find((l) => l.id === 'igt-morphemes').tokens = [];
  const doc = new ConlluDocument({ raw });
  assert.equal(glossOf(doc), null);
  assert.equal(hasInterlinear(doc.interlinear), false);
});

test('a sentence keeps its line while what it reads is the same', () => {
  const raw = withIgt();
  const info = getUdLayerInfo(raw);
  const doc = new ConlluDocument({ raw });
  const memo = interlinearMemo();
  const body = info.textLayer.text.body;
  const first = keptInterlinear(body, info, doc.sentences, memo).get(doc.sentences[0].id);
  const again = keptInterlinear(body, info, doc.sentences, memo).get(doc.sentences[0].id);
  assert.equal(again, first);
  const glossEn = info.glossLayers.find((g) => g.layer.id === 'gloss-en').layer;
  glossEn.spans = [...glossEn.spans, { id: 's6', tokens: ['m-del'], value: 'from' }];
  const changed = keptInterlinear(body, info, doc.sentences, memo).get(doc.sentences[0].id);
  assert.notEqual(changed, first);
});

test('the width and height of the line', () => {
  const gloss = glossOf(new ConlluDocument({ raw: withIgt() }));
  // dog-s over dog-PL and chien: the widest of each morpheme, "chien" and
  // "PL", and the joint between them.
  assert.equal(interlinearChars(gloss, 0), 8);
  assert.equal(interlinearChars(gloss, -1), 0);
  // A Chinese, Japanese or Korean character takes the room of two.
  const wide = { lines: [{ kind: 'word', perWord: [['食べる']] }], joiners: [] };
  assert.equal(interlinearChars(wide, 0), 6);
  assert.equal(glossBlockHeight(gloss), 4 * 18 + 6);
  assert.equal(glossBlockHeight(null), 28);
});

test('opening the document writes nothing for the line', () => {
  let writes = 0;
  const client = new Proxy({}, { get: () => () => writes++ });
  const doc = new ConlluDocument({ raw: withIgt(), client });
  assert.ok(glossOf(doc));
  assert.equal(writes, 0);
});

test('a layer that declares no scope is not read as a field', () => {
  const info = getUdLayerInfo(withIgt());
  assert.ok(!info.glossLayers.some((g) => g.layer.id === 'script-notes'));
});

const ENTRY_TYPES = new Map([['e-s', 'enclitic']]);

test('a morpheme linked to an entry joins by the entry’s morph type', () => {
  assert.deepEqual(glossOf(new ConlluDocument({ raw: withIgt() })).joiners[0], ['', '-']);
  const doc = new ConlluDocument({ raw: withIgt(), entryTypes: ENTRY_TYPES });
  assert.deepEqual(glossOf(doc).joiners[0], ['', '=']);
});

test('the entries’ types are read from the vocabularies, once, and nothing is written', async () => {
  const calls = [];
  const client = {
    vocabLayers: {
      get: async (id, withItems) => {
        calls.push([id, withItems]);
        return { id, items: [{ id: 'e-s', form: 'ni', metadata: { morphType: 'enclitic' } }] };
      },
    },
  };
  const doc = new ConlluDocument({ raw: withIgt(), client, project: { vocabs: [{ id: 'voc' }] } });
  assert.deepEqual(glossOf(doc).joiners[0], ['', '-']);
  await doc.loadEntryTypes();
  await doc.loadEntryTypes();
  assert.deepEqual(calls, [['voc', true]]);
  assert.deepEqual(glossOf(doc).joiners[0], ['', '=']);
});

test('a document with no morphemes of another app reads no vocabulary', async () => {
  const client = { vocabLayers: { get: () => assert.fail('read a vocabulary') } };
  const doc = new ConlluDocument({
    raw: rawDocFromConllu(INPUT, 'plain'),
    client,
    project: { vocabs: [{ id: 'voc' }] },
  });
  assert.equal(await doc.loadEntryTypes(), null);
});

test('a line keeps its place in a sentence it leaves empty, and a line empty everywhere has none', () => {
  // A second sentence, "cats", where only the French gloss says anything.
  const input = `${INPUT}\n\n# text = cats\n1\tcats\tcat\tNOUN\t_\t_\t0\troot\t_\t_`;
  const raw = withIgt({ input });
  const layers = raw.textLayers[0].tokenLayers;
  const cats = layers
    .find((l) => l.config.plaid.role === 'word')
    .tokens.find((t) => t.begin === raw.textLayers[0].text.body.indexOf('cats'));
  const igt = layers.find((l) => l.id === 'igt-morphemes');
  igt.tokens.push({ id: 'm-cat', begin: cats.begin, end: cats.end, precedence: 1, metadata: {} });
  igt.spanLayers[1].spans.push({ id: 's8', tokens: ['m-cat'], value: 'chat' });
  igt.spanLayers.push({
    id: 'unused',
    name: 'Unused',
    config: { igt: { scope: 'Morpheme' } },
    spans: [],
  });
  const doc = new ConlluDocument({ raw });
  const second = doc.interlinear.get(doc.sentences[1].id);
  assert.deepEqual(
    second.lines.map((l) => [l.key, l.perWord]),
    [
      ['word-gloss', [['_']]],
      ['forms', [['cats']]],
      ['gloss-en', [['_']]],
      ['gloss-fr', [['chat']]],
    ],
  );
  assert.ok(!glossOf(doc).lines.some((l) => l.key === 'unused'));
});
