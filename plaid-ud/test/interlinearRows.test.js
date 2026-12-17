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
const withIgt = ({ glossed = true } = {}) => {
  const raw = rawDocFromConllu(INPUT, 'igt');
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
    m('m-s', dogs, 2, 's', 'suffix'),
    m('m-del', del, 1, 'del', 'stem'),
  ];
  layers.push({
    id: 'igt-morphemes',
    config: { plaid: { role: 'morpheme' } },
    tokens: morphemes,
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
