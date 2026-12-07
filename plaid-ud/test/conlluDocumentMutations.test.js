// Exemplar tests for ConlluDocument's optimistic-mutation discipline, run
// offline against a stub client (see CLAUDE.md "Patterns to follow"):
//   - updates/deletes patch the LOCAL document BEFORE awaiting the server, so
//     the UI never flashes a stale value during the round trip;
//   - on a server failure, the write queue reverts by refetching the document.
// The raw document comes from test/helpers/rawDoc.js; the client is a plain
// object with just the methods the mutation under test calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';
import { withOps, batchOf } from './helpers/stubClient.js';

const INPUT = [
  '# text = del perro',
  '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
  '1\tde\tde\tADP\t_\t_\t3\tcase\t_\t_',
  '2\tel\tel\tDET\t_\tDefinite=Def|PronType=Art\t3\tdet\t_\t_',
  '3\tperro\tperro\tNOUN\tNN\tGender=Masc|Number=Sing\t0\troot\t0:root\t_',
].join('\n');

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const relationValue = (doc, relationId) =>
  doc.layerInfo.relationLayer.relations.find((r) => r.id === relationId)?.value;

test('updateRelation patches locally BEFORE the server responds', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const server = deferred();
  const client = { relations: { update: () => server.promise } };
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  const pending = doc.updateRelation(rel.id, 'nsubj');

  // The optimistic patch is synchronous: the new value is visible while the
  // server call is still in flight.
  assert.equal(relationValue(doc, rel.id), 'nsubj');
  assert.equal(doc.isSaving, true);

  server.resolve({});
  assert.equal(await pending, true);
  assert.equal(relationValue(doc, rel.id), 'nsubj');
  assert.equal(doc.isSaving, false);
  assert.equal(doc.error, '');
});

test('updateRelation reverts via reload when the server rejects', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const pristine = structuredClone(raw);
  const client = {
    relations: {
      update: async () => {
        throw new Error('boom');
      },
    },
    // The queue's failure path refetches the document; serve the pristine copy.
    documents: { get: async () => structuredClone(pristine) },
  };
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  assert.equal(await doc.updateRelation(rel.id, 'nsubj'), false);

  assert.equal(relationValue(doc, rel.id), 'det'); // reverted
  assert.match(doc.error, /Failed to update relation/);
  assert.equal(doc.isSaving, false);
});

// --- Provenance: a human edit of a machine-made annotation verifies it -------
// (write contract rule 3: the edit also stamps provConfirmed, in one atomic
// batch with the value update, and the optimistic patch carries both).

const provClient = () => {
  const calls = [];
  const client = {
    calls,
    spans: {
      update: (id, value) => {
        calls.push(['spans.update', id, value]);
      },
      patchMetadata: (id, body) => {
        calls.push(['spans.patchMetadata', id, body]);
      },
    },
    relations: {
      update: (id, value) => {
        calls.push(['relations.update', id, value]);
      },
      patchMetadata: (id, body) => {
        calls.push(['relations.patchMetadata', id, body]);
      },
      delete: (id) => {
        calls.push(['relations.delete', id]);
      },
    },
  };
  client.spans.delete = (id) => {
    calls.push(['spans.delete', id]);
  };
  client.spans.create = (layerId, tokens, value, metadata) => {
    calls.push(['spans.create', layerId, tokens, value, metadata]);
    return { id: `new-${value}` };
  };
  // A batch: its writes queue and land together, which is what the ['submit']
  // entry at the end of `calls` shows.
  client.batched = async (fn) => {
    const b = batchOf(client);
    try {
      await fn(b);
    } catch (e) {
      b.abort();
      throw e;
    }
    const results = await b.submit();
    calls.push(['submit']);
    return results;
  };
  return client;
};

// The owner's ruling of 2026-12-07: a verifier's new value is theirs, every
// provenance key gone. The same value typed again still confirms it.
test('a new value typed over a machine-made annotation makes it plain (batched update + patchMetadata)', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const span = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  span.metadata = { prov: 'inferred', provSource: 'service:stanza-parser' };

  assert.equal(await doc.updateAnnotation(span.tokens[0], 'upos', 'PROPN'), true);
  assert.deepEqual(
    client.calls.map((c) => c[0]),
    ['spans.update', 'spans.patchMetadata', 'submit'],
  );
  assert.deepEqual(client.calls[1][2], [
    { op: 'delete', path: ['prov'] },
    { op: 'delete', path: ['provSource'] },
  ]);

  // The optimistic patch carries value AND plain metadata together.
  const after = doc.layerInfo.uposLayer.spans.find((s) => s.id === span.id);
  assert.equal(after.value, 'PROPN');
  assert.deepEqual(after.metadata ?? {}, {});
});

test('the same value typed again over a machine-made annotation confirms it', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const span = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  span.metadata = { prov: 'inferred', provSource: 'service:stanza-parser' };

  assert.equal(await doc.updateAnnotation(span.tokens[0], 'upos', 'NOUN'), true);
  assert.deepEqual(client.calls[1][2], [{ op: 'set', path: ['provConfirmed'], value: true }]);
  const after = doc.layerInfo.uposLayer.spans.find((s) => s.id === span.id);
  assert.equal(after.metadata.provConfirmed, true);
  assert.equal(after.metadata.provSource, 'service:stanza-parser'); // origin kept
});

// Core stores every string composed (NFC), so the value held typed again
// decomposed is the same value, and it confirms (REV-PROVEDIT-1).
const NFC_E = 'caf' + String.fromCodePoint(0xe9);
const NFD_E = 'cafe' + String.fromCodePoint(0x301);
test('the same value typed again in another Unicode form confirms it, a lemma, a feature and a label', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });
  const MACH = { prov: 'inferred', provSource: 'service:stanza-parser' };
  const CONFIRM = [{ op: 'set', path: ['provConfirmed'], value: true }];
  const patches = () => client.calls.filter((c) => /patchMetadata/.test(c[0])).map((c) => c[2]);

  const lemma = doc.layerInfo.lemmaLayer.spans.find((s) => s.value);
  lemma.value = NFC_E;
  lemma.metadata = { ...MACH };
  assert.equal(await doc.updateAnnotation(lemma.tokens[0], 'lemma', NFD_E), true);
  assert.deepEqual(patches(), [CONFIRM]);

  const feat = doc.layerInfo.featuresLayer.spans.find((s) => s.value === 'Gender=Masc');
  feat.value = `Gender=${NFC_E}`;
  feat.metadata = { ...MACH };
  assert.equal(await doc.updateAnnotation(feat.tokens[0], 'features', `Gender=${NFD_E}`), true);
  assert.deepEqual(patches(), [CONFIRM, CONFIRM]);

  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  rel.value = `det:${NFC_E}`;
  rel.metadata = { ...MACH };
  assert.equal(await doc.updateRelation(rel.id, `det:${NFD_E}`), true);
  assert.deepEqual(patches(), [CONFIRM, CONFIRM, CONFIRM]);
});

test('editing a human annotation stays a plain update (no metadata write)', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const span = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  assert.equal(await doc.updateAnnotation(span.tokens[0], 'upos', 'PROPN'), true);
  assert.deepEqual(
    client.calls.map((c) => c[0]),
    ['spans.update'],
  );
});

// A FEATS cell is a chip input, so "re-typing the value that is already there"
// is a second write of the same Key=Value. It confirms the span that holds it
// rather than adding a second chip: the token's feature set is keyed by the
// half before the '=', and a write of an existing key lands on that span.
test('re-typing a feature already on the word confirms it and adds no second span', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const feat = doc.layerInfo.featuresLayer.spans.find((s) => s.value === 'Gender=Masc');
  feat.metadata = { prov: 'inferred', provSource: 'service:stanza-parser' };
  const before = doc.layerInfo.featuresLayer.spans.length;

  assert.equal(await doc.updateAnnotation(feat.tokens[0], 'features', 'Gender=Masc'), true);
  assert.deepEqual(
    client.calls.map((c) => c[0]),
    ['spans.update', 'spans.patchMetadata', 'submit'],
  );
  assert.deepEqual(client.calls[1][2], [{ op: 'set', path: ['provConfirmed'], value: true }]);
  assert.equal(doc.layerInfo.featuresLayer.spans.length, before);
  const after = doc.layerInfo.featuresLayer.spans.find((s) => s.id === feat.id);
  assert.equal(after.value, 'Gender=Masc');
  assert.equal(after.metadata.provConfirmed, true);
  assert.equal(after.metadata.provSource, 'service:stanza-parser');
});

// The rule is about the KEY, not the pair: the write lands on whichever span
// already holds `Gender=`, whatever its value. Nothing above can fail on that
// (matching the whole value would pass those too), so this is the case that
// holds it: a different value for a key the word already carries.
test('a new value for a key the word already has overwrites that span', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const feat = doc.layerInfo.featuresLayer.spans.find((s) => s.value === 'Gender=Masc');
  const before = doc.layerInfo.featuresLayer.spans.length;

  assert.equal(await doc.updateAnnotation(feat.tokens[0], 'features', 'Gender=Fem'), true);
  assert.deepEqual(client.calls, [['spans.update', feat.id, 'Gender=Fem']]);
  assert.equal(doc.layerInfo.featuresLayer.spans.length, before);
  assert.equal(doc.layerInfo.featuresLayer.spans.find((s) => s.id === feat.id).value, 'Gender=Fem');
  // And the word is left with one Gender, not two.
  const onWord = doc.layerInfo.featuresLayer.spans.filter((s) => s.tokens.includes(feat.tokens[0]));
  assert.deepEqual(onWord.map((s) => s.value).sort(), ['Gender=Fem', 'Number=Sing']);
});

// And the name is read with its whitespace trimmed off, wherever the writer
// put it. A typed `Gender =Fem` used to key on the name `Gender `, which
// matched no span, so the word ended up carrying two genders.
test('a pair typed with a stray space lands on the span that holds its name', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const feat = doc.layerInfo.featuresLayer.spans.find((s) => s.value === 'Gender=Masc');
  const before = doc.layerInfo.featuresLayer.spans.length;

  assert.equal(await doc.updateAnnotation(feat.tokens[0], 'features', 'Gender =Fem'), true);
  // The trimmed pair is what is written, not the text as typed.
  assert.deepEqual(client.calls, [['spans.update', feat.id, 'Gender=Fem']]);
  assert.equal(doc.layerInfo.featuresLayer.spans.length, before);
  assert.equal(doc.layerInfo.featuresLayer.spans.find((s) => s.id === feat.id).value, 'Gender=Fem');
  const onWord = doc.layerInfo.featuresLayer.spans.filter((s) => s.tokens.includes(feat.tokens[0]));
  assert.deepEqual(onWord.map((s) => s.value).sort(), ['Gender=Fem', 'Number=Sing']);
});

// The guard sits on the write, not only in the cell, so every path that reaches
// updateAnnotation is held to it.
test('a feature the CoNLL-U column could not spell is not written', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const feat = doc.layerInfo.featuresLayer.spans.find((s) => s.value === 'Gender=Masc');
  const before = doc.layerInfo.featuresLayer.spans.length;

  assert.equal(await doc.updateAnnotation(feat.tokens[0], 'features', 'Gender=Fem Masc'), false);
  assert.match(doc.error, /spaces/);
  assert.deepEqual(client.calls, []);

  doc.clearError();
  assert.equal(await doc.updateAnnotation(feat.tokens[0], 'features', 'Gender'), false);
  assert.match(doc.error, /Key=Value/);
  assert.deepEqual(client.calls, []);
  assert.equal(doc.layerInfo.featuresLayer.spans.length, before);
});

// H17-1: several pairs joined by `|` are refused at the write, so none is
// stored inside another's value.
test('a FEATS bundle is not written as one feature', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const feat = doc.layerInfo.featuresLayer.spans.find((s) => s.value === 'Gender=Masc');
  const before = doc.layerInfo.featuresLayer.spans.length;
  assert.equal(
    await doc.updateAnnotation(feat.tokens[0], 'features', 'Case=Nom|Gender=Fem'),
    false,
  );
  assert.match(doc.error, /\|/);
  assert.deepEqual(client.calls, []);
  assert.equal(doc.layerInfo.featuresLayer.spans.length, before);
});

// H17-3: CoNLL-U spells no space in UPOS, XPOS or DEPREL, so every write of
// one is refused before anything is sent, as a spaced feature is.
test('a UPOS, XPOS or relation with a space inside is not written', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });
  const perro = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN').tokens[0];
  const lemmaOf = (v) => doc.layerInfo.lemmaLayer.spans.find((s) => s.value === v).id;
  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  const refusals = [
    [() => doc.updateAnnotation(perro, 'upos', 'PROP N'), /UPOS value cannot contain spaces/],
    [() => doc.updateAnnotation(perro, 'xpos', 'VB D'), /XPOS value cannot contain spaces/],
    [() => doc.updateRelation(rel.id, 'nsubj pass'), /relation cannot contain spaces/],
    [
      () => doc.createRelation(lemmaOf('perro'), lemmaOf('de'), 'nsubj pass'),
      /relation cannot contain spaces/,
    ],
    [
      () => doc.createEnhancedRelation(lemmaOf('perro'), lemmaOf('de'), 'nsubj pass'),
      /relation cannot contain spaces/,
    ],
  ];
  for (const [write, message] of refusals) {
    doc.clearError();
    assert.equal(await write(), false);
    assert.match(doc.error, message);
  }
  assert.deepEqual(client.calls, []);
  assert.equal(doc.layerInfo.uposLayer.spans.find((s) => s.tokens[0] === perro).value, 'NOUN');
  assert.equal(rel.value, 'det');
  // A lemma or a form may hold a space.
  doc.clearError();
  assert.equal(await doc.updateAnnotation(perro, 'lemma', 'el perro'), true);
});

// REV-HFU-5: the rule is for a value a person writes. A value already stored
// with a space (an import, the assistant) can still be verified by picking it,
// and a new head keeps the stored label, as the closed lists do.
test('a stored value with a space is not refused when it is not being changed', async () => {
  const raw = rawDocFromConllu(
    [
      '# text = del perro',
      '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
      '1\tde\tde\tADP\t_\t_\t3\tcase\t_\t_',
      '2\tel\tel\tDET\t_\t_\t3\tdet x\t_\t_',
      '3\tperro\tperro\tPROP N\tNN\t_\t0\troot\t_\t_',
    ].join('\n'),
    'mut-doc',
  );
  const calls = [];
  const record = (name) => () => {
    calls.push(name);
    return { id: `new-${calls.length}` };
  };
  const client = {
    spans: { update: record('spans.update'), patchMetadata: record('spans.patchMetadata') },
    relations: {
      update: record('relations.update'),
      patchMetadata: record('relations.patchMetadata'),
      create: record('relations.create'),
      delete: record('relations.delete'),
      setSource: record('relations.setSource'),
    },
  };
  const doc = new ConlluDocument({ raw, client: withOps(client) });
  const perro = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'PROP N').tokens[0];
  const lemmaOf = (v) => doc.layerInfo.lemmaLayer.spans.find((s) => s.value === v).id;
  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det x');
  assert.equal(await doc.updateAnnotation(perro, 'upos', 'PROP N'), true);
  assert.equal(await doc.updateRelation(rel.id, 'det x'), true);
  // A new head for el, keeping its label.
  assert.equal(await doc.createRelation(lemmaOf('de'), lemmaOf('el'), 'det x'), true);
  assert.equal(doc.error, '');
  // A changed value is still refused.
  assert.equal(await doc.updateAnnotation(perro, 'upos', 'PROP NN'), false);
  assert.match(doc.error, /UPOS value cannot contain spaces/);
});

// H3-1-3: a relation with an empty part ('nmod:', 'obl::', ':poss') was
// stored on an open list and a closed one alike, since the closed list reads
// only the part before the first colon, and exported as DEPREL `nmod:`.
test('a relation with an empty part between colons is not written', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });
  const lemmaOf = (v) => doc.layerInfo.lemmaLayer.spans.find((s) => s.value === v).id;
  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  for (const label of ['nmod:', 'obl::', ':poss', 'nmod::poss']) {
    for (const write of [
      () => doc.updateRelation(rel.id, label),
      () => doc.createRelation(lemmaOf('perro'), lemmaOf('de'), label),
      () => doc.createEnhancedRelation(lemmaOf('perro'), lemmaOf('de'), label),
    ]) {
      doc.clearError();
      assert.equal(await write(), false, label);
      assert.match(doc.error, /relation cannot start or end with a colon/);
    }
  }
  assert.deepEqual(client.calls, []);
  assert.equal(rel.value, 'det');
  // A subtype with a part on each side of every colon is fine.
  assert.equal(await doc.updateRelation(rel.id, 'det:poss'), true);
});

test('typing a feature the word does not have creates a span and confirms nothing', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const feat = doc.layerInfo.featuresLayer.spans.find((s) => s.value === 'Gender=Masc');
  feat.metadata = { prov: 'inferred', provSource: 'service:stanza-parser' };

  assert.equal(await doc.updateAnnotation(feat.tokens[0], 'features', 'Case=Nom'), true);
  assert.deepEqual(
    client.calls.map((c) => c[0]),
    ['spans.create'],
  );
  assert.equal(
    doc.layerInfo.featuresLayer.spans.find((s) => s.id === feat.id).metadata.provConfirmed,
    undefined,
  );
  assert.ok(doc.layerInfo.featuresLayer.spans.some((s) => s.value === 'Case=Nom'));
});

test('a new label over a machine-made relation makes it plain too', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  rel.metadata = { prov: 'inferred', provSource: 'service:stanza-parser' };

  assert.equal(await doc.updateRelation(rel.id, 'nsubj'), true);
  assert.deepEqual(
    client.calls.map((c) => c[0]),
    ['relations.update', 'relations.patchMetadata', 'submit'],
  );
  const after = doc.layerInfo.relationLayer.relations.find((r) => r.id === rel.id);
  assert.equal(after.value, 'nsubj');
  assert.deepEqual(after.metadata ?? {}, {});
});

test('the same label again over a machine-made relation confirms it', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  rel.metadata = { prov: 'inferred', provSource: 'service:stanza-parser' };

  assert.equal(await doc.updateRelation(rel.id, 'det'), true);
  const after = doc.layerInfo.relationLayer.relations.find((r) => r.id === rel.id);
  assert.equal(after.metadata.provConfirmed, true);
});

// A CONTRIBUTOR (someone the project's plaid.review lists name) writes as the
// provenance convention's rule 3 says for them: creates and edits carry the
// contributed stamp, an edit of a confirmed value drops the confirmation, and
// their acceptance of a machine proposal is a contribution, not a verification.
const CONTRIBUTED = { prov: 'contributed', provSource: 'user:ann@x.com' };
// What a contributor's edit sends: the stamp, and the verification dropped.
const CONTRIBUTE_OPS = [
  { op: 'set', path: ['prov'], value: 'contributed' },
  { op: 'set', path: ['provSource'], value: 'user:ann@x.com' },
  { op: 'delete', path: ['provConfirmed'] },
];
const reviewedProject = {
  id: 'p',
  writers: ['ann@x.com'],
  config: { plaid: { review: { users: ['ann@x.com'] } } },
};
const asAnn = (raw, client) =>
  new ConlluDocument({
    raw,
    client: withOps(client),
    project: reviewedProject,
    user: { id: 'ann@x.com', isAdmin: false },
  });

test("a contributor's edit of a confirmed machine annotation marks it contributed", async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = asAnn(raw, client);
  assert.equal(doc.contributorId, 'ann@x.com');

  const span = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  span.metadata = { prov: 'inferred', provSource: 'service:stanza-parser', provConfirmed: true };

  assert.equal(await doc.updateAnnotation(span.tokens[0], 'upos', 'PROPN'), true);
  assert.deepEqual(
    client.calls.map((c) => c[0]),
    ['spans.update', 'spans.patchMetadata', 'submit'],
  );
  assert.deepEqual(client.calls[1][2], CONTRIBUTE_OPS);
  const after = doc.layerInfo.uposLayer.spans.find((s) => s.id === span.id);
  assert.equal(after.value, 'PROPN');
  assert.deepEqual(after.metadata, CONTRIBUTED); // the local copy drops the null key too
});

test("a contributor's edit of a plain annotation marks it contributed; a verifier's new value over contributed work is theirs", async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = asAnn(raw, client);
  const span = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  assert.equal(await doc.updateAnnotation(span.tokens[0], 'upos', 'PROPN'), true);
  assert.deepEqual(client.calls[1][2], CONTRIBUTE_OPS);

  const verifier = new ConlluDocument({
    raw: rawDocFromConllu(INPUT, 'mut-doc'),
    client: withOps(provClient()),
    project: reviewedProject,
    user: { id: 'lead@x.com', isAdmin: false },
  });
  assert.equal(verifier.contributorId, null);
  const span2 = verifier.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  span2.metadata = { ...CONTRIBUTED };
  assert.equal(await verifier.updateAnnotation(span2.tokens[0], 'upos', 'PROPN'), true);
  const after = verifier.layerInfo.uposLayer.spans.find((s) => s.id === span2.id);
  assert.deepEqual(after.metadata ?? {}, {});
});

test('confirmTokens: a contributor takes machine proposals as contributions and leaves contributed work alone', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const operations = [];
  client.withOperation = async (label, fn, opts) => {
    operations.push([label, opts?.kind]);
    return fn();
  };
  const doc = asAnn(raw, client);
  const noun = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  noun.metadata = { prov: 'inferred', provSource: 'service:stanza-parser' };
  const det = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'DET');
  det.metadata = { ...CONTRIBUTED };

  assert.equal(await doc.confirmTokens([...noun.tokens, ...det.tokens]), true);
  // The history names the gesture as the button does (idiom ruling 05), and
  // the operation is a review for a reader of the audit log.
  assert.deepEqual(operations, [['Accept predicted annotations', 'review']]);
  const patches = client.calls.filter((c) => c[0] === 'spans.patchMetadata');
  assert.deepEqual(
    patches.map((c) => c[1]),
    [noun.id],
  );
  assert.deepEqual(patches[0][2], CONTRIBUTE_OPS);
  assert.deepEqual(
    doc.layerInfo.uposLayer.spans.find((s) => s.id === noun.id).metadata,
    CONTRIBUTED,
  );
});

test('clearTokens names its operation, so History reads Clear tokens', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  client.tokens = {
    bulkDelete: (ids) => {
      client.calls.push(['tokens.bulkDelete', ids]);
    },
  };
  const doc = new ConlluDocument({ raw, client: withOps(client) });
  assert.equal(await doc.clearTokens(), true);
  assert.deepEqual(
    client.operations.map((o) => o.message),
    ['Clear tokens'],
  );
  assert.equal(client.calls.filter((c) => c[0] === 'tokens.bulkDelete').length, 1);
});

test('discardTokens deletes the machine proposal and leaves everything else', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const machine = { prov: 'inferred', provSource: 'service:stanza-parser' };
  const noun = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  noun.metadata = { ...machine };
  const nnXpos = doc.layerInfo.xposLayer.spans.find((s) => s.value === 'NN');
  nnXpos.metadata = { ...machine, provConfirmed: true }; // somebody vouched
  const det = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'DET');
  det.metadata = { ...CONTRIBUTED };

  // Every word in one gesture: only the plain machine span goes.
  const everyToken = doc.sentences.flatMap((sent) => sent.tokens.map((t) => t.token.id));
  assert.equal(await doc.discardTokens(everyToken), true);
  assert.deepEqual(
    client.calls.filter((c) => c[0] === 'spans.delete').map((c) => c[1]),
    [noun.id],
  );
  const uposLeft = doc.layerInfo.uposLayer.spans.map((s) => s.value);
  assert.ok(!uposLeft.includes('NOUN'));
  assert.ok(uposLeft.includes('DET'));
  assert.ok(doc.layerInfo.xposLayer.spans.some((s) => s.id === nnXpos.id));
});

test('discardTokens takes a machine relation but keeps a lemma span a human relation hangs on', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const machine = { prov: 'inferred', provSource: 'service:stanza-parser' };
  // 'de' is the dependent of a `case` relation. Make both its lemma span and
  // that relation the parser's.
  const deLemma = doc.layerInfo.lemmaLayer.spans.find((s) => s.value === 'de');
  deLemma.metadata = { ...machine };
  const caseRel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'case');
  caseRel.metadata = { ...machine };
  const deToken = deLemma.tokens[0];

  assert.equal(await doc.discardTokens([deToken]), true);
  assert.deepEqual(
    client.calls.filter((c) => c[0] === 'relations.delete').map((c) => c[1]),
    [caseRel.id],
  );
  assert.deepEqual(
    client.calls.filter((c) => c[0] === 'spans.delete').map((c) => c[1]),
    [deLemma.id],
  );
  // Relations go before spans: a relation whose anchor is already gone is gone,
  // and deleting it twice is a 404.
  const order = client.calls.filter((c) => c[0].endsWith('.delete')).map((c) => c[0]);
  assert.deepEqual(order, ['relations.delete', 'spans.delete']);
});

test('discardTokens spares a machine lemma span that a human relation still hangs on', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  const machine = { prov: 'inferred', provSource: 'service:stanza-parser' };
  const deLemma = doc.layerInfo.lemmaLayer.spans.find((s) => s.value === 'de');
  deLemma.metadata = { ...machine };
  // Its incoming relation is a person's: deleting the lemma span would cascade
  // that relation away, which is the one way this gesture could destroy work.
  const deToken = deLemma.tokens[0];

  assert.equal(await doc.discardTokens([deToken]), true);
  assert.deepEqual(
    client.calls.filter((c) => c[0] === 'spans.delete').map((c) => c[1]),
    [],
  );
  assert.ok(doc.layerInfo.lemmaLayer.spans.some((s) => s.id === deLemma.id));
});

test("discardTokens leaves a contributor's work alone, for a verifier too", async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });
  const det = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'DET');
  det.metadata = { ...CONTRIBUTED };

  // Nothing machine-made anywhere, so the gesture is a no-op and says so.
  const everyToken = doc.sentences.flatMap((sent) => sent.tokens.map((t) => t.token.id));
  assert.equal(await doc.discardTokens(everyToken), true);
  assert.deepEqual(
    client.calls.filter((c) => c[0].endsWith('.delete')),
    [],
  );
  assert.ok(doc.layerInfo.uposLayer.spans.some((s) => s.id === det.id));
});

test('deleteWord mirrors the server cascade locally before the round trip', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const server = deferred();
  const client = { tokens: { delete: () => server.promise } };
  const doc = new ConlluDocument({ raw, client: withOps(client) });

  // Delete the word "perro" — the dependency head. Its morpheme, spans, and
  // every relation touching its Lemma span must vanish locally at once.
  const info = doc.layerInfo;
  const word = info.wordTokenLayer.tokens.find((w) => w.begin === 4);
  const pending = doc.deleteWord(word.id);

  const after = doc.layerInfo;
  assert.equal(after.wordTokenLayer.tokens.length, 1); // just "del"
  assert.equal(after.morphemeTokenLayer.tokens.length, 2); // de + el
  assert.deepEqual(after.lemmaLayer.spans.map((s) => s.value).sort(), ['de', 'el']);
  // All three relations involved perro's Lemma span (root self-loop + two heads).
  assert.equal(after.relationLayer.relations.length, 0);

  server.resolve({});
  assert.equal(await pending, true);
});

// Q2-UD-POLISH-4: a machine value off a closed list is refused once it is
// accepted, which refused the whole batch. It is left out and named, and the
// rest of the word is accepted.
test('confirmTokens leaves a machine value off a closed list unreviewed and accepts the rest', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const xposLayer = raw.textLayers[0].tokenLayers[2].spanLayers.find((l) => l.config?.ud?.xpos);
  xposLayer.config = {
    ...xposLayer.config,
    ud: { ...xposLayer.config.ud, vocab: ['DT'], vocabMode: 'closed' },
  };
  const client = provClient();
  const doc = asAnn(raw, client);
  const errors = [];
  doc.onError = (msg) => errors.push(msg);
  const machine = { prov: 'inferred', provSource: 'service:stanza-parser' };
  const noun = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  noun.metadata = { ...machine };
  const nn = doc.layerInfo.xposLayer.spans.find((s) => s.value === 'NN');
  nn.metadata = { ...machine };

  assert.equal(await doc.confirmTokens(noun.tokens), false);
  const patched = client.calls.filter((c) => c[0] === 'spans.patchMetadata').map((c) => c[1]);
  assert.deepEqual(patched, [noun.id]);
  assert.deepEqual(errors, ['Not on the list, not accepted: NN (XPOS, perro).']);
  assert.deepEqual(doc.layerInfo.xposLayer.spans.find((s) => s.id === nn.id).metadata, machine);
});

// Review F5: a part of a multi-word token is named by its own form.
test('confirmTokens names a part of a multi-word token by its form', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const uposLayer = raw.textLayers[0].tokenLayers[2].spanLayers.find((l) => l.config?.ud?.upos);
  uposLayer.config = {
    ...uposLayer.config,
    ud: { ...uposLayer.config.ud, vocab: ['NOUN', 'ADP'], vocabMode: 'closed' },
  };
  const client = provClient();
  const doc = asAnn(raw, client);
  const errors = [];
  doc.onError = (msg) => errors.push(msg);
  const det = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'DET');
  det.metadata = { prov: 'inferred', provSource: 'service:stanza-parser' };
  assert.equal(await doc.confirmTokens(det.tokens), false);
  assert.deepEqual(errors, ['Not on the list, not accepted: DET (UPOS, el).']);
});

// provProb is the probability of the value an entity holds: a typed value
// removes it, and a re-typed value, which changes nothing, keeps it
// (the provenance convention, 2026-10-21). provDetail stays as history.
// provProb follows a contributor's value. A verifier's new value carries no
// provenance at all (above).
test("a contributor's typed value drops provProb, on an annotation and on a relation", async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = asAnn(raw, client);
  const span = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  span.metadata = {
    prov: 'inferred',
    provSource: 'service:stanza-parser',
    provProb: 0.9,
    provDetail: { model: 'm' },
  };
  assert.equal(await doc.updateAnnotation(span.tokens[0], 'upos', 'PROPN'), true);
  assert.deepEqual(client.calls[1][2], [...CONTRIBUTE_OPS, { op: 'delete', path: ['provProb'] }]);
  const after = doc.layerInfo.uposLayer.spans.find((s) => s.id === span.id);
  assert.equal(after.metadata.provProb, undefined);
  assert.deepEqual(after.metadata.provDetail, { model: 'm' });

  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  rel.metadata = { prov: 'inferred', provSource: 'service:stanza-parser', provProb: 0.7 };
  assert.equal(await doc.updateRelation(rel.id, 'nsubj'), true);
  const relAfter = doc.layerInfo.relationLayer.relations.find((r) => r.id === rel.id);
  assert.equal(relAfter.metadata.provProb, undefined);
  assert.equal(relAfter.metadata.prov, 'contributed');
});

// A contributor's value the parser weighed carries the parser's probability
// for it, on a tag and on a relation label, as a pick of a producer's
// alternative does in igt.
test("a contributor's value the parser weighed carries the parser's probability for it", async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = asAnn(raw, client);
  const span = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  span.metadata = {
    prov: 'inferred',
    provSource: 'service:stanza-parser',
    provProb: 0.7,
    provDetail: { valueProbs: { NOUN: 0.7, PROPN: 0.2 } },
  };
  assert.equal(await doc.updateAnnotation(span.tokens[0], 'upos', 'PROPN'), true);
  assert.deepEqual(client.calls[1][2], [
    ...CONTRIBUTE_OPS,
    { op: 'set', path: ['provProb'], value: 0.2 },
  ]);

  const rel = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  rel.metadata = {
    prov: 'inferred',
    provSource: 'service:stanza-parser',
    provProb: 0.6,
    provDetail: { valueProbs: { det: 0.6, nmod: 0.3 } },
  };
  assert.equal(await doc.updateRelation(rel.id, 'nmod'), true);
  const relAfter = doc.layerInfo.relationLayer.relations.find((r) => r.id === rel.id);
  assert.equal(relAfter.metadata.provProb, 0.3);
  assert.equal(relAfter.metadata.prov, 'contributed');
});

test('a human annotation with a provProb loses it on a typed value too', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });
  const span = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  span.metadata = { prov: 'inferred', provSource: 'service:x', provConfirmed: true, provProb: 0.5 };
  assert.equal(await doc.updateAnnotation(span.tokens[0], 'upos', 'PROPN'), true);
  const after = doc.layerInfo.uposLayer.spans.find((s) => s.id === span.id);
  assert.equal(after.metadata.provProb, undefined);
});

test('re-typing a feature already on the word keeps its provProb', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({ raw, client: withOps(client) });
  const feat = doc.layerInfo.featuresLayer.spans.find((s) => s.value === 'Gender=Masc');
  feat.metadata = { prov: 'inferred', provSource: 'service:stanza-parser', provProb: 0.8 };
  assert.equal(await doc.updateAnnotation(feat.tokens[0], 'features', 'Gender=Masc'), true);
  const after = doc.layerInfo.featuresLayer.spans.find((s) => s.id === feat.id);
  assert.equal(after.metadata.provProb, 0.8);
});

// REV-JOIN20-2 (H3-10-1): the assistant's discard of lemmas only leaves a lemma
// span with no value, the machine's, where a machine head still hangs. Accept,
// pressed for the parser's head, stamped that empty lemma verified, and Parse
// then refused the sentence. An empty machine lemma is nothing to accept.
test('confirmTokens accepts the head and leaves an empty machine lemma as it is', async () => {
  const raw = rawDocFromConllu(INPUT, 'mut-doc');
  const client = provClient();
  const doc = new ConlluDocument({
    raw,
    client: withOps(client),
    project: reviewedProject,
    user: { id: 'lead@x.com', isAdmin: false },
  });
  const machine = { prov: 'inferred', provSource: 'service:stanza-parser' };
  const noun = doc.layerInfo.uposLayer.spans.find((s) => s.value === 'NOUN');
  noun.metadata = { ...machine };
  const lemma = doc.layerInfo.lemmaLayer.spans.find((s) => s.value === 'perro');
  lemma.value = null;
  lemma.metadata = { ...machine };
  const det = doc.layerInfo.relationLayer.relations.find((r) => r.value === 'det');
  det.metadata = { ...machine };
  const el = doc.layerInfo.lemmaLayer.spans.find((s) => s.id === det.target);

  assert.equal(await doc.confirmTokens([...noun.tokens, ...el.tokens]), true);
  const spans = client.calls.filter((c) => c[0] === 'spans.patchMetadata').map((c) => c[1]);
  const relations = client.calls.filter((c) => c[0] === 'relations.patchMetadata').map((c) => c[1]);
  assert.deepEqual(spans, [noun.id]);
  assert.deepEqual(relations, [det.id]);
  assert.deepEqual(doc.layerInfo.lemmaLayer.spans.find((s) => s.id === lemma.id).metadata, machine);
});
