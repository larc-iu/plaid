// The contributor sweep (PROVAUDIT, gates): every write of ConlluDocument
// runs on a document whose every entity is machine-made, once as a
// contributor and once as a verifier, and every entity it writes is judged
// against the table below (plaid-ui's stampLedger.js, which igt's and umr's
// sweeps share, says what each word means). The table is the specification
// of what each write stamps. A write with no row fails.
//
// A row is `run` (the write), `contributor` and `verifier` (what it stamps
// for each: C, CONFIRMED, PLAIN, NONE or CLEARED), `writes` (entities it
// must stamp, or a function of the document that names them), and `person`
// (what it stamps on a person's document, where that is not the
// contributor's own word or, for a verifier, no mark), or `exempt` with why
// it is not run. Every row runs on the machine document and on one whose
// every entity is a person's. Several rows may run one write: "name (case)".
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';
import { fakeClient } from '../../plaid-client-js/src/testing.js';
import { PROVENANCE_KEYS } from '../../plaid-client-js/src/provenance.js';
import {
  C,
  CLEARED,
  CONFIRMED,
  NONE,
  PLAIN,
  entitiesOf,
  judge,
  ledger,
  sentOps,
} from '../../plaid-ui/src/test/stampLedger.js';

const ANN = { id: 'ann@x.com', isAdmin: false }; // a contributor: her work is reviewed
const VERA = { id: 'vera@x.com', isAdmin: false }; // a verifier
const MACHINE = { prov: 'inferred', provSource: 'service:stanza-parser', provProb: 0.7 };
const PROJECT = {
  id: 'p',
  writers: [ANN.id, VERA.id],
  config: { plaid: { review: { users: [ANN.id] } } },
};

// "del perro ladra" and "Sí": "del" is two syntactic words, de and el.
// Every token, span and relation machine-made.
const INPUT = [
  '# text = del perro ladra',
  '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
  '1\tde\tde\tADP\t_\t_\t3\tcase\t_\t_',
  '2\tel\tel\tDET\t_\tDefinite=Def|PronType=Art\t3\tdet\t_\t_',
  '3\tperro\tperro\tNOUN\tNN\tGender=Masc|Number=Sing\t4\tnsubj\t_\t_',
  '4\tladra\tladrar\tVERB\t_\t_\t0\troot\t_\t_',
  '',
  '# text = Sí',
  '1\tSí\tsí\tINTJ\t_\t_\t0\troot\t_\t_',
].join('\n');

function fixture() {
  const raw = rawDocFromConllu(INPUT, 'sweep', { enhanced: true });
  const stamp = (x) => (x.metadata = { ...(x.metadata || {}), ...MACHINE });
  for (const tl of raw.textLayers) {
    for (const l of tl.tokenLayers) {
      l.tokens.forEach(stamp);
      for (const sl of l.spanLayers || []) {
        (sl.spans || []).forEach(stamp);
        for (const rl of sl.relationLayers || []) (rl.relations || []).forEach(stamp);
      }
    }
  }
  return raw;
}

const SUBSTRATE = new Set(['sentence-layer', 'word-layer', 'morpheme-layer']);

// Ids read off the document as it loads.
const words = (d) => d.layerInfo.morphemeTokenLayer.tokens;
const word = (d, text) => {
  const body = d.layerInfo.textLayer.text.body;
  return words(d).find((t) => body.slice(t.begin, t.end) === text);
};
const span = (d, layer, text) =>
  d.layerInfo[layer].spans.find((s) => s.tokens[0] === word(d, text).id);
const lemma = (d, value) => d.layerInfo.lemmaLayer.spans.find((s) => s.value === value);
const relation = (d, value) => d.layerInfo.relationLayer.relations.find((r) => r.value === value);
const sentence = (d) => d.layerInfo.sentenceTokenLayer.tokens[0];

const TABLE = {
  setDocumentMetadata: {
    run: (d) => d.setDocumentMetadata('note', 'x'),
    contributor: NONE,
    verifier: NONE,
  },
  // A sentence's own metadata is a key of the sentence token, which carries
  // the tokenizer's mark, not the key's.
  setSentenceMetadata: {
    run: (d) => d.setSentenceMetadata(sentence(d).id, 'note', 'x'),
    contributor: NONE,
    verifier: NONE,
  },
  saveText: {
    exempt:
      'a text edit: the words it makes are judged by tokenize and createWord, its stamps by textSaveMerge.test.js',
  },
  tokenize: {
    exempt: 'refused on a document that has words: what it makes is judged by createWord',
  },
  clearTokens: { run: (d) => d.clearTokens(), contributor: NONE, verifier: NONE },
  // A split of a marked sentence stamps both halves (the reshape rule).
  'toggleSentenceBoundary (split)': {
    run: (d) => d.toggleSentenceBoundary(word(d, 'perro').begin),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: PLAIN },
  },
  // The new words' Form values are the writer's, their lemmas the lemma
  // rule's (rule:lemma-from-form, an in-page machine writer).
  // The survivor takes the mark of the sentence that most needs review, and
  // the writer's stamp (the reshape rule, PROVAUDIT B1).
  'toggleSentenceBoundary (merge)': {
    run: (d) => d.toggleSentenceBoundary(d.layerInfo.sentenceTokenLayer.tokens[1].begin),
    writes: (d) => [d.layerInfo.sentenceTokenLayer.tokens[0].id],
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: PLAIN },
  },
  setWordMorphemes: {
    rules: ['rule:lemma-from-form'],
    run: (d) =>
      d.setWordMorphemes(
        d.layerInfo.wordTokenLayer.tokens.find((w) => w.begin === word(d, 'perro').begin),
        ['per', 'ro'],
      ),
    contributor: C,
    verifier: PLAIN,
  },
  deleteWord: { run: (d) => d.deleteWord(word(d, 'ladra').id), contributor: NONE, verifier: NONE },
  // Made over "ladra" once its word is deleted: the new word and syntactic
  // word carry no mark, and its lemma is the lemma rule's.
  createWord: {
    rules: ['rule:lemma-from-form'],
    run: async (d) => {
      const { begin, end } = word(d, 'ladra');
      await d.deleteWord(word(d, 'ladra').id);
      await d._writes.whenIdle();
      return d.createWord(begin, end, d.layerInfo.textLayer.text.body);
    },
    contributor: NONE,
    verifier: NONE,
  },
  updateAnnotation: {
    run: (d) => d.updateAnnotation(word(d, 'perro').id, 'upos', 'PROPN'),
    contributor: C,
    verifier: PLAIN,
  },
  deleteFeature: {
    run: (d) => d.deleteFeature(span(d, 'featuresLayer', 'perro').id),
    contributor: NONE,
    verifier: NONE,
  },
  createRelation: {
    run: (d) => d.createRelation(lemma(d, 'ladrar').id, lemma(d, 'de').id, 'obl'),
    contributor: C,
    verifier: PLAIN,
  },
  createEnhancedRelation: {
    run: (d) => d.createEnhancedRelation(lemma(d, 'ladrar').id, lemma(d, 'de').id, 'obl'),
    contributor: C,
    verifier: PLAIN,
  },
  // Leaving an edge out makes a suppressor, a new relation: a verifier's
  // carries no mark.
  setRelationSuppressed: {
    run: (d) => d.setRelationSuppressed(relation(d, 'det').id, true),
    contributor: C,
    verifier: PLAIN,
  },
  updateRelation: {
    run: (d) => d.updateRelation(relation(d, 'det').id, 'nmod'),
    contributor: C,
    verifier: PLAIN,
  },
  deleteRelation: {
    run: (d) => d.deleteRelation(relation(d, 'det').id),
    contributor: NONE,
    verifier: NONE,
  },
  confirmTokens: {
    run: (d) => d.confirmTokens([word(d, 'perro').id]),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: NONE, verifier: NONE },
  },
  // The machine values go, and what is kept loses its mark.
  discardTokens: {
    run: (d) => d.discardTokens([word(d, 'perro').id]),
    contributor: CLEARED,
    verifier: CLEARED,
  },
};

// The fixture with every provenance key taken off: a person's document.
function personal(raw) {
  const strip = (x) => {
    for (const k of PROVENANCE_KEYS) delete x.metadata?.[k];
  };
  for (const tl of raw.textLayers) {
    for (const l of tl.tokenLayers) {
      l.tokens.forEach(strip);
      for (const sl of l.spanLayers || []) {
        (sl.spans || []).forEach(strip);
        for (const rl of sl.relationLayers || []) (rl.relations || []).forEach(strip);
      }
    }
  }
  return raw;
}

// What a row expects on the person's document: its `person` word for the
// role, else a contributor's own word, and for a verifier no mark.
function personExpected(row, role) {
  if (row.person?.[role]) return row.person[role];
  if (role === 'contributor') return row.contributor;
  return [C, CONFIRMED].includes(row.verifier) ? PLAIN : row.verifier;
}

function open(user, person) {
  let doc = null;
  const client = fakeClient({
    answer: ({ kind }) => (kind === 'documents.get' ? structuredClone(doc.raw) : undefined),
  });
  const raw = person ? personal(fixture()) : fixture();
  doc = new ConlluDocument({ raw, client, project: PROJECT, user });
  return { doc, client };
}

async function sweep(row, user, person = false) {
  const { doc, client } = open(user, person);
  const errors = [];
  doc.onError = (message) => errors.push(message);
  const before = entitiesOf(doc.raw);
  const role = user === ANN ? 'contributor' : 'verifier';
  const expected = person ? personExpected(row, role) : row[role];
  // The entities a row names are written on the machine document.
  const writes = person
    ? []
    : typeof row.writes === 'function'
      ? row.writes(doc)
      : (row.writes?.[role] ?? row.writes);
  const result = await row.run(doc);
  await doc._writes.whenIdle();
  const problems =
    result === false || errors.length ? [`refused: ${errors.join('; ') || 'false'}`] : [];
  return problems.concat(
    judge({
      before,
      page: entitiesOf(doc.raw),
      server: ledger(before, sentOps(client.requests)),
      expected,
      writes: Array.isArray(writes) ? writes : [],
      substrate: SUBSTRATE,
      me: ANN.id,
      rules: row.rules,
    }),
  );
}

test('the sweep has a row for every write of ConlluDocument, and none for a write that is gone', () => {
  const named = new Set(Object.keys(TABLE).map((k) => k.replace(/ \(.*\)$/, '')));
  assert.deepEqual([...named].sort(), [...ConlluDocument.WRITES].sort());
});

for (const [name, row] of Object.entries(TABLE)) {
  if (row.exempt) continue;
  test(`${name}, as a contributor`, async () => assert.deepEqual(await sweep(row, ANN), []));
  test(`${name}, as a verifier`, async () => assert.deepEqual(await sweep(row, VERA), []));
  test(`${name}, as a contributor, on a person's document`, async () =>
    assert.deepEqual(await sweep(row, ANN, true), []));
  test(`${name}, as a verifier, on a person's document`, async () =>
    assert.deepEqual(await sweep(row, VERA, true), []));
}
