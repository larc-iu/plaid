// The contributor sweep (PROVAUDIT, gates): every write of UmrDocument runs
// on a document whose every node, edge and triple is machine-drafted, once
// as a contributor and once as a verifier, and every entity it writes is
// judged against the table below (plaid-ui's stampLedger.js, which igt's
// and ud's sweeps share, says what each word means). The table is the
// specification of what each write stamps. A write with no row fails.
// Every row runs again on a document whose every entity is a person's, where
// a verifier's write leaves no mark and a contributor's is theirs, unless
// its `person` says otherwise.
//
// UmrDocument declares no list of its writes, so they are read off it: each
// public method that is async or that queues a write or a confirmation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseUmrFile } from '../src/domain/format/umrFile.js';
import { planImport } from '../src/domain/umrImport.js';
import { UmrDocument } from '../src/domain/UmrDocument.js';
import { rawFromPlan } from './rawFromPlan.js';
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

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'umr',
  'english_umr-0001.umr',
);

const ANN = { id: 'ann@x.com', isAdmin: false }; // a contributor: her work is reviewed
const VERA = { id: 'vera@x.com', isAdmin: false }; // a verifier
const DRAFTED = { prov: 'inferred', provSource: 'service:umr-draft-llm' };
const PROJECT = {
  id: 'p',
  writers: [ANN.id, VERA.id],
  config: { plaid: { review: { users: [ANN.id] } } },
};

// A write refused on a person's document (nothing there to confirm).
const REFUSED = 'refused';

function fixture(person = false) {
  const plan = planImport(parseUmrFile(fs.readFileSync(FIXTURE, 'utf8')).sentences, []);
  const raw = rawFromPlan(plan);
  for (const tl of raw.textLayers) {
    for (const l of tl.tokenLayers) {
      for (const sl of l.spanLayers || []) {
        (sl.spans || []).forEach((s) => (s.metadata = { ...DRAFTED, ...s.metadata }));
        for (const rl of sl.relationLayers || []) {
          (rl.relations || []).forEach((r) => (r.metadata = { ...DRAFTED, ...r.metadata }));
        }
      }
    }
  }
  if (person) {
    // Every provenance key taken off: a person's document.
    const strip = (x) => {
      for (const k of PROVENANCE_KEYS) delete x.metadata?.[k];
    };
    for (const l of raw.textLayers[0].tokenLayers) {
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

// The word and sentence layers, and the layer of the tokens that anchor the
// nodes: a node's token is its place in the text, and carries no mark (its
// concept span does).
const substrateOf = (raw) =>
  new Set(
    raw.textLayers[0].tokenLayers
      .filter((l) => ['word', 'sentence'].includes(l.config?.plaid?.role) || l.config?.umr?.nodes)
      .map((l) => l.id),
  );

const byVar = (d, v) => [...d.graph.nodesById.values()].find((n) => n.var === v);
const secondEdge = (d) => [...byVar(d, 's1l').out].sort((a, b) => a.order - b.order)[1];
const firstTriple = (d) => d.sentence(1).triples[0];

// The root moves to s1l, whose concept is typed over, and a node is made:
// a verifier's text leaves no mark on either. s1c keeps its attribute, so
// nothing here is an edit that confirms.
const PENMAN = `(s1l / leave-02
    :ARG0 (s1c / country :wiki "Philippines")
    :purpose (s1q / quit-01))`;

const TABLE = {
  // Taking a vocabulary entry's new value needs an entry that changed:
  // test/entryChange.test.js holds what it stamps (the value edit stamp).
  takeEntryValue: {
    exempt: 'needs a lexicon entry that changed since the node took it: test/entryChange.test.js',
  },
  createNode: {
    run: (d) =>
      d.createNode({
        sentenceIndex: 1,
        concept: 'thing',
        parentId: byVar(d, 's1l').id,
        role: ':ARG2',
      }),
    contributor: C,
    verifier: PLAIN,
  },
  setConcept: {
    run: (d) => d.setConcept(byVar(d, 's1c').id, 'nation'),
    contributor: C,
    verifier: PLAIN,
  },
  // A node's other edits keep its concept and confirm it (PROVAUDIT C5,
  // left as it is).
  setVariable: {
    run: (d) => d.setVariable(byVar(d, 's1c').id, 's1zz'),
    contributor: C,
    verifier: CONFIRMED,
  },
  setAttrs: {
    run: (d) => d.setAttrs(byVar(d, 's1c').id, [{ rel: ':aspect', value: 'state' }]),
    contributor: C,
    verifier: CONFIRMED,
  },
  setAnchor: {
    run: (d) => d.setAnchor(byVar(d, 's1c').id, [d.sentence(1).words[3].id]),
    contributor: C,
    verifier: CONFIRMED,
  },
  createEdge: {
    run: (d) => d.createEdge(byVar(d, 's1l').id, byVar(d, 's1c').id, ':manner'),
    contributor: C,
    verifier: PLAIN,
  },
  setRole: {
    run: (d) => d.setRole(secondEdge(d).id, ':manner'),
    contributor: C,
    verifier: PLAIN,
  },
  shiftEdge: { run: (d) => d.shiftEdge(secondEdge(d).id, -1), contributor: C, verifier: CONFIRMED },
  deleteEdge: { run: (d) => d.deleteEdge(secondEdge(d).id), contributor: NONE, verifier: NONE },
  moveEdge: {
    run: (d) => d.moveEdge(secondEdge(d).id, byVar(d, 's1p').id),
    contributor: C,
    verifier: PLAIN,
  },
  deleteNode: { run: (d) => d.deleteNode(byVar(d, 's1n').id), contributor: NONE, verifier: NONE },
  setRoot: { run: (d) => d.setRoot(byVar(d, 's1c').id), contributor: C, verifier: CONFIRMED },
  confirmNode: {
    run: (d) => d.confirmNode(byVar(d, 's1c').id),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: REFUSED, verifier: REFUSED },
  },
  confirmSentence: {
    run: (d) => d.confirmSentence(1),
    contributor: C,
    verifier: CONFIRMED,
    person: { contributor: REFUSED, verifier: REFUSED },
  },
  // Nothing on a person's document is a machine's to discard.
  discardSentence: {
    run: (d) => d.discardSentence(1),
    contributor: CLEARED,
    verifier: CLEARED,
    person: { contributor: REFUSED, verifier: REFUSED },
  },
  createTriple: {
    run: (d) =>
      d.createTriple({ source: 'past-reference', target: byVar(d, 's1l').id, rel: ':before' }),
    contributor: C,
    verifier: PLAIN,
  },
  setTripleRelation: {
    run: (d) => d.setTripleRelation(firstTriple(d).id, ':after'),
    contributor: C,
    verifier: PLAIN,
  },
  deleteTriple: {
    run: (d) => d.deleteTriple(firstTriple(d).id),
    contributor: NONE,
    verifier: NONE,
  },
  applyPenman: { run: (d) => d.applyPenman(1, PENMAN), contributor: C, verifier: PLAIN },
};

// The reads reconcile makes first: nobody holds the lock, and the audit log
// records nothing in the window it asks about.
const READS = {
  'documents.checkLock': () => null,
  'documents.auditPage': () => ({ entries: [], nextCursor: null }),
};

function open(user, person) {
  let doc = null;
  const client = fakeClient({
    answer: ({ kind, args }) =>
      kind === 'documents.get' ? structuredClone(doc.raw) : READS[kind]?.(...args),
  });
  doc = new UmrDocument({ raw: fixture(person), client, project: PROJECT, user });
  doc._reload = async () => {};
  return { doc, client };
}

async function sweep(row, user, person = false) {
  const { doc, client } = open(user, person);
  const errors = [];
  doc.onError = (message) => errors.push(message);
  const before = entitiesOf(doc.raw);
  const result = await row.run(doc);
  await doc._writes.whenIdle();
  const role = user === ANN ? 'contributor' : 'verifier';
  const expected = person ? personExpected(row, role) : row[role];
  if (expected === REFUSED)
    return result === false && !client.requests.length ? [] : ['planned a write'];
  const problems =
    result === false || errors.length ? [`refused: ${errors.join('; ') || 'false'}`] : [];
  return problems.concat(
    judge({
      before,
      page: entitiesOf(doc.raw),
      server: ledger(before, sentOps(client.requests)),
      expected,
      substrate: substrateOf(doc.raw),
      me: ANN.id,
    }),
  );
}

const AsyncFunction = (async () => {}).constructor;

function writesOf(proto) {
  return Object.getOwnPropertyNames(proto).filter((name) => {
    if (name.startsWith('_') || name === 'constructor') return false;
    const fn = Object.getOwnPropertyDescriptor(proto, name).value;
    return (
      typeof fn === 'function' &&
      (fn instanceof AsyncFunction || /_queueWrite\(|this\._confirm\(/.test(fn.toString()))
    );
  });
}

test('the sweep has a row for every write of UmrDocument, and none for a write that is gone', () => {
  assert.deepEqual(Object.keys(TABLE).sort(), writesOf(UmrDocument.prototype).sort());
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
